/**
 * `vinaya stats` — collects this repository's run summaries into the statistics store and prints the eleven
 * Statistics answers (`harness/kernel/telemetry/statistics.md`), then the batches the store holds.
 *
 * Before collecting, unless `--local` is given, each run's pull request facts (opened, CI, conflicts, merge, a later
 * revert) are brought from the forge into its Log by the Log SDK's forge sync.
 *
 * The local copy is always collected. The Log server is read too when the configuration names one
 * (`logs.otlp.url`, read with `logs.readHeaders`), unless `--local` is given. A server that cannot be reached or
 * refuses the read credential never stops the command: one line names the failure (and, for a refusal, the
 * variable to set, never its value) and the answers come from what the store holds. A store that cannot be
 * written ends the command with exit 1 naming its folder.
 *
 * `--sweep` closes the runs no runner ended, after collecting: a run whose pull request merged (`ready`) or closed, a
 * run a later run of the same task replaced, a run whose Issue closed, and a run that exited and stayed quiet seven
 * days (`stopped`). A paused run waiting for a ruling stays open. Each end is written through the Log, marked as the
 * sweep's with its rule, and the store is collected again. `--dry-run` with it prints what would close, writing nothing.
 *
 * The folder, the server and the credential are resolved in `resolveStatsPlace`, which no test needs to reach:
 * `runStats` takes them from its dependencies, so a fake server and a temporary folder prove every behaviour.
 */

import { type RunSync, syncForge } from '@attalabs/vinaya-log-sdk/forge'
import { resolveLogsHeaderValues } from '@harness/kernel/config/schema/config-schema.js'
import { type BatchFigures, batchFigures } from '@harness/kernel/telemetry/statistics/batch-summary'
import { type CollectServer, collectSummaries } from '@harness/kernel/telemetry/statistics/collect'
import { groupByWorkflow, STATISTICS_QUESTIONS } from '@harness/kernel/telemetry/statistics/questions'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import type { SweepReport } from '@harness/kernel/telemetry/statistics/sweep'
import { liveSweep, resolveStatsPlace, type StatsPlace } from '@harness/kernel/telemetry/statistics-live'

export type { StatsPlace }
export { resolveStatsPlace }

export type StatsDeps = {
  place: () => Promise<StatsPlace>
  env: NodeJS.ProcessEnv
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  stdout: (text: string) => void
  stderr: (text: string) => void
  /** Brings each run's pull request facts from the forge into its Log before collecting; absent, nothing is synced. */
  syncForge?: (place: StatsPlace) => Promise<readonly RunSync[]>
  /** Closes the open runs the sweep's rules settle; absent, `--sweep` is refused. */
  sweep?: (place: StatsPlace, server: CollectServer | undefined, dryRun: boolean) => Promise<SweepReport>
}

type StatsFlags = { json: boolean; local: boolean; sweep: boolean; dryRun: boolean }

const USAGE = 'usage: vinaya stats [--json] [--local] [--sweep [--dry-run]]'

function parseFlags(args: readonly string[]): StatsFlags | string {
  const flags: StatsFlags = { json: false, local: false, sweep: false, dryRun: false }
  for (const arg of args) {
    if (arg === '--json') flags.json = true
    else if (arg === '--local') flags.local = true
    else if (arg === '--sweep') flags.sweep = true
    else if (arg === '--dry-run') flags.dryRun = true
    else return `unknown argument ${JSON.stringify(arg)}; ${USAGE}`
  }
  if (flags.dryRun && !flags.sweep) return `--dry-run goes with --sweep; ${USAGE}`
  return flags
}

/** The sweep's report as lines: each run closed with its rule, each left open with why, each failure. */
function renderSweep(report: SweepReport, dryRun: boolean): string {
  const lines = [
    `${dryRun ? 'Would close' : 'Closed'} ${report.closed.length} open runs; left ${report.left.length} open; ${report.failed.length} failed.`
  ]
  for (const run of report.closed)
    lines.push(
      `  ${dryRun ? 'would close' : 'closed'} ${run.runId} (work ${run.workRef ?? 'unknown'}): ${run.outcome}, ${run.rule}`
    )
  for (const run of report.left) lines.push(`  left ${run.runId}: ${run.why}`)
  for (const run of report.failed) lines.push(`  failed ${run.runId}: ${run.message}`)
  if (report.delivery !== undefined) lines.push(`The closed runs' ends: ${report.delivery}.`)
  return `${lines.join('\n')}\n`
}

