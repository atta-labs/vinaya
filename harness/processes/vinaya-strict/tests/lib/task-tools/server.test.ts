import { describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { spawnBudgetedAsync, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture.js'
import { createLogSink, setBranchIssueFallback } from '@harness/kernel/log/log-sink.js'
import { UnknownSeatError } from '@harness/kernel/tools/host/seat-host.js'
import {
  createTaskToolsMcpServer,
  dispatchToolCall,
  FRESH_PROCESS_TIMEOUT_MS,
  runCallInFreshProcess,
  serveTaskToolsStdio,
  TASK_TOOLS_MCP_SERVER_NAME,
  type TaskToolHandlers
} from '@harness/workflow/integration/server.js'
import { realCoordinatorDeps } from '@harness/workflow/thinking/planner/tools/planner-operations.js'

/**
 * `handleLine`'s own doc comment promises it never throws. In-process
 * coverage that a handler throwing or rejecting — a real failure mode
 * (`task_status`'s forge read shells out to `gh`) — is caught and turned
 * into one caller's `isError` refusal rather than an uncaught rejection,
 * which would otherwise be fatal to the whole server process. The
 * transport-level path (real stdio, the production handler set) is
 * `protocol.test.ts`.
 */

function serverWith(handlers: Partial<TaskToolHandlers>) {
  const base: TaskToolHandlers = {
    task_status: () => ({ ok: true, result: { items: [], nextCursor: null } }),
    task_escalation_read: () => ({
      ok: true,
      result: { items: [], nextCursor: null, observedAt: '2026-01-01T00:00:00.000Z', freshness: 'unknown' }
    }),
    task_pr_read: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
    task_resume: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
    task_cancel: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
    task_start: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } })
  }
  return createTaskToolsMcpServer({ serverVersion: '0.0.0-test', handlers: { ...base, ...handlers } })
}

async function callTool(server: ReturnType<typeof serverWith>, name: string) {
  const line = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } })
  const response = await server.handleLine(line)
  expect(response).not.toBeNull()
  return JSON.parse(response as string)
}

describe('task-tools MCP server — a handler exception never crashes the process', () => {
  it('a synchronously throwing handler becomes an isError refusal, not an uncaught throw', async () => {
    const server = serverWith({
      task_status: () => {
        throw new Error('gh: not authenticated')
      }
    })
    await expect(callTool(server, 'task_status')).resolves.toMatchObject({
      result: { isError: true, structuredContent: { error: { kind: 'infrastructure' } } }
    })
  })

  it('a rejecting async handler becomes an isError refusal, not an unhandled rejection', async () => {
    const server = serverWith({
      task_status: async () => {
        throw new Error('gh: network error')
      }
    })
    await expect(callTool(server, 'task_status')).resolves.toMatchObject({
      result: { isError: true, structuredContent: { error: { kind: 'infrastructure' } } }
    })
  })

  it('the refusal names the failing tool and the underlying message', async () => {
    const server = serverWith({
      task_status: () => {
        throw new Error('gh: not authenticated')
      }
    })
    const response = await callTool(server, 'task_status')
    expect(response.result.structuredContent.error.message).toContain('task_status')
    expect(response.result.structuredContent.error.message).toContain('gh: not authenticated')
  })

  it('a well-behaved handler on the same server is unaffected by a sibling call throwing', async () => {
    const server = serverWith({
      task_status: () => {
        throw new Error('gh: not authenticated')
      }
    })
    await callTool(server, 'task_status')
    const ok = await callTool(server, 'task_escalation_read')
    expect(ok.result.isError).toBe(false)
  })
})

/**
 * `dispatchToolCall` is the one place a caller-supplied tool name reaches a
 * real call path (every MCP client call runs through it) — this is that
 * gate's own regression case, distinct from `operator-grant.test.ts`'s
 * isolated fixture on `refuseUngrantedTool` alone. `grantCheck` is injected
 * here (rather than mocking `router.js` globally, which would leak across
 * the other files this shared bun process runs) so a call can be forced
 * through the ungranted branch without needing a catalog tool that is
 * actually outside the grant (there is none — `OPERATOR_TOOL_GRANT` holds
 * all six task tools); production callers never pass a fourth
 * argument, so they always get the real `refuseUngrantedTool`.
 */
