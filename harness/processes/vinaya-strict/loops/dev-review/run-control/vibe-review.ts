import { followPullRequest } from '@attalabs/vinaya-log-sdk/forge'
import type { LogHandle } from '@attalabs/vinaya-log-sdk/writer'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ghApiGet, ghApiPost } from '@harness/kernel/adapters/code-host/github/gh.js'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue.js'
import { findCredentialPatterns } from '@harness/kernel/isolation/worker-boundary.js'
import { runRecorder } from '@harness/kernel/log/run-recorder.js'
import { sourceStoreDir } from '@harness/kernel/source-manifest.js'
import { devToolsSocketPath } from '@harness/kernel/tools/dev-tools-registration.js'
import { reviewerDevToolContext } from '@harness/kernel/tools/dev-tools-server.js'
import { createReadSourceTool } from '@harness/kernel/tools/read-source.js'
import {
  prepareSources,
  realSourceProviderDeps,
  RequiredSourcesUnavailable
} from '@harness/kernel/tools/source-provider.js'
import type { ReviewResult } from '@harness/workflow/executing/code-reviewer/review-result.js'
import {
  createVinayaReviewInputStager,
  reviewerRulings,
  type VinayaReviewInputStager
} from '@harness/workflow/executing/review-input.js'
import { resolveRoleDoctrineText } from '@harness/workflow/integration/roles/plan.js'
import { loadTrustAnchorConfig } from '@harness/workflow/integration/config/compose.js'
import { detectVendoredVinaya } from '@harness/workflow/tools/self-host.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { label } from '@harness/workflow/tools/task-contract/forge/labels.js'
import { quietRepositoryTracker, type TrackerSource } from '@harness/workflow/tools/task-contract/forge/task-tracker.js'
import { REGION_PREFIXES } from '@harness/workflow/tools/legacy-markers.js'
import {
  checkReviewGate,
  decideVibeReviewScope,
  newestVerdictBodies,
  type PostedVerdictBodies,
  type ReviewGateComment,
  type ReviewGateInput,
  type VibeReviewScope
} from '@harness/workflow/tools/review-gate.js'
import { fetchFromOrigin, type OwnPatchOptions, ownPatchReader } from '@harness/kernel/connectors/git/patch-id.js'
import { extractSourceRevision } from '@harness/workflow/tools/task-contract/brief-render.js'
import { frozenBriefContent, parseBriefMarkerVersion } from '@harness/workflow/tools/task-contract/brief-validation.js'
import { resolveModelFromRationale } from '@harness/workflow/tools/task-contract/dispatch-task.js'
import type { Objective } from '@harness/workflow/tools/task-contract/objectives.js'
import {
  briefHash,
  buildReviewInputManifest,
  compareManifest,
  manifestAsEchoed,
  type ReviewInputManifest
} from '@harness/workflow/tools/task-contract/review-input-manifest.js'
import { parseTaskBranchIdentity } from '@harness/workflow/tools/task-contract/task-branch-identity.js'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label.js'
import {
  noneFoundClaimCitesScanCheck,
  opensNoneFoundClaim,
  readSecretScan,
  SECRET_SCAN_CHECK,
  type SecretScanResult,
  secretScanStatusFromJobLog,
  secretScanRegistration,
  settleSecretScan,
  stripSecretsLabel,
  verifyPostedCodeReview,
  verifyPostedSecurity
} from '../bin/review-post.js'
import { dispatchRole } from '../dispatch/dispatch.js'
import { assembleReviewGateInput } from '../review-gate-input.js'
import {
  fetchFrozenBrief,
  fetchTaskComments,
  type ObjectivesResolution,
  readTaskLabels,
  fetchIssueRulingsAfterBrief,
  fetchRulings,
  NO_SOURCE_REVISION,
  resolveIssueObjectives
} from '../driver/developer-dispatch.js'
import { defaultStartDevTools } from '../driver/developer-defaults.js'
import { fetchCiConclusion } from '../driver/gate-reading.js'
import { defaultRunSecurityScanSubprocess } from '../driver/git-defaults.js'
import {
  decideSecurityScan,
  reviewerSourceFacts,
  type ReviewerPromptFacts,
  type SecurityScanOutcome
} from '../driver/reviewer-dispatch.js'
import { cleanupReviewerIsolationForRound, type reviewerCandidateInputPaths } from '../driver/reviewer-isolation.js'
import { dispatchReviewerRole } from '../driver/reviewer-turn.js'
import { resolveTrustAnchorSecurityScanCommand } from '../driver/security-scan-command.js'

export { secretScanStatusFromJobLog }

const ROUND = 1
const REPO_API = 'repos/{owner}/{repo}'

type PullRequest = {
  state: string
  body: string
  headRefName: string
  headRefOid: string
  baseRefName: string
  isCrossRepository: boolean
}

type ScanResult = SecretScanResult

/** The code host's answer on whether a pull request merges: the commit it is about, its base and the default branch. */
export type MergeReading = { mergeable: string; head: string; base: string; defaultBranch: string | null }

/**
 * The default branch's name when the code host reports that the pull request conflicts with it at `head`, else `null`:
 * an answer that is not settled, is about another commit or cannot be read states no conflict.
 */
export function conflictedBranch(read: () => MergeReading, head: string): string | null {
  try {
    const { mergeable, head: answered, base, defaultBranch } = read()
    return mergeable === 'CONFLICTING' && answered === head && base === defaultBranch ? defaultBranch : null
  } catch {
    return null
  }
}

/** What a conflicting pull request is, as both vibe commands say it. */
export function conflictStatement(pr: number, defaultBranch: string): string {
  return `Pull request #${pr} conflicts with the default branch \`${defaultBranch}\`, and the code host starts no pull request checks while it does.`
}

