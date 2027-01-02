import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { startActor, waitForFile } from './fixtures/spawn-actor'
import {
  type AcquireResult,
  acquireOwnership,
  acquireTaskLock,
  defaultControlStoreDeps,
  readLiveProcessStart,
  TaskLockTimeoutError,
  appendTransition,
  attemptEpochClaim,
  consumeResolutionOnce,
  InvalidEffectKeyError,
  InvalidEscalationIdError,
  InvalidRunIdError,
  isAtOrBelowTrustedRoot,
  isTrustedDirStat,
  listStartedEffectKeys,
  markEffectUncertain,
  readCurrentOwnership,
  readEarliestOwnership,
  readEffect as readEffectResult,
  readEscalation,
  readInput,
  readTrustedOverflowUid,
  readLoopState,
  readResolution as readResolutionResult,
  readRun,
  readTransitions,
  readManifest,
  segmentTrustedOverflowUid,
  StaleEpochWriteError,
  uidMapLeavesRootUnmapped,
  writeEffect,
  writeEscalation,
  writeInput,
  writeLoopState,
  writeManifest,
  writeRun,
  type ControlStoreDeps
} from './local'

const readEffect: (...args: Parameters<typeof readEffectResult>) => unknown = readEffectResult
const readResolution: (...args: Parameters<typeof readResolutionResult>) => unknown = readResolutionResult

// This suite is entirely the control store / node:fs — nothing here ever reaches the
// Vinaya Log sink (`harness/kernel/log/log-sink.ts` lives in a different
// package and is never imported from this directory), so every fault
// fixture below runs with telemetry disabled by construction, not by an
// env flag that would need remembering.

let dir: string
let deps: ControlStoreDeps
let clock: Date

function makeDeps(): ControlStoreDeps {
  return {
    root: () => dir,
    now: () => clock,
    pid: () => 4242,
    hostname: () => 'test-host'
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'control-store-test-'))
  clock = new Date('2026-09-14T00:00:00.000Z')
  deps = makeDeps()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('writeManifest / readManifest (#555, O1)', () => {
  const input = {
    round: 1,
    repository: 'atta-labs/vinaya',
    pr: 601,
    branch: 'task/control-store-v1/5',
    baseSha: 'f'.repeat(40),
    headSha: 'a'.repeat(40),
    briefHash: 'b'.repeat(64),
    objectivesVersion: 'c'.repeat(64),
    rulingOrdinal: 0,
    policyDigest: 'd'.repeat(64),
    recordedAt: '2026-09-14T00:00:00.000Z'
  }

  it('persists a manifest snapshot and reads it back byte-for-byte — no epoch fence required (immutable per-round snapshot)', () => {
    // No `acquireOwnership` first: unlike `writeRun`/`writeInput`, the
    // manifest snapshot is not epoch-gated (the driver has not adopted
    // ownership yet), so this write succeeds on a task with no owner at all.
    const written = writeManifest(deps, 555, 1, input)
    expect(written).toEqual({ version: 1, kind: 'manifest', task: 555, ...input })
    const read = readManifest(deps, 555, 1)
    expect(read).toEqual({ status: 'ok', value: written })
  })

  it('a never-written round reads as absent, never corrupt', () => {
    expect(readManifest(deps, 555, 7)).toEqual({ status: 'absent' })
  })

  it('keys by round — two rounds are independent snapshots, a durable policy history', () => {
    writeManifest(deps, 555, 1, input)
    writeManifest(deps, 555, 2, { ...input, round: 2, policyDigest: 'e'.repeat(64) })
    const r1 = readManifest(deps, 555, 1)
    const r2 = readManifest(deps, 555, 2)
    expect(r1.status === 'ok' && r1.value.policyDigest).toBe('d'.repeat(64))
    expect(r2.status === 'ok' && r2.value.policyDigest).toBe('e'.repeat(64))
  })
})

describe('readEarliestOwnership — the oldest durable timestamp a task has', () => {
  it('returns epoch 1 however many epochs were claimed after it, so a restart cannot move the floor', () => {
    acquireOwnership(deps, 552, 'first-owner')
    acquireOwnership(deps, 552, 'second-owner')
    acquireOwnership(deps, 552, 'third-owner')
    const earliest = readEarliestOwnership(deps, 552)
    expect(earliest?.epoch).toBe(1)
    expect(earliest?.ownerId).toBe('first-owner')
    // The current read and the earliest read disagree by construction — that
    // difference is the whole point of having both.
    expect(readCurrentOwnership(deps, 552).epoch).toBe(3)
  })

  it('a task nothing has ever claimed has no earliest ownership at all', () => {
    expect(readEarliestOwnership(deps, 9999)).toBeNull()
  })

  it('skips a torn epoch file rather than reporting it — this read exists to find a usable timestamp', () => {
    acquireOwnership(deps, 552, 'first-owner')
    acquireOwnership(deps, 552, 'second-owner')
    writeFileSync(join(dir, '552', 'control', 'ownership', 'epoch-000001.json'), '{"version":1,"kind":"owner')
    const earliest = readEarliestOwnership(deps, 552)
    expect(earliest?.epoch).toBe(2)
    expect(earliest?.ownerId).toBe('second-owner')
  })
})

describe('writeLoopState / readLoopState (control-store-v1 task 4, O1)', () => {
  const input = {
    round: 2,
    phase: 'dispatch_developer',
    pauseReason: null,
    budgets: { mechanicalRetries: 1, reviewRounds: 2, infrastructureRetries: 0 },
    heldResult: { round: 2, head: 'a'.repeat(40) },
    deliveredFindings: { round: 1, head: 'b'.repeat(40) },
    recordedAt: '2026-09-14T00:00:00.000Z'
  }

  it('persists a loop-state snapshot and reads it back — no epoch fence required, the same precedent as the manifest record', () => {
    // No `acquireOwnership` first, for the same reason `writeManifest`
    // needs none: the driver has not adopted epoch ownership over this
    // mutable record yet (`loop.md`, "later adoption work").
    const written = writeLoopState(deps, 554, input)
    expect(written).toEqual({ version: 1, kind: 'loop_state', task: 554, ...input })
    const read = readLoopState(deps, 554)
    expect(read).toEqual({ status: 'ok', value: written })
  })

  it('a never-written task reads as absent, never corrupt', () => {
    expect(readLoopState(deps, 9999)).toEqual({ status: 'absent' })
  })

  it("round-trips the task's first start and its per-phase times, so a later driver measures one budget from one instant", () => {
    const withClock = {
      ...input,
      taskStartedAt: '2026-09-13T21:00:00.000Z',
      phaseMs: { dispatch_developer: 7_200_000, dispatch_reviewers: 900_000 }
    }
    writeLoopState(deps, 554, withClock)
    const read = readLoopState(deps, 554)
    expect(read.status === 'ok' && read.value.taskStartedAt).toBe('2026-09-13T21:00:00.000Z')
    expect(read.status === 'ok' && read.value.phaseMs).toEqual({
      dispatch_developer: 7_200_000,
      dispatch_reviewers: 900_000
    })
  })

  it('a record written before the clock fields existed still parses, reading back as no recorded start', () => {
    writeLoopState(deps, 554, input)
    const read = readLoopState(deps, 554)
    expect(read.status).toBe('ok')
    expect(read.status === 'ok' && read.value.taskStartedAt).toBeUndefined()
    expect(read.status === 'ok' && read.value.phaseMs).toBeUndefined()
  })

  it('overwrites in place on every transition — unlike run/input, one record per task, not one per round', () => {
    writeLoopState(deps, 554, input)
    const second = writeLoopState(deps, 554, {
      ...input,
      round: 3,
      budgets: { mechanicalRetries: 0, reviewRounds: 3, infrastructureRetries: 1 },
      heldResult: null
    })
    const read = readLoopState(deps, 554)
    expect(read).toEqual({ status: 'ok', value: second })
    expect(read.status === 'ok' && read.value.round).toBe(3)
  })

  it('a corrupt record is refused as corrupt, never silently read as absent — refusing to reset budgets past it', () => {
    const path = join(dir, '554', 'control', 'loop-state.json')
    mkdirSync(join(dir, '554', 'control'), { recursive: true })
    writeFileSync(path, '{"version":1,"kind":"loop_state"')
    expect(readLoopState(deps, 554).status).toBe('corrupt')
  })

  it('a real filesystem read fault, not merely torn JSON, is refused as corrupt too — never left to throw (round 3 review, BLOCKER)', () => {
    // The record's own path is itself a directory, not a file — `readFileSync`
    // throws `EISDIR`, a real fs fault distinct from `ENOENT` (never written)
    // and from torn JSON (something readable but unparseable). Before the
    // fix, `readIfExists` rethrew this raw and `readLoopState` had no catch
    // of its own, so it escaped every caller — `recoverLoopState` in
    // the driver included, before that function's own try block
    // even starts — reproducing the earlier "escapes uncaught instead of a
    // decided pause" failure class through a different trigger.
    const path = join(dir, '554', 'control', 'loop-state.json')
    mkdirSync(path, { recursive: true })
    const result = readLoopState(deps, 554)
    expect(result.status).toBe('corrupt')
    expect(result.status === 'corrupt' && result.reason).toMatch(/filesystem read failed/)
  })
})

