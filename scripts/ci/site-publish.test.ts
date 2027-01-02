// The publication of the site: which merges are published, what follows a refused one, and the workflow file that
// starts it. The program runs over a real git history of a small stand-in site and a stand-in for GitHub's API.

import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gitRepo, ISSUE_LABEL, PUBLISHED_FILE, publish, type Repo, sourcesOfSite } from './site-publish.js'

const ROOT = join(import.meta.dir, '../..')
const REPO = 'owner/site'

const PAGE_FILE = 'apps/vinaya-portal/src/app/page.tsx'
const DEEP_FILE = 'harness/processes/vinaya-strict/figures/b.ts'
const UNUSED_FILE = 'harness/processes/vinaya-strict/figures/unused.ts'

const SITE: Record<string, string> = {
  'package.json': JSON.stringify({ workspaces: ['apps/*', 'packages/*', 'harness/processes/*'] }),
  'bun.lock': 'one',
  'apps/vinaya-portal/package.json': JSON.stringify({
    name: '@vinaya/portal',
    dependencies: { '@vinaya/ui': 'workspace:*', next: '1', react: '1' }
  }),
  'apps/vinaya-portal/tsconfig.json': JSON.stringify({
    compilerOptions: {
      paths: { '@/*': ['./src/*'], '@harness/workflow/*': ['../../harness/processes/vinaya-strict/*'] }
    }
  }),
  [PAGE_FILE]:
    "import Link from 'next/link'\nimport { figure } from '@/lib/figures'\nexport default () => <Link href='/'>{figure}</Link>\n",
  'apps/vinaya-portal/src/lib/figures.ts':
    "import { a } from '@harness/workflow/figures/a.js'\nimport { words } from '@vinaya/ui/words'\nexport const figure = a + words\n",
  'packages/ui/package.json': JSON.stringify({ name: '@vinaya/ui', exports: { './words': './src/words.ts' } }),
  'packages/ui/src/words.ts': "export { kept as words } from '../../kept/kept.js'\n",
  'packages/kept/kept.ts': "export const kept = 'kept'\n",
  'harness/processes/vinaya-strict/package.json': JSON.stringify({ name: '@attalabs/process-vinaya' }),
  'harness/processes/vinaya-strict/figures/a.ts': "import { b } from './b.js'\nexport const a = b\n",
  [DEEP_FILE]: 'export const b = 1\n',
  [UNUSED_FILE]: 'export const unused = 1\n'
}

const folders: string[] = []
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

/** A history of the stand-in site: each `commit` changes, adds or (with null) removes files. */
function history() {
  const folder = mkdtempSync(join(tmpdir(), 'site-publish-'))
  folders.push(folder)
  const env = {
    PATH: process.env.PATH,
    HOME: folder,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Ada',
    GIT_AUTHOR_EMAIL: 'ada@example.com',
    GIT_COMMITTER_NAME: 'Ada',
    GIT_COMMITTER_EMAIL: 'ada@example.com'
  }
  const git = (...args: string[]) => {
    const done = Bun.spawnSync(['git', ...args], { cwd: folder, env })
    expect(done.stderr.toString()).not.toContain('fatal')
    return done.stdout.toString().trim()
  }
  git('init', '--quiet')
  const commit = (files: Record<string, string | null>) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) rmSync(join(folder, path))
      else {
        mkdirSync(dirname(join(folder, path)), { recursive: true })
        writeFileSync(join(folder, path), content)
      }
    }
    git('add', '--all')
    git('commit', '--quiet', '-m', 'work')
    return git('rev-parse', 'HEAD')
  }
  return { repo: gitRepo(folder), commit, first: commit(SITE) }
}

type Vercel = 'online' | 'refused' | 'cancelled' | 'failed' | 'silent' | 'preview'
type Event = 'push' | 'schedule' | 'workflow_dispatch'
type Written = { number: number; title: string; body: string; labels: string[]; user: { login: string } }

class FakeGitHub {
  readonly history = history()
  commits = new Map<string, { message: string; parents: string[] }>()
  site: string | null = null
  deployments: { id: number; sha: string; environment: string; creator: { login: string }; statuses: unknown[] }[] = []
  commitStatuses = new Map<string, unknown[]>()
  issues: Written[] = []
  comments: { issue: number; body: string; user: { login: string } }[] = []
  vercel: Vercel = 'online'
  refuse: ((method: string, path: string) => [number, string] | undefined) | null = null
  requests: string[] = []
  time = Date.parse('2027-01-02T10:00:00Z')
  private runs = 0
  private ids = 0

