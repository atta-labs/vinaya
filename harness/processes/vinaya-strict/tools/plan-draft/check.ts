/**
 * A plan draft checked as one thing.
 *
 * The Issue write gate grades one body at a time. A plan is more than its
 * bodies: whether two tasks collide, whether an edge names a task that exists,
 * whether the edges close into a cycle, whether a deferred fact has a producer
 * the task depends on, and whether every item of the agreed scope is delivered
 * once — none of that is visible from one body. `checkDraft` runs the full
 * write gate on every task exactly as publication would, with the draft's
 * other tasks standing in as each other's siblings, and adds the findings that
 * only the whole plan has.
 *
 * Tasks of the draft are named by tranche task number and published Issues by
 * `#<n>`; the two are kept apart throughout, because the gate's own edge
 * comparison reads task 5 and Issue #5 as one. Among the draft's own tasks the
 * comparisons here use keys of their own; against published tasks, a published
 * Issue answers to a bare number only when the task names it with `#<n>`.
 *
 * Open published tasks of the tranche and open pull requests are still read
 * from the forge, as at publication, so a plan colliding with work in flight is
 * found before it is published. From that same read the check proposes the
 * `Conflicts-with` list of a task whose list is out of date; it changes no
 * draft.
 */

import { execFileSync } from 'node:child_process'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import { labelExists } from '@harness/kernel/gates/ring2-audits/ensure-label'
import { listTrackedFiles, readFileAtRevision } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import {
  type CollisionPeers,
  captureRefusal,
  collectTaskIssueErrors,
  type FetchCollisionPeersResult,
  fetchCollisionPeers,
  makeCheckError,
  type MilestoneSource,
  pinnedFilesOf,
  runIssueChecks,
  type TaskIssueValidationDeps,
  validateRenderedBriefForIssue
} from '@harness/workflow/tools/task-contract/forge/forge-write.js'
import {
  LABEL_NAMESPACE,
  trancheLabel,
  trancheSlugLengthError
} from '@harness/workflow/tools/task-contract/forge/labels'
import {
  classifyEdge,
  extractSection,
  parseRationaleDeps,
  readOpeningDeclaration,
  SECTION_HEADER,
  splitSlugQualifiedEdge
} from '@harness/workflow/tools/task-contract/forge/parse-rationale-deps'
import {
  checkFileCollisions,
  checkPremisesHold,
  isVibeSingleIssue,
  objectivesWithoutDataSources,
  parseIssuePremises
} from '@harness/workflow/tools/task-contract/issue-validation'
import { loadConfig, resolveCollisionThreshold } from '@harness/workflow/integration/config/compose'
import {
  type DraftEdges,
  type DraftTask,
  draftFingerprint,
  type PlanDraft,
  renderTaskList,
  resolveDraftEdges
} from './draft'
import { headFinding, inStagedRevision, publishedIssueOf } from './preview'

export const CHECK_DRAFT_EDGES = 'plan-draft-edges'
export const CHECK_DRAFT_COLLISION = 'plan-draft-collision'
export const CHECK_DRAFT_CYCLE = 'plan-draft-cycle'
export const CHECK_DRAFT_DEFERRED = 'plan-draft-deferred-fact'
export const CHECK_DRAFT_SCOPE = 'plan-draft-scope'
export const CHECK_DRAFT_DATA_SOURCES = 'plan-draft-data-sources'
export const CHECK_DRAFT_LABEL = 'plan-draft-label'
export const CHECK_DRAFT_CONFLICT_LIST = 'plan-draft-conflict-list'

const RETRY = 'plan_draft_check'

export type TaskFindings = { task: number; findings: CheckError[] }

export type DraftCheckReport = {
  fingerprint: string
  /** The write gate's findings for each task, as publication would give them. */
  tasks: TaskFindings[]
  /** Findings only the whole plan has: collisions, edges, cycles, deferred facts, proposed conflict lists. */
  cross: CheckError[]
  /** Findings about how the agreed scope is assigned. */
  coverage: CheckError[]
  /** `true` when any finding is an error — a warning never blocks. */
  blocking: boolean
}

