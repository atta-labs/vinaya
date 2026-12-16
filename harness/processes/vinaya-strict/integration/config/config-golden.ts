/**
 * The configuration golden's renderer: for every configuration in the corpus —
 * the repository's own `vinaya.config.json`, every tracked `vinaya.config*.json`
 * fixture, and every configuration value the configuration tests parse
 * (`fixtures/config-golden/corpus.json`) — whether the schema accepts it, the
 * exact issues and text it refuses with, the parsed value it accepts, and what
 * every exported resolver returns for it.
 *
 * Two entry points read the same bytes through this module: the golden test
 * (`config-golden.test.ts`) and the review loop's `config-golden` generator,
 * which runs this file over an extracted tree that holds no git folder. The
 * tracked configuration paths are therefore an explicit input, never a `git
 * ls-files` read: the caller names them, and the renderer sorts them with the
 * repository's own file first.
 *
 * The snapshot's bytes are the repository formatter's output, so a generated
 * snapshot equals the checked-in one: `writeConfigGoldenSnapshot` formats the
 * file with the tree's own formatter and formatting rules.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  decisionRecordsPathIssue,
  isDefaultedAgentVendorPath,
  lintEnvDeclarations,
  loadTrustAnchorConfig,
  resolveAgentVendors,
  resolveCollisionThreshold,
  resolveGateCutovers,
  resolveLogsHeaderValues,
  resolveLogsSetting,
  resolveReleaseActor,
  resolveReviewPolicy,
  resolveRuntimeDirSetting,
  resolveSecurityScanCommand,
  resolveTaskRunner,
  resolveTrustAnchorLogsDestination,
  resolveTrustAnchorRuntimeDir,
  resolveTrustedPrincipals,
  type VinayaConfig,
  VinayaConfigSchema,
  VinayaConfigShape
} from './compose.js'

/** The repository root this renderer's own file sits in, used when a caller names no other root. */
export const GOLDEN_REPOSITORY_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..')

/** The folder holding the corpus and the recorded snapshot. */
export const GOLDEN_DIR = join(import.meta.dir, 'fixtures', 'config-golden')

/** The recorded snapshot's repository-relative path: the one file the `config-golden` generator writes. */
export const GOLDEN_SNAPSHOT_REL =
  'harness/processes/vinaya-strict/integration/config/fixtures/config-golden/snapshot.json'

const VENDOR_PATHS = [
  '.claude/commands/vinaya.md',
  '.gemini/commands/vinaya.toml',
  '.agents/skills/vinaya-developer/SKILL.md',
  '.claude/skills/vinaya-developer/SKILL.md',
  'README.md'
]
const HEADER_ENV = { VINAYA_LOG_TOKEN: 'write-token', VINAYA_LOG_READ_TOKEN: 'read-token' }

/** A resolver's answer, or the text it refuses with. */
function attempt(run: () => unknown): unknown {
  try {
    const value = run()
    return { value: value instanceof Set ? [...value] : (value ?? null) }
  } catch (err) {
    const kind = (err as { kind?: string }).kind
    return { error: (err as Error).message, ...(kind ? { kind } : {}) }
  }
}

/** What a trust-anchor read prints while it resolves, kept with its answer. */
function withStdout(run: () => unknown): { result: unknown; stdout: string } {
  const original = process.stdout.write.bind(process.stdout)
  let stdout = ''
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8')
    return true
  }) as typeof process.stdout.write
  try {
    return { result: attempt(run), stdout }
  } finally {
    process.stdout.write = original
  }
}

