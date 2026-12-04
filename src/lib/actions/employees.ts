/**
 * Server Actions CRUD pour Employees
 *
 * @description Actions avec RBAC multi-role pour gestion des employes.
 * - SUPER_ADMIN : Acces a tous les employes de toutes les companies
 * - DIRECTOR : Acces uniquement aux employes de sa company
 * - MANAGER : Acces uniquement aux employes de ses equipes
 * - EMPLOYEE : Aucun acces
 *
 * @ticket SP-152, SP-439
 * @see Context7 - Next.js 15 Server Actions + Prisma dynamic WHERE
 */

'use server'

import crypto from 'crypto'

import { revalidatePath } from 'next/cache'
import { prisma } from '@/lib/prisma'
import { UserRole, NotificationType, type Prisma } from '@prisma/client'
import { auth } from '@/lib/auth'
import { getEffectiveSessionData } from '@/lib/impersonation'
import {
  validateData,
  getPaginationParams,
  formatPaginatedResult,
  handlePrismaError,
} from './crud-helpers'
import {
  createEmployeeSchema,
  updateEmployeeSchema,
  employeeFiltersSchema,
  resendInvitationByEmployeeSchema,
  type CreateEmployeeInput,
  type UpdateEmployeeInput,
  type EmployeeFilters,
  type EmployeeWithCounts,
  type UpdateEmployeeResult,
} from '@/lib/validations/employee'
import type {
  CrudActionResult,
  DeleteActionResult,
  ListActionResult,
  ListQueryParams,
} from '@/types'
import { logAuditAction } from '@/lib/services/audit'
import { syncEmployeeCountToStripe } from '@/lib/services/stripe'
import {
  trackFirstEmployeeIfApplicable,
  trackCompanyMilestone,
} from '@/lib/services/funnel-milestones.service'
import { assertNotImpersonating } from '@/lib/impersonation'
import { hashPassword } from '@/lib/password'
import { sendInvitationEmail } from '@/lib/email/templates/invitation'
import {
  describeEmailChangeOutcome,
  requestEmployeeEmailChange,
} from '@/lib/services/email-change.service'
import { emitNotification } from '@/lib/notifications/emit-notification'
import { resetPasswordSchema } from '@/lib/validations'
import { invalidateDashboardCache, invalidateEmployeesCache } from '@/lib/cache'
import { getDeactivationBlock } from '@/lib/utils/employee-deactivation'

// ============================================================================
// Types internes
// ============================================================================

/**
 * Utilisateur authentifie avec contexte RBAC
 */
interface AuthenticatedUser {
  id: string
  role: UserRole
  companyId: string | null
  employeeId: string | null
  teamId: string | null
  managedTeamIds: string[]
}

/**
 * Resultat de verification d'acces
 */
type AccessCheckResult =
  | { success: true; user: AuthenticatedUser }
  | { success: false; error: string }

// ============================================================================
// Fonctions d'authentification et RBAC
// ============================================================================

/**
 * Roles autorises pour acceder aux employees (pas EMPLOYEE)
 */
const ALLOWED_ROLES: UserRole[] = ['SYSTEM_ADMIN', 'DIRECTOR', 'MANAGER']

/**
 * Verifie l'authentification et recupere le contexte RBAC complet
 *
 * Pour un MANAGER, recupere son employeeId et ses equipes gerees.
 */
async function getAuthenticatedUser(): Promise<AccessCheckResult> {
  try {
    const session = await auth()

    if (!session?.user?.id) {
      return {
        success: false,
        error: 'Vous devez être connecté pour effectuer cette action',
      }
    }

    // SP-456 : résoudre les données effectives (impersonation cookie fallback)
    const effective = await getEffectiveSessionData(session)
    const role = effective.role as UserRole

    // Verifie que le role est autorise
    if (!ALLOWED_ROLES.includes(role)) {
      return {
        success: false,
        error: "Vous n'avez pas les permissions nécessaires",
      }
    }

    const userId = effective.userId
    const companyId = effective.companyId

    // Pour un MANAGER, on doit recuperer son employeeId et ses equipes gerees
    let employeeId: string | null = null
    let teamId: string | null = null
    let managedTeamIds: string[] = []

    if (role === 'MANAGER') {
      const employee = await prisma.employee.findUnique({
        where: { userId },
        select: {
          id: true,
          teamId: true,
          managedTeams: {
            select: { id: true },
          },
        },
      })

      if (employee) {
        employeeId = employee.id
        teamId = employee.teamId
        managedTeamIds = employee.managedTeams.map((t) => t.id)
      }

      // Si le manager n'a pas d'equipes, il ne peut pas voir d'employes
      if (managedTeamIds.length === 0) {
        return {
          success: false,
          error: 'Vous ne gérez aucune équipe',
        }
      }
    }

    return {
      success: true,
      user: {
        id: userId,
        role,
        companyId,
        employeeId,
        teamId,
        managedTeamIds,
      },
    }
  } catch (error) {
    console.error('[getAuthenticatedUser] Error:', error)
    return {
      success: false,
      error: 'Erreur de vérification des permissions',
    }
  }
}

/**
 * Authentification pour les fonctions select (dropdowns) qui acceptent aussi les EMPLOYEE.
 * Un EMPLOYEE peut consulter la liste de son equipe pour les filtres planning.
 */
async function getAuthenticatedUserForSelect(): Promise<AccessCheckResult> {
  try {
    const session = await auth()

    if (!session?.user?.id) {
      return {
        success: false,
        error: 'Vous devez être connecté pour effectuer cette action',
      }
    }

    // SP-456 : résoudre les données effectives (impersonation cookie fallback)
    const effective = await getEffectiveSessionData(session)
    const role = effective.role as UserRole
    const userId = effective.userId
    const companyId = effective.companyId

    let employeeId: string | null = null
    let teamId: string | null = null
    let managedTeamIds: string[] = []

    if (role === 'MANAGER' || role === 'EMPLOYEE') {
      const employee = await prisma.employee.findUnique({
        where: { userId },
        select: {
          id: true,
          teamId: true,
          managedTeams: {
            select: { id: true },
          },
        },
      })

      if (employee) {
        employeeId = employee.id
        teamId = employee.teamId
        managedTeamIds = employee.managedTeams.map((t) => t.id)
      }
    }

    return {
      success: true,
      user: {
        id: userId,
        role,
        companyId,
        employeeId,
        teamId,
        managedTeamIds,
      },
    }
  } catch (error) {
    console.error('[getAuthenticatedUserForSelect] Error:', error)
    return {
      success: false,
      error: 'Erreur de vérification des permissions',
    }
  }
}

/**
 * Construit la clause WHERE Prisma selon le role utilisateur
 *
 * - SUPER_ADMIN : pas de filtre (tous les employes)
 * - DIRECTOR : filtre par companyId
 * - MANAGER : filtre par teamId IN managedTeamIds
 */
function buildRBACWhereClause(
  user: AuthenticatedUser,
  filters: EmployeeFilters
): Record<string, unknown> {
  const where: Record<string, unknown> = {}

  // Filtre RBAC selon le role
  switch (user.role) {
    case 'SYSTEM_ADMIN':
      // SUPER_ADMIN : peut filtrer par companyId optionnellement
      if (filters.companyId) {
        where.companyId = filters.companyId
      }
      break

    case 'DIRECTOR':
      // DIRECTOR : uniquement sa company
      if (!user.companyId) {
        throw new Error('Utilisateur sans company associée')
      }
      where.companyId = user.companyId
      break

    case 'MANAGER':
      // MANAGER : uniquement ses equipes
      where.teamId = { in: user.managedTeamIds }
      break
  }

  // Filtres additionnels (communs a tous les roles)
  if (filters.teamId) {
    // Pour MANAGER, verifie que l'equipe est dans ses equipes gerees
    if (user.role === 'MANAGER') {
      if (!user.managedTeamIds.includes(filters.teamId)) {
        throw new Error("Vous n'avez pas accès à cette équipe")
      }
    }
    where.teamId = filters.teamId
  }

  if (filters.department) {
    where.department = filters.department
  }

  if (filters.isActive !== undefined) {
    where.isActive = filters.isActive
  }

  if (filters.skill) {
    where.skills = { has: filters.skill }
  }

  // Recherche textuelle
  if (filters.search) {
    where.OR = [
      { firstName: { contains: filters.search, mode: 'insensitive' } },
      { lastName: { contains: filters.search, mode: 'insensitive' } },
      { jobTitle: { contains: filters.search, mode: 'insensitive' } },
    ]
  }

  return where
}

