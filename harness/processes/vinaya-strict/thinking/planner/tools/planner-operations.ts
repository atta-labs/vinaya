import {
  postTaskComment,
  quietRepositoryTracker,
  rootCause,
  taskAddressOf,
  type TrackerSource
} from '@harness/workflow/tools/task-contract/forge/task-tracker'
import type { NewTask, Task, TaskUpdate, Tracker } from '@harness/kernel/adapters/tracker/tracker'
import { findMilestoneAttachTargetForSlug } from '@harness/workflow/tools/task-contract/forge/fetch-milestone'
/**
 * The Planner's Issue, surface, objectives and brief operations as a library.
 * Each operation returns an outcome — the written Issue's link, the rendered
 * text, or the findings that refused it — and never ends the process: the
 * Planner role tools call one operation here and return its outcome. Every refusal reached beneath an
 * operation (however deep) is captured as a finding, not an exit.
 */

import { runtimeDirForThisRepo } from '@harness/kernel/run-paths'
import {
  draftFingerprint,
  draftFromIssues,
  type PlanDraft,
  type PublishedIssue as ForgeIssue,
  parsePlanDraft,
  resolveDraftEdges
} from '@harness/workflow/tools/plan-draft/draft'
import { type DraftCheckReport, checkDraft } from '@harness/workflow/tools/plan-draft/check'
import {
  defaultBranchCommit,
  type DraftPreview,
  isStandaloneTask,
  previewDraft,
  publishedIssueOf,
  standaloneTrancheSlug
} from '@harness/workflow/tools/plan-draft/preview'
import { PLAN_REVIEW_QUESTION_VERSION } from '@harness/workflow/tools/plan-review/result'
import {
  describeAcceptedChange,
  describeRecordChange,
  type IssueText,
  issueJudgedPartsHash,
  issueReviewedPartsHash,
  issueScopeHashes,
  issueTextHash,
  issueTextHashOutsideDocumentation,
  judgePlanReviewRecord,
  newestPlanReviewRecord,
  PLAN_REVIEW_RECORD_MARKER,
  type RecordComment,
  type RecordState,
  renderPlanReviewRecord
} from '@harness/workflow/tools/plan-review/record'
import { keepApprovedPlan, readPlanDraft, takePlanLock, writePlanDraft } from '@harness/workflow/tools/plan-draft/store'
import {
  type CoordinatorDeps,
  type CoordinatorFinding,
  type ApproveOutcome,
  type DecideOutcome,
  type DecisionChoice,
  approvePlanReview,
  decidePlanReview,
  planReviewStatus,
  readReviewState,
  recordDraftCheck,
  resolveReviewerAgent,
  type ReviewStatus,
  type StartOutcome,
  startPlanReview,
  type StatusOutcome
} from '@harness/workflow/tools/plan-review/coordinator'
import type { PlanReviewAgent } from '@harness/workflow/tools/plan-review/launch'
import {
  loadConfig,
  loadTrustAnchorConfigStrict,
  readPlanAutoApprove,
  resolveReviewAgent,
  resolveReviewModel,
  resolveReviewRoundLimit,
  withPersonalSettings,
  resolveTrustedPrincipals,
  type VinayaConfig
} from '@harness/workflow/integration/config/compose'
import {
  planTrancheHasIssues,
  readForgeLogin,
  refuseDispatchedSession,
  refuseUnlessPrincipal as refuseUnlessPrincipalLogin,
  replaceVibeIssueProject
} from '@harness/workflow/loops/dev-review/run-control/planner-seat'
import { isForgeReadOversize } from '@harness/kernel/adapters/code-host/github/forge-read.js'
import {
  assembleAndRenderBrief,
  assembleAndRenderBriefForIssue
} from '@harness/workflow/tools/task-contract/brief-assembly.js'
import {
  type FrozenBriefCandidate,
  resolveNewestFrozenBrief
} from '@harness/workflow/tools/task-contract/brief-validation'
import { prepareTaskOrIssue } from '@harness/workflow/tools/task-contract/dispatch-task.js'
import { findTrancheSlug, trancheLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import {
  projectFieldFromBody,
  resolveTaskIssueRef,
  TITLE_PATTERN
} from '@harness/workflow/tools/task-contract/forge/list-tasks'
import {
  type DraftRenderContext,
  captureRefusal,
  countMarkerComments,
  documentationEditMarkerPrefixes,
  ensureTrancheLabelExistsOutcome,
  fetchForgeLabelsOutcome,
  frozenSectionChangeOutcome,
  issueSurfaceOutcome,
  makeCheckError,
  objectivesVersionMarkerPrefixes,
  parseIssueNumberFromRef,
  refuse,
  refuseUnlessPrincipal,
  renderSurfaceForcedSet,
  recordForgeWritten,
  resolvePrincipalsOrRefuse,
  validateTaskIssueOutcome
} from '@harness/workflow/tools/task-contract/forge/forge-write'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import { topLevelSectionText } from '@attalabs/harness/issue-documentation'
import {
  boundaryAccount,
  boundaryOutText,
  boundaryPinnedFiles,
  frozenSectionsChanged,
  globCoversPath,
  isTaskIssueBodyShaped,
  isTaskIssueLabelSet,
  isVibeSingleIssue,
  objectivesEditCommentRefusal,
  parseIssueParts,
  parseIssueSurface,
  type SurfaceForcedSet
} from '@harness/workflow/tools/task-contract/issue-validation'
import { isProtectedAdminPath, PROTECTED_ADMIN_PATHS } from '@harness/workflow/tools/task-contract/protected-paths'
import { COMMENT_MARKER_PREFIX } from '@harness/workflow/tools/legacy-markers'
import {
  type Objective,
  objectivesOf,
  objectivesVersion,
  renderObjectives
} from '@harness/workflow/tools/task-contract/objectives'

export const RETRY_CREATE = 'task_issue_create'
export const RETRY_EDIT = 'task_issue_edit'

// --- outcomes ----------------------------------------------------------------

/** What a refused operation returns: the findings, in the order the gate produced them. `forgeError` is the raw error of a tracker write that failed after every gate passed. */
export type Refused = {
  ok: false
  findings: CheckError[]
  /** Warning-severity findings the gates raised before the refusal. */
  warnings: CheckError[]
  forgeError?: unknown
}

/** Where an operation reports what is not part of its outcome, at the moment it happens. */
export interface PlannerIo {
  warning?: (finding: CheckError) => void
  notice?: (text: string) => void
}

/** The forge-touching steps an Issue write runs, replaceable so a test stubs the forge. */
export interface PlannerForge {
  fetchLabels: typeof fetchForgeLabelsOutcome
  frozenSectionChange: typeof frozenSectionChangeOutcome
  validate: typeof validateTaskIssueOutcome
  ensureTrancheLabel: typeof ensureTrancheLabelExistsOutcome
  findMilestone: (slug: string) => Promise<string | null>
  createTask: (task: NewTask) => Promise<CreatedIssue>
  updateTask: (issue: string, update: TaskUpdate) => Promise<{ url: string }>
  /** Reads one Issue's title, body and labels; throws when it cannot be read. */
  readIssue: (issue: number) => Promise<LiveIssue>
  /** Lists the open Issues that carry `label`; throws when they cannot be read. */
  listOpenIssuesWithLabel: (label: string) => Promise<Array<LiveIssue & { number: number }>>
  /** Lists the closed Issues that carry `label`, whatever the reason they closed; throws when they cannot be read. */
  listClosedIssuesWithLabel: (label: string) => Promise<Array<LiveIssue & { number: number }>>
  /** Lists every open Issue with the time the forge created it (ISO); throws when they cannot be read. */
  listOpenIssues: () => Promise<Array<LiveIssue & { number: number; createdAt: string }>>
  /** Reads an Issue's comments, oldest first; throws when they cannot be read. */
  readComments: (issue: number) => Promise<RecordComment[]>
  /** Posts `body` under the marker line `marker` as a comment on an Issue and edits nothing else; returns the comment's link, and throws when it cannot be posted. */
  postComment: (issue: number, marker: string, body: string) => Promise<string>
  /** The trusted principals' logins; throws when the list cannot be read. */
  principals: () => string[]
}

/** An Issue as the forge holds it now. */
export type LiveIssue = { title: string; body: string; labels: string[] }

/** How far the forge's clock may differ from this machine's when an Issue's creation is compared with a publication's start. */
const SINGLE_ISSUE_SKEW_MS = 120_000

type CreatedIssue = { number: number | null; url: string }

const issueNumberOfTask = ({ ref }: Task): number | null => {
  const number = Number(ref)
  return /^[0-9]+$/.test(ref) && Number.isSafeInteger(number) && number > 0 ? number : null
}

function requireIssueNumber(task: Task): number {
  const number = issueNumberOfTask(task)
  if (number === null) throw new Error(`The tracker did not return a numeric Issue reference for ${task.url}.`)
  return number
}

const liveIssueOf = (task: Task): LiveIssue => ({ title: task.title, body: task.body ?? '', labels: task.labels })

async function readTrackerIssue(issue: string, source: TrackerSource) {
  const { ref, repository } = taskAddressOf(issue)
  const tracker = await source(repository)
  const task = await tracker.getTask(ref)
  if (task === null) throw new Error(`Issue ${issue} could not be found.`)
  return { task, tracker }
}

/** Planner I/O against one tracker. The write gate keeps its own dependencies. */
export function makePlannerForge(source: TrackerSource = quietRepositoryTracker): PlannerForge {
  const listIssues = async (state: 'open' | 'closed', label?: string) => {
    const tracker = await source()
    const tasks = await tracker.listTasks({ state, ...(label === undefined ? {} : { labels: [label] }) })
    return tasks.map((task) => ({
      ...liveIssueOf(task),
      number: requireIssueNumber(task),
      createdAt: task.createdAt
    }))
  }
  // A tracker may create a label it is sent, so a misspelled one would become a new label there. `gh` refused it.
  const requireKnownLabels = async (tracker: Tracker, names: string[]) => {
    if (names.length === 0) return
    const known = new Set((await tracker.listLabels()).map((label) => label.name.toLowerCase()))
    const unknown = names.find((name) => !known.has(name.toLowerCase()))
    if (unknown !== undefined) throw new Error(`could not add label: '${unknown}' not found`)
  }
  // `gh` matched a Milestone's title regardless of case; the contract names a group by its exact title.
  const groupTitle = async (tracker: Tracker, title: string) => {
    const groups = await tracker.listGroups()
    if (groups.some((group) => group.title === title)) return title
    return groups.find((group) => group.title.toLowerCase() === title.toLowerCase())?.title ?? title
  }
  return {
    readIssue: async (issue) => liveIssueOf((await readTrackerIssue(String(issue), source)).task),
    listOpenIssuesWithLabel: (label) => listIssues('open', label),
    listClosedIssuesWithLabel: (label) => listIssues('closed', label),
    listOpenIssues: () => listIssues('open'),
    readComments: async (issue) => {
      const tracker = await source()
      return (await tracker.listComments(String(issue))).map(({ body, author }) => ({ body, author }))
    },
    postComment: (issue, marker, body) => postTaskComment(String(issue), marker, body, source),
    principals: () => resolveTrustedPrincipals(),
    fetchLabels: fetchForgeLabelsOutcome,
    frozenSectionChange: frozenSectionChangeOutcome,
    validate: validateTaskIssueOutcome,
    ensureTrancheLabel: (slug) => ensureTrancheLabelExistsOutcome(slug, source),
    findMilestone: async (slug) => (await findMilestoneAttachTargetForSlug(slug, source))?.title ?? null,
    createTask: async (input) => {
      const tracker = await source()
      await requireKnownLabels(tracker, input.labels ?? [])
      const group = input.group == null ? input.group : await groupTitle(tracker, input.group)
      const task = await tracker.createTask({ ...input, group })
      return { number: issueNumberOfTask(task), url: task.url }
    },
    updateTask: async (issue, update) => {
      const { ref, repository } = taskAddressOf(issue)
      const tracker = await source(repository)
      await requireKnownLabels(tracker, update.addLabels ?? [])
      return tracker.updateTask(ref, update)
    }
  }
}

export const realPlannerForge = makePlannerForge()

export type IssueWriteOutcome =
  | {
      ok: true
      /** `true` when the forge was written; `false` for a validate-only pass. */
      written: boolean
      /** The address returned by the tracker, or empty on a validate-only pass. */
      url: string
      /** Non-null when the brief render never ran — a pass that must not be claimed as a full one. */
      renderSkipped: string | null
      warnings: CheckError[]
    }
  | Refused

const refusedWith = (findings: CheckError[], warnings: CheckError[], forgeError?: unknown): Refused => ({
  ok: false,
  findings,
  warnings,
  ...(forgeError !== undefined ? { forgeError } : {})
})

function trackerWriteRefusal(cause: unknown, warnings: CheckError[]): Refused {
  const message = `The forge write failed: ${errorText(cause)}`
  return refusedWith(
    [makeCheckError('forge-write', message, 'Address the reason the forge gave, then re-run the command.')],
    warnings,
    new Error(message, { cause })
  )
}

/** Runs the gate once and splits its findings; a blocking one refuses, a warning is reported and passes. */
async function gate(
  forge: PlannerForge,
  io: PlannerIo,
  args: Parameters<PlannerForge['validate']>
): Promise<{ ok: true; renderSkipped: string | null; warnings: CheckError[] } | Refused> {
  const r = await forge.validate(...args)
  if (r.blocking) {
    return refusedWith(
      r.errors,
      r.errors.filter((e) => e.severity === 'warning')
    )
  }
  for (const e of r.errors) io.warning?.(e)
  return { ok: true, renderSkipped: r.renderSkipped, warnings: r.errors }
}

// --- create ------------------------------------------------------------------

export type CreateIssueInput = {
  title?: string
  body?: string
  labels?: string[]
  milestone?: string
  validateOnly?: boolean
}

/** Grades the Issue text. Approved plan publication owns the create send. */
export async function createIssue(
  input: CreateIssueInput,
  io: PlannerIo = {},
  forge: PlannerForge = realPlannerForge
): Promise<IssueWriteOutcome> {
  return writeIssue(input, io, forge, false)
}

/**
 * The create path. `publishing` is set only by `publishApprovedTasks`: a hand
 * create of a tranche-labelled Issue is refused after the gates and the
 * validate-only return, so those still grade such a draft. `gateRefused` marks
 * a refusal the Issue write gate gave, apart from a failed forge step.
 */
async function writeIssue(
  input: CreateIssueInput & { draftTasks?: DraftRenderContext['tasks'] },
  io: PlannerIo,
  forge: PlannerForge,
  publishing: boolean
): Promise<IssueWriteOutcome & { gateRefused?: true; number?: number | null }> {
  const { body = null, title = null, labels = [] } = input

  let renderSkipped: string | null = null
  let warnings: CheckError[] = []
  // A publication writes nothing but tasks, so each one is graded whatever its shape.
  if (publishing || isTaskIssueLabelSet(labels) || (body !== null && isTaskIssueBodyShaped(body))) {
    // No number exists until the write completes — null is fail-closed, never "old enough to skip".
    const createSource = { kind: 'create', milestone: input.milestone } as const
    const g = await gate(
      forge,
      io,
      input.draftTasks === undefined
        ? [body, title, labels, RETRY_CREATE, null, createSource]
        : [body, title, labels, RETRY_CREATE, null, createSource, input.draftTasks]
    )
    if (!g.ok) return { ...g, gateRefused: true }
    renderSkipped = g.renderSkipped
    warnings = g.warnings
  }

  if (input.validateOnly) return { ok: true, written: false, url: '', renderSkipped, warnings }

  const slugToEnsure = findTrancheSlug(labels)
  if (!publishing) {
    return refusedWith(
      [
        makeCheckError(
          'plan-publish-only',
          'a task Issue is written only by `plan_publish`, from the approved plan draft; `task_issue_create` does not create an Issue that has not been reviewed and approved as a draft, whether it carries a `vinaya/tranche:*` label or is a single Issue',
          'Submit the plan as a draft with `plan_draft_submit` (a single Issue is a one-task draft marked `singleIssue`), review and approve it, then write it with `plan_publish`. `validateOnly` and `task_issue_validate` still grade the text.'
        )
      ],
      warnings
    )
  }
  if (slugToEnsure) {
    const errors = await forge.ensureTrancheLabel(slugToEnsure)
    if (errors.length > 0) return refusedWith(errors, warnings)
  }

  let group = input.milestone ?? null
  if (group === null && slugToEnsure) {
    try {
      group = await forge.findMilestone(slugToEnsure)
    } catch {
      io.notice?.(
        `vinaya: milestone lookup for '${slugToEnsure}' failed (\`gh api\`) — creating without --milestone.\n`
      )
    }
  }
  try {
    const task = await forge.createTask({ title: title ?? '', body, labels, group })
    recordForgeWritten({ action: 'issue create', target: task.url })
    return { ok: true, written: true, url: task.url, number: task.number, renderSkipped, warnings }
  } catch (cause) {
    return trackerWriteRefusal(cause, warnings)
  }
}

// --- edit --------------------------------------------------------------------

export type EditIssueInput = {
  issue: string
  title?: string
  body?: string
  addLabels?: string[]
  removeLabels?: string[]
  validateOnly?: boolean
}

/** Runs the Issue edit gate and, unless validating only, applies the named changes. */
export async function editIssue(
  input: EditIssueInput,
  io: PlannerIo = {},
  forge: PlannerForge = realPlannerForge
): Promise<IssueWriteOutcome> {
  const issueRef = input.issue
  if (!issueRef || issueRef.startsWith('-')) {
    return refusedWith(
      [
        makeCheckError(
          'forge-args',
          '`task_issue_edit` requires the target Issue number/URL as the first argument.',
          'Call `task_issue_edit` with the `issue` number and the fields to change.'
        )
      ],
      []
    )
  }
  return editLocated(input, io, forge)
}

const CHECK_STALE_RECORD = 'plan-review-record'

/** The tools that bring a task's review record current again, in the order they run. */
const RECORD_REPAIR_TOOLS = '`plan_draft_from_issues`, `plan_review_start`, `plan_approve` and `plan_publish`'

/** How a record that only a related task's text made stale is brought current: without a review first. */
const RELATED_RECORD_RECOVERY = `Bring it current again with \`plan_publish\`, on the host that stores the plan: while the review and the Principal still approve the plan and that task's own Issue equals the text \`plan_draft_preview\` shows, it posts a new record without a new review. For a plan that is not stored here or is no longer approved, or a task whose own Issue differs from that text, also by an edit that left its record current, bring it through a new review with ${RECORD_REPAIR_TOOLS}.`

/**
 * Warnings for an edit that would turn a published task's current review record
 * stale: the edited task's own, and that of each related task its record names
 * whose own current record names the edited Issue. The edited text is the live
 * Issue with the named fields changed. Only a record that is current now and stale after the edit warns;
 * a record that is missing or already stale has its own story in
 * `plan_review_status`. A read that fails is a warning, never a refusal, and
 * the edit is never changed.
 */
async function staleRecordWarnings(
  forge: PlannerForge,
  issue: number | null,
  edit: { title: string | null; body: string | null; addLabels: string[]; removeLabels: string[] }
): Promise<CheckError[]> {
  if (issue === null || !Number.isInteger(issue)) return []
  const warn = (message: string, recovery: string) => makeCheckError(CHECK_STALE_RECORD, message, recovery, 'warning')
  try {
    const principals = forge.principals()
    const comments = await forge.readComments(issue)
    const liveIssue = await forge.readIssue(issue)
    const live = issueTextOf(liveIssue)
    const edited: IssueText = {
      title: edit.title ?? live.title,
      body: edit.body ?? live.body,
      labels: [...new Set([...live.labels.filter((label) => !edit.removeLabels.includes(label)), ...edit.addLabels])]
    }
    const record = newestPlanReviewRecord(comments, principals)
    if (record === null) return []
    const questionVersion = PLAN_REVIEW_QUESTION_VERSION
    const texts = new Map<number, IssueText>()
    const textOf = async (n: number): Promise<IssueText> => {
      const known = texts.get(n)
      if (known !== undefined) return known
      const text = issueTextOf(await forge.readIssue(n))
      texts.set(n, text)
      return text
    }
    texts.set(issue, live)
    // The texts a record names, as they are live now and as they would be after the edit.
    const judge = async (recordComments: RecordComment[], own: number, withEdit: boolean): Promise<RecordState> => {
      const named = newestPlanReviewRecord(recordComments, principals)?.related ?? []
      const related = new Map<number, IssueText>()
      for (const r of named) {
        try {
          related.set(r.issue, r.issue === issue && withEdit ? edited : await textOf(r.issue))
        } catch {
          // left out: the reader names it as a related task it could not compare
        }
      }
      const ownText = own === issue ? (withEdit ? edited : live) : await textOf(own)
      return judgePlanReviewRecord({ comments: recordComments, principals, live: ownText, related, questionVersion })
    }
    const out: CheckError[] = []
    if ((await judge(comments, issue, false)).state === 'current') {
      const after = await judge(comments, issue, true)
      if (after.state === 'stale') {
        out.push(
          warn(
            `this edit makes the review record of Issue #${issue} stale: it changes ${after.changed.map(describeRecordChange).join('; ')}. No new run of the task can start until its review record is current again.`,
            `Bring it current again with ${RECORD_REPAIR_TOOLS}.`
          )
        )
      }
    }
    for (const r of record.related) {
      let relatedComments: RecordComment[]
      try {
        relatedComments = await forge.readComments(r.issue)
      } catch (err) {
        out.push(
          warn(
            `the review record of related Issue #${r.issue} could not be checked against this edit: ${errorText(err)}`,
            'Check the forge connection; the edit goes ahead.'
          )
        )
        continue
      }
      const relatedRecord = newestPlanReviewRecord(relatedComments, principals)
      if (relatedRecord === null || !relatedRecord.related.some((x) => x.issue === issue)) continue
      if ((await judge(relatedComments, r.issue, false)).state !== 'current') continue
      const after = await judge(relatedComments, r.issue, true)
      if (after.state === 'stale') {
        out.push(
          warn(
            `this edit makes the review record of related Issue #${r.issue} stale: it changes ${after.changed.map(describeRecordChange).join('; ')}. No new run of that task can start until its review record is current again.`,
            RELATED_RECORD_RECOVERY
          )
        )
      }
    }
    return out
  } catch (err) {
    return [
      warn(
        `the review record of Issue #${issue} could not be checked against this edit, so it may turn stale: ${errorText(err)}`,
        'Check the forge connection; the edit goes ahead. Read the record with `plan_review_status` afterwards.'
      )
    ]
  }
}

/** The edit once its body is located — shared with the objectives edit, which writes a body it built itself. */
async function editLocated(
  input: EditIssueInput & { retryCommand?: string; skipFrozenSectionsCheck?: boolean },
  io: PlannerIo,
  forge: PlannerForge
): Promise<IssueWriteOutcome> {
  const { issue: issueRef, title = null, body = null, addLabels = [], removeLabels = [] } = input
  const retryCommand = input.retryCommand ?? RETRY_EDIT

  // The gate takes the current labels together with any additions.
  const fetched = await forge.fetchLabels(issueRef, retryCommand)
  if ('errors' in fetched) return refusedWith(fetched.errors, [])
  const labels = [...new Set([...fetched.labels, ...addLabels])]

  let renderSkipped: string | null = null
  let warnings: CheckError[] = []
  if (isTaskIssueLabelSet(labels) || (body !== null && isTaskIssueBodyShaped(body))) {
    const frozen = await forge.frozenSectionChange(issueRef, body, retryCommand, input.skipFrozenSectionsCheck ?? false)
    if (frozen.length > 0) return refusedWith(frozen, [])
    const g = await gate(forge, io, [
      body,
      title,
      labels,
      retryCommand,
      parseIssueNumberFromRef(issueRef),
      { kind: 'edit', issueRef }
    ])
    if (!g.ok) return g
    renderSkipped = g.renderSkipped
    const staleWarnings = await staleRecordWarnings(forge, parseIssueNumberFromRef(issueRef), {
      title,
      body,
      addLabels,
      removeLabels
    })
    for (const w of staleWarnings) io.warning?.(w)
    warnings = [...g.warnings, ...staleWarnings]
  }

  if (input.validateOnly) return { ok: true, written: false, url: '', renderSkipped, warnings }

  const slugToEnsure = findTrancheSlug(labels)
  if (slugToEnsure) {
    const errors = await forge.ensureTrancheLabel(slugToEnsure)
    if (errors.length > 0) return refusedWith(errors, warnings)
  }
  try {
    const task = await forge.updateTask(issueRef, {
      ...(title === null ? {} : { title }),
      ...(body === null ? {} : { body }),
      ...(addLabels.length === 0 ? {} : { addLabels }),
      ...(removeLabels.length === 0 ? {} : { removeLabels })
    })
    recordForgeWritten({ action: 'issue edit', target: task.url })
    return { ok: true, written: true, url: task.url, renderSkipped, warnings }
  } catch (cause) {
    return trackerWriteRefusal(cause, warnings)
  }
}

// --- surface -----------------------------------------------------------------

export type SurfaceOutcome =
  | { ok: true; set: SurfaceForcedSet; json: boolean; text: string }
  | { ok: false; exitCode: 2; message: string }

/** What a draft Issue's Boundary pins force on its Surface. Writes nothing. */
export function printIssueSurface(args: string[]): SurfaceOutcome {
  const r = issueSurfaceOutcome(args)
  if (!r.ok) return { ok: false, exitCode: 2, message: r.message }
  return { ok: true, set: r.set, json: r.json, text: renderSurfaceForcedSet(r.set) }
}

// --- brief -------------------------------------------------------------------

/** `waiting` lists each reason the task cannot start yet; empty when it can. */
export type BriefOutcome = { ok: true; brief: string; waiting: string[] } | { ok: false; missing: string[] }

/** One address per render: a tranche task, or a single Issue by its number. */
export type BriefInput = { trancheSlug: string; taskId: string; globs?: string[] } | { issue: number }

/**
 * Previews a task's brief; a refusal lists the facts it could not find. A task
 * waiting on an unmerged dependency or an open conflicting task still renders
 * in full, with each waiting reason beside the brief.
 */
export async function renderBrief(
  input: BriefInput,
  assemble: typeof assembleAndRenderBrief = assembleAndRenderBrief,
  assembleIssue: typeof assembleAndRenderBriefForIssue = assembleAndRenderBriefForIssue
): Promise<BriefOutcome> {
  const result =
    'issue' in input
      ? await assembleIssue(input.issue, undefined, { preview: true })
      : await assemble(input.trancheSlug, input.taskId, input.globs, undefined, { preview: true })
  if (!result.ok) return { ok: false, missing: result.missing }
  return { ok: true, brief: result.brief, waiting: result.waiting ?? [] }
}

// --- objectives edit ---------------------------------------------------------

const RETRY = 'task_objectives_edit'
/** The objectives-version marker's opening, in every spelling, the current one first — the writer posts the first; `k` counts them all, so a version posted before the rename is never reused. */
const MARKER_PREFIXES = objectivesVersionMarkerPrefixes()
const MARKER_PREFIX = MARKER_PREFIXES[0] as string

type EditOp =
  | { kind: 'add'; sentence: string }
  | { kind: 'drop'; id: string }
  | { kind: 'replace'; id: string; sentence: string }

/**
 * The same `## Objectives` heading/next-heading boundary `objectivesOf`
 * itself locates (that scanner is internal to the objectives package, never
 * exported — the parsed `Objective[]` list is the public surface, not the
 * raw span). Re-deriving the SAME regex here only decides where to splice
 * text back in; it never re-implements the grammar `objectivesOf` already
 * validated.
 */
const HEADING_RE = /^##[ \t]*Objectives[ \t]*$/im
const NEXT_HEADING_RE = /^##[ \t]/m

/**
 * Replaces the `## Objectives` section (heading through the next `##`
 * heading, or end of body) with `renderedSection`, leaving every other byte
 * of `body` untouched — the before-heading and after-next-heading slices are
 * copied verbatim, never re-derived.
 */
export function spliceObjectivesSection(body: string, renderedSection: string): string {
  if (!HEADING_RE.test(body)) {
    throw new Error(
      'spliceObjectivesSection: no `## Objectives` heading — caller must validate with objectivesOf first.'
    )
  }
  return spliceSection(body, 'Objectives', renderedSection)
}

/**
 * Replaces the `## <headingName>` section (heading through the next `##`
 * heading, or end of body) with `renderedSection`, copying every other byte of
 * `body` verbatim. The caller has checked the heading exists.
 */
function spliceSection(body: string, headingName: string, renderedSection: string): string {
  const heading = new RegExp(`^##[ \\t]*${headingName}[ \\t]*$`, 'im').exec(body) as RegExpExecArray
  const before = body.slice(0, heading.index)
  const afterHeadingStart = heading.index + heading[0].length
  const afterHeading = body.slice(afterHeadingStart)
  const next = NEXT_HEADING_RE.exec(afterHeading)
  if (!next) return `${before}${renderedSection}\n`
  const tail = afterHeading.slice(next.index)
  return `${before}${renderedSection}\n\n${tail}`
}

/** The body with its `## Objectives` section blanked out — used to assert the edit touched nothing else. */
export function withoutObjectivesSection(body: string): string {
  const heading = HEADING_RE.exec(body)
  if (!heading) return body
  const before = body.slice(0, heading.index)
  const afterHeadingStart = heading.index + heading[0].length
  const afterHeading = body.slice(afterHeadingStart)
  const next = NEXT_HEADING_RE.exec(afterHeading)
  return next ? before + afterHeading.slice(next.index) : before
}

const PARTS_HEADING_RE = /^##[ \t]*Parts[ \t]*$/im

/** `{ headingEnd, sectionEnd }` byte offsets of the `## Parts` section's own content (heading excluded, next `##` heading excluded) — `null` when there is no `## Parts` heading at all. */
function partsSectionBounds(body: string): { headingEnd: number; sectionEnd: number } | null {
  const heading = PARTS_HEADING_RE.exec(body)
  if (!heading) return null
  const headingEnd = heading.index + heading[0].length
  const afterHeading = body.slice(headingEnd)
  const next = NEXT_HEADING_RE.exec(afterHeading)
  const sectionEnd = next ? headingEnd + next.index : body.length
  return { headingEnd, sectionEnd }
}

/**
 * Appends `partLine` as a new line at the end of the `## Parts` section —
 * `--add`'s own write, in the SAME edit as the Objectives change.
 * Throws when there is no `## Parts` heading at all: a pre-cutover Issue
 * with no Parts section has no self-serve add path here — the same posture
 * the brief-sections cutover already takes for a Surface-less Issue.
 */
export function appendPartLine(body: string, partLine: string): string {
  const bounds = partsSectionBounds(body)
  if (!bounds) {
    throw new Error('appendPartLine: no `## Parts` heading in this Issue body — cannot add a Part.')
  }
  const before = body.slice(0, bounds.headingEnd)
  const section = body.slice(bounds.headingEnd, bounds.sectionEnd).replace(/\s+$/, '')
  const tail = body.slice(bounds.sectionEnd)
  return `${before}${section}\n${partLine}\n${tail}`
}

/**
 * Removes every `## Parts` line whose citation is EXACTLY `droppedId` (and
 * nothing else) — `--drop`'s own write. A Part citing the dropped
 * objective alongside another is left untouched, unchanged from before this
 * edit: narrowing a multi-objective citation is out of this rule's scope. If
 * that leaves a Part citing an objective no longer defined,
 * the Issue write gate's own `checkPartsCiteDefinedObjectives`
 * refuses the write naming the dangling citation — the Planner resolves
 * it by hand before the drop can proceed. A no-op when there is no
 * `## Parts` heading.
 */
export function removePartLinesCitingOnly(body: string, droppedId: string): string {
  const bounds = partsSectionBounds(body)
  if (!bounds) return body
  const droppedN = Number.parseInt(droppedId.replace(/^O/i, ''), 10)
  const before = body.slice(0, bounds.headingEnd)
  const section = body.slice(bounds.headingEnd, bounds.sectionEnd)
  const tail = body.slice(bounds.sectionEnd)
  const kept = section.split('\n').filter((line) => {
    const m = /^Part\s+\d+\s*\(([^)]*)\)\s*[-—–]/i.exec(line.trim())
    if (!m) return true
    const refs = [...(m[1] as string).matchAll(/O(\d+)/gi)].map((r) => Number.parseInt(r[1] as string, 10))
    return !(refs.length === 1 && refs[0] === droppedN)
  })
  return `${before}${kept.join('\n')}${tail}`
}

