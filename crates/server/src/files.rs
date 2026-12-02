//! Serving stored uploads with HTTP Range support (video scrubbing) and
//! defensive headers.

use std::path::PathBuf;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use tower::ServiceExt;
use tower_http::services::ServeFile;

use crate::error::ApiError;

/// Streams `path` (Range/HEAD/conditional handled by `ServeFile`) with the
/// stored, sniffed MIME type and a sandboxing CSP.
pub async fn serve_upload(path: PathBuf, mime: &str, req: Request) -> Response {
    if !tokio::fs::try_exists(&path).await.unwrap_or(false) {
        return ApiError::not_found().into_response();
    }
    let res = match ServeFile::new(&path).oneshot(req).await {
        Ok(r) => r,
        Err(e) => return ApiError::internal(e).into_response(),
    };
    if res.status() == StatusCode::NOT_FOUND {
        return ApiError::not_found().into_response();
    }
    let mut res = res.map(Body::new);
    let h = res.headers_mut();
    if let Ok(v) = HeaderValue::from_str(mime) {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    res
}
