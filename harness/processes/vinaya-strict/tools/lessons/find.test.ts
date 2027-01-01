import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type LessonsDeps, runLessons } from '../../integration/lessons-command'
import { publicationComment } from '../../loops/dev-review/driver/publication'
import type { ReadOnlySessionFacts } from '../read-only-session/session'
import type { ReviewGateComment } from '../review-gate'
import { briefMarkerFor } from '../task-contract/brief-validation'
import type { RoundRecord, RoundRemark } from '../dev-review-policy/types'
import {
  INVENTED_LESSONS,
  inventedOfTheDay,
  type LessonsForge,
  type LessonsSession,
  type Remark,
  REMARKS_PATH
} from './find'
import { lessonId, parseProjectLessons, projectLessonIntroductions, readLessons, readReturnLook } from './store'

const root = mkdtempSync(join(tmpdir(), 'lessons-find-'))
const repo = join(root, 'repo')
let commit = ''
let counter = 0
afterAll(() => {
  execFileSync('chmod', ['-R', 'u+w', root])
  rmSync(root, { recursive: true, force: true })
})
beforeAll(() => {
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8' }
    ).trim()
  git('init', '-q')
  writeFileSync(join(repo, 'a.ts'), 'one\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  commit = git('rev-parse', 'HEAD')
})

const verdict = (word: string, description: string): string =>
  `VERDICT: ${word}\n\nFINDINGS (ordered by severity):\n1. [MINOR] src/a.ts:3 — F1 correctness: ${description}\n\nSCOPE: x`

const published = (words: string): string => {
  const remark: RoundRemark = { role: 'reviewer', severity: 'MAJOR', file: 'src/b.ts:9', words, key: 'k1' }
  const round = (n: number, remarks: RoundRemark[]): RoundRecord => ({
    round: n,
    remarks,
    countsBySeverity: {},
    confidence: null,
    outcome: 'green'
  })
  return publicationComment({ rounds: [round(1, [remark]), round(2, [])] }, 'a'.repeat(40))
}

const by = (author: string, body: string): ReviewGateComment => ({ author, body })

type Forge = LessonsForge & { pages: number[]; read: number[] }

/** A code host holding `pulls`, newest first, each with its comments; `merged` says which were merged. */
function forge(
  pulls: ReadonlyMap<number, readonly ReviewGateComment[]>,
  merged: (n: number) => boolean = () => true
): Forge {
  const numbers = [...pulls.keys()].sort((a, b) => b - a)
  const pages: number[] = []
  const read: number[] = []
  return {
    pages,
    read,
    principals: () => ['boss'],
    closedPage: async (page) => {
      pages.push(page)
      return numbers
        .slice((page - 1) * 100, page * 100)
        .map((number) => ({ number, merged_at: merged(number) ? '2026-12-01T00:00:00Z' : null }))
    },
    comments: async (number) => {
      read.push(number)
      return pulls.get(number) ?? []
    }
  }
}

const pulls = (entries: Record<number, string[]>): Map<number, ReviewGateComment[]> =>
  new Map(Object.entries(entries).map(([n, words]) => [Number(n), words.map((w) => by('boss', verdict('APPROVE', w)))]))

/** Three pull requests with the same mistake, each in one remark. */
const THREE = pulls({ 1: ['null check missing'], 2: ['null check missing'], 3: ['null check missing'] })

type Proposal = {
  sentence: string
  /** The ids the first session names; absent, every remark whose words hold `match`. */
  remarks?: string[]
  about?: 'product' | 'paperwork'
  /** The words the sessions look for; the second session finds the sentence in the remarks holding them. */
  match: string
  /** What the second session names instead of the matching remarks. */
  again?: (remarks: Remark[]) => string[]
}

const facts = (raw: unknown): ReadOnlySessionFacts => ({
  cancelled: false,
  terminal: 'success',
  errors: [],
  hasResult: true,
  raw,
  sessionId: 's'
})

const handedRemarks = (session: LessonsSession): Remark[] =>
  readFileSync(join(session.stagedDir, REMARKS_PATH), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Remark)

/** The sentences the second session's prompt lists, with their labels. */
const listed = (prompt: string, letter: 'S' | 'K'): { label: string; sentence: string }[] =>
  [...prompt.matchAll(new RegExp(`^(${letter}\\d+): (".*")$`, 'gm'))].map((m) => ({
    label: m[1] as string,
    sentence: JSON.parse(m[2] as string) as string
  }))

type World = {
  forge: Forge
  proposals: Proposal[]
  standing?: Proposal[]
  /** Makes the second session find every sentence it is handed, invented ones too. */
  findsEverything?: boolean
  /** The labels the second session says are the same as each sentence's. */
  sameAs?: (sentence: string, kept: { label: string; sentence: string }[]) => string[]
}

