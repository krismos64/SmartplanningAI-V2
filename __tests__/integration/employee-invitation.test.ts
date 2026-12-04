/**
 * Inviter après coup un employé créé sans email, sur une vraie base
 *
 * Avant SP-629, renseigner l'email d'un employé sans compte affichait
 * « Employé modifié avec succès » sans créer de compte ni envoyer
 * d'invitation : mesure du 4 décembre 2026, 25 fiches sans compte sur les
 * essais depuis août, aucune invitée. Ces tests appellent `updateEmployee`
 * et comptent ce qui est réellement écrit en base.
 *
 * Seuls l'authentification et les effets de bord (emails, audit, cache,
 * Stripe, analytics) sont remplacés.
 *
 * @ticket SP-629
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const session = vi.hoisted(() => ({
  user: { id: '', role: 'DIRECTOR', companyId: '' },
}))

const sendInvitationEmail = vi.hoisted(() =>
  vi.fn((_input: { email: string; token: string }) =>
    Promise.resolve({ success: true })
  )
)

vi.mock('@/lib/auth', () => ({ auth: vi.fn(() => Promise.resolve(session)) }))
vi.mock('@/lib/impersonation', () => ({
  assertNotImpersonating: vi.fn(() => Promise.resolve(null)),
  getEffectiveSessionData: vi.fn(() =>
    Promise.resolve({
      userId: session.user.id,
      role: session.user.role,
      companyId: session.user.companyId,
    })
  ),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/email/templates/invitation', () => ({ sendInvitationEmail }))
vi.mock('@/lib/email/templates/email-change', () => ({
  sendEmailChangeAlertEmail: vi.fn(() => Promise.resolve()),
  sendEmailChangeConfirmEmail: vi.fn(() => Promise.resolve()),
}))
vi.mock('@/lib/services/audit', () => ({
  logAuditAction: vi.fn(() => Promise.resolve()),
}))
vi.mock('@/lib/services/stripe', () => ({
  syncEmployeeCountToStripe: vi.fn(() => Promise.resolve()),
}))
vi.mock('@/lib/cache', () => ({
  invalidateDashboardCache: vi.fn(() => Promise.resolve()),
  invalidateEmployeesCache: vi.fn(() => Promise.resolve()),
}))

import { prisma } from '@/lib/prisma'
import { updateEmployee } from '@/lib/actions/employees'

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const emailOf = (label: string) => `sp629-${label}-${suffix}@integration.test`

let companyId = ''
let otherCompanyId = ''

async function employeeWithoutAccount(
  label: string,
  extra: { email?: string; isActive?: boolean; inOtherCompany?: boolean } = {}
) {
  const employee = await prisma.employee.create({
    data: {
      firstName: label,
      lastName: 'SansCompte',
      companyId: extra.inOtherCompany ? otherCompanyId : companyId,
      email: extra.email ?? null,
      isActive: extra.isActive ?? true,
    },
  })
  return employee.id
}

function linkedUser(employeeId: string) {
  return prisma.employee
    .findUnique({ where: { id: employeeId }, select: { user: true } })
    .then((e) => e?.user ?? null)
}

beforeAll(async () => {
  const [company, other] = await Promise.all([
    prisma.company.create({
      data: { name: 'SP-629 invitation', slug: `sp629-invit-${suffix}` },
    }),
    prisma.company.create({
      data: { name: 'SP-629 autre', slug: `sp629-autre-${suffix}` },
    }),
  ])
  companyId = company.id
  otherCompanyId = other.id
  // Aucun utilisateur réel : un dirigeant sans fiche suffit à l'action
  session.user = { id: `sp629-director-${suffix}`, role: 'DIRECTOR', companyId }
})

beforeEach(() => {
  sendInvitationEmail.mockClear()
})

afterAll(async () => {
  await prisma.company.deleteMany({
    where: { id: { in: [companyId, otherCompanyId].filter(Boolean) } },
  })
  await prisma.user.deleteMany({
    where: { email: { endsWith: `-${suffix}@integration.test` } },
  })
  await prisma.$disconnect()
})

describe('SP-629, inviter un employé créé sans email', () => {
  it("renseigner l'email crée le compte, le lie et envoie l'invitation", async () => {
    const id = await employeeWithoutAccount('Lea')
    const email = emailOf('lea')

    const result = await updateEmployee({ id, email })

    expect(result.success).toBe(true)
    if (result.success) expect(result.emailChange?.kind).toBe('INVITED')

    const user = await linkedUser(id)
    expect(user?.email).toBe(email)
    expect(user?.role).toBe('EMPLOYEE')
    expect(user?.companyId).toBe(companyId)
    expect(user?.isEmailVerified).toBe(false)

    const tokens = await prisma.verificationToken.findMany({
      where: { identifier: `activate:${user?.id}` },
    })
    expect(tokens).toHaveLength(1)
    expect(sendInvitationEmail).toHaveBeenCalledTimes(1)
    expect(sendInvitationEmail.mock.calls[0]?.[0].token).toBe(tokens[0]?.token)
  })

  it('invite une fiche dont l’email était déjà saisi sans effet', async () => {
    const email = emailOf('deja-saisi')
    const id = await employeeWithoutAccount('Deja', { email })

    // Enregistrement sans toucher à l'email : le cas des fiches existantes
    const result = await updateEmployee({ id, weeklyHours: 30 })

    expect(result.success).toBe(true)
    if (result.success) expect(result.emailChange?.kind).toBe('INVITED')
    expect((await linkedUser(id))?.email).toBe(email)
  })

  it('ne réinvite pas une fiche qui a déjà son compte', async () => {
    const id = await employeeWithoutAccount('Une')
    await updateEmployee({ id, email: emailOf('une') })
    sendInvitationEmail.mockClear()

    const result = await updateEmployee({ id, weeklyHours: 28 })

    expect(result.success).toBe(true)
    if (result.success) expect(result.emailChange).toBeUndefined()
    expect(sendInvitationEmail).not.toHaveBeenCalled()
    expect(await prisma.user.count({ where: { email: emailOf('une') } })).toBe(
      1
    )
  })

  it("n'invite pas un employé désactivé", async () => {
    const id = await employeeWithoutAccount('Parti', { isActive: false })

    const result = await updateEmployee({ id, email: emailOf('parti') })

    expect(result.success).toBe(true)
    expect(await linkedUser(id)).toBeNull()
    expect(sendInvitationEmail).not.toHaveBeenCalled()
  })

  it('refuse une adresse déjà prise et le dit, sans créer de compte', async () => {
    const taken = emailOf('prise')
    await prisma.user.create({ data: { email: taken, password: 'x' } })
    const id = await employeeWithoutAccount('Doublon', { email: taken })

    const result = await updateEmployee({ id, weeklyHours: 20 })

    expect(result.success).toBe(true)
    if (result.success) expect(result.emailChange?.kind).toBe('NOT_INVITED')
    expect(await linkedUser(id)).toBeNull()
    expect(sendInvitationEmail).not.toHaveBeenCalled()
  })

  it("ne touche pas l'employé d'une autre entreprise", async () => {
    const id = await employeeWithoutAccount('Voisin', { inOtherCompany: true })

    const result = await updateEmployee({ id, email: emailOf('voisin') })

    expect(result.success).toBe(false)
    expect(await linkedUser(id)).toBeNull()
    expect(
      await prisma.user.count({ where: { email: emailOf('voisin') } })
    ).toBe(0)
    expect(sendInvitationEmail).not.toHaveBeenCalled()
  })

  it('deux enregistrements simultanés ne créent qu’un compte', async () => {
    const email = emailOf('simultane')
    const id = await employeeWithoutAccount('Double', { email })

    await Promise.all([
      updateEmployee({ id, weeklyHours: 31 }),
      updateEmployee({ id, weeklyHours: 32 }),
    ])

    expect(await prisma.user.count({ where: { email } })).toBe(1)
    expect((await linkedUser(id))?.email).toBe(email)
    expect(sendInvitationEmail).toHaveBeenCalledTimes(1)
  })

  /**
   * Avec la même adresse, l'unicité de User.email suffit à départager. Avec
   * deux adresses, seule la garde `userId: null` empêche le second compte de
   * remplacer le premier et de laisser un compte orphelin.
   */
  it('deux adresses différentes en même temps ne laissent pas de compte orphelin', async () => {
    const id = await employeeWithoutAccount('Course')
    const first = emailOf('course-a')
    const second = emailOf('course-b')

    const results = await Promise.all([
      updateEmployee({ id, email: first }),
      updateEmployee({ id, email: second }),
    ])

    // Le perdant de la course est prévenu, jamais par une erreur technique
    for (const result of results) {
      expect(result.success).toBe(true)
    }
    const kinds = results.map((r) => (r.success ? r.emailChange?.kind : null))
    expect(kinds).toContain('INVITED')

    const created = await prisma.user.count({
      where: { email: { in: [first, second] } },
    })
    expect(created).toBe(1)
    expect(await linkedUser(id)).not.toBeNull()
  })
})
