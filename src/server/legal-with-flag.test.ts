import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";
import { resetDb } from "../../test/db";
import { FlagGate } from "@/app/[lang]/legal/with-flag";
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
});
