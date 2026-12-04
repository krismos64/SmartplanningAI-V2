/**
 * SP-629 : un employé créé sans email est signalé, puis invité après coup.
 *
 * Mesure du 4 décembre 2026 : sur les essais depuis août, 25 fiches sans
 * compte, aucune avec un email. Ces employés figuraient dans les plannings
 * sans jamais les voir, la liste les disait « Actif », et renseigner leur
 * email plus tard n'envoyait aucune invitation.
 *
 * Le parcours vérifie les trois points d'entrée : l'avertissement à la
 * création d'un créneau confirmé, le badge de la liste, et l'invitation
 * envoyée à l'enregistrement de l'email.
 *
 * Compte DIRECTOR de TechCorp, souscription active dans le seed.
 */
import { test, expect, type Page } from '@playwright/test'

import { loginAs, TEST_USERS } from '../../fixtures/auth.fixture'

const DIRECTEUR = TEST_USERS.DIRECTOR!

/** La bannière de consentement est modale tant qu'elle est ouverte (SP-600) */
async function refuserLesCookies(page: Page): Promise<void> {
  const refuser = page.getByTestId('cookie-reject-all')
  await refuser.waitFor({ timeout: 5000 }).catch(() => {})
  if (await refuser.isVisible()) await refuser.click()
}

test.describe('SP-629 : employé sans accès', () => {
  test('signalé au créneau et dans la liste, puis invité par son email', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await loginAs(page, DIRECTEUR)

    // Le nom n'accepte que des lettres : suffixe unique écrit en lettres
    const suffixe = Date.now()
      .toString()
      .slice(-6)
      .replace(/\d/g, (c) => 'abcdefghij'[Number(c)] ?? 'a')
    const nom = `Sansacces${suffixe}`
    const complet = `Ines ${nom}`

    // 1. Création sans email, le cas des 25 fiches mesurées
    await page.goto('/app/dashboard/employees/new')
    await refuserLesCookies(page)
    await page.getByLabel('Prénom *', { exact: true }).first().fill('Ines')
    await page.getByLabel('Nom *', { exact: true }).first().fill(nom)
    await page.getByRole('button', { name: "Créer l'employé" }).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Confirmer la création' })
      .click()
    await expect(page).toHaveURL(/\/app\/dashboard\/employees$/, {
      timeout: 30000,
    })

    // 2. Créneau confirmé : le dirigeant apprend qu'elle ne le verra pas
    await page.goto('/app/dashboard/schedules')
    await page
      .getByTestId('new-shift-button')
      .first()
      .waitFor({ timeout: 60000 })
    await refuserLesCookies(page)
    await page.getByTestId('new-shift-button').first().click()
    const modale = page.getByTestId('shift-modal')
    await expect(modale).toBeVisible()
    await modale.getByPlaceholder('Rechercher un employé...').fill(nom)
    await modale.getByText(complet, { exact: true }).click()

    const alerte = modale.getByTestId('shift-no-access-alert')
    await expect(alerte).toContainText('Ines ne verra pas ce créneau')
    await expect(
      alerte.getByRole('link', { name: new RegExp(`Inviter ${complet}`) })
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modale).toBeHidden()

    // 3. Liste : « Sans accès » au lieu de « Actif », lien vers la fiche
    await page.goto('/app/dashboard/employees')
    await refuserLesCookies(page)
    await page.getByPlaceholder('Rechercher un employé...').fill(nom)
    await page
      .getByRole('link', { name: new RegExp(`Inviter ${complet}`) })
      .click()
    await expect(page).toHaveURL(/\/edit$/, { timeout: 30000 })

    // 4. Renseigner l'email envoie l'invitation
    await page
      .getByLabel('Adresse email')
      .fill(`ines.${suffixe}@sp629.e2e.test`)
    await page.getByRole('button', { name: 'Modifier', exact: true }).click()
    await expect(page.getByText(/Une invitation a été envoyée/)).toBeVisible({
      timeout: 30000,
    })

    await expect(page).toHaveURL(/\/app\/dashboard\/employees$/)
    await page.getByPlaceholder('Rechercher un employé...').fill(nom)
    await expect(page.getByText('Invitation en attente')).toBeVisible({
      timeout: 15000,
    })
  })
})