describe('acquireOwnership', () => {
  it('grants epoch 1 to the first caller on a task with no history', () => {
    const result = acquireOwnership(deps, 551, 'run-a')
    expect(result).toMatchObject({ acquired: true, epoch: 1 })
    expect(readCurrentOwnership(deps, 551).epoch).toBe(1)
  })

  it('simultaneous acquisition: two callers racing from the same observed epoch — exactly one wins', () => {
    // Two real OS processes racing both call `readCurrentOwnership`, both
    // see epoch 0 (neither has written yet), and both go on to compute the
    // same next epoch — which reduces to two calls of `attemptEpochClaim`
    // with the identical epoch argument, deterministically reproducible
    // here without needing true concurrency: two controllers racing for
    // one run, exactly one winning the epoch.
    const first = attemptEpochClaim(deps, 551, 1, 'run-a')
    const second = attemptEpochClaim(deps, 551, 1, 'run-b')

    const winners = [first, second].filter((r) => r.outcome === 'won')
    const losers = [first, second].filter((r) => r.outcome === 'lost')
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    expect(losers[0]).toMatchObject({ outcome: 'lost', record: { epoch: 1, ownerId: 'run-a' } })
    expect(readCurrentOwnership(deps, 551).epoch).toBe(1)
  })

  it('a later acquisition after a real completed run is a takeover, not a race loss', () => {
    acquireOwnership(deps, 551, 'run-a')
    const second = acquireOwnership(deps, 551, 'run-b')
    expect(second).toMatchObject({ acquired: true, epoch: 2 })
  })

  it('reclaims a corrupt epoch slot left by an interrupted write, rather than deadlocking on it forever', () => {
    // Simulate a crash that left a torn write in the exact epoch-1 slot a
    // fresh acquisition would try next: not valid JSON, so the strict
    // parser reads it as corrupt, never as a live owner.
    mkdirSync(join(dir, '551', 'control', 'ownership'), { recursive: true })
    writeFileSync(join(dir, '551', 'control', 'ownership', 'epoch-000001.json'), '{"version":1,"kind":"ow', 'utf8')

    const result = acquireOwnership(deps, 551, 'run-a')
    expect(result).toMatchObject({ acquired: true, epoch: 1 })
  })
})

describe('interrupted write — a torn record is refused as corrupt, never read as absent', () => {
  it('for a run record', () => {
    acquireOwnership(deps, 551, 'run-a')
    mkdirSync(join(dir, '551', 'control', 'run'), { recursive: true })
    writeFileSync(join(dir, '551', 'control', 'run', 'run-a.json'), '{"version":1,"kind":"run","task":551,', 'utf8')

    const result = readRun(deps, 551, 'run-a')
    expect(result.status).toBe('corrupt')
  })

  it('for an ownership record read back directly', () => {
    mkdirSync(join(dir, '551', 'control', 'ownership'), { recursive: true })
    writeFileSync(join(dir, '551', 'control', 'ownership', 'epoch-000001.json'), 'not json at all', 'utf8')

    const current = readCurrentOwnership(deps, 551)
    expect(current.epoch).toBe(0)
    expect(current.record).toBeNull()
    expect(current.corruptEpochs).toEqual([1])
  })
})

describe('stale writes are refused inside the store', () => {
  it('writeRun refuses an epoch that is no longer current', () => {
    const first = acquireOwnership(deps, 551, 'run-a')
    expect(first.acquired).toBe(true)
    acquireOwnership(deps, 551, 'run-b') // takes over — epoch 2 is now current

    expect(() =>
      writeRun(deps, 551, 1, { runId: 'run-a', pid: 100, host: 'box', startedAt: clock.toISOString() })
    ).toThrow(StaleEpochWriteError)
  })

  it('writeInput refuses a stale epoch the same way', () => {
    acquireOwnership(deps, 551, 'run-a')
    acquireOwnership(deps, 551, 'run-b')

    expect(() =>
      writeInput(deps, 551, 1, { runId: 'run-a', source: 'fresh', pr: null, round: 0, recordedAt: clock.toISOString() })
    ).toThrow(StaleEpochWriteError)
  })

  it('appendTransition refuses a stale epoch the same way', () => {
    acquireOwnership(deps, 551, 'run-a')
    acquireOwnership(deps, 551, 'run-b')

    expect(() => appendTransition(deps, 551, 1, { from: 'active', to: 'paused', at: clock.toISOString() })).toThrow(
      StaleEpochWriteError
    )
  })

  it('a write at the CURRENT epoch succeeds and reads back', () => {
    const acquired = acquireOwnership(deps, 551, 'run-a')
    expect(acquired.acquired).toBe(true)
    const epoch = acquired.acquired ? acquired.epoch : -1

    writeRun(deps, 551, epoch, { runId: 'run-a', pid: 100, host: 'box', startedAt: clock.toISOString() })
    writeInput(deps, 551, epoch, {
      runId: 'run-a',
      source: 'fresh',
      pr: null,
      round: 0,
      recordedAt: clock.toISOString()
    })
    const t1 = appendTransition(deps, 551, epoch, { from: 'active', to: 'dispatched', at: clock.toISOString() })
    const t2 = appendTransition(deps, 551, epoch, {
      from: 'dispatched',
      to: 'paused',
      at: clock.toISOString(),
      detail: 'confidence'
    })

    expect(readRun(deps, 551, 'run-a')).toEqual({
      status: 'ok',
      value: {
        version: 1,
        kind: 'run',
        task: 551,
        runId: 'run-a',
        pid: 100,
        host: 'box',
        startedAt: clock.toISOString()
      }
    })
    expect(readInput(deps, 551, 'run-a').status).toBe('ok')

    const transitions = readTransitions(deps, 551, epoch)
    expect(transitions.map((t) => (t.status === 'ok' ? t.value : t))).toEqual([t1, t2])
    expect(t1.seq).toBe(0)
    expect(t2.seq).toBe(1)
  })
})

