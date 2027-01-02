/**
 * The operations a live Developer turn reads, collected for the Engine: each
 * one is the same function the review loop's own defaults wire, taken from the
 * module that defines it. A test hands the live context its own set of fakes
 * of the same type instead.
 */
import { findOpenDraftPrForBranch } from '../driver/developer-dispatch.js'
import type { FetchDocumentationDeps } from '@harness/kernel/tools/fetch-documentation.js'
import type { DevPullRequestView } from '@harness/kernel/tools/dev-tools-server.js'
import type { IssueSurface } from '@harness/workflow/tools/task-contract/issue-validation'
import { validatePrBodyForCreate } from '@harness/workflow/tools/pull-request/bin/pr.js'
import type { AgentVendor } from '../dispatch/dispatch.js'
import {
  engineTrackerSource,
  fetchPrBody,
  findOpenPrForBranch,
  readTask,
  readTaskTitle
} from '../driver/developer-dispatch.js'
import type { LinkedTask } from '../v2/pull-request-summary.js'
import type { TrackerSource } from '@harness/workflow/tools/task-contract/forge/task-tracker'
import { readWorktreeHead, resolveHead } from '../driver/gate-reading.js'
import { readUnpushedWorkDetail } from '../driver/unpushed-work.js'
import {
  type CommitWorktreeResult,
  defaultClassifyAgainstDefaultTip,
  defaultGitIsAncestor,
  defaultGitMergeBase,
  defaultGitWorktreeChangedPaths,
  defaultGitWorktreeDiffText,
  defaultMergeDefaultTip,
  defaultReadDefaultBranchTip,
  defaultReadMergedDefaultCommit,
  defaultReadWorktreeBranch,
  defaultRebaseOntoDefaultTip,
  defaultResolveTaskSurface,
  defaultRestoreWorktreeHead,
  readTaskSurface,
  type DefaultTipClassification,
  type MergeDefaultTipResult,
  type MergedDefaultCommit,
  type RebaseOntoTipResult
} from '../driver/git-defaults.js'
import {
  defaultBuildVendoredCliIfMissing,
  defaultCommitWorktree,
  defaultInstallWorktreeDependencies,
  defaultOpenTaskPullRequest,
  defaultMarkPullRequestReady,
  defaultPushTaskBranch,
  defaultPushTaskBranchWithLease,
  defaultReadPrView,
  defaultRefreshPrEvidence,
  defaultRunWorktreeChecks,
  defaultUpdatePrBody
} from '../driver/developer-defaults.js'

/** One governed push of the task branch: what it carries and who asks for it. */
export type PushTaskBranchInput = {
  task: number
  branch: string
  sha: string
  touchedPaths: readonly string[]
  /** The task Issue's Surface — a protected administrative path in `touchedPaths` is accepted only when its `in:` globs cover it. */
  surface: IssueSurface | null
  round: number
  agent: AgentVendor
  repo: { owner: string; repo: string } | null
  worktreePath: string
}

