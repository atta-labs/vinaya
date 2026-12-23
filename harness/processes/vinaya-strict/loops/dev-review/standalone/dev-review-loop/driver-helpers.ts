import type { VerdictObservation } from '@harness/workflow/tools/dev-review-policy/types'
import type { DeferredFindingEntry } from '@harness/workflow/tools/task-contract/forge/forge-write.js'
import type { IssueSurface } from '@harness/workflow/tools/task-contract/issue-validation'
import type { OpenedAgentConfigEntry } from '@harness/kernel/adapters/agents/own-config-paths.js'
import { agentOwnConfigDirs } from '@harness/kernel/adapters/agents/own-config-paths.js'
import { globCoversPath } from '@harness/workflow/tools/task-contract/issue-validation'
import { packageRoot } from '../../../../../../../apps/cli/src/lib/package-root.js'
import { resolve } from 'node:path'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { PROCESS_FOLDER_IN_CHECKOUT } from '../../run-control/task-run-engine.js'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/**
 * One round's deferred findings as tracking-Issue entries — each carrying the
 * reviewer that reported it (`v.role`, O1's "reviewer" field), taken straight
 * from the round's own verdict observations. The journal's `RoundRecord.deferred`
 * (`@attalabs/process-vinaya`) drops the role, and that type — like the summary that
 * renders it — is out of this task's Surface, so the role is captured here at
 * the one point it is still in hand, then accumulated per round by the loop.
 * The severity/location/reason are the same facts the summary lists, so the
 * two never disagree on the finding itself. Empty when the round deferred
 * nothing (O3).
 */
export function deferredEntriesForRound(round: number, verdicts: VerdictObservation[]): DeferredFindingEntry[] {
  const entries: DeferredFindingEntry[] = []
  for (const v of verdicts) {
    for (const f of v.findings) {
      if (f.deferred !== undefined) {
        entries.push({
          round,
          reviewer: v.role,
          severity: f.severity,
          location: f.location ?? '',
          reason: f.deferred,
          description: f.description ?? ''
        })
      }
    }
  }
  return entries
}

/**
 * The configuration directories of `agent` that `surface` opens for this
 * task, relative to the worktree. An `in:` entry opens a path only when it is
 * a literal path, or a literal path followed only by `/**`, and that path
 * equals or lies inside one of `agent`'s own configuration directories
 * (`agentOwnConfigDirs`): naming `.claude/rules` opens that folder, never the
 * rest of `.claude`. An entry with any other glob in it opens nothing, an
 * entry for another agent's configuration opens nothing for this one, and
 * `.mcp.json` never opens, because Surface entries are directories. An
 * opened path opens nothing when any `out:` entry equals it, lies inside it
 * or contains it — `globCoversPath`, the containment test the Issue's own
 * Surface checks use, where an exclusion wins over an inclusion. Empty when
 * `surface` is `null`: a task with no resolvable Surface names nothing.
 * Pure: the driver resolves the result against the worktree
 * (`resolveOpenedAgentConfigPaths`) before any grant.
 */
export function surfaceOpenedAgentConfigPaths(surface: IssueSurface | null, agent: string): OpenedAgentConfigEntry[] {
  if (!surface) return []
  const configDirs = agentOwnConfigDirs(agent)
  const opened = new Map<string, OpenedAgentConfigEntry>()
  for (const raw of surface.in) {
    const createIfMissing = raw.endsWith('/**')
    const path = createIfMissing ? raw.slice(0, -'/**'.length) : raw
    if (path.length === 0 || /[*?[\]{}!\\]/.test(path) || path.startsWith('/') || path.endsWith('/')) continue
    if (path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) continue
    if (!configDirs.some((dir) => path === dir || path.startsWith(`${dir}/`))) continue
    if (surface.out.some((glob) => globCoversPath(glob, path))) continue
    const prior = opened.get(path)
    opened.set(path, { path, createIfMissing: createIfMissing || prior?.createIfMissing === true })
  }
  return [...opened.values()]
}

/**
 * The publishing-instruction clause every Developer prompt and re-ask of the
 * review loop ends with — the same for both agents: the Developer publishes
 * only through the driver-run tools, holding no forge credential of its own.
 * The driver hosts the tools and runs every gate; it never commits, pushes or
 * opens on the Developer's behalf. The evaluation harness's change trials give
 * their Developer this same clause.
 */
export function publishingInstructionLine(): string {
  return 'publish only through the driver-run tools, which run outside your sandbox and hold the gates: `publish_changes` (pass your one-line `Type(scope): Description` commit header) to commit and push the task branch, `open_pull_request` (pass the full PR-report body) to open the pull request when none is open, `update_pull_request_body`/`refresh_evidence` for a body-only change, `read_pull_request` to read its state, its checks and the job-log tail of each failed check, and `run_checks` to run `vinaya-check --all`; you hold no `gh`/`git push` credential and the driver does not commit, push or open on your behalf.'
}

/**
 * Names this standalone run as the producer of every Log event it writes and
 * every event a process it launches writes: runner `standalone` at this CLI's
 * own package version, and the Vinaya process definition's id, `version` and
 * digest, read from its `process.yaml` through the process loader exactly as
 * the Engine runner reads them. The process definition and its loader sit
 * beside the CLI only in a checkout of this repository, and the loader is
 * imported from that checkout rather than bundled; a published CLI has
 * neither, so its process version and digest stay unset and read `null`,
 * never an invented value. Only a run calls this — a `vinaya` command a
 * person runs with no run keeps the header's own defaults.
 */
export async function setStandaloneLogIdentity(
  env: NodeJS.ProcessEnv = process.env,
  cliRoot: string = packageRoot(import.meta.resolve('@attalabs/vinaya/package.json'))
): Promise<void> {
  const packagePath = join(cliRoot, 'package.json')
  const pkg: unknown = JSON.parse(readFileSync(packagePath, 'utf8'))
  if (
    typeof pkg !== 'object' ||
    pkg === null ||
    !('version' in pkg) ||
    typeof pkg.version !== 'string' ||
    pkg.version === ''
  ) {
    throw new Error(`Cannot resolve the Vinaya CLI version from ${packagePath}`)
  }
  env.VINAYA_RUNNER_ID = 'standalone'
  env.VINAYA_RUNNER_VERSION = pkg.version
  const checkout = resolve(cliRoot, '../..')
  const loaderPath = join(checkout, 'harness', 'kernel', 'dev-process-socket', 'loader', 'load-process.ts')
  const processFolder = join(checkout, PROCESS_FOLDER_IN_CHECKOUT)
  if (!existsSync(join(checkout, '.git')) || !existsSync(loaderPath) || !existsSync(processFolder)) return
  const { loadProcess } = (await import(pathToFileURL(loaderPath).href)) as {
    loadProcess: (folder: string) => {
      identity: { id: string; version: string }
      digest: string
      flowKey?: string
      flowPath?: string
    }
  }
  const loaded = loadProcess(processFolder)
  env.VINAYA_PROCESS_ID = loaded.identity.id
  env.VINAYA_PROCESS_VERSION = loaded.identity.version
  env.VINAYA_PROCESS_DIGEST = loaded.digest
  // Which flow ran, as the Engine runner names it: the standalone loop runs the process's default flow, so the Log
  // compares the two runners — and the two flows — from one field.
  if (loaded.flowKey && loaded.flowPath) {
    const flowId = /^id:\s*(\S+)\s*$/m.exec(readFileSync(loaded.flowPath, 'utf8'))?.[1]
    env.VINAYA_FLOW = flowId ?? loaded.identity.id
    env.VINAYA_FLOW_VERSION = loaded.flowKey
  }
}
