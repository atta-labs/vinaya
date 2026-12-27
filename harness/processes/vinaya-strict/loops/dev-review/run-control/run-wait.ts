import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths.js'
import { loopLogPathFor, appendDriverLine } from '@harness/kernel/log/client/loop-log'
import { getProcessSnapshot, matchesCapturedIdentity, type ProcessSnapshot } from '../dispatch/dispatch.js'
import { isDriverPidAlive, readDriverLock } from '../driver/pause-resume.js'
import {
  createRoomReaders,
  describeShortages,
  judgeRoom,
  type RoomReaders,
  readRoom,
  type Shortage,
  unreadRoomLines
} from './free-space.js'

// What a live run is waiting for, as one small record in the task's control directory: the run writes it while it
// waits and removes it when the wait ends, and `task status` reads it. Writing and reading never throw, so a record
// that cannot be written or read never stops the run or the status.

/** The record's own file name. */
export const RUN_WAIT_FILENAME = 'run-wait.json'

/** How often a waiting run writes its record again. */
export const RUN_WAIT_REWRITE_MS = 60_000

/** Why a run waits: a round's tests for memory, or a start for room on the computer. */
export type RunWaitReason = 'memory' | 'room'

type RunWaitBase = {
  schemaVersion: 1
  /** When the wait began, as an ISO time. */
  since: string
  /** The waiting run's process. */
  pid: number
}

/** A round's tests waiting for memory. The driver lock must name its process for the record to count. */
export type MemoryRunWait = RunWaitBase & { reason: 'memory'; availableBytes: number; neededBytes: number }

/** A start waiting for room. It counts while the very process it names lives, with no driver lock. */
export type RoomRunWait = RunWaitBase & {
  reason: 'room'
  short: Shortage[]
  childStartedAt: string | null
  childCommand: string | null
}

export type RunWait = MemoryRunWait | RoomRunWait

export function runWaitPath(root: string, task: number): string {
  return runPath(root, task, { area: 'control', file: RUN_WAIT_FILENAME })
}

/** Whether `value` is a time exactly as the writer writes it: a status reader prints it as it is. */
function isIsoTime(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const at = Date.parse(value)
  return !Number.isNaN(at) && new Date(at).toISOString() === value
}

function isShortage(value: unknown): boolean {
  const short = value as Partial<Shortage> | null
  return (
    (short?.amount === 'memory' || (short?.amount === 'disk' && typeof short.folder === 'string')) &&
    Number.isFinite(short.availableBytes) &&
    Number.isFinite(short.neededBytes)
  )
}

const isTextOrNull = (value: unknown): boolean => value === null || typeof value === 'string'

export function readRunWait(root: string, task: number): RunWait | null {
  try {
    const value = JSON.parse(readFileSync(runWaitPath(root, task), 'utf8')) as Record<string, unknown> | null
    if (value?.schemaVersion !== 1 || !isIsoTime(value.since) || !Number.isInteger(value.pid)) return null
    const valid =
      value.reason === 'memory'
        ? Number.isFinite(value.availableBytes) && Number.isFinite(value.neededBytes)
        : value.reason === 'room' &&
          Array.isArray(value.short) &&
          value.short.length > 0 &&
          value.short.every(isShortage) &&
          isTextOrNull(value.childStartedAt) &&
          isTextOrNull(value.childCommand)
    return valid ? (value as unknown as RunWait) : null
  } catch {
    return null
  }
}

/** How a record's process is checked, replaceable for a test. */
export type ProcessChecks = {
  isPidAlive?: (pid: number) => boolean
  snapshotOf?: (pid: number) => ProcessSnapshot | null
}

/** Whether the process a waiting start's record names still lives, and is not another one given the same number. */
export function roomWaitIsLive(wait: RoomRunWait, checks: ProcessChecks = {}): boolean {
  if (!(checks.isPidAlive ?? isDriverPidAlive)(wait.pid)) return false
  if (wait.childStartedAt === null && wait.childCommand === null) return true
  const snapshot = (checks.snapshotOf ?? getProcessSnapshot)(wait.pid)
  return snapshot !== null && matchesCapturedIdentity(wait, snapshot)
}

