import { createHash } from "node:crypto";
import sharp from "sharp";
import { drawConfigSchema, type DrawConfig } from "@/lib/draw/config";
import { planIssue, priceError } from "@/lib/creator-rules";
import { goalIssue } from "@/lib/streak";
import { TERMS_VERSION } from "@/lib/legal/company";
import { SHARD_LADDER, TIER_PALETTE, shardConfigFromTiers, tierKey, type Tier } from "@/lib/rarity";
import { caseIssues } from "./creator";
import { prisma } from "./db";
import { download } from "./demo-media";
import { hashPassword } from "./password";
import { deleteImage, saveImage } from "./storage";
import { createUser } from "./users";

/** Price, odds and pity of one demo case. `boost` > 1 shifts the odds towards the rare tiers, < 1 towards the common ones. */
type CaseSpec = { name: string; price: number; bundle?: number; boost?: number; softStart?: number; hard?: number; rareEvery?: number };
/** A photo: its title, and the (English) Wikimedia Commons search its picture comes from. */
type PhotoSpec = [title: string, query: string];
type SeriesSpec = {
  slug: string;
  title: string;
  description: string;
  /** Search used for the cover, and as a fallback when a photo's own search finds nothing new. */
  query: string;
  /** Rarity names, from most common to rarest; `photos[i]` are the photos of rarity i. */
  tiers: string[];
  photos: PhotoSpec[][];
  bonus?: PhotoSpec;
  status?: "LIVE" | "IN_REVIEW" | "DRAFT" | "ARCHIVED";
  cases: CaseSpec[];
};
type CreatorSpec = { handle: string; displayName: string; bio: string; series: SeriesSpec[] };

const STANDARD: CaseSpec = { name: "Standard", price: 199 };
const PREMIUM: CaseSpec = { name: "Premium", price: 499, boost: 1.6, softStart: 40, hard: 55, rareEvery: 5 };
const BUDGET: CaseSpec = { name: "Fond de tiroir", price: 99, bundle: 790, boost: 0.7, softStart: 90, hard: 120, rareEvery: 15 };

