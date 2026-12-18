use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use storyos_application::UserId;
use storyos_contracts::write_web_asset_manifest;
use tower::ServiceExt as _;
use uuid::Uuid;

use super::*;
use crate::{
    CLIENT_SESSION_BINDING_LIFETIME_SECS, ClientSessionBinding, RELEASE_1_SECURITY_POLICY_REVISION,
    ServerConfig, SessionCookieSecure, TrustedLocalSessionBootstrap,
};

const SCRIPT: &str = "assets/index-12345678.js";
const INDEX: &[u8] =
    b"<!doctype html><script type=\"module\" src=\"/assets/index-12345678.js\"></script>";
const USER_ID: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT_ID: &str = "018f0000-0000-7001-8000-000000000002";
const HOST: &str = "127.0.0.1:3000";
const ORIGIN: &str = "http://127.0.0.1:3000";
const HANDLE: &str = "session-a";
const CLIENT_CONTRACT: &str = "storyos.web-client.release-1.v1";

fn set_cookie_value() -> String {
    format!(
        "storyos_session={HANDLE}; HttpOnly; SameSite=Strict; Path=/; Max-Age={CLIENT_SESSION_BINDING_LIFETIME_SECS}"
    )
}

struct Fixture {
    root: PathBuf,
    digest: String,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("storyos-web-host-{}", Uuid::now_v7()));
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::write(root.join("index.html"), INDEX).unwrap();
        fs::write(root.join(SCRIPT), b"document.title = 'StoryOS';").unwrap();
        let digest =
            write_web_asset_manifest(&root, &"a".repeat(/*n*/ 40), &"b".repeat(/*n*/ 40)).unwrap();
        Self { root, digest }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("test clock should be after the Unix epoch")
        .as_secs()
}

fn binding(issued_at_unix_seconds: u64, expires_at_unix_seconds: u64) -> ClientSessionBinding {
    ClientSessionBinding {
        owner_user_id: UserId::new(USER_ID),
        allowed_host: HOST.to_owned(),
        allowed_origin: ORIGIN.to_owned(),
        session_generation: 1,
        issued_at_unix_seconds,
        expires_at_unix_seconds,
        client_contract_revision: CLIENT_CONTRACT.to_owned(),
        security_policy_revision: RELEASE_1_SECURITY_POLICY_REVISION.to_owned(),
    }
}

fn config(bootstrap: TrustedLocalSessionBootstrap, expires_at_unix_seconds: u64) -> ServerConfig {
    let issued_at_unix_seconds = now_secs().saturating_sub(60);
    ServerConfig {
        session_bindings: HashMap::from([(
            HANDLE.to_owned(),
            binding(issued_at_unix_seconds, expires_at_unix_seconds),
        )]),
        current_session_generation: 1,
        accepted_client_contract_revision: Some(CLIENT_CONTRACT.to_owned()),
        accepted_security_policy_revision: Some(RELEASE_1_SECURITY_POLICY_REVISION.to_owned()),
        allowed_host: Some(HOST.to_owned()),
        allowed_origin: Some(ORIGIN.to_owned()),
        trusted_local_session_bootstrap: bootstrap,
        ..ServerConfig::default()
    }
}

async fn send(
    router: Router,
    uri: &str,
    host: &str,
    origin: Option<&str>,
    cookie: Option<&str>,
) -> axum::http::Response<Body> {
    let mut request = Request::builder().uri(uri).header("host", host);
    if let Some(origin) = origin {
        request = request.header("origin", origin);
    }
    if let Some(cookie) = cookie {
        request = request.header("cookie", cookie);
    }
    router
        .oneshot(
            request
                .body(Body::empty())
                .expect("test request should be valid"),
        )
        .await
        .expect("test request should complete")
}

fn set_cookie(response: &axum::http::Response<Body>) -> Option<&str> {
    let mut values = response.headers().get_all(header::SET_COOKIE).iter();
    let value = values.next()?.to_str().ok();
    if values.next().is_some() {
        panic!("Trusted Local Session Bootstrap issues exactly one Set-Cookie");
    }
    value
}