export type DraftCheckDeps = {
  /** Gate groups to replace — a test supplies the ones that need live state. */
  gate?: Partial<TaskIssueValidationDeps>
  /** The open task Issues and pull requests compared against; defaults to the gate's read. */
  readPeers?: (
    allTrackedFiles: string[],
    retryCommand: string
  ) => FetchCollisionPeersResult | Promise<FetchCollisionPeersResult>
  /** Whether a label exists in this repository. Throws if the read fails. */
  readLabel?: (name: string) => boolean
  /** The `gh` command the Issues named `#<n>` are read with; throws as `gh` fails. Defaults to `gh` in `cwd`. */
  issueCommand?: (args: string[]) => string
  /** Where a task's Milestone comes from; `null` reads none, so the bare task-number edge check has no Milestone to read. Defaults to the label-driven lookup publication uses. */
  milestoneSource?: MilestoneSource | null
  /** The checkout the revision is read from; defaults to the working directory. */
  cwd?: string
}

const blocks = (e: CheckError): boolean => e.severity !== 'warning'

type Gh = (args: string[]) => string

const commandIn =
  (cwd: string): Gh =>
  (args) =>
    execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })

/** The repository of the checkout `gh` runs in, with the host it is on. */
function repositoryTarget(gh: Gh): { repo: string; host: string } {
  const view = JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner,url'])) as { nameWithOwner: string; url: string }
  return { repo: view.nameWithOwner, host: new URL(view.url).hostname }
}

const failureText = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown } | null)?.stderr
  if (typeof stderr === 'string' && stderr.trim() !== '') return stderr.trim()
  return error instanceof Error ? error.message : String(error)
}

// --- numbers that are no Issue ------------------------------------------------------

/**
 * The numbers the code host answered are no Issue: a mistyped edge, or the number of a pull request. The one reader
 * of that answer. Any other failure names none.
 */
export function numbersThatAreNoIssue(error: unknown): number[] {
  const message = error instanceof Error ? error.message : String(error)
  const named = [...message.matchAll(/Could not resolve to an Issue with the number of (\d+)/g)]
  return [...new Set(named.map((m) => Number(m[1])))]
}

/** The largest number the code host's query takes; a larger one is no Issue of any repository. */
const LARGEST_NUMBER = 2_147_483_647

export type IssueReading = {
  /** The title of each asked number that is an Issue. */
  titles: Map<number, string>
  /** The asked numbers the code host answered are no Issue. */
  missing: number[]
  /** Why the other asked numbers got no answer; `null` when every number has one. */
  failure: string | null
}

/**
 * Ask the code host, in one request, for the Issue of each number. It asks for the Issue itself: `gh issue view`
 * answers for a pull request too and cannot tell the two apart.
 */
export async function readIssueTitles(
  numbers: readonly number[],
  gh: (args: string[]) => string | Promise<string>,
  target: { owner: string; repo: string; host?: string }
): Promise<IssueReading> {
  const titles = new Map<number, string>()
  const asked = numbers.filter((n) => n > 0 && n <= LARGEST_NUMBER)
  const tooLarge = numbers.filter((n) => !asked.includes(n))
  if (asked.length === 0) return { titles, missing: tooLarge, failure: null }
  const fields = asked.map((n, i) => `i${i}: issue(number: ${n}) { title }`).join(' ')
  let output = ''
  let failed: unknown = null
  try {
    output = await gh([
      'api',
      'graphql',
      ...(target.host ? ['--hostname', target.host] : []),
      '-f',
      `query=query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields} } }`,
      '-f',
      `owner=${target.owner}`,
      '-f',
      `repo=${target.repo}`
    ])
  } catch (error) {
    // `gh` fails on any error in the answer and still prints it: the other numbers' Issues are in it.
    failed = error
    const stdout = (error as { stdout?: unknown }).stdout
    output = typeof stdout === 'string' ? stdout : ''
  }
  try {
    const parsed = JSON.parse(output) as { data?: { repository?: Record<string, { title?: string } | null> } }
    asked.forEach((n, i) => {
      const title = parsed.data?.repository?.[`i${i}`]?.title
      if (title !== undefined) titles.set(n, title)
    })
  } catch {
    // No readable answer: every number not named below stays unread.
  }
  const named = numbersThatAreNoIssue(failed ?? output).filter((n) => asked.includes(n))
  const unread = asked.filter((n) => !titles.has(n) && !named.includes(n))
  const failure = unread.length === 0 ? null : failed === null ? 'the answer held no Issue' : failureText(failed)
  return { titles, missing: [...tooLarge, ...named], failure }
}

/**
 * The `#<n>` edges of the draft checked against the repository: a number that is no Issue is refused, and an Issue
 * that is no task of the draft while the draft holds a task of that number is a warning. The draft's own published
 * tasks are Issues already and are not asked for. A draft with no other `#<n>` edge asks nothing.
 */