/** The task's start that waits for room now, or null. The record alone decides: a waiting start holds no lock. */
export function liveRoomWait(root: string, task: number, checks: ProcessChecks = {}): RoomRunWait | null {
  const wait = readRunWait(root, task)
  return wait?.reason === 'room' && roomWaitIsLive(wait, checks) ? wait : null
}

/** The words every refusal of a second start carries. */
export const START_WAITS_PHRASE = 'already waits for room'

export function roomWaitRefusalText(task: number, wait: Pick<RoomRunWait, 'pid'>): string {
  return `task ${task}'s start ${START_WAITS_PHRASE} (process ${wait.pid}); it goes on by itself once there is room, and ending that process stops the wait`
}

function writeRunWait(root: string, task: number, record: RunWait): void {
  const path = runWaitPath(root, task)
  ensureRunDir(dirname(path), root)
  const temporary = `${path}.${record.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  renameSync(temporary, path)
}

export function formatGiB(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
}

/** The words a status reader adds to a running run's state. */
export function describeRunWait(wait: RunWait): string {
  if (wait.reason === 'room') {
    return `waiting for room since ${wait.since}: ${describeShortages(wait.short)}; process ${wait.pid} (end it to stop the wait)`
  }
  return `waiting for ${wait.reason} since ${wait.since}: ${formatGiB(wait.availableBytes)} available, ${formatGiB(wait.neededBytes)} needed`
}

/**
 * The record of one run's waits. `note` is called at every look: the first of a wait fixes its start and writes, and
 * later ones write at most once a minute. `clear` ends the wait and removes the record.
 */
export function runWaitWriter(options: { root: string; task: number; now?: () => number; pid?: number }): {
  note: (wait: Pick<MemoryRunWait, 'reason' | 'availableBytes' | 'neededBytes'>) => void
  clear: () => void
} {
  const now = options.now ?? (() => Date.now())
  const pid = options.pid ?? process.pid
  let since: number | null = null
  let writtenAt = 0
  return {
    note: (wait) => {
      const at = now()
      if (since !== null && at - writtenAt < RUN_WAIT_REWRITE_MS) return
      since ??= at
      writtenAt = at
      try {
        writeRunWait(options.root, options.task, {
          schemaVersion: 1,
          ...wait,
          since: new Date(since).toISOString(),
          pid
        })
      } catch {
        // Status says nothing about the wait; the run waits as it would.
      }
    },
    clear: () => {
      if (since === null) return
      since = null
      try {
        rmSync(runWaitPath(options.root, options.task), { force: true })
      } catch {
        // A record left behind stops counting once this process ends.
      }
    }
  }
}

/** How long a guard may be held before it counts as left behind by a process that ended. */
const GUARD_STALE_MS = 10_000
const GUARD_TRIES = 40
const GUARD_PAUSE_MS = 50

const pauseSync = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Runs `write` while no other process runs its own for this record. Throws when the guard cannot be taken. */
function underGuard<T>(root: string, task: number, write: () => T): T {
  const guard = `${runWaitPath(root, task)}.guard`
  ensureRunDir(dirname(guard), root)
  for (let tries = 0; ; tries += 1) {
    try {
      mkdirSync(guard)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || tries >= GUARD_TRIES) throw error
      try {
        if (Date.now() - statSync(guard).mtimeMs > GUARD_STALE_MS) rmdirSync(guard)
      } catch {
        // Gone meanwhile: the next try takes it.
      }
      pauseSync(GUARD_PAUSE_MS)
    }
  }
  try {
    return write()
  } finally {
    rmdirSync(guard)
  }
}

type RoomClaim = { held: RunWait } | { held: null; note: (short: Shortage[]) => void; clear: () => void }

/**
 * The record of one waiting start, created only when no living process holds one, so of two starts in the same moment
 * one gets it. A record that cannot be written never stops the wait; status then says nothing about it.
 */
function claimRoomWait(root: string, task: number, short: Shortage[], now: () => number, pid: number): RoomClaim {
  const snapshot = getProcessSnapshot(pid)
  const since = now()
  let writtenAt = since
  const record = (latest: Shortage[]): RoomRunWait => ({
    schemaVersion: 1,
    reason: 'room',
    since: new Date(since).toISOString(),
    short: latest,
    pid,
    childStartedAt: snapshot?.startedAt ?? null,
    childCommand: snapshot?.command ?? null
  })
  try {
    const held = underGuard(root, task, () => {
      const present = readRunWait(root, task)
      const living =
        present !== null &&
        present.pid !== pid &&
        (present.reason === 'room' ? roomWaitIsLive(present) : isDriverPidAlive(present.pid))
      if (living) return present
      writeRunWait(root, task, record(short))
      return null
    })
    if (held !== null) return { held }
  } catch {
    // Unwritable: the start waits as it would.
  }
  return {
    held: null,
    note: (latest) => {
      if (now() - writtenAt < RUN_WAIT_REWRITE_MS) return
      writtenAt = now()
      try {
        writeRunWait(root, task, record(latest))
      } catch {
        // The record keeps the earlier numbers.
      }
    },
    clear: () => {
      try {
        if (readRunWait(root, task)?.pid === pid) rmSync(runWaitPath(root, task), { force: true })
      } catch {
        // A record left behind stops counting once this process ends.
      }
    }
  }
}

/** How often a waiting start looks again. */
export const ROOM_LOOK_MS = 30_000

/** What a start by hand reads and writes while it waits for room. A runner built without one makes no check. */
export type RoomGate = {
  readers: (folders: string[]) => RoomReaders
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** Writes one line on the terminal. */
  say?: (line: string) => void
  /** Calls `stop` when the person stops the run; returns what takes that back. */
  onStop?: (stop: () => void) => () => void
}

export const liveRoomGate: RoomGate = { readers: (folders) => createRoomReaders(folders) }

/**
 * Holds a start by hand until the computer has room for it, before the run takes the task. Answers whether it waited,
 * so the caller reads again what it checked before. A second start of a task that waits is refused. A task whose run
 * is live does not wait: its start is refused by the run's own reservation.
 */
export async function waitForRoomToStart(input: {
  root: string
  task: number
  repoRoot: string
  gate: RoomGate
}): Promise<boolean> {
  const { root, task, gate } = input
  const lock = readDriverLock(root, task)
  if (lock && isDriverPidAlive(lock.pid)) return false
  const refuse = (wait: RunWait): never => {
    throw new Error(`run-engine: ${roomWaitRefusalText(task, wait)}`)
  }
  const other = liveRoomWait(root, task)
  if (other !== null && other.pid !== process.pid) return refuse(other)

  const say = gate.say ?? ((line: string) => void process.stderr.write(`${line}\n`))
  const tell = (line: string): void => {
    say(`run-engine: ${line}`)
    try {
      appendDriverLine(loopLogPathFor(null, task, root), line, 'done')
    } catch {
      // Narration is never a reason to fail the start.
    }
  }
  const readers = gate.readers([input.repoRoot, root])
  const told = new Set<string>()
  const look = async (): Promise<Shortage[]> => {
    const reading = await readRoom(readers)
    for (const line of unreadRoomLines(reading)) {
      if (told.has(line)) continue
      told.add(line)
      tell(line)
    }
    return judgeRoom(reading)
  }

  let short = await look()
  if (short.length === 0) return false
  const claim = claimRoomWait(root, task, short, gate.now ?? (() => Date.now()), process.pid)
  if (claim.held !== null) return refuse(claim.held)

  let stopped = false
  let wake = (): void => {}
  const release = gate.onStop?.(() => {
    stopped = true
    wake()
  })
  const sleep =
    gate.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      }))
  const halt = (): void => {
    if (stopped) throw new Error(`run-engine: the wait of task ${task} for room was stopped; nothing was started`)
  }
  try {
    tell(
      `task ${task} waits for room before it starts: ${describeShortages(short)}; process ${process.pid} (end it to stop the wait)`
    )
    while (short.length > 0) {
      claim.note(short)
      await sleep(ROOM_LOOK_MS)
      halt()
      short = await look()
      // A stop that arrived during the reading ends the wait too, also when there is room now.
      halt()
    }
    tell(`task ${task} goes on: there is room to start it`)
    return true
  } finally {
    release?.()
    claim.clear()
  }
}