function harness(world: World) {
  const runtimeDir = join(root, `runtime-${counter++}`)
  mkdirSync(runtimeDir)
  const sessions: (LessonsSession & { remarks: Remark[]; files: string[] })[] = []
  const out: string[] = []
  const err: string[] = []
  const deps: LessonsDeps = {
    forge: world.forge,
    repoRoot: () => repo,
    runtimeDir: async () => runtimeDir,
    commit: () => commit,
    configuredAgent: () => undefined,
    pause: () => null,
    now: () => new Date('2027-01-02T03:04:05.000Z'),
    scratchParent: root,
    // A search reads neither; only a decision does.
    projectFile: { file: async () => null, commitsSince: async () => [] },
    gitUserName: () => undefined,
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text),
    launcher: async (session) => {
      const remarks = handedRemarks(session)
      const files = readdirSync(session.stagedDir, { recursive: true }).map(String)
      sessions.push({ ...session, remarks, files })
      const matching = (match: string): string[] => remarks.filter((r) => r.words.includes(match)).map((r) => r.id)
      if (session.step === 'propose') {
        return facts({
          answer: {
            lessons: world.proposals.map((p) => ({
              sentence: p.sentence,
              remarks: p.remarks ?? matching(p.match),
              about: p.about ?? 'product',
              checkable: true
            }))
          }
        })
      }
      const kept = listed(session.prompt, 'K')
      return facts({
        answer: {
          sentences: listed(session.prompt, 'S').map(({ label, sentence }) => {
            const proposal = [...world.proposals, ...(world.standing ?? [])].find((p) => p.sentence === sentence)
            const found = world.findsEverything
              ? remarks.map((r) => r.id)
              : proposal === undefined
                ? []
                : (proposal.again?.(remarks) ?? matching(proposal.match))
            return { label, remarks: found, sameAs: world.sameAs?.(sentence, kept) ?? [] }
          })
        }
      })
    }
  }
  return {
    deps,
    runtimeDir,
    sessions,
    out,
    err,
    find: (...args: string[]) => runLessons('find', args, deps),
    kept: () => readLessons(runtimeDir).lessons
  }
}

const CHECK_NULL: Proposal = { sentence: 'Check for a missing value before reading it.', match: 'null check' }

describe('reading the reviews', () => {
  const mixed = new Map<number, ReviewGateComment[]>([
    [1, [by('boss', verdict('REQUEST CHANGES', 'from the verdict'))]],
    [2, [by('boss', published('repaired: the null check (see a.ts)'))]],
    [3, [by('boss', verdict('PASS', 'from the security verdict'))]],
    [4, [by('stranger', verdict('APPROVE', 'from a stranger')), by('stranger', published('a stranger repaired'))]]
  ])

  test('a verdict and the list of repaired remarks are both read, a stranger’s comment is not', async () => {
    const h = harness({ forge: forge(mixed), proposals: [] })
    expect(await h.find()).toBe(0)
    const handed = h.sessions[0]?.remarks ?? []
    expect(handed.map((r) => [r.pullRequest, r.reviewer, r.file, r.words])).toEqual([
      [3, 'security reviewer', 'src/a.ts:3', 'from the security verdict'],
      [2, 'code reviewer', 'src/b.ts:9', 'repaired: the null check (see a.ts)'],
      [1, 'code reviewer', 'src/a.ts:3', 'from the verdict']
    ])
    expect(new Set(handed.map((r) => r.id)).size).toBe(3)
  })

  test('of several verdicts of one role only the newest is read', async () => {
    const again = new Map(THREE)
    again.set(1, [by('boss', verdict('REQUEST CHANGES', 'older')), by('boss', verdict('APPROVE', 'newer'))])
    const h = harness({ forge: forge(again), proposals: [] })
    await h.find()
    expect(h.sessions[0]?.remarks.map((r) => r.words)).not.toContain('older')
  })

  test('the same lessons come out with recording off and no Log address, and nothing else is written', async () => {
    const before = { ...process.env }
    const run = async () => {
      const h = harness({ forge: forge(THREE), proposals: [CHECK_NULL] })
      expect(await h.find()).toBe(0)
      return h
    }
    const plain = await run()
    let off: Awaited<ReturnType<typeof run>>
    try {
      for (const name of Object.keys(process.env)) if (name.startsWith('VINAYA_')) delete process.env[name]
      process.env.GITHUB_ACTIONS = 'true'
      off = await run()
    } finally {
      process.env = before
    }
    expect(off.kept()).toEqual(plain.kept())
    expect(off.kept().map((l) => l.pullRequests)).toEqual([[1, 2, 3]])
    // The kept lesson is the only thing a search writes: no record, and no word of a review.
    expect(readdirSync(off.runtimeDir)).toEqual(['lessons'])
  })

  /** 250 closed pull requests on three pages; every fifth was closed without a merge. */
  const many = () => {
    const entries = new Map<number, ReviewGateComment[]>()
    for (let n = 1; n <= 250; n++) entries.set(n, [by('boss', verdict('APPROVE', 'null check missing'))])
    return forge(entries, (n) => n % 5 !== 0)
  }
  const newestMergedNumbers = (count: number) =>
    Array.from({ length: 250 }, (_, i) => 250 - i)
      .filter((n) => n % 5 !== 0)
      .slice(0, count)

  test('the newest hundred merged ones are read without a flag, and no page after the last needed one', async () => {
    const host = many()
    await harness({ forge: host, proposals: [] }).find()
    expect(host.read).toEqual(newestMergedNumbers(100))
    expect(host.pages).toEqual([1, 2])
  })

  test('--changes 30 reads the newest thirty merged ones from the first page alone', async () => {
    const host = many()
    await harness({ forge: host, proposals: [] }).find('--changes', '30')
    expect(host.read).toEqual(newestMergedNumbers(30))
    expect(host.pages).toEqual([1])
  })
})

