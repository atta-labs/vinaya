// `vinaya archive` — the post-merge Archivist, callable directly instead of
// only from the `post-merge` job in the generated `vinaya-archivist.yml`
// (see lib/artifacts.ts's `archivistWorkflow()`). Thin I/O shim mirroring
// this monorepo's own `harness/processes/vinaya-strict/retrospecting/archivist/bin/archive-task.ts`: resolves the
// merged PR from a merge SHA via `gh`, gathers `MergedPrFacts`, and calls
// the pure `buildProvenanceBlock` / `taskRefFromBranch` / `hasProvenance` /
// `isEligibleForProvenance` homed in `@attalabs/process-vinaya` — already a CLI
// dependency (see artifacts.ts's own `@attalabs/process-vinaya` import).
//
// Repo/owner resolution goes through this CLI's own `detectGitRepo()`
// (lib/detect.ts) — the same path every other command uses — never a
// second auth/repo-resolution mechanism.

import { isEntryPoint } from '@harness/kernel/gates/checks/entry-point.js'
import {
  buildProvenanceBlock,
  hasProvenance,
  isEligibleForProvenance,
  taskRefFromBranch,
  type MergedPrFacts
} from '../../tools/archive-task'
import { execFileSync } from 'node:child_process'

import { formatTokensLine } from '../../tools/pr-report/tokens/report-tokens'
import { retrospectiveLines, retrospectiveOf, type Retrospective, type RetrospectiveLog } from '../retrospective'
import { headerRegion, readRepairsLine, resolveNewestFrozenBrief } from '../../tools/task-contract/brief-validation'
import { trancheLabel, trancheSlugOf } from '../../tools/task-contract/forge/labels'
import { hasObjectivesHeading } from '../../tools/task-contract/objectives'
import { isPrincipal } from '../../tools/task-contract/waiver-label'
import { maskCode } from '@harness/kernel/adapters/code-host/github/strip-code'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
import { REGION_PREFIXES } from '../../tools/legacy-markers'
import {
  resolveMeteringCapability,
  type MeteringCapability
} from '@harness/kernel/adapters/agents/claude-code/claude-code-transcript'
import type { TranscriptSummary } from '@harness/kernel/adapters/agents/claude-code/transcript-summary'
import { deriveTrancheFromForge } from '../../tools/task-contract/forge/derive-from-forge'
import { hasTrancheIntentsSection } from '../../tools/task-contract/forge/fetch-milestone'
import { detectGitRepo, type RepoInfo } from '@harness/kernel/connectors/git/detect.js'
import { closeStdin, promptYesNo } from '@harness/kernel/effects/prompt.js'
import { loadConfig, PrincipalsUnresolvedError, resolveTrustedPrincipals } from '../../integration/config/compose.js'
import { declaredTranches, milestoneCloseDecision, type TrancheLifecycle } from '../archivist/milestone-close-hold.js'
import { realDeps as meteringRealDeps } from '../../tools/pr-report/tokens/bin/tokens.js'
import { runRecorder, type RunRecorder } from '@harness/kernel/log/run-recorder.js'
import { resolveProcessOtlpAddress } from '@harness/kernel/log/log-sink.js'

// `rings.ring2_asyncAudits` means what it says: `true` (the default — an
// absent key resolves the same way) RUNS the async audits, so the
// Archivist's real work runs exactly as it always has. `false` is the
// opt-OUT — the only value that changes behavior — and skips it. An
// unreadable/invalid config resolves the same as absent: real work runs.
// (Prior to issue-545/O2 this boolean's sense was inverted; `vinaya upgrade`
// migrates a config still holding the old values.)
function ring2AsyncAuditsDisabled(): boolean {
  return loadConfig()?.rings?.ring2_asyncAudits === false
}

export type ArchiveDeps = {
  detectRepo: () => Promise<RepoInfo | null>
  /** Injected so the Archivist token-row decision (`renderArchiveTokensLine`) is testable without touching real transcripts/env — same seam `doctor.ts`'s `DoctorDeps` already uses for the identical probe. */
  meteringCapability: () => MeteringCapability
  /**
   * One declared tranche's own lifecycle, derived from its labeled Issues.
   * Injected for the same reason the probe above is, plus one specific to
   * this read: the forge-state modules's `gh` wrapper builds its child
   * environment ONCE at import, so the fake-`gh`-on-PATH technique the rest
   * of this file's tests use (`sh` below passes `process.env` explicitly to
   * defeat exactly that) can never reach it — a test placing a fake `gh`
   * ahead of the real one would silently hit the real forge here.
   */
  trancheLifecycle: (owner: string, repo: string, slug: string) => Promise<TrancheLifecycle>
  /** The configured Principal list, read from the default branch; throws `PrincipalsUnresolvedError` when it cannot be resolved. Injected so tests never reach the forge. */
  principalAllowlist: () => string[]
  /**
   * The run summaries the statistics layer holds after collecting the local Log copy and, when one is named and its
   * credential resolves, the Log server. Injected so tests never reach a real Log. `readable: false` when no source
   * could be read.
   */
  collectLog: () => Promise<RetrospectiveLog>
  resolveLogAddress: () => ReturnType<typeof resolveProcessOtlpAddress>
  /**
   * The process's run recorder: the merged record is written on a handle it opens and sent by its drain. Injected so
   * tests never write a real local copy or reach a real Log server.
   */
  recorder: () => Pick<RunRecorder, 'handle' | 'drain'>
  /** The pause before a refused Milestone close is asked again. Injected so no test waits. */
  wait: (ms: number) => Promise<void>
}

/**
 * Collects through the statistics layer and reads the store back. Read-only toward the forge: it never syncs forge
 * facts, so the only file written is the statistics layer's own summary store. Any failure to resolve or read a
 * source reads as "no Log readable" — the forge's archivist holds a forge token only, so that is its normal case.
 */
async function collectLogSummaries(): Promise<RetrospectiveLog> {
  try {
    const { resolveStatsPlace } = await import('@harness/kernel/telemetry/statistics-live')
    const { collectSummaries } = await import('@harness/kernel/telemetry/statistics/collect')
    const { createStatisticsStore } = await import('@harness/kernel/telemetry/statistics/store')
    const { resolveLogsHeaderValues } = await import('@harness/kernel/config/schema/config-schema.js')
    const place = await resolveStatsPlace()
    const readHeaders = place.server?.readHeaders
    const server =
      place.server === undefined || readHeaders === undefined
        ? undefined
        : {
            recordsUrl: place.server.recordsUrl,
            headers: resolveLogsHeaderValues(readHeaders, process.env) ?? {},
            fetch: (input: string, init?: RequestInit) => fetch(input, init)
          }
    const report = await collectSummaries({
      folder: place.folder,
      storeDir: place.storeDir,
      ...(server ? { server } : {})
    })
    const store = createStatisticsStore(place.storeDir)
    const summaries = []
    for (const traceId of await store.traceIds()) {
      const summary = await store.get(traceId)
      if (summary !== null) summaries.push(summary)
    }
    return { readable: report.server.state === 'read' || summaries.length > 0, summaries }
  } catch {
    return { readable: false, summaries: [] }
  }
}

