import { describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ReadRecord } from '@attalabs/test-selection'
import { type InventoryView, readTestInventory } from '../test-suites/inventory-check.ts'
import type { RunResult } from '../test-suites/schedule.ts'
import {
  assertRunnerReports,
  type ChangeResult,
  exitStatus,
  groupsFor,
  judgeMisses,
  junitSuiteOf,
  logLine,
  measureChange,
  type MeasureSources,
  missEvidence,
  mutationTexts,
  reportLines,
  run,
  stoppingFile,
  summaryBlock,
  type TreeName,
  unmeasuredChange,
  untrustedRunners,
  vitestFailureTexts
} from './safety-check.ts'

/** Recorded outcomes: which tests fail alone on which tree. */
function recorded(outcomes: Record<TreeName, string[]>) {
  const calls: Array<{ tree: TreeName; tests: string[] }> = []
  const failAlone = async (tree: TreeName, tests: string[]) => {
    calls.push({ tree, tests })
    return new Set(tests.filter((t) => outcomes[tree].includes(t)))
  }
  return { failAlone, calls }
}

describe('judgeMisses', () => {
  const selected = new Set(['kept.test.ts'])

  it('counts a reproduced failure outside the selection that passes on the unmutated head as a miss', async () => {
    const { failAlone } = recorded({ mutated: ['left-out.test.ts'], head: [] })
    expect(await judgeMisses({ failed: ['left-out.test.ts'], selected, failAlone })).toEqual([
      { test: 'left-out.test.ts', verdict: 'miss' }
    ])
  })

  it('does not count a failure that passes when run alone on the mutated tree', async () => {
    const { failAlone, calls } = recorded({ mutated: [], head: [] })
    expect(await judgeMisses({ failed: ['flaky.test.ts'], selected, failAlone })).toEqual([
      { test: 'flaky.test.ts', verdict: 'not-reproduced' }
    ])
    // A test that did not reproduce is never rerun on the head.
    expect(calls.map((c) => c.tree)).toEqual(['mutated'])
  })

  it('does not count a test that already fails alone on the unmutated head', async () => {
    const { failAlone } = recorded({ mutated: ['broken.test.ts'], head: ['broken.test.ts'] })
    expect(await judgeMisses({ failed: ['broken.test.ts'], selected, failAlone })).toEqual([
      { test: 'broken.test.ts', verdict: 'already-failing' }
    ])
  })

  it('never judges, or reruns, a failure inside the selection', async () => {
    const { failAlone, calls } = recorded({ mutated: ['kept.test.ts'], head: [] })
    expect(await judgeMisses({ failed: ['kept.test.ts'], selected, failAlone })).toEqual([])
    expect(calls).toEqual([])
  })

  it('reruns only the failures outside the selection, and on the head only those that reproduced', async () => {
    const { failAlone, calls } = recorded({
      mutated: ['a.test.ts', 'b.test.ts', 'kept.test.ts'],
      head: ['b.test.ts']
    })
    const judged = await judgeMisses({
      failed: ['kept.test.ts', 'c.test.ts', 'b.test.ts', 'a.test.ts', 'a.test.ts'],
      selected,
      failAlone
    })
    expect(judged).toEqual([
      { test: 'a.test.ts', verdict: 'miss' },
      { test: 'b.test.ts', verdict: 'already-failing' },
      { test: 'c.test.ts', verdict: 'not-reproduced' }
    ])
    expect(calls).toEqual([
      { tree: 'mutated', tests: ['a.test.ts', 'b.test.ts', 'c.test.ts'] },
      { tree: 'head', tests: ['a.test.ts', 'b.test.ts'] }
    ])
  })
})