async function issueEdgeFindings(draft: PlanDraft, edges: readonly DraftEdges[], gh: Gh): Promise<CheckError[]> {
  const planTasks = [...draft.tasks, ...(draft.closedTasks ?? [])]
  const own = new Set(planTasks.flatMap((t) => (t.issue === null ? [] : [t.issue])))
  const held = new Set(planTasks.map((t) => t.number))
  const named = edges.flatMap((e) =>
    (
      [
        ['Depends-on', e.dependsOnIssues],
        ['Conflicts-with', e.conflictsWithIssues]
      ] as const
    ).flatMap(([field, issues]) =>
      [...new Set(issues)].filter((n) => !own.has(n)).map((n) => ({ task: e.task, field, n }))
    )
  )
  if (named.length === 0) return []
  const numbers = [...new Set(named.map(({ n }) => n))].sort((a, b) => a - b)
  let reading: IssueReading
  try {
    const { repo, host } = repositoryTarget(gh)
    const [owner = '', name = ''] = repo.split('/')
    reading = await readIssueTitles(numbers, gh, { owner, repo: name, host })
  } catch (error) {
    reading = { titles: new Map(), missing: [], failure: failureText(error) }
  }
  const out: CheckError[] = []
  for (const { task, field, n } of named) {
    const title = reading.titles.get(n)
    if (reading.missing.includes(n)) {
      out.push(
        makeCheckError(
          CHECK_DRAFT_EDGES,
          `${label(task)} names #${n} in \`${field}\`, and the repository has no Issue #${n}.`,
          held.has(n)
            ? `Write the bare number \`${n}\` in \`${field}\` to name task ${n} of the draft; then submit the draft again.`
            : `Write the number of an existing Issue in \`${field}\`, or remove the edge; then submit the draft again.`
        )
      )
    } else if (title !== undefined && held.has(n)) {
      out.push(
        makeCheckError(
          CHECK_DRAFT_EDGES,
          `${label(task)} names #${n} in \`${field}\`: that is Issue #${n}, "${title}", not task ${n} of the draft, which the bare number \`${n}\` names.`,
          `If you mean task ${n} of the draft, write the bare number \`${n}\`; if you mean the Issue, no action is required.`,
          'warning'
        )
      )
    }
  }
  const unread = numbers.filter((n) => !reading.titles.has(n) && !reading.missing.includes(n))
  if (unread.length > 0) {
    out.push(
      makeCheckError(
        CHECK_DRAFT_EDGES,
        `the read of ${unread.map((n) => `#${n}`).join(', ')} from the code host failed, so whether each is an Issue is not known: ${reading.failure}`,
        'Make sure the code host can be read, then submit the draft again.'
      )
    )
  }
  return out
}

/** Resolve the repository in the publishing checkout. The staged clone only carries origin. */
function repositoryLabelReader(cwd: string): (name: string) => boolean {
  const gh = commandIn(cwd)
  let target: { repo: string; host: string } | undefined
  let canListLabels = false
  return (name) => {
    target ??= repositoryTarget(gh)
    const { repo, host } = target
    const exists = labelExists(repo, name, (args) => gh([...args, '--hostname', host]))
    if (!exists && !canListLabels) {
      // A 404 can conceal the repository or insufficient access to its labels.
      gh(['api', `repos/${repo}/labels?per_page=1`, '--hostname', host])
      canListLabels = true
    }
    return exists
  }
}

/** Cache label reads for one check, including reads of suggested names. */
function labelReader(read: NonNullable<DraftCheckDeps['readLabel']>): (name: string) => boolean {
  const cache = new Map<string, boolean>()
  return (name) => {
    const known = cache.get(name)
    if (known !== undefined) return known
    try {
      const exists = read(name)
      cache.set(name, exists)
      return exists
    } catch (error) {
      const reason =
        (error as { stderr?: string } | null)?.stderr?.trim() ||
        (error instanceof Error ? error.message : String(error))
      throw new Error(`Could not read repository label \`${name}\`: ${reason}`)
    }
  }
}

function labelFindings(task: DraftTask, own: string | null, exists: (name: string) => boolean): CheckError[] {
  if (task.issue !== null) return []
  const findings: CheckError[] = []
  for (const name of new Set(task.labels)) {
    if (name === own || exists(name)) continue
    const prefixed = `${LABEL_NAMESPACE}${name}`
    const suggestion =
      !name.startsWith(LABEL_NAMESPACE) && exists(prefixed) ? ` The repository has \`${prefixed}\`.` : ''
    findings.push(
      makeCheckError(
        CHECK_DRAFT_LABEL,
        `${label(task.number)} uses label \`${name}\`, which does not exist in the repository.${suggestion}`,
        'Use a label that exists in the repository or remove the label, then submit the draft again.'
      )
    )
  }
  return findings
}