function realDeps(): ArchiveDeps {
  return {
    collectLog: collectLogSummaries,
    detectRepo: detectGitRepo,
    meteringCapability: () => resolveMeteringCapability(meteringRealDeps()),
    trancheLifecycle: async (owner, repo, slug) => (await deriveTrancheFromForge(owner, repo, slug)).lifecycle,
    principalAllowlist: () => resolveTrustedPrincipals(),
    resolveLogAddress: () => resolveProcessOtlpAddress({ readConfig: () => loadConfig(), env: () => process.env }),
    recorder: () => runRecorder(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  }
}

/**
 * True when a `capable: true` probe still summarized to zero tokens across
 * every component. Distinct from `resolveMeteringCapability`'s own
 * `transcript-empty` (zero *messages*) — this is zero *tokens* from at least
 * one real message, an edge case the probe itself doesn't classify as
 * incapable. Treated as its own failure rather than silently formatting as
 * `0/0/—`: a capable host's blank is not the `—` case §12 sanctions
 * (`harness/processes/vinaya-strict/executing/developer/doctrine.md`) — that placeholder means "the host has no
 * usage API," never "the host reported nothing usable this turn."
 */
function isEmptySummary(summary: TranscriptSummary): boolean {
  const { inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens } = summary.components
  return inputTokens === 0 && outputTokens === 0 && cacheCreationInputTokens === 0 && cacheReadInputTokens === 0
}

export type ArchiveTokensResult = { line: string | null; dangling: string | null }

/**
 * Renders the Archivist's own one-line `Tokens: …` report from an
 * already-resolved probe result — pure, so every branch is directly
 * testable with a literal `MeteringCapability` value, no fake transcript or
 * env needed. Mirrors `roles/reviewer.md`/`security.md`'s bare-line
 * convention (never the Developer's table row): appended as its own line in
 * the provenance comment, `parseTokensLines` already scans any comment body
 * for that shape, so the Brain's live token-ledger read picks this up with no
 * new parser — closing the exact gap `roles/archivist.md` flags as having
 * "no durable home today" for the Archivist's own turn.
 *
 * `capable: false` posts the sanctioned all-`—` line (never degrades — this
 * repo's toolchain runs `vinaya archive` from CI as often as from an agent
 * session, and a genuinely incapable host is the one case `—` is for).
 * `capable: true` but empty — see `isEmptySummary` — omits the line (`line:
 * null`) rather than posting a misleading zero, and returns a `dangling`
 * note for the CALLER to fold into the provenance comment alongside its own
 * DANGLING trailer. This never aborts the whole post: a BLOCKER review
 * finding — an earlier version of this function returned a hard refusal
 * that `runArchive` used to skip posting the comment and closing the Issue
 * entirely, collateral-damaging a duty this feature has nothing to do with
 * over one missing token row. The brief's own §10 names that exact
 * trade-off ("losing provenance to gain a token row is a bad trade") as a
 * Principal-only call — the fix is to never force it: provenance and
 * Issue-closure proceed unconditionally, and the anomaly is flagged, not
 * silently swallowed and not blocking.
 */
export function renderArchiveTokensLine(
  capability: MeteringCapability,
  phase: string,
  role: string
): ArchiveTokensResult {
  if (!capability.capable) {
    return { line: formatTokensLine({ phase, role, summary: null }), dangling: null }
  }
  if (isEmptySummary(capability.summary)) {
    return {
      line: null,
      dangling:
        `Archivist Tokens: line omitted — metering probe reports capable (transcript ${capability.transcriptPath}) ` +
        `but summarized to zero tokens across ${capability.summary.messageCount} message(s); posting a real zero ` +
        'would misrepresent the turn, and `—` is sanctioned only for a genuinely incapable host.'
    }
  }
  return { line: formatTokensLine({ phase, role, summary: capability.summary }), dangling: null }
}

function sh(args: string[], input?: string, maxBuffer?: number): string {
  // `env: process.env` explicit rather than relying on execFileSync's own
  // default: measured live under Bun, an omitted `env` resolves `PATH`
  // against a snapshot taken at process start, so a test that mutates
  // `process.env.PATH` after that (to place a fake `gh` ahead of the real
  // one — `detect.test.ts`'s sanctioned PATH-boundary technique, since
  // module-level mocking is rejected repo-wide) silently falls through to
  // the real binary. Passing it explicitly is also just Node's own
  // documented default made real under this runtime.
  return execFileSync(args[0] as string, args.slice(1), {
    encoding: 'utf8',
    input,
    env: process.env,
    ...(maxBuffer === undefined ? {} : { maxBuffer })
  }).trim()
}

function shJson<T>(args: string[], maxBuffer?: number): T {
  return JSON.parse(sh(args, undefined, maxBuffer)) as T
}

type AssociatedPr = { number: number }
/**
 * `gh pr view --json comments` already returns each comment's `author`, so
 * this shim's fetch carries it. It is carried NO FURTHER: nothing in this
 * file calls `aggregateTaskTokenRows`, which is the one consumer the author
 * exists for, so the provenance path below still reads comment bodies alone
 * (`hasProvenance`, the verdict extractors) and drops the author on the
 * floor. Typed here rather than discarded at the parse boundary because the
 * author is what separates a role's own `Tokens:` report from a stranger's
 * pasted table — every agent in this model posts under the Principal's own
 * `gh` identity — and a future call site in this shim must not have to
 * rediscover that the field was available all along.
 */
type PrView = {
  number: number
  headRefName: string
  body: string
  mergedAt: string | null
  mergedBy?: { login?: string } | null
  comments: { body: string; author?: { login?: string } | null }[]
}

/**
 * The task Issue a merged pull request names, or `null` when none can be named: the Issue its body closes, or else
 * the Issue a `task/issue-<n>` branch carries. A tranche task branch carries a tranche and a task number, never an
 * Issue, so only its body can name one. The pull request's own number is never taken for the task. A pull request
 * on no task branch names a task only when the Issue its body closes carries a tranche label.
 */
export function mergedTaskIssue(
  ref: { tranche: string | null; taskId: string } | null,
  closedIssue: number | null,
  issueLabels: string[]
): number | null {
  if (!isEligibleForProvenance(ref, issueLabels)) return null
  if (closedIssue !== null) return closedIssue
  if (ref !== null && ref.tranche === null) {
    const issue = Number(ref.taskId)
    return Number.isInteger(issue) && issue > 0 ? issue : null
  }
  return null
}

/** The run id the post-merge job writes a pull request's merge on: the same for every run of the job on that merge. */
export function mergeRunId(repository: string, pr: number): string {
  return `vinaya-archive merge ${repository}#${pr}`
}

/**
 * Writes one `log.change.merged` record for a task's merged pull request, on a Log handle opened for the task's work
 * reference, stamped with the merge's own time and the login that merged it, then drains the recorder so the record
 * is sent before the program returns: a workflow runner keeps no local copy. A recorder that is off (no Log
 * configured) or an absent token is reported by the address decision before the write. Failures of the Log
 * leave the rest of the archive program running.
 */
export async function recordTaskMerge(
  merge: { repository: string; pr: number; issue: number; mergedAt: string; mergedBy: string | undefined },
  { resolveLogAddress, recorder }: Pick<ArchiveDeps, 'resolveLogAddress' | 'recorder'>
): Promise<void> {
  try {
    const address = await resolveLogAddress()
    if (address.kind === 'none') {
      process.stdout.write(`[vinaya-archive] merge of PR #${merge.pr} not recorded in the Log — ${address.reason}\n`)
      return
    }
    const when = Date.parse(merge.mergedAt)
    const rec = recorder()
    const log = rec.handle(mergeRunId(merge.repository, merge.pr), merge.repository, String(merge.issue))
    if (log !== undefined) {
      log.change.merged({
        ...(Number.isFinite(when) ? { when } : {}),
        ...(merge.mergedBy ? { by: merge.mergedBy } : {})
      })
      process.stdout.write(`[vinaya-archive] merge of PR #${merge.pr} recorded for Issue #${merge.issue}.\n`)
    }
    await rec.drain()
  } catch (err) {
    process.stdout.write(
      `[vinaya-archive] merge of PR #${merge.pr} not recorded in the Log — ${err instanceof Error ? err.message : String(err)}\n`
    )
  }
}

function parseMergeSha(args: string[]): string | null {
  for (const a of args) {
    const m = a.match(/^--merge-sha=(.+)$/)
    if (m) return m[1] as string
  }
  return null
}

/**
 * The newest Principal-authored frozen brief comment's URL on the task's
 * Issue, or `null`. Best-effort: a failed read or parse leaves `null`, which
 * the provenance block reports as DANGLING — a missing brief link never costs
 * the provenance post or the Issue close.
 */
function readBriefCommentUrl(issue: number, repoFlag: string, principals: string[]): string | null {
  try {
    const { comments } = shJson<{
      comments: { body: string; url: string; author?: { login?: string } | null }[]
    }>(['gh', 'issue', 'view', String(issue), '-R', repoFlag, '--json', 'comments'])
    const candidates = comments.map((c) => ({ body: c.body, url: c.url, author: c.author?.login ?? null }))
    return resolveNewestFrozenBrief(candidates, principals)?.url ?? null
  } catch {
    return null
  }
}

/** An Issue as the code host's REST API gives it, on its own and inside a timeline event. */
type ForgeIssue = {
  number: number
  state: string
  state_reason?: string | null
  body: string | null
  user: { login?: string } | null
  labels: Array<string | { name?: string }>
  pull_request?: unknown
  repository_url?: string
}

type TimelineEvent = { event?: string; source?: { issue?: ForgeIssue } }

/** Each timeline event carries a whole Issue, so one page is far larger than the child-process default buffer. */
const TIMELINE_MAX_BUFFER = 256 * 1024 * 1024

/** A tranche label, or a `**Tier:**` header line with a `## Objectives` section. */
function isTaskIssue(issue: ForgeIssue): boolean {
  if (issue.labels.some((l) => trancheSlugOf((typeof l === 'string' ? l : l.name) ?? '') !== null)) return true
  const body = issue.body ?? ''
  return /^[ \t]*(?:\*\*)?Tier[ \t]*(?:\*\*)?[ \t]*:/im.test(headerRegion(maskCode(body))) && hasObjectivesHeading(body)
}

/** A task Issue a configured Principal wrote — the only kind whose `**Repairs:**` line counts. */
function isPrincipalTaskIssue(issue: ForgeIssue, principals: string[]): boolean {
  return !issue.pull_request && isPrincipal(issue.user?.login ?? null, principals) && isTaskIssue(issue)
}

function readForgeIssue(repoFlag: string, number: number): ForgeIssue {
  const issue = shJson<ForgeIssue>(['gh', 'api', `repos/${repoFlag}/issues/${number}`])
  if (typeof issue?.state !== 'string' || !Array.isArray(issue.labels)) {
    throw new Error(`Issue #${number} was not read: the answer is no Issue.`)
  }
  return issue
}

/**
 * The task Issues of this repository that name `report` on their `**Repairs:**`
 * line, found through the report's timeline, page by page: a mention leaves a
 * `cross-referenced` event that carries the mentioning Issue whole. The code
 * host's search lags behind a merge, so it is not used.
 */
function fetchRepairTasks(repoFlag: string, report: number, principals: string[]): ForgeIssue[] {
  const own = `/repos/${repoFlag}`.toLowerCase()
  const tasks = new Map<number, ForgeIssue>()
  for (let page = 1; page <= ISSUES_MAX_PAGES; page++) {
    const batch = shJson<TimelineEvent[]>(
      ['gh', 'api', `repos/${repoFlag}/issues/${report}/timeline?per_page=${ISSUES_PER_PAGE}&page=${page}`],
      TIMELINE_MAX_BUFFER
    )
    if (!Array.isArray(batch)) throw new Error(`the timeline of Issue #${report} was not read: the answer is no list.`)
    for (const { event, source } of batch) {
      const issue = event === 'cross-referenced' ? source?.issue : undefined
      if (!issue?.repository_url?.toLowerCase().endsWith(own)) continue
      if (!isPrincipalTaskIssue(issue, principals)) continue
      if (readRepairsLine(issue.body ?? '').numbers.includes(report)) tasks.set(issue.number, issue)
    }
    if (batch.length < ISSUES_PER_PAGE) return [...tasks.values()]
  }
  throw new Error(`the timeline of Issue #${report} did not end within ${ISSUES_MAX_PAGES} pages.`)
}

/**
 * Closes one reported Issue when every task Issue naming it is done; `merged`
 * counts as done whatever its state. Returns what happened to it, for the job's log.
 */
function closeRepairedReport(repoFlag: string, report: number, merged: number, principals: string[]): string {
  const target = readForgeIssue(repoFlag, report)
  if (target.pull_request) return 'is a pull request — left alone.'
  if (isTaskIssue(target)) return 'is a task Issue — left alone.'
  if (target.state === 'closed') return 'is already closed — nothing changed.'

  const waiting = fetchRepairTasks(repoFlag, report, principals)
    .filter((t) => t.number !== merged && !(t.state === 'closed' && t.state_reason === 'completed'))
    .map((t) => {
      if (t.state !== 'closed') return `task Issue #${t.number} is open`
      return `task Issue #${t.number} was closed as ${(t.state_reason ?? 'unstated').replace('_', ' ')}`
    })
  if (waiting.length > 0) return `left open — ${waiting.join('; ')}.`

  sh(['gh', 'issue', 'close', String(report), '-R', repoFlag, '--reason', 'completed'])
  return 'closed as completed — every task Issue that names it is done.'
}

/**
 * The post-merge job's last step: closes what the merged task's Issue says it
 * repairs. The line is read from the Issue, never from the pull request, whose
 * text a Developer writes. Returns the exit code: a failed read or close of
 * one report still lets the others be looked at, and ends the job as failed.
 */
function closeRepairedReports(repoFlag: string, merged: number | null, deps: ArchiveDeps): number {
  if (merged === null) return 0
  const failed = (what: string, err: unknown) =>
    console.error(`[vinaya-archive] FAILED — ${what}: ${err instanceof Error ? err.message : String(err)}`)

  let principals: string[]
  let reports: number[]
  try {
    const task = readForgeIssue(repoFlag, merged)
    const line = readRepairsLine(task.body ?? '')
    if (line.error !== null) {
      process.stdout.write(`[vinaya-archive] Issue #${merged}: ${line.error} No reported Issue is closed from it.\n`)
    }
    if (line.numbers.length === 0) return 0
    principals = deps.principalAllowlist()
    if (!isPrincipalTaskIssue(task, principals)) {
      process.stdout.write(
        `[vinaya-archive] Issue #${merged} is no task Issue a configured Principal wrote — its \`**Repairs:**\` line is ignored.\n`
      )
      return 0
    }
    reports = line.numbers.filter((n) => n !== merged)
  } catch (err) {
    failed(`the reported Issues of task Issue #${merged} were not read`, err)
    return 1
  }

  let exit = 0
  for (const report of reports) {
    try {
      const outcome = closeRepairedReport(repoFlag, report, merged, principals)
      process.stdout.write(`[vinaya-archive] reported Issue #${report} ${outcome}\n`)
    } catch (err) {
      failed(`reported Issue #${report} was not looked after`, err)
      exit = 1
    }
  }
  return exit
}

export async function runArchive(args: string[], deps: ArchiveDeps): Promise<number> {
  if (ring2AsyncAuditsDisabled()) {
    process.stdout.write('[vinaya-archive] rings.ring2_asyncAudits is `false` — skipping, nothing changed.\n')
    return 0
  }

  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya-archive` from inside your repo.')
    return 1
  }
  if (!repo.owner || !repo.repo) {
    console.error('Error: could not resolve a GitHub owner/repo from the `origin` remote.')
    return 1
  }
  const repoFlag = `${repo.owner}/${repo.repo}`

  const mergeSha = parseMergeSha(args) ?? sh(['git', 'rev-parse', 'HEAD'])

  const associated = shJson<AssociatedPr[]>(['gh', 'api', `repos/${repoFlag}/commits/${mergeSha}/pulls`])
  if (associated.length === 0) {
    process.stdout.write(`[vinaya-archive] no associated PR for merge ${mergeSha} — skip.\n`)
    return 0
  }

  const prNumber = (associated[0] as AssociatedPr).number
  const pr = shJson<PrView>([
    'gh',
    'pr',
    'view',
    String(prNumber),
    '-R',
    repoFlag,
    '--json',
    'number,headRefName,body,mergedAt,mergedBy,comments'
  ])

  // Same OR-of-two-signals eligibility as archive-task.ts: a
  // `task/<tranche>/<id>` branch, or the closed Issue itself carrying a
  // `vinaya/tranche:*` label — branch-name-only detection silently skips a
  // real task closure otherwise.
  const ref = taskRefFromBranch(pr.headRefName)
  const { issue: candidateIssue } = extractIssue(pr.body, REGION_PREFIXES)
  let issueLabels: string[] = []
  if (ref === null) {
    if (candidateIssue !== null) {
      issueLabels = shJson<{ labels: { name: string }[] }>([
        'gh',
        'issue',
        'view',
        String(candidateIssue),
        '-R',
        repoFlag,
        '--json',
        'labels'
      ]).labels.map((l) => l.name)
    }
  }

  // The merge is written into the Log before any skip below: a task reviewed outside a loop run and merged by a
  // person has no other writer of its merged record, and its branch is exactly a non-tranche one.
  const mergedIssue = pr.mergedAt ? mergedTaskIssue(ref, candidateIssue, issueLabels) : null
  if (mergedIssue !== null && pr.mergedAt) {
    await recordTaskMerge(
      {
        repository: repoFlag,
        pr: pr.number,
        issue: mergedIssue,
        mergedAt: pr.mergedAt,
        mergedBy: pr.mergedBy?.login || undefined
      },
      deps
    )
  }

  if (!isEligibleForProvenance(ref, issueLabels)) {
    process.stdout.write(
      `[vinaya-archive] non-task branch (${pr.headRefName}) and closing Issue carries no vinaya/tranche:* label — skip.\n`
    )
    return 0
  }

  const comments = pr.comments.map((c) => c.body)
  if (hasProvenance(comments)) {
    process.stdout.write(`[vinaya-archive] provenance already present on PR #${pr.number} — skip (idempotent).\n`)
    // A run that failed after posting the record left the reports open; only this step repairs that.
    return closeRepairedReports(repoFlag, mergedIssue, deps)
  }

  // Frozen-brief resolution is a trust decision: resolve the Principal list
  // before any write, so a refusal never leaves a half-done close-out that the
  // idempotency skip above would then hide on a re-run.
  let principals: string[]
  try {
    principals = deps.principalAllowlist()
  } catch (err) {
    if (err instanceof PrincipalsUnresolvedError) {
      console.error(`Error: ${err.message}`)
      return 1
    }
    throw err
  }

  const briefCommentUrl = candidateIssue === null ? null : readBriefCommentUrl(candidateIssue, repoFlag, principals)

  const facts: MergedPrFacts = {
    number: pr.number,
    headRefName: pr.headRefName,
    body: pr.body,
    mergedAt: pr.mergedAt ?? '',
    mergeSha,
    comments,
    briefCommentUrl
  }

  const { block, issue, dangling } = buildProvenanceBlock(facts)

  const phase = `${ref ? ref.taskId : pr.headRefName}: archive`
  const tokensResult = renderArchiveTokensLine(deps.meteringCapability(), phase, 'Archivist')
  // A missing/anomalous Tokens row is never a reason to withhold the whole
  // comment: provenance and Issue-closure are a separate, pre-existing duty
  // this feature must not put at risk (a BLOCKER review finding — an earlier
  // version refused the entire post here, losing both over one token row).
  const tokensAddition = tokensResult.line !== null ? tokensResult.line : `DANGLING (tokens): ${tokensResult.dangling}`
  const blockWithTokens = `${block}\n\n${tokensAddition}`

  process.stdout.write(`[vinaya-archive] posting provenance block to PR #${pr.number}...\n`)
  sh(['gh', 'pr', 'comment', String(pr.number), '-R', repoFlag, '--body-file', '-'], blockWithTokens)
  process.stdout.write(`[vinaya-archive] provenance block posted to PR #${pr.number}.\n`)

  if (dangling.length > 0) {
    process.stdout.write(`[vinaya-archive] DANGLING (${dangling.length}): ${dangling.join('; ')}\n`)
  }
  if (tokensResult.dangling !== null) {
    process.stdout.write(`[vinaya-archive] DANGLING (tokens): ${tokensResult.dangling}\n`)
  }

  if (issue !== null) {
    process.stdout.write(`[vinaya-archive] closing Issue #${issue}...\n`)
    sh(['gh', 'issue', 'close', String(issue), '-R', repoFlag])
    const state = shJson<{ state: string }>([
      'gh',
      'issue',
      'view',
      String(issue),
      '-R',
      repoFlag,
      '--json',
      'state'
    ]).state
    if (state !== 'CLOSED') {
      console.error(`[vinaya-archive] FAILED — Issue #${issue} did not confirm CLOSED (state: ${state}).`)
      return 1
    }
    process.stdout.write(`[vinaya-archive] Issue #${issue} confirmed CLOSED.\n`)
  } else {
    process.stdout.write('[vinaya-archive] no Issue to close — Closes #N absent from PR body.\n')
  }

  const reports = closeRepairedReports(repoFlag, mergedIssue, deps)
  if (reports !== 0) return reports

  process.stdout.write('[vinaya-archive] PASS.\n')
  return 0
}

