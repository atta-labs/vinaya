import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { localFolder } from '../bin/follow.js'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../contract/catalogue.js'
import { createFolderSource } from '../reader/folder-source.js'
import type { OtelRecord } from '../reader/records.js'
import { createReader } from '../reader/source.js'
import { clearSessionMark, sessionMarkOf, WORKFLOW } from '../hooks/core.js'
import { connect, type LogHandle } from '../writer/connect.js'
import { resolveSettings } from '../writer/settings.js'

/**
 * Runs `gh` with the given arguments; standard output on success, `undefined` on any failure (gh missing, not
 * signed in, network, a timeout). A failed read writes nothing and is tried again by the next sync.
 */
export type Gh = (args: readonly string[]) => string | undefined

export const runGh: Gh = (args) => {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    timeout: 15_000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return result.status === 0 ? result.stdout : undefined
}

/** How long after a merge a revert is still looked for. */
export const REVERT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

const RUN_FILE = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)~[A-Za-z0-9._-]+~\d{12}\.(?:logs|traces)\.jsonl$/
const STATE_DIR = '.forge-sync'

const syncState = z
  .object({
    pr: z.number().int().positive().optional(),
    ciFor: z.string().optional(),
    ciResult: z.enum(['green', 'red']).optional(),
    conflicted: z.boolean().optional(),
    conflictFor: z.string().optional(),
    ended: z.enum(['merged', 'closed']).optional(),
    mergedAt: z.number().optional(),
    reverted: z.boolean().optional(),
    revertReadTo: z.string().max(40).optional(),
    /** The commits last asked for the pull requests that hold them, and when, while no pull request was found. */
    commitsAsked: z
      .object({ commits: z.string().max(400), at: z.number() })
      .strict()
      .optional()
  })
  .strict()
type SyncState = z.infer<typeof syncState>

const pullRequest = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  headRefName: z.string().optional(),
  headRefOid: z.string(),
  baseRefName: z.string(),
  createdAt: z.string(),
  mergedAt: z.string().nullable().optional(),
  closedAt: z.string().nullable().optional(),
  mergedBy: z.object({ login: z.string() }).nullable().optional(),
  mergeCommit: z.object({ oid: z.string() }).nullable().optional(),
  mergeable: z.string().optional(),
  isCrossRepository: z.boolean().optional()
})
type PullRequest = z.infer<typeof pullRequest>
const PR_FIELDS =
  'number,url,state,headRefName,headRefOid,baseRefName,createdAt,mergedAt,closedAt,mergedBy,mergeCommit,mergeable,isCrossRepository'
const prCommits = z.array(z.object({ sha: z.string() }))
/** A pull request as GitHub's list of the pull requests associated with a commit gives it. */
const commitPulls = z.array(
  z.object({
    number: z.number().int().positive(),
    created_at: z.string(),
    merged_at: z.string().nullable().optional(),
    closed_at: z.string().nullable().optional(),
    head: z.object({ repo: z.object({ full_name: z.string() }).nullable() })
  })
)

const checkRuns = z.object({
  total_count: z.number().int().nonnegative().optional(),
  check_runs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      started_at: z.string().nullable().optional(),
      app: z.object({ id: z.number() }).nullable().optional()
    })
  )
})
const commitStatus = z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string() })) })
const commits = z.array(
  z.object({ sha: z.string(), commit: z.object({ message: z.string(), committer: z.object({ date: z.string() }) }) })
)
const revertPulls = z.array(z.object({ number: z.number(), mergedAt: z.string().nullable() }))

/** How long after a followed pull request was asked about the turn-end sync leaves it alone. */
export const FOLLOWED_ASK_AGAIN_MS = 10 * 60 * 1000

/** The sync's state folder's own subfolder of followed pull requests, one file each, named by the number. */
const FOLLOWED_DIR = 'followed'
const FOLLOWED_FILE = /^([1-9]\d*)\.json$/

const followedEntry = z
  .object({
    /** The run the pull request's records are written into. */
    runId: z.string(),
    /** The Issue the records are written under, `owner/repo#N`. */
    workRef: z.string().max(200),
    workflow: z.string().max(64),
    /** When the forge was last asked about it, whether or not it answered. */
    askedAt: z.number().optional(),
    /** What was already written of it. */
    state: syncState
  })
  .strict()
type FollowedEntry = z.infer<typeof followedEntry>

/** What one run's sync wrote, for the person running it and for tests. */
export type RunSync = { runId: string; pr?: number; wrote: string[] }

export type SyncOptions = {
  /** The local copy's folder for this repository, where the runs' records are. */
  folder: string
  repoRoot: string
  /** `owner/repo`; without it the forge cannot be asked and nothing is written. */
  repository?: string
  /**
   * Sync this run only, and the open followed pull requests not asked about in the last ten minutes; by default every
   * run in the folder that recorded a branch, and every followed pull request that may still have a fact to write.
   */
  runId?: string
  gh?: Gh
  now?: () => number
  /** Opens the handle a run's forge records are written through; the SDK's `connect` by default. */
  open?: (runId: string, workRef: string, onError: () => void, workflow?: string) => LogHandle
}