/** Shown before every demo creator's name, so nobody mistakes them for real people. */
export const BOT_PREFIX = "[Bot] ";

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
        query: "chairs",
        tiers: ["Tabouret", "Chaise", "Fauteuil", "Trône"],
        photos: [
          [["Chaise de cuisine", "kitchen chair"], ["Chaise pliante", "folding chair"], ["Chaise de jardin en plastique", "monobloc chair"], ["Chaise d'école", "school chair"], ["Chaise bancale", "broken chair"]],
          [["Chaise Louis XV", "Louis XV chair"], ["Rocking-chair", "rocking chair"], ["Chaise de bureau qui grince", "office chair"]],
          [["Fauteuil club", "leather armchair"], ["Chaise de dentiste", "dental chair"]],
          [["Le trône de tonton Bernard", "throne"]],
        ],
        bonus: ["La chaise vide (version director's cut)", "director's chair"],
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "tables-qui-ont-vecu",
        title: "Tables qui ont vécu",
        description: "Rayures, taches de café, un pied calé avec un carton : chaque table a son histoire.",
        query: "wooden table",
        tiers: ["Banale", "Solide", "Massive", "Ancestrale", "Mythique"],
        photos: [
          [["Table basse IKEA", "coffee table"], ["Table de camping", "camping table"], ["Table de pique-nique", "picnic table"], ["Table de ping-pong", "table tennis table"], ["Table pliante", "folding table"]],
          [["Table en chêne", "oak table"], ["Table de nuit", "nightstand"], ["Table à repasser", "ironing board"]],
          [["Table de billard", "billiard table"], ["Table ronde", "round table furniture"]],
          [["Table de la cantine 1994", "school cafeteria"]],
          [["La table des négociations", "conference table"]],
        ],
        cases: [STANDARD, { name: "Grand banquet", price: 349, boost: 1.3 }],
      },
      {
        slug: "tabourets-en-liberte",
        title: "Tabourets en liberté",
        description: "Collection en cours de validation. Les tabourets s'impatientent.",
        query: "bar stool",
        tiers: ["Bas", "Haut", "De bar"],
        photos: [
          [["Tabouret de traite", "milking stool"], ["Tabouret de piano", "piano stool"], ["Escabeau", "step stool"]],
          [["Tabouret de cuisine", "kitchen stool"], ["Tabouret en métal", "metal stool"]],
          [["Tabouret du PMU", "bar stools"]],
        ],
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
        query: "hiking mountain",
        tiers: ["Sentier", "Col", "Crête", "Sommet", "Panorama"],
        photos: [
          [["Le parking du départ", "trailhead parking"], ["Premier lacet", "mountain trail switchback"], ["Banc avec vue", "bench mountain view"], ["Vache curieuse", "alpine cow"], ["Cairn approximatif", "cairn"], ["Ruisseau à traverser", "mountain stream"]],
          [["Refuge fermé", "mountain hut"], ["Pique-nique au col", "mountain pass"], ["Brouillard total", "mountain fog"]],
          [["Arête venteuse", "mountain ridge"], ["Lever de soleil raté", "mountain sunrise"]],
          [["La croix du sommet", "summit cross"]],
          [["Mer de nuages", "sea of clouds"]],
        ],
        bonus: ["Selfie avec un bouquetin", "alpine ibex"],
        cases: [STANDARD, PREMIUM],
      },
      {
        slug: "chaussettes-de-rando",
        title: "Chaussettes de randonnée",
        description: "Laine mérinos, coton, et une chaussette orpheline très rare.",
        query: "socks",
        tiers: ["Usée", "Propre", "Technique", "Orpheline"],
        photos: [
          [["Chaussette trouée", "sock with hole"], ["Chaussette mouillée", "wet socks"], ["Chaussette à rayures", "striped socks"], ["Chaussette de grand-père", "wool socks"]],
          [["Chaussette mérinos", "hiking socks"], ["Chaussette de compression", "compression stockings"]],
          [["Chaussette chauffante", "knitted socks"]],
          [["La chaussette orpheline", "single sock"]],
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
        query: "swimming cap",
        tiers: ["Latex", "Silicone", "À fleurs", "Doré"],
        photos: [
          [["Bonnet blanc réglementaire", "swimming cap"], ["Bonnet du club", "swim cap"], ["Bonnet trop petit", "swimmer cap goggles"], ["Bonnet perdu", "swimming pool lanes"]],
          [["Bonnet bleu nuit", "swimming race"], ["Bonnet à drapeau", "olympic swimmer"]],
          [["Bonnet à fleurs de mamie", "vintage bathing cap"], ["Bonnet à écailles", "bathing cap 1920s"]],
          [["Le bonnet doré du champion", "swimming gold medal"]],
        ],
        cases: [STANDARD, PREMIUM],
      },
      {
        slug: "frites-de-piscine",
        title: "Frites de piscine",
        description: "Le flotteur le plus sous-estimé de l'histoire de la natation.",
        query: "pool noodle",
        tiers: ["Molle", "Ferme", "Fluo", "Légendaire", "Cosmique", "Interdite"],
        photos: [
          [["Frite verte", "pool noodle"], ["Frite rose", "pool noodles"], ["Frite coupée en deux", "foam noodle"], ["Frite mordillée", "pool float"]],
          [["Frite double", "inflatable pool toy"], ["Frite en U", "aqua aerobics"]],
          [["Frite jaune fluo", "swimming pool toys"], ["Frite phosphorescente", "swimming pool at night"]],
          [["Frite géante", "giant inflatable"]],
          [["Frite en orbite", "neutral buoyancy astronaut"]],
          [["La frite du maître-nageur", "lifeguard"]],
        ],
        bonus: ["Bataille de frites", "pool party"],
        cases: [STANDARD, BUDGET, { name: "Grand bain", price: 799, bundle: 5990, boost: 2, softStart: 30, hard: 40, rareEvery: 4 }],
      },
      {
        slug: "plongeoirs",
        title: "Plongeoirs",
        description: "Vue d'en bas, la peur d'en haut. Collection archivée.",
        query: "diving tower",
        tiers: ["1 mètre", "3 mètres", "10 mètres"],
        photos: [
          [["Plongeoir municipal", "diving board"], ["Plongeoir rouillé", "old diving board"], ["Échelle glissante", "pool ladder"]],
          [["Plongeoir de 3 m", "springboard diving"], ["Vue plongeante", "diving platform"]],
          [["Le 10 mètres", "platform diving"]],
        ],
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
        query: "blue screen of death",
        tiers: ["Mise à jour", "Redémarrage", "Écran bleu", "Kernel panic"],
        photos: [
          [["Windows 95 au démarrage", "Windows 95"], ["Mise à jour 1 sur 47", "Windows update"], ["Clippy a une suggestion", "Clippy"], ["Le sablier éternel", "hourglass"], ["Ctrl+Alt+Suppr", "computer keyboard"]],
          [["Écran bleu en réunion", "blue screen of death"], ["Écran bleu à l'aéroport", "blue screen airport"], ["Teams qui plante", "video conference"]],
          [["Écran bleu sur panneau publicitaire", "blue screen billboard"], ["Excel a cessé de fonctionner", "spreadsheet"]],
          [["L'écran bleu de la démo Windows 98", "Windows 98"]],
        ],
        bonus: ["Le trombone retraité", "paper clip"],
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "cimetiere-google",
        title: "Le cimetière Google",
        description: "Hommage aux produits Google partis trop tôt. Paix à leurs serveurs.",
        query: "Googleplex",
        tiers: ["Bêta", "Lancé", "Abandonné", "Ressuscité", "Culte"],
        photos: [
          [["Google Wave", "Google Wave"], ["Google Buzz", "Google Buzz"], ["Google Glass dans un tiroir", "Google Glass"], ["Allo", "Android smartphone"], ["Inbox", "Gmail"]],
          [["Google+", "Google Plus"], ["Picasa", "Picasa"], ["Google Reader", "RSS feed icon"]],
          [["Stadia", "Stadia controller"], ["Orkut", "Orkut"]],
          [["Le doodle du dinosaure", "Chrome dinosaur"]],
          [["Google Reader (on n'oublie pas)", "Google headquarters"]],
        ],
        cases: [STANDARD, { name: "Version bêta", price: 149, bundle: 1190, boost: 0.85 }],
      },
      {
        slug: "startups-qui-pivotent",
        title: "Startups qui pivotent",
        description: "De la blockchain pour chiens à l'IA pour chats. Brouillon.",
        query: "open space office",
        tiers: ["Seed", "Série A", "Licorne"],
        photos: [
          [["Baby-foot inutilisé", "foosball table"], ["Mur de post-it", "sticky notes wall"], ["Sac à dos logoté", "laptop backpack"]],
          [["Levée de fonds", "startup pitch"], ["Afterwork kombucha", "kombucha"]],
          [["Le pitch deck de 300 slides", "projector presentation"]],
        ],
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
        query: "clouds sky",
        tiers: ["Cirrus", "Stratus", "Cumulus", "Cumulonimbus", "Arc-en-ciel"],
        photos: [
          [["Nuage en forme de lapin", "cumulus cloud"], ["Nuage en forme de chaussure", "cloud shape"], ["Nuage en forme de France", "cirrus clouds"], ["Nuage plat", "stratus cloud"], ["Nuage gris normal", "overcast sky"]],
          [["Nuage en forme de baleine", "whale shaped cloud"], ["Nuage en forme de croissant", "altocumulus"], ["Traînée d'avion", "contrail"]],
          [["Nuage en forme de dragon", "dramatic clouds"], ["Nuage lenticulaire", "lenticular cloud"]],
          [["Orage sur la mer", "thunderstorm over sea"]],
          [["Double arc-en-ciel", "double rainbow"]],
        ],
        bonus: ["Le nuage qui ressemble à mon chat", "cat looking out window"],
        cases: [STANDARD, PREMIUM],
      },
      {
        slug: "meteo-du-lundi",
        title: "Météo du lundi",
        description: "Il pleut toujours le lundi. La preuve en images.",
        query: "rain street",
        tiers: ["Bruine", "Averse", "Déluge"],
        photos: [
          [["Pare-brise mouillé", "rain windshield"], ["Flaque piège", "puddle"], ["Parapluie retourné", "broken umbrella"], ["Vitre embuée", "raindrops window"]],
          [["Averse soudaine", "heavy rain"], ["Bus sous la pluie", "bus in the rain"]],
          [["Rue inondée", "flooded street"]],
        ],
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
        query: "pigeon Paris",
        tiers: ["Pigeon", "Pigeon voyageur", "Pigeon influenceur", "Pigeon impérial"],
        photos: [
          [["Pigeon sur un banc", "pigeon bench"], ["Pigeon dans le métro", "pigeon metro"], ["Pigeon qui boite", "feral pigeon"], ["Pigeon devant la boulangerie", "pigeon bread"], ["Pigeon mouillé", "pigeon rain"]],
          [["Pigeon sur la tour Eiffel", "pigeon Eiffel Tower"], ["Pigeon en terrasse", "pigeon cafe"], ["Pigeon et miette de croissant", "pigeons eating"]],
          [["Pigeon qui pose", "pigeon portrait"], ["Pigeon sur une statue", "pigeon on statue"]],
          [["Le pigeon blanc du Louvre", "white pigeon"]],
        ],
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "goelands-agressifs",
        title: "Goélands agressifs",
        description: "Ils veulent votre sandwich. Ils l'auront.",
        query: "seagull",
        tiers: ["Méfiant", "Insistant", "Voleur", "Boss final"],
        photos: [
          [["Goéland sur un lampadaire", "gull on lamp post"], ["Goéland qui crie", "herring gull calling"], ["Goéland sur le port", "seagull harbour"], ["Goéland qui fixe", "herring gull portrait"]],
          [["Goéland et frites", "seagull chips"], ["Goéland en piqué", "seagull in flight"]],
          [["Goéland qui vole une glace", "seagull stealing food"]],
          [["Le roi du parking de la plage", "great black-backed gull"]],
        ],
        cases: [STANDARD, { name: "Sandwich offert", price: 299, boost: 1.25 }],
      },
    ],
  },
];