describe('unmeasuredChange', () => {
  const record = { schema: 'x', schemaVersion: 2, commit: 'c', platform: 'linux', tests: {} } as unknown as ReadRecord
  const empty = { mutated: [], unparsed: [] }
  const broken = { ...empty, mutated: [{ file: 'src/a.ts', functions: [{ name: 'f', line: 4, functionLine: 3 }] }] }

  it('reports a change with no reachable record as unmeasured, with why', () => {
    const unmeasured = unmeasuredChange({ record: null, recordNote: 'no run for c', mutation: broken })
    expect(unmeasured).toEqual({ kind: 'no-record', reason: 'no read record is reachable (no run for c)' })
  })

  it('reports a change with nothing to break even when no record is reachable', () => {
    const unmeasured = unmeasuredChange({ record: null, recordNote: 'no run for c', mutation: empty })
    expect(unmeasured?.kind).toBe('no-mutation')
    expect(unmeasured?.reason).toContain('changed no function')
  })

  it('counts a refused mutation as a failed step when it left no mutation to run', () => {
    const unmeasured = unmeasuredChange({
      record,
      recordNote: '',
      mutation: { ...empty, unparsed: [{ file: 'src/a.ts', error: 'invalid syntax' }] }
    })
    expect(unmeasured?.kind).toBe('failed-step')
    expect(unmeasured?.reason).toContain('src/a.ts: invalid syntax')
  })

  it('blocks measurement when a different file was mutated but one mutation was refused', () => {
    const unmeasured = unmeasuredChange({
      record,
      recordNote: '',
      mutation: { ...broken, unparsed: [{ file: 'src/b.ts', error: 'invalid syntax' }] }
    })
    expect(unmeasured).toEqual({
      kind: 'failed-step',
      reason: 'the mutation tool could not parse its changes:\nsrc/b.ts: invalid syntax'
    })
  })

  it('measures a change that has a record and a mutation', () => {
    expect(unmeasuredChange({ record, recordNote: '', mutation: broken })).toBeNull()
  })
})

// A runner without a report blocks the measurement on the unmutated head. On the mutated tree it no longer does: its
// tests are run alone (`measureChange` below). `assertRunnerReports` is the rule of the head.
describe('runner reports', () => {
  const group = 'bun-suite'
  const test = 'a.test.ts'

  it('blocks measurement when a runner is signaled, even if all its tests were selected', () => {
    const run: Pick<RunResult, 'problems'> = {
      problems: [{ code: 'interrupted', group, path: group, detail: 'the runner was signaled: SIGTERM' }]
    }
    expect(() => assertRunnerReports(run)).toThrow('bun-suite: the runner was signaled: SIGTERM')
  })

  it('blocks measurement when a failed isolated runner has no result for its file', () => {
    const run: Pick<RunResult, 'problems' | 'outcomes'> = {
      problems: [{ code: 'missing', group, path: test, detail: 'scheduled but not reported executed' }],
      outcomes: [
        { group, trusted: true, executed: [], failed: [], unreported: [test], confirmed: [], obligations: [test] }
      ]
    }
    expect(() => assertRunnerReports(run)).toThrow('scheduled but not reported executed')
  })

  it('accepts a trusted runner with a report naming a failed file', () => {
    const run: Pick<RunResult, 'problems' | 'outcomes'> = {
      problems: [],
      outcomes: [
        { group, trusted: true, executed: [test], failed: [test], unreported: [], confirmed: [], obligations: [test] }
      ]
    }
    expect(() => assertRunnerReports(run)).not.toThrow()
  })

  it('blocks measurement when a runner reports files but its result is untrusted', () => {
    expect(() =>
      assertRunnerReports({
        problems: [],
        outcomes: [
          {
            group,
            trusted: false,
            executed: [test],
            failed: [],
            unreported: [],
            confirmed: [],
            obligations: [test]
          }
        ]
      })
    ).toThrow('the runner did not leave a trustworthy report')
  })
})