export async function archiveCommand(args: string[]): Promise<void> {
  process.exit(await runArchive(args, realDeps()))
}

// ---------------------------------------------------------------------------
// vinaya archive tranche <slug> — the tranche-level bookend. Refuses (no
// --force) if any Issue carrying `vinaya/tranche:<slug>` is still open —
// closing a tranche with unresolved work is never silently allowed, matching
// this product's refuse-by-default posture everywhere else. When the
// tranche is complete and its own task Issues are attached to a Milestone
// (never a Milestone titled exactly the slug, the retired legacy
// assumption), writes the retrospective into that Milestone's
// description and closes it only when no other task in it is still open.
// --yes skips the confirm prompt, same convention as init/eject/upgrade.
// ---------------------------------------------------------------------------

type Milestone = { number: number; title: string; description: string | null; state?: 'open' | 'closed' }
type TaskMilestoneRef = { number: number; title: string }
type LabeledIssueRef = { number: number; title: string; state: 'OPEN' | 'CLOSED'; milestone: TaskMilestoneRef | null }
type TaskPrForRetrospective = { number: number; issue: number | null }

/** GitHub's own page-size ceiling — the size every page of the walk below requests. */
const ISSUES_PER_PAGE = 100

/** Page-count ceiling — reaching it means either a tranche far larger than this model expects, or an endpoint ignoring `page=` and returning a full page forever; both must surface as an error rather than loop forever. */
const ISSUES_MAX_PAGES = 100

