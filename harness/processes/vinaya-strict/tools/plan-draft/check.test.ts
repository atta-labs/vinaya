import { afterEach, beforeEach, describe, expect, it, beforeAll, afterAll } from 'bun:test'
import { resetResolveRepoCache } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DraftCheckDeps, checkDraft, checkScopeCoverage, cycleFindings } from './check'
import { draftFromIssues, type PlanDraft } from './draft'

const sh = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

it('checks a dense acyclic graph and reports each cyclic component once', () => {
  const tasks = Array.from({ length: 64 }, (_, index) => index)
  expect(cycleFindings(tasks.map((task) => ({ task, dependsOnTasks: tasks.slice(task + 1) })))).toEqual([])
  const findings = cycleFindings([
    { task: 1, dependsOnTasks: [2, 3] },
    { task: 2, dependsOnTasks: [1] },
    { task: 3, dependsOnTasks: [1] },
    { task: 4, dependsOnTasks: [4] }
  ])
  expect(findings.map(({ message }) => message)).toEqual([
    expect.stringContaining('task 4 → task 4'),
    expect.stringContaining('The same cyclic component also contains task 3.')
  ])
})

/** A `gh` on `PATH` that answers only the Principal read, as the render's trust anchor needs. */
function servePrincipalsConfig(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-check-gh-'))
  const config = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh\nif [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${config}'; exit 0; fi\nexit 1\n`
  )
  execFileSync('chmod', ['+x', join(dir, 'gh')])
  const path = process.env.PATH
  process.env.PATH = `${dir}:${path ?? ''}`
  return () => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  }
}

function serveRepositoryLabels(checkout: string, canList: boolean): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-check-labels-'))
  const path = process.env.PATH
  writeFileSync(
    join(dir, 'gh'),
    `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === 'repo' && args[1] === 'view') {
  const owner = process.cwd() === ${JSON.stringify(checkout)} ? 'upstream' : 'fork'
  console.log(JSON.stringify({ nameWithOwner: owner + '/sample', url: 'https://github.example/' + owner + '/sample' }))
} else if (args[0] === 'api' && args[1]?.startsWith('repos/upstream/sample/labels?') &&
           args.at(-2) === '--hostname' && args.at(-1) === 'github.example' &&
           process.cwd() === ${JSON.stringify(checkout)}) {
  if (${canList}) {
    console.log('[{"name":"vinaya/tier:1"}]')
  } else {
    console.error('gh: Not Found (HTTP 404)')
    process.exit(1)
  }
} else {
  const run = Bun.spawnSync(['gh', ...args], { env: { ...process.env, PATH: ${JSON.stringify(path)} } })
  process.stdout.write(run.stdout)
  process.stderr.write(run.stderr)
  process.exit(run.exitCode)
}
`,
    { mode: 0o755 }
  )
  process.env.PATH = `${dir}:${path ?? ''}`
  return () => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  }
}

const PINNED = ['src/a.ts', 'src/b.ts', 'src/c.ts']

function taskBody(
  o: {
    depends?: string
    conflicts?: string
    premise?: string
    pins?: string[]
    dataSources?: string | null
    /** The whole summary block as written; `null` leaves the body without one. */
    summary?: string | null
  } = {}
): string {
  const pins = (o.pins ?? PINNED).map((p) => `\`${p}\``).join(', ')
  return [
    '**Project:** cli',
    '',
    ...(o.summary === null ? [] : [o.summary ?? '## Summary\n\nThe draft is graded before you approve it.', '']),
    '## Objectives',
    '',
    'O1. The fixture is graded as part of its draft.',
    '',
    '## Documentation',
    '',
    'None.',
    '',
    '## Surface',
    '',
    'in: src',
    'out: —',
    '',
    ...(o.premise ? ['## Premises', '', o.premise, ''] : []),
    '## Parts',
    '',
    'Part 1 (O1) — proves the draft is graded.',
    '',
    '## Test plan',
    '',
    '```',
    'bun test src/a.test.ts → passes: the fixture is graded as part of its draft (O1)',
    '```',
    '',
    '## Stop conditions',
    '',
    '- None.',
    '',
    "## Task Issue — Planner's rationale",
    '',
    `**Boundary** — In: ${pins}, the fixture's own committed source. Out: nothing.`,
    '',
    '**Sizing** — n/a, test fixture.',
    '',
    '**Project(s) + blast radius** — `Project: cli`. No shared-primitive fan-out.',
    '',
    `**Dependency rationale** — \`Depends-on: ${o.depends ?? '—'}\`; \`Conflicts-with: ${o.conflicts ?? '—'}\`.`,
    '',
    '**Traps to avoid** — n/a.',
    '',
    '**Suggested agent-class** — fast — test fixture.',
    '',
    '**Stop-and-escalate** — n/a.',
    '',
    '**Docs to keep coherent** — no-doc-surface.',
    ...(o.dataSources === null
      ? []
      : ['', `**Data sources** — ${o.dataSources ?? 'O1: reads `src/a.ts`; writes `src/a.ts`.'}`])
  ].join('\n')
}

type Bodies = Parameters<typeof taskBody>[0][]

const draftOf = (revision: string, tasks: Bodies, scope: PlanDraft['scope'] = []): PlanDraft => ({
  schemaVersion: 1,
  tranche: 'sample-plan',
  revision,
  reviewQuestionVersion: 'q1',
  tasks: tasks.map((t, i) => ({ number: i + 1, issue: null, title: `Task ${i + 1}`, body: taskBody(t), labels: [] })),
  scope
})

/**
 * A stand-in for `gh`, command by command: `issue view` answers for a pull request's number as for an Issue's, and
 * only the question for the Issue itself says a number cannot be resolved. `issues` absent: every number is one.
 */
