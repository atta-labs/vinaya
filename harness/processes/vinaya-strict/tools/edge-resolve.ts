/**
 * edge-resolve.ts — one resolver for a dependency/conflict edge, shared by
 * every check that reads one.
 *
 * There were three copies of this logic — `check-dispatch-readiness.ts`,
 * `check-first-push-dispatch.ts`, and `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts`
 * — and they disagreed. The first two hardcoded `merged: false` for any
 * cross-tranche `#NNN` edge while the third resolved it, so `verify-dispatch`
 * reported READY while the blocking CI gate refused, permanently, for any task
 * carrying a cross-tranche dependency. A comment in each of the first two
 * claimed parity with the third.
 *
 * This module is the one implementation the two CLI checks now share. It does
 * not remove the third: `verify-dispatch.ts` lives in `@attalabs/process-vinaya`'s
 * `bin/` and cannot import from `apps/cli`. `checks/edge-parity.test.ts` holds
 * them to the same answers instead, so a future divergence fails a test rather
 * than being found in production months later.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { DispatchDependsOnFact } from './dispatch-gate'
import { execErrorText } from '@harness/kernel/adapters/code-host/github/github-rate-limit'
import { deriveTrancheFromForge } from './task-contract/forge/derive-from-forge'
import { fetchForgeFacts } from './task-contract/forge/fetch-forge-facts'
import { splitSlugQualifiedEdge } from './task-contract/forge/parse-rationale-deps'
import { resolveTaskIssueRef } from './task-contract/forge/list-tasks'

export type ResolvedEdge = {
  issue: number | null
  merged: boolean
  open: boolean
  issueState: 'open' | 'closed' | null
  stateReason: 'completed' | 'not_planned' | null
  closedByActor: string | null
  /**
   * `false` only when this edge matched no known shape at all — not a
   * same-tranche task id, nothing containing `#NNN`, and (for a
   * slug-qualified edge) either the slug or the task id doesn't resolve on
   * the forge. Distinct from every other field staying at its unmerged/
   * not-open default, which also covers a resolvable edge whose target
   * lookup itself failed (an outage) — that case is `resolved: true`.
   */
  resolved: boolean
  /**
   * `true` only when the edge's Issue could not be read at all — a rate
   * limit, missing auth, network, malformed output — so nothing is known
   * about it. Absent otherwise, including for an Issue the forge says does
   * not exist. Every other field keeps the value it carried before this one
   * existed, so a caller that does not map it gives the same verdict as
   * before.
   */
  readFailed?: true
}

export type EdgeTaskRef = { id: string; issue: number | null }

export type EdgeFactsSubset = {
  prState?: string
  issueState?: 'open' | 'closed' | null
  stateReason?: 'completed' | 'not_planned' | null
  closedByActor?: string | null
}

export type EdgeRepo = { owner: string; repo: string }

/**
 * Unanchored, deliberately: `verify-dispatch.ts`'s `directIssueNumFromEdge`
 * uses `/#(\d+)/` and its docstring says it matches "a prose cell containing
 * `#NNN`". An anchored `^#(\d+)$` looks equivalent and is not — it misses the
 * slug-qualified form `<slug> #NNN`, which the edge grammar sanctions
 * (`SLUG_QUALIFIED_ID` in the forge-state modules, whose own example is
 * `<slug> #NNN`) and which a labeled `Depends-on:`/
 * `Conflicts-with:` field's own comma list carries as a single literal
 * token — `parseRationaleDeps` never synthesizes it from a separate span
 * (a real fix removed that mechanism; only a labeled field's own
 * comma-separated, id-shaped tokens are read at all). Anchoring here
 * reintroduced the exact divergence this module exists to remove, in the
 * more common form.
 */
const DIRECT_ISSUE_REF = /#(\d+)/

type IssueStateJson = {
  state?: string
  stateReason?: string
  title?: string
  labels?: Array<{ name?: string }>
  closedByPullRequestsReferences?: Array<{ number?: number }>
}

/**
 * The branch a task Issue's work lives on, read the way the loop reads it: the
 * title's task shape gives the task id and the tranche label the slug. `null`
 * for an Issue whose title or labels have no task shape — it has no branch.
 */
export function outsideTaskBranch(title: string | undefined, labelNames: readonly string[]): string | null {
  const ref = resolveTaskIssueRef(title ?? '', [...labelNames])
  // The branch convention `task/<tranche>/<id>`, as the loop names a task's branch.
  return ref ? `task/${ref.trancheSlug}/${ref.taskId}` : null
}

/** One pull request that names an Issue as closed by it. */
export type ClosingPullRequest = { state?: string; baseRefName?: string }

