/**
 * One command for a whole eval set: without `--confirm` it shows the plan of a
 * run and starts nothing; with `--confirm <run id>` it records the run, proves
 * each container case without a model, starts the planned tries and finishes
 * the run by the rules of `eval-run.ts`.
 *
 * The confirming option guards against an accident and an old command line. It
 * is not a permission: the Principal's yes for each paid run is given in chat to
 * the session that starts it.
 *
 * The run's folder holds, beside what `eval-run.ts` reads: `plan` (the shown
 * plan), `paid` (a paid program was started), `over` (the run can never go on),
 * `running` (the process that works on the folder), `vinaya.tar`, `tasks/` and
 * `converted` (the container tasks), and `proof/` (the jobs without a model).
 */

import { installProcess } from '@harness/kernel/dev-process-socket/contract/install-process'
import { isUnattendedProcess } from '@harness/kernel/run-paths'
import { vinayaProcessIntegration } from '../integration/process/process-integration'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { loadCaseFile as loadCitationCaseFile } from '../executing/evals/source-citation-suite'
import { loadCaseFile as loadToolCaseFile } from '../executing/evals/tool-selection-suite'
import { DISPATCHED_SESSION_MARKERS } from '../loops/dev-review/run-control/planner-seat'
import {
  EXIT_COUNTED,
  EXIT_LOCAL,
  EXIT_REFUSED,
  finishRun,
  HARBOR_FOLDER,
  Local,
  modelName,
  RECORD_FILE,
  readTries,
  type RunRecord,
  startRun,
  WHOLE_LOOP_FOLDER
} from './eval-run'
import { suiteName } from './harbor-tasks'
import { developmentCases, type GenericSuiteKey } from './suites/generic-suites'

/** The exit code of a run that stopped before every planned try was there. */
export const EXIT_STOPPED = 1

/** How long a shown plan may wait for its first paid try. */
export const PLAN_LIFETIME_MS = 60 * 60 * 1000
/** Harbor jobs that run side by side, at most. */
const JOBS_AT_ONCE = 2
/** How long a program that was told to end may take before it is killed. */
const KILL_GRACE_MS = 10_000

const PLAN_FILE = 'plan'
const PAID_FILE = 'paid'
const OVER_FILE = 'over'
const RUNNING_FILE = 'running'
const ARCHIVE_FILE = 'vinaya.tar'
const TASKS_FOLDER = 'tasks'
const CONVERTED_FILE = 'converted'
const PROOF_FOLDER = 'proof'

/** The variable a container try's agent logs in with. */
const LOGIN_VARIABLE = 'CLAUDE_CODE_OAUTH_TOKEN'
/** Every variable that can carry a login; the proof without a model gets none of them. */
const LOGIN_VARIABLES = [
  LOGIN_VARIABLE,
  'CLAUDE_FORCE_OAUTH',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CODEX_ACCESS_TOKEN',
  'CODEX_API_KEY',
  'OPENAI_API_KEY'
]

// ── the sets and their runners ──────────────────────────────────────────────

/** How a set's cases run. */
type Runner =
  | { kind: 'container'; suites: readonly GenericSuiteKey[] }
  | { kind: 'whole-loop' }
  | { kind: 'whole-suite'; suite: 'tools' | 'citation' }

/** The sets this command runs, by the set's id. Every other set is refused. */
const RUNNERS: Record<string, Runner> = {
  basics: { kind: 'container', suites: ['codeReviewer', 'securityReviewer'] },
  developer: { kind: 'container', suites: ['developer'] },
  tools: { kind: 'whole-suite', suite: 'tools' },
  citation: { kind: 'whole-suite', suite: 'citation' },
  'whole-loop': { kind: 'whole-loop' }
}

const EXECUTING_EVALS = join(import.meta.dir, '..', 'executing', 'evals')

