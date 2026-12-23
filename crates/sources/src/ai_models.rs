//! Artificial Analysis language models source: fetches the free v2 endpoint
//! across all paginated pages using the user's `x-api-key` and builds the
//! `AiModelsSnapshot` for the 5-page `ai-models` screen.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use rackscreen_core::ai_models::{snapshot, AiModelsSnapshot, RawAiModel};
use rackscreen_core::event::{Event, LinkTarget};
use serde::Deserialize;

use crate::electricity::HttpStatus;
use crate::http::{client, read_capped};
use crate::link::LinkPoll;
use crate::SourceCtx;

pub const BASE_URL: &str = "https://artificialanalysis.ai/api/v2/language/models/free";
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_PAGES: u32 = 12;

#[derive(Clone, Debug, PartialEq)]
pub struct AiModelsConfig {
    pub api_key: String,
    pub poll_secs: u64,
}

#[derive(Deserialize)]
struct PageResponse {
    #[serde(default)]
    pagination: Option<Pagination>,
    #[serde(default)]
    data: Vec<ApiModel>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Pagination {
    page: u32,
    total_pages: u32,
    has_more: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ApiModel {
    name: Option<String>,
    model_creator: Option<ApiCreator>,
    evaluations: Option<ApiEvaluations>,
    pricing: Option<ApiPricing>,
    performance_v3: Option<ApiPerformanceV3>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ApiCreator {
    name: Option<String>,
    color: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ApiEvaluations {
    artificial_analysis_intelligence_index: Option<f32>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ApiPricing {
    price_1m_input_tokens: Option<f32>,
    price_1m_output_tokens: Option<f32>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ApiPerformanceV3 {
    mean_output_tokens_per_second: Option<f32>,
}

/// Parse one page of `/api/v2/language/models/free`, returning scored models
/// and whether another page follows.
pub fn parse_page(body: &[u8]) -> Result<(Vec<RawAiModel>, bool)> {
    let parsed: PageResponse = serde_json::from_slice(body).context("parse ai-models json")?;
    let mut out = Vec::new();
    for m in parsed.data {
        let Some(score) = m
            .evaluations
            .and_then(|e| e.artificial_analysis_intelligence_index)
            .filter(|v| v.is_finite() && *v > 0.0)
        else {
            continue;
        };
        let Some(name) = m
            .name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let creator = m.model_creator.unwrap_or_default();
        let creator_name = creator
            .name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Unknown".into());
        let pricing = m.pricing.unwrap_or_default();
        let perf = m.performance_v3.unwrap_or_default();
        out.push(RawAiModel {
            name,
            creator_name,
            creator_color: creator.color,
            intelligence_index: score,
            output_tps: perf.mean_output_tokens_per_second,
            price_input_1m: pricing.price_1m_input_tokens,
            price_output_1m: pricing.price_1m_output_tokens,
        });
    }
    let has_more = parsed
        .pagination
        .is_some_and(|p| p.has_more && (p.total_pages == 0 || p.page < p.total_pages));
    Ok((out, has_more))
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Fetch all pages from Artificial Analysis and build the snapshot.
pub async fn fetch_all(api_key: &str) -> Result<AiModelsSnapshot> {
    let key = api_key.trim();
    if key.is_empty() {
        bail!("missing api_key");
    }
    let mut all = Vec::new();
    for page in 1..=MAX_PAGES {
        let url = if page == 1 {
            BASE_URL.to_string()
        } else {
            format!("{BASE_URL}?page={page}")
        };
        let resp = client()
            .get(&url)
            .header("x-api-key", key)
            .send()
            .await
            .with_context(|| format!("request page {page}"))?;
        let status = resp.status();
        if !status.is_success() {
            return Err(HttpStatus {
                status: status.as_u16(),
                body: format!("page {page}"),
            }
            .into());
        }
        let body = read_capped(resp, MAX_BYTES, "artificialanalysis.json").await?;
        let (models, has_more) = parse_page(&body)?;
        all.extend(models);
        if !has_more {
            break;
        }
    }
    snapshot(&all, unix_now()).context("no scored models in response")
}

/// Poll Artificial Analysis on `cfg.poll_secs`, keeping the last good snapshot
/// across transient failures with bounded exponential backoff.
pub async fn run_ai_models(cfg: AiModelsConfig, ctx: SourceCtx) {
    let mut link = LinkPoll::new(LinkTarget::AiModels, "Artificial Analysis");
    loop {
        if ctx.shutdown.is_cancelled() {
            return;
        }
        let wait = match fetch_all(&cfg.api_key).await {
            Ok(snap) => {
                if let Some(lead) = snap.leader() {
                    tracing::info!(
                        "ai-models: leader {} ({}, idx {}) across {} labs",
                        lead.name,
                        lead.lab_name,
                        lead.score,
                        snap.top_labs.len()
                    );
                }
                ctx.emit(link.ok());
                ctx.emit(Event::AiModels(Box::new(snap)));
                Duration::from_secs(cfg.poll_secs)
            }
            Err(e) => {
                ctx.emit_all(link.failed(&e));
                let failures = link.failures();
                let backoff = [60u64, 300, 900, 3600][(failures - 1).min(3) as usize];
                if failures == 1 || failures.is_multiple_of(6) {
                    tracing::warn!("ai-models: {e:#}");
                } else {
                    tracing::debug!("ai-models: {e:#} (failure {failures})");
                }
                Duration::from_secs(backoff)
            }
        };
        tokio::select! {
            _ = ctx.shutdown.cancelled() => return,
            _ = tokio::time::sleep(wait) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::ai_models::AiLab;
    use rackscreen_core::theme::p2::TEXT;

    #[test]
    fn parses_live_free_api_shape_with_null_perf_and_pagination() {
        let p1 = br##"{
          "tier": "free",
          "intelligence_index_version": 5,
          "pagination": {"page": 1, "page_size": 200, "total_pages": 2, "has_more": true},
          "data": [
            {
              "name": "Unscored Model",
              "model_creator": {"name": "Z AI", "color": "#1c7ff8"},
              "evaluations": {"artificial_analysis_intelligence_index": null},
              "pricing": {"price_1m_input_tokens": null, "price_1m_output_tokens": null},
              "performance_v3": null
            },
            {
              "name": "GPT-6.3 Astra (Max)",
              "model_creator": {"name": "OpenAI", "color": "#1f1f1f"},
              "evaluations": {"artificial_analysis_intelligence_index": 64},
              "pricing": {"price_1m_input_tokens": 8, "price_1m_output_tokens": 40},
              "performance_v3": null
            }
          ]
        }"##;
        let p2 = br##"{
          "tier": "free",
          "pagination": {"page": 2, "page_size": 200, "total_pages": 2, "has_more": false},
          "data": [
            {
              "name": "Claude Fable 5.2 (Max, Default Fallback)",
              "model_creator": {"name": "Anthropic", "color": "#cc785c"},
              "evaluations": {"artificial_analysis_intelligence_index": 65},
              "pricing": {"price_1m_input_tokens": 8, "price_1m_output_tokens": 40},
              "performance_v3": {"mean_output_tokens_per_second": 109}
            }
          ]
        }"##;
        let (mut m1, more1) = parse_page(p1).unwrap();
        assert!(more1);
        assert_eq!(m1.len(), 1);
        let (m2, more2) = parse_page(p2).unwrap();
        assert!(!more2);
        m1.extend(m2);
        let snap = snapshot(&m1, 1_700_000_000).unwrap();
        assert_eq!(snap.leader().unwrap().short_name, "Fable 5.2");
        assert_eq!(snap.leader().unwrap().speed_tps, Some(109.0));
        let rival = snap.rival.as_ref().unwrap();
        assert_eq!(rival.short_name, "GPT-6.3 Astra");
        assert_eq!(rival.lab, AiLab::OpenAi);
        assert_eq!(
            rival.color, TEXT,
            "OpenAI is white on OLED, never dark or green"
        );
        assert_eq!(rival.speed_tps, None);
    }
}