/** The operations the live Developer context reads; the Engine's own set is `engineDeveloperOperations`. */
export type EngineDeveloperOperations = {
  /** The open pull request on a branch, or `null`. */
  findOpenPrForBranch: typeof findOpenPrForBranch
  /** The task Issue's title. */
  fetchIssueTitle: (task: number) => string | Promise<string>
  /** The commit a ref names. */
  resolveHead: typeof resolveHead
  /** The exact default-branch commit this turn merged into the worktree, or `null` when the turn merged none. */
  readMergedDefaultCommit: (
    worktreePath: string,
    sinceBase: string | null,
    remoteUrl: string | null
  ) => MergedDefaultCommit | null
  /** Every path the worktree changed since `base`, committed and uncommitted; `[]` when unreadable. */
  gitWorktreeChangedPaths: (worktreePath: string, base: string) => string[]
  /** The worktree's uncommitted files and how many commits it holds that its upstream does not. */
  readUnpushedWorkDetail: (worktreePath: string) => { dirtyFiles: string[]; aheadCount: number }
  /** The worktree's current head. */
  readWorktreeHead: typeof readWorktreeHead
  /** The merge base of `head` and the default branch. */
  gitMergeBase: (head: string) => Promise<string>
  /** The default branch's tip as the remote at `remoteUrl` reports it, or `null` when unreadable. */
  readDefaultBranchTip: (remoteUrl: string | null) => string | null
  /** Whether `ancestor` is an ancestor of `descendant`. */
  gitIsAncestor: (ancestor: string, descendant: string) => boolean
  /** The task Issue's Surface, or `null` when it has none. */
  resolveTaskSurface?: (task: number) => IssueSurface | null | Promise<IssueSurface | null>
  /** The same Surface read, with read failures reported to the early judgement. */
  readTaskSurface?: (task: number) => IssueSurface | null | Promise<IssueSurface | null>
  /** The worktree's current branch, or `null` when unreadable. */
  readWorktreeBranch: (worktreePath: string) => string | null
  /** Builds this repository's vendored CLI before a commit when its ignored bin is absent. */
  buildVendoredCliIfMissing: (worktreePath: string) => void
  /** The worktree's own diff text since `base`, for the credential scan; `null` when unreadable. */
  gitWorktreeDiffText: (worktreePath: string, base: string) => string | null
  /** Stages every change in the worktree and makes one commit under `header`, running the repository's own hooks. */
  commitWorktree: (worktreePath: string, header: string) => CommitWorktreeResult
  /** Sorts `paths` by how `head` relates to the default branch's `tip`; `null` when git cannot answer. */
  classifyAgainstDefaultTip: (
    worktreePath: string,
    head: string,
    tip: string,
    paths: readonly string[],
    remoteUrl: string | null
  ) => DefaultTipClassification | null
  /** Rebases the worktree's own commits onto `tip`; a conflict is aborted. */
  rebaseOntoDefaultTip: (worktreePath: string, tip: string, remoteUrl: string | null) => RebaseOntoTipResult
  /** Merges the default branch's `tip` into the worktree's branch; a conflict is aborted. */
  mergeDefaultTip: (
    worktreePath: string,
    tip: string,
    remoteUrl: string | null,
    agent?: string
  ) => MergeDefaultTipResult
  /** Installs the worktree's own dependencies; a worktree with no `bun.lock` is a no-op, and a failure throws. */
  installWorktreeDependencies: (worktreePath: string) => void
  /** Pushes the task branch through the Broker's governed `branch-push` operation. */
  pushTaskBranch: (
    input: PushTaskBranchInput
  ) => { ok: true } | { ok: false; refusal: string; hook: boolean; outage?: boolean; protectedPath?: boolean }
  /** Pushes the task branch with `--force-with-lease` against `expectedRemoteHead` through the Broker's `branch-lease-push` operation. */
  pushTaskBranchWithLease: (
    input: PushTaskBranchInput & { expectedRemoteHead: string }
  ) =>
    | { ok: true }
    | { ok: false; refusal: string; hook: boolean; lease: boolean; outage?: boolean; protectedPath?: boolean }
  /** Moves the worktree's branch back to `head`; `false` when the head is not back at `head` afterwards. */
  restoreWorktreeHead: (worktreePath: string, head: string) => boolean
  /** The linked task's title and body from one answer; throws when the read fails or there is no such task. */
  readLinkedTask: (task: number) => Promise<LinkedTask>
  /** The body gates `vinaya pr create` runs. */
  validatePrBodyForCreate: typeof validatePrBodyForCreate
  /** Opens the pull request through the Broker's governed `pr-open` operation; `null` when the open could not be confirmed. */
  openTaskPullRequest: (input: {
    task: number
    branch: string
    title: string
    body: string
    round: number
    agent: AgentVendor
    repo: { owner: string; repo: string } | null
    /** Opens a draft, found and recorded apart from the final opening. */
    draft?: boolean
  }) => { number: number; url?: string } | null
  /** Marks a draft pull request ready for review. */
  markPullRequestReady: (input: { prNumber: number; repo: { owner: string; repo: string } | null }) => void
  /** The number of the branch's open draft; null when there is none. Throws when the forge cannot be read. */
  findOpenDraft?: (branch: string) => number | null
  /** The pull request's body. */
  fetchPrBody: typeof fetchPrBody
  /** Replaces the open pull request's body. */
  updatePrBody: (input: {
    prNumber: number
    body: string
    title?: string
    repo: { owner: string; repo: string } | null
  }) => Promise<void>
  /** Regenerates the pull request body's Evidence block for the worktree's current head and writes it back. */
  refreshPrEvidence: (input: {
    worktreePath: string
    prNumber: number
    round: number
    repo: { owner: string; repo: string } | null
  }) => Promise<{ head: string; checksPassed: boolean; evidence: string }>
  /** The pull request's state, checks, reviews, body and head. */
  readPrView: (input: { branch: string; repo: { owner: string; repo: string } | null }) => Promise<DevPullRequestView>
  /** Runs `vinaya check --all` for the worktree's current head, with `env` added to the driver's own environment. */
  runWorktreeChecks: (
    worktreePath: string,
    env?: Record<string, string>
  ) => Promise<{ passed: boolean; output: string }>
  /** The `fetch_documentation` tool's name resolution and transport; absent, the real resolver and pinned TLS connection. */
  fetchDocumentationDeps?: FetchDocumentationDeps
}

