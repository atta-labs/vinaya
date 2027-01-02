import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import {
  closedTaskReferences,
  lessonCheckMerged,
  liveLessonsForge,
  liveTaskComments,
  pullAddsCheck,
  replacementCheckPaths,
  type LessonsDeps,
  runLessons
} from '@harness/workflow/integration/lessons-command'
import type { LessonsSession } from '@harness/workflow/tools/lessons/find'
import type { ReadOnlySessionFacts } from '@harness/workflow/tools/read-only-session/session'
import {
  decideLesson,
  keepLesson,
  keepReturnLook,
  lessonDocument,
  lessonId,
  lessonsFolder,
  readLessons
} from '@harness/workflow/tools/lessons/store'
import { writePlanDraft } from '@harness/workflow/tools/plan-draft/store'
import { FROZEN_BRIEF_MARKER } from '@harness/workflow/tools/legacy-markers'
import { lessonWindows } from '@harness/workflow/tools/lessons/find'
import { parseBuildArgs } from '../src/commands/build'

const root = mkdtempSync(join(tmpdir(), 'lessons-command-'))
afterAll(() => {
  execFileSync('chmod', ['-R', 'u+w', root])
  rmSync(root, { recursive: true, force: true })
})
let counter = 0

const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8'
  }).trim()

