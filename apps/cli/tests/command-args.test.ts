import { describe, expect, it } from 'bun:test'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMMANDS } from '@harness/workflow/integration/commands.js'
import { OPTIONS, preflight } from '../src/lib/command-args.js'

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

  it('accepts --diff on upgrade, alone and with --dry-run, and names it in the help', () => {
    expect(preflight('upgrade', ['--diff']).kind).toBe('run')
    expect(preflight('upgrade', ['--dry-run', '--diff']).kind).toBe('run')
    expect(preflight('upgrade', ['--diff=1']).kind).toBe('refuse')
    const help = preflight('upgrade', ['--help'])
    expect(help.kind === 'help' && help.text).toContain('--diff')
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
    expect(preflight('brain', ['install', '--help']).kind).toBe('run')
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

// The accepted options are a second list beside what the commands parse and the documents name; these keep them one.
describe('accepted options', () => {
  const repository = join(import.meta.dir, '..', '..', '..')
  const accepted = (...names: string[]) =>
    [...new Set(names.flatMap((name) => Object.keys(OPTIONS[name] ?? {})))].sort()

  it('are exactly the ones each command module parses', () => {
    const modules: Record<string, string[]> = {
      init: ['init', 'init product'],
      upgrade: ['upgrade'],
      eject: ['eject'],
      doctor: ['doctor'],
      doctrine: ['doctrine']
    }
    for (const [module, names] of Object.entries(modules)) {
      const source = readFileSync(join(repository, 'apps/cli/src/commands', `${module}.ts`), 'utf8')
      const parsed = [...source.matchAll(/'(--[a-z][a-z-]*)=?'/g)]
        .map((match) => match[1] as string)
        // An option this module hands to another program (git, or the `bun` doctor asks its version), not one it reads.
        .filter(
          (flag) =>
            ![
              '--absolute-git-dir',
              '--no-renames',
              '--porcelain',
              '--quiet',
              '--short',
              '--verify',
              '--version'
            ].includes(flag)
        )
      expect({ module, options: [...new Set(parsed)].sort() }).toEqual({ module, options: accepted(...names) })
    }
  })

  it('include every option the command catalog declares', () => {
    for (const command of COMMANDS) {
      if (!(command.name in OPTIONS)) continue
      for (const { flag } of command.flags ?? []) {
        expect(accepted(command.name)).toContain(flag.split(/[ =]/)[0] as string)
      }
    }
  })

  it('include every option the documents give these commands', () => {
    const documents = [
      'README.md',
      'apps/cli/README.md',
      'apps/cli/specs/*.md',
      'apps/vinaya-portal/src/content/**/*.md',
      'harness/**/*.md'
    ]
    const named =
      /vinaya (init product|init|upgrade|eject|doctor|doctrine|version)((?: +(?:<[^>\n]*>|\[?--[a-z][\w=<>.,/-]*\]?|[a-z][\w.-]*))*)/g
    const unknown: string[] = []
    for (const pattern of documents) {
      for (const file of globSync(pattern, { cwd: repository })) {
        if (file.includes('node_modules')) continue
        for (const match of readFileSync(join(repository, file), 'utf8').matchAll(named)) {
          const name = match[1] as string
          for (const [flag] of (match[2] ?? '').matchAll(/--[a-z][a-z-]*/g)) {
            if (flag !== '--help' && !accepted(name).includes(flag)) unknown.push(`${file}: vinaya ${name} ${flag}`)
          }
        }
      }
    }
    expect(unknown).toEqual([])
  })
})
