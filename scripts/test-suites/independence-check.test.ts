/**
 * The test independence check's comparison, over recorded outcomes, and the nightly workflow that runs it.
 *
 * The comparison is proven on recorded group outcomes, never by running tests: a file that passes alone and fails
 * eight at a time is named with both outcomes and fails the command; a file failing in both passes is listed as
 * failing only; equal outcomes name nothing. The workflow (`.github/workflows/test-independence.yml`) is read from
 * disk and parsed.
 *
 * Both nightly checks report through `scripts/ci/nightly-report.ts`: it is run here as its own program against a
 * scripted `gh` that keeps the Issues in a file, and the report job of both workflows is read from disk.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import type { NativeGroup } from '@attalabs/test-selection'
import { codeBlock, issueMarker, REPORT_AUTHOR, REPORT_LABEL, reportLinesOf } from '../ci/nightly-report.ts'
import {
  ALONE,
  compareOutcomes,
  exitStatusOf,
  type FileOutcome,
  fileOutcomes,
  INDEPENDENCE_PLACEMENTS,
  reportLines,
  TOGETHER
} from './independence-check.ts'
import { readTestInventory } from './inventory-check.ts'
import { buildTestSchedule, ciScheduleInput, type GroupOutcome, readShardLists } from './schedule.ts'

const REPO_ROOT = join(import.meta.dir, '..', '..')

const outcomes = (entries: Record<string, FileOutcome>) => new Map(Object.entries(entries))

describe('the comparison of the two passes', () => {
  test('a file that passes alone and fails eight at a time is named with both outcomes and fails the command', () => {
    const report = compareOutcomes(
      outcomes({ 'a.test.ts': 'passed', 'b.test.ts': 'passed' }),
      outcomes({ 'a.test.ts': 'failed', 'b.test.ts': 'passed' })
    )
    expect(report.dependent).toEqual([{ file: 'a.test.ts', alone: 'passed', together: 'failed' }])
    expect(report.failing).toEqual([])
    expect(report.passedBoth).toBe(1)
    expect(exitStatusOf(report)).toBe(1)
    const lines = reportLines('shard-1', report).join('\n')
    expect(lines).toContain(`\`a.test.ts\` — ${ALONE} at a time: passed; ${TOGETHER} at a time: failed`)
    expect(lines).not.toContain('`b.test.ts`')
  })

  test('a file that fails alone and passes together, or is not proven in one pass, is named too', () => {
    const report = compareOutcomes(
      outcomes({ 'a.test.ts': 'failed', 'b.test.ts': 'passed' }),
      outcomes({ 'a.test.ts': 'passed', 'b.test.ts': 'not proven' })
    )
    expect(report.dependent).toEqual([
      { file: 'a.test.ts', alone: 'failed', together: 'passed' },
      { file: 'b.test.ts', alone: 'passed', together: 'not proven' }
    ])
    expect(exitStatusOf(report)).toBe(1)
  })

  test('a file failing in both passes is reported as failing only and does not fail the command', () => {
    const report = compareOutcomes(
      outcomes({ 'a.test.ts': 'failed', 'b.test.ts': 'passed', 'c.test.ts': 'not proven' }),
      outcomes({ 'a.test.ts': 'failed', 'b.test.ts': 'passed', 'c.test.ts': 'failed' })
    )
    expect(report.dependent).toEqual([])
    expect(report.failing).toEqual([
      { file: 'a.test.ts', alone: 'failed', together: 'failed' },
      { file: 'c.test.ts', alone: 'not proven', together: 'failed' }
    ])
    expect(exitStatusOf(report)).toBe(0)
    const lines = reportLines('build', report).join('\n')
    expect(lines).toContain('No file changed result between the two passes.')
    expect(lines).toContain('Failing in both passes (2)')
  })

  test('equal passing outcomes name nothing', () => {
    const report = compareOutcomes(
      outcomes({ 'a.test.ts': 'passed', 'b.test.ts': 'passed' }),
      outcomes({ 'b.test.ts': 'passed', 'a.test.ts': 'passed' })
    )
    expect(report).toEqual({ dependent: [], failing: [], passedBoth: 2 })
    expect(exitStatusOf(report)).toBe(0)
  })
})

describe("a pass's file outcomes, read from what each group's runner proved", () => {
  const group = (id: string, test: string, configuration = 'default') =>
    ({ id, tests: [test], configuration }) as unknown as NativeGroup
  const ended = (id: string, fields: Partial<GroupOutcome>): GroupOutcome => ({
    group: id,
    executed: [],
    failed: [],
    unreported: [],
    trusted: true,
    confirmed: [],
    obligations: [],
    ...fields
  })

  test('confirmed is passed, named failing is failed, and anything else is not proven', () => {
    const groups = [
      group('g1', 'a.test.ts'),
      group('g2', 'b.test.ts'),
      group('g3', 'c.test.ts'),
      group('g4', 'd.test.ts'),
      group('g5', 'e.test.ts', 'ci')
    ]
    const read = fileOutcomes(groups, {
      outcomes: [
        ended('g1', { executed: ['a.test.ts'], confirmed: ['a.test.ts'] }),
        ended('g2', { executed: ['b.test.ts'], failed: ['b.test.ts'], obligations: ['b.test.ts'] }),
        ended('g3', { trusted: false, obligations: ['c.test.ts'] }),
        ended('g5', { executed: ['e.test.ts'], confirmed: ['e.test.ts'] })
      ]
    })
    expect(Object.fromEntries(read)).toEqual({
      'a.test.ts': 'passed',
      'b.test.ts': 'failed',
      'c.test.ts': 'not proven',
      'd.test.ts': 'not proven',
      'e.test.ts (ci)': 'passed'
    })
  })
})

describe("every placement's full schedule comes from the scheduler's exports", () => {
  test('the placements are the build job, the shared packages and each CLI shard, and each holds files', () => {
    expect([...INDEPENDENCE_PLACEMENTS]).toEqual([
      'build',
      'shared',
      'shard-1',
      'shard-2',
      'shard-3',
      'shard-4',
      'shard-5',
      'shard-6'
    ])
    const view = readTestInventory(REPO_ROOT).head
    const input = ciScheduleInput(view, { scope: 'all', reason: 'independence check' })
    const schedule = buildTestSchedule({ view, shardLists: readShardLists(REPO_ROOT, view), ...input })
    for (const placement of INDEPENDENCE_PLACEMENTS)
      expect(schedule.placements[placement]?.length ?? 0, placement).toBeGreaterThan(0)
  })
})

describe('the nightly workflow', () => {
  type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> }
  const workflow = parse(readFileSync(join(REPO_ROOT, '.github/workflows/test-independence.yml'), 'utf8')) as {
    on: Record<string, unknown>
    jobs: Record<
      string,
      {
        'timeout-minutes'?: number
        strategy?: { 'fail-fast'?: boolean; matrix?: { placement?: string[] } }
        steps: Step[]
      }
    >
  }

  test('runs every night and by hand, and never on a pull request or a push', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch'])
    const schedule = workflow.on.schedule as { cron: string }[]
    expect(schedule).toHaveLength(1)
    // Minute, hour, then every day of every month, every weekday.
    expect(schedule[0]?.cron).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/)
  })

  test('has one job per placement, in parallel, each running the check and writing the job summary', () => {
    expect(Object.keys(workflow.jobs)).toEqual(['independence', 'report'])
    const job = workflow.jobs.independence
    expect(job?.strategy?.matrix?.placement).toEqual([...INDEPENDENCE_PLACEMENTS])
    expect(job?.strategy?.['fail-fast']).toBe(false)
    expect(job?.['timeout-minutes']).toBe(240)
    const check = job?.steps.find((s) => s.run?.includes('scripts/test-suites/independence-check.ts'))
    expect(check?.run).toContain('--placement ${{ matrix.placement }}')
    expect(check?.run).toContain('--summary "$GITHUB_STEP_SUMMARY"')
    expect(check?.env?.GH_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}')
    expect(check?.if).toBeUndefined()
    expect(job?.steps.some((s) => s.run === 'bun install --frozen-lockfile')).toBe(true)
  })
})

// ── The nightly report ─────────────────────────────────────────────────────

/** A `gh` that keeps Issues, comments and labels in `state.json`, and answers the run's jobs and logs from it. */
const SCRIPTED_GH = `
import { readFileSync, writeFileSync } from 'node:fs'
const file = process.env.SCRIPTED_GH_STATE
const state = JSON.parse(readFileSync(file, 'utf8'))
const args = process.argv.slice(2)
const method = args[1] === '-X' ? args[2] : 'GET'
const path = args[1] === '-X' ? args[3] : args[1]
const fields = args.flatMap((a, i) => (a === '-f' || a === '-F' ? [args[i + 1]] : []))
const field = (name) => fields.find((f) => f.startsWith(name + '='))?.slice(name.length + 1)
const done = (value) => {
  writeFileSync(file, JSON.stringify(state))
  process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value))
  process.exit(0)
}
const fail = (text) => {
  process.stderr.write(text)
  process.exit(1)
}
const at = '2027-01-01T02:17:00Z'
const route = path.split('?')[0].replace(/^repos\\/[^/]+\\/[^/]+\\//, '')
if (method !== 'GET') state.writes.push(method + ' ' + route)
let found
if (route === 'actions/runs/' + state.runId + '/jobs') done({ total_count: state.jobs.length, jobs: state.jobs })
if ((found = /^actions\\/jobs\\/(\\d+)\\/logs$/.exec(route))) {
  const allowed = args.includes('--allow-escape-sequences')
  state.logRequests.push(found[1] + (allowed ? ' with the option' : ' without it'))
  writeFileSync(file, JSON.stringify(state))
  // A command line from before the option prints such a log as it is and refuses the option.
  if (allowed && state.cli === 'old') fail('unknown flag: --allow-escape-sequences\\n\\nUsage:  gh api <endpoint> [flags]\\n')
  const log = state.logs[found[1]]
  if (log === undefined) fail('gh: Not Found (HTTP 404)')
  if (!allowed && state.cli !== 'old' && log.includes(String.fromCharCode(27)))
    fail('the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway\\n')
  done(log)
}
if (route.startsWith('labels/')) state.label ? done(state.label) : fail('gh: Not Found (HTTP 404)')
if (route === 'labels') done((state.label = { name: field('name'), color: field('color') }))
if (route === 'issues' && method === 'GET') done(state.issues.filter((i) => i.state === 'open'))
if (route === 'issues') {
  const number = state.issues.length + 1
  const issue = {
    number, title: field('title'), body: field('body'), state: 'open', created_at: at, updated_at: at,
    html_url: 'https://github.com/o/r/issues/' + number, user: { login: state.author },
    labels: fields.filter((f) => f.startsWith('labels[]=')).map((f) => ({ name: f.slice(9) }))
  }
  state.issues.push(issue)
  done(issue)
}
if ((found = /^issues\\/(\\d+)\\/comments$/.exec(route))) {
  const mine = state.comments.filter((c) => c.issue === Number(found[1]))
  if (method === 'GET') done(mine)
  const id = state.comments.length + 1
  const comment = {
    id, issue: Number(found[1]), body: field('body'), created_at: at, user: { login: state.author },
    html_url: 'https://github.com/o/r/issues/' + found[1] + '#issuecomment-' + id
  }
  state.comments.push(comment)
  done(comment)
}
fail('unscripted: ' + args.join(' '))
`

