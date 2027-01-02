/**
 * The batch case's proof: its answer in both directions, the text of each task,
 * and the stand-in agent run as the program a task run would launch, in a
 * throwaway repository with a made-up tool server. Nothing here runs a model,
 * reaches a code host or writes to this repository.
 */

import { beforeAll, describe, expect, test } from 'bun:test'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ownPatchReader } from '@harness/kernel/connectors/git/patch-id'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { parseReviewResult, semanticErrors as reviewErrors } from '../executing/code-reviewer/review-result'
import { parseDeveloperTurnResult, semanticErrors as turnErrors } from '../executing/developer/developer-turn-result'
import { createRoleLaunchers } from '../executing/actions'
import { renderConflictPrompt } from '../loops/dev-review/driver/gate-reading'
import { PERMISSIBLE_RULING_DECISIONS, readClaudeTurnOutput } from '../loops/dev-review/driver/turn-result'
import { addEvidenceSection } from '../tools/pr-report/evidence-section'
import { CONFIG_GOLDEN_SNAPSHOT_REL } from '../tools/task-contract/generated-output'
import { generatedSnapshot, linkDependencies } from './base-checkout'
import { BATCH_CASE_DIR, type BatchTask, type FileSet, installStandInAgent, loadBatchCase } from './batch-case'
import { addBatchSetupCommit, batchConfiguration } from './batch-run'
import { addSetupCommit } from './whole-loop'

const ROOT = resolve(import.meta.dir, '../../../..')
const BUDGET_MS = 60_000
const batch = loadBatchCase()
const taskNumbered = (number: number): BatchTask => batch.tasks.find((task) => task.number === number) as BatchTask
/** The file two solutions change, read from the case: written out here, its path would make this file one of its
 * readers, which every task text would then have to name. */
const filters = Object.keys(batch.resolved)[0] as string

/** A folder that stands for the operator's home, so no git or forge setting of this machine is read. */
let home: string
let origin: string

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = testEnv(), input?: string) {
  return spawnSyncBudgeted(command, args, { cwd, env, encoding: 'utf8', input }, BUDGET_MS)
}

function testEnv(): NodeJS.ProcessEnv {
  return { ...stripVinayaEnv(), HOME: home, VINAYA_LOG_FOLDER_ONLY: '1' }
}

function git(cwd: string, ...args: string[]): string {
  const result = run('git', args, cwd)
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}

function write(dir: string, files: FileSet): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
}

function program(path: string, content: string): string {
  writeFileSync(path, content)
  chmodSync(path, 0o755)
  return path
}

/** A bare repository of this one's history whose default branch is the case's base commit. */
function throwawayOrigin(): string {
  const dir = join(fixtureDir('batch-origin'), 'origin.git')
  git(ROOT, 'clone', '--quiet', '--bare', '--shared', ROOT, dir)
  git(dir, 'update-ref', 'refs/heads/main', batch.baseCommit)
  git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  return dir
}

/** A checkout of the statistics package of `from`, on the branch `branch` cut from its default branch. */
function checkout(from: string, branch: string): string {
  const dir = join(fixtureDir('batch-work'), 'work')
  git(ROOT, 'clone', '--quiet', '--shared', '--no-checkout', from, dir)
  git(dir, 'config', 'user.name', 'Stand In')
  git(dir, 'config', 'user.email', 'stand-in@example.invalid')
  git(dir, 'sparse-checkout', 'set', 'packages/statistics')
  git(dir, 'checkout', '--quiet', '-B', branch, 'origin/main')
  return dir
}

/** Lands `files` as one commit on the default branch of `to`, as a squash merge does. */
function land(to: string, files: FileSet): void {
  const dir = checkout(to, 'main')
  write(dir, files)
  git(dir, 'add', '--all')
  git(dir, 'commit', '--quiet', '-m', 'Feat(statistics): Land a task')
  git(dir, 'push', '--quiet', 'origin', 'main')
}

beforeAll(() => {
  home = fixtureDir('batch-home')
  origin = throwawayOrigin()
}, 120_000)

