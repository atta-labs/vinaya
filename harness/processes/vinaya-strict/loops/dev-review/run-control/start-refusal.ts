/**
 * The record of a start (`harness/kernel/log/log.md`): one `log.command.completed` record for a task that was
 * refused before its run existed, or that went on. It names the task and the kind of the refusal from a fixed list,
 * and never a word of the error. A start that went on also carries the task's title, when the start has read it.
 *
 * {@link recordStart} is the only writer of these records. The four places that can refuse a start call it: the
 * `task run` command, the `task_start` tool, the batch before and around that tool, and `batch run`.
 * {@link startRefusalKind} is the only reader of an error's kind.
 */

import { type CommandRecord, type RecordScope, writeCommand } from '@harness/kernel/log/outside-log'
import { randomUUID } from 'node:crypto'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isGitHubConnectionFailure, isGitHubOutageText, isGitHubRateLimitError } from '../driver/round-assess.js'
import { HOST_PAUSED_PHRASE } from './host-pause.js'
import { START_WAITS_PHRASE } from './run-wait.js'
import { TASK_HELD_PHRASE, TASK_HOLD_UNKNOWN_PHRASE } from './task-hold.js'

export const START_REFUSAL_KINDS = [
  'code_host_unanswered',
  'code_host_rate_limit',
  'review_record_stale',
  'review_record_missing',
  'checkout_not_current',
  'stated_fact_stale',
  'task_not_ready',
  'host_paused',
  'task_held',
  'task_running',
  'run_cancelled',
  'program_missing',
  'other'
] as const

export type StartRefusalKind = (typeof START_REFUSAL_KINDS)[number]

export const BUILD_STOP_KINDS = [
  'check_findings',
  'review_findings',
  'person_needed',
  'review_failed',
  'planner_failed',
  'usage_limit',
  'publish_refused',
  'checkout_not_current',
  'approval_held',
  'batch_not_started',
  'other'
] as const

export type BuildStopKind = (typeof BUILD_STOP_KINDS)[number]
export type BuildRecorder = (plan: string, stop: BuildStopKind | null) => void

/** Records the build's own ending independently of any task or batch start it attempted. */
export function recordBuild(
  plan: string,
  stop: BuildStopKind | null,
  write: (record: CommandRecord) => void = writeCommand
): void {
  try {
    write({
      action: 'plan_build',
      target: plan,
      result: stop === null ? 'ok' : 'refused',
      ...(stop === null ? {} : { errorType: stop })
    })
  } catch {
    // The Log has no bearing on the build's result.
  }
}

const TASK_RUNNING =
  /already has a live driver|already has a start coming up|a driver is (?:already|still) running|a driver is running for it|already has a controller recorded|already has a live batch process/
const RUN_CANCELLED = /was cancelled at |resolved as 'cancel'/
const PROGRAM_MISSING =
  /the Engine runner cannot start|\bspawn(?:Sync)? [^\n]*ENOENT\b|Executable not found in \$PATH|posix_spawn [^\n]*ENOENT/
/** A premise as the dispatch render refuses it, and as a brief's own premise check does. */
const STALE_FACT = /\bpremise \d+ binds `|premise-check:/
const CHECKOUT =
  /checkout (?:HEAD `[^`\n]*` is behind|is on |carries uncommitted changes|has local commit)|fast-forward to the remote default branch [^\n]* failed/
const CODE_HOST_UNANSWERED =
  /remote default branch could not be resolved|request to the forge failed|from the forge: |could not fetch Issue #|could not be read, so this start cannot be confirmed|review record could not be read|could not resolve the identity `gh`|could not be read back/
const NOT_READY =
  /the task is not ready to dispatch|brief_render refused|cannot dispatch|write gate refused|dispatch-gate |is not present in tranche|has no Issue|has no resolvable Issue|is closed — only|does not exist — nothing to start|a brief renders only from|names a model that is not a plain model name/

const messageOf = (error: unknown): string => {
  if (typeof error === 'string') return error
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' ? message : ''
}

/**
 * The kind of one refusal. An error that carries its kind (`startRefusalKind`) is taken at its word; any other is
 * read from the sentence the refusing function wrote, and the code host's failures through the readers the loop
 * already has. An error that matches nothing is `other`.
 */
