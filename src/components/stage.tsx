"use client";

import type { MediaKind } from "@/lib/media";
import { useT } from "@/i18n/provider";
import { Media } from "./media";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { createParticles, sfx, vibrate, type Particles } from "./fx";
import { Crate, Emblem, Pack } from "./pack";
import { ReportDialog } from "./report";
import {
  LEVEL_COLORS, PITY_DISABLED, type OpenResult, type Opening, type PityCfg, type ShowCard, type TierFx,
} from "./types";

export type Job =
  /** `free`: opened with shards (crafted), so there is no "buy again" at the end. */
  | { kind: "open"; id: string; quantity: 1 | 10; promise: Promise<OpenResult>; free?: boolean }
  | { kind: "show"; id: string; card: ShowCard };

export type StageCtx = {
  seriesTitle: string; total: number; ownedBefore: number; pityCfg: PityCfg;
  canBuy: (q: 1 | 10) => boolean; labels: { one: string; ten: string };
  /** Names of the rarities targeted by pity (specific to the collection). */
  topLabel?: string; guaranteeLabel?: string;
};

type CardVM = { tier: TierFx; number: number; title: string; imageUrl: string; kind: MediaKind; isNew: boolean; shards: number };
type Badge = { key: string; text: string; cls: string };

const toVM = (o: Opening): CardVM => ({
  tier: o.tier, number: o.photo.number, title: o.photo.title, imageUrl: o.photo.imageUrl, kind: o.photo.kind, isNew: o.isNew, shards: o.shardsGained,
});
const LEGEND_CONFETTI = ["#f5b301", "#ffd966", "#fff3c4", "#ff9f1c"];
const EPIC_CONFETTI = ["#a855f7", "#d8b4fe", "#ffffff"];
const CANCEL = Symbol("cancel");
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
  const [reporting, setReporting] = useState(false);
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

  const tierSteps = useCallback(async (maxR: number, ms: number, stepMs: number, finalColor: string) => {
    await sleep(200);
    const total = ms + stepMs * (maxR + 1);
    sfx.rumble(ms / 1000); sfx.charge(total / 1000, maxR); vibrate(30);
    setCharge(0.15);
    packRef.current?.animate(
      Array.from({ length: 24 }, (_, i) => {
        const a = (i / 24) ** 1.5 * (8 + maxR * 2), r = () => (Math.random() * 2 - 1) * a;
        return { transform: `translate(${r()}px,${r()}px) rotate(${r() / 2}deg) scale(${1 + (i / 24) * 0.08})` };
      }).concat([{ transform: "scale(1.08)" }]),
      { duration: ms, fill: "forwards" },
    );
    // energy is sucked into the pack during the rumble
    const { x, y } = center(packRef.current);
    const pulls = 5;
    for (let i = 0; i < pulls; i++) {
      if (skipRef.current) break;
      fxRef.current?.implode(x, y, LEVEL_COLORS[Math.min(maxR, Math.round((i / pulls) * maxR))], 10 + i * 5 + maxR * 3, 260 + i * 25, 34);
      setCharge(0.15 + (i / pulls) * 0.25);
      await sleep(ms / pulls);
    }
    setCharged(true);
    for (let t = 0; t <= maxR; t++) {
      if (skipRef.current) break;
      const col = t === maxR ? finalColor : LEVEL_COLORS[t];
      setGlow(col); setCharge(0.4 + ((t + 1) / (maxR + 1)) * 0.6); sfx.tier(t); vibrate(20 + t * 20); shake(2 + t * 2.5, 260);
      packRef.current?.firstElementChild?.animate([{ scale: 1 }, { scale: 1.12 + t * 0.02, offset: 0.3 }, { scale: 1 }], { duration: stepMs, easing: "ease-out" });
      const c = center(packRef.current);
      fxRef.current?.burst(c.x, c.y, col, 12 + t * 10, 2.5 + t);
      fxRef.current?.ring(c.x, c.y, col, 8 + t * 2);
      if (t >= 2) fxRef.current?.implode(c.x, c.y, col, 30 + t * 10, 340, 24);
      await sleep(t === maxR ? stepMs + 120 : stepMs);
    }
    setGlow(finalColor);
    if (maxR >= 3) { // rare+ reveals go dark for a beat: tension before the burst
      const legend = maxR === 4;
      if (legend) { protectedRef.current = true; skipRef.current = false; setCanSkip(false); }
      setBlackout(true); vibrate(20);
      if (legend) { sfx.thump(); await sleep(430); sfx.thump(); vibrate([40, 80, 80]); await sleep(430); sfx.thump(); await sleep(260); }
      else { sfx.thump(); await sleep(520); }
      setBlackout(false);
    }
  }, [shake, sleep, setCharge]);

  /**
   * Single opening: the pack is torn in two along a jagged seam, light floods out and the card is "developed" out of it
   * (see `revealSingle(.., emerge)`). The halves live in a fixed layer so the card can take the pack's place at once.
   */
  const tear = useCallback(async (r: number, c: string) => {
    const { x, y } = center(packRef.current);
    setTearPos({ x, y }); setPackGone(true); setCharged(false); setCharge(1); flash(r >= 3);
    sfx.pop(r); sfx.boom(r); vibrate(r >= 3 ? [80, 40, 160] : 50); shake(5 + r * 3, 450); punch(0.03 + r * 0.02);
    const opts = { duration: 950, easing: "cubic-bezier(.3,.1,.2,1)", fill: "forwards" as const };
    await new Promise((res) => requestAnimationFrame(res));
    topRef.current?.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-46vh) rotate(-16deg) scale(1.15)", opacity: 0 }], opts);
    botRef.current?.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(46vh) rotate(11deg) scale(1.1)", opacity: 0 }], opts);
    fxRef.current?.burst(x, y, c, 70 + r * 50, 6 + r * 2.4);
    fxRef.current?.burst(x, y, "#ffffff", 30 + r * 10, 5);
    rings(x, y, c, 1 + Math.ceil(r / 2), 15 + r * 2);
    setBeam((k) => k + 1);
    fxRef.current?.fountain(x, y, [c, "#ffffff"], 40 + r * 22, 12 + r * 1.5);
    if (r >= 3) { setRays(true); fxRef.current?.embers([c, "#ffffff"], 40 + r * 15); }
    if (r === 4) {
      legendFx("open", x, y); shake(16, 700); punch(0.09, 700);
      for (const d of [120, 420]) setTimeout(() => rings(x, y, "#ffd966", 5, 20), d);
      sfx.legend(); sfx.boom(4); vibrate([100, 50, 100, 50, 300]); fxRef.current?.confetti(LEGEND_CONFETTI, 220);
      for (const d of [350, 800, 1300]) setTimeout(() => { fxRef.current?.confetti(LEGEND_CONFETTI, 90); fxRef.current?.fountain(x, y, LEGEND_CONFETTI, 60, 15); sfx.sparkle(); }, d);
    } else if (r === 3) fxRef.current?.confetti(EPIC_CONFETTI, 90);
    setTimeout(() => setTearPos(null), 1000);
    setCharge(r >= 3 ? 0.8 : 0.4);
    await sleep(260); // the card starts to develop while the halves are still flying apart
  }, [flash, shake, sleep, punch, rings, setCharge, legendFx]);

  /** ×10: the lock glows and pops, the lid flips open, light pours out and the cards fly up out of the case. */
  const openCrate = useCallback(async (r: number, c: string, colors: string[]) => {
    const { x, y } = center(packRef.current);
    setCharged(false); setCharge(0.8); setCrateColors(colors);
    setCrateUnlock(true); sfx.unlock(); vibrate(20);
    await sleep(380);
    setCrateOpen(true); setBeam((k) => k + 1); flash(r >= 3);
    sfx.crateOpen(r); vibrate(r >= 3 ? [60, 40, 120] : 40); shake(3 + r * 2, 380); punch(0.02 + r * 0.012);
    packRef.current?.animate([{ transform: "translateY(0) scale(1)" }, { transform: "translateY(5px) scale(1.03,.96)", offset: 0.12 }, { transform: "translateY(-4px) scale(.99,1.01)", offset: 0.4 }, { transform: "none" }], { duration: 700, easing: "ease-out" });
    const top = y - 60;
    fxRef.current?.burst(x, top, c, 40 + r * 25, 4 + r * 1.5);
    fxRef.current?.burst(x, top, "#ffffff", 18 + r * 8, 3.5);
    rings(x, top, c, 1 + Math.ceil(r / 2), 11 + r * 2);
    for (const d of [300, 520, 740]) setTimeout(() => fxRef.current?.fountain(x, top, [c, "#ffffff"], 18 + r * 8, 11 + r), d);
    if (r >= 3) { setRays(true); fxRef.current?.embers([c, "#ffffff"], 30 + r * 10); }
    if (r === 4) {
      legendFx("open", x, top); shake(14, 650); punch(0.07, 650); sfx.boom(4);
      for (const d of [120, 420]) setTimeout(() => rings(x, top, "#ffd966", 5, 20), d);
      setTimeout(() => sfx.legend(), 500); fxRef.current?.confetti(LEGEND_CONFETTI, 160);
    }
    else if (r === 3) fxRef.current?.confetti(EPIC_CONFETTI, 70);
    await sleep(1500);
    setPackGone(true);
  }, [flash, shake, sleep, punch, rings, setCharge, legendFx]);

  const celebrate = useCallback(async () => {
    await sleep(700);
    const cols = ["#00aff0", "#8fe6ff", "#f5b301", "#a855f7", "#22c55e"];
    sfx.complete(); fxRef.current?.confetti(cols, 220); flash(true); punch(0.04);
    for (const d of [300, 700, 1100]) setTimeout(() => { fxRef.current?.confetti(cols, 120); sfx.sparkle(); }, d);
    rings(innerWidth / 2, innerHeight / 2, "#f5b301", 3, 16);
    vibrate([60, 40, 60, 40, 200]); shake(8, 400);
    addBadge(t("SERIES COMPLETE · BONUS UNLOCKED"), "complete");
  }, [t, addBadge, shake, sleep, flash, punch, rings]);

  const finish = useCallback(() => {
    protectedRef.current = false; skipRef.current = false; setCanSkip(false); setPhase("done");
  }, []);

  /* ---------- Revealing a single card ---------- */
  const revealSingle = useCallback(async (vm: CardVM, label?: string, emerge = false) => {
    const r = vm.tier.level;
    setGlow(vm.tier.color);
    setPhase("cards");
    setSingle({ vm, flipped: false, blur: true, holo: false });
    // the card spirals in from the burst, overshoots, then settles
    if (emerge) {
      // overexposed to pure light, then "develops" while rising out of the pack
      cardRef.current?.animate([
        { opacity: 0, filter: "brightness(7) saturate(0)", transform: "translateY(46px) scale(.8)" },
        { opacity: 1, filter: "brightness(2.4) saturate(.5)", transform: "translateY(-10px) scale(1.05)", offset: 0.5 },
        { opacity: 1, filter: "none", transform: "none" },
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
      const wait = r === 4 ? 1100 : r === 3 ? 750 : 380;
      sfx.rumble(wait / 1000); vibrate(25);
      cardRef.current?.animate(
        Array.from({ length: 16 }, (_, i) => { const a = (i / 16) * (3 + r * 1.5), q = () => (Math.random() * 2 - 1) * a; return { transform: `translate(${q()}px,${q()}px) rotate(${q() / 3}deg) scale(${1 + (i / 16) * 0.05})` }; }),
        { duration: wait },
      );
      const c = center(cardRef.current);
      fxRef.current?.implode(c.x, c.y, vm.tier.color, 20 + r * 12, 220, Math.round(wait / 16));
      await sleep(wait);
    }
    sfx.flip(); setSingle((s) => s && { ...s, flipped: true });
    cardRef.current?.animate([{ scale: 1 }, { scale: 1.16, offset: 0.4 }, { scale: 1 }], { duration: 800, easing: "ease-out" });
    await sleep(450);
    setSingle((s) => s && { ...s, blur: false, holo: r >= 2 });
    const { x, y } = center(cardRef.current);
    fxRef.current?.burst(x, y, vm.tier.color, 20 + r * 15, 3 + r);
    fxRef.current?.ring(x, y, vm.tier.color, 10 + r * 2.5);
    sfx.sparkle(); punch(0.015 + r * 0.012, 360);
    if (r >= 1) shake(r * 2.5, 300);
    if (r >= 3) {
      flash(); sfx.tier(r); vibrate([40, 30, 80]);
      fxRef.current?.fountain(x, y + 40, [vm.tier.color, "#ffffff"], 50 + r * 15, 14);
      rings(x, y, vm.tier.color, 3, 17);
    }
    if (r === 4) {
      legendFx("reveal", x, y, label ?? vm.tier.label);
      sfx.legend(); sfx.boom(4); vibrate([100, 50, 100, 50, 300]); shake(14, 650); punch(0.08, 600); flash(true);
      fxRef.current?.confetti(LEGEND_CONFETTI, 200); fxRef.current?.embers(LEGEND_CONFETTI, 70);
      for (const d of [150, 450, 800]) setTimeout(() => rings(x, y, "#ffd966", 4, 19), d);
      for (const d of [450, 950, 1500, 2100]) setTimeout(() => { fxRef.current?.fountain(x, y + 40, LEGEND_CONFETTI, 55, 15); fxRef.current?.confetti(LEGEND_CONFETTI, 60); }, d);
    }
    setTitle({ label: label ?? vm.tier.label, sub: `#${vm.number} · ${vm.title}`, big: r >= 3 });
  }, [sleep, punch, shake, flash, rings, legendFx]);

  /* ---------- Scenarios ---------- */
  useEffect(() => {
    async function run() {
      try {
        if (job.kind === "show") {
          const c = job.card, vm: CardVM = { tier: c.tier, number: c.photo.number, title: c.photo.title, imageUrl: c.photo.imageUrl, kind: c.photo.kind, isNew: false, shards: 0 };
          await atMost(preload([vm]), 1800);
          setPackGone(true); setCanSkip(false);
          const r = vm.tier.level;
          if (r >= 3) setRays(true);
          sfx.tier(r);
          if (c.badge === "Crafted") {
            await revealSingle(vm);
            addBadge(t("Crafted with ✦"), "shard"); sfx.ding();
            await showProgress(1);
            if (c.completed) await celebrate();
          } else {
            setPhase("cards"); setGlow(vm.tier.color);
            setSingle({ vm, flipped: true, blur: false, holo: r >= 2 });
            setTitle({ label: vm.tier.label, sub: `#${vm.number} · ${vm.title}`, big: false });
            addBadge(c.badge);
          }
          return finish();
        }

        let result: OpenResult;
        try { result = await job.promise; } catch (e) { setError((e as Error).message); setPhase("error"); return; }
        const ops = result.openings;
        // The media download while the pack charges up (several seconds): waiting for them here kept the player on "Opening…".
        const loaded = preload(ops.map((o) => o.photo));
        setPhase("pack"); setCanSkip(true);
        const bestOp = ops.reduce((a, o) => (o.tier.level > a.tier.level || (o.tier.level === a.tier.level && o.tier.index > a.tier.index) ? o : a), ops[0]);
        const best = bestOp.tier.level;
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
          await tierSteps(best, 1100, 430, bestOp.tier.color);
          await atMost(loaded, 1800);
          await tear(best, bestOp.tier.color);
          await revealSingle(toVM(o), undefined, true);
          if (o.isNew) { addBadge(t("NEW!"), "new"); sfx.ding(); }
          else await countUp(o.shardsGained, (v) => t("Duplicate · +{n} ✦", { n: v }), "shards", "shard");
          await showProgress(newCount);
          setPityNow(pity);
          if (result.seriesCompleted) await celebrate();
          return finish();
        }

        await tierSteps(best, 900, 320, bestOp.tier.color);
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
        if (newCount) addBadge(t("{n} new!", { n: newCount }), "new");
        if (shardTotal) await countUp(shardTotal, (v) => t("+{n} ✦ shards", { n: v }), "shards", "shard");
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
    const vm = multi[i], r = vm.tier.level, col = vm.tier.color;
    const { x, y } = center(miniRefs.current[i]);
    sfx.flip();
    miniRefs.current[i]?.animate([{ scale: 1 }, { scale: 1.18, offset: 0.4 }, { scale: 1 }], { duration: 600, easing: "ease-out" });
    if (r >= 1) fxRef.current?.burst(x, y, col, 8 + r * 15, 3 + r);
    if (r >= 2) { fxRef.current?.ring(x, y, col, 8 + r * 2); sfx.sparkle(); }
    if (r === 3) { sfx.tier(3); sfx.boom(2); fxRef.current?.confetti(EPIC_CONFETTI, 60); fxRef.current?.fountain(x, y, [col, "#fff"], 40, 13); vibrate(60); setGlow(col); flash(); shake(6, 350); punch(0.03); }
    if (r === 4) {
      sfx.legend(); sfx.boom(4); fxRef.current?.confetti(LEGEND_CONFETTI, 200); fxRef.current?.fountain(x, y, LEGEND_CONFETTI, 90, 16); fxRef.current?.embers(LEGEND_CONFETTI, 60);
      legendFx("reveal", x, y, vm.tier.label);
      setRays(true); setGlow(col); vibrate([100, 50, 100, 50, 300]); shake(12, 550); flash(true); punch(0.06, 520); rings(x, y, col, 4, 18);
      for (const d of [400, 900]) setTimeout(() => fxRef.current?.confetti(LEGEND_CONFETTI, 80), d);
    }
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
  const tap = () => { if (!tapResolve.current) return; sfx.flip(); vibrate(25); tapResolve.current(); tapResolve.current = null; };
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
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && (phase === "done" || phase === "error")) onClose(); };
    window.addEventListener("keydown", h);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", h); document.body.style.overflow = ""; };
  }, [phase, onClose]);

  const isMulti = job.kind === "open" && job.quantity === 10;
  const allFlipped = isMulti && multi.length > 0 && flipped.size === multi.length;
  const closable = phase === "done" || phase === "error";

  return (
    <div className="stage" ref={stageRef} style={{ "--glow": glow } as CSSProperties} onPointerMove={onMove} role="dialog" aria-modal="true">
      <div className={`rays${rays ? " on" : ""}`} />
      {lg && (
        <div key={lg.key} className={`lg lg-${lg.kind}`} style={{ left: lg.x, top: lg.y } as CSSProperties} aria-hidden="true">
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
          <div ref={cardRef} className={`card3d${single.flipped ? " flipped" : ""}${single.holo ? " holo-on" : ""}${single.vm.tier.level >= 3 ? " aura-on" : ""}${single.vm.tier.level === 4 ? " legend" : ""}`} style={{ "--rc": single.vm.tier.color } as CSSProperties}>
            <div className="aura" />
            {single.vm.tier.level === 4 && <div className="lg-sun" />}
            <div className="tilt" ref={tiltRef}>
              <CardFaces vm={single.vm} blur={single.blur} />
            </div>
          </div>
        )}

        {isMulti && multi.length > 0 && (
          <div className="multi">
            {multi.map((vm, i) => (
              <div key={i} ref={(el) => { miniRefs.current[i] = el; }} style={{ "--rc": vm.tier.color, animationDelay: `${i * 60}ms` } as CSSProperties}
                className={`mcard r${vm.tier.level}${flipped.has(i) ? " flipped" : ""}`} onClick={() => flipMini(i)}>
                {flipped.has(i) && (vm.isNew ? <span className="tag">{t("NEW")}</span> : <span className="tag shard">+{vm.shards}✦</span>)}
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
                {job.kind === "open" && !job.free && <button className="btn btn-primary" disabled={!ctx.canBuy(1)} onClick={() => onAgain(1)}>{ctx.labels.one}</button>}
                {job.kind === "open" && !job.free && <button className="btn btn-ghost" disabled={!ctx.canBuy(10)} onClick={() => onAgain(10)}>{ctx.labels.ten}</button>}
                {job.kind === "show" && <button className="btn btn-ghost" onClick={() => setReporting(true)}>{t("⚑ Report")}</button>}
                <button className="btn btn-ghost" onClick={onClose}>{t("Close")}</button>
              </div>
            )}
          </div>
        )}
      </div>
      {reporting && job.kind === "show" && <ReportDialog photoId={job.card.photo.id} onClose={() => setReporting(false)} />}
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
        <div className="meta"><span>#{vm.number}</span><span>{mini ? "" : vm.tier.label}</span></div>
      </div>
    </div>
  );
}
