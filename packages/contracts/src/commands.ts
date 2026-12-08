import { z } from 'zod'
import { defineMethod, type MethodDef, type Scope } from './rpc.ts'
export const CommandId = z.uuid()
const acknowledgement = z.object({ position: z.int().nonnegative() })
export type CommandAck = z.infer<typeof acknowledgement>
export type DomainCommandDef<I, R> = MethodDef<{ commandId: string; input: I }, CommandAck & R>
export function defineDomainCommand<I, R = unknown>(def: {
  name: string
  scope: Scope
  input: z.ZodType<I>
  result?: z.ZodType<R>
}): DomainCommandDef<I, R> {
  const result = def.result ? z.intersection(acknowledgement, def.result) : acknowledgement
  return defineMethod({
    name: def.name,
    scope: def.scope,
    params: z.object({ commandId: CommandId, input: def.input }),
    result: result as z.ZodType<CommandAck & R>,
  })
}
