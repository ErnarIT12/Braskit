// @vitest-environment jsdom
import { createI18n } from '@braskit/i18n'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, test, vi, type Mock } from 'vitest'
import { z } from 'zod'
import { definePanel, type PanelProps } from '../panels.ts'
import { PanelHost, type PanelApiLike } from './PanelHost.tsx'

afterEach(cleanup)

function fakeApi(id: string): PanelApiLike & { setTitle: Mock<(title: string) => void> } {
  return {
    id,
    title: undefined,
    setTitle: vi.fn<(title: string) => void>(),
    close: vi.fn(),
    updateParameters: vi.fn(),
    onWillFocus: () => ({ dispose() {} }),
  }
}

function withI18n(ui: ReactElement): ReactElement {
  return <I18nextProvider i18n={createI18n('en')}>{ui}</I18nextProvider>
}

test('renders the registered component with parsed params, the panel id and a host api', () => {
  const seen: PanelProps<{ name: string }>[] = []
  const def = definePanel({
    type: 'hello',
    title: () => 'Hello',
    icon: () => null,
    params: z.object({ name: z.string().default('world') }),
    component: (props: PanelProps<{ name: string }>) => {
      seen.push(props)
      return <p>Hello {props.params.name}</p>
    },
  })

  render(withI18n(<PanelHost def={def} api={fakeApi('p1')} params={undefined} />))

  expect(screen.getByText('Hello world')).toBeTruthy()
  expect(seen[0]?.panelId).toBe('p1')
  expect(Object.keys(seen[0]?.api ?? {}).sort()).toEqual(['close', 'setTitle', 'updateParams'])
})