function formatList(objectives: Objective[]): string {
  return objectives.map((o) => `${o.id}. ${o.text}`).join('\n')
}

function parseArgs(args: string[]): { json: boolean; issueRef: string; op: EditOp; reason: string; part?: string } {
  const json = args.includes('--json')
  const rest = args.filter((a) => a !== '--json')

  const issueRef = rest[0]
  if (!issueRef || issueRef.startsWith('-')) {
    refuse([
      makeCheckError(
        'forge-args',
        '`task_objectives_edit` requires the target Issue number as the first argument.',
        `Pass the Issue number, e.g. \`${RETRY}\`.`
      )
    ])
  }

  const ops: EditOp[] = []
  let reason: string | undefined
  let part: string | undefined
  const flagArgs = rest.slice(1)
  for (let i = 0; i < flagArgs.length; i++) {
    const a = flagArgs[i] as string
    if (a === '--add') {
      ops.push({ kind: 'add', sentence: flagArgs[++i] ?? '' })
    } else if (a === '--drop') {
      ops.push({ kind: 'drop', id: flagArgs[++i] ?? '' })
    } else if (a === '--replace') {
      const id = flagArgs[++i] ?? ''
      const sentence = flagArgs[++i] ?? ''
      ops.push({ kind: 'replace', id, sentence })
    } else if (a === '--reason') {
      reason = flagArgs[++i]
    } else if (a === '--part') {
      part = flagArgs[++i]
    }
  }

  if (ops.length !== 1) {
    refuse([
      makeCheckError(
        'forge-args',
        `\`task_objectives_edit\` requires exactly one of --add, --drop, --replace (found ${ops.length}).`,
        `Pass exactly one edit flag, e.g. \`${RETRY}\`.`
      )
    ])
  }
  if (!reason || reason.trim().length === 0) {
    refuse([
      makeCheckError(
        'forge-args',
        '`task_objectives_edit` requires a non-empty `--reason "<text>"`.',
        `Add \`--reason "<text>"\`, then re-run \`${RETRY}\`.`
      )
    ])
  }
  // This same reason is later
  // handed to `prepareTask`'s own O6 supersede call, which refuses a
  // `\r`/`\n` reason for the header-corruption hazard `dispatch-task.ts`
  // documents at its own check. Checked here too, before ANY write, so a
  // bad reason never gets past the point where the Objectives comment has
  // already posted — `prepareTask`'s refusal would otherwise fire only
  // after that comment exists, leaving the Issue and its frozen brief
  // disagreeing with no disclosure.
  if (/[\r\n]/.test(reason as string)) {
    refuse([
      makeCheckError(
        'forge-args',
        "`--reason` must be a single line — it becomes one line of the frozen comment header this edit may supersede, and a newline in it would corrupt every reader's header-line count for that version.",
        `Remove the newline from --reason, then re-run \`${RETRY}\`.`
      )
    ])
  }

  // O5: `--add` without a `--part` would freeze an
  // objective no `## Parts` line ever cites — `checkPartsCiteDefinedObjectives`
  // stays silent about it (it only checks a citation names a REAL objective,
  // never the reverse), so a frozen brief re-issued after this edit would
  // simply omit the new objective from every Part with nothing to fail on.
  // Refused here, naming the rule, rather than discovered downstream.
  if (ops[0]?.kind === 'add' && (!part || part.trim().length === 0)) {
    refuse([
      makeCheckError(
        'objectives-part-required',
        '`--add` requires `--part "Part <n> (O<k>) — <outcome>"` for the objective it adds — an objective with no citing Part is never covered by a frozen brief re-issued after this edit.',
        `Pass --part "Part <n> (O<k>) — <outcome>", then re-run \`${RETRY}\`.`
      )
    ])
  }
  if (ops[0]?.kind !== 'add' && part !== undefined) {
    refuse([
      makeCheckError(
        'forge-args',
        '`--part` is only meaningful with `--add`.',
        `Remove --part, then re-run \`${RETRY}\`.`
      )
    ])
  }

  return { json, issueRef, op: ops[0] as EditOp, reason: reason as string, part }
}

