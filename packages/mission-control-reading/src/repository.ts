/**
 * One repository whose Log is read, and the place it is read from: the checkout or name it was given, its remote, and
 * its one source of OpenTelemetry records with the credential's `${VAR}` references still intact.
 */

export type RemoteIdentity = { owner: string; repo: string }

/** What the launcher resolved, from local git only, for one checkout. */
export type LaunchRepository = {
  root: string
  remote: RemoteIdentity | null
  /** The remote's host, only when it is not github.com. */
  host?: string
}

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

export type BrainRepository = LaunchRepository & {
  source: RepositorySource
  /** The repository's own quiet and presumed-dead times, when its configuration names them. */
  silence?: { quietMs: number; deadMs: number }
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
      `the read credential is missing — set ${missing.join(', ')} in the environment the Brain is launched from (the value is never shown).`
    )
  }
  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    resolved[key] = value.replace(VAR_REFERENCE, (_match, name: string) => env[name] ?? '')
  }
  return resolved
}
