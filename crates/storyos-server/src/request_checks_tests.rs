use secrecy::SecretString;

use super::request_checks::{SESSION_BINDING_HMAC_PROFILE, secret_digest};
use super::*;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderValue, Request};
use tower::ServiceExt as _;

const USER_ID: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT_ID: &str = "018f0000-0000-7001-8000-000000000002";
const HOST: &str = "127.0.0.1:3000";
const ORIGIN: &str = "http://127.0.0.1:3000";
const CLIENT_CONTRACT: &str = "storyos.web-client.release-1.v1";

fn session_config() -> ServerConfig {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("test clock should be after the Unix epoch")
        .as_secs();
    ServerConfig {
        session_bindings: HashMap::from([(
            "opaque-a".to_owned(),
            ClientSessionBinding {
                owner_user_id: UserId::new(USER_ID),
                allowed_host: HOST.to_owned(),
                allowed_origin: ORIGIN.to_owned(),
                session_generation: 7,
                issued_at_unix_seconds: now.saturating_sub(60),
                expires_at_unix_seconds: now + 60,
                client_contract_revision: CLIENT_CONTRACT.to_owned(),
                security_policy_revision: RELEASE_1_SECURITY_POLICY_REVISION.to_owned(),
            },
        )]),
        current_session_generation: 7,
        accepted_client_contract_revision: Some(CLIENT_CONTRACT.to_owned()),
        accepted_security_policy_revision: Some(RELEASE_1_SECURITY_POLICY_REVISION.to_owned()),
        allowed_host: Some(HOST.to_owned()),
        allowed_origin: Some(ORIGIN.to_owned()),
        ..ServerConfig::default()
    }
}

/// A request that each check before the body accepts. An empty object is no body of a command.
fn state_changing_request(method: &str, path: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .header("host", HOST)
        .header("origin", ORIGIN)
        .header("content-type", "application/json")
        .header("cookie", "storyos_session=opaque-a")
        .body(Body::from("{}"))
        .expect("the request should be valid")
}

fn update_project_request() -> Request<Body> {
    state_changing_request("PATCH", &format!("/api/v1/projects/{PROJECT_ID}"))
}

async fn answer(request: Request<Body>) -> (StatusCode, serde_json::Value) {
    let response = router_with_config(session_config())
        .oneshot(request)
        .await
        .expect("the request should complete");
    let status = response.status();
    let body = to_bytes(response.into_body(), /*limit*/ 4096)
        .await
        .expect("the body should be bounded");
    let body = serde_json::from_slice(&body).unwrap_or_default();
    (status, body)
}

/// ADR 0165 removed the Command Challenge. A page of an earlier release that still asks for one gets
/// 404 until its reload.
#[tokio::test]
async fn the_two_routes_of_the_command_challenge_are_gone() {
    for path in [
        "/api/v1/anti-forgery-challenges".to_owned(),
        format!("/api/v1/projects/{PROJECT_ID}/anti-forgery-challenges"),
    ] {
        let (status, _) = answer(state_changing_request("POST", &path)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
    }
}

#[tokio::test]
async fn a_command_route_accepts_a_case_insensitive_json_content_type() {
    let mut request = update_project_request();
    request.headers_mut().insert(
        "content-type",
        HeaderValue::from_static("Application/Problem+JSON; Charset=UTF-8"),
    );

    let (status, body) = answer(request).await;
    assert_eq!(
        (status, &body["code"]),
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            &serde_json::json!("invalid_request_shape")
        )
    );
}

#[tokio::test]
async fn a_command_route_rejects_a_repeated_content_type_without_disclosure() {
    let mut request = update_project_request();
    request
        .headers_mut()
        .append("content-type", HeaderValue::from_static("application/json"));

    assert_eq!(
        answer(request).await,
        (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            serde_json::json!({
                "schema_id": "storyos.problem.v1",
                "code": "unsupported_content_type",
                "message": "The request must use one JSON content type."
            })
        )
    );
}

#[tokio::test]
async fn a_command_route_rejects_malformed_json_content_types() {
    for content_type in [
        "application/json;",
        "application/json; charset",
        "application/foo bar+json",
        "application/foo/bar+json",
    ] {
        let mut request = update_project_request();
        request.headers_mut().insert(
            "content-type",
            HeaderValue::from_str(content_type).expect("fixture header should be representable"),
        );
        let (status, _) = answer(request).await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{content_type}");
    }
}

#[test]
fn server_config_debug_redacts_the_session_secret() {
    let secret = "debug-must-not-disclose-this-session-secret";
    let config = ServerConfig {
        session_secret: Some(SecretString::from(secret)),
        ..ServerConfig::default()
    };

    let debug = format!("{config:?}");
    assert!(!debug.contains(secret));
    assert!(debug.contains("session_secret: Some(\"[REDACTED]\")"));
}

/// Each stored Editor Session has a value of this profile, so the digest must not change.
#[test]
fn the_session_binding_uses_hmac_sha256_with_its_first_profile() {
    let digest = secret_digest(
        b"0123456789abcdef0123456789abcdef",
        SESSION_BINDING_HMAC_PROFILE,
        &[b"session-a".to_vec()],
    );

    assert_eq!(
        digest,
        "a96c2ca03ed1ed2fd5bf3ff2ab26b1a022a1ab03f78e113990fcebe436397c2b"
    );
}

#[tokio::test]
async fn a_command_route_enforces_the_absolute_json_body_ceiling_after_the_origin() {
    let oversized = || Body::from(format!("{{\"padding\":\"{}\"}}", "a".repeat(1024 * 1024)));
    let mut request = update_project_request();
    *request.body_mut() = oversized();
    assert_eq!(answer(request).await.0, StatusCode::PAYLOAD_TOO_LARGE);

    let mut hostile = update_project_request();
    *hostile.body_mut() = oversized();
    hostile.headers_mut().insert(
        "origin",
        HeaderValue::from_static("https://foreign.example"),
    );
    assert_eq!(answer(hostile).await.0, StatusCode::FORBIDDEN);
}
