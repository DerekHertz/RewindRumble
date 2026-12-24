//!
//!

use axum::extract::{DefaultBodyLimit, Multipart, Path, Request, State};
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::{middleware, Json, Router};

use crate::error::{ApiError, ApiJson, ApiResult};
use crate::files::serve_upload;
use crate::model::{
    now_iso, AssignedAct, CreatePromptRequest, FamilyChoice, FamilyMember, MediaRecord, OkResponse,
    PromptSubmission, StoredFile, SubmissionItem, SubmissionStatus, SubmitLimits,
    SubmitSessionResponse, SurveyAnswer, UpdateAvatarRequest, UpsertSurveyAnswerRequest, UrlScope,
};
use crate::feud_boards::{validate_pitch, FeudBoard, FeudBoardSource, PitchFeudBoardRequest, MAX_CUSTOM_BOARDS, MAX_PITCHES_PER_MEMBER};
use crate::security::{find_invite, submit_headers};
use crate::sentence_starters::{validate_starter, SentenceStarter, StarterRequest, StarterSource, MAX_CUSTOM_STARTERS, MAX_STARTERS_PER_MEMBER};
use crate::store::Store;
use crate::upload::{quota_exceeded, read_text_field, receive_file, scrub, UploadLimits, UploadPolicy};
use crate::{AppState, Limits};

const MULTIPART_OVERHEAD: usize = 1024 * 1024;
pub const MAX_CAPTION_CHARS: usize = 280;
pub const MAX_PROMPT_CHARS: usize = 280;
pub const MAX_ANSWER_CHARS: usize = 1000;

pub fn router(limits: &Limits) -> Router<AppState> {
    let selfie_body = limits.max_selfie_bytes as usize + MULTIPART_OVERHEAD;
    let media_body = limits.max_photo_bytes.max(limits.max_video_bytes) as usize + MULTIPART_OVERHEAD;
    Router::new()
        .route("/{token}/session", get(session))
        .route("/{token}/avatar", put(update_avatar))
        .route(
            "/{token}/avatar/selfie",
            post(upload_selfie)
                .layer(DefaultBodyLimit::max(selfie_body))
                .get(get_selfie),
        )
        .route(
            "/{token}/media",
            post(upload_media).layer(DefaultBodyLimit::max(media_body)),
        )
        .route("/{token}/media/{item_id}", delete(delete_media))
        .route("/{token}/media/{item_id}/file", get(get_media_file))
        .route("/{token}/prompts", post(create_prompt))
        .route("/{token}/prompts/{prompt_id}", delete(delete_prompt))
        .route("/{token}/feud-boards", post(create_feud_board))
        .route("/{token}/feud-boards/{board_id}", put(update_feud_board).delete(delete_feud_board))
        .route("/{token}/sentence-starters", post(create_sentence_starter))
        .route("/{token}/sentence-starters/{starter_id}", put(update_sentence_starter).delete(delete_sentence_starter))
        .route(
            "/{token}/survey/{question_id}",
            put(upsert_survey_answer).delete(delete_survey_answer),
        )
        .layer(middleware::from_fn(submit_headers))
}

/// The member a live (non-revoked) `token` belongs to, if that member exists.
fn resolve<'a>(store: &'a Store, token: &str) -> Option<&'a str> {
    let inv = find_invite(&store.invites, token)?;
    store.member(&inv.member_id).map(|m| m.id.as_str())
}

/// Resolves `token` → member id (constant-time); mutating calls are rate limited.
async fn authorize(state: &AppState, token: &str, mutating: bool) -> ApiResult<String> {
    let member_id = {
        let store = state.store.lock().await;
        resolve(&store, token).ok_or_else(ApiError::not_found)?.to_string()
    };
    if mutating && !state.limiter.try_acquire(&member_id) {
        return Err(ApiError::rate_limited());
    }
    Ok(member_id)
}

