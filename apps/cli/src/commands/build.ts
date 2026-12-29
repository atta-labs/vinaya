import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { detectGitRepo, type RepoInfo } from '@harness/kernel/connectors/git/detect.js'
import { REVIEW_WORKFLOW_PATH } from '@harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.js'
import {
  GATE_TRIGGER_EVENT,
  GATE_TRIGGER_HEADING,
  GATE_TRIGGER_WORKFLOW_PATHS,
  readGateTriggerPolicy,
  readRepositoryIsPublic
} from '@harness/workflow/integration/gate-trigger-policy.js'
import { type BunCheck, refusedWithoutBun } from '../lib/require-bun.js'

/** The longest the reading of the review gate's trigger may delay a start. */
export const GATE_READ_LIMIT_MS = 10_000

/** What the reading needs: the checkout's repository and one GitHub REST read, which `signal` cuts off. */
export type GateReadDeps = {
  detectRepo: () => Promise<RepoInfo | null>
  readGitHub: (path: string, signal: AbortSignal) => Promise<unknown>
  limitMs?: number
}

export const LIVE_GATE_READ: GateReadDeps = {
  detectRepo: detectGitRepo,
  readGitHub: async (path, signal) => {
    const { stdout } = await promisify(execFile)('gh', ['api', path], { encoding: 'utf8', signal })
    return JSON.parse(stdout) as unknown
  }
}

/** True only when the repository has the review gate, is public, and its policies were read and block the gate. */
async function gateCannotStart(deps: GateReadDeps, signal: AbortSignal): Promise<boolean> {
  const repo = await deps.detectRepo()
  if (!repo?.owner || !existsSync(join(repo.repoRoot, REVIEW_WORKFLOW_PATH))) return false
  const read = (path: string) => deps.readGitHub(path, signal)
  if ((await readRepositoryIsPublic(read, repo.owner, repo.repo)) !== true) return false
  return (await readGateTriggerPolicy(read, repo.owner, repo.repo)) === 'blocked'
}

/**
 * Warns on standard error, before paid work, that the review gate cannot start. It never refuses: a reading that
 * fails or does not answer within the limit says nothing.
 */
export async function warnWhenGateCannotStart(deps: GateReadDeps): Promise<void> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const overdue = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(false)
    }, deps.limitMs ?? GATE_READ_LIMIT_MS)
  })
  const blocked = await Promise.race([gateCannotStart(deps, controller.signal).catch(() => false), overdue])
  clearTimeout(timer)
  if (!blocked) return
  console.error(
    'Warning: the review gate cannot start: this repository is public and no active Actions policy allows ' +
      `${GATE_TRIGGER_EVENT} for ${GATE_TRIGGER_WORKFLOW_PATHS.join(' and ')}, so its pull requests will not merge. ` +
      `\`vinaya init --dry-run --diff\` prints the repair under "${GATE_TRIGGER_HEADING}".`
  )
}

const USAGE = [
  'Usage: vinaya build <document> --agent <claude|codex> [--model <model>]',
  '   or: vinaya build --approve <fingerprint>',
  '',
  '--model names the model that plans the document and runs the batch; --approve keeps it. The plan review takes',
  '`planning.reviewModel` from vinaya.config.json.'
].join('\n')

type BuildInput = { document: string; agent: 'claude' | 'codex'; model?: string } | { approve: string }

/** Parses one document with `--agent`, or `--approve` alone; `null` for anything else. */
export function parseBuildArgs(args: readonly string[]): BuildInput | null {
  let parsed: {
    values: { agent?: string | undefined; approve?: string | undefined; model?: string | undefined }
    positionals: string[]
  }
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { agent: { type: 'string' }, approve: { type: 'string' }, model: { type: 'string' } }
    })
  } catch {
    return null
  }
  const { agent, approve, model } = parsed.values
  if (model !== undefined && !/^\S+$/.test(model)) return null
  const [document] = parsed.positionals
  if (approve !== undefined) {
    return agent === undefined && model === undefined && document === undefined && /^\S+$/.test(approve)
      ? { approve }
      : null
  }
  if (parsed.positionals.length !== 1 || !document || (agent !== 'claude' && agent !== 'codex')) return null
  return { document, agent, ...(model === undefined ? {} : { model }) }
}

/** Parse the document and its vendor, or the fingerprint to approve, then run the one build function. */
export async function buildCommand(
  args: string[],
  runBuild: (input: BuildInput) => Promise<{ kind: 'stopped' | 'started' | 'refused'; message: string }>,
  bun: BunCheck,
  gate: GateReadDeps = LIVE_GATE_READ
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const input = parseBuildArgs(args)
  if (input === null) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (refusedWithoutBun('build', bun)) return
  await warnWhenGateCannotStart(gate)
  const result = await runBuild(input)
  if (result.kind === 'refused') {
    console.error(result.message)
    process.exitCode = 3
  } else {
    process.stdout.write(`${result.message}\n`)
  }
}
