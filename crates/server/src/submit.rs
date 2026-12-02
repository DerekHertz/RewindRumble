//! `/api/submit/{token}/*` — the write-only, blind-drop player API.
//!
//! Every handler resolves the token in constant time to exactly one member and
//! only ever reads/modifies records owned by that member. Unknown, revoked or
//! foreign IDs all produce the same `404`.

use axum::extract::{DefaultBodyLimit, Multipart, Path, Request, State};
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::{middleware, Json, Router};

use crate::error::{ApiError, ApiJson, ApiResult};
use crate::files::serve_upload;
use crate::model::{
    now_iso, AssignedAct, CreatePromptRequest, FamilyChoice, FamilyMember, MediaRecord, OkResponse,
    PromptSubmission, StoredFile, SubmissionItem, SubmissionStatus, SubmitLimits,
    SubmitSessionResponse, UpdateAvatarRequest, UrlScope,
};
use crate::security::{find_invite, submit_headers};
use crate::upload::{persist, read_text_field, receive_file, UploadLimits, UploadPolicy};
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
        .layer(middleware::from_fn(submit_headers))
}

/// Resolves `token` → member id (constant-time); mutating calls are rate limited.
async fn authorize(state: &AppState, token: &str, mutating: bool) -> ApiResult<String> {
    let member_id = {
        let store = state.store.lock().await;
        let inv = find_invite(&store.invites, token).ok_or_else(ApiError::not_found)?;
        if store.member(&inv.member_id).is_none() {
            return Err(ApiError::not_found());
        }
        inv.member_id.clone()
    };
    if mutating && !state.limiter.try_acquire(&member_id) {
        return Err(ApiError::rate_limited());
    }
    Ok(member_id)
}

fn char_len(s: &str) -> usize {
    s.chars().count()
}

async fn session(State(state): State<AppState>, Path(token): Path<String>) -> ApiResult<Json<SubmitSessionResponse>> {
    let member_id = authorize(&state, &token, false).await?;
    let store = state.store.lock().await;
    let member = store.member(&member_id).ok_or_else(ApiError::not_found)?;
    let scope = UrlScope::Token(&token);
    let limits = &state.config.limits;
    Ok(Json(SubmitSessionResponse {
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
        limits: SubmitLimits {
            max_photo_bytes: limits.max_photo_bytes,
            max_video_bytes: limits.max_video_bytes,
            max_items_per_member: limits.max_items_per_member,
        },
    }))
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
    let member = store.member_mut(&member_id).ok_or_else(ApiError::not_found)?;
    member.body_color = req.body_color;
    member.hat = req.hat;
    member.crop_center = req.crop_center;
    let out = member.to_api(UrlScope::Token(&token));
    store.save_members()?;
    Ok(Json(out))
}

async fn upload_selfie(
    State(state): State<AppState>,
    Path(token): Path<String>,
    mut multipart: Multipart,
) -> ApiResult<Json<FamilyMember>> {
    let member_id = authorize(&state, &token, true).await?;
    let limits = &state.config.limits;
    let (quota_remaining, tmp_dir, member_dir) = {
        let store = state.store.lock().await;
        let old = store
            .member(&member_id)
            .and_then(|m| m.selfie.as_ref())
            .map_or(0, |s| s.size_bytes);
        (
            limits.disk_quota_bytes.saturating_sub(store.disk_usage() - old),
            store.tmp_dir(),
            store.member_dir(&member_id),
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
    let sniffed = upload.sniffed;
    let file_name = format!("selfie.{}", sniffed.ext);
    let dest = member_dir.join(&file_name);
    let (size, stripped) = persist(upload, dest.clone()).await?;

    let mut store = state.store.lock().await;
    let Some(member) = store.member_mut(&member_id) else {
        let _ = std::fs::remove_file(&dest);
        return Err(ApiError::not_found());
    };
    let old_name = member.selfie.as_ref().map(|s| s.file_name.clone());
    member.selfie = Some(StoredFile {
        file_name: file_name.clone(),
        mime_type: sniffed.mime.to_string(),
        size_bytes: size,
        exif_stripped: stripped,
        updated_at: now_iso(),
    });
    let out = member.to_api(UrlScope::Token(&token));
    store.save_members()?;
    if let Some(old) = old_name.filter(|o| *o != file_name) {
        let _ = std::fs::remove_file(member_dir.join(old));
    }
    Ok(Json(out))
}

async fn get_selfie(State(state): State<AppState>, Path(token): Path<String>, req: Request) -> ApiResult<Response> {
    let member_id = authorize(&state, &token, false).await?;
    let (path, mime) = {
        let store = state.store.lock().await;
        let member = store.member(&member_id).ok_or_else(ApiError::not_found)?;
        let selfie = member.selfie.as_ref().ok_or_else(ApiError::not_found)?;
        (store.member_dir(&member_id).join(&selfie.file_name), selfie.mime_type.clone())
    };
    Ok(serve_upload(path, &mime, req).await)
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
    let (quota_remaining, tmp_dir, member_dir) = {
        let store = state.store.lock().await;
        if store.media_count(&member_id) >= max_items {
            return Err(limit_err());
        }
        (
            limits.disk_quota_bytes.saturating_sub(store.disk_usage()),
            store.tmp_dir(),
            store.member_dir(&member_id),
        )
    };

    let mut upload = None;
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

    let id = uuid::Uuid::new_v4().to_string();
    let sniffed = upload.sniffed;
    let file_name = format!("{id}.{}", sniffed.ext);
    let dest = member_dir.join(&file_name);
    let (size, stripped) = persist(upload, dest.clone()).await?;

    let mut store = state.store.lock().await;
    let member_name = match store.member(&member_id) {
        Some(m) if store.media_count(&member_id) < max_items => m.name.clone(),
        found => {
            let _ = std::fs::remove_file(&dest);
            return Err(if found.is_none() { ApiError::not_found() } else { limit_err() });
        }
    };
    let now = now_iso();
    let record = MediaRecord {
        id,
        member_id: member_id.clone(),
        member_name,
        kind: sniffed.kind,
        mime_type: sniffed.mime.to_string(),
        size_bytes: size,
        file_name,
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