/** A subscription plan of a demo creator, on the case `caseName` of their collection `series`. `price` 0 = free plan. */
type PlanSpec = { series: string; caseName: string; name: string; description?: string; price: number; every: number; cases: number };
/** A streak goal of a demo creator: `days` in a row → `cases` free openings of the case `caseName`. */
type GoalSpec = { series: string; caseName: string; days: number; cases: number; repeat?: boolean };

/** Free and paid subscriptions and streak goals of the demo creators, so those screens have something to show. */
export const DEMO_PERKS: Record<string, { plans: PlanSpec[]; goals: GoalSpec[] }> = {
  gerard_mobilier: {
    plans: [
      { series: "chaises-de-caractere", caseName: "Fond de tiroir", name: "Chaise du dimanche", description: "Une chaise offerte chaque semaine. Asseyez-vous, c'est gratuit.", price: 0, every: 7, cases: 1 },
      { series: "chaises-de-caractere", caseName: "Premium", name: "Club des assis", price: 999, every: 30, cases: 3 },
    ],
    goals: [
      { series: "chaises-de-caractere", caseName: "Standard", days: 3, cases: 1 },
      { series: "tables-qui-ont-vecu", caseName: "Grand banquet", days: 7, cases: 2, repeat: true },
    ],
  },
  rando_max: {
    plans: [{ series: "chaussettes-de-rando", caseName: "Fond de tiroir", name: "Chaussette du jour", description: "Une chaussette par jour. La paire n'est pas garantie.", price: 0, every: 1, cases: 1 }],
    goals: [{ series: "sommets-moyens", caseName: "Premium", days: 5, cases: 1, repeat: true }],
  },
  bassin_olympique: {
    plans: [
      { series: "frites-de-piscine", caseName: "Fond de tiroir", name: "Bain de minuit", description: "Une frite offerte toutes les deux semaines.", price: 0, every: 14, cases: 1 },
      { series: "frites-de-piscine", caseName: "Grand bain", name: "Abonnement nageur", price: 1499, every: 30, cases: 3 },
    ],
    goals: [{ series: "bonnets-de-bain", caseName: "Standard", days: 4, cases: 2 }],
  },
  corporate_vibes: {
    plans: [{ series: "cimetiere-google", caseName: "Version bêta", name: "Accès anticipé", description: "Une case gratuite par semaine, jusqu'à ce qu'on arrête le service.", price: 0, every: 7, cases: 1 }],
    goals: [
      { series: "ecrans-bleus", caseName: "Standard", days: 2, cases: 1, repeat: true },
      { series: "ecrans-bleus", caseName: "Premium", days: 14, cases: 3 },
    ],
  },
  nuagiste_agree: {
    plans: [
      { series: "meteo-du-lundi", caseName: "Fond de tiroir", name: "Bulletin gratuit", description: "La météo du lundi, offerte chaque lundi (ou presque).", price: 0, every: 7, cases: 1 },
      { series: "nuages-en-forme-de", caseName: "Premium", name: "Ciel dégagé", price: 799, every: 14, cases: 2 },
    ],
    goals: [{ series: "nuages-en-forme-de", caseName: "Standard", days: 7, cases: 2 }],
  },
  pigeon_corp: {
    plans: [{ series: "pigeons-de-paris", caseName: "Fond de tiroir", name: "Miettes quotidiennes", description: "Un pigeon par jour, il revient toujours.", price: 0, every: 1, cases: 1 }],
    goals: [
      { series: "pigeons-de-paris", caseName: "Standard", days: 3, cases: 1, repeat: true },
      { series: "goelands-agressifs", caseName: "Sandwich offert", days: 10, cases: 3 },
    ],
  },
};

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

