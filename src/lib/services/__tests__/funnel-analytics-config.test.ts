/**
 * Activation de l'emission serveur du tunnel vers Umami
 *
 * Les E2E de la CI et de la nightly tournent sur `npm run start`, donc en
 * `NODE_ENV=production`, et visaient l'instance Umami de production : 80
 * `funnel-first-schedule` enregistres depuis septembre 2026 pour 5
 * entreprises reelles. Le cas qui compte ici est le refus en CI.
 */

import { describe, it, expect } from 'vitest'
import { isServerTrackingEnabled } from '../funnel-analytics.config'

function env(vars: Record<string, string>): NodeJS.ProcessEnv {
  return vars as unknown as NodeJS.ProcessEnv
}

describe('isServerTrackingEnabled', () => {
  it('emet en production hors CI', () => {
    expect(isServerTrackingEnabled(env({ NODE_ENV: 'production' }))).toBe(true)
  })

  it("n'emet pas en CI, meme sur un serveur de production", () => {
    expect(
      isServerTrackingEnabled(env({ NODE_ENV: 'production', CI: 'true' }))
    ).toBe(false)
  })

  it("n'emet pas en CI quand CI vaut 1", () => {
    expect(
      isServerTrackingEnabled(env({ NODE_ENV: 'production', CI: '1' }))
    ).toBe(false)
  })

  it("n'emet pas en developpement", () => {
    expect(isServerTrackingEnabled(env({ NODE_ENV: 'development' }))).toBe(
      false
    )
  })

  it("n'emet pas en test", () => {
    expect(isServerTrackingEnabled(env({ NODE_ENV: 'test' }))).toBe(false)
  })

  it('le forcage explicite active l emission, en developpement comme en CI', () => {
    expect(
      isServerTrackingEnabled(
        env({ NODE_ENV: 'development', UMAMI_SERVER_TRACKING: '1' })
      )
    ).toBe(true)
    expect(
      isServerTrackingEnabled(
        env({ NODE_ENV: 'production', CI: 'true', UMAMI_SERVER_TRACKING: '1' })
      )
    ).toBe(true)
  })
})
