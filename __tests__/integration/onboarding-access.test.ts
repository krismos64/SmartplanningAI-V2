/**
 * Étapes « publier » et « partager » de la checklist, sur une vraie base
 *
 * Le comptage des employés qui voient leur planning repose sur la façon dont
 * Postgres traite NULL : un employé sans compte a un `userId` NULL, et une
 * comparaison avec NULL n'est ni vraie ni fausse. Un mock de Prisma ne le
 * reproduit pas, d'où ces tests sur base réelle.
 *
 * @ticket SP-629
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { prisma } from '@/lib/prisma'
import {
  countConfirmedSchedules,
  countEmployeesWithAccess,
} from '@/lib/services/dashboard/onboarding.service'

const DAY = new Date('2031-04-02T00:00:00.000Z')
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

let companyId = ''
let otherCompanyId = ''
let directorId = ''
let withoutAccessId = ''
const userIds: string[] = []

async function createUser(label: string): Promise<string> {
  const user = await prisma.user.create({
    data: {
      email: `sp629-${label}-${suffix}@integration.test`,
      password: 'hash-sans-usage',
    },
  })
  userIds.push(user.id)
  return user.id
}

beforeAll(async () => {
  const [company, otherCompany] = await Promise.all([
    prisma.company.create({
      data: { name: 'SP-629 accès', slug: `sp629-acces-${suffix}` },
    }),
    prisma.company.create({
      data: { name: 'SP-629 voisine', slug: `sp629-voisine-${suffix}` },
    }),
  ])
  companyId = company.id
  otherCompanyId = otherCompany.id

  directorId = await createUser('dirigeant')
  await prisma.employee.create({
    data: {
      firstName: 'Camille',
      lastName: 'Dirigeant',
      companyId,
      userId: directorId,
    },
  })

  // Le cas de 25 fiches sur 25 en production : ni email ni compte
  const withoutAccess = await prisma.employee.create({
    data: { firstName: 'Léa', lastName: 'SansAcces', companyId },
  })
  withoutAccessId = withoutAccess.id
})

afterAll(async () => {
  // Les fiches partent avec leur entreprise, les comptes à la main
  await prisma.company.deleteMany({
    where: { id: { in: [companyId, otherCompanyId].filter(Boolean) } },
  })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  await prisma.$disconnect()
})

describe('SP-629, employés qui voient leur planning', () => {
  it('ne compte ni le dirigeant ni un employé sans compte', async () => {
    expect(await countEmployeesWithAccess(companyId, directorId)).toBe(0)
  })

  it("ne compte pas un employé invité d'une autre entreprise", async () => {
    const neighbourId = await createUser('voisin')
    await prisma.employee.create({
      data: {
        firstName: 'Paul',
        lastName: 'Voisin',
        companyId: otherCompanyId,
        userId: neighbourId,
      },
    })

    expect(await countEmployeesWithAccess(companyId, directorId)).toBe(0)
  })

  it('ne compte pas un employé invité mais désactivé', async () => {
    const inactiveId = await createUser('inactif')
    await prisma.employee.create({
      data: {
        firstName: 'Hugo',
        lastName: 'Parti',
        companyId,
        userId: inactiveId,
        isActive: false,
      },
    })

    expect(await countEmployeesWithAccess(companyId, directorId)).toBe(0)
  })

  it('compte un employé invité, même avant activation', async () => {
    const invitedId = await createUser('invite')
    await prisma.employee.create({
      data: {
        firstName: 'Nora',
        lastName: 'Invitee',
        companyId,
        userId: invitedId,
      },
    })

    expect(await countEmployeesWithAccess(companyId, directorId)).toBe(1)
  })
})

describe('SP-629, créneaux visibles des employés', () => {
  it('un brouillon ne compte pas, un créneau confirmé si', async () => {
    const slot = {
      companyId,
      employeeId: withoutAccessId,
      startDate: DAY,
      endDate: DAY,
      startTime: '09:00',
      endTime: '17:00',
    }

    await prisma.schedule.create({ data: { ...slot, status: 'DRAFT' } })
    expect(await countConfirmedSchedules(companyId)).toBe(0)

    await prisma.schedule.create({
      data: {
        ...slot,
        startTime: '18:00',
        endTime: '20:00',
        status: 'CONFIRMED',
      },
    })
    expect(await countConfirmedSchedules(companyId)).toBe(1)
  })
})
