/**
 * Where a commit's read record is kept and how a selection reaches it.
 *
 * The recorder (`scripts/ci/record-reads.ts`) runs on every push to the default
 * branch and stores the record as a workflow run artifact named for the exact
 * commit. A caller that wants it fetches that artifact with `gh run download`
 * (which needs `actions: read`), keeps a copy under the git directory, and
 * hands the parsed record to the selection. Anything that goes wrong — no `gh`,
 * no login, no run for the commit, an expired artifact, a record for another
 * commit — gives no record, with the reason; a missing record is never read as
 * "no test reads anything".
 */
import { type ExecFileSyncOptionsWithStringEncoding, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isReadRecord, type ReadRecord } from '@attalabs/test-selection'

/** The file inside the artifact. */
export const RECORD_FILE = 'read-record.json'

/** The workflow whose default-branch run records the reads. */
export const RECORD_WORKFLOW = 'ci.yml'

/** The artifact that holds a commit's record. */
export const recordArtifactName = (commit: string): string => `read-record-${commit}`

/**
 * The limit of each short forge query (`gh repo view`, `gh run list`). They answer in about a second, so this limit is
 * what bounds a forge that does not answer.
 */
export const RECORD_QUERY_TIMEOUT_MS = 20_000

/**
 * The limit of one record download (`gh run download`). A record runs to many megabytes and its download can take
 * longer than a short query's limit, so it has a limit of its own.
 */
export const RECORD_DOWNLOAD_TIMEOUT_MS = 120_000

/** Returns the record file's text for `commit`, or throws with the reason it could not be reached. */
export type RecordFetch = (commit: string) => string

/** Runs a command and returns its standard output; throws as `execFileSync` does, a timeout included. */
export type CommandRunner = (file: string, args: string[], options: ExecFileSyncOptionsWithStringEncoding) => string

/** Thrown by the fetch when a record's download ran out of time: the record may exist, it was not reached in time. */
export class RecordDownloadTimeout extends Error {
  constructor(commit: string) {
    super(`the download of the record of ${commit} ran out of time (limit ${RECORD_DOWNLOAD_TIMEOUT_MS / 1000} s)`)
    this.name = 'RecordDownloadTimeout'
  }
}

/** True when a child call was stopped by its `timeout` option: the error it raises carries the code `ETIMEDOUT`. */
function ranOutOfTime(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ETIMEDOUT'
}

function cleanEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(out)) if (key.startsWith('GIT_')) delete out[key]
  return out
}

/**
 * The default fetch: the run of the commit's push on the default branch, then its artifact. A download that runs out
 * of time throws `RecordDownloadTimeout` at once, without trying the commit's other runs: each would wait as long.
 */