/** Whether any of an Issue's closing pull requests is open on the default branch. */
export function hasOpenClosingPullRequest(
  closing: readonly ClosingPullRequest[],
  defaultBranch: string | null | undefined
): boolean {
  return closing.some((pr) => pr.state === 'OPEN' && (!defaultBranch || pr.baseRefName === defaultBranch))
}

/** Whether one open outside Issue is in flight. A failed read throws. */
export type OutsideInFlightReader = (num: number, repo: EdgeRepo, json: IssueStateJson) => Promise<boolean>

const IN_FLIGHT_QUERY =
  'query($owner: String!, $repo: String!, $n: Int!) { repository(owner: $owner, name: $repo) { defaultBranchRef { name } issue(number: $n) { closedByPullRequestsReferences(first: 20) { nodes { state baseRefName } } } } }'

/**
 * An open Issue is in flight when an open pull request on the default branch
 * closes it, or its task branch exists on the code host. A merely open Issue
 * is not. Any failed read throws, and the caller holds the conflict. A caller
 * resolving a conflict edge hands this reader to `resolveEdge`; a dependency
 * edge never does, so it makes no flight read.
 */
export const readOutsideInFlight: OutsideInFlightReader = async (num, repo, json) => {
  const { stdout } = await execFileAsync(
    'gh',
    [
      'api',
      'graphql',
      '-f',
      `query=${IN_FLIGHT_QUERY}`,
      '-f',
      `owner=${repo.owner}`,
      '-f',
      `repo=${repo.repo}`,
      '-F',
      `n=${num}`
    ],
    { encoding: 'utf8' }
  )
  const parsed = JSON.parse(stdout) as {
    data?: {
      repository?: {
        defaultBranchRef?: { name?: string } | null
        issue?: { closedByPullRequestsReferences?: { nodes?: ClosingPullRequest[] } } | null
      } | null
    }
  }
  const repository = parsed.data?.repository
  if (!repository) throw new Error('code host query failed: no repository answer')
  const closing = repository.issue?.closedByPullRequestsReferences?.nodes ?? []
  if (hasOpenClosingPullRequest(closing, repository.defaultBranchRef?.name)) return true
  const branch = outsideTaskBranch(
    json.title,
    (json.labels ?? []).flatMap((label) => (label.name ? [label.name] : []))
  )
  if (branch === null) return false
  const { stdout: listed } = await execFileAsync('git', ['ls-remote', '--heads', 'origin', branch], {
    encoding: 'utf8'
  })
  return listed.split('\n').some((line) => line.split('\t')[1] === `refs/heads/${branch}`)
}

/** Keyed by `owner/repo#number`, not by number. A bare number is only unique
 * within one repository, and a cache that assumes otherwise is a trap waiting
 * for the first caller that evaluates two. It holds the read in flight, so
 * edges resolved concurrently that name one Issue share a single read. */
const issueCache = new Map<string, Promise<IssueRead>>()

const execFileAsync = promisify(execFile)

/** What one `gh issue view` returned: the JSON, or `null` with whether the read itself failed. */
type IssueRead = { json: IssueStateJson | null; readFailed: boolean }

/** `gh`'s wording for an Issue number the repository does not have — an answer, not a failed read. */
const ISSUE_NOT_FOUND = /could not resolve to an issue/i

/**
 * One `gh issue view` for the three facts the gate actually needs. `--json
 * state` alone is the weakest available answer: `stateReason` and
 * `closedByPullRequestsReferences` come from the identical call, and the second
 * is the real "this landed" fact.
 *
 * `json` is `null` on any failure — missing auth, network, rate limit,
 * malformed JSON, `gh` absent, or an Issue that does not exist. The caller
 * treats `null` as unresolved, so an outage blocks rather than passing. That
 * is what the original conservative default was for; it was only ever wrong
 * for the case where the answer was one query away. `readFailed` separates
 * the two kinds of `null`: it is `false` only for an Issue the forge says it
 * does not have.
 *
 * The read is asynchronous, so the callers' `Promise.all` over their edges
 * runs the reads side by side rather than one after another. A failed read is
 * made once more before its result is cached, so one transient failure is not
 * remembered for the rest of the run; a read that fails twice is cached as a
 * failed read. A not-found answer is never read again: it is an answer.
 */
function fetchIssueState(num: number, repo: EdgeRepo): Promise<IssueRead> {
  const key = `${repo.owner}/${repo.repo}#${num}`
  const cached = issueCache.get(key)
  if (cached) return cached
  const out = readIssueOnce(num, repo).then((first) => (first.readFailed ? readIssueOnce(num, repo) : first))
  issueCache.set(key, out)
  return out
}

