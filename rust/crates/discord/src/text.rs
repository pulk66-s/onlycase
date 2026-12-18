//! Small English wordings shared by the bot's messages (the server is in English only since 18/12/2026).

/// « 2 h », « 3 d », « 10 min ».
pub fn minutes(m: i64) -> String {
    if m % (24 * 60) == 0 {
        format!("{} d", m / (24 * 60))
    } else if m % 60 == 0 {
        format!("{} h", m / 60)
    } else {
        format!("{m} min")
    }
}

/// « 1 h 05 min », « 4 min », « less than a minute ».
pub fn duration(seconds: i64) -> String {
    let minutes = seconds.max(0) / 60;
    match (minutes / 60, minutes % 60) {
        (0, 0) => "less than a minute".into(),
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m:02} min"),
    }
}

/// « 1st », « 2nd », « 23rd ».
pub fn ordinal(n: u64) -> String {
    let suffix = match (n % 10, n % 100) {
        (_, 11..=13) => "th",
        (1, _) => "st",
        (2, _) => "nd",
        (3, _) => "rd",
        _ => "th",
    };
    format!("{n}{suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers() {
        assert_eq!(minutes(10), "10 min");
        assert_eq!(minutes(120), "2 h");
        assert_eq!(minutes(2 * 24 * 60), "2 d");
        assert_eq!(duration(30), "less than a minute");
        assert_eq!(duration(3900), "1 h 05 min");
        assert_eq!([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st", "111th"]);
    }
}
