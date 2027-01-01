/**
 * The publication concern — posting a round's already-held verdicts and published marker to the
 * forge, idempotently, with a policy self-check before either verdict counts
 * as publishable (O3: a reviewer's own APPROVE/PASS never overrides the
 * evaluator).
 */

import type { Journal, RoundRecord, RoundRemark } from '@harness/workflow/tools/dev-review-policy/types'
import { renderPublishedMarker } from '@harness/workflow/tools/dev-review-policy/render-summary'
import { COMMENT_MARKER_PREFIX_CURRENT } from '@harness/workflow/tools/legacy-markers'
import { randomUUID } from 'node:crypto'
import { reconcilePullRequestComment } from '@harness/kernel/adapters/code-host/github/pull-request-comments'
import { resolveTrustedPrincipals } from '@harness/workflow/integration/config/compose'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  compareManifest,
  type EchoedManifest,
  type ManifestBindingResult,
  type ReviewInputManifest
} from '@harness/workflow/tools/task-contract/review-input-manifest'
import {
  consequentialFindings,
  evaluateCodeReview,
  evaluateSecurityReview,
  type ReviewPolicy
} from '@harness/workflow/tools/task-contract/review-policy'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict,
  type VerdictExtraction
} from '@harness/workflow/tools/task-contract/verdict-extraction'

import { defaultControlStoreDeps } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { redact } from '@harness/kernel/log/redact'
import { principalBodies } from '../bin/review-post.js'
import { controlStoreRoot, createEffectExecutor, sha256Hex } from '@harness/kernel/effects/effects.js'
import type { DeferredFindingsIssueRef } from '@harness/workflow/tools/task-contract/forge/forge-write.js'
import { sh } from './gate-reading.js'
import { markerComments, principalAllowlist } from './developer-dispatch.js'
import { heldVerdictPath, readIfExists } from './reviewer-dispatch.js'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths.js'

type ForgeEffectRecord = { effectId: string; status: 'started' | 'posted'; url?: string }

function forgeEffectPath(root: string, task: number, key: string): string {
  return runPath(root, task, { area: 'control', file: `effect-${key}.json` })
}

function readForgeEffect(path: string): ForgeEffectRecord | null {
  const raw = readIfExists(path)
  if (!raw) return null
  try {
    return JSON.parse(raw) as ForgeEffectRecord
  } catch {
    return null
  }
}

function writeForgeEffect(root: string, path: string, record: ForgeEffectRecord): void {
  ensureRunDir(dirname(path), root)
  writeFileSync(path, JSON.stringify(record), 'utf8')
}

/**
 * Posts through `poster` at most once per `key`: an effect id is recorded in
 * the outbox as `started` before `poster` runs, then overwritten as `posted`
 * (with the URL `poster` returned) right after — mirroring `dispatch.ts`'s
 * own effect-id-before/checked-after discipline (its doc comment,
 * `hasOwnDispatchLine`), adapted here to a comment post rather than a
 * process spawn since `DevReviewLoopEvent` carries no `effect_id` field to
 * key on (`hasOwnLoopLine`'s own doc comment, above). A rerun that finds an
 * already-`posted` record returns its recorded URL without calling `poster`
 * again — O1's "nothing is posted twice on a rerun."
 */
export function postForgeEffectOnce(root: string, task: number, key: string, poster: () => string): string {
  const path = forgeEffectPath(root, task, key)
  const existing = readForgeEffect(path)
  if (existing?.status === 'posted' && existing.url) return existing.url
  const effectId = existing?.effectId ?? randomUUID()
  writeForgeEffect(root, path, { effectId, status: 'started' })
  const url = poster()
  writeForgeEffect(root, path, { effectId, status: 'posted', url })
  return url
}

/**
 * The identity of what a verdict judges, never of how it words it: its value, the head and the review inputs it
 * echoes, and each finding's severity, location, id and state. Two renderings that differ only in prose reduce to the
 * same digest, so a rerun that words the same judgment differently posts nothing twice. A body that does not read as
 * a verdict falls back to its text.
 */
