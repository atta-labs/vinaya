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
function standIn(answer: (command: string) => { status?: number; stdout?: string }) {
  const calls: string[] = []
  const runner: Runner = (bin, args) => {
    const command = [bin, ...args].join(' ')
    calls.push(command)
    return { status: 0, stdout: '', stderr: '', ...answer(command) }
  }
  return { calls, runner }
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
    expect(calls[1]).toStartWith('gh label create ')
    expect(outcome.status).toBe('fail')
    expect(outcome.detail).toContain('`gh label create` failed')
  })

  test('with a GitHub login and every call succeeding, it creates, archives, reads back, removes and passes', async () => {
    const { calls, runner } = standIn((command) => {
      if (command.includes('/milestones -f ')) return { stdout: '{"number":7}' }
      if (command.startsWith('gh issue create')) return { stdout: 'https://github.com/o/r/issues/9' }
      if (command.startsWith('gh issue list')) return { stdout: '[{"number":9}]' }
      if (command.includes('vinaya-archive tranche')) return { stdout: 'closed (Milestone #7)' }
      if (command.endsWith('/milestones/7')) return { stdout: '{"state":"closed"}' }
      return {}
    })
    const outcome = await exerciseArchiveTranche('/stand-in/vinaya', runner)
    expect(outcome.status).toBe('pass')
    const steps = [
      /^gh auth token /,
      /^gh label create /,
      /^gh api repos\/\S+\/milestones -f title=/,
      /^gh issue create /,
      /^gh issue close 9 /,
      /^gh issue list /,
      /^\/stand-in\/vinaya-archive tranche \S+ --yes$/,
      /^gh api repos\/\S+\/milestones\/7$/,
      /^gh api -X DELETE repos\/\S+\/milestones\/7$/,
      /^gh issue delete 9 /,
      /^gh label delete /
    ]
    expect(calls).toHaveLength(steps.length)
    for (const [i, step] of steps.entries()) expect(calls[i]).toMatch(step)
  })
})
