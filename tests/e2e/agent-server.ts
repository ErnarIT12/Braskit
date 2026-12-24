import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'

const entry = fileURLToPath(new URL('../../apps/server/src/test-agent-server.ts', import.meta.url))

// The real desktop discovers this server over its normal authenticated loopback bootstrap.
// Launching a source fixture keeps the test tooling independent of the server package.
export async function launchAgentFixture(home: string, mode: 'single' | 'parallel' = 'single') {
  const marks: Array<{ call: number; pending: number }> = []
  const child = fork(entry, mode === 'parallel' ? [home, mode] : [home], {
    execArgv: [],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      BRASKIT_REVIEW_API_KEY: '',
      BRASKIT_REVIEW_MODEL: '',
      BRASKIT_DRAFT_CODING_ENABLE: '',
      BRASKIT_DRAFT_CODING_PARALLEL_ENABLE: '',
      BRASKIT_DRAFT_CODING_CROSS_PROJECT_ENABLE: '',
      BRASKIT_DRAFT_CODING_API_KEY: '',
      BRASKIT_DRAFT_CODING_MODEL: '',
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  child.on('message', (message: unknown) => {
    const data = record(message)
    if (
      data?.kind === 'provider' &&
      typeof data.call === 'number' &&
      typeof data.pending === 'number'
    ) {
      marks.push({ call: data.call, pending: data.pending })
    }
  })
  const exited = once(child, 'close')
  let ready: unknown
  try {
    ready = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(12_000) }).then(
        (args) => args[0] as unknown,
      ),
      exited.then(() => null),
    ])
  } catch (error) {
    child.kill()
    throw new Error('Agent fixture readiness timed out', { cause: error })
  }
  let endpoint: ReturnType<typeof readFixtureEndpoint> | null = null
  try {
    if (mode === 'parallel') endpoint = readFixtureEndpoint(ready)
    else if (ready !== 'ready') throw new Error('Agent fixture exited before readiness')
  } catch (error) {
    child.kill()
    await exited
    throw error
  }
  return {
    get observedCalls() {
      return [...marks]
    },
    releaseParallel(call: number, outcome: 'complete' | 'fail') {
      if (!endpoint) throw Error('Expected the parallel Review fixture')
      child.send({ call, outcome })
    },
    async routeParallel(page: Page, packagedSocket: string) {
      if (!endpoint) throw Error('Expected the parallel Review fixture')
      return routeFixture(page, exactLoopbackSocket(packagedSocket), endpoint)
    },
    release(outcome: 'complete' | 'fail') {
      child.send(outcome)
    },
    async close() {
      if (child.connected) child.send('shutdown')
      const deadline = setTimeout(() => child.kill(), 5_000)
      try {
        const [code] = await exited
        if (code !== 0) throw new Error('Agent fixture failed to stop cleanly')
      } finally {
        clearTimeout(deadline)
      }
    },
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readFixtureEndpoint(value: unknown) {
  const data = record(value)
  if (data?.kind !== 'ready' || typeof data.url !== 'string' || typeof data.token !== 'string') {
    throw Error('Parallel Review fixture did not become ready')
  }
  return { url: exactLoopbackSocket(data.url), token: data.token }
}

function exactLoopbackSocket(value: string) {
  const url = URL.parse(value)
  if (
    !url ||
    url.protocol !== 'ws:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/ws' ||
    url.port === '' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw Error('Expected a synthetic loopback Review socket')
  }
  return url.href
}

function frame(value: unknown) {
  if (typeof value !== 'string') return null
  try {
    return record(JSON.parse(value) as unknown)
  } catch {
    return null
  }
}

// The untouched packaged renderer talks to a real synthetic loopback server via
// Playwright. Only the fixture token is forwarded; no bundled-server token is reused.
async function routeFixture(
  page: Page,
  packagedSocket: string,
  endpoint: { url: string; token: string },
  duplicateReviewBatch = true,
) {
  const state = {
    originalCalls: 0,
    agentSendCalls: 0,
    reviewRenames: 0,
    duplicateAccepted: 0,
    lostReplies: 0,
    welcomes: 0,
    historyReads: 0,
    projectUsageReads: 0,
    codingAvailability: 0,
    codingUsageSupport: 0,
    codingStatusReads: 0,
    codingStarts: 0,
    codingAdvances: 0,
    codingCancels: 0,
    parallelStarts: 0,
    parallelStatusReads: 0,
    codingOverviewReads: 0,
    crossProjectCapacityReads: 0,
    parallelAdvances: 0,
    parallelCancels: 0,
  }
  const duplicateId = 1_000_000_000
  await page.routeWebSocket(packagedSocket, (renderer) => {
    const upstream = new WebSocket(endpoint.url)
    const queued: string[] = []
    let stopped = false
    let original: number | null = null
    let accepted = false
    let duplicate = false

    function close() {
      if (stopped) return
      stopped = true
      upstream.close()
      void renderer.close({ code: 1012 }).catch(() => {})
    }

    function forward(data: string) {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data)
      else if (queued.length < 32) queued.push(data)
      else close()
    }

    renderer.onClose(() => {
      if (stopped) return
      stopped = true
      upstream.close()
    })
    renderer.onMessage((raw) => {
      const data = frame(raw)
      if (stopped || !data || typeof raw !== 'string') return
      if (data.type === 'hello') {
        forward(
          JSON.stringify({
            type: 'hello',
            protocol: data.protocol,
            client: data.client,
            token: endpoint.token,
          }),
        )
        return
      }
      forward(raw)
      if (
        data.type === 'call' &&
        (data.method === 'agent.session.create' ||
          data.method === 'agent.message.send' ||
          data.method === 'agent.turn.retry')
      )
        state.agentSendCalls++
      if (data.type === 'call' && data.method === 'agent.reviewSession.rename')
        state.reviewRenames++
      if (data.type === 'call' && data.method === 'agent.reviewBatch.list') state.historyReads++
      if (data.type === 'call' && data.method === 'agent.reviewUsage.project')
        state.projectUsageReads++
      if (data.type === 'call' && data.method === 'draftCoding.availability')
        state.codingAvailability++
      if (data.type === 'call' && data.method === 'draftCoding.usageSupport')
        state.codingUsageSupport++
      if (data.type === 'call' && data.method === 'draftCoding.status') state.codingStatusReads++
      if (data.type === 'call' && data.method === 'draftCoding.start') state.codingStarts++
      if (data.type === 'call' && data.method === 'draftCoding.advance') state.codingAdvances++
      if (data.type === 'call' && data.method === 'draftCoding.cancel') state.codingCancels++
      if (data.type === 'call' && data.method === 'draftCoding.parallelStatus')
        state.parallelStatusReads++
      if (data.type === 'call' && data.method === 'draftCoding.projectOverview')
        state.codingOverviewReads++
      if (data.type === 'call' && data.method === 'draftCoding.parallelProjectCapacity')
        state.crossProjectCapacityReads++
      if (data.type === 'call' && data.method === 'draftCoding.parallelStart')
        state.parallelStarts++
      if (data.type === 'call' && data.method === 'draftCoding.parallelAdvance')
        state.parallelAdvances++
      if (data.type === 'call' && data.method === 'draftCoding.parallelCancel')
        state.parallelCancels++
      if (data.type === 'call' && data.method === 'agent.reviewBatch.start') {
        state.originalCalls++
        if (duplicateReviewBatch && state.originalCalls === 1 && typeof data.id === 'number') {
          original = data.id
          // Same exact committed ID under a different test RPC envelope.
          forward(JSON.stringify({ ...data, id: duplicateId }))
        }
      }
    })
    upstream.addEventListener('open', () => {
      for (const item of queued.splice(0)) if (!stopped) upstream.send(item)
    })
    upstream.addEventListener('error', close)
    upstream.addEventListener('close', close)
    upstream.addEventListener('message', (event) => {
      if (stopped) return
      const data = frame(event.data)
      if (!data || typeof event.data !== 'string') return
      if (data.type === 'welcome') state.welcomes++
      if (data.type === 'result' && original !== null && data.id === original) {
        if (data.ok !== true) {
          renderer.send(event.data)
          return
        }
        accepted = true
      } else if (data.type === 'result' && original !== null && data.id === duplicateId) {
        duplicate = data.ok === true
        if (duplicate) state.duplicateAccepted++
        else close()
      } else {
        renderer.send(event.data)
      }
      if (accepted && duplicate && !stopped) {
        state.lostReplies++
        close()
      }
    })
  })
  return state
}