function slotPath(task: number, epoch: number): string {
  return join(dir, String(task), 'control', 'ownership', `epoch-${String(epoch).padStart(6, '0')}.json`)
}

function filesUnder(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).sort()
}

const TORN_SLOT = '{"version":1,"kind":"ow'

const fencedWrites: [string, (epoch: number) => unknown][] = [
  [
    'a run',
    (epoch) => writeRun(deps, 551, epoch, { runId: 'run-a', pid: 100, host: 'box', startedAt: clock.toISOString() })
  ],
  [
    'an input',
    (epoch) =>
      writeInput(deps, 551, epoch, {
        runId: 'run-a',
        source: 'fresh',
        pr: null,
        round: 0,
        recordedAt: clock.toISOString()
      })
  ],
  [
    'a transition',
    (epoch) => appendTransition(deps, 551, epoch, { from: 'active', to: 'paused', at: clock.toISOString() })
  ],
  [
    'an effect',
    (epoch) =>
      writeEffect(deps, 551, epoch, 'round-1-summary', {
        operation: 'pr-comment',
        target: 'pr:600',
        inputVersion: 1,
        payloadDigest: 'deadbeef',
        status: 'started',
        recordedAt: clock.toISOString()
      })
  ],
  ['an escalation', (epoch) => writeEscalation(deps, 551, epoch, escalationInput)],
  [
    'a resolution',
    (epoch) =>
      consumeResolutionOnce(deps, 551, epoch, {
        escalationId: 'escalation-1',
        decision: 'resume',
        authenticatedBy: 'principal-login',
        authenticatedFrom: '617-1',
        consumedAt: clock.toISOString()
      })
  ]
]

function refusalOf(write: () => unknown): StaleEpochWriteError {
  try {
    write()
  } catch (err) {
    if (err instanceof StaleEpochWriteError) return err
    throw err
  }
  throw new Error('the write was accepted')
}

function writeAll(epoch: number): void {
  for (const [, write] of fencedWrites) write(epoch)
}

describe('a newer ownership slot that cannot be read still supersedes the older owner', () => {
  const unreadable: [string, string][] = [
    ['torn', TORN_SLOT],
    ['of an unknown version', JSON.stringify({ version: 99, kind: 'ownership' })]
  ]
  for (const [shape, contents] of unreadable) {
    for (const [what, write] of fencedWrites) {
      it(`refuses ${what} from the older owner when the newer slot is ${shape}, and writes nothing`, () => {
        acquireOwnership(deps, 551, 'run-a')
        acquireOwnership(deps, 551, 'run-b')
        writeFileSync(slotPath(551, 2), contents, 'utf8')
        const before = filesUnder(dir)

        const refusal = refusalOf(() => write(1))
        expect(refusal).toMatchObject({ attemptedEpoch: 1, currentEpoch: 2, currentUnreadable: true })
        expect(refusal.message).toContain('at epoch 1 — the current epoch is 2, whose ownership slot cannot be read')
        expect(filesUnder(dir)).toEqual(before)
      })
    }
  }

  it('names the newest slot without calling it unreadable when its record can be read', () => {
    acquireOwnership(deps, 551, 'run-a')
    acquireOwnership(deps, 551, 'run-b')

    const refusal = refusalOf(() => writeAll(1))
    expect(refusal.message).toEndWith('at epoch 1 — the current epoch is 2')
  })

  for (const count of [1, 2]) {
    it(`accepts the new owner's write after a claim over ${count} unreadable slot(s)`, () => {
      acquireOwnership(deps, 551, 'run-a')
      for (let epoch = 2; epoch <= count + 1; epoch++) writeFileSync(slotPath(551, epoch), TORN_SLOT, 'utf8')

      const claim = acquireOwnership(deps, 551, 'run-b')
      expect(claim).toMatchObject({ acquired: true, epoch: count + 1 })
      writeAll(count + 1)
      expect(() => writeAll(1)).toThrow(StaleEpochWriteError)
    })
  }

  it("claims a task whose only slot is unreadable at that slot's number", () => {
    mkdirSync(join(dir, '551', 'control', 'ownership'), { recursive: true })
    writeFileSync(slotPath(551, 3), TORN_SLOT, 'utf8')

    expect(acquireOwnership(deps, 551, 'run-a')).toMatchObject({ acquired: true, epoch: 3 })
    writeAll(3)
  })

  it('refuses nothing for an unreadable slot older than the newest readable one', () => {
    acquireOwnership(deps, 551, 'run-a')
    acquireOwnership(deps, 551, 'run-b')
    writeFileSync(slotPath(551, 1), TORN_SLOT, 'utf8')

    expect(() => writeAll(2)).not.toThrow()
  })
})

