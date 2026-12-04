# Umami Analytics - Documentation technique

> **Tickets** : SP-345 (intégration Umami), SP-591 (tunnel de conversion)
> **Statut** : ✅ Implémenté
> **Dernière mise à jour** : 4 décembre 2026

## Vue d'ensemble

SmartPlanning utilise **Umami** comme solution d'analytics, une alternative privacy-friendly et RGPD-compliant à Google Analytics.

### Caractéristiques

- 🔒 **Privacy-first** : Aucun tracking cross-site, pas de cookies tiers
- 🇪🇺 **RGPD compliant** : Respect total du consentement utilisateur
- 🏠 **Self-hosted** : Déployé sur notre VPS OVH (pas de données chez un tiers)
- 📊 **Lightweight** : Script <2KB, aucun impact sur les Core Web Vitals
- 🎯 **Events custom** : Tracking des conversions et interactions

## Architecture

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   Next.js App   │────▶│   Nginx Proxy   │────▶│  Umami Docker   │
│  (port 3000)    │     │ /analytics/*    │     │  (port 3001)    │
└─────────────────┘     └─────────────────┘     └─────────────────┘
                                                        │
                                                        ▼
                                               ┌─────────────────┐
                                               │   PostgreSQL    │
                                               │   (db: umami)   │
                                               └─────────────────┘
```

## Configuration

### Variables d'environnement

```env
# Website ID (récupérer dans le dashboard Umami)
NEXT_PUBLIC_UMAMI_WEBSITE_ID="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"

# URL du script (sous-domaine dédié)
NEXT_PUBLIC_UMAMI_SCRIPT_URL="https://analytics.smartplanning.fr/script.js"

# Domaines autorisés pour le tracking
NEXT_PUBLIC_UMAMI_DOMAINS="smartplanning.fr"

# Secret pour l'instance Umami (VPS uniquement)
UMAMI_APP_SECRET="générer avec: openssl rand -base64 32"
```

### Infrastructure VPS

Umami est déployé sur le VPS dans `~/umami/docker-compose.yml` :

```bash
# Sur le VPS (ssh deploy@51.77.146.72)
cd ~/umami

# Démarrer/redémarrer Umami
docker-compose up -d

# Vérifier les logs
docker logs smartplanning-umami --tail 100 -f

# Accéder au dashboard
# https://analytics.smartplanning.fr
```

## Utilisation dans le code

### Composant UmamiAnalytics

C'est `<UmamiAnalyticsWrapper />` qui est intégré dans `layout.tsx`, et non
`<UmamiAnalytics />` directement : le wrapper est un Server Component, il lit
les variables d'environnement au runtime et les passe au composant client.
L'ensemble gère :

- Le chargement conditionnel basé sur le consentement cookies
- L'écoute des changements de consentement en temps réel
- La vérification de la configuration (WEBSITE_ID)

```tsx
// src/components/analytics/UmamiAnalytics.tsx
// Déjà intégré - pas besoin de l'ajouter manuellement
```

### Hook useUmamiTrack

Pour tracker des events custom :

```tsx
import { useUmamiTrack } from '@/hooks/use-umami-track'

function CTAButton() {
  const { track, isEnabled } = useUmamiTrack()

  const handleClick = () => {
    track('cta-click', { location: 'hero' })
    // ... reste de la logique
  }

  return <button onClick={handleClick}>S'inscrire {isEnabled && '📊'}</button>
}
```

### Events prédéfinis

**Ces événements sont ceux prévus par SP-345, distincts du tunnel de conversion
décrit plus bas.** Les trois premiers ont un homologue préfixé `funnel-`, qui
est celui réellement émis depuis SP-591 : `cta-click` et `funnel-cta-click` ne
sont pas le même événement, et seul le second est branché aujourd'hui.

Ce tableau reste la référence pour un événement ponctuel hors tunnel
(`login`, `pricing-view`, `contact-submit`, `feature-use`), aucun n'étant
instrumenté à ce jour.


| Event             | Description                   | Données                                         |
| ----------------- | ----------------------------- | ----------------------------------------------- |
| `cta-click`       | Clic sur un CTA               | `{ location: 'hero' \| 'pricing' \| 'footer' }` |
| `signup-start`    | Début d'inscription           | `{ source: 'landing' \| 'pricing' }`            |
| `signup-complete` | Inscription terminée          | `{ plan: 'free' \| 'per_seat' }`                |
| `login`           | Connexion                     | `{ method: 'email' \| 'google' \| 'github' }`   |
| `pricing-view`    | Vue page pricing              | `{ plan: 'free' \| 'per_seat' }`                |
| `contact-submit`  | Soumission formulaire contact | `{ subject: string }`                           |
| `feature-use`     | Utilisation d'une feature     | `{ feature: 'planning' \| 'team' \| 'export' }` |

## Tunnel de conversion (SP-591)

Les neuf étapes qui vont de la visite au paiement. Elles portent toutes le
préfixe `funnel-` et un rang dans `data.stepRank`, Umami classant les
événements par volume et non par séquence.

| Rang | Événement | Émis depuis | Déclencheur |
|---|---|---|---|
| 1 | `funnel-cta-click` | Navigateur | Clic sur un CTA d'inscription (`TrackedCtaLink`) |
| 2 | `funnel-signup-start` | Navigateur | Soumission du formulaire d'inscription |
| 3 | `funnel-signup-complete` | Navigateur | Compte créé |
| 4 | `funnel-first-team` | Serveur | Première équipe de l'entreprise |
| 5 | `funnel-first-employee` | Serveur | Premiers collaborateurs (import ou unité) |
| 6 | `funnel-first-schedule` | Serveur | Premier planning |
| 7 | `funnel-invitation-accepted` | Serveur | Un salarié active son compte |
| 8 | `funnel-checkout-opened` | Serveur | Ouverture du Checkout Stripe |
| 9 | `funnel-subscription-confirmed` | Serveur (webhook) | Paiement confirmé par Stripe |

### Ne jamais comparer une étape navigateur à une étape serveur

**Les deux chemins ne sont pas sur la même échelle**, et le rapport entre eux
n'est pas un taux de conversion. Mesure du 10 septembre 2026 :

```
Nginx  : 401 requetes, 86 visiteurs distincts sur la journee
Umami  : 0 session enregistree
```

Sur quatorze jours, Umami compte 1 à 8 sessions par jour. Le script n'est
injecté qu'**après acceptation du consentement analytics**
(`UmamiAnalytics.tsx`, `if (!shouldLoad) return null`), comportement RGPD
correct, mais la quasi-totalité des visiteurs refuse. C'est le même ordre de
grandeur que le facteur 40 mesuré face à la Search Console (SP-563).

Conséquence directe sur la lecture du tunnel : les étapes 1 à 3 ne voient
qu'une fraction infime des prospects, les étapes 4 à 9 les voient tous.
Diviser l'étape 9 par l'étape 1 donnerait donc un taux **faussement
excellent**, le dénominateur étant sous-compté d'un facteur inconnu et
variable.

Deux lectures restent valables :

- **comparer les étapes 4 à 9 entre elles**, qui partagent la même échelle et
  répondent à la vraie question, où les essais décrochent après l'inscription
- **suivre une même étape dans le temps**, chaque étape restant comparable à
  elle-même

Pour un volume de visite fiable, la source est la Search Console ou les
journaux Nginx, jamais Umami.

### Les étapes serveur antérieures au 4 décembre 2026 sont polluées par la CI

Jusqu'au correctif du 4 décembre 2026, les E2E de la CI et de la nightly
émettaient vers l'instance de production : `playwright.ci.config.ts` et
`playwright.nightly.config.ts` lancent `npm run start`, donc `NODE_ENV`
vaut `production`, et la configuration retombe sur le websiteId de
production. Mesure du 4 décembre : 80 `funnel-first-schedule` depuis
septembre pour 5 entreprises réelles, les autres aux heures exactes des
runs, tous avec `accountAgeDays` à 0.

Les données antérieures n'ont pas été nettoyées. Pour cette période,
compter les étapes 4 à 6 en base de production (première équipe, premier
collaborateur, premier créneau par entreprise), jamais dans Umami.

### Lire le tunnel

```bash
./scripts/ops/read-funnel-steps.sh              # état complet
./scripts/ops/read-funnel-steps.sh --depuis 1h  # dernière heure
./scripts/ops/read-funnel-steps.sh --detail     # une ligne par événement
```

Le script lit la base directement, et non le tableau de bord Umami, pour deux
raisons. Umami classe les événements par volume et jamais par séquence : une
étape à zéro y est **absente** plutôt qu'affichée vide, alors que c'est
précisément l'information cherchée quand on vérifie une instrumentation. Et
une réponse acceptée par `/api/send` ne prouve pas un événement enregistré,
seule la base tranche (voir la section sur le User-Agent plus bas).

Le parcours de vérification lui-même est décrit dans
`docs/runbooks/verification-tunnel-sp591.md`. Au 11 septembre 2026 il n'a
toujours pas été fait, et la base porte zéro événement `funnel-`.

### Deux chemins d'émission, et pourquoi

Les étapes 1 à 3 se déclenchent dans le navigateur et passent par
`useUmamiTrack`, donc restent conditionnées au consentement analytics.

Les étapes 4 à 9 vivent dans des Server Actions et dans le webhook Stripe, où
il n'y a ni `window`, ni hook React, ni cookie de consentement : le webhook n'a
même pas de navigateur à l'autre bout. Elles passent par
`src/lib/services/funnel-analytics.service.ts`, qui poste sur l'API `/api/send`
d'Umami.

**Aucune donnée personnelle ne transite par le chemin serveur.** On envoie le
nom de l'étape, son rang, et des valeurs non identifiantes : ancienneté du
compte en jours, tranche d'effectif (`1-5`, `6-20`, `21-50`, `50+`), méthode
(`import`, `manual` ou `invitation`). Jamais de `companyId`, d'identifiant utilisateur ni
d'email. L'appel partant du serveur, l'IP vue par Umami est celle du VPS.
C'est ce qui rend ce chemin licite sans consentement : rien n'est déposé sur le
poste du visiteur et aucune donnée personnelle n'est transmise. Un garde-fou de
test le vérifie (`funnel-analytics.test.ts`).

### Le User-Agent conditionne l'enregistrement

Umami rejette **silencieusement** une requête dont le `User-Agent` ne ressemble
pas à un navigateur : il répond HTTP 200 et `{"beep":"boop"}`, sans rien
enregistrer. Ni erreur, ni trace.

Mesuré le 9 septembre 2026 contre l'instance de production :

```bash
# Rejeté : réponse {"beep":"boop"}
curl -X POST https://analytics.smartplanning.fr/api/send \
  -H "User-Agent: SmartPlanning-Server/1.0" ...

# Accepté : réponse {"cache":…,"sessionId":…,"visitId":…}
curl -X POST https://analytics.smartplanning.fr/api/send \
  -H "User-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 …" ...
```

La présence de `sessionId` dans la réponse est la seule marque d'un événement
accepté. C'est le contrôle à refaire si les étapes serveur cessent d'apparaître.

### Les jalons ne comptent que la première fois

Les étapes 4 à 6 sont des jalons d'activation. Émettre à chaque création
d'équipe les noierait sous l'usage courant : une entreprise qui crée sa
quarantième équipe n'est plus en train de s'activer.

`funnel-milestones.service.ts` compare donc le total en base au nombre créé par
l'opération. Cela traite correctement les lots : douze collaborateurs importés
d'un coup sur une entreprise vide restent une seule première fois.

### Lire le tunnel depuis le tableau de bord

Dans Umami, onglet **Events**, filtrer sur `funnel-`. Le taux de passage entre
deux rangs consécutifs donne le décrochage de l'étape.

Deux précautions de lecture :

- **Umami sous-compte**, il ne voit que les visiteurs qui acceptent le tracking
  et n'ont pas de bloqueur. Sur les mêmes pages en août 2026, il montrait 40
  vues quand la Search Console en comptait 2730, soit un facteur 40. Comparer
  les étapes **entre elles**, jamais un volume absolu à une réalité commerciale.
- Le chemin serveur n'a pas ce biais, les étapes 4 à 9 étant émises quoi qu'il
  arrive. La marche entre l'étape 3 et l'étape 4 mélange donc deux effets, un
  décrochage réel et un changement de méthode de comptage. Ne pas la lire comme
  un taux d'abandon.

### Activation

L'émission serveur est coupée hors production, et en CI même sur un serveur
de production (`CI=true`, posé par GitHub Actions) : un parcours de
développement ou de test E2E polluerait le tunnel. Règle portée par
`isServerTrackingEnabled` de `funnel-analytics.config.ts`, testée.
`UMAMI_SERVER_TRACKING=1` la force depuis une machine de développement.

## Intégration RGPD

Deux chemins coexistent depuis SP-591, et ils ne relèvent pas du même régime.

### Chemin navigateur, strictement conditionnel au consentement

Tout ce qui passe par le script Umami et par `useUmamiTrack` :

1. **Catégorie `analytics`** : l'utilisateur doit accepter cette catégorie
2. **Événement `cookie-consent-changed`** : le composant réagit en temps réel
3. **Vérification double** : à chaque appel de `track()`, le consentement est re-vérifié

```tsx
// La fonction track() ne fait RIEN si le consentement n'est pas donné
const { track } = useUmamiTrack()
track('event-name') // Silencieusement ignoré si pas de consentement
```

Concerne les pages vues et les étapes 1 à 3 du tunnel.

### Chemin serveur, hors du champ du consentement cookies

Les étapes 4 à 9 du tunnel partent de Server Actions et du webhook Stripe, où il
n'y a ni navigateur, ni cookie. Elles ne sont **pas** conditionnées au
consentement, et c'est licite pour deux raisons cumulatives :

- **rien n'est déposé sur le poste du visiteur.** Le consentement cookies porte
  sur la lecture et l'écriture d'informations sur l'équipement de l'utilisateur.
  Un appel serveur à serveur ne fait ni l'une ni l'autre
- **aucune donnée personnelle n'est transmise.** Nom de l'étape, rang, ancienneté
  du compte en jours, tranche d'effectif, méthode. Jamais de `companyId`,
  d'identifiant utilisateur ni d'email. L'IP vue par Umami est celle du VPS, pas
  celle d'un visiteur

Un test le vérifie explicitement (`funnel-analytics.test.ts`), et ajouter un
champ à `FunnelEventData` demande de contrôler qu'il n'identifie ni une personne
ni une entreprise.

## Dashboard Umami

Accès : `https://analytics.smartplanning.fr`

### Identifiants

> **Les credentials sont stockés dans `docs/analytics.credentials.md`** (fichier local, ignoré par git).
> Ce fichier contient : login, password, Website ID, secrets VPS, etc.

### Configuration initiale (SP-345 - 16/01/2026)

- [x] Déploiement container Umami sur VPS
- [x] Configuration sous-domaine `analytics.smartplanning.fr`
- [x] Certificat SSL Let's Encrypt
- [x] Changement mot de passe admin par défaut
- [x] Création du website "SmartPlanning"
- [x] Configuration des variables d'environnement production

### Métriques disponibles

- **Pages vues** : Toutes les pages visitées
- **Visiteurs uniques** : Basé sur les sessions (sans cookies)
- **Durée de session** : Temps passé sur le site
- **Taux de rebond** : Visiteurs avec 1 seule page vue
- **Sources de trafic** : Referrer, UTM parameters
- **Devices** : Mobile/Desktop, Navigateurs, OS
- **Géolocalisation** : Pays (sans IP stockée)
- **Events custom** : Tous les events trackés avec leurs données

## Tests

### Tests unitaires

```bash
# Composant UmamiAnalytics, seul test existant sur cette zone
npx vitest run __tests__/components/analytics/UmamiAnalytics.test.tsx
```

Le hook `use-umami-track.ts` n'a pas de test dédié, et il n'existe pas de spec
E2E analytics. Les deux restent à écrire.

### Vérifier en développement

1. Définir `NEXT_PUBLIC_UMAMI_WEBSITE_ID` dans `.env.local`
2. Accepter les cookies analytics
3. Ouvrir DevTools > Network
4. Vérifier les requêtes vers `/analytics/script.js` et `/api/send`

## Troubleshooting

### Le script ne se charge pas

1. Vérifier le consentement : `localStorage.getItem('cookie-consent')`
2. Vérifier la config : `process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID`
3. Vérifier le script : `curl -I https://analytics.smartplanning.fr/script.js`

### Les events ne sont pas enregistrés

1. Vérifier que `window.umami` existe dans la console
2. Vérifier le consentement analytics
3. Vérifier les logs Umami : `docker logs smartplanning-umami`

### Dashboard inaccessible

1. Vérifier le conteneur : `docker ps | grep umami`
2. Vérifier la connexion DB : `docker logs smartplanning-umami | grep -i error`
3. Vérifier Nginx : `nginx -t && systemctl status nginx`

## Fichiers concernés

```
src/
├── components/analytics/
│   ├── UmamiAnalytics.tsx          # Client Component - chargement du script
│   ├── UmamiAnalyticsWrapper.tsx   # Server Component - lecture env vars runtime (utilisé dans layout.tsx)
│   ├── TrackedCtaLink.tsx          # SP-591 - isole la partie cliente au seul lien du CTA (étape 1)
│   └── index.ts                    # Barrel export (Analytics + Wrapper + hook + types)
├── hooks/
│   └── use-umami-track.ts    # Hook pour events custom, conditionné au consentement
├── lib/services/
│   ├── funnel-analytics.service.ts        # SP-591 - émission serveur des étapes 4 à 9
│   ├── funnel-analytics.config.ts         # SP-591 - noms d'étapes et condition d'activation
│   ├── funnel-milestones.service.ts       # SP-591 - détection des premières fois
│   └── __tests__/funnel-analytics.test.ts # SP-591 - garde-fou « aucune donnée personnelle »
├── lib/cookies/
│   └── scripts.ts            # notifyConsentChange()
└── app/
    └── layout.tsx            # <UmamiAnalyticsWrapper /> intégré

# Sur le VPS (51.77.146.72)
~/umami/
└── docker-compose.yml        # Config Umami container

/etc/nginx/sites-available/
└── umami.conf                # Reverse proxy analytics.smartplanning.fr

__tests__/
└── components/analytics/
    └── UmamiAnalytics.test.tsx
```

Pas de test sur le hook, pas de spec E2E analytics à ce jour.

## Ressources

- [Documentation officielle Umami](https://umami.is/docs)
- [API Events Umami](https://umami.is/docs/track-events)
- [GitHub Umami](https://github.com/umami-software/umami)
- SP-283, système de consentement cookies (ticket Jira, le plan n'est pas versionné dans `docs/`)