describe('dispatchToolCall — the grant gate runs on the real call path, before any handler', () => {
  const handlers: TaskToolHandlers = {
    task_status: () => ({ ok: true, result: { items: [], nextCursor: null } }),
    task_escalation_read: () => ({
      ok: true,
      result: { items: [], nextCursor: null, observedAt: '2026-01-01T00:00:00.000Z', freshness: 'unknown' }
    }),
    task_pr_read: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
    task_resume: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
    task_cancel: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
    task_start: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } })
  }

  it('a refused tool never reaches its handler', async () => {
    let handlerCalled = false
    const refusingHandlers: TaskToolHandlers = {
      ...handlers,
      task_status: () => {
        handlerCalled = true
        return { ok: true, result: { items: [], nextCursor: null } }
      }
    }
    const result = await dispatchToolCall(refusingHandlers, 'task_status', {}, { caller: null }, () => ({
      kind: 'authority',
      message: 'the Operator is not granted "task_status"'
    }))
    expect(result).toEqual({
      ok: false,
      error: { kind: 'authority', message: 'the Operator is not granted "task_status"' }
    })
    expect(handlerCalled).toBe(false)
  })

  it('a granted tool still reaches its handler when the gate returns null', async () => {
    const result = await dispatchToolCall(handlers, 'task_status', {}, { caller: null }, () => null)
    expect(result).toEqual({ ok: true, result: { items: [], nextCursor: null } })
  })

  it('the real refuseUngrantedTool is used when no grantCheck is passed — the production wiring', async () => {
    const result = await dispatchToolCall(handlers, 'task_status', {}, { caller: null })
    expect(result).toEqual({ ok: true, result: { items: [], nextCursor: null } })
  })
})

/**
 * `serve`'s per-line dispatch is the one place two DIFFERENT tasks' calls
 * can be in flight on this shared, multi-tenant server at once.
 * `resume.ts`/`cancel.ts`'s handlers mutate
 * `process.env.VINAYA_TASK` around their own `log()` call — safe only if no
 * OTHER call's own mutate/restore can land in between. This models that
 * exact shape (a handler that mutates the shared env, yields, then reads it
 * back) without depending on the real handlers' filesystem state, and
 * proves two lines pushed into the stream back-to-back — no delay, no await
 * between them — never interleave.
 */
describe('serve — two different tasks never interleave through the shared per-line dispatch', () => {
  it('a slow first call is not clobbered by a second call for a different task arriving before it finishes', async () => {
    const observed: Record<string, string | undefined> = {}
    const handlers: TaskToolHandlers = {
      task_status: () => ({ ok: true, result: { items: [], nextCursor: null } }),
      task_escalation_read: () => ({
        ok: true,
        result: { items: [], nextCursor: null, observedAt: '2026-01-01T00:00:00.000Z', freshness: 'unknown' }
      }),
      task_pr_read: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
      task_resume: async (input) => {
        const task = String((input as { task: number }).task)
        const prev = process.env.VINAYA_TASK
        process.env.VINAYA_TASK = task
        // Yields the microtask/macrotask queue mid-handler — exactly where an
        // unserialized dispatcher would let a second call's own mutation of
        // the same shared `process.env.VINAYA_TASK` slip in.
        await new Promise((resolve) => setTimeout(resolve, 20))
        observed[task] = process.env.VINAYA_TASK
        if (prev === undefined) delete process.env.VINAYA_TASK
        else process.env.VINAYA_TASK = prev
        return { ok: true, result: { task } }
      },
      task_cancel: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
      task_start: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } })
    }
    const server = createTaskToolsMcpServer({ serverVersion: '0.0.0-test', handlers })

    const input = new PassThrough()
    const output = new PassThrough()
    const responses: unknown[] = []
    output.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        responses.push(JSON.parse(line))
      }
    })

    const servePromise = server.serve(input, output)
    const call = (id: number, task: number) =>
      `${JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'task_resume', arguments: { task } }
      })}\n`
    // Both lines pushed in the same tick, back-to-back — the shape that
    // raced before this fix.
    input.write(call(1, 111))
    input.write(call(2, 222))
    input.end()

    await servePromise

    expect(observed['111']).toBe('111')
    expect(observed['222']).toBe('222')
    expect(responses).toHaveLength(2)
  })
})

