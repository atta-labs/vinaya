/**
 * `dev-review-loop`'s developer-publication concern — the pure gate logic the
 * driver's own publishing tools run before they touch the forge, so no
 * dispatched Developer ever holds a forge credential or writes to `.git`
 * itself (the task's whole point; see `harness/processes/vinaya-strict/loops/dev-review/loop.md` § "Publishing
 * each Developer turn"). The Developer publishes by calling the driver-run
 * tools (`publish_changes`, `open_pull_request`, …); these pure checks run
 * inside the driver's tool context (`developer-dev-tools-context.ts`) before
 * the irreducible git/`gh` side effect.
 *
 * Everything here is pure — the commit-header validation and the
 * pre-publication checks — so it is exercised directly by unit tests and by
 * the in-process loop harness, never shelling out. The governed commit, push
 * and pull-request open themselves (the one part that holds a credential) are
 * the driver's own `LoopDeps` closures in the driver, faked
 * wholesale by the harness exactly as `publishRound`/`createTaskWorktree`
 * already are.
 */

import { COMMIT_HEADER_MAX_LENGTH } from '@harness/kernel/tools/tool-catalog.js'
import {
  type BeyondSurfacePath,
  beyondSurfacePaths,
  type IssueSurface
} from '@harness/workflow/tools/task-contract/issue-validation'
import {
  COMMIT_TYPE_STYLE,
  COMMIT_TYPES,
  type CommitFormat,
  commitLineMatches,
  describeCommitFormat
} from '@harness/workflow/tools/task-contract/brief-validation'

// --- commit-header validation (O2) ------------------------------------------

/** The reason code of a refused commit header — the `commit-header` refusal list's own values. */
export type CommitHeaderReason = 'missing' | 'empty' | 'multi-line' | 'format' | 'too-long'

export type HeaderValidation = { ok: true; header: string } | { ok: false; reason: string; code: CommitHeaderReason }

/**
 * O2: the header the driver will commit under must be a single
 * `Type(scope): Description` line of at most 72 characters — the SAME
 * `COMMIT_TYPE_STYLE` the `commit-msg` hook enforces (so the driver's own
 * commit can never be refused by that hook for a header this accepted), plus
 * the `COMMIT_HEADER_MAX_LENGTH` ceiling CI's own commit-header check enforces, re-checked
 * here so an over-length header is caught before the commit rather than after
 * the push. A missing (`null`) or empty file, a multi-line body, a
 * non-conforming first line, or an over-length line each return a specific
 * reason — the text sent back to the same Developer session.
 *
 * With a project's own `format`, its pattern replaces `COMMIT_TYPE_STYLE`,
 * the ceiling stays, and every reason names the declared format.
 */
export function validateCommitHeader(raw: string | null, format: CommitFormat | null = null): HeaderValidation {
  const declared = format ? ` — it must follow ${describeCommitFormat(format)}` : ''
  if (raw === null) {
    return { ok: false, reason: `\`publish_changes\` was called with no commit header${declared}`, code: 'missing' }
  }
  const allLines = raw.split('\n')
  const header = (allLines[0] ?? '').trim()
  if (header.length === 0) {
    return {
      ok: false,
      reason: format
        ? `the commit header is empty — pass one line to \`publish_changes\`${declared}`
        : 'the commit header is empty — pass one `Type(scope): Description` line to `publish_changes`',
      code: 'empty'
    }
  }
  if (allLines.slice(1).some((l) => l.trim().length > 0)) {
    return {
      ok: false,
      reason: format
        ? `the commit header has more than one non-empty line — pass only the single header line, not a body${declared}`
        : 'the commit header has more than one non-empty line — pass only the single `Type(scope): Description` header line, not a body',
      code: 'multi-line'
    }
  }
  // The declared pattern only ever runs on a header within the ceiling; a longer one is refused below.
  if (format && header.length <= COMMIT_HEADER_MAX_LENGTH && !commitLineMatches(format, header)) {
    return {
      ok: false,
      reason: `the commit header "${header}" does not match ${describeCommitFormat(format)}`,
      code: 'format'
    }
  }
  if (!format && !COMMIT_TYPE_STYLE.test(header)) {
    return {
      ok: false,
      reason: `the commit header "${header}" does not match \`Type(scope): Description\` — Type must be one of ${COMMIT_TYPES.join(', ')}, start-case, then a colon, a space and a sentence-case description`,
      code: 'format'
    }
  }
  if (header.length > COMMIT_HEADER_MAX_LENGTH) {
    return {
      ok: false,
      reason: `the commit header "${header}" is ${header.length} characters — the ceiling is ${COMMIT_HEADER_MAX_LENGTH}; shorten it${declared}`,
      code: 'too-long'
    }
  }
  return { ok: true, header }
}

