import { newSeedRecord } from "./seeds";
import { prisma } from "./db";

export async function createUser(input: {
  email: string;
  username: string;
  ageVerifiedAt?: Date | null;
  weeklySpendLimitCents?: number | null;
  withdrawalWaivedAt?: Date | null;
}) {
  return prisma.user.create({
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
