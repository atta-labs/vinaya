import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CLAUDE_CODE_COMMAND,
  CLAUDE_CODE_EVENTS,
  CODEX_COMMAND,
  CODEX_EVENTS,
  CODEX_HOOKS_FILE,
  inspectCommandHook,
  installClaudeCode,
  installCodex,
  logHookHost,
  mergeCommandHooks
} from '../src/hooks/install.js'
import * as sdk from '../src/index.js'

const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))
const temps: string[] = []

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-log-install-'))
  temps.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))

test('claude-code install adds the command for every event into a new settings file', () => {
  const project = temp()
  const result = installClaudeCode(project)
  const file = join(project, '.claude', 'settings.json')
  expect(result).toMatchObject({ ok: true, written: [file], unchanged: [] })
  const { hooks } = json(file)
  expect(Object.keys(hooks).sort()).toEqual([...CLAUDE_CODE_EVENTS].sort())
  for (const event of CLAUDE_CODE_EVENTS) {
    expect(hooks[event]).toEqual([{ hooks: [{ type: 'command', command: CLAUDE_CODE_COMMAND }] }])
  }
})

test('claude-code install keeps existing settings and hooks, and a second run changes nothing', () => {
  const project = temp()
  const file = join(project, '.claude', 'settings.json')
  mkdirSync(join(project, '.claude'))
  const existing = {
    model: 'opus',
    permissions: { allow: ['Bash(ls:*)'] },
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-check' }] }],
      Notification: [{ hooks: [{ type: 'command', command: 'notify' }] }]
    }
  }
  writeFileSync(file, JSON.stringify(existing))
  expect(installClaudeCode(project)).toMatchObject({ ok: true, written: [file] })
  const first = readFileSync(file, 'utf8')
  const settings = JSON.parse(first)
  expect(settings.model).toBe('opus')
  expect(settings.permissions).toEqual(existing.permissions)
  expect(settings.hooks.Notification).toEqual(existing.hooks.Notification)
  expect(settings.hooks.PreToolUse).toEqual([
    existing.hooks.PreToolUse[0],
    { hooks: [{ type: 'command', command: CLAUDE_CODE_COMMAND }] }
  ])
  expect(installClaudeCode(project)).toMatchObject({ ok: true, written: [], unchanged: [file] })
  expect(readFileSync(file, 'utf8')).toBe(first)
})

test('claude-code install refuses a settings file that is not JSON, naming it, and leaves it alone', () => {
  const project = temp()
  const file = join(project, '.claude', 'settings.json')
  mkdirSync(join(project, '.claude'))
  writeFileSync(file, '{ not json')
  const result = installClaudeCode(project)
  expect(result.ok).toBe(false)
  expect(result.ok === false && result.message).toContain(file)
  expect(readFileSync(file, 'utf8')).toBe('{ not json')
})

test('codex install writes the project hooks file in Codex\u2019s format and says how to trust it', () => {
  const project = temp()
  const result = installCodex(project)
  const file = join(project, CODEX_HOOKS_FILE)
  expect(result).toMatchObject({ ok: true, written: [file] })
  const { hooks } = json(file)
  expect(Object.keys(hooks).sort()).toEqual([...CODEX_EVENTS].sort())
  for (const event of CODEX_EVENTS) {
    expect(hooks[event]).toEqual([{ hooks: [{ type: 'command', command: CODEX_COMMAND }] }])
  }
  const notes = result.ok ? result.notes.join('\n') : ''
  expect(notes).toContain('trusted project')
  expect(notes).toContain('/hooks')
  expect(installCodex(project)).toMatchObject({ ok: true, written: [], unchanged: [file] })
})

test('codex install keeps another tool\u2019s hooks in the same file', () => {
  const project = temp()
  const file = join(project, CODEX_HOOKS_FILE)
  mkdirSync(join(project, '.codex'), { recursive: true })
  const theirs = { hooks: [{ type: 'command', command: 'node other.js' }] }
  writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [theirs] } }))
  expect(installCodex(project).ok).toBe(true)
  const { hooks } = json(file)
  expect(hooks.SessionStart).toEqual([theirs, { hooks: [{ type: 'command', command: CODEX_COMMAND }] }])
})

