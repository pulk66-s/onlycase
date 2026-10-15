import { Prisma } from "@/generated/prisma/client";
import { checkIn, daysToGoal, goalIssue, liveStreak, MAX_ACTIVE_STREAK_GOALS, reachedMilestone, streakDay, type GoalTerms, type StreakState } from "@/lib/streak";
import { requireCreator } from "./creator";
import { prisma } from "./db";
import { fulfillInTx, STREAK_PROVIDER, type FulfillResult } from "./draw";
import { AppError } from "./errors";
import { assertAgeVerified } from "./flags";
import { assertNotSelfExcluded } from "./limit";
import { IDEMPOTENCY_KEY_RE } from "./purchases";

/*
 * Creator streaks. A member checks in on a creator's page once a (Paris calendar) day; consecutive days make a streak. The creator
 * sets goals ("7 days in a row → 2 cases of this drop", optionally again every 7 days) and a member reaching one earns a
 * `StreakReward`: free openings of that drop, opened whenever they like. Each opening is a normal fair draw recorded as a free
 * purchase (provider "streak"), like a subscription's. Nothing here ever costs money: the streak counts visits, never spending.
 */

type CaseWithSeries = { active: boolean; series: { status: string; creator: { active: boolean } } };
const caseAvailable = (k: CaseWithSeries) => k.active && k.series.status === "LIVE" && k.series.creator.active;
const availableCase = { active: true, series: { status: "LIVE" as const, creator: { active: true } } };

/* ---------- Creator side: goals ---------- */

export type GoalInput = GoalTerms & { caseId: string };

function checkTerms(terms: GoalTerms) {
  const issue = goalIssue(terms);
  if (issue) throw new AppError("INVALID_INPUT", ...issue);
}

/** Two open goals of the same length would read as one: refused. And at most a handful at once. */
async function checkOpenGoals(creatorId: string, days: number, exceptId?: string) {
  const open = await prisma.streakGoal.findMany({ where: { creatorId, active: true, ...(exceptId && { id: { not: exceptId } }) }, select: { days: true } });
  if (open.length >= MAX_ACTIVE_STREAK_GOALS) {
    throw new AppError("INVALID_INPUT", "You can offer at most {max} streak goals at the same time.", { max: MAX_ACTIVE_STREAK_GOALS });
  }
  if (open.some((g) => g.days === days)) throw new AppError("INVALID_INPUT", "You already have a streak goal of {n} days.", { n: days });
}

export async function createStreakGoal(userId: string, input: GoalInput) {
  const creator = await requireCreator(userId);
  const kase = await prisma.case.findFirst({ where: { id: input.caseId, series: { creatorId: creator.id } }, select: { id: true } });
  if (!kase) throw new AppError("NOT_FOUND");
  const terms = { days: input.days, rewardCases: input.rewardCases, repeat: input.repeat };
  checkTerms(terms);
  await checkOpenGoals(creator.id, terms.days);
  return prisma.streakGoal.create({ data: { creatorId: creator.id, caseId: kase.id, ...terms } });
}

async function ownedGoal(userId: string, goalId: string) {
  const creator = await requireCreator(userId);
  const goal = await prisma.streakGoal.findFirst({ where: { id: goalId, creatorId: creator.id } });
  if (!goal) throw new AppError("NOT_FOUND");
  return goal;
}

/** Everything but the drop can change; rewards already earned are kept as they were. Withdrawn goals stop rewarding. */
export async function updateStreakGoal(userId: string, goalId: string, input: Partial<GoalTerms> & { active?: boolean }) {
  const goal = await ownedGoal(userId, goalId);
  const terms = { days: input.days ?? goal.days, rewardCases: input.rewardCases ?? goal.rewardCases, repeat: input.repeat ?? goal.repeat };
  checkTerms(terms);
  const active = input.active ?? goal.active;
  if (active) await checkOpenGoals(goal.creatorId, terms.days, goal.id);
  await prisma.streakGoal.update({ where: { id: goalId }, data: { ...terms, active } });
}

/** Only a goal nobody ever reached can be deleted; otherwise it is withdrawn (its rewards stay usable). */
export async function deleteStreakGoal(userId: string, goalId: string) {
  await ownedGoal(userId, goalId);
  if ((await prisma.streakReward.count({ where: { goalId } })) > 0) {
    throw new AppError("SERIES_LOCKED", "Members already reached this goal: withdraw it instead of deleting it.");
  }
  await prisma.streakGoal.delete({ where: { id: goalId } });
}