export function startRefusalKind(error: unknown): StartRefusalKind {
  const carried = (error as { startRefusalKind?: unknown } | null)?.startRefusalKind
  if ((START_REFUSAL_KINDS as readonly unknown[]).includes(carried)) return carried as StartRefusalKind

  const message = messageOf(error)
  const asError = error instanceof Error ? error : new Error(message)
  if (message.includes(HOST_PAUSED_PHRASE)) return 'host_paused'
  if (message.includes(TASK_HELD_PHRASE)) return 'task_held'
  if (message.includes(START_WAITS_PHRASE) || TASK_RUNNING.test(message)) return 'task_running'
  if (RUN_CANCELLED.test(message)) return 'run_cancelled'
  const system = asError as Error & { code?: unknown; syscall?: unknown }
  if ((system.code === 'ENOENT' && String(system.syscall).startsWith('spawn')) || PROGRAM_MISSING.test(message))
    return 'program_missing'
  if (isGitHubRateLimitError(asError)) return 'code_host_rate_limit'
  if (message.includes('review record is stale')) return 'review_record_stale'
  if (message.includes('has no review record')) return 'review_record_missing'
  if (STALE_FACT.test(message)) return 'stated_fact_stale'
  if (CHECKOUT.test(message)) return 'checkout_not_current'
  // A readiness refusal quotes the whole check, so it is read before anything the quoted output may mention.
  if (message.includes('the task is not ready to dispatch')) return 'task_not_ready'
  if (
    message.includes(TASK_HOLD_UNKNOWN_PHRASE) ||
    CODE_HOST_UNANSWERED.test(message) ||
    isGitHubConnectionFailure(asError) ||
    isGitHubOutageText(message)
  )
    return 'code_host_unanswered'
  if (NOT_READY.test(message)) return 'task_not_ready'
  return 'other'
}

/** What a record is about: a batch by its name, or a task by whichever of its two addresses are known. */
export type StartSubject =
  | { batch: string }
  | {
      tranche?: string | undefined
      n?: number | string | undefined
      issue?: number | undefined
      /** The task's title, as the start read it; recorded for a start that went on. */
      title?: string | undefined
    }

/** Records one start: `null` for a task that went on, a kind for a refusal. */
export type StartRecorder = (subject: StartSubject, refusal: StartRefusalKind | null) => void

function targetOf(subject: StartSubject): string {
  if ('batch' in subject) return subject.batch
  return [
    subject.tranche === undefined || subject.n === undefined ? null : `task:${subject.tranche}/${subject.n}`,
    subject.issue === undefined ? null : `issue:${subject.issue}`
  ]
    .filter((part) => part !== null)
    .join(' ')
}

/** Names the file a launched command creates once it has recorded its own start. */
export const START_MARK_ENV = 'VINAYA_START_RECORD_MARK'

/**
 * Launches a command that records its own start, and says afterwards whether it did. A command that ended before it
 * reached a record (it crashed, was killed, or never spawned) left none, so the process that launched it records it.
 * `launch` must spawn before it returns: the file's name travels in this process's environment only for that long.
 */
export function launchWithStartMark<T>(launch: () => T): { child: T; recorded: () => boolean } {
  const mark = join(tmpdir(), `vinaya-start-${randomUUID()}`)
  const previous = process.env[START_MARK_ENV]
  process.env[START_MARK_ENV] = mark
  let child: T
  try {
    child = launch()
  } finally {
    if (previous === undefined) delete process.env[START_MARK_ENV]
    else process.env[START_MARK_ENV] = previous
  }
  return {
    child,
    recorded: () => {
      const found = existsSync(mark)
      rmSync(mark, { force: true })
      return found
    }
  }
}

/** Tells the process that launched this one, if any waits to hear it, that the start has its record. */
function leaveStartMark(): void {
  const mark = process.env[START_MARK_ENV]
  if (!mark) return
  // Taken once: a process this one starts later must not answer for it.
  delete process.env[START_MARK_ENV]
  try {
    writeFileSync(mark, '', { flag: 'wx', mode: 0o600 })
  } catch {
    // Unwritten, the launcher records the start too: one record too many, never a changed start.
  }
}

/** Writes the record of one start. A Log that cannot be written changes nothing about the start. */
export function recordStart(
  subject: StartSubject,
  refusal: StartRefusalKind | null,
  write: (record: CommandRecord, scope?: RecordScope) => void = writeCommand
): void {
  leaveStartMark()
  try {
    write(
      {
        action: 'batch' in subject ? 'batch_start' : 'task_start',
        target: targetOf(subject),
        result: refusal === null ? 'ok' : 'refused',
        ...(refusal === null ? {} : { errorType: refusal })
      },
      'batch' in subject || subject.issue === undefined
        ? undefined
        : { task: subject.issue, ...(refusal === null && subject.title ? { title: subject.title } : {}) }
    )
  } catch {
    // The start goes on, or stays refused, exactly as it would have.
  }
}

const RECORDED = Symbol.for('vinaya.start-refusal.recorded')

/** Marks a thrown error whose refusal already has its record, so the caller that catches it writes none. */
export function markStartRecorded<T>(error: T): T {
  if (typeof error === 'object' && error !== null) Object.defineProperty(error, RECORDED, { value: true })
  return error
}

export function startAlreadyRecorded(error: unknown): boolean {
  return typeof error === 'object' && error !== null && RECORDED in error
}