test('codex install refuses a hooks file that is not JSON, naming it, and leaves it alone', () => {
  const project = temp()
  const file = join(project, CODEX_HOOKS_FILE)
  mkdirSync(join(project, '.codex'), { recursive: true })
  writeFileSync(file, 'oops')
  const refused = installCodex(project)
  expect(refused.ok === false && refused.message).toContain(file)
  expect(readFileSync(file, 'utf8')).toBe('oops')
})

test('the command line installs claude-code and refuses unknown hosts', () => {
  const project = temp()
  const run = (...args: string[]) =>
    Bun.spawnSync([process.execPath, entry, ...args], { cwd: project, env: { ...process.env, VINAYA_REPO: '' } })
  const done = run('install', 'claude-code')
  expect(done.exitCode).toBe(0)
  expect(done.stdout.toString()).toContain(join(project, '.claude', 'settings.json'))
  expect(run('install', 'claude-code').stdout.toString()).toContain('unchanged')
  expect(run('install', 'nope').exitCode).toBe(2)
})

const PINNED = 'npx --yes -p @attalabs/vinaya-log-sdk@1.2.3 vinaya-log hook claude-code'
const EARLIER = 'npx --yes -p @attalabs/vinaya-log-sdk@1.0.0 vinaya-log hook claude-code'
const SOURCE = 'bun "$CLAUDE_PROJECT_DIR"/packages/log-sdk/src/bin/vinaya-log.ts hook claude-code'

test('the public entry exports the merge, the inspection and the Codex trust steps', () => {
  expect(sdk.mergeCommandHooks).toBe(mergeCommandHooks)
  expect(sdk.inspectCommandHook).toBe(inspectCommandHook)
  expect(sdk.logHookHost).toBe(logHookHost)
  expect(sdk.CODEX_TRUST_STEPS.join(' ')).toContain('/hooks')
})

test('a Log hook command is recognized by its vinaya-log hook tail, whatever launches it', () => {
  expect(logHookHost(CLAUDE_CODE_COMMAND)).toBe('claude-code')
  expect(logHookHost(PINNED)).toBe('claude-code')
  expect(logHookHost(SOURCE)).toBe('claude-code')
  expect(logHookHost('bun packages/log-sdk/src/bin/vinaya-log.ts hook codex')).toBe('codex')
  expect(logHookHost('my-vinaya-log hook claude-code')).toBeUndefined()
  expect(logHookHost('vinaya-log hook claude-code --extra')).toBeUndefined()
  expect(logHookHost('notify')).toBeUndefined()
})

test('the exported merge adds the given command for each event, keeping existing hooks', () => {
  const existing = {
    model: 'opus',
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-check' }] }] }
  }
  const merged = mergeCommandHooks(JSON.stringify(existing), [{ command: PINNED, events: CLAUDE_CODE_EVENTS }], 'f')
  expect(merged.ok).toBe(true)
  const settings = JSON.parse((merged.ok && merged.content) || '{}')
  expect(settings.model).toBe('opus')
  expect(settings.hooks.PreToolUse).toEqual([
    existing.hooks.PreToolUse[0],
    { hooks: [{ type: 'command', command: PINNED }] }
  ])
  for (const event of CLAUDE_CODE_EVENTS) {
    expect(settings.hooks[event].at(-1)).toEqual({ hooks: [{ type: 'command', command: PINNED }] })
  }
})

test('the exported merge changes nothing on a second run', () => {
  const first = mergeCommandHooks(undefined, [{ command: PINNED, events: CLAUDE_CODE_EVENTS }], 'f')
  const text = (first.ok && first.content) || ''
  expect(text).not.toBe('')
  expect(mergeCommandHooks(text, [{ command: PINNED, events: CLAUDE_CODE_EVENTS }], 'f')).toEqual({
    ok: true,
    content: undefined
  })
})