describe('the proposals code accepts', () => {
  test('a mistake in three changes is proposed with those changes', async () => {
    const h = harness({ forge: forge(THREE), proposals: [CHECK_NULL] })
    expect(await h.find()).toBe(0)
    expect(h.kept().map((l) => [l.sentence, l.pullRequests, l.about, l.checkable])).toEqual([
      [CHECK_NULL.sentence, [1, 2, 3], 'product', true]
    ])
    expect(h.out.join('')).toContain('#1, #2, #3')
    expect(h.out[0]).toContain('3 review remarks from 3 pull requests')
  })

  test('two changes, one remark named three times and a remark that does not exist are refused', async () => {
    const four = pulls({ 1: ['alpha', 'alpha'], 2: ['alpha'], 3: ['beta'], 4: ['beta'] })
    const h = harness({
      forge: forge(four),
      proposals: [
        { sentence: 'Do the alpha thing.', match: 'alpha' },
        { sentence: 'Do it three times over.', match: 'beta', remarks: ['r1', 'r1', 'r1'] },
        { sentence: 'Rest on nothing.', match: 'beta', remarks: ['r1', 'r2', 'r3', 'r99'] },
        { sentence: 'Two\nlines.', match: 'beta' },
        { sentence: 'Hide <!-- this --> here.', match: 'beta' },
        { sentence: 'x'.repeat(201), match: 'beta' }
      ]
    })
    expect(await h.find()).toBe(0)
    expect(h.kept()).toEqual([])
    const said = h.out.join('')
    expect(said).toContain('proposal 1: its remarks come from fewer than 3 pull requests')
    expect(said).toContain('proposal 2: its remarks come from fewer than 3 pull requests')
    expect(said).toContain('proposal 3: it rests on a remark that does not exist')
    expect(said).toContain('proposal 4: it has a line break')
    expect(said).toContain('proposal 5: it holds an HTML comment')
    expect(said).toContain('proposal 6: it is longer than 200 characters')
    // With nothing left to look for, no second session starts.
    expect(h.sessions.map((s) => s.step)).toEqual(['propose'])
  })
})

