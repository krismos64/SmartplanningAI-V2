/**
 * Configuration Playwright optimisée pour la CI
 *
 * Stratégie : Tests critiques uniquement (129 tests, 9 specs)
 * - Authentification (login + reset password) & RBAC
 * - CRUD principaux
 * - Workflow congés complet (création + validation)
 *
 * Compteurs mesurés le 10 septembre 2026 par `npx playwright test --list`.
 * Les remesurer plutôt que les recopier, ils bougent à chaque sprint.
 *
 * Les tests complets (261 tests, 23 specs) sont exécutés dans le
 * workflow nightly. ATTENTION : testMatch est une whitelist explicite —
 * un fichier renommé/supprimé ne fait PAS échouer la config, il disparaît
 * silencieusement de la CI. Vérifier cette liste après chaque
 * ajout/suppression de spec (audit juillet 2026 : 6 entrées mortes).
 *
 * @ticket SP-333
 */

import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  // === DOSSIER DES TESTS ===
  testDir: './e2e/specs',

  // === OPTIMISATIONS CI ===

  // Parallélisation modérée (évite surcharge DB)
  workers: 2,

  // 1 seul retry (au lieu de 2)
  retries: 1,

  // Timeout réduit
  timeout: 45_000,

  // Timeout pour les assertions expect()
  expect: {
    timeout: 10_000,
  },

  // Échoue si test.only() est présent
  forbidOnly: true,

  // Reporter optimisé pour CI
  reporter: [['list'], ['github']],

  // === TESTS CRITIQUES UNIQUEMENT ===

  // Whitelist explicite des tests critiques (fichiers existants uniquement)
  testMatch: [
    // 🔴 CRITIQUE : Auth & Sécurité
    'auth.spec.ts',
    'auth/forgot-reset-password.spec.ts',
    'middleware-rbac.spec.ts',

    // 🟡 IMPORTANT : CRUD
    'crud/employees.spec.ts',
    'crud/teams.spec.ts',
    // SP-613 : creer un employe depuis une equipe ramene a ses membres
    'crud/creer-employe-depuis-equipe.spec.ts',
    // SP-629 : un employe sans email figurait dans les plannings sans les
    // voir, signale nulle part, et ne pouvait plus etre invite ensuite
    'crud/inviter-employe-sans-acces.spec.ts',
    'crud/companies.spec.ts',

    // 🟡 IMPORTANT : Workflow congés (création + validation manager)
    'leaves/create-request.spec.ts',
    'leaves/review-request.spec.ts',

    // 🟡 IMPORTANT : Plannings, l'écran le plus sollicité de l'application
    // (159 des 566 requêtes de la session analysée en SP-580). Trois défauts
    // y ont été trouvés en deux sessions, aucun par un test. Ajouté en SP-585.
    'schedules/grid-navigation.spec.ts',

    // 🔴 CRITIQUE : le consentement cookies recouvrait 89 pour cent de la
    // grille et absorbait les clics, sur l'ecran central du produit et pour
    // tout compte qui n'avait pas encore tranche (SP-600). Defaut mesure en
    // production, invisible du code de l'ecran : il se garde au navigateur.
    'schedules/consentement-ne-recouvre-pas-la-grille.spec.ts',

    // 🔴 CRITIQUE : la grille ne listait que les employes deja planifies, donc
    // elle restait vide tant qu'aucun creneau n'existait, sans aucune case ou
    // cliquer pour en creer un (SP-601). Defaut mesure sur un compte reel.
    'schedules/grille-affiche-tous-les-employes.spec.ts',

    // 🟡 IMPORTANT : un planning entier en brouillon restait invisible des
    // employes sans que rien ne le signale (SP-614, Patisserie CARL).
    'schedules/brouillons-publication.spec.ts',

    // 🟡 IMPORTANT : un planning le week-end avec des jours d'ouverture
    // restes a lundi-vendredi, qui servent aussi au decompte des conges (SP-617)
    'schedules/jours-ouverture-proposes.spec.ts',
  ],

  // === CONFIGURATION GLOBALE ===

  use: {
    // URL de base
    baseURL: 'http://localhost:3000',

    // Trace uniquement au premier retry
    trace: 'on-first-retry',

    // Screenshot uniquement sur échec
    screenshot: 'only-on-failure',

    // Pas de vidéo en CI (économie de temps)
    video: 'off',

    // Timeouts d'action
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },

  // === UN SEUL NAVIGATEUR ===

  projects: [
    {
      name: 'chromium-ci',
      use: {
        ...devices['Desktop Chrome'],
        // Optimisations mémoire en CI
        launchOptions: {
          args: ['--disable-dev-shm-usage'],
        },
      },
    },
  ],

  // === SERVEUR WEB ===

  webServer: {
    // Mode production : nécessite npm run build au préalable.
    // Les env vars AUTH_URL + AUTH_TRUST_HOST résolvent les redirections.
    command: 'npm run start',
    url: 'http://localhost:3000',
    reuseExistingServer: false,
    timeout: 120_000,
    // Stdout/stderr pour debug en CI
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