describe('a runId cannot escape the task directory', () => {
  it('writeRun refuses a runId shaped like a path traversal, and writes nothing outside the task directory', () => {
    const acquired = acquireOwnership(deps, 551, 'run-a')
    expect(acquired.acquired).toBe(true)
    const epoch = acquired.acquired ? acquired.epoch : -1
    const escapeAttempt = '../../../../../../tmp/control-store-escape'

    expect(() =>
      writeRun(deps, 551, epoch, { runId: escapeAttempt, pid: 1, host: 'box', startedAt: clock.toISOString() })
    ).toThrow(InvalidRunIdError)
    expect(existsSync(join(dir, 'tmp', 'control-store-escape.json'))).toBe(false)
    expect(existsSync('/tmp/control-store-escape.json')).toBe(false)
  })

  it('writeInput and the readRun/readInput counterparts refuse the same shape', () => {
    const acquired = acquireOwnership(deps, 551, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1
    const escapeAttempt = '../escaped'

    expect(() =>
      writeInput(deps, 551, epoch, {
        runId: escapeAttempt,
        source: 'fresh',
        pr: null,
        round: 0,
        recordedAt: clock.toISOString()
      })
    ).toThrow(InvalidRunIdError)
    expect(() => readRun(deps, 551, escapeAttempt)).toThrow(InvalidRunIdError)
    expect(() => readInput(deps, 551, escapeAttempt)).toThrow(InvalidRunIdError)
  })

  it('an absolute path as runId is refused the same way', () => {
    expect(() => readRun(deps, 551, '/etc/passwd')).toThrow(InvalidRunIdError)
  })

  it('an ordinary runId (letters, digits, dot, underscore, hyphen) is unaffected', () => {
    const acquired = acquireOwnership(deps, 551, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1
    expect(() =>
      writeRun(deps, 551, epoch, { runId: 'run-a.1_ok', pid: 1, host: 'box', startedAt: clock.toISOString() })
    ).not.toThrow()
  })
})

describe('a pre-planted symlink at a run directory is refused, never followed (security review, CRITICAL)', () => {
  let attackerDir: string

  beforeEach(() => {
    attackerDir = mkdtempSync(join(tmpdir(), 'control-store-attacker-'))
  })

  afterEach(() => {
    rmSync(attackerDir, { recursive: true, force: true })
  })

  it('atomicWriteFile (writeRun) refuses to write through a symlinked run directory', () => {
    const acquired = acquireOwnership(deps, 553, 'run-a')
    expect(acquired.acquired).toBe(true)
    const epoch = acquired.acquired ? acquired.epoch : -1

    mkdirSync(join(dir, '553', 'control'), { recursive: true })
    symlinkSync(attackerDir, join(dir, '553', 'control', 'run'))

    expect(() =>
      writeRun(deps, 553, epoch, { runId: 'run-a', pid: 1, host: 'box', startedAt: clock.toISOString() })
    ).toThrow(/refusing to create a run directory/)
    expect(readdirSync(attackerDir)).toEqual([])
  })

  it('exclusiveCreateFile (acquireOwnership) refuses to write through a symlinked ownership directory', () => {
    mkdirSync(join(dir, '554', 'control'), { recursive: true })
    symlinkSync(attackerDir, join(dir, '554', 'control', 'ownership'))

    expect(() => acquireOwnership(deps, 554, 'run-a')).toThrow(/refusing to create a run directory/)
    expect(readdirSync(attackerDir)).toEqual([])
  })

  it('a pre-existing REAL directory at that same depth is unaffected — only a non-directory refuses', () => {
    const acquired = acquireOwnership(deps, 555, 'run-a')
    expect(acquired.acquired).toBe(true)
    const epoch = acquired.acquired ? acquired.epoch : -1
    // The real `run` directory this call itself would create, pre-created by
    // hand — a legitimate concurrent writer's ordinary case, not an attack.
    mkdirSync(join(dir, '555', 'control', 'run'), { recursive: true, mode: 0o700 })

    expect(() =>
      writeRun(deps, 555, epoch, { runId: 'run-a', pid: 1, host: 'box', startedAt: clock.toISOString() })
    ).not.toThrow()
  })

  it('a pre-existing REAL directory left world-writable with no sticky bit is refused (security review, round 3)', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    expect(acquired.acquired).toBe(true)
    const epoch = acquired.acquired ? acquired.epoch : -1
    const runDir = join(dir, '556', 'control', 'run')
    // Owned by this same test process — only the mode is wrong — so this
    // isolates the mode check from the (untestable-in-CI) foreign-owner one.
    mkdirSync(runDir, { recursive: true, mode: 0o700 })
    chmodSync(runDir, 0o707)

    expect(() =>
      writeRun(deps, 556, epoch, { runId: 'run-a', pid: 1, host: 'box', startedAt: clock.toISOString() })
    ).toThrow(/neither this process's own user nor a safe shared mode/)
  })
})

describe('a symlinked ancestor ABOVE the store root is tolerated, resolved and trust-checked, never refused outright (#668)', () => {
  let realBase: string
  let symlinkedBase: string

  beforeEach(() => {
    // Simulates macOS's own default temp root (`/var` -> `/private/var`):
    // `symlinkedBase` is a symlink, `realBase` is the real directory it
    // points to, and the store's own root sits underneath the symlink —
    // exactly what `os.tmpdir()` hands every process on that host.
    realBase = mkdtempSync(join(tmpdir(), 'control-store-realroot-'))
    symlinkedBase = `${realBase}-symlink`
    symlinkSync(realBase, symlinkedBase)
  })

  afterEach(() => {
    rmSync(symlinkedBase, { force: true })
    rmSync(realBase, { recursive: true, force: true })
  })

  it('creates and writes through a store root whose own ancestor is an OS-owned symlink', () => {
    const rootUnderSymlink = join(symlinkedBase, 'runtime', 'vinaya-repo')
    const localDeps: ControlStoreDeps = { ...deps, root: () => rootUnderSymlink }

    const acquired = acquireOwnership(localDeps, 557, 'run-a')
    expect(acquired.acquired).toBe(true)
    const epoch = acquired.acquired ? acquired.epoch : -1

    expect(() =>
      writeRun(localDeps, 557, epoch, { runId: 'run-a', pid: 1, host: 'box', startedAt: clock.toISOString() })
    ).not.toThrow()
    expect(readRun(localDeps, 557, 'run-a').status).toBe('ok')
  })
})

describe('isTrustedDirStat', () => {
  it('trusts a directory owned by the current user with a restrictive mode', () => {
    expect(isTrustedDirStat({ uid: 1000, mode: 0o700 }, 1000)).toBe(true)
  })

  it("trusts a root-owned directory regardless of caller uid (a system ancestor like `/tmp`'s own parent)", () => {
    expect(isTrustedDirStat({ uid: 0, mode: 0o755 }, 1000)).toBe(true)
  })

  it('refuses a directory owned by neither the caller nor root', () => {
    // Not constructible as a real fixture in CI without a second local user
    // — exercised here via a faked stat instead, the same convention
    // `metering-io-guard.test.ts`'s `isTrustedMeteringStat` suite already
    // uses for its own foreign-owner case.
    expect(isTrustedDirStat({ uid: 1000, mode: 0o700 }, 1)).toBe(false)
  })

  it('trusts a world-writable directory only when the sticky bit is also set — the `/tmp` shape', () => {
    expect(isTrustedDirStat({ uid: 0, mode: 0o1777 }, 1000)).toBe(true)
    expect(isTrustedDirStat({ uid: 0, mode: 0o777 }, 1000)).toBe(false)
  })

  it('trusts a group-writable-but-not-world-writable directory owned by the caller — an ordinary shared-group umask, not the co-tenant threat', () => {
    expect(isTrustedDirStat({ uid: 1000, mode: 0o775 }, 1000)).toBe(true)
  })

  it('trusts any owner or mode when the platform reports no uid at all (e.g. Windows)', () => {
    expect(isTrustedDirStat({ uid: 1000, mode: 0o777 }, undefined)).toBe(true)
  })
})

describe('the overflow uid inside a root-unmapping Linux user namespace', () => {
  const OVERFLOW = 65534
  const OWN = 1000
  const SANDBOX_MAP = '1000 0 1\n'
  const IDENTITY_MAP = '         0          0 4294967295\n'
  // `trustedRoot` = `/tmp/vinaya-world/runtime`: three segments, so index 2
  // is `trustedRoot` itself, index 3 is below it, and indexes 0 and 1
  // (`/tmp`, `/tmp/vinaya-world`) sit strictly above it.
  const ROOT_SEGMENTS = 3

  function fakeProc(files: Record<string, string>): (path: string) => string {
    return (path) => {
      const body = files[path]
      if (body === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
      return body
    }
  }

  function overflowUnder(uidMap: string): number | undefined {
    return readTrustedOverflowUid(
      fakeProc({ '/proc/self/uid_map': uidMap, '/proc/sys/kernel/overflowuid': `${OVERFLOW}\n` })
    )
  }

  function trustedAt(index: number, stat: { uid: number; mode: number }, uidMap: string): boolean {
    return isTrustedDirStat(stat, OWN, segmentTrustedOverflowUid(index, ROOT_SEGMENTS, overflowUnder(uidMap)))
  }

  it('reads the measured sandbox map `1000 0 1` as root-unmapped, and a map whose inside range covers 0 as mapped', () => {
    expect(uidMapLeavesRootUnmapped(SANDBOX_MAP)).toBe(true)
    expect(uidMapLeavesRootUnmapped(IDENTITY_MAP)).toBe(false)
    expect(uidMapLeavesRootUnmapped('0 100000 65536\n')).toBe(false)
    expect(uidMapLeavesRootUnmapped('1000 1000 1\n0 0 1\n')).toBe(false)
    expect(uidMapLeavesRootUnmapped('')).toBe(false)
    expect(uidMapLeavesRootUnmapped('not a map\n')).toBe(false)
    expect(overflowUnder(SANDBOX_MAP)).toBe(OVERFLOW)
    expect(overflowUnder(IDENTITY_MAP)).toBeUndefined()
  })

  it('trusts an overflow-uid-owned sticky `1777` directory above `trustedRoot` under the sandbox map, and refuses it under the identity map', () => {
    const tmp = { uid: OVERFLOW, mode: 0o1777 }
    expect(isAtOrBelowTrustedRoot(0, ROOT_SEGMENTS)).toBe(false)
    expect(trustedAt(0, tmp, SANDBOX_MAP)).toBe(true)
    expect(trustedAt(1, tmp, SANDBOX_MAP)).toBe(true)
    expect(trustedAt(0, tmp, IDENTITY_MAP)).toBe(false)
    expect(trustedAt(1, tmp, IDENTITY_MAP)).toBe(false)
  })

  it('refuses an overflow-uid-owned directory at or below `trustedRoot` under either map — a co-tenant plant reads as the same uid', () => {
    const plant = { uid: OVERFLOW, mode: 0o700 }
    expect(isAtOrBelowTrustedRoot(2, ROOT_SEGMENTS)).toBe(true)
    for (const map of [SANDBOX_MAP, IDENTITY_MAP]) {
      expect(trustedAt(2, plant, map)).toBe(false)
      expect(trustedAt(3, plant, map)).toBe(false)
      expect(trustedAt(2, { uid: OVERFLOW, mode: 0o1777 }, map)).toBe(false)
    }
  })

  it('refuses an overflow-uid-owned world-writable directory without the sticky bit under either map', () => {
    for (const map of [SANDBOX_MAP, IDENTITY_MAP]) {
      expect(trustedAt(0, { uid: OVERFLOW, mode: 0o777 }, map)).toBe(false)
    }
  })

  it("falls back to today's rule when either `/proc` file cannot be read", () => {
    const noMap = fakeProc({ '/proc/sys/kernel/overflowuid': `${OVERFLOW}\n` })
    const noOverflow = fakeProc({ '/proc/self/uid_map': SANDBOX_MAP })
    for (const read of [noMap, noOverflow, fakeProc({})]) {
      const overflow = readTrustedOverflowUid(read)
      expect(overflow).toBeUndefined()
      expect(
        isTrustedDirStat({ uid: OVERFLOW, mode: 0o1777 }, OWN, segmentTrustedOverflowUid(0, ROOT_SEGMENTS, overflow))
      ).toBe(false)
      expect(isTrustedDirStat({ uid: 0, mode: 0o1777 }, OWN, overflow)).toBe(true)
      expect(isTrustedDirStat({ uid: OWN, mode: 0o700 }, OWN, overflow)).toBe(true)
    }
  })
})

describe('writeEffect / readEffect', () => {
  it('writes at the current epoch and reads back the same record', () => {
    const acquired = acquireOwnership(deps, 552, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    const record = writeEffect(deps, 552, epoch, 'round-1-summary', {
      operation: 'pr-comment',
      target: 'pr:600',
      inputVersion: 1,
      payloadDigest: 'deadbeef',
      status: 'started',
      recordedAt: clock.toISOString()
    })

    expect(readEffect(deps, 552, 'round-1-summary')).toEqual({ status: 'ok', value: record })
  })

  it('is refused (StaleEpochWriteError) once the caller no longer holds the current epoch', () => {
    const first = acquireOwnership(deps, 552, 'run-a')
    expect(first.acquired).toBe(true)
    acquireOwnership(deps, 552, 'run-b') // takes over

    expect(() =>
      writeEffect(deps, 552, 1, 'round-1-summary', {
        operation: 'pr-comment',
        target: 'pr:600',
        inputVersion: 1,
        payloadDigest: 'deadbeef',
        status: 'started',
        recordedAt: clock.toISOString()
      })
    ).toThrow(StaleEpochWriteError)
  })

  it('reports absent when nothing was ever written for a key', () => {
    expect(readEffect(deps, 552, 'never-written')).toEqual({ status: 'absent' })
  })

  it('refuses an unsafe key the same way an unsafe runId is refused', () => {
    const acquired = acquireOwnership(deps, 552, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    expect(() =>
      writeEffect(deps, 552, epoch, '../escaped', {
        operation: 'pr-comment',
        target: 'pr:600',
        inputVersion: 1,
        payloadDigest: 'deadbeef',
        status: 'started',
        recordedAt: clock.toISOString()
      })
    ).toThrow(InvalidEffectKeyError)
    expect(() => readEffect(deps, 552, '../escaped')).toThrow(InvalidEffectKeyError)
  })
})

// --- escalation / resolution ------------------------------------------------

const escalationInput = {
  escalationId: '556-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  round: 1,
  head: 'a'.repeat(40),
  branch: 'task/control-store-v1/6',
  pr: 617,
  runId: 'run-a',
  pid: 4242,
  host: 'test-host',
  reason: 'escalation',
  attemptedRecovery: 'none — an escalation is a decision request, not a retry condition.',
  requestedDecision: 'rule or redirect the work',
  recipient: 'principal',
  briefHash: 'brief-hash',
  objectivesVersion: 'v1',
  rulingOrdinal: 0,
  policyDigest: 'policy-digest',
  recordedAt: '2026-09-15T00:00:00.000Z'
} as const

describe('writeEscalation / readEscalation (#556, O1)', () => {
  it('writes at the current epoch and reads back the same record', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    const record = writeEscalation(deps, 556, epoch, escalationInput)

    expect(readEscalation(deps, 556, escalationInput.escalationId)).toEqual({ status: 'ok', value: record })
  })

  it('is refused (StaleEpochWriteError) once the caller no longer holds the current epoch', () => {
    acquireOwnership(deps, 556, 'run-a')
    acquireOwnership(deps, 556, 'run-b') // takes over

    expect(() => writeEscalation(deps, 556, 1, escalationInput)).toThrow(StaleEpochWriteError)
  })

  it('reports absent when nothing was ever written for an escalationId', () => {
    expect(readEscalation(deps, 556, 'never-written')).toEqual({ status: 'absent' })
  })

  it('refuses an unsafe escalationId the same way an unsafe effect key is refused', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    expect(() => writeEscalation(deps, 556, epoch, { ...escalationInput, escalationId: '../escaped' })).toThrow(
      InvalidEscalationIdError
    )
    expect(() => readEscalation(deps, 556, '../escaped')).toThrow(InvalidEscalationIdError)
  })

  it('a rerun of the IDENTICAL pause instance overwrites in place at the canonical key (code review, round 2, MEDIUM)', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    writeEscalation(deps, 556, epoch, escalationInput)
    const rerun = writeEscalation(deps, 556, epoch, { ...escalationInput, recordedAt: '2026-09-15T00:10:00.000Z' })

    expect(rerun.escalationId).toBe(escalationInput.escalationId)
    expect(readEscalation(deps, 556, escalationInput.escalationId)).toEqual({ status: 'ok', value: rerun })
  })

  it('a GENUINELY DIFFERENT escalation colliding on the same key never overwrites — claims a disambiguating suffix instead (code review, round 2, MEDIUM)', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    const first = writeEscalation(deps, 556, epoch, escalationInput)
    const second = writeEscalation(deps, 556, epoch, { ...escalationInput, reason: 'ruling_posted' })

    expect(second.escalationId).toBe(`${escalationInput.escalationId}-2`)
    expect(second.reason).toBe('ruling_posted')
    // The FIRST escalation's own content is untouched — still readable at its
    // original key, never clobbered by the second, colliding instance.
    expect(readEscalation(deps, 556, escalationInput.escalationId)).toEqual({ status: 'ok', value: first })
    expect(readEscalation(deps, 556, `${escalationInput.escalationId}-2`)).toEqual({ status: 'ok', value: second })
  })

  it('a THIRD distinct collision at the same key claims the next free suffix', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    writeEscalation(deps, 556, epoch, escalationInput)
    writeEscalation(deps, 556, epoch, { ...escalationInput, reason: 'ruling_posted' })
    const third = writeEscalation(deps, 556, epoch, { ...escalationInput, reason: 'objectives_changed' })

    expect(third.escalationId).toBe(`${escalationInput.escalationId}-3`)
    expect(third.reason).toBe('objectives_changed')
  })
})

