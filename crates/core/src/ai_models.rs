//! Artificial Analysis language model rankings: clean names, OLED-tuned lab
//! branding (OpenAI crisp white, never green or near-black), variant
//! deduplication, and derived views for the 5-page `ai-models` screen.

use std::collections::HashSet;

use crate::theme::p2::{AMBER, BLUE, CRIT, CYAN, INDIGO, ORANGE, TEAL, TEXT, VIOLET};
use crate::theme::Color;

/// Recognised AI model creators with embedded monochrome icons and OLED colors.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AiLab {
    Anthropic,
    OpenAi,
    Google,
    Xai,
    DeepSeek,
    Meta,
    MiniMax,
    Kimi,
    Qwen,
    Mistral,
    Zhipu,
    StepFun,
    Other,
}

impl AiLab {
    pub fn from_creator(name: &str) -> Self {
        let lower = name.trim().to_ascii_lowercase();
        if lower.contains("anthropic") {
            Self::Anthropic
        } else if lower.contains("openai") {
            Self::OpenAi
        } else if lower.contains("google") || lower.contains("deepmind") {
            Self::Google
        } else if lower == "xai" || lower.contains("spacexai") || lower.contains("x.ai") {
            Self::Xai
        } else if lower.contains("deepseek") {
            Self::DeepSeek
        } else if lower.contains("meta") {
            Self::Meta
        } else if lower.contains("minimax") {
            Self::MiniMax
        } else if lower.contains("kimi") || lower.contains("moonshot") {
            Self::Kimi
        } else if lower.contains("alibaba") || lower.contains("qwen") {
            Self::Qwen
        } else if lower.contains("mistral") {
            Self::Mistral
        } else if lower == "z ai" || lower.contains("zhipu") || lower.contains("zai") {
            Self::Zhipu
        } else if lower.contains("stepfun") || lower.contains("step") {
            Self::StepFun
        } else {
            Self::Other
        }
    }

    pub fn icon(self) -> &'static str {
        match self {
            Self::Anthropic => "ai-anthropic",
            Self::OpenAi => "ai-openai",
            Self::Google => "ai-google",
            Self::Xai => "ai-xai",
            Self::DeepSeek => "ai-deepseek",
            Self::Meta => "ai-meta",
            Self::MiniMax => "ai-minimax",
            Self::Kimi => "ai-kimi",
            Self::Qwen => "ai-qwen",
            Self::Mistral => "ai-mistral",
            Self::Zhipu => "ai-zhipu",
            Self::StepFun => "ai-stepfun",
            Self::Other => "ai-sparkle",
        }
    }

    /// OLED-tuned accent colour. OpenAI is crisp monochrome white (never green
    /// and never the API's near-black `#1f1f1f`); unknown creators use the
    /// API's hex colour lifted above the panel contrast floor.
    pub fn color(self, api_hex: Option<&str>) -> Color {
        match self {
            Self::Anthropic => Color::hex(0xE88B63),
            Self::OpenAi => TEXT,
            Self::Google => BLUE,
            Self::Xai => VIOLET,
            Self::DeepSeek => CYAN,
            Self::Meta => TEAL,
            Self::MiniMax => CRIT,
            Self::Kimi => INDIGO,
            Self::Qwen => ORANGE,
            Self::Mistral => AMBER,
            Self::Zhipu => BLUE,
            Self::StepFun => CYAN,
            Self::Other => api_hex
                .and_then(parse_hex_color)
                .map(lift_for_oled)
                .unwrap_or(TEXT),
        }
    }
}

/// Parse `#RRGGBB` or `RRGGBB`.
pub fn parse_hex_color(s: &str) -> Option<Color> {
    let hex = s.trim().strip_prefix('#').unwrap_or(s.trim());
    if hex.len() != 6 {
        return None;
    }
    let v = u32::from_str_radix(hex, 16).ok()?;
    Some(Color::hex(v))
}

/// Keep dark API brand colours legible on pure black OLED.
fn lift_for_oled(c: Color) -> Color {
    let luma = (0.299 * c.r as f32 + 0.587 * c.g as f32 + 0.114 * c.b as f32) / 255.0;
    if luma < 0.38 {
        c.mix(TEXT, 0.55)
    } else {
        c
    }
}

