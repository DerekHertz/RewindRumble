//! `/api/gm/*` — GM Studio API. Mounted ONLY on the GM listener and wrapped in
//! [`crate::security::gm_guard`].

use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, Request, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use rewind_rumble_chat_parser::{parse_chat, ChatFormat, ChatStatsSummary};
use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiJson, ApiResult};
use crate::files::serve_upload;
use crate::model::{
    now_iso, CreateMemberRequest, CreateMemberResponse, DemoFamily, GmStudioOverview, InviteRecord,
    LoadSurveyPresetRequest, MemberRecord, ModerateItemRequest, OkResponse, PromptSubmission,
    SaveSurveyQuestionsRequest, SpiceLevel, SpiceSetting, SubmissionItem, SurveyPresetId, SurveyQuestion, ToyColorId, ToyHatId,
    UpdateSettingsRequest, UrlScope,
};
use crate::security::generate_token;
use crate::store::{is_safe_id, Store, SUBMISSIONS_DIR};
use crate::submit::MAX_CAPTION_CHARS;
use crate::{AppState, Limits};

pub fn router(limits: &Limits) -> Router<AppState> {
    let chat_body = limits.max_chat_bytes as usize + 1024 * 1024;
    Router::new()
        .route("/overview", get(overview))
        .route("/lineup", get(lineup))
        .route("/jeopardy-board", get(jeopardy_board).put(save_jeopardy_board))
        .route("/settings", post(update_settings))
        .route("/members", post(create_member))
        .route("/members/{member_id}", delete(delete_member))
        .route("/members/{member_id}/rotate-token", post(rotate_token))
        .route("/members/{member_id}/selfie", get(member_selfie))
        .route("/media/{item_id}", axum::routing::patch(moderate_media).delete(delete_media))
        .route("/media/{item_id}/file", get(media_file))
        .route("/prompts/{prompt_id}", axum::routing::patch(moderate_prompt).delete(delete_prompt))
        .route(
            "/chat-stats/parse",
            post(parse_chat_stats).layer(DefaultBodyLimit::max(chat_body)),
        )
        .route("/seed-demo", post(seed_demo))
        .route("/survey/questions", put(save_survey_questions))
        .route("/survey/preset", post(load_survey_preset))
        .route("/spice", get(get_spice).put(put_spice))
        .route("/feud-boards", get(crate::feud_boards::list_handler).post(crate::feud_boards::create_handler))
        .route("/feud-boards/builtins", put(crate::feud_boards::builtins_handler))
        .route("/feud-boards/{board_id}/answers", post(crate::feud_boards::append_answer_handler))
        .route("/feud-boards/{board_id}", put(crate::feud_boards::update_handler).delete(crate::feud_boards::delete_handler))
        .route("/sentence-starters", get(crate::sentence_starters::list_handler).post(crate::sentence_starters::create_handler))
        .route("/sentence-starters/builtins", put(crate::sentence_starters::builtins_handler))
        .route(
            "/sentence-starters/{starter_id}",
            put(crate::sentence_starters::update_handler).delete(crate::sentence_starters::delete_handler),
        )
        .route("/room-code", get(get_room_code))
        .route("/room-code/rotate", post(rotate_room_code))
        .route(
            "/forms-csv/preview",
            post(crate::forms_csv::preview_handler).layer(DefaultBodyLimit::max(crate::forms_csv::MAX_BODY_BYTES)),
        )
        .route(
            "/forms-csv/import",
            post(crate::forms_csv::import_handler).layer(DefaultBodyLimit::max(crate::forms_csv::MAX_BODY_BYTES)),
        )
}

/// `GET /api/gm/room-code` and `POST /api/gm/room-code/rotate`. GM-only:
/// the code is what lets a phone into `/play` on the guest listener.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomCodeInfo {
    pub code: String,
    /// What the TV QR encodes right now (public base + code, or the LAN URL).
    pub join_url: String,
    /// The live public base: a self-probed quick tunnel, else
    /// `RR_PUBLIC_BASE_URL` if set and valid.
    pub public_base_url: Option<String>,
    /// The quick tunnel's state (GM Studio's public-link pill).
    pub tunnel: crate::tunnel::TunnelStatus,
    /// The guest-listener join path, for a URL the GM builds by hand.
    pub guest_play_path: String,
    /// The room's `roomVersion`, for New Join Code's `expectVersion`.
    pub room_version: u64,
}

fn room_code_info(state: &AppState, code: String, room_version: u64) -> RoomCodeInfo {
    RoomCodeInfo {
        guest_play_path: format!("/play?room={code}"),
        code,
        join_url: crate::lobby::join_url(state),
        public_base_url: state.live_public_base(),
        tunnel: state.tunnel_status(),
        room_version,
    }
}

