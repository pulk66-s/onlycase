"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useT } from "@/i18n/provider";
import { api } from "./types";

/**
 * The member's favourite cases, shared by every star of the app (cards, rows, case page, rail count). Starring is
 * optimistic: the star changes at once, the server confirms, and a failure puts it back. Each change shows a toast with
 * « Annuler ». `version` moves on every change so the Favoris tab can reload its list.
 */
type Toast = { id: number; text: string; star: boolean; undo: (() => void) | null };
type State = { slugs: ReadonlySet<string>; count: number; version: number; toast: Toast | null };

let state: State = { slugs: new Set(), count: 0, version: 0, toast: null };
const listeners = new Set<() => void>();
const emit = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => state;
const SERVER_STATE: State = state;

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(text: string, undo: (() => void) | null, star = false) {
  const id = ++toastSeq;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (state.toast?.id === id) emit({ toast: null }); }, 5000);
  emit({ toast: { id, text, star, undo } });
}

/** Reads the member's favourites (on sign-in, and to resync after a failed write). */
export async function loadFavourites() {
  try {
    const r = await api<{ slugs: string[]; count: number }>("/api/me/favourites");
    emit({ slugs: new Set(r.slugs), count: r.count, version: state.version + 1 });
  } catch { /* the stars simply keep what they show */ }
}

/** Stars with a write on its way: a second click waits for the server's answer, so the star always matches it. */
const inFlight = new Set<string>();

async function write(slug: string, on: boolean) {
  if (inFlight.has(slug)) return false;
  inFlight.add(slug);
  const slugs = new Set(state.slugs);
  if (on) slugs.add(slug); else slugs.delete(slug);
  emit({ slugs, count: Math.max(0, state.count + (on === state.slugs.has(slug) ? 0 : on ? 1 : -1)) });
  try {
    const r = await api<{ favourite: boolean; count: number }>(`/api/me/favourites/${encodeURIComponent(slug)}`, { method: on ? "PUT" : "DELETE" });
    emit({ count: r.count, version: state.version + 1 });
    return true;
  } catch (e) {
    // Back to what the server holds (not to a count read before other stars changed meanwhile).
    await loadFavourites();
    showToast((e as Error).message, null);
    return false;
  } finally {
    inFlight.delete(slug);
  }
}

/** The stars' state and the toggle (with its toast and « Annuler »). */
export function useFavourites() {
  const s = useSyncExternalStore(subscribe, snapshot, () => SERVER_STATE);
  const t = useT();
  const toggle = useCallback(async (slug: string) => {
    const on = !state.slugs.has(slug);
    if (!(await write(slug, on))) return;
    showToast(on ? t("Added to your favourites") : t("Removed from your favourites"), () => {
      emit({ toast: null });
      void write(slug, !on);
    }, on);
  }, [t]);
  return { has: (slug: string) => s.slugs.has(slug), count: s.count, version: s.version, toggle };
}

const STAR = "M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z";
export function StarIcon({ on, size = 18 }: { on: boolean; size?: number }) {
  return <svg className={`star-i${on ? " on" : ""}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={STAR} /></svg>;
}

/** ☆/★ on a card or a row. */
export function FavStar({ slug, className = "" }: { slug: string; className?: string }) {
  const t = useT();
  const { has, toggle } = useFavourites();
  const on = has(slug);
  const label = on ? t("Remove from your favourites") : t("Add to your favourites");
  return (
    <button type="button" className={`fav-star${on ? " on" : ""} ${className}`} aria-pressed={on} aria-label={label} title={label}
      onClick={(e) => { e.stopPropagation(); void toggle(slug); }}>
      <StarIcon on={on} />
    </button>
  );
}

/** The case page's header button: « ☆ Ajouter à tes favoris » / « ★ Dans tes favoris ». */
export function FavButton({ slug }: { slug: string }) {
  const t = useT();
  const { has, toggle } = useFavourites();
  const on = has(slug);
  return (
    <button type="button" className={`fav-pill${on ? " on" : ""}`} aria-pressed={on} onClick={() => void toggle(slug)}
      title={on ? t("Remove from your favourites") : undefined}>
      <StarIcon on={on} size={16} />{on ? t("In your favourites") : t("Add to your favourites")}
    </button>
  );
}

/** « Ajoutée à tes favoris · Annuler », for 5 seconds. */
export function FavouriteToast() {
  const t = useT();
  const { toast } = useSyncExternalStore(subscribe, snapshot, () => SERVER_STATE);
  useEffect(() => () => clearTimeout(toastTimer), []);
  if (!toast) return null;
  return (
    <div className="toast fav-toast" role="status">
      {toast.star && <StarIcon on size={16} />}
      <span>{toast.text}</span>
      {toast.undo && <button type="button" onClick={toast.undo}>{t("Undo")}</button>}
    </div>
  );
}
