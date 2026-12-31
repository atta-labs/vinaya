/**
 * The Milestone operations as a library: create, edit, adopt, close, status
 * and delete. Each returns an outcome — the Milestone written or read, or the
 * findings that refused it — and never ends the process: the
 * Milestone role tools call one operation here and return
 * the outcome. Every refusal reached beneath an operation (however deep) is
 * captured as a finding, not an exit.
 *
 * The tracker owns Milestones and Issues. The code host still supplies the
 * deletion safety check, whose attachment listing includes pull requests.
 */

import { timedGhRunner } from '@harness/kernel/adapters/code-host/github/forge-read'
import { LABELED_ISSUE_LIMIT } from '@harness/kernel/adapters/code-host/github/gh'
import {
  listMilestoneItems,
  readMilestoneItemCount
} from '@harness/kernel/adapters/code-host/github/milestone-pull-requests'
import { type Group, type Task, type Tracker, TrackerError } from '@harness/kernel/adapters/tracker/tracker'
import { detectGitRepo } from '@harness/kernel/connectors/git/detect.js'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import { labelExists } from '@harness/kernel/gates/ring2-audits/ensure-label'
import {
  declaredTranches,
  milestoneCloseDecision,
  type TrancheLifecycle
} from '../../retrospecting/archivist/milestone-close-hold.js'
import {
  captureRefusal,
  makeCheckError,
  recordForgeWritten,
  refuse,
  resolveSections,
  validateForgeWrite
} from '../task-contract/forge/forge-write.js'
import { deriveTrancheFromForge } from '../task-contract/forge/derive-from-forge'
import {
  findMilestoneForSlugAsync,
  hasTrancheIntentsSection,
  intentLines,
  resolveMilestoneAttachTarget
} from '../task-contract/forge/fetch-milestone'
import { trancheLabel } from '../task-contract/forge/labels'
import { repositoryTracker } from '../task-contract/forge/task-tracker'
import {
  type AdoptFacts,
  type AdoptSlugFacts,
  type AdoptTargetFacts,
  checkAdoptable,
  checkMilestoneShape
} from '../task-contract/milestone-validation'
import { checkMilestoneAttachment } from './check-milestone-attachment'

export const RETRY_CREATE = 'milestone_create'
export const RETRY_ADOPT = 'milestone_adopt'
export const RETRY_EDIT = 'milestone_edit'
export const RETRY_CLOSE = 'milestone_close'
export const RETRY_STATUS = 'milestone_status'
export const RETRY_DELETE = 'the Milestone delete operation'

// --- outcomes ----------------------------------------------------------------

/**
 * What a refused operation returns: the findings, in the order the gate
 * produced them. `partialWrite` is set instead when an adopt write failed
 * after every gate passed — some writes may already have landed.
 */
export type Refused = { ok: false; findings: CheckError[]; partialWrite?: string }

export type MilestoneWritten = { number: number; url: string }

/** `written: false` is a `--validate-only` pass. */
export type MilestoneWriteOutcome =
  | { ok: true; written: false }
  | ({ ok: true; written: true } & MilestoneWritten)
  | Refused

export type AdoptedSlug = { slug: string; issueCount: number; closedMilestone: number | null }

export type AdoptOutcome =
  | { ok: true; written: false }
  | { ok: true; written: true; target: string; adopted: AdoptedSlug[] }
  | Refused

export type CloseOutcome =
  | { ok: true; written: false; number: number; title: string }
  | ({ ok: true; written: true } & MilestoneWritten)
  | Refused

export type StatusIssueCounts = { merged: number; open: number; notPlanned: number }
export type StatusRow = { slug: string; lifecycle: string; issues: number; counts: StatusIssueCounts }
export type StatusOutcome =
  | {
      ok: true
      milestone: { number: number; title: string; state: 'open' | 'closed' }
      tranches: StatusRow[]
    }
  | Refused

export type DeleteOutcome = { ok: true; deleted: true; number: number } | Refused

