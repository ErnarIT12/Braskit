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
  const launch = welcome.getByRole('button', { name: 'Open runs', exact: true })
  await expect(launch).toBeEnabled()
  await launch.click()
  const page = welcome.page(),
    runs = page.getByTestId('panel-runs')
  await expect(runs).toHaveCount(1)
  await expect(runs.getByRole('combobox', { name: 'Run view' })).toHaveValue('overview')
  await expect(runs.getByRole('status', { name: 'Across-project coding status' })).toHaveText(
    /^(No registered projects to check\.|Project status has not been checked\.)$/,
  )
  await expect(runs.getByRole('button', { name: 'Check shown projects' })).toBeVisible()
  await expect(runs.getByRole('button', { name: 'Follow run' })).toHaveCount(0)
  const tools = page.getByRole('navigation', { name: 'Workbench tools' })
  await tools.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(welcome).toBeVisible()
  await launch.click()
  await expect(page.locator('.dv-tab').filter({ hasText: 'Runs' })).toHaveCount(1)
  await tools.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(welcome).toBeVisible()
}