/**
 * Every Issue carrying `label`, across as many pages as it takes — never a
 * single capped `--limit` read. A tranche is not itself an Issue and is
 * never deleted, so its Issue count only grows over its life; a fixed cap
 * silently drops the tail once a tranche's task count crosses it, and
 * `trancheArchivalStatus` below would then judge "complete" from a partial
 * Issue set, having never seen the still-open tasks past the cut line.
 *
 * REST (`gh api .../issues`), not `gh issue list --label` (the GraphQL-backed
 * command the archival check used before): the REST endpoint's own `page=`
 * parameter is what lets this walk explicitly to exhaustion rather than
 * trusting a single `--limit` value to be large enough. The endpoint also
 * returns pull requests carrying the label, so each page is filtered to
 * genuine Issues (no `pull_request` field) before counting.
 */
export function fetchTrancheIssuesByLabel(repoFlag: string, label: string): LabeledIssueRef[] {
  const out: LabeledIssueRef[] = []
  const params = new URLSearchParams({ labels: label, state: 'all', per_page: String(ISSUES_PER_PAGE) })
  for (let page = 1; page <= ISSUES_MAX_PAGES; page++) {
    params.set('page', String(page))
    const batch = shJson<
      Array<{
        number: number
        title: string
        state: string
        pull_request?: unknown
        milestone: { number: number; title: string } | null
      }>
    >(['gh', 'api', `repos/${repoFlag}/issues?${params.toString()}`])
    for (const issue of batch) {
      if ('pull_request' in issue) continue
      out.push({
        number: issue.number,
        title: issue.title,
        state: issue.state.toUpperCase() as 'OPEN' | 'CLOSED',
        milestone: issue.milestone ? { number: issue.milestone.number, title: issue.milestone.title } : null
      })
    }
    if (batch.length < ISSUES_PER_PAGE) return out
  }
  throw new Error(
    `fetchTrancheIssuesByLabel: "${label}" did not terminate within ${ISSUES_MAX_PAGES} pages (${ISSUES_MAX_PAGES * ISSUES_PER_PAGE} items) — refusing to keep walking.`
  )
}