export function verdictJudgmentDigest(body: string, role: 'reviewer' | 'security'): string {
  const v = role === 'reviewer' ? extractCodeReviewVerdict([body]) : extractSecurityReviewVerdict([body])
  if (v.danglingNote || v.headSha === null) return sha256Hex(body)
  const findings = v.findingSeverities
    .map((f) => [f.severity, f.location, f.id, f.state])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return sha256Hex(
    JSON.stringify({
      role,
      value: v.value,
      head: v.headSha,
      base: v.baseSha,
      brief: v.briefHash,
      objectives: v.objectivesVersion,
      ruling: v.rulingOrdinal,
      pause: v.pauseBoundRuling ?? null,
      version: v.manifestVersion ?? null,
      policy: v.policyDigest,
      findings
    })
  )
}

/**
 * Posts `body` on `prNumber` through the shared `EffectExecutor`,
 * keyed by `key` — O1's "persist the effect identity before the
 * write," O2's "reconcile against the remote before a retry," in place of
 * `postForgeEffectOnce`'s own local `'posted'` flag, which cannot tell a
 * confirmed post apart from one whose confirmation was lost to a crash.
 * `inputVersion` is this round: a rerun of the SAME round posting the SAME
 * body reduces to the SAME identity, so a genuine rerun still posts nothing
 * twice, exactly as `postForgeEffectOnce` guaranteed.
 */
function postPrCommentOnce(
  task: number,
  round: number,
  key: string,
  prNumber: number,
  body: string,
  judgment?: 'reviewer' | 'security'
): string {
  const deps = defaultControlStoreDeps(controlStoreRoot)
  const executor = createEffectExecutor(deps, task, `dev-review-loop:${task}:${key}`)
  return executor.execute({
    key,
    identity: {
      operation: 'pr-comment',
      target: `pr:${prNumber}`,
      inputVersion: round,
      payloadDigest: judgment === undefined ? sha256Hex(body) : verdictJudgmentDigest(body, judgment)
    },
    poster: () => postPrComment(prNumber, body),
    reconcile: reconcilePullRequestComment(String(prNumber), () => {
      const principals = resolveTrustedPrincipals()
      return (login) => isPrincipal(login, principals)
    })
  })
}

/**
 * Raw `gh pr comment`, no marker line — deliberately NOT `postMarkedComment`
 * (`./forge-write.js`): that function forces a marker onto line 1, which
 * shifts every line of a rendered verdict down by one and pushes a present
 * `Objectives version:` line outside `extractCodeReviewVerdict`/
 * `extractSecurityReviewVerdict`'s five-line read window
 * (`verdict-extraction.ts`'s own `firstFiveLines`). Same temp-file-then-`gh
 * comment` shape `postMarkedComment` and `review-post.ts`'s own (unexported)
 * `postComment` both use.
 */