/** Repository I/O used by the operations, injectable for offline tests. */
export interface MilestoneForge {
  resolveRepo(): Promise<{ owner?: string; repo?: string } | null | undefined>
  tracker(repository: string): Promise<Tracker>
  labelExists(repository: string, name: string): Promise<boolean>
  readItemCount: typeof readMilestoneItemCount
  listItems: typeof listMilestoneItems
  findMilestoneFacts: typeof findMilestoneForSlugAsync
  deriveLifecycle(owner: string, repo: string, slug: string): Promise<TrancheLifecycle>
}

const gh = timedGhRunner(30_000)

export const realMilestoneForge: MilestoneForge = {
  resolveRepo: () => detectGitRepo(),
  tracker: repositoryTracker,
  labelExists: (repository, name) => labelExists(repository, name, async (args) => gh(args, 1024 * 1024)),
  readItemCount: readMilestoneItemCount,
  listItems: listMilestoneItems,
  findMilestoneFacts: findMilestoneForSlugAsync,
  deriveLifecycle: async (owner, repo, slug) => (await deriveTrancheFromForge(owner, repo, slug)).lifecycle
}

/**
 * `execFileSync`'s thrown `.message` is `"Command failed: <the whole argv>\n<stderr>"`
 * — `gh`'s actual diagnostic is never on the first line. Prefers `.stderr`
 * (what `gh` actually wrote) when present, falling back to the full message.
 */
function ghErrorDetail(error: unknown): string {
  const e = error instanceof TrackerError ? (error.cause ?? error) : error
  const stderr = (e as { stderr?: Buffer | string })?.stderr
  const text = typeof stderr === 'string' ? stderr : stderr?.toString()
  const message = ((e as Error)?.message ?? 'unknown error').replace(/^spawn (?=\S+ ENOENT$)/, 'spawnSync ')
  return text?.trim() || message.trim()
}

/** The first 404 still determines the refusal if confirming access also failed. */
function is404(error: unknown): boolean {
  const seen = new Set<unknown>()
  while (error != null && !seen.has(error)) {
    seen.add(error)
    const e = error as { message?: string; stderr?: string | Buffer; cause?: unknown }
    if (/\b404\b|not found/i.test(`${e.message ?? ''}\n${e.stderr ?? ''}`)) return true
    error = e.cause
  }
  return false
}

function issueNumber(issue: Task): number {
  return Number(issue.ref)
}

/** The tools accept digit strings, including leading zeroes; an all-zero number stays `0` for GitHub to answer. */
function milestoneRef(number: string): string {
  return number.replace(/^0+(?=\d)/, '')
}

function writtenMilestone(group: Group): MilestoneWritten {
  return { number: Number(group.ref), url: group.url }
}

/** Runs an operation with every refusal beneath it captured as findings. */
async function outcomeOf<T>(fn: () => Promise<T | Refused>): Promise<T | Refused> {
  const result = await captureRefusal(fn)
  return result.ok ? result.value : { ok: false, findings: result.errors }
}

/** The Milestone number is interpolated into a REST path, so anything but digits is refused inside the library, whoever calls it. */
function refuseUnlessDigits(number: string, retryCommand: string): void {
  if (!/^\d+$/.test(number)) {
    refuse([
      makeCheckError(
        'forge-args',
        'A Milestone number is digits only.',
        `Pass the Milestone number, then re-run \`${retryCommand}\`.`
      )
    ])
  }
}

/** `checkMilestoneShape` refusal — unconditional; config decides which EXTRA sections are required, never whether THIS runs. */
function refuseOnBadShape(body: string, retryCommand: string): void {
  const shape = checkMilestoneShape(body)
  if (shape.status === 'fail') {
    refuse(
      shape.errors.map((message) =>
        makeCheckError('milestone-shape', message, `Fix the Milestone description, then re-run \`${retryCommand}\`.`)
      )
    )
  }
}

/** The config-defined `briefSchema.milestone` sections gate — `title: null`, a Milestone's title is free text. */
function refuseOnSchemaErrors(body: string, retryCommand: string): void {
  const sections = resolveSections('milestone', retryCommand)
  const schemaErrors = validateForgeWrite({ body, title: null, sections, changedFiles: [], retryCommand })
  if (schemaErrors.length > 0) refuse(schemaErrors)
}

