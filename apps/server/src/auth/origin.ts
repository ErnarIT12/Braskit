export function isAllowedOrigin(origin: string | undefined, allowed: readonly string[]): boolean {
  return (
    origin === undefined ||
    (origin.toLowerCase() !== 'null' &&
      allowed.some((value) => value.toLowerCase() === origin.toLowerCase()))
  )
}
export function isAllowedHost(host: string | undefined, port: number): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].some(
    (name) => host?.toLowerCase() === name + ':' + port,
  )
}
export function parseAllowedOrigin(value: string): string | null {
  if (
    !/^(?:https?|braskit):\/\/(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d+)?$/i.test(value) ||
    value.trim() !== value
  )
    return null
  const url = URL.parse(value)
  return url ? url.protocol + '//' + url.host.toLowerCase() : null
}