/* ---------- Pictures: Wikimedia Commons search results, with a caption (gradient when offline) ---------- */

const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const WIKIMEDIA_HEADERS = { "User-Agent": "OnlyCaseDevSeed/1.0 (local development seed data)" };

/** Thumbnail URLs (960 px wide) of the Commons photos matching `query`, best match first. */
async function commonsSearch(query: string): Promise<string[]> {
  const params = new URLSearchParams({
    action: "query", format: "json", generator: "search", gsrnamespace: "6", gsrlimit: "12",
    prop: "imageinfo", iiprop: "url|mime", iiurlwidth: "960", gsrsearch: `${query} filetype:bitmap`,
  });
  try {
    const data = JSON.parse((await download(`${COMMONS_API}?${params}`, WIKIMEDIA_HEADERS)).toString()) as {
      query?: { pages: Record<string, { index: number; imageinfo?: { mime: string; thumburl?: string }[] }> };
    };
    return Object.values(data.query?.pages ?? {})
      .sort((a, b) => a.index - b.index)
      .map((p) => p.imageinfo?.[0])
      .filter((i) => i?.thumburl && /^image\/(jpeg|png|webp)$/.test(i.mime))
      .map((i) => i!.thumburl!.split("?")[0]);
  } catch {
    return [];
  }
}

