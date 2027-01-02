import { execFile, execFileSync } from 'node:child_process'
import { forgeSnapshotDir, snapshotBody, snapshotComments } from './forge-snapshot'

/**
 * The one reader of an Issue's or pull request's body and comments. Those
 * are the forge reads that grow without bound, and `execFileSync`'s own
 * default `maxBuffer` (1 MiB) made each hand-rolled `gh issue view --json
 * comments` throw a raw `ENOBUFS` once an Issue's comments passed it.
 *
 * Comments are paged through the REST listing (`per_page` pages, in order,
 * each exactly once) instead of one aggregate view; the whole read is held
 * under `FORGE_READ_CEILING_BYTES`, and a response above it is a
 * `ForgeReadOversizeError` every caller reports the same way.
 *
 * In CI, when the step that runs checks carries the forge snapshot
 * (`forge-snapshot.ts`), a body or comment read of the pull request or the
 * task Issue it closes is served from that snapshot instead of the forge;
 * every other number, and every run outside CI, reads live exactly as before.
 *
 * A caller may name the repository to read (`ForgeReadContext`). Without one a
 * read goes to the checkout's own repository, as it always has. With one, every
 * request names that repository, so a placeholder can never resolve to another
 * one, and the CI snapshot serves the read only when it was taken from that
 * same repository.
 */

/** The declared ceiling, in bytes, on everything one forge read buffers. */
export const FORGE_READ_CEILING_BYTES = 64 * 1024 * 1024

const PAGE_SIZE = 100

/** An Issue or pull request comment, in the shape `gh issue view --json comments` returns. */
export type ForgeComment = { body: string; url: string; author: { login: string } | null; createdAt?: string }

/**
 * Which repository a read is for. `repository` is `owner/name`; `env` is the
 * environment the snapshot rule reads (the process's own by default).
 */
export type ForgeReadContext = { repository?: string; env?: NodeJS.ProcessEnv }

/** `owner/name` with surrounding space removed, or `null` when the text is not that shape. */
export function normalizeRepository(value: string | undefined): string | null {
  const text = value?.trim() ?? ''
  const match = /^([A-Za-z0-9_][A-Za-z0-9_.-]*)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)$/.exec(text)
  if (!match) return null
  // A segment of dots only would walk out of `repos/<owner>/<name>`.
  return /^\.+$/.test(match[1] as string) || /^\.+$/.test(match[2] as string) ? null : text
}

/** The same request with its default-repository placeholders pointing at `repository`. */
function scopeArgs(args: string[], repository: string): string[] {
  const scoped = args.map((arg) => arg.replaceAll('{owner}/{repo}', repository))
  return scoped[0] === 'issue' ? [...scoped, '--repo', repository] : scoped
}

/** A runner that sends every request to `repository`; the runner itself when none is named. */
function scopedRunner<T extends string | Promise<string>>(
  runner: (args: string[], maxBuffer: number) => T,
  repository: string | undefined
): (args: string[], maxBuffer: number) => T {
  if (repository === undefined) return runner
  return (args, maxBuffer) => runner(scopeArgs(args, repository), maxBuffer)
}

/**
 * Whether the CI snapshot may answer a read for this context. With no
 * repository named, or no snapshot configured, nothing changes. With one, the
 * snapshot answers only when the run's own repository (`GITHUB_REPOSITORY`) is
 * that repository; a snapshot whose repository is unknown is an error, never a
 * guess, and a different repository reads live.
 */
function snapshotApplies(context: ForgeReadContext): boolean {
  if (context.repository === undefined) return true
  const env = context.env ?? process.env
  if (forgeSnapshotDir(env) === null) return true
  const own = normalizeRepository(env.GITHUB_REPOSITORY)
  if (own === null) {
    throw new Error(
      'the forge snapshot is configured but GITHUB_REPOSITORY does not name its repository as owner/name, so it cannot be matched to the repository this read is for.'
    )
  }
  return own.toLowerCase() === context.repository.toLowerCase()
}

/** Runs `gh` with the given args and returns stdout; the seam tests replace. */
export type ForgeRunner = (args: string[], maxBuffer: number) => string

export const ghRunner: ForgeRunner = (args, maxBuffer) =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer })

/** `signal` aborts at the request's deadline, so an injected runner can stop the request it started. */
export type AsyncForgeRunner = (args: string[], maxBuffer: number, signal?: AbortSignal) => string | Promise<string>

