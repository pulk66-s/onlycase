//! #statut: the bot checks the site every minute. An incident opens after `FAILS_TO_OPEN` failures in a row (a deploy
//! is blue/green and never fails a check, a single network hiccup must not alarm anyone) and closes after
//! `OKS_TO_CLOSE` successes in a row.

use serde::{Deserialize, Serialize};

pub const FAILS_TO_OPEN: u32 = 3;
pub const OKS_TO_CLOSE: u32 = 2;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Health {
    /// Unix seconds the incident in progress started (the first failed check), if any.
    pub incident_since: Option<i64>,
    pub fails: u32,
    pub oks: u32,
    /// Unix seconds of the first failure of the current run of failures.
    pub first_fail_at: Option<i64>,
}

/// What to post after a check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Transition {
    None,
    /// The site has been down since this time.
    Opened { since: i64 },
    /// Back up; the incident lasted this many seconds.
    Closed { since: i64, lasted: i64 },
}

impl Health {
    pub fn record(&mut self, ok: bool, now: i64) -> Transition {
        if ok {
            self.fails = 0;
            self.first_fail_at = None;
            self.oks += 1;
            if let Some(since) = self.incident_since {
                if self.oks >= OKS_TO_CLOSE {
                    self.incident_since = None;
                    return Transition::Closed { since, lasted: now - since };
                }
            }
            Transition::None
        } else {
            self.oks = 0;
            self.fails += 1;
            let first = *self.first_fail_at.get_or_insert(now);
            if self.incident_since.is_none() && self.fails >= FAILS_TO_OPEN {
                self.incident_since = Some(first);
                return Transition::Opened { since: first };
            }
            Transition::None
        }
    }
}

/// « 1 h 05 min », « 4 min », « moins d'une minute ».
pub fn duration_fr(seconds: i64) -> String {
    let minutes = seconds.max(0) / 60;
    match (minutes / 60, minutes % 60) {
        (0, 0) => "moins d'une minute".into(),
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m:02} min"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_failures_say_nothing_the_third_opens_from_the_first() {
        let mut h = Health::default();
        assert_eq!(h.record(false, 100), Transition::None);
        assert_eq!(h.record(false, 160), Transition::None);
        assert_eq!(h.record(false, 220), Transition::Opened { since: 100 });
        // Still down: nothing more.
        assert_eq!(h.record(false, 280), Transition::None);
    }

    #[test]
    fn a_single_success_doesnt_close_two_do() {
        let mut h = Health { incident_since: Some(100), ..Default::default() };
        assert_eq!(h.record(true, 400), Transition::None);
        assert_eq!(h.record(false, 460), Transition::None);
        assert_eq!(h.record(true, 520), Transition::None);
        assert_eq!(h.record(true, 580), Transition::Closed { since: 100, lasted: 480 });
        assert_eq!(h, Health { incident_since: None, fails: 0, oks: 2, first_fail_at: None });
    }

    #[test]
    fn a_blip_resets_the_count() {
        let mut h = Health::default();
        h.record(false, 0);
        h.record(false, 60);
        h.record(true, 120);
        assert_eq!(h.record(false, 180), Transition::None);
        assert_eq!(h.record(false, 240), Transition::None);
        assert_eq!(h.record(false, 300), Transition::Opened { since: 180 });
    }

    #[test]
    fn durations() {
        assert_eq!(duration_fr(30), "moins d'une minute");
        assert_eq!(duration_fr(240), "4 min");
        assert_eq!(duration_fr(3600), "1 h");
        assert_eq!(duration_fr(3900), "1 h 05 min");
    }
}
