//! `/api/homeassistant/entity`: what one entity says now, for the add form.
//! It asks the saved address with the saved token; neither is in the answer.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::Json;
use rackscreen_app::config::{valid_entity_id, Config};
use rackscreen_core::links::Fault;
use rackscreen_sources::homeassistant::{look, HaQuery};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{ApiError, ApiResult, AppState};

#[derive(Deserialize)]
pub struct EntityQuery {
    pub entity: String,
    #[serde(default)]
    pub attribute: String,
    #[serde(default)]
    pub unit: String,
}

fn filled(s: &str) -> Option<String> {
    Some(s.trim().to_string()).filter(|s| !s.is_empty())
}

pub async fn entity(
    State(state): State<Arc<AppState>>,
    Query(q): Query<EntityQuery>,
) -> ApiResult<Value> {
    let entity = q.entity.trim();
    if !valid_entity_id(entity) {
        return Err(ApiError::bad_request(
            "That is not an entity ID. It looks like sensor.living_room_temperature.",
        ));
    }
    let cfg = Config::load_or_default(&state.hub.config_path)
        .map_err(|e| ApiError::internal(format!("{e:#}")))?;
    let ha = &cfg.homeassistant;
    if ha.url.trim().is_empty() || ha.token.trim().is_empty() {
        return Err(ApiError::bad_request(
            "Fill in the address and the access token first.",
        ));
    }
    let query = HaQuery {
        index: 0,
        entity: entity.into(),
        attribute: filled(&q.attribute),
        unit: filled(&q.unit),
    };
    let found = look(&ha.url, &ha.token, query).await.map_err(|reason| {
        let status = match reason.fault() {
            Fault::NotFound => StatusCode::NOT_FOUND,
            _ => StatusCode::BAD_GATEWAY,
        };
        ApiError(status, reason.text().to_string())
    })?;
    Ok(Json(json!({
        "state": found.state,
        "name": found.name,
        "unit": found.unit,
    })))
}