/** A comment reduced to what both `countMarkerComments` (body only) and `resolveNewestFrozenBrief` (body + author, O6) need, plus its own URL to name in a superseding-brief context. */
type IssueComment = FrozenBriefCandidate & { url: string }

export async function fetchIssueBodyAndComments(
  issueRef: string,
  source = quietRepositoryTracker
): Promise<{
  number: number
  body: string
  title: string
  labels: string[]
  comments: IssueComment[]
  url?: string
}> {
  try {
    const { task, tracker } = await readTrackerIssue(issueRef, source)
    return {
      ...liveIssueOf(task),
      number: requireIssueNumber(task),
      url: task.url,
      comments: (await tracker.listComments(task.ref)).map(({ body, url, author }) => ({ body, url, author }))
    }
  } catch (err) {
    const failure = rootCause(err)
    if (isForgeReadOversize(failure)) {
      refuse([makeCheckError('forge-fetch', failure.message, `Trim the Issue's comments, then re-run \`${RETRY}\`.`)])
    }
    if (!(failure instanceof SyntaxError)) {
      refuse([
        makeCheckError(
          'forge-fetch',
          `Could not fetch Issue ${issueRef} (\`gh issue view\`): ${err instanceof Error ? err.message : String(err)}`,
          `Check \`gh auth status\` and network, then re-run \`${RETRY}\`.`
        )
      ])
    }
    refuse([
      makeCheckError(
        'forge-fetch',
        `Could not parse \`gh issue view ${issueRef} --json number,body,title,labels,url,comments\` output.`,
        `Re-run \`${RETRY}\`.`
      )
    ])
  }
}

function applyOp(previous: Objective[], op: EditOp): Objective[] {
  if (op.kind === 'add') {
    if (op.sentence.trim().length === 0) {
      refuse([
        makeCheckError(
          'objectives-args',
          '`--add` requires a non-empty sentence.',
          `Pass a sentence, then re-run \`${RETRY}\`.`
        )
      ])
    }
    const maxN = previous.reduce((m, o) => Math.max(m, Number.parseInt(o.id.slice(1), 10)), 0)
    return [...previous, { id: `O${maxN + 1}`, text: op.sentence }]
  }

  const idx = previous.findIndex((o) => o.id === op.id)
  if (idx === -1) {
    refuse([
      makeCheckError(
        'objectives-args',
        `${op.id} does not exist in the current Objectives list.`,
        `Check the current list, then re-run \`${RETRY}\` with an existing id.`
      )
    ])
  }

  if (op.kind === 'replace') {
    if (op.sentence.trim().length === 0) {
      refuse([
        makeCheckError(
          'objectives-args',
          '`--replace` requires a non-empty sentence.',
          `Pass a sentence, then re-run \`${RETRY}\`.`
        )
      ])
    }
    return previous.map((o, i) => (i === idx ? { id: o.id, text: op.sentence } : o))
  }

  // --drop: remove the line, never renumber the survivors. If the parser then
  // refuses the result (a real numbering gap), that is a live contradiction
  // between the rationale's never-renumber rule and `objectivesOf`'s
  // contiguous-from-O1 grammar — report it verbatim and stop; do not change
  // `objectives.ts` to paper over it (§10).
  const dropped = previous.filter((o) => o.id !== op.id)
  const check = objectivesOf(renderObjectives(dropped))
  if (!check.ok) {
    refuse([
      makeCheckError(
        'objectives-drop-contiguity',
        `${check.errors.join(' ')} Dropping ${op.id} never renumbers the surviving objectives, but the result no longer parses — the Principal must rule on this contradiction (contiguous-from-O1 grammar vs. never-renumber rationale) before this drop can proceed.`,
        'Escalate to the Principal; do not change `objectives.ts`.'
      )
    ])
  }
  return dropped
}

export type ObjectivesOutcome =
  | { ok: true; version: string; url: string; supersedeUrl: string | null }
  | { ok: false; findings: CheckError[] }

/**
 * Edits an Issue's `## Objectives`: `args` is the Issue ref followed by exactly
 * one of `--add`, `--drop`, `--replace`, plus `--reason` (and `--part` for
 * `--add`). Principal-only. Writes the Issue, supersedes a frozen brief when
 * one exists, and posts the audit comment. A refusal anywhere beneath — an
 * argument, the Principal gate, a parse, a gate, a forge call — comes back as
 * findings.
 */
export async function editObjectives(
  args: string[],
  io: PlannerIo = {},
  deps: ObjectivesDeps = realObjectivesDeps
): Promise<ObjectivesOutcome> {
  const r = await captureRefusal(() => editObjectivesOrRefuse(args, io, deps))
  return r.ok ? r.value : { ok: false, findings: r.errors }
}

/** The forge-touching steps the objectives edit runs, replaceable so a test stubs the forge. */
export interface ObjectivesDeps {
  forge: PlannerForge
  requirePrincipal: (retryCommand: string) => void | Promise<void>
  resolvePrincipals: (check: string, retryCommand: string) => string[]
  fetchIssue: typeof fetchIssueBodyAndComments
  supersede: typeof prepareTaskOrIssue
  postComment: (ref: string, marker: string, body: string, number: number) => string | Promise<string>
}

export const realObjectivesDeps: ObjectivesDeps = {
  forge: realPlannerForge,
  requirePrincipal: refuseUnlessPrincipal,
  resolvePrincipals: resolvePrincipalsOrRefuse,
  fetchIssue: (ref) => fetchIssueBodyAndComments(ref),
  supersede: prepareTaskOrIssue,
  postComment: async (ref, marker, body, number) => {
    try {
      return await postTaskComment(String(number), marker, body, ref)
    } catch (error) {
      refuse([
        makeCheckError(
          'forge-comment',
          `Could not post comment on issue ${ref} (\`gh api\`): ${errorText(error)}`,
          'Check `gh auth status` and network, then retry.'
        )
      ])
    }
  }
}

/**
 * Writes `body` back to the Issue after a later step of a frozen section's
 * change failed. A restore that itself fails throws one error naming both
 * failures, so the caller learns the Issue and its frozen brief now disagree
 * on `sectionNoun`.
 */
