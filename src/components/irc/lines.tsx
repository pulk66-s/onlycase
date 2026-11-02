"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MediaKind } from "@/lib/media";
import { Media } from "../lab/shared";
import { bar, blockText, clock, nickColor, xterm } from "./lib";

/**
 * One line of a buffer. msg: <nick> text · act: * nick text · notice: -nick- text ·
 * info: server event (*** in the white theme, -!- in the dark one) · raw: art and tables, no prefix.
 */
export type Line = { id: number; at: number; kind: "msg" | "act" | "notice" | "info" | "raw"; nick?: string; mode?: string; body: ReactNode; tone?: string; hl?: boolean };

export function LineView({ l, onNick }: { l: Line; onNick: (nick: string) => void }) {
  const nick = l.nick && (
    <button type="button" className={`irc-nick ${nickColor(l.nick)}`} onClick={() => onNick(l.nick!)}>{l.mode ?? ""}{l.nick}</button>
  );
  return (
    <div className={`irc-line k-${l.kind}${l.tone ? ` t-${l.tone}` : ""}${l.hl ? " is-hl" : ""}`}>
      <span className="irc-ts">{clock(l.at)}</span>
      {l.kind === "msg" && <span className="irc-who"><span className="irc-lt">&lt;</span>{nick}<span className="irc-lt">&gt;</span></span>}
      {l.kind === "act" && <span className="irc-who"><span className="irc-star">*</span> {nick}</span>}
      {l.kind === "notice" && <span className="irc-who"><span className="irc-lt">-</span>{nick}<span className="irc-lt">-</span></span>}
      {l.kind === "info" && <span className="irc-pfx" aria-hidden="true" />}
      <span className="irc-body">{l.body}</span>
    </div>
  );
}

/** The bot's spinner, turning until the draw is back from the server. */
export function Spin({ until }: { until: Promise<unknown> }) {
  const [i, setI] = useState(0);
  const [done, setDone] = useState<"ok" | "ko" | null>(null);
  useEffect(() => {
    const t = setInterval(() => setI((x) => x + 1), 110);
    until.then(() => setDone("ok"), () => setDone("ko")).finally(() => clearInterval(t));
    return () => clearInterval(t);
  }, [until]);
  return <span className="irc-spin">{done === "ok" ? "[ok]" : done === "ko" ? "[échec]" : `[${"|/-\\"[i % 4]}]`}</span>;
}

/** A DCC transfer, filling its bar over `ms`. */
export function Dcc({ file, ms }: { file: string; ms: number }) {
  const [p, setP] = useState(0);
  useEffect(() => {
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      const x = Math.min(1, (performance.now() - t0) / ms);
      setP(x);
      if (x < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ms]);
  return (
    <span className="irc-dcc">
      DCC GET de <b>Croupier</b> : {file} <span className="irc-dcc-bar">{bar(p * 100, 100)}</span> {Math.round(p * 100)} %
      {p >= 1 && <span className="irc-dcc-ok"> terminé</span>}
    </span>
  );
}

const COLS = 40;

/** Loads the first frame of a photo or a clip, or null if it can't be read in time. */
function grab(src: string, kind: MediaKind): Promise<CanvasImageSource & { width?: number } | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 4000);
    if (kind === "video") {
      const v = document.createElement("video");
      v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = src;
      v.onloadeddata = () => { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); };
      v.onseeked = () => { clearTimeout(t); resolve(v); };
      v.onerror = () => { clearTimeout(t); resolve(null); };
    } else {
      const img = new Image();
      img.onload = () => { clearTimeout(t); resolve(img); };
      img.onerror = () => { clearTimeout(t); resolve(null); };
      img.src = src;
    }
  });
}

/**
 * The photo as ANSI art: downsampled to 40 columns of half-block characters (two pixels per cell),
 * each pixel snapped to the xterm palette, drawn one text row at a time like a slow terminal.
 */
export function Ansi({ src, kind, rowMs }: { src: string; kind: MediaKind; rowMs: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [rows, setRows] = useState(26);
  const [dead, setDead] = useState(false);

  useEffect(() => {
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    (async () => {
      const im = await grab(src, kind);
      if (!alive) return;
      const w = im ? (im instanceof HTMLVideoElement ? im.videoWidth : (im as HTMLImageElement).naturalWidth) : 3;
      const h = im ? (im instanceof HTMLVideoElement ? im.videoHeight : (im as HTMLImageElement).naturalHeight) : 4;
      const px = Math.max(12, Math.min(60, Math.round((COLS * h) / Math.max(1, w) / 2) * 2));
      setRows(px / 2);
      const off = document.createElement("canvas");
      off.width = COLS; off.height = px;
      const o = off.getContext("2d", { willReadFrequently: true })!;
      if (im) { o.imageSmoothingQuality = "high"; o.drawImage(im, 0, 0, COLS, px); } else setDead(true);
      const data = o.getImageData(0, 0, COLS, px).data;
      const c = ref.current;
      if (!c) return;
      c.width = COLS; c.height = px;
      const ctx = c.getContext("2d")!;
      for (let row = 0; row < px / 2; row++) {
        timers.push(setTimeout(() => {
          for (let y = row * 2; y < row * 2 + 2; y++) {
            for (let x = 0; x < COLS; x++) {
              const i = (y * COLS + x) * 4;
              const [r, g, b] = im ? xterm(data[i], data[i + 1], data[i + 2]) : xterm(Math.random() * 255, Math.random() * 255, Math.random() * 255);
              ctx.fillStyle = `rgb(${r},${g},${b})`;
              ctx.fillRect(x, y, 1, 1);
            }
          }
        }, row * rowMs));
      }
    })();
    return () => { alive = false; timers.forEach(clearTimeout); };
  }, [src, kind, rowMs]);

  return (
    <span className="irc-ansi-wrap">
      <canvas ref={ref} className="irc-ansi" style={{ "--rows": rows, "--cols": COLS } as React.CSSProperties} aria-label="Aperçu ANSI de la photo tirée" role="img" />
      {dead && <span className="irc-dim">aperçu indisponible, la photo arrive par DCC</span>}
    </span>
  );
}

/**
 * A banner in block letters, figlet style: each lit cell is a block, with a faint drop shadow one cell down-right.
 * Drawn as SVG rectangles rather than "█" glyphs, which leave seams between cells in most monospace fonts.
 */
export function Banner({ text, color }: { text: string; color: string }) {
  const rows = blockText(text);
  const cols = rows[0].length;
  const cells = rows.flatMap((r, y) => [...r].map((ch, x) => (ch === "█" ? [x, y] : null)).filter((c): c is number[] => !!c));
  // A character cell is about 0.6 × 1.2 em: one unit wide, two units tall.
  return (
    <svg className="irc-banner" viewBox={`0 0 ${cols + 1} ${rows.length * 2 + 1}`} style={{ color, "--bcols": cols + 1 } as React.CSSProperties} role="img" aria-label={text} shapeRendering="crispEdges">
      {cells.map(([x, y]) => <rect key={`s${x}-${y}`} className="sh" x={x + 0.5} y={y * 2 + 0.6} width={1} height={2} />)}
      {cells.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y * 2} width={1} height={2} fill="currentColor" />)}
    </svg>
  );
}

/** The image received over DCC, inline in the buffer; a click opens the viewer. */
export function Received({ src, kind, title, onOpen }: { src: string; kind: MediaKind; title: string; onOpen: () => void }) {
  return (
    <button type="button" className="irc-recv" onClick={onOpen} aria-label={`Agrandir ${title}`}>
      <Media src={src} kind={kind} alt={title} />
    </button>
  );
}
