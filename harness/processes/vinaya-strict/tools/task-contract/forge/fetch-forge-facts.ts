/**
 * Public entry point for the local GitHub read adapter.
 *
 * Given a list of tasks for a tranche, return a `Map<TaskId, ForgeFacts>`
 * matching the `ForgeFacts` contract (the task-contract types). One batched GraphQL
 * query covers all tasks (issue + ref + latest PR per task, aliased) —
 * rate-limit-friendly and avoids aggregating REST `/reviews` for
 * `reviewDecision`.
 *
 * Read-only, always. No writes, no labels, no comments.
 *
 * Graceful degradation contract:
 *   - No token discoverable → returns `{ facts: empty, unavailable: true }`.
 *   - Network error / 401 / 403 / 5xx → same.
 *   - Tasks with no Issue number (`null`) are omitted from the query and the
 *     map; `deriveTranche` treats absent entries as `todo`.
 *
 * SERVER-ONLY. Pulls `node:child_process` transitively via
 * `resolveGithubToken`.
 *
 * Lives with the forge-state modules, apart from the process's pure grammar
 * modules: those are zero-I/O and this module does I/O. The requests
 * themselves are built and sent in the code host's folder.
 */

import {
  type ForgeFactsResponse,
  forgeFactsAlias,
  type IssueNode,
  type LabelIssuesResponse,
  type PrsNode,
  queryForgeFacts,
  queryIssuesByLabel,
  type RefNode
} from '@harness/kernel/adapters/code-host/github/forge-facts-queries'
import type {
  FetchForgeFactsInput,
  ForgeFacts,
  ForgeFactsSnapshot,
  PrRef,
  RawTaskFacts,
  TaskRef
} from '../tranche-types'
import { resolveGithubToken } from '@harness/kernel/adapters/code-host/github/github-token'
import { carriesNoResponseCode } from '@harness/workflow/loops/dev-review/driver/round-assess'
import { trancheLabel } from './labels'
import { mapForgeFacts } from './map-forge-facts'

/** Branch ref convention: `task/<tranche>/<id>` (tranche-model.md). */
export function buildBranchName(tranche: string, taskId: string): string {
  return `task/${tranche}/${taskId}`
}

/**
 * Discover tranche task refs from the forge by querying Issues labeled
 * `vinaya/tranche:<slug>`. Returns an empty array when:
 *   - No token is available.
 *   - The label has no issues (e.g. archived tranches that pre-date the label
 *     convention).
 *   - Any network/API error occurs.
 *
 * Callers use this to resolve `#TBD` issue numbers in the topology file;
 * the result is merged with topology refs by the caller's own snapshot logic.
 */
export async function fetchForgeTasksByLabel(input: {
  owner: string
  repo: string
  trancheSlug: string
  token?: string
}): Promise<Array<{ id: string; issue: number }>> {
  const token = await resolveGithubToken(input.token)
  if (!token) return []

  let response: LabelIssuesResponse | null
  try {
    response = await queryIssuesByLabel(token, {
      owner: input.owner,
      repo: input.repo,
      label: trancheLabel(input.trancheSlug)
    })
  } catch {
    response = null
  }

  const refs: Array<{ id: string; issue: number }> = []
  for (const node of response?.repository?.issues?.nodes ?? []) {
    const taskId = parseTaskIdFromTitle(node.title, input.trancheSlug)
    if (taskId === null) continue
    refs.push({ id: taskId, issue: node.number })
  }
  return refs
}

/**
 * Parse the task ID from the Vinaya issue title convention:
 *   `[<tranche-slug>] <task-id> — <title>`
 *
 * Returns `null` for titles that do not follow the convention.
 */
function parseTaskIdFromTitle(title: string, trancheSlug: string): string | null {
  const escapedSlug = trancheSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = title.match(new RegExp(`^\\[${escapedSlug}\\]\\s+(\\S+)\\s+[—-]`))
  return match?.[1] ?? null
}

/** Facts keyed by Issue number — the one key two tasks can never share. */
export type ForgeFactsByIssue = {
  facts: Map<number, ForgeFacts>
  prRefs: Map<number, PrRef>
  unavailable: boolean
  reason?: string
  /** Present only when the request got no answer because the connection failed. */
  noResponse?: true
}

/**
 * Same batched read as `fetchForgeFacts`, but every result is keyed by Issue
 * number, so two Issues carrying one task number (a re-cut task: a closed
 * not-planned Issue beside its open replacement) stay distinct. A failed query
 * reports `unavailable: true` with its own `reason`.
 */
