import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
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
import { REGION_PREFIXES } from '@harness/workflow/tools/legacy-markers.js'
import {
  checkReviewGate,
  newestVerdictBodies,
  type ReviewGateComment,
  type ReviewGateInput
} from '@harness/workflow/tools/review-gate.js'
import { extractSourceRevision } from '@harness/workflow/tools/task-contract/brief-render.js'
import { resolveModelFromRationale } from '@harness/workflow/tools/task-contract/dispatch-task.js'
import {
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
  settleSecretScan,
  stripSecretsLabel,
  verifyPostedCodeReview,
  verifyPostedSecurity
} from '../bin/review-post.js'
import { dispatchRole } from '../dispatch/dispatch.js'
import { assembleReviewGateInput } from '../review-gate-input.js'
import {
  fetchFrozenBrief,
  fetchIssueRulingsAfterBrief,
  fetchRulings,
  NO_SOURCE_REVISION,
  resolveIssueObjectives
} from '../standalone/dev-review-loop/developer-dispatch.js'
import { defaultStartDevTools } from '../standalone/dev-review-loop/developer-defaults.js'
import { fetchCiConclusion } from '../standalone/dev-review-loop/gate-reading.js'
import { defaultRunSecurityScanSubprocess } from '../standalone/dev-review-loop/git-defaults.js'
import {
  decideSecurityScan,
  reviewerSourceFacts,
  type ReviewerPromptFacts,
  type SecurityScanOutcome
} from '../standalone/dev-review-loop/reviewer-dispatch.js'
import { cleanupReviewerIsolationForRound } from '../standalone/dev-review-loop/reviewer-isolation.js'
import { dispatchReviewerRole } from '../standalone/dev-review-loop/reviewer-turn.js'
import { resolveTrustAnchorSecurityScanCommand } from '../standalone/dev-review-loop/security-scan-command.js'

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

function scanProblem(scan: Exclude<ScanResult, { status: 'pass' }>, head: string): string {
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

/** The run a vibe review records: its start, its end and its exit, and the send of what was written. */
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
  flush: () => Promise<void>
}

