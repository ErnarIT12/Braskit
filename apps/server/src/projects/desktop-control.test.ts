import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'vitest'
import { createOwnedDesktopProjects } from './desktop-control-client.ts'
import { acceptOwnedProjectControl } from './desktop-control-server.ts'
import { decodeProjectControlRequest } from './desktop-control-wire.ts'
import { nativeOwnedProjectResolver } from './desktop-project-resolver.ts'

const ROOT = '/native-project'
const PROJECT = { id: '11111111-1111-4111-8111-111111111111', name: 'Project', canonicalRoot: ROOT }
const nextTurn = () => new Promise<void>((done) => setImmediate(done))

function diagram() {
  const desktopToServer = new PassThrough()
  const serverToDesktop = new PassThrough()
  return {
    desktop: { input: serverToDesktop, output: desktopToServer },
    server: { input: desktopToServer, output: serverToDesktop },
  }
}

test('private project wire accepts only native-folder selection and same-scope release', () => {
  assert.deepEqual(
    decodeProjectControlRequest({ kind: 'select-folder', seq: 1, nativeFolder: ROOT }),
    { kind: 'select-folder', seq: 1, nativeFolder: ROOT },
  )
  for (const bad of [
    { kind: 'open-terminal', seq: 1 },
    { kind: 'select-folder', seq: 0, nativeFolder: ROOT },
    { kind: 'select-folder', seq: 1, nativeFolder: ROOT, env: {} },
    { kind: 'select-folder', seq: 1, nativeFolder: ROOT, uuid: PROJECT.id },
    { kind: 'select-folder', seq: 1, nativeFolder: 'a'.repeat(4097) },
    { kind: 'select-folder', seq: 1, nativeFolder: String.fromCharCode(0xd800) },
    { kind: 'select-folder', seq: 1, nativeFolder: ROOT + String.fromCharCode(0) },
  ])
    assert.equal(decodeProjectControlRequest(bad), undefined)
})

test('no authority before hello; one native-selected lease can be revoked by project event', async () => {
  const pipes = diagram()
  const desktop = createOwnedDesktopProjects(pipes.desktop)
  assert.equal(desktop.ready(), false)
  assert.equal(await desktop.acquireNativeFolder(ROOT, () => {}), undefined)
  let resolution = 0
  let stopWatching = 0
  let revoke = () => {}
  let revoked = 0
  const stop = acceptOwnedProjectControl(pipes.server, async (folder, stopScope) => {
    assert.equal(folder, ROOT)
    resolution++
    revoke = stopScope
    return {
      project: PROJECT,
      unsubscribe: () => {
        stopWatching++
      },
    }
  })
  await nextTurn()
  assert.equal(desktop.ready(), true)
  const scope = await desktop.acquireNativeFolder(ROOT, () => {
    revoked++
  })
  assert.ok(scope)
  assert.deepEqual(scope.project, PROJECT)
  assert.equal(await desktop.acquireNativeFolder(ROOT, () => {}), undefined)
  assert.equal(resolution, 1)
  await nextTurn()
  revoke()
  await nextTurn()
  assert.equal(revoked, 1)
  assert.equal(stopWatching, 1)
  scope.release()
  stop()
})

test('releasing chosen scope detaches watch, and closing the owned channel revokes its replacement', async () => {
  const pipes = diagram()
  let unwatch = 0
  let invalidated = 0
  const stop = acceptOwnedProjectControl(pipes.server, async () => ({
    project: PROJECT,
    unsubscribe: () => {
      unwatch++
    },
  }))
  const desktop = createOwnedDesktopProjects(pipes.desktop)
  await nextTurn()
  const one = await desktop.acquireNativeFolder(ROOT, () => {
    invalidated++
  })
  assert.ok(one)
  await nextTurn()
  one.release()
  await nextTurn()
  assert.equal(unwatch, 1)
  assert.equal(invalidated, 0)
  const second = await desktop.acquireNativeFolder(ROOT, () => {
    invalidated++
  })
  assert.ok(second)
  assert.notEqual(second.revision, one.revision)
  stop()
  await nextTurn()
  assert.equal(invalidated, 1)
  assert.equal(unwatch, 2)
  assert.equal(desktop.ready(), false)
})

test('closing private authority while lookup pending unsubscribes a late result and never returns it', async () => {
  const pipes = diagram()
  let arrived: () => void = () => {}
  let release: () => void = () => {}
  let ignored = 0
  const seen = new Promise<void>((resolve) => {
    arrived = resolve
  })
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  acceptOwnedProjectControl(pipes.server, async () => {
    arrived()
    await blocked
    return {
      project: PROJECT,
      unsubscribe: () => {
        ignored++
      },
    }
  })
  const desktop = createOwnedDesktopProjects(pipes.desktop)
  await nextTurn()
  const pending = desktop.acquireNativeFolder(ROOT, () => {
    throw Error('not an acquired lease')
  })
  await seen
  desktop.close()
  assert.equal(await pending, undefined)
  await nextTurn()
  release()
  await nextTurn()
  assert.equal(ignored, 1)
})