/**
 * Verifie que l'utilisateur a acces a un employe specifique
 */
async function canAccessEmployee(
  user: AuthenticatedUser,
  employeeId: string
): Promise<{ hasAccess: boolean; employee?: EmployeeWithCounts }> {
  const employee = await prisma.employee.findUnique({
    where: { id: employeeId },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          isEmailVerified: true,
          role: true, // SP-611 : garde de désactivation
        },
      },
      company: {
        select: {
          id: true,
          name: true,
        },
      },
      team: {
        select: {
          id: true,
          name: true,
        },
      },
      _count: {
        select: {
          schedules: true,
          leaveRequests: true,
        },
      },
    },
  })

  if (!employee) {
    return { hasAccess: false }
  }

  // Verification selon le role
  switch (user.role) {
    case 'SYSTEM_ADMIN':
      return { hasAccess: true, employee }

    case 'DIRECTOR':
      if (employee.companyId !== user.companyId) {
        return { hasAccess: false }
      }
      return { hasAccess: true, employee }

    case 'MANAGER':
      if (!employee.teamId || !user.managedTeamIds.includes(employee.teamId)) {
        return { hasAccess: false }
      }
      return { hasAccess: true, employee }

    default:
      return { hasAccess: false }
  }
}

/**
 * Attache a chaque employe le dernier email refuse vers son adresse.
 *
 * SP-579, lot 3. `EmailLog` ne porte pas de relation vers `Employee`, le
 * rapprochement se fait donc par adresse, comme le fait deja la releve IMAP.
 *
 * Une seule requete pour toute la page plutot qu'une par employe : la liste
 * affiche jusqu'a 100 lignes, et autant d'allers-retours seraient payes a
 * chaque chargement.
 *
 * Le signal ne remonte que si le dernier envoi vers cette adresse a rebondi.
 * Un envoi accepte posterieurement l'efface, ce qui fait disparaitre l'alerte
 * des qu'une adresse corrigee recoit son premier email.
 */
async function attachLastBounce<
  T extends { email: string | null; user?: { email: string } | null },
>(employees: T[], companyId: string | null): Promise<T[]> {
  // Adresses reellement portees par la page, en minuscules : la releve IMAP
  // normalise de la meme facon.
  const emails = [
    ...new Set(
      employees
        .map((e) => (e.email ?? e.user?.email ?? '').trim().toLowerCase())
        .filter(Boolean)
    ),
  ]

  if (emails.length === 0) return employees

  // Le signal est un confort d'affichage : son echec ne doit jamais faire
  // tomber la liste des employes, qui est une fonction centrale.
  let logs: {
    recipientEmail: string
    status: string
    sentAt: Date
    metadata: unknown
  }[]

  try {
    logs = await prisma.emailLog.findMany({
      where: {
        recipientEmail: { in: emails },
        // Isolation : un SYSTEM_ADMIN voit toutes les entreprises, les autres
        // sont bornes a la leur. Meme pattern que le reste du fichier.
        ...(companyId ? { companyId } : {}),
      },
      orderBy: { sentAt: 'desc' },
      select: {
        recipientEmail: true,
        status: true,
        sentAt: true,
        metadata: true,
      },
    })
  } catch (error) {
    console.error('[attachLastBounce] Lecture EmailLog echouee:', error)
    return employees
  }

  if (!Array.isArray(logs)) return employees

  // Seul le dernier envoi par adresse compte, d'ou le tri decroissant et le
  // premier gagnant.
  const latest = new Map<string, (typeof logs)[number]>()
  for (const log of logs) {
    const key = log.recipientEmail.toLowerCase()
    if (!latest.has(key)) latest.set(key, log)
  }

  return employees.map((employee) => {
    const email = (employee.email ?? employee.user?.email ?? '')
      .trim()
      .toLowerCase()
    const log = email ? latest.get(email) : undefined

    if (!log || log.status !== 'BOUNCED') {
      return { ...employee, lastBounce: null }
    }

    const bounce = (log.metadata as { bounce?: Record<string, unknown> } | null)
      ?.bounce

    return {
      ...employee,
      lastBounce: {
        email: log.recipientEmail,
        status: typeof bounce?.status === 'string' ? bounce.status : undefined,
        kind:
          bounce?.kind === 'PERMANENT' || bounce?.kind === 'TRANSIENT'
            ? bounce.kind
            : undefined,
        sentAt: log.sentAt,
      },
    }
  })
}

// ============================================================================
// LIST - Recuperer les Employees avec pagination
// ============================================================================

/**
 * Liste les Employees avec pagination, tri et filtres RBAC
 *
 * @param params - Parametres de pagination et tri
 * @param filters - Filtres optionnels
 * @returns Liste paginee des Employees selon le role
 */