/// One raw language model record parsed from `/api/v2/language/models/free`.
#[derive(Clone, Debug, PartialEq)]
pub struct RawAiModel {
    pub name: String,
    pub creator_name: String,
    pub creator_color: Option<String>,
    pub intelligence_index: f32,
    pub output_tps: Option<f32>,
    pub price_input_1m: Option<f32>,
    pub price_output_1m: Option<f32>,
}

/// One display-ready model entry.
#[derive(Clone, Debug, PartialEq)]
pub struct AiModelEntry {
    pub name: String,
    pub short_name: String,
    pub lab: AiLab,
    pub lab_name: String,
    pub color: Color,
    pub score: f32,
    pub speed_tps: Option<f32>,
    /// 3:1 blended price per 1M tokens: `(3 * input + output) / 4`.
    pub blended_price: Option<f32>,
}

/// Pre-computed snapshot driving all 5 rotating pages of the `ai-models` role.
#[derive(Clone, Debug, PartialEq)]
pub struct AiModelsSnapshot {
    /// Top deduplicated models by Intelligence Index (up to 6, descending).
    pub top_models: Vec<AiModelEntry>,
    /// Top rival for Head-to-Head (highest-scoring model from a different lab
    /// than `#1`, falling back to `top_models[1]`).
    pub rival: Option<AiModelEntry>,
    /// Fastest model among smart contenders (`score >= 65 %` of `#1`).
    pub fastest: Option<AiModelEntry>,
    /// Best value (`score / blended_price`) among smart contenders.
    pub best_value: Option<AiModelEntry>,
    /// Top 5 distinct labs by their highest-scoring model (descending).
    pub top_labs: Vec<AiModelEntry>,
    pub updated_unix: i64,
}

impl AiModelsSnapshot {
    pub fn leader(&self) -> Option<&AiModelEntry> {
        self.top_models.first()
    }
}

/// Strip trailing parenthetical effort/variant suffixes such as
/// `(Max, Default Fallback)`, `(Xhigh)`, `(Medium)` so variants of one base
/// model share a clean display name.
pub fn clean_model_name(raw: &str) -> String {
    let mut s = raw.trim();
    while let Some(open) = s.rfind('(') {
        if s.ends_with(')') && open > 0 {
            s = s[..open].trim_end();
        } else {
            break;
        }
    }
    s.to_string()
}

/// Compact display name for tight 240 × 240 slots (pills, 2×2 tiles, cards).
pub fn short_model_name(clean: &str) -> String {
    let trimmed = clean.trim();
    if let Some(rest) = trimmed.strip_prefix("Claude ") {
        return rest.to_string();
    }
    if let Some(rest) = trimmed.strip_prefix("Mistral ") {
        if rest.len() >= 4 {
            return rest.to_string();
        }
    }
    trimmed.to_string()
}

/// Artificial Analysis's standard 3:1 input:output blended price per 1M tokens.
pub fn blended_price_3_to_1(input: Option<f32>, output: Option<f32>) -> Option<f32> {
    let (i, o) = (input?, output?);
    if !i.is_finite() || !o.is_finite() || i < 0.0 || o < 0.0 {
        return None;
    }
    let b = (3.0 * i + o) / 4.0;
    (b > 0.0).then_some(b)
}

fn to_entry(m: &RawAiModel) -> AiModelEntry {
    let name = clean_model_name(&m.name);
    let short_name = short_model_name(&name);
    let lab = AiLab::from_creator(&m.creator_name);
    let color = lab.color(m.creator_color.as_deref());
    let speed_tps = m.output_tps.filter(|v| v.is_finite() && *v > 0.0);
    let blended_price = blended_price_3_to_1(m.price_input_1m, m.price_output_1m);
    AiModelEntry {
        name,
        short_name,
        lab,
        lab_name: m.creator_name.trim().to_string(),
        color,
        score: m.intelligence_index,
        speed_tps,
        blended_price,
    }
}

