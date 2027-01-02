// Starts a preview of the site for a pull request, from `.github/workflows/site-preview.yml`.
//
// Vercel builds `site` (the public site, written by `site-publish.ts`) and `preview/**` only
// (`apps/vinaya-portal/vercel.json`). A preview is a
// commit of this program's own on `preview/<number>`: the content of the pull request's newest
// commit and one more file (`PREVIEW_FILE`), that commit as its parent and its author. A commit
// Vercel already saw on a branch it may not build is ignored on a `preview/` branch, so each
// preview needs a fresh one. The commit's message holds what the next run needs, so no other
// state is kept anywhere.
//
// It talks to GitHub's API with the job's own token, checks out nothing of the pull request and
// ends with code 0 whatever happens: a failure is a warning, never a red pull request.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const PORTAL = 'apps/vinaya-portal'

/** The packages whose screens or texts the site draws: the portal's `@vinaya/*` dependencies. */
export const DRAWN_PACKAGES = [
  'cms',
  'configuration',
  'mission-control',
  'mission-control-reading',
  'statistics',
  'statistics-reading',
  'ui'
]

const VISIBLE_FOLDERS = [
  `${PORTAL}/src/`,
  `${PORTAL}/public/`,
  ...DRAWN_PACKAGES.map((name) => `packages/${name}/src/`)
]

/** The site's build configuration, and the two lists the documentation pages print. */
const VISIBLE_FILES = new Set([
  `${PORTAL}/next.config.ts`,
  `${PORTAL}/package.json`,
  `${PORTAL}/postcss.config.js`,
  `${PORTAL}/tsconfig.json`,
  `${PORTAL}/vercel.json`,
  'harness/processes/vinaya-strict/integration/commands.ts',
  'harness/processes/vinaya-strict/integration/config-reference.ts'
])

/** Tests, fixtures, scripts and notes, wherever they lie. */
const NEVER_VISIBLE = [
  /(^|\/)(__tests__|__fixtures__|__mocks__|fixtures|tests|scripts|\.claude|\.agents)\//,
  /\.(test|spec|fixture)\./,
  /\.sh$/,
  /(^|\/)(AGENTS|CLAUDE|README)\.md$/
]

export function isVisible(path: string): boolean {
  if (path === PREVIEW_FILE) return false
  if (VISIBLE_FILES.has(path)) return true
  return VISIBLE_FOLDERS.some((folder) => path.startsWith(folder)) && !NEVER_VISIBLE.some((rule) => rule.test(path))
}

/**
 * The one file a preview's commit adds, on its `preview/` branch only. Vercel skips a commit that changes nothing of
 * the site, before it asks the ignored-build script; a text of its own in the site's folder makes each one a change.
 */
export const PREVIEW_FILE = `${PORTAL}/src/preview-of-this-commit.txt`

const COMMENT_MARKER = '<!-- vinaya:site-preview'
const COMMENT_AUTHOR = 'github-actions[bot]'
export const VERCEL_AUTHOR = 'vercel[bot]'
const ADDRESS_SHAPE = /^https:\/\/[a-z0-9]+(-[a-z0-9]+)*\.vercel\.app\/?$/
const ASK_EVERY_MS = 15_000
const ASK_FOR_MS = 15 * 60_000
const PAGE = 100
/** GitHub lists no more changed files than this for one pull request. */
const MOST_FILES_LISTED = 3000

export type Deps = {
  env: Record<string, string | undefined>
  /** The payload of the event that started the job. */
  event: {
    action?: string
    pull_request?: { number?: number }
    inputs?: { pull_request?: unknown }
  }
  fetch: (url: string, init: RequestInit) => Promise<Response>
  sleep: (ms: number) => Promise<void>
  now: () => number
  log: (line: string) => void
}

type PullRequest = {
  number: number
  state: string
  draft: boolean
  changed_files: number
  head: { sha: string; repo: { full_name: string } | null }
}

type ChangedFile = { filename: string; status: string; sha: string | null; previous_filename?: string }

type Comment = { id: number; body?: string; user: { login: string } | null }

type Preview = { sha: string; source: string | null; files: string | null }

