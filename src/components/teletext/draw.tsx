"use client";

import { useEffect, useState } from "react";
import { api, randomClientSeed, type OpenResult } from "../types";
import { frameNo } from "../lab/shared";
import { Reveal } from "./pages";
import { Body, clean, colPage, fit, L, onBand, s, tone, useTT, type Job, type Line } from "./screen";
import { creditedOr } from "@/lib/draw/duplicates";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A draw, as a page being received: header rolling while the server draws, then one subpage per photo. */
export function Draw({ job, onClose, onAgain }: { job: Job; onClose: () => void; onAgain: () => void }) {
  const ctl = useTT();
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const idem = crypto.randomUUID();
    const url = job.kind === "craft" ? `/api/cases/${job.slug}/craft` : `/api/cases/${job.slug}/open`;
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: job.kind === "open" ? JSON.stringify({ quantity: job.quantity }) : undefined,
    });
    // After a seed rotation, the browser picks the client seed once the new hash is published.
    const drawn = call().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return call();
    });
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.25 : 1;
    Promise.all([drawn, wait(1600 * slow)]).then(([r]) => {
      if (!alive) return;
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setRes(r);
    }).catch((e: Error) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [job]);

  const lines: Line[] = Array.from({ length: 22 }, () => null);
  const at = (r: number, l: Line) => { lines[r - 1] = l; };

  if (err) {
    at(8, { s: [s(" INCIDENT DE TRANSMISSION", "w")], bg: "r", dh: true });
    at(11, L(s(` ${fit(clean(err), 38)}`, "y")));
    return <Body lines={lines} fast={[null, null, null, { t: "Retour", act: onClose }]} />;
  }
  if (!res) {
    at(8, { s: [s(" RÉCEPTION DU TIRAGE", "y", { flash: true })], dh: true });
    at(11, L(s(` ${fit(job.caseName.toUpperCase(), 38)}`, "c")));
    at(12, L(s(` ${job.kind === "craft" ? "TIRAGE AUX ÉCLATS" : job.quantity === 10 ? "10 PHOTOS" : "1 PHOTO"}`, "w")));
    at(14, { s: [s(" ".repeat(40))], bg: "b" });
    return <Body lines={lines} status={[s(" PATIENTEZ", "w", { flash: true })]} />;
  }

  const n = res.openings.length;
  const o = res.openings[Math.min(ctl.sub, n) - 1];
  const c = tone(o.tier.color), lvl = o.tier.level;
  at(1, { s: [s(` ${clean(o.tier.label).toUpperCase()}${lvl >= 4 ? " !!!" : lvl >= 3 ? " !" : ""}`, onBand(c), { flash: lvl >= 3 })], bg: c, dh: true });
  at(3, L(o.isNew ? s(" NOUVELLE", "g") : s(creditedOr(o, (n) => ` DOUBLE +${n} ÉCLATS`, " DOUBLE"), "m"), s(fit("", 4)), s(fit(job.caseName.toUpperCase(), 25), "c")));
  at(21, L(s(` N° ${frameNo(o.photo.number)} `, "y"), s(fit(clean(o.photo.title), 32), "w", { conceal: true })));
  at(22, res.seriesCompleted ? L(s(" SÉRIE COMPLÈTE ", "k", { bg: "y", flash: true })) : L(s(" RÉVÉLER: touche ? ou jaune", "c")));
  // One cell per photo of the pack, in the colour of its rarity: the subpage being shown is marked.
  const strip = n > 1 ? res.openings.flatMap((x, i) => [s(i + 1 === ctl.sub ? ">" : " ", "w"), s(" ", "w", { bg: tone(x.tier.color) })]) : [s(` ${res.shardBalance} ÉCLATS`, "m")];
  const series = ctl.cols.some((x) => x.slug === job.seriesSlug) ? colPage(ctl.cols, job.seriesSlug) : 300;

  return (
    <Body
      lines={lines}
      gfx={[{ key: `o${o.index}`, x: 6, y: 5, w: 28, h: 16, el: <Reveal src={o.photo.imageUrl} kind={o.photo.kind} w={28} h={16} /> }]}
      subs={n}
      rotate={n > 1 ? 4500 : 0}
      status={strip}
      fast={[
        { t: job.kind === "craft" ? "Retirer" : job.quantity === 10 ? "Encore 10" : "Encore", act: onAgain },
        { t: "Collect.", act: () => { onClose(); ctl.go(series); } },
        { t: "Révéler", act: ctl.toggleReveal },
        { t: "Retour", act: onClose },
      ]}
    />
  );
}