async fn get_room_code(State(state): State<AppState>) -> Json<RoomCodeInfo> {
    let (code, room_version) = crate::lobby::join_code_and_version(&state).await;
    Json(room_code_info(&state, code, room_version))
}

/// `POST /api/gm/room-code/rotate`'s body: the `roomVersion` the tap was made against.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RotateRoomCode {
    pub expect_version: u64,
}

/// New code; every phone on the guest listener is closed and must re-scan.
/// A paired GM device's rotation is re-checked under the lobby lock, as is
/// `expectVersion` (a second tap of the same confirm, or the host phone's
/// rotation in between, changes nothing: `409 stale_version`).
async fn rotate_room_code(
    State(state): State<AppState>,
    device: Option<axum::Extension<crate::gm_device::GmDeviceAdmission>>,
    ApiJson(body): ApiJson<RotateRoomCode>,
) -> Response {
    let device = device.map(|axum::Extension(d)| d.0);
    let (code, room_version) = match crate::lobby::rotate_join_code_as(&state, device, body.expect_version).await {
        Ok(rotated) => rotated,
        Err(crate::lobby::RotateRefusal::Unpaired) => return crate::gm_device::unpaired(),
        Err(crate::lobby::RotateRefusal::Stale) => {
            return ApiError::conflict(crate::lobby::ERROR_STALE_ROOM, "The room changed. Check and try again.").into_response();
        }
    };
    tracing::info!("room join code rotated by the GM");
    Json(room_code_info(&state, code, room_version)).into_response()
}

/// Response of `GET`/`PUT /api/gm/spice`: the tone plus how the saved
/// `/submit` survey deck relates to it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpiceStatus {
    pub spice: SpiceLevel,
    /// The saved deck is exactly the starter deck for `spice`.
    pub deck_matches_spice: bool,
    /// Saved answers to the current deck's questions (a preset swap would delete them).
    pub deck_answers: usize,
    /// `PUT` only: the untouched, unanswered starter deck was swapped for the
    /// new tone's, so `/submit` serves the matching questions on its next load.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub deck_swapped: bool,
}

/// The starter deck that matches a show tone.
pub fn starter_deck_for(spice: SpiceLevel) -> SurveyPresetId {
    match spice {
        SpiceLevel::Cozy => SurveyPresetId::Clean,
        SpiceLevel::Unhinged => SurveyPresetId::Unhinged,
    }
}

fn deck_answers(store: &Store) -> usize {
    store.survey_answers.iter().filter(|a| store.survey_questions.iter().any(|q| q.id == a.question_id)).count()
}

fn spice_status(store: &Store, deck_swapped: bool) -> SpiceStatus {
    let spice = store.settings.spice;
    SpiceStatus {
        spice,
        deck_matches_spice: store.survey_questions == crate::survey::preset(starter_deck_for(spice)),
        deck_answers: deck_answers(store),
        deck_swapped,
    }
}

async fn get_spice(State(state): State<AppState>) -> Json<SpiceStatus> {
    Json(spice_status(&*state.store.lock().await, false))
}

/// answered deck is never touched (GM Studio offers a one-click preset load).
async fn put_spice(State(state): State<AppState>, ApiJson(req): ApiJson<SpiceSetting>) -> ApiResult<Json<SpiceStatus>> {
    let mut store = state.store.lock().await;
    let target = crate::survey::preset(starter_deck_for(req.spice));
    // Today's starter decks, or a pre-`feud-*` one from an older workspace.
    let untouched_starter = crate::survey::is_untouched_starter(&store.survey_questions);
    let swap = untouched_starter && deck_answers(&store) == 0 && store.survey_questions != target;
    if swap {
        replace_survey_deck(&mut store, target)?;
    }
    store.settings.spice = req.spice;
    store.save_settings()?;
    Ok(Json(spice_status(&store, swap)))
}

pub(crate) fn build_overview(state: &AppState, store: &Store) -> GmStudioOverview {
    GmStudioOverview {
        event_title: store.settings.event_title.clone(),
        year: store.settings.year,
        blind_box_mode: store.settings.blind_box_mode,
        lan_submit_base_url: state.config.lan_submit_base_url.clone(),
        tunnel_submit_base_url: store.settings.tunnel_submit_base_url.clone(),
        live_quick_tunnel_url: live_quick_tunnel_url(state),
        members: store.members.iter().map(|m| m.to_api(UrlScope::Gm)).collect(),
        invites: store.invites.clone(),
        media: store.media.iter().map(|m| m.to_api(UrlScope::Gm)).collect(),
        prompts: store.prompts.clone(),
        chat_stats: store.chat_stats.clone(),
        playable_survey_says: crate::show::playable_surveys(&store.feud).count(),
        imported_hot_seat_rounds: crate::show::playable_imported_feud_rounds(
            &store.feud,
            &store.members.iter().map(|m| (m.id.clone(), m.name.clone())).collect::<Vec<_>>(),
        ),
        survey_questions: store.survey_questions.clone(),
        survey_answers: store.survey_answers.clone(),
    }
}

