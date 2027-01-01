/**
 * `vinaya task run <tranche> <n> --agent <claude|codex> [--model <model>] [--effort <level>]` — argv
 * parsing around `runTask` (`lib/task-run.js`), plus `colourLoopLine`
 * (`lib/dispatch.js`) to role-colour its summary line — exempt
 * (see `apps/cli/specs/surface.md`'s Exemptions table), the
 * `sharedCommandShell` retirement target. One command, from a planned Issue
 * to a reviewed pull request, exactly one developer started, on the Engine
 * runner: the only runner a task runs on. `--runner` takes the Engine's name
 * (`vinaya-engine`, or its earlier name `atta-engine`); the removed runner's
 * name is refused before anything is prepared or written.
 *
 * The Engine posts its own pause comments, each naming the `vinaya task run`
 * command that continues the task, and this command exits with the Engine's
 * own exit code.
 *
 * `--widen-surface <glob,...> --reason <text>` continues a pre-pull-request
 * escalation whose Developer asked for `widen_surface`: `runTask` supersedes
 * the frozen brief with the widened Surface, records that as the
 * escalation's resolution, grades the widened Issue through the write gate,
 * and only then starts the run — refusing before any of it when the pause is
 * not such an escalation, a driver is still working (a driver halted at that
 * escalation is stopped first), or the widened body fails
 * the gate. With `--background`, the widening happens in this process before
 * the detached controller is launched, never in the controller.
 *
 * A start refused here, before the Engine is launched, leaves one record with the task and the kind of the refusal
 * (`start-refusal.ts`): in the foreground, and in the parent of a `--background` start. The record that a task did
 * start is `runTask`'s own, so the parent of a background start writes none for it.
 *
 * Exit codes: the Engine runner's own exit code once it ran, `2` a usage/argv
 * error, `3` any failure before it ran (a refused preparation, an open-PR
 * refusal, an Engine that cannot start, a task recorded on the removed
 * runner). Cancellation (`SIGINT`) is Node's own ambient default disposition
 * (exit `130`).
 */

import {
  colourLoopLine,
  DISPATCH_EFFORT_REFUSAL,
  type DispatchEffort,
  parseDispatchEffort
} from '@harness/workflow/loops/dev-review/dispatch/dispatch.js'
import { DISPATCH_AGENTS, type DispatchAgent } from '@harness/workflow/tools/task-contract/dispatch-task.js'
import {
  loadConfig,
  loadTaskRunner,
  type TaskRunner,
  withPersonalSettings
} from '@harness/workflow/integration/config/compose.js'
import {
  defaultRunTaskDeps,
  engineStartRefusal,
  runTask,
  type RunTaskDeps,
  type RunTaskOutcome,
  recordStart,
  startAlreadyRecorded,
  type StartRecorder,
  startRefusalKind,
  type StartSubject
} from '@harness/workflow/loops/dev-review/run-control/task-run.js'
import { startBackgroundRun } from '@harness/workflow/loops/dev-review/run-control/task-run-background.js'

/** Any failure before the Engine ran, other than a usage/argv error — see the module doc comment's exit-code table. */
const TASK_RUN_FAILURE_EXIT_CODE = 3

const KNOWN_FLAGS = [
  '--agent',
  '--issue',
  '--background',
  '--model',
  '--effort',
  '--quiet',
  '--widen-surface',
  '--reason',
  '--runner',
  '--flow'
]

type ParsedFlags = {
  flow?: string | undefined
  flowFlagPresent?: boolean
  runner: string | undefined
  runnerFlagPresent: boolean
  agent: string | undefined
  agentFlagPresent: boolean
  issue: string | undefined
  background: boolean
  quiet: boolean
  model: string | undefined
  effort: string | undefined
  effortFlagPresent: boolean
  widenSurface: string | undefined
  widenSurfaceFlagPresent: boolean
  reason: string | undefined
  reasonFlagPresent: boolean
  unknown: string[]
}

/**
 * `unknown` collects any `--flag`-shaped or stray token this parser does
 * not recognize, and the command refuses it, the same as `dispatch.ts`'s
 * own `parseArgs` does: a parser that silently dropped an unrecognized flag
 * while every other flag still took effect would run a command the caller
 * never asked for. Refusing here keeps that gap closed on this command too.
 *
 * `agentFlagPresent` distinguishes `--agent` never given at all (falls back
 * to `dispatch.agent` in config) from `--agent` given with no value (a
 * malformed flag, always refused — never silently rescued by the config
 * fallback): both otherwise parse `agent` as `undefined`, and collapsing
 * them would let a typo'd `--agent` at the end of argv quietly succeed off
 * the config default instead of failing loud.
 */
