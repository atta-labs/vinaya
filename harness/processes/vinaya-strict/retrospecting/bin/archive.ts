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
import { execFile, execFileSync } from 'node:child_process'

import { formatTokensLine } from '../../tools/pr-report/tokens/report-tokens'
import { retrospectiveLines, retrospectiveOf, type Retrospective, type RetrospectiveLog } from '../retrospective'
import { headerRegion, readRepairsLine, resolveNewestFrozenBrief } from '../../tools/task-contract/brief-validation'
import { trancheLabel, trancheSlugOf } from '../../tools/task-contract/forge/labels'
import { hasObjectivesHeading } from '../../tools/task-contract/objectives'
import { isPrincipal } from '../../tools/task-contract/waiver-label'
import { maskCode } from '@harness/kernel/adapters/code-host/github/strip-code'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
import { listMilestoneItems } from '@harness/kernel/adapters/code-host/github/milestone-pull-requests'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import type { Group, GroupUpdate, Task, Tracker } from '@harness/kernel/adapters/tracker/tracker'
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
import { PrincipalsUnresolvedError } from '../../integration/config/compose.js'
import { checkoutSettings, trustedPrincipals } from '../../integration/config/read-settings.js'
import { declaredTranches, milestoneCloseDecision, type TrancheLifecycle } from '../archivist/milestone-close-hold.js'
import { realDeps as meteringRealDeps } from '../../tools/pr-report/tokens/bin/tokens.js'
import { runRecorder, type RunRecorder } from '@harness/kernel/log/run-recorder.js'
import { settingsFrom } from '@harness/kernel/config/loader/config-provider.js'
import { resolveProcessOtlpAddress } from '@harness/kernel/log/log-sink.js'

// `rings.ring2_asyncAudits` means what it says: `true` (the default — an
// absent key resolves the same way) RUNS the async audits, so the
// Archivist's real work runs exactly as it always has. `false` is the
// opt-OUT — the only value that changes behavior — and skips it. An
// unreadable/invalid config resolves the same as absent: real work runs.
// (Prior to issue-545/O2 this boolean's sense was inverted; `vinaya upgrade`
// migrates a config still holding the old values.)
function ring2AsyncAuditsDisabled(): boolean {
  return checkoutSettings().get('rings.ring2_asyncAudits') === false
}

