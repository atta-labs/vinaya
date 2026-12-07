/**
 * `vinaya stats` — collects this repository's run summaries into the statistics store and prints the eleven
 * Statistics answers (`harness/kernel/telemetry/statistics.md`).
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
 * The folder, the server and the credential are resolved in `resolveStatsPlace`, which no test needs to reach:
 * `runStats` takes them from its dependencies, so a fake server and a temporary folder prove every behaviour.
 */

import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { type RunSync, repoSegment, syncForge } from '@attalabs/vinaya-log-sdk'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import { resolveLogsHeaderValues } from '@harness/kernel/config/schema/config-schema.js'
import { resolveLocalCopySettings } from '@harness/kernel/log/local-copy-writer.js'
import { RUNTIME_DIR_ENV_KEY, repoRootSync, runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import { collectSummaries } from '@harness/kernel/telemetry/statistics/collect'
import { STATISTICS_QUESTIONS } from '@harness/kernel/telemetry/statistics/questions'
import { createStatisticsStore, statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'

/** Where a repository's runs are read from and kept. */
export type StatsPlace = {
  /** The Log's local-copy folder for this repository. */
  folder: string
  /** The statistics store's folder. */
  storeDir: string
  /** The Log server's records route and the raw `logs.readHeaders` (`${VAR}` references intact); absent when none is named. */
  server?: { recordsUrl: string; readHeaders: Record<string, string> | undefined }
  /** The working tree and `owner/repo`, for reading what the forge says of each run's pull request. */
  repoRoot?: string
  repository?: string
}

export type StatsDeps = {
  place: () => Promise<StatsPlace>
  env: NodeJS.ProcessEnv
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  stdout: (text: string) => void
  stderr: (text: string) => void
  /** Brings each run's pull request facts from the forge into its Log before collecting; absent, nothing is synced. */
  syncForge?: (place: StatsPlace) => Promise<readonly RunSync[]>
}

type StatsFlags = { json: boolean; local: boolean }

const USAGE = 'usage: vinaya stats [--json] [--local]'

function parseFlags(args: readonly string[]): StatsFlags | string {
  const flags: StatsFlags = { json: false, local: false }
  for (const arg of args) {
    if (arg === '--json') flags.json = true
    else if (arg === '--local') flags.local = true
    else return `unknown argument ${JSON.stringify(arg)}; ${USAGE}`
  }
  return flags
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
  let collected: Awaited<ReturnType<typeof collectSummaries>>
  try {
    collected = await collectSummaries({
      folder: place.folder,
      storeDir: place.storeDir,
      ...(server ? { server } : {})
    })
    summaries = await storedSummaries(place.storeDir)
  } catch (error) {
    deps.stderr(
      `vinaya stats: collecting into the statistics store in ${place.storeDir} failed — ${errorText(error)}\n`
    )
    return 1
  }

  if (collected.server.state === 'failed') deps.stderr(`vinaya stats: log server: ${collected.server.message}\n`)

  const answers = answersOf(summaries)
  if (flags.json) {
    deps.stdout(`${JSON.stringify(answers, null, 2)}\n`)
    return 0
  }

  const header =
    `Collected ${collected.runsRead} runs (${collected.summariesAdded} added, ${collected.unfinished} unfinished, ` +
    `${collected.noRunStart} with no run start); the store holds ${summaries.length}.` +
    (forgeFacts > 0 ? ` ${forgeFacts} pull request facts were brought from the forge.` : '')
  const blocks = Object.entries(STATISTICS_QUESTIONS).map(([id, question]) => {
    const title = question.number === null ? question.title : `Question ${question.number}: ${question.title}`
    return renderAnswer(title, answers[id])
  })
  deps.stdout(`${[header, ...blocks].join('\n\n')}\n`)
  return 0
}

/** Resolves symbolic links in the existing ancestors of a path that may not exist yet. */
function physicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error
    return join(physicalPath(dirname(path)), basename(path))
  }
}

/** The records route of an OpenTelemetry address: `<address>/records`. */
function recordsUrlOf(address: string): string {
  const url = new URL(address)
  url.search = ''
  url.hash = ''
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/records`
  return url.toString()
}

/**
 * This repository's folders and server, from its configuration and git remote alone: no forge call. The local
 * copy's folder follows the Log SDK's own rule — the `logs.folder` setting when outside the working tree, else
 * `<runtime folder>/logs` — under the repository's segment.
 */
export async function resolveStatsPlace(env: NodeJS.ProcessEnv = process.env): Promise<StatsPlace> {
  const repo = await resolveRepo(undefined, { quiet: true })
  const repository = repo === null ? undefined : `${repo.owner}/${repo.repo}`
  const runtimeDir = await runtimeDirForRepoAsync(repo)
  const config = configProvider().loadConfig()
  const root = repoRootSync() ?? process.cwd()
  const copy = resolveLocalCopySettings(
    { home: homedir(), cwd: root, handedRuntimeDir: env[RUNTIME_DIR_ENV_KEY], unattended: false },
    repository
  )
  const base = copy?.folder ?? join(runtimeDir, 'logs')
  const folder = join(physicalPath(resolve(base)), repoSegment(repository))
  const logs = config?.logs || undefined
  const address = logs?.otlp?.url
  return {
    folder,
    storeDir: statisticsStoreDir(runtimeDir),
    repoRoot: root,
    ...(repository === undefined ? {} : { repository }),
    ...(address === undefined ? {} : { server: { recordsUrl: recordsUrlOf(address), readHeaders: logs?.readHeaders } })
  }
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
