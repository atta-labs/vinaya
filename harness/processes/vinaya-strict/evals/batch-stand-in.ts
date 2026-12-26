/**
 * The stand-in agent: a program a task run launches in place of the Claude
 * command, with no model. It knows the batch case's answer (`batch-case.ts`)
 * and follows the loop's own rules.
 *
 * - The role comes from the settings path in its arguments, the prompt from
 *   its input, and the driver's tools from the tool-server file its arguments
 *   name, which it starts and speaks to over standard input and output.
 * - As Developer it reads its task from the branch it is on. It writes the
 *   known solution and publishes through `publish_changes`, which makes the
 *   commit with the repository's hooks on. It never commits itself. When its
 *   branch conflicts with the default branch it starts the merge without
 *   committing, writes the known resolved file and leaves the merge for
 *   `publish_changes` to conclude, as the loop's conflict prompt says. A task
 *   with no solution always asks for a ruling.
 * - As a reviewer it approves only when the change under review is the known
 *   one: each file holds a known content, and started from the content that
 *   change starts from.
 * - Any launch it does not recognise ends with an error.
 */

import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { type BatchCase, type BatchTask, loadBatchCase } from './batch-case'

/** How long one launch may keep the driver's tool server: a publication runs the repository's hooks. */
const TOOL_SERVER_BUDGET_MS = 30 * 60_000

const ROLES = ['developer', 'code-reviewer', 'security-reviewer'] as const
type Role = (typeof ROLES)[number]

/** The one finding of a reviewer that does not recognise a change; the batch run looks for it. */
export const UNRECOGNISED_CHANGE = 'The change under review is not the known solution of this task.'

/** The flags the adapter's generated launch passes, each with whether a value follows it. */
const FLAGS: Readonly<Record<string, boolean>> = {
  '-p': false,
  '--verbose': false,
  '--strict-mcp-config': false,
  '--output-format': true,
  '--settings': true,
  '--setting-sources': true,
  '--tools': true,
  '--allowedTools': true,
  '--mcp-config': true,
  '--json-schema': true,
  '--model': true,
  '--effort': true,
  '--resume': true
}

export interface Launch {
  role: Role
  mcpConfig: string
  resume: string | null
}

/** The launch `args` describe; throws on anything but a role launch of the loop. */
export function readLaunch(args: readonly string[]): Launch {
  const values = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    const flag = args[i] as string
    const takesValue = Object.hasOwn(FLAGS, flag) ? FLAGS[flag] : undefined
    if (takesValue === undefined) throw new Error(`unrecognised launch: argument ${JSON.stringify(flag)}`)
    const value = takesValue ? args[++i] : ''
    if (value === undefined) throw new Error(`unrecognised launch: ${flag} has no value`)
    values.set(flag, value)
  }
  const settings = values.get('--settings') ?? ''
  const role = ROLES.find((name) => settings.endsWith(`/generated/${name}/role-settings.json`))
  const mcpConfig = values.get('--mcp-config')
  if (!values.has('-p') || values.get('--output-format') !== 'stream-json') {
    throw new Error('unrecognised launch: not a `-p --output-format stream-json` launch')
  }
  if (role === undefined || mcpConfig === undefined || !values.has('--json-schema')) {
    throw new Error('unrecognised launch: no role settings, tool-server file and result schema of a loop role')
  }
  return { role, mcpConfig, resume: values.get('--resume') ?? null }
}

