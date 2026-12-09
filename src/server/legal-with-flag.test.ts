import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";
import { resetDb } from "../../test/db";
import { FlagGate, FlagOffGate, KycProviderGate } from "@/app/[lang]/legal/with-flag";
import { prisma } from "./db";
import { setFlag } from "./flags";

// Outside a request, connection() has nothing to wait for.
vi.mock("next/server", () => ({ connection: async () => {} }));

beforeEach(resetDb);

describe("legal passages tied to a flag", () => {
  it("are published only while the flag is on (model releases)", async () => {
    const admin = await prisma.user.create({ data: { email: "a@x.fr", username: "admin", role: "ADMIN" } });
    await setFlag(admin.id, "modelReleases", false);
    expect(await FlagGate({ flag: "modelReleases", children: "people depicted" })).toBeNull();
    await setFlag(admin.id, "modelReleases", true);
    const shown = await FlagGate({ flag: "modelReleases", children: "people depicted" });
    expect(isValidElement(shown)).toBe(true);
    expect((shown as { props: { children: unknown } }).props.children).toBe("people depicted");
  });

  it("name the identity provider only while the verification is on and that provider is configured (Didit)", async () => {
    const admin = await prisma.user.create({ data: { email: "a@x.fr", username: "admin", role: "ADMIN" } });
    const before = process.env.KYC_VERIFICATION;
    try {
      await setFlag(admin.id, "kycVerification", true);
      process.env.KYC_VERIFICATION = "mock";
      expect(await KycProviderGate({ provider: "didit", children: "Didit" })).toBeNull();
      process.env.KYC_VERIFICATION = "didit";
      expect(isValidElement(await KycProviderGate({ provider: "didit", children: "Didit" }))).toBe(true);
      await setFlag(admin.id, "kycVerification", false);
      expect(await KycProviderGate({ provider: "didit", children: "Didit" })).toBeNull();
    } finally {
      if (before === undefined) delete process.env.KYC_VERIFICATION;
      else process.env.KYC_VERIFICATION = before;
    }
  });

  it("publish the opposite passage only while the flag is off (trading)", async () => {
    const admin = await prisma.user.create({ data: { email: "a@x.fr", username: "admin", role: "ADMIN" } });
    await setFlag(admin.id, "trading", false);
    expect(isValidElement(await FlagOffGate({ flag: "trading", children: "no trades" }))).toBe(true);
    await setFlag(admin.id, "trading", true);
    expect(await FlagOffGate({ flag: "trading", children: "no trades" })).toBeNull();
  });
});