test('native resolver rejects unknown or replaced entries; lookup and watcher share one server turn', async () => {
  const states: string[] = []
  let sameRoot = true
  let healthy = true
  const resolver = nativeOwnedProjectResolver({
    platform: 'linux',
    async canonicalize() {
      return { path: ROOT, pathKey: ROOT }
    },
    lookupByKey(key) {
      states.push('lookup')
      assert.equal(key, ROOT)
      void Promise.resolve().then(() => {
        states.push('other turn')
      })
      return {
        ...PROJECT,
        canonicalRoot: sameRoot ? ROOT : '/replaced',
        pathKey: ROOT,
        inspectionOk: healthy,
      }
    },
    watch(p) {
      assert.equal(p, PROJECT.id)
      states.push('watch')
      return () => {
        states.push('unwatch')
      }
    },
  })
  assert.equal(await resolver('picked-relative-path', () => {}), undefined)
  sameRoot = false
  assert.equal(await resolver(ROOT, () => {}), undefined)
  sameRoot = true
  healthy = false
  assert.equal(await resolver(ROOT, () => {}), undefined)
  healthy = true
  const found = await resolver(ROOT, () => {})
  assert.ok(found)
  assert.deepEqual(states.slice(-3), ['lookup', 'watch', 'other turn'])
  found.unsubscribe()
  assert.equal(states.at(-1), 'unwatch')
})

test('first Windows native resolver refuses UNC, device, and drive-root folders', async () => {
  let count = 0
  const resolver = nativeOwnedProjectResolver({
    platform: 'win32',
    async canonicalize(path) {
      count++
      return { path, pathKey: path.toLowerCase() }
    },
    lookupByKey() {
      throw Error('invalid folder should not hit registry')
    },
    watch() {
      throw Error('invalid folder should not acquire')
    },
  })
  for (const folder of [
    'C:',
    'C:/',
    '\\\\server\\share',
    '\\\\?\\C:\\dir',
    '\\\\.\\pipe\\something',
  ]) {
    assert.equal(await resolver(folder, () => {}), undefined)
  }
  assert.equal(count, 1)
})

test('revocation during native resolution ends pending selection and drops its late watch', async () => {
  const pipes = diagram()
  let detached = 0
  let release: () => void = () => {}
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const stop = acceptOwnedProjectControl(pipes.server, async (_folder, invalidate) => {
    invalidate()
    await blocked
    return {
      project: PROJECT,
      unsubscribe: () => {
        detached++
      },
    }
  })
  const desktop = createOwnedDesktopProjects(pipes.desktop)
  await nextTurn()
  const pending = desktop.acquireNativeFolder(ROOT, () => {
    throw Error('never acquired')
  })
  assert.equal(await pending, undefined)
  release()
  await nextTurn()
  assert.equal(detached, 1)
  stop()
})

function line(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value))
  const encoded = Buffer.alloc(4 + payload.length)
  encoded.writeUInt32BE(payload.length)
  payload.copy(encoded, 4)
  return encoded
}

test('owned write-pipe finish revokes before the unclosed peer can send any notice', async () => {
  const pipes = diagram()
  const client = createOwnedDesktopProjects(pipes.desktop)
  pipes.server.output.write(line({ kind: 'hello', version: 1 }))
  let revoked = 0
  const pending = client.acquireNativeFolder(ROOT, () => {
    revoked++
  })
  pipes.server.output.write(line({ kind: 'scope', seq: 1, project: PROJECT }))
  const lease = await pending
  assert.ok(lease)
  assert.equal(lease.valid(), true)
  pipes.desktop.output.end()
  await nextTurn()
  assert.equal(revoked, 1)
  assert.equal(lease.valid(), false)
  assert.equal(client.ready(), false)
})

test('scope and revocation in the same read cannot resolve a usable lease', async () => {
  const pipes = diagram()
  const client = createOwnedDesktopProjects(pipes.desktop)
  pipes.server.output.write(line({ kind: 'hello', version: 1 }))
  let revoked = 0
  const pending = client.acquireNativeFolder(ROOT, () => {
    revoked++
  })
  pipes.server.output.write(
    Buffer.concat([
      line({ kind: 'scope', seq: 1, project: PROJECT }),
      line({ kind: 'revoked', seq: 1 }),
    ]),
  )
  assert.equal(await pending, undefined)
  assert.equal(revoked, 1)
  client.close()
})

test('release immediately after acquisition waits for the prior write without closing the private channel', async () => {
  class DelayedCallback extends PassThrough {
    #done: (() => void) | undefined
    override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: () => void) {
      this.#done = callback
      this.push(chunk)
    }
    flushOne() {
      const done = this.#done
      this.#done = undefined
      done?.()
    }
  }
  const desktopOut = new DelayedCallback()
  const serverOut = new PassThrough()
  const client = createOwnedDesktopProjects({ input: serverOut, output: desktopOut })
  let unwatch = 0
  const stop = acceptOwnedProjectControl({ input: desktopOut, output: serverOut }, async () => ({
    project: PROJECT,
    unsubscribe() {
      unwatch++
    },
  }))
  await nextTurn()
  const lease = await client.acquireNativeFolder(ROOT, () => {})
  assert.ok(lease)
  lease.release()
  assert.equal(client.ready(), true)
  assert.equal(lease.valid(), false)
  assert.equal(unwatch, 0)
  desktopOut.flushOne()
  await nextTurn()
  assert.equal(unwatch, 1)
  assert.equal(client.ready(), true)
  desktopOut.flushOne()
  stop()
})