/** The Engine's own operations for a live Developer turn: the real implementation of each, the task read through `source`. */
export function engineDeveloperOperations(source: TrackerSource = engineTrackerSource): EngineDeveloperOperations {
  return {
    findOpenPrForBranch,
    fetchIssueTitle: (task) => readTaskTitle(task, {}, source),
    resolveHead,
    readMergedDefaultCommit: defaultReadMergedDefaultCommit,
    gitWorktreeChangedPaths: defaultGitWorktreeChangedPaths,
    readUnpushedWorkDetail,
    readWorktreeHead,
    gitMergeBase: defaultGitMergeBase,
    readDefaultBranchTip: defaultReadDefaultBranchTip,
    gitIsAncestor: defaultGitIsAncestor,
    resolveTaskSurface: (task) => defaultResolveTaskSurface(task, source),
    readTaskSurface: (task) => readTaskSurface(task, source),
    readWorktreeBranch: defaultReadWorktreeBranch,
    buildVendoredCliIfMissing: defaultBuildVendoredCliIfMissing,
    gitWorktreeDiffText: defaultGitWorktreeDiffText,
    commitWorktree: defaultCommitWorktree,
    classifyAgainstDefaultTip: defaultClassifyAgainstDefaultTip,
    rebaseOntoDefaultTip: defaultRebaseOntoDefaultTip,
    mergeDefaultTip: defaultMergeDefaultTip,
    installWorktreeDependencies: defaultInstallWorktreeDependencies,
    pushTaskBranch: defaultPushTaskBranch,
    pushTaskBranchWithLease: defaultPushTaskBranchWithLease,
    restoreWorktreeHead: defaultRestoreWorktreeHead,
    readLinkedTask: async (task) => {
      const { title, body } = await readTask(task, source)
      return { title, body: body ?? '' }
    },
    validatePrBodyForCreate,
    openTaskPullRequest: defaultOpenTaskPullRequest,
    markPullRequestReady: defaultMarkPullRequestReady,
    findOpenDraft: (branch) => findOpenDraftPrForBranch(branch)?.number ?? null,
    fetchPrBody,
    updatePrBody: defaultUpdatePrBody,
    refreshPrEvidence: defaultRefreshPrEvidence,
    readPrView: defaultReadPrView,
    runWorktreeChecks: defaultRunWorktreeChecks
  }
}
