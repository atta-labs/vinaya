import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { taskControlDir } from '@harness/kernel/isolation/worker-boundary.js'
import {
  beyondSurfacePaths,
  globCoversPath,
  type IssueSurface,
  surfaceNamesProtectedPath,
  withBeyondSurfaceBlock
} from '@harness/workflow/tools/task-contract/issue-validation'
import { carryLiveRecord } from '@harness/workflow/tools/task-contract/live-record'
import { isGitHubOutageText } from '../driver/round-assess.js'
import {
  completedForWrite,
  completeTaskBody,
  isEarlierLayout,
  type LinkedTask,
  readLinkedTask,
  unreadableTaskReason
} from '../v2/pull-request-summary.js'
import {
  defaultControlStoreDeps,
  defaultIsPidAlive,
  readEffect
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  createBroker,
  type InvocationContext,
  ProtectedPathError,
  scopeTarget
} from '@harness/kernel/tools/host/broker.js'
import { normalizeTouchedPath } from '@harness/kernel/tools/host/touched-path.js'
import { type AgentVendor, readLaunchRecord } from '../dispatch/dispatch.js'
import {
  vinayaBrokerPolicies,
  vinayaProtectedPathPolicy
} from '@harness/workflow/integration/policies/vinaya-policies.js'
import {
  controlStoreRoot,
  EffectRetryRefusedError,
  type EffectReconcileResult
} from '@harness/kernel/effects/effects.js'
import { appendDriverLine, appendRoleLine } from '@harness/kernel/log/client/loop-log.js'
import { addedDiffLines, findCredentialPatterns } from '@harness/kernel/isolation/worker-boundary.js'
import {
  type DeveloperModelRun,
  readDeveloperModelRuns,
  withDeveloperModelsLine
} from '../driver/developer-dispatch.js'
import { fastForwardedOntoDefaultTip, mergedMovedParent } from '../driver/developer-publication.js'
import { resolveHead } from '../driver/gate-reading.js'
import {
  defaultClassifyAgainstDefaultTip,
  defaultGitWorktreeChangedPaths,
  defaultReadMergedDefaultCommit,
  ensureDefaultTipObject,
  gitOk,
  worktreePathsMatching,
  innerRepositories,
  treeEntriesAt,
  uncommittedPaths,
  withBranchProgramsOff,
  rebuildWorktreeIndex,
  worktreePathsAsAt
} from '../driver/git-defaults.js'
import {
  CopyReadError,
  judgeOwnHistory,
  OwnHistory,
  ownHistoryPath,
  type OwnJudgement,
  refreshOwnHistory
} from '../driver/own-history.js'
import { isHookFolderPath } from '@harness/workflow/tools/task-contract/protected-paths'
import type { EngineDeveloperOperations, PushTaskBranchInput } from './engine-developer-operations.js'
import { sourceReceiptsPath, sourceStoreDir, readRequiredSourceManifest } from '@harness/kernel/source-manifest.js'
import { devToolError } from '@harness/kernel/tools/dev-tools-server.js'
import { OUTSIDE_SURFACE_UNRULED_REASON } from '@harness/workflow/executing/developer/developer-turn-result'
import { isGithubRateLimitError } from '@harness/kernel/adapters/code-host/github/github-rate-limit.js'
import {
  createDeveloperDevToolContext,
  type DeveloperDevToolDeps,
  type DeveloperToolContext,
  forgeOutageRefusal
} from './developer-dev-tools-context.js'
import { bodyErrorsAreOutage } from '../driver/round-assess.js'
import { createFetchDocumentationTool } from '@harness/kernel/tools/fetch-documentation.js'
import { tasksExecutionRoot } from '@harness/kernel/run-paths.js'
import {
  createGitHistory,
  gitGeneratorContext,
  mergeBaseOf,
  produceGeneratedCommit,
  restoreGeneratedOutputs,
  trustedGeneratedOutputs,
  type RestoreGeneratedOutputsOutcome,
  verifyBranchGeneratedOutputs,
  type GeneratedCommitOutcome,
  type GeneratedOutputListener,
  type GeneratedOutputStep,
  type GeneratedOutputEvidence,
  type GeneratorContext,
  type GeneratedOutputsConfig
} from '@harness/workflow/tools/task-contract/generated-output'
import { commitLine, VINAYA_COMMIT_SUMMARIES } from '@harness/workflow/tools/task-contract/brief-validation'
import { readRepoCommitFormat } from '@harness/workflow/integration/config/compose.js'

/** What a turn's publication carries from one tool call to the next; the loop and the Engine each own one. */
export type LivePublicationState = {
  /** The worktree head captured right before the current Developer turn — what the publication check reads the head against. */
  turnPreHead: string | null
  /** The branch's base, recorded on the first publication; a base that changes any other way means the branch was re-pointed. */
  publicationExpectedBase: string | null
  /** The default branch's tip the Developer fast-forwarded onto, until the next landed push. */
  publicationFastForwardBase: string | null
  /** The conflicting files from the last mergeability read, until the next dispatch consumes them. */
  pendingConflictFiles: string[] | null
  /** The pre-push hook's own refusal text from the most recent refused push; cleared on a landed push. */
  lastPushRefusal: string | null
  /** Whether the current turn called any publication tool. */
  turnPublicationAttempted: boolean
  /** The refusal the turn's last publication attempt returned, else `null`. */
  turnPublicationRefusal: string | null
}

export function createLivePublicationState(publicationExpectedBase: string | null = null): LivePublicationState {
  return {
    turnPreHead: null,
    publicationExpectedBase,
    publicationFastForwardBase: null,
    pendingConflictFiles: null,
    lastPushRefusal: null,
    turnPublicationAttempted: false,
    turnPublicationRefusal: null
  }
}

/** Runs `git push` for the task branch from its worktree, throwing `PushHookRefusal` for a refused pre-push hook and `LeasePushRejected` for a refused lease; supplied by the runner, which owns the push's output handling. */
export type PushBranch = (worktreePath: string, branch: string, lease?: string) => void

type PushTaskBranchWithLeaseInput = Parameters<EngineDeveloperOperations['pushTaskBranchWithLease']>[0]
type PushOperation = 'branch-push' | 'branch-lease-push'
type PushProof = 'passed' | 'refused' | 'rejected' | 'unstarted' | 'interrupted' | null
type PushFailure = {
  ok: false
  refusal: string
  hook: boolean
  lease: boolean
  uncertain?: boolean
  outage?: boolean
  /** The Broker refused the push for a protected administrative path. */
  protectedPath?: boolean
}

/** Engine-only transport and authority. Both callbacks name the controller's repository. */
export type EnginePublication = {
  remoteUrl: string | null
  /** Stable repository identity for recovery when the controller changes transport. */
  traceRepositoryUrl?: string
  readHead: () => string | null
  push: (input: PushTaskBranchInput, tracePath: string, lease?: string) => void
}

/** What the publication helpers read: the task, its branch and worktree, and the state one turn carries. */
export type LivePublicationScope = {
  /** The operations the context reads; each runner supplies its own (the real ones, or a test's fakes). */
  d: EngineDeveloperOperations
  task: number
  branch: string
  repo: { owner: string; repo: string } | null
  worktree: string
  /** The runtime directory the task's control files live under. */
  runtimeRoot: string
  loopLogPath: string
  state: LivePublicationState
  /** The agent that runs the Developer's turns; the merge before a turn reads its configuration paths. */
  agent?: AgentVendor
}

/** A task's generated-output evidence file, directly under the runtime root. */
export const generatedOutputEvidencePath = (runtimeRoot: string, task: string | number): string =>
  join(runtimeRoot, 'generated-output', `${task}.jsonl`)

/** A task's generated-output observations file, directly under the runtime root. */
export const generatedOutputObservationsPath = (runtimeRoot: string, task: string | number): string =>
  join(runtimeRoot, 'generated-output', `${task}.observations.jsonl`)

/**
 * The controller's generated-output control for one task: `produce` runs the
 * registered generators over the pinned head and commits changed output as a
 * separate trailer-marked commit; `verify` returns the paths a verified
 * generated commit accounts for entirely, judged by the default branch's own
 * list and the controller's own record of what it committed.
 */
