import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { schemaIssueDetail } from '../../../../harness/kernel/config/loader/config-loader.ts'
import { resolveLogsSetting } from '../../../../harness/kernel/config/schema/config-schema.ts'
import { resolveRuntimeDir } from '../../../../harness/kernel/run-paths.ts'
import {
  GLOBAL_CONFIG_PATH,
  LOCAL_CONFIG_FILENAME,
  VinayaConfigSchema
} from '../../../../harness/processes/vinaya-strict/integration/config/compose.ts'

/**
 * The repositories one Studio launch observes. The launcher names each checkout explicitly; this module turns every one
 * into the one source of OpenTelemetry records the picture service follows, using the repository's own configuration
 * under its own root, and reads the branch checked out there from the root's git head file. Nothing here scans the
 * machine, changes the working directory, runs git, or reads the forge. This file runs under Node as shipped.
 */

export type RemoteIdentity = { owner: string; repo: string }

/**
 * The name a repository has on the wire and in a task page's address: `<owner>/<repo>`. A repository with no remote has
 * no id; nothing stands in for it. The live socket and the terminal endpoint both derive it here.
 */
export function repositoryWireId(repository: { remote: RemoteIdentity | null }): string | null {
  return repository.remote ? `${repository.remote.owner}/${repository.remote.repo}` : null
}

/** What the launcher resolved, from local git only, for one checkout. */
export type LaunchRepository = { root: string; remote: RemoteIdentity | null }

/** The server-only startup context the launcher writes to the server's standard input. */
export type LaunchContext = { secret: string; repositories: LaunchRepository[] }

/** Why a repository has no usable Log source. A failure is reported; no other source is ever chosen instead. */
export type SourceFailureCode = 'invalid_config' | 'missing_read_credential' | 'logs_disabled'

export type LogSourceSpec =
  /** The repository's Log folder: `repoDir` holds each run's local copy, `<run>~<writer>~<index>.<signal>.jsonl`. */
  | { kind: 'folder'; folderRoot: string; repoDir: string }
  | {
      kind: 'server'
      /** `logs.otlp.url`: the repository's OpenTelemetry routes on its Log server; the records route is `<url>/records`. */
      url: string
      /** Raw `logs.readHeaders`, `${VAR}` references intact. Resolved only on the server to read; never sent to a browser. */
      readHeaders: Record<string, string>
    }

export type RepositorySource =
  | { ok: true; spec: LogSourceSpec }
  | { ok: false; code: SourceFailureCode; message: string }

/** `branch` is the branch checked out at the root, `null` when the head file is missing, detached or unreadable. */
export type StudioRepository = LaunchRepository & { source: RepositorySource; branch: string | null }

/** What a browser may see of one repository: never a header, a value, or a credential name's value. */
export type RepositoryView = {
  root: string
  remote: string | null
  branch: string | null
  source: { ok: true; kind: 'folder' | 'server' } | { ok: false; code: SourceFailureCode; message: string }
}

function isRemote(value: unknown): value is RemoteIdentity | null {
  if (value === null) return true
  const v = value as { owner?: unknown; repo?: unknown }
  return typeof v === 'object' && typeof v.owner === 'string' && typeof v.repo === 'string'
}

/** Reads the launcher's startup context; throws a message naming what is wrong. */
export function parseLaunchContext(text: string): LaunchContext {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('the launch context is not JSON')
  }
  const value = raw as { secret?: unknown; repositories?: unknown }
  if (typeof value?.secret !== 'string' || !Array.isArray(value.repositories) || value.repositories.length === 0) {
    throw new Error('the launch context needs a secret and at least one repository')
  }
  const repositories = value.repositories.map((entry: unknown) => {
    const e = entry as { root?: unknown; remote?: unknown }
    if (
      typeof e?.root !== 'string' ||
      (!e.root.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(e.root)) ||
      !isRemote(e.remote)
    ) {
      throw new Error('the launch context has a malformed repository')
    }
    return { root: e.root, remote: e.remote ?? null }
  })
  return { secret: value.secret, repositories }
}