/** The answer where no scan can start: the conflict, then the next step. `ship` is `null` where no ship applies. */
export function conflictAnswer(
  pr: number,
  defaultBranch: string,
  ship: { command: string; agent: 'claude' | 'codex' } | null
): string {
  const next =
    ship === null
      ? `Bring \`${defaultBranch}\` into the pull request's branch, resolve the conflict, commit, push the merge and run the review again.`
      : `Bring \`${defaultBranch}\` into your branch, resolve the conflict, commit and run \`${ship.command} vibe ship --agent ${ship.agent}\`.`
  return `${conflictStatement(pr, defaultBranch)} ${next}`
}

/** How this repository runs the CLI: from its own source where it carries it, else the installed `vinaya`. */
export function vinayaCommand(cwd: string): string {
  let top: string
  try {
    top = shell('git', ['rev-parse', '--show-toplevel'], cwd).trim()
  } catch {
    return 'vinaya'
  }
  const vendored = detectVendoredVinaya(top)
  const source = vendored && join(vendored.dir, 'src', 'index.ts')
  return source && existsSync(join(top, source)) ? `bun ${source}` : 'vinaya'
}

/** One read of the pull request's mergeability; the default branch is read only for a reported conflict. */
export function readMergeReading(pr: number): MergeReading {
  const read = JSON.parse(shell('gh', ['pr', 'view', String(pr), '--json', 'mergeable,headRefOid,baseRefName'])) as {
    mergeable: string
    headRefOid: string
    baseRefName: string
  }
  const defaultBranch =
    read.mergeable === 'CONFLICTING' ? (resolveRemoteDefaultBranch(process.cwd())?.branch ?? null) : null
  return { mergeable: read.mergeable, head: read.headRefOid, base: read.baseRefName, defaultBranch }
}

function scanProblem(scan: { status: 'absent' | 'pending' | 'fail' | 'unregistered' }, head: string): string {
  return `${SECRET_SCAN_CHECK} is ${scan.status === 'fail' ? 'failing' : scan.status} on ${head}.`
}

type ReviewCheckout = {
  stager: VinayaReviewInputStager
  sourceStore: string
  changedPaths: () => string[]
  close: () => void
}

/** The reviewer seats of a vibe review, as the dispatch names them. */
type ReviewerSeat = 'code-reviewer' | 'security'

/**
 * Why a vibe review stopped, as the end and the exit of its run record it. The kind is decided where the failure is
 * thrown, never read from its message; `review_failed` is every failure with no code of its own.
 */
type StopCode =
  | 'review_refused'
  | 'review_missing'
  | 'secret_scan_not_passed'
  | 'source_unavailable'
  | 'input_changed'
  | 'publisher_not_allowed'
  | 'verdict_not_posted'
  | 'review_failed'

/** A stop of a vibe review whose kind is known where it is thrown. */
class ReviewStop extends Error {
  constructor(
    readonly code: StopCode,
    message: string
  ) {
    super(message)
  }
}

/** The run a vibe review records: its start, its verdicts, its end and its exit, and the send of what was written. */
type ReviewRunLog = {
  run: {
    started: (options: {
      process: string
      work: { ref: string; title?: string }
      seats: { seat: string; model?: string }[]
    }) => unknown
    ended: (options: { outcome?: 'ready' | 'stopped'; errorType?: string }) => void
    exited: (detail: { kind: 'finished' | 'error'; code?: number; errorType?: string }) => void
  }
  review: Pick<LogHandle['review'], 'verdicts'>
  flush: () => Promise<void>
}

type VibeReviewDeps = {
  readPr: (pr: number) => PullRequest
  /** The repository the review runs in, as `owner/repo`; `undefined` when it cannot be read. */
  readRepository: () => string | undefined
  /** The linked Issue's title, read from the same repository and Issue number; `undefined` when it cannot be read. */
  readTitle: (repository: string, issue: number) => string | undefined | Promise<string | undefined>
  /** The model each reviewer seat runs on, as the dispatch model selection gives it; absent when none is known. */
  resolveModels: (agent: 'claude' | 'codex', brief: string) => Partial<Record<ReviewerSeat, string>>
  /** The Log handle the review's run is recorded on; `undefined` when nothing is recorded. */
  openRun: (input: { runId: string; repository: string; workRef: string }) => ReviewRunLog | undefined
  /** Hands the pull request over, to be followed in the Log until it is merged or closed. */
  follow: (input: { runId: string; repository: string; pr: number; workRef: string; workflow: string }) => Promise<void>
  readBrief: (task: number) => string | Promise<string>
  readGate: typeof assembleReviewGateInput
  readObjectives: (task: number) => ObjectivesResolution | Promise<ObjectivesResolution>
  readRulings: (task: number, pr: number) => string[] | Promise<string[]>
  /** `registered` is one reading of whether the repository registers the scan, shared by the polls that pass it. */
  readScan: (pr: number, branch: string, head: string, registered?: () => boolean) => ScanResult
  /** Blocking sleep between reads of a pending scan; the live one really waits. */
  sleep?: (ms: number) => void
  /** Bound, in milliseconds, on waiting for a pending scan; the shared default when absent. */
  scanWaitBoundMs?: number
  /** Read only when the scan is absent, to say whether a conflict is why. */
  readMerge: (pr: number) => MergeReading
  /** Whether the task Issue is a vibe Issue, which `vibe ship` may rewrite; false when it cannot be read. */
  isVibeIssue: (task: number) => boolean | Promise<boolean>
  /** How this repository runs the CLI. */
  cliCommand: () => string
  readCi: typeof fetchCiConclusion
  scanConfig: (candidate: string, changedPaths: () => string[]) => SecurityScanOutcome
  prepareSources: typeof prepareSources
  startTools: typeof defaultStartDevTools
  readActor: () => Promise<string>
  /** Every comment on the task Issue, with its author; throws when they cannot be read. */
  readIssueComments: (task: number) => ReviewGateComment[] | Promise<ReviewGateComment[]>
  /** The git reads the review's scope is decided by, against the base the manifest froze. */
  readChange: (base: string) => ChangeReader
  checkout: (input: {
    pr: number
    task: number
    candidate: PullRequest
    manifest: ReviewInputManifest
    brief: string
    priorFindings: string
    /** The staged diff file's text for a review of the change; `null` stages the whole pull request's diff. */
    changeDiff: string | null
  }) => ReviewCheckout
  dispatch: typeof dispatchRole
  resolveDoctrine: typeof resolveRoleDoctrineText
  post: (pr: number, body: string) => number
  readComment: (id: number) => ReviewGateComment
}