/** Source-only synthetic provider running the actual fixed-endpoint adapter and RPC lifecycle. */
export async function launchDraftCodingFixture(home: string) {
  const entry = fileURLToPath(
    new URL('../../apps/server/src/test-draft-coding-server.ts', import.meta.url),
  )
  const marks: { call: number; stage: string }[] = []
  const child = fork(entry, [home], {
    execArgv: [],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(braskit_|openai_|node_options)/i.test(key),
        ),
      ),
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  child.on('message', (message: unknown) => {
    const data = record(message)
    if (
      data?.kind === 'coding-request' &&
      typeof data.call === 'number' &&
      typeof data.stage === 'string'
    )
      marks.push({ call: data.call, stage: data.stage })
  })
  const exited = once(child, 'close')
  let endpoint: ReturnType<typeof readFixtureEndpoint>
  try {
    const ready = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(12_000) }).then(
        (args) => args[0] as unknown,
      ),
      exited.then(() => null),
    ])
    endpoint = readFixtureEndpoint(ready)
  } catch (error) {
    child.kill()
    await exited
    throw error
  }
  return {
    get observedCalls() {
      return [...marks]
    },
    route(page: Page, packagedSocket: string) {
      return routeFixture(page, exactLoopbackSocket(packagedSocket), endpoint, false)
    },
    async close() {
      if (child.connected) child.send('shutdown')
      const deadline = setTimeout(() => child.kill(), 5_000)
      try {
        const [code] = await exited
        if (code !== 0) throw Error('Draft Coding fixture failed to stop cleanly')
      } finally {
        clearTimeout(deadline)
      }
    },
  }
}