async function restoreIssueBody(
  forge: PlannerForge,
  issueRef: string,
  body: string,
  cause: unknown,
  sectionNoun: string
): Promise<void> {
  try {
    const task = await forge.updateTask(issueRef, { body })
    recordForgeWritten({ action: 'issue edit', target: task.url })
  } catch (error) {
    throw new Error(
      `${errorText(cause)}
Restoring Issue ${issueRef}'s previous body also failed (${errorText(error)}): the Issue now holds the new ${sectionNoun} and its frozen brief the previous ${sectionNoun}.`
    )
  }
}

async function editObjectivesOrRefuse(args: string[], io: PlannerIo, deps: ObjectivesDeps): Promise<ObjectivesOutcome> {
  const { issueRef, op, reason, part } = parseArgs(args)
  await deps.requirePrincipal(RETRY)

  const { number, body, title, labels, comments, url: issueUrl } = await deps.fetchIssue(issueRef)
  // Resolved before the edit below is written, so a Principal list that does
  // not resolve refuses with nothing changed on the forge.
  const allowlist = deps.resolvePrincipals('principal-only', RETRY)
  const parsed = objectivesOf(body)
  if (!parsed.ok) {
    refuse([
      makeCheckError(
        'objectives-parse',
        `Issue ${issueRef}'s \`## Objectives\` section does not parse: ${parsed.errors.join(' ')}`,
        "Fix the Issue body's Objectives section by hand, then retry."
      )
    ])
  }
  const previous = parsed.objectives

  const updated = applyOp(previous, op)
  const objectivesBody = spliceObjectivesSection(body, renderObjectives(updated))

  // `--add` writes its `--part` line into `## Parts` in this SAME edit, so a
  // frozen brief re-issued right after this command always passes
  // `checkObjectivesCoverage`/`checkPartsCiteDefinedObjectives`.
  // `--drop` removes the Part lines that cited only the dropped objective.
  let finalBody = objectivesBody
  if (op.kind === 'add') {
    finalBody = appendPartLine(finalBody, part as string)
    const reparsedParts = parseIssueParts(finalBody)
    if (!reparsedParts.ok) {
      refuse([
        makeCheckError(
          'objectives-part-malformed',
          `--part "${part}" produced a malformed \`## Parts\` section: ${reparsedParts.errors.join(' ')}`,
          `Fix --part to match \`Part <n> (O<k>) — <outcome>\`, then re-run \`${RETRY}\`.`
        )
      ])
    }
    const addedId = (updated[updated.length - 1] as Objective).id
    const addedN = Number.parseInt(addedId.slice(1), 10)
    if (!reparsedParts.value.some((p) => p.objectiveIds.includes(addedN))) {
      refuse([
        makeCheckError(
          'objectives-part-mismatch',
          `--part "${part}" does not cite ${addedId}, the objective this --add just created.`,
          `Pass --part "Part <n> (${addedId}) — <outcome>", then re-run \`${RETRY}\`.`
        )
      ])
    }
  } else if (op.kind === 'drop') {
    finalBody = removePartLinesCitingOnly(finalBody, op.id)
  }

  const newVersion = objectivesVersion(updated)
  const k =
    countMarkerComments(
      comments.map((c) => c.body),
      MARKER_PREFIXES
    ) + 1
  const written = await writeFrozenSection(
    {
      issueRef,
      issueUrl,
      number,
      title,
      labels,
      previousBody: body,
      newBody: finalBody,
      reason,
      frozen: resolveNewestFrozenBrief(comments, allowlist),
      retryCommand: RETRY,
      sectionNoun: 'objectives',
      recordMarker: `${MARKER_PREFIX}${k} -->`,
      recordBody: [
        'Previous:',
        formatList(previous),
        '',
        'Now:',
        formatList(updated),
        '',
        `Reason: ${reason}`,
        `Version: ${newVersion}`
      ].join('\n')
    },
    io,
    deps
  )
  if (!written.ok) return written

  return { ok: true, version: newVersion, url: written.url, supersedeUrl: written.supersedeUrl }
}

/** One frozen section's change, as the shared write path takes it. */
type FrozenSectionWrite = {
  issueRef: string
  /** The address the Issue was read at, which names the repository the record is posted to; absent, the ref stands. */
  issueUrl?: string
  number: number
  title: string
  labels: string[]
  /** The Issue body as read, put back when the superseding brief cannot be posted. */
  previousBody: string
  newBody: string
  /** One line: it becomes the superseding brief's reason line. */
  reason: string
  /** The newest frozen brief, or `null` when the brief is not frozen yet — only a frozen brief is superseded. */
  frozen: FrozenBriefCandidate | null
  retryCommand: string
  /** What a failed restore says the Issue and its frozen brief now disagree on. */
  sectionNoun: string
  recordMarker: string
  recordBody: string
}

/**
 * The write every Principal-only change of a frozen section shares: writes the
 * new body through the whole Issue write gate with the frozen-section check
 * skipped (the caller is the sanctioned path that check names), supersedes the
 * frozen brief so it is rendered again from the written Issue, puts the
 * previous body back when that supersede fails, and only then posts the record
 * comment — so a failure before the record leaves no record behind.
 */
async function writeFrozenSection(
  w: FrozenSectionWrite,
  io: PlannerIo,
  deps: ObjectivesDeps
): Promise<{ ok: true; url: string; supersedeUrl: string | null } | { ok: false; findings: CheckError[] }> {
  const written = await editLocated(
    { issue: w.issueRef, body: w.newBody, retryCommand: w.retryCommand, skipFrozenSectionsCheck: true },
    io,
    deps.forge
  )
  if (!written.ok) {
    if (written.forgeError !== undefined) throw written.forgeError
    return { ok: false, findings: written.findings }
  }

  // The write above moved the Issue and its frozen brief out of agreement.
  // The superseding brief is posted BEFORE the record comment, so a failure
  // here leaves no record behind at all. A tranche-labeled Issue supersedes
  // through the tranche path; a backlog Issue (no tranche identity) through
  // the Issue path.
  let supersedeUrl: string | null = null
  if (w.frozen !== null) {
    const taskRef = resolveTaskIssueRef(w.title, w.labels)
    const supersede = { reason: w.reason }
    try {
      const result = await deps.supersede(
        taskRef !== null
          ? { tranche: taskRef.trancheSlug, n: Number.parseInt(taskRef.taskId, 10), supersede }
          : { issue: w.number, supersede }
      )
      supersedeUrl = result.commentUrl
    } catch (err) {
      // The superseding brief could not be posted: put the Issue body back, so
      // the Issue and its frozen brief keep agreeing.
      await restoreIssueBody(deps.forge, w.issueRef, w.previousBody, err, w.sectionNoun)
      throw err
    }
  }

  const url = await deps.postComment(w.issueUrl ?? w.issueRef, w.recordMarker, w.recordBody, w.number)
  return { ok: true, url, supersedeUrl }
}

// --- Documentation correction ------------------------------------------------

const RETRY_DOCUMENTATION = 'task_documentation_edit'
/** The Documentation record marker's opening, in every spelling, the current one first. */
const DOCUMENTATION_MARKER_PREFIXES = documentationEditMarkerPrefixes()
const DOCUMENTATION_MARKER_PREFIX = DOCUMENTATION_MARKER_PREFIXES[0] as string

const DOCUMENTATION_HEADING_LINE_RE = /^##[ \t]*Documentation[ \t]*$/i

/** The Issue, the whole new Documentation section (its heading optional) and the one-line reason. */
export type DocumentationEditInput = { issue: number; documentation: string; reason: string }

export type DocumentationOutcome =
  | { ok: true; briefUrl: string; recordUrl: string }
  | { ok: false; findings: CheckError[] }

/**
 * Replaces the `## Documentation` section of a task Issue whose brief is
 * frozen. Principal-only. The new body passes the whole Issue write gate, every
 * other frozen section stays as it was, the frozen brief is superseded with
 * `reason`, and a marked record holds the previous lines, the new ones and the
 * reason. A refusal anywhere beneath comes back as findings with nothing
 * written.
 */
export async function editDocumentation(
  input: DocumentationEditInput,
  io: PlannerIo = {},
  deps: ObjectivesDeps = realObjectivesDeps
): Promise<DocumentationOutcome> {
  const r = await captureRefusal(() => editDocumentationOrRefuse(input, io, deps))
  return r.ok ? r.value : { ok: false, findings: r.errors }
}

/** The section's lines below its heading, trimmed at both ends; a leading `## Documentation` heading is dropped. */
function documentationLines(section: string): string {
  const lines = section.replace(/\r\n/g, '\n').trim().split('\n')
  if (DOCUMENTATION_HEADING_LINE_RE.test((lines[0] ?? '').trim())) lines.shift()
  return lines.join('\n').trim()
}

function refuseDocumentationArgs(message: string, recovery: string): never {
  refuse([makeCheckError('forge-args', message, `${recovery} Then re-run \`${RETRY_DOCUMENTATION}\`.`)])
}

async function editDocumentationOrRefuse(
  input: DocumentationEditInput,
  io: PlannerIo,
  deps: ObjectivesDeps
): Promise<DocumentationOutcome> {
  const { reason } = input
  if (reason.trim().length === 0) {
    refuseDocumentationArgs(
      '`task_documentation_edit` requires a non-empty `reason`.',
      'Give a one-line reason for the correction.'
    )
  }
  if (/[\r\n]/.test(reason)) {
    refuseDocumentationArgs(
      "`reason` must be a single line — it becomes one line of the superseding brief's header, and a newline in it would corrupt every reader's header-line count for that version.",
      'Remove the newline from the reason.'
    )
  }
  const lines = documentationLines(input.documentation)
  if (lines.length === 0) {
    refuseDocumentationArgs(
      '`task_documentation_edit` requires the new `## Documentation` section: its source lines, or the `None` sentinel.',
      'Give the whole new section.'
    )
  }
  if (lines.split('\n').some((l) => /^##[ \t]/.test(l))) {
    refuseDocumentationArgs(
      'The new `## Documentation` section holds a `##` heading of its own, which would change another section of the Issue.',
      'Give the Documentation lines only.'
    )
  }

  await deps.requirePrincipal(RETRY_DOCUMENTATION)

  const issueRef = String(input.issue)
  const { number, body, title, labels, comments, url: issueUrl } = await deps.fetchIssue(issueRef)
  const allowlist = deps.resolvePrincipals('principal-only', RETRY_DOCUMENTATION)
  const frozen = resolveNewestFrozenBrief(comments, allowlist)
  if (frozen === null) {
    refuse([
      makeCheckError(
        'documentation-not-frozen',
        `Issue ${issueRef} has no frozen brief, so its \`## Documentation\` section is not locked.`,
        'Change the section with `task_issue_edit`, which edits any section before the brief is frozen.'
      )
    ])
  }
  const previousSection = topLevelSectionText(body, 'Documentation')
  if (previousSection === null) {
    refuse([
      makeCheckError(
        'documentation-parse',
        `Issue ${issueRef} has no \`## Documentation\` section to correct.`,
        'Escalate to the Principal: a frozen task Issue without a Documentation section cannot be corrected here.'
      )
    ])
  }
  const previous = documentationLines(previousSection)
  if (previous === lines) {
    refuseDocumentationArgs(
      `The new \`## Documentation\` section of Issue ${issueRef} is the one it already holds.`,
      'Give the corrected section.'
    )
  }

  const newBody = spliceSection(body, 'Documentation', `## Documentation\n\n${lines}`)
  // The frozen-section check is skipped for the write below, and that skip
  // covers every frozen section: refuse here unless the Documentation section
  // is the only one that moved.
  const others = frozenSectionsChanged(body, newBody).filter((s) => s !== 'Documentation')
  if (others.length > 0) {
    refuse([
      makeCheckError(
        'issue-frozen-brief',
        `Correcting the \`## Documentation\` section of Issue ${issueRef} would also change ${others.map((s) => `\`## ${s}\``).join(', ')}, which stays locked once frozen.`,
        `Give the Documentation lines only, then re-run \`${RETRY_DOCUMENTATION}\`.`
      )
    ])
  }

  const k =
    countMarkerComments(
      comments.map((c) => c.body),
      DOCUMENTATION_MARKER_PREFIXES
    ) + 1
  const written = await writeFrozenSection(
    {
      issueRef,
      issueUrl,
      number,
      title,
      labels,
      previousBody: body,
      newBody,
      reason,
      frozen,
      retryCommand: RETRY_DOCUMENTATION,
      sectionNoun: 'Documentation section',
      recordMarker: `${DOCUMENTATION_MARKER_PREFIX}${k} -->`,
      recordBody: ['Previous:', previous, '', 'Now:', lines, '', `Reason: ${reason}`].join('\n')
    },
    io,
    deps
  )
  if (!written.ok) return written
  return { ok: true, briefUrl: written.supersedeUrl as string, recordUrl: written.url }
}

// --- vibe update -------------------------------------------------------------

const RETRY_VIBE_UPDATE = 'vinaya task brief --issue <n> --supersede --reason <text> --body-file <path>'
/** The opening of a vibe update's record marker: `<!-- vinaya:vibe-update:v<k> -->`. A family of its own, written only under the current prefix. */
const VIBE_UPDATE_MARKER_PREFIX = `<!-- ${COMMENT_MARKER_PREFIX.current}:vibe-update:v`

/** The published vibe Issue, its whole new body and the one-line reason. */
export type VibeUpdateInput = { issue: number; body: string; reason: string }

/** What one update adds to, and takes from, a published vibe Issue. */
export type VibeUpdateChanges = {
  addedFolders: string[]
  removedFolders: string[]
  addedFiles: string[]
  removedFiles: string[]
  addedOutcomes: Objective[]
  /** The Project line before and after, or `null` when it stayed. */
  project: { previous: string; now: string } | null
}

export type VibeUpdateOutcome =
  | { ok: true; written: false; message: string }
  | {
      ok: true
      written: true
      briefUrl: string
      recordUrl: string
      changes: VibeUpdateChanges
      /** Each protected administrative path the new Surface covers and the published one did not: the Principal decides on each. */
      protectedPaths: string[]
    }
  | { ok: false; findings: CheckError[] }