function shell(binary: string, args: string[], cwd?: string): string {
  return execFileSync(binary, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function readPr(pr: number): PullRequest {
  return JSON.parse(
    shell('gh', ['pr', 'view', String(pr), '--json', 'state,body,headRefName,headRefOid,baseRefName,isCrossRepository'])
  ) as PullRequest
}

export function reviewWorktreeArgs(path: string, head: string): string[] {
  return ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', path, head]
}

function checkoutReview({
  pr,
  task,
  candidate,
  manifest,
  brief,
  priorFindings,
  changeDiff
}: Parameters<VibeReviewDeps['checkout']>[0]): ReviewCheckout {
  const root = mkdtempSync(join(tmpdir(), 'vinaya-vibe-review-'))
  const worktreePath = join(root, 'judged')
  let added = false
  const close = () => {
    cleanupReviewerIsolationForRound(root, task, ROUND)
    try {
      if (added) shell('git', ['worktree', 'remove', '--force', worktreePath])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  try {
    const { headSha, baseSha } = manifest
    if (!baseSha) throw new Error('The pull request base could not be resolved.')
    shell('git', [
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      'origin',
      `refs/pull/${pr}/head`,
      `refs/heads/${candidate.baseRefName}`
    ])
    // Compute the candidate's own patch before staging. A diff read failure
    // must refuse this command instead of dispatching with a placeholder.
    // A review of the change stages that change instead; the changed paths below stay the whole pull request's.
    const base = shell('git', ['merge-base', baseSha, headSha]).trim()
    const diff =
      changeDiff === null ? shell('git', ['diff', '--no-ext-diff', '--no-textconv', base, headSha, '--']) : changeDiff
    shell('git', reviewWorktreeArgs(worktreePath, headSha))
    added = true
    const stager = createVinayaReviewInputStager({
      root,
      task,
      worktreePath,
      judgedHead: () => headSha,
      readHead: (path) => shell('git', ['rev-parse', 'HEAD'], path).trim(),
      baseOf: () => base,
      brief: () => brief,
      prBody: () => candidate.body,
      diff: () => diff,
      priorFindings: () => priorFindings
    })
    return {
      stager,
      sourceStore: sourceStoreDir(root, task),
      changedPaths: () =>
        shell('git', ['diff', '--name-only', '--no-renames', '-z', base, headSha, '--']).split('\0').filter(Boolean),
      close
    }
  } catch (error) {
    close()
    throw error
  }
}

/** The git reads a vibe review's scope is decided by: ancestry, and the pull request's own patches against one base. */
export type ChangeReader = {
  isAncestor: (ancestor: string, head: string) => boolean | null
  patchIdOf: (sha: string) => string | null
  interdiff: (before: string, after: string) => string | null
}

/**
 * The scope reads against `base`, the base the review-input manifest froze: `git merge-base --is-ancestor` for
 * ancestry (`null` on any answer but yes or no), and `ownPatchReader` for the own patches and the change between them.
 * Each revision is fetched once, through `options.fetch`, before it is read.
 */
export function gitChangeReader(base: string, options: OwnPatchOptions = {}): ChangeReader {
  const fetched = new Set<string>()
  const fetchOnce = (rev: string): void => {
    if (fetched.has(rev)) return
    fetched.add(rev)
    try {
      options.fetch?.(rev)
    } catch {
      // Non-fatal on its own: the object may already be local. The reads are the real test.
    }
  }
  const patches = ownPatchReader(base, { ...(options.cwd === undefined ? {} : { cwd: options.cwd }), fetch: fetchOnce })
  return {
    isAncestor: (ancestor, head) => {
      fetchOnce(ancestor)
      fetchOnce(head)
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', ancestor, head], {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          stdio: ['ignore', 'ignore', 'ignore']
        })
        return true
      } catch (error) {
        return (error as { status?: unknown }).status === 1 ? false : null
      }
    },
    patchIdOf: patches.patchIdOf,
    interdiff: patches.interdiff
  }
}

/** The hash of every brief a configured Principal froze on the Issue, in either marker spelling, oldest first. */
export function frozenBriefHashes(comments: readonly ReviewGateComment[], principals: readonly string[]): string[] {
  const hashes: string[] = []
  for (const comment of comments) {
    if (!isPrincipal(comment.author, principals as string[])) continue
    const version = parseBriefMarkerVersion(comment.body.split('\n')[0] ?? '')
    if (version !== null) hashes.push(briefHash(frozenBriefContent(comment.body, version)))
  }
  return hashes
}

type ChangeScope = Extract<VibeReviewScope, { kind: 'change' }>

/** The outcomes added after the approval, as the staged files and the prompt name them. */
function addedOutcomes(scope: ChangeScope): string {
  return scope.newObjectiveIds.length === 0
    ? 'No outcome was added after the approval.'
    : `Outcomes added after the approval, each judged in full: ${scope.newObjectiveIds.join(', ')}.`
}

/** The staged diff file of a review of the change: what it holds, then the change itself, or that the code is unchanged. */
export function vibeChangeDiff(scope: ChangeScope, head: string): string {
  if (scope.interdiff === null) {
    return [
      '# The change since both approvals',
      '',
      `Both reviewers approved ${scope.judgedHead}, an earlier commit of this pull request. The pull request's own patch carries the same lines at ${scope.judgedHead} and at ${head}: its code is unchanged. Every file of ${head} is in the staged candidate.`,
      '',
      addedOutcomes(scope),
      ''
    ].join('\n')
  }
  return [
    '# The change since both approvals',
    '',
    `Both reviewers approved ${scope.judgedHead}, an earlier commit of this pull request. Below is the change between the pull request's own patch at ${scope.judgedHead} and at ${head}: each own patch is the zero-context diff from its own merge base with the default branch, with line positions left out, so no line the default branch alone brought in appears here. Every file of ${head} is in the staged candidate.`,
    '',
    scope.interdiff,
    ''
  ].join('\n')
}

/** The staged prior-findings file of a review of the change: how the change is judged, then both approvals as posted. */
export function vibeChangeBaseline(
  scope: ChangeScope,
  approvals: { reviewer: string; security: string },
  head: string
): string {
  return [
    '# The approvals this change is judged against',
    '',
    `These two approvals judged ${scope.judgedHead}. The staged diff file holds the change from there to ${head}. Each outcome result below that the change does not touch stays as recorded; each outcome the change touches is judged again against ${head}. ${addedOutcomes(scope)} The verdict is for ${head}.`,
    '',
    '## The code review, as posted',
    '',
    approvals.reviewer,
    '',
    '## The security review, as posted',
    '',
    approvals.security,
    ''
  ].join('\n')
}

/** The one prompt paragraph of a review of the change: what the staged files hold, and what is judged. */
export function vibeChangeParagraph(
  scope: ChangeScope,
  head: string,
  paths: ReturnType<typeof reviewerCandidateInputPaths> | null
): string {
  const diffFile = paths === null ? 'The staged diff file' : `The staged diff file (${paths.diff})`
  const priorFile =
    paths === null ? 'the staged prior-findings file' : `the staged prior-findings file (${paths.priorFindings})`
  const holds =
    scope.interdiff === null
      ? `says the pull request's own code is unchanged from ${scope.judgedHead} to ${head}`
      : `holds only the change from the pull request's own patch at ${scope.judgedHead} to its own patch at ${head}, with no line the default branch alone brought in`
  return `## This review judges the change since an approval\n\nBoth reviewers approved ${scope.judgedHead}, an earlier commit of this pull request. ${diffFile} ${holds}; ${priorFile} holds both approvals and their findings as posted. The staged candidate holds every file of ${head}. ${addedOutcomes(scope)} Keep each outcome result the change does not touch, judge again each outcome the change touches, and return a verdict for ${head}.\n`
}

/** The comment a review of the change leaves once its verdict pair is verified: the commit it started from, and no verdict line. */
export const VIBE_CHANGE_COMMENT_MARKER = '<!-- vinaya:vibe:change-reviewed -->'

export function vibeChangeComment(judgedHead: string, head: string): string {
  return `${VIBE_CHANGE_COMMENT_MARKER}\nThis vibe review started from ${judgedHead}, the commit both earlier approvals name, and judged the change from there to ${head}.`
}

/** Who is signed in, as the tracker answers; rejects when it cannot be read, so nothing is published. */
export function trackerActor(source: TrackerSource = quietRepositoryTracker): () => Promise<string> {
  return async () => (await source()).authenticatedUser()
}

/** An Issue's title as the tracker holds it; `undefined` when there is none or it cannot be read. */
export function trackerTitle(source: TrackerSource = quietRepositoryTracker): VibeReviewDeps['readTitle'] {
  return async (repository, issue) => {
    try {
      const title = (await (await source(repository)).getTask(String(issue)))?.title.trim()
      return title ? title : undefined
    } catch {
      return undefined
    }
  }
}

const LIVE: VibeReviewDeps = {
  readPr,
  readRepository: () => {
    try {
      return shell('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim() || undefined
    } catch {
      return undefined
    }
  },
  readTitle: trackerTitle(),
  resolveModels: (agent, brief) => {
    const model = resolveModelFromRationale(agent, brief, undefined)
    return model === undefined ? {} : { 'code-reviewer': model, security: model }
  },
  openRun: ({ runId, repository, workRef }) => {
    const recorder = runRecorder()
    const log = recorder.handle(runId, repository, workRef)
    return log === undefined ? undefined : { run: log.run, review: log.review, flush: () => recorder.drain() }
  },
  follow: async (input) => {
    await followPullRequest({ repoRoot: shell('git', ['rev-parse', '--show-toplevel']).trim(), ...input })
  },
  readBrief: fetchFrozenBrief,
  readGate: assembleReviewGateInput,
  readObjectives: resolveIssueObjectives,
  readRulings: (task, pr) => reviewerRulings({ task, prNumber: pr, fetchIssueRulingsAfterBrief, fetchRulings }),
  readScan: readSecretScan,
  readMerge: readMergeReading,
  isVibeIssue: async (task) => {
    try {
      return (await readTaskLabels(task)).includes(label('vibe'))
    } catch {
      return false
    }
  },
  cliCommand: () => vinayaCommand(process.cwd()),
  readCi: fetchCiConclusion,
  scanConfig: (candidate, changedPaths) => {
    try {
      return decideSecurityScan({
        command: resolveTrustAnchorSecurityScanCommand(loadTrustAnchorConfig),
        changedPaths: changedPaths(),
        candidateDir: candidate,
        runScan: defaultRunSecurityScanSubprocess
      })
    } catch (error) {
      return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) }
    }
  },
  prepareSources,
  startTools: defaultStartDevTools,
  readActor: trackerActor(),
  readIssueComments: async (task) =>
    (await fetchTaskComments(task, 'vibe review')).map(({ body, author }) => ({ body, author })),
  readChange: (base) => gitChangeReader(base, { fetch: fetchFromOrigin }),
  checkout: checkoutReview,
  dispatch: dispatchRole,
  resolveDoctrine: resolveRoleDoctrineText,
  post: (pr, body) => ghApiPost<{ id: number }>(`${REPO_API}/issues/${pr}/comments`, { body }).id,
  readComment: (id) => {
    const comment = ghApiGet<{ body: string; user: { login: string } | null }>(`${REPO_API}/issues/comments/${id}`)
    return { body: comment.body, author: comment.user?.login ?? null }
  }
}