function codeHost(issues?: Record<number, string>, pullRequests: number[] = []) {
  const asked: string[][] = []
  const run = (args: string[]): string => {
    if (args[0] === 'repo') return JSON.stringify({ nameWithOwner: 'o/r', url: 'https://github.com/o/r' })
    if (args[0] === 'issue' && args[1] === 'view') {
      const n = Number(args[2])
      if (pullRequests.includes(n)) return JSON.stringify({ state: 'MERGED' })
      return JSON.stringify({ state: 'OPEN' })
    }
    asked.push(args)
    const query = args.find((a) => a.startsWith('query=')) ?? ''
    const repository: Record<string, { title: string } | null> = {}
    const missing: number[] = []
    for (const [, field = '', number] of query.matchAll(/(i\d+): issue\(number: (\d+)\)/g)) {
      const n = Number(number)
      const title = issues ? issues[n] : `Issue ${n}`
      repository[field] = title === undefined ? null : { title }
      if (title === undefined) missing.push(n)
    }
    const stdout = JSON.stringify({ data: { repository } })
    if (missing.length === 0) return stdout
    const stderr = missing.map((n) => `gh: Could not resolve to an Issue with the number of ${n}.`).join('\n')
    throw Object.assign(new Error(`Command failed: gh api graphql\n${stderr}`), { stdout, stderr })
  }
  return { run, asked }
}

/** The write gate's groups that need live forge state, replaced by nothing published. */
const OFFLINE: DraftCheckDeps = {
  milestoneSource: null,
  readLabel: () => true,
  gate: { runIssueChecks: async () => [] },
  readPeers: () => ({ ok: true, value: { peers: [], capHit: false } }),
  issueCommand: codeHost().run
}

const checksOf = (xs: readonly { check: string }[]) => xs.map((x) => x.check)

// The gate reads the repository `gh` acts on; the stand-in commands here answer for this one.
const savedGhRepo = process.env.GH_REPO
beforeAll(() => {
  process.env.GH_REPO = 'o/r'
})
afterAll(() => {
  if (savedGhRepo === undefined) delete process.env.GH_REPO
  else process.env.GH_REPO = savedGhRepo
})

