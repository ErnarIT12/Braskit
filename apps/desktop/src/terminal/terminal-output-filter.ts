// Bounded across chunks. Plain text and a small display-only CSI subset survive; device
// queries, OSC (clipboard, link, title), DCS/APC/PM/SOS and malformed string controls do not.
// It intentionally does not deliver complete VT compatibility.
const commands = new Set('ABCDEFGHJKLMPSTXZ`abdefgmrsu')
const modes = /^\?(?:1|6|7|25|47|1047|1048|1049)(?:;(?:1|6|7|25|47|1047|1048|1049))*$/

export function createOutputFilter() {
  let state: 'text' | 'escape' | 'csi' | 'string' | 'string-escape' | 'drop-csi' = 'text'
  let csi = ''
  return {
    push(input: string): string {
      let out = ''
      for (const char of input) {
        const code = char.charCodeAt(0)
        if (state === 'string' || state === 'string-escape') {
          if (char === '\x07' || code === 0x9c || (state === 'string-escape' && char === '\\'))
            state = 'text'
          else state = char === '\x1b' ? 'string-escape' : 'string'
          continue
        }
        if (char === '\x1b') {
          state = 'escape'
          csi = ''
          continue
        }
        if (code === 0x9d || code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
          state = 'string'
          csi = ''
          continue
        }
        if (state === 'escape') {
          if (char === '[') state = 'csi'
          else if (']P_X^'.includes(char)) state = 'string'
          else state = 'text'
          continue
        }
        if (state === 'csi' || state === 'drop-csi') {
          if (code >= 0x40 && code <= 0x7e) {
            if (
              state === 'csi' &&
              ((commands.has(char) && /^[0-9;:]*$/.test(csi)) ||
                ((char === 'h' || char === 'l') && modes.test(csi)))
            )
              out += '\x1b[' + csi + char
            state = 'text'
            csi = ''
          } else if (state === 'csi') {
            if (csi.length >= 60 || !/^[0-9;:?]$/.test(char)) {
              state = 'drop-csi'
              csi = ''
            } else csi += char
          }
          continue
        }
        if (code === 0x9b) {
          state = 'csi'
          csi = ''
          continue
        }
        if (
          char === '\n' ||
          char === '\r' ||
          char === '\t' ||
          char === '\b' ||
          (code >= 0x20 && !(code >= 0x7f && code <= 0x9f))
        )
          out += char
      }
      return out
    },
  }
}
