"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api, randomClientSeed, type OpenResult } from "../types";
import { Icon, type IconName } from "./icons";
import { cabOf, fileOf, Progress, Status, useOs, type Job, type Msg, type Shot } from "./wm";
import { creditedOr } from "@/lib/draw/duplicates";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slowness = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.2 : 1);

/* ---------- Licence agreement: the withdrawal waiver, required before the first paid opening ---------- */

export function Eula({ job, onOk, onCancel }: { job: Job; onOk: () => void; onCancel: () => void }) {
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const next = async () => {
    setBusy(true);
    try { await api("/api/me/withdrawal-waiver", { method: "POST" }); onOk(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="w98-wizard is-eula">
      <div className="w98-wiz-head">
        <div><b>Contrat de licence</b><p>Lisez le contrat suivant avant d&apos;installer {cabOf(job.seriesTitle, job.caseName)}.</p></div>
        <Icon name="doc" size={32} />
      </div>
      <div className="w98-wiz-main">
        <div className="w98-eula-text" tabIndex={0} aria-label="Contrat">
          <p>CONTRAT DE LICENCE UTILISATEUR FINAL, ONLYCASE 98</p>
          <p>1. Les photos d&apos;une caisse sont des contenus numériques. Chacune vous est livrée dès l&apos;ouverture de la caisse.</p>
          <p>2. Pour les recevoir tout de suite, la loi vous demande de renoncer au délai de rétractation de 14 jours. Une fois la photo livrée, l&apos;achat ne peut plus être annulé.</p>
          <p>3. Le tirage est aléatoire. Les photos n&apos;ont aucune valeur monétaire et ne peuvent pas être revendues.</p>
          <p>4. Service réservé aux personnes majeures. Vous pouvez fixer un plafond de dépenses ou faire une pause à tout moment.</p>
          <p>Conditions complètes : <Link href="/legal/cgv" target="_blank">conditions de vente</Link>.</p>
        </div>
        <fieldset className="w98-radios">
          <legend className="w98-sr">Votre choix</legend>
          <label><input type="radio" name="eula" checked={accept} onChange={() => setAccept(true)} /><span>J&apos;accepte : je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation.</span></label>
          <label><input type="radio" name="eula" checked={!accept} onChange={() => setAccept(false)} /><span>Je n&apos;accepte pas</span></label>
        </fieldset>
        {err && <p className="w98-err">{err}</p>}
      </div>
      <div className="w98-wiz-btns">
        <button type="button" className="w98-btn" disabled>&lt; Précédent</button>
        <button type="button" className="w98-btn is-default" disabled={!accept || busy} onClick={next}>Suivant &gt;</button>
        <button type="button" className="w98-btn" onClick={onCancel}>Annuler</button>
      </div>
    </div>
  );
}

/* ---------- Installation wizard: the opening itself ---------- */

type Phase = "welcome" | "copy" | "done" | "error";

export function Setup({ job, onClose, onDone }: { job: Job; onClose: () => void; onDone: (res: OpenResult, show: boolean) => void }) {
  const os = useOs();
  const [phase, setPhase] = useState<Phase>("welcome");
  const [prog, setProg] = useState(0);
  const [line, setLine] = useState<{ file: string; to: string } | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState(true);
  const pending = useRef(false);
  const next = useRef<HTMLButtonElement>(null);
  const cab = cabOf(job.seriesTitle, job.caseName);
  const dest = `C:\\Collection\\${job.seriesTitle}\\`;
  const n = job.kind === "open" ? job.quantity : 1;

  useEffect(() => { next.current?.focus(); }, [phase]);
  // Closed in the middle of a copy: the draw is made, so the other windows still need to catch up.
  useEffect(() => () => { if (pending.current) { os.bump(); os.reloadMe(); } }, [os]);

  const run = async () => {
    setPhase("copy"); pending.current = true;
    setLine({ file: `Extraction de ${cab}`, to: "" });
    const slow = slowness();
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
    let p = 0;
    const tick = setInterval(() => { p = Math.min(0.42, p + 0.035); setProg(p); }, 90);
    try {
      const [r] = await Promise.all([drawn, wait(1400 * slow)]);
      clearInterval(tick);
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      const files = r.openings.map((o) => fileOf(o.photo.number, o.photo.title, o.photo.kind));
      for (let i = 0; i < files.length; i++) {
        setLine({ file: `Copie de ${files[i]}`, to: `vers ${dest}` });
        setLeft(files.length - i);
        setProg(0.42 + (0.58 * (i + 1)) / files.length);
        await wait((files.length > 1 ? 260 : 900) * slow);
      }
      setLeft(0);
      setRes(r); setPhase("done");
    } catch (e) {
      clearInterval(tick);
      pending.current = false;
      setErr((e as Error).message); setPhase("error");
    }
  };

  const finish = () => { if (!res) return; pending.current = false; onDone(res, show); };

  if (phase === "error") {
    return (
      <div className="w98-msg">
        <div className="w98-msg-body">
          <Icon name="warn" size={32} />
          <div className="w98-msg-text"><p>L&apos;installation de {cab} n&apos;a pas pu se terminer.</p><p>{err}</p><p>Aucun fichier n&apos;a été copié.</p></div>
        </div>
        <div className="w98-msg-btns"><button ref={next} type="button" className="w98-btn is-default" onClick={onClose}>OK</button></div>
      </div>
    );
  }

  return (
    <div className={`w98-wizard is-${phase}`}>
      {phase !== "copy" && <div className="w98-wiz-art" aria-hidden="true"><Icon name="computer" size={64} /><Icon name="box" size={48} /></div>}
      <div className="w98-wiz-main">
        {phase === "welcome" && <>
          <h3>Bienvenue dans l&apos;Assistant d&apos;installation de {job.caseName}</h3>
          <p>Cet assistant va copier {n === 1 ? "1 photo" : `${n} photos`} de la série « {job.seriesTitle} » dans {dest}</p>
          <p>Coût : <b>{job.cost}</b>{job.kind === "craft" ? " (aucun paiement)" : ""}.</p>
          {job.kind === "open" && (
            <p className="w98-fine">
              Tirage aléatoire, sans valeur monétaire, 18+. Le contenu est livré immédiatement, sans droit de rétractation
              (<Link href="/legal/cgv" target="_blank">CGV</Link>, <Link href="/legal/jeu-responsable" target="_blank">probabilités</Link>). Paiement simulé en local.
            </p>
          )}
          <p>Cliquez sur Suivant pour continuer.</p>
        </>}
        {phase === "copy" && <>
          <h3>Copie des fichiers…</h3>
          <div className="w98-copy" aria-hidden="true">
            <span className="w98-copy-end"><Icon name="box" size={32} /></span>
            <span className="w98-copy-fly">{Array.from({ length: 3 }, (_, i) => <i key={i} style={{ "--i": i } as React.CSSProperties}><Icon name="doc" size={16} /></i>)}</span>
            <span className="w98-copy-end"><Icon name="folder" size={32} /></span>
          </div>
          <p className="w98-copy-line" aria-live="polite">{line?.file}<br /><span>{line?.to || "\u00a0"}</span></p>
          <Progress value={prog} label="Copie" />
          <p className="w98-fine">{left === null ? "Calcul du temps restant…" : left === 0 ? "Terminé." : `${left} fichier${left > 1 ? "s" : ""} restant${left > 1 ? "s" : ""}`}</p>
        </>}
        {phase === "done" && res && <>
          <h3>Fin de l&apos;installation</h3>
          <p>{res.openings.length === 1 ? "1 fichier a été copié" : `${res.openings.length} fichiers ont été copiés`} dans {dest}</p>
          <ul className="w98-listbox" aria-label="Fichiers copiés">
            {res.openings.map((o) => <li key={o.index}><Icon name="image" size={16} />{fileOf(o.photo.number, o.photo.title, o.photo.kind)}</li>)}
          </ul>
          <label className="w98-check"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /><span>Afficher {res.openings.length > 1 ? "les photos" : "la photo"} maintenant</span></label>
        </>}
      </div>
      <div className="w98-wiz-btns">
        <button type="button" className="w98-btn" disabled>&lt; Précédent</button>
        {phase === "done"
          ? <button ref={next} type="button" className="w98-btn is-default" onClick={finish}>Terminer</button>
          : <button ref={next} type="button" className="w98-btn is-default" disabled={phase !== "welcome"} onClick={run}>Suivant &gt;</button>}
        <button type="button" className="w98-btn" disabled={phase !== "welcome"} onClick={onClose}>Annuler</button>
      </div>
    </div>
  );
}

/* ---------- What the box after the installation says, by rarity ---------- */

export function revealMsg(job: Job, res: OpenResult, go: { again: () => void; folder: () => void }): Msg | null {
  const best = res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]);
  const L = best.tier.level;
  const many = res.openings.length > 1;
  if (!many && L === 0 && !res.seriesCompleted) return null;

  const again = job.kind === "craft" ? "Restaurer encore" : job.quantity === 10 ? "Encore 10" : "Encore une";
  const buttons = [{ label: "OK" }, { label: again, act: go.again }, { label: "Ouvrir le dossier", act: go.folder }];
  const icon: IconName = res.seriesCompleted || L >= 3 ? "star" : L === 2 ? "warn" : "info";
  const title = L >= 3 ? "Félicitations" : res.seriesCompleted ? "Collection complète" : L === 2 ? "Fichier peu commun" : "Installation terminée";
  const fresh = res.openings.filter((o) => o.isNew).length;
  const shards = res.openings.reduce((n, o) => n + o.shardsGained, 0);

  const tally = [...res.openings.reduce((m, o) => m.set(o.tier.key, { t: o.tier, n: (m.get(o.tier.key)?.n ?? 0) + 1 }), new Map<string, { t: typeof best.tier; n: number }>()).values()]
    .sort((a, b) => b.t.level - a.t.level);

  const text = (
    <>
      {many ? <>
        <p>{res.openings.length} fichiers copiés : {fresh} nouveau{fresh > 1 ? "x" : ""}, {res.openings.length - fresh} doublon{res.openings.length - fresh > 1 ? "s" : ""}{shards ? ` (+${shards} éclats)` : ""}.</p>
        <ul className="w98-tally">{tally.map(({ t, n }) => <li key={t.key}><i className="w98-swatch" style={{ background: t.color }} />{t.label}<b>{n}</b></li>)}</ul>
        {L >= 2 && <p>Le plus rare : <b>{best.photo.title}</b>, {best.tier.label}.</p>}
      </> : <>
        <p>{L >= 3 ? "Vous avez obtenu" : L === 2 ? "Attention : fichier peu commun." : "Fichier copié :"} <b>{best.photo.title}</b></p>
        <p className="w98-rarity" style={{ "--tc": best.tier.color } as React.CSSProperties}><i className="w98-swatch" />{best.tier.label}</p>
        <p>{best.isNew ? "Nouveau dans votre collection." : creditedOr(best, (n) => `Doublon, +${n} éclats dans la Corbeille.`, "Doublon.")}</p>
      </>}
      {res.seriesCompleted && <p><b>La collection « {job.seriesTitle} » est complète.</b></p>}
    </>
  );
  return { title, icon, text, buttons, tone: L >= 3 ? best.tier.color : undefined, loud: L >= 4 };
}