export function ghRecordFetch(
  repoRoot: string,
  run: CommandRunner = (file, args, options) => execFileSync(file, args, options)
): RecordFetch {
  return (commit) => {
    const gh = (args: string[], timeout: number) =>
      run('gh', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        env: cleanEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout
      })
    let runs: { databaseId: number }[]
    try {
      const branch = (
        JSON.parse(gh(['repo', 'view', '--json', 'defaultBranchRef'], RECORD_QUERY_TIMEOUT_MS)) as {
          defaultBranchRef: { name: string }
        }
      ).defaultBranchRef.name
      runs = JSON.parse(
        gh(
          [
            'run',
            'list',
            '--branch',
            branch,
            '--workflow',
            RECORD_WORKFLOW,
            '--commit',
            commit,
            '--event',
            'push',
            '--json',
            'databaseId',
            '--limit',
            '5'
          ],
          RECORD_QUERY_TIMEOUT_MS
        )
      ) as { databaseId: number }[]
    } catch (err) {
      throw new Error(`gh run list failed: ${(err as Error).message.split('\n')[0]}`)
    }
    if (runs.length === 0) throw new Error(`no ${RECORD_WORKFLOW} push run for ${commit}`)
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-read-record-'))
    try {
      for (const run of runs) {
        try {
          gh(
            ['run', 'download', String(run.databaseId), '--name', recordArtifactName(commit), '--dir', dir],
            RECORD_DOWNLOAD_TIMEOUT_MS
          )
          return readFileSync(join(dir, RECORD_FILE), 'utf8')
        } catch (err) {
          if (ranOutOfTime(err)) throw new RecordDownloadTimeout(commit)
        }
      }
      throw new Error(`no run for ${commit} holds the ${recordArtifactName(commit)} artifact`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

function cachePath(repoRoot: string, commit: string): string | null {
  try {
    const dir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'vinaya/read-records'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: cleanEnv(),
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return dir ? join(dir, `${commit}.json`) : null
  } catch {
    return null
  }
}

/** Parses a record's text; `null` unless it is a valid record of exactly `commit`. */
export function parseRecordFor(text: string, commit: string): ReadRecord | null {
  try {
    const value = JSON.parse(text) as unknown
    return isReadRecord(value) && value.commit === commit ? value : null
  } catch {
    return null
  }
}

/** A reached record, or the reason there is none; `downloadTimedOut` marks a download that ran out of time. */
export type ReachedRecord = { record: ReadRecord | null; reason: string; downloadTimedOut?: boolean }

/** The record of exactly `commit`: the local copy when one is kept, else the fetched one (then kept). */
export function reachableRecord(
  repoRoot: string,
  commit: string,
  fetch: RecordFetch = ghRecordFetch(repoRoot)
): ReachedRecord {
  if (process.env.VINAYA_READ_RECORD === 'off')
    return { record: null, reason: 'record use is switched off (VINAYA_READ_RECORD=off)' }
  const path = cachePath(repoRoot, commit)
  if (path && existsSync(path)) {
    const kept = parseRecordFor(readFileSync(path, 'utf8'), commit)
    if (kept) return { record: kept, reason: 'the record kept under the git directory' }
  }
  let text: string
  try {
    text = fetch(commit)
  } catch (err) {
    if (err instanceof RecordDownloadTimeout) return { record: null, reason: err.message, downloadTimedOut: true }
    return { record: null, reason: `no record is reachable: ${(err as Error).message.split('\n')[0]}` }
  }
  const record = parseRecordFor(text, commit)
  if (!record) return { record: null, reason: `the fetched record is not a valid record of ${commit}` }
  if (path) {
    try {
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, text)
    } catch {}
  }
  return { record, reason: 'the record fetched from the commit run' }
}

/** How many first-parent commits, from the comparison commit back, a caller looks through for a record. */
export const RECORD_ANCESTOR_LIMIT = 10

/**
 * The record of the nearest commit at or before `commit` on its first-parent line that has one, looking through at
 * most `limit` commits. A record of an earlier commit is still a record: the selection compares its commit with the
 * base and leaves every test whose recorded paths changed in between to the static selection. A new default-branch
 * commit has no record until its recording run finishes, so the exact commit alone is rarely reachable. The first
 * download that runs out of time ends the search with its reason: every further commit could wait as long, so walking
 * on could cost more than running every test. A branch's own commits never have a record (only default-branch pushes
 * record), so when none of the walked commits has one, the commit the branch left the default branch at is tried last:
 * a branch longer than the walk still reaches the record its changes are measured from.
 */
export function nearestReachableRecord(
  repoRoot: string,
  commit: string,
  fetch: RecordFetch = ghRecordFetch(repoRoot),
  limit: number = RECORD_ANCESTOR_LIMIT,
  ancestors: (commit: string, limit: number) => string[] = (c, n) => firstParentLine(repoRoot, c, n),
  forkPoint: (commit: string) => string | null = (c) => defaultBranchForkPoint(repoRoot, c)
): ReachedRecord {
  if (process.env.VINAYA_READ_RECORD === 'off')
    return { record: null, reason: 'record use is switched off (VINAYA_READ_RECORD=off)' }
  const walked = ancestors(commit, limit)
  const line = walked.length > 0 ? walked : [commit]
  const fork = forkPoint(commit)
  if (fork !== null && !line.includes(fork)) line.push(fork)
  const reasons: string[] = []
  for (const candidate of line) {
    const reached = reachableRecord(repoRoot, candidate, fetch)
    if (reached.record)
      return {
        record: reached.record,
        reason:
          candidate === commit
            ? reached.reason
            : `${reached.reason}, of ${candidate}, the nearest earlier commit that has one`
      }
    if (reached.downloadTimedOut) return { record: null, reason: reached.reason, downloadTimedOut: true }
    reasons.push(reached.reason)
  }
  return { record: null, reason: reasons[0] ?? `no record is reachable for ${commit}` }
}

/** The remote default branch refs tried, in order: the one the clone names, then `main`. */
const DEFAULT_BRANCH_REFS = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main']

/** The commit `commit`'s line left the remote default branch at, or null when no default branch ref is known. */
function defaultBranchForkPoint(repoRoot: string, commit: string): string | null {
  for (const ref of DEFAULT_BRANCH_REFS) {
    try {
      const base = execFileSync('git', ['merge-base', commit, ref], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: cleanEnv(),
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (base !== '') return base
    } catch {}
  }
  return null
}

function firstParentLine(repoRoot: string, commit: string, limit: number): string[] {
  try {
    return execFileSync('git', ['rev-list', '--first-parent', `--max-count=${limit}`, commit], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: cleanEnv(),
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .split('\n')
      .filter(Boolean)
  } catch {
    return []
  }
}