describe('the batch case has one known answer', () => {
  const source = 'packages/statistics/src'

  function hiddenTestPasses(task: BatchTask, solutions: FileSet): boolean {
    const dir = fixtureDir('batch-hidden')
    const paths = git(ROOT, 'ls-tree', '-r', '--name-only', batch.baseCommit, source).split('\n').filter(Boolean)
    write(dir, Object.fromEntries(paths.map((path) => [path, git(ROOT, 'show', `${batch.baseCommit}:${path}`)])))
    write(dir, solutions)
    const hidden = task.hiddenTest as NonNullable<BatchTask['hiddenTest']>
    write(dir, { [hidden.path]: hidden.content })
    return run(process.execPath, ['test', `./${hidden.path}`], dir).status === 0
  }

  test('four tasks on one base commit: two change one file, one needs the first, one never lands', () => {
    expect(batch.tasks.map((task) => [task.number, task.dependsOn, task.solution !== null])).toEqual([
      [1, [], true],
      [2, [], true],
      [3, [], false],
      [4, [1], true]
    ])
    expect(Object.keys(taskNumbered(1).solution ?? {})).toEqual(Object.keys(taskNumbered(2).solution ?? {}))
  })

  test('each hidden test fails on the base and passes on the known final state', () => {
    const final = Object.assign({}, ...batch.tasks.map((task) => task.solution ?? {}), batch.resolved) as FileSet
    for (const task of batch.tasks.filter((each) => each.hiddenTest !== null)) {
      expect([task.number, hiddenTestPasses(task, {})]).toEqual([task.number, false])
      expect([task.number, hiddenTestPasses(task, final)]).toEqual([task.number, true])
    }
  }, 120_000)

  test('the fourth task cannot pass without the first', () => {
    expect(hiddenTestPasses(taskNumbered(4), taskNumbered(4).solution as FileSet)).toBe(false)
  }, 120_000)

  test('the first and second tasks conflict in a real merge', () => {
    const dir = checkout(origin, 'main')
    for (const number of [1, 2]) {
      git(dir, 'checkout', '--quiet', '-b', `solution-${number}`, batch.baseCommit)
      write(dir, taskNumbered(number).solution as FileSet)
      git(dir, 'add', '--all')
      git(dir, 'commit', '--quiet', '-m', `Solution ${number}`)
    }
    git(dir, 'checkout', '--quiet', 'main')
    git(dir, 'merge', '--quiet', '--squash', 'solution-1')
    git(dir, 'commit', '--quiet', '-m', 'Land the first task')
    const merge = run('git', ['merge-tree', '--write-tree', '--name-only', 'HEAD', 'solution-2'], dir)
    expect(merge.status).toBe(1)
    expect(merge.stdout).toContain(filters)
  }, 120_000)
})

/**
 * A full checkout of the branch `branch` of `from`. The product's checks run
 * here read the made-up change and the base commit's settings, never the diff
 * of the checkout this test runs in.
 */
function reviewCheckout(from: string, branch: string): string {
  const dir = join(fixtureDir('batch-review'), 'review')
  git(ROOT, 'clone', '--quiet', '--shared', '--branch', branch, from, dir)
  return dir
}

/**
 * Runs `script` as its own program in `cwd`, with a `gh` that answers from no
 * code host, so the product's checks read that repository and nothing else.
 */
function productProgram(script: string, data: unknown, cwd: string = ROOT): unknown {
  const dir = fixtureDir('batch-product')
  const principals = Buffer.from(JSON.stringify({ principals: ['someone'] })).toString('base64')
  program(
    join(dir, 'gh'),
    `#!/bin/sh\ncase "$*" in\n  *contents*) echo '${principals}' ;;\n  'api user'*) echo someone ;;\n  *'/comments?'*) cat '${dir}/comments.json' 2>/dev/null || echo '[]' ;;\n  'api repos/'*'/issues/'*' --include') cat '${dir}/body.json' 2>/dev/null || echo '[]' ;;\n  *) echo '[]' ;;\nesac\n`
  )
  writeFileSync(join(dir, 'data.json'), JSON.stringify(data))
  writeFileSync(join(dir, 'check.ts'), script)
  const env = {
    ...testEnv(),
    PATH: `${dir}:${process.env.PATH}`,
    VINAYA_REPO: 'atta-labs/vinaya',
    GH_REPO: 'atta-labs/vinaya',
    GITHUB_REPOSITORY: 'atta-labs/vinaya',
    // A base set by the surrounding run would name another diff.
    BASE_SHA: 'origin/main',
    VINAYA_RUNTIME_DIR: join(dir, 'runtime')
  }
  const result = run(process.execPath, [join(dir, 'check.ts'), join(dir, 'data.json'), join(dir, 'out.json')], cwd, env)
  if (result.status !== 0) throw new Error(`the product program failed: ${result.stderr || result.stdout}`)
  return JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'))
}