/**
 * Every Issue in a Milestone's `state`, across as many pages as it takes —
 * never a single capped `--limit` read. `gh issue list` exposes no page
 * cursor flag, so this walks to exhaustion the way that CLI allows: each
 * round re-requests the same query with a `--limit` grown by one page's
 * worth of Issues, and a returned batch shorter than the `--limit` just
 * asked for means the Milestone had no more Issues left to return.
 * `--json state` keeps every request's payload to one small field per
 * Issue, so even the largest re-fetch this loop reaches stays far under
 * the child-process output buffer a full-body Milestone read can overrun.
 */
export function fetchMilestoneIssueStates(
  repoFlag: string,
  milestoneNumber: number
): Array<{ state: 'OPEN' | 'CLOSED' }> {
  for (let page = 1; page <= ISSUES_MAX_PAGES; page++) {
    const limit = page * ISSUES_PER_PAGE
    const batch = shJson<Array<{ state: 'OPEN' | 'CLOSED' }>>([
      'gh',
      'issue',
      'list',
      '-R',
      repoFlag,
      '--milestone',
      String(milestoneNumber),
      '--state',
      'all',
      '--json',
      'state',
      '--limit',
      String(limit)
    ])
    if (batch.length < limit) return batch
  }
  throw new Error(
    `fetchMilestoneIssueStates: milestone #${milestoneNumber} did not terminate within ${ISSUES_MAX_PAGES} pages (${ISSUES_MAX_PAGES * ISSUES_PER_PAGE} items) — refusing to keep walking.`
  )
}

/**
 * The Milestone this tranche's own task Issues are actually attached to —
 * never a Milestone titled exactly the slug. Several
 * tranches can legitimately share one Milestone whose title names neither —
 * reading it off the Issues themselves is the only way to find the right
 * one. `null` when no Issue in the tranche carries a Milestone at all —
 * nothing to write a retrospective into.
 */
export function resolveTaskMilestone(issues: readonly LabeledIssueRef[]): TaskMilestoneRef | null {
  for (const issue of issues) {
    if (issue.milestone) return issue.milestone
  }
  return null
}

/**
 * The tranche's figures, counted from the run summaries the Log holds. Pure: the
 * summaries arrive as an argument and nothing is read from the forge or a pull
 * request comment.
 */
export function retrospectiveForTranche(
  slug: string,
  taskPrs: TaskPrForRetrospective[],
  log: RetrospectiveLog
): Retrospective {
  return retrospectiveOf({ slug, taskPrs, log })
}

/**
 * The `### Retrospective: <slug>` section `archive tranche` appends to the
 * Milestone description once a tranche is complete — task count, the merged PR
 * list, and the figures counted from the Log. Pure: renders the section text
 * from the tranche's merged task PRs and its `Retrospective`; never writes
 * anywhere itself.
 */
export function renderRetrospectiveSection(
  slug: string,
  taskPrs: TaskPrForRetrospective[],
  retrospective: Retrospective = retrospectiveForTranche(slug, taskPrs, { readable: false, summaries: [] })
): string {
  const mergedList = taskPrs.map((pr) => `#${pr.number}`).join(', ') || 'none'
  const [rounds, ...rest] = retrospectiveLines(retrospective)
  return [
    `### Retrospective: ${slug}`,
    '',
    `- Tasks: ${taskPrs.length}`,
    rounds,
    `- Merged PRs: ${mergedList}`,
    ...rest
  ].join('\n')
}

/**
 * Splices `section` into a Milestone description — appended at the end on
 * a first run, or replacing an EXISTING `### Retrospective: <slug>` block
 * in place (up to the next `###` heading or end of description) on a
 * re-run, so re-archiving never duplicates the section.
 */
export function appendRetrospectiveSection(description: string, slug: string, section: string): string {
  const escapedSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // No `m` flag: `$` must mean the true end of the string, never "before any
  // line terminator" — with `m` set, the lazy `[\s\S]*?` below matched zero
  // characters (the blank line right after the heading already satisfies a
  // multiline `$`), replacing only the heading and leaving the old body
  // stranded underneath the new one. `(^|\n)` stands in for `^` in multiline
  // mode instead, and its capture is restored in the replacement so the
  // separating newline (or true start of description) survives.
  const existing = new RegExp(`(^|\\n)### Retrospective: ${escapedSlug}\\n[\\s\\S]*?(?=\\n### |$)`)
  if (existing.test(description)) {
    return `${description.replace(existing, `$1${section}`).trimEnd()}\n`
  }
  const trimmed = description.trimEnd()
  return `${trimmed}${trimmed.length > 0 ? '\n\n' : ''}${section}\n`
}

/** True when `description` already carries this tranche's `### Retrospective: <slug>` section. */
export function hasRetrospectiveSection(description: string, slug: string): boolean {
  const escapedSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|\\n)### Retrospective: ${escapedSlug}\\n`).test(description)
}

/** A tranche is archived once a CLOSED Milestone carries its retrospective — the one fact the Planner's gate reads. */
export function isArchivedMilestone(milestone: Pick<Milestone, 'state' | 'description'>, slug: string): boolean {
  return milestone.state === 'closed' && hasRetrospectiveSection(milestone.description ?? '', slug)
}

/**
 * Every Milestone the repository holds, in any state, across as many pages as
 * it takes — the same explicit page walk `fetchTrancheIssuesByLabel` uses, for
 * the same reason: a fixed cap silently drops the tail.
 */
function fetchAllMilestones(repoFlag: string): Milestone[] {
  const out: Milestone[] = []
  const params = new URLSearchParams({ state: 'all', per_page: String(ISSUES_PER_PAGE) })
  for (let page = 1; page <= ISSUES_MAX_PAGES; page++) {
    params.set('page', String(page))
    const batch = shJson<Milestone[]>(['gh', 'api', `repos/${repoFlag}/milestones?${params.toString()}`])
    out.push(...batch)
    if (batch.length < ISSUES_PER_PAGE) return out
  }
  throw new Error(
    `fetchAllMilestones: ${repoFlag} did not terminate within ${ISSUES_MAX_PAGES} pages (${ISSUES_MAX_PAGES * ISSUES_PER_PAGE} items) — refusing to keep walking.`
  )
}

/**
 * The Milestone titled exactly `title`, or `null`. A tranche whose Issues
 * carry no Milestone is archived into one titled with its slug — looking for
 * it first is what keeps a second run, or a run that died after creating it,
 * from creating a duplicate.
 */
export function findMilestoneByTitle(repoFlag: string, title: string): Milestone | null {
  return fetchAllMilestones(repoFlag).find((m) => m.title === title) ?? null
}

/** Every tranche slug the repository has a `vinaya/tranche:<slug>` label for. */
export function fetchTrancheSlugs(repoFlag: string): string[] {
  const out: string[] = []
  const params = new URLSearchParams({ per_page: String(ISSUES_PER_PAGE) })
  for (let page = 1; page <= ISSUES_MAX_PAGES; page++) {
    params.set('page', String(page))
    const batch = shJson<Array<{ name: string }>>(['gh', 'api', `repos/${repoFlag}/labels?${params.toString()}`])
    for (const { name } of batch) {
      const slug = trancheSlugOf(name)
      if (slug !== null && slug.length > 0) out.push(slug)
    }
    if (batch.length < ISSUES_PER_PAGE) return out
  }
  throw new Error(
    `fetchTrancheSlugs: ${repoFlag} did not terminate within ${ISSUES_MAX_PAGES} pages (${ISSUES_MAX_PAGES * ISSUES_PER_PAGE} items) — refusing to keep walking.`
  )
}

function parseTrancheArgs(args: string[]): { slug: string | null; yes: boolean; print: boolean } {
  const yes = args.includes('--yes')
  const print = args.includes('--print')
  const slug = args.find((a) => !a.startsWith('--')) ?? null
  return { slug, yes, print }
}

