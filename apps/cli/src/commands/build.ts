import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { detectGitRepo, type RepoInfo } from '@harness/kernel/connectors/git/detect.js'
import { inspectGitHook, isGitHook, managedBlockEncoding, resolveManagedBlockPath } from '@harness/kernel/gates/ops.js'
import { REVIEW_WORKFLOW_PATH } from '@harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.js'
import { type BunCheck, refusedWithoutBun } from '../lib/require-bun.js'

/** The longest the reading of the review gate's trigger may delay a start. */
export const GATE_READ_LIMIT_MS = 10_000

/** What the command line's entry hands the warning: the reading of the Actions policies and its wording. */
export type GateTrigger = {
  event: string
  files: readonly string[]
  heading: string
  isPublic: (read: (path: string) => Promise<unknown>, owner: string, repo: string) => Promise<boolean | 'unknown'>
  policy: (
    read: (path: string) => Promise<unknown>,
    owner: string,
    repo: string
  ) => Promise<'allowed' | 'blocked' | 'unknown'>
  /** The environment keys a batch sets on the processes it starts itself. */
  batchProcessKeys: readonly string[]
}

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

/** The warning, only when the repository has the review gate, is public, and its policies were read and block it. */
async function gateWarning(
  trigger: GateTrigger,
  repo: RepoInfo | null,
  deps: GateReadDeps,
  signal: AbortSignal
): Promise<string | null> {
  if (!repo?.owner || !existsSync(join(repo.repoRoot, REVIEW_WORKFLOW_PATH))) return null
  const read = (path: string) => deps.readGitHub(path, signal)
  if ((await trigger.isPublic(read, repo.owner, repo.repo)) !== true) return null
  if ((await trigger.policy(read, repo.owner, repo.repo)) !== 'blocked') return null
  return (
    'Warning: the review gate cannot start: this repository is public and no active Actions policy allows ' +
    `${trigger.event} for ${trigger.files.join(' and ')}, so its pull requests will not merge. ` +
    `\`vinaya init --dry-run --diff\` prints the repair under "${trigger.heading}".`
  )
}

/**
 * True only for a hook that is not there, or a shell script without Vinaya's part. A hook that cannot be read, one in
 * another language and one with unclear marker lines are doctor's matter: `vinaya upgrade` does not repair them.
 */
function hookLostItsPart(repoRoot: string, block: HookBlock): boolean {
  try {
    const file = resolveManagedBlockPath(repoRoot, block.path)
    const content = readFileSync(file, managedBlockEncoding(block.marker, block.comment))
    const op = { ...block, kind: 'managed-block' as const, body: '', group: 'hooks' }
    return inspectGitHook(op, content).state === 'missing'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

type HookBlock = { path: string; marker: string; comment: 'hash' }

/** The git hooks `vinaya.config.json` records as installed. Throws when the file cannot be read as JSON. */
function recordedGitHooks(repoRoot: string): HookBlock[] {
  const config = JSON.parse(readFileSync(join(repoRoot, 'vinaya.config.json'), 'utf8')) as {
    managed?: { blocks?: unknown }
  }
  const blocks: unknown = config.managed?.blocks
  if (!Array.isArray(blocks)) return []
  return (blocks as Partial<HookBlock>[]).filter(
    (block): block is HookBlock =>
      typeof block?.path === 'string' &&
      typeof block.marker === 'string' &&
      block.comment === 'hash' &&
      isGitHook(block.marker, block.comment)
  )
}

/** The warning naming each git hook the installation recorded that no longer runs Vinaya's checks. Reads files only. */
function lostHooksWarning(repoRoot: string): string | null {
  const lost = recordedGitHooks(repoRoot).filter((block) => hookLostItsPart(repoRoot, block))
  if (lost.length === 0) return null
  return (
    `Warning: Vinaya's part is gone from ${[...new Set(lost.map((block) => block.path))].join(', ')}, so commits or ` +
    "pushes run without Vinaya's checks on this computer. `vinaya upgrade` repairs it."
  )
}

/**
 * Warns on standard error, before paid work, that a git hook lost Vinaya's part and that the review gate cannot start.
 * It never refuses: a reading that fails or does not answer within the limit says nothing, and the hooks' warning does
 * not wait for the gate's reading. A process the batch started itself says nothing: the command that started the batch
 * already told the person.
 */
export async function warnWhenGateCannotStart(
  loadTrigger: () => Promise<GateTrigger>,
  deps: GateReadDeps = LIVE_GATE_READ
): Promise<void> {
  const cutOff = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const overdue = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      cutOff.abort()
      resolve(null)
    }, deps.limitMs ?? GATE_READ_LIMIT_MS)
  })
  const loaded = Promise.resolve().then(loadTrigger)
  let detected: Promise<RepoInfo | null> | undefined
  const repository = () => {
    detected ??= deps.detectRepo()
    return detected
  }
  const startedByBatch = (trigger: GateTrigger) =>
    trigger.batchProcessKeys.some((key) => process.env[key] !== undefined)
  const hooks = async () => {
    // Without the trigger the batch's marks are unknown: the hooks' warning is still given.
    const trigger = await loaded.catch(() => null)
    if (trigger !== null && startedByBatch(trigger)) return null
    const repo = await repository()
    return repo === null ? null : lostHooksWarning(repo.repoRoot)
  }
  const gate = async () => {
    const trigger = await loaded
    if (startedByBatch(trigger)) return null
    return gateWarning(trigger, await repository(), deps, cutOff.signal)
  }
  const reading = gate().catch(() => null)
  const lost = await Promise.race([hooks().catch(() => null), overdue])
  if (lost !== null) console.error(lost)
  const warning = await Promise.race([reading, overdue])
  clearTimeout(timer)
  if (warning !== null) console.error(warning)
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
  warnGate: () => Promise<void>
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
  await warnGate()
  const result = await runBuild(input)
  if (result.kind === 'refused') {
    console.error(result.message)
    process.exitCode = 3
  } else {
    process.stdout.write(`${result.message}\n`)
  }
}