const from = (path: string) => JSON.stringify(join(ROOT, 'harness', path))

describe('the batch task texts', () => {
  test('each passes the Issue checks of a published task', () => {
    const script = `
import { readFileSync, writeFileSync } from 'node:fs'
import { installProcess } from ${from('kernel/dev-process-socket/contract/install-process.ts')}
import { vinayaProcessIntegration } from ${from('processes/vinaya-strict/integration/process/process-integration.ts')}
import { pinnedFilesOf, validateTaskIssueOutcome } from ${from('processes/vinaya-strict/tools/task-contract/forge/forge-write.ts')}

installProcess(vinayaProcessIntegration, ['log'])
const batch = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const drafts = batch.tasks.map((task) => ({ id: String(task.number), issue: null }))
const outcomes = []
for (const task of batch.tasks) {
  const peers = batch.tasks
    .filter((other) => other !== task)
    .map((other) => ({
      ref: String(5000 + other.number),
      label: 'task ' + other.number,
      files: pinnedFilesOf(other.text, Object.keys(batch.resolved)),
      conflictsWith: [],
      tranche: batch.tranche,
      taskId: String(other.number)
    }))
  const outcome = await validateTaskIssueOutcome(
    task.text, task.title, ['vinaya/tranche:' + batch.tranche], 'retry', null, undefined, drafts,
    () => ({ ok: true, value: { peers, capHit: false } })
  )
  outcomes.push({
    number: task.number,
    blocking: outcome.blocking,
    renderSkipped: outcome.renderSkipped ?? null,
    errors: outcome.errors.filter((error) => error.severity !== 'warning').map((error) => error.check + ': ' + error.message)
  })
}
writeFileSync(process.argv[3], JSON.stringify(outcomes))
process.exit(0)
`
    const outcomes = productProgram(script, batch)
    expect(outcomes).toEqual(
      batch.tasks.map((task) => ({ number: task.number, blocking: false, renderSkipped: null, errors: [] }))
    )
  }, 120_000)

  test('each states its objective and the edges the case names', () => {
    for (const task of batch.tasks) {
      expect(task.text).toContain(`O1. ${task.objective}`)
      expect(task.text).toContain(`\`Depends-on: ${task.dependsOn.join(', ') || '—'}\``)
      expect(task.text).toContain('`Conflicts-with: —`')
    }
  })

  test('each holds every name and exact output its hidden test checks', async () => {
    // Read from the case's own copy: an import of the package here would make this file one of its importers,
    // which every task text would then have to name.
    const dir = fixtureDir('batch-labels')
    write(dir, { 'filters.ts': batch.resolved[filters] as string })
    const { STATISTICS_PERIOD_LABELS, STATISTICS_PROCESS_LABELS } = (await import(join(dir, 'filters.ts'))) as {
      STATISTICS_PERIOD_LABELS: Record<string, string>
      STATISTICS_PROCESS_LABELS: Record<string, string>
    }
    for (const task of batch.tasks) {
      const hidden = task.hiddenTest?.content
      if (hidden === undefined) continue
      for (const [, names, module] of hidden.matchAll(/import \{ ([^}]+) \} from '\.\/([\w-]+)'/g)) {
        for (const name of (names as string).split(', ')) expect(task.text).toContain(name)
        expect(task.text).toMatch(module === 'filters' ? /filters(\.ts| module)/ : new RegExp(`\`${module}\``))
      }
      // An output is stated as written, or composed from the two label tables the text names.
      for (const [, output] of hidden.matchAll(/'((?:Last \d+ days|All time), [^']+)'/g)) {
        if (task.text.includes(output as string)) continue
        const composed = Object.values(STATISTICS_PERIOD_LABELS).some((period) =>
          Object.values(STATISTICS_PROCESS_LABELS).some((label) => output === `${period}, ${label}`)
        )
        expect([output, composed]).toEqual([output, true])
        expect(task.text).toContain('`STATISTICS_PERIOD_LABELS`')
        expect(task.text).toContain('`STATISTICS_PROCESS_LABELS`')
      }
      for (const [, days] of hidden.matchAll(/toBe\((\d+)\)/g)) expect(task.text).toContain(`\`${days}\``)
      if (hidden.includes('86_400_000')) expect(task.text).toContain('`86400000`')
      if (hidden.includes('toBeNull')) expect(task.text).toContain('`null`')
    }
  })

  test('none holds a line of a solution or of a hidden test', () => {
    const secret = batch.tasks.flatMap((task) =>
      [...Object.values(task.solution ?? {}), task.hiddenTest?.content ?? ''].flatMap((content) =>
        content.split('\n').filter((line) => /^\s*(return|expect|const|export function|test)\b/.test(line))
      )
    )
    for (const task of batch.tasks) for (const line of secret) expect(task.text).not.toContain(line.trim())
  })
})

