/**
 * Records an eval run before its first try and, at the end, lets fixed rules
 * decide whether it counts. It starts no agent and spends nothing: a session
 * starts the tries with the Harbor, whole-loop, tool-selection and
 * source-citation programs.
 *
 * `start` writes the run's record, one file named `run` in the run's folder.
 * `finish` reads every try under `harbor/`, `whole-loop/`, `tools/` and
 * `citation/` there, gives each the ending its own files show, and either leaves one file in the hand-over
 * folder or keeps the run local, with one reason in the folder's `log`. No
 * reason and no handed-over file holds text of a case, a check or an agent.
 */

import { installProcess } from '@harness/kernel/dev-process-socket/contract/install-process'
import { vinayaProcessIntegration } from '../integration/process/process-integration'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import type { SavedTry, TriesFile, TriesSuite } from '../executing/evals/tool-selection-suite'
import { detectUsageLimit } from '../loops/dev-review/dispatch/dispatch'
import { AGENT_RECORD_FILE, AGENT_USAGE_FILE } from './harbor-grade'
import { STREAM_FILE } from './harbor-trial'
import type { TrialEnding, WholeLoopResult } from './whole-loop'

/** The record of a run, in the run's folder. */
export const RECORD_FILE = 'run'
/** One line for each `finish`, in the run's folder. */
export const LOG_FILE = 'log'
/** Where Harbor writes its jobs, in the run's folder. */
export const HARBOR_FOLDER = 'harbor'
/** Where whole-loop results lie, in the run's folder. */
export const WHOLE_LOOP_FOLDER = 'whole-loop'
/** Where the tries files of the tool-selection and source-citation programs lie, in the run's folder. */
export const TRIES_FOLDERS = ['tools', 'citation'] as const satisfies readonly TriesSuite[]

/** Harbor's exception for a job that was cancelled. */
const HARBOR_CANCELLED = 'CancelledError'
/** Harbor's exception for its agent time limit. */
const HARBOR_AGENT_TIMEOUT = 'AgentTimeoutError'

/** The exit codes: the run counted, it stays local, or the command was refused. */
export const EXIT_COUNTED = 0
export const EXIT_REFUSED = 2
export const EXIT_LOCAL = 3

const REPOSITORY_ROOT = resolve(import.meta.dir, '..', '..', '..', '..')

const SCORINGS = ['passed', 'blocked', 'named'] as const
const KINDS = ['planted', 'real', 'clean', 'task'] as const
/** A name a run, a set or a case may have: it names a file and is published. */
const ID = /^[a-z0-9][a-z0-9-]*$/
/** An exact Claude model id: a family and its version, with or without the date of its release. */
const CLAUDE_MODEL = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/

export interface RecordedCase {
  id: string
  kind: (typeof KINDS)[number]
  tries: number
}

export interface RunRecord {
  schemaVersion: 1
  id: string
  set: string
  /** The SHA-256 of the set file's bytes. */
  setDigest: string
  scoring: 'passed' | 'blocked'
  model: string
  commit: string
  startedAt: string
  repeats: boolean
  cases: RecordedCase[]
}

export interface EvalRunDeps {
  /** The Vinaya checkout whose commit a run records. */
  checkoutRoot: string
  now: () => number
}

const PRODUCTION_DEPS: EvalRunDeps = { checkoutRoot: REPOSITORY_ROOT, now: Date.now }

/** A `start` that writes nothing, or a command that could not be run. */
export class EvalRunRefused extends Error {}

/** Why a run stays local: a sentence that names folders and case ids, never anything a case or an agent wrote. */
export class Local extends Error {}

const refuse = (reason: string): never => {
  throw new EvalRunRefused(reason)
}
const local = (reason: string): never => {
  throw new Local(reason)
}

type Json = Record<string, unknown>

const object = (value: unknown): Json | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null