/** Picks pictures for one collection without ever using the same file twice. */
function picturePicker(fallbackQuery: string) {
  const used = new Set<string>();
  return async (query: string): Promise<Buffer | null> => {
    for (const q of [query, fallbackQuery]) {
      for (const url of await commonsSearch(q)) {
        if (used.has(url)) continue;
        try {
          const buf = await download(url, WIKIMEDIA_HEADERS);
          used.add(url);
          return buf;
        } catch { /* try the next result */ }
      }
    }
    return null;
  };
}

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

function gradient(seed: string, w: number, h: number) {
  const hue = hueOf(seed);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 70) % 360},60%,25%)"/></linearGradient></defs>` +
      `<rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.7}" cy="${h * 0.3}" r="${w * 0.35}" fill="#fff" opacity=".12"/></svg>`,
  );
}

async function artwork(o: { picture: Buffer | null; w: number; h: number; title: string; subtitle: string; badge?: { label: string; color: string }; corner?: string }) {
  const { w, h } = o;
  const size = Math.round(w / 13);
  const lines = wrap(o.title, 18);
  const top = h - 90 - lines.length * size * 1.15;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="DejaVu Sans, Arial, sans-serif">` +
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset=".45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></linearGradient>` +
    `<linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".5"/><stop offset=".15" stop-color="#000" stop-opacity="0"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#s)"/><rect width="100%" height="100%" fill="url(#t)"/>` +
    (o.corner ? `<text x="40" y="${40 + size}" fill="#fff" font-size="${size}" font-weight="700" opacity=".9">${esc(o.corner)}</text>` : "") +
    (o.badge
      ? `<rect x="40" y="${top - size * 1.6}" width="${o.badge.label.length * size * 0.42 + 40}" height="${size * 0.8}" rx="${size * 0.4}" fill="${o.badge.color}"/>` +
        `<text x="60" y="${top - size * 1.6 + size * 0.56}" fill="#fff" font-size="${size * 0.45}" font-weight="700">${esc(o.badge.label.toUpperCase())}</text>`
      : "") +
    lines.map((l, i) => `<text x="40" y="${top + i * size * 1.15}" fill="#fff" font-size="${size}" font-weight="700">${esc(l)}</text>`).join("") +
    `<text x="40" y="${h - 50}" fill="#fff" font-size="${size * 0.42}" opacity=".75" letter-spacing="2">${esc(o.subtitle.toUpperCase())}</text></svg>`;
  return sharp(o.picture ?? gradient(o.title, w, h))
    .rotate()
    .resize(w, h, { fit: "cover", position: sharp.strategy.attention })
    .composite([{ input: Buffer.from(svg) }])
    .jpeg({ quality: 85 })
    .toBuffer();
}