export async function listEmployees(
  params: ListQueryParams = {},
  filters: EmployeeFilters = {}
): Promise<ListActionResult<EmployeeWithCounts>> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const user = authResult.user

  try {
    // Valide les filtres
    const filtersValidation = validateData(employeeFiltersSchema, filters)
    const validFilters = filtersValidation.success ? filtersValidation.data : {}

    // Construit la clause WHERE avec RBAC
    const where = buildRBACWhereClause(user, validFilters)

    // Pagination Prisma
    const { skip, take, orderBy } = getPaginationParams(params)

    // Tri par relation → format Prisma nested
    const sortOrder = params.sortOrder ?? 'asc'
    let resolvedOrderBy: Record<string, unknown>
    if (params.sortBy === 'team.name') {
      resolvedOrderBy = { team: { name: sortOrder } }
    } else if (params.sortBy === 'email') {
      resolvedOrderBy = { user: { email: sortOrder } }
    } else {
      resolvedOrderBy = orderBy ?? { createdAt: 'desc' }
    }

    // Requetes paralleles : count + data
    const [total, employees] = await Promise.all([
      prisma.employee.count({ where }),
      prisma.employee.findMany({
        where,
        skip,
        take,
        orderBy: resolvedOrderBy,
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
              isEmailVerified: true,
              role: true, // SP-611 : garde de désactivation
            },
          },
          company: {
            select: {
              id: true,
              name: true,
            },
          },
          team: {
            select: {
              id: true,
              name: true,
            },
          },
          _count: {
            select: {
              schedules: true,
              leaveRequests: true,
            },
          },
        },
      }),
    ])

    // SP-579 : signale une adresse ayant refuse le dernier email envoye
    const withBounces = await attachLastBounce(employees, user.companyId)

    return {
      success: true,
      data: formatPaginatedResult(withBounces, total, params),
    }
  } catch (error) {
    console.error('[listEmployees] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// GET - Recuperer un Employee par ID
// ============================================================================

/**
 * Recupere les details d'un Employee
 *
 * @param id - ID de l'Employee
 * @returns Details complets de l'Employee
 */
export async function getEmployee(
  id: string
): Promise<CrudActionResult<EmployeeWithCounts>> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const user = authResult.user

  try {
    const { hasAccess, employee } = await canAccessEmployee(user, id)

    if (!hasAccess || !employee) {
      return {
        success: false,
        error: 'Employé non trouvé ou accès non autorisé',
      }
    }

    // SP-579 : meme signal que dans la liste, pour la fiche individuelle
    const [withBounce] = await attachLastBounce([employee], user.companyId)

    return {
      success: true,
      data: withBounce ?? employee,
    }
  } catch (error) {
    console.error('[getEmployee] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// CREATE - Creer un nouvel Employee
// ============================================================================

/**
 * Cree un nouvel Employee
 *
 * - SUPER_ADMIN : peut creer dans n'importe quelle company
 * - DIRECTOR : peut creer dans sa company uniquement
 * - MANAGER : peut creer uniquement dans ses equipes (teamId obligatoire)
 *
 * @param data - Donnees du formulaire
 * @returns Employee cree
 */
export async function createEmployee(
  data: CreateEmployeeInput
): Promise<CrudActionResult<EmployeeWithCounts>> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const impersonationBlock = await assertNotImpersonating()
  if (impersonationBlock) return impersonationBlock

  const user = authResult.user

  try {
    // Validation Zod
    const validation = validateData(createEmployeeSchema, data)
    if (!validation.success) {
      return {
        success: false,
        error: validation.error,
        field: validation.field,
      }
    }

    const validData = validation.data

    // Verification RBAC pour la creation
    switch (user.role) {
      case 'SYSTEM_ADMIN':
        // Peut creer n'importe ou
        break

      case 'DIRECTOR':
        // Doit creer dans sa company
        if (!user.companyId) {
          return {
            success: false,
            error: 'Utilisateur sans company associée',
          }
        }
        if (validData.companyId !== user.companyId) {
          return {
            success: false,
            error:
              'Vous ne pouvez créer des employés que dans votre entreprise',
          }
        }
        break

      case 'MANAGER':
        // Doit creer dans une de ses equipes
        if (!validData.teamId) {
          return {
            success: false,
            error: "Vous devez affecter l'employé à une de vos équipes",
            field: 'teamId',
          }
        }
        if (!user.managedTeamIds.includes(validData.teamId)) {
          return {
            success: false,
            error: 'Vous ne pouvez créer des employés que dans vos équipes',
            field: 'teamId',
          }
        }
        // Verifie que l'equipe appartient a la bonne company
        const team = await prisma.team.findUnique({
          where: { id: validData.teamId },
          select: { companyId: true },
        })
        if (!team) {
          return {
            success: false,
            error: 'Équipe non trouvée',
            field: 'teamId',
          }
        }
        // Force la companyId a celle de l'equipe
        validData.companyId = team.companyId
        break
    }

    // RBAC role : un MANAGER ne peut creer que des EMPLOYEE
    if (
      user.role === 'MANAGER' &&
      validData.email &&
      validData.role &&
      validData.role !== 'EMPLOYEE'
    ) {
      return {
        success: false,
        error: 'En tant que manager, vous ne pouvez inviter que des employés',
        field: 'role',
      }
    }

    // Si email fourni : verifier unicite avant creation
    const normalizedEmail = validData.email?.trim().toLowerCase()
    if (normalizedEmail) {
      const existingUser = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      })
      if (existingUser) {
        return {
          success: false,
          error: 'Cet email est déjà associé à un compte',
          field: 'email',
        }
      }
    }

    // Recuperer le nom de l'entreprise pour l'email d'invitation
    const company = await prisma.company.findUnique({
      where: { id: validData.companyId },
      select: { id: true, name: true },
    })

    if (!company) {
      return {
        success: false,
        error: 'Entreprise non trouvée',
      }
    }

    // Determine le role du compte a creer
    const inviteRole = validData.role || 'EMPLOYEE'
    const roleAsUserRole =
      inviteRole === 'DIRECTOR'
        ? UserRole.DIRECTOR
        : inviteRole === 'MANAGER'
          ? UserRole.MANAGER
          : UserRole.EMPLOYEE

    // Creation en base (avec invitation si email fourni)
    let employee: EmployeeWithCounts
    let invitationToken: string | null = null

    if (normalizedEmail) {
      // Transaction atomique : Employee + User + VerificationToken
      const placeholderPassword = await hashPassword(crypto.randomUUID())
      const token = crypto.randomUUID()
      const expires = new Date(Date.now() + 48 * 60 * 60 * 1000) // 48h

      const result = await prisma.$transaction(async (tx) => {
        // 1. Creer le User
        const newUser = await tx.user.create({
          data: {
            email: normalizedEmail,
            name: `${validData.firstName} ${validData.lastName}`,
            password: placeholderPassword,
            role: roleAsUserRole,
            companyId: validData.companyId,
            isActive: true,
            isEmailVerified: false,
          },
        })

        // 2. Creer l'Employee lie au User
        const newEmployee = await tx.employee.create({
          data: {
            firstName: validData.firstName,
            lastName: validData.lastName,
            jobTitle: validData.jobTitle || null,
            department: validData.department || null,
            phone: validData.phone || null,
            email: normalizedEmail,
            hireDate: validData.hireDate ? new Date(validData.hireDate) : null,
            weeklyHours: validData.weeklyHours ?? 35,
            skills: validData.skills ?? [],
            companyId: validData.companyId,
            teamId: validData.teamId || null,
            userId: newUser.id,
            isActive: validData.isActive ?? true,
          },
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                image: true,
                isEmailVerified: true,
              },
            },
            company: {
              select: {
                id: true,
                name: true,
              },
            },
            team: {
              select: {
                id: true,
                name: true,
              },
            },
            _count: {
              select: {
                schedules: true,
                leaveRequests: true,
              },
            },
          },
        })

        // 3. Creer le VerificationToken (identifier = activate:{userId})
        await tx.verificationToken.create({
          data: {
            identifier: `activate:${newUser.id}`,
            token,
            expires,
          },
        })

        return newEmployee
      })

      employee = result
      invitationToken = token
    } else {
      // Pas d'email : creation Employee seul (comportement existant)
      employee = await prisma.employee.create({
        data: {
          firstName: validData.firstName,
          lastName: validData.lastName,
          jobTitle: validData.jobTitle || null,
          department: validData.department || null,
          phone: validData.phone || null,
          hireDate: validData.hireDate ? new Date(validData.hireDate) : null,
          weeklyHours: validData.weeklyHours ?? 35,
          skills: validData.skills ?? [],
          companyId: validData.companyId,
          teamId: validData.teamId || null,
          ...(validData.userId && { userId: validData.userId }),
          isActive: validData.isActive ?? true,
        },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
              isEmailVerified: true,
            },
          },
          company: {
            select: {
              id: true,
              name: true,
            },
          },
          team: {
            select: {
              id: true,
              name: true,
            },
          },
          _count: {
            select: {
              schedules: true,
              leaveRequests: true,
            },
          },
        },
      })
    }

    // SP-439 : Sync Stripe quantity (fire-and-forget)
    syncEmployeeCountToStripe(validData.companyId).catch((err) => {
      console.error('[SP-439] Stripe sync failed after employee creation:', err)
    })

    // SP-591 : etape 5 du tunnel, si c'est le premier collaborateur de
    // l'entreprise. `manual` distingue ce chemin de l'import CSV : les deux
    // n'ont pas le meme cout pour l'utilisateur, et savoir lequel decroche
    // oriente les corrections d'onboarding.
    trackFirstEmployeeIfApplicable(validData.companyId, 'manual').catch(
      console.error
    )

    // Audit trail (fire-and-forget)
    const roleLabels: Record<string, string> = {
      EMPLOYEE: 'Employé',
      MANAGER: 'Manager',
      DIRECTOR: 'Directeur',
    }
    logAuditAction({
      action: 'CREATE',
      entityType: 'EMPLOYEE',
      entityId: employee.id,
      userId: user.id,
      companyId: validData.companyId,
      details: {
        firstName: validData.firstName,
        lastName: validData.lastName,
        teamId: validData.teamId || null,
        ...(normalizedEmail && {
          invitation: true,
          email: normalizedEmail,
          role: inviteRole,
        }),
      },
    }).catch(console.error)

    // Envoi email d'invitation (fire-and-forget)
    if (normalizedEmail && invitationToken) {
      sendInvitationEmail({
        firstName: validData.firstName,
        email: normalizedEmail,
        token: invitationToken,
        companyName: company.name,
        roleName: roleLabels[inviteRole] || 'Employé',
        companyId: company.id,
      }).catch((err) => {
        console.error('[createEmployee] Invitation email failed:', err)
      })
    }

    // Revalide le cache Next.js + Redis (SP-480)
    revalidatePath('/app/dashboard/employees')
    if (data.companyId) {
      invalidateDashboardCache(data.companyId).catch(console.error)
      invalidateEmployeesCache(data.companyId).catch(console.error)
    }

    return {
      success: true,
      data: employee,
    }
  } catch (error) {
    console.error('[createEmployee] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
      field: prismaError.field,
    }
  }
}