function gateInput(deps: VibeReviewDeps, pr: number): ReviewGateInput {
  const gate = deps.readGate(pr)
  if (!gate.ok) throw new Error(gate.failure.message)
  return gate.input
}

function buildManifest(gate: ReviewGateInput, brief: string): ReviewInputManifest {
  if (!gate.baseSha || !gate.policy) throw new Error('The merge gate could not resolve the base or review policy.')
  const manifest = buildReviewInputManifest({
    headSha: gate.headSha,
    baseSha: gate.baseSha,
    briefContent: brief,
    objectivesVersion: gate.objectivesVersion,
    rulingOrdinal: gate.rulingOrdinal,
    pauseBoundRuling: gate.pauseBoundRuling ?? null,
    policy: gate.policy
  })
  if (manifest.briefHash !== gate.briefHash)
    throw new ReviewStop('input_changed', 'The frozen brief does not match the merge gate input.')
  return manifest
}

function requireSamePr(current: PullRequest, judged: PullRequest): void {
  if (current.state !== 'OPEN') throw new ReviewStop('input_changed', 'The pull request closed during review.')
  if (current.headRefOid !== judged.headRefOid)
    throw new ReviewStop('input_changed', 'The pull request head moved during review.')
  if (
    current.body !== judged.body ||
    current.headRefName !== judged.headRefName ||
    current.baseRefName !== judged.baseRefName
  ) {
    throw new ReviewStop('input_changed', 'The pull request body or branch changed during review.')
  }
}