  constructor() {
    // The site shows the first commit, deployed from the default branch as before the branch `site` existed.
    this.deploy(this.history.first, 'online')
  }

  merge(files: Record<string, string | null>): string {
    return this.history.commit(files)
  }

  /** The commits of the default branch that were published, oldest first. */
  pushed(): string[] {
    return [...this.commits.values()].map((commit) => commit.parents[0] as string)
  }

  async run(event: Event = 'push', repo: Repo = this.history.repo): Promise<{ ok: boolean; lines: string[] }> {
    const lines: string[] = []
    this.requests = []
    const ok = await publish({
      env: {
        GITHUB_REPOSITORY: REPO,
        GITHUB_TOKEN: 'token',
        GITHUB_EVENT_NAME: event,
        GITHUB_RUN_ID: String(++this.runs),
        GITHUB_RUN_ATTEMPT: '1'
      },
      fetch: async (url, init) => {
        const method = init.method ?? 'GET'
        const parsed = new URL(url)
        const path = parsed.pathname.replace(`/repos/${REPO}/`, '')
        this.requests.push(`${method} ${path}`)
        const refused = this.refuse?.(method, path)
        if (refused) return new Response(refused[1], { status: refused[0] })
        const body = init.body ? JSON.parse(init.body as string) : undefined
        const [status, answer] = this.answer(method, path, parsed.searchParams, body)
        return new Response(JSON.stringify(answer), { status })
      },
      sleep: async (ms) => {
        this.time += ms
      },
      now: () => this.time,
      log: (line) => lines.push(line),
      repo
    })
    return { ok, lines }
  }

  private answer(method: string, path: string, query: URLSearchParams, body: any): [number, unknown] {
    let m: RegExpExecArray | null = null
    const is = (pattern: RegExp) => {
      m = pattern.exec(path)
      return m !== null
    }
    const part = () => (m as RegExpExecArray | null)?.[1] as string
    if (path === 'git/ref/heads/site') {
      return this.site ? [200, { object: { sha: this.site } }] : [404, { message: 'Not Found' }]
    }
    if (method === 'POST' && path === 'git/trees') {
      expect(body.tree.map((entry: { path: string }) => entry.path)).toEqual([PUBLISHED_FILE])
      return [201, { sha: `7ee${++this.ids}` }]
    }
    if (method === 'POST' && path === 'git/commits') {
      const sha = `feed${++this.ids}`
      this.commits.set(sha, body)
      return [201, { sha }]
    }
    if (is(/^git\/commits\/(\w+)$/)) {
      const message = this.commits.get(part())?.message ?? 'work'
      return [200, { tree: { sha: '7ee' }, author: { name: 'Ada', email: 'ada@example.com' }, message }]
    }
    if (path === 'git/refs/heads/site') {
      if (!this.site) return [422, { message: 'Reference does not exist' }]
      this.move(body.sha)
      return [200, {}]
    }
    if (method === 'POST' && path === 'git/refs') {
      expect(body.ref).toBe('refs/heads/site')
      this.move(body.sha)
      return [201, {}]
    }
    if (path === 'deployments') {
      const [sha, environment] = [query.get('sha'), query.get('environment')]
      const found = this.deployments.filter(
        (d) => (!sha || d.sha === sha) && (!environment || d.environment === environment)
      )
      return [200, found.toReversed()]
    }
    if (is(/^deployments\/(\d+)\/statuses$/)) {
      return [200, this.deployments.find((d) => d.id === Number(part()))?.statuses]
    }
    if (is(/^commits\/(\w+)\/statuses$/)) return [200, this.commitStatuses.get(part()) ?? []]
    if (path === 'labels') return [201, {}]
    if (path === 'issues' && method === 'GET') {
      return [200, this.issues.filter((issue) => issue.labels.includes(query.get('labels') as string))]
    }
    if (path === 'issues') {
      this.issues.push({ number: ++this.ids, ...body, user: { login: 'github-actions[bot]' } })
      return [201, {}]
    }
    if (is(/^issues\/(\d+)\/comments$/)) {
      const issue = Number(part())
      if (method === 'GET') return [200, this.comments.filter((c) => c.issue === issue)]
      this.comments.push({ issue, body: body.body, user: { login: 'github-actions[bot]' } })
      return [201, {}]
    }
    return [500, { message: `the stand-in has no answer for ${method} ${path}` }]
  }

