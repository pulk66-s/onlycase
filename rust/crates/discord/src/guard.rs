//! Moderation rules that need no Discord: timeout lengths, new accounts and join floods.

use std::collections::VecDeque;

/// Discord refuses timeouts longer than 28 days.
pub const MAX_TIMEOUT_MINUTES: i64 = 28 * 24 * 60;

/// « 10m », « 2h », « 1j » / « 1d », « 1sem » / « 1w », or a bare number of minutes → minutes (1 minute to 28 days).
pub fn parse_duration(s: &str) -> Option<i64> {
    let s = s.trim().to_lowercase().replace(' ', "");
    let split = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let (n, unit) = s.split_at(split);
    let n: i64 = n.parse().ok()?;
    let per = match unit {
        "" | "m" | "min" | "mn" => 1,
        "h" => 60,
        "j" | "d" => 24 * 60,
        "sem" | "w" => 7 * 24 * 60,
        _ => return None,
    };
    let minutes = n.checked_mul(per)?;
    (1..=MAX_TIMEOUT_MINUTES).contains(&minutes).then_some(minutes)
}

/// « 10 min », « 2 h », « 3 j ».
pub fn minutes_fr(m: i64) -> String {
    if m % (24 * 60) == 0 {
        format!("{} j", m / (24 * 60))
    } else if m % 60 == 0 {
        format!("{} h", m / 60)
    } else {
        format!("{m} min")
    }
}

/// Unix milliseconds a Discord account was created at, read from its id (snowflake).
pub fn snowflake_created_ms(id: u64) -> i64 {
    ((id >> 22) + 1_420_070_400_000) as i64
}

/// A Discord account younger than this is flagged to the moderators when it joins.
pub const NEW_ACCOUNT_DAYS: i64 = 7;

pub fn is_new_account(id: u64, now_ms: i64) -> bool {
    now_ms - snowflake_created_ms(id) < NEW_ACCOUNT_DAYS * 24 * 3600 * 1000
}

/// Join flood detector: more than `limit` joins within `window_ms` raises one alert, then stays quiet until the rate
/// falls back under the limit.
#[derive(Debug)]
pub struct JoinFlood {
    limit: usize,
    window_ms: i64,
    joins: VecDeque<i64>,
    alerted: bool,
}

impl JoinFlood {
    pub fn new(limit: usize, window_ms: i64) -> Self {
        Self { limit, window_ms, joins: VecDeque::new(), alerted: false }
    }

    /// Records a join; `true` when this join starts a flood (alert once).
    pub fn join(&mut self, now_ms: i64) -> bool {
        self.joins.push_back(now_ms);
        while self.joins.front().is_some_and(|t| now_ms - t > self.window_ms) {
            self.joins.pop_front();
        }
        if self.joins.len() > self.limit {
            let first = !self.alerted;
            self.alerted = true;
            first
        } else {
            self.alerted = false;
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations() {
        assert_eq!(parse_duration("10m"), Some(10));
        assert_eq!(parse_duration("10"), Some(10));
        assert_eq!(parse_duration(" 2 h "), Some(120));
        assert_eq!(parse_duration("1j"), Some(1440));
        assert_eq!(parse_duration("1D"), Some(1440));
        assert_eq!(parse_duration("2sem"), Some(20160));
        assert_eq!(parse_duration("28j"), Some(MAX_TIMEOUT_MINUTES));
        for bad in ["29j", "0", "", "h", "-5m", "5y", "99999999999999999999m"] {
            assert_eq!(parse_duration(bad), None, "{bad}");
        }
        assert_eq!(minutes_fr(10), "10 min");
        assert_eq!(minutes_fr(120), "2 h");
        assert_eq!(minutes_fr(2880), "2 j");
    }

    #[test]
    fn snowflakes() {
        // The guild id given for OnlyCase: created in 2026.
        let ms = snowflake_created_ms(1_582_460_031_658_627_232);
        assert!(ms > 1_767_225_600_000 && ms < 1_798_761_600_000, "{ms}"); // 2026-01-01 .. 2027-01-01
        assert!(is_new_account(1_582_460_031_658_627_232, ms + 3_600_000));
        assert!(!is_new_account(1_582_460_031_658_627_232, ms + 8 * 24 * 3_600_000));
    }

    #[test]
    fn flood_alerts_once() {
        let mut f = JoinFlood::new(3, 60_000);
        assert!(!f.join(0));
        assert!(!f.join(1));
        assert!(!f.join(2));
        assert!(f.join(3));
        assert!(!f.join(4));
        // A minute later the window is clear again; a new wave alerts again.
        assert!(!f.join(120_000));
        for t in 120_001..120_003 {
            assert!(!f.join(t));
        }
        assert!(f.join(120_004));
    }
}