interface ToolCall {
  name: string
  args: Record<string, string>
  /** Whether a merge was waiting to be concluded when the tool was called. */
  merging: boolean
}

interface Agent {
  work: string
  calls: () => ToolCall[]
  hookRuns: () => number
  launch: (
    role: 'developer' | 'code-reviewer' | 'security-reviewer',
    prompt: string,
    options?: { cwd?: string; resume?: string; args?: (args: string[]) => string[] }
  ) => { status: number | null; stdout: string; stderr: string }
}

/**
 * The stand-in as a run launches it: the adapter's own generated launch, the
 * program found on `PATH` under the name `claude`, the environment the adapter
 * allows, and a tool server that commits and pushes as the driver's does.
 */
function standIn(work: string, caseDir: string = BATCH_CASE_DIR): Agent {
  const dir = fixtureDir('batch-agent')
  const bin = join(dir, 'bin')
  const installed = installStandInAgent(bin, caseDir)
  const calls = join(dir, 'calls.jsonl')
  const hookLog = join(dir, 'hooks.log')
  writeFileSync(calls, '')
  writeFileSync(hookLog, '')
  mkdirSync(join(dir, 'hooks'))
  program(join(dir, 'hooks', 'pre-commit'), `#!/bin/sh\necho ran >> '${hookLog}'\n`)
  git(work, 'config', 'core.hooksPath', join(dir, 'hooks'))

  writeFileSync(
    join(dir, 'tools.ts'),
    `
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createMcpServerCore } from ${from('kernel/tools/mcp-protocol.ts')}

const calls = ${JSON.stringify(calls)}
const git = (...args) => {
  const result = spawnSync('git', args, { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout
}
const server = createMcpServerCore({
  protocolVersion: '2025-06-18',
  serverName: 'made-up',
  serverVersion: '1',
  listTools: () => [],
  callTool: (name, args) => {
    const opened = readFileSync(calls, 'utf8').includes('"name":"open_pull_request"')
    const merging = existsSync(git('rev-parse', '--git-path', 'MERGE_HEAD').trim())
    appendFileSync(calls, JSON.stringify({ name, args, merging }) + '\\n')
    if (name === 'publish_changes') {
      if (git('status', '--porcelain', '--untracked-files=no') !== '') git('commit', '--quiet', '-m', args.header)
      git('push', '--quiet', 'origin', 'HEAD')
      return { ok: true, result: { headSha: git('rev-parse', 'HEAD').trim() } }
    }
    if (name === 'open_pull_request') {
      return opened ? { ok: false, error: { errorClass: 'conflict' } } : { ok: true, result: { number: 1 } }
    }
    return { ok: false, error: { errorClass: 'unknown' } }
  }
})
await server.serve(process.stdin, process.stdout)
`
  )
  const bridge = program(join(dir, 'bridge'), `#!/bin/sh\nexec '${process.execPath}' '${join(dir, 'tools.ts')}'\n`)
  const launchers = createRoleLaunchers({
    vendor: 'claude-code',
    generatedRoot: join(dir, 'generated'),
    mcpCommand: bridge
  })

  return {
    work,
    calls: () =>
      readFileSync(calls, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as ToolCall),
    hookRuns: () => readFileSync(hookLog, 'utf8').split('\n').filter(Boolean).length,
    launch: (role, prompt, options = {}) => {
      const launcher = launchers[role]
      if (launcher === undefined) throw new Error(`no launcher for ${role}`)
      const env = {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: home,
        USER: process.env.USER,
        LOGNAME: process.env.LOGNAME,
        ...launcher.env
      }
      const found = Bun.which(launcher.command, { PATH: env.PATH })
      expect(found).toBe(installed)
      const args = launcher.buildArgs({ resumeSessionId: options.resume } as never)
      return run(found as string, (options.args ?? ((all) => all))(args), options.cwd ?? work, env, prompt)
    }
  }
}