/**
 * Every merged task PR on the tranche's own branch prefix (`task/<slug>/…`)
 * with the task Issue its body closes. Read-only: a forge list, never a write.
 */
function fetchTaskPrs(repoFlag: string, slug: string): TaskPrForRetrospective[] {
  const prs = shJson<Array<{ number: number; body: string | null }>>([
    'gh',
    'pr',
    'list',
    '-R',
    repoFlag,
    '--state',
    'merged',
    '--search',
    `head:task/${slug}/`,
    '--json',
    'number,body',
    '--limit',
    '200'
  ])
  return prs.map((pr) => ({ number: pr.number, issue: extractIssue(pr.body ?? '', REGION_PREFIXES).issue }))
}

/**
 * The pure derivation this command now runs on: given every Issue carrying
 * `vinaya/tranche:<slug>` (any state), which of the three archival outcomes
 * applies. Split out from `runArchiveTranche` so the exact new logic — "is
 * this tranche done" answered from its own labeled Issues rather than from
 * a Milestone — is unit-testable with no `gh`/`execFileSync` mocking at all,
 * matching this repo's pure-evaluator/I-O-shim split used throughout
 * the process package (`coherence-checks.ts`, `fetch-milestone.ts`, …).
 */
export function trancheArchivalStatus(
  issues: LabeledIssueRef[]
): { kind: 'no-tranche' } | { kind: 'open'; openIssues: LabeledIssueRef[] } | { kind: 'complete' } {
  if (issues.length === 0) return { kind: 'no-tranche' }
  const openIssues = issues.filter((i) => i.state === 'OPEN')
  if (openIssues.length > 0) return { kind: 'open', openIssues }
  return { kind: 'complete' }
}

/**
 * A tranche's identity is its `vinaya/tranche:<slug>` label, not a Milestone
 * number: this command used to find an open Milestone titled the slug FIRST and list its Issues
 * via `?milestone=<number>` — a query that returns every Issue the Milestone
 * holds, not just this tranche's, so once one Milestone can legitimately
 * hold several tranches that query would silently close siblings the moment
 * their own task Issues (correctly) still showed open. Both the matching
 * rule and the Issue listing now go through the label instead: "is this
 * tranche done" is answered from its OWN Issues, before anything asks
 * whether a Milestone exists to close.
 *
 * The target Milestone is whatever the tranche's own task
 * Issues are attached to — `resolveTaskMilestone`, never a Milestone titled
 * exactly the slug, since several tranches can share one Milestone whose
 * title names neither. A complete tranche with no
 * Issue attached to any Milestone reports done with nothing to write into,
 * rather than erroring. The Milestone closes only once nothing else inside
 * it is still open — a shared Milestone stays open for its other tenants,
 * carrying this tranche's retrospective already recorded.
 */
export async function runArchiveTranche(args: string[], deps: ArchiveDeps): Promise<number> {
  const { slug, yes, print } = parseTrancheArgs(args)
  if (!slug) {
    console.error('Usage: vinaya-archive tranche <slug> [--yes | --print]')
    return 2
  }

  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya-archive tranche` from inside your repo.')
    return 1
  }
  if (!repo.owner || !repo.repo) {
    console.error('Error: could not resolve a GitHub owner/repo from the `origin` remote.')
    return 1
  }
  const repoFlag = `${repo.owner}/${repo.repo}`

  const issues = fetchTrancheIssuesByLabel(repoFlag, trancheLabel(slug))
  const status = trancheArchivalStatus(issues)
  if (status.kind === 'no-tranche') {
    console.error(`Error: no tranche found for '${slug}' in ${repoFlag} — no Issues carry ${trancheLabel(slug)}.`)
    return 1
  }
  if (print) {
    // Read-only: no prompt, no Milestone, no forge write. Collecting writes only the statistics layer's own store.
    const taskPrs = fetchTaskPrs(repoFlag, slug)
    const section = renderRetrospectiveSection(
      slug,
      taskPrs,
      retrospectiveForTranche(slug, taskPrs, await deps.collectLog())
    )
    process.stdout.write(`${section}\n`)
    return 0
  }
  if (status.kind === 'open') {
    console.error(
      `Error: tranche '${slug}' still has ${status.openIssues.length} open task(s) — refusing to close:\n` +
        status.openIssues.map((i) => `  #${i.number} — ${i.title}`).join('\n')
    )
    return 1
  }

  return (await archiveCompleteTranche({ owner: repo.owner, repo: repo.repo, repoFlag }, slug, issues, yes, deps)).exit
}

type ArchiveOutcome = { exit: number; changed: boolean }

/** How long a refused close waits for another run to rename the Milestone it created. */
const CLOSE_RETRY_WAIT_MS = 5000

/** The line starts `renderRetrospectiveSection` writes under its heading. */
const RETROSPECTIVE_LINE_STARTS = [
  '- Tasks: ',
  '- Rounds per task: ',
  '- Pauses by why and cause: ',
  '- Resumes by ruling kind: ',
  '- Refusal rate per check ',
  '- Checks not passed: ',
  '- Merged PRs: ',
  '- Time from first run start to last run end: ',
  '- Coverage: '
]

/**
 * True when `description` holds nothing a person wrote: it is empty, or it is
 * this tranche's own retrospective section and no line besides.
 */
function holdsNoOwnDescription(description: string, slug: string): boolean {
  const lines = description.split('\n').map((line) => line.trimEnd())
  const written = lines.filter((line) => line.length > 0)
  if (written.length === 0) return true
  const [heading, ...rest] = written
  return (
    heading === `### Retrospective: ${slug}` &&
    rest.every((line) => RETROSPECTIVE_LINE_STARTS.some((start) => line.startsWith(start)))
  )
}

/** The number of every Issue and pull request a Milestone holds, in any state. */
function fetchMilestoneMembers(repoFlag: string, milestoneNumber: number): number[] {
  const out: number[] = []
  const params = new URLSearchParams({
    milestone: String(milestoneNumber),
    state: 'all',
    per_page: String(ISSUES_PER_PAGE)
  })
  for (let page = 1; page <= ISSUES_MAX_PAGES; page++) {
    params.set('page', String(page))
    const batch = shJson<number[]>([
      'gh',
      'api',
      `repos/${repoFlag}/issues?${params.toString()}`,
      '--jq',
      '[.[].number]'
    ])
    out.push(...batch)
    if (batch.length < ISSUES_PER_PAGE) return out
  }
  throw new Error(
    `fetchMilestoneMembers: milestone #${milestoneNumber} did not terminate within ${ISSUES_MAX_PAGES} pages — refusing to keep walking.`
  )
}

/**
 * Puts an Issue on a Milestone. The code host can answer with an error although
 * it wrote the change, so a refused write is judged by reading the Issue again:
 * it is sent once more when the Issue does not carry the Milestone, and only a
 * second failure is thrown.
 */
function attachIssue(repoFlag: string, issue: number, milestone: number): void {
  const path = `repos/${repoFlag}/issues/${issue}`
  for (let attempt = 1; ; attempt++) {
    try {
      sh(['gh', 'api', '-X', 'PATCH', path, '--input', '-'], JSON.stringify({ milestone }))
      return
    } catch (error) {
      let carried: number | undefined
      try {
        carried = shJson<{ milestone: { number: number } | null }>(['gh', 'api', path]).milestone?.number
      } catch {
        // Unreadable: not known to be written. Writing the same Milestone twice changes nothing.
      }
      if (carried === milestone) return
      if (attempt === 2) throw error
    }
  }
}

/**
 * Takes every other open Milestone titled with the slug out of the way of the
 * one the tranche is archived into: one that holds nothing but this tranche's
 * Issues and no description of its own is emptied into `target`, renamed and
 * closed in one write. Nothing is deleted. Returns the ones left as they were.
 */