const ms = (iso: string | null | undefined): number | undefined => {
  const at = iso === null || iso === undefined ? Number.NaN : Date.parse(iso)
  return Number.isFinite(at) ? at : undefined
}

const nsToMs = (ns: string | null): number | undefined => {
  if (ns === null || !/^\d+$/.test(ns)) return undefined
  return Number(BigInt(ns) / 1_000_000n)
}

function readJson<T>(gh: Gh, args: readonly string[], schema: z.ZodType<T>): T | undefined {
  const out = gh(args)
  if (out === undefined) return undefined
  try {
    const parsed = schema.safeParse(JSON.parse(out))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

function loadState(path: string): SyncState {
  try {
    const parsed = syncState.safeParse(JSON.parse(readFileSync(path, 'utf8')))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

function saveState(path: string, state: SyncState | FollowedEntry): void {
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
  renameSync(temporary, path)
}

/**
 * The run's start, the branches it recorded (latest first) and the commits it recorded on them; `undefined` when the
 * run recorded no branch.
 */
function branchesOf(
  records: readonly OtelRecord[]
): { start: number; branches: string[]; commits: Set<string> } | undefined {
  const saved = records.filter((r) => r.name === E.changeSaved && typeof r.attributes[A.branch] === 'string')
  if (saved.length === 0) return undefined
  const starts = records
    .map((r) => (r.kind === 'started' && r.name === E.runStarted ? nsToMs(r.time) : nsToMs(r.startTime)))
    .filter((t): t is number => t !== undefined)
  const start = starts.length === 0 ? 0 : Math.min(...starts)
  const branches: string[] = []
  const commits = new Set<string>()
  for (const record of [...saved].reverse()) {
    const branch = record.attributes[A.branch] as string
    if (!branches.includes(branch)) branches.push(branch)
    const commit = record.attributes[A.commit]
    if (typeof commit === 'string') commits.add(commit)
  }
  return { start, branches, commits }
}

/** Whether the pull request holds one of the commits the run recorded; `undefined` when the forge cannot say. */
function holdsCommit(gh: Gh, repository: string, pr: number, commits: ReadonlySet<string>): boolean | undefined {
  // A pull request lists at most 250 commits.
  for (let page = 1; page <= 3; page += 1) {
    const list = readJson(gh, ['api', `repos/${repository}/pulls/${pr}/commits?per_page=100&page=${page}`], prCommits)
    if (list === undefined) return undefined
    if (list.some((c) => commits.has(c.sha))) return true
    if (list.length < 100) return false
  }
  return false
}

/**
 * The pull request a branch was worked on in: opened from this repository (a fork's branch of the same name is not
 * the run's), not ended before the run began, and holding a commit the run recorded; the latest opened of those. A
 * branch name alone never links a run: a later pull request reusing the name holds none of the run's commits.
 */
function findPullRequest(
  gh: Gh,
  repository: string,
  branch: string,
  start: number,
  commits: ReadonlySet<string>
): PullRequest | undefined {
  const found = readJson(
    gh,
    ['pr', 'list', '--repo', repository, '--head', branch, '--state', 'all', '--limit', '20', '--json', PR_FIELDS],
    z.array(pullRequest)
  )
  const candidates = (found ?? [])
    .filter((pr) => pr.isCrossRepository !== true)
    .filter((pr) => (ms(pr.mergedAt ?? pr.closedAt) ?? Number.POSITIVE_INFINITY) >= start)
    .sort((a, b) => (ms(b.createdAt) ?? 0) - (ms(a.createdAt) ?? 0))
  return candidates.find((pr) => holdsCommit(gh, repository, pr.number, commits) === true)
}

/** How many of a run's recorded commits, latest first, are asked for the pull requests that hold them. */
const COMMITS_ASKED = 5

/** How long after asking the forge about a run's commits, and finding no pull request, the same commits are asked again. */
export const COMMIT_ASK_AGAIN_MS = 10 * 60 * 1000

/**
 * The pull request that holds one of the commits the run recorded, whatever its head branch was called: a branch
 * renamed on push is still the run's. GitHub names the pull requests associated with each commit; those opened from
 * this repository and not ended before the run began are read whole, latest opened first, and the first that passes
 * the same filters as a branch match (not from a fork, not ended before the run, holding a recorded commit) is it.
 */
function findPullRequestByCommit(
  gh: Gh,
  repository: string,
  start: number,
  commits: ReadonlySet<string>
): { pr?: PullRequest; answered: boolean } {
  const own = repository.toLowerCase()
  // Whether every read was answered: a forge that could not be read is asked again at the next sync.
  let answered = true
  const found = new Map<number, number>()
  for (const sha of [...commits].slice(0, COMMITS_ASKED)) {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) continue
    const pulls = readJson(gh, ['api', `repos/${repository}/commits/${sha}/pulls?per_page=100`], commitPulls)
    if (pulls === undefined) answered = false
    for (const pull of pulls ?? []) {
      if (pull.head.repo?.full_name.toLowerCase() !== own) continue
      if ((ms(pull.merged_at ?? pull.closed_at) ?? Number.POSITIVE_INFINITY) < start) continue
      found.set(pull.number, ms(pull.created_at) ?? 0)
    }
  }
  const newestFirst = [...found].sort((a, b) => b[1] - a[1]).map(([number]) => number)
  for (const number of newestFirst) {
    const pr = readJson(gh, ['pr', 'view', String(number), '--repo', repository, '--json', PR_FIELDS], pullRequest)
    if (pr === undefined) answered = false
    if (pr === undefined || pr.isCrossRepository === true) continue
    if ((ms(pr.mergedAt ?? pr.closedAt) ?? Number.POSITIVE_INFINITY) < start) continue
    const holds = holdsCommit(gh, repository, pr.number, commits)
    if (holds === undefined) answered = false
    if (holds === true) return { pr, answered: true }
  }
  return { answered }
}

const PASSING = new Set(['success', 'neutral', 'skipped'])

const CHECK_PAGE = 100
const CHECK_PAGES = 10

/** Every check run on the commit, page by page; `undefined` when a page cannot be read. */
function checkRunsOf(gh: Gh, repository: string, sha: string) {
  const runs: z.infer<typeof checkRuns>['check_runs'] = []
  for (let page = 1; page <= CHECK_PAGES; page += 1) {
    const read = readJson(
      gh,
      ['api', `repos/${repository}/commits/${sha}/check-runs?per_page=${CHECK_PAGE}&page=${page}`],
      checkRuns
    )
    if (read === undefined) return undefined
    runs.push(...read.check_runs)
    if (read.check_runs.length < CHECK_PAGE || runs.length >= (read.total_count ?? 0)) break
  }
  return runs
}

/**
 * The newest run of each check, by name and the app that ran it. A commit keeps every attempt: a check that failed and
 * was run again, such as a review gate before and after its verdicts, stands as its newest run says.
 */
function newestOfEach(runs: NonNullable<ReturnType<typeof checkRunsOf>>) {
  const latest = new Map<string, (typeof runs)[number]>()
  for (const run of runs) {
    const key = `${run.app?.id ?? ''}/${run.name}`
    const seen = latest.get(key)
    if (!seen || (run.started_at ?? '') >= (seen.started_at ?? '')) latest.set(key, run)
  }
  return [...latest.values()]
}

/**
 * The commit's CI once every check run and every commit status has finished; `undefined` while any is still going,
 * when the commit has neither, or when the forge cannot be read. A commit status is CI too: some CI reports only so.
 */
function settledChecks(gh: Gh, repository: string, sha: string) {
  const runs = checkRunsOf(gh, repository, sha)
  const status = readJson(gh, ['api', `repos/${repository}/commits/${sha}/status?per_page=100`], commitStatus)
  if (runs === undefined || status === undefined) return undefined
  const checks = [
    ...newestOfEach(runs).map((run) => ({
      name: run.name,
      done: run.status === 'completed',
      result: run.conclusion ?? 'unknown'
    })),
    ...status.statuses.map((one) => ({ name: one.context, done: one.state !== 'pending', result: one.state }))
  ]
  if (checks.length === 0 || checks.some((check) => !check.done)) return undefined
  const failing = checks.filter((check) => !PASSING.has(check.result))
  return {
    ran: checks.length,
    passed: checks.filter((check) => check.result === 'success').length,
    skipped: checks.filter((check) => check.result === 'skipped' || check.result === 'neutral').length,
    failing: failing.map((check) => ({ name: check.name, result: check.result }))
  }
}

const COMMIT_PAGES = 20

/**
 * When the merge of `pr` was reverted on its base branch, and how; `undefined` when it was not. The base branch's
 * commits since `readTo` (the merge, at first) are read page by page, newest first; `readTo` moves to the newest one
 * read once every page was read, so the next sync reads only what landed since.
 */
function findRevert(
  gh: Gh,
  repository: string,
  pr: PullRequest,
  state: SyncState
): { when: number; reason: string } | undefined {
  const merge = pr.mergeCommit?.oid
  const from = state.revertReadTo ?? pr.mergedAt
  if (merge !== undefined && from) {
    const since = encodeURIComponent(from)
    const base = encodeURIComponent(pr.baseRefName)
    let newest: string | undefined
    let whole = false
    for (let page = 1; page <= COMMIT_PAGES; page += 1) {
      const list = readJson(
        gh,
        ['api', `repos/${repository}/commits?sha=${base}&since=${since}&per_page=100&page=${page}`],
        commits
      )
      if (list === undefined) break
      newest ??= list[0]?.commit.committer.date
      const hit = list.find((c) => c.commit.message.includes(`This reverts commit ${merge}`))
      const when = ms(hit?.commit.committer.date)
      if (hit !== undefined && when !== undefined) {
        return { when, reason: `the merge commit was reverted by commit ${hit.sha.slice(0, 12)}` }
      }
      if (list.length < 100) {
        whole = true
        break
      }
    }
    if (whole && newest !== undefined && newest.length <= 40) state.revertReadTo = newest
  }
  const search = `"Reverts ${repository}#${pr.number}" in:body`
  const pulls = readJson(
    gh,
    ['pr', 'list', '--repo', repository, '--state', 'merged', '--search', search, '--json', 'number,mergedAt'],
    revertPulls
  )
  const pull = (pulls ?? []).find((p) => p.number !== pr.number)
  const when = ms(pull?.mergedAt)
  return pull !== undefined && when !== undefined
    ? { when, reason: `reverted by pull request ${pull.number}` }
    : undefined
}

function loadFollowed(path: string): FollowedEntry | undefined {
  try {
    const parsed = followedEntry.safeParse(JSON.parse(readFileSync(path, 'utf8')))
    // The run id names files and records: one shaped like a path is never used.
    return parsed.success && isSyncRunId(parsed.data.runId) ? parsed.data : undefined
  } catch {
    return undefined
  }
}

const followedDirOf = (folder: string): string => join(folder, STATE_DIR, FOLLOWED_DIR)
const followedPath = (folder: string, pr: number): string => join(followedDirOf(folder), `${pr}.json`)
const followedLock = (folder: string, pr: number): string => join(followedDirOf(folder), `${pr}.lock`)

/** The numbers of the followed pull requests, read from their own subfolder alone. */
function followedNumbers(folder: string): number[] {
  let names: string[]
  try {
    names = readdirSync(followedDirOf(folder))
  } catch {
    return []
  }
  return names
    .map((name) => Number(FOLLOWED_FILE.exec(name)?.[1]))
    .filter((pr) => Number.isSafeInteger(pr))
    .sort((a, b) => a - b)
}

/** Whether the turn-end sync asks about it: still open, and not asked about in the last ten minutes. */
const isDue = (entry: FollowedEntry, now: number): boolean =>
  entry.state.ended === undefined && (entry.askedAt === undefined || now - entry.askedAt >= FOLLOWED_ASK_AGAIN_MS)

/** Whether a followed pull request is due. It reads the followed subfolder's files and nothing else. */
export function followedDue(folder: string, now: number = Date.now()): boolean {
  return followedNumbers(folder).some((pr) => {
    const entry = loadFollowed(followedPath(folder, pr))
    return entry !== undefined && isDue(entry, now)
  })
}

/** Whether nothing more is ever read of it: closed, reverted, or merged longer ago than a revert is looked for. */
const isDone = (state: SyncState, now: number): boolean =>
  state.ended === 'closed' ||
  state.reverted === true ||
  (state.ended === 'merged' && state.mergedAt !== undefined && now - state.mergedAt > REVERT_WINDOW_MS)

function runIdsIn(folder: string): string[] {
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    return []
  }
  const ids = new Set<string>()
  for (const name of names) {
    const id = RUN_FILE.exec(name)?.[1]
    if (id !== undefined && !id.includes('..')) ids.add(id)
  }
  return [...ids].sort()
}

const LOCK_STALE_MS = 120_000
const LOCK_WAIT_MS = 30_000

/** A run id the sync may name a file by: the shape a run's own files carry, never a path. */
const SYNC_RUN_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,188}[A-Za-z0-9])?$/
export const isSyncRunId = (id: string): boolean => SYNC_RUN_ID.test(id) && !id.includes('..')

