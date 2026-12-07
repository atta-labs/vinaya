import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  registerRole,
  restoreRoleRegistry,
  saveRoleRegistry,
  type RoleRegistrySnapshot
} from '@harness/kernel/log/roles'
import { LogEventSchema } from '@harness/kernel/log/schema'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  spawnBudgetedAsync,
  spawnSyncBudgeted,
  stripVinayaEnv
} from '@harness/kernel/conformance/unit/process-fixture.js'
import {
  createDefaultLogSinkSlot,
  createLogSink,
  folderFallbackStatePath,
  LOG_DESTINATION_ANCHOR_MAX_RETRIES,
  LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS,
  OUTBOX_MAX_BYTES,
  readFolderFallbackState,
  recordFolderFallback,
  resolveLogAppendPath,
  setBranchIssueFallback,
  unresolvedLogDestination,
  type LogSinkDeps,
  type LogSinkFactory,
  type LogSink,
  type LogSinkOverrides
} from '@harness/kernel/log/log-sink.js'
import { registerDeferredLogSinkFactory } from '@harness/kernel/log/deferred-sink-factory.js'
import { vinayaProcessIntegration } from '../process/process-integration.js'

// The sink attributes only a registered role; this file registers the one it uses and puts the registry back.
let savedRoles: RoleRegistrySnapshot
beforeAll(() => {
  savedRoles = saveRoleRegistry()
  registerRole('developer', { reading: 'developer', title: 'Developer', reviews: false })
  registerRole('code-reviewer', { reading: 'code reviewer', title: 'Code review', reviews: true })
  registerRole('security', { reading: 'security reviewer', title: 'Security', reviews: true })
})
afterAll(() => restoreRoleRegistry(savedRoles))

// `resolveDoctrine`'s `git` calls run inside `log()`'s `.then()` chain; in a
// non-repo temp dir the first call fails (fast, but not instant), and a
// `setImmediate` racing that isn't reliable — a longer real delay is.
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 100))

const DISPATCHED = {
  kind: 'dispatch' as const,
  event: 'dispatched' as const,
  payload: {},
  target_role: 'developer' as const,
  model: 'sonnet',
  effect_id: 'e1',
  prompt_hash: 'sha256:abc'
}

function testDeps(overrides: Partial<LogSinkDeps> = {}): { dir: string; deps: LogSinkOverrides } {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-log-sink-'))
  return {
    dir,
    deps: {
      outboxRoot: () => join(dir, 'outbox'),
      // Every test in this file asserts against `<dir>/outbox/...` — a
      // fixed folder destination reproduces that layout exactly, leaving
      // the `logs` setting's own resolution (default folder, server queue
      // + drain, trust-anchor gating) to `log-destination.test.ts`
      // ([task-files-v1] 5).
      resolveLogDestination: () => ({ kind: 'folder', folder: join(dir, 'outbox') }),
      home: () => dir,
      hostname: () => 'test-host',
      cwd: () => dir,
      now: () => new Date('2026-09-05T00:00:00.000Z'),
      env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
      resolveRepo: () => Promise.resolve({ owner: 'atta-labs', repo: 'vinaya' }),
      // Injected like every other read this harness stubs: left to the real
      // default, a test running inside this repository's own task worktree
      // would shell out to `git`/`gh` and attribute its fixture events to
      // whatever task the checkout happens to be on.
      resolveBranchIssue: () => Promise.resolve(null),
      vinayaVersion: () => '0.24.1',
      stderr: () => {},
      ...overrides
    }
  }
}