async fn overview(State(state): State<AppState>) -> Json<GmStudioOverview> {
    let store = state.store.lock().await;
    Json(build_overview(&state, &store))
}

fn validate_name(name: &str, field: &'static str, max: usize) -> ApiResult<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > max || n.chars().any(char::is_control) {
        return Err(ApiError::bad_request(
            "invalid_name",
            format!("{field} must be 1–{max} characters"),
        ));
    }
    Ok(n.to_string())
}

/// DER-71: the supervised quick tunnel's self-probed URL, only while live.
fn live_quick_tunnel_url(state: &AppState) -> Option<String> {
    let t = state.tunnel_status();
    (t.state == crate::tunnel::TunnelState::Public).then_some(t.public_url).flatten()
}

/// A saved invite base: an absolute http(s) URL with a host and nothing that
/// could smuggle markup or credentials. A `trycloudflare.com` URL is allowed
/// (DER-71: a manually run cloudflared); GM Studio prefers a live supervised
/// quick tunnel over it, so a stale one never wins after a restart.
fn validate_tunnel_url(url: &str) -> ApiResult<String> {
    let u = url.trim().trim_end_matches('/');
    let invalid = || ApiError::bad_request("invalid_url", "tunnelSubmitBaseUrl must be an https:// URL");
    let ok = (u.starts_with("https://") || u.starts_with("http://"))
        && u.len() <= 300
        && !u.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '<' | '>' | '\\'))
        // A third slash (`https:///@host`) leaves an empty raw authority that `Url::parse` would still accept.
        && !u.split_once("://").is_some_and(|(_, rest)| rest.starts_with('/'))
        // `@` is refused anywhere in the authority: `Url::parse` drops an empty userinfo (`https://@host`), so
        // checking the parsed username alone would still save the raw string with its `@`. A path `@` is fine.
        && !authority(u).contains('@');
    if !ok {
        return Err(invalid());
    }
    let parsed = url::Url::parse(u).map_err(|_| invalid())?;
    let host_ok = parsed.host_str().is_some_and(|h| !h.is_empty());
    if !host_ok || !parsed.username().is_empty() || parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(invalid());
    }
    Ok(u.to_string())
}

/// The raw authority of an `http(s)://` URL: between `://` and the first `/`, `?` or `#`.
fn authority(u: &str) -> &str {
    let rest = u.split_once("://").map_or(u, |(_, r)| r);
    rest.find(['/', '?', '#']).map_or(rest, |i| &rest[..i])
}

async fn update_settings(
    State(state): State<AppState>,
    ApiJson(req): ApiJson<UpdateSettingsRequest>,
) -> ApiResult<Json<GmStudioOverview>> {
    let title = req.event_title.as_deref().map(|t| validate_name(t, "eventTitle", 120)).transpose()?;
    if req.year.is_some_and(|y| !(1970..=2100).contains(&y)) {
        return Err(ApiError::bad_request("invalid_year", "year must be between 1970 and 2100"));
    }
    let tunnel = match &req.tunnel_submit_base_url {
        Some(Some(u)) if !u.trim().is_empty() => Some(Some(validate_tunnel_url(u)?)),
        Some(_) => Some(None),
        None => None,
    };
    let mut store = state.store.lock().await;
    if let Some(t) = title {
        store.settings.event_title = t;
    }
    if let Some(y) = req.year {
        store.settings.year = y;
    }
    if let Some(b) = req.blind_box_mode {
        store.settings.blind_box_mode = b;
    }
    if let Some(t) = tunnel {
        store.settings.tunnel_submit_base_url = t;
    }
    store.save_settings()?;
    Ok(Json(build_overview(&state, &store)))
}

fn new_invite(member: &MemberRecord) -> InviteRecord {
    InviteRecord {
        member_id: member.id.clone(),
        member_name: member.name.clone(),
        token: generate_token(),
        created_at: now_iso(),
        last_submitted_at: None,
        submission_count: 0,
        revoked: false,
    }
}

