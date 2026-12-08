"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useLocale, useT } from "@/i18n/provider";
import { Media } from "./media";
import { api } from "./types";
import "./combat.css";

/*
 * Card combat (flag `combat`): a solo game against three trainers, from Profile or the side menu. Three screens: the deck
 * (five different cards: owned photos of collections allowed in combat, and training cards), the battle, the result.
 * Out of play (« hors jeu ») is for this game only: nothing leaves the collection, nothing is staked, nothing is bought here,
 * and a win only earns badges and trainer levels. The server decides everything (src/server/combat.ts): this screen sends one
 * move at a time and shows the state it gets back. Trainers and training cards are illustrations drawn here, never photos.
 */

type Rarity = { label: string; color: string };
type PhotoCard = {
  ref: string; kind: "photo"; photoId: string; number: number; title: string; mediaKind: "image" | "video";
  series: { slug: string; title: string }; rarity: Rarity; foil: boolean; thumbUrl: string | null; atk: number; hp: number;
};
type TrainingCard = { ref: string; kind: "training"; key: string; name: string; atk: number; hp: number };
type DeckCard = PhotoCard | TrainingCard;
type Badge = { key: string; name: string; earned: boolean };
type Progress = { level: number; wins: number; played: number; badges: Badge[] };
type Trainer = { level: number; key: string; name: string; points: number; unlocked: boolean; beaten: boolean };
type Fighter = { ref: string; kind: "photo" | "training"; key: string | null; name: string; atk: number; hp: number; maxHp: number; photo: PhotoCard | null };
type Foe = { atk: number; hp: number; maxHp: number };
type LogEvent = { side: 0 | 1; attacker: number; target: number; damage: number; riposte: number; targetOut: boolean; attackerOut: boolean };
type Game = {
  id: string; status: string; trainer: { level: number; key: string; name: string }; turn: number; maxTurns: number; ply: number;
  seedHash: string; seed: string | null; player: Fighter[]; opponent: Foe[]; log: LogEvent[]; outcome: "won" | "lost" | "draw" | "forfeit" | null;
};
type Overview = {
  available: boolean; selfExcludedUntil: string | null; ageRequired: boolean; progress: Progress; trainers: Trainer[];
  cards: PhotoCard[]; training: TrainingCard[]; notAllowed: { photos: number; collections: number }; active: Game | null;
};
type MoveAnswer = { game: Game; reward: { badges: { key: string; name: string }[]; levelUp: { level: number; trainer: string } | null } | null; progress: Progress };

const DECK = 5;
const DECK_KEY = "oc-combat-deck";
const TRAINER_HUES: Record<string, number> = { capucine: 150, basile: 28, ines: 280 };

/* ---------- Illustrations (SVG, made here) ---------- */

/** A trainer's portrait: a flat, friendly illustration with their colour. */
function TrainerArt({ k, size = 56 }: { k: string; size?: number }) {
  const h = TRAINER_HUES[k] ?? 200;
  const hair = k === "basile" ? "M14 26c0-12 8-18 18-18s18 6 18 18c-4-5-10-7-18-7s-14 2-18 7z" : k === "ines" ? "M12 34c0-16 8-26 20-26s20 10 20 26l-6 14V30c-4-6-9-8-14-8s-10 2-14 8v18z" : "M14 28c0-12 8-19 18-19s18 7 18 19l-3-4c-2-5-8-8-15-8s-13 3-15 8z";
  return (
    <svg className="cb-art" width={size} height={size} viewBox="0 0 64 64" role="img" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill={`hsl(${h} 55% 88%)`} />
      <circle cx="32" cy="64" r="22" fill={`hsl(${h} 45% 42%)`} />
      <circle cx="32" cy="32" r="14" fill={`hsl(${(h + 20) % 360} 35% 74%)`} />
      <path d={hair} fill={`hsl(${h} 35% 24%)`} />
      <circle cx="27" cy="33" r="1.6" fill="#1b1b1b" /><circle cx="37" cy="33" r="1.6" fill="#1b1b1b" />
      <path d="M28 39q4 3 8 0" stroke="#1b1b1b" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    </svg>
  );
}

