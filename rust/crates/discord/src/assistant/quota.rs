//! How much the assistant may answer: a few questions per member in a short window and per day, and a cap for the
//! whole server per day (each answer is a paid call to Claude). Kept in memory: a restart gives everyone a fresh count.

use std::collections::{HashMap, VecDeque};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Questions per member in `window_s` seconds.
    pub burst: usize,
    pub window_s: i64,
    /// Questions per member per day (UTC).
    pub per_day: usize,
    /// Questions for the whole server per day (UTC).
    pub server_per_day: usize,
}

impl Limits {
    pub fn new(server_per_day: usize) -> Self {
        Self { burst: 5, window_s: 600, per_day: 30, server_per_day }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Ok,
    /// Too many questions just now: wait this many seconds.
    Wait(i64),
    /// This member's questions for today are used up.
    MemberDay,
    /// The server's questions for today are used up.
    ServerDay,
}

#[derive(Debug)]
pub struct Quota {
    limits: Limits,
    day: i64,
    server_today: usize,
    members: HashMap<String, (VecDeque<i64>, usize)>,
}

impl Quota {
    pub fn new(limits: Limits) -> Self {
        Self { limits, day: i64::MIN, server_today: 0, members: HashMap::new() }
    }

    /// Takes one question for `member` at `now` (Unix seconds) if the limits allow it.
    pub fn take(&mut self, member: &str, now: i64) -> Verdict {
        let day = now.div_euclid(86_400);
        if day != self.day {
            self.day = day;
            self.server_today = 0;
            self.members.clear();
        }
        let (recent, today) = self.members.entry(member.to_string()).or_default();
        while recent.front().is_some_and(|t| *t <= now - self.limits.window_s) {
            recent.pop_front();
        }
        if *today >= self.limits.per_day {
            return Verdict::MemberDay;
        }
        if recent.len() >= self.limits.burst {
            return Verdict::Wait(recent.front().map_or(0, |t| t + self.limits.window_s - now).max(1));
        }
        if self.server_today >= self.limits.server_per_day {
            return Verdict::ServerDay;
        }
        recent.push_back(now);
        *today += 1;
        self.server_today += 1;
        Verdict::Ok
    }

    /// Gives a question back (the call failed before Claude answered).
    pub fn give_back(&mut self, member: &str) {
        if let Some((recent, today)) = self.members.get_mut(member) {
            recent.pop_back();
            *today = today.saturating_sub(1);
            self.server_today = self.server_today.saturating_sub(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400 * 20_000;

    #[test]
    fn burst_then_wait() {
        let mut q = Quota::new(Limits { burst: 2, window_s: 600, per_day: 10, server_per_day: 100 });
        assert_eq!(q.take("a", DAY), Verdict::Ok);
        assert_eq!(q.take("a", DAY + 10), Verdict::Ok);
        assert_eq!(q.take("a", DAY + 20), Verdict::Wait(580));
        // Someone else is not slowed down.
        assert_eq!(q.take("b", DAY + 20), Verdict::Ok);
        // Once the first question leaves the window, one more.
        assert_eq!(q.take("a", DAY + 600), Verdict::Ok);
    }

    #[test]
    fn daily_caps_and_reset() {
        let mut q = Quota::new(Limits { burst: 100, window_s: 600, per_day: 2, server_per_day: 3 });
        assert_eq!(q.take("a", DAY), Verdict::Ok);
        assert_eq!(q.take("a", DAY + 1), Verdict::Ok);
        assert_eq!(q.take("a", DAY + 2), Verdict::MemberDay);
        assert_eq!(q.take("b", DAY + 3), Verdict::Ok);
        assert_eq!(q.take("c", DAY + 4), Verdict::ServerDay);
        // A failed call is given back.
        q.give_back("b");
        assert_eq!(q.take("c", DAY + 5), Verdict::Ok);
        // Next day: everything starts again.
        assert_eq!(q.take("a", DAY + 86_400), Verdict::Ok);
    }
}
