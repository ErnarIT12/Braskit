// Stands in for a healthy server. It has no imports so tests can copy it anywhere.
const ready = {
  wsUrl: 'ws://127.0.0.1:41234/ws',
  httpUrl: 'http://127.0.0.1:41234',
  port: 41234,
  protocol: 1,
}
console.log(`BRASKIT_SERVER_READY ${JSON.stringify(ready)}`)
setInterval(() => {}, 1000)