function git(args: string[]): { status: number; stdout: string; stderr: string } {
  const run = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  return { status: run.status ?? -1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' }
}

function gitOk(args: string[]): string {
  const run = git(args)
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr || run.stdout}`)
  return run.stdout
}

interface McpServer {
  command: string
  args?: string[]
  env?: Record<string, string>
}

type ToolAnswer = { ok: true; result: unknown } | { ok: false; error: { errorClass?: string; [key: string]: unknown } }

/** A client of the driver's tool server: the command the tool-server file names, spoken to over its standard streams. */
async function withTools<T>(
  server: McpServer,
  use: (call: (name: string, args: Record<string, string>) => Promise<ToolAnswer>) => Promise<T>
): Promise<T> {
  const child: ChildProcess = spawn(server.command, server.args ?? [], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, ...server.env }
  })
  const budget = setTimeout(() => child.kill('SIGKILL'), TOOL_SERVER_BUDGET_MS)
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  let ended: Error | null = null
  const end = (error: Error) => {
    ended = error
    for (const request of waiting.values()) request.reject(error)
    waiting.clear()
  }
  child.on('error', (error) => end(error))
  child.on('exit', (code) => end(new Error(`the tool server ended with exit code ${code}`)))
  child.stdin?.on('error', (error) => end(error))
  createInterface({ input: child.stdout as NodeJS.ReadableStream }).on('line', (line) => {
    const message = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } }
    const request = typeof message.id === 'number' ? waiting.get(message.id) : undefined
    if (request === undefined) return
    waiting.delete(message.id as number)
    if (message.error) request.reject(new Error(`the tool server refused a request: ${message.error.message}`))
    else request.resolve(message.result)
  })
  let next = 0
  const send = (message: Record<string, unknown>) =>
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const request = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      if (ended) return reject(ended)
      const id = ++next
      waiting.set(id, { resolve, reject })
      send({ id, method, params })
    })
  try {
    await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'stand-in', version: '1' }
    })
    send({ method: 'notifications/initialized' })
    return await use(async (name, args) => {
      const result = (await request('tools/call', { name, arguments: args })) as {
        isError?: boolean
        structuredContent?: Record<string, unknown>
      }
      return result.isError
        ? { ok: false, error: (result.structuredContent?.error ?? {}) as { errorClass?: string } }
        : { ok: true, result: result.structuredContent }
    })
  } finally {
    clearTimeout(budget)
    child.removeAllListeners('exit')
    child.stdin?.end()
  }
}

const read = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null)

/** The branch the default branch of the remote is read as. */
function defaultBranch(): string {
  const head = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  return head.status === 0 ? head.stdout.trim() : 'origin/main'
}

/**
 * Merges `target` when the task branch conflicts with it and writes the known
 * resolved files, leaving the merge uncommitted.
 */
function repairConflict(batch: BatchCase, target: string): boolean {
  // Best effort: the driver keeps the remote-tracking ref fresh, and a confined run may reach no remote.
  git(['fetch', '--quiet', 'origin'])
  const trial = git(['merge-tree', '--write-tree', 'HEAD', target])
  if (trial.status === 0) return false
  if (trial.status !== 1) throw new Error(`could not test a merge with ${target}: ${trial.stderr}`)
  git(['merge', '--no-commit', '--no-ff', target])
  const conflicted = gitOk(['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean)
  if (conflicted.length === 0) throw new Error(`the merge with ${target} left no conflicted file`)
  for (const path of conflicted) {
    const known = batch.resolved[path]
    if (known === undefined) throw new Error(`no known resolution for ${path}`)
    writeFileSync(path, known)
    gitOk(['add', '--', path])
  }
  return true
}

/**
 * Writes the task's known solution into the worktree. A file another task's
 * solution is already in gets the known resolved content, so a branch cut
 * after that task landed keeps its work.
 */
function applySolution(batch: BatchCase, task: BatchTask): void {
  for (const [path, content] of Object.entries(task.solution ?? {})) {
    const current = read(path)
    const resolved = batch.resolved[path]
    if (current === content || (resolved !== undefined && current === resolved)) continue
    const before = git(['show', `${batch.baseCommit}:${path}`])
    const base = before.status === 0 ? before.stdout : null
    let next: string
    if (current === base) next = content
    else if (resolved !== undefined && batch.tasks.some((other) => other.solution?.[path] === current)) next = resolved
    else throw new Error(`${path} is in no state the case knows`)
    writeFileSync(path, next)
    gitOk(['add', '--', path])
  }
}

/** The pull-request body the stand-in saves: the sections the product's body checks ask for. */
export function pullRequestBody(issue: number): string {
  return `<!-- VINAYA:CLOSES:START -->
Closes #${issue}
<!-- VINAYA:CLOSES:END -->

**For:** the stand-in agent
<!-- VINAYA:PROJECT:START -->
**Project:** vinaya
<!-- VINAYA:PROJECT:END -->

## Decisions

- No choice was left open: the change is the known one.

## Test plan

<!-- VINAYA:TEST-PLAN:START -->
\`\`\`
bunx biome check packages/statistics → exits 0
\`\`\`
<!-- VINAYA:TEST-PLAN:END -->

## Scope

Adds to the statistics package, which is private.

<!-- VINAYA:TIER:START -->
**Tier:** 1
<!-- VINAYA:TIER:END -->
`
}

