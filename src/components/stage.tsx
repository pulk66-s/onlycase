"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { createParticles, sfx, vibrate, type Particles } from "./fx";
import { Emblem, Pack } from "./pack";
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

type CardVM = { tier: TierFx; number: number; title: string; imageUrl: string; isNew: boolean; shards: number };
type Badge = { key: string; text: string; cls: string };

const toVM = (o: Opening): CardVM => ({
  tier: o.tier, number: o.photo.number, title: o.photo.title, imageUrl: o.photo.imageUrl, isNew: o.isNew, shards: o.shardsGained,
});
const LEGEND_CONFETTI = ["#f5b301", "#ffd966", "#fff3c4", "#ff9f1c"];
const EPIC_CONFETTI = ["#a855f7", "#d8b4fe", "#ffffff"];
const CANCEL = Symbol("cancel");

function preload(urls: string[]) {
  return Promise.race([
    Promise.all(urls.map((u) => new Promise<void>((res) => { const i = new Image(); i.onload = i.onerror = () => res(); i.src = u; }))),
    new Promise((res) => setTimeout(res, 1800)),
  ]);
}

export function Stage({ job, ctx, onClose, onAgain }: {
  job: Job; ctx: StageCtx; onClose: () => void; onAgain: (q: 1 | 10) => void;
}) {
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
  const flippedRef = useRef(new Set<number>());

  const [phase, setPhase] = useState<"wait" | "pack" | "cards" | "done" | "error">("wait");
  const [error, setError] = useState("");
  const [packGone, setPackGone] = useState(false);
  const [charged, setCharged] = useState(false);
  const [glow, setGlow] = useState("#ffffff");
  const [rays, setRays] = useState(false);
  const [blackout, setBlackout] = useState(false);
  const [flashKey, setFlashKey] = useState(0);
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
    const kf: Keyframe[] = [];
    for (let i = 0; i < 8; i++) kf.push({ transform: `translate(${(Math.random() * 2 - 1) * a}px,${(Math.random() * 2 - 1) * a}px)` });
    kf.push({ transform: "none" });
    innerRef.current?.animate(kf, { duration: ms });
  }, []);
  const flash = useCallback(() => setFlashKey((k) => k + 1), []);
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
    sfx.rumble(ms / 1000); vibrate(30);
    packRef.current?.animate(
      Array.from({ length: 20 }, (_, i) => {
        const a = (i / 20) ** 1.5 * 8, r = () => (Math.random() * 2 - 1) * a;
        return { transform: `translate(${r()}px,${r()}px) rotate(${r() / 2}deg) scale(${1 + (i / 20) * 0.06})` };
      }).concat([{ transform: "scale(1.06)" }]),
      { duration: ms, fill: "forwards" },
    );
    await sleep(ms);
    setCharged(true);
    for (let t = 0; t <= maxR; t++) {
      if (skipRef.current) break;
      setGlow(t === maxR ? finalColor : LEVEL_COLORS[t]); sfx.tier(t); vibrate(20 + t * 20); shake(2 + t * 2.5, 260);
      const { x, y } = center(packRef.current);
      fxRef.current?.burst(x, y, t === maxR ? finalColor : LEVEL_COLORS[t], 12 + t * 10, 2.5 + t);
      await sleep(t === maxR ? stepMs + 120 : stepMs);
    }
    setGlow(finalColor);
    if (maxR === 4) { // the legendary reveal always plays in full
      protectedRef.current = true; skipRef.current = false; setCanSkip(false);
      setBlackout(true); vibrate(20);
      await sleep(800);
      setBlackout(false);
    }
  }, [shake, sleep]);

  const explode = useCallback(async (r: number, light: boolean, c: string) => {
    const { x, y } = center(packRef.current);
    flash(); setCharged(false);
    packRef.current?.animate([{ transform: "scale(1.06)", opacity: 1 }, { transform: "scale(1.6)", opacity: 0 }], { duration: 300, easing: "ease-out", fill: "forwards" });
    sfx.pop(r); vibrate(r >= 3 ? [80, 40, 160] : 50); shake(6 + r * 4, 450);
    fxRef.current?.burst(x, y, c, 50 + r * 45, 6 + r * 2.2);
    fxRef.current?.burst(x, y, "#ffffff", 20 + r * 10, 4);
    if (!light) {
      if (r >= 3) setRays(true);
      if (r === 4) { sfx.legend(); fxRef.current?.confetti(LEGEND_CONFETTI, 180); vibrate([100, 50, 100, 50, 300]); }
      else if (r === 3) fxRef.current?.confetti(EPIC_CONFETTI, 70);
    }
    await sleep(300);
    setPackGone(true);
  }, [flash, shake, sleep]);

  const celebrate = useCallback(async () => {
    await sleep(700);
    sfx.complete(); fxRef.current?.confetti(["#00aff0", "#8fe6ff", "#f5b301", "#a855f7", "#22c55e"], 220);
    vibrate([60, 40, 60, 40, 200]); shake(8, 400);
    addBadge("SERIES COMPLETE · BONUS UNLOCKED", "complete");
  }, [addBadge, shake, sleep]);

  const finish = useCallback(() => {
    protectedRef.current = false; skipRef.current = false; setCanSkip(false); setPhase("done");
  }, []);

  /* ---------- Revealing a single card ---------- */
  const revealSingle = useCallback(async (vm: CardVM, label?: string) => {
    const r = vm.tier.level;
    setGlow(vm.tier.color);
    setPhase("cards");
    setSingle({ vm, flipped: false, blur: true, holo: false });
    cardRef.current?.animate([{ transform: "scale(.3)", opacity: 0 }, { transform: "scale(1.06)", opacity: 1 }, { transform: "scale(1)" }], { duration: 450, easing: "cubic-bezier(.2,.9,.3,1.3)" });
    await sleep(380);
    sfx.flip(); setSingle((s) => s && { ...s, flipped: true });
    await sleep(450);
    setSingle((s) => s && { ...s, blur: false, holo: r >= 2 });
    const { x, y } = center(cardRef.current);
    fxRef.current?.burst(x, y, vm.tier.color, 20 + r * 15, 3 + r);
    setTitle({ label: label ?? vm.tier.label, sub: `#${vm.number} · ${vm.title}`, big: r >= 3 });
  }, [sleep]);

  /* ---------- Scenarios ---------- */
  useEffect(() => {
    async function run() {
      try {
        if (job.kind === "show") {
          const c = job.card, vm: CardVM = { tier: c.tier, number: c.photo.number, title: c.photo.title, imageUrl: c.photo.imageUrl, isNew: false, shards: 0 };
          await preload([vm.imageUrl]);
          setPackGone(true); setCanSkip(false);
          const r = vm.tier.level;
          if (r >= 3) setRays(true);
          sfx.tier(r);
          if (c.badge === "Crafted") {
            await revealSingle(vm);
            addBadge("Crafted with ✦", "shard"); sfx.ding();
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
        await preload(ops.map((o) => o.photo.imageUrl));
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
          await tierSteps(best, 1100, 430, bestOp.tier.color);
          await explode(best, false, bestOp.tier.color);
          if (best === 4) await sleep(300);
          await revealSingle(toVM(o));
          if (o.isNew) { addBadge("NEW!", "new"); sfx.ding(); }
          else await countUp(o.shardsGained, (v) => `Duplicate · +${v} ✦`, "shards", "shard");
          await showProgress(newCount);
          setPityNow(pity);
          if (result.seriesCompleted) await celebrate();
          return finish();
        }

        await tierSteps(best, 900, 320, bestOp.tier.color);
        await explode(best, true, bestOp.tier.color);
        protectedRef.current = false; setCanSkip(false);
        const sorted = ops.map(toVM).sort((a, b) => a.tier.level - b.tier.level || a.tier.index - b.tier.index);
        setPhase("cards"); setMulti(sorted);
        setTitle({ label: "Opening ×10", sub: `Best pull: ${bestOp.tier.label}`, big: false });
        setHint("Tap a card to flip it"); setRevealAll(true);
        await new Promise<void>((resolve) => { flipResolve.current = resolve; });
        await sleep(700);
        setHint(""); setRevealAll(false); setRecapList(sorted);
        setTitle({ label: "Recap", sub: `Best pull: ${bestOp.tier.label}`, big: false });
        if (newCount) addBadge(`${newCount} new!`, "new");
        if (shardTotal) await countUp(shardTotal, (v) => `+${v} ✦ shards`, "shards", "shard");
        await showProgress(newCount);
        setPityNow(pity);
        if (result.seriesCompleted) await celebrate();
        finish();
      } catch (e) {
        if (e !== CANCEL) { console.error(e); setError("Something went wrong."); setPhase("error"); }
      }
    }
    const t = setTimeout(run, 0);
    return () => clearTimeout(t);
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
    if (r >= 2) fxRef.current?.burst(x, y, col, 15 + r * 15, 3 + r);
    if (r === 3) { sfx.tier(3); fxRef.current?.confetti(EPIC_CONFETTI, 40); vibrate(60); setGlow(col); }
    if (r === 4) { sfx.legend(); fxRef.current?.confetti(LEGEND_CONFETTI, 170); setRays(true); setGlow(col); vibrate([100, 50, 100, 50, 300]); shake(10, 500); }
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
      <canvas ref={canvasRef} className="fx" />
      <div key={flashKey} className={`flash${flashKey ? " go" : ""}`} />
      <div className={`blackout${blackout ? " on" : ""}`} />
      <div className="stage-top">
        {canSkip && <button className="btn btn-ghost btn-sm" onClick={doSkip}>Skip ⏭</button>}
        {closable && <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">✕</button>}
      </div>

      <div className="stage-inner" ref={innerRef}>
        {!packGone && job.kind === "open" && phase !== "error" && (
          <div ref={packRef} className={`stage-pack${charged ? " charged" : ""}`}>
            <Pack title={ctx.seriesTitle} cracks={charged} still />
            {phase === "wait" && <div className="hint wait">Opening…</div>}
          </div>
        )}
        {phase === "error" && (
          <div className="info">
            <div className="rlabel">Oops</div>
            <div className="ptitle">{error}</div>
            <button className="btn btn-ghost" onClick={onClose}>Close</button>
          </div>
        )}

        {single && (
          <div ref={cardRef} className={`card3d${single.flipped ? " flipped" : ""}${single.holo ? " holo-on" : ""}`} style={{ "--rc": single.vm.tier.color } as CSSProperties}>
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
                {flipped.has(i) && (vm.isNew ? <span className="tag">NEW</span> : <span className="tag shard">+{vm.shards}✦</span>)}
                <CardFaces vm={vm} mini />
              </div>
            ))}
          </div>
        )}

        {(title || hint || revealAll) && (
          <div className="info">
            {title && <div className={`rlabel${title.big ? " big" : ""}`}>{title.label}</div>}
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
                <div className="sprog-top"><span>{ctx.seriesTitle} series</span><b>{prog.owned}/{ctx.total}</b></div>
                <div className="bar"><i style={{ width: `${(prog.shown / ctx.total) * 100}%` }} /></div>
              </div>
            )}
            {pityNow && (pityNow.leg !== null || pityNow.rare !== null) && (
              <div className="hint">
                {pityNow.leg !== null && <>{ctx.topLabel ?? "Top rarity"} guaranteed in <b>{pityNow.leg}</b></>}
                {pityNow.leg !== null && pityNow.rare !== null && " · "}
                {pityNow.rare !== null && <>{ctx.guaranteeLabel ?? "Rare+"} or better guaranteed in <b>{pityNow.rare}</b></>}
              </div>
            )}
            {hint && <div className="hint">{hint}</div>}
            {revealAll && <button className="btn btn-ghost" onClick={flipAll}>Reveal all</button>}
            {phase === "done" && (
              <div className="actions">
                {job.kind === "open" && !job.free && <button className="btn btn-primary" disabled={!ctx.canBuy(1)} onClick={() => onAgain(1)}>{ctx.labels.one}</button>}
                {job.kind === "open" && !job.free && <button className="btn btn-ghost" disabled={!ctx.canBuy(10)} onClick={() => onAgain(10)}>{ctx.labels.ten}</button>}
                {job.kind === "show" && <button className="btn btn-ghost" onClick={() => setReporting(true)}>⚑ Report</button>}
                <button className="btn btn-ghost" onClick={onClose}>Close</button>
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
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={vm.imageUrl} alt={vm.title} className={blur ? "blur" : ""} />
        <div className="holo" />
        <div className="meta"><span>#{vm.number}</span><span>{mini ? "" : vm.tier.label}</span></div>
      </div>
    </div>
  );
}