async function resolveRepoFlagOrRefuse(forge: MilestoneForge, retryCommand: string): Promise<string> {
  const repo = await forge.resolveRepo()
  if (!repo?.owner || !repo.repo) {
    refuse([
      makeCheckError(
        'forge-fetch',
        'Could not resolve a GitHub owner/repo from the `origin` remote.',
        `Run this command from inside a git repository whose \`origin\` remote points at GitHub, then re-run \`${retryCommand}\`.`
      )
    ])
  }
  return `${repo.owner}/${repo.repo}`
}

/** A failed forge read or write, with the operation's existing recovery text. */
async function forgeCall<T>(call: () => Promise<T>, failure: string, retryCommand: string): Promise<T> {
  try {
    return await call()
  } catch (e) {
    refuse([
      makeCheckError(
        'forge-fetch',
        `${failure}: ${ghErrorDetail(e)}`,
        `Check \`gh auth status\` and network, then re-run \`${retryCommand}\`.`
      )
    ])
  }
}

function getTracker(forge: MilestoneForge, repo: string, retryCommand: string): Promise<Tracker> {
  return forgeCall(() => forge.tracker(repo), 'could not resolve the repository tracker', retryCommand)
}

function listMilestones(tracker: Tracker, retryCommand: string): Promise<Group[]> {
  return forgeCall(() => tracker.listGroups(), "could not fetch this repo's Milestones from the forge", retryCommand)
}

async function listIssues(
  tracker: Tracker,
  filter: { labels: string[] } | { group: string },
  what: string,
  retryCommand: string
): Promise<Task[]> {
  // The limit goes to the tracker, so no page beyond it is read and none of those can fail the operation.
  return forgeCall(
    () => tracker.listTasks({ ...filter, state: 'all', limit: LABELED_ISSUE_LIMIT }),
    `could not fetch ${what} from the forge`,
    retryCommand
  )
}

async function readMilestone(
  tracker: Tracker,
  number: string,
  onFailure: (error: unknown) => never
): Promise<Group | null> {
  try {
    return await tracker.getGroup(milestoneRef(number))
  } catch (error) {
    if (is404(error)) return null
    return onFailure(error)
  }
}

// --- create / edit -----------------------------------------------------------

export async function createMilestone(
  input: { title: string; body: string; validateOnly: boolean },
  forge: MilestoneForge = realMilestoneForge
): Promise<MilestoneWriteOutcome> {
  return outcomeOf(async () => {
    const { title, body } = input
    refuseOnBadShape(body, RETRY_CREATE)
    refuseOnSchemaErrors(body, RETRY_CREATE)
    if (input.validateOnly) return { ok: true as const, written: false as const }

    const repoFlag = await resolveRepoFlagOrRefuse(forge, RETRY_CREATE)

    const tracker = await getTracker(forge, repoFlag, RETRY_CREATE)
    const created = await forgeCall(
      () => tracker.createGroup({ title, description: body }),
      `\`gh api repos/${repoFlag}/milestones\` failed`,
      RETRY_CREATE
    )
    recordForgeWritten({ action: 'milestone create', target: created.url })
    return { ok: true as const, written: true as const, ...writtenMilestone(created) }
  })
}

export async function editMilestone(
  input: { number: string; body: string; validateOnly: boolean },
  forge: MilestoneForge = realMilestoneForge
): Promise<MilestoneWriteOutcome> {
  return outcomeOf(async () => {
    const { number, body } = input
    refuseUnlessDigits(number, RETRY_EDIT)
    refuseOnBadShape(body, RETRY_EDIT)
    refuseOnSchemaErrors(body, RETRY_EDIT)
    if (input.validateOnly) return { ok: true as const, written: false as const }

    const repoFlag = await resolveRepoFlagOrRefuse(forge, RETRY_EDIT)

    const tracker = await getTracker(forge, repoFlag, RETRY_EDIT)
    const edited = await forgeCall(
      () => tracker.updateGroup(milestoneRef(number), { description: body }),
      `\`gh api repos/${repoFlag}/milestones/${number}\` failed`,
      RETRY_EDIT
    )
    recordForgeWritten({ action: 'milestone edit', target: edited.url })
    return { ok: true as const, written: true as const, ...writtenMilestone(edited) }
  })
}

// --- adopt -------------------------------------------------------------------