/** The variables a header template references: names only, never values. */
function variableNames(headers: Record<string, string> | undefined): string[] {
  const names = new Set<string>()
  for (const value of Object.values(headers ?? {})) {
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(match[1] as string)
  }
  return [...names]
}

type Rendered = string[]

const isFigure = (value: unknown): value is { known: boolean; value?: unknown; reason?: string } =>
  typeof value === 'object' && value !== null && typeof (value as { known?: unknown }).known === 'boolean'

const isScalar = (value: unknown): boolean => value === null || ['string', 'number', 'boolean'].includes(typeof value)

/** One value as indented lines: figures read as their value or `unknown` with the reason. */
function render(label: string, value: unknown, indent: string, out: Rendered): void {
  if (isFigure(value)) {
    if (!value.known) {
      out.push(`${indent}${label}: unknown (${value.reason ?? 'no reason recorded'})`)
      return
    }
    render(label, value.value, indent, out)
    return
  }
  if (isScalar(value)) {
    out.push(`${indent}${label}: ${String(value)}`)
    return
  }
  if (Array.isArray(value)) {
    if (value.length === 0) out.push(`${indent}${label}: none`)
    else if (value.every(isScalar)) out.push(`${indent}${label}: ${value.map(String).join(', ')}`)
    else {
      out.push(`${indent}${label}:`)
      for (const item of value) {
        const nested: Rendered = []
        render('-', item, `${indent}  `, nested)
        out.push(...nested)
      }
    }
    return
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) {
    out.push(`${indent}${label}: none`)
    return
  }
  out.push(`${indent}${label}:`)
  for (const [key, inner] of entries) render(key, inner, `${indent}  `, out)
}

type Coverage = {
  runsRead: number
  runsUsed: number
  unfinishedLeftOut: number
  noWorkRefLeftOut: number
  unknowns: readonly { figure: string; reason: string }[]
}

function renderAnswer(title: string, answer: unknown): string {
  const lines: string[] = [title]
  const { coverage, ...figures } = answer as { coverage: Coverage } & Record<string, unknown>
  for (const [key, value] of Object.entries(figures)) render(key, value, '  ', lines)
  lines.push(
    `  coverage: ${coverage.runsRead} runs read, ${coverage.runsUsed} used, ${coverage.unfinishedLeftOut} unfinished left out, ${coverage.noWorkRefLeftOut} with no work reference left out`
  )
  for (const entry of coverage.unknowns) lines.push(`    unknown: ${entry.figure} (${entry.reason})`)
  return lines.join('\n')
}

const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const figureText = (figure: { known: true; value: string } | { known: false; reason: string }): string =>
  figure.known ? figure.value : `unknown (${figure.reason})`

/** The batches block: how many, how many ended, refused starts by kind, and what held tasks back. */
function renderBatches(figures: BatchFigures): string {
  if (figures.batches === 0) return 'Batches: none were read.'
  const refused = Object.entries(figures.refusedStarts).map(
    ([kind, { refusals, tasks }]) => `    ${kind}: ${counted(refusals, 'refusal')}, ${counted(tasks, 'task')}`
  )
  const held = figures.heldBack.map(
    ({ type, name, tasks }) => `    ${type === 'check' ? 'check' : 'commit status'} ${name}: ${counted(tasks, 'task')}`
  )
  return [
    'Batches',
    `  read: ${figures.batches}`,
    `  ended: ${figures.ended}`,
    `  recorded from ${figureText(figures.from)} to ${figureText(figures.to)}`,
    `  refused starts:${refused.length === 0 ? ' none' : ''}`,
    ...refused,
    `  checks and statuses that held tasks back:${held.length === 0 ? ' none' : ''}`,
    ...held,
    '  each batch:',
    ...figures.list.map(
      (batch) =>
        `    ${figureText(batch.tranche)} ${batch.batchId}: started ${figureText(batch.startedAt)}, ended ${figureText(batch.endedAt)}`
    )
  ].join('\n')
}

function answersOf(summaries: readonly RunSummary[]): Record<string, unknown> {
  const answers: Record<string, unknown> = {}
  for (const [id, question] of Object.entries(STATISTICS_QUESTIONS)) answers[id] = question.run(summaries)
  return answers
}

