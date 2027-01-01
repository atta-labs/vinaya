/**
 * The tools and commands that only read tasks ask GitHub about no Issue of their own. Each runs as its own process
 * over the in-memory tracker, with a `gh` first on the PATH that records every call and refuses each one that names
 * an Issue in any form — command, address or search — unless it is a combined GraphQL request, which is recorded and
 * fails, so a caller that has a fallback takes it.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { programCommandLine } from '../tools/programs.js'

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..')
const CLI = join(REPO_ROOT, 'apps', 'cli', 'src', 'index.ts')
const TRACKER_DIR = join(REPO_ROOT, 'harness', 'kernel', 'adapters', 'tracker')
const PRINCIPAL = 'daniboomerang'
const ASKS_ABOUT_AN_ISSUE = /(^| )issue( |$)|\/issues|issue\(|issueOrPullRequest|(^| )search( |\/)/

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

/** Replaces the one tracker factory with the in-memory tracker, holding two frozen tasks of one plan. */
const preload = `import { plugin } from 'bun'
import { createMemoryTracker } from '${join(TRACKER_DIR, 'memory-tracker.ts')}'

const tracker = createMemoryTracker({
  user: '${PRINCIPAL}',
  labels: [{ name: 'vinaya/tranche:demo' }],
  reference: (_kind, sequence) => String(9400 + sequence)
})
for (const id of [1, 2]) {
  const task = await tracker.createTask({
    title: '[demo] ' + id + ' — A task on the tracker',
    body: 'A task.',
    labels: ['vinaya/tranche:demo']
  })
  await tracker.postComment(task.ref, '<!-- vinaya:brief:v1 -->\\nBrief hash: deadbeef\\n\\nA brief body.')
}
;(globalThis as { memoryTracker?: unknown }).memoryTracker = tracker

plugin({
  name: 'in-memory-tracker',
  setup(build) {
    build.onLoad({ filter: /adapters\\/tracker\\/resolve-tracker\\.ts$/ }, () => ({
      contents: 'export function resolveTracker() { return globalThis.memoryTracker }',
      loader: 'ts'
    }))
  }
})
`

function world() {
  const home = mkdtempSync(join(tmpdir(), 'vinaya-tracker-only-'))
  homes.push(home)
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const log = join(home, 'gh-calls.log')
  writeFileSync(log, '')
  const config = Buffer.from(JSON.stringify({ principals: [PRINCIPAL] })).toString('base64')
  const gh = join(bin, 'gh')
  writeFileSync(
    gh,
    `#!/bin/sh
printf '%s' "$*" | tr '\\n' ' ' >> '${log}'
echo >> '${log}'
case "$*" in
  "api graphql"*) echo 'gh stub: no combined answer' >&2; exit 1 ;;
  *contents/vinaya.config.json*) echo '${config}'; exit 0 ;;
  "repo view"*) echo 'acme/widget'; exit 0 ;;
  "pr list"*) echo '[]'; exit 0 ;;
esac
echo "gh stub: refused: $*" >&2
exit 1
`
  )
  chmodSync(gh, 0o755)
  const launcher = join(bin, 'record-launch')
  writeFileSync(
    launcher,
    `#!/bin/sh
dir="$HOME/.vinaya/runtime/acme-widget/tasks-execution/$((9400 + $4))"
mkdir -p "$dir"
echo "{\\"pid\\": $$, \\"startedAt\\": \\"2026-01-01T00:00:00.000Z\\"}" > "$dir/driver.pid.json"
exec sleep 3
`
  )
  chmodSync(launcher, 0o755)
  const preloadPath = join(home, 'preload.ts')
  writeFileSync(preloadPath, preload)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith('VINAYA_') && key !== 'GITHUB_ACTIONS') env[key] = value
  }
  Object.assign(env, {
    HOME: home,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    VINAYA_REPO: 'acme/widget',
    GITHUB_REPOSITORY: 'acme/widget',
    VINAYA_MCP_CALLER: 'operator',
    VINAYA_TASK_RUN_COMMAND: launcher
  })

  const cli = (args: string[], input?: string) =>
    spawnSync('bun', [...(programCommandLine(args) ?? [CLI, ...args])], {
      cwd: REPO_ROOT,
      // Carried in the environment so a program this one starts reads the same tracker.
      env: { ...env, BUN_OPTIONS: `--preload ${preloadPath}` },
      encoding: 'utf8',
      timeout: 40_000,
      ...(input === undefined ? {} : { input })
    })
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  /** Every recorded call that asks about an Issue outside a combined request. */
  const refused = () => calls().filter((call) => !call.startsWith('api graphql') && ASKS_ABOUT_AN_ISSUE.test(call))
  return { home, cli, calls, refused }
}

describe('the tools and commands that read tasks, over a `gh` that refuses every Issue request', () => {
  it('the status command lists the tasks, and reads a named one', () => {
    const { cli, refused } = world()
    const all = cli(['task', 'status'])
    expect(all.status).toBe(0)
    expect(all.stdout).toContain('9401')
    expect(all.stdout).toContain('9402')
    const named = cli(['task', 'status', 'demo', '2'])
    expect(named.status).toBe(0)
    expect(named.stdout).toContain('9402')
    expect(refused()).toEqual([])
  }, 90_000)

  it('the sweep command reads a task’s state from the tracker and keeps an open one', () => {
    const { home, cli, refused } = world()
    const folder = join(home, '.vinaya', 'runtime', 'acme-widget', 'tasks-execution', '9401')
    mkdirSync(folder, { recursive: true })
    const run = cli(['task', 'sweep'])
    expect(run.status).toBe(0)
    expect(run.stdout).toContain('kept Issue #9401')
    expect(run.stdout).toContain('open')
    expect(existsSync(folder)).toBe(true)
    expect(refused()).toEqual([])
  }, 60_000)

  it('the task tools list, read an escalation, start, resume and cancel', () => {
    const { cli, refused } = world()
    const requests = [
      ['task_status', {}],
      ['task_escalation_read', { task: { tranche: 'demo', id: '1' } }],
      ['task_start', { tranche: 'demo', id: '1' }],
      ['task_resume', { task: { tranche: 'demo', id: '1' } }],
      ['task_cancel', { task: { tranche: 'demo', id: '1' }, reason: 'stopped by the operator' }]
    ].map(([name, args], index) =>
      JSON.stringify({ jsonrpc: '2.0', id: index + 1, method: 'tools/call', params: { name, arguments: args } })
    )
    const run = cli(['task-tools', 'serve'], `${requests.join('\n')}\n`)
    const answers = run.stdout
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => (JSON.parse(line) as { result: { content: Array<{ text: string }> } }).result.content[0]?.text)
    expect(answers[0]).toContain('[demo] 2')
    expect(answers[1]).toContain('"items":[]')
    expect(answers[2]).toContain('"started":true')
    // Resume and cancel both found the task the name means, and answer for that Issue.
    expect(answers[3]).toContain('task 9401 has no paused run recorded')
    expect(answers[4]).toContain('task 9401 has no paused run recorded')
    expect(answers).toHaveLength(5)
    expect(refused()).toEqual([])
  }, 60_000)
})