/** A plan's name becomes a label at publication; a draft of one single Issue puts no plan label on it. */
function planNameFindings(draft: PlanDraft): CheckError[] {
  if (draft.singleIssue === true) return []
  const tooLong = trancheSlugLengthError(draft.tranche)
  if (tooLong === null) return []
  return [makeCheckError(CHECK_DRAFT_LABEL, tooLong, 'Give the plan a shorter name, then submit the draft again.')]
}

// --- edges and cycles ------------------------------------------------------------

const label = (n: number): string => `task ${n}`

function edgeFindings(edges: readonly DraftEdges[]): CheckError[] {
  const out: CheckError[] = []
  for (const e of edges) {
    for (const [field, named] of [
      ['Depends-on', e.dependsOnTasks],
      ['Conflicts-with', e.conflictsWithTasks]
    ] as const) {
      for (const n of new Set(named)) {
        if (n === e.task) {
          out.push(
            makeCheckError(
              CHECK_DRAFT_EDGES,
              `${label(e.task)} names its own task number in \`${field}\`.`,
              `Remove ${label(e.task)} from \`${field}\`, or name the task it really ${field === 'Depends-on' ? 'waits on' : 'collides with'}; then submit the draft again.`
            )
          )
          continue
        }
        if (!e.unknownTasks.includes(n)) continue
        out.push(
          makeCheckError(
            CHECK_DRAFT_EDGES,
            `${label(e.task)} names task ${n} in \`${field}\`, which the draft does not hold.`,
            `Write \`${field}: #<n>\` for a published Issue, or name a task number the draft holds, or add task ${n} to the draft; then submit the draft again.`
          )
        )
      }
    }
  }
  return out
}

/** One closed path per cyclic dependency component, in linear graph traversal time. */
export function cycleFindings<Id extends string | number>(
  edges: readonly { task: Id; dependsOnTasks: readonly Id[] }[],
  plan = 'draft',
  taskLabel: (id: Id) => string = (id) => `task ${id}`
): CheckError[] {
  const next = new Map(edges.map(({ task, dependsOnTasks }) => [task, dependsOnTasks]))
  const previous = new Map<Id, Id[]>(edges.map(({ task }) => [task, []]))
  for (const [task, targets] of next) {
    for (const target of targets) previous.get(target)?.push(task)
  }

  const visited = new Set<Id>()
  const finished: Id[] = []
  const stack: { id: Id; targets: Iterator<Id> }[] = []
  const enter = (id: Id) => {
    visited.add(id)
    stack.push({ id, targets: (next.get(id) ?? [])[Symbol.iterator]() })
  }
  for (const task of next.keys()) {
    if (visited.has(task)) continue
    enter(task)
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      if (!frame) break
      const target = frame.targets.next()
      if (target.done) {
        finished.push(frame.id)
        stack.pop()
      } else if (next.has(target.value) && !visited.has(target.value)) {
        enter(target.value)
      }
    }
  }

  // Walk reverse edges in finishing order to isolate each strongly connected
  // component. The reverse tree then provides a path back to its root.
  const assigned = new Set<Id>()
  const out: CheckError[] = []
  for (const root of finished.reverse()) {
    if (assigned.has(root)) continue
    const towardRoot = new Map<Id, Id>()
    const component = [root]
    assigned.add(root)
    for (const task of component) {
      for (const predecessor of previous.get(task) ?? []) {
        if (assigned.has(predecessor)) continue
        assigned.add(predecessor)
        towardRoot.set(predecessor, task)
        component.push(predecessor)
      }
    }
    let target = next.get(root)?.find((id) => id === root || towardRoot.has(id))
    if (target === undefined) continue
    const loop = [root]
    while (target !== undefined && target !== root) {
      loop.push(target)
      target = towardRoot.get(target)
    }
    loop.push(root)
    const loopMembers = new Set(loop)
    const others = component.filter((id) => !loopMembers.has(id)).map(taskLabel)
    const context = others.length > 0 ? ` The same cyclic component also contains ${others.join(', ')}.` : ''
    out.push(
      makeCheckError(
        CHECK_DRAFT_CYCLE,
        `the ${plan}'s \`Depends-on\` edges form a cycle: ${loop.map(taskLabel).join(' → ')}. No task in it can start first.${context}`,
        `Remove cyclic \`Depends-on\` edges, or merge the tasks they join, then submit the ${plan} again.`
      )
    )
  }
  return out
}

