/**
 * Weeks of the weekly newsletter: Monday 00:00 → next Monday 00:00, Paris time, named by their ISO week ("2026-W50").
 * The newsletter of a week is drafted once it is over, and the super admin is emailed on Monday at NOTIFY_HOUR (Paris).
 */
export type NewsletterPeriod = { week: string; start: Date; end: Date };

const DAY_MS = 86_400_000;
/** Hour (Paris) on Monday when the super admin is told the draft is ready: leaves the weekly Claude job (08:00) time to fill it. */
export const NOTIFY_HOUR = 10;

const PARIS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function parisWall(at: number) {
  const p = Object.fromEntries(PARIS.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute) };
}

/** The instant of 00:00 in Paris on the calendar day `y-m-d` (`d` may overflow: Date.UTC normalises it). */
export function parisMidnight(y: number, m: number, d: number): Date {
  const guess = Date.UTC(y, m - 1, d);
  const w = parisWall(guess);
  // Paris is ahead of UTC by 1 or 2 hours; clocks never change at midnight, so one correction is exact.
  return new Date(guess - (Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) - guess));
}

/** ISO 8601 week name of a calendar day. */
export function isoWeek(y: number, m: number, d: number) {
  const day = new Date(Date.UTC(y, m - 1, d));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday); // the Thursday of that week decides its year
  const year = day.getUTCFullYear();
  const n = Math.ceil(((+day - Date.UTC(year, 0, 1)) / DAY_MS + 1) / 7);
  return `${year}-W${String(n).padStart(2, "0")}`;
}

/** The week (Paris time) that contains `at`. */
export function weekContaining(at: Date): NewsletterPeriod {
  const w = parisWall(+at);
  const weekday = new Date(Date.UTC(w.y, w.m - 1, w.d)).getUTCDay() || 7;
  const monday = { y: w.y, m: w.m, d: w.d - (weekday - 1) };
  const start = parisMidnight(monday.y, monday.m, monday.d);
  const end = parisMidnight(monday.y, monday.m, monday.d + 7);
  const s = parisWall(+start);
  return { week: isoWeek(s.y, s.m, s.d), start, end };
}

/** The last full week before `now`: the one the Monday newsletter is about. */
export const previousWeek = (now: Date) => weekContaining(new Date(+weekContaining(now).start - DAY_MS));

/** When the super admin is emailed about the draft of `period`: the Monday after it, at NOTIFY_HOUR (Paris). */
export const notifyAt = (period: NewsletterPeriod) => new Date(+period.end + NOTIFY_HOUR * 3_600_000);

/** "2026-W50" → the week it names (Paris time), or null. */
export function periodOfWeek(week: string): NewsletterPeriod | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return null;
  const [year, n] = [Number(m[1]), Number(m[2])];
  // Monday of ISO week 1 is the Monday on or before January 4th.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = Date.UTC(year, 0, 4 - ((jan4.getUTCDay() || 7) - 1) + (n - 1) * 7);
  const d = new Date(monday);
  const period = weekContaining(new Date(+parisMidnight(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) + 12 * 3_600_000));
  return period.week === week ? period : null;
}
