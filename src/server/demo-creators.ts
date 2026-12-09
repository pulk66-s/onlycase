import { createHash } from "node:crypto";
import sharp from "sharp";
import { drawConfigSchema, PITY_DISABLED, type DrawConfig } from "@/lib/draw/config";
import { planIssue, priceError } from "@/lib/creator-rules";
import { goalIssue } from "@/lib/streak";
import { termsVersionFor } from "@/lib/legal/company";
import { SHARD_LADDER, TIER_PALETTE, parseTiers, shardConfigFromTiers, tierKey, tiersSchema, type Tier } from "@/lib/rarity";
import { caseIssues } from "./creator";
import { prisma } from "./db";
import { download } from "./demo-media";
import { BOT_PREFIX } from "@/lib/demo";
import { hashPassword } from "./password";
import { deleteImage, saveImage } from "./storage";
import { createUser } from "./users";

export { BOT_PREFIX };

/**
 * Price, odds and pity of one demo case. `boost` > 1 shifts the odds towards the rare tiers, < 1 towards the common ones.
 * `noPity` removes every guarantee: only luck decides.
 */
type CaseSpec = { name: string; price: number; bundle?: number; boost?: number; softStart?: number; hard?: number; rareEvery?: number; noPity?: boolean };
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
  /**
   * Photos added after the collection was first published, by rarity like `photos` (a shorter list leaves the rarest tiers
   * alone). They are numbered after every photo of `photos`, so a collection already in the database keeps its numbers
   * and only receives the missing ones (see syncSeries).
   */
  extra?: PhotoSpec[][];
  bonus?: PhotoSpec;
  /** How much rarer each tier is than the previous one (0.4 by default); lower values make the top tiers brutally hard to get. */
  steep?: number;
  status?: "LIVE" | "IN_REVIEW" | "DRAFT" | "ARCHIVED";
  cases: CaseSpec[];
};
type CreatorSpec = { handle: string; displayName: string; bio: string; series: SeriesSpec[] };

const STANDARD: CaseSpec = { name: "Standard", price: 199 };
const PREMIUM: CaseSpec = { name: "Premium", price: 499, boost: 1.6, softStart: 40, hard: 55, rareEvery: 5 };
const BUDGET: CaseSpec = { name: "Fond de tiroir", price: 99, bundle: 790, boost: 0.7, softStart: 90, hard: 120, rareEvery: 15 };
/** For the steep collections: the top tier is still guaranteed, but only after a very long run. */
const MARATHON: CaseSpec = { name: "Marathon", price: 199, softStart: 250, hard: 300, rareEvery: 12 };
const SANS_FILET: CaseSpec = { name: "Sans filet", price: 149, bundle: 1190, noPity: true };
const ABYSSE: CaseSpec = { name: "Abysse", price: 999, bundle: 8990, boost: 0.6, softStart: 600, hard: 750, rareEvery: 30 };


