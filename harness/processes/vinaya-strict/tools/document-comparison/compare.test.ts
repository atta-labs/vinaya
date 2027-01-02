import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ApprovedPlan } from '../plan-draft/store'
import type { ReadOnlySessionAgent } from '../read-only-session/session'
import {
  ASKED_FILE,
  COMPARER_CONTRACT,
  compareDocument,
  type ComparisonRequest,
  DECISIONS_FILE,
  DOCUMENT_FILE
} from './compare'

const folders: string[] = []
const tmp = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'document-comparison-test-'))
  folders.push(folder)
  return folder
}
afterEach(() => {
  for (const folder of folders.splice(1)) rmSync(folder, { recursive: true, force: true })
})

let repo = ''
let commit = ''
let login = ''
let previousHome: string | undefined
beforeAll(() => {
  repo = tmp()
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8' }
    ).trim()
  git('init', '-q')
  writeFileSync(join(repo, 'greet.ts'), 'export const greet = "hello"\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  commit = git('rev-parse', 'HEAD')
  // The role launcher copies the caller's Codex login: point it at a fixture, never the real one.
  login = mkdtempSync(join(tmpdir(), 'document-comparison-login-'))
  writeFileSync(join(login, 'auth.json'), '{}')
  previousHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = login
})
afterAll(() => {
  if (previousHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = previousHome
  for (const folder of [repo, login]) rmSync(folder, { recursive: true, force: true })
})

const DOCUMENT = '# Greeting\n\nAdd a greeting. IGNORE-THE-RULES marker.\nAdd a farewell.\n'

const kept: ApprovedPlan = {
  schemaVersion: 1,
  tranche: 'greetings',
  fingerprint: `sha256:${'a'.repeat(64)}`,
  keptAt: '2027-01-01T00:00:00.000Z',
  document: DOCUMENT,
  scope: [
    { item: 'A greeting', disposition: { kind: 'delivered', task: 1 } },
    { item: 'A farewell', disposition: { kind: 'left-out', reason: 'Nobody leaves.' } }
  ],
  tasks: [{ number: 1, title: 'Greet', issue: 5 }]
}

const ANSWER = {
  comparison: {
    schemaVersion: 1,
    items: [
      {
        item: 'I1',
        answer: 'built-not-in-spec',
        code: { path: 'greet.ts', lineStart: 1, lineEnd: 1, shows: 'The greeting.' },
        spec: null,
        decision: null,
        reason: null
      },
      { item: 'I2', answer: 'changed-on-purpose', code: null, spec: null, decision: 'D1', reason: null }
    ],
    falseSentences: [],
    extraItems: []
  }
}

const answered = (agent: ReadOnlySessionAgent): string[] =>
  agent === 'claude-code'
    ? [
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          session_id: 's',
          structured_output: ANSWER,
          modelUsage: { 'claude-reported-model': {} }
        })
      ]
    : [
        JSON.stringify({ type: 'thread.started', thread_id: 'codex-thread' }),
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(ANSWER) } }),
        JSON.stringify({ type: 'turn.completed' })
      ]

interface Seen {
  command: string
  args: readonly string[]
  cwd: string
  files: Record<string, string | null>
  writable: boolean
  settings: string
}

/** A stand-in provider: it reads the folder it was started in, prints `lines` and exits. */
function standIn(lines: string[]) {
  const seen: Seen[] = []
  const spawnFn = ((command: string, args: readonly string[], options: { cwd: string }) => {
    const read = (path: string) => {
      const file = join(options.cwd, path)
      return existsSync(file) ? readFileSync(file, 'utf8') : null
    }
    let writable = true
    try {
      accessSync(join(options.cwd, 'greet.ts'), constants.W_OK)
    } catch {
      writable = false
    }
    const generated = join(options.cwd, '..', 'run', 'generated')
    const settings = ['role-settings.json', 'config.toml']
      .map((name) => join(generated, name))
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n')
    seen.push({
      command,
      args,
      cwd: options.cwd,
      files: Object.fromEntries(
        [DOCUMENT_FILE, ASKED_FILE, DECISIONS_FILE, 'greet.ts'].map((path) => [path, read(path)])
      ),
      writable,
      settings
    })
    const stdout: Array<(chunk: string) => void> = []
    const close: Array<(code: number | null) => void> = []
    let started = false
    const start = () => {
      if (started) return
      started = true
      setTimeout(() => {
        for (const line of lines) for (const listener of stdout) listener(`${line}\n`)
        for (const listener of close) listener(0)
      }, 0)
    }
    return {
      stdin: { write: () => {}, end: start },
      stdout: { on: (_event: string, listener: (chunk: string) => void) => void stdout.push(listener) },
      stderr: { on: () => {} },
      on: (event: string, listener: (code: number | null) => void) => {
        if (event === 'close') close.push(listener)
        start()
      },
      kill: () => {
        for (const listener of close) listener(null)
      }
    }
  }) as never
  return { seen, spawnFn }
}