// --- deferred facts --------------------------------------------------------------

function deferredFindings(draft: PlanDraft, edges: readonly DraftEdges[]): CheckError[] {
  const held = new Set(draft.tasks.map((t) => t.number))
  const closed = new Set((draft.closedTasks ?? []).map((c) => c.number))
  const out: CheckError[] = []
  for (const task of draft.tasks) {
    const parsed = parseIssuePremises(task.body)
    if (!parsed.ok) continue
    const mine = edges.find((e) => e.task === task.number)
    for (const premise of parsed.value) {
      if (premise.afterTask === null) continue
      if (!held.has(premise.afterTask) && !closed.has(premise.afterTask)) {
        out.push(
          makeCheckError(
            CHECK_DRAFT_DEFERRED,
            `${label(task.number)} defers a premise to task ${premise.afterTask} (\`${premise.line}\`), which the draft does not hold, so nothing will ever make it true.`,
            'Name the task that produces the fact in `after task <n>:`, or write the premise without the deferral if it already holds.'
          )
        )
      } else if (closed.has(premise.afterTask) && !mine?.dependsOnTasks.includes(premise.afterTask)) {
        out.push(
          makeCheckError(
            CHECK_DRAFT_DEFERRED,
            `${label(task.number)} defers a premise to task ${premise.afterTask} (\`${premise.line}\`), but does not declare \`Depends-on: ${premise.afterTask}\` — the task that produces a fact is a dependency, not a note.`,
            `Add \`Depends-on: ${premise.afterTask}\` to ${label(task.number)}'s Dependency rationale, then submit the draft again.`
          )
        )
      } else if (closed.has(premise.afterTask)) {
        // A closed Issue does not prove the fact shipped: the premise is checked as a present fact at the captured revision.
        const refused = checkPremisesHold([{ premise, index: 0 }], (path) => readFileAtRevision(draft.revision, path))
        for (const m of refused) {
          out.push(
            makeCheckError(
              CHECK_DRAFT_DEFERRED,
              `${label(task.number)} defers a premise to task ${premise.afterTask}, which is closed, but the premise does not hold at the draft's revision (\`${premise.line}\`): ${m}`,
              'Correct the premise, or name the open task that produces the fact in `after task <n>:`, then submit the draft again.'
            )
          )
        }
      } else if (!mine?.dependsOnTasks.includes(premise.afterTask)) {
        out.push(
          makeCheckError(
            CHECK_DRAFT_DEFERRED,
            `${label(task.number)} defers a premise to task ${premise.afterTask} (\`${premise.line}\`), but does not declare \`Depends-on: ${premise.afterTask}\` — the task that produces a fact is a dependency, not a note.`,
            `Add \`Depends-on: ${premise.afterTask}\` to ${label(task.number)}'s Dependency rationale, then submit the draft again.`
          )
        )
      }
    }
  }
  return out
}

// --- data sources ------------------------------------------------------------------

/**
 * A draft task with no Issue number is a new task: its Data sources field must
 * be written, with an entry for every objective. A task that already has an
 * Issue number is published work and is not asked for it. A light vibe record
 * (by the labels the published Issue would carry: vibe, no tranche) carries
 * only the Boundary as rationale and is not asked for it either.
 */
function dataSourcesFindings(task: DraftTask, labels: string[]): CheckError[] {
  if (task.issue !== null || isVibeSingleIssue(labels)) return []
  const { fieldPresent, missing } = objectivesWithoutDataSources(task.body)
  if (!fieldPresent) {
    return [
      makeCheckError(
        CHECK_DRAFT_DATA_SOURCES,
        `${label(task.number)} has no Data sources field; a new task names, for each objective, where its input data is read and written.`,
        'Add a `**Data sources** — O1: reads `<file>`; writes `<file>`.` field with one entry per objective, then submit the draft again.'
      )
    ]
  }
  return missing.map((id) =>
    makeCheckError(
      CHECK_DRAFT_DATA_SOURCES,
      `${label(task.number)}'s Data sources field has no entry for objective ${id}.`,
      `Add an \`${id}:\` entry naming, in backticks, each file where ${id}'s input is read and written, then submit the draft again.`
    )
  )
}

// --- collisions between the draft's own tasks --------------------------------------

