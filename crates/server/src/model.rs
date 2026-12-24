//! Wire types (camelCase, mirroring `packages/protocol/src/index.ts`) and the
//! internal records persisted under the data directory.

use serde::{Deserialize, Deserializer, Serialize};

pub use rewind_rumble_chat_parser::ChatStatsSummary;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ToyHatId {
    None,
    Crown,
    Beanie,
    Chef,
    Cone,
    Sunglasses,
    Party,
    CatEars,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ToyColorId {
    Coral,
    Sunbeam,
    Mint,
    Sky,
    Lavender,
    Peach,
    Berry,
    Tangerine,
}

impl ToyColorId {
    pub const ALL: [ToyColorId; 8] = [
        ToyColorId::Coral,
        ToyColorId::Sunbeam,
        ToyColorId::Mint,
        ToyColorId::Sky,
        ToyColorId::Lavender,
        ToyColorId::Peach,
        ToyColorId::Berry,
        ToyColorId::Tangerine,
    ];
}

/// Chibi skin tone (optional; clients derive a deterministic default when absent).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChibiSkinId {
    Porcelain,
    Peach,
    Honey,
    Caramel,
    Cocoa,
    Umber,
    Ivory,
    Sand,
    Golden,
    Olive,
    Sienna,
    Espresso,
}

/// Chibi hair style (optional; clients derive a deterministic default when absent).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChibiHairStyleId {
    Tuft,
    Bob,
    Bun,
    Curly,
    Spiky,
    Bald,
    Afro,
    SpaceBuns,
    Braids,
    Mullet,
    Pompadour,
    Mohawk,
    Beehive,
    Combover,
    DramaBob,
    Bowl,
}

