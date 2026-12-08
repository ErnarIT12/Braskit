// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from './command.tsx'

afterEach(cleanup)

test('typing filters the items and Enter selects the highlighted one', async () => {
  const user = userEvent.setup()
  const openSettings = vi.fn()
  const addProject = vi.fn()
  render(
    <Command label="Commands">
      <CommandInput />
      <CommandList>
        <CommandEmpty>Nothing found</CommandEmpty>
        <CommandGroup heading="General">
          <CommandItem onSelect={openSettings}>Open settings</CommandItem>
          <CommandItem onSelect={addProject}>
            Add project
            <CommandShortcut>Ctrl+O</CommandShortcut>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>,
  )

  await user.type(screen.getByRole('combobox'), 'project')
  expect(screen.queryByRole('option', { name: /Open settings/ })).toBeNull()
  expect(screen.getByRole('option', { name: /Add project/ })).toBeDefined()

  await user.keyboard('{Enter}')
  expect(addProject).toHaveBeenCalledOnce()
  expect(openSettings).not.toHaveBeenCalled()
})