  private move(sha: string): void {
    this.site = sha
    this.deploy(sha, this.vercel)
  }

  /** What Vercel does with a commit of a branch it builds. */
  private deploy(sha: string, how: Vercel): void {
    const says = (state: string, description: string) =>
      this.commitStatuses.set(sha, [{ context: 'Vercel', state, description, creator: { login: 'vercel[bot]' } }])
    if (how === 'silent') return
    if (how === 'refused') {
      says('failure', 'Resource is limited - try again in 24 hours ```\n@someone')
      return
    }
    if (how === 'cancelled') says('success', 'Canceled by Ignored Build Step')
    this.deployments.push({
      id: ++this.ids,
      sha,
      environment: how === 'preview' ? 'Preview' : 'Production',
      creator: { login: 'vercel[bot]' },
      statuses: how === 'failed' ? [{ state: 'failure', description: 'Build failed' }] : [{ state: 'success' }]
    })
  }

  /** Everything the Issue was told, the Issue's own text first. */
  told(): string[] {
    return [...this.issues.map((issue) => issue.body), ...this.comments.map((comment) => comment.body)]
  }
}

describe('which merges are published', () => {
  const published: [string, Record<string, string | null>][] = [
    ['a changed page', { [PAGE_FILE]: `${SITE[PAGE_FILE]}// more\n` }],
    ['a changed file of the harness that a page imports through another', { [DEEP_FILE]: 'export const b = 2\n' }],
    ['a changed lockfile', { 'bun.lock': 'two' }],
    [
      'a changed file a package imports from outside the drawn folders',
      { 'packages/kept/kept.ts': 'export const kept = 2\n' }
    ],
    [
      'an imported file that is renamed away',
      {
        [DEEP_FILE]: null,
        'harness/processes/vinaya-strict/figures/c.ts': 'export const b = 1\n',
        'harness/processes/vinaya-strict/figures/a.ts': "import { b } from './c'\nexport const a = b\n"
      }
    ]
  ]

  for (const [what, files] of published) {
    it(`pushes ${what}`, async () => {
      const github = new FakeGitHub()
      const head = github.merge(files)
      expect((await github.run()).ok).toBe(true)
      expect(github.pushed()).toEqual([head])
      expect(github.commits.get(github.site as string)?.message).toContain(`Vinaya-Site-Source: ${head}`)
      expect(github.issues).toEqual([])
    })
  }

  it('asks Vercel for nothing when nothing of the site imports the changed file', async () => {
    const github = new FakeGitHub()
    github.merge({ [UNUSED_FILE]: 'export const unused = 2\n', 'apps/vinaya-portal/AGENTS.md': 'notes' })
    await github.run()
    await github.run('schedule')
    expect(github.pushed()).toEqual([])
    expect(github.requests.filter((request) => !request.startsWith('GET '))).toEqual([])
    expect(github.requests.length).toBeLessThanOrEqual(6)
  })

  it('compares with the commit that is shown, which a publication moves', async () => {
    const github = new FakeGitHub()
    const head = github.merge({ [DEEP_FILE]: 'export const b = 2\n' })
    await github.run()
    github.merge({ [UNUSED_FILE]: 'export const unused = 2\n' })
    await github.run()
    await github.run('schedule')
    expect(github.pushed()).toEqual([head])
    expect(github.requests.length).toBeLessThanOrEqual(6)
  })

  it('publishes by hand whatever changed', async () => {
    const github = new FakeGitHub()
    await github.run('workflow_dispatch')
    expect(github.pushed()).toEqual([github.history.first])
  })

  it('follows every import of the real site', () => {
    const repo = gitRepo(ROOT)
    const sources = sourcesOfSite(repo, repo.head())
    expect(sources.unresolved).toEqual([])
    expect(sources.files).toContain('harness/processes/vinaya-strict/tools/mission-control/picture.ts')
  })
})

