import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preflight } from '../src/lib/command-args.js'

describe('preflight', () => {
  it('answers --help on a command that had none, without running it', () => {
    for (const [command, args] of [
      ['eject', ['--help']],
      ['doctor', ['-h']],
      ['council', ['list', '--help']],
      ['task', ['run', '--help']]
    ] as const) {
      expect(preflight(command, args).kind).toBe('help')
    }
    expect(preflight('new', ['--help'])).toEqual({ kind: 'group-help', group: 'new' })
    expect(preflight('batch', ['run', '--help']).kind).toBe('run')
  })

  it('refuses an option a command does not know, naming it', () => {
    const refused = preflight('eject', ['--bogus'])
    expect(refused.kind === 'refuse' && refused.message).toContain('--bogus')
    expect(preflight('init', ['--agents=claude', '--yes']).kind).toBe('run')
    expect(preflight('doctrine', ['--role', 'planner', '--print']).kind).toBe('run')
  })

  it('keeps the driver option of upgrade and its value', () => {
    expect(preflight('upgrade', ['--regenerate-managed', '/tmp/tree']).kind).toBe('run')
  })

  it('refuses a spelling the command would silently ignore', () => {
    for (const [command, args] of [
      ['eject', ['--yes', '--dry-run=true']],
      ['upgrade', ['--dry-run=1']],
      ['doctrine', ['--role=planner']],
      ['init', ['--agents', 'claude']]
    ] as const) {
      expect(preflight(command, args).kind).toBe('refuse')
    }
  })

  it('answers help after other words for a command with its own usage', () => {
    expect(preflight('build', ['doc.md', '--help']).kind).toBe('help')
    expect(preflight('pause', ['--lift', '--help']).kind).toBe('help')
  })

  it('points the removed studio command at brain', () => {
    const refused = preflight('studio', [])
    expect(refused.kind === 'refuse' && refused.message).toContain('vinaya brain')
  })

  it('lets a scaffold run only inside a repository, from its root', () => {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-preflight-'))
    try {
      expect(preflight('new', ['check', 'a/b'], root).kind).toBe('refuse')
      mkdirSync(join(root, '.git'))
      mkdirSync(join(root, 'sub'))
      expect(preflight('new', ['check', 'a/b'], join(root, 'sub'))).toEqual({ kind: 'run', chdir: root })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