describe('consumeResolutionOnce / readResolution (#556, O2)', () => {
  const resolutionInput = {
    escalationId: escalationInput.escalationId,
    decision: 'resume' as const,
    authenticatedBy: 'principal-login',
    authenticatedFrom: '617-1',
    consumedAt: '2026-09-15T00:05:00.000Z'
  }

  it('the FIRST attempt at an escalationId is consumed and read back', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    const outcome = consumeResolutionOnce(deps, 556, epoch, resolutionInput)

    expect(outcome.outcome).toBe('consumed')
    expect(readResolution(deps, 556, escalationInput.escalationId)).toEqual({
      status: 'ok',
      value: outcome.outcome === 'consumed' ? outcome.record : undefined
    })
  })

  it('a SECOND attempt at the SAME escalationId is refused — replay is a storage-level guarantee, not an app-level check', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1
    const first = consumeResolutionOnce(deps, 556, epoch, resolutionInput)
    expect(first.outcome).toBe('consumed')

    // A DIFFERENT decision (cancel, after an earlier resume) targeting the
    // identical escalationId still collides — the escalation is already
    // resolved, regardless of what the second attempt asks for.
    const second = consumeResolutionOnce(deps, 556, epoch, { ...resolutionInput, decision: 'cancel' })

    expect(second.outcome).toBe('already-consumed')
    expect(second.outcome === 'already-consumed' && second.record?.decision).toBe('resume')
  })

  it('is refused (StaleEpochWriteError) once the caller no longer holds the current epoch', () => {
    acquireOwnership(deps, 556, 'run-a')
    acquireOwnership(deps, 556, 'run-b') // takes over

    expect(() => consumeResolutionOnce(deps, 556, 1, resolutionInput)).toThrow(StaleEpochWriteError)
  })

  it('reports absent when nothing was ever consumed for an escalationId', () => {
    expect(readResolution(deps, 556, 'never-written')).toEqual({ status: 'absent' })
  })

  describe('a pause raised again after a consumed resolution', () => {
    it('takes a new escalation id that carries no resolution, and leaves the consumed resolution as it was', () => {
      const acquired = acquireOwnership(deps, 556, 'run-a')
      const epoch = acquired.acquired ? acquired.epoch : -1
      writeEscalation(deps, 556, epoch, escalationInput)
      const consumed = consumeResolutionOnce(deps, 556, epoch, resolutionInput)

      const raisedAgain = writeEscalation(deps, 556, epoch, {
        ...escalationInput,
        recordedAt: '2026-09-15T00:10:00.000Z'
      })

      expect(raisedAgain.escalationId).toBe(`${escalationInput.escalationId}-2`)
      expect(readResolution(deps, 556, raisedAgain.escalationId)).toEqual({ status: 'absent' })
      expect(readResolution(deps, 556, escalationInput.escalationId)).toEqual({
        status: 'ok',
        value: consumed.outcome === 'consumed' ? consumed.record : undefined
      })
      // The first escalation record is the one the resolution was consumed for, unchanged.
      expect(readEscalation(deps, 556, escalationInput.escalationId)).toMatchObject({
        status: 'ok',
        value: { recordedAt: escalationInput.recordedAt }
      })
    })

    it('keeps the id of an identical rerun while its escalation is still unresolved, and moves on once that one is resolved too', () => {
      const acquired = acquireOwnership(deps, 556, 'run-a')
      const epoch = acquired.acquired ? acquired.epoch : -1
      writeEscalation(deps, 556, epoch, escalationInput)
      consumeResolutionOnce(deps, 556, epoch, resolutionInput)
      const second = writeEscalation(deps, 556, epoch, escalationInput)
      const rerun = writeEscalation(deps, 556, epoch, { ...escalationInput, recordedAt: '2026-09-15T00:20:00.000Z' })
      expect(rerun.escalationId).toBe(second.escalationId)

      consumeResolutionOnce(deps, 556, epoch, { ...resolutionInput, escalationId: second.escalationId })
      const third = writeEscalation(deps, 556, epoch, escalationInput)
      expect(third.escalationId).toBe(`${escalationInput.escalationId}-3`)
    })
  })
})

