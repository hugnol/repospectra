use axum::{
    routing::{get, post},
    Router,
};

const DYNAMIC_BASE: &str = "/api/admin";

async fn health() {}
async fn list_items() {}
async fn create_item() {}
async fn get_item() {}
async fn admin_panel() {}

pub fn app() -> Router {
    Router::new()
        // .route("/commented-out", get(health))
        .route("/health", get(health))
        .route("/items", post(create_item))
        .route("/items/:id", get(get_item))
        .route(DYNAMIC_BASE, get(admin_panel))
}

#[tokio::main]
async fn main() {
    let port = std::env::var("PORT").ok();
    let database_url = std::env::var("DATABASE_URL").ok();
    let redis = std::env::var_os("REDIS_CACHE_URL").ok();
    let build_key = option_env!("BUILD_API_KEY");
    let _ = (port, database_url, redis, build_key);
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn test_router() -> Router {
        Router::new().route("/test-only", get(health))
    }
}
