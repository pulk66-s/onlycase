import { newSeedRecord } from "./seeds";
import { prisma, type Tx } from "./db";

export async function createUser(input: {
  email: string;
  username: string;
  ageVerifiedAt?: Date | null;
  weeklySpendLimitCents?: number | null;
  withdrawalWaivedAt?: Date | null;
}, db: Pick<Tx, "user"> = prisma) {
  return db.user.create({
    data: {
      email: input.email,
      username: input.username,
      ageVerifiedAt: input.ageVerifiedAt ?? null,
      weeklySpendLimitCents: input.weeklySpendLimitCents ?? null,
      withdrawalWaivedAt: input.withdrawalWaivedAt ?? null,
      seeds: { create: newSeedRecord() },
    },
  });
}
