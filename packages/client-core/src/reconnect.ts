export function reconnectDelay(attempt: number, random: () => number) {
  const base = Math.min(10000, 250 * 2 ** (attempt - 1))
  return base * 0.8 + base * 0.4 * random()
}
