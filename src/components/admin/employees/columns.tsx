/**
 * Colonnes DataTable pour la liste des Employees
 *
 * @description Configuration des colonnes TanStack Table pour affichage CRUD Employees.
 * Inclut badges colorés pour departement, actions RBAC, tri et formatage dates.
 *
 * @ticket SP-152
 * @see Context7 - TanStack Table column definitions
 */

'use client'

import Link from 'next/link'
import { Column, ColumnDef } from '@tanstack/react-table'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import {
  MoreHorizontal,
  User,
  Users,
  Eye,
  Pencil,
  Trash2,
  Power,
  PowerOff,
  Phone,
  Mail,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Send,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import type { EmployeeWithCounts } from '@/lib/validations/employee'
import { getEmployeeAccessStatus } from '@/lib/utils/employee-access'
import { formatPhoneDisplay } from '@/lib/validations/common'

// ============================================================================
// Types pour les actions
// ============================================================================

export interface EmployeeActionsProps {
  onView?: (employee: EmployeeWithCounts) => void
  onEdit?: (employee: EmployeeWithCounts) => void
  onDelete?: (employee: EmployeeWithCounts) => void
  onToggleStatus?: (employee: EmployeeWithCounts) => void
  /** SP-578 : relance de l'invitation d'un compte jamais active */
  onResendInvitation?: (employee: EmployeeWithCounts) => void
  /** MANAGER ne peut pas supprimer, seulement desactiver */
  canDelete?: boolean
  /** Mode impersonation - desactive les actions de mutation */
  isImpersonating?: boolean
}

// ============================================================================
// Header de colonne triable
// ============================================================================

function SortableHeader<T>({
  column,
  label,
}: {
  column: Column<T>
  label: string
}) {
  const sorted = column.getIsSorted()
  return (
    <Button
      variant="ghost"
      onClick={() => column.toggleSorting(sorted === 'asc')}
      className="-ml-3 h-8 px-2"
    >
      {label}
      {sorted === 'asc' ? (
        <ArrowUp className="ml-1.5 h-4 w-4" />
      ) : sorted === 'desc' ? (
        <ArrowDown className="ml-1.5 h-4 w-4" />
      ) : (
        <ArrowUpDown className="ml-1.5 h-4 w-4 text-muted-foreground/50" />
      )}
    </Button>
  )
}

// ============================================================================
// Definition des colonnes
// ============================================================================

/**
 * Cree les colonnes pour la DataTable Employees
 *
 * @param actions - Callbacks pour les actions (view, edit, delete, toggleStatus)
 * @returns Definition des colonnes TanStack Table
 */
export function createEmployeeColumns(
  actions: EmployeeActionsProps = {}
): ColumnDef<EmployeeWithCounts>[] {
  const {
    onView,
    onEdit,
    onDelete,
    onToggleStatus,
    onResendInvitation,
    canDelete = true,
    isImpersonating = false,
  } = actions

  return [
    // Checkbox de selection
    {
      id: 'select',
      header: ({ table }) => (
        <Checkbox
          checked={
            table.getIsAllPageRowsSelected() ||
            (table.getIsSomePageRowsSelected() && 'indeterminate')
          }
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
          aria-label="Tout sélectionner"
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label="Sélectionner la ligne"
        />
      ),
      enableSorting: false,
      enableHiding: false,
    },

    // Nom complet de l'employe
    {
      accessorKey: 'lastName',
      header: ({ column }) => (
        <SortableHeader column={column} label="Employé" />
      ),
      cell: ({ row }) => {
        const employee = row.original
        return (
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10">
              {employee.user?.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={employee.user.image}
                  alt={`${employee.firstName} ${employee.lastName}`}
                  className="h-10 w-10 rounded-full object-cover"
                />
              ) : (
                <User className="h-5 w-5 text-primary" />
              )}
            </div>
            <span className="font-medium">
              {employee.firstName} {employee.lastName}
            </span>
          </div>
        )
      },
    },

    // Email
    {
      accessorKey: 'email',
      header: ({ column }) => <SortableHeader column={column} label="Email" />,
      cell: ({ row }) => {
        const email = row.original.email || row.original.user?.email
        if (!email) {
          return <span className="text-muted-foreground">-</span>
        }
        return (
          <a
            href={`mailto:${email}`}
            className="flex items-center gap-2 text-sm hover:underline"
          >
            <Mail className="h-4 w-4 text-muted-foreground" />
            {email}
          </a>
        )
      },
    },

    // Équipe
    {
      accessorKey: 'team.name',
      header: 'Équipe',
      enableSorting: false,
      cell: ({ row }) => {
        const team = row.original.team
        return (
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm">
              {team?.name || <span className="text-muted-foreground">-</span>}
            </span>
          </div>
        )
      },
    },

    // Téléphone
    {
      accessorKey: 'phone',
      header: 'Téléphone',
      enableSorting: false,
      cell: ({ row }) => {
        const phone = row.original.phone
        if (!phone) {
          return <span className="text-muted-foreground">-</span>
        }
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href={`tel:${phone}`}
                className="flex items-center gap-2 text-sm hover:underline"
              >
                <Phone className="h-4 w-4 text-muted-foreground" />
                {formatPhoneDisplay(phone)}
              </a>
            </TooltipTrigger>
            <TooltipContent>Appeler {formatPhoneDisplay(phone)}</TooltipContent>
          </Tooltip>
        )
      },
    },

    // Heures hebdomadaires
    {
      accessorKey: 'weeklyHours',
      header: ({ column }) => (
        <SortableHeader column={column} label="Heures/sem" />
      ),
      cell: ({ row }) => {
        const hours = row.original.weeklyHours
        return <span className="text-sm font-medium">{hours}h</span>
      },
    },

    // Date d'embauche
    {
      accessorKey: 'hireDate',
      header: ({ column }) => (
        <SortableHeader column={column} label="Embauché" />
      ),
      cell: ({ row }) => {
        const date = row.original.hireDate
        if (!date) {
          return <span className="text-muted-foreground">-</span>
        }
        return (
          <span className="text-sm text-muted-foreground">
            {format(new Date(date), 'dd MMM yyyy', { locale: fr })}
          </span>
        )
      },
    },

    // Statut actif/inactif
    {
      accessorKey: 'isActive',
      header: 'Statut',
      cell: ({ row }) => {
        const { isActive } = row.original
        const bounce = row.original.lastBounce
        // Priorites dans getEmployeeAccessStatus (SP-578, SP-579, SP-629)
        const access = getEmployeeAccessStatus(row.original)

        // SP-579 : le rebond prime sur l'invitation en attente. C'en est la
        // cause, et il appelle une action differente : corriger l'adresse
        // plutot que relancer vers la meme.
        if (access === 'bounced' && bounce) {
          const permanent = bounce.kind !== 'TRANSIENT'

          return (
            <Badge
              variant="outline"
              className="border-destructive text-destructive"
              title={
                permanent
                  ? `L'adresse ${bounce.email} a refusé le dernier email${bounce.status ? ` (${bounce.status})` : ''}. Corrigez-la avant de relancer.`
                  : `L'adresse ${bounce.email} n'a pas pu être jointe temporairement${bounce.status ? ` (${bounce.status})` : ''}. Réessayez plus tard.`
              }
            >
              {permanent ? 'Adresse invalide' : 'Envoi différé'}
            </Badge>
          )
        }

        // SP-629 : sans compte, l'employe figure dans les plannings sans
        // jamais les voir. Le badge mene a sa fiche, ou renseigner son email
        // lui envoie l'invitation.
        if (access === 'no-access') {
          const title =
            "Sans compte, ce collaborateur ne voit pas ses plannings. Renseignez son email pour l'inviter."
          if (isImpersonating) {
            return (
              <Badge variant="outline" title={title}>
                Sans accès
              </Badge>
            )
          }
          return (
            <Link
              href={`/app/dashboard/employees/${row.original.id}/edit`}
              title={title}
              aria-label={`Inviter ${row.original.firstName} ${row.original.lastName} : sans compte, ne voit pas ses plannings`}
              className="inline-flex min-h-11 items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Badge
                variant="outline"
                className="border-dashed border-muted-foreground text-muted-foreground hover:bg-muted"
              >
                Sans accès · Inviter
              </Badge>
            </Link>
          )
        }

        // SP-578 : une invitation jamais activee se voit ici. Sans ce badge,
        // un responsable croit son collaborateur operationnel alors que
        // celui-ci n'a jamais pu se connecter, et le lien expire en 48 h.
        if (access === 'invitation-pending') {
          return (
            <Badge
              variant="outline"
              className="border-amber-500 text-amber-700 dark:text-amber-400"
              title="Le compte a été créé mais l'invitation n'a pas encore été activée"
            >
              Invitation en attente
            </Badge>
          )
        }

        return (
          <Badge variant={isActive ? 'default' : 'secondary'}>
            {isActive ? 'Actif' : 'Inactif'}
          </Badge>
        )
      },
    },

    // Actions
    {
      id: 'actions',
      header: 'Actions',
      cell: ({ row }) => {
        const employee = row.original

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <span className="sr-only">Menu actions</span>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Actions</DropdownMenuLabel>
              <DropdownMenuSeparator />

              {onView && (
                <DropdownMenuItem onClick={() => onView(employee)}>
                  <Eye className="mr-2 h-4 w-4" />
                  Voir details
                </DropdownMenuItem>
              )}

              {onEdit && (
                <DropdownMenuItem
                  onClick={() => onEdit(employee)}
                  disabled={isImpersonating}
                  title={
                    isImpersonating
                      ? 'Non disponible en mode support'
                      : undefined
                  }
                >
                  <Pencil className="mr-2 h-4 w-4" />
                  Modifier
                </DropdownMenuItem>
              )}

              {/* SP-611 : la fiche d'un dirigeant ne se désactive pas */}
              {onToggleStatus &&
                !(employee.isActive && employee.user?.role === 'DIRECTOR') && (
                  <DropdownMenuItem
                    onClick={() => onToggleStatus(employee)}
                    disabled={isImpersonating}
                    title={
                      isImpersonating
                        ? 'Non disponible en mode support'
                        : undefined
                    }
                  >
                    {employee.isActive ? (
                      <>
                        <PowerOff className="mr-2 h-4 w-4" />
                        Désactiver
                      </>
                    ) : (
                      <>
                        <Power className="mr-2 h-4 w-4" />
                        Activer
                      </>
                    )}
                  </DropdownMenuItem>
                )}

              {/* SP-578 : proposee uniquement tant que le compte n'est pas active */}
              {onResendInvitation &&
                employee.user?.isEmailVerified === false &&
                (() => {
                  // SP-579 : sur un refus definitif, relancer vers la meme
                  // adresse echouera a l'identique. L'action reste accessible,
                  // le responsable pouvant vouloir reessayer, mais elle dit ce
                  // qu'il faut faire d'abord.
                  const blocked =
                    employee.lastBounce?.kind !== 'TRANSIENT'
                      ? employee.lastBounce
                      : null

                  return (
                    <DropdownMenuItem
                      onClick={() => onResendInvitation(employee)}
                      disabled={isImpersonating}
                      title={
                        isImpersonating
                          ? 'Non disponible en mode support'
                          : blocked
                            ? `L'adresse ${blocked.email} a refusé le dernier envoi. Modifiez-la avant de relancer.`
                            : undefined
                      }
                    >
                      <Send className="mr-2 h-4 w-4" />
                      {blocked
                        ? "Corriger l'adresse puis relancer"
                        : "Relancer l'invitation"}
                    </DropdownMenuItem>
                  )
                })()}

              {onDelete && canDelete && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => onDelete(employee)}
                    className="text-destructive focus:text-destructive"
                    disabled={isImpersonating}
                    title={
                      isImpersonating
                        ? 'Non disponible en mode support'
                        : undefined
                    }
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Supprimer
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )
      },
    },
  ]
}