// ============================================================================
// UPDATE - Modifier un Employee
// ============================================================================

/**
 * Met a jour un Employee existant
 *
 * Si l'adresse email change et que l'employé a un compte de connexion, le
 * changement est propagé au User via requestEmployeeEmailChange : réinvitation
 * immédiate si le compte n'a jamais été activé, sinon confirmation par le
 * collaborateur lui-même. Le résultat est remonté dans `emailChange` pour que
 * l'UI en informe la personne qui a fait la modification.
 *
 * @param data - Donnees avec ID obligatoire
 * @returns Employee mis a jour, et le déroulé du changement d'email le cas échéant
 */
export async function updateEmployee(
  data: UpdateEmployeeInput
): Promise<UpdateEmployeeResult> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const impersonationBlock = await assertNotImpersonating()
  if (impersonationBlock) return impersonationBlock

  const user = authResult.user

  try {
    // Validation Zod
    const validation = validateData(updateEmployeeSchema, data)
    if (!validation.success) {
      return {
        success: false,
        error: validation.error,
        field: validation.field,
      }
    }

    const { id, ...updateData } = validation.data

    // Verifie l'acces a l'employe
    const { hasAccess, employee: existing } = await canAccessEmployee(user, id)

    if (!hasAccess || !existing) {
      return {
        success: false,
        error: 'Employé non trouvé ou accès non autorisé',
      }
    }

    // SP-611 : le formulaire d'édition porte aussi le statut actif
    if (updateData.isActive === false && existing.isActive) {
      const block = getDeactivationBlock(existing, user.id)
      if (block) {
        return { success: false, error: block, field: 'isActive' }
      }
    }

    // Pour un MANAGER, verifie que si teamId change, c'est vers une de ses equipes
    if (user.role === 'MANAGER' && updateData.teamId) {
      if (!user.managedTeamIds.includes(updateData.teamId)) {
        return {
          success: false,
          error: "Vous ne pouvez affecter l'employé qu'à vos équipes",
          field: 'teamId',
        }
      }
    }

    // Changement d'adresse email : normaliser et verifier l'unicite AVANT
    // d'ecrire, sinon Employee.email divergerait de l'adresse de connexion.
    const normalizedEmail =
      updateData.email !== undefined
        ? updateData.email?.trim().toLowerCase() || null
        : undefined
    const emailHasChanged =
      normalizedEmail !== undefined &&
      normalizedEmail !== (existing.email?.toLowerCase() ?? null)

    if (emailHasChanged && normalizedEmail) {
      const conflictingUser = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      })

      if (conflictingUser && conflictingUser.id !== existing.userId) {
        return {
          success: false,
          error: 'Cet email est déjà associé à un compte',
          field: 'email',
        }
      }
    }

    // Mise a jour en base
    const employee = await prisma.employee.update({
      where: { id },
      data: {
        ...(updateData.firstName && { firstName: updateData.firstName }),
        ...(updateData.lastName && { lastName: updateData.lastName }),
        ...(updateData.jobTitle !== undefined && {
          jobTitle: updateData.jobTitle || null,
        }),
        ...(updateData.department !== undefined && {
          department: updateData.department || null,
        }),
        ...(updateData.phone !== undefined && {
          phone: updateData.phone || null,
        }),
        ...(normalizedEmail !== undefined && {
          email: normalizedEmail,
        }),
        ...(updateData.hireDate !== undefined && {
          hireDate: updateData.hireDate ? new Date(updateData.hireDate) : null,
        }),
        ...(updateData.weeklyHours !== undefined && {
          weeklyHours: updateData.weeklyHours,
        }),
        ...(updateData.skills !== undefined && { skills: updateData.skills }),
        ...(updateData.teamId !== undefined && {
          teamId: updateData.teamId || null,
        }),
        ...(updateData.isActive !== undefined && {
          isActive: updateData.isActive,
        }),
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
            isEmailVerified: true,
          },
        },
        company: {
          select: {
            id: true,
            name: true,
          },
        },
        team: {
          select: {
            id: true,
            name: true,
          },
        },
        _count: {
          select: {
            schedules: true,
            leaveRequests: true,
          },
        },
      },
    })

    // SP-444 : Audit trail (fire-and-forget)
    logAuditAction({
      action: 'UPDATE',
      entityType: 'EMPLOYEE',
      entityId: id,
      userId: user.id,
      companyId: existing.companyId,
      details: updateData as unknown as Prisma.InputJsonValue,
    }).catch(console.error)

    // Propager le changement d'adresse au compte de connexion. Volontairement
    // await (et non fire-and-forget) : le responsable doit savoir dans la
    // foulée si le collaborateur a encore une action à faire.
    let emailChangeInfo:
      | NonNullable<
          Extract<UpdateEmployeeResult, { success: true }>['emailChange']
        >
      | undefined

    // SP-629 : une fiche sans compte dont l'email est renseigné reçoit son
    // invitation, même si l'adresse n'a pas changé. C'est le cas d'une
    // adresse saisie avant ce correctif, qui n'avait rien déclenché.
    const emailToInvite = !existing.userId
      ? normalizedEmail === undefined
        ? (existing.email?.toLowerCase() ?? null)
        : normalizedEmail
      : null

    const emailToPropagate =
      emailToInvite ?? (emailHasChanged ? normalizedEmail : null)

    if (emailToPropagate) {
      const changeResult = await requestEmployeeEmailChange(
        id,
        emailToPropagate
      )

      if (!changeResult.success && emailToInvite) {
        // La fiche est enregistrée, l'invitation non : le dire, sinon le
        // responsable croit son collaborateur invité
        emailChangeInfo = {
          kind: 'NOT_INVITED',
          newEmail: emailToInvite,
          message: `Fiche enregistrée, mais l'invitation n'a pas pu partir : ${changeResult.error}`,
        }
      } else if (
        changeResult.success &&
        changeResult.outcome.kind !== 'NO_ACCOUNT'
      ) {
        const message = describeEmailChangeOutcome(changeResult.outcome)
        if (message) {
          emailChangeInfo = {
            kind: changeResult.outcome.kind,
            newEmail: changeResult.outcome.newEmail,
            message,
          }
        }
      } else if (!changeResult.success) {
        console.error(
          '[updateEmployee] Email change failed:',
          changeResult.error
        )
      }
    }

    // Revalide le cache Next.js + Redis (SP-480)
    revalidatePath('/app/dashboard/employees')
    revalidatePath(`/app/dashboard/employees/${id}`)
    // SP-629 : l'etape « Partager » de la checklist depend de cette action
    revalidatePath('/app/manager/dashboard')
    revalidatePath('/app/director/dashboard')
    invalidateDashboardCache(existing.companyId).catch(console.error)
    invalidateEmployeesCache(existing.companyId).catch(console.error)

    return {
      success: true,
      data: employee,
      ...(emailChangeInfo ? { emailChange: emailChangeInfo } : {}),
    }
  } catch (error) {
    console.error('[updateEmployee] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
      field: prismaError.field,
    }
  }
}

// ============================================================================
// DELETE - Supprimer un Employee
// ============================================================================

/**
 * Supprime un Employee
 *
 * ATTENTION : Seuls SUPER_ADMIN et DIRECTOR peuvent supprimer.
 * MANAGER peut seulement desactiver (soft delete via toggleEmployeeStatus).
 *
 * @param id - ID de l'Employee a supprimer
 * @returns Succes ou erreur
 */