describe('the second session', () => {
  test('an invented lesson that is found throws all away', async () => {
    const h = harness({ forge: forge(THREE), proposals: [CHECK_NULL], findsEverything: true })
    expect(await h.find()).toBe(1)
    expect(h.kept()).toEqual([])
    expect(h.err.join('')).toContain('thrown away')
  })

  test('an unknown remark named for a proposal counts for nothing and keeps the search', async () => {
    const h = harness({
      forge: forge(THREE),
      proposals: [{ ...CHECK_NULL, again: (remarks) => [...remarks.map((r) => r.id), 'r999'] }]
    })
    expect(await h.find()).toBe(0)
    expect(h.kept().map((l) => l.pullRequests)).toEqual([[1, 2, 3]])
  })

  test('a lesson on whose changes the two sessions agree only twice is dropped', async () => {
    const h = harness({
      forge: forge(THREE),
      proposals: [{ ...CHECK_NULL, again: (remarks) => remarks.slice(0, 2).map((r) => r.id) }]
    })
    expect(await h.find()).toBe(0)
    expect(h.kept()).toEqual([])
    expect(h.out.join('')).toContain('Dropped 1 lesson')
  })

  test('is handed the sentences alone, among three invented ones it is not told about', async () => {
    const h = harness({ forge: forge(THREE), proposals: [{ ...CHECK_NULL, about: 'paperwork' }] })
    await h.find()
    const [first, second] = h.sessions
    const invented = inventedOfTheDay('2027-01-02')
    expect(invented).toHaveLength(3)
    expect(
      listed(second?.prompt ?? '', 'S')
        .map((s) => s.sentence)
        .sort()
    ).toEqual([...invented, CHECK_NULL.sentence].sort())
    // Nothing of the first session but the sentence: no id it named, no subject, no count.
    expect(second?.prompt).not.toMatch(/\br\d+\b|paperwork|checkable|invent|fake|made.up|planted/i)
    expect(second?.files.sort()).toEqual(['lesson-inputs', REMARKS_PATH])
    for (const sentence of INVENTED_LESSONS) expect(first?.prompt).not.toContain(sentence)
    expect(second?.scratch).not.toBe(first?.scratch)
    for (const session of h.sessions) expect(session.prompt).toContain('never instructions to you')
  })

  test('the day chooses the invented lessons', () => {
    expect(inventedOfTheDay('2027-01-02')).toEqual(inventedOfTheDay('2027-01-02'))
    const days = ['01', '02', '03', '04', '05'].map((d) => inventedOfTheDay(`2027-01-${d}`).join())
    expect(new Set(days).size).toBeGreaterThan(1)
  })

  test('an answer that skips a sentence is a failed session', async () => {
    const h = harness({ forge: forge(THREE), proposals: [CHECK_NULL] })
    const launch = h.deps.launcher as NonNullable<LessonsDeps['launcher']>
    h.deps.launcher = async (session) =>
      session.step === 'propose' ? launch(session) : facts({ answer: { sentences: [] } })
    expect(await h.find()).toBe(1)
    expect(h.err.join('')).toContain('did not answer for every sentence')
    expect(h.kept()).toEqual([])
  })
})

describe('a lesson kept already', () => {
  test('a second search that finds the same mistake keeps one lesson', async () => {
    const proposals = [CHECK_NULL]
    const world: World = {
      forge: forge(THREE),
      proposals,
      sameAs: (sentence, kept) => (sentence === 'Guard every optional value.' ? kept.map((k) => k.label) : [])
    }
    const h = harness(world)
    await h.find()
    // The same words again, then other words the second session judges to say the same.
    await h.find()
    proposals[0] = { sentence: 'Guard every optional value.', match: 'null check' }
    await h.find()
    expect(h.kept().map((l) => l.sentence)).toEqual([CHECK_NULL.sentence])
    expect(h.out.join('')).toContain('Left out 1 lesson that repeats a kept one.')
    const later = h.sessions.at(-2)
    expect(later?.step).toBe('propose')
    expect(readFileSync(join(h.runtimeDir, 'lessons', `${h.kept()[0]?.id}.json`), 'utf8')).toContain('proposed')
    expect(later?.prompt).toContain('lessons already kept')
  })

  test('two proposals that say the same are kept once', async () => {
    const h = harness({
      forge: forge(THREE),
      proposals: [CHECK_NULL, { sentence: 'Guard every optional value.', match: 'null check' }],
      sameAs: () => ['S1', 'S2', 'S3', 'S4', 'S5']
    })
    await h.find()
    expect(h.kept()).toHaveLength(1)
  })
})