/// Chibi hair colour (optional; clients derive a deterministic default when absent).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChibiHairColorId {
    Ink,
    Chestnut,
    Auburn,
    Blonde,
    Silver,
    Bubblegum,
    Cherry,
    Cobalt,
    Emerald,
    Lavender,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CropCenter {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvatarConfig {
    pub body_color: ToyColorId,
    pub hat: ToyHatId,
    pub selfie_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop_center: Option<CropCenter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin_tone: Option<ChibiSkinId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hair_style: Option<ChibiHairStyleId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hair_color: Option<ChibiHairColorId>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FamilyMember {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    pub avatar: AvatarConfig,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteRecord {
    pub member_id: String,
    pub member_name: String,
    pub token: String,
    pub created_at: String,
    pub last_submitted_at: Option<String>,
    pub submission_count: u32,
    pub revoked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MediaKind {
    Photo,
    Video,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SubmissionStatus {
    Pending,
    Approved,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AssignedAct {
    #[serde(alias = "switchboard", alias = "awards")]
    Unassigned,
    Receipts,
    FreezeFrame,
    HotSeat,
    Jeopardy,
    Scrapbook,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmissionItem {
    pub id: String,
    pub member_id: String,
    pub member_name: String,
    pub kind: MediaKind,
    pub mime_type: String,
    pub size_bytes: u64,
    pub media_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub happened_at: Option<String>,
    pub caption: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trivia_prompt: Option<String>,
    pub freeze_at_sec: Option<f64>,
    pub status: SubmissionStatus,
    pub assigned_act: AssignedAct,
    pub exif_stripped: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PromptCategory {
    Quote,
    BragOrDisaster,
    AwardNomination,
    InsideJoke,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptSubmission {
    pub id: String,
    pub member_id: String,
    pub member_name: String,
    pub category: PromptCategory,
    pub prompt_text: String,
    pub answer_text: String,
    #[serde(default)]
    pub about_member_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about_name: Option<String>,
    pub status: SubmissionStatus,
    pub assigned_act: AssignedAct,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SurveyQuestionKind {
    Wyr,
    Scenario,
    Open,
    MostLikely,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SurveyPresetId {
    Unhinged,
    Clean,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveyQuestion {
    pub id: String,
    pub kind: SurveyQuestionKind,
    pub prompt: String,
    pub choices: Vec<String>,
    pub allow_custom_answer: bool,
}

/// One player's answer to one question; persisted as-is in `survey-answers.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveyAnswer {
    pub question_id: String,
    pub member_id: String,
    pub member_name: String,
    pub selected_choice: Option<u32>,
    pub custom_answer: Option<String>,
    pub target_member_id: Option<String>,
    pub note: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpsertSurveyAnswerRequest {
    pub selected_choice: Option<u32>,
    pub custom_answer: Option<String>,
    pub target_member_id: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveyQuestionInput {
    #[serde(default)]
    pub id: Option<String>,
    pub kind: SurveyQuestionKind,
    pub prompt: String,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default)]
    pub allow_custom_answer: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSurveyQuestionsRequest {
    pub questions: Vec<SurveyQuestionInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadSurveyPresetRequest {
    pub preset: SurveyPresetId,
    /// Most answers to the current deck the GM agreed to drop. When set and
    /// the live count is higher (a player answered meanwhile), the load is
    /// refused with `409 answers_exist` and nothing changes. `None` = unguarded.
    #[serde(default)]
    pub expect_answer_count: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FamilyChoice {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitLimits {
    pub max_photo_bytes: u64,
    pub max_video_bytes: u64,
    pub max_items_per_member: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitSessionResponse {
    pub event_title: String,
    pub year: i32,
    pub member: FamilyMember,
    pub my_media: Vec<SubmissionItem>,
    pub my_prompts: Vec<PromptSubmission>,
    pub family_choices: Vec<FamilyChoice>,
    pub survey_questions: Vec<SurveyQuestion>,
    pub my_survey_answers: Vec<SurveyAnswer>,
    pub limits: SubmitLimits,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAvatarRequest {
    #[serde(default)]
    pub nickname: Option<String>,
    pub body_color: ToyColorId,
    pub hat: ToyHatId,
    #[serde(default)]
    pub crop_center: Option<CropCenter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin_tone: Option<ChibiSkinId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hair_style: Option<ChibiHairStyleId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hair_color: Option<ChibiHairColorId>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePromptRequest {
    pub category: PromptCategory,
    pub prompt_text: String,
    pub answer_text: String,
    #[serde(default)]
    pub about_member_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmStudioOverview {
    pub event_title: String,
    pub year: i32,
    pub blind_box_mode: bool,
    pub lan_submit_base_url: String,
    pub tunnel_submit_base_url: Option<String>,
    /// DER-71: the supervised quick tunnel's URL while it is live (`public`),
    /// else null. GM Studio builds invite links on it when no permanent
    /// tunnel is saved; it changes every time cloudflared restarts.
    pub live_quick_tunnel_url: Option<String>,
    pub members: Vec<FamilyMember>,
    pub invites: Vec<InviteRecord>,
    pub media: Vec<SubmissionItem>,
    pub prompts: Vec<PromptSubmission>,
    pub chat_stats: Option<ChatStatsSummary>,
    #[serde(default)]
    pub imported_hot_seat_rounds: usize,
    pub playable_survey_says: usize,
    pub survey_questions: Vec<SurveyQuestion>,
    pub survey_answers: Vec<SurveyAnswer>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMemberRequest {
    pub name: String,
    #[serde(default)]
    pub nickname: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMemberResponse {
    pub member: FamilyMember,
    pub invite: InviteRecord,
}

/// Distinguishes an absent field (`None`) from an explicit `null` (`Some(None)`).
fn double_option<'de, T, D>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Some(Option::deserialize(d)?))
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModerateItemRequest {
    pub prompt_text: Option<String>,
    pub answer_text: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub about_member_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub about_name: Option<Option<String>>,
    pub status: Option<SubmissionStatus>,
    pub assigned_act: Option<AssignedAct>,
    pub caption: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub happened_at: Option<Option<String>>,
    pub trivia_prompt: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub freeze_at_sec: Option<Option<f64>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettingsRequest {
    pub event_title: Option<String>,
    pub year: Option<i32>,
    pub blind_box_mode: Option<bool>,
    #[serde(default, deserialize_with = "double_option")]
    pub tunnel_submit_base_url: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: &'static str,
    pub mode: &'static str,
    pub version: &'static str,
    /// Random per boot, so the quick tunnel's self-probe can tell THIS
    /// server from another instance on the same machine. Not a secret.
    pub instance: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OkResponse {
    pub ok: bool,
}

// ---------------------------------------------------------------------------
// Persisted records
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub event_title: String,
    pub year: i32,
    pub blind_box_mode: bool,
    pub tunnel_submit_base_url: Option<String>,
    /// D-27 show tone. Saves from before D-27 have no field and load as the
    /// local-family default, [`SpiceLevel::Unhinged`].
    #[serde(default)]
    pub spice: SpiceLevel,
}

/// D-27 show tone: `cozy` (Grandma-safe public demo) or `unhinged`
/// (Family Feud double-entendre chaos for a local family night).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpiceLevel {
    Cozy,
    #[default]
    Unhinged,
}

/// Body of `PUT /api/gm/spice` and the response of both spice routes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpiceSetting {
    pub spice: SpiceLevel,
}

impl Default for Settings {
    fn default() -> Self {
        use chrono::Datelike;
        let year = chrono::Local::now().year();
        Self {
            event_title: format!("Our {year} Wrapped"),
            year,
            blind_box_mode: true,
            tunnel_submit_base_url: None,
            spice: SpiceLevel::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredFile {
    pub file_name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub exif_stripped: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberRecord {
    pub id: String,
    pub name: String,
    pub nickname: Option<String>,
    pub body_color: ToyColorId,
    pub hat: ToyHatId,
    pub crop_center: Option<CropCenter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin_tone: Option<ChibiSkinId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hair_style: Option<ChibiHairStyleId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hair_color: Option<ChibiHairColorId>,
    pub selfie: Option<StoredFile>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaRecord {
    pub id: String,
    pub member_id: String,
    pub member_name: String,
    pub kind: MediaKind,
    pub mime_type: String,
    pub size_bytes: u64,
    /// UUID-based file name inside `submissions/<memberId>/` (never user-controlled).
    pub file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub happened_at: Option<String>,
    pub caption: String,
    pub trivia_prompt: Option<String>,
    pub freeze_at_sec: Option<f64>,
    pub status: SubmissionStatus,
    pub assigned_act: AssignedAct,
    pub exif_stripped: bool,
    pub created_at: String,
}

/// Where a URL is being rendered for: GM Studio (the laptop or a paired GM
/// device), the live room (`/tv`, `/play` and `/gm` frames on the GM
/// listener: `/api/room/*`, DER-86) or a token-scoped player.
#[derive(Debug, Clone, Copy)]
pub enum UrlScope<'a> {
    Gm,
    Room,
    Token(&'a str),
}

impl MemberRecord {
    pub fn to_api(&self, scope: UrlScope<'_>) -> FamilyMember {
        let selfie_url = self.selfie.as_ref().map(|s| {
            let v = chrono::DateTime::parse_from_rfc3339(&s.updated_at)
                .map(|d| d.timestamp_millis())
                .unwrap_or(0);
            match scope {
                UrlScope::Gm => format!("/api/gm/members/{}/selfie?v={v}", self.id),
                UrlScope::Room => format!("/api/room/selfie/{}?v={v}", self.id),
                UrlScope::Token(t) => format!("/api/submit/{t}/avatar/selfie?v={v}"),
            }
        });
        FamilyMember {
            id: self.id.clone(),
            name: self.name.clone(),
            nickname: self.nickname.clone(),
            avatar: AvatarConfig {
                body_color: self.body_color,
                hat: self.hat,
                selfie_url,
                crop_center: self.crop_center,
                skin_tone: self.skin_tone,
                hair_style: self.hair_style,
                hair_color: self.hair_color,
            },
            created_at: self.created_at.clone(),
        }
    }
}

impl MediaRecord {
    pub fn to_api(&self, scope: UrlScope<'_>) -> SubmissionItem {
        let media_url = match scope {
            UrlScope::Gm => format!("/api/gm/media/{}/file", self.id),
            UrlScope::Room => format!("/api/room/media/{}/file", self.id),
            UrlScope::Token(t) => format!("/api/submit/{t}/media/{}/file", self.id),
        };
        SubmissionItem {
            id: self.id.clone(),
            member_id: self.member_id.clone(),
            member_name: self.member_name.clone(),
            kind: self.kind,
            mime_type: self.mime_type.clone(),
            size_bytes: self.size_bytes,
            media_url,
            caption: self.caption.clone(),
            happened_at: self.happened_at.clone(),
            trivia_prompt: self.trivia_prompt.clone(),
            freeze_at_sec: self.freeze_at_sec,
            status: self.status,
            assigned_act: self.assigned_act,
            exif_stripped: self.exif_stripped,
            created_at: self.created_at.clone(),
        }
    }
}

/// Fictional demo family file (`content/demo/family.json`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoFamily {
    pub event_title: String,
    pub year: i32,
    /// Tone the demo pack plays at; a pack that names none is [`SpiceLevel::Cozy`].
    #[serde(default)]
    pub spice: Option<SpiceLevel>,
    pub members: Vec<DemoMember>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoMember {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub nickname: Option<String>,
    pub body_color: ToyColorId,
    pub hat: ToyHatId,
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[test]
fn legacy_act_tags_load_as_unassigned() {
    for tag in [r#""switchboard""#, r#""awards""#] {
        assert_eq!(serde_json::from_str::<AssignedAct>(tag).unwrap(), AssignedAct::Unassigned);
    }
}