/// `404` unless `token` still resolves to `member_id` under the held lock, so
/// a rotation, revocation or deletion that completed after `authorize` wins.
fn recheck(store: &Store, token: &str, member_id: &str) -> ApiResult<()> {
    match resolve(store, token) {
        Some(id) if id == member_id => Ok(()),
        _ => Err(ApiError::not_found()),
    }
}

fn char_len(s: &str) -> usize {
    s.chars().count()
}

/// `GET /api/submit/:token/session`: the player's own data plus the show's
/// spice, so `/submit` labels the survey (Cozy / Unhinged) from the GM's
/// setting instead of guessing from question ids.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitSessionWithSpice {
    #[serde(flatten)]
    pub session: SubmitSessionResponse,
    pub spice: crate::model::SpiceLevel,
    /// DER-76: this player's Family Feud pitches (editable until the show).
    pub my_feud_boards: Vec<FeudBoard>,
    /// DER-79: this player's "Finish the Sentence…" starters.
    pub my_sentence_starters: Vec<SentenceStarter>,
}

async fn session(State(state): State<AppState>, Path(token): Path<String>) -> ApiResult<Json<SubmitSessionWithSpice>> {
    let member_id = authorize(&state, &token, false).await?;
    let store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let member = store.member(&member_id).ok_or_else(ApiError::not_found)?;
    let scope = UrlScope::Token(&token);
    let limits = &state.config.limits;
    let session = SubmitSessionResponse {
        event_title: store.settings.event_title.clone(),
        year: store.settings.year,
        member: member.to_api(scope),
        my_media: store
            .media
            .iter()
            .filter(|m| m.member_id == member_id)
            .map(|m| m.to_api(scope))
            .collect(),
        my_prompts: store
            .prompts
            .iter()
            .filter(|p| p.member_id == member_id)
            .cloned()
            .collect(),
        family_choices: store
            .members
            .iter()
            .map(|m| FamilyChoice {
                id: m.id.clone(),
                name: m.name.clone(),
            })
            .collect(),
        survey_questions: store.survey_questions.clone(),
        my_survey_answers: store
            .survey_answers
            .iter()
            .filter(|a| a.member_id == member_id)
            .cloned()
            .collect(),
        limits: SubmitLimits {
            max_photo_bytes: limits.max_photo_bytes,
            max_video_bytes: limits.max_video_bytes,
            max_items_per_member: limits.max_items_per_member,
        },
    };
    let my_feud_boards = store.feud_boards.boards.iter().filter(|b| b.author_member_id.as_deref() == Some(member_id.as_str())).cloned().collect();
    let my_sentence_starters = store.sentence_starters.mine(&member_id);
    Ok(Json(SubmitSessionWithSpice { session, spice: store.settings.spice, my_feud_boards, my_sentence_starters }))
}

async fn update_avatar(
    State(state): State<AppState>,
    Path(token): Path<String>,
    ApiJson(req): ApiJson<UpdateAvatarRequest>,
) -> ApiResult<Json<FamilyMember>> {
    let member_id = authorize(&state, &token, true).await?;
    if let Some(c) = req.crop_center {
        let ok = c.x.is_finite()
            && c.y.is_finite()
            && c.zoom.is_finite()
            && (0.0..=1.0).contains(&c.x)
            && (0.0..=1.0).contains(&c.y)
            && (0.1..=10.0).contains(&c.zoom);
        if !ok {
            return Err(ApiError::bad_request("invalid_crop", "cropCenter must have x,y in 0..1 and zoom in 0.1..10"));
        }
    }
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let member = store.member_mut(&member_id).ok_or_else(ApiError::not_found)?;
    if let Some(raw) = req.nickname {
        let name = raw.trim();
        if name.chars().count() > 30 || name.chars().any(char::is_control) {
            return Err(ApiError::bad_request("invalid_name", "Use up to 30 characters without control characters."));
        }
        member.nickname = (!name.is_empty()).then(|| name.to_string());
    }
    member.body_color = req.body_color;
    member.hat = req.hat;
    member.crop_center = req.crop_center;
    // Older clients omit the chibi fields: keep whatever was saved before.
    if req.skin_tone.is_some() {
        member.skin_tone = req.skin_tone;
    }
    if req.hair_style.is_some() {
        member.hair_style = req.hair_style;
    }
    if req.hair_color.is_some() {
        member.hair_color = req.hair_color;
    }
    let out = member.to_api(UrlScope::Token(&token));
    store.save_members()?;
    Ok(Json(out))
}

