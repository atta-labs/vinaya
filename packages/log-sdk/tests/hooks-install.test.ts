import { afterEach, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CLAUDE_CODE_COMMAND,
  CLAUDE_CODE_EVENTS,
  CODEX_COMMAND,
  CODEX_EVENTS,
  CODEX_MARKETPLACE_DIR,
  installClaudeCode,
  installCodex
} from '../src/hooks/install.js'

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

function fakeCodex(exit = 0) {
  const bin = temp()
  const calls = join(bin, 'calls.txt')
  const script = join(bin, 'codex')
  writeFileSync(script, `#!/bin/sh\necho "$@" >> "${calls}"\nexit ${exit}\n`)
  chmodSync(script, 0o755)
  return { PATH: bin, calls }
}

test('codex install writes the plugin and marketplace and calls codex’s two plugin commands', () => {
  const project = temp()
  const codex = fakeCodex()
  const result = installCodex(project, { PATH: codex.PATH })
  const root = join(project, CODEX_MARKETPLACE_DIR)
  expect(result.ok).toBe(true)
  const marketplace = json(join(root, '.agents', 'plugins', 'marketplace.json'))
  expect(marketplace.plugins[0].source).toEqual({ source: 'local', path: './plugins/vinaya-log-hooks' })
  const plugin = join(root, 'plugins', 'vinaya-log-hooks')
  expect(json(join(plugin, '.codex-plugin', 'plugin.json')).name).toBe('vinaya-log-hooks')
  const { hooks } = json(join(plugin, 'hooks.json'))
  expect(Object.keys(hooks).sort()).toEqual([...CODEX_EVENTS].sort())
  for (const event of CODEX_EVENTS) {
    expect(hooks[event]).toEqual([{ hooks: [{ type: 'command', command: CODEX_COMMAND }] }])
  }
  expect(readFileSync(codex.calls, 'utf8').trim().split('\n')).toEqual([
    `plugin marketplace add ${root} --json`,
    'plugin add vinaya-log-hooks@vinaya-log --json'
  ])
  const again = installCodex(project, { PATH: codex.PATH })
  expect(again).toMatchObject({ ok: true, written: [] })
})

test('codex install prints the two commands when codex is not on the path', () => {
  const project = temp()
  const result = installCodex(project, { PATH: temp() })
  expect(result.ok).toBe(true)
  const notes = result.ok ? result.notes.join('\n') : ''
  expect(notes).toContain('codex plugin marketplace add ' + join(project, CODEX_MARKETPLACE_DIR))
  expect(notes).toContain('codex plugin add vinaya-log-hooks@vinaya-log')
})

test('codex install reports a failing codex and an unreadable manifest', () => {
  const project = temp()
  const failed = installCodex(project, { PATH: fakeCodex(1).PATH })
  expect(failed.ok).toBe(false)
  const manifest = join(project, CODEX_MARKETPLACE_DIR, 'plugins', 'vinaya-log-hooks', 'hooks.json')
  writeFileSync(manifest, 'oops')
  const refused = installCodex(project, { PATH: temp() })
  expect(refused.ok === false && refused.message).toContain(manifest)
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
