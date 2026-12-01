import { createHash } from "node:crypto";
import sharp from "sharp";
import { drawConfigSchema, PITY_DISABLED, type DrawConfig } from "@/lib/draw/config";
import { planIssue, priceError } from "@/lib/creator-rules";
import { goalIssue } from "@/lib/streak";
import { termsVersionFor } from "@/lib/legal/company";
import { SHARD_LADDER, TIER_PALETTE, shardConfigFromTiers, tierKey, type Tier } from "@/lib/rarity";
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
    const cfg = drawConfigFor(tiers.length, c, spec.steep);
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
 * Creators already present (same handle) only get their missing collections and perks, and their pictures redrawn with `refreshArt`.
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
        if (await prisma.series.findUnique({ where: { slug: s.slug }, select: { id: true } })) continue;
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
