import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { execFileSync } from 'node:child_process'
import {
  chooseTests,
  type FailedTestsRecord,
  recordFromRun
} from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  DEFAULT_READY_PUSH_TIMEOUT_MINUTES,
  DEFAULT_REVIEW_POLICY,
  type ReviewPolicy
} from '@harness/workflow/tools/task-contract/review-policy'
import { objectivesVersion } from '@harness/workflow/tools/task-contract/objectives'
import { createRunControl, type SpawnedProcessLike } from '@attalabs/vinaya-engine'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  keepLogLocal,
  QUIET_FORGE_GATES,
  SCENARIO_ENV_KEYS,
  useRuntimeDir,
  testSides
} from '@harness/workflow/tests/round-fakes'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import { clearDriverLock, pauseMarker, writePauseState } from '../driver/pause-resume'
import { carriedVerdictEffectKey, verifyCarriedReadBack } from '../driver/publication'
import { cleanupAllReviewerIsolationArtifacts } from '../driver/reviewer-isolation'
import { parseMergeTreeConflictFiles } from '../driver/gate-reading'
import {
  checkpointPath,
  engineLiveDevToolsContext,
  liveRecovery,
  liveTaskInput,
  runDirectory,
  runEngine,
  type Agent,
  type EngineForge,
  type EngineRunOptions,
  type RunTrace
} from '@harness/workflow/bin/run-engine'
import { createActions } from '@harness/workflow/executing/actions'
import {
  createV2Actions,
  type ExplicitCommandsResult,
  type RoundTestsResult,
  type StagedPullRequest,
  type V2Functions
} from './v2-actions'
import type { RequiredCiRead } from './ci-recovery'
import type { DeveloperPromptFacts } from '@harness/workflow/executing/developer-prompt'
import { liveHandoffDeps, type HandoffDeps } from '@harness/workflow/executing/handoff'

// A world for version 2 of the developer-review Flow (review locally, push once), driven end to end on the real
// runner, the real v2 Flow and its real bound actions: a real git repository and worktree, a stand-in local check
// command, a fake forge, a fake ready push that selects tests with the pre-push hook's own re-run rule, and
// vendor-shaped stub agents. The Developer pushes every commit (a storage push moves the fake remote) and stages its
// pull request; nothing opens a pull request until the open step does. Shared by the round-flow tests and the evals.

export const PROCESS = loadProcess(resolve(import.meta.dir, '../../..'), { flow: 'v2' })
export const AGENTS: readonly Agent[] = ['claude', 'codex']
export const TASK = 7
const BRANCH = 'task/issue-7'
export const PR = 70
const ROLES = ['developer', 'code-reviewer', 'security-reviewer'] as const
type Role = (typeof ROLES)[number]

/** What one stub agent launch does: its structured output (undefined for none), its exit code, its side effects. */
interface Launch {
  output?: unknown
  exitCode?: number
  /** Runs before the output is delivered, with the prompt the launch was given. */
  act?: (prompt: string) => void
}

/** The test files the fake ready push knows; a full selection runs all three. */
export const ALL_TESTS = ['/repo/a.test.ts', '/repo/b.test.ts', '/repo/c.test.ts']

type FailingRun = { name: string; id: number; detail?: string; workflowRunId?: number }

