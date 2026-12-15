/**
 * O4 (task-files-v1 6): a repository test proving no source file posts a log
 * comment or uploads a log artifact — the durable regression guard against a
 * later change reintroducing either. `log-callers.test.ts` already proves the
 * narrower "who may touch the outbox / call `log()`" claims; this file is the
 * one dedicated home for the broader, tracker/artifact-facing claim the O4
 * objective names, so a future PR looking for "does this repo still forbid
 * publishing telemetry to a tracker or a CI artifact" has exactly one file to
 * find, not a claim folded into a differently-scoped test.
 */

import { describe, expect, it } from 'bun:test'
import { COMMENT_MARKER_PREFIX } from '@harness/workflow/tools/legacy-markers.js'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import { BODY_CHECKS_WORKFLOW_PATH, buildInitOps, FORGE_SNAPSHOT_ARTIFACT_NAME } from '../../artifacts.js'
import type { VendoredVinaya } from '@harness/workflow/tools/self-host.js'

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', '..', '..')

function sourceFiles(dir: string, prefix: string): [string, string][] {
  const out: [string, string][] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    const abs = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') continue
    if (entry.isDirectory()) {
      out.push(...sourceFiles(abs, rel))
      continue
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue
    out.push([rel, abs])
  }
  return out
}

/** Every non-test `.ts`/`.tsx` file under `apps/cli/src`, `harness/kernel` and each `packages/<name>/src`, repo-relative — mirrors `log-callers.test.ts`'s own walker. */
function allSourceFiles(): [string, string][] {
  const out: [string, string][] = [
    ...sourceFiles(join(REPO_ROOT, 'apps/cli/src'), 'apps/cli/src'),
    ...sourceFiles(join(REPO_ROOT, 'harness/kernel'), 'harness/kernel')
  ]
  const packagesDir = join(REPO_ROOT, 'packages')
  for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue
    out.push(...sourceFiles(join(packagesDir, pkg.name, 'src'), `packages/${pkg.name}/src`))
  }
  return out
}

describe('no source file posts a log comment or uploads a log artifact (O4)', () => {
  const files = allSourceFiles()
  expect(files.length).toBeGreaterThan(0)

  it('no file constructs the tracker comment marker the deleted flush used to post', () => {
    // A real construction site interpolates a value right after the marker
    // prefix (the retired-prefix marker followed by an interpolation — the exact shape `logForFlush` used
    // to build); a doc comment describing the historical format in prose
    // (the retired-prefix log marker with its run id and sequence range, `store.ts`/`schema.ts`
    // still explain it for backward-compat reading) never contains that
    // interpolation and must not trip this check.
    const constructsMarker = new RegExp(`\x60<!--\\s*${COMMENT_MARKER_PREFIX.old}:log:\\$\\{`)
    const offenders = files.filter(([, abs]) => constructsMarker.test(readFileSync(abs, 'utf8'))).map(([rel]) => rel)
    expect(offenders).toEqual([])
  })

  it('the deleted flush and artifact modules are gone, not merely emptied', () => {
    const existing = new Set(files.map(([rel]) => rel))
    for (const rel of [
      'apps/cli/src/commands/log.ts',
      'apps/cli/src/lib/log-flush.ts',
      'apps/cli/src/lib/log-artifact.ts',
      `packages/${COMMENT_MARKER_PREFIX.old}-core/src/log/artifact.ts`
    ]) {
      expect(existing.has(rel), `${rel} should not exist`).toBe(false)
    }
  })

  it("no file defines the deleted flush's own chunking/posting functions", () => {
    // `\bflushOutbox\b` alone would still match the historical name inside
    // `flushOutboxToWebhook` — `log-webhook-drain.ts`'s own doc comment
    // legitimately names what it was renamed FROM (task-files-v1 6, O1) —
    // so `flushOutbox` is checked with a negative lookahead excluding that
    // one real collision, never a bare substring test.
    const deletedIdentifierPatterns = [
      /\bflushOutbox(?!ToWebhook)\b/,
      /\bplanFlush\b/,
      /\bexistingLogMarkers\b/,
      /\blogExportArtifactCommand\b/,
      /\blogCollectArtifactCommand\b/,
      /\bexportTaskLogArtifact\b/,
      /\bcollectTaskLogArtifact\b/,
      /\bvalidateTaskLogArtifact\b/
    ]
    const offenders = files
      .filter(([, abs]) => {
        const content = readFileSync(abs, 'utf8')
        return deletedIdentifierPatterns.some((pattern) => pattern.test(content))
      })
      .map(([rel]) => rel)
    expect(offenders).toEqual([])
  })

  it('no file references `actions/upload-artifact` but the generator, for the forge snapshot alone — the log-artifact upload step is deleted outright, not merely renamed', () => {
    // `artifacts.ts` emits exactly one upload: `vinaya-body-checks.yml`'s read
    // job handing the forge snapshot to its two check jobs. The workflow test
    // below holds every generated upload to that one artifact name.
    const allowlist = new Set([
      'harness/processes/vinaya-strict/integration/artifacts.ts',
      // This workflow uploads the selection read record, not a log.
      'packages/test-selection/src/setup-command.ts'
    ])
    const offenders = files
      .filter(([rel, abs]) => !allowlist.has(rel) && readFileSync(abs, 'utf8').includes('actions/upload-artifact'))
      .map(([rel]) => rel)
    expect(offenders).toEqual([])
  })

  it('no file runs the retired collector command — the one allowed mention of its workflow FILENAME is the stale-path constant `upgrade` uses to remove it from an adopter', () => {
    // `artifacts.ts`'s `TASK_LOG_COLLECTOR_WORKFLOW_PATH` constant deliberately
    // still names the retired file, so `vinaya upgrade` can find and delete it
    // from a repo that has it (see `apps/cli/specs/self-hosting.md` §
    // Retiring a managed file) — that is the file being named for removal,
    // never a caller invoking it.
    const allowlist = new Set(['harness/processes/vinaya-strict/integration/artifacts.ts'])
    const offenders = files
      .filter(([rel, abs]) => {
        if (allowlist.has(rel)) return false
        const content = readFileSync(abs, 'utf8')
        return content.includes('vinaya-task-log-collector') || content.includes('log collect-artifact')
      })
      .map(([rel]) => rel)
    expect(offenders).toEqual([])
  })
})