/** `owner/repo` as GitHub names them: anything else would steer the `gh api` paths it is put into. */
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/
export const isRepository = (name: string): boolean => REPOSITORY.test(name) && !name.split('/')[1]?.startsWith('.')

/** The workflow a vibe task's session run is marked with. */
const VIBE_WORKFLOW = 'vibe'

/** The Issue a validated `task/issue-<n>` head branch names. */
const TASK_BRANCH = /^task\/issue-([1-9]\d*)$/

/** The Issue number a mark's work reference names in this repository; `undefined` for any other reference. */
function issueOfMark(repository: string, workRef: string): string | undefined {
  const match = /^(?:([^#\s]+)#|#)?([1-9]\d*)$/.exec(workRef)
  if (match === null) return undefined
  return match[1] !== undefined && match[1].toLowerCase() !== repository.toLowerCase() ? undefined : match[2]
}

/**
 * Takes a vibe mark off the run once its Issue's work ended: the Issue's task branch (`task/issue-<n>`) has a merged
 * or closed pull request in this repository and no open one. It is asked by the Issue the mark names, not by the pull
 * request the run is linked to, which can be an earlier Issue's. Only a forge that answered ends a mark.
 */
async function endMark(gh: Gh, folder: string, repository: string, runId: string): Promise<void> {
  const mark = sessionMarkOf(folder, runId)
  if (mark === undefined || mark.workflow !== VIBE_WORKFLOW) return
  const issue = issueOfMark(repository, mark.workRef)
  if (issue === undefined) return
  const branch = `task/issue-${issue}`
  const found = readJson(
    gh,
    ['pr', 'list', '--repo', repository, '--head', branch, '--state', 'all', '--limit', '20', '--json', PR_FIELDS],
    z.array(pullRequest)
  )
  const own = (found ?? []).filter((pr) => pr.isCrossRepository !== true)
  if (own.length === 0 || own.some((pr) => pr.state === 'OPEN')) return
  try {
    await clearSessionMark(folder, runId, mark)
  } catch {
    // A state file held or unreadable now is tried again by the next sync.
  }
}

/**
 * The work reference the run's forge records carry. A task's records carry the qualified Issue (`owner/repo#N`), taken
 * from the session mark when it is a vibe mark naming an Issue of this repository, else from the validated
 * `task/issue-<n>` head branch of a pull request that lives in this repository; the pull request stays the change.
 * A mark and a branch that name different Issues, or a mark naming another repository's Issue, are `refused`: the Issue
 * is never guessed. Any other run keeps the pull request as its work reference.
 */
export function workRefOfPullRequest(
  repository: string,
  pr: { number: number; url: string; headRefName?: string | undefined },
  mark: { workRef: string; workflow: string } | undefined
): string {
  const own = repository.toLowerCase()
  const generic = `${repository}#${pr.number}`
  if (mark !== undefined && mark.workflow !== VIBE_WORKFLOW) return generic
  const branch = TASK_BRANCH.exec(pr.headRefName ?? '')?.[1]
  const inRepository = pr.url.toLowerCase().startsWith(`https://github.com/${own}/pull/`)
  let marked: string | undefined
  if (mark !== undefined) {
    marked = issueOfMark(repository, mark.workRef)
    if (marked === undefined) return REFUSED
  }
  if (marked !== undefined && branch !== undefined && marked !== branch) return REFUSED
  const issue = marked ?? (inRepository ? branch : undefined)
  return issue === undefined ? generic : `${repository}#${issue}`
}

/** What `workRefOfPullRequest` returns when the Issue cannot be named without guessing. */
export const REFUSED = ''

/** `gh`, marking the lock alive at each read, so a slow sync is never taken for one that died. */
function keptAlive(forge: Gh, lock: string): Gh {
  return (args) => {
    try {
      const at = new Date()
      utimesSync(lock, at, at)
    } catch {}
    return forge(args)
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * Removes the lock at `path` when a sync that died left it. Only one waiter takes a lock over at a time, under its own
 * short-lived lock, and it looks at the lock again there: a waiter that saw the dead lock never removes the fresh lock
 * another waiter has taken since.
 */
function takeOverStale(path: string): void {
  const guard = `${path}.takeover`
  try {
    closeSync(openSync(guard, 'wx', 0o600))
  } catch {
    // Another waiter is taking it over; a guard left by a process that died there is cleared once it is stale too.
    try {
      if (Date.now() - statSync(guard).mtimeMs > LOCK_STALE_MS) unlinkSync(guard)
    } catch {}
    return
  }
  try {
    if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS) unlinkSync(path)
  } catch {
  } finally {
    try {
      unlinkSync(guard)
    } catch {}
  }
}

/** Holds a run's sync lock, waiting for another sync of the run to finish; `undefined` when it never does. */
function takeLock(path: string): (() => void) | undefined {
  const deadline = Date.now() + LOCK_WAIT_MS
  const owner = `${process.pid}:${randomUUID()}`
  for (;;) {
    try {
      writeFileSync(path, owner, { flag: 'wx', mode: 0o600 })
      return () => {
        try {
          // A lock taken over while this sync ran long is another sync's now: only its own is removed.
          if (readFileSync(path, 'utf8') === owner) unlinkSync(path)
        } catch {}
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return undefined
    }
    takeOverStale(path)
    if (Date.now() > deadline) return undefined
    sleep(200)
  }
}

type Open = NonNullable<SyncOptions['open']>

const opener = (options: Pick<SyncOptions, 'repoRoot' | 'open'>, repository: string): Open =>
  options.open ??
  ((runId, workRef, onError, workflow) =>
    connect({
      repoRoot: options.repoRoot,
      repository,
      runId,
      workRef,
      ...(workflow === undefined ? {} : { workflow }),
      onError
    }))

/**
 * Writes what the forge says of one pull request into a run, each fact `state` does not already hold, and moves `state`
 * with them. `failed` says a record could not be written: the caller then keeps the state it had.
 */
async function writeFacts(input: {
  gh: Gh
  repository: string
  pr: PullRequest
  state: SyncState
  open: Open
  runId: string
  workRef: string
  workflow: string | undefined
}): Promise<{ wrote: string[]; failed: boolean }> {
  const { gh, repository, pr, state, open, runId, workRef, workflow } = input
  const wrote: string[] = []
  let failed = false
  const log = open(
    runId,
    workRef,
    () => {
      failed = true
    },
    workflow
  )
  try {
    if (state.pr === undefined) {
      log.change.opened({ change: String(pr.number), commit: pr.headRefOid, link: pr.url })
      wrote.push('change.opened')
      state.pr = pr.number
    }
    // An open pull request's CI is read again: a check re-run on the same head can turn it red or green.
    if (state.ciFor !== pr.headRefOid || pr.state === 'OPEN') {
      const checks = settledChecks(gh, repository, pr.headRefOid)
      const result = checks === undefined ? undefined : checks.failing.length === 0 ? 'green' : 'red'
      const known = state.ciFor === pr.headRefOid && (state.ciResult === undefined || state.ciResult === result)
      if (checks !== undefined && result !== undefined && !known) {
        const failedNames = checks.failing.map((check) => check.name)
        log.checks.ran({
          where: 'ci',
          ran: checks.ran,
          passed: checks.passed,
          failed: checks.failing.length,
          skipped: checks.skipped,
          failedNames
        })
        log.checks.ci({ result: failedNames.length === 0 ? 'green' : 'red', failing: failedNames })
        for (const check of checks.failing) log.checks.notPassed({ name: check.name, result: check.result })
        wrote.push(`checks.ci ${failedNames.length === 0 ? 'green' : 'red'}`)
        state.ciFor = pr.headRefOid
        state.ciResult = result
      }
    }
    if (pr.state === 'OPEN' && pr.mergeable === 'CONFLICTING' && state.conflictFor !== pr.headRefOid) {
      log.change.conflicted({})
      wrote.push('change.conflicted')
      state.conflicted = true
      state.conflictFor = pr.headRefOid
    } else if (pr.mergeable === 'MERGEABLE' && state.conflicted === true) {
      log.change.recovered()
      wrote.push('change.recovered')
      state.conflicted = false
    }
    if (pr.state === 'MERGED' && state.ended === undefined) {
      const when = ms(pr.mergedAt)
      log.change.merged({
        ...(when === undefined ? {} : { when }),
        ...(pr.mergedBy?.login ? { by: pr.mergedBy.login } : {})
      })
      log.run.stopRuleMet({ rule: 'approved' })
      wrote.push('change.merged', 'run.stop_rule_met approved')
      state.ended = 'merged'
      if (when !== undefined) state.mergedAt = when
    } else if (pr.state === 'CLOSED' && state.ended === undefined) {
      const when = ms(pr.closedAt)
      log.change.closed(when === undefined ? {} : { when })
      wrote.push('change.closed')
      state.ended = 'closed'
    }
    if (state.ended === 'merged') {
      const revert = findRevert(gh, repository, pr, state)
      if (revert !== undefined) {
        log.change.reverted(revert)
        wrote.push('change.reverted')
        state.reverted = true
      }
    }
  } finally {
    await log.shutdown()
  }
  return { wrote, failed }
}

/** Whether the pull request's head is the `task/issue-<n>` branch of the Issue `workRef` names, in this repository. */
function headNamesIssue(repository: string, pr: PullRequest, workRef: string): boolean {
  if (pr.isCrossRepository === true || !TASK_BRANCH.test(pr.headRefName ?? '')) return false
  const named = workRefOfPullRequest(repository, pr, { workRef, workflow: VIBE_WORKFLOW })
  return named.toLowerCase() === workRef.toLowerCase()
}

/**
 * Brings one followed pull request up to date, under its lock. It reads the pull request by its number and needs none
 * of any run's records. `due` asks only about an open one not asked about lately; `all` asks about every one that may
 * still have a fact to write; `take` is a review taking it up, which also takes up a closed one that is open again.
 */
async function syncFollowed(input: {
  folder: string
  repository: string
  number: number
  mode: 'due' | 'all' | 'take'
  forge: Gh
  now: () => number
  open: Open
}): Promise<RunSync | undefined> {
  const { folder, repository, number, mode, now } = input
  const lock = followedLock(folder, number)
  const release = takeLock(lock)
  if (release === undefined) return undefined
  try {
    const path = followedPath(folder, number)
    const entry = loadFollowed(path)
    if (entry === undefined) return undefined
    const reopening = mode === 'take' && entry.state.ended === 'closed'
    if (!reopening && isDone(entry.state, now())) return undefined
    if (mode === 'due' && !isDue(entry, now())) return undefined
    // Remembered before asking, so a forge that cannot be read is not asked again at every turn.
    const asked = { ...entry, askedAt: now() }
    saveState(path, asked)
    const gh = keptAlive(input.forge, lock)
    const pr = readJson(gh, ['pr', 'view', String(number), '--repo', repository, '--json', PR_FIELDS], pullRequest)
    if (pr === undefined) return undefined
    // A head that names another Issue than the one it was to be followed for: it is not followed.
    if (!headNamesIssue(repository, pr, entry.workRef)) {
      unlinkSync(path)
      return undefined
    }
    const state: SyncState = { ...entry.state }
    if (reopening) {
      if (pr.state !== 'OPEN') return undefined
      delete state.ended
    }
    const { wrote, failed } = await writeFacts({
      gh,
      repository,
      pr,
      state,
      open: input.open,
      runId: entry.runId,
      workRef: entry.workRef,
      workflow: entry.workflow
    })
    // A write that failed is tried again: the state moves only with the records.
    if (!failed) saveState(path, { ...asked, state })
    return { runId: entry.runId, pr: number, wrote: failed ? [] : wrote }
  } finally {
    release()
  }
}

/** The run whose own sync state names the pull request: one that wrote its end first, else the first by id. */
function runNaming(folder: string, pr: number): string | undefined {
  const stateDir = join(folder, STATE_DIR)
  let names: string[]
  try {
    names = readdirSync(stateDir)
  } catch {
    return undefined
  }
  const naming = names
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .filter(isSyncRunId)
    .sort()
    .map((runId) => ({ runId, state: loadState(join(stateDir, `${runId}.json`)) }))
    .filter(({ state }) => state.pr === pr)
  return (naming.find(({ state }) => state.ended !== undefined) ?? naming[0])?.runId
}

/**
 * Writes the followed file of a pull request that has none. A run's own sync may have been there first: the file then
 * starts from that run and everything it wrote. Both locks are taken in the order a run's sync takes them (the run's,
 * then the pull request's), so no run's sync can be writing the pull request meanwhile. `true` when it made the file.
 */
function claimFollowed(folder: string, pr: number, fresh: Omit<FollowedEntry, 'state'>): boolean {
  const stateDir = join(folder, STATE_DIR)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = runNaming(folder, pr)
    const releaseRun = found === undefined ? () => {} : takeLock(join(stateDir, `${found}.lock`))
    if (releaseRun === undefined) return false
    try {
      const release = takeLock(followedLock(folder, pr))
      if (release === undefined) return false
      try {
        const path = followedPath(folder, pr)
        if (loadFollowed(path) !== undefined) return false
        // A run's sync that finished between the look and the lock is looked for again, under its own lock.
        if (runNaming(folder, pr) !== found) continue
        const { commitsAsked: _, ...state } = found === undefined ? {} : loadState(join(stateDir, `${found}.json`))
        saveState(path, { ...fresh, runId: found ?? fresh.runId, state })
        return true
      } finally {
        release()
      }
    } finally {
      releaseRun()
    }
  }
  return false
}

export type FollowOptions = {
  repoRoot: string
  /** `owner/repo`; without it the forge cannot be asked and nothing is followed. */
  repository?: string
  /** The run that records the pull request, unless a run's sync already holds its records. */
  runId: string
  /** The pull request's number. */
  pr: number
  /** The Issue its records are written under, `owner/repo#N`; its head branch must be `task/issue-N`. */
  workRef: string
  /** The workflow its records carry, such as `vibe`. */
  workflow: string
  /** The local copy's folder for this repository; by default the one the settings of `repoRoot` give. */
  folder?: string
  gh?: Gh
  now?: () => number
  /** Opens the handle the forge records are written through; the SDK's `connect` by default. */
  open?: SyncOptions['open']
}

/**
 * Follows a pull request until it is merged or closed, whether or not any run recorded its branch: remembers it beside
 * the sync's state and writes what the forge says of it now; later syncs write the rest. Following it again changes
 * nothing, except that a closed one that is open again is taken up. `undefined` when nothing was read of the forge;
 * nothing is followed while the Log is off.
 */
export async function followPullRequest(options: FollowOptions): Promise<RunSync | undefined> {
  const { repository, runId, pr, workRef, workflow } = options
  if (repository === undefined || !isRepository(repository)) return undefined
  if (!Number.isSafeInteger(pr) || pr <= 0 || !isSyncRunId(runId) || !WORKFLOW.test(workflow)) return undefined
  const [named, issue, ...rest] = workRef.split('#')
  if (named?.toLowerCase() !== repository.toLowerCase() || !/^[1-9]\d*$/.test(issue ?? '') || rest.length > 0)
    return undefined
  const resolved = resolveSettings({ repoRoot: options.repoRoot, repository })
  if (!resolved.ok || resolved.settings.logs === false) return undefined
  const folder = options.folder ?? (await localFolder(resolved.settings, options.repoRoot, repository))
  mkdirSync(followedDirOf(folder), { recursive: true, mode: 0o700 })
  const made = claimFollowed(folder, pr, { runId, workRef, workflow })
  const entry = loadFollowed(followedPath(folder, pr))
  // One already taken up, and not closed since, is left to the syncs.
  if (entry === undefined || (!made && entry.state.pr !== undefined && entry.state.ended !== 'closed')) return undefined
  return syncFollowed({
    folder,
    repository,
    number: pr,
    mode: 'take',
    forge: options.gh ?? runGh,
    now: options.now ?? Date.now,
    open: opener(options, repository)
  })
}

/**
 * Brings what the forge says of each run's pull request into the run's Log: the pull request it opened, its CI result
 * and failing checks for each head commit, conflicts and their recovery, its merge or close, the merge as the run's
 * approval, and a later revert of the merge. The followed pull requests are brought up to date too. A run is linked to its pull request by the branches its hooks recorded
 * (`vinaya.change.saved`), or else by the commits it recorded on them; each fact is written once, remembered in the folder's `.forge-sync` state.
 * A session run marked with a vibe Issue loses the mark once that Issue's pull request was merged or closed.
 */
export async function syncForge(options: SyncOptions): Promise<RunSync[]> {
  const { folder, repository } = options
  if (repository === undefined || !isRepository(repository)) return []
  const forge = options.gh ?? runGh
  const now = options.now ?? Date.now
  const open = opener(options, repository)
  const stateDir = join(folder, STATE_DIR)
  mkdirSync(followedDirOf(folder), { recursive: true, mode: 0o700 })
  const results: RunSync[] = []

  // A named run is a file name under the folder: one shaped like a path is never synced.
  const runIds = options.runId === undefined ? runIdsIn(folder) : [options.runId].filter(isSyncRunId)
  for (const runId of runIds) {
    // Two syncs of one run at once would both write what neither has saved yet: one holds the run at a time.
    const lock = join(stateDir, `${runId}.lock`)
    const release = takeLock(lock)
    if (release === undefined) continue
    const gh = keptAlive(forge, lock)
    // Whether the linked pull request's facts are still to be written: they carry the mark, so it stays until then.
    let owed = false
    try {
      const statePath = join(stateDir, `${runId}.json`)
      const state = loadState(statePath)
      if (isDone(state, now())) continue
      // A followed pull request is written from its own file: a run's own sync leaves it alone.
      if (state.pr !== undefined && existsSync(followedPath(folder, state.pr))) continue

      let pr: PullRequest | undefined
      if (state.pr !== undefined) {
        pr = readJson(gh, ['pr', 'view', String(state.pr), '--repo', repository, '--json', PR_FIELDS], pullRequest)
      } else {
        const { records } = await createReader(createFolderSource({ folder, runId })).readAll()
        const linked = branchesOf(records)
        if (linked === undefined) continue
        for (const branch of linked.branches) {
          pr = findPullRequest(gh, repository, branch, linked.start, linked.commits)
          if (pr !== undefined) break
        }
        // A branch pushed under another name than the one recorded is found by the commits it holds. The same
        // commits are asked again only after a while: the sync each turn's end starts would otherwise ask each time.
        const asked = [...linked.commits].slice(0, COMMITS_ASKED).join(',')
        const recent = state.commitsAsked?.commits === asked && now() - state.commitsAsked.at < COMMIT_ASK_AGAIN_MS
        if (pr === undefined && !recent) {
          const byCommit = findPullRequestByCommit(gh, repository, linked.start, linked.commits)
          pr = byCommit.pr
          // Only a forge that answered says the commits are in no pull request yet; a failed read is tried again.
          if (pr === undefined && byCommit.answered) {
            state.commitsAsked = { commits: asked, at: now() }
            saveState(statePath, state)
          }
        }
      }
      owed = state.pr !== undefined || pr !== undefined
      if (pr === undefined) continue

      // A session run marked with a workflow keeps it on the records the sync writes into it after the mark.
      const mark = sessionMarkOf(folder, runId)
      const workRef = workRefOfPullRequest(repository, pr, mark)
      // Ambiguous or contradictory task attribution writes nothing: the Issue is never guessed.
      if (workRef === REFUSED) {
        owed = false
        continue
      }
      // Held while writing and saving, so the pull request cannot be taken up as followed halfway through.
      const releasePr = takeLock(followedLock(folder, pr.number))
      if (releasePr === undefined) continue
      try {
        // A followed pull request's facts are owed to its own file, not to this run.
        if (existsSync(followedPath(folder, pr.number))) {
          owed = false
          continue
        }
        const { wrote, failed } = await writeFacts({
          gh,
          repository,
          pr,
          state,
          open,
          runId,
          workRef,
          workflow: mark?.workflow
        })
        // A write that failed is tried again by the next sync: the state moves only with the records.
        if (!failed) saveState(statePath, state)
        owed = failed
        results.push({ runId, pr: pr.number, wrote: failed ? [] : wrote })
      } finally {
        releasePr()
      }
    } finally {
      if (!owed) await endMark(gh, folder, repository, runId)
      release()
    }
  }
  for (const number of followedNumbers(folder)) {
    const mode = options.runId === undefined ? 'all' : 'due'
    const synced = await syncFollowed({ folder, repository, number, mode, forge, now, open })
    if (synced !== undefined) results.push(synced)
  }
  return results
}