/** A key for a task of this draft that no published Issue number can equal. */
const key = (n: number): string => `task:${n}`

/**
 * Every pair of the draft's tasks, graded by the one collision rule the write
 * gate and the coherence sweep also apply: the number of pinned files the two
 * share against the collision threshold. Overlapping `## Surface` folders
 * alone never make a pair collide.
 */
function collisionFindings(draft: PlanDraft, edges: readonly DraftEdges[], tracked: string[]): CheckError[] {
  const threshold = resolveCollisionThreshold(loadConfig())
  const facts = draft.tasks.map((t) => {
    const e = edges.find((x) => x.task === t.number)
    return {
      number: t.number,
      files: pinnedFilesOf(t.body, tracked),
      conflictsWith: (e?.conflictsWithTasks ?? []).map(key)
    }
  })
  const out: CheckError[] = []
  for (const a of facts) {
    const later = facts.filter((b) => b.number > a.number)
    const result = checkFileCollisions(
      { ref: key(a.number), files: a.files, conflictsWith: a.conflictsWith },
      later.map((b) => ({
        ref: key(b.number),
        label: label(b.number),
        files: b.files,
        conflictsWith: b.conflictsWith
      })),
      threshold
    )
    const fix = `Declare \`Conflicts-with\` between the two tasks (one side is enough), or split the work so they share fewer than ${threshold} files, then submit the draft again.`
    for (const m of result.refusals) {
      out.push(makeCheckError(CHECK_DRAFT_COLLISION, `${label(a.number)}: ${m}`, fix))
    }
    for (const m of result.warnings) {
      out.push(
        makeCheckError(
          CHECK_DRAFT_COLLISION,
          `${label(a.number)}: ${m}`,
          'No action required — the two tasks run in parallel.',
          'warning'
        )
      )
    }
  }
  return out
}

// --- the conflict list proposed --------------------------------------------------

/** The line of `body` that declares the task's edges, rewritten to declare `list` as its `Conflicts-with`. */
function lineDeclaring(body: string, list: readonly string[]): string {
  const span = `\`Conflicts-with: ${list.length === 0 ? '—' : list.join(', ')}\``
  const text = body.replace(/\r\n?/g, '\n')
  const header = SECTION_HEADER.exec(text)
  if (header === null) return `**Dependency rationale** — ${span}`
  const section = extractSection(text)
  const { spans, end, contentStart } = readOpeningDeclaration(section)
  const declared = spans.find((s) => s.field === 'conflictsWith')
  const [from, to, before, after] =
    declared !== undefined
      ? [declared.start, declared.end, '', '']
      : spans.length > 0
        ? [end, end, '; ', '']
        : [contentStart, contentStart, '', '. ']
  const offset = header.index + header[0].length
  const next = text.slice(0, offset + from) + before + span + after + text.slice(offset + to)
  const at = offset + from + before.length
  const lineEnd = next.indexOf('\n', at)
  return next.slice(next.lastIndexOf('\n', at) + 1, lineEnd === -1 ? next.length : lineEnd)
}

/**
 * The `Conflicts-with` list `task` should declare, as a finding that never
 * blocks, or `null` when its list is right. `seen` is what the write gate's own
 * peer read gave for this task. An open Issue or pull request the collision
 * rule refuses is added by its Issue number. A declared `#<n>` is dropped only
 * when both listings were read whole and neither shows it open; a task number
 * and an edge naming a tranche stay.
 */