#[tokio::test]
async fn avatar_nickname_edits() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
    {
        let mut store = state.store.lock().await;
        store.members.push(serde_json::from_value(json!({
            "id":"a", "name":"Ann", "bodyColor":"lavender", "hat":"party", "createdAt":""
        })).unwrap());
        store.invites.push(serde_json::from_value(json!({
            "memberId":"a", "memberName":"Ann", "token":"dummy", "createdAt":"", "submissionCount":0, "revoked":false
        })).unwrap());
    }
    let save = |nickname: Option<&str>| {
        let mut body = json!({"bodyColor":"lavender", "hat":"party"});
        if let Some(n) = nickname {
            body["nickname"] = json!(n);
        }
        update_avatar(State(state.clone()), Path("dummy".into()), ApiJson(serde_json::from_value(body).unwrap()))
    };
    let limit = "\u{1f389}".repeat(30);
    assert_eq!(save(Some(&format!(" {limit} "))).await.unwrap().0.nickname, Some(limit.clone()));
    for bad in ["x".repeat(31), "a\u{80}b".into()] {
        let err = save(Some(&bad)).await.unwrap_err();
        assert_eq!(err.status.as_u16(), 400);
        assert_eq!(err.code, "invalid_name");
    }
    assert_eq!(save(None).await.unwrap().0.nickname, Some(limit));
    assert_eq!(save(Some("  ")).await.unwrap().0.nickname, None);
}

async fn upload_selfie(
    State(state): State<AppState>,
    Path(token): Path<String>,
    mut multipart: Multipart,
) -> ApiResult<Json<FamilyMember>> {
    let member_id = authorize(&state, &token, true).await?;
    let limits = &state.config.limits;
    let (quota_remaining, tmp_dir) = {
        let store = state.store.lock().await;
        recheck(&store, &token, &member_id)?;
        let old = store
            .member(&member_id)
            .and_then(|m| m.selfie.as_ref())
            .map_or(0, |s| s.size_bytes);
        (
            limits.disk_quota_bytes.saturating_sub(store.disk_usage() - old),
            store.tmp_dir(),
        )
    };
    let mut upload = None;
    while let Some(field) = multipart.next_field().await? {
        if field.name() == Some("file") && upload.is_none() {
            let lim = UploadLimits {
                max_photo_bytes: limits.max_selfie_bytes,
                max_video_bytes: 0,
                quota_remaining,
            };
            upload = Some(receive_file(field, &tmp_dir, UploadPolicy::Selfie, lim).await?);
        }
    }
    let upload = upload.ok_or_else(|| ApiError::bad_request("missing_file", "Attach a photo in the `file` field"))?;
    let scrubbed = scrub(upload).await?;
    let sniffed = scrubbed.sniffed();

    // Commit: re-check everything the snapshot above assumed, then install the
    // file. Any early return drops `scrubbed`, deleting the temp file.
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let old_size = store
        .member(&member_id)
        .and_then(|m| m.selfie.as_ref())
        .map_or(0, |s| s.size_bytes);
    if store.disk_usage() - old_size + scrubbed.size > limits.disk_quota_bytes {
        return Err(quota_exceeded());
    }
    // A fresh name per upload: the old selfie stays intact until the new record is saved.
    let file_name = format!("selfie-{}.{}", uuid::Uuid::new_v4().simple(), sniffed.ext);
    let member_dir = store.member_dir(&member_id);
    let dest = member_dir.join(&file_name);
    let new = StoredFile {
        file_name,
        mime_type: sniffed.mime.to_string(),
        size_bytes: scrubbed.size,
        exif_stripped: scrubbed.exif_stripped,
        updated_at: now_iso(),
    };
    scrubbed.install(&dest)?;
    let member = store.member_mut(&member_id).ok_or_else(ApiError::not_found)?;
    let old = member.selfie.replace(new);
    let out = member.to_api(UrlScope::Token(&token));
    if let Err(e) = store.save_members() {
        if let Some(m) = store.member_mut(&member_id) {
            m.selfie = old;
        }
        let _ = std::fs::remove_file(&dest);
        return Err(e.into());
    }
    if let Some(old) = old {
        let _ = std::fs::remove_file(member_dir.join(old.file_name));
    }
    Ok(Json(out))
}