export interface Scenario {
  /** Adds to the default branch's first commit, before the task's worktree is made; `git` commits as the world. */
  seedRepository?: (repo: string, git: (...args: string[]) => string) => void
  /** Fills the task's worktree once it is made. */
  seedWorktree?: (worktree: string, repo: string) => void
  /** The `[live]` Test Plan lines of the frozen brief; default none. */
  live?: readonly string[]
  /** An explicit Test Plan command, used when the round must find a named case. */
  namedTestCommand?: string
  /** Whether the host holds the agent sign-ins a `[live]` line may name; default it does. */
  signedIn?: boolean
  /** Whether this run of a `[live]` line (1-based, over the whole world) fails; default none does. */
  liveFails?: (run: number) => boolean
  /** Whether this pull request body write (1-based attempt) fails; default none does. */
  bodyWriteFails?: (attempt: number) => boolean
  evidenceResult?: (attempt: number) => Awaited<ReturnType<NonNullable<V2Functions['writeEvidence']>>>
  /** Wall clock used by the version 2 actions. */
  now?: () => number
  /** The CI conclusions read once per approved head, in turn; the last repeats. Default green. */
  ci?: Array<'green' | 'red' | 'pending'> | (() => 'green' | 'red' | 'pending')
  /** The failed check runs a red CI read names; default none. */
  failingRuns?: FailingRun[] | (() => FailingRun[])
  /** Whether a failed job's log shows only the code host's silence; default no job's does. */
  silentJob?: (jobId: number) => boolean
  /** Runs at each gate poll's wait, so a test clock moves with the polls. */
  onPoll?: () => void
  /**
   * The workflow run ids the ordinary reader finds failed on the head, given the ordinary CI reads so far; default none.
   * The first red read's own recovery reads them too, so a scenario answers none until the recheck's reads.
   */
  failedWorkflowRunIds?: (ciReads: number) => number[]
  /** A failed job's failure lines by run id; null stands for an unreadable log. Default none read. */
  jobExcerpts?: Record<number, string | null>
  /** The test files that fail at each ready push (1-based attempt); default none. */
  failingTests?: (readyAttempt: number) => string[]
  /** Whether the ready push at this attempt (1-based) runs past its deadline; default never. */
  readyTimesOut?: (readyAttempt: number) => boolean
  /** The output of a ready push its hook refused before any test ran (1-based attempt), or null to run the tests. */
  hookRefuses?: (readyAttempt: number) => string | null
  /** Whether the ready push's hook runs no local tests (the repository declares no test runner); default it runs them. */
  noLocalTests?: boolean
  /** The test files the changes since a refused push affect; default none. */
  affectedSince?: string[]
  /** What each round-test run (1-based) reports for the head it was asked to judge; absent: the run is not wired. */
  roundTests?: (call: number, head: string) => RoundTestsResult
  /** The default branch's `prePush.roundTests`; absent: none is wired. */
  roundTestsSetting?: V2Functions['roundTestsSetting']
  /** Takes the environment each agent launch is given. */
  onLaunchEnv?: (env: Record<string, string | undefined>) => void
  /**
   * The check program the local checks step runs instead of the scripted stand-in, so the step judges the worktree
   * with a real program; `gates` is then unused. Default none: the stand-in runs.
   */
  checkProgram?: string
  /** The gate results in turn; the last repeats. */
  gates?: Array<{ code: number; output: string }>
  /** What running a brief's named Test Plan test reports, by file and name; default a pass. Each call is recorded. */
  namedTest?: (file: string, name: string) => { status: number | null; output: string }
  policy?: Partial<ReviewPolicy>
  clock?: { elapsedMs: number; byPhaseMs: Record<string, number> }
  /** The Developer's launches in turn, by attempt (1-based); the default publishes a new head and reports confidence 90. */
  developer?: (attempt: number, world: World) => Launch | undefined
  /** Deletes this test's Developer socket marker during this launch, exercising same-turn host replacement. */
  loseDeveloperToolsAt?: number
  /** Takes each event the run hands its sink, as the runner's own sink does: a test routes them to the run's Log handle. */
  onEvent?: (event: Record<string, unknown>) => void
  /** A reviewer's launches, by role and attempt; the default approves every objective, bound to its prompt. */
  reviewer?: (role: Role, attempt: number, world: World, prompt: string) => Launch | 'approve' | 'request-changes'
  /** Runs after the named step's action, with the world. */
  after?: Partial<Record<string, (world: World) => void>>
  /** Infrastructure retries an earlier pause of the task already spent. */
  priorRetries?: number
  /** A run that finds the pull request already open, at this review round. */
  attachAtRound?: number
  /** End one driver after this checkpointed step, then construct a fresh task input and resume it. */
  /** `rulingResume`: a ruling resumes the run between the two legs, so the second leg's driver owes a round-test re-run. */
  restartAfter?: {
    step: string
    /** The 1-based run of the step the driver ends after; default the first. */
    occurrence?: number
    /** Runs between the legs, given the run's checkpoint file so a test can rewrite what the first driver recorded. */
    beforeResume: (at: { checkpointFile: string }) => void
    rulingResume?: boolean
  }
  /**
   * When a leg ended paused: runs the callback (given the number of the pause that ended, from 1), then another leg
   * continues the run. `resumes` pauses and resumes the run that many times, default once; every leg but the last
   * must end paused.
   */
  continueAfterPause?: { beforeResume: (pause: number) => void; resumes?: number }
  /**
   * Each driver reads what a live run reads before it dispatches (`liveRecovery`, with its real reader of the held
   * reviews), so a driver that starts without a checkpoint can recover a held pair; default it recovers nothing.
   */
  recoverHeld?: boolean
  /** Runs once the world is built, before the driver starts: commits on the task branch, a moved default branch. */
  setUp?: (world: World) => void | Promise<void>
  /**
   * The forge's mergeability of the open pull request, given the answer real git gives for the remote head against
   * the default branch (`git merge-tree`); default that answer.
   */
  mergeable?: (fromGit: 'MERGEABLE' | 'CONFLICTING', world: World) => 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  /** Whether the version 2 open-pull-request lookup fails (answers none) at this moment; default never. */
  pullRequestLookupFails?: (world: World) => boolean
  /** The verdict comments the forge holds on the pull request, newest of each role; default none. */
  postedVerdicts?: (world: World) => { reviewer: string | null; security: string | null } | null
  /** The Principal send-back ruling the posted approvals do not yet bind, as the forge read gives it; default none. */
  unconsumedSendBack?: (world: World) => { ordinal: number; text: string } | null
  /** What the forge holds of a carried verdict once posted, given the body posted; default the body itself. */
  carriedPostBody?: (body: string) => string
  /** The open pull request's head's CI once every run on it completed, as the reconcile step reads it; default green. */
  settledCi?: 'green' | 'red' | 'pending'
  /** The default branch's ready-tests policy (`unreadable` throws); absent: no policy is wired, local tests. */
  readyTests?: { mode: 'local' } | { mode: 'ci'; workflow: string; check: string } | 'unreadable'
  /**
   * The default branch's required-CI descriptor, independent of `readyTests` (`unreadable` throws); absent: none is
   * wired, so the ready-tests opt-in's own pair is owed. Read only with `readyTests` set.
   */
  requiredCiPolicy?: { workflow: string; check: string } | null | 'unreadable'
  /** Whether the driver has its strict required-CI reader; default it does. Read only with `readyTests` set. */
  strictReader?: boolean
  /** The staged body the Developer's open_pull_request saves; default `Closes #<task>`. */
  stagedBody?: string
  /** The explicit-command phase of each deferred ready push (1-based); default every command passes. */
  explicit?: (attempt: number, commands: readonly string[]) => ExplicitCommandsResult
  /** The strict required-CI reads, in turn; the last repeats. Default green. */
  requiredCi?: Array<RequiredCiRead | ((head: string) => RequiredCiRead)>
  /** What a rerun request of failed jobs does, given its run id and request number; default it is accepted. */
  rerun?: (runId: number, request: number) => void
  /** The non-scope ruling that continued the run, as the controller's own continuation read answers it; default none. */
  continuation?: { rulingId: string; kind: string } | null
  /** The required-CI poll budget; default 2. */
  ciPolls?: number
  /** The read-only loop-baseline guard; default it holds. */
  baseline?: (attempt: number) => { ok: true } | { ok: false; reason: string }
  /** Further version 2 functions for this scenario, over the ones above. */
  v2?: (world: World) => Partial<V2Functions>
}