export function parseFlags(rest: string[]): ParsedFlags {
  let runner: string | undefined
  let runnerFlagPresent = false
  let agent: string | undefined
  let agentFlagPresent = false
  let issue: string | undefined
  let background = false
  let quiet = false
  let model: string | undefined
  let effort: string | undefined
  let effortFlagPresent = false
  let widenSurface: string | undefined
  let widenSurfaceFlagPresent = false
  let reason: string | undefined
  let reasonFlagPresent = false
  const unknown: string[] = []
  let flow: string | undefined
  let flowFlagPresent = false
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--flow') {
      flowFlagPresent = true
      flow = rest[++i]
    } else if (a === '--runner') {
      runnerFlagPresent = true
      runner = rest[++i]
    } else if (a === '--agent') {
      agentFlagPresent = true
      agent = rest[++i]
    } else if (a === '--issue') {
      issue = rest[++i]
    } else if (a === '--background') {
      background = true
    } else if (a === '--quiet') {
      quiet = true
    } else if (a === '--model') {
      model = rest[++i]
    } else if (a === '--effort') {
      effortFlagPresent = true
      effort = rest[++i]
    } else if (a === '--widen-surface') {
      widenSurfaceFlagPresent = true
      widenSurface = rest[++i]
    } else if (a === '--reason') {
      reasonFlagPresent = true
      reason = rest[++i]
    } else if (a !== undefined) unknown.push(a)
  }
  return {
    ...(flowFlagPresent ? { flow, flowFlagPresent } : {}),
    runner,
    runnerFlagPresent,
    agent,
    agentFlagPresent,
    issue,
    background,
    quiet,
    model,
    effort,
    effortFlagPresent,
    widenSurface,
    widenSurfaceFlagPresent,
    reason,
    reasonFlagPresent,
    unknown
  }
}

/**
 * `--widen-surface <glob,...> --reason <text>`, always as a pair: the globs
 * the superseding brief adds to `## Surface` and the reason it records. `null`
 * when neither flag was given; a usage error (message returned) for one
 * without the other, a flag with no value, or globs that resolve to none.
 */
export function parseWidenSurface(
  parsed: Pick<ParsedFlags, 'widenSurface' | 'widenSurfaceFlagPresent' | 'reason' | 'reasonFlagPresent'>
): { globs: string[]; reason: string } | { error: string } | null {
  if (!parsed.widenSurfaceFlagPresent && !parsed.reasonFlagPresent) return null
  if (!parsed.widenSurfaceFlagPresent) return { error: '--reason is only meaningful with --widen-surface.' }
  if (!parsed.reasonFlagPresent || !parsed.reason || parsed.reason.trim().length === 0) {
    return {
      error: '--widen-surface requires --reason <text> — the superseding brief records why its Surface widened.'
    }
  }
  const globs = (parsed.widenSurface ?? '')
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean)
  if (globs.length === 0) return { error: '--widen-surface <glob,...> resolved to zero globs.' }
  return { globs, reason: parsed.reason }
}

/** `--quiet` sets the value the renderer reads for its terminal view; the driver log file still receives every detail record. */
export function applyQuiet(parsed: Pick<ParsedFlags, 'quiet'>): void {
  if (parsed.quiet) process.env.VINAYA_LOG_QUIET = '1'
}

const USAGE = [
  `Usage: vinaya task run <tranche> <n> --agent ${DISPATCH_AGENTS.join(' | ')} [--background] [--quiet] [--model <model>] [--effort <low|medium|high|xhigh>] [--runner vinaya-engine] [--flow <v1|v2>] [--widen-surface <glob,...> --reason <text>]`,
  `   or: vinaya task run --issue <n> --agent ${DISPATCH_AGENTS.join(' | ')} [--background] [--quiet] [--model <model>] [--effort <low|medium|high|xhigh>] [--runner vinaya-engine] [--flow <v1|v2>] [--widen-surface <glob,...> --reason <text>]`
].join('\n')

/**
 * `--effort <level>`: the reasoning effort every agent turn of the run takes. `undefined` when the flag is absent (a
 * fresh run then takes `medium` and a continued one keeps its held effort); a refusal message for a missing or
 * unknown level.
 */
export function effortForFlags(
  parsed: Pick<ParsedFlags, 'effort' | 'effortFlagPresent'>
): { effort?: DispatchEffort } | { error: string } {
  if (!parsed.effortFlagPresent) return {}
  const effort = parseDispatchEffort(parsed.effort)
  if (effort === null) return { error: DISPATCH_EFFORT_REFUSAL }
  return { effort }
}