export type ArchiveDeps = {
  detectRepo: () => Promise<RepoInfo | null>
  /** Every read and write of a task, a label or a group goes through the tracker this returns. */
  tracker: (repository: string) => Tracker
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
 * The tracker of one repository. `gh` gets the environment as it is now, as `sh` gives it, and no CI snapshot is
 * read: the archive acts on what the code host holds at this moment, never on what a check step captured.
 */
export function archiveTracker(repository: string): Tracker {
  return resolveTracker(repository, {
    env: {},
    runner: (args, maxBuffer, signal) =>
      new Promise((resolve, reject) => {
        const child = execFile(
          'gh',
          args,
          { encoding: 'utf8', env: process.env, killSignal: 'SIGKILL', maxBuffer, signal },
          (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve(stdout))
        )
        child.stdin?.end()
      })
  })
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
    tracker: archiveTracker,
    meteringCapability: () => resolveMeteringCapability(meteringRealDeps()),
    trancheLifecycle: async (owner, repo, slug) => (await deriveTrancheFromForge(owner, repo, slug)).lifecycle,
    principalAllowlist: () => trustedPrincipals(),
    resolveLogAddress: () =>
      resolveProcessOtlpAddress({
        readSettings: () => settingsFrom({ logs: checkoutSettings().get('logs') }),
        env: () => process.env
      }),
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

function shJson<T>(args: string[]): T {
  return JSON.parse(sh(args)) as T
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
async function readBriefCommentUrl(tracker: Tracker, issue: number, principals: string[]): Promise<string | null> {
  try {
    return resolveNewestFrozenBrief(await tracker.listComments(String(issue)), principals)?.url ?? null
  } catch {
    return null
  }
}

/** A tranche label, or a `**Tier:**` header line with a `## Objectives` section. */
function isTaskIssue(task: Task): boolean {
  if (task.labels.some((label) => trancheSlugOf(label) !== null)) return true
  const body = task.body ?? ''
  return /^[ \t]*(?:\*\*)?Tier[ \t]*(?:\*\*)?[ \t]*:/im.test(headerRegion(maskCode(body))) && hasObjectivesHeading(body)
}

/** A task Issue a configured Principal wrote — the only kind whose `**Repairs:**` line counts. */
function isPrincipalTaskIssue(task: Task, principals: string[]): boolean {
  return isPrincipal(task.author ?? null, principals) && isTaskIssue(task)
}

/**
 * Pull requests share their numbers with tasks, and the tracker has no task for one. Throws when the number names no
 * pull request either, so a missing number is never taken for one.
 */
function readPullRequest<T>(repoFlag: string, number: number, fields: string): T {
  return shJson<T>(['gh', 'pr', 'view', String(number), '-R', repoFlag, '--json', fields])
}

/** The task Issues that name `report` on their `**Repairs:**` line, found among the tasks that mention it. */
async function fetchRepairTasks(tracker: Tracker, report: number, principals: string[]): Promise<Task[]> {
  const mentions = await tracker.listMentions(String(report))
  return mentions.filter(
    (task) => isPrincipalTaskIssue(task, principals) && readRepairsLine(task.body ?? '').numbers.includes(report)
  )
}

/**
 * Closes one reported Issue when every task Issue naming it is done; `merged`
 * counts as done whatever its state. Returns what happened to it, for the job's log.
 */
async function closeRepairedReport(
  tracker: Tracker,
  repoFlag: string,
  report: number,
  merged: number,
  principals: string[]
): Promise<string> {
  const target = await tracker.getTask(String(report))
  if (target === null) {
    readPullRequest(repoFlag, report, 'number')
    return 'is a pull request — left alone.'
  }
  if (isTaskIssue(target)) return 'is a task Issue — left alone.'
  if (target.state === 'closed') return 'is already closed — nothing changed.'

  const waiting = (await fetchRepairTasks(tracker, report, principals))
    .filter((t) => t.ref !== String(merged) && !(t.state === 'closed' && t.closeReason === 'completed'))
    .map((t) => {
      if (t.state !== 'closed') return `task Issue #${t.ref} is open`
      return `task Issue #${t.ref} was closed as ${(t.closeReason ?? t.otherCloseReason ?? 'unstated').replace('_', ' ')}`
    })
  if (waiting.length > 0) return `left open — ${waiting.join('; ')}.`

  await tracker.updateTask(String(report), { state: 'closed', closeReason: 'completed' })
  return 'closed as completed — every task Issue that names it is done.'
}

/**
 * The post-merge job's last step: closes what the merged task's Issue says it
 * repairs. The line is read from the Issue, never from the pull request, whose
 * text a Developer writes. Returns the exit code: a failed read or close of
 * one report still lets the others be looked at, and ends the job as failed.
 */
async function closeRepairedReports(
  tracker: Tracker,
  repoFlag: string,
  merged: number | null,
  deps: ArchiveDeps
): Promise<number> {
  if (merged === null) return 0
  const failed = (what: string, err: unknown) =>
    console.error(`[vinaya-archive] FAILED — ${what}: ${err instanceof Error ? err.message : String(err)}`)

  let principals: string[]
  let reports: number[]
  try {
    const task = await tracker.getTask(String(merged))
    const body = task === null ? readPullRequest<{ body: string | null }>(repoFlag, merged, 'body').body : task.body
    const line = readRepairsLine(body ?? '')
    if (line.error !== null) {
      process.stdout.write(`[vinaya-archive] Issue #${merged}: ${line.error} No reported Issue is closed from it.\n`)
    }
    if (line.numbers.length === 0) return 0
    principals = deps.principalAllowlist()
    if (task === null || !isPrincipalTaskIssue(task, principals)) {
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
      const outcome = await closeRepairedReport(tracker, repoFlag, report, merged, principals)
      process.stdout.write(`[vinaya-archive] reported Issue #${report} ${outcome}\n`)
    } catch (err) {
      failed(`reported Issue #${report} was not looked after`, err)
      exit = 1
    }
  }
  return exit
}

/**
 * Closes the merged task's Issue with no stated reason and reads it again, answering the state it is then in. One
 * already closed is not written, so the reason it was closed with stands. A number the tracker has no task for is
 * read as a pull request and never closed.
 */
async function closeMergedTask(tracker: Tracker, repoFlag: string, issue: number): Promise<string> {
  const ref = String(issue)
  const before = await tracker.getTask(ref)
  if (before === null) return readPullRequest<{ state: string }>(repoFlag, issue, 'state').state
  if (before.state !== 'closed') await tracker.updateTask(ref, { state: 'closed' })
  const after = await tracker.getTask(ref)
  if (after === null) throw new Error(`Issue #${issue} was not read: the tracker has no such task.`)
  return after.state.toUpperCase()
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
  const tracker = deps.tracker(repoFlag)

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
      const task = await tracker.getTask(String(candidateIssue))
      issueLabels =
        task?.labels ??
        readPullRequest<{ labels: { name: string }[] }>(repoFlag, candidateIssue, 'labels').labels.map((l) => l.name)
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
    return closeRepairedReports(tracker, repoFlag, mergedIssue, deps)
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

  const briefCommentUrl =
    candidateIssue === null ? null : await readBriefCommentUrl(tracker, candidateIssue, principals)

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
    const state = await closeMergedTask(tracker, repoFlag, issue)
    if (state !== 'CLOSED') {
      console.error(`[vinaya-archive] FAILED — Issue #${issue} did not confirm CLOSED (state: ${state}).`)
      return 1
    }
    process.stdout.write(`[vinaya-archive] Issue #${issue} confirmed CLOSED.\n`)
  } else {
    process.stdout.write('[vinaya-archive] no Issue to close — Closes #N absent from PR body.\n')
  }

  const reports = await closeRepairedReports(tracker, repoFlag, mergedIssue, deps)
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

/** The tracker's group as the Milestone this file names by its number. */
function toMilestone({ ref, title, description, state }: Group): Milestone {
  return { number: Number(ref), title, description, state }
}
type TaskMilestoneRef = { number: number; title: string }
type LabeledIssueRef = { number: number; title: string; state: 'OPEN' | 'CLOSED'; milestone: TaskMilestoneRef | null }
type TaskPrForRetrospective = { number: number; issue: number | null }

/**
 * Every task Issue carrying `label`, open and closed. The tracker pages to the
 * end and leaves pull requests out, and a failed page fails the read: a tranche
 * is never judged complete from part of its Issues.
 */
export async function fetchTrancheIssuesByLabel(tracker: Tracker, label: string): Promise<LabeledIssueRef[]> {
  const tasks = await tracker.listTasks({ labels: [label], state: 'all', omitBody: true })
  return tasks.map((task) => ({
    number: Number(task.ref),
    title: task.title,
    state: task.state === 'open' ? 'OPEN' : 'CLOSED',
    milestone:
      task.groupRef === undefined || task.group === null ? null : { number: Number(task.groupRef), title: task.group }
  }))
}

/** The state of every task Issue in a Milestone, without bodies, so a large Milestone stays small to hold. */
export async function fetchMilestoneIssueStates(
  tracker: Tracker,
  milestoneNumber: number
): Promise<Array<{ state: 'OPEN' | 'CLOSED' }>> {
  const tasks = await tracker.listTasks({ groupRef: String(milestoneNumber), state: 'all', omitBody: true })
  return tasks.map((task) => ({ state: task.state === 'open' ? 'OPEN' : 'CLOSED' }))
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

/** Every Milestone the repository holds, in any state. */
async function fetchAllMilestones(tracker: Tracker): Promise<Milestone[]> {
  return (await tracker.listGroups()).map(toMilestone)
}

/** One Milestone by number. One the tracker does not have is a failed read here, never an empty Milestone. */
async function readMilestone(tracker: Tracker, number: number): Promise<Milestone> {
  const group = await tracker.getGroup(String(number))
  if (group === null) throw new Error(`Milestone #${number} was not read: the tracker has no such milestone.`)
  return toMilestone(group)
}

/**
 * The Milestone titled exactly `title`, or `null`. A tranche whose Issues
 * carry no Milestone is archived into one titled with its slug — looking for
 * it first is what keeps a second run, or a run that died after creating it,
 * from creating a duplicate.
 */
export async function findMilestoneByTitle(tracker: Tracker, title: string): Promise<Milestone | null> {
  return (await fetchAllMilestones(tracker)).find((m) => m.title === title) ?? null
}

/** Every tranche slug the repository has a `vinaya/tranche:<slug>` label for. */
export async function fetchTrancheSlugs(tracker: Tracker): Promise<string[]> {
  return (await tracker.listLabels()).flatMap(({ name }) => {
    const slug = trancheSlugOf(name)
    return slug !== null && slug.length > 0 ? [slug] : []
  })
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
  const tracker = deps.tracker(repoFlag)

  const issues = await fetchTrancheIssuesByLabel(tracker, trancheLabel(slug))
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

  const ctx = { owner: repo.owner, repo: repo.repo, repoFlag, tracker }
  return (await archiveCompleteTranche(ctx, slug, issues, yes, deps)).exit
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

/**
 * The number of every Issue and pull request a Milestone holds, in any state. The tracker's lists leave pull requests
 * out, and a Milestone holding one must not be emptied, so the code host is asked for the whole content. An answer
 * that is no list is a failed read.
 */
async function fetchMilestoneMembers(repoFlag: string, milestoneNumber: number): Promise<number[]> {
  const fields = '[.[] | {number, state, title, pull_request: (.pull_request != null)}]'
  const list = await listMilestoneItems(repoFlag, String(milestoneNumber), async (args) =>
    sh(['gh', ...args, '--jq', fields], undefined, MEMBERS_MAX_BUFFER)
  )
  if (list.status !== 'ok') throw new Error(`the content of Milestone #${milestoneNumber} was not read.`)
  return list.items.map((item) => item.number)
}

const MEMBERS_MAX_BUFFER = 16 * 1024 * 1024

/**
 * Puts an Issue on a Milestone, named by number so that one of two with the same
 * title is meant. The code host can answer with an error although it wrote the
 * change, so a refused write is judged by reading the Issue again: it is sent
 * once more when the Issue does not carry the Milestone, and only a second
 * failure is thrown.
 */
async function attachIssue(tracker: Tracker, issue: number, milestone: number): Promise<void> {
  const ref = String(issue)
  const groupRef = String(milestone)
  for (let attempt = 1; ; attempt++) {
    try {
      await tracker.updateTask(ref, { groupRef })
      return
    } catch (error) {
      let carried: string | undefined
      try {
        carried = (await tracker.getTask(ref))?.groupRef
      } catch {
        // Unreadable: not known to be written. Writing the same Milestone twice changes nothing.
      }
      if (carried === groupRef) return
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
async function clearDuplicateMilestones(
  tracker: Tracker,
  repoFlag: string,
  slug: string,
  issues: readonly LabeledIssueRef[],
  target: number,
  milestones: readonly Milestone[]
): Promise<Milestone[]> {
  const own = new Set(issues.map((i) => i.number))
  const kept: Milestone[] = []
  for (const other of milestones) {
    if (other.number === target || other.title !== slug || other.state === 'closed') continue
    const members = await fetchMilestoneMembers(repoFlag, other.number)
    if (!members.every((n) => own.has(n)) || !holdsNoOwnDescription(other.description ?? '', slug)) {
      process.stdout.write(
        `Milestone #${other.number} is also titled '${slug}' and holds something else or a description of its own — left as it is.\n`
      )
      kept.push(other)
      continue
    }
    for (const n of members) await attachIssue(tracker, n, target)
    await retireMilestone(tracker, slug, other.number)
  }
  return kept
}

/** Renames and closes a duplicate. The new title holds a space, so no reader takes it for a tranche's slug. */
async function retireMilestone(tracker: Tracker, slug: string, milestoneNumber: number): Promise<void> {
  const title = `${slug} duplicate ${milestoneNumber}`
  await tracker.updateGroup(String(milestoneNumber), { title, state: 'closed' })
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
  tracker: Tracker,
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

  let milestones = await fetchAllMilestones(tracker)
  const archived = archivedIn(milestones)
  if (archived) return alreadyArchived(archived)

  const attached = issues.flatMap((i) => (i.milestone?.title === slug ? [i.milestone.number] : []))
  for (const number of new Set(attached)) {
    if (milestones.some((m) => m.number === number)) continue
    milestones.push(await readMilestone(tracker, number))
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
    const { milestone, mine } = await createMilestone(tracker, slug)
    if (mine) made = milestone.number
    // Another run may have created one at the same moment: read the list again before attaching anything.
    milestones = await fetchAllMilestones(tracker)
    if (!milestones.some((m) => m.number === milestone.number)) {
      milestones.push({ ...milestone, title: slug, state: 'open' })
    }
    const finished = archivedIn(milestones)
    if (finished) {
      if (made !== null) await retireMilestone(tracker, slug, made)
      return alreadyArchived(finished)
    }
  }

  const open = titled().filter((m) => m.state !== 'closed')
  const firstAttached = (list: Milestone[]) =>
    attached.map((n) => list.find((m) => m.number === n)).find((m) => m !== undefined)
  const target = (firstAttached(open) ?? firstAttached(titled()) ?? open[0] ?? titled()[0]) as Milestone

  await clearDuplicateMilestones(tracker, repoFlag, slug, issues, target.number, milestones)
  for (const issue of unattached) await attachIssue(tracker, issue.number, target.number)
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
  tracker: Tracker,
  repoFlag: string,
  slug: string,
  issues: readonly LabeledIssueRef[],
  milestone: number,
  description: string,
  deps: ArchiveDeps
): Promise<boolean> {
  const write = (patch: GroupUpdate) => tracker.updateGroup(String(milestone), patch)
  try {
    await write({ description, state: 'closed' })
    return true
  } catch {
    await write({ description })
  }
  await deps.wait(CLOSE_RETRY_WAIT_MS)
  const all = await fetchAllMilestones(tracker)
  const kept = await clearDuplicateMilestones(tracker, repoFlag, slug, issues, milestone, all)
  try {
    await write({ state: 'closed' })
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
  ctx: { owner: string; repo: string; repoFlag: string; tracker: Tracker },
  slug: string,
  issues: LabeledIssueRef[],
  yes: boolean,
  deps: ArchiveDeps
): Promise<ArchiveOutcome> {
  const { repoFlag, tracker } = ctx
  const taskMilestone = resolveTaskMilestone(issues)
  let milestone: Milestone
  let confirmed = false
  let created = false
  // A Milestone titled with the slug, or none yet: one of them is settled on. Any other title is only read.
  const slugTitled = !taskMilestone || issues.some((i) => i.milestone?.title === slug)
  if (slugTitled) {
    const settled = await settleSlugMilestone(tracker, repoFlag, slug, issues, yes, deps)
    if (settled.kind === 'done') return settled.outcome
    ;({ milestone, confirmed, created } = settled)
  } else {
    milestone = await readMilestone(tracker, taskMilestone.number)
  }

  if (isArchivedMilestone(milestone, slug)) {
    process.stdout.write(alreadyArchivedMessage(slug, milestone.number))
    return { exit: 0, changed: false }
  }

  // O7: the Milestone can hold other tranches or backlog tasks — closing
  // it the moment THIS tranche finishes would close out work that is
  // still open. Bodies are left out of the read, so a Milestone with many
  // Issues stays small to hold.
  const milestoneIssues = await fetchMilestoneIssueStates(tracker, milestone.number)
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
    const closed = await closeSlugMilestone(tracker, repoFlag, slug, issues, milestone.number, newDescription, deps)
    if (!closed) return { exit: 1, changed: true }
  } else {
    const patch: GroupUpdate = { description: newDescription }
    if (verdict.close) patch.state = 'closed'
    await tracker.updateGroup(String(milestone.number), patch)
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
async function createMilestone(tracker: Tracker, title: string): Promise<{ milestone: Milestone; mine: boolean }> {
  try {
    return { milestone: toMilestone(await tracker.createGroup({ title })), mine: true }
  } catch (error) {
    const raced = await findMilestoneByTitle(tracker, title)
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
  const tracker = deps.tracker(repoFlag)
  const ctx = { owner: repo.owner, repo: repo.repo, repoFlag, tracker }

  const pending: Array<{ slug: string; issues: LabeledIssueRef[] }> = []
  for (const slug of [...new Set(await fetchTrancheSlugs(tracker))]) {
    const issues = await fetchTrancheIssuesByLabel(tracker, trancheLabel(slug))
    if (trancheArchivalStatus(issues).kind !== 'complete') continue
    const taskMilestone = resolveTaskMilestone(issues)
    const milestone =
      taskMilestone && !issues.some((i) => i.milestone?.title === slug)
        ? await readMilestone(tracker, taskMilestone.number)
        : (await fetchAllMilestones(tracker)).find((m) => m.title === slug && isArchivedMilestone(m, slug))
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
