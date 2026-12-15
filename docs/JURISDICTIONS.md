# Règles par pays

Flag `jurisdictions` (Modération → Fonctionnalités), **coupé par défaut** : tant qu'il est coupé, tout le monde a les
règles françaises, comme avant. Code : [`src/lib/jurisdiction.ts`](../src/lib/jurisdiction.ts) (table des règles),
[`src/server/jurisdiction.ts`](../src/server/jurisdiction.ts) (application), [`src/server/geo.ts`](../src/server/geo.ts)
(détection du pays).

## Ce qui change selon le pays

| Règle | France (et DOM-COM) | Autre pays UE/EEE | Hors UE |
|---|---|---|---|
| Âge vérifié par le prestataire (loi SREN / Arcom) pour acheter, crafter, s'abonner, échanger, combattre, devenir créateur | oui | seulement si loi locale¹ | seulement si loi locale¹ |
| Sinon : case « j'ai 18 ans » de l'inscription | — | suffit | suffit |
| Renonciation au droit de rétractation avant le 1er achat (directive 2011/83, L.221-28 13°) | oui | oui | non |
| Résiliation en ligne « à la française » + e-mail de confirmation (L.215-1-1, flag `subscriptionCancellation`) | oui | non | non |
| Ouvertures et abonnements payants | oui | oui, sauf Belgique² | oui |

¹ `JURISDICTION_VERIFIED_AGE`, par défaut `GB,DE,IT,IE,ES,US,AU` (Online Safety Act, JMStV, AGCOM, Online Safety Code,
lois des États américains : une géolocalisation par pays ne distingue pas les États, donc tout le pays). La France y est
toujours.
² `JURISDICTION_NO_PAID_DRAWS`, par défaut `BE` (les loot boxes payantes y sont des jeux de hasard). Refus en HTTP 451.

## Ce qui ne change jamais

- KYC des créateurs, âge et consentement des personnes représentées (`modelReleases`) : protection contre les contenus
  pédocriminels et non consentis, exigée aussi par les réseaux de cartes ; partout.
- Case « j'ai 18 ans » à l'inscription, mur d'âge des pages publiques (`ageGate`).
- DSA, RGPD, journal des connexions et conservation de l'identité (LCEN) : obligations de l'éditeur, qui est français,
  quel que soit le pays du membre.
- Auto-exclusion, limites de dépense, alertes : choisies par le membre.

## Comment le pays est connu

**Les règles suivent la localisation actuelle du membre.** À chaque requête d'un membre connecté (et à chaque connexion),
le pays de l'adresse est comparé à celui du compte (`lastCountry`) et mis à jour s'il a changé, avant que la route ne
s'exécute : un membre en France a les règles françaises, le même au Brésil le lendemain a celles du Brésil. Adresse non
localisable (privée, inconnue de la base) : le dernier pays connu reste. Membre jamais localisé : règles françaises.
`firstCountry` (premier pays vu) est gardé pour information, il ne compte pas dans les règles.

Le pays est enregistré même flag coupé. Il figure dans l'export RGPD et est effacé à la suppression du compte.

Sources (une suffit) :
- `GEOIP_DB` : base pays au format MaxMind. [`deploy/geoip/geoip-update.sh`](../deploy/geoip/geoip-update.sh) télécharge
  DB-IP « IP to Country Lite » (gratuite, CC BY 4.0 : **citer DB-IP** dans les mentions légales) ; relue par l'app dans
  l'heure qui suit un remplacement ;
- `GEOIP_COUNTRY_HEADER` : en-tête posé par le proxy (nginx geoip2, Cloudflare `cf-ipcountry`). Ne jamais le configurer si
  le proxy ne l'écrase pas, sinon le client choisit son pays.

## Mise en production

```sh
sudo install -m 755 deploy/geoip/geoip-update.sh /usr/local/sbin/geoip-update
sudo install -m 644 deploy/geoip/onlycase-geoip.service deploy/geoip/onlycase-geoip.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now onlycase-geoip.timer
sudo geoip-update                                   # premier téléchargement (~8 Mo)
echo 'GEOIP_DB="/srv/onlycase/geoip/country.mmdb"' | sudo tee -a /srv/onlycase/.env
sudo onlycase-deploy …                              # ou redémarrer le service pour relire .env
```

Le flag peut être activé tout de suite : chaque membre est localisé à sa première requête qui suit.

## À faire valider (avocat)

- Les listes de pays (`JURISDICTION_VERIFIED_AGE`, `JURISDICTION_NO_PAID_DRAWS`) : d'autres pays durcissent (Pays-Bas,
  Australie, lignes directrices DSA art. 28 sur les mineurs dans toute l'UE).
- CGU / politique de confidentialité : mentionner la géolocalisation par pays (finalité, base légale : obligation légale /
  intérêt légitime, durée = vie du compte) et que les conditions varient selon le pays.
- CGV : la rétractation ne s'applique qu'aux consommateurs UE/EEE.