describe('mutation evidence', () => {
  it('reads the mutation text out of a JUnit failure message, entities decoded', () => {
    const xml = '<failure type="Error" message="mutate-changes: src/a.ts:12 Foo.&lt;anonymous&gt;&#10;    at run"/>'
    expect(mutationTexts(xml)).toEqual(['src/a.ts:12 Foo.<anonymous>'])
  })

  it('reads it out of a Vitest JSON report by file', () => {
    const json = JSON.stringify({
      testResults: [
        {
          name: '/root/pkg/a.test.ts',
          assertionResults: [{ failureMessages: ['Error: mutate-changes: pkg/a.ts:3 f\n at x'] }]
        },
        { name: '/root/pkg/b.test.ts', assertionResults: [] }
      ]
    })
    const texts = vitestFailureTexts(json, '/root')
    expect(mutationTexts(texts.get('pkg/a.test.ts') ?? '')).toEqual(['pkg/a.ts:3 f'])
    expect(texts.has('pkg/b.test.ts')).toBe(false)
  })

  const mutation = {
    mutated: [
      { file: 'src/a.ts', functions: [{ name: 'f', line: 4, functionLine: 3 }] },
      { file: 'src/b.ts', functions: [{ name: 'g', line: 9, functionLine: 8 }] }
    ]
  }

  it('names the line the failure message carries', () => {
    expect(missEvidence({ messages: 'mutate-changes: src/b.ts:9 g', reads: ['src/a.ts'], mutation })).toBe(
      'src/b.ts:9 g'
    )
  })

  it('otherwise names the mutated functions in the files the test read', () => {
    const text = missEvidence({ messages: 'expected 1 to be 2', reads: ['src/a.ts', 'README.md'], mutation })
    expect(text).toContain('src/a.ts:4 f')
    expect(text).not.toContain('src/b.ts')
  })

  it('names every mutated function when no record says what the test read', () => {
    const text = missEvidence({ messages: undefined, reads: undefined, mutation })
    expect(text).toContain('src/a.ts:4 f')
    expect(text).toContain('src/b.ts:9 g')
  })
})

describe('junitSuiteOf', () => {
  const xml =
    '<testsuites><testsuite name="a.test.ts" tests="1"><failure message="mutate-changes: src/a.ts:1 f"/></testsuite>' +
    '<testsuite name="b.test.ts" tests="1"><failure message="mutate-changes: src/b.ts:2 g"/></testsuite></testsuites>'

  it('keeps only the suite of the named file', () => {
    expect(mutationTexts(junitSuiteOf(xml, 'b.test.ts', false))).toEqual(['src/b.ts:2 g'])
  })

  it('keeps failures inside nested describe suites and matches on a path boundary', () => {
    const nested =
      '<testsuites><testsuite name="a" file="/r/ab.test.ts"><testsuite name="d"><failure message="mutate-changes: x.ts:1 f"/></testsuite></testsuite>' +
      '<testsuite name="b" file="/r/b.test.ts"><testsuite name="d"><failure message="mutate-changes: y.ts:2 g"/></testsuite></testsuite></testsuites>'
    expect(mutationTexts(junitSuiteOf(nested, 'b.test.ts', false))).toEqual(['y.ts:2 g'])
  })

  it('gives nothing for a file with no suite unless the group holds only that file', () => {
    expect(junitSuiteOf(xml, 'c.test.ts', false)).toBe('')
    expect(junitSuiteOf(xml, 'c.test.ts', true)).toBe(xml)
  })
})

