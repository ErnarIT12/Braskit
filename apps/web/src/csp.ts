export const PRODUCTION_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src ws://127.0.0.1:* ws://localhost:* ws://[::1]:*; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'"
export function injectCsp(html: string, csp = PRODUCTION_CSP): string {
  const headTag = /<head\b[^>]*>/i
  if (!headTag.test(html)) throw new Error('Missing <head> tag for CSP injection')
  const content = csp.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return html.replace(
    headTag,
    (head) => head + '<meta http-equiv="Content-Security-Policy" content="' + content + '">',
  )
}
