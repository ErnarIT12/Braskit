// Never reports readiness. The optional extra argument names a file that receives the pid,
// so a test can check that the process was killed.
import { writeFileSync } from 'node:fs'

const pidFile = process.argv[5]
if (pidFile) writeFileSync(pidFile, String(process.pid))
setInterval(() => {}, 1000)
