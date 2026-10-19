//! Beta score rules (`src/lib/beta-score.ts`): points beta testers earn for useful contributions.

/// An admin rates each bug report or idea (label, points); 0 takes the points back.
pub const FEEDBACK_RATINGS: [(i32, &str); 4] = [(5, "Minor"), (15, "Useful"), (30, "Major"), (50, "Critical")];
pub const FEEDBACK_POINTS: [i32; 5] = [0, 5, 15, 30, 50];
/// A feature request earns points once accepted, and more once shipped.
pub const FEATURE_ACCEPTED_POINTS: i32 = 10;
pub const FEATURE_SHIPPED_POINTS: i32 = 20;
/// How many members the leaderboard shows.
pub const LEADERBOARD_SIZE: usize = 20;