/**
 * Brings a published vibe Issue level with a new body, after its brief is
 * frozen. Principal-only. The new body may add or remove Surface folders,
 * change the pinned files and the Project line, and add outcome sentences
 * after the existing ones; any other change is refused with nothing written.
 * The body goes through the whole Issue write gate, the frozen brief is
 * superseded with `reason`, and a marked record lists what was added. A body
 * whose parts equal the published ones writes nothing.
 */
export async function updateVibeIssue(
  input: VibeUpdateInput,
  io: PlannerIo = {},
  deps: ObjectivesDeps = realObjectivesDeps
): Promise<VibeUpdateOutcome> {
  const r = await captureRefusal(() => updateVibeIssueOrRefuse(input, io, deps))
  return r.ok ? r.value : { ok: false, findings: r.errors }
}

function refuseVibeUpdate(check: string, message: string, recovery: string): never {
  refuse([makeCheckError(check, message, recovery)])
}

/** One outcome sentence as it is compared: each run of whitespace folded to one space. */
const normalizedText = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The body's `**Project:**` line, folded, or the empty string when it has none. */
function projectLineOf(body: string): string {
  const { names, unparsed } = projectFieldFromBody(body)
  const value = [...names, ...unparsed].join(', ')
  return value === '' ? '' : `**Project:** ${value}`
}

/**
 * The body without the parts an update may change: the Project line, the
 * outcome sentences, the Surface `in:` line and the Boundary field (its
 * account and `Out:` clause are compared on their own). Each remaining line is
 * folded, blank lines go: what is left is every other section, compared whole.
 */
function vibeResidual(body: string): string[] {
  const out: string[] = []
  let section = ''
  let inBoundary = false
  const rest = replaceVibeIssueProject(body, null) ?? body
  for (const raw of rest.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim()
    const heading = /^##[ \t]+(.+?)[ \t]*$/.exec(line)
    if (inBoundary && (line === '' || heading !== null || /^\*\*[A-Z]/.test(line))) inBoundary = false
    if (heading !== null) section = (heading[1] as string).toLowerCase()
    if (/^\*\*Boundary\*\*/i.test(line)) inBoundary = true
    if (inBoundary || line === '') continue
    if (section === 'objectives' && /^O\d+\./.test(line)) continue
    if (section === 'surface' && /^in\s*:/i.test(line)) continue
    out.push(normalizedText(line))
  }
  return out
}

const listed = (items: readonly string[]): string =>
  items.length === 0 ? 'none' : items.map((i) => `\`${i}\``).join(', ')

/**
 * The protected administrative paths the `in:` globs cover: each entry of the
 * shared protected list, and each pinned file the shared protected-path
 * function names protected.
 */
function protectedPathsCovered(inGlobs: readonly string[], pinned: readonly string[]): Set<string> {
  const candidates = [...PROTECTED_ADMIN_PATHS, ...pinned.filter((p) => isProtectedAdminPath(p))]
  return new Set(candidates.filter((p) => inGlobs.some((g) => globCoversPath(g, p))))
}

async function updateVibeIssueOrRefuse(
  input: VibeUpdateInput,
  io: PlannerIo,
  deps: ObjectivesDeps
): Promise<VibeUpdateOutcome> {
  const { reason } = input
  if (reason.trim().length === 0) {
    refuseVibeUpdate('forge-args', 'A vibe update requires a non-empty reason.', 'Give a one-line reason.')
  }
  if (/[\r\n]/.test(reason)) {
    refuseVibeUpdate(
      'forge-args',
      "The reason must be a single line: it becomes one line of the superseding brief's header.",
      'Remove the newline from the reason.'
    )
  }
  if (input.body.trim().length === 0) {
    refuseVibeUpdate('forge-args', 'A vibe update requires the whole new Issue body.', 'Give the new body.')
  }

  await deps.requirePrincipal(RETRY_VIBE_UPDATE)

  const issueRef = String(input.issue)
  const { number, body, title, labels, comments, url: issueUrl } = await deps.fetchIssue(issueRef)
  if (!isVibeSingleIssue(labels)) {
    refuseVibeUpdate(
      'vibe-update-not-vibe',
      `Issue ${issueRef} is not a single vibe Issue (labels: ${labels.join(', ') || 'none'}): only a vibe Issue with no tranche label follows its branch.`,
      "A planned task's Issue changes through the plan: `task_objectives_edit`, `task_documentation_edit` or a widened Surface on `vinaya task brief`."
    )
  }
  const allowlist = deps.resolvePrincipals('principal-only', RETRY_VIBE_UPDATE)
  const frozen = resolveNewestFrozenBrief(comments, allowlist)
  if (frozen === null) {
    refuseVibeUpdate(
      'vibe-update-not-frozen',
      `Issue ${issueRef} has no frozen brief, so its body is not locked.`,
      'Change the body with `task_issue_edit`, which edits any section before the brief is frozen.'
    )
  }

  const newBody = input.body.replace(/\r\n/g, '\n')
  const oldObjectives = objectivesOf(body)
  const newObjectives = objectivesOf(newBody)
  const oldSurface = parseIssueSurface(body)
  const newSurface = parseIssueSurface(newBody)
  if (!oldObjectives.ok || !oldSurface.ok) {
    refuseVibeUpdate(
      'vibe-update-parse',
      `Issue ${issueRef}'s published outcome sentences or Surface do not parse, so an update cannot be compared with them.`,
      'Escalate to the Principal.'
    )
  }
  if (!newObjectives.ok) {
    refuseVibeUpdate(
      'vibe-update-parse',
      `The new body's outcome sentences do not parse: ${newObjectives.errors.join(' ')}`,
      'Keep the published sentences and number each added one after them.'
    )
  }
  if (!newSurface.ok) {
    refuseVibeUpdate(
      'vibe-update-parse',
      `The new body's \`## Surface\` does not parse: ${newSurface.errors.join(' ')}`,
      'Write its `in:` and `out:` lines.'
    )
  }

  // The published outcome sentences, by id and folded text, must open the new list unchanged.
  const previous = oldObjectives.objectives
  const updated = newObjectives.objectives
  for (const [i, o] of previous.entries()) {
    const n = updated[i]
    if (n === undefined || n.id !== o.id || normalizedText(n.text) !== normalizedText(o.text)) {
      refuseVibeUpdate(
        'vibe-update-outcome-changed',
        `The new body ${n === undefined ? 'drops' : 'rewords or moves'} the published outcome sentence ${o.id} ("${normalizedText(o.text)}"): an update only adds sentences after the published ones.`,
        'Keep every published sentence as it is, in its place.'
      )
    }
  }
  if (boundaryAccount(body) !== boundaryAccount(newBody)) {
    refuseVibeUpdate(
      'vibe-update-account-changed',
      `The new body changes the Boundary's account of Issue ${issueRef}, which the Principal approved: an update changes only its pinned files.`,
      'Keep the account text as it is published.'
    )
  }
  const others: string[] = []
  if (normalizedText(boundaryOutText(body)) !== normalizedText(boundaryOutText(newBody)))
    others.push("the Boundary's `Out:` clause")
  const sameSet = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')
  if (!sameSet(oldSurface.value.out, newSurface.value.out)) others.push("the Surface's `out:` line")
  if (vibeResidual(body).join('\n') !== vibeResidual(newBody).join('\n')) others.push('another section')
  if (others.length > 0) {
    refuseVibeUpdate(
      'vibe-update-other-section',
      `The new body changes ${others.join(' and ')} of Issue ${issueRef}: an update changes only the Surface folders, the pinned files, the Project line and added outcome sentences.`,
      'Keep every other part as it is published.'
    )
  }
  const objectivesRecord = objectivesEditCommentRefusal(body, newBody, comments, allowlist, MARKER_PREFIXES)
  if (objectivesRecord !== null)
    refuseVibeUpdate('vibe-update-objectives-record', objectivesRecord, 'Escalate to the Principal.')

  const oldPinned = boundaryPinnedFiles(body)
  const newPinned = boundaryPinnedFiles(newBody)
  const without = (a: readonly string[], b: readonly string[]) => a.filter((x) => !b.includes(x))
  const oldProject = projectLineOf(body)
  const newProject = projectLineOf(newBody)
  const changes: VibeUpdateChanges = {
    addedFolders: without(newSurface.value.in, oldSurface.value.in),
    removedFolders: without(oldSurface.value.in, newSurface.value.in),
    addedFiles: without(newPinned, oldPinned),
    removedFiles: without(oldPinned, newPinned),
    addedOutcomes: updated.slice(previous.length),
    project: oldProject === newProject ? null : { previous: oldProject, now: newProject }
  }
  const nothingChanged =
    changes.addedFolders.length + changes.removedFolders.length + changes.addedFiles.length === 0 &&
    changes.removedFiles.length + changes.addedOutcomes.length === 0 &&
    changes.project === null
  if (nothingChanged) {
    return {
      ok: true,
      written: false,
      message: `Issue ${issueRef} already holds this body: nothing was written, and its frozen brief stays.`
    }
  }

  const coveredBefore = protectedPathsCovered(oldSurface.value.in, oldPinned)
  const protectedPaths = [...protectedPathsCovered(newSurface.value.in, newPinned)].filter((p) => !coveredBefore.has(p))

  const k =
    countMarkerComments(
      comments.map((c) => c.body),
      [VIBE_UPDATE_MARKER_PREFIX]
    ) + 1
  const recordBody = [
    `Added folders: ${listed(changes.addedFolders)}`,
    `Removed folders: ${listed(changes.removedFolders)}`,
    `Added files: ${listed(changes.addedFiles)}`,
    `Removed files: ${listed(changes.removedFiles)}`,
    ...(changes.project === null ? [] : [`Project: ${changes.project.previous} → ${changes.project.now}`]),
    'Added outcomes:',
    changes.addedOutcomes.length === 0 ? 'none' : formatList(changes.addedOutcomes),
    '',
    `Reason: ${reason}`
  ].join('\n')
  const written = await writeFrozenSection(
    {
      issueRef,
      issueUrl,
      number,
      title,
      labels,
      previousBody: body,
      newBody,
      reason,
      frozen,
      retryCommand: RETRY_VIBE_UPDATE,
      sectionNoun: 'vibe record',
      recordMarker: `${VIBE_UPDATE_MARKER_PREFIX}${k} -->`,
      recordBody
    },
    io,
    deps
  )
  if (!written.ok) return written
  return {
    ok: true,
    written: true,
    briefUrl: written.supersedeUrl as string,
    recordUrl: written.url,
    changes,
    protectedPaths
  }
}

// --- the plan draft --------------------------------------------------------------

/** What storing a draft returns: the one fingerprint covering all of it, or why it was refused. */
export type DraftSubmitOutcome =
  | { ok: true; tranche: string; fingerprint: string; tasks: number }
  | { ok: false; errors: string[]; busy?: true }

/** What reading a draft back returns. */
export type DraftReadOutcome = { ok: true; draft: PlanDraft; fingerprint: string } | { ok: false; message: string }

/** Validates `input` as a whole draft and stores it on this machine, replacing any earlier draft of the same tranche. */
export async function submitPlanDraft(
  input: unknown,
  runtimeDir: string = runtimeDirForThisRepo(),
  expectedFingerprint?: string,
  trancheHasIssues: (tranche: string) => Promise<boolean> = (name) => planTrancheHasIssues(name)
): Promise<DraftSubmitOutcome> {
  const parsed = parsePlanDraft(input)
  if (!parsed.ok) return { ok: false, errors: parsed.errors }
  const { draft } = parsed
  const { tranche } = draft
  const release = takePlanLock(runtimeDir, tranche, 'write')
  if (!release) return { ok: false, errors: [planWriteBusy(tranche)], busy: true }
  try {
    if (expectedFingerprint !== undefined) {
      const current = readPlanDraft(runtimeDir, tranche)
      if (current === null || draftFingerprint(current) !== expectedFingerprint) {
        return { ok: false, errors: [`the stored draft of "${tranche}" changed before the correction was submitted`] }
      }
      const { approvals } = readReviewState(runtimeDir, tranche)
      if (approvals.some((approval) => approval.by === undefined && approval.fingerprint === expectedFingerprint)) {
        return { ok: false, errors: [`the Principal approved the stored draft of "${tranche}"`] }
      }
      if (current.tasks.some((task) => task.issue !== null) || (await trancheHasIssues(tranche))) {
        return { ok: false, errors: [`the plan "${tranche}" already has published Issues`] }
      }
      if (draft.singleIssue === true || draft.tasks.some((task) => task.issue !== null)) {
        return { ok: false, errors: [`a build correction of "${tranche}" must remain an unpublished tranche draft`] }
      }
    }
    writePlanDraft(runtimeDir, draft)
    return { ok: true, tranche, fingerprint: draftFingerprint(draft), tasks: draft.tasks.length }
  } finally {
    release()
  }
}

function planWriteBusy(tranche: string): string {
  return `the plan "${tranche}" is being written by another operation; retry when it finishes`
}

/**
 * Builds a draft from Issues already published and stores it, the way a plan
 * written before drafts existed enters review. `tranche` reads the tranche's
 * open Issues; `issue` reads one Issue outside any tranche, stored under
 * `issue-<n>`. Each task keeps its Issue number. The revision is the default
 * branch's commit in this checkout, never the working tree. Writes nothing to
 * the forge, and nothing at all when it refuses: no open Issue, a title that is
 * not a tranche task title, an Issue that cannot be read, or no default branch.
 */