async fn get_selfie(State(state): State<AppState>, Path(token): Path<String>, req: Request) -> ApiResult<Response> {
    let member_id = authorize(&state, &token, false).await?;
    let (path, mime) = {
        let store = state.store.lock().await;
        recheck(&store, &token, &member_id)?;
        let member = store.member(&member_id).ok_or_else(ApiError::not_found)?;
        let selfie = member.selfie.as_ref().ok_or_else(ApiError::not_found)?;
        (store.member_dir(&member_id).join(&selfie.file_name), selfie.mime_type.clone())
    };
    Ok(serve_upload(path, &mime, req).await)
}

pub fn validate_happened_at(raw: &str) -> ApiResult<String> {
    use chrono::{Datelike, NaiveDate};
    let t = raw.trim();
    if t.len() == 10 && t.is_ascii() && NaiveDate::parse_from_str(t, "%Y-%m-%d")
        .is_ok_and(|d| d.year() == 2026 && d.to_string() == t) {
        return Ok(t.to_owned());
    }
    Err(ApiError::bad_request("invalid_date", "Date must be a valid YYYY-MM-DD date in 2026"))
}

#[test]
fn strict_media_dates() {
    assert_eq!(validate_happened_at(" 2026-12-31 ").unwrap(), "2026-12-31");
    for bad in ["2026-02-29", "2026-02-30", "2025-12-31", "2027-01-01", "2026-1-01", ""] {
        assert!(validate_happened_at(bad).is_err());
    }
}

