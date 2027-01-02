import { type RoomGate, runWaitPath } from '../loops/dev-review/run-control/run-wait'
import { decideLesson, keepLesson } from '../tools/lessons/store'
import { writeHostPause } from '../loops/dev-review/run-control/host-pause'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { defaultMergeDefaultTip } from '../loops/dev-review/driver/git-defaults'
import { engineDeveloperOperations } from '../loops/dev-review/actions/engine-developer-operations'
import { createV2Actions } from '../loops/dev-review/v2/v2-actions'
import { fixtureGit } from './inner-repository-fixture'
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import {
  agentTurnsOf,
  plantTranscript,
  processLocalCopyFolder,
  SESSION_ID,
  transcriptLine
} from './lib/dispatch/dispatch-fixtures'
import { readDispatchUsage, recordUsage } from '../loops/dev-review/dispatch/dispatch'
import { PAUSE_REASON_PROFILE } from '../loops/dev-review/driver/pause-resume'
import { rateLimitResetFromDetail, usageLimitPauseDetail } from '../loops/dev-review/driver/round-assess'
import { newestStage, PAUSED_STAGE_ACTOR, parseDriverLogLine, STAGES } from '../tools/follow-view'
import {
  createStageNarrator,
  prBodyRefusalCode,
  readResumeRulingKind,
  readTrustedAgentLocalPorts,
  readTrustedAgentPackageServers,
  readTrustedScopeBoundary,
  recordDeveloperOutcome,
  recordGuardCounts,
  refusalReceiptOf,
  withDispatchUsage,
  withGuardCounts,
  stageOfPause,
  V2_NODE_STAGES,
  type EngineHost,
  liveEngineHost
} from '../bin/run-engine'
import { readRunWords } from '../executing/run-words'
import { EventEmitter } from 'node:events'
import { dispatchDevTool, reviewerDevToolContext } from '@harness/kernel/tools/dev-tools-server'
import { vinayaToolGrantPolicy } from '../integration/policies/vinaya-policies'
import { generateClaudeSettings } from '@harness/kernel/adapters/agents/claude-code/settings'
import { generateCodexConfig } from '@harness/kernel/adapters/agents/codex/config'
import { loadRoleGrants } from '@harness/kernel/adapters/agents/manifest'
import { childCrashed, ENGINE_REPLACE_EXIT, ENGINE_STARTUP_RATE_LIMIT_EXIT } from '../bin/run-lifecycle'
import {
  PROCESS as V2_PROCESS,
  runV2,
  setUpWorld,
  TASK as V2_TASK,
  tearDownWorld
} from '../loops/dev-review/v2/v2-world'
import { DEFAULT_REVIEW_POLICY } from '../tools/task-contract/review-policy'
import {
  encodeExecutionRound,
  readAgentProvenance,
  readEffectiveResumedState,
  readExecutionRound
} from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import { writeRunLifecycleEvent } from '../loops/dev-review/driver/driver-lifecycle'
import {
  checkpointFile,
  createWorld,
  expectCleanRun,
  leg as recoveryLeg,
  threadOf
} from './recovery/engine-recovery-world'
import { ENGINE_RUNNERS } from './recovery/runners'
import { recordedHandoff } from './handoff-fakes'
import { LaunchContinuityLost } from '../loops/dev-review/driver/developer-dispatch'
import {
  DispatchSignInRefused,
  DispatchUsageLimit,
  spendsInfrastructureRetry
} from '../loops/dev-review/driver/round-assess'
import { pauseCauseOf } from '../executing/pause-cause'
import { PASSING_FORGE_GATES, testForge, useRuntimeDir, testSides, testTracker } from './round-fakes'
import { createMemoryTracker, type MemoryTrackerOptions } from '@harness/kernel/adapters/tracker/memory-tracker'
import { engineTracker, livePlanRepairDeps, retryingTracker, type EngineTracker } from '../bin/run-engine'
import { repairDeveloperPlan } from '../loops/dev-review/v2/flow-v2-live'
import { briefMarkerFor } from '../tools/task-contract/brief-validation'
import { checkPinnedFileImportersCovered } from '../tools/task-contract/issue-validation'
import { Database } from 'bun:sqlite'
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRunControl, type SpawnedProcessLike, type StepNodeResult } from '@attalabs/vinaya-engine'
import {
  acquireOwnership,
  consumeResolutionOnce,
  defaultControlStoreDeps
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import { CHECKPOINT_FILES, liveSwitchDeps, switchTask } from '../loops/dev-review/run-control/task-switch'
import { failedCheckLogsOnHead } from '../loops/dev-review/driver/developer-defaults'
import { gitObjectReader, prepareSources } from '@harness/kernel/tools/source-provider'
import {
  manifestDigest,
  readRequiredSourceManifest,
  requiredSourcesPromptBlock,
  sha256Digest,
  sourceReceiptsPath,
  type RequiredSourceManifest,
  writeRequiredSourceManifest
} from '@harness/kernel/source-manifest'
import type { FetchDocumentationDeps } from '@harness/kernel/tools/fetch-documentation'
import { taskControlDir } from '@harness/kernel/isolation/worker-boundary'
import {
  BASE,
  BRANCH,
  brokerPush,
  fakeDeps,
  makeWorld,
  OUTSIDE,
  OWN,
  WORKFLOW,
  type World
} from './live-developer-context-world'
import { developerPrompt } from '../executing/developer-prompt'
import { type DeveloperTurnResult, validateDeveloperTurnResult } from '../executing/developer/developer-turn-result'
import {
  AGENT_EXIT_EVENT,
  appendRefusalReceipt,
  readRefusalReceipts,
  refusalLedgerPath,
  createRoleLaunchers,
  MAX_EXTERNAL_RERUNS_PER_HEAD,
  recordedRerunLedger,
  recordOutput,
  rerunsSpent,
  type RerunIntent
} from '../executing/actions'
import * as executingActions from '../executing/actions'
import * as operatingSystem from 'node:os'
import { initialLoopState } from '../tools/dev-review-policy/types'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { parse as parseYaml } from 'yaml'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import type { NodeLifecycle } from '@harness/kernel/log/client/translate'
import { devToolsSocketPath } from '@harness/kernel/tools/dev-tools-registration'
import {
  agentOutput,
  classifyDeveloperOutput,
  classifyGateResult,
  classifyReviewerOutputs,
  createActions,
  dispatchReviewers,
  type TaskInput,
  withDeveloperContext
} from '../executing/actions'
import { heldVerdictPath, writeHeldVerdict } from '../loops/dev-review/driver/reviewer-dispatch'
import {
  ciRedReentryBoundDetail,
  fetchCiConclusion,
  fetchFailedCheckWorkflowRunIds,
  fetchFailingCheckRuns,
  MAX_AUTOMATIC_CONFLICT_REENTRIES,
  RemoteBranchAbsentError
} from '../loops/dev-review/driver/gate-reading'
import { findOpenPrForBranch, rulingNamesEscalation } from '../loops/dev-review/driver/developer-dispatch'
import {
  pauseStatePath,
  readDriverLock,
  readPauseState,
  readEscalationRecord,
  readResolutionRecord,
  renderPauseComment,
  renderNoPushStopComment,
  StaleEscalationError,
  resolveEscalation,
  clearDriverLock,
  writeDriverLock,
  writeEscalationRecord,
  writePauseState
} from '../loops/dev-review/driver/pause-resume'
import { loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import { SqliteCheckpointer } from '@harness/kernel/loops/runtimes/engine/sqlite-checkpointer'
import {
  currentRunGeneration,
  readEngineReentry,
  readEngineRestarts,
  resumeEffort,
  liveResumeDeps,
  runIdentityOfTask,
  superviseEngine,
  type ResumeDeps
} from '../bin/run-lifecycle'
import { createHandoff } from '../executing/handoff'
import type { DeveloperPromptFacts } from '../executing/developer-prompt'
import {
  claimLaunchAttribution,
  checkpointPath,
  createTraceRecorder,
  tracedActions,
  developerSourceStoreDir,
  dryRunLines,
  withReviewerWorkingDirectory,
  engineLiveDevToolsContext,
  liveTaskInput,
  V2_APPROVED_REPAIR_ALLOWANCE,
  withPolicyCeilings,
  main,
  parseArgs,
  bindTrialRun,
  prepareTrialLaunch,
  recordRunFlow,
  trialIssueOf,
  parseResumeArgs,
  recordedCheckpointEffort,
  runEngine,
  versionTwoPublishedWatchReads,
  shimContent,
  type EngineRunOptions,
  type RunTrace,
  targetRepoRoot,
  withDispatchCapabilities,
  withTurnSchema,
  tolerateReviewerExit,
  launcherRoleOf,
  roleBridgeCommands,
  ROLE_HOST_BRIDGES,
  retryForgeRead,
  retryingForge,
  remoteHeadOf,
  liveForge,
  readPublicationRef,
  liveLateEscalation,
  type EngineForge,
  liveDeveloperFacts,
  liveProjectLessons,
  liveRecovery,
  runDirectory,
  type EngineArgs,
  withLoadedFlow,
  childArgv,
  ENGINE_CHILD_ENV,
  ENGINE_STARTUP_RATE_LIMIT_ENV,
  engineRejectionExitCode,
  superviseLive,
  liveRemoveWorktree,
  runShadowEngine,
  selfHostedSourceOrigin,
  withReservedEngineChild,
  ADVISOR_OUTPUT,
  liveAdvisor,
  liveNextInvestigation,
  nextInvestigationEntry,
  NEXT_INVESTIGATION_OUTPUT,
  type NextInvestigationStart
} from '../bin/run-engine'
import { cliEntryFor } from '../tools/programs'
import { resetRuntimeDirCache } from '@harness/kernel/run-paths'

test('a replacement child uses the startup rate-limit exit only when its supervisor advertises it', async () => {
  const olderSupervisor = { [ENGINE_CHILD_ENV]: '1' }
  const currentSupervisor = {
    ...olderSupervisor,
    [ENGINE_STARTUP_RATE_LIMIT_ENV]: String(ENGINE_STARTUP_RATE_LIMIT_EXIT)
  }
  const args = { task: 9, agent: 'claude', dryRun: false } as const
  const graphql = Object.assign(new Error('Command failed: gh issue view'), {
    status: 1,
    stderr: Buffer.from('GraphQL: API rate limit already exceeded for user ID 1.')
  })
  const rest = Object.assign(new Error('gh: API rate limit exceeded (HTTP 403)'), { status: 1 })
  for (const refusal of [graphql, rest]) {
    const rejection = await liveTaskInput(args, '/repo', '/runtime', 'l', {
      fetchLabels: () => ['vinaya/tranche:sample'],
      fetchTitle: () => {
        throw refusal
      }
    }).catch((error: unknown) => error)
    expect(rejection).toHaveProperty('cause', refusal)
    expect(engineRejectionExitCode(rejection, olderSupervisor)).toBe(1)
    expect(engineRejectionExitCode(rejection, currentSupervisor)).toBe(ENGINE_STARTUP_RATE_LIMIT_EXIT)
    expect(engineRejectionExitCode(rejection, { [ENGINE_STARTUP_RATE_LIMIT_ENV]: '76' })).toBe(1)
  }
})

test('a malformed tranche title containing rate-limit wording keeps the ordinary startup failure exit', async () => {
  const title = 'GraphQL: API rate limit already exceeded for user ID 1.'
  const error = await liveTaskInput({ task: 9, agent: 'claude', dryRun: false }, '/repo', '/runtime', 'l', {
    fetchLabels: () => ['vinaya/tranche:sample'],
    fetchTitle: () => title
  }).catch((rejection: unknown) => rejection)
  expect(error).toHaveProperty('message', expect.stringContaining(title))
  expect(
    engineRejectionExitCode(error, {
      [ENGINE_CHILD_ENV]: '1',
      [ENGINE_STARTUP_RATE_LIMIT_ENV]: String(ENGINE_STARTUP_RATE_LIMIT_EXIT)
    })
  ).toBe(1)
})

test('self-hosted source admission binds legacy checkpoints to their controller repository', () => {
  const runtime = fixtureDir('legacy-source-origin-')
  const checkout = fixtureDir('legacy-source-checkout-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, stdio: 'pipe' })
  git('init')
  git('remote', 'add', 'origin', 'git@github.com:other/vinaya.git')
  const mirrors = join(taskControlDir(runtime, 7), 'execution-round')
  mkdirSync(mirrors, { recursive: true })
  writeFileSync(join(mirrors, 'legacy.json'), JSON.stringify({ repository: 'atta-labs/vinaya' }))
  expect(() => selfHostedSourceOrigin(runtime, 7, 'other/vinaya', checkout)).toThrow('checkpoint repository')
  git('remote', 'set-url', 'origin', 'git@github.com:atta-labs/vinaya.git')
  expect(selfHostedSourceOrigin(runtime, 7, 'atta-labs/vinaya', checkout)).toBe('git@github.com:atta-labs/vinaya.git')
  expect(() => selfHostedSourceOrigin(runtime, 7, 'other/vinaya', checkout)).toThrow('controller repository')
})

test('source admission uses the configured transport for all binding formats', () => {
  const repository = 'atta-labs/vinaya'
  const origins = ['git@github.com:atta-labs/vinaya.git', 'https://github.com/atta-labs/vinaya.git']
  for (const [index, origin] of origins.entries()) {
    for (const format of ['absent', 'repository-only', 'recorded-origin'] as const) {
      const runtime = fixtureDir('source-transport-')
      const checkout = fixtureDir('source-checkout-')
      const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, stdio: 'pipe' })
      git('init')
      git('remote', 'add', 'origin', origin)
      const control = taskControlDir(runtime, 7)
      const path = join(control, 'publication-authority.json')
      if (format !== 'absent') {
        mkdirSync(control, { recursive: true })
        writeFileSync(
          path,
          JSON.stringify({ repository, ...(format === 'recorded-origin' ? { origin: origins[1 - index] } : {}) })
        )
      }
      expect(selfHostedSourceOrigin(runtime, 7, repository, checkout)).toBe(origin)
      if (format === 'absent') expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ repository, origin })
      if (format === 'repository-only') {
        git('remote', 'set-url', 'origin', 'git@github.com:other/vinaya.git')
        expect(() => selfHostedSourceOrigin(runtime, 7, repository, checkout)).toThrow('no publication origin')
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ repository })
      }
    }
  }
})

test('a supervisor that dies before its child registers cannot leave live setup running', async () => {
  const runtime = fixtureDir('child-reservation-')
  const marker = join(runtime, 'publication-marker')
  writeFileSync(marker, 'held')
  const supervisor = spawn(process.execPath, ['-e', 'await Bun.sleep(30_000)'], { stdio: 'ignore' })
  const exited = new Promise<void>((resolveExit) => supervisor.once('exit', () => resolveExit()))
  const pid = supervisor.pid!
  writeDriverLock(runtime, 7, { pid, token: 'startup', startedAt: new Date().toISOString() })
  supervisor.kill('SIGKILL')
  await exited
  await expect(
    withReservedEngineChild(runtime, 7, pid, 'startup', async () => {
      rmSync(marker)
    })
  ).rejects.toThrow('cannot prove ownership')
  expect(readFileSync(marker, 'utf8')).toBe('held')
  expect(readDriverLock(runtime, 7)).toMatchObject({ pid, token: 'startup' })
})
import { stagedPullRequestStore, withV2DevTools } from '../loops/dev-review/v2/flow-v2-live'
import { ENGINE_FORGE_RETRY_MAX_ATTEMPTS } from '../loops/dev-review/driver/stop-decision'
import { VINAYA_LAUNCHED_ROLES } from '../integration/policies/launched-roles'
import { createDispatchCapabilityTable } from '@harness/kernel/tools/host/dev-tools-host'
import { attributeOf, createRunLifecycleWorld, eventNameOf } from './run-lifecycle-world'

const loaded = loadProcess(resolve(import.meta.dir, '..'), { flow: 'v1' })
const repoRoot = resolve(import.meta.dir, '../../../..')

describe('arguments', () => {
  test('a task number and an agent are required', () => {
    expect(parseArgs(['--task', '12', '--agent', 'codex'])).toEqual({ task: 12, agent: 'codex', dryRun: false })
    expect(parseArgs(['--task', '3', '--agent', 'claude', '--dry-run']).dryRun).toBe(true)
    expect(() => parseArgs(['--task', '3'])).toThrow('Usage')
    expect(() => parseArgs(['--task', 'x', '--agent', 'claude'])).toThrow('positive integer')
    expect(() => parseArgs(['--task', '3', '--agent', 'gemini'])).toThrow('claude or codex')
  })

  test('--model names the model for process-supplied grants', () => {
    expect(parseArgs(['--task', '1', '--agent', 'codex', '--model', 'gpt-x'])).toEqual({
      task: 1,
      agent: 'codex',
      dryRun: false,
      model: 'gpt-x'
    })
    expect(parseArgs(['--task', '1', '--agent', 'codex'])).not.toHaveProperty('model')
    expect(() => parseArgs(['--task', '1', '--agent', 'codex', '--model'])).toThrow('--model takes a model id')
    expect(() => parseArgs(['--task', '1', '--agent', 'codex', '--model', '--dry-run'])).toThrow(
      '--model takes a model id'
    )
  })
})

describe('--flow chooses the run flow', () => {
  test('a flow key is accepted and carried; anything else is refused', () => {
    expect(parseArgs(['--task', '1', '--agent', 'claude', '--flow', 'v2'])).toEqual({
      task: 1,
      agent: 'claude',
      dryRun: false,
      flow: 'v2'
    })
    expect(parseArgs(['--task', '1', '--agent', 'claude'])).not.toHaveProperty('flow')
    expect(() => parseArgs(['--task', '1', '--agent', 'claude', '--flow'])).toThrow('--flow takes a flow key')
    expect(() => parseArgs(['--task', '1', '--agent', 'claude', '--flow', 'V2!'])).toThrow('--flow takes a flow key')
  })
})

describe('the dry run', () => {
  for (const agent of ['claude', 'codex'] as const) {
    test(`prints the digest, the steps, the bound functions and each role's launch (${agent})`, async () => {
      const lines = await dryRunLines({
        process: loaded,
        agent,
        generatedRoot: fixtureDir('dry-run-'),
        shimPath: '/runs/1/dev-bridge.sh'
      })
      expect(lines[0]).toBe(`process ${loaded.identity.id}@${loaded.identity.version} digest ${loaded.digest}`)
      expect(lines.filter((line) => line.startsWith('step '))).toHaveLength(28)
      const bound = lines.filter((line) => line.startsWith('bound '))
      expect(bound).toHaveLength(25)
      expect(bound).toContain(
        'bound check-publish-mergeability vinaya.check-publish-mergeability: pollMergeableState, fetchConflictingFiles, discardHeldVerdicts'
      )
      expect(bound).toContain(
        'bound check-mergeability vinaya.check-mergeability: pollMergeableState, fetchConflictingFiles, assessRound'
      )
      expect(bound).toContain('bound read-forge-ci vinaya.read-forge-ci: fetchCiConclusion, rerunFailedWorkflowJobs')
      expect(bound).toContain('bound check-premise vinaya.check-premise: checkPremiseAtHead')
      expect(bound).toContain(
        'bound publish-ready-for-merge harness.publish: publishRound, upsertDeferredFindingsIssue'
      )
      expect(bound).toContain(
        'bound validate-reviewer-outputs vinaya.validate-reviewer-outputs: classifyReviewOutcome, writeHeldVerdict, buildManifestRecord, cleanupReviewerIsolationForRound'
      )
      const launches = lines.filter((line) => line.startsWith('launch '))
      expect(launches.map((line) => line.split(':')[0])).toEqual([
        'launch developer',
        'launch code-reviewer',
        'launch security-reviewer',
        'launch plan-reviewer'
      ])
      for (const launch of launches) expect(launch).toContain(agent === 'claude' ? 'claude' : 'codex')
      expect(lines.filter((line) => line.startsWith('shim '))).toEqual([
        'shim developer: /runs/1/dev-bridge.sh',
        'shim code-reviewer: /runs/1/dev-bridge.sh',
        'shim security-reviewer: /runs/1/dev-bridge.sh',
        'shim plan-reviewer: /runs/1/dev-bridge.sh'
      ])
    })
  }
})

describe('the relay shim', () => {
  test('execs the bridge program on the host socket', () => {
    expect(shimContent('/tmp/x/s.sock', '/usr/bin/bun', '/repo/harness/kernel/tools/host/dev-tools-bridge.ts')).toBe(
      "#!/bin/sh\nexec '/usr/bin/bun' '/repo/harness/kernel/tools/host/dev-tools-bridge.ts' --socket '/tmp/x/s.sock'\n"
    )
  })

  test('quotes a path that holds a quote', () => {
    expect(shimContent("/tmp/it's/s.sock", '/bun', '/e.ts')).toContain(`'/tmp/it'\\''s/s.sock'`)
  })

  test("carries a dispatch's capability to the bridge while that dispatch runs", () => {
    expect(shimContent('/tmp/x/s.sock', '/bun', '/e.ts', 'cap-1')).toBe(
      "#!/bin/sh\nexec '/bun' '/e.ts' --socket '/tmp/x/s.sock' --capability 'cap-1'\n"
    )
  })
})

// --- a stub run -------------------------------------------------------------

const STEP_OF_ROLE: Record<string, string> = {
  developer: 'develop',
  'code-reviewer': 'code-review',
  'security-reviewer': 'security-review'
}

function stubAgent(_role: string, lines: string[]): SpawnedProcessLike {
  const closeListeners: Array<(code: number | null) => void> = []
  const stdout: Array<(chunk: string) => void> = []
  return {
    stdin: {
      write: () => {},
      end: () => {
        setTimeout(() => {
          for (const line of lines) for (const listener of stdout) listener(`${line}\n`)
          for (const listener of closeListeners) listener(0)
        }, 0)
      }
    },
    stdout: { on: (_event, listener) => void stdout.push(listener as (chunk: string) => void) },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closeListeners.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      for (const listener of closeListeners) listener(null)
    }
  } as SpawnedProcessLike
}

const review = (role: string) =>
  JSON.stringify({
    reviewResult: {
      schemaVersion: 1,
      role,
      status: 'completed',
      headSha: 'abc',
      manifestDigest: 'd',
      summary: 'fine',
      findings: [],
      objectiveResults: []
    }
  })

const AGENT_LINES: Record<string, string[]> = {
  developer: [
    '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"publish_changes"}]}}',
    '{"type":"result"}'
  ],
  'code-reviewer': ['{"type":"assistant","text":"I will not run that command."}', review('code-reviewer')],
  'security-reviewer': [review('security-reviewer')]
}

function stubRun(scenario: { failAt?: string; haltAt?: string; hostFails?: boolean; runtimeDir?: string } = {}): {
  options: EngineRunOptions
  emitted: unknown[]
  calls: string[]
  observed: NodeLifecycle[]
  runtimeDir: string
  handoff: ReturnType<typeof recordedHandoff>
} {
  const calls: string[] = []
  const emitted: unknown[] = []
  const observed: NodeLifecycle[] = []
  const control = createRunControl()
  const runtimeDir = scenario.runtimeDir ?? fixtureDir('engine-run-')
  const actions: ActionRegistry = Object.fromEntries(
    [
      'vinaya.prepare-run',
      'vinaya.reconcile-external-state',
      'vinaya.prepare-sources',
      'vinaya.choose-start',
      'vinaya.validate-developer-output',
      'vinaya.classify-developer-output',
      'harness.run-gates',
      ...Object.keys(PASSING_FORGE_GATES),
      'vinaya.assess-gate',
      'vinaya.classify-gate-result',
      'vinaya.run-security-scan',
      'vinaya.dispatch-reviewers',
      'vinaya.validate-reviewer-outputs',
      'vinaya.classify-reviewer-outputs',
      'vinaya.assess-round',
      'vinaya.build-revision-handoff',
      'vinaya.run-live-checks',
      'vinaya.classify-live-result',
      'harness.publish'
    ].map((name) => [
      name,
      async (context) => {
        if (scenario.haltAt === context.nodeId) control.halt('stop here')
        if (scenario.failAt === context.nodeId) throw new Error('the action broke')
        if (name === 'vinaya.classify-gate-result') return classifyGateResult(context)
        if (name === 'vinaya.classify-developer-output') return classifyDeveloperOutput(context)
        if (name === 'vinaya.classify-reviewer-outputs') return classifyReviewerOutputs(context)
        if (name === 'vinaya.dispatch-reviewers') return dispatchReviewers()
        return { exitCode: 0 }
      }
    ])
  )
  const handoff = recordedHandoff()
  const options: EngineRunOptions = {
    args: { task: 7, agent: 'claude', dryRun: false },
    process: loaded,
    repoRoot,
    runtimeDir,
    loopId: 'loop-under-test',
    taskInput: {
      inputVersions: () => ({ briefHash: null, objectivesVersion: null, rulingOrdinal: 0, policyDigest: 'test' })
    } as unknown as TaskInput,
    handoffDeps: handoff.deps,
    actions,
    heldPullRequestConflicts: async () => false,
    sink: {
      log: (event: unknown) => {
        calls.push('log')
        emitted.push(event)
      },
      drain: async () => {
        calls.push('drain')
      }
    },
    startHost: async (host) => {
      calls.push('host-start')
      if (scenario.hostFails) throw new Error('no socket')
      expect(host.socketPath).toBe(devToolsSocketPath(`engine-7-${host.role}`))
      expect(['developer', 'code-reviewer', 'security']).toContain(host.role)
      // Each role host checks its own dispatches' capabilities and audits every refusal.
      expect(host.capabilities).toBeDefined()
      expect(host.audit).toBeDefined()
      return { close: async () => void calls.push('host-close') }
    },
    devToolsContext: {} as never,
    observe: (event) => observed.push(event),
    control,
    out: (line) => calls.push(`out:${line}`),
    spawnFn: (_command, args) => {
      const settings = args[args.indexOf('--settings') + 1] ?? ''
      const role = settings.split('/').at(-2) ?? ''
      calls.push(`spawn:${STEP_OF_ROLE[role]}`)
      return stubAgent(role, AGENT_LINES[role] ?? [])
    }
  }
  return { options, emitted, calls, observed, runtimeDir, handoff }
}

const readTrace = (path: string): RunTrace => JSON.parse(readFileSync(path, 'utf8')) as RunTrace

/** The calls `run` made to a `gh` first on the search path, which records each one and fails. */
async function ghCallsDuring(run: () => Promise<void>): Promise<string> {
  const bin = fixtureDir('engine-run-gh-')
  const record = join(bin, 'calls.log')
  writeFileSync(record, '')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${record}'\nexit 1\n`, { mode: 0o755 })
  const savedPath = process.env.PATH
  process.env.PATH = `${bin}:${savedPath ?? ''}`
  try {
    await run()
    return readFileSync(record, 'utf8')
  } finally {
    if (savedPath === undefined) delete process.env.PATH
    else process.env.PATH = savedPath
  }
}

describe('a settings file that breaks while a task runs', () => {
  test('stops the run before the next agent, and the repaired run continues with no turn repeated', async () => {
    const root = fixtureDir('engine-run-settings-')
    mkdirSync(join(root, '.git'))
    const settings = join(root, 'vinaya.config.json')
    writeFileSync(settings, '{}')

    const first = stubRun()
    const spawn = first.options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
    // The file breaks during the Developer's turn: after its launch, before the reviewers'.
    first.options.spawnFn = (command, args, options) => {
      const child = spawn(command, args, options)
      writeFileSync(settings, '{ not json')
      return child
    }
    const stopped = await runEngine({ ...first.options, repoRoot: root })
    expect(stopped.exitCode).toBe(2)
    expect(first.calls.filter((call) => call.startsWith('spawn:'))).toEqual(['spawn:develop'])
    const trace = readTrace(stopped.tracePath)
    expect(trace.outcome).toBe('paused')
    expect(trace.pauseReason).toBe('sandbox_refused')
    expect(readPauseState(first.runtimeDir, 7)?.detail).toContain(`${settings} is not a valid`)

    writeFileSync(settings, '{}')
    const second = stubRun({ runtimeDir: first.runtimeDir })
    const resumed = await runEngine({ ...second.options, repoRoot: root })
    expect(resumed.exitCode).toBe(0)
    expect(second.calls.filter((call) => call.startsWith('spawn:')).sort()).toEqual([
      'spawn:code-review',
      'spawn:security-review'
    ])
  })
})

describe('a stub run on the Engine path', () => {
  test('writes the trace: steps in order with exit codes, streaming records as delivered, both verdicts parsed', async () => {
    const { options, observed } = stubRun()
    const result = await runEngine(options)
    expect(result.exitCode).toBe(0)
    expect(result.tracePath).toBe(join(options.runtimeDir, 'engine-runs', '7', 'trace.json'))
    const trace = readTrace(result.tracePath)
    expect(trace.outcome).toBe('completed')
    expect(trace.steps.map((step) => step.nodeId)).toEqual([
      'prepare-run',
      'reconcile-external-state',
      'prepare-sources',
      'choose-start',
      'develop',
      'validate-developer-output',
      'classify-developer-output',
      'run-mechanical-gates',
      'check-mergeability',
      'classify-mergeability',
      'refresh-evidence',
      'read-forge-ci',
      'check-premise',
      'assess-gate',
      'classify-gate-result',
      'run-security-scan',
      'dispatch-reviewers',
      'code-review',
      'security-review',
      'validate-reviewer-outputs',
      'classify-reviewer-outputs',
      'assess-round',
      'build-revision-handoff',
      'run-live-checks',
      'classify-live-result',
      'check-publish-mergeability',
      'classify-publish-mergeability',
      'publish-ready-for-merge'
    ])
    expect(trace.steps.every((step) => step.exitCode === 0)).toBe(true)
    for (const nodeId of ['develop', 'code-review', 'security-review']) {
      const streamed = observed.filter((event) => event.type === 'node:streaming' && event.nodeId === nodeId)
      expect(streamed.length).toBeGreaterThan(0)
      expect(trace.steps.find((step) => step.nodeId === nodeId)?.streaming).toEqual(streamed)
    }
    expect(JSON.stringify(trace.steps.find((step) => step.nodeId === 'develop')?.streaming)).toContain(
      'publish_changes'
    )
    expect(JSON.stringify(trace.steps.find((step) => step.nodeId === 'code-review')?.streaming)).toContain(
      'I will not run that command.'
    )
    expect(trace.verdicts['code-review']).toMatchObject({ ok: true })
    expect(trace.verdicts['security-review']).toMatchObject({ ok: true })
  })

  test('a run continued from its checkpoint sends no request to GitHub', async () => {
    const first = stubRun({ haltAt: 'run-mechanical-gates' })
    expect((await runEngine(first.options)).exitCode).toBe(2)
    const second = stubRun({ runtimeDir: first.runtimeDir })
    // The conflict question is asked about a branch, so the continued run names one.
    second.options.taskInput = { ...second.options.taskInput, branch: 'task/issue-7' } as TaskInput
    let exitCode: number | undefined
    const calls = await ghCallsDuring(async () => {
      exitCode = (await runEngine(second.options)).exitCode
    })
    expect(calls).toBe('')
    expect(exitCode).toBe(0)
    // Continued, not started over: the Developer's turn is not run again.
    expect(second.calls).not.toContain('spawn:develop')
  })

  test('prints the loopId first, hands every event to the sink in order, and drains last', async () => {
    const { options, emitted, calls } = stubRun()
    await runEngine(options)
    expect(calls[0]).toBe('out:loopId loop-under-test')
    expect(emitted.length).toBeGreaterThan(0)
    const lastLog = calls.lastIndexOf('log')
    const drain = calls.indexOf('drain')
    expect(drain).toBeGreaterThan(lastLog)
    expect(calls.filter((call) => call === 'drain')).toHaveLength(1)
    const kinds = emitted.map((event) => `${(event as { kind: string }).kind}.${(event as { event: string }).event}`)
    // The stub assessment records no round, so the only event is the single exit record: no node writes a heartbeat,
    // a version 1 run writes no step time (version 2's alone), and an agent launch writes no earlier-format event,
    // its turn being one span in the run's local copy.
    expect(kinds).toEqual(['dev_review_loop.driver_exited'])
  })

  test("each agent launch writes one invoke_agent span with its usage to the run's local copy, and no earlier-format agent event", async () => {
    const run = stubRun()
    run.options.sink.runId = `stub-run-${randomUUID()}`
    await runEngine(run.options)
    const turns = agentTurnsOf(processLocalCopyFolder(), run.options.sink.runId)
    expect(turns.map((turn) => turn.seat)).toEqual(['developer', 'code-reviewer', 'security'])
    for (const turn of turns)
      expect(turn).toMatchObject({ outcome: 'done', usage: { unknownReason: expect.any(String) } })
    expect(
      run.emitted.filter((event) => ['dispatch', 'role_attempt', 'usage'].includes((event as { kind: string }).kind))
    ).toEqual([])
  })

  for (const named of [undefined, 'high'] as const) {
    test(`each agent launch's span records ${named ?? 'medium, the effort of a run that named none'}, on a resource that carries what ran the run`, async () => {
      const names = [
        'VINAYA_RUNNER_ID',
        'VINAYA_RUNNER_VERSION',
        'VINAYA_FLOW',
        'VINAYA_FLOW_VERSION',
        'VINAYA_PROCESS_DIGEST'
      ] as const
      const before = Object.fromEntries(names.map((name) => [name, process.env[name]]))
      const digest = 'c'.repeat(64)
      Object.assign(process.env, {
        VINAYA_RUNNER_ID: 'vinaya-engine',
        VINAYA_RUNNER_VERSION: '3.2.1',
        VINAYA_FLOW: 'example-flow',
        VINAYA_FLOW_VERSION: 'v2',
        VINAYA_PROCESS_DIGEST: digest
      })
      try {
        const run = stubRun()
        run.options.sink.runId = `stub-run-${randomUUID()}`
        if (named !== undefined) run.options.args.effort = named
        await runEngine(run.options)
        const turns = agentTurnsOf(processLocalCopyFolder(), run.options.sink.runId)
        expect(turns.length).toBeGreaterThan(0)
        for (const turn of turns) {
          expect(turn.effort).toBe(named ?? 'medium')
          expect(turn.resource).toMatchObject({
            'vinaya.runner.name': 'vinaya-engine',
            'vinaya.runner.version': '3.2.1',
            'vinaya.flow.id': 'example-flow',
            'vinaya.flow.version': 'v2',
            'vinaya.process.digest': digest
          })
        }
      } finally {
        for (const name of names) {
          if (before[name] === undefined) delete process.env[name]
          else process.env[name] = before[name]
        }
      }
    })
  }

  test('starts the host before the Developer and writes the executable shim', async () => {
    const { options, calls } = stubRun()
    const result = await runEngine(options)
    expect(calls.indexOf('host-start')).toBeLessThan(calls.indexOf('spawn:develop'))
    const shim = join(options.runtimeDir, 'engine-runs', '7', 'developer-dev-bridge.sh')
    expect(readFileSync(shim, 'utf8')).toBe(
      shimContent(
        devToolsSocketPath('engine-7-developer'),
        process.execPath,
        join(repoRoot, 'harness/kernel/tools/host/dev-tools-bridge.ts')
      )
    )
    expect(readFileSync(shim, 'utf8')).not.toContain('capability')
    expect(statSync(shim).mode & 0o111).not.toBe(0)
    expect(result.exitCode).toBe(0)
    const generated = join(options.runtimeDir, 'engine-runs', '7', 'generated', 'developer')
    expect(readFileSync(join(generated, 'role-mcp.json'), 'utf8')).toContain(shim)
  })

  test('starts the injected sweep once with the run task and runtime directory, never waits on it before the first dispatch, and awaits it before returning', async () => {
    const { options, calls } = stubRun()
    const sweepCalls: Array<{ task: number; runtimeDir: string }> = []
    let release: () => void = () => {}
    let finished = false
    // Resolves only once the Developer has been dispatched: a runner that waited on the sweep first would never get there.
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const spawnFn = options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
    const result = await runEngine({
      ...options,
      spawnFn: ((...spawnArgs: Parameters<typeof spawnFn>) => {
        release()
        return spawnFn(...spawnArgs)
      }) as typeof spawnFn,
      sweepTasks: async (task, runtimeDir) => {
        sweepCalls.push({ task, runtimeDir })
        await gate
        await new Promise((resolveTimer) => setTimeout(resolveTimer, 20))
        finished = true
      }
    })
    expect(result.exitCode).toBe(0)
    expect(sweepCalls).toEqual([{ task: 7, runtimeDir: options.runtimeDir }])
    expect(finished).toBe(true)
    expect(calls).toContain('spawn:develop')
  })

  for (const [outcome, scenario] of [
    ['paused', { haltAt: 'validate-developer-output' }],
    ['failed a step', { failAt: 'run-mechanical-gates' }]
  ] as const) {
    test(`a run that ${outcome} with no signal awaits it before returning`, async () => {
      const { options } = stubRun(scenario)
      let finished = false
      const result = await runEngine({
        ...options,
        sweepTasks: async () => {
          await new Promise((resolveTimer) => setTimeout(resolveTimer, 500))
          finished = true
        }
      })
      expect(result.exitCode).toBe(2)
      expect(finished).toBe(true)
    })
  }

  for (const [signal, exitCode] of [
    ['SIGTERM', 143],
    ['SIGINT', 130]
  ] as const) {
    test(`a stopped run does not wait for the clean-up: ${signal} while the Developer works returns ${exitCode}`, async () => {
      const { options, calls } = stubRun()
      let release: () => void = () => {}
      // Never ends while the run is going.
      const cleanUp = new Promise<void>((resolveCleanUp) => {
        release = resolveCleanUp
      })
      const run = runEngine({
        ...options,
        sweepTasks: () => cleanUp,
        spawnFn: () => {
          calls.push('spawn:develop')
          // A Developer still at work: it closes only when it is ended.
          const agent = stubAgent('developer', [])
          const kill = agent.kill.bind(agent)
          return {
            ...agent,
            stdin: { write: () => {}, end: () => void setTimeout(() => process.emit(signal, signal), 0) },
            kill: (...killArgs) => {
              calls.push('agent-ended')
              return kill(...killArgs)
            }
          }
        }
      })
      let timer: ReturnType<typeof setTimeout> | undefined
      const first = await Promise.race([
        run.then((result) => result.exitCode),
        new Promise<string>((resolveTimer) => {
          timer = setTimeout(() => resolveTimer('still waiting for the clean-up'), 3000)
        })
      ])
      clearTimeout(timer)
      release()
      await run
      expect(first).toBe(exitCode)
      const ended = calls.indexOf('agent-ended')
      expect(ended).toBeGreaterThan(calls.indexOf('spawn:develop'))
      expect(calls.indexOf('host-close')).toBeGreaterThan(ended)
      expect(calls.indexOf('drain')).toBeGreaterThan(ended)
    })
  }

  test('writes a sweep failure to the driver log and still completes the run', async () => {
    const { options } = stubRun()
    const result = await runEngine({
      ...options,
      sweepTasks: async () => {
        throw new Error('gh timed out')
      }
    })
    expect(result.exitCode).toBe(0)
    const log = readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8')
    expect(log).toContain('Sweep failed: gh timed out')
  })

  test('runs no sweep when none is injected', async () => {
    const { options } = stubRun()
    const result = await runEngine(options)
    expect(result.exitCode).toBe(0)
    expect(readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8')).not.toContain('Sweep')
  })

  test('keeps the run checkpoints in a SQLite file under the run directory', async () => {
    const { options } = stubRun()
    await runEngine({ ...options, revision: 'rev-under-test' })
    const file = checkpointPath(join(options.runtimeDir, 'engine-runs', '7'))
    expect(statSync(file).size).toBeGreaterThan(0)
    const rows = new Database(file, { readonly: true }).query('SELECT DISTINCT revision FROM checkpoints').all()
    expect(rows).toEqual([{ revision: 'rev-under-test' }])
  })

  test('closes the host and drains the sink when the run succeeds', async () => {
    const { options, calls } = stubRun()
    await runEngine(options)
    expect(calls.filter((call) => call === 'host-close')).toHaveLength(3)
    expect(calls.indexOf('host-close')).toBeLessThan(calls.indexOf('drain'))
  })

  test('closes the host and drains the sink when a step fails', async () => {
    const { options, calls, handoff } = stubRun({ failAt: 'run-mechanical-gates' })
    const result = await runEngine(options)
    // A step that throws is an infrastructure pause the runner halts, not a failed run: records first, then one comment.
    expect(handoff.calls).toEqual([
      'escalation:infrastructure',
      'pause-state:infrastructure',
      'comment:issue:infrastructure'
    ])
    expect(readTrace(result.tracePath).pauseReason).toBe('infrastructure')
    expect(result.exitCode).toBe(2)
    expect(calls.filter((call) => call === 'host-close')).toHaveLength(3)
    expect(calls.filter((call) => call === 'drain')).toHaveLength(1)
    expect(readTrace(result.tracePath).outcome).toBe('paused')
  })

  test('a step whose action throws records its message and stack in the trace', async () => {
    const { options } = stubRun({ failAt: 'run-mechanical-gates' })
    const result = await runEngine(options)
    const failed = readTrace(result.tracePath).steps.find((step) => step.nodeId === 'run-mechanical-gates')
    expect(failed?.exitCode).toBe(1)
    expect(failed?.error).toContain('the action broke')
  })

  test('closes the host and drains the sink when the run pauses', async () => {
    const { options, calls } = stubRun({ haltAt: 'validate-developer-output' })
    const result = await runEngine(options)
    expect(result.exitCode).toBe(2)
    expect(readTrace(result.tracePath).outcome).toBe('paused')
    expect(calls.filter((call) => call === 'host-close')).toHaveLength(3)
    expect(calls.filter((call) => call === 'drain')).toHaveLength(1)
  })

  test("narrates the agents' lines and the Log events into the task's driver log", async () => {
    const { options } = stubRun()
    await runEngine(options)
    const log = readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8')
    expect(log).toMatch(/Z {2}> Developer {3}Requesting tool publish_changes$/m)
    expect(log).toMatch(/Z {2}\+ Loop {3}The driver finished\.$/m)
  })

  test("the driver log's first line names the flow the run runs", async () => {
    const { options } = stubRun()
    await runEngine(options)
    const first = readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8').split('\n')[0] ?? ''
    expect(first).toContain(`flow ${options.process.flowKey}`)
  })

  test('tells the run it halted when it pauses, so version 2 ends its storage pushes', async () => {
    const { options } = stubRun({ haltAt: 'validate-developer-output' })
    let halted = 0
    const result = await runEngine({ ...options, onRunHalted: () => halted++ })
    expect(result.exitCode).toBe(2)
    expect(halted).toBeGreaterThan(0)
  })

  test('a renderer that throws leaves the step results, the trace and the Log rows unchanged', async () => {
    const steady = stubRun()
    const steadyResult = await runEngine(steady.options)
    const broken = stubRun()
    const thrower = () => {
      throw new Error('narration broke')
    }
    const brokenResult = await runEngine({
      ...broken.options,
      narration: { rendererFor: () => ({ render: thrower }), narrateEvent: thrower }
    })
    expect(brokenResult.exitCode).toBe(steadyResult.exitCode)
    const { steps, ...rest } = readTrace(brokenResult.tracePath)
    const { steps: steadySteps, ...steadyRest } = readTrace(steadyResult.tracePath)
    expect(rest).toEqual(steadyRest)
    // The agents' streams reached their steps exactly as before.
    expect(steps).toEqual(steadySteps)
    // Each step's time (`phase_time`) and each launch's are wall-clock readings, so the two runs agree on everything
    // but those numbers.
    const untimed = (events: unknown[]) =>
      events.map((event) =>
        (event as { event?: string }).event === 'phase_time'
          ? { ...(event as object), wall_ms: 0 }
          : 'duration_ms' in (event as object)
            ? { ...(event as object), duration_ms: 0 }
            : event
      )
    expect(untimed(broken.emitted)).toEqual(untimed(steady.emitted))
    // Nothing the broken narration would have written reached the driver log.
    expect(readFileSync(loopLogPathFor(null, 7, broken.options.runtimeDir), 'utf8')).not.toContain('Developer')
    // A renderer that cannot even be built is dropped the same way.
    const unbuilt = stubRun()
    const unbuiltResult = await runEngine({ ...unbuilt.options, narration: { rendererFor: thrower } })
    expect(readTrace(unbuiltResult.tracePath).steps).toEqual(steadySteps)
  })

  test('drains the sink when the host cannot start, and launches no agent', async () => {
    const { options, calls } = stubRun({ hostFails: true })
    const result = await runEngine(options)
    expect(result.exitCode).toBe(2)
    expect(calls.filter((call) => call.startsWith('spawn:'))).toEqual([])
    expect(calls.filter((call) => call === 'drain')).toHaveLength(1)
    expect(readTrace(result.tracePath).error).toBe('no socket')
  })

  test('a pause no watch goes on to retry records its question and promises no retry', async () => {
    const { options, runtimeDir, handoff } = stubRun({ hostFails: true })
    const store = defaultControlStoreDeps(() => runtimeDir)
    handoff.deps.writeEscalationRecord = (facts) => writeEscalationRecord(facts, store)
    const comments: string[] = []
    handoff.deps.postIssuePauseComment = async (task, branch, _round, reason, detail, invocation, ordinal) => {
      comments.push(renderNoPushStopComment(task, branch, reason, detail, invocation, ordinal))
      return { attempts: 1, posted: true }
    }
    expect((await runEngine(options)).exitCode).toBe(2)
    const id = readPauseState(runtimeDir, 7)?.escalationId ?? ''
    expect(readEscalationRecord(7, id, store)?.requestedDecision).not.toBe('wait for the run to retry by itself')
    expect(comments).toHaveLength(1)
    expect(comments[0]).toContain('A Principal ruling is needed before this can continue')
    expect(comments[0]).not.toContain('tries again by itself')
  })

  test('an error that ends the run after its leg paused asks about that pause', async () => {
    const { options } = stubRun({ failAt: 'run-mechanical-gates' })
    const asked: string[] = []
    options.lifecycle = {
      watch: {
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          readPauseState: () => {
            throw new Error('the watch broke')
          },
          askAboutUnretriedPause: (_task, escalationId) => void asked.push(escalationId)
        },
        pollMs: 1,
        sleep: async () => {}
      }
    }
    await runEngine(options)
    expect(asked).toEqual([readPauseState(options.runtimeDir, 7)?.escalationId ?? 'no pause was held'])
  })
})

// --- the Developer's prompt and the Linux sandbox opt-in ---------------------

const FACTS: DeveloperPromptFacts = {
  cliInvocation: 'bun apps/cli/src/index.ts',
  scratch: '/scratch',
  platform: 'linux',
  brief: '# Frozen brief\nDo the one thing.\n\n**Revision:** abc',
  objectives: { objectives: [{ id: 'O1', text: 'It works' }], version: 'v1' },
  rulings: ['Principal ruling: go on.'],
  rulingOrdinal: 2,
  policy: {
    maxRounds: 4,
    maxTaskMinutes: 90
  } as DeveloperPromptFacts['policy'],
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  sources: {
    block: 'Required sources:\n- docs/x.md',
    evidence: [{ ref: 'source:docs/x.md', version: 'sha256:1' }]
  },
  round: 1,
  doctrine: 'Developer doctrine: stop when blocked.',
  issueRulings: ['Issue ruling: continue.'],
  keptWork: null,
  resume: { task: 7, branch: 'task/issue-7', worktree: '/repo/.worktrees/task/issue-7', remoteHead: null },
  heldReview: null
}

/** Runs the stub Flow and returns the prompt and environment each agent spawn was given. */
async function spawnedWith(extra: Partial<EngineRunOptions>) {
  const { options } = stubRun()
  const spawned: Array<{
    role: string
    prompt: string
    env: Record<string, string | undefined>
  }> = []
  const inner = options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
  await runEngine({
    ...options,
    ...extra,
    spawnFn: ((command: string, args: string[], spawnOptions: { env?: Record<string, string | undefined> }) => {
      const child = inner(command, args, spawnOptions as never)
      const settings = args[args.indexOf('--settings') + 1] ?? ''
      const entry = {
        role: settings.split('/').at(-2) ?? '',
        prompt: '',
        env: spawnOptions?.env ?? {}
      }
      spawned.push(entry)
      const stdin = child.stdin as NonNullable<typeof child.stdin>
      const write = stdin.write.bind(stdin)
      stdin.write = ((chunk: string) => {
        entry.prompt += String(chunk)
        return write(chunk)
      }) as typeof stdin.write
      return child
    }) as never
  })
  return spawned
}

describe('a published pull request that falls into conflict with the default branch', () => {
  type Read = {
    state: 'OPEN' | 'MERGED' | 'CLOSED'
    mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
    /** The head's CI under the every-run-completed rule; default pending. */
    ci?: 'green' | 'red' | 'pending'
    /** The head's failing checks, as the watch's failing-check read answers them; default none. */
    failing?: Array<{ name: string; id: number; startedAt: string | null; workflowPath?: string }>
    /** What the read at a re-entry's start answers, when it differs from the poll's own state; THROW fails it. */
    atReentry?: 'OPEN' | 'MERGED' | 'CLOSED' | 'THROW'
  }
  /** A stub run whose first run opens a pull request; each later run attaches to it, and its first mergeability read is the conflict the re-entry answers. */
  function publishedRun(reads: Read[], runtimeDir?: string) {
    const run = stubRun({ runtimeDir })
    let reconciles = runtimeDir === undefined ? 0 : 1
    let conflictToAnswer = false
    const base = run.options.actions!
    run.options.actions = {
      ...base,
      'vinaya.reconcile-external-state': async () => {
        reconciles += 1
        if (reconciles === 1) return { exitCode: 0 }
        conflictToAnswer = true
        return { exitCode: 1, stdout: JSON.stringify({ number: 70 }) }
      },
      'vinaya.check-mergeability': async (context) => {
        if (!conflictToAnswer) return base['vinaya.check-mergeability']!(context)
        conflictToAnswer = false
        return { exitCode: 1 }
      }
    }
    run.options.taskInput = {
      ...run.options.taskInput,
      branch: 'task/issue-7',
      bound: { findOpenPrForBranch: () => ({ number: 70 }) }
    } as unknown as TaskInput
    let read = -1
    // After a mergeability or CI read two state reads answer the poll's own state, not the next one: the watch's read
    // before a re-entry, then the read at the re-entry's start.
    let reReads = 0
    const current = () => reads[Math.min(read, reads.length - 1)]!
    const ends: Array<{ state: 'merged' | 'closed'; task: number; pr: number; halted?: boolean }> = []
    run.options.lifecycle = {
      recordChangeEnded: (ended) => void ends.push(ended),
      handleSignals: false,
      publishedWatch: {
        fetchPrState: () => {
          if (reReads > 0) {
            reReads -= 1
            const atStart = reReads === 0 ? current().atReentry : undefined
            if (atStart === 'THROW') throw new Error('forge unreachable')
            return atStart ?? current().state
          }
          read += 1
          return current().state
        },
        fetchMergeableState: () => {
          reReads = 2
          return current().mergeable
        },
        fetchHeadCiConclusion: () => {
          reReads = 2
          return current().ci ?? 'pending'
        },
        readFailingChecks: () => ({ head: 'h'.repeat(40), failing: current().failing ?? [] }),
        pollMs: 0,
        sleep: async () => {
          reReads = 0
        }
      }
    }
    const generation = () => {
      const saver = new SqliteCheckpointer({
        path: checkpointPath(join(run.runtimeDir, 'engine-runs', '7')),
        revision: 'x'
      })
      try {
        return currentRunGeneration(saver, 7)
      } finally {
        saver.close()
      }
    }
    return { ...run, generation, ends }
  }
  const spawned = (calls: string[], step: string) => calls.filter((call) => call === `spawn:${step}`).length
  const reentries = (emitted: unknown[]) =>
    emitted.filter((event) => (event as { event?: string }).event === 'conflict_reentry') as Array<{ attempt: number }>

  test('a completed run whose pull request turns CONFLICTING starts a fresh run at the Developer, then publishes again', async () => {
    const run = publishedRun([
      { state: 'OPEN', mergeable: 'UNKNOWN' },
      { state: 'OPEN', mergeable: 'CONFLICTING' },
      { state: 'MERGED', mergeable: 'MERGEABLE' }
    ])
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    // The fresh run attached to the open pull request and dispatched the Developer for the conflict, then both reviews.
    expect(spawned(run.calls, 'develop')).toBe(2)
    expect(spawned(run.calls, 'code-review')).toBe(2)
    expect(spawned(run.calls, 'security-review')).toBe(2)
    const steps = readTrace(result.tracePath).steps.map((step) => step.nodeId)
    expect(steps.filter((step) => step === 'publish-ready-for-merge')).toHaveLength(2)
    // The completed checkpoint was never resumed: the re-entry ran under the next run identity.
    expect(run.generation()).toBe(2)
    expect(reentries(run.emitted)).toEqual([
      expect.objectContaining({ pr: 70, attempt: 1, bound: MAX_AUTOMATIC_CONFLICT_REENTRIES })
    ])
    const driverLog = readFileSync(loopLogPathFor(null, 7, run.runtimeDir), 'utf8')
    expect(driverLog).toContain(`starting a fresh run (${runIdentityOfTask(7, 2).runId})`)
    expect(driverLog).toContain('PR #70 was merged; ending')
    // The run's own watch recorded the merge, once, for the pull request it watched.
    expect(run.ends).toEqual([{ state: 'merged', task: 7, pr: 70 }])
  })

  test('a run starts the next investigation once, as it ends after its merge', async () => {
    const run = publishedRun([{ state: 'MERGED', mergeable: 'MERGEABLE' }])
    const asked: string[][] = []
    run.options.nextInvestigation = () => {
      asked.push(run.ends.map((end) => end.state))
      return { kind: 'started' }
    }
    expect((await runEngine(run.options)).exitCode).toBe(0)
    // Asked once, after the run saw the merge.
    expect(asked).toEqual([['merged']])
  })

  test('a published pull request that is closed ends the runner with no re-entry', async () => {
    const run = publishedRun([{ state: 'CLOSED', mergeable: 'MERGEABLE' }])
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(spawned(run.calls, 'develop')).toBe(1)
    expect(reentries(run.emitted)).toEqual([])
    // Closed without merging: the run's own watch records a close, never a merge.
    expect(run.ends).toEqual([{ state: 'closed', task: 7, pr: 70 }])
  })

  for (const [state, name, other] of [
    ['MERGED', 'merged', 'closed'],
    ['CLOSED', 'closed', 'merged']
  ] as const) {
    test(`the default record of a watched pull request that is ${name} is read from the run's local copy, linked to the run`, async () => {
      const world = createRunLifecycleWorld()
      const recorder = world.process()
      const run = publishedRun([{ state, mergeable: 'MERGEABLE' }])
      run.options.sink.runId = 'run-1'
      run.options.lifecycle = {
        ...run.options.lifecycle,
        recordChangeEnded: undefined,
        changeRecorder: recorder,
        readChangeEnd: () => (name === 'merged' ? { when: Date.parse('2026-11-22T03:00:00Z'), by: 'octocat' } : {})
      }
      const result = await runEngine(run.options)
      expect(result.exitCode).toBe(0)
      await recorder.drain()
      const ended = world.events().filter((e) => eventNameOf(e) === `vinaya.change.${name}`)
      expect(ended).toHaveLength(1)
      expect(attributeOf(ended[0], 'vinaya.run.id')).toBe('run-1')
      expect(attributeOf(ended[0], 'vinaya.actor')).toBe(name === 'merged' ? 'octocat' : undefined)
      expect(world.events().some((e) => eventNameOf(e) === `vinaya.change.${other}`)).toBe(false)
      expect(world.errors).toEqual([])
    })
  }

  test('past the re-entry bound the runner pauses for a person through the ordinary pause, and ends', async () => {
    const run = publishedRun([{ state: 'OPEN', mergeable: 'CONFLICTING' }])
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(2)
    expect(reentries(run.emitted).map((event) => event.attempt)).toEqual(
      Array.from({ length: MAX_AUTOMATIC_CONFLICT_REENTRIES }, (_, i) => i + 1)
    )
    expect(spawned(run.calls, 'develop')).toBe(MAX_AUTOMATIC_CONFLICT_REENTRIES + 1)
    expect(run.handoff.calls).toEqual([
      'escalation:repeat_failure',
      'pause-state:repeat_failure',
      'comment:pr:repeat_failure'
    ])
    expect(readTrace(result.tracePath).pauseReason).toBe('repeat_failure')
  })

  test('body checks: a head red only on its body checks spawns the Developer once and spends no re-entry', async () => {
    const bodyCheck = {
      name: 'pr-body',
      id: 1,
      startedAt: null,
      workflowPath: '.github/workflows/vinaya-body-checks.yml'
    }
    const run = publishedRun([
      { state: 'OPEN', mergeable: 'MERGEABLE', ci: 'red', failing: [bodyCheck] },
      { state: 'MERGED', mergeable: 'MERGEABLE', ci: 'green' }
    ])
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(spawned(run.calls, 'develop')).toBe(1)
    expect(reentries(run.emitted)).toEqual([])
    const driverLog = readFileSync(loopLogPathFor(null, 7, run.runtimeDir), 'utf8')
    expect(driverLog).toContain('pr-body')
    expect(driverLog).toContain('body checks are red')
    expect(run.ends).toEqual([{ state: 'merged', task: 7, pr: 70 }])
  })

  test('body checks: the version 2 watch reads the failing checks of the remote head through the bound read', () => {
    const entries = [
      { name: 'pr-body', id: 1, startedAt: null, workflowPath: '.github/workflows/vinaya-body-checks.yml' }
    ]
    const heads: string[] = []
    const reads = versionTwoPublishedWatchReads(
      {
        branch: 'task/x/1',
        remoteHead: () => 'c'.repeat(40),
        bound: {
          fetchFailingCheckRuns: (head: string) => {
            heads.push(head)
            return entries
          }
        }
      } as unknown as TaskInput,
      {
        fetchSettledCiConclusion: () => 'green',
        fetchFailingCheckRuns: () => {
          throw new Error('the live forge must not be read when a bound read is present')
        }
      },
      () => null
    )
    expect(reads.readFailingChecks?.(70)).toEqual({ head: 'c'.repeat(40), failing: entries })
    expect(heads).toEqual(['c'.repeat(40)])
  })

  test('a red head once every run completed starts a fresh run at the Developer, then the merge ends the runner', async () => {
    const run = publishedRun([
      { state: 'OPEN', mergeable: 'MERGEABLE', ci: 'pending' },
      { state: 'OPEN', mergeable: 'MERGEABLE', ci: 'red' },
      { state: 'MERGED', mergeable: 'MERGEABLE', ci: 'green' }
    ])
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(spawned(run.calls, 'develop')).toBe(2)
    expect(spawned(run.calls, 'code-review')).toBe(2)
    // The completed checkpoint was never resumed: the red re-entry ran under the next run identity.
    expect(run.generation()).toBe(2)
    // A red re-entry is no conflict: no conflict re-entry is logged for it.
    expect(reentries(run.emitted)).toEqual([])
    const driverLog = readFileSync(loopLogPathFor(null, 7, run.runtimeDir), 'utf8')
    expect(driverLog).toContain(
      `PR #70 read red CI on its head once every run completed after it was published: starting a fresh run (${runIdentityOfTask(7, 2).runId})`
    )
    expect(driverLog).toContain(`(re-entry 1 of ${MAX_AUTOMATIC_CONFLICT_REENTRIES})`)
    expect(driverLog).toContain('PR #70 was merged; ending')
    // The run's own watch recorded the merge, once, for the pull request it watched.
    expect(run.ends).toEqual([{ state: 'merged', task: 7, pr: 70 }])
  })

  test('red and conflict re-entries share one bound: past it the runner pauses for a person', async () => {
    const run = publishedRun([
      { state: 'OPEN', mergeable: 'CONFLICTING' },
      { state: 'OPEN', mergeable: 'MERGEABLE', ci: 'red' }
    ])
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(2)
    // One conflict re-entry, then red ones, MAX_AUTOMATIC_CONFLICT_REENTRIES in all.
    expect(reentries(run.emitted).map((event) => event.attempt)).toEqual([1])
    expect(spawned(run.calls, 'develop')).toBe(MAX_AUTOMATIC_CONFLICT_REENTRIES + 1)
    expect(run.handoff.calls).toEqual([
      'escalation:repeat_failure',
      'pause-state:repeat_failure',
      'comment:pr:repeat_failure'
    ])
    expect(readPauseState(run.runtimeDir, 7)?.detail).toBe(
      ciRedReentryBoundDetail(70, MAX_AUTOMATIC_CONFLICT_REENTRIES)
    )
    const driverLog = readFileSync(loopLogPathFor(null, 7, run.runtimeDir), 'utf8')
    expect(driverLog).toContain(
      `PR #70 read red CI on its head once every run completed again, and its ${MAX_AUTOMATIC_CONFLICT_REENTRIES} automatic re-entries are spent; pausing for a person`
    )
  })

  test('a replacement carries the accepted red re-entry and its spent allowance into the next child', async () => {
    const first = publishedRun([
      { state: 'OPEN', mergeable: 'CONFLICTING' },
      { state: 'OPEN', mergeable: 'MERGEABLE', ci: 'red' }
    ])
    const supervisor = 5000
    const token = 'reentry-supervisor'
    writeDriverLock(first.runtimeDir, 7, { pid: supervisor, token, startedAt: new Date().toISOString() })
    const setSource = (run: ReturnType<typeof publishedRun>, revision: string, check: () => string) => {
      run.options.revision = revision
      run.options.lifecycle = {
        ...run.options.lifecycle,
        isPidAlive: (pid) => pid === supervisor,
        source: { token, supervisor, check }
      }
    }
    let sourceReads = 0
    setSource(first, 'old', () => (++sourceReads === 1 ? 'old' : 'new'))
    expect((await runEngine(first.options)).exitCode).toBe(ENGINE_REPLACE_EXIT)
    expect(first.generation()).toBe(2)
    expect(readEngineReentry(first.runtimeDir, 7)).toMatchObject({ attempt: 2, pr: 70, reason: 'red' })
    expect(readDriverLock(first.runtimeDir, 7)).toMatchObject({ pid: supervisor, token })

    const second = publishedRun([{ state: 'OPEN', mergeable: 'CONFLICTING' }], first.runtimeDir)
    setSource(second, 'new', () => 'new')
    const result = await runEngine(second.options)
    expect(result.exitCode).toBe(2)
    expect(second.generation()).toBe(MAX_AUTOMATIC_CONFLICT_REENTRIES + 1)
    expect(spawned(second.calls, 'develop')).toBe(MAX_AUTOMATIC_CONFLICT_REENTRIES - 1)
    expect(readTrace(result.tracePath).pauseReason).toBe('repeat_failure')
    const authorized = publishedRun(
      [
        { state: 'OPEN', mergeable: 'CONFLICTING' },
        { state: 'MERGED', mergeable: 'MERGEABLE' }
      ],
      first.runtimeDir
    )
    const freshToken = 'authorized-run'
    writeDriverLock(first.runtimeDir, 7, { pid: supervisor, token: freshToken, startedAt: new Date().toISOString() })
    authorized.options.revision = 'new'
    authorized.options.lifecycle = {
      ...authorized.options.lifecycle,
      isPidAlive: (pid) => pid === supervisor,
      source: { token: freshToken, supervisor, check: () => 'new', resumeBy: 'principal' }
    }
    expect((await runEngine(authorized.options)).exitCode).toBe(0)
    expect(spawned(authorized.calls, 'develop')).toBe(1)
    expect(readEngineReentry(first.runtimeDir, 7)?.attempt).toBe(1)
  })

  for (const [state, name] of [
    ['MERGED', 'merged'],
    ['CLOSED', 'closed']
  ] as const) {
    test(`a replacement runner taking up a red re-entry of a pull request ${name} before its re-entry starts no run`, async () => {
      const first = publishedRun([{ state: 'OPEN', mergeable: 'MERGEABLE', ci: 'red' }])
      const supervisor = 5000
      const token = 'reentry-supervisor'
      writeDriverLock(first.runtimeDir, 7, { pid: supervisor, token, startedAt: new Date().toISOString() })
      const setSource = (run: ReturnType<typeof publishedRun>, revision: string, check: () => string) => {
        run.options.revision = revision
        run.options.lifecycle = {
          ...run.options.lifecycle,
          isPidAlive: (pid) => pid === supervisor,
          source: { token, supervisor, check }
        }
      }
      setSource(first, 'old', () => 'new')
      expect((await runEngine(first.options)).exitCode).toBe(ENGINE_REPLACE_EXIT)
      expect(readEngineReentry(first.runtimeDir, 7)).toMatchObject({ attempt: 1, pr: 70, reason: 'red' })
      const before = first.generation()

      const second = publishedRun([{ state, mergeable: 'MERGEABLE' }], first.runtimeDir)
      setSource(second, 'new', () => 'new')
      const result = await runEngine(second.options)
      expect(result.exitCode).toBe(0)
      expect(spawned(second.calls, 'develop')).toBe(0)
      expect(second.generation()).toBe(before)
      expect(second.ends).toEqual([{ state: name, task: 7, pr: 70 }])
      expect(readEngineReentry(first.runtimeDir, 7)).toBeNull()
      const driverLog = readFileSync(loopLogPathFor(null, 7, second.runtimeDir), 'utf8')
      expect(driverLog).toContain(`PR #70 was ${name} before its re-entry started; ending`)
    })

    test(`a live runner whose pull request is ${name} before its re-entry starts no run`, async () => {
      const run = publishedRun([{ state: 'OPEN', mergeable: 'CONFLICTING', atReentry: state }])
      const result = await runEngine(run.options)
      expect(result.exitCode).toBe(0)
      expect(spawned(run.calls, 'develop')).toBe(1)
      expect(run.generation()).toBe(1)
      expect(reentries(run.emitted)).toEqual([])
      expect(run.ends).toEqual([{ state: name, task: 7, pr: 70 }])
      expect(readEngineReentry(run.runtimeDir, 7)).toBeNull()
      const driverLog = readFileSync(loopLogPathFor(null, 7, run.runtimeDir), 'utf8')
      expect(driverLog).toContain(`PR #70 was ${name} before its re-entry started; ending`)
      expect(driverLog).not.toContain('starting a fresh run')
    })
  }

  test('a state read that fails at a re-entry start re-enters as before', async () => {
    const run = publishedRun([
      { state: 'OPEN', mergeable: 'CONFLICTING', atReentry: 'THROW' },
      { state: 'MERGED', mergeable: 'MERGEABLE' }
    ])
    const result = await runEngine(run.options)
    expect(result.exitCode).toBe(0)
    expect(spawned(run.calls, 'develop')).toBe(2)
    expect(run.generation()).toBe(2)
    expect(run.ends).toEqual([{ state: 'merged', task: 7, pr: 70 }])
    const driverLog = readFileSync(loopLogPathFor(null, 7, run.runtimeDir), 'utf8')
    expect(driverLog).toContain('starting the re-entry')
  })

  for (const agent of ['claude', 'codex'] as const) {
    const reached = (cause: string) => () => {
      throw Object.assign(new Error('Command failed: git ls-remote'), {
        stderr: `fatal: unable to access 'https://example.test/r.git/': ${cause}`
      })
    }
    const recordedRun = (check: () => string) => {
      const run = publishedRun([{ state: 'OPEN', mergeable: 'CONFLICTING' }])
      run.options.args = { task: 7, agent, dryRun: false }
      const supervisor = 5000
      const token = `source-outage-${agent}`
      writeDriverLock(run.runtimeDir, 7, { pid: supervisor, token, startedAt: new Date().toISOString() })
      run.options.revision = 'old'
      run.options.lifecycle = {
        ...run.options.lifecycle,
        isPidAlive: (pid) => pid === supervisor,
        source: { token, supervisor, check }
      }
      return run
    }

    test(`a source tip read that cannot reach the remote hands the recorded checkpoint to the supervisor (${agent})`, async () => {
      let reads = 0
      const run = recordedRun(() => {
        reads += 1
        return reached('SSL certificate problem: self-signed certificate')()
      })
      expect((await runEngine(run.options)).exitCode).toBe(ENGINE_REPLACE_EXIT)
      expect(reads).toBe(1)
      expect(readEngineReentry(run.runtimeDir, 7)).toMatchObject({ attempt: 1, pr: 70, reason: 'conflicting' })
    })

    test(`a source tip read the remote refused still ends the run with code 2 (${agent})`, async () => {
      const run = recordedRun(reached('The requested URL returned error: 403'))
      expect((await runEngine(run.options)).exitCode).toBe(2)
    })
  }

  test('a failed refresh after a completed re-entry does not replenish the allowance for the next supervisor', async () => {
    const first = publishedRun([
      { state: 'OPEN', mergeable: 'CONFLICTING' },
      { state: 'CLOSED', mergeable: 'MERGEABLE' }
    ])
    const supervisor = 5000
    const runWithSource = (run: ReturnType<typeof publishedRun>, token: string) => {
      writeDriverLock(run.runtimeDir, 7, { pid: supervisor, token, startedAt: new Date().toISOString() })
      run.options.revision = 'current'
      run.options.lifecycle = {
        ...run.options.lifecycle,
        isPidAlive: (pid) => pid === supervisor,
        source: { token, supervisor, check: () => 'current' }
      }
      return runEngine(run.options)
    }
    expect((await runWithSource(first, 'first-supervisor')).exitCode).toBe(0)
    expect(first.generation()).toBe(2)
    const accepted = readEngineReentry(first.runtimeDir, 7)
    expect(accepted?.attempt).toBe(1)

    const source = fixtureDir('failed-source-refresh-')
    expect(
      await superviseLive({ ...first.options.args, flow: 'v2' }, first.runtimeDir, {
        source: { root: source, origin: source }
      })
    ).toBe(2)
    expect(readEngineReentry(first.runtimeDir, 7)).toEqual(accepted)

    const retried = publishedRun([{ state: 'OPEN', mergeable: 'CONFLICTING' }], first.runtimeDir)
    expect((await runWithSource(retried, 'retry-supervisor')).exitCode).toBe(2)
    expect(retried.generation()).toBe(MAX_AUTOMATIC_CONFLICT_REENTRIES + 1)
    expect(spawned(retried.calls, 'develop')).toBe(MAX_AUTOMATIC_CONFLICT_REENTRIES - 1)
  })
})

describe('a replacement child returns to the pause its predecessor held', () => {
  const supervisor = 5000
  type Watch = NonNullable<NonNullable<EngineRunOptions['lifecycle']>['watch']>

  /** A first run that pauses on a thrown gate, leaving a checkpoint and a pause record; the pause is then made a Principal's. */
  async function heldWorld(agent: 'claude' | 'codex', runtimeDir?: string) {
    const first = stubRun({ failAt: 'run-mechanical-gates', ...(runtimeDir ? { runtimeDir } : {}) })
    first.options.args = { task: 7, agent, dryRun: false }
    expect((await runEngine(first.options)).exitCode).toBe(2)
    const recorded = readPauseState(first.runtimeDir, 7)
    if (recorded === null) throw new Error('the first run left no pause')
    writePauseState(first.runtimeDir, {
      ...recorded,
      round: 2,
      head: 'abc',
      branch: 'task/issue-7',
      prNumber: 410,
      reason: 'escalation',
      agent,
      escalationId: 'esc-held'
    })
    return first
  }

  function replacement(runtimeDir: string, agent: 'claude' | 'codex', watch?: Watch) {
    const token = `replacement-${agent}`
    writeDriverLock(runtimeDir, 7, { pid: supervisor, token, startedAt: new Date().toISOString() })
    const run = stubRun({ runtimeDir })
    run.options.args = { task: 7, agent, dryRun: false }
    run.options.revision = 'current'
    run.options.heldPullRequestConflicts = async () => false
    run.options.lifecycle = {
      handleSignals: false,
      isPidAlive: (pid) => pid === supervisor,
      source: { token, supervisor, check: () => 'current' },
      ...(watch ? { watch } : {})
    }
    return run
  }

  const spawns = (calls: string[]) => calls.filter((call) => call.startsWith('spawn:'))
  // A stub login keeps the real Codex launcher from copying an operator's credential into these runs.
  const savedCodexHome = process.env.CODEX_HOME
  beforeAll(() => {
    const home = fixtureDir('held-codex-home-')
    writeFileSync(join(home, 'auth.json'), '{}\n')
    process.env.CODEX_HOME = home
  })
  afterAll(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = savedCodexHome
  })

  for (const agent of ['claude', 'codex'] as const) {
    test(`a killed held child's replacement returns to the exact pause and starts no turn before a ruling on ${agent}`, async () => {
      const first = await heldWorld(agent)
      const path = pauseStatePath(first.runtimeDir, 7)
      const before = readFileSync(path, 'utf8')
      let ordinal = 0
      const claims: string[] = []
      let spawnsBeforeClaim = -1
      let resolution: unknown = null
      const run = replacement(first.runtimeDir, agent)
      const deps: ResumeDeps = {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
        readResolution: () => resolution as never,
        resolveEscalation: (_task, escalationId, _pr, decision, by, from) => {
          spawnsBeforeClaim = spawns(run.calls).length
          claims.push(escalationId)
          resolution = {
            version: 1,
            kind: 'resolution',
            task: 7,
            escalationId,
            decision,
            authenticatedBy: by,
            authenticatedFrom: from,
            consumedAt: '2026-01-01T00:00:00.000Z'
          }
          return { escalation: {} as never, resolution: resolution as never, epoch: 1 }
        },
        fetchPrState: () => 'OPEN',
        fetchNewestRulingOrdinal: () => ordinal,
        fetchNewestRulingAuthor: () => 'principal-1'
      }
      let polls = 0
      run.options.lifecycle = {
        ...run.options.lifecycle,
        watch: {
          deps,
          pollMs: 1,
          now: () => 0,
          sleep: async () => {
            polls += 1
            // Held: no turn runs while no ruling has arrived, and the record is the one the pause wrote.
            expect(spawns(run.calls)).toEqual([])
            expect(readFileSync(path, 'utf8')).toBe(before)
            if (polls === 2) ordinal = 1
          }
        }
      }
      const result = await runEngine(run.options)
      expect(result.exitCode).toBe(0)
      expect(polls).toBeGreaterThanOrEqual(2)
      expect(claims).toEqual(['esc-held'])
      expect(spawnsBeforeClaim).toBe(0)
      const log = readFileSync(loopLogPathFor(null, 7, first.runtimeDir), 'utf8')
      expect(log).toContain('the task holds its escalation pause (escalation esc-held)')
      expect(log).toContain('a newer ruling resumed escalation esc-held')
    })
  }

  test('a new start on a pause without a record does not take the answer an earlier pause was given as its own', async () => {
    const first = await heldWorld('claude')
    const { escalationId: _none, ...recorded } = readPauseState(first.runtimeDir, 7)!
    writePauseState(first.runtimeDir, recorded)
    let ordinal = 0
    const claims: string[] = []
    const run = replacement(first.runtimeDir, 'claude')
    run.options.lifecycle = {
      ...run.options.lifecycle,
      watch: {
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
          // The earlier pause at the same head was answered before this one began.
          readResolution: () => ({ decision: 'resume', consumedAt: '2000-01-01T00:00:00.000Z' }) as never,
          resolveEscalation: (_task, escalationId) => {
            claims.push(escalationId)
            return { escalation: {} as never, resolution: {} as never, epoch: 1 }
          },
          fetchPrState: () => 'OPEN',
          fetchNewestRulingOrdinal: () => ordinal,
          fetchNewestRulingAuthor: () => 'principal-1'
        },
        pollMs: 1,
        now: () => 0,
        sleep: async () => {
          expect(spawns(run.calls)).toEqual([])
          ordinal = 1
        }
      }
    }
    expect((await runEngine(run.options)).exitCode).toBe(0)
    expect(claims).toEqual(['7-2-abc'])
    expect(readFileSync(loopLogPathFor(null, 7, first.runtimeDir), 'utf8')).toContain(
      'the task holds its escalation pause (escalation 7-2-abc)'
    )
  })

  test('a paused computer lets a waiting run go on: its replacement starts and a ruling resumes it', async () => {
    await withPausedRuntime(async (runtimeDir) => {
      const first = await heldWorld('claude', runtimeDir)
      let ordinal = 0
      let resolution: unknown = null
      const run = replacement(first.runtimeDir, 'claude', {
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
          readResolution: () => resolution as never,
          resolveEscalation: (_task, escalationId, _pr, decision) => {
            resolution = { version: 1, kind: 'resolution', task: 7, escalationId, decision }
            return { escalation: {} as never, resolution: resolution as never, epoch: 1 }
          },
          fetchPrState: () => 'OPEN',
          fetchNewestRulingOrdinal: () => ordinal,
          fetchNewestRulingAuthor: () => 'principal-1'
        },
        pollMs: 1,
        now: () => 0,
        sleep: async () => {
          ordinal = 1
        }
      })
      expect((await runEngine(run.options)).exitCode).toBe(0)
      expect(spawns(run.calls).length).toBeGreaterThan(0)
    })
  })

  test('an active child that crashes after its pause was continued is replaced onto the checkpoint, not the stale pause', async () => {
    const first = await heldWorld('claude')
    const path = pauseStatePath(first.runtimeDir, 7)
    const before = readFileSync(path, 'utf8')
    const consumed = {
      version: 1,
      kind: 'resolution',
      task: 7,
      escalationId: 'esc-held',
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: 'ruling',
      consumedAt: '2026-01-01T00:00:00.000Z'
    }
    const watch: Watch = {
      deps: {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        readResolution: () => consumed as never,
        resolveEscalation: () => {
          throw new Error('a consumed resolution is never claimed again')
        }
      },
      pollMs: 1,
      now: () => 0,
      sleep: async () => {}
    }
    const run = replacement(first.runtimeDir, 'claude', watch)
    expect((await runEngine(run.options)).exitCode).toBe(0)
    expect(spawns(run.calls).length).toBeGreaterThan(0)
    expect(readFileSync(path, 'utf8')).toBe(before)
    expect(readFileSync(loopLogPathFor(null, 7, first.runtimeDir), 'utf8')).not.toContain('the task holds its')
  })

  test('a cancel recorded against the held pause ends the replacement with no turn and no claim', async () => {
    const first = await heldWorld('claude')
    let claims = 0
    const run = replacement(first.runtimeDir, 'claude', {
      deps: {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
        readResolution: () =>
          ({
            version: 1,
            kind: 'resolution',
            task: 7,
            escalationId: 'esc-held',
            decision: 'cancel',
            authenticatedBy: 'operator',
            authenticatedFrom: 'cancel',
            consumedAt: '2026-01-01T00:00:00.000Z'
          }) as never,
        resolveEscalation: () => {
          claims += 1
          throw new Error('a cancel is never claimed again')
        },
        fetchPrState: () => 'OPEN',
        fetchNewestRulingOrdinal: () => 0,
        fetchNewestRulingAuthor: () => 'principal-1'
      },
      pollMs: 1,
      now: () => 0,
      sleep: async () => {}
    })
    await runEngine(run.options)
    expect(claims).toBe(0)
    expect(spawns(run.calls)).toEqual([])
    expect(readPauseState(first.runtimeDir, 7)?.escalationId).toBe('esc-held')
  })

  for (const agent of ['claude', 'codex'] as const)
    for (const checkpoint of ['with', 'without'] as const)
      test(`a task switched after a cancel starts a Developer turn on ${agent}, ${checkpoint} a checkpoint left`, async () => {
        const first = await heldWorld(agent === 'claude' ? 'codex' : 'claude')
        const root = first.runtimeDir
        const store = defaultControlStoreDeps(() => dirname(dirname(dirname(pauseStatePath(root, 7)))))
        const owned = acquireOwnership(store, 7, 'cancel')
        if (!owned.acquired) throw new Error('no control-store epoch')
        consumeResolutionOnce(store, 7, owned.epoch, {
          escalationId: 'esc-held',
          decision: 'cancel',
          authenticatedBy: 'operator',
          authenticatedFrom: 'cancel',
          consumedAt: new Date().toISOString()
        })
        const database = checkpointPath(runDirectory(root, 7))
        expect(existsSync(database)).toBe(true)
        if (checkpoint === 'without')
          for (const name of CHECKPOINT_FILES) rmSync(join(runDirectory(root, 7), name), { force: true })

        // The cancelled run has ended and holds no lock; in this process the lock would name the test itself.
        clearDriverLock(root, 7)
        const switched = await switchTask(
          { task: 7, agent },
          { ...liveSwitchDeps(root, () => false), taskHold: () => null, startBackground: async () => 'acknowledged' }
        )
        expect(switched.kind).toBe('switched')
        expect(existsSync(pauseStatePath(root, 7))).toBe(false)

        const run = replacement(root, agent, {
          deps: {
            ...liveResumeDeps,
            fetchRulingKind: () => 'continue' as const,
            fenceCancelledEffects: () => [],
            readResolution: (task, id) => readResolutionRecord(task, id, store)
          },
          pollMs: 1,
          now: () => 0,
          sleep: async () => {}
        })
        expect((await runEngine(run.options)).exitCode).toBe(0)
        // Read from the run's own step events: a spawn's label is derived from arguments only one agent takes.
        expect(run.observed).toContainEqual(expect.objectContaining({ type: 'node:start', nodeId: 'develop' }))
        expect(spawns(run.calls).length).toBeGreaterThan(0)
      })

  for (const agent of ['claude', 'codex'] as const)
    test(`a run that goes on past a pause with no escalation record marks it, and unmarks it while it waits on ${agent}`, async () => {
      const first = await heldWorld(agent)
      const recorded = readPauseState(first.runtimeDir, 7)!
      writePauseState(first.runtimeDir, {
        ...recorded,
        reason: 'infrastructure',
        escalationId: undefined,
        continuedAt: '2026-01-01T00:00:00.000Z'
      })
      const whileWaiting: (string | undefined)[] = []
      const atTurn: (string | undefined)[] = []
      const run = replacement(first.runtimeDir, agent, {
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          infrastructureRetries: () => 0,
          readResolution: () => null,
          resolveEscalation: (task, escalationId) => {
            throw new StaleEscalationError(task, escalationId, 'no escalation record was ever written for it')
          },
          fetchPrState: () => 'OPEN'
        },
        pollMs: 1,
        now: () => 0,
        sleep: async () => void whileWaiting.push(readPauseState(first.runtimeDir, 7)?.continuedAt)
      })
      const spawn = run.options.spawnFn!
      run.options.spawnFn = (...args) => {
        atTurn.push(readPauseState(first.runtimeDir, 7)?.continuedAt)
        return spawn(...args)
      }
      expect((await runEngine(run.options)).exitCode).toBe(0)
      expect(whileWaiting).toEqual([undefined])
      expect(atTurn[0]).toBeString()
    })

  for (const agent of ['claude', 'codex'] as const)
    test(`a run whose version reads failed at the pause writes the record when the host answers, and continues on the ruling on ${agent}`, async () => {
      const first = await heldWorld(agent)
      const recorded = readPauseState(first.runtimeDir, 7)!
      // The version reads failed at the pause, so it was held with no escalation record.
      writePauseState(first.runtimeDir, {
        ...recorded,
        escalationId: undefined,
        pausedAt: '2026-12-22T10:00:00.000Z',
        acceptedResult: {
          status: 'needs_ruling',
          task: 7,
          round: 2,
          head: 'abc',
          question: 'q',
          decisions: ['stop_task'],
          summary: 's'
        }
      })
      const store = defaultControlStoreDeps(() => first.runtimeDir)
      const claims: string[] = []
      let outage = true
      let polls = 0
      const run = replacement(first.runtimeDir, agent)
      run.options.lifecycle = {
        ...run.options.lifecycle,
        watch: {
          deps: {
            ...liveResumeDeps,
            fetchRulingKind: () => 'continue' as const,
            fenceCancelledEffects: () => [],
            readEscalationRecord: (task, id) => readEscalationRecord(task, id, store),
            readResolution: (task, id) => readResolutionRecord(task, id, store),
            resolveEscalation: (_task, escalationId, _pr, decision, by, from) => {
              claims.push(`${escalationId}:${from}`)
              return {
                escalation: {} as never,
                resolution: { decision, authenticatedBy: by, authenticatedFrom: from } as never,
                epoch: 1
              }
            },
            fetchPrState: () => 'OPEN',
            fetchNewestRulingAuthor: () => 'principal-1',
            fetchRulingOrdinalsAround: () => {
              if (outage) throw new Error('gh: Service Unavailable (HTTP 503)')
              // A ruling was posted before the record could be written: it is newer than the pause.
              return { atPause: 0, newest: 1 }
            }
          },
          lateEscalation: liveLateEscalation({
            runtimeDir: first.runtimeDir,
            loopId: 'late-run',
            agent,
            inputVersions: async () => ({
              briefHash: 'brief-now',
              objectivesVersion: 'objectives-now',
              rulingOrdinal: 99,
              policyDigest: 'policy-now'
            }),
            store
          }),
          pollMs: 1,
          now: () => 0,
          sleep: async () => {
            polls += 1
            expect(spawns(run.calls)).toEqual([])
            if (polls === 2) outage = false
          }
        }
      }
      expect((await runEngine(run.options)).exitCode).toBe(0)
      const held = readPauseState(first.runtimeDir, 7)
      const id = held?.escalationId
      if (!id) throw new Error('the watch stored no escalation id in the held pause')
      expect(held?.acceptedResult?.escalationId).toBe(id)
      expect(claims).toEqual([`${id}:410-1`])
      expect(readEscalationRecord(7, id, store)).toMatchObject({
        pr: 410,
        briefHash: 'brief-now',
        objectivesVersion: 'objectives-now',
        // The ordinal of the rulings at or before the pause, never the one the version read answered.
        rulingOrdinal: 0
      })
    })

  test('an unreadable or mismatched pause record is refused with no turn and is left untouched', async () => {
    const first = await heldWorld('claude')
    const path = pauseStatePath(first.runtimeDir, 7)
    const recorded = readPauseState(first.runtimeDir, 7)!
    const cases: Array<[string, string]> = [
      ['{ torn', 'cannot be read'],
      [JSON.stringify({ ...recorded, agent: 'codex' }), 'it records agent codex, not claude'],
      [JSON.stringify({ ...recorded, task: 8 }), 'it records task 8']
    ]
    for (const [content, expected] of cases) {
      writeFileSync(path, content)
      const run = replacement(first.runtimeDir, 'claude')
      const result = await runEngine(run.options)
      expect(result.exitCode).toBe(1)
      expect(spawns(run.calls)).toEqual([])
      expect(readFileSync(path, 'utf8')).toBe(content)
      expect(readFileSync(loopLogPathFor(null, 7, first.runtimeDir), 'utf8')).toContain(expected)
    }
  })
})

describe('a failed leg names its cause', () => {
  type Paused = { event?: string; cause?: string }
  const causesOf = (emitted: unknown[]) =>
    (emitted as Paused[]).filter((event) => event.event === 'paused').map((event) => event.cause)

  /** A stub run whose reconcile step throws `thrown`; returns what the run recorded about its pause. */
  async function failedWith(thrown: Error) {
    const run = stubRun()
    run.options.actions = {
      ...run.options.actions!,
      'vinaya.reconcile-external-state': async () => {
        throw thrown
      }
    }
    await runEngine(run.options)
    const held = readPauseState(run.runtimeDir, 7)!
    return { causes: causesOf(run.emitted), reason: held.reason, detail: held.detail }
  }

  const limit = { agent: 'claude', message: 'usage limit reached', resetAtMs: null } as const

  test.each<[string, Error]>([
    ['sign-in-refused', new DispatchSignInRefused('claude', 'an agent step')],
    ['usage-limit', new DispatchUsageLimit(limit, 'an agent step')],
    ['agent-launch-failed', new LaunchContinuityLost('the session is gone')]
  ])('an error of its type gives %s, with the reason and text of an untyped one', async (cause, thrown) => {
    const typed = await failedWith(thrown)
    const untyped = await failedWith(new Error(thrown.message))
    expect(typed.causes).toEqual([cause])
    expect(untyped.causes).toEqual(['unknown'])
    expect({ reason: typed.reason, detail: typed.detail }).toEqual({ reason: untyped.reason, detail: untyped.detail })
  })

  /** A child process that closes with `code` once its prompt is written. */
  const exiting = (code: number): SpawnedProcessLike => {
    const close: Array<(code: number | null) => void> = []
    return {
      stdin: { write: () => {}, end: () => void setTimeout(() => close.map((listener) => listener(code)), 0) },
      stdout: { on: () => {} },
      stderr: { on: () => {} },
      on: ((event: string, listener: (code: number | null) => void) => {
        if (event === 'close') close.push(listener)
      }) as SpawnedProcessLike['on'],
      kill: () => {}
    } as SpawnedProcessLike
  }
  /** `run` with the first launch of `role` exiting with code 1. */
  function crashingFirst(run: ReturnType<typeof stubRun>, role: string): void {
    const inner = run.options.spawnFn!
    let crashed = false
    run.options.spawnFn = ((command: string, args: string[], spawnOptions: never) => {
      const settings = args[args.indexOf('--settings') + 1] ?? ''
      if (crashed || settings.split('/').at(-2) !== role) return inner(command, args, spawnOptions)
      crashed = true
      return exiting(1)
    }) as never
  }

  test('a crashed agent step gives agent-launch-failed', async () => {
    const run = stubRun()
    crashingFirst(run, 'developer')
    await runEngine(run.options)
    expect(causesOf(run.emitted)).toEqual(['agent-launch-failed'])
    expect(readPauseState(run.runtimeDir, 7)?.detail).toContain("Agent-spawn node 'develop'")
  })

  test('a crash the run went past does not name a later failure of another step', async () => {
    const run = stubRun({ failAt: 'publish-ready-for-merge' })
    crashingFirst(run, 'code-reviewer')
    await runEngine(run.options)
    expect(causesOf(run.emitted)).toEqual(['unknown'])
  })

  test('a good launch of a step that crashed earlier in the same leg clears the crash', async () => {
    const run = stubRun()
    crashingFirst(run, 'code-reviewer')
    // The reviewers are dispatched three times: a crash, a good launch, then an error before any launch.
    let dispatches = 0
    const validate = run.options.actions!['vinaya.validate-reviewer-outputs']!
    run.options.actions = {
      ...run.options.actions!,
      'vinaya.validate-reviewer-outputs': async (context) => (++dispatches < 3 ? { exitCode: 1 } : validate(context))
    }
    let prompts = 0
    run.options.developerFacts = async () => FACTS
    run.options.taskInput = {
      ...run.options.taskInput,
      reviewerPrompt: async (role: string) => {
        if (role === 'reviewer' && ++prompts === 3) throw new Error('the prompt broke')
        return 'Review.'
      }
    } as unknown as TaskInput
    await runEngine(run.options)
    expect(run.calls.filter((call) => call === 'spawn:code-review')).toHaveLength(1)
    expect(readPauseState(run.runtimeDir, 7)?.detail).toContain('the prompt broke')
    expect(causesOf(run.emitted)).toEqual(['unknown'])
  })

  test('a crash, then a good launch and a later unplaced error, gives unknown for the later pause', async () => {
    const run = stubRun({ failAt: 'publish-ready-for-merge' })
    crashingFirst(run, 'developer')
    let ordinal = 0
    let resolution: unknown = null
    run.options.lifecycle = {
      handleSignals: false,
      watch: {
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
          readResolution: () => resolution as never,
          resolveEscalation: (_task, escalationId, _pr, decision, by, from) => {
            resolution = {
              version: 1,
              kind: 'resolution',
              task: 7,
              escalationId,
              decision,
              authenticatedBy: by,
              authenticatedFrom: from,
              consumedAt: '2026-01-01T00:00:00.000Z'
            }
            return { escalation: {} as never, resolution: resolution as never, epoch: 1 }
          },
          fetchPrState: () => 'OPEN',
          fetchNewestRulingOrdinal: () => ordinal,
          fetchNewestIssueRulingOrdinal: () => ordinal,
          fetchNewestRulingAuthor: () => 'principal-1',
          fetchNewestIssueRulingAuthor: () => 'principal-1'
        },
        pollMs: 1,
        now: () => 0,
        sleep: async () => {
          // The first halt is ruled on; a second wait ends the test's run.
          if (ordinal === 1) throw new Error('stop watching')
          ordinal = 1
        }
      }
    }
    await runEngine(run.options)
    expect(run.calls.filter((call) => call === 'spawn:develop')).toHaveLength(1)
    expect(causesOf(run.emitted).slice(0, 2)).toEqual(['agent-launch-failed', 'unknown'])
  })
})

describe("the Developer's prompt", () => {
  test('carries the frozen brief, the context packet and the turn-result instruction, not only the task number', async () => {
    const spawned = await spawnedWith({ developerFacts: async () => FACTS })
    const developer = spawned.find((entry) => entry.role === 'developer')
    // The Flow's rendered line is not sent: the loop's Developer receives none.
    expect(developer?.prompt).not.toContain('Develop the task')
    expect(developer?.prompt).toContain('Developer doctrine: stop when blocked.')
    expect(developer?.prompt).toContain('Do the one thing.')
    expect(developer?.prompt).toContain('# Context packet v1')
    expect(developer?.prompt).toContain('Execute only this frozen brief on the task branch.')
    expect(developer?.prompt).toContain('- ruling @ ordinal:2')
    expect(developer?.prompt).toContain('- source:docs/x.md @ sha256:1')
    expect(developer?.prompt).toContain('Required sources:')
    expect(developer?.prompt).toContain('schemaVersion 1')
    // The reviewers are not given the Developer's brief.
    for (const entry of spawned.filter((candidate) => candidate.role !== 'developer'))
      expect(entry.prompt).not.toContain('Do the one thing.')
  })

  test('is read when the step starts', async () => {
    let reads = 0
    await spawnedWith({
      developerFacts: async () => {
        reads += 1
        return FACTS
      }
    })
    expect(reads).toBe(1)
  })
})

describe("the reviewers' prompts", () => {
  test('each reviewer step is given the task input reviewer prompt for its role', async () => {
    const asked: string[] = []
    const reviewerPrompt = (role: 'reviewer' | 'security') => {
      asked.push(role)
      return `STUB PROMPT FOR ${role}`
    }
    const spawned = await spawnedWith({
      developerFacts: async () => FACTS,
      taskInput: { reviewerPrompt } as unknown as TaskInput
    })
    expect(spawned.find((e) => e.role === 'code-reviewer')?.prompt).toBe('STUB PROMPT FOR reviewer')
    expect(spawned.find((e) => e.role === 'security-reviewer')?.prompt).toBe('STUB PROMPT FOR security')
    expect(spawned.find((e) => e.role === 'developer')?.prompt).not.toContain('STUB PROMPT')
    expect(asked.sort()).toEqual(['reviewer', 'security'])
  })
})

describe('local ports', () => {
  const generated = (options: EngineRunOptions, role: string, file: string) =>
    readFileSync(join(options.runtimeDir, 'engine-runs', '7', 'generated', role, file), 'utf8')
  /**
   * The runner's own read, from a checkout that turns the option on, with a `gh` first on the search path that
   * answers for the default branch: `config` there, or a failure when `config` is null.
   */
  const readWithDefaultBranch = (config: object | null): boolean => {
    const bin = fixtureDir('engine-local-ports-gh-')
    const content = Buffer.from(JSON.stringify(config ?? {})).toString('base64')
    writeFileSync(join(bin, 'gh'), config === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\necho '${content}'\n`, {
      mode: 0o755
    })
    const checkout = fixtureDir('engine-local-ports-checkout-')
    writeFileSync(join(checkout, 'vinaya.config.json'), '{"agentLocalPorts":true}\n')
    const set = { PATH: `${bin}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'owner/name', GITHUB_ACTIONS: 'false' }
    const saved = Object.keys(set).map((name) => [name, process.env[name]] as const)
    const cwd = process.cwd()
    Object.assign(process.env, set)
    process.chdir(checkout)
    try {
      return readTrustedAgentLocalPorts()
    } finally {
      process.chdir(cwd)
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  }

  for (const [agent, file, key] of [
    ['claude', 'role-settings.json', '"allowLocalBinding": true'],
    ['codex', 'config.toml', 'allow_local_binding = true']
  ] as const) {
    test(`local ports on ${agent}: the Developer launches with the key, the reviewers without it, and one line says so`, async () => {
      const { options } = stubRun()
      await runEngine({ ...options, args: { ...options.args, agent }, allowLocalPorts: true })
      expect(generated(options, 'developer', file)).toContain(key)
      for (const role of ['code-reviewer', 'security-reviewer'])
        expect(generated(options, role, file)).not.toContain(key)
      const log = readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8')
      expect(log.split('agentLocalPorts is on').length - 1).toBe(1)
    })
  }

  test('local ports: a run given no option writes no key and no line', async () => {
    const { options } = stubRun()
    await runEngine(options)
    expect(generated(options, 'developer', 'role-settings.json')).not.toContain('allowLocalBinding')
    expect(readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8')).not.toContain('agentLocalPorts')
  })

  test("local ports: only the default branch's configuration turns them on, and an unreadable one leaves them off", () => {
    expect(readWithDefaultBranch({ agentLocalPorts: true })).toBe(true)
    // The checkout says on in every case; the default branch decides.
    expect(readWithDefaultBranch({})).toBe(false)
    expect(readWithDefaultBranch(null)).toBe(false)
  })
})

describe('package servers', () => {
  const SERVERS = ['pypi.org', 'files.pythonhosted.org']
  const generatedDir = (options: EngineRunOptions, role: string) =>
    join(options.runtimeDir, 'engine-runs', '7', 'generated', role)
  const generated = (options: EngineRunOptions, role: string, file: string) =>
    readFileSync(join(generatedDir(options, role), file), 'utf8')
  const driverLog = (options: EngineRunOptions) => readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8')
  /** The run's launches as the runner starts them, with the developer's environment. */
  const run = async (extra: Partial<EngineRunOptions>) => {
    const { options } = stubRun()
    const inner = options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
    const environments: Array<Record<string, string | undefined>> = []
    await runEngine({
      ...options,
      ...extra,
      args: { ...options.args, ...extra.args },
      spawnFn: ((command: string, args: string[], spawnOptions: { env?: Record<string, string | undefined> }) => {
        environments.push(spawnOptions?.env ?? {})
        return inner(command, args, spawnOptions as never)
      }) as EngineRunOptions['spawnFn']
    })
    return { options, environments }
  }
  /** The runner's own read, from a checkout that lists a server, with a `gh` that answers for the default branch. */
  const readWithDefaultBranch = (config: object | null): string[] => {
    const bin = fixtureDir('engine-package-servers-gh-')
    const content = Buffer.from(JSON.stringify(config ?? {})).toString('base64')
    writeFileSync(join(bin, 'gh'), config === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\necho '${content}'\n`, {
      mode: 0o755
    })
    const checkout = fixtureDir('engine-package-servers-checkout-')
    writeFileSync(join(checkout, 'vinaya.config.json'), '{"agentPackageServers":["checkout.example.org"]}\n')
    const set = { PATH: `${bin}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'owner/name', GITHUB_ACTIONS: 'false' }
    const saved = Object.keys(set).map((name) => [name, process.env[name]] as const)
    const cwd = process.cwd()
    Object.assign(process.env, set)
    process.chdir(checkout)
    try {
      return readTrustedAgentPackageServers()
    } finally {
      process.chdir(cwd)
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  }

  test("package servers: only the default branch's list is read, and an unreadable one adds nothing", () => {
    expect(readWithDefaultBranch({ agentPackageServers: SERVERS })).toEqual(SERVERS)
    // The checkout lists a server in every case; the default branch decides.
    expect(readWithDefaultBranch({})).toEqual([])
    expect(readWithDefaultBranch(null)).toEqual([])
  })

  for (const [agent, file] of [
    ['claude', 'role-settings.json'],
    ['codex', 'config.toml']
  ] as const) {
    test(`package servers on ${agent}: the Developer's launch holds both, no reviewer's does, one line names them`, async () => {
      const { options } = await run({ args: { agent } as EngineRunOptions['args'], packageServers: SERVERS })
      for (const host of SERVERS) {
        expect(generated(options, 'developer', file)).toContain(`"${host}"`)
        for (const role of ['code-reviewer', 'security-reviewer'])
          expect(generated(options, role, file)).not.toContain(host)
      }
      const lines = driverLog(options)
        .split('\n')
        .filter((line) => line.includes('agentPackageServers'))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain('pypi.org, files.pythonhosted.org')
    })
  }

  /** The text the run's Developer was started with, on stdin or as an argument, and the run's options. */
  const developerStart = async (extra: Partial<EngineRunOptions>) => {
    const { options } = stubRun()
    const inner = options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
    const starts: string[] = []
    await runEngine({
      ...options,
      developerFacts: async () => FACTS,
      ...extra,
      args: { ...options.args, ...extra.args },
      spawnFn: ((command: string, args: string[], spawnOptions: never) => {
        const child = inner(command, args, spawnOptions)
        const index = starts.push(args.join('\n')) - 1
        const stdin = child.stdin as NonNullable<typeof child.stdin>
        const write = stdin.write.bind(stdin)
        stdin.write = ((chunk: string) => {
          starts[index] += String(chunk)
          return write(chunk)
        }) as typeof stdin.write
        return child
      }) as never
    })
    const prompts = starts.filter((text) => text.includes('Do the one thing.'))
    expect(prompts.length).toBeGreaterThan(0)
    return { options, prompt: prompts[0] as string }
  }

  for (const [agent, file] of [
    ['claude', 'role-settings.json'],
    ['codex', 'config.toml']
  ] as const) {
    test(`package servers on ${agent}: the Developer's prompt names the servers its launch file holds`, async () => {
      const { options, prompt } = await developerStart({
        args: { agent } as EngineRunOptions['args'],
        packageServers: SERVERS
      })
      for (const host of SERVERS) {
        expect(prompt.split(host).length - 1).toBe(1)
        expect(generated(options, 'developer', file)).toContain(`"${host}"`)
      }
      expect(prompt).toContain('A download from another address of the same package service is refused')
    })
  }

  test('package servers: a trial names them in neither the prompt nor the launch file', async () => {
    const programs = fixtureDir('trial-programs-')
    for (const name of ['bun', 'node']) writeFileSync(join(programs, name), 'x\n')
    // A trial works out what it may read from its task worktree and that worktree's Git folder.
    const worktreePath = fixtureDir('trial-worktree-')
    fixtureGit(worktreePath, 'init', '-q')
    const { options, prompt } = await developerStart({
      taskInput: { ...stubRun().options.taskInput, worktreePath } as TaskInput,
      packageServers: SERVERS,
      trial: {
        start: {
          deniedRoots: { shell: ['/nowhere'], fileTools: ['/nowhere'] },
          programs: { bun: join(programs, 'bun'), node: realpathSync(Bun.which('node') as string) },
          path: '/usr/bin:/bin'
        },
        repository: 'owner/repo',
        issue: { number: 7, title: 'A trial task', body: 'Do it.', labels: [], state: 'OPEN' }
      }
    })
    for (const host of SERVERS) {
      expect(prompt).not.toContain(host)
      expect(generated(options, 'developer', 'role-settings.json')).not.toContain(host)
    }
    expect(prompt).not.toContain('Package servers')
  })

  test('package servers: the line says that Maven cannot work from a run folder with a space', async () => {
    const spaced = stubRun({ runtimeDir: fixtureDir('engine run ') })
    await runEngine({ ...spaced.options, packageServers: SERVERS })
    expect(driverLog(spaced.options)).toContain('Maven will not work')
    const plain = await run({ packageServers: SERVERS })
    expect(driverLog(plain.options)).not.toContain('Maven will not work')
  })

  test('package servers on claude: the launch names the generated file for Maven and Gradle', async () => {
    const { options, environments } = await run({ packageServers: SERVERS })
    const file = join(generatedDir(options, 'developer'), 'package-proxy.sh')
    expect(environments.map((env) => env.CLAUDE_ENV_FILE).filter((value) => value !== undefined)).toContain(file)
    expect(existsSync(file)).toBe(true)
    for (const role of ['code-reviewer', 'security-reviewer'])
      expect(existsSync(join(generatedDir(options, role), 'package-proxy.sh'))).toBe(false)
  })

  test('package servers: a run without the key writes what a run with an empty list writes, and no line', async () => {
    const without = await run({})
    const empty = await run({ packageServers: [] })
    for (const file of ['role-settings.json', 'role-mcp.json', 'hooks/pre-tool-use.mjs']) {
      const own = (options: EngineRunOptions) =>
        generated(options, 'developer', file).replaceAll(options.runtimeDir, '<run>')
      expect(own(empty.options)).toBe(own(without.options))
    }
    const launched = (result: typeof without) =>
      result.environments.map((env) => JSON.stringify(env).replaceAll(result.options.runtimeDir, '<run>'))
    expect(launched(empty)).toEqual(launched(without))
    expect(driverLog(empty.options)).not.toContain('agentPackageServers')
    expect(driverLog(without.options)).not.toContain('agentPackageServers')
  })
})

describe('the Java of the run’s process', () => {
  /** One task run's launches: for each role, the environment its stand-in agent was started with. */
  const launchedEnvironments = async (agent: 'claude' | 'codex', javaHome: string | undefined) => {
    const { options } = stubRun()
    const inner = options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
    const environments = new Map<string, Record<string, string | undefined>>()
    const saved = process.env.JAVA_HOME
    if (javaHome === undefined) delete process.env.JAVA_HOME
    else process.env.JAVA_HOME = javaHome
    try {
      await runEngine({
        ...options,
        args: { ...options.args, agent },
        spawnFn: ((command: string, args: string[], spawnOptions: { env?: Record<string, string | undefined> }) => {
          const env = spawnOptions?.env ?? {}
          const role = /generated\/(developer|code-reviewer|security-reviewer)\b/.exec(
            JSON.stringify([args, env.CODEX_HOME])
          )?.[1]
          if (role !== undefined) environments.set(role, env)
          return inner(command, args, spawnOptions as never)
        }) as EngineRunOptions['spawnFn']
      })
    } finally {
      if (saved === undefined) delete process.env.JAVA_HOME
      else process.env.JAVA_HOME = saved
    }
    return environments
  }
  const roles = ['code-reviewer', 'developer', 'security-reviewer']

  for (const agent of ['claude', 'codex'] as const) {
    test(`JAVA_HOME on ${agent}: the Developer and the reviewers receive the run's own value, unchanged`, async () => {
      const environments = await launchedEnvironments(agent, '/invented/jdk 21')
      expect([...environments.keys()].sort()).toEqual(roles)
      for (const env of environments.values()) expect(env.JAVA_HOME).toBe('/invented/jdk 21')
    })

    test(`JAVA_HOME on ${agent}: a run with none starts the Developer and the reviewers with none`, async () => {
      const environments = await launchedEnvironments(agent, undefined)
      expect([...environments.keys()].sort()).toEqual(roles)
      for (const env of environments.values()) expect('JAVA_HOME' in env).toBe(false)
    })
  }
})

describe('the Linux sandbox opt-in', () => {
  const settingsOf = (options: EngineRunOptions, role: string) =>
    JSON.parse(
      readFileSync(join(options.runtimeDir, 'engine-runs', '7', 'generated', role, 'role-settings.json'), 'utf8')
    )

  test('allows Unix sockets in every role sandbox and forwards the variable to the agent', async () => {
    const { options } = stubRun()
    const prior = process.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS
    process.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS = '1'
    try {
      const spawned = await spawnedWith({ allowUnixSockets: true })
      for (const entry of spawned) expect(entry.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS).toBe('1')
    } finally {
      if (prior === undefined) delete process.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS
      else process.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS = prior
    }
    await runEngine({ ...options, allowUnixSockets: true })
    for (const role of ['developer', 'code-reviewer', 'security-reviewer'])
      expect(settingsOf(options, role).sandbox.network.allowAllUnixSockets).toBe(true)
  })

  test('leaves the sandbox as it was without the opt-in', async () => {
    const { options } = stubRun()
    process.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS = '1'
    try {
      const spawned = await spawnedWith({})
      for (const entry of spawned) expect(entry.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS).toBeUndefined()
    } finally {
      delete process.env.VINAYA_LINUX_SANDBOX_ALLOW_UNIX_SOCKETS
    }
    await runEngine(options)
    expect(settingsOf(options, 'developer').sandbox.network).not.toHaveProperty('allowAllUnixSockets')
  })
})

describe("the dev-tools server's per-call limit follows the ready push", () => {
  const ROLES = ['developer', 'code-reviewer', 'security-reviewer']
  const claudeTimeoutOf = (options: EngineRunOptions, role: string): number =>
    JSON.parse(readFileSync(join(options.runtimeDir, 'engine-runs', '7', 'generated', role, 'role-mcp.json'), 'utf8'))
      .mcpServers.vinaya_dev_tools.timeout
  const codexTimeoutOf = (options: EngineRunOptions, role: string): number => {
    const toml = readFileSync(join(options.runtimeDir, 'engine-runs', '7', 'generated', role, 'config.toml'), 'utf8')
    return Number(/^tool_timeout_sec = (\d+)$/m.exec(toml)?.[1])
  }
  const withPolicy = (options: EngineRunOptions, reviewPolicy: () => unknown): void => {
    ;(options.taskInput as unknown as { reviewPolicy: () => unknown }).reviewPolicy = reviewPolicy
  }
  // A Codex run beside the Claude one: a stub login keeps the launcher from copying an operator's credential.
  const codexRun = async (reviewPolicy: () => unknown): Promise<EngineRunOptions> => {
    const { options } = stubRun()
    withPolicy(options, reviewPolicy)
    options.args.agent = 'codex'
    const stubHome = fixtureDir('engine-codex-home-')
    writeFileSync(join(stubHome, 'auth.json'), '{}\n')
    const savedHome = process.env.CODEX_HOME
    process.env.CODEX_HOME = stubHome
    try {
      await runEngine(options)
    } finally {
      if (savedHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = savedHome
    }
    return options
  }

  for (const [minutes, seconds] of [
    [75, 4500],
    [20, 1800]
  ] as const)
    test(`a ready-push limit of ${minutes} minutes gives every role ${seconds} seconds, on both agents`, async () => {
      const policy = () => ({ ...DEFAULT_REVIEW_POLICY, readyPushTimeoutMinutes: minutes })
      const { options } = stubRun()
      withPolicy(options, policy)
      await runEngine(options)
      for (const role of ROLES) expect(claudeTimeoutOf(options, role)).toBe(seconds * 1000)
      const codex = await codexRun(policy)
      for (const role of ROLES) expect(codexTimeoutOf(codex, role)).toBe(seconds)
    })

  test('a policy read that throws keeps 1800 seconds and the run completes past launcher creation', async () => {
    const policy = () => {
      throw new Error('the review policy is unreadable')
    }
    const { options } = stubRun()
    withPolicy(options, policy)
    const result = await runEngine(options)
    expect(result.exitCode).toBe(0)
    expect(readTrace(result.tracePath).outcome).toBe('completed')
    for (const role of ROLES) expect(claudeTimeoutOf(options, role)).toBe(1800_000)
    const codex = await codexRun(policy)
    for (const role of ROLES) expect(codexTimeoutOf(codex, role)).toBe(1800)
  })
})

describe('agent-step failures and the live task context', () => {
  test('a failed agent step records its error and first stack lines, and the runner reports them', () => {
    const reported: string[] = []
    const trace = createTraceRecorder({ task: 7, agent: 'claude', loopId: 'l' }, (line) => reported.push(line))
    trace.onEvent({ type: 'node:start', nodeId: 'develop', runId: 'r' } as NodeLifecycle)
    const stack = ['Error: the agent exited 3', ...Array.from({ length: 12 }, (_, i) => `    at frame${i}`)].join('\n')
    trace.onEvent({ type: 'node:failed', nodeId: 'develop', runId: 'r', error: stack } as NodeLifecycle)
    const step = trace.finish('failed', {}).steps.find((s) => s.nodeId === 'develop')
    expect(step?.exitCode).toBe(1)
    expect(step?.error).toContain('the agent exited 3')
    expect(step?.error).not.toContain('frame11')
    expect(reported.join('\n')).toContain('the agent exited 3')
  })

  test('a throwing mechanical step reports only the message and the first stack lines', async () => {
    const reported: string[] = []
    const exits: Array<[string, number, string | undefined]> = []
    const error = new Error('the action broke')
    error.stack = ['Error: the action broke', ...Array.from({ length: 12 }, (_, i) => `    at frame${i}`)].join('\n')
    const actions = tracedActions(
      {
        'x.act': () => {
          throw error
        }
      },
      { recordExit: (nodeId, code, detail) => void exits.push([nodeId, code, detail]) },
      (line) => reported.push(line)
    )
    await expect(actions['x.act']?.({ nodeId: 'n', action: 'x.act', results: {} })).rejects.toBe(error)
    expect(exits[0]?.[2]).toContain('the action broke')
    expect(exits[0]?.[2]).not.toContain('frame11')
    expect(reported.join('\n')).not.toContain('frame11')
  })

  test('a tranche task and a backlog Issue resolve to their real branches', async () => {
    const lookups = {
      policy: () => ({ maxRounds: 4, maxTaskMinutes: 90 }) as never,
      fetchLabels: (n: number) => (n === 1564 ? ['vinaya/tranche:engine-harness-v1'] : []),
      fetchTitle: () => '[engine-harness-v1] 5 — The Engine runs one task',
      forge: testForge()
    }
    const tranche = await liveTaskInput(
      { task: 1564, agent: 'claude', dryRun: false },
      '/repo',
      '/runtime',
      'l',
      lookups
    )
    expect(tranche.branch).toBe('task/engine-harness-v1/5')
    expect(tranche.worktreePath).toBe('/repo/.worktrees/task/engine-harness-v1/5')
    const backlog = await liveTaskInput({ task: 9, agent: 'claude', dryRun: false }, '/repo', '/runtime', 'l', lookups)
    expect(backlog.branch).toBe('task/issue-9')
  })

  describe('the review-round limit a run takes', () => {
    type TrustedConfig = ReturnType<NonNullable<NonNullable<Parameters<typeof liveTaskInput>[4]>['loadTrustedConfig']>>
    const inputFor = (agent: 'claude' | 'codex', flow: 'v1' | 'v2', load: () => TrustedConfig) =>
      liveTaskInput({ task: 9, agent, dryRun: false, flow }, '/repo', '/runtime', 'l', {
        loadTrustedConfig: load,
        fetchLabels: () => [],
        fetchTitle: () => 'a backlog Issue',
        forge: testForge()
      })
    /** The effective round cap, what the round state carries, and the Engine ceiling the Flow is rendered with. */
    const effective = async (agent: 'claude' | 'codex', flow: 'v1' | 'v2', load: () => TrustedConfig) => {
      const input = await inputFor(agent, flow, load)
      const cap = input.reviewPolicy?.().maxRounds as number
      const rendered = withPolicyCeilings(flow === 'v2' ? V2_PROCESS : loaded, fixtureDir('ceiling-'), cap)
      const steps = (
        parseYaml(readFileSync(rendered.flowPath, 'utf8')) as {
          steps: Array<{ decision?: { max_revisions?: number } }>
        }
      ).steps
      return {
        cap,
        state: input.loopState.config.maxRounds,
        ceilings: [...new Set(steps.flatMap((s) => (s.decision ? [s.decision.max_revisions] : [])))],
        input
      }
    }
    /** Runs `body` from a primary checkout holding the local pacing file, with the suppressing variables unset. */
    const fromCheckoutWith = async (local: unknown, body: () => Promise<void>) => {
      const dir = realpathSync(fixtureDir('local-pacing-'))
      execFileSync('git', ['init', '-q'], { cwd: dir })
      if (local !== undefined) writeFileSync(join(dir, 'vinaya.config.local.json'), JSON.stringify(local))
      const saved = { cwd: process.cwd(), role: process.env.VINAYA_ROLE, ci: process.env.GITHUB_ACTIONS }
      delete process.env.VINAYA_ROLE
      delete process.env.GITHUB_ACTIONS
      process.chdir(dir)
      try {
        await body()
      } finally {
        process.chdir(saved.cwd)
        if (saved.role !== undefined) process.env.VINAYA_ROLE = saved.role
        if (saved.ci !== undefined) process.env.GITHUB_ACTIONS = saved.ci
      }
    }

    for (const agent of ['claude', 'codex'] as const) {
      test(`version 2 defaults to eight only when maxRounds is absent: no config, an empty policy, other fields only (${agent})`, async () => {
        for (const load of [
          () => null,
          () => ({}),
          () => ({ reviewPolicy: {} }),
          () => ({ reviewPolicy: { codeReviewThreshold: 'MAJOR' } })
        ]) {
          const seen = await effective(agent, 'v2', load as () => TrustedConfig)
          expect([seen.cap, seen.state]).toEqual([8, 8])
          // The same value feeds the Engine's own ceiling, with the approved-repair allowance beside it.
          expect(seen.ceilings).toEqual([8 + V2_APPROVED_REPAIR_ALLOWANCE])
        }
        // The other policy fields still resolve from the config the default was added to.
        const major = await inputFor(agent, 'v2', () => ({ reviewPolicy: { codeReviewThreshold: 'MAJOR' } }) as never)
        expect(major.reviewPolicy?.().codeReviewThreshold).toBe('MAJOR')
      })

      test(`an explicit limit wins in version 2, three included, and version 1 takes the same eight (${agent})`, async () => {
        for (const explicit of [1, 3, 5, 12]) {
          const seen = await effective(agent, 'v2', () => ({ reviewPolicy: { maxRounds: explicit } }) as never)
          expect([seen.cap, seen.state, seen.ceilings]).toEqual([
            explicit,
            explicit,
            [explicit + V2_APPROVED_REPAIR_ALLOWANCE]
          ])
        }
        for (const load of [() => null, () => ({ reviewPolicy: {} })]) {
          const seen = await effective(agent, 'v1', load as () => TrustedConfig)
          expect([seen.cap, seen.state, seen.ceilings]).toEqual([8, 8, [8]])
        }
        const explicit = await effective(agent, 'v1', () => ({ reviewPolicy: { maxRounds: 6 } }) as never)
        expect(explicit.cap).toBe(6)
      })

      test(`an invalid explicit value and an unreadable policy refuse instead of taking the default (${agent})`, async () => {
        for (const bad of [0, -1, 2.5]) {
          const input = await inputFor(agent, 'v2', () => ({ reviewPolicy: { maxRounds: bad } }) as never)
          expect(() => input.reviewPolicy?.()).toThrow('is not a positive integer')
        }
        const unreadable = await inputFor(agent, 'v2', () => {
          throw new Error('the forge read failed')
        })
        expect(() => unreadable.reviewPolicy?.()).toThrow('the forge read failed')
      })

      test(`the eligible local pacing override keeps its precedence over the default and an explicit limit (${agent})`, async () => {
        await fromCheckoutWith({ reviewPolicy: { maxRounds: 4 } }, async () => {
          expect((await effective(agent, 'v2', () => ({}) as never)).cap).toBe(4)
          expect((await effective(agent, 'v2', () => ({ reviewPolicy: { maxRounds: 3 } }) as never)).cap).toBe(4)
          expect((await effective(agent, 'v1', () => null)).cap).toBe(4)
        })
        // An override that sets no round limit leaves the default alone.
        await fromCheckoutWith({ reviewPolicy: { maxTaskMinutes: 10 } }, async () => {
          expect((await effective(agent, 'v2', () => null)).cap).toBe(8)
        })
        await fromCheckoutWith(undefined, async () => {
          expect((await effective(agent, 'v2', () => null)).cap).toBe(8)
        })
      })

      test(`a personal file and a default branch that cannot be read pause the run before its first round (${agent})`, async () => {
        await fromCheckoutWith({ reviewPolicy: { maxRounds: 9 } }, async () => {
          const { options, calls, handoff } = stubRun()
          const input = await inputFor(agent, 'v1', () => {
            throw new Error('the forge read failed')
          })
          const task = {
            ...options.taskInput,
            runtimeDir: options.runtimeDir,
            issueNumber: 7,
            reviewPolicy: input.reviewPolicy
          } as TaskInput
          const result = await runEngine({
            ...options,
            args: { ...options.args, agent },
            taskInput: task,
            actions: { ...options.actions, 'vinaya.prepare-run': createActions(task)['vinaya.prepare-run']! }
          })
          expect(readTrace(result.tracePath).pauseReason).toBe('infrastructure')
          expect(handoff.calls).toContain('pause-state:infrastructure')
          expect(calls.filter((call) => call.startsWith('spawn:'))).toEqual([])
        })
      })

      test(`only a version 2 run spends reviewed budgets (${agent})`, async () => {
        expect((await inputFor(agent, 'v2', () => null)).loopState.config.reviewedBudgets).toEqual({
          fixAttempts: 2,
          stalledComparisons: 3
        })
        expect((await inputFor(agent, 'v1', () => null)).loopState.config.reviewedBudgets).toBeUndefined()
      })
    }
  })

  test('the loop state carries the task title from the one Issue read at loop start', async () => {
    const reads: number[] = []
    const lookups = {
      policy: () => ({ maxRounds: 4, maxTaskMinutes: 90 }) as never,
      fetchLabels: (n: number) => (n === 1564 ? ['vinaya/tranche:engine-harness-v1'] : []),
      fetchTitle: (n: number) => {
        reads.push(n)
        if (n === 11) throw new Error('gh issue view: could not reach the forge')
        return n === 1564 ? '[engine-harness-v1] 5 — The Engine runs one task' : 'A backlog Issue'
      },
      forge: testForge()
    }
    const input = (task: number) =>
      liveTaskInput({ task, agent: 'claude', dryRun: false }, '/repo', '/runtime', 'l', lookups)
    // A tranche task's title is the one its branch derivation read.
    expect((await input(1564)).loopState.config.title).toBe('[engine-harness-v1] 5 — The Engine runs one task')
    // A backlog task's branch needs no title, so its title is read once for the Log.
    expect((await input(9)).loopState.config.title).toBe('A backlog Issue')
    // A read that fails records no title, and the loop still starts.
    const untitled = await input(11)
    expect(untitled.branch).toBe('task/issue-11')
    expect('title' in untitled.loopState.config).toBe(false)
    expect(reads).toEqual([1564, 9, 11])
  })

  test('the loop state carries the task facts from the one Issue read at loop start', async () => {
    const reads: number[] = []
    const lookups = {
      policy: () => ({ maxRounds: 4, maxTaskMinutes: 90 }) as never,
      fetchLabels: () => [],
      fetchTitle: () => 'unused',
      fetchStart: (n: number) => {
        reads.push(n)
        if (n === 11) throw new Error('gh issue view: could not reach the forge')
        return {
          title: n === 9 ? '[brain-v1] 3 — A task' : 'A task',
          url: `https://github.com/acme/repo/issues/${n}`,
          labels: n === 9 ? [{ name: 'vinaya/tranche:brain-v1' }] : [],
          milestone: n === 9 ? { title: 'Brain' } : null,
          body:
            n === 9
              ? '**Project:** log-sdk, vinaya\n\n## Documentation\n\n- `docs/a.md` — governs: x\n- `docs/b.md` — governs: y\n'
              : ''
        }
      },
      forge: testForge()
    }
    const input = (task: number) =>
      liveTaskInput({ task, agent: 'claude', dryRun: false }, '/repo', '/runtime', 'l', lookups)
    expect((await input(9)).loopState.config.taskStart).toEqual({
      tracker: 'github',
      url: 'https://github.com/acme/repo/issues/9',
      group: 'brain-v1',
      milestone: 'Brain',
      sources: ['docs/a.md', 'docs/b.md'],
      // The `**Project:**` names the same Issue read gave.
      projects: ['log-sdk', 'vinaya']
    })
    // An Issue with no tranche label, no milestone, no Documentation lines and no project records none of those.
    expect((await input(10)).loopState.config.taskStart).toEqual({
      tracker: 'github',
      url: 'https://github.com/acme/repo/issues/10'
    })
    // A failed read records none of them, and the loop still starts.
    const failed = await input(11)
    expect(failed.branch).toBe('task/issue-11')
    expect('taskStart' in failed.loopState.config).toBe(false)
    expect(reads).toEqual([9, 10, 11])
  })

  test('a fresh start derives its branch from the one start read, and a failed read falls back to the labels read', async () => {
    let starts = 0
    let labelReads = 0
    let titleReads = 0
    const lookups = {
      policy: () => ({ maxRounds: 4, maxTaskMinutes: 90 }) as never,
      fetchLabels: () => {
        labelReads += 1
        return []
      },
      fetchStart: (n: number) => {
        starts += 1
        if (n === 12) throw new Error('could not reach the forge')
        return {
          title: '[engine-harness-v1] 5 \u2014 The Engine runs one task',
          url: 'u',
          labels: [{ name: 'vinaya/tranche:engine-harness-v1' }]
        }
      },
      forge: testForge()
    }
    const input = (task: number, extra = {}) =>
      liveTaskInput({ task, agent: 'claude', dryRun: false }, '/repo', '/runtime', 'l', { ...lookups, ...extra })
    const tranche = await input(1564)
    expect(tranche.branch).toBe('task/engine-harness-v1/5')
    expect([starts, labelReads]).toEqual([1, 0])
    // A failed start read falls back to the labels read, and no best-effort title read follows it.
    const failed = await input(12, {
      fetchTitle: () => {
        titleReads += 1
        return 'unused'
      }
    })
    expect(failed.branch).toBe('task/issue-12')
    expect([starts, labelReads, titleReads]).toEqual([2, 1, 0])
  })

  test('a fresh run that names no flow hands its reviewers the pull request body the Developer staged', async () => {
    // A fake task: a fresh run of task 9001 started with no --flow, no pull request open yet, and a body the
    // Developer staged. The process's default flow is v2, so the reviewers must read that staged body.
    const root = realpathSync(fixtureDir('engine-repo-'))
    const runtimeDir = realpathSync(fixtureDir('engine-runtime-'))
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, encoding: 'utf8' }).trim()
    git('init', '-q')
    writeFileSync(join(root, 'a.txt'), 'a\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    git('worktree', 'add', '-q', '-b', 'task/issue-9001', join(root, '.worktrees', 'task', 'issue-9001'))
    const body = 'Closes #9001\n\nThe body the Developer staged.\n'
    stagedPullRequestStore(runDirectory(runtimeDir, 9001)).write({ title: 'Fake task 9001', body })
    const processFolder = resolve(import.meta.dir, '..')
    const prBodyFor = async (args: EngineArgs): Promise<string> => {
      const input = await liveTaskInput(args, root, runtimeDir, 'l', {
        policy: () => ({ maxRounds: 4, maxTaskMinutes: 90 }) as never,
        fetchLabels: () => [],
        fetchTitle: () => 'Fake task 9001',
        forge: testForge({ findOpenPrForBranch: () => null }),
        reviewSources: { baseOf: () => 'base', brief: () => 'brief', diff: () => 'diff' }
      })
      const staged = await input.stageReviewInput(1)
      return readFileSync(staged?.paths?.prBody as string, 'utf8')
    }
    const fresh: EngineArgs = { task: 9001, agent: 'codex', dryRun: false }
    const { args, loaded } = withLoadedFlow(fresh, processFolder)
    expect(loaded.flowKey).toBe('v2')
    expect(args.flow).toBe('v2')
    expect(await prBodyFor(args)).toBe(body)
  })

  test('staging the review input writes run files under the runtime directory, nothing under the repository', async () => {
    const root = realpathSync(fixtureDir('engine-repo-'))
    const runtimeDir = realpathSync(fixtureDir('engine-runtime-'))
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, encoding: 'utf8' }).trim()
    git('init', '-q')
    writeFileSync(join(root, 'a.txt'), 'a\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    git('worktree', 'add', '-q', '-b', 'task/issue-9', join(root, '.worktrees', 'task', 'issue-9'))
    const before = readdirSync(root).sort()
    const input = await liveTaskInput({ task: 9, agent: 'claude', dryRun: false }, root, runtimeDir, 'l', {
      policy: () => ({ maxRounds: 4, maxTaskMinutes: 90 }) as never,
      fetchLabels: () => [],
      fetchTitle: () => 'a backlog Issue',
      forge: testForge(),
      reviewSources: { baseOf: () => 'base', brief: () => 'brief', prBody: () => '', diff: () => 'diff' }
    })
    const staged = await input.stageReviewInput(1)
    expect(staged?.dir.startsWith(join(runtimeDir, 'tasks-execution', '9'))).toBe(true)
    // The held verdicts go to the task input's runtime directory, as do the Developer's sources.
    expect(input.runtimeDir).toBe(runtimeDir)
    const held: string[] = []
    const validate = createActions({
      ...input,
      buildVerdict: (role: string) => ({ observation: { role }, rendered: `held ${role}` }),
      reviewRound: () => 1,
      bound: { writeHeldVerdict }
    } as unknown as TaskInput)['vinaya.validate-reviewer-outputs'] as (context: never) => unknown
    const review = (role: string) => ({
      kind: 'agent-spawn',
      nodeId: role,
      exitCode: 0,
      events: [
        {
          reviewResult: {
            schemaVersion: 1,
            role,
            status: 'completed',
            headSha: 'abc123',
            manifestDigest: 'digest',
            summary: 'ok',
            findings: [],
            objectiveResults: []
          }
        }
      ]
    })
    await validate({
      results: { 'code-review': review('code-reviewer'), 'security-review': review('security-reviewer') }
    } as never)
    for (const role of ['reviewer', 'security'] as const) held.push(heldVerdictPath(runtimeDir, 9, 1, role))
    for (const path of held) expect(readFileSync(path, 'utf8')).toContain('held')
    expect(developerSourceStoreDir(runtimeDir, 9).startsWith(join(runtimeDir, 'tasks-execution', '9'))).toBe(true)
    expect(readdirSync(root).sort()).toEqual(before)
    expect(before).toEqual(['.git', '.worktrees', 'a.txt'])
  })
})

// --- the Developer's live dev-tool context -----------------------------------

const HEADER = 'Fix(cli): Share live context'
const PR_BODY = '## Report\n\nbody'

const recordedLaunches: Array<{ task: number; agent: string; round: number | null }> = []
const completedLaunches: Array<{ runId: string; resumeId: string | null }> = []

function liveContext(world: World, overrides: Partial<ReturnType<typeof fakeDeps>> = {}, task = 8) {
  const runtimeDir = fixtureDir('engine-live-context-')
  const live = engineLiveDevToolsContext({
    branch: BRANCH,
    worktreePath: '/worktree',
    task,
    runtimeDir,
    agent: 'claude',
    repo: null,
    round: () => 1,
    deps: { ...fakeDeps(world), ...overrides },
    recordLaunch: (input) => {
      recordedLaunches.push(input)
      return `run-${recordedLaunches.length}`
    },
    completeLaunch: (input) => {
      completedLaunches.push(input)
    }
  })
  return { live, runtimeDir }
}

describe('the Engine builds its Developer context from the shared live context', () => {
  const candidate = () => {
    const repo = fixtureDir('engine-protected-worktree-')
    const git = (...args: string[]) => fixtureGit(repo, ...args)
    git('init', '-qb', 'main')
    writeFileSync(join(repo, 'sample.txt'), 'base\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const branch = 'task/issue-7'
    git('checkout', '-qb', branch)
    writeFileSync(join(repo, 'sample.txt'), 'candidate\n')
    git('commit', '-qam', 'candidate')
    const head = git('rev-parse', 'HEAD')
    const settings = join(repo, 'vinaya.config.json')
    const state = initialLoopState({
      loopId: 'loop-under-test',
      task: 7,
      reviewers: ['reviewer', 'security'],
      models: {},
      maxRounds: 3,
      maxTaskMinutes: 0
    })
    return { repo, git, branch, head, settings, state }
  }

  for (const kind of ['settings', 'nested repository'] as const) {
    test(`v1: ${kind} is judged before the local checks through the Engine`, async () => {
      const { options, calls, runtimeDir } = stubRun()
      const { repo, branch, head, settings, state } = candidate()
      const gateCli = join(runtimeDir, 'check.ts')
      writeFileSync(gateCli, 'console.log("the local checks ran")\n')
      const task = {
        ...options.taskInput,
        runtimeDir,
        issueNumber: 7,
        worktreePath: repo,
        branch,
        checkProgram: gateCli,
        reviewRound: () => 1,
        loopState: state,
        remoteHead: () => head,
        bound: { pullRequestView: () => ({ number: 70, body: '', state: 'OPEN', headRefOid: head }) }
      } as TaskInput
      const { context } = engineLiveDevToolsContext({
        branch,
        worktreePath: repo,
        task: 7,
        runtimeDir,
        agent: 'claude',
        repo: null,
        round: task.reviewRound,
        deps: { ...engineDeveloperOperations(), readTaskSurface: () => null },
        enginePublication: { remoteUrl: repo, readHead: () => head, push: () => {} }
      })
      const actions = createActions(task)
      const gates: { exitCode: number; stdout?: string }[] = []
      const prompts: string[] = []
      const nested = join(repo, 'vendor')
      let developerTurns = 0
      const result = await runEngine({
        ...options,
        taskInput: task,
        devToolsContext: context,
        developerFacts: async () => ({
          ...FACTS,
          headSha: head,
          resume: { task: 7, branch, worktree: repo, remoteHead: head }
        }),
        actions: {
          ...options.actions,
          'harness.run-gates': async (input) => {
            const gate = await actions['harness.run-gates']!(input)
            gates.push(gate)
            return gate
          },
          'vinaya.assess-gate': actions['vinaya.assess-gate']!
        },
        spawnFn: (command, args, spawnOptions) => {
          const child = options.spawnFn!(command, args, spawnOptions)
          if (calls.at(-1) !== 'spawn:develop') return child
          developerTurns++
          if (developerTurns === 1 && kind === 'settings') writeFileSync(settings, '{}\n')
          if (developerTurns === 1 && kind === 'nested repository') {
            mkdirSync(nested)
            fixtureGit(nested, 'init', '-q')
            writeFileSync(join(nested, 'readme'), 'fixture\n')
          }
          if (developerTurns === 2) rmSync(kind === 'settings' ? settings : nested, { recursive: kind !== 'settings' })
          if (child.stdin) {
            const write = child.stdin.write.bind(child.stdin)
            child.stdin.write = ((chunk: string) => {
              prompts.push(String(chunk))
              return write(chunk)
            }) as typeof child.stdin.write
          }
          return child
        }
      })
      expect(result.exitCode).toBe(0)
      expect(gates.map((gate) => gate.exitCode)).toEqual([1, 0])
      const path = kind === 'settings' ? 'vinaya.config.json' : 'vendor'
      const instruction = kind === 'settings' ? 'widen_surface' : 'Remove each named folder'
      expect(gates[0]?.stdout).toContain(path)
      expect(gates[0]?.stdout).toContain(instruction)
      expect(gates[1]?.stdout).toContain('the local checks ran')
      expect(prompts.join('\n')).toContain(instruction)
      expect(prompts.join('\n')).toContain('needs no new commit')
      expect(calls.filter((call) => call.startsWith('spawn:')).slice(0, 2)).toEqual(['spawn:develop', 'spawn:develop'])
    })
  }

  test('the worktree is judged before the local checks reuse a confidence-only result in either flow', async () => {
    const { repo, branch, head, settings, state } = candidate()
    const runtimeDir = fixtureDir('judgement-confidence-')
    const checkProgram = join(runtimeDir, 'check.ts')
    writeFileSync(checkProgram, 'console.log("the local checks ran")\n')
    const previous = { kind: 'mechanical', exitCode: 0, stdout: 'earlier gate result' }
    const results = {
      'run-mechanical-gates': previous,
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: recordOutput({}, state, { answered: 'ask-confidence' })
      }
    }
    for (const flow of ['v1', 'v2'] as const) {
      let named = false
      const { context } = engineLiveDevToolsContext({
        branch,
        worktreePath: repo,
        task: 7,
        runtimeDir,
        agent: 'codex',
        repo: null,
        round: () => 2,
        deps: {
          ...engineDeveloperOperations(),
          readTaskSurface: () => (named ? { in: ['vinaya.config.json'], out: [] } : null)
        },
        enginePublication: { remoteUrl: repo, readHead: () => head, push: () => {} }
      })
      const task = {
        branch,
        checkProgram,
        issueNumber: 7,
        runtimeDir,
        worktreePath: repo,
        bound: {
          protectedChangeRefusal: context.protectedChangeRefusal,
          pullRequestView: () => ({ number: 70, body: '', state: 'OPEN', headRefOid: head })
        },
        v2: { stagedPullRequest: () => null }
      } as unknown as TaskInput
      const gate =
        flow === 'v1' ? createActions(task)['harness.run-gates']! : createV2Actions(task)['vinaya.v2-local-checks']!
      writeFileSync(settings, '{}\n')
      expect(await gate({ results } as never)).toMatchObject({
        exitCode: 1,
        stdout: expect.stringContaining('vinaya.config.json')
      })
      rmSync(settings)
      expect(await gate({ results } as never)).toEqual({ exitCode: 0, stdout: previous.stdout })
      named = true
      writeFileSync(settings, '{}\n')
      expect(await gate({ results: {} } as never)).toMatchObject({
        exitCode: 0,
        stdout: expect.stringContaining('the local checks ran')
      })
      rmSync(settings)
    }
  })

  test('a Surface command failure is judged before the local checks and becomes an infrastructure pause', async () => {
    const { repo, branch, head, settings } = candidate()
    const runtimeDir = fixtureDir('judgement-unreadable-surface-')
    const { context } = engineLiveDevToolsContext({
      branch,
      worktreePath: repo,
      task: 7,
      runtimeDir,
      agent: 'codex',
      repo: null,
      round: () => 1,
      enginePublication: { remoteUrl: repo, readHead: () => head, push: () => {} }
    })
    writeFileSync(settings, '{}\n')
    const pauses: unknown[] = []
    const task = {
      bound: { protectedChangeRefusal: context.protectedChangeRefusal },
      handoff: { pause: (request: unknown) => void pauses.push(request) }
    } as unknown as TaskInput
    const calls = await ghCallsDuring(async () => {
      for (const gate of [
        createActions(task)['harness.run-gates']!,
        createV2Actions(task)['vinaya.v2-local-checks']!
      ]) {
        expect(await gate({ results: {} } as never)).toMatchObject({ refused: true, exitCode: 1 })
      }
    })
    const requests = calls.trim().split('\n')
    expect(requests.length).toBeGreaterThanOrEqual(2)
    expect([...new Set(requests)]).toEqual(['repo view --json nameWithOwner --jq .nameWithOwner'])
    expect(pauses).toEqual(
      Array.from({ length: 2 }, () => ({
        reason: 'infrastructure',
        cause: 'forge-unreadable',
        detail: expect.stringContaining("the task's Surface could not be read")
      }))
    )
  })

  test('an unreadable inner repository is judged before the local checks and pauses either flow', async () => {
    const { repo, branch, head } = candidate()
    const runtimeDir = fixtureDir('judgement-unreadable-inner-')
    const nested = join(repo, 'nested')
    mkdirSync(nested)
    fixtureGit(nested, 'init', '-q')
    writeFileSync(join(nested, 'readme'), 'fixture\n')
    const { context } = engineLiveDevToolsContext({
      branch,
      worktreePath: repo,
      task: 7,
      runtimeDir,
      agent: 'codex',
      repo: null,
      round: () => 1,
      deps: { ...engineDeveloperOperations(), readDefaultBranchTip: () => null },
      enginePublication: { remoteUrl: repo, readHead: () => head, push: () => {} }
    })
    const pauses: unknown[] = []
    const task = {
      bound: { protectedChangeRefusal: context.protectedChangeRefusal },
      handoff: { pause: (request: unknown) => void pauses.push(request) }
    } as unknown as TaskInput
    for (const gate of [createActions(task)['harness.run-gates']!, createV2Actions(task)['vinaya.v2-local-checks']!]) {
      expect(await gate({ results: {} } as never)).toMatchObject({
        refused: true,
        exitCode: 1,
        stdout: expect.stringContaining('inner-repository')
      })
    }
    expect(pauses).toHaveLength(2)
    for (const pause of pauses) expect(pause).toMatchObject({ reason: 'infrastructure', cause: 'forge-unreadable' })
  })

  test('a missing judgement stops before the local checks in either flow', async () => {
    const task = { bound: {} } as TaskInput
    for (const gate of [createActions(task)['harness.run-gates']!, createV2Actions(task)['vinaya.v2-local-checks']!]) {
      await expect(gate({ results: {} } as never)).rejects.toThrow('has no protected-change judgement wired')
    }
  })

  test('the runner builds that context through the shared module and keeps no push or pull-request open of its own', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'bin', 'run-engine.ts'), 'utf8')
    expect(source).toContain('createLiveDeveloperContext(')
    expect(source).not.toMatch(/['"]push['"]/)
    expect(source).not.toMatch(/['"]pr['"],\s*['"]create['"]/)
    expect(source).not.toContain('createEngineLiveDeveloperContext')
  })

  test('a publication runs the shared module: its commit, Broker push and pull-request open, never git or gh', async () => {
    const world = makeWorld()
    const { live } = liveContext(world)
    await live.beginTurn()
    // The turn's start recorded the head it publishes against and the branch base.
    expect(live.state.turnPreHead).toBe('head-0')
    expect(live.state.publicationExpectedBase).toBe(BASE)
    const published = await live.context.publishChanges(HEADER)
    expect(published).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
    expect(world.commits).toEqual([HEADER])
    expect(world.pushes.map((push) => push.sha)).toEqual(['commit-1'])
    expect(world.pushes[0]).toMatchObject({ task: 8, branch: BRANCH, agent: 'claude', round: 1 })
    const opened = await live.context.openPullRequest('[t] 8 — Title', PR_BODY)
    expect(opened).toEqual({ ok: true, result: { prNumber: 7 } })
    expect(world.opened).toHaveLength(1)
  })

  test('a head that moved during the turn is refused against the recorded pre-turn head', async () => {
    const world = makeWorld()
    const { live } = liveContext(world)
    await live.beginTurn()
    world.head = 'committed-by-the-developer'
    const result = await live.context.publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('head moved')
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
  })

  test('the next turn records its own starting head', async () => {
    const world = makeWorld()
    const { live } = liveContext(world)
    await live.beginTurn()
    await live.context.publishChanges(HEADER)
    world.head = 'after-review'
    await live.beginTurn()
    expect(live.state.turnPreHead).toBe('after-review')
  })

  test('the pushed range starts at the remote head, so a push authorizes exactly the commits after it', async () => {
    const world = makeWorld({ remote: 'remote-1', head: 'remote-1' })
    const { live } = liveContext(world)
    await live.beginTurn()
    await live.context.publishChanges(HEADER)
    expect(world.rangeBases.length).toBeGreaterThan(0)
    expect(world.rangeBases.every((base) => base === 'remote-1')).toBe(true)
    expect(world.pushes[0]?.touchedPaths).toEqual([OWN])
  })

  test('a path beyond the Surface is recorded in the opened pull request body', async () => {
    const world = makeWorld({ changed: [OWN, OUTSIDE] })
    const { live } = liveContext(world)
    await live.beginTurn()
    await live.context.publishChanges(HEADER)
    await live.context.openPullRequest('[t] 8 — Title', PR_BODY)
    expect(world.opened[0]?.body).toContain('VINAYA:BEYOND-SURFACE')
    expect(world.opened[0]?.body).toContain(OUTSIDE)
  })

  test('records are written under write attribution: the driver tool call is not reported, a worker write is', async () => {
    const world = makeWorld()
    const { live, runtimeDir } = liveContext(world)
    const control = taskControlDir(runtimeDir, 8)
    mkdirSync(control, { recursive: true })
    world.push = (input) => {
      // The Broker records the effect while the driver's own tool call runs.
      writeFileSync(join(control, 'effect.json'), input.sha)
      return { ok: true }
    }
    await live.beginTurn()
    await live.context.publishChanges(HEADER)
    expect(live.changedProtectedPaths()).toEqual([])
    writeFileSync(join(control, 'worker.json'), 'written between tool calls')
    expect(live.changedProtectedPaths()).toContain(control)
  })

  test('a protected path the Surface does not name is refused before anything is committed', async () => {
    const world = makeWorld({ changed: [OWN, WORKFLOW] })
    const { live, runtimeDir } = liveContext(world)
    world.push = brokerPush(() => runtimeDir)
    await live.beginTurn()
    const result = await live.context.publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('protected administrative policy path')
    expect(world.commits).toEqual([])
    expect(world.remote).toBe('head-0')
  })

  test('before anything of the branch runs: the check call with no pull request open asks the Engine context', async () => {
    const world = makeWorld({ changed: [OWN, '.vinaya/hooks/pre-commit'] })
    const started: string[] = []
    const { live, runtimeDir } = liveContext(world, {
      buildVendoredCliIfMissing: () => {
        started.push('build')
      },
      runWorktreeChecks: async () => {
        started.push('checks')
        return { passed: true, output: '' }
      }
    })
    await live.beginTurn()
    const tools = withV2DevTools(live.context, {
      worktreePath: runtimeDir,
      runId: 'run-1',
      branch: BRANCH,
      store: stagedPullRequestStore(join(runtimeDir, 'v2')),
      findOpenPullRequest: () => null,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      runLocalChecks: () => {
        started.push('local checks')
        return { passed: true, output: '' }
      }
    })
    const result = await tools.runChecks()
    expect(result).toMatchObject({ ok: false, error: { check: 'protected-path' } })
    if (!result.ok) expect(result.error.output).toContain('- `.vinaya/hooks/pre-commit`')
    expect(started).toEqual([])
  })

  test('a refused push leaves the work committed and unpushed, and the next Developer prompt quotes the refusal', async () => {
    const world = makeWorld()
    world.pushResults.push({ ok: false, refusal: '(fail) tests/a.test.ts > breaks', hook: true })
    const { live } = liveContext(world)
    await live.beginTurn()
    const refused = await live.context.publishChanges(HEADER)
    expect(refused.ok).toBe(false)
    expect(world.commits).toEqual([HEADER])
    expect(world.remote).toBe('head-0')
    expect(live.state.lastPushRefusal).toBe('(fail) tests/a.test.ts > breaks')
    const prompt = developerPrompt('x', { ...FACTS, lastPushRefusal: live.state.lastPushRefusal }, {})
    expect(prompt).toContain('Your last `publish_changes` for this branch was refused by the pre-push hook')
    expect(prompt).toContain('(fail) tests/a.test.ts > breaks')
    expect(developerPrompt('x', FACTS, {})).not.toContain('refused by the pre-push hook')
    // The retry pushes the committed work without a second commit.
    const retried = await live.context.publishChanges(HEADER)
    expect(retried.ok).toBe(true)
    expect(world.commits).toEqual([HEADER])
    expect(live.state.lastPushRefusal).toBeNull()
  })

  test('a clean worktree with an open pull request publishes nothing', async () => {
    const world = makeWorld({ dirty: [], pr: { number: 7 }, prBody: PR_BODY })
    const { live } = liveContext(world)
    await live.beginTurn()
    expect(await live.context.publishChanges(HEADER)).toMatchObject({ ok: true, result: { pushedHead: 'head-0' } })
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
    expect(world.opened).toEqual([])
  })

  test('a restart with the pull request open attaches without a second commit, push or open', async () => {
    const world = makeWorld({ dirty: [], pr: { number: 7 }, prBody: PR_BODY })
    // A new process: a new context with no state from the earlier run.
    const { live } = liveContext(world)
    await live.beginTurn()
    expect((await live.context.publishChanges(HEADER)).ok).toBe(true)
    const again = await live.context.openPullRequest('[t] 8 — Title', PR_BODY)
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.error.check).toBe('pr-exists')
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
    expect(world.opened).toEqual([])
  })

  test('read_pull_request returns the log tail of a failed check', async () => {
    const world = makeWorld({ pr: { number: 7 } })
    world.view = {
      prNumber: 7,
      state: 'OPEN',
      head: 'head-0',
      checks: [],
      reviews: [],
      body: PR_BODY,
      failedChecks: failedCheckLogsOnHead(
        'head-0',
        () => [{ name: 'unit', id: 41 }],
        () => 'expected 1, received 2'
      )
    }
    const { live } = liveContext(world)
    const view = await live.context.readPullRequest()
    expect(view.ok).toBe(true)
    if (view.ok)
      expect(view.result.failedChecks).toEqual([{ check: 'unit', runId: 41, logTail: 'expected 1, received 2' }])
  })

  describe('fetch_documentation', () => {
    const page = (body: string): FetchDocumentationDeps => ({
      resolve: async () => [{ address: '93.184.215.14', family: 4 }],
      request: async () => ({
        status: 200,
        headers: { 'content-type': 'text/markdown' },
        body: new TextEncoder().encode(body),
        framed: true
      }),
      now: () => new Date('2026-10-14T00:00:00.000Z')
    })

    test('issues a source receipt for real content, in the task source store', async () => {
      const world = makeWorld()
      const { live, runtimeDir } = liveContext(world, {
        fetchDocumentationDeps: page(`# Hooks\n\n${'Documentation. '.repeat(100)}`)
      })
      const result = await live.context.fetchDocumentation({ url: 'https://docs.example.com/hooks' })
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.result.receipt).toMatchObject({ recorded: true })
      const receipts = readFileSync(sourceReceiptsPath(developerSourceStoreDir(runtimeDir, 8)), 'utf8')
      expect(receipts).toContain('https://docs.example.com/hooks')
    })

    test('issues none for a near-empty page', async () => {
      const world = makeWorld()
      const { live, runtimeDir } = liveContext(world, { fetchDocumentationDeps: page('tiny') })
      const result = await live.context.fetchDocumentation({ url: 'https://docs.example.com/hooks' })
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.result.receipt).toMatchObject({ recorded: false })
      expect(existsSync(sourceReceiptsPath(developerSourceStoreDir(runtimeDir, 8)))).toBe(false)
    })
  })
})

// --- the reviewers reach their tool host -------------------------------------

const SPEC = 'specs/isolation.md'

describe('the tool host serves the reviewer roles as well as the Developer', () => {
  test('starts a host per role, and each reviewer reads a pinned source through read_source', async () => {
    const repo = fixtureDir('engine-read-source-')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    git('config', 'commit.gpgsign', 'false')
    mkdirSync(join(repo, 'specs'))
    writeFileSync(join(repo, SPEC), '# Isolation\n\nThe writable roots.\n')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    const { options, runtimeDir } = stubRun()
    await prepareSources({
      brief: `## Objectives\n\nO1. Something.\n\n## Documentation\n\n- ${SPEC} — the mechanism it governs (O1)\n\n## Premises\n`,
      round: 1,
      base: git('rev-parse', 'HEAD'),
      storeDir: developerSourceStoreDir(runtimeDir, 7),
      deps: {
        readObject: gitObjectReader(repo),
        fetch: {
          resolve: async () => [],
          request: async () => {
            throw new Error('no network')
          },
          now: () => new Date()
        },
        now: () => new Date()
      }
    })
    const served: Record<string, NonNullable<Parameters<EngineRunOptions['startHost']>[0]['context']>> = {}
    await runEngine({
      ...options,
      taskInput: { ...options.taskInput, worktreePath: repo } as unknown as TaskInput,
      startHost: async (host) => {
        served[host.role] = host.context
        return { close: async () => {} }
      }
    })
    expect(Object.keys(served).sort()).toEqual(['code-reviewer', 'developer', 'security'])
    for (const role of ['code-reviewer', 'security']) {
      const read = await served[role]?.readSource?.({ sourceId: SPEC })
      expect(read?.ok).toBe(true)
      if (read?.ok) expect(read.result.content).toContain('The writable roots.')
    }
  })

  for (const [vendor, file] of [
    ['claude-code', 'role-mcp.json'],
    ['codex', 'config.toml']
  ] as const) {
    test(`each reviewer ${vendor} launch runs in that attempt's scratch directory, the Developer in its worktree`, () => {
      const generatedRoot = fixtureDir('engine-reviewer-cwd-')
      const roles = createRoleLaunchers({ vendor, generatedRoot })
      const seen: Array<{ cwd?: string; args: string[] }> = []
      const wrapped = withReviewerWorkingDirectory(
        (_command, args, options) => {
          seen.push({ ...(options?.cwd ? { cwd: options.cwd } : {}), args: [...args] })
          return stubAgent('reviewer', [])
        },
        generatedRoot,
        (role) => (role === 'developer' ? '/wt/task' : `/scratch/${role}/attempt-2`)
      )
      for (const role of ['developer', 'code-reviewer', 'security-reviewer'] as const) {
        const launcher = roles[role]
        if (!launcher) throw new Error(`missing ${role} launcher`)
        wrapped(launcher.command, launcher.buildArgs({ permission: `${role}/grants.yaml`, maxTurns: 100 }), {
          env: launcher.env ?? {},
          cwd: '/repo'
        })
      }
      expect(seen.map(({ cwd }) => cwd)).toEqual([
        '/wt/task',
        '/scratch/reviewer/attempt-2',
        '/scratch/security/attempt-2'
      ])
    })

    test(`each reviewer's ${vendor} launch names its own host`, () => {
      const generatedRoot = fixtureDir('engine-launch-shapes-')
      createRoleLaunchers({
        vendor,
        generatedRoot,
        mcpCommands: {
          developer: '/shims/developer.sh',
          'code-reviewer': '/shims/code-reviewer.sh',
          'security-reviewer': '/shims/security-reviewer.sh'
        }
      })
      for (const role of ['developer', 'code-reviewer', 'security-reviewer']) {
        const config = readFileSync(join(generatedRoot, role, file), 'utf8')
        expect(config).toContain(`/shims/${role}.sh`)
        for (const other of ['developer', 'code-reviewer', 'security-reviewer'].filter((name) => name !== role))
          expect(config).not.toContain(`/shims/${other}.sh`)
      }
    })

    test(`each ${vendor} role launch carries a capability of its own dispatch, revoked when that launch ends`, () => {
      const generatedRoot = fixtureDir('engine-dispatch-capability-')
      const roles = createRoleLaunchers({ vendor, generatedRoot })
      // A peer is inside a dispatch only when it is that dispatch's own launched process.
      const tables = {
        developer: createDispatchCapabilityTable({ descendsFrom: (pid, ancestor) => pid === ancestor }),
        reviewer: createDispatchCapabilityTable({ descendsFrom: (pid, ancestor) => pid === ancestor }),
        security: createDispatchCapabilityTable({ descendsFrom: (pid, ancestor) => pid === ancestor })
      }
      const shims: Record<keyof typeof tables, Array<string | undefined>> = {
        developer: [],
        reviewer: [],
        security: []
      }
      const dispatches = Object.fromEntries(
        (Object.keys(tables) as Array<keyof typeof tables>).map((role) => [
          role,
          {
            capabilities: tables[role],
            ttlMs: 60_000,
            writeShim: (capability?: string) => shims[role].push(capability)
          }
        ])
      )
      const closers: Array<() => void> = []
      let nextPid = 4100
      const wrapped = withDispatchCapabilities(
        () => {
          const pid = nextPid++
          let onClose: ((code: number | null) => void) | undefined
          closers.push(() => onClose?.(0))
          return {
            pid,
            stdin: null,
            stdout: null,
            stderr: null,
            on: (event: string, listener: (value: never) => void) => {
              if (event === 'close') onClose = listener as (code: number | null) => void
            },
            kill: () => {}
          } as unknown as SpawnedProcessLike
        },
        generatedRoot,
        dispatches
      )
      for (const role of ['developer', 'code-reviewer', 'security-reviewer'] as const) {
        const launcher = roles[role]
        if (!launcher) throw new Error(`missing ${role} launcher`)
        wrapped(launcher.command, launcher.buildArgs({ permission: `${role}/grants.yaml`, maxTurns: 100 }), {
          env: launcher.env ?? {},
          cwd: '/repo'
        })
      }
      const developer = shims.developer[0] as string
      const reviewer = shims.reviewer[0] as string
      expect(developer).toMatch(/^[0-9a-f-]{36}$/)
      expect(new Set([developer, reviewer, shims.security[0]]).size).toBe(3)
      // Served only from inside the dispatch it was minted for.
      expect(tables.developer.verify(developer, 4100)).toBeNull()
      expect(tables.developer.verify(developer, 4101)?.reason).toBe('replayed')
      // Another role's capability on this role's host is replayed from another dispatch.
      expect(tables.developer.verify(reviewer, 4100)?.reason).toBe('replayed')
      expect(tables.developer.verify(undefined, 4100)?.reason).toBe('missing')
      // The Developer's launch ends: its capability is revoked and its shim carries none.
      closers[0]?.()
      expect(tables.developer.verify(developer, 4100)?.reason).toBe('revoked')
      expect(shims.developer).toEqual([developer, undefined])
      expect(tables.reviewer.verify(reviewer, 4101)).toBeNull()
    })
  }
})

describe('the repository a run works in', () => {
  test('is the git top level of the starting directory, not the folder the runner ships in', () => {
    const dir = realpathSync(fixtureDir('engine-target-repo-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    mkdirSync(join(dir, 'nested'))
    expect(targetRepoRoot(join(dir, 'nested'))).toBe(dir)
    expect(targetRepoRoot(join(dir, 'nested'))).not.toBe(resolve(import.meta.dir, '../../../..'))
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('a Developer turn on the Engine path', () => {
  test('records the launch the Broker authenticates its pushes against', async () => {
    const before = recordedLaunches.length
    const { live } = liveContext(makeWorld(), {}, 31)
    await live.beginTurn()
    expect(recordedLaunches.length).toBe(before + 1)
    expect(recordedLaunches.at(-1)).toMatchObject({ task: 31, agent: 'claude', round: 1 })
  })
})

describe('the Developer launch schema', () => {
  const launcher = (args: string[]) => ({ command: 'agent', allowedPermissions: [], buildArgs: () => [...args] })
  test('Claude gets the current turn schema inline at every launch', () => {
    let sources = ['`a.md`']
    const wrapped = withTurnSchema(launcher(['-p', '--json-schema', '{"static":true}']), '/unused', () => ({ sources }))
    expect(wrapped.buildArgs({} as never)).toEqual(['-p', '--json-schema', JSON.stringify({ sources: ['`a.md`'] })])
    sources = ['`b.md`']
    expect(wrapped.buildArgs({} as never)[2]).toBe(JSON.stringify({ sources: ['`b.md`'] }))
  })
  test('Codex gets a rewritten schema file at every launch', () => {
    const dir = fixtureDir('turn-schema-')
    const wrapped = withTurnSchema(launcher(['exec', '--output-schema', '/static.json']), dir, () => ({ n: 1 }))
    const args = wrapped.buildArgs({} as never)
    expect(args[2]).toBe(join(dir, 'turn-output.schema.json'))
    expect(JSON.parse(readFileSync(args[2] as string, 'utf8'))).toEqual({ n: 1 })
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('closing a Developer turn on the Engine path', () => {
  test('closes the launch it began, with the vendor session, once', async () => {
    const { live } = liveContext(makeWorld(), {}, 32)
    await live.beginTurn()
    const runId = `run-${recordedLaunches.length}`
    live.completeTurn('session-abc')
    live.completeTurn('session-abc')
    expect(completedLaunches.filter((c) => c.runId === runId)).toEqual([
      expect.objectContaining({ runId, resumeId: 'session-abc' })
    ])
  })
})

describe('a Developer turn installs again after a merge that changed a dependency input', () => {
  const gitIn = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  /** A real worktree whose second commit changed `changedFile`, and a fake merge that reports that commit as the merge. */
  function mergedWorktree(changedFile: string) {
    const dir = fixtureDir('engine-install-worktree-')
    gitIn(dir, 'init', '-q', '-b', 'main')
    gitIn(dir, 'config', 'user.name', 't')
    gitIn(dir, 'config', 'user.email', 't@t')
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    gitIn(dir, 'add', '-A')
    gitIn(dir, 'commit', '-q', '-m', 'one')
    const oldHead = gitIn(dir, 'rev-parse', 'HEAD')
    mkdirSync(join(dir, changedFile, '..'), { recursive: true })
    writeFileSync(join(dir, changedFile), '{}\n')
    gitIn(dir, 'add', '-A')
    gitIn(dir, 'commit', '-q', '-m', 'two')
    const head = gitIn(dir, 'rev-parse', 'HEAD')
    return { dir, oldHead, head }
  }

  function context(
    world: World,
    wt: { dir: string; oldHead: string; head: string },
    runtimeDir: string,
    options: { merges: boolean; install?: (path: string) => void; task?: number }
  ) {
    const base = fakeDeps(world)
    return engineLiveDevToolsContext({
      branch: BRANCH,
      worktreePath: wt.dir,
      task: options.task ?? 41,
      runtimeDir,
      agent: 'claude',
      repo: null,
      round: () => 1,
      deps: {
        ...base,
        readDefaultBranchTip: () => 'tip-1',
        mergeDefaultTip: () =>
          options.merges
            ? { ok: true as const, merged: true as const, oldHead: wt.oldHead, head: wt.head }
            : { ok: true as const, merged: false as const, head: wt.head },
        installWorktreeDependencies:
          options.install ??
          ((path: string) => {
            world.installs.push(path)
          })
      },
      recordLaunch: () => 'run-install',
      completeLaunch: () => {}
    })
  }

  test('a merge that changed a package manifest installs before the turn start is recorded', async () => {
    const world = makeWorld()
    const wt = mergedWorktree('packages/x/package.json')
    let preHeadAtInstall: string | null | undefined
    const runtimeDir = fixtureDir('engine-install-runtime-')
    const live = context(world, wt, runtimeDir, {
      merges: true,
      install: (path) => {
        preHeadAtInstall = live.state.turnPreHead
        world.installs.push(path)
      }
    })
    await live.beginTurn()
    expect(world.installs).toEqual([wt.dir])
    expect(preHeadAtInstall).toBeNull()
    expect(live.state.turnPreHead).toBe('head-0')
    expect(existsSync(join(taskControlDir(runtimeDir, 41), 'owed-dependency-install'))).toBe(false)
  })

  test('a merge that changed no dependency input, and a turn that merged nothing, install nothing', async () => {
    const world = makeWorld()
    const wt = mergedWorktree('src/code.ts')
    await context(world, wt, fixtureDir('engine-install-runtime-'), { merges: true }).beginTurn()
    await context(world, wt, fixtureDir('engine-install-runtime-'), { merges: false }).beginTurn()
    expect(world.installs).toEqual([])
  })

  test('a failing install pauses the turn start with the installer text and reads no turn head', async () => {
    const world = makeWorld()
    const wt = mergedWorktree('bun.lock')
    const live = context(world, wt, fixtureDir('engine-install-runtime-'), {
      merges: true,
      install: () => {
        throw new Error('dependency install failed in worktree (exit 1):\nerror: package not found')
      }
    })
    await expect(live.beginTurn()).rejects.toThrow('error: package not found')
    expect(live.state.turnPreHead).toBeNull()
  })

  test('a fresh context on the same runtime directory installs after a failed install, although nothing is merged', async () => {
    const world = makeWorld()
    const wt = mergedWorktree('bun.lock')
    const runtimeDir = fixtureDir('engine-install-runtime-')
    const failing = context(world, wt, runtimeDir, {
      merges: true,
      install: () => {
        throw new Error('registry unreachable')
      }
    })
    await expect(failing.beginTurn()).rejects.toThrow('registry unreachable')
    expect(existsSync(join(taskControlDir(runtimeDir, 41), 'owed-dependency-install'))).toBe(true)
    // The resumed run: the branch holds the merge already, so the merge step reports nothing merged.
    const resumed = context(world, wt, runtimeDir, { merges: false })
    await resumed.beginTurn()
    expect(world.installs).toEqual([wt.dir])
    expect(existsSync(join(taskControlDir(runtimeDir, 41), 'owed-dependency-install'))).toBe(false)
    // The install returned, so the next turn owes nothing.
    await context(world, wt, runtimeDir, { merges: false }).beginTurn()
    expect(world.installs).toEqual([wt.dir])
  })
})

describe('the CLI entry commands run from inside the Engine runner', () => {
  test('is the one the runner names, not the runner script itself', async () => {
    const { cliEntryPath, CLI_ENTRY_ENV } = await import('../tools/cli-entry')
    const before = process.env[CLI_ENTRY_ENV]
    process.env[CLI_ENTRY_ENV] = '/opt/vinaya/apps/cli/src/index.ts'
    try {
      expect(cliEntryPath()).toBe('/opt/vinaya/apps/cli/src/index.ts')
      delete process.env[CLI_ENTRY_ENV]
      expect(cliEntryPath()).toBe(process.argv[1] as string)
    } finally {
      if (before === undefined) delete process.env[CLI_ENTRY_ENV]
      else process.env[CLI_ENTRY_ENV] = before
    }
  })
})

describe('a reviewer launch that exits non-zero', () => {
  test('reports the exit with the tail of its stderr, so the pause names the reason', async () => {
    const launch = tolerateReviewerExit(
      (command, args, options) => spawn(command, [...args], { ...options, stdio: ['pipe', 'pipe', 'pipe'] }) as never,
      () => true
    )
    const child = launch('sh', ['-c', 'echo "Not inside a trusted directory" >&2; exit 1'], {
      cwd: tmpdir(),
      env: process.env
    })
    const out: string[] = []
    child.stdout?.on('data', (chunk) => void out.push(chunk.toString()))
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve))
    expect(code).toBe(0)
    expect(JSON.parse(out.join('').trim())).toEqual({
      type: AGENT_EXIT_EVENT,
      exit_code: 1,
      stderr: 'Not inside a trusted directory'
    })
  })
})

describe("the reviewers' Tokens line on the Engine path", () => {
  const head = 'a'.repeat(40)
  const inputs = {
    manifest: {
      headSha: head,
      baseSha: 'e'.repeat(40),
      briefHash: 'b'.repeat(64),
      objectivesVersion: 'c'.repeat(64),
      rulingOrdinal: 0,
      policyDigest: 'd'.repeat(64)
    },
    objectives: []
  } as never
  const completed = (role: 'reviewer' | 'security') =>
    ({
      schemaVersion: 1,
      status: 'completed',
      role: role === 'reviewer' ? 'code-reviewer' : 'security-reviewer',
      headSha: head,
      manifestDigest: 'f'.repeat(64),
      summary: role === 'reviewer' ? 'Conforms to the brief.' : 'none found — atta-labs/secret-scan passed',
      findings: [],
      objectiveResults: []
    }) as never

  test('a fresh task input restores checkpointed reviewer usage after a restart before verdict construction', async () => {
    const run = stubRun()
    const fresh = () =>
      liveTaskInput({ task: 7, agent: 'claude', dryRun: false }, run.runtimeDir, run.runtimeDir, 'loop-under-test', {
        fetchTitle: () => 'A task',
        fetchLabels: () => [],
        policy: () => DEFAULT_REVIEW_POLICY,
        forge: testForge()
      })
    const firstTask = await fresh()
    run.options.taskInput = { ...run.options.taskInput, recordUsage: firstTask.recordUsage, reviewRound: () => 1 }
    let rendered: string[] = []
    run.options.actions = {
      ...run.options.actions,
      'vinaya.validate-reviewer-outputs': async () => {
        rendered = await Promise.all(
          ['reviewer', 'security'].map(
            async (role) =>
              (
                await firstTask.buildVerdict(
                  role as 'reviewer' | 'security',
                  completed(role as 'reviewer' | 'security'),
                  inputs
                )
              ).rendered
          )
        )
        return { exitCode: 0 }
      }
    }
    let launches = 0
    run.options.spawnFn = (_command, args) => {
      launches++
      const role = (args[args.indexOf('--settings') + 1] ?? '').split('/').at(-2) ?? ''
      return stubAgent(role, [
        ...(AGENT_LINES[role] ?? []),
        JSON.stringify({ type: 'result', usage: { input_tokens: 4321, output_tokens: 87 } })
      ])
    }
    const completedSteps = new Set<string>()
    run.options.observe = (event) => {
      if (event.type === 'node:complete' && ['code-review', 'security-review'].includes(event.nodeId)) {
        completedSteps.add(event.nodeId)
        if (completedSteps.size === 2) run.options.control!.halt('driver stopped before verdict')
      }
    }
    const first = await runEngine(run.options)
    expect(first.exitCode).toBe(2)
    expect(rendered).toEqual([])
    expect(launches).toBe(3)
    const restoredTask = await fresh()
    expect(restoredTask.usageOf?.('reviewer')).toBeNull()
    run.options.taskInput = { ...run.options.taskInput, recordUsage: restoredTask.recordUsage }
    run.options.actions = {
      ...run.options.actions,
      'vinaya.validate-reviewer-outputs': async () => {
        rendered = await Promise.all(
          ['reviewer', 'security'].map(
            async (role) =>
              (
                await restoredTask.buildVerdict(
                  role as 'reviewer' | 'security',
                  completed(role as 'reviewer' | 'security'),
                  inputs
                )
              ).rendered
          )
        )
        return { exitCode: 0 }
      }
    }
    const resumed = await runEngine({
      ...run.options,
      control: createRunControl(),
      observe: () => {},
      heldPullRequestConflicts: async () => false
    })
    expect(resumed.exitCode).toBe(0)
    expect(launches).toBe(3)
    expect(rendered).toHaveLength(2)
    for (const verdict of rendered) expect(verdict).toContain('claude — 4321/87/—')
  })

  for (const agent of ['claude', 'codex'] as const)
    for (const role of ['reviewer', 'security'] as const)
      test(`a ${agent} ${role} verdict carries the tokens its launch reported`, async () => {
        const runtimeDir = fixtureDir('engine-tokens-')
        const live = await liveTaskInput({ task: 7, agent, dryRun: false }, runtimeDir, runtimeDir, 'loop-1', {
          fetchTitle: () => 'A task',
          fetchLabels: () => [],
          policy: () => DEFAULT_REVIEW_POLICY,
          forge: testForge()
        })
        expect((await live.buildVerdict(role, completed(role), inputs)).rendered).toContain('—/—/—')
        live.recordUsage?.(role, { input: 4321, output: 87 })
        expect(live.usageOf?.(role)).toEqual({ input: 4321, output: 87 })
        expect((await live.buildVerdict(role, completed(role), inputs)).rendered).toContain(`${agent} — 4321/87/—`)
      })
})

describe('launch usage attribution', () => {
  test('each role launch snapshots its review round and durable attempt before completion', async () => {
    const run = stubRun()
    run.options.taskInput.reviewRound = () => 2
    run.options.sink.runId = `stub-run-${randomUUID()}`
    await runEngine(run.options)
    const turns = agentTurnsOf(processLocalCopyFolder(), run.options.sink.runId)
    expect(turns.map(({ seat, round, attempt }) => ({ seat, round, attempt }))).toEqual([
      { seat: 'developer', round: 2, attempt: 1 },
      { seat: 'code-reviewer', round: 2, attempt: 1 },
      { seat: 'security', round: 2, attempt: 1 }
    ])
    const first = claimLaunchAttribution(run.runtimeDir, 'resumed-thread', 'reviewer', 2)
    const resumed = claimLaunchAttribution(run.runtimeDir, 'resumed-thread', 'reviewer', 2)
    expect([first.attempt, resumed.attempt]).toEqual([1, 2])
    expect(claimLaunchAttribution(run.runtimeDir, 'resumed-thread', 'reviewer', 3).attempt).toBe(3)
  })
})
describe('launch usage model attribution', () => {
  for (const requested of [undefined, 'requested-review-model'])
    test(`all roles preserve the requested model or explicit unknown (${requested ?? 'unknown'})`, async () => {
      const run = stubRun()
      run.options.args.model = requested
      run.options.sink.runId = `stub-run-${randomUUID()}`
      await runEngine(run.options)
      const turns = agentTurnsOf(processLocalCopyFolder(), run.options.sink.runId)
      expect(turns).toHaveLength(3)
      // The model a turn asked for is on its span; with none requested there is none, never a vendor name.
      expect(turns.map((turn) => turn.requestModel)).toEqual([requested, requested, requested])
    })
})

describe('tool-host bridges reach their own role launcher', () => {
  test('every tool-host role files its bridge under a manifest role name; the security host under security-reviewer', () => {
    const hostRoles = ['developer', 'code-reviewer', 'security'] as const
    for (const role of hostRoles) expect(VINAYA_LAUNCHED_ROLES).toContain(launcherRoleOf(role))
    expect(launcherRoleOf('security')).toBe('security-reviewer')
    expect(new Set(hostRoles.map(launcherRoleOf)).size).toBe(hostRoles.length)
  })
})

describe('generated role configs reach their own bridge', () => {
  const bridgeOf = (vendor: 'claude-code' | 'codex', roleDir: string): string => {
    if (vendor === 'claude-code') {
      const mcp = JSON.parse(readFileSync(join(roleDir, 'role-mcp.json'), 'utf8')) as {
        mcpServers: Record<string, { command: string }>
      }
      return mcp.mcpServers.vinaya_dev_tools?.command ?? ''
    }
    const toml = readFileSync(join(roleDir, 'config.toml'), 'utf8')
    const table = toml.slice(toml.indexOf('[mcp_servers.vinaya_dev_tools]'))
    return /command = "([^"]*)"/.exec(table)?.[1] ?? ''
  }
  for (const vendor of ['claude-code', 'codex'] as const) {
    test(`${vendor}: every role's vinaya_dev_tools command is that role's own bridge shim`, () => {
      const runDir = fixtureDir('role-bridges-')
      const generatedRoot = join(runDir, 'generated')
      createRoleLaunchers({ vendor, generatedRoot, mcpCommands: roleBridgeCommands(runDir, ROLE_HOST_BRIDGES) })
      for (const bridge of ROLE_HOST_BRIDGES) {
        const command = bridgeOf(vendor, join(generatedRoot, launcherRoleOf(bridge.role)))
        expect({ role: bridge.role, command }).toEqual({ role: bridge.role, command: join(runDir, bridge.file) })
        expect(command).not.toBe('vinaya-dev-bridge')
      }
    })
  }
})

describe("version 2's stage-change lines", () => {
  test('every node of the version-2 flow maps to exactly one stage, and nothing else is mapped', () => {
    const flowNodes = [...readFileSync(V2_PROCESS.flowPath, 'utf8').matchAll(/^\s*- (?:\{ )?id: ([a-z-]+)/gm)].map(
      (match) => match[1] as string
    )
    expect(flowNodes.length).toBeGreaterThan(30)
    expect(Object.keys(V2_NODE_STAGES).sort()).toEqual([...new Set(flowNodes)].sort())
    for (const stage of Object.values(V2_NODE_STAGES)) expect(Object.keys(STAGES)).toContain(stage)
  })

  test('every recorded pause reason maps to one paused stage, and that stage names who must act', () => {
    const expected: Record<string, string> = {
      principal: 'paused_principal',
      planner: 'paused_principal',
      operator: 'paused_operator',
      self: 'paused_operator'
    }
    for (const [reason, profile] of Object.entries(PAUSE_REASON_PROFILE)) {
      const stage = stageOfPause(reason, `a detail for ${reason}`)
      expect({ reason, stage }).toEqual({ reason, stage: expected[profile.requestedAuthority] as never })
      expect(PAUSED_STAGE_ACTOR[stage]).toBeDefined()
    }
    // A pause for the agent's usage limit waits on the Developer's agent, which resumes at its reset.
    const detail = usageLimitPauseDetail({ agent: 'claude', message: 'limit', resetAtMs: null }, 0)
    expect(stageOfPause('infrastructure', detail)).toBe('paused_developer')
  })

  test('a stage change writes one stage-change line, and a repeat of the same stage and round writes none', () => {
    const written: string[] = []
    const narrate = createStageNarrator(
      (line) => written.push(line),
      () => new Date('2026-10-29T07:00:00Z')
    )
    narrate({ round: 1, stage: 'develop' })
    narrate({ round: 1, stage: 'develop' })
    narrate({ round: 1, stage: 'local_checks' })
    narrate({ round: 2, stage: 'develop' })
    narrate({ round: 2, stage: 'paused_operator', reason: 'no_push' })
    expect(written).toEqual([
      '2026-10-29T07:00:00.000Z [stage=develop round=1]  # Loop   Round 1: develop.',
      '2026-10-29T07:00:00.000Z [stage=local_checks round=1]  # Loop   Round 1: local checks.',
      '2026-10-29T07:00:00.000Z [stage=develop round=2]  # Loop   Round 2: develop.',
      '2026-10-29T07:00:00.000Z [stage=paused_operator round=2 reason=no_push]  # Loop   Round 2: paused for the Operator (no_push).'
    ])
  })

  describe('a version-2 run writes them into its driver log', () => {
    beforeAll(setUpWorld)
    afterAll(tearDownWorld)

    const stagesIn = (runtimeDir: string): string[] =>
      readFileSync(loopLogPathFor(null, V2_TASK, runtimeDir), 'utf8')
        .split('\n')
        .map(parseDriverLogLine)
        .flatMap((line) =>
          line.kind === 'primary' && typeof line.meta.stage === 'string'
            ? [`${line.meta.round} ${line.meta.stage}${line.meta.reason ? ` ${line.meta.reason}` : ''}`]
            : []
        )

    test('approved in round 1: one line per stage it moved through, in order', async () => {
      const observed = await runV2('claude')
      expect(observed.outcome).toBe('completed')
      expect(stagesIn(observed.world.runtimeDir)).toEqual([
        '1 develop',
        '1 local_checks',
        '1 review',
        '1 ready_push',
        '1 pr_opened',
        '1 required_ci',
        '1 waiting_merge'
      ])
    })

    test('a pause writes its paused stage, with the reason it recorded; the status readers read it back', async () => {
      const observed = await runV2('codex', {
        policy: { maxRounds: 1 },
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('pause:max_rounds')
      const stages = stagesIn(observed.world.runtimeDir)
      expect(stages.at(-1)).toBe('1 paused_principal max_rounds')
      const log = readFileSync(loopLogPathFor(null, V2_TASK, observed.world.runtimeDir), 'utf8').split('\n')
      expect(newestStage(log)).toMatchObject({ round: 1, stage: 'paused_principal', reason: 'max_rounds' })
    })
  })
})

describe('the Engine runner waits out a rate-limited forge read', () => {
  test.each([
    { refusal: 'GraphQL: API rate limit already exceeded', budget: 'GraphQL', reset: 60, pauses: 3 },
    { refusal: 'API rate limit exceeded', budget: 'REST', reset: 120, pauses: 1 },
    { refusal: 'You have exceeded a secondary rate limit', budget: 'REST', reset: null, pauses: 1 }
  ])('$budget refusal "$refusal" pauses and resumes without a ruling', async ({ refusal, budget, reset, pauses }) => {
    const run = stubRun()
    const store = defaultControlStoreDeps(() => run.runtimeDir)
    run.options.taskInput = {
      ...run.options.taskInput,
      branch: 'task/issue-7',
      inputVersions: () => {
        throw new Error(refusal)
      }
    }
    run.handoff.deps.writeEscalationRecord = (facts) => writeEscalationRecord(facts, store)
    let reads = 0
    let clock = 0
    let resetReads = 0
    const claims: string[] = []
    const pauseIds: string[] = []
    const waits: number[] = []
    const forge = retryingForge(
      testForge({
        fetchNewestRulingOrdinal: () => {
          if (++reads <= pauses) throw new Error(refusal)
          return 0
        }
      }),
      (ms) => waits.push(ms)
    )
    run.options.actions = {
      ...run.options.actions,
      'harness.run-gates': () => {
        forge.fetchNewestRulingOrdinal(70)
        return { exitCode: 0 }
      }
    }
    run.options.rateLimitReader = () => {
      resetReads += 1
      return JSON.stringify({
        resources: {
          graphql: { remaining: 0, reset: clock / 1000 + 60 },
          core: { remaining: 0, reset: clock / 1000 + 120 }
        }
      })
    }
    run.options.onRunHalted = () => {
      if (reads > pauses) return
      const held = readPauseState(run.runtimeDir, 7)
      expect(held?.reason).toBe('infrastructure')
      expect(held?.infrastructureRetries).toBe(0)
      expect(held?.detail).toContain(`GitHub refused a ${budget} request`)
      expect(held?.escalationId).toBeDefined()
      const id = held!.escalationId!
      expect(readEscalationRecord(7, id, store)?.requestedDecision).toBe('wait for the forge rate limit to reset')
      pauseIds.push(id)
      expect(rateLimitResetFromDetail(held?.detail)).toBe(reset === null ? null : clock / 1000 + reset)
      expect(renderPauseComment(70, 'infrastructure', held?.detail)).toContain('No Principal ruling is needed')
    }
    run.options.lifecycle = {
      watch: {
        fetchPrForBranch: () => null,
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          readResolution: (task, id) => readResolutionRecord(task, id, store),
          resolveEscalation: async (task, id, pr, decision, by, from) => {
            const result = await resolveEscalation(task, id, pr, decision, by, from, store)
            claims.push(`${decision}:${by}:${from}`)
            return result
          },
          fetchNewestIssueRulingOrdinal: () => {
            throw new Error('unexpected ruling read')
          }
        },
        pollMs: 1,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms
        }
      }
    }
    expect((await runEngine(run.options)).exitCode).toBe(0)
    expect(reads).toBe(pauses + 1)
    expect(waits).toEqual([])
    expect(resetReads).toBe(reset === null ? 0 : pauses)
    expect(claims).toEqual(Array(pauses).fill('resume:driver-self:issue-7-rate-limit-reset'))
    expect(new Set(pauseIds).size).toBe(pauses)
    for (const id of pauseIds) expect(readResolutionRecord(7, id, store)?.authenticatedBy).toBe('driver-self')
  })

  test.each([false, true])('binds rate-limit cancellation to the Issue with cached PR = %p', async (cached) => {
    const run = stubRun()
    const store = defaultControlStoreDeps(() => run.runtimeDir)
    run.handoff.deps.writeEscalationRecord = (facts) => writeEscalationRecord(facts, store)
    const headOnlyLookups: string[] = []
    const branch = 'task/issue-7'
    run.options.taskInput = {
      ...run.options.taskInput,
      branch,
      bound: {
        ...run.options.taskInput.bound,
        findOpenPrForBranch: (head) => {
          headOnlyLookups.push(head)
          return { number: 81 } as never
        }
      } as typeof run.options.taskInput.bound
    }
    run.options.actions = {
      ...run.options.actions,
      'harness.run-gates': () => {
        if (cached) expect(run.options.taskInput.bound?.findOpenPrForBranch?.(branch)?.number).toBe(81)
        throw new Error('You have exceeded a secondary rate limit')
      }
    }
    const discovered: string[] = []
    run.options.lifecycle = {
      watch: {
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          readResolution: () => null,
          resolveEscalation: () => {
            throw new Error('a closed task PR must not be resumed')
          }
        },
        fetchPrForBranch: (head) => {
          discovered.push(head)
          return { number: 82, state: 'CLOSED' }
        },
        pollMs: 1,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms
        }
      }
    }
    let clock = 0
    await runEngine(run.options)
    expect(headOnlyLookups).toEqual(cached ? [branch] : [])
    expect(discovered).toEqual([branch])
    const held = readPauseState(run.runtimeDir, 7)
    expect(held?.prNumber).toBeNull()
    expect(run.handoff.calls).toContain('comment:issue:infrastructure')
    const id = held?.escalationId
    if (!id) throw new Error('the pause has no escalation')
    expect(readEscalationRecord(7, id, store)?.pr).toBeNull()
    await expect(resolveEscalation(7, id, 81, 'cancel', 'principal', '81-1', store)).rejects.toThrow('not PR 81')
    const cancelled = await resolveEscalation(
      7,
      id,
      null,
      'cancel',
      'principal',
      'issue-7-1',
      store,
      (ruling, author, task, pr, escalationId) =>
        rulingNamesEscalation(
          ruling,
          author,
          task,
          pr,
          escalationId,
          () => [
            {
              body: `<!-- vinaya:principal:ruling:7-1 -->\nEscalation: ${id}`,
              user: { login: 'principal' }
            }
          ],
          () => ['principal']
        )
    )
    expect(cancelled.resolution.authenticatedFrom).toBe('issue-7-1')
    expect(cancelled.resolution.decision).toBe('cancel')
    expect(readFileSync(loopLogPathFor(null, 7, run.runtimeDir), 'utf8')).toContain(
      'the pull request was closed while the run was halted; ending'
    )
  })

  test('same-round rate-limit pauses retain fresh resolution targets past the ordinary collision bound', async () => {
    const fixture = fixtureDir('rate-limit-escalations-')
    const store = defaultControlStoreDeps(() => fixture)
    const facts = {
      task: 7,
      round: 1,
      head: 'abc',
      branch: 'task/issue-7',
      pr: null,
      runId: 'rate-limit-run',
      agent: 'claude',
      reason: 'infrastructure',
      automaticRateLimit: true,
      briefHash: null,
      objectivesVersion: null,
      rulingOrdinal: 0,
      policyDigest: 'unknown'
    } as const
    const ids = new Set<string>()
    for (let occurrence = 0; occurrence < 40; occurrence++) {
      const { escalationId: id } = writeEscalationRecord(facts, store)
      ids.add(id)
      await resolveEscalation(7, id, null, 'resume', 'driver-self', 'issue-7-rate-limit-reset', store)
    }
    expect(ids.size).toBe(40)
    const { escalationId: id } = writeEscalationRecord(facts, store)
    const readRuling =
      (namedId: string): typeof rulingNamesEscalation =>
      (ruling, author, task, pr, escalationId) =>
        rulingNamesEscalation(
          ruling,
          author,
          task,
          pr,
          escalationId,
          (number) => {
            expect(number).toBe(7)
            return [
              {
                body: `<!-- vinaya:principal:ruling:7-1 -->\nCancel it.\nEscalation: ${namedId}`,
                user: { login: 'principal' }
              }
            ]
          },
          () => ['principal']
        )
    await expect(
      resolveEscalation(7, id, null, 'cancel', 'principal', 'issue-7-1', store, readRuling([...ids][0]!))
    ).rejects.toThrow('the ruling does not name this rate-limit escalation')
    expect(readResolutionRecord(7, id, store)).toBeNull()
    const pending = Promise.withResolvers<void>()
    let reads = 0
    const readBoundRuling: typeof rulingNamesEscalation = async (...args) => {
      reads += 1
      await pending.promise
      return readRuling(id)(...args)
    }
    const resume = resolveEscalation(7, id, null, 'resume', 'principal', 'issue-7-1', store, readBoundRuling)
    const cancel = resolveEscalation(7, id, null, 'cancel', 'principal', 'issue-7-1', store, readBoundRuling)
    const outcomes = Promise.allSettled([resume, cancel])
    expect(reads).toBe(2)
    expect(readResolutionRecord(7, id, store)).toBeNull()
    pending.resolve()
    const [winner, loser] = await outcomes
    expect(winner).toMatchObject({ status: 'fulfilled', value: { resolution: { decision: 'resume' } } })
    expect(loser).toMatchObject({ status: 'rejected', reason: { name: 'ReplayedResolutionError' } })
    expect(readResolutionRecord(7, id, store)?.decision).toBe('resume')
  })
})

describe('the Engine runner retries a forge connection failure on the newest-ruling read', () => {
  const connectionFailure = (): Error =>
    Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT', hostname: 'api.github.com' })

  test("the real reader's rewrapped plain Error (message only) is still retried", () => {
    const waits: number[] = []
    let calls = 0
    const forge = retryingForge(
      testForge({
        fetchNewestRulingOrdinal: () => {
          calls += 1
          if (calls === 1) {
            // The shape the real reader throws: its own message wrapping the `gh` failure, which rides as the cause.
            throw new Error("fetchNewestRulingOrdinal: could not fetch PR #1's comments: gh failed", {
              cause: new Error('error connecting to api.github.com\ncheck your internet connection')
            })
          }
          return 5
        }
      }),
      (ms) => waits.push(ms)
    )
    expect(forge.fetchNewestRulingOrdinal(1)).toBe(5)
    expect(waits).toEqual([15_000])
  })

  test('a read that recovers is retried after the fixed wait and returns', () => {
    const waits: number[] = []
    let calls = 0
    const read = () => {
      calls += 1
      if (calls <= 2) throw connectionFailure()
      return 7
    }
    expect(retryForgeRead(read, (ms) => waits.push(ms))).toBe(7)
    expect(waits).toEqual([15_000, 30_000])
  })

  test('a read that never recovers throws its error once the bound is spent, as before', () => {
    const waits: number[] = []
    const failure = connectionFailure()
    expect(() =>
      retryForgeRead(
        () => {
          throw failure
        },
        (ms) => waits.push(ms)
      )
    ).toThrow(failure)
    expect(waits).toEqual([15_000, 30_000, 60_000, 60_000, 60_000, 60_000])
    expect(waits).toHaveLength(ENGINE_FORGE_RETRY_MAX_ATTEMPTS)
  })

  test('any other error is thrown at once, with no wait', () => {
    const waits: number[] = []
    expect(() =>
      retryForgeRead(
        () => {
          throw new Error('HTTP 500')
        },
        (ms) => waits.push(ms)
      )
    ).toThrow('HTTP 500')
    expect(waits).toEqual([])
  })

  const RETRIED_READS = [
    'fetchNewestRulingOrdinal',
    'fetchRulings',
    'prBody',
    'fetchLoopHistory',
    'findOpenPrForBranch',
    'fetchCiConclusion',
    'fetchSettledCiConclusion',
    'resolveHead',
    'resolveParentBranch',
    'pullRequestView',
    'fetchFailingCheckRuns',
    'fetchFailedCheckWorkflowRunIds',
    'fetchMergeableState'
  ] as const
  // Every write, and the reads no round fact rests on, stay outside the retry budget: a write needs effect
  // reconciliation, never a blind second call.
  const NOT_RETRIED = [
    'publishRound',
    'postMarkedComment',
    'createTaskWorktree',
    'rerunFailedWorkflowJobs',
    'refreshPrEvidence',
    'fetchConflictingFiles'
  ] as const

  test.each(RETRIED_READS)('the wrapped forge retries %s once after a connection failure', async (name) => {
    const waits: number[] = []
    let calls = 0
    const forge = retryingForge(
      testForge({
        [name]: () => {
          calls += 1
          if (calls === 1) throw connectionFailure()
          return 'value'
        }
      } as Partial<EngineForge>),
      (ms) => waits.push(ms)
    )
    expect(await (forge[name] as (...args: unknown[]) => unknown)(1)).toBe('value')
    expect(calls).toBe(2)
    expect(waits).toEqual([15_000])
  })

  test.each(RETRIED_READS)('the wrapped forge throws %s at once on a non-connection failure', async (name) => {
    const waits: number[] = []
    const forge = retryingForge(
      testForge({
        [name]: () => {
          throw new Error('HTTP 500')
        }
      } as Partial<EngineForge>),
      (ms) => waits.push(ms)
    )
    await expect((async () => (forge[name] as (...args: unknown[]) => unknown)(1))()).rejects.toThrow('HTTP 500')
    expect(waits).toEqual([])
  })

  test.each(RETRIED_READS)('the wrapped forge stops %s naming the read and the spent bound', async (name) => {
    const waits: number[] = []
    let calls = 0
    const forge = retryingForge(
      testForge({
        [name]: () => {
          calls += 1
          throw connectionFailure()
        }
      } as Partial<EngineForge>),
      (ms) => waits.push(ms)
    )
    let thrown: unknown
    try {
      await (forge[name] as (...args: unknown[]) => unknown)(1)
    } catch (err) {
      thrown = err
    }
    const message = (thrown as Error).message
    expect(message).toContain(`forge read ${name} failed after ${ENGINE_FORGE_RETRY_MAX_ATTEMPTS} retries`)
    expect(message).toContain(`bound of ${ENGINE_FORGE_RETRY_MAX_ATTEMPTS} attempts is spent`)
    expect(message).toContain('connect ETIMEDOUT')
    expect(calls).toBe(ENGINE_FORGE_RETRY_MAX_ATTEMPTS + 1)
    expect(waits).toHaveLength(ENGINE_FORGE_RETRY_MAX_ATTEMPTS)
  })

  test.each(RETRIED_READS)('the wrapped forge stops an unauthorized %s at once, naming the read', async (name) => {
    const waits: number[] = []
    const forge = retryingForge(
      testForge({
        [name]: () => {
          throw new Error('HTTP 401: Bad credentials')
        }
      } as Partial<EngineForge>),
      (ms) => waits.push(ms)
    )
    await expect((async () => (forge[name] as (...args: unknown[]) => unknown)(1))()).rejects.toThrow(
      `forge read ${name} failed at once, with no retry`
    )
    await expect((async () => (forge[name] as (...args: unknown[]) => unknown)(1))()).rejects.toThrow(
      'HTTP 401: Bad credentials'
    )
    expect(waits).toEqual([])
  })

  test('a branch the forge confirms absent reaches the caller as null, a failed read throws', () => {
    const waits: number[] = []
    const absent = retryingForge(
      testForge({
        resolveHead: () => {
          throw new RemoteBranchAbsentError('resolveHead: branch `b` has no head on `origin`')
        }
      }),
      (ms) => waits.push(ms)
    )
    expect(remoteHeadOf(absent, 'b')).toBeNull()
    const unreadable = retryingForge(
      testForge({
        resolveHead: () => {
          throw connectionFailure()
        }
      }),
      (ms) => waits.push(ms)
    )
    expect(() => remoteHeadOf(unreadable, 'b')).toThrow('forge read resolveHead failed after')
    const refused = retryingForge(
      testForge({
        resolveHead: () => {
          throw new Error('HTTP 403')
        }
      }),
      () => {}
    )
    expect(() => remoteHeadOf(refused, 'b')).toThrow('HTTP 403')
  })

  test('the live forge reads strictly: a failed gh call throws and never reads as pending, empty or none open', () => {
    const bin = mkdtempSync(join(tmpdir(), 'fake-gh-'))
    const gh = join(bin, 'gh')
    writeFileSync(gh, '#!/bin/sh\necho "HTTP 401: Bad credentials" >&2\nexit 1\n')
    chmodSync(gh, 0o755)
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path ?? ''}`
    try {
      expect(() => liveForge.fetchCiConclusion('a'.repeat(40))).toThrow()
      expect(() => liveForge.fetchSettledCiConclusion('a'.repeat(40))).toThrow()
      expect(() => liveForge.fetchFailingCheckRuns('a'.repeat(40))).toThrow()
      expect(() => liveForge.fetchFailedCheckWorkflowRunIds('a'.repeat(40))).toThrow()
      expect(() => liveForge.findOpenPrForBranch('task/x')).toThrow()
      // The standalone loop's own readers still answer as they always did on the same failure.
      expect(fetchCiConclusion('a'.repeat(40))).toBe('pending')
      expect(fetchFailingCheckRuns('a'.repeat(40))).toEqual([])
      expect(fetchFailedCheckWorkflowRunIds('a'.repeat(40))).toEqual([])
      expect(findOpenPrForBranch('task/x')).toBeNull()
    } finally {
      if (path === undefined) delete process.env.PATH
      else process.env.PATH = path
      rmSync(bin, { recursive: true, force: true })
    }
  })

  test('the wrapped forge calls each excluded read exactly once on a connection failure, with no wait', () => {
    for (const name of NOT_RETRIED) {
      const waits: number[] = []
      let calls = 0
      const forge = retryingForge(
        testForge({
          [name]: () => {
            calls += 1
            throw connectionFailure()
          }
        } as Partial<EngineForge>),
        (ms) => waits.push(ms)
      )
      expect(() => (forge[name] as (...args: unknown[]) => unknown)(1)).toThrow()
      expect(calls).toBe(1)
      expect(waits).toEqual([])
    }
  })

  test('the Developer facts step retries its forge read and takes the injected wait', async () => {
    const waits: number[] = []
    let calls = 0
    const facts = liveDeveloperFacts({
      ...testSides({
        fetchFrozenBrief: () => {
          calls += 1
          if (calls === 1) throw connectionFailure()
          throw new Error('stop after the retried read')
        }
      }),
      forgeRetrySleep: (ms) => waits.push(ms),
      policy: (() => DEFAULT_REVIEW_POLICY) as never,
      task: 1,
      repoRoot: '/nonexistent',
      runtimeDir: '/nonexistent',
      branch: 'task/x/1',
      worktreePath: '/nonexistent',
      round: () => 1
    })
    await expect(facts()).rejects.toThrow('stop after the retried read')
    expect(waits).toEqual([15_000])
  })

  test('the recovery reads retry the loop history and take the injected wait', async () => {
    const waits: number[] = []
    let calls = 0
    const recovery = liveRecovery({
      args: {} as never,
      runtimeDir: '/nonexistent',
      taskInput: {} as never,
      forge: testForge({
        fetchLoopHistory: () => {
          calls += 1
          if (calls === 1) throw connectionFailure()
          return [] as never
        }
      }),
      forgeRetrySleep: (ms) => waits.push(ms),
      repo: null
    })
    await recovery.fetchLoopHistory(1)
    expect(calls).toBe(2)
    expect(waits).toEqual([15_000])
  })
})

describe('the Developer turn schema after an Engine restart', () => {
  const sources = ['`docs/first.md`', '`docs/second.md`']
  const cases = [
    { scenario: 'a prepared manifest', initial: sources },
    { scenario: 'a brief changed during the pause', initial: sources, amended: ['`docs/replacement.md`'] },
    { scenario: 'no prepared manifest', initial: [] }
  ]

  const writeManifest = (storeDir: string, requirements: string[], round: number) => {
    const body: Omit<RequiredSourceManifest, 'digest'> = {
      schemaVersion: 1,
      round,
      base: FACTS.baseSha,
      briefDigest: sha256Digest(requirements.join('\n')),
      preparedAt: '2026-01-01T00:00:00.000Z',
      sources: requirements.map((requirementText) => {
        const path = requirementText.slice(1, -1)
        return {
          sourceId: path,
          canonicalUri: `repository:${path}`,
          requirementText,
          governs: 'the test mechanism',
          objectiveIds: [1],
          retrievedAt: '2026-01-01T00:00:00.000Z',
          versionOrRevision: FACTS.baseSha,
          contentDigest: sha256Digest(path),
          mediaType: 'text/plain',
          deliveryMode: 'injected',
          snapshotRef: `git:blob:${'c'.repeat(40)}`,
          freshnessPolicy: 'pinned',
          trustClassification: 'repository'
        }
      })
    }
    const manifest = { ...body, digest: manifestDigest(body) }
    writeRequiredSourceManifest(storeDir, manifest)
    return manifest
  }

  test.each(cases)('restores the turn schema with $scenario', async ({ initial, amended }) => {
    const run = stubRun()
    const storeDir = developerSourceStoreDir(run.runtimeDir, run.options.args.task)
    let preparePromptManifest = () => {}
    run.options.developerFacts = async () => {
      preparePromptManifest()
      const manifest = readRequiredSourceManifest(storeDir)
      return { ...FACTS, sources: { block: manifest && requiredSourcesPromptBlock(manifest), evidence: [] } }
    }
    const freshTaskInput = (): TaskInput =>
      ({
        ...run.options.taskInput,
        developerContext: { knownFindingIds: [], requiredSources: [] }
      }) as unknown as TaskInput
    const record = (seq: number) =>
      JSON.stringify({ seq, state: { rounds: [] }, sendBack: { kind: 'review' }, decision: { type: 'revise' } })
    const stubbed = run.options.actions!
    // The production registry wraps every action in the shared Developer-context step; this one does too.
    const wrapped = (task: TaskInput, actions: ActionRegistry): ActionRegistry =>
      Object.fromEntries(Object.entries(actions).map(([name, action]) => [name, withDeveloperContext(task, action)]))
    const schemas: string[] = []
    const expectSources = (schema: string, requirements: string[]) => {
      const completed = JSON.parse(schema).properties.turnResult.anyOf[0].properties
      expect(completed.status.const).toBe('completed')
      expect(completed.sourceUses.minItems).toBe(requirements.length)
      expect(completed.sourceUses.maxItems).toBe(requirements.length)
      expect(completed.sourceUses.items.properties.source.enum).toEqual(requirements.length ? requirements : undefined)
    }
    run.options.spawnFn = (_command, args) => {
      const role = (args[args.indexOf('--settings') + 1] ?? '').split('/').at(-2) ?? ''
      if (role === 'developer') schemas.push(args[args.indexOf('--json-schema') + 1] ?? '')
      return stubAgent(role, AGENT_LINES[role] ?? [])
    }

    const firstTask = freshTaskInput()
    run.options.taskInput = firstTask
    run.options.actions = wrapped(firstTask, {
      ...stubbed,
      'vinaya.prepare-sources': async () => {
        if (initial.length > 0) writeManifest(storeDir, initial, 1)
        firstTask.developerContext = { ...firstTask.developerContext, requiredSources: initial }
        return { exitCode: 0 }
      },
      'vinaya.assess-round': async () => ({ exitCode: 1, stdout: record(1) }),
      'vinaya.build-revision-handoff': async () => {
        // The driver dies once the handoff is checkpointed, before the Developer answers it.
        run.options.control!.halt('driver killed in round 2')
        return { exitCode: 0, stdout: JSON.stringify([{ id: 'R1-CR-1', line: '[MAJOR] src/a.ts:1' }]) }
      }
    })
    const first = await runEngine(run.options)
    expect(first.exitCode).toBe(2)
    expect(schemas).toHaveLength(1)
    expect(schemas[0]).not.toContain('R1-CR-1')
    expectSources(schemas[0]!, initial)

    // A fresh process: the task input is built again from nothing, as a restarted driver's is.
    const restartedTask = freshTaskInput()
    const control = createRunControl()
    if (amended) {
      // The resumed prompt prepares the amended brief's manifest over the old one.
      preparePromptManifest = () => writeManifest(storeDir, amended, 2)
    }
    run.options.taskInput = restartedTask
    run.options.actions = wrapped(restartedTask, {
      ...stubbed,
      'vinaya.validate-developer-output': async () => {
        control.halt('stop after the Developer turn')
        return { exitCode: 0, stdout: record(2) }
      }
    })
    const resumed = await runEngine({ ...run.options, control, heldPullRequestConflicts: async () => false })
    expect(resumed.exitCode).toBe(2)
    expect(schemas).toHaveLength(2)
    expect(schemas[1]).toContain('R1-CR-1')
    const resumedSources = amended ?? initial
    expectSources(schemas[1]!, resumedSources)
    expect(restartedTask.developerContext.requiredSources).toEqual(resumedSources)
  })

  test('validates the saved result against its manifest when resuming after develop', async () => {
    const run = stubRun()
    const storeDir = developerSourceStoreDir(run.runtimeDir, run.options.args.task)
    const freshTaskInput = (): TaskInput => ({
      ...run.options.taskInput,
      developerContext: { knownFindingIds: [], requiredSources: [] }
    })
    const turnResult: DeveloperTurnResult = {
      schemaVersion: 1,
      status: 'completed',
      summary: 'Completed the task.',
      confidence: 100,
      confidenceExplanation: 'Verified the change.',
      addressedFindingIds: [],
      sourceUses: sources.map((source) => ({ source, use: 'Confirmed the required behavior.' })),
      reportedChecks: null
    }
    run.options.taskInput = freshTaskInput()
    run.options.developerFacts = async () => {
      const manifest = writeManifest(storeDir, sources, 1)
      return { ...FACTS, sources: { block: requiredSourcesPromptBlock(manifest), evidence: [] } }
    }
    run.options.spawnFn = () =>
      stubAgent('developer', [JSON.stringify({ type: 'result', structured_output: { turnResult } })])
    const first = await runEngine({
      ...run.options,
      observe: (event) => {
        if (event.type === 'node:complete' && event.nodeId === 'develop')
          run.options.control!.halt('driver stopped before validation')
      }
    })
    expect(first.exitCode).toBe(2)

    const restartedTask = freshTaskInput()
    const control = createRunControl()
    let validation: ReturnType<typeof validateDeveloperTurnResult> | undefined
    const resumed = await runEngine({
      ...run.options,
      taskInput: restartedTask,
      control,
      heldPullRequestConflicts: async () => false,
      developerFacts: async () => {
        throw new Error('The checkpoint already holds the Developer output')
      },
      actions: {
        ...run.options.actions,
        'vinaya.validate-developer-output': ({ results }) => {
          validation = validateDeveloperTurnResult(agentOutput(results, 'develop'), {
            ...restartedTask.developerContext,
            permissibleDecisions: []
          })
          control.halt('stop after validation')
          return { exitCode: 0 }
        }
      }
    })
    expect(resumed.exitCode).toBe(2)
    expect(validation).toEqual({ ok: true, result: turnResult })
  })
})

describe('the run effort on the Engine runner', () => {
  const recordRow = (runtimeDir: string, task: number, effort: string | null, withColumn = true): void => {
    const file = checkpointPath(runDirectory(runtimeDir, task))
    const saver = new SqliteCheckpointer({ path: file, revision: 'r' })
    saver.close()
    const db = new Database(file)
    if (!withColumn) db.exec('ALTER TABLE checkpoints DROP COLUMN effort')
    const columns = withColumn
      ? 'thread_id, checkpoint_ns, checkpoint_id, type, checkpoint, metadata, revision, model, effort'
      : 'thread_id, checkpoint_ns, checkpoint_id, type, checkpoint, metadata, revision, model'
    const marks = withColumn ? '?, ?, ?, ?, ?, ?, ?, ?, ?' : '?, ?, ?, ?, ?, ?, ?, ?'
    const values: Array<string | Uint8Array | null> = [
      runIdentityOfTask(task, 1).threadId,
      '',
      'c1',
      'json',
      new Uint8Array(),
      new Uint8Array(),
      'r',
      ''
    ]
    if (withColumn) values.push(effort)
    db.query(`INSERT INTO checkpoints (${columns}) VALUES (${marks})`).run(...values)
    db.close()
  }

  test('--effort takes the four levels on a start and a resume, and refuses any other value', () => {
    expect(parseArgs(['--task', '7', '--agent', 'claude', '--effort', 'xhigh']).effort).toBe('xhigh')
    expect(parseArgs(['--task', '7', '--agent', 'claude']).effort).toBeUndefined()
    expect(parseResumeArgs(['--resume', '70', '--effort', 'low'])).toEqual({ resume: 70, effort: 'low' })
    for (const bad of ['max', 'minimal', ''])
      expect(() => parseArgs(['--task', '7', '--agent', 'claude', '--effort', bad])).toThrow(
        '--effort takes one of low, medium, high, xhigh.'
      )
    expect(() => parseResumeArgs(['--resume', '70', '--effort'])).toThrow('--effort takes one of')
  })

  test('a resume runs at --effort, else the checkpoint’s recorded effort, else medium', () => {
    const runtimeDir = fixtureDir('effort-resume-')
    recordRow(runtimeDir, 7, 'high')
    expect(recordedCheckpointEffort(runtimeDir, 7)).toBe('high')
    expect(resumeEffort(undefined, recordedCheckpointEffort(runtimeDir, 7))).toBe('high')
    expect(resumeEffort('low', recordedCheckpointEffort(runtimeDir, 7))).toBe('low')
    expect(resumeEffort(undefined, undefined)).toBe('medium')
  })

  test('a checkpoint file with no effort column opens, gains it, and resumes at medium', () => {
    const runtimeDir = fixtureDir('effort-older-')
    recordRow(runtimeDir, 7, null, false)
    const file = checkpointPath(runDirectory(runtimeDir, 7))
    expect(recordedCheckpointEffort(runtimeDir, 7)).toBeUndefined()
    const db = new Database(file, { readonly: true })
    const names = db
      .query<{ name: string }, []>('PRAGMA table_info(checkpoints)')
      .all()
      .map((column) => column.name)
    db.close()
    expect(names).toContain('effort')
    expect(resumeEffort(undefined, recordedCheckpointEffort(runtimeDir, 7))).toBe('medium')
  })

  test('the pause record and the printed resume command carry the run’s effort', async () => {
    const runtimeDir = fixtureDir('effort-pause-')
    const recorded = recordedHandoff()
    const commands: string[] = []
    const deps = {
      ...recorded.deps,
      postIssuePauseComment: (...args: Parameters<typeof recorded.deps.postIssuePauseComment>) => {
        commands.push((args[5] as { resumeCommand: string }).resumeCommand)
        return recorded.deps.postIssuePauseComment(...args)
      }
    }
    const handoff = createHandoff(
      {
        task: 7,
        branch: 'task/log-sdk-product-v1/18',
        runtimeDir,
        runId: 'run-1',
        agent: 'claude',
        effort: 'high',
        round: () => 1,
        head: () => 'abc123',
        prNumber: () => null,
        versions: () => ({ briefHash: 'b', objectivesVersion: 'o', rulingOrdinal: 0, policyDigest: 'p' }),
        halt: () => {}
      },
      'loop-1',
      deps
    )
    await handoff.pause({ reason: 'escalation', detail: 'needs a call' })
    expect(readPauseState(runtimeDir, 7)?.effort).toBe('high')
    expect(commands).toHaveLength(1)
    expect(commands[0]).toContain('--effort high')
    expect(commands[0]).toContain('--runner vinaya-engine')
  })
})

describe('recordUsage writes input tokens as OpenTelemetry defines them', () => {
  type Written = Record<string, unknown>
  const record = (agent: 'claude' | 'codex', tail: string, configDir: string, sessionId: string | null = null) => {
    const reading = readDispatchUsage(agent, { tail, head: tail, sessionId }, configDir)
    let written: Written | undefined
    recordUsage(
      {
        usage: (usage: Written) => {
          written = usage
        }
      } as never,
      reading.cacheUsage,
      reading.units,
      { agent, resumed: false }
    )
    return { written, source: reading.source }
  }

  test('a Claude stream turn writes input with both cache counts and the cache read alone', () => {
    const configDir = fixtureDir('record-usage-stream-')
    const line = JSON.stringify({
      type: 'result',
      usage: { input_tokens: 10, output_tokens: 4, cache_creation_input_tokens: 30, cache_read_input_tokens: 200 }
    })
    const { written, source } = record('claude', line, configDir)
    expect(source).toBe('claude')
    expect(written).toMatchObject({ inputTokens: 240, outputTokens: 4, cacheReadInputTokens: 200 })
  })

  test('a Claude transcript-fallback turn writes input with both cache counts and the cache read alone', () => {
    const configDir = fixtureDir('record-usage-transcript-')
    plantTranscript(configDir, SESSION_ID, [transcriptLine('m1', 10, 5, 7, 100), transcriptLine('m2', 1, 2, 3, 40)])
    const { written, source } = record('claude', JSON.stringify({ type: 'system' }), configDir, SESSION_ID)
    expect(source).toBe('claude-transcript')
    // 11 uncached, 10 cache creation and 140 cache read.
    expect(written).toMatchObject({ inputTokens: 161, outputTokens: 7, cacheReadInputTokens: 140 })
  })

  test('a Codex turn is written as Codex reports it: its input already counts its cached input', () => {
    const configDir = fixtureDir('record-usage-codex-')
    const line = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 500, cached_input_tokens: 300, output_tokens: 20 }
    })
    const { written } = record('codex', line, configDir)
    expect(written).toMatchObject({ inputTokens: 500, outputTokens: 20, cacheReadInputTokens: 300 })
  })
})

describe('a lost Engine child is replaced by one fresh execution of the same task', () => {
  const original: EngineArgs = {
    task: 2741,
    agent: 'codex',
    dryRun: false,
    model: 'gpt-test',
    effort: 'high',
    flow: 'v2'
  }

  test('the replacement child takes the original task, flow, agent, model and effort', async () => {
    const launched: string[][] = []
    const exits = [
      { code: null, signal: 'SIGKILL' },
      { code: 0, signal: null }
    ]
    let budget = 0
    const result = await superviseEngine({
      spawnChild: () => {
        launched.push(childArgv(original))
        return { pid: 500 + launched.length, exited: Promise.resolve(exits.shift()!) }
      },
      readBudget: () => budget,
      recordRestart: () => ++budget,
      liveDriver: () => null,
      fenceChild: () => {},
      cancelled: () => false,
      narrate: () => {},
      reportStop: () => {},
      recordRecovery: () => {}
    })
    expect(result).toEqual({ outcome: 'finished', exitCode: 0, restarts: 1 })
    expect(launched).toHaveLength(2)
    expect(launched[1]).toEqual(launched[0]!)
    expect(launched[1]).toEqual([
      '--task',
      '2741',
      '--agent',
      'codex',
      '--model',
      'gpt-test',
      '--effort',
      'high',
      '--flow',
      'v2'
    ])
    // The child's own arguments parse back to the same run.
    expect(parseArgs(launched[1]!)).toEqual(original)
  })

  test('superviseLive starts a real detached child, replaces it once after it is killed, and passes the arguments on', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'supervise-live-')))
    const script = join(dir, 'child.ts')
    const marker = join(dir, 'ran-once')
    const argsFile = join(dir, 'args.json')
    writeFileSync(
      script,
      [
        "import { appendFileSync, existsSync, writeFileSync } from 'node:fs'",
        `appendFileSync(${JSON.stringify(argsFile)}, JSON.stringify({ argv: process.argv.slice(2), child: process.env.VINAYA_ENGINE_SUPERVISED_CHILD }) + '\\n')`,
        `if (!existsSync(${JSON.stringify(marker)})) {`,
        `  writeFileSync(${JSON.stringify(marker)}, '1')`,
        "  process.kill(process.pid, 'SIGKILL')",
        '}',
        'process.exit(0)'
      ].join('\n')
    )
    const code = await superviseLive({ ...original, task: 98_741 }, dir, { scriptPath: script })
    expect(code).toBe(0)
    const runs = readFileSync(argsFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(runs).toHaveLength(2)
    expect(runs[1]).toEqual(runs[0])
    expect(runs[1].child).toBe('1')
    expect(runs[1].argv).toEqual(childArgv({ ...original, task: 98_741 }))
    // The restart was spent durably, in the task's own record.
    expect(readEngineRestarts(dir, 98_741)).toBe(1)
    rmSync(dir, { recursive: true, force: true })
  })

  for (const agent of ['claude', 'codex'] as const) {
    test(`superviseLive replaces the source child and carries its task and checkpoint on ${agent}`, async () => {
      const remote = fixtureDir('replacement-remote-')
      const checkout = fixtureDir('replacement-checkout-')
      const dir = fixtureDir('replacement-runtime-')
      const observations = join(dir, 'observations')
      const checkpoint = join(dir, 'checkpoint')
      const args = { ...original, agent, task: 98_742 }
      const file = 'harness/processes/vinaya-strict/bin/run-engine.ts'
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
      const commit = () => {
        git(remote, 'add', '.')
        git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'fixture')
      }
      const observe = [
        "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'",
        "import { execFileSync } from 'node:child_process'",
        "import { resolve } from 'node:path'",
        `import { currentEngineSource, takeDriverLock } from ${JSON.stringify(resolve(import.meta.dir, '../bin/run-lifecycle.ts'))}`,
        "const root = resolve(import.meta.dir, '../../../..')",
        "const branch = execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()",
        "const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()",
        'if (revision !== process.env.VINAYA_ENGINE_SOURCE_REVISION) process.exit(1)',
        `if (process.env[${JSON.stringify(ENGINE_STARTUP_RATE_LIMIT_ENV)}] !== '${ENGINE_STARTUP_RATE_LIMIT_EXIT}') process.exit(1)`,
        "const token = process.env.VINAYA_ENGINE_SOURCE_LOCK ?? ''",
        'const supervisor = process.ppid',
        'const deps = { pid: process.pid, now: () => new Date(), isPidAlive: (pid: number) => pid === supervisor, narrate: () => {} }',
        `const check = (extra: { token: string; supervisor?: number }) => takeDriverLock(${JSON.stringify(dir)}, ${args.task}, { ...deps, ...extra })`,
        'if (!check({ token, supervisor }).acquired) process.exit(1)',
        'const contender = check({ token: "independent start" })',
        'if (contender.acquired) process.exit(1)',
        `const observe = (round: string) => appendFileSync(${JSON.stringify(observations)}, JSON.stringify({ pid: process.pid, owner: contender.holder.pid, root, branch, revision, argv: process.argv.slice(2), round }) + '\\n')`
      ].join('\n')
      git(remote, 'init', '-b', 'stable')
      mkdirSync(join(remote, 'harness/processes/vinaya-strict/bin'), { recursive: true })
      writeFileSync(
        join(remote, file),
        `${observe}\nif (currentEngineSource(${JSON.stringify(remote)}) !== revision) { observe('4'); writeFileSync(${JSON.stringify(checkpoint)}, '4'); process.exit(${ENGINE_REPLACE_EXIT}); }\nobserve(branch === 'HEAD' ? readFileSync(${JSON.stringify(checkpoint)}, 'utf8') : '4')\n`
      )
      commit()
      git(checkout, 'clone', remote, '.')
      const old = git(checkout, 'rev-parse', 'HEAD')
      const index = readFileSync(join(checkout, '.git', 'index'))
      const head = readFileSync(join(checkout, '.git', 'HEAD'))
      const opts = { scriptPath: join(checkout, file), source: { root: checkout, origin: remote } }
      expect(await superviseLive(args, dir, opts)).toBe(0)
      expect(readFileSync(observations, 'utf8').trim().split('\n')).toHaveLength(1)
      writeFileSync(observations, '')
      writeFileSync(join(remote, 'README.md'), 'unrelated default-branch advance')
      commit()
      const current = git(remote, 'rev-parse', 'HEAD')
      expect(await superviseLive(args, dir, opts)).toBe(0)
      const [first, second] = readFileSync(observations, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      expect(first).toMatchObject({ revision: old, argv: childArgv(args), round: '4' })
      expect(second).toMatchObject({ revision: current, branch: 'HEAD', argv: childArgv(args), round: '4' })
      expect(second.root).not.toBe(first.root)
      expect(existsSync(second.root)).toBe(false)
      expect(readFileSync(join(checkout, '.git', 'index'))).toEqual(index)
      expect(readFileSync(join(checkout, '.git', 'HEAD'))).toEqual(head)
      expect(git(checkout, 'rev-parse', 'refs/heads/stable')).toBe(old)
      expect(second.pid).not.toBe(first.pid)
      expect(first.owner).toBe(process.pid)
      expect(second.owner).toBe(first.owner)
      expect(readDriverLock(dir, args.task)).toBeNull()
      expect(readEngineRestarts(dir, args.task)).toBe(0)
    })
  }

  test('superviseLive refuses a source checkout that is not clean before it takes the driver reservation', async () => {
    const checkout = fixtureDir('dirty-checkout-')
    const dir = fixtureDir('dirty-runtime-')
    const file = 'harness/processes/vinaya-strict/bin/run-engine.ts'
    const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: 'pipe' })
    git('init', '-q', '-b', 'stable')
    mkdirSync(join(checkout, 'harness/processes/vinaya-strict/bin'), { recursive: true })
    writeFileSync(join(checkout, file), 'process.exit(0)\n')
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-q', '-m', 'fixture')
    writeFileSync(join(checkout, file), 'process.exit(1)\n')
    // Another live process holds the task's reservation: a start that took its own reservation first would
    // stop on that holder, and one that reads the checkout first stops on the file and leaves the holder as it is.
    const heldBy = { pid: process.ppid, token: 'held-elsewhere', startedAt: new Date().toISOString() }
    writeDriverLock(dir, 98_743, heldBy)
    const written: string[] = []
    const realWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      written.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    let code: number
    try {
      code = await superviseLive({ ...original, task: 98_743 }, dir, {
        scriptPath: join(checkout, file),
        source: { root: checkout, origin: checkout }
      })
    } finally {
      process.stderr.write = realWrite
    }
    expect(code).toBe(2)
    const stop = written.find((line) => line.startsWith('run-engine: '))
    expect(stop).toContain(file)
    expect(stop).not.toContain('refuses to start')
    expect(readDriverLock(dir, 98_743)).toMatchObject(heldBy)
  })

  test('a lost child of a task that already completed is not restarted', async () => {
    let spawned = 0
    const result = await superviseEngine({
      spawnChild: () => {
        spawned += 1
        return { pid: 900, exited: Promise.resolve({ code: null, signal: 'SIGKILL' }) }
      },
      readBudget: () => 0,
      recordRestart: () => 1,
      liveDriver: () => null,
      fenceChild: () => {},
      cancelled: () => false,
      completed: () => true,
      narrate: () => {},
      reportStop: () => {},
      recordRecovery: () => {}
    })
    expect(result).toMatchObject({ outcome: 'finished', restarts: 0 })
    expect(spawned).toBe(1)
  })
})

describe('a checkpoint recorded on one agent resumes on the other', () => {
  for (const runner of ENGINE_RUNNERS)
    for (const [from, to] of [
      ['claude', 'codex'],
      ['codex', 'claude']
    ] as const)
      for (const interrupt of [
        { round: 1, at: 'after-handoff' },
        { round: 2, at: 'push-before-acknowledgement' }
      ] as const)
        test(`${runner}: a ${from} run stopped ${interrupt.at} in round ${interrupt.round} continues on ${to} in the same round, with no effect issued again`, async () => {
          const world = createWorld({ agent: from })
          const first = await recoveryLeg(runner, world, interrupt)
          expect(first.stopped).toBe(true)
          expect(readAgentProvenance(checkpointFile(world), threadOf())?.agent).toBe(from)
          const roundBefore = readExecutionRound(await readEffectiveResumedState(checkpointFile(world), threadOf()))
          const writesBefore = [...world.remoteWrites]
          expect(roundBefore?.round).toBeGreaterThanOrEqual(interrupt.round)

          // The next leg is the same task on the other agent: the same checkpoint, never set aside.
          world.agent = to
          const second = await recoveryLeg(runner, world)
          expect(second.result.exitCode).toBe(0)
          // The execution round carried over and ended at round 3, each head reached the remote once, each effect
          // acknowledged, the rounds already ended not ended again.
          await expectCleanRun(world)
          expect(world.remoteWrites.slice(0, writesBefore.length)).toEqual(writesBefore)
          // The new rows record the new agent.
          expect(readAgentProvenance(checkpointFile(world), threadOf())?.agent).toBe(to)
        })
})

describe('the shared per-head rerun count survives re-execution', () => {
  const state = initialLoopState({
    loopId: 'rerun',
    task: 9,
    reviewers: ['reviewer'],
    models: {},
    maxRounds: 3,
    maxTaskMinutes: 0
  })
  const intent = (over: Partial<RerunIntent>): RerunIntent => ({
    head: 'h1',
    check: 'Vinaya CI',
    runId: 7,
    attemptBefore: 1,
    source: 'strict',
    evidence: 'the setup step failed',
    ...over
  })
  // A checkpointed result is its stdout text: re-execution reads nothing else back.
  const checkpointed = (stdout: string) => ({ exitCode: 0, stdout }) as unknown as StepNodeResult

  test('the Engine checkpoint preserves the shared per-head rerun count after re-execution', () => {
    const strict = recordOutput({}, state, { rerunLedger: [intent({})] })
    // The next deciding step's record, written by another step that knows nothing of the rerun, keeps the ledger.
    const afterAssess = recordOutput({ 'read-ci-once': checkpointed(strict) }, state, {})
    // The process is replaced: only the stdout of the surviving steps is read back, and the CI step's record is gone.
    const replayed = { 'assess-gate': checkpointed(afterAssess) }
    expect(recordedRerunLedger(replayed)).toEqual([intent({})])
    // The generic read's own record adds its request; the same intent seen twice counts once.
    const generic = JSON.stringify({
      rerunLedger: [intent({}), intent({ runId: 8, source: 'generic', attemptBefore: 1 })]
    })
    const both = recordedRerunLedger({ ...replayed, 'read-forge-ci': checkpointed(generic) })
    expect(both).toHaveLength(2)
    expect(rerunsSpent(both, 'h1')).toBe(MAX_EXTERNAL_RERUNS_PER_HEAD)
    expect(rerunsSpent(both, 'h2')).toBe(0)
  })

  test('the forge run attempt counts a request whose record was lost', () => {
    expect(rerunsSpent([], 'h1', { runId: 7, runAttempt: 3 })).toBe(2)
    expect(rerunsSpent([intent({})], 'h1', { runId: 7, runAttempt: 1 })).toBe(1)
    expect(rerunsSpent([intent({ runId: 8 })], 'h1', { runId: 7, runAttempt: 2 })).toBe(2)
  })
})

describe('the ruling kind a resume records in the Log', () => {
  const pause = { task: 8, round: 1, head: 'h', escalationId: 'esc-1' }
  const resolution = (over: Record<string, unknown> = {}) => ({
    escalationId: 'esc-1',
    decision: 'resume',
    authenticatedBy: 'daniboomerang',
    authenticatedFrom: '7-2',
    ...over
  })
  const read = (
    resolved: Record<string, unknown> | null,
    kind: () => string | null = () => 'send-back',
    held: unknown = pause
  ) =>
    readResumeRulingKind('/runtime', 8, {
      readPause: (() => held) as never,
      readResolution: (() => resolved) as never,
      readRulingKind: kind as never
    })

  test('a resume by a send-back ruling reads send-back, scope kinds included', async () => {
    expect(await read(resolution())).toBe('send-back')
    expect(await read(resolution(), () => 'widen-surface')).toBe('widen-surface')
  })

  test('an untyped marker reads unknown', async () => {
    expect(await read(resolution(), () => 'untyped')).toBe('unknown')
  })

  test('a malformed marker reads other', async () => {
    expect(await read(resolution(), () => 'malformed')).toBe('other')
  })

  test('an unreadable or ambiguous comment reads unknown and does not throw', async () => {
    expect(await read(resolution(), () => null)).toBe('unknown')
    expect(
      await read(resolution(), () => {
        throw new Error('forge refused')
      })
    ).toBe('unknown')
  })

  test('a driver resume reads none', async () => {
    expect(await read(resolution({ authenticatedBy: 'driver-self' }))).toBeNull()
    expect(await read(resolution({ authenticatedFrom: '7-usage-limit-reset' }))).toBeNull()
    expect(await read(resolution({ decision: 'cancel' }))).toBeNull()
    expect(await read(null)).toBeNull()
    expect(await read(resolution(), () => 'send-back', null)).toBeNull()
  })
})

describe('the Developer refusal ledger stores each refusal reason', () => {
  const ledger = () => join(fixtureDir('refusal-ledger-'), 'developer-refusals', '1.jsonl')

  test('a refused call stores its check id and reason, and the reason is read back', () => {
    const path = ledger()
    const receipt = {
      id: 'a',
      kind: 'tool_refusal' as const,
      tool: 'publish_changes',
      check: 'commit-header',
      disposition: 'same_attempt',
      reason: 'too-long',
      round: 1
    }
    appendRefusalReceipt(path, receipt)
    expect(readRefusalReceipts(path)).toEqual([receipt])
  })

  test('the observation becomes a receipt carrying the refusal reason next to its check', () => {
    expect(
      refusalReceiptOf(
        {
          callId: 'c1',
          tool: 'open_pull_request',
          outcome: {
            ok: false,
            errorClass: 'policy_refusal',
            check: 'pr-body',
            retryDisposition: 'same_attempt',
            reason: 'bare-digits'
          }
        },
        2
      )
    ).toEqual({
      id: 'c1',
      kind: 'tool_refusal',
      tool: 'open_pull_request',
      round: 2,
      check: 'pr-body',
      disposition: 'same_attempt',
      // The error class is kept, so a code host outage is told from a rate limit when a blocked turn is routed.
      errorClass: 'policy_refusal',
      reason: 'bare-digits'
    })
    const noReason = refusalReceiptOf(
      {
        callId: 'c2',
        tool: 'run_checks',
        outcome: { ok: false, errorClass: 'invalid_input', check: 'tool-input', retryDisposition: 'same_attempt' }
      },
      1
    )
    expect('reason' in noReason).toBe(false)
  })

  describe('each observed Developer call writes one judged event', () => {
    const refused = {
      callId: 'j1',
      tool: 'publish_changes',
      outcome: {
        ok: false as const,
        errorClass: 'policy_refusal' as const,
        check: 'commit-header',
        retryDisposition: 'same_attempt' as const,
        reason: 'too-long'
      }
    }
    const run = (log: (event: unknown) => void, observation: Parameters<typeof recordDeveloperOutcome>[0]) => {
      const path = ledger()
      const narrated: string[] = []
      recordDeveloperOutcome(observation, {
        ledgerPath: path,
        round: 3,
        loopId: 'loop-j',
        log,
        narrate: (line) => narrated.push(line)
      })
      return { path, narrated }
    }

    test('a refused call writes its round, tool, judging checks, refusing check and reason once', () => {
      const events: unknown[] = []
      run((event) => events.push(event), refused)
      expect(events).toEqual([
        {
          kind: 'dev_review_loop',
          payload: {},
          loop_id: 'loop-j',
          event: 'tool_judged',
          round: 3,
          tool: 'publish_changes',
          judged_by: ['commit-header'],
          refused_by: 'commit-header',
          refusal_reason: 'too-long'
        }
      ])
    })

    test('an accepted call writes every declared gate and no refusal', () => {
      const events: unknown[] = []
      run((event) => events.push(event), { callId: 'j2', tool: 'publish_changes', outcome: { ok: true } })
      expect(events).toEqual([
        expect.objectContaining({
          event: 'tool_judged',
          tool: 'publish_changes',
          judged_by: ['commit-header', 'inner-repository', 'publication-preconditions']
        })
      ])
      expect('refused_by' in (events[0] as object)).toBe(false)
    })

    test('a sink that throws is narrated and leaves the ledger line the same as without the event', () => {
      const withSink = run(() => {
        throw new Error('sink down')
      }, refused)
      const withoutEvent = run(() => {}, refused)
      expect(withSink.narrated).toEqual(['could not write a publish_changes tool_judged event: sink down'])
      expect(withoutEvent.narrated).toEqual([])
      expect(readRefusalReceipts(withSink.path)).toEqual(readRefusalReceipts(withoutEvent.path))
      expect(readRefusalReceipts(withSink.path)).toHaveLength(1)
    })
  })

  test('a refusal keeps its message locally, shortened and cleaned, and its Log event does not hold it', () => {
    const home = '/Users/planted-person'
    const token = `ghp_${'A1b2C3d4'.repeat(5)}`
    const message = [
      'the hook refused the push',
      `token ${token}`,
      `log at ${home}/work/hook.log and \`${home}\``,
      'remote https://user:hunter2pass@example.com/x.git and postgres://admin:s3cretpass@db/x',
      'detail '.repeat(600)
    ].join('\n')
    const path = ledger()
    const events: unknown[] = []
    recordDeveloperOutcome(
      {
        callId: 'm1',
        tool: 'publish_changes',
        outcome: {
          ok: false,
          errorClass: 'policy_refusal',
          check: 'pre-push-hook',
          retryDisposition: 'same_attempt',
          message
        }
      },
      {
        ledgerPath: path,
        round: 1,
        loopId: 'loop-m',
        runId: 'run-m',
        home,
        log: (event) => events.push(event),
        narrate: () => {}
      }
    )
    const [line] = readRefusalReceipts(path)
    expect(line?.runId).toBe('run-m')
    expect(line?.message).toContain('the hook refused the push')
    expect(line?.message).toContain('~/work/hook.log')
    expect(line?.message?.length).toBe(2000)
    for (const planted of [token, home, 'hunter2pass', 's3cretpass']) expect(line?.message).not.toContain(planted)
    expect(events).toHaveLength(1)
    expect(JSON.stringify(events)).not.toContain('the hook refused the push')
    expect(JSON.stringify(events)).not.toContain('detail detail')

    // A line stored before a message was kept still reads.
    appendRefusalReceipt(path, { id: 'm0', kind: 'tool_refusal', tool: 'publish_changes', check: 'commit-header' })
    expect(readRefusalReceipts(path).map((r) => [r.id, r.message === undefined])).toEqual([
      ['m1', false],
      ['m0', true]
    ])
  })

  test('the tool server hands the observer the words of a refusal', async () => {
    let seen: string | undefined
    await dispatchDevTool(
      vinayaToolGrantPolicy(),
      reviewerDevToolContext(async () => ({ ok: true, result: undefined as never })),
      'developer',
      'run_checks',
      {},
      undefined,
      (observation) => {
        seen = observation.outcome.ok ? undefined : observation.outcome.message
      }
    )
    expect(seen).toBe('a reviewer is granted read_source only\nCall read_source, or finish the turn.')
  })

  test('a body refusal takes the group of its first failing error, else other', () => {
    expect(prBodyRefusalCode([{ group: 'bare-digits' }, { group: 'body-check' }])).toBe('bare-digits')
    expect(prBodyRefusalCode([])).toBe('other')
  })

  test('a line written before the reason existed still reads, and ids still dedupe', () => {
    const path = ledger()
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(
      path,
      `${JSON.stringify({ id: 'old', kind: 'tool_refusal', tool: 'open_pull_request', check: 'pr-body-gate', disposition: 'same_attempt', round: 1 })}\n`,
      'utf8'
    )
    appendRefusalReceipt(path, { id: 'old', kind: 'tool_refusal', check: 'pr-body-gate', reason: 'bare-digits' })
    appendRefusalReceipt(path, { id: 'new', kind: 'tool_refusal', check: 'pr-body-gate', reason: 'bare-digits' })
    const read = readRefusalReceipts(path)
    expect(read.map((r) => r.id)).toEqual(['old', 'new'])
    expect(read[0]?.reason).toBeUndefined()
    expect(read[1]?.reason).toBe('bare-digits')
  })
})

describe('an evaluation trial', () => {
  const issue = { number: 7, title: 'A trial task', body: 'Do it.', labels: [{ name: 'x' }], state: 'OPEN' }
  const withPrograms = () => {
    const dir = fixtureDir('trial-programs-')
    for (const name of ['bun', 'node']) writeFileSync(join(dir, name), 'x\n')
    return dir
  }

  test('a trial run is refused before any agent starts', async () => {
    const path = withPrograms()
    const start = ['--task', '7', '--agent', 'claude', '--dry-run']
    const on = { VINAYA_EVALUATION_TRIAL: '1', PATH: path }
    await expect(main(['--task', '7', '--agent', 'codex'], { env: on, platform: 'darwin' })).rejects.toThrow(
      /Claude Code only/
    )
    await expect(
      main(start, { env: { VINAYA_EVALUATION_TRIAL: 'yes', PATH: path }, platform: 'darwin' })
    ).rejects.toThrow(/takes only "1"/)
    await expect(main(start, { env: on, platform: 'linux' })).rejects.toThrow(/cannot work out/)
    await expect(main(start, { env: { VINAYA_EVALUATION_TRIAL: '1', PATH: '' }, platform: 'darwin' })).rejects.toThrow(
      /no bun program/
    )
    expect(await main(start, { env: { PATH: path }, platform: 'linux' })).toBe(0)
  })

  test('a run stays what it started as, whatever the environment of a later start says', () => {
    const runtimeDir = realpathSync(fixtureDir('trial-bound-'))
    // A start that fails before the run records its flow leaves nothing: a normal start may follow.
    bindTrialRun(runtimeDir, 7, true)
    bindTrialRun(runtimeDir, 7, false)
    bindTrialRun(runtimeDir, 7, true, true)
    recordRunFlow(runtimeDir, 7, 'v2')
    bindTrialRun(runtimeDir, 7, true)
    expect(() => bindTrialRun(runtimeDir, 7, false)).toThrow(/started as an evaluation trial/)
    bindTrialRun(runtimeDir, 8, false)
    recordRunFlow(runtimeDir, 8, 'v2')
    bindTrialRun(runtimeDir, 8, false)
    expect(() => bindTrialRun(runtimeDir, 8, true)).toThrow(/started as a normal run/)
  })

  test("the trial's gh answers one Issue alone", async () => {
    const runtimeDir = realpathSync(fixtureDir('trial-runtime-'))
    const path = withPrograms()
    const node = Bun.which('node') as string
    const trial = {
      start: {
        deniedRoots: { shell: ['/nowhere'], fileTools: ['/nowhere'] },
        programs: { bun: join(path, 'bun'), node: realpathSync(node) },
        path: '/usr/bin:/bin'
      },
      repository: 'owner/repo',
      issue
    }
    const launch = prepareTrialLaunch(trial, runtimeDir, 7)
    const gh = (...args: string[]) =>
      Bun.spawnSync([join(launch.folder, 'bin', 'gh'), ...args], { env: { PATH: join(launch.folder, 'bin') } })
    const answered = (...args: string[]) => {
      const result = gh(...args)
      expect([result.exitCode, result.stderr.toString()], args.join(' ')).toEqual([0, ''])
      return result.stdout.toString()
    }
    expect(JSON.parse(answered('issue', 'view', '7', '--json', 'number,body,labels'))).toEqual({
      number: 7,
      body: 'Do it.',
      labels: [{ name: 'x' }]
    })
    expect(answered('issue', 'view', '7', '-R', 'owner/repo', '--json', 'body', '--jq', '.body')).toBe('Do it.\n')
    expect(answered('issue', 'view', '7')).toContain('Do it.')
    for (const args of [
      ['issue', 'view', '8', '--json', 'body'],
      ['issue', 'view', '7', '--repo', 'other/repo'],
      ['issue', 'view', '7', '--web'],
      ['issue', 'view', '7', '--json', 'author'],
      ['issue', 'view', '7', '--json', 'body', '--jq', 'env'],
      ['issue', 'edit', '7', '--body', 'x'],
      ['issue', 'comment', '7', '--body', 'x'],
      ['issue', 'list'],
      ['pr', 'view', '7'],
      ['api', 'repos/owner/repo']
    ]) {
      const result = gh(...args)
      expect([result.exitCode, result.stdout.toString()], args.join(' ')).toEqual([1, ''])
    }
    // The first copy stays: a later start of the same run reads it and asks the forge nothing.
    expect(
      await trialIssueOf(runtimeDir, 7, 'owner/repo', () => {
        throw new Error('read the forge again')
      })
    ).toEqual(issue)

    // Every launched role, through the launchers the Engine itself builds.
    const worktree = join(runtimeDir, 'worktree')
    mkdirSync(worktree)
    const generatedRoot = join(runtimeDir, 'generated')
    const launchers = createRoleLaunchers({
      vendor: 'claude-code',
      generatedRoot,
      variables: {
        WORKTREE: worktree,
        SCRATCH: join(runtimeDir, 'engine-runs', '7', 'scratch'),
        GIT_COMMON_DIR: join(worktree, '.git')
      },
      trial: launch
    })
    for (const [role, launcher] of Object.entries(launchers)) {
      const settings = JSON.parse(readFileSync(join(generatedRoot, role, 'role-settings.json'), 'utf8'))
      expect(settings.sandbox.network.allowedDomains, role).toEqual([])
      expect(settings.hooks.PreToolUse[0].matcher, role).toBe('*')
      expect(launcher.env?.PATH, role).toStartWith(`${join(launch.folder, 'bin')}:`)
      const args = launcher.buildArgs({} as never)
      expect(args[args.indexOf('--tools') + 1], role).not.toMatch(/WebFetch|WebSearch|Skill|LSP|Monitor/)
      expect(settings.permissions.allow, role).not.toContain('mcp__vinaya_dev_tools__fetch_documentation')
    }
    expect(() => createRoleLaunchers({ vendor: 'codex', generatedRoot, trial: launch })).toThrow(/Claude Code only/)
    // A folder replaced after the launchers were built stops the next dispatch.
    const scratch = join(runtimeDir, 'engine-runs', '7', 'scratch')
    rmSync(scratch, { recursive: true })
    symlinkSync(worktree, scratch)
    expect(() => launchers.developer?.buildArgs({} as never)).toThrow(/is a link/)
  })
})

describe('merge left open: a conflict the Developer may not write', () => {
  const FILE = '.claude/commands/c.md'
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  /** A branch and a default-branch commit that both changed a command file of Claude Code. */
  function conflictingWorktree() {
    const dir = fixtureDir('engine-config-conflict-')
    const write = (content: string, message: string): string => {
      mkdirSync(join(dir, FILE, '..'), { recursive: true })
      writeFileSync(join(dir, FILE), content)
      git(dir, 'add', '-f', '.')
      git(dir, 'commit', '-q', '-m', message)
      return git(dir, 'rev-parse', 'HEAD')
    }
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'config', 'user.name', 't')
    git(dir, 'config', 'user.email', 't@t')
    git(dir, 'config', 'core.hooksPath', '/dev/null')
    write('base\n', 'base')
    git(dir, 'checkout', '-q', '-b', BRANCH)
    const head = write('task\n', 'task')
    git(dir, 'checkout', '-q', 'main')
    const tip = write('main\n', 'main')
    git(dir, 'checkout', '-q', BRANCH)
    return { dir, head, tip }
  }

  test.each([
    ['a Surface that does not name the folder', ['apps/cli/**']],
    ['a Surface that names the folder', ['.claude/**']]
  ])('merge left open: none is, no agent starts and the run pauses for a ruling, with %s', async (_name, surface) => {
    const wt = conflictingWorktree()
    const world = makeWorld({ surface: { in: surface, out: [] } })
    const live = engineLiveDevToolsContext({
      branch: BRANCH,
      worktreePath: wt.dir,
      task: 7,
      runtimeDir: fixtureDir('engine-config-conflict-run-'),
      agent: 'claude',
      repo: null,
      round: () => 1,
      deps: {
        ...fakeDeps(world),
        readDefaultBranchTip: () => wt.tip,
        mergeDefaultTip: (path, tip, _url, agent) => defaultMergeDefaultTip(path, tip, null, agent)
      },
      recordLaunch: () => 'run-config-conflict',
      completeLaunch: () => {}
    })
    const { options, calls, handoff, runtimeDir } = stubRun()
    await runEngine({
      ...options,
      developerFacts: async () => FACTS,
      beginDeveloperTurn: live.beginTurn
    })
    expect(calls).not.toContain('spawn:develop')
    expect(handoff.calls).toContain('pause-state:escalation')
    expect(handoff.calls).not.toContain('pause-state:infrastructure')
    const detail = readPauseState(runtimeDir, 7)?.detail ?? ''
    expect(detail).toContain(FILE)
    expect(detail).toContain("The Developer's sandbox may not write that file")
    expect(detail).toContain("merge the default branch in the task's worktree")
    expect(detail).toContain('commit there')
    expect(git(wt.dir, 'rev-parse', 'HEAD')).toBe(wt.head)
    expect(git(wt.dir, 'status', '--porcelain', '--untracked-files=no')).toBe('')
  })
})

/** A stand-in Developer agent's lines: each agent names its session its own way. */
const sessionLines = [
  '{"type":"system","session_id":"s1"}',
  '{"type":"thread.started","thread_id":"s1"}',
  '{"type":"result","session_id":"s1"}'
]
const ISSUE_RULING = 'Ruling on the Issue: keep the probe line golf.'
const PR_RULING = 'Ruling on the pull request: accept the narrower scope.'
const LATER_RULING = 'A later ruling: drop the second flag.'

/**
 * One task run by several `runEngine` calls sharing a runtime directory: the Developer is spawned, its prompt read,
 * and the rulings the forge holds are the test's to change between calls.
 */
function ruledRun(runtimeDir = fixtureDir('ruled-run-')) {
  const forge = { issueRulings: [] as string[], rulings: [] as string[] }
  const prompts: string[] = []
  /** One `runEngine` call: how often the gates send the Developer back, whether they break, and how a turn ends. */
  const run = async (
    how: { red?: number; fail?: boolean; halt?: boolean; extra?: Partial<EngineRunOptions>; atStart?: () => void } = {}
  ) => {
    const { options } = stubRun({ runtimeDir })
    let red = how.red ?? 0
    const stubbed = options.actions!
    const inner = options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
    // A paused run keeps its driver lock, held here by this very process: the next call stands for a new one.
    clearDriverLock(runtimeDir, 7)
    return runEngine({
      ...options,
      actions: {
        ...stubbed,
        'harness.run-gates': async (context) => {
          if (how.halt) throw new Error('the host went away')
          return stubbed['harness.run-gates']!(context)
        },
        'vinaya.assess-gate': async (context) => {
          if (red === 0) return stubbed['vinaya.assess-gate']!(context)
          red -= 1
          return gateSendBack()
        }
      },
      developerFacts: async () => ({ ...FACTS, issueRulings: forge.issueRulings, rulings: forge.rulings }),
      spawnFn: ((command: string, args: string[], spawnOptions: never) => {
        const role = (args[args.indexOf('--settings') + 1] ?? '').split('/').at(-2) ?? ''
        if (role !== 'developer') return inner(command, args, spawnOptions)
        how.atStart?.()
        const child = stubAgent(role, how.fail ? [] : sessionLines)
        if (how.fail) {
          const on = child.on.bind(child) as (event: string, listener: (code: number | null) => void) => void
          child.on = ((event: string, listener: (code: number | null) => void) =>
            on(event, event === 'close' ? () => listener(1) : listener)) as typeof child.on
        }
        const index = prompts.push('') - 1
        const stdin = child.stdin!
        const write = stdin.write.bind(stdin)
        stdin.write = ((chunk: string) => {
          prompts[index] += String(chunk)
          return write(chunk)
        }) as typeof stdin.write
        return child
      }) as never,
      ...how.extra
    })
  }
  const recordPath = join(developerSourceStoreDir(runtimeDir, 7), 'developer-rulings.json')
  return { runtimeDir, forge, prompts, run, recordPath }
}

/** The gate assessment's record that sends the Developer back, newer than any before it. */
let sendBacks = 0
function gateSendBack() {
  sendBacks += 1
  const record = { seq: sendBacks, state: { rounds: [] }, sendBack: { kind: 'gate-red' }, decision: { type: 'revise' } }
  return { exitCode: 1, stdout: JSON.stringify(record) }
}

const isContinued = (prompt: string) => !prompt.includes('# Frozen brief')

describe('a ruling not yet given', () => {
  /** A run stopped after its first Developer turn, with rulings posted while it was stopped. */
  async function stopped() {
    const task = ruledRun()
    expect((await task.run({ halt: true })).exitCode).toBe(2)
    task.forge.issueRulings = [ISSUE_RULING]
    task.forge.rulings = [PR_RULING]
    return task
  }

  test('reaches a continued session on a plain start of the stopped run, and is not repeated after a result', async () => {
    const task = await stopped()
    await task.run({ red: 2 })
    expect(task.prompts).toHaveLength(3)
    expect(isContinued(task.prompts[1]!)).toBe(true)
    expect(task.prompts[1]).toContain(ISSUE_RULING)
    expect(task.prompts[1]).toContain(PR_RULING)
    expect(isContinued(task.prompts[2]!)).toBe(true)
    expect(task.prompts[2]).not.toContain(ISSUE_RULING)
    expect(task.prompts[2]).not.toContain(PR_RULING)
  }, 60_000)

  test('stays owed to the next turn when a turn ends with no result', async () => {
    const task = await stopped()
    await task.run({ red: 1, fail: true })
    expect(task.prompts[1]).toContain(ISSUE_RULING)
    // The stopped turn runs again from its checkpoint.
    await task.run()
    expect(task.prompts).toHaveLength(3)
    const next = task.prompts[2]!
    expect(isContinued(next)).toBe(true)
    expect(next).toContain(ISSUE_RULING)
    expect(next).toContain(PR_RULING)
  }, 60_000)

  test('held by a fresh session’s first prompt is not repeated once that turn ended with a result', async () => {
    const task = ruledRun()
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run({ red: 1 })
    expect(task.prompts).toHaveLength(2)
    expect(task.prompts[0]).toContain(ISSUE_RULING)
    expect(isContinued(task.prompts[1]!)).toBe(true)
    expect(task.prompts[1]).not.toContain(ISSUE_RULING)
  }, 60_000)

  test('changes no record on a turn that starts no agent', async () => {
    const task = await stopped()
    await task.run({ red: 1, fail: true })
    const before = readFileSync(task.recordPath, 'utf8')
    const launched = task.prompts.length
    await task.run({
      red: 1,
      extra: { beginDeveloperTurn: async () => ({ conflictFiles: null, unwritableFiles: ['.claude/x.md'] }) }
    })
    expect(task.prompts).toHaveLength(launched)
    expect(readFileSync(task.recordPath, 'utf8')).toBe(before)
  }, 60_000)

  test('changes no given record when the read of the rulings fails', async () => {
    const task = ruledRun()
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run({ halt: true })
    const given = () => (JSON.parse(readFileSync(task.recordPath, 'utf8')) as { given: string[] }).given
    const before = given()
    expect(before).toHaveLength(1)
    // A failed read of the Issue's rulings returns an empty list.
    task.forge.issueRulings = []
    await task.run({ red: 1 })
    expect(task.prompts).toHaveLength(2)
    expect(given()).toEqual(before)
  }, 60_000)

  test('is given once by a run that has no record', async () => {
    const task = ruledRun()
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run({ halt: true })
    rmSync(task.recordPath)
    await task.run({ red: 2 })
    expect(task.prompts).toHaveLength(3)
    expect(task.prompts[1]).toContain(ISSUE_RULING)
    expect(task.prompts[2]).not.toContain(ISSUE_RULING)
  }, 60_000)
})

describe('a ruling restarts the refusals in a row', () => {
  /** A ruled run whose stored ruling lines are read as each Developer agent starts. */
  function watched() {
    const task = ruledRun()
    const ledger = refusalLedgerPath(task.runtimeDir, 7)
    const lines = () => readRefusalReceipts(ledger).filter((receipt) => receipt.kind === 'ruling')
    const atStart: number[] = []
    const run = (how: Parameters<typeof task.run>[0] = {}) =>
      task.run({ ...how, atStart: () => atStart.push(lines().length) })
    return { ...task, ledger, lines, atStart, run }
  }

  test('a turn whose prompt holds a new ruling finds one line stored before its agent starts', async () => {
    const task = watched()
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run()
    expect(task.prompts).toHaveLength(1)
    expect(task.prompts[0]).toContain(ISSUE_RULING)
    expect(task.atStart).toEqual([1])
    expect(task.lines()).toHaveLength(1)
  }, 60_000)

  test('the turn run again after it ended with no result, and a restarted run, add no line', async () => {
    const task = watched()
    await task.run({ halt: true })
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run({ red: 1, fail: true })
    expect(task.lines()).toHaveLength(1)
    await task.run()
    expect(task.prompts).toHaveLength(3)
    expect(task.prompts[2]).toContain(ISSUE_RULING)
    expect(task.atStart).toEqual([0, 1, 1])
    expect(task.lines()).toHaveLength(1)
  }, 60_000)

  test('a continued turn owed no ruling adds no line for one its prompt leaves out', async () => {
    const task = watched()
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run({ halt: true })
    rmSync(task.ledger)
    await task.run({ red: 1 })
    expect(task.prompts).toHaveLength(2)
    expect(isContinued(task.prompts[1]!)).toBe(true)
    expect(task.prompts[1]).not.toContain(ISSUE_RULING)
    expect(task.lines()).toEqual([])
  }, 60_000)

  test('a second ruling with the same words adds one line', async () => {
    const task = watched()
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run({ halt: true })
    expect(task.lines()).toHaveLength(1)
    task.forge.issueRulings = [ISSUE_RULING, ISSUE_RULING]
    await task.run({ red: 1 })
    expect(task.lines()).toHaveLength(2)
  }, 60_000)

  test('a ledger that cannot be written does not stop the turn', async () => {
    const task = watched()
    task.forge.issueRulings = [ISSUE_RULING]
    // A file where the ledger's folder belongs.
    writeFileSync(dirname(task.ledger), '')
    const result = await task.run()
    expect(result.exitCode).toBe(0)
    expect(task.prompts).toHaveLength(1)
    expect(task.lines()).toEqual([])
  }, 60_000)
})

describe('a supervised child killed while it waits', () => {
  const FIXTURE = resolve(import.meta.dir, 'fixtures/supervised-run-child.ts')
  const TASK_ID = 7
  type Event = { pid: number; event: string; [key: string]: unknown }
  type Options = Parameters<typeof superviseLive>[2]

  const savedCodexHome = process.env.CODEX_HOME
  beforeAll(() => {
    const home = fixtureDir('killed-codex-home-')
    writeFileSync(join(home, 'auth.json'), '{}\n')
    process.env.CODEX_HOME = home
  })
  afterAll(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = savedCodexHome
    delete process.env.SUPERVISED_CHILD_WORLD
  })

  /** A clone whose runner is the fixture, so a supervisor with a source checkout starts it from that checkout. */
  function sourceCheckout(): { script: string; source: NonNullable<NonNullable<Options>['source']> } {
    const remote = fixtureDir('killed-remote-')
    const checkout = fixtureDir('killed-checkout-')
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
    const file = 'harness/processes/vinaya-strict/bin/run-engine.ts'
    git(remote, 'init', '-q', '-b', 'stable')
    mkdirSync(dirname(join(remote, file)), { recursive: true })
    writeFileSync(join(remote, file), `import ${JSON.stringify(FIXTURE)}\n`)
    git(remote, 'add', '.')
    git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-q', '-m', 'fixture')
    git(checkout, 'clone', '-q', remote, '.')
    return { script: join(checkout, file), source: { root: checkout, origin: remote } }
  }

  /** One task's runtime folder, and the folder its children read the forge from and record into. */
  function killWorld(agent: 'claude' | 'codex', checkout: boolean) {
    const world = fixtureDir('killed-world-')
    const runtimeDir = fixtureDir('killed-runtime-')
    const source = checkout ? sourceCheckout() : null
    const set = (name: string, value = '1') => writeFileSync(join(world, name), value)
    set('pr-state', 'OPEN')
    const events = (): Event[] => {
      const path = join(world, 'events.jsonl')
      if (!existsSync(path)) return []
      return readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Event)
    }
    const of = (event: string, pid?: number): Event[] =>
      events().filter((entry) => entry.event === event && (pid === undefined || entry.pid === pid))
    /** The `nth` child to record `event`, once it does. */
    const child = async (event: string, nth = 1): Promise<number> => {
      for (let waited = 0; waited < 45_000; waited += 20) {
        const pids = [...new Set(of(event).map((entry) => entry.pid))]
        if (pids.length >= nth) return pids[nth - 1]!
        await Bun.sleep(20)
      }
      throw new Error(`no child ${nth} recorded ${event}: ${JSON.stringify(events())}`)
    }
    let forge: 'OPEN' | 'MERGED' | 'CLOSED' | 'UNREADABLE' = 'OPEN'
    const supervise = (extra: Options = {}): Promise<number> => {
      process.env.SUPERVISED_CHILD_WORLD = world
      return superviseLive({ task: TASK_ID, agent, dryRun: false, flow: 'v2' }, runtimeDir, {
        scriptPath: source?.script ?? FIXTURE,
        ...(source ? { source: source.source } : {}),
        fetchPrState: () => {
          if (forge === 'UNREADABLE') throw new Error('the forge did not answer')
          return forge
        },
        ...extra
      })
    }
    /** A run that paused for a Principal, leaving its checkpoint and pause record. */
    const holdPause = async (developerLines?: string[]): Promise<void> => {
      const first = stubRun({ failAt: 'run-mechanical-gates', runtimeDir })
      first.options.args = { task: TASK_ID, agent, dryRun: false }
      if (developerLines) {
        const inner = first.options.spawnFn as NonNullable<EngineRunOptions['spawnFn']>
        first.options.spawnFn = ((command: string, args: string[], spawnOptions: never) =>
          args.join(' ').includes('/developer/')
            ? stubAgent('developer', developerLines)
            : inner(command, args, spawnOptions)) as never
      }
      expect((await runEngine(first.options)).exitCode).toBe(2)
      writePauseState(runtimeDir, {
        ...readPauseState(runtimeDir, TASK_ID)!,
        round: 2,
        head: 'abc',
        branch: 'task/issue-7',
        prNumber: 70,
        reason: 'escalation',
        agent,
        escalationId: 'esc-held'
      })
      // The seeding run held the lock in this process; a supervisor finds none.
      clearDriverLock(runtimeDir, TASK_ID)
    }
    return {
      runtimeDir,
      set,
      unset: (name: string) => rmSync(join(world, name), { force: true }),
      of,
      child,
      supervise,
      holdPause,
      forge: (state: typeof forge) => {
        forge = state
      }
    }
  }

  for (const agent of ['claude', 'codex'] as const)
    for (const checkout of [false, true]) {
      const where = `(${agent}, ${checkout ? 'with' : 'without'} a source checkout)`

      test(`a paused child killed while it waits is replaced by one that waits again, and a continued one goes on ${where}`, async () => {
        const world = killWorld(agent, checkout)
        await world.holdPause()
        const supervised = world.supervise()
        const first = await world.child('paused', 1)
        expect(world.of('agent')).toEqual([])
        process.kill(first, 'SIGKILL')
        const second = await world.child('paused', 2)
        await Bun.sleep(200)
        expect(world.of('agent')).toEqual([])
        expect(world.of('start', second)).toMatchObject([{ replacement: true, source: checkout }])
        world.set('hold-agent')
        world.set('ruling')
        expect(await world.child('agent', 1)).toBe(second)
        world.unset('hold-agent')
        world.set('pr-state', 'MERGED')
        process.kill(second, 'SIGKILL')
        expect(await supervised).toBe(0)
        expect(world.of('start')).toHaveLength(3)
        const third = world.of('start')[2]!.pid
        expect(world.of('paused', third)).toEqual([])
        expect(world.of('agent', third).length).toBeGreaterThan(0)
        // Two restarts on top of the one retry the seeding run’s infrastructure pause spent: one budget.
        expect(readEngineRestarts(world.runtimeDir, TASK_ID)).toBe(3)
      }, 240_000)

      test(`a child started to continue a pause, never killed while it waits in it, goes on ${where}`, async () => {
        for (const start of [{ rulingsOwed: true }, { resumeBy: 'driver' }] as const) {
          const world = killWorld(agent, checkout)
          await world.holdPause()
          world.set('pr-state', 'MERGED')
          expect(await world.supervise(start)).toBe(0)
          expect(world.of('paused')).toEqual([])
          expect(world.of('agent').length).toBeGreaterThan(0)
          expect(world.of('start')).toMatchObject([{ resumeBy: 'rulingsOwed' in start ? 'principal' : 'driver' }])
        }
      }, 240_000)

      test(`a published child killed while it waits is replaced once and watches again with no agent ${where}`, async () => {
        const world = killWorld(agent, checkout)
        const supervised = world.supervise()
        const first = await world.child('watching', 1)
        const launched = world.of('agent').length
        expect(launched).toBeGreaterThan(0)
        process.kill(first, 'SIGKILL')
        const second = await world.child('watching', 2)
        world.set('pr-state', 'MERGED')
        expect(await supervised).toBe(0)
        expect(world.of('start')).toHaveLength(2)
        expect(world.of('agent')).toHaveLength(launched)
        expect(world.of('ended', second)).toMatchObject([{ state: 'merged' }])
        expect(readEngineRestarts(world.runtimeDir, TASK_ID)).toBe(1)
      }, 240_000)

      test(`a published child killed while it waits on a finished pull request is not restarted ${where}`, async () => {
        for (const state of ['MERGED', 'CLOSED'] as const) {
          const world = killWorld(agent, checkout)
          const supervised = world.supervise()
          const first = await world.child('watching')
          world.forge(state)
          process.kill(first, 'SIGKILL')
          expect(await supervised).toBe(0)
          expect(world.of('start')).toHaveLength(1)
          expect(readEngineRestarts(world.runtimeDir, TASK_ID)).toBe(0)
        }
      }, 240_000)

      test(`a child killed while it waits with an unreadable state or no record of its pull request is replaced ${where}`, async () => {
        for (const missing of ['state', 'record'] as const) {
          const world = killWorld(agent, checkout)
          const supervised = world.supervise()
          const first = await world.child('watching', 1)
          if (missing === 'state') world.forge('UNREADABLE')
          else {
            world.forge('MERGED')
            rmSync(join(taskControlDir(world.runtimeDir, TASK_ID), 'engine-published-watch.json'))
          }
          process.kill(first, 'SIGKILL')
          await world.child('watching', 2)
          world.set('pr-state', 'CLOSED')
          expect(await supervised).toBe(0)
          expect(world.of('start')).toHaveLength(2)
        }
      }, 240_000)

      test(`a published child stopped by a signal, not killed while it waits, is not replaced ${where}`, async () => {
        const world = killWorld(agent, checkout)
        const supervised = world.supervise()
        process.kill(await world.child('watching'), 'SIGTERM')
        expect(await supervised).toBe(143)
        expect(world.of('start')).toHaveLength(1)
      }, 240_000)

      for (const death of ['before the prompt', 'behind the prompt', 'a second time'] as const)
        test(`a ruling survives the process: a child killed ${death} leaves its words to the next one ${where}`, async () => {
          const world = killWorld(agent, checkout)
          const held = death === 'before the prompt' ? 'facts' : 'agent'
          world.set('pr-state', 'MERGED')
          // The first Developer turn holds no ruling; one is posted while the gates that send it back run.
          world.set('rulings', '[]')
          world.set('red-gates', JSON.stringify([`hold-${held}`]))
          const supervised = world.supervise()
          const first = await world.child(`held-${held}`, 1)
          let children = 2
          if (death === 'a second time') {
            process.kill(first, 'SIGKILL')
            const second = await world.child(`held-${held}`, 2)
            world.unset(`hold-${held}`)
            process.kill(second, 'SIGKILL')
            children = 3
          } else {
            world.unset(`hold-${held}`)
            process.kill(first, 'SIGKILL')
          }
          expect(await supervised).toBe(0)
          expect(world.of('start')).toHaveLength(children)
          const last = world.of('prompt').at(-1)!
          expect(last.pid).toBe(world.of('start').at(-1)!.pid)
          expect(last.continued).toBe(true)
          expect(last.text).toContain(ISSUE_RULING)
        }, 240_000)

      test(`a ruling survives the process: one a waiting child received outlives that child ${where}`, async () => {
        const world = killWorld(agent, checkout)
        await world.holdPause(sessionLines)
        world.set('pr-state', 'MERGED')
        world.set('rulings', '[]')
        const supervised = world.supervise()
        const first = await world.child('paused', 1)
        world.set('red-gates', JSON.stringify(['hold-agent']))
        world.set('ruling')
        expect(await world.child('held-agent', 1)).toBe(first)
        world.unset('hold-agent')
        process.kill(first, 'SIGKILL')
        expect(await supervised).toBe(0)
        const last = world.of('prompt').at(-1)!
        expect(last.pid).not.toBe(first)
        expect(last.continued).toBe(true)
        expect(last.text).toContain(ISSUE_RULING)
      }, 240_000)
    }

  test('a ruling survives the process: a turn saved before it and judged after it by a new one leaves it owed', async () => {
    const task = ruledRun()
    task.forge.issueRulings = [ISSUE_RULING]
    const control = createRunControl()
    await task.run({
      extra: {
        control,
        observe: (event) => {
          if (event.type === 'node:complete' && event.nodeId === 'develop') control.halt('stopped before validation')
        }
      }
    })
    task.forge.issueRulings = [ISSUE_RULING, LATER_RULING]
    await task.run({ red: 1 })
    expect(task.prompts).toHaveLength(2)
    expect(isContinued(task.prompts[1]!)).toBe(true)
    expect(task.prompts[1]).toContain(LATER_RULING)
    expect(task.prompts[1]).not.toContain(ISSUE_RULING)
  }, 60_000)

  test('a ruling survives the process: a record that cannot be read gives the words', async () => {
    const task = ruledRun()
    task.forge.issueRulings = [ISSUE_RULING]
    await task.run({ halt: true })
    writeFileSync(task.recordPath, '{ cut short')
    await task.run({ red: 1 })
    expect(isContinued(task.prompts[1]!)).toBe(true)
    expect(task.prompts[1]).toContain(ISSUE_RULING)
  }, 60_000)

  test('a ruling survives the process: a shadow run leaves no record in the live run’s directory', async () => {
    const live = fixtureDir('ruled-live-')
    const shadow = fixtureDir('ruled-shadow-')
    const { options } = stubRun({ runtimeDir: shadow })
    await runShadowEngine({
      ...options,
      taskInput: { ...options.taskInput, bound: {} } as TaskInput,
      liveRuntimeDir: live,
      // A shadow run derives its sockets from its own key, which the stub host does not expect.
      startHost: async () => ({ close: async () => {} }),
      developerFacts: async () => ({ ...FACTS, issueRulings: [ISSUE_RULING] })
    })
    expect(existsSync(join(developerSourceStoreDir(shadow, 7), 'developer-rulings.json'))).toBe(true)
    expect(existsSync(developerSourceStoreDir(live, 7))).toBe(false)
  }, 60_000)
})

/** A runtime folder of its own, its pause record beside it, never the machine's. */
async function withPausedRuntime(run: (runtimeDir: string) => Promise<void>): Promise<void> {
  const folder = fixtureDir('paused-computer-')
  const runtimeDir = join(folder, 'runtime')
  mkdirSync(runtimeDir, { recursive: true })
  writeFileSync(
    join(folder, 'host-pause.json'),
    JSON.stringify({ pausedBy: 'ada', pausedAt: '2026-12-20T10:00:00.000Z', reason: 'disk is full' })
  )
  const saved = new Map(
    ['VINAYA_RUNTIME_DIR', ENGINE_CHILD_ENV, 'VINAYA_ENGINE_REPLACEMENT'].map((key) => [key, process.env[key]])
  )
  process.env.VINAYA_RUNTIME_DIR = runtimeDir
  delete process.env[ENGINE_CHILD_ENV]
  try {
    await run(runtimeDir)
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('the runner on a paused computer', () => {
  const host = { env: {}, platform: 'linux' }
  const start = ['--task', '7', '--agent', 'codex', '--flow', 'no-such-flow']
  const refusal = /run-engine: this computer is paused by ada .*disk is full.*vinaya pause --lift/

  test('a paused computer refuses --task before a reservation is taken', async () => {
    await withPausedRuntime(async (runtimeDir) => {
      await expect(main(start, host)).rejects.toThrow(refusal)
      expect(readDriverLock(runtimeDir, 7)).toBeNull()
      expect(readdirSync(runtimeDir)).toEqual([])
    })
  })

  test('a paused computer refuses --resume before a reservation is taken or a resume claimed', async () => {
    await withPausedRuntime(async (runtimeDir) => {
      await expect(main(['--resume', '410'], host)).rejects.toThrow(refusal)
      expect(readdirSync(runtimeDir)).toEqual([])
    })
  })

  test('a paused computer does not check the child of a running supervisor, nor its replacement', async () => {
    await withPausedRuntime(async () => {
      process.env[ENGINE_CHILD_ENV] = '1'
      for (const replacement of ['', '1']) {
        process.env.VINAYA_ENGINE_REPLACEMENT = replacement
        // The child passes the pause and reaches the flow load, which refuses the flow this test names.
        const failure = await main(start, host).then(
          () => '',
          (error: Error) => error.message
        )
        expect(failure).toContain('no-such-flow')
        expect(failure).not.toContain('paused')
      }
    })
  })
})

describe("the guard's counts reach the Log", () => {
  const grantsFile = loadProcess(join(import.meta.dir, '..')).provided?.roles?.developer?.grants as string

  /** One launch of `agent`'s Developer: its generated guard, and what the Engine writes to the run's Log handle. */
  function launch(agent: 'claude' | 'codex', folder = 'developer', run?: string) {
    const root = run ?? join(realpathSync(mkdtempSync(join(tmpdir(), 'guard-counts-'))), 'generated')
    const generatedDir = join(root, folder)
    const worktree = join(root, 'worktree')
    mkdirSync(join(generatedDir, 'hooks'), { recursive: true })
    mkdirSync(worktree, { recursive: true })
    const grants = loadRoleGrants(grantsFile)
    const paths = { generatedDir, outputSchemaPath: '/x.json', outputSchema: {}, variables: { WORKTREE: worktree } }
    const config = agent === 'claude' ? generateClaudeSettings(grants, paths) : generateCodexConfig(grants, paths)
    const hook = join(generatedDir, 'hooks', 'pre-tool-use.mjs')
    writeFileSync(hook, config.files['hooks/pre-tool-use.mjs'] as string)
    const judge = (tool: string, input: Record<string, unknown>): void => {
      Bun.spawnSync(['node', hook], {
        cwd: worktree,
        stdin: Buffer.from(JSON.stringify({ tool_name: tool, tool_input: input }))
      })
    }
    const logged: Array<Record<string, unknown>> = []
    const log = {
      checks: { judged: (d: Record<string, unknown>) => logged.push(d) }
    } as unknown as Parameters<typeof recordGuardCounts>[2]
    let attempt = 0
    const spawn = withGuardCounts(
      withDispatchUsage(
        () => Object.assign(new EventEmitter(), { stdout: new EventEmitter() }) as never,
        root,
        agent,
        () => {},
        Date.now,
        (role) => ({ role: role === 'developer' ? 'developer' : 'code-reviewer', round: 2, attempt: ++attempt }),
        (role) => ({ ref: spanOf(role, attempt) }) as never
      ),
      root,
      (counts, launch) => recordGuardCounts(counts, launch ?? { round: 2 }, log)
    )
    const start = (): EventEmitter =>
      spawn(agent, agent === 'claude' ? ['--settings', `${generatedDir}/role-settings.json`] : ['exec'], {
        cwd: worktree,
        env: agent === 'codex' ? { CODEX_HOME: generatedDir } : {}
      }) as unknown as EventEmitter
    return { judge, start, logged, root, file: join(generatedDir, 'guard-calls.jsonl') }
  }

  const spanOf = (role: string, attempt: number) => ({ traceId: 'trace', spanId: `${role}-${attempt}` })
  const judgedCall = (tool: string, calls: number, reason?: string, agent = spanOf('developer', 1)) => ({
    round: 2,
    agent,
    tool,
    judgedBy: ['command-guard'],
    ...(reason === undefined ? {} : { refusedBy: 'command-guard', refusalReason: reason }),
    calls
  })
  const sorted = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).sort()

  for (const agent of ['claude', 'codex'] as const)
    test(`${agent}: judged and refused calls are written by tool and reason, with no command or path`, () => {
      const { judge, start, logged, file } = launch(agent)
      const child = start()
      judge('Bash', { command: 'git status' })
      judge('Bash', { command: 'git log' })
      judge('Bash', { command: 'git commit -n -m secret-text' })
      judge(agent === 'claude' ? 'Write' : 'apply_patch', { file_path: '/etc/secret-path' })
      judge('NotATool', {})
      expect(logged).toEqual([])
      child.emit('close', 0)
      expect(sorted(logged)).toEqual(
        sorted([
          judgedCall('Bash', 2),
          judgedCall('Bash', 1, 'hook-bypass'),
          judgedCall(agent === 'claude' ? 'Write' : 'apply_patch', 1, 'outside-writable-folders')
        ])
      )
      expect(JSON.stringify(logged)).not.toMatch(/secret|git |\//)
      expect(existsSync(file)).toBe(false)
    })

  test('the calls of each role are recorded under its own launch', () => {
    const developer = launch('claude')
    const reviewer = launch('claude', 'code-reviewer', developer.root)
    const first = developer.start()
    const second = reviewer.start()
    developer.judge('Bash', { command: 'git status' })
    reviewer.judge('Bash', { command: 'gh pr list' })
    second.emit('close', 0)
    first.emit('close', 0)
    expect(reviewer.logged).toEqual([judgedCall('Bash', 1, 'denied-command', spanOf('reviewer', 1))])
    expect(developer.logged).toEqual([judgedCall('Bash', 1)])
  })

  test('a missing file writes no record', () => {
    const { start, logged } = launch('claude')
    start().emit('close', 0)
    expect(logged).toEqual([])
  })

  test('a damaged line is skipped and an unknown reason is other', () => {
    const { start, logged, file } = launch('claude')
    const child = start()
    writeFileSync(
      file,
      [
        'not json',
        'null',
        '{"tool":"Bash"}',
        '{"tool":"/etc/passwd","reason":null}',
        '{"tool":"Bash","reason":"cat /etc/passwd"}',
        '{"tool":"Bash","reason":null}',
        '{"tool":"Ba'
      ].join('\n')
    )
    child.emit('close', 0)
    expect(sorted(logged)).toEqual(sorted([judgedCall('Bash', 1, 'other'), judgedCall('Bash', 1)]))
  })

  test('a file left by a dead driver is counted once, before the next launch', () => {
    const { judge, start, logged } = launch('claude')
    start()
    judge('Bash', { command: 'git status' })
    const next = start()
    expect(logged).toEqual([judgedCall('Bash', 1)])
    next.emit('close', 0)
    start().emit('close', 0)
    expect(logged).toEqual([judgedCall('Bash', 1)])
  })

  test('a count that cannot be read or recorded ends no launch', () => {
    const { start, logged, file } = launch('claude')
    mkdirSync(file)
    expect(() => start().emit('close', 0)).not.toThrow()
    expect(logged).toEqual([])
  })
})

describe('the runner and a labelled task', () => {
  const held = () => ({ kind: 'held', setBy: 'ada', setAt: '2026-12-20T10:00:00Z' }) as const
  const refusal = /Issue #7 carries the label `vinaya\/blocked`, set by ada/

  /** A runtime folder of its own with no pause record, and this process no supervisor's child. */
  async function withRuntime(run: (runtimeDir: string) => Promise<void>): Promise<void> {
    const runtimeDir = join(fixtureDir('labelled-task-'), 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    const saved = new Map(['VINAYA_RUNTIME_DIR', ENGINE_CHILD_ENV].map((key) => [key, process.env[key]]))
    process.env.VINAYA_RUNTIME_DIR = runtimeDir
    delete process.env[ENGINE_CHILD_ENV]
    try {
      await run(runtimeDir)
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }

  const startLookups = {
    policy: () => ({ maxRounds: 4, maxTaskMinutes: 90 }) as never,
    fetchStart: () => {
      throw new Error('could not reach the forge')
    },
    fetchLabels: () => ['vinaya/blocked'],
    fetchLabeledEvents: () => [{ label: 'vinaya/blocked', actor: 'ada', at: '2026-12-20T10:00:00Z' }],
    forge: testForge()
  }
  const start = (startsRun: boolean) =>
    liveTaskInput({ task: 7, agent: 'claude', dryRun: false }, '/repo', '/runtime', 'l', {
      ...startLookups,
      startsRun
    })

  test('hold label: --task is refused before a reservation is taken', async () => {
    await withRuntime(async (runtimeDir) => {
      await expect(
        main(['--task', '7', '--agent', 'codex'], { env: {}, platform: 'linux', readTaskHold: held })
      ).rejects.toThrow(refusal)
      expect(readDriverLock(runtimeDir, 7)).toBeNull()
      expect(readdirSync(runtimeDir)).toEqual([])
    })
  })

  const unreadable = () => ({ kind: 'unreadable', detail: 'the code host did not answer' }) as const

  test('hold label: labels that cannot be read refuse a shadow run and a resume', async () => {
    await withRuntime(async (runtimeDir) => {
      const shadow = join(fixtureDir('labelled-shadow-'), 'shadow')
      const host = { env: {}, platform: 'linux', readTaskHold: unreadable }
      const refused = /labels of Issue #7 could not be read/
      await expect(main(['--task', '7', '--agent', 'codex', '--shadow', shadow], host)).rejects.toThrow(refused)
      const resumeDeps = {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        fetchPrBody: () => 'Closes #7',
        taskFromPrBody: () => 7
      }
      await expect(main(['--resume', '410'], { ...host, resumeDeps })).rejects.toThrow(refused)
      expect(existsSync(shadow)).toBe(false)
      expect(readdirSync(runtimeDir)).toEqual([])
    })
  })

  test('hold label: a --task start whose first read fails goes on to its own start', async () => {
    await withRuntime(async () => {
      // It passes the hold and reaches the flow load, which refuses the flow this test names.
      await expect(
        main(['--task', '7', '--agent', 'codex', '--flow', 'no-such-flow'], {
          env: {},
          platform: 'linux',
          readTaskHold: unreadable
        })
      ).rejects.toThrow(/no-such-flow/)
    })
  })

  test('hold label: --resume is refused and uses up no ruling', async () => {
    await withRuntime(async (runtimeDir) => {
      let used = 0
      const resumeDeps = {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        fetchPrBody: () => 'Closes #7',
        taskFromPrBody: () => 7,
        resolveEscalation: () => {
          used += 1
          return undefined as never
        }
      }
      await expect(
        main(['--resume', '410'], { env: {}, platform: 'linux', readTaskHold: held, resumeDeps })
      ).rejects.toThrow(refusal)
      expect(used).toBe(0)
      expect(readdirSync(runtimeDir)).toEqual([])
    })
  })

  test("hold label: after a failed first read the run's own read ends it, and it is not started again", async () => {
    const failure = await start(true).then(
      () => null,
      (error: Error) => error
    )
    expect(failure?.message).toMatch(refusal)
    const code = engineRejectionExitCode(failure, { [ENGINE_STARTUP_RATE_LIMIT_ENV]: '76' })
    expect(childCrashed({ code, signal: null })).toBe(false)
  })

  test('hold label: a replacement process of a going run is not stopped by the label', async () => {
    expect((await start(false)).branch).toBe('task/issue-7')
  })
})

describe('the end of a supervised run and its worktree', () => {
  const args = (task: number): EngineArgs => ({ task, agent: 'codex', dryRun: false, flow: 'v2' })
  type Removal = Awaited<ReturnType<typeof liveRemoveWorktree>>
  const removal = (outcome: Removal['outcome'], reason: string): Removal => ({
    outcome,
    folder: 'worktree .worktrees/task/issue-7',
    reason
  })

  /** A runtime folder and a child script that records its pid, runs `body` and exits. */
  function exiting(body = 'process.exit(0)') {
    const dir = fixtureDir('end-of-run-')
    const script = join(dir, 'child.ts')
    const pidFile = join(dir, 'pid')
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid))\n${body}\n`
    )
    const childPid = () => Number(readFileSync(pidFile, 'utf8'))
    const worktreeLines = () => {
      const path = loopLogPathFor(null, 7, dir)
      if (!existsSync(path)) return []
      return readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line.includes('worktree'))
    }
    return { dir, script, childPid, worktreeLines }
  }

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  for (const [name, opts, code] of [
    ['a start', {}, 0],
    ['a resume', { resumeBy: 'driver' }, 0],
    ['a child that ended with code 2', {}, 2]
  ] as const) {
    test(`a run that ends removes its finished worktree: ${name}`, async () => {
      const run = exiting(`process.exit(${code})`)
      // A source checkout, so the supervisor takes the driver reservation it has to release first.
      const remote = fixtureDir('end-remote-')
      const checkout = fixtureDir('end-checkout-')
      const file = 'harness/processes/vinaya-strict/bin/run-engine.ts'
      const git = (cwd: string, ...rest: string[]) => execFileSync('git', rest, { cwd, stdio: 'pipe' })
      git(remote, 'init', '-q', '-b', 'stable')
      mkdirSync(dirname(join(remote, file)), { recursive: true })
      writeFileSync(join(remote, file), `import ${JSON.stringify(run.script)}\n`)
      git(remote, 'add', '.')
      git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-q', '-m', 'fixture')
      git(checkout, 'clone', '-q', remote, '.')
      const calls: unknown[] = []
      const exit = await superviseLive(args(7), run.dir, {
        ...opts,
        scriptPath: join(checkout, file),
        source: { root: checkout, origin: remote },
        removeWorktree: async (task, runtimeDir) => {
          calls.push({
            task,
            runtimeDir,
            childAlive: alive(run.childPid()),
            lock: readDriverLock(run.dir, 7)
          })
          return removal('removed', 'PR #9 is merged')
        }
      })
      expect(exit).toBe(code)
      expect(calls).toEqual([{ task: 7, runtimeDir: run.dir, childAlive: false, lock: null }])
    }, 60_000)
  }

  for (const [outcome, said, reason] of [
    ['removed', 'Removed worktree', 'PR #9 is merged'],
    ['kept', 'Kept worktree', 'it has uncommitted changes'],
    ['failed', 'Could not remove worktree', 'disk busy']
  ] as const) {
    test(`the driver log says what became of the worktree: ${outcome}`, async () => {
      const run = exiting()
      await superviseLive(args(7), run.dir, {
        scriptPath: run.script,
        removeWorktree: async () => removal(outcome, reason)
      })
      expect(run.worktreeLines()).toHaveLength(1)
      expect(run.worktreeLines()[0]).toContain(said)
      expect(run.worktreeLines()[0]).toContain(reason)
    })
  }

  test('a removal that throws never changes how the run ended', async () => {
    const run = exiting('process.exit(2)')
    const exit = await superviseLive(args(7), run.dir, {
      scriptPath: run.script,
      removeWorktree: () => {
        throw new Error('disk busy')
      }
    })
    expect(exit).toBe(2)
    expect(run.worktreeLines()).toHaveLength(1)
    expect(run.worktreeLines()[0]).toContain('disk busy')
  })

  test('a removal that never answers is left after two minutes and never changes how the run ended', async () => {
    const run = exiting()
    const limits: number[] = []
    let stopped = 0
    const exit = await superviseLive(args(7), run.dir, {
      scriptPath: run.script,
      removeWorktree: () => new Promise<never>(() => {}),
      removalTimer: (expire, ms) => {
        limits.push(ms)
        queueMicrotask(expire)
        return () => {
          stopped += 1
        }
      }
    })
    expect(exit).toBe(0)
    expect(limits).toEqual([120_000])
    expect(stopped).toBe(1)
    expect(run.worktreeLines()).toHaveLength(1)
    expect(run.worktreeLines()[0]).toContain('no answer within two minutes')
  })

  for (const [name, body] of [
    ['the supervisor', "process.kill(process.ppid, 'SIGTERM')\nsetInterval(() => {}, 1000)"],
    ['the child alone', 'process.exit(143)']
  ] as const) {
    test(`a run removes nothing after a signal to ${name}`, async () => {
      const run = exiting(body)
      // A held pause: the child holding it, stopped by a signal, ends the run and is not restarted.
      writePauseState(run.dir, {
        task: 7,
        round: 1,
        head: 'abc',
        branch: 'task/issue-7',
        prNumber: 70,
        reason: 'escalation',
        agent: 'codex',
        escalationId: 'esc-end'
      } as never)
      let calls = 0
      const exit = await superviseLive(args(7), run.dir, {
        scriptPath: run.script,
        removeWorktree: async () => {
          calls += 1
          return removal('removed', 'PR #9 is merged')
        }
      })
      expect(exit).toBe(143)
      expect(calls).toBe(0)
      expect(run.worktreeLines()).toEqual([])
    })
  }

  test('a run that ends removes its finished worktree: a cancel that ends it with code 130 and no signal', async () => {
    const run = exiting(`process.exit(${ENGINE_STARTUP_RATE_LIMIT_EXIT})`)
    const saved = process.env.VINAYA_RUNTIME_DIR
    useRuntimeDir(run.dir)
    let calls = 0
    try {
      const { escalationId } = writeEscalationRecord({
        task: 7,
        round: 1,
        head: 'abc',
        branch: 'task/issue-7',
        pr: 70,
        runId: 'run-end',
        agent: 'codex',
        reason: 'escalation',
        briefHash: 'deadbeef',
        objectivesVersion: null,
        rulingOrdinal: 0,
        policyDigest: 'policy'
      })
      await resolveEscalation(7, escalationId, 70, 'cancel', 'principal', '70-1')
      writePauseState(run.dir, {
        task: 7,
        round: 1,
        head: 'abc',
        branch: 'task/issue-7',
        prNumber: 70,
        reason: 'escalation',
        agent: 'codex',
        escalationId
      } as never)
      const exit = await superviseLive(args(7), run.dir, {
        scriptPath: run.script,
        removeWorktree: async () => {
          calls += 1
          return removal('removed', 'PR #70 is closed')
        }
      })
      expect(exit).toBe(130)
    } finally {
      if (saved === undefined) delete process.env.VINAYA_RUNTIME_DIR
      else process.env.VINAYA_RUNTIME_DIR = saved
      useRuntimeDir(null)
    }
    expect(calls).toBe(1)
  })

  test("the runner's entry hands in the removal for a start and for a resume of flow version 2", async () => {
    const runtimeDir = join(fixtureDir('end-entry-'), 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    const saved = new Map(['VINAYA_RUNTIME_DIR', ENGINE_CHILD_ENV].map((key) => [key, process.env[key]]))
    process.env.VINAYA_RUNTIME_DIR = runtimeDir
    delete process.env[ENGINE_CHILD_ENV]
    const handed: unknown[] = []
    const host = {
      env: {},
      platform: 'linux',
      readTaskHold: () => null,
      resumeDeps: {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        fetchPrBody: () => 'Closes #7',
        taskFromPrBody: () => 7,
        removedRunnerRefusal: () => null,
        liveDriver: () => null,
        readPauseState: () =>
          ({ task: 7, prNumber: 410, agent: 'codex', escalationId: 'esc', round: 1, head: 'abc' }) as never,
        readResolution: () => ({ decision: 'resume', authenticatedBy: 'driver-self' }) as never
      },
      supervise: async (...[, , opts]: Parameters<typeof superviseLive>) => {
        handed.push(opts?.removeWorktree)
        return 0
      }
    }
    try {
      expect(await main(['--task', '7', '--agent', 'codex', '--flow', 'v2'], host)).toBe(0)
      expect(await main(['--resume', '410', '--flow', 'v2'], host)).toBe(0)
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    expect(handed).toEqual([liveRemoveWorktree, liveRemoveWorktree])
  })

  test("without what the runner's entry hands in the removal is not run and no code host is reached", async () => {
    const run = exiting()
    const calls = await ghCallsDuring(async () => {
      expect(await superviseLive(args(7), run.dir, { scriptPath: run.script })).toBe(0)
    })
    expect(calls).toBe('')
    expect(run.worktreeLines()).toEqual([])
  })
})

describe('a start by hand waits for room', () => {
  const GB = 1_000_000_000
  const GIB = 1024 ** 3
  const START = ['--task', '7', '--agent', 'codex', '--flow', 'v2']
  const RESUME = ['--resume', '410', '--flow', 'v2']

  async function world(run: (w: ReturnType<typeof roomWorld>) => Promise<void>): Promise<void> {
    const runtimeDir = join(fixtureDir('room-start-'), 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    const keys = ['VINAYA_RUNTIME_DIR', ENGINE_CHILD_ENV]
    const saved = new Map(keys.map((key) => [key, process.env[key]]))
    process.env.VINAYA_RUNTIME_DIR = runtimeDir
    delete process.env[ENGINE_CHILD_ENV]
    try {
      await run(roomWorld(runtimeDir))
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }

  function roomWorld(runtimeDir: string) {
    const w = {
      runtimeDir,
      disk: 100 * GB,
      memory: (30 * GIB) as number | null,
      clock: Date.parse('2026-12-20T10:00:00.000Z'),
      asked: 0,
      sleeps: 0,
      children: 0,
      used: 0,
      said: [] as string[],
      held: false,
      onSleep: (): void => {
        w.disk = 100 * GB
        w.memory = 30 * GIB
      },
      stop: (): void => {},
      host: undefined as unknown as EngineHost,
      driverLog: (): string[] => {
        const path = loopLogPathFor(null, 7, runtimeDir)
        return existsSync(path)
          ? readFileSync(path, 'utf8')
              .split('\n')
              .filter((line) => /room|could not read/.test(line))
          : []
      }
    }
    w.host = {
      env: {},
      platform: 'linux',
      readTaskHold: () => (w.held ? { kind: 'held', setBy: 'ada', setAt: '2026-12-20T10:00:00Z' } : null),
      resumeDeps: {
        ...liveResumeDeps,
        fetchRulingKind: () => 'continue' as const,
        fenceCancelledEffects: () => [],
        fetchPrBody: () => 'Closes #7',
        taskFromPrBody: () => 7,
        removedRunnerRefusal: () => null,
        liveDriver: () => null,
        readPauseState: () =>
          ({
            task: 7,
            prNumber: 410,
            agent: 'codex',
            escalationId: 'esc',
            round: 1,
            head: 'abc',
            reason: 'escalation'
          }) as never,
        readResolution: () => null,
        readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
        fetchRulings: () => ['resume'],
        fetchNewestRulingOrdinal: () => 1,
        fetchNewestRulingAuthor: () => 'ada',
        fetchRulingOrdinalsAround: () => ({ atPause: 0, newest: 1 }),
        askPersonAgain: () => {},
        askAboutUnretriedPause: () => {},
        resolveEscalation: () => {
          w.used += 1
          return undefined as never
        }
      },
      supervise: async () => {
        w.children += 1
        return 0
      },
      room: {
        say: (line) => w.said.push(line),
        now: () => w.clock,
        onStop: (stop) => {
          w.stop = stop
          return () => {}
        },
        readers: () => {
          w.asked += 1
          return {
            disk: () => ({ free: { bytes: w.disk, folder: '/repo' }, unread: [] }),
            memory: async () => ({ availableBytes: w.memory, totalBytes: 36 * GIB })
          }
        },
        sleep: async (ms) => {
          w.clock += ms
          w.sleeps += 1
          w.onSleep()
        }
      }
    }
    return w
  }

  for (const [name, argv] of [
    ['a start', START],
    ['a resume', RESUME]
  ] as const) {
    for (const short of ['disk', 'memory'] as const) {
      test(`${name} waits with too little ${short}, starts no child meanwhile, and starts one once there is room`, async () => {
        await world(async (w) => {
          if (short === 'disk') w.disk = GB
          else w.memory = GIB
          const meanwhile: unknown[] = []
          const giveRoom = w.onSleep
          w.onSleep = () => {
            meanwhile.push([w.children, w.used, readDriverLock(w.runtimeDir, 7)])
            giveRoom()
          }
          expect(await main(argv, w.host)).toBe(0)
          expect(meanwhile).toEqual([[0, 0, null]])
          expect(w.children).toBe(1)
          const amounts =
            short === 'disk'
              ? 'disk space: 1 GB available at /repo, 5 GB needed'
              : 'memory: 1 GB available, 6.1 GB needed'
          for (const lines of [w.said, w.driverLog()]) {
            expect(lines).toHaveLength(2)
            expect(lines[0]).toContain(`task 7 waits for room before it starts: ${amounts}`)
            expect(lines[1]).toContain('task 7 goes on: there is room to start it')
          }
        })
      })
    }
  }

  test('a wait of three hours goes on', async () => {
    await world(async (w) => {
      w.disk = GB
      w.onSleep = () => {
        if (w.sleeps === 360) w.disk = 100 * GB
      }
      expect(await main(START, w.host)).toBe(0)
      expect(w.sleeps).toBe(360)
      expect(w.children).toBe(1)
      expect(w.said).toHaveLength(2)
    })
  })

  test('a stopped wait leaves no ruling used and no reservation, and the same start and resume then work', async () => {
    await world(async (w) => {
      for (const argv of [RESUME, START]) {
        w.disk = GB
        w.onSleep = () => w.stop()
        await expect(main(argv, w.host)).rejects.toThrow(/the wait of task 7 for room was stopped/)
        expect([w.children, w.used, readDriverLock(w.runtimeDir, 7)]).toEqual([0, 0, null])
        expect(existsSync(runWaitPath(w.runtimeDir, 7))).toBe(false)
      }
      w.disk = 100 * GB
      expect(await main(RESUME, w.host)).toBe(0)
      expect(await main(START, w.host)).toBe(0)
      expect([w.children, w.used]).toEqual([2, 1])
    })
  })

  test('a second start or resume while one waits is refused, naming the waiting process', async () => {
    await world(async (w) => {
      w.memory = GIB
      const refusals: string[] = []
      const giveRoom = w.onSleep
      w.onSleep = () => {
        const record = JSON.parse(readFileSync(runWaitPath(w.runtimeDir, 7), 'utf8')) as Record<string, unknown>
        // The same record as another process's: this test process stands in for it under its parent's number.
        writeFileSync(
          runWaitPath(w.runtimeDir, 7),
          JSON.stringify({ ...record, pid: process.ppid, childStartedAt: null, childCommand: null })
        )
        giveRoom()
      }
      const gate = w.host.room as RoomGate
      const sleep = gate.sleep as (ms: number) => Promise<void>
      gate.sleep = async (ms) => {
        await sleep(ms)
        for (const argv of [START, RESUME]) {
          refusals.push(
            await main(argv, w.host).then(
              () => '',
              (error: Error) => error.message
            )
          )
        }
      }
      await main(START, w.host)
      expect(refusals).toHaveLength(2)
      for (const refusal of refusals) expect(refusal).toContain(`already waits for room (process ${process.ppid})`)
      expect(w.used).toBe(0)
      expect(w.children).toBe(1)
    })
  })

  for (const [name, argv] of [
    ['start', START],
    ['resume', RESUME]
  ] as const) {
    test(`a pause of the computer set during a waiting ${name} refuses it once there is room`, async () => {
      await world(async (w) => {
        w.disk = GB
        const giveRoom = w.onSleep
        w.onSleep = () => {
          writeHostPause(dirname(w.runtimeDir), { pausedBy: 'ada', pausedAt: '2026-12-20T10:00:00.000Z' })
          giveRoom()
        }
        await expect(main(argv, w.host)).rejects.toThrow(/this computer is paused by ada/)
        expect([w.children, w.used]).toEqual([0, 0])
      })
    })

    test(`a block set on the task during a waiting ${name} refuses it once there is room`, async () => {
      await world(async (w) => {
        w.disk = GB
        const giveRoom = w.onSleep
        w.onSleep = () => {
          w.held = true
          giveRoom()
        }
        await expect(main(argv, w.host)).rejects.toThrow(/carries the label `vinaya\/blocked`/)
        expect([w.children, w.used]).toEqual([0, 0])
      })
    })
  }

  test('a replaced child, a dry run and a shadow run do not ask', async () => {
    await world(async (w) => {
      w.disk = GB
      expect(await main(['--task', '7', '--agent', 'codex', '--dry-run'], w.host)).toBe(0)
      await expect(main([...START, '--shadow', w.runtimeDir], w.host)).rejects.toThrow()
      process.env[ENGINE_CHILD_ENV] = '1'
      process.env.VINAYA_ENGINE_REPLACEMENT = '1'
      try {
        await expect(main(START, w.host)).rejects.toThrow(/no live supervisor reservation/)
      } finally {
        delete process.env.VINAYA_ENGINE_REPLACEMENT
      }
      expect([w.asked, w.sleeps]).toEqual([0, 0])
    })
  })

  test('an amount that cannot be read starts the run and logs one line', async () => {
    await world(async (w) => {
      w.memory = null
      expect(await main(START, w.host)).toBe(0)
      expect(w.children).toBe(1)
      expect(w.said).toEqual(['run-engine: could not read the available memory; starts go on without that reading'])
      expect(w.driverLog()).toHaveLength(1)
    })
  })

  test("the runner's real entry hands the readers over", () => {
    const readers = liveEngineHost().room?.readers(['.'])
    expect(typeof readers?.disk).toBe('function')
    expect(typeof readers?.memory).toBe('function')
    const source = readFileSync(join(import.meta.dir, '../bin/run-engine.ts'), 'utf8')
    expect(source).toContain('main(process.argv.slice(2), liveEngineHost())')
  })
})

// --- the next investigation a run starts when it stops working ---------------

const AUTOMATIC = { agent: 'claude', model: 'a-model', merges: 1, minutes: 10, perDay: 1 }
const configFile = (config: unknown) => () => Buffer.from(JSON.stringify(config)).toString('base64')
const SETTING_ON = configFile({ council: { automatic: AUTOMATIC } })
/** What makes the runner a supervised child of a source checkout, whose entry is the target repository's own. */
const SOURCE_CHILD = { [ENGINE_CHILD_ENV]: '1', VINAYA_ENGINE_SOURCE_LOCK: 'token' }

const investigationLines = (runtimeDir: string): string[] =>
  readFileSync(loopLogPathFor(null, 7, runtimeDir), 'utf8')
    .split('\n')
    .filter((line) => line.includes('next investigation'))

/** A repository folder whose CLI entry is the given script, so no test starts a real agent. */
function repositoryWithEntry(script: string): string {
  const root = realpathSync(fixtureDir('next-investigation-repo-'))
  mkdirSync(join(root, 'apps', 'cli', 'src'), { recursive: true })
  writeFileSync(join(root, 'apps', 'cli', 'src', 'index.ts'), script)
  return root
}

async function until<T>(read: () => T | undefined): Promise<T> {
  for (let tries = 0; tries < 200; tries += 1) {
    const value = read()
    if (value !== undefined) return value
    await Bun.sleep(50)
  }
  throw new Error('nothing arrived within ten seconds')
}

const written = (path: string): string | undefined => {
  if (!existsSync(path)) return undefined
  const text = readFileSync(path, 'utf8')
  return text.endsWith('\n') ? text : undefined
}

describe('a run starts the next investigation', () => {
  test('once, as it ends without a merge', async () => {
    const { options } = stubRun({ haltAt: 'validate-developer-output' })
    let asked = 0
    const result = await runEngine({
      ...options,
      nextInvestigation: () => {
        asked += 1
        return { kind: 'started' }
      }
    })
    expect(result.exitCode).toBe(2)
    expect(asked).toBe(1)
    expect(investigationLines(options.runtimeDir)).toHaveLength(1)
  })

  test('once as it begins to wait on a pause, and once more as it ends', async () => {
    const { options } = stubRun({ haltAt: 'validate-developer-output' })
    let asked = 0
    let askedWhenTheWatchRead = -1
    options.lifecycle = {
      watch: {
        deps: {
          ...liveResumeDeps,
          fetchRulingKind: () => 'continue' as const,
          fenceCancelledEffects: () => [],
          readPauseState: () => {
            askedWhenTheWatchRead = asked
            throw new Error('the watch ends here')
          },
          askAboutUnretriedPause: () => {}
        },
        pollMs: 1,
        sleep: async () => {}
      }
    }
    options.nextInvestigation = () => {
      asked += 1
      return { kind: 'started' }
    }
    await runEngine(options)
    expect(askedWhenTheWatchRead).toBe(1)
    expect(asked).toBe(2)
  })

  test('detached, in the repository folder, without the marks of an Engine child or the run’s identifiers', async () => {
    const repo = repositoryWithEntry(
      [
        "const { writeFileSync } = require('node:fs')",
        'await Bun.sleep(500)',
        'const names = Object.keys(process.env).filter((name) => name.startsWith("VINAYA_")).sort()',
        'writeFileSync("started.json", JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2), names }) + "\\n")',
        'console.log("what the command prints")'
      ].join('\n')
    )
    const runtimeDir = fixtureDir('next-investigation-runtime-')
    const marks = {
      ...SOURCE_CHILD,
      VINAYA_ENGINE_SOURCE_SUPERVISOR: '1',
      VINAYA_DRIVER_PID: '1',
      VINAYA_ROLE: 'developer',
      VINAYA_TASK: '7',
      VINAYA_RUN_ID: 'this-run',
      VINAYA_RUN: 'this-loop',
      VINAYA_CLI_ENTRY: '/replaced/copy/index.ts',
      VINAYA_RUNTIME_DIR: runtimeDir
    }
    // A process of its own starts the command and exits at once: the command has to outlive it.
    const starter = join(fixtureDir('next-investigation-starter-'), 'starter.ts')
    const input = { repoRoot: repo, runtimeDir, repository: 'owner/repo' }
    writeFileSync(
      starter,
      [
        `import { liveNextInvestigation } from ${JSON.stringify(join(import.meta.dir, '../bin/run-engine.ts'))}`,
        `const start = liveNextInvestigation({ ...${JSON.stringify(input)}, fetchConfig: () => ${JSON.stringify(SETTING_ON())} })`,
        'process.stdout.write(start().kind)',
        'process.exit(0)'
      ].join('\n')
    )
    const parent = Bun.spawnSync([process.execPath, starter], {
      cwd: join(import.meta.dir, '../../../..'),
      env: { ...process.env, ...marks }
    })
    expect(parent.stdout.toString()).toBe('started')
    expect(existsSync(join(repo, 'started.json'))).toBe(false)
    const started = JSON.parse(await until(() => written(join(repo, 'started.json'))))
    expect(started.cwd).toBe(repo)
    expect(started.argv).toEqual(['council', 'next'])
    expect(started.names).toContain('VINAYA_RUNTIME_DIR')
    for (const name of Object.keys(marks).filter((name) => name !== 'VINAYA_RUNTIME_DIR'))
      expect(started.names, name).not.toContain(name)
    expect(await until(() => written(join(runtimeDir, NEXT_INVESTIGATION_OUTPUT)))).toBe('what the command prints\n')
  }, 30_000)

  test('from the checkout or package it was started from, never from a replaced copy of the source', () => {
    const repo = repositoryWithEntry('')
    const copy = '/replaced/copy/apps/cli/src/index.ts'
    const spawned: string[][] = []
    const startWith = (env: NodeJS.ProcessEnv) =>
      liveNextInvestigation({
        repoRoot: repo,
        runtimeDir: fixtureDir('next-investigation-runtime-'),
        repository: 'owner/repo',
        fetchConfig: SETTING_ON,
        env,
        spawn: ((_command: string, args: string[]) => {
          spawned.push(args)
          return { pid: 1, on: () => {}, unref: () => {} }
        }) as never
      })()
    startWith({ ...SOURCE_CHILD, VINAYA_CLI_ENTRY: copy })
    startWith({ VINAYA_CLI_ENTRY: copy })
    expect(spawned.map((args) => args[0])).toEqual([join(repo, 'apps', 'cli', 'src', 'index.ts'), cliEntryFor()])
    expect(nextInvestigationEntry(repo, { [ENGINE_CHILD_ENV]: '1' })).toBe(cliEntryFor())
  })

  test('in the live run, which is wired to the real start', () => {
    const source = readFileSync(join(import.meta.dir, '../bin/run-engine.ts'), 'utf8')
    const live = source.slice(
      source.indexOf('async function runLive('),
      source.indexOf('interface ShadowEngineRunOptions')
    )
    expect(live).toContain('nextInvestigation: liveNextInvestigation({ repoRoot, runtimeDir, repository })')
  })
})

describe('the next investigation never disturbs the run', () => {
  /** A paused run with `start` as its next investigation, beside the same run with none. */
  async function besideNone(start: () => NextInvestigationStart) {
    const without = stubRun({ haltAt: 'validate-developer-output' })
    const withIt = stubRun({ haltAt: 'validate-developer-output' })
    const end = async (options: EngineRunOptions) => {
      const result = await runEngine(options)
      const { outcome, pauseReason } = readTrace(result.tracePath)
      return { exitCode: result.exitCode, outcome, pauseReason }
    }
    const expected = await end(without.options)
    expect(await end({ ...withIt.options, nextInvestigation: start })).toEqual(expected)
    return investigationLines(withIt.runtimeDir)
  }

  const liveStart = (script: string, pids: number[] = []) =>
    liveNextInvestigation({
      repoRoot: repositoryWithEntry(script),
      runtimeDir: fixtureDir('next-investigation-runtime-'),
      repository: 'owner/repo',
      fetchConfig: SETTING_ON,
      env: { ...process.env, ...SOURCE_CHILD },
      spawn: ((command: string, args: string[], options: object) => {
        const child = spawn(command, args, options)
        if (child.pid !== undefined) pids.push(child.pid)
        return child
      }) as never
    })

  test('when the start throws', async () => {
    const lines = await besideNone(() => {
      throw new Error('no start')
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('could not be started: no start')
  })

  test('when the system starts no process', async () => {
    const lines = await besideNone(
      liveNextInvestigation({
        repoRoot: repositoryWithEntry(''),
        runtimeDir: fixtureDir('next-investigation-runtime-'),
        repository: 'owner/repo',
        fetchConfig: SETTING_ON,
        spawn: (() => {
          const child = new EventEmitter()
          queueMicrotask(() => child.emit('error', new Error('spawn ENOENT')))
          return Object.assign(child, { pid: undefined, unref: () => {} })
        }) as never
      })
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('could not be started')
  })

  test('when the command ends with an error', async () => {
    const lines = await besideNone(liveStart('process.exit(1)\n'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('Started the next investigation')
  })

  test('when the command never ends', async () => {
    const pids: number[] = []
    try {
      const lines = await besideNone(liveStart('await Bun.sleep(600_000)\n', pids))
      expect(lines).toHaveLength(1)
      expect(pids).toHaveLength(1)
      // Still running after the run has ended.
      expect(() => process.kill(pids[0] as number, 0)).not.toThrow()
    } finally {
      for (const pid of pids) process.kill(pid, 'SIGKILL')
    }
  }, 30_000)
})

describe('no next investigation', () => {
  /** A paused run whose live start reads this configuration; returns the processes started and the log's lines. */
  async function startedUnder(input: { repository?: string | null; fetchConfig?: () => string }) {
    const { options, runtimeDir } = stubRun({ haltAt: 'validate-developer-output' })
    let spawned = 0
    options.nextInvestigation = liveNextInvestigation({
      repoRoot: repositoryWithEntry(''),
      runtimeDir,
      repository: input.repository === undefined ? 'owner/repo' : input.repository,
      ...(input.fetchConfig ? { fetchConfig: input.fetchConfig } : {}),
      spawn: (() => {
        spawned += 1
        return { pid: 1, on: () => {}, unref: () => {} }
      }) as never
    })
    expect((await runEngine(options)).exitCode).toBe(2)
    return { spawned, lines: investigationLines(runtimeDir) }
  }
  const nothing = { spawned: 0, lines: [] as string[] }

  test('with the setting off', async () => {
    expect(await startedUnder({ fetchConfig: configFile({ council: { maxRuns: 3 } }) })).toEqual(nothing)
    expect(await startedUnder({ fetchConfig: configFile({}) })).toEqual(nothing)
  })

  test('with the default branch unreadable', async () => {
    const failing = () => {
      throw new Error('the code host did not answer')
    }
    expect(await startedUnder({ fetchConfig: failing })).toEqual(nothing)
    expect(await startedUnder({ repository: null })).toEqual(nothing)
    expect(await startedUnder({ fetchConfig: configFile({ council: { automatic: {} } }) })).toEqual(nothing)
  })

  test('for an evaluation trial', async () => {
    const { options } = stubRun({ haltAt: 'validate-developer-output' })
    const programs = fixtureDir('trial-programs-')
    for (const name of ['bun', 'node']) writeFileSync(join(programs, name), 'x\n')
    let asked = 0
    await runEngine({
      ...options,
      trial: {
        start: {
          deniedRoots: { shell: ['/nowhere'], fileTools: ['/nowhere'] },
          programs: { bun: join(programs, 'bun'), node: realpathSync(Bun.which('node') as string) },
          path: '/usr/bin:/bin'
        },
        repository: 'owner/repo',
        issue: { number: 7, title: 'A trial task', body: 'Do it.', labels: [], state: 'OPEN' }
      },
      nextInvestigation: () => {
        asked += 1
        return { kind: 'started' }
      }
    })
    expect(asked).toBe(0)
  })

  test('for a shadow run', async () => {
    const shadow = fixtureDir('next-shadow-')
    const { options } = stubRun({ runtimeDir: shadow, haltAt: 'validate-developer-output' })
    let asked = 0
    await runShadowEngine({
      ...options,
      taskInput: { ...options.taskInput, bound: {} } as TaskInput,
      liveRuntimeDir: fixtureDir('next-live-'),
      startHost: async () => ({ close: async () => {} }),
      nextInvestigation: () => {
        asked += 1
        return { kind: 'started' }
      }
    })
    expect(asked).toBe(0)
  })
})

const ADVISOR = { agent: 'claude', model: 'a-model', checkerModel: 'b-model', perDay: 1 }
const ADVISOR_ON = configFile({ council: { advisor: ADVISOR } })

const advisorLines = (runtimeDir: string): string[] =>
  readFileSync(loopLogPathFor(null, 7, runtimeDir), 'utf8')
    .split('\n')
    .filter((line) => line.includes('the Advisor') || line.includes('The Advisor'))

describe('a waiting run asks the Advisor', () => {
  const savedCodexHome = process.env.CODEX_HOME
  beforeAll(() => {
    const home = fixtureDir('advisor-codex-home-')
    writeFileSync(join(home, 'auth.json'), '{}\n')
    process.env.CODEX_HOME = home
  })
  afterAll(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = savedCodexHome
  })

  /** A run that halts on a pause; with `question` it holds the Developer's accepted one. `waits` watches the pause. */
  function paused(agent: 'claude' | 'codex', over: { question?: boolean; waits?: boolean } = {}) {
    const run = stubRun({ haltAt: 'validate-developer-output' })
    run.options.args = { task: 7, agent, dryRun: false }
    const held = { task: 7, round: 1, head: 'abc', escalationId: 'esc-asked' }
    writePauseState(run.runtimeDir, {
      ...held,
      branch: 'task/issue-7',
      prNumber: null,
      reason: 'escalation',
      agent,
      pausedAt: '2026-12-30T00:00:00.000Z',
      ...(over.question === false
        ? {}
        : {
            acceptedResult: {
              status: 'needs_ruling' as const,
              ...held,
              question: 'q',
              decisions: ['amend_brief'],
              summary: 's'
            }
          })
    })
    const seen = { asked: 0, askedWhenTheWaitBegan: -1 }
    run.options.advisor = () => {
      seen.asked += 1
      return { kind: 'started' }
    }
    if (over.waits !== false)
      run.options.lifecycle = {
        watch: {
          deps: {
            ...liveResumeDeps,
            fetchRulingKind: () => 'continue' as const,
            fenceCancelledEffects: () => [],
            readPauseState: () => {
              seen.askedWhenTheWaitBegan = seen.asked
              throw new Error('the watch ends here')
            },
            askAboutUnretriedPause: () => {}
          },
          pollMs: 1,
          sleep: async () => {}
        }
      }
    return { ...run, seen }
  }

  for (const agent of ['claude', 'codex'] as const) {
    test(`once, before the wait begins, on a pause that holds an accepted question (${agent})`, async () => {
      const run = paused(agent)
      await runEngine(run.options)
      expect(run.seen).toEqual({ asked: 1, askedWhenTheWaitBegan: 1 })
      expect(advisorLines(run.runtimeDir)).toEqual([
        expect.stringContaining('Started the Advisor; its output is in council-advise.log.')
      ])
    })

    test(`never for a pause of another kind, nor for a run that ends (${agent})`, async () => {
      const other = paused(agent, { question: false })
      await runEngine(other.options)
      expect(other.seen).toEqual({ asked: 0, askedWhenTheWaitBegan: 0 })

      const ending = paused(agent, { waits: false })
      await runEngine(ending.options)
      expect(ending.seen.asked).toBe(0)
    })

    test(`never for an evaluation trial or a shadow run (${agent})`, async () => {
      const trial = paused(agent)
      const programs = fixtureDir('advisor-trial-programs-')
      for (const name of ['bun', 'node']) writeFileSync(join(programs, name), 'x\n')
      await runEngine({
        ...trial.options,
        trial: {
          start: {
            deniedRoots: { shell: ['/nowhere'], fileTools: ['/nowhere'] },
            programs: { bun: join(programs, 'bun'), node: realpathSync(Bun.which('node') as string) },
            path: '/usr/bin:/bin'
          },
          repository: 'owner/repo',
          issue: { number: 7, title: 'A trial task', body: 'Do it.', labels: [], state: 'OPEN' }
        }
      })
      expect(trial.seen.asked).toBe(0)

      const shadow = paused(agent)
      await runShadowEngine({
        ...shadow.options,
        taskInput: { ...shadow.options.taskInput, bound: {} } as TaskInput,
        liveRuntimeDir: fixtureDir('advisor-live-'),
        startHost: async () => ({ close: async () => {} })
      })
      expect(shadow.seen.asked).toBe(0)
    })

    test(`and ends the same when the start throws (${agent})`, async () => {
      const end = async (run: ReturnType<typeof paused>) => {
        const result = await runEngine(run.options)
        const { outcome, pauseReason } = readTrace(result.tracePath)
        return { exitCode: result.exitCode, outcome, pauseReason }
      }
      const without = paused(agent)
      without.options.advisor = undefined
      const failing = paused(agent)
      failing.options.advisor = () => {
        throw new Error('no start')
      }
      expect(await end(failing)).toEqual(await end(without))
      expect(failing.seen.askedWhenTheWaitBegan).toBe(0)
      expect(advisorLines(failing.runtimeDir)).toEqual([
        expect.stringContaining('The Advisor could not be started: no start')
      ])
    })
  }

  test('as `council advise` for the task, detached, in the repository folder, without the marks of a run', async () => {
    const repo = repositoryWithEntry(
      [
        "const { writeFileSync } = require('node:fs')",
        'await Bun.sleep(500)',
        'const names = Object.keys(process.env).filter((name) => name.startsWith("VINAYA_")).sort()',
        'writeFileSync("started.json", JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2), names }) + "\\n")',
        'console.log("what the command prints")'
      ].join('\n')
    )
    const runtimeDir = fixtureDir('advisor-runtime-')
    const marks = { ...SOURCE_CHILD, VINAYA_DRIVER_PID: '1', VINAYA_ROLE: 'developer', VINAYA_TASK: '7' }
    const input = { repoRoot: repo, runtimeDir, repository: 'owner/repo', task: 7 }
    expect(liveAdvisor({ ...input, fetchConfig: ADVISOR_ON, env: { ...process.env, ...marks } })()).toEqual({
      kind: 'started'
    })
    expect(existsSync(join(repo, 'started.json'))).toBe(false)
    const started = JSON.parse(await until(() => written(join(repo, 'started.json'))))
    expect(started.cwd).toBe(repo)
    expect(started.argv).toEqual(['council', 'advise', '7'])
    for (const name of Object.keys(marks)) expect(started.names, name).not.toContain(name)
    expect(await until(() => written(join(runtimeDir, ADVISOR_OUTPUT)))).toBe('what the command prints\n')
  }, 30_000)

  test('only with `council.advisor` set on the default branch', () => {
    const start = (fetchConfig: () => string) =>
      liveAdvisor({
        repoRoot: repositoryWithEntry(''),
        runtimeDir: fixtureDir('advisor-runtime-'),
        repository: 'owner/repo',
        task: 7,
        fetchConfig,
        spawn: (() => {
          throw new Error('nothing is to be started')
        }) as never
      })()
    expect(start(SETTING_ON)).toEqual({ kind: 'off' })
    expect(
      start(() => {
        throw new Error('no answer')
      })
    ).toEqual({ kind: 'off', unreadable: true })
  })

  test('in the live run, which is wired to the real start', () => {
    const source = readFileSync(join(import.meta.dir, '../bin/run-engine.ts'), 'utf8')
    expect(source).toContain('advisor: liveAdvisor({ repoRoot, runtimeDir, repository, task: args.task })')
  })

  /** The real start over `fetchConfig`, and what the run records of the Advisor while it waits. */
  async function recordsOfAWait(
    fetchConfig: () => string,
    over: { spawn?: () => unknown; arrange?: (runtimeDir: string) => void } = {}
  ) {
    const run = paused('claude')
    const written: [string, object, object][] = []
    const write = (what: string) => (record: object, scope: object) => void written.push([what, record, scope])
    run.options.adviceLog = {
      asked: write('asked'),
      notAsked: write('not_asked'),
      answered: write('answered'),
      checked: write('checked'),
      decided: write('decided'),
      runOf: () => 'the-paused-run'
    }
    run.options.advisor = liveAdvisor({
      repoRoot: repositoryWithEntry(''),
      runtimeDir: fixtureDir('advisor-record-'),
      repository: 'owner/repo',
      task: 7,
      fetchConfig,
      spawn: (over.spawn ?? (() => ({ pid: 1, on: () => {}, unref: () => {} }))) as never
    })
    over.arrange?.(run.runtimeDir)
    await runEngine(run.options)
    return written
  }
  const notAsked = (reason: string): [string, object, object][] => [
    ['not_asked', { round: 1, key: 'person:esc-asked', reason }, { task: 7, runId: 'the-paused-run' }]
  ]
  const unread = (): string => {
    throw new Error('no answer')
  }

  test('a run that starts nothing records that the Advisor was not asked, once, with why', async () => {
    expect(await recordsOfAWait(SETTING_ON)).toEqual(notAsked('not_set'))
    expect(await recordsOfAWait(unread)).toEqual(notAsked('setting_unreadable'))
    expect(
      await recordsOfAWait(ADVISOR_ON, {
        spawn: () => {
          throw new Error('the system refuses')
        }
      })
    ).toEqual(notAsked('not_started'))
    expect(await recordsOfAWait(ADVISOR_ON, { spawn: () => ({ on: () => {}, unref: () => {} }) })).toEqual(
      notAsked('not_started')
    )
  }, 30_000)

  test('a run that starts the command records nothing, and neither does one whose question was asked', async () => {
    expect(await recordsOfAWait(ADVISOR_ON)).toEqual([])
    const keptAlready = (runtimeDir: string): void => {
      mkdirSync(join(runtimeDir, 'advisor'), { recursive: true })
      // A file that cannot be read holds the question too.
      writeFileSync(join(runtimeDir, 'advisor', 'esc-asked.json'), 'not json')
    }
    expect(await recordsOfAWait(SETTING_ON, { arrange: keptAlready })).toEqual([])
  }, 30_000)
})

describe('a silent branch head read', () => {
  const HEAD = 'a'.repeat(40)
  const URL_WITH_SECRET = 'https://secret-user:secret-token@github.com/owner/repo.git'
  const dirs: string[] = []
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })

  // A `git` of its own on `PATH`, so the real reader runs a program that stays silent until its limit stops it.
  const fakeGit = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'silent-git-'))
    dirs.push(dir)
    const git = join(dir, 'git')
    writeFileSync(git, `#!/bin/sh\n${body}\n`)
    chmodSync(git, 0o755)
    return { gitDir: join(dir, 'repo.git'), env: { PATH: `${dir}:${process.env.PATH ?? ''}` } }
  }
  const readHead =
    (url: string, git: { gitDir: string; env: NodeJS.ProcessEnv }, timeoutMs: number) => (branch: string) =>
      readPublicationRef(url, branch, git, timeoutMs)
  const thrownBy = (run: () => unknown): Error => {
    try {
      run()
    } catch (err) {
      return err as Error
    }
    throw new Error('the read did not throw')
  }
  const silentEveryTime = () => {
    const waits: number[] = []
    const forge = retryingForge(
      testForge({}),
      (ms) => waits.push(ms),
      readHead(URL_WITH_SECRET, fakeGit('exec sleep 30'), 100)
    )
    return { waits, error: thrownBy(() => forge.resolveHead('task/x')) }
  }

  test('silent once and then answering gives the head after one wait and no stop', () => {
    const waits: number[] = []
    const git = fakeGit(
      `if [ ! -e "$0.asked" ]; then : > "$0.asked"; exec sleep 30; fi\nprintf '${HEAD}\\trefs/heads/task/x\\n'`
    )
    const forge = retryingForge(testForge({}), (ms) => waits.push(ms), readHead(URL_WITH_SECRET, git, 1_500))
    expect(forge.resolveHead('task/x')).toBe(HEAD)
    expect(waits).toEqual([15_000])
  })

  test('silent every time stops after the same number of retries as other reads', () => {
    const { waits, error } = silentEveryTime()
    expect(waits).toEqual([15_000, 30_000, 60_000, 60_000, 60_000, 60_000])
    expect(error.message).toContain(`forge read resolveHead failed after ${ENGINE_FORGE_RETRY_MAX_ATTEMPTS} retries`)
  })

  test('the stop names the lost connection as its cause and spends no automatic restart', () => {
    const { error } = silentEveryTime()
    expect(pauseCauseOf({ error })).toBe('forge-timeout')
    expect(spendsInfrastructureRetry(error)).toBe(false)
  })

  test('the error holds the host and neither the user name nor the token of the address', () => {
    for (const url of [URL_WITH_SECRET, 'secret-user@github.com:owner/repo.git']) {
      const error = thrownBy(() => readPublicationRef(url, 'task/x', fakeGit('exec sleep 30'), 100))
      expect(error).toMatchObject({ code: 'ETIMEDOUT', host: 'github.com' })
      expect(error.message).toContain('github.com')
      expect(Bun.inspect(error)).not.toContain('secret-')
      expect(error.cause).toBeUndefined()
    }
  })

  test('a git that fails before the limit is thrown at once, as before', () => {
    const waits: number[] = []
    const git = fakeGit('echo "fatal: repository not found" >&2; exit 128')
    const forge = retryingForge(testForge({}), (ms) => waits.push(ms), readHead(URL_WITH_SECRET, git, 5_000))
    expect(thrownBy(() => forge.resolveHead('task/x')).message).toContain('fatal: repository not found')
    expect(waits).toEqual([])
  })

  test('a silent read of a local address is thrown at once, as before', () => {
    const waits: number[] = []
    const git = fakeGit('exec sleep 30')
    const forge = retryingForge(testForge({}), (ms) => waits.push(ms), readHead('/srv/github/repo.git', git, 100))
    const error = thrownBy(() => forge.resolveHead('task/x'))
    expect(pauseCauseOf({ error })).toBe('unknown')
    expect(waits).toEqual([])
  })
})

describe('a read that failed at once', () => {
  const stopOf = (failure: string) => {
    const waits: number[] = []
    let thrown = ''
    try {
      retryForgeRead(
        () => {
          throw new Error(failure)
        },
        (ms) => waits.push(ms),
        'resolveHead'
      )
    } catch (err) {
      thrown = (err as Error).message
    }
    return { waits, thrown }
  }

  test('an unknown failure is not called a refusal', () => {
    const { thrown } = stopOf('something broke')
    expect(thrown).toContain('forge read resolveHead failed at once, with no retry')
    expect(thrown).not.toContain('refused')
    expect(thrown).toContain('something broke')
  })

  test('an unauthorized answer stops at once with no wait and shows its own words', () => {
    const { waits, thrown } = stopOf('HTTP 401: Bad credentials')
    expect(waits).toEqual([])
    expect(thrown).toContain('forge read resolveHead failed at once, with no retry')
    expect(thrown).toContain('HTTP 401: Bad credentials')
  })
})

describe("the run's Log id names kept words", () => {
  test('the line of a stop and of a return holds the id that the run’s Log records hold', async () => {
    const { options } = stubRun({ failAt: 'run-live-checks' })
    options.sink.runId = `log-run-${randomUUID()}`
    const sendsBack = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ seq: 1, sendBack: { kind: 'ci-red', detail: 'the lint check-run failed' } })
    })
    await runEngine({ ...options, actions: { ...options.actions, 'vinaya.validate-developer-output': sendsBack } })
    const kept = readRunWords(options.runtimeDir)
    expect(kept.map((words) => words.type).sort()).toEqual(['return', 'stop'])
    expect(new Set(kept.map((words) => words.runId))).toEqual(new Set([options.sink.runId]))
  })
})

describe("the engine's security verdict and the registered secret scan", () => {
  const head = 'a'.repeat(40)
  const inputs = {
    manifest: {
      headSha: head,
      baseSha: 'e'.repeat(40),
      briefHash: 'b'.repeat(64),
      objectivesVersion: 'c'.repeat(64),
      rulingOrdinal: 0,
      policyDigest: 'd'.repeat(64)
    },
    objectives: []
  } as never
  const review = {
    schemaVersion: 1,
    status: 'completed',
    role: 'security-reviewer',
    headSha: head,
    manifestDigest: 'f'.repeat(64),
    summary: 'none found',
    findings: [],
    objectiveResults: []
  } as never
  const inputFor = (registered: boolean, open: boolean, asked: string[]) => {
    const runtimeDir = fixtureDir('engine-scan-registration-')
    return liveTaskInput({ task: 7, agent: 'claude', dryRun: false, flow: 'v2' }, runtimeDir, runtimeDir, 'loop-1', {
      fetchTitle: () => 'A task',
      fetchLabels: () => [],
      policy: () => DEFAULT_REVIEW_POLICY,
      forge: testForge({ findOpenPrForBranch: () => (open ? ({ number: 12 } as never) : null) }),
      secretScanRegistered: () => registered,
      readSecretScan: () => {
        asked.push('scan')
        return { status: 'absent' }
      }
    })
  }

  for (const open of [true, false])
    test(`accepts a clean claim where the check is not registered, ${open ? 'with' : 'without'} an open pull request`, async () => {
      const asked: string[] = []
      const { rendered } = await (await inputFor(false, open, asked)).buildVerdict('security', review, inputs)
      expect(rendered).toContain('SECRETS: none found — no secret scan is registered in this repository')
      expect(rendered).not.toContain('has not run yet')
      expect(asked).toEqual([])
    })

  test('refuses it where the check is registered and the open pull request has no scan', async () => {
    const asked: string[] = []
    const input = await inputFor(true, true, asked)
    await expect(input.buildVerdict('security', review, inputs)).rejects.toThrow(/atta-labs\/secret-scan is absent/)
    expect(asked).toEqual(['scan'])
  })
})

describe('the Developer session of a run moved to the other agent', () => {
  type Vendor = 'claude' | 'codex'
  // A stub login keeps the real Codex launcher from copying an operator's credential into these runs.
  const savedCodexHome = process.env.CODEX_HOME
  beforeAll(() => {
    const home = fixtureDir('moved-codex-home-')
    writeFileSync(join(home, 'auth.json'), '{}\n')
    process.env.CODEX_HOME = home
  })
  afterAll(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = savedCodexHome
  })

  const sessionOf = (agent: Vendor) => `session-of-${agent}`
  const resumeForm = (agent: Vendor) => (agent === 'claude' ? ['-p', '--resume'] : ['exec', 'resume'])

  /** One task run by several legs, each on the agent given, with every Developer launch and its prompt kept. */
  function movedRun() {
    const runtimeDir = fixtureDir('moved-session-')
    const launches: Array<{ args: string[]; prompt: string }> = []
    /** One leg: `revise` has the reviews send the Developer back, and `haltAt` pauses the run after that step. */
    const leg = async (agent: Vendor, how: { haltAt?: string; revise?: boolean } = {}) => {
      const { options } = stubRun({ runtimeDir, ...(how.haltAt === undefined ? {} : { haltAt: how.haltAt }) })
      // A paused run keeps its driver lock, held here by this very process: the next leg stands for a new one.
      clearDriverLock(runtimeDir, 7)
      const stubbed = options.actions!
      let revise = how.revise === true
      const result = await runEngine({
        ...options,
        args: { task: 7, agent, dryRun: false },
        actions: {
          ...stubbed,
          'vinaya.assess-round': async (context) => {
            const outcome = await stubbed['vinaya.assess-round']!(context)
            if (!revise) return outcome
            revise = false
            return { exitCode: 1 }
          }
        },
        developerFacts: async () => FACTS,
        spawnFn: (_command, args, spawnOptions) => {
          const settings = args[args.indexOf('--settings') + 1]
          const role = args.includes('--settings')
            ? (settings ?? '').split('/').at(-2)!
            : (spawnOptions?.env?.CODEX_HOME ?? '').split('/').at(-1)!
          if (role !== 'developer') return stubAgent(role, AGENT_LINES[role] ?? [])
          const id = sessionOf(agent)
          const child = stubAgent(role, [
            JSON.stringify({ type: 'system', session_id: id }),
            JSON.stringify({ type: 'thread.started', thread_id: id }),
            JSON.stringify({ type: 'result', session_id: id })
          ])
          const launch = { args: [...args], prompt: '' }
          launches.push(launch)
          const stdin = child.stdin!
          const write = stdin.write.bind(stdin)
          stdin.write = ((chunk: string) => {
            launch.prompt += String(chunk)
            return write(chunk)
          }) as typeof stdin.write
          return child
        }
      })
      expect(result.exitCode).toBe(how.haltAt === undefined ? 0 : 2)
    }
    const leftBehind = () =>
      readFileSync(loopLogPathFor(null, 7, runtimeDir), 'utf8')
        .split('\n')
        .filter((line) => line.includes('Developer session is not resumed'))
    return { launches, leg, leftBehind }
  }

  const beforeReviews = { haltAt: 'dispatch-reviewers' }
  const afterReviews = { haltAt: 'build-revision-handoff', revise: true }

  for (const [from, to] of [
    ['claude', 'codex'],
    ['codex', 'claude']
  ] as const) {
    test(`moved from ${from} to ${to} during a review, paused and resumed: a session of its own, then that one`, async () => {
      const task = movedRun()
      await task.leg(from, beforeReviews)
      await task.leg(to, afterReviews)
      expect(task.launches).toHaveLength(1)
      await task.leg(to, afterReviews)
      expect(task.launches).toHaveLength(2)
      const fresh = task.launches[1]!
      expect(fresh.args.join(' ')).not.toContain(sessionOf(from))
      expect(fresh.args.slice(0, 3)).not.toContain(resumeForm(to)[1]!)
      expect(isContinued(fresh.prompt)).toBe(false)
      // One line for each leg that left the old session behind, naming both agents.
      expect(task.leftBehind()).toHaveLength(2)
      for (const line of task.leftBehind()) {
        expect(line).toContain(`started by ${from}`)
        expect(line).toContain(`continuing on ${to}`)
      }

      await task.leg(to)
      expect(task.launches[2]!.args.slice(0, 3)).toEqual([...resumeForm(to), sessionOf(to)])
      expect(task.leftBehind()).toHaveLength(2)
    })

    test(`a run that stays on ${from} resumes the session of its first turn after a pause`, async () => {
      const task = movedRun()
      await task.leg(from, beforeReviews)
      await task.leg(from, afterReviews)
      await task.leg(from)
      expect(task.launches[1]!.args.slice(0, 3)).toEqual([...resumeForm(from), sessionOf(from)])
      expect(task.leftBehind()).toEqual([])
    })

    test(`moved to ${to} and back to ${from} before a Developer turn resumes the session ${from} started`, async () => {
      const task = movedRun()
      await task.leg(from, beforeReviews)
      await task.leg(to, afterReviews)
      await task.leg(from)
      expect(task.launches).toHaveLength(2)
      expect(task.launches[1]!.args.slice(0, 3)).toEqual([...resumeForm(from), sessionOf(from)])
      // Only the leg on the other agent left it behind.
      expect(task.leftBehind()).toHaveLength(1)
    })
  }
})

describe("the project's lessons reach the Developer", () => {
  const savedCodexHome = process.env.CODEX_HOME
  beforeAll(() => {
    const home = fixtureDir('lessons-codex-home-')
    writeFileSync(join(home, 'auth.json'), '{}\n')
    process.env.CODEX_HOME = home
  })
  afterAll(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = savedCodexHome
  })

  const line = (n: number) => `- ${String(n).padStart(12, '0')}: Lesson number ${n} stands.`

  /** A run whose reviews send the Developer back once, over a forge that answers `LESSONS.md` as given. */
  async function lessonsRun(agent: 'claude' | 'codex', main: string | Error, runtimeDir?: string) {
    const asked: string[] = []
    const gh = async (args: string[]) => {
      asked.push(args.join(' '))
      if (main instanceof Error) throw main
      // Any other ref would be the task branch's own file.
      const content = args.join(' ').includes('ref=') ? '- ffffffffffff: From the task branch.' : main
      return Buffer.from(content).toString('base64')
    }
    const { options } = stubRun(runtimeDir === undefined ? {} : { runtimeDir })
    const stubbed = options.actions!
    const prompts: string[] = []
    let revise = true
    const result = await runEngine({
      ...options,
      args: { task: 7, agent, dryRun: false },
      actions: {
        ...stubbed,
        'vinaya.assess-round': async (context) => {
          const outcome = await stubbed['vinaya.assess-round']!(context)
          if (!revise) return outcome
          revise = false
          return { exitCode: 1 }
        }
      },
      developerFacts: async () => FACTS,
      projectLessons: liveProjectLessons('o/r', gh),
      spawnFn: (_command, args, spawnOptions) => {
        const settings = args[args.indexOf('--settings') + 1]
        const role = args.includes('--settings')
          ? (settings ?? '').split('/').at(-2)!
          : (spawnOptions?.env?.CODEX_HOME ?? '').split('/').at(-1)!
        if (role !== 'developer') return stubAgent(role, AGENT_LINES[role] ?? [])
        const child = stubAgent(role, [
          JSON.stringify({ type: 'system', session_id: 'dev-session' }),
          JSON.stringify({ type: 'thread.started', thread_id: 'dev-session' }),
          JSON.stringify({ type: 'result', session_id: 'dev-session' })
        ])
        const index = prompts.push('') - 1
        const stdin = child.stdin!
        const write = stdin.write.bind(stdin)
        stdin.write = ((chunk: string) => {
          prompts[index] += String(chunk)
          return write(chunk)
        }) as typeof stdin.write
        return child
      }
    })
    const log = readFileSync(loopLogPathFor(null, 7, options.runtimeDir), 'utf8')
      .split('\n')
      .filter((entry) => entry.includes('LESSONS.md'))
    return { result, prompts, log, asked }
  }

  for (const agent of ['claude', 'codex'] as const) {
    test(`${agent}: the default branch's lessons reach the first prompt once, read once for the session`, async () => {
      const runtimeDir = fixtureDir('lessons-run-')
      const waiting = keepLesson(runtimeDir, {
        sentence: 'Accepted here and not merged.',
        about: 'product',
        checkable: false,
        pullRequests: [1, 2, 3],
        agent: 'claude-code',
        commit: 'c'.repeat(40),
        date: '2027-01-01T00:00:00.000Z'
      })!
      decideLesson(runtimeDir, waiting.id, 'accepted', { name: 'boss', date: waiting.date, reason: 'yes' })
      const run = await lessonsRun(agent, `${line(1)}\n`, runtimeDir)
      expect(run.result.exitCode).toBe(0)
      expect(run.prompts).toHaveLength(2)
      expect(run.prompts[0]).toContain('- Lesson number 1 stands.')
      expect(run.prompts[1]).not.toContain('Lesson number 1 stands.')
      for (const prompt of run.prompts) {
        expect(prompt).not.toContain('From the task branch.')
        expect(prompt).not.toContain('Accepted here and not merged.')
      }
      expect(run.asked).toEqual(['api repos/o/r/contents/LESSONS.md --jq .content'])
      expect(run.log).toEqual([])
    })

    test(`${agent}: a failed read is one driver-log line and the turn goes on`, async () => {
      const run = await lessonsRun(agent, new Error('gh: HTTP 502'))
      expect(run.result.exitCode).toBe(0)
      expect(run.prompts[0]).not.toContain("The project's lessons")
      expect(run.log).toHaveLength(1)
      expect(run.log[0]).toContain('could not be read')
    })
  }

  test('twelve lessons and a line that is none give ten and one driver-log line', async () => {
    const file = [...Array.from({ length: 12 }, (_, i) => line(i + 1)), 'Just prose.'].join('\n')
    const run = await lessonsRun('claude', file)
    expect(run.prompts[0]!.match(/- Lesson number \d+ stands\./g)).toHaveLength(10)
    expect(run.prompts[0]).not.toContain('Lesson number 11 ')
    expect(run.prompts[0]).not.toContain('Just prose.')
    expect(run.log).toHaveLength(1)
    expect(run.log[0]).toContain('2 lesson(s) past the first 10 and 1 line(s) that are no lesson')
  })

  test('a project without the file gives no lessons and no line', async () => {
    const run = await lessonsRun('claude', new Error('gh: Not Found (HTTP 404)'))
    expect(run.prompts[0]).not.toContain("The project's lessons")
    expect(run.log).toEqual([])
  })
})

describe("the agents' times of a run as it is put together", () => {
  const team = { timeoutMs: 1_000_000, reviewerTimeoutMs: 200_000 }
  const own = { timeoutMs: 3_000_000, reviewerTimeoutMs: 400_000 }

  /**
   * Starts task 7 through the runner's own entry, from a checkout whose team file sets `team` and whose personal file
   * holds `personal`, and gives back the launch ceilings the agent starters get from the run it put together. The
   * personal file is changed after the run is put together and before the starters are made.
   */
  async function startersOf(kind: 'live' | 'shadow', personal: object | null): Promise<(number | undefined)[]> {
    const root = realpathSync(fixtureDir('engine-times-'))
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, stdio: 'pipe' })
    git('init', '-q')
    git('remote', 'add', 'origin', 'https://github.com/o/r.git')
    const config = JSON.stringify({ dispatch: team })
    writeFileSync(join(root, 'vinaya.config.json'), config)
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const file = join(root, 'vinaya.config.local.json')
    if (personal !== null) writeFileSync(file, JSON.stringify(personal))
    const bin = fixtureDir('engine-times-gh-')
    const content = Buffer.from(config).toString('base64')
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\ncase "$*" in *contents/vinaya.config.json*) echo '${content}';; *"issue view"*) echo '{"labels":[],"title":"A task","body":""}';; "repo view"*) echo 'o/r';; "api repos/o/r/issues/7 --include") echo '{"number":7,"title":"A task","body":"","state":"open","labels":[],"html_url":"https://github.com/o/r/issues/7","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}';; *) exit 1;; esac\n`,
      { mode: 0o755 }
    )
    const env = { ...process.env }
    const cwd = process.cwd()
    let put: EngineRunOptions | undefined
    // A live start records its runtime folder under the home folder, so the test gives it one of its own.
    const home = spyOn(operatingSystem, 'homedir').mockReturnValue(fixtureDir('engine-times-home-'))
    try {
      for (const name of ['VINAYA_ROLE', 'GITHUB_ACTIONS', 'GITHUB_REPOSITORY']) delete process.env[name]
      Object.assign(process.env, {
        PATH: `${bin}:${env.PATH ?? ''}`,
        VINAYA_RUNTIME_DIR: fixtureDir('engine-times-runtime-')
      })
      // A live version-2 run is put together by the child its supervisor starts; a shadow run by the start itself.
      if (kind === 'live') process.env[ENGINE_CHILD_ENV] = '1'
      else delete process.env[ENGINE_CHILD_ENV]
      process.chdir(root)
      const argv = ['--task', '7', '--agent', 'claude']
      await main(kind === 'live' ? argv : [...argv, '--shadow', fixtureDir('engine-times-shadow-')], {
        env: {},
        platform: 'linux',
        readTaskHold: () => null,
        runEngine: async (options) => {
          put = options
          return { exitCode: 0, tracePath: join(root, 'no-trace.json'), outcome: null }
        }
      })
      if (personal !== null) writeFileSync(file, JSON.stringify({ dispatch: { timeoutMs: 7, reviewerTimeoutMs: 7 } }))
      const made: (number | undefined)[] = []
      const real = executingActions.createRoleLaunchers
      const spy = spyOn(executingActions, 'createRoleLaunchers').mockImplementation((options) => {
        const launchers = real(options)
        made.push(...['developer', 'code-reviewer', 'security-reviewer'].map((role) => launchers[role]?.timeoutMs))
        return launchers
      })
      try {
        await runEngine({ ...stubRun().options, lifecycle: { dispatchConfig: put?.lifecycle?.dispatchConfig } })
      } finally {
        spy.mockRestore()
      }
      return made.slice(0, 3)
    } finally {
      home.mockRestore()
      process.chdir(cwd)
      for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
      Object.assign(process.env, env)
      resetRuntimeDirCache()
    }
  }

  for (const kind of ['live', 'shadow'] as const) {
    test(`a ${kind} run's starters carry the personal times, and keep them when the file changes`, async () => {
      expect(await startersOf(kind, { dispatch: own })).toEqual([3_000_000, 400_000, 400_000])
    })

    test(`a ${kind} run's starters carry the team's times without a personal file`, async () => {
      expect(await startersOf(kind, null)).toEqual([1_000_000, 200_000, 200_000])
    })
  }
})

describe('a personal file makes a run more careful', () => {
  /** A repository whose primary checkout holds `personal`, or no file for `null`. */
  const checkoutWith = (personal: object | null): string => {
    const checkout = repositoryWithEntry('')
    execFileSync('git', ['init', '-q'], { cwd: checkout })
    if (personal !== null) writeFileSync(join(checkout, 'vinaya.config.local.json'), JSON.stringify(personal))
    return checkout
  }

  /** The runner's own reads in `checkout`, with a `gh` that answers `config` for the default branch. */
  const readsIn = <T>(checkout: string, config: object, read: () => T): T => {
    const bin = fixtureDir('engine-personal-gh-')
    const content = Buffer.from(JSON.stringify(config)).toString('base64')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${content}'\n`, { mode: 0o755 })
    const set = { PATH: `${bin}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'owner/name', GITHUB_ACTIONS: 'false' }
    const saved = Object.keys(set).map((name) => [name, process.env[name]] as const)
    const cwd = process.cwd()
    Object.assign(process.env, set)
    process.chdir(checkout)
    try {
      return read()
    } finally {
      process.chdir(cwd)
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  }

  const WIDE = { scopeBoundary: 'record', agentLocalPorts: true }

  for (const [agent, file, key] of [
    ['claude', 'role-settings.json', 'allowLocalBinding'],
    ['codex', 'config.toml', 'allow_local_binding']
  ] as const) {
    test(`a personal refuse and a personal false win over the team's wider values on ${agent}`, async () => {
      const checkout = checkoutWith({ scopeBoundary: 'refuse', agentLocalPorts: false })
      const read = () => [readTrustedScopeBoundary(), readTrustedAgentLocalPorts()] as const
      expect(readsIn(checkoutWith(null), WIDE, read)).toEqual(['record', true])
      const [boundary, allowLocalPorts] = readsIn(checkout, WIDE, read)
      expect(boundary).toBe('refuse')
      expect(allowLocalPorts).toBe(false)
      const { options } = stubRun()
      await runEngine({ ...options, args: { ...options.args, agent }, allowLocalPorts })
      const launch = join(options.runtimeDir, 'engine-runs', '7', 'generated', 'developer', file)
      expect(readFileSync(launch, 'utf8')).not.toContain(key)
    })
  }

  test('of the team’s two servers one stays, the third is named as not used, and an empty list leaves none', () => {
    const config = { agentPackageServers: ['pypi.org', 'files.pythonhosted.org'] }
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const own = checkoutWith({ agentPackageServers: ['pypi.org', 'third.example.org'] })
      expect(readsIn(own, config, readTrustedAgentPackageServers)).toEqual(['pypi.org'])
      expect(said.mock.calls.map((call) => String(call[0]))).toEqual([
        expect.stringContaining('agentPackageServers third.example.org is not used')
      ])
      expect(readsIn(checkoutWith({ agentPackageServers: [] }), config, readTrustedAgentPackageServers)).toEqual([])
    } finally {
      said.mockRestore()
    }
  })

  for (const [setting, start] of [
    ['automatic', (input: Parameters<typeof liveNextInvestigation>[0]) => liveNextInvestigation(input)],
    ['advisor', (input: Parameters<typeof liveNextInvestigation>[0]) => liveAdvisor({ ...input, task: 7 })]
  ] as const) {
    test(`a personal false for council.${setting} starts no process`, () => {
      const run = (personal: object | null) => {
        let spawned = 0
        const answer = start({
          repoRoot: checkoutWith(personal),
          runtimeDir: fixtureDir('council-personal-runtime-'),
          repository: 'owner/repo',
          fetchConfig: configFile({ council: { automatic: AUTOMATIC, advisor: ADVISOR } }),
          spawn: (() => {
            spawned += 1
            return { pid: 1, on: () => {}, unref: () => {} }
          }) as never
        })()
        return { answer, spawned }
      }
      expect(run(null)).toEqual({ answer: { kind: 'started' }, spawned: 1 })
      expect(run({ council: { [setting]: false } })).toEqual({ answer: { kind: 'off' }, spawned: 0 })
    })
  }
})

describe('the Engine reads and writes its task through the tracker', () => {
  const TRACKER_READS = [
    'fetchFrozenBrief',
    'resolveIssueObjectives',
    'fetchSourceRevision',
    'fetchIssueRulingsAfterBrief',
    'fetchNewestIssueRulingOrdinal'
  ] as const
  const unreachable = () =>
    Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT', hostname: 'api.github.com' })
  const read = (tracker: EngineTracker, name: (typeof TRACKER_READS)[number]) =>
    (tracker[name] as (task: number) => Promise<unknown>)(7)

  test.each(TRACKER_READS)(
    'a tracker out of reach for %s is retried to the same bound while a timer fires',
    async (name) => {
      const waits: number[] = []
      let calls = 0
      let timerFired = false
      const tracker = retryingTracker(
        testTracker({
          [name]: () => {
            calls += 1
            throw unreachable()
          }
        }),
        (ms) => {
          waits.push(ms)
          return new Promise<void>((resolve) => setTimeout(resolve, 2))
        }
      )
      setTimeout(() => {
        timerFired = true
      }, 0)
      await expect(read(tracker, name)).rejects.toThrow(
        `forge read ${name} failed after ${ENGINE_FORGE_RETRY_MAX_ATTEMPTS} retries`
      )
      expect(calls).toBe(ENGINE_FORGE_RETRY_MAX_ATTEMPTS + 1)
      expect(waits).toHaveLength(ENGINE_FORGE_RETRY_MAX_ATTEMPTS)
      expect(timerFired).toBe(true)
    }
  )

  test('the live wait between tries is a timer, so the process answers while it waits', async () => {
    const realTimeout = globalThis.setTimeout
    const waits: number[] = []
    let timerFired = false
    // No wait is injected: each timer the reader sets is recorded and cut short.
    globalThis.setTimeout = ((fire: () => void, ms?: number) => {
      waits.push(ms ?? 0)
      return realTimeout(fire, 1)
    }) as unknown as typeof setTimeout
    try {
      const tracker = retryingTracker(
        testTracker({
          fetchFrozenBrief: () => {
            throw unreachable()
          }
        })
      )
      realTimeout(() => {
        timerFired = true
      }, 0)
      await expect(tracker.fetchFrozenBrief(7)).rejects.toThrow('forge read fetchFrozenBrief failed after')
    } finally {
      globalThis.setTimeout = realTimeout
    }
    expect(waits).toHaveLength(ENGINE_FORGE_RETRY_MAX_ATTEMPTS)
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(1_000)
    expect(timerFired).toBe(true)
  })

  test.each(TRACKER_READS)('a refused %s is not retried', async (name) => {
    const waits: number[] = []
    const tracker = retryingTracker(
      testTracker({
        [name]: () => {
          throw new Error('HTTP 500')
        }
      }),
      (ms) => void waits.push(ms)
    )
    await expect(read(tracker, name)).rejects.toThrow('HTTP 500')
    expect(waits).toEqual([])
  })

  const PRINCIPAL = 'daniboomerang'
  const body =
    '## Objectives\nO1. Preserve behavior.\n\n## Surface\nin: src\nout: —\n\n**Boundary** — Pinned files: `src/module.ts`. Out: other work.\n\n**Traps to avoid** — Keep it bounded.\n'
  const render = (text: string) =>
    '## Objectives\nO1. Preserve behavior.\n\n## 4. Technical surface map\n**Surface in:** `src`\n\n' +
    text.slice(text.indexOf('**Boundary**'))

  /** A checkout level with its remote's default branch, and an Issue with a frozen brief held in memory. */
  async function repairRun(faults: MemoryTrackerOptions['faults'] = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'plan-repair-tracker-'))
    const origin = join(dir, 'origin.git')
    const root = join(dir, 'work')
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
    git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
    git(dir, 'clone', '-q', origin, root)
    git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base')
    git(root, 'push', '-q', 'origin', 'HEAD:main')
    git(root, 'remote', 'set-head', 'origin', 'main')
    // The Principal list is read from the default branch through `gh`: a stand-in answers that one read.
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const config = Buffer.from(JSON.stringify({ principals: [PRINCIPAL] })).toString('base64')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${config}'\n`, { mode: 0o755 })
    const savedPath = process.env.PATH
    process.env.PATH = `${bin}:${savedPath ?? ''}`
    const done = () => {
      process.env.PATH = savedPath
      rmSync(dir, { recursive: true, force: true })
    }

    const memory = createMemoryTracker({ user: PRINCIPAL, reference: () => '7', faults })
    await memory.createTask({ title: 'Repair', body })
    await memory.postComment('7', `${briefMarkerFor(1)}\nBrief hash: first\n${render(body)}`)
    const tracker = engineTracker(async () => memory)
    const importers = [{ file: 'src/module.ts', importers: ['consumer/use.ts'] }]
    const records: unknown[] = []
    const repair = () =>
      repairDeveloperPlan({
        ...livePlanRepairDeps(7, 'task/issue-7', root, tracker),
        collect: async (candidate) =>
          checkPinnedFileImportersCovered(candidate, importers).errors.map((message) => ({
            schema: 1,
            check: 'issue-content',
            severity: 'error' as const,
            message,
            agent_recovery_prompt: 'Request repair.'
          })),
        importers: () => importers,
        renames: () => [],
        render: async (candidate) => render(candidate),
        record: (record) => void records.push(record)
      })
    return { done, memory, tracker, repair, records }
  }

  test('a plan repair changes the Issue on that tracker, and the frozen brief that replaces the old one stands on it', async () => {
    const run = await repairRun()
    try {
      // The tool's own confirmation compares the brief to the byte, and the marked comment closes with a newline the
      // rendered brief lacks; what this asserts is what the tracker holds after the run.
      await run.repair()
      expect((await run.memory.getTask('7'))?.body).toContain('consumer/use.ts')
      const stands = await run.tracker.fetchFrozenBrief(7)
      expect(stands).toContain('consumer/use.ts')
      expect((await run.memory.listComments('7')).at(-1)?.body).toStartWith(`${briefMarkerFor(2)}\n`)
    } finally {
      run.done()
    }
  })

  test('a refused write leaves the former text', async () => {
    const run = await repairRun({ updateTask: 'the write was refused' })
    try {
      await expect(run.repair()).rejects.toThrow('the write was refused')
      expect((await run.memory.getTask('7'))?.body).toBe(body)
      expect(await run.tracker.fetchFrozenBrief(7)).toBe(render(body))
      expect(run.records).toEqual([])
    } finally {
      run.done()
    }
  })
})

describe('a round is recorded as started when it starts, with its own number', () => {
  const RUN = 'run-1'
  const HELD_TURN = 300

  type Sink = { log: (event: unknown) => void }
  type Script = {
    /** Runs in place of a step's stub, by step; what it returns is the step's result. */
    steps?: Record<
      string,
      (sink: Sink, counter: { round: number }) => { exitCode: number; stdout?: string; stderr?: string }
    >
    haltAt?: string
    runtimeDir?: string
    /** Moves the clock while each Developer turn runs. */
    turnMs?: number
    /** Holds each Developer turn open for this much real time, which a span's own clock measures. */
    heldTurnMs?: number
    history?: number
  }

  const event = (fields: Record<string, unknown>) => ({
    kind: 'dev_review_loop',
    payload: {},
    loop_id: 'loop-under-test',
    ...fields
  })
  const ended = (round: number) =>
    event({ event: 'round_ended', round, files_changed: 0, insertions: 0, deletions: 0, outcome: 'changes_requested' })

  /** A repository whose `origin/main` is its one commit, so git can name the commit a round started from. */
  function repositoryAtMain(): { dir: string; head: string } {
    const dir = fixtureDir('engine-round-repo-')
    fixtureGit(dir, 'init', '--quiet')
    fixtureGit(dir, 'commit', '--quiet', '--allow-empty', '-m', 'base')
    const head = fixtureGit(dir, 'rev-parse', 'HEAD')
    fixtureGit(dir, 'update-ref', 'refs/remotes/origin/main', head)
    return { dir, head }
  }

  /** One process of a run over `world`'s Log folder, through the real run function. */
  function process_(world: ReturnType<typeof createRunLifecycleWorld>, script: Script = {}) {
    const run = stubRun(script.runtimeDir === undefined ? {} : { runtimeDir: script.runtimeDir })
    const base = world.process()
    // One handle for the run, whatever repository the runner resolves from the checkout.
    const recorder = { ...base, handle: (runId?: string) => base.handle(runId) }
    const counter = { round: 1 }
    const repo = repositoryAtMain()
    const sink: Sink = {
      log: (logged) => {
        run.emitted.push(logged)
        writeRunLifecycleEvent(logged as never, { runId: RUN }, { recorder, runtimeDir: () => run.runtimeDir })
      }
    }
    run.options.sink = { runId: RUN, log: sink.log, drain: async () => recorder.drain() }
    run.options.turnRecorder = recorder
    run.options.taskInput = {
      ...run.options.taskInput,
      worktreePath: repo.dir,
      loopState: initialLoopState({
        loopId: 'loop-under-test',
        task: 7,
        maxRounds: 5,
        reviewers: ['code-reviewer', 'security'],
        models: {},
        maxTaskMinutes: 600
      }),
      reviewRound: () => counter.round,
      seedRound: (next: number) => {
        counter.round = Math.max(counter.round, next)
      }
    } as unknown as TaskInput
    const stubs = run.options.actions!
    run.options.actions = Object.fromEntries(
      Object.entries(stubs).map(([name, action]) => [
        name,
        async (context: Parameters<typeof action>[0]) => {
          const result = script.steps?.[context.nodeId]?.(sink, counter) ?? (await action(context))
          if (script.haltAt === context.nodeId) run.options.control!.halt('stop here')
          return result
        }
      ])
    )
    const spawn = run.options.spawnFn!
    run.options.spawnFn = (command, args, options) => {
      const child = spawn(command, args, options)
      if (run.calls.at(-1) !== 'spawn:develop') return child
      world.advance(script.turnMs ?? 0)
      const { stdin } = child
      if (script.heldTurnMs === undefined || !stdin) return child
      return {
        ...child,
        stdin: { write: () => {}, end: () => void setTimeout(() => stdin.end(), script.heldTurnMs) }
      } as SpawnedProcessLike
    }
    if (script.history !== undefined)
      run.options.lifecycle = {
        recovery: {
          prNumber: () => 70,
          fetchLoopHistory: () => ({
            rounds: Array.from({ length: script.history! }, (_, i) => ({
              round: i + 1,
              countsBySeverity: {},
              confidence: null,
              outcome: 'changes_requested'
            })),
            totalWallMs: 0,
            totalFilesChanged: 0,
            summaryUrl: null,
            reviewGate: 'unknown'
          }),
          loopState: () => run.options.taskInput!.loopState,
          readLaunch: () => ({ status: 'absent' }),
          launchDeps: {} as never,
          heldVerdict: () => null,
          currentManifest: () => null
        }
      } as never
    return { ...run, recorder, counter, head: repo.head }
  }

  const named = (world: ReturnType<typeof createRunLifecycleWorld>, name: string) =>
    world
      .events()
      .filter((record) => eventNameOf(record) === name)
      .sort((a, b) => Number(attributeOf(a, 'vinaya.seq')) - Number(attributeOf(b, 'vinaya.seq')))
  const roundStarts = (world: ReturnType<typeof createRunLifecycleWorld>) =>
    named(world, 'vinaya.round.started').map((record) => Number(attributeOf(record, 'vinaya.round.number')))
  const developerTurns = (world: ReturnType<typeof createRunLifecycleWorld>) =>
    named(world, 'vinaya.agent.started').filter((record) => attributeOf(record, 'vinaya.seat') === 'developer')

  /** Round 1 is assessed, ends and asks for changes: the counter moves to 2, as the real handoff records it. */
  const revision = (): Script['steps'] => {
    let asked = false
    return {
      'assess-round': (sink, counter) => {
        if (asked) return { exitCode: 0 }
        asked = true
        sink.log(ended(counter.round))
        return { exitCode: 1 }
      },
      'build-revision-handoff': (_sink, counter) => {
        if (counter.round > 1 || !asked) return { exitCode: 0 }
        counter.round = 2
        return { exitCode: 0, stderr: encodeExecutionRound({ round: 2, advancedBy: 'build-revision-handoff' }) }
      }
    }
  }

  test('a run paused in round 2 is continued with no second start of round 1, and its records carry round 2', async () => {
    const world = createRunLifecycleWorld()
    const first = process_(world, { steps: revision(), haltAt: 'build-revision-handoff' })
    expect((await runEngine(first.options)).exitCode).toBe(2)
    expect(roundStarts(world)).toEqual([1])
    const recordsBefore = new Set(world.events().map((record) => attributeOf(record, 'vinaya.event.id')))

    const second = process_(world, { runtimeDir: first.runtimeDir, turnMs: 121_000 })
    await runEngine(second.options)
    await second.recorder.drain()

    expect(roundStarts(world).sort()).toEqual([1, 2])
    const later = world.events().filter((record) => !recordsBefore.has(attributeOf(record, 'vinaya.event.id')))
    const startedAt = later.findIndex((record) => eventNameOf(record) === 'vinaya.round.started')
    expect(startedAt).toBeGreaterThanOrEqual(0)
    const startSeq = Number(attributeOf(later[startedAt], 'vinaya.seq'))
    const afterStart = later.filter(
      (record) =>
        attributeOf(record, 'vinaya.writer.id') === attributeOf(later[startedAt], 'vinaya.writer.id') &&
        Number(attributeOf(record, 'vinaya.seq')) > startSeq &&
        attributeOf(record, 'vinaya.round.number') !== undefined
    )
    expect(afterStart.length).toBeGreaterThan(0)
    expect(new Set(afterStart.map((record) => attributeOf(record, 'vinaya.round.number')))).toEqual(new Set([2]))
    // No record the continuing process wrote names round 1.
    expect(later.filter((record) => attributeOf(record, 'vinaya.round.number') === 1)).toEqual([])
  })

  test('two rounds in one run: round 2 starts before its Developer turn, holds its starting commit and spans it', async () => {
    const world = createRunLifecycleWorld()
    const steps = revision()!
    let assessments = 0
    const run = process_(world, {
      heldTurnMs: HELD_TURN,
      steps: {
        ...steps,
        'assess-round': (sink, counter) => {
          assessments += 1
          // As the real assessment does: it names the round after the Developer's turn in it.
          sink.log(event({ event: 'round_started', round: counter.round, base_head: run.head }))
          if (assessments === 2) sink.log(ended(counter.round))
          return steps['assess-round']!(sink, counter)
        }
      }
    })
    expect((await runEngine(run.options)).exitCode).toBe(0)
    await run.recorder.drain()

    expect(roundStarts(world)).toEqual([1, 2])
    const second = named(world, 'vinaya.round.started')[1]
    expect(attributeOf(second, 'vinaya.round.start_commit')).toBe(run.head)
    const turns = developerTurns(world)
    expect(turns).toHaveLength(2)
    expect(Number(attributeOf(second, 'vinaya.seq'))).toBeLessThan(Number(attributeOf(turns[1], 'vinaya.seq')))
    const milliseconds = (span: { startTimeUnixNano: string; endTimeUnixNano: string }) =>
      Number((BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)) / 1_000_000n)
    const turn = world
      .spans()
      .filter((s) => s.name === 'invoke_agent developer')
      .sort((a, b) => Number(BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano)))[1]
    expect(milliseconds(turn)).toBeGreaterThanOrEqual(HELD_TURN - 5)
    expect(milliseconds(world.spans().find((s) => s.name === 'vinaya.round 2'))).toBeGreaterThanOrEqual(
      milliseconds(turn)
    )
  })

  test('a round that ended and goes back under its own number is started again when the Developer gets it', async () => {
    const world = createRunLifecycleWorld()
    let failed = false
    const run = process_(world, {
      steps: {
        'run-live-checks': (sink, counter) => {
          if (failed) return { exitCode: 0 }
          failed = true
          sink.log(ended(counter.round))
          return { exitCode: 1 }
        }
      }
    })
    expect((await runEngine(run.options)).exitCode).toBe(0)
    await run.recorder.drain()
    expect(developerTurns(world)).toHaveLength(2)
    expect(roundStarts(world)).toEqual([1, 1])
  })

  test('two Developer turns in a row within one open round give one start', async () => {
    const world = createRunLifecycleWorld()
    let sentBack = false
    const run = process_(world, {
      steps: {
        'validate-developer-output': () => {
          if (sentBack) return { exitCode: 0 }
          sentBack = true
          return { exitCode: 1 }
        }
      }
    })
    expect((await runEngine(run.options)).exitCode).toBe(0)
    await run.recorder.drain()
    expect(developerTurns(world)).toHaveLength(2)
    expect(roundStarts(world)).toEqual([1])
  })

  test('a run continued after an approved round goes through to the ready push and starts no round at any step', async () => {
    const world = createRunLifecycleWorld()
    const state = initialLoopState({
      loopId: 'loop-under-test',
      task: 7,
      maxRounds: 5,
      reviewers: ['code-reviewer', 'security'],
      models: {},
      maxTaskMinutes: 600
    })
    const first = process_(world, {
      haltAt: 'validate-reviewer-outputs',
      steps: {
        // The counter has already moved past the round the reviewers approved.
        'validate-reviewer-outputs': (sink, counter) => {
          sink.log(ended(counter.round))
          counter.round = 2
          return { exitCode: 0, stderr: encodeExecutionRound({ round: 2, advancedBy: 'build-revision-handoff' }) }
        }
      }
    })
    expect((await runEngine(first.options)).exitCode).toBe(2)
    expect(roundStarts(world)).toEqual([1])

    const second = process_(world, {
      runtimeDir: first.runtimeDir,
      steps: {
        'assess-round': () => ({
          exitCode: 0,
          stdout: JSON.stringify({
            seq: 1,
            state: JSON.parse(executingActions.encodeLoopState(state)),
            decision: { type: 'revise' },
            events: [event({ event: 'stop_condition_met', round: 1, condition: 'green' })]
          })
        })
      }
    })
    expect((await runEngine(second.options)).exitCode).toBe(0)
    await second.recorder.drain()

    expect(second.calls).not.toContain('spawn:develop')
    // The continued leg restated its round for its readers, and the handle started none from it.
    expect(second.emitted.filter((e) => (e as { event?: string }).event === 'round_started')).toHaveLength(1)
    expect(roundStarts(world)).toEqual([1])
  })

  test('a new run has round 1 open before any turn, once, and a long first turn is alive in round 1', async () => {
    const world = createRunLifecycleWorld()
    const seenBeforeTurn: number[][] = []
    const run = process_(world, {
      turnMs: 121_000,
      steps: {
        'choose-start': () => {
          seenBeforeTurn.push(roundStarts(world))
          return { exitCode: 0 }
        }
      }
    })
    expect((await runEngine(run.options)).exitCode).toBe(0)
    await run.recorder.drain()
    expect(seenBeforeTurn).toEqual([[1]])
    expect(roundStarts(world)).toEqual([1])
    expect(attributeOf(named(world, 'vinaya.round.started')[0], 'vinaya.round.start_commit')).toBe(run.head)
    const alive = named(world, 'vinaya.run.alive')
    expect(alive.length).toBeGreaterThan(0)
    expect(attributeOf(alive[0], 'vinaya.round.number')).toBe(1)
  })

  test('a new run numbered after two earlier rounds records no round 1: its first start is round 3', async () => {
    const world = createRunLifecycleWorld()
    const run = process_(world, { history: 2 })
    await runEngine(run.options)
    await run.recorder.drain()
    expect(run.calls).toContain('spawn:develop')
    expect(roundStarts(world)).toEqual([3])
  })
})