/* ---------- Image viewer ---------- */

type Zoom = "fit" | 1 | 2;

export function Viewer({ shot }: { shot: Shot }) {
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [ready, setReady] = useState(shot.kind === "video");
  return (
    <div className="w98-viewer">
      <div className="w98-toolbar is-small">
        <button type="button" className={`w98-tool is-text${zoom === "fit" ? " is-down" : ""}`} onClick={() => setZoom("fit")}>Ajuster</button>
        <button type="button" className={`w98-tool is-text${zoom === 1 ? " is-down" : ""}`} onClick={() => setZoom(1)}>100 %</button>
        <button type="button" className={`w98-tool is-text${zoom === 2 ? " is-down" : ""}`} onClick={() => setZoom(2)}>200 %</button>
      </div>
      <div className={`w98-canvas is-${zoom === "fit" ? "fit" : `x${zoom}`}${ready ? "" : " is-loading"}`}>
        {!ready && <p className="w98-canvas-wait">Chargement de {shot.file}…</p>}
        {shot.kind === "video"
          ? <video src={shot.url} muted autoPlay loop playsInline aria-label={shot.title} />
          : <img src={shot.url} alt={shot.title} draggable={false} onLoad={() => setReady(true)} onError={() => setReady(true)} />}
      </div>
      <Status cells={[
        `N° ${String(shot.number).padStart(2, "0")}, ${shot.title}`,
        shot.tier ? <><i className="w98-swatch" style={{ background: shot.tier.color }} />{shot.tier.label}</> : "",
        shot.note ?? "",
      ]} />
    </div>
  );
}

/* ---------- The blue screen, reserved for the rarest photos ---------- */

export function BlueScreen({ onGo }: { onGo: () => void }) {
  return (
    <div className="w98-bsod" role="alertdialog" aria-label="Rareté maximale" onClick={onGo}>
      <div>
        <p className="w98-bsod-title"><span>OnlyCase 98</span></p>
        <p>Une rareté maximale a été détectée.</p>
        <p>La photo a été copiée sans erreur dans votre collection. Rien n&apos;est endommagé : c&apos;est seulement très rare.</p>
        <p>*  Appuyez sur une touche pour l&apos;afficher.</p>
        <p>*  Elle restera dans C:\Collection quoi qu&apos;il arrive.</p>
        <p className="w98-bsod-go">Appuyez sur une touche pour continuer <span className="w98-caret">_</span></p>
      </div>
    </div>
  );
}
