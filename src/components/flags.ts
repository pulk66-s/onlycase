"use client";

import { useSyncExternalStore } from "react";
import { FLAGS, FLAG_KEYS, type FlagState } from "@/lib/flags";

const POLL_MS = 30_000;
const defaults = Object.fromEntries(FLAG_KEYS.map((k) => [k, FLAGS[k].default])) as FlagState;

/** One shared store (and one poll) for every component that reads a flag. */
let state = defaults;
const listeners = new Set<() => void>();

function load() {
  fetch("/api/flags", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((f: FlagState | null) => {
      if (!f || FLAG_KEYS.every((k) => state[k] === f[k])) return;
      state = { ...defaults, ...f };
      listeners.forEach((l) => l());
    })
    .catch(() => {});
}
const onVisible = () => { if (document.visibilityState === "visible") load(); };

function subscribe(listener: () => void) {
  listeners.add(listener);
  let timer: ReturnType<typeof setInterval> | undefined;
  if (listeners.size === 1) {
    load();
    timer = setInterval(load, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    stopPolling = () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopPolling?.();
  };
}
let stopPolling: (() => void) | undefined;

/** Live feature flags: read at load, then every 30 s and whenever the tab regains focus, so a switch reaches open sessions without a reload. */
export function useFlags(): FlagState {
  return useSyncExternalStore(subscribe, () => state, () => defaults);
}

/** Applies a state already known (e.g. right after an admin switch) without waiting for the next poll. */
export function setFlagsLocally(f: FlagState) {
  state = { ...defaults, ...f };
  listeners.forEach((l) => l());
}
