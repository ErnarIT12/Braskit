import assert from 'node:assert/strict'
import { test } from 'vitest'
import { createNativeTerminalIntent, displayNativeFolder } from './native-terminal-intent.ts'
import type { TerminalIntentLease } from './native-terminal-intent.ts'
import type { WorkbenchSender } from './terminal-ownership.ts'

function deferred() {
  let resolve = () => {}
  const done = new Promise<void>((done) => {
    resolve = done
  })
  return { done, resolve }
}

function fixture() {
  const parent = {}
  const sender: WorkbenchSender = {
    contents: {},
    frame: parent,
    mainFrame: parent,
    documentEpoch: {},
    url: 'braskit://app/index.html',
    focused: true,
  }
  let current = sender
  const ownerWatchers = new Set<() => void>()
  const changed = () => {
    for (const callback of ownerWatchers) callback()
  }
  let scopeValid = true
  let directoryValid = true
  let revoked: () => void = () => {}
  const state: string[] = []
  const root = '/private-project'
  const deps = {
    trustedWorkbenchUrl: sender.url,
    currentWorkbench: () => current,
    watchWorkbench(callback: () => void) {
      ownerWatchers.add(callback)
      return () => {
        ownerWatchers.delete(callback)
      }
    },
    async pickFolder() {
      state.push('pick')
      return root
    },
    async acquireNativeFolder(_folder: string, invalidated: () => void) {
      state.push('lookup')
      revoked = invalidated
      return {
        project: {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Project',
          canonicalRoot: root,
        },
        revision: {},
        valid: () => scopeValid,
        release() {
          state.push('release')
        },
      }
    },
    async pinNativeDirectory() {
      state.push('pin')
      return {
        canonicalRoot: root,
        valid: () => directoryValid,
        close() {
          state.push('close-pin')
        },
      }
    },
  }
  return {
    deps,
    sender,
    state,
    blur() {
      current = { ...current, focused: false }
      changed()
    },
    reload() {
      current = { ...current, documentEpoch: {} }
      changed()
    },
    navigate() {
      current = { ...current, url: 'braskit://app/other.html' }
      changed()
    },
    replaceFrame() {
      const frame = {}
      current = { ...current, frame, mainFrame: frame, documentEpoch: {} }
      changed()
    },
    revoke() {
      scopeValid = false
      revoked()
    },
    losePin() {
      directoryValid = false
    },
  }
}

test('the native intent is single-flight before folder picker and focus/document are rechecked after it', async () => {
  const f = fixture()
  const blocked = deferred()
  const intent = createNativeTerminalIntent({
    ...f.deps,
    async pickFolder() {
      await blocked.done
      return f.deps.pickFolder()
    },
    async confirmAndOpen() {
      throw Error('must not open')
    },
  })
  assert.ok(intent)
  assert.equal(await intent.request({ ...f.sender, frame: {} }), 'unavailable')
  const first = intent.request(f.sender)
  assert.equal(await intent.request(f.sender), 'busy')
  f.reload()
  blocked.resolve()
  assert.equal(await first, 'unavailable')
  assert.deepEqual(f.state, ['pick'])
})

test('both the registry lease and native directory must remain current immediately before consent', async () => {
  for (const fail of ['blur', 'revoke', 'losePin'] as const) {
    const f = fixture()
    let confirmations = 0
    const intent = createNativeTerminalIntent({
      ...f.deps,
      async pinNativeDirectory() {
        const pin = await f.deps.pinNativeDirectory()
        f[fail]()
        return pin
      },
      async confirmAndOpen() {
        confirmations++
        return { result: 'unavailable' }
      },
    })
    assert.ok(intent)
    assert.equal(await intent.request(f.sender), 'unavailable')
    assert.equal(confirmations, 0)
    assert.deepEqual(f.state, ['pick', 'lookup', 'pin', 'close-pin', 'release'])
  }
})