type ScriptedIssue = {
  number: number
  title: string
  body: string
  state: string
  labels: { name: string }[]
  user: { login: string }
}
type ScriptedState = {
  runId: string
  jobs: { id: number; name: string; conclusion: string | null; started_at: string }[]
  logs: Record<string, string>
  issues: ScriptedIssue[]
  comments: { issue: number; body: string }[]
  writes: string[]
  cli: 'new' | 'old'
  logRequests: string[]
}

const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function reporter() {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-nightly-report-'))
  scratch.push(dir)
  const stateFile = join(dir, 'state.json')
  const script = join(dir, 'gh.mjs')
  writeFileSync(script, SCRIPTED_GH)
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(join(dir, 'gh'), 0o755)
  const empty = {
    runId: '',
    jobs: [],
    logs: {},
    issues: [],
    comments: [],
    writes: [],
    cli: 'new',
    logRequests: [],
    author: REPORT_AUTHOR
  }
  writeFileSync(stateFile, JSON.stringify(empty))
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8')) as ScriptedState
  const set = (fields: Partial<ScriptedState>) => writeFileSync(stateFile, JSON.stringify({ ...state(), ...fields }))
  let run = 100
  const night = (
    conclusions: (string | null)[],
    options: { check?: string; log?: string | null; logs?: (string | null)[]; again?: boolean } = {}
  ) => {
    const check = options.check ?? 'test-independence'
    if (!options.again) run += 1
    const jobs = conclusions.map((conclusion, i) => ({
      id: i + 1,
      name: `Check ${i + 1}`,
      conclusion,
      started_at: '2027-01-01T19:17:05Z'
    }))
    const log = options.log === undefined ? 'noise\n' : options.log
    set({
      runId: String(run),
      // The report job itself is listed too, still running.
      jobs: [...jobs, { id: 99, name: 'Report the night', conclusion: null, started_at: '2027-01-01T23:00:00Z' }],
      logs: Object.fromEntries(
        jobs.flatMap((job, i) => {
          const own = options.logs ? (options.logs[i] ?? null) : log
          return own === null ? [] : [[String(job.id), own]]
        })
      ),
      writes: [],
      logRequests: []
    })
    const result = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts/ci/nightly-report.ts'),
        ...['--check', check, '--title', `${check}: red night`, '--report-job', 'Report the night']
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          HOME: dir,
          SCRIPTED_GH_STATE: stateFile,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_RUN_ID: String(run),
          GITHUB_SERVER_URL: 'https://github.com'
        }
      }
    )
    return { status: result.status, stderr: result.stderr, writes: state().writes }
  }
  return { night, state, set }
}

