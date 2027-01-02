// The preview of the site: which branches Vercel builds, which pull request gets a preview,
// the program over a stand-in for GitHub's API, and the workflow file that starts it.

import { describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { DRAWN_PACKAGES, PREVIEW_FILE, run, visibleChanges } from './site-preview.js'

const ROOT = join(import.meta.dir, '../..')
const REPO = 'owner/site'

const PAGE_FILE = 'apps/vinaya-portal/src/app/(site)/page.tsx'
const HARNESS_FILE = 'harness/processes/vinaya-strict/tools/findings/sentences.ts'

type File = { filename: string; status: string; sha: string; previous_filename?: string }

function file(filename: string, sha = 'b1', status = 'modified', previous?: string): File {
  return { filename, sha, status, ...(previous ? { previous_filename: previous } : {}) }
}

type Pull = { state: string; draft: boolean; head: string; repo: string | null; files: File[] }
type Commit = { tree: string; parents: string[]; author: Record<string, string>; message: string }
type TreeEntry = { path: string; mode: string; type: string; content: string }
type Vercel = 'online' | 'failed' | 'silent' | 'refused' | 'stranger' | 'elsewhere'

class FakeGitHub {
  pulls = new Map<number, Pull>()
  commits = new Map<string, Commit>()
  refs = new Map<string, string>()
  comments: { id: number; issue: number; body: string; user: { login: string } }[] = []
  deployments: { id: number; sha: string; environment: string; creator: { login: string }; statuses: unknown[] }[] = []
  commitStatuses = new Map<string, unknown[]>()
  trees = new Map<string, { base_tree: string; tree: TreeEntry[] }>()
  onSleep: (() => void) | null = null
  onRef: ((sha: string) => void) | null = null
  writes: string[] = []
  vercel: Vercel = 'online'
  refuse: ((method: string, path: string) => [number, string] | undefined) | null = null
  onFiles: (() => void) | null = null
  time = 0
  private runs = 0
  private ids = 0

  open(number: number, files: File[], more: Partial<Pull> = {}): Pull {
    const pull = { state: 'open', draft: false, head: '', repo: REPO, files, ...more }
    this.pulls.set(number, pull)
    this.push(number, files)
    return pull
  }

  /** A new newest commit of the pull request, with this list of changed files. */
  push(number: number, files: File[]): string {
    const sha = `c0de${++this.ids}`
    this.commits.set(sha, {
      tree: `7ee${this.ids}`,
      parents: [],
      author: { name: 'Ada', email: 'ada@example.com', date: '2026-01-01T00:00:00Z' },
      message: 'work'
    })
    Object.assign(this.pulls.get(number) as Pull, { head: sha, files })
    return sha
  }

  async run(number: number, how: 'event' | 'hand' = 'event', action = 'synchronize'): Promise<string[]> {
    const lines: string[] = []
    await run({
      env: {
        GITHUB_REPOSITORY: REPO,
        GITHUB_TOKEN: 'token',
        GITHUB_EVENT_NAME: how === 'hand' ? 'workflow_dispatch' : 'pull_request_target',
        GITHUB_RUN_ID: String(++this.runs),
        GITHUB_RUN_ATTEMPT: '1'
      },
      event: how === 'hand' ? { inputs: { pull_request: String(number) } } : { action, pull_request: { number } },
      fetch: async (url, init) => {
        const method = init.method ?? 'GET'
        const parsed = new URL(url)
        const path = parsed.pathname.replace(`/repos/${REPO}/`, '')
        const refused = this.refuse?.(method, path)
        if (refused) return new Response(refused[1], { status: refused[0] })
        if (method !== 'GET') this.writes.push(`${method} ${path}`)
        const body = init.body ? JSON.parse(init.body as string) : undefined
        const [status, answer] = this.answer(method, path, parsed.searchParams, body)
        return new Response(answer === undefined ? '' : JSON.stringify(answer), { status })
      },
      sleep: async (ms) => {
        this.time += ms
        this.onSleep?.()
      },
      now: () => this.time,
      log: (line) => lines.push(line)
    })
    return lines
  }

  private answer(method: string, path: string, query: URLSearchParams, body: any): [number, unknown] {
    const page = <T>(list: T[]) => {
      const at = (Number(query.get('page') ?? 1) - 1) * 100
      return list.slice(at, at + 100)
    }
    // The first group of the pattern the path matches, and the second.
    let m: RegExpExecArray | null = null
    const is = (pattern: RegExp) => {
      m = pattern.exec(path)
      return m !== null
    }
    const part = (at: number) => (m as RegExpExecArray | null)?.[at] as string
    if (is(/^pulls\/(\d+)(\/files)?$/)) {
      const pull = this.pulls.get(Number(part(1)))
      if (!pull) return [404, { message: 'Not Found' }]
      if (part(2)) {
        const listed = page(pull.files)
        this.onFiles?.()
        return [200, listed]
      }
      return [
        200,
        {
          number: Number(part(1)),
          state: pull.state,
          draft: pull.draft,
          changed_files: pull.files.length,
          head: { sha: pull.head, repo: pull.repo ? { full_name: pull.repo } : null }
        }
      ]
    }
    if (path === 'git/matching-refs/heads/preview/') {
      return [200, [...this.refs.keys()].map((ref) => ({ ref: `refs/${ref}` }))]
    }
    if (is(/^git\/ref\/(.+)$/)) {
      const sha = this.refs.get(part(1))
      return sha ? [200, { object: { sha } }] : [404, { message: 'Not Found' }]
    }
    if (method === 'POST' && path === 'git/trees') {
      const sha = `7ee${++this.ids}`
      this.trees.set(sha, body)
      return [201, { sha }]
    }
    if (method === 'POST' && path === 'git/commits') {
      const sha = `feed${++this.ids}`
      this.commits.set(sha, body)
      return [201, { sha }]
    }
    if (is(/^git\/commits\/(\w+)$/)) {
      const commit = this.commits.get(part(1)) as Commit
      return [200, { tree: { sha: commit.tree }, author: commit.author, message: commit.message }]
    }
    if (method === 'POST' && path === 'git/refs') {
      this.deploy(body.ref.replace('refs/', ''), body.sha)
      return [201, {}]
    }
    if (is(/^git\/refs\/(.+)$/)) {
      if (!this.refs.has(part(1))) return [422, { message: 'Reference does not exist' }]
      if (method === 'DELETE') {
        this.refs.delete(part(1))
        return [204, undefined]
      }
      this.deploy(part(1), body.sha)
      return [200, {}]
    }
    if (path === 'deployments') return [200, this.deployments.filter((d) => d.sha === query.get('sha'))]
    if (is(/^deployments\/(\d+)\/statuses$/)) {
      return [200, this.deployments.find((d) => d.id === Number(part(1)))?.statuses]
    }
    if (is(/^commits\/(\w+)\/statuses$/)) return [200, this.commitStatuses.get(part(1)) ?? []]
    if (is(/^issues\/(\d+)\/comments$/)) {
      const issue = Number(part(1))
      if (method === 'GET') return [200, page(this.comments.filter((c) => c.issue === issue))]
      this.comments.push({ id: ++this.ids, issue, body: body.body, user: { login: 'github-actions[bot]' } })
      return [201, {}]
    }
    if (is(/^issues\/comments\/(\d+)$/)) {
      const comment = this.comments.find((c) => c.id === Number(part(1)))
      if (comment) comment.body = body.body
      return [200, {}]
    }
    return [500, { message: `the stand-in has no answer for ${method} ${path}` }]
  }

  /** What Vercel does when a branch it may build moves. */
  deploy(ref: string, sha: string): void {
    this.refs.set(ref, sha)
    this.onRef?.(sha)
    if (this.vercel === 'silent') return
    if (this.vercel === 'refused') {
      this.commitStatuses.set(sha, [
        {
          context: 'Vercel',
          state: 'failure',
          description: 'Git author must have access to the team',
          creator: { login: 'vercel[bot]' }
        }
      ])
      return
    }
    const url = this.vercel === 'elsewhere' ? 'https://example.com/x' : `https://site-${sha}-team.vercel.app`
    this.deployments.push({
      id: ++this.ids,
      sha,
      environment: 'Preview',
      creator: { login: this.vercel === 'stranger' ? 'someone' : 'vercel[bot]' },
      statuses:
        this.vercel === 'failed'
          ? [{ state: 'failure', description: 'Build failed with 1 error' }]
          : [{ state: 'success', environment_url: url }]
    })
  }

  preview(number: number): Commit | undefined {
    const sha = this.refs.get(`heads/preview/${number}`)
    return sha ? this.commits.get(sha) : undefined
  }

  /** How many previews were pushed. */
  pushed(): number {
    return this.writes.filter((write) => write === 'POST git/commits').length
  }

  /** What the preview's tree changes against the tree it builds on. */
  added(commit: Commit): { base_tree: string; tree: TreeEntry[] } {
    return this.trees.get(commit.tree) as { base_tree: string; tree: TreeEntry[] }
  }

  /** The preview's commit gets this status of Vercel, as the newest one. */
  says(sha: string, state: string, description: string): void {
    const status = { context: 'Vercel', state, description, creator: { login: 'vercel[bot]' } }
    this.commitStatuses.set(sha, [status, ...(this.commitStatuses.get(sha) ?? [])])
  }
}

const warnings = (lines: string[]) => lines.filter((line) => line.startsWith('::warning::'))

describe('which branches Vercel builds', () => {
  const rules: Record<string, boolean> = JSON.parse(readFileSync(join(ROOT, 'apps/vinaya-portal/vercel.json'), 'utf8'))
    .git.deploymentEnabled

  /** Vercel's own reading: one matching rule that is true builds, and so does no matching rule. */
  function builds(branch: string): boolean {
    const matched = Object.entries(rules).filter(([pattern]) => new Bun.Glob(pattern).match(branch))
    return matched.length === 0 || matched.some(([, on]) => on)
  }

  it('builds the branch site and preview branches, and not the default branch or any other', () => {
    expect(['site', 'preview/12'].filter(builds)).toEqual(['site', 'preview/12'])
    expect(['main', 'task/a/1', 'task/issue-5', 'changeset-release/main'].filter(builds)).toEqual([])
  })
})

describe("Vercel's ignored-build script", () => {
  function ignored(ref: string) {
    const folder = mkdtempSync(join(tmpdir(), 'ignore-build-'))
    const calls = join(folder, 'calls')
    writeFileSync(join(folder, 'npx'), `#!/usr/bin/env bash\necho "VERCEL=$VERCEL $*" > '${calls}'\nexit 7\n`)
    chmodSync(join(folder, 'npx'), 0o755)
    const { exitCode } = Bun.spawnSync(['bash', join(ROOT, 'scripts/vercel-ignore-build.sh'), '@vinaya/portal'], {
      env: { ...process.env, PATH: `${folder}${delimiter}${process.env.PATH}`, VERCEL_GIT_COMMIT_REF: ref }
    })
    const asked = existsSync(calls) ? readFileSync(calls, 'utf8').trim() : null
    rmSync(folder, { recursive: true, force: true })
    return { exitCode, asked }
  }

  it('builds a preview branch without asking anything else', () => {
    expect(ignored('preview/12')).toEqual({ exitCode: 1, asked: null })
  })

  it('always builds the branch site, without asking anything else', () => {
    expect(ignored('site')).toEqual({ exitCode: 1, asked: null })
  })

  it('asks the same program as before for any other branch', () => {
    expect(ignored('main')).toEqual({
      exitCode: 7,
      asked: 'VERCEL=1 --yes turbo-ignore@2.11.9 @vinaya/portal --fallback=HEAD^'
    })
  })
})

describe('which pull request gets a preview', () => {
  const visible = [
    PAGE_FILE,
    'apps/vinaya-portal/public/clips/plan-ask.jpg',
    'apps/vinaya-portal/src/content/docs-tree/1.2.3-retrospecting.md',
    'packages/ui/src/components/button.tsx',
    'harness/processes/vinaya-strict/integration/commands.ts',
    'harness/processes/vinaya-strict/integration/config-reference.ts',
    'apps/vinaya-portal/next.config.ts'
  ]

  for (const path of visible) {
    it(`pushes one fresh commit of its own for ${path}`, async () => {
      const github = new FakeGitHub()
      const head = github.open(12, [file(path)]).head
      await github.run(12)
      const commit = github.preview(12) as Commit
      expect(github.pushed()).toBe(1)
      expect([...github.refs.keys()]).toEqual(['heads/preview/12'])
      expect(github.refs.get('heads/preview/12')).not.toBe(head)
      expect(github.added(commit).base_tree).toBe((github.commits.get(head) as Commit).tree)
      expect(github.added(commit).tree).toEqual([
        { path: PREVIEW_FILE, mode: '100644', type: 'blob', content: expect.any(String) }
      ])
      expect(PREVIEW_FILE).toStartWith('apps/vinaya-portal/src/')
      expect(commit.parents).toEqual([head])
      expect(commit.author).toEqual({ name: 'Ada', email: 'ada@example.com' })
      expect(commit.message).toContain('Vinaya-Preview-Pull-Request: 12')
      expect(commit.message).toContain(`Vinaya-Preview-Source: ${head}`)
    })
  }

  const unseen = [
    HARNESS_FILE,
    'harness/kernel/log/redact.ts',
    'apps/vinaya-portal/src/lib/live/status.test.ts',
    'packages/cms/src/utils/theme-corpus.fixture.json',
    'apps/vinaya-portal/scripts/publish-evals.ts',
    'apps/vinaya-portal/AGENTS.md',
    'packages/ui/CLAUDE.md',
    'packages/log-sdk/src/index.ts',
    'bun.lock'
  ]

  for (const path of unseen) {
    it(`gives none for ${path}`, async () => {
      const github = new FakeGitHub()
      github.open(12, [file(path)])
      expect(warnings(await github.run(12))).toEqual([])
      expect(github.writes).toEqual([])
    })
  }

  it('finds a visible file on the second page of the list', async () => {
    const github = new FakeGitHub()
    const others = Array.from({ length: 100 }, (_, i) => file(`harness/kernel/file-${i}.ts`))
    github.open(12, [...others, file(PAGE_FILE)])
    await github.run(12)
    expect(github.pushed()).toBe(1)
  })

  it('gives a draft none', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)], { draft: true })
    await github.run(12)
    expect(github.writes).toEqual([])
  })

  it('takes the commit that the list of files belongs to when a push lands between the reads', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)])
    let newer = ''
    github.onFiles = () => {
      github.onFiles = null
      newer = github.push(12, [file(PAGE_FILE, 'b2')])
    }
    await github.run(12)
    expect(github.preview(12)?.parents).toEqual([newer])
  })

  it('does not track the file a preview adds', () => {
    const { stdout, exitCode } = Bun.spawnSync(['git', 'ls-files', '--', PREVIEW_FILE], { cwd: ROOT })
    expect(exitCode).toBe(0)
    expect(stdout.toString()).toBe('')
  })

  it('lists the same visible changes with and without the file a preview adds', () => {
    const files = [file(PAGE_FILE)]
    expect(visibleChanges([...files, file(PREVIEW_FILE, 'b9', 'added')])).toEqual(visibleChanges(files))
    expect(visibleChanges([file(PREVIEW_FILE, 'b9', 'added')])).toEqual([])
  })

  it('draws the same packages as the site depends on', () => {
    const { dependencies } = JSON.parse(readFileSync(join(ROOT, 'apps/vinaya-portal/package.json'), 'utf8'))
    const own = Object.keys(dependencies).filter((name) => name.startsWith('@vinaya/'))
    expect(DRAWN_PACKAGES).toEqual(own.map((name) => name.slice('@vinaya/'.length)).sort())
  })
})