/**
 * Every fact `checkAdoptable` needs, for every requested slug, gathered
 * BEFORE the first refusal is evaluated — no write happens until this
 * returns and `checkAdoptable` passes over the whole result. The Milestone
 * snapshot is returned alongside the facts so the write phase reuses it.
 */
async function fetchAdoptFacts(
  forge: MilestoneForge,
  tracker: Tracker,
  repoFlag: string,
  target: string,
  slugs: string[]
): Promise<{
  targetFacts: AdoptTargetFacts
  milestones: Group[]
  tranches: Array<{ facts: AdoptSlugFacts; issues: Task[] }>
}> {
  const milestones = await listMilestones(tracker, RETRY_ADOPT)
  const targetMilestone = milestones.find((m) => m.title === target)
  const targetFacts: AdoptTargetFacts = {
    title: target,
    exists: !!targetMilestone,
    state: targetMilestone?.state ?? null
  }
  const tranches: Array<{ facts: AdoptSlugFacts; issues: Task[] }> = []
  for (const slug of slugs) {
    const label = trancheLabel(slug)
    const hasLabel = await forgeCall(
      () => forge.labelExists(repoFlag, label),
      `could not fetch the label '${label}' from the forge`,
      RETRY_ADOPT
    )
    const issues = hasLabel
      ? await listIssues(tracker, { labels: [label] }, `Issues for \`${label}\``, RETRY_ADOPT)
      : []
    const elsewhere = new Set<string>()
    for (const { group } of issues) {
      if (group && group !== slug && group !== target) elsewhere.add(group)
    }
    tranches.push({
      facts: { slug, labelExists: hasLabel, issueNumbers: issues.map(issueNumber), adoptedElsewhere: [...elsewhere] },
      issues
    })
  }
  return { targetFacts, milestones, tranches }
}

/**
 * A write-phase failure — distinct from a refusal, which always means
 * "nothing reached the forge." By the time this can fire, `checkAdoptable`
 * has passed and some writes may have landed. Every write is idempotent, so
 * the recovery is re-running the identical `adopt` invocation.
 */
function partialWrite(message: string): Refused {
  return { ok: false, findings: [], partialWrite: message }
}

export async function adoptMilestone(
  input: { target: string; slugs: string[]; validateOnly: boolean },
  forge: MilestoneForge = realMilestoneForge
): Promise<AdoptOutcome> {
  return outcomeOf(async (): Promise<AdoptOutcome> => {
    const { target, slugs } = input
    const repoFlag = await resolveRepoFlagOrRefuse(forge, RETRY_ADOPT)

    // ---- gather everything -----------------------------------------------
    const tracker = await getTracker(forge, repoFlag, RETRY_ADOPT)
    const { targetFacts, milestones, tranches } = await fetchAdoptFacts(forge, tracker, repoFlag, target, slugs)

    // ---- refuse or proceed — one call over the WHOLE batch ----------------
    const facts: AdoptFacts = { target: targetFacts, slugs: tranches.map((tranche) => tranche.facts) }
    const verdict = checkAdoptable(facts)
    if (verdict.status === 'fail') {
      refuse(
        verdict.errors.map((message) =>
          makeCheckError('milestone-adopt', message, `Fix the input above, then re-run \`${RETRY_ADOPT}\`.`)
        )
      )
    }

    if (input.validateOnly) return { ok: true, written: false }

    // ---- then write — never before every refusal above has run -----------
    const adopted: AdoptedSlug[] = []
    for (const { facts: slugFact, issues } of tranches) {
      for (const issue of issues) {
        try {
          await tracker.updateTask(issue.ref, { group: target })
        } catch (e) {
          return partialWrite(
            `failed to attach Issue #${issueNumber(issue)} (tranche \`${slugFact.slug}\`) to Milestone "${target}": ` +
              `${ghErrorDetail(e)}. Slugs already adopted this run: ${adopted.map((a) => a.slug).join(', ') || '(none)'}.`
          )
        }
      }

      const legacy = milestones.find((m) => m.title === slugFact.slug && m.title !== target)
      let closedMilestone: number | null = null
      if (legacy) {
        closedMilestone = Number(legacy.ref)
        if (legacy.state !== 'closed') {
          try {
            await tracker.updateGroup(legacy.ref, { state: 'closed' })
          } catch (e) {
            return partialWrite(
              `attached tranche \`${slugFact.slug}\`'s Issue(s) to Milestone "${target}", but failed to close its old ` +
                `Milestone #${closedMilestone}: ${ghErrorDetail(e)}. Slugs already adopted this run: ` +
                `${adopted.map((a) => a.slug).join(', ') || '(none)'}.`
            )
          }
        }
      }

      adopted.push({ slug: slugFact.slug, issueCount: slugFact.issueNumbers.length, closedMilestone })
    }

    return { ok: true, written: true, target, adopted }
  })
}