describe('listStartedEffectKeys / markEffectUncertain (#556, O3)', () => {
  it('lists only keys still status "started" — never "verified" or "corrupt"', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1
    writeEffect(deps, 556, epoch, 'still-started', {
      operation: 'pr-comment',
      target: 'pr:1',
      inputVersion: 1,
      payloadDigest: 'a',
      status: 'started',
      recordedAt: clock.toISOString()
    })
    writeEffect(deps, 556, epoch, 'already-verified', {
      operation: 'pr-comment',
      target: 'pr:1',
      inputVersion: 1,
      payloadDigest: 'b',
      status: 'verified',
      url: 'https://example.test/1',
      recordedAt: clock.toISOString()
    })

    expect(listStartedEffectKeys(deps, 556)).toEqual(['still-started'])
  })

  it('lists nothing for a task with no effect records at all', () => {
    expect(listStartedEffectKeys(deps, 9999)).toEqual([])
  })

  it('advances a "started" effect to "uncertain" — a late write against the NEW epoch is then refused', () => {
    const first = acquireOwnership(deps, 556, 'run-a')
    const firstEpoch = first.acquired ? first.epoch : -1
    writeEffect(deps, 556, firstEpoch, 'late-result', {
      operation: 'pr-comment',
      target: 'pr:1',
      inputVersion: 1,
      payloadDigest: 'c',
      status: 'started',
      recordedAt: clock.toISOString()
    })

    // Cancellation acquires a NEW epoch — the same epoch a resolution's own
    // consumption is fenced under — and fences the stale-in-flight write.
    const second = acquireOwnership(deps, 556, 'run-cancel')
    const secondEpoch = second.acquired ? second.epoch : -1
    const marked = markEffectUncertain(deps, 556, secondEpoch, 'late-result')

    expect(marked?.status).toBe('uncertain')
    expect(readEffect(deps, 556, 'late-result')).toEqual({ status: 'ok', value: marked })

    // The late result itself — still trying to complete against the OLD,
    // now-superseded epoch — is refused the instant it tries.
    expect(() =>
      writeEffect(deps, 556, firstEpoch, 'late-result', {
        operation: 'pr-comment',
        target: 'pr:1',
        inputVersion: 1,
        payloadDigest: 'c',
        status: 'verified',
        url: 'https://example.test/late',
        recordedAt: clock.toISOString()
      })
    ).toThrow(StaleEpochWriteError)
  })

  it('is a no-op for a key that is no longer "started"', () => {
    const acquired = acquireOwnership(deps, 556, 'run-a')
    const epoch = acquired.acquired ? acquired.epoch : -1
    writeEffect(deps, 556, epoch, 'already-verified', {
      operation: 'pr-comment',
      target: 'pr:1',
      inputVersion: 1,
      payloadDigest: 'a',
      status: 'verified',
      url: 'https://example.test/1',
      recordedAt: clock.toISOString()
    })

    expect(markEffectUncertain(deps, 556, epoch, 'already-verified')).toBeNull()
    expect(markEffectUncertain(deps, 556, epoch, 'never-written')).toBeNull()
  })
})

