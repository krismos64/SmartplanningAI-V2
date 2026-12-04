# 4 décembre 2026, SP-629 : les employés ne voyaient jamais leur planning

| Champ              | Valeur                                                                                                                                                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ticket             | SP-629, issu de l'exploration activation (CARL, JULIENNE, « test »)                                                                                                                                                                                                                                                  |
| Documents produits | cette entrée, `src/lib/utils/employee-access.ts` et son test, `__tests__/integration/onboarding-access.test.ts`, `__tests__/integration/employee-invitation.test.ts`, `e2e/specs/crud/inviter-employe-sans-acces.spec.ts`                                                                                            |
| Documents modifiés | `onboarding.service.ts`, `OnboardingChecklist.tsx`, page dashboard dirigeant, `email-change.service.ts`, `actions/employees.ts`, `validations/employee.ts`, `EmployeeForm.tsx`, `employees/columns.tsx`, `ShiftModal.tsx`, `useShiftFormData.ts`, `playwright.ci.config.ts`                                          |
| Contrôles          | type-check OK, lint 0 erreur, `npm run test:coverage` : 232 fichiers, 3644 tests verts, couverture 54,19 % lignes et 76,69 % branches, `test:integration` : 24 tests verts dont 13 de SP-629, mutations rouges sur l'invitation, le contrôle « désactivé » et le traitement de `P2034`, E2E du parcours vert sur build local |
| Jira               | SP-629 créé, commenté (défaut d'invitation, puis état des quatre critères)                                                                                                                                                                                                                                           |
| Mémoire            | `ou-en-est-le-projet.md` mis à jour                                                                                                                                                                                                                                                                                  |

## Ce qui a été mesuré

Trois essais de suite sans planning publié. En base, sur les essais depuis
août : 25 fiches employé sans compte, **aucune avec un email**. Ces employés
figuraient dans les plannings sans jamais les voir, et rien ne le disait au
dirigeant :

- la checklist de démarrage se cochait entière avec un brouillon et un
  profil rempli, sans qu'aucun employé ait accès
- la liste des employés les disait « Actif »
- renseigner leur email plus tard affichait « Employé modifié avec succès »
  sans créer de compte ni envoyer d'invitation (`NO_ACCOUNT`), et le texte
  d'aide l'assumait : « seul son contact RH est modifié »

Le troisième point est le défaut : un employé créé sans email ne pouvait
**jamais** être invité ensuite, sauf à supprimer et recréer sa fiche.

## Ce qui a été fait

1. **Checklist** : l'étape profil devient « Partager le planning avec votre
   équipe », cochée par un employé hors dirigeant ayant un compte
   (`countEmployeesWithAccess`). L'étape planning ne compte plus que les
   créneaux `CONFIRMED`.
2. **Invitation après coup** : `inviteEmployeeWithoutAccount` crée le compte
   `EMPLOYEE`, le lie à la fiche sous la garde `userId: null` et envoie
   l'invitation. Elle vaut aussi pour une adresse saisie avant le correctif :
   réenregistrer la fiche suffit. Employé désactivé et adresse prise sont
   refusés, le refus remonte en avertissement au lieu d'un succès.
3. **Liste et fiche** : badge « Sans accès · Inviter » menant à la fiche,
   texte d'aide qui annonce l'invitation.
4. **Créneau** : le modal de création nomme les employés sélectionnés sans
   compte quand le créneau est confirmé, avec un lien vers leur fiche.

## Les écarts

- **Deux enregistrements simultanés** de la même fiche : en `Serializable`,
  Postgres annule l'un en `P2034`, et le perdant lisait « Erreur de base de
  données » alors que sa fiche était enregistrée. Trouvé par un test de
  course sur base réelle, désormais annoncé clairement.
- **Deux gardes non discriminées** par un test : le contrôle préalable de
  l'adresse prise (la contrainte d'unicité donne le même refus) et la garde
  `userId: null` (le mode `Serializable` annule déjà l'une des deux
  transactions). Mutées, les tests restent verts. Gardées comme filets, le
  code le dit.
- **E2E non prouvé par mutation** : une reconstruction par essai. Les
  propriétés qu'il traverse le sont aux niveaux unitaire et intégration.
- Un test `ContactForm` a échoué une fois dans la suite complète, puis passé
  3 fois sur 3 isolé et dans la suite suivante. Cause non trouvée.

## Prochaine étape

- Après déploiement, les 25 fiches existantes restent sans compte tant que
  leur dirigeant n'y revient pas. Le badge et la checklist l'y poussent,
  aucune invitation n'est envoyée d'office.
- Second ticket à créer : relance par email à J+1 et parcours guidé après la
  création d'une équipe ou d'un employé, aucun email ne partant entre J0 et
  J+7.
- Toujours ouverts depuis le 25 novembre : origine du redémarrage OVH,
  surveillance externe de disponibilité, CLI Prisma dans l'image.
