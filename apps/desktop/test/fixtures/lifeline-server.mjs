import { writeFileSync } from 'node:fs'
const ready = {
  port: 41234,
  protocol: 2, // Mirrors PROTOCOL_VERSION in @braskit/contracts.
  pid: process.pid,
  token: 'x'.repeat(43),
  httpUrl: 'http://127.0.0.1:41234',
  wsUrl: 'ws://127.0.0.1:41234/ws',
}
process.stdin.on('end', () => {
  if (process.env.EXIT_MARKER) writeFileSync(process.env.EXIT_MARKER, '0')
})
process.stdin.resume()
console.log('BRASKIT_SERVER_READY ' + JSON.stringify(ready))