export type GeneratedOutputControl = {
  /** The optional listener is told each step; a control that takes none, or a stand-in that ignores it, stays valid. */
  produce: (head: string, onStep?: GeneratedOutputListener) => GeneratedCommitOutcome
  verify: (head: string, onStep?: GeneratedOutputListener) => ReadonlySet<string>
  /** Every path the default branch's configuration declares as a generated output: the loop owns these paths. */
  outputPaths?: () => ReadonlySet<string>
  /**
   * Puts a Developer's edit to a declared output under the git hook folder back in the worktree and the index, making
   * no commit: it runs before the Developer's commit, which would otherwise run the edited hook.
   */
  restoreHooksBeforeCommit?: (head: string) => RestoreGeneratedOutputsOutcome
  /** Puts a Developer's own edit to a declared output back (a new commit, never a rewrite) before `produce` runs. */
  restore?: (head: string) => RestoreGeneratedOutputsOutcome
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`

/** The driver line for one step of the regeneration or of a repeated proof; the same words on every agent. */
export function generatedStepWords(step: GeneratedOutputStep): string {
  if (step.step === 'start') return `Regenerating the generated files: ${step.generators.join(', ')}`
  if (step.step === 'generator') {
    const took = `took ${seconds(step.elapsedMs)}`
    if (step.ending === 'committed')
      return `Generator ${step.generator}: made a new commit ${step.detail ?? ''}; ${took}`
    if (step.ending === 'current') return `Generator ${step.generator}: its output is already current; ${took}`
    if (step.ending === 'nothing') return `Generator ${step.generator}: nothing to do (${step.detail ?? ''}); ${took}`
    return `Generator ${step.generator}: refused (${step.detail ?? ''}); ${took}`
  }
  const took = `took ${seconds(step.elapsedMs)}`
  return step.result === 'proven'
    ? `Proved generated commit ${step.sha} of generator ${step.generator} again: it holds; ${took}`
    : `Proved generated commit ${step.sha} of generator ${step.generator} again: refused (${step.detail ?? ''}); ${took}`
}

/** A listener that writes each step as one driver line; a line that cannot be written is dropped, never raised. */
export function driverLogListener(loopLogPath: string): GeneratedOutputListener {
  return (step) => {
    try {
      appendDriverLine(loopLogPath, generatedStepWords(step))
    } catch {
      // The log is a view: a write that fails changes no commit, exemption, refusal or push.
    }
  }
}

/**
 * The default branch's tip as the remote at `remoteUrl` reports it, present in the worktree: what the declared
 * generated outputs and the put-back's base are read from. A local ref such as `origin/main` is the Developer's to
 * move. Empty when the tip cannot be read, so nothing is exempted.
 */
export function remoteDefaultRefs(
  worktree: string,
  remoteUrl: string | null,
  d: { readDefaultBranchTip: (remoteUrl: string | null) => string | null }
): string[] {
  const tip = d.readDefaultBranchTip(remoteUrl)
  return tip !== null && ensureDefaultTipObject(worktree, tip, remoteUrl) ? [tip] : []
}

/** The control for one task's worktree: trusted config from the default branch, evidence under the runtime root. */
export function createGeneratedOutputControl(options: {
  worktree: string
  runtimeRoot: string
  task: number
  /** Default-branch refs to read `vinaya.config.json` from, newest knowledge first. */
  trustedRefs: () => readonly string[]
  scratchParent?: string
  /** Replaces the `bun` program a generator runs over an extracted tree; tests stand in for the installer and the package writer. */
  runProgram?: GeneratorContext['runProgram']
}): GeneratedOutputControl {
  const history = createGitHistory(options.worktree)
  const evidencePath = generatedOutputEvidencePath(options.runtimeRoot, options.task)
  const observationsPath = generatedOutputObservationsPath(options.runtimeRoot, options.task)
  /** The first trusted default-branch ref that holds the configuration: the tip the candidate has merged. */
  const trustedRef = (): string | null =>
    options.trustedRefs().find((ref) => history.bytes(ref, 'vinaya.config.json') !== null) ?? null
  const trustedConfig = (): GeneratedOutputsConfig | null => {
    for (const ref of options.trustedRefs()) {
      const bytes = history.bytes(ref, 'vinaya.config.json')
      if (bytes === null) continue
      const parsed = trustedGeneratedOutputs(bytes.toString('utf8'))
      return parsed !== null && parsed.ok ? parsed.value : null
    }
    return null
  }
  const readEvidence = (): GeneratedOutputEvidence[] => {
    if (!existsSync(evidencePath)) return []
    const out: GeneratedOutputEvidence[] = []
    for (const line of readFileSync(evidencePath, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        out.push(JSON.parse(line) as GeneratedOutputEvidence)
      } catch {
        // A torn line records nothing: its commit earns no exemption.
      }
    }
    return out
  }
  const declaredPaths = (): Set<string> => new Set(Object.values(trustedConfig() ?? {}).flat())
  // The first line of the controller's own commit in a project that declares a format; absent keeps the default.
  const ownCommitHeader = (kind: 'regenerate' | 'restore'): { header?: string } => {
    const format = readRepoCommitFormat(options.worktree)
    const header = format ? commitLine(format, VINAYA_COMMIT_SUMMARIES[kind]) : null
    return header === null ? {} : { header }
  }
  return {
    outputPaths: declaredPaths,
    restoreHooksBeforeCommit: (head) => {
      const paths = [...declaredPaths()].filter(isHookFolderPath)
      const ref = trustedRef()
      if (paths.length === 0 || ref === null) return { ok: true, restored: [] }
      // With a merge open, the commit being merged is what the next commit starts those paths from.
      const incoming = gitOk(options.worktree, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
      const base = mergeBaseOf(options.worktree, ref, incoming ?? head)
      if (base === null) return { ok: true, restored: [] }
      const evidence = readEvidence()
      return restoreGeneratedOutputs({
        worktree: options.worktree,
        base,
        head,
        paths,
        history,
        evidence,
        commit: false
      })
    },
    restore: (head) => {
      const paths = declaredPaths()
      const ref = trustedRef()
      if (paths.size === 0 || ref === null) return { ok: true, restored: [] }
      const base = mergeBaseOf(options.worktree, ref, head)
      if (base === null) return { ok: true, restored: [] }
      const evidence = readEvidence()
      return restoreGeneratedOutputs({
        worktree: options.worktree,
        base,
        head,
        paths: [...paths],
        history,
        evidence,
        ...ownCommitHeader('restore')
      })
    },
    produce: (head, onStep) => {
      const config = trustedConfig()
      if (config === null || Object.keys(config).length === 0) return { ok: true, committed: null }
      return produceGeneratedCommit({
        worktree: options.worktree,
        commit: head,
        config,
        history,
        ...ownCommitHeader('regenerate'),
        ...(onStep ? { onStep } : {}),
        ...(options.scratchParent ? { scratchParent: options.scratchParent } : {}),
        // The default branch's tip as merged into the candidate: the base a generator measures its trigger against.
        context: (parent) => {
          const ref = trustedRef()
          return {
            ...gitGeneratorContext(
              options.worktree,
              parent,
              ref === null ? null : mergeBaseOf(options.worktree, ref, parent)
            ),
            ...(options.runProgram ? { runProgram: options.runProgram } : {})
          }
        },
        // The controller records each generator's trigger, elapsed time and output digest beside its evidence.
        recordObservation: (observation) => {
          mkdirSync(dirname(observationsPath), { recursive: true })
          appendFileSync(observationsPath, `${JSON.stringify({ task: options.task, head, ...observation })}\n`)
        },
        recorded: readEvidence,
        recordEvidence: (evidence) => {
          mkdirSync(dirname(evidencePath), { recursive: true })
          appendFileSync(evidencePath, `${JSON.stringify(evidence)}\n`)
        }
      })
    },
    verify: (head, onStep) => {
      const config = trustedConfig()
      if (config === null || Object.keys(config).length === 0) return new Set()
      for (const ref of options.trustedRefs()) {
        if (history.bytes(ref, 'vinaya.config.json') === null) continue
        return verifyBranchGeneratedOutputs({
          cwd: options.worktree,
          baseRef: ref,
          head,
          evidence: readEvidence(),
          ...(onStep ? { onStep } : {}),
          ...(options.runProgram ? { runProgram: options.runProgram } : {}),
          ...(options.scratchParent ? { scratchParent: options.scratchParent } : {})
        }).exempt
      }
      return new Set()
    }
  }
}

/** The authenticated non-scope ruling that continued a halted run: its identity and kind. */
export type NonScopeContinuation = { rulingId: string; kind: string }

export type LiveDeveloperContextParams = LivePublicationScope & {
  enginePublication?: EnginePublication
  /** Engine v2 only: the controller's generated-output transaction and verification. Absent means no generated commit. */
  generatedOutputs?: GeneratedOutputControl
  /**
   * Reads the ruling that continued the run, from trusted controller state: `null` when the run was not continued by
   * a ruling or the ruling moves scope, the ruling otherwise; throws when it cannot be read. Absent means no guard.
   */
  readContinuation?: () => NonScopeContinuation | null | Promise<NonScopeContinuation | null>
  /**
   * Reads the repository's `scopeBoundary` mode from the default branch's configuration. Called only when a path lies
   * outside the Surface after a non-scope ruling. Absent, or a throw, means `refuse`.
   */
  scopeBoundary?: () => 'refuse' | 'record'
  /**
   * Stands in for parts of the controller's copy of the history: the wait before the remote is tried again, and the
   * time limit of its git commands. Absent, the real ones.
   */
  ownCopy?: { retryWait?: () => Promise<void>; timeoutMs?: number }
  /** Controller recovery of a landed effect. This call cannot start or retry a push. */
  reconcileOnly?: boolean
  agent: AgentVendor
  /** The review round a publication is recorded under, read at each call. */
  round: () => number
  /** Loop-resident helpers the context calls, passed in so this module never imports the loop at run time. */
  helpers: {
    ownChangesRangeBase: (worktreePath: string, pushedBase: string | null) => string | null
    defaultGitWorktreeUntrackedPaths: (worktreePath: string) => string[]
    worktreeCheckEnv: (input: {
      branch: string
      prNumber: number | null
      body: string | null
      head?: string | null
    }) => Record<string, string>
  }
}

/** How long a call waits before it tries a remote that did not answer once more. */
const REMOTE_RETRY_WAIT_MS = 10_000

type DriverWrite = <T>(call: () => Promise<T>) => Promise<T>

/** Lets `attributeDriverToolCalls` attribute a context's writes of its copy of the history to the driver. */
const ownCopyWriters = new WeakMap<DeveloperToolContext, (write: DriverWrite) => void>()

type OwnRefusal = { ok: false; error: ReturnType<typeof devToolError> }
/** Whose change each file is: `own` is the judgement over the controller's copy, `null` where none is made. */
type Judged = { ok: true; own: OwnJudgement | null; declared: ReadonlySet<string> } | OwnRefusal

export function createLiveDeveloperContext(params: LiveDeveloperContextParams): DeveloperToolContext {
  const {
    d,
    task,
    branch,
    repo,
    worktree,
    runtimeRoot: root,
    loopLogPath,
    state,
    helpers,
    round,
    agent: dispatchAgent
  } = params
  const scope: LivePublicationScope = params
  const prNumberNow = (): number | null => d.findOpenPrForBranch(branch)?.number ?? null
  const modelRuns = (): DeveloperModelRun[] => readDeveloperModelRuns(root, task)
  const issueTitle = async (): Promise<string> => {
    try {
      return await d.fetchIssueTitle(task)
    } catch {
      return `[task ${task}]`
    }
  }
  const safeRemoteHead = (): string | null => {
    if (params.enginePublication) return params.enginePublication.readHead()
    try {
      return d.resolveHead(branch)
    } catch {
      return null
    }
  }
  // One comparison point for every publication check: the default-branch
  // commit the turn merged in, else the conflict-retry's `origin/main`,
  // else the last pushed head. `extraPaths` are paths the turn rolled back
  // to an older default-branch state, which the merged commit cannot show.
  const defaultRemoteUrl =
    params.enginePublication?.remoteUrl ?? (repo ? `https://github.com/${repo.owner}/${repo.repo}.git` : null)
  // A conflict retry is measured from the default branch: its tip as the remote reports it, never the local ref the
  // Developer can move. Only a repository with no remote address has nothing but that ref.
  const conflictBase = (): string | null =>
    defaultRemoteUrl === null ? 'origin/main' : (remoteDefaultRefs(worktree, defaultRemoteUrl, d)[0] ?? null)
  const publicationRange = (remoteHead: string | null): { base: string | null; extraPaths: string[] } => {
    const pushedBase =
      state.publicationFastForwardBase ??
      helpers.ownChangesRangeBase(worktree, pushedCommitRangeBase(remoteHead, state.publicationExpectedBase))
    const merged = d.readMergedDefaultCommit(worktree, pushedBase, defaultRemoteUrl)
    if (merged) return { base: merged.commit, extraPaths: merged.regressedPaths }
    return {
      base: state.pendingConflictFiles !== null ? conflictBase() : pushedBase,
      extraPaths: []
    }
  }
  const publicationChangedPaths = (range: { base: string | null; extraPaths: string[] }): string[] => [
    ...new Set([...(range.base ? d.gitWorktreeChangedPaths(worktree, range.base) : []), ...range.extraPaths])
  ]
  const committedPaths = (remoteHead: string | null): string[] => publicationChangedPaths(publicationRange(remoteHead))
  // Read before the protected changes are judged, so no hook or monitor of the worktree may start.
  const worktreeChangedPaths = (remoteHead: string | null): string[] =>
    withBranchProgramsOff(() => {
      const unpushed = d.readUnpushedWorkDetail(worktree)
      const range = publicationRange(remoteHead)
      const diffPaths = publicationChangedPaths(range)
      const extraDirtyPaths = range.base ? helpers.defaultGitWorktreeUntrackedPaths(worktree) : unpushed.dirtyFiles
      return [...new Set([...diffPaths, ...extraDirtyPaths])]
    })
  const prChangedPaths = async (): Promise<string[] | null> => {
    const head = d.readWorktreeHead(worktree)
    if (head === null) return null
    try {
      const base = await d.gitMergeBase(head)
      const { paths, dirty } = withBranchProgramsOff(() => ({
        paths: d.gitWorktreeChangedPaths(worktree, base),
        dirty: d.readUnpushedWorkDetail(worktree).dirtyFiles
      }))
      const changed = [...new Set([...paths, ...dirty])]
      return changed.length > 0 ? changed : null
    } catch {
      return null
    }
  }
  // Converts an earlier-layout body before an Evidence refresh. A task that cannot be read or a code host that does
  // not answer leaves the body as it is to be tried again; only a body the checks refuse asks for a new one.
  const convertForRefresh = async (
    prNumber: number,
    live: string
  ): Promise<{ ok: false; error: ReturnType<typeof devToolError> } | null> => {
    const failed = (
      errorClass: 'dependency_unavailable' | 'policy_refusal',
      effectState: 'not_started' | 'uncertain',
      check: string,
      error: unknown,
      fix: string
    ) => {
      const reason = error instanceof Error ? error.message : String(error)
      return isGitHubOutageText(reason)
        ? forgeOutageRefusal(check, reason, effectState)
        : { ok: false as const, error: devToolError(errorClass, 'same_attempt', effectState, check, reason, fix) }
    }
    const again = 'Call refresh_evidence again; the pull request body is converted first.'
    let linked: LinkedTask
    try {
      linked = await readLinkedTask(() => d.readLinkedTask(task))
    } catch (error) {
      return failed('dependency_unavailable', 'not_started', 'linked-task', unreadableTaskReason(error), again)
    }
    let converted: string
    try {
      converted = await governedBody({ ...scope, d: { ...d, readLinkedTask: async () => linked } }, live)
    } catch (error) {
      const fix = 'Replace the body with update_pull_request_body, then call refresh_evidence again.'
      return failed('policy_refusal', 'not_started', 'pr-body', error, fix)
    }
    try {
      await d.updatePrBody({ prNumber, body: converted, repo })
    } catch (error) {
      return failed('dependency_unavailable', 'uncertain', 'pr-body', error, again)
    }
    return null
  }
  // The Principal scope boundary check: `null` when the run was not continued by a non-scope ruling, or when every
  // changed path lies inside the frozen Surface; otherwise the refusal naming the first path outside it and the ruling.
  // A continuation or Surface that cannot be read refuses too — the guard never passes on a failed read.
  const scopeBoundaryRefusal = async (
    readContinuation: () => NonScopeContinuation | null | Promise<NonScopeContinuation | null>,
    rangeHead: string | null,
    judged: Extract<Judged, { ok: true }>
  ): Promise<{ ok: false; error: ReturnType<typeof devToolError> } | null> => {
    const refuse = (output: string, fix: string, reason?: string) => ({
      ok: false as const,
      error: devToolError('policy_refusal', 'same_attempt', 'not_started', 'scope-boundary', output, fix, reason)
    })
    let continuation: NonScopeContinuation | null
    try {
      continuation = await readContinuation()
    } catch (err) {
      return refuse(
        `the ruling that continued this run could not be read: ${err instanceof Error ? err.message : String(err)}`,
        'Stop and report the failed read; no change publishes until the continuing ruling can be read.'
      )
    }
    if (continuation === null) return null
    const surface = d.resolveTaskSurface ? await d.resolveTaskSurface(task) : null
    if (surface === null)
      return refuse(
        `the task's Surface could not be read, so the next change cannot be compared with it (continuing ruling ${continuation.rulingId}, kind ${continuation.kind})`,
        'Stop and report the failed Surface read; no change publishes until it can be read.'
      )
    const { rulingId, kind } = continuation
    return withBranchProgramsOff(() => {
      // A path the default branch itself moved is no task change: it is exempt, as the push classification exempts it.
      let exempt = new Set<string>()
      const { own } = judged
      const tip = own ? null : d.readDefaultBranchTip(defaultRemoteUrl)
      const committedHead = own ? null : d.readWorktreeHead(worktree)
      if (own && !own.stale) {
        // An uncommitted edit is the task's, whatever the committed content of its path is.
        const committed = own.changedPaths.filter((path) => !own.uncommitted.has(path))
        const classified = own.history.classify(own.head, own.tip, committed)
        exempt = new Set([...classified.sameAsTip, ...classified.mainDrift])
      } else if (tip !== null && committedHead !== null) {
        const classified = d.classifyAgainstDefaultTip(
          worktree,
          committedHead,
          tip,
          committedPaths(rangeHead),
          defaultRemoteUrl
        )
        if (classified !== null) exempt = new Set([...classified.sameAsTip, ...classified.mainDrift])
      }
      // A path the default branch declares as a generated output is the loop's own: a Developer edit there is put back
      // and regenerated before the push, so it is never compared with the Surface.
      const declared = judged.declared
      const outside = (own ? own.changedPaths : worktreeChangedPaths(rangeHead)).filter(
        (path) =>
          !exempt.has(path) &&
          !declared.has(path) &&
          !surface.in.some((glob) => globCoversPath(glob, normalizeTouchedPath(path)))
      )
      if (outside.length === 0) return null
      let mode: 'refuse' | 'record' = 'refuse'
      try {
        mode = params.scopeBoundary?.() ?? 'refuse'
      } catch {
        mode = 'refuse'
      }
      if (mode === 'record') {
        // A protected administrative path the Surface does not cover is refused at the push, never recorded here.
        const recordable = outside.filter((path) => blockingPaths([path], surface).length === 0)
        for (const path of recordable) {
          appendDriverLine(
            loopLogPath,
            `Publishing \`${path}\` outside the task's Surface, recorded as added after the ruling \`${rulingId}\` (scopeBoundary record)`,
            'working'
          )
        }
        if (recordable.length > 0) {
          try {
            recordRulingMarks(root, task, recordable, rulingId)
          } catch (err) {
            return refuse(
              `the ruling mark for ${recordable.map((path) => `\`${path}\``).join(', ')} could not be written: ${err instanceof Error ? err.message : String(err)}`,
              'Stop and report the failed write; no change publishes until the mark can be recorded.'
            )
          }
        }
        return null
      }
      return refuse(
        `${outside.map((path) => `\`${path}\``).join(', ')} lie outside the task's Surface, and the ruling that continued this run (${rulingId}, kind ${kind}) does not widen it.`,
        'Stop before publishing these paths: keep the change inside the Surface, or report that the Principal must rule widen-surface for them. A continue, answer or other non-scope ruling never authorizes an out-of-Surface edit.',
        // Read by the controller: after this refusal a request to widen the Surface reaches the Principal.
        OUTSIDE_SURFACE_UNRULED_REASON
      )
    })
  }
  let driverUnpushedCommit: { sha: string; parent: string | null } | null = null
  // The base of `driverUnpushedCommit` — a merge commit the driver made
  // moves it past the recorded base, and retrying that same head is no
  // re-pointed branch.
  let driverUnpushedCommitBase: string | null = null
  // The remote's default-branch tip, read only when the head moved and
  // equals it — the one case the fast-forward exception can accept.
  const readFastForwardTip = (worktreeHead: string | null): { sha: string; recordedHeadIsAncestor: boolean } | null => {
    if (worktreeHead === null || state.turnPreHead === null || worktreeHead === state.turnPreHead) return null
    const tip = d.readDefaultBranchTip(defaultRemoteUrl)
    if (tip === null || tip !== worktreeHead) return null
    let recordedHeadIsAncestor = false
    try {
      recordedHeadIsAncestor = d.gitIsAncestor(state.turnPreHead, tip)
    } catch {
      recordedHeadIsAncestor = false
    }
    return { sha: tip, recordedHeadIsAncestor }
  }
  // Ancestry facts for a base that moved off the expected one; an unreadable
  // fact reads false, so the base stays refused.
  const readParentMergeFacts = (
    worktreeHead: string | null,
    base: string | null,
    recordedHead: string | null,
    expectedBase: string | null
  ) => {
    if (worktreeHead === null || base === null || expectedBase === null || base === expectedBase) return null
    const tip = d.readDefaultBranchTip(defaultRemoteUrl)
    if (tip === null) return null
    const isAncestor = (a: string | null, b: string): boolean => {
      if (a === null) return true
      try {
        return d.gitIsAncestor(a, b)
      } catch {
        return false
      }
    }
    return {
      expectedBaseIsAncestorOfBase: isAncestor(expectedBase, base),
      baseIsOnDefaultBranch: isAncestor(base, tip),
      recordedHeadIsAncestorOfHead: isAncestor(recordedHead, worktreeHead),
      baseIsAncestorOfHead: isAncestor(base, worktreeHead)
    }
  }
  // The protected administrative paths among `paths` the task's Surface
  // does not cover — exactly what the Broker's protected-path check refuses.
  const blockingPaths = (paths: readonly string[], surface: IssueSurface | null): string[] =>
    paths.filter(
      (path) =>
        vinayaProtectedPathPolicy().isProtected(normalizeTouchedPath(path)) &&
        !surfaceNamesProtectedPath(surface?.in ?? [], normalizeTouchedPath(path))
    )
  const generatedOutputStop = (reason: string) => ({
    ok: false as const,
    error: devToolError(
      'policy_refusal',
      'same_attempt',
      'not_started',
      'generated-output',
      reason,
      'Your committed work is preserved and nothing was published. Report the stop; do not hand-edit the generated output.'
    )
  })
  const unresolvedBase = () => ({
    ok: false as const,
    error: devToolError(
      'dependency_unavailable',
      'same_attempt',
      'not_started',
      'credential-scan',
      'the branch base could not be resolved before publication',
      'Restore the branch base and call publish_changes again.'
    )
  })
  // The one refusal of a protected change the Surface does not name, whether it comes before the commit or from the
  // Broker at the push.
  const protectedPathRefusal = (
    refusal: string,
    files: readonly string[],
    effectState: 'not_started' | 'not_committed'
  ) => {
    const text = [
      refusal,
      `Protected files this publication changes and the task's Surface does not name:\n${files.map((path) => `- \`${path}\``).join('\n')}`,
      'Nothing was pushed. Do one of these:\n1. Restore each file as the default branch has it (delete a file the default branch does not have), then call publish_changes again.\n2. If the task cannot be done without the change, end the turn with a `needs_ruling` result whose decisions include `widen_surface`, naming each file.'
    ].join('\n\n')
    return {
      ok: false as const,
      error: devToolError(
        'policy_refusal',
        'same_attempt',
        effectState,
        'protected-path',
        text,
        'Restore the named files and call publish_changes again, or end the turn with a request to widen the Surface that names them.'
      )
    }
  }
  // The blocking paths that are no change of the task: what only the default branch moved, what a merge left open
  // brings in as it is, and what a verified generated commit wrote.
  const notTheTasksOwn = (blocking: readonly string[], own: OwnJudgement | null): Set<string> => {
    const exempt = new Set<string>()
    // Over a default branch that could not be refreshed, no path counts as the default branch's.
    if (own?.stale) return exempt
    const head = own ? own.head : d.readWorktreeHead(worktree)
    const tip = own ? own.tip : d.readDefaultBranchTip(defaultRemoteUrl)
    // The commit of an open merge counts only when it is the default branch's own.
    let incoming = own?.incoming ?? null
    if (own === null && mergeInProgress(worktree)) {
      const mergeHead = gitOk(worktree, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
      if (mergeHead !== null && d.readMergedDefaultCommit(worktree, null, defaultRemoteUrl)?.commit === mergeHead)
        incoming = mergeHead
    }
    const dirty = own
      ? own.uncommitted
      : new Set(uncommittedPaths(worktree) ?? d.readUnpushedWorkDetail(worktree).dirtyFiles)
    const committed = incoming === null ? blocking.filter((path) => !dirty.has(path)) : []
    if (head !== null && tip !== null && committed.length > 0) {
      const classified = own
        ? own.history.classify(head, tip, committed)
        : d.classifyAgainstDefaultTip(worktree, head, tip, committed, defaultRemoteUrl)
      for (const path of [...(classified?.sameAsTip ?? []), ...(classified?.mainDrift ?? [])]) exempt.add(path)
    }
    // Every other path is judged by what the worktree holds now, not by the last commit.
    const byContent = blocking.filter((path) => !committed.includes(path))
    const asAt = (commit: string): string[] =>
      own
        ? worktreePathsMatching(worktree, own.history.entries(commit, byContent), byContent)
        : worktreePathsAsAt(worktree, commit, byContent)
    if (byContent.length > 0) {
      if (incoming !== null) for (const path of asAt(incoming)) exempt.add(path)
      if (tip !== null && (own !== null || ensureDefaultTipObject(worktree, tip, defaultRemoteUrl)))
        for (const path of asAt(tip)) exempt.add(path)
    }
    // A control that declares its outputs has them exempted by name already, so no generator is rerun here.
    const control = params.generatedOutputs
    if (head !== null && control && !control.outputPaths && blocking.some((path) => !exempt.has(path)))
      for (const path of control.verify(head, driverLogListener(loopLogPath)))
        if (committed.includes(path)) exempt.add(path)
    return exempt
  }
  // A repository inside the worktree that the default branch does not record: the refusal naming its folder, or `null`.
  // The default branch is read from the remote, never from a ref the Developer can move.
  const innerRepositoryRefusal = () =>
    withBranchProgramsOff(() => {
      try {
        const found = innerRepositories(worktree)
        const paths = [...new Set([...found.indexed, ...found.untracked])]
        if (paths.length === 0 && found.unnameable.length === 0) return null
        const tip = defaultRemoteUrl === null ? 'origin/main' : d.readDefaultBranchTip(defaultRemoteUrl)
        const recorded =
          tip !== null && (defaultRemoteUrl === null || ensureDefaultTipObject(worktree, tip, defaultRemoteUrl))
            ? treeEntriesAt(worktree, tip, paths)
            : null
        if (recorded === null) throw new Error('the default branch could not be read')
        const own = paths.filter((path) => !recorded.get(path)?.startsWith('160000 '))
        if (own.length === 0 && found.unnameable.length === 0) return null
        const named = (folders: readonly string[]) => folders.map((path) => `\`${path}\``).join(', ')
        const held: string[] = []
        const ways: string[] = []
        if (own.length > 0) {
          held.push(`the worktree holds a repository of its own that the default branch does not record: ${named(own)}`)
          ways.push(
            'Remove each named folder, or its `.git` (folder or file), then make the same call again. For one already staged or committed whose files you keep, also run `git rm -r --cached <folder>`.'
          )
        }
        // A name no git command can carry is one the loop cannot stage or look up, recorded or not.
        if (found.unnameable.length > 0) {
          held.push(
            `the worktree holds a repository under a folder name that is not valid UTF-8, which no git command of the loop can name: ${named(found.unnameable)}`
          )
          ways.push('Give each such folder a UTF-8 name, or remove its `.git`, then make the same call again.')
        }
        return {
          ok: false as const,
          error: devToolError(
            'policy_refusal',
            'same_attempt',
            'not_started',
            'inner-repository',
            `${held.join('; ')}; nothing was staged, committed, built or checked`,
            ways.join(' ')
          )
        }
      } catch (err) {
        return {
          ok: false as const,
          error: devToolError(
            'dependency_unavailable',
            'same_attempt',
            'not_started',
            'inner-repository',
            `the repositories inside the worktree could not be judged: ${firstErrorLine(err instanceof Error ? err.message : String(err), 'git gave no error text')}`,
            'Restore a readable worktree and default branch and make the same call again.'
          )
        }
      }
    })
  // Whose change a path is, is decided over the controller's own copy of the history when the Engine's own operations
  // are asked; a context whose operations are supplied to it makes no copy.
  const usesOwnCopy =
    d.readMergedDefaultCommit === defaultReadMergedDefaultCommit &&
    d.gitWorktreeChangedPaths === defaultGitWorktreeChangedPaths &&
    d.classifyAgainstDefaultTip === defaultClassifyAgainstDefaultTip
  let driverWrite: DriverWrite = (call) => call()
  // Two calls never write the copy at once.
  let copyQueue: Promise<unknown> = Promise.resolve()
  const retryWait =
    params.ownCopy?.retryWait ?? (() => new Promise<void>((done) => setTimeout(done, REMOTE_RETRY_WAIT_MS)))
  const ownRefusal = (output: string): OwnRefusal => ({
    ok: false,
    error: devToolError(
      'policy_refusal',
      'same_attempt',
      'not_started',
      'own-history',
      `${output}; so whose change each file is could not be decided, and nothing was built, committed or pushed`,
      "Restore the worktree's own git folder (no graft, shallow file or missing object) and make the same call again."
    )
  })
  const declaredNow = (): ReadonlySet<string> => params.generatedOutputs?.outputPaths?.() ?? new Set<string>()
  // Whether a copy that may be out of date shows nothing a fresh one could refuse.
  const showsNothingToRefuse = async (own: OwnJudgement, declared: ReadonlySet<string>): Promise<boolean> => {
    const paths = own.changedPaths.filter((path) => !declared.has(path))
    const surface = d.resolveTaskSurface ? await d.resolveTaskSurface(task) : null
    if (surface === null) return paths.length === 0
    return (
      blockingPaths(paths, surface).length === 0 &&
      beyondSurfacePaths(paths.map(normalizeTouchedPath), surface).length === 0
    )
  }
  const judgeOverCopy = async (rangeHead: string | null): Promise<Judged> => {
    if (defaultRemoteUrl === null)
      return ownRefusal('no address of the configured remote is known, so no copy of the history can be made')
    const head = d.readWorktreeHead(worktree)
    if (head === null) return ownRefusal('the head of the worktree could not be read')
    const dir = ownHistoryPath(root, task)
    let outage = ''
    for (const attempt of [1, 2]) {
      if (attempt === 2) await retryWait()
      const refreshed = await driverWrite(() =>
        refreshOwnHistory({
          dir,
          remoteUrl: defaultRemoteUrl,
          branch,
          worktree,
          head,
          ...(params.ownCopy?.timeoutMs === undefined ? {} : { timeoutMs: params.ownCopy.timeoutMs })
        })
      )
      if (refreshed.kind === 'refused') return ownRefusal(refreshed.reason)
      if (refreshed.kind === 'unwritable')
        return forgeOutageRefusal(
          'own-history',
          `the controller's own copy of the history could not be written: ${refreshed.reason}`,
          'not_started'
        )
      if (refreshed.kind === 'no-default-branch') {
        outage = `the configured remote did not answer and there is no copy of the history yet: ${refreshed.reason}`
        continue
      }
      const history = new OwnHistory(dir)
      const stale = refreshed.remoteFailure !== null
      let own: OwnJudgement
      try {
        own = await driverWrite(async () =>
          withBranchProgramsOff(() =>
            judgeOwnHistory({
              history,
              worktree,
              head,
              stale,
              fromPushed: rangeHead !== null,
              fastForwardBase: state.publicationFastForwardBase,
              conflictRetry: state.pendingConflictFiles !== null
            })
          )
        )
      } catch (err) {
        // A copy git cannot read is made afresh by the next call; a failure of the worktree keeps it.
        if (err instanceof CopyReadError) await driverWrite(async () => history.discard())
        return ownRefusal(
          `the changes could not be listed: ${firstErrorLine(err instanceof Error ? err.message : String(err), 'git gave no error text')}`
        )
      }
      if (!stale) {
        const declared = withBranchProgramsOff(declaredNow)
        await driverWrite(async () => history.saveDeclaredOutputs(declared))
        return { ok: true, own, declared }
      }
      const declared = history.declaredOutputs()
      if (await showsNothingToRefuse(own, declared)) return { ok: true, own, declared }
      outage = `the configured remote did not answer, and the copy of the history from before shows changes it cannot settle: ${refreshed.remoteFailure}`
    }
    return forgeOutageRefusal('own-history', outage, 'not_started')
  }
  const judgeChanges = (rangeHead: string | null): Promise<Judged> => {
    if (!usesOwnCopy) return Promise.resolve({ ok: true, own: null, declared: withBranchProgramsOff(declaredNow) })
    const next = copyQueue.then(() => judgeOverCopy(rangeHead))
    copyQueue = next.catch(() => {})
    return next
  }
  const unlistedRefusal = (err: unknown): OwnRefusal => ({
    ok: false,
    error: devToolError(
      'dependency_unavailable',
      'same_attempt',
      'not_started',
      'protected-path',
      `the changed files could not be listed, so the protected changes could not be judged: ${firstErrorLine(err instanceof Error ? err.message : String(err), 'git gave no error text')}`,
      'Restore a readable worktree and make the same call again.'
    )
  })
  // Asked before a call builds, commits, checks or refreshes Evidence: a protected change that the task's Surface
  // does not name is refused while nothing of the branch has run. The refusal at the push stays behind it.
  const protectedChangeRefusal = async (rangeHead: string | null, known?: Extract<Judged, { ok: true }>) => {
    const inner = innerRepositoryRefusal()
    if (inner !== null) return inner
    try {
      withBranchProgramsOff(() => rebuildWorktreeIndex(worktree))
      const judged = known ?? (await judgeChanges(rangeHead))
      if (!judged.ok) return judged
      return await judgeProtected(rangeHead, judged)
    } catch (err) {
      return unlistedRefusal(err)
    }
  }
  const judgeProtected = async (rangeHead: string | null, { own, declared }: Extract<Judged, { ok: true }>) => {
    if (own === null && withBranchProgramsOff(() => publicationRange(rangeHead).base) === null)
      return {
        ok: false as const,
        error: devToolError(
          'dependency_unavailable',
          'same_attempt',
          'not_started',
          'branch-base',
          'the branch base could not be resolved, so the protected changes could not be judged',
          'Restore the branch base and make the same call again.'
        )
      }
    const changed = own ? own.changedPaths : worktreeChangedPaths(rangeHead)
    // A declared generated output is the loop's own: a Developer edit there is put back, not refused.
    const protectedPaths = blockingPaths(changed, null).filter((path) => !declared.has(path))
    if (protectedPaths.length === 0) return null
    let surface: IssueSurface | null
    try {
      surface = (await (d.readTaskSurface ?? d.resolveTaskSurface)?.(task)) ?? null
    } catch (error) {
      const reason = firstErrorLine(
        error instanceof Error ? error.message : String(error),
        'the read gave no error text'
      )
      const refused = {
        ok: false as const,
        error: devToolError(
          'dependency_unavailable',
          'after_reset',
          'not_started',
          'protected-path',
          `the task's Surface could not be read, so the protected changes could not be judged: ${reason}`,
          'Make the same call again once the task Issue can be read.'
        )
      }
      // The error itself, for the run's own pause: not enumerable, so it never reaches the agent's tool result.
      return Object.defineProperty(refused, 'cause', { value: error })
    }
    const blocking = blockingPaths(protectedPaths, surface)
    if (blocking.length === 0) return null
    const exempt = withBranchProgramsOff(() => notTheTasksOwn(blocking, own))
    const ownPaths = blocking.filter((path) => !exempt.has(path))
    const first = ownPaths[0]
    if (first === undefined) return null
    const line = new ProtectedPathError(first, vinayaBrokerPolicies().roles.surfaceOwner).message
    return protectedPathRefusal(line, ownPaths, 'not_started')
  }
  // A main-drift rebase or lease push that could not land: nothing was
  // pushed, and the Developer is told to merge the default branch at that
  // tip, the same instruction a merge conflict carries.
  const mainDriftConflict = (tip: string, files: readonly string[], reason: string) => {
    const fileList =
      files.length > 0 ? files.map((file) => `- ${file}`).join('\n') : '(no specific file could be determined)'
    const text = [
      `The default branch moved a protected path this task never changed, so the driver tried to rebase \`${branch}\` onto main ${tip} and could not: ${reason}. Nothing was pushed.`,
      `Merge the default branch at that tip without committing it: run \`git merge --no-commit ${tip}\` from this worktree, resolve the conflicting file(s) below, then call \`publish_changes\` again — it makes the merge commit. Conflicting file(s):`,
      fileList
    ].join('\n\n')
    state.lastPushRefusal = text
    return {
      ok: false as const,
      error: devToolError(
        'conflict',
        'same_attempt',
        'not_committed',
        'main-drift-rebase',
        text,
        `Run \`git merge --no-commit ${tip}\`, resolve the conflicting file(s), then call publish_changes again.`
      )
    }
  }
  // A refused push: the pre-push hook's own text goes back to the
  // Developer; any other refusal (a Broker refusal, a git failure) is
  // raised, as it always was — except the Broker's protected-path refusal,
  // which goes back to the Developer naming every such file and the way on.
  const pushRefused = (
    push: { refusal: string; hook: boolean; lease?: boolean; outage?: boolean; protectedPath?: boolean },
    protectedFiles: readonly string[]
  ) => {
    if (params.enginePublication && push.lease) {
      return {
        ok: false as const,
        error: devToolError(
          'policy_refusal',
          'same_attempt',
          'not_committed',
          'task-branch-push',
          push.refusal,
          'Resolve the remote branch divergence before publishing again.'
        )
      }
    }
    if (push.protectedPath) return protectedPathRefusal(push.refusal, protectedFiles, 'not_committed')
    if (!push.hook) throw new Error(`task branch push failed outside the pre-push hook: ${push.refusal}`)
    state.lastPushRefusal = push.refusal
    // The hook's own text decides it: a refusal that carries the code host's rate-limit wording waits for the reset
    // and is never counted against the Developer; any other refusal keeps its fix-and-retry disposition.
    const rateLimited = isGithubRateLimitError(push.refusal)
    // A refusal the hook's whole output showed to be only the code host's outage waits for the host as well, and the
    // tally counts it as neither a refusal nor a success.
    if (!rateLimited && push.outage === true) return forgeOutageRefusal('pre-push-hook', push.refusal, 'not_committed')
    return {
      ok: false as const,
      error: devToolError(
        'policy_refusal',
        rateLimited ? 'after_reset' : 'same_attempt',
        'not_committed',
        'pre-push-hook',
        push.refusal,
        rateLimited
          ? "The pre-push hook was refused by the code host's rate limit. The push waits for the rate limit to reset; report it as blocked with tooling_unavailable."
          : 'Fix what the pre-push hook refused, then call publish_changes again.'
      )
    }
  }
  const deps: DeveloperDevToolDeps = {
    readPublicationCheckInput: async () => {
      const worktreeHead = d.readWorktreeHead(worktree)
      const base = await readPublicationBase(scope, worktreeHead)
      const defaultBranchTip = readFastForwardTip(worktreeHead)
      // A fast-forward onto the default branch's tip re-records the base
      // and the head at that tip, here, so this check and every later one
      // in the turn compare against it and measure changed paths from it.
      if (
        fastForwardedOntoDefaultTip({
          worktreeHead,
          recordedHead: state.turnPreHead,
          base,
          defaultBranchTip
        })
      ) {
        const tip = defaultBranchTip!.sha
        state.turnPreHead = tip
        state.publicationExpectedBase = tip
        state.publicationFastForwardBase = tip
      }
      const recordedHead = state.turnPreHead
      const expectedBase =
        driverUnpushedCommit !== null && worktreeHead === driverUnpushedCommit.sha && driverUnpushedCommitBase !== null
          ? driverUnpushedCommitBase
          : state.publicationExpectedBase
      // The Developer merged the moved default branch into the task branch:
      // the ancestry facts decide it, and the base and head are re-recorded
      // so every later check measures changed paths from the new base.
      const parentMerge = readParentMergeFacts(worktreeHead, base, recordedHead, expectedBase)
      if (parentMerge !== null && mergedMovedParent({ recordedHead, base, expectedBase, parentMerge })) {
        state.turnPreHead = worktreeHead
        state.publicationExpectedBase = base
        state.publicationFastForwardBase = base
      }
      const remoteHead = safeRemoteHead()
      const checkingPending =
        params.enginePublication &&
        worktreeHead !== null &&
        worktreeHead === remoteHead &&
        pendingPushOperation(root, task, branch, worktreeHead)
      return {
        worktreeBranch: d.readWorktreeBranch(worktree),
        expectedBranch: branch,
        worktreeHead,
        recordedHead,
        remoteHead,
        driverUnpushedCommit,
        defaultBranchTip,
        parentMerge,
        base,
        expectedBase,
        changedPaths: worktreeChangedPaths(checkingPending ? null : remoteHead),
        surface: d.resolveTaskSurface ? await d.resolveTaskSurface(task) : null
      }
    },
    commitFormat: () => readRepoCommitFormat(worktree),
    commitAndPush: async (header) => {
      const headerCredentials = findCredentialPatterns(header, 'the proposed commit header')
      if (headerCredentials.length > 0) {
        return {
          ok: false,
          error: devToolError(
            'policy_refusal',
            'same_attempt',
            'not_started',
            'credential-scan',
            `recognized credential pattern(s) in commit header: ${headerCredentials.map((finding) => finding.pattern).join(', ')}`,
            'Remove the credential-shaped value from the commit header.'
          )
        }
      }
      // While a merge is open, a file it put in conflict must hold no conflict marker: checked before anything is
      // staged, since staging a file ends git's own record that it was in conflict.
      if (mergeInProgress(worktree)) {
        const refuseMarkers = (output: string) => ({
          ok: false as const,
          error: devToolError(
            'policy_refusal',
            'same_attempt',
            'not_started',
            'conflict-markers',
            output,
            'Resolve each named file, removing every conflict marker, then call publish_changes again.'
          )
        })
        let marked: string[]
        try {
          marked = withBranchProgramsOff(() => openMergeFilesWithMarkers(worktree))
        } catch (err) {
          return refuseMarkers(
            `the files of the open merge could not be checked for conflict markers: ${err instanceof Error ? err.message : String(err)}`
          )
        }
        if (marked.length > 0)
          return refuseMarkers(
            `the open merge still holds git's conflict markers in ${marked.map((path) => `\`${path}\``).join(', ')}; nothing was committed or pushed`
          )
      }
      const remoteHeadBefore = safeRemoteHead()
      const engine = params.enginePublication
      const headBefore = d.readWorktreeHead(worktree)
      const unpushed = withBranchProgramsOff(() => {
        rebuildWorktreeIndex(worktree)
        return d.readUnpushedWorkDetail(worktree)
      })
      let pending = engine && headBefore !== null ? pendingPushOperation(root, task, branch, headBefore) : null
      if (
        pending &&
        engine &&
        headBefore !== null &&
        headBefore !== remoteHeadBefore &&
        unpushed.dirtyFiles.length > 0
      ) {
        const proof = pushTraceProof(publicationTracePath(root, task, engine, pending, branch, headBefore), pending)
        // A known refusal, or a push that never started sending, permits a Developer to commit the fix as a new intent.
        // A stopped lease push does not: its head is a rebased one, which goes back before the next turn instead.
        const stoppedLeasePush = pending === 'branch-lease-push' && proof === 'interrupted'
        if (provesNothingSent(proof) && !stoppedLeasePush) pending = null
      }
      if (params.reconcileOnly && (pending === null || headBefore !== remoteHeadBefore))
        return {
          ok: false,
          error: devToolError(
            'conflict',
            'same_attempt',
            'uncertain',
            'branch-push-reconciliation',
            `could not settle the effect for ${headBefore ?? 'an unreadable head'} with the task ref at ${remoteHeadBefore ?? 'no head'}`,
            'Read the task branch on the controller repository before continuing.'
          )
        }
      // A landed push can already be at HEAD on re-entry. Use the task base for the gates
      // when settling its pending effect, so a match cannot make the checked range empty.
      const rangeHead = pending && headBefore === remoteHeadBefore ? null : remoteHeadBefore
      let judged: Judged
      try {
        judged = await judgeChanges(rangeHead)
      } catch (err) {
        return unlistedRefusal(err)
      }
      if (!judged.ok) return judged
      // The Principal scope boundary: after a non-scope ruling continued the run, the next change may not reach
      // outside the frozen task Surface. Checked before the commit, over every path the push would carry — dirty
      // files and commits already made locally alike.
      if (pending === null && params.readContinuation !== undefined) {
        const read = params.readContinuation
        const found = judged
        const refusal = await scopeBoundaryRefusal(read, rangeHead, found)
        if (refusal !== null) return refusal
      }
      // A push already sent is settled; anything else is judged before the build and the commit.
      if (pending === null) {
        const refusal = await protectedChangeRefusal(rangeHead, judged)
        if (refusal !== null) return refusal
      }
      // A call that only settles a sent push commits nothing, so it builds nothing either.
      if (pending === null && unpushed.dirtyFiles.length > 0) d.buildVendoredCliIfMissing(worktree)
      const scanBase = judged.own ? judged.own.base : publicationRange(rangeHead).base
      if (scanBase === null) return unresolvedBase()
      if (judged.own) ensureDefaultTipObject(worktree, judged.own.tip, defaultRemoteUrl)
      const diff = withBranchProgramsOff(() => d.gitWorktreeDiffText(worktree, scanBase))
      if (diff === null) {
        return {
          ok: false,
          error: devToolError(
            'dependency_unavailable',
            'same_attempt',
            'not_started',
            'credential-scan',
            'the added diff lines could not be read before publication',
            'Restore a readable worktree and call publish_changes again.'
          )
        }
      }
      const credentials = findCredentialPatterns(addedDiffLines(diff), 'the added worktree diff')
      if (credentials.length > 0) {
        return {
          ok: false,
          error: devToolError(
            'policy_refusal',
            'same_attempt',
            'not_started',
            'credential-scan',
            `recognized credential pattern(s): ${credentials.map((finding) => finding.pattern).join(', ')}`,
            'Remove the credential-shaped addition before publishing.'
          )
        }
      }
      // A merge of the default branch resolved to the branch's own content
      // leaves no dirty file but still needs its merge commit.
      const settling = pending !== null
      let committing = !settling && (unpushed.dirtyFiles.length > 0 || mergeInProgress(worktree))
      let putBack: string[] = []
      // A hand edit of a generated hook is put back before the commit, which would otherwise run it.
      if (committing && headBefore !== null) {
        const restored = withBranchProgramsOff(() => params.generatedOutputs?.restoreHooksBeforeCommit?.(headBefore))
        if (restored && !restored.ok) return generatedOutputStop(restored.reason)
        if (restored?.ok && restored.restored.length > 0) {
          putBack = restored.restored
          committing =
            withBranchProgramsOff(() => d.readUnpushedWorkDetail(worktree).dirtyFiles.length > 0) ||
            mergeInProgress(worktree)
        }
      }
      if (committing) {
        const committed = d.commitWorktree(worktree, header)
        if (!committed.ok) {
          return {
            ok: false,
            error: devToolError(
              'policy_refusal',
              'same_attempt',
              'not_started',
              committed.check,
              committed.output,
              'Fix what the commit hook refused, then call publish_changes again.'
            )
          }
        }
      }
      const developerHead = d.readWorktreeHead(worktree)
      if (settling && developerHead !== headBefore)
        throw new Error('the local head moved during publication reconciliation')
      let intendedHead = developerHead
      if (developerHead !== null && (developerHead !== remoteHeadBefore || settling)) {
        // A commit made by this tool remains valid work if the push hook
        // refuses. Remember it so the next call can retry that same head.
        if (committing) {
          state.turnPreHead = developerHead
          driverUnpushedCommit = { sha: developerHead, parent: remoteHeadBefore }
          driverUnpushedCommitBase = await readPublicationBase(scope, developerHead)
        }
        // Controller-generated output: the proven generator output becomes its
        // own commit after the Developer's work. A stop here keeps that work
        // committed and publishes nothing; a rerun makes no second commit.
        if (!settling && params.generatedOutputs) {
          // A Developer's own edit to a declared output, committed or not, is put back first, so the generator
          // writes the path from the content its lineage starts at and the edit never reaches the Surface check.
          let generatorInput: string = developerHead
          const restore = params.generatedOutputs.restore?.(developerHead)
          if (restore && !restore.ok) {
            return generatedOutputStop(restore.reason)
          }
          if (restore?.ok && restore.restored.length > 0) {
            putBack = [...new Set([...putBack, ...restore.restored])]
            const restoredHead = d.readWorktreeHead(worktree)
            if (restoredHead !== null && restoredHead !== developerHead) {
              generatorInput = restoredHead
              intendedHead = restoredHead
              state.turnPreHead = restoredHead
              driverUnpushedCommit = { sha: restoredHead, parent: remoteHeadBefore }
            }
          }
          const made = params.generatedOutputs.produce(generatorInput, driverLogListener(loopLogPath))
          if (!made.ok) {
            return generatedOutputStop(made.reason)
          }
          const generatedHead = d.readWorktreeHead(worktree)
          if (generatedHead !== null && generatedHead !== generatorInput) {
            intendedHead = generatedHead
            state.turnPreHead = generatedHead
            driverUnpushedCommit = { sha: generatedHead, parent: remoteHeadBefore }
          }
        }
        const localHead: string = intendedHead ?? developerHead
        const surface = d.resolveTaskSurface ? await d.resolveTaskSurface(task) : null
        // The push is judged by the same decision as the call was, asked again when the head moved since.
        let atPush: Judged = judged
        if (judged.own && judged.own.head !== localHead) {
          atPush = await judgeChanges(rangeHead)
          if (!atPush.ok) return atPush
        }
        const own = atPush.ok ? atPush.own : null
        if (own && own.head !== localHead)
          return ownRefusal(`the head of the worktree moved from ${localHead} to ${own.head} during the publication`)
        let changedPaths = own
          ? own.changedPaths
          : withBranchProgramsOff(() => publicationChangedPaths(publicationRange(rangeHead)))
        // Measured against the default branch's tip as the remote reports
        // it: a path equal to that tip is no task change, and a blocking
        // protected path only the default branch moved is drift the driver
        // rebases away rather than refusing. An unreadable tip, or a
        // classification git cannot answer, keeps every path counted.
        const tip = own ? (own.stale ? null : own.tip) : d.readDefaultBranchTip(defaultRemoteUrl)
        const classified =
          tip === null
            ? null
            : own
              ? own.history.classify(localHead, tip, changedPaths)
              : d.classifyAgainstDefaultTip(worktree, localHead, tip, changedPaths, defaultRemoteUrl)
        if (classified !== null) {
          const sameAsTip = new Set(classified.sameAsTip)
          changedPaths = changedPaths.filter((path) => !sameAsTip.has(path))
        }
        const changedWorkflows = changedPaths.filter((path) => path.startsWith('.github/workflows/'))
        // A path a verified generated commit accounts for entirely is the
        // controller's own output, proven by rerunning its generator; it is
        // no Developer change for the protected-path policy to refuse.
        const generated = params.generatedOutputs
          ? params.generatedOutputs.verify(localHead, driverLogListener(loopLogPath))
          : new Set<string>()
        if (generated.size > 0) changedPaths = changedPaths.filter((path) => !generated.has(path))
        const blocking = blockingPaths(changedPaths, surface)
        const mainDrift = new Set(classified?.mainDrift ?? [])
        // The task's own protected changes: what only the default branch moved is not the Developer's to restore.
        const ownBlocking = blocking.filter((path) => !mainDrift.has(path))
        const pushInput = {
          task,
          branch,
          sha: localHead,
          touchedPaths: changedPaths,
          surface,
          round: round(),
          agent: dispatchAgent,
          repo,
          worktreePath: worktree
        }
        const governedPush = (input: PushTaskBranchInput, operation: PushOperation, lease?: string) => {
          if (!engine) throw new Error('Engine publication transport is missing')
          return pushTaskBranchThroughBroker(input, null, operation, lease, {
            publication: engine,
            runtimeRoot: root,
            recoveryOnly:
              params.reconcileOnly === true ||
              (settling && (localHead === remoteHeadBefore || operation === 'branch-lease-push'))
          })
        }
        // A draft opened beside the reviewers would run changed workflow files before anyone has read them. Closing
        // it would leave the branch dead to the pre-push check, so the push is refused and nothing changes. A path the
        // Surface does not cover is left to the protected-path refusal.
        if (changedWorkflows.some((path) => !ownBlocking.includes(path))) {
          const refusal = openDraftRefusal(d, branch)
          if (refusal !== null) return pushRefused({ refusal, hook: false }, ownBlocking)
        }
        if (engine && pending) {
          const push = governedPush(pushInput, pending)
          if (!push.ok) return pushRefused(push, ownBlocking)
        } else if (tip !== null && blocking.length > 0 && blocking.every((path) => mainDrift.has(path))) {
          if (engine && remoteHeadBefore !== null && !d.gitIsAncestor(remoteHeadBefore, localHead))
            return mainDriftConflict(
              tip,
              [],
              `the remote branch's ${remoteHeadBefore} is not an ancestor of ${localHead}`
            )
          const rebased = d.rebaseOntoDefaultTip(worktree, tip, defaultRemoteUrl)
          if (!rebased.ok) return mainDriftConflict(tip, rebased.conflictFiles, rebased.reason)
          let rebasedPaths: string[]
          if (own) {
            const again = await judgeChanges(null)
            if (!again.ok || again.own === null) {
              d.restoreWorktreeHead(worktree, localHead)
              return again.ok ? ownRefusal('the rebased commits could not be judged') : again
            }
            rebasedPaths = again.own.changedPaths
          } else rebasedPaths = d.gitWorktreeChangedPaths(worktree, tip)
          const rebasedInput = {
            ...pushInput,
            sha: rebased.head,
            touchedPaths: rebasedPaths.filter((path) => !generated.has(path))
          }
          // Written down before the push: a push stopped with the computer leaves only this to go back to.
          if (engine && remoteHeadBefore !== null)
            writeLeaseRebase(root, task, {
              before: localHead,
              rebased: rebased.head,
              trace: publicationTracePath(root, task, engine, 'branch-lease-push', branch, rebased.head),
              remoteUrl: engine.remoteUrl
            })
          const push = engine
            ? governedPush(
                rebasedInput,
                remoteHeadBefore === null ? 'branch-push' : 'branch-lease-push',
                remoteHeadBefore ?? undefined
              )
            : remoteHeadBefore === null
              ? { ...d.pushTaskBranch(rebasedInput), lease: false }
              : d.pushTaskBranchWithLease({
                  ...rebasedInput,
                  expectedRemoteHead: remoteHeadBefore
                })
          if (!push.ok) {
            if ('uncertain' in push && push.uncertain) {
              state.turnPreHead = rebased.head
              state.publicationExpectedBase = tip
              return pushRefused(push, ownBlocking)
            }
            // Nothing landed: the branch goes back to the head the
            // Developer published from, so the recorded head and base
            // still describe it and the next publication starts over.
            const restored = d.restoreWorktreeHead(worktree, localHead)
            if (restored) removeLeaseRebase(root, task)
            const restoreNote = restored
              ? ''
              : `; the worktree could not be moved back from the rebased ${rebased.head} to ${localHead}, so run \`git reset --keep ${localHead}\` before publishing again`
            if (push.lease) {
              return mainDriftConflict(
                tip,
                [],
                `the lease push was refused because the remote branch is no longer at ${remoteHeadBefore}: ${push.refusal}${restoreNote}`
              )
            }
            if (!restored && push.hook)
              return pushRefused({ ...push, refusal: `${push.refusal}${restoreNote}` }, ownBlocking)
            return pushRefused(push, ownBlocking)
          }
          // The rebased head landed on the tip: re-record the head and the
          // base there, as the fast-forward rule does, so the next
          // publication check compares against them.
          removeLeaseRebase(root, task)
          state.turnPreHead = rebased.head
          intendedHead = rebased.head
          state.publicationExpectedBase = tip
          state.publicationFastForwardBase = tip
          appendDriverLine(
            loopLogPath,
            `Rebased ${branch} onto main ${tip} (${localHead} → ${rebased.head}) and pushed${remoteHeadBefore === null ? '' : ' with lease'}`,
            'done'
          )
        } else {
          const push = engine ? governedPush(pushInput, 'branch-push') : d.pushTaskBranch(pushInput)
          if (!push.ok) return pushRefused(push, ownBlocking)
        }
        state.lastPushRefusal = null
      }
      driverUnpushedCommit = null
      driverUnpushedCommitBase = null
      state.publicationFastForwardBase = null
      const pushedHead = (engine ? intendedHead : (d.readWorktreeHead(worktree) ?? developerHead)) ?? ''
      // A successful commit+push advances the worktree head. Move the
      // recorded pre-turn head forward to it so a SECOND (and third)
      // `publish_changes` in the same turn sees an unmoved head
      // (`checkPublicationPreconditions` compares `worktreeHead` against
      // `recordedHead`) rather than refusing on the very commit this tool
      // just made — a Developer may publish more than once per turn.
      if (pushedHead) state.turnPreHead = pushedHead
      // The publication pushed, so a base it moved forward (a merge from
      // the default branch) becomes the one later checks expect.
      if (pushedHead) await resolvePublicationBase(scope, pushedHead)
      await syncBeyondSurfaceRecord(scope, prNumberNow())
      return {
        ok: true,
        result: {
          pushedHead,
          ...(putBack.length > 0
            ? {
                note: `Your edit to generated output ${putBack.join(', ')} was dropped: the path is put back to its base content and the controller regenerates it.`
              }
            : {})
        }
      }
    },
    completeBody: async (body, known) => {
      let linked: LinkedTask
      try {
        linked = known ?? (await readLinkedTask(() => d.readLinkedTask(task)))
      } catch (error) {
        const reason = unreadableTaskReason(error)
        return isGitHubOutageText(reason)
          ? forgeOutageRefusal('linked-task', reason, 'not_started')
          : {
              ok: false,
              error: devToolError(
                'dependency_unavailable',
                'same_attempt',
                'not_started',
                'linked-task',
                reason,
                'Call this tool again once the task Issue can be read; nothing was saved or sent.'
              )
            }
      }
      const completed = completeTaskBody(body, linked)
      return completed.ok
        ? completed
        : {
            ok: false,
            error: devToolError(
              'policy_refusal',
              'same_attempt',
              'not_started',
              'pr-body',
              completed.reason,
              'Fix the body and call this tool again; the pull request keeps its previous body.'
            )
          }
    },
    validatePrBody: async (body, title) => {
      const bodyCredentials = findCredentialPatterns(body, 'the proposed PR body')
      if (bodyCredentials.length > 0) {
        return {
          ok: false,
          reason: `credential-scan: recognized credential pattern(s): ${bodyCredentials.map((finding) => finding.pattern).join(', ')}`,
          code: 'other'
        }
      }
      const changedFiles = await prChangedPaths()
      if (changedFiles === null) {
        return {
          ok: false,
          reason: 'could not resolve the task’s changed files against its PR base',
          code: 'changed-files-unreadable'
        }
      }
      const errors = await d.validatePrBodyForCreate({
        body,
        title: title ?? (await issueTitle()),
        changedFiles,
        branch,
        baseBranch: 'main'
      })
      return errors.length === 0
        ? { ok: true }
        : {
            ok: false,
            reason: errors.map((e) => `${e.check}: ${e.message}`).join('; '),
            code: errors[0]?.group ?? 'other',
            ...(bodyErrorsAreOutage(errors) ? { outage: true } : {})
          }
    },
    openPullRequest: async (title, body) => {
      const titleCredentials = findCredentialPatterns(title, 'the proposed PR title')
      if (titleCredentials.length > 0) {
        return {
          ok: false,
          error: devToolError(
            'policy_refusal',
            'same_attempt',
            'not_started',
            'credential-scan',
            `recognized credential pattern(s) in PR title: ${titleCredentials.map((finding) => finding.pattern).join(', ')}`,
            'Remove the credential-shaped value from the PR title.'
          )
        }
      }
      const existingPr = prNumberNow()
      if (existingPr !== null) {
        return {
          ok: false,
          error: devToolError(
            'conflict',
            'same_attempt',
            'not_started',
            'pr-exists',
            `pull request ${existingPr} is already open for branch ${branch}`,
            'Use update_pull_request_body to replace its body.'
          )
        }
      }
      const openedPr = d.openTaskPullRequest({
        task,
        branch,
        title,
        // A record of `[live]` runs is the driver's alone: none exists before the pull request does.
        body: carryLiveRecord(await withBeyondSurfaceRecord(scope, withDeveloperModelsLine(body, modelRuns())), null),
        round: round(),
        agent: dispatchAgent,
        repo
      })
      if (openedPr === null) {
        return {
          ok: false,
          error: devToolError(
            'internal',
            'new_attempt',
            'uncertain',
            'pr-open',
            'the pull-request open could not be confirmed',
            'Reconcile the forge state before calling open_pull_request again.'
          )
        }
      }
      return {
        ok: true,
        result: { prNumber: openedPr.number, ...(openedPr.url ? { url: openedPr.url } : {}) }
      }
    },
    updatePullRequestBody: async (body) => {
      const prNumber = prNumberNow()
      if (prNumber === null) {
        return {
          ok: false,
          error: devToolError(
            'dependency_unavailable',
            'same_attempt',
            'not_started',
            'no-open-pr',
            `no open pull request for branch ${branch}`,
            'Open the pull request with open_pull_request first.'
          )
        }
      }
      // The `VINAYA:LIVE` record is the driver's: the live body's record is
      // carried over, so an agent edit to it never survives. A live body
      // that cannot be read keeps none — the next live run writes it.
      let currentBody: string | null
      try {
        currentBody = d.fetchPrBody(prNumber)
      } catch {
        currentBody = null
      }
      await d.updatePrBody({
        prNumber,
        body: carryLiveRecord(
          await withBeyondSurfaceRecord(scope, withDeveloperModelsLine(body, modelRuns())),
          currentBody
        ),
        repo
      })
      return { ok: true, result: { prNumber } }
    },
    refreshEvidence: async () => {
      const prNumber = prNumberNow()
      if (prNumber === null) {
        return {
          ok: false,
          error: devToolError(
            'dependency_unavailable',
            'same_attempt',
            'not_started',
            'no-open-pr',
            `no open pull request for branch ${branch}`,
            'Open the pull request with open_pull_request first.'
          )
        }
      }
      const refusal = await protectedChangeRefusal(null)
      if (refusal !== null) return refusal
      // The Evidence writer changes only its own region: a body of the earlier layout is converted first, whole.
      let live: string | null
      try {
        live = d.fetchPrBody(prNumber)
      } catch {
        live = null
      }
      if (live !== null && isEarlierLayout(live)) {
        const converted = await convertForRefresh(prNumber, live)
        if (converted !== null) return converted
      }
      const result = await d.refreshPrEvidence({
        worktreePath: worktree,
        prNumber,
        round: round(),
        repo
      })
      await syncBeyondSurfaceRecord(scope, prNumber)
      return { ok: true, result }
    },
    readPullRequest: async () => ({
      ok: true,
      result: await d.readPrView({ branch, repo })
    }),
    innerRepositoryRefusal: async () => innerRepositoryRefusal(),
    // A worktree check judges the whole candidate, including changes carried by a previously pushed commit.
    protectedChangeRefusal: async () => protectedChangeRefusal(null),
    runChecks: async () => {
      const refusal = await protectedChangeRefusal(safeRemoteHead())
      if (refusal !== null) return refusal
      const pr = await d.readPrView({ branch, repo })
      const env = helpers.worktreeCheckEnv({
        branch,
        prNumber: pr.prNumber,
        body: pr.body,
        head: pr.head
      })
      return { ok: true, result: await d.runWorktreeChecks(worktree, env) }
    },
    fetchDocumentation: createFetchDocumentationTool({
      receiptsPath: sourceReceiptsPath(sourceStoreDir(root, task)),
      manifest: () => readRequiredSourceManifest(sourceStoreDir(root, task)),
      ...(d.fetchDocumentationDeps ? { deps: d.fetchDocumentationDeps } : {})
    }),
    onPublicationAttempt: (result) => {
      state.turnPublicationAttempted = true
      state.turnPublicationRefusal = result.ok
        ? null
        : `${result.error.errorClass}/${result.error.retryDisposition}/${result.error.effectState}: ${result.error.check}: ${result.error.output}`
    }
  }
  const context = createDeveloperDevToolContext(deps)
  ownCopyWriters.set(context, (write) => {
    driverWrite = write
  })
  return context
}

