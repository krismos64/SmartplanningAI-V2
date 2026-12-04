/**
 * Tests unitaires pour OnboardingChecklist
 *
 * @ticket SP-629
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OnboardingChecklist } from '../OnboardingChecklist'

describe('OnboardingChecklist', () => {
  it('renders nothing when all steps are done', () => {
    const { container } = render(
      <OnboardingChecklist hasTeam hasEmployee hasSchedule hasSharedPlanning />
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('shows progress count when steps remain', () => {
    render(
      <OnboardingChecklist
        hasTeam={false}
        hasEmployee={false}
        hasSchedule={false}
        hasSharedPlanning={false}
      />
    )

    expect(screen.getByText('0/4 étapes complétées')).toBeInTheDocument()
  })

  it('marks completed steps and counts progress correctly', () => {
    render(
      <OnboardingChecklist
        hasTeam
        hasEmployee
        hasSchedule={false}
        hasSharedPlanning={false}
      />
    )

    expect(screen.getByText('2/4 étapes complétées')).toBeInTheDocument()
    expect(screen.getByText('Publier votre premier planning')).toBeInTheDocument()
  })

  /**
   * L'équipe doit rester la première étape : le formulaire de création
   * d'employé propose d'affecter une équipe, impossible tant qu'aucune
   * n'existe. Inverser cet ordre remettrait le directeur dans l'impasse.
   */
  it('proposes team creation as the first step', async () => {
    const user = userEvent.setup()
    render(
      <OnboardingChecklist
        hasTeam={false}
        hasEmployee={false}
        hasSchedule={false}
        hasSharedPlanning={false}
      />
    )

    await user.click(screen.getByRole('button', { name: 'Réduire' }))

    expect(
      screen.getByText(/Prochaine étape : Créer votre première équipe/)
    ).toBeInTheDocument()
  })

  /**
   * Sans cette étape, un dirigeant dont aucun employé n'a d'accès voyait
   * « 3/4 » et une seule étape restante, la photo de profil : il croyait la
   * configuration finie alors que personne ne voyait son planning (SP-629).
   */
  it('keeps the checklist open until the planning is shared with the team', () => {
    render(
      <OnboardingChecklist
        hasTeam
        hasEmployee
        hasSchedule
        hasSharedPlanning={false}
      />
    )

    expect(screen.getByText('3/4 étapes complétées')).toBeInTheDocument()
    expect(
      screen.getByText('Partager le planning avec votre équipe')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Inviter' })).toHaveAttribute(
      'href',
      '/app/dashboard/employees'
    )
  })

  it('no longer counts the profile among the setup steps', () => {
    render(
      <OnboardingChecklist
        hasTeam={false}
        hasEmployee={false}
        hasSchedule={false}
        hasSharedPlanning={false}
      />
    )

    expect(screen.queryByText('Compléter votre profil')).not.toBeInTheDocument()
  })
})