/** One `gh issue view`, with no retry and no cache. */
async function readIssueOnce(num: number, repo: EdgeRepo): Promise<IssueRead> {
  try {
    const { stdout } = await execFileAsync(
      'gh',
      [
        'issue',
        'view',
        String(num),
        '-R',
        `${repo.owner}/${repo.repo}`,
        '--json',
        'state,stateReason,title,labels,closedByPullRequestsReferences'
      ],
      { encoding: 'utf8' }
    )
    return { json: JSON.parse(stdout) as IssueStateJson, readFailed: false }
  } catch (err) {
    return { json: null, readFailed: !ISSUE_NOT_FOUND.test(execErrorText(err)) }
  }
}

/** One sibling tranche's tasks + forge facts — everything a slug-qualified
 * edge (`<slug> <n>`) needs to resolve the same way a same-tranche edge
 * resolves. */
export type SiblingTranche = { tasks: Map<string, EdgeTaskRef>; facts: Map<string, EdgeFactsSubset> }

/** Injectable so tests can fake a sibling tranche without a real forge call.
 * `null` means the slug does not resolve on the forge at all. The default
 * impl reuses `deriveTrancheFromForge`/`fetchForgeFacts` — the same
 * primitives `check-dispatch-readiness.ts` already calls for its own
 * tranche, not a second forge-read path. */
export type SiblingTrancheResolver = (slug: string, repo: EdgeRepo) => Promise<SiblingTranche | null>

const defaultResolveSiblingTranche: SiblingTrancheResolver = async (slug, repo) => {
  let tranche: Awaited<ReturnType<typeof deriveTrancheFromForge>>
  try {
    tranche = await deriveTrancheFromForge(repo.owner, repo.repo, slug)
  } catch {
    return null
  }
  const taskRefs = tranche.tasks.map((t) => ({ id: t.id, issue: t.issue }))
  const snapshot = await fetchForgeFacts({ owner: repo.owner, repo: repo.repo, tranche: slug, tasks: taskRefs })
  return {
    tasks: new Map(tranche.tasks.map((t) => [t.id, { id: t.id, issue: t.issue }])),
    facts: snapshot.facts
  }
}

/** Keyed by `owner/repo:slug` — mirrors `issueCache`'s repo-scoping reasoning. */
const siblingTrancheCache = new Map<string, SiblingTranche | null>()

/** Test seam — the parity test drives real fixtures through the pure half. */
export function clearEdgeCache(): void {
  issueCache.clear()
  siblingTrancheCache.clear()
}

/**
 * The pure half: given the JSON `gh` returned, what is true of this edge.
 *
 * `merged` requires a merged pull request to have closed the Issue, not merely
 * that the Issue is closed. An Issue closed `NOT_PLANNED` was abandoned and
 * shipped nothing; treating it as merged would let it satisfy a dependency gate
 * and would route around `dispatch-gate.ts`'s `isHandClosedByRecognizedPrincipal`,
 * the conjunctive guard built to refuse exactly that. This repo's own derivation
 * already draws the line the same way — `derive-tranche.ts` maps `NOT_PLANNED`
 * to *dropped (legitimately abandoned)*.
 *
 * `open` is `false` here. It feeds `DispatchConflictsWithFact`'s
 * `openOrInFlight`, and a conflict matters only while the Issue is in flight:
 * an open pull request on the default branch closes it, or its task branch
 * exists. Deriving it from Issue state alone would block a cross-tranche
 * conflict from Issue creation through merge, which contradicts
 * `harness/processes/vinaya-strict/doctrine/tranche-model.md`'s definition of
 * the conflicts predicate. This function reads no pull request or branch, so
 * `resolveEdge` sets `open` from the in-flight reading for an open Issue.
 *
 * `closedByActor` stays `null`: the closing actor is not in this response, so
 * the hand-closed-by-a-Principal path cannot fire for a cross-tranche edge.
 * Conservative, and correct — that path exists for a Principal closing an Issue
 * in the tranche being dispatched.
 *
 * `readFailed` marks a `null` that came from a failed read rather than from
 * an Issue that does not exist; it adds `readFailed: true` and changes no
 * other field.
 */
export function edgeFromIssueJson(num: number, json: IssueStateJson | null, readFailed = false): ResolvedEdge {
  if (json === null) {
    return {
      issue: num,
      merged: false,
      open: false,
      issueState: null,
      stateReason: null,
      closedByActor: null,
      resolved: true,
      ...(readFailed ? { readFailed: true as const } : {})
    }
  }
  const state = json.state === 'CLOSED' ? 'closed' : json.state === 'OPEN' ? 'open' : null
  const reason =
    json.stateReason === 'COMPLETED' ? 'completed' : json.stateReason === 'NOT_PLANNED' ? 'not_planned' : null
  const closedByMergedPr = (json.closedByPullRequestsReferences ?? []).length > 0
  return {
    issue: num,
    merged: state === 'closed' && closedByMergedPr,
    open: false,
    issueState: state,
    stateReason: reason,
    closedByActor: null,
    resolved: true
  }
}