const rulingMarksPath = (runtimeRoot: string, task: number): string =>
  join(taskControlDir(runtimeRoot, task), 'beyond-surface-rulings.json')

/** Each path recorded as published after a non-scope ruling, with that ruling's identity, from the task's control state; `{}` when none or unreadable. */
function readRulingMarks(runtimeRoot: string, task: number): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(rulingMarksPath(runtimeRoot, task), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return Object.create(null)
    const marks: Record<string, string> = Object.create(null)
    for (const [path, ruling] of Object.entries(parsed)) if (typeof ruling === 'string') marks[path] = ruling
    return marks
  } catch {
    return Object.create(null)
  }
}

/** Records `paths` as published after `rulingId` in the task's control state, so a restarted driver still marks them. The first ruling recorded for a path stays. */
function recordRulingMarks(runtimeRoot: string, task: number, paths: readonly string[], rulingId: string): void {
  const marks = readRulingMarks(runtimeRoot, task)
  for (const path of paths) if (marks[path] === undefined) marks[path] = rulingId
  mkdirSync(taskControlDir(runtimeRoot, task), { recursive: true })
  writeFileSync(rulingMarksPath(runtimeRoot, task), `${JSON.stringify(marks, null, 2)}\n`)
}

/** Why a push of changed workflow files may not go while a draft is open, or null when none is open. */
function openDraftRefusal(d: EngineDeveloperOperations, branch: string): string | null {
  let draft: number | null
  try {
    draft = d.findOpenDraft?.(branch) ?? null
  } catch (error) {
    const why = firstErrorLine(error instanceof Error ? error.message : String(error), 'no error text')
    return `this push changes workflow files and whether a draft pull request is open could not be read: ${why}`
  }
  return draft === null
    ? null
    : `this push changes workflow files while draft pull request #${draft} is open, which would run them before any review. Take the workflow change back, or return needs_ruling; do not close the draft, which would leave the branch unable to take any push.`
}

