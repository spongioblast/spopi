// ABOUTME: HTTP auth helpers for loopback trust, page origin, and the public-route allowlist.
// ABOUTME: Split out of host_server/mod.rs so the facade can stay a composition root.

use axum::body::Body;
use axum::extract::connect_info::ConnectInfo;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::Response;
use std::str::FromStr;

/// A browser sends Origin on WebSocket upgrades and on cross-site requests.
/// Only the host's own page may use the loopback API.
///
/// No header is allowed: the bridge, scripts, and `agent-browser` do not send one.
/// `Origin: null` is an opaque origin and is refused.
pub(crate) fn origin_allowed(headers: &HeaderMap, own_origin: &str) -> bool {
    let Some(value) = headers.get(axum::http::header::ORIGIN) else {
        return true;
    };
    let Ok(origin) = value.to_str() else {
        return false;
    };
    // Workspace windows load `http://127.0.0.1:<port>` (`own_origin`). The startup
    // error window is Tauri's app URL and sends one of the two protocol origins.
    origin == own_origin
        || origin == "tauri://localhost"
        || origin == "http://tauri.localhost"
        || localhost_same_port(origin, own_origin)
}

/// `http://localhost:<same port>` is the same host opened by name.
fn localhost_same_port(origin: &str, own_origin: &str) -> bool {
    let Some(port) = own_origin.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    let Some(candidate) = origin.strip_prefix("http://localhost:") else {
        return false;
    };
    !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) && candidate == port
}

pub(crate) fn reject_origin() -> Response {
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"error":{"code":"origin_not_allowed"}}"#))
        .expect("origin response is valid")
}

pub(crate) fn is_public_http_request(method: &Method, path: &str) -> bool {
    if !path.starts_with("/v2/") && !path.starts_with("/api/") && !path.starts_with("/health/") {
        return true;
    }
    method == Method::GET && matches!(path, "/health" | "/v2/ws")
}

fn loopback_peer(peer: ConnectInfo<std::net::SocketAddr>) -> bool {
    peer.0.ip().is_loopback()
}

fn loopback_authority(headers: &HeaderMap, uri: &Uri) -> bool {
    let authority = headers
        .get(axum::http::header::HOST)
        .and_then(|value| value.to_str().ok())
        .or_else(|| uri.authority().map(|authority| authority.as_str()));
    let Some(authority) = authority else {
        return false;
    };
    let Ok(authority) = axum::http::uri::Authority::from_str(authority) else {
        return false;
    };
    let host = authority.host().trim_matches(['[', ']']);
    crate::platform::loopback::is_loopback_host(host)
}

pub(crate) fn trusted_loopback_request(
    peer: ConnectInfo<std::net::SocketAddr>,
    headers: &HeaderMap,
    uri: &Uri,
) -> bool {
    loopback_peer(peer) && loopback_authority(headers, uri)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderValue, Method};

    #[test]
    fn health_and_static_paths_are_public() {
        assert!(is_public_http_request(&Method::GET, "/health"));
        assert!(is_public_http_request(&Method::GET, "/app"));
        assert!(!is_public_http_request(&Method::GET, "/api/files/content"));
    }

    #[test]
    fn loopback_host_header_is_required() {
        let peer = ConnectInfo("127.0.0.1:1".parse().unwrap());
        let uri = Uri::from_static("/health");
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("127.0.0.1:57620"));
        assert!(trusted_loopback_request(peer, &headers, &uri));
        assert!(!trusted_loopback_request(peer, &HeaderMap::new(), &uri));
    }

    #[test]
    fn host_page_origin_is_the_only_browser_origin_allowed() {
        let own = "http://127.0.0.1:57620";
        let allowed = [
            None,
            Some(own),
            Some("http://localhost:57620"),
            Some("tauri://localhost"),
            Some("http://tauri.localhost"),
        ];
        for origin in allowed {
            let mut headers = HeaderMap::new();
            if let Some(origin) = origin {
                headers.insert(axum::http::header::ORIGIN, HeaderValue::from_static(origin));
            }
            assert!(origin_allowed(&headers, own), "{origin:?}");
        }
        for origin in [
            "null",
            "https://example.com",
            "http://localhost:1",
            "http://127.0.0.1:1",
            "https://127.0.0.1:57620",
            "http://tauri.localhost:57620",
        ] {
            let mut headers = HeaderMap::new();
            headers.insert(axum::http::header::ORIGIN, HeaderValue::from_static(origin));
            assert!(!origin_allowed(&headers, own), "{origin}");
        }
    }
}