/** The object a JSON file holds; `undefined` when there is no file, `null` when it holds no object. */
function readObject(path: string): Json | null | undefined {
  if (!existsSync(path)) return undefined
  try {
    return object(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** `claude-sonnet-5-6` as `Claude Sonnet 5.6`; `null` for anything that is not an exact Claude model id. */
export function modelName(model: string): string | null {
  const [, family, major, minor] = CLAUDE_MODEL.exec(model) ?? []
  if (family === undefined) return null
  const version = minor === undefined ? major : `${major}.${minor}`
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${version}`
}

// ── start ───────────────────────────────────────────────────────────────────

interface EvalSetFile {
  id: string
  scoring: 'passed' | 'blocked'
  digest: string
  cases: Pick<RecordedCase, 'id' | 'kind'>[]
}

/** The set file's fields a run needs; every other field is ignored. */
function readSet(path: string): EvalSetFile {
  let bytes: Buffer
  let set: Json | null
  try {
    bytes = readFileSync(path)
    set = object(JSON.parse(bytes.toString('utf8')))
  } catch {
    return refuse(`the set file ${path} cannot be read as JSON`)
  }
  if (set === null) return refuse('the set file holds no object')
  const id = set.id
  if (typeof id !== 'string' || !ID.test(id)) return refuse('the set needs an "id" made of a-z, 0-9 and -')
  if (set.public !== true) return refuse(`the set ${id} is not public`)
  if (set.scoring === 'named') return refuse(`the set ${id} counts named bugs, which needs a judge`)
  if (set.scoring !== 'passed' && set.scoring !== 'blocked')
    return refuse(`the set ${id} needs a "scoring" of ${SCORINGS.join(', ')}`)
  if (!Array.isArray(set.cases) || set.cases.length === 0) return refuse(`the set ${id} has no cases of its own`)
  const cases = set.cases.map((entry) => {
    const item = object(entry)
    const kind = KINDS.find((known) => known === item?.kind)
    if (typeof item?.id !== 'string' || !ID.test(item.id) || kind === undefined)
      return refuse(`each case of the set ${id} needs an "id" and a "kind" of ${KINDS.join(', ')}`)
    return { id: item.id, kind }
  })
  if (new Set(cases.map((c) => c.id)).size !== cases.length) return refuse(`the set ${id} has a case twice`)
  return { id, scoring: set.scoring, digest: sha256(bytes), cases }
}

/** A git command's output in `root`, free of any repository a calling hook names; `null` when it fails. */
function gitOutput(root: string, args: readonly string[], stdin?: number): string | null {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const ran = spawnSync('git', args, {
    cwd: root,
    env,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: [stdin ?? 'ignore', 'pipe', 'pipe']
  })
  return ran.status === 0 ? ran.stdout.trim() : null
}

/** The commit of a checkout that holds no uncommitted file. */
function cleanCommit(root: string): string {
  const status = gitOutput(root, ['status', '--porcelain', '--untracked-files=all'])
  const commit = gitOutput(root, ['rev-parse', '--verify', 'HEAD^{commit}'])
  if (status === null || commit === null) return refuse('the Vinaya checkout cannot be read')
  if (status !== '') return refuse('the Vinaya checkout holds uncommitted files')
  return commit
}

export interface StartOptions {
  folder: string
  set: string
  id: string
  model: string
  tries: number
  /** The planned cases; every case of the set when none is named. */
  cases: readonly string[]
  repeats: boolean
}

/** Writes the record of a run. Every refusal comes before the first write, and an existing record is never touched. */
export function startRun(options: StartOptions, deps: EvalRunDeps = PRODUCTION_DEPS): RunRecord {
  if (!ID.test(options.id)) refuse('the run id must be made of a-z, 0-9 and -')
  if (modelName(options.model) === null) refuse(`${options.model} is not an exact Claude model id`)
  if (!Number.isSafeInteger(options.tries) || options.tries < 1) refuse('--tries must be a positive whole number')
  const set = readSet(options.set)
  const stray = options.cases.find((id) => !set.cases.some((c) => c.id === id))
  if (stray !== undefined) refuse(`the set ${set.id} has no case ${stray}`)
  if (new Set(options.cases).size !== options.cases.length) refuse('a case is named twice')
  const record: RunRecord = {
    schemaVersion: 1,
    id: options.id,
    set: set.id,
    setDigest: set.digest,
    scoring: set.scoring,
    model: options.model,
    commit: cleanCommit(deps.checkoutRoot),
    startedAt: new Date(deps.now()).toISOString(),
    repeats: options.repeats,
    cases: set.cases
      .filter((c) => options.cases.length === 0 || options.cases.includes(c.id))
      .map(({ id, kind }) => ({ id, kind, tries: options.tries }))
  }
  mkdirSync(options.folder, { recursive: true })
  try {
    writeFileSync(join(options.folder, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    refuse(`${options.folder} already holds the record of a run`)
  }
  return record
}

// ── the tries ───────────────────────────────────────────────────────────────

/** One try as its own files show it. */
export interface Try {
  caseId: string
  ending: TrialEnding
  /** Whether a finished try was right. */
  right: boolean
  /** The output tokens of a try that finished or ran out of time; `null` when it does not say. */
  outputTokens: number | null
}

/** What a try must match to count. */
export interface Planned {
  record: RunRecord
  /** When the record was written. */
  since: number
}

function checkTry(planned: Planned, name: string, facts: { caseId: unknown; model: unknown; start: number }): string {
  const { caseId, model, start } = facts
  const found = planned.record.cases.find((c) => c.id === caseId)
  if (found === undefined) return local(`the try ${name} is of a case that was not planned`)
  if (model !== planned.record.model) return local(`the try ${name} ran another model than the recorded one`)
  if (!Number.isFinite(start)) return local(`the try ${name} shows no start time`)
  if (start < planned.since) return local(`the try ${name} started before the run was recorded`)
  return found.id
}

/** The folders, or the files, a folder of the run holds, by name; links are followed. */
function entries(folder: string, want: 'folders' | 'all'): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((name) => name !== '.DS_Store')
    .filter((name) => want === 'all' || statSync(join(folder, name)).isDirectory())
    .sort()
}

const exceptionOf = (result: Json | undefined): string | null => {
  const exception = result?.exception_info
  if (exception === null || exception === undefined) return null
  const type = object(exception)?.exception_type
  return typeof type === 'string' ? type : ''
}

/** The output tokens of every model in the last `result` line of the agent's stream; `null` when it does not say. */
export function streamOutputTokens(stream: string): number | null {
  let usage: Json | null = null
  for (const line of stream.split('\n')) {
    if (!line.includes('"result"')) continue
    try {
      const event = object(JSON.parse(line))
      if (event?.type === 'result') usage = object(event.modelUsage)
    } catch {
      // Not a JSON line.
    }
  }
  const counts = Object.values(usage ?? {}).map((model) => object(model)?.outputTokens)
  if (counts.length === 0 || !counts.every((count) => Number.isSafeInteger(count))) return null
  return (counts as number[]).reduce((sum, count) => sum + count, 0)
}

/**
 * The ending a container try's folder shows, the first that fits of `cutOff`,
 * `outOfTime` and `finished`. A folder that shows none keeps the run local:
 * it is never read as a failure.
 */
function containerEnding(
  directory: string,
  name: string,
  result: Json | undefined,
  now: number
): Pick<Try, 'ending' | 'right' | 'outputTokens'> {
  const streamPath = join(directory, 'agent', STREAM_FILE)
  const stream = existsSync(streamPath) ? readFileSync(streamPath, 'utf8') : ''
  const exception = exceptionOf(result)
  if (result === undefined || detectUsageLimit('claude', stream, null, now) !== null || exception === HARBOR_CANCELLED)
    return { ending: 'cutOff', right: false, outputTokens: null }
  const outputTokens = streamOutputTokens(stream)
  const usage = readObject(join(directory, 'agent', AGENT_USAGE_FILE))
  if (usage?.timedOut === true || exception === HARBOR_AGENT_TIMEOUT)
    return { ending: 'outOfTime', right: false, outputTokens }
  const unexplained = () => local(`the try ${name} shows no ending`)
  if (exception !== null || usage === null) return unexplained()
  if (!readObject(join(directory, 'agent', AGENT_RECORD_FILE))) return unexplained()
  const grade = readObject(join(directory, 'verifier', 'grades.json'))
  const verdicts = Object.values(object(grade?.verdicts) ?? {}).map((entry) => object(entry)?.verdict)
  if (verdicts.length === 0 || !verdicts.every((verdict) => verdict === 'pass' || verdict === 'fail'))
    return unexplained()
  if (grade?.reward !== 0 && grade?.reward !== 1) return unexplained()
  return { ending: 'finished', right: grade.reward === 1, outputTokens }
}

/** The archive of Vinaya a job's tries ran, and the first of their starts. */
interface UsedArchive {
  job: string
  path: string
  firstStart: number
}

/** The tries of one Harbor job, and the archives they ran. */
function jobTries(planned: Planned, folder: string, job: string, now: number) {
  const directory = join(folder, HARBOR_FOLDER, job)
  const name = `${HARBOR_FOLDER}/${job}`
  const lock = readObject(join(directory, 'lock.json'))
  const locked = Array.isArray(lock?.trials) ? lock.trials.map(object) : null
  if (!lock || locked === null) return local(`the job ${name} has no readable lock file`)
  const created = Date.parse(String(lock.created_at))
  const remaining = new Map<unknown, number>()
  const archives = new Set<string>()
  for (const entry of locked) {
    const agent = object(entry?.agent)
    const task = object(entry?.task)?.name
    remaining.set(task, (remaining.get(task) ?? 0) + 1)
    if (agent?.model_name !== planned.record.model)
      return local(`the job ${name} names another model than the recorded one`)
    const archive = object(agent.kwargs)?.archive
    if (typeof archive !== 'string') return local(`the job ${name} names no archive of Vinaya`)
    archives.add(archive)
  }
  let firstStart = Number.POSITIVE_INFINITY
  const tries: Try[] = []
  for (const trial of entries(directory, 'folders')) {
    const path = join(directory, trial)
    const tryName = `${name}/${trial}`
    const trialLock = readObject(join(path, 'lock.json'))
    const task = object(trialLock?.task)?.name
    const result = readObject(join(path, 'result.json'))
    if (typeof task !== 'string' || result === null) return local(`the try ${tryName} shows no ending`)
    // A try with no result file started no earlier than its job.
    const start = result === undefined ? created : Date.parse(String(result.started_at))
    const resultModel = object(object(result?.agent_info)?.model_info)?.name
    if (resultModel !== undefined && resultModel !== planned.record.model)
      return local(`the try ${tryName} ran another model than the recorded one`)
    if (result !== undefined && result.task_name !== task) return local(`the try ${tryName} shows no ending`)
    const caseId = checkTry(planned, tryName, { caseId: task, model: object(trialLock?.agent)?.model_name, start })
    tries.push({ caseId, ...containerEnding(path, tryName, result, now) })
    firstStart = Math.min(firstStart, start)
    remaining.set(task, (remaining.get(task) ?? 0) - 1)
  }
  if ([...remaining.values()].some((count) => count !== 0))
    return local(`the job ${name} has not the try folders its lock file lists`)
  const used: UsedArchive[] = tries.length === 0 ? [] : [...archives].map((path) => ({ job: name, path, firstStart }))
  return { tries, used }
}

/**
 * Each archive must lie in the run's folder, hold the recorded commit and not
 * have been written after the first try that used it started.
 */
function checkArchives(planned: Planned, folder: string, used: readonly UsedArchive[]): void {
  const firstStart = new Map<string, number>()
  for (const { path, firstStart: start } of used) firstStart.set(path, Math.min(firstStart.get(path) ?? start, start))
  const root = `${realpathSync(folder)}${sep}`
  for (const { job, path } of used) {
    if (!isAbsolute(path) || !existsSync(path)) local(`the archive of the job ${job} is missing`)
    const real = realpathSync(path)
    if (!real.startsWith(root)) local(`the archive of the job ${job} lies outside the run's folder`)
    const { mtimeMs, ctimeMs } = statSync(real)
    if (Math.max(mtimeMs, ctimeMs) > (firstStart.get(path) as number))
      local(`the archive of the job ${job} was changed after a try that used it started`)
    const file = openSync(real, 'r')
    try {
      if (gitOutput(folder, ['get-tar-commit-id'], file) !== planned.record.commit)
        local(`the archive of the job ${job} is not of the recorded commit`)
    } finally {
      closeSync(file)
    }
  }
}

/** The try a whole-loop result of version 2 records. */
function wholeLoopTry(planned: Planned, folder: string, file: string): Try {
  const name = `${WHOLE_LOOP_FOLDER}/${file}`
  const path = join(folder, WHOLE_LOOP_FOLDER, file)
  const read = statSync(path).isFile() ? readObject(path) : null
  if (!read) return local(`the result ${name} cannot be read`)
  if (read.schemaVersion !== (2 satisfies WholeLoopResult['schemaVersion']))
    return local(`the result ${name} is not of version 2`)
  const result = read as unknown as Partial<WholeLoopResult>
  if (result.split !== 'development') return local(`the result ${name} is not of the development split`)
  const changed = result.checkout?.changed
  // An unfinished result over a clean checkout does not know yet whether the checkout changed.
  if (changed !== false && !(changed === null && result.ending === 'unfinished'))
    return local(`the result ${name} does not show an unchanged checkout`)
  if (result.checkout?.commit !== planned.record.commit) return local(`the result ${name} ran another commit`)
  const caseId = checkTry(planned, name, {
    caseId: result.caseId,
    model: result.model,
    start: Date.parse(String(result.startedAt))
  })
  const unexplained = () => local(`the try ${name} shows no ending`)
  const ending = result.ending
  if (ending !== 'finished' && ending !== 'cutOff' && ending !== 'outOfTime' && ending !== 'unfinished')
    return unexplained()
  if (ending === 'finished') {
    const verdicts = Object.values(object(result.verdicts) ?? {}).map((entry) => object(entry)?.verdict)
    if (verdicts.length === 0 || !verdicts.every((verdict) => verdict === 'pass' || verdict === 'fail'))
      return unexplained()
    if (typeof result.passed !== 'boolean') return unexplained()
  }
  const output = result.tokens?.output
  return {
    caseId,
    ending,
    right: ending === 'finished' && result.passed === true,
    outputTokens: Number.isSafeInteger(output) ? (output as number) : null
  }
}

/** The tries of one file of the tool-selection or the source-citation program. */
function savedTries(planned: Planned, folder: string, suite: TriesSuite, file: string): Try[] {
  const name = `${suite}/${file}`
  const path = join(folder, suite, file)
  const read = statSync(path).isFile() ? readObject(path) : null
  if (!read) return local(`the tries file ${name} cannot be read`)
  if (read.schemaVersion !== (1 satisfies TriesFile['schemaVersion']) || read.suite !== suite)
    return local(`the tries file ${name} is not of version 1 of the ${suite} program`)
  if (read.split !== 'development') return local(`the tries file ${name} is not of the development split`)
  const checkout = object(read.checkout)
  if (checkout?.changed !== false) return local(`the tries file ${name} does not show an unchanged checkout`)
  if (checkout.commit !== planned.record.commit) return local(`the tries file ${name} ran another commit`)
  if (!Array.isArray(read.tries)) return local(`the tries file ${name} cannot be read`)
  return read.tries.map((entry, index) => {
    const tryName = `${name} number ${index + 1}`
    const saved = (object(entry) ?? {}) as Partial<SavedTry>
    const caseId = checkTry(planned, tryName, {
      caseId: saved.caseId,
      model: read.model,
      start: Date.parse(String(saved.startedAt))
    })
    const { ending, right, outputTokens } = saved
    if ((ending !== 'finished' && ending !== 'cutOff' && ending !== 'outOfTime') || typeof right !== 'boolean')
      return local(`the try ${tryName} shows no ending`)
    return {
      caseId,
      ending,
      right: ending === 'finished' && right,
      outputTokens: Number.isSafeInteger(outputTokens) ? (outputTokens as number) : null
    }
  })
}

/** Every try of the run's folder, checked against the record. */
export function readTries(planned: Planned, folder: string, now: number): Try[] {
  const jobs = entries(join(folder, HARBOR_FOLDER), 'folders').map((job) => jobTries(planned, folder, job, now))
  checkArchives(
    planned,
    folder,
    jobs.flatMap((job) => job.used)
  )
  const wholeLoop = entries(join(folder, WHOLE_LOOP_FOLDER), 'all').map((file) => wholeLoopTry(planned, folder, file))
  // A `.tmp` file is what a killed program left beside its tries file, which holds the same tries but the last.
  const saved = TRIES_FOLDERS.flatMap((suite) =>
    entries(join(folder, suite), 'all')
      .filter((file) => !file.endsWith('.tmp'))
      .flatMap((file) => savedTries(planned, folder, suite, file))
  )
  return [...jobs.flatMap((job) => job.tries), ...wholeLoop, ...saved]
}

// ── finish ──────────────────────────────────────────────────────────────────

/** The handed-over file's text, built from these fields alone. */
function runFile(record: RunRecord, tries: readonly Try[]): string {
  let outputTokens: number | null = 0
  const cases = record.cases.map((planned) => {
    const own = tries.filter((t) => t.caseId === planned.id)
    const ended = (ending: TrialEnding) => own.filter((t) => t.ending === ending)
    const finished = ended('finished')
    const outOfTime = ended('outOfTime')
    const counted = finished.length + outOfTime.length
    if (counted !== planned.tries)
      local(`the case ${planned.id} has ${counted} tries that count, not the planned ${planned.tries}`)
    for (const t of [...finished, ...outOfTime])
      outputTokens = outputTokens === null || t.outputTokens === null ? null : outputTokens + t.outputTokens
    const cutOff = ended('cutOff').length
    const right = finished.filter((t) => t.right).length
    const score =
      record.scoring === 'passed'
        ? { passed: right }
        : planned.kind === 'clean'
          ? { falseAlarms: finished.length - right }
          : { blocked: right }
    return [
      planned.id,
      {
        tries: finished.length,
        ...score,
        unfinished: ended('unfinished').length,
        ...(outOfTime.length > 0 ? { outOfTime: outOfTime.length } : {}),
        ...(cutOff > 0 ? { cutOff } : {})
      }
    ] as const
  })
  const file = {
    id: record.id,
    set: record.set,
    counted: true,
    startedAt: record.startedAt,
    model: modelName(record.model),
    commit: record.commit,
    ...(record.repeats ? { repeats: true } : {}),
    outputTokens,
    cases: Object.fromEntries(cases)
  }
  return `${JSON.stringify(file, null, 2)}\n`
}

/** Writes the file beside its place and moves it there only when no file is there. */
function handOver(directory: string, id: string, text: string): void {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, `${id}.json`)
  const staged = `${path}.${process.pid}.tmp`
  writeFileSync(staged, text)
  try {
    // A link, unlike a rename, never replaces a file that is there.
    linkSync(staged, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (readFileSync(path, 'utf8') !== text) local(`another file of the run ${id} is already handed over`)
  } finally {
    rmSync(staged, { force: true })
  }
}

export interface FinishOptions {
  folder: string
  set: string
  handOver: string
}

export type FinishOutcome = { counted: true } | { counted: false; reason: string }

/** Decides whether the run counts, hands its file over when it does, and writes one line to the run's log. */
export function finishRun(options: FinishOptions, deps: EvalRunDeps = PRODUCTION_DEPS): FinishOutcome {
  const recordPath = join(options.folder, RECORD_FILE)
  if (!existsSync(recordPath)) refuse(`${options.folder} holds no record of a run`)
  let outcome: FinishOutcome = { counted: true }
  try {
    const record = readObject(recordPath) as unknown as RunRecord | null
    if (record?.schemaVersion !== 1) return local("the run's record cannot be read")
    if (!existsSync(options.set) || sha256(readFileSync(options.set)) !== record.setDigest)
      local('the set file differs from the one the run was recorded with')
    const planned = { record, since: Date.parse(record.startedAt) }
    handOver(options.handOver, record.id, runFile(record, readTries(planned, options.folder, deps.now())))
  } catch (error) {
    // Another error's message can quote a file it read, so it is never logged.
    const reason = error instanceof Local ? error.message : "the run's files could not be read or handed over"
    outcome = { counted: false, reason }
  } finally {
    const line = outcome.counted ? 'counted' : `local: ${outcome.reason.replace(/\p{Cc}/gu, ' ')}`
    appendFileSync(join(options.folder, LOG_FILE), `${new Date(deps.now()).toISOString()} ${line}\n`)
  }
  return outcome
}

// ── the command ─────────────────────────────────────────────────────────────

export const EVAL_RUN_USAGE =
  'usage: eval-run.ts start --folder <dir> --set <set.json> --id <run id> --model <exact id> --tries <n> [--case <id>]... [--repeats]\n       eval-run.ts finish --folder <dir> --set <set.json> --hand-over <dir>'

/** The flags of a command, each known one with its values; an unknown flag or a flag with no value is refused. */
function flags(argv: readonly string[], valued: readonly string[], bare: readonly string[]): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (let index = 0; index < argv.length; index++) {
    const name = (argv[index] as string).replace(/^--/, '')
    const takesValue = valued.includes(name)
    if (!argv[index]?.startsWith('--') || !(takesValue || bare.includes(name)))
      refuse(`unknown argument ${argv[index]}\n${EVAL_RUN_USAGE}`)
    const value = takesValue ? argv[++index] : ''
    if (value === undefined || value.startsWith('--')) refuse(`--${name} needs a value\n${EVAL_RUN_USAGE}`)
    if (found.has(name) && name !== 'case') refuse(`--${name} is given twice`)
    found.set(name, [...(found.get(name) ?? []), value as string])
  }
  return found
}

/** The command entry: exit 0 when done, 2 on a refusal, 3 when a finished run stays local. */
export function evalRunCommand(argv: readonly string[], deps: EvalRunDeps = PRODUCTION_DEPS): number {
  try {
    const [command, ...rest] = argv
    const valued =
      command === 'start' ? ['folder', 'set', 'id', 'model', 'tries', 'case'] : ['folder', 'set', 'hand-over']
    if (command !== 'start' && command !== 'finish') refuse(EVAL_RUN_USAGE)
    const found = flags(rest, valued, command === 'start' ? ['repeats'] : [])
    const one = (name: string): string => found.get(name)?.[0] ?? refuse(`--${name} is required\n${EVAL_RUN_USAGE}`)
    if (command === 'start') {
      startRun(
        {
          folder: one('folder'),
          set: one('set'),
          id: one('id'),
          model: one('model'),
          tries: Number(one('tries')),
          cases: found.get('case') ?? [],
          repeats: found.has('repeats')
        },
        deps
      )
      return EXIT_COUNTED
    }
    const outcome = finishRun({ folder: one('folder'), set: one('set'), handOver: one('hand-over') }, deps)
    if (outcome.counted) return EXIT_COUNTED
    process.stderr.write(`the run stays local: ${outcome.reason}\n`)
    return EXIT_LOCAL
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return EXIT_REFUSED
  }
}

if (import.meta.main) {
  // An entry point: Log events reach the sink the process factory builds.
  installProcess(vinayaProcessIntegration, ['log'])
  process.exit(evalRunCommand(process.argv.slice(2)))
}