function resolved(config: VinayaConfig): Record<string, unknown> {
  const anchored = () => Buffer.from(JSON.stringify(config), 'utf-8').toString('base64')
  const logs = resolveLogsSetting(config)
  const decisionPath = config.decisionRecords?.path
  return {
    resolveReviewPolicy: attempt(() => resolveReviewPolicy(config)),
    resolveGateCutovers: attempt(() => resolveGateCutovers(config)),
    resolveCollisionThreshold: attempt(() => resolveCollisionThreshold(config)),
    resolveReleaseActor: attempt(() => resolveReleaseActor(config)),
    resolveSecurityScanCommand: attempt(() => resolveSecurityScanCommand(config)),
    resolveRuntimeDirSetting: attempt(() => resolveRuntimeDirSetting(config)),
    resolveTrustAnchorRuntimeDir: attempt(() =>
      resolveTrustAnchorRuntimeDir(resolveRuntimeDirSetting(config) ?? '/elsewhere', config)
    ),
    resolveLogsSetting: attempt(() => logs),
    resolveTrustAnchorLogsDestination: attempt(() =>
      resolveTrustAnchorLogsDestination(logs ?? { folder: '/elsewhere' }, config)
    ),
    resolveLogsHeaderValues: attempt(() =>
      resolveLogsHeaderValues(config.logs ? config.logs.headers : undefined, HEADER_ENV)
    ),
    resolveAgentVendors: attempt(() => resolveAgentVendors(config.managed)),
    isDefaultedAgentVendorPath: attempt(() =>
      VENDOR_PATHS.map((path) => isDefaultedAgentVendorPath(path, config.managed ?? {}))
    ),
    resolveTaskRunner: attempt(() => resolveTaskRunner(undefined, config)),
    lintEnvDeclarations: attempt(() => lintEnvDeclarations(config.checks)),
    decisionRecordsPathIssue: attempt(() =>
      decisionPath === undefined ? null : decisionRecordsPathIssue(decisionPath, config.proseGates?.doctrineRoot)
    ),
    resolveTrustedPrincipals: attempt(() => resolveTrustedPrincipals(anchored)),
    loadTrustAnchorConfig: withStdout(() => loadTrustAnchorConfig(anchored))
  }
}

/** The schema's whole answer for one value. */
function golden(value: unknown): Record<string, unknown> {
  const parsed = VinayaConfigSchema.safeParse(value)
  if (!parsed.success) {
    return {
      accepted: false,
      issues: parsed.error.issues.map((i) => ({ code: i.code, path: i.path, message: i.message })),
      detail: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    }
  }
  return { accepted: true, data: parsed.data, resolved: resolved(parsed.data) }
}

/** The configuration files among `tracked`, sorted, the repository's own first. */
export function trackedConfigFilesOf(tracked: readonly string[]): string[] {
  const files = tracked.filter((path) => /(^|\/)vinaya\.config[^/]*\.json$/.test(path)).sort()
  return ['vinaya.config.json', ...files.filter((path) => path !== 'vinaya.config.json')]
}

/** Every path git tracks in `root`, read from the working repository; the test's own input. */
export function trackedPathsOfRepository(root: string): string[] {
  const out = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 })
  if (out.status !== 0) throw new Error(`the tracked paths could not be read: ${String(out.stderr)}`)
  return out.stdout.split('\0').filter(Boolean)
}

/** The whole recorded answer for the tree at `root` whose tracked paths are `tracked`. */
export function renderConfigGolden(root: string, tracked: readonly string[]): Record<string, unknown> {
  const files: Record<string, unknown> = {}
  for (const path of trackedConfigFilesOf(tracked)) {
    files[path] = golden(JSON.parse(readFileSync(join(root, path), 'utf-8')))
  }
  const corpus = JSON.parse(readFileSync(join(GOLDEN_DIR, 'corpus.json'), 'utf-8')) as unknown[]
  return {
    shapeKeys: Object.keys(VinayaConfigShape),
    files,
    corpus: corpus.map((value) => ({ value, ...golden(value) }))
  }
}

/** Formats `file` with the tree's own formatter and rules, so the bytes equal what the repository records. */
function formatWithRepositoryRules(root: string, file: string): void {
  const run = spawnSync(join(root, 'node_modules', '.bin', 'biome'), ['format', '--write', file], {
    cwd: root,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, LANG: 'C' },
    encoding: 'utf-8'
  })
  if (run.status !== 0) throw new Error(`the snapshot could not be formatted: ${run.stdout}${run.stderr}`)
}

/** Writes the snapshot for `root` at `file`, formatted by the repository's rules. */
export function writeConfigGoldenSnapshot(root: string, tracked: readonly string[], file: string): void {
  writeFileSync(file, `${JSON.stringify(renderConfigGolden(root, tracked), null, 2)}\n`)
  formatWithRepositoryRules(root, file)
}

// The generator's entry: `--root <tree> --tracked <path>…` writes the snapshot inside the tree.
if (import.meta.main) {
  const args = process.argv.slice(2)
  const rootAt = args.indexOf('--root')
  const root = rootAt >= 0 ? (args[rootAt + 1] as string) : GOLDEN_REPOSITORY_ROOT
  const tracked: string[] = []
  args.forEach((arg, index) => {
    if (arg === '--tracked') tracked.push(args[index + 1] as string)
  })
  writeConfigGoldenSnapshot(root, tracked, join(root, GOLDEN_SNAPSHOT_REL))
}
