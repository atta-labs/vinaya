import type { VerdictObservation } from '../tools/dev-review-policy/types'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import type { EngineForge, EngineTracker } from '../bin/run-engine'
import { LOG_FOLDER_ONLY_ENV } from '@harness/kernel/log/log-sink'
import { RUNTIME_DIR_ENV_KEY, resetRuntimeDirCache } from '@harness/kernel/run-paths'

// Recorded results the round's deciding steps read, for tests that replace the steps that would write them.

/** A completed Developer turn result whose confidence clears the assessment's threshold. */
export const confidentTurn = {
  turnResult: {
    schemaVersion: 1,
    status: 'completed',
    summary: 'Done.',
    confidence: 90,
    confidenceExplanation: 'Stub result.',
    addressedFindingIds: [],
    sourceUses: [],
    reportedChecks: null
  }
}

/** The stdout lines a vendor's CLI prints for one turn whose structured result is `output`. */
export function vendorLines(agent: 'claude' | 'codex' | 'claude-code', output: unknown): string[] {
  return agent === 'codex'
    ? [
        '{"type":"thread.started","thread_id":"s"}',
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(output) } }),
        '{"type":"turn.completed"}'
      ]
    : [
        '{"type":"system","session_id":"s"}',
        JSON.stringify({ type: 'result', session_id: 's', structured_output: output })
      ]
}

/** The reviewer-output step's result for a round whose two verdicts were held. */
export function heldReviews(
  round: number,
  verdicts: readonly VerdictObservation[],
  rendered = 'rendered verdict'
): { exitCode: number; stdout: string } {
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      round,
      attempt: 1,
      next: 'hold',
      accepted: {
        reviewer: { observation: verdicts[0], rendered },
        security: { observation: verdicts[1], rendered }
      },
      events: [],
      decision: { type: 'hold' }
    })
  }
}

/** The environment a scenario run sets, so a test restores it afterwards. */
export const SCENARIO_ENV_KEYS: readonly string[] = [RUNTIME_DIR_ENV_KEY, LOG_FOLDER_ONLY_ENV]

/** Points the control-store writers at `dir`, or clears the cached runtime directory when null. */
export function useRuntimeDir(dir: string | null): void {
  if (dir !== null) process.env[RUNTIME_DIR_ENV_KEY] = dir
  resetRuntimeDirCache()
}

/** Keeps every Log event a run writes in its local folder. */
export function keepLogLocal(): void {
  process.env[LOG_FOLDER_ONLY_ENV] = '1'
}

/**
 * The forge-gate steps, each replaced by one that passes: a mergeable head, a CI read that decides nothing, a premise
 * that holds, and a head still mergeable when it is published.
 */
export const PASSING_FORGE_GATES: ActionRegistry = {
  'vinaya.check-mergeability': () => ({ exitCode: 0 }),
  'vinaya.classify-mergeability': () => ({ exitCode: 0 }),
  'vinaya.refresh-evidence': () => ({ exitCode: 0 }),
  'vinaya.read-forge-ci': () => ({ exitCode: 0 }),
  'vinaya.check-premise': () => ({ exitCode: 0 }),
  'vinaya.check-publish-mergeability': () => ({ exitCode: 0 }),
  'vinaya.classify-publish-mergeability': () => ({ exitCode: 0 })
}

/** The forge reads and writes the forge-gate steps make, answering a mergeable, green head with nothing failed. */
export const QUIET_FORGE_GATES: Pick<
  EngineForge,
  | 'fetchMergeableState'
  | 'fetchSettledCiConclusion'
  | 'fetchConflictingFiles'
  | 'fetchFailingCheckRuns'
  | 'fetchFailedCheckWorkflowRunIds'
  | 'rerunFailedWorkflowJobs'
  | 'postMarkedComment'
  | 'refreshPrEvidence'
> = {
  fetchMergeableState: () => 'MERGEABLE',
  fetchSettledCiConclusion: () => 'green',
  fetchConflictingFiles: () => [],
  fetchFailingCheckRuns: () => [],
  fetchFailedCheckWorkflowRunIds: () => [],
  rerunFailedWorkflowJobs: () => {},
  postMarkedComment: () => 'https://example.invalid/comment',
  refreshPrEvidence: () => ({ head: 'fake-head', checksPassed: true })
}