export interface World {
  /** The pull request the Developer staged, or null. */
  staged: StagedPullRequest | null
  /** The pull request's body: the staged one as opened, then each write. */
  body: string
  /** The `[live]` lines the loop ran, in turn. */
  liveRuns: string[]
  /** Each body the loop wrote to the pull request, and how many writes it tried. */
  bodyWrites: string[]
  bodyWriteAttempts: number
  /** The pull request body as it stood at each ordinary CI read. */
  bodyAtCiRead: string[]
  /** What each ready push selected, in turn. */
  readyRuns: string[][]
  /** The head each ready push was made for, in turn. */
  readyHeads: string[]
  /** Pull requests the open step opened. */
  prsOpened: number
  /** Approved heads whose verdicts have been published. */
  verdictHeads: string[]
  /** The carried verdict comments the publication posted, in order, as the forge holds them. */
  carriedPosts: Array<{ key: string; seat: 'reviewer' | 'security'; head: string; body: string }>
  /** CI reads made. */
  ciReads: number
  /** Whether a pull request was open each time a reviewer launched. */
  prOpenAtReview: boolean[]
  /** The remote head after each Developer turn: each storage push moves it. */
  remoteAfterTurn: string[]
  /** The head each round-test run was asked to judge, in turn. */
  roundTestRuns: string[]
  /** Calls that ended storage pushes. */
  storageEnded: number
  /** The pull request and head of each Evidence block the loop wrote. */
  evidenceWrites: Array<{ pr: number; head: string }>
  evidenceLogs: string[]
  evidenceWaits: number[]
  /** The body each opening was given. */
  openedBodies: string[]
  /** Whether each ready push was handed the run's abort signal. */
  readySignals: boolean[]
  repo: string
  worktree: string
  runtimeDir: string
  /** The branch head on the fake remote. */
  remote: string
  rulingOrdinal: number
  /** The newest ruling that moves approval scope; absent means every posted ruling does, as a legacy ruling with no kind. */
  scopeRulingOrdinal?: number
  /** Appended to the frozen brief the forge returns; a test changes it to supersede the brief mid-round. */
  briefNote: string
  objectives: Array<{ id: string; text: string }>
  /** The Developer opens the pull request on its first turn: none is open before it. */
  prOpen: boolean
  git: (...args: string[]) => string
  /** Commits a change in the worktree and, when `push` is set, moves the remote head to it. */
  commit: (push: boolean) => string
  /** The default branch's tip (`origin/main`). */
  mainTip: () => string
  /** Commits a change to the default branch that conflicts with the task branch's, and moves `origin/main` to it. */
  moveMain: () => string
  /**
   * Merges the default branch's tip (or `target`) into the worktree with `git merge --no-commit`, resolves the
   * conflict, commits the merge and, when `push` is set, moves the remote head to it as the turn's push.
   */
  mergeMain: (push: boolean, target?: string) => string
  /** Writes `files` in the worktree, commits them and, when `push` is set, moves the remote head to the commit. */
  commitFiles: (files: Record<string, string>, push: boolean) => string
  /** Commits `files` to the default branch and moves `origin/main` to it. */
  moveMainWith: (files: Record<string, string>) => string
  /**
   * Merges the default branch's tip with `git merge --no-commit`, resolves every file in `files` to its content,
   * commits the merge and, when `push` is set, moves the remote head to it as the turn's push.
   */
  mergeMainWith: (files: Record<string, string>, push: boolean) => string
  /**
   * Both reviewers' approvals of the worktree head as the forge holds them once posted: rendered against the review
   * inputs of that head as they stand now, with `overrides` replacing any line's value.
   */
  approvalsOfHead: (overrides?: {
    rulingOrdinal?: number
    head?: string
  }) => Promise<{ reviewer: string; security: string }>
  /** The local check runs made before each Developer launch, in turn. */
  gateRunsAtDeveloper: number[]
  /** The mergeability reads the fake forge answered, in turn. */
  mergeableReads: string[]
  /** Whether each ready push asked the hook to defer its tests to required CI. */
  readyDeferrals: boolean[]
  /** The head and commands of each explicit-command phase the driver ran. */
  explicitRuns: Array<{ head: string; commands: readonly string[] }>
  /** Each named Test Plan test the local checks ran, as `<file> -t <name>`. */
  namedTestRuns: string[]
  /** The heads each strict required-CI read was made for. */
  requiredCiReads: string[]
  /** The run ids each rerun request of failed jobs named, in order. */
  reruns: number[]
  /** Loop-baseline guard reads made. */
  baselineChecks: number
  /** The default branch's names the fake forge answered, in turn; the live read never runs. */
  parentBranchReads: string[]
}

export interface Observed {
  trace: RunTrace
  world: World
  spawns: Record<Role, number>
  prompts: Record<Role, string[]>
  /** The Developer's output schema each launch was handed, as the vendor CLI received it. */
  developerSchemas: Array<Record<string, unknown>>
  launchDirectories: Record<Role, string[]>
  sessionIds: Record<Role, string[]>
  /** Every Log event the run wrote, as `<kind>/<event>`. */
  events: string[]
  rawEvents: Array<Record<string, unknown>>
  /** The recorded result of each step, in the order the steps ran. */
  steps: Array<{ node: string; exitCode: number; stdout: string }>
  markers: string[]
  /** Each pause comment's detail, in turn. */
  pauseDetails: string[]
  published: Array<Record<string, unknown>>
  gateRuns: number
  outcome: string
  driverLegs: number
}

export const confident = (
  confidence: number | undefined,
  addressed: string[] = [],
  assumptions: string[] = [],
  contested: Array<{ findingId: string; file: string; line: number }> = []
) => ({
  turnResult: {
    schemaVersion: 1,
    status: 'completed',
    summary: 'Done.',
    ...(confidence === undefined ? {} : { confidence }),
    confidenceExplanation: 'Stub result.',
    addressedFindingIds: addressed,
    sourceUses: [],
    reportedChecks: null,
    assumptions,
    contestedFindings: contested
  }
})

const handoffIds = (prompt: string): string[] => [
  ...new Set([...prompt.matchAll(/^- (R\d+-(?:CR|SEC)-\w+)(?::|$)/gm)].map((m) => m[1]!))
]

/** The CLI-shaped child a vendor launches: its stream is delivered after the executor closes stdin. */
function stubChild(agent: Agent, sessionId: string, launch: (prompt: string) => Launch): SpawnedProcessLike {
  const closeListeners: Array<(code: number | null) => void> = []
  let stdout: ((chunk: string) => void) | undefined
  let prompt = ''
  return {
    stdin: {
      write: (chunk: string) => {
        prompt += chunk
      },
      end: () => {
        setTimeout(() => {
          const { output, exitCode = 0, act } = launch(prompt)
          act?.(prompt)
          const lines =
            agent === 'claude'
              ? [
                  { type: 'system', session_id: sessionId },
                  ...(output === undefined
                    ? []
                    : [{ type: 'result', session_id: sessionId, structured_output: output }])
                ]
              : [
                  { type: 'thread.started', thread_id: sessionId },
                  ...(output === undefined
                    ? []
                    : [{ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(output) } }]),
                  { type: 'turn.completed' }
                ]
          if (exitCode === 0) for (const line of lines) stdout?.(`${JSON.stringify(line)}\n`)
          for (const listener of closeListeners) listener(exitCode)
        }, 0)
      }
    },
    stdout: { on: (_event, listener) => (stdout = listener as (chunk: string) => void) },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closeListeners.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      for (const listener of closeListeners) listener(null)
    }
  } as SpawnedProcessLike
}