export async function draftPlanFromIssues(
  input: { tranche?: string; issue?: number },
  forge: Pick<PlannerForge, 'readIssue' | 'listOpenIssuesWithLabel' | 'listClosedIssuesWithLabel'> = realPlannerForge,
  runtimeDir: string = runtimeDirForThisRepo(),
  readRevision: () => string | null = () => defaultBranchCommit()
): Promise<DraftSubmitOutcome> {
  const fail = (...errors: string[]): DraftSubmitOutcome => ({ ok: false, errors })
  if ((input.tranche === undefined) === (input.issue === undefined)) {
    return fail('name either a tranche slug or one Issue number, not both and not neither')
  }
  let slug: string
  let issues: ForgeIssue[]
  let closedIssues: ForgeIssue[] = []
  if (input.tranche !== undefined) {
    slug = input.tranche
    if (!isSlug(slug)) return fail(`"${slug}" is not a tranche slug (letters, digits and hyphens)`)
    let listed: Array<LiveIssue & { number: number }>
    try {
      listed = await forge.listOpenIssuesWithLabel(trancheLabel(slug))
    } catch (err) {
      return fail(
        `the open Issues of "${slug}" could not be read (a failed read, not an empty tranche): ${errorText(err)}`
      )
    }
    if (listed.length === 0) return fail(`tranche "${slug}" has no open task Issue, so no draft was stored`)
    const notTask = listed.filter((i) => !TITLE_PATTERN.test(i.title))
    if (notTask.length > 0) {
      return fail(
        ...notTask.map(
          (i) => `Issue #${i.number} is titled "${i.title}", not "[<tranche>] <n> — <title>", so no draft was stored`
        )
      )
    }
    issues = listed
    try {
      closedIssues = await forge.listClosedIssuesWithLabel(trancheLabel(slug))
    } catch (err) {
      return fail(
        `the closed Issues of "${slug}" could not be read (a failed read, not a tranche with none closed): ${errorText(err)}`
      )
    }
  } else {
    const number = input.issue as number
    slug = standaloneTrancheSlug(number)
    let live: LiveIssue
    try {
      live = await forge.readIssue(number)
    } catch (err) {
      return fail(
        `Issue #${number} could not be read (a failed read: the number may name no Issue, or the forge could not be reached; no draft was stored): ${errorText(err)}`
      )
    }
    if (TITLE_PATTERN.test(live.title)) {
      return fail(
        `Issue #${number} is titled "${live.title}", a tranche task title: draft it by its tranche slug, not by its number`
      )
    }
    issues = [{ number, ...live }]
  }
  const revision = readRevision()
  if (revision === null) {
    return fail("the default branch's commit could not be read from this checkout, so no draft was stored")
  }
  const built = draftFromIssues({
    tranche: slug,
    revision,
    reviewQuestionVersion: PLAN_REVIEW_QUESTION_VERSION,
    issues,
    closedIssues
  })
  if (!built.ok) return fail(...built.errors)
  return submitPlanDraft(built.draft, runtimeDir)
}

/** The stored draft of `tranche`, with its fingerprint. */
export function readStoredPlanDraft(tranche: string, runtimeDir: string = runtimeDirForThisRepo()): DraftReadOutcome {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(tranche)) {
    return { ok: false, message: `"${tranche}" is not a tranche slug (letters, digits and hyphens)` }
  }
  const draft = readPlanDraft(runtimeDir, tranche)
  if (draft === null) return { ok: false, message: `no draft is stored for tranche "${tranche}" on this machine` }
  return { ok: true, draft, fingerprint: draftFingerprint(draft) }
}

/** What checking the stored draft of a tranche returns: the findings of the whole plan, or why it could not be read. */
export type DraftCheckOutcome = { ok: true; report: DraftCheckReport } | { ok: false; message: string }

/** What previewing the stored draft of a tranche returns. */
export type DraftPreviewOutcome = { ok: true; preview: DraftPreview } | { ok: false; message: string }

/** Runs the full Issue write gate on every task of the tranche's stored draft, and the checks only the whole plan has. Writes nothing. */
export async function checkStoredPlanDraft(
  tranche: string,
  runtimeDir: string = runtimeDirForThisRepo()
): Promise<DraftCheckOutcome> {
  const stored = readStoredPlanDraft(tranche, runtimeDir)
  if (!stored.ok) return stored
  const report = await checkDraft(stored.draft)
  // A clean check of the draft as stored is what gates a vibe draft, which no review round judges.
  if (!report.blocking && report.fingerprint === stored.fingerprint) {
    recordDraftCheck(runtimeDir, tranche, stored.fingerprint)
  }
  return { ok: true, report }
}

/** The exact Issue and brief of each task of the tranche's stored draft (one task when `task` is given). Writes nothing. */
export async function previewStoredPlanDraft(
  tranche: string,
  task?: number,
  runtimeDir: string = runtimeDirForThisRepo()
): Promise<DraftPreviewOutcome> {
  const stored = readStoredPlanDraft(tranche, runtimeDir)
  if (!stored.ok) return stored
  if (task !== undefined && !stored.draft.tasks.some((t) => t.number === task)) {
    return { ok: false, message: `the draft of "${tranche}" holds no task ${task}` }
  }
  return { ok: true, preview: await previewDraft(stored.draft, task === undefined ? null : [task]) }
}

// --- publishing an approved plan ---------------------------------------------------

const CHECK_PUBLISH = 'plan-publish'

/** One task of a publication: its number in the plan, the Issue it is, and the link the forge returned (absent for a task published earlier). */
export type PublishedTask = { task: number; issue: number; url: string | null; alreadyPublished: boolean }

/** A published task that got no review record because its Issue is not the approved text, with the warning that says so. */
export type TaskWithoutReviewRecord = { task: number; issue: number; finding: CheckError }

/** A published task whose record only a related task's text had made stale, and that got a new one: `changedRelated` names those Issues. */
export type RenewedRecord = { task: number; issue: number; changedRelated: number[] }

export type PublishOutcome =
  | {
      ok: true
      tasks: PublishedTask[]
      warnings: CheckError[]
      withoutReviewRecord: TaskWithoutReviewRecord[]
      /** Present only when a record was renewed. */
      renewedRecords?: RenewedRecord[]
    }
  | {
      ok: false
      findings: CheckError[]
      warnings: CheckError[]
      /** The tasks written before the refusal; their Issue numbers stay recorded in the stored draft. */
      published: PublishedTask[]
      /** The records renewed before the refusal; present only when there is one. */
      renewedRecords?: RenewedRecord[]
      /** Another operation holds the plan, so nothing was tried. */
      busy?: true
    }

/** The number the forge gave a written Issue, read from the link it returned; `null` when the link carries none. */

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The task number a tranche task's title carries, or `null` when the title has the wrong shape. */
function taskNumberOfTitle(title: string): number | null {
  const id = TITLE_PATTERN.exec(title)?.[2]?.trim()
  return id !== undefined && /^\d+$/.test(id) ? Number(id) : null
}

/** What of the title, the body and the labels (compared as sets) of `live` differs from `expected`; line endings are normalized. */
function issueDifferences(live: IssueText, expected: IssueText): Array<'title' | 'body' | 'labels'> {
  const differs: Array<'title' | 'body' | 'labels'> = []
  if (normalizeLineEndings(live.title) !== normalizeLineEndings(expected.title)) differs.push('title')
  if (normalizeLineEndings(live.body) !== normalizeLineEndings(expected.body)) differs.push('body')
  const have = new Set(live.labels)
  const want = new Set(expected.labels)
  if (have.size !== want.size || [...want].some((l) => !have.has(l))) differs.push('labels')
  return differs
}

/** An Issue's text for hashing: the title, body and labels exactly as the forge holds them. */
const issueTextOf = (live: LiveIssue): IssueText => ({ title: live.title, body: live.body, labels: live.labels })

/**
 * The published Issues each task of `draft` is related to: the ones its own
 * `Depends-on` and `Conflicts-with` name, and the ones whose edges name it, so
 * a change to either side reaches the other. A task number resolves to its
 * Issue once the task is published; one not published yet, and an edge into
 * another tranche, name no Issue.
 */
function relatedIssuesByTask(draft: PlanDraft): Map<number, number[]> {
  const issueOf = new Map(draft.tasks.map((t) => [t.number, t.issue]))
  const related = new Map<number, Set<number>>(draft.tasks.map((t) => [t.number, new Set<number>()]))
  for (const edges of resolveDraftEdges(draft)) {
    const mine = related.get(edges.task) as Set<number>
    const own = issueOf.get(edges.task) ?? null
    for (const other of [...edges.dependsOnTasks, ...edges.conflictsWithTasks]) {
      const otherIssue = issueOf.get(other) ?? null
      if (otherIssue !== null) mine.add(otherIssue)
      if (own !== null) related.get(other)?.add(own)
    }
    for (const issue of [...edges.dependsOnIssues, ...edges.conflictsWithIssues]) mine.add(issue)
  }
  return new Map(
    draft.tasks.map((t) => [
      t.number,
      [...(related.get(t.number) as Set<number>)].filter((i) => i !== t.issue).sort((a, b) => a - b)
    ])
  )
}

/**
 * Posts the review record on each approved, published task of `draft` that has
 * no current one, as a comment that edits nothing on the Issue. A record is
 * posted only for an Issue whose live text equals the text the draft shows for
 * it, so it never vouches for a text that was not approved; a task whose Issue
 * differs is named in a warning and added to `withoutRecord`. A related task's text, the comments or the
 * trusted principals that cannot be read stop the posting, naming what. Each
 * record names every related task's hash outside its `## Documentation`
 * section too, so a later change only inside that section leaves the record
 * current and only the changed task's own record goes stale. A new record posted
 * where only related tasks' text had made the old one stale is added to `renewed`.
 */
async function postPlanReviewRecords(
  draft: PlanDraft,
  approved: ReadonlySet<number>,
  fingerprint: string,
  forge: PlannerForge,
  warnings: CheckError[],
  withoutRecord: TaskWithoutReviewRecord[],
  renewed: RenewedRecord[],
  configurationRound: number | null
): Promise<CheckError[] | null> {
  const stopped = (message: string, recovery: string) => [makeCheckError(CHECK_PUBLISH, message, recovery)]
  const retry = 'Check the forge connection, then call `plan_publish` again; it posts the records still missing.'
  const tasks = [...draft.tasks]
    .filter((t) => t.issue !== null && approved.has(t.number))
    .sort((a, b) => a.number - b.number)
  if (tasks.length === 0) return null
  let principals: string[]
  try {
    principals = forge.principals()
  } catch (err) {
    return stopped(
      `the trusted principals could not be read, so no review record was posted: ${errorText(err)}`,
      'Commit `"principals": [...]` to vinaya.config.json on the default branch and make it readable through `gh`, then call `plan_publish` again.'
    )
  }
  const relatedOf = relatedIssuesByTask(draft)
  const texts = new Map<number, IssueText>()
  const textOf = async (issue: number): Promise<IssueText> => {
    const known = texts.get(issue)
    if (known !== undefined) return known
    const text = issueTextOf(await forge.readIssue(issue))
    texts.set(issue, text)
    return text
  }
  for (const task of tasks) {
    const issue = task.issue as number
    const related = relatedOf.get(task.number) ?? []
    let own: IssueText
    let comments: RecordComment[]
    try {
      own = await textOf(issue)
      comments = await forge.readComments(issue)
    } catch (err) {
      return stopped(
        `Issue #${issue} of task ${task.number} could not be read to check its review record, so nothing more was posted: ${errorText(err)}`,
        retry
      )
    }
    const expected = publishedIssueOf(draft, task)
    if (issueDifferences(own, expected).length > 0) {
      const differing = makeCheckError(
        CHECK_PUBLISH,
        `Issue #${issue} of task ${task.number} differs from the text \`plan_draft_preview\` shows, so no review record was posted for it`,
        `Edit Issue #${issue} to match the preview, then call \`plan_publish\` again.`
      )
      warnings.push(differing)
      withoutRecord.push({ task: task.number, issue, finding: differing })
      continue
    }
    const relatedTexts = new Map<number, IssueText>()
    for (const r of related) {
      try {
        relatedTexts.set(r, await textOf(r))
      } catch (err) {
        return stopped(
          `Issue #${r}, related to task ${task.number}, could not be read to record its text, so nothing more was posted: ${errorText(err)}`,
          retry
        )
      }
    }
    const current = judgePlanReviewRecord({
      comments,
      principals,
      live: own,
      related: relatedTexts,
      questionVersion: draft.reviewQuestionVersion
    })
    // A record that names other related tasks than the draft now names (one was published since) is not current.
    const recorded = newestPlanReviewRecord(comments, principals)
    const sameRelated = recorded !== null && recorded.related.map((r) => r.issue).join(',') === related.join(',')
    if (current.state === 'current' && sameRelated) continue
    try {
      await forge.postComment(
        issue,
        PLAN_REVIEW_RECORD_MARKER,
        renderPlanReviewRecord({
          fingerprint,
          questionVersion: draft.reviewQuestionVersion,
          ...(configurationRound === null ? {} : { configurationRound }),
          taskHash: issueTextHash(own),
          taskJudged: issueJudgedPartsHash(own),
          taskReviewed: { parts: issueReviewedPartsHash(own), scope: issueScopeHashes(own) },
          related: related.map((r) => {
            const text = relatedTexts.get(r) as IssueText
            return {
              issue: r,
              hash: issueTextHash(text),
              outsideDocumentation: issueTextHashOutsideDocumentation(text),
              judged: issueJudgedPartsHash(text),
              reviewed: { parts: issueReviewedPartsHash(text), scope: issueScopeHashes(text) }
            }
          })
        })
      )
    } catch (err) {
      return stopped(
        `the review record of task ${task.number} could not be posted on Issue #${issue}, so nothing more was posted: ${errorText(err)}`,
        retry
      )
    }
    if (sameRelated && current.state === 'stale') {
      const changedRelated = current.changed.flatMap((c) => (c.kind === 'related' ? [c.issue] : []))
      if (changedRelated.length === current.changed.length) {
        renewed.push({ task: task.number, issue, changedRelated })
      }
    }
  }
  return null
}

/**
 * Runs the create path on one task of a publication, with the text the preview
 * shows and, for a tranche, the draft's tasks as siblings. `validateOnly` runs
 * the gate alone, so judging a task and writing it take the same inputs.
 */
async function writeTaskIssue(
  draft: PlanDraft,
  issue: ReturnType<typeof publishedIssueOf>,
  validateOnly: boolean,
  io: PlannerIo,
  forge: PlannerForge
): ReturnType<typeof writeIssue> {
  return writeIssue(
    {
      ...issue,
      validateOnly,
      ...(draft.singleIssue === true
        ? {}
        : { draftTasks: draft.tasks.map((t) => ({ id: String(t.number), issue: t.issue })) })
    },
    io,
    forge,
    true
  )
}

/** The gate's findings on one task of a publication. */
type RefusedTask = { task: number; findings: CheckError[] }

/** Each finding of each refused task, named by its task, under its own check name and recovery text. */
const namedFindings = (tranche: string, refused: readonly RefusedTask[]): CheckError[] =>
  refused.flatMap(({ task, findings }) =>
    findings.map((f) => ({ ...f, message: `task ${task} of "${tranche}": ${f.message}` }))
  )