/// Build the 5-page snapshot from raw scored models. Returns `None` when no
/// finite positive-scoring model is present.
pub fn snapshot(raw: &[RawAiModel], updated_unix: i64) -> Option<AiModelsSnapshot> {
    let mut entries: Vec<AiModelEntry> = raw
        .iter()
        .filter(|m| m.intelligence_index.is_finite() && m.intelligence_index > 0.0)
        .map(to_entry)
        .collect();
    if entries.is_empty() {
        return None;
    }
    // Highest intelligence index first; tie-break by faster speed then name.
    entries.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| {
                b.speed_tps
                    .unwrap_or(-1.0)
                    .total_cmp(&a.speed_tps.unwrap_or(-1.0))
            })
            .then_with(|| a.name.cmp(&b.name))
    });

    // Deduplicate effort variants by normalised base model name.
    let mut seen_models = HashSet::new();
    let mut deduped: Vec<AiModelEntry> = Vec::with_capacity(entries.len());
    for e in entries {
        let key = e.name.to_ascii_lowercase();
        if seen_models.insert(key) {
            deduped.push(e);
        }
    }

    let leader = deduped.first()?.clone();
    let top_models: Vec<AiModelEntry> = deduped.iter().take(6).cloned().collect();

    // Rival for Head-to-Head: top model from a different lab, else #2 overall.
    let rival = deduped
        .iter()
        .skip(1)
        .find(|m| !m.lab_name.eq_ignore_ascii_case(&leader.lab_name))
        .or_else(|| deduped.get(1))
        .cloned();

    // Contender floor for Fastest & Best Value: at least 65% of #1's index.
    let floor = leader.score * 0.65;
    let fastest = deduped
        .iter()
        .filter(|m| m.score >= floor && m.speed_tps.is_some())
        .max_by(|a, b| {
            a.speed_tps
                .unwrap_or(0.0)
                .total_cmp(&b.speed_tps.unwrap_or(0.0))
                .then_with(|| a.score.total_cmp(&b.score))
        })
        .cloned();

    let best_value = deduped
        .iter()
        .filter(|m| m.score >= floor && m.blended_price.is_some_and(|p| p > 0.0))
        .max_by(|a, b| {
            let ra = a.score / a.blended_price.unwrap_or(f32::INFINITY);
            let rb = b.score / b.blended_price.unwrap_or(f32::INFINITY);
            ra.total_cmp(&rb).then_with(|| a.score.total_cmp(&b.score))
        })
        .cloned();

    // Top 5 distinct labs by each lab's best model.
    let mut seen_labs = HashSet::new();
    let mut top_labs = Vec::with_capacity(5);
    for e in &deduped {
        let key = e.lab_name.to_ascii_lowercase();
        if seen_labs.insert(key) {
            top_labs.push(e.clone());
            if top_labs.len() == 5 {
                break;
            }
        }
    }

    Some(AiModelsSnapshot {
        top_models,
        rival,
        fastest,
        best_value,
        top_labs,
        updated_unix,
    })
}

/// Score formatted cleanly: whole integers as `"65"`, decimals as `"73.4"`.
pub fn fmt_score(score: f32) -> String {
    let rounded = (score * 10.0).round() / 10.0;
    if (rounded - rounded.round()).abs() < 0.05 {
        format!("{}", rounded.round() as i32)
    } else {
        format!("{rounded:.1}")
    }
}

/// Rounded integer score for tight bar-cap labels (`"65"`).
pub fn fmt_score_int(score: f32) -> String {
    format!("{}", score.round() as i32)
}

/// Speed as rounded tok/s, or `"—"` when unavailable (e.g. day-0 release).
pub fn fmt_speed(tps: Option<f32>) -> String {
    match tps {
        Some(v) if v.is_finite() && v >= 1.0 => format!("{}", v.round() as u32),
        _ => "—".into(),
    }
}

/// Speed with `/s` suffix for comparison rows, or `"—"` when unavailable.
pub fn fmt_speed_slash(tps: Option<f32>) -> String {
    match tps {
        Some(v) if v.is_finite() && v >= 1.0 => format!("{}/s", v.round() as u32),
        _ => "—".into(),
    }
}

