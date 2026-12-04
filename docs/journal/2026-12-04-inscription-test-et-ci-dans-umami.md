# 4 décembre 2026, inscription « test » et CI qui écrivait dans l'Umami de production

| Champ              | Valeur                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| Ticket             | aucun, correctif rapide rattaché à SP-591                                                                |
| Documents produits | cette entrée, `src/lib/services/__tests__/funnel-analytics-config.test.ts`                               |
| Documents modifiés | `src/lib/services/funnel-analytics.config.ts`, `docs/analytics.md`, `CLAUDE.md`, `README.md` (compteurs) |
| Contrôles          | type-check OK, lint 0 erreur, `npm run test` : 231 fichiers, 3632 tests verts, mutation du refus en CI   |
| Mémoire            | `ci-pollue-umami-production.md`                                                                          |

## État au démarrage

Nightly verte du 28 novembre au 4 décembre, aucune issue `nightly-failure`
ouverte, production sur `sha-379579f` healthy depuis le redémarrage du
25 novembre. Essais : chouphil, CARL et JULIENNE tous en `EXPIRED`,
**JULIENNE sans un seul créneau**. Un essai en cours, « test ».

## Inscription « test », 16 novembre

Entreprise et dirigeant nommés « test », adresse Gmail réelle, ce n'est pas
un compte de Christophe.

- 16:32:35 UTC inscription, 16:33:00 email vérifié, 16:33:06 connexion,
  unique, `lastLoginAt` n'a plus bougé
- 0 équipe, 0 créneau, seule la fiche employé du dirigeant créée à
  l'inscription
- rappels `TRIAL_REMINDER_14` (24/11) et `TRIAL_REMINDER_7` (01/12) partis,
  aucun retour : une seule ouverture de `/app/dashboard/billing` depuis le
  20 novembre, à 01:56 UTC le 1er décembre, en 302, sans lien avec cet envoi
  de 08:00
- essai jusqu'au 7 décembre

Non reconstituable : ce qu'il a vu après la connexion. Les logs Nginx
s'arrêtent au 20 novembre (rotation à 14 jours) et Umami n'a rien, faute de
consentement. Lecture retenue : un curieux, aucun défaut technique.

## La CI écrivait dans l'Umami de production

En cherchant l'inscription dans le tunnel, `funnel-first-schedule` remontait
presque chaque jour alors qu'aucune entreprise récente n'avait posé de
créneau. Les horodatages collent aux runs de la nightly (4/12 03:10 pour un
run lancé à 02:59, 3/12 00:18 pour 00:10, 30/11 11:28 pour 11:21),
`accountAgeDays` toujours à 0, 7 événements le 25 novembre, jour de
plusieurs PR.

Cause : `UMAMI_SERVER_CONFIG.enabled` suivait `NODE_ENV === 'production'`,
avec en repli le websiteId et l'URL de production. Les configurations
Playwright de CI et de nightly démarrent par `npm run start`, donc en mode
production.

Mesure depuis le 1er septembre : 80 `funnel-first-schedule` dans Umami, pour
4 entreprises en base ayant posé un premier créneau, plus QUAI DES BRUMES
supprimée. L'étape 6 était donc fausse à environ 94 %, et la consigne de
`CLAUDE.md` de comparer les étapes 4 à 9 reposait sur elle. Le chemin
navigateur n'est pas touché, toutes les pages vues portent l'hôte
smartplanning.fr.

Correctif : `isServerTrackingEnabled(env)`, fonction pure, refuse l'envoi
quand `CI` vaut `true` ou `1`, `UMAMI_SERVER_TRACKING=1` gardant le
forçage. Six tests, dont deux de refus en CI, rougis par mutation (ligne CI
retirée) puis restaurés. Le conteneur de production n'a pas de variable
`CI`, le suivi réel continue.

Les données passées ne sont pas nettoyées : un `DELETE` dans la base Umami
serait irréversible, et le volume se compte plus sûrement en base de
production.

## Les écarts

- La coupure en CI n'est prouvée qu'après merge : la nightly suivante ne
  doit laisser aucun `funnel-first-schedule` à son heure dans Umami
- Les étapes 4 et 5 ont sans doute le même biais (6 `funnel-first-team`
  depuis septembre), non mesuré en détail

## Prochaine étape

- Vérifier dans Umami la nightly suivant le déploiement
- Activation : trois essais de suite sans planning publié (CARL en
  brouillons, JULIENNE et « test » à zéro), c'est le chantier qui sert la
  conversion
- Restent du 25 novembre : origine du redémarrage chez OVH, surveillance
  externe de disponibilité, CLI Prisma globale de l'image