describe('the draft check', () => {
  let root = ''
  let revision = ''
  let restore: () => void = () => {}
  let before = ''
  let repo: string | undefined
  let github: string | undefined

  const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ')
  const summaryFindings = (report: Awaited<ReturnType<typeof checkDraft>>) =>
    report.tasks.map((t) => t.findings.filter((e) => e.message.startsWith('issue-validation Summary')))
  const lightBody = (summary: string | null) =>
    [
      '**Project:** cli',
      '',
      ...(summary === null ? [] : [summary, '']),
      '## Objectives',
      '',
      'O1. The fixture is graded as part of its draft.',
      '',
      '## Surface',
      '',
      'in: src',
      'out: node_modules',
      '',
      '**Boundary** — The fixture. Pinned files: `src/a.ts`.'
    ].join('\n')
  const shapes = ['tranche', 'single', 'vibe'] as const
  const shaped = (shape: (typeof shapes)[number], summary: string | null): PlanDraft => {
    const draft = draftOf(revision, [{ summary }])
    if (shape === 'tranche') return draft
    const task = draft.tasks[0] as PlanDraft['tasks'][number]
    const own = { ...task, title: 'Fix(fixture): Grade the draft' }
    return {
      ...draft,
      singleIssue: true,
      tasks: [shape === 'vibe' ? { ...own, body: lightBody(summary), labels: ['vinaya/vibe'] } : own]
    }
  }

  for (const shape of shapes) {
    it(`requires one plain summary of an unpublished ${shape} draft`, async () => {
      const refused: Array<[string | null, string]> = [
        [null, 'shows a reader none'],
        ['## Summary', 'is empty'],
        ['## Summary\n\nOne.\n\n## Summary\n\nTwo.', 'has 2 `## Summary` sections'],
        ['<details>\n## Summary\n\nText.\n</details>', 'shows a reader none'],
        [`## Summary\n\n${words(81)}`, 'has 81 words']
      ]
      for (const [summary, said] of refused) {
        const report = await checkDraft(shaped(shape, summary), OFFLINE)
        const found = summaryFindings(report)[0] ?? []
        expect(found.map((e) => e.message).join('\n')).toContain(said)
        expect(found[0]?.agent_recovery_prompt).toContain('Add one `## Summary` section, or rewrite')
        expect(report.blocking).toBe(true)
      }
      const accepted = await checkDraft(shaped(shape, `## Summary\n\n${words(80)}`), OFFLINE)
      expect(summaryFindings(accepted)).toEqual([[]])
    }, 60000)
  }

  it('asks an imported published task for no summary, and the new task beside it for one', async () => {
    const draft = draftOf(revision, [{ summary: null }, { summary: null, pins: ['src/d.ts'] }])
    draft.tasks = draft.tasks.map((t) => (t.number === 1 ? { ...t, issue: 73 } : t))
    const found = summaryFindings(await checkDraft(draft, OFFLINE))
    expect(found.map((f) => f.length)).toEqual([0, 1])
  }, 60000)

  it('refuses a label the repository lacks and suggests the prefixed name for each affected task', async () => {
    const draft = draftOf(revision, [{ pins: ['src/a.ts'] }, { pins: ['src/d.ts'] }, { pins: ['src/e.ts'] }])
    draft.tasks = draft.tasks.map((task) =>
      task.number === 3 ? { ...task, issue: 73, labels: ['published-only'] } : { ...task, labels: ['tier:1'] }
    )
    const reads: string[] = []
    const deps = {
      ...OFFLINE,
      readLabel: (name: string) => {
        reads.push(name)
        return name === 'vinaya/tier:1'
      }
    }
    const report = await checkDraft(draft, deps)
    const missing = report.tasks
      .flatMap((task) => task.findings)
      .filter((finding) => finding.check === 'plan-draft-label')
    expect(missing.map((finding) => finding.message)).toEqual([
      expect.stringContaining('task 1'),
      expect.stringContaining('task 2')
    ])
    for (const { message } of missing) {
      expect(message).toContain('`tier:1`')
      expect(message).toContain('`vinaya/tier:1`')
    }
    expect(report.blocking).toBe(true)
    expect(reads).toEqual(['tier:1', 'vinaya/tier:1'])
  })

  /** The longest plan name whose `vinaya/tranche:` label fits the code host's 50 characters. */
  const LONGEST_NAME = 'p'.repeat(35)

  const nameFindings = async (draft: PlanDraft) => {
    const report = await checkDraft(draft, OFFLINE)
    const all = [...report.tasks.flatMap((task) => task.findings), ...report.cross]
    return { report, found: all.filter((finding) => finding.check === 'plan-draft-label') }
  }

  it('refuses a plan name one character too long, once for the whole plan', async () => {
    const draft = {
      ...draftOf(revision, [{ pins: ['src/a.ts'] }, { pins: ['src/b.ts'] }]),
      tranche: `${LONGEST_NAME}p`
    }
    const { report, found } = await nameFindings(draft)
    expect(found.map((finding) => finding.message)).toEqual([
      expect.stringContaining('Shorten the slug by 1 character(s).')
    ])
    expect(found[0]?.severity).not.toBe('warning')
    expect(report.blocking).toBe(true)
  })

  it('gives no finding about the longest plan name that fits', async () => {
    const draft = { ...draftOf(revision, [{}]), tranche: LONGEST_NAME }
    const { report, found } = await nameFindings(draft)
    expect(found).toEqual([])
    expect(report.blocking).toBe(false)
  })

  it('gives no finding about a long name on a single-Issue draft, which carries no plan label', async () => {
    const draft: PlanDraft = { ...draftOf(revision, [{}]), tranche: `${LONGEST_NAME}p`, singleIssue: true }
    expect((await nameFindings(draft)).found).toEqual([])
  })

  it('leaves the plan’s own tranche label the repository has yet to create unread', async () => {
    const draft = draftOf(revision, [{}])
    draft.tasks = draft.tasks.map((task) => ({ ...task, labels: ['vinaya/tranche:sample-plan'] }))
    const reads: string[] = []
    const deps = {
      ...OFFLINE,
      readLabel: (name: string) => {
        reads.push(name)
        return false
      }
    }
    const report = await checkDraft(draft, deps)
    expect(report.blocking).toBe(false)
    expect(reads).toEqual([])
  })

  it('throws with the reason when a label the repository holds could not be read', async () => {
    const draft = draftOf(revision, [{}])
    draft.tasks = draft.tasks.map((task) => ({ ...task, labels: ['tier:1'] }))
    const deps = {
      ...OFFLINE,
      readLabel: () => {
        throw new Error('forge read timed out')
      }
    }
    await expect(checkDraft(draft, deps)).rejects.toThrow('forge read timed out')
    expect((await checkDraft(draft, OFFLINE)).blocking).toBe(false)
  })

  for (const canList of [true, false]) {
    it(`checks labels against the publishing repository when label access is ${canList ? 'available' : 'hidden'}`, async () => {
      const cwd = process.cwd()
      const restoreLabels = serveRepositoryLabels(cwd, canList)
      try {
        const draft = draftOf(revision, [{}])
        draft.tasks = draft.tasks.map((task) => ({ ...task, labels: ['tier:1'] }))
        const { readLabel: _injected, ...deps } = OFFLINE
        const checked = checkDraft(draft, { ...deps, cwd })
        if (canList) {
          expect((await checked).tasks[0]?.findings).toContainEqual(
            expect.objectContaining({ check: 'plan-draft-label', message: expect.stringContaining('`vinaya/tier:1`') })
          )
        } else {
          await expect(checked).rejects.toThrow('gh: Not Found (HTTP 404)')
        }
      } finally {
        restoreLabels()
      }
    })
  }

  beforeEach(() => {
    const tmp = mkdtempSync(join(tmpdir(), 'vinaya-check-fixture-'))
    root = tmp
    const remote = join(tmp, 'remote')
    const local = join(tmp, 'local')
    mkdirSync(join(remote, 'src'), { recursive: true })
    sh(tmp, ['init', '-q', '-b', 'main', remote])
    sh(remote, ['config', 'user.email', 'a@example.com'])
    sh(remote, ['config', 'user.name', 'A'])
    for (const f of ['a', 'b', 'c', 'd']) writeFileSync(join(remote, 'src', `${f}.ts`), `export const ${f} = 1\n`)
    writeFileSync(join(remote, 'src', 'a.test.ts'), 'export {}\n')
    writeFileSync(join(remote, 'src', 'e.ts'), 'export const e = 1\n')
    mkdirSync(join(remote, 'lib'), { recursive: true })
    writeFileSync(join(remote, 'lib', 'uses-e.ts'), "import { e } from '../src/e'\n\nexport const used = e\n")
    sh(remote, ['add', '.'])
    sh(remote, ['commit', '-q', '-m', 'seed'])
    sh(tmp, ['clone', '-q', remote, local])
    revision = sh(local, ['rev-parse', 'HEAD'])
    before = process.cwd()
    repo = process.env.VINAYA_REPO
    github = process.env.GITHUB_REPOSITORY
    restore = servePrincipalsConfig()
    process.chdir(local)
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
  })

  afterEach(() => {
    process.chdir(before)
    restore()
    if (repo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = repo
    if (github === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = github
    rmSync(root, { recursive: true, force: true })
  })

  const edgesOf = (report: { cross: { check: string; message: string; agent_recovery_prompt: string }[] }) =>
    report.cross.filter((e) => e.check === 'plan-draft-edges')

  it('refuses a `#<n>` that is a pull request or nothing at all, in both fields', async () => {
    const draft = draftOf(revision, [
      { depends: '#999', conflicts: '#1', pins: ['src/a.ts'] },
      { depends: '#1', conflicts: '#999', pins: ['src/d.ts'] },
      { depends: '#50', pins: ['src/e.ts'] }
    ])
    const host = codeHost({ 50: 'A published Issue' }, [1])
    expect(host.run(['issue', 'view', '1'])).toContain('MERGED')
    const report = await checkDraft(draft, { ...OFFLINE, issueCommand: host.run })

    const findings = edgesOf(report)
    expect(findings.map((e) => e.message)).toEqual([
      'task 1 names #999 in `Depends-on`, and the repository has no Issue #999.',
      'task 1 names #1 in `Conflicts-with`, and the repository has no Issue #1.',
      'task 2 names #1 in `Depends-on`, and the repository has no Issue #1.',
      'task 2 names #999 in `Conflicts-with`, and the repository has no Issue #999.'
    ])
    expect(findings.map((e) => e.agent_recovery_prompt.includes('bare number'))).toEqual([false, true, true, false])
    expect(findings[1]?.agent_recovery_prompt).toContain('Write the bare number `1`')
    expect(report.blocking).toBe(true)
    expect(host.asked).toEqual([
      [
        'api',
        'graphql',
        '--hostname',
        'github.com',
        '-f',
        'query=query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { i0: issue(number: 1) { title } i1: issue(number: 50) { title } i2: issue(number: 999) { title } } }',
        '-f',
        'owner=o',
        '-f',
        'repo=r'
      ]
    ])
  })

  it('asks the code host nothing for a draft with no `#<n>` edge, or only edges to its own published tasks', async () => {
    const host = codeHost({})
    await checkDraft(draftOf(revision, [{ pins: ['src/a.ts'] }, { depends: '1', pins: ['src/d.ts'] }]), {
      ...OFFLINE,
      issueCommand: host.run
    })
    const own = draftOf(revision, [{ pins: ['src/a.ts'] }, { depends: '#73', pins: ['src/d.ts'] }])
    own.tasks = own.tasks.map((task) => (task.number === 1 ? { ...task, issue: 73 } : task))
    const report = await checkDraft(own, { ...OFFLINE, issueCommand: host.run })
    expect(edgesOf(report)).toEqual([])
    expect(host.asked).toEqual([])
  })

  it('warns, without blocking, when `#<n>` is another Issue and the draft holds a task of that number', async () => {
    const draft = draftOf(revision, [{ conflicts: '#2', pins: ['src/a.ts'] }, { pins: ['src/d.ts'] }])
    const report = await checkDraft(draft, { ...OFFLINE, issueCommand: codeHost({ 2: 'An old fix' }).run })
    const [warning, ...rest] = edgesOf(report)
    expect(rest).toEqual([])
    expect(warning).toMatchObject({ severity: 'warning' })
    expect(warning?.message).toContain('in `Conflicts-with`: that is Issue #2, "An old fix"')
    expect(warning?.message).toContain('the bare number `2`')
    expect(report.blocking).toBe(false)
  })

  it('says the read failed, never that a number is no Issue, when the code host cannot be reached', async () => {
    const draft = draftOf(revision, [{ depends: '#999', pins: ['src/a.ts'] }])
    const report = await checkDraft(draft, {
      ...OFFLINE,
      issueCommand: () => {
        throw new Error('error connecting to api.github.com')
      }
    })
    expect(edgesOf(report).map((e) => e.message)).toEqual([
      expect.stringMatching(/the read of #999 from the code host failed.*error connecting to api\.github\.com/)
    ])
    expect(edgesOf(report)[0]?.message).not.toContain('no Issue')
    expect(report.blocking).toBe(true)
  })

  it('reports a missing conflict, a dangling edge, a cycle and an unproduced deferred fact in one draft of three tasks', async () => {
    const draft = draftOf(revision, [
      { depends: '3' }, // 1 → 3 → 1 is a cycle; shares three files with task 2 and declares nothing
      { depends: '9', premise: 'after task 3: `src/a.ts` contains `export const later = 1`', pins: PINNED },
      { depends: '1', pins: ['src/d.ts'] }
    ])
    const report = await checkDraft(draft, OFFLINE)

    expect(report.blocking).toBe(true)
    const cross = report.cross
    expect(
      cross.some(
        (e) => e.check === 'plan-draft-collision' && e.message.includes('task 1') && e.message.includes('task 2')
      )
    ).toBe(true)
    expect(
      cross.some((e) => e.check === 'plan-draft-edges' && e.message.includes('task 2') && e.message.includes('task 9'))
    ).toBe(true)
    expect(
      cross.some((e) => e.check === 'plan-draft-cycle' && e.message.includes('task 1') && e.message.includes('task 3'))
    ).toBe(true)
    expect(
      cross.some(
        (e) =>
          e.check === 'plan-draft-deferred-fact' &&
          e.message.includes('task 2') &&
          e.message.includes('task 3') &&
          e.message.includes('Depends-on: 3')
      )
    ).toBe(true)
    expect(cross.every((e) => e.agent_recovery_prompt.length > 0)).toBe(true)
    // The write gate ran for every task.
    expect(report.tasks.map((t) => t.task)).toEqual([1, 2, 3])
  })

  it('reports a new task with no Data sources field, and one with no entry for an objective, naming it', async () => {
    const draft = draftOf(revision, [
      { dataSources: null, pins: ['src/a.ts'] },
      { dataSources: 'O2: reads `src/b.ts`; writes `src/b.ts`.', pins: ['src/b.ts'] },
      { pins: ['src/c.ts'] }
    ])
    const report = await checkDraft(draft, OFFLINE)
    const dataSources = (n: number) =>
      (report.tasks.find((t) => t.task === n)?.findings ?? []).filter((e) => e.check === 'plan-draft-data-sources')
    expect(dataSources(1).map((e) => e.message)).toEqual([expect.stringContaining('task 1 has no Data sources field')])
    expect(dataSources(2).map((e) => e.message)).toEqual([expect.stringContaining('no entry for objective O1')])
    expect(dataSources(3)).toEqual([])
    expect(report.blocking).toBe(true)
  })

  it('does not ask a task that already has an Issue number for a Data sources field', async () => {
    const draft = draftOf(revision, [{ dataSources: null }])
    const [task] = draft.tasks
    if (task === undefined) throw new Error('the draft holds a task')
    draft.tasks = [{ ...task, issue: 4242 }]
    const report = await checkDraft(draft, OFFLINE)
    expect(report.tasks.flatMap((t) => t.findings).some((e) => e.check === 'plan-draft-data-sources')).toBe(false)
  })

  it('asks no Data sources field of a light vibe record, and still asks a planned task or a task with both labels', async () => {
    const dataSources = (r: Awaited<ReturnType<typeof checkDraft>>, n: number) =>
      (r.tasks.find((t) => t.task === n)?.findings ?? []).filter((e) => e.check === 'plan-draft-data-sources')
    const vibe = (labels: string[], singleIssue: boolean): PlanDraft => {
      const draft = draftOf(revision, [{ dataSources: null, pins: ['src/a.ts'] }])
      return {
        ...draft,
        ...(singleIssue ? { singleIssue: true } : {}),
        tasks: draft.tasks.map((t) => ({ ...t, labels }))
      }
    }
    // A single standalone Issue with the vibe label and no tranche label is the light record.
    expect(dataSources(await checkDraft(vibe(['vinaya/vibe'], true), OFFLINE), 1)).toEqual([])
    // A planned task of a tranche, with no vibe label, is still refused.
    expect(dataSources(await checkDraft(vibe([], false), OFFLINE), 1)).toHaveLength(1)
    // A task carrying the vibe label that the draft publishes with a tranche label is still refused.
    expect(dataSources(await checkDraft(vibe(['vinaya/vibe'], false), OFFLINE), 1)).toHaveLength(1)
  })

  it('names a deferral to a task the draft does not hold', async () => {
    const draft = draftOf(revision, [
      { premise: 'after task 7: `src/a.ts` contains `export const later = 1`', pins: ['src/d.ts'] }
    ])
    const report = await checkDraft(draft, OFFLINE)
    expect(report.cross.some((e) => e.check === 'plan-draft-deferred-fact' && e.message.includes('task 7'))).toBe(true)
  })

  it('decides a collision by shared pinned files alone: two tasks under one Surface folder sharing two files pass with a parallel warning, sharing three without an edge are refused', async () => {
    const collisions = (r: Awaited<ReturnType<typeof checkDraft>>) =>
      r.cross.filter((e) => e.check === 'plan-draft-collision')
    const everyMessage = (r: Awaited<ReturnType<typeof checkDraft>>) => [
      ...r.cross.map((e) => e.message),
      ...r.tasks.flatMap((t) => t.findings.map((e) => e.message))
    ]

    // Both fixture tasks declare `in: src`, the same Surface folder.
    const two = await checkDraft(
      draftOf(revision, [{ pins: ['src/a.ts', 'src/b.ts'] }, { pins: ['src/a.ts', 'src/b.ts', 'src/d.ts'] }]),
      OFFLINE
    )
    expect(collisions(two).filter((e) => e.severity !== 'warning')).toEqual([])
    expect(collisions(two).filter((e) => e.severity === 'warning')).toHaveLength(1)
    expect(collisions(two)[0]?.message).toContain('run in parallel')
    expect(everyMessage(two).filter((m) => m.includes('Surface overlap'))).toEqual([])
    expect(two.blocking).toBe(false)

    const three = await checkDraft(draftOf(revision, [{ pins: PINNED }, { pins: PINNED }]), OFFLINE)
    const refused = collisions(three).filter((e) => e.severity !== 'warning')
    expect(refused).toHaveLength(1)
    expect(refused[0]?.message).toContain('task 1')
    expect(refused[0]?.message).toContain('task 2')
    expect(three.blocking).toBe(true)

    const declared = await checkDraft(draftOf(revision, [{ pins: PINNED, conflicts: '2' }, { pins: PINNED }]), OFFLINE)
    expect(collisions(declared)).toEqual([])
  }, 60000)

  it('reports an importer merged after publication as a warning for a published task, and refuses it for an unpublished one', async () => {
    const importerFindings = (r: Awaited<ReturnType<typeof checkDraft>>) =>
      r.tasks.flatMap((t) => t.findings).filter((e) => e.message.includes('Surface/importers'))
    const draft = draftOf(revision, [{ pins: ['src/e.ts'] }])

    const unpublished = await checkDraft(draft, OFFLINE)
    expect(importerFindings(unpublished).map((e) => e.severity)).toEqual(['error'])
    expect(unpublished.blocking).toBe(true)

    const published = await checkDraft({ ...draft, tasks: draft.tasks.map((t) => ({ ...t, issue: 7 })) }, OFFLINE)
    const found = importerFindings(published)
    expect(found.map((e) => e.severity)).toEqual(['warning'])
    expect(found[0]?.message).toContain('lib/uses-e.ts')
    expect(published.tasks.flatMap((t) => t.findings).filter((e) => e.severity !== 'warning')).toEqual([])
  }, 60000)

  describe('a closed task of the tranche', () => {
    const withClosed = (tasks: Bodies): PlanDraft => ({
      ...draftOf(revision, tasks),
      closedTasks: [{ number: 7, issue: 70 }]
    })
    const edgeFindings = (r: Awaited<ReturnType<typeof checkDraft>>) =>
      r.cross.filter((e) => e.check === 'plan-draft-edges')

    it('resolves a bare and an own-slug edge to it without calling it a task the draft does not hold', async () => {
      for (const name of ['7', 'sample-plan 7']) {
        const report = await checkDraft(withClosed([{ depends: name, conflicts: name, pins: ['src/d.ts'] }]), OFFLINE)
        expect(edgeFindings(report)).toEqual([])
      }
    })

    it('still refuses a number with no Issue', async () => {
      const report = await checkDraft(withClosed([{ depends: '8', pins: ['src/d.ts'] }]), OFFLINE)
      expect(edgeFindings(report).some((e) => e.message.includes('task 8'))).toBe(true)
    })

    it('passes a deferred premise that is true at the revision', async () => {
      const draft = withClosed([
        { depends: '7', premise: 'after task 7: `src/d.ts` contains `export const d = 1`', pins: ['src/d.ts'] }
      ])
      const report = await checkDraft(draft, OFFLINE)
      expect(report.cross.filter((e) => e.check === 'plan-draft-deferred-fact')).toEqual([])
    })

    it('refuses, naming the premise, one that is false at the revision — closing the task proves nothing', async () => {
      const draft = withClosed([
        { depends: '7', premise: 'after task 7: `src/d.ts` contains `export const never = 1`', pins: ['src/d.ts'] }
      ])
      const report = await checkDraft(draft, OFFLINE)
      const found = report.cross.filter((e) => e.check === 'plan-draft-deferred-fact')
      expect(found).toHaveLength(1)
      expect(found[0]?.message).toContain('export const never = 1')
      expect(report.blocking).toBe(true)
    })

    it('checks a draft without closed tasks as before', async () => {
      const report = await checkDraft(draftOf(revision, [{ depends: '7', pins: ['src/d.ts'] }]), OFFLINE)
      expect(edgeFindings(report).some((e) => e.message.includes('task 7'))).toBe(true)
    })
  })

  it('reports a task naming its own number in either edge field, and not one naming only others', async () => {
    const own = await checkDraft(draftOf(revision, [{ depends: '1' }, { conflicts: '2, 1' }]), OFFLINE)
    const found = own.cross.filter((e) => e.check === 'plan-draft-edges')
    expect(own.blocking).toBe(true)
    expect(found.some((e) => e.message.includes('task 1') && e.message.includes('Depends-on'))).toBe(true)
    expect(found.some((e) => e.message.includes('task 2') && e.message.includes('Conflicts-with'))).toBe(true)
    expect(found).toHaveLength(2)
    const others = await checkDraft(draftOf(revision, [{ depends: '2' }, { conflicts: '1' }]), OFFLINE)
    expect(others.cross.filter((e) => e.check === 'plan-draft-edges')).toEqual([])
  })

  it('accepts a declared conflict, a resolvable edge and a produced deferred fact', async () => {
    const draft = draftOf(revision, [
      { conflicts: '2' },
      { premise: 'after task 3: `src/d.ts` contains `export const later = 1`', depends: '3' },
      { pins: ['src/d.ts'] }
    ])
    const report = await checkDraft(draft, OFFLINE)
    expect(report.cross.filter((e) => e.severity !== 'warning')).toEqual([])
    expect(report.coverage).toEqual([])
  })

  it('checks a draft whose edges are written `<own-slug> <n>` exactly as its bare-number twin', async () => {
    const tasks = (name: (n: string) => string): Bodies => [
      { conflicts: name('2') },
      { premise: 'after task 3: `src/d.ts` contains `export const later = 1`', depends: name('3') },
      { pins: ['src/d.ts'] }
    ]
    const bare = await checkDraft(
      draftOf(
        revision,
        tasks((n) => n)
      ),
      OFFLINE
    )
    const qualified = await checkDraft(
      draftOf(
        revision,
        tasks((n) => `sample-plan ${n}`)
      ),
      OFFLINE
    )
    expect(qualified.cross).toEqual(bare.cross)
    expect(qualified.tasks).toEqual(bare.tasks)
    expect(qualified.cross.filter((e) => e.severity !== 'warning')).toEqual([])
    const unknown = await checkDraft(draftOf(revision, [{ depends: 'sample-plan 9' }]), OFFLINE)
    expect(unknown.cross.some((e) => e.message.includes('task 9'))).toBe(true)
  }, 60000)

  it('refuses every bare task-number edge when the draft’s Milestone holds another tranche, and accepts `<own-slug> <n>`', async () => {
    const milestoneDeps = (tranches: string[]): DraftCheckDeps => ({
      ...OFFLINE,
      milestoneSource: { kind: 'create', ghArgs: ['--milestone', 'Shared goal'] },
      gate: { runIssueChecks: async () => [], readMilestoneTranches: async () => ({ ok: true, tranches }) }
    })
    const bare = draftOf(revision, [{ pins: ['src/d.ts'] }, { depends: '1', conflicts: '3' }, { pins: ['src/c.ts'] }])
    const refused = await checkDraft(bare, milestoneDeps(['other-plan']))
    const messages = refused.tasks.flatMap((t) => t.findings.map((e) => e.message))
    const ambiguous = messages.filter((m) => m.includes('is a bare id') || m.includes('are bare ids'))
    expect(ambiguous).toHaveLength(1)
    expect(ambiguous[0]).toContain('`1`, `3`')
    expect(refused.blocking).toBe(true)

    const qualified = draftOf(revision, [
      { pins: ['src/d.ts'] },
      { depends: 'sample-plan 1', conflicts: 'sample-plan 3' },
      { pins: ['src/c.ts'] }
    ])
    const clean = await checkDraft(qualified, milestoneDeps(['other-plan']))
    expect(clean.tasks.flatMap((t) => t.findings.map((e) => e.message)).filter((m) => m.includes('bare id'))).toEqual(
      []
    )

    const single = await checkDraft(bare, milestoneDeps([]))
    expect(single.tasks.flatMap((t) => t.findings.map((e) => e.message)).filter((m) => m.includes('bare id'))).toEqual(
      []
    )
  }, 60000)

  it('runs the write gate on each task with the draft as its siblings: no edge to a draft task is unresolvable', async () => {
    const draft = draftOf(revision, [{ pins: ['src/d.ts'] }, { depends: '1', pins: ['src/c.ts'] }])
    const report = await checkDraft(draft, OFFLINE)
    const second = report.tasks.find((t) => t.task === 2)
    expect(second?.findings.filter((e) => e.severity !== 'warning').map((e) => e.message)).toEqual([])
  })

  it('compares with open published tasks and pull requests, and keeps a published Issue apart from a task of the same number', async () => {
    const published = {
      ok: true as const,
      value: {
        capHit: false,
        peers: [{ ref: '2', label: 'task Issue #2', files: PINNED, conflictsWith: [] as string[] }]
      }
    }
    // Task 1 names task 2 of the draft in `Conflicts-with: 2`; that must not exempt the published Issue #2.
    const asTask = draftOf(revision, [{ conflicts: '2', pins: PINNED }, { pins: ['src/d.ts'] }])
    const refused = await checkDraft(asTask, { ...OFFLINE, readPeers: () => published })
    const collision = (r: typeof refused) =>
      r.tasks.flatMap((t) => t.findings).filter((e) => e.severity !== 'warning' && e.message.includes('file collision'))
    expect(collision(refused).some((e) => e.message.includes('task Issue #2'))).toBe(true)

    // `Conflicts-with: #2` does name the published Issue.
    const asIssue = draftOf(revision, [{ conflicts: '#2', pins: PINNED }, { pins: ['src/d.ts'] }])
    const exempt = await checkDraft(asIssue, { ...OFFLINE, readPeers: () => published })
    expect(collision(exempt)).toEqual([])
  })

  it('grades a draft built from one standalone Issue, whose title has no tranche prefix, as it grades the same text submitted', async () => {
    const issue = { number: 7, title: 'Fix(planner): A backlog fix', body: taskBody(), labels: ['bug'] }
    const built = draftFromIssues({ tranche: 'issue-7', revision, reviewQuestionVersion: 'q1', issues: [issue] })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const submitted = {
      ...built.draft,
      tasks: built.draft.tasks.map((t) => ({ ...t, issue: null, title: 'Task 1' }))
    }
    const blocking = (r: Awaited<ReturnType<typeof checkDraft>>) =>
      [...r.tasks.flatMap((t) => t.findings), ...r.cross, ...r.coverage]
        .filter((e) => e.severity !== 'warning')
        .map((e) => e.check)
    const builtBlocking = blocking(await checkDraft(built.draft, OFFLINE))
    expect(builtBlocking).toEqual([])
    expect(builtBlocking).toEqual(blocking(await checkDraft(submitted, OFFLINE)))
  })

  it('does not compare a published task with the draft task it was published as', async () => {
    const draft = draftOf(revision, [{ pins: PINNED }])
    ;(draft.tasks[0] as { issue: number | null }).issue = 41
    const report = await checkDraft(draft, {
      ...OFFLINE,
      readPeers: () => ({
        ok: true,
        value: { capHit: false, peers: [{ ref: '41', label: 'task Issue #41', files: PINNED, conflictsWith: [] }] }
      })
    })
    expect(report.tasks[0]?.findings.some((e) => e.message.includes('#41'))).toBe(false)
  })

  it('is a finding when the checkout does not hold the draft head, and none when it does', async () => {
    const missing = await checkDraft({ ...draftOf(revision, [{}]), head: 'c'.repeat(40) }, OFFLINE)
    expect(checksOf(missing.cross)).toContain('plan-draft-revision')
    expect(missing.blocking).toBe(true)
    const held = await checkDraft({ ...draftOf(revision, [{}]), head: revision }, OFFLINE)
    expect(checksOf(held.cross)).not.toContain('plan-draft-revision')
  })

  it('is a finding, not a fall back to the working tree, when the revision is unknown', async () => {
    const report = await checkDraft(draftOf('c'.repeat(40), [{}]), OFFLINE)
    expect(report.blocking).toBe(true)
    expect(report.tasks).toEqual([])
    expect(checksOf(report.cross)).toEqual(['plan-draft-revision'])
  })

  describe('the conflict list', () => {
    type Peers = Extract<ReturnType<NonNullable<DraftCheckDeps['readPeers']>>, { ok: true }>['value']
    type Peer = Peers['peers'][number]

    const peer = (n: number, over: Partial<Peer> = {}): Peer => ({
      ref: String(n),
      label: `task Issue #${n}`,
      files: PINNED,
      conflictsWith: [],
      ...over
    })
    const whole = (peers: Peer[], open: number[], over: Partial<Peers> = {}): Peers => ({
      peers,
      capHit: false,
      issueCapHit: false,
      open,
      ...over
    })
    const reading = (value: Peers): DraftCheckDeps => ({ ...OFFLINE, readPeers: () => ({ ok: true, value }) })
    const proposals = (r: Awaited<ReturnType<typeof checkDraft>>) =>
      r.cross.filter((e) => e.check === 'plan-draft-conflict-list')
    const propose = async (conflicts: string, value: Peers) =>
      proposals(await checkDraft(draftOf(revision, [{ conflicts }]), reading(value)))
    const line = (list: string) => `**Dependency rationale** — \`Depends-on: —\`; \`Conflicts-with: ${list}\`.`

    it('proposes the conflict list: adds an open peer at the threshold, drops a closed Issue, keeps the rest', async () => {
      const draft = draftOf(revision, [{ conflicts: '#70, #71' }])
      const stored = JSON.stringify(draft)
      const value = whole([peer(41), peer(71, { files: ['src/d.ts'] })], [41, 71])
      const report = await checkDraft(draft, reading(value))
      const [found] = proposals(report)
      expect(proposals(report)).toHaveLength(1)
      expect(found?.severity).toBe('warning')
      expect(found?.message).toContain(line('#71, #41'))
      expect(found?.message).toContain('drops #70')
      expect(JSON.stringify(draft)).toBe(stored)
    }, 60000)

    it('proposes the conflict list as a warning that does not block a draft with no other finding', async () => {
      const report = await checkDraft(draftOf(revision, [{ conflicts: '#70' }]), reading(whole([], [])))
      expect(proposals(report)[0]?.message).toContain(line('—'))
      expect(report.blocking).toBe(false)
    })

    it('proposes the conflict list with a pull request added by the number of the Issue it closes, once', async () => {
      const pull = peer(41, { label: 'pull request #90 (task Issue #41)' })
      for (const peers of [[pull], [peer(41), pull]]) {
        const [found] = await propose('—', whole(peers, [41, 90]))
        expect(found?.message).toContain(line('#41'))
        expect(found?.message).not.toContain('#41, #41')
      }
      expect(await propose('—', whole([peer(90, { ref: 'pull/90' })], [90]))).toEqual([])
    }, 60000)

    it('proposes the conflict list only when it is out of date: a right one and a declaring peer give nothing', async () => {
      expect(await propose('#41', whole([peer(41)], [41]))).toEqual([])
      const declaring = peer(41, { conflictsWith: ['1'], tranche: 'sample-plan', taskId: '9' })
      expect(await propose('—', whole([declaring], [41]))).toEqual([])
      const draft = draftOf(revision, [{}])
      ;(draft.tasks[0] as { issue: number | null }).issue = 7
      const report = await checkDraft(draft, reading(whole([peer(41, { conflictsWith: ['#7'] })], [7, 41])))
      expect(proposals(report)).toEqual([])
    }, 60000)

    it('proposes the conflict list with nothing added when the threshold is 0', async () => {
      const remote = join(root, 'remote')
      writeFileSync(join(remote, 'vinaya.config.json'), JSON.stringify({ planning: { collisionThreshold: 0 } }))
      sh(remote, ['add', '.'])
      sh(remote, ['commit', '-q', '-m', 'threshold'])
      sh(process.cwd(), ['pull', '-q'])
      revision = sh(process.cwd(), ['rev-parse', 'HEAD'])
      expect(await propose('—', whole([peer(41)], [41]))).toEqual([])
    })

    it('keeps an edge it cannot judge: a capped listing and an unsaid open set drop nothing', async () => {
      expect(await propose('#70', whole([], [], { issueCapHit: true }))).toEqual([])
      expect(await propose('#70', whole([], [], { capHit: true }))).toEqual([])
      expect(await propose('#70', { peers: [], capHit: false })).toEqual([])
    }, 60000)

    it('keeps an edge it cannot judge: a failed read proposes nothing', async () => {
      const report = await checkDraft(draftOf(revision, [{ conflicts: '#70' }]), {
        ...OFFLINE,
        readPeers: () => ({
          ok: false,
          error: { check: 'forge-fetch', severity: 'error', message: 'down', agent_recovery_prompt: 'retry' } as never
        })
      })
      expect(proposals(report)).toEqual([])
    })

    it('keeps an edge it cannot judge: a task number and an edge to another tranche stay as written', async () => {
      const [found] = await propose('9, #70, other-plan #5', whole([peer(41)], [41]))
      expect(found?.message).toContain(line('9, #41, other-plan #5'))
    })

    it('conflict list proposal reads nothing more: the injected peer read is called once for each task', async () => {
      let calls = 0
      const report = await checkDraft(draftOf(revision, [{ conflicts: '2, #70' }, { pins: ['src/d.ts'] }]), {
        ...OFFLINE,
        readPeers: () => {
          calls += 1
          return { ok: true, value: whole([peer(41)], [41]) }
        }
      })
      expect(proposals(report)).toHaveLength(1)
      expect(calls).toBe(2)
    })

    it('conflict list proposal reads nothing more: a closed declared Issue makes the same gh calls as an open one', async () => {
      const bin = join(root, 'bin')
      mkdirSync(bin)
      const log = join(root, 'gh-calls')
      // The open Issues as the tracker lists them.
      const open = JSON.stringify([
        {
          number: 70,
          body: 'x',
          labels: [],
          title: 'x',
          state: 'open',
          html_url: 'https://github.com/o/r/issues/70',
          created_at: '2026-10-18T09:00:00Z',
          updated_at: '2026-10-18T09:00:00Z'
        }
      ])
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/sh\necho "$1 $2" >> '${log}'\ncase "$2" in repos/o/r/issues\\?*) echo '${open}'; exit 0 ;; esac\nif [ "$1 $2" = "pr list" ]; then echo '[]'; exit 0; fi\nexit 1\n`
      )
      execFileSync('chmod', ['+x', join(bin, 'gh')])
      const path = process.env.PATH
      process.env.PATH = `${bin}:${path ?? ''}`
      const repo = process.env.VINAYA_REPO
      process.env.VINAYA_REPO = 'o/r'
      resetResolveRepoCache()
      try {
        const calls = async (conflicts: string) => {
          writeFileSync(log, '')
          const report = await checkDraft(draftOf(revision, [{ conflicts }, { pins: ['src/d.ts'] }]), {
            milestoneSource: null,
            gate: {
              runIssueChecks: async () => [],
              computeRenderedBriefErrors: async () => ({ errors: [], skipped: null })
            }
          })
          return { proposed: proposals(report).length, listed: readFileSync(log, 'utf8') }
        }
        const stillOpen = await calls('#70')
        const closed = await calls('#71')
        expect(stillOpen.proposed).toBe(0)
        expect(closed.proposed).toBe(1)
        expect(closed.listed).toBe(stillOpen.listed)
        const openListings = closed.listed.split('\n').filter((c) => c.startsWith('api repos/o/r/issues?state=open'))
        expect(openListings).toHaveLength(2)
        expect(closed.listed.split('\n').filter((c) => c === 'pr list')).toHaveLength(2)
      } finally {
        process.env.PATH = path
        if (repo === undefined) delete process.env.VINAYA_REPO
        else process.env.VINAYA_REPO = repo
        resetResolveRepoCache()
      }
    }, 60000)
  })
})

describe('scope coverage', () => {
  it('names an item assigned to no task and an item assigned twice, and passes the rest', () => {
    const findings = checkScopeCoverage(
      [1, 2],
      [
        { item: 'Check the draft', disposition: { kind: 'delivered', task: 1 } },
        { item: 'Preview the draft', disposition: { kind: 'delivered', task: 1 } },
        { item: 'Preview the draft', disposition: { kind: 'delivered', task: 2 } },
        { item: 'Review the draft' },
        { item: 'Publish the draft', disposition: { kind: 'delivered', task: 9 } },
        { item: 'Archive the draft', disposition: { kind: 'left-out', reason: 'a later plan' } },
        { item: 'Settled', disposition: { kind: 'left-out', reason: 'covered elsewhere' } },
        { item: 'Settled', disposition: { kind: 'delivered', task: 2 } }
      ]
    )
    const messages = findings.map((f) => f.message)
    expect(messages.find((m) => m.includes('"Preview the draft"'))).toContain('assigned 2 times (task 1, task 2)')
    expect(messages.find((m) => m.includes('"Review the draft"'))).toContain('assigned to no task')
    expect(messages.find((m) => m.includes('"Publish the draft"'))).toContain('assigned to no task')
    expect(messages.find((m) => m.includes('"Settled"'))).toContain('assigned 2 times (left out, task 2)')
    expect(messages.some((m) => m.includes('"Check the draft"') || m.includes('"Archive the draft"'))).toBe(false)
    expect(findings).toHaveLength(4)
    expect(findings.every((f) => f.check === 'plan-draft-scope' && f.agent_recovery_prompt.length > 0)).toBe(true)
  })

  it('finds nothing when every item is assigned once', () => {
    expect(checkScopeCoverage([1], [{ item: 'All of it', disposition: { kind: 'delivered', task: 1 } }])).toEqual([])
  })

  it('is part of the draft check', async () => {
    // A stored draft cannot carry a doubly assigned item (the draft schema refuses it), so the check reads the draft's own list.
    const draft = draftOf('d'.repeat(40), [{}], [{ item: 'All of it', disposition: { kind: 'delivered', task: 1 } }])
    const report = await checkDraft(draft, OFFLINE)
    expect(report.coverage).toEqual([])
  })
})
