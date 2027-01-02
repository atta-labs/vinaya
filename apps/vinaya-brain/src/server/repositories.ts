import { join } from 'node:path'
import { resolveRuntimeDir } from '../../../../harness/kernel/run-paths.ts'
import { statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store.ts'
import { GLOBAL_CONFIG_PATH } from '../../../../harness/processes/vinaya-strict/integration/config/compose.ts'
import {
  openRootSettings,
  type TeamSettings
} from '../../../../harness/processes/vinaya-strict/integration/config/read-settings.ts'
import {
  credentialVarNames,
  type LaunchRepository,
  type LogSourceSpec,
  type RemoteIdentity,
  type RepositorySource,
  type SourceFailureCode,
  type BrainRepository
} from '@vinaya/mission-control-reading'
import { isWellFormedHostName } from './session.ts'

export {
  credentialVarNames,
  type LaunchRepository,
  type LogSourceSpec,
  type RemoteIdentity,
  type RepositorySource,
  resolveReadHeaders,
  type SourceFailureCode,
  type BrainRepository
} from '@vinaya/mission-control-reading'

/**
 * The repositories one Brain launch observes. The launcher names each checkout explicitly; this module turns every one
 * into the one source of OpenTelemetry records the picture service follows, using the repository's own configuration
 * under its own root. Nothing here scans the
 * machine, changes the working directory, runs git, or reads the forge. This file runs under Node as shipped.
 */

/**
 * The name a repository has on the wire and in a task page's address: `<owner>/<repo>`. A repository with no remote has
 * no id; nothing stands in for it. The live socket and the terminal endpoint both derive it here.
 */
export function repositoryWireId(repository: { remote: RemoteIdentity | null }): string | null {
  return repository.remote ? `${repository.remote.owner}/${repository.remote.repo}` : null
}

/** The server-only startup context the launcher writes to the server's standard input. */
export type LaunchContext = { secret: string; repositories: LaunchRepository[] }

/**
 * The startup context of team mode: the host names the team's proxy forwards to this server, each a lower-case DNS name
 * with an optional port, and no secret, because the proxy holds the login.
 */
export type TeamLaunchContext = { mode: 'team'; hostNames: string[]; repositories: LaunchRepository[] }

/** What a browser may see of one repository: never a header, a value, or a credential name's value. */
export type RepositoryView = {
  root: string
  remote: string | null
  source: { ok: true; kind: 'folder' | 'server' } | { ok: false; code: SourceFailureCode; message: string }
}

function isRemote(value: unknown): value is RemoteIdentity | null {
  if (value === null) return true
  const v = value as { owner?: unknown; repo?: unknown }
  return typeof v === 'object' && typeof v.owner === 'string' && typeof v.repo === 'string'
}

/**
 * Reads the launcher's startup context; throws a message naming what is wrong. A context naming `mode: 'team'` is team
 * mode and must carry at least one well-formed host name and no secret. Any other `mode` is refused as unknown, so a
 * mistyped mode never falls back to the laptop launch; a context naming no mode is the laptop launch's.
 */
export function parseLaunchContext(text: string): LaunchContext | TeamLaunchContext {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('the launch context is not JSON')
  }
  const value = raw as { mode?: unknown; hostNames?: unknown; secret?: unknown; repositories?: unknown }
  if (value !== null && typeof value === 'object' && value.mode !== undefined) {
    if (value.mode !== 'team') throw new Error('the launch context names an unknown mode')
    if ('secret' in value) throw new Error('the team launch context carries a secret; team mode has none')
    if (!Array.isArray(value.hostNames) || value.hostNames.length === 0) {
      throw new Error('the team launch context needs at least one host name')
    }
    for (const name of value.hostNames as unknown[]) {
      if (!isWellFormedHostName(name)) {
        throw new Error(
          `the team launch context has a host name that is not a lower-case DNS name with an optional port: ${JSON.stringify(name)}`
        )
      }
    }
    if (!Array.isArray(value.repositories) || value.repositories.length === 0) {
      throw new Error('the team launch context needs at least one repository')
    }
    return {
      mode: 'team',
      hostNames: [...(value.hostNames as string[])],
      repositories: parseRepositories(value.repositories)
    }
  }
  if (typeof value?.secret !== 'string' || !Array.isArray(value.repositories) || value.repositories.length === 0) {
    throw new Error('the launch context needs a secret and at least one repository')
  }
  return { secret: value.secret, repositories: parseRepositories(value.repositories) }
}