// --- pre-publication checks (O7) --------------------------------------------

export type PublicationCheckInput = {
  /** `git rev-parse --abbrev-ref HEAD` in the worktree, or `null` when unreadable. */
  worktreeBranch: string | null
  /** The task's own branch — what `worktreeBranch` must equal. */
  expectedBranch: string
  /** The worktree's current `HEAD` sha, or `null` when unreadable. */
  worktreeHead: string | null
  /** The head recorded before this turn was dispatched — what `worktreeHead` must still equal (the Developer committed nothing itself). `null` on a fresh round-1 turn where no head was recorded yet; the head check is then inactive. */
  recordedHead: string | null
  /** The task branch's head on the remote, or `null` when it has none or it is unreadable. Only consulted to recognize the Developer undoing the driver's own unpushed commit. */
  remoteHead?: string | null
  /** The commit the driver's own publication made whose push did not complete, with its parent, or `null` when there is none. */
  driverUnpushedCommit?: { sha: string; parent: string | null } | null
  /** The default branch's tip as the remote reports it, with whether `recordedHead` is its ancestor, or `null` when unread. Only consulted to recognize the Developer fast-forwarding its worktree onto that tip. */
  defaultBranchTip?: { sha: string; recordedHeadIsAncestor: boolean } | null
  /** Four ancestry facts, read only when the base moved off the expected one and the default branch's tip is readable, or `null` when not read. Only consulted to recognize the Developer merging the moved default branch into the task branch. */
  parentMerge?: {
    /** The expected base is an ancestor of the new base. */
    expectedBaseIsAncestorOfBase: boolean
    /** The new base is an ancestor of the default branch's tip. */
    baseIsOnDefaultBranch: boolean
    /** The recorded head is an ancestor of the worktree head. */
    recordedHeadIsAncestorOfHead: boolean
    /** The new base is an ancestor of the worktree head. */
    baseIsAncestorOfHead: boolean
  } | null
  /** The worktree branch's base (merge base with the default branch), or `null` when unreadable. */
  base: string | null
  /** The base recorded before this attempt (the base this task was cut from, moved forward only at a turn start or after a push) — what `base` must equal. `null` only before a known base has been recorded. */
  expectedBase: string | null
  /** Every path the turn changed, relative to the repo root. */
  changedPaths: readonly string[]
  /** The task Issue's own `## Surface` globs, or `null` when none could be resolved; no path is then measured beyond it. */
  surface: IssueSurface | null
}

/**
 * True when the head moved back to the task branch's remote head and the
 * recorded head is the driver's own unpushed commit sitting directly on that
 * remote head — the Developer undid the driver's commit (changes kept
 * uncommitted), which loses no work. Any other moved head is not this case.
 */
function undidDriverUnpushedCommit(input: PublicationCheckInput): boolean {
  const commit = input.driverUnpushedCommit
  const remoteHead = input.remoteHead ?? null
  return (
    commit != null &&
    remoteHead !== null &&
    input.worktreeHead === remoteHead &&
    input.recordedHead === commit.sha &&
    commit.parent === remoteHead
  )
}