/** The cases a runner has; a program that runs a whole set in one go has its development cases. */
function casesOf(runner: Runner): string[] {
  if (runner.kind === 'container') return runner.suites.flatMap((key) => developmentCases(key).map((entry) => entry.id))
  if (runner.kind === 'whole-loop') return developmentCases('wholeLoop').map((entry) => entry.id)
  const file = runner.suite === 'tools' ? loadToolCaseFile() : loadCitationCaseFile()
  return file.cases.map((entry) => entry.id)
}

/** The suite a container case belongs to, by the name its task folder has. */
function suiteOfCase(runner: Extract<Runner, { kind: 'container' }>, caseId: string): string {
  const key = runner.suites.find((suite) => developmentCases(suite).some((entry) => entry.id === caseId))
  return suiteName(key as GenericSuiteKey)
}

// ── programs ────────────────────────────────────────────────────────────────

export interface Program {
  argv: string[]
  env: NodeJS.ProcessEnv
  cwd: string
}

export interface Running {
  /** The exit code, once the program has ended. */
  exited: Promise<number>
  signal(name: NodeJS.Signals): void
}

export type StartProgram = (program: Program) => Running

/** Starts a program in a process group of its own, so a signal reaches it and what it started, once. */
export const startProgram: StartProgram = ({ argv, env, cwd }) => {
  const child = Bun.spawn(argv, { cwd, env, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit', detached: true })
  return {
    exited: child.exited,
    signal: (name) => {
      try {
        process.kill(-child.pid, name)
      } catch {
        // The group is gone.
      }
    }
  }
}

export interface EvalSetDeps {
  /** The Vinaya checkout whose commit a run records. */
  checkoutRoot: string
  now: () => number
  env: NodeJS.ProcessEnv
  start: StartProgram
  /** Calls `handler` on each interrupt of this command; returns the way to stop. */
  onInterrupt: (handler: (name: NodeJS.Signals) => void) => () => void
  /** How often the tries file of a running program is read. */
  pollMs: number
  print: (line: string) => void
  warn: (line: string) => void
}

const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

const PRODUCTION_DEPS: EvalSetDeps = {
  checkoutRoot: resolve(import.meta.dir, '..', '..', '..', '..'),
  now: Date.now,
  env: process.env,
  start: startProgram,
  onInterrupt: (handler) => {
    for (const name of INTERRUPTS) process.on(name, handler)
    return () => {
      for (const name of INTERRUPTS) process.off(name, handler)
    }
  },
  pollMs: 200,
  print: (line) => void process.stdout.write(`${line}\n`),
  warn: (line) => void process.stderr.write(`${line}\n`)
}

// ── options and plan ────────────────────────────────────────────────────────

export const EVAL_SET_USAGE =
  'usage: eval-set.ts --set <set.json> --model <exact id> --tries <n> --folder <dir> --hand-over <dir> [--sandbox <owner/name>] [--confirm <run id>]'

class Refused extends Error {}
/** A run that stopped: the message says how it goes on. */
class Stopped extends Error {}

const refuse = (reason: string): never => {
  throw new Refused(reason)
}

interface Options {
  set: string
  model: string
  tries: number
  folder: string
  handOver: string
  sandbox: string | null
  confirm: string | null
}

const REQUIRED = ['set', 'model', 'tries', 'folder', 'hand-over'] as const

function parseOptions(argv: readonly string[]): Options {
  const known: readonly string[] = [...REQUIRED, 'sandbox', 'confirm']
  const found = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index] as string
    const name = flag.replace(/^--/, '')
    const value = argv[index + 1]
    if (!flag.startsWith('--') || !known.includes(name)) refuse(`unknown argument ${flag}\n${EVAL_SET_USAGE}`)
    if (value === undefined || value.startsWith('--')) refuse(`--${name} needs a value\n${EVAL_SET_USAGE}`)
    if (found.has(name)) refuse(`--${name} is given twice`)
    found.set(name, value as string)
  }
  const missing = REQUIRED.filter((name) => !found.has(name))
  if (missing.length > 0) refuse(`${EVAL_SET_USAGE}\nmissing: ${missing.map((name) => `--${name}`).join(', ')}`)
  return {
    set: resolve(found.get('set') as string),
    model: found.get('model') as string,
    tries: Number(found.get('tries')),
    folder: resolve(found.get('folder') as string),
    handOver: resolve(found.get('hand-over') as string),
    sandbox: found.get('sandbox') ?? null,
    confirm: found.get('confirm') ?? null
  }
}