describe('the generated workflow set carries neither (O2/O4)', () => {
  function opsFor(selfHost: VendoredVinaya | null): ReturnType<typeof buildInitOps> {
    return buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
  }

  it('no generated workflow file uploads an artifact but the forge snapshot, or triggers on workflow_run', () => {
    const workflowOps = opsFor(null).filter(
      (o): o is Extract<typeof o, { kind: 'create-file' }> => o.kind === 'create-file' && o.path.endsWith('.yml')
    )
    expect(workflowOps.length).toBeGreaterThan(0)
    for (const op of workflowOps) {
      // Each upload step is followed by its `with:` block naming the artifact.
      const uploads = op.content.split('uses: actions/upload-artifact@').slice(1)
      for (const upload of uploads) {
        expect(upload, `${op.path} uploads an artifact other than the forge snapshot`).toMatch(
          new RegExp(`^v\\d+\\n\\s+with:\\n\\s+name: ${FORGE_SNAPSHOT_ARTIFACT_NAME}\\n`)
        )
      }
      expect(uploads.length, `${op.path} uploads more than the forge snapshot`).toBeLessThanOrEqual(
        op.path === BODY_CHECKS_WORKFLOW_PATH ? 1 : 0
      )
      expect(op.content, `${op.path} triggers on workflow_run`).not.toContain('workflow_run:')
    }
  })

  it('no generated op registers the collector workflow path', () => {
    const found = opsFor(null).find((o) => o.kind === 'create-file' && o.path.includes('task-log-collector'))
    expect(found).toBeUndefined()
  })
})

describe("this repository's own checked-in workflows carry neither (O2/O4)", () => {
  const workflowsDir = join(REPO_ROOT, '.github', 'workflows')

  it('no checked-in workflow file is the retired collector', () => {
    expect(existsSync(join(workflowsDir, 'vinaya-task-log-collector.yml'))).toBe(false)
  })

  // The one other `workflow_run` workflow re-runs an unacquired advisory macOS job: it reads no task log and writes
  // nothing but that job's re-run.
  const MACOS_RERUN_WORKFLOW = 'sandbox-conformance-macos-rerun.yml'

  it('no checked-in workflow but the macOS job re-run triggers on workflow_run — the collector was the only other one', () => {
    const names = readdirSync(workflowsDir).filter((n) => n.endsWith('.yml'))
    expect(names.length).toBeGreaterThan(0)
    for (const name of names.filter((n) => n !== MACOS_RERUN_WORKFLOW)) {
      const content = readFileSync(join(workflowsDir, name), 'utf8')
      expect(content, `${name} triggers on workflow_run`).not.toContain('workflow_run:')
    }
  })

  it("no checked-in workflow uploads or references a task-log artifact — this repo's own hand-written ci.yml uploads an UNRELATED shared build artifact, which this check must not flag", () => {
    const names = readdirSync(workflowsDir).filter((n) => n.endsWith('.yml'))
    for (const name of names) {
      const content = readFileSync(join(workflowsDir, name), 'utf8')
      expect(content, `${name} references vinaya-task-log`).not.toContain('vinaya-task-log')
      expect(content, `${name} exports a task-log artifact`).not.toContain('log export-artifact')
    }
  })
})