/** The refusal of a publication that wrote no Issue: that nothing was written, then each refused task's findings. */
function nothingWrittenFindings(tranche: string, refused: readonly RefusedTask[]): CheckError[] {
  const tasks = refused.map((r) => r.task).join(', ')
  return [
    makeCheckError(
      CHECK_PUBLISH,
      `the Issue write gate refused task ${tasks} of "${tranche}", so nothing was written`,
      'Fix what each finding names; a changed draft needs its review and approval again. Then call `plan_publish` again.'
    ),
    ...namedFindings(tranche, refused)
  ]
}

/**
 * Runs the Issue write gate on every task about to be written, before any of
 * them is. `null` when the gate accepts them all; its warnings are then left to
 * the write, which reports each once. One task alone is not judged here: the
 * gate inside its write refuses it before anything is written.
 */
async function judgeTasks(
  draft: PlanDraft,
  tasks: ReadonlyArray<PlanDraft['tasks'][number]>,
  forge: PlannerForge
): Promise<{ findings: CheckError[]; warnings: CheckError[] } | null> {
  if (tasks.length < 2) return null
  const refused: RefusedTask[] = []
  const warnings: CheckError[] = []
  for (const task of tasks) {
    const judged = await writeTaskIssue(draft, publishedIssueOf(draft, task), true, {}, forge)
    warnings.push(...judged.warnings)
    if (!judged.ok) refused.push({ task: task.number, findings: judged.findings })
  }
  return refused.length === 0 ? null : { findings: nothingWrittenFindings(draft.tranche, refused), warnings }
}

/**
 * Writes the approved tasks of a tranche's stored draft as Issues, in task
 * order: exactly the title, body and labels the preview shows, through the same
 * write gate `task_issue_create` runs, with the draft's tasks given to the brief
 * render so a bare task number in an edge resolves. Nothing is written unless
 * the stored draft's current fingerprint is approved by the review and by the
 * Principal or the configuration, and every named task is an approved task. A
 * publication that has only the configuration's approval also needs what that
 * approval needed, judged now (`configurationHeldBack`). A vibe draft has no
 * review: its one task is publishable once the whole-draft check passed at the
 * current fingerprint and the Principal approved it, and the review record
 * posted on its Issue names that fingerprint. A task that already has
 * an Issue number is reported, never written again. Before a write, the open
 * Issues carrying the tranche's label are searched for one whose title names
 * the task: an equal one is recorded as the task's Issue, a differing one stops
 * the publication. When two or more tasks are left to write, the write gate
 * first runs on each of them, and one refusal writes nothing and names every
 * refused task. After each write the new Issue is read back and compared
 * with the preview; once equal, its number is recorded on that task in the
 * stored draft. A refusal or a difference at a write stops the publication at
 * its task, writes no later task and keeps the numbers already recorded, so the
 * next call completes it. Recording a number leaves the approval in force.
 * A plan other than a single Issue is also kept on this machine
 * (`keepApprovedPlan`), its document included, before the first Issue is
 * written; a copy that cannot be written stops the publication.
 *
 * A draft marked as a single Issue is written as one Issue with its title as
 * written and no tranche label. Its title is no identity, so the time its
 * publication began is recorded before the write, and an interrupted
 * publication adopts an open Issue only when that Issue carries no tranche
 * label, equals the preview in title, body and labels, was created after the
 * publication began, and is the only one that does; more than one stops the
 * publication and names them.
 */
export async function publishApprovedTasks(
  input: { tranche: string; tasks?: readonly number[]; fingerprint?: string },
  io: PlannerIo = {},
  forge: PlannerForge = realPlannerForge,
  runtimeDir: string = runtimeDirForThisRepo(),
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'> = realCoordinatorDeps(runtimeDir),
  gate: ConfigurationGate = realConfigurationGate
): Promise<PublishOutcome> {
  if (!isSlug(input.tranche)) {
    return {
      ok: false,
      findings: [makeCheckError(CHECK_PUBLISH, 'The plan name is not a tranche slug.', 'Name the stored tranche.')],
      warnings: [],
      published: []
    }
  }
  const releaseCorrection = takePlanLock(runtimeDir, input.tranche, 'correction')
  if (releaseCorrection) {
    try {
      const releaseWrite = takePlanLock(runtimeDir, input.tranche, 'write')
      if (releaseWrite) {
        try {
          return await publishLockedPlan(input, io, forge, runtimeDir, deps, gate)
        } finally {
          releaseWrite()
        }
      }
    } finally {
      releaseCorrection()
    }
  }
  return {
    ok: false,
    findings: [
      makeCheckError(CHECK_PUBLISH, planWriteBusy(input.tranche), 'Retry publication once the active operation ends.')
    ],
    warnings: [],
    published: [],
    busy: true
  }
}

async function publishLockedPlan(
  input: { tranche: string; tasks?: readonly number[]; fingerprint?: string },
  io: PlannerIo,
  forge: PlannerForge,
  runtimeDir: string,
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'>,
  gate: ConfigurationGate
): Promise<PublishOutcome> {
  const stop = (message: string, recovery: string): PublishOutcome => ({
    ok: false,
    findings: [makeCheckError(CHECK_PUBLISH, message, recovery)],
    warnings: [],
    published: []
  })
  const stored = readStoredPlanDraft(input.tranche, runtimeDir)
  if (!stored.ok) return stop(stored.message, 'Submit the draft with `plan_draft_submit` first.')
  if (input.fingerprint !== undefined && input.fingerprint !== stored.fingerprint) {
    return stop(
      `the stored draft of "${input.tranche}" changed before publication`,
      'Check and review the current draft.'
    )
  }
  const reviewed = readStoredPlanReviewStatus(input.tranche, deps)
  if (!reviewed.ok) return stop(reviewed.findings.map((f) => f.message).join('; '), 'Submit the draft first.')
  const { status } = reviewed
  // A vibe draft records a finished change: the whole-draft check at its fingerprint stands in for the review round.
  const vibe = status.vibe && status.vibeChecked
  if (status.vibe && !status.vibeChecked) {
    return stop(
      `the vibe draft of "${input.tranche}" was not checked as a whole at ${status.fingerprint}, so nothing was written`,
      'Run `plan_draft_check` on the current draft until it reports no blocking finding, then publish.'
    )
  }
  if (!status.approved && !vibe) {
    return stop(
      `the draft of "${input.tranche}" at ${status.fingerprint} is not approved, so nothing was written`,
      'Review the draft with `plan_review_start` until `plan_review_status` reports its current fingerprint approved.'
    )
  }
  // The Principal's approval, when there is one, is what the publication rests on.
  const configurationRound = status.principalApproved ? null : status.configurationRound
  if (!status.principalApproved && status.configurationApproved) {
    const held = await configurationHeldBack(gate)
    if (held !== null) {
      return stop(
        `the draft of "${input.tranche}" at ${status.fingerprint} has only the configuration's approval, which does not count here (${held}), so nothing was written`,
        'Show the Principal the approved plan; once they approve this fingerprint, record it with `plan_approve`.'
      )
    }
  } else if (!status.principalApproved) {
    return stop(
      `the Principal has not approved the draft of "${input.tranche}" at ${status.fingerprint}${status.principalApprovalStale ? ' (an approval for an earlier fingerprint does not apply)' : ''}, so nothing was written`,
      'Show the Principal the approved plan; once they approve this fingerprint, record it with `plan_approve`.'
    )
  }
  const approved = new Set(vibe ? stored.draft.tasks.map((t) => t.number) : status.approvedTasks)
  const named = [...new Set(input.tasks ?? [...approved])].sort((a, b) => a - b)
  const notApproved = named.filter((n) => !approved.has(n))
  if (notApproved.length > 0) {
    return stop(
      `task ${notApproved.join(', ')} of "${input.tranche}" ${notApproved.length === 1 ? 'is' : 'are'} not an approved task, so nothing was written`,
      'Name only tasks `plan_review_status` lists as approved, or name none to publish every approved task.'
    )
  }

  let draft = stored.draft
  const published: PublishedTask[] = []
  const warnings: CheckError[] = []
  const stopAt = (findings: CheckError[]): PublishOutcome => ({ ok: false, findings, warnings, published })
  let openIssues: Array<LiveIssue & { number: number }> | null = null
  // The approved plan and its document stay on this machine, in a copy no later draft replaces. It is written
  // before the first Issue and again as each number is recorded; a plan of a single Issue keeps none.
  const keepCopy = (): PublishOutcome | null => {
    if (draft.tasks.every((t) => isStandaloneTask(draft, t))) return null
    try {
      keepApprovedPlan(runtimeDir, draft, stored.fingerprint)
      return null
    } catch (err) {
      const wrote = published.some((p) => !p.alreadyPublished)
      return stopAt([
        makeCheckError(
          CHECK_PUBLISH,
          `the copy of the approved plan "${draft.tranche}" could not be written on this computer, so ${wrote ? 'the publication stopped' : 'no Issue was written'}: ${errorText(err)}`,
          'Make the plan folder in the runtime directory writable, then call `plan_publish` again.'
        )
      ])
    }
  }

  for (const number of named) {
    const task = draft.tasks.find((t) => t.number === number)
    if (task === undefined) continue
    if (task.issue !== null) {
      published.push({ task: number, issue: task.issue, url: null, alreadyPublished: true })
      const unkept = keepCopy()
      if (unkept !== null) return unkept
      continue
    }
    const issue = publishedIssueOf(draft, task)

    // A single Issue has no tranche label and its title is no identity: the
    // moment its publication began is recorded before anything is written, and
    // an interrupted one is recovered only by an Issue that is unambiguously the
    // one it wrote.
    let found: Array<LiveIssue & { number: number }>
    if (draft.singleIssue === true) {
      const resumed = draft.publicationStartedAt !== undefined
      if (!resumed) {
        draft = { ...draft, publicationStartedAt: new Date().toISOString() }
        writePlanDraft(runtimeDir, draft)
      }
      found = []
      if (resumed) {
        let listed: Array<LiveIssue & { number: number; createdAt: string }>
        try {
          listed = await forge.listOpenIssues()
        } catch (err) {
          return stopAt([
            makeCheckError(
              CHECK_PUBLISH,
              `the open Issues could not be read to find the one the interrupted publication of "${draft.tranche}" wrote, so nothing more was written: ${errorText(err)}`,
              'Check the forge connection, then call `plan_publish` again.'
            )
          ])
        }
        // The forge reports creation to the whole second and its clock is not this machine's, so the start is
        // truncated to the second and given a small margin; the other conditions keep a foreign Issue out.
        const began = Math.floor(Date.parse(draft.publicationStartedAt as string) / 1000) * 1000 - SINGLE_ISSUE_SKEW_MS
        found = listed.filter(
          (i) =>
            findTrancheSlug(i.labels) === null &&
            issueDifferences(i, issue).length === 0 &&
            Date.parse(i.createdAt) >= began
        )
      }
    } else {
      // An Issue an earlier, interrupted publication already wrote for this task.
      if (openIssues === null) {
        try {
          openIssues = await forge.listOpenIssuesWithLabel(trancheLabel(draft.tranche))
        } catch (err) {
          return stopAt([
            makeCheckError(
              CHECK_PUBLISH,
              `the open Issues of "${draft.tranche}" could not be read to find one already written for task ${number}, so nothing more was written: ${errorText(err)}`,
              'Check the forge connection, then call `plan_publish` again.'
            )
          ])
        }
        // Nothing is written yet: the list is read at the first task with no Issue number.
        const listed = openIssues
        const unwritten = draft.tasks
          .filter((t) => t.issue === null && named.includes(t.number))
          .filter((t) => !listed.some((i) => taskNumberOfTitle(i.title) === t.number))
          .sort((a, b) => a.number - b.number)
        const refused = await judgeTasks(draft, unwritten, forge)
        if (refused !== null) {
          warnings.push(...refused.warnings)
          return stopAt(refused.findings)
        }
      }
      found = openIssues.filter((i) => taskNumberOfTitle(i.title) === number)
    }
    if (found.length > 1) {
      return stopAt([
        makeCheckError(
          CHECK_PUBLISH,
          `task ${number} of "${draft.tranche}" already has ${found.length} open Issues (${found.map((i) => `#${i.number}`).join(', ')}), so nothing more was written`,
          'Close the extra Issues on the forge, then call `plan_publish` again.'
        )
      ])
    }
    const existing = found[0]
    if (existing !== undefined) {
      const differs = issueDifferences(existing, issue)
      if (differs.length > 0) {
        return stopAt([
          makeCheckError(
            CHECK_PUBLISH,
            `task ${number} of "${draft.tranche}" already has Issue #${existing.number}, whose ${differs.join(', ')} differ${differs.length === 1 ? 's' : ''} from the text \`plan_draft_preview\` shows, so nothing more was written`,
            `Edit Issue #${existing.number} to match the preview or close it, then call \`plan_publish\` again.`
          )
        ])
      }
      draft = { ...draft, tasks: draft.tasks.map((t) => (t.number === number ? { ...t, issue: existing.number } : t)) }
      writePlanDraft(runtimeDir, draft)
      published.push({ task: number, issue: existing.number, url: null, alreadyPublished: true })
      const unkept = keepCopy()
      if (unkept !== null) return unkept
      continue
    }

    const unwritable = keepCopy()
    if (unwritable !== null) return unwritable
    const written = await writeTaskIssue(draft, issue, false, io, forge)
    if (!written.ok) {
      warnings.push(...written.warnings)
      if (!written.gateRefused) return stopAt(written.findings)
      const refused = [{ task: number, findings: written.findings }]
      return stopAt(
        published.every((p) => p.alreadyPublished)
          ? nothingWrittenFindings(draft.tranche, refused)
          : namedFindings(draft.tranche, refused)
      )
    }
    warnings.push(...written.warnings)
    const issueNumber = written.number ?? null
    if (issueNumber === null) {
      return stopAt([
        makeCheckError(
          CHECK_PUBLISH,
          `task ${number} was written as ${written.url === '' ? 'an Issue whose link the forge did not return' : written.url}, but the tracker did not return a numeric Issue reference, so the publication stopped`,
          `Record the number by hand on task ${number} of the draft with \`plan_draft_submit\`, then publish the remaining tasks.`
        )
      ])
    }
    // The Issue is read back before its number is recorded: one that differs is
    // left unrecorded, so the next call finds it again and stops at it again.
    let live: LiveIssue
    try {
      live = await forge.readIssue(issueNumber)
    } catch (err) {
      return stopAt([
        makeCheckError(
          CHECK_PUBLISH,
          `task ${number} was written as Issue #${issueNumber}, but it could not be read back, so the publication stopped: ${errorText(err)}`,
          'Check the forge connection, then call `plan_publish` again; it finds the written Issue and does not write it twice.'
        )
      ])
    }
    const differs = issueDifferences(live, issue)
    if (differs.length > 0) {
      return stopAt([
        makeCheckError(
          CHECK_PUBLISH,
          `task ${number} was written as Issue #${issueNumber}, but its ${differs.join(', ')} differ${differs.length === 1 ? 's' : ''} from the text \`plan_draft_preview\` shows, so the publication stopped`,
          `Edit Issue #${issueNumber} to match the preview or close it, then call \`plan_publish\` again.`
        )
      ])
    }
    draft = { ...draft, tasks: draft.tasks.map((t) => (t.number === number ? { ...t, issue: issueNumber } : t)) }
    writePlanDraft(runtimeDir, draft)
    published.push({ task: number, issue: issueNumber, url: written.url, alreadyPublished: false })
    const unkept = keepCopy()
    if (unkept !== null) return unkept
  }
  // A vibe draft's record names the fingerprint its whole-draft check passed at, standing in for the review
  // round, so its first brief freezes without a hand-posted record; an edit to the Issue later makes it stale.
  const withoutReviewRecord: TaskWithoutReviewRecord[] = []
  const renewed: RenewedRecord[] = []
  const recordFindings = await postPlanReviewRecords(
    draft,
    approved,
    status.fingerprint,
    forge,
    warnings,
    withoutReviewRecord,
    renewed,
    configurationRound
  )
  const renewedRecords = renewed.length === 0 ? {} : { renewedRecords: renewed }
  if (recordFindings !== null) return { ok: false, findings: recordFindings, warnings, published, ...renewedRecords }
  return { ok: true, tasks: published, warnings, withoutReviewRecord, ...renewedRecords }
}