#[tokio::test]
async fn public_https_profile_cookie_includes_secure_and_ignores_forwarded_headers() {
    let fixture = Fixture::new();
    let assets = WebAssetSet::load_bound(&fixture.root, &fixture.digest).unwrap();
    let mut public = config(
        TrustedLocalSessionBootstrap::IssueTheSingleConfiguredHandle,
        now_secs() + CLIENT_SESSION_BINDING_LIFETIME_SECS,
    );
    public.allowed_host = Some("example.com".to_owned());
    public.allowed_origin = Some("https://example.com".to_owned());
    public
        .session_bindings
        .get_mut(HANDLE)
        .unwrap()
        .allowed_host = "example.com".to_owned();
    public
        .session_bindings
        .get_mut(HANDLE)
        .unwrap()
        .allowed_origin = "https://example.com".to_owned();
    public.session_cookie_secure = SessionCookieSecure::Include;
    let router = router_with_web(public, assets);
    let issued = Request::builder()
        .uri("/")
        .header("host", "example.com")
        .header("x-forwarded-host", "evil.example")
        .header("x-forwarded-proto", "http")
        .body(Body::empty())
        .expect("public document GET should be valid");
    let response = router
        .clone()
        .oneshot(issued)
        .await
        .expect("public document GET should complete");
    assert_eq!(response.status(), StatusCode::OK);
    let cookie = set_cookie(&response).expect("public document GET issues one cookie");
    assert_eq!(
        cookie,
        format!(
            "storyos_session={HANDLE}; HttpOnly; SameSite=Strict; Path=/; Max-Age={CLIENT_SESSION_BINDING_LIFETIME_SECS}; Secure"
        )
    );

    let spoofed_host = Request::builder()
        .uri("/")
        .header("host", HOST)
        .header("x-forwarded-host", "example.com")
        .header("x-forwarded-proto", "https")
        .body(Body::empty())
        .expect("forwarded Host GET should be valid");
    let spoofed = router
        .clone()
        .oneshot(spoofed_host)
        .await
        .expect("forwarded Host GET should complete");
    assert_eq!(spoofed.status(), StatusCode::OK);
    assert_eq!(set_cookie(&spoofed), None);

    let api = Request::builder()
        .uri(format!("/api/v1/projects/{PROJECT_ID}"))
        .header("host", "example.com")
        .header("origin", "https://example.com")
        .header("cookie", "storyos_session=session-a")
        .header("x-forwarded-host", "evil.example")
        .header("x-forwarded-proto", "http")
        .body(Body::empty())
        .expect("public API GET should be valid");
    let admitted = router
        .clone()
        .oneshot(api)
        .await
        .expect("public API GET should complete");
    assert_eq!(admitted.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(set_cookie(&admitted), None);

    let wrong_host = Request::builder()
        .uri(format!("/api/v1/projects/{PROJECT_ID}"))
        .header("host", "evil.example")
        .header("origin", "https://example.com")
        .header("cookie", "storyos_session=session-a")
        .body(Body::empty())
        .expect("wrong Host GET should be valid");
    assert_eq!(
        router
            .clone()
            .oneshot(wrong_host)
            .await
            .expect("wrong Host GET should complete")
            .status(),
        StatusCode::FORBIDDEN,
    );

    let wrong_origin = Request::builder()
        .uri(format!("/api/v1/projects/{PROJECT_ID}"))
        .header("host", "example.com")
        .header("origin", "https://evil.example")
        .header("cookie", "storyos_session=session-a")
        .body(Body::empty())
        .expect("wrong Origin GET should be valid");
    assert_eq!(
        router
            .oneshot(wrong_origin)
            .await
            .expect("wrong Origin GET should complete")
            .status(),
        StatusCode::FORBIDDEN,
    );
}

#[tokio::test]
async fn html_document_get_issues_the_configured_session_cookie() {
    let fixture = Fixture::new();
    let assets = WebAssetSet::load_bound(&fixture.root, &fixture.digest).unwrap();
    let router = router_with_web(
        config(
            TrustedLocalSessionBootstrap::IssueTheSingleConfiguredHandle,
            now_secs() + CLIENT_SESSION_BINDING_LIFETIME_SECS,
        ),
        assets,
    );

    for uri in [
        "/",
        &format!("/projects/{PROJECT_ID}"),
        &format!("/projects/{PROJECT_ID}/settings"),
    ] {
        let response = send(
            router.clone(),
            uri,
            HOST,
            /*origin*/ None,
            /*cookie*/ None,
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let cookie = set_cookie(&response).expect("document GET issues one cookie");
        assert_eq!(cookie, set_cookie_value());
        assert!(!cookie.contains("Secure"));
        assert!(!cookie.to_ascii_lowercase().contains("domain="));
    }
}

#[tokio::test]
async fn static_index_html_path_does_not_issue_a_session() {
    let fixture = Fixture::new();
    let assets = WebAssetSet::load_bound(&fixture.root, &fixture.digest).unwrap();
    let router = router_with_web(
        config(
            TrustedLocalSessionBootstrap::IssueTheSingleConfiguredHandle,
            now_secs() + CLIENT_SESSION_BINDING_LIFETIME_SECS,
        ),
        assets,
    );
    let static_index = send(
        router.clone(),
        "/index.html",
        HOST,
        /*origin*/ None,
        /*cookie*/ None,
    )
    .await;
    assert_eq!(static_index.status(), StatusCode::OK);
    assert_eq!(set_cookie(&static_index), None);

    let document = send(
        router, "/", HOST, /*origin*/ None, /*cookie*/ None,
    )
    .await;
    assert_eq!(set_cookie(&document), Some(set_cookie_value().as_str()));
}

#[tokio::test]
async fn protocol_assets_and_failures_do_not_issue_a_session() {
    let fixture = Fixture::new();
    let assets = WebAssetSet::load_bound(&fixture.root, &fixture.digest).unwrap();
    let router = router_with_web(
        config(
            TrustedLocalSessionBootstrap::IssueTheSingleConfiguredHandle,
            now_secs() + CLIENT_SESSION_BINDING_LIFETIME_SECS,
        ),
        assets,
    );

    let protocol = send(
        router.clone(),
        "/api/v1/protocol",
        HOST,
        /*origin*/ None,
        /*cookie*/ None,
    )
    .await;
    assert_eq!(protocol.status(), StatusCode::OK);
    assert_eq!(set_cookie(&protocol), None);

    let mismatched_protocol = send(
        router.clone(),
        "/api/v1/protocol",
        HOST,
        /*origin*/ None,
        Some("storyos_session=other"),
    )
    .await;
    assert_eq!(mismatched_protocol.status(), StatusCode::OK);
    assert_eq!(set_cookie(&mismatched_protocol), None);

    let asset = send(
        router.clone(),
        &format!("/{SCRIPT}"),
        HOST,
        /*origin*/ None,
        /*cookie*/ None,
    )
    .await;
    assert_eq!(asset.status(), StatusCode::OK);
    assert_eq!(set_cookie(&asset), None);

    let missing = send(
        router.clone(),
        "/missing",
        HOST,
        /*origin*/ None,
        /*cookie*/ None,
    )
    .await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert_eq!(set_cookie(&missing), None);

    let project_api = send(
        router,
        &format!("/api/v1/projects/{PROJECT_ID}"),
        HOST,
        Some(ORIGIN),
        /*cookie*/ None,
    )
    .await;
    assert_eq!(project_api.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(set_cookie(&project_api), None);
}

#[derive(Clone, Copy, Debug)]
enum BindingState {
    Valid,
    Expired,
}

impl BindingState {
    fn expires_at_unix_seconds(self) -> u64 {
        match self {
            Self::Valid => now_secs() + CLIENT_SESSION_BINDING_LIFETIME_SECS,
            Self::Expired => now_secs().saturating_sub(1),
        }
    }
}

#[tokio::test]
async fn document_get_with_no_cookie_or_the_matching_cookie_refreshes_the_binding() {
    let fixture = Fixture::new();
    let api_uri = format!("/api/v1/projects/{PROJECT_ID}");
    for binding_state in [BindingState::Valid, BindingState::Expired] {
        for page_cookie in [
            None,
            Some("unrelated=value"),
            Some("storyos_session=session-a"),
        ] {
            let router = router_with_web(
                config(
                    TrustedLocalSessionBootstrap::IssueTheSingleConfiguredHandle,
                    binding_state.expires_at_unix_seconds(),
                ),
                WebAssetSet::load_bound(&fixture.root, &fixture.digest).unwrap(),
            );
            let api = || {
                send(
                    router.clone(),
                    &api_uri,
                    HOST,
                    Some(ORIGIN),
                    Some("storyos_session=session-a"),
                )
            };
            let before = api().await.status();
            let page = send(router.clone(), "/", HOST, /*origin*/ None, page_cookie).await;
            let page_set_cookie = set_cookie(&page).map(str::to_owned);
            let after = api().await;
            let expected_before = match binding_state {
                BindingState::Valid => StatusCode::SERVICE_UNAVAILABLE,
                BindingState::Expired => StatusCode::UNAUTHORIZED,
            };
            assert_eq!(
                (
                    before,
                    page.status(),
                    page_set_cookie,
                    after.status(),
                    set_cookie(&after),
                ),
                (
                    expected_before,
                    StatusCode::OK,
                    Some(set_cookie_value()),
                    StatusCode::SERVICE_UNAVAILABLE,
                    None,
                ),
                "{binding_state:?} binding, page cookie {page_cookie:?}"
            );
        }
    }
}

#[tokio::test]
async fn mismatched_cookie_is_not_overwritten_and_does_not_authorize() {
    let fixture = Fixture::new();
    for binding_state in [BindingState::Valid, BindingState::Expired] {
        let router = router_with_web(
            config(
                TrustedLocalSessionBootstrap::IssueTheSingleConfiguredHandle,
                binding_state.expires_at_unix_seconds(),
            ),
            WebAssetSet::load_bound(&fixture.root, &fixture.digest).unwrap(),
        );
        // An API call with the current handle shows that the page load did not refresh the binding.
        let current_handle_api = || async {
            send(
                router.clone(),
                &format!("/api/v1/projects/{PROJECT_ID}"),
                HOST,
                Some(ORIGIN),
                Some("storyos_session=session-a"),
            )
            .await
            .status()
        };
        let not_refreshed = match binding_state {
            BindingState::Valid => StatusCode::SERVICE_UNAVAILABLE,
            BindingState::Expired => StatusCode::UNAUTHORIZED,
        };

        for cookie in [
            "storyos_session=other",
            "storyos_session=",
            "storyos_session=; storyos_session=session-a",
            "storyos_session=session-a; storyos_session=other",
        ] {
            let html = send(
                router.clone(),
                "/",
                HOST,
                /*origin*/ None,
                Some(cookie),
            )
            .await;
            assert_eq!(
                html.status(),
                StatusCode::OK,
                "{binding_state:?} binding, {cookie}"
            );
            assert_eq!(
                set_cookie(&html),
                None,
                "{binding_state:?} binding, {cookie}"
            );
            let api = send(
                router.clone(),
                &format!("/api/v1/projects/{PROJECT_ID}"),
                HOST,
                Some(ORIGIN),
                Some(cookie),
            )
            .await;
            assert_eq!(
                api.status(),
                StatusCode::UNAUTHORIZED,
                "{binding_state:?} binding, {cookie}"
            );
            assert_eq!(
                current_handle_api().await,
                not_refreshed,
                "{binding_state:?} binding, {cookie}"
            );
        }

        let two_cookie_fields = |uri: String| {
            Request::builder()
                .uri(uri)
                .header("host", HOST)
                .header("origin", ORIGIN)
                .header("cookie", "storyos_session=session-a")
                .header("cookie", "unrelated=value")
                .body(Body::empty())
                .expect("a request with two Cookie fields should be valid")
        };
        let html = router
            .clone()
            .oneshot(two_cookie_fields("/".to_owned()))
            .await
            .expect("document GET with two Cookie fields should complete");
        assert_eq!(
            (html.status(), set_cookie(&html)),
            (StatusCode::OK, None),
            "{binding_state:?} binding"
        );
        assert_eq!(
            current_handle_api().await,
            not_refreshed,
            "{binding_state:?} binding, two Cookie fields"
        );
        let api = router
            .clone()
            .oneshot(two_cookie_fields(format!("/api/v1/projects/{PROJECT_ID}")))
            .await
            .expect("API GET with two Cookie fields should complete");
        assert_eq!(
            api.status(),
            StatusCode::UNAUTHORIZED,
            "{binding_state:?} binding"
        );
    }
}

/// The headers, the status, and the session cookie of a response to `method` at `uri`.
async fn page_rules(router: Router, method: &str, uri: &str) -> Vec<Option<String>> {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", HOST)
        .body(Body::empty())
        .expect("test request should be valid");
    let response = router
        .oneshot(request)
        .await
        .expect("test request should complete");
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .map(|value| value.to_str().unwrap().to_owned())
    };
    vec![
        Some(response.status().as_str().to_owned()),
        header("content-type"),
        header("cache-control"),
        header("content-security-policy"),
        header("x-content-type-options"),
        header("referrer-policy"),
        header("cross-origin-resource-policy"),
        header("allow"),
        header("set-cookie"),
    ]
}

/// The settings address of a Project has the rules of the writing workspace.
#[tokio::test]
async fn the_settings_page_has_the_rules_of_the_project_page() {
    let fixture = Fixture::new();
    let router = router_with_web(
        config(
            TrustedLocalSessionBootstrap::IssueTheSingleConfiguredHandle,
            now_secs() + CLIENT_SESSION_BINDING_LIFETIME_SECS,
        ),
        WebAssetSet::load_bound(&fixture.root, &fixture.digest).unwrap(),
    );
    let project = format!("/projects/{PROJECT_ID}");
    let settings = [
        format!("{project}/settings"),
        format!("{project}/settings/"),
        format!("/PROJECTS/{}/settings", PROJECT_ID.to_uppercase()),
    ];
    let missing = [
        "/projects/not-a-uuid/settings".to_owned(),
        format!("/projects/{}/settings", &PROJECT_ID[1..]),
        format!("{project}/settings/extra"),
        format!("{project}/settings//"),
        format!("{project}//settings"),
        format!("{project}/Settings"),
        format!("{project}/settingsx"),
    ];

    for method in ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"] {
        let expected = page_rules(router.clone(), method, &project).await;
        for uri in &settings {
            assert_eq!(
                page_rules(router.clone(), method, uri).await,
                expected,
                "{method} {uri}"
            );
        }
    }
    for uri in &missing {
        let rules = page_rules(router.clone(), "GET", uri).await;
        assert_eq!(
            [&rules[..3], &rules[8..]].concat(),
            [
                Some("404".to_owned()),
                None,
                Some("no-store".to_owned()),
                None
            ],
            "{uri}"
        );
    }
}