test('native intent holds one lease through confirmation and job cleanup after revocation', async () => {
  const f = fixture()
  const disposed = deferred()
  const received: { lease?: TerminalIntentLease } = {}
  let invalidate = 0
  const intent = createNativeTerminalIntent({
    ...f.deps,
    async confirmAndOpen(_sender, lease) {
      assert.equal(lease.valid(), true)
      lease.watch(() => {
        invalidate++
      })
      received.lease = lease
      return { result: 'opened', disposed: disposed.done }
    },
  })
  assert.ok(intent)
  assert.equal(await intent.request(f.sender), 'opened')
  f.revoke()
  assert.equal(received.lease?.valid(), false)
  assert.equal(invalidate, 1)
  assert.equal(await intent.request(f.sender), 'busy')
  disposed.resolve()
  await disposed.done
  assert.deepEqual(f.state, ['pick', 'lookup', 'pin', 'close-pin', 'release'])
})

test('native confirmation escapes controls and escape delimiters without changing the actual path', () => {
  const root = '/line\n\r\u202e\u2028/⟦U+0001⟧'
  assert.equal(
    displayNativeFolder(root),
    '/line⟦U+000A⟧⟦U+000D⟧⟦U+202E⟧⟦U+2028⟧/⟦U+27E6⟧U+0001⟦U+27E7⟧',
  )
  assert.equal(displayNativeFolder('C:\\Real folder'), 'C:\\Real folder')
})

test('same-origin document replacement or navigation during native confirmation revokes that lease', async () => {
  for (const replace of ['reload', 'navigate', 'replaceFrame'] as const) {
    const f = fixture()
    const modal = deferred()
    const confirm = deferred()
    const recorded: { lease?: TerminalIntentLease } = {}
    let revocations = 0
    let launchAttempts = 0
    const intent = createNativeTerminalIntent({
      ...f.deps,
      async confirmAndOpen(_sender, lease) {
        recorded.lease = lease
        lease.watch(() => {
          revocations++
        })
        modal.resolve()
        await confirm.done
        if (lease.valid()) launchAttempts++
        return { result: 'unavailable' }
      },
    })
    assert.ok(intent)
    const pending = intent.request(f.sender)
    await modal.done
    assert.equal(recorded.lease?.valid(), true)
    f[replace]()
    assert.equal(recorded.lease?.valid(), false)
    assert.equal(revocations, 1)
    confirm.resolve()
    assert.equal(await pending, 'unavailable')
    assert.equal(launchAttempts, 0)
    assert.deepEqual(f.state, ['pick', 'lookup', 'pin', 'close-pin', 'release'])
  }
})

test('expected focus transfer to terminal preserves identity until an actual owner change', async () => {
  const f = fixture()
  const modal = deferred()
  const confirm = deferred()
  const disposed = deferred()
  const observed: { lease?: TerminalIntentLease } = {}
  let revocations = 0
  const intent = createNativeTerminalIntent({
    ...f.deps,
    async confirmAndOpen(_sender, lease) {
      observed.lease = lease
      lease.watch(() => {
        revocations++
      })
      modal.resolve()
      await confirm.done
      if (!lease.valid()) return { result: 'unavailable' }
      return { result: 'opened', disposed: disposed.done }
    },
  })
  assert.ok(intent)
  const pending = intent.request(f.sender)
  await modal.done
  f.blur()
  assert.equal(observed.lease?.valid(), true)
  assert.equal(revocations, 0)
  confirm.resolve()
  assert.equal(await pending, 'opened')
  assert.equal(observed.lease?.valid(), true)
  assert.equal(revocations, 0)
  f.reload()
  assert.equal(observed.lease?.valid(), false)
  assert.equal(revocations, 1)
  assert.equal(await intent.request(f.sender), 'busy')
  disposed.resolve()
  await disposed.done
  assert.deepEqual(f.state, ['pick', 'lookup', 'pin', 'close-pin', 'release'])
})
