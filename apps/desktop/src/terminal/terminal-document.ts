import type { WorkbenchSender } from './terminal-ownership.ts'

export const terminalNonce = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function authorizedTerminalDocument(
  owner: (WorkbenchSender & { nonce: string }) | undefined,
  contents: unknown,
  frame: unknown,
  nonce: unknown,
): WorkbenchSender | undefined {
  return owner?.focused &&
    owner.contents === contents &&
    owner.frame === frame &&
    frame === owner.mainFrame &&
    typeof nonce === 'string' &&
    terminalNonce.test(nonce) &&
    owner.nonce === nonce
    ? owner
    : undefined
}
