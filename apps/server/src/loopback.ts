export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost'
}
export function refuseHost(host: string): string {
  return `Refusing to listen on non-loopback host: ${host}`
}