function postPrComment(pr: number, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-dev-review-loop-comment-'))
  const tmp = join(dir, 'comment.md')
  writeFileSync(tmp, body, 'utf8')
  try {
    return execFileSync('gh', ['pr', 'comment', String(pr), '--body-file', tmp], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Attributed bodies only — a comment whose author does not resolve as a
 * principal is not evidence that THIS run's own post landed (a security
 * review finding: this is the same untrusted-comment class a related finding
 * closed for `fetchRulings`/`fetchFrozenBrief`, reintroduced here). Reuses
 * `review-post.ts`'s `principalBodies` — the exact filter `checkReviewGate`
 * itself applies before calling either extractor — rather than a second,
 * parallel derivation.
 */
function fetchAllPrCommentBodies(pr: number): string[] {
  const out = sh('gh', ['pr', 'view', String(pr), '--json', 'comments'])
  return principalBodies(markerComments(out), principalAllowlist())
}

export type PublishInput = {
  task: number
  round: number
  prNumber: number
  /** The round's judged head — every posted verdict is expected to bind to this, re-verified after each post. */
  expectedHead: string
  /** Version 2 may publish another approved head without advancing the review round. */
  headScopedEffects?: boolean
  journal: Journal
  /** Which severities block is repository policy — the SAME resolved value `buildVerdictFromReview` derived this round's held verdicts under. */
  policy: ReviewPolicy
  /**
   * The manifest this round was dispatched against (task 5,
   * O3) — `compareManifest`, the SAME comparison the merge gate and
   * the driver's own pre-hold self-check call, is applied here too against
   * each posted verdict's echoed lines, so publication binds on EVERY field
   * (base, brief, objectives, ruling, policy), not just the head it already
   * re-checked. A posted verdict that does not fully bind is refused, never
   * published — the same "nothing published against state it never covered"
   * invariant, now field-complete rather than head-only.
   */
  manifest: ReviewInputManifest
  /**
   * O1: the backlog Issue this pull request's deferred findings were tracked
   * in, linked from the publication comment so the loop's readers can find the durable
   * record. `undefined` when nothing was deferred (O3) — the comment then
   * carries no link.
   */
  deferredIssue?: DeferredFindingsIssueRef
}

/** Publication identity keeps a later approved head separate while preserving legacy keys by default. */
export function publicationEffectKey(
  input: Pick<PublishInput, 'round' | 'expectedHead' | 'headScopedEffects'>,
  kind: 'reviewer-verdict' | 'security-verdict' | 'summary'
): string {
  return `${input.round}${input.headScopedEffects ? `-${input.expectedHead}` : ''}-${kind}`
}

/** The field names `compareManifest` reports as unbound — `[]` when everything binds. */
export function unboundFields(binding: ManifestBindingResult): string[] {
  const unbound: string[] = []
  if (!binding.head) unbound.push('head')
  if (!binding.base) unbound.push('base')
  if (!binding.briefHash) unbound.push('brief hash')
  if (!binding.objectivesVersion) unbound.push('objectives version')
  if (!binding.rulingOrdinal) unbound.push('ruling ordinal')
  if (!binding.policyDigest) unbound.push('policy digest')
  return unbound
}

/**
 * The echoed manifest a posted verdict re-parses to, compared against the
 * round's own manifest with the SAME `compareManifest` the gate uses
 * (O3). Never trusts the echo as provenance — it is read back from the posted
 * text only to confirm the comment still covers the manifest the round was
 * dispatched with (`patchIdOf` is deliberately not supplied here: a
 * just-posted verdict must bind by exact identity, never rely on a rebase
 * tolerance that only makes sense across a real head move at the gate).
 */
export function bindingOfPosted(posted: VerdictExtraction, manifest: ReviewInputManifest): ManifestBindingResult {
  const echoed: EchoedManifest = {
    headSha: posted.headSha,
    baseSha: posted.baseSha,
    briefHash: posted.briefHash,
    objectivesVersion: posted.objectivesVersion,
    rulingOrdinal: posted.rulingOrdinal,
    policyDigest: posted.policyDigest
  }
  return compareManifest(echoed, manifest)
}

/** The most remarks the publication comment lists, and the most characters of one remark's words. */
export const MAX_LISTED_REMARKS = 40
export const MAX_REMARK_CHARS = 500
/**
 * The most the words and the file of one entry take once made harmless, so that a full list stays under the 65,536
 * characters GitHub allows a comment.
 */
const MAX_REMARK_RENDERED_CHARS = 1200
const MAX_FILE_CHARS = 200
const MAX_FILE_RENDERED_CHARS = 300

export const REPAIRED_REMARKS_TITLE = '### Found in review and repaired'

/** Invisible: placed where GitHub would otherwise read a mention, a reference or a link. */
const BREAK = '\u200B'
const LINK_OR_MENTION = /[@#]|:(?=\/\/)|\bwww(?=\.)|\bGH-/gi
/** The characters that open Markdown, HTML, a verdict label or a marker; each is backslash-escaped. */
const MARKUP_CHARACTER = /[\\`*_[\]<>&~|$:!#@]/

/**
 * Reviewer-written text as one line of plain text: redacted, on one line, at most `maxChars` of its characters and
 * `maxRendered` once escaped, a cut marked with `…`. No character of it can open a heading, a code block, an HTML
 * element or comment, a mention, a link or a `VERDICT:` label.
 */
function harmlessText(text: string, maxChars: number, maxRendered: number): string {
  // Invisible format characters go first: one inside a secret would hide it from the redaction.
  const oneLine = redact(text.replace(/\p{Cf}/gu, ''), homedir())
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
  const characters = Array.from(oneLine)
  let cut = characters.length > maxChars
  const kept = cut ? characters.slice(0, maxChars - 1).join('') : oneLine
  let out = ''
  for (const character of kept.replace(LINK_OR_MENTION, (found) => `${found}${BREAK}`)) {
    const escaped = MARKUP_CHARACTER.test(character) ? `\\${character}` : character
    if (out.length + escaped.length >= maxRendered) {
      cut = true
      break
    }
    out += escaped
  }
  return cut ? `${out}…` : out
}

type RaisedRemark = { round: number; remark: RoundRemark }

/**
 * The remarks of earlier reviewed rounds that the last reviewed round no longer raises, each once as it was first
 * raised, and the rounds whose remarks are not on record. Two remarks are one when they share the finding key rounds
 * are compared by, or the loop identity a round issued them. A run with one reviewed round has neither, and a last
 * round without recorded remarks leaves nothing to compare with.
 */
function repairedRemarks(records: readonly RoundRecord[]): { repaired: RaisedRemark[]; unrecorded: number[] } {
  const reviewed = records.filter((record) => record.notReviewed === undefined)
  const last = reviewed.at(-1)
  if (last === undefined || reviewed.length < 2) return { repaired: [], unrecorded: [] }
  const unrecorded = [
    ...new Set(reviewed.filter((record) => record.remarks === undefined).map((record) => record.round))
  ].sort((a, b) => a - b)
  if (last.remarks === undefined) return { repaired: [], unrecorded }

  type Group = { first: RaisedRemark; names: string[]; standing: boolean }
  const groups = new Map<string, Group>()
  const all = new Set<Group>()
  for (const record of reviewed) {
    for (const remark of record.remarks ?? []) {
      const names = [`key:${remark.key}`, ...(remark.id === undefined ? [] : [`id:${remark.id}`])]
      const [group = { first: { round: record.round, remark }, names: [], standing: false }, ...others] = [
        ...new Set(names.flatMap((name) => groups.get(name) ?? []))
      ]
      all.add(group)
      // A remark that joins two groups makes them one, under the one raised first.
      for (const other of others) {
        if (other.first.round < group.first.round) group.first = other.first
        group.standing ||= other.standing
        names.push(...other.names)
        all.delete(other)
      }
      group.standing ||= record === last
      group.names.push(...names)
      for (const name of group.names) groups.set(name, group)
    }
  }
  const repaired = [...all]
    .filter((group) => !group.standing)
    .map((group) => group.first)
    .sort((a, b) => a.round - b.round)
  return { repaired, unrecorded }
}

/** The end of the publication comment: the repaired remarks under their title, or `''` when there is nothing to say. */
function repairedSection(records: readonly RoundRecord[]): string {
  const { repaired, unrecorded } = repairedRemarks(records)
  const parts: string[] = []
  if (repaired.length > 0) {
    const entries = repaired.slice(0, MAX_LISTED_REMARKS).map(({ round, remark }) => {
      const reviewer = remark.role === 'security' ? 'security reviewer' : 'code reviewer'
      const severity = harmlessText(remark.severity, 20, 40)
      const file = harmlessText(remark.file, MAX_FILE_CHARS, MAX_FILE_RENDERED_CHARS)
      const words = harmlessText(remark.words, MAX_REMARK_CHARS, MAX_REMARK_RENDERED_CHARS)
      return `- Round ${round}, ${reviewer}, ${severity}, ${file === '' ? 'no file named' : file}: ${words}`
    })
    parts.push(
      REPAIRED_REMARKS_TITLE,
      'An earlier round raised these remarks, and the last review no longer raises them.',
      entries.join('\n')
    )
    const leftOut = repaired.length - entries.length
    if (leftOut > 0) parts.push(`Left out of this list: ${leftOut} more ${leftOut === 1 ? 'remark' : 'remarks'}.`)
  }
  if (unrecorded.length > 0) {
    const rounds = `${unrecorded.length === 1 ? 'round' : 'rounds'} ${unrecorded.join(', ')}`
    parts.push(
      `The remarks of ${rounds} are not on record any more, so this comment cannot list all that was repaired.`
    )
  }
  return parts.map((part) => `\n\n${part}`).join('')
}

/** One entry of the repaired list: `repairedSection`'s line, whose every `:` inside the file and words is escaped. */
const REPAIRED_ENTRY = /^- Round (\d+), (code|security) reviewer, ([^,]*), ((?:\\.|[^\\:])*): (.*)$/

/** The text `harmlessText` was given, but for the cuts it made and the white space it joined. */
const plainText = (text: string): string => text.replaceAll(BREAK, '').replace(/\\(?<escaped>.)/g, '$<escaped>')

/** One entry read back from the repaired list of a publication comment. */
export type RepairedRemark = {
  round: number
  role: 'reviewer' | 'security'
  severity: string
  file: string
  words: string
}

/**
 * The repaired list of a publication comment, read back: the reader of `repairedSection`'s form. `null` for a comment
 * that is no publication comment or carries no such list, so a verdict that quotes the title is never one.
 */
export function readRepairedRemarks(comment: string): RepairedRemark[] | null {
  if (!comment.startsWith(`<!-- ${COMMENT_MARKER_PREFIX_CURRENT}:loop:published `)) return null
  const lines = comment.split(/\r?\n/)
  const title = lines.indexOf(REPAIRED_REMARKS_TITLE)
  if (title === -1) return null
  return lines.slice(title + 1).flatMap((line) => {
    const found = REPAIRED_ENTRY.exec(line)
    if (found === null) return []
    const [, round, reviewer, severity, file, words] = found as unknown as string[]
    return [
      {
        round: Number(round),
        role: reviewer === 'security' ? ('security' as const) : ('reviewer' as const),
        severity: plainText(severity as string),
        file: file === 'no file named' ? '' : plainText(file as string),
        words: plainText(words as string)
      }
    ]
  })
}

/**
 * The text of the publication comment: the hidden published marker
 * (`renderPublishedMarker`), then one plain sentence saying the review is
 * finished and in how many rounds, plus one linking the deferred-findings Issue
 * only when this publication opened or updated one. A round recorded more than
 * once (its checks were red before they were green) is taken from its last
 * record, so the marker and the count each hold it once. Last comes the list of
 * remarks that were repaired (`repairedSection`), when there is one to show.
 */
export function publicationComment(
  journal: Journal,
  expectedHead: string,
  deferredIssue?: DeferredFindingsIssueRef
): string {
  const rounds = [...new Map(journal.rounds.map((record) => [record.round, record])).values()]
  const marker = renderPublishedMarker({ rounds }, expectedHead)
  const after = rounds.length === 0 ? '' : ` after ${rounds.length} ${rounds.length === 1 ? 'round' : 'rounds'}`
  const finished = `The review is finished${after}, and the two verdicts are in the comments above.`
  const deferred = deferredIssue
    ? `\n\nDeferred findings that no longer block a round are tracked in #${deferredIssue.issue}.`
    : ''
  return `${marker}\n\n${finished}${deferred}${repairedSection(journal.rounds)}`
}

/** One carried verdict: the review seat it belongs to and the comment body its approval was cast with. */
export type CarriedVerdict = { seat: 'reviewer' | 'security'; body: string }

export type CarriedVerdictsInput = {
  task: number
  prNumber: number
  /** The head the carried approvals judged: every posted verdict is addressed to it, never to a repaired head. */
  judgedHead: string
  verdicts: readonly CarriedVerdict[]
}

/** The identity of one carried post: the judged head and the seat, apart from every round's own verdict keys. */
export function carriedVerdictEffectKey(judgedHead: string, seat: CarriedVerdict['seat']): string {
  return `carried-${judgedHead}-${seat}-verdict`
}

/**
 * Reads the pull request's comment bodies back through the extractor the merge gate calls for `seat` and throws
 * unless the newest verdict of that seat re-parses clean and names `judgedHead`.
 */
export function verifyCarriedReadBack(seat: CarriedVerdict['seat'], bodies: string[], judgedHead: string): void {
  const posted = (seat === 'reviewer' ? extractCodeReviewVerdict : extractSecurityReviewVerdict)(bodies)
  if (posted.danglingNote || posted.headSha?.toLowerCase() !== judgedHead.toLowerCase()) {
    throw new Error(
      `publishCarriedVerdicts: posted ${seat} verdict does not re-parse clean through its extractor bound to ${judgedHead}: ${posted.danglingNote ?? `headSha read back as ${String(posted.headSha)}`}`
    )
  }
}

/**
 * Posts each carried verdict as recorded, once per judgment and seat, then re-reads it through the same extractor the
 * merge gate calls and refuses a read-back that does not name the judged head. The body is never re-rendered or
 * relabeled for a repaired head, and no publication marker is posted.
 */
export function publishCarriedVerdicts(_root: string, input: CarriedVerdictsInput): void {
  const { task, prNumber } = input
  publishCarriedVerdictsThrough(
    {
      post: (key, body, seat) => void postPrCommentOnce(task, 0, key, prNumber, body, seat),
      read: () => fetchAllPrCommentBodies(prNumber)
    },
    input
  )
}

/** The forge access of a carried publication: one post per effect key, and the pull request's verdict comment bodies. */
export type CarriedVerdictIo = {
  post: (key: string, body: string, seat: CarriedVerdict['seat']) => void
  read: () => string[]
}

/** The carried publication over `io`: each verdict posted as recorded under its own key, then read back against the judged head. */
export function publishCarriedVerdictsThrough(io: CarriedVerdictIo, input: CarriedVerdictsInput): void {
  for (const { seat, body } of input.verdicts) {
    io.post(carriedVerdictEffectKey(input.judgedHead, seat), body, seat)
    verifyCarriedReadBack(seat, io.read(), input.judgedHead)
  }
}

/**
 * O1: at green, posts the two verdicts `writeHeldVerdict` already wrote for
 * `round`, then one publication comment from `renderPublishedMarker` — each through
 * `postForgeEffectOnce`'s idempotent forge-write, each re-read afterward
 * through the SAME extractors the merge gate calls (`extractCodeReviewVerdict`/
 * `extractSecurityReviewVerdict`), confirming the posted comment resolves
 * cleanly to `expectedHead`. The comment is checked BEFORE it is posted,
 * never after: `renderPublishedMarker`'s own doc comment guarantees no `VERDICT:`/
 * `Judged head:`/`Objectives version:` line, but this is re-verified live
 * against the two real extractors rather than trusted from that comment
 * alone (Traps to avoid) — a comment that parses as a verdict is refused,
 * not posted.
 */
export function publishRound(root: string, input: PublishInput): void {
  const { task, round, prNumber } = input
  publishRoundThrough(
    {
      post: (key, body, judgment) => void postPrCommentOnce(task, round, key, prNumber, body, judgment),
      read: () => fetchAllPrCommentBodies(prNumber)
    },
    root,
    input
  )
}

/** The forge access of a round's publication: one post per effect key, and the pull request's verdict comment bodies. */
export type RoundPublicationIo = {
  post: (key: string, body: string, judgment?: 'reviewer' | 'security') => void
  read: () => string[]
}

/** `publishRound` over `io`. */
export function publishRoundThrough(io: RoundPublicationIo, root: string, input: PublishInput): void {
  const { task, round, expectedHead, policy, manifest } = input
  const reviewerBody = readIfExists(heldVerdictPath(root, task, round, 'reviewer'))
  const securityBody = readIfExists(heldVerdictPath(root, task, round, 'security'))
  if (!reviewerBody || !securityBody) {
    throw new Error(
      `publishRound: missing held verdict file(s) for task ${task} round ${round} — writeHeldVerdict should have written both before assessRound ever returned 'publish'.`
    )
  }

  io.post(publicationEffectKey(input, 'reviewer-verdict'), reviewerBody, 'reviewer')
  const postedReviewer = extractCodeReviewVerdict(io.read())
  if (postedReviewer.danglingNote || postedReviewer.headSha !== expectedHead) {
    throw new Error(
      `publishRound: posted reviewer verdict does not re-parse clean through extractCodeReviewVerdict bound to ${expectedHead}: ${postedReviewer.danglingNote ?? `headSha read back as ${String(postedReviewer.headSha)}`}`
    )
  }
  // O3: the SAME `compareManifest` binding the gate applies — the posted
  // comment must cover every field of the round's manifest (base included),
  // not merely its head.
  const reviewerUnbound = unboundFields(bindingOfPosted(postedReviewer, manifest))
  if (reviewerUnbound.length > 0) {
    throw new Error(
      `publishRound: posted reviewer verdict does not bind to the round's manifest on: ${reviewerUnbound.join(', ')} — refusing to publish a verdict that does not cover the state it was dispatched against.`
    )
  }
  // O3: the reviewer's own posted APPROVE never overrides the evaluator —
  // re-evaluate the posted comment's own CONSEQUENTIAL findings against policy
  // before treating this round as publishable, mirroring the merge gate's
  // identical check (`checkReviewGate`) — the SAME `consequentialFindings`
  // filter, so a finding the reviewer marked `resolved` no longer refuses a
  // round the gate would pass, and a non-resolved blocker still does.
  const postedReviewerPolicy = evaluateCodeReview(consequentialFindings(postedReviewer.findingSeverities), policy)
  if (postedReviewer.value === 'APPROVE' && postedReviewerPolicy.outcome === 'blocked') {
    throw new Error(
      `publishRound: posted reviewer verdict says APPROVE but carries a finding (${postedReviewerPolicy.blockingFindings.map((f) => f.severity).join(', ')}) at or above this repository's code-review policy threshold (${policy.codeReviewThreshold}) — refusing to publish.`
    )
  }

  io.post(publicationEffectKey(input, 'security-verdict'), securityBody, 'security')
  const postedSecurity = extractSecurityReviewVerdict(io.read())
  if (postedSecurity.danglingNote || postedSecurity.headSha !== expectedHead) {
    throw new Error(
      `publishRound: posted security verdict does not re-parse clean through extractSecurityReviewVerdict bound to ${expectedHead}: ${postedSecurity.danglingNote ?? `headSha read back as ${String(postedSecurity.headSha)}`}`
    )
  }
  const securityUnbound = unboundFields(bindingOfPosted(postedSecurity, manifest))
  if (securityUnbound.length > 0) {
    throw new Error(
      `publishRound: posted security verdict does not bind to the round's manifest on: ${securityUnbound.join(', ')} — refusing to publish a verdict that does not cover the state it was dispatched against.`
    )
  }
  const postedSecurityPolicy = evaluateSecurityReview(consequentialFindings(postedSecurity.findingSeverities), policy)
  if (postedSecurity.value === 'PASS' && postedSecurityPolicy.outcome === 'blocked') {
    throw new Error(
      `publishRound: posted security verdict says PASS but carries a finding (${postedSecurityPolicy.blockingFindings.map((f) => f.severity).join(', ')}) at or above this repository's security policy threshold (${policy.securityThreshold}) — refusing to publish.`
    )
  }

  // The publication comment: one hidden marker line (`renderPublishedMarker`) —
  // that the loop published, the head, each round's confidence — then one visible
  // sentence that the review is finished; never a round table, the Vinaya Log
  // holds each round. When this publication opened or updated a deferred-findings
  // Issue, one plain sentence links it, and the repaired remarks come last, made
  // harmless. None is a `VERDICT:`/`Judged head:`/`Objectives version:` line, and the re-parses-as-a-verdict guard below
  // runs over the full text.
  const summary = publicationComment(input.journal, expectedHead, input.deferredIssue)
  const summaryAsCodeReview = extractCodeReviewVerdict([summary])
  const summaryAsSecurity = extractSecurityReviewVerdict([summary])
  if (summaryAsCodeReview.danglingNote === null || summaryAsSecurity.danglingNote === null) {
    throw new Error(
      "publishRound: the published marker comment re-parses as a real verdict through the gate's own extractors — refusing to post it (a summary mistaken for a verdict decides a merge)."
    )
  }
  io.post(publicationEffectKey(input, 'summary'), summary)
}
