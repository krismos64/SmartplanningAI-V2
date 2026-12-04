/**
 * Service Onboarding : comptages propres à la checklist de démarrage
 *
 * L'inscription crée une fiche employé pour le dirigeant. Il occupe un siège
 * facturé (subscription-sync.service.ts compte toutes les fiches actives), mais
 * sa présence ne dit pas que l'équipe a été saisie. L'étape « Ajouter vos
 * employés » se juge donc sur les fiches autres que la sienne (SP-625).
 *
 * @ticket SP-625, SP-629
 */

import { prisma } from '@/lib/prisma'

/**
 * Compte les fiches employé actives de l'entreprise, hors celle de l'utilisateur.
 *
 * Le `OR` sur `userId: null` est indispensable. Un `NOT: { userId }` donnerait
 * en SQL `NOT ("userId" = $1)`, qui vaut NULL, donc faux, pour un employé sans
 * compte utilisateur : précisément ceux que le dirigeant ajoute à la main.
 */
export async function countEmployeesBesidesUser(
  companyId: string,
  userId: string
): Promise<number> {
  return prisma.employee.count({
    where: {
      companyId,
      isActive: true,
      OR: [{ userId: null }, { userId: { not: userId } }],
    },
  })
}

/**
 * Compte les employés, hors l'utilisateur, qui peuvent voir leur planning :
 * fiche liée à un compte, activé ou en attente d'activation.
 *
 * Inviter un employé crée son `User` aussitôt, non vérifié, et le lie à sa
 * fiche (`createEmployee`). Un `userId` renseigné couvre donc à la fois les
 * comptes actifs et les invitations en attente. Une fiche sans email n'en a
 * jamais, et son titulaire ne verra aucun créneau : mesure du 4 décembre
 * 2026, 25 fiches dans ce cas sur les essais depuis août, aucune invitée.
 *
 * `not: userId` écarte la fiche du dirigeant, et écarte déjà en SQL les
 * fiches sans compte (`NULL <> $1` n'est pas vrai) : mesuré par mutation sur
 * base réelle. `not: null` le redit pour qu'une relecture ne croie pas
 * l'inverse, il ne change pas le résultat.
 *
 * @ticket SP-629
 */
export async function countEmployeesWithAccess(
  companyId: string,
  userId: string
): Promise<number> {
  return prisma.employee.count({
    where: {
      companyId,
      isActive: true,
      AND: [{ userId: { not: null } }, { userId: { not: userId } }],
    },
  })
}

/**
 * Compte les créneaux confirmés de l'entreprise.
 *
 * Un brouillon est invisible des employés : il ne doit pas cocher l'étape
 * « premier planning ». CARL l'a vue cochée avec 40 brouillons jamais
 * publiés (octobre 2026).
 *
 * @ticket SP-629
 */
export async function countConfirmedSchedules(
  companyId: string
): Promise<number> {
  return prisma.schedule.count({
    where: { companyId, status: 'CONFIRMED' },
  })
}
