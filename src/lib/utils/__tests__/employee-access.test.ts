/**
 * Statut d'accès affiché dans la liste des employés
 *
 * Un employé sans compte s'affichait « Actif », comme un employé connecté,
 * alors qu'il ne voit jamais ses plannings (SP-629).
 *
 * @ticket SP-629
 */

import { describe, it, expect } from 'vitest'

import {
  getEmployeeAccessStatus,
  selectedWithoutAccess,
} from '../employee-access'

const verified = { isEmailVerified: true }
const notVerified = { isEmailVerified: false }
const bounce = { email: 'lea@exemple.fr', kind: 'PERMANENT' as const }

describe('getEmployeeAccessStatus', () => {
  it('signale un employé actif sans compte comme sans accès', () => {
    expect(getEmployeeAccessStatus({ isActive: true, user: null })).toBe(
      'no-access'
    )
    expect(getEmployeeAccessStatus({ isActive: true, user: undefined })).toBe(
      'no-access'
    )
  })

  it("ne dit actif qu'un employé dont le compte est activé", () => {
    expect(getEmployeeAccessStatus({ isActive: true, user: verified })).toBe(
      'active'
    )
  })

  it("distingue l'invitation en attente de l'absence de compte", () => {
    expect(getEmployeeAccessStatus({ isActive: true, user: notVerified })).toBe(
      'invitation-pending'
    )
  })

  it("fait primer le rebond, qui appelle une correction de l'adresse", () => {
    expect(
      getEmployeeAccessStatus({
        isActive: true,
        user: notVerified,
        lastBounce: bounce,
      })
    ).toBe('bounced')
  })

  it("ne signale rien d'autre qu'inactif pour un employé désactivé", () => {
    expect(getEmployeeAccessStatus({ isActive: false, user: null })).toBe(
      'inactive'
    )
    expect(
      getEmployeeAccessStatus({
        isActive: false,
        user: null,
        lastBounce: bounce,
      })
    ).toBe('inactive')
  })
})

describe('selectedWithoutAccess', () => {
  const employees = [
    { id: 'a', hasAccess: true },
    { id: 'b', hasAccess: false },
    { id: 'c', hasAccess: false },
    { id: 'd' },
  ]

  it('ne retient que les employés sélectionnés sans compte', () => {
    expect(selectedWithoutAccess(['a', 'b'], employees)).toEqual([
      { id: 'b', hasAccess: false },
    ])
  })

  it("ne signale pas un employé sans compte qui n'est pas sélectionné", () => {
    expect(selectedWithoutAccess(['a'], employees)).toEqual([])
  })

  it("ne signale rien quand l'accès est inconnu", () => {
    expect(selectedWithoutAccess(['d'], employees)).toEqual([])
  })
})