describe('log-sink — a valid line', () => {
  it('snapshots concurrent launch roles, rounds and attempts without changing the driver environment', async () => {
    const { dir, deps } = testDeps()
    const sink = createLogSink(deps)
    sink.log(DISPATCHED, { role: 'code-reviewer', round: 2, attempt: 3 })
    sink.log(DISPATCHED, { role: 'security', round: 2, attempt: 1 })
    sink.log(DISPATCHED)
    await sink.drain()
    const rows = readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(rows.map((row) => [row.subject.role, row.subject.round, row.meta.lineage.attempt])).toEqual([
      ['code-reviewer', 2, 3],
      ['security', 2, 1],
      ['developer', undefined, null]
    ])
    expect(rows[0].meta.provenance).toBe('parent_attributed')
    expect(deps.env?.().VINAYA_ROLE).toBe('developer')
  })

  it('appends one ndjson line whose meta/subject are filled from the injected environment', async () => {
    const { dir, deps } = testDeps()
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson')
    const lines = readFileSync(path, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)
    const parsed = JSON.parse(lines[0]!)
    expect(parsed.subject.role).toBe('developer')
    expect(parsed.subject.issue).toBe(404)
    expect(parsed.meta.repo).toBe('atta-labs/vinaya')
    expect(parsed.meta.host).toBe('cli')
  })

  it("defaults meta.lineage.run to this sink's own runId when VINAYA_RUN is unset (task-log-v1 task 6, O1: 'linked to the current run')", async () => {
    const { dir, deps } = testDeps()
    const { log, runId } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson')
    const parsed = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(parsed.meta.lineage.run).toBe(runId)
    expect(parsed.meta.run_id).toBe(runId)
  })

  it("honors an explicit VINAYA_RUN over this process's own runId — a caller that structurally knows a broader run identity (e.g. a loop_id) still wins", async () => {
    const { dir, deps } = testDeps({
      env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404', VINAYA_RUN: 'loop-abc' })
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson')
    const parsed = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(parsed.meta.lineage.run).toBe('loop-abc')
  })

  it("writes schema 4: the work reference defaults to the task's Issue number as text, the flow to vinaya, everything else null", async () => {
    const { dir, deps } = testDeps()
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const parsed = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8').trim())
    expect(parsed.meta.schema).toBe(4)
    expect(parsed.meta.process).toEqual({ id: 'vinaya', version: null, digest: null })
    expect(parsed.meta.runner).toEqual({ id: 'standalone', version: null })
    expect(parsed.subject.issue).toBe(404)
    expect(parsed.meta.work).toEqual({ ref: '404', repo: 'atta-labs/vinaya', change: null, revision: null })
    expect(parsed.meta.flow).toEqual({ id: 'vinaya', version: null })
    expect(parsed.meta.runtime).toBeNull()
    expect(parsed.meta.source).toBeNull()
  })

  it('reads the work reference, flow, runtime and source from VINAYA_WORK_REF, VINAYA_FLOW, VINAYA_FLOW_VERSION, VINAYA_RUNTIME and VINAYA_SOURCE', async () => {
    const { dir, deps } = testDeps({
      env: () => ({
        VINAYA_ROLE: 'developer',
        VINAYA_TASK: '404',
        VINAYA_WORK_REF: 'ACME-17',
        VINAYA_FLOW: 'acme-release',
        VINAYA_FLOW_VERSION: '4',
        VINAYA_RUNTIME: 'codex',
        VINAYA_PROCESS_ID: 'acme',
        VINAYA_PROCESS_VERSION: '1.0',
        VINAYA_PROCESS_DIGEST: 'digest',
        VINAYA_RUNNER_ID: 'vinaya-engine',
        VINAYA_RUNNER_VERSION: '2.0',
        VINAYA_SOURCE: 'acme-ci'
      })
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const parsed = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8').trim())
    expect(parsed.meta.work.ref).toBe('ACME-17')
    expect(parsed.meta.flow).toEqual({ id: 'acme-release', version: '4' })
    expect(parsed.meta.runtime).toBe('codex')
    expect(parsed.meta.process).toEqual({ id: 'acme', version: '1.0', digest: 'digest' })
    expect(parsed.meta.runner).toEqual({ id: 'vinaya-engine', version: '2.0' })
    expect(parsed.meta.source).toBe('acme-ci')
    expect(parsed.subject.issue).toBe(404)
  })

  it('two calls in the same millisecond each carry a distinct, correctly-assigned seq', async () => {
    // `seq` is assigned synchronously at call time (call order), not at
    // write time — two overlapping async appends are not guaranteed to
    // land in that order, which is exactly why a reader sorts by `seq`
    // instead of trusting file position (spec §19's `(run_id, seq)` key).
    const { dir, deps } = testDeps()
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson')
    const lines = readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    const seqs = lines.map((l) => l.meta.seq).sort((a, b) => a - b)
    expect(seqs).toEqual([0, 1])
  })
})

describe('log-sink — the pull request number', () => {
  it('parses VINAYA_PR into subject.pr and records none when it is unset', async () => {
    for (const [value, expected] of [
      ['977', 977],
      [undefined, undefined]
    ] as const) {
      const { dir, deps } = testDeps({
        env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404', ...(value ? { VINAYA_PR: value } : {}) })
      })
      const { log } = createLogSink(deps)
      log(DISPATCHED)
      await flush()
      const parsed = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8').trim())
      expect(parsed.subject.pr).toBe(expected)
      expect(parsed.meta.work.change).toBe(expected === undefined ? null : String(expected))
      expect(LogEventSchema.safeParse(parsed).success).toBe(true)
    }
  })
})

describe('log-sink — asserted provenance and call-time attribution', () => {
  it('writes asserted provenance and snapshots pull request and attempt before async work', async () => {
    const env = { VINAYA_ROLE: 'developer', VINAYA_TASK: '404', VINAYA_PR: '977', VINAYA_ATTEMPT: '2' }
    const { dir, deps } = testDeps({ env: () => env, provenance: 'parent_attributed' })
    const sink = createLogSink(deps)
    sink.log(DISPATCHED)
    env.VINAYA_PR = '978'
    env.VINAYA_ATTEMPT = '3'
    await sink.drain()
    sink.logSync(DISPATCHED)
    const lines = readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(lines.map((line) => line.meta.work.change)).toEqual(['977', '978'])
    expect(lines.map((line) => line.meta.lineage.attempt)).toEqual([2, 3])
    for (const line of lines) {
      expect(line.meta.provenance).toBe('parent_attributed')
      expect(LogEventSchema.safeParse(line).success).toBe(true)
    }
  })
})

describe('log-sink — defeat cases', () => {
  it('refuses an invalid payload without writing anything', async () => {
    const { dir, deps } = testDeps()
    const { log } = createLogSink(deps)
    log({ ...DISPATCHED, extraKey: 'not allowed' } as never)
    await flush()
    expect(() => statSync(join(dir, 'outbox'))).toThrow()
  })

  it('refuses a symlinked outbox target — writes nothing', async () => {
    const { dir, deps } = testDeps()
    const outboxDir = join(dir, 'outbox', 'atta-labs-vinaya')
    const elsewhere = join(dir, 'elsewhere.ndjson')
    writeFileSync(elsewhere, 'pre-existing\n')
    mkdirSync(outboxDir, { recursive: true })
    symlinkSync(elsewhere, join(outboxDir, '404.ndjson'))

    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    expect(readFileSync(elsewhere, 'utf8')).toBe('pre-existing\n')
  })

  it('rotates the file to .1.ndjson once it is at the cap, then appends fresh', async () => {
    const { dir, deps } = testDeps()
    const outboxDir = join(dir, 'outbox', 'atta-labs-vinaya')
    mkdirSync(outboxDir, { recursive: true })
    const target = join(outboxDir, '404.ndjson')
    writeFileSync(target, 'x'.repeat(OUTBOX_MAX_BYTES + 1))

    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const rotated = readFileSync(join(outboxDir, '404.1.ndjson'), 'utf8')
    expect(rotated.length).toBe(OUTBOX_MAX_BYTES + 1)
    const fresh = readFileSync(target, 'utf8').trim().split('\n')
    expect(fresh).toHaveLength(1)
  })

  it('reports dropped identities via one stderr line when rotation overwrites an existing .1.ndjson backup', async () => {
    const { dir, deps } = testDeps()
    const outboxDir = join(dir, 'outbox', 'atta-labs-vinaya')
    mkdirSync(outboxDir, { recursive: true })
    const target = join(outboxDir, '404.ndjson')
    const backup = join(outboxDir, '404.1.ndjson')
    const existingLine = JSON.stringify({
      meta: {
        schema: 1,
        ts: '2026-09-05T00:00:00.000Z',
        run_id: 'priorRun',
        seq: 7,
        repo: null,
        vinaya: '0.0.0',
        doctrine: 'unknown',
        host: 'cli',
        machine: 'deadbeef'
      },
      subject: { issue: 404, role: 'developer' },
      kind: 'forge_write',
      event: 'validated',
      payload: {},
      op: 'issue.comment',
      target: { issue: 404 }
    })
    writeFileSync(backup, `${existingLine}\n`)
    writeFileSync(target, 'x'.repeat(OUTBOX_MAX_BYTES + 1))

    const messages: string[] = []
    const { log } = createLogSink({ ...deps, stderr: (m) => messages.push(m) })
    log(DISPATCHED)
    await flush()

    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('1 record(s) permanently lost')
    expect(messages[0]).toContain('priorRun:7')
  })

  it('reports nothing on the first-ever rotation — there is no prior backup to lose', async () => {
    const { dir, deps } = testDeps()
    const outboxDir = join(dir, 'outbox', 'atta-labs-vinaya')
    mkdirSync(outboxDir, { recursive: true })
    const target = join(outboxDir, '404.ndjson')
    writeFileSync(target, 'x'.repeat(OUTBOX_MAX_BYTES + 1))

    const messages: string[] = []
    const { log } = createLogSink({ ...deps, stderr: (m) => messages.push(m) })
    log(DISPATCHED)
    await flush()

    expect(messages).toHaveLength(0)
  })

  it('never throws when the outbox directory cannot be created — one stderr line, no exception', async () => {
    const { dir, deps } = testDeps()
    // A file where a directory needs to go: mkdirSync will fail with ENOTDIR.
    const blocker = join(dir, 'outbox')
    writeFileSync(blocker, 'not a directory')
    let stderrCalls = 0
    const { log } = createLogSink({
      ...deps,
      stderr: () => {
        stderrCalls++
      }
    })
    expect(() => log(DISPATCHED)).not.toThrow()
    await flush()
    expect(stderrCalls).toBe(1)
  })

  it('resolveRepo() returning null writes under outbox/unresolved with meta.repo: null', async () => {
    const { dir, deps } = testDeps({ resolveRepo: () => Promise.resolve(null) })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'unresolved', '404.ndjson')
    const line = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(line.meta.repo).toBeNull()
  })

  it('an unattributed session (no VINAYA_TASK) files under none.ndjson', async () => {
    const { dir, deps } = testDeps({ env: () => ({}) })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'atta-labs-vinaya', 'none.ndjson')
    const line = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(line.subject.role).toBe('unattributed')
    expect(line.subject.issue).toBeNull()
  })

  it('a forged meta/subject field on the caller-supplied event never overrides the trusted header (review BLOCKER)', async () => {
    // `LogEventInput`'s type strips `meta`/`subject`, but TS's excess-property
    // check only fires on a fresh object literal — a value coming through a
    // wider type or `as never` can still carry them at runtime. The header
    // must win regardless of spread order.
    const { dir, deps } = testDeps()
    const forged = {
      ...DISPATCHED,
      subject: { issue: 999, role: 'principal' },
      meta: { repo: 'attacker/owned' }
    }
    const { log } = createLogSink(deps)
    log(forged as never)
    await flush()
    const path = join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson')
    const line = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(line.subject.role).toBe('developer')
    expect(line.subject.issue).toBe(404)
    expect(line.meta.repo).toBe('atta-labs/vinaya')
  })

  it('an unsafe owner/repo (path traversal) falls back to unresolved rather than escaping the outbox root (review HIGH)', async () => {
    const { dir, deps } = testDeps({
      resolveRepo: () => Promise.resolve({ owner: 'evil', repo: '../../../../../../tmp/evil' })
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'unresolved', '404.ndjson')
    const line = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(line.meta.repo).toBeNull()
    // Nothing was created outside the sandboxed outbox root.
    expect(() => statSync('/tmp/evil')).toThrow()
  })

  it('an owner/repo containing a path separator also falls back to unresolved', async () => {
    const { dir, deps } = testDeps({
      resolveRepo: () => Promise.resolve({ owner: 'a/b', repo: 'c' })
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'outbox', 'unresolved', '404.ndjson')
    const line = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(line.meta.repo).toBeNull()
  })
})

describe('log-sink — the Issue a branch names (O1, O2)', () => {
  it('fills subject.issue from the branch when the process carries no VINAYA_TASK', async () => {
    const { dir, deps } = testDeps({ env: () => ({}), resolveBranchIssue: () => Promise.resolve(792) })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const line = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '792.ndjson'), 'utf8').trim())
    expect(line.subject.issue).toBe(792)
    // The branch is not an environment correlation: naming the issue never
    // strengthens the claim about who attributed the event.
    expect(line.meta.provenance).toBe('unavailable')
  })

  it('leaves subject.issue null when the branch names no resolvable task — never a guessed number', async () => {
    const { dir, deps } = testDeps({ env: () => ({}), resolveBranchIssue: () => Promise.resolve(null) })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const line = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', 'none.ndjson'), 'utf8').trim())
    expect(line.subject.issue).toBeNull()
  })

  it('O2: an event that already names its task and role is unchanged, and the branch is never consulted', async () => {
    let calls = 0
    const { dir, deps } = testDeps({
      resolveBranchIssue: () => {
        calls += 1
        return Promise.resolve(999)
      }
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const line = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8').trim())
    expect(line.subject.issue).toBe(404)
    expect(line.subject.role).toBe('developer')
    expect(calls).toBe(0)
  })

  it('resolves the branch at most once per process, however many events it logs', async () => {
    let calls = 0
    const { dir, deps } = testDeps({
      env: () => ({}),
      resolveBranchIssue: () => {
        calls += 1
        return Promise.resolve(792)
      }
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    log(DISPATCHED)
    log(DISPATCHED)
    await flush()
    const lines = readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '792.ndjson'), 'utf8')
      .trim()
      .split('\n')
    expect(lines).toHaveLength(3)
    expect(lines.map((l) => JSON.parse(l).meta.seq)).toEqual([0, 1, 2])
    expect(calls).toBe(1)
  })

  it('a failed lookup never drops the event — the line lands with issue null', async () => {
    const { dir, deps } = testDeps({
      env: () => ({}),
      resolveBranchIssue: () => Promise.reject(new Error('gh: not authenticated'))
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const line = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', 'none.ndjson'), 'utf8').trim())
    expect(line.subject.issue).toBeNull()
    expect(line.kind).toBe('dispatch')
  })
})

describe('log-sink — what the branch lookup costs, and when (O1)', () => {
  it('never reads the branch for a process that records nothing — no git, no gh, no forge spend', async () => {
    let calls = 0
    const { deps } = testDeps({
      env: () => ({}),
      resolveLogDestination: () => ({ kind: 'none', reason: 'no log server is configured' }),
      resolveBranchIssue: () => {
        calls += 1
        return Promise.resolve(792)
      }
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    expect(calls).toBe(0)
  })

  it('holds call order even when only some events wait for the lookup', async () => {
    // The mixed case the shared context alone no longer covers: the first
    // event has no task and waits for a slow branch lookup, the second
    // names its own task and would otherwise overtake it.
    let env: NodeJS.ProcessEnv = {}
    const { dir, deps } = testDeps({
      env: () => env,
      resolveBranchIssue: () => new Promise((resolve) => setTimeout(() => resolve(404), 50))
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    env = { VINAYA_TASK: '404' }
    log(DISPATCHED)
    await flush()
    const lines = readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8')
      .trim()
      .split('\n')
    expect(lines.map((l) => JSON.parse(l).meta.seq)).toEqual([0, 1])
  })
})

describe('log-sink — the append path spends nothing when nothing is recorded (O1)', () => {
  it('reads no branch for a `none` destination, the same rule log() applies', async () => {
    let calls = 0
    const path = await resolveLogAppendPath({ owner: 'atta-labs', repo: 'vinaya' }, null, {
      env: () => ({}),
      outboxRoot: () => '/queue',
      resolveLogDestination: () => ({ kind: 'none', reason: 'no log server is configured' }),
      resolveBranchIssue: () => {
        calls += 1
        return Promise.resolve(792)
      }
    })
    // A `vinaya dispatch` on a machine with no `logs` setting, or a CI job
    // deliberately holding no delivery credential, must spend no `git` read
    // and above all no credentialed `gh` call to fill a field no event carries.
    expect(calls).toBe(0)
    expect(path).toBe('/queue/atta-labs-vinaya/none.ndjson')
  })

  it('asks the forge about the repository the event is FILED under', async () => {
    const asked: (string | null)[] = []
    await resolveLogAppendPath({ owner: 'atta-labs', repo: 'vinaya' }, null, {
      env: () => ({}),
      outboxRoot: () => '/queue',
      resolveLogDestination: () => ({ kind: 'folder', folder: '/srv/logs' }),
      resolveBranchIssue: (repo) => {
        asked.push(repo)
        return Promise.resolve(792)
      }
    })
    // `meta.repo` and the outbox directory come from the resolved repository
    // (whose first source is `VINAYA_REPO`), so a number confirmed against some
    // other repository — whatever this directory's git remote happens to name
    // — would be filed where it was never confirmed.
    expect(asked).toEqual(['atta-labs/vinaya'])
  })
})

describe('log-sink — the trust-anchor config is cached per repository (O1, O3)', () => {
  it("logs from two repositories, each reading its own config once, neither served the other's", () => {
    // The REAL trust-anchor read, in a child, with a counting `gh` on `PATH`
    // that answers each repository its OWN `logs.url` — the exact shape a
    // `bun:test` runner takes when one file drives this repository's checkout
    // and a later file drives a fixture repository of its own. Before the
    // cache was keyed by repository root the first read filled a single slot
    // and the second repository was served the first's config; this proves it
    // is not, and that one repository still reads exactly once (O3).
    const scratch = mkdtempSync(join(tmpdir(), 'vinaya-anchor-perrepo-'))
    const binDir = join(scratch, 'bin')
    const calls = join(scratch, 'gh-calls')
    mkdirSync(binDir)
    const repoNamed = (name: string): string => {
      const dir = join(scratch, name)
      mkdirSync(dir)
      const git = (...args: string[]): void => {
        const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
        if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
      }
      git('init', '--initial-branch=main')
      git('config', 'user.email', 'test@example.com')
      git('config', 'user.name', 'Test')
      // A real remote so `trustAnchorRepoAsync` resolves `attalabs/<name>` from
      // it; the working tree carries NO `vinaya.config.json`, so the local
      // config is null and only the anchor read (the `gh` shim) decides the
      // destination.
      git('remote', 'add', 'origin', `https://github.com/attalabs/${name}.git`)
      writeFileSync(join(dir, 'a.txt'), 'a')
      git('add', 'a.txt')
      git('commit', '-m', 'init')
      return dir
    }
    const repoA = repoNamed('repo-a')
    const repoB = repoNamed('repo-b')
    // The shim reads which repository `gh api repos/attalabs/<name>/contents/…`
    // was asked for, records it (one line per real read), and answers that
    // repository its own `logs.url` as base64 `.content`.
    writeFileSync(
      join(binDir, 'gh'),
      '#!/bin/sh\n' +
        'case "$2" in\n' +
        '  *repo-a*) name=repo-a ;;\n' +
        '  *repo-b*) name=repo-b ;;\n' +
        '  *) exit 1 ;;\n' +
        'esac\n' +
        `echo "$name" >> ${JSON.stringify(calls)}\n` +
        'printf \'%s\' "{\\"logs\\":{\\"url\\":\\"https://$name.example/ingest\\"}}" | base64 | tr -d \'\\n\'\n' +
        'echo\n',
      { mode: 0o755 }
    )

    const sinkModule = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
    const probe = join(scratch, 'probe.ts')
    writeFileSync(
      probe,
      `await (await import(${JSON.stringify(join(import.meta.dir, '..', '..', '..', '..', '..', 'harness', 'processes', 'vinaya-strict', 'integration', 'config', 'compose.ts'))})).installVinayaConfigProvider()\nimport { resolveUnattendedServerSetting, resetTrustAnchorConfigMemo } from ${JSON.stringify(sinkModule)}\n` +
        'const [a, b] = process.argv.slice(2) as [string, string]\n' +
        'resetTrustAnchorConfigMemo()\n' +
        'process.chdir(a)\n' +
        'const a1 = await resolveUnattendedServerSetting()\n' +
        'const a2 = await resolveUnattendedServerSetting()\n' +
        'process.chdir(b)\n' +
        'const b1 = await resolveUnattendedServerSetting()\n' +
        'console.log(JSON.stringify({ a1: a1?.url ?? null, a2: a2?.url ?? null, b1: b1?.url ?? null }))\n'
    )
    // Clear the runner/Vinaya repo hints so `trustAnchorRepoAsync` resolves each
    // repository from ITS OWN git remote, not one process-wide slug.
    const probeEnv: NodeJS.ProcessEnv = { ...stripVinayaEnv(), PATH: `${binDir}:${process.env.PATH ?? ''}` }
    delete probeEnv.GITHUB_REPOSITORY
    delete probeEnv.VINAYA_REPO
    delete probeEnv.GH_TOKEN
    delete probeEnv.GITHUB_TOKEN
    const run = spawnSyncBudgeted(
      'bun',
      [probe, repoA, repoB],
      { cwd: tmpdir(), encoding: 'utf8', env: probeEnv },
      60_000,
      'anchor-per-repo probe'
    )
    if (run.status !== 0) throw new Error(`probe failed: ${run.stderr}`)
    const answer = JSON.parse(run.stdout.trim().split('\n').pop() as string)
    // Each repository resolved its OWN url; the second read of repo-a reused
    // the first (same url, no extra call), and repo-b was never served repo-a's.
    expect(answer.a1).toBe('https://repo-a.example/ingest')
    expect(answer.a2).toBe('https://repo-a.example/ingest')
    expect(answer.b1).toBe('https://repo-b.example/ingest')
    // Exactly one real anchor read per repository: repo-a once despite two
    // resolutions (O3), repo-b once — never repo-a twice, never repo-b served
    // from repo-a's slot.
    expect(readFileSync(calls, 'utf8').trim().split('\n').sort()).toEqual(['repo-a', 'repo-b'])
  }, 120_000)
})

describe('log-sink — a process that serves several tasks (O1)', () => {
  it('never reads the branch once the fallback is off, and keeps issue null', async () => {
    let calls = 0
    const { dir, deps } = testDeps({
      env: () => ({ VINAYA_ROLE: 'developer' }),
      resolveBranchIssue: () => {
        calls += 1
        return Promise.resolve(792)
      }
    })
    setBranchIssueFallback(false)
    try {
      const { log } = createLogSink(deps)
      log(DISPATCHED)
      await flush()
      const line = JSON.parse(readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', 'none.ndjson'), 'utf8').trim())
      expect(line.subject.issue).toBeNull()
      expect(calls).toBe(0)
    } finally {
      setBranchIssueFallback(true)
    }
  })

  it('the append path a caller polls is off too, so the two still name the same file', async () => {
    setBranchIssueFallback(false)
    try {
      const path = await resolveLogAppendPath({ owner: 'atta-labs', repo: 'vinaya' }, null, {
        env: () => ({}),
        outboxRoot: () => join(tmpdir(), 'vinaya-test-outbox'),
        resolveLogDestination: () => ({ kind: 'server', url: 'https://example.invalid' }),
        resolveBranchIssue: () => Promise.resolve(792)
      })
      expect(path.endsWith('none.ndjson')).toBe(true)
    } finally {
      setBranchIssueFallback(true)
    }
  })
})

describe('log-sink — the append path mirrors what log() writes (O1)', () => {
  it('names the branch-derived file a task-less process actually appends to', async () => {
    const { dir, deps } = testDeps({ env: () => ({}), resolveBranchIssue: () => Promise.resolve(792) })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    // The file `log()` really wrote, and the path a caller polling for its
    // own line (or granting a sandbox exactly one file) resolves.
    const written = join(dir, 'outbox', 'atta-labs-vinaya', '792.ndjson')
    expect(readFileSync(written, 'utf8').trim().length).toBeGreaterThan(0)
    const polled = await resolveLogAppendPath({ owner: 'atta-labs', repo: 'vinaya' }, null, {
      env: () => ({}),
      outboxRoot: () => join(dir, 'outbox'),
      resolveLogDestination: () => ({ kind: 'folder', folder: join(dir, 'outbox') }),
      resolveBranchIssue: () => Promise.resolve(792)
    })
    expect(polled).toBe(written)
  })

  it('leaves a caller-named issue alone, and never reads a branch for one', async () => {
    let calls = 0
    const polled = await resolveLogAppendPath({ owner: 'atta-labs', repo: 'vinaya' }, 404, {
      env: () => ({}),
      outboxRoot: () => join(tmpdir(), 'vinaya-test-outbox'),
      resolveLogDestination: () => ({ kind: 'folder', folder: join(tmpdir(), 'vinaya-test-outbox') }),
      resolveBranchIssue: () => {
        calls += 1
        return Promise.resolve(792)
      }
    })
    expect(polled.endsWith('404.ndjson')).toBe(true)
    expect(calls).toBe(0)
  })
})

describe('O3 — a folder fallback keeps its reason (driver.log + doctor state file)', () => {
  const REPO = { owner: 'acme', repo: 'widget' }

  it('folderFallbackStatePath keys by repo under the given root, `unresolved` for a null repo', () => {
    expect(folderFallbackStatePath(REPO, '/state')).toBe(join('/state', 'fallback', 'acme-widget.json'))
    expect(folderFallbackStatePath(null, '/state')).toBe(join('/state', 'fallback', 'unresolved.json'))
  })

  it('recordFolderFallback writes the reason to driver.log AND a readable state file', () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'vinaya-fallback-rt-'))
    const stateRoot = mkdtempSync(join(tmpdir(), 'vinaya-fallback-state-'))
    recordFolderFallback(
      REPO,
      648,
      { kind: 'anchor-unreadable', intendedUrl: 'https://logs.example.com/x' },
      new Date('2026-01-02T03:04:05.000Z'),
      runtimeDir,
      stateRoot
    )

    const driverLog = readFileSync(join(runtimeDir, 'tasks-execution', '648', 'output', 'driver.log'), 'utf8')
    expect(driverLog).toContain('[log] ')
    expect(driverLog).toContain('https://logs.example.com/x')
    expect(driverLog).toContain('could not be read')

    const record = readFolderFallbackState(REPO, stateRoot)
    expect(record?.kind).toBe('anchor-unreadable')
    expect(record?.at).toBe('2026-01-02T03:04:05.000Z')
    expect(record?.intendedUrl).toBe('https://logs.example.com/x')
    expect(record?.reason).toContain('could not be read')
  })

  it('records the state file even when no task is named (no driver.log to write to)', () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'vinaya-fallback-rt-'))
    const stateRoot = mkdtempSync(join(tmpdir(), 'vinaya-fallback-state-'))
    recordFolderFallback(
      REPO,
      null,
      { kind: 'anchor-mismatch', intendedUrl: 'https://logs.example.com/y' },
      new Date('2026-02-02T00:00:00.000Z'),
      runtimeDir,
      stateRoot
    )
    expect(existsSync(join(runtimeDir, 'tasks-execution'))).toBe(false)
    expect(readFolderFallbackState(REPO, stateRoot)?.kind).toBe('anchor-mismatch')
  })

  it('readFolderFallbackState is null for a missing or corrupt file', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'vinaya-fallback-state-'))
    expect(readFolderFallbackState(REPO, stateRoot)).toBeNull()
    const path = folderFallbackStatePath(REPO, stateRoot)
    mkdirSync(join(stateRoot, 'fallback'), { recursive: true })
    writeFileSync(path, 'not json{')
    expect(readFolderFallbackState(REPO, stateRoot)).toBeNull()
  })

  it('the sink records the fallback once per process when a server was configured but refused', async () => {
    const home = mkdtempSync(join(tmpdir(), 'vinaya-fallback-home-'))
    const rtDir = mkdtempSync(join(tmpdir(), 'vinaya-fallback-sinkrt-'))
    const folder = join(rtDir, 'logs') // dirname(folder) is the runtime dir
    const sink = createLogSink({
      outboxRoot: () => join(folder),
      home: () => home,
      hostname: () => 'test-host',
      cwd: () => rtDir,
      now: () => new Date('2026-03-03T03:03:03.000Z'),
      // The unattended fallback shape: a server was configured, the trust
      // anchor could not confirm it, events go to the default folder.
      resolveLogDestination: () => ({
        kind: 'folder',
        folder,
        fallbackReason: { kind: 'anchor-unreadable', intendedUrl: 'https://logs.example.com/z' }
      }),
      resolveRepo: async () => REPO,
      env: () => ({ VINAYA_TASK: '777' }),
      resolveBranchIssue: async () => null,
      stderr: () => {}
    })
    sink.log(DISPATCHED)
    sink.log(DISPATCHED)
    await flush()
    await sink.drain()

    // driver.log under the task's own runtime dir, named by the event's issue.
    const driverLog = readFileSync(join(rtDir, 'tasks-execution', '777', 'output', 'driver.log'), 'utf8')
    const lines = driverLog.split('\n').filter((l) => l.includes('[log] '))
    expect(lines.length).toBe(1) // once per process, not per event
    expect(driverLog).toContain('https://logs.example.com/z')

    // state file under the injected home's `.vinaya`, so doctor can report it.
    const record = readFolderFallbackState(REPO, join(home, '.vinaya'))
    expect(record?.kind).toBe('anchor-unreadable')
    expect(record?.intendedUrl).toBe('https://logs.example.com/z')
  })

  it('the sink does NOT record a fallback for an ordinary default folder (no server configured)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'vinaya-nofallback-home-'))
    const rtDir = mkdtempSync(join(tmpdir(), 'vinaya-nofallback-rt-'))
    const folder = join(rtDir, 'logs')
    const sink = createLogSink({
      outboxRoot: () => folder,
      home: () => home,
      hostname: () => 'test-host',
      cwd: () => rtDir,
      resolveLogDestination: () => ({ kind: 'folder', folder }), // no fallbackReason
      resolveRepo: async () => REPO,
      env: () => ({ VINAYA_TASK: '777' }),
      resolveBranchIssue: async () => null,
      stderr: () => {}
    })
    sink.log(DISPATCHED)
    await flush()
    await sink.drain()
    expect(readFolderFallbackState(REPO, join(home, '.vinaya'))).toBeNull()
    expect(existsSync(join(rtDir, 'tasks-execution'))).toBe(false)
  })
})

