import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths.js'

// What a live run is waiting for, as one small record in the task's control directory: the run writes it while it
// waits and removes it when the wait ends, and `task status` reads it. Writing and reading never throw, so a record
// that cannot be written or read never stops the run or the status.

/** The record's own file name. */
export const RUN_WAIT_FILENAME = 'run-wait.json'

/** How often a waiting run writes its record again. */
export const RUN_WAIT_REWRITE_MS = 60_000

/** Why a run waits. */
export type RunWaitReason = 'memory'

export type RunWait = {
  schemaVersion: 1
  reason: RunWaitReason
  /** When the wait began, as an ISO time. */
  since: string
  availableBytes: number
  neededBytes: number
  /** The waiting run's process, which the driver lock must name for the record to count. */
  pid: number
}

export function runWaitPath(root: string, task: number): string {
  return runPath(root, task, { area: 'control', file: RUN_WAIT_FILENAME })
}

/** Whether `value` is a time exactly as the writer writes it: a status reader prints it as it is. */
function isIsoTime(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const at = Date.parse(value)
  return !Number.isNaN(at) && new Date(at).toISOString() === value
}

export function readRunWait(root: string, task: number): RunWait | null {
  try {
    const value = JSON.parse(readFileSync(runWaitPath(root, task), 'utf8')) as Partial<RunWait> | null
    return value?.schemaVersion === 1 &&
      value.reason === 'memory' &&
      isIsoTime(value.since) &&
      Number.isFinite(value.availableBytes) &&
      Number.isFinite(value.neededBytes) &&
      Number.isInteger(value.pid)
      ? (value as RunWait)
      : null
  } catch {
    return null
  }
}

export function formatGiB(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
}

/** The words a status reader adds to a running run's state. */
export function describeRunWait(wait: RunWait): string {
  return `waiting for ${wait.reason} since ${wait.since}: ${formatGiB(wait.availableBytes)} available, ${formatGiB(wait.neededBytes)} needed`
}

/**
 * The record of one run's waits. `note` is called at every look: the first of a wait fixes its start and writes, and
 * later ones write at most once a minute. `clear` ends the wait and removes the record.
 */
export function runWaitWriter(options: { root: string; task: number; now?: () => number; pid?: number }): {
  note: (wait: Pick<RunWait, 'reason' | 'availableBytes' | 'neededBytes'>) => void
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
        const path = runWaitPath(options.root, options.task)
        ensureRunDir(dirname(path), options.root)
        const temporary = `${path}.${pid}.tmp`
        const record: RunWait = { schemaVersion: 1, ...wait, since: new Date(since).toISOString(), pid }
        writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 })
        renameSync(temporary, path)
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