function effortOrExit(parsed: ParsedFlags): { effort?: DispatchEffort } {
  const result = effortForFlags(parsed)
  if ('error' in result) {
    console.error(`vinaya task run: ${result.error}`)
    process.exit(2)
  }
  return result
}

/** `parseWidenSurface`, with a usage error reported and exited on. */
function widenSurfaceOrExit(parsed: ParsedFlags): { widenSurface?: { globs: string[]; reason: string } } {
  const widen = parseWidenSurface(parsed)
  if (widen === null) return {}
  if ('error' in widen) {
    console.error(`vinaya task run: ${widen.error}\n${USAGE}`)
    process.exit(2)
  }
  return { widenSurface: widen }
}

/**
 * The runner a start runs on: always the Engine. A `--runner` with no value is a usage error; one naming the removed
 * runner, or a `runner` setting naming it, is refused with the removal message — before preparation or a background
 * launch, so nothing is assigned or written.
 */
export function runnerForFlags(parsed: Pick<ParsedFlags, 'runner' | 'runnerFlagPresent'>): TaskRunner {
  if (parsed.runnerFlagPresent && (!parsed.runner || parsed.runner.startsWith('--'))) {
    throw new Error('--runner requires vinaya-engine')
  }
  return loadTaskRunner(parsed.runner)
}

/**
 * `--flow <key>` chooses the developer-review flow a run uses (v1, today's
 * default, or v2, review locally and push once). `undefined` when the flag is
 * absent: the process's default flow.
 */
export function flowForFlags(parsed: Pick<ParsedFlags, 'flow' | 'flowFlagPresent'>): string | undefined {
  if (!parsed.flowFlagPresent) return undefined
  if (!parsed.flow || !/^[a-z0-9][a-z0-9-]*$/.test(parsed.flow)) {
    throw new Error('--flow requires a flow key such as v1 or v2')
  }
  return parsed.flow
}