describe('log-sink — the commit a gate event was checked at', () => {
  const GATE = {
    kind: 'gate' as const,
    event: 'checked' as const,
    check: 'fixture',
    check_version: '1',
    policy_version: null,
    input_fingerprint: 'f',
    outcome: 'pass' as const,
    payload: {}
  }
  it('uses the same commit for work revision and subject sha on async and sync gate writes', async () => {
    const sha = 'a'.repeat(40)
    const { dir, deps } = testDeps({ resolveHeadSha: () => Promise.resolve(sha) })
    const sink = createLogSink(deps)
    sink.log(GATE)
    await sink.drain()
    sink.logSync(GATE)
    sink.logSync(DISPATCHED)
    const lines = readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    for (const line of lines) {
      expect(LogEventSchema.safeParse(line).success).toBe(true)
      expect(line.meta.work.revision).toBe(line.kind === 'gate' ? sha : null)
      if (line.kind === 'gate') expect(line.meta.work.revision).toBe(line.subject.sha)
    }
  })

  const subjectsOf = (dir: string): Array<Record<string, unknown>> => {
    const folder = join(dir, 'outbox', 'atta-labs-vinaya')
    return readdirSync(folder)
      .flatMap((name) => readFileSync(join(folder, name), 'utf8').trim().split('\n'))
      .map((l) => JSON.parse(l).subject)
  }

  it("records the checkout's HEAD as subject.sha", async () => {
    const { dir, deps } = testDeps()
    const git = (...args: string[]): string => {
      const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
      return r.stdout.trim()
    }
    git('init', '--initial-branch=main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(join(dir, 'a.txt'), 'a')
    git('add', 'a.txt')
    git('commit', '-m', 'init')
    const head = git('rev-parse', 'HEAD')
    expect(head).toMatch(/^[0-9a-f]{40}$/)
    const sink = createLogSink(deps)
    sink.log(GATE)
    sink.log(GATE)
    await sink.drain()
    const [first, second] = subjectsOf(dir)
    expect(first?.sha).toBe(head)
    expect(second?.sha).toBe(head)
  })

  it("records the checkout's HEAD on a run's gate summary too", async () => {
    const { dir, deps } = testDeps()
    const git = (...args: string[]): string => {
      const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
      return r.stdout.trim()
    }
    git('init', '--initial-branch=main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(join(dir, 'a.txt'), 'a')
    git('add', 'a.txt')
    git('commit', '-m', 'init')
    const sink = createLogSink(deps)
    sink.log({
      kind: 'gate',
      event: 'summary',
      ran: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      failed_checks: [],
      payload: {}
    })
    await sink.drain()
    const [subject] = subjectsOf(dir)
    expect(subject?.sha).toBe(git('rev-parse', 'HEAD'))
  })

  it('omits subject.sha outside any git repository', async () => {
    const { dir, deps } = testDeps()
    const sink = createLogSink(deps)
    sink.log(GATE)
    await sink.drain()
    const [subject] = subjectsOf(dir)
    expect(subject).toBeDefined()
    expect('sha' in (subject ?? {})).toBe(false)
  })

  it('resolves the commit once for many gate events', async () => {
    let reads = 0
    const { dir, deps } = testDeps({
      resolveHeadSha: () => {
        reads++
        return Promise.resolve('b'.repeat(40))
      }
    })
    const sink = createLogSink(deps)
    for (let i = 0; i < 5; i++) sink.log(GATE)
    await sink.drain()
    expect(subjectsOf(dir)).toHaveLength(5)
    expect(reads).toBe(1)
  })

  it('never puts the commit on an event that is not a gate', async () => {
    const { dir, deps } = testDeps({ resolveHeadSha: () => Promise.resolve('a'.repeat(40)) })
    const sink = createLogSink(deps)
    sink.log(DISPATCHED)
    sink.log(GATE)
    await sink.drain()
    const [dispatch, gate] = subjectsOf(dir)
    expect('sha' in (dispatch ?? {})).toBe(false)
    expect(gate?.sha).toBe('a'.repeat(40))
  })
})

describe('logSync — recording an event as the process ends (O1, O2, O3, O5)', () => {
  const lineFile = (dir: string, issue = '404'): string => join(dir, 'outbox', 'atta-labs-vinaya', `${issue}.ndjson`)
  const readLines = (path: string): Array<Record<string, any>> =>
    readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))

  it('O1: the line is on disk when logSync returns, with the header the warmed-up sink resolved', async () => {
    const { dir, deps } = testDeps()
    const sink = createLogSink(deps)
    sink.warmup()
    await flush()
    const returned = sink.logSync(DISPATCHED)
    // Read with no await in between: the append happened inside the call.
    const [line] = readLines(lineFile(dir))
    expect(returned).toBeUndefined()
    expect(line?.meta.schema).toBe(4)
    expect(line?.meta.repo).toBe('atta-labs/vinaya')
    expect(line?.meta.run_id).toBe(sink.runId)
    expect(typeof line?.meta.event_id).toBe('string')
    expect(line?.subject.issue).toBe(404)
    expect(line?.subject.role).toBe('developer')
    expect(line?.effect_id).toBe('e1')
  })

  it('O2: before the sink resolves anything, it looks nothing up and guesses nothing', () => {
    const calls: string[] = []
    const { dir, deps } = testDeps({
      env: () => ({ VINAYA_ROLE: 'developer' }),
      resolveRepo: () => {
        calls.push('repo')
        return Promise.resolve({ owner: 'atta-labs', repo: 'vinaya' })
      },
      resolveLogDestination: () => {
        calls.push('destination')
        return { kind: 'folder', folder: join(dir, 'outbox') }
      },
      resolveBranchIssue: () => {
        calls.push('branch')
        return Promise.resolve(7)
      },
      resolveHeadSha: () => {
        calls.push('sha')
        return Promise.resolve('a'.repeat(40))
      },
      unresolvedLogDestination: () => ({ kind: 'folder', folder: join(dir, 'unresolved-folder') })
    })
    const sink = createLogSink(deps)
    sink.logSync(DISPATCHED)
    sink.logSync({ ...GATE_EVENT })
    expect(calls).toEqual([])
    const lines = readLines(join(dir, 'unresolved-folder', 'unresolved', 'none.ndjson'))
    expect(lines).toHaveLength(2)
    expect(lines[0]?.meta.repo).toBeNull()
    expect(lines[0]?.meta.doctrine).toBe('unknown')
    expect(lines[0]?.subject.issue).toBeNull()
    expect(lines[1]?.subject.sha).toBeUndefined()
  })

  it('O2: reuses the Issue and the commit an earlier lookup already answered, without asking again', async () => {
    let branchReads = 0
    let shaReads = 0
    const { dir, deps } = testDeps({
      env: () => ({ VINAYA_ROLE: 'developer' }),
      resolveBranchIssue: () => {
        branchReads++
        return Promise.resolve(77)
      },
      resolveHeadSha: () => {
        shaReads++
        return Promise.resolve('b'.repeat(40))
      }
    })
    const sink = createLogSink(deps)
    sink.log({ ...GATE_EVENT })
    await flush()
    sink.logSync({ ...GATE_EVENT })
    const lines = readLines(lineFile(dir, '77'))
    expect(lines).toHaveLength(2)
    expect(lines[1]?.subject.issue).toBe(77)
    expect(lines[1]?.subject.sha).toBe('b'.repeat(40))
    expect(lines[1]?.meta.seq).toBe(1)
    expect([branchReads, shaReads]).toEqual([1, 1])
  })

  it('O3: its line is validated and redacted exactly as a log() line is', async () => {
    const { dir, deps } = testDeps()
    const sink = createLogSink(deps)
    // A string under the home directory is one `redact` rewrites.
    const event = { ...DISPATCHED, model: join(dir, 'secret', 'model.txt') }
    sink.log(event)
    await flush()
    sink.logSync(event)
    const [viaLog, viaSync] = readLines(lineFile(dir))
    expect(viaSync?.model).toEqual(viaLog?.model)
    expect(viaSync?.model).not.toContain(dir)
    const { meta: _m1, ...restLog } = viaLog ?? {}
    const { meta: _m2, ...restSync } = viaSync ?? {}
    expect(restSync).toEqual(restLog)
  })

  it('O3: an invalid payload is refused with the usual warning, and nothing is written', async () => {
    const messages: string[] = []
    const { dir, deps } = testDeps({ stderr: (m) => messages.push(m) })
    const sink = createLogSink(deps)
    sink.warmup()
    await flush()
    expect(() => sink.logSync({ kind: 'dispatch', event: 'dispatched' } as any)).not.toThrow()
    expect(existsSync(lineFile(dir))).toBe(false)
    expect(messages.join('')).toContain('refused an invalid payload')
  })

  it('O3: a write that cannot happen never throws — one warning, and the caller carries on', async () => {
    const messages: string[] = []
    const { dir, deps } = testDeps({ stderr: (m) => messages.push(m) })
    // The destination folder is a regular file, so no directory can be made under it.
    writeFileSync(join(dir, 'blocked'), 'x')
    const sink = createLogSink({
      ...deps,
      resolveLogDestination: () => ({ kind: 'folder', folder: join(dir, 'blocked') })
    })
    sink.warmup()
    await flush()
    expect(() => sink.logSync(DISPATCHED)).not.toThrow()
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('log outbox write failed')
  })

  it('O3: a destination reader that throws is swallowed after the warning', () => {
    const messages: string[] = []
    const { deps } = testDeps({
      stderr: (m) => messages.push(m),
      unresolvedLogDestination: () => {
        throw new Error('boom')
      }
    })
    const sink = createLogSink(deps)
    expect(() => sink.logSync(DISPATCHED)).not.toThrow()
    expect(messages[0]).toContain('logSync() failed — boom')
  })

  it('O5: in a CI host with no server destination resolved, it records nothing and says why once', () => {
    const messages: string[] = []
    const { dir, deps } = testDeps({
      env: () => ({ VINAYA_TASK: '404', GITHUB_ACTIONS: 'true' }),
      stderr: (m) => messages.push(m),
      unresolvedLogDestination
    })
    const sink = createLogSink(deps)
    sink.logSync(DISPATCHED)
    sink.logSync(DISPATCHED)
    expect(readdirSync(dir)).toEqual([])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('not recording')
    expect(messages[0]).toContain('never records to a folder')
  })

  it('O5: in a CI host whose resolved destination is `none`, it records nothing, as log() does', async () => {
    const { dir, deps } = testDeps({
      env: () => ({ VINAYA_TASK: '404', GITHUB_ACTIONS: 'true' }),
      resolveLogDestination: () => ({ kind: 'none', reason: 'no server destination is configured for CI delivery' })
    })
    const sink = createLogSink(deps)
    sink.warmup()
    await flush()
    sink.logSync(DISPATCHED)
    expect(existsSync(join(dir, 'outbox'))).toBe(false)
  })

  it('O2: the real default sink spawns no process at all, and the line lands before process.exit', () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-logsync-nospawn-')))
    const logSinkModule = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
    const logWriterModule = join(import.meta.dir, '..', '..', 'tests', 'default-sink-writes.ts')
    const logSinkFactoryModule = join(import.meta.dir, 'log-sink-factory.ts')
    // The working tree declares a server: with the repository unknown, the
    // line must still go to a folder, never to a queue no drain reads.
    writeFileSync(
      join(cwd, 'vinaya.config.json'),
      JSON.stringify({
        logs: { url: 'https://logs.example.com/ingest' }
      })
    )
    const probe = join(cwd, 'probe.mjs')
    writeFileSync(
      probe,
      `const cp = require('node:child_process')
const calls = []
for (const name of ['execFileSync', 'spawnSync', 'execSync', 'execFile', 'spawn', 'exec', 'fork']) {
  cp[name] = (...args) => {
    calls.push(name + ' ' + String(args[0]))
    throw new Error('process spawned by logSync: ' + name)
  }
}
for (const name of ['spawn', 'spawnSync']) {
  Bun[name] = (...args) => {
    calls.push('Bun.' + name)
    throw new Error('process spawned by logSync: Bun.' + name)
  }
}
await (await import(${JSON.stringify(join(import.meta.dir, '..', '..', '..', '..', '..', 'harness', 'processes', 'vinaya-strict', 'integration', 'config', 'compose.ts'))})).installVinayaConfigProvider()
const { installVinayaLogSinkFactory } = await import(${JSON.stringify(logSinkFactoryModule)})
installVinayaLogSinkFactory()
const { logSync } = await import(${JSON.stringify(logWriterModule)})
logSync({ kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer', model: 'sonnet', effect_id: 'cold-exit', prompt_hash: 'sha256:abc' })
process.stdout.write(JSON.stringify({ calls }))
process.exit(0)`
    )
    const r = spawnSyncBudgeted(
      'bun',
      [probe],
      { cwd, encoding: 'utf8', env: { ...stripVinayaEnv(), HOME: cwd, VINAYA_TASK: '404' } },
      20_000,
      'logSync no-spawn probe'
    )
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).calls).toEqual([])
    const landed = (dir: string): string[] =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ndjson'))
        .map((f) => readFileSync(join(dir, f), 'utf8'))
    expect(existsSync(join(cwd, '.vinaya', 'outbox'))).toBe(false)
    const [line] = landed(join(cwd, '.vinaya'))
    expect(line).toContain('"effect_id":"cold-exit"')
    const parsed = JSON.parse(line!.trim())
    expect(parsed.meta.repo).toBeNull()
    expect(parsed.meta.doctrine).toBe('unknown')
    expect(parsed.subject.issue).toBe(404)
  }, 30_000)

  it('the unresolved destination never picks a server, and is never a folder in CI', () => {
    expect(unresolvedLogDestination({ GITHUB_ACTIONS: 'true' }).kind).toBe('none')
    // This checkout's own config declares a `logs.url` server: with the
    // repository unknown, the queue a drain reads cannot be named, so the
    // line goes to the default folder instead.
    const local = unresolvedLogDestination({})
    expect(local.kind).toBe('folder')
    if (local.kind === 'folder') expect(local.folder.endsWith('logs')).toBe(true)
  })
})