const STAMP = '2027-01-01T19:20:00.0000000Z '
const JOB_LOG = [
  '##[group]Run bun scripts/test-suites/independence-check.ts',
  '### Test independence: shard-1',
  '3 file(s) run 1 at a time and 8 at a time: 2 passed both times, 1 changed result, 0 failed both times.',
  '',
  '**Files whose result depends on what else is running (1):**',
  '- `a.test.ts` — 1 at a time: passed; 8 at a time: failed',
  '##[error]Process completed with exit code 1.',
  'unrelated output'
]
  .map((line) => `${STAMP}${line}`)
  .join('\n')

describe('the nightly report of a red night', () => {
  test('a first bad night opens one Issue with date, job, log lines and run link, and a second adds a comment only', () => {
    const { night, state } = reporter()
    const first = night(['success', 'failure'], { log: JOB_LOG })
    expect(first.stderr).toBe('')
    expect(first.status).toBe(0)
    expect(state().issues).toHaveLength(1)
    const issue = state().issues[0]
    expect(issue?.labels).toEqual([{ name: REPORT_LABEL }])
    expect(issue?.body.startsWith(issueMarker('test-independence'))).toBe(true)
    expect(issue?.body).toContain('2027-01-01')
    expect(issue?.body).toContain('- Check 2 (failure)')
    expect(issue?.body).not.toContain('Check 1')
    expect(issue?.body).not.toContain('Report the night')
    expect(issue?.body).toContain('- `a.test.ts` — 1 at a time: passed; 8 at a time: failed')
    expect(issue?.body).not.toContain('unrelated output')
    expect(issue?.body).toContain('https://github.com/o/r/actions/runs/101')

    expect(night(['failure', 'success'], { log: JOB_LOG }).writes).toEqual(['POST issues/1/comments'])
    expect(state().issues).toHaveLength(1)
    expect(state().comments[0]?.body).toContain('actions/runs/102')
    // The same report job run again adds nothing.
    expect(night(['failure', 'success'], { again: true }).writes).toEqual([])
  })

  test("the two checks never share an Issue, and a person's Issue is never taken over", () => {
    const { night, state, set } = reporter()
    night(['failure'])
    night(['failure'], { check: 'selection-safety' })
    expect(state().issues).toHaveLength(2)
    set({ issues: state().issues.map((issue) => ({ ...issue, user: { login: 'someone' } })) })
    night(['failure'])
    expect(state().issues).toHaveLength(3)
    expect(state().comments).toEqual([])
  })

  test('a log that cannot be read still reports the job and the run link', () => {
    const { night, state } = reporter()
    expect(night(['timed_out'], { log: null }).status).toBe(0)
    expect(state().issues[0]?.body).toContain('- Check 1 (timed_out)')
    expect(state().issues[0]?.body).toContain('Its log could not be read.')
    expect(state().issues[0]?.body).toContain('actions/runs/101')
  })

  test('the safety check lines are kept with their details, and outside text stays inside a bounded code block', () => {
    const log = ['MISS abc — selected 1 of 2 tests', '  a.test.ts: boom', 'other', 'UNMEASURED run — x']
    expect(reportLinesOf(log.map((line) => `${STAMP}${line}`).join('\n'))).toEqual([log[0], log[1], log[3]])
    const block = codeBlock('```\n<!-- marker -->\n@someone', 1000)
    expect(block.startsWith('````text\n')).toBe(true)
    expect(block.endsWith('\n````')).toBe(true)
    expect(block).not.toContain('<!--')
    expect(codeBlock('x'.repeat(50), 10)).toContain('[cut: 40 more characters]')
  })

  const ESC = '\u001b'
  const BEL = '\u0007'
  const COLOURED_LOG = `${STAMP}${ESC}[31mUNMEASURED abc — selected 1 of 2 tests; no record${ESC}[0m\n`

  for (const cli of ['new', 'old'] as const)
    test(`a log with colour codes reaches the Issue with the ${cli} command line`, () => {
      const { night, state, set } = reporter()
      set({ cli })
      expect(night(['failure'], { log: COLOURED_LOG }).status).toBe(0)
      expect(state().issues[0]?.body).toContain('UNMEASURED abc — selected 1 of 2 tests; no record')
      expect(state().issues[0]?.body).not.toContain(ESC)
      expect(state().logRequests).toEqual(cli === 'new' ? ['1 with the option'] : ['1 with the option', '1 without it'])
    })

  test('a log refused for another reason is not asked for again', () => {
    const { night, state } = reporter()
    expect(night(['failure'], { log: null }).status).toBe(0)
    expect(state().logRequests).toEqual(['1 with the option'])
    expect(state().issues[0]?.body).toContain('Its log could not be read.')
  })

  test('the first lines of a red safety night count the missed, the unmeasured and the unknown changes', () => {
    const { night, state } = reporter()
    const logs = [
      `${STAMP}${ESC}[31mMISS abc — selected 1 of 2 tests${ESC}[0m\n${STAMP}  a.test.ts: UNMEASURED boom\n`,
      // Longer than the excerpt, and a quoted `MISS` that does not begin its line.
      `${STAMP}UNMEASURED def — x\n${STAMP}  ${'y'.repeat(7000)}\n${STAMP}  MISS quoted\n`,
      null
    ]
    night(['failure', 'failure', 'failure'], { check: 'selection-safety', logs })
    expect(state().issues[0]?.body.split('\n').slice(0, 4)).toEqual([
      issueMarker('selection-safety'),
      '<!-- nightly-report:selection-safety:red run=101.1 -->',
      '**Red night, 2027-01-01.** The logs of the failed jobs say: changes with a missed test: 1; changes that could not be measured: 1; unknown: 1.',
      ''
    ])
  })

  test('terminal codes, a code fence and a quoted marker in a log are not live in the Issue', () => {
    const { night, state } = reporter()
    const marker = '<!-- nightly-report:test-independence:good run=1 -->'
    const line = [
      `${ESC}]0;window title${BEL}`,
      `${ESC}[1;38:5:1m##[error]${ESC}[0m `,
      `${ESC}]8;;https://example.invalid${ESC}\\link${ESC}]8;;${ESC}\\ `,
      `${ESC}(B${ESC}[?25l\u009b31m\`\`\` @someone <${ESC}[0m!-- x --> ${marker}`
    ].join('')
    night(['failure'], { log: `${STAMP}${line}\n${STAMP}##[error]\`\`\`\n${STAMP}${marker}\n` })
    const body = state().issues[0]?.body ?? ''
    expect(body).toContain('##[error] link ``` @someone <! -- x --> <! -- nightly-report:')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: no control character may be left
    expect(body).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/)
    expect(body).not.toContain('window title')
    expect(body).not.toContain('example.invalid')
    expect(body).toContain('````text\n')
    expect(body.split('<!--')).toHaveLength(3)
  })

  test('a run that lists no job of the check fails and writes nothing', () => {
    const { night } = reporter()
    const result = night([])
    expect(result.status).not.toBe(0)
    expect(result.writes).toEqual([])
  })
})

