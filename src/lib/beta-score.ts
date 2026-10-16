/**
 * Beta score: points beta testers earn for useful contributions, for the contest at the end of the beta.
 * Shared by the server (which awards them) and the beta page (which explains the rules).
 */

/** An admin rates each bug report or idea sent as feedback; 0 takes the points back. */
export const FEEDBACK_RATINGS = [
  { points: 5, label: "Minor" },
  { points: 15, label: "Useful" },
  { points: 30, label: "Major" },
  { points: 50, label: "Critical" },
] as const;
export const FEEDBACK_POINTS: readonly number[] = [0, ...FEEDBACK_RATINGS.map((r) => r.points)];

/** A feature request earns points once accepted, and more once shipped. Turned down (or back to review): taken back. */
export const FEATURE_ACCEPTED_POINTS = 10;
export const FEATURE_SHIPPED_POINTS = 20;

/** How many members the leaderboard shows. */
export const LEADERBOARD_SIZE = 20;
