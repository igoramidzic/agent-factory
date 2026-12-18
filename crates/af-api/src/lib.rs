//! The factory's HTTP API in Rust, replacing `apps/api` route by route.
//!
//! Responses keep the shapes of `packages/core/src/api-contract.ts`, so the web
//! app, CLI and MCP server work unchanged against either backend. The OpenAPI
//! document from [`openapi`] is the contract the TypeScript types and zod schemas
//! will be generated from once the routes are ported.

pub mod config;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use utoipa::{OpenApi, ToSchema};

/// `GET /health`: the process is up.
#[derive(Debug, Serialize, ToSchema)]
pub struct HealthResponse {
    pub ok: bool,
}

/// The error body every failing route answers with (`ErrorResponse` in the contract).
#[derive(Debug, Serialize, ToSchema)]
pub struct ErrorResponse {
    pub error: ErrorBody,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ErrorBody {
    /// Stable, machine-readable: `not_found`, `forbidden`, ...
    pub code: String,
    /// For people; never holds secrets or internal fields.
    pub message: String,
}

/// An error answer with the contract's body.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub body: ErrorResponse,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &str, message: &str) -> Self {
        Self {
            status,
            body: ErrorResponse {
                error: ErrorBody {
                    code: code.to_owned(),
                    message: message.to_owned(),
                },
            },
        }
    }

    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", "Not found.")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}

#[utoipa::path(get, path = "/health", responses((status = 200, body = HealthResponse)))]
async fn health() -> Json<HealthResponse> {
    Json(HealthResponse { ok: true })
}

async fn not_found() -> ApiError {
    ApiError::not_found()
}

/// The contract of the routes ported so far.
#[derive(OpenApi)]
#[openapi(
    info(title = "Agent Factory API"),
    paths(health),
    components(schemas(HealthResponse, ErrorResponse, ErrorBody))
)]
pub struct ApiDoc;

/// The OpenAPI document of the routes ported so far.
pub fn openapi() -> utoipa::openapi::OpenApi {
    ApiDoc::openapi()
}

/// The API's routes.
pub fn app() -> Router {
    Router::new()
        .route("/health", get(health))
        .fallback(not_found)
}
