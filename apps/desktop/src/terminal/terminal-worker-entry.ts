import { runLinuxTerminalWorker } from './linux-terminal-worker.ts'
import { positiveInteger } from './terminal-protocol.ts'

const [raw, supervisor, device, inode, ...extra] = process.argv.slice(2)
const generation = Number(raw)
if (
  !positiveInteger(generation) ||
  String(generation) !== raw ||
  !supervisor ||
  !device ||
  !inode ||
  extra.length > 0 ||
  !runLinuxTerminalWorker(generation, supervisor, device, inode)
)
  process.exitCode = 1