// --- close -------------------------------------------------------------------

export async function closeMilestone(
  input: { slug: string; validateOnly: boolean },
  forge: MilestoneForge = realMilestoneForge
): Promise<CloseOutcome> {
  return outcomeOf(async (): Promise<CloseOutcome> => {
    const { slug } = input
    const repoFlag = await resolveRepoFlagOrRefuse(forge, RETRY_CLOSE)

    // ---- resolve the target Milestone — the same legacy-or-intent-declared
    // match `resolveMilestoneAttachTarget` applies at Issue-create time. ----
    const tracker = await getTracker(forge, repoFlag, RETRY_CLOSE)
    const milestones = await listMilestones(tracker, RETRY_CLOSE)
    const match = resolveMilestoneAttachTarget(
      milestones.map((group) => ({ ...group, number: Number(group.ref) })),
      slug
    )
    const target = match && milestones.find((group) => Number(group.ref) === match.number)
    if (!target) {
      refuse([
        makeCheckError(
          'milestone-close',
          `No OPEN Milestone resolves for tranche \`${slug}\` — it may already be closed, or never had one attached.`,
          `Confirm with \`gh issue list --label ${trancheLabel(slug)} --json milestone\`, or call \`${RETRY_CREATE}\`/\`${RETRY_ADOPT}\` if a Milestone is genuinely still owed, then call \`${RETRY_CLOSE}\`.`
        )
      ])
    }

    // ---- gather the two facts the pure function diffs ----
    const label = trancheLabel(slug)
    const labeledIssues = await listIssues(tracker, { labels: [label] }, `Issues for \`${label}\``, RETRY_CLOSE)
    const attachedIssues = await listIssues(
      tracker,
      { group: target.title },
      `Issues attached to Milestone "${target.title}"`,
      RETRY_CLOSE
    )
    const report = checkMilestoneAttachment(labeledIssues.map(issueNumber), attachedIssues.map(issueNumber))

    // ---- refuse on any mismatch, naming the repair path — BEFORE the PATCH. ----
    if (report.status === 'mismatch') {
      const errors = []
      if (report.unattached.length > 0) {
        errors.push(
          makeCheckError(
            'milestone-close',
            `Issue(s) ${report.unattached.map((n) => `#${n}`).join(', ')} carry \`${trancheLabel(slug)}\` but ` +
              `are not attached to Milestone "${target.title}".`,
            `Attach each with \`gh issue edit <n> --milestone "${target.title}"\`, then re-run \`${RETRY_CLOSE}\`.`
          )
        )
      }
      if (report.foreign.length > 0) {
        errors.push(
          makeCheckError(
            'milestone-close',
            `Issue(s) ${report.foreign.map((n) => `#${n}`).join(', ')} are attached to Milestone "${target.title}" ` +
              `but do not carry \`${trancheLabel(slug)}\` — closing would end tracking for whatever they belong to as well.`,
            `Move them with \`${RETRY_ADOPT}\` if they belong to a different tranche, or \`gh issue edit <n> ` +
              `--milestone <title>\` to relocate them, then re-run \`${RETRY_CLOSE}\`.`
          )
        )
      }
      refuse(errors)
    }

    // ---- the declared-tranche hold — the same decision `vinaya archive
    // tranche` makes, decided before the dry-run branch so a dry run refuses
    // with the same reasons. ----
    const closingLifecycle: TrancheLifecycle =
      labeledIssues.length === 0 ? 'planned' : labeledIssues.some((i) => i.state === 'open') ? 'active' : 'complete'
    const description = target.description ?? ''
    const [owner = '', repoName = ''] = repoFlag.split('/')
    let declared: Awaited<ReturnType<typeof declaredTranches>>
    try {
      declared = await declaredTranches(description, async (declaredSlug) =>
        declaredSlug === slug ? closingLifecycle : await forge.deriveLifecycle(owner, repoName, declaredSlug)
      )
    } catch (e) {
      refuse([
        makeCheckError(
          'forge-fetch',
          `could not read a declared tranche's lifecycle from the forge: ${ghErrorDetail(e)}`,
          `Check \`gh auth status\` and network, then re-run \`${RETRY_CLOSE}\`.`
        )
      ])
    }
    const verdict = milestoneCloseDecision({
      otherWorkOpen: false,
      declaresIntents: hasTrancheIntentsSection(description),
      declared
    })
    if (!verdict.close) {
      refuse(
        verdict.reasons.map((reason) =>
          makeCheckError(
            'milestone-close',
            `Milestone "${target.title}" must stay open: ${reason}.`,
            `Finish the declared work, then re-run \`${RETRY_CLOSE}\`.`
          )
        )
      )
    }

    if (input.validateOnly) return { ok: true, written: false, number: Number(target.ref), title: target.title }

    // ---- then write — never before every refusal above has run ----
    const closed = await forgeCall(
      () => tracker.updateGroup(target.ref, { state: 'closed' }),
      `\`gh api repos/${repoFlag}/milestones/${target.ref}\` failed`,
      RETRY_CLOSE
    )
    return { ok: true, written: true, ...writtenMilestone(closed) }
  })
}