/* ---------- Seeding ---------- */

function tiersOf(spec: SeriesSpec): Tier[] {
  if (spec.photos.length !== spec.tiers.length) throw new Error(`${spec.slug}: one photo list per rarity is required.`);
  const tiers: Tier[] = [];
  spec.tiers.forEach((label, i) => tiers.push({ key: tierKey(label, tiers.map((t) => t.key)), label, color: TIER_PALETTE[i], shards: SHARD_LADDER[i] }));
  return tiers;
}

/** Photo number -> its picture (collectibles numbered from 1, the bonus is 99), plus the cover. Stored through the regular upload pipeline. */
async function seriesArt(handle: string, spec: SeriesSpec, tiers: Tier[]) {
  const pick = picturePicker(spec.query);
  const photos = new Map<number, string>();
  let n = 0;
  for (const [tier, list] of spec.photos.entries()) {
    for (const [title, query] of list) {
      n++;
      const img = await artwork({ picture: await pick(query), w: 900, h: 1200, title, subtitle: spec.title, badge: tiers[tier], corner: `#${String(n).padStart(2, "0")}` });
      photos.set(n, await saveImage(img, "photo"));
    }
  }
  if (spec.bonus) {
    const top = tiers.at(-1)!;
    photos.set(99, await saveImage(await artwork({ picture: await pick(spec.bonus[1]), w: 900, h: 1200, title: spec.bonus[0], subtitle: spec.title, badge: top, corner: "BONUS" }), "photo"));
  }
  const cover = await saveImage(await artwork({ picture: await pick(spec.query), w: 1200, h: 1200, title: spec.title, subtitle: `@${handle}` }), "cover");
  return { photos, cover };
}

export const caseSlug = (seriesSlug: string, caseName: string) => `${seriesSlug}-${tierKey(caseName, []).toLowerCase().replace(/_/g, "-")}`;

/**
 * Gives a demo creator their DEMO_PERKS: each plan (by name) and goal (by length) is created once, so running the seed again
 * adds only what is missing and never touches what members subscribed to or earned. Returns how many were created.
 */
export async function seedPerks(creatorId: string, handle: string) {
  const perks = DEMO_PERKS[handle];
  if (!perks) return 0;
  const caseId = async (series: string, caseName: string) => {
    const kase = await prisma.case.findFirst({ where: { slug: caseSlug(series, caseName), series: { creatorId } }, select: { id: true } });
    if (!kase) throw new Error(`${handle}: no case ${caseName} in ${series}`);
    return kase.id;
  };
  let created = 0;
  for (const p of perks.plans) {
    const terms = { priceCents: p.price, intervalDays: p.every, casesPerInterval: p.cases };
    const issue = planIssue(terms);
    if (issue) throw new Error(`${handle} / ${p.name}: ${issue[0]}`);
    if (await prisma.subscriptionPlan.findFirst({ where: { creatorId, name: p.name }, select: { id: true } })) continue;
    await prisma.subscriptionPlan.create({ data: { creatorId, caseId: await caseId(p.series, p.caseName), name: p.name, description: p.description ?? null, ...terms } });
    created++;
  }
  for (const g of perks.goals) {
    const terms = { days: g.days, rewardCases: g.cases, repeat: g.repeat ?? false };
    const issue = goalIssue(terms);
    if (issue) throw new Error(`${handle} / ${g.days} days: ${issue[0]}`);
    if (await prisma.streakGoal.findFirst({ where: { creatorId, days: g.days }, select: { id: true } })) continue;
    await prisma.streakGoal.create({ data: { creatorId, caseId: await caseId(g.series, g.caseName), ...terms } });
    created++;
  }
  return created;
}