async function storedSummaries(storeDir: string): Promise<RunSummary[]> {
  const store = createStatisticsStore(storeDir)
  const summaries: RunSummary[] = []
  for (const traceId of await store.traceIds()) {
    const summary = await store.get(traceId)
    if (summary !== null) summaries.push(summary)
  }
  return summaries
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Runs the command and returns its exit code. */
export async function runStats(args: readonly string[], deps: StatsDeps): Promise<number> {
  const flags = parseFlags(args)
  if (typeof flags === 'string') {
    deps.stderr(`vinaya stats: ${flags}\n`)
    return 1
  }

  let place: StatsPlace
  try {
    place = await deps.place()
  } catch (error) {
    deps.stderr(`vinaya stats: this repository's folders could not be resolved — ${errorText(error)}\n`)
    return 1
  }
  let server: Parameters<typeof collectSummaries>[0]['server']
  if (!flags.local && place.server !== undefined) {
    if (place.server.readHeaders === undefined) {
      deps.stderr(
        "vinaya stats: logs.readHeaders is not set, so the log server was not read — set it to the server's read token, referenced by variable name.\n"
      )
    } else {
      server = {
        recordsUrl: place.server.recordsUrl,
        headers: resolveLogsHeaderValues(place.server.readHeaders, deps.env) ?? {},
        fetch: deps.fetch,
        credentialVariables: variableNames(place.server.readHeaders)
      }
    }
  }

  let forgeFacts = 0
  if (!flags.local && deps.syncForge !== undefined) {
    try {
      for (const run of await deps.syncForge(place)) forgeFacts += run.wrote.length
    } catch (error) {
      deps.stderr(`vinaya stats: the forge could not be read — ${errorText(error)}\n`)
    }
  }

  let summaries: RunSummary[]
  let batches: BatchFigures
  let collected: Awaited<ReturnType<typeof collectSummaries>>
  try {
    collected = await collectSummaries({
      folder: place.folder,
      storeDir: place.storeDir,
      ...(server ? { server } : {})
    })
    if (flags.sweep) {
      if (deps.sweep === undefined) {
        deps.stderr('vinaya stats: --sweep is not available here.\n')
        return 1
      }
      const report = await deps.sweep(place, server, flags.dryRun)
      ;(flags.json ? deps.stderr : deps.stdout)(renderSweep(report, flags.dryRun))
      // The ends just written are read back, so the answers count those runs as finished.
      if (!flags.dryRun && report.closed.length > 0)
        await collectSummaries({ folder: place.folder, storeDir: place.storeDir, ...(server ? { server } : {}) })
    }
    summaries = await storedSummaries(place.storeDir)
    batches = batchFigures(await createStatisticsStore(place.storeDir).batches())
  } catch (error) {
    deps.stderr(
      `vinaya stats: collecting into the statistics store in ${place.storeDir} failed — ${errorText(error)}\n`
    )
    return 1
  }

  if (collected.server.state === 'failed') deps.stderr(`vinaya stats: log server: ${collected.server.message}\n`)

  const answers = answersOf(summaries)
  const groups = groupByWorkflow(summaries)
  if (flags.json) {
    const byWorkflow: Record<string, Record<string, unknown>> = {}
    for (const [name, group] of groups) byWorkflow[name] = answersOf(group)
    deps.stdout(`${JSON.stringify({ ...answers, byWorkflow, batches }, null, 2)}\n`)
    return 0
  }

  const header =
    `Collected ${collected.runsRead} runs (${collected.summariesAdded} added, ${collected.unfinished} unfinished, ` +
    `${collected.noRunStart} with no run start); the store holds ${summaries.length}.` +
    (forgeFacts > 0 ? ` ${forgeFacts} pull request facts were brought from the forge.` : '')
  const blocksOf = (of: Record<string, unknown>, prefix: string): string[] =>
    Object.entries(STATISTICS_QUESTIONS).map(([id, question]) => {
      const title = question.number === null ? question.title : `Question ${question.number}: ${question.title}`
      return renderAnswer(`${prefix}${title}`, of[id])
    })
  const sections = blocksOf(answers, '')
  for (const [name, group] of groups) {
    sections.push(`== Workflow ${name} (${group.length} runs) ==`, ...blocksOf(answersOf(group), `[${name}] `))
  }
  sections.push(renderBatches(batches))
  deps.stdout(`${[header, ...sections].join('\n\n')}\n`)
  return 0
}

export async function statsCommand(args: string[]): Promise<void> {
  process.exitCode = await runStats(args, {
    place: () => resolveStatsPlace(),
    syncForge: (place) =>
      place.repoRoot === undefined
        ? Promise.resolve([])
        : syncForge({
            folder: place.folder,
            repoRoot: place.repoRoot,
            ...(place.repository === undefined ? {} : { repository: place.repository })
          }),
    sweep: (place, server, dryRun) => liveSweep(place, server, { dryRun }),
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    stdout: (text) => {
      process.stdout.write(text)
    },
    stderr: (text) => {
      process.stderr.write(text)
    }
  })
}