function clearDuplicateMilestones(
  repoFlag: string,
  slug: string,
  issues: readonly LabeledIssueRef[],
  target: number,
  milestones: readonly Milestone[]
): Milestone[] {
  const own = new Set(issues.map((i) => i.number))
  const kept: Milestone[] = []
  for (const other of milestones) {
    if (other.number === target || other.title !== slug || other.state === 'closed') continue
    const members = fetchMilestoneMembers(repoFlag, other.number)
    if (!members.every((n) => own.has(n)) || !holdsNoOwnDescription(other.description ?? '', slug)) {
      process.stdout.write(
        `Milestone #${other.number} is also titled '${slug}' and holds something else or a description of its own — left as it is.\n`
      )
      kept.push(other)
      continue
    }
    for (const n of members) attachIssue(repoFlag, n, target)
    retireMilestone(repoFlag, slug, other.number)
  }
  return kept
}

/** Renames and closes a duplicate. The new title holds a space, so no reader takes it for a tranche's slug. */
function retireMilestone(repoFlag: string, slug: string, milestoneNumber: number): void {
  const title = `${slug} duplicate ${milestoneNumber}`
  sh(
    ['gh', 'api', '-X', 'PATCH', `repos/${repoFlag}/milestones/${milestoneNumber}`, '--input', '-'],
    JSON.stringify({ title, state: 'closed' })
  )
  process.stdout.write(`Duplicate Milestone #${milestoneNumber} renamed to '${title}' and closed.\n`)
}

type SlugMilestone =
  | { kind: 'done'; outcome: ArchiveOutcome }
  | { kind: 'ready'; milestone: Milestone; confirmed: boolean; created: boolean }

/**
 * The one Milestone titled with the slug that a tranche is archived into, with
 * the duplicates cleared and every task Issue that carried no Milestone attached
 * to it. There is no lock between two runs, so the order of steps carries the
 * guarantee: create, then read the list, then choose.
 */
async function settleSlugMilestone(
  repoFlag: string,
  slug: string,
  issues: LabeledIssueRef[],
  yes: boolean,
  deps: ArchiveDeps
): Promise<SlugMilestone> {
  const archivedIn = (list: readonly Milestone[]) => list.find((m) => m.title === slug && isArchivedMilestone(m, slug))
  const alreadyArchived = (milestone: Milestone): SlugMilestone => {
    process.stdout.write(alreadyArchivedMessage(slug, milestone.number))
    return { kind: 'done', outcome: { exit: 0, changed: false } }
  }

  let milestones = fetchAllMilestones(repoFlag)
  const archived = archivedIn(milestones)
  if (archived) return alreadyArchived(archived)

  const attached = issues.flatMap((i) => (i.milestone?.title === slug ? [i.milestone.number] : []))
  for (const number of new Set(attached)) {
    if (milestones.some((m) => m.number === number)) continue
    milestones.push(shJson<Milestone>(['gh', 'api', `repos/${repoFlag}/milestones/${number}`]))
  }
  const titled = () => milestones.filter((m) => m.title === slug).sort((a, b) => a.number - b.number)
  const unattached = issues.filter((i) => !i.milestone)

  let confirmed = false
  const duplicated = titled().filter((m) => m.state !== 'closed').length > 1
  if (!yes && (titled().length === 0 || unattached.length > 0 || duplicated)) {
    const existing = titled()[0]
    const ok = await promptYesNo(
      attached.length === 0
        ? `Tranche '${slug}' is complete but none of its ${issues.length} task(s) carry a Milestone — ${existing ? `use Milestone #${existing.number}` : `create a Milestone titled '${slug}'`}, attach them, record the retrospective and close it?`
        : `Tranche '${slug}' is complete — attach its remaining tasks to the Milestone titled '${slug}', clear its duplicates, record the retrospective and close it?`,
      false
    )
    closeStdin()
    if (!ok) {
      process.stdout.write('Aborted. Nothing was changed.\n')
      return { kind: 'done', outcome: { exit: 0, changed: false } }
    }
    confirmed = true
  }

  let made: number | null = null
  if (titled().length === 0) {
    const { milestone, mine } = createMilestone(repoFlag, slug)
    if (mine) made = milestone.number
    // Another run may have created one at the same moment: read the list again before attaching anything.
    milestones = fetchAllMilestones(repoFlag)
    if (!milestones.some((m) => m.number === milestone.number)) {
      milestones.push({ ...milestone, title: slug, state: 'open' })
    }
    const finished = archivedIn(milestones)
    if (finished) {
      if (made !== null) retireMilestone(repoFlag, slug, made)
      return alreadyArchived(finished)
    }
  }

  const open = titled().filter((m) => m.state !== 'closed')
  const firstAttached = (list: Milestone[]) =>
    attached.map((n) => list.find((m) => m.number === n)).find((m) => m !== undefined)
  const target = (firstAttached(open) ?? firstAttached(titled()) ?? open[0] ?? titled()[0]) as Milestone

  clearDuplicateMilestones(repoFlag, slug, issues, target.number, milestones)
  for (const issue of unattached) attachIssue(repoFlag, issue.number, target.number)
  return { kind: 'ready', milestone: target, confirmed, created: made === target.number }
}

/**
 * Records the retrospective and closes a Milestone titled with the slug. The
 * code host refuses the close while another open Milestone holds the title, so
 * a refused close records the retrospective in a write of its own, gives the
 * other run time to rename its Milestone, clears what is left and asks once
 * more. Returns `false` when a duplicate kept for a person still blocks it.
 */
async function closeSlugMilestone(
  repoFlag: string,
  slug: string,
  issues: readonly LabeledIssueRef[],
  milestone: number,
  description: string,
  deps: ArchiveDeps
): Promise<boolean> {
  const write = (patch: { description?: string; state?: 'closed' }) =>
    sh(['gh', 'api', '-X', 'PATCH', `repos/${repoFlag}/milestones/${milestone}`, '--input', '-'], JSON.stringify(patch))
  try {
    write({ description, state: 'closed' })
    return true
  } catch {
    write({ description })
  }
  await deps.wait(CLOSE_RETRY_WAIT_MS)
  const kept = clearDuplicateMilestones(repoFlag, slug, issues, milestone, fetchAllMilestones(repoFlag))
  try {
    write({ state: 'closed' })
    return true
  } catch (error) {
    if (kept.length === 0) throw error
    const others = kept.map((m) => `#${m.number}`).join(', ')
    console.error(
      `Error: tranche '${slug}' is not archived. Its retrospective is recorded in Milestone #${milestone}, which stays open because the code host refuses to close it while Milestone ${others} is also titled '${slug}'. Rename Milestone ${others}, then run \`vinaya-archive tranche ${slug} --yes\` again.`
    )
    return false
  }
}

/**
 * Everything `archive tranche` does once a tranche is known to be finished:
 * find or create the Milestone, record the retrospective, close it when
 * nothing else holds it open. Idempotent — a tranche whose Milestone is
 * already closed and carries its retrospective changes nothing and says so.
 *
 * The target Milestone is whatever the tranche's own task Issues are attached
 * to. When that is one titled with the slug, or no Issue carries a Milestone,
 * `settleSlugMilestone` leaves one Milestone holding the tranche; an Issue on a
 * Milestone with any other title is never moved, and such a Milestone is never
 * renamed.
 */
