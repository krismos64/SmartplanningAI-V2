/**
 * Page Dashboard Director
 *
 * Server Component qui affiche le tableau de bord global de l'entreprise
 * pour les directeurs avec KPIs, graphiques et liste des conges.
 *
 * @ticket SP-147
 */
import { auth } from '@/lib/auth'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { hasRequiredRole } from '@/lib/permissions'
import {
  getDirectorStats,
  countEmployeesBesidesUser,
  countEmployeesWithAccess,
  countConfirmedSchedules,
} from '@/lib/services/dashboard'
import { getEffectiveSessionData } from '@/lib/impersonation'
import { parseUserPreferences } from '@/lib/utils/preferences'

import { DirectorWelcome } from './_components/DirectorWelcome'
import { WelcomeDialog } from './_components/WelcomeDialog'
import { OnboardingChecklist } from './_components/OnboardingChecklist'
import { DirectorStats } from './_components/DirectorStats'
import { DirectorTeamsChart } from './_components/DirectorTeamsChart'
import { DirectorTrendsChart } from './_components/DirectorTrendsChart'
import { DirectorPendingLeaves } from './_components/DirectorPendingLeaves'
import { DirectorQuickActions } from './_components/DirectorQuickActions'
import type { PendingLeaveItem } from './_components/DirectorPendingLeaves'
import { PersonalTasksWidget } from '@/components/dashboard'
import { getPersonalTasksForWidget } from '@/lib/actions/personal-tasks'

export const metadata = {
  title: 'Dashboard Director | SmartPlanning',
  description:
    'Tableau de bord directeur - vue globale entreprise, equipes et conges',
}

/**
 * Composant d'erreur pour les cas d'echec
 */
function ErrorState({ message }: { message: string }) {
  return (
    <div className="flex min-h-[400px] flex-col items-center justify-center space-y-4">
      <div className="rounded-full bg-destructive/10 p-4">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-8 w-8 text-destructive"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      </div>
      <div className="text-center">
        <h2 className="text-lg font-semibold">Erreur de chargement</h2>
        <p className="mt-1 text-sm text-muted-foreground">{message}</p>
      </div>
    </div>
  )
}

/**
 * Composant pour entreprise non assignee
 */
function NoCompanyAssigned() {
  return (
    <div className="flex min-h-[400px] flex-col items-center justify-center space-y-4">
      <div className="rounded-full bg-warning/10 p-4">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-8 w-8 text-warning"
          aria-hidden="true"
        >
          <path d="M3 21h18" />
          <path d="M9 8h1" />
          <path d="M9 12h1" />
          <path d="M9 16h1" />
          <path d="M14 8h1" />
          <path d="M14 12h1" />
          <path d="M14 16h1" />
          <path d="M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16" />
        </svg>
      </div>
      <div className="text-center">
        <h2 className="text-lg font-semibold">Entreprise non configurée</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Votre compte n&apos;est pas associé à une entreprise.
        </p>
        <p className="text-sm text-muted-foreground">
          Contactez l&apos;administrateur pour configurer votre accès.
        </p>
      </div>
    </div>
  )
}

