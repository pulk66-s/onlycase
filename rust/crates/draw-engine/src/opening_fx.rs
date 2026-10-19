//! Creator-made opening effects (shared by the catalogue, which edits them, and the economy, which shows them) of a drop (`src/lib/opening-fx.ts`), stored in `Case.openingFx`. Purely cosmetic: it
//! never touches the draw.
//!
//! [`parse_opening_fx`] is `openingFxSchema.safeParse`: same constraints, same defaults filled in, unknown keys dropped,
//! same field order in the output.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::emoji_table::EMOJI_RANGES;
use crate::js::js_num;

pub const FX_STEPS: [&str; 7] = ["tap", "charge", "tier", "suspense", "open", "reveal", "complete"];
pub const FX_MODES: [&str; 4] = ["default", "add", "replace", "none"];
pub const PARTICLE_KINDS: [&str; 7] = ["burst", "ring", "implode", "fountain", "confetti", "embers", "rain"];
pub const PARTICLE_SHAPES: [&str; 5] = ["dot", "star", "heart", "square", "emoji"];
pub const WAVES: [&str; 5] = ["sine", "triangle", "square", "sawtooth", "noise"];
pub const FLASHES: [&str; 3] = ["none", "color", "white"];
pub const MAX_LAYERS: usize = 4;
pub const MAX_NOTES: usize = 8;
pub const MAX_COLORS: usize = 4;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParticleLayer {
    pub kind: String,
    pub shape: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emoji: Option<String>,
    pub colors: Vec<String>,
    pub count: i64,
    #[serde(serialize_with = "js_num")]
    pub speed: f64,
    #[serde(serialize_with = "js_num")]
    pub size: f64,
    pub delay_ms: i64,
    pub repeat: i64,
    pub gap_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VisualFx {
    pub mode: String,
    pub layers: Vec<ParticleLayer>,
    #[serde(serialize_with = "js_num")]
    pub shake: f64,
    #[serde(serialize_with = "js_num")]
    pub punch: f64,
    pub flash: String,
    pub glow: Option<String>,
    pub vibrate: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundLayer {
    pub wave: String,
    pub notes: Vec<i64>,
    pub step_ms: i64,
    #[serde(serialize_with = "js_num")]
    pub duration: f64,
    #[serde(serialize_with = "js_num")]
    pub attack: f64,
    #[serde(serialize_with = "js_num")]
    pub glide: f64,
    pub filter: i64,
    #[serde(serialize_with = "js_num")]
    pub volume: f64,
    pub delay_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SoundFx {
    pub mode: String,
    pub layers: Vec<SoundLayer>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepFx {
    pub min_level: i64,
    pub visual: VisualFx,
    pub sound: SoundFx,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Steps {
    pub tap: StepFx,
    pub charge: StepFx,
    pub tier: StepFx,
    pub suspense: StepFx,
    pub open: StepFx,
    pub reveal: StepFx,
    pub complete: StepFx,
}

impl Steps {
    pub fn get(&self, step: &str) -> Option<&StepFx> {
        Some(match step {
            "tap" => &self.tap,
            "charge" => &self.charge,
            "tier" => &self.tier,
            "suspense" => &self.suspense,
            "open" => &self.open,
            "reveal" => &self.reveal,
            "complete" => &self.complete,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OpeningFx {
    pub version: i64,
    #[serde(serialize_with = "js_num")]
    pub tempo: f64,
    pub steps: Steps,
}

impl OpeningFx {
    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).expect("serializable")
    }
}

/// Validation failed (zod's `safeParse(...).success === false`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Invalid;

type R<T> = Result<T, Invalid>;

fn object(v: Option<&Value>) -> R<Map<String, Value>> {
    match v {
        None => Ok(Map::new()),
        Some(Value::Object(m)) => Ok(m.clone()),
        Some(_) => Err(Invalid),
    }
}

fn enum_of(v: Option<&Value>, options: &[&str], default: &str) -> R<String> {
    match v {
        None => Ok(default.to_string()),
        Some(Value::String(s)) if options.contains(&s.as_str()) => Ok(s.clone()),
        Some(_) => Err(Invalid),
    }
}

fn number(v: Option<&Value>, min: f64, max: f64, default: f64) -> R<f64> {
    match v {
        None => Ok(default),
        Some(Value::Number(n)) => {
            let x = n.as_f64().ok_or(Invalid)?;
            if x.is_finite() && x >= min && x <= max {
                Ok(x)
            } else {
                Err(Invalid)
            }
        }
        Some(_) => Err(Invalid),
    }
}

fn int(v: Option<&Value>, min: i64, max: i64, default: i64) -> R<i64> {
    match v {
        None => Ok(default),
        Some(v) => int_value(v, min, max),
    }
}

fn int_value(v: &Value, min: i64, max: i64) -> R<i64> {
    let x = v.as_f64().filter(|_| v.is_number()).ok_or(Invalid)?;
    if x.fract() != 0.0 || x.abs() > 9_007_199_254_740_991.0 {
        return Err(Invalid);
    }
    let x = x as i64;
    if x >= min && x <= max {
        Ok(x)
    } else {
        Err(Invalid)
    }
}

fn is_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn color(v: &Value) -> R<String> {
    match v {
        Value::String(s) if is_color(s) => Ok(s.clone()),
        _ => Err(Invalid),
    }
}

fn array(v: Option<&Value>, max: usize) -> R<Option<&Vec<Value>>> {
    match v {
        None => Ok(None),
        Some(Value::Array(a)) if a.len() <= max => Ok(Some(a)),
        Some(_) => Err(Invalid),
    }
}

fn is_emoji_code_point(c: char) -> bool {
    let cp = c as u32;
    EMOJI_RANGES.binary_search_by(|(a, b)| if cp < *a { std::cmp::Ordering::Greater } else if cp > *b { std::cmp::Ordering::Less } else { std::cmp::Ordering::Equal }).is_ok()
}

/// `isValidEmoji`: one emoji (with its modifiers), 16 UTF-16 units at most — the only free text of the effects.
pub fn is_valid_emoji(s: &str) -> bool {
    s.encode_utf16().count() <= 16 && !s.is_empty() && s.chars().all(is_emoji_code_point)
}

fn particle_layer(v: &Value) -> R<ParticleLayer> {
    let m = match v {
        Value::Object(m) => m,
        _ => return Err(Invalid),
    };
    let kind = match m.get("kind") {
        Some(Value::String(s)) if PARTICLE_KINDS.contains(&s.as_str()) => s.clone(),
        _ => return Err(Invalid),
    };
    let shape = enum_of(m.get("shape"), &PARTICLE_SHAPES, "dot")?;
    let emoji = match m.get("emoji") {
        None => None,
        Some(Value::String(s)) if is_valid_emoji(s) => Some(s.clone()),
        Some(_) => return Err(Invalid),
    };
    let colors = match array(m.get("colors"), MAX_COLORS)? {
        None => Vec::new(),
        Some(a) => a.iter().map(color).collect::<R<_>>()?,
    };
    Ok(ParticleLayer {
        kind,
        shape,
        emoji,
        colors,
        count: int(m.get("count"), 1, 300, 40)?,
        speed: number(m.get("speed"), 0.2, 3.0, 1.0)?,
        size: number(m.get("size"), 0.5, 4.0, 1.0)?,
        delay_ms: int(m.get("delayMs"), 0, 3000, 0)?,
        repeat: int(m.get("repeat"), 1, 6, 1)?,
        gap_ms: int(m.get("gapMs"), 50, 1500, 250)?,
    })
}

fn visual(v: Option<&Value>) -> R<VisualFx> {
    let m = object(v)?;
    let layers = match array(m.get("layers"), MAX_LAYERS)? {
        None => Vec::new(),
        Some(a) => a.iter().map(particle_layer).collect::<R<_>>()?,
    };
    let glow = match m.get("glow") {
        None | Some(Value::Null) => None,
        Some(v) => Some(color(v)?),
    };
    Ok(VisualFx {
        mode: enum_of(m.get("mode"), &FX_MODES, "default")?,
        layers,
        shake: number(m.get("shake"), 0.0, 30.0, 0.0)?,
        punch: number(m.get("punch"), 0.0, 0.12, 0.0)?,
        flash: enum_of(m.get("flash"), &FLASHES, "none")?,
        glow,
        vibrate: int(m.get("vibrate"), 0, 400, 0)?,
    })
}

fn sound_layer(v: &Value) -> R<SoundLayer> {
    let m = match v {
        Value::Object(m) => m,
        _ => return Err(Invalid),
    };
    let notes = match m.get("notes") {
        None => vec![0],
        Some(Value::Array(a)) if !a.is_empty() && a.len() <= MAX_NOTES => a.iter().map(|n| int_value(n, -36, 36)).collect::<R<_>>()?,
        Some(_) => return Err(Invalid),
    };
    Ok(SoundLayer {
        wave: enum_of(m.get("wave"), &WAVES, "sine")?,
        notes,
        step_ms: int(m.get("stepMs"), 0, 800, 80)?,
        duration: number(m.get("duration"), 0.03, 4.0, 0.6)?,
        attack: number(m.get("attack"), 0.001, 1.5, 0.01)?,
        glide: number(m.get("glide"), -36.0, 36.0, 0.0)?,
        filter: int(m.get("filter"), 80, 16000, 8000)?,
        volume: number(m.get("volume"), 0.0, 1.0, 0.5)?,
        delay_ms: int(m.get("delayMs"), 0, 3000, 0)?,
    })
}

fn sound(v: Option<&Value>) -> R<SoundFx> {
    let m = object(v)?;
    let layers = match array(m.get("layers"), MAX_LAYERS)? {
        None => Vec::new(),
        Some(a) => a.iter().map(sound_layer).collect::<R<_>>()?,
    };
    Ok(SoundFx { mode: enum_of(m.get("mode"), &FX_MODES, "default")?, layers })
}

fn step(v: Option<&Value>) -> R<StepFx> {
    let m = object(v)?;
    Ok(StepFx { min_level: int(m.get("minLevel"), 0, 4, 0)?, visual: visual(m.get("visual"))?, sound: sound(m.get("sound"))? })
}

/// `openingFxSchema.safeParse(raw)`.
pub fn parse_opening_fx(raw: &Value) -> R<OpeningFx> {
    let m = object(Some(raw))?;
    let version = match m.get("version") {
        None => 1,
        Some(v) if v.as_f64() == Some(1.0) => 1,
        Some(_) => return Err(Invalid),
    };
    let tempo = number(m.get("tempo"), 0.6, 1.6, 1.0)?;
    let s = object(m.get("steps"))?;
    let steps = Steps {
        tap: step(s.get("tap"))?,
        charge: step(s.get("charge"))?,
        tier: step(s.get("tier"))?,
        suspense: step(s.get("suspense"))?,
        open: step(s.get("open"))?,
        reveal: step(s.get("reveal"))?,
        complete: step(s.get("complete"))?,
    };
    Ok(OpeningFx { version, tempo, steps })
}

/// `emptyOpeningFx()`: every step with the platform defaults.
pub fn empty_opening_fx() -> OpeningFx {
    parse_opening_fx(&Value::Object(Map::new())).expect("defaults are valid")
}

/// `readOpeningFx(raw)`: stored value → config, `None` when absent or invalid (never breaks an opening).
pub fn read_opening_fx(raw: Option<&Value>) -> Option<OpeningFx> {
    match raw {
        None | Some(Value::Null) => None,
        Some(v) => parse_opening_fx(v).ok(),
    }
}

/// `isDefaultFx`: nothing differs from the platform defaults (stored as null).
pub fn is_default_fx(fx: &OpeningFx) -> bool {
    fx.to_json() == empty_opening_fx().to_json()
}

/// `customizedSteps`: how many steps the creator changed (visual or sound mode other than "default").
pub fn customized_steps(fx: Option<&OpeningFx>) -> usize {
    let Some(fx) = fx else { return 0 };
    FX_STEPS
        .iter()
        .filter(|s| {
            let st = fx.steps.get(s).expect("known step");
            st.visual.mode != "default" || st.sound.mode != "default"
        })
        .count()
}