async fn create_member(
    State(state): State<AppState>,
    ApiJson(req): ApiJson<CreateMemberRequest>,
) -> ApiResult<Json<CreateMemberResponse>> {
    let name = validate_name(&req.name, "name", 60)?;
    let nickname = req
        .nickname
        .as_deref()
        .filter(|n| !n.trim().is_empty())
        .map(|n| validate_name(n, "nickname", 40))
        .transpose()?;
    let mut store = state.store.lock().await;
    if store.members.len() >= state.config.limits.max_members as usize {
        return Err(ApiError::conflict("member_limit_reached", "Too many family members"));
    }
    let member = MemberRecord {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        nickname,
        body_color: ToyColorId::ALL[store.members.len() % ToyColorId::ALL.len()],
        hat: ToyHatId::None,
        crop_center: None,
        skin_tone: None,
        hair_style: None,
        hair_color: None,
        selfie: None,
        created_at: now_iso(),
    };
    let invite = new_invite(&member);
    store.members.push(member.clone());
    store.invites.retain(|i| i.member_id != member.id);
    store.invites.push(invite.clone());
    store.save_members()?;
    store.save_invites()?;
    Ok(Json(CreateMemberResponse {
        member: member.to_api(UrlScope::Gm),
        invite,
    }))
}

async fn rotate_token(
    State(state): State<AppState>,
    Path(member_id): Path<String>,
) -> ApiResult<Json<InviteRecord>> {
    let mut store = state.store.lock().await;
    let member = store.member(&member_id).ok_or_else(ApiError::not_found)?.clone();
    let invite = match store.invites.iter_mut().find(|i| i.member_id == member_id) {
        Some(inv) => {
            inv.token = generate_token();
            inv.revoked = false;
            inv.member_name = member.name.clone();
            inv.clone()
        }
        None => {
            let inv = new_invite(&member);
            store.invites.push(inv.clone());
            inv
        }
    };
    store.refresh_invite_stats(&member_id, None);
    store.save_invites()?;
    let invite = store
        .invites
        .iter()
        .find(|i| i.member_id == member_id)
        .cloned()
        .unwrap_or(invite);
    Ok(Json(invite))
}

async fn delete_member(
    State(state): State<AppState>,
    Path(member_id): Path<String>,
) -> ApiResult<Json<OkResponse>> {
    let mut store = state.store.lock().await;
    let idx = store
        .members
        .iter()
        .position(|m| m.id == member_id)
        .ok_or_else(ApiError::not_found)?;
    // Bingo first: the new bingo.json is durable before anything changes in
    // memory, and the proof photos are unlinked only after every save succeeded.
    crate::bingo::forget_member(&mut store, &member_id)?;
    store.members.remove(idx);
    // Revoke (remove) the invite and every submission owned by the member.
    store.invites.retain(|i| i.member_id != member_id);
    store.media.retain(|m| m.member_id != member_id);
    store.prompts.retain(|p| p.member_id != member_id);
    for p in store.prompts.iter_mut() {
        if p.about_member_id.as_deref() == Some(member_id.as_str()) {
            p.about_member_id = None;
        }
    }
    // Their own survey answers go, and so do "Most Likely To" picks of them
    // (an answer without a target no longer fits its question).
    store.survey_answers.retain(|a| a.member_id != member_id);
    store.prune_survey_answers();
    // DER-76: their Family Feud pitches go too.
    if store.feud_boards.pitches_by(&member_id) > 0 {
        let mut book = store.feud_boards.clone();
        book.boards.retain(|b| b.author_member_id.as_deref() != Some(member_id.as_str()));
        store.replace_feud_boards(book)?;
    }
    // DER-79: and their sentence starters.
    if store.sentence_starters.pitches_by(&member_id) > 0 {
        let mut book = store.sentence_starters.clone();
        book.starters.retain(|s| s.author_member_id.as_deref() != Some(member_id.as_str()));
        store.replace_sentence_starters(book)?;
    }
    store.save_invites()?;
    store.save_members()?;
    store.save_media()?;
    store.save_prompts()?;
    store.save_survey_answers()?;
    if is_safe_id(&member_id) {
        let _ = std::fs::remove_dir_all(store.member_dir(&member_id));
    }
    crate::bingo::remove_member_files(&store, &member_id);
    Ok(Json(OkResponse { ok: true }))
}

async fn member_selfie(
    State(state): State<AppState>,
    Path(member_id): Path<String>,
    req: Request,
) -> ApiResult<Response> {
    let (path, mime) = {
        let store = state.store.lock().await;
        let m = store.member(&member_id).ok_or_else(ApiError::not_found)?;
        let s = m.selfie.as_ref().ok_or_else(ApiError::not_found)?;
        (store.member_dir(&m.id).join(&s.file_name), s.mime_type.clone())
    };
    Ok(serve_upload(path, &mime, req).await)
}