// --- status ------------------------------------------------------------------

function tallyIssueCounts(issues: Task[]): StatusIssueCounts {
  const counts: StatusIssueCounts = { merged: 0, open: 0, notPlanned: 0 }
  for (const issue of issues) {
    if (issue.state === 'open') counts.open++
    else if (issue.closeReason === 'not_planned') counts.notPlanned++
    else counts.merged++
  }
  return counts
}

/** Read-only: each declared tranche's lifecycle and Issue counts, derived from the forge. Nothing is written. */
export async function milestoneStatus(
  input: { number: string },
  forge: MilestoneForge = realMilestoneForge
): Promise<StatusOutcome> {
  return outcomeOf(async (): Promise<StatusOutcome> => {
    const numberArg = input.number
    refuseUnlessDigits(numberArg, RETRY_STATUS)
    const repoFlag = await resolveRepoFlagOrRefuse(forge, RETRY_STATUS)
    const [owner, repo] = repoFlag.split('/') as [string, string]

    const tracker = await getTracker(forge, repoFlag, RETRY_STATUS)
    const milestone = await readMilestone(tracker, numberArg, (error) => {
      refuse([
        makeCheckError(
          'forge-fetch',
          `could not fetch Milestone #${numberArg} from the forge: ${ghErrorDetail(error)}`,
          `Check \`gh auth status\` and network, then re-run \`${RETRY_STATUS}\`.`
        )
      ])
    })
    if (milestone === null) {
      refuse([
        makeCheckError(
          'milestone-status',
          `Milestone #${numberArg} is not an open-or-closed Milestone in ${repoFlag}.`,
          `Confirm the number with \`gh api repos/${repoFlag}/milestones\`, then re-run \`${RETRY_STATUS}\`.`
        )
      ])
    }
    const header = { number: Number(milestone.ref), title: milestone.title, state: milestone.state }
    const intents = intentLines(milestone.description ?? '')
    if (intents.length === 0) return { ok: true, milestone: header, tranches: [] }

    const rows: StatusRow[] = []
    for (const intent of intents) {
      const issues = await listIssues(
        tracker,
        { labels: [trancheLabel(intent.slug)] },
        `tranche \`${intent.slug}\`'s Issues`,
        RETRY_STATUS
      )
      let milestoneFacts: Awaited<ReturnType<typeof findMilestoneForSlugAsync>>
      try {
        milestoneFacts = await forge.findMilestoneFacts(owner, repo, intent.slug, tracker)
      } catch (e) {
        refuse([
          makeCheckError(
            'forge-fetch',
            `could not derive tranche \`${intent.slug}\`'s Milestone facts from the forge: ${ghErrorDetail(e)}`,
            `Check \`gh auth status\` and network, then re-run \`${RETRY_STATUS}\`.`
          )
        ])
      }
      rows.push({
        slug: intent.slug,
        lifecycle: milestoneFacts?.lifecycle ?? 'active',
        issues: issues.length,
        counts: tallyIssueCounts(issues)
      })
    }

    return { ok: true, milestone: header, tranches: rows }
  })
}