function parseRepositories(entries: unknown[]): LaunchRepository[] {
  return entries.map((entry: unknown) => {
    const e = entry as { root?: unknown; remote?: unknown; host?: unknown }
    if (
      typeof e?.root !== 'string' ||
      (!e.root.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(e.root)) ||
      !isRemote(e.remote) ||
      (e.host !== undefined && typeof e.host !== 'string')
    ) {
      throw new Error('the launch context has a malformed repository')
    }
    return { root: e.root, remote: e.remote ?? null, ...(typeof e.host === 'string' ? { host: e.host } : {}) }
  })
}

export type ConfigRead = { ok: true; team: TeamSettings } | { ok: false; message: string }

/**
 * The repository's settings, read from its own root with the checked rules: the repository file, else the
 * machine-wide file, else every default. A missing file is not a failure; an unreadable or invalid one is, never a
 * silent default. It never reads the working directory, so concurrent repositories cannot disturb each other.
 */
export function readConfig(root: string): ConfigRead {
  return openRootSettings(root, GLOBAL_CONFIG_PATH)
}

/** The runtime folder the repository's settings give it. */
function runtimeDirOf(repository: LaunchRepository, team: TeamSettings, deps: ResolveDeps): string {
  const runtimeDir = team.settings.get('runtimeDir') as string | undefined
  return resolveRuntimeDir({
    repo: repository.remote,
    localConfig: { runtimeDir },
    unattended: false,
    home: deps.home,
    repoRoot: repository.root
  })
}

export type ResolveDeps = { env?: Record<string, string | undefined>; home?: string }

/**
 * The folder one repository's run copies live in under a Log folder: `<owner>-<repo>`, or `unresolved` with no remote
 * identity — the layout the Log SDK's local copy writes (`repoSegment`, `copyFolder`). The SDK's writer is not imported
 * for it: a read-only app has no use for the writer.
 */
function repoFolderName(remote: RemoteIdentity | null): string {
  return remote ? `${remote.owner}-${remote.repo}` : 'unresolved'
}

function credentialMissing(headers: Record<string, string>, env: Record<string, string | undefined>): boolean {
  return credentialVarNames(headers).some((name) => !env[name])
}

function resolveSource(repository: LaunchRepository, deps: ResolveDeps): RepositorySource {
  const env = deps.env ?? process.env
  const read = readConfig(repository.root)
  if (!read.ok) return { ok: false, code: 'invalid_config', message: read.message }
  const { settings } = read.team
  if (settings.get('logs') === false) {
    return { ok: false, code: 'logs_disabled', message: 'this repository configures logs: false, so it records no Log' }
  }
  // `logs.otlp.url` names the server the repository's records go to: they are read back from its records route with the
  // read credential, never with the ingest headers `logs.otlp.headers` holds.
  const otlpUrl = settings.get('logs.otlp.url') as string | undefined
  if (otlpUrl !== undefined) {
    const readHeaders = settings.get('logs.readHeaders') as Record<string, string> | undefined
    if (readHeaders === undefined || Object.keys(readHeaders).length === 0) {
      return {
        ok: false,
        code: 'missing_read_credential',
        message:
          'the read credential is missing — logs.otlp is set but logs.readHeaders is not, so the records route cannot be read.'
      }
    }
    if (credentialMissing(readHeaders, env)) {
      return {
        ok: false,
        code: 'missing_read_credential',
        message: `the read credential is missing — set ${credentialVarNames(readHeaders).join(', ')} in the environment the Brain is launched from (the value is never shown).`
      }
    }
    return { ok: true, spec: { kind: 'server', url: otlpUrl.replace(/\/+$/, ''), readHeaders } }
  }
  // Otherwise the run copies the Log SDK keeps on this machine: a configured folder, else `<runtimeDir>/logs`. A
  // configured server address has no folder of its own.
  const configured =
    settings.get('logs.url') === undefined ? (settings.get('logs.folder') as string | undefined) : undefined
  const folderRoot = configured ?? join(runtimeDirOf(repository, read.team, deps), 'logs')
  return {
    ok: true,
    spec: { kind: 'folder', folderRoot, repoDir: join(folderRoot, repoFolderName(repository.remote)) }
  }
}