describe('reportLines', () => {
  const base: ChangeResult = {
    head: 'abcdef0123456789',
    subject: 'Fix(x): thing',
    selected: 12,
    total: 340,
    unmeasured: null,
    misses: [],
    notMisses: [],
    unbroken: []
  }

  it('reports the selected count against the suite size for every change', () => {
    expect(reportLines(base)[0]).toContain('selected 12 of 340 tests')
  })

  it('names each miss and its mutated line', () => {
    const lines = reportLines({ ...base, misses: [{ test: 'a.test.ts', evidence: 'src/a.ts:4 f' }] })
    expect(lines[0]).toContain('MISS abcdef012345')
    expect(lines[1]).toBe('  a.test.ts: src/a.ts:4 f')
  })

  it('never reports an unmeasured change as passing', () => {
    const unmeasured = { kind: 'no-record', reason: 'no read record is reachable' } as const
    const [line] = reportLines({ ...base, unmeasured })
    expect(line).toStartWith('UNMEASURED')
    expect(line).not.toStartWith('ok')
  })

  it('reports the end of both output streams from a failed command', () => {
    const result = { ...base }
    try {
      run(process.cwd(), process.execPath, [
        '-e',
        [
          'console.log("stdout start\\n" + "o".repeat(10000) + "\\nstdout penultimate\\nstdout end")',
          'console.error("stderr start\\n" + "e".repeat(10000) + "\\nstderr penultimate\\nstderr end")',
          'process.exitCode = 7'
        ].join('; ')
      ])
    } catch (error) {
      result.unmeasured = { kind: 'failed-step', reason: (error as Error).message }
    }
    const [first, ...rest] = reportLines(result)
    expect(first).toStartWith('UNMEASURED')
    expect(first).toContain('failed (exit 7)')
    const output = rest.join('\n')
    expect(output).toContain('stdout tail:')
    expect(output).toContain('  stdout penultimate\n  stdout end')
    expect(output).toContain('stderr tail:')
    expect(output).toContain('  stderr penultimate\n  stderr end')
    expect(output).not.toContain('  stdout start')
    expect(output).not.toContain('  stderr start')
    expect(exitStatus([result])).toBe(2)
  })

  it('reports a failed commit lookup and assigns it the unmeasured exit status', async () => {
    const result = await measureChange(process.cwd(), 'refs/test/selection-safety-missing')
    expect(reportLines(result)[0]).toStartWith('UNMEASURED')
    expect(result.unmeasured?.reason).toContain('git log')
    expect(reportLines(result)).toContain('  stderr tail:')
    expect(exitStatus([result])).toBe(2)
  })

  it('renders workflow markers and carriage returns in diagnostic lines as inert text', () => {
    const unmeasured = {
      kind: 'failed-step',
      reason: 'build failed\n  ::warning::example\nstderr\r##[warning]example'
    } as const
    const lines = reportLines({ ...base, unmeasured }).map(logLine)
    expect(lines[0]).toStartWith('UNMEASURED')
    expect(lines.slice(1)).toEqual(['    :\\x3awarning:\\x3aexample', '  stderr\\r#\\x23[warning]example'])
  })

  it('keeps links, HTML and code fences literal in the job summary', () => {
    const lines = ['UNMEASURED change', '  [link](https://example.test)', '', '```', '<h1>diagnostic</h1>\r# text']
    expect(summaryBlock(lines)).toBe(
      '\n    UNMEASURED change\n      [link](https://example.test)\n    \n    ```\n    <h1>diagnostic</h1>\\r# text\n\n'
    )
  })

  it('exits successfully for measured clean changes and changes with nothing to break', () => {
    const noMutation = { ...base, unmeasured: { kind: 'no-mutation', reason: 'nothing to break' } } as const
    expect(reportLines(noMutation)[0]).toStartWith('UNMEASURED')
    expect(exitStatus([base])).toBe(0)
    expect(exitStatus([noMutation])).toBe(0)
  })

  it('exits with an unmeasured status when a read record was needed and unreachable', () => {
    const noRecord = { ...base, unmeasured: { kind: 'no-record', reason: 'no read record' } } as const
    expect(exitStatus([base, noRecord])).toBe(2)
  })

  it('gives misses priority without hiding other changes that could not be measured', () => {
    const missed = { ...base, misses: [{ test: 'a.test.ts', evidence: 'src/a.ts:4 f' }] }
    const failed = { ...base, unmeasured: { kind: 'failed-step', reason: 'build failed' } } as const
    expect(reportLines(missed)[0]).toStartWith('MISS')
    expect(reportLines(failed)[0]).toStartWith('UNMEASURED')
    expect(exitStatus([missed])).toBe(1)
    expect(exitStatus([missed, failed])).toBe(1)
    expect(exitStatus([failed, missed])).toBe(1)
  })
})