const GATE_EVENT = {
  kind: 'gate' as const,
  event: 'checked' as const,
  check: 'fixture',
  check_version: '1',
  policy_version: null,
  input_fingerprint: 'f',
  outcome: 'pass' as const,
  payload: {}
}

describe('logSync — the next drain delivers it once (O4)', () => {
  const LOG_SINK_MODULE = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
  const DRAIN_MODULE = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'client', 'log-webhook-drain.ts')
  const CONFIG_MODULE = join(
    import.meta.dir,
    '..',
    '..',
    '..',
    '..',
    '..',
    'harness',
    'processes',
    'vinaya-strict',
    'integration',
    'config',
    'compose.ts'
  )

  function startServer(): { url: string; lines: Array<Record<string, any>>; stop: () => void } {
    const lines: Array<Record<string, any>> = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        for (const l of (await req.text()).split('\n').filter(Boolean)) lines.push(JSON.parse(l))
        return new Response('ok')
      }
    })
    return { url: `http://127.0.0.1:${server.port}/ingest`, lines, stop: () => server.stop() }
  }

  async function runScript(cwd: string, home: string, name: string, body: string): Promise<string> {
    const script = join(cwd, `${name}.ts`)
    writeFileSync(script, body)
    const r = await spawnBudgetedAsync(
      ['bun', script],
      { cwd, env: { ...stripVinayaEnv(), HOME: home } },
      undefined,
      name
    )
    expect(r.status).toBe(0)
    return r.stdout
  }

  const sinkScript = (
    url: string,
    call: string
  ): string => `await (await import(${JSON.stringify(CONFIG_MODULE)})).installVinayaConfigProvider()\nimport { createLogSink } from ${JSON.stringify(LOG_SINK_MODULE)}
const sink = createLogSink({
  env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
  resolveBranchIssue: async () => null,
  resolveLogDestination: () => ({ kind: 'server', url: ${JSON.stringify(url)} })
})
${call}`

  it('a line written just before exit waits in the queue, is posted by the next drain with its own event id, and never again', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-logsync-drain-')))
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-logsync-home-')))
    spawnSync('git', ['init', '--quiet'], { cwd })
    spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:test-owner/test-repo.git'], { cwd })
    const queue = join(home, '.vinaya', 'outbox', 'test-owner-test-repo', '404.ndjson')
    const server = startServer()
    try {
      // Warmed up, then the queue is read straight after the call, with
      // nothing awaited in between: the line is already there. The process
      // then stays alive long enough that a drain, had logSync started one,
      // would have posted — none may.
      const stdout = await runScript(
        cwd,
        home,
        'exit-now',
        sinkScript(
          server.url,
          `import { readFileSync } from 'node:fs'
sink.warmup()
await new Promise((r) => setTimeout(r, 1500))
sink.logSync({ kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer', model: 'sonnet', effect_id: 'at-exit', prompt_hash: 'sha256:abc' })
process.stdout.write(readFileSync(${JSON.stringify(queue)}, 'utf8'))
await new Promise((r) => setTimeout(r, 1500))
process.exit(0)`
        )
      )
      expect(stdout).toContain('"effect_id":"at-exit"')
      expect(server.lines).toHaveLength(0)
      const queued = readFileSync(queue, 'utf8').trim().split('\n')
      expect(queued).toHaveLength(1)
      const eventId = JSON.parse(queued[0]!).meta.event_id as string

      // The next process's own event drains the queue: the exit line first,
      // with the id it was written with, then the new one.
      await runScript(
        cwd,
        home,
        'next-event',
        sinkScript(
          server.url,
          `sink.log({ kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer', model: 'sonnet', effect_id: 'later', prompt_hash: 'sha256:abc' })
await sink.drain()`
        )
      )
      expect(server.lines.map((l) => l.effect_id)).toEqual(['at-exit', 'later'])
      expect(server.lines[0]?.meta.event_id).toBe(eventId)

      // A further drain finds nothing left to post.
      await runScript(
        cwd,
        home,
        'drain-again',
        `await (await import(${JSON.stringify(join(import.meta.dir, '..', '..', '..', '..', '..', 'harness', 'processes', 'vinaya-strict', 'integration', 'config', 'compose.ts'))})).installVinayaConfigProvider()\nimport { drainOutboxToWebhook } from ${JSON.stringify(DRAIN_MODULE)}
await drainOutboxToWebhook(404, ${JSON.stringify(server.url)})`
      )
      expect(server.lines).toHaveLength(2)
    } finally {
      server.stop()
    }
  }, 60_000)
})