async fn upload_media(
    State(state): State<AppState>,
    Path(token): Path<String>,
    mut multipart: Multipart,
) -> ApiResult<Json<SubmissionItem>> {
    let member_id = authorize(&state, &token, true).await?;
    let limits = &state.config.limits;
    let max_items = limits.max_items_per_member as usize;
    let limit_err = || {
        ApiError::conflict(
            "item_limit_reached",
            format!("You've already shared {max_items} items — delete one to add another"),
        )
    };
    let (quota_remaining, tmp_dir) = {
        let store = state.store.lock().await;
        recheck(&store, &token, &member_id)?;
        if store.media_count(&member_id) >= max_items {
            return Err(limit_err());
        }
        (
            limits.disk_quota_bytes.saturating_sub(store.disk_usage()),
            store.tmp_dir(),
        )
    };

    let mut upload = None;
    let mut happened_at = None;
    let mut caption = String::new();
    let mut trivia: Option<String> = None;
    while let Some(field) = multipart.next_field().await? {
        match field.name() {
            Some("file") if upload.is_none() => {
                let lim = UploadLimits {
                    max_photo_bytes: limits.max_photo_bytes,
                    max_video_bytes: limits.max_video_bytes,
                    quota_remaining,
                };
                upload = Some(receive_file(field, &tmp_dir, UploadPolicy::Media, lim).await?);
            }
            Some("happenedAt") => {
                let raw = read_text_field(field, 256).await?;
                happened_at = if raw.trim().is_empty() { None } else { Some(validate_happened_at(&raw)?) };
            }
            Some("caption") => caption = read_text_field(field, MAX_CAPTION_CHARS * 4).await?,
            Some("triviaPrompt") => {
                let t = read_text_field(field, MAX_CAPTION_CHARS * 4).await?;
                trivia = Some(t.trim().to_string()).filter(|t| !t.is_empty());
            }
            _ => {}
        }
    }
    let upload = upload.ok_or_else(|| ApiError::bad_request("missing_file", "Attach a photo or video in the `file` field"))?;
    let caption = caption.trim().to_string();
    if char_len(&caption) > MAX_CAPTION_CHARS || trivia.as_deref().is_some_and(|t| char_len(t) > MAX_CAPTION_CHARS) {
        return Err(ApiError::bad_request("field_too_long", format!("Captions are limited to {MAX_CAPTION_CHARS} characters")));
    }

    let scrubbed = scrub(upload).await?;
    let sniffed = scrubbed.sniffed();
    let (size, stripped) = (scrubbed.size, scrubbed.exif_stripped);

    // Commit: re-check everything the snapshot above assumed, then install the
    // file. Any early return drops `scrubbed`, deleting the temp file.
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    if store.media_count(&member_id) >= max_items {
        return Err(limit_err());
    }
    if store.disk_usage() + size > limits.disk_quota_bytes {
        return Err(quota_exceeded());
    }
    let member_name = store.member(&member_id).ok_or_else(ApiError::not_found)?.name.clone();
    let id = uuid::Uuid::new_v4().to_string();
    let file_name = format!("{id}.{}", sniffed.ext);
    let dest = store.member_dir(&member_id).join(&file_name);
    scrubbed.install(&dest)?;
    let now = now_iso();
    let record = MediaRecord {
        id,
        member_id: member_id.clone(),
        member_name,
        kind: sniffed.kind,
        mime_type: sniffed.mime.to_string(),
        size_bytes: size,
        file_name,
        happened_at,
        caption,
        trivia_prompt: trivia,
        freeze_at_sec: None,
        status: SubmissionStatus::Pending,
        assigned_act: AssignedAct::Unassigned,
        exif_stripped: stripped,
        created_at: now.clone(),
    };
    let out = record.to_api(UrlScope::Token(&token));
    store.media.push(record);
    store.refresh_invite_stats(&member_id, Some(&now));
    if let Err(e) = store.save_media().and_then(|_| store.save_invites()) {
        store.media.pop();
        let _ = std::fs::remove_file(&dest);
        return Err(e.into());
    }
    Ok(Json(out))
}

async fn get_media_file(
    State(state): State<AppState>,
    Path((token, item_id)): Path<(String, String)>,
    req: Request,
) -> ApiResult<Response> {
    let member_id = authorize(&state, &token, false).await?;
    let (path, mime) = {
        let store = state.store.lock().await;
        recheck(&store, &token, &member_id)?;
        let item = store
            .media
            .iter()
            .find(|m| m.id == item_id && m.member_id == member_id)
            .ok_or_else(ApiError::not_found)?;
        (store.member_dir(&member_id).join(&item.file_name), item.mime_type.clone())
    };
    Ok(serve_upload(path, &mime, req).await)
}

async fn delete_media(
    State(state): State<AppState>,
    Path((token, item_id)): Path<(String, String)>,
) -> ApiResult<Json<OkResponse>> {
    let member_id = authorize(&state, &token, true).await?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let idx = store
        .media
        .iter()
        .position(|m| m.id == item_id && m.member_id == member_id)
        .ok_or_else(ApiError::not_found)?;
    let removed = store.media.remove(idx);
    store.refresh_invite_stats(&member_id, None);
    store.save_media()?;
    store.save_invites()?;
    let _ = std::fs::remove_file(store.member_dir(&member_id).join(&removed.file_name));
    Ok(Json(OkResponse { ok: true }))
}

