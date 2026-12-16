/**
 * Where this repository's runs are read from and kept, resolved from its configuration and git remote, and the sweep
 * wired to the live forge (`gh`) and the live Log. `vinaya stats` and the Engine runner's task start share it; the
 * statistics modules themselves read no configuration and no environment.
 */

import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { connect, repoSegment } from '@attalabs/vinaya-log-sdk/writer'
import { sendLocalCopy } from '@attalabs/vinaya-log-sdk/sender'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import { resolveLogsHeaderValues } from '@harness/kernel/config/schema/config-schema.js'
import { resolveLocalCopySettings } from '@harness/kernel/log/local-copy-writer.js'
import { processLocalCopyPlace, resolveProcessOtlpAddress } from '@harness/kernel/log/log-sink.js'
import { RUNTIME_DIR_ENV_KEY, repoRootSync, runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import { type CollectServer, collectSummaries } from './statistics/collect'
import { statisticsStoreDir } from './statistics/store'
import { asyncGh, ghSweepForge, type SweepOptions, type SweepReport, sweepOpenRuns } from './statistics/sweep'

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

/**
 * Sends this repository's local copy to the Log server by the address rule every run's copy is sent by: the Log handle
 * writes the sweep's ends to the local copy only, and nothing else sends a copy no run is writing to. Returns what it did,
 * in words.
 */
export async function sendSweptEnds(repository: string, env: NodeJS.ProcessEnv): Promise<string> {
  const place = processLocalCopyPlace(repository)
  if (place === undefined) return 'not sent: recording is off'
  const address = await resolveProcessOtlpAddress({ readConfig: () => configProvider().loadConfig(), env: () => env })
  if (address.kind !== 'address') return `not sent: ${address.reason}`
  const report = await sendLocalCopy({
    folder: place.folder,
    repository,
    url: address.url,
    ...(address.headers === undefined ? {} : { headers: address.headers })
  })
  return `sent ${report.sent} line(s) to the Log server, set aside ${report.setAside.length}, failed ${report.failures.length}`
}

/** The sweep over a resolved place, reading the forge with `gh`, writing each end through the Log and sending it. */
export async function liveSweep(
  place: StatsPlace,
  server: CollectServer | undefined,
  options: Pick<SweepOptions, 'only' | 'spare' | 'dryRun'> = {},
  env: NodeJS.ProcessEnv = process.env
): Promise<SweepReport> {
  const repository = place.repository
  if (repository === undefined) throw new Error('the repository could not be named from its git remote')
  const report = await sweepOpenRuns({
    storeDir: place.storeDir,
    folder: place.folder,
    ...(server === undefined ? {} : { server }),
    forge: ghSweepForge(asyncGh(), repository),
    open: (runId, workRef) =>
      connect({
        runId,
        repository,
        repoRoot: place.repoRoot ?? process.cwd(),
        ...(workRef === null ? {} : { workRef }),
        processName: 'vinaya-sweep'
      }),
    ...options
  })
  if (options.dryRun === true || report.closed.length === 0) return report
  return { ...report, delivery: await sendSweptEnds(repository, env) }
}

/**
 * At a task's start, in the background: collects, closes this task's earlier open runs as continued by `currentRunId`,
 * then every other open run the rules settle. Each closed run and each failure is one line through `log`.
 */
export async function sweepAtTaskStart(
  task: number,
  currentRunId: string,
  log: (line: string, mark: 'done' | 'failed') => void,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const place = await resolveStatsPlace(env)
  const read = place.server?.readHeaders
  const server: CollectServer | undefined =
    place.server === undefined || read === undefined
      ? undefined
      : {
          recordsUrl: place.server.recordsUrl,
          headers: resolveLogsHeaderValues(read, env) ?? {},
          fetch: (input, init) => fetch(input, init)
        }
  await collectSummaries({ folder: place.folder, storeDir: place.storeDir, ...(server ? { server } : {}) })
  const own = await liveSweep(place, server, { only: { workRef: String(task), current: currentRunId } }, env)
  const rest = await liveSweep(place, server, { spare: currentRunId }, env)
  for (const run of [...own.closed, ...rest.closed])
    log(`Log sweep closed run ${run.runId} (task ${run.workRef ?? 'unknown'}): ${run.outcome}, ${run.rule}.`, 'done')
  for (const run of [...own.failed, ...rest.failed])
    log(`Log sweep could not close run ${run.runId}: ${run.message}`, 'failed')
  for (const delivery of [own.delivery, rest.delivery])
    if (delivery !== undefined) log(`Log sweep ${delivery}.`, delivery.startsWith('sent') ? 'done' : 'failed')
}
