import { execFileSync } from 'node:child_process'
import { describe, expect, test } from 'bun:test'
import { COMMANDS } from '@harness/workflow/integration/commands.js'
import {
  declaredCommandNames,
  exerciseArchiveTranche,
  EXERCISES,
  EXEMPTIONS,
  formatRunReport,
  HANDLED_INLINE,
  programNames,
  RUN_ORDER,
  runPassed,
  uncoveredShippedCommands
} from '../scripts/verify-published-lifecycle'

// The shipped-command lifecycle only runs after a release, against an
// installed artifact. These tests read the same declarations statically, in the
// ordinary suite, so a shipped command added without an exercise, an inline
// handling or a stated exemption fails at pull-request time instead of at the
// next release. Nothing here installs, packs or reaches a forge:
// the archive exercise runs only against a stand-in for its command runner.

const shipped = [...COMMANDS.filter((c) => c.status === 'shipped').map((c) => c.name), ...programNames()]

describe('verify-published-lifecycle coverage', () => {
  test('every shipped command has an exercise, an inline handling or an exemption', () => {
    expect(uncoveredShippedCommands()).toEqual([])
  })

  test('a synthetic shipped command with no entry is reported by name', () => {
    const synthetic = [...COMMANDS, { name: 'synthetic uncovered command', status: 'shipped' }]
    expect(uncoveredShippedCommands(synthetic)).toEqual(['synthetic uncovered command'])
  })

  test('a synthetic command that is not shipped is not reported', () => {
    const synthetic = [...COMMANDS, { name: 'synthetic planned command', status: 'planned' }]
    expect(uncoveredShippedCommands(synthetic)).toEqual([])
  })

  test('no exercise, exemption or inline handling names a command the registry does not ship', () => {
    const stale = declaredCommandNames().filter((name) => !shipped.includes(name))
    expect(stale).toEqual([])
  })

  test('every exercise except init is in the run order, and every run-order entry is an exercise', () => {
    const missingFromOrder = Object.keys(EXERCISES).filter(
      (name) => name !== 'init' && !RUN_ORDER.includes(name as never)
    )
    const notAnExercise = RUN_ORDER.filter((name) => !(name in EXERCISES))
    expect({ missingFromOrder, notAnExercise }).toEqual({ missingFromOrder: [], notAnExercise: [] })
  })

  test('the run order lists no exercise twice', () => {
    expect(new Set(RUN_ORDER).size).toBe(RUN_ORDER.length)
  })

  test('`vinaya-sync` runs after `vinaya-log-emit`, whose folder it reads', () => {
    expect(RUN_ORDER.indexOf('vinaya-sync')).toBeGreaterThan(RUN_ORDER.indexOf('vinaya-log-emit'))
  })

  test('no command has both an exercise and an exemption', () => {
    const both = Object.keys(EXERCISES).filter((name) => name in EXEMPTIONS)
    const inlineAndExempt = [...HANDLED_INLINE].filter((name) => name in EXEMPTIONS)
    expect({ both, inlineAndExempt }).toEqual({ both: [], inlineAndExempt: [] })
  })

  test('every exemption states its reason', () => {
    const empty = Object.entries(EXEMPTIONS)
      .filter(([, reason]) => reason.trim().length === 0)
      .map(([name]) => name)
    expect(empty).toEqual([])
  })
})

type Results = Parameters<typeof runPassed>[0]

const everyPassed = (): Map<string, { status: 'pass' | 'fail' | 'not-run'; detail: string }> =>
  new Map(shipped.map((name) => [name, { status: 'pass', detail: 'ok' }]))

const lineFor = (results: Results, name: string): string | undefined =>
  formatRunReport(results, 'a stand-in package')
    .split('\n')
    .find((line) => line.slice(2).startsWith(`${name} `))

const aCommand = COMMANDS.find((c) => c.status === 'shipped')?.name ?? ''
const aProgram = programNames().find((name) => !COMMANDS.some((c) => c.name === name)) ?? ''

describe('run report', () => {
  test('a failed program that is no shipped command is printed, counted and fails the run', () => {
    const results = everyPassed().set(aProgram, { status: 'fail', detail: 'broke here' })
    expect(lineFor(results, aProgram)).toMatch(/^✗ .*broke here$/)
    expect(formatRunReport(results, 'x')).toContain(`(${shipped.length - 1} pass, 1 fail, 0 not run)`)
    expect(runPassed(results)).toBe(false)
  })

  test('a command and a program without a result are each named and fail it', () => {
    for (const name of [aCommand, aProgram]) {
      const results = everyPassed()
      results.delete(name)
      expect(lineFor(results, name)).toMatch(/^✗ .*no result/)
      expect(formatRunReport(results, 'x')).toContain('1 fail')
      expect(runPassed(results)).toBe(false)
    }
  })

  test('with every result passed it passes and counts the shipped commands plus the programs', () => {
    const count = COMMANDS.filter((c) => c.status === 'shipped').length + programNames().length
    const results = everyPassed()
    expect(formatRunReport(results, 'x')).toContain(`${count} commands and programs (${count} pass, 0 fail, 0 not run)`)
    expect(runPassed(results)).toBe(true)
  })
})

type Runner = NonNullable<Parameters<typeof exerciseArchiveTranche>[1]>