export default async function DirectorDashboardPage() {
  const session = await auth()

  if (!session?.user) {
    redirect('/login')
  }

  // SP-456 : résoudre les données effectives (impersonation cookie fallback)
  const effective = await getEffectiveSessionData(session)

  // Verification du role (DIRECTOR ou superieur)
  if (
    !hasRequiredRole(
      effective.role as import('@prisma/client').UserRole,
      'DIRECTOR'
    )
  ) {
    redirect('/app/dashboard')
  }

  // Recuperer l'utilisateur avec son entreprise
  const user = await prisma.user.findUnique({
    where: { id: effective.userId },
    include: {
      company: {
        select: {
          id: true,
          name: true,
        },
      },
      // Poste et date d'embauche pour l'etape « profil » de la checklist :
      // ces champs ne sont pas demandes a l'inscription.
      employee: {
        select: { jobTitle: true, hireDate: true },
      },
    },
  })

  // Afficher l'ecran de bienvenue une seule fois (premiere connexion)
  // Jamais pendant une session d'impersonation (support SYSTEM_ADMIN)
  const userPrefs = parseUserPreferences(user?.preferences)
  const shouldShowWelcome =
    !userPrefs.onboarding?.hasSeenWelcome && !session.user.isImpersonating

  // Verifier que l'utilisateur a une entreprise assignee
  if (!user?.company) {
    return <NoCompanyAssigned />
  }

  // Recuperer les statistiques via le service SP-144
  const statsResult = await getDirectorStats({
    userId: effective.userId,
    companyId: user.company.id,
  })

  // Gestion des erreurs du service
  if (!statsResult.success || !statsResult.data) {
    return <ErrorState message={statsResult.error ?? 'Erreur inconnue'} />
  }

  const stats = statsResult.data

  // Checklist de demarrage : un brouillon, invisible des employes, ne coche
  // pas l'etape planning (SP-629)
  const confirmedScheduleCount = await countConfirmedSchedules(user.company.id)

  // Etape « employes » : la fiche du dirigeant, creee a l'inscription, ne
  // compte pas comme une equipe saisie (SP-625)
  const otherEmployeeCount = await countEmployeesBesidesUser(
    user.company.id,
    user.id
  )

  // Etape « partager » : au moins un employe peut voir son planning, compte
  // actif ou invitation en attente (SP-629)
  const employeesWithAccessCount = await countEmployeesWithAccess(
    user.company.id,
    user.id
  )

  // Recuperer les 5 derniers conges en attente pour la liste
  const pendingLeaves = await prisma.leaveRequest.findMany({
    where: {
      companyId: user.company.id,
      status: 'PENDING',
    },
    include: {
      employee: {
        select: {
          firstName: true,
          lastName: true,
          team: {
            select: {
              name: true,
            },
          },
        },
      },
    },
    orderBy: {
      createdAt: 'desc',
    },
    take: 5,
  })

  // Transformer les conges pour le composant
  const pendingLeavesFormatted: PendingLeaveItem[] = pendingLeaves.map(
    (leave) => ({
      id: leave.id,
      employeeName: `${leave.employee.firstName} ${leave.employee.lastName}`,
      teamName: leave.employee.team?.name ?? 'Sans équipe',
      startDate: leave.startDate,
      endDate: leave.endDate,
      type: leave.type,
    })
  )

  // Nom d'affichage
  const displayName =
    user.name || session.user.email?.split('@')[0] || 'Directeur'

  // Recuperer les taches personnelles pour le widget (SP-420)
  const tasksResult = await getPersonalTasksForWidget(5)
  const personalTasks = tasksResult.success ? tasksResult.data : []
  const totalPendingCount = tasksResult.success ? personalTasks.length : 0

  return (
    <div className="space-y-6">
      {/* Ecran de bienvenue premiere connexion */}
      <WelcomeDialog open={shouldShowWelcome} userName={displayName} />

      {/* Message de bienvenue */}
      <DirectorWelcome
        userName={displayName}
        companyName={user.company.name}
        pendingLeaves={stats.pendingLeaveRequests}
        attendanceRate={stats.averageAttendanceRate}
        showHealth={otherEmployeeCount > 0}
      />

      {/* Checklist de demarrage tant que la configuration est incomplete */}
      <OnboardingChecklist
        hasTeam={stats.totalTeams > 0}
        hasEmployee={otherEmployeeCount > 0}
        hasSchedule={confirmedScheduleCount > 0}
        hasSharedPlanning={employeesWithAccessCount > 0}
      />

      {/* Grille de 6 KPIs */}
      <DirectorStats stats={stats} />

      {/* Charts en 2 colonnes */}
      <div className="grid gap-6 md:grid-cols-2">
        <DirectorTeamsChart
          teamStats={stats.teamStats}
          totalEmployees={stats.totalEmployees}
        />
        <DirectorTrendsChart employeeGrowth={stats.employeeGrowth} />
      </div>

      {/* Liste des conges en attente */}
      <DirectorPendingLeaves
        pendingLeaves={pendingLeavesFormatted}
        totalPending={stats.pendingLeaveRequests}
      />

      {/* Widget Taches Personnelles (SP-420) */}
      <PersonalTasksWidget
        initialTasks={personalTasks}
        totalPendingCount={totalPendingCount}
      />

      {/* Actions rapides */}
      <DirectorQuickActions pendingLeaves={stats.pendingLeaveRequests} />
    </div>
  )
}