// --- the plan review -------------------------------------------------------------

/** How long one review round may run before it is stopped and not counted. */
const REVIEW_ROUND_TIMEOUT_MS = 20 * 60 * 1000

/**
 * The agent the Planner runs on, read from the environment its own CLI gives a
 * tool server: Codex marks its sessions with a `CODEX_` variable of its own, and
 * anything else is Claude Code.
 */
export function plannerAgentFromEnv(env: Record<string, string | undefined> = process.env): PlanReviewAgent {
  const codex = ['CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_CI', 'CODEX_SANDBOX_NETWORK_DISABLED']
  return codex.some((k) => (env[k] ?? '') !== '') && (env.CLAUDECODE ?? '') === '' ? 'codex' : 'claude-code'
}

/** The agent a plan review runs on, and the model the configuration names for that agent, if it names one. */
export function planReviewAgentAndModel(
  config: VinayaConfig | null,
  planner: PlanReviewAgent
): Pick<CoordinatorDeps, 'agent' | 'model'> {
  const agent = resolveReviewerAgent(resolveReviewAgent(config), planner)
  const model = resolveReviewModel(config, agent)
  return { agent, ...(model === undefined ? {} : { model }) }
}

/** The coordinator's dependencies as this repository and this machine give them. */
export function realCoordinatorDeps(runtimeDir: string = runtimeDirForThisRepo()): CoordinatorDeps {
  // The one place the review, its status, its decision and its approval take the personal model and limit from.
  const config = withPersonalSettings(loadConfig(), ['planning.reviewModel', 'planning.reviewRoundLimit'])
  return {
    runtimeDir,
    readDraft: (tranche) => readPlanDraft(runtimeDir, tranche),
    check: (draft) => checkDraft(draft),
    repoRoot: process.cwd(),
    roundLimit: resolveReviewRoundLimit(config),
    ...planReviewAgentAndModel(config, plannerAgentFromEnv()),
    timeoutMs: REVIEW_ROUND_TIMEOUT_MS
  }
}

const isSlug = (tranche: string): boolean => /^[a-z0-9][a-z0-9-]*$/i.test(tranche)
const notSlug = (tranche: string): { ok: false; findings: CoordinatorFinding[] } => ({
  ok: false,
  findings: [
    {
      check: 'plan-review',
      message: `"${tranche}" is not a tranche slug (letters, digits and hyphens)`,
      recovery: 'Name the tranche slug of the stored draft.'
    }
  ]
})

/** Starts one review round of the tranche's stored draft; refuses unless the draft was checked and a round is allowed. */
export async function startStoredPlanReview(
  tranche: string,
  deps: CoordinatorDeps = realCoordinatorDeps()
): Promise<StartOutcome> {
  if (!isSlug(tranche)) return { ok: false, reason: 'no_draft', findings: notSlug(tranche).findings }
  return startPlanReview(deps, tranche)
}

/** The stored review state of the tranche's draft, read for this draft's fingerprint. */
export function readStoredPlanReviewStatus(
  tranche: string,
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'> = realCoordinatorDeps()
): StatusOutcome {
  if (!isSlug(tranche)) return notSlug(tranche)
  return planReviewStatus(deps, tranche)
}

/** Where the live Issues of a draft's published tasks stand against the text the draft shows for them. */
export type PublishedDrift = {
  /** Tasks whose Issue still equals the draft's title and body. */
  matching: number[]
  /** Tasks whose Issue differs, and what differs. */
  drifted: Array<{ task: number; issue: number; differs: 'title' | 'body' | 'both' }>
  /** Tasks whose Issue could not be read: not compared, so neither matching nor drifted. */
  unread: Array<{ task: number; issue: number; reason: string }>
}

/** Where one published task's review record stands against its live Issue. */
export type PublishedRecord = {
  task: number
  issue: number
  /** `unread` when the Issue, its comments or the trusted principals could not be read. */
  state: RecordState['state'] | 'unread'
  /** What changed since the record was posted, for a stale record. */
  changed: string[]
  /** Each Surface or edge change a current record accepted without review; empty unless the record is current only because of them. */
  acceptedWithoutReview: string[]
  /** Why the record could not be judged, for an unread one. */
  reason?: string
}

export type StatusWithDriftOutcome =
  | { ok: true; status: ReviewStatus & { drift: PublishedDrift; records: PublishedRecord[] } }
  | { ok: false; findings: CoordinatorFinding[] }

const normalizeLineEndings = (text: string): string => text.replace(/\r\n?/g, '\n')

/** Reads one Issue's live title and body; throws when it cannot be read. */
export type IssueTextReader = (issue: number) => Promise<{ title: string; body: string }>

const readLiveIssueText: IssueTextReader = realPlannerForge.readIssue

/**
 * Compares each task of the draft that has an Issue number with the title and
 * body the draft shows for it (line endings normalized; labels are not
 * compared). Reads the forge only; writes nothing.
 */
export async function publishedIssueDrift(
  draft: PlanDraft,
  read: IssueTextReader = readLiveIssueText
): Promise<PublishedDrift> {
  const drift: PublishedDrift = { matching: [], drifted: [], unread: [] }
  for (const task of [...draft.tasks].sort((a, b) => a.number - b.number)) {
    if (task.issue === null) continue
    const expected = publishedIssueOf(draft, task)
    let live: { title: string; body: string }
    try {
      live = await read(task.issue)
    } catch (err) {
      drift.unread.push({
        task: task.number,
        issue: task.issue,
        reason: err instanceof Error ? err.message : String(err)
      })
      continue
    }
    const titleDiffers = normalizeLineEndings(live.title) !== normalizeLineEndings(expected.title)
    const bodyDiffers = normalizeLineEndings(live.body) !== normalizeLineEndings(expected.body)
    if (!titleDiffers && !bodyDiffers) drift.matching.push(task.number)
    else {
      const differs = titleDiffers && bodyDiffers ? 'both' : titleDiffers ? 'title' : 'body'
      drift.drifted.push({ task: task.number, issue: task.issue, differs })
    }
  }
  return drift
}

/** What reading a published task's review record needs from the forge. */
export type RecordReaders = Pick<PlannerForge, 'readIssue' | 'readComments' | 'principals'> & {
  /** The review question version now in force. */
  questionVersion: string
}

const realRecordReaders: RecordReaders = {
  readIssue: realPlannerForge.readIssue,
  readComments: realPlannerForge.readComments,
  principals: realPlannerForge.principals,
  questionVersion: PLAN_REVIEW_QUESTION_VERSION
}

/**
 * Whether the review record on each published task's live Issue is current,
 * stale or missing: the Issue's comments, its live text and the live text of
 * the related tasks the record names are read from the forge, and nothing is
 * written. A task whose Issue, comments or the trusted principals cannot be
 * read is reported unread, never as current.
 */
export async function publishedRecords(
  draft: PlanDraft,
  readers: RecordReaders = realRecordReaders
): Promise<PublishedRecord[]> {
  const out: PublishedRecord[] = []
  let principals: string[] | Error
  try {
    principals = readers.principals()
  } catch (err) {
    principals = err instanceof Error ? err : new Error(String(err))
  }
  const texts = new Map<number, IssueText>()
  const textOf = async (issue: number): Promise<IssueText> => {
    const known = texts.get(issue)
    if (known !== undefined) return known
    const text = issueTextOf(await readers.readIssue(issue))
    texts.set(issue, text)
    return text
  }
  for (const task of [...draft.tasks].sort((a, b) => a.number - b.number)) {
    if (task.issue === null) continue
    const issue = task.issue
    if (principals instanceof Error) {
      out.push({
        task: task.number,
        issue,
        state: 'unread',
        changed: [],
        acceptedWithoutReview: [],
        reason: principals.message
      })
      continue
    }
    try {
      const comments = await readers.readComments(issue)
      const live = await textOf(issue)
      const related = new Map<number, IssueText>()
      for (const r of newestPlanReviewRecord(comments, principals)?.related ?? []) {
        try {
          related.set(r.issue, await textOf(r.issue))
        } catch {
          // left out: the reader names it as a related task it could not compare
        }
      }
      const state = judgePlanReviewRecord({
        comments,
        principals,
        live,
        related,
        questionVersion: readers.questionVersion
      })
      out.push({
        task: task.number,
        issue,
        state: state.state,
        changed: state.state === 'stale' ? state.changed.map(describeRecordChange) : [],
        acceptedWithoutReview: state.state === 'current' ? (state.accepted ?? []).map(describeAcceptedChange) : []
      })
    } catch (err) {
      out.push({
        task: task.number,
        issue,
        state: 'unread',
        changed: [],
        acceptedWithoutReview: [],
        reason: errorText(err)
      })
    }
  }
  return out
}

/** The stored review status, with the drift of the draft's published tasks and the state of each one's review record. */
export async function readStoredPlanReviewStatusWithDrift(
  tranche: string,
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'> = realCoordinatorDeps(),
  read: IssueTextReader = readLiveIssueText,
  readers: RecordReaders = realRecordReaders
): Promise<StatusWithDriftOutcome> {
  const outcome = readStoredPlanReviewStatus(tranche, deps)
  if (!outcome.ok) return outcome
  const draft = deps.readDraft(tranche)
  const drift: PublishedDrift =
    draft === null ? { matching: [], drifted: [], unread: [] } : await publishedIssueDrift(draft, read)
  const records = draft === null ? [] : await publishedRecords(draft, readers)
  return { ok: true, status: { ...outcome.status, drift, records } }
}

/** Records the Principal's decision once review has stopped. */
export function decideStoredPlanReview(
  input: { tranche: string; fingerprint: string; choice: DecisionChoice },
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'> = realCoordinatorDeps()
): DecideOutcome {
  if (!isSlug(input.tranche)) return notSlug(input.tranche)
  return decidePlanReview(deps, input)
}

/** What a step that rests on the configuration's approval is judged by, whoever calls it. */
export type ConfigurationGate = {
  /** The default branch's configuration; throws when it cannot be read. */
  loadTrustAnchor: () => VinayaConfig | null
  readActor: () => Promise<string | null>
  principals: () => string[]
  env: NodeJS.ProcessEnv
  /** A folder of the repository whose personal file may hold the approval back; the working folder when absent. */
  personalFolder?: string
}

/** The gate as the tools use it; `fetch` reads the default branch's configuration file, the code host's by default. */
export const configurationGate = (fetch?: () => string): ConfigurationGate => ({
  loadTrustAnchor: () => loadTrustAnchorConfigStrict(fetch),
  readActor: () => readForgeLogin(),
  principals: () => resolveTrustedPrincipals(),
  env: process.env
})

const realConfigurationGate = configurationGate()

/** Why the configuration's approval does not count here, or `null` when the key, the login and the session allow it. */
async function configurationHeldBack(gate: ConfigurationGate): Promise<string | null> {
  const key = readPlanAutoApprove(gate.loadTrustAnchor, gate.personalFolder)
  if (key.unread !== null) {
    return `the default branch's configuration could not be read, so \`planning.autoApprove\` counts as off: ${key.unread}`
  }
  if (key.personal !== undefined) return key.personal
  if (!key.on) return "`planning.autoApprove` is not on in the default branch's configuration"
  try {
    refuseDispatchedSession(gate.env)
    await refuseUnlessPrincipalLogin(gate, 'a plan')
  } catch (error) {
    return errorText(error)
  }
  return null
}

/**
 * Records the approval of the reviewed draft's current fingerprint: the Principal's, or with `by` the
 * configuration's, which the key, the login and the session must allow here.
 */
export async function approveStoredPlanReview(
  input: { tranche: string; fingerprint: string; by?: 'configuration' },
  deps: Pick<CoordinatorDeps, 'runtimeDir' | 'readDraft' | 'roundLimit'> = realCoordinatorDeps(),
  gate: ConfigurationGate = realConfigurationGate
): Promise<ApproveOutcome> {
  if (!isSlug(input.tranche)) return notSlug(input.tranche)
  const held = input.by === 'configuration' ? await configurationHeldBack(gate) : null
  if (held !== null) {
    return {
      ok: false,
      findings: [
        {
          check: 'plan-review',
          message: `the configuration cannot approve this plan here: ${held}`,
          recovery: 'Show the Principal the reviewed plan and record their approval with `plan_approve`.'
        }
      ]
    }
  }
  return approvePlanReview(deps, input)
}
