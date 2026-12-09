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

test('reasons are shown in the language of the interface, and panel types as they are', () => {
  const i18n = createI18n('ru')
  render(
    <I18nextProvider i18n={i18n}>
      <Notices
        notices={[
          settings,
          { kind: 'layout_restore_failed', detail: 'newer_version' },
          { kind: 'panels_unavailable', detail: 'chat, review' },
          { kind: 'layout_restore_failed', detail: 'something_new' },
        ]}
        onDismiss={() => {}}
      />
    </I18nextProvider>,
  )
  const [damaged, newer, panels, unknown] = screen.getAllByTestId('notice')
  expect(damaged!.textContent).toContain(i18n.t('shell.notice.reason.corrupt'))
  expect(newer!.textContent).toContain(i18n.t('shell.notice.reason.newer_version'))
  expect(panels!.textContent).toContain('chat, review')
  // A code that this version does not know is not shown: it would be English text in the middle.
  expect(unknown!.textContent).toBe(
    i18n.t('shell.notice.layout_restore_failed') + i18n.t('shell.notice.dismiss'),
  )
  for (const notice of [damaged!, newer!])
    expect(notice.textContent).not.toMatch(/corrupt|newer_version/)
  expect(i18n.t('shell.notice.reason.corrupt')).not.toBe('The saved data is damaged.')
})
