import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { feedbackTaskTitle, notifyMyWorldFeedback, resetMyWorldCache } from "./my-world";

const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
let projects: { id: number; name: string }[] = [];
let failTasks = false;

beforeEach(() => {
  calls.length = 0;
  projects = [{ id: 3, name: "perso" }, { id: 12, name: "OnlyCase" }];
  failTasks = false;
  resetMyWorldCache();
  process.env.MY_WORLD_API_URL = "https://world.test/api/";
  process.env.MY_WORLD_API_TOKEN = "jwt";
  process.env.APP_URL = "https://onlycase.test";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
    if (url.endsWith("/projects")) return Response.json(projects);
    if (failTasks) return new Response("nope", { status: 401 });
    return Response.json({ id: 99 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ["MY_WORLD_API_URL", "MY_WORLD_API_TOKEN", "MY_WORLD_PROJECT_ID", "APP_URL"]) delete process.env[k];
});

const bug = { kind: "BUG" as const, username: "jeanne", message: "The case\n won't open" };

describe("my_world feedback tasks", () => {
  it("creates a task in the onlycase project, found by name once", async () => {
    await notifyMyWorldFeedback(bug);
    await notifyMyWorldFeedback({ ...bug, kind: "IDEA", message: "Dark mode" });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://world.test/api/projects", "POST https://world.test/api/tasks", "POST https://world.test/api/tasks",
    ]);
    expect(calls[1].auth).toBe("Bearer jwt");
    expect(calls[1].body).toEqual({
      title: "[Beta · Bug] @jeanne : The case won't open", projectId: 12, priority: 2, status: "todo", domain: "pro",
      source: { kind: "manual", label: "onlycase beta feedback", url: "https://onlycase.test/#admin=feedback" },
    });
    expect(calls[2].body).toMatchObject({ title: "[Beta · Idée] @jeanne : Dark mode", priority: 3 });
  });

  it("uses MY_WORLD_PROJECT_ID without a lookup, and no project when none is named onlycase", async () => {
    process.env.MY_WORLD_PROJECT_ID = "7";
    await notifyMyWorldFeedback(bug);
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ projectId: 7 });
    delete process.env.MY_WORLD_PROJECT_ID;
    projects = [];
    await notifyMyWorldFeedback(bug);
    expect(calls[2].body).toMatchObject({ projectId: null });
  });

  it("does nothing when not configured, and never throws", async () => {
    delete process.env.MY_WORLD_API_TOKEN;
    await notifyMyWorldFeedback(bug);
    expect(calls).toHaveLength(0);
    process.env.MY_WORLD_API_TOKEN = "jwt";
    failTasks = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(notifyMyWorldFeedback(bug)).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledWith("my_world feedback task failed", expect.any(Error));
    err.mockRestore();
  });

  it("cuts a long message in the title", () => {
    const title = feedbackTaskTitle({ ...bug, message: "x".repeat(500) });
    expect(title).toHaveLength(140);
    expect(title.endsWith("…")).toBe(true);
  });
});
