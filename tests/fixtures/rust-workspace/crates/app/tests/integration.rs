use axum::Router;

pub fn test_app() -> Router {
    let _ = std::env::var("TEST_ONLY_SECRET");
    Router::new().route("/test-only", axum::routing::get(|| async { "ok" }))
}
