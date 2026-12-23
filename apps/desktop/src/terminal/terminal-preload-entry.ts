/// <reference lib="dom" />
import { contextBridge, ipcRenderer } from 'electron'
import { byteCount, limits, positiveInteger } from './terminal-protocol.ts'
import { terminalPortChannel } from './terminal-wire.ts'

const terminalInputId = 'terminal-keyboard'
let port: MessagePort | undefined
let generation: number | undefined
let onOutput: ((message: unknown) => void) | undefined
let pending: unknown
type ViewInfo = Readonly<{ project: string; language: 'en' | 'ru' }>
let info: ViewInfo | undefined
let onAttach: ((details: ViewInfo) => void) | undefined
let used = false

function input(text: string): void {
  if (byteCount(text, limits.inputChunkBytes) !== undefined && generation && port) {
    port.postMessage({ kind: 'input', generation, text })
  }
}
function isManual(event: Event): boolean {
  const field = document.getElementById(terminalInputId)
  return event.isTrusted && !!field && event.target === field
}

if (process.isMainFrame) {
  ipcRenderer.once(terminalPortChannel, (event, value: unknown) => {
    const incoming =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
    if (
      used ||
      !incoming ||
      Object.keys(incoming).length !== 3 ||
      !positiveInteger(incoming.generation) ||
      (incoming.language !== 'en' && incoming.language !== 'ru') ||
      typeof incoming.project !== 'string' ||
      !incoming.project ||
      incoming.project.length > 1_024 ||
      event.ports.length !== 1
    ) {
      for (const extra of event.ports) extra.close()
      return
    }
    const received = event.ports[0]
    if (!received) return
    used = true
    generation = incoming.generation
    info = Object.freeze({ project: incoming.project, language: incoming.language })
    port = received
    onAttach?.(info)
    // Only main's one-frame-in-flight relay reaches this dedicated sandbox preload.
    received.onmessage = (reply) => {
      if (onOutput) onOutput(reply.data)
      else pending = reply.data
    }
    received.start()
  })

  contextBridge.exposeInMainWorld('localTerminalView', {
    // Never export the port or an input/paste method into the page.
    onAttach(callback: (details: ViewInfo) => void) {
      if (onAttach || typeof callback !== 'function') return
      onAttach = callback
      if (info) callback(info)
    },
    onOutput(callback: (message: unknown) => void) {
      if (onOutput || typeof callback !== 'function') return
      onOutput = callback
      if (pending !== undefined) {
        callback(pending)
        pending = undefined
      }
    },
    ack(sequence: number) {
      if (generation && positiveInteger(sequence))
        port?.postMessage({ kind: 'ack', generation, sequence })
    },
    resize(columns: number, rows: number) {
      if (
        generation &&
        positiveInteger(columns, limits.maxColumns) &&
        positiveInteger(rows, limits.maxRows)
      ) {
        port?.postMessage({ kind: 'resize', generation, columns, rows })
      }
    },
  })

  const stopDefault = (event: Event) => event.preventDefault()
  for (const action of ['paste', 'drop', 'dragover', 'contextmenu']) {
    document.addEventListener(action, stopDefault, true)
  }
  document.addEventListener(
    'beforeinput',
    (event) => {
      if (!isManual(event)) return
      event.preventDefault()
      // The pilot does not support composing/IME commits or paste. Never turn DOM
      // replacement events or xterm parser replies into terminal writes.
      if (!event.isComposing && event.inputType === 'insertText' && event.data) input(event.data)
    },
    true,
  )
  const keyMap = new Map([
    ['Enter', '\r'],
    ['Backspace', '\x7f'],
    ['Tab', '\t'],
    ['Escape', '\x1b'],
    ['ArrowUp', '\x1b[A'],
    ['ArrowDown', '\x1b[B'],
    ['ArrowRight', '\x1b[C'],
    ['ArrowLeft', '\x1b[D'],
  ])
  document.addEventListener(
    'keydown',
    (event) => {
      if (
        !isManual(event) ||
        event.isComposing ||
        event.metaKey ||
        event.altKey ||
        (event.key === 'Tab' && event.shiftKey)
      )
        return
      const text = event.ctrlKey
        ? event.key.toLowerCase() === 'c'
          ? '\x03'
          : undefined
        : keyMap.get(event.key)
      if (text) {
        event.preventDefault()
        input(text)
      }
    },
    true,
  )
  window.addEventListener(
    'pagehide',
    () => {
      port?.close()
      port = undefined
    },
    { once: true },
  )
}