export type Status = { state: string; description?: string | null; environment_url?: string; target_url?: string }

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One line of a workflow command: a line break would start a second command. */
export function escaped(text: string): string {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

export type Api = <T>(method: string, path: string, body?: unknown) => Promise<T>

/** GitHub's API for one repository, with the job's own token. */
export function githubApi(deps: Pick<Deps, 'env' | 'fetch'>, userAgent: string): Api {
  const repository = deps.env.GITHUB_REPOSITORY
  const token = deps.env.GITHUB_TOKEN
  if (!repository || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN must be set')
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const url = `${deps.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repository}/${path}`
    const response = await deps.fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': userAgent
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000)
    })
    const text = await response.text()
    if (!response.ok) {
      throw new ApiError(response.status, `${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`)
    }
    return (text ? JSON.parse(text) : null) as T
  }
}

/** Vercel's words on the commit's status when it makes no finished deployment of it; else null. */
export async function vercelRefusal(api: Api, sha: string): Promise<string | null> {
  type CommitStatus = Status & { context: string; creator: { login: string } | null }
  const statuses = await api<CommitStatus[]>('GET', `commits/${sha}/statuses?per_page=${PAGE}`)
  const newest = statuses.find((s) => s.creator?.login === VERCEL_AUTHOR && s.context.startsWith('Vercel'))
  if (!newest) return null
  // A skipped deployment has the state `success`, as a finished one has: only its words tell them apart.
  const none = /^(Skipped|Canceled)\b/.test(newest.description ?? '')
  if (!none && !['failure', 'error'].includes(newest.state)) return null
  return `Vercel says: ${newest.description || newest.state}`
}

/**
 * A commit of a job's own on top of `source`: its content and one more file, with its author. GitHub makes the
 * content, so nothing is checked out. The commit is not on any branch yet.
 */
export async function freshCommit(
  api: Api,
  input: { source: string; path: string; content: string; message: string }
): Promise<string> {
  const head = await api<{ tree: { sha: string }; author: { name: string; email: string } }>(
    'GET',
    `git/commits/${input.source}`
  )
  const tree = await api<{ sha: string }>('POST', 'git/trees', {
    base_tree: head.tree.sha,
    tree: [{ path: input.path, mode: '100644', type: 'blob', content: input.content }]
  })
  const { sha } = await api<{ sha: string }>('POST', 'git/commits', {
    message: input.message,
    tree: tree.sha,
    parents: [input.source],
    // No date: the author is kept, the commit is of now.
    author: { name: head.author.name, email: head.author.email }
  })
  return sha
}

/** The visible part of a pull request's changes, one line for each file, sorted. */
export function visibleChanges(files: ChangedFile[]): string[] {
  return files
    .flatMap((file) => {
      const from = file.previous_filename ?? ''
      if (isVisible(file.filename)) return [JSON.stringify([file.filename, file.status, file.sha, from])]
      // Renamed away from the site: the visible file is gone.
      if (file.status === 'renamed' && isVisible(from)) return [JSON.stringify([from, 'removed', null, ''])]
      return []
    })
    .sort()
}

function fingerprint(changes: string[]): string {
  return createHash('sha256').update(changes.join('\n')).digest('hex')
}

function trailer(message: string, name: string): string | null {
  return new RegExp(`^Vinaya-Preview-${name}: ([0-9a-f]+)$`, 'm').exec(message)?.[1] ?? null
}

