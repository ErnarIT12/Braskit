/// <reference lib="dom" />
/// <reference types="vite/client" />
import { resources } from '@braskit/i18n'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'
import { byteCount, limits, positiveInteger } from './terminal-protocol.ts'

type ReadonlyTerminalView = Readonly<{
  onAttach(callback: (details: { project: string; language: 'en' | 'ru' }) => void): void
  onOutput(callback: (value: unknown) => void): void
  ack(sequence: number): void
  resize(columns: number, rows: number): void
}>

const output = document.getElementById('terminal-output')
const state = document.getElementById('terminal-state')
const keyboard = document.getElementById('terminal-keyboard')
const view = (window as Window & { localTerminalView?: ReadonlyTerminalView }).localTerminalView

let copy = resources.en.translation.shell.terminalWindow
if (output && state && keyboard instanceof HTMLTextAreaElement && view) {
  const media = matchMedia('(prefers-color-scheme: dark)')
  const dark = { background: '#17181b', foreground: '#f2f2ef', cursor: '#a2ccfd' }
  const light = { background: '#f1f1ee', foreground: '#191a1c', cursor: '#1253a4' }
  const terminal = new Terminal({
    disableStdin: true,
    scrollback: 500,
    fontSize: 14,
    fontFamily: 'ui-monospace, monospace',
    theme: media.matches ? dark : light,
    screenReaderMode: true,
    allowProposedApi: false,
    allowTransparency: false,
  })
  let ended = false
  let live = false
  let timer: ReturnType<typeof setTimeout> | undefined
  media.addEventListener('change', () => {
    terminal.options.theme = media.matches ? dark : light
  })
  terminal.open(output)
  const measure = document.createElement('canvas').getContext('2d')
  function resize() {
    if (!live || ended || !measure || !output) return
    measure.font = '14px ui-monospace, monospace'
    const columns = Math.max(
      2,
      Math.min(
        limits.maxColumns,
        Math.floor((output.clientWidth - 16) / measure.measureText('M').width),
      ),
    )
    const rows = Math.max(2, Math.min(limits.maxRows, Math.floor((output.clientHeight - 16) / 17)))
    if (terminal.cols !== columns || terminal.rows !== rows) {
      terminal.resize(columns, rows)
      view?.resize(columns, rows)
    }
  }
  const fitting = new ResizeObserver(() => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(resize, 125)
  })
  fitting.observe(output)
  view.onAttach(({ project, language }) => {
    copy = resources[language].translation.shell.terminalWindow
    document.documentElement.lang = language
    const label = (id: string, text: string) => {
      const element = document.getElementById(id)
      if (element) element.textContent = text
    }
    label('terminal-heading', copy.heading)
    label('terminal-policy', copy.policy)
    label('terminal-project', project)
    label('terminal-label', copy.keyboard)
    label('terminal-ime', copy.ime)
    label('terminal-key-help', copy.keyHelp)
    state.textContent = live ? copy.online : copy.waiting
    output.setAttribute('aria-label', copy.output)
  })
  view.onOutput((value) => {
    if (ended || !value || typeof value !== 'object' || Array.isArray(value)) return
    const message = value as Record<string, unknown>
    if (message.kind === 'closed') {
      ended = true
      keyboard.disabled = true
      state.textContent = copy.disconnected
      fitting.disconnect()
      return
    }
    if (
      message.kind !== 'output' ||
      !positiveInteger(message.sequence) ||
      typeof message.text !== 'string' ||
      byteCount(message.text, limits.outputChunkBytes) === undefined
    )
      return
    const sequence = message.sequence
    terminal.write(message.text, () => {
      if (ended) return
      view.ack(sequence)
      if (!live) {
        live = true
        state.textContent = copy.online
        resize()
      }
    })
  })
  keyboard.focus()
} else if (state) {
  state.textContent = copy.unavailable
}
