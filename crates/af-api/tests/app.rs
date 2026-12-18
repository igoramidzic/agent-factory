//! The ported routes answer like `apps/api` does.

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn get(path: &str) -> (StatusCode, Value) {
    let response = af_api::app()
        .oneshot(Request::get(path).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn health_reports_ok() {
    assert_eq!(
        get("/health").await,
        (StatusCode::OK, json!({ "ok": true }))
    );
}

#[tokio::test]
async fn unknown_routes_answer_with_the_contract_error() {
    assert_eq!(
        get("/v1/nowhere").await,
        (
            StatusCode::NOT_FOUND,
            json!({ "error": { "code": "not_found", "message": "Not found." } })
        )
    );
}

#[test]
fn openapi_documents_ported_routes_and_schemas() {
    let doc = serde_json::to_value(af_api::openapi()).unwrap();
    assert!(doc["paths"]["/health"]["get"].is_object());
    for schema in ["HealthResponse", "ErrorResponse", "ErrorBody"] {
        assert!(doc["components"]["schemas"][schema].is_object(), "{schema}");
    }
}
