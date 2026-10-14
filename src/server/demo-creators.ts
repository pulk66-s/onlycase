import { createHash } from "node:crypto";
import sharp from "sharp";
import { drawConfigSchema, type DrawConfig } from "@/lib/draw/config";
import { priceError } from "@/lib/creator-rules";
import { TERMS_VERSION } from "@/lib/legal/company";
import { SHARD_LADDER, TIER_PALETTE, shardConfigFromTiers, tierKey, type Tier } from "@/lib/rarity";
import { caseIssues } from "./creator";
import { prisma } from "./db";
import { download } from "./demo-media";
import { hashPassword } from "./password";
import { saveImage } from "./storage";
import { createUser } from "./users";

/** Price, odds and pity of one demo case. `boost` > 1 shifts the odds towards the rare tiers, < 1 towards the common ones. */
type CaseSpec = { name: string; price: number; bundle?: number; boost?: number; softStart?: number; hard?: number; rareEvery?: number };
type SeriesSpec = {
  slug: string;
  title: string;
  description: string;
  /** Rarity names, from most common to rarest; `photos[i]` are the photos of rarity i. */
  tiers: string[];
  photos: string[][];
  bonus?: string;
  status?: "LIVE" | "IN_REVIEW" | "DRAFT" | "ARCHIVED";
  cases: CaseSpec[];
};
type CreatorSpec = { handle: string; displayName: string; bio: string; series: SeriesSpec[] };

const STANDARD: CaseSpec = { name: "Standard", price: 199 };
const PREMIUM: CaseSpec = { name: "Premium", price: 499, boost: 1.6, softStart: 40, hard: 55, rareEvery: 5 };
const BUDGET: CaseSpec = { name: "Fond de tiroir", price: 99, bundle: 790, boost: 0.7, softStart: 90, hard: 120, rareEvery: 15 };

