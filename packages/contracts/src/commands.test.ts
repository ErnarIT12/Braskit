import { expect, test } from 'vitest'
import { z } from 'zod'
import { defineDomainCommand } from './commands.ts'
const command = defineDomainCommand({
  name: 'x',
  scope: 'write',
  input: z.object({ a: z.string() }),
})
test('requires a UUID and valid command input', () => {
  const params = { commandId: '550e8400-e29b-41d4-a716-446655440000', input: { a: 'example' } }
  expect(command.params.parse(params)).toEqual(params)
  expect(command.params.safeParse({ ...params, commandId: 'invalid' }).success).toBe(false)
  expect(command.params.safeParse({ input: params.input }).success).toBe(false)
})
test('accepts position zero for a command without a result schema', () => {
  const ack: z.output<typeof command.result> = { position: 0 }
  expect(command.result.parse(ack)).toEqual(ack)
  expect(command.result.safeParse({}).success).toBe(false)
  expect(command.result.safeParse({ position: -1 }).success).toBe(false)
})
test('combines the acknowledgement and the command result', () => {
  const extended = defineDomainCommand({
    name: 'create',
    scope: 'write',
    input: z.string(),
    result: z.object({ id: z.string() }),
  })
  expect(extended.result.parse({ position: 1, id: 'a' })).toEqual({ position: 1, id: 'a' })
  expect(extended.result.safeParse({ position: 1 }).success).toBe(false)
})
