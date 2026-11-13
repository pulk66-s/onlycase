import type { FeedbackKind } from "@/generated/prisma/client";
import { appUrl } from "./mail";

/**
 * my_world (the owner's personal dashboard): each beta feedback becomes a task in its "onlycase" project, next to the
 * moderation email. Env: MY_WORLD_API_URL (e.g. https://<domain>/api) and MY_WORLD_API_TOKEN (a long-lived JWT, made on the
 * my_world server with `docker compose run --rm api token 1`); both unset = off. MY_WORLD_PROJECT_ID pins the project,
 * otherwise the one named "onlycase" is looked up once (no project = the task is created without one).
 */
const TITLE_MAX = 140;
const TIMEOUT_MS = 10_000;
const PROJECT_NAME = "onlycase";

function config() {
  const apiUrl = process.env.MY_WORLD_API_URL?.trim().replace(/\/$/, ""), token = process.env.MY_WORLD_API_TOKEN?.trim();
  return apiUrl && token ? { apiUrl, token } : null;
}

async function call(path: string, init: RequestInit = {}) {
  const c = config()!;
  const res = await fetch(`${c.apiUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`my_world ${init.method ?? "GET"} ${path}: HTTP ${res.status}`);
  return res.json();
}

let cachedProject: Promise<number | null> | null = null;

/** The "onlycase" project's id: MY_WORLD_PROJECT_ID, or found by name once (a failed lookup is retried next time). */
function projectId(): Promise<number | null> {
  const pinned = Number(process.env.MY_WORLD_PROJECT_ID);
  if (process.env.MY_WORLD_PROJECT_ID && Number.isInteger(pinned)) return Promise.resolve(pinned);
  cachedProject ??= call("/projects").then(
    (projects: { id: number; name: string }[]) => projects.find((p) => p.name.trim().toLowerCase() === PROJECT_NAME)?.id ?? null,
    (e) => { cachedProject = null; throw e; },
  );
  return cachedProject;
}

/** Tests: forget the looked-up project. */
export const resetMyWorldCache = () => { cachedProject = null; };

const KIND_LABEL: Record<FeedbackKind, string> = { BUG: "Bug", IDEA: "Idée", OTHER: "Retour" };

/** The task's title: there is no description field, so the kind, the member and the start of the message. */
export function feedbackTaskTitle(f: { kind: FeedbackKind; username: string; message: string }) {
  const title = `[Beta · ${KIND_LABEL[f.kind]}] @${f.username} : ${f.message.replace(/\s+/g, " ").trim()}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

/**
 * Adds a task to my_world for a new beta feedback. Never throws and is not awaited by the caller (like the moderation
 * email), and never retried: my_world has no idempotency key, a retried POST could create the task twice.
 */
export async function notifyMyWorldFeedback(f: { kind: FeedbackKind; username: string; message: string }) {
  if (!config()) return;
  try {
    await call("/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: feedbackTaskTitle(f),
        projectId: await projectId(),
        priority: f.kind === "BUG" ? 2 : 3,
        status: "todo",
        domain: "pro",
        source: { kind: "manual", label: "onlycase beta feedback", url: `${appUrl()}/#admin=feedback` },
      }),
    });
  } catch (e) {
    console.error("my_world feedback task failed", e);
  }
}
