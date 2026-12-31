import type { Tranche } from '../tranche-types'
import type { GhIssue } from '@harness/kernel/adapters/code-host/github/gh'
import type { Tracker } from '@harness/kernel/adapters/tracker/tracker'
import { repositoryTracker } from './task-tracker'
import { milestoneFactsForIssues, type MilestoneFacts, tranchesAttachedToMilestone } from './fetch-milestone'
import { fetchTrancheIssuesAsync, tasksFromIssues } from './list-tasks'
import { isBareTaskEdge } from './parse-rationale-deps'

/**
 * The pure composition step: an already-fetched labeled-Issue list plus
 * already-known Milestone facts → the same `Tranche` `deriveTrancheFromForge`
 * returns, with zero I/O of its own.
 *
 * Exists for the repo-wide sweeps that index every Milestone up front and
 * fetch each slug's Issues once (`verify-coherence.ts`'s `loadTrancheFiles`):
 * routing those through the fetching entry point below would re-pull both
 * halves per slug. Degradation is identical — a slug with no Milestone gets
 * `''`/`'active'`, matching `parseTranche`'s own no-marker default.
 */
export function trancheFromIssues(slug: string, issues: GhIssue[], known?: MilestoneFacts | null): Tranche {
  return {
    name: slug,
    lifecycle: known?.lifecycle ?? 'active',
    goal: known?.goal ?? '',
    tasks: tasksFromIssues(issues),
    backlog: []
  }
}

/** Read the labeled Issues once for both the lifecycle and the task list. */
export async function deriveTrancheFromForge(
  owner: string,
  repo: string,
  slug: string,
  known?: MilestoneFacts,
  tracker?: Tracker
): Promise<Tranche> {
  const source = tracker ?? (await repositoryTracker(`${owner}/${repo}`))
  const [issues, milestones] = await Promise.all([
    fetchTrancheIssuesAsync(owner, repo, slug, source),
    known === undefined ? source.listGroups() : undefined
  ])
  return trancheFromIssues(slug, issues, known ?? milestoneFactsForIssues(milestones ?? [], slug, issues))
}

/** Read membership and Issue openness from the same complete labeled Issue list. */
export async function readTrancheSnapshot(
  owner: string,
  repo: string,
  slug: string,
  known?: MilestoneFacts,
  tracker?: Tracker
) {
  const source = tracker ?? (await repositoryTracker(`${owner}/${repo}`))
  const [issues, milestones] = await Promise.all([
    fetchTrancheIssuesAsync(owner, repo, slug, source),
    source.listGroups()
  ])
  const numbers = new Map(milestones.map((group) => [group.title, Number(group.ref)]))
  for (const issue of issues) {
    const number = issue.milestone && numbers.get(issue.milestone.title)
    if (issue.milestone && number) issue.milestone.number = number
  }
  const facts = known ?? milestoneFactsForIssues(milestones, slug, issues)
  const snapshot = checkedTrancheSnapshot(slug, issues, facts)
  const byMilestone = new Map<number, Promise<string[]>>()
  const milestoneTranchesByIssue = new Map<number, readonly string[]>()
  for (const { issue, dependsOn, conflictsWith } of snapshot.tranche.tasks) {
    if (issue === null || ![...dependsOn, ...conflictsWith].some(isBareTaskEdge)) continue
    const attached = snapshot.openIssues.get(issue)?.milestone
    if (!attached) continue
    if (!Number.isSafeInteger(attached.number) || attached.number === undefined || attached.number <= 0) {
      throw new Error(
        `Cannot check bare edge qualification for Issue #${issue}: its Milestone number is missing or invalid.`
      )
    }
    let tranches = byMilestone.get(attached.number)
    if (!tranches) {
      tranches = tranchesAttachedToMilestone(owner, repo, attached.number, source)
      byMilestone.set(attached.number, tranches)
    }
    milestoneTranchesByIssue.set(issue, await tranches)
  }
  return { ...snapshot, milestoneTranchesByIssue }
}

export function checkedTrancheSnapshot(slug: string, issues: GhIssue[], milestone?: MilestoneFacts | null) {
  return {
    tranche: trancheFromIssues(slug, issues, milestone),
    openIssues: new Map(issues.filter((issue) => issue.state === 'OPEN').map((issue) => [issue.number, issue]))
  }
}
