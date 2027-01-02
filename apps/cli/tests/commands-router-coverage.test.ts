import { describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMMANDS } from '@harness/workflow/integration/commands'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

// The reverse direction of `harness/processes/vinaya-strict/integration/commands.test.ts` (which
// proves every COMMANDS row is dispatched). THIS test proves the opposite:
// every name the router actually dispatches has a COMMANDS row — the
// failure mode that test can't see is a NEW `case` landing in `index.ts`
// with no matching registry entry (silently undocumented, never
// `printHelp()`-visible, never on the web `/docs/cli` reference).
const INDEX_PATH = fileURLToPath(new URL('../src/index.ts', import.meta.url))
const INDEX_SOURCE = readFileSync(INDEX_PATH, 'utf-8')

/**
 * Every command name the router actually reaches: `help` (special-cased
 * pre-switch, see index.ts's own comment), each single-word `case` label,
 * and `"<label> <sub>"` for each `subcommand === '<sub>'` check inside that
 * case's block. A case
 * WITH subcommand branches (`init`, e.g.) still also dispatches its bare
 * label when the `else` branch is a real command call rather than an
 * "Unknown subcommand" refusal (`new`/`pr`, which have no
 * bare form) — detected by the absence of that refusal's
 * `console.error('Unknown ...')` text in the block.
 */
function routedCommandNames(source: string): string[] {
  const names: string[] = ['help']
  const caseRegex = /case '([a-z]+)':([\s\S]*?)(?=\n\s*case '|\n\s*default:)/g
  for (const match of source.matchAll(caseRegex)) {
    const label = match[1] as string
    const block = match[2] as string
    const subcommands = [...block.matchAll(/subcommand === '([a-z][a-z -]*)'/g)].map((m) => m[1] as string)
    // `\s*` matters: biome wraps a long `Unknown '<x>' subcommand` message onto
    // its own line, which silently defeated an adjacency-only regex and made the
    // parser report a bare `pr` form that has no registry row.
    const hasBareForm = subcommands.length === 0 || !/console\.error\(\s*`Unknown/.test(block)
    if (hasBareForm) names.push(label)
    for (const sub of subcommands) names.push(`${label} ${sub}`)
  }
  return names
}

describe('router -> COMMANDS coverage', () => {
  it('every command name the CLI router actually dispatches has a COMMANDS row', () => {
    const routed = routedCommandNames(INDEX_SOURCE)
    expect(routed.length).toBeGreaterThan(0)
    for (const name of routed) {
      const found = COMMANDS.some((c) => c.name === name)
      expect(found, `router dispatches "${name}" but no COMMANDS entry names it`).toBe(true)
    }
  })

  it('the parser extracts the known routed command set exactly — a regression guard on the parser itself', () => {
    const routed = new Set(routedCommandNames(INDEX_SOURCE))
    expect(routed).toEqual(
      new Set([
        'help',
        'version',
        'init',
        'init product',
        'eject',
        'config list',
        'config get',
        'config set',
        'config unset',
        'doctor',
        'doctrine',
        'stats',
        'findings',
        'findings judge',
        'findings plan',
        'findings dismiss',
        'findings reopen',
        'council investigate',
        'council next',
        'council list',
        'council show',
        'council decide',
        'council send',
        'council advise',
        'lessons find',
        'lessons list',
        'lessons show',
        'lessons decide',
        'upgrade',
        'new check',
        'new noop-check',
        'new role',
        'pr rule',
        'task continue',
        'task rule',
        'task run',
        'task status',
        'task switch',
        'build',
        'pause',
        'batch run',
        'batch status',
        'vibe check',
        'vibe review',
        'vibe ship',
        'brain'
      ])
    )
  })
})

describe('COMMANDS -> needs declaration', () => {
  const NEEDS = ['forge', 'default-branch', 'operator-seat']

  it('every command declares what it needs beyond the sandbox, from the known set', () => {
    for (const command of COMMANDS) {
      expect(Array.isArray(command.needs), `\`${command.name}\` declares no \`needs\``).toBe(true)
      for (const need of command.needs) expect(NEEDS, `\`${command.name}\``).toContain(need)
    }
  })

  it("the brain row lists its team-mode flags and says team mode sits behind the team's own proxy", () => {
    const brain = COMMANDS.find((c) => c.name === 'brain')
    expect(brain?.flags?.map((f) => f.flag)).toEqual([
      '--port <n>',
      '--serve',
      '--host-name <name>',
      'install | remove'
    ])
    expect(brain?.details?.join('\n')).toContain("behind the team's own proxy")
    expect(brain?.details?.join('\n')).toContain('brain install')
    expect(COMMANDS.some((c) => c.name.startsWith('brain '))).toBe(false)
  })

  it('declares the reference examples the Test plan gate depends on', () => {
    const needs = (name: string) => COMMANDS.find((c) => c.name === name)?.needs
    expect(needs('task status')).toEqual(['forge'])
    expect(needs('doctrine')).toEqual([])
  })
})