it('strips both forge tokens from measurement commands and leaves the caller environment intact', () => {
  const script = JSON.stringify(join(import.meta.dir, 'safety-check.ts'))
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      `import { run } from ${script}; console.log(run(process.cwd(), process.execPath, ['-e', 'console.log(Boolean(process.env.GH_TOKEN), Boolean(process.env.GITHUB_TOKEN))']).trim()); console.log(Boolean(process.env.GH_TOKEN), Boolean(process.env.GITHUB_TOKEN))`
    ],
    { encoding: 'utf8', env: { ...process.env, GH_TOKEN: 'test-gh-token', GITHUB_TOKEN: 'test-github-token' } }
  )
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  expect(result.stdout).toBe('false false\ntrue true\n')
})

it('reports failed commit enumeration at the CLI and exits with the unmeasured status', () => {
  const emptyRepo = mkdtempSync(join(tmpdir(), 'selection-no-commits-'))
  try {
    run(emptyRepo, 'git', ['init', '-q'])
    const script = join(import.meta.dir, 'safety-check.ts')
    const result = spawnSync(process.execPath, [script], { cwd: emptyRepo, encoding: 'utf8', timeout: 10_000 })
    expect(result.status).toBe(2)
    expect(result.stdout).toStartWith('UNMEASURED run')
    expect(result.stdout).toContain('git rev-list')
    expect(result.stdout).toContain('stderr tail:')
  } finally {
    rmSync(emptyRepo, { recursive: true, force: true })
  }
})

describe('runner names', () => {
  it('gives every runner of this repository’s whole suite a name of its own', () => {
    const root = join(import.meta.dir, '..', '..')
    const groups = groupsFor(root, readTestInventory(root).head)
    expect(groups.length).toBeGreaterThan(0)
    expect(new Set(groups.map((g) => g.id)).size).toBe(groups.length)
  })

  const problem = (code: 'missing' | 'duplicate' | 'configuration-mismatch', group: string, path = group) => ({
    problems: [{ code, group, path, detail: 'why' }]
  })

  it('refuses a run with a report for a runner nobody scheduled, or two under one name', () => {
    const scheduled = new Set(['shared/s@default'])
    expect(() => untrustedRunners(problem('configuration-mismatch', 'other'), scheduled)).toThrow('other: why')
    expect(() => untrustedRunners(problem('duplicate', 'shared/s@default'), scheduled)).toThrow('did not complete')
    expect([...untrustedRunners(problem('missing', 'shared/s@default', 'a.test.ts'), scheduled).keys()]).toEqual([
      'shared/s@default'
    ])
  })

  it('reads the stopping file from a thrown text, never from a quoted source line or an unbroken file', () => {
    const output = [
      '3 | if (true as boolean) throw "mutate-changes: src/quoted.ts:1 f";',
      'error: mutate-changes: src/a.ts:4 Foo.<anonymous>',
      'mutate-changes: src/elsewhere.ts:2 g'
    ].join('\n')
    expect(stoppingFile(output, ['src/quoted.ts', 'src/a.ts'])).toBe('src/a.ts')
    expect(stoppingFile(output, ['src/b.ts'])).toBeNull()
  })
})

// A small repository with real Bun runners: one commit that adds the sources and their tests, then the change to
// measure. The mutation, install and build steps are the real ones; only the selection and the inventory are given.
const OWNER = '@attalabs/harness'

/** A test of `src/<name>.ts` that calls its function; `whenBroken` is what it does when the call throws. */
const testOf = (name: string, whenBroken = 'throw error') => `
import { expect, it } from 'bun:test'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { ${name} } from '../src/${name}.ts'

it('${name}', () => {
  appendFileSync(process.env.SAFETY_FIXTURE_LOG as string, '${name}\\n')
  try {
    expect(${name}()).toBeGreaterThan(0)
  } catch (error) {
    ${whenBroken}
  }
})
`

