/**
 * The closed lists of evidence the Log records name: pause causes, ruling kinds, review finding
 * categories and each refusing check's refusal reasons. Every list ends in `other` (evidence, no
 * category yet) and `unknown` (no evidence). Plain constants and types only: the harness, the Log
 * server and the Brain follow this file through the contract entry, so it imports nothing.
 */

/** Why a run paused, as the Engine's own pause sites and error classes name it. */
export const PAUSE_CAUSES = [
  'forge-timeout',
  'forge-rate-limit',
  'ci-main-red',
  'build-race',
  'flaky-test',
  'checkpoint-mismatch',
  'dirty-worktree',
  'usage-limit',
  'sign-in-refused',
  'agent-launch-failed',
  'developer-stalled',
  'conflict-unresolved',
  'forge-unreadable',
  'ci-not-finished',
  'ci-setup-failed',
  'evidence-not-written',
  'run-setup-failed',
  'other',
  'unknown'
] as const

/** The kinds of ruling a person gives: the ruling marker kinds, copied here, then `other` and `unknown`. */
export const LOG_RULING_KINDS = [
  'continue',
  'fresh-run',
  'answer',
  'send-back',
  'rerun',
  'cancel',
  'dismiss-finding',
  'plan-form-fix',
  'widen-surface',
  'change-objectives',
  'waive',
  'other',
  'unknown'
] as const

/** What a review finding is about, following the code and security reviewers' check lists. */
export const FINDING_CATEGORIES = [
  'brief-conformance',
  'spec-conformance',
  'scope',
  'test-honesty',
  'correctness',
  'doc-correctness',
  'blast-radius',
  'prose',
  'secret-leak',
  'crypto-handling',
  'auth',
  'agent-tooling',
  'injection',
  'dependency-risk',
  'round-test-failure',
  'other',
  'unknown'
] as const

/** Why a round was sent back to the developer. */
export const SEND_BACK_CAUSES = [
  'review-remark',
  'round-test',
  'local-checks',
  'refused-push',
  'red-ci',
  'conflict',
  'live-check',
  'person-decision',
  'no-result',
  'other',
  'unknown'
] as const

const OTHER_REASONS = ['other', 'unknown'] as const
const PR_BODY_REASONS = [
  'legacy-brief-marker',
  'forge-write',
  'bare-digits',
  'premise-own-additions',
  'body-check',
  'changed-files-unreadable',
  'other',
  'unknown'
] as const

/**
 * The reasons the command guard of a launched agent refuses a call. Where each comes from and what the agent is
 * told is the harness's table; the names alone travel in the Log.
 */
const GUARD_REFUSAL_REASONS = [
  'here-document',
  'command-substitution',
  'process-substitution',
  'open-quote',
  'background-work',
  'force-push',
  'hook-bypass',
  'default-branch',
  'inline-program',
  'indirect-command',
  'variable-command',
  'hidden-git-options',
  'output-into-file',
  'denied-command',
  'command-not-allowed',
  'tool-not-allowed',
  'subagent',
  'outside-writable-folders',
  'protected-git-place',
  'other',
  'unknown'
] as const

/** The reasons a check refuses a call, keyed by the check; a check not listed here has `other` and `unknown` only. */
export const REFUSAL_REASONS = {
  'commit-header': ['missing', 'empty', 'multi-line', 'format', 'too-long', 'other', 'unknown'],
  'pr-body': PR_BODY_REASONS,
  'pr-body-gate': PR_BODY_REASONS,
  'command-guard': GUARD_REFUSAL_REASONS
} as const

export type PauseCause = (typeof PAUSE_CAUSES)[number]
export type LogRulingKind = (typeof LOG_RULING_KINDS)[number]
export type FindingCategory = (typeof FINDING_CATEGORIES)[number]
export type SendBackCause = (typeof SEND_BACK_CAUSES)[number]

/** The refusal reasons of a check: its own list when it has one, else `other` and `unknown`. */
export function refusalReasonsFor(check: string): readonly string[] {
  return Object.hasOwn(REFUSAL_REASONS, check) ? REFUSAL_REASONS[check as keyof typeof REFUSAL_REASONS] : OTHER_REASONS
}