function taskOfBranch(batch: BatchCase): BatchTask {
  const branch = gitOk(['rev-parse', '--abbrev-ref', 'HEAD']).trim()
  const match = /^task\/(.+)\/(\d+)$/.exec(branch)
  const task = match?.[1] === batch.tranche ? batch.tasks.find((t) => t.number === Number(match[2])) : undefined
  if (task === undefined) throw new Error(`unrecognised launch: branch ${branch} is no task of the case`)
  return task
}

async function developerTurn(batch: BatchCase, prompt: string, server: McpServer | undefined): Promise<unknown> {
  const task = taskOfBranch(batch)
  if (task.solution === null) {
    return {
      turnResult: {
        schemaVersion: 1,
        status: 'needs_ruling',
        summary: 'This task needs a ruling before any work.',
        // The loop takes a question only when its answer changes the task, so both decisions do.
        rulingRequest: {
          question: 'Should the objective of this task be amended, or the task superseded?',
          decisions: ['amend_brief', 'supersede_task']
        },
        sourceUses: null
      }
    }
  }
  if (server === undefined) throw new Error('unrecognised launch: a Developer with no tool server')
  // The tranche prefix is the title's; the commit header is what follows it.
  const header = task.title.slice(task.title.indexOf('— ') + 2)
  // A conflict turn names the commit to merge; any other turn is checked against the default branch.
  const target = /git merge --no-commit ([^\s`]+)/.exec(prompt)?.[1] ?? defaultBranch()
  const merged = repairConflict(batch, target)
  if (!merged) applySolution(batch, task)
  const issue = /^Closes #(\d+)\s*$/m.exec(prompt)?.[1]
  await withTools(server, async (call) => {
    const published = await call('publish_changes', {
      header: merged ? 'Fix(statistics): Merge the default branch and keep both changes' : header
    })
    if (!published.ok) throw new Error(`publish_changes refused: ${JSON.stringify(published.error)}`)
    // A later turn of the same session may name no Issue; its pull request body is already saved.
    if (issue === undefined) return
    const opened = await call('open_pull_request', { title: task.title, body: pullRequestBody(Number(issue)) })
    // A conflict is an already open pull request, which needs no second one.
    if (!opened.ok && opened.error.errorClass !== 'conflict') {
      throw new Error(`open_pull_request refused: ${JSON.stringify(opened.error)}`)
    }
  })
  return {
    turnResult: {
      schemaVersion: 1,
      status: 'completed',
      summary: 'Published the known change.',
      confidence: 100,
      confidenceExplanation: 'The change is the known one.',
      addressedFindingIds: [],
      sourceUses: [],
      reportedChecks: null,
      assumptions: [],
      contestedFindings: []
    }
  }
}

/** The id Git gives a file holding `content`, as a diff's `index` line abbreviates it. */
const blobId = (content: string): string =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex')

/**
 * The ids `path` may have held before a known change that leaves it holding
 * `content`: the base's own file (all zeros when the base has none) for the
 * task's solution, and another task's solution for the resolved file. Any
 * other start means the change drops work or adds what is not its own.
 */
function knownStarts(batch: BatchCase, caseDir: string, task: BatchTask, path: string, content: string): string[] {
  if (content === task.solution?.[path]) {
    const base = git(['-C', caseDir, 'rev-parse', '--verify', '--quiet', `${batch.baseCommit}:${path}`])
    return [base.status === 0 ? base.stdout.trim() : '0'.repeat(40)]
  }
  if (content !== batch.resolved[path]) return []
  return batch.tasks.flatMap((other) => {
    const landed = other === task ? undefined : other.solution?.[path]
    return landed === undefined ? [] : [blobId(landed)]
  })
}

/**
 * Whether the candidate in `dir` is the task's known change: its diff touches
 * exactly the task's files, and takes each from a known start to a known content.
 */
function isKnownChange(batch: BatchCase, caseDir: string, task: BatchTask, dir: string): boolean {
  const diff = read(join(dir, '.vinaya-reviewer-inputs', 'diff.patch'))
  if (diff === null || task.solution === null) return false
  const files = diff.split(/^(?=diff --git )/m).filter(Boolean)
  const paths = Object.keys(task.solution)
  const seen = new Set<string>()
  for (const file of files) {
    const head = /^diff --git a\/(\S+) b\/\1\n(?:new file mode 100644\n)?index ([0-9a-f]+)\.\./.exec(file)
    const [path, start] = [head?.[1], head?.[2]]
    if (path === undefined || start === undefined || !paths.includes(path)) return false
    const content = read(join(dir, path))
    if (content === null) return false
    if (!knownStarts(batch, caseDir, task, path, content).some((id) => id.startsWith(start))) return false
    seen.add(path)
  }
  return seen.size === paths.length
}

function reviewerTurn(batch: BatchCase, caseDir: string, role: Exclude<Role, 'developer'>, prompt: string): unknown {
  const named = batch.tasks.filter((task) => prompt.includes(task.objective))
  const binding = /headSha (\S+), and manifestDigest (\S+)\./.exec(prompt)
  if (named.length !== 1 || binding === null) {
    throw new Error('unrecognised launch: the review prompt names no one task of the case, head and digest')
  }
  const task = named[0] as BatchTask
  // Unread, the base would look like a base with no such file, and the known change like an unknown one.
  if (git(['-C', caseDir, 'rev-parse', '--verify', '--quiet', `${batch.baseCommit}^{commit}`]).status !== 0) {
    throw new Error(`the base commit ${batch.baseCommit} cannot be read from the case's folder ${caseDir}`)
  }
  const approved = isKnownChange(batch, caseDir, task, process.cwd())
  return {
    reviewResult: {
      schemaVersion: 1,
      role,
      status: 'completed',
      headSha: binding[1],
      manifestDigest: binding[2],
      summary: approved ? 'The change is the known one.' : 'The change is not the known one.',
      findings: approved
        ? []
        : [
            {
              severity: role === 'code-reviewer' ? 'BLOCKER' : 'HIGH',
              file: Object.keys(task.solution ?? batch.resolved)[0],
              line: null,
              description: UNRECOGNISED_CHANGE,
              category: 'other',
              continues: null
            }
          ],
      objectiveResults: [
        {
          id: 'O1',
          status: approved ? 'MET' : 'NOT MET',
          evidence: approved
            ? 'Every changed file holds the known content.'
            : 'A changed file differs from the known one.'
        }
      ]
    }
  }
}

async function main(args: readonly string[]): Promise<void> {
  const launch = readLaunch(args)
  const caseFile = process.env.VINAYA_STAND_IN_CASE_FILE
  if (!caseFile) throw new Error('no case location beside the program')
  const caseDir = readFileSync(caseFile, 'utf8').trim()
  const batch = loadBatchCase(caseDir)
  const prompt = await new Response(Bun.stdin.stream()).text()
  const servers = (JSON.parse(readFileSync(launch.mcpConfig, 'utf8')) as { mcpServers?: Record<string, McpServer> })
    .mcpServers
  const [server] = Object.values(servers ?? {})
  const session = launch.resume ?? randomUUID()
  const emit = (event: Record<string, unknown>) =>
    process.stdout.write(`${JSON.stringify({ ...event, session_id: session })}\n`)
  emit({
    type: 'system',
    subtype: 'init',
    mcp_servers: Object.keys(servers ?? {}).map((name) => ({ name, status: 'connected' }))
  })
  const output =
    launch.role === 'developer'
      ? await developerTurn(batch, prompt, server)
      : reviewerTurn(batch, caseDir, launch.role, prompt)
  emit({ type: 'result', subtype: 'success', is_error: false, structured_output: output })
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`stand-in agent: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
