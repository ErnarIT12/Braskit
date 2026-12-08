import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
export function createLaunchToken(): string {
  return randomBytes(32).toString('base64url')
}
export function tokensEqual(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(a), digest(b))
}
