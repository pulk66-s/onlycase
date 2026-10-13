/** Fills a per-day series so that every day of the window has a point (0 where nothing happened). Days are UTC. */
export function fillDays<T extends number>(rows: { day: Date; value: T }[], days: number, now = new Date()): { day: string; value: number }[] {
  const key = (d: Date) => d.toISOString().slice(0, 10);
  const byDay = new Map(rows.map((r) => [key(r.day), Number(r.value)]));
  const out: { day: string; value: number }[] = [];
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * 86_400_000;
  for (let i = 0; i < days; i++) {
    const day = key(new Date(start + i * 86_400_000));
    out.push({ day, value: byDay.get(day) ?? 0 });
  }
  return out;
}

/** Change between two periods as a ratio (0.25 = +25 %); null when there is no previous value to compare with. */
export function trend(current: number, previous: number): number | null {
  return previous > 0 ? (current - previous) / previous : null;
}
