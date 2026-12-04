/**
 * Statut d'accès d'un employé, tel que l'affiche la liste des employés
 *
 * La colonne « Statut » disait « Actif » pour un employé sans compte, comme
 * pour un employé connecté. Or un employé sans compte figure dans les
 * plannings sans jamais les voir : mesure du 4 décembre 2026, 25 fiches dans
 * ce cas sur les essais depuis août, aucune invitée. Le dirigeant n'avait
 * aucun signe que son équipe ne recevait rien.
 *
 * Ordre de priorité, du plus urgent au plus neutre :
 * 1. inactif, rien à faire
 * 2. rebond (SP-579) : l'adresse est fausse, la corriger
 * 3. sans accès (SP-629) : aucun compte, renseigner l'email pour inviter
 * 4. invitation en attente (SP-578) : compte créé, jamais activé
 * 5. actif
 *
 * @ticket SP-629
 */

export type EmployeeAccessStatus =
  | 'inactive'
  | 'bounced'
  | 'no-access'
  | 'invitation-pending'
  | 'active'

export interface EmployeeAccessInput {
  isActive: boolean
  /** `isEmailVerified` absent : traité comme activé, comme avant SP-629 */
  user?: { isEmailVerified?: boolean } | null
  lastBounce?: unknown
}

export function getEmployeeAccessStatus(
  employee: EmployeeAccessInput
): EmployeeAccessStatus {
  if (!employee.isActive) return 'inactive'
  if (employee.lastBounce) return 'bounced'
  if (!employee.user) return 'no-access'
  if (employee.user.isEmailVerified === false) return 'invitation-pending'
  return 'active'
}

/**
 * Employés sélectionnés pour un créneau qui ne le verront pas, faute de
 * compte. `hasAccess` absent : on ne sait pas, on ne signale rien.
 *
 * @ticket SP-629
 */
export function selectedWithoutAccess<
  T extends { id: string; hasAccess?: boolean },
>(selectedIds: readonly string[], employees: readonly T[]): T[] {
  const selected = new Set(selectedIds)
  return employees.filter(
    (employee) => selected.has(employee.id) && employee.hasAccess === false
  )
}
