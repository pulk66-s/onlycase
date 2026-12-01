"use client";

import type { MediaKind } from "@/lib/media";
import { useT } from "@/i18n/provider";
import { CardZoom, type ZoomCard } from "./card-zoom";
import { Media } from "./media";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import type { FxStep, OpeningFx } from "@/lib/opening-fx";
import { decraftableFromOpening, decraftRecap, duplicateBadge, duplicateTag, duplicateValue, paidOnDecraft } from "@/lib/draw/duplicates";
import { createParticles, isLite, playSound, sfx, vibrate, type Particles } from "./fx";
import { useFlags } from "./flags";
import { Crate, Emblem, Pack } from "./pack";
import {
  decraftCopies, LEVEL_COLORS, PITY_DISABLED, type OpenResult, type Opening, type PityCfg, type TierFx,
} from "./types";

export type Job =
  /** `free`: opened with shards (crafted), so there is no "buy again" at the end. */
  | { kind: "open"; id: string; quantity: 1 | 10; promise: Promise<OpenResult>; free?: boolean };

export type StageCtx = {
  seriesTitle: string; total: number; ownedBefore: number; pityCfg: PityCfg;
  canBuy: (q: 1 | 10) => boolean; labels: { one: string; ten: string };
  /** Names of the rarities targeted by pity (specific to the collection). */
  topLabel?: string; guaranteeLabel?: string;
  /** Opening effects made by the drop's creator (null: platform defaults). */
  fx?: OpeningFx | null;
  /** Studio preview: nothing to buy at the end. */
  preview?: boolean;
};

/** `shards`: what the duplicate is worth (see duplicateValue); `shardsGained`/`decraftValue`: as dealt, for its labels. */
type CardVM = {
  photoId: string; tier: TierFx; number: number; title: string; imageUrl: string; kind: MediaKind; isNew: boolean; shards: number; foil: boolean;
  shardsGained: number; decraftValue?: number;
};
type Badge = { key: string; text: string; cls: string };

const toVM = (o: Opening): CardVM => ({
  photoId: o.photo.id, tier: o.tier, number: o.photo.number, title: o.photo.title, imageUrl: o.photo.imageUrl, kind: o.photo.kind, isNew: o.isNew, shards: duplicateValue(o), foil: o.foil,
  shardsGained: o.shardsGained, decraftValue: o.decraftValue,
});
const LEGEND_CONFETTI = ["#f5b301", "#ffd966", "#fff3c4", "#ff9f1c"];
const EPIC_CONFETTI = ["#a855f7", "#d8b4fe", "#ffffff"];
const FOIL_CONFETTI = ["#ff9de2", "#9df6ff", "#fff59d", "#b8ffb0", "#ffffff"];
const CANCEL = Symbol("cancel");
/** Stand-in for `sfx` when the creator muted or replaced a step's sounds. */
const MUTED = Object.fromEntries(Object.keys(sfx).map((k) => [k, () => {}])) as unknown as typeof sfx;
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function preload(items: { imageUrl: string; kind: MediaKind }[]) {
  return Promise.all(items.map((m) => new Promise<void>((res) => {
    if (m.kind === "video") { const v = document.createElement("video"); v.onloadeddata = v.onerror = () => res(); v.preload = "auto"; v.src = m.imageUrl; return; }
    const i = new Image(); i.onload = i.onerror = () => res(); i.src = m.imageUrl;
  })));
}
/** Waits for `p`, but never more than `ms`: a slow network delays the reveal a little, never blocks it. */
const atMost = (p: Promise<unknown>, ms: number) => Promise.race([p, new Promise((res) => setTimeout(res, ms))]);