describe('directory syncs — a published record name and a created store directory reach disk', () => {
  // The fs wrapper that records directory syncs is process-wide, so the probe
  // runs in a child process and this suite only reads its report.
  const child = Bun.spawnSync(['bun', join(import.meta.dir, 'directory-sync-probe.ts')], {
    stdout: 'pipe',
    stderr: 'pipe'
  })
  const line = child.stdout
    .toString()
    .split('\n')
    .find((l) => l.startsWith('REPORT:'))
  const report = (line ? JSON.parse(line.slice('REPORT:'.length)) : {}) as {
    root: string
    claimSynced: string[]
    runSynced: string[]
    createdSynced: string[]
    existingSynced: string[]
    outsideSynced: string[]
    outsideCreated: boolean
    runError: string | null
    runStatus: string
    runFiles: string[]
    claimError: string | null
    ownershipFiles: string[]
  }

  it('the probe ran to its report', () => {
    expect(line === undefined ? child.stderr.toString() : '').toBe('')
  })

  it('an ownership claim syncs the directory it links into, and a run record the directory it renames into', () => {
    expect(report.claimSynced).toContain(join(report.root, '551', 'control', 'ownership'))
    expect(report.runSynced).toContain(join(report.root, '551', 'control', 'run'))
  })

  it('a directory created inside the root has its parent synced', () => {
    expect(report.createdSynced).toEqual([report.root, join(report.root, 'a')])
  })

  it('an existing directory and a directory outside the root are not synced', () => {
    expect(report.existingSynced).toEqual([])
    expect(report.outsideCreated).toBe(true)
    expect(report.outsideSynced).toEqual([])
  })

  it('a failed directory sync throws from the write and the published record stays in place', () => {
    expect(report.runError).toBe('injected directory sync failure')
    expect(report.runStatus).toBe('ok')
    expect(report.runFiles).toEqual(['run-a.json'])
    expect(report.claimError).toBe('injected directory sync failure')
    expect(report.ownershipFiles).toEqual(['epoch-000001.json', 'epoch-000002.json'])
  })
})

// The task's lock, exercised by real separate processes: one process cannot
// play two actors inside one locked call without waiting on its own lock.
describe('the task lock', () => {
  // The older owner's verified write is paused between its ownership check
  // and its write while a newer owner claims the task and marks every
  // started effect uncertain. Under the lock the claim waits for the
  // verified write, so the mark finds the effect verified and leaves it.
  it('an effect recorded as verified while a newer owner marks started effects uncertain stays verified', async () => {
    const task = 701
    const real = defaultControlStoreDeps(() => dir)
    const first = acquireOwnership(real, task, 'old-owner')
    if (!first.acquired) throw new Error('the first claim must win')

    const verifier = startActor('write-paused', dir, task, String(first.epoch), 'verified')
    await waitForFile(join(dir, `${task}-paused`), verifier)
    const canceller = startActor('claim-and-mark', dir, task, 'canceller')
    const [cancelled] = (await canceller.done) as [{ claim: AcquireResult; marked: string[] }]
    writeFileSync(join(dir, `${task}-go`), '')
    const [written] = (await verifier.done) as [{ paused: boolean; wrote: boolean }]

    expect(written.paused).toBe(true)
    expect(cancelled.claim.acquired).toBe(true)
    const read = readEffectResult(real, task, 'v-0')
    const onDisk = read.status === 'ok' ? read.value.status : read.status
    if (written.wrote) {
      expect(onDisk).toBe('verified')
      expect(cancelled.marked).toEqual([])
    } else {
      expect(onDisk).toBe('uncertain')
      expect(cancelled.marked).toEqual(['v-0'])
    }
  }, 30_000)

  it('a lock left by a process that no longer runs is taken over by exactly one of two waiters, and both then hold it in turn', async () => {
    const task = 711
    const dying = startActor('die-holding', dir, task)
    const [died] = (await dying.done) as [{ pid: number }]
    expect(existsSync(join(dir, String(task), 'control', 'task.lock'))).toBe(true)

    const takers = [startActor('take', dir, task), startActor('take', dir, task)]
    const results = (await Promise.all(takers.map((t) => t.done))).map(
      ([line]) => line as { tookOverFrom: number | null; overlap: boolean }
    )

    expect(results.filter((r) => r.tookOverFrom === died.pid)).toHaveLength(1)
    expect(results.filter((r) => r.tookOverFrom === null)).toHaveLength(1)
    expect(results.every((r) => !r.overlap)).toBe(true)
    expect(existsSync(join(dir, String(task), 'control', 'task.lock'))).toBe(false)
  }, 30_000)

  it('a lock a live process holds past the bound makes the waiting call throw the named error with nothing written', async () => {
    const task = 721
    const real = defaultControlStoreDeps(() => dir)
    const first = acquireOwnership(real, task, 'run-a')
    if (!first.acquired) throw new Error('the first claim must win')

    const holder = startActor('hold', dir, task)
    try {
      expect(await holder.next()).toEqual({ held: true })

      const write = () =>
        writeRun(real, task, first.epoch, { runId: 'run-a', pid: 1, host: 'h', startedAt: clock.toISOString() })
      expect(write).toThrow(TaskLockTimeoutError)
      expect(readRun(real, task, 'run-a')).toEqual({ status: 'absent' })
      expect(readCurrentOwnership(real, task).epoch).toBe(first.epoch)
    } finally {
      holder.child.kill('SIGKILL')
      await holder.done
    }
  }, 30_000)

  it('is released after a refused write, so the next call takes it at once', () => {
    const first = acquireOwnership(deps, 731, 'run-a')
    acquireOwnership(deps, 731, 'run-b')
    const stale = first.acquired ? first.epoch : -1
    expect(() =>
      writeRun(deps, 731, stale, { runId: 'run-a', pid: 1, host: 'h', startedAt: clock.toISOString() })
    ).toThrow(StaleEpochWriteError)
    expect(existsSync(join(dir, '731', 'control', 'task.lock'))).toBe(false)
    expect(acquireOwnership(deps, 731, 'run-c').acquired).toBe(true)
  })
})