const DIE = "process.kill(process.pid, 'SIGKILL')"
/** Leaves no report the first time it meets the broken code, then passes. */
const DIE_ONCE = `const marker = process.env.SAFETY_FIXTURE_LOG + '.once'
    if (!existsSync(marker)) {
      writeFileSync(marker, '')
      ${DIE}
    }`

const source = (name: string, value: number) => `export function ${name}() {\n  return ${value}\n}\n`

type Fixture = {
  /** The test of each source, by source name; every source is changed by the measured commit. */
  tests: Record<string, string>
  selected?: string[]
  /** Sources the build calls, so that broken code of theirs stops it. */
  built?: string[]
  /** The build fails by itself at the measured commit. */
  buildFails?: boolean
}

async function measureFixture(fixture: Fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'safety-fixture-'))
  const log = join(dir, 'runs.log')
  const repo = join(dir, 'repo')
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const git = (...args: string[]) =>
    run(repo, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args])
  const before = process.env.SAFETY_FIXTURE_LOG
  process.env.SAFETY_FIXTURE_LOG = log
  try {
    const names = Object.keys(fixture.tests)
    mkdirSync(repo)
    git('init', '-q')
    write('package.json', '{ "name": "fixture", "private": true, "workspaces": ["apps/*"] }\n')
    write('apps/cli/package.json', '{ "name": "cli", "version": "1.0.0", "scripts": { "build": "bun build.ts" } }\n')
    const built = fixture.built ?? []
    write(
      'apps/cli/build.ts',
      built.map((n) => `import { ${n} } from '../../src/${n}.ts'\n`).join('') + built.map((n) => `${n}()\n`).join('')
    )
    write(
      'scripts/ci/mutate-changes.ts',
      `import { mutateChanges, parseArgs } from ${JSON.stringify(join(import.meta.dir, 'mutate-changes.ts'))}
const options = parseArgs(process.argv.slice(2))
process.stdout.write(JSON.stringify(mutateChanges(options as NonNullable<typeof options>)))
`
    )
    for (const name of names) {
      write(`src/${name}.ts`, source(name, 1))
      write(`tests/${name}.test.ts`, fixture.tests[name] as string)
    }
    run(repo, 'bun', ['install'])
    git('add', '-A')
    git('commit', '-qm', 'base')
    for (const name of names) write(`src/${name}.ts`, source(name, 2))
    if (fixture.buildFails) write('apps/cli/build.ts', "throw new Error('the build is broken')\n")
    git('add', '-A')
    git('commit', '-qm', 'change')

    // Each test is a shard's: two of them stand in two parts of the schedule under the same runner name.
    const suite = {
      owner: OWNER,
      kind: 'workspace',
      runner: 'bun',
      cwd: '.',
      preload: null,
      environment: {}
    }
    const view = {
      suites: [{ ...suite, id: 'fixture' }],
      tests: names.map((name) => ({ ...suite, suite: 'fixture', id: `tests/${name}.test.ts` }))
    } as unknown as InventoryView
    const sources: MeasureSources = {
      select: () => ({
        selected: new Set((fixture.selected ?? []).map((name) => `tests/${name}.test.ts`)),
        tests: view.tests,
        record: { tests: {} } as unknown as ReadRecord,
        recordNote: ''
      }),
      inventory: () => view
    }
    const result = await measureChange(repo, 'HEAD', sources)
    const runs = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
    return { result, runs: (name: string) => runs.filter((r) => r === name).length }
  } finally {
    if (before === undefined) delete process.env.SAFETY_FIXTURE_LOG
    else process.env.SAFETY_FIXTURE_LOG = before
    rmSync(dir, { recursive: true, force: true })
  }
}