/**
 * `serve`'s serialized dispatch chains every
 * line through one `Promise` (the fix for the interleaving race above), but
 * a chained `.then()` sequence skips every later queued callback once one
 * link rejects — so an unguarded failure anywhere in one line's processing
 * (a handler result `JSON.stringify` can't serialize, say) would silently
 * stop dispatching every LATER line for the rest of the process's life, not
 * just the failing one. Two fixes close this: `handle`'s `tools/call` branch
 * now catches a `JSON.stringify` failure and turns it into this call's own
 * JSON-RPC error, and `serve`'s own chain link independently catches
 * whatever `handleLine`/`write` throw as a last line of defense. This proves
 * the chain survives either way: line 1 fails to serialize, line 2 (a
 * different, unrelated call) still gets its own response.
 */
describe('serve — a failure on one line never wedges dispatch for a later line', () => {
  it('a result JSON.stringify cannot serialize becomes this call’s own error response, and the next line still runs', async () => {
    const handlers: TaskToolHandlers = {
      // A BigInt field is valid JS but `JSON.stringify` throws on it —
      // exactly the "handler result isn't serializable" failure mode named
      // in the finding.
      task_status: () => ({ ok: true, result: { items: [], nextCursor: null, bad: 1n } }) as never,
      task_escalation_read: () => ({
        ok: true,
        result: { items: [], nextCursor: null, observedAt: '2026-01-01T00:00:00.000Z', freshness: 'unknown' }
      }),
      task_pr_read: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
      task_resume: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
      task_cancel: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } }),
      task_start: () => ({ ok: false, error: { kind: 'capability', message: 'stub' } })
    }
    const server = createTaskToolsMcpServer({ serverVersion: '0.0.0-test', handlers })

    const input = new PassThrough()
    const output = new PassThrough()
    const responses: Array<{ id: number; error?: { message: string } }> = []
    output.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        responses.push(JSON.parse(line))
      }
    })

    const servePromise = server.serve(input, output)
    const call = (id: number, name: string) =>
      `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })}\n`
    // Pushed back-to-back, no await between them — line 1's failure must not
    // stop line 2's chain link from ever running.
    input.write(call(1, 'task_status'))
    input.write(call(2, 'task_escalation_read'))
    input.end()

    await servePromise

    expect(responses).toHaveLength(2)
    expect(responses[0]?.id).toBe(1)
    expect(responses[0]?.error?.message).toContain('could not be serialized')
    expect(responses[1]?.id).toBe(2)
    expect(responses[1]?.error).toBeUndefined()
  })
})

/**
 * One launch serves one seat, picked from the server program's own launch
 * arguments — never from a tool-call argument. The Operator's seat is the
 * default; a seat no table declares refuses to start, naming the declared
 * seats.
 */
describe('the seat a launch serves', () => {
  it('a launch naming an undeclared seat refuses to start, naming the declared seats', () => {
    expect(() => createTaskToolsMcpServer({ serverVersion: '0.0.0-test', seat: 'reviewer' })).toThrow(UnknownSeatError)
    expect(() => createTaskToolsMcpServer({ serverVersion: '0.0.0-test', seat: 'reviewer' })).toThrow(
      'no seat named "reviewer" — this process declares: operator, planner'
    )
  })

  it('the stdio program refuses an undeclared seat argument before it serves', async () => {
    try {
      await expect(serveTaskToolsStdio('0.0.0-test', ['--seat', 'reviewer'])).rejects.toThrow(
        'this process declares: operator, planner'
      )
    } finally {
      // The server's start turned the branch fallback off for this process.
      setBranchIssueFallback(true)
    }
  })

  it('a launch with no seat argument reports the Operator server name it always has', async () => {
    const server = createTaskToolsMcpServer({ serverVersion: '0.0.0-test' })
    const line = await server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } }
      })
    )
    expect(JSON.parse(line ?? '{}').result?.serverInfo?.name).toBe(TASK_TOOLS_MCP_SERVER_NAME)
  })

  it('a seat named in a tool-call argument changes nothing — an ungranted tool is still refused before any handler', async () => {
    let called = false
    const server = createTaskToolsMcpServer({
      serverVersion: '0.0.0-test',
      handlers: {
        ...noopHandlers(),
        task_status: () => {
          called = true
          return { ok: true, result: { items: [], nextCursor: null } }
        }
      }
    })
    const line = await server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'merge', arguments: { seat: 'principal' } }
      })
    )
    expect(JSON.parse(line ?? '{}').result?.structuredContent?.error?.kind).toBe('validation')
    expect(called).toBe(false)
  })
})

