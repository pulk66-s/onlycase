import { streakDay } from "@/lib/streak";
import { prisma } from "./db";
import { BOT_PREFIX } from "./demo-creators";
import { checkInStreak } from "./streaks";
import { createUser } from "./users";

/*
 * Demo members ("bot_…") who keep streaks going with the demo creators, so the streak screens show live streaks: the creator
 * studio's "members on a streak" count, the rewards earned on the way. They have no password, so nobody can sign in as them.
 * Their check-ins are real ones (same code as a member's), replayed day by day; a periodic sweep checks them in every day.
 */

type FanSpec = { username: string; follows: [handle: string, days: number][] };

/** Each fan and the streak length (in days, as of the first seed) they have with some demo creators. */
export const DEMO_FANS: FanSpec[] = [
  { username: "bot_marcel", follows: [["gerard_mobilier", 12], ["pigeon_corp", 5]] },
  { username: "bot_josiane", follows: [["nuagiste_agree", 9], ["bassin_olympique", 3]] },
  { username: "bot_kevin", follows: [["corporate_vibes", 15], ["rando_max", 6], ["pigeon_corp", 2]] },
  { username: "bot_yvette", follows: [["gerard_mobilier", 4], ["nuagiste_agree", 21]] },
  { username: "bot_dylan", follows: [["rando_max", 11], ["bassin_olympique", 8]] },
  { username: "bot_huguette", follows: [["pigeon_corp", 30], ["corporate_vibes", 1]] },
];

/** A streak broken for longer than this (the sweep did not run for weeks) starts over instead of being replayed. */
const MAX_REPLAY_DAYS = 60;

const fanEmail = (username: string) => `${username}@onlycase.local`;

/** The demo fan's account, only if it really is one (our email, no password): a real member named "bot_…" is never touched. */
async function findFan(username: string) {
  const u = await prisma.user.findUnique({ where: { username }, select: { id: true, email: true, passwordHash: true } });
  return u && u.email === fanEmail(username) && u.passwordHash === null ? u : null;
}

/** Brings a fan's streak with a demo creator up to today: replays the days since its last check-in, or `days` days for a new one. */
async function keepStreak(userId: string, handle: string, days: number, today: number) {
  const creator = await prisma.creator.findUnique({ where: { handle }, select: { id: true, active: true, displayName: true } });
  if (!creator?.active || !creator.displayName.startsWith(BOT_PREFIX)) return 0;
  const row = await prisma.creatorStreak.findUnique({ where: { userId_creatorId: { userId, creatorId: creator.id } }, select: { lastDay: true } });
  const from = row && row.lastDay >= today - MAX_REPLAY_DAYS ? row.lastDay + 1 : today - days + 1;
  let checkIns = 0;
  for (let day = from; day <= today; day++) {
    await checkInStreak(userId, handle, day);
    checkIns++;
  }
  return checkIns;
}

/**
 * Keeps the demo fans' streaks going up to today. With `create`, also creates the fans missing (seeds); without it (the periodic
 * sweep), only fans already in the database act, so a database without demo data is left alone. Idempotent within a day.
 */
export async function runDemoFans(opts: { create?: boolean; today?: number } = {}) {
  const today = opts.today ?? streakDay();
  let fans = 0, checkIns = 0;
  for (const spec of DEMO_FANS) {
    let fan = await findFan(spec.username);
    if (!fan && opts.create && !(await prisma.user.findUnique({ where: { username: spec.username }, select: { id: true } }))) {
      const u = await createUser({ email: fanEmail(spec.username), username: spec.username, ageVerifiedAt: new Date() });
      fan = { id: u.id, email: u.email, passwordHash: null };
    }
    if (!fan) continue;
    fans++;
    for (const [handle, days] of spec.follows) {
      try {
        checkIns += await keepStreak(fan.id, handle, days, today);
      } catch (e) {
        console.error("demo fan check-in failed", spec.username, handle, e);
      }
    }
  }
  return { fans, checkIns };
}