/** The creator's goals for the studio, with how many rewards they gave, and the members currently on a streak. */
export async function listCreatorStreakGoals(creatorId: string) {
  const today = streakDay();
  const [goals, rewarded, onStreak] = await Promise.all([
    prisma.streakGoal.findMany({
      where: { creatorId },
      orderBy: [{ active: "desc" }, { days: "asc" }],
      include: { case: { select: { id: true, name: true, series: { select: { title: true } } } } },
    }),
    prisma.streakReward.groupBy({ by: ["goalId"], where: { goal: { creatorId } }, _count: { _all: true } }),
    prisma.creatorStreak.count({ where: { creatorId, lastDay: { gte: today - 1 } } }),
  ]);
  const rewardedBy = new Map(rewarded.map((r) => [r.goalId, r._count._all]));
  return {
    onStreak,
    goals: goals.map((g) => ({
      id: g.id, days: g.days, rewardCases: g.rewardCases, repeat: g.repeat, active: g.active,
      case: { id: g.case.id, name: g.case.name, seriesTitle: g.case.series.title },
      rewarded: rewardedBy.get(g.id) ?? 0,
    })),
  };
}

/* ---------- Member side ---------- */

const toState = (s: { current: number; best: number; lastDay: number; runStartDay: number }): StreakState =>
  ({ current: s.current, best: s.best, lastDay: s.lastDay, runStartDay: s.runStartDay });

/** A creator's streak block for their public page: open goals, and where the viewer stands. */
export async function getCreatorStreak(creatorId: string, userId: string | null) {
  const today = streakDay();
  const [goals, row] = await Promise.all([
    prisma.streakGoal.findMany({
      where: { creatorId, active: true, case: availableCase },
      orderBy: { days: "asc" },
      include: { case: { select: { slug: true, name: true } } },
    }),
    userId ? prisma.creatorStreak.findUnique({ where: { userId_creatorId: { userId, creatorId } } }) : null,
  ]);
  const current = liveStreak(row && toState(row), today);
  return {
    goals: goals.map((g) => ({
      id: g.id, days: g.days, rewardCases: g.rewardCases, repeat: g.repeat, case: g.case, daysLeft: daysToGoal(g, current),
    })),
    me: userId ? { current, best: row?.best ?? 0, checkedInToday: row?.lastDay === today } : null,
  };
}

export type CheckInResult = {
  current: number; best: number; alreadyCheckedIn: boolean;
  /** Goals reached by this check-in. */
  rewards: { id: string; days: number; cases: number; case: { slug: string; name: string } }[];
};

/**
 * Today's check-in on a creator's page: extends the member's streak (or starts a new one) and grants the goals it reaches.
 * Idempotent within a day. Lock order: CreatorStreak → StreakReward.
 * `today` is only for the demo members (src/server/demo-fans.ts), which replay past days in order; members always check in today.
 */
export async function checkInStreak(userId: string, handle: string, today = streakDay()): Promise<CheckInResult> {
  const creator = await prisma.creator.findUnique({ where: { handle: handle.toLowerCase() } });
  if (!creator || !creator.active) throw new AppError("NOT_FOUND");
  if (creator.userId === userId) throw new AppError("OWN_CASE", "You can't keep a streak on your own page.");
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { ageVerifiedAt: true, selfExcludedUntil: true } });
  if (!user) throw new AppError("UNAUTHENTICATED");
  await assertAgeVerified(user.ageVerifiedAt);
  assertNotSelfExcluded(user.selfExcludedUntil);

  return prisma.$transaction(async (tx) => {
    // A new streak starts from "a long time ago", so the first check-in is day 1.
    await tx.$executeRaw`
      INSERT INTO "CreatorStreak" ("id", "userId", "creatorId", "current", "best", "lastDay", "runStartDay", "updatedAt")
      VALUES (${`st_${crypto.randomUUID()}`}, ${userId}, ${creator.id}, 0, 0, 0, 0, NOW()) ON CONFLICT ("userId", "creatorId") DO NOTHING`;
    const [row] = await tx.$queryRaw<StreakState[]>`
      SELECT "current", "best", "lastDay", "runStartDay" FROM "CreatorStreak"
      WHERE "userId" = ${userId} AND "creatorId" = ${creator.id} FOR UPDATE`;
    const next = checkIn(row, today);
    const alreadyCheckedIn = next === row;
    if (!alreadyCheckedIn) {
      await tx.creatorStreak.update({ where: { userId_creatorId: { userId, creatorId: creator.id } }, data: next });
    }

    // Every open goal the run has reached and not rewarded yet (a goal added mid-run is granted as soon as it is reached).
    const goals = await tx.streakGoal.findMany({ where: { creatorId: creator.id, active: true, case: availableCase }, include: { case: { select: { slug: true, name: true } } } });
    const reached = goals.flatMap((g) => {
      const milestone = reachedMilestone(g, next.current);
      return milestone === null ? [] : [{ g, milestone }];
    });
    const rewards: CheckInResult["rewards"] = [];
    for (const { g, milestone } of reached) {
      const created = await tx.streakReward.createManyAndReturn({
        data: [{ userId, goalId: g.id, caseId: g.caseId, runStartDay: next.runStartDay, milestone, cases: g.rewardCases, credits: g.rewardCases }],
        skipDuplicates: true,
      });
      for (const r of created) rewards.push({ id: r.id, days: milestone, cases: r.cases, case: g.case });
    }
    return { current: next.current, best: next.best, alreadyCheckedIn, rewards };
  });
}

