import type { LayoutBuilder } from '@braskit/workbench'
import { expect, test } from 'vitest'
import { appPresets, DEFAULT_PRESET } from './presets.ts'

type Added = { id: string; type: string; position?: { referencePanel: string; direction: string } }

function build(id: string): Added[] {
  const preset = appPresets.find((candidate) => candidate.id === id)
  if (!preset) throw new Error(`There is no preset ${id}`)
  const added: Added[] = []
  const builder: LayoutBuilder = {
    addPanel(input) {
      const panel = { id: `panel-${added.length + 1}`, ...input }
      added.push(panel)
      return panel.id
    },
  }
  preset.build(builder)
  return added
}

test('the standard layout puts projects on the left, the welcome panel in the middle and the server below', () => {
  expect(DEFAULT_PRESET).toBe('standard')
  const [welcome, projects, server, ...rest] = build('standard')
  expect(rest).toEqual([])
  expect(welcome).toMatchObject({ type: 'welcome' })
  expect(welcome!.position).toBeUndefined()
  expect(projects).toMatchObject({
    type: 'projects',
    position: { referencePanel: welcome!.id, direction: 'left' },
  })
  expect(server).toMatchObject({
    type: 'server',
    position: { referencePanel: welcome!.id, direction: 'below' },
  })
})

test('the focus layout is the welcome panel alone', () => {
  expect(build('focus').map(({ type }) => type)).toEqual(['welcome'])
})