function developerResult(stdout: string) {
  const turn = readClaudeTurnOutput(stdout)
  expect(turn.errors).toEqual([])
  expect([turn.terminal, turn.terminalResults]).toEqual(['success', 1])
  const context = {
    knownFindingIds: [],
    requiredSources: [],
    permissibleDecisions: PERMISSIBLE_RULING_DECISIONS,
    requireAssumptions: true
  }
  const parsed = parseDeveloperTurnResult(turn.raw, context)
  if (!parsed.ok) throw new Error(parsed.errors.join('; '))
  expect(turnErrors(parsed.result, context)).toEqual([])
  return { status: parsed.result.status, session: turn.sessionId as string }
}

const developerPrompt = (issue: number) => `Do your task.\n\nCloses #${issue}\n`

/** One Developer turn of task `number` on a fresh branch of `remote`. */
function developerOn(remote: string, number: number) {
  const work = checkout(remote, `task/${batch.tranche}/${number}`)
  const agent = standIn(work)
  const result = agent.launch('developer', developerPrompt(100 + number))
  expect([result.status, result.stderr]).toEqual([0, ''])
  return { agent, work, ...developerResult(result.stdout) }
}

const pushed = (remote: string, number: number, path: string) =>
  git(remote, 'show', `task/${batch.tranche}/${number}:${path}`)