/** Development only: absurd creators whose collections exercise every screen (several collections, several cases, custom rarities). */
const FIRST_CREATORS: CreatorSpec[] = [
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
      {
        slug: "lampes-de-chevet",
        title: "Lampes de chevet",
        description: "Elles ont tout vu, tout entendu, et n'ont jamais rien dit. Sauf la lampe à lave.",
        query: "bedside lamp",
        tiers: ["Ampoule nue", "Abat-jour", "Halogène", "Lampe à lave", "Tiffany", "Lampe magique"],
        photos: [
          [["Ampoule qui pendouille", "bare light bulb"], ["Lampe de bureau articulée", "desk lamp"], ["Veilleuse en forme de lune", "night light"], ["Lampe IKEA de l'étudiant", "table lamp"], ["Lampe frontale oubliée", "headlamp"], ["Guirlande de Noël en juillet", "fairy lights"]],
          [["Abat-jour plissé de mamie", "lampshade"], ["Lampe de piano", "piano lamp"], ["Lampe champignon", "mushroom lamp"], ["Lampe de banquier verte", "banker's lamp"]],
          [["Halogène des années 90", "torchiere lamp"], ["Lampe de chantier", "work light"], ["Lampe à pétrole", "kerosene lamp"]],
          [["Lampe à lave orange", "lava lamp"], ["Boule disco du salon", "disco ball"]],
          [["Lampe Tiffany authentique", "Tiffany lamp"]],
          [["La lampe d'Aladin (sans le génie)", "oil lamp antique"]],
        ],
        bonus: ["Le génie, finalement", "genie lamp"],
        steep: 0.3,
        cases: [STANDARD, MARATHON, SANS_FILET],
      },
      {
        slug: "canapes-defonces",
        title: "Canapés défoncés",
        description: "Ceux qu'on trouve sur le trottoir, ceux qu'on ne quitte plus, et le canapé de la coloc.",
        query: "sofa",
        tiers: ["Trottoir", "Clic-clac", "Chesterfield", "Canapé du siècle"],
        photos: [
          [["Canapé sur le trottoir", "discarded sofa"], ["Clic-clac coincé", "sofa bed"], ["Pouf poire affaissé", "bean bag chair"], ["Canapé couvert de poils", "dog on sofa"], ["Futon de la coloc", "futon"]],
          [["Canapé d'angle géant", "sectional sofa"], ["Méridienne de salon", "chaise longue"], ["Canapé en velours côtelé", "velvet sofa"]],
          [["Chesterfield en cuir", "Chesterfield sofa"], ["Canapé Louis XVI", "antique sofa"]],
          [["Le canapé de Friends (presque)", "orange couch"]],
        ],
        cases: [STANDARD, BUDGET],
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
      {
        slug: "refuges-perdus",
        title: "Refuges perdus",
        description: "Quatre murs, un poêle, et une soupe à 12 €. Le paradis du randonneur.",
        query: "mountain hut",
        tiers: ["Cabane", "Bivouac", "Refuge gardé", "Refuge mythique", "Refuge fantôme"],
        photos: [
          [["Cabane de berger", "shepherd hut"], ["Abri sous roche", "rock shelter"], ["Toilettes sèches avec vue", "outhouse mountains"], ["Tente détrempée", "tent rain"], ["Cabane en tôle", "metal shelter mountain"]],
          [["Bivouac au bord du lac", "bivouac lake"], ["Hamac entre deux sapins", "hammock forest"], ["Feu de camp qui fume", "campfire"], ["Dortoir de 40 personnes", "dormitory mountain hut"]],
          [["Refuge avec terrasse", "alpine hut terrace"], ["Soupe du gardien", "soup bowl"], ["Chaussons du refuge", "slippers"]],
          [["Refuge suspendu", "Refuge Vallot"], ["Cabane perchée", "mountain hut on cliff"]],
          [["Le refuge qui n'existe sur aucune carte", "abandoned mountain hut fog"]],
        ],
        bonus: ["Le livre d'or du refuge", "guest book"],
        cases: [STANDARD, PREMIUM, { name: "Nuit au refuge", price: 349, boost: 1.2 }],
      },
      {
        slug: "boussoles-et-cartes",
        title: "Boussoles et cartes",
        description: "Pour ne jamais se perdre. Sauf quand la carte est à l'envers.",
        query: "compass map",
        tiers: ["Perdu", "Orienté", "Cartographe", "Explorateur"],
        photos: [
          [["Carte IGN déchirée", "topographic map"], ["Boussole de poche", "pocket compass"], ["Panneau de randonnée illisible", "hiking signpost"], ["Balisage effacé", "trail marker"], ["GPS sans batterie", "GPS device"]],
          [["Boussole de plaque", "orienteering compass"], ["Carte pliée correctement (rare)", "folded map"], ["Altimètre de poignet", "altimeter watch"]],
          [["Sextant de grand-père", "sextant"], ["Carte au trésor", "treasure map"]],
          [["Le globe de l'explorateur", "antique globe"]],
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
      {
        slug: "canards-en-plastique",
        title: "Canards en plastique",
        description: "Du canard de baignoire au mythique canard d'or. Personne ne l'a jamais vu. Ou presque.",
        query: "rubber duck",
        tiers: ["Baignoire", "Bain moussant", "Jacuzzi", "Lagon", "Océan", "Abysses", "Canard d'or"],
        photos: [
          [["Canard jaune classique", "rubber duck"], ["Canard qui a perdu sa couleur", "old rubber duck"], ["Canard dans le bain", "rubber duck bath"], ["Canard qui couine plus", "squeaky toy"], ["Canard en rang d'oignons", "rubber ducks row"], ["Canard de fête foraine", "duck pond fairground"], ["Canard sur le bord du lavabo", "bathroom sink"], ["Canard en mousse", "bath foam"]],
          [["Canard pirate", "pirate rubber duck"], ["Canard avec lunettes", "rubber duck sunglasses"], ["Canard géant gonflable", "giant rubber duck"], ["Canard qui flotte à l'envers", "floating toy"], ["Famille canard", "rubber duck family"]],
          [["Canard surfeur", "surfing"], ["Canard en jacuzzi", "hot tub"], ["Canard en croisière", "cruise ship"], ["Canard des Jeux olympiques", "olympic pool"]],
          [["Canard naufragé sur la plage", "beach debris"], ["Canard lagon turquoise", "lagoon"], ["Canard tropical", "tropical beach"]],
          [["Les canards du Pacifique (1992)", "Friendly Floatees"], ["Canard en pleine tempête", "stormy sea"]],
          [["Canard des abysses", "deep sea"]],
          [["Le canard d'or", "golden duck"]],
        ],
        bonus: ["Le canard de Hong Kong", "Rubber Duck Hong Kong"],
        steep: 0.25,
        cases: [MARATHON, SANS_FILET, ABYSSE],
      },
      {
        slug: "lunettes-de-piscine",
        title: "Lunettes de piscine",
        description: "Elles laissent des marques autour des yeux pendant trois heures. Ça vaut le coup.",
        query: "swimming goggles",
        tiers: ["Embuées", "Étanches", "Miroir", "Olympiques"],
        photos: [
          [["Lunettes embuées", "swim goggles"], ["Lunettes trop serrées", "goggles"], ["Lunettes pour enfant", "kids swimming"], ["Lunettes au fond du bassin", "pool bottom"], ["Marques de lunettes", "swimmer face"]],
          [["Lunettes suédoises", "swedish goggles"], ["Masque de plongée", "diving mask"], ["Tuba de vacances", "snorkel"]],
          [["Lunettes miroir", "mirrored goggles"], ["Lunettes de compétition", "competitive swimming"]],
          [["Les lunettes du record du monde", "swimming world record"]],
        ],
        cases: [STANDARD, { name: "Ligne d'eau", price: 249, boost: 1.15 }],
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
      {
        slug: "cables-emmeles",
        title: "Câbles emmêlés",
        description: "Le tiroir à câbles de chaque bureau. Personne ne sait à quoi sert la moitié.",
        query: "tangled cables",
        tiers: ["USB", "HDMI", "Ethernet", "Fibre", "Câble propriétaire", "Câble qui marche"],
        photos: [
          [["Tiroir à câbles", "tangled cables"], ["Chargeur de Nokia", "Nokia charger"], ["Câble USB tordu", "USB cable"], ["Rallonge multiprise en cascade", "power strip"], ["Adaptateur d'adaptateur", "adapter"], ["Câble VGA", "VGA connector"]],
          [["Câble HDMI de 15 m", "HDMI cable"], ["Câble de souris à boule", "ball mouse"], ["Casque filaire emmêlé", "earphones tangled"], ["Câble péritel", "SCART connector"]],
          [["Baie de brassage en vrac", "messy server rack"], ["Câble Ethernet jaune", "ethernet cable"], ["Switch qui clignote", "network switch"]],
          [["Fibre optique lumineuse", "optical fiber"], ["Câble sous-marin", "submarine cable"]],
          [["Le câble Lightning de 2012", "Apple Lightning connector"]],
          [["Le câble qui marche du premier coup", "USB-C"]],
        ],
        steep: 0.3,
        cases: [STANDARD, MARATHON, BUDGET],
      },
      {
        slug: "machines-a-cafe",
        title: "Machines à café du bureau",
        description: "Le vrai centre névralgique de l'entreprise. Toutes les décisions se prennent ici.",
        query: "coffee machine office",
        tiers: ["Lyophilisé", "Filtre", "Capsule", "Espresso", "Barista"],
        photos: [
          [["Cafetière filtre tiède", "drip coffee maker"], ["Gobelet en plastique", "plastic cup coffee"], ["Distributeur en panne", "vending machine"], ["Touillette orpheline", "coffee stirrer"], ["Pot de café soluble", "instant coffee"]],
          [["Bouilloire du 3e étage", "electric kettle"], ["Mug « Meilleur manager »", "coffee mug"], ["Machine à capsules", "Nespresso"]],
          [["Percolateur de la cantine", "coffee urn"], ["Cafetière italienne", "moka pot"]],
          [["Machine espresso chromée", "espresso machine"]],
          [["Le latte art du stagiaire", "latte art"]],
        ],
        bonus: ["Le planning des courses de café", "office kitchen"],
        cases: [STANDARD, PREMIUM, { name: "Pause café", price: 129, bundle: 990, boost: 0.8 }],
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
      {
        slug: "aurores-et-phenomenes",
        title: "Aurores et phénomènes",
        description: "Le ciel quand il se donne vraiment du mal. L'aurore violette, on l'attend encore.",
        query: "aurora borealis",
        tiers: ["Crépuscule", "Halo", "Arc-en-ciel lunaire", "Aurore verte", "Aurore rouge", "Rayon vert", "Aurore violette"],
        photos: [
          [["Crépuscule sur le périph", "dusk city"], ["Ciel rose du soir", "pink sky sunset"], ["Lune montante", "moonrise"], ["Ciel étoilé pollué", "light pollution"], ["Étoile filante floue", "meteor shower"], ["Nuit noire", "night sky stars"], ["Coucher de soleil sur la mer", "sunset sea"]],
          [["Halo solaire", "sun halo"], ["Parhélie", "sun dog"], ["Pilier lumineux", "light pillar"], ["Gloire", "glory optical phenomenon"], ["Rayons crépusculaires", "crepuscular rays"]],
          [["Arc-en-ciel de lune", "moonbow"], ["Nuages nacrés", "nacreous clouds"], ["Arc circumhorizontal", "circumhorizontal arc"], ["Nuages noctulescents", "noctilucent clouds"]],
          [["Aurore verte en Islande", "aurora Iceland"], ["Aurore au-dessus d'une cabane", "aurora borealis cabin"]],
          [["Aurore rouge", "red aurora"], ["Couronne aurorale", "aurora corona"]],
          [["Le rayon vert", "green flash"]],
          [["L'aurore violette", "purple aurora"]],
        ],
        bonus: ["STEVE", "STEVE atmospheric phenomenon"],
        steep: 0.25,
        cases: [MARATHON, PREMIUM, ABYSSE],
      },
      {
        slug: "couchers-de-soleil",
        title: "Couchers de soleil",
        description: "Pris depuis un parking, un balcon, ou la fenêtre du bus. Aucun filtre (ou si peu).",
        query: "sunset",
        tiers: ["Orangé", "Rose", "Pourpre", "Embrasé"],
        photos: [
          [["Coucher de soleil derrière un lampadaire", "sunset street lamp"], ["Coucher de soleil au supermarché", "sunset parking lot"], ["Soleil couchant flou", "blurry sunset"], ["Coucher de soleil sur l'autoroute", "sunset highway"], ["Coucher de soleil derrière une grue", "sunset crane"]],
          [["Coucher de soleil rose bonbon", "pink sunset"], ["Coucher de soleil sur la plage", "beach sunset"], ["Coucher de soleil en montagne", "mountain sunset"]],
          [["Ciel pourpre", "purple sunset"], ["Coucher de soleil sur la ville", "city skyline sunset"]],
          [["Le ciel en feu", "fiery sunset"]],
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
      {
        slug: "ecureuils-effrontes",
        title: "Écureuils effrontés",
        description: "Ils volent les noisettes, les graines pour oiseaux et parfois votre dignité.",
        query: "squirrel",
        tiers: ["Timide", "Gourmand", "Acrobate", "Voleur", "Écureuil albinos"],
        photos: [
          [["Écureuil sur un tronc", "squirrel tree"], ["Écureuil qui grignote", "squirrel eating"], ["Écureuil dans la neige", "squirrel snow"], ["Écureuil roux", "red squirrel"], ["Écureuil qui fixe l'objectif", "squirrel portrait"], ["Écureuil gris", "grey squirrel"]],
          [["Écureuil aux joues pleines", "chipmunk cheeks"], ["Écureuil et noisette", "squirrel nut"], ["Écureuil dans la mangeoire", "squirrel bird feeder"], ["Tamia", "chipmunk"]],
          [["Écureuil en plein saut", "squirrel jumping"], ["Écureuil volant", "flying squirrel"], ["Écureuil sur un fil", "squirrel on wire"]],
          [["Écureuil qui vole un sandwich", "squirrel stealing"], ["Écureuil dans la poubelle", "squirrel trash can"]],
          [["L'écureuil albinos", "albino squirrel"]],
        ],
        bonus: ["L'écureuil de Central Park", "Central Park squirrel"],
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "corneilles-geniales",
        title: "Corneilles géniales",
        description: "Elles reconnaissent votre visage et s'en souviendront. Soyez gentils.",
        query: "crow",
        tiers: ["Corbeau", "Corneille", "Pie", "Grand corbeau", "Corbeau blanc", "Oracle"],
        photos: [
          [["Corneille sur un poteau", "crow on pole"], ["Corneille dans le champ", "carrion crow"], ["Corneille qui marche", "crow walking"], ["Choucas", "jackdaw"], ["Freux", "rook bird"], ["Corneille sous la pluie", "crow rain"]],
          [["Corneille et noix", "crow walnut"], ["Corneille sur une antenne", "crow antenna"], ["Corneille mantelée", "hooded crow"], ["Geai des chênes", "Eurasian jay"]],
          [["Pie bavarde", "Eurasian magpie"], ["Pie qui vole une bague", "magpie shiny"], ["Pie bleue", "azure-winged magpie"]],
          [["Grand corbeau de la Tour de Londres", "Tower of London ravens"], ["Grand corbeau en vol", "common raven flight"]],
          [["Corbeau blanc", "white crow leucistic"]],
          [["L'oracle à plumes", "raven portrait"]],
        ],
        steep: 0.28,
        cases: [MARATHON, SANS_FILET],
      },
    ],
  },
  {
    handle: "mamie_tricot",
    displayName: "Mamie Tricot",
    bio: "87 ans, 4 000 pulls tricotés, 0 pull porté de plein gré par mes petits-enfants.",
    series: [
      {
        slug: "pulls-de-noel-moches",
        title: "Pulls de Noël moches",
        description: "Rennes qui louchent, sapins clignotants et le pull interdit, que personne n'a jamais eu.",
        query: "christmas sweater",
        tiers: ["Gratte", "Clignote", "Fait mal aux yeux", "Pull de tonton", "Pull du Grinch", "Pull maudit", "Pull interdit"],
        photos: [
          [["Pull rouge à flocons", "Christmas jumper"], ["Pull vert sapin", "green sweater"], ["Pull qui gratte", "wool sweater"], ["Pull trop grand", "oversized sweater"], ["Pull à pompon", "pompom"], ["Pull de la photo de famille", "family christmas photo"], ["Pull rétréci au lavage", "shrunken sweater"], ["Pull jacquard", "Fair Isle sweater"]],
          [["Pull à guirlande intégrée", "christmas lights"], ["Pull renne en 3D", "reindeer"], ["Pull bonhomme de neige", "snowman"], ["Pull à clochettes", "jingle bells"], ["Pull pingouin", "penguin"]],
          [["Pull fluo de Noël", "ugly christmas sweater"], ["Pull à paillettes", "sequins"], ["Pull sapin qui clignote", "christmas tree lights"], ["Pull assorti au chien", "dog sweater"]],
          [["Le pull de tonton Michel", "ugly sweater party"], ["Pull jumeaux en couple", "matching sweaters"]],
          [["Pull du Grinch", "Grinch"], ["Pull à capuche de lutin", "christmas elf"]],
          [["Le pull maudit (ne pas laver)", "haunted"]],
          [["Le pull interdit", "Christmas sweater knitting pattern"]],
        ],
        bonus: ["Le patron du pull interdit", "knitting pattern"],
        steep: 0.22,
        cases: [MARATHON, SANS_FILET, ABYSSE, { name: "Veillée de Noël", price: 299, boost: 1.3, softStart: 150, hard: 200, rareEvery: 8 }],
      },
      {
        slug: "pelotes-de-laine",
        title: "Pelotes de laine",
        description: "Mohair, alpaga, acrylique de supermarché : toutes les pelotes, même celles que le chat a eues.",
        query: "ball of yarn",
        tiers: ["Acrylique", "Laine", "Mohair", "Cachemire"],
        photos: [
          [["Pelote emmêlée par le chat", "cat playing yarn"], ["Pelote rouge", "red yarn"], ["Panier de pelotes", "yarn basket"], ["Pelote déroulée", "unravelled yarn"], ["Aiguilles à tricoter", "knitting needles"]],
          [["Écheveau de laine brute", "skein wool"], ["Laine teinte à la main", "hand dyed yarn"], ["Rouet de mamie", "spinning wheel"]],
          [["Mohair tout doux", "mohair"], ["Alpaga qui juge", "alpaca"]],
          [["La pelote de cachemire", "cashmere goat"]],
        ],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "chef_rate",
    displayName: "Chef Raté",
    bio: "Cuisinier autodidacte. Mes recettes marchent une fois sur dix, et c'est celle-là que je photographie.",
    series: [
      {
        slug: "gratins-rates",
        title: "Gratins ratés",
        description: "Brûlés, crus au milieu, ou les deux à la fois. Le gratin parfait reste une légende.",
        query: "gratin",
        tiers: ["Cramé", "Pas cuit", "Mangeable", "Délicieux", "Gratin parfait"],
        photos: [
          [["Gratin carbonisé", "burnt food"], ["Plat collé au fond", "baking dish"], ["Croûte de béton", "crust"], ["Gratin qui a débordé", "oven spill"], ["Fumée dans la cuisine", "smoke kitchen"], ["Alarme incendie", "smoke detector"]],
          [["Pommes de terre croquantes (pas exprès)", "sliced potatoes"], ["Béchamel en grumeaux", "béchamel sauce"], ["Fromage pas fondu", "grated cheese"], ["Gratin de courgettes aqueux", "zucchini"]],
          [["Gratin dauphinois honnête", "gratin dauphinois"], ["Lasagnes un peu sèches", "lasagna"], ["Hachis parmentier", "shepherd's pie"]],
          [["Tartiflette", "tartiflette"], ["Gratin de macaronis", "macaroni and cheese"]],
          [["Le gratin parfait", "potato gratin"]],
        ],
        bonus: ["Le gratin de mamie (imbattable)", "casserole dish"],
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "baguettes-de-france",
        title: "Baguettes de France",
        description: "Pas assez cuite, bien cuite, et le croûton qu'on mange en rentrant de la boulangerie.",
        query: "baguette",
        tiers: ["Pas cuite", "Bien cuite", "Tradition", "Croûton", "Baguette d'or"],
        photos: [
          [["Baguette pâle", "baguette"], ["Baguette sous le bras", "man with baguette"], ["Baguette rassise", "stale bread"], ["Baguette dans le sac de courses", "bread bag"], ["Baguette coupée en quatre", "sliced baguette"]],
          [["Baguette bien dorée", "french bread"], ["Ficelle", "ficelle bread"], ["Pain de campagne", "country bread"], ["Vitrine de boulangerie", "boulangerie"]],
          [["Baguette tradition", "baguette tradition"], ["Four à pain", "bread oven"], ["Fournil à 4 h du matin", "baker"]],
          [["Le croûton du retour", "bread crust"], ["Épi de blé", "pain d'épi"]],
          [["La baguette d'or du concours", "Grand Prix de la baguette"]],
        ],
        steep: 0.32,
        cases: [BUDGET, STANDARD, SANS_FILET],
      },
    ],
  },
  {
    handle: "chat_de_gouttiere",
    displayName: "Chat de gouttière",
    bio: "Je photographie les chats du quartier. Ils me méprisent tous, c'est notre accord.",
    series: [
      {
        slug: "chats-qui-jugent",
        title: "Chats qui jugent",
        description: "Ils vous regardent. Ils vous jugent. Ils ont raison.",
        query: "cat staring",
        tiers: ["Indifférent", "Blasé", "Méprisant", "Juge suprême", "Chat cosmique", "Chat de Schrödinger"],
        photos: [
          [["Chat sur le canapé", "cat on sofa"], ["Chat qui dort", "sleeping cat"], ["Chat dans la fenêtre", "cat window"], ["Chat tigré", "tabby cat"], ["Chat sur le clavier", "cat keyboard"], ["Chat noir", "black cat"], ["Chat roulé en boule", "cat curled up"]],
          [["Chat qui bâille", "cat yawning"], ["Chat sur le frigo", "cat on refrigerator"], ["Chat qui fixe le mur", "cat staring"], ["Chat persan", "Persian cat"], ["Chat dans le lavabo", "cat in sink"]],
          [["Chat qui pousse un verre", "cat glass"], ["Chat grincheux", "grumpy cat"], ["Chat sphynx", "Sphynx cat"], ["Chat au regard noir", "cat glare"]],
          [["Chat en majesté", "Maine Coon"], ["Chat sur le trône", "cat throne"]],
          [["Chat cosmique", "cat galaxy"], ["Chat aux yeux vairons", "odd-eyed cat"]],
          [["Le chat de Schrödinger (peut-être)", "cat in box"]],
        ],
        bonus: ["Chat qui a fait tomber le sapin", "cat christmas tree"],
        steep: 0.27,
        cases: [STANDARD, MARATHON, SANS_FILET],
      },
      {
        slug: "chats-dans-des-cartons",
        title: "Chats dans des cartons",
        description: "If it fits, I sits. Le carton coûte 0 €, le jouet à 40 € reste dans son emballage.",
        query: "cat in box",
        tiers: ["Carton", "Boîte à chaussures", "Valise", "Bocal"],
        photos: [
          [["Chat dans un carton Amazon", "cat cardboard box"], ["Chat dans un panier", "cat basket"], ["Chat dans un sac", "cat in bag"], ["Chat dans un tiroir", "cat drawer"], ["Chat dans le linge", "cat laundry"]],
          [["Chat dans une boîte à chaussures", "cat shoe box"], ["Chat dans un saladier", "cat bowl"], ["Chat dans un pot de fleurs", "cat flower pot"]],
          [["Chat dans la valise", "cat suitcase"], ["Chat dans la machine à laver (éteinte)", "cat washing machine"]],
          [["Chat dans un bocal", "cat in jar"]],
        ],
        cases: [BUDGET, STANDARD, PREMIUM],
      },
    ],
  },
  {
    handle: "garage_dede",
    displayName: "Garage Dédé",
    bio: "Mécanicien depuis 1979. Je répare tout, sauf les voitures récentes.",
    series: [
      {
        slug: "voitures-de-campagne",
        title: "Voitures de campagne",
        description: "Elles ont 400 000 km, une portière d'une autre couleur et démarrent au quart de tour. Enfin, souvent.",
        query: "old car",
        tiers: ["Épave", "Diesel", "Youngtimer", "Collection", "Introuvable"],
        photos: [
          [["Épave dans le champ", "abandoned car field"], ["Voiture sur cales", "car on blocks"], ["Portière dépareillée", "rusty car"], ["Voiture sans permis", "microcar"], ["Break familial", "station wagon"], ["Voiture de l'auto-école", "driving school car"]],
          [["Renault 4", "Renault 4"], ["Peugeot 205", "Peugeot 205"], ["Citroën 2CV", "Citroen 2CV"], ["Fourgonnette de boulanger", "Citroen H Van"]],
          [["Renault 5 Turbo", "Renault 5 Turbo"], ["Citroën DS", "Citroen DS"], ["Peugeot 504", "Peugeot 504"]],
          [["Alpine A110", "Alpine A110"], ["Coccinelle restaurée", "Volkswagen Beetle"]],
          [["La Bugatti de la grange", "Bugatti barn find"]],
        ],
        bonus: ["Dédé sous le capot", "car mechanic"],
        cases: [STANDARD, PREMIUM, { name: "Contrôle technique", price: 399, boost: 1.4, softStart: 50, hard: 65, rareEvery: 6 }],
      },
      {
        slug: "tracteurs",
        title: "Tracteurs",
        description: "Rouges, verts, oranges. Et celui de 1952 qui marche encore mieux que les neufs.",
        query: "tractor",
        tiers: ["Motoculteur", "Tracteur", "Moissonneuse", "Vieux Lanz", "Tracteur en or"],
        photos: [
          [["Motoculteur", "two-wheel tractor"], ["Tondeuse autoportée", "riding mower"], ["Tracteur dans la boue", "tractor mud"], ["Remorque à foin", "hay wagon"], ["Tracteur sur la route", "tractor road"]],
          [["Tracteur rouge", "red tractor"], ["Tracteur vert", "John Deere tractor"], ["Tracteur au labour", "plowing"], ["Botteleuse", "baler"]],
          [["Moissonneuse-batteuse", "combine harvester"], ["Ensileuse", "forage harvester"]],
          [["Lanz Bulldog", "Lanz Bulldog"], ["Petit gris Ferguson", "Ferguson TE20"]],
          [["Le tracteur du comice agricole", "tractor show"]],
        ],
        steep: 0.3,
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "astro_amateur",
    displayName: "Astronome amateur",
    bio: "Un télescope d'occasion, un balcon en ville, et beaucoup de nuages. Mais quand ça s'ouvre…",
    series: [
      {
        slug: "systeme-solaire",
        title: "Système solaire",
        description: "Huit planètes, quelques lunes, et Pluton, qu'on n'a jamais vraiment oubliée.",
        query: "planet",
        tiers: ["Astéroïde", "Lune", "Planète", "Géante gazeuse", "Soleil", "Comète", "Pluton"],
        photos: [
          [["Astéroïde quelconque", "asteroid"], ["Ceinture d'astéroïdes", "asteroid belt"], ["Cratère lunaire", "lunar crater"], ["Météore", "meteor"], ["Poussière d'étoile", "cosmic dust"], ["Météorite au musée", "meteorite"], ["Lune gibbeuse", "gibbous moon"]],
          [["Pleine lune", "full moon"], ["Phobos", "Phobos moon"], ["Europe", "Europa moon"], ["Io", "Io moon"], ["Titan", "Titan moon"]],
          [["Mars", "Mars planet"], ["Vénus", "Venus planet"], ["Mercure", "Mercury planet"], ["La Terre vue de la Lune", "Earthrise"]],
          [["Jupiter", "Jupiter"], ["Saturne", "Saturn"], ["Neptune", "Neptune planet"]],
          [["Éruption solaire", "solar flare"], ["Éclipse totale", "total solar eclipse"]],
          [["Comète de Halley", "Halley's Comet"]],
          [["Pluton (toujours une planète dans nos cœurs)", "Pluto New Horizons"]],
        ],
        bonus: ["Pale Blue Dot", "Pale Blue Dot"],
        steep: 0.24,
        cases: [MARATHON, PREMIUM, SANS_FILET, ABYSSE],
      },
      {
        slug: "ciel-profond",
        title: "Ciel profond",
        description: "Nébuleuses, galaxies et amas. Il a fallu 400 heures de pose. Et un ciel sans nuages.",
        query: "nebula",
        tiers: ["Amas", "Nébuleuse", "Galaxie", "Trou noir"],
        photos: [
          [["Les Pléiades", "Pleiades"], ["Amas globulaire", "globular cluster"], ["Voie lactée", "Milky Way"], ["Étoile double", "double star"], ["Amas de la Ruche", "Beehive Cluster"]],
          [["Nébuleuse d'Orion", "Orion Nebula"], ["Nébuleuse de la Tête de cheval", "Horsehead Nebula"], ["Piliers de la création", "Pillars of Creation"], ["Nébuleuse du Crabe", "Crab Nebula"]],
          [["Galaxie d'Andromède", "Andromeda Galaxy"], ["Galaxie du Tourbillon", "Whirlpool Galaxy"]],
          [["Le trou noir de M87", "M87 black hole"]],
        ],
        cases: [STANDARD, BUDGET],
      },
    ],
  },
  {
    handle: "musee_du_caillou",
    displayName: "Musée du caillou",
    bio: "Conservateur bénévole d'une collection de 12 000 cailloux. Entrée libre, sortie aussi.",
    series: [
      {
        slug: "cailloux-remarquables",
        title: "Cailloux remarquables",
        description: "Ramassés sur la plage, au bord du chemin, ou dans la chaussure. Chacun a sa personnalité.",
        query: "pebbles",
        tiers: ["Gravier", "Galet", "Caillou plat", "Caillou en forme de cœur"],
        photos: [
          [["Gravier de l'allée", "gravel"], ["Caillou dans la chaussure", "small stone"], ["Tas de cailloux", "pile of stones"], ["Caillou mouillé", "wet pebble"], ["Caillou gris", "grey stone"]],
          [["Galet de Normandie", "pebble beach"], ["Galet rayé", "striped pebble"], ["Pierre empilée", "stacked stones"], ["Caillou peint", "painted rock"]],
          [["Le caillou parfait pour les ricochets", "skipping stone"], ["Pierre à trou", "hag stone"]],
          [["Le caillou en forme de cœur", "heart shaped stone"]],
        ],
        cases: [BUDGET, STANDARD],
      },
      {
        slug: "mineraux-qui-brillent",
        title: "Minéraux qui brillent",
        description: "Du quartz de boutique de souvenirs au diamant brut. Le dernier, on ne l'a jamais trouvé.",
        query: "mineral crystal",
        tiers: ["Quartz", "Améthyste", "Pyrite", "Opale", "Émeraude", "Rubis", "Diamant"],
        photos: [
          [["Quartz de la boutique souvenir", "quartz crystal"], ["Géode coupée", "geode"], ["Mica feuilleté", "mica"], ["Calcite", "calcite"], ["Feldspath", "feldspar"], ["Halite", "halite"], ["Gypse", "gypsum crystal"], ["Fluorine", "fluorite"]],
          [["Améthyste violette", "amethyst"], ["Citrine", "citrine"], ["Quartz rose", "rose quartz"], ["Agate", "agate"], ["Malachite", "malachite"]],
          [["Pyrite (l'or des fous)", "pyrite"], ["Bismuth", "bismuth crystal"], ["Azurite", "azurite"], ["Labradorite", "labradorite"]],
          [["Opale de feu", "fire opal"], ["Turquoise", "turquoise mineral"], ["Lapis-lazuli", "lapis lazuli"]],
          [["Émeraude brute", "emerald crystal"], ["Saphir", "sapphire"]],
          [["Rubis", "ruby mineral"]],
          [["Le diamant brut", "rough diamond"]],
        ],
        bonus: ["La pépite d'or", "gold nugget"],
        steep: 0.2,
        cases: [MARATHON, SANS_FILET, ABYSSE, { name: "Filon", price: 599, bundle: 4990, boost: 1.5, softStart: 120, hard: 160, rareEvery: 6 }],
      },
    ],
  },
  {
    handle: "fromager_fou",
    displayName: "Fromager fou",
    bio: "Un fromage par jour depuis 1998. Il en reste encore 600 à goûter.",
    series: [
      {
        slug: "fromages-qui-sentent",
        title: "Fromages qui sentent",
        description: "Classés par puissance olfactive. Le dernier niveau est interdit dans les transports en commun.",
        query: "cheese",
        tiers: ["Doux", "Fruité", "Corsé", "Puissant", "Interdit dans le métro", "Arme chimique"],
        photos: [
          [["Emmental troué", "Emmental"], ["Comté jeune", "Comté cheese"], ["Fromage blanc", "fromage blanc"], ["Mozzarella", "mozzarella"], ["Babybel", "Babybel"], ["Raclette", "raclette cheese"]],
          [["Brie de Meaux", "Brie de Meaux"], ["Camembert", "Camembert"], ["Saint-Nectaire", "Saint-Nectaire"], ["Tomme de Savoie", "Tomme de Savoie"], ["Reblochon", "Reblochon"]],
          [["Roquefort", "Roquefort"], ["Munster", "Munster cheese"], ["Pont-l'Évêque", "Pont-l'Évêque cheese"], ["Bleu d'Auvergne", "Bleu d'Auvergne"]],
          [["Maroilles", "Maroilles"], ["Époisses", "Époisses"]],
          [["Vieux-Boulogne", "Vieux-Boulogne"]],
          [["Casu marzu", "Casu marzu"]],
        ],
        bonus: ["Le plateau de fromages du dimanche", "cheese platter"],
        steep: 0.28,
        cases: [STANDARD, MARATHON, { name: "Plateau", price: 449, boost: 1.4, softStart: 100, hard: 140, rareEvery: 6 }],
      },
      {
        slug: "tour-de-france-des-fromages",
        title: "Tour de France des fromages",
        description: "Une région, un fromage. Ou dix. La France en compte plus de mille.",
        query: "french cheese",
        tiers: ["Supermarché", "Marché", "Fromagerie", "AOP"],
        photos: [
          [["Rayon fromages du supermarché", "cheese supermarket"], ["Fromage râpé en sachet", "shredded cheese"], ["Fromage à tartiner", "cream cheese"], ["Croque-monsieur", "croque monsieur"], ["Fondue savoyarde", "cheese fondue"]],
          [["Étal du marché", "cheese market stall"], ["Chèvre cendré", "goat cheese"], ["Cantal", "Cantal cheese"], ["Morbier", "Morbier"]],
          [["Cave d'affinage", "cheese cave"], ["Meules de comté", "cheese wheels"]],
          [["Beaufort d'alpage", "Beaufort cheese"]],
        ],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "ronds_points_fr",
    displayName: "Ronds-points de France",
    bio: "Le patrimoine français le plus sous-estimé. 30 000 ronds-points, 30 000 chefs-d'œuvre.",
    series: [
      {
        slug: "ronds-points-decores",
        title: "Ronds-points décorés",
        description: "Une vache géante, un bateau, une sculpture abstraite à 200 000 €. Chaque commune a son trésor.",
        query: "roundabout",
        tiers: ["Pelouse", "Massif de fleurs", "Sculpture", "Œuvre d'art", "Monument", "Rond-point légendaire"],
        photos: [
          [["Rond-point en gazon", "roundabout grass"], ["Rond-point avec un arbre", "roundabout tree"], ["Mini rond-point peint", "mini roundabout"], ["Rond-point de zone commerciale", "roundabout shopping"], ["Rond-point la nuit", "roundabout night"], ["Rond-point vu du ciel", "roundabout aerial"]],
          [["Rond-point fleuri", "roundabout flowers"], ["Rond-point aux lavandes", "lavender"], ["Rond-point jardiné", "roundabout garden"], ["Rond-point à cailloux blancs", "roundabout stones"]],
          [["Rond-point à la vache", "cow sculpture"], ["Rond-point au bateau", "boat roundabout"], ["Rond-point à l'avion", "airplane monument"]],
          [["Rond-point sculpture géante", "roundabout sculpture"], ["Rond-point fontaine", "roundabout fountain"]],
          [["L'Arc de Triomphe (le plus grand rond-point)", "Arc de Triomphe roundabout"]],
          [["Le Magic Roundabout de Swindon", "Magic Roundabout Swindon"]],
        ],
        steep: 0.27,
        cases: [STANDARD, SANS_FILET, MARATHON],
      },
      {
        slug: "panneaux-absurdes",
        title: "Panneaux absurdes",
        description: "Des panneaux qui ne servent à rien, se contredisent ou indiquent des villages au nom improbable.",
        query: "road sign",
        tiers: ["Banal", "Bizarre", "Absurde", "Inexplicable"],
        photos: [
          [["Panneau rouillé", "rusty road sign"], ["Panneau tagué", "graffiti sign"], ["Panneau penché", "leaning sign"], ["Forêt de panneaux", "many road signs"], ["Panneau de chantier oublié", "road works sign"]],
          [["Panneau attention vaches", "cattle warning sign"], ["Panneau attention canards", "duck crossing sign"], ["Panneau sens interdit dans les deux sens", "no entry sign"]],
          [["Panneau de village au nom improbable", "town sign France"], ["Panneau attention kangourous", "kangaroo sign"]],
          [["Le panneau qui indique nulle part", "signpost middle of nowhere"]],
        ],
        cases: [BUDGET, STANDARD, PREMIUM],
      },
    ],
  },
];

/**
 * Content added to the collections above after their first release: `extra` photos (numbered after the others, see
 * numberedPhotos) and new drops. A collection already in the database receives only what it lacks (see syncSeries).
 */
const DEMO_ADDITIONS: Record<string, { extra?: PhotoSpec[][]; cases?: CaseSpec[] }> = {
  "chaises-de-caractere": {
    extra: [
      [["Chaise de camping qui pince les doigts", "camping chair"], ["Chaise haute de bébé", "high chair"], ["Chaise de salle d'attente", "waiting room chairs"]],
      [["Chaise de bistrot", "bistro chair"], ["Chaise en rotin", "wicker chair"]],
      [["Fauteuil de barbier", "barber chair"]],
    ],
    cases: [{ name: "Brocante", price: 249, boost: 1.2 }],
  },
  "tables-qui-ont-vecu": {
    extra: [
      [["Table de jardin rouillée", "rusty garden table"], ["Table à langer", "changing table"]],
      [["Table d'établi", "workbench"], ["Table de mixage", "mixing console"]],
      [["Table de chevet de l'hôtel", "hotel room"]],
    ],
  },
  "lampes-de-chevet": {
    extra: [
      [["Lampe de poche sans piles", "flashlight"], ["Lampe à pince", "clamp lamp"], ["Bougie d'anniversaire", "birthday candle"]],
      [["Lampe en sel de l'Himalaya", "salt lamp"], ["Lampe de lecture", "reading lamp"]],
      [["Lampe à UV du salon de manucure", "ultraviolet lamp"]],
      [["Lampe en néon rose", "neon sign"]],
    ],
  },
  "canapes-defonces": {
    extra: [
      [["Canapé en cuir craquelé", "worn leather sofa"], ["Canapé plein de miettes", "living room couch"]],
      [["Canapé modulable impossible à monter", "modular sofa"], ["Banquette de train", "train seat"]],
      [["Divan de psychanalyste", "psychoanalysis couch"]],
    ],
    cases: [{ name: "Déménagement", price: 149, bundle: 1190, boost: 0.9 }],
  },
  "sommets-moyens": {
    extra: [
      [["Marmotte qui siffle", "alpine marmot"], ["Bâtons de marche perdus", "trekking poles"], ["Gourde vide", "water bottle hiking"]],
      [["Lac d'altitude gelé", "frozen mountain lake"], ["Télésiège à l'arrêt", "chairlift"]],
      [["Glacier qui recule", "glacier"]],
    ],
    cases: [{ name: "Bivouac", price: 149, bundle: 1190, boost: 0.9 }],
  },
  "chaussettes-de-rando": {
    extra: [
      [["Chaussette qui sèche sur le sac", "laundry drying"], ["Chaussette dépareillée", "mismatched socks"]],
      [["Chaussette de ski", "ski socks"]],
      [["Chaussette en alpaga", "alpaca wool"]],
    ],
  },
  "refuges-perdus": {
    extra: [
      [["Poêle à bois qui enfume", "wood stove"], ["Réserve de bois", "firewood pile"]],
      [["Table d'hôte du refuge", "mountain hut dining room"], ["Coucher de soleil depuis le dortoir", "mountain hut sunset"]],
      [["Hélico du ravitaillement", "helicopter mountain hut"]],
    ],
  },
  "boussoles-et-cartes": {
    extra: [
      [["Carte routière jamais repliée", "road map"], ["Plan du métro", "metro map"]],
      [["Rose des vents", "compass rose"], ["Jumelles de randonnée", "binoculars"]],
      [["Astrolabe", "astrolabe"]],
    ],
  },
  "bonnets-de-bain": {
    extra: [
      [["Bonnet à oreilles de chat", "novelty swim cap"], ["Bonnet qui tire les cheveux", "swimmer"]],
      [["Bonnet de water-polo", "water polo cap"]],
      [["Bonnet de nage synchronisée", "synchronized swimming"]],
    ],
  },
  "frites-de-piscine": {
    extra: [
      [["Frite oubliée au soleil", "pool float sun"], ["Frite qui flotte seule", "swimming pool water"]],
      [["Frite transformée en épée", "foam sword"]],
      [["Frite arc-en-ciel", "colorful pool noodles"]],
    ],
  },
  "canards-en-plastique": {
    extra: [
      [["Canard dans la machine à laver", "rubber duck washing"], ["Canard débugger du développeur", "rubber duck debugging"]],
      [["Canard licorne", "unicorn rubber duck"], ["Canard de course", "rubber duck race"]],
      [["Canard en vacances", "inflatable duck pool"]],
      [["Canard de la régate de Bâle", "rubber duck regatta"]],
    ],
    cases: [{ name: "Bain moussant", price: 299, boost: 1.3, softStart: 150, hard: 200, rareEvery: 8 }],
  },
  "lunettes-de-piscine": {
    extra: [
      [["Lunettes à la ficelle cassée", "broken goggles"], ["Lunettes sur le front", "swimmer goggles forehead"]],
      [["Lunettes de nage en eau libre", "open water swimming"]],
      [["Lunettes de plongée vintage", "vintage diving mask"]],
    ],
  },
  "ecrans-bleus": {
    extra: [
      [["Barre de progression bloquée à 99 %", "progress bar"], ["Imprimante en bourrage", "printer paper jam"], ["Mot de passe expiré", "password"]],
      [["Écran bleu sur le distributeur de billets", "ATM error"], ["Écran noir du vidéoprojecteur", "projector"]],
      [["Écran bleu au stade", "stadium screen"]],
    ],
    cases: [{ name: "Patch Tuesday", price: 249, boost: 1.2 }],
  },
  "cimetiere-google": {
    extra: [
      [["Google Hangouts", "video call"], ["Google Answers", "question mark"]],
      [["Google Video", "video camera"], ["iGoogle", "web portal"]],
      [["Google Lively", "virtual world"]],
    ],
  },
  "cables-emmeles": {
    extra: [
      [["Câble de chargeur effiloché", "frayed cable"], ["Prise Péritel tordue", "plug"], ["Câble de manette trop court", "game controller cable"]],
      [["Câble FireWire", "FireWire"], ["Câble de modem 56k", "dial-up modem"]],
      [["Patch panel arc-en-ciel", "patch panel"]],
    ],
  },
  "machines-a-cafe": {
    extra: [
      [["Sucre en morceaux volé", "sugar cubes"], ["Mug fendu", "chipped mug"]],
      [["Machine à thé que personne n'utilise", "tea bags"], ["Moulin à café manuel", "coffee grinder"]],
      [["Siphon à café", "vacuum coffee maker"]],
    ],
  },
  "nuages-en-forme-de": {
    extra: [
      [["Nuage en forme de mouton", "fair weather clouds"], ["Nuage en forme de point d'interrogation", "wispy clouds"]],
      [["Nuage en forme de champignon", "cloud mushroom shape"], ["Nuage en forme de cœur", "heart shaped cloud"]],
      [["Mammatus", "mammatus clouds"]],
    ],
  },
  "meteo-du-lundi": {
    extra: [
      [["Chaussure trempée", "wet shoes"], ["Essuie-glace qui couine", "windshield wiper"]],
      [["Grêle sur la voiture", "hail"]],
      [["Tornade au loin", "tornado"]],
    ],
  },
  "aurores-et-phenomenes": {
    extra: [
      [["Lune rousse", "blood moon"], ["Vénus au crépuscule", "Venus evening sky"]],
      [["Arc-en-ciel de brume", "fog bow"], ["Irisation des nuages", "cloud iridescence"]],
      [["Éclair en boule", "ball lightning"]],
    ],
  },
  "couchers-de-soleil": {
    extra: [
      [["Coucher de soleil derrière les éoliennes", "wind turbines sunset"], ["Coucher de soleil depuis le train", "train window sunset"]],
      [["Coucher de soleil sur le lac", "lake sunset"]],
      [["Coucher de soleil dans le désert", "desert sunset"]],
    ],
    cases: [{ name: "Heure dorée", price: 249, boost: 1.2 }],
  },
  "pigeons-de-paris": {
    extra: [
      [["Pigeon sur le rebord de la fenêtre", "pigeon windowsill"], ["Pigeon qui roucoule", "pigeon cooing"], ["Pigeon dans une flaque", "pigeon bathing"]],
      [["Pigeon au Sacré-Cœur", "pigeons Montmartre"], ["Pigeon dans la gare", "pigeon train station"]],
      [["Pigeon paon", "fantail pigeon"]],
    ],
    cases: [{ name: "Place du Tertre", price: 349, boost: 1.3 }],
  },
  "goelands-agressifs": {
    extra: [
      [["Goéland sur le toit de la voiture", "gull on car"], ["Goéland sur la jetée", "gull pier"]],
      [["Goéland qui ouvre une poubelle", "gull rubbish bin"]],
      [["Goéland qui vole une crêpe", "gull stealing"]],
    ],
  },
  "ecureuils-effrontes": {
    extra: [
      [["Écureuil sur la clôture", "squirrel fence"], ["Écureuil qui fait la sieste", "sleeping squirrel"]],
      [["Écureuil et pomme de pin", "squirrel pine cone"]],
      [["Écureuil sur la balançoire", "squirrel swing"]],
    ],
  },
  "corneilles-geniales": {
    extra: [
      [["Corneille sur la poubelle", "crow garbage"], ["Corneille qui se baigne", "crow bathing"]],
      [["Corneille qui casse une noix sur la route", "crow cracking nut"]],
      [["Pie sur le dos d'un mouton", "magpie on sheep"]],
    ],
  },
  "pulls-de-noel-moches": {
    extra: [
      [["Pull à motif sapin pixelisé", "knitted sweater pattern"], ["Pull à col roulé qui gratte", "turtleneck sweater"]],
      [["Pull en forme de cadeau", "christmas present"], ["Pull à pompon nez rouge", "red nose"]],
      [["Pull à LED qui clignote faux", "led lights"]],
    ],
  },
  "pelotes-de-laine": {
    extra: [
      [["Pelote de coton", "cotton yarn"], ["Crochet perdu", "crochet hook"]],
      [["Pelote de laine mérinos", "merino sheep"]],
      [["Angora tout doux", "angora rabbit"]],
    ],
  },
  "gratins-rates": {
    extra: [
      [["Gratin tombé par terre", "dropped food"], ["Plat qui a éclaté au four", "broken dish"]],
      [["Gratin de chou-fleur fade", "cauliflower gratin"]],
      [["Gratin de crozets", "crozets"]],
    ],
  },
  "baguettes-de-france": {
    extra: [
      [["Baguette écrasée dans le sac", "squashed bread"], ["Baguette de supermarché", "supermarket bread"]],
      [["Baguette aux céréales", "multigrain bread"]],
      [["Pétrin de boulanger", "dough kneading"]],
    ],
  },
  "chats-qui-jugent": {
    extra: [
      [["Chat sur le radiateur", "cat on radiator"], ["Chat dans le panier à linge", "cat in laundry basket"]],
      [["Chat qui regarde la pluie", "cat watching rain"], ["Chat siamois", "Siamese cat"]],
      [["Chat devant la gamelle vide", "cat food bowl"]],
    ],
  },
  "chats-dans-des-cartons": {
    extra: [
      [["Chat dans un sac de courses", "cat in paper bag"], ["Chat dans un bonnet", "cat in hat"]],
      [["Chat dans une boîte à pizza", "cat pizza box"]],
      [["Chat dans le carton du déménagement", "cat moving box"]],
    ],
    cases: [{ name: "Livraison express", price: 249, boost: 1.2 }],
  },
  "voitures-de-campagne": {
    extra: [
      [["Voiture couverte de fientes", "dirty car"], ["Voiture avec un pare-chocs scotché", "damaged bumper"]],
      [["Renault Espace", "Renault Espace"], ["Citroën Méhari", "Citroen Mehari"]],
      [["Simca 1000", "Simca 1000"]],
    ],
  },
  tracteurs: {
    extra: [
      [["Tracteur tondeuse cassée", "lawn tractor"], ["Bottes de foin rondes", "hay bales"]],
      [["Tracteur orange", "orange tractor"]],
      [["Vendangeuse", "grape harvester"]],
    ],
    cases: [{ name: "Comice agricole", price: 299, boost: 1.25 }],
  },
  "systeme-solaire": {
    extra: [
      [["Lune en plein jour", "moon daytime"], ["Croissant de lune", "crescent moon"]],
      [["Ganymède", "Ganymede moon"], ["Encelade", "Enceladus"]],
      [["Uranus", "Uranus planet"]],
    ],
  },
  "ciel-profond": {
    extra: [
      [["Amas de la Crèche", "open star cluster"], ["Étoile variable", "variable star"]],
      [["Nébuleuse de la Lyre", "Ring Nebula"], ["Nébuleuse de l'Œil de chat", "Cat's Eye Nebula"]],
      [["Galaxie du Sombrero", "Sombrero Galaxy"]],
    ],
  },
  "cailloux-remarquables": {
    extra: [
      [["Caillou de la cour de récré", "schoolyard gravel"], ["Silex", "flint"]],
      [["Galet de rivière", "river stones"], ["Pierre ponce", "pumice"]],
      [["Caillou qui ressemble à une patate", "potato shaped rock"]],
    ],
  },
  "mineraux-qui-brillent": {
    extra: [
      [["Obsidienne", "obsidian"], ["Talc", "talc mineral"]],
      [["Œil-de-tigre", "tiger's eye"], ["Jaspe", "jasper"]],
      [["Galène", "galena"]],
    ],
  },
  "fromages-qui-sentent": {
    extra: [
      [["Gouda", "Gouda cheese"], ["Fromage à raclette fondu", "raclette"]],
      [["Abondance", "Abondance cheese"], ["Ossau-iraty", "Ossau-Iraty"]],
      [["Fourme d'Ambert", "Fourme d'Ambert"]],
    ],
  },
  "tour-de-france-des-fromages": {
    extra: [
      [["Coulommiers", "Coulommiers cheese"], ["Fromage en tranches", "cheese slices"]],
      [["Mimolette", "Mimolette"], ["Langres", "Langres cheese"]],
      [["Comté 36 mois", "aged Comté"]],
    ],
    cases: [{ name: "Marché du dimanche", price: 249, boost: 1.2 }],
  },
  "ronds-points-decores": {
    extra: [
      [["Rond-point en travaux", "roadworks roundabout"], ["Rond-point sous la neige", "snowy roundabout"]],
      [["Rond-point aux tournesols", "sunflowers"]],
      [["Rond-point à la tour Eiffel miniature", "Eiffel Tower replica"]],
    ],
  },
  "panneaux-absurdes": {
    extra: [
      [["Panneau caché par un arbre", "sign hidden by tree"], ["Panneau à l'envers", "upside down sign"]],
      [["Panneau attention grenouilles", "frog crossing sign"]],
      [["Panneau de limitation à 7 km/h", "speed limit sign"]],
    ],
  },
};

/** Creators added after the first ones: same rules, each with a free subscription and a streak goal (see DEMO_PERKS). */
const NEW_CREATORS: CreatorSpec[] = [
  {
    handle: "jardinier_du_dimanche",
    displayName: "Jardinier du dimanche",
    bio: "Un potager de 12 m², trois limaces apprivoisées et des légumes qu'aucun supermarché n'accepterait.",
    series: [
      {
        slug: "legumes-difformes",
        title: "Légumes difformes",
        description: "Carottes à trois jambes, tomates à nez et la citrouille record. Tout est bio, rien n'est droit.",
        query: "vegetable garden",
        tiers: ["Tordu", "Biscornu", "Monstrueux", "Prix du comice", "Citrouille record"],
        photos: [
          [["Carotte à deux jambes", "forked carrot"], ["Tomate fendue", "cracked tomato"], ["Courgette oubliée", "giant zucchini"], ["Radis creux", "radish"], ["Salade montée en graine", "bolted lettuce"], ["Pomme de terre germée", "sprouting potato"]],
          [["Tomate avec un nez", "heirloom tomato"], ["Concombre en spirale", "curly cucumber"], ["Poivron à quatre lobes", "bell pepper"], ["Aubergine qui boude", "eggplant"]],
          [["Chou géant", "giant cabbage"], ["Betterave énorme", "beetroot"], ["Céleri-rave poilu", "celeriac"]],
          [["Le potiron du comice", "agricultural show vegetables"], ["Courge en col de cygne", "gourd"]],
          [["La citrouille record", "giant pumpkin"]],
        ],
        bonus: ["La limace championne", "garden slug"],
        cases: [STANDARD, PREMIUM, BUDGET],
      },
      {
        slug: "nains-de-jardin",
        title: "Nains de jardin",
        description: "Ils gardent les rosiers jour et nuit. Certains ont fait le tour du monde sans prévenir.",
        query: "garden gnome",
        tiers: ["Ébréché", "Repeint", "Collector", "Nain voyageur"],
        photos: [
          [["Nain au bonnet décoloré", "garden gnome"], ["Nain sans nez", "broken garden gnome"], ["Nain couvert de mousse", "moss statue"], ["Nain qui pêche", "fishing gnome"], ["Nain tombé dans la pelouse", "garden ornament"]],
          [["Nain à la brouette", "gnome wheelbarrow"], ["Nain qui lit", "garden statue reading"], ["Nain en armée", "garden gnomes group"]],
          [["Nain en céramique d'époque", "antique garden gnome"], ["Nain champignon", "toadstool garden"]],
          [["Le nain qui a fait le tour du monde", "traveling gnome"]],
        ],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "bibliothecaire_ninja",
    displayName: "Bibliothécaire ninja",
    bio: "Je retrouve tous les livres non rendus. Tous. Même le vôtre, de 2009.",
    series: [
      {
        slug: "livres-jamais-rendus",
        title: "Livres jamais rendus",
        description: "Retards de 3 jours ou de 40 ans : chaque livre a fini par revenir. Sauf un.",
        query: "old books",
        tiers: ["Poche", "Broché", "Relié", "Édition originale", "Incunable", "Manuscrit perdu"],
        photos: [
          [["Livre de poche corné", "paperback book"], ["Livre avec une tache de café", "coffee stained book"], ["Dictionnaire sans couverture", "dictionary"], ["Livre de recettes collant", "cookbook"], ["Annuaire de 1998", "telephone directory"], ["BD sans les dernières pages", "comic book"]],
          [["Roman surligné partout", "highlighted book"], ["Livre dédicacé à quelqu'un d'autre", "book inscription"], ["Guide de voyage obsolète", "travel guide book"], ["Encyclopédie tome 7", "encyclopedia"]],
          [["Livre relié cuir", "leather bound book"], ["Atlas géant", "atlas"], ["Livre pop-up", "pop-up book"]],
          [["Édition originale jaunie", "first edition book"], ["Livre à la tranche dorée", "gilt edges book"]],
          [["Incunable de la réserve", "incunabula"]],
          [["Le manuscrit qu'on cherche encore", "illuminated manuscript"]],
        ],
        bonus: ["La carte de bibliothèque de 1987", "library card"],
        steep: 0.26,
        cases: [STANDARD, MARATHON, SANS_FILET],
      },
      {
        slug: "marque-pages-improvises",
        title: "Marque-pages improvisés",
        description: "Ce qu'on trouve entre les pages des livres rendus. On ne juge pas. Enfin, un peu.",
        query: "bookmark",
        tiers: ["Ticket de caisse", "Carte postale", "Chaussette", "Billet de 500"],
        photos: [
          [["Ticket de caisse", "receipt"], ["Ticket de métro", "metro ticket"], ["Post-it plié", "post-it note"], ["Trombone", "paper clip book"], ["Feuille d'arbre séchée", "dried leaf"]],
          [["Carte postale de Biarritz", "postcard"], ["Photo d'identité", "passport photo"], ["Faire-part de mariage", "wedding invitation"]],
          [["Une chaussette (propre ?)", "sock"], ["Une tranche de jambon", "ham slice"]],
          [["Le billet de 500 €", "500 euro banknote"]],
        ],
        cases: [BUDGET, STANDARD, PREMIUM],
      },
    ],
  },
  {
    handle: "velotaf_du_matin",
    displayName: "Vélotaf du matin",
    bio: "14 km par jour, beau temps comme tempête. Je collectionne les pistes cyclables qui finissent dans un mur.",
    series: [
      {
        slug: "pistes-cyclables-absurdes",
        title: "Pistes cyclables absurdes",
        description: "Elles commencent bien, puis un poteau, un arbre, un escalier. Le chef-d'œuvre mène droit dans un mur.",
        query: "bike lane",
        tiers: ["Peinture", "Trottoir", "Piège", "Chef-d'œuvre", "Dans le mur"],
        photos: [
          [["Piste cyclable effacée", "faded bike lane"], ["Piste sur le trottoir", "sidewalk bike path"], ["Piste de 4 mètres", "short bike lane"], ["Logo vélo délavé", "bicycle road marking"], ["Piste pleine de feuilles", "leaves on bike path"]],
          [["Voiture garée sur la piste", "car parked bike lane"], ["Poubelles sur la piste", "bins on bike lane"], ["Piste qui traverse un arrêt de bus", "bus stop bike lane"], ["Piste en pavés", "cobblestone road"]],
          [["Poteau au milieu de la piste", "pole in bike lane"], ["Arbre au milieu de la piste", "tree in bike lane"], ["Piste qui finit en escalier", "stairs bicycle"]],
          [["Piste en colimaçon", "spiral bicycle ramp"], ["Piste sur l'eau", "floating bike path"]],
          [["La piste qui mène dans un mur", "dead end wall"]],
        ],
        steep: 0.3,
        cases: [STANDARD, SANS_FILET, BUDGET],
      },
      {
        slug: "velos-abandonnes",
        title: "Vélos abandonnés",
        description: "Attachés à un poteau depuis 2014, sans roue avant. On les aime quand même.",
        query: "abandoned bicycle",
        tiers: ["Épave", "Rouillé", "Vintage", "Collector"],
        photos: [
          [["Vélo sans roue avant", "bicycle missing wheel"], ["Vélo dans le canal", "bicycle in canal"], ["Cadre seul attaché", "bicycle frame locked"], ["Vélo tordu", "bent bicycle wheel"], ["Selle volée", "bicycle without saddle"]],
          [["Vélo rouillé contre la grille", "rusty bicycle"], ["BMX des années 90", "BMX"], ["Vélo couvert de lierre", "bicycle ivy"]],
          [["Vélo hollandais", "Dutch bicycle"], ["Vélo de course en acier", "vintage road bike"]],
          [["Le grand-bi du grenier", "penny-farthing"]],
        ],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "gardien_de_phare",
    displayName: "Gardien de phare",
    bio: "Ancien gardien de phare, aujourd'hui à la retraite au rez-de-chaussée. Les escaliers, c'est fini.",
    series: [
      {
        slug: "phares-du-bout-du-monde",
        title: "Phares du bout du monde",
        description: "Des feux de port aux enfers de la mer d'Iroise. Le dernier, aucun gardien n'y restait plus d'un mois.",
        query: "lighthouse",
        tiers: ["Feu de port", "Tourelle", "Phare de côte", "Phare en mer", "Enfer des enfers"],
        photos: [
          [["Feu vert de la jetée", "harbour light"], ["Feu rouge du port", "breakwater lighthouse"], ["Balise dans la brume", "navigation buoy"], ["Phare en plastique du minigolf", "miniature lighthouse"], ["Feu de port au coucher du soleil", "pier lighthouse sunset"]],
          [["Tourelle sur un rocher", "sea tower beacon"], ["Amer rayé", "daymark"], ["Petit phare blanc", "white lighthouse"], ["Phare à rayures", "striped lighthouse"]],
          [["Phare de falaise", "cliff lighthouse"], ["Phare dans la tempête", "lighthouse storm"], ["Lentille de Fresnel", "Fresnel lens"]],
          [["Phare de Cordouan", "Cordouan lighthouse"], ["Phare de la Jument", "La Jument lighthouse"]],
          [["Ar-Men, l'enfer des enfers", "Ar-Men lighthouse"]],
        ],
        bonus: ["Le carnet du gardien", "logbook"],
        steep: 0.3,
        cases: [STANDARD, PREMIUM, MARATHON],
      },
      {
        slug: "bouteilles-a-la-mer",
        title: "Bouteilles à la mer",
        description: "Ramassées sur la plage après chaque marée. La plupart sont vides. Pas toutes.",
        query: "message in a bottle",
        tiers: ["Vide", "Message", "Carte au trésor"],
        photos: [
          [["Bouteille vide", "bottle on beach"], ["Bouteille de soda", "plastic bottle beach"], ["Bouteille pleine de sable", "bottle sand"], ["Bouteille cassée", "sea glass"]],
          [["Message d'amour délavé", "message in a bottle"], ["Lettre d'un enfant", "handwritten letter"], ["Message en trois langues", "old letter"]],
          [["La carte au trésor", "pirate map"]],
        ],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "fossiliste_amateur",
    displayName: "Fossiliste amateur",
    bio: "Je creuse dans mon jardin depuis 15 ans. Trouvé : un os de poulet, 3 ammonites et beaucoup de patience.",
    series: [
      {
        slug: "dinosaures-en-plastique",
        title: "Dinosaures en plastique",
        description: "Du dino du paquet de céréales au T. rex grandeur nature du parc d'attractions.",
        query: "toy dinosaur",
        tiers: ["Paquet de céréales", "Figurine", "Maquette", "Squelette", "Grandeur nature", "T. rex en or"],
        photos: [
          [["Dino de céréales", "plastic dinosaur"], ["Dino sous le canapé", "toy dinosaur floor"], ["Dino en gomme", "dinosaur eraser"], ["Dino gonflable", "inflatable dinosaur"], ["Dino dans la baignoire", "bath toy dinosaur"], ["Dino sans queue", "broken toy"]],
          [["Tricératops en plastique", "triceratops toy"], ["Stégosaure du musée", "stegosaurus model"], ["Ptérodactyle suspendu", "pterosaur model"], ["Diplodocus en peluche", "dinosaur plush"]],
          [["Maquette de diplodocus", "diplodocus"], ["Dinosaure du parc à thème", "dinosaur park"], ["Diorama préhistorique", "dinosaur diorama"]],
          [["Squelette au muséum", "dinosaur skeleton"], ["Crâne de tricératops", "triceratops skull"]],
          [["Le dino grandeur nature du rond-point", "dinosaur statue"]],
          [["Le T. rex en or", "Tyrannosaurus rex"]],
        ],
        bonus: ["L'œuf de dinosaure", "dinosaur egg"],
        steep: 0.26,
        cases: [STANDARD, MARATHON, SANS_FILET],
      },
      {
        slug: "ammonites-et-compagnie",
        title: "Ammonites et compagnie",
        description: "Coquillages vieux de 200 millions d'années, dents de requin et un trilobite très fier.",
        query: "ammonite fossil",
        tiers: ["Débris", "Coquille", "Ammonite", "Trilobite"],
        photos: [
          [["Bout de coquille", "shell fragment fossil"], ["Os de poulet (fausse alerte)", "chicken bone"], ["Empreinte de feuille", "leaf fossil"], ["Corail fossile", "fossil coral"], ["Oursin fossile", "fossil sea urchin"]],
          [["Bélemnite", "belemnite"], ["Dent de requin", "fossil shark tooth"], ["Bivalve fossile", "fossil bivalve"]],
          [["Ammonite polie", "polished ammonite"], ["Ammonite géante", "giant ammonite"]],
          [["Le trilobite", "trilobite"]],
        ],
        cases: [BUDGET, STANDARD],
      },
    ],
  },
  {
    handle: "train_en_retard",
    displayName: "Train en retard",
    bio: "Abonné TER depuis 22 ans. J'ai eu le temps de photographier toutes les gares de France.",
    series: [
      {
        slug: "gares-de-campagne",
        title: "Gares de campagne",
        description: "Un quai, un banc, une horloge arrêtée. Et parfois un train, mais pas aujourd'hui.",
        query: "rural railway station",
        tiers: ["Halte", "Gare", "Gare d'époque", "Gare fantôme"],
        photos: [
          [["Abri de quai", "railway platform shelter"], ["Horloge arrêtée", "station clock"], ["Distributeur de billets en panne", "ticket machine"], ["Banc du quai", "platform bench"], ["Panneau « train supprimé »", "departure board"]],
          [["Gare de village", "village railway station"], ["Salle d'attente vide", "station waiting room"], ["Passage à niveau", "level crossing"]],
          [["Gare en brique", "historic railway station"], ["Marquise en fer forgé", "station canopy"]],
          [["La gare fantôme", "abandoned railway station"]],
        ],
        cases: [BUDGET, STANDARD],
      },
      {
        slug: "trains-de-legende",
        title: "Trains de légende",
        description: "Du TER de 7 h 12 (en retard) à l'Orient-Express. La micheline dorée n'est jamais arrivée à l'heure.",
        query: "train",
        tiers: ["TER", "Corail", "TGV", "Train de nuit", "Vapeur", "Micheline dorée"],
        photos: [
          [["TER bondé", "regional train"], ["Train de banlieue", "commuter train"], ["Autorail tagué", "graffiti train"], ["Train sous la neige", "train snow"], ["Locomotive de manœuvre", "shunting locomotive"], ["Train de marchandises interminable", "freight train"]],
          [["Voiture Corail", "Corail train"], ["Train à crémaillère", "rack railway"], ["Wagon-restaurant", "dining car"], ["Funiculaire", "funicular"]],
          [["TGV Sud-Est orange", "TGV Sud-Est"], ["TGV à grande vitesse", "TGV"], ["Train à deux étages", "double-decker train"]],
          [["Couchette du train de nuit", "sleeper train"], ["Train de nuit sous les étoiles", "night train"]],
          [["Locomotive à vapeur", "steam locomotive"]],
          [["La micheline dorée", "Micheline railcar"]],
        ],
        bonus: ["Le billet composté", "train ticket"],
        steep: 0.25,
        cases: [STANDARD, MARATHON, ABYSSE],
      },
    ],
  },
];

/** The first creators plus the new ones, with DEMO_ADDITIONS merged into their collections. */
export const DEMO_CREATORS: CreatorSpec[] = [...FIRST_CREATORS, ...NEW_CREATORS].map((c) => ({
  ...c,
  series: c.series.map((s) => {
    const add = DEMO_ADDITIONS[s.slug];
    if (!add) return s;
    return { ...s, extra: add.extra ?? s.extra, cases: [...s.cases, ...(add.cases ?? [])] };
  }),
}));

/** Collection slugs of DEMO_ADDITIONS, so a typo is caught by the tests instead of silently doing nothing. */
export const DEMO_ADDITION_SLUGS = Object.keys(DEMO_ADDITIONS);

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
  mamie_tricot: {
    plans: [
      { series: "pelotes-de-laine", caseName: "Fond de tiroir", name: "Pelote du dimanche", description: "Une pelote offerte chaque semaine, à tricoter soi-même.", price: 0, every: 7, cases: 1 },
      { series: "pulls-de-noel-moches", caseName: "Veillée de Noël", name: "Club du tricot", price: 1299, every: 30, cases: 4 },
    ],
    goals: [
      { series: "pulls-de-noel-moches", caseName: "Marathon", days: 5, cases: 2, repeat: true },
      { series: "pulls-de-noel-moches", caseName: "Abysse", days: 30, cases: 1 },
    ],
  },
  chef_rate: {
    plans: [{ series: "baguettes-de-france", caseName: "Fond de tiroir", name: "Baguette du matin", description: "Une baguette par jour. Pas garantie bien cuite.", price: 0, every: 1, cases: 1 }],
    goals: [{ series: "gratins-rates", caseName: "Standard", days: 3, cases: 1, repeat: true }],
  },
  chat_de_gouttiere: {
    plans: [
      { series: "chats-dans-des-cartons", caseName: "Fond de tiroir", name: "Croquettes gratuites", description: "Un carton offert chaque semaine. Le chat dedans aussi.", price: 0, every: 7, cases: 1 },
      { series: "chats-qui-jugent", caseName: "Marathon", name: "Serviteur du chat", price: 699, every: 14, cases: 3 },
    ],
    goals: [{ series: "chats-qui-jugent", caseName: "Standard", days: 4, cases: 2 }],
  },
  garage_dede: {
    plans: [{ series: "tracteurs", caseName: "Fond de tiroir", name: "Vidange offerte", description: "Un tracteur toutes les deux semaines, plein fait.", price: 0, every: 14, cases: 1 }],
    goals: [
      { series: "voitures-de-campagne", caseName: "Standard", days: 3, cases: 1, repeat: true },
      { series: "voitures-de-campagne", caseName: "Contrôle technique", days: 12, cases: 2 },
    ],
  },
  astro_amateur: {
    plans: [
      { series: "ciel-profond", caseName: "Fond de tiroir", name: "Nuit étoilée", description: "Une observation offerte chaque semaine, si la météo le permet.", price: 0, every: 7, cases: 1 },
      { series: "systeme-solaire", caseName: "Premium", name: "Télescope partagé", price: 1499, every: 30, cases: 3 },
    ],
    goals: [{ series: "systeme-solaire", caseName: "Marathon", days: 7, cases: 3, repeat: true }],
  },
  musee_du_caillou: {
    plans: [{ series: "cailloux-remarquables", caseName: "Fond de tiroir", name: "Caillou du jour", description: "Un caillou par jour. Tous différents (on vous le jure).", price: 0, every: 1, cases: 1 }],
    goals: [
      { series: "mineraux-qui-brillent", caseName: "Marathon", days: 5, cases: 2, repeat: true },
      { series: "mineraux-qui-brillent", caseName: "Filon", days: 21, cases: 3 },
    ],
  },
  fromager_fou: {
    plans: [
      { series: "tour-de-france-des-fromages", caseName: "Fond de tiroir", name: "Dégustation gratuite", description: "Un fromage offert chaque semaine. Prévoir du pain.", price: 0, every: 7, cases: 1 },
      { series: "fromages-qui-sentent", caseName: "Plateau", name: "Abonnement affineur", price: 999, every: 30, cases: 2 },
    ],
    goals: [{ series: "fromages-qui-sentent", caseName: "Standard", days: 6, cases: 2 }],
  },
  ronds_points_fr: {
    plans: [{ series: "panneaux-absurdes", caseName: "Fond de tiroir", name: "Tour de rond-point", description: "Un panneau offert tous les trois jours. Prenez la deuxième sortie.", price: 0, every: 3, cases: 1 }],
    goals: [{ series: "ronds-points-decores", caseName: "Standard", days: 4, cases: 1, repeat: true }],
  },
  jardinier_du_dimanche: {
    plans: [
      { series: "nains-de-jardin", caseName: "Fond de tiroir", name: "Graines gratuites", description: "Un nain offert chaque semaine. Arrosage non compris.", price: 0, every: 7, cases: 1 },
      { series: "legumes-difformes", caseName: "Premium", name: "Panier de saison", price: 899, every: 30, cases: 3 },
    ],
    goals: [{ series: "legumes-difformes", caseName: "Standard", days: 4, cases: 1, repeat: true }],
  },
  bibliothecaire_ninja: {
    plans: [{ series: "marque-pages-improvises", caseName: "Fond de tiroir", name: "Carte de lecteur", description: "Un marque-page par jour. À rendre sous trois semaines.", price: 0, every: 1, cases: 1 }],
    goals: [
      { series: "livres-jamais-rendus", caseName: "Standard", days: 3, cases: 1, repeat: true },
      { series: "livres-jamais-rendus", caseName: "Marathon", days: 14, cases: 2 },
    ],
  },
  velotaf_du_matin: {
    plans: [{ series: "velos-abandonnes", caseName: "Fond de tiroir", name: "Rustine du lundi", description: "Un vélo offert chaque semaine, roue avant non garantie.", price: 0, every: 7, cases: 1 }],
    goals: [{ series: "pistes-cyclables-absurdes", caseName: "Standard", days: 5, cases: 2, repeat: true }],
  },
  gardien_de_phare: {
    plans: [
      { series: "bouteilles-a-la-mer", caseName: "Fond de tiroir", name: "Marée du jour", description: "Une bouteille ramassée tous les deux jours.", price: 0, every: 2, cases: 1 },
      { series: "phares-du-bout-du-monde", caseName: "Premium", name: "Relève du gardien", price: 1199, every: 30, cases: 3 },
    ],
    goals: [{ series: "phares-du-bout-du-monde", caseName: "Standard", days: 7, cases: 2 }],
  },
  fossiliste_amateur: {
    plans: [{ series: "ammonites-et-compagnie", caseName: "Fond de tiroir", name: "Coup de pioche", description: "Une fouille offerte chaque semaine. Apportez votre pinceau.", price: 0, every: 7, cases: 1 }],
    goals: [
      { series: "dinosaures-en-plastique", caseName: "Standard", days: 3, cases: 1, repeat: true },
      { series: "dinosaures-en-plastique", caseName: "Marathon", days: 10, cases: 2 },
    ],
  },
  train_en_retard: {
    plans: [
      { series: "gares-de-campagne", caseName: "Fond de tiroir", name: "Billet de quai", description: "Une gare offerte chaque semaine. Le train, c'est une autre histoire.", price: 0, every: 7, cases: 1 },
      { series: "trains-de-legende", caseName: "Marathon", name: "Abonnement TER", price: 699, every: 30, cases: 2 },
    ],
    goals: [{ series: "trains-de-legende", caseName: "Standard", days: 5, cases: 1, repeat: true }],
  },
};

/** Odds for n rarities: each tier `steep` times as frequent as the previous one (times `boost`), in per-mille so every tier gets ≥ 0.1% and the sum is exactly 1. */
function ratesFor(n: number, boost: number, steep = 0.4): number[] {
  const w = Array.from({ length: n }, (_, i) => (steep * boost) ** i);
  const total = w.reduce((a, b) => a + b, 0);
  const permille = w.map((x) => Math.max(1, Math.round((x / total) * 1000)));
  permille[0] += 1000 - permille.reduce((a, b) => a + b, 0);
  return permille.map((p) => p / 1000);
}

export function drawConfigFor(n: number, c: CaseSpec, steep?: number): DrawConfig {
  const pity = c.noPity
    ? { softStart: PITY_DISABLED - 2, hard: PITY_DISABLED, rareEvery: PITY_DISABLED }
    : { softStart: c.softStart ?? 60, hard: c.hard ?? 80, rareEvery: c.rareEvery ?? 10 };
  return drawConfigSchema.parse({ rates: ratesFor(n, c.boost ?? 1, steep), pity: { ...pity, softStep: 0.06, rareFrom: Math.min(2, n - 2) || 1 } });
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

export function tiersOf(spec: SeriesSpec): Tier[] {
  if (spec.photos.length !== spec.tiers.length) throw new Error(`${spec.slug}: one photo list per rarity is required.`);
  if ((spec.extra?.length ?? 0) > spec.tiers.length) throw new Error(`${spec.slug}: more extra photo lists than rarities.`);
  const tiers: Tier[] = [];
  spec.tiers.forEach((label, i) => tiers.push({ key: tierKey(label, tiers.map((t) => t.key)), label, color: TIER_PALETTE[i], shards: SHARD_LADDER[i] }));
  // Same rules as a creator's rarities (setRarities): every reader of Series.rarities parses them with this schema.
  const checked = tiersSchema.safeParse(tiers);
  if (!checked.success) throw new Error(`${spec.slug}: invalid rarities: ${checked.error.message}`);
  return tiers;
}

/** Number of the bonus photo; the collectibles are numbered from 1 and must stay below it. */
const BONUS_NUMBER = 99;

export type NumberedPhoto = { number: number; title: string; query: string; tier: number };

/** Every collectible of a demo collection with its number: `photos` tier by tier, then `extra` tier by tier. */
export function numberedPhotos(spec: SeriesSpec): NumberedPhoto[] {
  const out: NumberedPhoto[] = [];
  for (const lists of [spec.photos, spec.extra ?? []]) {
    lists.forEach((list, tier) => list.forEach(([title, query]) => out.push({ number: out.length + 1, title, query, tier })));
  }
  if (out.length >= BONUS_NUMBER) throw new Error(`${spec.slug}: too many photos.`);
  return out;
}

/** Collectibles per rarity key, `extra` included. */
export function photoCounts(spec: SeriesSpec, tiers: Tier[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(tiers.map((t) => [t.key, 0]));
  for (const p of numberedPhotos(spec)) counts[tiers[p.tier].key]++;
  return counts;
}

/**
 * Photo number -> its picture (collectibles numbered from 1, the bonus is 99), plus the cover. Stored through the regular upload pipeline.
 * `only` draws just those photo numbers, without bonus nor cover (pictures added to a collection already there).
 */
async function seriesArt(handle: string, spec: SeriesSpec, tiers: Tier[], only?: Set<number>) {
  const pick = picturePicker(spec.query);
  const photos = new Map<number, string>();
  for (const { number: n, title, query, tier } of numberedPhotos(spec)) {
    if (only && !only.has(n)) continue;
    const img = await artwork({ picture: await pick(query), w: 900, h: 1200, title, subtitle: spec.title, badge: tiers[tier], corner: `#${String(n).padStart(2, "0")}` });
    photos.set(n, await saveImage(img, "photo"));
  }
  if (only) return { photos, cover: null };
  if (spec.bonus) {
    const top = tiers.at(-1)!;
    photos.set(BONUS_NUMBER, await saveImage(await artwork({ picture: await pick(spec.bonus[1]), w: 900, h: 1200, title: spec.bonus[0], subtitle: spec.title, badge: top, corner: "BONUS" }), "photo"));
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

/** The drops of a demo collection, each checked like a creator's (`priceError`, then `caseIssues`, `extra` photos counted). */
function demoCases(spec: SeriesSpec, tiers: Tier[]) {
  const counts = photoCounts(spec, tiers);
  return spec.cases.map((c) => {
    const bundle = c.bundle ?? c.price * 9;
    const cfg = drawConfigFor(tiers.length, c, spec.steep);
    const problem = priceError(c.price, bundle) ?? caseIssues(tiers, counts, cfg)[0];
    if (problem) throw new Error(`${spec.slug} / ${c.name}: ${problem}`);
    return { slug: caseSlug(spec.slug, c.name), name: `${spec.title} — ${c.name}`, priceCents: c.price, bundlePriceCents: bundle, drawConfig: cfg };
  });
}

async function createSeries(creatorId: string, handle: string, spec: SeriesSpec) {
  const tiers = tiersOf(spec);
  const photos = numberedPhotos(spec);
  const cases = demoCases(spec, tiers);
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
          ...photos.map((p) => ({ number: p.number, title: p.title, rarity: tiers[p.tier].key, storageKey: art.photos.get(p.number)!, isPreview: p.number <= 3 })),
          ...(spec.bonus ? [{ number: BONUS_NUMBER, title: spec.bonus[0], rarity: tiers.at(-1)!.key, storageKey: art.photos.get(BONUS_NUMBER)!, isBonus: true }] : []),
        ],
      },
      cases: { create: cases },
    },
  });
}

/**
 * Brings a demo collection already in the database up to its spec without touching what is there: adds the photos whose
 * number is missing (they enter the draw now, `releasedAt`, like a photo approved after publication) and the cases whose
 * slug is missing. A collection owned by someone else is left alone. Returns how many rows were added.
 */
export async function syncSeries(creatorId: string, handle: string, spec: SeriesSpec): Promise<number> {
  const series = await prisma.series.findUnique({
    where: { slug: spec.slug },
    select: { id: true, creatorId: true, rarities: true, photos: { select: { number: true } }, cases: { select: { slug: true } } },
  });
  if (!series || series.creatorId !== creatorId) return 0;
  // Photos store the rarity key: keep the keys already in the database, even if a rarity was renamed in the spec since.
  const stored = parseTiers(series.rarities);
  const tiers = tiersOf(spec).map((t, i) => ({ ...t, key: stored[i]?.key ?? t.key }));
  const cases = demoCases(spec, tiers).filter((c) => !series.cases.some((x) => x.slug === c.slug));
  const taken = new Set(series.photos.map((p) => p.number));
  const missing = numberedPhotos(spec).filter((p) => !taken.has(p.number));
  if (missing.length === 0 && cases.length === 0) return 0;
  const art = missing.length > 0 ? await seriesArt(handle, spec, tiers, new Set(missing.map((p) => p.number))) : null;
  await prisma.$transaction([
    ...missing.map((p) =>
      prisma.photo.create({ data: { seriesId: series.id, number: p.number, title: p.title, rarity: tiers[p.tier].key, storageKey: art!.photos.get(p.number)! } }),
    ),
    ...cases.map((c) => prisma.case.create({ data: { seriesId: series.id, ...c } })),
  ]);
  return missing.length + cases.length;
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
 * Creators already present (same handle) only get what is missing (collections, photos and cases of their collections, see
 * syncSeries, and perks), and their pictures redrawn with `refreshArt`.
 * Returns the handles touched.
 */
export async function seedDemoCreators(password: string, opts: { refreshArt?: boolean; log?: (msg: string) => void } = {}): Promise<string[]> {
  if (process.env.NODE_ENV === "production") throw new Error("Demo creators are reserved for development.");
  const passwordHash = await hashPassword(password);
  const touched: string[] = [];
  for (const spec of DEMO_CREATORS) {
    const existing = await prisma.creator.findUnique({ where: { handle: spec.handle }, include: { user: { select: { email: true } } } });
    if (existing) {
      // A real member who took the handle is never touched: demo creators all sign in with <handle>@onlycase.local.
      if (existing.user.email !== `${spec.handle}@onlycase.local`) {
        opts.log?.(`${spec.handle}: taken by a real member, skipped`);
        continue;
      }
      if (existing.displayName !== BOT_PREFIX + spec.displayName) {
        await prisma.creator.update({ where: { id: existing.id }, data: { displayName: BOT_PREFIX + spec.displayName } });
        touched.push(spec.handle);
      }
      const created = new Set<string>();
      for (const s of spec.series) {
        if (await prisma.series.findUnique({ where: { slug: s.slug }, select: { id: true } })) {
          const added = await syncSeries(existing.id, spec.handle, s);
          if (added > 0) {
            opts.log?.(`${spec.handle} / ${s.title}: ${added} added`);
            if (!touched.includes(spec.handle)) touched.push(spec.handle);
          }
          continue;
        }
        opts.log?.(`${spec.handle} / ${s.title} (new)…`);
        await createSeries(existing.id, spec.handle, s);
        created.add(s.slug);
        if (!touched.includes(spec.handle)) touched.push(spec.handle);
      }
      if ((await seedPerks(existing.id, spec.handle)) > 0 && !touched.includes(spec.handle)) touched.push(spec.handle);
      if (!opts.refreshArt) continue;
      for (const s of spec.series.filter((x) => !created.has(x.slug))) {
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
      data: { passwordHash, role: "CREATOR", emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: termsVersionFor(user.locale), adultDeclaredAt: now },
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