export async function deleteEmployee(id: string): Promise<DeleteActionResult> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const impersonationBlock = await assertNotImpersonating()
  if (impersonationBlock) return impersonationBlock

  const user = authResult.user

  // MANAGER ne peut pas supprimer
  if (user.role === 'MANAGER') {
    return {
      success: false,
      error:
        'Vous ne pouvez pas supprimer des employés. Désactivez-les à la place.',
    }
  }

  try {
    // Verifie l'acces
    const { hasAccess, employee } = await canAccessEmployee(user, id)

    if (!hasAccess || !employee) {
      return {
        success: false,
        error: 'Employé non trouvé ou accès non autorisé',
      }
    }

    // Verifie s'il y a des dependances
    if (employee._count && employee._count.schedules > 0) {
      return {
        success: false,
        error: `Impossible de supprimer : ${employee._count.schedules} planning(s) associé(s). Désactivez l'employé à la place.`,
      }
    }

    // Suppression
    await prisma.employee.delete({
      where: { id },
    })

    // SP-439 : Sync Stripe quantity (fire-and-forget)
    syncEmployeeCountToStripe(employee.companyId).catch((err) => {
      console.error('[SP-439] Stripe sync failed after employee deletion:', err)
    })

    // SP-444 : Audit trail (fire-and-forget)
    logAuditAction({
      action: 'DELETE',
      entityType: 'EMPLOYEE',
      entityId: id,
      userId: user.id,
      companyId: employee.companyId,
      details: {
        firstName: employee.firstName,
        lastName: employee.lastName,
      },
    }).catch(console.error)

    // Revalide le cache Next.js + Redis (SP-480)
    revalidatePath('/app/dashboard/employees')
    invalidateDashboardCache(employee.companyId).catch(console.error)
    invalidateEmployeesCache(employee.companyId).catch(console.error)

    return { success: true }
  } catch (error) {
    console.error('[deleteEmployee] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// TOGGLE STATUS - Activer/Desactiver un Employee
// ============================================================================

/**
 * Active ou desactive un Employee (soft delete pour MANAGER)
 *
 * @param id - ID de l'Employee
 * @param isActive - Nouveau statut
 * @returns Employee mis a jour
 */
export async function toggleEmployeeStatus(
  id: string,
  isActive: boolean
): Promise<CrudActionResult<EmployeeWithCounts>> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const impersonationBlock = await assertNotImpersonating()
  if (impersonationBlock) return impersonationBlock

  const user = authResult.user

  try {
    // Verifie l'acces
    const { hasAccess, employee: existing } = await canAccessEmployee(user, id)

    if (!hasAccess || !existing) {
      return {
        success: false,
        error: 'Employé non trouvé ou accès non autorisé',
      }
    }

    // SP-611 : un dirigeant ne désactive ni sa fiche ni celle d'un dirigeant.
    // La réactivation reste permise, pour réparer une fiche déjà désactivée.
    if (!isActive) {
      const block = getDeactivationBlock(existing, user.id)
      if (block) {
        return { success: false, error: block }
      }
    }

    const employee = await prisma.employee.update({
      where: { id },
      data: { isActive },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
            isEmailVerified: true,
          },
        },
        company: {
          select: {
            id: true,
            name: true,
          },
        },
        team: {
          select: {
            id: true,
            name: true,
          },
        },
        _count: {
          select: {
            schedules: true,
            leaveRequests: true,
          },
        },
      },
    })

    // SP-439 : Sync Stripe quantity (fire-and-forget)
    syncEmployeeCountToStripe(existing.companyId).catch((err) => {
      console.error(
        '[SP-439] Stripe sync failed after employee status toggle:',
        err
      )
    })

    // SP-444 : Audit trail (fire-and-forget)
    logAuditAction({
      action: 'STATUS_CHANGE',
      entityType: 'EMPLOYEE',
      entityId: id,
      userId: user.id,
      companyId: existing.companyId,
      details: { from: !isActive, to: isActive },
    }).catch(console.error)

    // SP-480 : Email de notification de désactivation (fire-and-forget)
    // On n'envoie que si le compte est désactivé (pas à la réactivation)
    if (!isActive && employee.email) {
      const { sendEmployeeDeactivatedEmail } = await import(
        '@/lib/email/templates/account-notifications'
      )
      sendEmployeeDeactivatedEmail({
        firstName: employee.firstName,
        email: employee.email,
        companyName: employee.company?.name || 'SmartPlanning',
      }).catch(console.error)
    }

    revalidatePath('/app/dashboard/employees')
    revalidatePath(`/app/dashboard/employees/${id}`)

    return {
      success: true,
      data: employee,
    }
  } catch (error) {
    console.error('[toggleEmployeeStatus] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// GET EMPLOYEES BY TEAM - Pour les selects
// ============================================================================

/**
 * Recupere les employes d'une equipe (pour les selects)
 *
 * @param teamId - ID de l'equipe
 * @returns Liste des employes actifs de l'equipe
 */
export async function getEmployeesByTeam(
  teamId: string
): Promise<
  CrudActionResult<Pick<EmployeeWithCounts, 'id' | 'firstName' | 'lastName'>[]>
> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const user = authResult.user

  try {
    // Verifie l'acces a l'equipe
    if (user.role === 'MANAGER' && !user.managedTeamIds.includes(teamId)) {
      return {
        success: false,
        error: "Vous n'avez pas accès à cette équipe",
      }
    }

    if (user.role === 'DIRECTOR') {
      // Verifie que l'equipe appartient a sa company
      const team = await prisma.team.findUnique({
        where: { id: teamId },
        select: { companyId: true },
      })
      if (!team || team.companyId !== user.companyId) {
        return {
          success: false,
          error: "Vous n'avez pas accès à cette équipe",
        }
      }
    }

    const employees = await prisma.employee.findMany({
      where: {
        teamId,
        isActive: true,
        ...(user.companyId ? { companyId: user.companyId } : {}),
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
      },
      orderBy: { lastName: 'asc' },
    })

    return {
      success: true,
      data: employees,
    }
  } catch (error) {
    console.error('[getEmployeesByTeam] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// GET TEAMS FOR SELECT - Pour les formulaires
// ============================================================================

/**
 * Recupere les equipes accessibles pour les selects
 *
 * @returns Liste des equipes selon le role
 */
export async function getEmployeesForSelect(): Promise<
  CrudActionResult<
    {
      id: string
      firstName: string
      lastName: string
      weeklyHours: number
      image?: string | null
      /** Equipe de rattachement, pour filtrer les lignes de la grille (SP-601) */
      teamId?: string | null
      /** Compte de connexion lie : sans lui, l'employe ne voit pas ses plannings (SP-629) */
      hasAccess: boolean
    }[]
  >
> {
  const authResult = await getAuthenticatedUserForSelect()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const user = authResult.user

  try {
    const where: Record<string, unknown> = { isActive: true }

    switch (user.role) {
      case 'SYSTEM_ADMIN':
        break

      case 'DIRECTOR':
        where.companyId = user.companyId
        break

      case 'MANAGER':
        where.teamId = { in: user.managedTeamIds }
        break

      case 'EMPLOYEE':
        where.companyId = user.companyId
        if (user.teamId) {
          where.teamId = user.teamId
        } else {
          where.id = user.employeeId
        }
        break
    }

    const employees = await prisma.employee.findMany({
      where,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        weeklyHours: true,
        teamId: true,
        userId: true,
        user: {
          select: {
            image: true,
          },
        },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    })

    // Aplatir l'image du user vers l'employé
    const data = employees.map((emp) => ({
      id: emp.id,
      firstName: emp.firstName,
      lastName: emp.lastName,
      weeklyHours: emp.weeklyHours,
      teamId: emp.teamId,
      image: emp.user?.image ?? null,
      hasAccess: emp.userId !== null,
    }))

    return {
      success: true,
      data,
    }
  } catch (error) {
    console.error('[getEmployeesForSelect] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// BULK DELETE - Supprimer plusieurs Employees
// ============================================================================

/**
 * Resultat de la suppression en masse
 */
export interface BulkDeleteResult {
  deletedCount: number
  skippedNames: string[]
}

/**
 * Supprime plusieurs Employees en une seule operation
 *
 * ATTENTION : Seuls SUPER_ADMIN et DIRECTOR peuvent supprimer.
 * Les employes avec des schedules associes sont ignores.
 *
 * @param ids - IDs des Employees a supprimer
 * @returns Nombre supprimes + noms ignores
 */
export async function bulkDeleteEmployees(
  ids: string[]
): Promise<CrudActionResult<BulkDeleteResult>> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const impersonationBlock = await assertNotImpersonating()
  if (impersonationBlock) return impersonationBlock

  const user = authResult.user

  // MANAGER ne peut pas supprimer
  if (user.role === 'MANAGER') {
    return {
      success: false,
      error:
        'Vous ne pouvez pas supprimer des employés. Désactivez-les à la place.',
    }
  }

  if (!ids.length) {
    return {
      success: false,
      error: 'Aucun employé sélectionné',
    }
  }

  try {
    // Recupere les employes avec leurs counts pour verifier l'acces et les dependances
    // Filtrage companyId au niveau DB pour isolation multi-tenant
    const employees = await prisma.employee.findMany({
      where: {
        id: { in: ids },
        ...(user.companyId ? { companyId: user.companyId } : {}),
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        companyId: true,
        teamId: true,
        _count: {
          select: { schedules: true },
        },
      },
    })

    const toDelete: string[] = []
    const skippedNames: string[] = []
    const affectedCompanyIds = new Set<string>()

    for (const emp of employees) {
      // Verification RBAC
      let hasAccess = false
      switch (user.role) {
        case 'SYSTEM_ADMIN':
          hasAccess = true
          break
        case 'DIRECTOR':
          hasAccess = emp.companyId === user.companyId
          break
      }

      if (!hasAccess) {
        skippedNames.push(`${emp.firstName} ${emp.lastName}`)
        continue
      }

      toDelete.push(emp.id)
      affectedCompanyIds.add(emp.companyId)
    }

    // Suppression en batch : d'abord les dependances, puis les employes
    if (toDelete.length > 0) {
      await prisma.$transaction([
        prisma.team.updateMany({
          where: { managerId: { in: toDelete } },
          data: { managerId: null },
        }),
        prisma.leaveRequest.deleteMany({
          where: { employeeId: { in: toDelete } },
        }),
        prisma.schedule.deleteMany({
          where: { employeeId: { in: toDelete } },
        }),
        prisma.employee.deleteMany({
          where: { id: { in: toDelete } },
        }),
      ])

      // SP-439 : Sync Stripe quantity pour chaque company affectée (fire-and-forget)
      for (const cId of affectedCompanyIds) {
        syncEmployeeCountToStripe(cId).catch((err) => {
          console.error('[SP-439] Stripe sync failed after bulk delete:', err)
        })
      }

      // SP-444 : Audit trail pour chaque employé supprimé (fire-and-forget)
      for (const empId of toDelete) {
        logAuditAction({
          action: 'DELETE',
          entityType: 'EMPLOYEE',
          entityId: empId,
          userId: user.id,
          companyId: user.companyId ?? undefined,
          details: { bulk: true, totalDeleted: toDelete.length },
        }).catch(console.error)
      }
    }

    revalidatePath('/app/dashboard/employees')

    return {
      success: true,
      data: {
        deletedCount: toDelete.length,
        skippedNames,
      },
    }
  } catch (error) {
    console.error('[bulkDeleteEmployees] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// EXPORT CSV - Export des employés au format CSV (SP-333)
// ============================================================================

import { generateCsv, formatDateFr, type CsvColumn } from '@/lib/csv'
import type { CsvExportActionResult, EmployeeExportFilters } from '@/types'

/**
 * Type interne pour l'export CSV des employés
 */
interface EmployeeForCsvExport {
  firstName: string
  lastName: string
  email: string | null
  phone: string | null
  jobTitle: string | null
  department: string | null
  hireDate: Date | null
  weeklyHours: number
  isActive: boolean
  createdAt: Date
  team: {
    name: string
    manager: { firstName: string; lastName: string } | null
  } | null
  user: { email: string; role: string } | null
  leaveBalances: {
    paidLeaveTotal: number
    paidLeaveUsed: number
    rttTotal: number
    rttUsed: number
  }[]
}

/**
 * Formate le rôle en français
 */
function formatRoleFr(role: string | null | undefined): string {
  const roles: Record<string, string> = {
    DIRECTOR: 'Directeur',
    MANAGER: 'Manager',
    EMPLOYEE: 'Employé',
    SYSTEM_ADMIN: 'Administrateur',
  }
  return roles[role ?? ''] ?? 'Employé'
}

/**
 * Colonnes pour l'export CSV des employés
 */
const EMPLOYEE_CSV_COLUMNS: CsvColumn<EmployeeForCsvExport>[] = [
  { key: 'lastName', header: 'Nom' },
  { key: 'firstName', header: 'Prénom' },
  { key: (e) => e.email ?? e.user?.email ?? '', header: 'Email' },
  { key: (e) => (e.phone ? `="${e.phone}"` : ''), header: 'Téléphone' },
  { key: (e) => e.team?.name ?? '', header: 'Équipe' },
  { key: (e) => formatRoleFr(e.user?.role), header: 'Rôle' },
  { key: 'weeklyHours', header: 'H/sem' },
  {
    key: 'hireDate',
    header: 'Embauche',
    format: (v) => formatDateFr(v as Date | null),
  },
  {
    key: 'isActive',
    header: 'Statut',
    format: (v) => ((v as boolean) ? 'Actif' : 'Inactif'),
  },
]

/**
 * Exporte les employés au format CSV
 *
 * RBAC :
 * - SYSTEM_ADMIN : Tous les employés de tous les tenants
 * - DIRECTOR : Tous les employés de son entreprise
 * - MANAGER : Employés de ses équipes uniquement
 * - EMPLOYEE : Non autorisé
 *
 * @param filters - Filtres optionnels (teamId, isActive)
 * @returns Fichier CSV avec les employés
 *
 * @ticket SP-333
 */
export async function exportEmployeesCsv(
  filters?: EmployeeExportFilters
): Promise<CsvExportActionResult> {
  try {
    // 1️⃣ Vérifier l'authentification et les permissions
    const authResult = await getAuthenticatedUser()

    if (!authResult.success) {
      return { success: false, error: authResult.error }
    }

    const user = authResult.user

    // 2️⃣ Construire la requête avec RBAC
    const where: Record<string, unknown> = {}

    switch (user.role) {
      case 'SYSTEM_ADMIN':
        // Pas de filtre RBAC
        break

      case 'DIRECTOR':
        if (!user.companyId) {
          return {
            success: false,
            error: 'Utilisateur sans entreprise associée',
          }
        }
        where.companyId = user.companyId
        break

      case 'MANAGER':
        where.teamId = { in: user.managedTeamIds }
        break
    }

    // 3️⃣ Appliquer les filtres optionnels
    if (filters?.teamId) {
      // Pour MANAGER, vérifier que l'équipe est dans ses équipes gérées
      if (
        user.role === 'MANAGER' &&
        !user.managedTeamIds.includes(filters.teamId)
      ) {
        return { success: false, error: "Vous n'avez pas accès à cette équipe" }
      }
      where.teamId = filters.teamId
    }

    if (filters?.isActive !== undefined) {
      where.isActive = filters.isActive
    }

    // Filtre recherche textuelle
    if (filters?.search) {
      where.OR = [
        { firstName: { contains: filters.search, mode: 'insensitive' } },
        { lastName: { contains: filters.search, mode: 'insensitive' } },
        { email: { contains: filters.search, mode: 'insensitive' } },
        {
          user: {
            email: { contains: filters.search, mode: 'insensitive' },
          },
        },
      ]
    }

    // 4️⃣ Résoudre le tri (cohérent avec listEmployees)
    const sortOrder = filters?.sortOrder ?? 'asc'
    let exportOrderBy: Record<string, unknown>[]
    if (filters?.sortBy === 'email') {
      exportOrderBy = [{ user: { email: sortOrder } }]
    } else if (filters?.sortBy) {
      exportOrderBy = [{ [filters.sortBy]: sortOrder }]
    } else {
      exportOrderBy = [{ lastName: 'asc' }, { firstName: 'asc' }]
    }

    // 5️⃣ Récupérer les données enrichies
    const employees = await prisma.employee.findMany({
      where,
      select: {
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        jobTitle: true,
        department: true,
        hireDate: true,
        weeklyHours: true,
        isActive: true,
        createdAt: true,
        user: { select: { email: true, role: true } },
        team: {
          select: {
            name: true,
            manager: { select: { firstName: true, lastName: true } },
          },
        },
        leaveBalances: {
          where: { year: new Date().getFullYear() },
          select: {
            paidLeaveTotal: true,
            paidLeaveUsed: true,
            rttTotal: true,
            rttUsed: true,
          },
          take: 1,
        },
      },
      orderBy: exportOrderBy,
      take: 10000,
    })

    // 6️⃣ Construire le nom de fichier selon les filtres
    let companySlug = 'export'
    if (user.companyId) {
      const company = await prisma.company.findUnique({
        where: { id: user.companyId },
        select: { slug: true },
      })
      if (company) companySlug = company.slug
    }

    const filenameParts = ['employes', companySlug]

    if (filters?.teamId) {
      const teamName = employees[0]?.team?.name
      if (teamName) {
        const teamSlug = teamName
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
        filenameParts.push(teamSlug)
      }
    }

    if (filters?.isActive === true) {
      filenameParts.push('actifs')
    } else if (filters?.isActive === false) {
      filenameParts.push('inactifs')
    }

    // 7️⃣ Générer le CSV
    const result = generateCsv(
      employees as EmployeeForCsvExport[],
      EMPLOYEE_CSV_COLUMNS,
      {
        filename: filenameParts.join('-'),
      }
    )

    // 8️⃣ Log de traçabilité RGPD
    console.warn(
      `[exportEmployeesCsv] User ${user.id} (${user.role}) exported ${employees.length} employees at ${new Date().toISOString()}`
    )

    // SP-444 : Audit trail export RGPD (fire-and-forget)
    logAuditAction({
      action: 'EXPORT',
      entityType: 'EMPLOYEE',
      userId: user.id,
      companyId: user.companyId ?? undefined,
      details: {
        count: employees.length,
        filters: (filters ?? null) as Prisma.InputJsonValue,
      },
    }).catch(console.error)

    return { success: true, data: result }
  } catch (error) {
    console.error('[exportEmployeesCsv] Error:', error)
    return { success: false, error: "Erreur lors de l'export" }
  }
}

export async function getTeamsForSelect(): Promise<
  CrudActionResult<{ id: string; name: string }[]>
> {
  const authResult = await getAuthenticatedUserForSelect()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const user = authResult.user

  try {
    const where: Record<string, unknown> = {}

    switch (user.role) {
      case 'SYSTEM_ADMIN':
        // Toutes les equipes
        break

      case 'DIRECTOR':
        // Equipes de sa company
        where.companyId = user.companyId
        break

      case 'MANAGER':
        // Seulement ses equipes gerees
        where.id = { in: user.managedTeamIds }
        break

      case 'EMPLOYEE':
        // Seulement l'equipe de l'employe
        if (user.teamId) {
          where.id = user.teamId
        } else {
          return { success: true, data: [] }
        }
        break
    }

    const teams = await prisma.team.findMany({
      where,
      select: {
        id: true,
        name: true,
      },
      orderBy: { name: 'asc' },
    })

    return {
      success: true,
      data: teams,
    }
  } catch (error) {
    console.error('[getTeamsForSelect] Error:', error)
    const prismaError = handlePrismaError(error)
    return {
      success: false,
      error: prismaError.error,
    }
  }
}

// ============================================================================
// ACTIVATE ACCOUNT - Activation du compte invite
// ============================================================================

/**
 * Active un compte invite via token d'activation
 *
 * 1. Verifie le token et son expiration
 * 2. Met a jour le mot de passe et isEmailVerified
 * 3. Notifie les directeurs de l'entreprise (SSE)
 * 4. Audit trail
 */
export async function activateAccount(data: {
  token: string
  password: string
  confirmPassword: string
}): Promise<CrudActionResult<{ email: string }>> {
  try {
    // 1. Validation Zod
    const validationResult = resetPasswordSchema.safeParse(data)
    if (!validationResult.success) {
      const firstError = validationResult.error.errors[0]
      return {
        success: false,
        error: firstError?.message ?? 'Données invalides',
        field: firstError?.path[0]?.toString(),
      }
    }

    const { token, password } = validationResult.data

    // 2. Chercher le token en base
    const verificationToken = await prisma.verificationToken.findUnique({
      where: { token },
    })

    if (!verificationToken) {
      return {
        success: false,
        error: "Ce lien d'activation est invalide ou a déjà été utilisé.",
      }
    }

    // 3. Verifier que c'est un token d'activation
    if (!verificationToken.identifier.startsWith('activate:')) {
      return {
        success: false,
        error: "Ce lien n'est pas un lien d'activation de compte.",
      }
    }

    // 4. Verifier l'expiration
    if (verificationToken.expires < new Date()) {
      return {
        success: false,
        error: 'TOKEN_EXPIRED',
      }
    }

    // 5. Parser le userId depuis l'identifier
    const userId = verificationToken.identifier.replace('activate:', '')

    // 6. Chercher l'utilisateur
    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        companyId: true,
      },
    })

    if (!targetUser) {
      return {
        success: false,
        error: 'Utilisateur introuvable.',
      }
    }

    // 7. Hasher le mot de passe et activer le compte (transaction)
    const hashedPassword = await hashPassword(password)

    await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: {
          password: hashedPassword,
          isEmailVerified: true,
          emailVerified: new Date(),
        },
      }),
      prisma.verificationToken.delete({
        where: { token },
      }),
    ])

    // 8. Notifier les directeurs de l'entreprise (fire-and-forget)
    if (targetUser.companyId) {
      const roleLabels: Record<string, string> = {
        EMPLOYEE: 'Employé',
        MANAGER: 'Manager',
        DIRECTOR: 'Directeur',
        SYSTEM_ADMIN: 'Admin',
      }
      const roleName = roleLabels[targetUser.role] || targetUser.role

      prisma.user
        .findMany({
          where: {
            companyId: targetUser.companyId,
            role: UserRole.DIRECTOR,
            isActive: true,
            id: { not: targetUser.id },
          },
          select: { id: true },
        })
        .then(async (directors) => {
          for (const director of directors) {
            try {
              const notification = await prisma.notification.create({
                data: {
                  title: 'Compte activé',
                  message: `${targetUser.name || targetUser.email} (${roleName}) a activé son compte`,
                  type: NotificationType.SUCCESS,
                  priority: 'LOW',
                  relatedType: 'User',
                  relatedId: targetUser.id,
                  actionUrl: '/app/dashboard/employees',
                  userId: director.id,
                  companyId: targetUser.companyId!,
                },
              })
              emitNotification(director.id, notification)
            } catch (err) {
              console.error(
                '[activateAccount] Notification failed for director:',
                director.id,
                err
              )
            }
          }
        })
        .catch(console.error)
    }

    // 9. Audit trail (fire-and-forget)
    logAuditAction({
      action: 'STATUS_CHANGE',
      entityType: 'USER',
      entityId: targetUser.id,
      userId: targetUser.id,
      companyId: targetUser.companyId ?? undefined,
      details: {
        action: 'ACTIVATE_ACCOUNT',
        email: targetUser.email,
        role: targetUser.role,
      },
    }).catch(console.error)

    // 10. Email de bienvenue à l'employé activé (fire-and-forget, SP-480)
    if (targetUser.companyId) {
      const company = await prisma.company.findUnique({
        where: { id: targetUser.companyId },
        select: { name: true },
      })
      if (company) {
        const { sendEmployeeActivatedEmail } = await import(
          '@/lib/email/templates/account-notifications'
        )
        const activatedFirstName =
          targetUser.name?.split(' ')[0] || 'Utilisateur'
        sendEmployeeActivatedEmail({
          firstName: activatedFirstName,
          email: targetUser.email,
          companyName: company.name,
        }).catch(console.error)
      }
    }

    // SP-591 : etape 7 du tunnel. Une invitation acceptee prouve que le
    // dirigeant a reussi a embarquer un salarie, ce qui n'a rien d'acquis :
    // c'est precisement la ou l'onboarding Sunlight avait echoue (SP-578).
    if (targetUser.companyId) {
      trackCompanyMilestone(
        'funnel-invitation-accepted',
        targetUser.companyId
      ).catch(console.error)
    }

    return {
      success: true,
      data: { email: targetUser.email },
    }
  } catch (error) {
    console.error('[activateAccount] Error:', error)
    return {
      success: false,
      error: 'Une erreur est survenue. Veuillez réessayer.',
    }
  }
}

// ============================================================================
// RESEND INVITATION - Renvoyer l'email d'invitation
// ============================================================================

/**
 * Renvoie un email d'invitation avec un nouveau token
 *
 * 1. Cherche le token (meme expire)
 * 2. Identifie l'utilisateur associe
 * 3. Genere un nouveau token (supprime l'ancien)
 * 4. Renvoie l'email d'invitation
 */
export async function resendInvitation(data: {
  token: string
}): Promise<CrudActionResult<null>> {
  try {
    const { token } = data

    if (!token) {
      return {
        success: false,
        error: 'Token manquant.',
      }
    }

    // 1. Chercher le token en base (meme expire)
    const verificationToken = await prisma.verificationToken.findUnique({
      where: { token },
    })

    if (!verificationToken) {
      return {
        success: false,
        error: "Ce lien d'invitation est invalide ou a déjà été utilisé.",
      }
    }

    // 2. Verifier que c'est un token d'activation
    if (!verificationToken.identifier.startsWith('activate:')) {
      return {
        success: false,
        error: "Ce lien n'est pas un lien d'invitation.",
      }
    }

    // 3. Parser le userId
    const userId = verificationToken.identifier.replace('activate:', '')

    // 4. Chercher l'utilisateur et son entreprise
    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isEmailVerified: true,
        company: {
          select: { id: true, name: true },
        },
      },
    })

    if (!targetUser) {
      return {
        success: false,
        error: 'Utilisateur introuvable.',
      }
    }

    // Si deja active, pas besoin de renvoyer
    if (targetUser.isEmailVerified) {
      return {
        success: false,
        error: 'Ce compte est déjà activé.',
      }
    }

    // 5. Supprimer l'ancien token et creer un nouveau
    const newToken = crypto.randomUUID()
    const expires = new Date(Date.now() + 48 * 60 * 60 * 1000) // 48h

    await prisma.$transaction([
      prisma.verificationToken.delete({
        where: { token },
      }),
      prisma.verificationToken.create({
        data: {
          identifier: `activate:${userId}`,
          token: newToken,
          expires,
        },
      }),
    ])

    // 6. Renvoyer l'email d'invitation (fire-and-forget)
    const roleLabels: Record<string, string> = {
      EMPLOYEE: 'Employé',
      MANAGER: 'Manager',
      DIRECTOR: 'Directeur',
    }
    const firstName = targetUser.name?.split(' ')[0] || 'Utilisateur'

    sendInvitationEmail({
      firstName,
      email: targetUser.email,
      token: newToken,
      companyName: targetUser.company?.name || 'SmartPlanning',
      roleName: roleLabels[targetUser.role] || 'Employé',
      companyId: targetUser.company?.id,
    }).catch((err) => {
      console.error('[resendInvitation] Email failed:', err)
    })

    return {
      success: true,
      data: null,
    }
  } catch (error) {
    console.error('[resendInvitation] Error:', error)
    return {
      success: false,
      error: 'Une erreur est survenue. Veuillez réessayer.',
    }
  }
}

