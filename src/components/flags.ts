"use client";

import { useEffect, useState } from "react";
import { FLAGS, FLAG_KEYS, type FlagState } from "@/lib/flags";

const POLL_MS = 30_000;
const defaults = Object.fromEntries(FLAG_KEYS.map((k) => [k, FLAGS[k].default])) as FlagState;

/** Live feature flags: read at load, then every 30 s and whenever the tab regains focus, so a switch reaches open sessions without a reload. */
export function useFlags(): FlagState {
  const [flags, setFlags] = useState<FlagState>(defaults);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch("/api/flags", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((f: FlagState | null) => { if (alive && f) setFlags((prev) => (FLAG_KEYS.every((k) => prev[k] === f[k]) ? prev : { ...defaults, ...f })); })
        .catch(() => {});
    };
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    load();
    const timer = setInterval(load, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return flags;
}