async function preview(deps: Deps): Promise<void> {
  const { env, event, log } = deps
  const warn = (text: string) => log(`::warning::${escaped(text)}`)
  const repository = env.GITHUB_REPOSITORY
  const api = githubApi(deps, 'site-preview')

  const byHand = env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  const given = String((byHand ? event.inputs?.pull_request : event.pull_request?.number) ?? '').trim()
  if (!/^[1-9]\d*$/.test(given)) throw new Error('no number of a pull request was given')
  const number = Number(given)
  const branch = (n: number) => `heads/preview/${n}`

  /** Every page of a list, or the first `most` entries of it. */
  async function all<T>(path: string, most = Number.POSITIVE_INFINITY): Promise<T[]> {
    const entries: T[] = []
    for (let page = 1; entries.length < most; page++) {
      const next = await api<T[]>('GET', `${path}?per_page=${PAGE}&page=${page}`)
      entries.push(...next)
      if (next.length < PAGE) break
    }
    return entries
  }

  async function removeBranch(n: number): Promise<void> {
    try {
      await api('DELETE', `git/refs/${branch(n)}`)
      log(`Removed preview/${n}.`)
    } catch (error) {
      const missing =
        error instanceof ApiError &&
        (error.status === 404 || (error.status === 422 && error.message.includes('Reference does not exist')))
      if (!missing) throw error
    }
  }

  /** Removes the branches of pull requests closed earlier, whose own run did not. */
  async function sweep(): Promise<void> {
    const refs = await api<{ ref: string }[]>('GET', 'git/matching-refs/heads/preview/')
    for (const { ref } of refs) {
      const other = Number(/^refs\/heads\/preview\/([1-9]\d*)$/.exec(ref)?.[1])
      if (!other || other === number) continue
      try {
        if ((await api<PullRequest>('GET', `pulls/${other}`)).state === 'closed') await removeBranch(other)
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) warn(`preview/${other} stays: ${reason(error)}`)
      }
    }
  }

  /** The preview the branch holds now; null only when there is no branch. */
  async function lastPreview(): Promise<Preview | null> {
    let sha: string
    try {
      sha = (await api<{ object: { sha: string } }>('GET', `git/ref/${branch(number)}`)).object.sha
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
    const { message } = await api<{ message: string }>('GET', `git/commits/${sha}`)
    return { sha, source: trailer(message, 'Source'), files: trailer(message, 'Files') }
  }

  /** The changed files together with the commit they belong to: a push may land between two reads. */
  async function changes(first: PullRequest) {
    let pr = first
    for (let attempt = 0; attempt < 3; attempt++) {
      const files = await all<ChangedFile>(`pulls/${number}/files`, MOST_FILES_LISTED)
      const after = await api<PullRequest>('GET', `pulls/${number}`)
      if (after.head.sha === pr.head.sha) {
        return { head: pr.head.sha, visible: visibleChanges(files), cut: files.length < after.changed_files }
      }
      pr = after
    }
    throw new Error('the pull request changed each time its files were read')
  }

  async function comments(): Promise<Comment[]> {
    const list = await all<Comment>(`issues/${number}/comments`)
    return list.filter((c) => c.user?.login === COMMENT_AUTHOR && c.body?.startsWith(COMMENT_MARKER))
  }

  /** Vercel's address for one commit, asked for until it is there, refused, or too late. */
  async function address(sha: string): Promise<string> {
    const deadline = deps.now() + ASK_FOR_MS
    let unread = ''
    for (;;) {
      let refused: string | null = null
      try {
        const deployments = await api<
          { id: number; sha: string; environment: string; creator: { login: string } | null }[]
        >('GET', `deployments?sha=${sha}&per_page=${PAGE}`)
        for (const deployment of deployments) {
          if (deployment.sha !== sha || deployment.environment !== 'Preview') continue
          if (deployment.creator?.login !== VERCEL_AUTHOR) continue
          const statuses = await api<Status[]>('GET', `deployments/${deployment.id}/statuses?per_page=${PAGE}`)
          const status = statuses.find((s) => ['success', 'failure', 'error'].includes(s.state))
          if (!status) continue
          if (status.state === 'success') {
            const url = status.environment_url || status.target_url || ''
            if (ADDRESS_SHAPE.test(url)) return url
            refused = 'the deployment gave an address that is not one of Vercel'
          } else {
            refused = `Vercel says: ${status.description || status.state}`
          }
          break
        }
        // A deployment Vercel refuses to make leaves only a status on the commit.
        if (refused === null) refused = await commitRefusal(sha)
      } catch (error) {
        unread = ` (the last read failed: ${reason(error)})`
      }
      if (refused !== null) throw new Error(refused)
      if (deps.now() >= deadline) throw new Error(`no address after fifteen minutes${unread}`)
      await deps.sleep(ASK_EVERY_MS)
    }
  }

  async function commitRefusal(sha: string): Promise<string | null> {
    try {
      return await vercelRefusal(api, sha)
    } catch {
      // Where GitHub gives no answer, the deployment alone decides and the next question reads again.
      return null
    }
  }

  /** Waits for the preview's address and puts it into the one comment. */
  async function announce(shown: { sha: string; source: string }): Promise<void> {
    try {
      const url = await address(shown.sha)
      const body = `${COMMENT_MARKER} preview=${shown.sha} -->\n**Preview of the site:** ${url}\n\nIt shows commit ${shown.source}.`
      const [existing] = await comments()
      if (existing) await api('PATCH', `issues/comments/${existing.id}`, { body })
      else await api('POST', `issues/${number}/comments`, { body })
      log(`The preview of ${shown.source} is at ${url}`)
    } catch (error) {
      warn(`The preview of ${shown.source} has no comment: ${reason(error)}`)
    }
  }

  /** A run that started none still writes the comment an earlier run left out. */
  async function finish(last: Preview | null): Promise<void> {
    if (!last?.source) return
    const marker = `${COMMENT_MARKER} preview=${last.sha} -->`
    if ((await comments()).some((c) => c.body?.startsWith(marker))) return
    await announce({ sha: last.sha, source: last.source })
  }

  async function push(source: string, files: string, exists: boolean): Promise<string> {
    const message = [
      `Preview of pull request #${number}`,
      '',
      `Vinaya-Preview-Pull-Request: ${number}`,
      `Vinaya-Preview-Source: ${source}`,
      `Vinaya-Preview-Files: ${files}`,
      // Makes the commit new when the same content is previewed again.
      `Vinaya-Preview-Run: ${env.GITHUB_RUN_ID}.${env.GITHUB_RUN_ATTEMPT}`
    ].join('\n')
    try {
      const sha = await freshCommit(api, {
        source,
        path: PREVIEW_FILE,
        content: `Preview of pull request #${number}, run ${env.GITHUB_RUN_ID}.${env.GITHUB_RUN_ATTEMPT}\n`,
        message
      })
      if (exists) await api('PATCH', `git/refs/${branch(number)}`, { sha, force: true })
      else await api('POST', 'git/refs', { ref: `refs/${branch(number)}`, sha })
      return sha
    } catch (error) {
      if (!(error instanceof ApiError && /workflow/i.test(error.message))) throw error
      // The same kind of commit, made in an index of its own, so the person's files and index stay. Each step
      // needs the one before: a push with an empty commit name would delete the branch.
      const text = `"Preview of pull request ${number}, by hand: $(date) $RANDOM"`
      const command = [
        `git fetch origin pull/${number}/head`,
        `(export GIT_INDEX_FILE="$(git rev-parse --absolute-git-dir)/preview-index"`,
        'git read-tree FETCH_HEAD',
        `blob="$(echo ${text} | git hash-object -w --stdin)"`,
        `git update-index --add --cacheinfo "100644,\${blob},${PREVIEW_FILE}"`,
        'tree="$(git write-tree)"',
        `commit="$(git commit-tree "$tree" -p FETCH_HEAD -m 'Preview of pull request ${number}')"`,
        `git push --force origin "\${commit}:refs/${branch(number)}")`
      ].join(' && ')
      throw new Error(
        `GitHub refuses the job's token a commit that changes a workflow file. A person can push it: ` +
          `${command} (${reason(error)})`
      )
    }
  }

  const pr = await api<PullRequest>('GET', `pulls/${number}`)
  // First of all: the job starts for forks too, with the same rights.
  if (pr.head.repo?.full_name !== repository) {
    const text = `Pull request ${number} comes from a fork and gets no preview.`
    if (byHand) warn(text)
    else log(text)
    return
  }

  try {
    await sweep()
  } catch (error) {
    warn(`Branches of closed pull requests may remain: ${reason(error)}`)
  }

  if (pr.state !== 'open') {
    await removeBranch(number)
    if (byHand) warn(`Pull request ${number} is closed and gets no preview.`)
    return
  }

  const last = await lastPreview()
  if (!byHand && pr.draft) return finish(last)

  const { head, visible, cut } = await changes(pr)
  if (!byHand && visible.length === 0) {
    if (cut) {
      warn(
        `GitHub lists only part of the changed files and none of them is visible. By hand: gh workflow run site-preview.yml -f pull_request=${number}`
      )
    }
    return finish(last)
  }
  const files = fingerprint(visible)
  if (!byHand && last?.files === files) return finish(last)

  const sha = await push(head, files, last !== null)
  log(`Pushed preview/${number} for commit ${head}.`)
  await announce({ sha, source: head })
}

/** Never throws: whatever fails is a warning that says what did not work. */
export async function run(deps: Deps): Promise<void> {
  try {
    await preview(deps)
  } catch (error) {
    deps.log(`::warning::${escaped(`No preview: ${reason(error)}`)}`)
  }
}

if (import.meta.main) {
  try {
    await run({
      env: process.env,
      event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8')),
      fetch,
      sleep: (ms) => Bun.sleep(ms),
      now: Date.now,
      log: (line) => console.log(line)
    })
  } catch (error) {
    console.log(`::warning::${escaped(`No preview: ${reason(error)}`)}`)
  }
}