export function Stage({ job, ctx, onClose, onAgain }: {
  job: Job; ctx: StageCtx; onClose: () => void; onAgain: (q: 1 | 10) => void;
}) {
  const t = useT();
  const stageRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const packRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const tiltRef = useRef<HTMLDivElement>(null);
  const miniRefs = useRef<(HTMLDivElement | null)[]>([]);
  const fxRef = useRef<Particles | null>(null);
  const skipRef = useRef(false);
  const protectedRef = useRef(false);
  const waiters = useRef(new Set<() => void>());
  const flipResolve = useRef<(() => void) | null>(null);
  const tapResolve = useRef<(() => void) | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const botRef = useRef<HTMLDivElement>(null);
  const flippedRef = useRef(new Set<number>());

  const [phase, setPhase] = useState<"wait" | "pack" | "cards" | "done" | "error">("wait");
  const [error, setError] = useState("");
  const [packGone, setPackGone] = useState(false);
  const [charged, setCharged] = useState(false);
  const [crateOpen, setCrateOpen] = useState(false);
  const [crateUnlock, setCrateUnlock] = useState(false);
  const [crateColors, setCrateColors] = useState<string[]>([]);
  const [glow, setGlow] = useState("#ffffff");
  const [rays, setRays] = useState(false);
  const [blackout, setBlackout] = useState(false);
  const [flashKey, setFlashKey] = useState(0);
  const [flashWhite, setFlashWhite] = useState(false);
  const [beam, setBeam] = useState(0);
  /** Legendary cinematic overlay: "open" when the pack/case bursts, "reveal" when the card flips. */
  const [lg, setLg] = useState<{ key: number; kind: "open" | "reveal"; x: number; y: number; label: string } | null>(null);
  const lgTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [tearPos, setTearPos] = useState<{ x: number; y: number } | null>(null);
  const [single, setSingle] = useState<{ vm: CardVM; flipped: boolean; blur: boolean; holo: boolean } | null>(null);
  const [multi, setMulti] = useState<CardVM[]>([]);
  const [flipped, setFlipped] = useState<Set<number>>(new Set());
  const [title, setTitle] = useState<{ label: string; sub: string; big: boolean } | null>(null);
  const [hint, setHint] = useState("");
  const [badges, setBadges] = useState<Badge[]>([]);
  const [prog, setProg] = useState<{ owned: number; shown: number } | null>(null);
  const [pityNow, setPityNow] = useState<{ leg: number | null; rare: number | null } | null>(null);
  const [canSkip, setCanSkip] = useState(false);
  const [revealAll, setRevealAll] = useState(false);
  const [recapList, setRecapList] = useState<CardVM[]>([]);
  /** Revealed cards opened full size (tap on one), browsable. */
  const [zoom, setZoom] = useState<{ cards: ZoomCard[]; start: number } | null>(null);
  const zoomCard = (vm: CardVM, i: number): ZoomCard => ({ ...vm, key: String(i), badge: vm.isNew ? t("NEW") : undefined, foil: vm.foil });
  /** Duplicates of this opening already turned into shards (indexes in `multi`, or 0 for a single card). */
  const [decrafted, setDecrafted] = useState<Set<number>>(new Set());
  const [decrafting, setDecrafting] = useState(false);
  const flags = useFlags();

  useEffect(() => {
    const fx = createParticles(canvasRef.current!);
    fxRef.current = fx;
    return () => { fx.destroy(); fxRef.current = null; };
  }, []);

  /* ---------- Sequence helpers ---------- */
  const dead = useRef(false);
  useEffect(() => {
    const ws = waiters.current;
    dead.current = false;
    return () => { dead.current = true; ws.forEach((w) => w()); };
  }, []);

  const sleep = useCallback((ms: number) => new Promise<void>((resolve) => {
    if (dead.current) return resolve();
    if (skipRef.current && !protectedRef.current) return resolve();
    const w = () => { clearTimeout(t); waiters.current.delete(w); resolve(); };
    const t = setTimeout(w, ms);
    waiters.current.add(w);
  }).then(() => { if (dead.current) throw CANCEL; }), []);

  const center = (el: Element | null) => {
    const b = el?.getBoundingClientRect();
    return b ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 };
  };
  const shake = useCallback((a: number, ms: number) => {
    if (reducedMotion()) return;
    const kf: Keyframe[] = [];
    for (let i = 0; i < 8; i++) kf.push({ transform: `translate(${(Math.random() * 2 - 1) * a}px,${(Math.random() * 2 - 1) * a}px)` });
    kf.push({ transform: "none" });
    innerRef.current?.animate(kf, { duration: ms });
  }, []);
  const flash = useCallback((white = false) => { setFlashWhite(white); setFlashKey((k) => k + 1); }, []);
  /** Zoom "punch" on the whole stage: the impact feel. */
  const punch = useCallback((amount: number, ms = 420) => {
    if (reducedMotion()) return;
    innerRef.current?.animate([{ scale: 1 }, { scale: 1 + amount, offset: 0.18 }, { scale: 1 }], { duration: ms, easing: "ease-out" });
  }, []);
  const legendFx = useCallback((kind: "open" | "reveal", x: number, y: number, label = "") => {
    if (reducedMotion()) return;
    clearTimeout(lgTimer.current);
    setLg((o) => ({ key: (o?.key ?? 0) + 1, kind, x, y, label }));
    lgTimer.current = setTimeout(() => setLg(null), kind === "open" ? 3200 : 4200);
  }, []);
  const setCharge = useCallback((v: number) => stageRef.current?.style.setProperty("--charge", String(v)), []);
  /** Shockwave rings staggered from a point. */
  const rings = useCallback((x: number, y: number, color: string, n: number, speed = 14) => {
    for (let i = 0; i < n; i++) setTimeout(() => fxRef.current?.ring(x, y, i % 2 ? "#ffffff" : color, speed * (1 - i * 0.12)), i * 110);
  }, []);
  const addBadge = useCallback((text: string, cls = "", key = text) => setBadges((b) => [...b.filter((x) => x.key !== key), { key, text, cls }]), []);

  const countUp = useCallback((target: number, fmt: (v: number) => string, key: string, cls: string) => new Promise<void>((resolve) => {
    if (skipRef.current || target <= 0) { addBadge(fmt(target), cls, key); return resolve(); }
    const t0 = performance.now(), dur = 700;
    let last = -1;
    const step = (now: number) => {
      if (dead.current) return resolve();
      const k = Math.min(1, (now - t0) / dur), v = Math.round(target * (1 - (1 - k) ** 3));
      if (v !== last) { addBadge(fmt(v), cls, key); sfx.tick(); last = v; }
      if (k < 1) requestAnimationFrame(step); else resolve();
    };
    requestAnimationFrame(step);
  }), [addBadge]);

  const showProgress = useCallback(async (newCount: number) => {
    const before = ctx.ownedBefore;
    setProg({ owned: before + newCount, shown: before });
    await new Promise((r) => setTimeout(r, 60));
    setProg({ owned: before + newCount, shown: before + newCount });
  }, [ctx.ownedBefore]);

  /* ---------- Creator-made effects (src/lib/opening-fx.ts) ---------- */
  const custom = ctx.fx ?? null;
  const bestRef = useRef(0);
  /** The creator's version of a step applies from its minimum level. */
  const applies = useCallback((s: FxStep, lvl: number) => !!custom && lvl >= custom.steps[s].minLevel, [custom]);
  /** Whether the platform visuals / sounds of a step still play: kept, added to, or the creator's version doesn't apply at this level. */
  const keepV = useCallback((s: FxStep, lvl: number) => !applies(s, lvl) || ["default", "add"].includes(custom!.steps[s].visual.mode), [applies, custom]);
  const snd = useCallback((s: FxStep, lvl: number) => (!applies(s, lvl) || ["default", "add"].includes(custom!.steps[s].sound.mode) ? sfx : MUTED), [applies, custom]);
  const vfx = useCallback((s: FxStep, lvl: number) => (keepV(s, lvl) ? fxRef.current : null), [keepV]);
  const runCustom = useCallback((s: FxStep, lvl: number, x: number, y: number, color: string) => {
    if (!custom || !applies(s, lvl)) return;
    const { visual: v, sound } = custom.steps[s];
    if (sound.mode === "add" || sound.mode === "replace") playSound(sound.layers);
    if (v.mode !== "add" && v.mode !== "replace") return;
    if (!reducedMotion()) for (const l of v.layers) fxRef.current?.emit(l, x, y, [color, "#ffffff"]);
    if (v.shake) shake(v.shake, 420);
    if (v.punch) punch(v.punch);
    if (v.flash !== "none") flash(v.flash === "white");
    if (v.glow) setGlow(v.glow);
    if (v.vibrate) vibrate(v.vibrate);
  }, [custom, applies, shake, punch, flash]);
  const tempo = custom?.tempo ?? 1;

  const tierSteps = useCallback(async (maxR: number, ms: number, stepMs: number, finalColor: string) => {
    await sleep(200);
    const total = ms + stepMs * (maxR + 1);
    const pack = center(packRef.current), kv = keepV("charge", maxR);
    snd("charge", maxR).rumble(ms / 1000); snd("charge", maxR).charge(total / 1000, maxR);
    if (kv) {
      vibrate(30); setCharge(0.15);
      packRef.current?.animate(
        Array.from({ length: 24 }, (_, i) => {
          const a = (i / 24) ** 1.5 * (8 + maxR * 2), r = () => (Math.random() * 2 - 1) * a;
          return { transform: `translate(${r()}px,${r()}px) rotate(${r() / 2}deg) scale(${1 + (i / 24) * 0.08})` };
        }).concat([{ transform: "scale(1.08)" }]),
        { duration: ms, fill: "forwards" },
      );
    }
    runCustom("charge", maxR, pack.x, pack.y, LEVEL_COLORS[0]);
    // energy is sucked into the pack during the rumble
    const { x, y } = pack;
    const pulls = 5;
    for (let i = 0; i < pulls; i++) {
      if (skipRef.current) break;
      vfx("charge", maxR)?.implode(x, y, LEVEL_COLORS[Math.min(maxR, Math.round((i / pulls) * maxR))], 10 + i * 5 + maxR * 3, 260 + i * 25, 34);
      if (kv) setCharge(0.15 + (i / pulls) * 0.25);
      await sleep(ms / pulls);
    }
    setCharged(true);
    for (let t = 0; t <= maxR; t++) {
      if (skipRef.current) break;
      const col = t === maxR ? finalColor : LEVEL_COLORS[t], c = center(packRef.current);
      snd("tier", t).tier(t);
      if (keepV("tier", t)) {
        setGlow(col); setCharge(0.4 + ((t + 1) / (maxR + 1)) * 0.6); vibrate(20 + t * 20); shake(2 + t * 2.5, 260);
        packRef.current?.firstElementChild?.animate([{ scale: 1 }, { scale: 1.12 + t * 0.02, offset: 0.3 }, { scale: 1 }], { duration: stepMs, easing: "ease-out" });
        fxRef.current?.burst(c.x, c.y, col, 12 + t * 10, 2.5 + t);
        fxRef.current?.ring(c.x, c.y, col, 8 + t * 2);
        if (t >= 2) fxRef.current?.implode(c.x, c.y, col, 30 + t * 10, 340, 24);
      }
      runCustom("tier", t, c.x, c.y, col);
      await sleep(t === maxR ? stepMs + 120 : stepMs);
    }
    setGlow(finalColor);
    // rare+ reveals go dark for a beat: tension before the burst. A creator can also add a suspense beat to lower rarities.
    const sus = custom?.steps.suspense, susOn = applies("suspense", maxR) && sus;
    const extra = susOn && (["add", "replace"].includes(sus.visual.mode) || ["add", "replace"].includes(sus.sound.mode));
    const silent = susOn && sus.visual.mode === "none" && sus.sound.mode === "none";
    if ((maxR >= 3 || extra) && !silent) {
      const legend = maxR === 4, kv = maxR >= 3 && keepV("suspense", maxR), s = maxR >= 3 ? snd("suspense", maxR) : MUTED;
      if (legend) { protectedRef.current = true; skipRef.current = false; setCanSkip(false); }
      if (kv) { setBlackout(true); vibrate(20); }
      const c = center(packRef.current);
      runCustom("suspense", maxR, c.x, c.y, finalColor);
      if (legend) { s.thump(); await sleep(430 * tempo); s.thump(); if (kv) vibrate([40, 80, 80]); await sleep(430 * tempo); s.thump(); await sleep(260 * tempo); }
      else { s.thump(); await sleep(520 * tempo); }
      setBlackout(false);
    }
  }, [shake, sleep, setCharge, keepV, snd, vfx, runCustom, applies, custom, tempo]);

  /**
   * Single opening: the pack is torn in two along a jagged seam, light floods out and the card is "developed" out of it
   * (see `revealSingle(.., emerge)`). The halves live in a fixed layer so the card can take the pack's place at once.
   */
  const tear = useCallback(async (r: number, c: string) => {
    const { x, y } = center(packRef.current), kv = keepV("open", r), s = snd("open", r);
    setTearPos({ x, y }); setPackGone(true); setCharged(false); setCharge(1);
    s.pop(r); s.boom(r);
    if (kv) { flash(r >= 3); vibrate(r >= 3 ? [80, 40, 160] : 50); shake(5 + r * 3, 450); punch(0.03 + r * 0.02); }
    const opts = { duration: 950, easing: "cubic-bezier(.3,.1,.2,1)", fill: "forwards" as const };
    await new Promise((res) => requestAnimationFrame(res));
    topRef.current?.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-46vh) rotate(-16deg) scale(1.15)", opacity: 0 }], opts);
    botRef.current?.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(46vh) rotate(11deg) scale(1.1)", opacity: 0 }], opts);
    if (kv) {
      fxRef.current?.burst(x, y, c, 70 + r * 50, 6 + r * 2.4);
      fxRef.current?.burst(x, y, "#ffffff", 30 + r * 10, 5);
      rings(x, y, c, 1 + Math.ceil(r / 2), 15 + r * 2);
      setBeam((k) => k + 1);
      fxRef.current?.fountain(x, y, [c, "#ffffff"], 40 + r * 22, 12 + r * 1.5);
      if (r >= 3) { setRays(true); fxRef.current?.embers([c, "#ffffff"], 40 + r * 15); }
    }
    if (r === 4) {
      if (kv) {
        legendFx("open", x, y); shake(16, 700); punch(0.09, 700);
        for (const d of [120, 420]) setTimeout(() => rings(x, y, "#ffd966", 5, 20), d);
        vibrate([100, 50, 100, 50, 300]); fxRef.current?.confetti(LEGEND_CONFETTI, 220);
      }
      s.legend(); s.boom(4);
      for (const d of [350, 800, 1300]) setTimeout(() => { if (kv) { fxRef.current?.confetti(LEGEND_CONFETTI, 90); fxRef.current?.fountain(x, y, LEGEND_CONFETTI, 60, 15); } s.sparkle(); }, d);
    } else if (r === 3 && kv) fxRef.current?.confetti(EPIC_CONFETTI, 90);
    runCustom("open", r, x, y, c);
    setTimeout(() => setTearPos(null), 1000);
    setCharge(r >= 3 ? 0.8 : 0.4);
    await sleep(260); // the card starts to develop while the halves are still flying apart
  }, [flash, shake, sleep, punch, rings, setCharge, legendFx, keepV, snd, runCustom]);

  /** ×10: the lock glows and pops, the lid flips open, light pours out and the cards fly up out of the case. */
  const openCrate = useCallback(async (r: number, c: string, colors: string[]) => {
    const { x, y } = center(packRef.current), kv = keepV("open", r), s = snd("open", r);
    setCharged(false); setCharge(0.8); setCrateColors(colors);
    setCrateUnlock(true); s.unlock(); if (kv) vibrate(20);
    await sleep(380);
    setCrateOpen(true);
    s.crateOpen(r);
    const top = y - 60;
    if (kv) {
      setBeam((k) => k + 1); flash(r >= 3);
      vibrate(r >= 3 ? [60, 40, 120] : 40); shake(3 + r * 2, 380); punch(0.02 + r * 0.012);
      packRef.current?.animate([{ transform: "translateY(0) scale(1)" }, { transform: "translateY(5px) scale(1.03,.96)", offset: 0.12 }, { transform: "translateY(-4px) scale(.99,1.01)", offset: 0.4 }, { transform: "none" }], { duration: 700, easing: "ease-out" });
      fxRef.current?.burst(x, top, c, 40 + r * 25, 4 + r * 1.5);
      fxRef.current?.burst(x, top, "#ffffff", 18 + r * 8, 3.5);
      rings(x, top, c, 1 + Math.ceil(r / 2), 11 + r * 2);
      for (const d of [300, 520, 740]) setTimeout(() => fxRef.current?.fountain(x, top, [c, "#ffffff"], 18 + r * 8, 11 + r), d);
      if (r >= 3) { setRays(true); fxRef.current?.embers([c, "#ffffff"], 30 + r * 10); }
    }
    if (r === 4) {
      if (kv) {
        legendFx("open", x, top); shake(14, 650); punch(0.07, 650);
        for (const d of [120, 420]) setTimeout(() => rings(x, top, "#ffd966", 5, 20), d);
        fxRef.current?.confetti(LEGEND_CONFETTI, 160);
      }
      s.boom(4); setTimeout(() => s.legend(), 500);
    }
    else if (r === 3 && kv) fxRef.current?.confetti(EPIC_CONFETTI, 70);
    runCustom("open", r, x, top, c);
    await sleep(1500);
    setPackGone(true);
  }, [flash, shake, sleep, punch, rings, setCharge, legendFx, keepV, snd, runCustom]);

  const celebrate = useCallback(async () => {
    await sleep(700);
    const best = bestRef.current, kv = keepV("complete", best), s = snd("complete", best);
    const root = getComputedStyle(document.documentElement), accent = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback;
    const cols = [accent("--accent", "#00aff0"), accent("--accent-b", "#0068b3"), "#f5b301", "#a855f7", "#22c55e"];
    s.complete();
    if (kv) { fxRef.current?.confetti(cols, 220); flash(true); punch(0.04); }
    for (const d of [300, 700, 1100]) setTimeout(() => { if (kv) fxRef.current?.confetti(cols, 120); s.sparkle(); }, d);
    if (kv) { rings(innerWidth / 2, innerHeight / 2, "#f5b301", 3, 16); vibrate([60, 40, 60, 40, 200]); shake(8, 400); }
    runCustom("complete", best, innerWidth / 2, innerHeight / 2, "#f5b301");
    addBadge(t("SERIES COMPLETE · BONUS UNLOCKED"), "complete");
  }, [t, addBadge, shake, sleep, flash, punch, rings, keepV, snd, runCustom]);

  const finish = useCallback(() => {
    protectedRef.current = false; skipRef.current = false; setCanSkip(false); setPhase("done");
  }, []);

  /* ---------- Revealing a single card ---------- */
  const revealSingle = useCallback(async (vm: CardVM, label?: string, emerge = false) => {
    const r = vm.tier.level, kv = keepV("reveal", r), s = snd("reveal", r);
    setGlow(vm.tier.color);
    setPhase("cards");
    setSingle({ vm, flipped: false, blur: true, holo: false });
    // the card spirals in from the burst, overshoots, then settles
    if (emerge) {
      // overexposed to pure light, then "develops" while rising out of the pack
      // phones repaint the whole card for every frame of a filter animation: opacity and transform only there
      const lite = isLite();
      cardRef.current?.animate([
        { opacity: 0, transform: "translateY(46px) scale(.8)", ...(lite ? {} : { filter: "brightness(7) saturate(0)" }) },
        { opacity: 1, transform: "translateY(-10px) scale(1.05)", offset: 0.5, ...(lite ? {} : { filter: "brightness(2.4) saturate(.5)" }) },
        { opacity: 1, transform: "none", ...(lite ? {} : { filter: "none" }) },
      ], { duration: 1200, easing: "cubic-bezier(.2,.8,.2,1)" });
      await sleep(1000);
    } else {
      cardRef.current?.animate([
        { transform: "translateY(70px) rotate(-30deg) scale(.15)", opacity: 0 },
        { transform: "translateY(-14px) rotate(6deg) scale(1.12)", opacity: 1, offset: 0.65 },
        { transform: "none" },
      ], { duration: 650, easing: "cubic-bezier(.2,.9,.3,1)" });
      await sleep(520);
    }
    // suspense: the higher the tier, the longer the card trembles face-down
    if (r >= 2) {
      const wait = (r === 4 ? 1100 : r === 3 ? 750 : 380) * tempo;
      s.rumble(wait / 1000); if (kv) vibrate(25);
      cardRef.current?.animate(
        Array.from({ length: 16 }, (_, i) => { const a = (i / 16) * (3 + r * 1.5), q = () => (Math.random() * 2 - 1) * a; return { transform: `translate(${q()}px,${q()}px) rotate(${q() / 3}deg) scale(${1 + (i / 16) * 0.05})` }; }),
        { duration: wait },
      );
      const c = center(cardRef.current);
      vfx("reveal", r)?.implode(c.x, c.y, vm.tier.color, 20 + r * 12, 220, Math.round(wait / 16));
      await sleep(wait);
    }
    s.flip(); setSingle((v) => v && { ...v, flipped: true });
    cardRef.current?.animate([{ scale: 1 }, { scale: 1.16, offset: 0.4 }, { scale: 1 }], { duration: 800, easing: "ease-out" });
    await sleep(450);
    setSingle((v) => v && { ...v, blur: false, holo: r >= 2 || vm.foil });
    const { x, y } = center(cardRef.current);
    s.sparkle();
    if (kv) {
      fxRef.current?.burst(x, y, vm.tier.color, 20 + r * 15, 3 + r);
      fxRef.current?.ring(x, y, vm.tier.color, 10 + r * 2.5);
      punch(0.015 + r * 0.012, 360);
      if (r >= 1) shake(r * 2.5, 300);
    }
    if (r >= 3) {
      s.tier(r);
      if (kv) {
        flash(); vibrate([40, 30, 80]);
        fxRef.current?.fountain(x, y + 40, [vm.tier.color, "#ffffff"], 50 + r * 15, 14);
        rings(x, y, vm.tier.color, 3, 17);
      }
    }
    if (r === 4) {
      s.legend(); s.boom(4);
      if (kv) {
        legendFx("reveal", x, y, label ?? vm.tier.label);
        vibrate([100, 50, 100, 50, 300]); shake(14, 650); punch(0.08, 600); flash(true);
        fxRef.current?.confetti(LEGEND_CONFETTI, 200); fxRef.current?.embers(LEGEND_CONFETTI, 70);
        for (const d of [150, 450, 800]) setTimeout(() => rings(x, y, "#ffd966", 4, 19), d);
        for (const d of [450, 950, 1500, 2100]) setTimeout(() => { fxRef.current?.fountain(x, y + 40, LEGEND_CONFETTI, 55, 15); fxRef.current?.confetti(LEGEND_CONFETTI, 60); }, d);
      }
    }
    if (vm.foil) {
      s.sparkle();
      if (kv) { fxRef.current?.confetti(FOIL_CONFETTI, 70); rings(x, y, "#9df6ff", 2, 15); }
    }
    runCustom("reveal", r, x, y, vm.tier.color);
    setTitle({ label: label ?? vm.tier.label, sub: `#${vm.number} · ${vm.title}`, big: r >= 3 });
  }, [sleep, punch, shake, flash, rings, legendFx, keepV, snd, vfx, runCustom, tempo]);

  /* ---------- Scenarios ---------- */
  useEffect(() => {
    async function run() {
      try {
        let result: OpenResult;
        try { result = await job.promise; } catch (e) { setError((e as Error).message); setPhase("error"); return; }
        const ops = result.openings;
        // The media download while the pack charges up (several seconds): waiting for them here kept the player on "Opening…".
        const loaded = preload(ops.map((o) => o.photo));
        setPhase("pack"); setCanSkip(true);
        const bestOp = ops.reduce((a, o) => (o.tier.level > a.tier.level || (o.tier.level === a.tier.level && o.tier.index > a.tier.index) ? o : a), ops[0]);
        const best = bestOp.tier.level;
        bestRef.current = best;
        const newCount = ops.filter((o) => o.isNew).length;
        const shardTotal = ops.reduce((a, o) => a + o.shardsGained, 0);
        const pity = {
          leg: ctx.pityCfg.hard < PITY_DISABLED ? ctx.pityCfg.hard - result.pity.sinceLegendary : null,
          rare: ctx.pityCfg.rareEvery < PITY_DISABLED ? ctx.pityCfg.rareEvery - result.pity.sinceRare : null,
        };

        if (ops.length === 1) {
          const o = ops[0];
          // the pack waits for a tap: nothing happens until the player decides to open it
          setCanSkip(false); setReady(true);
          sfx.sparkle();
          await new Promise<void>((resolve) => { tapResolve.current = resolve; });
          setReady(false); setCanSkip(true); skipRef.current = false;
          await tierSteps(best, 1100 * tempo, 430 * tempo, bestOp.tier.color);
          await atMost(loaded, 1800);
          await tear(best, bestOp.tier.color);
          await revealSingle(toVM(o), undefined, true);
          if (o.foil) addBadge(t("FOIL!"), "foil");
          if (o.isNew) { addBadge(t("NEW!"), "new"); sfx.ding(); }
          else if (paidOnDecraft(o)) addBadge(duplicateBadge(o, t, flags.decraft), "shard", "shards");
          else await countUp(o.shardsGained, (v) => duplicateBadge(o, t, flags.decraft, v), "shards", "shard");
          await showProgress(newCount);
          setPityNow(pity);
          if (result.seriesCompleted) await celebrate();
          return finish();
        }

        await tierSteps(best, 900 * tempo, 320 * tempo, bestOp.tier.color);
        await atMost(loaded, 1800);
        await openCrate(best, bestOp.tier.color, [...ops].sort((a, b) => a.tier.level - b.tier.level).map((o) => o.tier.color));
        protectedRef.current = false; setCanSkip(false);
        const sorted = ops.map(toVM).sort((a, b) => a.tier.level - b.tier.level || a.tier.index - b.tier.index);
        setPhase("cards"); setMulti(sorted);
        setTitle({ label: t("Opening ×10"), sub: t("Best pull: {label}", { label: bestOp.tier.label }), big: false });
        setHint(t("Tap a card to flip it")); setRevealAll(true);
        await new Promise<void>((resolve) => { flipResolve.current = resolve; });
        await sleep(700);
        setHint(""); setRevealAll(false); setRecapList(sorted);
        setTitle({ label: t("Recap"), sub: t("Best pull: {label}", { label: bestOp.tier.label }), big: false });
        const foilCount = ops.filter((o) => o.foil).length;
        if (foilCount) addBadge(foilCount === 1 ? t("FOIL!") : t("{n} foils!", { n: foilCount }), "foil");
        if (newCount) addBadge(t("{n} new!", { n: newCount }), "new");
        if (shardTotal) await countUp(shardTotal, (v) => t("+{n} ✦ shards", { n: v }), "shards", "shard");
        const toTurn = decraftRecap(ops, t, flags.decraft);
        if (toTurn) addBadge(toTurn, "shard", "shards");
        await showProgress(newCount);
        setPityNow(pity);
        if (result.seriesCompleted) await celebrate();
        finish();
      } catch (e) {
        if (e !== CANCEL) { console.error(e); setError(t("Something went wrong.")); setPhase("error"); }
      }
    }
    const timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Interactions ---------- */
  const flipMini = (i: number) => {
    if (phase !== "cards" || flippedRef.current.has(i) || multi.length === 0) return;
    const next = flippedRef.current.add(i);
    setFlipped(new Set(next));
    const vm = multi[i], r = vm.tier.level, col = vm.tier.color, kv = keepV("reveal", r), s = snd("reveal", r);
    const { x, y } = center(miniRefs.current[i]);
    s.flip();
    miniRefs.current[i]?.animate([{ scale: 1 }, { scale: 1.18, offset: 0.4 }, { scale: 1 }], { duration: 600, easing: "ease-out" });
    if (r >= 1 && kv) fxRef.current?.burst(x, y, col, 8 + r * 15, 3 + r);
    if (r >= 2) { if (kv) fxRef.current?.ring(x, y, col, 8 + r * 2); s.sparkle(); }
    if (r === 3) { s.tier(3); s.boom(2); if (kv) { fxRef.current?.confetti(EPIC_CONFETTI, 60); fxRef.current?.fountain(x, y, [col, "#fff"], 40, 13); vibrate(60); setGlow(col); flash(); shake(6, 350); punch(0.03); } }
    if (r === 4) {
      s.legend(); s.boom(4);
      if (kv) {
        fxRef.current?.confetti(LEGEND_CONFETTI, 200); fxRef.current?.fountain(x, y, LEGEND_CONFETTI, 90, 16); fxRef.current?.embers(LEGEND_CONFETTI, 60);
        legendFx("reveal", x, y, vm.tier.label);
        setRays(true); setGlow(col); vibrate([100, 50, 100, 50, 300]); shake(12, 550); flash(true); punch(0.06, 520); rings(x, y, col, 4, 18);
        for (const d of [400, 900]) setTimeout(() => fxRef.current?.confetti(LEGEND_CONFETTI, 80), d);
      }
    }
    if (vm.foil) { s.sparkle(); if (kv) fxRef.current?.burst(x, y, "#9df6ff", 30, 4); }
    runCustom("reveal", r, x, y, col);
    if (next.size === multi.length) flipResolve.current?.();
  };
  const flipAll = async () => {
    setRevealAll(false);
    for (let i = 0; i < multi.length; i++) {
      if (i === multi.length - 1 && multi[i].tier.level >= 3) await new Promise((r) => setTimeout(r, 450));
      flipMini(i);
      await new Promise((r) => setTimeout(r, 170));
    }
  };
  const tap = () => {
    if (!tapResolve.current) return;
    const best = bestRef.current, c = center(packRef.current);
    snd("tap", best).flip(); if (keepV("tap", best)) vibrate(25);
    runCustom("tap", best, c.x, c.y, LEVEL_COLORS[0]);
    tapResolve.current(); tapResolve.current = null;
  };
  const doSkip = () => { if (protectedRef.current) return; skipRef.current = true; waiters.current.forEach((w) => w()); };

  const tilt = (px: number, py: number) => {
    px = Math.max(0, Math.min(1, px)); py = Math.max(0, Math.min(1, py));
    if (tiltRef.current) tiltRef.current.style.transform = `rotateY(${(px - 0.5) * 24}deg) rotateX(${(0.5 - py) * 24}deg)`;
    cardRef.current?.style.setProperty("--hx", px * 100 + "%");
    cardRef.current?.style.setProperty("--hy", py * 100 + "%");
  };
  const onMove = (e: RPointerEvent) => {
    if (!single?.flipped || !cardRef.current) return;
    const b = cardRef.current.getBoundingClientRect();
    tilt((e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
  };
  useEffect(() => {
    const h = (e: DeviceOrientationEvent) => { if (e.gamma != null && e.beta != null) tilt(0.5 + e.gamma / 60, 0.5 + (e.beta - 45) / 60); };
    window.addEventListener("deviceorientation", h);
    return () => window.removeEventListener("deviceorientation", h);
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // the full-size view handles its own Escape
      if (!zoom && (phase === "done" || phase === "error")) onClose();
    };
    window.addEventListener("keydown", h);
    document.documentElement.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", h); document.documentElement.style.overflow = ""; };
  }, [phase, onClose, zoom]);

  const isMulti = job.kind === "open" && job.quantity === 10;
  /** Full size from the ×10 grid: browse the cards flipped so far. */
  const openMulti = (i: number) => {
    const shown = multi.map((vm, k) => ({ vm, k })).filter(({ k }) => flipped.has(k));
    setZoom({ cards: shown.map(({ vm, k }) => zoomCard(vm, k)), start: shown.findIndex(({ k }) => k === i) });
  };
  const allFlipped = isMulti && multi.length > 0 && flipped.size === multi.length;
  const closable = phase === "done" || phase === "error";

  /* ---------- Decrafting the duplicates just drawn ---------- */
  const shownCards = isMulti ? multi : single ? [single.vm] : [];
  const canDecraft = flags.decraft && !ctx.preview && phase === "done";
  /** Duplicates of this opening still to decraft, by index. */
  // A foil copy is never decrafted (the server takes a regular copy), so a foil is offered only when its shards come on
  // decraft: drawn under shardsOnDecraftOnly, it turned a regular copy into a spare one (see decraftableFromOpening).
  const toDecraft = canDecraft ? shownCards.flatMap((vm, i) => (decraftableFromOpening(vm) && !decrafted.has(i) ? [i] : [])) : [];
  const decraftCards = async (idxs: number[]) => {
    if (decrafting || idxs.length === 0) return;
    setDecrafting(true);
    try {
      const r = await decraftCopies(idxs.map((i) => shownCards[i].photoId));
      setDecrafted((d) => new Set([...d, ...idxs]));
      addBadge(t("Turned into shards · +{n} ✦", { n: r.gained }), "shard", `decraft-${idxs.join(",")}`);
      sfx.ding();
    } catch (e) {
      addBadge((e as Error).message, "", "decraft-error");
    } finally {
      setDecrafting(false);
    }
  };
  const decraftValue = toDecraft.reduce((a, i) => a + shownCards[i].shards, 0);

  return (
    <div className="stage" ref={stageRef} style={{ "--glow": glow } as CSSProperties} onPointerMove={onMove} role="dialog" aria-modal="true">
      <div className={`rays${rays ? " on" : ""}`} />
      {lg && (
        <div key={lg.key} className={`lg lg-${lg.kind}`} style={{ "--x": `${lg.x}px`, "--y": `${lg.y}px` } as CSSProperties} aria-hidden="true">
          <div className="lg-vignette" />
          <div className="lg-flare" />
          <div className="lg-pillar" />
          <i className="lg-shock" /><i className="lg-shock s2" /><i className="lg-shock s3" />
          {lg.kind === "reveal" && <div className="lg-banner"><span>{lg.label}</span></div>}
        </div>
      )}
      <canvas ref={canvasRef} className="fx" />
      <div key={flashKey} className={`flash${flashKey ? " go" : ""}${flashWhite ? " white" : ""}`} />
      {beam > 0 && <div key={`b${beam}`} className="beam" />}
      <div className={`blackout${blackout ? " on" : ""}`} />
      <div className="stage-top">
        {canSkip && <button className="btn btn-ghost btn-sm" onClick={doSkip}>{t("Skip ⏭")}</button>}
        {closable && <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label={t("Close")}>✕</button>}
      </div>

      {tearPos && (
        <div className="tear" style={{ left: tearPos.x, top: tearPos.y }}>
          <div ref={topRef} className="half top"><Pack title={ctx.seriesTitle} still /></div>
          <div ref={botRef} className="half bot"><Pack title={ctx.seriesTitle} still /></div>
          <div className="seam" />
        </div>
      )}
      <div className="stage-inner" ref={innerRef}>
        {!packGone && job.kind === "open" && phase !== "error" && (
          <div ref={packRef} className={`stage-pack${charged ? " charged" : ""}${ready ? " ready" : ""}`}
            onClick={ready ? tap : undefined} role={ready ? "button" : undefined} tabIndex={ready ? 0 : undefined}
            onKeyDown={ready ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tap(); } } : undefined}
            aria-label={ready ? t("Tap to open the pack") : undefined}>
            {isMulti ? <Crate title={ctx.seriesTitle} open={crateOpen} unlocking={crateUnlock} colors={crateColors} /> : <Pack title={ctx.seriesTitle} cracks={charged} still />}
            {phase === "wait" && <div className="hint wait">{t("Opening…")}</div>}
            {ready && <div className="hint tap">{t("Tap the pack to open it")}</div>}
          </div>
        )}
        {phase === "error" && (
          <div className="info">
            <div className="rlabel">{t("Oops")}</div>
            <div className="ptitle">{error}</div>
            <button className="btn btn-ghost" onClick={onClose}>{t("Close")}</button>
          </div>
        )}

        {single && (
          <div ref={cardRef} className={`card3d${single.flipped ? " flipped" : ""}${single.holo ? " holo-on" : ""}${single.vm.foil && single.flipped ? " foil" : ""}${single.vm.tier.level >= 3 ? " aura-on" : ""}${single.vm.tier.level === 4 ? " legend" : ""}`} style={{ "--rc": single.vm.tier.color } as CSSProperties}>
            <div className="aura" />
            {single.vm.tier.level === 4 && <div className="lg-sun" />}
            <div className="tilt" ref={tiltRef} onClick={single.flipped && !single.blur ? () => setZoom({ cards: [zoomCard(single.vm, 0)], start: 0 }) : undefined}
              role={single.flipped && !single.blur ? "button" : undefined} aria-label={single.flipped && !single.blur ? t("View full size") : undefined}>
              <CardFaces vm={single.vm} blur={single.blur} />
            </div>
          </div>
        )}

        {isMulti && multi.length > 0 && (
          <div className="multi">
            {multi.map((vm, i) => (
              <div key={i} ref={(el) => { miniRefs.current[i] = el; }} style={{ "--rc": vm.tier.color, animationDelay: `${i * 60}ms` } as CSSProperties}
                className={`mcard r${vm.tier.level}${flipped.has(i) ? " flipped" : ""}${vm.foil && flipped.has(i) ? " foil" : ""}`} onClick={() => (flipped.has(i) ? openMulti(i) : flipMini(i))}>
                {flipped.has(i) && (vm.isNew ? <span className="tag">{t("NEW")}</span> : <span className="tag shard">{duplicateTag(vm, t)}</span>)}
                {flipped.has(i) && vm.foil && <span className="tag foil-tag">{t("Foil")}</span>}
                <CardFaces vm={vm} mini />
              </div>
            ))}
          </div>
        )}

        {(title || hint || revealAll) && (
          <div className="info">
            {title && <div key={title.label} className={`rlabel${title.big ? " big" : ""}`}>{title.label}</div>}
            {title && <div className="ptitle">{title.sub}</div>}
            {badges.length > 0 && <div className="badges">{badges.map((b) => <span key={b.key} className={`badge ${b.cls}`}>{b.text}</span>)}</div>}
            {recapList.length > 0 && allFlipped && (
              <div className="recap">
                {[...new Map(recapList.map((c) => [c.tier.key, c.tier])).values()].sort((a, b) => b.index - a.index).map((t) => {
                  const n = recapList.filter((c) => c.tier.key === t.key).length;
                  return <span key={t.key} className="rate dark" style={{ "--c": t.color } as CSSProperties}><i className="dot" />{n}× {t.label}</span>;
                })}
              </div>
            )}
            {prog && (
              <div className="sprog">
                <div className="sprog-top"><span>{t("{title} series", { title: ctx.seriesTitle })}</span><b>{prog.owned}/{ctx.total}</b></div>
                <div className="bar"><i style={{ width: `${(prog.shown / ctx.total) * 100}%` }} /></div>
              </div>
            )}
            {pityNow && (pityNow.leg !== null || pityNow.rare !== null) && (
              <div className="hint">
                {pityNow.leg !== null && <>{t("{label} guaranteed in", { label: ctx.topLabel ?? t("Top rarity") })} <b>{pityNow.leg}</b></>}
                {pityNow.leg !== null && pityNow.rare !== null && " · "}
                {pityNow.rare !== null && <>{t("{label} or better guaranteed in", { label: ctx.guaranteeLabel ?? t("Rare+") })} <b>{pityNow.rare}</b></>}
              </div>
            )}
            {hint && <div className="hint">{hint}</div>}
            {revealAll && <button className="btn btn-ghost" onClick={flipAll}>{t("Reveal all")}</button>}
            {phase === "done" && (
              <div className="actions">
                {job.kind === "open" && !job.free && !ctx.preview && <button className="btn btn-primary" disabled={!ctx.canBuy(1)} onClick={() => onAgain(1)}>{ctx.labels.one}</button>}
                {job.kind === "open" && !job.free && !ctx.preview && <button className="btn btn-ghost" disabled={!ctx.canBuy(10)} onClick={() => onAgain(10)}>{ctx.labels.ten}</button>}
                {toDecraft.length > 0 && (
                  <button className="btn btn-outline" disabled={decrafting} onClick={() => void decraftCards(toDecraft)}>
                    {toDecraft.length === 1
                      ? t("Turn the duplicate into shards (+{n} ✦)", { n: decraftValue })
                      : t("Turn the {count} duplicates into shards (+{n} ✦)", { count: toDecraft.length, n: decraftValue })}
                  </button>
                )}
                <button className="btn btn-ghost" onClick={onClose}>{t("Close")}</button>
              </div>
            )}
          </div>
        )}
      </div>
      {zoom && <CardZoom cards={zoom.cards} start={zoom.start} onClose={() => setZoom(null)}
        actions={(c) => {
          const i = Number(c.key);
          if (!toDecraft.includes(i)) return decrafted.has(i) ? <span className="badge shard">{t("Turned into shards")}</span> : null;
          return <button className="btn btn-ghost btn-sm" disabled={decrafting} onClick={() => void decraftCards([i])}>{t("Turn into shards (+{n} ✦)", { n: shownCards[i].shards })}</button>;
        }} />}
    </div>
  );
}

function CardFaces({ vm, blur, mini }: { vm: CardVM; blur?: boolean; mini?: boolean }) {
  return (
    <div className="card-inner">
      <div className="face back"><Emblem /></div>
      <div className="face front">
        <Media src={vm.imageUrl} kind={vm.kind} alt={vm.title} className={blur ? "blur" : ""} />
        <div className="holo" />
        {vm.foil && !blur && <i className="foil-sheen" aria-hidden="true" />}
        <div className="meta"><span>#{vm.number}</span><span>{mini ? "" : vm.tier.label}</span></div>
      </div>
    </div>
  );
}
