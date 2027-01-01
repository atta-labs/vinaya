/**
 * The pause of this computer: one record on disk and the command that writes and lifts it. While the record is there no
 * task run starts and Vinaya merges no pull request; a run already going goes on. Every place that starts or merges
 * reads it through {@link readHostPause}.
 *
 * The record sits in the parent of the repository's runtime folder, where the shared test-run lock already is, so one
 * pause covers every repository whose runtime folder lies there. A record that cannot be read is a pause.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths'
import { resolveTrustedPrincipals } from '@harness/workflow/integration/config/compose'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import { DISPATCHED_SESSION_MARKERS, readForgeLogin } from './planner-seat.js'

export const HOST_PAUSE_FILE = 'host-pause.json'

/** The words every refusal and every held task carries. */
export const HOST_PAUSED_PHRASE = 'this computer is paused'

const EVERY_PROJECT = 'This pauses every project on this computer, not only this one.'

const LIFT_HINT =
  'A configured Principal lifts it with `vinaya pause --lift`, with `gh` signed in and their login in "principals" on the default branch.'

export type HostPause =
  | { kind: 'paused'; pausedBy: string; pausedAt: string; reason?: string }
  | { kind: 'unreadable'; path: string }

/** The folder the record of a repository with this runtime folder lies in. */
export function hostPauseFolder(runtimeDir: string = runtimeDirForThisRepo()): string {
  return dirname(runtimeDir)
}

/** The pause in `folder`, or `null` when there is no record. */
export function readHostPause(folder: string = hostPauseFolder()): HostPause | null {
  const path = join(folder, HOST_PAUSE_FILE)
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    const { pausedBy, pausedAt, reason } = value
    if (typeof pausedBy !== 'string' || typeof pausedAt !== 'string') return { kind: 'unreadable', path }
    if (reason !== undefined && typeof reason !== 'string') return { kind: 'unreadable', path }
    return { kind: 'paused', pausedBy, pausedAt, ...(reason ? { reason } : {}) }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : { kind: 'unreadable', path }
  }
}

/** A record's text on one line, with no control or formatting character. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')

/** Who paused this computer, when and why. `clean` is applied to each of the record's own texts. */
export function describeHostPause(pause: HostPause, clean: (text: string) => string = oneLine): string {
  if (pause.kind === 'unreadable') {
    return `${HOST_PAUSED_PHRASE}: its pause record ${clean(pause.path)} cannot be read, so who paused it, when and why are unknown`
  }
  const why = pause.reason === undefined ? 'no reason given' : `reason: ${clean(pause.reason)}`
  return `${HOST_PAUSED_PHRASE} by ${clean(pause.pausedBy)} since ${clean(pause.pausedAt)} (${why})`
}

/** The refusal of a start: who, when, why and how to lift. */
export function hostPauseRefusalText(pause: HostPause): string {
  return `${describeHostPause(pause)}; no task run starts until the pause is lifted. ${LIFT_HINT}`
}

/** Writes the record unless one is there: the first record is kept, and returned. */
export function writeHostPause(
  folder: string,
  record: { pausedBy: string; pausedAt: string; reason?: string | undefined }
): { created: boolean; pause: HostPause } {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(join(folder, HOST_PAUSE_FILE), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    const held = (error as NodeJS.ErrnoException).code === 'EEXIST' ? readHostPause(folder) : null
    if (held === null) throw error
    return { created: false, pause: held }
  }
  return { created: true, pause: readHostPause(folder) as HostPause }
}

export type PauseCommandDeps = {
  folder: () => string
  env: NodeJS.ProcessEnv
  now: () => Date
  /** Who is pausing, read on this computer: pausing needs no network. */
  localAuthor: () => string
  /** The signed-in login, read only to lift. */
  readActor: () => Promise<string | null>
  principals: () => string[]
}

function localAuthor(): string {
  try {
    const name = execFileSync('git', ['config', 'user.name'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    if (name !== '') return name
  } catch {
    // No git identity: the account name below.
  }
  return userInfo().username
}

export const defaultPauseCommandDeps: PauseCommandDeps = {
  folder: () => hostPauseFolder(),
  env: process.env,
  now: () => new Date(),
  localAuthor,
  readActor: () => readForgeLogin(),
  principals: () => resolveTrustedPrincipals()
}

export type PauseCommandInput = { lift: boolean; reason?: string | undefined }

export type PauseCommandResult = { ok: boolean; message: string }

/** `vinaya pause`, with `--reason` or `--lift`. Neither works inside an agent session Vinaya started. */
export async function runPauseCommand(
  input: PauseCommandInput,
  deps: PauseCommandDeps = defaultPauseCommandDeps
): Promise<PauseCommandResult> {
  const marker = DISPATCHED_SESSION_MARKERS.find((name) => (deps.env[name] ?? '') !== '')
  if (marker !== undefined) {
    return {
      ok: false,
      message: `Pausing and lifting a pause are a person's steps and are refused inside an agent session Vinaya started (${marker} is set). Nothing was changed.`
    }
  }
  const folder = deps.folder()
  if (!input.lift) {
    const { created, pause } = writeHostPause(folder, {
      pausedBy: deps.localAuthor(),
      pausedAt: deps.now().toISOString(),
      reason: input.reason?.trim() || undefined
    })
    const lead = created ? 'Paused' : 'Already paused, the first record is kept'
    return { ok: true, message: `${lead}: ${describeHostPause(pause)}. ${EVERY_PROJECT} ${LIFT_HINT}` }
  }
  const held = readHostPause(folder)
  if (held === null) return { ok: true, message: 'This computer is not paused.' }
  const actor = await deps.readActor()
  if (!isPrincipal(actor, deps.principals())) {
    return {
      ok: false,
      message: `Only a configured Principal can lift the pause (${actor ?? 'no forge identity'}); ${describeHostPause(held)}. Nothing was changed.`
    }
  }
  rmSync(join(folder, HOST_PAUSE_FILE), { recursive: true, force: true })
  return { ok: true, message: `The pause is lifted by ${actor}, for every project on this computer.` }
}