it('task continue is in the list of commands with its flag', () => {
  const command = COMMANDS.find((c) => c.name === 'task continue')
  expect(command?.status).toBe('shipped')
  expect(command?.flags?.map((f) => f.flag)).toEqual(['--list'])
})

describe('task command group help', () => {
  it('lists the task rows for a help flag and keeps the usage error for anything else', () => {
    const home = mkdtempSync(join(tmpdir(), 'vinaya-task-help-'))
    const run = (args: string[]) =>
      spawnSyncBudgeted('bun', [INDEX_PATH, ...args], {
        cwd: home,
        encoding: 'utf8',
        env: { ...stripVinayaEnv(), HOME: home }
      })
    try {
      const rows = COMMANDS.filter((c) => c.name.startsWith('task '))
      expect(rows.length).toBeGreaterThan(0)
      for (const flag of ['--help', '-h']) {
        const result = run(['task', flag])
        expect(result.status).toBe(0)
        expect(result.stderr).not.toContain("Unknown 'task' subcommand")
        for (const r of rows) {
          expect(result.stdout).toContain(r.name)
          expect(result.stdout).toContain(r.description)
        }
      }
      for (const args of [['task', 'bogus'], ['task']]) {
        const result = run(args)
        expect(result.status).toBe(2)
        expect(result.stderr).toContain("Unknown 'task' subcommand")
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

it('refuses to apply the checkout capacity to a different forge repository', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'vinaya-batch-repo-'))
  const env = { ...stripVinayaEnv(), HOME: cwd, VINAYA_REPO: 'elsewhere/target' }
  const run = (command: string, args: string[]) => spawnSyncBudgeted(command, args, { cwd, encoding: 'utf8', env })
  try {
    expect(run('git', ['init', '-q']).status).toBe(0)
    expect(run('git', ['remote', 'add', 'origin', 'https://github.com/example/checkout.git']).status).toBe(0)
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ batch: { maxCapacity: 4 }, logs: false }))
    const result = run('bun', [INDEX_PATH, 'batch', 'run', 'plan', '--agent', 'codex', '--capacity', '4'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('VINAYA_REPO does not match the checkout origin')
    expect(result.stdout).toBe('')
    const status = run('bun', [INDEX_PATH, 'batch', 'status', 'plan', '--json'])
    expect(status.status).toBe(1)
    expect(status.stderr).toContain('VINAYA_REPO does not match the checkout origin')
    expect(status.stdout).toBe('')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

describe('retired role operations', () => {
  it('refuses old command words and subcommands with role-tool directions', () => {
    const home = mkdtempSync(join(tmpdir(), 'vinaya-retired-commands-'))
    const replacements: Record<string, string[]> = {
      issue: [
        'task_issue_create',
        'task_issue_edit',
        'task_issue_surface',
        'task_objectives_edit',
        'task_issue_validate'
      ],
      brief: ['brief_render'],
      milestone: ['milestone_create', 'milestone_edit', 'milestone_adopt', 'milestone_close', 'milestone_status']
    }
    try {
      for (const [word, tools] of Object.entries(replacements)) {
        expect(COMMANDS.some((c) => c.name === word || c.name.startsWith(`${word} `))).toBe(false)
        for (const args of [[word], [word, '--help'], [word, 'create'], [word, 'objectives', 'edit']]) {
          const result = spawnSyncBudgeted('bun', [INDEX_PATH, ...args], {
            cwd: home,
            encoding: 'utf8',
            env: { ...stripVinayaEnv(), HOME: home }
          })
          expect(result.status).toBe(2)
          expect(result.stdout).toBe('')
          expect(result.stderr.trim().split('\n')).toHaveLength(1)
          expect(result.stderr).toContain('is a role tool now')
          for (const tool of tools) expect(result.stderr).toContain(tool)
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