async fn moderate_media(
    State(state): State<AppState>,
    Path(item_id): Path<String>,
    ApiJson(req): ApiJson<ModerateItemRequest>,
) -> ApiResult<Json<SubmissionItem>> {
    if let Some(c) = &req.caption {
        if c.chars().count() > MAX_CAPTION_CHARS {
            return Err(ApiError::bad_request("field_too_long", "caption is too long"));
        }
    }
    if req.trivia_prompt.as_deref().is_some_and(|t| t.chars().count() > MAX_CAPTION_CHARS) {
        return Err(ApiError::bad_request("field_too_long", "triviaPrompt is too long"));
    }
    if let Some(Some(f)) = req.freeze_at_sec {
        if !f.is_finite() || f < 0.0 {
            return Err(ApiError::bad_request("invalid_freeze", "freezeAtSec must be >= 0"));
        }
    }
    let mut store = state.store.lock().await;
    let item = store
        .media
        .iter_mut()
        .find(|m| m.id == item_id)
        .ok_or_else(ApiError::not_found)?;
    if let Some(raw) = req.happened_at {
        item.happened_at = raw.as_deref().filter(|s| !s.trim().is_empty()).map(crate::submit::validate_happened_at).transpose()?;
    }
    if let Some(s) = req.status {
        item.status = s;
    }
    if let Some(a) = req.assigned_act {
        item.assigned_act = a;
    }
    if let Some(c) = req.caption {
        item.caption = c.trim().to_string();
    }
    if let Some(t) = req.trivia_prompt {
        item.trivia_prompt = Some(t.trim().to_string()).filter(|t| !t.is_empty());
    }
    if let Some(f) = req.freeze_at_sec {
        item.freeze_at_sec = f;
    }
    let out = item.to_api(UrlScope::Gm);
    store.save_media()?;
    Ok(Json(out))
}

async fn delete_media(
    State(state): State<AppState>,
    Path(item_id): Path<String>,
) -> ApiResult<Json<OkResponse>> {
    let mut store = state.store.lock().await;
    let idx = store
        .media
        .iter()
        .position(|m| m.id == item_id)
        .ok_or_else(ApiError::not_found)?;
    let removed = store.media.remove(idx);
    store.refresh_invite_stats(&removed.member_id, None);
    store.save_media()?;
    store.save_invites()?;
    let _ = std::fs::remove_file(store.member_dir(&removed.member_id).join(&removed.file_name));
    Ok(Json(OkResponse { ok: true }))
}

async fn media_file(
    State(state): State<AppState>,
    Path(item_id): Path<String>,
    req: Request,
) -> ApiResult<Response> {
    let (path, mime) = {
        let store = state.store.lock().await;
        match store.media.iter().find(|m| m.id == item_id) {
            Some(item) => (store.member_dir(&item.member_id).join(&item.file_name), item.mime_type.clone()),
            // Bingo proof photos share this route (they are never player-visible).
            None => crate::bingo::media_file(&store, &item_id).ok_or_else(ApiError::not_found)?,
        }
    };
    let width = crate::files::parse_display_width(req.uri().query());
    Ok(crate::files::serve_upload_resized(path, &mime, width, &state.photo_cache, req).await)
}

async fn moderate_prompt(
    State(state): State<AppState>,
    Path(prompt_id): Path<String>,
    ApiJson(req): ApiJson<ModerateItemRequest>,
) -> ApiResult<Json<PromptSubmission>> {
    let mut store = state.store.lock().await;
    let validate = |value: String, limit: usize| {
        let text = value.trim();
        if text.is_empty() || text.chars().count() > limit {
            return Err(ApiError::bad_request("bad_request", "Prompt and answer must be non-empty and within the character limits"));
        }
        Ok(text.to_owned())
    };
    let prompt = req.prompt_text.map(|s| validate(s, crate::submit::MAX_PROMPT_CHARS)).transpose()?;
    let answer = req.answer_text.map(|s| validate(s, crate::submit::MAX_ANSWER_CHARS)).transpose()?;
    let about = req.about_member_id.map(|id| id.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()));
    let name = req.about_name.map(|value| {
        value.map(|s| s.replace(char::is_control, " ").trim().to_owned()).filter(|s| !s.is_empty())
    });
    if let Some(Some(name)) = &name {
        if name.chars().count() > 80 || matches!(about, Some(Some(_))) {
            return Err(ApiError::bad_request("bad_request", "Use one roster member or a name of at most 80 characters"));
        }
    }
    if about.as_ref().and_then(Option::as_ref).is_some_and(|id| store.member(id).is_none()) {
        return Err(ApiError::bad_request("bad_request", "Unknown roster member"));
    }
    let p = store
        .prompts
        .iter_mut()
        .find(|p| p.id == prompt_id)
        .ok_or_else(ApiError::not_found)?;
    if let Some(s) = req.status {
        p.status = s;
    }
    if let Some(a) = req.assigned_act {
        p.assigned_act = a;
    }
    if let Some(text) = prompt {
        p.prompt_text = text;
    }
    if let Some(text) = answer {
        p.answer_text = text;
    }
    if let Some(id) = about {
        if id.is_some() {
            p.about_name = None;
        }
        p.about_member_id = id;
    }
    if let Some(name) = name {
        if name.is_some() {
            p.about_member_id = None;
        }
        p.about_name = name;
    }
    let out = p.clone();
    store.save_prompts()?;
    Ok(Json(out))
}