// --- delete ------------------------------------------------------------------

const recoveryFor = (detail: string) => `${detail}, then re-run ${RETRY_DELETE}.`

/**
 * Deletes a Milestone by number only when it exists and nothing — no Issue,
 * no pull request, open or closed — is attached to it. Any doubt (a failed
 * read, an unreadable listing, fewer items listed than the Milestone counts)
 * refuses; the Milestone is never deleted on a guess.
 */
export async function deleteMilestone(
  input: { number: string },
  forge: MilestoneForge = realMilestoneForge
): Promise<DeleteOutcome> {
  return outcomeOf(async (): Promise<DeleteOutcome> => {
    const { number } = input
    if (!/^\d+$/.test(number)) {
      refuse([
        makeCheckError(
          'forge-args',
          'Deleting a Milestone requires its number, digits only.',
          recoveryFor('Pass the Milestone number')
        )
      ])
    }
    const repoFlag = await resolveRepoFlagOrRefuse(forge, RETRY_DELETE)

    const tracker = await getTracker(forge, repoFlag, RETRY_DELETE)
    const fetchFailure = (error: unknown): never =>
      refuse([
        makeCheckError(
          'forge-fetch',
          `could not fetch Milestone #${number} from the forge: ${ghErrorDetail(error)}`,
          recoveryFor('Check `gh auth status` and network')
        )
      ])
    const milestone = await readMilestone(tracker, number, fetchFailure)
    const missing = (): never =>
      refuse([
        makeCheckError(
          'milestone-delete',
          `Milestone #${number} does not exist in ${repoFlag}, so there is nothing to delete.`,
          recoveryFor(`Confirm the number with \`gh api repos/${repoFlag}/milestones?state=all\``)
        )
      ])
    if (!milestone) return missing()

    let counted: number
    try {
      counted = await forge.readItemCount(repoFlag, number)
    } catch (error) {
      if (is404(error)) return missing()
      return fetchFailure(error)
    }

    let listing: Awaited<ReturnType<typeof listMilestoneItems>>
    try {
      listing = await forge.listItems(repoFlag, number)
    } catch (e) {
      refuse([
        makeCheckError(
          'forge-fetch',
          `could not list the items attached to Milestone #${number}: ${ghErrorDetail(e)}`,
          recoveryFor('Check `gh auth status` and network')
        )
      ])
    }
    if (listing.status !== 'ok') {
      const detail = listing.status === 'unreadable' ? 'could not be read' : 'held an entry without a number'
      refuse([
        makeCheckError(
          'milestone-delete',
          `The forge's listing of the items attached to Milestone #${number} ${detail}, so nothing proves it is empty.`,
          recoveryFor('Check `gh auth status` and network')
        )
      ])
    }
    const { items } = listing

    if (items.length > 0) {
      refuse([
        makeCheckError(
          'milestone-delete',
          `Milestone #${number} has ${items.length} attached item(s) and must not be deleted: ` +
            items.map((i) => `#${i.number} (${i.kind}, ${i.state}) ${i.title}`.trim()).join('; ') +
            '.',
          recoveryFor('Move each attached item to another Milestone, or keep this one as the record of its history')
        )
      ])
    }

    // The Milestone's own counts must agree that nothing is attached.
    if (counted > 0) {
      refuse([
        makeCheckError(
          'milestone-delete',
          `Milestone #${number} counts ${counted} attached item(s) the listing did not return, so nothing proves it is empty.`,
          recoveryFor('Check the Milestone on the forge')
        )
      ])
    }

    try {
      await tracker.deleteGroup(milestone.ref)
    } catch (e) {
      refuse([
        makeCheckError(
          'forge-fetch',
          `\`gh api -X DELETE repos/${repoFlag}/milestones/${number}\` failed: ${ghErrorDetail(e)}`,
          recoveryFor('Check `gh auth status` and network')
        )
      ])
    }
    return { ok: true, deleted: true, number: Number(number) }
  })
}
