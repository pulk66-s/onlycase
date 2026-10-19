//! Time as Prisma stores it (`timestamp(3)`: UTC, milliseconds) and a clock tests can freeze.

use std::sync::{Arc, Mutex};

use chrono::{NaiveDateTime, Utc};

/// The service's clock: the system time, or a fixed time set by a test (`vi.setSystemTime`).
#[derive(Debug, Clone, Default)]
pub struct Clock(Arc<Mutex<Option<NaiveDateTime>>>);

impl Clock {
    pub fn system() -> Self {
        Self::default()
    }

    pub fn fixed(t: NaiveDateTime) -> Self {
        Self(Arc::new(Mutex::new(Some(truncate_ms(t)))))
    }

    /// Freezes the clock at `t`.
    pub fn set(&self, t: NaiveDateTime) {
        *self.0.lock().unwrap() = Some(truncate_ms(t));
    }

    /// Moves a frozen clock forward (freezes it at now + `d` first if it was running).
    pub fn advance(&self, d: chrono::Duration) {
        let now = self.now();
        self.set(now + d);
    }

    /// Back to the system time.
    pub fn release(&self) {
        *self.0.lock().unwrap() = None;
    }

    pub fn now(&self) -> NaiveDateTime {
        self.0.lock().unwrap().unwrap_or_else(now_ms)
    }

    /// Milliseconds since the epoch (`Date.now()`).
    pub fn now_millis(&self) -> i64 {
        self.now().and_utc().timestamp_millis()
    }
}

/// System time, truncated to the millisecond: what is written is exactly what is read back.
pub fn now_ms() -> NaiveDateTime {
    truncate_ms(Utc::now().naive_utc())
}

pub fn truncate_ms(t: NaiveDateTime) -> NaiveDateTime {
    let extra = t.and_utc().timestamp_subsec_nanos() % 1_000_000;
    t - chrono::Duration::nanoseconds(i64::from(extra))
}

/// From milliseconds since the epoch (`new Date(ms)`).
pub fn from_millis(ms: i64) -> NaiveDateTime {
    chrono::DateTime::from_timestamp_millis(ms).expect("valid timestamp").naive_utc()
}

pub fn millis(t: &NaiveDateTime) -> i64 {
    t.and_utc().timestamp_millis()
}

/// JSON like a JavaScript `Date` (`toJSON()`): `2026-10-18T12:34:56.789Z`.
pub mod iso {
    use chrono::NaiveDateTime;
    use serde::Serializer;

    pub fn format(t: &NaiveDateTime) -> String {
        t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
    }

    /// Parses what `new Date(string)` accepts for ISO strings (`2026-10-18`, `2026-10-18T12:00:00Z`, with offset…).
    pub fn parse(s: &str) -> Option<NaiveDateTime> {
        if let Ok(d) = chrono::DateTime::parse_from_rfc3339(s) {
            return Some(d.naive_utc());
        }
        if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
            return d.and_hms_opt(0, 0, 0);
        }
        // Date-time without an offset is local time in JavaScript; the services run in UTC.
        for f in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M"] {
            if let Ok(d) = NaiveDateTime::parse_from_str(s, f) {
                return Some(d);
            }
        }
        None
    }

    pub fn serialize<S: Serializer>(t: &NaiveDateTime, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&format(t))
    }

    pub mod option {
        use chrono::NaiveDateTime;
        use serde::Serializer;

        pub fn serialize<S: Serializer>(t: &Option<NaiveDateTime>, s: S) -> Result<S::Ok, S::Error> {
            match t {
                Some(t) => s.serialize_str(&super::format(t)),
                None => s.serialize_none(),
            }
        }
    }
}