async function archiveCompleteTranche(
  ctx: { owner: string; repo: string; repoFlag: string },
  slug: string,
  issues: LabeledIssueRef[],
  yes: boolean,
  deps: ArchiveDeps
): Promise<ArchiveOutcome> {
  const { repoFlag } = ctx
  const taskMilestone = resolveTaskMilestone(issues)
  let milestone: Milestone
  let confirmed = false
  let created = false
  // A Milestone titled with the slug, or none yet: one of them is settled on. Any other title is only read.
  const slugTitled = !taskMilestone || issues.some((i) => i.milestone?.title === slug)
  if (slugTitled) {
    const settled = await settleSlugMilestone(repoFlag, slug, issues, yes, deps)
    if (settled.kind === 'done') return settled.outcome
    ;({ milestone, confirmed, created } = settled)
  } else {
    milestone = shJson<Milestone>(['gh', 'api', `repos/${repoFlag}/milestones/${taskMilestone.number}`])
  }

  if (isArchivedMilestone(milestone, slug)) {
    process.stdout.write(alreadyArchivedMessage(slug, milestone.number))
    return { exit: 0, changed: false }
  }

  // O7: the Milestone can hold other tranches or backlog tasks — closing
  // it the moment THIS tranche finishes would close out work that is
  // still open. The raw `gh api .../issues?milestone=…` REST call
  // `tranchesAttachedToMilestone` (the forge-state modules) used for
  // this same question returns each Issue's FULL body/labels/etc — a
  // Milestone with more Issues than that call can hold in one response
  // overran `execFileSync`'s default output buffer (`ENOBUFS`) before a
  // single state could be read. `fetchMilestoneIssueStates` below asks for
  // only the one field this check needs (`gh issue list --json state`),
  // the same field-selecting shape already used a few lines up for this
  // tranche's own labeled Issues, so the payload stays small regardless of
  // how many Issues the Milestone holds.
  const milestoneIssues = fetchMilestoneIssueStates(repoFlag, milestone.number)
  const otherWorkOpen = milestoneIssues.some((i) => i.state === 'OPEN')

  // An attached Issue is not the whole of a Milestone's scope: its own
  // `### Tranche intents` section declares tranches that may not have been
  // cut into Issues yet, and those hold it open too.
  const description = milestone.description ?? ''
  const verdict = milestoneCloseDecision({
    otherWorkOpen,
    declaresIntents: hasTrancheIntentsSection(description),
    // The tranche being archived is `complete` by construction:
    // `trancheArchivalStatus` already proved every Issue carrying its label
    // is closed, so it is never re-read.
    declared: await declaredTranches(description, (declaredSlug) =>
      declaredSlug === slug ? Promise.resolve('complete') : deps.trancheLifecycle(ctx.owner, ctx.repo, declaredSlug)
    )
  })

  if (!yes && !confirmed) {
    const prompt = verdict.close
      ? `Close tranche '${slug}''s Milestone (#${milestone.number}, all tasks closed)?`
      : `Record tranche '${slug}''s retrospective in Milestone #${milestone.number} (${verdict.reasons.join('; ')} — leaving it open)?`
    const ok = await promptYesNo(prompt, false)
    closeStdin()
    if (!ok) {
      process.stdout.write('Aborted. Nothing was changed.\n')
      return { exit: 0, changed: false }
    }
  }

  // The retrospective: every merged task PR on this tranche's own branch
  // prefix (`task/<slug>/…`) with the task Issue it closes, counted against
  // the run summaries the Log holds. Never an Issue write — the section lands
  // in the Milestone description alone.
  const taskPrs = fetchTaskPrs(repoFlag, slug)
  const section = renderRetrospectiveSection(
    slug,
    taskPrs,
    retrospectiveForTranche(slug, taskPrs, await deps.collectLog())
  )
  const newDescription = appendRetrospectiveSection(description, slug, section)
  if (verdict.close && slugTitled) {
    const closed = await closeSlugMilestone(repoFlag, slug, issues, milestone.number, newDescription, deps)
    if (!closed) return { exit: 1, changed: true }
  } else {
    const patch: { description: string; state?: 'closed' } = { description: newDescription }
    if (verdict.close) patch.state = 'closed'
    sh(
      ['gh', 'api', '-X', 'PATCH', `repos/${repoFlag}/milestones/${milestone.number}`, '--input', '-'],
      JSON.stringify(patch)
    )
  }
  const madeNote = created ? ', created because none of its tasks carried one' : ''
  process.stdout.write(
    verdict.close
      ? `Tranche '${slug}' closed (Milestone #${milestone.number}${madeNote}), retrospective recorded.\n`
      : `Tranche '${slug}' retrospective recorded in Milestone #${milestone.number}${madeNote} (left open — ${verdict.reasons.join('; ')}).\n`
  )
  return { exit: 0, changed: true }
}

function alreadyArchivedMessage(slug: string, milestoneNumber: number): string {
  return `Tranche '${slug}' is already archived (Milestone #${milestoneNumber} is closed and carries its retrospective) — nothing changed.\n`
}

/**
 * Creates the Milestone a Milestone-less tranche is archived into. The code host
 * usually refuses a second Milestone with the same title, and the loser of a race
 * then finds the winner's (`mine: false`). It does not refuse when both requests
 * arrive together, so the caller reads the list again after this.
 */
function createMilestone(repoFlag: string, title: string): { milestone: Milestone; mine: boolean } {
  try {
    const milestone = JSON.parse(
      sh(['gh', 'api', '-X', 'POST', `repos/${repoFlag}/milestones`, '--input', '-'], JSON.stringify({ title }))
    ) as Milestone
    return { milestone, mine: true }
  } catch (error) {
    const raced = findMilestoneByTitle(repoFlag, title)
    if (raced) return { milestone: raced, mine: false }
    throw error
  }
}

/**
 * `vinaya archive tranches` — archive every finished tranche the forge shows
 * no closed retrospective Milestone for. The catch-up the daily scheduled run
 * makes, so a tranche that finished before the workflow could see it (or
 * whose closing event was missed) is archived within a day. A tranche with an
 * open task Issue is skipped, never refused; one whose archival fails does not
 * stop the others, and the exit code reports it.
 */
export async function runArchiveTranches(args: string[], deps: ArchiveDeps): Promise<number> {
  const yes = args.includes('--yes')
  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya-archive tranches` from inside your repo.')
    return 1
  }
  if (!repo.owner || !repo.repo) {
    console.error('Error: could not resolve a GitHub owner/repo from the `origin` remote.')
    return 1
  }
  const repoFlag = `${repo.owner}/${repo.repo}`
  const ctx = { owner: repo.owner, repo: repo.repo, repoFlag }

  const pending: Array<{ slug: string; issues: LabeledIssueRef[] }> = []
  for (const slug of [...new Set(fetchTrancheSlugs(repoFlag))]) {
    const issues = fetchTrancheIssuesByLabel(repoFlag, trancheLabel(slug))
    if (trancheArchivalStatus(issues).kind !== 'complete') continue
    const taskMilestone = resolveTaskMilestone(issues)
    const milestone =
      taskMilestone && !issues.some((i) => i.milestone?.title === slug)
        ? shJson<Milestone>(['gh', 'api', `repos/${repoFlag}/milestones/${taskMilestone.number}`])
        : fetchAllMilestones(repoFlag).find((m) => m.title === slug && isArchivedMilestone(m, slug))
    if (milestone && isArchivedMilestone(milestone, slug)) continue
    pending.push({ slug, issues })
  }

  if (pending.length === 0) {
    process.stdout.write('Every finished tranche is already archived — nothing changed.\n')
    return 0
  }
  if (!yes) {
    const ok = await promptYesNo(
      `Archive ${pending.length} finished tranche(s): ${pending.map((p) => p.slug).join(', ')}?`,
      false
    )
    closeStdin()
    if (!ok) {
      process.stdout.write('Aborted. Nothing was changed.\n')
      return 0
    }
  }

  let failed = 0
  for (const { slug, issues } of pending) {
    try {
      const outcome = await archiveCompleteTranche(ctx, slug, issues, true, deps)
      if (outcome.exit !== 0) failed++
    } catch (error) {
      failed++
      console.error(
        `Error: tranche '${slug}' was not archived — ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  return failed === 0 ? 0 : 1
}

export async function archiveTrancheCommand(args: string[]): Promise<void> {
  process.exit(await runArchiveTranche(args, realDeps()))
}

export async function archiveTranchesCommand(args: string[]): Promise<void> {
  process.exit(await runArchiveTranches(args, realDeps()))
}

// Run as a program (`vinaya-archive`): started through the shared program entry.
if (isEntryPoint(import.meta.url, 'archive')) {
  const { runProgram } = await import('../../tools/program-entry.js')
  await runProgram('archive', async (argv: string[]) => {
    const [subcommand, ...rest] = argv
    if (subcommand === 'tranche') {
      await archiveTrancheCommand(rest)
    } else if (subcommand === 'tranches') {
      await archiveTranchesCommand(rest)
    } else {
      await archiveCommand(argv)
    }
  })
}