describe('log-sink — a missed trust-anchor read is retried and the run switches to the server (O1, O2, O3, O4)', () => {
  const LOG_SINK_MODULE = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')

  // Run in a child with its own HOME: the switch's server drain reads the
  // machine's retry queue, which must never be this test process's real one.
  it('events before the switch land once in the folder, events after it reach the server, no log() waits on the retry, and the fallback is announced once', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-anchor-retry-')))
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-anchor-retry-home-')))
    spawnSync('git', ['init', '--quiet'], { cwd })
    spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:test-owner/test-repo.git'], { cwd })
    const folder = join(cwd, 'runtime', 'logs')
    const posted: Array<Record<string, any>> = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        for (const l of (await req.text()).split('\n').filter(Boolean)) posted.push(JSON.parse(l))
        return new Response('ok')
      }
    })
    const url = `http://127.0.0.1:${server.port}/ingest`
    const script = join(cwd, 'anchor-retry.ts')
    writeFileSync(
      script,
      `await (await import(${JSON.stringify(join(import.meta.dir, '..', '..', '..', '..', '..', 'harness', 'processes', 'vinaya-strict', 'integration', 'config', 'compose.ts'))})).installVinayaConfigProvider()\nimport { createLogSink, LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS } from ${JSON.stringify(LOG_SINK_MODULE)}
let clock = Date.parse('2026-10-25T00:00:00.000Z')
let resolutions = 0
const stderr = []
// The first resolution is the missed read; the retry answers the matching
// config after 300ms, so a log() that waited on it would show.
const sink = createLogSink({
  env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
  now: () => new Date(clock),
  resolveRepo: async () => ({ owner: 'test-owner', repo: 'test-repo' }),
  resolveBranchIssue: async () => null,
  stderr: (m) => stderr.push(m),
  resolveLogDestination: () => {
    resolutions++
    if (resolutions === 1) {
      return {
        kind: 'folder',
        folder: ${JSON.stringify(folder)},
        fallbackReason: { kind: 'anchor-unreadable', intendedUrl: ${JSON.stringify(url)} }
      }
    }
    return new Promise((r) => setTimeout(() => r({ kind: 'server', url: ${JSON.stringify(url)} }), 300))
  }
})
const event = (id) => ({
  kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer',
  model: 'sonnet', effect_id: id, prompt_hash: 'sha256:abc'
})
sink.log(event('before-1'))
await sink.drain()
sink.log(event('before-2'))
await sink.drain()
clock += LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS
const started = Date.now()
sink.log(event('during-1'))
sink.log(event('during-2'))
await sink.drain()
const waitedMs = Date.now() - started
await new Promise((r) => setTimeout(r, 500))
sink.log(event('after-1'))
sink.log(event('after-2'))
await sink.drain()
console.log(JSON.stringify({ resolutions, stderr, waitedMs }))
`
    )
    try {
      const r = await spawnBudgetedAsync(
        ['bun', script],
        { cwd, env: { ...stripVinayaEnv(), HOME: home } },
        undefined,
        'anchor-retry'
      )
      expect(r.status).toBe(0)
      const out = JSON.parse(r.stdout.trim().split('\n').at(-1) as string) as {
        resolutions: number
        stderr: string[]
        waitedMs: number
      }
      // One first resolution and one retry — the second in-flight-window
      // event started no second retry.
      expect(out.resolutions).toBe(2)
      // The events logged while the retry was in flight landed without
      // waiting for its 300ms answer.
      expect(out.waitedMs).toBeLessThan(250)

      const folderIds = readFileSync(join(folder, 'test-owner-test-repo', '404.ndjson'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l).effect_id)
      expect(folderIds).toEqual(['before-1', 'before-2', 'during-1', 'during-2'])
      expect(posted.map((l) => l.effect_id)).toEqual(['after-1', 'after-2'])
      const queue = join(home, '.vinaya', 'outbox', 'test-owner-test-repo', '404.ndjson')
      expect(existsSync(queue) ? readFileSync(queue, 'utf8').trim() : '').toBe('')

      // The fallback was announced once and recorded once, never again for
      // the retry or the switch.
      expect(out.stderr).toHaveLength(1)
      expect(out.stderr[0]).toContain('not delivering to the configured log server')
      const driverLog = readFileSync(join(cwd, 'runtime', 'tasks-execution', '404', 'output', 'driver.log'), 'utf8')
      expect(driverLog.split('\n').filter((l) => l.includes('[log] '))).toHaveLength(1)
    } finally {
      server.stop()
    }
  }, 60_000)

  it('a retry that misses again keeps the folder, and the retries stop at their bound', async () => {
    const { dir, deps } = testDeps()
    let clock = Date.parse('2026-10-25T00:00:00.000Z')
    let resolutions = 0
    const stderr: string[] = []
    const sink = createLogSink({
      ...deps,
      now: () => new Date(clock),
      stderr: (m) => stderr.push(m),
      resolveLogDestination: () => {
        resolutions++
        return {
          kind: 'folder',
          folder: join(dir, 'outbox'),
          fallbackReason: { kind: 'anchor-unreadable', intendedUrl: 'https://logs.example.com/ingest' }
        }
      }
    })
    for (let i = 0; i < LOG_DESTINATION_ANCHOR_MAX_RETRIES + 3; i++) {
      // Two events per interval: only the first may start a retry.
      sink.log({ ...DISPATCHED, effect_id: `e${i}a` })
      sink.log({ ...DISPATCHED, effect_id: `e${i}b` })
      await sink.drain()
      await flush()
      clock += LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS
    }
    expect(resolutions).toBe(1 + LOG_DESTINATION_ANCHOR_MAX_RETRIES)
    const lines = readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8')
      .split('\n')
      .filter(Boolean)
    expect(lines).toHaveLength(2 * (LOG_DESTINATION_ANCHOR_MAX_RETRIES + 3))
    expect(stderr).toHaveLength(1)
  })

  it('a retry that reads a different url ends the retries and keeps the folder', async () => {
    const { dir, deps } = testDeps()
    let clock = Date.parse('2026-10-25T00:00:00.000Z')
    let resolutions = 0
    const sink = createLogSink({
      ...deps,
      now: () => new Date(clock),
      resolveLogDestination: () => {
        resolutions++
        return {
          kind: 'folder',
          folder: join(dir, 'outbox'),
          fallbackReason: {
            kind: resolutions === 1 ? 'anchor-unreadable' : 'anchor-mismatch',
            intendedUrl: 'https://logs.example.com/ingest'
          }
        }
      }
    })
    for (let i = 0; i < 4; i++) {
      sink.log({ ...DISPATCHED, effect_id: `e${i}` })
      await sink.drain()
      await flush()
      clock += LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS
    }
    expect(resolutions).toBe(2)
    const lines = readFileSync(join(dir, 'outbox', 'atta-labs-vinaya', '404.ndjson'), 'utf8')
      .split('\n')
      .filter(Boolean)
    expect(lines).toHaveLength(4)
  })

  it('a destination that was never a missed read is never re-resolved', async () => {
    const { deps } = testDeps()
    let clock = Date.parse('2026-10-25T00:00:00.000Z')
    let resolutions = 0
    const base = deps.resolveLogDestination as NonNullable<LogSinkDeps['resolveLogDestination']>
    const sink = createLogSink({
      ...deps,
      now: () => new Date(clock),
      resolveLogDestination: (repo, env, folderOnly) => {
        resolutions++
        return base(repo, env, folderOnly)
      }
    })
    for (let i = 0; i < 3; i++) {
      sink.log({ ...DISPATCHED, effect_id: `e${i}` })
      await sink.drain()
      clock += LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS
    }
    expect(resolutions).toBe(1)
  })
})