describe('the nightly report of a good night', () => {
  test('a good night comments once on the open Issue and a second good night adds nothing', () => {
    const { night, state } = reporter()
    night(['failure'])
    expect(night(['success', 'success']).writes).toEqual(['POST issues/1/comments'])
    expect(state().comments[0]?.body).toContain('Every job succeeded')
    expect(night(['success', 'success']).writes).toEqual([])
    // A red night starts a new run of good nights.
    night(['failure'])
    expect(night(['success']).writes).toEqual(['POST issues/1/comments'])
    expect(state().issues[0]?.state).toBe('open')
  })

  test('a cancelled job, and a skipped one, are not good', () => {
    for (const conclusion of ['cancelled', 'skipped']) {
      const { night, state } = reporter()
      night(['failure'])
      night(['success', conclusion])
      expect(state().comments[0]?.body).toContain(`- Check 2 (${conclusion})`)
      expect(state().comments[0]?.body).not.toContain('Every job succeeded')
    }
  })

  test('no open Issue means no write', () => {
    const { night } = reporter()
    const result = night(['success'])
    expect(result.status).toBe(0)
    expect(result.writes).toEqual([])
  })
})

describe('the report job of both nightly workflows', () => {
  type ReportStep = { run?: string; env?: Record<string, string>; 'continue-on-error'?: boolean }
  type ReportedJob = {
    name?: string
    needs?: string[]
    if?: string
    permissions?: Record<string, string>
    'continue-on-error'?: boolean
    steps: ReportStep[]
  }

  for (const [file, check, permissions] of [
    ['selection-safety.yml', 'selection-safety', { contents: 'read', actions: 'read' }],
    ['test-independence.yml', 'test-independence', { contents: 'read', issues: 'read', 'pull-requests': 'read' }]
  ] as const)
    test(`${file}: waits for the check job, runs on the default branch only, and fails visibly`, () => {
      const workflow = parse(readFileSync(join(REPO_ROOT, '.github/workflows', file), 'utf8')) as {
        permissions: Record<string, string>
        jobs: Record<string, ReportedJob>
      }
      const names = Object.keys(workflow.jobs)
      const checkJobs = names.filter((name) => name !== 'report')
      const job = workflow.jobs.report as ReportedJob
      expect(job.needs).toEqual(checkJobs)
      expect(job.if).toBe("${{ always() && github.ref == 'refs/heads/main' }}")
      expect(job.permissions).toEqual({ contents: 'read', actions: 'read', issues: 'write' })
      expect(workflow.permissions).toEqual({ contents: 'read' })
      for (const name of checkJobs) {
        expect(workflow.jobs[name]?.permissions).toEqual(permissions)
        expect(workflow.jobs[name]?.needs).toBeUndefined()
      }
      expect(job['continue-on-error']).toBeUndefined()
      expect(job.steps.every((step) => step['continue-on-error'] === undefined)).toBe(true)
      expect(job.steps.flatMap((step) => Object.entries(step.env ?? {}))).toEqual([
        ['GH_TOKEN', '${{ secrets.GITHUB_TOKEN }}']
      ])
      const report = job.steps.find((step) => step.run?.includes('scripts/ci/nightly-report.ts'))
      expect(report?.run).toContain(`--check ${check} `)
      expect(report?.run).toContain(`--report-job "${job.name}"`)
      expect(report?.run).not.toContain('||')
    })
})
