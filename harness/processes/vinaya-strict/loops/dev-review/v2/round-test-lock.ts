import { mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { join } from 'node:path'

// A host-wide counted lock for round-test runs: a fixed number of slots, each a directory taken with an atomic `mkdir`
// under the runtime root (the parent of every repository's own runtime directory), kept alive by a heartbeat file its
// holder touches, and reclaimed from a holder whose process died and whose heartbeat stopped. The slot count comes
// from the host's logical processors and memory: each round runs up to ROUND_TEST_FILE_CONCURRENCY test files at
// once, each in a process of its own, so the test processes of every round holding a slot together never exceed the
// host's logical processors, and each round is budgeted 8 GiB, whichever number of drivers and repositories are
// running. The slot count follows from the memory the host has; a caller that passes a reader of the memory available
// also makes a round wait, holding no slot, while the host is short of it.

/** The first slot's directory name under the runtime root; slot `i > 0` is this name followed by `.<i>`. */
export const ROUND_TEST_LOCK_DIRNAME = 'round-tests.lock'

/**
 * N: how many test files run at once, each in a test process of its own — a review round's test run, and the
 * scheduler's default when `VINAYA_TEST_CONCURRENCY` is unset. One shared constant, so the round's file concurrency
 * and the slot rule that counts its test processes cannot drift apart.
 */
export const ROUND_TEST_FILE_CONCURRENCY = 4

/**
 * The memory one round-test slot is sized for: 8 GiB per round. One round at four files was measured whole — the
 * summed resident memory of its process tree, test runners and the children they start — at 7378 MiB (an earlier
 * run 7964 MiB), because a few tests and their child processes use 2 to 5 GiB each.
 */
export const ROUND_TEST_SLOT_MEMORY_BYTES = 8 * 1024 ** 3

/** The share of its memory a host keeps free beyond what a round's test files use. */
export const ROUND_TEST_MEMORY_RESERVE_SHARE = 0.1

/** The memory one test file of a round is counted with. */
export const ROUND_TEST_FILE_MEMORY_BYTES = 2 * 1024 ** 3

/** The most of its memory a host is ever asked to have available for a round: the limit a small host reaches. */
export const ROUND_TEST_MEMORY_CAP_SHARE = 0.25

/** How long after its slot is taken a round's test files still count against the memory available. */
export const ROUND_TEST_JUST_STARTED_MS = 2 * 60_000

/** How often a round short of memory reads it again. */
export const MEMORY_POLL_MS = 5_000

/** The memory that must be available for a round to take a slot: a tenth plus 2 GiB, at most a quarter. */
export function roundTestMemoryNeeded(totalMemoryBytes: number): number {
  return Math.min(
    totalMemoryBytes * ROUND_TEST_MEMORY_RESERVE_SHARE + ROUND_TEST_FILE_MEMORY_BYTES,
    totalMemoryBytes * ROUND_TEST_MEMORY_CAP_SHARE
  )
}

/** How many test files the memory available allows: one per 2 GiB above a tenth of the total, from one to `most`. */
export function roundTestFilesForMemory(totalMemoryBytes: number, availableBytes: number, most: number): number {
  const spare = availableBytes - totalMemoryBytes * ROUND_TEST_MEMORY_RESERVE_SHARE
  return Math.max(1, Math.min(most, Math.floor(spare / ROUND_TEST_FILE_MEMORY_BYTES)))
}

/**
 * How many round-test runs a host runs at once: one round per N logical processors (N =
 * {@link ROUND_TEST_FILE_CONCURRENCY}), so the rounds' test processes together stay within the host's logical
 * processors, bounded second by memory at one round per 8 GiB, and never fewer than one —
 * max(1, min(floor(processors / N), floor(memory / 8 GiB))). A host with fewer processors than N, or less than
 * 8 GiB, runs one round, whose file concurrency {@link roundTestFileConcurrency} caps.
 */
export function roundTestSlotCount(host: { totalMemoryBytes: number; processors: number }): number {
  const byProcessors = Math.floor(host.processors / ROUND_TEST_FILE_CONCURRENCY)
  const byMemory = Math.floor(host.totalMemoryBytes / ROUND_TEST_SLOT_MEMORY_BYTES)
  return Math.max(1, Math.min(byProcessors, byMemory))
}

/**
 * How many test files one round runs at once on a host: N ({@link ROUND_TEST_FILE_CONCURRENCY}) capped at the host's
 * logical processor count, one on a host with less than one round's 8 GiB, and never fewer than one.
 */
export function roundTestFileConcurrency(host: { totalMemoryBytes: number; processors: number }): number {
  if (host.totalMemoryBytes < ROUND_TEST_SLOT_MEMORY_BYTES) return 1
  return Math.max(1, Math.min(ROUND_TEST_FILE_CONCURRENCY, Math.floor(host.processors)))
}

/** The directory of slot `index` under `rootDir`. */
export function roundTestSlotDir(rootDir: string, index: number): string {
  return join(rootDir, index === 0 ? ROUND_TEST_LOCK_DIRNAME : `${ROUND_TEST_LOCK_DIRNAME}.${index}`)
}

const OWNER_FILE = 'owner.json'
const HEARTBEAT_FILE = 'heartbeat'

/** How often a holder touches its heartbeat. */
export const HEARTBEAT_INTERVAL_MS = 5_000
/** How old a heartbeat must be before its holder may be reclaimed (when its process is gone). */
export const HEARTBEAT_STALE_MS = 30_000
/** A heartbeat this old is dead whatever the holder's pid says (a pid can be reused by another process). */
const HEARTBEAT_ABANDONED_MS = 10 * 60_000
/** How often a waiter looks at the lock again. */
export const LOCK_POLL_MS = 1_000

export type RoundTestLockResult =
  | {
      ok: true
      release: () => void
      slot: number
      slots: number
      /** How many test files the holder's round runs at once, from the same processor reading as the slot count. */
      fileConcurrency: number
      /** How long the caller waited for a busy slot; the wait for memory is not part of it. */
      waitedMs: number
      /** How long the caller waited for memory, over every such wait: its own deadline moves by this much. */
      memoryWaitedMs: number
    }
  | { ok: false; reason: 'timeout' | 'cancel' | 'error'; detail: string }

export interface RoundTestLockOptions {
  /** The runtime root: the parent directory of the repository's runtime directory. */
  rootDir: string
  /** The absolute time, on `now`'s clock, past which the wait gives up. */
  deadlineAt: number
  now?: () => number
  signal?: AbortSignal
  /** Waits `ms`, ending early when `signal` aborts. A test fakes the clock through it. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  heartbeatIntervalMs?: number
  staleMs?: number
  pollMs?: number
  /** Whether a process is alive; the real check when absent. */
  isAlive?: (pid: number) => boolean
  pid?: number
  /** Starts the heartbeat: calls `beat` every `ms`, returns its canceller. A test fakes it. */
  startHeartbeat?: (beat: () => void, ms: number) => () => void
  /** The host's total memory in bytes; the real reading when absent. */
  totalMemory?: () => number
  /** The host's logical processor count; the real reading when absent. */
  processors?: () => number
  /** Called once, when every slot is held and the caller starts to wait. */
  onWait?: (info: { slots: number }) => void
  /**
   * The memory the host can give to new programs, in bytes, or null when that is not known. Absent: the lock makes
   * no memory check.
   */
  availableMemory?: () => number | null | Promise<number | null>
  /** Called at each look that finds too little memory; `started` on the first look of a wait. */
  onMemoryShort?: (info: MemoryShortage & { started: boolean }) => void
  /**
   * Called once when a wait for memory ends and the lock goes on: because there is enough (`known`), or because the
   * memory is no longer known.
   */
  onMemoryWaitEnd?: (info: { waitedMs: number; known: boolean }) => void
  /** Called once when the memory is not known and the slot is taken without a memory check. */
  onMemoryUnknown?: () => void
  /** How often a waiter for memory looks again; `pollMs` when that is given, else `MEMORY_POLL_MS`. */
  memoryPollMs?: number
}

/** What a look that finds too little memory saw. */
export type MemoryShortage = {
  /** The memory available, less what rounds that just started have yet to use. */
  availableBytes: number
  neededBytes: number
}

function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

function realIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function realHeartbeat(beat: () => void, ms: number): () => void {
  const timer = setInterval(beat, ms)
  timer.unref?.()
  return () => clearInterval(timer)
}

function readOwner(lockDir: string): { pid: number; token: string } | null {
  try {
    const value = JSON.parse(readFileSync(join(lockDir, OWNER_FILE), 'utf8')) as { pid?: unknown; token?: unknown }
    return typeof value.pid === 'number' && typeof value.token === 'string'
      ? { pid: value.pid, token: value.token }
      : null
  } catch {
    return null
  }
}

/**
 * The memory the test files of rounds that just started have yet to use: for each live slot taken less than two
 * minutes ago, 2 GiB per file it runs. An owner file without the number of files counts as
 * {@link ROUND_TEST_FILE_CONCURRENCY}; one without the time of taking takes its directory's.
 */
function justStartedBytes(rootDir: string, slots: number, nowMs: number, isDead: (lockDir: string) => boolean): number {
  let bytes = 0
  for (let slot = 0; slot < slots; slot++) {
    const lockDir = roundTestSlotDir(rootDir, slot)
    try {
      let owner: { files?: unknown; takenAt?: unknown } = {}
      try {
        owner = JSON.parse(readFileSync(join(lockDir, OWNER_FILE), 'utf8')) ?? {}
      } catch {
        // A slot being taken has no owner file yet: it counts as one without the fields.
      }
      const takenAt = typeof owner.takenAt === 'number' ? owner.takenAt : statSync(lockDir).mtimeMs
      if (nowMs - takenAt >= ROUND_TEST_JUST_STARTED_MS || isDead(lockDir)) continue
      const files = typeof owner.files === 'number' ? owner.files : ROUND_TEST_FILE_CONCURRENCY
      bytes += files * ROUND_TEST_FILE_MEMORY_BYTES
    } catch {
      // No slot here.
    }
  }
  return bytes
}

/** The last time the holder proved it was alive, in epoch ms; null when the lock directory is gone. */
function lastBeat(lockDir: string): number | null {
  for (const path of [join(lockDir, HEARTBEAT_FILE), lockDir]) {
    try {
      return statSync(path).mtimeMs
    } catch {
      // Try the directory itself: a holder that died between `mkdir` and its first heartbeat.
    }
  }
  return null
}

/** Whether the lock's holder is dead: its heartbeat stopped and its process is gone (or the beat is long abandoned). */
function holderDead(lockDir: string, nowMs: number, staleMs: number, isAlive: (pid: number) => boolean): boolean {
  const beat = lastBeat(lockDir)
  if (beat === null) return false
  const age = nowMs - beat
  if (age <= staleMs) return false
  const owner = readOwner(lockDir)
  return owner === null || !isAlive(owner.pid) || age > HEARTBEAT_ABANDONED_MS
}

/**
 * Takes the first free round-test slot, waiting for one to free up until `deadlineAt`. With a memory reader it first
 * waits, holding no slot and without limit, until the host has {@link roundTestMemoryNeeded} available, moves the
 * deadline by that wait, and lowers the file concurrency to what the memory allows. Returns a `release` that stops
 * the heartbeat and removes the slot's directory (only when it still belongs to this holder), the slot taken, the slot
 * count and how long the wait lasted. Never throws: a failure is `ok: false`.
 */
export async function acquireRoundTestLock(options: RoundTestLockOptions): Promise<RoundTestLockResult> {
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? realSleep
  const isAlive = options.isAlive ?? realIsAlive
  const staleMs = options.staleMs ?? HEARTBEAT_STALE_MS
  const pollMs = options.pollMs ?? LOCK_POLL_MS
  const token = `${options.pid ?? process.pid}-${Math.random().toString(36).slice(2)}-${Date.now()}`
  const startedAt = now()
  let waiting = false
  // The wait for memory: when the present one began, and how long the ended ones lasted.
  let shortSince: number | null = null
  let memoryWaitedMs = 0
  let unknownSaid = false
  try {
    // One reading of the host serves both the slot count and the round's file concurrency.
    const host = {
      totalMemoryBytes: (options.totalMemory ?? totalmem)(),
      processors: (options.processors ?? availableParallelism)()
    }
    const slots = roundTestSlotCount(host)
    const fileConcurrency = roundTestFileConcurrency(host)
    mkdirSync(options.rootDir, { recursive: true, mode: 0o700 })
    for (;;) {
      if (options.signal?.aborted)
        return { ok: false, reason: 'cancel', detail: 'cancelled while waiting for the lock' }
      // The memory changes, so it is read again at every look.
      let files = fileConcurrency
      if (options.availableMemory) {
        let available: number | null
        try {
          available = await options.availableMemory()
        } catch {
          available = null
        }
        if (options.signal?.aborted) continue
        if (available !== null) {
          const pending = justStartedBytes(options.rootDir, slots, now(), (lockDir) =>
            holderDead(lockDir, now(), staleMs, isAlive)
          )
          const shortage = {
            availableBytes: Math.max(0, available - pending),
            neededBytes: roundTestMemoryNeeded(host.totalMemoryBytes)
          }
          if (shortage.availableBytes < shortage.neededBytes) {
            const started = shortSince === null
            shortSince ??= now()
            options.onMemoryShort?.({ ...shortage, started })
            await sleep(options.memoryPollMs ?? options.pollMs ?? MEMORY_POLL_MS, options.signal)
            continue
          }
          files = roundTestFilesForMemory(host.totalMemoryBytes, shortage.availableBytes, fileConcurrency)
        } else if (!unknownSaid) {
          unknownSaid = true
          options.onMemoryUnknown?.()
        }
        if (shortSince !== null) {
          const waitedMs = Math.max(0, now() - shortSince)
          memoryWaitedMs += waitedMs
          shortSince = null
          options.onMemoryWaitEnd?.({ waitedMs, known: available !== null })
        }
      }
      for (let slot = 0; slot < slots; slot++) {
        const lockDir = roundTestSlotDir(options.rootDir, slot)
        try {
          mkdirSync(lockDir, { mode: 0o700 })
          writeFileSync(
            join(lockDir, OWNER_FILE),
            JSON.stringify({ pid: options.pid ?? process.pid, token, files, takenAt: now() })
          )
          writeFileSync(join(lockDir, HEARTBEAT_FILE), String(now()))
          utimesSync(join(lockDir, HEARTBEAT_FILE), new Date(now()), new Date(now()))
          return {
            ok: true,
            release: holdLock(lockDir, token, options),
            slot,
            slots,
            fileConcurrency: files,
            waitedMs: waiting ? Math.max(0, now() - startedAt - memoryWaitedMs) : 0,
            memoryWaitedMs
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
        if (holderDead(lockDir, now(), staleMs, isAlive)) {
          // One reclaimer wins the rename (each slot has its own aside name); a loser's rename fails and it looks again.
          const aside = `${lockDir}.reclaimed-${token}`
          let reclaimed = false
          try {
            renameSync(lockDir, aside)
            reclaimed = true
            rmSync(aside, { recursive: true, force: true })
          } catch {
            // Someone else reclaimed it first, or it cannot be moved: the next pass looks again, after the deadline check.
          }
          // Only a slot this call just emptied is tried again at once; a failed reclaim never loops without a deadline.
          if (reclaimed) slot--
        }
      }
      if (!waiting) {
        waiting = true
        options.onWait?.({ slots })
      }
      const remaining = options.deadlineAt + memoryWaitedMs - now()
      if (remaining <= 0) return { ok: false, reason: 'timeout', detail: 'every slot stayed held until the deadline' }
      await sleep(Math.min(pollMs, remaining), options.signal)
    }
  } catch (error) {
    return { ok: false, reason: 'error', detail: error instanceof Error ? error.message : String(error) }
  }
}

function holdLock(lockDir: string, token: string, options: RoundTestLockOptions): () => void {
  const now = options.now ?? (() => Date.now())
  const beat = () => {
    try {
      const at = new Date(now())
      utimesSync(join(lockDir, HEARTBEAT_FILE), at, at)
    } catch {
      // A beat that cannot be written is a beat missed; the holder is reclaimed only after several.
    }
  }
  const stop = (options.startHeartbeat ?? realHeartbeat)(beat, options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS)
  let released = false
  return () => {
    if (released) return
    released = true
    stop()
    // Only the holder that wrote the lock removes it: a reclaimed lock now belongs to someone else.
    if (readOwner(lockDir)?.token === token) rmSync(lockDir, { recursive: true, force: true })
  }
}