async fn create_prompt(
    State(state): State<AppState>,
    Path(token): Path<String>,
    ApiJson(req): ApiJson<CreatePromptRequest>,
) -> ApiResult<Json<PromptSubmission>> {
    let member_id = authorize(&state, &token, true).await?;
    let prompt_text = req.prompt_text.trim().to_string();
    let answer_text = req.answer_text.trim().to_string();
    if answer_text.is_empty() {
        return Err(ApiError::bad_request("empty_answer", "answerText is required"));
    }
    if char_len(&prompt_text) > MAX_PROMPT_CHARS || char_len(&answer_text) > MAX_ANSWER_CHARS {
        return Err(ApiError::bad_request("field_too_long", "Prompt or answer is too long"));
    }
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    if store.prompt_count(&member_id) >= state.config.limits.max_prompts_per_member as usize {
        return Err(ApiError::conflict("prompt_limit_reached", "You've answered the maximum number of prompts"));
    }
    let about = req.about_member_id.filter(|s| !s.is_empty());
    if let Some(a) = &about {
        if store.member(a).is_none() {
            return Err(ApiError::bad_request("unknown_member", "aboutMemberId is not a family member"));
        }
    }
    let member_name = store.member(&member_id).ok_or_else(ApiError::not_found)?.name.clone();
    let now = now_iso();
    let prompt = PromptSubmission {
        id: uuid::Uuid::new_v4().to_string(),
        member_id: member_id.clone(),
        member_name,
        category: req.category,
        prompt_text,
        answer_text,
        about_member_id: about,
        about_name: None,
        status: SubmissionStatus::Pending,
        assigned_act: AssignedAct::Unassigned,
        created_at: now.clone(),
    };
    store.prompts.push(prompt.clone());
    store.refresh_invite_stats(&member_id, Some(&now));
    store.save_prompts()?;
    store.save_invites()?;
    Ok(Json(prompt))
}

async fn delete_prompt(
    State(state): State<AppState>,
    Path((token, prompt_id)): Path<(String, String)>,
) -> ApiResult<Json<OkResponse>> {
    let member_id = authorize(&state, &token, true).await?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let idx = store
        .prompts
        .iter()
        .position(|p| p.id == prompt_id && p.member_id == member_id)
        .ok_or_else(ApiError::not_found)?;
    store.prompts.remove(idx);
    store.refresh_invite_stats(&member_id, None);
    store.save_prompts()?;
    store.save_invites()?;
    Ok(Json(OkResponse { ok: true }))
}

/// DER-76 `POST /api/submit/:token/feud-boards`: pitch a Family Feud board
/// (prompt + 3–5 answers, best first). It waits for the GM's approval.
async fn create_feud_board(
    State(state): State<AppState>,
    Path(token): Path<String>,
    ApiJson(req): ApiJson<PitchFeudBoardRequest>,
) -> ApiResult<Json<FeudBoard>> {
    let member_id = authorize(&state, &token, true).await?;
    let (prompt, answers) = validate_pitch(&req.prompt, &req.answers)?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    if store.feud_boards.pitches_by(&member_id) >= MAX_PITCHES_PER_MEMBER {
        return Err(ApiError::conflict("feud_pitch_limit", format!("You can pitch up to {MAX_PITCHES_PER_MEMBER} boards")));
    }
    if store.feud_boards.boards.len() >= MAX_CUSTOM_BOARDS {
        return Err(ApiError::conflict("feud_board_limit", "The Family Feud box is full"));
    }
    let board = FeudBoard {
        id: uuid::Uuid::new_v4().to_string(),
        prompt,
        answers,
        source: FeudBoardSource::Player,
        spice: None,
        author_member_id: Some(member_id.clone()),
        approved: false,
        updated_at: Some(now_iso()),
    };
    let mut book = store.feud_boards.clone();
    book.boards.push(board.clone());
    store.replace_feud_boards(book)?;
    Ok(Json(board))
}