describe('a later push', () => {
  const OTHER = 'packages/ui/src/components/button.tsx'

  async function previewed(files: File[]) {
    const github = new FakeGitHub()
    github.open(12, files)
    await github.run(12)
    return github
  }

  it('gives no second preview when only a harness file changes', async () => {
    const github = await previewed([file(PAGE_FILE)])
    github.push(12, [file(PAGE_FILE), file(HARNESS_FILE)])
    await github.run(12)
    expect(github.pushed()).toBe(1)
  })

  it('gives none when it only brings in main, which leaves the list as it was', async () => {
    const github = await previewed([file(PAGE_FILE), file(OTHER)])
    github.push(12, [file(OTHER), file(PAGE_FILE)])
    await github.run(12)
    expect(github.pushed()).toBe(1)
  })

  it('gives one for a changed visible file and for a renamed one', async () => {
    const github = await previewed([file(PAGE_FILE)])
    github.push(12, [file(PAGE_FILE, 'b2')])
    await github.run(12)
    expect(github.pushed()).toBe(2)
    github.push(12, [file('apps/vinaya-portal/src/app/new.tsx', 'b2', 'renamed', PAGE_FILE)])
    await github.run(12)
    expect(github.pushed()).toBe(3)
  })

  it('gives one when a visible file is renamed away from the site', async () => {
    const github = await previewed([file(PAGE_FILE), file(OTHER)])
    github.push(12, [file(PAGE_FILE), file('harness/button.tsx', 'b1', 'renamed', OTHER)])
    await github.run(12)
    expect(github.pushed()).toBe(2)
  })

  it('gives one when one of two visible files is taken back', async () => {
    const github = await previewed([file(PAGE_FILE), file(OTHER)])
    github.push(12, [file(PAGE_FILE)])
    await github.run(12)
    expect(github.pushed()).toBe(2)
  })

  it('gives none when the last visible file is taken back, and keeps the branch', async () => {
    const github = await previewed([file(PAGE_FILE)])
    const kept = github.refs.get('heads/preview/12') as string
    github.push(12, [file(HARNESS_FILE)])
    await github.run(12)
    expect(github.pushed()).toBe(1)
    expect(github.refs.get('heads/preview/12')).toBe(kept)
  })
})