async function createSeries(creatorId: string, handle: string, spec: SeriesSpec) {
  const tiers = tiersOf(spec);
  const photos = spec.photos.flatMap((list, tier) => list.map(([title]) => ({ title, tier })));
  const counts = Object.fromEntries(spec.photos.map((p, i) => [tiers[i].key, p.length]));
  const cases = spec.cases.map((c) => {
    const bundle = c.bundle ?? c.price * 9;
    const cfg = drawConfigFor(tiers.length, c);
    const problem = priceError(c.price, bundle) ?? caseIssues(tiers, counts, cfg)[0];
    if (problem) throw new Error(`${spec.slug} / ${c.name}: ${problem}`);
    return { slug: caseSlug(spec.slug, c.name), name: `${spec.title} — ${c.name}`, priceCents: c.price, bundlePriceCents: bundle, drawConfig: cfg };
  });
  const art = await seriesArt(handle, spec, tiers);

  const status = spec.status ?? "LIVE";
  await prisma.series.create({
    data: {
      creatorId,
      slug: spec.slug,
      title: spec.title,
      description: spec.description,
      coverKey: art.cover,
      status,
      rightsAttestedAt: status === "DRAFT" ? null : new Date(),
      rarities: tiers,
      shardConfig: shardConfigFromTiers(tiers),
      photos: {
        create: [
          ...photos.map((p, i) => ({ number: i + 1, title: p.title, rarity: tiers[p.tier].key, storageKey: art.photos.get(i + 1)!, isPreview: i < 3 })),
          ...(spec.bonus ? [{ number: 99, title: spec.bonus[0], rarity: tiers.at(-1)!.key, storageKey: art.photos.get(99)!, isBonus: true }] : []),
        ],
      },
      cases: { create: cases },
    },
  });
}

/** Redraws the pictures of an existing demo collection in place (same photo rows, so inventories and openings stay valid). */
async function refreshSeriesArt(handle: string, spec: SeriesSpec) {
  const series = await prisma.series.findUnique({ where: { slug: spec.slug }, include: { photos: true } });
  if (!series) return;
  const art = await seriesArt(handle, spec, tiersOf(spec));
  for (const p of series.photos) {
    const key = art.photos.get(p.number);
    if (!key) continue;
    await prisma.photo.update({ where: { id: p.id }, data: { storageKey: key } });
    await deleteImage(p.storageKey);
  }
  await prisma.series.update({ where: { id: series.id }, data: { coverKey: art.cover } });
  await deleteImage(series.coverKey);
}

/**
 * Development only: creates the DEMO_CREATORS (who can sign in with `password`) with their collections, pictures and cases.
 * Creators already present (same handle) are skipped, or only get their pictures redrawn with `refreshArt`. Returns the handles touched.
 */
export async function seedDemoCreators(password: string, opts: { refreshArt?: boolean; log?: (msg: string) => void } = {}): Promise<string[]> {
  if (process.env.NODE_ENV === "production") throw new Error("Demo creators are reserved for development.");
  const passwordHash = await hashPassword(password);
  const touched: string[] = [];
  for (const spec of DEMO_CREATORS) {
    const existing = await prisma.creator.findUnique({ where: { handle: spec.handle } });
    if (existing) {
      if (existing.displayName !== BOT_PREFIX + spec.displayName) {
        await prisma.creator.update({ where: { id: existing.id }, data: { displayName: BOT_PREFIX + spec.displayName } });
        touched.push(spec.handle);
      }
      if ((await seedPerks(existing.id, spec.handle)) > 0 && !touched.includes(spec.handle)) touched.push(spec.handle);
      if (!opts.refreshArt) continue;
      for (const s of spec.series) {
        opts.log?.(`${spec.handle} / ${s.title}…`);
        await refreshSeriesArt(spec.handle, s);
      }
      if (!touched.includes(spec.handle)) touched.push(spec.handle);
      continue;
    }
    const now = new Date();
    const user = await createUser({ email: `${spec.handle}@onlycase.local`, username: spec.handle, ageVerifiedAt: now });
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, role: "CREATOR", emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: TERMS_VERSION, adultDeclaredAt: now },
    });
    const creator = await prisma.creator.create({
      data: { userId: user.id, handle: spec.handle, displayName: BOT_PREFIX + spec.displayName, bio: spec.bio, kycVerifiedAt: now },
    });
    for (const s of spec.series) {
      opts.log?.(`${spec.handle} / ${s.title}…`);
      await createSeries(creator.id, spec.handle, s);
    }
    await seedPerks(creator.id, spec.handle);
    touched.push(spec.handle);
  }
  return touched;
}
