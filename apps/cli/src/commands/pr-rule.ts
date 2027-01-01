import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict
} from '@harness/workflow/tools/task-contract/verdict-extraction'
import { printJson } from '@harness/kernel/effects/envelope'
import {
  makeCheckError,
  postMarkedPullRequestComment,
  postTaskComment,
  nextRulingMarker,
  principalLogin,
  refuse
} from '@harness/workflow/tools/task-contract/forge/forge-write'
import {
  isRulingKind,
  LOOP_PAUSED_MARKER,
  RULING_KINDS,
  type RulingKind
} from '@harness/workflow/tools/task-contract/ruling-ordinal'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import { liveAdviceLog } from '@harness/workflow/tools/council/advice-log'
import {
  type PendingRulingDecision,
  pendingRulingDecision,
  recordRulingDecided,
  type RulingPost
} from '@harness/workflow/tools/council/ruling-decision'

/** Where a ruling is posted: a pull request, or the task Issue before any pull request exists. */
type RulingTarget = 'pr' | 'issue'

const KIND_LIST = RULING_KINDS.join('|')
const RETRY: Record<RulingTarget, string> = {
  pr: `vinaya pr rule <pr> --kind <${KIND_LIST}> --file <ruling.md>`,
  issue: `vinaya task rule <issue> --kind <${KIND_LIST}> --file <ruling.md>`
}
const LABEL: Record<RulingTarget, string> = { pr: 'PR', issue: 'Issue' }

/**
 * VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/verdict-extraction.ts contains:function firstFiveLines(comment: string): string {
 * `extractCodeReviewVerdict`/`extractSecurityReviewVerdict` treat "no
 * candidate line anywhere in the body" as the ONE case where `danglingNote`
 * carries this exact sentinel text — every other outcome (a clean verdict
 * with `danglingNote: null`, or a candidate line sitting outside the
 * extractor's first-five-line read window) means the file carries verdict
 * grammar somewhere and must be refused. Comparing against the sentinel,
 * rather than trusting `danglingNote === null` alone, is what catches a
 * `VERDICT:` line buried past line 5 — still a whole-body candidate, still
 * disqualifying.
 */
const NO_CODE_REVIEW_CANDIDATE = 'no code-reviewer verdict comment found on this PR'
const NO_SECURITY_CANDIDATE = 'no security-review verdict comment found on this PR'

/** Any line that opens a ruling marker comment, in any spelling: the command writes the marker, the file never does. */
const AUTHORED_MARKER_LINE = /<!--[^>]*:ruling:/i

function refuseIfCastsAVerdict(body: string, filePath: string, target: RulingTarget): void {
  const firstLine = body.split('\n', 1)[0] ?? ''
  if (/^\s*ESCALATE:/.test(firstLine)) {
    refuse([
      makeCheckError(
        'pr-rule-verdict',
        `${filePath}'s first line reads as an escalation (\`ESCALATE:\`) — a ruling is never an escalation.`,
        'Rewrite the file as a plain ruling, or route the escalation through its own channel, then retry.'
      )
    ])
  }

  const codeReview = extractCodeReviewVerdict([body])
  const security = extractSecurityReviewVerdict([body])
  const castsVerdict =
    codeReview.danglingNote !== NO_CODE_REVIEW_CANDIDATE || security.danglingNote !== NO_SECURITY_CANDIDATE
  if (castsVerdict) {
    refuse([
      makeCheckError(
        'pr-rule-verdict',
        `${filePath} carries verdict grammar (a \`VERDICT:\` line) — a ruling comment must never be mistaken for a code-review or security verdict.`,
        `Remove the \`VERDICT:\` line from the ruling file, then retry \`${RETRY[target]}\`.`
      )
    ])
  }
}

function refuseIfAuthoredMarker(body: string, filePath: string, target: RulingTarget): void {
  if (body.split('\n').some((line) => AUTHORED_MARKER_LINE.test(line))) {
    refuse([
      makeCheckError(
        'pr-rule-marker',
        `${filePath} carries its own ruling marker comment — the command writes the marker, with its number and kind, and never accepts one from the file.`,
        `Remove the marker line from the ruling file, then retry \`${RETRY[target]}\`.`
      )
    ])
  }
}