/// `PUT /api/submit/:token/feud-boards/:id`: edit your own pitch (it goes back
/// to the GM for approval). Anyone else's board is a `404`.
async fn update_feud_board(
    State(state): State<AppState>,
    Path((token, board_id)): Path<(String, String)>,
    ApiJson(req): ApiJson<PitchFeudBoardRequest>,
) -> ApiResult<Json<FeudBoard>> {
    let member_id = authorize(&state, &token, true).await?;
    let (prompt, answers) = validate_pitch(&req.prompt, &req.answers)?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let mut book = store.feud_boards.clone();
    let slot = book
        .boards
        .iter_mut()
        .find(|b| b.id == board_id && b.author_member_id.as_deref() == Some(member_id.as_str()))
        .ok_or_else(ApiError::not_found)?;
    *slot = FeudBoard { prompt, answers, approved: false, updated_at: Some(now_iso()), ..slot.clone() };
    let board = slot.clone();
    store.replace_feud_boards(book)?;
    Ok(Json(board))
}

async fn delete_feud_board(
    State(state): State<AppState>,
    Path((token, board_id)): Path<(String, String)>,
) -> ApiResult<Json<OkResponse>> {
    let member_id = authorize(&state, &token, true).await?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let mut book = store.feud_boards.clone();
    let before = book.boards.len();
    book.boards.retain(|b| !(b.id == board_id && b.author_member_id.as_deref() == Some(member_id.as_str())));
    if book.boards.len() == before {
        return Err(ApiError::not_found());
    }
    store.replace_feud_boards(book)?;
    Ok(Json(OkResponse { ok: true }))
}

/// DER-79 `POST /api/submit/:token/sentence-starters`: pitch a "Finish the
/// Sentence…" starter. It waits for the GM's approval.
async fn create_sentence_starter(
    State(state): State<AppState>,
    Path(token): Path<String>,
    ApiJson(req): ApiJson<StarterRequest>,
) -> ApiResult<Json<SentenceStarter>> {
    let member_id = authorize(&state, &token, true).await?;
    let text = validate_starter(&req.text)?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    if store.sentence_starters.pitches_by(&member_id) >= MAX_STARTERS_PER_MEMBER {
        return Err(ApiError::conflict("sentence_starter_pitch_limit", format!("You can pitch up to {MAX_STARTERS_PER_MEMBER} starters")));
    }
    if store.sentence_starters.starters.len() >= MAX_CUSTOM_STARTERS {
        return Err(ApiError::conflict("sentence_starter_limit", "The Finish the Sentence box is full"));
    }
    let starter = SentenceStarter {
        id: uuid::Uuid::new_v4().to_string(),
        text,
        source: StarterSource::Player,
        spice: None,
        author_member_id: Some(member_id.clone()),
        approved: false,
        updated_at: Some(now_iso()),
    };
    let mut book = store.sentence_starters.clone();
    book.starters.push(starter.clone());
    store.replace_sentence_starters(book)?;
    Ok(Json(starter))
}

/// `PUT /api/submit/:token/sentence-starters/:id`: edit your own starter (it
/// goes back to the GM for approval). Anyone else's starter is a `404`.
async fn update_sentence_starter(
    State(state): State<AppState>,
    Path((token, starter_id)): Path<(String, String)>,
    ApiJson(req): ApiJson<StarterRequest>,
) -> ApiResult<Json<SentenceStarter>> {
    let member_id = authorize(&state, &token, true).await?;
    let text = validate_starter(&req.text)?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let mut book = store.sentence_starters.clone();
    let slot = book
        .starters
        .iter_mut()
        .find(|s| s.id == starter_id && s.author_member_id.as_deref() == Some(member_id.as_str()))
        .ok_or_else(ApiError::not_found)?;
    *slot = SentenceStarter { text, approved: false, updated_at: Some(now_iso()), ..slot.clone() };
    let starter = slot.clone();
    store.replace_sentence_starters(book)?;
    Ok(Json(starter))
}