/**
 * Resolve one edge: a same-tranche task id from already-fetched facts, a
 * `#NNN` reference by looking the Issue up, or a slug-qualified bare task id
 * (`<slug> <n>`) by looking the sibling tranche up — the same
 * `SLUG_QUALIFIED_ID` form the forge-state modules' grammar sanctions
 * and `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts`'s resolver already handles.
 */
export async function resolveEdge(
  id: string,
  taskById: Map<string, EdgeTaskRef>,
  factsByTaskId: Map<string, EdgeFactsSubset>,
  repo: EdgeRepo,
  resolveSibling: SiblingTrancheResolver = defaultResolveSiblingTranche,
  readInFlight?: OutsideInFlightReader
): Promise<ResolvedEdge> {
  const target = taskById.get(id)
  if (target) {
    const facts = target.issue !== null ? factsByTaskId.get(target.id) : undefined
    return {
      issue: target.issue,
      merged: facts?.prState === 'merged',
      open: facts?.prState === 'open',
      issueState: facts?.issueState ?? null,
      stateReason: facts?.stateReason ?? null,
      closedByActor: facts?.closedByActor ?? null,
      resolved: true
    }
  }
  const direct = id.match(DIRECT_ISSUE_REF)
  if (direct) {
    const num = Number(direct[1])
    const read = await fetchIssueState(num, repo)
    const edge = edgeFromIssueJson(num, read.json, read.readFailed)
    if (!readInFlight || read.json === null || edge.issueState !== 'open') return edge
    // An open outside Issue holds a conflict only while in flight; a read that fails holds it too.
    const inFlight = await readInFlight(num, repo, read.json).then(
      (value) => value,
      () => true
    )
    return { ...edge, open: inFlight }
  }
  const qualified = splitSlugQualifiedEdge(id)
  if (qualified) {
    const cacheKey = `${repo.owner}/${repo.repo}:${qualified.slug}`
    let sibling = siblingTrancheCache.get(cacheKey)
    if (sibling === undefined) {
      sibling = await resolveSibling(qualified.slug, repo)
      siblingTrancheCache.set(cacheKey, sibling)
    }
    const siblingTask = sibling?.tasks.get(qualified.bareId)
    if (sibling && siblingTask) {
      const facts = siblingTask.issue !== null ? sibling.facts.get(siblingTask.id) : undefined
      return {
        issue: siblingTask.issue,
        merged: facts?.prState === 'merged',
        open: facts?.prState === 'open',
        issueState: facts?.issueState ?? null,
        stateReason: facts?.stateReason ?? null,
        closedByActor: facts?.closedByActor ?? null,
        resolved: true
      }
    }
  }
  // Neither a same-tranche task id, anything containing a `#NNN` reference,
  // nor a slug-qualified edge whose slug AND task both resolve on the forge.
  // Genuinely unresolvable with this toolset — the one case where the
  // conservative default is the honest answer rather than a missing query.
  return {
    issue: null,
    merged: false,
    open: false,
    issueState: null,
    stateReason: null,
    closedByActor: null,
    resolved: false
  }
}

/**
 * Resolve one edge of a task in a plan draft. A bare tranche task number names
 * the draft's task of that number — and only a bare number does: `#<n>` is
 * always a published Issue and reads the forge, so task 5 and Issue #5 never
 * stand for one another. A draft task not yet published has no Issue, so it
 * has not merged: the edge resolves, to a target nothing has landed for. A
 * draft task that already has an Issue resolves through that Issue. Every
 * other shape resolves as `resolveEdge` always did.
 */
export async function resolveDraftEdge(
  id: string,
  draftTasks: readonly EdgeTaskRef[],
  repo: EdgeRepo,
  resolveSibling?: SiblingTrancheResolver
): Promise<ResolvedEdge> {
  const token = id.trim()
  const named = /^\d+$/.test(token) ? draftTasks.find((t) => t.id === token) : undefined
  if (named) {
    if (named.issue === null) {
      return {
        issue: null,
        merged: false,
        open: false,
        issueState: null,
        stateReason: null,
        closedByActor: null,
        resolved: true
      }
    }
    return resolveEdge(`#${named.issue}`, new Map(), new Map(), repo, resolveSibling)
  }
  return resolveEdge(id, new Map(), new Map(), repo, resolveSibling)
}

/**
 * The one mapping from a resolved edge to the gate's dependency fact, shared
 * by the dispatch-readiness check and the brief assembly `vinaya task run`
 * gates on, so both carry the same facts — `readFailed` included.
 */
export function dependsOnFactFromEdge(id: string, r: ResolvedEdge): DispatchDependsOnFact {
  return {
    id,
    issue: r.issue,
    merged: r.merged,
    resolved: r.resolved,
    issueState: r.issueState,
    stateReason: r.stateReason,
    closedByActor: r.closedByActor,
    ...(r.readFailed ? { readFailed: true } : {})
  }
}