export async function fetchForgeFactsByIssue(input: FetchForgeFactsInput): Promise<ForgeFactsByIssue> {
  const token = await resolveGithubToken(input.token)
  if (!token) {
    return {
      facts: new Map(),
      prRefs: new Map(),
      unavailable: true,
      reason: 'No GitHub token available (set GITHUB_TOKEN/GH_TOKEN or `gh auth login`).'
    }
  }

  // One sub-query per Issue: a repeated Issue number would repeat an alias.
  const seen = new Set<number>()
  const queriedTasks = input.tasks.filter((t): t is TaskRef & { issue: number } => {
    if (t.issue === null || seen.has(t.issue)) return false
    seen.add(t.issue)
    return true
  })
  if (queriedTasks.length === 0) {
    return { facts: new Map(), prRefs: new Map(), unavailable: false }
  }

  let response: ForgeFactsResponse
  try {
    response = await queryForgeFacts(
      token,
      { owner: input.owner, repo: input.repo },
      queriedTasks.map((t) => ({ issue: t.issue, branch: buildBranchName(input.tranche, t.id) }))
    )
  } catch (err) {
    return {
      facts: new Map(),
      prRefs: new Map(),
      unavailable: true,
      reason: `GitHub query failed: ${describeError(err)}`,
      ...(carriesNoResponseCode(err) ? { noResponse: true as const } : {})
    }
  }

  const facts = new Map<number, ForgeFacts>()
  const prRefs = new Map<number, PrRef>()
  if (!response.repository) {
    return {
      facts,
      prRefs,
      unavailable: true,
      reason: `Repository ${input.owner}/${input.repo} not visible to this token.`
    }
  }

  for (const task of queriedTasks) {
    const raw = extractRawFromResponse(response.repository, forgeFactsAlias(task.issue))
    const mapped = mapForgeFacts(raw)
    if (mapped) facts.set(task.issue, mapped)
    // A ClosedEvent closer can be a Commit, in which case the `... on
    // PullRequest` fragment yields an empty object — guard on `number`.
    const pr = raw.pullRequest
    if (pr && typeof pr.number === 'number' && typeof pr.url === 'string') {
      prRefs.set(task.issue, { number: pr.number, url: pr.url, state: pr.state })
    }
  }

  return { facts, prRefs, unavailable: false }
}

export async function fetchForgeFacts(input: FetchForgeFactsInput): Promise<ForgeFactsSnapshot> {
  const byIssue = await fetchForgeFactsByIssue(input)
  if (byIssue.unavailable) {
    const { reason, noResponse } = byIssue
    return { facts: new Map(), prRefs: new Map(), unavailable: true, reason, ...(noResponse ? { noResponse } : {}) }
  }

  // Map back to task ids. Where several Issues share a task id, the open one
  // wins, then the highest Issue number (the latest re-cut).
  const facts = new Map<string, ForgeFacts>()
  const prRefs = new Map<string, PrRef>()
  const winner = new Map<string, number>()
  for (const task of input.tasks) {
    if (task.issue === null) continue
    const current = winner.get(task.id)
    if (current === undefined || outranks(byIssue.facts, task.issue, current)) winner.set(task.id, task.issue)
  }
  for (const [taskId, issue] of winner) {
    const f = byIssue.facts.get(issue)
    if (f) facts.set(taskId, f)
    const pr = byIssue.prRefs.get(issue)
    if (pr) prRefs.set(taskId, pr)
  }
  return { facts, prRefs, unavailable: false }
}

function outranks(facts: Map<number, ForgeFacts>, candidate: number, current: number): boolean {
  const candidateOpen = facts.get(candidate)?.issueState === 'open'
  const currentOpen = facts.get(current)?.issueState === 'open'
  if (candidateOpen !== currentOpen) return candidateOpen
  return candidate > current
}

// ---------- internal: GraphQL query construction ----------------------------

function extractRawFromResponse(
  repository: NonNullable<ForgeFactsResponse['repository']>,
  alias: string
): RawTaskFacts {
  const issue = repository[`${alias}_issue`] as IssueNode | undefined
  const ref = repository[`${alias}_ref`] as RefNode | undefined
  const prs = repository[`${alias}_prs`] as PrsNode | undefined

  // Prefer the PR that actually closed the issue (branch-name-independent).
  // Fall back to the branch-named PR for in-flight tasks (open issue, PR open
  // on the task/<tranche>/<id> branch) — and also when a ClosedEvent closer is a
  // Commit, in which case the `... on PullRequest` fragment yields an empty
  // object, not `null`. Guard on `number`/`url` (same shape-check `prRefs`
  // below already applies) so that empty object doesn't win over `branchPr`.
  const timelineNode = issue?.timelineItems?.nodes?.[0]
  const rawCloser = timelineNode?.closer ?? null
  const closingPr =
    rawCloser && typeof rawCloser.number === 'number' && typeof rawCloser.url === 'string' ? rawCloser : null
  const branchPr = prs && prs.nodes.length > 0 && prs.nodes[0] ? prs.nodes[0] : null

  return {
    issue: issue
      ? {
          state: issue.state,
          stateReason: issue.stateReason,
          closedAt: issue.closedAt ?? null,
          assigneesCount: issue.assignees.totalCount,
          labels: issue.labels.nodes.map((n) => n.name)
        }
      : null,
    refExists: Boolean(ref && ref.name.length > 0),
    pullRequest: closingPr ?? branchPr,
    closedByActor: timelineNode?.actor?.login ?? null
  }
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  return 'unknown error'
}