describe('when the job cannot tell', () => {
  const lost = { [UNUSED_FILE]: 'export const unused = 2\n', [PAGE_FILE]: "import '@/lib/nowhere'\n" }

  it('publishes a merge over an import it cannot resolve, and the hourly run does not', async () => {
    const github = new FakeGitHub()
    const broken = github.merge(lost)
    await github.run('workflow_dispatch')
    const head = github.merge({ [UNUSED_FILE]: 'export const unused = 3\n' })
    const hourly = await github.run('schedule')
    expect(github.pushed()).toEqual([broken])
    expect(hourly.lines.join('\n')).toContain('@/lib/nowhere')
    await github.run('push')
    expect(github.pushed()).toEqual([broken, head])
  })

  it('publishes a merge when the list of deployments cannot be read, and the hourly run does not', async () => {
    const github = new FakeGitHub()
    const head = github.merge({ [UNUSED_FILE]: 'export const unused = 2\n' })
    const unreadable = (_: string, path: string): [number, string] | undefined =>
      path === 'deployments' ? [502, 'bad gateway'] : undefined
    github.refuse = unreadable
    expect((await github.run('schedule')).ok).toBe(true)
    expect(github.pushed()).toEqual([])
    // Vercel is asked, but what came of it cannot be read either.
    await github.run('push')
    expect(github.pushed()).toEqual([head])
    await github.run('schedule')
    expect(github.pushed()).toEqual([head])
    // A read that got no answer is no failed publication.
    expect(github.issues).toEqual([])
  })
})

describe('a refused publication', () => {
  const failures: [Vercel, string][] = [
    ['refused', 'Resource is limited'],
    ['cancelled', 'Canceled by Ignored Build Step'],
    ['failed', 'Build failed'],
    ['silent', 'no answer from Vercel']
  ]

  for (const [vercel, words] of failures) {
    for (const event of ['push', 'schedule'] as const) {
      it(`is tried again by a ${event} run after one that is ${vercel}, until one is finished`, async () => {
        const github = new FakeGitHub()
        github.vercel = vercel
        const page = github.merge({ [PAGE_FILE]: `${SITE[PAGE_FILE]}// more\n` })
        expect((await github.run()).ok).toBe(false)
        expect(github.issues).toHaveLength(1)
        expect(github.issues[0]?.body).toContain(words)
        expect(github.issues[0]?.body).toContain(page)
        expect(github.issues[0]?.body).toContain('2027-01-02T')
        expect(github.issues[0]?.labels).toEqual([ISSUE_LABEL])

        github.vercel = 'online'
        const head = github.merge({ [UNUSED_FILE]: 'export const unused = 2\n' })
        expect((await github.run(event)).ok).toBe(true)
        expect(github.pushed()).toEqual([page, head])

        github.merge({ [UNUSED_FILE]: 'export const unused = 3\n' })
        await github.run('push')
        await github.run('schedule')
        expect(github.pushed()).toEqual([page, head])
      })
    }
  }

  it('opens one Issue for two failures in a row and notes the success once', async () => {
    const github = new FakeGitHub()
    github.vercel = 'refused'
    github.merge({ 'bun.lock': 'two' })
    await github.run()
    await github.run('schedule')
    expect(github.told()).toHaveLength(1)
    github.vercel = 'online'
    await github.run('schedule')
    await github.run('schedule')
    expect(github.issues).toHaveLength(1)
    expect(github.comments).toHaveLength(1)
    expect(github.comments[0]?.body).toContain('published again')
    expect(github.pushed()).toHaveLength(3)

    // A failure after a success is said on the same Issue.
    github.vercel = 'failed'
    github.merge({ 'bun.lock': 'three' })
    await github.run()
    expect(github.issues).toHaveLength(1)
    expect(github.comments).toHaveLength(2)
    expect(github.comments[1]?.body).toContain('Build failed')
  })

  for (const by of ['Vercel', 'GitHub'] as const) {
    it(`tries a failed start by hand again when ${by} refused a commit the site already shows`, async () => {
      const github = new FakeGitHub()
      if (by === 'Vercel') github.vercel = 'refused'
      else github.refuse = (method, path) => (method === 'POST' && path === 'git/commits' ? [403, 'no'] : undefined)
      expect((await github.run('workflow_dispatch')).ok).toBe(false)
      expect((await github.run('schedule')).ok).toBe(false)
      expect(github.told()).toHaveLength(1)

      github.vercel = 'online'
      github.refuse = null
      expect((await github.run('schedule')).ok).toBe(true)
      const published = github.pushed().length
      await github.run('schedule')
      expect(github.pushed()).toHaveLength(published)
      expect(github.told()).toHaveLength(2)
      expect(github.told()[1]).toContain('published again')
    })
  }

  it('tries again also while the Issue cannot be written, and opens it later', async () => {
    const github = new FakeGitHub()
    github.vercel = 'refused'
    const head = github.merge({ 'bun.lock': 'two' })
    github.refuse = (method, path) => (method === 'POST' && path === 'issues' ? [502, 'bad gateway'] : undefined)
    expect((await github.run()).ok).toBe(false)
    expect((await github.run('schedule')).ok).toBe(false)
    expect(github.pushed()).toEqual([head, head])
    github.refuse = null
    await github.run('schedule')
    expect(github.issues).toHaveLength(1)
  })

  it("keeps Vercel's words inside the code block", async () => {
    const github = new FakeGitHub()
    github.vercel = 'refused'
    github.merge({ 'bun.lock': 'two' })
    const { lines } = await github.run()
    expect(github.issues[0]?.body).toContain('````text\nVercel says: Resource is limited')
    expect(github.issues[0]?.body).toContain('@someone\n````')
    for (const line of lines) expect(line).not.toContain('\n')
  })

  it('names the setting when Vercel made a preview, and the next hourly run finds it right', async () => {
    const github = new FakeGitHub()
    github.vercel = 'preview'
    const head = github.merge({ 'bun.lock': 'two' })
    expect((await github.run()).ok).toBe(false)
    expect(github.issues[0]?.body).toContain('production branch of the Vercel project to `site`')
    github.vercel = 'online'
    expect((await github.run('schedule')).ok).toBe(true)
    await github.run('schedule')
    expect(github.pushed()).toEqual([head, head])
    expect(github.issues).toHaveLength(1)
    expect(github.comments).toHaveLength(1)
  })

  it('tells a commit GitHub refuses with its words, and the next run tries again', async () => {
    const github = new FakeGitHub()
    // Nothing the history would show: only the Issue says a publication is still owed.
    const head = github.merge({ [UNUSED_FILE]: 'export const unused = 2\n' })
    github.refuse = (method, path) =>
      method === 'POST' && path === 'git/commits' ? [403, 'Resource not accessible by integration'] : undefined
    expect((await github.run('workflow_dispatch')).ok).toBe(false)
    expect(github.issues[0]?.body).toContain('Resource not accessible by integration')
    expect(github.issues[0]?.body).toContain("GitHub's words")
    github.refuse = null
    await github.run('schedule')
    await github.run('schedule')
    expect(github.pushed()).toEqual([head])
    expect(github.comments).toHaveLength(1)
  })

  it('notes a publication that Vercel finished after the run gave up, and does not push it again', async () => {
    const github = new FakeGitHub()
    github.vercel = 'silent'
    const head = github.merge({ 'bun.lock': 'two' })
    await github.run()
    github.deployments.push({
      id: 999,
      sha: github.site as string,
      environment: 'Production',
      creator: { login: 'vercel[bot]' },
      statuses: [{ state: 'success' }]
    })
    await github.run('schedule')
    expect(github.pushed()).toEqual([head])
    expect(github.comments).toHaveLength(1)
  })
})

