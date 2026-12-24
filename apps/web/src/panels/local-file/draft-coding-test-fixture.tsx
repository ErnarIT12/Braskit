import type { ClientSession } from '@braskit/client-core'
import {
  advanceDraftCoding,
  cancelDraftCoding,
  getDraftCodingAvailability,
  getDraftCodingUsageSupport,
  getReviewAvailability,
  startDraftCoding,
} from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import type { PanelWindowLocation } from '@braskit/workbench'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { vi } from 'vitest'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { createReviewHandoff } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { localFilePanel } from './LocalFilePanel.tsx'

export const alpha = '00000000-0000-4000-8000-000000000001'
export const beta = '00000000-0000-4000-8000-000000000002'
export const raw = 'prefix\r\nselected\nuntouched\r'
export const normalized = 'prefix\nselected\nuntouched\n'
export const changed = 'prefix\r\nupdated <b>\nuntouched\r'
export const displayedChanged = 'prefix\nupdated <b>\nuntouched\n'
export const task = 'Replace selected text safely.'

export const draft = () =>
  screen.getByRole('textbox', { name: 'Local draft' }) as HTMLTextAreaElement
export const openCoding = () => screen.getByRole('button', { name: 'Draft Coding (API)' })
export const run = () => screen.getByRole('button', { name: 'Run task' })
export const advance = () => screen.queryByRole('button', { name: 'Continue to proposal' })
export const apply = () =>
  screen.queryByRole('button', { name: 'Apply coding proposal to local draft' })
export const consent = () =>
  screen.getByRole('checkbox', { name: 'I approve both API requests and this exact selection.' })
export const choose = () => screen.getByLabelText('Choose local text files')
export const cancel = () => screen.getByRole('button', { name: 'Cancel coding run' })
export const instruction = () => screen.getByRole('textbox', { name: 'Coding instruction' })

export function setup(
  options: {
    configured?: boolean
    usageSupport?: boolean | 'malformed'
    usageSupportResponse?: () => Promise<unknown>
    start?: (runId: string) => Promise<unknown>
    proposal?: (runId: string) => Promise<unknown>
  } = {},
) {
  const fixture = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  const marks: Array<{ name: string; params: unknown }> = []
  const call = vi.fn(async (method: { name: string }, params: unknown) => {
    if (method.name === getReviewAvailability.name) return { configured: false }
    marks.push({ name: method.name, params })
    if (method.name === getDraftCodingAvailability.name)
      return { configured: options.configured ?? true }
    if (method.name === getDraftCodingUsageSupport.name) {
      if (options.usageSupportResponse) return options.usageSupportResponse()
      if (options.usageSupport === false) throw Error('Unknown method')
      return options.usageSupport === 'malformed' ? { supported: false } : { supported: true }
    }
    const { runId } = params as { runId: string }
    if (method.name === startDraftCoding.name)
      return options.start
        ? options.start(runId)
        : {
            kind: 'read_requested',
            runId,
            ...(options.usageSupport !== false &&
              options.usageSupport !== 'malformed' && {
                usage: { kind: 'reported', inputTokens: 11, outputTokens: 2 },
              }),
          }
    if (method.name === advanceDraftCoding.name)
      return options.proposal
        ? options.proposal(runId)
        : {
            kind: 'proposal',
            runId,
            oldText: 'selected',
            newText: 'updated <b>',
            ...(options.usageSupport !== false &&
              options.usageSupport !== 'malformed' && {
                usage: { kind: 'reported', inputTokens: 19, outputTokens: 4 },
              }),
          }
    if (method.name === cancelDraftCoding.name) return { cancelled: true }
    throw Error('Unexpected test RPC')
  })
  const client = { ...fixture.session, rpc: { call } } as unknown as ClientSession
  const broker = createReviewHandoff(alpha, client)
  const markers = createDraftMarkers()
  const i18n = createI18n('en')
  const listeners = new Set<(outside: boolean) => void>()
  let outside = false
  const location: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  function move(next: boolean) {
    outside = next
    for (const listener of listeners) listener(next)
  }
  const Panel = localFilePanel.component
  function tree(project: string, mount = 0) {
    return (
      <AppProviders i18n={i18n} session={client}>
        <WorkbenchProjectContext value={project}>
          <DraftMarkersContext value={markers}>
            <ReviewHandoffContext value={broker}>
              <Panel
                key={mount}
                params={{}}
                panelId="local-file"
                api={{ setTitle() {}, close() {}, updateParams() {}, windowLocation: location }}
              />
            </ReviewHandoffContext>
          </DraftMarkersContext>
        </WorkbenchProjectContext>
      </AppProviders>
    )
  }
  const view = render(tree(alpha))
  const user = userEvent.setup()
  async function open() {
    await user.upload(choose(), new File([raw], 'fixture.txt'))
    await screen.findByTestId('local-file-name')
    const element = draft()
    element.focus()
    element.setSelectionRange(7, 15)
    fireEvent.select(element)
    await user.click(openCoding())
  }
  async function ready() {
    await open()
    await screen.findByRole('button', { name: 'Run task' })
    await user.type(instruction(), task)
    await user.click(consent())
  }
  return {
    ...fixture,
    ...view,
    client,
    broker,
    markers,
    call,
    marks,
    user,
    open,
    ready,
    move,
    tree,
  }
}
export const names = (h: ReturnType<typeof setup>) => h.marks.map((m) => m.name)
const usage = () => screen.getByRole('region', { name: 'Measured API tokens' })
function tokenRow(label: string) {
  return within(usage()).getByRole('row', { name: new RegExp(label) })
}
export function tokens(label: string) {
  return within(tokenRow(label))
    .getAllByRole('cell')
    .map((cell) => cell.textContent)
}