/** A project with rule files and one commit. */
function project(): string {
  const dir = join(root, `repo-${counter++}`)
  mkdirSync(dir)
  git(dir, 'init', '-q')
  writeFileSync(join(dir, 'CLAUDE.md'), 'rules\n')
  writeFileSync(join(dir, 'AGENTS.md'), 'rules\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

const verdict =
  'VERDICT: APPROVE\n\nFINDINGS (ordered by severity):\n1. [MINOR] a.ts:1 — F1 style: the report names no check\n'

const facts = (raw: unknown, over: Partial<ReadOnlySessionFacts> = {}): ReadOnlySessionFacts => ({
  cancelled: false,
  terminal: 'success',
  errors: [],
  hasResult: true,
  raw,
  sessionId: 's',
  ...over
})

const PRODUCT = 'Close every file you open.'
const PAPERWORK = 'Name each check in the report.'

function buildArgs(output: string) {
  const args = /^ {2}vinaya build (.*)$/m.exec(output)?.[1]
  if (args === undefined) throw new Error('missing build command')
  const result = spawnSyncBudgeted('/bin/sh', ['-c', `printf '%s\\0' ${args}`], {
    encoding: 'utf8',
    env: stripVinayaEnv()
  })
  expect(result.status, result.stderr).toBe(0)
  return parseBuildArgs(result.stdout.split('\0').slice(0, -1))
}

/** Both sessions agreeing on a lesson of each kind; the second finds nothing else. */
const agreeing = (session: LessonsSession): ReadOnlySessionFacts => {
  if (session.step === 'propose') {
    const lesson = (sentence: string, about: string) => ({
      sentence,
      about,
      checkable: false,
      remarks: ['r1', 'r2', 'r3']
    })
    return facts({ answer: { lessons: [lesson(PRODUCT, 'product'), lesson(PAPERWORK, 'paperwork')] } })
  }
  return facts({
    answer: {
      sentences: [...session.prompt.matchAll(/^(S\d+): (".*")$/gm)].map((m) => ({
        label: m[1],
        remarks: [PRODUCT, PAPERWORK].includes(JSON.parse(m[2] as string)) ? ['r1', 'r2', 'r3'] : [],
        sameAs: []
      }))
    }
  })
}

function harness(options: { pulls?: number[]; launch?: (session: LessonsSession) => ReadOnlySessionFacts } = {}) {
  const repo = project()
  const runtimeDir = join(root, `runtime-${counter++}`)
  mkdirSync(runtimeDir)
  const sessions: LessonsSession[] = []
  const out: string[] = []
  const err: string[] = []
  /** `LESSONS.md` on the default branch, and the versions committed since a decision. */
  const main: { content: string | null; versions: string[] } = { content: null, versions: [] }
  const deps: LessonsDeps = {
    forge: {
      principals: () => ['boss'],
      closedPage: async () =>
        (options.pulls ?? [3, 2, 1]).map((number) => ({ number, merged_at: '2026-12-01T00:00:00Z' })),
      comments: async () => [{ author: 'boss', body: verdict }]
    },
    repoRoot: () => repo,
    runtimeDir: async () => runtimeDir,
    commit: () => git(repo, 'rev-parse', 'HEAD'),
    configuredAgent: () => 'codex',
    pause: () => null,
    now: () => new Date('2027-01-02T00:00:00.000Z'),
    scratchParent: root,
    projectFile: {
      file: async (ref) => (ref === undefined ? main.content : (main.versions[Number(ref)] ?? null)),
      commitsSince: async () => main.versions.map((_, i) => String(i))
    },
    gitUserName: () => 'Ada',
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text),
    launcher: async (session) => {
      sessions.push(session)
      return (options.launch ?? agreeing)(session)
    }
  }
  return {
    deps,
    repo,
    runtimeDir,
    sessions,
    out,
    err,
    main,
    decide: (...args: string[]) => runLessons('decide', args, deps),
    find: (...args: string[]) => runLessons('find', args, deps)
  }
}

describe('vinaya lessons find', () => {
  test('prints a lesson about the paperwork apart and says it is no rule', async () => {
    const h = harness()
    expect(await h.find()).toBe(0)
    const said = h.out.join('')
    const [product, paperwork] = said.split("About Vinaya's own paperwork")
    expect(product).toContain(PRODUCT)
    expect(product).not.toContain(PAPERWORK)
    expect(paperwork).toContain('not rules for the project')
    expect(paperwork).toContain(PAPERWORK)
  })

  test('leaves the working tree and the rule files as they were', async () => {
    const h = harness()
    expect(await h.find()).toBe(0)
    expect(readLessons(h.runtimeDir).lessons).toHaveLength(2)
    expect(readLessons(h.runtimeDir).lessons.map(({ changesRead }) => changesRead)).toEqual([3, 3])
    expect(git(h.repo, 'status', '--porcelain', '--ignored')).toBe('')
    expect(readFileSync(join(h.repo, 'CLAUDE.md'), 'utf8')).toBe('rules\n')
    expect(readFileSync(join(h.repo, 'AGENTS.md'), 'utf8')).toBe('rules\n')
  })

  test('uses the agent the configuration names, and --agent over it', async () => {
    const h = harness()
    await h.find()
    expect(h.sessions.map((s) => s.agent)).toEqual(['codex', 'codex'])
    await h.find('--agent', 'claude')
    expect(h.sessions.at(-1)?.agent).toBe('claude-code')
  })

  test('refuses a count that is no number', async () => {
    const h = harness()
    expect(await h.find('--changes', 'many')).toBe(1)
    expect(h.sessions).toEqual([])
  })

  const failures: [string, Parameters<typeof harness>[0], string, (h: ReturnType<typeof harness>) => void][] = [
    [
      'a result thrown away',
      {
        launch: (session) =>
          session.step === 'propose'
            ? agreeing(session)
            : facts({
                answer: {
                  sentences: [...session.prompt.matchAll(/^(S\d+): /gm)].map((m) => ({
                    label: m[1],
                    remarks: ['r1'],
                    sameAs: []
                  }))
                }
              })
      },
      'thrown away',
      () => {}
    ],
    [
      'a session that failed',
      { launch: () => facts(null, { hasResult: false, terminal: 'error', errors: ['the model is gone'] }) },
      'the model is gone',
      () => {}
    ],
    ['too few reviews', { pulls: [2, 1] }, 'too few reviews', () => {}],
    [
      'an unreadable code host',
      {},
      'gh: not signed in',
      (h) => {
        h.deps.forge.closedPage = async () => {
          throw new Error('gh: not signed in')
        }
      }
    ]
  ]
  for (const [name, options, reason, arrange] of failures) {
    test(`${name} keeps nothing, says why and ends with 1`, async () => {
      const h = harness(options)
      arrange(h)
      expect(await h.find()).toBe(1)
      expect(h.err.join('')).toContain(reason)
      expect(h.err.join('')).toContain('Nothing was kept.')
      expect(existsSync(lessonsFolder(h.runtimeDir))).toBe(false)
    })
  }

  test('an unreadable list of principals ends with its reason before anything is read', async () => {
    const h = harness()
    h.deps.forge.principals = () => {
      throw new Error('could not read "principals"')
    }
    expect(await h.find()).toBe(1)
    expect(h.err.join('')).toContain('could not read "principals"')
    expect(h.sessions).toEqual([])
  })

  test('a paused computer starts no session', async () => {
    const h = harness()
    h.deps.pause = () => ({ kind: 'paused', pausedBy: 'boss', pausedAt: '2027-01-01T00:00:00Z' })
    expect(await h.find()).toBe(1)
    expect(h.sessions).toEqual([])
    expect(h.err.join('')).toContain('this computer is paused by boss')
  })

  test('a computer paused during the first session starts no second one', async () => {
    const h = harness()
    h.deps.pause = () =>
      h.sessions.length === 0 ? null : { kind: 'paused', pausedBy: 'boss', pausedAt: '2027-01-01T00:00:00Z' }
    expect(await h.find()).toBe(1)
    expect(h.sessions).toHaveLength(1)
    expect(existsSync(lessonsFolder(h.runtimeDir))).toBe(false)
  })
})

/** A repository, a home and a PATH on which `claude`, `codex` and `gh` only note that they were called. */
function machine() {
  const base = join(root, `machine-${counter++}`)
  const home = join(base, 'home')
  const bin = join(base, 'bin')
  const dir = join(base, 'repo')
  for (const folder of [home, bin, dir]) mkdirSync(folder, { recursive: true })
  git(dir, 'init', '-q')
  git(dir, 'remote', 'add', 'origin', 'https://github.com/o/r.git')
  const called = join(base, 'called')
  for (const program of ['claude', 'codex', 'gh']) {
    writeFileSync(join(bin, program), `#!/bin/sh\necho ${program} >> ${called}\nexit 1\n`, { mode: 0o755 })
  }
  const runtimeDir = join(home, '.vinaya', 'runtime', 'o-r')
  mkdirSync(runtimeDir, { recursive: true })
  const run = (...args: string[]) => {
    const result = spawnSyncBudgeted(
      'bun',
      [fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'lessons', ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...stripVinayaEnv(), HOME: home, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r' }
      }
    )
    return { status: result.status, stdout: String(result.stdout), stderr: String(result.stderr) }
  }
  const agentsStarted = () => existsSync(called) && /^(claude|codex)$/m.test(readFileSync(called, 'utf8'))
  return { runtimeDir, run, agentsStarted }
}

describe('vinaya lessons list and show, each in its own process', () => {
  const stored = (runtimeDir: string, sentence: string, about: 'product' | 'paperwork') =>
    keepLesson(runtimeDir, {
      sentence,
      about,
      checkable: true,
      pullRequests: [4, 5, 6],
      agent: 'claude-code',
      commit: 'c'.repeat(40),
      date: '2027-01-02T00:00:00.000Z'
    })

  test('print the kept lessons, name an unreadable file and start no session', async () => {
    const m = machine()
    const product = stored(m.runtimeDir, PRODUCT, 'product')
    const paperwork = stored(m.runtimeDir, PAPERWORK, 'paperwork')
    const broken = join(lessonsFolder(m.runtimeDir), 'ffffffffffff.json')
    writeFileSync(broken, 'not json')

    const listed = m.run('list')
    expect(listed.status).toBe(0)
    expect(listed.stdout).toContain(PRODUCT)
    expect(listed.stdout).toContain('#4, #5, #6')
    expect(listed.stdout.indexOf("About Vinaya's own paperwork")).toBeGreaterThan(listed.stdout.indexOf(PRODUCT))
    expect(listed.stderr).toContain(broken)

    const shown = m.run('show', paperwork?.id ?? '')
    expect(shown.status).toBe(0)
    expect(shown.stdout).toContain(PAPERWORK)
    expect(shown.stdout).toContain('not a rule for the project')

    expect(m.run('show', product?.id ?? '').stdout).toContain('Pull requests: #4, #5, #6')
    expect(m.run('show', '000000000000').status).toBe(1)
    expect(m.agentsStarted()).toBe(false)
  })

  test('the lessons of a search that has ended are listed by a new process', async () => {
    const h = harness()
    await h.find()
    const m = machine()
    for (const lesson of readLessons(h.runtimeDir).lessons) {
      const { schemaVersion: _version, id: _id, state: _state, ...input } = lesson
      keepLesson(m.runtimeDir, input)
    }
    const listed = m.run('list')
    expect(listed.stdout).toContain(PRODUCT)
    expect(listed.stdout).toContain(PAPERWORK)
    expect(m.agentsStarted()).toBe(false)
  })
})

describe('vinaya lessons list for lessons in use', () => {
  const date = '2027-01-02T00:00:00.000Z'
  const id = lessonId(PRODUCT)
  async function listed(
    lookedAt: number | undefined,
    returned: number,
    before?: number,
    provenance: 'linked' | 'pending' | 'unrelated' | 'planned' | 'other-branch' = 'linked',
    reject = false
  ) {
    const h = harness()
    if (before !== undefined) {
      keepLesson(h.runtimeDir, {
        sentence: PRODUCT,
        about: 'product',
        checkable: false,
        pullRequests: [1, 2, 3],
        agent: 'codex',
        commit: 'c'.repeat(40),
        date,
        changesRead: before,
        beforeMatches: 3
      })
      if (provenance !== 'pending') expect(await h.decide(id, '--accept', '--reason', 'Adopt it.')).toBe(0)
    }
    const adoption = provenance === 'linked' ? readLessons(h.runtimeDir).lessons[0]?.decision?.adoption : undefined
    const branched = provenance === 'planned' || provenance === 'other-branch'
    if (branched) {
      const lesson = readLessons(h.runtimeDir).lessons[0]
      if (lesson === undefined) throw new Error('missing lesson')
      writePlanDraft(h.runtimeDir, {
        schemaVersion: 1,
        tranche: 'resource-lesson-v1',
        revision: 'c'.repeat(40),
        reviewQuestionVersion: 'fixture',
        tasks: [{ number: 1, issue: 42, title: 'Add the line', body: 'Add it.', labels: [] }],
        scope: [{ item: PRODUCT, disposition: { kind: 'delivered', task: 1 } }],
        scopeDocument: lessonDocument(lesson)
      })
    }
    h.main.content = `- ${id}: ${PRODUCT}\n`
    if (provenance === 'linked') expect(await h.decide(id, '--accept', '--reason', 'Already in use.')).toBe(0)
    if (reject) expect(await h.decide(id, '--reject', '--reason', 'Reject the local proposal.')).toBe(0)
    h.deps.adoption = {
      snapshot: async () => ({
        current: [{ id, sentence: PRODUCT }],
        merged: new Map(),
        adoptions: new Map(adoption === undefined ? [] : [[id, adoption]]),
        branches: new Map(branched ? [[id, `task/resource-lesson-v1/${provenance === 'planned' ? 1 : 2}`]] : [])
      }),
      closedTasks: async () => ({ issues: [], mergedAt: null }),
      issueComments: async () => []
    }
    if (lookedAt !== undefined) {
      keepReturnLook(h.runtimeDir, {
        date,
        lessons: {
          [id]: {
            sentence: PRODUCT,
            since: {
              lookedAt,
              returnedIn: Array.from({ length: returned }, (_, i) => i + 20),
              leftOut: 2
            }
          }
        }
      })
    }
    expect(await runLessons('list', [], h.deps)).toBe(0)
    expect(h.sessions).toHaveLength(0)
    return h.out.join('')
  }

  test('nine later changes are too early even if the share went up', async () => {
    const out = await listed(9, 4, 6)
    expect(out).toContain('Since: 4 of 9 changes. Left out with unknown start: 2.')
    expect(out).toContain('Too early to tell.')
    expect(out).not.toContain('not helping')
  })

  test('the merged adoption establishes the earlier share before any later search', async () => {
    const out = await listed(undefined, 0, 6)
    expect(out).toContain('Before: 3 of 6 changes.')
    expect(out).toContain('Since: no count yet.')
    expect(out).not.toContain('Last look:')
  })

  test('compares the second session’s six of ten with four of ten since adoption', async () => {
    const h = harness({
      pulls: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
      launch: (session) =>
        session.step === 'propose'
          ? facts({
              answer: {
                lessons: [{ sentence: PRODUCT, about: 'product', checkable: false, remarks: ['r1', 'r2', 'r3'] }]
              }
            })
          : facts({
              answer: {
                sentences: [...session.prompt.matchAll(/^(S\d+): (".*")$/gm)].map((match) => ({
                  label: match[1],
                  remarks: match[2] === JSON.stringify(PRODUCT) ? ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'] : [],
                  sameAs: []
                }))
              }
            })
    })
    expect(await h.find()).toBe(0)
    expect(readLessons(h.runtimeDir).lessons[0]).toMatchObject({
      pullRequests: [8, 9, 10],
      changesRead: 10,
      beforeMatches: 6
    })
    expect(await h.decide(id, '--accept', '--reason', 'Adopt it.')).toBe(0)
    const adoption = readLessons(h.runtimeDir).lessons[0]?.decision?.adoption
    if (adoption === undefined) throw new Error('missing adoption receipt')
    h.main.content = `- ${id}: ${PRODUCT}\n`
    h.deps.adoption = {
      snapshot: async () => ({
        current: [{ id, sentence: PRODUCT }],
        merged: new Map(),
        adoptions: new Map([[id, adoption]])
      }),
      closedTasks: async () => ({ issues: [], mergedAt: null }),
      issueComments: async () => []
    }
    keepReturnLook(h.runtimeDir, {
      date,
      lessons: {
        [id]: {
          sentence: PRODUCT,
          since: { lookedAt: 10, returnedIn: [11, 12, 13, 14], leftOut: 0 }
        }
      }
    })
    h.out.length = 0
    expect(await runLessons('list', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Before: 6 of 10 changes.')
    expect(h.out.join('')).toContain('Since: 4 of 10 changes.')
    expect(h.out.join('')).not.toContain('not helping')
  })

  test('a later local rejection leaves both shares and the comparison intact', async () => {
    const out = await listed(10, 5, 6, 'linked', true)
    expect(out).toContain('Before: 3 of 6 changes.')
    expect(out).toContain('Since: 5 of 10 changes.')
    expect(out).toContain('not helping')
  })

  test('ten later changes display both shares, the date and the limits of the evidence', async () => {
    const out = await listed(10, 5, 6)
    expect(out).toContain('Before: 3 of 6 changes.')
    expect(out).toContain('Since: 5 of 10 changes.')
    expect(out).toContain(`Last look: ${date}`)
    expect(out).toContain('count what reviewers reported and do not prove that the lesson caused the result')
    expect(out).not.toContain('Too early')
    expect(out).toContain('not helping')
    expect(await listed(10, 4, 6)).not.toContain('not helping')
  })

  test('without a receipt, the task branch of the built plan still establishes the earlier share', async () => {
    expect(await listed(10, 5, 6, 'planned')).toContain('Before: 3 of 6 changes.')
    expect(await listed(10, 5, 6, 'other-branch')).toContain('Before: unknown.')
  })

  test('a lesson added by hand has no earlier share and is never called unhelpful', async () => {
    for (const provenance of ['pending', 'unrelated'] as const) {
      const out = await listed(10, 10, 6, provenance)
      expect(out).toContain('Before: unknown.')
      expect(out).not.toContain('not helping')
    }
  })

  test('a lesson with no merge time has no later count', async () => {
    const h = harness()
    h.main.content = `- ${id}: ${PRODUCT}\n`
    keepReturnLook(h.runtimeDir, { date, lessons: { [id]: { sentence: PRODUCT, since: null } } })
    expect(await runLessons('list', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('the lesson’s merge time could not be found')
    h.out.length = 0
    h.main.content = null
    expect(await runLessons('list', [], h.deps)).toBe(0)
    expect(h.out.join('')).not.toContain(id)
  })
})

const closedIssue = (number: number, closer: object | null, nameWithOwner = 'Owner/Repo') => ({
  number,
  closed: true,
  repository: { nameWithOwner },
  timelineItems: { nodes: [{ closer }] }
})
const byPull = (number: number) => ({ number, repository: { nameWithOwner: 'Owner/Repo' } })

test('the closing block identifies the task even when the PR also closes an ordinary issue', () => {
  const closing = {
    pageInfo: { hasNextPage: false },
    nodes: [closedIssue(9, byPull(5)), closedIssue(10, byPull(5)), closedIssue(11, byPull(5), 'Other/Repo')]
  }
  const body = '<!-- VINAYA:CLOSES:START -->\nCloses #10\n<!-- VINAYA:CLOSES:END -->\nAlso closes #9.'
  expect(closedTaskReferences('owner/repo', { number: 5, body }, closing)).toEqual([10])
  expect(closedTaskReferences('owner/repo', { number: 5, body: 'Closes #9 and #10' }, closing)).toEqual([9, 10])
})

test('a linked Issue counts only when this pull request or its merge commit closed it', () => {
  const sha = 'a'.repeat(40)
  const closing = {
    pageInfo: { hasNextPage: false },
    nodes: [
      closedIssue(1, byPull(5)),
      closedIssue(2, { oid: sha }),
      closedIssue(3, null),
      closedIssue(4, byPull(6)),
      closedIssue(6, { oid: 'b'.repeat(40) }),
      closedIssue(7, { number: 5, repository: { nameWithOwner: 'Other/Repo' } })
    ]
  }
  const pull = { number: 5, mergeCommit: { oid: sha }, body: 'Closes #1, #2, #3, #4, #6 and #7' }
  expect(closedTaskReferences('owner/repo', pull, closing)).toEqual([1, 2])
})

test('replacement evidence must be a trusted post-merge comment for the exact lesson and merge', () => {
  const id = lessonId(PRODUCT)
  const merge = { sha: 'a'.repeat(40), date: '2027-01-02T12:00:00Z' }
  const path = 'tests/resource.test.ts'
  const trusted = {
    author: 'boss',
    body: `Verified lesson replacement ${id} at ${merge.sha}: ${path}`,
    createdAt: '2027-01-02T13:00:00Z'
  }
  expect([
    ...replacementCheckPaths(
      id,
      merge,
      [
        { ...trusted, author: 'stranger' },
        { ...trusted, createdAt: '2027-01-02T11:00:00Z' },
        { ...trusted, body: trusted.body.replace(merge.sha, 'b'.repeat(40)) },
        { ...trusted, body: '- `VinayaLesson receipt check`' }
      ],
      ['boss']
    )
  ]).toEqual([])
  expect([...replacementCheckPaths(id, merge, [trusted], ['boss'])]).toEqual([path])
})

test('a later correction of a wrongly named check file still confirms the replacement', () => {
  const id = lessonId(PRODUCT)
  const merge = { sha: 'a'.repeat(40), date: '2027-01-02T12:00:00Z' }
  const confirm = (path: string, createdAt: string) => ({
    author: 'boss',
    body: `Verified lesson replacement ${id} at ${merge.sha}: ${path}`,
    createdAt
  })
  const paths = replacementCheckPaths(
    id,
    merge,
    [confirm('tests/wrong.test.ts', '2027-01-02T13:00:00Z'), confirm('tests/right.test.ts', '2027-01-02T14:00:00Z')],
    ['boss']
  )
  expect(pullAddsCheck(paths, [{ filename: 'tests/right.test.ts', status: 'added', additions: 3 }])).toBe(true)
  expect(pullAddsCheck(paths, [{ filename: 'tests/right.test.ts', status: 'removed', additions: 0 }])).toBe(false)
  expect(pullAddsCheck(paths, [{ filename: 'tests/other.test.ts', status: 'added', additions: 3 }])).toBe(false)
})

test('without a remote on the code host, the kept lessons are still listed and shown', () => {
  const repo = project()
  const runtimeDir = join(root, `runtime-${counter++}`)
  const id = keepLesson(runtimeDir, {
    sentence: PRODUCT,
    about: 'product',
    checkable: false,
    pullRequests: [1, 2, 3],
    agent: 'codex',
    commit: 'c'.repeat(40),
    date: '2027-01-02T00:00:00.000Z'
  })?.id as string
  const cli = fileURLToPath(new URL('../src/index.ts', import.meta.url))
  const run = (...args: string[]) =>
    spawnSyncBudgeted(process.execPath, [cli, 'lessons', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...stripVinayaEnv(process.env), HOME: root, VINAYA_RUNTIME_DIR: runtimeDir }
    })
  const listed = run('list')
  expect(listed.status, String(listed.stderr)).toBe(0)
  expect(String(listed.stdout)).toContain(PRODUCT)
  expect(String(listed.stderr)).toContain('no remote on the code host')
  const shown = run('show', id)
  expect(shown.status, String(shown.stderr)).toBe(0)
  expect(String(shown.stdout)).toContain(PRODUCT)
})

describe('vinaya lessons decide', () => {
  test('removal needs a reason and drafts just the requested line without touching the working tree', async () => {
    const h = harness()
    const id = lessonId(PRODUCT)
    const otherId = lessonId(PAPERWORK)
    h.main.content = `- ${id}: ${PRODUCT}\n- ${otherId}: ${PAPERWORK}\n`
    expect(await h.decide(id, '--remove')).toBe(1)
    expect(h.err.join('')).toContain('a decision needs --reason')
    expect(existsSync(lessonsFolder(h.runtimeDir))).toBe(false)
    expect(await h.decide(id, '--remove', '--reason', 'The mistake still comes back.')).toBe(0)
    const path = join(lessonsFolder(h.runtimeDir), `remove-${id}.md`)
    expect(buildArgs(h.out.join(''))).toEqual({ document: path, agent: 'codex' })
    const document = readFileSync(path, 'utf8')
    expect(document).toContain(`- ${id}: ${PRODUCT}`)
    expect(document).toContain('The mistake still comes back.')
    expect(document).not.toContain(otherId)
    expect(document).not.toContain(PAPERWORK)
    expect(git(h.repo, 'status', '--porcelain', '--ignored')).toBe('')
  })

  test('the shell receives a removal path with literal spaces, quotes, dollars and backticks', async () => {
    const h = harness()
    const runtimeDir = join(h.runtimeDir, "team's $reviews `draft")
    h.deps.runtimeDir = async () => runtimeDir
    const id = lessonId(PRODUCT)
    h.main.content = `- ${id}: ${PRODUCT}\n`
    expect(await h.decide(id, '--remove', '--reason', 'Remove it.')).toBe(0)
    expect(buildArgs(h.out.join(''))).toEqual({
      document: join(lessonsFolder(runtimeDir), `remove-${id}.md`),
      agent: 'codex'
    })
  })
  const keep = (dir: string, sentence: string, over: { about?: 'product' | 'paperwork'; checkable?: boolean } = {}) =>
    keepLesson(dir, {
      sentence,
      about: 'product',
      checkable: false,
      pullRequests: [1, 2, 3],
      agent: 'claude-code',
      commit: 'c'.repeat(40),
      date: '2027-01-01T00:00:00.000Z',
      ...over
    })!.id

  const fileOf = (count: number) =>
    Array.from({ length: count }, (_, i) => `- ${String(i + 1).padStart(12, '0')}: Rule ${i + 1}.`).join('\n')

  const state = (h: ReturnType<typeof harness>, id: string) =>
    readLessons(h.runtimeDir).lessons.find((l) => l.id === id)?.state

  test('refuses a decision without a reason, with both flags or with neither', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PRODUCT)
    for (const args of [
      [id, '--accept'],
      [id, '--accept', '--reason', '  '],
      [id, '--accept', '--reject', '--reason', 'why'],
      [id, '--reason', 'why']
    ]) {
      expect(await h.decide(...args)).toBe(1)
    }
    expect(state(h, id)).toBe('proposed')
  })

  test('a rejected lesson is not kept again by a new search', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PRODUCT)
    expect(await h.decide(id, '--reject', '--reason', 'not ours')).toBe(0)
    expect(await h.find()).toBe(0)
    expect(state(h, id)).toBe('rejected')
    expect(readLessons(h.runtimeDir).lessons.filter((l) => l.sentence === PRODUCT)).toHaveLength(1)
  })

  test('a lesson about the paperwork cannot be accepted', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PAPERWORK, { about: 'paperwork' })
    expect(await h.decide(id, '--accept', '--reason', 'why')).toBe(1)
    expect(h.err.join('')).toContain('paperwork')
    expect(state(h, id)).toBe('proposed')
  })

  test('a new process reads the decision back with its name, date and reason', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PRODUCT)
    expect(await h.decide(id, '--reject', '--reason', 'not ours')).toBe(0)
    const store = fileURLToPath(
      new URL('../../../harness/processes/vinaya-strict/tools/lessons/store.ts', import.meta.url)
    )
    const script = `const { readLesson } = await import(${JSON.stringify(store)}); console.log(JSON.stringify(readLesson(${JSON.stringify(h.runtimeDir)}, ${JSON.stringify(id)}).decision))`
    const read = spawnSyncBudgeted(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: stripVinayaEnv(process.env)
    })
    expect(JSON.parse(String(read.stdout))).toEqual({
      name: 'Ada',
      date: '2027-01-02T00:00:00.000Z',
      reason: 'not ours'
    })
  })

  for (const [checkable, asks] of [
    [true, 'Add a check'],
    [false, 'No program can check this lesson']
  ] as const) {
    test(`an accepted ${checkable ? 'checkable' : 'uncheckable'} lesson prints the document and the build command`, async () => {
      const h = harness()
      const id = keep(h.runtimeDir, PRODUCT, { checkable })
      expect(await h.decide(id, '--accept', '--reason', 'yes')).toBe(0)
      const path = join(lessonsFolder(h.runtimeDir), `${id}.md`)
      expect(h.out.join('')).toContain(path)
      expect(buildArgs(h.out.join(''))).toEqual({
        document: path,
        agent: 'codex'
      })
      expect(readFileSync(path, 'utf8')).toContain(asks)
      expect(git(h.repo, 'status', '--porcelain', '--ignored')).toBe('')
      expect(state(h, id)).toBe('accepted')
    })
  }

  test('a verified merged replacement check is no longer listed or counted against capacity', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PRODUCT, { checkable: true })
    const next = keep(h.runtimeDir, 'Cover the empty case.')
    h.main.content = fileOf(9)
    expect(await h.decide(id, '--accept', '--reason', 'Use a check.')).toBe(0)
    const adoption = readLessons(h.runtimeDir).lessons.find((lesson) => lesson.id === id)?.decision?.adoption
    let merged = false
    h.deps.adoption = {
      snapshot: async () => ({ current: [], merged: new Map() }),
      closedTasks: async () => ({ issues: [], mergedAt: null }),
      issueComments: async () => [],
      checkReplacement: async (_runtimeDir, lesson) =>
        merged && lesson.id === id && lesson.decision?.adoption === adoption
    }
    h.out.length = 0
    await runLessons('list', [], h.deps)
    expect(h.out.join('')).toContain(PRODUCT)
    expect(h.err.join('')).toContain(`replacement unverified for ${id}`)
    expect(await h.decide(next, '--accept', '--reason', 'Adopt this lesson.')).toBe(1)
    merged = true
    h.out.length = 0
    await runLessons('list', [], h.deps)
    expect(h.out.join('')).not.toContain(PRODUCT)
    expect(await h.decide(next, '--accept', '--reason', 'Adopt this lesson.')).toBe(0)
    expect(await h.decide(id, '--reject', '--reason', 'Local decision only.')).toBe(0)
    h.out.length = 0
    await runLessons('list', [], h.deps)
    expect(h.out.join('')).not.toContain(PRODUCT)
  })

  test('a renamed adoption document with a merged check frees a place without a receipt', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PRODUCT, { checkable: true })
    const next = keep(h.runtimeDir, 'Cover the empty case.')
    const lesson = decideLesson(h.runtimeDir, id, 'accepted', {
      name: 'Ada',
      date: '2027-01-02T00:00:00.000Z',
      reason: 'Use a check.'
    })
    const tranche = 'resource-check-v1'
    const draft = {
      schemaVersion: 1 as const,
      tranche,
      revision: 'c'.repeat(40),
      reviewQuestionVersion: 'fixture',
      tasks: [{ number: 1, issue: 42, title: 'Add the check', body: 'Add a check.', labels: [] }],
      scope: [
        { item: PRODUCT, disposition: { kind: 'delivered' as const, task: 1 } },
        {
          item: 'Only if no such check is possible, add this line',
          disposition: { kind: 'left-out' as const, reason: 'A check is possible.' }
        }
      ],
      scopeDocument: lessonDocument(lesson)
    }
    writePlanDraft(h.runtimeDir, { ...draft, scopeDocument: 'An unrelated build document.' })
    let replaced = false
    const merged = async (branch: string, issue: number) =>
      branch === `task/${tranche}/1` && issue === 42 ? { replaced } : null
    expect(await lessonCheckMerged(h.runtimeDir, lesson, merged)).toBe(false)
    writePlanDraft(h.runtimeDir, { ...draft, tranche: `${id}-v1`, scopeDocument: 'An unrelated build document.' })
    writePlanDraft(h.runtimeDir, draft)
    expect(await lessonCheckMerged(h.runtimeDir, lesson, async () => null)).toBe(false)
    h.main.content = fileOf(9)
    h.deps.adoption = {
      snapshot: async () => ({ current: [], merged: new Map() }),
      closedTasks: async () => ({ issues: [], mergedAt: null }),
      issueComments: async () => [],
      checkReplacement: (runtimeDir, candidate) => lessonCheckMerged(runtimeDir, candidate, merged)
    }
    expect(await runLessons('list', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain(PRODUCT)
    expect(h.err.join('')).toContain(`replacement unverified for ${id}`)
    expect(h.err.join('')).toContain(`Verified lesson replacement ${id} at <merge-commit-sha>: <check-file>`)
    expect(await h.decide(next, '--accept', '--reason', 'Use this lesson.')).toBe(1)
    h.out.length = 0
    replaced = true
    expect(await runLessons('list', [], h.deps)).toBe(0)
    expect(h.out.join('')).not.toContain(PRODUCT)
    expect(await h.decide(next, '--accept', '--reason', 'Use this lesson.')).toBe(0)
  })

  test('a checkable lesson rejected without an acceptance is not reported as unverified', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PRODUCT, { checkable: true })
    expect(await h.decide(id, '--reject', '--reason', 'Not ours.')).toBe(0)
    expect(await runLessons('list', [], h.deps)).toBe(0)
    expect(h.err.join('')).not.toContain('replacement unverified')
  })

  test('nine lessons allow one more; ten, or nine and one waiting, allow none', async () => {
    const h = harness()
    const first = keep(h.runtimeDir, PRODUCT)
    const second = keep(h.runtimeDir, 'Name the case a test covers.')
    h.main.content = fileOf(10)
    expect(await h.decide(first, '--accept', '--reason', 'yes')).toBe(1)
    expect(state(h, first)).toBe('proposed')
    h.main.content = fileOf(9)
    expect(await h.decide(first, '--accept', '--reason', 'yes')).toBe(0)
    expect(await h.decide(second, '--accept', '--reason', 'yes')).toBe(1)
    expect(h.err.join('')).toContain(first)
    expect(state(h, second)).toBe('proposed')
    // The first one was merged and then removed: its place is free again.
    h.main.versions = [fileOf(9), `${fileOf(9)}\n- ${first}: ${PRODUCT}`]
    expect(await h.decide(second, '--accept', '--reason', 'yes')).toBe(0)
  })

  test('a lesson that already stood when accepted frees its place once its line is removed', async () => {
    const h = harness()
    const first = keep(h.runtimeDir, PRODUCT)
    const second = keep(h.runtimeDir, 'Name the case a test covers.')
    h.main.content = `${fileOf(8)}\n- ${first}: ${PRODUCT}`
    expect(await h.decide(first, '--accept', '--reason', 'yes')).toBe(0)
    // Removed, with no commit since the decision that held it: nine others stand.
    h.main.content = fileOf(9)
    h.main.versions = [fileOf(9)]
    expect(await h.decide(second, '--accept', '--reason', 'yes')).toBe(0)
  })

  test('an unreadable default branch accepts nothing', async () => {
    const h = harness()
    const id = keep(h.runtimeDir, PRODUCT)
    h.deps.projectFile.file = async () => {
      throw new Error('gh: HTTP 502')
    }
    expect(await h.decide(id, '--accept', '--reason', 'yes')).toBe(1)
    expect(state(h, id)).toBe('proposed')
  })
})