test('the exported merge replaces an earlier version of the Log hook in place instead of adding one', () => {
  const theirs = { type: 'command', command: 'notify' }
  const text = JSON.stringify({
    hooks: {
      Stop: [{ hooks: [theirs, { type: 'command', command: EARLIER, timeout: 9 }] }],
      SessionStart: [
        { hooks: [{ type: 'command', command: SOURCE }] },
        { hooks: [{ type: 'command', command: EARLIER }] }
      ]
    }
  })
  const merged = mergeCommandHooks(text, [{ command: PINNED, events: ['Stop', 'SessionStart'] }], 'f')
  const { hooks } = JSON.parse((merged.ok && merged.content) || '{}')
  expect(hooks.Stop).toEqual([{ hooks: [theirs, { type: 'command', command: PINNED, timeout: 9 }] }])
  // Two earlier copies collapse to one: two would record every event twice.
  expect(hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: PINNED }] }])
})

test('the exported merge registers a timeout and keeps a different command for the same event', () => {
  const merged = mergeCommandHooks(
    undefined,
    [
      { command: '$CLAUDE_PROJECT_DIR/.claude/hooks/track-transcript.sh', events: ['Stop'], timeout: 5 },
      { command: PINNED, events: ['Stop'] }
    ],
    'f'
  )
  const { hooks } = JSON.parse((merged.ok && merged.content) || '{}')
  expect(hooks.Stop).toEqual([
    { hooks: [{ type: 'command', command: '$CLAUDE_PROJECT_DIR/.claude/hooks/track-transcript.sh', timeout: 5 }] },
    { hooks: [{ type: 'command', command: PINNED }] }
  ])
})

test('the exported merge refuses a file it cannot read, naming the label', () => {
  expect(mergeCommandHooks('[]', [{ command: PINNED, events: ['Stop'] }], 'the-file')).toEqual({
    ok: false,
    message: expect.stringContaining('the-file')
  })
  expect(mergeCommandHooks('{"hooks":{"Stop":{}}}', [{ command: PINNED, events: ['Stop'] }], 'the-file').ok).toBe(false)
})

test('the inspection names each event as current, another launch of the hook, or missing', () => {
  const text = JSON.stringify({
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: PINNED }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: EARLIER }] }]
    }
  })
  expect(inspectCommandHook(text, { command: PINNED, events: ['Stop', 'SessionStart', 'SessionEnd'] }, 'f')).toEqual({
    ok: true,
    events: [
      { event: 'Stop', state: 'current' },
      { event: 'SessionStart', state: 'other', found: EARLIER },
      { event: 'SessionEnd', state: 'missing' }
    ]
  })
})

test('the inspection names a hook held more than once as a duplicate with its count, never as another version', () => {
  const text = JSON.stringify({
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: PINNED }] }, { hooks: [{ type: 'command', command: PINNED }] }],
      SessionStart: [
        { hooks: [{ type: 'command', command: PINNED }] },
        { hooks: [{ type: 'command', command: EARLIER }] }
      ]
    }
  })
  expect(inspectCommandHook(text, { command: PINNED, events: ['Stop', 'SessionStart'] }, 'f')).toEqual({
    ok: true,
    events: [
      { event: 'Stop', state: 'duplicate', count: 2 },
      { event: 'SessionStart', state: 'duplicate', count: 2 }
    ]
  })
})

test('install replaces an earlier version of its own Log hook', () => {
  const project = temp()
  const file = join(project, '.claude', 'settings.json')
  mkdirSync(join(project, '.claude'))
  writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: EARLIER }] }] } }))
  expect(installClaudeCode(project)).toMatchObject({ ok: true, written: [file] })
  expect(json(file).hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: CLAUDE_CODE_COMMAND }] }])
})