/** Run gh for a selected checkout and host, with optional cancellation of the whole read. */
export function ghRunnerIn(
  options: { cwd?: string; host?: string; signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {}
): AsyncForgeRunner {
  return (args, maxBuffer, requestSignal) =>
    new Promise<string>((resolve, reject) => {
      const { cwd, host, signal, env } = options
      const child = execFile(
        'gh',
        host === undefined ? args : [...args, '--hostname', host],
        {
          cwd,
          ...(env ? { env } : {}),
          encoding: 'utf8',
          killSignal: 'SIGKILL',
          maxBuffer,
          signal: signal && requestSignal ? AbortSignal.any([signal, requestSignal]) : (signal ?? requestSignal)
        },
        (err, stdout, stderr) => {
          if (err) reject(Object.assign(err, { stdout, stderr }))
          else resolve(stdout)
        }
      )
      child.stdin?.end()
    })
}

/** Give the real child and injected runners the same per-request deadline. */
export function timedGhRunner(timeoutMs: number, runner: AsyncForgeRunner = ghRunnerIn()): AsyncForgeRunner {
  return async (args, maxBuffer) => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`gh timed out after ${timeoutMs} ms`))
        abort.abort()
      }, timeoutMs)
    })
    try {
      const output = runner(args, maxBuffer, abort.signal)
      return await Promise.race([output, deadline])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Whether the code host grants this login write access to the repository. */
export async function hasRepositoryWriteAccess(repository: string, login: string): Promise<boolean> {
  const gh = timedGhRunner(20_000)
  const path = `repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`
  const output = await gh(['api', path], 1024 * 1024)
  const { permission } = JSON.parse(output) as { permission?: string }
  if (permission === 'admin' || permission === 'maintain' || permission === 'write') return true
  if (permission === 'triage' || permission === 'read' || permission === 'none') return false
  throw new Error(`GitHub returned no recognized repository permission for ${login}`)
}

/** A forge response larger than the ceiling — names the subject, the ceiling and the observed size. */
export class ForgeReadOversizeError extends Error {
  readonly subject: string
  readonly ceilingBytes: number
  readonly observedBytes: number
  constructor(
    subject: string,
    observedBytes: number,
    atLeast = false,
    ceilingBytes: number = FORGE_READ_CEILING_BYTES
  ) {
    super(
      `The forge response for ${subject} is ${atLeast ? 'at least ' : ''}${observedBytes} bytes, above the ${ceilingBytes}-byte read ceiling (FORGE_READ_CEILING_BYTES) — refusing rather than buffering it.`
    )
    this.name = 'ForgeReadOversizeError'
    this.subject = subject
    this.ceilingBytes = ceilingBytes
    this.observedBytes = observedBytes
  }
}

export function isForgeReadOversize(err: unknown): err is ForgeReadOversizeError {
  return err instanceof ForgeReadOversizeError
}

function isBufferOverflow(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'ENOBUFS'
}

/** Runs one `gh` read with what is left of the ceiling as its buffer; a larger response is a `ForgeReadOversizeError`. */
export function runBounded(runner: ForgeRunner, args: string[], subject: string, usedBytes: number): string {
  const remaining = FORGE_READ_CEILING_BYTES - usedBytes
  let out: string
  try {
    out = runner(args, remaining)
  } catch (err) {
    // A spawn buffer overflow means the output passed what was left of the ceiling.
    if (isBufferOverflow(err)) throw new ForgeReadOversizeError(subject, FORGE_READ_CEILING_BYTES + 1, true)
    throw err
  }
  return checkReadSize(out, subject, usedBytes)
}

function checkReadSize(out: string, subject: string, usedBytes: number): string {
  const size = Buffer.byteLength(out, 'utf8')
  if (usedBytes + size > FORGE_READ_CEILING_BYTES) throw new ForgeReadOversizeError(subject, usedBytes + size)
  return out
}

/** Room in a runner's buffer for the headers `gh api --include` prints; they are no part of the read ceiling. */
export const FORGE_RESPONSE_HEADER_ALLOWANCE_BYTES = 64 * 1024

/** `runBounded` for an asynchronous runner. With `--include`, only the body counts against the ceiling. */
export async function runBoundedAsync(
  runner: AsyncForgeRunner,
  args: string[],
  subject: string,
  usedBytes: number
): Promise<string> {
  const headers = args.includes('--include')
  const allowance = headers ? FORGE_RESPONSE_HEADER_ALLOWANCE_BYTES : 0
  let out: string
  try {
    out = await runner(args, FORGE_READ_CEILING_BYTES - usedBytes + allowance)
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (isBufferOverflow(err) || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new ForgeReadOversizeError(subject, FORGE_READ_CEILING_BYTES + 1, true)
    }
    throw err
  }
  checkReadSize(headers ? forgeResponseBody(out) : out, subject, usedBytes)
  return out
}

/** Separate `gh api --include` headers from the JSON, accepting bare JSON from scripted runners. */
export function forgeResponseBody(stdout: string): string {
  return stdout.replace(/^HTTP\/[^\n]*\r?\n[\s\S]*?\r?\n\r?\n/, '')
}

/** One row of the REST comment listing — the fields the readers below map from. */
export type RestComment = {
  id?: number
  body?: string | null
  html_url?: string
  created_at?: string
  user?: { login?: string; type?: string } | null
}

function restCommentArgs(number: number, page: number): string[] {
  return ['api', `repos/{owner}/{repo}/issues/${number}/comments?per_page=${PAGE_SIZE}&page=${page}`]
}

function toForgeComment(row: RestComment, includeTime = false): ForgeComment {
  return {
    body: row.body ?? '',
    url: row.html_url ?? '',
    author: row.user?.login ? { login: row.user.login } : null,
    ...(includeTime && row.created_at !== undefined ? { createdAt: row.created_at } : {})
  }
}

/**
 * Every REST comment row on an Issue or pull request, in order, each once —
 * paged through the REST listing under the read ceiling. `number` is already
 * resolved: this never reads the snapshot and never takes a ref.
 */
export function readRestCommentRows(
  number: number,
  subjectLabel = `Issue ${number}`,
  runner: ForgeRunner = ghRunner,
  context: ForgeReadContext = {}
): RestComment[] {
  const send = scopedRunner(runner, context.repository)
  const rows: RestComment[] = []
  let used = 0
  for (let page = 1; ; page++) {
    const out = runBounded(send, restCommentArgs(number, page), subjectLabel, used)
    used += Buffer.byteLength(out, 'utf8')
    const pageRows = JSON.parse(out) as RestComment[]
    rows.push(...pageRows)
    if (pageRows.length < PAGE_SIZE) return rows
  }
}

/** Every comment on an Issue or pull request, in order, each once. `issue` is a number or any ref `gh issue view` accepts. */
export function readIssueComments(
  issue: number | string,
  subjectLabel = `Issue ${issue}`,
  runner: ForgeRunner = ghRunner,
  context: ForgeReadContext = {}
): ForgeComment[] {
  const send = scopedRunner(runner, context.repository)
  const number = resolveNumber(issue, subjectLabel, send)
  const fromSnapshot = snapshotApplies(context) ? snapshotComments(number, context.env) : null
  if (fromSnapshot !== null) return fromSnapshot.map(({ body, url, author }) => ({ body, url, author }))
  return readRestCommentRows(number, subjectLabel, send).map((row) => toForgeComment(row))
}

/** The numeric async read can select a live reader after checking the snapshot. */
export async function readIssueCommentsAsync(
  number: number,
  subject: string,
  runner: AsyncForgeRunner,
  context: ForgeReadContext,
  readLive: (rest: () => Promise<ForgeComment[]>) => Promise<ForgeComment[]>
): Promise<ForgeComment[]> {
  const fromSnapshot = snapshotApplies(context) ? snapshotComments(number, context.env) : null
  if (fromSnapshot?.every((comment) => comment.createdAt && Number.isFinite(Date.parse(comment.createdAt)))) {
    return fromSnapshot
  }
  return readLive(async () => {
    const send = scopedRunner(runner, context.repository)
    const comments: ForgeComment[] = []
    let used = 0
    for (let page = 1; ; page++) {
      const out = await runBoundedAsync(send, [...restCommentArgs(number, page), '--include'], subject, used)
      const body = forgeResponseBody(out)
      used += Buffer.byteLength(body, 'utf8')
      const rows = JSON.parse(body) as RestComment[]
      comments.push(...rows.map((row) => toForgeComment(row, true)))
      if (rows.length < PAGE_SIZE) return comments
    }
  })
}

/** The captured body, or `null` when this repository and number must read live. */
export function readIssueBodyFromSnapshot(number: number, context: ForgeReadContext): string | null {
  return snapshotApplies(context) ? snapshotBody(number, context.env) : null
}

/** An Issue's or pull request's body. */
export function readIssueBody(
  issue: number | string,
  subjectLabel = `Issue ${issue}`,
  runner: ForgeRunner = ghRunner,
  context: ForgeReadContext = {}
): string {
  const send = scopedRunner(runner, context.repository)
  if (forgeSnapshotDir(context.env) !== null && snapshotApplies(context)) {
    const fromSnapshot = snapshotBody(resolveNumber(issue, subjectLabel, send), context.env)
    if (fromSnapshot !== null) return fromSnapshot
  }
  const out = runBounded(send, ['issue', 'view', String(issue), '--json', 'body'], subjectLabel, 0)
  return (JSON.parse(out) as { body?: string | null }).body ?? ''
}

/** Small scalar fields of an Issue (`number`, `title`, `labels`) through the same bounded buffer. */
export function readIssueFields<T extends object>(
  issue: number | string,
  fields: string,
  subjectLabel = `Issue ${issue}`,
  runner: ForgeRunner = ghRunner
): T {
  return JSON.parse(runBounded(runner, ['issue', 'view', String(issue), '--json', fields], subjectLabel, 0)) as T
}

function resolveNumber(issue: number | string, subjectLabel: string, runner: ForgeRunner): number {
  if (typeof issue === 'number') return issue
  if (/^\d+$/.test(issue)) return Number(issue)
  return readIssueFields<{ number: number }>(issue, 'number', subjectLabel, runner).number
}

export const issueTitleReadFailure = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown } | null)?.stderr
  if (typeof stderr === 'string' && stderr.trim() !== '') return stderr.trim()
  return error instanceof Error ? error.message : String(error)
}