function flowOrExit(parsed: ParsedFlags): { flow?: string } {
  try {
    const flow = flowForFlags(parsed)
    return flow ? { flow } : {}
  } catch (error) {
    console.error(`vinaya task run: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
}

/**
 * The command's own Engine check, made before it prepares the run or launches a background run, so a
 * `--background` start refuses in the terminal that ran it rather than in the detached child's log. `runTask` makes
 * the same check for every start path. Null when the run may start, otherwise the refusal text `engineStartRefusal`
 * answers: the missing program or Bun, and what to install.
 */
export function engineStartRefusalForStart(
  engine: {
    script?: string
    exists?: (path: string) => boolean
    findBun?: () => string | null
    bunVersion?: (bun: string) => string | null
  } = {}
): string | null {
  return engineStartRefusal(engine.script, engine.exists, engine.findBun, engine.bunVersion)
}

/** What the command starts a run with, and records the start with; a test hands in its own. */
export type TaskRunCommandDeps = {
  engineRefusal: () => string | null
  runDeps: RunTaskDeps
  startBackground: typeof startBackgroundRun
  recordStart: StartRecorder
}

const defaultTaskRunCommandDeps: TaskRunCommandDeps = {
  engineRefusal: () => engineStartRefusalForStart(),
  runDeps: defaultRunTaskDeps,
  startBackground: startBackgroundRun,
  recordStart
}

/** The task as the record of its start names it: what the caller typed, and the Issue once it is known. */
function subjectOf(input: Parameters<typeof runTask>[0], issue?: number): StartSubject {
  if (!('tranche' in input)) return { issue: input.issue }
  return { tranche: input.tranche, n: input.n, ...(issue === undefined ? {} : { issue }) }
}

function engineStartOrExit(input: Parameters<typeof runTask>[0], deps: TaskRunCommandDeps): void {
  const refusal = deps.engineRefusal()
  if (refusal === null) return
  process.stderr.write(`Error: ${refusal}\n`)
  deps.recordStart(subjectOf(input), 'program_missing')
  process.exit(TASK_RUN_FAILURE_EXIT_CODE)
}

function runnerOrExit(parsed: ParsedFlags): TaskRunner {
  try {
    return runnerForFlags(parsed)
  } catch (error) {
    console.error(`vinaya task run: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
}

/**
 * `--agent` falls back to `dispatch.agent` when omitted entirely — the personal file's where one counts, else
 * `vinaya.config.json`'s (see `parseFlags`'s own doc comment on `agentFlagPresent`). `null` when no valid agent could
 * be resolved (message already printed).
 */
function resolveAgentOrReport(parsed: ParsedFlags): DispatchAgent | null {
  let agentRaw = parsed.agent
  if (!parsed.agentFlagPresent) {
    try {
      agentRaw = withPersonalSettings(loadConfig(), ['dispatch.agent'])?.dispatch?.agent
    } catch (error) {
      console.error(`vinaya task run: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
  if (!agentRaw || !(DISPATCH_AGENTS as readonly string[]).includes(agentRaw)) {
    console.error(
      `vinaya task run: --agent <${DISPATCH_AGENTS.join('|')}> is required (or set dispatch.agent in vinaya.config.json).`
    )
    return null
  }
  return agentRaw as DispatchAgent
}

/** Marks an agent the command did not name: a run that goes on then keeps the one it recorded. */
function defaultedAgent(parsed: Pick<ParsedFlags, 'agentFlagPresent'>): { agentDefaulted?: true } {
  return parsed.agentFlagPresent ? {} : { agentDefaulted: true }
}

/**
 * The notice printed before an attached run starts, or `null` when none is
 * owed. A foreground run is a child of the terminal that started it, so closing
 * that terminal stops it; only a run started with `--background` outlives it.
 * Owed only when standard input is a terminal — a script, a scheduler or an
 * agent has no terminal to close, and stays quiet. The background command is
 * the same invocation with `--background` added, built from the parsed input
 * so the exact task, agent and model carry over.
 */
export function attachedRunNotice(input: Parameters<typeof runTask>[0], stdinIsTty: boolean): string | null {
  if (!stdinIsTty) return null
  const address = 'tranche' in input ? `${input.tranche} ${input.n}` : `--issue ${input.issue}`
  const model = input.model ? ` --model ${input.model}` : ''
  const effort = input.effort ? ` --effort ${input.effort}` : ''
  const runner = input.runner ? ` --runner ${input.runner}` : ''
  // An agent the command did not name is left out, so the run it names resolves it as this one does.
  const agent = input.agentDefaulted ? '' : ` --agent ${input.agent}`
  return `vinaya task run: this run is attached to this terminal and stops when the terminal closes. To keep it running after the terminal closes, use: vinaya task run ${address}${agent}${model}${effort}${runner} --background`
}

async function runAndReport(input: Parameters<typeof runTask>[0], deps: TaskRunCommandDeps): Promise<void> {
  const notice = attachedRunNotice(input, process.stdin.isTTY === true)
  if (notice !== null) process.stderr.write(`${notice}\n`)
  let issue: number | undefined
  // Set once the start has its one record, whether it went on or was refused.
  let recorded = false
  const refused = (error: unknown): void => {
    if (recorded) return
    recorded = true
    deps.recordStart(subjectOf(input, issue), startRefusalKind(error))
  }
  // A preparation that ends the process itself (a write it could not make) never reaches the catch below.
  const onExit = (code: number): void => {
    if (code !== 0) refused(undefined)
  }
  const { findTaskIssue } = deps.runDeps
  const runDeps: RunTaskDeps = {
    ...deps.runDeps,
    ...(findTaskIssue
      ? {
          findTaskIssue: async (of) => {
            const found = await findTaskIssue(of)
            if (found !== null) issue = found
            return found
          }
        }
      : {}),
    resolvedIssue: (resolved) => {
      issue = resolved
    },
    recordStart: (subject, refusal) => {
      recorded = true
      deps.recordStart(subject, refusal)
    }
  }
  let result: RunTaskOutcome
  process.on('exit', onExit)
  try {
    result = await runTask(input, runDeps)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`Error: ${message}\n`)
    refused(err)
    process.exit(TASK_RUN_FAILURE_EXIT_CODE)
  } finally {
    process.off('exit', onExit)
  }
  process.exitCode = result.exitCode
}

/**
 * `--background`'s own report: prints the durable run handle and
 * returns at once, never awaiting the loop. `startBackgroundRun` itself
 * already refuses (before spawning anything) on an unsupported host or a
 * controller conflict — both surfaced here as the same
 * `TASK_RUN_FAILURE_EXIT_CODE` an ordinary preparation refusal gets, never
 * exit `1` (reserved for a policy `pause`, which a background start never
 * itself decides).
 */
async function runBackgroundAndReport(
  input: Parameters<typeof startBackgroundRun>[0],
  deps: TaskRunCommandDeps
): Promise<void> {
  try {
    const handle = await deps.startBackground(input)
    process.stdout.write(
      `${colourLoopLine(`vinaya task run: task ${handle.task} — background controller acknowledged (pid ${handle.pid}, run ${handle.runId})`, process.stdout)}\n`
    )
    process.stdout.write(`Follow with: vinaya task status --issue ${handle.task} --follow\n`)
    process.stdout.write(`Log: ${handle.logPath}\n`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`Error: ${message}\n`)
    // A launched process that ended already recorded its own refusal.
    if (!startAlreadyRecorded(err)) deps.recordStart(subjectOf(input), startRefusalKind(err))
    process.exit(TASK_RUN_FAILURE_EXIT_CODE)
  }
}

/**
 * `--issue <n>` — a backlog Issue that carries no
 * `vinaya/tranche:*` label runs the same unattended path as a tranche task:
 * one frozen brief, one developer on `task/issue-<n>`, the same loop and
 * gate. Mutually exclusive with the `<tranche> <n>` positional form.
 */
export async function taskRunCommand(
  args: string[],
  deps: TaskRunCommandDeps = defaultTaskRunCommandDeps
): Promise<void> {
  const usesIssueFlag = args.includes('--issue')
  const firstLooksPositional = args[0] !== undefined && !args[0].startsWith('--')

  if (usesIssueFlag && firstLooksPositional) {
    console.error(`vinaya task run: pass either <tranche> <n> or --issue <n>, never both.\n${USAGE}`)
    process.exit(2)
  }

  if (usesIssueFlag) {
    const parsed = parseFlags(args)
    if (parsed.unknown.length > 0) {
      console.error(
        `vinaya task run: unrecognized flag${parsed.unknown.length > 1 ? 's' : ''} ${parsed.unknown.map((f) => `'${f}'`).join(', ')} — expected one of ${KNOWN_FLAGS.join(', ')}`
      )
      process.exit(2)
    }
    if (!parsed.issue) {
      console.error(USAGE)
      process.exit(2)
    }
    const issueN = Number.parseInt(parsed.issue, 10)
    if (!Number.isInteger(issueN) || String(issueN) !== parsed.issue) {
      console.error(`vinaya task run: --issue must be numeric — got "${parsed.issue}".`)
      process.exit(2)
    }
    const agent = resolveAgentOrReport(parsed)
    if (!agent) process.exit(2)
    const runner = runnerOrExit(parsed)
    const flow = flowOrExit(parsed)
    const widen = widenSurfaceOrExit(parsed)
    const effort = effortOrExit(parsed)
    const input = {
      issue: issueN,
      agent,
      ...defaultedAgent(parsed),
      model: parsed.model,
      runner,
      ...flow,
      ...widen,
      ...effort
    }
    engineStartOrExit(input, deps)
    applyQuiet(parsed)
    if (parsed.background) {
      await runBackgroundAndReport(input, deps)
      return
    }
    await runAndReport(input, deps)
    return
  }

  const trancheSlug = args[0]
  const taskIdArg = args[1]
  if (!trancheSlug || !taskIdArg || trancheSlug.startsWith('--')) {
    console.error(USAGE)
    process.exit(2)
  }

  const n = Number.parseInt(taskIdArg, 10)
  if (!Number.isInteger(n) || String(n) !== taskIdArg) {
    console.error(`vinaya task run: task id must be numeric — got "${taskIdArg}".`)
    process.exit(2)
  }

  const parsed = parseFlags(args.slice(2))
  if (parsed.unknown.length > 0) {
    console.error(
      `vinaya task run: unrecognized flag${parsed.unknown.length > 1 ? 's' : ''} ${parsed.unknown.map((f) => `'${f}'`).join(', ')} — expected one of ${KNOWN_FLAGS.join(', ')}`
    )
    process.exit(2)
  }
  const agent = resolveAgentOrReport(parsed)
  if (!agent) process.exit(2)
  const runner = runnerOrExit(parsed)
  const flow = flowOrExit(parsed)
  const widen = widenSurfaceOrExit(parsed)
  const effort = effortOrExit(parsed)
  const input = {
    tranche: trancheSlug,
    n,
    agent,
    ...defaultedAgent(parsed),
    model: parsed.model,
    runner,
    ...flow,
    ...widen,
    ...effort
  }
  engineStartOrExit(input, deps)
  applyQuiet(parsed)
  if (parsed.background) {
    await runBackgroundAndReport(input, deps)
    return
  }
  await runAndReport(input, deps)
}

import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'

export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  'task run': { date: '2026-09-30', callsToday: 8, retiresVia: 'sharedCommandShell' }
}