async function runReviewers(
  deps: VibeReviewDeps,
  checkout: ReviewCheckout,
  task: number,
  pr: number,
  agent: Parameters<typeof dispatchRole>[1],
  facts: ReviewerPromptFacts,
  scan: ScanResult,
  rejected: string[],
  runId: string,
  models: Partial<Record<ReviewerSeat, string>>,
  promptParagraph: Parameters<typeof dispatchReviewerRole>[0]['promptParagraph']
) {
  {
    const results = await Promise.allSettled(
      (['reviewer', 'security'] as const).map((role) =>
        dispatchReviewerRole({
          role,
          task,
          roundNum: ROUND,
          facts,
          runId,
          policy: facts.policy,
          agent,
          // The model the seat was recorded with is the model it is dispatched with.
          dispatch: (dispatchRoleName, vendor, prompt, options) => {
            const model = models[dispatchRoleName as ReviewerSeat]
            return deps.dispatch(
              dispatchRoleName,
              vendor,
              prompt,
              model === undefined ? options : { ...options, model }
            )
          },
          dispatchOptions: { pr },
          ...(scan.status === 'pass' ? { securityScanEvidence: scan.evidence } : {}),
          securityScanFact: scan.status,
          // The scan settled before any reviewer started; the verdict reads that result.
          securityScan: { read: () => scan, registered: () => scan.status !== 'unregistered' },
          resolveDoctrine: deps.resolveDoctrine,
          beforeAttempt: async (dispatchRoleName) => {
            const sources = facts.requiredSources
            if (!sources?.sources.length) return null
            const readSource = createReadSourceTool({
              storeDir: checkout.sourceStore,
              manifestDigest: sources.manifestDigest,
              readObject: realSourceProviderDeps(process.cwd()).readObject
            })
            return deps.startTools({
              socketPath: devToolsSocketPath(`${runId}:${dispatchRoleName}`),
              context: reviewerDevToolContext(readSource),
              role: dispatchRoleName
            })
          },
          onRejectedReview: (review) => {
            rejected.push(...rejectedFindings(review))
          },
          afterAttempt: (_role, handle) => {
            const output = JSON.stringify(handle.reviewOutput?.raw ?? null)
            if (findCredentialPatterns(output, 'review output').length > 0) {
              throw new Error('The review output includes a recognized credential pattern.')
            }
          },
          stageAttempt: async (attempt) => {
            const staged = await checkout.stager.stageAttempt(ROUND, role, attempt)
            if (!staged?.paths) throw new Error(`Could not stage the judged head for the ${role} attempt.`)
            return staged
          },
          // Present only for a review of the change: the whole review's prompt is the shared one, byte for byte.
          ...(promptParagraph === undefined ? {} : { promptParagraph })
        })
      )
    )
    return results
  }
}

/**
 * The review's run on the Log: started once before the first reviewer record and ended once, truthfully. Every write is
 * best effort; a Log that cannot be written never changes the review's verdict.
 */
function reviewRun(
  deps: VibeReviewDeps,
  input: {
    runId: string
    repository: string
    workRef: string
    title: string | undefined
    seats: { seat: string; model?: string }[]
  }
) {
  let log: ReviewRunLog | undefined
  let open = false
  const guarded = (write: () => void): void => {
    try {
      write()
    } catch {
      // Observation only.
    }
  }
  guarded(() => {
    log = deps.openRun({ runId: input.runId, repository: input.repository, workRef: input.workRef })
    // Open as soon as the handle exists: a start that throws still gets its end, exit and flush.
    open = log !== undefined
    log?.run.started({
      process: 'vibe',
      work: { ref: input.workRef, ...(input.title === undefined ? {} : { title: input.title }) },
      seats: input.seats
    })
  })
  return {
    /** Hands the pull request over while the run is open; a failure changes nothing of the review. */
    async follow(pr: number): Promise<void> {
      if (!open) return
      const { runId, repository, workRef } = input
      try {
        await deps.follow({ runId, repository, pr, workRef, workflow: 'vibe' })
      } catch {
        // Observation only.
      }
    },
    /** Records what both seats decided and found: once both reviewers ended, before the review is judged. */
    verdicts(results: Awaited<ReturnType<typeof runReviewers>>): void {
      if (!open || log === undefined) return
      const handle = log
      guarded(() => handle.review.verdicts(reviewVerdictsOf(results)))
    },
    /** Ends the run once: a clean review is a finished exit, a stop is an error exit saying why. */
    async end(outcome: 'posted' | StopCode): Promise<void> {
      if (!open || log === undefined) return
      open = false
      const handle = log
      const errorType = outcome === 'posted' ? undefined : outcome
      guarded(() =>
        handle.run.ended(errorType === undefined ? { outcome: 'ready' } : { outcome: 'stopped', errorType })
      )
      guarded(() =>
        handle.run.exited(
          errorType === undefined ? { kind: 'finished', code: 0 } : { kind: 'error', code: 1, errorType }
        )
      )
      try {
        await handle.flush()
      } catch {
        // Observation only.
      }
    }
  }
}