interface Plan {
  schemaVersion: 1
  id: string
  shownAt: string
  set: string
  setDigest: string
  model: string
  commit: string
  tries: number
  cases: string[]
  sandbox: string | null
}

const readJson = <T>(path: string): T | null => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

interface Checked {
  runner: Runner
  record: RunRecord
}

/**
 * Every refusal of a set, a model, a checkout and an option, before anything is
 * written to the run's folder. The record is the one `start` would write: it is
 * written to a folder of its own, which is removed at once.
 */
function check(options: Options, id: string, deps: EvalSetDeps): Checked {
  const setId = readJson<{ id?: unknown }>(options.set)?.id
  if (typeof setId !== 'string') return refuse(`the set file ${options.set} cannot be read as a set`)
  const runner = Object.hasOwn(RUNNERS, setId) ? RUNNERS[setId] : undefined
  if (runner === undefined)
    return refuse(`the set ${setId} is not one this command runs (${Object.keys(RUNNERS).join(', ')})`)
  if (runner.kind === 'whole-loop' && options.sandbox === null) refuse(`the set ${setId} needs --sandbox <owner/name>`)
  if (runner.kind !== 'whole-loop' && options.sandbox !== null) refuse(`the set ${setId} takes no --sandbox`)
  const checkout = `${resolve(deps.checkoutRoot)}${sep}`
  if (`${options.folder}${sep}`.startsWith(checkout)) refuse('--folder must lie outside the Vinaya checkout')

  const scratch = mkdtempSync(join(tmpdir(), 'eval-set-'))
  let record: RunRecord
  try {
    record = startRun(
      {
        folder: scratch,
        set: options.set,
        id,
        model: options.model,
        tries: options.tries,
        cases: [],
        repeats: false
      },
      deps
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }

  const has = casesOf(runner)
  const stray = record.cases.find((entry) => !has.includes(entry.id))
  if (stray !== undefined) refuse(`the runner of the set ${setId} has no case ${stray.id}`)
  if (runner.kind === 'whole-suite' && has.some((caseId) => !record.cases.some((entry) => entry.id === caseId)))
    refuse(`the set ${setId} must list every development case of its program, which always runs all of them`)
  return { runner, record }
}

/** The output tokens that earlier runs of this set and model handed over; `null` when none says. */
function earlierTokens(handOver: string, set: string, model: string): number | null {
  if (!existsSync(handOver)) return null
  const counts = readdirSync(handOver)
    .filter((name) => name.endsWith('.json'))
    .map((name) => readJson<{ set?: unknown; model?: unknown; outputTokens?: unknown }>(join(handOver, name)))
    .filter((file) => file?.set === set && file.model === modelName(model))
    .map((file) => file?.outputTokens)
    .filter((count): count is number => Number.isSafeInteger(count))
  return counts.length === 0 ? null : counts.reduce((sum, count) => sum + count, 0)
}

function showPlan(options: Options, deps: EvalSetDeps): number {
  const time = new Date(deps.now())
    .toISOString()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  const set = readJson<{ id?: unknown }>(options.set)?.id
  const base = `${String(set)}-${options.model}-${time}`.replace(/[^a-z0-9-]/g, '-')
  const previous = readJson<Plan>(join(options.folder, PLAN_FILE))?.id
  const id = previous === base ? `${base}-again` : base
  const { record } = check(options, id, deps)
  if (existsSync(join(options.folder, RECORD_FILE)))
    refuse(`${options.folder} holds a run that was started; show a new plan in another folder`)
  const plan: Plan = {
    schemaVersion: 1,
    id,
    shownAt: record.startedAt,
    set: record.set,
    setDigest: record.setDigest,
    model: record.model,
    commit: record.commit,
    tries: options.tries,
    cases: record.cases.map((entry) => entry.id),
    sandbox: options.sandbox
  }
  mkdirSync(options.folder, { recursive: true })
  writeFileSync(join(options.folder, PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`)
  const tokens = earlierTokens(options.handOver, plan.set, plan.model)
  deps.print(`set: ${plan.set}`)
  deps.print(`model: ${plan.model}`)
  deps.print(`commit: ${plan.commit}`)
  deps.print(`paid tries: ${plan.cases.length * plan.tries} (${plan.cases.length} cases, ${plan.tries} each)`)
  deps.print(`output tokens of earlier runs: ${tokens ?? 'not known'}`)
  deps.print(`run id: ${plan.id}`)
  deps.print(`Nothing was started. To start within one hour, give the same command with --confirm ${plan.id}`)
  return EXIT_COUNTED
}

// ── the run ─────────────────────────────────────────────────────────────────

interface Run {
  options: Options
  deps: EvalSetDeps
  runner: Runner
  record: RunRecord
  running: Set<Running>
  interrupted: boolean
}

/** Starts one program, unless the command was interrupted. */
function launch(run: Run, argv: string[], env: NodeJS.ProcessEnv = run.deps.env): Running {
  if (run.interrupted) throw new Stopped('interrupted; give the same command again to go on')
  const running = run.deps.start({ argv, env, cwd: run.deps.checkoutRoot })
  run.running.add(running)
  const done = () => void run.running.delete(running)
  running.exited.then(done, done)
  return running
}

const bunScript = (path: string, args: string[]) => [process.execPath, path, ...args]

/** Marks that a paid program is about to start. */
function markPaid(run: Run): void {
  writeFileSync(join(run.options.folder, PAID_FILE), `${new Date(run.deps.now()).toISOString()}\n`)
}

/**
 * The tries of each case that are still missing. A try the reader calls cut off
 * or unfinished is missing; a try with no ending ends the run for good.
 */
function missingTries(run: Run): string[] {
  const { folder } = run.options
  let tries: ReturnType<typeof readTries>
  try {
    tries = readTries({ record: run.record, since: Date.parse(run.record.startedAt) }, folder, run.deps.now())
  } catch (error) {
    // Another error's message can quote a file it read, so it is never shown.
    const reason = error instanceof Local ? error.message : "the run's files could not be read"
    writeFileSync(join(folder, OVER_FILE), `${reason}\n`)
    return refuse(`the run is over for good: ${reason}`)
  }
  return run.record.cases.flatMap((planned) => {
    const counted = tries.filter(
      (t) => t.caseId === planned.id && (t.ending === 'finished' || t.ending === 'outOfTime')
    ).length
    return Array.from({ length: Math.max(0, planned.tries - counted) }, () => planned.id)
  })
}

/** The first number from 1 whose name is still free. */
function freeNumber(path: (n: number) => string): number {
  let n = 1
  while (existsSync(path(n))) n++
  return n
}

const harborRun = (run: Run, suite: string, caseId: string, jobs: string, job: string) => [
  'harbor',
  'run',
  '--path',
  join(run.options.folder, TASKS_FOLDER, suite),
  '--include-task-name',
  caseId,
  '--n-attempts',
  '1',
  '--jobs-dir',
  jobs,
  '--job-name',
  job
]

/** Converts the container tasks once; the archive is written once and never again. */
async function convert(run: Run): Promise<void> {
  const { folder } = run.options
  if (existsSync(join(folder, CONVERTED_FILE))) return
  const archive = join(folder, ARCHIVE_FILE)
  if (existsSync(archive)) refuse(`the conversion in ${folder} did not finish; show a new plan in another folder`)
  const code = await launch(
    run,
    bunScript(join(import.meta.dir, 'harbor-tasks.ts'), ['--out', join(folder, TASKS_FOLDER), '--archive', archive])
  ).exited
  if (code !== 0) refuse(`the container tasks could not be converted (exit ${code})`)
  writeFileSync(join(folder, CONVERTED_FILE), '')
}

/** Whether every try of a proof job has the reward `1`. */
function proofPassed(job: string): boolean {
  if (!existsSync(job)) return false
  const trials = readdirSync(job, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  return (
    trials.length > 0 &&
    trials.every((trial) => {
      const reward = join(job, trial.name, 'verifier', 'reward.txt')
      return existsSync(reward) && readFileSync(reward, 'utf8').trim() === '1'
    })
  )
}

/** Proves each container case with its known solution and no model, before any paid try. */
async function prove(run: Run, runner: Extract<Runner, { kind: 'container' }>): Promise<void> {
  await convert(run)
  const proofs = join(run.options.folder, PROOF_FOLDER)
  mkdirSync(proofs, { recursive: true })
  const env = Object.fromEntries(Object.entries(run.deps.env).filter(([name]) => !LOGIN_VARIABLES.includes(name)))
  for (const { id } of run.record.cases) {
    const suite = suiteOfCase(runner, id)
    const passed = join(proofs, `${suite}--${id}.passed`)
    if (existsSync(passed)) continue
    const name = (n: number) => `${suite}--${id}--${n}`
    const job = name(freeNumber((n) => join(proofs, name(n))))
    const code = await launch(run, [...harborRun(run, suite, id, proofs, job), '--agent', 'oracle'], env).exited
    if (run.interrupted) throw new Stopped('interrupted; give the same command again to go on')
    if (code !== 0 || !proofPassed(join(proofs, job)))
      refuse(`the case ${id} fails with its known solution (${PROOF_FOLDER}/${job}); no paid try was started`)
    writeFileSync(passed, '')
  }
}

/** Runs the missing container tries, two Harbor jobs at once at most. */
async function containerTries(
  run: Run,
  runner: Extract<Runner, { kind: 'container' }>,
  missing: readonly string[]
): Promise<void> {
  const jobs = join(run.options.folder, HARBOR_FOLDER)
  const pythonPath = [import.meta.dir, run.deps.env.PYTHONPATH].filter(Boolean).join(delimiter)
  const env = { ...run.deps.env, PYTHONPATH: pythonPath }
  markPaid(run)
  // A job's folder appears only once Harbor made it, so the names of this batch are kept too.
  const taken = new Set<string>()
  const started = missing.slice(0, JOBS_AT_ONCE).map((caseId) => {
    const suite = suiteOfCase(runner, caseId)
    const name = (n: number) => `${suite}--${caseId}--${n}`
    let n = freeNumber((k) => join(jobs, name(k)))
    while (taken.has(name(n))) n++
    const job = name(n)
    taken.add(job)
    return launch(
      run,
      [
        ...harborRun(run, suite, caseId, jobs, job),
        '--agent',
        'vinaya_harbor_agent:VinayaAgent',
        '--ak',
        `archive=${join(run.options.folder, ARCHIVE_FILE)}`,
        '--ak',
        'adapter=claude-code',
        '--ak',
        'backend=engine',
        '--model',
        run.record.model
      ],
      env
    )
  })
  await Promise.all(started.map((running) => running.exited))
}

/** Runs one missing whole-loop trial, with a result file and an attempt number of its own. */
async function wholeLoopTry(run: Run, caseId: string): Promise<void> {
  const results = join(run.options.folder, WHOLE_LOOP_FOLDER)
  mkdirSync(results, { recursive: true })
  const result = (n: number) => join(results, `${caseId}-${n}.json`)
  const attempt = freeNumber(result)
  markPaid(run)
  await launch(
    run,
    bunScript(join(import.meta.dir, 'whole-loop.ts'), [
      '--case',
      caseId,
      '--split',
      'development',
      '--backend',
      'engine',
      '--flow',
      'v2',
      '--adapter',
      'claude-code',
      '--attempt',
      String(attempt),
      '--sandbox',
      run.options.sandbox as string,
      '--result',
      result(attempt),
      '--model',
      run.record.model
    ])
  ).exited
}

/** Whether a tries file shows a try that was cut off or has no ending. */
function showsStop(path: string): boolean {
  const tries = readJson<{ tries?: { ending?: unknown }[] }>(path)?.tries
  return Array.isArray(tries) && tries.some((t) => t?.ending !== 'finished' && t?.ending !== 'outOfTime')
}

/**
 * Runs a program that runs its whole set in one go. It goes on after a cut-off
 * try by itself, so its tries file is read while it runs and the program is
 * ended at the first such try.
 */
async function wholeSuite(run: Run, suite: 'tools' | 'citation'): Promise<void> {
  const tries = join(run.options.folder, suite, `${run.record.id}.json`)
  mkdirSync(dirname(tries), { recursive: true })
  const own =
    suite === 'tools'
      ? ['--mode', 'live', '--bootstrap', 'percentile', '--seed', '1', '--resamples', '1000', '--confidence', '0.95']
      : []
  const program = join(EXECUTING_EVALS, suite === 'tools' ? 'tool-selection-suite.ts' : 'source-citation-suite.ts')
  markPaid(run)
  const running = launch(
    run,
    bunScript(program, [
      'run',
      '--split',
      'development',
      ...own,
      '--adapter',
      'claude-code',
      '--trials',
      String(run.options.tries),
      '--claude-model',
      run.record.model,
      '--tries-out',
      tries
    ])
  )
  let ended = false
  const exited = running.exited.then(() => {
    ended = true
  })
  while (!ended) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      exited,
      new Promise<void>((done) => {
        timer = setTimeout(done, run.deps.pollMs)
      })
    ])
    clearTimeout(timer)
    if (!ended && showsStop(tries)) {
      running.signal('SIGTERM')
      const kill = setTimeout(() => running.signal('SIGKILL'), KILL_GRACE_MS)
      await exited
      clearTimeout(kill)
    }
  }
}

/** Starts the missing tries and only those, and stops at the first that does not count. */
async function runTries(run: Run): Promise<void> {
  const { runner, options } = run
  const newPlan = 'this program runs a whole set in one go and cannot start a part of it; it needs a new plan'
  let missing = missingTries(run)
  if (missing.length === 0) return
  if (runner.kind === 'whole-suite') {
    if (existsSync(join(options.folder, PAID_FILE))) refuse(`the run stopped: ${newPlan}`)
    await wholeSuite(run, runner.suite)
    if (missingTries(run).length > 0) throw new Stopped(`the run stopped: ${newPlan}`)
    return
  }
  if (runner.kind === 'container') await prove(run, runner)
  while (missing.length > 0) {
    if (run.interrupted) throw new Stopped('interrupted; give the same command again to go on')
    const size = runner.kind === 'container' ? Math.min(JOBS_AT_ONCE, missing.length) : 1
    if (runner.kind === 'container') await containerTries(run, runner, missing)
    else await wholeLoopTry(run, missing[0] as string)
    const left = missingTries(run)
    if (left.length > missing.length - size)
      throw new Stopped(
        `the run stopped with ${left.length} tries missing: a try was cut off, did not finish or was not started. Give the same command again to run the missing tries`
      )
    missing = left
  }
}

/** Whether a process with this id is running. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Keeps a second command off the folder, so no try is started twice. */
function lock(folder: string): () => void {
  const path = join(folder, RUNNING_FILE)
  if (existsSync(path)) {
    if (alive(Number(readFileSync(path, 'utf8')))) refuse(`another command is working on ${folder}`)
    rmSync(path, { force: true })
  }
  writeFileSync(path, String(process.pid), { flag: 'wx' })
  return () => rmSync(path, { force: true })
}

/** Compares the shown plan with the options and the checkout, and gives the run's record, written once. */
function confirmedRecord(options: Options, deps: EvalSetDeps): Checked {
  const plan = readJson<Plan>(join(options.folder, PLAN_FILE))
  if (plan?.schemaVersion !== 1) return refuse(`${options.folder} holds no shown plan; show the plan first`)
  if (options.confirm !== plan.id) refuse('the id is not the one of the plan shown last; show the plan again')
  const { runner, record } = check(options, plan.id, deps)
  if (record.set !== plan.set || record.setDigest !== plan.setDigest) refuse('the set differs from the shown plan')
  if (record.model !== plan.model) refuse('the model differs from the shown plan')
  if (options.tries !== plan.tries) refuse('the number of tries differs from the shown plan; show a new plan')
  if (record.commit !== plan.commit) refuse('the commit differs from the shown plan')
  if (options.sandbox !== plan.sandbox) refuse('the sandbox differs from the shown plan')
  const over = join(options.folder, OVER_FILE)
  if (existsSync(over)) refuse(`the run is over for good: ${readFileSync(over, 'utf8').trim()}`)
  if (!existsSync(join(options.folder, PAID_FILE)) && !(deps.now() - Date.parse(plan.shownAt) <= PLAN_LIFETIME_MS))
    refuse('the plan is older than an hour; show it again')
  if (runner.kind === 'container' && !deps.env[LOGIN_VARIABLE]?.trim())
    refuse(`${LOGIN_VARIABLE} is not set in the environment`)
  const recordPath = join(options.folder, RECORD_FILE)
  if (!existsSync(recordPath)) {
    const written = startRun(
      {
        folder: options.folder,
        set: options.set,
        id: plan.id,
        model: options.model,
        tries: options.tries,
        cases: [],
        repeats: false
      },
      deps
    )
    return { runner, record: written }
  }
  const written = readJson<RunRecord>(recordPath)
  if (
    written?.id !== plan.id ||
    written.setDigest !== plan.setDigest ||
    written.model !== plan.model ||
    written.commit !== plan.commit ||
    written.cases.some((entry) => entry.tries !== plan.tries)
  )
    return refuse("the run's record does not fit the shown plan")
  return { runner, record: written }
}

async function confirm(options: Options, deps: EvalSetDeps): Promise<number> {
  if (!existsSync(join(options.folder, PLAN_FILE))) refuse(`${options.folder} holds no shown plan; show the plan first`)
  const unlock = lock(options.folder)
  try {
    const run: Run = { options, deps, ...confirmedRecord(options, deps), running: new Set(), interrupted: false }
    const stop = deps.onInterrupt((name) => {
      run.interrupted = true
      for (const running of run.running) running.signal(name)
    })
    try {
      await runTries(run)
    } finally {
      // A program that failed to start must not leave its neighbour running unwatched.
      await Promise.allSettled([...run.running].map((running) => running.exited))
      stop()
    }
    const outcome = finishRun({ folder: options.folder, set: options.set, handOver: options.handOver }, deps)
    if (outcome.counted) {
      deps.print(join(options.handOver, `${run.record.id}.json`))
      return EXIT_COUNTED
    }
    deps.warn(`the run stays local: ${outcome.reason}`)
    return EXIT_LOCAL
  } finally {
    unlock()
  }
}

/** The command entry: exit 0 when done, 1 when the run stopped, 2 on a refusal, 3 when a finished run stays local. */
export async function evalSetCommand(argv: readonly string[], deps: EvalSetDeps = PRODUCTION_DEPS): Promise<number> {
  try {
    const marker = DISPATCHED_SESSION_MARKERS.find((name) => (deps.env[name] ?? '') !== '')
    if (marker !== undefined || isUnattendedProcess(deps.env))
      refuse(`this command refuses inside a loop's worker or its driver${marker ? ` (${marker} is set)` : ''}`)
    const options = parseOptions(argv)
    return options.confirm === null ? showPlan(options, deps) : await confirm(options, deps)
  } catch (error) {
    deps.warn(error instanceof Error ? error.message : String(error))
    return error instanceof Stopped ? EXIT_STOPPED : EXIT_REFUSED
  }
}

if (import.meta.main) {
  // An entry point: Log events reach the sink the process factory builds.
  installProcess(vinayaProcessIntegration, ['log'])
  process.exit(await evalSetCommand(process.argv.slice(2)))
}
