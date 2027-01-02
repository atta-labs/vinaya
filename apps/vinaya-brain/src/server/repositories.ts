import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { schemaIssueDetail } from '../../../../harness/kernel/config/loader/config-loader.ts'
import { resolveLogsSetting } from '../../../../harness/kernel/config/schema/config-schema.ts'
import { logsOf, settingsFrom } from '../../../../harness/kernel/config/loader/config-provider.ts'
import { resolveRuntimeDir } from '../../../../harness/kernel/run-paths.ts'
import { MISSION_CONTROL_SETTINGS } from '@harness/kernel/config/catalogue.ts'
import { statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store.ts'
import {
  GLOBAL_CONFIG_PATH,
  LOCAL_CONFIG_FILENAME,
  VinayaConfigSchema
} from '../../../../harness/processes/vinaya-strict/integration/config/compose.ts'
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

export type ConfigRead =
  | { ok: true; config: ReturnType<typeof VinayaConfigSchema.parse> | null }
  | { ok: false; message: string }

/**
 * The repository's configuration, read from its own root with the checked rules: the repository file, else the
 * machine-wide file, else none. A missing file is `config: null`; an unreadable or invalid one is a failure, never a
 * silent default. It never reads the working directory, so concurrent repositories cannot disturb each other.
 */
export function readConfig(root: string): ConfigRead {
  const local = join(root, LOCAL_CONFIG_FILENAME)
  const path = existsSync(local) ? local : existsSync(GLOBAL_CONFIG_PATH) ? GLOBAL_CONFIG_PATH : null
  if (path === null) return { ok: true, config: null }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'))
  } catch (err) {
    return { ok: false, message: `${path} is not readable JSON (${(err as Error).message.split('\n')[0]})` }
  }
  const parsed = VinayaConfigSchema.safeParse(raw)
  if (!parsed.success)
    return { ok: false, message: `${path} is not a valid configuration (${schemaIssueDetail(parsed.error)})` }
  return { ok: true, config: parsed.data }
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
  const config = read.config
  if (config?.logs === false) {
    return { ok: false, code: 'logs_disabled', message: 'this repository configures logs: false, so it records no Log' }
  }
  const logs = config?.logs && typeof config.logs === 'object' ? config.logs : undefined
  // `logs.otlp` names the server the repository's records go to: they are read back from its records route with the
  // read credential, never with the ingest headers `logs.otlp.headers` holds.
  if (logs?.otlp) {
    const readHeaders = logs.readHeaders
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
    return { ok: true, spec: { kind: 'server', url: logs.otlp.url.replace(/\/+$/, ''), readHeaders } }
  }
  // Otherwise the run copies the Log SDK keeps on this machine: a configured folder, else `<runtimeDir>/logs`.
  const setting = resolveLogsSetting(logsOf(settingsFrom(config)))
  const folderRoot =
    setting && 'folder' in setting
      ? setting.folder
      : join(
          resolveRuntimeDir({
            repo: repository.remote,
            localSettings: settingsFrom(config),
            unattended: false,
            home: deps.home,
            repoRoot: repository.root
          }),
          'logs'
        )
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
  if (!read.ok || read.config?.logs === false) return null
  const runtimeDir = resolveRuntimeDir({
    repo: repository.remote,
    localSettings: settingsFrom(read.config),
    unattended: false,
    home: deps.home,
    repoRoot: repository.root
  })
  const setting = resolveLogsSetting(logsOf(settingsFrom(read.config)))
  const folderRoot = setting && 'folder' in setting ? setting.folder : join(runtimeDir, 'logs')
  return {
    folder: join(folderRoot, repoFolderName(repository.remote)),
    storeDir: statisticsStoreDir(runtimeDir)
  }
}

/** Where one repository's proposals are kept, and the limits its configuration sets for findings. */
export type FindingsPlace = {
  runtimeDir: string
  findings: ReturnType<typeof VinayaConfigSchema.parse>['findings']
}

/** The repository's findings place, from its own configuration; `null` when that configuration is unreadable. */
export function findingsPlaceOf(repository: LaunchRepository, deps: ResolveDeps = {}): FindingsPlace | null {
  const read = readConfig(repository.root)
  if (!read.ok) return null
  return {
    runtimeDir: resolveRuntimeDir({
      repo: repository.remote,
      localSettings: settingsFrom(read.config),
      unattended: false,
      home: deps.home,
      repoRoot: repository.root
    }),
    findings: read.config?.findings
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
  const set = read.ok ? read.config?.missionControl : undefined
  if (!set) return undefined
  const { quietMinutes, presumedDeadMinutes } = MISSION_CONTROL_SETTINGS
  return {
    quietMs: (set.quietMinutes ?? quietMinutes.default) * 60_000,
    deadMs: (set.presumedDeadMinutes ?? presumedDeadMinutes.default) * 60_000
  }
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