describe('task-tools MCP server — a call after the checkout source moved', () => {
  const base: TaskToolHandlers = {
    ...noopHandlers(),
    task_status: () => ({ ok: true, result: { from: 'in-process' } })
  }
  const request = (method: string, params: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  const callStatus = async (server: ReturnType<typeof createTaskToolsMcpServer>, args: unknown = {}) =>
    JSON.parse((await server.handleLine(request('tools/call', { name: 'task_status', arguments: args }))) as string)

  it('answers in process, starting no process, while the revision is unchanged', async () => {
    const runs: unknown[] = []
    const server = createTaskToolsMcpServer({
      serverVersion: '0.0.0-test',
      handlers: base,
      sourceMoveGuard: {
        startRevision: 'aaa',
        readRevision: () => 'aaa',
        runFresh: async (call) => {
          runs.push(call)
          return null
        }
      }
    })
    const res = await callStatus(server)
    expect(res.result.structuredContent).toEqual({ from: 'in-process' })
    expect(runs).toEqual([])
  })

  it('answers through the fresh-process runner, unchanged, once the revision differs', async () => {
    const runs: { name: string; arguments: unknown }[] = []
    const server = createTaskToolsMcpServer({
      serverVersion: '0.0.0-test',
      handlers: base,
      sourceMoveGuard: {
        startRevision: 'aaa',
        readRevision: () => 'bbb',
        runFresh: async (call) => {
          runs.push(call)
          return { ok: false, error: { kind: 'capability', message: 'from fresh' } }
        }
      }
    })
    const res = await callStatus(server, { limit: 3 })
    expect(runs).toEqual([{ name: 'task_status', arguments: { limit: 3 } }])
    expect(res.result.isError).toBe(true)
    expect(res.result.structuredContent).toEqual({ error: { kind: 'capability', message: 'from fresh' } })
  })

  it('never forwards initialize or tools/list', async () => {
    const runs: unknown[] = []
    const server = createTaskToolsMcpServer({
      serverVersion: '0.0.0-test',
      handlers: base,
      sourceMoveGuard: {
        startRevision: 'aaa',
        readRevision: () => 'bbb',
        runFresh: async (call) => {
          runs.push(call)
          return null
        }
      }
    })
    await server.handleLine(request('initialize', {}))
    const list = JSON.parse((await server.handleLine(request('tools/list', {}))) as string)
    expect(list.result.tools.length).toBeGreaterThan(0)
    expect(runs).toEqual([])
  })

  it('carries the last accepted correction fingerprint between fresh processes', async () => {
    const fingerprints: (string | undefined)[] = []
    const initial = `sha256:${'a'.repeat(64)}`
    const next = `sha256:${'b'.repeat(64)}`
    const tranche = 'sample-plan'
    const server = createTaskToolsMcpServer({
      serverVersion: '0.0.0-test',
      seat: 'planner',
      correction: { tranche, fingerprint: initial },
      sourceMoveGuard: {
        startRevision: 'aaa',
        readRevision: () => 'bbb',
        runFresh: async (_call, correction) => {
          fingerprints.push(correction?.fingerprint)
          if (fingerprints.length === 2) return null
          return { ok: true, result: { tranche, fingerprint: next, tasks: 1 } }
        }
      }
    })
    const submit = async () =>
      JSON.parse(
        (await server.handleLine(
          request('tools/call', {
            name: 'plan_draft_submit',
            arguments: { tranche, expectedFingerprint: 'caller-value' }
          })
        )) as string
      )
    expect((await submit()).result.structuredContent.fingerprint).toBe(next)
    expect((await submit()).result.isError).toBe(true)
    expect((await submit()).result.structuredContent.fingerprint).toBe(next)
    expect(fingerprints).toEqual([initial, next, next])
  })

  it.each([
    ['gives no answer', async () => null],
    [
      'rejects',
      async () => {
        throw new Error('spawn failed')
      }
    ]
  ])('a runner that %s returns an error naming both revisions and the restart', async (_label, runFresh) => {
    const server = createTaskToolsMcpServer({
      serverVersion: '0.0.0-test',
      handlers: base,
      sourceMoveGuard: { startRevision: 'aaa111', readRevision: () => 'bbb222', runFresh }
    })
    const res = await callStatus(server)
    expect(res.result.isError).toBe(true)
    const message = res.result.structuredContent.error.message as string
    expect(message).toContain('aaa111')
    expect(message).toContain('bbb222')
    expect(message).toContain('Restart the tool server')
  })
})

/**
 * A stand-in for the server's entry program, never the real server. Its first
 * argument picks what it does with the call it is handed. `starts` starts three
 * waiting programs — one in its own process group, one there that ignores
 * SIGTERM, one in a group of its own — records their pids and never answers.
 */
const FRESH_ENTRY = `
const { spawn } = require('node:child_process')
const { renameSync, writeFileSync } = require('node:fs')
const [mode, pidFile] = process.argv.slice(2)
if (mode === 'silent') process.exit(0)
if (mode === 'answer') {
  console.log(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { structuredContent: { from: 'fresh' } } }))
  process.exit(0)
}
if (mode === 'starts') {
  const own = spawn('sleep', ['4817.31'], { stdio: 'ignore' })
  const stubborn = spawn('sh', ['-c', "trap '' TERM; exec sleep 4817.32"], { stdio: 'ignore' })
  const apart = spawn('sleep', ['4817.33'], { stdio: 'ignore', detached: true })
  const pids = { server: process.ppid, own: own.pid, stubborn: stubborn.pid, apart: apart.pid }
  writeFileSync(pidFile + '.part', JSON.stringify(pids))
  renameSync(pidFile + '.part', pidFile)
}
setInterval(() => {}, 1000)
`

function freshEntry(): { dir: string; entry: string; pidFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-fresh-call-'))
  const entry = join(dir, 'entry.cjs')
  writeFileSync(entry, FRESH_ENTRY)
  return { dir, entry, pidFile: join(dir, 'pids.json') }
}

const FRESH_CALL = { name: 'plan_review', arguments: {} }

describe('the fresh process limit', () => {
  const run = (mode: string, timeoutMs?: number) => {
    const { dir, entry } = freshEntry()
    return runCallInFreshProcess(dir, entry, [mode], FRESH_CALL, timeoutMs).finally(() =>
      rmSync(dir, { recursive: true, force: true })
    )
  }

  it('is 30 minutes, above the time limit of a plan review round', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-fresh-limit-'))
    try {
      expect(FRESH_PROCESS_TIMEOUT_MS).toBe(30 * 60 * 1000)
      expect(FRESH_PROCESS_TIMEOUT_MS).toBeGreaterThan(realCoordinatorDeps(dir).timeoutMs)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a program that never answers gives an error naming the tool, the time and the partial work', async () => {
    const outcome = await run('hang', 600)
    expect(outcome).toMatchObject({ ok: false, error: { kind: 'infrastructure' } })
    const message = (outcome as { error: { message: string } }).error.message
    expect(message).toContain('plan_review')
    expect(message).toContain('the time ran out after 0.01 minutes')
    expect(message).toContain('may have done part of its work')
    expect(message).toContain('read its state before calling it again')
    expect(message.toLowerCase()).not.toContain('restart')
  })

  it('a program that answers in time gives its answer unchanged and leaves no signal handler', async () => {
    const before = process.listenerCount('SIGTERM')
    expect(await run('answer')).toEqual({ ok: true, result: { from: 'fresh' } })
    expect(process.listenerCount('SIGTERM')).toBe(before)
  })

  it('a program that ends with no answer gives null', async () => {
    expect(await run('silent')).toBeNull()
  })
})

describe('a fresh process ends what the call started', () => {
  type Pids = { server: number; own: number; stubborn: number; apart: number }

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const until = async (condition: () => boolean): Promise<void> => {
    const deadline = Date.now() + 10_000
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('the condition never held')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  /** Runs a calling program that hands one call to the stand-in; `during` acts on it while it runs. */
  async function callAndCheck(timeoutMs: number | undefined, during: (pids: Pids) => void) {
    const { dir, entry, pidFile } = freshEntry()
    const caller = join(dir, 'caller.ts')
    const server = fileURLToPath(new URL('../../../integration/server.ts', import.meta.url))
    const args = [dir, entry, ['starts', pidFile], FRESH_CALL, ...(timeoutMs === undefined ? [] : [timeoutMs])]
    writeFileSync(
      caller,
      `import { runCallInFreshProcess } from ${JSON.stringify(server)}
const args = ${JSON.stringify(args)} as Parameters<typeof runCallInFreshProcess>
console.log(JSON.stringify(await runCallInFreshProcess(...args)))
`
    )
    let pids: Pids | undefined
    try {
      const running = spawnBudgetedAsync([process.execPath, caller], { env: stripVinayaEnv() })
      await until(() => existsSync(pidFile))
      pids = JSON.parse(readFileSync(pidFile, 'utf8')) as Pids
      during(pids)
      const result = await running
      const { own, stubborn, apart } = pids
      await until(() => !alive(own) && !alive(stubborn))
      expect(alive(apart)).toBe(true)
      return result
    } finally {
      for (const pid of pids === undefined ? [] : [pids.own, pids.stubborn, pids.apart]) {
        if (alive(pid)) process.kill(pid, 'SIGKILL')
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('after the limit', async () => {
    const result = await callAndCheck(1500, () => {})
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('the time ran out')
  }, 30_000)

  it.each([
    ['SIGTERM', 15],
    ['SIGINT', 2],
    ['SIGHUP', 1]
  ] as const)(
    'after %s to the calling program, which then ends with that signal',
    async (signal, number) => {
      const result = await callAndCheck(undefined, (pids) => process.kill(pids.server, signal))
      expect(result.status).toBe(128 + number)
      expect(result.stdout).toBe('')
    },
    30_000
  )
})

function noopHandlers(): TaskToolHandlers {
  const stub = () => ({ ok: false as const, error: { kind: 'capability' as const, message: 'stub' } })
  return {
    task_status: stub,
    task_escalation_read: stub,
    task_pr_read: stub,
    task_resume: stub,
    task_cancel: stub,
    task_start: stub
  }
}

/**
 * The server serves several tasks from the main checkout, so its start turns
 * the sink's branch-derived Issue fallback off before any sink is built: a
 * record it writes with no task named must carry no Issue, whatever task the
 * checkout's branch names. The undeclared-seat launch reaches the server's
 * start without taking over this process's stdout.
 */
describe('serve — a task-less record carries no Issue, whatever branch the checkout is on', () => {
  const DISPATCHED = {
    kind: 'dispatch' as const,
    event: 'dispatched' as const,
    payload: {},
    target_role: 'developer' as const,
    model: 'sonnet',
    effect_id: 'e1',
    prompt_hash: 'sha256:abc'
  }

  function taskBranchSink(onRead: () => void) {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-task-tools-fallback-'))
    const outbox = join(dir, 'outbox')
    const sink = createLogSink({
      outboxRoot: () => outbox,
      resolveLogDestination: () => ({ kind: 'folder', folder: outbox }),
      home: () => dir,
      hostname: () => 'test-host',
      cwd: () => dir,
      now: () => new Date('2026-09-05T00:00:00.000Z'),
      env: () => ({ VINAYA_ROLE: 'operator' }),
      resolveRepo: () => Promise.resolve({ owner: 'atta-labs', repo: 'vinaya' }),
      // The checkout sits on a branch naming task Issue 792.
      resolveBranchIssue: () => {
        onRead()
        return Promise.resolve(792)
      },
      vinayaVersion: () => '0.0.0-test',
      stderr: () => {}
    })
    return { sink, files: join(outbox, 'atta-labs-vinaya') }
  }

  it('after the server starts, the record lands under none with issue null and no branch read', async () => {
    setBranchIssueFallback(true)
    try {
      let beforeReads = 0
      const before = taskBranchSink(() => {
        beforeReads += 1
      })
      before.sink.log(DISPATCHED)
      await before.sink.drain()
      expect(beforeReads).toBe(1)
      expect(existsSync(join(before.files, '792.ndjson'))).toBe(true)

      await expect(serveTaskToolsStdio('0.0.0-test', ['--seat', 'reviewer'])).rejects.toThrow(UnknownSeatError)

      let afterReads = 0
      const after = taskBranchSink(() => {
        afterReads += 1
      })
      after.sink.log(DISPATCHED)
      await after.sink.drain()
      expect(afterReads).toBe(0)
      expect(existsSync(join(after.files, '792.ndjson'))).toBe(false)
      const line = JSON.parse(readFileSync(join(after.files, 'none.ndjson'), 'utf8').trim())
      expect(line.subject.issue).toBeNull()
    } finally {
      setBranchIssueFallback(true)
    }
  })
})
