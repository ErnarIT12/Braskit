/** Keep the controlled value identical to the DOM; repeated CRLF writes can reset selection. */
export function textareaDisplayValue(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/** Translate a normalized textarea offset to the corresponding raw UTF-16 offset. */
export function rawTextareaOffset(raw: string, displayedOffset: number): number {
  let index = 0
  for (let offset = 0; offset < displayedOffset; offset++) {
    index += raw[index] === '\r' && raw[index + 1] === '\n' ? 2 : 1
  }
  return index
}
