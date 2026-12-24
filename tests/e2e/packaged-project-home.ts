import { expect, type Locator } from '@playwright/test'

export async function expectProjectHome(welcome: Locator, name: string, other: string) {
  await expect(welcome).toHaveCount(1)
  await expect(welcome).toHaveRole('region')
  await expect(welcome).toHaveAccessibleName('Project workspace')
  await expect(welcome.getByRole('heading', { level: 1, name, exact: true })).toBeVisible()
  await expect(welcome.getByRole('heading', { level: 1, name: other, exact: true })).toHaveCount(0)
  await expect(welcome.getByText('Last folder check: Ready', { exact: true })).toBeVisible()
  await expect(
    welcome.getByRole('button', { name: 'Open GitHub tasks', exact: true }),
  ).toBeVisible()
}

export async function expectSharedHome(welcome: Locator) {
  await expect(welcome).toHaveCount(1)
  await expect(welcome.getByRole('button', { name: 'Open GitHub tasks', exact: true })).toHaveCount(
    0,
  )
  await expect(
    welcome.getByRole('heading', { level: 1, name: 'Braskit', exact: true }),
  ).toBeVisible()
  await expect(welcome).not.toHaveRole('region')
  await expect(welcome).not.toHaveAttribute('aria-label', 'Project workspace')
}
