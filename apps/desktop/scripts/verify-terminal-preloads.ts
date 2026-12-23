import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { fileURLToPath } from 'node:url'

const files = ['../out/preload/index.cjs', '../out/terminal/preload/terminal-preload.cjs']
const allow = /\brequire\(\s*(['"])electron(?:\/(?:renderer|common))?\1\s*\)/g
for (const name of files) {
  const file = fileURLToPath(new URL(name, import.meta.url))
  const program = readFileSync(file, 'utf8')
  // CI checks emitted bytes, not only config assumptions. This never executes preload code.
  new Script('(function(require,module,exports){\n' + program + '\n})', { filename: file })
  const remaining = program.replaceAll(allow, '')
  if (/\brequire\s*\(|\bimport\s*\(/.test(remaining))
    throw new Error('Sandbox preload has a relative or unsupported dependency: ' + name)
}
console.log('Both sandbox preloads parse as standalone CommonJS with only Electron imports.')