// ============================================================================
// RESEND INVITATION BY EMPLOYEE - Relance depuis la fiche employe
// ============================================================================

/**
 * Relance l'invitation d'un employe dont le compte n'est pas encore active.
 *
 * SP-578 : `resendInvitation` part du token, que seul l'invite possede. Un
 * dirigeant dont le collaborateur n'a jamais recu son email (adresse erronee,
 * message en spam) n'avait donc aucun moyen de relancer, et le token expirait
 * en silence au bout de 48 heures.
 *
 * Cette action part de l'employeeId et passe par `canAccessEmployee`, qui porte
 * le controle multi-tenant : un utilisateur ne relance jamais l'invitation d'un
 * employe d'une autre entreprise, ni d'une equipe qu'il ne gere pas.
 *
 * Le token existant est remplace, l'ancien lien cesse donc de fonctionner.
 */
export async function resendInvitationByEmployee(data: {
  employeeId: string
}): Promise<CrudActionResult<null>> {
  const authResult = await getAuthenticatedUser()

  if (!authResult.success) {
    return {
      success: false,
      error: authResult.error,
    }
  }

  const impersonationBlock = await assertNotImpersonating()
  if (impersonationBlock) return impersonationBlock

  const user = authResult.user

  try {
    const validation = validateData(resendInvitationByEmployeeSchema, data)
    if (!validation.success) {
      return {
        success: false,
        error: validation.error,
        field: validation.field,
      }
    }

    const { employeeId } = validation.data

    // Controle d'acces multi-tenant et RBAC
    const { hasAccess, employee } = await canAccessEmployee(user, employeeId)

    if (!hasAccess || !employee) {
      return {
        success: false,
        error: 'Employé non trouvé ou accès non autorisé',
      }
    }

    // Un EMPLOYEE ne relance l'invitation de personne, pas meme la sienne
    if (user.role === 'EMPLOYEE') {
      return {
        success: false,
        error: "Vous n'avez pas les droits pour relancer une invitation",
      }
    }

    if (!employee.userId) {
      return {
        success: false,
        error:
          "Cet employé n'a pas de compte utilisateur. Ajoutez-lui une adresse email pour l'inviter.",
      }
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: employee.userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isEmailVerified: true,
        company: { select: { id: true, name: true } },
      },
    })

    if (!targetUser) {
      return {
        success: false,
        error: 'Utilisateur introuvable.',
      }
    }

    if (targetUser.isEmailVerified) {
      return {
        success: false,
        error: 'Ce compte est déjà activé.',
      }
    }

    // Remplacer les tokens d'activation existants par un seul token neuf
    const newToken = crypto.randomUUID()
    const expires = new Date(Date.now() + 48 * 60 * 60 * 1000) // 48h

    await prisma.$transaction([
      prisma.verificationToken.deleteMany({
        where: { identifier: `activate:${targetUser.id}` },
      }),
      prisma.verificationToken.create({
        data: {
          identifier: `activate:${targetUser.id}`,
          token: newToken,
          expires,
        },
      }),
    ])

    const roleLabels: Record<string, string> = {
      EMPLOYEE: 'Employé',
      MANAGER: 'Manager',
      DIRECTOR: 'Directeur',
    }
    const firstName = targetUser.name?.split(' ')[0] || 'Utilisateur'

    // Fire-and-forget, conformement au pattern email du projet
    sendInvitationEmail({
      firstName,
      email: targetUser.email,
      token: newToken,
      companyName: targetUser.company?.name || 'SmartPlanning',
      roleName: roleLabels[targetUser.role] || 'Employé',
      companyId: targetUser.company?.id,
    }).catch((err) => {
      console.error('[resendInvitationByEmployee] Email failed:', err)
    })

    revalidatePath('/app/dashboard/employees')
    revalidatePath(`/app/dashboard/employees/${employeeId}`)

    return {
      success: true,
      data: null,
    }
  } catch (error) {
    console.error('[resendInvitationByEmployee] Error:', error)
    return {
      success: false,
      error: 'Une erreur est survenue. Veuillez réessayer.',
    }
  }
}