/** Why a title or body may not be written to the code host: a credential-shaped value in it. Null when none is. */
export function credentialRefusal(title: string | null, body: string): string | null {
  const findings = [
    ...(title === null ? [] : findCredentialPatterns(title, 'the proposed PR title')),
    ...findCredentialPatterns(body, 'the proposed PR body')
  ]
  return findings.length === 0
    ? null
    : `credential-scan: recognized credential pattern(s): ${findings.map((finding) => finding.pattern).join(', ')}`
}

/**
 * The driver's own opening of the task's pull request as a draft, from the saved title and body, with the same title
 * scan and body records as the opening after approval.
 */
export async function openDraftPullRequest(
  scope: LivePublicationScope,
  input: { title: string; body: string; round: number; agent: AgentVendor }
): Promise<{ ok: true; pr: number } | { ok: false; reason: string }> {
  const { d, task, branch, repo, runtimeRoot } = scope
  // A text saved before this layout is completed on its way out, as every new one is.
  let staged: string
  try {
    staged = await governedBody(scope, input.body, input.title)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  const recorded = withDeveloperModelsLine(staged, readDeveloperModelRuns(runtimeRoot, task))
  const body = carryLiveRecord(await withBeyondSurfaceRecord(scope, recorded), null)
  const refused = credentialRefusal(input.title, body)
  if (refused !== null) return { ok: false, reason: refused }
  const opened = d.openTaskPullRequest({
    task,
    branch,
    title: input.title,
    body,
    round: input.round,
    agent: input.agent,
    repo,
    draft: true
  })
  return opened === null
    ? { ok: false, reason: 'the draft pull-request open could not be confirmed' }
    : { ok: true, pr: opened.number }
}

/** Puts the final title and body on the draft, carrying the live record the body already holds. */
export async function writeDraftPullRequestBody(
  scope: LivePublicationScope,
  pr: number,
  body: string,
  title?: string
): Promise<void> {
  const { d, task, repo, runtimeRoot } = scope
  let currentBody: string | null
  try {
    currentBody = d.fetchPrBody(pr)
  } catch {
    currentBody = null
  }
  const completed = await governedBody(scope, body, title)
  const recorded = withDeveloperModelsLine(completed, readDeveloperModelRuns(runtimeRoot, task))
  const written = carryLiveRecord(await withBeyondSurfaceRecord(scope, recorded), currentBody)
  const refused = credentialRefusal(title ?? null, written)
  if (refused !== null) throw new Error(refused)
  await d.updatePrBody({ prNumber: pr, body: written, ...(title === undefined ? {} : { title }), repo })
}

/**
 * `body` completed from the linked task for a write of the driver's own, and judged by the body checks when that
 * changed it. Throws with the refusal, so the pull request keeps its previous body.
 */
async function governedBody(scope: LivePublicationScope, body: string, title?: string): Promise<string> {
  const { d, task, branch, worktree } = scope
  return completedForWrite(
    body,
    () => d.readLinkedTask(task),
    async (completed, linked) => {
      const refused = credentialRefusal(title ?? null, completed)
      if (refused !== null) return refused
      const head = d.readWorktreeHead(worktree)
      if (head === null) return 'the task’s changed files could not be read, so the completed body was not checked'
      const base = await d.gitMergeBase(head)
      const changedFiles = withBranchProgramsOff(() => d.gitWorktreeChangedPaths(worktree, base))
      const errors = await d.validatePrBodyForCreate({
        body: completed,
        title: title ?? linked.title,
        changedFiles,
        branch,
        baseBranch: 'main'
      })
      return errors.length === 0 ? null : errors.map((e) => `${e.check}: ${e.message}`).join('; ')
    }
  )
}

/** `body` with its `VINAYA:BEYOND-SURFACE` block rewritten to list every path the task branch changed (from its merge base, the same three-dot diff the `surface-scope` check reads) that the task's Surface does not cover — the driver's own marked region, replaced on every body write the way the `**For:**` line is, so an agent edit to it never survives. The block is written empty when the Surface, the head or the merge base cannot be read, so a list the agent wrote never survives a read failure. */
export async function withBeyondSurfaceRecord(scope: LivePublicationScope, body: string): Promise<string> {
  const { d, task, worktree } = scope
  const surface = d.resolveTaskSurface ? await d.resolveTaskSurface(task) : null
  if (!surface) return withBeyondSurfaceBlock(body, [])
  try {
    const head = d.readWorktreeHead(worktree)
    if (head === null) return withBeyondSurfaceBlock(body, [])
    const base = await d.gitMergeBase(head)
    const marks = readRulingMarks(scope.runtimeRoot, task)
    return withBeyondSurfaceBlock(
      body,
      beyondSurfacePaths(
        withBranchProgramsOff(() => d.gitWorktreeChangedPaths(worktree, base)),
        surface
      ).map((entry) => (marks[entry.path] === undefined ? entry : { ...entry, afterRuling: marks[entry.path] }))
    )
  } catch {
    return withBeyondSurfaceBlock(body, [])
  }
}

/** Rewrite the open pull request's `VINAYA:BEYOND-SURFACE` block after the branch moved — a no-op with no open pull request or no change to the block. Never throws: a failed write is logged, and the next body write records it. */
export async function syncBeyondSurfaceRecord(scope: LivePublicationScope, pr: number | null): Promise<void> {
  const { d, repo, loopLogPath } = scope
  if (pr === null) return
  try {
    const body = d.fetchPrBody(pr)
    const current = isEarlierLayout(body) ? await governedBody(scope, body) : body
    const next = await withBeyondSurfaceRecord(scope, current)
    if (next !== body) await d.updatePrBody({ prNumber: pr, body: next, repo })
  } catch (err) {
    appendRoleLine(
      loopLogPath,
      'dev-review-loop',
      `beyond_surface_update_failed: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

/** The task branch's base (its merge base with the default branch) for `worktreeHead`, recording nothing — the publication check compares it against the base recorded before the attempt, so a refused attempt never moves that expectation. Never throws. */
export async function readPublicationBase(
  scope: LivePublicationScope,
  worktreeHead: string | null
): Promise<string | null> {
  const { d, state } = scope
  if (worktreeHead === null) return state.publicationExpectedBase
  try {
    return await d.gitMergeBase(worktreeHead)
  } catch {
    return null
  }
}

/**
 * O7: read the task branch's base and record it as the expected base when
 * none is recorded yet or it descends from the recorded one — the base a
 * merge from the default branch legitimately moves forward. Called only at
 * a Developer turn start and after a publication that pushed, never from
 * the publication check's input, so a refused rebase cannot advance it.
 * A base that changes any other way means the branch was re-pointed, which
 * the publication check refuses. Never throws.
 */
export async function resolvePublicationBase(
  scope: LivePublicationScope,
  worktreeHead: string | null
): Promise<string | null> {
  const { d, state } = scope
  if (worktreeHead === null) return state.publicationExpectedBase
  const base = await readPublicationBase(scope, worktreeHead)
  if (
    base !== null &&
    (state.publicationExpectedBase === null || d.gitIsAncestor(state.publicationExpectedBase, base))
  ) {
    state.publicationExpectedBase = base
  }
  return base
}

/**
 * Merges the default branch into the task branch before a Developer turn, so
 * the turn starts on current code and the publication base read right after it
 * (`resolvePublicationBase`) already descends from the recorded one. Runs only
 * between turns, never during one. A tip that is already an ancestor, an
 * unreadable tip, a missing worktree or a dirty one change nothing; a clean
 * merge is logged with the old and new head; a conflict is aborted by the merge
 * step, leaving the branch as it was, and its files come back for the turn's
 * prompt. A conflict the Developer's sandbox cannot start is left open by the
 * merge step instead. Never rebases or pushes. Its one reset, and its one throw, come before the merge: a branch
 * left rebased by a stopped lease push goes back first.
 */
export function mergeMovedDefaultBranch(scope: LivePublicationScope): { conflictFiles: string[] | null } {
  return { conflictFiles: mergeMovedDefaultBranchReport(scope).conflictFiles }
}

/** The files the installer reads: the lockfile, every package manifest and the installer's configuration, at any depth. */
const DEPENDENCY_INPUT_NAMES = new Set(['bun.lock', 'package.json', 'bunfig.toml', '.npmrc'])

/**
 * Whether the merge from `oldHead` to `head` added, removed or changed a dependency input. A diff that cannot be
 * read counts as a change, so the worktree is installed rather than left on an install that may be stale.
 */
function mergeChangedDependencyInputs(worktree: string, oldHead: string, head: string): boolean {
  try {
    const out = execFileSync('git', ['-C', worktree, 'diff', '--name-only', '-z', oldHead, head], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return out
      .split('\0')
      .filter(Boolean)
      .some((path) => DEPENDENCY_INPUT_NAMES.has(basename(path)))
  } catch {
    return true
  }
}

/** What the merge before a Developer turn left for the runner. */
export type DefaultBranchMergeReport = {
  /** The files of a conflicting merge that was aborted: the Developer is told to merge. */
  conflictFiles: string[] | null
  /** Whether a merge made or started now changed a dependency input of the worktree. */
  dependencyInputsChanged: boolean
  /** A merge left open for the Developer, with the files still in conflict. */
  openMerge: { files: string[] } | null
  /** The files in conflict that lie in the agent's own configuration paths: no Developer turn may start. */
  unwritableFiles: string[] | null
}

/** What is written down before a rebased branch is pushed with a lease, in the task's control files. */
type LeaseRebase = {
  /** The branch's own commit before the rebase. */
  before: string
  /** The rebased commit the push names. */
  rebased: string
  /** The push's trace file. */
  trace: string
  remoteUrl: string | null
}

const leaseRebasePath = (runtimeRoot: string, task: number): string =>
  join(taskControlDir(runtimeRoot, task), 'lease-push-before-rebase.json')

function writeLeaseRebase(runtimeRoot: string, task: number, record: LeaseRebase): void {
  const path = leaseRebasePath(runtimeRoot, task)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(`${path}.tmp`, JSON.stringify(record))
  renameSync(`${path}.tmp`, path)
}

function readLeaseRebase(runtimeRoot: string, task: number): LeaseRebase | null {
  try {
    const record = JSON.parse(readFileSync(leaseRebasePath(runtimeRoot, task), 'utf8')) as Partial<LeaseRebase>
    return typeof record.before === 'string' && typeof record.rebased === 'string' && typeof record.trace === 'string'
      ? { before: record.before, rebased: record.rebased, trace: record.trace, remoteUrl: record.remoteUrl ?? null }
      : null
  } catch {
    return null
  }
}

function removeLeaseRebase(runtimeRoot: string, task: number): void {
  rmSync(leaseRebasePath(runtimeRoot, task), { force: true })
}

/**
 * A lease push stopped during its pre-push hook sent nothing, so the worktree goes back to the commit it had before
 * the rebase, as after a refused one. Only while the worktree is at the very commit that push named and the remote
 * does not hold it. Throws when the remote cannot be read or changed files stand in the way, so the run stops.
 */
function goBackAfterStoppedLeasePush(scope: LivePublicationScope): void {
  const { d, task, branch, repo, worktree, runtimeRoot, loopLogPath } = scope
  const record = readLeaseRebase(runtimeRoot, task)
  if (record === null || !existsSync(worktree)) return
  const head = d.readWorktreeHead(worktree)
  // Already back, and stopped before the record was removed.
  if (head === record.before) {
    removeLeaseRebase(runtimeRoot, task)
    return
  }
  if (head !== record.rebased || pushTraceProof(record.trace, 'branch-lease-push') !== 'interrupted') return
  const remoteUrl = record.remoteUrl ?? (repo ? `https://github.com/${repo.owner}/${repo.repo}.git` : null)
  if (remoteUrl === null) throw new Error(`no address of the remote is known to read ${branch} from`)
  const remote = execFileSync('git', ['ls-remote', remoteUrl, `refs/heads/${branch}`], {
    // A folder no Developer can put a repository in, whose settings git would obey.
    cwd: '/',
    encoding: 'utf8',
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'pipe']
  }).split(/\s+/)[0]
  if (remote === record.rebased) return
  if (!d.restoreWorktreeHead(worktree, record.before))
    throw new Error(
      `interrupted publication of ${record.rebased}: the branch could not go back to ${record.before} without losing changed files`
    )
  removeLeaseRebase(runtimeRoot, task)
  appendDriverLine(
    loopLogPath,
    `A push with a lease was stopped before it sent anything; ${branch} went back to its commit before the rebase (${record.rebased} → ${record.before})`,
    'done'
  )
}

/**
 * `mergeMovedDefaultBranch` with what the Engine runner also needs: whether the merge it made or started changed a
 * dependency input of the worktree, a merge left open, and the conflicting files the Developer may not write. Throws
 * only where a stopped lease push cannot be settled.
 */
export function mergeMovedDefaultBranchReport(scope: LivePublicationScope): DefaultBranchMergeReport {
  goBackAfterStoppedLeasePush(scope)
  const { d, repo, worktree, branch, loopLogPath, agent } = scope
  const none: DefaultBranchMergeReport = {
    conflictFiles: null,
    dependencyInputsChanged: false,
    openMerge: null,
    unwritableFiles: null
  }
  try {
    if (!existsSync(worktree)) return none
    const remoteUrl = repo ? `https://github.com/${repo.owner}/${repo.repo}.git` : null
    // An open merge is found again even when the default branch cannot be read now.
    const tip = d.readDefaultBranchTip(remoteUrl) ?? (mergeInProgress(worktree) ? 'MERGE_HEAD' : null)
    if (tip === null) return none
    const merge = d.mergeDefaultTip(worktree, tip, remoteUrl, agent)
    if (merge.ok) {
      if (!merge.merged) return none
      appendDriverLine(
        loopLogPath,
        `Merged the default branch ${tip} into ${branch} before the Developer turn (${merge.oldHead} → ${merge.head})`,
        'done'
      )
      return { ...none, dependencyInputsChanged: mergeChangedDependencyInputs(worktree, merge.oldHead, merge.head) }
    }
    if (merge.unwritableFiles) {
      appendDriverLine(
        loopLogPath,
        `Merging the default branch into ${branch} conflicts in ${merge.unwritableFiles.join(', ')}, which the Developer's sandbox may not write; no Developer turn starts`,
        'done'
      )
      return { ...none, unwritableFiles: merge.unwritableFiles }
    }
    if (merge.openMerge) {
      const { oldHead, mergedTip, started } = merge.openMerge
      appendDriverLine(
        loopLogPath,
        `${started ? 'Started' : 'Found'} an open merge of ${mergedTip} into ${branch}; files still in conflict: ${merge.conflictFiles.join(', ') || 'none'}`,
        'done'
      )
      return {
        ...none,
        openMerge: { files: merge.conflictFiles },
        // An open merge moves no head, so the merged tip is what the head is compared with, once: at its start.
        dependencyInputsChanged: started && mergeChangedDependencyInputs(worktree, oldHead, mergedTip)
      }
    }
    if (merge.conflictFiles.length === 0) {
      appendDriverLine(loopLogPath, `Did not merge the default branch ${tip} into ${branch}: ${merge.reason}`, 'done')
      return none
    }
    appendDriverLine(
      loopLogPath,
      `Merging the default branch ${tip} into ${branch} conflicts in ${merge.conflictFiles.join(', ')}; the merge was aborted and the Developer is sent the files`,
      'done'
    )
    return { ...none, conflictFiles: merge.conflictFiles }
  } catch {
    return none
  }
}

/** The record that a dependency install is owed, in the task's control files — never in the worktree. */
export function owedDependencyInstallPath(runtimeRoot: string, task: number): string {
  return join(taskControlDir(runtimeRoot, task), 'owed-dependency-install')
}

/**
 * Installs the worktree's dependencies when a merge changed a dependency input, or when an install owed by an
 * earlier such merge never returned. The owed install is recorded before the install runs and cleared only after it
 * returns, so a failed install throws to the caller and stays owed for the resumed run, whose merge finds the tip
 * already an ancestor and reports nothing merged. While a dependency input is
 * still in conflict (`conflictFiles`) the install is recorded as owed and not run.
 */
export function installDependenciesOwedAfterMerge(
  scope: LivePublicationScope,
  dependencyInputsChanged: boolean,
  conflictFiles: readonly string[] = []
): void {
  const { d, worktree, branch, loopLogPath, runtimeRoot, task } = scope
  const owedPath = owedDependencyInstallPath(runtimeRoot, task)
  if (dependencyInputsChanged) {
    mkdirSync(taskControlDir(runtimeRoot, task), { recursive: true })
    writeFileSync(owedPath, `${branch}\n`)
  }
  if (!existsSync(owedPath) || !existsSync(worktree)) return
  if (conflictFiles.some((path) => DEPENDENCY_INPUT_NAMES.has(basename(path)))) return
  d.installWorktreeDependencies(worktree)
  rmSync(owedPath, { force: true })
  appendDriverLine(loopLogPath, `Installed the dependencies of ${worktree} again before the Developer turn`, 'done')
}

/**
 * The four calls that write effect and ownership records into the control
 * store (commit and push, open pull request, replace the body, refresh
 * evidence) and `fetchDocumentation`, whose read receipt is a protected path
 * the driver writes, run inside `driverToolCall`, so those records are
 * attributed to the driver and a control-store write the worker made between
 * tool calls is still reported. `readPullRequest` and `runChecks` write no
 * control record and stay unwrapped: wrapping a call widens the window in
 * which a concurrent worker write is attributed to the driver.
 */
export function attributeDriverToolCalls(
  context: DeveloperToolContext,
  driverToolCall: <T>(call: () => Promise<T>) => Promise<T>
): DeveloperToolContext {
  // Every call that judges changes writes the copy of the history into the control folder, `runChecks` too.
  ownCopyWriters.get(context)?.(driverToolCall)
  return {
    ...(context.protectedChangeRefusal ? { protectedChangeRefusal: context.protectedChangeRefusal } : {}),
    publishChanges: (header) => driverToolCall(() => context.publishChanges(header)),
    openPullRequest: (title, body, task) => driverToolCall(() => context.openPullRequest(title, body, task)),
    updatePullRequestBody: (body, task) => driverToolCall(() => context.updatePullRequestBody(body, task)),
    refreshEvidence: () => driverToolCall(() => context.refreshEvidence()),
    readPullRequest: () => context.readPullRequest(),
    runChecks: () => context.runChecks(),
    fetchDocumentation: (input) => driverToolCall(() => context.fetchDocumentation(input))
  }
}

export function firstErrorLine(output: string, fallback: string): string {
  return (
    output
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? fallback
  )
}

/** The developer launch record's `runId`, or `null` when no usable record names this task — what the broker context is authenticated from (O3). */
export function developerRunIdFor(
  agent: AgentVendor,
  repo: { owner: string; repo: string } | null,
  task: number
): string | null {
  const parsed = readLaunchRecord('developer', agent, repo, task)
  return parsed.status === 'ok' ? parsed.record.runId : null
}

/** A lease push git refused because the remote branch is no longer at the expected head. */
export class LeasePushRejected extends Error {
  constructor(readonly output: string) {
    super(output)
    this.name = 'LeasePushRejected'
  }
}

/** A refused hook's message: its first failing check's line and, when the bounded output keeps one beneath it (indented), that check's first finding. */
function refusalMessage(output: string): string {
  const lines = output.split('\n').filter((line) => line.trim().length > 0)
  const first = lines[0]?.trim()
  if (!first) return 'pre-push hook refused with no captured output'
  const second = lines[1]
  return second !== undefined && /^\s/.test(second) && /^[✗✘]\s/.test(first) ? `${first} — ${second.trim()}` : first
}

export class PushHookRefusal extends Error {
  constructor(
    readonly output: string,
    /** Whether the hook's whole output showed that only the code host's outage refused the push. */
    readonly outage = false
  ) {
    super(refusalMessage(output))
    this.name = 'PushHookRefusal'
  }
}

function pendingPushOperation(root: string, task: number, branch: string, sha: string): PushOperation | null {
  const store = defaultControlStoreDeps(() => tasksExecutionRoot(root))
  for (const operation of ['branch-lease-push', 'branch-push'] as const) {
    const record = readEffect(store, task, `${operation}-${sha}`)
    if (
      record.status === 'corrupt' ||
      (record.status === 'ok' &&
        record.value.target === scopeTarget(task, `refs/heads/${branch}`) &&
        record.value.status !== 'verified')
    )
      return operation
  }
  return null
}

/** A definitive rejection leaves the Developer free to fix the work on its original branch. */
export function publicationNeedsSettlement(
  root: string,
  task: number,
  branch: string,
  sha: string,
  engine: EnginePublication
): boolean {
  const operation = pendingPushOperation(root, task, branch, sha)
  if (!operation) return false
  const proof = pushTraceProof(publicationTracePath(root, task, engine, operation, branch, sha), operation)
  if (!provesNothingSent(proof)) return true
  if (operation !== 'branch-lease-push' || proof !== 'interrupted') return false
  // A stopped lease push leaves a rebased head: without the commit written down before it, or with the remote already
  // holding that head or unread, it is still to be settled.
  if (readLeaseRebase(root, task)?.rebased !== sha) return true
  try {
    return engine.readHead() === sha
  } catch {
    return true
  }
}

/** Whether the trace proves that the push changed nothing on the remote branch. */
function provesNothingSent(proof: PushProof): boolean {
  return proof === 'refused' || proof === 'rejected' || proof === 'unstarted' || proof === 'interrupted'
}

function publicationTracePath(
  root: string,
  task: number,
  publication: EnginePublication,
  operation: PushOperation,
  branch: string,
  sha: string
): string {
  const id = createHash('sha256')
    .update(JSON.stringify([publication.traceRepositoryUrl ?? publication.remoteUrl, branch, operation, sha]))
    .digest('hex')
  return join(taskControlDir(root, task), 'push-traces', `${id}.jsonl`)
}

/**
 * What the push trace proves about the remote write:
 * - `passed` / `refused`: the pre-push hook ran and exited 0 / non-zero;
 * - `rejected`: the remote refused a lease push;
 * - `unstarted`: the root push session exited non-zero before its pre-push hook ever started. Git runs
 *   that hook before it sends any object or ref update, so this proves no remote write happened —
 *   a push that failed to authenticate or connect, for example;
 * - `interrupted`: a push, plain or with a lease, whose git process is gone, stopped while its pre-push hook ran:
 *   neither the hook nor git has an exit in the trace. Git records the hook's exit before it sends anything, so
 *   nothing was sent;
 * - `null`: nothing provable (a hook with no exit while git may still run, a missing or partial trace).
 */
export function pushTraceProof(
  path: string,
  /** The push the trace is of; only a named one can be proven `interrupted`. */
  operation?: PushOperation,
  isPidAlive: (pid: number) => boolean = defaultIsPidAlive
): PushProof {
  let trace: string
  try {
    trace = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  let session: string | undefined
  let hook: number | undefined
  let rootExit: number | undefined
  let hookEnded = false
  let proof: 'passed' | 'refused' | null = null
  for (const line of trace.split('\n')) {
    try {
      const event = JSON.parse(line) as {
        event?: string
        sid?: string
        child_class?: string
        hook_name?: string
        child_id?: number
        code?: number
      }
      if (event.event === 'vinaya_push_rejected') return 'rejected'
      if (event.event === 'vinaya_hook_refused') return 'refused'
      session ??= event.sid
      if (event.sid !== session) continue
      if (event.event === 'child_start' && event.child_class === 'hook' && event.hook_name === 'pre-push')
        hook = event.child_id
      if (event.event === 'child_exit' && hook !== undefined && event.child_id === hook) {
        hookEnded = true
        if (typeof event.code === 'number') proof = event.code === 0 ? 'passed' : 'refused'
      }
      if (event.event === 'exit' && typeof event.code === 'number') rootExit = event.code
    } catch {
      // A partial trace line carries no proof.
    }
  }
  if (proof === null && hook === undefined && rootExit !== undefined && rootExit !== 0) return 'unstarted'
  if (operation !== undefined && hook !== undefined && !hookEnded && rootExit === undefined) {
    // A git session identifier ends with `-P` and the process number in hexadecimal.
    const pid = session?.match(/-P([0-9a-f]+)$/i)?.[1]
    if (pid !== undefined && !isPidAlive(Number.parseInt(pid, 16))) return 'interrupted'
  }
  return proof
}

/**
 * O3/O4: pushes the task branch through the Broker's governed `branch-push`
 * operation. The invocation context is authenticated from the Developer's own
 * launch record — never a hand-built context — so the push is authorized for
 * this task and recorded as an effect. The push runs from the task worktree
 * so the repository's own pre-push hook runs exactly where a Developer's push
 * once did; a hook that refuses makes `execFileSync` throw, and its own
 * refusal text (stderr) is returned as `refusal` (O4), never raised.
 */
export function defaultPushTaskBranch(
  input: PushTaskBranchInput,
  pushBranch: PushBranch
): { ok: true } | { ok: false; refusal: string; hook: boolean; outage?: boolean; protectedPath?: boolean } {
  const result = pushTaskBranchThroughBroker(input, pushBranch, 'branch-push')
  return result.ok
    ? { ok: true }
    : {
        ok: false,
        refusal: result.refusal,
        hook: result.hook,
        ...(result.outage ? { outage: true } : {}),
        ...(result.protectedPath ? { protectedPath: true } : {})
      }
}

/**
 * O2: the driver's own force-with-lease push of the task branch after it
 * rebased that branch onto the default branch's tip, through the Broker's
 * `branch-lease-push` operation — authenticated from the Developer's launch
 * record exactly like `defaultPushTaskBranch`, and refused by the Broker for
 * any target outside `refs/heads/task/`. The lease names the remote head read
 * before the publish, so a remote branch that moved since is never
 * overwritten. No Developer tool reaches this.
 */
export function defaultPushTaskBranchWithLease(
  input: PushTaskBranchWithLeaseInput,
  pushBranch: PushBranch
): { ok: true } | { ok: false; refusal: string; hook: boolean; lease: boolean } {
  const result = pushTaskBranchThroughBroker(input, pushBranch, 'branch-lease-push', input.expectedRemoteHead)
  return result.ok ? { ok: true } : result
}

/**
 * Both task-branch pushes through the Broker: authenticated from the
 * Developer's own launch record — never a hand-built context — so the push is
 * authorized for this task and recorded as an effect. The push runs from the
 * task worktree so the repository's own pre-push hook runs exactly where a
 * Developer's push once did; a hook refusal is returned with its own text
 * (O4), never raised.
 */
function pushTaskBranchThroughBroker(
  input: PushTaskBranchInput,
  pushBranch: PushBranch | null,
  operation: PushOperation,
  lease?: string,
  engine?: { publication: EnginePublication; runtimeRoot: string; recoveryOnly: boolean }
): { ok: true } | PushFailure {
  const runId = developerRunIdFor(input.agent, input.repo, input.task)
  if (runId === null) {
    return {
      ok: false,
      refusal: `no developer launch record for task ${input.task} to authenticate the push against`,
      hook: false,
      lease: false
    }
  }
  const broker = createBroker(vinayaBrokerPolicies())
  let context: InvocationContext
  try {
    context = broker.authenticateWorkerInvocation({
      VINAYA_ROLE: 'developer',
      VINAYA_TASK: String(input.task),
      VINAYA_RUN_ID: runId
    })
  } catch (err) {
    return {
      ok: false,
      refusal: err instanceof Error ? err.message : String(err),
      hook: false,
      lease: false
    }
  }
  const store = defaultControlStoreDeps(engine ? () => tasksExecutionRoot(engine.runtimeRoot) : controlStoreRoot)
  const key = `${operation}-${input.sha}`
  const target = scopeTarget(input.task, `refs/heads/${input.branch}`)
  const tracePath =
    engine &&
    publicationTracePath(engine.runtimeRoot, input.task, engine.publication, operation, input.branch, input.sha)
  const reconcileEngine = (recovering: boolean): EffectReconcileResult => {
    if (!engine || !tracePath) throw new Error('Engine publication trace path is missing')
    const ref = `refs/heads/${input.branch}`
    let head: string | null
    try {
      head = engine.publication.readHead()
    } catch (error) {
      return { outcome: 'ambiguous', reason: `could not read ${ref} on the controller repository: ${String(error)}` }
    }
    const proof = pushTraceProof(tracePath, operation)
    if (head === input.sha && proof === 'passed') return { outcome: 'confirmed', url: input.sha }
    // A proven hook refusal made no remote write. Only a normal fast-forward push
    // can retry it, and only while the remote does not already hold the intended SHA.
    if (recovering && operation === 'branch-push' && !engine.recoveryOnly && proof === 'refused' && head !== input.sha)
      return { outcome: 'absent' }
    // A push that exited before its pre-push hook started sent nothing, whatever the operation, and so did one
    // stopped during that hook: retry it while the remote does not already hold the intended SHA. A lease push is
    // retried only by a call that names its lease again.
    if (recovering && !engine.recoveryOnly && (proof === 'unstarted' || proof === 'interrupted') && head !== input.sha)
      return { outcome: 'absent' }
    return {
      outcome: 'ambiguous',
      reason:
        head === input.sha
          ? `${ref} holds ${input.sha}, but the original push has no successful hook proof`
          : `${ref} ${head === null ? 'is absent' : `holds ${head}`}; expected ${input.sha}`
    }
  }
  let transportUncertain = false
  try {
    const existing = engine ? readEffect(store, input.task, key) : null
    if (engine && existing?.status === 'ok' && existing.value.status === 'verified') {
      const observed = reconcileEngine(false)
      if (observed.outcome !== 'confirmed') {
        transportUncertain = true
        throw new Error(
          observed.outcome === 'ambiguous' ? observed.reason : 'verified push head could not be confirmed'
        )
      }
    }
    const result = broker.requestEffect(store, context, {
      operation,
      target,
      inputVersion: input.round,
      touchedPaths: input.touchedPaths,
      surfaceCoversPath: (path) => surfaceNamesProtectedPath(input.surface?.in ?? [], path),
      key,
      payload: input.sha,
      poster: () => {
        if (engine && tracePath) {
          if (engine.recoveryOnly) throw new Error(`no matching interrupted effect to settle for ${input.sha}`)
          mkdirSync(dirname(tracePath), { recursive: true, mode: 0o700 })
          rmSync(tracePath, { force: true })
          try {
            engine.publication.push(input, tracePath, lease)
          } catch (error) {
            if (error instanceof PushHookRefusal || error instanceof LeasePushRejected) {
              const event = error instanceof LeasePushRejected ? 'vinaya_push_rejected' : 'vinaya_hook_refused'
              appendFileSync(tracePath, `\n${JSON.stringify({ event })}\n`, { mode: 0o600 })
              throw error
            }
            const observed = reconcileEngine(false)
            if (observed.outcome === 'confirmed') return observed.url
            transportUncertain = true
            throw new Error(
              `${String(error)}; ${observed.outcome === 'ambiguous' ? observed.reason : 'push not confirmed'}`
            )
          }
          const observed = reconcileEngine(false)
          if (observed.outcome === 'confirmed') return observed.url
          transportUncertain = true
          throw new Error(observed.outcome === 'ambiguous' ? observed.reason : 'push not confirmed')
        }
        pushBranch!(input.worktreePath, input.branch, lease)
        return input.sha
      },
      reconcile: () => {
        if (engine) {
          const observed = reconcileEngine(true)
          // A failed observation leaves the original effect started. The executor
          // treats a returned ambiguous outcome as terminal, even if reads recover.
          if (observed.outcome === 'ambiguous') {
            transportUncertain = true
            throw new Error(observed.reason)
          }
          return observed
        }
        let head: string | null
        try {
          head = resolveHead(input.branch)
        } catch {
          head = null
        }
        return head === input.sha ? { outcome: 'confirmed', url: input.sha } : { outcome: 'absent' }
      }
    })
    if (engine && result !== input.sha) throw new Error(`push effect returned unexpected head ${result}`)
    return { ok: true }
  } catch (err) {
    // A pre-push hook refusal surfaces as the poster's push throwing with the
    // hook's own output on the error; any broker/credential refusal surfaces
    // the same way. Either is a failed push, returned for the existing
    // mechanical-failure path to carry (O4), never raised.
    const message =
      err instanceof PushHookRefusal || err instanceof LeasePushRejected
        ? err.output
        : err instanceof Error
          ? err.message
          : String(err)
    return {
      ok: false,
      refusal: message.trim() || 'the push was refused with no captured output',
      hook: err instanceof PushHookRefusal,
      lease: err instanceof LeasePushRejected,
      ...(err instanceof ProtectedPathError ? { protectedPath: true } : {}),
      ...(err instanceof PushHookRefusal && err.outage ? { outage: true } : {}),
      ...(engine && (transportUncertain || err instanceof EffectRetryRefusedError) ? { uncertain: true } : {})
    }
  }
}

/** The exclusive lower bound for the commits authorized by one push. */
export function pushedCommitRangeBase(remoteHead: string | null, branchBase: string | null): string | null {
  return remoteHead ?? branchBase
}

export type UnpushedWork = { dirtyFiles: string[]; aheadCount: number }

export type PublishDeveloperTurnDeps<T> = {
  worktreePath: string
  branch: string
  turnPreStop: string | null
  findOpenPullRequest: () => T | null
  readUnpushedWork: (worktreePath: string) => UnpushedWork
  fetchDeveloperStop: () => Promise<{ identity: string } | null>
  noPushDetail: (branch: string, work: UnpushedWork) => string
  refusal: (check: string, detail: string) => unknown
}

/** Detects work a Developer turn left unpublished; it never writes or pushes. */
export async function publishDeveloperTurn<T>(
  deps: PublishDeveloperTurnDeps<T>
): Promise<{ kind: 'nothing' } | unknown> {
  if (!existsSync(deps.worktreePath)) return { kind: 'nothing' }
  const existingPr = deps.findOpenPullRequest()
  const unpushed = deps.readUnpushedWork(deps.worktreePath)
  const currentStop = await deps.fetchDeveloperStop()
  if (currentStop !== null && currentStop.identity !== deps.turnPreStop) return { kind: 'nothing' }
  if (unpushed.dirtyFiles.length === 0 && unpushed.aheadCount === 0) return { kind: 'nothing' }
  const missingPr = existingPr ? '' : '; no open pull request'
  return deps.refusal(
    'unpublished-work',
    `work the turn left unpublished — ${deps.noPushDetail(deps.branch, unpushed)}${missingPr}`
  )
}

/** Prompt used after a publication refusal or any other unpublished turn. */
export function commitAndPushPrompt(
  lastPushRefusal: string | null,
  publishingInstruction: string,
  cliInvocation: string
): string {
  const refusalBlock = lastPushRefusal
    ? `\n\nYour last \`publish_changes\` for this branch was refused by the pre-push hook:\n\n${lastPushRefusal}\n\nFix the cause of that refusal before calling \`publish_changes\` again.`
    : ''
  return [
    'Your previous turn left work that is not yet on the remote.',
    `Per your role doctrine (\`${cliInvocation} doctrine --role developer --print\`): ${publishingInstruction}${refusalBlock}`
  ].join('\n\n')
}

/** Whether `worktree` is mid-merge: `MERGE_HEAD` exists, so the next commit concludes that merge. */
export function mergeInProgress(worktree: string): boolean {
  try {
    execFileSync('git', ['-C', worktree, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const gitRead = (worktree: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', worktree, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024
  })

/** One whole line git writes around a conflict; text that only quotes a marker inside a longer line is none. */
const CONFLICT_MARKER_LINE = /^(?:(?:<{7}|\|{7}|>{7})(?: .*)?|={7})\r?$/

function markerLineCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const line of text.split('\n'))
    if (CONFLICT_MARKER_LINE.test(line)) counts.set(line, (counts.get(line) ?? 0) + 1)
  return counts
}

/** The text of `path` at `revision`, empty when it has no such file. */
function blobText(worktree: string, revision: string, path: string): string {
  try {
    return gitRead(worktree, ['cat-file', 'blob', `${revision}:${path}`])
  } catch {
    return ''
  }
}

/** Whether `text` holds a marker line more often than either side of the open merge does, so a quoted one counts for nothing. */
function holdsConflictMarkers(worktree: string, path: string, text: string): boolean {
  const found = markerLineCounts(text)
  if (found.size === 0) return false
  const ours = markerLineCounts(blobText(worktree, 'HEAD', path))
  const theirs = markerLineCounts(blobText(worktree, 'MERGE_HEAD', path))
  return [...found].some(([line, count]) => count > Math.max(ours.get(line) ?? 0, theirs.get(line) ?? 0))
}

function worktreeFileHoldsMarkers(worktree: string, path: string): boolean {
  const file = join(worktree, path)
  let text: string
  try {
    if (!lstatSync(file).isFile()) return false
    text = readFileSync(file, 'utf8')
  } catch (err) {
    // A file the resolution removed holds nothing; any other failure is the caller's to refuse.
    if ((err as { code?: string }).code === 'ENOENT') return false
    throw err
  }
  return holdsConflictMarkers(worktree, path, text)
}

/**
 * The files the open merge put in conflict, computed again from the head and the merged commit with git's own merge
 * without a worktree — a staged file no longer counts as unmerged — and the tree that merge wrote. Throws when git
 * cannot compute it.
 */
function recomputedMergeConflicts(worktree: string): { tree: string; files: string[] } {
  const result = spawnSync(
    'git',
    ['-C', worktree, 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', 'MERGE_HEAD'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }
  )
  const [tree, ...files] = (result.stdout ?? '').split('\0').filter(Boolean)
  if ((result.status !== 0 && result.status !== 1) || tree === undefined)
    throw new Error(
      `git merge-tree failed: ${firstErrorLine(result.stderr ?? '', `exit ${result.status ?? 'unknown'}`)}`
    )
  return { tree, files: [...new Set(files)] }
}

/** The files of the open merge that still hold git's conflict markers, staged or not. Throws when it cannot tell. */
export function openMergeFilesWithMarkers(worktree: string): string[] {
  return recomputedMergeConflicts(worktree).files.filter((path) => worktreeFileHoldsMarkers(worktree, path))
}

/**
 * The files of the open merge still in conflict: each one that still holds markers, and each one git still counts as
 * unmerged and had no marker to remove (a deleted or binary side). Throws when it cannot tell. `gitArgs` go before the
 * one listing that may write the index.
 */
export function openMergeFilesInConflict(worktree: string, gitArgs: readonly string[] = []): string[] {
  const { tree, files } = recomputedMergeConflicts(worktree)
  const listing = [...gitArgs, 'diff', '--name-only', '-z', '--diff-filter=U', '--ignore-submodules=dirty']
  const unmergedList = gitRead(worktree, listing)
  const unmerged = new Set(unmergedList.split('\0').filter(Boolean))
  return [...new Set([...files, ...unmerged])]
    .filter(
      (path) =>
        worktreeFileHoldsMarkers(worktree, path) ||
        (unmerged.has(path) && !holdsConflictMarkers(worktree, path, blobText(worktree, tree, path)))
    )
    .sort()
}