describe('a start by hand', () => {
  it('previews a draft and a pull request without a visible file', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)], { draft: true })
    github.open(13, [file(HARNESS_FILE)])
    await github.run(12, 'hand')
    await github.run(13, 'hand')
    expect([...github.refs.keys()]).toEqual(['heads/preview/12', 'heads/preview/13'])
  })

  it('previews a commit that already has a preview with another fresh commit', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)])
    await github.run(12)
    const first = github.preview(12) as Commit
    await github.run(12, 'hand')
    const second = github.preview(12) as Commit
    expect(github.pushed()).toBe(2)
    expect(second.parents).toEqual(first.parents)
    expect(second.message).not.toBe(first.message)
    expect(github.added(second).base_tree).toBe(github.added(first).base_tree)
    expect(github.added(second).tree[0]?.content).not.toBe(github.added(first).tree[0]?.content)
  })
})

describe('the comment with the address', () => {
  it('is made once with the address and the commit, and changed by the next preview', async () => {
    const github = new FakeGitHub()
    const head = github.open(12, [file(PAGE_FILE)]).head
    await github.run(12)
    expect(github.comments).toHaveLength(1)
    expect(github.comments[0]?.body).toContain(`https://site-${github.refs.get('heads/preview/12')}-team.vercel.app`)
    expect(github.comments[0]?.body).toContain(head)
    const next = github.push(12, [file(PAGE_FILE, 'b2')])
    await github.run(12)
    expect(github.comments).toHaveLength(1)
    expect(github.comments[0]?.body).toContain(next)
  })

  it('is written by the next run when a preview has none', async () => {
    const github = new FakeGitHub()
    const head = github.open(12, [file(PAGE_FILE)]).head
    github.refuse = (method, path) => (method === 'POST' && path === 'issues/12/comments' ? [500, 'no'] : undefined)
    expect(warnings(await github.run(12))).toHaveLength(1)
    github.refuse = null
    github.push(12, [file(PAGE_FILE), file(HARNESS_FILE)])
    await github.run(12)
    expect(github.pushed()).toBe(1)
    expect(github.comments).toHaveLength(1)
    expect(github.comments[0]?.body).toContain(head)
    const writes = github.writes.length
    await github.run(12)
    expect(github.writes).toHaveLength(writes)
  })

  const unwritten: [Vercel, string][] = [
    ['stranger', 'no address after fifteen minutes'],
    ['elsewhere', 'not one of Vercel'],
    ['failed', 'Build failed with 1 error'],
    ['refused', 'Git author must have access to the team'],
    ['silent', 'no address after fifteen minutes']
  ]

  for (const [vercel, words] of unwritten) {
    it(`is not written when the deployment is ${vercel}, and the warning says why`, async () => {
      const github = new FakeGitHub()
      github.vercel = vercel
      github.open(12, [file(PAGE_FILE)])
      const said = warnings(await github.run(12))
      expect(said).toHaveLength(1)
      expect(said[0]).toContain(words)
      expect(github.comments).toEqual([])
      expect(github.time).toBeLessThanOrEqual(15 * 60_000)
    })
  }

  for (const words of ['Skipped - Not affected', 'Canceled by Ignored Build Step']) {
    it(`ends the wait at once when Vercel says "${words}" with the state success`, async () => {
      const github = new FakeGitHub()
      github.vercel = 'silent'
      github.open(12, [file(PAGE_FILE)])
      github.onRef = (sha) => github.says(sha, 'success', words)
      const said = warnings(await github.run(12))
      expect(said).toHaveLength(1)
      expect(said[0]).toContain(`Vercel says: ${words}`)
      expect(github.comments).toEqual([])
      expect(github.time).toBe(0)
    })
  }

  for (const [state, words] of [
    ['success', 'Deployment has completed'],
    ['pending', 'Vercel is deploying your app']
  ] as const) {
    it(`waits for the address while Vercel says "${words}"`, async () => {
      const github = new FakeGitHub()
      github.vercel = 'silent'
      github.open(12, [file(PAGE_FILE)])
      let pushed = ''
      github.onRef = (sha) => {
        pushed = sha
        github.says(sha, state, words)
      }
      github.onSleep = () => {
        if (github.time !== 30_000) return
        github.vercel = 'online'
        github.deploy('heads/preview/12', pushed)
      }
      expect(warnings(await github.run(12))).toEqual([])
      expect(github.time).toBe(30_000)
      expect(github.comments[0]?.body).toContain(`https://site-${pushed}-team.vercel.app`)
    })
  }

  it('asks again after a read of the deployments that got no answer', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)])
    let failures = 2
    github.refuse = (_, path) => (path === 'deployments' && failures-- > 0 ? [502, 'bad gateway'] : undefined)
    expect(warnings(await github.run(12))).toEqual([])
    expect(github.comments).toHaveLength(1)
    expect(github.time).toBe(30_000)
  })
})