/** Two real, separately leased adapters with deliberately delayed synthetic HTTP responses. */
export async function launchParallelCodingFixture(home: string, crossProject = false) {
  const entry = fileURLToPath(
    new URL(
      crossProject
        ? '../../apps/server/src/test-cross-project-draft-coding-server.ts'
        : '../../apps/server/src/test-parallel-draft-coding-server.ts',
      import.meta.url,
    ),
  )
  const marks: { slot: string; stage: string; call: number }[] = []
  let unexpectedSolo = 0
  const child = fork(entry, [home], {
    execArgv: [],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(braskit_|openai_|node_options)/i.test(key),
        ),
      ),
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  child.on('message', (message: unknown) => {
    const data = record(message)
    if (
      data?.kind === 'parallel-request' &&
      typeof data.slot === 'string' &&
      typeof data.stage === 'string' &&
      typeof data.call === 'number'
    )
      marks.push({ slot: data.slot, stage: data.stage, call: data.call })
    if (data?.kind === 'unexpected-solo-request') unexpectedSolo++
  })
  const exited = once(child, 'close')
  let endpoint: ReturnType<typeof readFixtureEndpoint>
  try {
    const ready = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(12_000) }).then(
        (args) => args[0] as unknown,
      ),
      exited.then(() => null),
    ])
    endpoint = readFixtureEndpoint(ready)
  } catch (error) {
    child.kill()
    await exited
    throw error
  }
  return {
    get observedCalls() {
      return [...marks]
    },
    get unexpectedSolo() {
      return unexpectedSolo
    },
    release(slot: 'a' | 'b' | 'c' | 'd', stage: 'read' | 'proposal') {
      if (!child.connected) throw Error('Parallel fixture not connected')
      child.send({ kind: 'release', slot, stage })
    },
    route(page: Page, packagedSocket: string) {
      return routeFixture(page, exactLoopbackSocket(packagedSocket), endpoint, false)
    },
    async close() {
      if (child.connected) child.send('shutdown')
      const deadline = setTimeout(() => child.kill(), 5_000)
      try {
        const [code] = await exited
        if (code !== 0) throw Error('Parallel fixture failed to stop cleanly')
      } finally {
        clearTimeout(deadline)
      }
    },
  }
}