type VibeReviewDeps = {
  readPr: (pr: number) => PullRequest
  /** The repository the review runs in, as `owner/repo`; `undefined` when it cannot be read. */
  readRepository: () => string | undefined
  /** The linked Issue's title, read from the same repository and Issue number; `undefined` when it cannot be read. */
  readTitle: (repository: string, issue: number) => string | undefined
  /** The model each reviewer seat runs on, as the dispatch model selection gives it; absent when none is known. */
  resolveModels: (agent: 'claude' | 'codex', brief: string) => Partial<Record<ReviewerSeat, string>>
  /** The Log handle the review's run is recorded on; `undefined` when nothing is recorded. */
  openRun: (input: { runId: string; repository: string; workRef: string }) => ReviewRunLog | undefined
  readBrief: typeof fetchFrozenBrief
  readGate: typeof assembleReviewGateInput
  readObjectives: typeof resolveIssueObjectives
  readRulings: (task: number, pr: number) => string[]
  readScan: (pr: number, branch: string, head: string) => ScanResult
  /** Blocking sleep between reads of a pending scan; the live one really waits. */
  sleep?: (ms: number) => void
  /** Bound, in milliseconds, on waiting for a pending scan; the shared default when absent. */
  scanWaitBoundMs?: number
  readCi: typeof fetchCiConclusion
  scanConfig: (candidate: string, changedPaths: () => string[]) => SecurityScanOutcome
  prepareSources: typeof prepareSources
  startTools: typeof defaultStartDevTools
  readActor: () => string
  checkout: (input: {
    pr: number
    task: number
    candidate: PullRequest
    manifest: ReviewInputManifest
    brief: string
    priorFindings: string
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
  priorFindings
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
    const base = shell('git', ['merge-base', baseSha, headSha]).trim()
    const diff = shell('git', ['diff', '--no-ext-diff', '--no-textconv', base, headSha, '--'])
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
      changedPaths: () => shell('git', ['diff', '--name-only', '-z', base, headSha, '--']).split('\0').filter(Boolean),
      close
    }
  } catch (error) {
    close()
    throw error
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
  readTitle: (repository, issue) => {
    try {
      const title = ghApiGet<{ title?: unknown }>(`repos/${repository}/issues/${issue}`).title
      return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined
    } catch {
      return undefined
    }
  },
  resolveModels: (agent, brief) => {
    const model = resolveModelFromRationale(agent, brief, undefined)
    return model === undefined ? {} : { 'code-reviewer': model, security: model }
  },
  openRun: ({ runId, repository, workRef }) => {
    const recorder = runRecorder()
    const log = recorder.handle(runId, repository, workRef)
    return log === undefined ? undefined : { run: log.run, flush: () => recorder.drain() }
  },
  readBrief: fetchFrozenBrief,
  readGate: assembleReviewGateInput,
  readObjectives: resolveIssueObjectives,
  readRulings: (task, pr) => reviewerRulings({ task, prNumber: pr, fetchIssueRulingsAfterBrief, fetchRulings }),
  readScan: readSecretScan,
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
  readActor: () => ghApiGet<{ login: string }>('user').login,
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
  if (manifest.briefHash !== gate.briefHash) throw new Error('The frozen brief does not match the merge gate input.')
  return manifest
}

function requireSamePr(current: PullRequest, judged: PullRequest): void {
  if (current.state !== 'OPEN') throw new Error('The pull request closed during review.')
  if (current.headRefOid !== judged.headRefOid) throw new Error('The pull request head moved during review.')
  if (
    current.body !== judged.body ||
    current.headRefName !== judged.headRefName ||
    current.baseRefName !== judged.baseRefName
  ) {
    throw new Error('The pull request body or branch changed during review.')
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
  models: Partial<Record<ReviewerSeat, string>>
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
          securityScan: { read: () => scan },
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
          stageAttempt: (attempt) => {
            const staged = checkout.stager.stageAttempt(ROUND, role, attempt)
            if (!staged?.paths) throw new Error(`Could not stage the judged head for the ${role} attempt.`)
            return staged
          }
        })
      )
    )
    return results
  }
}