describe('the limits of the job', () => {
  it('gives a fork nothing, also by hand', async () => {
    for (const repo of ['someone/site', null]) {
      const github = new FakeGitHub()
      github.open(12, [file(PAGE_FILE)], { repo })
      await github.run(12)
      expect(warnings(await github.run(12, 'hand'))[0]).toContain('fork')
      expect(github.writes).toEqual([])
    }
  })

  it('warns with the cause when a write is refused', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)])
    github.refuse = (method) => (method === 'POST' ? [403, 'Resource not accessible by integration'] : undefined)
    const said = warnings(await github.run(12))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('Resource not accessible by integration')
  })

  it('says what a person can do when GitHub refuses a change of a workflow file', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)])
    github.refuse = (method, path) =>
      method === 'POST' && path === 'git/refs' ? [422, 'refusing to create or update workflow'] : undefined
    const said = warnings(await github.run(12))
    expect(said[0]).toContain('git push --force origin')
    expect(said[0]).toContain('refs/heads/preview/12')
  })

  it("the warning's command pushes one commit with only the added file, and leaves the person's work", async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)])
    github.refuse = (method, path) =>
      method === 'POST' && path === 'git/refs' ? [422, 'refusing to create or update workflow'] : undefined
    const said = warnings(await github.run(12))[0] as string
    const command = /A person can push it: (.*) \(POST git\/refs answered/.exec(said)?.[1] as string

    const folder = mkdtempSync(join(tmpdir(), 'preview-by-hand-'))
    const work = join(folder, 'work')
    const env = {
      PATH: process.env.PATH,
      HOME: folder,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Ada',
      GIT_AUTHOR_EMAIL: 'ada@example.com',
      GIT_COMMITTER_NAME: 'Ada',
      GIT_COMMITTER_EMAIL: 'ada@example.com'
    }
    const git = (cwd: string, ...args: string[]) => {
      const done = Bun.spawnSync(['git', ...args], { cwd, env })
      expect(done.stderr.toString()).not.toContain('fatal')
      expect(done.exitCode).toBe(0)
      return done.stdout.toString()
    }
    try {
      git(folder, 'init', '--quiet', '--bare', 'remote.git')
      git(folder, 'init', '--quiet', 'work')
      writeFileSync(join(work, 'page'), 'theirs')
      git(work, 'add', 'page')
      git(work, 'commit', '--quiet', '-m', 'work')
      git(work, 'remote', 'add', 'origin', join(folder, 'remote.git'))
      git(work, 'push', '--quiet', 'origin', 'HEAD:refs/pull/12/head')
      const head = git(work, 'rev-parse', 'HEAD').trim()
      writeFileSync(join(work, 'page'), 'staged')
      git(work, 'add', 'page')
      writeFileSync(join(work, 'page'), 'unstaged')
      const before = [git(work, 'status', '--porcelain'), git(work, 'ls-files', '--stage')]

      const pushed: string[] = []
      for (const shell of ['bash', ...(Bun.which('zsh') ? ['zsh'] : [])]) {
        const done = Bun.spawnSync([shell, '-c', command], { cwd: work, env })
        // Both together, so a failure shows what the shell said.
        expect({ code: done.exitCode, said: done.stderr.toString() }).toMatchObject({ code: 0 })
        const sha = git(join(folder, 'remote.git'), 'rev-parse', 'refs/heads/preview/12').trim()
        const remote = (...args: string[]) => git(join(folder, 'remote.git'), ...args).trim()
        expect(remote('rev-parse', `${sha}^@`)).toBe(head)
        expect(remote('diff-tree', '-r', '--no-commit-id', '--name-status', sha)).toBe(`A\t${PREVIEW_FILE}`)
        expect(remote('log', '-1', '--format=%s', sha)).toBe('Preview of pull request 12')
        pushed.push(remote('show', `${sha}:${PREVIEW_FILE}`))
      }
      expect(new Set(pushed).size).toBe(pushed.length)
      expect([git(work, 'status', '--porcelain'), git(work, 'ls-files', '--stage')]).toEqual(before)
      expect(readFileSync(join(work, 'page'), 'utf8')).toBe('unstaged')
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('warns with the cause when the list of files cannot be read, and takes it for no answer', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)])
    github.refuse = (_, path) => (path.endsWith('/files') ? [500, 'unreadable\n::error::x'] : undefined)
    const said = warnings(await github.run(12))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('GET pulls/12/files')
    expect(said[0]).not.toContain('\n')
    expect(github.writes).toEqual([])
  })

  it('ends with code 0 and a warning when it is started as a program without an event', () => {
    const { exitCode, stdout } = Bun.spawnSync([process.execPath, join(ROOT, 'scripts/ci/site-preview.ts')], {
      env: { PATH: process.env.PATH }
    })
    expect(exitCode).toBe(0)
    expect(stdout.toString()).toStartWith('::warning::No preview:')
  })

  describe('the workflow file', () => {
    const text = readFileSync(join(ROOT, '.github/workflows/site-preview.yml'), 'utf8')
    const workflow = Bun.YAML.parse(text) as any
    const job = workflow.jobs.preview
    const steps: any[] = job.steps

    it('starts on pull_request_target and by hand, and on nothing else', () => {
      expect(Object.keys(workflow.on).sort()).toEqual(['pull_request_target', 'workflow_dispatch'])
      expect(workflow.on.pull_request_target.types).toContain('closed')
      expect(Object.keys(workflow.jobs)).toEqual(['preview'])
    })

    it('checks out the default branch without kept credentials', () => {
      const checkouts = steps.filter((step) => step.uses?.startsWith('actions/checkout@'))
      expect(checkouts.map((step) => step.with)).toEqual([{ ref: 'main', 'persist-credentials': false }])
    })

    it("names no secret but GitHub's token, and holds exactly the four rights", () => {
      expect([...new Set(text.match(/secrets\b[.[]?\w*/g))]).toEqual(['secrets.GITHUB_TOKEN'])
      expect(workflow.permissions).toEqual({})
      expect(job.permissions).toEqual({
        contents: 'write',
        'pull-requests': 'write',
        deployments: 'read',
        statuses: 'read'
      })
      expect(steps.filter((step) => step.env).map((step) => step.run)).toEqual(['bun scripts/ci/site-preview.ts'])
    })

    it('puts no value into a run text, and lets no failing step turn the job red', () => {
      for (const step of steps) {
        expect(step.run ?? '').not.toContain('${{')
        expect(step['continue-on-error']).toBe(true)
      }
    })

    it('runs one at a time for each pull request and cancels none', () => {
      expect(workflow.concurrency['cancel-in-progress']).toBe(false)
      expect(workflow.concurrency.group).toContain('pull_request.number || inputs.pull_request')
    })
  })
})

describe('the branch of a closed pull request', () => {
  it('is removed when the pull request is closed', async () => {
    const github = new FakeGitHub()
    const pull = github.open(12, [file(PAGE_FILE)])
    await github.run(12)
    pull.state = 'closed'
    await github.run(12, 'event', 'closed')
    expect([...github.refs.keys()]).toEqual([])
  })

  it('is removed by the next run of another pull request, and an open one stays', async () => {
    const github = new FakeGitHub()
    const first = github.open(12, [file(PAGE_FILE)])
    github.open(13, [file(PAGE_FILE)])
    await github.run(12)
    await github.run(13)
    first.state = 'closed'
    github.open(14, [file(HARNESS_FILE)])
    await github.run(14)
    expect([...github.refs.keys()]).toEqual(['heads/preview/13'])
  })

  it('may be missing already', async () => {
    const github = new FakeGitHub()
    github.open(12, [file(PAGE_FILE)], { state: 'closed' })
    expect(warnings(await github.run(12, 'event', 'closed'))).toEqual([])
  })
})