/** The comments' texts, and for an Issue the address `gh` read them at: the ruling is posted to that repository. */
function fetchCommentBodies(target: RulingTarget, ref: string): { bodies: string[]; url?: string } {
  const fields = target === 'issue' ? 'comments,url' : 'comments'
  let out: string
  try {
    out = execFileSync('gh', [target, 'view', ref, '--json', fields], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (err) {
    refuse([
      makeCheckError(
        'forge-fetch',
        `Could not fetch ${LABEL[target]} ${ref}'s comments (\`gh ${target} view\`): ${err instanceof Error ? err.message : String(err)}`,
        `Check \`gh auth status\` and network, then re-run \`${RETRY[target]}\`.`
      )
    ])
  }
  try {
    const read = JSON.parse(out) as { comments: Array<{ body: string }>; url?: string }
    return { bodies: read.comments.map((c) => c.body), url: read.url }
  } catch {
    refuse([
      makeCheckError(
        'forge-fetch',
        `Could not parse \`gh ${target} view ${ref} --json comments\` output.`,
        `Re-run \`${RETRY[target]}\`.`
      )
    ])
  }
}

type TimedComment = { body?: string; createdAt?: string }

/** A comment whose first line opens the loop's paused record, in either marker spelling. */
function isPauseComment(body: string | undefined): boolean {
  const first = (body ?? '').split('\n', 1)[0] ?? ''
  return [LOOP_PAUSED_MARKER.current, LOOP_PAUSED_MARKER.old].some((m) => first.trimStart().startsWith(`<!-- ${m}:`))
}

function ghJson(args: string[], what: string, retry: string): Record<string, unknown> {
  try {
    const out = execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return JSON.parse(out) as Record<string, unknown>
  } catch (err) {
    refuse([
      makeCheckError(
        'forge-fetch',
        `Could not read ${what} (\`gh ${args.slice(0, 2).join(' ')}\`): ${err instanceof Error ? err.message : String(err)}`,
        `The pause's place is unknown, so the ruling is not posted. Retry: check \`gh auth status\` and network, then re-run \`${retry}\`.`
      )
    ])
  }
}

/** The creation time of the newest pause comment, or null when there is none; a pause comment with no readable time refuses. */
function newestPauseTime(comments: TimedComment[] | undefined, what: string, retry: string): number | null {
  let newest: number | null = null
  for (const c of comments ?? []) {
    if (!isPauseComment(c.body)) continue
    const at = Date.parse(c.createdAt ?? '')
    if (Number.isNaN(at)) {
      refuse([
        makeCheckError(
          'forge-fetch',
          `A pause comment on ${what} carries no creation time, so the newest pause cannot be told.`,
          `The ruling is not posted. Retry: re-run \`${retry}\`.`
        )
      ])
    }
    if (newest === null || at > newest) newest = at
  }
  return newest
}

/**
 * Refuses a ruling on the task Issue when an open pull request that closes it
 * holds the newest pause comment: the paused run reads its ruling there.
 */
function refuseIfPauseIsOnPullRequest(issue: string): void {
  const retry = RETRY.issue
  const view = ghJson(
    ['issue', 'view', issue, '--json', 'comments,closedByPullRequestsReferences'],
    `Issue ${issue}'s comments and pull requests`,
    retry
  )
  const refs = (view.closedByPullRequestsReferences as Array<{ number: number }> | undefined) ?? []
  if (refs.length === 0) return
  const issueNewest = newestPauseTime(view.comments as TimedComment[] | undefined, `Issue ${issue}`, retry)
  let holder: { number: number; at: number } | null = null
  for (const ref of refs) {
    const pr = ghJson(
      ['pr', 'view', String(ref.number), '--json', 'comments,state'],
      `PR ${ref.number}'s comments`,
      retry
    )
    if (pr.state !== 'OPEN') continue
    const at = newestPauseTime(pr.comments as TimedComment[] | undefined, `PR ${ref.number}`, retry)
    if (at !== null && (holder === null || at > holder.at)) holder = { number: ref.number, at }
  }
  if (holder !== null && (issueNewest === null || holder.at > issueNewest)) {
    refuse([
      makeCheckError(
        'task-rule-pause-on-pr',
        `The newest pause comment is on open PR ${holder.number}, which closes Issue ${issue}: the paused run reads its ruling there, so a ruling on the Issue would never be read.`,
        `Post it where the run reads it: \`vinaya pr rule ${holder.number} --kind <${KIND_LIST}> --file <ruling.md>\`.`
      )
    ])
  }
}

/** The one `--kind` the invocation names, from the closed vocabulary; refuses a missing, repeated, valueless or unknown one. */
function readKind(rest: string[], target: RulingTarget): RulingKind {
  const indices = rest.flatMap((a, i) => (a === '--kind' ? [i] : []))
  if (rest.some((a) => a.startsWith('--kind='))) {
    refuse([
      makeCheckError(
        'forge-args',
        '`--kind=<kind>` is not accepted; pass `--kind <kind>` as two arguments.',
        `Re-run \`${RETRY[target]}\`.`
      )
    ])
  }
  if (indices.length !== 1) {
    refuse([
      makeCheckError(
        'forge-args',
        `A ruling names exactly one kind: pass \`--kind\` once (got ${indices.length}). The kinds are ${RULING_KINDS.join(', ')}.`,
        `Pass one \`--kind\`, then re-run \`${RETRY[target]}\`.`
      )
    ])
  }
  const value = rest[(indices[0] as number) + 1]
  if (value === undefined || !isRulingKind(value)) {
    refuse([
      makeCheckError(
        'forge-args',
        `\`--kind ${value ?? '(missing)'}\` is not a ruling kind. The kinds are ${RULING_KINDS.join(', ')}.`,
        `Pass one of them, then re-run \`${RETRY[target]}\`.`
      )
    ])
  }
  return value as RulingKind
}

/** What the Log will say of this post when it answers a question the Advisor kept an outcome for; `null` otherwise. */
async function adviceDecisionOf(post: RulingPost): Promise<PendingRulingDecision | null> {
  try {
    return pendingRulingDecision(await runtimeDirForRepoAsync(await resolveRepo(undefined, { quiet: true })), post)
  } catch {
    // A record is never a reason to refuse or change a ruling.
    return null
  }
}

/** One post-a-ruling path for both targets: the same validation, the same grammar checks, the same marker generation. */
async function postRuling(target: RulingTarget, args: string[]): Promise<void> {
  const retry = RETRY[target]
  const json = args.includes('--json')
  const rest = args.filter((a) => a !== '--json')

  const ref = rest[0]
  if (!ref || ref.startsWith('-')) {
    refuse([
      makeCheckError(
        'forge-args',
        `\`${target} rule\` requires the target ${LABEL[target]} number as the first argument.`,
        `Pass the ${LABEL[target]} number, e.g. \`${retry.replace(`<${target}>`, '123')}\`.`
      )
    ])
  }
  // Bare digits only: `ref` is spliced verbatim into the marker's HTML
  // comment (`<!-- vinaya:…:ruling:<ref>-<k> kind=<kind> -->`) and into
  // `gh`'s own argv — a URL or crafted ref could otherwise terminate the
  // comment early or forge a differently-shaped marker (a MEDIUM
  // security-review finding).
  if (!/^\d+$/.test(ref)) {
    refuse([
      makeCheckError(
        'forge-args',
        `\`${target} rule\` requires a bare ${LABEL[target]} number (e.g. \`123\`), not a URL or other ref — it is spliced into the marker comment.`,
        `Pass the bare ${LABEL[target]} number, then re-run \`${retry}\`.`
      )
    ])
  }

  const kind = readKind(rest, target)

  const fileIdx = rest.indexOf('--file')
  const filePath = fileIdx !== -1 ? rest[fileIdx + 1] : undefined
  if (!filePath) {
    refuse([
      makeCheckError(
        'forge-args',
        `\`${target} rule\` requires \`--file <ruling.md>\`.`,
        `Pass \`--file <path>\`, then re-run \`${retry}\`.`
      )
    ])
  }

  const login = await principalLogin(retry)

  let body: string
  try {
    body = readFileSync(filePath, 'utf8')
  } catch (err) {
    refuse([
      makeCheckError(
        'forge-args',
        `Could not read ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
        'Pass a readable `--file <path>`, then retry.'
      )
    ])
  }

  refuseIfCastsAVerdict(body, filePath, target)
  refuseIfAuthoredMarker(body, filePath, target)

  if (target === 'issue') refuseIfPauseIsOnPullRequest(ref)

  // Rulings posted before the rename carry the retired spelling; counting both
  // keeps `k` strictly increasing across the rename.
  const read = fetchCommentBodies(target, ref)
  const marker = nextRulingMarker(ref, read.bodies, kind)
  // Read before the post: a waiting run takes the ruling within seconds and clears its pause.
  const decision = await adviceDecisionOf({ target, number: Number(ref), file: filePath, text: body })
  const url =
    target === 'pr'
      ? postMarkedPullRequestComment(ref, marker, body)
      : await postTaskComment(ref.replace(/^0+(?=\d)/, ''), marker, body, read.url).catch((error) =>
          refuse([
            makeCheckError(
              'forge-comment',
              `Could not post comment on issue ${ref} (\`gh api\`): ${error instanceof Error ? error.message : String(error)}`,
              'Check `gh auth status` and network, then retry.'
            )
          ])
        )

  if (json) printJson({ posted: true, url, kind })
  else process.stdout.write(`${url}\n`)
  if (decision !== null) recordRulingDecided(liveAdviceLog, decision, { rulingKind: kind, by: login })
}

export function prRuleCommand(args: string[]): Promise<void> {
  return postRuling('pr', args)
}

/** The same ruling for the task Issue, for the pause that has no pull request yet. */
export function issueRuleCommand(args: string[]): Promise<void> {
  return postRuling('issue', args)
}

import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'

export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  'pr rule': { date: '2026-09-05', callsToday: 6, retiresVia: 'forgeWrite' },
  'task rule': { date: '2026-12-14', callsToday: 6, retiresVia: 'forgeWrite' }
}