const SHAPES = [
  "M32 10l20 36H12z", "M14 14h36v36H14z", "M32 8l24 24-24 24L8 32z", "M32 10a22 22 0 1 0 .1 0z", "M32 8l7 15 16 2-12 11 3 16-14-8-14 8 3-16L9 25l16-2z",
];
/** A trainer's card: a geometric emblem in the trainer's colour (one shape per slot). */
function FoeArt({ trainer, i }: { trainer: string; i: number }) {
  const h = TRAINER_HUES[trainer] ?? 200;
  return (
    <svg className="cb-fill" viewBox="0 0 64 64" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs><linearGradient id={`fg-${trainer}-${i}`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={`hsl(${h} 60% 62%)`} /><stop offset="1" stopColor={`hsl(${(h + 40) % 360} 55% 34%)`} /></linearGradient></defs>
      <rect width="64" height="64" fill={`url(#fg-${trainer}-${i})`} />
      <path d={SHAPES[i % SHAPES.length]} fill="rgba(255,255,255,.82)" />
    </svg>
  );
}

const TRAINING_ICONS: Record<string, string> = {
  rempart: "M32 10l18 7v13c0 12-8 20-18 24-10-4-18-12-18-24V17z",
  garde: "M20 12h24v10l-6 6 6 6v18H20V34l6-6-6-6z",
  equilibre: "M32 10v44M14 22h36M14 22l-6 14h12zM50 22l-6 14h12z",
  elan: "M12 40c8-4 14-14 20-26 2 10 8 16 20 18-10 2-16 8-20 18-4-6-10-10-20-10z",
  eclair: "M36 8L16 36h14l-4 20 22-30H34z",
};
/** A training card: a plain illustrated card (no photo), one icon per profile. */
function TrainingArt({ k }: { k: string }) {
  return (
    <svg className="cb-fill" viewBox="0 0 64 64" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs><linearGradient id={`tg-${k}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#5b6b7d" /><stop offset="1" stopColor="#2d3640" /></linearGradient></defs>
      <rect width="64" height="64" fill={`url(#tg-${k})`} />
      <path d={TRAINING_ICONS[k] ?? SHAPES[0]} fill="none" stroke="rgba(255,255,255,.88)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/* ---------- Cards ---------- */

function Stats({ atk, hp, maxHp }: { atk: number; hp: number; maxHp?: number }) {
  const t = useT();
  return (
    <span className="cb-stats">
      <b className="cb-atk" title={t("Attack")}>{atk}</b>
      <b className="cb-hp" title={t("Hit points")}>{hp}{maxHp != null && maxHp !== hp ? <small>/{maxHp}</small> : null}</b>
    </span>
  );
}

/** A card of the deck builder: the photo as in Collection (rarity frame, foil shine: both only visual), or a training card. */
function PickCard({ c, picked, onPick }: { c: DeckCard; picked: number | null; onPick: () => void }) {
  const t = useT();
  const label = c.kind === "photo" ? `n°${c.number} · ${c.series.title}` : t(c.name);
  const style = c.kind === "photo" ? ({ "--c": c.rarity.color } as CSSProperties) : undefined;
  return (
    <button type="button" className={`cb-card${picked != null ? " on" : ""}${c.kind === "training" ? " training" : ""}`} style={style} onClick={onPick}
      aria-pressed={picked != null} aria-label={`${label}, ${t("ATK {atk}, PV {hp}", { atk: c.atk, hp: c.hp })}`}>
      <span className="cb-face">
        {c.kind === "photo" ? (c.thumbUrl ? <Media src={c.thumbUrl} kind={c.mediaKind} alt="" thumb /> : <span className="cb-num">n°{c.number}</span>) : <TrainingArt k={c.key} />}
        {c.kind === "photo" && c.foil && <i className="foil-sheen" aria-hidden="true" />}
        {picked != null && <span className="cb-pick">{picked + 1}</span>}
      </span>
      <span className="cb-cap"><span className="cb-name">{c.kind === "photo" ? `n°${c.number}` : t(c.name)}</span><Stats atk={c.atk} hp={c.hp} /></span>
    </button>
  );
}

/* ---------- The screen ---------- */

export function CombatView({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);
  const [deck, setDeck] = useState<string[]>([]);
  const [trainer, setTrainer] = useState(1);
  const [game, setGame] = useState<Game | null>(null);
  const [result, setResult] = useState<MoveAnswer | null>(null);
  const [attacker, setAttacker] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<"all" | "photos" | "training">("all");

  const load = useCallback(async () => {
    try {
      const d = await api<Overview>("/api/combat");
      setData(d);
      setGame(d.active);
      const usable = new Set([...d.cards.map((c) => c.ref), ...d.training.map((c) => c.ref)]);
      let saved: string[] = [];
      try { saved = JSON.parse(localStorage.getItem(DECK_KEY) ?? "[]"); } catch { /* private window: start empty */ }
      setDeck((cur) => (cur.length ? cur : saved).filter((r) => usable.has(r)).slice(0, DECK));
      setTrainer((cur) => Math.min(cur, d.progress.level));
    } catch (e) { setFailed(true); toast((e as Error).message); }
  }, [toast]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);
  useEffect(() => { try { localStorage.setItem(DECK_KEY, JSON.stringify(deck)); } catch { /* ignore */ } }, [deck]);

  const all: DeckCard[] = useMemo(() => (data ? [...data.cards, ...data.training] : []), [data]);
  const byRef = useMemo(() => new Map(all.map((c) => [c.ref, c])), [all]);

  if (failed && !data) return <p className="section note">{t("This feature is temporarily unavailable.")}</p>;
  if (!data) return <p className="section note">{t("Loading…")}</p>;

  if (data.selfExcludedUntil) {
    return (
      <div className="cb-wrap">
        <section className="cb-calm">
          <h2>{t("Card combat is paused")}</h2>
          <p>{t("You chose to take a break until {date}. Card combat is paused until then.", { date: new Date(data.selfExcludedUntil).toLocaleDateString(locale) })}</p>
          <p className="note">{t("Your collection stays exactly as it is, and so do your badges.")}</p>
        </section>
      </div>
    );
  }
  if (data.ageRequired) {
    return (
      <div className="cb-wrap">
        <section className="cb-calm">
          <h2>{t("Card combat")}</h2>
          <p>{t("Card combat is open to members whose age is verified. You can verify it from your profile.")}</p>
        </section>
      </div>
    );
  }

  const toggle = (ref: string) => setDeck((d) => (d.includes(ref) ? d.filter((r) => r !== ref) : d.length >= DECK ? d : [...d, ref]));
  const fillWithTraining = () => setDeck((d) => [...d, ...data.training.map((c) => c.ref).filter((r) => !d.includes(r))].slice(0, DECK));

  async function start() {
    setBusy(true);
    try {
      const g = await api<Game>("/api/combat/games", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trainer, deck }) });
      setGame(g); setResult(null); setAttacker(null);
    } catch (e) { toast((e as Error).message); }
    setBusy(false);
  }

  async function send(body: object) {
    if (!game) return;
    setBusy(true);
    try {
      const r = await api<MoveAnswer>(`/api/combat/games/${game.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setGame(r.game); setAttacker(null);
      if (r.game.status !== "ACTIVE") {
        setResult(r);
        // The next trainer may just have been unlocked (and this one beaten): the deck screen shows it at once.
        setData((d) => d && {
          ...d, progress: r.progress, active: null,
          trainers: d.trainers.map((x) => ({ ...x, unlocked: x.level <= r.progress.level, beaten: r.progress.badges.some((b) => b.earned && b.key === `trainer-${x.level}`) })),
        });
      }
    } catch (e) { toast((e as Error).message); await load(); }
    setBusy(false);
  }

  /* ----- Result ----- */
  if (game && result && game.status !== "ACTIVE") {
    const won = game.outcome === "won";
    const title = won ? t("Victory") : game.outcome === "draw" ? t("Draw") : game.outcome === "forfeit" ? t("Game given up") : t("Defeat");
    return (
      <div className="cb-wrap">
        <section className={`cb-result ${won ? "won" : ""}`}>
          <TrainerArt k={game.trainer.key} size={64} />
          <h2>{title}</h2>
          <p className="note">{t("against coach {name} · level {level} · {n} turns", { name: game.trainer.name, level: game.trainer.level, n: game.turn })}</p>
          <div className="cb-row">{game.player.map((f, i) => <MiniFighter key={i} f={f} />)}</div>
          {result.reward && (result.reward.badges.length > 0 || result.reward.levelUp) && (
            <ul className="cb-rewards">
              {result.reward.badges.map((b) => <li key={b.key}><BadgeIcon k={b.key} on /><span><b>{t(b.name)}</b><small>{t("New badge")}</small></span></li>)}
              {result.reward.levelUp && <li><TrainerArt k={data.trainers.find((x) => x.level === result.reward!.levelUp!.level)?.key ?? ""} size={36} /><span><b>{t("Level {n} unlocked", { n: result.reward.levelUp.level })}</b><small>{t("Coach {name}", { name: result.reward.levelUp.trainer })}</small></span></li>}
            </ul>
          )}
          <p className="note cb-fine">{t("No éclats and no cards at stake: you only win or lose badges. Your photos stay in your collection.")}</p>
          <div className="cb-actions">
            <button className="btn btn-primary" disabled={busy || deck.length !== DECK} onClick={() => void start()}>{t("Play again")}</button>
            <button className="btn btn-outline" onClick={() => { setGame(null); setResult(null); }}>{t("Change the deck")}</button>
          </div>
          {game.seed && <p className="cb-seed" title={t("Only used to break exact ties between equally good moves of the trainer.")}>{t("Game seed: {seed}", { seed: game.seed.slice(0, 16) + "…" })}</p>}
        </section>
      </div>
    );
  }

  /* ----- Battle ----- */
  if (game && game.status === "ACTIVE") {
    const last = game.log.slice(-3).reverse();
    const target = (i: number) => attacker != null && game.opponent[i].hp > 0;
    return (
      <div className="cb-wrap cb-battle">
        <header className="cb-bhead">
          <TrainerArt k={game.trainer.key} size={40} />
          <span><b>{t("Coach {name}", { name: game.trainer.name })}</b><small>{t("Level {n}", { n: game.trainer.level })}</small></span>
          <span className="cb-turn">{t("Turn {n} / {max}", { n: Math.min(game.turn + 1, game.maxTurns), max: game.maxTurns })}</span>
        </header>
        <SideTotal label={t("Opponent · {n} cards in play", { n: game.opponent.filter((f) => f.hp > 0).length })} hp={game.opponent.reduce((a, f) => a + f.hp, 0)} />
        <div className="cb-row foes">
          {game.opponent.map((f, i) => (
            <button key={i} type="button" className={`cb-fighter${f.hp <= 0 ? " out" : ""}${target(i) ? " aim" : ""}`} disabled={!target(i) || busy}
              onClick={() => attacker != null && void send({ ply: game.ply, attacker, target: i })} aria-label={t("Trainer card E{n}: ATK {atk}, PV {hp}", { n: i + 1, atk: f.atk, hp: f.hp })}>
              <span className="cb-face"><FoeArt trainer={game.trainer.key} i={i} />{f.hp <= 0 && <span className="cb-out">{t("out of play")}</span>}</span>
              <span className="cb-cap"><span className="cb-name">E{i + 1}</span><Stats atk={f.atk} hp={f.hp} maxHp={f.maxHp} /></span>
              <HpBar hp={f.hp} max={f.maxHp} />
            </button>
          ))}
        </div>
        <ol className="cb-log" aria-live="polite">
          {last.length === 0 && <li>{t("Your move: pick one of your cards, then a target.")}</li>}
          {last.map((e, i) => <li key={game.log.length - i}>{describe(t, e, game)}</li>)}
        </ol>
        <div className="cb-row mine">
          {game.player.map((f, i) => (
            <button key={i} type="button" className={`cb-fighter${f.hp <= 0 ? " out" : ""}${attacker === i ? " sel" : ""}`} disabled={f.hp <= 0 || busy}
              style={f.photo ? ({ "--c": f.photo.rarity.color } as CSSProperties) : undefined}
              onClick={() => setAttacker(attacker === i ? null : i)} aria-pressed={attacker === i} aria-label={`${fighterName(t, f)}: ${t("ATK {atk}, PV {hp}", { atk: f.atk, hp: f.hp })}`}>
              <span className="cb-face">
                {f.photo?.thumbUrl ? <Media src={f.photo.thumbUrl} kind={f.photo.mediaKind} alt="" thumb /> : f.kind === "training" ? <TrainingArt k={f.key ?? ""} /> : <span className="cb-num">{f.name}</span>}
                {f.photo?.foil && <i className="foil-sheen" aria-hidden="true" />}
                {f.hp <= 0 && <span className="cb-out">{t("out of play")}</span>}
              </span>
              <span className="cb-cap"><span className="cb-name">{fighterName(t, f)}</span><Stats atk={f.atk} hp={f.hp} maxHp={f.maxHp} /></span>
              <HpBar hp={f.hp} max={f.maxHp} />
            </button>
          ))}
        </div>
        <SideTotal label={t("You · {n} cards in play", { n: game.player.filter((f) => f.hp > 0).length })} hp={game.player.reduce((a, f) => a + f.hp, 0)} />
        <p className="note cb-hint">{attacker == null ? t("Pick one of your cards, then a target. If the target survives, it strikes back with its ATK.") : t("Now pick a target among the trainer's cards.")}</p>
        <div className="cb-actions">
          <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => void send({ forfeit: true })}>{t("Give up")}</button>
        </div>
      </div>
    );
  }

  /* ----- Deck ----- */
  const shown = filter === "photos" ? data.cards : filter === "training" ? data.training : all;
  const chosen = data.trainers.find((x) => x.level === trainer)!;
  return (
    <div className="cb-wrap cb-deckpage">
      <div className="cb-side">
        <section className="cb-intro">
          <h2>{t("Card combat")}</h2>
          <p className="note">{t("A game of strategy against a trainer, with no chance and nothing at stake: every card is worth 10 points, whatever its rarity, and only the trainer's exact ties are settled by a seed published at the start. A card out of play is only out for this game.")}</p>
          <div className="cb-progress">
            <span className="cb-lvl">{t("Level {n}", { n: data.progress.level })}</span>
            <span>{t("{n} wins · {p} games", { n: data.progress.wins, p: data.progress.played })}</span>
          </div>
          <ul className="cb-badges" aria-label={t("Badges")}>
            {data.progress.badges.map((b) => <li key={b.key} className={b.earned ? "on" : ""} title={t(b.name)}><BadgeIcon k={b.key} on={b.earned} /><small>{t(b.name)}</small></li>)}
          </ul>
        </section>
  
        <section className="cb-trainers" aria-label={t("Trainers")}>
          {data.trainers.map((x) => (
            <button key={x.level} type="button" className={`cb-trainer${trainer === x.level ? " on" : ""}`} disabled={!x.unlocked} onClick={() => setTrainer(x.level)} aria-pressed={trainer === x.level}>
              <TrainerArt k={x.key} size={44} />
              <span><b>{x.name}</b><small>{x.unlocked ? t("Level {n} · {p} points", { n: x.level, p: x.points }) : t("Beat level {n} first", { n: x.level - 1 })}</small></span>
              {x.beaten && <span className="cb-done" title={t("Beaten")}>✓</span>}
            </button>
          ))}
        </section>
  
        <section className="cb-deck">
          <div className="cb-deckhead">
            <h3>{t("Your deck")}</h3>
            <small>{t("{n}/5 different cards", { n: deck.length })}</small>
          </div>
          <div className="cb-slots">
            {Array.from({ length: DECK }, (_, i) => {
              const c = deck[i] ? byRef.get(deck[i]) : undefined;
              return c ? <PickCard key={c.ref} c={c} picked={i} onPick={() => toggle(c.ref)} /> : <span key={i} className="cb-slot">+</span>;
            })}
          </div>
          <p className="note">{t("ATK in red, PV in green. Tap a card to take it out of the deck.")}</p>
          <button className="btn btn-primary cb-go" disabled={busy || deck.length !== DECK} onClick={() => void start()}>{t("Face {name}", { name: chosen.name })}</button>
        </section>
      </div>

      <section className="cb-pool">
        <div className="cb-filters">
          {(["all", "photos", "training"] as const).map((f) => (
            <button key={f} type="button" className={`fchip${filter === f ? " on" : ""}`} onClick={() => setFilter(f)}>{f === "all" ? t("All") : f === "photos" ? t("My photos ({n})", { n: data.cards.length }) : t("Training cards")}</button>
          ))}
        </div>
        {data.cards.length < DECK && (
          <p className="note">{t("Not enough photos usable in combat? Complete your deck with training cards.")} <button type="button" className="cb-link" onClick={fillWithTraining}>{t("Complete with training cards")}</button></p>
        )}
        {data.notAllowed.photos > 0 && (
          <p className="note cb-consent">{data.notAllowed.collections === 1
            ? t("{n} of your photos come from a collection whose creator has not turned card combat on. They stay in your collection, they just can't be played.", { n: data.notAllowed.photos })
            : t("{n} of your photos come from {c} collections whose creators have not turned card combat on. They stay in your collection, they just can't be played.", { n: data.notAllowed.photos, c: data.notAllowed.collections })}</p>
        )}
        <div className="cb-grid">
          {shown.map((c) => <PickCard key={c.ref} c={c} picked={deck.includes(c.ref) ? deck.indexOf(c.ref) : null} onPick={() => toggle(c.ref)} />)}
        </div>
      </section>
    </div>
  );
}

function fighterName(t: ReturnType<typeof useT>, f: Fighter) {
  return f.kind === "training" ? t(f.name) : f.name;
}

function describe(t: ReturnType<typeof useT>, e: LogEvent, g: Game) {
  const mine = (i: number) => fighterName(t, g.player[i]);
  const foe = (i: number) => `E${i + 1}`;
  const [a, b] = e.side === 0 ? [mine(e.attacker), foe(e.target)] : [foe(e.attacker), mine(e.target)];
  const who = e.side === 0 ? t("You") : g.trainer.name;
  if (e.targetOut) return t("{who}: {a} strikes {b} (−{d}), {b} is out of play.", { who, a, b, d: e.damage });
  if (e.attackerOut) return t("{who}: {a} strikes {b} (−{d}); {b} strikes back (−{r}), {a} is out of play.", { who, a, b, d: e.damage, r: e.riposte });
  return t("{who}: {a} strikes {b} (−{d}); {b} strikes back (−{r}).", { who, a, b, d: e.damage, r: e.riposte });
}

function HpBar({ hp, max }: { hp: number; max: number }) {
  return <span className="cb-bar" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, (hp / max) * 100))}%` }} /></span>;
}

function SideTotal({ label, hp }: { label: string; hp: number }) {
  const t = useT();
  return <div className="cb-total"><span>{label}</span><b>{t("{n} PV", { n: hp })}</b></div>;
}

function MiniFighter({ f }: { f: Fighter }) {
  const t = useT();
  return (
    <span className={`cb-mini${f.hp <= 0 ? " out" : ""}`} style={f.photo ? ({ "--c": f.photo.rarity.color } as CSSProperties) : undefined}>
      <span className="cb-face">{f.photo?.thumbUrl ? <Media src={f.photo.thumbUrl} kind={f.photo.mediaKind} alt="" thumb /> : f.kind === "training" ? <TrainingArt k={f.key ?? ""} /> : <span className="cb-num">{f.name}</span>}</span>
      <span className="cb-cap"><span className="cb-name">{fighterName(t, f)}</span><Stats atk={f.atk} hp={f.hp} /></span>
    </span>
  );
}

const BADGE_PATHS: Record<string, string> = {
  "first-win": "M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z",
  "trainer-1": "M12 3a9 9 0 1 0 .1 0zM12 8v8M9 10l3-2",
  "trainer-2": "M12 3a9 9 0 1 0 .1 0zM9 9.5a3 3 0 0 1 6 .5c0 2-6 4-6 6h6",
  "trainer-3": "M12 3a9 9 0 1 0 .1 0zM9 9a3 3 0 0 1 6 0c0 1.5-1.5 2-3 2 1.5 0 3 .5 3 2.2a3 3 0 0 1-6 .3",
  untouched: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4",
  "ten-wins": "M8 4h8v6a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 14v4M8 21h8M9 18h6",
};
function BadgeIcon({ k, on }: { k: string; on: boolean }) {
  return (
    <svg className={`cb-badge${on ? " on" : ""}`} viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
      <path d={BADGE_PATHS[k] ?? BADGE_PATHS["first-win"]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