function rejectedFindings(review: ReviewResult): string[] {
  if (review.status !== 'completed') return []
  return review.findings.map(({ severity, file, line, description }) => {
    const location = line === null ? file : `${file}:${line}`
    const text = description?.replace(/\s+/g, ' ').trim() || '(no description given)'
    return `${review.role} ${severity} ${location.replace(/\s+/g, ' ')} — ${text}`
  })
}

/**
 * The verdicts record of a vibe review, in the words the loop's rounds write. It holds words from fixed lists, ids and
 * places only: never a finding's description, a reviewer's summary or a reviewer's error. A seat whose dispatch was
 * rejected reads `not_reviewed`; an escalation reads `changes_requested` and counts no blocker. Both seats number their
 * findings alike, so the seat beside each id tells them apart.
 */
function reviewVerdictsOf(
  results: Awaited<ReturnType<typeof runReviewers>>
): Parameters<LogHandle['review']['verdicts']>[0] {
  const seats = (['code-reviewer', 'security'] as const).map((seat, index) => {
    const result = results[index]
    return { seat, observation: result?.status === 'fulfilled' ? result.value.verdict.observation : undefined }
  })
  return {
    seats: seats.map(({ seat, observation }) => ({
      seat,
      verdict:
        observation === undefined
          ? 'not_reviewed'
          : observation.verdict === 'APPROVE' || observation.verdict === 'PASS'
            ? 'approve'
            : 'changes_requested'
    })),
    blockingCount: seats.filter(
      ({ observation }) => observation?.verdict === 'REQUEST CHANGES' || observation?.verdict === 'FAIL'
    ).length,
    findings: seats.flatMap(({ seat, observation }) =>
      (observation?.findings ?? []).map((finding) => ({
        id: finding.id,
        severity: finding.severity,
        place: finding.location ?? '',
        seat,
        blocking: finding.policyTreatment === 'blocking',
        ...(finding.category === undefined ? {} : { category: finding.category })
      }))
    )
  }
}

function reviewProblems(results: Awaited<ReturnType<typeof runReviewers>>): string[] {
  const problems: string[] = []
  const findings: string[] = []
  for (const [index, result] of results.entries()) {
    const role = index === 0 ? 'Code reviewer' : 'Security reviewer'
    if (result.status === 'rejected') {
      problems.push(`${role}: ${String(result.reason)}`)
      continue
    }
    const { review, verdict } = result.value
    const observation = verdict.observation
    if (review.status === 'blocked') problems.push(`${role}: ${review.blocker.kind} — ${review.blocker.detail}`)
    else if (observation.verdict !== (index === 0 ? 'APPROVE' : 'PASS'))
      problems.push(`${role}: ${observation.verdict}`)
    const unmet = observation.objectives.filter((objective) => !objective.met).map((objective) => objective.id)
    if (unmet.length) problems.push(`${role}: objectives not met — ${unmet.join(', ')}`)
    for (const finding of observation.findings) {
      findings.push(`${role} ${finding.severity} ${finding.location ?? '(no location)'} — ${finding.description}`)
    }
  }
  return problems.length === 0 ? [] : [...problems, ...findings]
}

/** `conflict` marks a refusal that already says what to do about a conflicting pull request. */
export type VibeReviewResult = { kind: 'posted' | 'refused'; message: string; conflict?: true }

/**
 * The review's scope, decided by `decideVibeReviewScope` over the posted approvals, the Issue's frozen briefs and git
 * read against the manifest's base. A read that throws is a whole review naming it, never a review of the change.
 */
async function vibeScope(
  deps: VibeReviewDeps,
  input: {
    full: boolean
    task: number
    prior: PostedVerdictBodies
    manifest: ReviewInputManifest
    policy: NonNullable<ReviewGateInput['policy']>
    objectives: readonly Objective[]
    principals: readonly string[]
  }
): Promise<VibeReviewScope> {
  if (input.full) return { kind: 'whole', reason: 'a whole review was asked for with --full' }
  try {
    let briefs: string[] | null
    try {
      briefs = frozenBriefHashes(await deps.readIssueComments(input.task), input.principals)
    } catch {
      briefs = null
    }
    const { baseSha } = input.manifest
    if (!baseSha) return { kind: 'whole', reason: 'the review-input manifest froze no base' }
    const change = deps.readChange(baseSha)
    return decideVibeReviewScope({
      full: false,
      verdicts: input.prior,
      current: input.manifest,
      policy: input.policy,
      objectives: input.objectives,
      frozenBriefHashes: briefs,
      isAncestor: change.isAncestor,
      patchIdOf: change.patchIdOf,
      interdiff: change.interdiff
    })
  } catch (error) {
    return {
      kind: 'whole',
      reason: `the change could not be read: ${error instanceof Error ? error.message : String(error)}`
    }
  }
}

/** The line that says which kind of review ran, and why. */
function scopeLine(scope: VibeReviewScope, head: string): string {
  if (scope.kind === 'whole') return `Judged the whole pull request: ${scope.reason}.`
  const added =
    scope.newObjectiveIds.length === 0 ? '' : `, and in full the outcomes ${scope.newObjectiveIds.join(', ')}`
  const what = scope.interdiff === null ? 'its code is unchanged' : `judged only the change to ${head}`
  return `Judged only what is new since ${scope.judgedHead}, the commit both approvals name: ${what}${added}.`
}

