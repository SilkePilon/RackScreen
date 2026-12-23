//! `/api/history`: the last day of cpu, memory, temperature and power.

use std::sync::Arc;

use axum::extract::State;
use axum::Json;
use rackscreen_app::history::HistoryView;
use rackscreen_app::hub::unix_now;

use crate::{ApiResult, AppState};

pub async fn history(State(state): State<Arc<AppState>>) -> ApiResult<HistoryView> {
    Ok(Json(state.hub.history.view(unix_now() as i64)))
}
