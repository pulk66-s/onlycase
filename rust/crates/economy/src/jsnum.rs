//! JSON numbers written like `JSON.stringify` writes JavaScript numbers: an integral value has no decimal part (`1`, not
//! `1.0`), and `NaN`/`Infinity` become `null`. Use on every computed `f64` a route returns.

use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};

/// The largest integer a double holds exactly (`Number.MAX_SAFE_INTEGER + 1`).
const EXACT: f64 = 9_007_199_254_740_992.0;

/// One number.
pub fn f64<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    if !v.is_finite() {
        s.serialize_none()
    } else if v.fract() == 0.0 && v.abs() < EXACT {
        s.serialize_i64(*v as i64)
    } else {
        s.serialize_f64(*v)
    }
}

/// A JavaScript number as a serializable value.
#[derive(Clone, Copy)]
pub struct Js(pub f64);

impl Serialize for Js {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        f64(&self.0, s)
    }
}

/// An optional number (`null` when absent).
pub mod option {
    use serde::Serializer;

    pub fn serialize<S: Serializer>(v: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
        match v {
            Some(v) => super::f64(v, s),
            None => s.serialize_none(),
        }
    }
}

/// A list of numbers.
pub mod vec {
    use serde::Serializer;

    pub fn serialize<S: Serializer>(v: &[f64], s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(v.iter().map(|x| super::Js(*x)))
    }
}

/// A case's pity configuration (`softStep` is a number).
pub fn pity<S: Serializer>(p: &draw_engine::PityConfig, s: S) -> Result<S::Ok, S::Error> {
    let mut st = s.serialize_struct("PityConfig", if p.rare_from.is_some() { 5 } else { 4 })?;
    st.serialize_field("softStart", &p.soft_start)?;
    st.serialize_field("softStep", &Js(p.soft_step))?;
    st.serialize_field("hard", &p.hard)?;
    st.serialize_field("rareEvery", &p.rare_every)?;
    if let Some(r) = p.rare_from {
        st.serialize_field("rareFrom", &r)?;
    }
    st.end()
}

/// Same as [`f64`], for `serialize_with` on a plain `f64` field.
pub fn number<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    f64(v, s)
}