/**
 * Every function a forge supplies, keyed so the compiler refuses this record when `EngineForge` gains or loses one —
 * the test forge below can then never leave a function out.
 */
const FORGE_FUNCTIONS: { readonly [K in keyof EngineForge]-?: true } = {
  findOpenPrForBranch: true,
  fetchNewestRulingOrdinal: true,
  fetchNewestScopeRulingOrdinal: true,
  fetchCiConclusion: true,
  fetchSettledCiConclusion: true,
  fetchRulings: true,
  fetchLoopHistory: true,
  resolveHead: true,
  resolveParentBranch: true,
  resolveDeveloperDoctrineText: true,
  prBody: true,
  checkTaskDispatchReadiness: true,
  createTaskWorktree: true,
  pullRequestView: true,
  publishRound: true,
  fetchFailingCheckRuns: true,
  fetchFailedCheckWorkflowRunIds: true,
  rerunFailedWorkflowJobs: true,
  fetchMergeableState: true,
  fetchConflictingFiles: true,
  postMarkedComment: true,
  refreshPrEvidence: true
}

/**
 * A complete forge for a test: each function in `overrides` answers as given, and every other one throws an error
 * naming it, so a function a test leaves out can never reach the live forge.
 */
export function testForge(overrides: Partial<EngineForge> = {}): EngineForge {
  const forge: Record<string, unknown> = {}
  for (const name of Object.keys(FORGE_FUNCTIONS)) {
    // The scope reader is optional on the forge: a test that supplies none binds to the newest ruling.
    if (name === 'fetchNewestScopeRulingOrdinal') continue
    forge[name] = () => {
      throw new Error(`Unexpected forge call: ${name}`)
    }
  }
  for (const [name, fn] of Object.entries(overrides)) {
    if (fn !== undefined) forge[name] = fn
  }
  return forge as unknown as EngineForge
}

/** What a test answers a task read or write with: the value itself or a promise of it. */
export type TrackerStubs = {
  [K in keyof EngineTracker]?: (
    ...args: Parameters<EngineTracker[K]>
  ) => Awaited<ReturnType<EngineTracker[K]>> | ReturnType<EngineTracker[K]>
}

/** Every task read and write the Engine makes, keyed so the compiler refuses this record when `EngineTracker` gains or loses one. */
const TRACKER_FUNCTIONS: { readonly [K in keyof EngineTracker]-?: true } = {
  fetchFrozenBrief: true,
  resolveIssueObjectives: true,
  fetchSourceRevision: true,
  fetchIssueRulingsAfterBrief: true,
  fetchNewestIssueRulingOrdinal: true,
  fetchDismissedRegions: true,
  fetchIssueStart: true,
  fetchIssueTitle: true,
  fetchIssueLabels: true,
  fetchIssue: true,
  fetchIssueComments: true,
  updateIssueBody: true,
  postIssueComment: true,
  fetchTrialIssue: true
}

/**
 * A complete task tracker for a test, on the same terms as `testForge`: a read or write a test leaves out rejects
 * naming it. No finding is dismissed unless the test says so.
 */
export function testTracker(overrides: TrackerStubs = {}): EngineTracker {
  const given: Record<string, unknown> = { fetchDismissedRegions: () => [], ...overrides }
  const tracker: Record<string, unknown> = {}
  for (const name of Object.keys(TRACKER_FUNCTIONS)) {
    const fn = given[name] as ((...args: unknown[]) => unknown) | undefined
    tracker[name] = async (...args: unknown[]) => {
      if (fn === undefined) throw new Error(`Unexpected tracker call: ${name}`)
      return fn(...args)
    }
  }
  return tracker as unknown as EngineTracker
}

/** The two sides of the Engine's interface to GitHub for a test, each function handed to the side that has it. */
export function testSides(overrides: Partial<EngineForge> & TrackerStubs): {
  forge: EngineForge
  tracker: EngineTracker
} {
  const task: Record<string, unknown> = {}
  const code: Record<string, unknown> = {}
  for (const [name, fn] of Object.entries(overrides)) {
    if (name in TRACKER_FUNCTIONS) task[name] = fn
    else code[name] = fn
  }
  return { forge: testForge(code as Partial<EngineForge>), tracker: testTracker(task as TrackerStubs) }
}