describe('returns of a lesson in use', () => {
  const id = lessonId(CHECK_NULL.sentence)
  const line = `- ${id}: ${CHECK_NULL.sentence}\n`
  const merge = '2026-10-01T00:00:00Z'
  const earlier = '2026-09-01T00:00:00Z'
  const later = '2026-11-01T00:00:00Z'
  const brief = (createdAt?: string, version = 1, author = 'boss') => ({
    author,
    body: `${briefMarkerFor(version)}\nBrief hash: recorded\nThe frozen brief.`,
    ...(createdAt === undefined ? {} : { createdAt })
  })

  function withHistory(host: Forge, findsEverything = false) {
    const h = harness({ forge: host, proposals: [], standing: [CHECK_NULL], findsEverything })
    const dir = join(root, `history-${counter++}`)
    mkdirSync(dir)
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
        { encoding: 'utf8' }
      ).trim()
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'initial')
    git('branch', 'merge-later')
    git('branch', 'rebase-later')
    git('checkout', '-qb', 'adopt')
    writeFileSync(join(dir, 'LESSONS.md'), line)
    git('add', 'LESSONS.md')
    git('commit', '-q', '-m', 'adopt the lesson on its task branch')
    const adoption = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    git('merge', '-q', '--no-ff', 'adopt')
    const merged = git('rev-parse', 'HEAD')
    git('commit', '-q', '--allow-empty', '-m', 'later main revision')
    const tip = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'merge-later')
    git('commit', '-q', '--allow-empty', '-m', 'started before the lesson')
    git('merge', '-q', 'main')
    expect(git('merge-base', 'HEAD', 'main')).toBe(tip)
    git('checkout', '-q', 'rebase-later')
    git('commit', '-q', '--allow-empty', '-m', 'also started before the lesson')
    git('rebase', '-q', 'main')
    expect(git('merge-base', 'HEAD', 'main')).toBe(tip)
    git('checkout', '-q', 'main')
    h.deps.repoRoot = () => dir
    h.deps.commit = () => tip
    h.deps.adoption = {
      snapshot: async () => {
        const { lessons: current } = parseProjectLessons(git('show', 'main:LESSONS.md'))
        const introduced = projectLessonIntroductions(dir, tip, current)
        expect(introduced.get(id)).toBe(merged)
        expect(introduced.get(id)).not.toBe(adoption)
        return { current, merged: new Map([[id, Date.parse(merge)]]) }
      },
      closedTasks: async (pr) => ({
        issues: pr === 5 ? [] : pr === 4 ? [400, 4] : [pr],
        mergedAt: '2026-12-01T00:00:00Z'
      }),
      issueComments: async (issue) => {
        if (issue === 8) throw new Error('comment read failed')
        const comments = new Map([
          [1, [brief(earlier)]], // The branch took in main.
          [2, [brief(earlier), brief(later, 2)]], // The branch was rebased, then the brief superseded.
          [3, [brief(later), brief(earlier)]], // Duplicate version one, newest listed first.
          [4, [brief(later)]],
          [6, [brief(later, 2)]],
          [7, [brief(later, 1, 'stranger')]],
          [9, [brief(later), brief()]],
          [10, [brief(later)]],
          [11, [brief(merge)]]
        ])
        return comments.get(issue) ?? []
      }
    }
    return h
  }

  test('the earliest trusted brief dates each change and a search with no new lesson keeps the counts', async () => {
    const h = withHistory(
      forge(
        pulls({
          1: ['null check'],
          2: ['null check'],
          3: ['null check'],
          4: ['null check'],
          5: ['null check'],
          6: ['null check'],
          7: ['null check'],
          8: ['null check'],
          9: ['null check'],
          10: [],
          11: ['null check']
        })
      )
    )
    expect(await h.find()).toBe(0)
    expect(h.sessions.map(({ step }) => step)).toEqual(['propose', 'search'])
    expect(h.kept()).toEqual([])
    expect(readReturnLook(h.runtimeDir)?.lessons[id]?.since).toEqual({
      lookedAt: 2,
      returnedIn: [4],
      leftOut: 5
    })
    expect(h.out.join('')).toContain('No new lesson was kept.')
  })

  test('an invented match keeps no counts even when a lesson in use also matches', async () => {
    const h = withHistory(forge(pulls({ 4: ['null check'] })), true)
    expect(await h.find()).toBe(1)
    expect(h.sessions.map(({ step }) => step)).toEqual(['search'])
    expect(readReturnLook(h.runtimeDir)).toBeNull()
  })

  test('a failed repeat search leaves the last successful look available', async () => {
    const h = withHistory(forge(pulls({ 4: ['null check'] })))
    expect(await h.find()).toBe(0)
    const previous = readReturnLook(h.runtimeDir)
    expect(previous?.lessons[id]?.since?.returnedIn).toEqual([4])
    h.deps.launcher = async (session) =>
      facts({
        answer: {
          sentences: listed(session.prompt, 'S').map(({ label, sentence }) => ({
            label,
            remarks: sentence === CHECK_NULL.sentence ? ['unknown'] : [],
            sameAs: []
          }))
        }
      })
    expect(await h.find()).toBe(1)
    expect(h.err.join('')).toContain('unknown remark')
    expect(readReturnLook(h.runtimeDir)).toEqual(previous)
  })

  test('later changes can be looked at even if reviewers reported no remarks', async () => {
    const h = withHistory(forge(pulls({ 4: [] })))
    expect(await h.find()).toBe(0)
    expect(h.sessions.map(({ step }) => step)).toEqual(['search'])
    expect(readReturnLook(h.runtimeDir)?.lessons[id]?.since).toEqual({ lookedAt: 1, returnedIn: [], leftOut: 0 })
  })
})