// Answers every command from memory and records it: no login is read and nothing is created.
function standIn(answer: (command: string) => { status?: number; stdout?: string; stderr?: string }) {
  const calls: string[] = []
  const environments: (NodeJS.ProcessEnv | undefined)[] = []
  const runner: Runner = (bin, args, _cwd, env) => {
    const command = [bin, ...args].join(' ')
    calls.push(command)
    if (args[0] !== 'auth' && bin === 'gh') environments.push(env)
    return { status: 0, stdout: '', stderr: '', ...answer(command) }
  }
  return { calls, environments, runner }
}

// The repository the script's own look-up answers: this checkout's `origin`.
const HOST = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(
  execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: import.meta.dir, encoding: 'utf8' }).trim()
)?.[1] as string

/** What the code host answers each request of the archive exercise. */
function codeHost(command: string): { status?: number; stdout?: string; stderr?: string } {
  const at = '2026-10-18T09:00:00Z'
  const url = `https://github.com/${HOST}`
  const task = { number: 9, html_url: `${url}/issues/9`, created_at: at, updated_at: at, state: 'open', labels: [] }
  const group = { number: 7, title: 'g', description: null, state: 'closed', html_url: `${url}/milestone/7` }
  const answer = (value: unknown) => ({ stdout: JSON.stringify(value) })
  if (command.includes('vinaya-archive tranche')) return { stdout: 'closed (Milestone #7)' }
  if (command.startsWith(`gh api repos/${HOST}/labels/`)) return { status: 1, stderr: 'gh: Not Found (HTTP 404)' }
  if (command.startsWith(`gh api -X POST repos/${HOST}/labels `)) return answer({ name: 'l' })
  if (command.includes('/milestones')) return answer({ ...group, state: command.includes('POST') ? 'open' : 'closed' })
  // The list by label answers a task carrying the label asked for, as the code host does.
  const listed = /\/issues\?.*labels=([^&]+)/.exec(command)?.[1]
  if (listed !== undefined) return answer([{ ...task, labels: [{ name: decodeURIComponent(listed) }] }])
  if (command.includes('/issues')) return answer(task)
  return {}
}

describe('archive exercise and the GitHub login', () => {
  test('with no GitHub login it starts nothing further, says not run and why, and the run passes', async () => {
    const { calls, runner } = standIn(() => ({ status: 1 }))
    const outcome = await exerciseArchiveTranche('/stand-in/vinaya', runner)
    expect(calls).toEqual(['gh auth token --hostname github.com'])
    const results = everyPassed().set('vinaya-archive tranche', outcome)
    expect(lineFor(results, 'vinaya-archive tranche')).toMatch(/^– .*not run — no GitHub login/)
    expect(formatRunReport(results, 'x')).toContain('0 fail, 1 not run')
    expect(runPassed(results)).toBe(true)
  })

  test('with a GitHub login that refuses the first write, it fails', async () => {
    const { calls, runner } = standIn((command) => ({ status: command.startsWith('gh auth token') ? 0 : 1 }))
    const outcome = await exerciseArchiveTranche('/stand-in/vinaya', runner)
    expect(calls[1]).toStartWith(`gh api repos/${HOST}/labels/`)
    expect(outcome.status).toBe('fail')
    expect(outcome.detail).toContain('ensureLabel: ')
  })

  test('with a GitHub login and every call succeeding, it creates, archives, reads back, removes and passes', async () => {
    const { calls, environments, runner } = standIn(codeHost)
    const outcome = await exerciseArchiveTranche('/stand-in/vinaya', runner)
    expect(outcome).toMatchObject({ status: 'pass' })
    const repo = `repos/${HOST}`
    const slug = /--yes$/.test(calls.find((c) => c.includes('vinaya-archive')) ?? '')
      ? (calls.find((c) => c.includes('vinaya-archive'))?.split(' ')[2] as string)
      : ''
    const label = `vinaya/tranche:${slug}`
    const steps = [
      'gh auth token --hostname github.com',
      `gh api ${repo}/labels/${encodeURIComponent(label)}`,
      `gh api -X POST ${repo}/labels -f name=${label} `,
      `gh api -X POST ${repo}/milestones -f title=${slug}`,
      `gh api -X POST ${repo}/issues -f title=Scratch — ${slug} -f body=`,
      `gh api ${repo}/issues/9 --jq del(.body)`,
      `gh api -X PATCH ${repo}/issues/9 -f state=closed`,
      `gh api ${repo}/issues?state=all&labels=${encodeURIComponent(label)}&per_page=100&page=1`,
      `/stand-in/vinaya-archive tranche ${slug} --yes`,
      `gh api ${repo}/milestones/7`,
      `gh api -X DELETE ${repo}/milestones/7`,
      `gh issue delete 9 -R ${HOST} --yes`,
      `gh label delete ${label} -R ${HOST} --yes`
    ]
    expect(calls).toHaveLength(steps.length)
    for (const [i, step] of steps.entries()) expect(calls[i]).toStartWith(step)
    expect(calls[4]).toContain(`-f labels[]=${label}`)
    // Every call carries the environment of whoever runs the script.
    expect(environments).toHaveLength(steps.length - 2)
    for (const env of environments) expect(env).toBe(process.env)
  })
})