async fn delete_sentence_starter(
    State(state): State<AppState>,
    Path((token, starter_id)): Path<(String, String)>,
) -> ApiResult<Json<OkResponse>> {
    let member_id = authorize(&state, &token, true).await?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let mut book = store.sentence_starters.clone();
    let before = book.starters.len();
    book.starters.retain(|s| !(s.id == starter_id && s.author_member_id.as_deref() == Some(member_id.as_str())));
    if book.starters.len() == before {
        return Err(ApiError::not_found());
    }
    store.replace_sentence_starters(book)?;
    Ok(Json(OkResponse { ok: true }))
}

/// Creates or replaces this player's answer to one survey question.
async fn upsert_survey_answer(
    State(state): State<AppState>,
    Path((token, question_id)): Path<(String, String)>,
    ApiJson(req): ApiJson<UpsertSurveyAnswerRequest>,
) -> ApiResult<Json<SurveyAnswer>> {
    let member_id = authorize(&state, &token, true).await?;
    let req = crate::survey::normalize_answer(req)?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let question = store
        .survey_questions
        .iter()
        .find(|q| q.id == question_id)
        .ok_or_else(ApiError::not_found)?;
    crate::survey::answer_fits(
        question,
        req.selected_choice,
        req.custom_answer.as_deref(),
        req.target_member_id.as_deref(),
        |id| store.member(id).is_some(),
    )
    .map_err(|m| ApiError::bad_request("invalid_answer", m))?;
    let member_name = store.member(&member_id).ok_or_else(ApiError::not_found)?.name.clone();
    let answer = SurveyAnswer {
        question_id,
        member_id: member_id.clone(),
        member_name,
        selected_choice: req.selected_choice,
        custom_answer: req.custom_answer,
        target_member_id: req.target_member_id,
        note: req.note,
        updated_at: now_iso(),
    };
    // A Google Forms import can hold several Most Likely votes per player ("Alex or Jordan").
    // Re-sending the saved pick (the first row, which `/submit` shows) only changes the note:
    // it lands on EVERY saved target, none dropped. A different pick is the player's own
    // answer and replaces all of them.
    let before = store.survey_answers.clone();
    let mine = |a: &SurveyAnswer| a.question_id == answer.question_id && a.member_id == member_id;
    let same_pick = |a: &SurveyAnswer| {
        a.selected_choice == answer.selected_choice && a.custom_answer == answer.custom_answer && a.target_member_id == answer.target_member_id
    };
    let saved = match store.survey_answers.iter().position(mine) {
        Some(i) if same_pick(&store.survey_answers[i]) => {
            for a in store.survey_answers.iter_mut().filter(|a| mine(a)) {
                a.note.clone_from(&answer.note);
                a.updated_at.clone_from(&answer.updated_at);
                a.member_name.clone_from(&answer.member_name);
            }
            store.survey_answers[i].clone()
        }
        Some(i) => {
            store.survey_answers[i] = answer.clone();
            let mut seen_first = false;
            store.survey_answers.retain(|a| !mine(a) || !std::mem::replace(&mut seen_first, true));
            answer
        }
        None => {
            store.survey_answers.push(answer.clone());
            answer
        }
    };
    if let Err(e) = store.save_survey_answers() {
        store.survey_answers = before;
        return Err(e.into());
    }
    Ok(Json(saved))
}

/// Clears this player's own answer to one survey question.
async fn delete_survey_answer(
    State(state): State<AppState>,
    Path((token, question_id)): Path<(String, String)>,
) -> ApiResult<Json<OkResponse>> {
    let member_id = authorize(&state, &token, true).await?;
    let mut store = state.store.lock().await;
    recheck(&store, &token, &member_id)?;
    let before = store.survey_answers.clone();
    store.survey_answers.retain(|a| !(a.question_id == question_id && a.member_id == member_id));
    if store.survey_answers.len() == before.len() {
        return Err(ApiError::not_found());
    }
    if let Err(e) = store.save_survey_answers() {
        store.survey_answers = before;
        return Err(e.into());
    }
    Ok(Json(OkResponse { ok: true }))
}