/** Review the current pull request head and publish only a clean, manifest-bound verdict pair. */
export async function runVibeReview(
  { pr, agent, full = false }: { pr: number; agent: 'claude' | 'codex'; full?: boolean },
  deps: VibeReviewDeps = LIVE
): Promise<VibeReviewResult> {
  let posts = 0
  let said: string | undefined
  let conflict = false
  const runId = randomUUID()
  let recording: ReturnType<typeof reviewRun> | undefined
  // Each reviewer dispatch's Log sink reads the run, work reference and flow from the parent environment. They stay
  // installed until the review has settled, and are put back whatever way it ends.
  let previous: (readonly [string, string | undefined])[] = []
  try {
    const candidate = deps.readPr(pr)
    if (candidate.state !== 'OPEN') throw new Error(`Pull request #${pr} is closed.`)
    const identity = parseTaskBranchIdentity(candidate.headRefName)
    if (candidate.isCrossRepository || identity?.kind !== 'issue') {
      throw new Error(`Pull request #${pr} must have a task/issue-<n> head branch in this repository.`)
    }
    const task = identity.issueNumber
    if (extractIssue(candidate.body, REGION_PREFIXES).issue !== task) {
      throw new Error(`Pull request #${pr} must link its branch's Issue with Closes #${task}.`)
    }

    const brief = await deps.readBrief(task)
    const repository = deps.readRepository()
    // The task's work reference is its Issue, qualified by the repository; the pull request is the change.
    const workRef = repository === undefined ? String(task) : `${repository}#${task}`
    const attribution = { VINAYA_RUN_ID: runId, VINAYA_WORK_REF: workRef, VINAYA_FLOW: 'vibe' }
    previous = Object.keys(attribution).map((key) => [key, process.env[key]] as const)
    Object.assign(process.env, attribution)
    const models = deps.resolveModels(agent, brief)
    if (repository !== undefined) {
      let title: string | undefined
      try {
        title = await deps.readTitle(repository, task)
      } catch {
        title = undefined
      }
      recording = reviewRun(deps, {
        runId,
        repository,
        workRef,
        title,
        seats: (['code-reviewer', 'security'] as const).map((seat) => ({
          seat,
          ...(models[seat] === undefined ? {} : { model: models[seat] })
        }))
      })
      await recording.follow(pr)
    }
    const gate = gateInput(deps, pr)
    const policy = gate.policy
    if (!policy || gate.headSha !== candidate.headRefOid)
      throw new ReviewStop(
        policy ? 'input_changed' : 'review_failed',
        'The merge gate could not resolve the judged head and policy.'
      )
    const manifest = buildManifest(gate, brief)
    const actor = await deps.readActor()
    if (!isPrincipal(actor, gate.principalAllowlist))
      throw new ReviewStop(
        'publisher_not_allowed',
        `Only a configured Principal can publish review verdicts (${actor}).`
      )

    const objectives = manifest.objectivesVersion === null ? null : await deps.readObjectives(task)
    if (objectives && objectives.version !== manifest.objectivesVersion)
      throw new ReviewStop('input_changed', 'The objectives do not match the merge gate input.')
    // No reviewer starts while the scan is pending: wait for it to settle, and refuse on a failed or absent one.
    // A repository that registers no scan has none to wait for.
    const registration = secretScanRegistration()
    const scan = settleSecretScan({
      read: () => deps.readScan(pr, candidate.headRefName, manifest.headSha, registration),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...(deps.scanWaitBoundMs === undefined ? {} : { boundMs: deps.scanWaitBoundMs })
    })
    if (scan.status === 'absent') {
      const defaultBranch = conflictedBranch(() => deps.readMerge(pr), manifest.headSha)
      if (defaultBranch !== null) {
        conflict = true
        const ship = (await deps.isVibeIssue(task)) ? { command: deps.cliCommand(), agent } : null
        throw new ReviewStop('secret_scan_not_passed', conflictAnswer(pr, defaultBranch, ship))
      }
    }
    if (scan.status !== 'pass' && scan.status !== 'unregistered')
      throw new ReviewStop('secret_scan_not_passed', scanProblem(scan, manifest.headSha))
    const facts: ReviewerPromptFacts = {
      objectives: objectives?.text ?? '',
      resolvedObjectives: objectives?.objectives ?? [],
      rulings: await deps.readRulings(task, pr),
      ciConclusion: deps.readCi(manifest.headSha),
      revision: extractSourceRevision(brief) ?? NO_SOURCE_REVISION,
      manifest,
      policy
    }
    const prior = newestVerdictBodies(gate.comments, gate.principalAllowlist)
    const scope = await vibeScope(deps, {
      full,
      task,
      prior,
      manifest,
      policy,
      objectives: objectives?.objectives ?? [],
      principals: gate.principalAllowlist
    })
    said = scopeLine(scope, manifest.headSha)
    const change = scope.kind === 'change' && prior.reviewer !== null && prior.security !== null ? scope : null
    const checkout = deps.checkout({
      pr,
      task,
      candidate,
      manifest,
      brief,
      priorFindings:
        change === null
          ? [prior.reviewer, prior.security].filter(Boolean).join('\n\n') || '(No prior review verdicts.)'
          : vibeChangeBaseline(
              change,
              { reviewer: prior.reviewer as string, security: prior.security as string },
              manifest.headSha
            ),
      changeDiff: change === null ? null : vibeChangeDiff(change, manifest.headSha)
    })
    let results: Awaited<ReturnType<typeof runReviewers>>
    const rejected: string[] = []
    try {
      const staged = await checkout.stager.stage(ROUND)
      if (!staged?.paths) throw new Error('Could not stage the judged head and frozen brief.')
      const sources = await deps.prepareSources({
        brief,
        round: ROUND,
        base: extractSourceRevision(brief) ?? manifest.headSha,
        storeDir: checkout.sourceStore,
        deps: realSourceProviderDeps(process.cwd())
      })
      if (sources.unavailable.length > 0) throw new RequiredSourcesUnavailable(sources.unavailable)
      facts.requiredSources = reviewerSourceFacts(sources.manifest, null)
      facts.configScan = deps.scanConfig(staged.dir, checkout.changedPaths)
      results = await runReviewers(
        deps,
        checkout,
        task,
        pr,
        agent,
        facts,
        scan,
        rejected,
        runId,
        models,
        change === null ? undefined : (paths) => vibeChangeParagraph(change, manifest.headSha, paths)
      )
      recording?.verdicts(results)
    } finally {
      checkout.close()
    }

    const problems = reviewProblems(results)
    if (problems.length) {
      // A seat with no accepted review leaves the review incomplete, whatever the other seat decided.
      const code = results.some((result) => result.status === 'rejected') ? 'review_missing' : 'review_refused'
      throw new ReviewStop(code, [...problems, ...new Set(rejected)].join('\n'))
    }
    const [code, security] = results
    if (code?.status !== 'fulfilled' || security?.status !== 'fulfilled') {
      throw new Error('Both reviews and a passing secret scan are required.')
    }

    const claim = security.value.review.summary.replace(/\s+/g, ' ').trim()
    const currentScan = deps.readScan(pr, candidate.headRefName, manifest.headSha)
    if ((currentScan.status === 'unregistered') !== (scan.status === 'unregistered')) {
      throw new ReviewStop('input_changed', 'Whether the repository registers a secret scan changed during review.')
    }
    if (currentScan.status === 'unregistered') {
      // No result backs the claim; the summary still has to open with it.
      if (!opensNoneFoundClaim(stripSecretsLabel(claim))) {
        throw new Error(
          `The security review did not open with a clean secrets claim. The security summary opens: "${claim.slice(0, 200)}"`
        )
      }
    } else {
      if (currentScan.status !== 'pass')
        throw new ReviewStop('secret_scan_not_passed', scanProblem(currentScan, manifest.headSha))
      // The summary claims none found, labelled or not; the scan read above is the backing, cited or not.
      if (
        !opensNoneFoundClaim(stripSecretsLabel(claim)) ||
        !noneFoundClaimCitesScanCheck('none found', currentScan.evidence, manifest.headSha)
      ) {
        throw new Error(
          `The security review did not cite a clean ${SECRET_SCAN_CHECK} result on the judged head. ` +
            `The scan's result was ${currentScan.status}. The security summary opens: "${claim.slice(0, 200)}"`
        )
      }
      if (scan.status !== 'pass' || currentScan.evidence !== scan.evidence)
        throw new ReviewStop('input_changed', 'The secret-scan result changed during review.')
    }

    const ensureCurrent = (): ReviewGateInput => {
      requireSamePr(deps.readPr(pr), candidate)
      const current = gateInput(deps, pr)
      if (!compareManifest(manifestAsEchoed(buildManifest(current, brief)), manifest).bound) {
        throw new ReviewStop('input_changed', 'The review-input manifest changed during review.')
      }
      if (!isPrincipal(actor, current.principalAllowlist))
        throw new ReviewStop('publisher_not_allowed', 'The verdict author is no longer a configured Principal.')
      return current
    }

    const reviewerBody = code.value.verdict.rendered
    const securityBody = security.value.verdict.rendered
    const verifyCode = (comments: ReviewGateComment[]) =>
      verifyPostedCodeReview(
        comments,
        'APPROVE',
        manifest.headSha,
        gate.principalAllowlist,
        reviewerBody,
        manifest.objectivesVersion,
        manifest.rulingOrdinal,
        manifest
      )
    const verifySecurity = (comments: ReviewGateComment[]) =>
      verifyPostedSecurity(
        comments,
        'PASS',
        manifest.headSha,
        gate.principalAllowlist,
        securityBody,
        manifest.objectivesVersion,
        manifest.rulingOrdinal,
        manifest
      )
    for (const [body, verify] of [
      [reviewerBody, verifyCode],
      [securityBody, verifySecurity]
    ] as const) {
      const rendered = verify([{ body, author: actor }])
      if (!rendered.ok) throw new ReviewStop('verdict_not_posted', rendered.reason)
    }

    for (const [body, verify] of [
      [reviewerBody, verifyCode],
      [securityBody, verifySecurity]
    ] as const) {
      ensureCurrent()
      try {
        const id = deps.post(pr, body)
        posts++
        const posted = deps.readComment(id)
        const verification = verify([posted])
        if (!verification.ok) throw new Error(verification.reason)
        if (posted.body !== body) throw new Error(`Comment ${id} changed between posting and re-reading.`)
      } catch (error) {
        throw new ReviewStop('verdict_not_posted', error instanceof Error ? error.message : String(error))
      }
    }
    const current = ensureCurrent()
    const evaluation = checkReviewGate({ ...current, labels: [], waiverLabelActor: null, patchIdOf: undefined })
    if (evaluation.verdict !== 'pass') throw new Error(evaluation.reason)
    // After the verified pair only, the comment that names the commit the review of the change started from. It
    // carries no verdict line, so no verdict reader counts it; a failure to post it leaves the verdicts standing.
    let warning = ''
    if (change !== null) {
      try {
        deps.post(pr, vibeChangeComment(change.judgedHead, manifest.headSha))
      } catch (error) {
        warning = `\nWarning: the comment naming the starting commit ${change.judgedHead} could not be posted: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    await recording?.end('posted')
    return {
      kind: 'posted',
      message: `${said}\nPosted both review verdicts on pull request #${pr} at ${manifest.headSha}.${warning}`
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await recording?.end(
      error instanceof ReviewStop
        ? error.code
        : error instanceof RequiredSourcesUnavailable
          ? 'source_unavailable'
          : 'review_failed'
    )
    const refusal =
      posts === 0 ? reason : `${reason}\nPosted ${posts} verdict comment(s) before publication verification failed.`
    return {
      kind: 'refused',
      message: said === undefined ? refusal : `${said}\n${refusal}`,
      ...(conflict ? { conflict: true as const } : {})
    }
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