/** Where one repository's statistics are read from and kept: its local-copy folder and the statistics store. */
export type StatisticsPlace = { folder: string; storeDir: string }

/**
 * The repository's statistics place, from its own configuration: the same local-copy folder the Log source reads and
 * the store `vinaya stats` keeps under the runtime folder, so the Brain and the command share one store. `null` when the
 * configuration is unreadable or turns the Log off.
 */
export function statisticsPlaceOf(repository: LaunchRepository, deps: ResolveDeps = {}): StatisticsPlace | null {
  const read = readConfig(repository.root)
  if (!read.ok || read.team.settings.get('logs') === false) return null
  const { settings } = read.team
  const runtimeDir = runtimeDirOf(repository, read.team, deps)
  const configured =
    settings.get('logs.url') === undefined ? (settings.get('logs.folder') as string | undefined) : undefined
  return {
    folder: join(configured ?? join(runtimeDir, 'logs'), repoFolderName(repository.remote)),
    storeDir: statisticsStoreDir(runtimeDir)
  }
}

/** Where one repository's proposals are kept, and the limits its configuration sets for findings. */
export type FindingsPlace = {
  runtimeDir: string
  findings: { minRuns: number; count: number; rounds: number; minutes: number }
}

/** The repository's findings place, from its own configuration; `null` when that configuration is unreadable. */
export function findingsPlaceOf(repository: LaunchRepository, deps: ResolveDeps = {}): FindingsPlace | null {
  const read = readConfig(repository.root)
  if (!read.ok) return null
  const limit = (key: string) => read.team.settings.get(`findings.${key}`) as number
  return {
    runtimeDir: runtimeDirOf(repository, read.team, deps),
    findings: { minRuns: limit('minRuns'), count: limit('count'), rounds: limit('rounds'), minutes: limit('minutes') }
  }
}

/** Resolves every explicitly selected repository's Log source. Pure of the working directory and of the forge. */
export function resolveBrainRepositories(
  repositories: readonly LaunchRepository[],
  deps: ResolveDeps = {}
): BrainRepository[] {
  return repositories.map((repository) => {
    const silence = silenceOf(repository.root)
    return { ...repository, source: resolveSource(repository, deps), ...(silence ? { silence } : {}) }
  })
}

/** The repository's own quiet and presumed-dead times; `undefined` when it names neither or cannot be read. */
function silenceOf(root: string): BrainRepository['silence'] {
  const read = readConfig(root)
  if (!read.ok) return undefined
  const { settings } = read.team
  const names = ['missionControl.quietMinutes', 'missionControl.presumedDeadMinutes'] as const
  if (names.every((name) => settings.explain(name).source === 'default')) return undefined
  const [quiet, dead] = names.map((name) => settings.get(name) as number)
  return { quietMs: quiet! * 60_000, deadMs: dead! * 60_000 }
}

/** The browser-safe view of the resolved repositories. */
export function repositoryViews(repositories: readonly BrainRepository[]): RepositoryView[] {
  return repositories.map((r) => ({
    root: r.root,
    remote: r.remote ? `${r.remote.owner}/${r.remote.repo}` : null,
    source: r.source.ok
      ? { ok: true, kind: r.source.spec.kind }
      : { ok: false, code: r.source.code, message: r.source.message }
  }))
}