function conflictListFinding(
  draft: PlanDraft,
  task: DraftTask,
  seen: CollisionPeers,
  tracked: string[]
): CheckError | null {
  const declared = parseRationaleDeps(task.body).conflictsWith
  const refused = seen.peers.filter(
    (peer) =>
      checkFileCollisions(
        {
          ref: task.issue === null ? '' : String(task.issue),
          files: pinnedFilesOf(task.body, tracked),
          conflictsWith: declared,
          ...(draft.singleIssue === true ? {} : { tranche: draft.tranche, taskId: String(task.number) })
        },
        [peer],
        resolveCollisionThreshold(loadConfig())
      ).refusals.length > 0
  )
  // A pull request that closes no Issue has no number this field can name.
  const added = [...new Set(refused.flatMap((p) => /^(?:issue:)?(\d+)$/.exec(p.ref)?.[1] ?? []))]
    .map(Number)
    .sort((a, b) => a - b)
    .map((n) => `#${n}`)

  const open = seen.capHit === false && seen.issueCapHit === false ? seen.open : undefined
  const closed = declared.filter((edge) => {
    const ref = classifyEdge(edge)
    return open !== undefined && ref?.kind === 'issue' && !open.includes(ref.number)
  })
  if (added.length === 0 && closed.length === 0) return null

  // A bare id written after a slug-qualified one inherits its slug, so the qualified ones go last.
  const kept = declared.filter((edge) => !closed.includes(edge))
  const qualified = kept.filter((edge) => splitSlugQualifiedEdge(edge) !== null)
  const list = [...kept.filter((edge) => !qualified.includes(edge)), ...added, ...qualified]
  const reasons = [
    ...(added.length === 0 ? [] : [`adds ${added.join(', ')}, open and at or above the collision threshold`]),
    ...(closed.length === 0 ? [] : [`drops ${closed.join(', ')}, no longer open`])
  ]
  return makeCheckError(
    CHECK_DRAFT_CONFLICT_LIST,
    `${label(task.number)}'s \`Conflicts-with\` list is out of date: the proposed list ${reasons.join(' and ')}. The line to write is:\n${lineDeclaring(task.body, list)}`,
    `Replace that line in ${label(task.number)}'s Dependency rationale, then submit the draft again.`,
    'warning'
  )
}

// --- agreed scope --------------------------------------------------------------------

/** One item of the agreed scope as it is written: what it is, and where it goes — which may be nowhere, or in two places. */
export type ScopeEntry = {
  item: string
  disposition?: { kind: 'delivered'; task: number } | { kind: 'left-out'; reason: string } | undefined
}

/**
 * Every item of the agreed scope is delivered by exactly one task of the draft
 * or listed as left out. An item written twice is assigned twice — to two tasks,
 * or to a task and to left out; an item with no disposition, or delivered by a
 * task the draft does not hold, is assigned to none. Each is a finding naming
 * the item. The scope is a list the draft carries; nothing here reads prose.
 */
export function checkScopeCoverage(tasks: readonly number[], scope: readonly ScopeEntry[]): CheckError[] {
  const held = new Set(tasks)
  const byItem = new Map<string, ScopeEntry[]>()
  for (const entry of scope) byItem.set(entry.item, [...(byItem.get(entry.item) ?? []), entry])
  const out: CheckError[] = []
  for (const [item, entries] of byItem) {
    const assigned = entries.filter(
      (e) => e.disposition !== undefined && (e.disposition.kind === 'left-out' || held.has(e.disposition.task))
    )
    if (assigned.length > 1) {
      const where = assigned.map((e) =>
        e.disposition?.kind === 'delivered' ? `task ${e.disposition.task}` : 'left out'
      )
      out.push(
        makeCheckError(
          CHECK_DRAFT_SCOPE,
          `scope item "${item}" is assigned ${assigned.length} times (${where.join(', ')}); each item is delivered by exactly one task or left out.`,
          `Keep one disposition for "${item}" — one delivering task, or left out with a reason — and submit the draft again.`
        )
      )
    } else if (assigned.length === 0) {
      out.push(
        makeCheckError(
          CHECK_DRAFT_SCOPE,
          `scope item "${item}" is assigned to no task and is not left out.`,
          `Assign "${item}" to the one task that delivers it, or list it as left out with a reason, then submit the draft again.`
        )
      )
    }
  }
  return out
}

// --- the published tasks the draft is compared with -----------------------------------

/**
 * Keeps a published Issue from answering to a draft task's number: the gate
 * reads task 5 and Issue #5 as one, so a published peer whose number is one
 * the task names as a bare task number — and not as `#<n>` — is renamed so
 * that edge cannot exempt it.
 */
function publishedRefFor(task: DraftTask, ownSlug: string): (ref: string) => string {
  const namedAsTask = new Set<number>()
  const namedAsIssue = new Set<number>()
  const { dependsOn, conflictsWith } = parseRationaleDeps(task.body)
  for (const edge of [...dependsOn, ...conflictsWith]) {
    const ref = classifyEdge(edge, ownSlug)
    if (ref?.kind === 'task') namedAsTask.add(ref.number)
    else if (ref !== null) namedAsIssue.add(ref.number)
  }
  return (ref) => {
    const n = /^\d+$/.test(ref) ? Number(ref) : null
    return n !== null && namedAsTask.has(n) && !namedAsIssue.has(n) ? `issue:${n}` : ref
  }
}

