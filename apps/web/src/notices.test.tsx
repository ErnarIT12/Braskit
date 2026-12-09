import { createI18n } from '@braskit/i18n'
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, test, vi } from 'vitest'
import { Notices, type AppNotice } from './Notices.tsx'

afterEach(cleanup)

const settings: AppNotice = {
  kind: 'settings_restore_failed',
  detail: 'corrupt',
}
const layout: AppNotice = { kind: 'layout_restore_failed', detail: 'corrupt' }

function Host(props: { initial: AppNotice[]; onDismiss?: (notice: AppNotice) => void }) {
  const [notices, setNotices] = useState(props.initial)
  return (
    <I18nextProvider i18n={createI18n('en')}>
      <Notices
        notices={notices}
        onDismiss={(notice) => {
          props.onDismiss?.(notice)
          setNotices((current) => current.filter((candidate) => candidate !== notice))
        }}
      />
    </I18nextProvider>
  )
}

test('shows nothing without notices', () => {
  render(<Host initial={[]} />)
  expect(screen.queryByTestId('notice')).toBeNull()
})

test('shows each notice with its kind and its text', () => {
  render(<Host initial={[settings, layout]} />)
  const shown = screen.getAllByTestId('notice')
  expect(shown.map((element) => element.dataset.kind)).toEqual([
    'settings_restore_failed',
    'layout_restore_failed',
  ])
  expect(within(shown[0]!).getByText(/settings could not be restored/)).toBeTruthy()
  expect(within(shown[1]!).getByText(/saved layout could not be restored/)).toBeTruthy()
  expect(within(shown[0]!).getByText('The saved data is damaged.')).toBeTruthy()
})

test('a notice goes away when it is dismissed, and the others stay', async () => {
  const onDismiss = vi.fn()
  render(<Host initial={[settings, layout]} onDismiss={onDismiss} />)
  const [first] = screen.getAllByTestId('notice')
  await userEvent.click(within(first!).getByRole('button', { name: 'Dismiss' }))
  expect(onDismiss).toHaveBeenCalledExactlyOnceWith(settings)
  expect(screen.getAllByTestId('notice').map((element) => element.dataset.kind)).toEqual([
    'layout_restore_failed',
  ])
})