describe('log-sink — the branch-to-Issue reader is a required dependency', () => {
  it('refuses to build a sink without one, naming it, rather than recording no Issue', () => {
    const { deps } = testDeps()
    const { resolveBranchIssue: _omitted, ...withoutReader } = deps
    expect(() => createLogSink(withoutReader as LogSinkOverrides)).toThrow(/resolveBranchIssue/)
  })

  it('refuses the append-path mirror without one, naming it', async () => {
    const withoutReader = {
      resolveLogDestination: () => ({ kind: 'folder' as const, folder: '/srv/logs' })
    } as unknown as Parameters<typeof resolveLogAppendPath>[2]
    await expect(resolveLogAppendPath({ owner: 'atta-labs', repo: 'vinaya' }, null, withoutReader)).rejects.toThrow(
      /resolveBranchIssue/
    )
  })
})

describe('log-sink — the default sink is built lazily from an installed factory', () => {
  const fakeSink = (runId: string): LogSink => ({
    log: () => {},
    logSync: () => {},
    runId,
    warmup: () => {},
    drain: async () => {},
    resetContext: () => {}
  })

  it('refuses the default sink with an error naming the missing factory, and builds nothing', () => {
    // The test preload registers the process's factory deferred; a process that installs none has nothing registered.
    registerDeferredLogSinkFactory(() => undefined as unknown as LogSinkFactory)
    try {
      const slot = createDefaultLogSinkSlot('run-a')
      expect(() => slot.sink()).toThrow(/installDefaultLogSinkFactory/)
      expect(slot.built()).toBeUndefined()
    } finally {
      registerDeferredLogSinkFactory(vinayaProcessIntegration.log.loadSinkFactory)
    }
  })

  it('builds the default sink once, on first use, with the run identity fixed when the slot was made', () => {
    const slot = createDefaultLogSinkSlot('run-a')
    const asked: Array<Partial<LogSinkDeps> | undefined> = []
    slot.install((overrides) => {
      asked.push(overrides)
      return fakeSink(overrides?.runId ?? 'unset')
    })
    expect(asked).toHaveLength(0)
    const first = slot.sink()
    expect(slot.sink()).toBe(first)
    expect(asked).toEqual([{ runId: 'run-a' }])
    expect(first.runId).toBe('run-a')
    expect(slot.runId).toBe('run-a')
  })

  it('a later install replaces the factory but never a sink already built', () => {
    const slot = createDefaultLogSinkSlot('run-a')
    slot.install(() => fakeSink('first'))
    const built = slot.sink()
    slot.install(() => fakeSink('second'))
    expect(slot.sink()).toBe(built)
    expect(slot.built()).toBe(built)
  })

  it('a process that installs no factory has its first log() call refused, naming the factory', () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-no-factory-')))
    const logSinkModule = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
    const probe = join(scratch, 'probe.ts')
    writeFileSync(
      probe,
      `import { resetDefaultLogSinkContext } from ${JSON.stringify(logSinkModule)}\nimport { drainLogSink, log } from ${JSON.stringify(join(import.meta.dir, '..', '..', 'tests', 'default-sink-writes.ts'))}\n` +
        '// Nothing is built yet, so draining and resetting have nothing to act on and refuse nothing.\n' +
        'await drainLogSink()\n' +
        'resetDefaultLogSinkContext()\n' +
        `log(${JSON.stringify(DISPATCHED)})\n`
    )
    const run = spawnSyncBudgeted(
      'bun',
      [probe],
      { cwd: scratch, encoding: 'utf8', env: { ...stripVinayaEnv(), HOME: scratch } },
      20_000,
      'no-factory probe'
    )
    expect(run.status).not.toBe(0)
    expect(run.stderr).toContain('installDefaultLogSinkFactory')
  }, 30_000)
})

