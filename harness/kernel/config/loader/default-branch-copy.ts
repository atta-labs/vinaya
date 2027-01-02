import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

// Reading one file of the repository's default branch without downloading what
// this computer already holds. The forge is always asked; the local copy only
// names what to ask about. Its git blob fingerprint, computed from the very
// bytes that would be returned, goes out as `If-None-Match`, and the copy is
// used only when the answer is 304 with that same fingerprint.

const execFileAsync = promisify(execFile)

/** How long one local git question may take; one that does not answer means "no copy". */
const GIT_TIMEOUT_MS = 5_000

const MAX_ANSWER_BYTES = 4 * 1024 * 1024

export type DefaultBranchReadOptions = {
  /** The folder of the repository asked about; the working directory when absent. */
  cwd?: string
}

/** One child process the read asks its driver for. `git` output is taken as bytes, the forge client's as text. */
type Step = { program: 'git' | 'gh'; args: string[] }

type Steps<Result> = Generator<Step, Result, Buffer | string>

/** `owner/name`, or `null` for any other shape — a crafted remote must not land on another contents endpoint. */
export function wellFormedRepoSlug(slug: string): string | null {
  return /^[^/\s]+\/[^/\s]+$/.test(slug) ? slug : null
}

/** The repository a GitHub remote URL names, or `null`. */
export function repoSlugFromRemoteUrl(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/)
  return m?.[1] && m[2] ? wellFormedRepoSlug(`${m[1]}/${m[2]}`) : null
}