/** The review's own verdict was not clean: a refusal, as distinct from a failure to run it. */
class ReviewRefused extends Error {}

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
    /** Ends the run once: a clean review is a finished exit, a refusal or a failure is an error exit saying which. */
    async end(outcome: 'posted' | { refused: boolean }): Promise<void> {
      if (!open || log === undefined) return
      open = false
      const handle = log
      const errorType = outcome === 'posted' ? undefined : outcome.refused ? 'review_refused' : 'review_failed'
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

export type VibeReviewResult = { kind: 'posted' | 'refused'; message: string }

/** Review the current pull request head and publish only a clean, manifest-bound verdict pair. */
export async function runVibeReview(
  { pr, agent }: { pr: number; agent: 'claude' | 'codex' },
  deps: VibeReviewDeps = LIVE
): Promise<VibeReviewResult> {
  let posts = 0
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

    const brief = deps.readBrief(task)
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
        title = deps.readTitle(repository, task)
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
    }
    const gate = gateInput(deps, pr)
    const policy = gate.policy
    if (!policy || gate.headSha !== candidate.headRefOid)
      throw new Error('The merge gate could not resolve the judged head and policy.')
    const manifest = buildManifest(gate, brief)
    const actor = deps.readActor()
    if (!isPrincipal(actor, gate.principalAllowlist))
      throw new Error(`Only a configured Principal can publish review verdicts (${actor}).`)

    const objectives = manifest.objectivesVersion === null ? null : deps.readObjectives(task)
    if (objectives && objectives.version !== manifest.objectivesVersion)
      throw new Error('The objectives do not match the merge gate input.')
    // No reviewer starts while the scan is pending: wait for it to settle, and refuse on a failed or absent one.
    const scan = settleSecretScan({
      read: () => deps.readScan(pr, candidate.headRefName, manifest.headSha),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...(deps.scanWaitBoundMs === undefined ? {} : { boundMs: deps.scanWaitBoundMs })
    })
    if (scan.status !== 'pass') throw new Error(scanProblem(scan, manifest.headSha))
    const facts: ReviewerPromptFacts = {
      objectives: objectives?.text ?? '',
      resolvedObjectives: objectives?.objectives ?? [],
      rulings: deps.readRulings(task, pr),
      ciConclusion: deps.readCi(manifest.headSha),
      revision: extractSourceRevision(brief) ?? NO_SOURCE_REVISION,
      manifest,
      policy
    }
    const prior = newestVerdictBodies(gate.comments, gate.principalAllowlist)
    const checkout = deps.checkout({
      pr,
      task,
      candidate,
      manifest,
      brief,
      priorFindings: [prior.reviewer, prior.security].filter(Boolean).join('\n\n') || '(No prior review verdicts.)'
    })
    let results: Awaited<ReturnType<typeof runReviewers>>
    const rejected: string[] = []
    try {
      const staged = checkout.stager.stage(ROUND)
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
      results = await runReviewers(deps, checkout, task, pr, agent, facts, scan, rejected, runId, models)
    } finally {
      checkout.close()
    }

    const problems = reviewProblems(results)
    if (problems.length) throw new ReviewRefused([...problems, ...new Set(rejected)].join('\n'))
    const [code, security] = results
    if (code?.status !== 'fulfilled' || security?.status !== 'fulfilled') {
      throw new Error('Both reviews and a passing secret scan are required.')
    }

    const claim = security.value.review.summary.replace(/\s+/g, ' ').trim()
    const currentScan = deps.readScan(pr, candidate.headRefName, manifest.headSha)
    if (currentScan.status !== 'pass') throw new Error(scanProblem(currentScan, manifest.headSha))
    // The summary claims none found, labelled or not; the scan read above is the backing, cited or not.
    if (
      !opensNoneFoundClaim(stripSecretsLabel(claim)) ||
      !noneFoundClaimCitesScanCheck('none found', currentScan.evidence, manifest.headSha)
    ) {
      throw new Error(`The security review did not cite a clean ${SECRET_SCAN_CHECK} result on the judged head.`)
    }
    if (currentScan.evidence !== scan.evidence) throw new Error('The secret-scan result changed during review.')

    const ensureCurrent = (): ReviewGateInput => {
      requireSamePr(deps.readPr(pr), candidate)
      const current = gateInput(deps, pr)
      if (!compareManifest(manifestAsEchoed(buildManifest(current, brief)), manifest).bound) {
        throw new Error('The review-input manifest changed during review.')
      }
      if (!isPrincipal(actor, current.principalAllowlist))
        throw new Error('The verdict author is no longer a configured Principal.')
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
      if (!rendered.ok) throw new Error(rendered.reason)
    }

    for (const [body, verify] of [
      [reviewerBody, verifyCode],
      [securityBody, verifySecurity]
    ] as const) {
      ensureCurrent()
      const id = deps.post(pr, body)
      posts++
      const posted = deps.readComment(id)
      const verification = verify([posted])
      if (!verification.ok) throw new Error(verification.reason)
      if (posted.body !== body) throw new Error(`Comment ${id} changed between posting and re-reading.`)
    }
    const current = ensureCurrent()
    const evaluation = checkReviewGate({ ...current, labels: [], waiverLabelActor: null, patchIdOf: undefined })
    if (evaluation.verdict !== 'pass') throw new Error(evaluation.reason)
    await recording?.end('posted')
    return { kind: 'posted', message: `Posted both review verdicts on pull request #${pr} at ${manifest.headSha}.` }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await recording?.end({ refused: error instanceof ReviewRefused })
    return {
      kind: 'refused',
      message:
        posts === 0 ? reason : `${reason}\nPosted ${posts} verdict comment(s) before publication verification failed.`
    }
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
