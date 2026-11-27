import { afterEach, describe, expect, it, vi } from "vitest";
import { mayUseUiSwitcher } from "./super-admin";

const admin = { email: "boss@onlycase.local", role: "ADMIN" };
const member = { email: "fan@onlycase.local", role: "USER" };
const creator = { email: "pigeon@onlycase.local", role: "CREATOR" };

describe("mayUseUiSwitcher", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("shows the design switch to everyone in development", () => {
    expect(mayUseUiSwitcher(null, "development")).toBe(true);
    expect(mayUseUiSwitcher(member, "development")).toBe(true);
  });

  it("keeps it from visitors, members and creators in production", () => {
    vi.stubEnv("SUPER_ADMIN_EMAIL", "");
    expect(mayUseUiSwitcher(null, "production")).toBe(false);
    expect(mayUseUiSwitcher(member, "production")).toBe(false);
    expect(mayUseUiSwitcher(creator, "production")).toBe(false);
    expect(mayUseUiSwitcher(admin, "production")).toBe(true);
  });

  it("follows the moderation rule when a super admin is set", () => {
    vi.stubEnv("SUPER_ADMIN_EMAIL", "Boss@OnlyCase.local");
    expect(mayUseUiSwitcher(admin, "production")).toBe(true);
    expect(mayUseUiSwitcher({ email: "other@onlycase.local", role: "ADMIN" }, "production")).toBe(false);
  });
});
