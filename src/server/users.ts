import { newSeedRecord } from "./seeds";
import { prisma } from "./db";

export async function createUser(input: {
  email: string;
  username: string;
  ageVerifiedAt?: Date | null;
  weeklySpendLimitCents?: number | null;
}) {
  return prisma.user.create({
    data: {
      email: input.email,
      username: input.username,
      ageVerifiedAt: input.ageVerifiedAt ?? null,
      weeklySpendLimitCents: input.weeklySpendLimitCents ?? null,
      seeds: { create: newSeedRecord() },
    },
  });
}