describe('the stand-in agent', () => {
  test('publishes the known solution, with the hooks on and a body the product accepts', () => {
    const remote = throwawayOrigin()
    const { agent, work, status } = developerOn(remote, 1)
    expect(status).toBe('completed')
    expect(pushed(remote, 1, filters)).toBe(taskNumbered(1).solution?.[filters] as string)
    expect(agent.hookRuns()).toBe(1)
    expect(git(work, 'status', '--porcelain')).toBe('')
    expect(agent.calls().map((call) => call.name)).toEqual(['publish_changes', 'open_pull_request'])

    const opened = agent.calls()[1] as ToolCall
    // The body checks read the task's Issue and its frozen brief, which a run posts before the Developer starts.
    const script = `
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { installProcess } from ${from('kernel/dev-process-socket/contract/install-process.ts')}
import { vinayaProcessIntegration } from ${from('processes/vinaya-strict/integration/process/process-integration.ts')}
import { assembleAndRenderBriefForIssue } from ${from('processes/vinaya-strict/tools/task-contract/brief-assembly.ts')}
import { FROZEN_BRIEF_V1_MARKER } from ${from('processes/vinaya-strict/tools/task-contract/brief-validation.ts')}
import { validatePrBodyForCreate } from ${from('processes/vinaya-strict/tools/pull-request/bin/pr.ts')}

installProcess(vinayaProcessIntegration, ['log'])
const { task, drafts, issue, pullRequest } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const rendered = await assembleAndRenderBriefForIssue(
  issue,
  { title: task.title, body: task.text, labels: ['vinaya/tranche:batch-case'] },
  { skipFreshness: true, premiseScope: 'none', trancheDraft: { slug: 'batch-case', taskId: '1', tasks: drafts } }
)
if (!rendered.ok) throw new Error(rendered.missing.join('; '))
const dir = dirname(process.argv[2])
const comment = { body: [FROZEN_BRIEF_V1_MARKER, 'Brief hash: made-up', rendered.brief].join(String.fromCharCode(10)), user: { login: 'someone' }, html_url: 'https://github.com/made-up/repo/issues/' + issue + '#issuecomment-1', created_at: '2026-01-01T00:00:00Z' }
writeFileSync(join(dir, 'comments.json'), JSON.stringify([comment]))
writeFileSync(join(dir, 'body.json'), JSON.stringify({ number: issue, title: task.title, body: task.text, state: 'open', labels: [], milestone: null, assignees: [], html_url: 'https://github.com/made-up/repo/issues/' + issue, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }))
writeFileSync(process.argv[3], JSON.stringify(await validatePrBodyForCreate(pullRequest)))
process.exit(0)
`
    const review = reviewCheckout(remote, `task/${batch.tranche}/1`)
    const changedFiles = Object.keys(taskNumbered(1).solution ?? {})
    // The diff the documentation check reads there is the made-up change.
    expect(git(review, 'diff', '--name-only', 'origin/main...HEAD').split('\n').filter(Boolean)).toEqual(changedFiles)
    const errors = productProgram(
      script,
      {
        task: taskNumbered(1),
        drafts: batch.tasks.map((task) => ({ id: String(task.number), issue: null })),
        issue: 101,
        pullRequest: {
          body: addEvidenceSection(opened.args.body as string),
          title: opened.args.title,
          changedFiles,
          branch: `task/${batch.tranche}/1`,
          baseBranch: 'main'
        }
      },
      review
    )
    expect(errors).toEqual([])
  }, 120_000)

  test('repairs a real conflict with the known resolved file when its session is resumed', () => {
    const remote = throwawayOrigin()
    const { agent, work, session } = developerOn(remote, 2)
    land(remote, taskNumbered(1).solution as FileSet)

    const prompt = renderConflictPrompt([filters], 'call publish_changes.')
    const again = agent.launch('developer', prompt, { resume: session })
    expect([again.status, again.stderr]).toEqual([0, ''])
    expect(developerResult(again.stdout)).toEqual({ status: 'completed', session })
    expect(pushed(remote, 2, filters)).toBe(batch.resolved[filters] as string)
    expect(git(work, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toHaveLength(3)
    expect(agent.hookRuns()).toBe(2)
    // The stand-in committed nothing itself: the merge was still open when it asked for publication.
    expect(agent.calls().at(-1)).toMatchObject({ name: 'publish_changes', merging: true })
  }, 120_000)

  test('keeps the work already landed when its branch is cut after it', () => {
    const remote = throwawayOrigin()
    land(remote, taskNumbered(1).solution as FileSet)
    expect(developerOn(remote, 2).status).toBe('completed')
    expect(pushed(remote, 2, filters)).toBe(batch.resolved[filters] as string)
    expect(developerOn(remote, 4).status).toBe('completed')
    const window = 'packages/statistics/src/window.ts'
    expect(pushed(remote, 4, window)).toBe(taskNumbered(4).solution?.[window] as string)
  }, 120_000)

  test('asks for a ruling on the third task every time, and changes nothing', () => {
    const { agent, work, status, session } = developerOn(origin, 3)
    const again = agent.launch('developer', developerPrompt(103), { resume: session })
    expect([status, developerResult(again.stdout).status]).toEqual(['needs_ruling', 'needs_ruling'])
    expect(agent.calls()).toEqual([])
    expect(git(work, 'status', '--porcelain')).toBe('')
    expect(git(work, 'rev-parse', 'HEAD').trim()).toBe(batch.baseCommit)
  }, 120_000)

  test('approves the known change and refuses another one, in both reviewer roles', () => {
    const task = taskNumbered(1)
    const candidate = fixtureDir('batch-candidate')
    const { work } = developerOn(throwawayOrigin(), 1)
    write(candidate, task.solution as FileSet)
    write(candidate, { '.vinaya-reviewer-inputs/diff.patch': git(work, 'diff', batch.baseCommit, 'HEAD') })
    const agent = standIn(work)
    const headSha = git(work, 'rev-parse', 'HEAD').trim()
    const manifestDigest = 'a'.repeat(64)

    for (const role of ['code-reviewer', 'security-reviewer'] as const) {
      const prompt = `Objectives:\nO1: ${task.objective}\n\nUse role ${role}, headSha ${headSha}, and manifestDigest ${manifestDigest}.\n`
      const review = () => {
        const result = agent.launch(role, prompt, { cwd: candidate })
        expect([result.status, result.stderr]).toEqual([0, ''])
        const parsed = parseReviewResult(readClaudeTurnOutput(result.stdout).raw)
        if (!parsed.ok) throw new Error(parsed.errors.join('; '))
        expect(reviewErrors(parsed.result, { role, headSha, manifestDigest, objectiveIds: ['O1'] })).toEqual([])
        return parsed.result.status === 'completed' ? parsed.result.findings.length : null
      }
      write(candidate, task.solution as FileSet)
      expect(review()).toBe(0)
      appendFileSync(join(candidate, filters), '\nexport const extra = 1\n')
      expect(review()).toBe(1)
    }
  }, 120_000)

  test('refuses a known content reached from the wrong start: dropped work, or work not its own', () => {
    const [first, second] = [taskNumbered(1), taskNumbered(2)]
    const work = checkout(origin, 'main')
    const agent = standIn(work)
    const headSha = batch.baseCommit
    const manifestDigest = 'b'.repeat(64)
    const prompt = `O1: ${second.objective}\n\nUse role code-reviewer, headSha ${headSha}, and manifestDigest ${manifestDigest}.\n`

    /** The findings on a candidate holding `after`, whose diff starts from `before` (the base file when absent). */
    function findings(before: FileSet | null, after: FileSet): number | null {
      git(work, 'checkout', '--quiet', '--detach', batch.baseCommit)
      if (before !== null) {
        write(work, before)
        git(work, 'commit', '--quiet', '--no-verify', '--all', '-m', 'Start')
      }
      write(work, after)
      const candidate = fixtureDir('batch-candidate')
      write(candidate, after)
      write(candidate, { '.vinaya-reviewer-inputs/diff.patch': git(work, 'diff', 'HEAD') })
      git(work, 'checkout', '--quiet', '--force', '--detach', batch.baseCommit)
      const result = agent.launch('code-reviewer', prompt, { cwd: candidate })
      expect([result.status, result.stderr]).toEqual([0, ''])
      const parsed = parseReviewResult(readClaudeTurnOutput(result.stdout).raw)
      if (!parsed.ok) throw new Error(parsed.errors.join('; '))
      return parsed.result.status === 'completed' ? parsed.result.findings.length : null
    }

    const landed = first.solution as FileSet
    expect(findings(null, second.solution as FileSet)).toBe(0)
    expect(findings(landed, batch.resolved)).toBe(0)
    expect(findings(landed, second.solution as FileSet)).toBe(1)
    expect(findings(null, batch.resolved)).toBe(1)
  }, 120_000)

  test('ends with an error, not a finding, when the base commit cannot be read', () => {
    const outside = join(fixtureDir('batch-outside'), 'case')
    cpSync(BATCH_CASE_DIR, outside, { recursive: true })
    const agent = standIn(checkout(origin, 'main'), outside)
    const prompt = `O1: ${taskNumbered(1).objective}\n\nUse role code-reviewer, headSha ${batch.baseCommit}, and manifestDigest ${'c'.repeat(64)}.\n`
    const result = agent.launch('code-reviewer', prompt, { cwd: fixtureDir('batch-candidate') })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`the base commit ${batch.baseCommit} cannot be read`)
    expect(result.stdout).not.toContain('reviewResult')
  }, 120_000)

  test('ends with an error on a launch it does not recognise', () => {
    const work = checkout(origin, `task/${batch.tranche}/1`)
    const agent = standIn(work)
    const unknown: ((args: string[]) => string[])[] = [
      () => [],
      () => ['--version'],
      (args) => [...args, '--dangerous-flag'],
      (args) => args.filter((arg) => arg !== '-p'),
      (args) => args.map((arg) => arg.replace('/developer/role-settings.json', '/planner/role-settings.json'))
    ]
    for (const args of unknown) {
      const result = agent.launch('developer', developerPrompt(101), { args })
      expect([result.status, result.stdout]).toEqual([1, ''])
      expect(result.stderr).toContain('stand-in agent:')
    }
    git(work, 'checkout', '--quiet', '-b', 'not-a-task')
    expect(agent.launch('developer', developerPrompt(101)).status).toBe(1)
    const review = agent.launch('code-reviewer', 'Say hello.\n', { cwd: fixtureDir('batch-empty') })
    expect(review.status).toBe(1)
    expect(agent.calls()).toEqual([])
    expect(existsSync(join(work, '.vinaya-reviewer-inputs'))).toBe(false)
  }, 120_000)
})

const SANDBOX = 'example-owner/whole-loop-sandbox'

/** A clone of a new sandbox with the case's base on `main`, and what writes a setup commit to it. */
function sandboxClone() {
  const remote = throwawayOrigin()
  const root = fixtureDir('batch-setup')
  const clone = join(root, 'clone')
  git(root, 'clone', '--quiet', '--single-branch', '--branch', 'main', '--no-tags', remote, clone)
  git(clone, 'config', 'user.name', 'Stand In')
  git(clone, 'config', 'user.email', 'stand-in@example.invalid')
  const forge = {
    repository: () => ({ nameWithOwner: SANDBOX, visibility: 'PRIVATE', viewerPermission: 'ADMIN' }),
    login: () => 'trial-bot',
    pushMain: (_repo: string, from: string, commit: string) => {
      git(from, 'push', '--quiet', 'origin', `${commit}:refs/heads/main`)
    }
  }
  const deps = { forge, freezeRecordSandbox: () => SANDBOX, installDependencies: linkDependencies }
  return { root, clone, deps: deps as unknown as Parameters<typeof addBatchSetupCommit>[0] }
}

/**
 * A task branch cut from `setup` with the task's solution, then what the
 * product's snapshot generator renews on it, and the diff a reviewer reads.
 */
function taskBranch(clone: string, setup: string, task: BatchTask) {
  git(clone, 'checkout', '--quiet', '-b', `task/${batch.tranche}/${task.number}`, setup)
  write(clone, task.solution as FileSet)
  git(clone, 'commit', '--quiet', '--no-verify', '--all', '-m', 'Solution')
  const snapshot = generatedSnapshot(clone, git(clone, 'rev-parse', 'HEAD').trim(), fixtureDir('batch-renew'))
  writeFileSync(join(clone, CONFIG_GOLDEN_SNAPSHOT_REL), snapshot)
  if (git(clone, 'status', '--porcelain') !== '') {
    git(clone, 'commit', '--quiet', '--no-verify', '--all', '-m', 'Renew the snapshot')
  }
  const candidate = fixtureDir('batch-candidate')
  write(candidate, task.solution as FileSet)
  write(candidate, { '.vinaya-reviewer-inputs/diff.patch': git(clone, 'diff', setup, 'HEAD') })
  return { candidate, changed: git(clone, 'diff', '--name-only', setup, 'HEAD').split('\n').filter(Boolean).sort() }
}

/** The number of findings of each stand-in reviewer on the candidate. */
function reviewerFindings(work: string, candidate: string, task: BatchTask): (number | null)[] {
  const agent = standIn(work)
  const headSha = git(work, 'rev-parse', 'HEAD').trim()
  return (['code-reviewer', 'security-reviewer'] as const).map((role) => {
    const prompt = `O1: ${task.objective}\n\nUse role ${role}, headSha ${headSha}, and manifestDigest ${'d'.repeat(64)}.\n`
    const result = agent.launch(role, prompt, { cwd: candidate })
    expect([result.status, result.stderr]).toEqual([0, ''])
    const parsed = parseReviewResult(readClaudeTurnOutput(result.stdout).raw)
    if (!parsed.ok) throw new Error(parsed.errors.join('; '))
    return parsed.result.status === 'completed' ? parsed.result.findings.length : null
  })
}

describe('the batch run’s setup commit', () => {
  const task = taskNumbered(1)
  const solution = Object.keys(task.solution ?? {})

  test('leaves the diff the product makes of a task branch holding the known change alone', () => {
    const { root, clone, deps } = sandboxClone()
    const setup = addBatchSetupCommit(deps, SANDBOX, root, clone, batch.baseCommit)
    const branch = taskBranch(clone, setup.commit, task)
    expect(branch.changed).toEqual(solution)
    expect(reviewerFindings(clone, branch.candidate, task)).toEqual([0, 0])
  }, 300_000)

  test('without the snapshot, the diff the product makes is refused by both stand-in reviewers', () => {
    const { clone, deps } = sandboxClone()
    const setup = addSetupCommit(deps, SANDBOX, clone, batch.baseCommit, batchConfiguration)
    const branch = taskBranch(clone, setup.commit, task)
    expect(branch.changed).toEqual([...solution, CONFIG_GOLDEN_SNAPSHOT_REL].sort())
    expect(reviewerFindings(clone, branch.candidate, task)).toEqual([1, 1])
  }, 300_000)
})

describe('a repaired conflict', () => {
  test.each([
    [1, 2],
    [2, 1]
  ])(
    'carries the approvals when task %i lands before task %i',
    (first, second) => {
      const remote = throwawayOrigin()
      const work = checkout(remote, `task/${batch.tranche}/${second}`)
      write(work, taskNumbered(second).solution as FileSet)
      git(work, 'commit', '--quiet', '--all', '-m', 'Solution')
      const approved = git(work, 'rev-parse', 'HEAD').trim()
      land(remote, taskNumbered(first).solution as FileSet)
      git(work, 'fetch', '--quiet', 'origin')
      expect(run('git', ['merge', '--quiet', 'origin/main'], work).status).toBe(1)
      write(work, batch.resolved)
      git(work, 'commit', '--quiet', '--all', '--no-edit')
      const repaired = git(work, 'rev-parse', 'HEAD').trim()

      const reader = ownPatchReader(git(work, 'rev-parse', 'origin/main').trim(), { cwd: work })

      expect(reader.patchIdOf(approved)).not.toBeNull()
      expect(reader.patchIdOf(repaired)).toBe(reader.patchIdOf(approved))
    },
    120_000
  )
})