function gateDepsFor(
  draft: PlanDraft,
  task: DraftTask,
  deps: DraftCheckDeps,
  /** Told what the peer read gave the gate, so nothing has to read it again. */
  onPeers: (seen: CollisionPeers, tracked: string[]) => void
): TaskIssueValidationDeps {
  const rename = publishedRefFor(task, draft.tranche)
  const ownIssue = task.issue === null ? null : String(task.issue)
  const tasks = renderTaskList(draft)
  return {
    runIssueChecks,
    // A task that is already a published Issue is graded as an edit: its text in the draft is the
    // text the draft was built from, so an importer merged after publication is a warning. No
    // forge read is made for it. A task without an Issue is judged as a create.
    ...(task.issue === null ? {} : { liveBody: task.body }),
    computeRenderedBriefErrors: (input) => validateRenderedBriefForIssue({ ...input, draft: { tasks } }),
    fetchPeers: async (scope, _subject, tracked, retry) => {
      const read = await (deps.readPeers ?? ((t, r) => fetchCollisionPeers(scope, null, t, r)))(tracked, retry)
      if (!read.ok) return read
      const value = {
        ...read.value,
        peers: read.value.peers.filter((p) => p.ref !== ownIssue).map((p) => ({ ...p, ref: rename(p.ref) }))
      }
      onPeers(value, tracked)
      return { ok: true, value }
    },
    ...deps.gate
  }
}

// --- the check ---------------------------------------------------------------------------

/**
 * The deferred-fact findings the write gate gives a task, which the whole-plan
 * check restates with task numbers; only the restated ones are reported.
 */
const isDeferredToTask = (e: CheckError): boolean => /defers to task \d+/.test(e.message)

/**
 * Checks every task of `draft` as publication would, and the plan as a whole.
 * Reads the code at the draft's captured revision, never the working tree; a
 * revision the checkout lacks, or that is stale, is the only finding returned.
 */
export async function checkDraft(draft: PlanDraft, deps: DraftCheckDeps = {}): Promise<DraftCheckReport> {
  const fingerprint = draftFingerprint(draft)
  const ordered = [...draft.tasks].sort((a, b) => a.number - b.number)
  const edges = resolveDraftEdges(draft)
  const coverage = checkScopeCoverage(
    draft.tasks.map((t) => t.number),
    draft.scope
  )
  const milestoneSource: MilestoneSource | undefined =
    deps.milestoneSource === undefined ? { kind: 'create', ghArgs: [] } : (deps.milestoneSource ?? undefined)

  const cwd = deps.cwd ?? process.cwd()
  const exists = labelReader(deps.readLabel ?? repositoryLabelReader(cwd))
  const staged = await inStagedRevision(
    draft.revision,
    async () => {
      const tasks: TaskFindings[] = []
      const proposals: CheckError[] = []
      const own = draft.singleIssue === true ? null : trancheLabel(draft.tranche)
      for (const task of ordered) {
        const labels = labelFindings(task, own, exists)
        const issue = publishedIssueOf(draft, task)
        const collected = await captureRefusal(() =>
          collectTaskIssueErrors(
            issue.body,
            issue.title,
            issue.labels,
            RETRY,
            null,
            milestoneSource,
            gateDepsFor(draft, task, deps, (seen, tracked) => {
              const proposal = conflictListFinding(draft, task, seen, tracked)
              if (proposal !== null) proposals.push(proposal)
            })
          )
        )
        const found = collected.ok ? collected.value.errors : collected.errors
        tasks.push({
          task: task.number,
          findings: [
            ...found.filter((e) => !isDeferredToTask(e)),
            ...dataSourcesFindings(task, issue.labels),
            ...labels
          ]
        })
      }
      const cross = [
        ...edgeFindings(edges),
        ...cycleFindings(edges),
        ...deferredFindings(draft, edges),
        ...collisionFindings(draft, edges, listTrackedFiles()),
        ...proposals
      ]
      return { tasks, cross }
    },
    cwd
  )

  if (!staged.ok) {
    return { fingerprint, tasks: [], cross: [staged.finding], coverage, blocking: true }
  }
  const { tasks } = staged.value
  const missingHead = draft.head === undefined ? null : headFinding(draft.head, deps.cwd)
  const cross = [
    ...planNameFindings(draft),
    ...staged.value.cross,
    ...(await issueEdgeFindings(draft, edges, deps.issueCommand ?? commandIn(cwd))),
    ...(missingHead === null ? [] : [missingHead])
  ]
  const blocking = [...tasks.flatMap((t) => t.findings), ...cross, ...coverage].some(blocks)
  return { fingerprint, tasks, cross, coverage, blocking }
}