function roleOf(agent: Agent, args: readonly string[], env: Record<string, string | undefined> | undefined): Role {
  const marker =
    agent === 'claude' ? (args[args.indexOf('--settings') + 1] ?? '') : `${env?.CODEX_HOME ?? ''}/role-settings.json`
  const role = ROLES.find((name) => marker.includes(`/generated/${name}/`))
  if (role === undefined) throw new Error(`unrecognized ${agent} launch: ${marker}`)
  return role
}

/** A reviewer's result bound to the head and manifest its prompt names, as a live reviewer binds it. */
export function review(role: Role, prompt: string, world: World, changes: boolean | string, objectiveIds?: string[]) {
  const binding = /headSha (\S+), and manifestDigest (\S+)\./.exec(prompt)
  return {
    reviewResult: {
      schemaVersion: 1,
      role,
      status: 'completed',
      headSha: binding?.[1] ?? 'unbound',
      manifestDigest: binding?.[2] ?? 'unbound',
      summary: 'Stub review.',
      findings: changes
        ? [
            {
              severity: 'BLOCKER',
              file: 'sample.ts',
              line: 1,
              description: typeof changes === 'string' ? changes : 'a blocking finding to address'
            }
          ]
        : [],
      objectiveResults: (objectiveIds ?? world.objectives.map((o) => o.id)).map((id) => ({
        id,
        status: 'MET',
        evidence: 'sample.ts implements the behavior.'
      }))
    }
  }
}

const savedEnv: Record<string, string | undefined> = {}
const roots: string[] = []
/** Call from `beforeAll`: an isolated Codex home and a local-only Log. */
export function setUpWorld(): void {
  for (const key of ['CODEX_HOME', ...SCENARIO_ENV_KEYS]) savedEnv[key] = process.env[key]
  const home = fixtureDir('round-decisions-codex-')
  writeFileSync(join(home, 'auth.json'), '{}\n')
  process.env.CODEX_HOME = home
  keepLogLocal()
}
/** Call from `afterAll`: removes every world and restores the environment. */
export function tearDownWorld(): void {
  // Best-effort: a reviewer's read-only candidate copy is cleared first, as the runner clears it.
  for (const root of roots) {
    cleanupAllReviewerIsolationArtifacts(join(root, 'runtime'), TASK)
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    } catch {}
  }
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  useRuntimeDir(null)
}

