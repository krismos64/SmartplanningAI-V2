/**
 * Tests unitaires pour onboarding.service.ts
 *
 * La checklist de démarrage cochait « Ajouter votre premier employé » dès
 * l'inscription : le dirigeant a sa propre fiche, et le compteur valait 1.
 * Le comptage exclut désormais sa fiche, sans perdre les employés sans compte.
 *
 * SP-629 ajoute deux comptages : les employés qui peuvent voir leur planning,
 * et les créneaux confirmés seuls.
 *
 * @ticket SP-625, SP-629
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Prisma } from '@prisma/client'

const { employeeCount, scheduleCount } = vi.hoisted(() => ({
  employeeCount: vi.fn<(args: Prisma.EmployeeCountArgs) => Promise<number>>(),
  scheduleCount: vi.fn<(args: Prisma.ScheduleCountArgs) => Promise<number>>(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    employee: { count: employeeCount },
    schedule: { count: scheduleCount },
  },
}))

import {
  countConfirmedSchedules,
  countEmployeesBesidesUser,
  countEmployeesWithAccess,
} from '@/lib/services/dashboard/onboarding.service'

const COMPANY_ID = 'cl000000000000000company1'
const DIRECTOR_ID = 'cl00000000000000director1'

function lastWhere(): Prisma.EmployeeWhereInput {
  const args = employeeCount.mock.calls.at(-1)?.[0]
  if (!args?.where) throw new Error('employee.count appelé sans where')
  return args.where
}

describe('countEmployeesBesidesUser', () => {
  beforeEach(() => {
    employeeCount.mockReset()
  })

  it("renvoie le nombre de fiches autres que celle de l'utilisateur", async () => {
    employeeCount.mockResolvedValue(3)

    await expect(
      countEmployeesBesidesUser(COMPANY_ID, DIRECTOR_ID)
    ).resolves.toBe(3)
  })

  it("borne le comptage à l'entreprise et aux fiches actives", async () => {
    employeeCount.mockResolvedValue(0)

    await countEmployeesBesidesUser(COMPANY_ID, DIRECTOR_ID)

    const where = lastWhere()
    expect(where.companyId).toBe(COMPANY_ID)
    expect(where.isActive).toBe(true)
  })

  /**
   * Un `NOT: { userId }` exclurait en SQL les employés sans compte
   * (`NOT (NULL = $1)` vaut NULL), c'est-à-dire ceux que le dirigeant ajoute.
   * L'étape resterait alors ouverte pour toujours.
   */
  it('compte les employés sans compte utilisateur (userId NULL)', async () => {
    employeeCount.mockResolvedValue(0)

    await countEmployeesBesidesUser(COMPANY_ID, DIRECTOR_ID)

    const where = lastWhere()
    expect(where.NOT).toBeUndefined()
    expect(where.OR).toEqual([
      { userId: null },
      { userId: { not: DIRECTOR_ID } },
    ])
  })
})

describe('countEmployeesWithAccess', () => {
  beforeEach(() => {
    employeeCount.mockReset()
  })

  it("borne le comptage à l'entreprise et aux fiches actives", async () => {
    employeeCount.mockResolvedValue(2)

    await expect(
      countEmployeesWithAccess(COMPANY_ID, DIRECTOR_ID)
    ).resolves.toBe(2)

    const where = lastWhere()
    expect(where.companyId).toBe(COMPANY_ID)
    expect(where.isActive).toBe(true)
  })

  /**
   * Le comportement réel face à NULL se prouve sur base réelle, dans
   * `__tests__/integration/onboarding-access.test.ts`. Ce test garde la forme.
   */
  it('écarte les fiches sans compte et celle du dirigeant', async () => {
    employeeCount.mockResolvedValue(0)

    await countEmployeesWithAccess(COMPANY_ID, DIRECTOR_ID)

    expect(lastWhere().AND).toEqual([
      { userId: { not: null } },
      { userId: { not: DIRECTOR_ID } },
    ])
  })
})

describe('countConfirmedSchedules', () => {
  beforeEach(() => {
    scheduleCount.mockReset()
  })

  it("ne compte que les créneaux confirmés de l'entreprise", async () => {
    scheduleCount.mockResolvedValue(4)

    await expect(countConfirmedSchedules(COMPANY_ID)).resolves.toBe(4)

    expect(scheduleCount.mock.calls.at(-1)?.[0]?.where).toEqual({
      companyId: COMPANY_ID,
      status: 'CONFIRMED',
    })
  })
})