// --- numbers that are no Issue ------------------------------------------------------

/**
 * The numbers the code host answered are no Issue: a mistyped edge, or the number of a pull request. The one reader
 * of that answer. Any other failure names none.
 */
export function numbersThatAreNoIssue(error: unknown): number[] {
  const message = error instanceof Error ? error.message : String(error)
  const named = [...message.matchAll(/Could not resolve to an Issue with the number of (\d+)/g)]
  return [...new Set(named.map((m) => Number(m[1])))]
}

/** The largest number the code host's query takes; a larger one is no Issue of any repository. */
const LARGEST_NUMBER = 2_147_483_647

export type IssueReading = {
  /** The title of each asked number that is an Issue. */
  titles: Map<number, string>
  /** The asked numbers the code host answered are no Issue. */
  missing: number[]
  /** Why the other asked numbers got no answer; `null` when every number has one. */
  failure: string | null
}

/**
 * Ask the code host, in one request, for the Issue of each number. It asks for the Issue itself: `gh issue view`
 * answers for a pull request too and cannot tell the two apart.
 */
export async function readIssueTitles(
  numbers: readonly number[],
  gh: (args: string[]) => string | Promise<string>,
  target: { owner: string; repo: string; host?: string }
): Promise<IssueReading> {
  const titles = new Map<number, string>()
  const asked = numbers.filter((n) => n > 0 && n <= LARGEST_NUMBER)
  const tooLarge = numbers.filter((n) => !asked.includes(n))
  if (asked.length === 0) return { titles, missing: tooLarge, failure: null }
  const fields = asked.map((n, i) => `i${i}: issue(number: ${n}) { title }`).join(' ')
  let output = ''
  let failed: unknown = null
  try {
    output = await gh([
      'api',
      'graphql',
      ...(target.host ? ['--hostname', target.host] : []),
      '-f',
      `query=query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields} } }`,
      '-f',
      `owner=${target.owner}`,
      '-f',
      `repo=${target.repo}`
    ])
  } catch (error) {
    // `gh` fails on any error in the answer and still prints it: the other numbers' Issues are in it.
    failed = error
    const stdout = (error as { stdout?: unknown }).stdout
    output = typeof stdout === 'string' ? stdout : ''
  }
  try {
    const parsed = JSON.parse(output) as { data?: { repository?: Record<string, { title?: string } | null> } }
    asked.forEach((n, i) => {
      const title = parsed.data?.repository?.[`i${i}`]?.title
      if (title !== undefined) titles.set(n, title)
    })
  } catch {
    // No readable answer: every number not named below stays unread.
  }
  const named = numbersThatAreNoIssue(failed ?? output).filter((n) => asked.includes(n))
  const unread = asked.filter((n) => !titles.has(n) && !named.includes(n))
  const failure =
    unread.length === 0 ? null : failed === null ? 'the answer held no Issue' : issueTitleReadFailure(failed)
  return { titles, missing: [...tooLarge, ...named], failure }
}