export async function runV2(agent: Agent, scenario: Scenario = {}): Promise<Observed> {
  const root = fixtureDir('round-decisions-')
  roots.push(root)
  const runtimeDir = join(root, 'runtime')
  mkdirSync(runtimeDir)
  useRuntimeDir(runtimeDir)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'sample.ts'), 'export const value = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  scenario.seedRepository?.(repo, git)
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  const worktree = join(repo, '.worktrees', BRANCH)
  git('worktree', 'add', '-q', '-b', BRANCH, worktree)
  scenario.seedWorktree?.(worktree, repo)
  let commits = 0
  let mainMoves = 0
  const world: World = {
    repo,
    worktree,
    runtimeDir,
    remote: git('rev-parse', 'HEAD'),
    rulingOrdinal: 0,
    briefNote: '',
    objectives: [{ id: 'O1', text: 'Do the thing.' }],
    prOpen: false,
    staged: null,
    body: `Closes #${TASK}`,
    liveRuns: [],
    bodyWrites: [],
    bodyWriteAttempts: 0,
    bodyAtCiRead: [],
    readyRuns: [],
    readyHeads: [],
    roundTestRuns: [],
    readyDeferrals: [],
    explicitRuns: [],
    namedTestRuns: [],
    requiredCiReads: [],
    reruns: [],
    baselineChecks: 0,
    parentBranchReads: [],
    evidenceWrites: [],
    evidenceLogs: [],
    evidenceWaits: [],
    openedBodies: [],
    readySignals: [],
    prsOpened: 0,
    verdictHeads: [],
    carriedPosts: [],
    ciReads: 0,
    prOpenAtReview: [],
    remoteAfterTurn: [],
    storageEnded: 0,
    gateRunsAtDeveloper: [],
    mergeableReads: [],
    git: (...args) => git('-C', worktree, ...args),
    commit: (push) => {
      commits += 1
      writeFileSync(join(worktree, 'sample.ts'), `export const value = ${commits + 1}\n`)
      git('-C', worktree, 'commit', '-q', '-am', `change ${commits}`)
      const head = git('-C', worktree, 'rev-parse', 'HEAD')
      if (push) world.remote = head
      return head
    },
    mainTip: () => git('rev-parse', 'refs/remotes/origin/main'),
    moveMain: () => {
      mainMoves += 1
      writeFileSync(join(repo, 'sample.ts'), `export const value = 'main ${mainMoves}'\n`)
      git('commit', '-q', '-am', `main moves ${mainMoves}`)
      git('update-ref', 'refs/remotes/origin/main', 'HEAD')
      return git('rev-parse', 'HEAD')
    },
    commitFiles: (files, push) => {
      for (const [file, content] of Object.entries(files)) writeFileSync(join(worktree, file), content)
      git('-C', worktree, 'add', '-A')
      git('-C', worktree, 'commit', '-q', '-m', `files ${Object.keys(files).join(', ')}`)
      const head = git('-C', worktree, 'rev-parse', 'HEAD')
      if (push) world.remote = head
      return head
    },
    moveMainWith: (files) => {
      mainMoves += 1
      for (const [file, content] of Object.entries(files)) writeFileSync(join(repo, file), content)
      git('add', '-A')
      git('commit', '-q', '-m', `main moves ${mainMoves}`)
      git('update-ref', 'refs/remotes/origin/main', 'HEAD')
      return git('rev-parse', 'HEAD')
    },
    mergeMainWith: (files, push) => {
      // A conflicting merge exits non-zero and leaves the conflict in the index for the resolution below.
      try {
        git('-C', worktree, 'merge', '--no-commit', '--no-ff', world.mainTip())
      } catch {}
      for (const [file, content] of Object.entries(files)) {
        writeFileSync(join(worktree, file), content)
        git('-C', worktree, 'add', file)
      }
      git('-C', worktree, 'commit', '-q', '--no-edit')
      const head = git('-C', worktree, 'rev-parse', 'HEAD')
      if (push) {
        world.remote = head
        world.remoteAfterTurn.push(head)
      }
      return head
    },
    approvalsOfHead: async (overrides = {}) => {
      const manifest = await task.currentManifest?.()
      if (!manifest) throw new Error('the review inputs of the worktree head could not be read')
      const lines = (verdict: string) =>
        [
          `VERDICT: ${verdict}`,
          '',
          `Judged head: ${overrides.head ?? manifest.headSha}`,
          '',
          `Objectives version: ${manifest.objectivesVersion}`,
          '',
          `Ruling ordinal: ${overrides.rulingOrdinal ?? manifest.rulingOrdinal}`,
          '',
          `Brief hash: ${manifest.briefHash ?? '(none)'}`,
          '',
          `Policy digest: ${manifest.policyDigest}`,
          '',
          `Judged base: ${manifest.baseSha ?? '(none)'}`,
          '',
          'Manifest version: 2',
          '',
          'Pause-bound ruling: (none)',
          '',
          'FINDINGS: none.'
        ].join('\n')
      return { reviewer: lines('APPROVE'), security: lines('PASS') }
    },
    mergeMain: (push, target) => {
      // A conflicting merge exits non-zero and leaves the conflict in the index for the resolution below.
      try {
        git('-C', worktree, 'merge', '--no-commit', '--no-ff', target ?? world.mainTip())
      } catch {}
      commits += 1
      writeFileSync(join(worktree, 'sample.ts'), `export const value = ${commits + 1}\n`)
      git('-C', worktree, 'add', 'sample.ts')
      git('-C', worktree, 'commit', '-q', '--no-edit')
      const head = git('-C', worktree, 'rev-parse', 'HEAD')
      if (push) {
        world.remote = head
        world.remoteAfterTurn.push(head)
      }
      return head
    }
  }
  /** Real git's answer for the remote head against the default branch, as the forge would compute it. */
  const mergeableFromGit = (): 'MERGEABLE' | 'CONFLICTING' => {
    try {
      git('merge-tree', '--write-tree', 'refs/remotes/origin/main', world.remote)
      return 'MERGEABLE'
    } catch {
      return 'CONFLICTING'
    }
  }
  const conflictingFromGit = (): string[] => {
    try {
      git('merge-tree', '--write-tree', 'refs/remotes/origin/main', world.remote)
      return []
    } catch (error) {
      return parseMergeTreeConflictFiles(String((error as { stdout?: unknown }).stdout ?? ''))
    }
  }
  // The stand-in check command the real gate step runs, with the next result in turn.
  const gates = join(root, 'gates.json')
  const gateCli = join(root, 'gate.ts')
  writeFileSync(gates, JSON.stringify(scenario.gates ?? [{ code: 0, output: 'checks passed' }]))
  writeFileSync(
    gateCli,
    `const all = await Bun.file(${JSON.stringify(gates)}).json(); const [next] = all; if (all.length > 1) await Bun.write(${JSON.stringify(gates)}, JSON.stringify(all.slice(1))); await Bun.write(${JSON.stringify(join(root, 'gate-runs'))}, String(Number(await Bun.file(${JSON.stringify(join(root, 'gate-runs'))}).text().catch(() => '0')) + 1)); console.log(next.output); process.exit(next.code)\n`
  )
  const policy: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, ...scenario.policy }
  const testPlan =
    scenario.live || scenario.namedTestCommand
      ? `\n## 9. Test Plan\n\n\`\`\`\n${scenario.namedTestCommand ?? 'bun test a.test.ts'} → 0 fail\n\`\`\`\n\n${(scenario.live ?? []).map((line) => `- **[live]** ${line}`).join('\n')}\n`
      : ''
  const brief = `# Frozen brief\n\n## Objectives\n\nO1. Do the thing.\n\n**Revision:** ${world.remote}\n${testPlan}`
  const published: Array<Record<string, unknown>> = []
  const markers: string[] = []
  const { forge, tracker } = testSides({
    checkTaskDispatchReadiness: () => ({ ready: true, output: 'ready' }),
    createTaskWorktree: () => worktree,
    findOpenPrForBranch: () => (world.prOpen ? { number: PR, branch: BRANCH } : null),
    fetchFrozenBrief: () => brief + world.briefNote,
    resolveIssueObjectives: () => ({
      objectives: world.objectives,
      text: world.objectives.map((o) => `${o.id}. ${o.text}`).join('\n'),
      version: objectivesVersion(world.objectives),
      edit: null
    }),
    fetchNewestRulingOrdinal: () => world.rulingOrdinal,
    fetchNewestScopeRulingOrdinal: () => world.scopeRulingOrdinal ?? world.rulingOrdinal,
    fetchNewestIssueRulingOrdinal: () => 0,
    fetchSourceRevision: () => 'revision',
    fetchCiConclusion: () => {
      const all = scenario.ci ?? ['green']
      const conclusion = typeof all === 'function' ? all() : (all[Math.min(world.ciReads, all.length - 1)] ?? 'green')
      world.ciReads += 1
      world.bodyAtCiRead.push(world.body)
      return conclusion
    },
    ...QUIET_FORGE_GATES,
    fetchFailedCheckWorkflowRunIds: () => scenario.failedWorkflowRunIds?.(world.ciReads) ?? [],
    fetchSettledCiConclusion: () => scenario.settledCi ?? 'green',
    // The forge's mergeability and conflicting files, as real git computes them for the remote head.
    fetchMergeableState: () => {
      const read = scenario.mergeable?.(mergeableFromGit(), world) ?? mergeableFromGit()
      world.mergeableReads.push(read)
      return read
    },
    fetchConflictingFiles: () => conflictingFromGit(),
    rerunFailedWorkflowJobs: (runId) => {
      world.reruns.push(runId)
      scenario.rerun?.(runId, world.reruns.length)
    },
    fetchFailingCheckRuns: () => {
      const runs = scenario.failingRuns ?? []
      return (typeof runs === 'function' ? runs() : runs).map((run) => ({ ...run, startedAt: null }))
    },
    fetchIssueRulingsAfterBrief: () => [],
    fetchRulings: () => [],
    fetchLoopHistory: () => ({
      rounds: [],
      totalWallMs: 0,
      totalFilesChanged: 0,
      summaryUrl: null,
      reviewGate: 'unknown',
      journalFinalized: null
    }),
    resolveHead: () => world.remote,
    // The default branch's name, answered here so a parent read never asks the repository the test sits in.
    resolveParentBranch: () => {
      world.parentBranchReads.push('main')
      return 'main'
    },
    resolveDeveloperDoctrineText: () => Promise.resolve('Execute the frozen brief.'),
    prBody: () => `Closes #${TASK}`,
    pullRequestView: () => ({ number: PR, body: `Closes #${TASK}`, headRefOid: world.remote, state: 'OPEN' }),
    publishRound: (_runtime, input) => {
      world.verdictHeads.push(input.expectedHead)
      published.push(input as unknown as Record<string, unknown>)
    }
  })
  let record: FailedTestsRecord | null = null
  // The round-test re-run a ruling resume owes, the way the driver's ruling-resume hook sets it.
  let rulingResumeOwed = false
  const makeTask = async () => {
    const fresh = await liveTaskInput({ task: TASK, agent, dryRun: false, flow: 'v2' }, repo, runtimeDir, 'v2-world', {
      fetchLabels: () => [],
      fetchTitle: () => 'A test task',
      policy: () => policy,
      forge,
      tracker,
      repository: 'attalabs/round-decisions'
    })
    fresh.checkProgram = scenario.checkProgram ?? gateCli
    fresh.bound = {
      ...fresh.bound,
      localGateControl: () => ({ control: 'local-gate', active: true, detail: '', remedy: '' }),
      probeAgentSandbox: async () => ({ ok: true }),
      // The security-scan command is the default branch's trust-anchor config: none is declared here, so no read of the real GitHub.
      resolveSecurityScanCommand: () => null,
      // The pull request body the loop reads and writes, and the live check's host.
      fetchPrBody: () => world.body,
      readLinkedTask: async () => ({ title: '[sample] 1 — Feat(sample): Do the thing', body: '' }),
      validateLiveBody: async () => null,
      updatePrBody: async (input) => {
        world.bodyWriteAttempts += 1
        if (scenario.bodyWriteFails?.(world.bodyWriteAttempts)) throw new Error('the forge refused the body write')
        world.body = input.body
        world.bodyWrites.push(input.body)
      },
      liveVendorSignedIn: () => scenario.signedIn ?? true,
      runLiveCommand: async (command) => {
        world.liveRuns.push(command)
        return scenario.liveFails?.(world.liveRuns.length)
          ? { exitCode: 1, timedOut: false, output: '2 pass\n1 fail\n' }
          : { exitCode: 0, timedOut: false, output: '3 pass\n0 fail\n' }
      },
      prepareLiveCheckout: async () => ({ cwd: worktree, dispose: () => {} }),
      // Posts a carried verdict once per head and seat, then reads it back through the gate's own extractor.
      publishCarriedVerdicts: (_runtime, input) => {
        for (const { seat, body } of input.verdicts) {
          const key = carriedVerdictEffectKey(input.judgedHead, seat)
          if (!world.carriedPosts.some((post) => post.key === key))
            world.carriedPosts.push({
              key,
              seat,
              head: input.judgedHead,
              body: scenario.carriedPostBody?.(body) ?? body
            })
          const held = world.carriedPosts.filter((post) => post.seat === seat).map((post) => post.body)
          verifyCarriedReadBack(seat, held, input.judgedHead)
        }
      }
    }
    if (scenario.clock) fresh.clock = scenario.clock
    // A mergeability the forge never resolves spends its poll budget at once.
    fresh.gatePoll = {
      gatePollMaxAttempts: scenario.ciPolls ?? 2,
      gatePollIntervalMs: 0,
      sleep: async () => scenario.onPoll?.()
    }
    // Version 2: the staged pull request, the ready push (selecting with the pre-push hook's own re-run rule) and
    // the opening, all fake; the local checks run the stand-in check command through the real step.
    fresh.flow = 'v2'
    fresh.stagedPullRequest = () => world.staged
    fresh.v2 = {
      now: scenario.now,
      runNamedTest: ({ file, name }) => {
        world.namedTestRuns.push(`${file} -t ${name}`)
        return scenario.namedTest?.(file, name) ?? { status: 0, output: '1 pass' }
      },
      readMainTip: () => world.mainTip(),
      // The scenario's pull request comments, with each carried verdict this run posted as its seat's newest.
      readPostedVerdicts: () => {
        const base = scenario.postedVerdicts?.(world) ?? null
        const newest = (seat: 'reviewer' | 'security') =>
          world.carriedPosts.filter((post) => post.seat === seat).at(-1)?.body ?? base?.[seat] ?? null
        const merged = { reviewer: newest('reviewer'), security: newest('security') }
        return base === null && world.carriedPosts.length === 0 ? null : merged
      },
      readUnconsumedSendBack: () => scenario.unconsumedSendBack?.(world) ?? null,
      readCheckExcerpt: (jobId) => scenario.jobExcerpts?.[jobId] ?? null,
      readJobSilentHost: (jobId) => scenario.silentJob?.(jobId) ?? false,
      stagedPullRequest: () => world.staged,
      findOpenPullRequest: () => (world.prOpen && !scenario.pullRequestLookupFails?.(world) ? { number: PR } : null),
      ...(scenario.readyTests !== undefined
        ? {
            readyTestsPolicy: () => {
              if (scenario.readyTests === 'unreadable') throw new Error('the default branch could not be read')
              return scenario.readyTests as { mode: 'local' } | { mode: 'ci'; workflow: string; check: string }
            },
            ...(scenario.requiredCiPolicy !== undefined
              ? {
                  requiredCiPolicy: () => {
                    if (scenario.requiredCiPolicy === 'unreadable')
                      throw new Error('the default branch could not be read')
                    return scenario.requiredCiPolicy as { workflow: string; check: string } | null
                  }
                }
              : {}),
            checkReadyBaseline: () => {
              world.baselineChecks += 1
              return scenario.baseline?.(world.baselineChecks) ?? { ok: true }
            },
            runExplicitCommands: ({ head, commands }) => {
              world.explicitRuns.push({ head, commands })
              return (
                scenario.explicit?.(world.explicitRuns.length, commands) ?? {
                  outcome: 'passed',
                  results: commands.map((command) => ({ command, outcome: 'passed' as const, output: 'ok' })),
                  wallMs: 1
                }
              )
            },
            ...(scenario.strictReader === false
              ? {}
              : {
                  readRequiredCi: ({ head }: { head: string }) => {
                    world.requiredCiReads.push(head)
                    const all = scenario.requiredCi ?? []
                    const entry = all[Math.min(world.requiredCiReads.length - 1, all.length - 1)]
                    if (entry === undefined)
                      return {
                        state: 'green' as const,
                        identity: {
                          head,
                          workflow: '.github/workflows/ci.yml',
                          check: 'Vinaya CI',
                          runId: 1,
                          runAttempt: 1,
                          checkRunId: 2,
                          url: null
                        }
                      }
                    return typeof entry === 'function' ? entry(head) : entry
                  }
                })
          }
        : {}),
      ...(scenario.roundTests
        ? {
            runRoundTests: ({ head }: { head: string }) => {
              world.roundTestRuns.push(head)
              return scenario.roundTests!(world.roundTestRuns.length, head)
            }
          }
        : {}),
      ...(scenario.roundTestsSetting ? { roundTestsSetting: scenario.roundTestsSetting } : {}),
      readContinuation: () => scenario.continuation ?? null,
      takeRulingResume: () => {
        const owed = rulingResumeOwed
        rulingResumeOwed = false
        return owed
      },
      runReadyGate: ({ head, signal, deferTests }) => {
        world.readyHeads.push(head)
        world.readySignals.push(signal !== undefined)
        world.readyDeferrals.push(deferTests === true)
        if (deferTests === true) {
          // The hook ran its cheap gates and deferred: no selection, no test run, no record of one.
          world.readyRuns.push([])
          return {
            passed: true,
            output: 'vinaya pre-push: tests deferred to required CI',
            selection: null,
            failed: [],
            wallMs: 5,
            localTests: 'deferred' as const,
            requiredCi: { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
          }
        }
        if (scenario.noLocalTests) {
          // The hook ran every gate and printed its marker: no selection, no test run, no record of one.
          world.readyRuns.push([])
          return {
            passed: true,
            output: 'vinaya pre-push: no local tests (no test runner declared at .vinaya/test-runner)',
            selection: null,
            failed: [],
            wallMs: 5,
            localTests: 'none' as const
          }
        }
        const refusal = scenario.hookRefuses?.(world.readyRuns.length + 1) ?? null
        if (refusal !== null) {
          // The hook stopped ahead of its tests: nothing selected, no record written.
          world.readyRuns.push([])
          return { passed: false, output: refusal, selection: null, failed: 'all' as const, wallMs: 5 }
        }
        const note = chooseTests({
          record,
          head,
          branch: BRANCH,
          recordIsAncestor: true,
          fullSelection: ALL_TESTS,
          affectedSince: record === null ? [] : (scenario.affectedSince ?? []),
          exists: () => true
        })
        world.readyRuns.push(note.selected)
        if (scenario.readyTimesOut?.(world.readyRuns.length)) {
          // A stopped run leaves no complete failure record: the next ready push runs its full selection.
          record = null
          return {
            passed: false,
            output: 'timed out',
            selection: null,
            failed: 'all',
            wallMs: 5,
            timedOut: true,
            limitMinutes: policy.readyPushTimeoutMinutes ?? DEFAULT_READY_PUSH_TIMEOUT_MINUTES,
            selectedCount: note.selected.length
          }
        }
        const failing = scenario.failingTests?.(world.readyRuns.length) ?? []
        const failed = note.selected.filter((file) => failing.includes(file))
        record = recordFromRun(failed.length > 0 ? 'failed' : 'passed', failed, head, BRANCH, new Date(0))
        return {
          passed: failed.length === 0,
          output: failed.map((file) => `  ${file}: fails`).join('\n'),
          selection: note,
          failed,
          wallMs: 5
        }
      },
      openPullRequest: (staged) => {
        world.openedBodies.push(staged.body)
        world.body = staged.body
        world.prOpen = true
        world.prsOpened += 1
        return { ok: true, pr: PR }
      },
      endStoragePushes: () => {
        world.storageEnded += 1
      },
      log: (line) => {
        world.evidenceLogs.push(line)
      },
      sleep: async (ms) => {
        world.evidenceWaits.push(ms)
      },
      writeEvidence: ({ pr, head }) => {
        world.evidenceWrites.push({ pr, head })
        return scenario.evidenceResult?.(world.evidenceWrites.length) ?? { ok: true }
      },
      ...scenario.v2?.(world)
    }
    return fresh
  }
  let task = await makeTask()
  await scenario.setUp?.(world)
  if (scenario.attachAtRound !== undefined) {
    world.prOpen = true
    task.seedRound?.(scenario.attachAtRound)
  }
  if (scenario.priorRetries !== undefined)
    writePauseState(runtimeDir, {
      task: TASK,
      round: 1,
      head: world.remote,
      branch: BRANCH,
      prNumber: PR,
      reason: 'infrastructure',
      detail: 'an earlier pause',
      pausedAt: new Date().toISOString(),
      agent,
      infrastructureRetries: scenario.priorRetries
    })
  const steps: Observed['steps'] = []
  let control = createRunControl()
  let interrupted = false
  let restartRuns = 0
  const actions = (): ActionRegistry =>
    Object.fromEntries(
      Object.entries({ ...createActions(task), ...createV2Actions(task) }).map(([name, action]) => [
        name,
        async (context: Parameters<typeof action>[0]) => {
          const result = await action(context)
          steps.push({ node: context.nodeId, exitCode: result.exitCode, stdout: result.stdout ?? '' })
          scenario.after?.[context.nodeId]?.(world)
          if (!interrupted && scenario.restartAfter?.step === context.nodeId) {
            restartRuns += 1
            if (restartRuns >= (scenario.restartAfter.occurrence ?? 1)) {
              interrupted = true
              control.halt('the driver stopped mid-round')
            }
          }
          return result
        }
      ])
    )
  const pauseDetails: string[] = []
  const handoffDeps: HandoffDeps = {
    ...liveHandoffDeps(() => {}),
    // No spent budget to report, so a pause for the request limit asks no forge for its reset.
    rateLimitReader: () => '{"resources":{}}',
    postPauseComment: (_task, _round, _head, _pr, reason, detail) => {
      pauseDetails.push(detail ?? '')
      markers.push(pauseMarker(reason))
      return { attempts: 1, posted: true }
    },
    postIssuePauseComment: async (_task, _branch, _round, reason, detail) => {
      pauseDetails.push(detail ?? '')
      markers.push(pauseMarker(reason))
      return { attempts: 1, posted: true }
    }
  }
  const spawns: Record<Role, number> = { developer: 0, 'code-reviewer': 0, 'security-reviewer': 0 }
  const prompts: Record<Role, string[]> = { developer: [], 'code-reviewer': [], 'security-reviewer': [] }
  const developerSchemas: Array<Record<string, unknown>> = []
  const launchDirectories: Record<Role, string[]> = { developer: [], 'code-reviewer': [], 'security-reviewer': [] }
  const sessionIds: Record<Role, string[]> = { developer: [], 'code-reviewer': [], 'security-reviewer': [] }
  const rawEvents: Array<Record<string, unknown>> = []
  const facts = (): DeveloperPromptFacts => ({
    flow: 'v2',
    cliInvocation: 'bun apps/cli/src/index.ts',
    scratch: '/scratch',
    platform: 'linux',
    brief,
    objectives: { objectives: world.objectives, version: objectivesVersion(world.objectives) },
    rulings: [],
    rulingOrdinal: world.rulingOrdinal,
    policy,
    baseSha: world.remote,
    headSha: world.remote,
    sources: { block: null, evidence: [] },
    round: task.reviewRound(),
    doctrine: 'Execute the frozen brief.',
    issueRulings: [],
    keptWork: null,
    resume: { task: TASK, branch: BRANCH, worktree, remoteHead: world.remote },
    heldReview: null
  })
  const sockets = new Map<string, string>()
  const devTools = engineLiveDevToolsContext({
    branch: BRANCH,
    worktreePath: worktree,
    task: TASK,
    runtimeDir,
    agent,
    repo: null,
    round: () => task.reviewRound(),
    enginePublication: {
      remoteUrl: repo,
      readHead: () => world.remote,
      push: () => {
        throw new Error('the fixture publishes through its own forge')
      }
    }
  }).context
  const engineOptions = (): EngineRunOptions => ({
    args: { task: TASK, agent, dryRun: false, flow: 'v2' },
    process: PROCESS,
    repoRoot: repo,
    runtimeDir,
    loopId: 'round-decisions',
    taskInput: task,
    handoffDeps,
    ...(scenario.recoverHeld === true
      ? {
          lifecycle: {
            recovery: liveRecovery({
              args: { task: TASK, agent, dryRun: false, flow: 'v2' },
              runtimeDir,
              taskInput: task,
              forge,
              repo: { owner: 'attalabs', repo: 'round-decisions' }
            })
          }
        }
      : {}),
    actions: actions(),
    control,
    sink: {
      log: (event) => {
        rawEvents.push(event as Record<string, unknown>)
        scenario.onEvent?.(event as Record<string, unknown>)
      },
      drain: async () => {}
    },
    ...(scenario.loseDeveloperToolsAt === undefined ? {} : { hostKey: `world-${basename(root)}` }),
    startHost: async ({ socketPath, role }) => {
      if (scenario.loseDeveloperToolsAt === undefined) return { close: async () => {} }
      mkdirSync(dirname(socketPath), { recursive: true })
      writeFileSync(socketPath, 'listening')
      sockets.set(role, socketPath)
      return {
        close: async () => {
          rmSync(socketPath, { force: true })
        }
      }
    },
    devToolsContext: devTools,
    out: () => {},
    developerFacts: async () => facts(),
    spawnFn: (_command, args, options) => {
      const role = roleOf(agent, args, options?.env)
      scenario.onLaunchEnv?.({ ...options?.env })
      if (role === 'developer') {
        const inline = args.indexOf('--json-schema')
        developerSchemas.push(
          JSON.parse(
            inline === -1 ? readFileSync(args[args.indexOf('--output-schema') + 1]!, 'utf8') : args[inline + 1]!
          )
        )
      }
      spawns[role] += 1
      const attempt = spawns[role]
      if (role === 'developer' && attempt === scenario.loseDeveloperToolsAt)
        rmSync(sockets.get('developer')!, { force: true })
      const sessionId = `${agent}-${role}-${attempt}`
      launchDirectories[role].push(options?.cwd ?? '')
      sessionIds[role].push(sessionId)
      return stubChild(agent, sessionId, (prompt) => {
        prompts[role].push(prompt)
        if (role === 'developer') {
          world.gateRunsAtDeveloper.push(
            existsSync(join(root, 'gate-runs')) ? Number(readFileSync(join(root, 'gate-runs'), 'utf8')) : 0
          )
          const launch = scenario.developer?.(attempt, world)
          return (
            launch ?? {
              output: confident(90, handoffIds(prompt)),
              // A storage push of the commit, and the pull request staged rather than opened.
              act: () => {
                world.commit(true)
                world.staged = { title: 'Feat(sample): Do the thing', body: scenario.stagedBody ?? `Closes #${TASK}` }
                world.remoteAfterTurn.push(world.remote)
              }
            }
          )
        }
        world.prOpenAtReview.push(world.prOpen)
        const chosen = scenario.reviewer?.(role, attempt, world, prompt) ?? 'approve'
        if (chosen === 'approve' || chosen === 'request-changes')
          return { output: review(role, prompt, world, chosen === 'request-changes') }
        return chosen
      })
    }
  })
  let driverLegs = 1
  let result = await runEngine(engineOptions())
  if (scenario.restartAfter) {
    if (!interrupted || result.exitCode !== 2) throw new Error('the first driver did not stop at its checkpoint')
    scenario.restartAfter.beforeResume({ checkpointFile: checkpointPath(runDirectory(runtimeDir, TASK)) })
    if (scenario.restartAfter.rulingResume === true) rulingResumeOwed = true
    task = await makeTask()
    control = createRunControl()
    driverLegs += 1
    result = await runEngine(engineOptions())
  }
  if (scenario.continueAfterPause) {
    for (let pause = 1; pause <= (scenario.continueAfterPause.resumes ?? 1); pause += 1) {
      const legTrace = JSON.parse(readFileSync(result.tracePath, 'utf8')) as RunTrace
      if (legTrace.outcome !== 'paused') throw new Error(`driver leg ${driverLegs} did not end paused`)
      scenario.continueAfterPause.beforeResume(pause)
      // The earlier driver's process is this one, so its lock reads as a live driver; a real resume starts in a new process.
      clearDriverLock(runtimeDir, TASK)
      task = await makeTask()
      control = createRunControl()
      driverLegs += 1
      result = await runEngine(engineOptions())
    }
  }
  const trace = JSON.parse(readFileSync(result.tracePath, 'utf8')) as RunTrace
  const gateRuns = existsSync(join(root, 'gate-runs')) ? Number(readFileSync(join(root, 'gate-runs'), 'utf8')) : 0
  return {
    trace,
    world,
    spawns,
    prompts,
    developerSchemas,
    launchDirectories,
    sessionIds,
    rawEvents,
    events: rawEvents.map((event) => `${String(event.kind)}/${String(event.event)}`),
    steps,
    markers,
    pauseDetails,
    published,
    gateRuns,
    outcome: trace.outcome === 'paused' ? `pause:${trace.pauseReason}` : trace.outcome,
    driverLegs
  }
}

/** The records one step left, parsed, in the order it ran; a refusal's plain-text output is no record. */
export const records = (observed: Observed, node: string) =>
  observed.steps
    .filter((step) => step.node === node)
    .flatMap((step) => {
      try {
        return [JSON.parse(step.stdout) as Record<string, any>]
      } catch {
        return []
      }
    })
