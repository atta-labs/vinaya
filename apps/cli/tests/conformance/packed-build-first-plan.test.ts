import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { PLAN_REVIEW_QUESTION_VERSION } from '@harness/workflow/tools/plan-review/result.js'
import { writePlanDraft } from '@harness/workflow/tools/plan-draft/store.js'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

// The first plan of a repository that holds only a document, run by the installed copy of the packed CLI: the agent
// and the code host are stand-in programs, the remote is a local bare repository, and nothing of this checkout is
// reachable from the new one.

const CLI = join(import.meta.dir, '..', '..')
const TRANCHE = 'export-lists-v1'
const DOCUMENT = '# Export\n\n- A reader exports a list as a file.\n'
const CHANGED = `${DOCUMENT}- The export runs at night.\n`

let base: string
let installed: string
let bin: string
let work: string
let home: string
let calls: string
let env: Record<string, string>

function run(command: string, args: string[], cwd: string, runEnv: Record<string, string | undefined>) {
  return spawnSyncBudgeted(command, args, { cwd, env: runEnv, encoding: 'utf8' }, 90_000)
}

function ok(command: string, args: string[], cwd: string, runEnv: Record<string, string | undefined>): string {
  const done = run(command, args, cwd, runEnv)
  if (done.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${done.stdout}${done.stderr}`)
  return done.stdout
}

/** A stand-in for a program on PATH, run by `node`. */
function standIn(dir: string, name: string, lines: string[]): void {
  const file = join(dir, name)
  writeFileSync(file, ['#!/usr/bin/env node', ...lines, ''].join('\n'))
  chmodSync(file, 0o755)
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'packed-build-first-plan-')))
  const plain = stripVinayaEnv()
  const stage = join(base, 'stage')
  for (const script of ['scripts/build.ts', 'scripts/bundle-doctrine.ts']) {
    ok('bun', [script, '--out', stage], CLI, plain)
  }
  const out = join(base, 'pack')
  mkdirSync(out)
  const packed = ok('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', out], stage, plain)
  const filename = (JSON.parse(packed) as { filename: string }[])[0]?.filename
  if (!filename) throw new Error(`pack reported no tarball:\n${packed}`)
  const extract = join(base, 'extract')
  mkdirSync(extract)
  ok('tar', ['-xzf', join(out, filename), '-C', extract], base, plain)
  const modules = join(base, 'install', 'node_modules')
  mkdirSync(join(modules, '@attalabs'), { recursive: true })
  installed = join(modules, '@attalabs', 'vinaya')
  renameSync(join(extract, 'package'), installed)
  renameSync(join(stage, 'node_modules'), join(installed, 'node_modules'))
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as {
    bin: Record<string, string>
  }
  bin = join(installed, manifest.bin.vinaya as string)

  home = join(base, 'home')
  calls = join(base, 'agent-calls.jsonl')
  writeFileSync(calls, '')
  const programs = join(base, 'programs')
  for (const dir of [home, programs]) mkdirSync(dir)
  // The agent: records what it was handed and ends, storing nothing.
  standIn(programs, 'claude', [
    "const fs = require('node:fs')",
    "if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit(0) }",
    "let input = ''",
    "try { input = fs.readFileSync(0, 'utf8') } catch {}",
    `fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), input }) + '\\n')`,
    "console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: '00000000-0000-4000-8000-000000000000' }))"
  ])
  // The code host: it holds no Issue and no label, and a default-branch configuration that names one Principal.
  const configuration = Buffer.from(JSON.stringify({ principals: ['someone'] })).toString('base64')
  standIn(programs, 'gh', [
    "const args = process.argv.slice(2).join(' ')",
    `if (args.includes('/contents/vinaya.config.json')) { console.log('${configuration}'); process.exit(0) }`,
    "if (args.startsWith('repo view ')) { console.log('acme/demo'); process.exit(0) }",
    "if (args.startsWith('api ') && ['/issues?', '/labels', '/milestones?'].some((path) => args.includes(path))) { console.log('[]'); process.exit(0) }",
    "console.error('HTTP 404: Not Found'); process.exit(1)"
  ])

  env = {
    ...(stripVinayaEnv() as Record<string, string>),
    HOME: home,
    PATH: `${programs}${delimiter}${process.env.PATH}`,
    VINAYA_REPO: 'acme/demo',
    // The repository the default branch's configuration is read from; the remote itself is a local folder.
    GITHUB_REPOSITORY: 'acme/demo',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }

  const origin = join(base, 'origin.git')
  work = join(base, 'repository')
  ok('git', ['init', '--quiet', '--bare', '-b', 'main', origin], base, env)
  ok('git', ['clone', '--quiet', origin, work], base, env)
  writeFileSync(join(work, 'export-lists.md'), DOCUMENT)
  ok('git', ['add', '.'], work, env)
  ok('git', ['commit', '--quiet', '-m', 'document'], work, env)
  ok('git', ['push', '--quiet', 'origin', 'HEAD:main'], work, env)
}, 180_000)

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true })
})

type Handed = { args: string[]; input: string; prompt: string }

/** What the stand-in agent recorded, one call per line. */
const recorded = (): string[] => readFileSync(calls, 'utf8').split('\n').filter(Boolean)

/** Runs the installed `build` and returns its output with what the agent was handed during it. */
function build(): { output: string; handed: Handed[] } {
  const before = recorded().length
  const done = run('node', [bin, 'build', 'export-lists.md', '--agent', 'claude'], work, env)
  const handed = recorded()
    .slice(before)
    .map((line) => {
      const call = JSON.parse(line) as { args: string[]; input: string }
      return { ...call, prompt: [...call.args, call.input].join('\n') }
    })
  return { output: `${done.stdout}${done.stderr}`, handed }
}

/** The shell commands the agent's start allows, from its `--allowedTools` argument. */
function allowedShell(call: Handed): string[] {
  const allowed = call.args[call.args.indexOf('--allowedTools') + 1] ?? ''
  return allowed.split(',').filter((entry) => entry.startsWith('Bash('))
}

/** The template the installed package ships. */
function installedTemplate(): string {
  const file = join(installed, 'vinaya-strict', 'artifacts', 'templates', 'issue-rationale-template.md')
  expect(existsSync(file)).toBe(true)
  return readFileSync(file, 'utf8')
}

describe('the installed build in a new repository', () => {
  // The settings library and its parser are bundled into the installed command.
  it('lists the settings with the default branch read', () => {
    const listed = ok('node', [bin, 'config', 'list', '--json'], work, env)
    const { data } = JSON.parse(listed) as { data: { defaultBranch: { read: boolean }; settings: { name: string }[] } }
    expect(data.defaultBranch.read).toBe(true)
    expect(data.settings.map(({ name }) => name)).toContain('principals')
  }, 120_000)

  it('hands the agent the installed template and the one doctrine command, then corrects a refused plan', () => {
    const first = build()
    expect(first.handed, first.output).toHaveLength(1)
    const planner = first.handed[0] as Handed
    expect(planner.prompt).toContain(installedTemplate())
    expect(allowedShell(planner)).toHaveLength(1)
    expect(allowedShell(planner)[0]).toContain('doctrine --role planner --print:*)')

    // The plan the check refuses: a task that holds nothing of the form.
    writePlanDraft(join(home, '.vinaya', 'runtime', 'acme-demo'), {
      schemaVersion: 1,
      tranche: TRANCHE,
      revision: ok('git', ['rev-parse', 'HEAD'], work, env).trim(),
      reviewQuestionVersion: PLAN_REVIEW_QUESTION_VERSION,
      tasks: [{ number: 1, issue: null, title: 'Feat(app): Write the file', body: '`Depends-on: —`', labels: [] }],
      scope: [{ item: 'A reader exports a list as a file.', disposition: { kind: 'delivered', task: 1 } }]
    })

    const second = build()
    expect(second.handed, second.output).toHaveLength(1)
    const correction = second.handed[0] as Handed
    expect(correction.prompt).toContain('The findings:')
    expect(correction.prompt).toContain('issue-validation')
    expect(correction.prompt).toContain(installedTemplate())
    expect(allowedShell(correction)).toEqual(allowedShell(planner))

    writeFileSync(join(work, 'export-lists.md'), CHANGED)
    const third = build()
    expect(third.handed, third.output).toHaveLength(1)
    const again = third.handed[0] as Handed
    expect(again.prompt).toContain('issue-validation')
    expect(again.prompt).toContain('- The export runs at night.')
    expect(again.prompt).toContain(installedTemplate())
  }, 300_000)
})
