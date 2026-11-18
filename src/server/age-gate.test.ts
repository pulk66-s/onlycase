import { createElement, isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { AgeGate } from "@/components/age-gate";
import { AgeGateDialog } from "@/components/age-gate-dialog";
import { AGE_COOKIE } from "@/lib/age-gate";
import { prisma } from "./db";
import { SESSION_COOKIE } from "./auth";
import { isEnabled, resetFlagCache, setFlag } from "./flags";

/** The request cookies seen by the server component. */
let jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: (k: string) => jar.has(k), get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined) }),
}));

const page = createElement("main", null, "creator content");

beforeEach(async () => {
  await resetDb();
  resetFlagCache();
  jar = new Map();
});

const switchOn = async () => setFlag((await prisma.user.create({ data: { email: "a@x.fr", username: "admin", role: "ADMIN" } })).id, "ageGate", true);

describe("ageGate flag", () => {
  it("is off when nothing is stored, and then leaves the public pages exactly as they are", async () => {
    expect(await isEnabled("ageGate")).toBe(false);
    expect(await AgeGate({ children: page })).toBe(page);
  });

  it("once on, lays the gate over the page for a visitor, the page still rendered underneath", async () => {
    await switchOn();
    const gated = (await AgeGate({ children: page })) as ReactElement<{ children: unknown }>;
    expect(isValidElement(gated)).toBe(true);
    expect(gated.type).toBe(AgeGateDialog);
    expect(gated.props.children).toBe(page);
  });

  it("is never shown to a signed-in member, nor to a visitor who already confirmed", async () => {
    await switchOn();
    jar.set(SESSION_COOKIE, "s");
    expect(await AgeGate({ children: page })).toBe(page);
    jar = new Map([[AGE_COOKIE, "18"]]);
    expect(await AgeGate({ children: page })).toBe(page);
  });
});