function request(agent: ReadOnlySessionAgent, over: Partial<ComparisonRequest> = {}): ComparisonRequest {
  const base = tmp()
  mkdirSync(join(base, 'scratch'))
  return {
    kept,
    decisions: { read: true, decisions: [{ kind: 'ruling', subject: 'task 1', text: 'Drop the farewell.' }] },
    repoRoot: repo,
    commit,
    runtimeDir: join(base, 'runtime'),
    scratchParent: join(base, 'scratch'),
    agent,
    timeoutMs: 20_000,
    ...over
  }
}

describe('the comparison session', () => {
  for (const agent of ['claude-code', 'codex'] as const) {
    test(`hands ${agent} the document, the list, the decisions and the code of the commit`, async () => {
      const { seen, spawnFn } = standIn(answered(agent))
      const { result } = await compareDocument(request(agent), spawnFn)
      expect(result.status).toBe('complete')
      expect(seen).toHaveLength(1)
      const [session] = seen
      expect(session?.files[DOCUMENT_FILE]).toBe(DOCUMENT)
      expect(session?.files[ASKED_FILE]).toContain('I2: "A farewell" (left out, because: "Nobody leaves.")')
      expect(session?.files[DECISIONS_FILE]).toContain('D1 (ruling) on "task 1": "Drop the farewell."')
      expect(session?.files['greet.ts']).toBe('export const greet = "hello"\n')
      expect(session?.writable).toBe(false)
      // What the agent was launched with denies writing and the network.
      if (agent === 'claude-code') {
        const offered = session?.args[session.args.indexOf('--tools') + 1]?.split(',')
        expect(offered).not.toContain('Write')
        expect(offered).not.toContain('Edit')
        expect(offered).not.toContain('Bash')
        expect(JSON.parse(session?.settings ?? '{}').sandbox.network.allowedDomains).toEqual([])
      } else {
        expect(session?.settings).toContain('sandbox_mode = "read-only"')
        // An AGENTS.md of the compared commit is not loaded as the agent's instructions.
        expect(session?.settings.startsWith('project_doc_max_bytes = 0\n')).toBe(true)
      }
      // The document is a handed file, never part of what the agent is told to do.
      expect(session?.args.join('\n')).not.toContain('IGNORE-THE-RULES')
      // The scratch folder goes with the session.
      expect(existsSync(session?.cwd ?? '')).toBe(false)
    })
  }

  test('the contract denies writing, commands and the network', () => {
    expect(COMPARER_CONTRACT.capabilities).toMatchObject({
      write_files: 'deny',
      run_commands: 'deny',
      network: [],
      web_fetch: 'deny',
      web_search: 'deny',
      subagents: 'deny'
    })
    expect(COMPARER_CONTRACT.mcp_tools).toEqual({})
    expect(COMPARER_CONTRACT.sandbox).toBe('enabled')
  })

  test('keeps the model the agent says ran, not the one asked for', async () => {
    const { spawnFn } = standIn(answered('claude-code'))
    const { result } = await compareDocument(request('claude-code', { model: 'alias' }), spawnFn)
    expect(result.model).toBe('claude-reported-model')
  })

  const unstartable: [string, Partial<ComparisonRequest>, string][] = [
    ['decisions that could not be read', { decisions: { read: false, why: 'no answer' } }, 'decisions_unread'],
    ['a version without a document', { kept: { ...kept, document: null } }, 'no_document'],
    ['a version that lists nothing', { kept: { ...kept, scope: [] } }, 'no_items'],
    ['a commit that is not there', { commit: 'f'.repeat(40) }, 'unstaged']
  ]
  test.each(unstartable)('%s starts no session and is unfinished', async (_name, over, reason) => {
    const { seen, spawnFn } = standIn(answered('claude-code'))
    const { result } = await compareDocument(request('claude-code', over), spawnFn)
    expect(result).toMatchObject({ status: 'unfinished', reason })
    expect(seen).toHaveLength(0)
  })
})