async fn delete_prompt(
    State(state): State<AppState>,
    Path(prompt_id): Path<String>,
) -> ApiResult<Json<OkResponse>> {
    let mut store = state.store.lock().await;
    let idx = store
        .prompts
        .iter()
        .position(|p| p.id == prompt_id)
        .ok_or_else(ApiError::not_found)?;
    let removed = store.prompts.remove(idx);
    store.refresh_invite_stats(&removed.member_id, None);
    store.save_prompts()?;
    store.save_invites()?;
    Ok(Json(OkResponse { ok: true }))
}

/// Parses an uploaded chat export entirely in memory. The raw log is never
/// written to disk — only the aggregate summary is persisted.
async fn parse_chat_stats(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> ApiResult<Json<ChatStatsSummary>> {
    let max = state.config.limits.max_chat_bytes as usize;
    let mut raw: Option<Vec<u8>> = None;
    let mut format: Option<String> = None;
    let mut year: Option<String> = None;
    while let Some(mut field) = multipart.next_field().await? {
        match field.name() {
            Some("file") => {
                let mut buf = Vec::new();
                while let Some(chunk) = field.chunk().await? {
                    if buf.len() + chunk.len() > max {
                        return Err(ApiError::too_large("Chat export is too large"));
                    }
                    buf.extend_from_slice(&chunk);
                }
                raw = Some(buf);
            }
            Some("format") => format = Some(crate::upload::read_text_field(field, 64).await?),
            Some("year") => year = Some(crate::upload::read_text_field(field, 16).await?),
            _ => {}
        }
    }
    let raw = raw.ok_or_else(|| ApiError::bad_request("missing_file", "Attach the chat export in the `file` field"))?;
    let format: ChatFormat = format
        .as_deref()
        .unwrap_or("")
        .parse()
        .map_err(|_| ApiError::bad_request("invalid_format", "format must be whatsapp, imessage-csv, discord-json or generic-csv"))?;
    let year_filter = match year.as_deref().map(str::trim) {
        None | Some("") | Some("null") => None,
        Some(y) => Some(
            y.parse::<i32>()
                .ok()
                .filter(|y| (1970..=2100).contains(y))
                .ok_or_else(|| ApiError::bad_request("invalid_year", "year must be a number like 2026"))?,
        ),
    };
    let summary = tokio::task::spawn_blocking(move || {
        let text = String::from_utf8_lossy(&raw);
        parse_chat(format, &text, year_filter, &now_iso())
    })
    .await
    .map_err(ApiError::internal)?
    .map_err(|e| ApiError::bad_request("unparseable_chat", e.to_string()))?;

    let mut store = state.store.lock().await;
    store.chat_stats = Some(summary.clone());
    store.save_chat_stats()?;
    Ok(Json(summary))
}

#[derive(Deserialize)]
struct SeedQuery {
    force: Option<String>,
}

async fn seed_demo(
    State(state): State<AppState>,
    Query(q): Query<SeedQuery>,
) -> ApiResult<Json<GmStudioOverview>> {
    let force = matches!(q.force.as_deref(), Some("true" | "1" | "yes"));
    let bytes = tokio::fs::read(&state.config.demo_path)
        .await
        .map_err(|e| ApiError::internal(format!("demo file {:?}: {e}", state.config.demo_path)))?;
    let demo: DemoFamily = serde_json::from_slice(&bytes).map_err(ApiError::internal)?;
    if demo.members.iter().any(|m| !is_safe_id(&m.id)) {
        return Err(ApiError::internal("demo member ids must be [A-Za-z0-9_-]"));
    }
    let now = now_iso();
    let members: Vec<MemberRecord> = demo
        .members
        .iter()
        .map(|m| MemberRecord {
            id: m.id.clone(),
            name: m.name.clone(),
            nickname: m.nickname.clone(),
            body_color: m.body_color,
            hat: m.hat,
            crop_center: None,
            skin_tone: None,
            hair_style: None,
            hair_color: None,
            selfie: None,
            created_at: now.clone(),
        })
        .collect();
    // Parsed before the lock so a bad demo bingo file leaves the workspace untouched.
    let bingo_path = state.config.demo_path.with_file_name("bingo.json");
    let bingo_cards = crate::bingo::load_demo_cards(&bingo_path, &members, demo.year).map_err(ApiError::internal)?;
    // The demo pack's own Family Feud bank, if it ships one; otherwise none, so a
    // previous workspace's imported rounds never play for the demo family.
    let feud_path = state.config.demo_path.with_file_name(crate::feud::FEUD_FILE);
    let demo_feud: Option<crate::feud::FeudBank> = match tokio::fs::read(&feud_path).await {
        Ok(b) => Some(serde_json::from_slice(&b).map_err(ApiError::internal)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(ApiError::internal(format!("demo feud file {feud_path:?}: {e}"))),
    };
    // DER-76: the demo pack's Family Feud boards (a pitch by a demo member), if
    // it ships them; otherwise built-ins only (no old workspace's pitches).
    let boards_path = state.config.demo_path.with_file_name(crate::feud_boards::FEUD_BOARDS_FILE);
    let mut demo_boards: crate::feud_boards::FeudBoardBook = match tokio::fs::read(&boards_path).await {
        Ok(b) => serde_json::from_slice(&b).map_err(ApiError::internal)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Default::default(),
        Err(e) => return Err(ApiError::internal(format!("demo feud boards file {boards_path:?}: {e}"))),
    };
    // DER-181: the demo family always plays the built-ins.
    demo_boards.include_builtins = true;

    let mut store = state.store.lock().await;
    let jeopardy = store.dir().join(crate::jeopardy_board::FILE);
    let has_data = !store.members.is_empty() || !store.media.is_empty() || !store.prompts.is_empty();
    if !force && (has_data || jeopardy.try_exists()?) {
        return Err(ApiError::conflict(
            "workspace_not_empty",
            "The workspace already has family data; pass ?force=true to replace it with the demo family",
        ));
    }
    // Bingo first: the reseeded bingo.json is durable before any in-memory state
    // changes, and the old proof photos are unlinked only after that write.
    crate::bingo::replace_all(&mut store, bingo_cards)?;
    match std::fs::remove_file(jeopardy) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    match demo_feud {
        Some(bank) => {
            store.feud = bank;
            store.save_feud()?;
        }
        None => {
            match std::fs::remove_file(store.dir().join(crate::feud::FEUD_FILE)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
            store.feud = crate::feud::FeudBank::default();
        }
    }
    store.replace_feud_boards(demo_boards)?;
    // DER-79: the demo family plays the built-in sentence starters (no old
    // workspace's pitches).
    store.replace_sentence_starters(Default::default())?;
    if has_data {
        let _ = std::fs::remove_dir_all(store.dir().join(SUBMISSIONS_DIR));
        std::fs::create_dir_all(store.dir().join(SUBMISSIONS_DIR))?;
    }
    store.members = members;
    store.invites = store.members.iter().map(new_invite).collect();
    store.media.clear();
    store.prompts.clear();
    store.survey_answers.clear();
    store.settings.event_title = demo.event_title;
    store.settings.year = demo.year;
    store.settings.spice = demo.spice.unwrap_or(SpiceLevel::Cozy);
    store.save_settings()?;
    store.save_members()?;
    store.save_invites()?;
    store.save_media()?;
    store.save_prompts()?;
    store.save_survey_answers()?;
    Ok(Json(build_overview(&state, &store)))
}

/// Replaces the whole ordered deck (add / edit / reorder / delete in one call).
/// Answers to removed questions, or that no longer fit an edited question, are deleted.
async fn save_survey_questions(
    State(state): State<AppState>,
    ApiJson(req): ApiJson<SaveSurveyQuestionsRequest>,
) -> ApiResult<Json<GmStudioOverview>> {
    let questions = crate::survey::validate_questions(req.questions)?;
    let mut store = state.store.lock().await;
    replace_survey_deck(&mut store, questions)?;
    Ok(Json(build_overview(&state, &store)))
}

/// Loads a starter deck in place of the current one. Preset ids are stable, so
/// reloading the deck that is already active keeps every answer.
///
/// With `expectAnswerCount`, the live answer count is checked under the same
/// store lock as the swap: more answers than the GM confirmed is a `409`
/// (`answers_exist`, with the live `answerCount`) and nothing is touched.
async fn load_survey_preset(
    State(state): State<AppState>,
    ApiJson(req): ApiJson<LoadSurveyPresetRequest>,
) -> ApiResult<Response> {
    let questions = crate::survey::preset(req.preset);
    let mut store = state.store.lock().await;
    let live = deck_answers(&store);
    if req.expect_answer_count.is_some_and(|expected| live > expected) {
        let message = format!("{live} answer{} to the current questions would be dropped; confirm again", if live == 1 { "" } else { "s" });
        let body = serde_json::json!({ "error": message, "code": "answers_exist", "answerCount": live });
        return Ok((axum::http::StatusCode::CONFLICT, Json(body)).into_response());
    }
    replace_survey_deck(&mut store, questions)?;
    Ok(Json(build_overview(&state, &store)).into_response())
}

fn replace_survey_deck(store: &mut Store, questions: Vec<SurveyQuestion>) -> ApiResult<()> {
    store.survey_questions = questions;
    store.prune_survey_answers();
    store.save_survey_questions()?;
    store.save_survey_answers()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_tunnel_url;

    #[test]
    fn tunnel_url_rejects_any_userinfo_even_empty() {
        for bad in ["https://@example.com", "https://:@example.com", "https://user@example.com", "http://@example.com/"] {
            let err = validate_tunnel_url(bad).expect_err(bad);
            assert_eq!(err.status, axum::http::StatusCode::BAD_REQUEST, "{bad}");
            assert_eq!(err.code, "invalid_url", "{bad}");
        }
        assert_eq!(validate_tunnel_url("https://example.com/").unwrap(), "https://example.com");
    }

    #[test]
    fn tunnel_url_allows_at_in_the_path() {
        assert_eq!(validate_tunnel_url("https://example.com/teams/@family").unwrap(), "https://example.com/teams/@family");
        assert!(validate_tunnel_url("https://user@example.com/teams/@family").is_err());
    }

    #[test]
    fn tunnel_url_rejects_an_extra_slash_after_the_scheme() {
        for bad in ["https:///@example.com", "https:///example.com", "http:///example.com"] {
            let err = validate_tunnel_url(bad).expect_err(bad);
            assert_eq!(err.status, axum::http::StatusCode::BAD_REQUEST, "{bad}");
            assert_eq!(err.code, "invalid_url", "{bad}");
        }
        assert_eq!(validate_tunnel_url("https://example.com/teams/@family").unwrap(), "https://example.com/teams/@family");
    }
}

async fn lineup(State(state): State<AppState>) -> Json<serde_json::Value> {
    let src = crate::lobby::deck_source(&state).await;
    Json(crate::show::ShowDeck::build(&src, 0, 0).lineup())
}

async fn jeopardy_board(State(state): State<AppState>) -> Json<crate::jeopardy_board::Board> {
    use crate::model::SubmissionStatus::Approved;
    let store = state.store.lock().await;
    let Some(mut board) = crate::lobby::saved_jeopardy(&store) else { return Json(Default::default()) };
    // Repair only the editor copy. Runtime and PUT still require a fully valid board.
    for clue in board.categories.iter_mut().flat_map(|c| &mut c.clues) {
        clue.subject_member_id = clue.subject_member_id.take().filter(|id| store.members.iter().any(|m| &m.id == id));
        clue.media_id = clue.media_id.take().filter(|id| store.media.iter().any(|m| &m.id == id && m.status == Approved));
        clue.prompt_id = clue.prompt_id.take().filter(|id| store.prompts.iter().any(|p| &p.id == id && p.status == Approved));
    }
    Json(validate_jeopardy(&store, board).unwrap_or_default())
}

fn validate_jeopardy(store: &Store, board: crate::jeopardy_board::Board) -> Result<crate::jeopardy_board::Board, &'static str> {
    let members: Vec<_> = store.members.iter().map(|m| (m.id.clone(), m.name.clone())).collect();
    let media: Vec<_> = store.media.iter().map(|m| m.to_api(UrlScope::Room)).collect();
    board.validate(&members, &media, &store.prompts)
}

async fn save_jeopardy_board(
    State(state): State<AppState>,
    ApiJson(board): ApiJson<crate::jeopardy_board::Board>,
) -> ApiResult<Json<crate::jeopardy_board::Board>> {
    let store = state.store.lock().await;
    let board = validate_jeopardy(&store, board)
        .map_err(|reason| ApiError::bad_request("invalid_board", reason))?;
    let bytes = serde_json::to_vec_pretty(&board).map_err(ApiError::internal)?;
    crate::store::atomic_write(&state.config.data_dir.join(crate::jeopardy_board::FILE), &bytes)?;
    Ok(Json(board))
}