describe('log-sink — a drain counts the records the sink lost (O1, O2, O3, O4, O5)', () => {
  const LOG_SINK_MODULE = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
  const CONFIG_MODULE = join(import.meta.dir, '..', 'config', 'compose.ts')
  const countLines = (messages: string[]): string[] => messages.filter((m) => m.includes('the log lost'))

  /** A sink whose folder sits under a regular file, so every write fails. */
  function blockedSink(messages: string[]): { sink: LogSink; dir: string } {
    const { dir, deps } = testDeps({ stderr: (m) => messages.push(m) })
    writeFileSync(join(dir, 'blocked'), 'x')
    const sink = createLogSink({
      ...deps,
      resolveLogDestination: () => ({ kind: 'folder', folder: join(dir, 'blocked') })
    })
    return { sink, dir }
  }

  it('a sink whose every write fails writes its one warning, then at drain one line with the count and the first reason', async () => {
    const messages: string[] = []
    const { sink } = blockedSink(messages)
    for (let i = 0; i < 10; i++) expect(() => sink.log({ ...DISPATCHED, effect_id: `e${i}` })).not.toThrow()
    await sink.drain()
    expect(messages).toHaveLength(2)
    expect(messages[0]).toContain('log outbox write failed')
    expect(messages[1]).toContain('the log lost 10 record(s)')
    expect(messages[1]).toContain('first failure: log outbox write failed')
    // The line holds a count and a reason, never record content.
    expect(messages[1]).not.toContain('e0')
    expect(messages[1]).not.toContain('dispatched')
  })

  it('a later drain writes nothing when nothing more was lost, and only the new loss when more was', async () => {
    const messages: string[] = []
    const { sink } = blockedSink(messages)
    sink.log(DISPATCHED)
    sink.log(DISPATCHED)
    await sink.drain()
    await sink.drain()
    expect(countLines(messages)).toHaveLength(1)
    expect(countLines(messages)[0]).toContain('lost 2 record(s)')
    sink.logSync(DISPATCHED)
    await sink.drain()
    expect(countLines(messages)).toHaveLength(2)
    expect(countLines(messages)[1]).toContain('lost 1 record(s)')
    // Still one warning: the count is said at drain, never per record.
    expect(messages).toHaveLength(3)
  })

  it('an invalid payload is counted, with its refusal as the reason', async () => {
    const messages: string[] = []
    const { sink, dir } = (() => {
      const t = testDeps({ stderr: (m) => messages.push(m) })
      return { sink: createLogSink(t.deps), dir: t.dir }
    })()
    sink.log({ ...DISPATCHED, extraKey: 'not allowed' } as never)
    await sink.drain()
    expect(existsSync(join(dir, 'outbox'))).toBe(false)
    expect(countLines(messages)).toHaveLength(1)
    expect(countLines(messages)[0]).toContain('lost 1 record(s)')
    expect(countLines(messages)[0]).toContain('first failure: log() refused an invalid payload')
  })

  it('a failure thrown inside the call is counted', async () => {
    const messages: string[] = []
    const { deps } = testDeps({
      stderr: (m) => messages.push(m),
      unresolvedLogDestination: () => {
        throw new Error('boom')
      }
    })
    const sink = createLogSink(deps)
    expect(() => sink.logSync(DISPATCHED)).not.toThrow()
    await sink.drain()
    expect(countLines(messages)).toHaveLength(1)
    expect(countLines(messages)[0]).toContain(
      'lost 1 record(s) it could not write — first failure: logSync() failed — boom'
    )
  })

  it('a sink that lost nothing writes no count line', async () => {
    const messages: string[] = []
    const { deps } = testDeps({ stderr: (m) => messages.push(m) })
    const sink = createLogSink(deps)
    sink.log(DISPATCHED)
    await sink.drain()
    expect(messages).toEqual([])
  })

  it('a sink under a destination that records nothing writes only its own line, no count', async () => {
    const messages: string[] = []
    const { deps } = testDeps({
      stderr: (m) => messages.push(m),
      resolveLogDestination: () => ({ kind: 'none', reason: 'no log server is configured' })
    })
    const sink = createLogSink(deps)
    sink.log(DISPATCHED)
    await sink.drain()
    // Settled on `none` now, so `logSync` records nothing too.
    sink.logSync(DISPATCHED)
    await sink.drain()
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('not recording')
  })

  it('a drain whose count line cannot be written does not throw', async () => {
    const { dir, deps } = testDeps({
      stderr: () => {
        throw new Error('stderr closed')
      }
    })
    writeFileSync(join(dir, 'blocked'), 'x')
    const sink = createLogSink({
      ...deps,
      resolveLogDestination: () => ({ kind: 'folder', folder: join(dir, 'blocked') })
    })
    expect(() => sink.log(DISPATCHED)).not.toThrow()
    await expect(sink.drain()).resolves.toBeUndefined()
  })

  // Run in a child with its own HOME: the drain reads the machine's retry queue.
  it('a sink whose server delivery failed and queued the record writes no count line', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-lost-queued-')))
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-lost-queued-home-')))
    // The drain reads the queue of the repository its own checkout names.
    spawnSync('git', ['init', '--quiet'], { cwd })
    spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:test-owner/test-repo.git'], { cwd })
    // Nothing listens on the discard port, so every delivery is refused.
    const url = 'http://127.0.0.1:9/ingest'
    const script = join(cwd, 'queued.ts')
    writeFileSync(
      script,
      `await (await import(${JSON.stringify(CONFIG_MODULE)})).installVinayaConfigProvider()\nimport { createLogSink } from ${JSON.stringify(LOG_SINK_MODULE)}
const stderr = []
const sink = createLogSink({
  env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
  resolveRepo: async () => ({ owner: 'test-owner', repo: 'test-repo' }),
  resolveBranchIssue: async () => null,
  stderr: (m) => stderr.push(m),
  resolveLogDestination: () => ({ kind: 'server', url: ${JSON.stringify(url)} })
})
sink.log({ kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer', model: 'sonnet', effect_id: 'queued', prompt_hash: 'sha256:abc' })
await sink.drain()
await sink.drain()
console.log(JSON.stringify({ stderr }))
`
    )
    const r = await spawnBudgetedAsync(
      ['bun', script],
      { cwd, env: { ...stripVinayaEnv(), HOME: home } },
      undefined,
      'lost-queued'
    )
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1) as string) as { stderr: string[] }
    expect(out.stderr).toHaveLength(1)
    expect(out.stderr[0]).toContain('queued in the local outbox')
    expect(countLines(out.stderr)).toEqual([])
    // The failed drain holds the line aside in the same bucket for its next attempt.
    const bucket = join(home, '.vinaya', 'outbox', 'test-owner-test-repo')
    const held = readdirSync(bucket)
      .filter((name) => name.startsWith('404.'))
      .map((name) => readFileSync(join(bucket, name), 'utf8'))
      .join('')
    expect(held).toContain('"effect_id":"queued"')
  }, 60_000)

  // The default process stderr: no `stderr` is injected, so every sink shares its one-warning gate.
  it('with the default process stderr, the count line is written although the process already wrote its one warning', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-lost-default-')))
    writeFileSync(join(cwd, 'blocked'), 'x')
    const script = join(cwd, 'default-gate.ts')
    writeFileSync(
      script,
      `await (await import(${JSON.stringify(CONFIG_MODULE)})).installVinayaConfigProvider()\nimport { createLogSink } from ${JSON.stringify(LOG_SINK_MODULE)}
const build = () => createLogSink({
  env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
  resolveRepo: async () => ({ owner: 'test-owner', repo: 'test-repo' }),
  resolveBranchIssue: async () => null,
  resolveLogDestination: () => ({ kind: 'folder', folder: ${JSON.stringify(join(cwd, 'blocked'))} })
})
const event = { kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer', model: 'sonnet', effect_id: 'e', prompt_hash: 'sha256:abc' }
const first = build()
first.log(event)
first.log(event)
first.log(event)
await first.drain()
// A second sink's own first warning is a second warning for this process: the gate drops it, never its count.
const second = build()
second.log({ ...event, extraKey: 'not allowed' })
await second.drain()
`
    )
    const r = await spawnBudgetedAsync(
      ['bun', script],
      { cwd, env: { ...stripVinayaEnv(), HOME: cwd } },
      undefined,
      'lost-default-gate'
    )
    expect(r.status).toBe(0)
    const lines = r.stderr.split('\n').filter(Boolean)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain('log outbox write failed')
    expect(lines[1]).toContain('the log lost 3 record(s)')
    expect(lines[1]).toContain('first failure: log outbox write failed')
    expect(lines[2]).toContain('the log lost 1 record(s)')
    expect(lines[2]).toContain('first failure: log() refused an invalid payload')
  }, 60_000)
})