/// Blended price per 1M tokens (`"$16"`, `"$1.4"`, `"$0.6"`), or `"—"`.
pub fn fmt_price(price: Option<f32>) -> String {
    let Some(p) = price.filter(|v| v.is_finite() && *v > 0.0) else {
        return "—".into();
    };
    if p >= 10.0 || (p >= 1.0 && (p - p.round()).abs() < 0.05) {
        format!("${}", p.round() as u32)
    } else {
        format!("${p:.1}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(
        name: &str,
        creator: &str,
        color: &str,
        idx: f32,
        tps: Option<f32>,
        pin: Option<f32>,
        pout: Option<f32>,
    ) -> RawAiModel {
        RawAiModel {
            name: name.into(),
            creator_name: creator.into(),
            creator_color: Some(color.into()),
            intelligence_index: idx,
            output_tps: tps,
            price_input_1m: pin,
            price_output_1m: pout,
        }
    }

    #[test]
    fn clean_and_short_names_strip_variants() {
        assert_eq!(
            clean_model_name("Claude Fable 5.2 (Max, Default Fallback)"),
            "Claude Fable 5.2"
        );
        assert_eq!(short_model_name("Claude Fable 5.2"), "Fable 5.2");
        assert_eq!(clean_model_name("GPT-6.3 Astra (Max)"), "GPT-6.3 Astra");
        assert_eq!(short_model_name("GPT-6.3 Astra"), "GPT-6.3 Astra");
    }

    #[test]
    fn openai_is_never_green_or_near_black() {
        let c = AiLab::OpenAi.color(Some("#1f1f1f"));
        assert_eq!(c, TEXT);
        let c2 = AiLab::OpenAi.color(Some("#10a37f"));
        assert_eq!(c2, TEXT);
    }

    #[test]
    fn snapshot_dedupes_variants_and_picks_rival_fastest_value_and_labs() {
        let models = vec![
            raw(
                "Claude Fable 5.2 (Max, Default Fallback)",
                "Anthropic",
                "#cc785c",
                65.0,
                Some(109.0),
                Some(8.0),
                Some(40.0),
            ),
            raw(
                "Claude Fable 5.2 (High, Default Fallback)",
                "Anthropic",
                "#cc785c",
                62.0,
                Some(106.0),
                Some(8.0),
                Some(40.0),
            ),
            raw(
                "GPT-6.3 Astra (Max)",
                "OpenAI",
                "#1f1f1f",
                64.0,
                None,
                Some(8.0),
                Some(40.0),
            ),
            raw(
                "GPT-6.3 Astra (Xhigh)",
                "OpenAI",
                "#1f1f1f",
                62.0,
                None,
                Some(8.0),
                Some(40.0),
            ),
            raw(
                "Gemini 4 Neon (Xhigh)",
                "Google",
                "#34A853",
                62.0,
                Some(104.0),
                Some(3.0),
                Some(15.0),
            ),
            raw(
                "Muse Wonder Full (Max)",
                "Meta",
                "#0089f4",
                50.0,
                Some(160.0),
                Some(2.0),
                Some(8.0),
            ),
            raw(
                "MiniMax-M4 (Max)",
                "MiniMax",
                "#EB3568",
                47.0,
                Some(83.0),
                Some(0.8),
                Some(3.1),
            ),
        ];
        let snap = snapshot(&models, 1_700_000_000).unwrap();
        assert_eq!(
            snap.top_models.len(),
            5,
            "duplicate effort variants removed"
        );
        assert_eq!(snap.leader().unwrap().short_name, "Fable 5.2");
        assert_eq!(snap.rival.as_ref().unwrap().short_name, "GPT-6.3 Astra");
        assert_eq!(snap.rival.as_ref().unwrap().color, TEXT);
        assert_eq!(snap.fastest.as_ref().unwrap().name, "Muse Wonder Full");
        assert_eq!(snap.best_value.as_ref().unwrap().name, "MiniMax-M4");
        assert_eq!(snap.top_labs.len(), 5);
        assert_eq!(snap.top_labs[0].lab, AiLab::Anthropic);
        assert_eq!(snap.top_labs[1].lab, AiLab::OpenAi);
    }

    #[test]
    fn formatters_keep_numbers_clean() {
        assert_eq!(fmt_score(65.0), "65");
        assert_eq!(fmt_score(73.4), "73.4");
        assert_eq!(fmt_speed(Some(109.4)), "109");
        assert_eq!(fmt_speed(None), "—");
        assert_eq!(fmt_price(Some(16.0)), "$16");
        assert_eq!(fmt_price(Some(1.375)), "$1.4");
        assert_eq!(fmt_price(Some(0.6)), "$0.6");
        assert_eq!(fmt_price(None), "—");
    }
}