/** The member's streaks (live ones first) and the rewards they still have to open, for their profile. */
export async function listMyStreaks(userId: string) {
  const today = streakDay();
  const [streaks, rewards] = await Promise.all([
    prisma.creatorStreak.findMany({
      where: { userId, current: { gt: 0 } },
      orderBy: { lastDay: "desc" },
      include: { creator: { select: { handle: true, displayName: true, active: true } } },
      take: 50,
    }),
    prisma.streakReward.findMany({
      where: { userId, credits: { gt: 0 } },
      orderBy: { createdAt: "desc" },
      include: { case: { include: { series: { include: { creator: true } } } } },
    }),
  ]);
  return {
    streaks: streaks.filter((s) => s.creator.active).map((s) => ({
      creator: { handle: s.creator.handle, displayName: s.creator.displayName },
      current: liveStreak(toState(s), today), best: s.best, checkedInToday: s.lastDay === today,
    })),
    rewards: rewards.map((r) => ({
      id: r.id, days: r.milestone, credits: r.credits,
      creator: { handle: r.case.series.creator.handle, displayName: r.case.series.creator.displayName },
      case: { slug: r.case.slug, name: r.case.name, available: caseAvailable(r.case) },
    })),
  };
}

/** The member's streak rewards that can open this case (for the case page). */
export async function streakCreditsFor(userId: string, caseId: string) {
  const rewards = await prisma.streakReward.findMany({
    where: { userId, caseId, credits: { gt: 0 } },
    orderBy: { createdAt: "asc" },
    select: { id: true, credits: true, milestone: true },
  });
  return rewards.map((r) => ({ id: r.id, credits: r.credits, days: r.milestone }));
}

export type StreakOpenResult = FulfillResult & { credits: number };

/**
 * Opens `quantity` cases earned with a streak reward: a normal opening (same fair draw, pity and log) recorded as a free purchase,
 * the credits debited in the same transaction. Idempotent per `idempotencyKey`. Lock order: StreakReward → Purchase → …
 */
export async function openFromStreakReward(userId: string, rewardId: string, quantity: number, idempotencyKey: string): Promise<StreakOpenResult> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new AppError("INVALID_QUANTITY");
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw new AppError("IDEMPOTENCY_CONFLICT", "Invalid Idempotency-Key (8 to 128 characters A-Z, 0-9, _ or -)");
  const replay = () => replayOpening(userId, rewardId, idempotencyKey);
  const previous = await replay();
  if (previous) return previous;

  // Same rule as a purchase: the client seed is chosen after the server seed hash is published.
  const active = await prisma.serverSeed.findFirst({ where: { userId, revealedAt: null }, select: { clientSeed: true } });
  if (!active?.clientSeed) throw new AppError("CLIENT_SEED_REQUIRED", "Choose your client seed before opening a case.");

  try {
    return await prisma.$transaction(async (tx) => {
      const [reward] = await tx.$queryRaw<{ credits: number; caseId: string }[]>`
        SELECT "credits", "caseId" FROM "StreakReward" WHERE "id" = ${rewardId} AND "userId" = ${userId} FOR UPDATE`;
      if (!reward) throw new AppError("NOT_FOUND");
      const user = await tx.user.findUnique({ where: { id: userId }, select: { ageVerifiedAt: true, selfExcludedUntil: true } });
      if (!user) throw new AppError("UNAUTHENTICATED");
      await assertAgeVerified(user.ageVerifiedAt);
      assertNotSelfExcluded(user.selfExcludedUntil);
      if (reward.credits < quantity) throw new AppError("NO_CREDITS", "Not enough cases left on this reward.");

      const kase = await tx.case.findUniqueOrThrow({ where: { id: reward.caseId }, include: { series: { include: { creator: true } } } });
      if (!caseAvailable(kase)) throw new AppError("CASE_UNAVAILABLE");

      await tx.streakReward.update({ where: { id: rewardId }, data: { credits: { decrement: quantity } } });
      const purchase = await tx.purchase.create({
        data: {
          userId, caseId: kase.id, streakRewardId: rewardId, quantity, amountCents: 0, provider: STREAK_PROVIDER, idempotencyKey,
          status: "PAID", paidAt: new Date(),
        },
      });
      const result = await fulfillInTx(tx, purchase.id);
      return { ...result, credits: reward.credits - quantity };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await replay();
      if (again) return again;
    }
    throw e;
  }
}

async function replayOpening(userId: string, rewardId: string, idempotencyKey: string): Promise<StreakOpenResult | null> {
  const p = await prisma.purchase.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } }, select: { id: true, provider: true, streakRewardId: true } });
  if (!p) return null;
  if (p.provider !== STREAK_PROVIDER || p.streakRewardId !== rewardId) throw new AppError("IDEMPOTENCY_CONFLICT");
  const result = await prisma.$transaction((tx) => fulfillInTx(tx, p.id));
  const reward = await prisma.streakReward.findUniqueOrThrow({ where: { id: rewardId }, select: { credits: true } });
  return { ...result, credits: reward.credits };
}