/** Git's own fingerprint of a file's content, which the forge sends as that file's `ETag`. */
function blobFingerprint(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

function* git(...args: string[]): Steps<Buffer> {
  return (yield { program: 'git', args }) as Buffer
}

/**
 * The one local copy to ask about: the file at `refs/remotes/origin/HEAD`, else
 * the one in the checkout's root. `null` when there is none, when `repo` is not
 * the folder's `origin`, or when git cannot say.
 */
function* localCopy(repo: string, path: string, cwd: string): Steps<Buffer | null> {
  try {
    const origin = repoSlugFromRemoteUrl((yield* git('remote', 'get-url', 'origin')).toString('utf-8'))
    if (origin?.toLowerCase() !== repo.toLowerCase()) return null
    try {
      return yield* git('show', `refs/remotes/origin/HEAD:${path}`)
    } catch {
      const root = (yield* git('rev-parse', '--show-toplevel')).toString('utf-8').replace(/\r?\n$/, '')
      if (!root) return null
      const file = join(root, path)
      // A regular file only: reading a pipe or a device could block.
      return statSync(file).isFile() ? readFileSync(file) : null
    }
  } catch {
    return null
  }
}

type Answer = { status: number; etag: string | null; body: string }

/** What `gh api --include` printed — status line, headers, an empty line, the body — or `null` for anything else. */
function parseAnswer(output: unknown): Answer | null {
  const text = typeof output === 'string' ? output : Buffer.isBuffer(output) ? output.toString('utf-8') : ''
  const end = text.match(/\r?\n\r?\n/)
  const head = (end ? text.slice(0, end.index) : text).split(/\r?\n/)
  const status = head[0]?.match(/^HTTP\/[\d.]+ (\d{3})\b/)?.[1]
  if (!status) return null
  const etag = head.map((line) => line.match(/^etag:\s*(?:W\/)?"([^"]*)"\s*$/i)?.[1]).find(Boolean) ?? null
  return { status: Number(status), etag, body: end ? text.slice((end.index ?? 0) + end[0].length) : '' }
}

function isUnchanged(answer: Answer | null, fingerprint: string): boolean {
  return answer?.status === 304 && answer.etag === fingerprint
}

/** The base64 `content` of a whole-file answer, or `null` when the body holds none. */
function contentOf(body: string): string | null {
  try {
    const content = (JSON.parse(body) as { content?: unknown } | null)?.content
    return typeof content === 'string' && content !== '' ? content : null
  } catch {
    return null
  }
}

/** The whole read, for both drivers: the conditional request when there is a copy, else the plain one. */
function* defaultBranchFile(repo: string, path: string, cwd: string): Steps<string> {
  const endpoint = `repos/${repo}/contents/${path}`
  const copy = yield* localCopy(repo, path, cwd)
  if (copy !== null) {
    const fingerprint = blobFingerprint(copy)
    try {
      const args = ['api', endpoint, '--include', '-H', `If-None-Match: "${fingerprint}"`]
      const answer = parseAnswer(yield { program: 'gh', args })
      if (isUnchanged(answer, fingerprint)) return copy.toString('base64')
      const content = answer?.status === 200 ? contentOf(answer.body) : null
      if (content !== null) return content
    } catch (err) {
      // The client ends with an error on a 304; its answer is still on the error.
      if (isUnchanged(parseAnswer((err as { stdout?: unknown }).stdout), fingerprint)) return copy.toString('base64')
    }
  }
  // Every other answer: the plain request, so each result and failure reads as the forge client words it.
  return (yield { program: 'gh', args: ['api', endpoint, '--jq', '.content'] }) as string
}

/**
 * The file `path` of `repo`'s default branch, base64-encoded as the forge
 * contents API gives it; throws as the forge client does. `timeout` bounds the
 * whole read, whose child is then killed.
 */
export function readDefaultBranchFile(
  repo: string,
  path: string,
  options: DefaultBranchReadOptions & { timeout?: number } = {}
): string {
  const cwd = options.cwd ?? process.cwd()
  const deadline = options.timeout === undefined ? null : Date.now() + options.timeout
  const steps = defaultBranchFile(repo, path, cwd)
  let failure: unknown
  let next = steps.next()
  while (!next.done) {
    const { program, args } = next.value
    const left = deadline === null ? null : deadline - Date.now()
    if (left !== null && left <= 0) throw failure ?? new Error(`spawnSync ${program} ETIMEDOUT`)
    let output: Buffer | string
    try {
      output =
        program === 'git'
          ? execFileSync('git', args, {
              cwd,
              stdio: ['ignore', 'pipe', 'pipe'],
              timeout: Math.min(GIT_TIMEOUT_MS, left ?? GIT_TIMEOUT_MS),
              killSignal: 'SIGKILL',
              env: process.env
            })
          : execFileSync('gh', args, {
              encoding: 'utf-8',
              stdio: ['ignore', 'pipe', 'pipe'],
              maxBuffer: MAX_ANSWER_BYTES,
              env: process.env,
              ...(left === null ? {} : { timeout: left, killSignal: 'SIGKILL' as const })
            })
    } catch (err) {
      failure = err
      next = steps.throw(err)
      continue
    }
    next = steps.next(output)
  }
  return next.value
}

/**
 * `readDefaultBranchFile` without ever blocking on a child process. Aborting
 * `signal` kills the running child and starts no other.
 */
export async function readDefaultBranchFileAsync(
  repo: string,
  path: string,
  options: DefaultBranchReadOptions & { signal?: AbortSignal } = {}
): Promise<string> {
  const cwd = options.cwd ?? process.cwd()
  const { signal } = options
  const steps = defaultBranchFile(repo, path, cwd)
  let next = steps.next()
  while (!next.done) {
    const { program, args } = next.value
    signal?.throwIfAborted()
    let output: Buffer | string
    try {
      const shared = { signal, killSignal: 'SIGKILL' as const, env: process.env }
      output =
        program === 'git'
          ? (await execFileAsync('git', args, { ...shared, cwd, encoding: 'buffer', timeout: GIT_TIMEOUT_MS })).stdout
          : (await execFileAsync('gh', args, { ...shared, encoding: 'utf-8', maxBuffer: MAX_ANSWER_BYTES })).stdout
    } catch (err) {
      next = steps.throw(err)
      continue
    }
    next = steps.next(output)
  }
  return next.value
}