describe('the workflow file', () => {
  let text = ''
  let workflow: any
  beforeAll(() => {
    text = readFileSync(join(ROOT, '.github/workflows/site-publish.yml'), 'utf8')
    workflow = Bun.YAML.parse(text)
  })

  it('starts on a merge, once an hour and by hand, and on nothing else', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['push', 'schedule', 'workflow_dispatch'])
    expect(workflow.on.push).toEqual({ branches: ['main'] })
    expect(workflow.on.schedule).toHaveLength(1)
    expect(workflow.on.schedule[0].cron).toMatch(/^\d+ \* \* \* \*$/)
  })

  it("names no secret but GitHub's token, and holds exactly the four rights", () => {
    expect([...new Set(text.match(/secrets\b[.[]?\w*/g))]).toEqual(['secrets.GITHUB_TOKEN'])
    expect(workflow.permissions).toEqual({})
    expect(Object.keys(workflow.jobs)).toEqual(['publish'])
    expect(workflow.jobs.publish.permissions).toEqual({
      contents: 'write',
      issues: 'write',
      deployments: 'read',
      statuses: 'read'
    })
  })

  it('installs nothing while it holds write rights', () => {
    const runs = workflow.jobs.publish.steps.flatMap((step: any) => step.run ?? [])
    expect(runs).toEqual(['bun scripts/ci/site-publish.ts'])
  })

  it('takes the newest commit with its history, one run at a time, and cancels none', () => {
    const checkout = workflow.jobs.publish.steps.find((step: any) => step.uses?.startsWith('actions/checkout@'))
    expect(checkout.with).toEqual({ ref: 'main', 'fetch-depth': 0, 'persist-credentials': false })
    expect(workflow.concurrency).toEqual({ group: 'site-publish', 'cancel-in-progress': false, queue: 'max' })
  })
})
