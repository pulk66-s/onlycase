//! JavaScript number output (`JSON.stringify`), shared by the crates that send computed numbers to the front end.

/// A number serialized like `JSON.stringify` does: integral values without a fraction (`1`, not `1.0`).
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Default)]
pub struct JsNum(pub f64);

impl serde::Serialize for JsNum {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let x = self.0;
        if x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0 {
            if x == 0.0 {
                s.serialize_i64(0)
            } else {
                s.serialize_i64(x as i64)
            }
        } else if x.is_finite() {
            s.serialize_f64(x)
        } else {
            s.serialize_none()
        }
    }
}

/// `#[serde(serialize_with = "js_num")]` on an `f64` field.
pub fn js_num<S: serde::Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> {
    serde::Serialize::serialize(&JsNum(*x), s)
}