describe('the comments a search reads', () => {
  const comment = (number: number, body: string) => ({
    id: 1,
    body,
    html_url: `https://github.com/o/r/issues/${number}#issuecomment-1`,
    created_at: '2026-11-01T00:00:00Z',
    user: { login: 'boss' }
  })
  /** Answers each comment list from `held`, by the task or pull request number; `null` there fails the read. */
  const scripted = (held: Record<number, string[] | null>) => {
    const asked: string[] = []
    const runner = (args: string[]): string => {
      const path = args.find((arg) => arg.startsWith('repos/')) ?? ''
      asked.push(path.split('?')[0] ?? '')
      const number = Number(/issues\/(\d+)\/comments/.exec(path)?.[1])
      const bodies = held[number]
      if (bodies === null || bodies === undefined) throw new Error('gh: connection reset')
      const rows = /[?&]page=1(&|$)/.test(path) || !path.includes('page=') ? bodies.map((b) => comment(number, b)) : []
      return JSON.stringify(args.includes('--slurp') ? [rows] : rows)
    }
    return { asked, runner }
  }

  test('pull request comments come with their author, and task comments with their time', async () => {
    const { asked, runner } = scripted({ 5: ['a review'], 7: ['a brief'] })
    expect(await liveLessonsForge('o/r', runner).comments(5)).toEqual([{ author: 'boss', body: 'a review' }])
    expect(await liveTaskComments('o/r', runner)(7)).toEqual([
      { author: 'boss', body: 'a brief', createdAt: '2026-11-01T00:00:00Z' }
    ])
    expect(asked).toEqual(['repos/o/r/issues/5/comments', 'repos/o/r/issues/7/comments'])
  })

  test('a failed read of the pull requests’ comments is reported as a failure', async () => {
    const h = harness()
    h.deps.forge = { ...h.deps.forge, comments: liveLessonsForge('o/r', scripted({}).runner).comments }
    expect(await h.find()).toBe(1)
    expect(h.err.join('')).toContain('the reviews could not be read from the code host')
    expect(h.sessions).toHaveLength(0)
  })

  test.each([
    ['cannot be read', null, 1],
    ['are none', [], 0]
  ] as const)('a change whose first task’s comments %s leaves %d changes out', async (_what, first, leftOut) => {
    const brief = `<!-- ${FROZEN_BRIEF_MARKER.current}:v1 -->\nbrief`
    const { runner } = scripted({ 1: first === null ? null : [...first], 2: [brief] })
    const [window] = await lessonWindows(
      [{ id: 'a', sentence: PRODUCT }],
      new Map([['a', Date.parse('2026-10-01T00:00:00Z')]]),
      [9],
      ['boss'],
      {
        closedTasks: async () => ({ issues: [1, 2], mergedAt: '2026-12-01T00:00:00Z' }),
        issueComments: liveTaskComments('o/r', runner)
      }
    )
    expect(window?.leftOut).toBe(leftOut)
    expect([...(window?.later ?? [])]).toEqual(leftOut === 0 ? [9] : [])
  })
})