// A holder whose pid the system gave to another process. The lock file names
// a pid that is surely live (this test's parent), and the process-start reader
// passed to `acquireTaskLock` stands in for the live one and counts its calls.
describe('the task lock, when its holder pid now belongs to another process', () => {
  const livePid = process.ppid

  function lockPathOf(task: number): string {
    return join(dir, String(task), 'control', 'task.lock')
  }

  function writeLock(task: number, holder: Record<string, unknown>): string {
    const path = lockPathOf(task)
    mkdirSync(join(dir, String(task), 'control'), { recursive: true, mode: 0o700 })
    const raw = JSON.stringify({
      pid: livePid,
      host: hostname(),
      token: `t-${task}`,
      acquiredAt: clock.toISOString(),
      ...holder
    })
    writeFileSync(path, raw)
    return raw
  }

  function countingReader(start: string | null): { read: (pid: number) => string | null; calls: number[] } {
    const calls: number[] = []
    return {
      calls,
      read: (pid) => {
        calls.push(pid)
        return start
      }
    }
  }

  it('a lock naming a live pid with another recorded start is taken over, reading that start once', () => {
    writeLock(741, { processStart: 'ticks:100' })
    const reader = countingReader('ticks:200')
    const hold = acquireTaskLock(deps, 741, { waitMs: 50, readProcessStart: reader.read })
    expect(hold.tookOverFrom?.token).toBe('t-741')
    expect(reader.calls).toEqual([livePid])
    hold.release()
    expect(existsSync(lockPathOf(741))).toBe(false)
  })

  it('a lock naming a live pid with the matching start is never removed: the call throws after the wait, reading the start once', () => {
    const raw = writeLock(742, { processStart: 'ticks:100' })
    const reader = countingReader('ticks:100')
    expect(() => acquireTaskLock(deps, 742, { waitMs: 50, readProcessStart: reader.read })).toThrow(
      TaskLockTimeoutError
    )
    expect(reader.calls).toEqual([livePid])
    expect(readFileSync(lockPathOf(742), 'utf8')).toBe(raw)
  })

  it('a holder with no recorded start and a live pid counts as live, and its start is never read', () => {
    const raw = writeLock(743, {})
    const reader = countingReader('ticks:200')
    expect(() => acquireTaskLock(deps, 743, { waitMs: 50, readProcessStart: reader.read })).toThrow(
      TaskLockTimeoutError
    )
    expect(reader.calls).toEqual([])
    expect(readFileSync(lockPathOf(743), 'utf8')).toBe(raw)
  })

  it('a holder whose recorded start was unreadable counts as live', () => {
    const raw = writeLock(744, { processStart: null })
    const reader = countingReader('ticks:200')
    expect(() => acquireTaskLock(deps, 744, { waitMs: 50, readProcessStart: reader.read })).toThrow(
      TaskLockTimeoutError
    )
    expect(readFileSync(lockPathOf(744), 'utf8')).toBe(raw)
  })

  it('a start that cannot be read now means the holder counts as live, read once for the whole wait', () => {
    const raw = writeLock(745, { processStart: 'ticks:100' })
    const reader = countingReader(null)
    expect(() => acquireTaskLock(deps, 745, { waitMs: 50, readProcessStart: reader.read })).toThrow(
      TaskLockTimeoutError
    )
    expect(reader.calls).toEqual([livePid])
    expect(readFileSync(lockPathOf(745), 'utf8')).toBe(raw)
  })

  it('a start read another way than the recorded one is never compared: the holder counts as live', () => {
    const raw = writeLock(746, { processStart: 'ticks:100' })
    const reader = countingReader('lstart:Mon Nov 30 10:00:00 2026')
    expect(() => acquireTaskLock(deps, 746, { waitMs: 50, readProcessStart: reader.read })).toThrow(
      TaskLockTimeoutError
    )
    expect(readFileSync(lockPathOf(746), 'utf8')).toBe(raw)
  })

  it('a holder on another host counts as live, and its start is never read', () => {
    const raw = writeLock(747, { host: 'another-host', processStart: 'ticks:100' })
    const reader = countingReader('ticks:200')
    expect(() => acquireTaskLock(deps, 747, { waitMs: 50, readProcessStart: reader.read })).toThrow(
      TaskLockTimeoutError
    )
    expect(reader.calls).toEqual([])
    expect(readFileSync(lockPathOf(747), 'utf8')).toBe(raw)
  })

  it('the timeout message names the lock file and how to recover by hand', () => {
    writeLock(748, { processStart: 'ticks:100' })
    let thrown: unknown
    try {
      acquireTaskLock(deps, 748, { waitMs: 20, readProcessStart: () => 'ticks:100' })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(TaskLockTimeoutError)
    const message = (thrown as Error).message
    expect(message).toContain(lockPathOf(748))
    expect(message).toContain(
      `confirm that process ${livePid} on ${hostname()} is not a Vinaya process of task 748, then remove ${lockPathOf(748)}`
    )
    expect((thrown as TaskLockTimeoutError).lockPath).toBe(lockPathOf(748))
  })
})

// A holder that names this process's own pid: either a hold of this process's
// own, or one left by a dead process whose pid this process was given.
describe('the task lock, when its holder pid is the pid of this process', () => {
  function lockPathOf(task: number): string {
    return join(dir, String(task), 'control', 'task.lock')
  }

  function writeLock(task: number, processStart?: string | null): string {
    mkdirSync(join(dir, String(task), 'control'), { recursive: true, mode: 0o700 })
    const raw = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      token: `t-${task}`,
      acquiredAt: clock.toISOString(),
      processStart
    })
    writeFileSync(lockPathOf(task), raw)
    return raw
  }

  it('a lock recording another start, read the same way, is taken over and the hold names the dead holder', () => {
    writeLock(751, 'ticks:100')
    const hold = acquireTaskLock(deps, 751, { waitMs: 50, readProcessStart: () => 'ticks:200' })
    expect(hold.tookOverFrom?.token).toBe('t-751')
    expect(hold.tookOverFrom?.pid).toBe(process.pid)
    hold.release()
    expect(existsSync(lockPathOf(751))).toBe(false)
  })

  const liveCases: [string, number, string | null | undefined, string | null][] = [
    ['an equal start', 752, 'ticks:100', 'ticks:100'],
    ['an absent recorded start', 753, undefined, 'ticks:200'],
    ['a null recorded start', 754, null, 'ticks:200'],
    ['a start that cannot be read now', 755, 'ticks:100', null],
    ['a start read another way', 756, 'ticks:100', 'lstart:Mon Nov 30 10:00:00 2026']
  ]

  for (const [name, task, recorded, now] of liveCases) {
    it(`${name} counts as a live holder: the call throws and the lock file is unchanged`, () => {
      const raw = writeLock(task, recorded)
      expect(() => acquireTaskLock(deps, task, { waitMs: 50, readProcessStart: () => now })).toThrow(
        TaskLockTimeoutError
      )
      expect(readFileSync(lockPathOf(task), 'utf8')).toBe(raw)
    })
  }

  it('a lock this process holds is never taken over by a second request from it', () => {
    const hold = acquireTaskLock(deps, 757)
    const raw = readFileSync(lockPathOf(757), 'utf8')
    expect(() => acquireTaskLock(deps, 757, { waitMs: 50 })).toThrow(TaskLockTimeoutError)
    expect(readFileSync(lockPathOf(757), 'utf8')).toBe(raw)
    hold.release()
  })

  // A sandbox can refuse the program that reads a start; with none read, the holder counts as live.
  it.skipIf(readLiveProcessStart(process.pid) === null)(
    'with no reader passed, a lock recording another start than the one of this process is taken over',
    () => {
      writeLock(758, `${readLiveProcessStart(process.pid)} earlier`)
      const hold = acquireTaskLock(deps, 758, { waitMs: 50 })
      expect(hold.tookOverFrom?.token).toBe('t-758')
      hold.release()
    }
  )
})

// The live reader against real processes. Where `/proc` exists the start must
// be read; elsewhere `ps` may be refused by a sandbox, so a start is checked
// for its form only when one was read.
describe('readLiveProcessStart', () => {
  it('reads one fixed start for a running process, and nothing for a pid no process has', () => {
    const first = readLiveProcessStart(process.pid)
    const second = readLiveProcessStart(process.pid)
    expect(second).toBe(first)
    if (existsSync('/proc/self/stat')) expect(first).toMatch(/^ticks:\d+$/)
    else if (first !== null) expect(first).toMatch(/^lstart:\S/)

    const gone = Bun.spawnSync(['true'])
    expect(gone.exitCode).toBe(0)
    expect(readLiveProcessStart(gone.pid)).toBeNull()
    expect(readLiveProcessStart(0)).toBeNull()
    expect(readLiveProcessStart(-1)).toBeNull()
  })
})