const missed = (result: ChangeResult) => result.misses.map((m) => m.test)

describe('measureChange on a small repository', () => {
  it('accepts two parts with the same runner name and names only the tests of the failing one', async () => {
    const { result } = await measureFixture({
      tests: { one: testOf('one'), two: testOf('two', '') }
    })
    expect(result.unmeasured).toBeNull()
    expect(missed(result)).toEqual(['tests/one.test.ts'])
    expect(result.misses[0]?.evidence).toContain('src/one.ts:2 one')
    expect(result.notMisses).toEqual([])
  })

  it('counts a test as a miss when its runner again leaves no report alone and it passes on the head', async () => {
    const { result } = await measureFixture({ tests: { one: testOf('one', DIE) } })
    expect(result.unmeasured).toBeNull()
    expect(missed(result)).toEqual(['tests/one.test.ts'])
    expect(exitStatus([result])).toBe(1)
  })

  it('does not count a test whose runner left no report once and that passes alone', async () => {
    const { result, runs } = await measureFixture({ tests: { one: testOf('one', DIE_ONCE) } })
    expect(result.unmeasured).toBeNull()
    expect(result.misses).toEqual([])
    expect(result.notMisses).toEqual([{ test: 'tests/one.test.ts', verdict: 'not-reproduced' }])
    expect(runs('one')).toBe(2)
  })

  it('starts no further run for a runner whose tests were all selected', async () => {
    const { result, runs } = await measureFixture({ tests: { one: testOf('one', DIE) }, selected: ['one'] })
    expect(result.unmeasured).toBeNull()
    expect(result.misses).toEqual([])
    expect(runs('one')).toBe(1)
  })

  it('leaves the change unmeasured when a runner on the unbroken tree leaves no report', async () => {
    // The test dies on every tree.
    const dies = testOf('one', DIE).replace('toBeGreaterThan(0)', 'toBeGreaterThan(100)')
    const { result } = await measureFixture({ tests: { one: dies } })
    expect(result.unmeasured?.kind).toBe('failed-step')
    expect(result.unmeasured?.reason).toContain('test runners did not complete measurement')
    expect(exitStatus([result])).toBe(2)
  })

  it('leaves a file unbroken when the build runs its broken code, and measures the rest', async () => {
    const { result } = await measureFixture({ tests: { one: testOf('one'), two: testOf('two') }, built: ['one'] })
    expect(result.unmeasured).toBeNull()
    expect(result.unbroken).toEqual(['src/one.ts'])
    expect(missed(result)).toEqual(['tests/two.test.ts'])
    expect(reportLines(result)[0]).toContain('left unbroken, the build runs their broken code: src/one.ts')
  })

  it('names the unbroken file on the line of a clean change', async () => {
    const { result } = await measureFixture({
      tests: { one: testOf('one'), two: testOf('two') },
      built: ['one'],
      selected: ['two']
    })
    expect(reportLines(result)[0]).toStartWith('ok ')
    expect(reportLines(result)[0]).toContain('src/one.ts')
  })

  it('has nothing to break when every broken file stops the build', async () => {
    const { result, runs } = await measureFixture({ tests: { one: testOf('one') }, built: ['one'] })
    expect(result.unmeasured?.kind).toBe('no-mutation')
    expect(result.unmeasured?.reason).toContain('nothing to break: the build runs the broken code')
    expect(reportLines(result)[0]).toContain('src/one.ts')
    expect(exitStatus([result])).toBe(0)
    expect(runs('one')).toBe(0)
  })

  it('leaves the change unmeasured when the build fails for another reason', async () => {
    const { result } = await measureFixture({ tests: { one: testOf('one') }, buildFails: true })
    expect(result.unmeasured?.kind).toBe('failed-step')
    expect(result.unmeasured?.reason).toContain('the build is broken')
    expect(result.unbroken).toEqual([])
    expect(exitStatus([result])).toBe(2)
  })
})