/** Development only: absurd creators whose collections exercise every screen (several collections, several cases, custom rarities). */
export const DEMO_CREATORS: CreatorSpec[] = [
  {
    handle: "gerard_mobilier",
    displayName: "Gérard Mobilier",
    bio: "Trente ans à photographier des chaises. Les tables, c'est pour le week-end.",
    series: [
      {
        slug: "chaises-de-caractere",
        title: "Chaises de caractère",
        description: "Des chaises qui ont quelque chose à dire. Surtout la bancale.",
        tiers: ["Tabouret", "Chaise", "Fauteuil", "Trône"],
        photos: [
          ["Chaise de cuisine", "Chaise pliante", "Chaise de jardin en plastique", "Chaise d'école", "Chaise bancale"],
          ["Chaise Louis XV", "Rocking-chair", "Chaise de bureau qui grince"],
          ["Fauteuil club", "Chaise de dentiste"],
          ["Le trône de tonton Bernard"],
        ],
        bonus: "La chaise vide (version director's cut)",
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "tables-qui-ont-vecu",
        title: "Tables qui ont vécu",
        description: "Rayures, taches de café, un pied calé avec un carton : chaque table a son histoire.",
        tiers: ["Banale", "Solide", "Massive", "Ancestrale", "Mythique"],
        photos: [
          ["Table basse IKEA", "Table de camping", "Table de pique-nique", "Table de ping-pong", "Table pliante"],
          ["Table en chêne", "Table de nuit", "Table à repasser"],
          ["Table de billard", "Table ronde"],
          ["Table de la cantine 1994"],
          ["La table des négociations"],
        ],
        cases: [STANDARD, { name: "Grand banquet", price: 349, boost: 1.3 }],
      },
      {
        slug: "tabourets-en-liberte",
        title: "Tabourets en liberté",
        description: "Collection en cours de validation. Les tabourets s'impatientent.",
        tiers: ["Bas", "Haut", "De bar"],
        photos: [["Tabouret de traite", "Tabouret de piano", "Escabeau"], ["Tabouret de cuisine", "Tabouret en métal"], ["Tabouret du PMU"]],
        status: "IN_REVIEW",
        cases: [STANDARD],
      },
    ],
  },
  {
    handle: "rando_max",
    displayName: "Rando Max",
    bio: "Je marche, donc je suis. Fourni avec ampoules aux pieds.",
    series: [
      {
        slug: "sommets-moyens",
        title: "Sommets moyens",
        description: "Pas l'Everest. Pas une colline non plus. Le juste milieu.",
        tiers: ["Sentier", "Col", "Crête", "Sommet", "Panorama"],
        photos: [
          ["Le parking du départ", "Premier lacet", "Banc avec vue", "Vache curieuse", "Cairn approximatif", "Ruisseau à traverser"],
          ["Refuge fermé", "Pique-nique au col", "Brouillard total"],
          ["Arête venteuse", "Lever de soleil raté"],
          ["La croix du sommet"],
          ["Mer de nuages"],
        ],
        bonus: "Selfie avec un bouquetin",
        cases: [STANDARD, PREMIUM],
      },
      {
        slug: "chaussettes-de-rando",
        title: "Chaussettes de randonnée",
        description: "Laine mérinos, coton, et une chaussette orpheline très rare.",
        tiers: ["Usée", "Propre", "Technique", "Orpheline"],
        photos: [
          ["Chaussette trouée", "Chaussette mouillée", "Chaussette à rayures", "Chaussette de grand-père"],
          ["Chaussette mérinos", "Chaussette de compression"],
          ["Chaussette chauffante"],
          ["La chaussette orpheline"],
        ],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "bassin_olympique",
    displayName: "Bassin Olympique",
    bio: "Nageuse du dimanche, photographe du lundi. Ne jamais courir au bord du bassin.",
    series: [
      {
        slug: "bonnets-de-bain",
        title: "Bonnets de bain",
        description: "Silicone, latex, fleurs en relief : le catalogue complet.",
        tiers: ["Latex", "Silicone", "À fleurs", "Doré"],
        photos: [
          ["Bonnet blanc réglementaire", "Bonnet du club", "Bonnet trop petit", "Bonnet perdu"],
          ["Bonnet bleu nuit", "Bonnet à drapeau"],
          ["Bonnet à fleurs de mamie", "Bonnet à écailles"],
          ["Le bonnet doré du champion"],
        ],
        cases: [STANDARD, PREMIUM],
      },
      {
        slug: "frites-de-piscine",
        title: "Frites de piscine",
        description: "Le flotteur le plus sous-estimé de l'histoire de la natation.",
        tiers: ["Molle", "Ferme", "Fluo", "Légendaire", "Cosmique", "Interdite"],
        photos: [
          ["Frite verte", "Frite rose", "Frite coupée en deux", "Frite mordillée"],
          ["Frite double", "Frite en U"],
          ["Frite jaune fluo", "Frite phosphorescente"],
          ["Frite géante"],
          ["Frite en orbite"],
          ["La frite du maître-nageur"],
        ],
        bonus: "Bataille de frites",
        cases: [STANDARD, BUDGET, { name: "Grand bain", price: 799, bundle: 5990, boost: 2, softStart: 30, hard: 40, rareEvery: 4 }],
      },
      {
        slug: "plongeoirs",
        title: "Plongeoirs",
        description: "Vue d'en bas, la peur d'en haut. Collection archivée.",
        tiers: ["1 mètre", "3 mètres", "10 mètres"],
        photos: [["Plongeoir municipal", "Plongeoir rouillé", "Échelle glissante"], ["Plongeoir de 3 m", "Vue plongeante"], ["Le 10 mètres"]],
        status: "ARCHIVED",
        cases: [STANDARD],
      },
    ],
  },
  {
    handle: "corporate_vibes",
    displayName: "Corporate Vibes",
    bio: "Parodie assumée des open spaces de la tech. Aucun lien avec les entreprises citées.",
    series: [
      {
        slug: "ecrans-bleus",
        title: "Écrans bleus mémorables",
        description: "Microsoft Windows, toutes versions confondues, au pire moment possible.",
        tiers: ["Mise à jour", "Redémarrage", "Écran bleu", "Kernel panic"],
        photos: [
          ["Windows 95 au démarrage", "Mise à jour 1 sur 47", "Clippy a une suggestion", "Le sablier éternel", "Ctrl+Alt+Suppr"],
          ["Écran bleu en réunion", "Écran bleu à l'aéroport", "Teams qui plante"],
          ["Écran bleu sur panneau publicitaire", "Excel a cessé de fonctionner"],
          ["L'écran bleu de la démo Windows 98"],
        ],
        bonus: "Le trombone retraité",
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "cimetiere-google",
        title: "Le cimetière Google",
        description: "Hommage aux produits Google partis trop tôt. Paix à leurs serveurs.",
        tiers: ["Bêta", "Lancé", "Abandonné", "Ressuscité", "Culte"],
        photos: [
          ["Google Wave", "Google Buzz", "Google Glass dans un tiroir", "Allo", "Inbox"],
          ["Google+", "Picasa", "Google Reader"],
          ["Stadia", "Orkut"],
          ["Le doodle du dinosaure"],
          ["Google Reader (on n'oublie pas)"],
        ],
        cases: [STANDARD, { name: "Version bêta", price: 149, bundle: 1190, boost: 0.85 }],
      },
      {
        slug: "startups-qui-pivotent",
        title: "Startups qui pivotent",
        description: "De la blockchain pour chiens à l'IA pour chats. Brouillon.",
        tiers: ["Seed", "Série A", "Licorne"],
        photos: [["Baby-foot inutilisé", "Mur de post-it", "Sac à dos logoté"], ["Levée de fonds", "Afterwork kombucha"], ["Le pitch deck de 300 slides"]],
        status: "DRAFT",
        cases: [STANDARD],
      },
    ],
  },
  {
    handle: "nuagiste_agree",
    displayName: "Nuagiste agréé",
    bio: "Je regarde le ciel pour vous. Certifié par personne.",
    series: [
      {
        slug: "nuages-en-forme-de",
        title: "Nuages en forme de…",
        description: "Un lapin ? Un canard ? Un plan de financement ? À vous de voir.",
        tiers: ["Cirrus", "Stratus", "Cumulus", "Cumulonimbus", "Arc-en-ciel"],
        photos: [
          ["Nuage en forme de lapin", "Nuage en forme de chaussure", "Nuage en forme de France", "Nuage plat", "Nuage gris normal"],
          ["Nuage en forme de baleine", "Nuage en forme de croissant", "Traînée d'avion"],
          ["Nuage en forme de dragon", "Nuage lenticulaire"],
          ["Orage sur la mer"],
          ["Double arc-en-ciel"],
        ],
        bonus: "Le nuage qui ressemble à mon chat",
        cases: [STANDARD, PREMIUM],
      },
      {
        slug: "meteo-du-lundi",
        title: "Météo du lundi",
        description: "Il pleut toujours le lundi. La preuve en images.",
        tiers: ["Bruine", "Averse", "Déluge"],
        photos: [["Pare-brise mouillé", "Flaque piège", "Parapluie retourné", "Vitre embuée"], ["Averse soudaine", "Bus sous la pluie"], ["Rue inondée"]],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "pigeon_corp",
    displayName: "Pigeon Corp",
    bio: "Agence de mannequins pour pigeons urbains. Casting permanent sur les quais.",
    series: [
      {
        slug: "pigeons-de-paris",
        title: "Pigeons de Paris",
        description: "Les vrais habitants de la capitale, dans leurs meilleures poses.",
        tiers: ["Pigeon", "Pigeon voyageur", "Pigeon influenceur", "Pigeon impérial"],
        photos: [
          ["Pigeon sur un banc", "Pigeon dans le métro", "Pigeon qui boite", "Pigeon devant la boulangerie", "Pigeon mouillé"],
          ["Pigeon sur la tour Eiffel", "Pigeon en terrasse", "Pigeon et miette de croissant"],
          ["Pigeon qui pose", "Pigeon sur une statue"],
          ["Le pigeon blanc du Louvre"],
        ],
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "goelands-agressifs",
        title: "Goélands agressifs",
        description: "Ils veulent votre sandwich. Ils l'auront.",
        tiers: ["Méfiant", "Insistant", "Voleur", "Boss final"],
        photos: [
          ["Goéland sur un lampadaire", "Goéland qui crie", "Goéland sur le port", "Goéland qui fixe"],
          ["Goéland et frites", "Goéland en piqué"],
          ["Goéland qui vole une glace"],
          ["Le roi du parking de la plage"],
        ],
        cases: [STANDARD, { name: "Sandwich offert", price: 299, boost: 1.25 }],
      },
    ],
  },
];

/** Odds for n rarities: each tier ~2.5x rarer than the previous one (times `boost`), in per-mille so every tier gets ≥ 0.1% and the sum is exactly 1. */
function ratesFor(n: number, boost: number): number[] {
  const w = Array.from({ length: n }, (_, i) => (0.4 * boost) ** i);
  const total = w.reduce((a, b) => a + b, 0);
  const permille = w.map((x) => Math.max(1, Math.round((x / total) * 1000)));
  permille[0] += 1000 - permille.reduce((a, b) => a + b, 0);
  return permille.map((p) => p / 1000);
}

function drawConfigFor(n: number, c: CaseSpec): DrawConfig {
  return drawConfigSchema.parse({
    rates: ratesFor(n, c.boost ?? 1),
    pity: { softStart: c.softStart ?? 60, softStep: 0.06, hard: c.hard ?? 80, rareEvery: c.rareEvery ?? 10, rareFrom: Math.min(2, n - 2) || 1 },
  });
}

/* ---------- Generated art: a themed caption over a random photo (or over a gradient when offline) ---------- */

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hueOf = (s: string) => createHash("sha1").update(s).digest().readUInt16BE(0) % 360;

function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

async function background(seed: string, w: number, h: number): Promise<Buffer> {
  try {
    return await download(`https://picsum.photos/seed/${encodeURIComponent(seed)}/${w}/${h}`);
  } catch {
    const hue = hueOf(seed);
    return Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
        `<stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 70) % 360},60%,25%)"/></linearGradient></defs>` +
        `<rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.7}" cy="${h * 0.3}" r="${w * 0.35}" fill="#fff" opacity=".12"/></svg>`,
    );
  }
}

async function artwork(o: { seed: string; w: number; h: number; title: string; subtitle: string; badge?: { label: string; color: string }; corner?: string }) {
  const { w, h } = o;
  const size = Math.round(w / 13);
  const lines = wrap(o.title, 18);
  const top = h - 90 - lines.length * size * 1.15;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="DejaVu Sans, Arial, sans-serif">` +
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset=".35" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".88"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="hsl(${hueOf(o.subtitle)},65%,40%)" opacity=".28"/><rect width="100%" height="100%" fill="url(#s)"/>` +
    (o.corner ? `<text x="40" y="${40 + size}" fill="#fff" font-size="${size}" font-weight="700" opacity=".85">${esc(o.corner)}</text>` : "") +
    (o.badge
      ? `<rect x="40" y="${top - size * 1.6}" width="${o.badge.label.length * size * 0.42 + 40}" height="${size * 0.8}" rx="${size * 0.4}" fill="${o.badge.color}"/>` +
        `<text x="60" y="${top - size * 1.6 + size * 0.56}" fill="#fff" font-size="${size * 0.45}" font-weight="700">${esc(o.badge.label.toUpperCase())}</text>`
      : "") +
    lines.map((l, i) => `<text x="40" y="${top + i * size * 1.15}" fill="#fff" font-size="${size}" font-weight="700">${esc(l)}</text>`).join("") +
    `<text x="40" y="${h - 50}" fill="#fff" font-size="${size * 0.42}" opacity=".75" letter-spacing="2">${esc(o.subtitle.toUpperCase())}</text></svg>`;
  return sharp(await background(o.seed, w, h)).resize(w, h, { fit: "cover" }).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 85 }).toBuffer();
}

/* ---------- Seeding ---------- */

async function createSeries(creatorId: string, handle: string, spec: SeriesSpec) {
  if (spec.photos.length !== spec.tiers.length) throw new Error(`${spec.slug}: one photo list per rarity is required.`);
  const tiers: Tier[] = [];
  spec.tiers.forEach((label, i) => tiers.push({ key: tierKey(label, tiers.map((t) => t.key)), label, color: TIER_PALETTE[i], shards: SHARD_LADDER[i] }));
  const photos = spec.photos.flatMap((titles, tier) => titles.map((title) => ({ title, tier })));
  const counts = Object.fromEntries(spec.photos.map((p, i) => [tiers[i].key, p.length]));
  const cases = spec.cases.map((c) => {
    const bundle = c.bundle ?? c.price * 9;
    const cfg = drawConfigFor(tiers.length, c);
    const problem = priceError(c.price, bundle) ?? caseIssues(tiers, counts, cfg)[0];
    if (problem) throw new Error(`${spec.slug} / ${c.name}: ${problem}`);
    return { slug: `${spec.slug}-${tierKey(c.name, []).toLowerCase().replace(/_/g, "-")}`, name: `${spec.title} — ${c.name}`, priceCents: c.price, bundlePriceCents: bundle, drawConfig: cfg };
  });

  const art = (title: string, n: number | null, tier: number) =>
    artwork({ seed: `${spec.slug}-${n ?? "bonus"}`, w: 900, h: 1200, title, subtitle: spec.title, badge: { label: tiers[tier].label, color: tiers[tier].color }, corner: n ? `#${String(n).padStart(2, "0")}` : "BONUS" });
  const photoKeys = await Promise.all(photos.map(async (p, i) => saveImage(await art(p.title, i + 1, p.tier), "photo")));
  const bonusKey = spec.bonus ? await saveImage(await art(spec.bonus, null, tiers.length - 1), "photo") : null;
  const coverKey = await saveImage(await artwork({ seed: `${spec.slug}-cover`, w: 1200, h: 1200, title: spec.title, subtitle: `@${handle}` }), "cover");

  const status = spec.status ?? "LIVE";
  await prisma.series.create({
    data: {
      creatorId,
      slug: spec.slug,
      title: spec.title,
      description: spec.description,
      coverKey,
      status,
      rightsAttestedAt: status === "DRAFT" ? null : new Date(),
      rarities: tiers,
      shardConfig: shardConfigFromTiers(tiers),
      photos: {
        create: [
          ...photos.map((p, i) => ({ number: i + 1, title: p.title, rarity: tiers[p.tier].key, storageKey: photoKeys[i], isPreview: i < 3 })),
          ...(bonusKey ? [{ number: 99, title: spec.bonus!, rarity: tiers.at(-1)!.key, storageKey: bonusKey, isBonus: true }] : []),
        ],
      },
      cases: { create: cases },
    },
  });
}

/**
 * Development only: creates the DEMO_CREATORS (who can sign in with `password`) with their collections, generated art and cases.
 * Creators already present (same handle) are skipped, so re-running is harmless. Returns the handles created.
 */
export async function seedDemoCreators(password: string): Promise<string[]> {
  if (process.env.NODE_ENV === "production") throw new Error("Demo creators are reserved for development.");
  const passwordHash = await hashPassword(password);
  const created: string[] = [];
  for (const spec of DEMO_CREATORS) {
    if (await prisma.creator.findUnique({ where: { handle: spec.handle } })) continue;
    const now = new Date();
    const user = await createUser({ email: `${spec.handle}@onlycase.local`, username: spec.handle, ageVerifiedAt: now });
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, role: "CREATOR", emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: TERMS_VERSION, adultDeclaredAt: now },
    });
    const creator = await prisma.creator.create({
      data: { userId: user.id, handle: spec.handle, displayName: spec.displayName, bio: spec.bio, kycVerifiedAt: now },
    });
    for (const s of spec.series) await createSeries(creator.id, spec.handle, s);
    created.push(spec.handle);
  }
  return created;
}
