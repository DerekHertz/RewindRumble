//! JSON-file persistence under the data directory with atomic writes
//! (write temp file → fsync → rename over the target).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::model::{
    ChatStatsSummary, InviteRecord, MediaRecord, MemberRecord, PromptSubmission, Settings,
    SurveyAnswer, SurveyPresetId, SurveyQuestion,
};

pub const SETTINGS_FILE: &str = "settings.json";
pub const MEMBERS_FILE: &str = "members.json";
pub const INVITES_FILE: &str = "invites.json";
pub const MEDIA_FILE: &str = "media.json";
pub const PROMPTS_FILE: &str = "prompts.json";
pub const CHAT_STATS_FILE: &str = "chat-stats.json";
pub const SURVEY_QUESTIONS_FILE: &str = "survey-questions.json";
pub const SURVEY_ANSWERS_FILE: &str = "survey-answers.json";
pub const BINGO_FILE: &str = "bingo.json";
pub const SUBMISSIONS_DIR: &str = "submissions";
pub const TMP_DIR: &str = "tmp";

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("I/O error on {path}: {source}")]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("corrupt JSON in {path}: {source}")]
    Json {
        path: PathBuf,
        source: serde_json::Error,
    },
}

/// Writes `bytes` to `path` atomically: readers see either the old or the new file.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(
        ".{}.{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        uuid::Uuid::new_v4().simple()
    ));
    let result = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn load_json<T: DeserializeOwned + Default>(path: &Path) -> Result<T, StoreError> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|source| StoreError::Json {
            path: path.to_path_buf(),
            source,
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(source) => Err(StoreError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

/// DER-79: an optional book (the built-ins live in code) that never blocks
/// startup. A file that does not parse is renamed `<name>.corrupt-<unix ms>`
/// (never deleted, so the GM can recover it by hand), a warning is logged and
/// the default loads. Any other read error also falls back to the default.
fn load_optional_json<T: DeserializeOwned + Default>(path: &Path) -> T {
    match load_json(path) {
        Ok(v) => v,
        Err(StoreError::Json { source, .. }) => {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
            let aside = path.with_file_name(format!("{name}.corrupt-{}", chrono::Utc::now().timestamp_millis()));
            match fs::rename(path, &aside) {
                Ok(()) => tracing::warn!("{} did not parse ({source}); moved it to {} and loaded the defaults", path.display(), aside.display()),
                Err(e) => tracing::warn!("{} did not parse ({source}) and could not be moved aside ({e}); loaded the defaults", path.display()),
            }
            T::default()
        }
        Err(e) => {
            tracing::warn!("{} could not be read ({e}); loaded the defaults", path.display());
            T::default()
        }
    }
}

/// In-memory copy of all persisted state; every mutation is followed by a save.
#[derive(Debug)]
pub struct Store {
    dir: PathBuf,
    pub settings: Settings,
    pub members: Vec<MemberRecord>,
    pub invites: Vec<InviteRecord>,
    pub media: Vec<MediaRecord>,
    pub prompts: Vec<PromptSubmission>,
    pub chat_stats: Option<ChatStatsSummary>,
    pub survey_questions: Vec<SurveyQuestion>,
    pub survey_answers: Vec<SurveyAnswer>,
    pub bingo: crate::bingo::BingoBook,
    /// D-27 GM-approved Family Feud rounds (`feud-rounds.json`).
    pub feud: crate::feud::FeudBank,
    /// DER-76 Family Feud boards: GM edits, GM boards and player pitches
    /// (`feud-boards.json`; the built-ins live in code).
    pub feud_boards: crate::feud_boards::FeudBoardBook,
    /// DER-79 "Finish the Sentence…" starters: GM edits, GM starters and
    /// player pitches (`sentence-starters.json`; the built-ins live in code).
    pub sentence_starters: crate::sentence_starters::SentenceStarterBook,
}

/// The GM's survey deck. A missing or empty (zero-byte / whitespace) file is a
/// new workspace: it starts with the Unhinged preset, written to disk. A saved
/// `[]` (the GM deleted every question) is kept as-is.
fn load_survey_questions(path: &Path) -> Result<(Vec<SurveyQuestion>, bool), StoreError> {
    match fs::read(path) {
        Ok(bytes) if !bytes.iter().all(u8::is_ascii_whitespace) => {
            let qs = serde_json::from_slice(&bytes).map_err(|source| StoreError::Json {
                path: path.to_path_buf(),
                source,
            })?;
            Ok((qs, false))
        }
        Ok(_) => Ok((crate::survey::preset(SurveyPresetId::Unhinged), true)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Ok((crate::survey::preset(SurveyPresetId::Unhinged), true))
        }
        Err(source) => Err(StoreError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

impl Store {
    pub fn open(dir: &Path) -> Result<Self, StoreError> {
        let io = |source| StoreError::Io {
            path: dir.to_path_buf(),
            source,
        };
        fs::create_dir_all(dir.join(SUBMISSIONS_DIR)).map_err(io)?;
        let tmp = dir.join(TMP_DIR);
        // Leftover partial uploads from a crash are garbage.
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).map_err(io)?;
        let settings_path = dir.join(SETTINGS_FILE);
        let settings = if settings_path.exists() {
            load_json::<Option<Settings>>(&settings_path)?.unwrap_or_default()
        } else {
            Settings::default()
        };
        let questions_path = dir.join(SURVEY_QUESTIONS_FILE);
        let (survey_questions, seeded) = load_survey_questions(&questions_path)?;
        let mut store = Self {
            dir: dir.to_path_buf(),
            settings,
            members: load_json(&dir.join(MEMBERS_FILE))?,
            invites: load_json(&dir.join(INVITES_FILE))?,
            media: load_json(&dir.join(MEDIA_FILE))?,
            prompts: load_json(&dir.join(PROMPTS_FILE))?,
            chat_stats: load_json(&dir.join(CHAT_STATS_FILE))?,
            survey_questions,
            survey_answers: load_json(&dir.join(SURVEY_ANSWERS_FILE))?,
            bingo: load_json(&dir.join(BINGO_FILE))?,
            feud: load_json(&dir.join(crate::feud::FEUD_FILE))?,
            feud_boards: load_json(&dir.join(crate::feud_boards::FEUD_BOARDS_FILE))?,
            sentence_starters: load_optional_json(&dir.join(crate::sentence_starters::SENTENCE_STARTERS_FILE)),
        };
        if seeded {
            store.save_survey_questions().map_err(|source| StoreError::Io {
                path: questions_path,
                source,
            })?;
        }
        // A crash or a failed unlink can strand proof photos outside quota accounting.
        crate::bingo::sweep_orphans(&mut store).map_err(|source| StoreError::Io {
            path: dir.join(BINGO_FILE),
            source,
        })?;
        Ok(store)
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn tmp_dir(&self) -> PathBuf {
        self.dir.join(TMP_DIR)
    }

    pub fn member_dir(&self, member_id: &str) -> PathBuf {
        debug_assert!(is_safe_id(member_id));
        self.dir.join(SUBMISSIONS_DIR).join(member_id)
    }

    fn write<T: Serialize>(&self, file: &str, value: &T) -> std::io::Result<()> {
        let bytes = serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?;
        atomic_write(&self.dir.join(file), &bytes)
    }

    /// Writes several data files as one unit. Refuses before writing anything
    /// when a target cannot be read back (e.g. it is a directory); if a later
    /// write fails, every file already replaced is restored (or removed when it
    /// did not exist) and the original error is returned.
    pub fn write_all_or_nothing(&self, files: &[(&str, Vec<u8>)]) -> std::io::Result<()> {
        let mut prior: Vec<Option<Vec<u8>>> = Vec::with_capacity(files.len());
        for (name, _) in files {
            let path = self.dir.join(name);
            if path.is_dir() {
                return Err(std::io::Error::other(format!("{name} is a directory")));
            }
            match fs::read(&path) {
                Ok(b) => prior.push(Some(b)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => prior.push(None),
                Err(e) => return Err(e),
            }
        }
        for (k, (name, bytes)) in files.iter().enumerate() {
            if let Err(e) = atomic_write(&self.dir.join(name), bytes) {
                for ((done, _), old) in files[..k].iter().zip(&prior).rev() {
                    let path = self.dir.join(done);
                    let _ = match old {
                        Some(b) => atomic_write(&path, b),
                        None => fs::remove_file(&path),
                    };
                }
                return Err(e);
            }
        }
        Ok(())
    }

    pub fn save_settings(&self) -> std::io::Result<()> {
        self.write(SETTINGS_FILE, &self.settings)
    }
    pub fn save_members(&self) -> std::io::Result<()> {
        self.write(MEMBERS_FILE, &self.members)
    }
    pub fn save_invites(&self) -> std::io::Result<()> {
        self.write(INVITES_FILE, &self.invites)
    }
    pub fn save_media(&self) -> std::io::Result<()> {
        self.write(MEDIA_FILE, &self.media)
    }
    pub fn save_prompts(&self) -> std::io::Result<()> {
        self.write(PROMPTS_FILE, &self.prompts)
    }
    pub fn save_chat_stats(&self) -> std::io::Result<()> {
        self.write(CHAT_STATS_FILE, &self.chat_stats)
    }
    pub fn save_survey_questions(&self) -> std::io::Result<()> {
        self.write(SURVEY_QUESTIONS_FILE, &self.survey_questions)
    }
    pub fn save_survey_answers(&self) -> std::io::Result<()> {
        self.write(SURVEY_ANSWERS_FILE, &self.survey_answers)
    }
    pub fn save_feud(&self) -> std::io::Result<()> {
        self.write(crate::feud::FEUD_FILE, &self.feud)
    }
    /// Writes `book` atomically, then keeps it: a failed write changes nothing.
    pub fn replace_feud_boards(&mut self, book: crate::feud_boards::FeudBoardBook) -> std::io::Result<()> {
        self.write(crate::feud_boards::FEUD_BOARDS_FILE, &book)?;
        self.feud_boards = book;
        Ok(())
    }
    /// DER-79: writes `book` atomically, then keeps it: a failed write changes nothing.
    pub fn replace_sentence_starters(&mut self, book: crate::sentence_starters::SentenceStarterBook) -> std::io::Result<()> {
        self.write(crate::sentence_starters::SENTENCE_STARTERS_FILE, &book)?;
        self.sentence_starters = book;
        Ok(())
    }
    pub fn save_bingo(&self) -> std::io::Result<()> {
        self.write_bingo(&self.bingo)
    }
    /// Durably writes `book` as `bingo.json` without touching the in-memory copy.
    pub fn write_bingo(&self, book: &crate::bingo::BingoBook) -> std::io::Result<()> {
        self.write(BINGO_FILE, book)
    }

    /// Drops answers that no longer fit the current deck and roster.
    pub fn prune_survey_answers(&mut self) {
        let members: std::collections::HashSet<String> = self.members.iter().map(|m| m.id.clone()).collect();
        crate::survey::prune_answers(&mut self.survey_answers, &self.survey_questions, |id| members.contains(id));
    }

    pub fn member(&self, id: &str) -> Option<&MemberRecord> {
        self.members.iter().find(|m| m.id == id)
    }

    pub fn member_mut(&mut self, id: &str) -> Option<&mut MemberRecord> {
        self.members.iter_mut().find(|m| m.id == id)
    }

    pub fn media_count(&self, member_id: &str) -> usize {
        self.media.iter().filter(|m| m.member_id == member_id).count()
    }

    pub fn prompt_count(&self, member_id: &str) -> usize {
        self.prompts.iter().filter(|p| p.member_id == member_id).count()
    }

    /// Bytes on disk accounted to uploads (media + selfies + bingo proof photos).
    pub fn disk_usage(&self) -> u64 {
        let media: u64 = self.media.iter().map(|m| m.size_bytes).sum();
        let selfies: u64 = self
            .members
            .iter()
            .filter_map(|m| m.selfie.as_ref())
            .map(|s| s.size_bytes)
            .sum();
        media + selfies + crate::bingo::media_bytes(&self.bingo)
    }

    /// Recomputes `submissionCount` (current media + prompts) and optionally
    /// stamps `lastSubmittedAt`.
    pub fn refresh_invite_stats(&mut self, member_id: &str, submitted_now: Option<&str>) {
        let count = (self.media_count(member_id) + self.prompt_count(member_id)) as u32;
        if let Some(inv) = self.invites.iter_mut().find(|i| i.member_id == member_id) {
            inv.submission_count = count;
            if let Some(ts) = submitted_now {
                inv.last_submitted_at = Some(ts.to_string());
            }
        }
    }
}

/// IDs used as path components must be boring: `[A-Za-z0-9_-]{1,64}`.
pub fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_and_leaves_no_temp_files() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.json");
        atomic_write(&p, b"one").unwrap();
        atomic_write(&p, b"two").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"two");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_corrupt_sentence_starter_book_is_moved_aside_not_fatal() {
        let dir = tempfile::tempdir().unwrap();
        let bad = dir.path().join(crate::sentence_starters::SENTENCE_STARTERS_FILE);
        fs::write(&bad, b"{").unwrap();
        let s = Store::open(dir.path()).expect("a damaged optional starter book never blocks startup");
        assert_eq!(s.sentence_starters, crate::sentence_starters::SentenceStarterBook::default(), "the default book loads");
        assert!(!bad.exists(), "the bad file is out of the way");
        let kept: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|n| n.starts_with(&format!("{}.corrupt-", crate::sentence_starters::SENTENCE_STARTERS_FILE)))
            .collect();
        assert_eq!(kept.len(), 1, "moved aside, never deleted: {kept:?}");
        assert_eq!(fs::read(dir.path().join(&kept[0])).unwrap(), b"{");
        // The next save writes a fresh book; the next start is clean.
        drop(s);
        assert!(Store::open(dir.path()).is_ok());
    }

    #[test]
    fn safe_ids() {
        assert!(is_safe_id("grandma-rose"));
        assert!(is_safe_id("3f2b0c9e-0000-4000-8000-000000000000"));
        assert!(!is_safe_id("../etc"));
        assert!(!is_safe_id("a/b"));
        assert!(!is_safe_id(""));
    }

    #[test]
    fn store_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut s = Store::open(dir.path()).unwrap();
            s.settings.event_title = "Test".into();
            s.save_settings().unwrap();
        }
        let s = Store::open(dir.path()).unwrap();
        assert_eq!(s.settings.event_title, "Test");
        assert!(s.members.is_empty());
        assert!(s.chat_stats.is_none());
    }

    #[test]
    fn survey_deck_starts_unhinged_and_an_emptied_deck_stays_empty() {
        let dir = tempfile::tempdir().unwrap();
        let qpath = dir.path().join(SURVEY_QUESTIONS_FILE);
        {
            let mut s = Store::open(dir.path()).unwrap();
            assert_eq!(s.survey_questions.len(), 11);
            assert!(qpath.exists(), "the starter deck is written on first open");
            assert!(s.survey_answers.is_empty());
            s.survey_questions.clear();
            s.save_survey_questions().unwrap();
        }
        assert!(Store::open(dir.path()).unwrap().survey_questions.is_empty());
        fs::write(&qpath, b"  \n").unwrap();
        assert_eq!(Store::open(dir.path()).unwrap().survey_questions.len(), 11);
    }
}