type ConfigRead =
  | { ok: true; config: ReturnType<typeof VinayaConfigSchema.parse> | null }
  | { ok: false; message: string }

/**
 * The repository's configuration, read from its own root with the checked rules: the repository file, else the
 * machine-wide file, else none. A missing file is `config: null`; an unreadable or invalid one is a failure, never a
 * silent default. It never reads the working directory, so concurrent repositories cannot disturb each other.
 */
function readConfig(root: string): ConfigRead {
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

const VAR_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** The `${VAR}` names a header template references, sorted — never a value. */
export function credentialVarNames(headers: Record<string, string>): string[] {
  const names = new Set<string>()
  for (const value of Object.values(headers)) {
    for (const match of value.matchAll(VAR_REFERENCE)) names.add(match[1] as string)
  }
  return [...names].sort()
}

function credentialMissing(headers: Record<string, string>, env: Record<string, string | undefined>): boolean {
  return credentialVarNames(headers).some((name) => !env[name])
}

/**
 * The read headers with every `${VAR}` replaced by its value in `env`, for one request made on the server. Throws,
 * naming the variables and never a value, when one has no value.
 */
export function resolveReadHeaders(
  headers: Record<string, string>,
  env: Record<string, string | undefined>
): Record<string, string> {
  const missing = credentialVarNames(headers).filter((name) => !env[name])
  if (missing.length > 0) {
    throw new Error(
      `the read credential is missing — set ${missing.join(', ')} in the environment Studio is launched from (the value is never shown).`
    )
  }
  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    resolved[key] = value.replace(VAR_REFERENCE, (_match, name: string) => env[name] ?? '')
  }
  return resolved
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
        message: `the read credential is missing — set ${credentialVarNames(readHeaders).join(', ')} in the environment Studio is launched from (the value is never shown).`
      }
    }
    return { ok: true, spec: { kind: 'server', url: logs.otlp.url.replace(/\/+$/, ''), readHeaders } }
  }
  // Otherwise the run copies the Log SDK keeps on this machine: a configured folder, else `<runtimeDir>/logs`.
  const setting = resolveLogsSetting(config)
  const folderRoot =
    setting && 'folder' in setting
      ? setting.folder
      : join(
          resolveRuntimeDir({
            repo: repository.remote,
            localConfig: config,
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

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf-8')
  } catch {
    return null
  }
}

const BRANCH_REF = /^ref: refs\/heads\/(\S+)\s*$/

/**
 * The branch checked out at `root`, read from its git head file without running git: `<root>/.git/HEAD`, or, for a
 * linked worktree whose `.git` is a file naming its git directory (`gitdir: <path>`), that directory's `HEAD`. A missing
 * or unreadable file, a detached head, or anything else that is not a branch reference is `null`.
 */
export function readCheckedOutBranch(root: string): string | null {
  const dotGit = join(root, '.git')
  let gitDir: string
  try {
    if (statSync(dotGit).isDirectory()) gitDir = dotGit
    else {
      const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? '')?.[1]
      if (!pointer) return null
      gitDir = isAbsolute(pointer) ? pointer : resolve(root, pointer)
    }
  } catch {
    return null
  }
  const head = readText(join(gitDir, 'HEAD'))
  return head === null ? null : (BRANCH_REF.exec(head)?.[1] ?? null)
}

/** Resolves every explicitly selected repository's Log source and branch. Pure of the working directory and of the forge. */
export function resolveStudioRepositories(
  repositories: readonly LaunchRepository[],
  deps: ResolveDeps = {}
): StudioRepository[] {
  return repositories.map((repository) => ({
    ...repository,
    source: resolveSource(repository, deps),
    branch: readCheckedOutBranch(repository.root)
  }))
}

/** The browser-safe view of the resolved repositories. */
export function repositoryViews(repositories: readonly StudioRepository[]): RepositoryView[] {
  return repositories.map((r) => ({
    root: r.root,
    remote: r.remote ? `${r.remote.owner}/${r.remote.repo}` : null,
    branch: r.branch,
    source: r.source.ok
      ? { ok: true, kind: r.source.spec.kind }
      : { ok: false, code: r.source.code, message: r.source.message }
  }))
}