/**
 * True when the Developer fast-forwarded its worktree onto the default
 * branch's tip: the head is exactly that tip as the remote reports it, the
 * recorded head is its ancestor, and the branch's base is that same tip. All
 * three must hold — a head that merely descends from the recorded head is a
 * commit the Developer made, not this case. The driver then re-records its
 * base and head at the tip.
 */
export function fastForwardedOntoDefaultTip(
  input: Pick<PublicationCheckInput, 'worktreeHead' | 'recordedHead' | 'base' | 'defaultBranchTip'>
): boolean {
  const tip = input.defaultBranchTip
  return (
    tip != null &&
    input.recordedHead !== null &&
    tip.recordedHeadIsAncestor &&
    input.worktreeHead === tip.sha &&
    input.base === tip.sha
  )
}

/**
 * True when the Developer merged the moved default branch into the task
 * branch: the base differs from the expected one, the expected base is an
 * ancestor of the new base, the new base lies on the default branch, and the
 * head descends from both the recorded head and the new base. No history is
 * rewritten, so it needs no bound; every other moved base stays refused. The
 * driver then re-records its base and head.
 */
export function mergedMovedParent(
  input: Pick<PublicationCheckInput, 'recordedHead' | 'base' | 'expectedBase' | 'parentMerge'>
): boolean {
  const facts = input.parentMerge
  return (
    facts != null &&
    input.base !== null &&
    input.expectedBase !== null &&
    input.base !== input.expectedBase &&
    facts.expectedBaseIsAncestorOfBase &&
    facts.baseIsOnDefaultBranch &&
    facts.baseIsAncestorOfHead &&
    (input.recordedHead === null || facts.recordedHeadIsAncestorOfHead)
  )
}

/**
 * O7: run before the driver commits or uses its GitHub credential — the
 * worktree must be on the task branch, its base the expected base, and its
 * head the head recorded before the turn (the Developer left its work
 * uncommitted, or fast-forwarded onto the default branch's tip). The first
 * failing check names itself; the caller sends that text back to the same
 * Developer session and commits and pushes nothing.
 *
 * The Surface never refuses a publication. Every changed path the Surface
 * does not cover — one crossing an `out:` glob, or matching no `in:` glob —
 * is returned as `beyondSurface`, and the driver records the branch's
 * beyond-Surface paths in the pull request body, where the reviewers and the
 * `surface-scope` check read them. Pure — the caller resolves every input.
 */
export function checkPublicationPreconditions(
  input: PublicationCheckInput
): { ok: true; beyondSurface: BeyondSurfacePath[] } | { ok: false; reason: string } {
  if (input.worktreeBranch === null) {
    return { ok: false, reason: `could not read the worktree's current branch — expected \`${input.expectedBranch}\`` }
  }
  if (input.worktreeBranch !== input.expectedBranch) {
    return {
      ok: false,
      reason: `the worktree is on branch \`${input.worktreeBranch}\`, not the task branch \`${input.expectedBranch}\` — refusing to commit or publish from the wrong branch`
    }
  }
  if (input.base === null) {
    return { ok: false, reason: 'could not read the worktree branch base — refusing to publish without the base check' }
  }
  const fastForwarded = fastForwardedOntoDefaultTip(input) || mergedMovedParent(input)
  if (input.expectedBase !== null && input.base !== input.expectedBase && !fastForwarded) {
    return {
      ok: false,
      reason: `the worktree branch's base is \`${input.base}\`, not the expected base \`${input.expectedBase}\` — rebase onto the base this task was cut from before leaving changes to publish`
    }
  }
  if (
    input.recordedHead !== null &&
    input.worktreeHead !== null &&
    input.worktreeHead !== input.recordedHead &&
    !undidDriverUnpushedCommit(input) &&
    !fastForwarded
  ) {
    return {
      ok: false,
      reason: `the worktree head moved to \`${input.worktreeHead}\` during your turn (expected the recorded \`${input.recordedHead}\`) — do not commit yourself; call \`publish_changes\` to make this turn's single commit`
    }
  }
  return { ok: true, beyondSurface: input.surface ? beyondSurfacePaths(input.changedPaths, input.surface) : [] }
}
