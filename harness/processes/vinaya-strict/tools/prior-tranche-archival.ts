/**
 * The prior-tranche archival resolution — the single implementation of "does a
 * project this task names still have an active prior tranche whose task Issues
 * are all closed?" that the dispatch verifier and both dispatch checks read.
 *
 * Lives in this package, not in the process package's pure core: the resolution performs
 * forge reads and the pure core is no-I/O. The dependency runs
 * the pure core → forge-state, so the fact type lives here and the pure core aliases it.
 *
 * Every default read is asynchronous and captures its standard error, so a
 * check that calls this never writes a raw `gh` line of its own, and each read
 * carries an explicit repository target.
 */

import type { Tracker } from '@harness/kernel/adapters/tracker/tracker'
import type { GhIssue } from '@harness/kernel/adapters/code-host/github/gh'
import { indexTrancheMilestonesAsync } from './task-contract/forge/fetch-milestone'
import { tasksFromIssues } from './task-contract/forge/list-tasks'
import type { RepoRef } from '@harness/kernel/adapters/code-host/github/resolve-repo'

/** One entry per project a task names: its first active, all-Issues-closed prior tranche, or none. */
export type PriorTrancheArchivalFact = {
  project: string
  /** null when this project has no prior tranche at all — the gate passes trivially for it. */
  priorTrancheSlug: string | null
  archived: boolean
}

/** One candidate active tranche and every Issue carrying its `vinaya/tranche:<slug>` label. */
export type ActiveTrancheIssues = { slug: string; issues: GhIssue[] }

/**
 * The forge read `resolvePriorTrancheArchival` makes — injectable so a test
 * can fail it or count it. A read that cannot answer rejects; a rejection is
 * never treated as an empty answer.
 */
export type PriorTrancheArchivalDeps = {
  activeTranches: (excludeSlug: string, repo: RepoRef) => Promise<ActiveTrancheIssues[]>
  /** Waits the given milliseconds — injectable so a test confirms a blocker with no real wait. */
  sleep: (ms: number) => Promise<void>
}

/** How long the resolution waits before it reads the active tranches once more to confirm a blocker. */
export const PRIOR_TRANCHE_CONFIRM_WAIT_MS = 15_000

/** The time one reading of the active tranches is allowed. */
export const PRIOR_TRANCHE_READ_ALLOWANCE_MS = 15_000

/**
 * The time limit of a check that asks whether an earlier tranche is archived: both readings, the wait between
 * them, and as long again as one reading for the check's other work. A shorter limit stops the check before it
 * can print the blocker.
 */
export const PRIOR_TRANCHE_CHECK_TIMEOUT_MS = PRIOR_TRANCHE_CONFIRM_WAIT_MS + 3 * PRIOR_TRANCHE_READ_ALLOWANCE_MS

/**
 * The default read: the async Milestone index, which decides which tranches
 * are active from one query for every tranche label's Issue counts, lists the
 * Issues of only the active tranches those counts show no open Issue for, and
 * hands those lists back so no candidate's label is listed a second time. A
 * tranche with an open Issue can never be the answer, so it is no candidate.
 * Each of its reads is made once more when it fails.
 */
export function defaultPriorTrancheArchivalDeps(tracker?: Tracker): PriorTrancheArchivalDeps {
  return {
    activeTranches: async (excludeSlug, repo) => {
      const index = await indexTrancheMilestonesAsync(
        repo.owner,
        repo.repo,
        {
          retryFailedReads: true,
          onlyFinishedTranches: true
        },
        tracker
      )
      return index.active
        .filter((m) => m.slug !== excludeSlug && !index.slugsWithOpenIssues?.has(m.slug))
        .map((m) => {
          const issues = index.issuesBySlug?.get(m.slug)
          if (!issues) throw new Error(`the Milestone index holds no Issue list for tranche \`${m.slug}\``)
          return { slug: m.slug, issues }
        })
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  }
}

function reason(err: unknown): string {
  return err instanceof Error ? (err.message.split('\n')[0] ?? 'failed') : String(err)
}

/**
 * The prior-tranche archival facts, and whether they could not be read.
 * `facts` holds one entry per project: the first active, all-Issues-closed
 * prior tranche found, or a null-slug pass-through when none is found. A
 * candidate's tasks and open Issues both come from the one Issue list the
 * active-tranche read returned for it. A failed active-tranche read leaves no
 * entry at all — every fact is unknown, so none reads as an unarchived prior
 * tranche — and `infraFailure` names it as a `severity:infra` blocker. With no
 * projects there is nothing to resolve and nothing is read.
 */
export async function resolvePriorTrancheArchival(
  projects: string[],
  excludeSlug: string,
  repo: RepoRef,
  deps: PriorTrancheArchivalDeps = defaultPriorTrancheArchivalDeps()
): Promise<{ facts: PriorTrancheArchivalFact[]; infraFailure: string | null }> {
  if (projects.length === 0) return { facts: [], infraFailure: null }

  const first = await readFacts(projects, excludeSlug, repo, deps)
  if (first.infraFailure !== null || !first.facts.some((fact) => fact.priorTrancheSlug !== null)) return first

  // A blocker right after an archive can be the code host's earlier answer: confirm it once.
  await deps.sleep(PRIOR_TRANCHE_CONFIRM_WAIT_MS)
  return readFacts(projects, excludeSlug, repo, deps)
}

async function readFacts(
  projects: string[],
  excludeSlug: string,
  repo: RepoRef,
  deps: PriorTrancheArchivalDeps
): Promise<{ facts: PriorTrancheArchivalFact[]; infraFailure: string | null }> {
  let candidates: ActiveTrancheIssues[]
  try {
    candidates = await deps.activeTranches(excludeSlug, repo)
  } catch (err) {
    return {
      facts: [],
      infraFailure: `severity:infra — could not read the active tranches (${reason(err)}); whether a prior tranche is archived is unknown.`
    }
  }

  const tasksBySlug = new Map(candidates.map((c) => [c.slug, tasksFromIssues(c.issues)]))
  const facts: PriorTrancheArchivalFact[] = []
  for (const project of projects) {
    let found: PriorTrancheArchivalFact | null = null
    for (const { slug, issues } of candidates) {
      if (!(tasksBySlug.get(slug) ?? []).some((t) => t.projects.includes(project))) continue
      if (!issues.some((issue) => issue.state === 'OPEN')) {
        found = { project, priorTrancheSlug: slug, archived: false }
        break
      }
    }
    facts.push(found ?? { project, priorTrancheSlug: null, archived: false })
  }

  return { facts, infraFailure: null }
}