describe('log-sink — a warmup leaves console.warn alone (O1)', () => {
  type Lookup = LogSinkDeps['resolveRepo']

  /** A repository lookup held open until the test settles it, recording what each call asked for. */
  function heldLookup(): { lookup: Lookup; asked: Array<{ quiet?: boolean } | undefined>; fail: () => void } {
    const asked: Array<{ quiet?: boolean } | undefined> = []
    let settle: (repo: null) => void = () => {}
    const held = new Promise<null>((resolve) => {
      settle = resolve
    })
    return {
      lookup: (options) => {
        asked.push(options)
        return held
      },
      asked,
      fail: () => settle(null)
    }
  }

  it('two sinks warming up at overlapping times leave console.warn the original function throughout, and ask their lookup to stay quiet', async () => {
    const original = console.warn
    const { lookup, asked, fail } = heldLookup()
    const first = createLogSink(testDeps({ resolveRepo: lookup }).deps)
    const second = createLogSink(testDeps({ resolveRepo: lookup }).deps)

    first.warmup()
    expect(console.warn).toBe(original)
    second.warmup()
    expect(console.warn).toBe(original)
    // The lookup fails (no repository) once both warmups are under way.
    fail()
    // A write waits on the same context the warmup started, so once both
    // drains resolve, both warmups have settled.
    first.log(DISPATCHED)
    second.log(DISPATCHED)
    await first.drain()
    await second.drain()

    expect(console.warn).toBe(original)
    expect(asked).toEqual([{ quiet: true }, { quiet: true }])
  })

  it('a lookup a log() call started before any warmup is the default one, not quiet', async () => {
    const { lookup, asked, fail } = heldLookup()
    const sink = createLogSink(testDeps({ resolveRepo: lookup }).deps)
    sink.log(DISPATCHED)
    // `log()` starts its lookup from its queued write; wait until it has.
    for (let i = 0; i < 1000 && asked.length === 0; i++) await Promise.resolve()
    expect(asked).toHaveLength(1)
    sink.warmup()
    fail()
    await sink.drain()
    expect(asked).toEqual([undefined])
  })
})

describe('log-sink — one exit drain flushes each registered writer once (O3)', () => {
  const LOG_SINK_MODULE = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
  const CONFIG_MODULE = join(import.meta.dir, '..', 'config', 'compose.ts')

  // Run in a child: the registered writers and the default sink are the
  // process's own, and the first case needs a process with no default sink.
  it('concurrent drains share one pass, drainLogSink() walks the writers once, a later drain flushes again, and a write that lands mid-pass is still flushed', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-writer-pass-')))
    const script = join(cwd, 'writer-pass.ts')
    writeFileSync(
      script,
      `await (await import(${JSON.stringify(CONFIG_MODULE)})).installVinayaConfigProvider()
const { createLogSink, defaultLogSink, drainLogSink, installDefaultLogSinkFactory, registerLogDrain } = await import(${JSON.stringify(LOG_SINK_MODULE)})

// A counting registered writer: each drain takes the records handed to it so
// far, waits while the test holds it open, then flushes exactly those.
const handed = []
const flushed = []
let calls = 0
let gate
registerLogDrain(async () => {
  calls += 1
  const batch = handed.splice(0)
  if (gate) await gate
  flushed.push(...batch)
})
const hold = () => {
  let release
  gate = new Promise((resolve) => {
    release = resolve
  })
  return () => {
    gate = undefined
    release()
  }
}
// Runs the microtasks already queued, and those they queue in turn — no
// timer, no I/O: the drains below wait on nothing else, so this is where
// each one parks.
const settle = async (until = () => false) => {
  for (let i = 0; i < 1000 && !until(); i++) await Promise.resolve()
  for (let i = 0; i < 100; i++) await Promise.resolve()
}
const event = (id) => ({ kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer', model: 'sonnet', effect_id: id, prompt_hash: 'sha256:abc' })
const deps = (name) => ({
  env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
  resolveRepo: async () => ({ owner: 'test-owner', repo: 'test-repo' }),
  resolveBranchIssue: async () => null,
  resolveLogDestination: () => ({ kind: 'folder', folder: ${JSON.stringify(cwd)} + '/' + name }),
  stderr: () => {},
  routeEvent: (e) => {
    handed.push(e.effect_id)
    return true
  }
})
const results = {}
const count = async (work) => {
  calls = 0
  await work()
  return calls
}

results.noDefaultSink = await count(() => drainLogSink())
const loop = createLogSink(deps('loop'))
results.sinkOnItsOwn = await count(() => loop.drain())

installDefaultLogSinkFactory((overrides) => createLogSink({ ...deps('default'), ...overrides }))
const fallback = defaultLogSink()
// Settles the default sink's context, so its later writes need no I/O.
fallback.log(event('first'))
results.drainLogSinkAlone = await count(() => drainLogSink())
results.drainLogSinkTwice = await count(async () => {
  await drainLogSink()
  await drainLogSink()
})

results.startedTogether = await count(async () => {
  const release = hold()
  const both = Promise.all([loop.drain(), drainLogSink()])
  await settle()
  release()
  await both
})

results.writeDuringPass = await count(async () => {
  const release = hold()
  const loopDrain = loop.drain()
  await settle(() => calls === 1)
  // The loop sink's pass is running, held open, and has already taken its batch.
  fallback.log(event('late'))
  let exitResolved = false
  const exitDrain = drainLogSink().then(() => {
    exitResolved = true
    results.lateFlushedBeforeExitDrainResolved = flushed.includes('late')
  })
  await settle(() => handed.includes('late'))
  // Proven before the release: the late record reached the writer while the
  // loop sink's pass was still held open and that pass was the only one so far.
  results.lateHandedWhilePassHeld = handed.includes('late') && calls === 1 && !flushed.includes('late')
  results.exitDrainWaitedForHeldPass = !exitResolved
  release()
  await Promise.all([loopDrain, exitDrain])
})
results.flushed = flushed
console.log(JSON.stringify(results))
`
    )
    const r = await spawnBudgetedAsync(
      ['bun', script],
      { cwd, env: { ...stripVinayaEnv(), HOME: cwd } },
      undefined,
      'writer-pass'
    )
    expect(r.status).toBe(0)
    const results = JSON.parse(r.stdout.trim().split('\n').at(-1) as string)
    expect(results).toEqual({
      noDefaultSink: 1,
      sinkOnItsOwn: 1,
      drainLogSinkAlone: 1,
      drainLogSinkTwice: 2,
      startedTogether: 1,
      // The held pass began before the late record reached the writer, so one trailing pass runs.
      writeDuringPass: 2,
      lateHandedWhilePassHeld: true,
      exitDrainWaitedForHeldPass: true,
      lateFlushedBeforeExitDrainResolved: true,
      flushed: ['first', 'late']
    })
  }, 60_000)
})

describe('log-sink — live delivery drains the queue the sink wrote (O4)', () => {
  const LOG_SINK_MODULE = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
  const CONFIG_MODULE = join(import.meta.dir, '..', 'config', 'compose.ts')

  it('two sinks with their own repositories and outbox roots each have their queued line delivered from their own queue, which ends empty, and the default queue is untouched', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-own-queue-')))
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-own-queue-home-')))
    // The process's own repository: the queue a fresh lookup would find.
    spawnSync('git', ['init', '--quiet'], { cwd })
    spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:test-owner/test-repo.git'], { cwd })
    const defaultQueue = join(home, '.vinaya', 'outbox', 'test-owner-test-repo', '404.ndjson')
    mkdirSync(join(home, '.vinaya', 'outbox', 'test-owner-test-repo'), { recursive: true })
    const parked = `${JSON.stringify({ parked: true })}\n`
    writeFileSync(defaultQueue, parked)

    const lines: Array<Record<string, any>> = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        for (const l of (await req.text()).split('\n').filter(Boolean)) lines.push(JSON.parse(l))
        return new Response('ok')
      }
    })
    const url = `http://127.0.0.1:${server.port}/ingest`
    const rootA = join(cwd, 'root-a')
    const rootB = join(cwd, 'root-b')
    const queueA = join(rootA, 'alpha-one', '404.ndjson')
    const queueB = join(rootB, 'beta-two', '404.ndjson')
    try {
      const script = join(cwd, 'own-queue.ts')
      writeFileSync(
        script,
        `await (await import(${JSON.stringify(CONFIG_MODULE)})).installVinayaConfigProvider()
const { createLogSink } = await import(${JSON.stringify(LOG_SINK_MODULE)})
const build = (owner, repo, root) => createLogSink({
  env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
  resolveRepo: async () => ({ owner, repo }),
  outboxRoot: () => root,
  resolveBranchIssue: async () => null,
  stderr: (m) => process.stderr.write(m),
  resolveLogDestination: () => ({ kind: 'server', url: ${JSON.stringify(url)} })
})
const event = (id) => ({ kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer', model: 'sonnet', effect_id: id, prompt_hash: 'sha256:abc' })
const a = build('alpha', 'one', ${JSON.stringify(rootA)})
const b = build('beta', 'two', ${JSON.stringify(rootB)})
a.log(event('from-a'))
b.log(event('from-b'))
await a.drain()
await b.drain()
`
      )
      const r = await spawnBudgetedAsync(
        ['bun', script],
        { cwd, env: { ...stripVinayaEnv(), HOME: home } },
        undefined,
        'own-queue'
      )
      expect(r.status).toBe(0)
      expect(lines.map((l) => l.effect_id).sort()).toEqual(['from-a', 'from-b'])
      const remaining = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')
      expect(remaining(queueA)).toBe('')
      expect(remaining(queueB)).toBe('')
      expect(readFileSync(defaultQueue, 'utf8')).toBe(parked)
    } finally {
      server.stop()
    }
  }, 60_000)
})
