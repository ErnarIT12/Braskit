// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { Button } from './button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './dialog.tsx'

afterEach(cleanup)

test('Escape closes the dialog and focus returns to its trigger', async () => {
  const user = userEvent.setup()
  render(
    <Dialog>
      <DialogTrigger asChild>
        <Button>Open</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Remove project</DialogTitle>
        <DialogDescription>The folder stays on disk.</DialogDescription>
      </DialogContent>
    </Dialog>,
  )
  const trigger = screen.getByRole('button', { name: 'Open' })

  await user.click(trigger)
  const dialog = screen.getByRole('dialog', { name: 'Remove project' })
  expect(dialog.contains(document.activeElement)).toBe(true)

  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})
