#!/usr/bin/env bun
import {
  initialLoopState,
  V2_REVIEWED_BUDGETS,
  type DevReviewLoopEventInput,
  type LoopConfig,
  type LoopState
} from '../tools/dev-review-policy/types'
import type { PauseReason } from '../tools/dev-review-policy/types'
import { loopStartedEvent, openFindingRows } from '../tools/dev-review-policy/assess-round'
import { installProcess } from '@harness/kernel/dev-process-socket/contract/install-process'
import { vinayaProcessIntegration } from '../integration/process/process-integration'
import { governedPrePushHook, TRACKED_HOOK_DIR } from '../integration/artifacts'
import { detectVendoredVinaya } from '../tools/self-host'
import { briefCliInvocation } from '../tools/own-version'
import { Database } from 'bun:sqlite'
import type { RoleName } from '@harness/kernel/adapters/agents/manifest'
import { execFile, execFileSync, spawn as spawnProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { promisify, stripVTControlCharacters } from 'node:util'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  type ControlStoreDeps,
  defaultControlStoreDeps,
  writeExecutionRoundMirror
} from '@harness/kernel/connectors/checkpoint/control-store/index'

import { buildReviewInputManifest, type ReviewInputManifest } from '../tools/task-contract/review-input-manifest'
import type { LogRulingKind } from '@attalabs/vinaya-log-sdk/contract'
import type { SpanParent } from '@attalabs/vinaya-log-sdk/ids'
import { isScopeRulingKind, parseRulingIdentity } from '../tools/task-contract/ruling-ordinal'
import {
  assembleAndRenderBrief,
  assembleAndRenderBriefForIssue,
  fastForwardToRemoteIfSafe
} from '../tools/task-contract/brief-assembly'
import {
  briefMarkerFor,
  commitLine,
  resolveNewestFrozenBrief,
  VINAYA_COMMIT_SUMMARIES
} from '../tools/task-contract/brief-validation'
import { boundaryPinnedFiles } from '../tools/task-contract/issue-validation'
import { readUnchangedRenames } from '../tools/task-contract/plan-repair'
import { collectTaskIssueErrors, readPinnedFileImporters } from '../tools/task-contract/forge/forge-write'
import {
  GRAPHQL_RESET_MAX_QUESTIONS,
  GRAPHQL_RESET_QUESTION_ARGS,
  GRAPHQL_RESET_QUESTION_TIMEOUT_MS,
  rateLimitBudget,
  readGraphqlResetAnswer,
  readRateLimitReset,
  type RateLimitReader
} from '@harness/kernel/adapters/code-host/github/github-rate-limit'
import {
  DEFAULT_READY_PUSH_TIMEOUT_MINUTES,
  DEFAULT_REVIEW_POLICY,
  makeDismissedPredicate
} from '../tools/task-contract/review-policy'
import {
  createRunControl,
  readRunOutcome,
  type RunControl,
  type RunOutcome,
  type SpawnedProcessLike,
  type SpawnFn,
  type StepNodeResult,
  type RunIdentity
} from '@attalabs/vinaya-engine'
import { sessionIdOf } from '@harness/kernel/adapters/agents/structured-result'
import { loadProcess, type LoadedProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  CheckpointCorruptError,
  type CheckpointRefusal,
  SqliteCheckpointer
} from '@harness/kernel/loops/runtimes/engine/sqlite-checkpointer'
import {
  readAgentProvenance,
  settleStoredSession,
  type AgentCheckpointProvenance
} from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import {
  DispatchSignInRefused,
  DispatchUsageLimit,
  bodyErrorsAreOutage,
  engineRateLimitPauseDetail,
  isGitHubRateLimitError,
  isSelfResumingPauseDetail,
  isUsageLimitPauseDetail,
  MAX_INFRASTRUCTURE_RETRIES,
  usageLimitPauseDetail
} from '../loops/dev-review/driver/round-assess'
import { signInPauseDetail } from '../loops/dev-review/driver/sign-in-refusal'
import {
  mirrorExecutionRoundOnCommit,
  readEffectiveResumedStateFrom
} from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import {
  resumeProcessRun,
  startProcessRun,
  type ActionRegistry,
  type ProcessRunOptions,
  type RoleLauncher,
  type StepPrompt,
  type AgentRedispatch
} from '@harness/kernel/loops/runtimes/engine/run-process'
import {
  createLogTranslator,
  recordingActions,
  type EmitLogEvent,
  type LegOutcome,
  type NodeLifecycle
} from '@harness/kernel/log/client/translate'
import { createVinayaLogProducers, handoffHaltReason, STEP_FAILED, toolJudgedEvent } from '../executing/log-events'
import { keepRunWords, runWordsPath, type WordsToKeep } from '../executing/run-words'
import { DEVELOPER_TOOL_GATES } from '../loops/dev-review/actions/developer-dev-tools-context.js'
import { readUnconsumedSendBack } from '../loops/dev-review/review-gate-input'
import { registeredSeatNames } from '../executing/seat-names'
import {
  createHandoff,
  isInputChangePause,
  liveHandoffDeps,
  type Handoff,
  type HandoffDeps
} from '../executing/handoff'
import { pauseCauseOf } from '../executing/pause-cause'
import {
  ciRedReentryBoundDetail,
  conflictReentryBoundDetail,
  fetchCiConclusion,
  fetchConflictingFiles,
  fetchFailedCheckWorkflowRunIds,
  fetchFailingCheckRuns,
  fetchMergeableState,
  fetchPrState,
  type PrOpenState,
  fetchSettledCiConclusion,
  MAX_AUTOMATIC_CONFLICT_REENTRIES,
  readWorktreeHead,
  sendBackReentryBoundDetail,
  parentBranchOncePerRun,
  RemoteBranchAbsentError,
  rerunFailedWorkflowJobs,
  resolveHead,
  resolveParentBranch
} from '../loops/dev-review/driver/gate-reading'
import {
  beginAgentTurn,
  clearGitReadMemo,
  clearingAfterEffects,
  endAgentTurn,
  runGit,
  servingDeveloperToolCall,
  withGitReadMemo
} from '../loops/dev-review/v2/git-read-memo'
import {
  postTaskComment,
  rootCause,
  type TrackerSource
} from '@harness/workflow/tools/task-contract/forge/task-tracker'
import type { RulingDismissedRegion } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import { postMarkedPullRequestComment } from '../tools/task-contract/forge/forge-write'
import {
  type AsyncTitleRead,
  branchLookupsAfterStart,
  type IssueStartRead,
  type MarkerComment,
  type ObjectivesResolution,
  developerBranchAndTitleFor,
  readIssueStartWithLabels,
  readTask,
  readTaskLabels,
  readTaskStart,
  readTaskTitle
} from '../loops/dev-review/driver/developer-dispatch'
import { publishRound } from '../loops/dev-review/driver/publication'
import {
  createWorkerBoundary,
  startTurnWriteAttribution,
  taskControlDir,
  type TurnWriteAttribution
} from '@harness/kernel/isolation/worker-boundary'
import { GUARD_CALLS_FILE, GUARD_CHECK, type GuardReason } from '@harness/kernel/isolation/guard-reasons'
import { refusalReasonsFor } from '@attalabs/vinaya-log-sdk/contract'
import { LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV, linuxUnixSocketFilterOptIn } from '@harness/kernel/isolation/confinement'
import { vinayaToolGrantPolicy, vinayaWorkerBoundaryPolicies } from '../integration/policies/vinaya-policies'
import { configPath } from '../integration/config/compose'
import {
  appendSourceDeliveryReceipt,
  injectedDeliveryReceipts,
  readRequiredSourceManifest,
  requiredSourcesPromptBlock,
  sourceReceiptsPath,
  sourceStoreDir
} from '@harness/kernel/source-manifest'
import {
  prepareSources,
  RequiredSourcesUnavailable,
  realSourceProviderDeps
} from '@harness/kernel/tools/source-provider'
import { briefHash as briefHashOf, policyDigest as policyDigestOf } from '../tools/task-contract/review-input-manifest'
import { extractSourceRevision } from '../tools/task-contract/brief-render'

import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import {
  type AgentTurn,
  type AgentTurnStart,
  type RunRecorder,
  reviewInputVersions,
  runRecorder
} from '@harness/kernel/log/run-recorder'
import {
  reviewerDevToolContext,
  type DevToolContext,
  type DevToolOutcomeObservation,
  type DevToolResult
} from '@harness/kernel/tools/dev-tools-server'
import { keptRefusalMessage, type RefusalReceipt } from '../executing/developer/developer-turn-result'
import { createReadSourceTool } from '@harness/kernel/tools/read-source'
import {
  drainLogSink,
  LOG_FOLDER_ONLY_ENV,
  type LogSinkDeps,
  type LaunchLogAttribution
} from '@harness/kernel/log/log-sink'
import { createVinayaLogSink } from '../integration/log/log-sink-factory'
import { setEngineLogIdentity } from './engine-log-identity'
import { cleanupAllStagedAgentConfigs } from '../loops/dev-review/driver/reviewer-isolation'
import {
  abortableSleep,
  checkpointRefusalDetail,
  chooseStart,
  askAboutHeldPause,
  claimResume,
  cleanEngineRevision,
  createChildReaper,
  currentEngineSource,
  isRemoteUnreachable,
  prepareDetachedEngineSource,
  type DetachedEngineSource,
  currentRunGeneration,
  ENGINE_REPLACE_EXIT,
  ENGINE_STARTUP_RATE_LIMIT_EXIT,
  readEnginePublishedWatch,
  writeEnginePublishedWatch,
  type EngineContinuation,
  type EngineReentry,
  liveResumeDeps,
  lockExitOf,
  onShutdownSignals,
  readEngineRestarts,
  readEngineContinuation,
  readEngineReentry,
  resetEngineReentries,
  recordEngineRestart,
  superviseEngine,
  type SupervisedChild,
  realLaunchDeps,
  reapAbandonedGroups,
  recoverRun,
  releaseDriverLock,
  releaseEngineReservation,
  restoreExecutionRound,
  restoreExecutionRoundBeforeDispatch,
  type ExecutionRoundRestore,
  resumeEffort,
  resumeModel,
  revisionMovedLine,
  roleTimeouts,
  rulingPollMs,
  runIdentityOfTask,
  SIGNAL_EXIT_CODE,
  takeDriverLock,
  watchForRuling,
  watchPublishedPullRequest,
  batchHoldsTask,
  everyPlanBatchHoldsRun,
  withUsageLimitWatch,
  writeEngineContinuation,
  writeEngineReentry,
  type PublishedWatch,
  type RecoveryDeps,
  type LateEscalation,
  type ResumeDeps,
  type RulingWatch
} from './run-lifecycle'
import { createLimitReadings, liveLimitReadings, type LimitReadings, type LimitReadingsOptions } from './limit-readings'
import {
  conflictReentryEvent,
  createDriverExitRecorder,
  recordWatchedChangeEnded,
  startRoundOnHandle,
  taskRunId,
  writeRunLifecycleEvent
} from '../loops/dev-review/driver/driver-lifecycle'
import {
  clearDriverLock,
  escalationIdFor,
  escalationPrOf,
  isDriverPidAlive,
  isHostRepairPause,
  readDriverLock,
  readResolutionRecord,
  answersPause,
  PAUSE_REASON_PROFILE,
  pauseStatePath,
  acceptedScopeResultOf,
  readPauseState,
  askAboutUnretriedPause,
  writeEscalationRecord,
  writePauseState,
  type PauseState
} from '../loops/dev-review/driver/pause-resume'
import { type AdviceLog, liveAdviceLog, recordAdviceNotAsked } from '../tools/council/advice-log'
import { readKeptAdvice } from '../tools/council/advise'
import { formatAgentLine } from '@harness/kernel/adapters/agents/agent-line'
import { formatStageLine, REFUSAL_WORDS_PREFIX, type Stage, type StageChange } from '../tools/follow-view'
import { plainText } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import {
  defaultTaskSweepAsyncDeps,
  removeFinishedTaskWorktree,
  sweepModernTasksAsync,
  type TaskWorktreeRemoval
} from '../loops/dev-review/run-control/task-sweep'
import { sweepAtTaskStart } from '@harness/kernel/telemetry/statistics-live'
import {
  appendDriverLine,
  appendLoopLogLine,
  appendRoleLine,
  appendRunStartMarker,
  loopLogPathFor,
  narrateDriverEvent
} from '@harness/kernel/log/client/loop-log'
import { narrateAgentRecord } from '@harness/kernel/log/client/agent-record-line'
import {
  type AgentStep,
  type AgentStreamRenderer,
  createAgentStreamRenderer
} from '@harness/kernel/adapters/agents/agent-stream'
import { CLI_ENTRY_ENV } from '../tools/cli-entry'
import { cliEntryFor, processFolderFor, programFile, programSourceIn } from '../tools/programs'
import { pollMergeableState } from '../loops/dev-review/driver/gate-reading'
import { developerTurnResultJsonSchema } from '../executing/developer/developer-turn-result'
import {
  getProcessSnapshot,
  readLaunchRecord,
  completeRunnerDeveloperLaunch,
  recordRunnerDeveloperLaunch,
  renderClaudeEvent,
  renderCodexEvent,
  recordUsage,
  readDispatchUsage,
  terminateChildWithGrace,
  DEFAULT_DISPATCH_EFFORT,
  DISPATCH_EFFORT_REFUSAL,
  parseDispatchEffort,
  type DispatchEffort,
  type DispatchUsageReading,
  type UsageLimit
} from '../loops/dev-review/dispatch/dispatch'
import {
  allowBrokenSettings,
  assertSettingsValid,
  type BrokenSettings,
  brokenSettingsMessage,
  publicBrokenSettingsMessage,
  findBrokenSettings,
  loadConfig,
  withPersonalSettings,
  loadTrustAnchorConfigOrThrow,
  loadTrustAnchorConfigStrict,
  readRepoCommitFormat,
  readAgentLocalPortsSetting,
  readAgentPackageServersSetting,
  readCouncilStartSetting,
  resolveRoundTests,
  readScopeBoundarySetting,
  type VinayaConfig
} from '../integration/config/compose'
import { recordTaskRunner, removedRunnerRefusal } from '../loops/dev-review/run-control/task-run-engine'
import {
  createDispatchCapabilityTable,
  type DispatchCapabilityTable,
  startDevToolsHost,
  startReplaceableDevToolsHost,
  type DevToolsHost,
  type ReplaceableDevToolsHost
} from '@harness/kernel/tools/host/dev-tools-host'
import { devToolsSocketPath } from '@harness/kernel/tools/dev-tools-registration'
import {
  attributeDriverToolCalls,
  createLivePublicationState,
  createLiveDeveloperContext,
  openDraftPullRequest,
  writeDraftPullRequestBody,
  createGeneratedOutputControl,
  remoteDefaultRefs,
  type GeneratedOutputControl,
  type EnginePublication,
  type NonScopeContinuation,
  type LivePublicationScope,
  type LivePublicationState,
  installDependenciesOwedAfterMerge,
  mergeMovedDefaultBranchReport,
  publicationNeedsSettlement,
  resolvePublicationBase
} from '../loops/dev-review/actions/live-developer-context'
import type { DeveloperToolContext } from '../loops/dev-review/actions/developer-dev-tools-context'
import {
  type EngineDeveloperOperations,
  engineDeveloperOperations
} from '../loops/dev-review/actions/engine-developer-operations'
import { pushBranchClassified, worktreeCheckEnv } from '../loops/dev-review/driver/developer-defaults'
import { reportOf } from '@harness/workflow/loops/dev-review/v2/pull-request-summary.js'
import { validatePrBodyForCreate } from '@harness/workflow/tools/pull-request/bin/pr.js'
import {
  checkTaskDispatchReadiness,
  createTaskWorktree,
  engineTrackerSource,
  fetchFrozenBrief,
  fetchSourceRevision,
  fetchIssueRulingsAfterBrief,
  type fetchDismissedRegions,
  fetchIssueDismissedRegions,
  fetchPrDismissedRegions,
  fetchTaskComments,
  fetchTaskRulingOrdinal,
  fetchRulings,
  fetchNewestRulingOrdinal,
  fetchNewestScopeRulingOrdinal,
  fetchRulingKind,
  findOpenPrForBranch,
  findOpenPrForBranchStrict,
  resolveDeveloperDoctrineText,
  describeObjectivesEdit,
  resolveIssueObjectives,
  reviewPolicyForLoop,
  freshDispatchLogLine
} from '../loops/dev-review/driver/developer-dispatch'
import { principalAllowlist } from '../loops/dev-review/driver/developer-dispatch'
import {
  ENGINE_FORGE_RETRY_MAX_ATTEMPTS,
  classifyDriverError,
  decideStop,
  uncaughtErrorDetail
} from '../loops/dev-review/driver/stop-decision'
import { fetchLoopHistory } from '../loops/dev-review/driver/journal-history'
import type { ReconstructedJournal } from '../tools/dev-review-policy/journal-reconstruction'
import {
  readSecretScan,
  type SecretScanResult,
  secretScanRegistered,
  secretScanRegistration
} from '../loops/dev-review/bin/review-post'
import {
  readPreReviewTests,
  buildVerdictFromReview,
  controlStoreRootFor,
  discardHeldVerdicts,
  heldVerdictPath,
  latestHeldCleanVerdict,
  persistManifestRecord
} from '../loops/dev-review/driver/reviewer-dispatch'
import { RUNTIME_DIR_ENV_KEY, resetRuntimeDirCache, runPath, runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import { defaultMergeStepDeps, stepMerge } from '../loops/dev-review/run-control/batch-merge'
import { hostPauseFolder, hostPauseRefusalText, readHostPause } from '../loops/dev-review/run-control/host-pause'
import { liveRoomGate, type RoomGate, waitForRoomToStart } from '../loops/dev-review/run-control/run-wait'
import {
  readTaskHold,
  type TaskHold,
  taskHoldFromLabels,
  taskHoldRefusalText,
  type TaskHoldReaders
} from '../loops/dev-review/run-control/task-hold'
import {
  defaultGitWorktreeUntrackedPaths,
  defaultPatchIdOf,
  ownChangesRangeBase,
  withMonitorProgramOff
} from '../loops/dev-review/driver/git-defaults'
import { parseReviewResult, type ReviewResult } from '../executing/code-reviewer/review-result'
import type { ReviewerPromptFacts } from '../loops/dev-review/driver/reviewer-dispatch'
import { agentEnvAllowlist } from '@harness/kernel/adapters/agents/launch-env'
import {
  bindTrialToRun,
  frozenTrialIssue,
  makeTrialFolder,
  readTrialSetting,
  startTrial,
  TRIAL_SETTING_ENV,
  type TrialIssue,
  type TrialLaunch,
  type TrialStart
} from '@harness/kernel/isolation/trial'
import { grantVariables } from '@harness/kernel/adapters/agents/variables'
import { ghPullRequestView } from '../executing/pull-request-env'
import {
  createVinayaReviewInputStager,
  renderVinayaReviewerPrompt,
  reviewerRulings,
  type VinayaReviewInputDeps,
  type VinayaStagedReviewInput
} from '../executing/review-input'
import { resolveRoleDoctrineText } from '../integration/roles/plan'
import { developerLessons, type GhRead, readProjectLessonsFile } from '../tools/lessons/store'
import {
  developerPromptWithRulings,
  type DeveloperPromptFacts,
  developerTurnKind,
  withDefaultMergeConflict
} from '../executing/developer-prompt'
import {
  ACTION_BINDINGS,
  AGENT_EXIT_EVENT,
  agentOutput,
  createActions,
  knownFindingIdsOf,
  gatePollOf,
  readAssessment,
  acceptedAssumptionsFor,
  acceptedContestsFor,
  latestRecord,
  recordedDispatch,
  recordedScanOutcome,
  recordedVerdicts,
  repairReviewOf,
  type BoundFunctions,
  defaultRefreshPrEvidence,
  createRoleLaunchers,
  surfaceInOf,
  sandboxProbePlanFor,
  worktreeCommit,
  type HeldVerdictRole,
  type ReviewRoundInputs,
  type TaskInput,
  appendRefusalReceipt,
  refusalLedgerPath
} from '../executing/actions'
import { createV2Actions, V2_ACTION_BINDINGS, V2_DECISIONS } from '../loops/dev-review/v2/v2-actions'
import { runCli } from '@harness/kernel/gates/checks/run-checks'
import { checkReadyBaseline } from '../loops/dev-review/v2/ready-baseline'
import { CORPUS_REL } from '../integration/conformance/unit/refresh-loop-baseline'
import { trustedlyGenerated } from '../tools/task-contract/generated-output'
import { readDefaultBranch } from '../integration/config/read-settings'
import { readTrustedReadyTestsPolicy, readTrustedRequiredCiPolicy } from '../tools/pre-push-ready-policy'
import {
  beginStoragePushes,
  endReadyDeferral,
  endStoragePushes,
  liveV2Functions,
  readFetchedMainTip,
  readyGateEvidence,
  haltRecordStore,
  stagedPullRequestStore,
  sweepReadyGateRuns,
  storagePushLogEvent,
  withV2DevTools
} from '../loops/dev-review/v2/flow-v2-live'
import { isRoundTestsTrial } from '../loops/dev-review/v2/review-order'
import {
  repairDeveloperPlan,
  toolPlanRepairCovers,
  type MidRunPlanRepairDeps,
  type ToolPlanRepair
} from '../loops/dev-review/v2/flow-v2-live'
import { readUnpushedWorkDetail, type UnpushedWork } from '../loops/dev-review/driver/unpushed-work'
import { hookRoutingRepairLine, repairLocalGateControl } from '@harness/kernel/gates/local-gate-control'
import {
  createShadowRecorder,
  refusedAttemptsPath,
  shadowBoundFunctions,
  shadowDevToolContext,
  shadowHandoffDeps,
  shadowRuntimeDirRefusal,
  writeShadowRecord,
  type ShadowRecord
} from '../executing/shadow'

// The Engine path for one task: the Vinaya process run on the engine package's executor
// instead of the standalone review loop. Choosing this entry point is the
// whole switch — task run selects this script as a subprocess, keeping
// Engine packages outside the CLI source.
//
//   bun harness/processes/vinaya-strict/bin/run-engine.ts --task <n> --agent <claude|codex> [--dry-run] [--shadow <dir>]

export type Agent = 'claude' | 'codex'

export interface EngineArgs {
  task: number
  agent: Agent
  dryRun: boolean
  /** The agent model for every role whose grants say `process-supplied`; absent leaves the vendor's default. */
  model?: string
  /** The reasoning effort every role's agent launches at; absent runs at the default, `medium`. */
  effort?: DispatchEffort
  /** The flow key the run chooses (`v1`, `v2`); absent takes the process's default flow. */
  flow?: string
  /** The runtime directory of a shadow run of the task, beside its live run; absent runs the task live. */
  shadow?: string
}

const USAGE =
  'Usage: run-engine.ts --task <n> --agent <claude|codex> [--model <id>] [--effort <level>] [--flow <key>] [--dry-run] [--shadow <dir>]'

/** A flow key as the process contract spells one. */
const FLOW_KEY = /^[a-z0-9][a-z0-9-]*$/

export function parseArgs(argv: readonly string[]): EngineArgs {
  let task: number | undefined
  let agent: Agent | undefined
  let dryRun = false
  let model: string | undefined
  let effort: DispatchEffort | undefined
  let flow: string | undefined
  let shadow: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--dry-run') dryRun = true
    else if (flag === '--effort') {
      const value = parseDispatchEffort(argv[++i])
      if (value === null) throw new Error(`${DISPATCH_EFFORT_REFUSAL} ${USAGE}`)
      effort = value
    } else if (flag === '--flow') {
      const value = argv[++i] ?? ''
      if (!FLOW_KEY.test(value)) throw new Error(`--flow takes a flow key such as v1 or v2. ${USAGE}`)
      flow = value
    } else if (flag === '--shadow') {
      const value = argv[++i] ?? ''
      if (value === '' || value.startsWith('--')) throw new Error(`--shadow takes a runtime directory. ${USAGE}`)
      shadow = value
    } else if (flag === '--task') {
      const value = argv[++i] ?? ''
      if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`--task takes a positive integer. ${USAGE}`)
      task = Number(value)
    } else if (flag === '--agent') {
      const value = argv[++i]
      if (value !== 'claude' && value !== 'codex') throw new Error(`--agent takes claude or codex. ${USAGE}`)
      agent = value
    } else if (flag === '--model') {
      const value = argv[++i] ?? ''
      if (value === '' || value.startsWith('--')) throw new Error(`--model takes a model id. ${USAGE}`)
      model = value
    } else throw new Error(`Unknown argument "${flag}". ${USAGE}`)
  }
  if (task === undefined || agent === undefined) throw new Error(USAGE)
  return {
    task,
    agent,
    dryRun,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(flow ? { flow } : {}),
    ...(shadow ? { shadow } : {})
  }
}

export interface ResumeArgs {
  /** The pull request whose `Closes` line names the task. */
  resume: number
  agent?: Agent
  /** The model for the resumed run; absent takes the one the run's checkpoint recorded. */
  model?: string
  /** The effort for the resumed run; absent takes the one the run's checkpoint recorded, else `medium`. */
  effort?: DispatchEffort
  /** The flow key for the resumed run; absent takes the one the run recorded. A different one is refused. */
  flow?: string
}

const RESUME_USAGE =
  'Usage: run-engine.ts --resume <pr> [--agent <claude|codex>] [--model <id>] [--effort <level>] [--flow <key>]'

export function parseResumeArgs(argv: readonly string[]): ResumeArgs {
  let resume: number | undefined
  let agent: Agent | undefined
  let model: string | undefined
  let effort: DispatchEffort | undefined
  let flow: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--effort') {
      const value = parseDispatchEffort(argv[++i])
      if (value === null) throw new Error(`${DISPATCH_EFFORT_REFUSAL} ${RESUME_USAGE}`)
      effort = value
    } else if (flag === '--flow') {
      const value = argv[++i] ?? ''
      if (!FLOW_KEY.test(value)) throw new Error(`--flow takes a flow key such as v1 or v2. ${RESUME_USAGE}`)
      flow = value
    } else if (flag === '--resume') {
      const value = argv[++i] ?? ''
      if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`--resume takes a pull request number. ${RESUME_USAGE}`)
      resume = Number(value)
    } else if (flag === '--agent') {
      const value = argv[++i]
      if (value !== 'claude' && value !== 'codex') throw new Error(`--agent takes claude or codex. ${RESUME_USAGE}`)
      agent = value
    } else if (flag === '--model') {
      const value = argv[++i] ?? ''
      if (value === '' || value.startsWith('--')) throw new Error(`--model takes a model id. ${RESUME_USAGE}`)
      model = value
    } else throw new Error(`Unknown argument "${flag}". ${RESUME_USAGE}`)
  }
  if (resume === undefined) throw new Error(RESUME_USAGE)
  return {
    resume,
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(flow ? { flow } : {})
  }
}

/**
 * The model the newest checkpoint of the task's run recorded; undefined when the run has none, left the vendor's
 * default, or its checkpoint file cannot be read (the run itself refuses that checkpoint when it starts).
 */
export function recordedCheckpointModel(runtimeDir: string, task: number): string | undefined {
  const file = checkpointPath(runDirectory(runtimeDir, task))
  if (!existsSync(file)) return undefined
  let saver: SqliteCheckpointer
  try {
    saver = new SqliteCheckpointer({ path: file, revision: 'unknown' })
  } catch (error) {
    if (error instanceof CheckpointCorruptError) return undefined
    throw error
  }
  try {
    const model = saver.latestProvenance(runIdentityOfTask(task, currentRunGeneration(saver, task)).threadId)?.model
    return model === '' ? undefined : model
  } catch (error) {
    if (error instanceof CheckpointCorruptError) return undefined
    throw error
  } finally {
    saver.close()
  }
}

/** The agent the newest checkpoint of the task's run recorded; undefined when it records none or cannot be read. */
export function recordedCheckpointAgent(runtimeDir: string, task: number): Agent | undefined {
  const file = checkpointPath(runDirectory(runtimeDir, task))
  if (!existsSync(file)) return undefined
  let saver: SqliteCheckpointer
  try {
    saver = new SqliteCheckpointer({ path: file, revision: 'unknown' })
  } catch (error) {
    if (error instanceof CheckpointCorruptError) return undefined
    throw error
  }
  try {
    const threadId = runIdentityOfTask(task, currentRunGeneration(saver, task)).threadId
    return readAgentProvenance(file, threadId)?.agent ?? undefined
  } catch (error) {
    if (error instanceof CheckpointCorruptError) return undefined
    throw error
  } finally {
    saver.close()
  }
}

/**
 * The effort the newest checkpoint of the task's run recorded; undefined when the run has none, the checkpoint
 * predates the effort, or its file cannot be read (the run itself refuses that checkpoint when it starts).
 */
export function recordedCheckpointEffort(runtimeDir: string, task: number): string | undefined {
  const file = checkpointPath(runDirectory(runtimeDir, task))
  if (!existsSync(file)) return undefined
  let saver: SqliteCheckpointer
  try {
    saver = new SqliteCheckpointer({ path: file, revision: 'unknown' })
  } catch (error) {
    if (error instanceof CheckpointCorruptError) return undefined
    throw error
  }
  try {
    const effort = saver.latestEffort(runIdentityOfTask(task, currentRunGeneration(saver, task)).threadId)
    return effort === null || effort === '' ? undefined : effort
  } catch (error) {
    if (error instanceof CheckpointCorruptError) return undefined
    throw error
  } finally {
    saver.close()
  }
}

export interface ResumeEngineInput {
  args: ResumeArgs
  runtimeDir: string
  deps?: ResumeDeps
  /** Runs the claimed task on the Engine; the checkpoint it finds is the one the halted run left. */
  run: (args: EngineArgs, by: 'principal' | 'driver') => Promise<EngineRunResult>
}

/**
 * `--resume <pr>`: settles the task, the agent and the authenticated resolution (`claimResume`), then continues the
 * halted run from its checkpoint with the model `--model` names, else the one the checkpoint recorded, and with the
 * effort `--effort` names, else the one the checkpoint recorded, else `medium`.
 */
export async function resumeEngine(input: ResumeEngineInput): Promise<EngineRunResult> {
  const claim = await claimResume(
    input.runtimeDir,
    { pr: input.args.resume, agent: input.args.agent },
    input.deps ?? liveResumeDeps
  )
  // The recorded model belongs to the agent that recorded it, so the other agent runs its own default unless `--model`
  // names one. The recorded effort is shared by both agents.
  const recordedAgent = recordedCheckpointAgent(input.runtimeDir, claim.task)
  const model = resumeModel(
    input.args.model,
    recordedAgent !== undefined && recordedAgent !== claim.agent
      ? undefined
      : recordedCheckpointModel(input.runtimeDir, claim.task)
  )
  const effort = resumeEffort(input.args.effort, recordedCheckpointEffort(input.runtimeDir, claim.task))
  const flow = continuationFlow(input.runtimeDir, claim.task, input.args.flow)
  return input.run(
    {
      task: claim.task,
      agent: claim.agent,
      dryRun: false,
      ...(model ? { model } : {}),
      effort,
      ...(flow ? { flow } : {})
    },
    claim.by
  )
}

/** Where a run records the flow it chose: `<run directory>/flow.json`, the run's provenance of which flow it runs. */
export const runFlowPath = (runtimeDir: string, task: number): string =>
  join(runDirectory(runtimeDir, task), 'flow.json')

/** Records the flow key a run chose, so its resume continues the same flow. */
export function recordRunFlow(runtimeDir: string, task: number, flow: string): void {
  continuationFlow(runtimeDir, task, flow)
  mkdirSync(runDirectory(runtimeDir, task), { recursive: true })
  writeFileSync(runFlowPath(runtimeDir, task), `${JSON.stringify({ schemaVersion: 1, flow })}\n`)
}

/** The flow key the task's run recorded; undefined when it recorded none (a run from before flows were chosen ran v1). */
export function recordedRunFlow(runtimeDir: string, task: number): string | undefined {
  try {
    const value = JSON.parse(readFileSync(runFlowPath(runtimeDir, task), 'utf8')) as {
      schemaVersion?: number
      flow?: unknown
    }
    return value.schemaVersion === 1 && typeof value.flow === 'string' && value.flow !== '' ? value.flow : undefined
  } catch {
    return undefined
  }
}

/**
 * The flow a fresh run (not a resume) runs: the one it names, else none — the process's default. A recorded flow is
 * never inherited by a fresh run; when it differs from what the run takes, the note says how to continue it.
 */
export function freshRunFlow(
  named: string | undefined,
  recorded: string | undefined
): { flow?: string; note?: string } {
  if (named !== undefined) return { flow: named }
  if (recorded === undefined || recorded === 'v1') return {}
  return {
    note: `run-engine: this task last ran flow ${recorded}; this fresh run takes the process's default flow — pass --flow ${recorded} to continue it.`
  }
}

/** Flow selection for task continuations. */
export function continuationFlow(runtimeDir: string, task: number, named?: string): string | undefined {
  const path = checkpointPath(runDirectory(runtimeDir, task))
  if (!existsSync(path)) return named
  let checkpointFlow: string | undefined
  let hasCheckpoint = false
  let db: Database
  try {
    db = new Database(path, { readonly: true })
  } catch {
    // An unreadable checkpoint is refused later with its typed reason; selection must not pre-empt that.
    return resumeFlow(named, recordedRunFlow(runtimeDir, task))
  }
  try {
    const columns = db.query<{ name: string }, []>('PRAGMA table_info(checkpoints)').all()
    if (columns.length !== 0) {
      hasCheckpoint = db.query('SELECT 1 FROM checkpoints LIMIT 1').get() !== null
      if (columns.some((column) => column.name === 'flow')) {
        const row = db
          .query<{ flow: string | null }, []>(
            "SELECT flow FROM checkpoints WHERE checkpoint_ns = '' ORDER BY checkpoint_id DESC LIMIT 1"
          )
          .get()
        checkpointFlow = row?.flow ?? undefined
      }
    }
  } catch {
    return resumeFlow(named, recordedRunFlow(runtimeDir, task))
  } finally {
    db.close()
  }
  if (!hasCheckpoint) return named
  const recorded = checkpointFlow ?? recordedRunFlow(runtimeDir, task)
  if (recorded === undefined)
    throw new Error('run-engine: checkpoint flow is unrecorded; start a new generation instead of guessing its flow')
  return resumeFlow(named, recorded)
}

/** The flow a resume runs: the recorded one; a named one only when it agrees or nothing was recorded. */
export function resumeFlow(named: string | undefined, recorded: string | undefined): string | undefined {
  if (named !== undefined && recorded !== undefined && named !== recorded) {
    throw new Error(
      `run-engine: this run recorded flow ${recorded}; a resume continues that flow and never switches to ${named}.`
    )
  }
  return named ?? recorded
}

const vendorOf = (agent: Agent): 'claude-code' | 'codex' => (agent === 'claude' ? 'claude-code' : 'codex')

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * The script a vendor's MCP settings name as the dev-tools server: it relays to the runner's host socket. While a
 * dispatch of the role runs, it also carries that dispatch's capability; between dispatches it carries none.
 */
export function shimContent(socketPath: string, execPath: string, program: string, capability?: string): string {
  const carried = capability === undefined ? '' : ` --capability ${shellQuote(capability)}`
  return `#!/bin/sh\nexec ${shellQuote(execPath)} ${shellQuote(program)} --socket ${shellQuote(socketPath)}${carried}\n`
}

/** How long the executor lets an agent launch run when its role states no timeout. */
const DEFAULT_AGENT_TIMEOUT_MS = 10 * 60 * 1000
/** What a dispatch's capability outlives its launch timeout by: the time a killed launch is given to exit. */
const DISPATCH_CAPABILITY_GRACE_MS = 60 * 1000

/** One role's dispatches: its host's capability table, how long a dispatch may run, and its shim's writer. */
export interface RoleDispatches {
  capabilities: DispatchCapabilityTable
  ttlMs: number
  writeShim: (capability?: string) => void
  /** Told when a dispatch's launched process ended, with the capability it held. */
  onEnded?: (capability: string) => void
}

/**
 * Mints a capability for each role launch, just before it is spawned: the role's shim is rewritten to carry it, the
 * capability is bound to the launched process, and it is revoked (and the shim rewritten without it) when that
 * process ends. A launch whose process reports no id is never bound, so its capability serves nothing. Launches that
 * are none of the roles' generated launches pass through untouched.
 */
export function withDispatchCapabilities(
  spawnFn: SpawnFn,
  generatedRoot: string,
  dispatches: Readonly<Partial<Record<HeldVerdictRole | 'developer', RoleDispatches>>>
): SpawnFn {
  const roots = {
    reviewer: join(generatedRoot, 'code-reviewer'),
    security: join(generatedRoot, 'security-reviewer'),
    developer: join(generatedRoot, 'developer')
  } as const
  return (command, args, options) => {
    const role = launchRoleOf(roots, args, options?.env)
    const dispatch = role === undefined ? undefined : dispatches[role]
    if (dispatch === undefined) return spawnFn(command, args, options)
    const capability = dispatch.capabilities.mint(dispatch.ttlMs)
    dispatch.writeShim(capability)
    let ended = false
    const end = (): void => {
      if (ended) return
      ended = true
      dispatch.capabilities.revoke(capability)
      dispatch.writeShim()
      dispatch.onEnded?.(capability)
    }
    let child: SpawnedProcessLike
    try {
      child = spawnFn(command, args, options)
    } catch (thrown) {
      end()
      throw thrown
    }
    const pid = (child as { pid?: unknown }).pid
    if (typeof pid === 'number') dispatch.capabilities.bind(capability, pid)
    child.on('close', end)
    child.on('error', end)
    return child
  }
}

/**
 * No agent starts while a settings file is broken: each launch reads the three files again, and a broken one is
 * reported to `onBroken` and refuses the launch.
 */
export function withSettingsGate(
  spawnFn: SpawnFn,
  repoRoot: string,
  onBroken: (broken: BrokenSettings) => void
): SpawnFn {
  return (command, args, options) => {
    const broken = findBrokenSettings(repoRoot)[0]
    if (broken === undefined) return spawnFn(command, args, options)
    onBroken(broken)
    throw new Error(publicBrokenSettingsMessage(broken))
  }
}

/** How many dispatches of one role in a row may lose their tools to a removed socket before the run pauses. */
export const MAX_TOOL_HOST_LOSSES = 2

/**
 * Each agent step's prompt, preceded at its dispatch boundary by its role host's check: a host whose socket file is
 * gone is replaced on the same path before the dispatch's capability is minted. A role whose dispatches lost their
 * tools `MAX_TOOL_HOST_LOSSES` times in a row stops the run with that reason instead of dispatching again.
 */
export function withToolHostBoundaries(
  prompts: Readonly<Record<string, StepPrompt>>,
  hosts: Readonly<Record<string, { role: string; host: ReplaceableDevToolsHost }>>,
  narrate: (line: string) => void
): Record<string, StepPrompt> {
  const bounded: Record<string, StepPrompt> = { ...prompts }
  for (const [step, { role, host }] of Object.entries(hosts)) {
    const prompt = prompts[step]
    bounded[step] = async (rendered, results, context) => {
      const losses = host.consecutiveLosses()
      if (losses >= MAX_TOOL_HOST_LOSSES)
        throw new Error(
          `the ${role} tool host lost its socket during ${losses} dispatches in a row, before each could reach it; the ${step} step is not dispatched again`
        )
      if (await host.replaceIfSocketMissing())
        narrate(
          `the ${role} tool host's socket file was missing at the ${step} dispatch boundary; replaced it on the same path`
        )
      return prompt ? prompt(rendered, results, context) : rendered
    }
  }
  return bounded
}

/**
 * The role-launcher name a tool host's role is generated under: the launchers are keyed by the manifest's role names,
 * so the security host's bridge must be filed under `security-reviewer`, or that role's config falls back to the
 * placeholder bridge command and starts without the loop's tools.
 */
export function launcherRoleOf(hostRole: 'developer' | 'code-reviewer' | 'security'): RoleName {
  return hostRole === 'security' ? 'security-reviewer' : hostRole
}

/** The Engine run's tool hosts: each role's agent step and the bridge shim it is reached through. */
export const ROLE_HOST_BRIDGES = [
  { role: 'developer', step: 'develop', file: 'developer-dev-bridge.sh' },
  { role: 'code-reviewer', step: 'code-review', file: 'code-reviewer-dev-bridge.sh' },
  { role: 'security', step: 'security-review', file: 'security-dev-bridge.sh' }
] as const

/** Each role launcher's bridge command: the tool host's own shim in the run directory, keyed by its launcher role. */
export function roleBridgeCommands(
  runDir: string,
  roleHosts: ReadonlyArray<{ role: 'developer' | 'code-reviewer' | 'security'; file: string }>
): Partial<Record<RoleName, string>> {
  const commands: Partial<Record<RoleName, string>> = {}
  for (const roleHost of roleHosts) commands[launcherRoleOf(roleHost.role)] = join(runDir, roleHost.file)
  return commands
}

/** Reports a failed turn's transport loss and acknowledges successful turns without replaying them. */
export function toolHostRedispatch(
  hosts: Readonly<Record<string, { role: string; host: ReplaceableDevToolsHost }>>
): AgentRedispatch {
  return {
    lost: (step) => {
      const entry = hosts[step]
      if (entry === undefined || entry.host.consecutiveLosses() === 0) return null
      return `the ${entry.role} tool host's socket disappeared during the dispatch`
    },
    succeeded: (step) => hosts[step]?.host.noteDispatchSucceeded?.()
  }
}

/** Where one task's run files go: `<runtimeDir>/engine-runs/<task>`. */
export const runDirectory = (runtimeDir: string, task: number): string => join(runtimeDir, 'engine-runs', String(task))

interface FlowStep {
  id: string
  type: string
  action?: string
  role?: string
}

async function flowSteps(process: LoadedProcess): Promise<FlowStep[]> {
  const { parse } = await import('yaml')
  const { readFileSync } = await import('node:fs')
  return (parse(readFileSync(process.flowPath, 'utf8')) as { steps: FlowStep[] }).steps
}

/** What the dry run shows: the loaded process, the compiled steps, the bound functions and each role's launch. */
export async function dryRunLines(options: {
  process: LoadedProcess
  agent: Agent
  generatedRoot: string
  shimPath: string
}): Promise<string[]> {
  const steps = await flowSteps(options.process)
  const lines = [
    `process ${options.process.identity.id}@${options.process.identity.version} digest ${options.process.digest}`
  ]
  for (const step of steps)
    lines.push(`step ${step.id} ${step.type}${step.action ? ` ${step.action}` : ''}${step.role ? ` ${step.role}` : ''}`)
  for (const step of steps) {
    if (step.type !== 'mechanical' || !step.action) continue
    const binding = ACTION_BINDINGS[step.action] ?? V2_ACTION_BINDINGS[step.action]
    const names = binding ? binding.adapts.map((fn) => fn.name).join(', ') : '(no binding)'
    lines.push(`bound ${step.id} ${step.action}: ${names}`)
  }
  const roles = createRoleLaunchers({
    vendor: vendorOf(options.agent),
    generatedRoot: options.generatedRoot,
    mcpCommand: options.shimPath
  })
  for (const [role, launcher] of Object.entries(roles)) {
    lines.push(`launch ${role}: ${[launcher.command, ...launcher.buildArgs({} as never)].join(' ')}`)
    lines.push(`shim ${role}: ${options.shimPath}`)
  }
  return lines
}

/** Where a run's own Flow is written: the checked-in one with the run's policy ceilings, under its run directory. */
export const renderedFlowPath = (runDir: string): string => join(runDir, 'dev-review.flow.yaml')

/**
 * The stage each node of version 2's Flow belongs to, as the follow view and the status row read it. A node's start
 * moves the run to its stage; the decisions and checks around an agent step count toward that step's stage. The
 * focused checks at ready and the pauses are reached inside a node, so no node maps to them.
 */
export const V2_NODE_STAGES: Readonly<Record<string, Stage>> = {
  'prepare-run': 'develop',
  'reconcile-external-state': 'develop',
  'prepare-sources': 'develop',
  'choose-start': 'develop',
  develop: 'develop',
  'validate-developer-output': 'develop',
  'classify-developer-output': 'develop',
  'prove-conflict-repair': 'develop',
  'classify-conflict-repair': 'develop',
  'classify-approval-carry': 'develop',
  'carry-approvals': 'review',
  'run-mechanical-gates': 'local_checks',
  'check-premise': 'local_checks',
  'assess-gate': 'local_checks',
  'classify-gate-result': 'local_checks',
  'run-security-scan': 'review',
  'dispatch-reviewers': 'review',
  'code-review': 'review',
  'security-review': 'review',
  'run-round-tests': 'review',
  'validate-reviewer-outputs': 'review',
  'classify-reviewer-outputs': 'review',
  'assess-round': 'review',
  'build-revision-handoff': 'review',
  'run-live-checks': 'review',
  'classify-live-result': 'review',
  'ready-push': 'ready_push',
  'classify-ready-push': 'ready_push',
  'open-pull-request': 'pr_opened',
  'classify-pr-opened': 'pr_opened',
  'read-ci-once': 'required_ci',
  'classify-ci-result': 'required_ci',
  'check-publish-mergeability': 'waiting_merge',
  'classify-publish-mergeability': 'waiting_merge',
  'publish-ready-for-merge': 'waiting_merge'
}

/**
 * The paused stage a recorded pause puts the run in, from the reason and detail the pause record holds: a pause for
 * the agent's usage limit waits on the Developer's agent, which resumes at its reset; any other is addressed by the
 * reason's own requested authority — the Operator for an operator-addressed pause and for one the driver raised for
 * its own safety (`self`), which the Operator's `task_resume` continues; the Principal for a principal-addressed pause
 * and for a planner-addressed one, whose task correction is the Principal's planning call.
 */
export function stageOfPause(reason: string, detail: string | undefined): Stage {
  if (isUsageLimitPauseDetail(detail)) return 'paused_developer'
  const authority = (PAUSE_REASON_PROFILE as Record<string, { requestedAuthority: string } | undefined>)[reason]
    ?.requestedAuthority
  if (authority === 'operator' || authority === 'self') return 'paused_operator'
  return 'paused_principal'
}

/**
 * Writes one stage-change line each time the run moves to another stage or round; a repeat writes nothing. Each
 * change is also handed to `record`, beside the line and after it, and a record that fails changes nothing.
 */
export function createStageNarrator(
  write: (line: string) => void,
  now: () => Date = () => new Date(),
  record?: (change: StageChange) => void
) {
  let current: string | null = null
  return (change: StageChange): void => {
    const key = `${change.stage}:${change.round}`
    if (key === current) return
    current = key
    write(formatStageLine(change, now()))
    try {
      record?.(change)
    } catch {
      // The OpenTelemetry side never changes the driver log it sits beside.
    }
  }
}

/** The pause a spent Flow ceiling records. Version 2's assessment enforces the round cap itself, so a spent ceiling there means the approved repair turns ran out. */
export function exhaustedPause(flowKey: LoadedProcess['flowKey']): { reason: PauseReason; detail: string } {
  return flowKey === 'v2'
    ? {
        reason: 'approved_repairs_spent',
        detail: `${V2_APPROVED_REPAIR_ALLOWANCE} approved repair turns ran without a green CI: a ruling grants a fresh run`
      }
    : { reason: 'max_rounds', detail: 'the round cap is reached: a ruling grants a fresh run' }
}

/**
 * The process with its Flow rendered for one run: every decision's `max_revisions` set to the review policy's
 * `maxRounds` in version 1. Version 2 enforces review rounds and ready-push failures in its checkpointed actions,
 * independently of agent dispatches; the Engine's step counter only adds a finite allowance of approved repair turns.
 * That file is the process's Flow. The checked-in Flow keeps literal
 * numbers, which the loader requires; the run compiles the rendered one. A cap that is not a positive whole number
 * leaves the process as it is, since no Flow can carry it.
 */
/** Version 2's allowance of repair turns after approval on top of the review rounds, so the Engine still bounds a run whose CI never turns green. */
export const V2_APPROVED_REPAIR_ALLOWANCE = 10

export function withPolicyCeilings(loaded: LoadedProcess, runDir: string, maxRounds: number): LoadedProcess {
  if (!Number.isInteger(maxRounds) || maxRounds < 1) return loaded
  const flow = parseYaml(readFileSync(loaded.flowPath, 'utf8')) as {
    steps: Array<{ decision?: { max_revisions?: number } }>
  }
  const ceiling = loaded.flowKey === 'v2' ? maxRounds + V2_APPROVED_REPAIR_ALLOWANCE : maxRounds
  for (const step of flow.steps) if (step.decision) step.decision.max_revisions = ceiling
  mkdirSync(runDir, { recursive: true })
  const flowPath = renderedFlowPath(runDir)
  writeFileSync(flowPath, stringifyYaml(flow))
  return { ...loaded, flowPath }
}

/**
 * A launch that lets a reviewer process exit non-zero without failing its step: the exit is appended to its output
 * as one `AGENT_EXIT_EVENT` record and reported as zero, so the reviewer-output step classifies the attempt
 * (`classifyReviewOutcome`) and retries it as the standalone loop does. Every other launch, and a killed process,
 * is passed through as it is.
 */
const STDERR_TAIL_CHARS = 500

export function tolerateReviewerExit(
  spawnFn: SpawnFn,
  isReviewer: (args: readonly string[], env: Readonly<Record<string, string | undefined>> | undefined) => boolean
): SpawnFn {
  return (command, args, options) => {
    const child = spawnFn(command, args, options)
    if (!isReviewer(args, options?.env)) return child
    const stdoutListeners: Array<(chunk: Buffer | string) => void> = []
    const closeListeners: Array<(code: number | null) => void> = []
    // The last of what the process wrote to stderr, so a failed launch names its own reason.
    let stderrTail = ''
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_CHARS)
    })
    // One close handler on the process: the marker reaches the output before any listener learns of the exit.
    child.on('close', (code) => {
      if (code !== null && code !== 0) {
        const stderr = stderrTail.trim()
        const marker = `${JSON.stringify({ type: AGENT_EXIT_EVENT, exit_code: code, ...(stderr === '' ? {} : { stderr }) })}\n`
        for (const write of stdoutListeners) write(marker)
      }
      for (const listener of closeListeners) listener(code === null ? null : 0)
    })
    const wrapped: SpawnedProcessLike = {
      stdin: child.stdin,
      stderr: child.stderr,
      stdout: child.stdout && {
        on: (event: 'data', listener: (chunk: Buffer | string) => void) => {
          stdoutListeners.push(listener)
          child.stdout?.on(event, listener)
        }
      },
      on: ((event: 'close' | 'error', listener: (value: never) => void) => {
        if (event === 'close') closeListeners.push(listener as (code: number | null) => void)
        else child.on('error', listener as (err: Error) => void)
      }) as SpawnedProcessLike['on'],
      kill: (signal?: NodeJS.Signals) => child.kill(signal)
    }
    // The reaper and the executor read the process id from the launch itself.
    const pid = (child as { pid?: unknown }).pid
    return (typeof pid === 'number' ? Object.assign(wrapped, { pid }) : wrapped) as SpawnedProcessLike
  }
}

/** Whether a launch is one of the reviewer roles' generated launches under `generatedRoot`. */
export function isReviewerLaunch(generatedRoot: string) {
  const roots = ['code-reviewer', 'security-reviewer', 'plan-reviewer'].map((role) => join(generatedRoot, role))
  return (args: readonly string[], env: Readonly<Record<string, string | undefined>> | undefined): boolean =>
    roots.some(
      (root) =>
        (env?.CODEX_HOME !== undefined && env.CODEX_HOME === root) || args.some((arg) => arg.startsWith(`${root}/`))
    )
}

/** The role whose generated launch a spawn is, matched by its `CODEX_HOME` or a path argument under that role's root. */
function launchRoleOf<Role extends string>(
  roots: Readonly<Record<Role, string>>,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> | undefined
): Role | undefined {
  return (Object.entries(roots) as Array<[Role, string]>).find(
    ([, root]) => env?.CODEX_HOME === root || args.some((arg) => arg.startsWith(`${root}/`))
  )?.[0]
}

/**
 * Gives each reviewer launch the scratch directory prepared for that role's current attempt, and the Developer its
 * task worktree: the Flow's agent steps all start at the target repository's root, which is the default branch's
 * checkout, never where the Developer works.
 */
export function withReviewerWorkingDirectory(
  spawnFn: SpawnFn,
  generatedRoot: string,
  directoryFor: (role: HeldVerdictRole | 'developer') => string | null
): SpawnFn {
  const roots = {
    reviewer: join(generatedRoot, 'code-reviewer'),
    security: join(generatedRoot, 'security-reviewer'),
    developer: join(generatedRoot, 'developer')
  } as const
  return (command, args, options) => {
    const role = launchRoleOf(roots, args, options?.env)
    const directory = role ? directoryFor(role) : null
    return spawnFn(command, args, directory ? { ...options, cwd: directory } : options)
  }
}

/** Reads each role launch's subscription limits for its seat and round; a run with no readings is left as it is. */
function withLimitReadings(
  spawnFn: SpawnFn,
  readings: LimitReadings | undefined,
  generatedRoot: string,
  round: () => number
): SpawnFn {
  if (readings === undefined) return spawnFn
  const roots = {
    developer: join(generatedRoot, 'developer'),
    'code-reviewer': join(generatedRoot, 'code-reviewer'),
    security: join(generatedRoot, 'security-reviewer')
  } as const
  return readings.watch(spawnFn, (args, env) => {
    const seat = launchRoleOf(roots, args, env)
    return seat === undefined ? undefined : { seat, round: round() }
  })
}

/**
 * Builds the renderer for one agent launch from the vendor and the directory the launch runs in; `observe` takes the
 * steps the stream shows, to record them under the launch's agent turn.
 */
export type AgentRendererFor = (
  agent: Agent,
  worktree: string,
  observe?: (step: AgentStep) => void
) => AgentStreamRenderer

/** The standalone dispatch's own renderer: the vendor's translator, falling back to its `renderEvent`. */
const standaloneRendererFor: AgentRendererFor = (agent, worktree, observe) =>
  createAgentStreamRenderer(
    agent,
    { worktree, home: homedir() },
    agent === 'claude' ? renderClaudeEvent : renderCodexEvent,
    Date.now,
    observe
  )

/** The agent turn each launch's child opened, so the tee that renders its stream records the steps under it. */
const launchTurns = new WeakMap<object, AgentTurn>()

/**
 * Tees each agent launch's stdout into the task's driver log while the agent runs, as the standalone dispatch does:
 * each complete line through that launch's agent-stream renderer, each rendered line written with `appendRoleLine`
 * under the role name the standalone dispatch gives it. The tee is a second `data` listener, so the executor's own
 * reader still gets every byte; a line that fails to render, and any other failure here, is dropped. A launch that is
 * none of the roles' generated launches is passed through untouched.
 */
export function withAgentNarration(
  spawnFn: SpawnFn,
  generatedRoot: string,
  narration: { agent: Agent; logPath: string; rendererFor?: AgentRendererFor }
): SpawnFn {
  const roots = {
    developer: join(generatedRoot, 'developer'),
    'code-reviewer': join(generatedRoot, 'code-reviewer'),
    security: join(generatedRoot, 'security-reviewer')
  } as const
  return (command, args, options) => {
    const child = spawnFn(command, args, options)
    try {
      const role = launchRoleOf(roots, args, options?.env)
      if (role === undefined || !child.stdout) return child
      const renderer = (narration.rendererFor ?? standaloneRendererFor)(
        narration.agent,
        options?.cwd ?? process.cwd(),
        launchTurns.get(child)?.steps.observe
      )
      const decoder = new StringDecoder('utf8')
      // Whatever has arrived since the last complete line: a chunk can split one.
      let carry = ''
      child.stdout.on('data', (chunk: Buffer | string) => {
        try {
          carry += typeof chunk === 'string' ? chunk : decoder.write(chunk)
          const lines = carry.split('\n')
          carry = lines.pop() ?? ''
          for (const line of lines) {
            if (line.trim().length === 0) continue
            try {
              for (const { words, mark, details, callId, commandFrom } of renderer.render(
                JSON.parse(line) as Record<string, unknown>
              ))
                appendRoleLine(narration.logPath, role, words, details, mark, { callId, commandFrom })
            } catch {
              // Not a JSON line, or a renderer that refused it: narration never ends the run it observes.
            }
          }
        } catch {}
      })
    } catch {}
    return child
  }
}

/** The most of a launch's guard count the Engine reads. */
export const GUARD_COUNTS_READ_BYTES = 4 * 1024 * 1024

/** How many calls of one tool the command guard judged with one outcome; a null reason is an allowed call. */
export interface GuardCount {
  tool: string
  reason: GuardReason | null
  calls: number
}

/** The tools the policy of the guard generated in `generatedDir` names; none when it cannot be read. */
function guardToolNames(generatedDir: string): ReadonlySet<string> {
  const script = readFileSync(join(generatedDir, 'hooks', 'pre-tool-use.mjs'), 'utf8')
  const policy = JSON.parse(/^const policy = (.+)$/m.exec(script)?.[1] ?? '{}') as {
    tools?: Record<string, unknown>
    trial?: { tools?: string[] }
  }
  return new Set([...Object.keys(policy.tools ?? {}), ...(policy.trial?.tools ?? [])])
}

/** The start of one count file, then the file removed; null when there is none or it cannot be read. */
function consumeGuardFile(path: string): string | null {
  let text: string | null = null
  try {
    // Never through a link and never waiting on a pipe: the file was written with the agent's own rights.
    const file = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
    try {
      const found = fstatSync(file)
      if (found.isFile()) {
        const buffer = Buffer.alloc(Math.min(found.size, GUARD_COUNTS_READ_BYTES))
        text = buffer.subarray(0, readSync(file, buffer, 0, buffer.length, 0)).toString('utf8')
      }
    } finally {
      closeSync(file)
    }
  } catch {}
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    // A count that cannot be removed would be counted again: it is not counted at all.
    return null
  }
  return text
}

/**
 * Takes the calls the command guard counted in `generatedDir` and removes them, so each is counted once, whether
 * its launch has just ended or its driver died. A line that does not parse or names a tool the role's policy does
 * not name is skipped; a reason the closed list does not hold is `other`. No file gives no count, never a zero.
 */
export function takeGuardCounts(generatedDir: string): GuardCount[] {
  const file = join(generatedDir, GUARD_CALLS_FILE)
  // Renamed before it is read, so a line written meanwhile starts a new file rather than being lost.
  const taken = `${file}.taken`
  const texts = [consumeGuardFile(taken)]
  try {
    renameSync(file, taken)
    texts.push(consumeGuardFile(taken))
  } catch {}
  const lines = texts.flatMap((text) => text?.split('\n') ?? []).filter(Boolean)
  if (lines.length === 0) return []
  const tools = guardToolNames(generatedDir)
  const reasons = refusalReasonsFor(GUARD_CHECK)
  const counts = new Map<string, GuardCount>()
  for (const line of lines) {
    let entry: { tool?: unknown; reason?: unknown }
    try {
      entry = JSON.parse(line) ?? {}
    } catch {
      continue
    }
    const { tool } = entry
    if (typeof tool !== 'string' || !tools.has(tool)) continue
    if (entry.reason !== null && typeof entry.reason !== 'string') continue
    const reason =
      entry.reason === null ? null : ((reasons.includes(entry.reason) ? entry.reason : 'other') as GuardReason)
    const key = JSON.stringify([tool, reason])
    const count = counts.get(key) ?? { tool, reason, calls: 0 }
    count.calls += 1
    counts.set(key, count)
  }
  return [...counts.values()]
}

/** The launch a guard count belongs to: its agent span, when one was recorded, and its round. */
export interface GuardLaunch {
  agent?: SpanParent
  round: number
}

/** Each launch's child and the launch it is, so its guard count is recorded under it. */
const guardLaunches = new WeakMap<object, GuardLaunch>()

/**
 * Hands `record` what each role launch's command guard counted, with the launch that counted it: when the launch
 * ends, and before the next launch of the role starts, so what a dead driver left is taken too. The launch is
 * kept beside the generated folders, where no role writes, for the driver that takes what a dead one left. A
 * count that cannot be read or recorded is dropped and ends no launch. `spawnFn` is the usage wrapper, which
 * opens the launch's agent turn.
 */
export function withGuardCounts(
  spawnFn: SpawnFn,
  generatedRoot: string,
  record: (counts: readonly GuardCount[], launch: GuardLaunch | undefined) => void
): SpawnFn {
  const roots = {
    developer: join(generatedRoot, 'developer'),
    reviewer: join(generatedRoot, 'code-reviewer'),
    security: join(generatedRoot, 'security-reviewer')
  } as const
  return (command, args, options) => {
    const role = launchRoleOf(roots, args, options?.env)
    if (role === undefined) return spawnFn(command, args, options)
    const kept = join(dirname(generatedRoot), `guard-launch-${role}.json`)
    const drain = (launch: GuardLaunch | undefined): void => {
      try {
        record(takeGuardCounts(roots[role]), launch)
      } catch {}
    }
    let previous: GuardLaunch | undefined
    try {
      previous = JSON.parse(readFileSync(kept, 'utf8'))
    } catch {}
    drain(previous)
    const child = spawnFn(command, args, options)
    try {
      const launch = guardLaunches.get(child)
      if (launch === undefined) rmSync(kept, { force: true })
      else writeFileSync(kept, JSON.stringify(launch), { mode: 0o600 })
    } catch {}
    try {
      child.on('close', () => drain(guardLaunches.get(child)))
    } catch {}
    return child
  }
}

/**
 * Writes one judged-tool record for each tool and outcome the command guard counted, under the check's name and
 * under the agent span of the launch that made the calls.
 */
export function recordGuardCounts(
  counts: readonly GuardCount[],
  launch: GuardLaunch,
  log: Pick<NonNullable<ReturnType<RunRecorder['handle']>>, 'checks'> | undefined
): void {
  for (const { tool, reason, calls } of counts)
    log?.checks.judged({
      ...launch,
      tool,
      judgedBy: [GUARD_CHECK],
      ...(reason === null ? {} : { refusedBy: GUARD_CHECK, refusalReason: reason }),
      calls
    })
}

/** What one role's agent launch used, as `withDispatchUsage` reports it when the launch ends. */
export interface LaunchUsage {
  role: HeldVerdictRole | 'developer'
  /** The coding agent the launch ran. */
  agent: Agent
  /** Whether the launch continued an earlier session: for Claude, exactly when its arguments carry `--resume`. */
  resumed: boolean
  reading: DispatchUsageReading
  exitCode: number | null
  durationMs: number
  attribution?: LaunchLogAttribution
  /** The launch's agent turn, opened when it was spawned; the report ends it. */
  turn?: AgentTurn
}

/** Opens one launch's agent turn when it is spawned: the role it runs, the attribution it was claimed under, and when it started. */
export type StartLaunchTurn = (
  role: LaunchUsage['role'],
  attribution: LaunchLogAttribution | undefined,
  startedAt: number
) => AgentTurn | undefined

/** The most of a launch's stdout kept at each end: the session id and model are printed first, the usage line last. */
const USAGE_STDOUT_KEEP = 4 * 1024 * 1024

/**
 * Reads each role launch's token usage from its own stdout when it ends, the way the standalone dispatch reads it
 * (`readDispatchUsage`), and reports it to `onUsage`. The read is a second `data` listener, so the executor's own reader
 * still gets every byte; a launch that is none of the roles' generated launches, and any failure here, is passed
 * through untouched.
 */
export function withDispatchUsage(
  spawnFn: SpawnFn,
  generatedRoot: string,
  agent: Agent,
  onUsage: (launch: LaunchUsage) => void,
  now: () => number = Date.now,
  attributionOf?: (role: LaunchUsage['role']) => LaunchLogAttribution,
  startTurn?: StartLaunchTurn,
  /** Told the role of a launch before its process is spawned, so what it writes precedes the whole turn. */
  beforeLaunch?: (role: LaunchUsage['role']) => void
): SpawnFn {
  const roots = {
    developer: join(generatedRoot, 'developer'),
    reviewer: join(generatedRoot, 'code-reviewer'),
    security: join(generatedRoot, 'security-reviewer')
  } as const
  return (command, args, options) => {
    try {
      const launching = launchRoleOf(roots, args, options?.env)
      if (launching !== undefined) beforeLaunch?.(launching)
    } catch {}
    const child = spawnFn(command, args, options)
    try {
      const role = launchRoleOf(roots, args, options?.env)
      if (role === undefined || !child.stdout) return child
      const attribution = attributionOf?.(role)
      const startedAt = now()
      // The launch's agent turn opens here, where the process is spawned, and ends in this same process when it closes.
      const turn = startTurn?.(role, attribution, startedAt)
      if (turn !== undefined) launchTurns.set(child, turn)
      if (attribution !== undefined)
        guardLaunches.set(child, {
          round: attribution.round,
          ...(turn?.ref === undefined ? {} : { agent: turn.ref })
        })
      const decoder = new StringDecoder('utf8')
      let head = ''
      let tail = ''
      child.stdout.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
        if (head.length < USAGE_STDOUT_KEEP) head += text.slice(0, USAGE_STDOUT_KEEP - head.length)
        tail = (tail + text).slice(-USAGE_STDOUT_KEEP)
      })
      child.on('close', (code: number | null) => {
        try {
          const reading = readDispatchUsage(agent, { tail, head })
          onUsage({
            role,
            agent,
            resumed: agent === 'claude' && args.includes('--resume'),
            reading,
            exitCode: code,
            durationMs: now() - startedAt,
            attribution,
            turn
          })
        } catch {
          // Reading usage never ends the run it observes.
        }
      })
    } catch {}
    return child
  }
}

/** Restores only checkpointed observations, without emitting another launch or usage event. */
export function restoreCheckpointUsage(task: TaskInput, agent: Agent, results: Record<string, StepNodeResult>): void {
  if (!task.recordUsage) return
  for (const [role, step] of [
    ['developer', 'develop'],
    ['reviewer', 'code-review'],
    ['security', 'security-review']
  ] as const) {
    const result = results[step]
    let usage: DispatchUsageReading['usage'] = null
    if (result?.kind === 'agent-spawn') {
      try {
        const stdout = result.events
          .map((event) => (typeof event === 'string' ? event : JSON.stringify(event)))
          .join('\n')
        usage = readDispatchUsage(agent, {
          head: stdout.slice(0, USAGE_STDOUT_KEEP),
          tail: stdout.slice(-USAGE_STDOUT_KEEP)
        }).usage
      } catch {}
    }
    task.recordUsage(role, usage)
  }
}

/** Advances a role's launch attempt durably before the launch can emit usage. */
export function claimLaunchAttribution(
  runDir: string,
  thread: string,
  role: LaunchUsage['role'],
  round: number
): LaunchLogAttribution {
  const path = join(runDir, 'launch-attempts.json')
  let attempts: Record<string, number> = {}
  if (existsSync(path)) attempts = JSON.parse(readFileSync(path, 'utf8'))
  const key = JSON.stringify([thread, role])
  const attempt = (attempts[key] ?? 0) + 1
  attempts[key] = attempt
  mkdirSync(runDir, { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(attempts), { mode: 0o600 })
  renameSync(temporary, path)
  return { role: role === 'reviewer' ? 'code-reviewer' : role === 'security' ? 'security' : role, round, attempt }
}

/**
 * The seat an Engine launch's agent sits in, as the standalone dispatch names it: the attribution it was claimed
 * under names it, and a launch with none is named from its role.
 */
export function launchSeatOf(role: LaunchUsage['role'], attribution?: LaunchLogAttribution): string {
  return attribution?.role ?? (role === 'reviewer' ? 'code-reviewer' : role)
}

/**
 * Opens the agent turn of one launch: an `invoke_agent` span for its seat, written as the standalone dispatch writes
 * its own, with the launch's attempt and the model it asked for.
 */
export function startLaunchTurn(
  input: {
    agent: Agent
    model: string | null
    loopId: string
    recorder?: RunRecorder
    inputs?: AgentTurnStart['inputs']
    /** The run's generation: a fresh run of a later generation restarts its attempts, so its key names it. */
    generation?: number
  },
  role: LaunchUsage['role'],
  attribution: LaunchLogAttribution | undefined,
  startedAt: number
): AgentTurn {
  const seat = launchSeatOf(role, attribution)
  return (input.recorder ?? runRecorder()).turn({
    seat,
    provider: input.agent,
    codingAgent: input.agent,
    ...(input.model === null ? {} : { model: input.model }),
    ...(attribution?.round === undefined ? {} : { round: attribution.round }),
    key: `${input.loopId}:${seat}:${attribution?.attempt ?? startedAt}${
      input.generation !== undefined && input.generation > 1 ? `:g${input.generation}` : ''
    }`,
    startTime: startedAt,
    // The versions of the review inputs the launch was dispatched with; a launch with none writes none.
    ...(input.inputs === undefined ? {} : { inputs: input.inputs })
  })
}

/**
 * Ends one launch's agent turn when its process closes: the tokens it used, or why they are not known, then what
 * came out of it, or how it failed. A launch that ran into the vendor's usage limit names the reset time.
 */
export function endLaunchTurn(launch: LaunchUsage, limit: UsageLimit | null): void {
  const turn = launch.turn
  if (turn === undefined) return
  recordUsage(turn, launch.reading.cacheUsage, launch.reading.units, { agent: launch.agent, resumed: launch.resumed })
  const attempt = launch.attribution?.attempt ?? null
  if (launch.exitCode === 0) {
    turn.returned({
      outcome: 'done',
      attempt,
      ...(launch.reading.model === null ? {} : { responseModel: launch.reading.model })
    })
    return
  }
  turn.failed({
    errorType: limit === null ? 'crash' : 'usage_limit',
    attempt,
    ...(limit === null || limit.resetAtMs === null ? {} : { resetAt: new Date(limit.resetAtMs).toISOString() })
  })
}

/** The agent step each launch role's process runs in. */
const AGENT_STEP_OF_LAUNCH_ROLE: Record<LaunchUsage['role'], string> = {
  developer: 'develop',
  reviewer: 'code-review',
  security: 'security-review'
}

/** Each step function, unchanged except that `note` is told the value it throws before the throw goes on. */
function notingThrown<A extends unknown[], R>(
  steps: Readonly<Record<string, (...args: A) => R | Promise<R>>>,
  note: (thrown: unknown) => void
): Record<string, (...args: A) => Promise<R>> {
  return Object.fromEntries(
    Object.entries(steps).map(([name, step]) => [
      name,
      async (...args: A) => {
        try {
          return await step(...args)
        } catch (thrown) {
          note(thrown)
          throw thrown
        }
      }
    ])
  )
}

/**
 * The runner's Log sink, each event narrated into the driver log right after it is emitted, with the events
 * narrated before it as context: what the standalone loop's `logEvents` does after each event it writes. The
 * translator and the runner share the one wrapped sink, so no event is narrated twice; a narration failure is dropped.
 * A conflict re-entry is narrated with no earlier events, as the standalone's watching driver narrates its own.
 */
export function narratingLog(
  log: (event: unknown, attribution?: LaunchLogAttribution) => void,
  logPath: string,
  task: number,
  narrateEvent: typeof narrateDriverEvent = narrateDriverEvent
): (event: unknown, attribution?: LaunchLogAttribution) => void {
  const narrated: unknown[] = []
  return (event, attribution) => {
    log(event, attribution)
    try {
      const reentry = (event as { event?: unknown } | null)?.event === 'conflict_reentry'
      narrateEvent(logPath, event, reentry ? [] : narrated, task)
    } catch {}
    narrated.push(event)
  }
}

/** One execution of a step, in the order the Engine started them. */
export interface TraceStep {
  nodeId: string
  attempt: number
  /** The step's exit code; null for an agent step that ran again later (the executor keeps only the last result) or one that never reported. */
  exitCode: number | null
  /** The message and stack of the error a bound action threw; absent when the step did not throw. */
  error?: string
  /** The `node:streaming` events delivered while the step ran, as delivered. */
  streaming: unknown[]
}

export interface RunTrace {
  task: number
  agent: Agent
  loopId: string
  outcome: string
  error?: string
  /** The reason the handoff paused the run for, when it did. */
  pauseReason?: string
  steps: TraceStep[]
  verdicts: Record<string, unknown>
}

const REVIEW_STEPS = ['code-review', 'security-review'] as const

/** Builds the trace of a run from what the Engine delivers and what the actions return. */
export function createTraceRecorder(
  meta: { task: number; agent: Agent; loopId: string },
  report: (line: string) => void = (line) => process.stderr.write(`${line}\n`)
) {
  const steps: TraceStep[] = []
  const attempts = new Map<string, number>()
  const open = (nodeId: string): TraceStep | undefined => {
    for (let i = steps.length - 1; i >= 0; i--) if (steps[i]?.nodeId === nodeId) return steps[i]
    return undefined
  }
  return {
    onEvent(event: NodeLifecycle): void {
      if (event.type === 'node:start') {
        const attempt = (attempts.get(event.nodeId) ?? 0) + 1
        attempts.set(event.nodeId, attempt)
        steps.push({ nodeId: event.nodeId, attempt, exitCode: null, streaming: [] })
      } else if (event.type === 'node:streaming') open(event.nodeId)?.streaming.push(event)
      else if (event.type === 'node:failed') {
        // An agent step's failure arrives here; a mechanical one was already recorded by `tracedActions`.
        const step = open(event.nodeId)
        if (!step || step.error !== undefined) return
        step.error = event.error.split('\n').slice(0, 8).join('\n')
        if (step.exitCode === null) step.exitCode = 1
        report(`step ${event.nodeId} failed: ${step.error}`)
      }
    },
    recordExit(nodeId: string, exitCode: number, error?: string): void {
      const step = open(nodeId)
      if (!step) return
      step.exitCode = exitCode
      if (error !== undefined) step.error = error
    },
    finish(
      outcome: string,
      results: Readonly<Record<string, StepNodeResult>>,
      error?: string,
      pauseReason?: string
    ): RunTrace {
      for (const [nodeId, result] of Object.entries(results)) {
        const last = open(nodeId)
        if (last && last.exitCode === null) last.exitCode = result.exitCode
      }
      const verdicts: Record<string, unknown> = {}
      for (const step of REVIEW_STEPS) verdicts[step] = parseReviewResult(agentOutput(results, step))
      return {
        ...meta,
        outcome,
        ...(error === undefined ? {} : { error }),
        ...(pauseReason === undefined ? {} : { pauseReason }),
        steps,
        verdicts
      }
    }
  }
}

/**
 * The bound functions a step calls that only read the forge, a clock or the driver's own records: every other bound
 * function may write the repository or start a child process, so the round's git read memo is emptied after it.
 */
export const BOUND_PURE_READS: ReadonlySet<string> = new Set([
  'fetchSourceRevision',
  'pullRequestView',
  'findOpenPrForBranch',
  'readWorktreeHead',
  'fetchPrBody',
  'liveVendorSignedIn',
  'resolveSecurityScanCommand',
  'changedPaths',
  'fetchCiConclusion',
  'fetchSettledCiConclusion',
  'fetchFailingCheckRuns',
  'fetchFailedCheckWorkflowRunIds',
  'resolveParentHead',
  'fetchParentFailingCheckRuns',
  'fetchParentCiConclusion',
  'fetchMergeableState',
  'readComparisonBase',
  'localGateControl',
  'setupRetrySleep',
  'evidenceRetrySleep'
])

/** Version 2's functions that only read the forge, a clock or the driver's own records, as `BOUND_PURE_READS`. */
export const V2_PURE_READS: ReadonlySet<string> = new Set([
  'stagedPullRequest',
  'findOpenPullRequest',
  'readyDeadlineMs',
  'readRequiredCi',
  'findDraftPullRequest',
  'readHeadWorkflows',
  'skippedForDraft',
  'progressMoment',
  'progressEvery',
  'now',
  'wallNow',
  'sleep',
  'log',
  'readCheckExcerpt',
  'readJobSilentHost',
  'readPostedVerdicts',
  'readUnconsumedSendBack'
])

/**
 * The actions, each run as one driver step of the round with the git read memo serving (`withGitReadMemo`): emptied
 * as the step starts and ends, and after each bound function the step calls that is not a pure read.
 */
export function withRoundGitReadMemo(actions: ActionRegistry, task?: TaskInput): ActionRegistry {
  return Object.fromEntries(
    Object.entries(actions).map(([name, action]) => [
      name,
      (context: Parameters<typeof action>[0]) =>
        withGitReadMemo(async () => {
          if (task?.bound) task.bound = clearingAfterEffects(task.bound, BOUND_PURE_READS)
          if (task?.v2) task.v2 = clearingAfterEffects(task.v2, V2_PURE_READS)
          return action(context)
        })
    ])
  )
}

/**
 * Every launch through `spawnFn` is an agent turn for the git read memo: no read is served from it while the launch
 * runs, and it is emptied as the launch starts and again once it closes or fails — the agent commits in its worktree.
 */
export function withAgentTurnMemoBypass(spawnFn: SpawnFn): SpawnFn {
  return (command, args, options) => {
    beginAgentTurn()
    let ended = false
    const end = (): void => {
      if (ended) return
      ended = true
      endAgentTurn()
    }
    let child: SpawnedProcessLike
    try {
      child = spawnFn(command, args, options)
    } catch (error) {
      end()
      throw error
    }
    child.on('close', end)
    child.on('error', end)
    return child
  }
}

/** The actions, each reporting its exit code to the trace. */
export function tracedActions(
  actions: ActionRegistry,
  trace: Pick<ReturnType<typeof createTraceRecorder>, 'recordExit'>,
  report: (line: string) => void = (line) => process.stderr.write(`${line}\n`)
): ActionRegistry {
  return Object.fromEntries(
    Object.entries(actions).map(([name, action]) => [
      name,
      async (context: Parameters<typeof action>[0]) => {
        try {
          const result = await action(context)
          trace.recordExit(context.nodeId, result.exitCode)
          return result
        } catch (error) {
          const detail = (error instanceof Error ? (error.stack ?? error.message) : String(error))
            .split('\n')
            .slice(0, 8)
            .join('\n')
          trace.recordExit(context.nodeId, 1, detail)
          report(`step ${context.nodeId} failed: ${detail}`)
          throw error
        }
      }
    ])
  )
}

export interface LogSinkLike {
  log: (event: never, attribution?: LaunchLogAttribution) => void
  drain: () => Promise<void>
  /** The id every record of the run carries; the run's Log handle is connected with it. */
  runId?: string
}

/** An evaluation trial's values, worked out before the run starts. */
export interface EngineTrial {
  start: TrialStart
  /** `owner/repo` of the trial's Issue. */
  repository: string
  issue: TrialIssue
}

/** Makes the trial's folder under the run directory and the values each role's launch is narrowed with. */
export function prepareTrialLaunch(trial: EngineTrial, runtimeDir: string, task: number): TrialLaunch {
  const runDir = runDirectory(runtimeDir, task)
  const scratch = join(runDir, 'scratch')
  mkdirSync(scratch, { recursive: true })
  const rounds = runPath(runtimeDir, task, { area: 'rounds' })
  mkdirSync(rounds, { recursive: true })
  return {
    ...trial.start,
    folder: makeTrialFolder({
      folder: trialFolderOf(runDir),
      repository: trial.repository,
      issue: trial.issue,
      programs: trial.start.programs,
      scratch: realpathSync(scratch)
    }),
    scratchRoot: join(runDir, 'trial-scratch'),
    reviewCopies: { root: rounds, names: { 'code-reviewer': 'reviewer', 'security-reviewer': 'security' } }
  }
}

const trialFolderOf = (runDir: string): string => join(runDir, 'trial')

/**
 * Refuses a start whose trial setting differs from the one the task's run began with. `record` marks a new
 * trial, and is passed only where the run records its flow: a start that fails earlier leaves nothing behind.
 */
export function bindTrialRun(runtimeDir: string, task: number, asked: boolean, record = false): void {
  bindTrialToRun({
    record,
    marker: join(runDirectory(runtimeDir, task), 'trial-run'),
    asked,
    started: recordedRunFlow(runtimeDir, task) !== undefined
  })
}

/** The Issue as the trial froze it at its first start; read from the forge only while no copy exists. */
export async function trialIssueOf(
  runtimeDir: string,
  task: number,
  repository: string,
  read: (task: number, repository: string) => TrialIssue | Promise<TrialIssue> = (n, slug) =>
    engineTracker().fetchTrialIssue(n, slug)
): Promise<TrialIssue> {
  return frozenTrialIssue(trialFolderOf(runDirectory(runtimeDir, task)))?.issue ?? (await read(task, repository))
}

/** What one ask for the next investigation came to; `off` starts no process, and says when no setting could be read. */
export type NextInvestigationStart =
  | { kind: 'off'; unreadable?: true }
  | { kind: 'started' }
  | { kind: 'failed'; reason: string }

/** The file in the runtime folder that takes everything the started command prints. */
export const NEXT_INVESTIGATION_OUTPUT = 'council-next.log'

/** How long the read of the setting may take before it counts as unreadable. */
const NEXT_INVESTIGATION_READ_LIMIT_MS = 10_000

/** What names this run, its task or its roles; a command given them would file its records under this run. */
const RUN_MARKS = [
  CLI_ENTRY_ENV,
  'VINAYA_DRIVER_PID',
  'VINAYA_ROLE',
  'VINAYA_HOST',
  'VINAYA_TASK',
  'VINAYA_ROUND',
  'VINAYA_PR',
  'VINAYA_RUN_ID',
  'VINAYA_RUN',
  'VINAYA_ATTEMPT',
  'VINAYA_PARENT_EVENT',
  'VINAYA_WORK_REF',
  'VINAYA_FLOW',
  'VINAYA_FLOW_VERSION',
  'VINAYA_PROCESS_ID',
  'VINAYA_PROCESS_VERSION',
  'VINAYA_PROCESS_DIGEST',
  'VINAYA_RUNNER_ID',
  'VINAYA_RUNNER_VERSION'
]

/** The environment the next investigation starts with: the run's own, without what marks it. */
function nextInvestigationEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(([name]) => !name.startsWith('VINAYA_ENGINE_') && !RUN_MARKS.includes(name))
  )
}

/**
 * The installed program's entry. A supervised child of a source checkout may run from a replaced copy of the source,
 * which is removed when the run ends, so it takes the entry of the target repository's checkout.
 */
export function nextInvestigationEntry(repoRoot: string, env: NodeJS.ProcessEnv): string {
  const fromSourceCheckout = env[ENGINE_CHILD_ENV] === '1' && Boolean(env[ENGINE_SOURCE_LOCK_ENV])
  return fromSourceCheckout ? join(repoRoot, 'apps', 'cli', 'src', 'index.ts') : cliEntryFor()
}

/** The file in the runtime folder that takes everything the started Advisor prints. */
export const ADVISOR_OUTPUT = 'council-advise.log'

interface CouncilStartInput {
  repoRoot: string
  runtimeDir: string
  /** `owner/repo`; `null` leaves the default branch unreadable. */
  repository: string | null
  /** The default branch's configuration file, base64; the forge's unless a test supplies its own. */
  fetchConfig?: () => string
  env?: NodeJS.ProcessEnv
  spawn?: typeof spawnProcess
}

/**
 * The live start of `vinaya council next`: the default branch's `council.automatic` is asked first, and only when it
 * is set, and the personal file of this computer does not turn it off, is the command started, detached and never
 * waited for. A setting that cannot be read starts nothing. Whether an investigation is due is the command's own
 * decision.
 */
export function liveNextInvestigation(input: CouncilStartInput): () => NextInvestigationStart {
  return liveCouncilStart(input, { setting: 'automatic', args: ['next'], output: NEXT_INVESTIGATION_OUTPUT })
}

/**
 * The live start of `vinaya council advise` for one task, under `council.advisor`, in the same way. Whether the
 * question was asked already is the command's own decision.
 */
export function liveAdvisor(input: CouncilStartInput & { task: number }): () => NextInvestigationStart {
  return liveCouncilStart(input, { setting: 'advisor', args: ['advise', String(input.task)], output: ADVISOR_OUTPUT })
}

function liveCouncilStart(
  input: CouncilStartInput,
  command: { setting: 'automatic' | 'advisor'; args: string[]; output: string }
): () => NextInvestigationStart {
  const fetchConfig =
    input.fetchConfig ??
    (() => {
      if (input.repository === null) throw new Error('no repository')
      return execFileSync('gh', ['api', `repos/${input.repository}/contents/vinaya.config.json`, '--jq', '.content'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: NEXT_INVESTIGATION_READ_LIMIT_MS,
        killSignal: 'SIGKILL'
      })
    })
  return () => {
    try {
      const config = loadTrustAnchorConfigStrict(fetchConfig)
      if (!readCouncilStartSetting(command.setting, config, input.repoRoot)) return { kind: 'off' }
    } catch {
      return { kind: 'off', unreadable: true }
    }
    try {
      const env = input.env ?? process.env
      const output = openSync(join(input.runtimeDir, command.output), 'a')
      try {
        const child = (input.spawn ?? spawnProcess)(
          process.execPath,
          [nextInvestigationEntry(input.repoRoot, env), 'council', ...command.args],
          {
            cwd: input.repoRoot,
            detached: true,
            stdio: ['ignore', output, output],
            env: nextInvestigationEnv(env)
          }
        )
        // A start the system refuses is reported after this returns; unheard, it would end the run's process.
        child.on('error', () => {})
        child.unref()
        return child.pid === undefined
          ? { kind: 'failed', reason: 'the system started no process' }
          : { kind: 'started' }
      } finally {
        closeSync(output)
      }
    } catch (error) {
      return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) }
    }
  }
}

/** Asks for the next investigation and says in the run's log what became of a start. Never throws. */
function askForNextInvestigation(options: EngineRunOptions, logPath: string): void {
  askCouncil(options, logPath, options.nextInvestigation, 'the next investigation', NEXT_INVESTIGATION_OUTPUT)
}

/** Asks the Advisor, only for a pause that holds the Developer's accepted question. Never throws. */
function askForAdvice(options: EngineRunOptions, logPath: string, held: PauseState | null): void {
  if (held === null || acceptedScopeResultOf(held) === null) return
  const start = askCouncil(options, logPath, options.advisor, 'the Advisor', ADVISOR_OUTPUT)
  // A started command writes its own records.
  if (start === undefined || start.kind === 'started') return
  try {
    // A question whose outcome is kept was asked already; a file that cannot be read holds one too.
    if (readKeptAdvice(options.runtimeDir, held) !== null) return
  } catch {
    return
  }
  recordAdviceNotAsked(
    options.adviceLog ?? liveAdviceLog,
    held,
    start.kind === 'failed' ? 'not_started' : start.unreadable ? 'setting_unreadable' : 'not_set'
  )
}

/** One start of a council command: none for an evaluation trial, and one line of the run's log for what became of it. */
function askCouncil(
  options: EngineRunOptions,
  logPath: string,
  ask: (() => NextInvestigationStart) | undefined,
  what: string,
  output: string
): NextInvestigationStart | undefined {
  if (options.trial !== undefined || ask === undefined) return undefined
  let start: NextInvestigationStart
  try {
    start = ask()
  } catch (error) {
    start = { kind: 'failed', reason: error instanceof Error ? error.message : String(error) }
  }
  try {
    if (start.kind === 'started') appendDriverLine(logPath, `Started ${what}; its output is in ${output}.`, 'done')
    else if (start.kind === 'failed')
      appendDriverLine(
        logPath,
        `${what[0]?.toUpperCase()}${what.slice(1)} could not be started: ${start.reason}`,
        'failed'
      )
  } catch {
    // A council command is never a reason to fail the run.
  }
  return start
}

export interface EngineRunOptions {
  /** Where the record of an Advisor this run did not start goes; the process's own Log when absent. */
  adviceLog?: AdviceLog
  /** Present only for an evaluation trial. */
  trial?: EngineTrial
  args: EngineArgs
  process: LoadedProcess
  /** The repository the task runs in. */
  repoRoot: string
  /** Where the shim's CLI entry is found: the Vinaya install. Defaults to `repoRoot`, which is the install when Vinaya runs on itself. */
  cliRoot?: string
  /** The dev-tools bridge file the shim runs; takes precedence over `cliRoot`. The live runner names the program table's file. */
  bridgeProgram?: string
  runtimeDir: string
  loopId: string
  taskInput: TaskInput
  /** Replaces the actions built from `taskInput`; for a run that must not reach the forge. */
  actions?: ActionRegistry
  /** Reads the rate-limit endpoint when a round ends on a GitHub rate limit. */
  rateLimitReader?: RateLimitReader
  sink: LogSinkLike
  /** The recorder each launch's agent turn is written through; absent, the process's own. */
  turnRecorder?: RunRecorder
  startHost: (options: Parameters<typeof startDevToolsHost>[0]) => Promise<Pick<DevToolsHost, 'close'>>
  devToolsContext: DeveloperToolContext
  /** Told every Engine event, unaltered, before the trace and the Log see it. */
  observe?: (event: NodeLifecycle) => void
  spawnFn?: SpawnFn
  /** Saves the subscription limits of the run's agents on this computer; absent, none is read or asked for. */
  limitReadings?: LimitReadingsOptions
  control?: RunControl
  out?: (line: string) => void
  execPath?: string
  /** The Developer's prompt facts, read each time its step starts; absent leaves the prompt as the Flow renders it. */
  developerFacts?: () => Promise<DeveloperPromptFacts>
  /**
   * The default branch's `LESSONS.md`, or null when it has none; read once for each new Developer session, and a failed
   * read is a driver-log line. Absent, the Developer is given no lessons.
   */
  projectLessons?: () => Promise<string | null>
  /** Told when the Developer step starts, so the live context records the head and base that turn publishes against. */
  beginDeveloperTurn?: () => Promise<void | DeveloperTurnStart>
  /** Called when a newer ruling resumes the halted run, so the next round-test step runs the tests again. */
  onRulingResume?: () => void
  /** Reads the kind of the ruling that resumed the run, for the Log; the real pause, resolution and forge reads unless a test supplies its own. */
  readResumeRulingKind?: (root: string, task: number) => LogRulingKind | null | Promise<LogRulingKind | null>
  /** Called when the driver continues a pause raised by a moved review input, so the round's tests run again on the new inputs. */
  onInputRecovery?: () => void
  /** Handed the call that writes the focused-checks stage line, for the ready push to make when its explicit Test Plan run starts. */
  registerFocusedChecks?: (notify: () => void) => void
  /**
   * Called whenever the run stops working: before it watches a pause (a halt, the round cap, a cancel) and once
   * more as it ends, however it ends. Version 2 ends its storage pushes here, so no later push skips the tests.
   */
  onRunHalted?: () => void
  /**
   * Starts the next investigation, asked at the same two moments as `onRunHalted` and never for an evaluation trial
   * or a shadow run. Only the live run supplies it.
   */
  nextInvestigation?: () => NextInvestigationStart
  /**
   * Starts the Advisor, asked only as the run begins to wait on a pause that holds the Developer's accepted question,
   * and never for an evaluation trial or a shadow run. Only the live run supplies it.
   */
  advisor?: () => NextInvestigationStart
  /** Whether the pull request a held verdict would publish is in conflict; the live forge read unless a test supplies its own. */
  heldPullRequestConflicts?: () => Promise<boolean>
  /** Reads a checkpoint's recorded agent before a resume; the checkpoint's own provenance unless a test supplies its own. */
  readAgentProvenance?: typeof readAgentProvenance
  /** Called with the Developer's vendor session once its turn's agent has finished. */
  completeDeveloperTurn?: (resumeId: string | null) => void
  /** The Linux host opt-in: the generated Claude settings allow Unix sockets and the variable is forwarded to the agent. */
  allowUnixSockets?: boolean
  /** The `agentLocalPorts` opt-in as read from the default branch: a role that runs commands may use local ports. */
  allowLocalPorts?: boolean
  /** The `agentPackageServers` hosts as read from the default branch: a role that runs commands may reach them too. */
  packageServers?: readonly string[]
  /** The code revision recorded on every checkpoint; defaults to the HEAD of `repoRoot`, the checkout the runner runs from. */
  revision?: string
  /** What the runner does around the run; every member defaults to the live behaviour. */
  lifecycle?: EngineLifecycleOptions
  /** Replaces the writers and forge posts a pause hands off to; for a run that must not reach them. */
  handoffDeps?: HandoffDeps
  /** Replaces the driver log's agent-stream renderer or event narration; the standalone loop's own by default. */
  narration?: {
    rendererFor?: AgentRendererFor
    narrateEvent?: typeof narrateDriverEvent
    narrateAgentRecord?: typeof narrateAgentRecord
  }
  /** The key the role hosts' sockets are derived from; `engine-<task>` unless a run beside the live one needs its own. */
  hostKey?: string
  /**
   * The start-of-run sweep of finished tasks' worktrees and folders: started before the legs, never waited on before
   * the first dispatch, awaited before the runner returns unless a signal stopped the run. A failure is written to the
   * driver log and never ends the run. Absent, nothing is swept; only the runner's own entry sets the live sweep.
   */
  sweepTasks?: (task: number, runtimeDir: string, log: (line: string, mark: 'done' | 'failed') => void) => Promise<void>
}

/** The live start-of-run sweep: `sweepModernTasksAsync`, over this run's runtime directory with its own task excluded. */
export async function liveSweepTasks(
  task: number,
  runtimeDir: string,
  log: (line: string, mark: 'done' | 'failed') => void
): Promise<void> {
  let removed = 0
  let kept = 0
  await sweepModernTasksAsync(
    task,
    (decision) => {
      if (decision.removed) removed++
      else kept++
      if (decision.failed) log(`Sweep could not remove ${decision.folder}: ${decision.reason}`, 'failed')
    },
    { ...defaultTaskSweepAsyncDeps, runtimeDir: () => runtimeDir }
  )
  log(`Sweep finished: removed ${removed} finished folder${removed === 1 ? '' : 's'}, kept ${kept}.`, 'done')
  // Runs no runner ended: this task's earlier ones first, continued as this run, then every other the rules settle.
  try {
    await sweepAtTaskStart(task, taskRunId(runtimeDir, task), log)
  } catch (error) {
    log(`Log sweep failed: ${error instanceof Error ? error.message : String(error)}`, 'failed')
  }
}

/** The live end-of-run removal: `removeFinishedTaskWorktree`, over this run's runtime directory. */
export function liveRemoveWorktree(task: number, runtimeDir: string): Promise<TaskWorktreeRemoval> {
  return removeFinishedTaskWorktree(task, { ...defaultTaskSweepAsyncDeps, runtimeDir: () => runtimeDir })
}

/** How long the end of a run waits for its worktree's removal before it ends without it. */
const WORKTREE_REMOVAL_LIMIT_MS = 120_000

function startRemovalTimer(expire: () => void, ms: number): () => void {
  const timer = setTimeout(expire, ms)
  return () => clearTimeout(timer)
}

/** Runs the removal within its time limit and says in one line what became of the worktree. Never throws. */
async function removeWorktreeAtEnd(
  remove: () => Promise<TaskWorktreeRemoval>,
  say: (line: string, mark?: 'done' | 'failed') => void,
  startTimer: (expire: () => void, ms: number) => () => void
): Promise<void> {
  let stopTimer = (): void => {}
  const expired = new Promise<never>((_, reject) => {
    stopTimer = startTimer(() => reject(new Error('no answer within two minutes')), WORKTREE_REMOVAL_LIMIT_MS)
  })
  try {
    const { outcome, folder, reason } = await Promise.race([remove(), expired])
    const said = { removed: 'Removed', kept: 'Kept', failed: 'Could not remove' }[outcome]
    say(`${said} ${folder}: ${reason}`.replace(/\s+/g, ' '), outcome === 'failed' ? 'failed' : 'done')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    say(`Could not remove the worktree of this task: ${reason}`.replace(/\s+/g, ' '), 'failed')
  } finally {
    stopTimer()
  }
}

export interface EngineLifecycleOptions {
  pid?: number
  isPidAlive?: (pid: number) => boolean
  now?: () => Date
  /** The dispatch settings the role ceilings come from (`dispatch.timeoutMs`, `dispatch.reviewerTimeoutMs`). */
  dispatchConfig?: { timeoutMs?: number; reviewerTimeoutMs?: number }
  /** What a re-run reads before it dispatches; absent for a run that must not reach the forge. */
  recovery?: RecoveryDeps
  /** How long agent process groups are given to exit on the graceful signal before the forced one. */
  killGraceMs?: number
  /** Whether SIGINT and SIGTERM abort the run (default true). */
  handleSignals?: boolean
  /** After a halt that left a pause, waits for a newer ruling or a cancel and continues the run on a ruling; absent ends the runner at the halt. */
  watch?: RulingWatch
  /** Set on a run a supervisor started, with a source checkout or without: what its start told it. */
  supervised?: SupervisedChildStart
  /** Source and lock supplied by the self-hosted v2 supervisor. */
  source?: {
    token: string
    supervisor: number
    check: () => string
    resumeBy?: EngineContinuation['by']
  }
  /**
   * After a run that completed, watches its pull request until it is merged or closed, and starts a fresh run on a
   * conflict with the default branch; absent ends the runner at completion.
   */
  publishedWatch?: PublishedWatch
  /** Where a watched pull request's merge or close is recorded: the run's own Log record, linked to the run. */
  recordChangeEnded?: (ended: { state: 'merged' | 'closed'; task: number; pr: number; halted?: boolean }) => void
  /** The recorder and the forge read the default merge or close record uses; absent, the process's own. */
  changeRecorder?: Pick<RunRecorder, 'handle'>
  readChangeEnd?: (pr: number) => { when?: number; by?: string }
  /**
   * Where the execution round is mirrored and the effect records a resume checks it against; absent, a resume still
   * restores the round from its checkpoint but writes and checks no mirror.
   */
  executionRound?: { store: ControlStoreDeps; repository: string }
}

/** The HEAD of the checkout at `repoRoot`, or `unknown` when it is not a git checkout. */
function checkoutRevision(repoRoot: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' }).trim()
  } catch {
    return 'unknown'
  }
}

/** The file a run's checkpoints are kept in, under its run directory. */
export const checkpointPath = (runDir: string): string => join(runDir, 'checkpoints.sqlite')

/**
 * How a checkpoint resume on `agent` proceeds: the checkpoint was recorded on that agent (`same`), on the other one
 * (`switch`: its round, findings and effects carry over, and only the old vendor's Developer session is left
 * behind), or on none (`refused`: nothing else binds a vendor to a checkpoint generation, so it cannot be told which
 * vendor's session the checkpoint holds).
 */
export type CrossAgentResumePlan =
  | { kind: 'same' }
  | { kind: 'switch'; from: Agent }
  | { kind: 'refused'; message: string }

export function crossAgentResumePlan(
  provenance: AgentCheckpointProvenance | null,
  task: number,
  agent: Agent,
  checkpointFile: string
): CrossAgentResumePlan {
  const recorded = provenance?.agent ?? null
  if (recorded === null)
    return {
      kind: 'refused',
      message: `task ${task}'s checkpoint records no agent, so the Engine cannot tell which vendor's session it holds; start the task fresh: set ${checkpointFile} aside and run the task again.`
    }
  return recorded === agent ? { kind: 'same' } : { kind: 'switch', from: recorded }
}

export interface EngineRunResult {
  outcome: RunOutcome | null
  exitCode: number
  tracePath: string
}

const reentryReason = (reason: EngineReentry['reason']): string =>
  reason === 'conflicting'
    ? 'fell into conflict with the default branch'
    : reason === 'send-back'
      ? 'was sent back by a Principal ruling its approvals do not yet bind'
      : 'read red CI on its head once every run completed'

/** The bound's pause detail for the reason that spent it. */
export const reentryBoundDetail = (reason: EngineReentry['reason'], pr: number, bound: number): string =>
  (reason === 'conflicting'
    ? conflictReentryBoundDetail
    : reason === 'send-back'
      ? sendBackReentryBoundDetail
      : ciRedReentryBoundDetail)(pr, bound)

/**
 * Runs the task on the Engine, its Log events naming the task, the `loop`
 * host and, once found, the pull request, as the standalone driver's do; the
 * caller's own values are restored afterwards.
 */
/**
 * Whether the task still holds a pause: a readable pause record whose escalation has no resolution, or a cancel. The
 * record stays on disk after a ruling continues the run, so a consumed non-cancel resolution means the pause was
 * already continued and a replacement child runs the checkpoint instead. A resolution that cannot be read counts as
 * still held, the safe side: no turn starts.
 */
export function pauseStillHeld(
  runtimeDir: string,
  task: number,
  readResolution: (task: number, escalationId: string) => { decision: string } | null = readResolutionRecord
): boolean {
  const held = readPauseState(runtimeDir, task)
  if (held === null) return false
  try {
    const resolved = readResolution(task, held.escalationId ?? escalationIdFor(held.task, held.round, held.head))
    return resolved === null || resolved.decision === 'cancel'
  } catch {
    return true
  }
}

/**
 * Marks a held pause the run is about to go past with no answer of its own on record, so `task switch` reads its
 * driver as working a turn and not as waiting. An answer that cannot be read is left to the switch, which refuses on it.
 */
function markPauseContinued(
  runtimeDir: string,
  task: number,
  readResolution: (task: number, escalationId: string) => { consumedAt?: string } | null = readResolutionRecord
): void {
  const held = readPauseState(runtimeDir, task)
  if (held === null) return
  try {
    const answer = readResolution(task, held.escalationId ?? escalationIdFor(held.task, held.round, held.head))
    if (answer !== null && answersPause(held, answer)) return
  } catch {
    return
  }
  writePauseState(runtimeDir, { ...held, continuedAt: new Date().toISOString() })
}

/** The default branch's tip as the local `origin/main` ref names it: what a task branch is cut from; empty when git cannot say. */
function defaultBranchTip(repoRoot: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', 'origin/main'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return ''
  }
}

export async function runEngine(options: EngineRunOptions): Promise<EngineRunResult> {
  const saved = { task: process.env.VINAYA_TASK, host: process.env.VINAYA_HOST, pr: process.env.VINAYA_PR }
  process.env.VINAYA_TASK = String(options.args.task)
  if (saved.host === undefined) process.env.VINAYA_HOST = 'loop'
  delete process.env.VINAYA_PR
  const sweeping = startSweep(options)
  const readings = startLimitReadings(options)
  let stopped = false
  try {
    return await runEngineLegs(options, readings, () => {
      stopped = true
    })
  } finally {
    // Every agent has ended by now: a question still open is stopped, never waited for.
    readings?.close()
    // A stopped run ends now: the process's exit cuts the unfinished sweep, and a later run does what it left.
    if (!stopped) await sweeping
    for (const [key, value] of [
      ['VINAYA_TASK', saved.task],
      ['VINAYA_HOST', saved.host],
      ['VINAYA_PR', saved.pr]
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

/** The run's limit readings, saved under its runtime folder; none when the run was given no way to read them. */
function startLimitReadings(options: EngineRunOptions): LimitReadings | undefined {
  if (options.limitReadings === undefined) return undefined
  const logPath = loopLogPathFor(null, options.args.task, options.runtimeDir)
  return createLimitReadings({
    options: options.limitReadings,
    runtimeDir: options.runtimeDir,
    task: options.args.task,
    run: options.sink.runId ?? options.loopId,
    log: (line) => appendLoopLogLine(logPath, `${new Date().toISOString()}  ${line}`)
  })
}

/** Starts the run's sweep without waiting for it. The returned promise never rejects: a failure is a driver-log line. */
function startSweep(options: EngineRunOptions): Promise<void> {
  const sweep = options.sweepTasks
  if (sweep === undefined) return Promise.resolve()
  const logPath = loopLogPathFor(null, options.args.task, options.runtimeDir)
  const line = (words: string, mark: 'done' | 'failed'): void => {
    try {
      appendDriverLine(logPath, words, mark)
    } catch {
      // The sweep's narration is never a reason to fail the run.
    }
  }
  return Promise.resolve()
    .then(() => sweep(options.args.task, options.runtimeDir, line))
    .catch((error: unknown) =>
      line(`Sweep failed: ${error instanceof Error ? error.message : String(error)}`, 'failed')
    )
}

/**
 * Runs the task's legs. The host is closed and the sink drained on every way out. `onStopped` is told when the legs'
 * own signal handler stops the run.
 */
async function runEngineLegs(
  options: EngineRunOptions,
  readings: LimitReadings | undefined,
  onStopped: () => void
): Promise<EngineRunResult> {
  continuationFlow(options.runtimeDir, options.args.task, options.process.flowKey)
  if (options.process.flowKey === 'v2') await sweepReadyGateRuns()
  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`))
  const { args } = options
  // Every role's agent launches at this effort; a run that names none takes the default.
  const runEffort = args.effort ?? DEFAULT_DISPATCH_EFFORT
  // The repository the run's Log handle files its records under.
  const resolvedRepo = await resolveRepo().catch(() => null)
  const lifecycle = options.lifecycle ?? {}
  out(`loopId ${options.loopId}`)
  const runDir = runDirectory(options.runtimeDir, args.task)
  mkdirSync(runDir, { recursive: true })
  const tracePath = join(runDir, 'trace.json')
  const trace = createTraceRecorder({ task: args.task, agent: args.agent, loopId: options.loopId })
  // The driver started this work, so its records read parent-attributed; say so before the first record.
  runRecorder().launching()
  // The run's Log handle: the id every record of the run carries, the repository, and the driver log each agent
  // record is narrated into as it is written.
  runRecorder().bind({
    effort: runEffort,
    ...(options.sink.runId === undefined ? {} : { runId: options.sink.runId }),
    ...(resolvedRepo === null ? {} : { repository: `${resolvedRepo.owner}/${resolvedRepo.repo}` }),
    narrate: (record) =>
      (options.narration?.narrateAgentRecord ?? narrateAgentRecord)(
        loopLogPathFor(null, args.task, options.runtimeDir),
        record,
        registeredSeatNames()
      )
  })
  // The run starts on its Log handle as the first leg begins, so its liveness is written through the first Developer
  // turn too. A process that continues the run carries it on: the handle writes no second start.
  const recorder = options.turnRecorder ?? runRecorder()
  const runWhere =
    options.sink.runId === undefined
      ? null
      : {
          runId: options.sink.runId,
          ...(resolvedRepo === null ? {} : { repository: `${resolvedRepo.owner}/${resolvedRepo.repo}` })
        }
  try {
    const loopState = options.taskInput?.loopState
    if (loopState !== undefined && runWhere !== null)
      writeRunLifecycleEvent(loopStartedEvent(loopState), runWhere, { recorder })
  } catch {
    // A run that cannot be started on its handle still runs.
  }
  // A round is recorded as started when the Developer gets its turn in it. The start of a round already open does
  // nothing. The starting commit is the worktree's merge base, or the default branch's tip before there is a worktree.
  const startRound = (round: number): void => {
    try {
      if (runWhere === null) return
      const worktree = options.taskInput?.worktreePath
      let startingCommit = worktree ? worktreeCommit(worktree, 'baseHead') : 'unknown'
      if (startingCommit === 'unknown') startingCommit = defaultBranchTip(options.repoRoot)
      startRoundOnHandle(runWhere, round, { recorder, ...(startingCommit === '' ? {} : { startingCommit }) })
    } catch {
      // A start that cannot be written never stops the run.
    }
  }
  // Only the first leg of a run this process started can know its round before the Developer's turn.
  let firstLeg = true
  // The words of the run's stops and returns are kept under the id its Log records carry.
  const keepWords = (words: WordsToKeep): void =>
    keepRunWords(runWordsPath(options.runtimeDir, args.task), {
      ...words,
      runId: options.sink.runId ?? options.loopId
    })
  const producers = createVinayaLogProducers({
    keepWords,
    loopId: options.loopId,
    task: args.task,
    baseHead: () => (options.taskInput ? worktreeCommit(options.taskInput.worktreePath, 'baseHead') : null),
    flow: options.process.flowKey,
    reviewRound: options.taskInput?.reviewRound,
    head: () => (options.taskInput ? worktreeCommit(options.taskInput.worktreePath, 'head') : null),
    // A sink that names no run gives the runner nowhere to record a turn's start: a resumed leg's restatement is it.
    restatedStartsRecorded: runWhere === null
  })
  const logPath = loopLogPathFor(null, args.task, options.runtimeDir)
  // The translator's rows and the runner's own reach the sink through this one wrapper, each narrated once.
  const sinkLog = narratingLog(
    options.sink.log as unknown as (event: unknown, attribution?: LaunchLogAttribution) => void,
    logPath,
    args.task,
    options.narration?.narrateEvent
  )
  const translator = createLogTranslator(producers, sinkLog as unknown as EmitLogEvent)
  const narrate = (line: string): void => appendLoopLogLine(logPath, `${new Date().toISOString()}  ${line}`)
  // Version 2's stage-change lines, into the driver log only: a node's start, a pause, the focused checks at ready and
  // the published watch each move the run to its stage, and a repeat of the current stage writes nothing.
  const narrateStage =
    options.process.flowKey === 'v2'
      ? createStageNarrator(
          (line) => appendLoopLogLine(logPath, line),
          lifecycle.now,
          (change) => runRecorder().stageChanged({ stage: change.stage, round: change.round })
        )
      : () => {}
  const stageRound = (): number => options.taskInput?.reviewRound?.() ?? 1
  options.registerFocusedChecks?.(() => narrateStage({ round: stageRound(), stage: 'focused_checks' }))
  let pausedFor: string | undefined
  const writeTrace = (
    outcome: string,
    results: Record<string, StepNodeResult>,
    error?: string,
    path: string = tracePath
  ): void => {
    // The trace carries tool output verbatim, so only its owner reads it.
    writeFileSync(path, `${JSON.stringify(trace.finish(outcome, results, error, pausedFor), null, 2)}\n`, {
      mode: 0o600
    })
    chmodSync(path, 0o600)
    out(`trace ${path}`)
  }

  // The run's first driver-log line names the flow it runs, so a reader never has to infer it.
  narrate(`engine runner: task ${args.task}, flow ${options.process.flowKey}`)
  if (options.allowLocalPorts === true)
    narrate("agentLocalPorts is on: a role that runs commands may use this machine's local ports")
  // A trial adds no server, so it says nothing of them.
  if (options.trial === undefined && options.packageServers !== undefined && options.packageServers.length > 0)
    narrate(
      `agentPackageServers: a role that runs commands may also reach ${options.packageServers.join(', ')}` +
        // `mvn` splits `MAVEN_ARGS` and `MAVEN_OPTS`, which name folders under the run's, on spaces.
        (/\s/.test(runDir) ? `; Maven will not work, because the run's folder holds a space: ${runDir}` : '')
    )
  // One runner per task: a held lock ends this start before anything is dispatched.
  const lock = takeDriverLock(options.runtimeDir, args.task, {
    pid: lifecycle.pid ?? process.pid,
    now: lifecycle.now ?? (() => new Date()),
    isPidAlive: lifecycle.isPidAlive ?? isDriverPidAlive,
    token: lifecycle.source?.token ?? randomUUID(),
    ...(lifecycle.source ? { supervisor: lifecycle.source.supervisor } : {}),
    narrate
  })
  if (!lock.acquired) {
    narrate(`engine runner ${lock.message}`)
    out(`engine runner ${lock.message}`)
    await options.sink.drain()
    // The running driver owns `trace.json`; a refused start records itself beside it, never over it.
    const refusedPath = join(runDir, 'trace-refused.json')
    writeTrace('refused', {}, lock.message, refusedPath)
    return { outcome: null, exitCode: 1, tracePath: refusedPath }
  }
  // The task's run is this runner's from here: the Operator routes its controls by this record.
  recordTaskRunner(args.task, 'vinaya-engine', options.runtimeDir)

  // A runner that died left its agents' groups recorded: they are ended before anything is dispatched again.
  const groupFile = join(runDir, 'agent-groups.json')
  const abandoned = await reapAbandonedGroups(groupFile, lifecycle.killGraceMs)
  if (abandoned.length > 0)
    narrate(`ended ${abandoned.length} agent process group(s) a runner that died left running: ${abandoned.join(', ')}`)

  // Each leg of a run has a run control of its own: a halted one cannot be run again.
  let control = options.control ?? createRunControl()
  const reaper = createChildReaper(options.spawnFn, { groupFile })
  // A halt ends the agents' whole process groups at once: the executor signals only the agent it spawned.
  const reapOnHalt = (): void =>
    control.signal.addEventListener('abort', () => void reaper.reap(lifecycle.killGraceMs), { once: true })
  reapOnHalt()
  const stopWatching = new AbortController()
  const log = (event: DevReviewLoopEventInput): void => sinkLog(event)
  // Standalone's shared sink drains handoff records after the driver's own
  // terminal events. Preserve that observable ordering on the Engine path.
  const deferredHandoffEvents: DevReviewLoopEventInput[] = []
  const handoffLog = (event: DevReviewLoopEventInput): void => {
    deferredHandoffEvents.push(event)
  }
  let prNumber = 0
  let signalled: 'SIGINT' | 'SIGTERM' | null = null
  /** Set when the ruling watch found the pause resolved as a cancel: the run ends and leaves no lock. */
  let cancelledByWatch = false
  /** Set when the ruling watch found the pause's pull request merged or closed: the run ends and leaves no lock. */
  let endedByWatch = false
  let described = 'starting'
  const recordChangeEnded = (ended: { state: 'merged' | 'closed'; task: number; pr: number; halted?: boolean }): void =>
    (
      lifecycle.recordChangeEnded ??
      ((e) =>
        recordWatchedChangeEnded(e, {
          ...(options.sink.runId === undefined ? {} : { runId: options.sink.runId }),
          ...(resolvedRepo === null ? {} : { repository: `${resolvedRepo.owner}/${resolvedRepo.repo}` }),
          ...(lifecycle.changeRecorder === undefined ? {} : { recorder: lifecycle.changeRecorder }),
          ...(lifecycle.readChangeEnd === undefined ? {} : { readEnd: lifecycle.readChangeEnd })
        }))
    )(ended)
  const recordExit = createDriverExitRecorder({
    loopId: options.loopId,
    task: args.task,
    loopLogPath: logPath,
    describeDecision: () => described,
    log
  })
  const stopSignals =
    lifecycle.handleSignals === false
      ? () => {}
      : onShutdownSignals((signal) => {
          if (signalled !== null) {
            // A second signal means the first stop is taking too long: end the agents now and leave.
            narrate(`received ${signal} again; ending the agents now`)
            void reaper.reap(0).then(() => process.exit(SIGNAL_EXIT_CODE[signal]))
            return
          }
          signalled = signal
          onStopped()
          narrate(`received ${signal}; stopping the run and ending its agents`)
          control.halt(signal)
          stopWatching.abort()
        })

  // A pull request any step finds is the run's from then on: its later Log events name it.
  const notePullRequest = (pr: number): void => {
    prNumber = pr
    process.env.VINAYA_PR = String(pr)
  }
  const bound = options.taskInput?.bound
  const unwrappedFindPr = bound?.findOpenPrForBranch
  if (bound && unwrappedFindPr)
    bound.findOpenPrForBranch = (branch) => {
      const found = unwrappedFindPr(branch)
      if (found !== null) notePullRequest(found.number)
      return found
    }

  // Every pausing exit — a pause decision and an error alike — ends here: records, one comment, then the halt.
  const taskForHandoff = options.taskInput
  /** The open pull request on the run's branch, or null when none is or it cannot be read. */
  const openPullRequest = (): number | null => {
    const find = taskForHandoff?.bound?.findOpenPrForBranch
    try {
      return find && taskForHandoff?.branch ? (find(taskForHandoff.branch)?.number ?? null) : null
    } catch {
      return null
    }
  }
  // A pause the handoff made durable moves the run to the paused stage its recorded reason addresses.
  const makeHandoff = (): Handoff => {
    const handoff = createLegHandoff()
    return {
      ...handoff,
      pause: async (request) => {
        const result = await handoff.pause(request)
        if (!result.repeated) {
          narrateStage({
            round: stageRound(),
            stage: stageOfPause(request.reason, request.detail),
            reason: request.reason
          })
          // Each line is prefixed, so words that look like a driver record are never read back as one, and carries no
          // terminal sequence or control character, so a hook's output cannot drive the terminal that shows the log.
          for (const line of request.localWords?.split(/\r\n|[\r\n\u2028\u2029]/) ?? [])
            narrate(`${REFUSAL_WORDS_PREFIX}${plainText(stripVTControlCharacters(line))}`)
        }
        return result
      }
    }
  }
  /** The generation the leg's checkpoint is on, once the leg has read it; a pause before then names none. */
  let legGeneration: () => number | null = () => null
  const createLegHandoff = (): Handoff =>
    createHandoff(
      {
        task: args.task,
        branch: taskForHandoff?.branch ?? '',
        runtimeDir: options.runtimeDir,
        runId: options.loopId,
        agent: args.agent,
        ...(args.model ? { model: args.model } : {}),
        effort: runEffort,
        round: () => taskForHandoff?.reviewRound?.() ?? 1,
        head: () => {
          try {
            return (taskForHandoff?.worktreePath ? readWorktreeHead(taskForHandoff.worktreePath) : null) ?? 'unknown'
          } catch {
            return 'unknown'
          }
        },
        generation: () => legGeneration(),
        // A cached PR has not passed the default-base check. Bind rate-limit escalation to the task Issue.
        prNumber: (detail) => (isSelfResumingPauseDetail(detail) ? null : prNumber > 0 ? prNumber : openPullRequest()),
        versions: () => {
          if (!taskForHandoff?.inputVersions) throw new Error('no input versions are wired for this run')
          return taskForHandoff.inputVersions()
        },
        halt: (reason) => {
          pausedFor = reason
          control.halt(handoffHaltReason(reason))
        },
        keepWords,
        // Version 2 continues a moved review input by itself, and each such pause spends one automatic recovery.
        ...(options.process.flowKey === 'v2' ? { inputRecovery: true } : {})
      },
      options.loopId,
      options.handoffDeps
        ? { ...options.handoffDeps, log: handoffLog }
        : { ...liveHandoffDeps(handoffLog), readRestarts: readEngineRestarts }
    )
  // A resumed leg hands its own pauses off afresh: one handoff answers for one leg.
  let handoff = makeHandoff()
  if (taskForHandoff) taskForHandoff.handoff = handoff
  // The time the run sat halted for a pause, on the clock a round is measured on: a pause handoff opens a halt and the
  // next leg, in this process or a new one, closes it. A halt that is no pause (a control halt, a signal) opens none.
  const halts = haltRecordStore(runDir)
  const haltClock = (): number => (taskForHandoff?.v2?.now ?? Date.now)()
  if (taskForHandoff)
    taskForHandoff.haltedIntervals = () =>
      halts
        .read()
        .flatMap((halt) => (halt.endedAt === undefined ? [] : [{ startedAt: halt.startedAt, endedAt: halt.endedAt }]))
  /** Set when a broken settings file stopped the run: it ends at this pause, and an ordinary start continues it. */
  let settingsRefused = false
  /**
   * The host-repair pause for a broken settings file: never retried or watched, and continued from the checkpoint by
   * the ordinary start once the file is repaired. Only while the pause is written may the file be read as absent, so
   * that the comment reaches the task.
   */
  const settingsPause = async (broken: BrokenSettings): Promise<LegOutcome> => {
    settingsRefused = true
    const next = 'Repair it, then run the task again: it continues where it stopped.'
    // The whole reason stays on this machine; the pause, which is posted to the task, carries the public form.
    narrate(`${brokenSettingsMessage(broken)} ${next}`)
    const detail = `${publicBrokenSettingsMessage(broken)} ${next}`
    allowBrokenSettings()
    try {
      await handoff.pause({ reason: 'sandbox_refused', detail })
    } finally {
      allowBrokenSettings(false)
    }
    return { reason: 'paused', haltReason: handoffHaltReason('sandbox_refused') }
  }
  /** An error the run could not absorb is a pause for the infrastructure, never a failed run. */
  const handOffError = async (
    thrown: unknown,
    facts: { error?: unknown; agentCrashed?: boolean; notRetried?: boolean } = {}
  ): Promise<LegOutcome> => {
    // Whatever failed, a settings file that is broken now is what has to be repaired first.
    const broken = findBrokenSettings(options.repoRoot)[0]
    if (broken !== undefined) return settingsPause(broken)
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    // The cause is read from the error's own type, which the plain error below no longer has.
    const cause = pauseCauseOf({
      error: facts.error ?? thrown,
      ...(facts.agentCrashed ? { siteCause: 'agent-launch-failed' as const } : {})
    })
    const round = taskForHandoff?.reviewRound?.() ?? 1
    const error = new Error(message)
    const errorClass = classifyDriverError(error)
    let narration: string | undefined
    if (errorClass === 'rate_limit') {
      // The retry wrapper and GitHub CLI command errors can put their own context before the forge's text.
      const graphql = /(?:^|\n|: )\s*(GraphQL:.*)/.exec(message)?.[1]
      const budget = rateLimitBudget(graphql ?? message)
      const reset = /secondary rate limit/i.test(message) ? null : readRateLimitReset(budget, options.rateLimitReader)
      narration = engineRateLimitPauseDetail(budget, reset)
    }
    // The decision function names the pause. A forge connection failure was already retried where the forge was
    // read (`retryingForge`), so its bound is spent by the time an error reaches here.
    const stop = decideStop({
      kind: 'driver_error',
      runner: 'engine',
      errorClass,
      narration,
      message,
      round,
      attempts: ENGINE_FORGE_RETRY_MAX_ATTEMPTS
    })
    await handoff.pause({
      reason: stop.type === 'pause' ? stop.reason : 'infrastructure',
      detail: stop.type === 'pause' ? stop.detail : uncaughtErrorDetail(round, message),
      error,
      cause,
      ...(facts.notRetried ? { notRetried: true } : {})
    })
    return { reason: 'paused', haltReason: handoffHaltReason('infrastructure') }
  }

  // What the leg's steps reported behind a failure, for that leg only: the first value a step threw, the first step
  // that failed, and the agent steps whose newest process ended with a failing exit code.
  let stepThrew: unknown
  let failedStep: string | null = null
  const crashedSteps = new Set<string>()

  const hosts: Array<Pick<DevToolsHost, 'close'>> = []
  let checkpointer: SqliteCheckpointer | undefined
  let outcome: RunOutcome | null = null
  let legOutcome: LegOutcome | null = null
  let error: string | undefined
  let sourceExit: number | undefined
  try {
    const storeDir = developerSourceStoreDir(options.runtimeDir, args.task)
    const requiredSourceTexts = (): string[] =>
      readRequiredSourceManifest(storeDir)?.sources.map((source) => source.requirementText) ?? []
    const reviewerContext = reviewerDevToolContext(async (readInput) => {
      const manifest = readRequiredSourceManifest(storeDir)
      if (manifest === null) return refusal('read_source', 'the required-source manifest is unavailable')
      return createReadSourceTool({
        storeDir,
        manifestDigest: manifest.digest,
        readObject: realSourceProviderDeps(options.taskInput.worktreePath).readObject
      })(readInput)
    })
    // A trial reaches no web page, so the driver tool that fetches one refuses whoever asks.
    const developerContext: DevToolContext = options.trial
      ? {
          ...options.devToolsContext,
          fetchDocumentation: async () => refusal('fetch_documentation', 'an evaluation trial reaches no web page')
        }
      : options.devToolsContext
    const contexts = { developer: developerContext, 'code-reviewer': reviewerContext, security: reviewerContext }
    const roleHosts = ROLE_HOST_BRIDGES.map((bridge) => ({ ...bridge, context: contexts[bridge.role] }))
    // Each agent step's role host, replaced at that step's dispatch boundary when its socket file is gone.
    const roleHostsByStep: Record<string, { role: string; host: ReplaceableDevToolsHost }> = {}
    const hostParts: Partial<
      Record<(typeof roleHosts)[number]['role'], Pick<RoleDispatches, 'capabilities' | 'writeShim' | 'onEnded'>>
    > = {}
    for (const roleHost of roleHosts) {
      const socketPath = devToolsSocketPath(`${options.hostKey ?? `engine-${args.task}`}-${roleHost.role}`)
      const capabilities = createDispatchCapabilityTable()
      const host = await startReplaceableDevToolsHost(
        {
          socketPath,
          serverVersion: 'engine-run-1',
          context: roleHost.context,
          role: roleHost.role,
          toolGrants: vinayaToolGrantPolicy(),
          capabilities,
          // The Developer's authenticated outcomes are stored once each, in order, for the task's refusal bound.
          ...(roleHost.role === 'developer' && options.taskInput
            ? {
                observe: (observation) => {
                  const taskInput = options.taskInput
                  recordDeveloperOutcome(observation, {
                    ledgerPath: refusalLedgerPath(taskInput.runtimeDir, taskInput.issueNumber),
                    round: taskInput.reviewRound(),
                    loopId: options.loopId,
                    ...(options.sink.runId === undefined ? {} : { runId: options.sink.runId }),
                    log: (event) => sinkLog(event),
                    narrate
                  })
                }
              }
            : {}),
          // Every refused call is recorded in the task's driver log, which outlives the run.
          audit: (event) =>
            narrate(
              `refused a ${event.tool} call on the ${event.role} tool host: the per-dispatch capability was ${event.reason} (${event.detail})`
            )
        },
        { start: options.startHost }
      )
      hosts.push(host)
      roleHostsByStep[roleHost.step] = { role: roleHost.role, host }
      const shimPath = join(runDir, roleHost.file)
      const writeShim = (capability?: string): void => {
        writeFileSync(
          shimPath,
          shimContent(
            socketPath,
            options.execPath ?? process.execPath,
            options.bridgeProgram ?? devBridgeProgramOf(options.cliRoot ?? options.repoRoot),
            capability
          ),
          { mode: 0o700 }
        )
        chmodSync(shimPath, 0o700)
      }
      writeShim()
      const onEnded = (capability: string): void => {
        if (host.noteDispatchEnded(capability))
          narrate(
            `the ${roleHost.role} tool host's socket disappeared during its dispatch; a successful turn is kept, and a failed turn pauses without automatic replay`
          )
      }
      hostParts[roleHost.role] = { capabilities, writeShim, onEnded }
    }
    const mcpCommands = roleBridgeCommands(runDir, roleHosts)
    // Every role's dev-tools calls may run as long as the ready push; the generators keep the shared default as the
    // floor, and an unreadable policy passes nothing, so the prepare-run step still pauses on it as before.
    let devToolsTimeoutSec: number | undefined
    try {
      const minutes = options.taskInput?.reviewPolicy?.()?.readyPushTimeoutMinutes
      devToolsTimeoutSec = minutes === undefined ? undefined : minutes * 60
    } catch {
      devToolsTimeoutSec = undefined
    }
    const trial = options.trial && prepareTrialLaunch(options.trial, options.runtimeDir, args.task)
    const generateRoleLaunchers = async () =>
      createRoleLaunchers({
        ...(trial === undefined ? {} : { trial }),
        vendor: vendorOf(args.agent),
        generatedRoot: join(runDir, 'generated'),
        variables: options.taskInput?.worktreePath
          ? grantVariables(options.taskInput.worktreePath, runDir, options.repoRoot)
          : undefined,
        mcpCommands,
        model: args.model,
        effort: runEffort,
        allowUnixSockets: options.allowUnixSockets === true,
        allowLocalPorts: options.allowLocalPorts === true,
        ...(options.packageServers === undefined ? {} : { packageServers: options.packageServers }),
        ...(devToolsTimeoutSec === undefined ? {} : { devToolsTimeoutSec }),
        stageCodexLogin: true,
        timeouts: roleTimeouts(lifecycle.dispatchConfig),
        // Read at each generation: a continued run may dispatch from the first one.
        surfaceIn: options.taskInput ? await surfaceInOf(options.taskInput) : []
      })
    const roles: Record<string, RoleLauncher[string]> = { ...(await generateRoleLaunchers()) }
    // Each Developer launch carries the turn schema the standalone loop builds per turn: the task's current
    // required sources and known finding ids, never the static role schema (which allows no source use).
    if (options.taskInput?.developerContext && roles.developer) {
      roles.developer = withTurnSchema(roles.developer, join(runDir, 'generated', 'developer'), () =>
        developerTurnResultJsonSchema(options.taskInput.developerContext)
      )
    }
    // A dispatch's capability lasts as long as its launch may run, plus the grace a killed process is given to exit.
    const dispatchTtl = (launcher: RoleLauncher[string] | undefined): number =>
      (launcher?.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS) + DISPATCH_CAPABILITY_GRACE_MS
    const dispatchOf = (
      role: (typeof roleHosts)[number]['role'],
      launcher: RoleLauncher[string] | undefined
    ): RoleDispatches | undefined => {
      const parts = hostParts[role]
      return parts && { ...parts, ttlMs: dispatchTtl(launcher) }
    }
    const roleDispatches = {
      developer: dispatchOf('developer', roles.developer),
      reviewer: dispatchOf('code-reviewer', roles['code-reviewer']),
      security: dispatchOf('security', roles['security-reviewer'])
    }
    // The Developer's sandbox is probed from the launch shape just generated, before the first agent step.
    if (options.taskInput && roles.developer) {
      const vendor = vendorOf(args.agent)
      const developer = roles.developer
      const { taskInput } = options
      taskInput.sandboxPlan = async () => {
        // prepare-run has now created the worktree: refresh exact git-dir grants for both agents.
        await generateRoleLaunchers()
        return sandboxProbePlanFor(vendor, developer, join(runDir, 'generated', 'developer'), taskInput.worktreePath)
      }
    }
    // Each round's review inputs, kept as its reviewers were dispatched against them: read from what the round's
    // dispatch step recorded (a fresh snapshot, or on a retry the round's earlier one), and on a resumed run from the
    // checkpoint's recorded dispatch. The launch turns of the round record their versions from this manifest, never
    // from a second forge read.
    const roundReviewInputs = new Map<number, ReviewRoundInputs>()
    const keepDispatchedInputs = (results: Readonly<Record<string, StepNodeResult>>): void => {
      const dispatched = recordedDispatch(results)
      if (dispatched?.inputs) roundReviewInputs.set(dispatched.round, dispatched.inputs)
    }
    // Every flow's shared actions, and version 2's own beside them; a flow binds only the ones it names.
    const protectedChangeRefusal = options.devToolsContext.protectedChangeRefusal
    if (options.taskInput && protectedChangeRefusal)
      options.taskInput.bound = { ...options.taskInput.bound, protectedChangeRefusal }
    const base = options.actions ?? { ...createActions(options.taskInput), ...createV2Actions(options.taskInput) }
    // The pull request found by the reconcile step is the one the heartbeat reports.
    const noting: ActionRegistry = Object.fromEntries(
      Object.entries(base).map(([name, action]) => [
        name,
        async (context: Parameters<typeof action>[0]) => {
          // The step after the Developer's agent: its turn is over, so its launch record is closed with the session.
          if (context.nodeId === 'validate-developer-output') {
            const develop = context.results.develop as { sessionId?: string; events?: unknown[] } | undefined
            options.completeDeveloperTurn?.(develop?.sessionId ?? sessionIdOf(develop?.events ?? []) ?? null)
            // The agent's step ended with a result, in this process or an earlier one.
            giveHeldDeveloperRulings(options.runtimeDir, args.task)
          }
          if (context.nodeId === 'validate-reviewer-outputs' || context.nodeId === 'validate-developer-output')
            restoreCheckpointUsage(options.taskInput, args.agent, context.results)
          const result = await action(context)
          if (context.nodeId === 'dispatch-reviewers')
            keepDispatchedInputs({ 'dispatch-reviewers': result as StepNodeResult })
          if (context.nodeId === 'reconcile-external-state') {
            try {
              const found = (JSON.parse(result.stdout ?? 'null') as { number?: unknown } | null)?.number
              if (typeof found === 'number') {
                notePullRequest(found)
                // A pause raised before this pull request existed now belongs to it.
                handoff.bindToPullRequest(found)
              }
            } catch {}
          }
          return result
        }
      ])
    )
    // Outermost, so the Log lines a step's record writes read through the same memo as the step itself.
    const actions = withRoundGitReadMemo(recordingActions(tracedActions(noting, trace), translator), options.taskInput)
    const revision = options.revision ?? checkoutRevision(options.repoRoot)
    // A checkpoint file the saver cannot open is refused like an unreadable checkpoint: no step runs.
    let refusedFile: CheckpointRefusal | null = null
    let opened: SqliteCheckpointer | undefined
    try {
      const mirror = lifecycle.executionRound
      opened = new SqliteCheckpointer({
        path: checkpointPath(runDir),
        revision,
        model: args.model,
        agent: args.agent,
        effort: runEffort,
        flow: options.process.flowKey,
        // The round is mirrored once the saver's own write has committed; a failed mirror stops the next step.
        ...(mirror
          ? {
              onCommit: mirrorExecutionRoundOnCommit(
                { repository: mirror.repository, task: args.task },
                ({ task, ...record }) =>
                  writeExecutionRoundMirror(mirror.store, task, {
                    ...record,
                    recordedAt: mirror.store.now().toISOString()
                  })
              )
            }
          : {})
      })
    } catch (thrown) {
      if (!(thrown instanceof CheckpointCorruptError)) throw thrown
      refusedFile = { code: thrown.code, detail: thrown.message }
    }
    checkpointer = opened
    const saver = opened as SqliteCheckpointer
    // The task's newest run: a completed one is watched, and a conflict on its pull request starts the next.
    let generation = 1
    legGeneration = () => generation
    if (refusedFile === null) {
      try {
        generation = currentRunGeneration(saver, args.task)
      } catch (thrown) {
        if (!(thrown instanceof CheckpointCorruptError)) throw thrown
        refusedFile = { code: thrown.code, detail: thrown.message }
      }
    }
    let identity = runIdentityOfTask(args.task, generation)
    /** Set when the leg's checkpoint was refused: the run stops at its pause, which no ruling or retry repairs. */
    let checkpointRefused = false
    const refuseCheckpoint = async (refusal: CheckpointRefusal): Promise<void> => {
      checkpointRefused = true
      narrate(`not resuming: the checkpoint is refused (${refusal.code}): ${refusal.detail}`)
      // The host-repair pause: addressed to the Operator, never retried or watched, continued by the ordinary start
      // once the checkpoint is repaired or set aside. Its detail leads with the typed code that names the cause.
      await handoff.pause({ reason: 'sandbox_refused', detail: checkpointRefusalDetail(refusal) })
      legOutcome = { reason: 'paused', haltReason: handoffHaltReason('sandbox_refused') }
    }
    // The vendor's usage limit, read from the agent's own output when a launch ends on it: the leg pauses for the
    // reset rather than failing, and the run control stops the Flow at the next boundary.
    let usageLimit: UsageLimit | null = null
    const onUsageLimit = (limit: UsageLimit): void => {
      usageLimit = limit
      control.halt('usage_limit')
    }
    const usageLimitPause = async (limit: UsageLimit): Promise<LegOutcome> => {
      const now = (lifecycle.now ?? (() => new Date()))().getTime()
      narrate(`${limit.agent}'s usage limit was reached; pausing for the reset`)
      await handoff.pause({
        reason: 'infrastructure',
        detail: usageLimitPauseDetail(limit, now, { engine: true }),
        error: new DispatchUsageLimit(limit, 'an agent step')
      })
      return { reason: 'paused', haltReason: handoffHaltReason('infrastructure') }
    }
    // A refused sign-in, read the same way: the leg pauses for it, spending no retry, and the watch waits for the
    // sign-in.
    let signInRefused = false
    const onSignInRefused = (): void => {
      signInRefused = true
      control.halt('sign_in_refused')
    }
    const signInPause = async (): Promise<LegOutcome> => {
      const detail = signInPauseDetail(args.agent)
      narrate(detail)
      await handoff.pause({
        reason: 'infrastructure',
        detail,
        error: new DispatchSignInRefused(args.agent, 'an agent step')
      })
      return { reason: 'paused', haltReason: handoffHaltReason('infrastructure') }
    }
    // A conflict the Developer's sandbox may not write, found as the Developer step starts: that step starts no agent,
    // and the leg pauses for a ruling rather than failing into a pause that retries by itself.
    let unwritableFiles: string[] | null = null
    // A settings file found broken as a launch started: that launch starts no agent.
    let brokenAtLaunch: BrokenSettings | null = null
    const onBrokenSettings = (broken: BrokenSettings): void => {
      brokenAtLaunch = broken
      control.halt(handoffHaltReason('sandbox_refused'))
    }
    const unwritableConflictPause = async (files: readonly string[]): Promise<LegOutcome> => {
      const detail = unwritableConflictDetail(files, options.taskInput?.branch ?? '', args.agent)
      narrate(detail)
      await handoff.pause({ reason: 'escalation', detail })
      return { reason: 'paused', haltReason: handoffHaltReason('escalation') }
    }
    // Each role launch's tokens: recorded for the verdict's Tokens line, and written to the Log as the standalone does.
    const onLaunchUsage = (launch: LaunchUsage): void => {
      options.taskInput?.recordUsage?.(launch.role, launch.reading.usage)
      endLaunchTurn(launch, usageLimit)
      const step = AGENT_STEP_OF_LAUNCH_ROLE[launch.role]
      if (launch.exitCode !== null && launch.exitCode !== 0) crashedSteps.add(step)
      else crashedSteps.delete(step)
    }
    // Each launch's agent turn opens where its process is spawned, on the run's Log handle.
    // A reviewer launch's turn records the versions of the manifest its round was dispatched against.
    const turnStarter: StartLaunchTurn = (role, attribution, startedAt) => {
      const reviewRound = attribution?.round ?? options.taskInput?.reviewRound?.() ?? 1
      const inputs =
        role === 'developer' ? undefined : reviewInputVersions(roundReviewInputs.get(reviewRound)?.manifest)
      return startLaunchTurn(
        {
          agent: args.agent,
          model: args.model ?? null,
          loopId: options.loopId,
          generation,
          ...(options.turnRecorder === undefined ? {} : { recorder: options.turnRecorder }),
          ...(inputs === undefined ? {} : { inputs })
        },
        role,
        attribution,
        startedAt
      )
    }
    // This runner's automatic conflict re-entries of the published pull request.
    let conflictReentries = 0
    // Set when a re-entry found its pull request merged or closed at its start: no run is started and no leg runs.
    let endedAtReentry = false
    // Returns false when the pull request merged or closed since the watch read it: the run then ends instead of
    // starting a fresh run, which would take a merged pull request for no pull request and send the Developer to it.
    // A pull request that reads open, a failed read and a runner with no published watch re-enter as usual.
    const reenterPublished = (reentry: Omit<EngineReentry, 'checkpointId'>): boolean => {
      let now: 'MERGED' | 'CLOSED' | 'OPEN' | null = null
      if (lifecycle.publishedWatch) {
        try {
          now = lifecycle.publishedWatch.fetchPrState(reentry.pr)
        } catch (thrown) {
          narrate(
            `a forge read failed: ${thrown instanceof Error ? thrown.message : String(thrown)}; starting the re-entry`
          )
        }
      }
      if (now === 'MERGED' || now === 'CLOSED') {
        const state = now === 'MERGED' ? 'merged' : 'closed'
        recordChangeEnded({ state, task: args.task, pr: reentry.pr })
        resetEngineReentries(options.runtimeDir, args.task)
        narrate(`PR #${reentry.pr} was ${state} before its re-entry started; ending`)
        legOutcome = { reason: 'completed' } as unknown as LegOutcome
        endedAtReentry = true
        return false
      }
      if (reentry.reason === 'conflicting')
        log(
          conflictReentryEvent({
            loopId: options.loopId,
            task: args.task,
            prNumber: reentry.pr,
            attempt: reentry.attempt,
            bound: MAX_AUTOMATIC_CONFLICT_REENTRIES
          })
        )
      identity = runIdentityOfTask(args.task, ++generation)
      narrate(
        `PR #${reentry.pr} ${reentryReason(reentry.reason)} after it was published: starting a fresh run (${identity.runId}) to send it back to the Developer (re-entry ${reentry.attempt} of ${MAX_AUTOMATIC_CONFLICT_REENTRIES})`
      )
      return true
    }
    // The run compiles its own Flow, ceilings from the review policy; an unreadable policy leaves the checked-in one,
    // and the prepare-run step pauses on that policy before any decision is reached.
    const runProcess = (): LoadedProcess => {
      let maxRounds: number | undefined
      try {
        maxRounds = options.taskInput?.reviewPolicy?.()?.maxRounds
      } catch {
        maxRounds = undefined
      }
      return maxRounds === undefined ? options.process : withPolicyCeilings(options.process, runDir, maxRounds)
    }
    // The round a resumed thread is in, from its effective resumed state; mirrored and checked when a store is wired.
    const restoreRoundOf = async (opened: SqliteCheckpointer, threadId: string): Promise<ExecutionRoundRestore> => {
      const resumed = await readEffectiveResumedStateFrom(opened, threadId)
      // A later generation restarts its round at 1, so only the effects it recorded itself are judged against it.
      let generationStartedAt: string | undefined
      if (generation > 1) {
        for await (const tuple of opened.list({ configurable: { thread_id: threadId } }))
          generationStartedAt = tuple.checkpoint.ts
      }
      const mirror = lifecycle.executionRound
      return mirror
        ? restoreExecutionRoundBeforeDispatch({
            store: mirror.store,
            repository: mirror.repository,
            task: args.task,
            threadId,
            resumed,
            generationStartedAt
          })
        : restoreExecutionRound({ threadId, resumed, mirror: { status: 'absent' }, effects: [], generationStartedAt })
    }
    // Set when a ruling or a usage-limit reset moved the run from the watch to its next leg: who resumed it, and the
    // round its pause was raised in, read before the leg seeds its round counter.
    let legResume: { by: 'principal' | 'driver'; round: number | undefined } | null = null
    // Set when the driver continued a pause raised by a moved review input: the leg takes the inputs as they read now.
    let inputRecovered = false
    const needsSourceHandoff = async (decision: (checkpointId: string) => void): Promise<boolean> => {
      if (!lifecycle.source) return false
      try {
        const resumed = await readEffectiveResumedStateFrom(saver, identity.threadId)
        if (!resumed) throw new Error('the leg has no readable checkpoint for its continuation')
        decision(resumed.checkpointId)
        let current: string
        try {
          current = lifecycle.source.check()
        } catch (unreached) {
          // The continuation is recorded, so a remote that cannot be reached is the supervisor's to wait out: it
          // reads the tip again with its bounded wait and starts the next child from this checkpoint.
          if (!isRemoteUnreachable(unreached)) throw unreached
          narrate('driver-self: the remote cannot be reached; handing the checkpoint to the supervisor')
          sourceExit = ENGINE_REPLACE_EXIT
          return true
        }
        if (current === revision) return false
        narrate(
          `driver-self: loop source changed from ${revision} to ${current}; handing the checkpoint to the supervisor`
        )
        sourceExit = ENGINE_REPLACE_EXIT
      } catch (thrown) {
        error = `Engine source refresh failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`
        narrate(error)
        out(error)
        sourceExit = 2
      }
      return true
    }
    if (lifecycle.source && refusedFile === null) {
      if (
        lifecycle.source.resumeBy === 'principal' &&
        readPauseState(options.runtimeDir, args.task)?.reason === 'repeat_failure'
      )
        resetEngineReentries(options.runtimeDir, args.task)
      const pending = readEngineContinuation(options.runtimeDir, args.task)
      const reentry = readEngineReentry(options.runtimeDir, args.task)
      const resumed =
        pending === null && reentry === null ? null : await readEffectiveResumedStateFrom(saver, identity.threadId)
      // A later checkpoint proves an accepted re-entry already started, but the
      // attempt still counts until a Principal authorizes a new run at the cap.
      conflictReentries = reentry?.attempt ?? 0
      if (reentry && resumed?.checkpointId === reentry.checkpointId) {
        reenterPublished(reentry)
        // An ended re-entry is already settled: the loop below runs no leg.
      } else if (pending !== null && resumed?.checkpointId === pending.checkpointId) {
        legResume = { by: pending.by, round: pending.round }
        inputRecovered = pending.refreshInputs
        if (pending.by === 'principal') options.onRulingResume?.()
        else if (inputRecovered) options.onInputRecovery?.()
        if (pending.exhausted) identity = runIdentityOfTask(args.task, ++generation)
      } else if (lifecycle.source.resumeBy) {
        legResume = { by: lifecycle.source.resumeBy, round: readPauseState(options.runtimeDir, args.task)?.round }
      }
      narrate(`Engine child ${process.pid} loaded source revision ${revision}`)
    }
    // A supervised child that no ruling, reset or explicit resume continues answers, once, to a pause its
    // predecessor held: it returns to that pause before any checkpoint step runs.
    let heldPauseChecked = false
    const supervised: SupervisedChildStart | undefined =
      lifecycle.supervised ??
      (lifecycle.source
        ? { ...(lifecycle.source.resumeBy === undefined ? {} : { resumeBy: lifecycle.source.resumeBy }) }
        : undefined)
    /** The newest run's completed checkpoint, or null when the run has not completed or cannot be read. */
    const completedCheckpoint = async (): Promise<string | null> => {
      try {
        return await completedCheckpointOf(saver, identity)
      } catch {
        return null
      }
    }
    // A record no run waits in: a host repair is continued by the ordinary start and never waited out, and a pause
    // the run already went past before it completed leaves only the watch of its pull request.
    const pauseLeftBehind = async (held: PauseState, start: SupervisedChildStart): Promise<boolean> => {
      const wentPast = held.continuedAt !== undefined
      if (isHostRepairPause(held.reason) && (start.replacement === false || wentPast)) return true
      return wentPast && (await completedCheckpoint()) !== null
    }
    const runLeg = async (): Promise<void> => {
      outcome = null
      error = undefined
      halts.close(haltClock())
      pausedFor = undefined
      usageLimit = null
      signInRefused = false
      unwritableFiles = null
      brokenAtLaunch = null
      stepThrew = undefined
      failedStep = null
      crashedSteps.clear()
      if (refusedFile !== null) {
        await refuseCheckpoint(refusedFile)
        translator.endLeg(legOutcome as LegOutcome)
        return
      }
      if (!heldPauseChecked) {
        heldPauseChecked = true
        if (supervised && supervised.resumeBy === undefined && legResume === null) {
          const raw = readPauseState(options.runtimeDir, args.task)
          const held =
            raw !== null && !pauseStillHeld(options.runtimeDir, args.task, lifecycle.watch?.deps.readResolution)
              ? null
              : raw
          const unreadable = raw === null && existsSync(pauseStatePath(options.runtimeDir, args.task))
          const mismatch =
            held === null
              ? null
              : held.task !== args.task
                ? `it records task ${held.task}`
                : held.agent !== undefined && held.agent !== args.agent
                  ? `it records agent ${held.agent}, not ${args.agent}`
                  : null
          if (unreadable || mismatch !== null) {
            const refusal = `not resuming: the task's held pause record ${
              unreadable ? 'cannot be read' : `does not match this run (${mismatch})`
            }; no turn is started and the record is left as it is`
            narrate(refusal)
            error = refusal
            legOutcome = { reason: 'failed' }
            translator.endLeg(legOutcome)
            return
          }
          if (held !== null && !(await pauseLeftBehind(held, supervised))) {
            // A predecessor may have gone past this pause and crashed: this child waits in it again.
            if (held.continuedAt !== undefined) writePauseState(options.runtimeDir, { ...held, continuedAt: undefined })
            narrate(
              `the task holds its ${held.reason} pause (escalation ${held.escalationId ?? escalationIdFor(held.task, held.round, held.head)}); the run returns to it before any step runs`
            )
            pausedFor = held.reason
            narrateStage({ round: held.round, stage: stageOfPause(held.reason, held.detail), reason: held.reason })
            legOutcome = { reason: 'paused', haltReason: handoffHaltReason(held.reason) }
            translator.endLeg(legOutcome)
            return
          }
        }
      }
      markPauseContinued(options.runtimeDir, args.task, lifecycle.watch?.deps.readResolution)
      let choice = await chooseStart(saver, identity)
      if (choice.kind === 'refused') {
        await refuseCheckpoint(choice.refusal)
        translator.endLeg(legOutcome as LegOutcome)
        return
      }
      // A checkpoint recorded on the other agent continues on this one: its round, findings and effects are the run's
      // own, and only the old vendor's Developer session is left behind. A checkpoint that never recorded its agent
      // cannot prove which vendor's session it holds, so it is refused.
      const inheritedSessions = new Set<string>()
      /** The other agent the newest checkpoint was recorded on, when it was. */
      let movedFrom: Agent | null = null
      if (choice.kind === 'resume') {
        const plan = crossAgentResumePlan(
          (options.readAgentProvenance ?? readAgentProvenance)(checkpointPath(runDir), identity.threadId),
          args.task,
          args.agent,
          checkpointPath(runDir)
        )
        if (plan.kind === 'refused') {
          narrate(`not resuming: ${plan.message}`)
          error = plan.message
          legOutcome = { reason: 'failed' }
          translator.endLeg(legOutcome)
          return
        }
        if (plan.kind === 'switch') movedFrom = plan.from
      }
      // A checkpoint resume continues past steps it already ran, the mergeability check among them: when the pull
      // request is in conflict now, the run starts the next generation instead, as the conflict re-entry does, so the
      // Flow's mergeability step sends the conflict back to the Developer before any publication.
      if (
        choice.kind === 'resume' &&
        (await (options.heldPullRequestConflicts ?? heldPullRequestConflictsLive(options.taskInput))())
      ) {
        generation += 1
        identity = runIdentityOfTask(args.task, generation)
        narrate(
          `the pull request is in conflict with the default branch: starting a fresh run (${identity.runId}) instead of resuming the checkpoint`
        )
        choice = await chooseStart(saver, identity)
      }
      // Whose the stored Developer session is, decided on every resume and before the run writes a checkpoint row: the
      // newest row's agent says only who ran last, and a leg with no Developer turn records this agent over another's
      // session.
      if (choice.kind === 'resume') {
        const stored = settleStoredSession(checkpointPath(runDir), identity.threadId, 'develop')
        const owner = stored === null ? null : (stored.agent ?? movedFrom)
        if (owner !== null && owner !== args.agent) {
          inheritedSessions.add('develop')
          narrate(
            `the stored Developer session was started by ${owner}; continuing on ${args.agent}: the ${owner} Developer session is not resumed, and the next Developer turn starts a fresh ${args.agent} session`
          )
        }
      }
      appendRunStartMarker(logPath, {
        role: 'engine-runner',
        pid: lifecycle.pid ?? process.pid,
        runId: options.loopId,
        resumed: choice.kind === 'resume'
      })
      const branch = options.taskInput?.branch
      narrate(
        choice.kind === 'resume'
          ? `resuming the run from its checkpoint (${identity.runId})`
          : choice.kind === 'completed'
            ? 'the checkpoint records a completed run; nothing to run'
            : choice.kind === 'exhausted'
              ? 'the checkpoint records a run that spent its round budget; a ruling continues it as a fresh run'
              : `no checkpoint; starting fresh${branch ? ` on branch ${branch}` : ''}`
      )
      const moved = choice.kind === 'resume' ? revisionMovedLine(choice.checkpointRevision, revision) : null
      if (moved !== null) narrate(moved)

      // A checkpoint resume continues inside the round it stopped in: the round its checkpoint records, checked
      // against the control store before anything is dispatched, never the counter this process started at.
      const restored: ExecutionRoundRestore | null =
        choice.kind === 'resume' ? await restoreRoundOf(saver, identity.threadId) : null
      if (restored?.kind === 'refused') {
        narrate(`not dispatching: ${restored.detail}`)
        throw new Error(restored.detail)
      }
      if (restored?.kind === 'restored') {
        options.taskInput?.seedRound?.(restored.round)
        if (restored.note !== null) narrate(restored.note)
        for (const effect of restored.interrupted)
          narrate(
            `effect ${effect.key} was issued at input version ${effect.inputVersion} and never acknowledged; its retry reconciles it at that version`
          )
      }
      // A checkpoint resume continues the round with the finding ids its handoff gave the Developer, read back from
      // the checkpointed results: the task input of a restarted process starts with none, and no action runs
      // between the handoff and the Developer's launch to set them.
      // If the checkpoint already holds the Developer output, validation skips prompt preparation and needs
      // the manifest saved for that turn. A new launch refreshes the list after preparing its own prompt.
      const resumed = choice.kind === 'resume' ? await readEffectiveResumedStateFrom(saver, identity.threadId) : null
      // A resumed round's reviewers launch against the inputs its dispatch recorded before the pause; no action takes
      // them again, so they are kept here for the launch turns.
      // An ordinary resume keeps that snapshot. A recovery from a moved review input replaces it: the superseded
      // snapshot is dropped with both verdicts of its round, and the round's dispatch takes the inputs as they read now.
      const recoveredInputs = inputRecovered
      inputRecovered = false
      if (resumed !== null && !recoveredInputs) keepDispatchedInputs(resumed.results)
      if (recoveredInputs) {
        roundReviewInputs.clear()
        const dispatched = resumed === null ? null : recordedDispatch(resumed.results)
        if (dispatched !== null) {
          const discard = options.taskInput?.bound?.discardHeldVerdicts ?? discardHeldVerdicts
          discard(options.runtimeDir, args.task, dispatched.round)
        }
        narrate(
          'a review input moved: the superseded reviewer snapshot and both verdicts are discarded; two fresh reviewers are dispatched on the inputs as they read now (driver-self)'
        )
      }
      if (resumed !== null && options.taskInput?.developerContext)
        options.taskInput.developerContext = {
          ...options.taskInput.developerContext,
          knownFindingIds: knownFindingIdsOf(resumed.results),
          requiredSources: requiredSourceTexts()
        }
      // What a re-run reads before it dispatches: the prior launch, the round journal and any held verdict.
      const recovery = lifecycle.recovery ? await recoverRun(lifecycle.recovery) : null
      if (recovery !== null && options.taskInput) {
        options.taskInput.loopState = recovery.state
        // Only a run whose checkpoint records no round yet (a fresh start, or a resume before its first step
        // completed) begins at the round after the journal's last.
        if (recovery.nextRound !== null && (restored === null || restored.kind === 'unrecorded'))
          options.taskInput.seedRound?.(recovery.nextRound)
      }
      if (recovery?.refusal) {
        narrate(`not dispatching: ${recovery.refusal}`)
        throw new Error(recovery.refusal)
      }
      if (recovery?.launch.kind === 'fresh') narrate(freshDispatchLogLine(recovery.launch))
      const resumeRecord = legResume
      legResume = null
      const resumedRulingKind =
        resumeRecord?.by === 'principal'
          ? await (options.readResumeRulingKind ?? readResumeRulingKind)(options.runtimeDir, args.task)
          : null
      translator.beginLeg({
        resumed: choice.kind === 'resume',
        ...(resumeRecord === null
          ? {}
          : {
              resumedBy: resumeRecord.by,
              ...(resumedRulingKind === null ? {} : { resumedRulingKind }),
              // A checkpoint resume restores the paused round itself; a fresh run seeded the next one already.
              ...(choice.kind !== 'resume' && resumeRecord.round !== undefined
                ? { resumedRound: resumeRecord.round }
                : {})
            })
      })
      // A held verdict is published only while its pull request is not in conflict: a conflicting head runs the
      // Flow, whose mergeability step sends it back to the Developer before any publication.
      const heldUsable =
        choice.kind !== 'completed' &&
        recovery?.held !== undefined &&
        recovery.held !== null &&
        !(await (options.heldPullRequestConflicts ?? heldPullRequestConflictsLive(options.taskInput))())
      if (choice.kind !== 'completed' && choice.kind !== 'exhausted' && recovery?.held && !heldUsable)
        narrate('held clean verdict not published: the pull request is in conflict with the default branch')
      // Version 2 never publishes a held pair on its own: the Flow decides it once against the candidate, and a
      // carried pair still goes through the ready push and the pull request's required CI.
      if (recovery?.held && heldUsable && options.taskInput?.flow === 'v2' && choice.kind !== 'completed') {
        narrate(`held clean verdict from round ${recovery.held.round} still covers the head; the gates decide it`)
        options.taskInput.recoveredVerdicts = recovery.held.bodies
      }
      // A new run whose first round is 1 has it open from before any turn, so its sign of life carries it. A run
      // that is carried on, resumed, or numbered after earlier rounds starts its round at the Developer's turn.
      if (
        firstLeg &&
        runWhere !== null &&
        choice.kind === 'fresh' &&
        (recovery?.nextRound ?? 1) === 1 &&
        !recovery?.held &&
        (options.taskInput?.reviewRound?.() ?? 1) === 1 &&
        recorder.startedHere(runWhere.runId)
      )
        startRound(1)
      firstLeg = false
      if (choice.kind === 'completed') {
        legOutcome = { reason: 'completed' }
      } else if (choice.kind === 'exhausted') {
        legOutcome = { reason: 'exhausted' }
      } else if (recovery?.held && heldUsable && options.taskInput?.flow !== 'v2') {
        // A clean verdict pair still bound to the current head is published as it stands: no review is dispatched again.
        narrate(`held clean verdict from round ${recovery.held.round} still covers the head; publishing it`)
        options.taskInput?.seedRound?.(recovery.held.round)
        const published = await actions['harness.publish']?.({
          nodeId: 'publish-ready-for-merge',
          action: 'harness.publish',
          results: {}
        })
        legOutcome =
          published?.exitCode === 0 ? { reason: 'completed' } : { reason: 'failed', error: 'publication failed' }
      } else {
        const developerFacts = options.developerFacts
        const runOptions: ProcessRunOptions = {
          process: runProcess(),
          question: `Task ${args.task}`,
          bindings: {
            actions: notingThrown(actions, (thrown) => (stepThrew ??= thrown)),
            decisions: { ...(await import('../executing/actions')).decisions, ...V2_DECISIONS },
            roles
          },
          checkpointer: saver,
          workingDirectoryRoot: options.repoRoot,
          // A revision continues the Developer's own session, as the standalone loop resumes it.
          continueSessions: ['develop'],
          discardInheritedSessions: inheritedSessions,
          envAllowlist: agentEnvAllowlist({
            extra: [
              LOG_FOLDER_ONLY_ENV,
              ...(options.allowUnixSockets === true ? [LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV] : [])
            ]
          }),
          agentRedispatch: toolHostRedispatch(roleHostsByStep),
          stepPrompts: notingThrown(
            withToolHostBoundaries(
              developerFacts
                ? {
                    develop: async (rendered, results, context) => {
                      // Each Developer turn records the head it starts from and its launch, as the standalone loop does
                      // at each dispatch. `develop` is an agent step, so the action wrapper below never sees it.
                      const begun = await options.beginDeveloperTurn?.()
                      if (begun?.unwritableFiles) {
                        unwritableFiles = begun.unwritableFiles
                        throw new Error('the merge conflicts in files the Developer may not write')
                      }
                      const facts = await developerFacts()
                      // A continued session was told them when it started.
                      let projectLessons: string[] = []
                      if (context?.resumeSessionId === undefined && options.projectLessons) {
                        try {
                          const read = developerLessons(await options.projectLessons())
                          projectLessons = read.sentences
                          if (read.leftOut !== null) narrate(read.leftOut)
                        } catch (error) {
                          const why = (error instanceof Error ? error.message : String(error)).split('\n')[0]
                          narrate(
                            `LESSONS.md could not be read from the default branch, so the Developer's prompt holds no project lessons — ${why}`
                          )
                        }
                      }
                      // Prompt preparation refreshes the manifest on every turn, including after a checkpoint resume.
                      // Use it for both the launch schema and validation, even when the brief changed during the pause.
                      if (options.taskInput?.developerContext) {
                        options.taskInput.developerContext = {
                          ...options.taskInput.developerContext,
                          requiredSources: requiredSourceTexts()
                        }
                      }
                      // A conflict turn already leads with its recorded conflict: the pre-turn merge adds no second one.
                      const built = developerPromptWithRulings(
                        rendered,
                        {
                          ...facts,
                          ...(projectLessons.length > 0 ? { projectLessons } : {}),
                          // The list the launchers are given; a trial's sandbox gets none, so it is told of none.
                          ...(options.trial === undefined && options.packageServers !== undefined
                            ? { packageServers: options.packageServers }
                            : {}),
                          openMergeFiles: begun?.openMergeFiles ?? null,
                          givenRulings: readDeveloperRulings(options.runtimeDir, args.task).given
                        },
                        results,
                        context
                      )
                      holdDeveloperRulings(options.runtimeDir, args.task, built.heldRulings)
                      // Before the agent starts, so a ruling restarts the count ahead of this turn's own refusals.
                      recordRulingsHeld(
                        refusalLedgerPath(
                          options.taskInput?.runtimeDir ?? options.runtimeDir,
                          options.taskInput?.issueNumber ?? args.task
                        ),
                        built.heldRulings,
                        narrate
                      )
                      return withDefaultMergeConflict(
                        built.prompt,
                        developerTurnKind(results) === 'conflict' ? null : (begun?.conflictFiles ?? null)
                      )
                    },
                    ...(options.taskInput?.reviewerPrompt
                      ? {
                          'code-review': async (_rendered, results) =>
                            options.taskInput.reviewerPrompt!('reviewer', results),
                          'security-review': async (_rendered, results) =>
                            options.taskInput.reviewerPrompt!('security', results)
                        }
                      : {})
                  }
                : {},
              roleHostsByStep,
              narrate
            ),
            (thrown) => (stepThrew ??= thrown)
          ),
          spawnFn: withSettingsGate(
            tolerateReviewerExit(
              withReviewerWorkingDirectory(
                // Innermost, so the tee sees the directory the launch runs in and the agent's own stdout.
                withAgentNarration(
                  withGuardCounts(
                    withDispatchUsage(
                      withUsageLimitWatch(
                        // Innermost of all, so each capability is bound to the very process a launch spawned.
                        // The limit readings only listen to that same process.
                        withLimitReadings(
                          withDispatchCapabilities(
                            withAgentTurnMemoBypass(reaper.spawnFn),
                            join(runDir, 'generated'),
                            roleDispatches
                          ),
                          readings,
                          join(runDir, 'generated'),
                          () => options.taskInput?.reviewRound?.() ?? 1
                        ),
                        args.agent,
                        onUsageLimit,
                        Date.now,
                        onSignInRefused
                      ),
                      join(runDir, 'generated'),
                      args.agent,
                      onLaunchUsage,
                      Date.now,
                      (role) =>
                        claimLaunchAttribution(runDir, identity.threadId, role, options.taskInput.reviewRound?.() ?? 1),
                      turnStarter,
                      (role) => {
                        if (role === 'developer') startRound(options.taskInput?.reviewRound?.() ?? 1)
                      }
                    ),
                    join(runDir, 'generated'),
                    (counts, launch) =>
                      recordGuardCounts(
                        counts,
                        launch ?? { round: options.taskInput?.reviewRound?.() ?? 1 },
                        (options.turnRecorder ?? runRecorder()).handle()
                      )
                  ),
                  join(runDir, 'generated'),
                  {
                    agent: args.agent,
                    logPath,
                    rendererFor: options.narration?.rendererFor
                  }
                ),
                join(runDir, 'generated'),
                (role) =>
                  role === 'developer'
                    ? (options.taskInput?.worktreePath ?? null)
                    : (options.taskInput?.reviewerWorkingDirectory?.(role) ?? null)
              ),
              isReviewerLaunch(join(runDir, 'generated'))
            ),
            options.repoRoot,
            onBrokenSettings
          ),
          control,
          onEvent: (event) => {
            const lifecycleEvent = event as NodeLifecycle
            if (lifecycleEvent.type === 'node:start') {
              const stage = V2_NODE_STAGES[lifecycleEvent.nodeId]
              if (stage !== undefined) narrateStage({ round: stageRound(), stage })
            }
            if (lifecycleEvent.type === 'node:failed') failedStep ??= lifecycleEvent.nodeId
            options.observe?.(lifecycleEvent)
            trace.onEvent(lifecycleEvent)
            translator.onEvent(lifecycleEvent)
          }
        }
        outcome = await (choice.kind === 'resume'
          ? resumeProcessRun(runOptions, identity)
          : startProcessRun(runOptions, identity))
        legOutcome = outcome as unknown as LegOutcome
        // The read is the closure's write, which the compiler's flow analysis does not follow.
        const limited = usageLimit as UsageLimit | null
        const unwritable = unwritableFiles as string[] | null
        const refusedSettings = brokenAtLaunch as BrokenSettings | null
        if (refusedSettings !== null) {
          error = undefined
          legOutcome = { ...legOutcome, ...(await settingsPause(refusedSettings)) }
        } else if (unwritable !== null) {
          error = undefined
          legOutcome = { ...legOutcome, ...(await unwritableConflictPause(unwritable)) }
        } else if (limited !== null) {
          error = undefined
          legOutcome = { ...legOutcome, ...(await usageLimitPause(limited)) }
        } else if (signInRefused as boolean) {
          error = undefined
          legOutcome = { ...legOutcome, ...(await signInPause()) }
        } else if (outcome.reason === 'failed') {
          // A step that threw is handed off like any other pause, keeping what the checkpoint holds.
          error = outcome.error
          const agentCrashed = failedStep !== null && crashedSteps.has(failedStep)
          legOutcome = { ...legOutcome, ...(await handOffError(outcome.error, { error: stepThrew, agentCrashed })) }
        }
      }
      translator.endLeg(legOutcome as LegOutcome)
    }
    for (;;) {
      if (endedAtReentry) break
      try {
        await runLeg()
      } catch (thrown) {
        error = thrown instanceof Error ? thrown.message : String(thrown)
        legOutcome = await handOffError(thrown)
        translator.endLeg(legOutcome)
      }
      if (legOutcome?.reason === 'paused' && pausedFor !== undefined) halts.open(haltClock())
      if (lifecycle.publishedWatch && legOutcome?.reason === 'completed' && signalled === null) {
        const checkpointId = supervised ? await completedCheckpoint() : null
        const watched = checkpointId === null ? null : readEnginePublishedWatch(options.runtimeDir, args.task)
        // A replacement watches the pull request its predecessor recorded, so a failed lookup never ends the run.
        const recorded = watched !== null && watched.checkpointId === checkpointId ? watched.pr : null
        const published = prNumber > 0 ? prNumber : (recorded ?? openPullRequest())
        if (published === null) break
        notePullRequest(published)
        // Recorded before the first read: the supervisor reads this pull request's state if this child is lost.
        if (checkpointId !== null) {
          try {
            writeEnginePublishedWatch(options.runtimeDir, args.task, { checkpointId, pr: published })
          } catch (thrown) {
            narrate(
              `the watched pull request could not be recorded: ${thrown instanceof Error ? thrown.message : String(thrown)}`
            )
          }
        }
        narrate(`watching PR #${published} after its publication, until it is merged or closed`)
        narrateStage({ round: stageRound(), stage: 'waiting_merge' })
        const read = await watchPublishedPullRequest(published, lifecycle.publishedWatch, stopWatching.signal, narrate)
        if (read === 'merged' || read === 'closed') recordChangeEnded({ state: read, task: args.task, pr: published })
        if (read !== 'conflicting' && read !== 'red' && read !== 'send-back') {
          narrate(read === 'stopped' ? 'the watch was stopped; ending' : `PR #${published} was ${read}; ending`)
          break
        }
        const happened = reentryReason(read)
        // A red head, a conflict and a Principal's send-back share one re-entry bound.
        if (conflictReentries >= MAX_AUTOMATIC_CONFLICT_REENTRIES) {
          // The bound is spent: a person decides, through the ordinary pause and its comment.
          narrate(
            `PR #${published} ${happened} again, and its ${MAX_AUTOMATIC_CONFLICT_REENTRIES} automatic re-entries are spent; pausing for a person`
          )
          handoff = makeHandoff()
          if (taskForHandoff) taskForHandoff.handoff = handoff
          await handoff.pause({
            reason: 'repeat_failure',
            detail: reentryBoundDetail(read, published, MAX_AUTOMATIC_CONFLICT_REENTRIES)
          })
          legOutcome = { reason: 'paused', haltReason: handoffHaltReason('repeat_failure') }
          break
        }
        const reentry: Omit<EngineReentry, 'checkpointId'> = {
          attempt: ++conflictReentries,
          pr: published,
          reason: read
        }
        if (
          await needsSourceHandoff((checkpointId) =>
            writeEngineReentry(options.runtimeDir, args.task, {
              ...reentry,
              checkpointId
            })
          )
        )
          break
        // A completed checkpoint has nothing left to run: the re-entry is a fresh run of the next generation, which
        // attaches to the open pull request, and whose reconcile step sends the Developer back with the conflicting
        // files, the failing checks or the Principal's ruling.
        if (!reenterPublished(reentry)) break
        control = createRunControl()
        reapOnHalt()
        handoff = makeHandoff()
        if (taskForHandoff) taskForHandoff.handoff = handoff
        continue
      }
      // The Flow spent a decision's revision budget (the review policy's round cap): a pause like any other, made
      // durable by the handoff, so its comment asks for the ruling the watch below then picks up.
      const exhausted = legOutcome?.reason === 'exhausted' && signalled === null
      if (exhausted) await handoff.pause(exhaustedPause(options.process.flowKey))
      // A refused checkpoint is repaired outside the run, so nothing the watch could read continues it.
      if (
        !lifecycle.watch ||
        (legOutcome?.reason !== 'paused' && !exhausted) ||
        signalled !== null ||
        checkpointRefused ||
        settingsRefused
      )
        break
      options.onRunHalted?.()
      askForNextInvestigation(options, logPath)
      const held = readPauseState(options.runtimeDir, args.task)
      // Started before the wait and never waited for: a ruling is acted on as soon as it is there.
      askForAdvice(options, logPath, held)
      if (!isSelfResumingPauseDetail(held?.detail))
        narrate('the run is halted; watching for a newer ruling or a cancel')
      const heldReason = held?.reason
      const watched = await watchForRuling(options.runtimeDir, args.task, lifecycle.watch, stopWatching.signal, narrate)
      // A pause raised by a moved review input is continued on the inputs as they read now, whether the driver
      // recovered it or a Principal ruled on it once the automatic budget was spent: the next leg replaces the
      // superseded reviewer snapshot instead of keeping it, as an ordinary crash resume does.
      inputRecovered =
        (watched.kind === 'recovered' || watched.kind === 'ruled') &&
        lifecycle.watch.inputRecovery === true &&
        isInputChangePause(heldReason ?? 'infrastructure')
      if (watched.kind === 'ruled') {
        narrate(`a newer ruling resumed escalation ${watched.escalationId}`)
        // The Principal's ruling is what moved the run: one line in the Principal's own name.
        appendLoopLogLine(
          logPath,
          formatAgentLine('principal', 'A ruling resumed the paused run.', { log: true, unicode: false, mark: 'done' })
        )
        options.onRulingResume?.()
      } else if (watched.kind === 'recovered') {
        narrate(
          `the pause recovered by itself (driver-self): escalation ${watched.escalationId} resumes with no ruling`
        )
        if (inputRecovered) options.onInputRecovery?.()
      } else if (watched.kind === 'cancelled') {
        // A cancel (the Operator's, or a `cancel` ruling the watch recorded) consumed the resolution and fenced the
        // effects; the run only ends.
        cancelledByWatch = true
        // A cancel this run recorded from a ruling has no other process to end the task's run in the Log or to remove
        // its staged agent configurations.
        if (watched.byRuling) {
          cleanupAllStagedAgentConfigs(options.runtimeDir, args.task)
          log({
            kind: 'dev_review_loop',
            payload: {},
            loop_id: options.loopId,
            event: 'cancelled',
            round: held?.round ?? 0,
            by: 'principal'
          })
        }
        narrate('the pause was cancelled; ending')
      } else if (watched.kind === 'ended') {
        // A person merged or closed the pull request while the run was halted: nothing is left to continue, no
        // resolution is claimed, and the driver lock is released.
        endedByWatch = true
        recordChangeEnded({ state: watched.state, task: args.task, pr: watched.pr, halted: true })
        narrate(`the pull request was ${watched.state} while the run was halted; ending`)
      } else if (watched.kind === 'consumed') narrate('another process claimed the resolution and owns the run; ending')
      else if (watched.kind === 'refused') narrate(`the resolution was refused: ${watched.message}`)
      if (watched.kind !== 'ruled' && watched.kind !== 'recovered') break
      legResume = {
        by: watched.kind === 'ruled' ? 'principal' : 'driver',
        round: options.taskInput?.reviewRound?.()
      }
      const continuation = { ...legResume, refreshInputs: inputRecovered, exhausted }
      if (
        await needsSourceHandoff((checkpointId) =>
          writeEngineContinuation(options.runtimeDir, args.task, { ...continuation, checkpointId })
        )
      )
        break
      // An exhausted checkpoint would exhaust again at once: the ruling continues as a fresh run of the next
      // generation, which attaches to the open pull request with a fresh revision budget.
      if (exhausted) {
        generation += 1
        identity = runIdentityOfTask(args.task, generation)
        narrate(`the ruling continues past the round cap as a fresh run (${identity.runId})`)
      }
      control = createRunControl()
      reapOnHalt()
      handoff = makeHandoff()
      if (taskForHandoff) taskForHandoff.handoff = handoff
    }
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown)
    // Nothing watches a pause raised here, or one this leg already raised: the run ends, so a person is asked.
    legOutcome = await handOffError(thrown, { notRetried: true })
    try {
      const held = readPauseState(options.runtimeDir, args.task)
      if (held?.escalationId !== undefined)
        (lifecycle.watch?.deps.askAboutUnretriedPause ?? askAboutUnretriedPause)(args.task, held.escalationId)
    } catch (failure) {
      narrate(
        `the question for this pause could not be recorded: ${failure instanceof Error ? failure.message : String(failure)}`
      )
    }
    translator.endLeg(legOutcome)
  } finally {
    stopSignals()
    options.onRunHalted?.()
    askForNextInvestigation(options, logPath)
    // No agent outlives the run: whatever a halted or finished launch left running is ended with its group.
    await reaper.reap(lifecycle.killGraceMs)
    // The exit is recorded once, before the sink drains, and the lock is kept or cleared by the shared rule.
    const exit = producers.exit({
      outcome: legOutcome ?? { reason: 'failed' },
      cancelled: signalled !== null,
      steps: {}
    })
    described = exit.lastDecision
    recordExit(exit.reason, {
      ...(signalled !== null
        ? { exitCode: SIGNAL_EXIT_CODE[signalled] }
        : exit.exitCode !== undefined
          ? { exitCode: exit.exitCode }
          : {}),
      ...(exit.failedStep ? { error: Object.assign(new Error('a step failed'), { code: STEP_FAILED }) } : {})
    })
    for (const event of deferredHandoffEvents) log(event)
    deferredHandoffEvents.length = 0
    let lockOutcome: ReturnType<typeof releaseDriverLock> | 'cleared'
    if (lifecycle.source) {
      if (cancelledByWatch) legOutcome = { reason: 'cancelled' } as unknown as LegOutcome
      lockOutcome = 'kept'
    } else if (cancelledByWatch) {
      legOutcome = { reason: 'cancelled' } as unknown as LegOutcome
      clearDriverLock(options.runtimeDir, args.task)
      lockOutcome = 'cleared'
    } else if (endedByWatch) {
      clearDriverLock(options.runtimeDir, args.task)
      lockOutcome = 'cleared'
    } else {
      lockOutcome = releaseDriverLock(options.runtimeDir, args.task, lockExitOf(exit))
    }
    narrate(`driver exited (${exit.reason}, ${exit.lastDecision}); driver lock ${lockOutcome}`)
    if (bound && unwrappedFindPr) bound.findOpenPrForBranch = unwrappedFindPr
    try {
      await Promise.all(hosts.map((host) => host.close()))
    } finally {
      try {
        await options.sink.drain()
      } finally {
        checkpointer?.close()
      }
    }
  }
  // The legs assign these from inside a closure, which the compiler's flow analysis does not follow.
  const finalOutcome = outcome as RunOutcome | null
  const results = (
    finalOutcome && 'checkpoint' in finalOutcome ? (finalOutcome.checkpoint?.results ?? {}) : {}
  ) as Record<string, StepNodeResult>
  const reason = (legOutcome as LegOutcome | null)?.reason ?? finalOutcome?.reason ?? 'failed'
  writeTrace(reason, results, error)
  const exitCode =
    signalled !== null
      ? SIGNAL_EXIT_CODE[signalled]
      : (sourceExit ?? (reason === 'completed' ? 0 : reason === 'paused' ? 2 : 1))
  return { outcome: finalOutcome, exitCode, tracePath }
}

// --- the live wiring: forge, git and Log reached only from `main` -------------

function sh(command: string, args: string[], cwd?: string, maxBuffer?: number): string {
  const run = (): string =>
    execFileSync(command, args, {
      encoding: 'utf8',
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(maxBuffer === undefined ? {} : { maxBuffer })
    }).trim()
  // Git goes through the round's read memo, keyed on the directory it runs in; anything else just runs.
  return command === 'git' ? runGit(cwd, args, run) : run()
}

/** The output bound of the reviewer diff read: the standalone loop's bound for its own diff reads. */
export const REVIEW_DIFF_MAX_BUFFER = 64 * 1024 * 1024

/**
 * The diff of `head` against `base` the reviewers judge, read whole up to `REVIEW_DIFF_MAX_BUFFER`. Node's default
 * 1 MiB bound throws on any larger change, which would hand the reviewers a placeholder instead of the change.
 */
export function readReviewDiff(base: string, head: string, cwd: string): string {
  return sh('git', ['diff', `${base}...${head}`], cwd, REVIEW_DIFF_MAX_BUFFER)
}

/**
 * The base the reviewers' diff and the round's review-input manifest both start from: the merge base of `head` with
 * the default branch's tip as the remote at `remoteUrl` reports it, made present in the worktree under that hash and
 * never through the worktree's own `origin`. The local `origin/main` ref is only the fallback, with one line naming
 * it, because the loop's merge of a moved default branch uses the fetched tip by its hash and leaves that ref behind.
 */
export function reviewBaseOf(input: {
  worktreePath: string
  head: string
  remoteUrl: string | null
  warn?: (line: string) => void
}): string {
  const tip = input.remoteUrl === null ? null : readFetchedMainTip(input.worktreePath, input.remoteUrl)
  if (tip !== null) {
    try {
      return sh('git', ['merge-base', tip, input.head], input.worktreePath).trim()
    } catch {
      // No common ancestor with the remote's tip: the local ref answers below.
    }
  }
  ;(input.warn ?? ((line: string) => process.stderr.write(`${line}\n`)))(
    `the default-branch commit ${input.head} contains could not be resolved from the remote; the review input of ${input.head} is staged against the merge base with the local origin/main`
  )
  return sh('git', ['merge-base', 'origin/main', input.head], input.worktreePath).trim()
}

function refusal<T>(check: string, output: string): DevToolResult<T> {
  return {
    ok: false,
    error: {
      errorClass: 'internal',
      retryDisposition: 'same_attempt',
      effectState: 'not_started',
      check,
      output,
      fix: 'Read the output, correct the cause and call the tool again.'
    }
  }
}

/**
 * The `scopeBoundary` mode from the default branch's configuration — never the checkout's, so a pull request cannot
 * switch its own guard to `record`. A configuration that cannot be read answers `refuse`, and the personal file of
 * this computer can make `record` into `refuse`, never the other way.
 */
export function readTrustedScopeBoundary(): 'refuse' | 'record' {
  try {
    return readScopeBoundarySetting(loadTrustAnchorConfigOrThrow())
  } catch {
    return 'refuse'
  }
}

/**
 * The `agentLocalPorts` opt-in from the default branch's configuration — never the checkout's, so a pull request
 * cannot turn it on for itself. A configuration that cannot be read leaves it off, and the personal file of this
 * computer can turn it off.
 */
export function readTrustedAgentLocalPorts(): boolean {
  try {
    return readAgentLocalPortsSetting(loadTrustAnchorConfigOrThrow())
  } catch {
    return false
  }
}

/**
 * The `agentPackageServers` hosts from the default branch's configuration — never the checkout's, so a pull request
 * cannot add a server for itself. A configuration that cannot be read adds none, and the personal file of this
 * computer can remove servers.
 */
export function readTrustedAgentPackageServers(): string[] {
  try {
    return readAgentPackageServersSetting(loadTrustAnchorConfigOrThrow())
  } catch {
    return []
  }
}

/**
 * The ruling that continued this task's halted run, when it is a non-scope one: read from the controller's own pause
 * record, the resolution the pause consumed and the ruling comment that resolution authenticates from — never from
 * anything the Developer wrote. `null` when no ruling continued the run (no pause, a cancel, a driver self-recovery,
 * an identity naming no ruling) or the ruling moves scope; throws when the ruling it names cannot be read as one.
 */
export async function readNonScopeContinuation(
  runtimeDir: string,
  task: number,
  reads: {
    readPause: typeof readPauseState
    readResolution: typeof readResolutionRecord
    readRulingKind: (id: string) => Awaited<ReturnType<typeof fetchRulingKind>> | ReturnType<typeof fetchRulingKind>
  } = { readPause: readPauseState, readResolution: readResolutionRecord, readRulingKind: fetchRulingKind }
): Promise<NonScopeContinuation | null> {
  const held = reads.readPause(runtimeDir, task)
  if (held === null) return null
  const resolution = reads.readResolution(task, held.escalationId ?? escalationIdFor(held.task, held.round, held.head))
  if (resolution === null || resolution.decision !== 'resume' || resolution.authenticatedBy === 'driver-self')
    return null
  if (parseRulingIdentity(resolution.authenticatedFrom) === null) return null
  const kind = await reads.readRulingKind(resolution.authenticatedFrom)
  if (kind === null)
    throw new Error(
      `resolution ${resolution.escalationId} authenticates from ruling ${resolution.authenticatedFrom}, but no single principal ruling comment carries that identity`
    )
  return isScopeRulingKind(kind) ? null : { rulingId: resolution.authenticatedFrom, kind }
}

/**
 * Stores one Developer tool outcome in the refusal ledger, then writes its `tool_judged` event through the run's Log
 * sink. Each write is caught and narrated apart from the other: a failed event never fails, retries or delays the call,
 * and the ledger line is the one written without it. A refusal's message goes to the ledger line alone, never to the
 * event.
 */
export function recordDeveloperOutcome(
  observation: Pick<DevToolOutcomeObservation, 'callId' | 'tool' | 'outcome'>,
  deps: {
    ledgerPath: string
    round: number
    loopId: string
    /** The run the records name, stored on a refusal's line. */
    runId?: string
    /** The home folder taken out of a kept message; this machine's when absent. */
    home?: string
    log: (event: ReturnType<typeof toolJudgedEvent>) => void
    narrate: (line: string) => void
  }
): void {
  const failure = (err: unknown): string => (err instanceof Error ? err.message : String(err))
  try {
    appendRefusalReceipt(
      deps.ledgerPath,
      refusalReceiptOf(observation, deps.round, { runId: deps.runId, home: deps.home ?? homedir() })
    )
  } catch (err) {
    deps.narrate(`could not store a ${observation.tool} outcome receipt: ${failure(err)}`)
  }
  try {
    const { outcome } = observation
    deps.log(
      toolJudgedEvent(
        deps.loopId,
        deps.round,
        observation.tool,
        outcome.ok ? { ok: true } : { ok: false, check: outcome.check, reason: outcome.reason },
        DEVELOPER_TOOL_GATES[observation.tool] ?? []
      )
    )
  } catch (err) {
    deps.narrate(`could not write a ${observation.tool} tool_judged event: ${failure(err)}`)
  }
}

/**
 * Marks in the refusal ledger each ruling whose words a finished Developer prompt holds. The line's id is the ruling's
 * own key, so a repeated turn or a restarted run adds nothing and one ruling restarts the refusals in a row once. A
 * ledger that cannot be written is narrated and never stops the turn.
 */
function recordRulingsHeld(ledgerPath: string, rulingKeys: readonly string[], narrate: (line: string) => void): void {
  try {
    for (const key of rulingKeys) appendRefusalReceipt(ledgerPath, { id: `ruling:${key}`, kind: 'ruling' })
  } catch (err) {
    narrate(
      `could not store a ruling's line in the refusal ledger: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

/**
 * The ledger receipt of one Developer tool outcome, with the refusal's reason next to its check when it named one, and
 * on a refusal the run it happened in and the message as the ledger keeps it.
 */
export function refusalReceiptOf(
  observation: Pick<DevToolOutcomeObservation, 'callId' | 'tool' | 'outcome'>,
  round: number,
  kept: { runId?: string; home: string } = { home: homedir() }
): RefusalReceipt {
  const { outcome } = observation
  const message =
    outcome.ok || outcome.message === undefined ? undefined : keptRefusalMessage(outcome.message, kept.home)
  return {
    id: observation.callId,
    kind: outcome.ok ? 'tool_success' : 'tool_refusal',
    tool: observation.tool,
    round,
    ...(outcome.ok
      ? {}
      : {
          check: outcome.check,
          disposition: outcome.retryDisposition,
          errorClass: outcome.errorClass,
          ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
          ...(kept.runId === undefined ? {} : { runId: kept.runId }),
          ...(message === undefined ? {} : { message })
        })
  }
}

/**
 * What the post-halt watch uses to write the escalation record a pause raised while the code host was down lacks:
 * the brief, objectives and policy versions as they read now, and the record written under the id the writer returns,
 * that id stored in the held pause and in its accepted result together. A pull request bound since stays bound.
 */
export function liveLateEscalation(input: {
  runtimeDir: string
  loopId: string
  agent: string
  inputVersions: TaskInput['inputVersions']
  /** The control store the record is written to; the live one when absent. */
  store?: Parameters<typeof writeEscalationRecord>[1]
}): LateEscalation {
  return {
    versions: async () => {
      if (!input.inputVersions) throw new Error('no input versions are wired for this run')
      const { briefHash, objectivesVersion, policyDigest } = await input.inputVersions()
      return { briefHash, objectivesVersion, policyDigest }
    },
    write: (held, versions, rulingOrdinal) => {
      const record = writeEscalationRecord(
        {
          task: held.task,
          round: held.round,
          head: held.head,
          branch: held.branch,
          pr: escalationPrOf(held),
          runId: input.loopId,
          agent: held.agent ?? input.agent,
          reason: held.reason,
          detail: held.detail,
          ...versions,
          rulingOrdinal
        },
        input.store
      )
      const stored: PauseState = {
        ...held,
        escalationId: record.escalationId,
        ...(held.acceptedResult
          ? { acceptedResult: { ...held.acceptedResult, escalationId: record.escalationId } }
          : {})
      }
      writePauseState(input.runtimeDir, stored)
      return stored
    }
  }
}

/** The reason of a refused pull request body: the group of its first failing error, `other` when none names one. */
export function prBodyRefusalCode(errors: readonly { group?: string }[]): string {
  return errors[0]?.group ?? 'other'
}

/**
 * The kind of the ruling that resumed this task's halted run, for the Log: read the same way as
 * `readNonScopeContinuation` — from the controller's own pause record, the resolution the pause consumed and the
 * ruling comment that resolution authenticates from, never from anything the Developer wrote. A ruling posted before
 * kinds existed reads `unknown`, a marker that cannot be parsed reads `other`, and a ruling comment that cannot be
 * read reads `unknown`; the resume proceeds in each case. `null` when no ruling resumed the run (no pause, a driver
 * self-recovery, an identity naming no ruling).
 */
export async function readResumeRulingKind(
  runtimeDir: string,
  task: number,
  reads: {
    readPause: typeof readPauseState
    readResolution: typeof readResolutionRecord
    readRulingKind: (id: string) => Awaited<ReturnType<typeof fetchRulingKind>> | ReturnType<typeof fetchRulingKind>
  } = { readPause: readPauseState, readResolution: readResolutionRecord, readRulingKind: fetchRulingKind }
): Promise<LogRulingKind | null> {
  try {
    const held = reads.readPause(runtimeDir, task)
    if (held === null) return null
    const resolution = reads.readResolution(
      task,
      held.escalationId ?? escalationIdFor(held.task, held.round, held.head)
    )
    if (resolution === null || resolution.decision !== 'resume' || resolution.authenticatedBy === 'driver-self')
      return null
    if (parseRulingIdentity(resolution.authenticatedFrom) === null) return null
    try {
      const kind = await reads.readRulingKind(resolution.authenticatedFrom)
      if (kind === null || kind === 'untyped') return 'unknown'
      return kind === 'malformed' ? 'other' : kind
    } catch {
      return 'unknown'
    }
  } catch {
    return null
  }
}

/** What the start of a Developer turn found when it merged the default branch. */
export type DeveloperTurnStart = {
  /** The files of a conflicting merge that was aborted. */
  conflictFiles: string[] | null
  /** The files still in conflict in a merge left open for the Developer; an empty list when none is left. */
  openMergeFiles?: string[]
  /** Conflicting files the Developer's sandbox may not write: no agent starts, and the run pauses for the Principal. */
  unwritableFiles?: string[]
}

/** The pause detail of a conflict inside the running agent's own configuration paths. */
export function unwritableConflictDetail(files: readonly string[], branch: string, agent: string): string {
  return `Merging the default branch into \`${branch}\` conflicts in ${files.map((file) => `\`${file}\``).join(', ')}, inside the ${agent} agent's own configuration paths. The Developer's sandbox may not write ${files.length === 1 ? 'that file' : 'those files'}, so the Developer cannot resolve the conflict and no turn was started. A person has to merge the default branch in the task's worktree, resolve the conflict, and commit there; then resume the run, and the next turn finds nothing to merge.`
}

/**
 * The Developer's live dev-tool context for this Engine run: the module the standalone loop builds its own
 * from, bound to this run's task, worktree and publication state. `beginTurn` records the head and base a
 * Developer turn starts from and builds that turn's context, as the standalone loop does at each dispatch.
 */
export function engineLiveDevToolsContext(input: {
  repairPlan?: DevToolContext['repairPlan']
  enginePublication?: EnginePublication
  branch: string
  worktreePath: string
  task: number
  runtimeDir: string
  agent: Agent
  repo: { owner: string; repo: string } | null
  round: () => number
  /** The loop operations the context reads; the real ones unless a test supplies its own. */
  deps?: EngineDeveloperOperations
  /** Reads the non-scope ruling that continued the run; the real pause, resolution and forge reads unless a test supplies its own. */
  readContinuation?: () => NonScopeContinuation | null | Promise<NonScopeContinuation | null>
  /** Reads the `scopeBoundary` mode from the default branch's configuration; the real trust-anchor read unless a test supplies its own. */
  readScopeBoundary?: () => 'refuse' | 'record'
  /** Writes the turn's Developer launch record; the real writer unless a test supplies its own. */
  recordLaunch?: typeof recordRunnerDeveloperLaunch
  /** Closes the turn's Developer launch record; the real one unless a test supplies its own. */
  completeLaunch?: typeof completeRunnerDeveloperLaunch
  /** The controller's generated-output control; the real one over the default branch's own configuration unless a test supplies its own. */
  generatedOutputs?: GeneratedOutputControl
}): {
  context: DeveloperToolContext
  beginTurn: () => Promise<DeveloperTurnStart>
  /** Closes this turn's launch record, completed, with the Developer's vendor session bound. */
  completeTurn: (resumeId: string | null) => void
  state: LivePublicationState
  /** Settles a landed push left started before a checkpoint or Developer restart. */
  settlePublication: (head: string) => Promise<void>
  /** The protected paths written since the turn began that no driver tool call wrote. */
  changedProtectedPaths: () => string[]
  /** The driver's own writes on the task's draft pull request, made between Developer turns. */
  drafts: {
    open: (title: string, body: string) => ReturnType<typeof openDraftPullRequest>
    writeBody: (pr: number, body: string, title: string) => Promise<void>
    markReady: (pr: number) => void
  }
} {
  const deps = input.deps ?? engineDeveloperOperations()
  const state = createLivePublicationState(null)
  const storeDir = developerSourceStoreDir(input.runtimeDir, input.task)
  const scope: LivePublicationScope = {
    d: deps,
    task: input.task,
    branch: input.branch,
    repo: input.repo,
    worktree: input.worktreePath,
    runtimeRoot: input.runtimeDir,
    loopLogPath: loopLogPathFor(null, input.task, input.runtimeDir),
    state,
    agent: input.agent
  }
  let attribution: TurnWriteAttribution
  const generatedOutputs =
    input.generatedOutputs ??
    (input.enginePublication
      ? createGeneratedOutputControl({
          worktree: input.worktreePath,
          runtimeRoot: input.runtimeDir,
          task: input.task,
          trustedRefs: () =>
            remoteDefaultRefs(
              input.worktreePath,
              input.enginePublication?.remoteUrl ??
                (input.repo ? `https://github.com/${input.repo.owner}/${input.repo.repo}.git` : null),
              deps
            )
        })
      : undefined)
  const helpers = { ownChangesRangeBase, defaultGitWorktreeUntrackedPaths, worktreeCheckEnv }
  const settlePublication = async (head: string): Promise<void> => {
    const enginePublication = input.enginePublication
    if (
      !enginePublication ||
      !publicationNeedsSettlement(input.runtimeDir, input.task, input.branch, head, enginePublication)
    )
      return
    const observed = enginePublication.readHead()
    if (observed !== head)
      throw new Error(
        `interrupted publication of ${head}: the controller's task ref ${observed === null ? 'is absent' : `holds ${observed}`}`
      )
    const recoveryState = createLivePublicationState()
    recoveryState.turnPreHead = head
    const recoveryScope = { ...scope, state: recoveryState }
    await resolvePublicationBase(recoveryScope, head)
    const recovery = createLiveDeveloperContext({
      ...recoveryScope,
      enginePublication,
      ...(generatedOutputs ? { generatedOutputs } : {}),
      reconcileOnly: true,
      agent: input.agent,
      round: input.round,
      helpers
    })
    // The header passes the same judgement as a Developer's, so a project with its own format gets its own line.
    const format = readRepoCommitFormat(input.worktreePath)
    const result = await recovery.publishChanges(
      (format && commitLine(format, VINAYA_COMMIT_SUMMARIES.settle)) || 'Fix(engine): Settle interrupted publication'
    )
    if (!result.ok) throw new Error(`could not settle the interrupted publication of ${head}: ${result.error.output}`)
  }
  const buildTurnContext = (): DeveloperToolContext => {
    attribution = startTurnWriteAttribution(
      createWorkerBoundary(vinayaWorkerBoundaryPolicies()).protectedPathsForTurn({
        runtimeDir: input.runtimeDir,
        task: input.task,
        round: input.round(),
        role: 'developer',
        vinayaConfigPath: configPath()
      }),
      [taskControlDir(input.runtimeDir, input.task), sourceReceiptsPath(storeDir)]
    )
    return attributeDriverToolCalls(
      createLiveDeveloperContext({
        ...scope,
        ...(input.enginePublication ? { enginePublication: input.enginePublication } : {}),
        ...(generatedOutputs ? { generatedOutputs } : {}),
        readContinuation: input.readContinuation ?? (() => readNonScopeContinuation(input.runtimeDir, input.task)),
        scopeBoundary: input.readScopeBoundary ?? readTrustedScopeBoundary,
        agent: input.agent,
        round: input.round,
        helpers
      }),
      attribution.driverToolCall
    )
  }
  let turn = buildTurnContext()
  let launchRunId: string | null = null
  const completeTurn = (resumeId: string | null): void => {
    if (launchRunId === null) return
    ;(input.completeLaunch ?? completeRunnerDeveloperLaunch)({
      agent: input.agent,
      repo: input.repo,
      task: input.task,
      runId: launchRunId,
      resumeId
    })
    launchRunId = null
  }
  const beginTurn = async (): Promise<DeveloperTurnStart> => {
    // The Broker authenticates this turn's pushes against a Developer launch record; the Engine's executor
    // spawns the agent itself, so the runner writes that record here.
    launchRunId = (input.recordLaunch ?? recordRunnerDeveloperLaunch)({
      agent: input.agent,
      repo: input.repo,
      task: input.task,
      round: input.round()
    })
    const head = input.enginePublication ? deps.readWorktreeHead(input.worktreePath) : null
    if (head !== null) await settlePublication(head)
    // The default branch is merged in before the head is read, so the base check sees the merge as the turn's
    // starting point; a conflicting merge is aborted and its files lead the turn's prompt, except one the
    // Developer's sandbox cannot start, which stays open.
    const merge = mergeMovedDefaultBranchReport(scope)
    // No agent starts on a conflict it may not write: the launch record is closed and the runner pauses.
    if (merge.unwritableFiles) {
      completeTurn(null)
      return { conflictFiles: null, unwritableFiles: merge.unwritableFiles }
    }
    // A merge that changed a dependency input leaves the install stale, and an install that failed stays owed to
    // the resumed run. A failure throws here, before any agent starts, and pauses the leg for the infrastructure.
    // The owed record is written in the control directory before the turn's write attribution begins.
    installDependenciesOwedAfterMerge(scope, merge.dependencyInputsChanged, merge.openMerge?.files)
    turn = buildTurnContext()
    state.turnPreHead = deps.readWorktreeHead(input.worktreePath)
    state.turnPublicationRefusal = null
    state.turnPublicationAttempted = false
    await resolvePublicationBase(scope, state.turnPreHead)
    return {
      conflictFiles: merge.conflictFiles,
      ...(merge.openMerge ? { openMergeFiles: merge.openMerge.files } : {})
    }
  }
  // Every Developer tool call the driver serves starts from an empty git read memo and reads around it: the agent
  // commits in the worktree beside it.
  const context: DeveloperToolContext = {
    ...(input.repairPlan
      ? { repairPlan: () => servingDeveloperToolCall(() => attribution.driverToolCall(input.repairPlan!)) }
      : {}),
    publishChanges: (header) => servingDeveloperToolCall(() => turn.publishChanges(header)),
    openPullRequest: (title, body, task) => servingDeveloperToolCall(() => turn.openPullRequest(title, body, task)),
    updatePullRequestBody: (body, task) => servingDeveloperToolCall(() => turn.updatePullRequestBody(body, task)),
    refreshEvidence: () => servingDeveloperToolCall(() => turn.refreshEvidence()),
    readPullRequest: () => servingDeveloperToolCall(() => turn.readPullRequest()),
    runChecks: () => servingDeveloperToolCall(() => turn.runChecks()),
    protectedChangeRefusal: () =>
      servingDeveloperToolCall(() => {
        if (!turn.protectedChangeRefusal)
          throw new Error('the Developer context has no protected-change judgement wired')
        return turn.protectedChangeRefusal()
      }),
    fetchDocumentation: (request) => servingDeveloperToolCall(() => turn.fetchDocumentation(request))
  }
  return {
    context,
    drafts: {
      open: (title, body) =>
        servingDeveloperToolCall(() =>
          attribution.driverToolCall(() =>
            openDraftPullRequest(scope, { title, body, round: input.round(), agent: input.agent })
          )
        ),
      writeBody: (pr, body, title) =>
        servingDeveloperToolCall(() =>
          attribution.driverToolCall(() => writeDraftPullRequestBody(scope, pr, body, title))
        ),
      markReady: (pr) => deps.markPullRequestReady({ prNumber: pr, repo: input.repo })
    },
    beginTurn,
    completeTurn,
    state,
    settlePublication,
    changedProtectedPaths: () => attribution.changedPaths()
  }
}

/** The dev-tools bridge program under `repoRoot`: the shim runs it directly. */
export const devBridgeProgramOf = (repoRoot: string): string => programSourceIn(repoRoot, 'dev-bridge')

/** The forge (and forge-backed git) reads and writes the live wiring makes; a replay replaces them. */
export interface EngineForge {
  findOpenPrForBranch: typeof findOpenPrForBranch
  fetchNewestRulingOrdinal: typeof fetchNewestRulingOrdinal
  /** The newest ruling that moves approval scope: the ruling input a review binds to. Absent only in a test double that posts no operational ruling, which then binds to the newest ruling. */
  fetchNewestScopeRulingOrdinal?: typeof fetchNewestScopeRulingOrdinal
  fetchCiConclusion: typeof fetchCiConclusion
  fetchSettledCiConclusion: typeof fetchSettledCiConclusion
  fetchRulings: typeof fetchRulings
  fetchLoopHistory: (prNumber: number | null) => ReconstructedJournal | Promise<ReconstructedJournal>
  resolveHead: typeof resolveHead
  /** The default branch's name, the parent of every task branch. */
  resolveParentBranch: typeof resolveParentBranch
  resolveDeveloperDoctrineText: typeof resolveDeveloperDoctrineText
  /** The open pull request's body. */
  prBody: (prNumber: number) => string
  checkTaskDispatchReadiness: typeof checkTaskDispatchReadiness
  createTaskWorktree: typeof createTaskWorktree
  pullRequestView: typeof ghPullRequestView
  publishRound: typeof publishRound
  fetchFailingCheckRuns: typeof fetchFailingCheckRuns
  fetchFailedCheckWorkflowRunIds: typeof fetchFailedCheckWorkflowRunIds
  rerunFailedWorkflowJobs: typeof rerunFailedWorkflowJobs
  fetchMergeableState: typeof fetchMergeableState
  fetchConflictingFiles: typeof fetchConflictingFiles
  postMarkedComment: typeof postMarkedPullRequestComment
  /** Writes the pull request body's Evidence block for the worktree's head; throws when nothing reached the forge. */
  refreshPrEvidence: BoundFunctions['refreshPrEvidence']
}

/** The reads and writes the Engine makes of its task, which any tracker can serve. */
export interface EngineTracker {
  fetchFrozenBrief: (task: number) => Promise<string>
  resolveIssueObjectives: (task: number) => Promise<ObjectivesResolution>
  fetchSourceRevision: (task: number) => Promise<string>
  fetchIssueRulingsAfterBrief: (task: number) => Promise<string[]>
  fetchNewestIssueRulingOrdinal: (task: number) => Promise<number>
  /** The regions the task's own `dismiss-finding` rulings name; those on the pull request are the code host's. */
  fetchDismissedRegions: (task: number) => Promise<RulingDismissedRegion[]>
  /** The one read a run starts with. */
  fetchIssueStart: (task: number) => Promise<ReturnType<IssueStartRead>>
  fetchIssueTitle: (task: number, options?: { once?: boolean }) => Promise<string>
  fetchIssueLabels: (task: number) => Promise<string[]>
  /** The task's title, body and label names as they stand. */
  fetchIssue: (task: number) => Promise<{ title: string; body: string; labels: string[] }>
  /** The task's comments, oldest first. */
  fetchIssueComments: (task: number) => Promise<MarkerComment[]>
  updateIssueBody: (task: number, body: string) => Promise<void>
  postIssueComment: (task: number, marker: string, body: string) => Promise<void>
  /** The Issue a trial freezes, from the repository named. */
  fetchTrialIssue: (task: number, repository: string) => Promise<TrialIssue>
}

/** `EngineTracker` over the tracker `source` reaches. */
export function engineTracker(source: TrackerSource = engineTrackerSource): EngineTracker {
  return {
    fetchFrozenBrief: (task) => fetchFrozenBrief(task, source),
    resolveIssueObjectives: (task) => resolveIssueObjectives(task, source),
    fetchSourceRevision: (task) => fetchSourceRevision(task, source),
    fetchIssueRulingsAfterBrief: (task) => fetchIssueRulingsAfterBrief(task, source),
    fetchNewestIssueRulingOrdinal: (task) => fetchTaskRulingOrdinal(task, source),
    fetchDismissedRegions: (task) => fetchIssueDismissedRegions(task, source),
    fetchIssueStart: (task) => readTaskStart(task, source),
    fetchIssueTitle: (task, options) => readTaskTitle(task, options, source),
    fetchIssueLabels: (task) => readTaskLabels(task, source),
    fetchIssue: async (task) => {
      const { title, body, labels } = await readTask(task, source)
      return { title, body: body ?? '', labels }
    },
    fetchIssueComments: (task) => fetchTaskComments(task, 'fetchIssueComments', source),
    updateIssueBody: async (task, body) => {
      await (await source()).updateTask(String(task), { body })
    },
    postIssueComment: async (task, marker, body) => {
      await postTaskComment(String(task), marker, body, source)
    },
    fetchTrialIssue: async (task, repository) => {
      const at = () => source(repository)
      const issue = await readTask(task, at)
      const comments = await fetchTaskComments(task, 'fetchTrialIssue', at)
      return {
        number: task,
        title: issue.title,
        state: issue.state.toUpperCase(),
        body: issue.body ?? '',
        labels: issue.labels.map((name) => ({ name })),
        milestone:
          issue.group === null
            ? null
            : { title: issue.group, ...(issue.groupRef ? { number: Number(issue.groupRef) } : {}) },
        comments: comments.map((c) => ({
          author: { login: c.author ?? '' },
          body: c.body,
          url: c.url,
          createdAt: c.createdAt
        })),
        url: issue.url
      }
    }
  }
}

/**
 * Blocks the calling thread for `ms`. The forge reads the round makes are synchronous, so the retry wait is too; it
 * only runs inside the retry bound (285 seconds in all), and only the reads `retryingForge` wraps use it — every
 * other forge read and push pauses at once, as before. The wait is an `Atomics.wait` on the driver's one thread, so
 * for up to 285 seconds the driver answers no signal and writes no line; that is accepted for these synchronous reads.
 */
export function blockingSleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Runs one forge read, retrying a connection failure (`isGitHubConnectionFailure`, through the decision function)
 * after the decided wait until the decided bound is spent; then the last error is thrown, which the runner pauses on
 * as before. Any other error is thrown at once.
 */
export function retryForgeRead<T>(read: () => T, sleep: (ms: number) => void = blockingSleep, name?: string): T {
  let attempts = 0
  for (;;) {
    try {
      return read()
    } catch (err) {
      const retry = decideReadRetry(err, attempts, name)
      sleep(retry.waitMs)
      attempts = retry.attempts
    }
  }
}

/** The wait before the next attempt of a read that failed, or, when none is due, the error the read ends with. */
function decideReadRetry(err: unknown, attempts: number, name?: string): { waitMs: number; attempts: number } {
  const message = err instanceof Error ? err.message : String(err)
  const stop = decideStop({
    kind: 'driver_error',
    runner: 'engine',
    errorClass: classifyDriverError(err),
    message,
    round: 0,
    attempts
  })
  if (stop.type !== 'retry') {
    // A branch the forge confirmed absent is an answer, not a failed read: it reaches the caller as it is.
    if (name === undefined || err instanceof RemoteBranchAbsentError) throw err
    // The stop names the read that failed and, for a connection failure, the bound it spent; the forge's own
    // message stays inside, so the stop classifies exactly as the bare error did.
    const spent =
      attempts > 0
        ? `after ${attempts} retries (the bound of ${ENGINE_FORGE_RETRY_MAX_ATTEMPTS} attempts is spent)`
        : 'at once, with no retry (it is not recognised as a connection failure)'
    throw new Error(
      `forge read ${name} failed ${spent}, so its answer is unknown — never read as a result: ${message}`,
      {
        cause: err
      }
    )
  }
  return { waitMs: stop.waitMs, attempts: stop.bound.kind === 'attempts' ? stop.bound.used : attempts + 1 }
}

/** A wait on a timer, so the process answers its signals and writes its lines while it runs. */
const timedWait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** `retryForgeRead` for a read that answers later, with the same waits, bound and words. */
export async function retryTrackerRead<T>(
  read: () => Promise<T>,
  sleep: (ms: number) => void | Promise<void> = timedWait,
  name?: string
): Promise<T> {
  let attempts = 0
  for (;;) {
    try {
      return await read()
    } catch (err) {
      const retry = decideReadRetry(err, attempts, name)
      await sleep(retry.waitMs)
      attempts = retry.attempts
    }
  }
}

/** The tracker with the reads a round makes once retried across a connection failure, as `retryingForge` retries the code host's. */
export function retryingTracker(tracker: EngineTracker, sleep?: (ms: number) => void | Promise<void>): EngineTracker {
  const retried =
    <R>(name: string, read: (task: number) => Promise<R>) =>
    (task: number): Promise<R> =>
      retryTrackerRead(() => read(task), sleep, name)
  return {
    ...tracker,
    fetchFrozenBrief: retried('fetchFrozenBrief', tracker.fetchFrozenBrief),
    resolveIssueObjectives: retried('resolveIssueObjectives', tracker.resolveIssueObjectives),
    fetchSourceRevision: retried('fetchSourceRevision', tracker.fetchSourceRevision),
    fetchIssueRulingsAfterBrief: retried('fetchIssueRulingsAfterBrief', tracker.fetchIssueRulingsAfterBrief),
    fetchNewestIssueRulingOrdinal: retried('fetchNewestIssueRulingOrdinal', tracker.fetchNewestIssueRulingOrdinal)
  }
}

/**
 * The forge with the reads a round makes once retried across a connection failure: the newest pull request ruling
 * reads, the pull request's rulings and body and the loop history. Writes, polled reads and reads whose callers already take a default on failure are left as they are.
 */
export function retryingForge(
  forge: EngineForge,
  sleep?: (ms: number) => void,
  resolvePublicationHead?: EngineForge['resolveHead']
): EngineForge {
  return {
    ...forge,
    fetchNewestRulingOrdinal: (prNumber) =>
      retryForgeRead(() => forge.fetchNewestRulingOrdinal(prNumber), sleep, 'fetchNewestRulingOrdinal'),
    ...(forge.fetchNewestScopeRulingOrdinal === undefined
      ? {}
      : {
          fetchNewestScopeRulingOrdinal: (prNumber: number) =>
            retryForgeRead(
              () => (forge.fetchNewestScopeRulingOrdinal as typeof fetchNewestScopeRulingOrdinal)(prNumber),
              sleep,
              'fetchNewestScopeRulingOrdinal'
            )
        }),
    fetchRulings: (...args) => retryForgeRead(() => forge.fetchRulings(...args), sleep, 'fetchRulings'),
    prBody: (...args) => retryForgeRead(() => forge.prBody(...args), sleep, 'prBody'),
    fetchLoopHistory: (...args) =>
      retryTrackerRead(async () => forge.fetchLoopHistory(...args), sleep, 'fetchLoopHistory'),
    // The round's remaining reads. This wrapper is their one budget owner: a caller that polls one of them reads it
    // through here once per poll and never retries a connection failure itself, so bounds never multiply.
    findOpenPrForBranch: (...args) =>
      retryForgeRead(() => forge.findOpenPrForBranch(...args), sleep, 'findOpenPrForBranch'),
    fetchCiConclusion: (...args) => retryForgeRead(() => forge.fetchCiConclusion(...args), sleep, 'fetchCiConclusion'),
    fetchSettledCiConclusion: (...args) =>
      retryForgeRead(() => forge.fetchSettledCiConclusion(...args), sleep, 'fetchSettledCiConclusion'),
    resolveHead: (...args) =>
      retryForgeRead(() => (resolvePublicationHead ?? forge.resolveHead)(...args), sleep, 'resolveHead'),
    resolveParentBranch: (...args) =>
      retryForgeRead(() => forge.resolveParentBranch(...args), sleep, 'resolveParentBranch'),
    pullRequestView: (...args) => retryForgeRead(() => forge.pullRequestView(...args), sleep, 'pullRequestView'),
    fetchFailingCheckRuns: (...args) =>
      retryForgeRead(() => forge.fetchFailingCheckRuns(...args), sleep, 'fetchFailingCheckRuns'),
    fetchFailedCheckWorkflowRunIds: (...args) =>
      retryForgeRead(() => forge.fetchFailedCheckWorkflowRunIds(...args), sleep, 'fetchFailedCheckWorkflowRunIds'),
    fetchMergeableState: (...args) =>
      retryForgeRead(() => forge.fetchMergeableState(...args), sleep, 'fetchMergeableState')
  }
}

/**
 * The branch's head on the remote: `null` only when the forge answered that the branch has no head there. A read that
 * failed — its retry bound spent, or refused — throws, so an unknown head is never taken for an absent branch.
 */
export function remoteHeadOf(forge: Pick<EngineForge, 'resolveHead'>, branch: string): string | null {
  try {
    return forge.resolveHead(branch)
  } catch (err) {
    if (err instanceof RemoteBranchAbsentError) return null
    throw err
  }
}

/**
 * The host an address names, never its user name or token: a URL's host name, or the host of git's `[user@]host:path`
 * form. `null` for a local path, which reaches no host.
 */
function hostOfRemote(remoteUrl: string): string | null {
  if (remoteUrl.includes('://')) return URL.canParse(remoteUrl) ? new URL(remoteUrl).hostname || null : null
  // Two characters at least, so a drive letter stays a local path.
  return /^(?:[^@/:]+@)?([^/:@]{2,}):/.exec(remoteUrl)?.[1] ?? null
}

/** Read one full ref from the controller's URL, outside the worker's Git configuration. */
export function readPublicationRef(
  remoteUrl: string,
  branch: string,
  git?: { gitDir: string; env: NodeJS.ProcessEnv },
  timeoutMs = 30_000
): string {
  const ref = `refs/heads/${branch}`
  let output: string
  try {
    output = execFileSync(
      'git',
      [...(git ? [`--git-dir=${git.gitDir}`] : []), 'ls-remote', '--refs', '--', remoteUrl, ref],
      {
        cwd: tmpdir(),
        env: { ...(git?.env ?? process.env), GIT_TERMINAL_PROMPT: '0' },
        encoding: 'utf8',
        timeout: timeoutMs,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
  } catch (err) {
    const host = hostOfRemote(remoteUrl)
    if ((err as { code?: unknown }).code !== 'ETIMEDOUT' || host === null) throw err
    // A stopped git names only the program, so the host is named here, where the address is known: the connection rule
    // reads it. The original error stays off the `cause` chain, since its arguments hold the whole address.
    throw Object.assign(new Error(`no answer from ${host} within ${timeoutMs / 1000}s while reading ${ref}`), {
      code: 'ETIMEDOUT',
      host
    })
  }
  const result = output.trim()
  const rows = result === '' ? [] : result.split('\n').map((line) => line.split('\t'))
  if (rows.some(([head, name, ...extra]) => !head || !name?.startsWith('refs/') || extra.length !== 0))
    throw new Error(`invalid remote response for ${ref} on the controller repository`)
  const exact = rows.filter((row) => row[1] === ref)
  if (exact.length === 0) throw new RemoteBranchAbsentError(`${ref} is absent from the controller repository`)
  const [head] = exact[0]!
  if (exact.length !== 1 || !head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head))
    throw new Error(`invalid remote response for ${ref} on the controller repository`)
  return head
}

export const liveForge: EngineForge = {
  // The Engine reads the forge strictly: a failed call throws to the retry wrapper and the stop, and never reads as
  // no pull request, a pending CI, an empty failing list or an absent run.
  findOpenPrForBranch: findOpenPrForBranchStrict,
  fetchNewestRulingOrdinal,
  fetchNewestScopeRulingOrdinal,
  fetchCiConclusion: (head) => fetchCiConclusion(head, { strict: true }),
  fetchSettledCiConclusion: (head) => fetchSettledCiConclusion(head, { strict: true }),
  fetchRulings,
  fetchLoopHistory,
  resolveHead,
  resolveParentBranch,
  resolveDeveloperDoctrineText,
  prBody: (prNumber) => sh('gh', ['pr', 'view', String(prNumber), '--json', 'body', '-q', '.body']),
  checkTaskDispatchReadiness,
  createTaskWorktree,
  pullRequestView: ghPullRequestView,
  publishRound,
  fetchFailingCheckRuns: (head) => fetchFailingCheckRuns(head, { strict: true }),
  fetchFailedCheckWorkflowRunIds: (head) => fetchFailedCheckWorkflowRunIds(head, { strict: true }),
  rerunFailedWorkflowJobs,
  fetchMergeableState,
  fetchConflictingFiles,
  postMarkedComment: postMarkedPullRequestComment,
  refreshPrEvidence: defaultRefreshPrEvidence
}

/**
 * Loads the run's process and names, in the run's arguments, the flow it loaded. A run that names no flow takes the
 * process's default, and every later "which flow is this run?" question reads `args.flow`, so it must say what was
 * loaded: an empty `args.flow` on a run whose default is v2 would answer v1, and the reviewers of a run with no
 * pull request yet would get an empty pull request body instead of the one the Developer staged.
 */
export function withLoadedFlow<T extends { flow?: string }>(
  args: T,
  processFolder: string
): { args: T & { flow: string }; loaded: LoadedProcess } {
  const loaded = loadProcess(processFolder, args.flow ? { flow: args.flow } : {})
  return { args: { ...args, flow: loaded.flowKey }, loaded }
}

/** Mid-run repair reuses dispatch's rules and Issue gate, then appends a frozen brief version. */
export function livePlanRepairDeps(
  task: number,
  branch: string,
  root: string,
  tracker: EngineTracker
): Omit<MidRunPlanRepairDeps, 'record'> {
  return {
    read: async () => {
      const freshness = fastForwardToRemoteIfSafe(root)
      if (freshness.kind === 'refused') throw new Error(freshness.reason)
      const issue = await tracker.fetchIssue(task)
      const frozen = resolveNewestFrozenBrief(await tracker.fetchIssueComments(task), principalAllowlist())
      if (!frozen) throw new Error(`Issue #${task} has no frozen brief`)
      const objectivesVersion = (await tracker.resolveIssueObjectives(task)).version
      if (objectivesVersion === null) throw new Error(`Issue #${task}'s objectives could not be resolved`)
      return {
        body: issue.body,
        title: issue.title,
        labels: issue.labels,
        brief: frozen.content,
        version: frozen.version,
        url: frozen.url ?? '',
        objectivesVersion
      }
    },
    collect: async (body, state) =>
      (
        await collectTaskIssueErrors(
          body,
          null,
          state.labels,
          'repair_plan',
          task,
          { kind: 'edit', issueRef: String(task) },
          undefined,
          'pull-requests'
        )
      ).errors,
    importers: (body) => readPinnedFileImporters(body, root),
    renames: (body) => readUnchangedRenames(root, boundaryPinnedFiles(body)),
    render: async (body, state) => {
      const pieces = branch.split('/')
      const result =
        pieces.length === 3
          ? await assembleAndRenderBrief(pieces[1]!, pieces[2]!, undefined, body)
          : await assembleAndRenderBriefForIssue(task, { title: state.title, labels: state.labels, body })
      if (!result.ok) throw new Error(`Repair needs a ruling: ${result.missing.join('\n')}`)
      return result.brief
    },
    publish: async (body, brief, state, reasons) => {
      await tracker.updateIssueBody(task, body)
      await tracker.postIssueComment(
        task,
        briefMarkerFor(state.version + 1),
        `Brief hash: ${briefHashOf(brief)}\nSupersedes: ${state.url} — repair_plan: ${reasons.join(' ')}\n${brief}`
      )
    }
  }
}

class StartupIssueRateLimit extends Error {}

function startupIssueRead<Args extends unknown[], Result>(
  read: (...args: Args) => Result | Promise<Result>
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    try {
      return await read(...args)
    } catch (error) {
      // A failed gh process carries an exit status (`status`, or `code` from a child run without blocking), at the
      // end of the tracker's `cause` chain. Parsing and validation errors carry none and can quote Issue data.
      const failed = rootCause(error) as { status?: unknown; code?: unknown } | null
      const status = typeof failed?.status === 'number' ? failed.status : failed?.code
      if (error instanceof Error && typeof status === 'number' && status !== 0 && isGitHubRateLimitError(error))
        throw new StartupIssueRateLimit(error.message, { cause: error })
      throw error
    }
  }
}

/** The per-task input the actions read: the branch, the Log events' loop and the verdict plumbing. */
export async function liveTaskInput(
  args: EngineArgs,
  repoRoot: string,
  /** Where run files go (`<runtimeDir>/tasks-execution/<task>/…`), never under `repoRoot`. */
  runtimeDir: string,
  loopId: string,
  lookups: {
    fetchTitle?: AsyncTitleRead
    fetchLabels?: (n: number) => string[] | Promise<string[]>
    /** This process is the first of a run: labels that show the blocked label end it before any agent starts. */
    startsRun?: boolean
    /** Replaces the timeline read that says who set the blocked label. */
    fetchLabeledEvents?: TaskHoldReaders['labeledEvents']
    /** Replaces the one Issue read that gives the run its task facts. */
    fetchStart?: (n: number) => ReturnType<IssueStartRead> | Promise<ReturnType<IssueStartRead>>
    policy?: typeof reviewPolicyForLoop
    /** Replaces the read of the trusted default-branch config the review policy resolves from; absent reads it live. */
    loadTrustedConfig?: () => VinayaConfig | null
    /** Replaces every forge read and write, for a run that must not reach the forge; absent means the live forge. */
    forge?: EngineForge
    /** Replaces every read and write of the task; absent means the repository's tracker. */
    tracker?: EngineTracker
    resolvePublicationHead?: EngineForge['resolveHead']
    /** Replaces the wait between retries of a forge connection failure, so a test never sleeps. */
    forgeRetrySleep?: (ms: number) => void
    /** Replaces the read of the regions the task's dismiss-finding rulings name. */
    fetchDismissedRegions?: (
      task: number,
      prNumber: number | null
    ) => ReturnType<typeof fetchDismissedRegions> | RulingDismissedRegion[]
    /** Replaces the role doctrine resolver the reviewer prompts take their doctrine from. */
    resolveReviewerDoctrine?: (role: 'reviewer' | 'security') => Promise<string | null>
    /** Replaces the functions the security scan, live check and deferred-findings Issue call, for a run that must not reach them. */
    completion?: Partial<BoundFunctions>
    /** Replaces the read of the required secret-scan check's result for a head, for a run that must not reach the forge. */
    readSecretScan?: (pr: number, branch: string, head: string, registered?: () => boolean) => SecretScanResult
    /** Replaces the read of whether the default branch's configuration registers the secret scan. */
    secretScanRegistered?: () => boolean
    /** Replaces the wait between reads of a pending secret scan, so a test never sleeps. */
    secretScanSleep?: (ms: number) => void
    /** The repository (`owner/repo`) the round's manifest record names. */
    repository?: string
    /** The driver-built address the default branch's tip is read from; absent, the local `origin/main` ref is the base. */
    defaultBranchUrl?: string
    /** Where the CLI the checks run from lives; defaults to `repoRoot`, which is the install when Vinaya runs on itself. */
    cliRoot?: string
    /** The check program the gates run; takes precedence over `cliRoot`. The live runner names the program table's file, which differs from the task's repository when Vinaya is adopted elsewhere. */
    checkProgram?: string
    /** Complete repair seam: tests replacing it never fall through to a live forge operation. */
    planRepair?: Omit<MidRunPlanRepairDeps, 'record'>
    reviewSources?: Partial<
      Pick<VinayaReviewInputDeps, 'judgedHead' | 'readHead' | 'baseOf' | 'brief' | 'prBody' | 'diff' | 'priorFindings'>
    >
  } = {}
): Promise<
  TaskInput & {
    stageReviewInput: (round: number) => Promise<VinayaStagedReviewInput | null>
    repairPlan: NonNullable<DevToolContext['repairPlan']>
  }
> {
  const forge: EngineForge = retryingForge(
    lookups.forge ?? liveForge,
    lookups.forgeRetrySleep,
    lookups.resolvePublicationHead
  )
  const tracker = retryingTracker(lookups.tracker ?? engineTracker(), lookups.forgeRetrySleep)
  // The default branch's name is asked of the remote once per run; its head is still read fresh at each use.
  const parentBranch = parentBranchOncePerRun(forge.resolveParentBranch)
  // Tranche tasks live on `task/<tranche>/<n>`, backlog tasks on `task/issue-<n>`.
  // The same Issue read hands back the task's title, which `loop_started` records; absent when no title was read.
  // The same read gives the task's tracker facts, which `loop_started` records as they were at the run's start.
  // A caller that replaces the title read replaces this one too, unless it supplies its own.
  const startRead = lookups.fetchStart ?? (lookups.fetchTitle === undefined ? tracker.fetchIssueStart : undefined)
  const read = startRead === undefined ? undefined : await readIssueStartWithLabels(args.task, startRead)
  const { title: startTitle, ...taskStart } = read?.start ?? {}
  // The branch comes from the labels and title that one read gave; a failed read falls back to the labels read, and
  // the best-effort title read for a backlog task is not repeated after it.
  const branchLookups = branchLookupsAfterStart(
    read,
    startupIssueRead(lookups.fetchTitle ?? tracker.fetchIssueTitle),
    startupIssueRead(lookups.fetchLabels ?? tracker.fetchIssueLabels)
  )
  const { branch, title: derivedTitle } = await developerBranchAndTitleFor(
    args.task,
    branchLookups.fetchTitle,
    async (n) => {
      const labels = await branchLookups.fetchLabels(n)
      const hold = lookups.startsRun ? await taskHoldFromLabels(n, labels, lookups.fetchLabeledEvents) : null
      if (hold !== null) throw new Error(`run-engine: ${taskHoldRefusalText(n, hold)}`)
      return labels
    }
  )
  const taskTitle = derivedTitle ?? startTitle
  const titled = {
    ...(taskTitle ? { title: taskTitle } : {}),
    ...(Object.keys(taskStart).length === 0 ? {} : { taskStart })
  }
  const worktreePath = join(repoRoot, '.worktrees', branch)
  const repairPath = join(taskControlDir(runtimeDir, args.task), 'plan-repairs.json')
  const readRepairs = (): ToolPlanRepair[] => {
    try {
      const value: unknown = JSON.parse(readFileSync(repairPath, 'utf8'))
      return Array.isArray(value) &&
        value.every(
          (r) =>
            r?.tool === 'repair_plan' &&
            typeof r.beforeHash === 'string' &&
            typeof r.afterHash === 'string' &&
            typeof r.objectivesVersion === 'string'
        )
        ? value
        : []
    } catch {
      return []
    }
  }
  const repairDeps: MidRunPlanRepairDeps = {
    ...(lookups.planRepair ?? livePlanRepairDeps(args.task, branch, repoRoot, tracker)),
    record: (repair) => {
      mkdirSync(taskControlDir(runtimeDir, args.task), { recursive: true })
      writeFileSync(`${repairPath}.tmp`, JSON.stringify([...readRepairs(), repair]))
      renameSync(`${repairPath}.tmp`, repairPath)
    }
  }
  // The policy is read when first needed, never when this input is built: an unreadable policy pauses through the
  // handoff (the prepare-run step reports it) instead of throwing before the run starts.
  let readPolicy: ReturnType<typeof reviewPolicyForLoop> | null = null
  const policyNow = (): ReturnType<typeof reviewPolicyForLoop> => {
    if (readPolicy === null) {
      const trusted = lookups.loadTrustedConfig ?? loadTrustAnchorConfigOrThrow
      readPolicy = (lookups.policy ?? reviewPolicyForLoop)(trusted)
    }
    return readPolicy
  }
  let loopState: LoopState | null = null
  // Each role's latest launch's tokens, recorded by the runner when the launch ends.
  const launchUsage = new Map<HeldVerdictRole | 'developer', { input: number; output: number } | null>()
  const usageOf = (role: HeldVerdictRole | 'developer') => launchUsage.get(role) ?? null
  // The review round advances when a revision handoff reads the verdicts it answers.
  let round = 1
  // The one base calculation the reviewers' diff and the manifest of a head both take, so a verdict's echoed base is
  // the commit its diff started from.
  // The fallback line is written once per head: the stager and the manifest both ask for the same head's base.
  const fallbackLogged = new Set<string>()
  const reviewBase = (head: string): string =>
    reviewBaseOf({
      worktreePath,
      head,
      remoteUrl: lookups.defaultBranchUrl ?? null,
      warn: (line) => {
        if (fallbackLogged.has(head)) return
        fallbackLogged.add(head)
        process.stderr.write(`${line}\n`)
      }
    })
  const manifestAt = async (headSha: string): Promise<ReviewInputManifest> => {
    const pr = forge.findOpenPrForBranch(branch)
    let baseSha: string | null = null
    try {
      baseSha = reviewBase(headSha)
    } catch {
      baseSha = null
    }
    return buildReviewInputManifest({
      headSha,
      baseSha,
      briefContent: await tracker.fetchFrozenBrief(args.task),
      objectivesVersion: (await tracker.resolveIssueObjectives(args.task)).version,
      // The ruling input a review binds to is the newest SCOPE ruling: an operational ruling resumes the run
      // without voiding an approval (the event signal is `fetchNewestRulingOrdinal`, read where a pause resumes).
      rulingOrdinal: pr ? (forge.fetchNewestScopeRulingOrdinal ?? forge.fetchNewestRulingOrdinal)(pr.number) : 0,
      policy: policyNow()
    })
  }
  const judgedHead = (): string => {
    const head = readWorktreeHead(worktreePath)
    if (head === null) throw new Error(`could not read the head of ${worktreePath}`)
    return head
  }
  // One snapshot of the review inputs per dispatch of a round's reviewers: every reviewer prompt, held verdict and
  // publication of the round reads it, so a head or a ruling that moves after it is taken never reaches them.
  const reviewInputs = async (reviewRound: number): Promise<ReviewRoundInputs> => {
    const manifest = await manifestAt(judgedHead())
    const resolved = await tracker.resolveIssueObjectives(args.task)
    const pr = forge.findOpenPrForBranch(branch)
    // Best-effort: a record that cannot be written never costs the round.
    persistManifestRecord(runtimeDir, args.task, manifest, {
      repository: lookups.repository ?? 'unknown',
      pr: pr?.number ?? 0,
      branch,
      round: reviewRound,
      recordedAt: new Date().toISOString()
    })
    return {
      manifest,
      objectives: resolved.objectives.map((objective) => ({ id: objective.id, text: objective.text })),
      objectivesText: resolved.text
    }
  }
  // The regions the Principal's dismiss-finding rulings name, read fresh at each use so a ruling posted between rounds
  // takes effect from the next verdict. A failed read dismisses nothing: every finding keeps its own classification.
  const dismissedRegions = async (): Promise<RulingDismissedRegion[]> => {
    // The pull request's rulings are read only from the live forge. A run given its own forge and no tracker reads no
    // dismissal unless it supplies the read.
    const live = async (task: number, pr: number | null): Promise<RulingDismissedRegion[]> => {
      const regions = await tracker.fetchDismissedRegions(task)
      return pr === null || lookups.forge !== undefined ? regions : [...regions, ...fetchPrDismissedRegions(pr)]
    }
    const read =
      lookups.fetchDismissedRegions ?? (lookups.forge === undefined || lookups.tracker !== undefined ? live : undefined)
    if (read === undefined) return []
    try {
      return await read(args.task, forge.findOpenPrForBranch(branch)?.number ?? null)
    } catch {
      return []
    }
  }
  // Whether the repository registers a secret scan, read once for each review of a head: its security prompt and its
  // verdict take the same answer. A run given its own forge reads no configuration and demands the scan, unless it
  // supplies the read.
  const readScanRegistered =
    lookups.secretScanRegistered ?? (lookups.forge === undefined ? () => secretScanRegistered() : () => true)
  const scanRegistrations = new Map<string, () => boolean>()
  const scanRegisteredAt = (head: string): (() => boolean) => {
    const key = `${round}:${head}`
    const known = scanRegistrations.get(key) ?? secretScanRegistration(readScanRegistered)
    scanRegistrations.set(key, known)
    return known
  }
  const buildVerdict = async (
    role: HeldVerdictRole,
    review: ReviewResult,
    inputs: ReviewRoundInputs,
    sessionId?: string
  ) => {
    const regions = await dismissedRegions()
    return buildVerdictFromReview(
      role,
      review,
      args.agent === 'claude' ? 'claude' : 'codex',
      args.task,
      {
        exitCode: 0,
        durationMs: 0,
        usage: usageOf(role),
        ...(sessionId === undefined ? {} : { resumeId: sessionId })
      } as never,
      inputs.manifest,
      policyNow(),
      inputs.objectives,
      regions.length > 0 ? { dismissed: makeDismissedPredicate(regions) } : {},
      // A clean secrets claim that cites no scan result is decided from the scan on the judged head. Version 2 reviews
      // before any pull request exists, where the scan has not run by design. A repository that registers no scan is
      // settled first, so neither case is stated of it.
      role === 'security'
        ? {
            registered: scanRegisteredAt(inputs.manifest.headSha),
            read: () => {
              const open = forge.findOpenPrForBranch(branch)
              return open === null
                ? { status: 'absent' }
                : (lookups.readSecretScan ?? readSecretScan)(
                    open.number,
                    branch,
                    inputs.manifest.headSha,
                    scanRegisteredAt(inputs.manifest.headSha)
                  )
            },
            notRunYet: args.flow === 'v2' && forge.findOpenPrForBranch(branch) === null,
            ...(lookups.secretScanSleep ? { sleep: lookups.secretScanSleep } : {})
          }
        : null
    )
  }
  // One staged review input per round: a copy of the task head plus the brief, PR body, diff and prior findings.
  const reviewInput = createVinayaReviewInputStager({
    root: runtimeDir,
    task: args.task,
    worktreePath,
    judgedHead,
    readHead: readWorktreeHead,
    baseOf: reviewBase,
    brief: () => tracker.fetchFrozenBrief(args.task),
    prBody: () => {
      const pr = forge.findOpenPrForBranch(branch)
      // The summary above the report is for the person who merges: a reviewer is handed the report alone.
      if (pr) return reportOf(forge.prBody(pr.number))
      // Version 2 opens no pull request before approval: the reviewers read the body the Developer staged.
      return args.flow === 'v2'
        ? reportOf(stagedPullRequestStore(runDirectory(runtimeDir, args.task)).read()?.body ?? '')
        : ''
    },
    diff: (base, head) => readReviewDiff(base, head, worktreePath),
    ...lookups.reviewSources
  })
  const reviewerDirectories: Record<HeldVerdictRole, string | null> = { reviewer: null, security: null }
  // The run's open finding identities, read from the newest checkpointed loop state, so both seats stage the same rows
  // and a restarted driver stages the rows the run had recorded. Only the Engine's version 2 issues identities.
  const openFindingsOf = (results: Readonly<Record<string, StepNodeResult>>) =>
    args.flow === 'v2' ? openFindingRows((latestRecord(results)?.state ?? loopState)?.findingLedger) : []
  const reviewerPrompt = async (
    role: HeldVerdictRole,
    results: Readonly<Record<string, StepNodeResult>>
  ): Promise<string> => {
    const attempt = recordedDispatch(results)?.attempt ?? 1
    // A proven repair that changed the pull request's own patch is reviewed by its interdiff against the approvals.
    const repair = args.flow === 'v2' ? repairReviewOf(results) : null
    const staged = await reviewInput.stageAttempt(round, role, attempt, repair, openFindingsOf(results))
    reviewerDirectories[role] = staged?.dir ?? null
    // The role's doctrine, resolved as the standalone loop resolves it; a failed resolution renders none.
    let doctrine: string | null = null
    try {
      doctrine = await (lookups.resolveReviewerDoctrine ?? resolveRoleDoctrineText)(role)
    } catch {
      doctrine = null
    }
    // The round's snapshot binds the prompt; a prompt rendered with no recorded dispatch reads the inputs as they stand.
    const dispatched = recordedDispatch(results)?.inputs ?? null
    const objectives = dispatched ?? null
    const live = objectives === null ? await tracker.resolveIssueObjectives(args.task) : null
    const reviewedManifest = dispatched?.manifest ?? (await manifestAt(judgedHead()))
    const facts: ReviewerPromptFacts = {
      objectives: dispatched?.objectivesText ?? live?.text ?? '',
      resolvedObjectives: dispatched?.objectives ?? live?.objectives ?? [],
      // As the standalone loop's review round: the Issue's rulings after the brief then the pull request's,
      // and the forge's CI conclusion for the judged head (`fetchCiConclusion`).
      rulings: await reviewerRulings({
        task: args.task,
        prNumber: forge.findOpenPrForBranch(branch)?.number ?? null,
        fetchIssueRulingsAfterBrief: tracker.fetchIssueRulingsAfterBrief,
        fetchRulings: forge.fetchRulings
      }),
      dismissedRegions: await dismissedRegions(),
      // Version 2 reviews locally before any pull request (and so any CI) exists: CI has not run, by design.
      ciConclusion:
        args.flow === 'v2' && forge.findOpenPrForBranch(branch) === null
          ? 'not_run'
          : forge.fetchCiConclusion(judgedHead()),
      revision: await tracker.fetchSourceRevision(args.task),
      manifest: reviewedManifest,
      policy: policyNow(),
      // The scan outcome reaches the security prompt only.
      ...(role === 'security' ? { configScan: recordedScanOutcome(results) } : {}),
      // The secret scan is stated to the security reviewer only where there is none; where there is one, the
      // reviewer judges it from the CI line.
      ...(role === 'security' && !scanRegisteredAt(reviewedManifest.headSha)()
        ? { secretScanResult: 'unregistered' as const }
        : {})
    }
    const judgedRepair = repair !== null && repair.head === judgedHead() ? repair : null
    // This round's own small run, when it went before the reviewers: they are told its result, for its head only.
    const beforeReview = readPreReviewTests(runtimeDir, args.task)
    const prompt = renderVinayaReviewerPrompt(
      role,
      facts,
      staged,
      doctrine,
      judgedRepair,
      // The accepted turn's assumptions for exactly this round and judged head, for both reviewers.
      args.flow === 'v2' ? acceptedAssumptionsFor(results, round, reviewedManifest.headSha) : [],
      // The contests the accepted turn reported for this exact judged head, only to the seat that raised the finding.
      args.flow === 'v2'
        ? acceptedContestsFor(results, round, reviewedManifest.headSha).filter((contest) => contest.role === role)
        : []
    )
    return beforeReview !== null && beforeReview.head === reviewedManifest.headSha
      ? `${prompt}\n\n${beforeReview.section}`
      : prompt
  }
  return {
    reviewerPrompt,
    reviewerWorkingDirectory: (role) => reviewerDirectories[role],
    candidateDir: async (results) =>
      (await reviewInput.stage(round, args.flow === 'v2' ? repairReviewOf(results) : null, openFindingsOf(results)))
        ?.dir ?? null,
    frozenBrief: () => tracker.fetchFrozenBrief(args.task),
    stageReviewInput: (n) => reviewInput.stage(n),
    runtimeDir,
    checkProgram: lookups.checkProgram ?? programSourceIn(lookups.cliRoot ?? repoRoot, 'check'),
    branch,
    issueNumber: args.task,
    worktreePath,
    // Engine flow v2 asks every completed turn for its assumptions; older flows and checkpoints do not.
    developerContext: {
      knownFindingIds: [],
      requiredSources: [],
      requireAssumptions: args.flow === 'v2',
      allowContests: args.flow === 'v2'
    },
    // A contest's cited code is read from the commit itself, never from the live worktree the Developer keeps changing.
    readCandidateFile: (head, file) => {
      try {
        return execFileSync('git', ['show', `${head}:${file}`], {
          cwd: worktreePath,
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'ignore']
        })
      } catch {
        return null
      }
    },
    bound: {
      checkTaskDispatchReadiness: forge.checkTaskDispatchReadiness,
      createTaskWorktree: forge.createTaskWorktree,
      fetchSourceRevision: tracker.fetchSourceRevision,
      pullRequestView: forge.pullRequestView,
      findOpenPrForBranch: forge.findOpenPrForBranch,
      publishRound: forge.publishRound,
      fetchPrBody: forge.prBody,
      fetchCiConclusion: forge.fetchCiConclusion,
      fetchSettledCiConclusion: forge.fetchSettledCiConclusion,
      fetchFailingCheckRuns: forge.fetchFailingCheckRuns,
      resolveParentHead: () => forge.resolveHead(parentBranch()),
      fetchParentFailingCheckRuns: forge.fetchFailingCheckRuns,
      fetchParentCiConclusion: forge.fetchCiConclusion,
      fetchFailedCheckWorkflowRunIds: forge.fetchFailedCheckWorkflowRunIds,
      rerunFailedWorkflowJobs: forge.rerunFailedWorkflowJobs,
      fetchMergeableState: forge.fetchMergeableState,
      fetchConflictingFiles: forge.fetchConflictingFiles,
      postMarkedComment: forge.postMarkedComment,
      refreshPrEvidence: forge.refreshPrEvidence,
      ...lookups.completion
    },
    get loopState(): LoopState {
      if (loopState !== null) return loopState
      // The Log's role names and models, exactly as the standalone loop records them in `loop_started`.
      const loopRoles: Pick<LoopConfig, 'reviewers' | 'models'> = {
        reviewers: ['code-reviewer', 'security'],
        // A seat whose model is not known has no key; the agent name is never a model.
        models: args.model === undefined ? {} : { developer: args.model }
      }
      // Engine flow v2 spends its finding and progress budgets on reviewed candidates; the other flows do not.
      const reviewedBudgets: Pick<LoopConfig, 'reviewedBudgets'> =
        args.flow === 'v2' ? { reviewedBudgets: { ...V2_REVIEWED_BUDGETS } } : {}
      // Recovery reads this before the Flow starts. An unreadable policy must not throw here: the state is built from
      // the default caps and kept so later writes are not lost,
      // and prepare-run then pauses on the policy with its own detail.
      let policy: ReturnType<typeof reviewPolicyForLoop>
      try {
        policy = policyNow()
      } catch {
        loopState = initialLoopState({
          loopId,
          task: args.task,
          ...titled,
          ...loopRoles,
          maxRounds: DEFAULT_REVIEW_POLICY.maxRounds,
          maxTaskMinutes: DEFAULT_REVIEW_POLICY.maxTaskMinutes,
          ...reviewedBudgets
        })
        return loopState
      }
      const config: LoopConfig = {
        loopId,
        task: args.task,
        ...titled,
        ...loopRoles,
        maxRounds: policy.maxRounds,
        maxTaskMinutes: policy.maxTaskMinutes,
        ...reviewedBudgets
      }
      loopState = initialLoopState(config)
      return loopState
    },
    set loopState(next: LoopState) {
      loopState = next
    },
    repoRoot,
    reviewPolicy: policyNow,
    prepareSources: async () => {
      const brief = await tracker.fetchFrozenBrief(args.task)
      const headSha = readWorktreeHead(worktreePath) ?? sh('git', ['rev-parse', 'origin/main'], repoRoot)
      return prepareSources({
        brief,
        round,
        base: extractSourceRevision(brief) ?? headSha,
        storeDir: developerSourceStoreDir(runtimeDir, args.task),
        deps: realSourceProviderDeps(worktreePath)
      })
    },
    // Read when a pause is raised. A failed Issue read propagates: recording a ruling baseline of zero would
    // let any earlier ruling authenticate this pause's resume, so no escalation record is written instead.
    inputVersions: async () => {
      const pr = forge.findOpenPrForBranch(branch)
      let objectivesVersion: string | null = null
      try {
        objectivesVersion = (await tracker.resolveIssueObjectives(args.task)).version
      } catch {}
      return {
        briefHash: briefHashOf(await tracker.fetchFrozenBrief(args.task)),
        objectivesVersion,
        rulingOrdinal: pr
          ? forge.fetchNewestRulingOrdinal(pr.number)
          : await tracker.fetchNewestIssueRulingOrdinal(args.task),
        // An unreadable policy has no digest; the pause that reports it still records the rest.
        policyDigest: (() => {
          try {
            return policyDigestOf(policyNow())
          } catch {
            return 'unknown'
          }
        })()
      }
    },
    reviewRound: () => round,
    repairPlan: () => repairDeveloperPlan(repairDeps),
    isToolBriefRepair: (before, current) => toolPlanRepairCovers(readRepairs(), before, current),
    // A re-run numbers its first round after the rounds the forge already holds; never backwards.
    seedRound: (next) => {
      round = Math.max(round, next)
    },
    currentManifest: async () => {
      try {
        return await manifestAt(judgedHead())
      } catch {
        return null
      }
    },
    objectivesEdit: async () => {
      const { edit } = await tracker.resolveIssueObjectives(args.task)
      return edit ? describeObjectivesEdit(args.task, edit) : null
    },
    reviewInputs,
    usageOf,
    recordUsage: (role, usage) => {
      launchUsage.set(role, usage)
    },
    buildVerdict,
    verdicts: (results) => {
      const verdicts = recordedVerdicts(results)
      round += 1
      // A new round starts from an empty git read memo.
      clearGitReadMemo('round start')
      return verdicts
    },
    remoteHead: () => remoteHeadOf(forge, branch),
    readUnpushedWork: () => readUnpushedWorkDetail(worktreePath),
    publish: async ({ manifest, rounds, ...at }) => ({
      task: args.task,
      ...at,
      journal: { rounds },
      policy: policyNow(),
      // The round's snapshot; a held verdict published with no recorded dispatch is bound to the head it judged.
      manifest: manifest ?? (await manifestAt(at.expectedHead))
    })
  }
}

/** Where the Developer's required sources are stored for `task`: under the runtime directory, never the repository. */
export const developerSourceStoreDir = (runtimeDir: string, task: number): string => sourceStoreDir(runtimeDir, task)

/** The rulings record of the task's Developer turns, kept beside its sources so a new process reads it too. */
type DeveloperRulings = {
  /** The rulings a Developer turn that ended with a result held. */
  given: string[]
  /** The rulings the newest finished prompt holds; they are given once that turn's result arrives. */
  held: string[]
}

const developerRulingsPath = (runtimeDir: string, task: number): string =>
  join(developerSourceStoreDir(runtimeDir, task), 'developer-rulings.json')

/** A record that is absent or cannot be read counts as nothing given. */
function readDeveloperRulings(runtimeDir: string, task: number): DeveloperRulings {
  const keys = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
  try {
    const record = JSON.parse(readFileSync(developerRulingsPath(runtimeDir, task), 'utf8')) as Record<string, unknown>
    return { given: keys(record.given), held: keys(record.held) }
  } catch {
    return { given: [], held: [] }
  }
}

function writeDeveloperRulings(runtimeDir: string, task: number, record: DeveloperRulings): void {
  const path = developerRulingsPath(runtimeDir, task)
  try {
    mkdirSync(developerSourceStoreDir(runtimeDir, task), { recursive: true })
    // Replaced whole, so a process that dies while writing leaves the earlier record.
    writeFileSync(`${path}.next`, `${JSON.stringify(record)}\n`)
    renameSync(`${path}.next`, path)
  } catch {
    // An earlier prompt's held list must not outlive this one: without a record the rulings are shown again.
    try {
      rmSync(path, { force: true })
    } catch {}
  }
}

/** Replaces the held list with the rulings the finished prompt holds; a prompt that never runs gives nothing. */
function holdDeveloperRulings(runtimeDir: string, task: number, held: string[]): void {
  writeDeveloperRulings(runtimeDir, task, { given: readDeveloperRulings(runtimeDir, task).given, held })
}

/** The Developer turn ended with a result: what its own prompt held is now given. */
function giveHeldDeveloperRulings(runtimeDir: string, task: number): void {
  const { given, held } = readDeveloperRulings(runtimeDir, task)
  if (held.length === 0) return
  writeDeveloperRulings(runtimeDir, task, { given: [...new Set([...given, ...held])], held: [] })
}

/** The Developer's prompt facts as the review loop reads them for the same Issue, read when its step starts. */
export function liveDeveloperFacts(input: {
  /** A complete forge replacing the live one; absent means the live forge. */
  forge?: EngineForge
  /** Replaces every read of the task; absent means the repository's tracker. */
  tracker?: EngineTracker
  /** Flow v2's controller-bound ref also supplies the ahead count after URL-based pushes. */
  resolvePublicationHead?: EngineForge['resolveHead']
  /** Replaces the wait between retries of a forge connection failure, so a test never sleeps. */
  forgeRetrySleep?: (ms: number) => void
  policy?: typeof reviewPolicyForLoop
  task: number
  repoRoot: string
  runtimeDir: string
  branch: string
  worktreePath: string
  round: () => number
  /** The refusal the Developer's last publication met, read each time the step starts. */
  lastPushRefusal?: () => string | null
}): () => Promise<DeveloperPromptFacts> {
  const { task, repoRoot, runtimeDir, branch, worktreePath } = input
  const forge: EngineForge = retryingForge(
    input.forge ?? liveForge,
    input.forgeRetrySleep,
    input.resolvePublicationHead
  )
  const tracker = retryingTracker(input.tracker ?? engineTracker(), input.forgeRetrySleep)
  // Decided once for the run, from the repository it is for: the form the frozen brief names.
  const cliInvocation = briefCliInvocation(detectVendoredVinaya(repoRoot), repoRoot)
  return async () => {
    const policy = (input.policy ?? reviewPolicyForLoop)()
    const brief = await tracker.fetchFrozenBrief(task)
    const headSha = readWorktreeHead(worktreePath) ?? sh('git', ['rev-parse', 'origin/main'], repoRoot)
    let baseSha: string
    try {
      baseSha = sh('git', ['merge-base', 'origin/main', headSha], worktreePath)
    } catch {
      baseSha = sh('git', ['rev-parse', 'origin/main'], repoRoot)
    }
    const pr = forge.findOpenPrForBranch(branch)
    const rulings = pr ? forge.fetchRulings(pr.number) : await tracker.fetchIssueRulingsAfterBrief(task)
    const round = input.round()
    const storeDir = developerSourceStoreDir(runtimeDir, task)
    const prepared = await prepareSources({
      brief,
      round,
      base: extractSourceRevision(brief) ?? headSha,
      storeDir,
      deps: realSourceProviderDeps(worktreePath)
    })
    if (prepared.unavailable.length > 0) throw new RequiredSourcesUnavailable(prepared.unavailable)
    for (const receipt of injectedDeliveryReceipts(prepared.manifest, new Date().toISOString()))
      appendSourceDeliveryReceipt(sourceReceiptsPath(storeDir), receipt)
    // The hash of the brief this turn hands the Developer is kept beside the sources, so the next turn, even in a
    // restarted process, can tell a superseded brief from an unchanged one.
    const deliveredBriefPath = join(storeDir, 'delivered-brief-hash')
    let deliveredBriefHash: string | null = null
    try {
      deliveredBriefHash = existsSync(deliveredBriefPath)
        ? readFileSync(deliveredBriefPath, 'utf8').trim() || null
        : null
      mkdirSync(storeDir, { recursive: true })
      writeFileSync(deliveredBriefPath, `${briefHashOf(brief)}\n`)
    } catch {
      // No record means no comparison: the turn gets the delta packet as before.
    }
    const remoteHead = remoteHeadOf(forge, branch)
    const scratch = grantVariables(worktreePath, runDirectory(runtimeDir, task), repoRoot).SCRATCH as string
    return {
      brief,
      cliInvocation,
      scratch,
      // The agent's commands run as this process's children: in a Linux container on a Mac this reads `linux`.
      platform: process.platform,
      commitFormat: readRepoCommitFormat(worktreePath),
      deliveredBriefHash,
      objectives: await tracker.resolveIssueObjectives(task),
      rulings,
      rulingOrdinal: pr ? forge.fetchNewestRulingOrdinal(pr.number) : await tracker.fetchNewestIssueRulingOrdinal(task),
      policy,
      baseSha,
      headSha,
      sources: {
        block: requiredSourcesPromptBlock(prepared.manifest),
        evidence: prepared.manifest.sources.map((source) => ({
          ref: `source:${source.sourceId}`,
          version: source.contentDigest ?? source.snapshotRef ?? 'unavailable'
        }))
      },
      round,
      doctrine: await (async () => {
        try {
          return await forge.resolveDeveloperDoctrineText()
        } catch {
          return null
        }
      })(),
      issueRulings: await (async () => {
        try {
          return await tracker.fetchIssueRulingsAfterBrief(task)
        } catch {
          return []
        }
      })(),
      keptWork: readUnpublishedWork(worktreePath, input.resolvePublicationHead ? remoteHead : undefined),
      lastPushRefusal: input.lastPushRefusal?.() ?? null,
      pullRequest: pr?.number ?? null,
      resume: {
        task,
        branch,
        worktree: worktreePath,
        remoteHead
      },
      heldReview: heldReviewOf(runtimeDir, task, round - 1)
    }
  }
}

/** The worktree's unpublished work, read with the standalone loop's own reader; null when the worktree is gone. */
export function readUnpublishedWork(worktreePath: string, remoteHead?: string | null): UnpushedWork | null {
  if (!existsSync(worktreePath)) return null
  const local = readUnpushedWorkDetail(worktreePath)
  if (remoteHead === undefined) return local
  // A push to a URL does not advance origin's tracking ref. When the controller
  // has proved the remote head, count against it directly.
  try {
    return {
      ...local,
      aheadCount: Number(sh('git', ['rev-list', '--count', `${remoteHead ?? 'origin/main'}..HEAD`], worktreePath))
    }
  } catch {
    return local
  }
}

/** A round's held review verdicts, rendered as the loop hands them on: the reviewer's, then the security reviewer's. */
export function heldReviewOf(runtimeDir: string, task: number, round: number): string | null {
  if (round < 1) return null
  const read = (role: 'reviewer' | 'security') => {
    const path = heldVerdictPath(runtimeDir, task, round, role)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }
  const reviewer = read('reviewer')
  const security = read('security')
  if (reviewer === null && security === null) return null
  return `${reviewer ?? ''}\n\n---\n\n${security ?? ''}`
}

/** The GitHub repository the checkout's origin names, or null when it names none. */
export function publicationRepository(origin: string): { owner: string; repo: string } | null {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w-]+)\/([\w.-]+)\/?$/i.exec(
    origin
  )
  if (!match?.[1] || !match[2]) return null
  const repo = match[2].replace(/\.git$/i, '')
  return repo && repo !== '.' && repo !== '..' ? { owner: match[1], repo } : null
}

function liveRepo(cwd?: string): { owner: string; repo: string } | null {
  try {
    return publicationRepository(publicationOrigin(cwd))
  } catch {
    return null
  }
}

function publicationOrigin(cwd?: string): string {
  return sh('git', ['config', '--local', '--no-includes', '--get', 'remote.origin.url'], cwd)
}

export function publicationTransport(origin: string): 'https' | 'ssh' {
  if (!publicationRepository(origin)) throw new Error('publication needs a GitHub repository URL')
  return origin.toLowerCase().startsWith('https://') ? 'https' : 'ssh'
}

/** The scopes Git resolves from the checkout itself or the command line; never trusted for authentication. */
const CHECKOUT_GIT_SCOPES = new Set(['local', 'worktree', 'command'])

/**
 * The controller's authentication entries (`key\nvalue`) from every configuration scope Git itself
 * resolves except the checkout's own. Reading by named scope (`--system`, `--global`) misses the
 * installation's built-in file — Apple's Git sets its keychain helper there, and Git reports that
 * file's scope as `unknown` — so a Mac controller lost its GitHub login for the publication push.
 */
export function controllerGitAuthEntries(repoRoot: string, env: NodeJS.ProcessEnv, authPattern: string): string[] {
  let output: string
  try {
    output = execFileSync('git', ['config', '--show-scope', '--null', '--includes', '--get-regexp', authPattern], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    const failure = error as { status?: number; stderr?: string }
    if (failure.status === 1 || /No such file or directory/i.test(failure.stderr ?? '')) return []
    throw new Error('could not read controller Git authentication settings')
  }
  return controllerAuthEntriesFromScoped(output)
}

/** Parses `git config --show-scope --null` output (`scope\0key\nvalue\0`…), dropping the checkout's own scopes. */
export function controllerAuthEntriesFromScoped(output: string): string[] {
  const fields = output.split('\0')
  const entries: string[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i] ?? ''
    const entry = fields[i + 1] ?? ''
    if (entry && !CHECKOUT_GIT_SCOPES.has(scope)) entries.push(entry)
  }
  return entries
}

/** Read authentication from the controller's own Git configuration, never the checkout's. */
export function publicationGitEnv(
  repoRoot: string,
  protocol: 'https' | 'ssh',
  controller: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const env = { ...controller }
  const trusted = new Set([
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_SSH',
    'GIT_SSH_COMMAND',
    'GIT_SSH_VARIANT',
    'GIT_SSL_CAINFO'
  ])
  for (const name of Object.keys(env)) if (name.startsWith('GIT_') && !trusted.has(name)) delete env[name]
  const authPattern =
    '^(credential\\.(helper|username|usehttppath|[^ ]+\\.(helper|username|usehttppath))|http\\.(extraheader|[^ ]+\\.extraheader)|core\\.sshcommand)$'
  const entries = controllerGitAuthEntries(repoRoot, env, authPattern)
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: String(entries.length),
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: protocol
  })
  for (const [index, entry] of entries.entries()) {
    const delimiter = entry.indexOf('\n')
    env[`GIT_CONFIG_KEY_${index}`] = delimiter < 0 ? entry : entry.slice(0, delimiter)
    env[`GIT_CONFIG_VALUE_${index}`] = delimiter < 0 ? '' : entry.slice(delimiter + 1)
  }
  return withMonitorProgramOff(env)
}

function readPublicationAuthority(runtimeDir: string, task: number): { repository: string; origin?: string } | null {
  const path = join(taskControlDir(runtimeDir, task), 'publication-authority.json')
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const value = JSON.parse(text) as { repository?: unknown; origin?: unknown }
  if (typeof value?.repository !== 'string' || !/^[\w-]+\/[\w.-]+$/.test(value.repository))
    throw new Error('invalid controller publication repository binding')
  if (value.origin === undefined) return { repository: value.repository }
  const repo = typeof value.origin === 'string' ? publicationRepository(value.origin) : null
  if (!repo || `${repo.owner}/${repo.repo}`.toLowerCase() !== value.repository)
    throw new Error('invalid controller publication transport binding')
  return { repository: value.repository, origin: value.origin as string }
}

function publicationOriginFor(repoRoot: string, authority: { repository: string; origin?: string }): string {
  try {
    const current = publicationOrigin(repoRoot)
    const repo = publicationRepository(current)
    if (repo && `${repo.owner}/${repo.repo}`.toLowerCase() === authority.repository) return current
  } catch {
    // A previously bound transport can still serve a checkout with no origin.
  }
  if (authority.origin) return authority.origin
  throw new Error(`no publication origin is configured for the bound repository ${authority.repository}`)
}

export function continuedPublicationOrigin(repoRoot: string, runtimeDir: string, task: number): string {
  const authority = readPublicationAuthority(runtimeDir, task)
  return authority ? publicationOriginFor(repoRoot, authority) : publicationOrigin(repoRoot)
}

/** Extra installed checks come from the controller checkout or an explicit controller path. */
export function publicationHookExtras(repoRoot: string, supplied?: string): string | null {
  const root = realpathSync(repoRoot)
  if (supplied !== undefined && !isAbsolute(supplied))
    throw new Error('the controller pre-push hook must have an absolute path')
  const installed = supplied ?? join(root, TRACKED_HOOK_DIR, 'pre-push')
  if (supplied === undefined && !existsSync(installed)) return null
  const path = realpathSync(installed)
  if (path.startsWith(`${join(root, '.git')}${sep}`) || path.startsWith(`${join(root, '.worktrees')}${sep}`))
    throw new Error('the controller pre-push hook is in worker-writable checkout metadata')
  if (supplied === undefined && path !== installed)
    throw new Error('the tracked controller pre-push hook must be a regular checkout file')
  const script = readFileSync(path, 'utf8')
  const start = '# >>> vinaya:managed:pre-push >>>'
  const end = '# <<< vinaya:managed:pre-push <<<'
  const first = script.indexOf(start)
  const last = script.indexOf(end)
  if (first < 0 && last < 0) return script
  if (
    first < 0 ||
    last < first ||
    script.indexOf(start, first + start.length) >= 0 ||
    script.indexOf(end, last + end.length) >= 0
  )
    throw new Error('the controller pre-push hook has invalid managed block markers')
  const extras = script.slice(0, first) + script.slice(last + end.length)
  return extras.replace(/^#![^\n]*\n/, '').trim() ? extras : null
}

function bindPublicationAuthority(runtimeDir: string, task: number, origin: string): string {
  const repo = publicationRepository(origin)
  if (!repo) throw new Error('publication needs a GitHub repository URL')
  const repository = `${repo.owner}/${repo.repo}`.toLowerCase()
  const control = taskControlDir(runtimeDir, task)
  const path = join(control, 'publication-authority.json')
  const binding = JSON.stringify({ repository, origin })
  mkdirSync(control, { recursive: true, mode: 0o700 })
  // A resumed task created before this binding may already have a protected repository identity.
  const mirrors = join(control, 'execution-round')
  if (!existsSync(path) && existsSync(mirrors)) {
    for (const mirror of readdirSync(mirrors).filter((entry) => entry.endsWith('.json'))) {
      const record = JSON.parse(readFileSync(join(mirrors, mirror), 'utf8')) as { repository?: string }
      if (record.repository?.toLowerCase() !== repository)
        throw new Error('publication repository differs from the checkpoint repository')
    }
  }
  try {
    writeFileSync(path, binding, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const record = readPublicationAuthority(runtimeDir, task)
    if (record?.repository !== repository)
      throw new Error('publication repository differs from the controller authority bound to this task')
  }
  return control
}

/** The source distribution has its own repository identity. A controller may supply its dispatch repository. */
export function selfHostedSourceOrigin(
  runtimeDir: string,
  task: number,
  repository = process.env.VINAYA_REPO ?? 'atta-labs/vinaya',
  repoRoot = process.cwd()
): string {
  if (!/^[\w-]+\/[\w.-]+$/.test(repository))
    throw new Error('Engine source refresh failed: invalid controller repository')
  const authority = readPublicationAuthority(runtimeDir, task)
  if (authority && authority.repository !== repository.toLowerCase())
    throw new Error('Engine source refresh failed: the publication binding differs from the controller repository')
  const origin = publicationOriginFor(repoRoot, authority ?? { repository: repository.toLowerCase() })
  bindPublicationAuthority(runtimeDir, task, origin)
  return origin
}

/** The storage-push marker a version 2 publication sets, for a caller that binds its own publication transport. */
export { beginStoragePushes, endStoragePushes }

/** Bind repository identity across executions and rebuild the transport from the current controller. */
export async function bindPublicationGit(
  repoRoot: string,
  runtimeDir: string,
  task: number,
  origin: string,
  controller: NodeJS.ProcessEnv = process.env,
  renderHook = governedPrePushHook
) {
  const control = bindPublicationAuthority(runtimeDir, task, origin)
  const transport = mkdtempSync(join(control, 'publication-git-'))
  const env = publicationGitEnv(repoRoot, publicationTransport(origin), controller)
  execFileSync('git', ['init', '--bare', '--quiet', '--template=', transport], { env, cwd: transport, stdio: 'ignore' })
  const hooks = join(transport, 'hooks')
  mkdirSync(hooks, { mode: 0o700 })
  const hookPath = join(hooks, 'governed-pre-push')
  const managedPath = join(hooks, 'managed-pre-push')
  const extrasPath = join(hooks, 'installed-pre-push')
  const extras = publicationHookExtras(repoRoot, controller.VINAYA_CONTROLLER_PRE_PUSH)
  writeFileSync(managedPath, renderHook(detectVendoredVinaya(repoRoot)), { mode: 0o700 })
  if (extras !== null) writeFileSync(extrasPath, extras, { mode: 0o700 })
  writeFileSync(
    hookPath,
    [
      '#!/bin/sh',
      'records=$(cat) || exit 1',
      'hooks=$(dirname "$0")',
      ...(extras === null ? [] : ['printf "%s\\n" "$records" | sh "$hooks/installed-pre-push" "$@" || exit $?']),
      'printf "%s\\n" "$records" | sh "$hooks/managed-pre-push" "$@"',
      ''
    ].join('\n'),
    { mode: 0o700 }
  )
  writeFileSync(
    join(hooks, 'pre-push'),
    [
      '#!/bin/sh',
      'cd "$VINAYA_PUBLICATION_WORKTREE" || exit 1',
      'i=$GIT_CONFIG_COUNT',
      'while [ "$i" -gt 0 ]; do i=$((i - 1)); unset "GIT_CONFIG_KEY_$i" "GIT_CONFIG_VALUE_$i"; done',
      'unset GIT_DIR GIT_WORK_TREE GIT_OBJECT_DIRECTORY GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM GIT_CONFIG_COUNT GIT_ALLOW_PROTOCOL GIT_TRACE2_EVENT',
      'unset GIT_CONFIG_SYSTEM GIT_SSH GIT_SSH_COMMAND GIT_SSH_VARIANT GIT_SSL_CAINFO',
      'exec sh "$VINAYA_PUBLICATION_HOOK" origin "$2"',
      ''
    ].join('\n'),
    { mode: 0o700 }
  )
  return { gitDir: transport, env, hookPath, managedPath }
}

/** The controller-home locator is keyed by its checkout path, independent of Git origin. */
export function publicationRuntime(repoRoot: string, home: string, runtimeDir?: string): string | null {
  const directory = join(home, '.vinaya', 'engine-publication-runtimes')
  const key = createHash('sha256').update(realpathSync(repoRoot)).digest('hex')
  const path = join(directory, `${key}.json`)
  if (runtimeDir !== undefined) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    try {
      writeFileSync(path, JSON.stringify({ runtimeDir: resolve(runtimeDir) }), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  let value: { runtimeDir?: string }
  try {
    value = JSON.parse(readFileSync(path, 'utf8')) as { runtimeDir?: string }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && runtimeDir === undefined) return null
    throw error
  }
  if (typeof value?.runtimeDir !== 'string' || resolve(value.runtimeDir) !== value.runtimeDir)
    throw new Error('the controller publication runtime locator is invalid')
  if (runtimeDir !== undefined && resolve(runtimeDir) !== value.runtimeDir)
    throw new Error(
      `the requested runtime differs from the controller publication runtime for this checkout (recorded in ${path})`
    )
  return value.runtimeDir
}

export function continuedPublicationRuntime(
  repoRoot: string,
  home: string,
  flow?: string,
  task?: number
): string | null {
  if (flow !== undefined && flow !== 'v2') return null
  const candidate = publicationRuntime(repoRoot, home)
  return candidate && (flow === 'v2' || task === undefined || recordedRunFlow(candidate, task) === 'v2')
    ? candidate
    : null
}

async function liveRuntimeDir(repoRoot: string, flow?: string, task?: number): Promise<string> {
  const bound = continuedPublicationRuntime(repoRoot, homedir(), flow, task)
  const fromEnv = process.env[RUNTIME_DIR_ENV_KEY]
  if (bound && fromEnv && resolve(fromEnv) !== bound)
    throw new Error('the requested runtime differs from the controller publication runtime for this checkout')
  if (bound) return bound
  if (fromEnv) return fromEnv
  const repo = liveRepo()
  return repo ? runtimeDirForRepoAsync(repo) : join(homedir(), '.vinaya', 'runtime')
}

/** Ready policies must describe the same repository whose ref the controller verifies. */
export function publicationReadyPolicies(
  repository: string,
  fetch: (repository: string) => string = (slug) =>
    execFileSync('gh', ['api', `repos/${slug}/contents/vinaya.config.json`, '--jq', '.content'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }),
  run?: { task: number; env?: Readonly<Record<string, string | undefined>> }
) {
  const load = () => loadTrustAnchorConfigOrThrow(() => fetch(repository))
  const settings = () => readDefaultBranch(loadTrustAnchorConfigOrThrow, () => fetch(repository)).settings
  // An Operator's trial of one task: its run behaves as if the default branch asked for small test rounds.
  const roundTestsTrial = run !== undefined && isRoundTestsTrial(run.task, run.env ?? process.env)
  return {
    readyTestsPolicy: () => readTrustedReadyTestsPolicy(settings),
    requiredCiPolicy: () => readTrustedRequiredCiPolicy(settings),
    roundTestsSetting: () => (roundTestsTrial ? ('change' as const) : resolveRoundTests(load())),
    roundTestsTrial
  }
}

/** What a re-run of the live task reads: the forge, the prior launch record and the held verdicts on disk. */
export function liveRecovery(input: {
  args: EngineArgs
  runtimeDir: string
  taskInput: Awaited<ReturnType<typeof liveTaskInput>>
  /** A complete forge replacing the live one; absent means the live forge. */
  forge?: EngineForge
  /** Replaces the wait between retries of a forge connection failure, so a test never sleeps. */
  forgeRetrySleep?: (ms: number) => void
  repo?: { owner: string; repo: string } | null
}): RecoveryDeps {
  const forge: EngineForge = retryingForge(input.forge ?? liveForge, input.forgeRetrySleep)
  const { args, runtimeDir, taskInput } = input
  return {
    prNumber: () => forge.findOpenPrForBranch(taskInput.branch)?.number ?? null,
    fetchLoopHistory: forge.fetchLoopHistory,
    loopState: () => taskInput.loopState,
    readLaunch: () =>
      readLaunchRecord('developer', args.agent, input.repo === undefined ? liveRepo() : input.repo, args.task),
    launchDeps: realLaunchDeps(getProcessSnapshot, terminateChildWithGrace),
    heldVerdict: () => latestHeldCleanVerdict(runtimeDir, args.task),
    currentManifest: () => taskInput.currentManifest?.() ?? null,
    patchIdOf: defaultPatchIdOf
  }
}

/** Engine events use the same destination-resolving sink as the standalone runner. */
export function createEngineLogSink(overrides: Partial<LogSinkDeps> = {}) {
  return createVinayaLogSink(overrides)
}

/** Remove the former local-only override so child processes resolve the configured destination too. */
export function configureEngineLogEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  delete env[LOG_FOLDER_ONLY_ENV]
}

/** Refuses an Engine start on a task whose record names the removed runner: its run cannot be continued. */
export function refuseRemovedRunnersTask(runtimeDir: string, task: number): void {
  const refusal = removedRunnerRefusal(task, runtimeDir)
  if (refusal !== null) throw new Error(`run-engine: ${refusal}`)
}

/** Refuses an Engine start while this computer is paused. */
function refuseOnPausedComputer(runtimeDir: string): void {
  const pause = readHostPause(hostPauseFolder(runtimeDir))
  if (pause !== null) throw new Error(`run-engine: ${hostPauseRefusalText(pause)}`)
}

/**
 * The refusal of a labelled Issue, else `null`. Labels that cannot be read refuse only where no later read stops the
 * start in time: a resume, which uses up a ruling, and a shadow run. A live `--task` start goes on, and the first
 * process of the run finds the label in the labels it reads for its branch.
 */
async function blockedStartRefusal(
  read: (issue: number) => TaskHold | null | Promise<TaskHold | null>,
  task: number,
  unreadableRefuses: boolean
): Promise<string | null> {
  const hold = await read(task)
  if (hold === null || (hold.kind === 'unreadable' && !unreadableRefuses)) return null
  return taskHoldRefusalText(task, hold)
}

/** Runs one task on the Engine against the live forge, git and Log. */
async function runLive(
  args: EngineArgs,
  loaded: LoadedProcess,
  repoRoot: string,
  runtimeDir: string,
  opts: {
    rulingsOwed?: boolean
    revision?: string
    source?: EngineLifecycleOptions['source']
    supervised?: SupervisedChildStart
    publicationOrigin?: string
    trial?: TrialStart
    /** Replaces the run itself once it is put together. */
    engine?: typeof runEngine
  } = {}
): Promise<number> {
  if (loaded.flowKey === 'v2') {
    publicationRuntime(repoRoot, homedir(), runtimeDir)
    process.env[RUNTIME_DIR_ENV_KEY] = runtimeDir
    resetRuntimeDirCache()
  }
  // The next round-test step after a ruling resume runs the tests again; a driver started to continue after a
  // ruling owes the same re-run. The rulings' words reach the Developer from the durable record, not from this mark.
  const roundTestsRerun = { owed: opts.rulingsOwed === true }
  refuseRemovedRunnersTask(runtimeDir, args.task)
  bindTrialRun(runtimeDir, args.task, opts.trial !== undefined, true)
  recordRunFlow(runtimeDir, args.task, loaded.flowKey)
  configureEngineLogEnvironment()
  setEngineLogIdentity(loaded, args.agent)
  const sink = createEngineLogSink({ runId: taskRunId(runtimeDir, args.task) })
  // The run's records, whichever sink writes them, belong to the one run this task names.
  process.env.VINAYA_RUN_ID = sink.runId
  const loopId = randomUUID()
  process.env.VINAYA_RUN = loopId
  const origin =
    loaded.flowKey === 'v2'
      ? (opts.publicationOrigin ?? continuedPublicationOrigin(repoRoot, runtimeDir, args.task))
      : null
  const repo = origin ? publicationRepository(origin) : liveRepo(repoRoot)
  const repository = repo ? `${repo.owner}/${repo.repo}` : null
  if (loaded.flowKey === 'v2' && !repository)
    throw new Error('the Engine has no authenticated repository URL for publication')
  const publicationGit = origin && repository ? await bindPublicationGit(repoRoot, runtimeDir, args.task, origin) : null
  const publicationUrl = publicationGit ? origin : null
  const resolvePublicationHead =
    publicationUrl && publicationGit
      ? (branch: string) => readPublicationRef(publicationUrl, branch, publicationGit)
      : undefined
  const taskInput = await liveTaskInput(args, repoRoot, runtimeDir, loopId, {
    // A replacement process of a run that is going does not look at the blocked label.
    startsRun: opts.supervised?.replacement !== true,
    checkProgram: programFile('check'),
    ...(resolvePublicationHead ? { resolvePublicationHead } : {}),
    ...(repo
      ? {
          repository: `${repo.owner}/${repo.repo}`,
          defaultBranchUrl: publicationUrl ?? `https://github.com/${repo.owner}/${repo.repo}.git`
        }
      : {})
  })
  const liveContext = engineLiveDevToolsContext({
    repairPlan: taskInput.repairPlan,
    branch: taskInput.branch,
    worktreePath: taskInput.worktreePath,
    task: args.task,
    runtimeDir,
    agent: args.agent,
    repo,
    ...(publicationGit && publicationUrl
      ? {
          enginePublication: {
            remoteUrl: publicationUrl,
            traceRepositoryUrl: `https://github.com/${repository}.git`,
            readHead: () => taskInput.remoteHead?.() ?? null,
            push: (input, tracePath, lease) => {
              const objects = sh(
                'git',
                ['rev-parse', '--path-format=absolute', '--git-path', 'objects'],
                input.worktreePath
              )
              pushBranchClassified(input.worktreePath, input.branch, lease, {
                remoteUrl: publicationUrl,
                sha: input.sha,
                tracePath,
                gitDir: publicationGit.gitDir,
                env: {
                  ...publicationGit.env,
                  GIT_OBJECT_DIRECTORY: objects,
                  VINAYA_PUBLICATION_WORKTREE: input.worktreePath,
                  VINAYA_PUBLICATION_HOOK: publicationGit.hookPath
                }
              })
            }
          }
        }
      : {}),
    round: taskInput.reviewRound
  })
  // A turn whose last publication a driver tool refused has no push coming: the stall names the refusal.
  taskInput.publicationRefusal = () => liveContext.state.turnPublicationRefusal
  // Whatever storage marker an earlier run left in this worktree (a crash, a pause) ends now, for every flow: only
  // this run's own `publish_changes` writes a fresh one, and only in version 2.
  endStoragePushes(taskInput.worktreePath)
  // So does a ready-tests deferral marker: a stopped or restarted run's marker is never reused.
  endReadyDeferral(taskInput.worktreePath)
  // Version 2 (review locally, push once): storage pushes, a staged pull request, the ready push and CI once.
  let devToolsContext = liveContext.context
  // The focused-checks stage line is the runner's to write; the ready push only says when its explicit run starts.
  let focusedChecks: () => void = () => {}
  if (loaded.flowKey === 'v2') {
    const store = stagedPullRequestStore(runDirectory(runtimeDir, args.task))
    // Read through the retrying forge the task's bound functions carry, and strictly: a failed read throws.
    const findOpenPullRequest = () =>
      (taskInput.bound?.findOpenPrForBranch ?? findOpenPrForBranchStrict)(taskInput.branch)
    taskInput.flow = 'v2'
    taskInput.stagedPullRequest = store.read
    taskInput.readUnpushedWork = () =>
      readUnpublishedWork(taskInput.worktreePath, taskInput.remoteHead?.() ?? null) ?? { dirtyFiles: [], aheadCount: 0 }
    // The ready-tests policy (local tests, or deferral to required CI) is the default branch's own opt-in, read on
    // each push for the ready push and the driver-owned repair pushes alike; nothing else decides it.
    // The required check a ready or repair publication owes, from the same trusted read and independent of where its
    // tests run: a locally tested head owes it exactly as a deferred one does.
    if (!repository) throw new Error('ready publication needs the controller repository identity')
    const { readyTestsPolicy, requiredCiPolicy, roundTestsSetting, roundTestsTrial } = publicationReadyPolicies(
      repository,
      undefined,
      { task: args.task }
    )
    const readyRemoteUrl = publicationUrl
    taskInput.v2 = {
      ...liveV2Functions({
        runId: loopId,
        readyTestsPolicy,
        requiredCiPolicy,
        roundTestsSetting,
        roundTestsTrial,
        worktreePath: taskInput.worktreePath,
        branch: taskInput.branch,
        store,
        findOpenPullRequest,
        remoteHead: () => taskInput.remoteHead?.() ?? null,
        verifyReadyHead: () => taskInput.remoteHead?.() ?? null,
        settlePublication: liveContext.settlePublication,
        ...(publicationGit ? { publicationHook: publicationGit.hookPath } : {}),
        // The strict required-CI read takes the same bound and the same wait the rest of the round's reads take.
        retryRead: (read, name) => retryForgeRead(read, undefined, name),
        // The ready push's test-run limit comes from the review policy, read the way the round cap is.
        readyPushDeadlineMs: () =>
          (taskInput.reviewPolicy?.().readyPushTimeoutMinutes ?? DEFAULT_READY_PUSH_TIMEOUT_MINUTES) * 60_000,
        // A conflict's repair is proven against the default branch's tip the driver fetches from here.
        remoteUrl: readyRemoteUrl,
        openWithDeveloperTool: (title, body) => liveContext.context.openPullRequest(title, body),
        drafts: liveContext.drafts,
        // The loop writes the Evidence block once the pull request is open; the Developer's v2 turn runs no tests.
        writeEvidence: async ({ pr, head }) => {
          try {
            // One freshly verified tip, read once: the report and its receipts use this hash even if the remote moves on.
            const evidenceBase = readFetchedMainTip(taskInput.worktreePath, readyRemoteUrl)
            if (readyRemoteUrl !== null && evidenceBase === null)
              throw new Error('could not obtain a fresh default-branch tip for the Evidence comparison')
            const body = await readyGateEvidence({
              ...(evidenceBase ? { base: evidenceBase } : {}),
              body: (taskInput.bound?.fetchPrBody ?? liveForge.prBody)(pr),
              head,
              resultPath: store.gateResultPath,
              worktreePath: taskInput.worktreePath
            })
            const updated = await liveContext.context.updatePullRequestBody(body)
            if (!updated.ok)
              return {
                ok: false,
                reason: JSON.stringify(updated.error),
                retryable: updated.error.errorClass === 'internal'
              }
            return { ok: true }
          } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error), retryable: true }
          }
        },
        log: (line) => process.stderr.write(`${new Date().toISOString()}  ${line}\n`),
        onExplicitCommandsStart: () => focusedChecks()
      }),
      // The red-CI recheck reads the kind of the ruling that continued the run from the same controller records the
      // Developer's scope guard reads, never from ruling text.
      readContinuation: () => readNonScopeContinuation(runtimeDir, args.task),
      takeRulingResume: () => {
        const owed = roundTestsRerun.owed
        roundTestsRerun.owed = false
        return owed
      }
    }
    devToolsContext = withV2DevTools(liveContext.context, {
      worktreePath: taskInput.worktreePath,
      runId: loopId,
      readyTestsPolicy,
      // The default branch's own list names the scenario corpus as controller-generated output: the
      // controller regenerates its digests in a separate commit, so a stale one is no Developer task.
      checkBaseline: () =>
        trustedlyGenerated(taskInput.worktreePath, ['origin/main'], CORPUS_REL)
          ? { ok: true as const }
          : checkReadyBaseline(taskInput.worktreePath),
      // A deferred repair push runs the approved explicit commands within the ready push's own limit.
      readyPushDeadlineMs: () =>
        (taskInput.reviewPolicy?.().readyPushTimeoutMinutes ?? DEFAULT_READY_PUSH_TIMEOUT_MINUTES) * 60_000,
      log: (line) => process.stderr.write(`${new Date().toISOString()}  ${line}\n`),
      store,
      findOpenPullRequest,
      onStoragePush: (head) =>
        sink.log(storagePushLogEvent(loopId, taskInput.reviewRound(), taskInput.branch, head) as never),
      // The round's own local checks: what `run_checks` runs while no pull request is open.
      runLocalChecks: (env) => {
        const res = runCli(taskInput.checkProgram, taskInput.worktreePath, ['--all', '--local'], env)
        return { passed: res.status === 0, output: `${res.stdout}${res.stderr}` }
      },
      branch: taskInput.branch,
      // Read once at each body write: a failed read stops that write.
      readTask: () => engineTracker().fetchIssue(args.task),
      validateBody: async (title, body) => {
        let changedFiles: string[]
        try {
          changedFiles = sh('git', ['diff', '--name-only', 'origin/main...HEAD'], taskInput.worktreePath)
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        } catch {
          return {
            ok: false,
            reason: 'the task’s changed files could not be read against origin/main',
            code: 'changed-files-unreadable'
          }
        }
        const errors = await validatePrBodyForCreate({
          body,
          title,
          changedFiles,
          branch: taskInput.branch,
          baseBranch: 'main'
        })
        return errors.length === 0
          ? { ok: true }
          : {
              ok: false,
              reason: errors.map((e) => `${e.check}: ${e.message}`).join('; '),
              code: prBodyRefusalCode(errors),
              ...(bodyErrorsAreOutage(errors) ? { outage: true } : {})
            }
      }
    })
  }
  const baseFacts = liveDeveloperFacts({
    ...(resolvePublicationHead ? { resolvePublicationHead } : {}),
    task: args.task,
    repoRoot,
    runtimeDir,
    branch: taskInput.branch,
    worktreePath: taskInput.worktreePath,
    round: taskInput.reviewRound,
    // The Developer is told the same effective pacing the round state and the Engine ceiling are built from.
    policy: () => taskInput.reviewPolicy?.() ?? reviewPolicyForLoop(),
    lastPushRefusal: () => liveContext.state.lastPushRefusal
  })
  let trial: EngineRunOptions['trial']
  if (opts.trial !== undefined) {
    if (!repository) throw new Error('an evaluation trial needs the repository its Issue lives in')
    trial = { start: opts.trial, repository, issue: await trialIssueOf(runtimeDir, args.task, repository) }
  }
  const result = await (opts.engine ?? runEngine)({
    args,
    process: loaded,
    repoRoot,
    // The shim's bridge is the Vinaya install's program, not one under the task's repository.
    bridgeProgram: programFile('dev-bridge'),
    runtimeDir,
    loopId,
    taskInput,
    sink,
    ...(opts.revision ? { revision: opts.revision } : {}),
    startHost: startDevToolsHost,
    developerFacts: async () => ({ ...(await baseFacts()), flow: loaded.flowKey }),
    projectLessons: liveProjectLessons(repository),
    allowUnixSockets: linuxUnixSocketFilterOptIn(),
    allowLocalPorts: readTrustedAgentLocalPorts(),
    packageServers: readTrustedAgentPackageServers(),
    sweepTasks: liveSweepTasks,
    limitReadings: liveLimitReadings(args.agent),
    lifecycle: {
      ...(opts.source ? { source: opts.source } : {}),
      ...(opts.supervised ? { supervised: opts.supervised } : {}),
      dispatchConfig: runDispatchConfig(repoRoot),
      recovery: liveRecovery({ args, runtimeDir, taskInput }),
      // The same control store the push's effect records are written to.
      executionRound: {
        store: defaultControlStoreDeps(() => controlStoreRootFor(runtimeDir)),
        repository: repo ? `${repo.owner}/${repo.repo}` : 'unknown'
      },
      watch: {
        deps: liveResumeDeps,
        // A pause raised while the code host was down gets its escalation record from this watch once the host answers.
        lateEscalation: liveLateEscalation({
          runtimeDir,
          loopId,
          agent: args.agent,
          inputVersions: taskInput.inputVersions
        }),
        ...(repository === null ? {} : { rateLimitRepository: repository }),
        pollMs: rulingPollMs(),
        sleep: abortableSleep,
        ...(loaded.flowKey === 'v2' ? { inputRecovery: true } : {})
      },
      publishedWatch: {
        fetchPrState,
        fetchMergeableState,
        // Only version 2's reconcile step sends a red head back to the Developer; the pull request's head is its task
        // branch's head on the remote.
        ...(loaded.flowKey === 'v2'
          ? versionTwoPublishedWatchReads(taskInput, liveForge, (pr) => readUnconsumedSendBack(pr))
          : {}),
        // A run no batch on this host holds merges its own green pull request by the batch's own merge step.
        ...(repo !== null && !batchHoldsTask({ runtimeDir, repo, branch: taskInput.branch, issue: args.task })
          ? (() => {
              const mergeDeps = {
                ...defaultMergeStepDeps(repo),
                hostPause: () => readHostPause(hostPauseFolder(runtimeDir))
              }
              // Asked at each step, not once: the batch over every plan marks a run only after its start answered.
              const mergeStep = async (pr: number) =>
                everyPlanBatchHoldsRun({ runtimeDir, repo, branch: taskInput.branch, issue: args.task })
                  ? null
                  : stepMerge(mergeDeps, '', { id: String(args.task) }, pr, taskInput.branch)
              return { mergeStep }
            })()
          : {}),
        pollMs: rulingPollMs(),
        sleep: abortableSleep
      }
    },
    devToolsContext,
    ...(trial === undefined ? {} : { trial }),
    onRulingResume: () => {
      roundTestsRerun.owed = true
    },
    onInputRecovery: () => {
      roundTestsRerun.owed = true
    },
    registerFocusedChecks: (notify) => {
      focusedChecks = notify
    },
    onRunHalted: () => {
      endStoragePushes(taskInput.worktreePath)
      endReadyDeferral(taskInput.worktreePath)
    },
    beginDeveloperTurn: liveContext.beginTurn,
    completeDeveloperTurn: liveContext.completeTurn,
    nextInvestigation: liveNextInvestigation({ repoRoot, runtimeDir, repository }),
    advisor: liveAdvisor({ repoRoot, runtimeDir, repository, task: args.task })
  })
  // The handoff's escalation record logs through the default sink, which nothing else drains.
  await drainLogSink()
  return result.exitCode
}

/**
 * The agents' times of a run started in the repository at `repoRoot`: the team's, with the personal file's laid over
 * them. Asked where a run is put together and nowhere else, so one run has one number for each.
 */
function runDispatchConfig(repoRoot: string) {
  return withPersonalSettings(loadConfig(), ['dispatch.timeoutMs', 'dispatch.reviewerTimeoutMs'], { folder: repoRoot })
    ?.dispatch
}

/** The run's read of the default branch's `LESSONS.md`; it fails when the run has no repository to ask. */
export function liveProjectLessons(repository: string | null, gh?: GhRead): () => Promise<string | null> {
  return async () => {
    if (repository === null) throw new Error('the run has no repository to read it from')
    return readProjectLessonsFile(repository, undefined, gh)
  }
}

export interface ShadowEngineRunOptions extends EngineRunOptions {
  /** The task's live runtime directory, which the shadow run's own (`runtimeDir`) must never be. */
  liveRuntimeDir: string
  /** Replaces the run itself once it is put together. */
  engine?: typeof runEngine
}

/**
 * Runs the task on the Engine in shadow mode: the real Flow, actions, gates and agents, with every forge-writing
 * bound function, pause post and Developer publication tool replaced by a refusing recorder
 * (`executing/shadow.ts`). The run's lock, files and role-host sockets are its own; its decision and refused-attempt
 * list are written to its own run directory. Refuses to start in the task's live runtime directory.
 */
export async function runShadowEngine(
  options: ShadowEngineRunOptions
): Promise<EngineRunResult & { record: ShadowRecord; recordPath: string }> {
  const { liveRuntimeDir, engine = runEngine, ...run } = options
  const refused = shadowRuntimeDirRefusal(run.runtimeDir, liveRuntimeDir)
  if (refused !== null) throw new Error(`run-engine: ${refused}`)
  const runDir = runDirectory(run.runtimeDir, run.args.task)
  const recorder = createShadowRecorder(refusedAttemptsPath(runDir))
  run.taskInput.bound = shadowBoundFunctions(run.taskInput.bound, recorder)
  const result = await engine({
    ...run,
    nextInvestigation: undefined,
    advisor: undefined,
    devToolsContext: shadowDevToolContext(run.devToolsContext, recorder),
    handoffDeps: shadowHandoffDeps(run.handoffDeps ?? liveHandoffDeps(() => {}), recorder),
    hostKey: run.hostKey ?? `engine-shadow-${run.args.task}`
  })
  let trace: Partial<RunTrace> = {}
  try {
    trace = JSON.parse(readFileSync(result.tracePath, 'utf8')) as RunTrace
  } catch {}
  const results = (
    result.outcome && 'checkpoint' in result.outcome ? (result.outcome.checkpoint?.results ?? {}) : {}
  ) as Record<string, StepNodeResult>
  let decision: ShadowRecord['decision'] = null
  try {
    const { type, reason } = readAssessment(results).decision
    decision = reason === undefined ? { type } : { type, reason }
  } catch {}
  const record: ShadowRecord = {
    task: run.args.task,
    loopId: run.loopId,
    outcome: trace.outcome ?? 'failed',
    pauseReason: trace.pauseReason ?? null,
    decision,
    exitCode: result.exitCode,
    refused: recorder.attempts()
  }
  return { ...result, record, recordPath: writeShadowRecord(runDir, record) }
}

/**
 * The shadow run's own copy of the task worktree, under its runtime directory: a clone of the repository whose
 * remote-tracking refs are the live checkout's, with the task branch checked out at the live worktree's head (the
 * default branch when the task has no worktree yet) in `.worktrees/<branch>`. Its push URL names no remote. Uncommitted
 * changes in the live worktree are not copied. Returns the copy's root; an existing copy is reused.
 */
export function prepareShadowCheckout(input: { repoRoot: string; branch: string; shadowRuntimeDir: string }): string {
  const checkout = join(input.shadowRuntimeDir, 'checkout')
  if (!existsSync(checkout)) {
    sh('git', ['clone', '--quiet', '--no-checkout', input.repoRoot, checkout])
    sh(
      'git',
      ['fetch', '--quiet', '--no-tags', input.repoRoot, '+refs/remotes/origin/*:refs/remotes/origin/*'],
      checkout
    )
    sh('git', ['remote', 'set-url', '--push', 'origin', 'shadow-mode-never-pushes'], checkout)
  }
  const worktree = join(checkout, '.worktrees', input.branch)
  if (!existsSync(worktree)) {
    const liveWorktree = join(input.repoRoot, '.worktrees', input.branch)
    const start = existsSync(liveWorktree)
      ? sh('git', ['rev-parse', 'HEAD'], liveWorktree)
      : sh('git', ['rev-parse', 'refs/remotes/origin/main'], checkout)
    sh('git', ['worktree', 'add', '--quiet', '-B', input.branch, worktree, start], checkout)
  }
  return checkout
}

/** Runs one shadow run of a live task beside its live run: its own runtime directory, worktree copy, lock and Log folder. */
async function runShadowLive(
  args: EngineArgs & { shadow: string },
  loaded: LoadedProcess,
  repoRoot: string,
  liveRuntimeDir: string,
  engine?: typeof runEngine
): Promise<number> {
  const runtimeDir = resolve(args.shadow)
  const refused = shadowRuntimeDirRefusal(runtimeDir, liveRuntimeDir)
  if (refused !== null) throw new Error(`run-engine: ${refused}`)
  mkdirSync(runtimeDir, { recursive: true })
  // Every runtime-directory lookup in this process, the default Log sink's folder among them, is the shadow run's own.
  process.env[RUNTIME_DIR_ENV_KEY] = runtimeDir
  process.env[LOG_FOLDER_ONLY_ENV] = '1'
  resetRuntimeDirCache()
  setEngineLogIdentity(loaded, args.agent)
  const loopId = randomUUID()
  process.env.VINAYA_RUN = loopId
  const repo = liveRepo()
  const { branch } = await developerBranchAndTitleFor(args.task)
  const checkout = prepareShadowCheckout({ repoRoot, branch, shadowRuntimeDir: runtimeDir })
  const taskInput = await liveTaskInput(args, checkout, runtimeDir, loopId, {
    checkProgram: programFile('check'),
    ...(repo
      ? {
          repository: `${repo.owner}/${repo.repo}`,
          defaultBranchUrl: `https://github.com/${repo.owner}/${repo.repo}.git`
        }
      : {})
  })
  // The enforcement controls are the live repository's: the copy installs no hooks of its own.
  taskInput.bound = {
    ...taskInput.bound,
    localGateControl: () =>
      repairLocalGateControl(repoRoot, (change) => {
        appendLoopLogLine(loopLogPathFor(null, args.task, runtimeDir), hookRoutingRepairLine(change))
      }).control
  }
  const shadowContext = engineLiveDevToolsContext({
    branch: taskInput.branch,
    worktreePath: taskInput.worktreePath,
    task: args.task,
    runtimeDir,
    agent: args.agent,
    repo,
    round: taskInput.reviewRound,
    // A launch record authenticates a turn's pushes; a shadow turn pushes nothing, so it writes none.
    recordLaunch: () => randomUUID(),
    completeLaunch: () => {}
  })
  taskInput.publicationRefusal = () => shadowContext.state.turnPublicationRefusal
  const folder = { kind: 'folder' as const, folder: join(runtimeDir, 'logs') }
  const result = await runShadowEngine({
    ...(engine === undefined ? {} : { engine }),
    args,
    process: loaded,
    repoRoot: checkout,
    bridgeProgram: programFile('dev-bridge'),
    runtimeDir,
    liveRuntimeDir,
    loopId,
    taskInput,
    sink: createEngineLogSink({ resolveLogDestination: () => folder, unresolvedLogDestination: () => folder }),
    startHost: startDevToolsHost,
    developerFacts: liveDeveloperFacts({
      task: args.task,
      repoRoot: checkout,
      runtimeDir,
      branch: taskInput.branch,
      worktreePath: taskInput.worktreePath,
      round: taskInput.reviewRound,
      policy: () => taskInput.reviewPolicy?.() ?? reviewPolicyForLoop(),
      lastPushRefusal: () => shadowContext.state.lastPushRefusal
    }),
    allowUnixSockets: linuxUnixSocketFilterOptIn(),
    allowLocalPorts: readTrustedAgentLocalPorts(),
    packageServers: readTrustedAgentPackageServers(),
    lifecycle: { dispatchConfig: runDispatchConfig(repoRoot) },
    devToolsContext: shadowContext.context,
    beginDeveloperTurn: shadowContext.beginTurn,
    completeDeveloperTurn: shadowContext.completeTurn
  })
  await drainLogSink()
  process.stdout.write(`shadow ${result.recordPath}\n`)
  return result.exitCode
}

/** The repository the task runs in: the git top level of the directory the runner was started from, which is not the Vinaya install when Vinaya is adopted elsewhere. */
export function targetRepoRoot(cwd: string = process.cwd()): string {
  return sh('git', ['rev-parse', '--show-toplevel'], cwd).trim()
}

/** The id of `identity`'s checkpoint when it records a completed run, else null. */
async function completedCheckpointOf(saver: SqliteCheckpointer, identity: RunIdentity): Promise<string | null> {
  if ((await readRunOutcome(saver, identity))?.reason !== 'completed') return null
  return (await readEffectiveResumedStateFrom(saver, identity.threadId))?.checkpointId ?? null
}

/** The task's newest checkpoint id when it records a completed run; an unreadable checkpoint reads as not completed. */
async function newestCompletedCheckpoint(runtimeDir: string, task: number): Promise<string | null> {
  const file = checkpointPath(runDirectory(runtimeDir, task))
  if (!existsSync(file)) return null
  let saver: SqliteCheckpointer
  try {
    saver = new SqliteCheckpointer({ path: file, revision: 'unknown' })
  } catch {
    return null
  }
  try {
    return await completedCheckpointOf(saver, runIdentityOfTask(task, currentRunGeneration(saver, task)))
  } catch {
    return null
  } finally {
    saver.close()
  }
}

/** Whether the task's newest checkpoint records a completed run; an unreadable checkpoint reads as not completed. */
export async function checkpointCompleted(runtimeDir: string, task: number): Promise<boolean> {
  return (await newestCompletedCheckpoint(runtimeDir, task)) !== null
}

/**
 * Whether the task's run completed and the pull request its child watched is merged or closed, so a lost child leaves
 * nothing to do. No record, a record of another run, or a state that cannot be read counts as not finished.
 */
export async function publishedRunFinished(
  runtimeDir: string,
  task: number,
  readState: (pr: number) => PrOpenState
): Promise<boolean> {
  const checkpointId = await newestCompletedCheckpoint(runtimeDir, task)
  if (checkpointId === null) return false
  const watched = readEnginePublishedWatch(runtimeDir, task)
  if (watched === null || watched.checkpointId !== checkpointId) return false
  try {
    return readState(watched.pr) !== 'OPEN'
  } catch {
    return false
  }
}

/** Set on the environment of an Engine child the supervisor started: the child runs the task itself, supervising nothing. */
export const ENGINE_CHILD_ENV = 'VINAYA_ENGINE_SUPERVISED_CHILD'
export const ENGINE_STARTUP_RATE_LIMIT_ENV = 'VINAYA_ENGINE_STARTUP_RATE_LIMIT_EXIT'
/** Set on a child that continues a run from a ruling: its next round-test step runs the tests again. */
export const ENGINE_RULINGS_OWED_ENV = 'VINAYA_ENGINE_RULINGS_OWED'
const ENGINE_SOURCE_REVISION_ENV = 'VINAYA_ENGINE_SOURCE_REVISION'
const ENGINE_SOURCE_LOCK_ENV = 'VINAYA_ENGINE_SOURCE_LOCK'
const ENGINE_SOURCE_SUPERVISOR_ENV = 'VINAYA_ENGINE_SOURCE_SUPERVISOR'
const ENGINE_TARGET_ROOT_ENV = 'VINAYA_ENGINE_TARGET_ROOT'
const ENGINE_SOURCE_ORIGIN_ENV = 'VINAYA_ENGINE_SOURCE_ORIGIN'
const ENGINE_DRIVER_RESUME_ENV = 'VINAYA_ENGINE_DRIVER_RESUME'
const ENGINE_REPLACEMENT_ENV = 'VINAYA_ENGINE_REPLACEMENT'

/** What a supervised child is told by its start: what continues it, if anything, and whether it replaces a child. */
export interface SupervisedChildStart {
  resumeBy?: EngineContinuation['by']
  replacement?: boolean
}

/** Read from the environment the supervisor gave this process; a process no supervisor started has none. */
export function supervisedChildOf(env: NodeJS.ProcessEnv): SupervisedChildStart | undefined {
  if (env[ENGINE_CHILD_ENV] !== '1') return undefined
  const resumeBy =
    env[ENGINE_RULINGS_OWED_ENV] === '1' ? 'principal' : env[ENGINE_DRIVER_RESUME_ENV] === '1' ? 'driver' : undefined
  return { ...(resumeBy === undefined ? {} : { resumeBy }), replacement: env[ENGINE_REPLACEMENT_ENV] === '1' }
}

/** Register the child before any live setup can write shared task state. */
export async function withReservedEngineChild<T>(
  runtimeDir: string,
  task: number,
  supervisor: number,
  token: string,
  run: () => Promise<T>
): Promise<T> {
  takeDriverLock(runtimeDir, task, {
    pid: process.pid,
    supervisor,
    token,
    now: () => new Date(),
    isPidAlive: isDriverPidAlive,
    narrate: () => {}
  })
  const watchParent = setInterval(() => {
    if (process.ppid !== supervisor || !isDriverPidAlive(supervisor)) process.kill(process.pid, 'SIGTERM')
  }, 1000)
  watchParent.unref()
  try {
    return await run()
  } finally {
    clearInterval(watchParent)
  }
}

/** Only the process's own source entry in the target repository participates in source replacement. */
function selfHostedEngineRoot(repoRoot: string): string | undefined {
  const sourceRoot = resolve(import.meta.dir, '../../../..')
  if (import.meta.path !== programSourceIn(sourceRoot, 'run-engine')) return undefined
  const gitDir = (root: string): string => sh('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], root)
  return realpathSync(gitDir(sourceRoot)) === realpathSync(gitDir(repoRoot)) ? sourceRoot : undefined
}

function engineSourceTransport(origin: string): NodeJS.ProcessEnv {
  const configRoot = mkdtempSync(join(tmpdir(), 'engine-source-auth-'))
  try {
    return publicationGitEnv(configRoot, publicationTransport(origin), process.env)
  } finally {
    rmSync(configRoot, { recursive: true, force: true })
  }
}

/** Connect a manual resume to its checkpoint before the first refresh or spawn can fail. */
async function recordExplicitContinuation(
  root: string,
  task: number,
  by: EngineContinuation['by'] | undefined
): Promise<boolean> {
  const file = checkpointPath(runDirectory(root, task))
  const held = by === undefined ? null : readPauseState(root, task)
  if (by === 'principal' && held?.reason === 'repeat_failure') resetEngineReentries(root, task)
  const pending = readEngineContinuation(root, task)
  const reentry = readEngineReentry(root, task)
  if (!existsSync(file) || (by === undefined && pending === null && reentry === null)) return false
  const saver = new SqliteCheckpointer({ path: file, revision: 'unknown' })
  try {
    const identity = runIdentityOfTask(task, currentRunGeneration(saver, task))
    const resumed = await readEffectiveResumedStateFrom(saver, identity.threadId)
    if (resumed === null) return false
    if (pending?.checkpointId === resumed.checkpointId || reentry?.checkpointId === resumed.checkpointId) return true
    if (by === undefined) return false
    writeEngineContinuation(root, task, {
      checkpointId: resumed.checkpointId,
      by,
      round: held?.round,
      refreshInputs: held !== null && isInputChangePause(held.reason),
      exhausted: (await readRunOutcome(saver, identity))?.reason === 'exhausted'
    })
    return true
  } finally {
    saver.close()
  }
}

/** The arguments a fresh Engine child takes to run the same task with the same agent, model, effort and flow. */
export function childArgv(args: EngineArgs): string[] {
  return [
    '--task',
    String(args.task),
    '--agent',
    args.agent,
    ...(args.model ? ['--model', args.model] : []),
    ...(args.effort ? ['--effort', args.effort] : []),
    ...(args.flow ? ['--flow', args.flow] : [])
  ]
}

const execFileAsync = promisify(execFile)

/**
 * The reset a child refused at startup waits for. The refused budget is not known here, so a GraphQL budget with no
 * request left is looked for first, in the headers of GraphQL answers, then a spent REST budget. The signal stops
 * either read, which then rejects. `gh` names the command run, so a test can give a stand-in.
 */
export async function readStartupRateLimitReset(signal: AbortSignal, gh = 'gh'): Promise<number | null> {
  for (let asked = 0; asked < GRAPHQL_RESET_MAX_QUESTIONS; asked += 1) {
    let response: string
    try {
      const options = { signal, timeout: GRAPHQL_RESET_QUESTION_TIMEOUT_MS }
      response = (await execFileAsync(gh, [...GRAPHQL_RESET_QUESTION_ARGS], options)).stdout
    } catch (error) {
      if (signal.aborted) throw error
      // A refused request makes `gh` exit with an error while the answer is still on its standard output.
      const stdout = (error as { stdout?: unknown }).stdout
      response = typeof stdout === 'string' ? stdout : ''
    }
    const answer = readGraphqlResetAnswer(response)
    if (answer.kind === 'spent') return answer.reset
    if (answer.kind === 'unreadable') break
  }
  const { stdout } = await execFileAsync(gh, ['api', 'rate_limit'], { signal, timeout: 30_000 })
  return readRateLimitReset('REST', () => stdout)
}

/**
 * Supervises the Engine for one flow v2 task: the run executes in a child process, in a group of its own, and a
 * child that crashes is replaced by a fresh one that continues from the checkpoint the first left. The recovery
 * boundary is this surviving process; losing it, its process group or the host is outside what it recovers.
 * Once the child is gone and the reservation released, a run no signal stopped hands its task to `removeWorktree`.
 */
export async function superviseLive(
  args: EngineArgs,
  runtimeDir: string,
  opts: {
    rulingsOwed?: boolean
    resumeBy?: EngineContinuation['by']
    scriptPath?: string
    /** The pull request state read behind a lost child of a completed run; absent, the forge's. */
    fetchPrState?: (pr: number) => PrOpenState
    source?: { root: string; origin: string; targetRoot?: string; transportEnv?: NodeJS.ProcessEnv }
    /** Removes the finished task's worktree as the run ends; absent, nothing is removed. */
    removeWorktree?: (task: number, runtimeDir: string) => Promise<TaskWorktreeRemoval>
    /** Starts the removal's time limit and returns what stops it; absent, the process's own timer. */
    removalTimer?: (expire: () => void, ms: number) => () => void
  } = {}
): Promise<number> {
  const logPath = loopLogPathFor(null, args.task, runtimeDir)
  const say = (words: string, mark: 'done' | 'failed' = 'done'): void => {
    try {
      appendDriverLine(logPath, words, mark)
    } catch {
      // Narration is never a reason to fail the run.
    }
  }
  let signalled: 'SIGINT' | 'SIGTERM' | null = null
  let current: number | null = null
  const shutdown = new AbortController()
  const stopSignals = onShutdownSignals((signal) => {
    signalled = signal
    shutdown.abort()
    if (current !== null) {
      try {
        process.kill(-current, signal)
      } catch {
        // The child is already gone.
      }
    }
  })
  let first = true
  let replacement = false
  let by: EngineContinuation['by'] | undefined
  let revision: string | undefined
  let detached = null as DetachedEngineSource | null
  const source = opts.source
  const initialScript = opts.scriptPath ?? process.argv[1] ?? ''
  const token = randomUUID()
  const reservation = { pid: process.pid, token, startedAt: new Date().toISOString() }
  const reserve = (): void => {
    const held = readDriverLock(runtimeDir, args.task)
    if (held?.pid === reservation.pid && held.token === token) return
    if (!first) throw new Error('the supervisor no longer owns the Engine driver reservation')
    const lock = takeDriverLock(runtimeDir, args.task, {
      ...reservation,
      isPidAlive: isDriverPidAlive,
      now: () => new Date(),
      narrate: say
    })
    if (!lock.acquired) throw new Error(lock.message)
  }
  const paused = (): number => readPauseState(runtimeDir, args.task)?.infrastructureRetries ?? 0
  let exitCode: number
  let childStopped = false
  try {
    const result = await superviseEngine({
      ...(source
        ? {
            prepareChild: async (replacing: boolean, waitForRemote): Promise<boolean> => {
              // The source checkout is read before the reservation, so a checkout that is not clean refuses the
              // start while no reservation is held and the launcher reads an exit, never a live driver.
              const loaded = revision ?? cleanEngineRevision(source.root)
              reserve()
              const pending = await recordExplicitContinuation(runtimeDir, args.task, first ? opts.resumeBy : undefined)
              const continuing =
                replacing ||
                !first ||
                opts.resumeBy !== undefined ||
                existsSync(checkpointPath(runDirectory(runtimeDir, args.task))) ||
                readPauseState(runtimeDir, args.task) !== null
              const replacement = continuing
                ? await waitForRemote(() =>
                    prepareDetachedEngineSource(
                      taskControlDir(runtimeDir, args.task),
                      source.origin,
                      loaded,
                      source.transportEnv
                    )
                  )
                : null
              if (replacement) {
                try {
                  // Resolve dependencies from the verified checkout, including workspace links into that checkout.
                  if (existsSync(join(replacement.root, 'bun.lock')))
                    execFileSync(process.execPath, ['install', '--frozen-lockfile', '--ignore-scripts'], {
                      cwd: replacement.root,
                      stdio: 'pipe',
                      timeout: 180_000
                    })
                } catch {
                  replacement.dispose()
                  throw new Error('could not install the detached Engine source dependencies')
                }
                detached?.dispose()
                detached = replacement
                say(`replacing the Engine child on source revision ${replacement.revision}`)
              }
              revision = detached?.revision ?? loaded
              return pending || revision !== loaded
            }
          }
        : {}),
      sourceWait: { signal: shutdown.signal },
      startupRateLimit: { readReset: readStartupRateLimitReset, signal: shutdown.signal },
      spawnChild: (retryingStartup): SupervisedChild => {
        if (!retryingStartup) {
          by = first ? (opts.resumeBy ?? (opts.rulingsOwed ? 'principal' : undefined)) : undefined
          replacement = !first
        }
        first = false
        const script =
          detached && source ? join(detached.root, relative(source.root, resolve(initialScript))) : initialScript
        const sourceConfig = detached
          ? (
              [
                ['--tsconfig-override', join(detached.root, 'tsconfig.json')],
                ['--config', join(detached.root, 'bunfig.toml')]
              ] as const
            )
              .filter(([, path]) => existsSync(path))
              .map(([flag, path]) => `${flag}=${path}`)
          : []
        const child = spawnProcess(process.execPath, [...sourceConfig, script, ...childArgv(args)], {
          detached: true,
          stdio: 'inherit',
          env: {
            ...process.env,
            [RUNTIME_DIR_ENV_KEY]: runtimeDir,
            [ENGINE_CHILD_ENV]: '1',
            [ENGINE_STARTUP_RATE_LIMIT_ENV]: String(ENGINE_STARTUP_RATE_LIMIT_EXIT),
            [ENGINE_RULINGS_OWED_ENV]: by === 'principal' ? '1' : '',
            [ENGINE_DRIVER_RESUME_ENV]: by === 'driver' ? '1' : '',
            [ENGINE_REPLACEMENT_ENV]: replacement ? '1' : '',
            [ENGINE_SOURCE_REVISION_ENV]: revision ?? '',
            [ENGINE_SOURCE_LOCK_ENV]: source ? token : '',
            [ENGINE_SOURCE_SUPERVISOR_ENV]: source ? String(reservation.pid) : '',
            [ENGINE_TARGET_ROOT_ENV]: source?.targetRoot ?? '',
            [ENGINE_SOURCE_ORIGIN_ENV]: source?.origin ?? ''
          }
        })
        if (child.pid === undefined) {
          child.once('error', () => {})
          throw new Error('the child process did not start')
        }
        current = child.pid
        return {
          pid: child.pid,
          exited: new Promise((resolve) => {
            child.once('error', (error) => resolve({ code: null, signal: 'SIGKILL', launchError: error.message }))
            child.once('exit', (code, signal) => resolve({ code, signal }))
          })
        }
      },
      readBudget: () => {
        const spent = liveResumeDeps.infrastructureRetries(args.task, runtimeDir)
        return spent === null ? null : Math.max(spent, paused())
      },
      recordRestart: () => recordEngineRestart(runtimeDir, args.task, paused()),
      liveDriver: (dead) => {
        const lock = readDriverLock(runtimeDir, args.task)
        return lock !== null && lock.pid !== dead && lock.token !== token && isDriverPidAlive(lock.pid) ? lock : null
      },
      fenceChild: (pid) => {
        // Whatever the dead child left running in its group ends with it. The
        // source supervisor still owns the same reservation for the next child.
        // A probe first: a group with no member left is never signalled, so a pid the system has since reused for an
        // unrelated group is not killed on an empty group's behalf.
        try {
          process.kill(-pid, 0)
          process.kill(-pid, 'SIGKILL')
        } catch {
          // The group is already gone.
        }
        current = null
        const lock = source ? null : readDriverLock(runtimeDir, args.task)
        if (lock !== null && (lock.pid === pid || !isDriverPidAlive(lock.pid))) {
          clearDriverLock(runtimeDir, args.task)
        }
      },
      watchingPublished: () => checkpointCompleted(runtimeDir, args.task),
      completed: async () =>
        (await publishedRunFinished(runtimeDir, args.task, opts.fetchPrState ?? fetchPrState)) &&
        !(source && (await recordExplicitContinuation(runtimeDir, args.task, undefined))),
      heldPause: () => pauseStillHeld(runtimeDir, args.task),
      askAboutHeldPause: () => askAboutHeldPause(runtimeDir, args.task, opts.fetchPrState ?? fetchPrState),
      cancelled: () => {
        if (signalled !== null) return true
        const held = readPauseState(runtimeDir, args.task)
        if (held === null) return false
        try {
          return (
            readResolutionRecord(args.task, held.escalationId ?? escalationIdFor(held.task, held.round, held.head))
              ?.decision === 'cancel'
          )
        } catch {
          return false
        }
      },
      narrate: (line) => say(line),
      childStoppedBySignal: () => {
        childStopped = true
      },
      reportStop: (outcome, detail) => {
        say(detail, 'failed')
        process.stderr.write(`run-engine: ${outcome}: ${detail}\n`)
      },
      recordRecovery: ({ attempt, cause }) =>
        say(`Automatic recovery ${attempt} of ${MAX_INFRASTRUCTURE_RETRIES} (driver-self): ${cause}`)
    })
    exitCode = signalled !== null ? SIGNAL_EXIT_CODE[signalled] : result.exitCode
  } finally {
    stopSignals()
    try {
      detached?.dispose()
    } finally {
      if (source) releaseEngineReservation(runtimeDir, args.task, reservation.pid, token)
    }
  }
  // A signal may reach the supervisor or the child alone. The exit code cannot say: a cancel ends with 130 too.
  const remove = opts.removeWorktree
  if (remove && signalled === null && !childStopped) {
    await removeWorktreeAtEnd(() => remove(args.task, runtimeDir), say, opts.removalTimer ?? startRemovalTimer)
  }
  return exitCode
}

export interface EngineHost {
  env: NodeJS.ProcessEnv
  platform: string
  /** Replaces the read of the task Issue's blocked label. */
  readTaskHold?: (issue: number) => TaskHold | null | Promise<TaskHold | null>
  /** Replaces the reads and writes `--resume` settles its claim with. */
  resumeDeps?: ResumeDeps
  /** Replaces the supervision of a flow version 2 run. */
  supervise?: typeof superviseLive
  /** What a start by hand reads while it waits for room. Absent: no start waits. */
  room?: RoomGate
  /** Replaces the run itself once a live or shadow run is put together. */
  runEngine?: typeof runEngine
}

/** The host the runner's real entry runs on: a start by hand waits for room, and a person's signal ends the wait. */
export function liveEngineHost(): EngineHost {
  return {
    env: process.env,
    platform: process.platform,
    room: { ...liveRoomGate, onStop: (stop) => onShutdownSignals(stop) }
  }
}

export async function main(
  argv: readonly string[],
  host: EngineHost = { env: process.env, platform: process.platform }
): Promise<number> {
  // The trial setting is read once, here, and every refusal comes before any agent can start.
  const trialAsked = readTrialSetting(host.env[TRIAL_SETTING_ENV])
  const trialFor = (agent: Agent): { trial?: TrialStart } =>
    trialAsked ? { trial: startTrial({ agent, platform: host.platform, path: host.env.PATH ?? '' }) } : {}
  if (trialAsked) {
    const named = argv.includes('--resume') ? parseResumeArgs(argv).agent : parseArgs(argv).agent
    if (named !== undefined) trialFor(named)
  }
  // This process hosts the CLI's code without being the CLI: commands it runs as the CLI start the install's entry.
  // The install's entry: this checkout's source entry, or the package's `dist/index.js` when this runner is built.
  process.env[CLI_ENTRY_ENV] = cliEntryFor()
  const isChild = process.env[ENGINE_CHILD_ENV] === '1'
  const reservedChild = isChild && Boolean(process.env[ENGINE_SOURCE_LOCK_ENV])
  const target = reservedChild ? process.env[ENGINE_TARGET_ROOT_ENV] : undefined
  if (reservedChild && (!target || !isAbsolute(target))) throw new Error('the Engine child has no controller checkout')
  const repoRoot = target ?? targetRepoRoot()
  // The run's flow is chosen by `--flow` (or, on a resume, recorded by the run it continues); none takes the default.
  // The process folder is this checkout's, or the copy an installed package carries under `dist/vinaya-strict`.
  const processFolder = processFolderFor()
  const sourceRoot = reservedChild ? resolve(import.meta.dir, '../../../..') : selfHostedEngineRoot(repoRoot)
  const sourceFor = (runtimeDir: string, task: number) => {
    if (sourceRoot === undefined) return undefined
    const origin = selfHostedSourceOrigin(runtimeDir, task, undefined, sourceRoot)
    return { root: sourceRoot, origin, targetRoot: repoRoot, transportEnv: engineSourceTransport(origin) }
  }
  if (argv.includes('--resume')) {
    const args = parseResumeArgs(argv)
    const runtimeDir = await liveRuntimeDir(repoRoot, args.flow)
    // Read before the resume is claimed and a ruling used up. The child a supervisor launched continues a going run.
    if (!isChild) refuseOnPausedComputer(runtimeDir)
    const resumeDeps = host.resumeDeps ?? liveResumeDeps
    // Before the claim, so a wait a person stops has used up no ruling. A pull request naming no task is not waited
    // for: the claim refuses it. The claim reads the task's block itself, after the wait.
    if (!isChild && host.room) {
      const task = resumeDeps.taskFromPrBody(resumeDeps.fetchPrBody(args.resume))
      if (task !== null && (await waitForRoomToStart({ root: runtimeDir, task, repoRoot, gate: host.room })))
        refuseOnPausedComputer(runtimeDir)
    }
    const result = await resumeEngine({
      args,
      runtimeDir,
      deps: isChild
        ? resumeDeps
        : { ...resumeDeps, startRefusal: (task) => blockedStartRefusal(host.readTaskHold ?? readTaskHold, task, true) },
      run: async (resolved, by) => ({
        outcome: null,
        exitCode: await (async () => {
          const continued = withLoadedFlow(resolved, processFolder)
          const resumedTrial = trialFor(continued.args.agent)
          bindTrialRun(runtimeDir, continued.args.task, trialAsked)
          if (continued.loaded.flowKey === 'v2' && process.env[ENGINE_CHILD_ENV] !== '1')
            return (host.supervise ?? superviseLive)(continued.args, runtimeDir, {
              rulingsOwed: by === 'principal',
              resumeBy: by,
              source: sourceFor(runtimeDir, continued.args.task),
              removeWorktree: liveRemoveWorktree
            })
          return runLive(continued.args, continued.loaded, repoRoot, runtimeDir, {
            ...(host.runEngine === undefined ? {} : { engine: host.runEngine }),
            rulingsOwed: true,
            ...resumedTrial
          })
        })(),
        tracePath: ''
      })
    })
    return result.exitCode
  }
  const named = parseArgs(argv)
  const runtimeDir = await liveRuntimeDir(repoRoot, named.flow, named.task)
  // Only a start is checked, before anything is recorded or reserved: never a supervisor's child, nor a dry run.
  if (!isChild && !named.dryRun) refuseOnPausedComputer(runtimeDir)
  if (!isChild && !named.dryRun) {
    const held = await blockedStartRefusal(host.readTaskHold ?? readTaskHold, named.task, named.shadow !== undefined)
    if (held !== null) throw new Error(`run-engine: ${held}`)
  }
  // --task also continues an existing checkpoint, which keeps its effort unless `--effort` names another.
  const parsed: EngineArgs = {
    ...named,
    effort: resumeEffort(named.effort, recordedCheckpointEffort(runtimeDir, named.task))
  }
  // --task also continues an existing checkpoint; only a new generation may choose another flow.
  const flow = continuationFlow(runtimeDir, parsed.task, parsed.flow)
  const { args, loaded } = withLoadedFlow<EngineArgs>({ ...parsed, ...(flow ? { flow } : {}) }, processFolder)
  const runDir = runDirectory(runtimeDir, args.task)
  const trial = trialFor(args.agent)
  if (trialAsked && args.shadow !== undefined) throw new Error('an evaluation trial has no shadow run')
  if (args.dryRun) {
    const lines = await dryRunLines({
      process: loaded,
      agent: args.agent,
      generatedRoot: mkdtempSync(join(tmpdir(), 'engine-dry-run-')),
      shimPath: join(runDir, 'dev-bridge.sh')
    })
    for (const line of lines) process.stdout.write(`${line}\n`)
    return 0
  }
  // Before anything is reserved. What was checked before a wait is read again after it.
  if (!isChild && args.shadow === undefined && host.room) {
    if (await waitForRoomToStart({ root: runtimeDir, task: args.task, repoRoot, gate: host.room })) {
      refuseOnPausedComputer(runtimeDir)
      const held = await blockedStartRefusal(host.readTaskHold ?? readTaskHold, args.task, false)
      if (held !== null) throw new Error(`run-engine: ${held}`)
    }
  }
  bindTrialRun(runtimeDir, args.task, trialAsked)
  if (args.shadow !== undefined)
    return runShadowLive({ ...args, shadow: args.shadow }, loaded, repoRoot, runtimeDir, host.runEngine)
  if (loaded.flowKey === 'v2' && !isChild)
    return (host.supervise ?? superviseLive)(args, runtimeDir, {
      source: sourceFor(runtimeDir, args.task),
      removeWorktree: liveRemoveWorktree
    })
  if (isChild && loaded.flowKey === 'v2' && sourceRoot !== undefined) {
    const token = process.env[ENGINE_SOURCE_LOCK_ENV]
    const supervisor = Number(process.env[ENGINE_SOURCE_SUPERVISOR_ENV])
    if (!token || !Number.isSafeInteger(supervisor) || supervisor !== process.ppid)
      throw new Error('Engine source refresh failed: the child has no live supervisor reservation')
    const revision = cleanEngineRevision(sourceRoot)
    if (revision !== process.env[ENGINE_SOURCE_REVISION_ENV])
      throw new Error('Engine source refresh failed: the child did not load the revision prepared by its supervisor')
    const supervised = supervisedChildOf(process.env)
    const by = supervised?.resumeBy
    return withReservedEngineChild(runtimeDir, args.task, supervisor, token, async () => {
      const origin = process.env[ENGINE_SOURCE_ORIGIN_ENV]
      if (!origin || !publicationRepository(origin))
        throw new Error('Engine source refresh failed: the child has no controller source')
      const transportEnv = engineSourceTransport(origin)
      return await runLive(args, loaded, repoRoot, runtimeDir, {
        ...(host.runEngine === undefined ? {} : { engine: host.runEngine }),
        revision,
        publicationOrigin: origin,
        rulingsOwed: by === 'principal',
        ...(supervised === undefined ? {} : { supervised }),
        ...trial,
        source: {
          token,
          supervisor,
          check: () => currentEngineSource(origin, transportEnv),
          ...(by === undefined ? {} : { resumeBy: by })
        }
      })
    })
  }
  const supervised = supervisedChildOf(process.env)
  return runLive(args, loaded, repoRoot, runtimeDir, {
    ...(host.runEngine === undefined ? {} : { engine: host.runEngine }),
    ...(isChild && process.env[ENGINE_RULINGS_OWED_ENV] === '1' ? { rulingsOwed: true } : {}),
    ...(supervised === undefined ? {} : { supervised }),
    ...trial
  })
}

export function engineRejectionExitCode(error: unknown, env: NodeJS.ProcessEnv): number {
  return error instanceof StartupIssueRateLimit &&
    env[ENGINE_CHILD_ENV] === '1' &&
    env[ENGINE_STARTUP_RATE_LIMIT_ENV] === String(ENGINE_STARTUP_RATE_LIMIT_EXIT)
    ? ENGINE_STARTUP_RATE_LIMIT_EXIT
    : 1
}

if (import.meta.main) {
  // The composition root: kernel code reads configuration through the provider this installs, before the run starts.
  installProcess(vinayaProcessIntegration, ['log', 'config', 'checks'])
  const started = async () => {
    assertSettingsValid()
    return main(process.argv.slice(2), liveEngineHost())
  }
  started().then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(engineRejectionExitCode(error, process.env))
    }
  )
}

/**
 * A role launcher whose output schema is rebuilt at every launch: inline for Claude (`--json-schema <json>`),
 * a rewritten file for Codex (`--output-schema <path>`). Any other argument is unchanged.
 */
export function withTurnSchema(
  launcher: RoleLauncher[string],
  generatedDir: string,
  schema: () => Record<string, unknown>
): RoleLauncher[string] {
  return {
    ...launcher,
    buildArgs: (input) => {
      const args = [...launcher.buildArgs(input)]
      const current = schema()
      const inline = args.indexOf('--json-schema')
      if (inline !== -1 && inline + 1 < args.length) args[inline + 1] = JSON.stringify(current)
      const file = args.indexOf('--output-schema')
      if (file !== -1 && file + 1 < args.length) {
        const path = join(generatedDir, 'turn-output.schema.json')
        writeFileSync(path, JSON.stringify(current))
        args[file + 1] = path
      }
      return args
    }
  }
}

/** The live read behind a held verdict's conflict guard: the task's open pull request, polled for mergeability as the Flow's own step polls it. */
/**
 * The reads version 2's published watch makes, built from the task's bound functions (the live forge's where none is
 * bound) and the pull request's head, which is the task branch's head on the remote. The CI conclusion and the failing
 * checks are read strictly through the retrying forge the bound functions carry, and the failing-check read answers
 * with the head it read.
 */
export function versionTwoPublishedWatchReads(
  taskInput: Pick<TaskInput, 'branch' | 'remoteHead' | 'bound'>,
  forge: Pick<EngineForge, 'fetchSettledCiConclusion' | 'fetchFailingCheckRuns'>,
  readSendBack: (pr: number) => { ordinal: number } | null
): Pick<PublishedWatch, 'fetchHeadCiConclusion' | 'readUnconsumedSendBack' | 'readFailingChecks'> {
  const remoteHead = (): string => {
    const head = taskInput.remoteHead?.() ?? null
    if (head === null) throw new Error(`branch ${taskInput.branch} has no head on the remote`)
    return head
  }
  return {
    fetchHeadCiConclusion: () =>
      (taskInput.bound?.fetchSettledCiConclusion ?? forge.fetchSettledCiConclusion)(remoteHead()),
    // The same read the reconcile step of the re-entry makes, so the watch and the Developer's turn agree.
    readUnconsumedSendBack: (pr) => readSendBack(pr),
    readFailingChecks: () => {
      const head = remoteHead()
      return { head, failing: (taskInput.bound?.fetchFailingCheckRuns ?? forge.fetchFailingCheckRuns)(head) }
    }
  }
}

export function heldPullRequestConflictsLive(task: TaskInput | undefined): () => Promise<boolean> {
  return async () => {
    if (!task) return false
    const pr = (task.bound?.findOpenPrForBranch ?? findOpenPrForBranch)(task.branch)
    if (pr === null) return false
    const state = await pollMergeableState(pr.number, {
      ...gatePollOf(task),
      fetchMergeableState: task.bound?.fetchMergeableState ?? fetchMergeableState
    })
    return state === 'CONFLICTING'
  }
}
