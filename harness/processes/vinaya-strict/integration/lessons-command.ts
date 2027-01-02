/**
 * `vinaya lessons` — searches the reviews of merged pull requests for the mistakes that keep coming back, and prints the
 * lessons this computer keeps, and records a person's decision on one (`harness/processes/vinaya-strict/tools/lessons/lessons.md`).
 *
 * `find` reads the remarks, runs read-only sessions and keeps proposals and the latest counts. `list` and `show`
 * start no session. `decide` records acceptance or rejection and can draft an adoption or removal for `vinaya build`.
 * None of these commands writes to the forge or the project. The code host, folders, sessions and clock come in
 * through `LessonsDeps`.
 */
import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import { repoRootSync, runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { ghApiGetAsync } from '@harness/kernel/adapters/code-host/github/gh.js'
import { type AsyncForgeRunner, timedGhRunner } from '@harness/kernel/adapters/code-host/github/forge-read'
import { readDefaultBranchFile } from '@harness/kernel/config/loader/default-branch-copy'
import { readPullRequestConversation } from '@harness/kernel/adapters/code-host/github/pull-request-comments'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import { anchoredRegion } from '@harness/kernel/gates/checks/anchored-region'
import { extractClosesReferences } from '../checks/coherence-checks'
import { resolveTrustedPrincipals } from './config/compose'
import { REGION_PREFIXES } from '../tools/legacy-markers'
import type { PlanDraft } from '../tools/plan-draft/draft'
import { readPlanDrafts } from '../tools/plan-draft/store'
import {
  describeHostPause,
  type HostPause,
  hostPauseFolder,
  readHostPause
} from '../loops/dev-review/run-control/host-pause'
import {
  type ChangeStartReads,
  DEFAULT_CHANGES,
  engineLessonsLauncher,
  type LessonsForge,
  type LessonsLauncher,
  LESSONS_TIMEOUT_MS,
  lessonWindows,
  MIN_PULL_REQUESTS,
  readRemarks,
  type SearchOutcome,
  searchLessons
} from '../tools/lessons/find'
import {
  decideLesson,
  comparableSentence,
  keepLesson,
  keepReturnLook,
  lessonDocument,
  type Lesson,
  MAX_PROJECT_LESSONS,
  MIN_CHANGES_SINCE,
  newLessonAdoption,
  parseProjectLessons,
  PROJECT_LESSONS_FILE,
  type ProjectFileReads,
  type ProjectLesson,
  projectLessonIntroductions,
  readLesson,
  readLineAdoption,
  readLessons,
  readProjectLessonsCommits,
  readProjectLessonsFile,
  readReturnLook,
  type ReturnLook,
  waitingLessons,
  writeLessonDocument,
  writeRemovalDocument
} from '../tools/lessons/store'
import { isPrincipal } from '../tools/task-contract/waiver-label'

export type LessonsDeps = {
  forge: LessonsForge
  repoRoot: () => string
  /** The repository's runtime folder, where lessons are kept. */
  runtimeDir: () => Promise<string>
  /** The full commit id the copy of the repository is staged at. */
  commit: (repoRoot: string) => string
  /** The agent the configuration names for the project's tasks (`dispatch.agent`). */
  configuredAgent: () => 'claude' | 'codex' | undefined
  pause: (runtimeDir: string) => HostPause | null
  /** The session launcher; the real one when absent. */
  launcher?: LessonsLauncher
  now: () => Date
  timeoutMs?: number
  scratchParent?: string
  /** `LESSONS.md` and its history on the default branch. */
  projectFile: ProjectFileReads
  /** The default branch snapshot and the code host records that date the changes. */
  adoption?: ChangeStartReads & {
    snapshot: (repoRoot: string) => Promise<AdoptionSnapshot>
    checkReplacement?: (runtimeDir: string, lesson: Lesson) => Promise<boolean>
  }
  /** The repository's Git user name, or `undefined` when none is set. */
  gitUserName: (repoRoot: string) => string | undefined
  stdout: (text: string) => void
  stderr: (text: string) => void
}

type AdoptionSnapshot = {
  current: ProjectLesson[]
  merged: Map<string, number>
  adoptions?: Map<string, string>
  /** The head branch, in this repository, of the pull request that brought each line. */
  branches?: Map<string, string>
}

const USAGE = {
  find: 'usage: vinaya lessons find [--changes <number>] [--agent <claude|codex>]',
  list: 'usage: vinaya lessons list',
  show: 'usage: vinaya lessons show <id>',
  decide: 'usage: vinaya lessons decide <id> --accept|--reject|--remove --reason <text>'
} as const

const AGENT_OF = { claude: 'claude-code', codex: 'codex' } as const
type AgentFlag = keyof typeof AGENT_OF

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const shellPath = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`
const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`

// ── Printing ────────────────────────────────────────────────────────────────

const PRODUCT_TITLE = "Lessons about the product's code:"
const PAPERWORK_TITLE = "About Vinaya's own paperwork — these are not rules for the project and are not offered as one:"

const pullRequests = (lesson: Lesson): string => lesson.pullRequests.map((n) => `#${n}`).join(', ')
const checkable = (lesson: Lesson): string => (lesson.checkable ? 'yes' : 'no')

/** The lessons, those about the paperwork apart. */
export function renderLessons(lessons: readonly Lesson[]): string {
  const section = (title: string, about: Lesson['about']): string[] => {
    const held = lessons.filter((lesson) => lesson.about === about)
    if (held.length === 0) return []
    return [
      title,
      ...held.flatMap((lesson) => [
        `  ${lesson.id}  ${lesson.sentence}${lesson.state === 'proposed' ? '' : `  [${lesson.state}]`}`,
        `      pull requests: ${pullRequests(lesson)}; a program could check it: ${checkable(lesson)}`
      ]),
      ''
    ]
  }
  return [...section(PRODUCT_TITLE, 'product'), ...section(PAPERWORK_TITLE, 'paperwork')].join('\n')
}

function renderLesson(lesson: Lesson): string {
  return [
    `Lesson ${lesson.id}`,
    lesson.sentence,
    lesson.about === 'product'
      ? "About the product's code."
      : "About Vinaya's own paperwork: this is not a rule for the project and is not offered as one.",
    `Pull requests: ${pullRequests(lesson)}`,
    `A program could check it: ${checkable(lesson)}`,
    `State: ${lesson.state}`,
    ...(lesson.decision === undefined
      ? []
      : [`Decided by ${lesson.decision.name} on ${lesson.decision.date}: ${lesson.decision.reason}`]),
    `Found by ${lesson.agent} at commit ${lesson.commit} on ${lesson.date}`,
    ''
  ].join('\n')
}

function renderStanding(
  current: readonly ProjectLesson[],
  kept: readonly Lesson[],
  look: ReturnLook | null,
  adopted: (lesson: Lesson) => boolean
): string {
  if (current.length === 0) return ''
  const lines = ['Lessons in use on the default branch', '']
  for (const { id, sentence } of current) {
    const entry = look?.lessons[id]
    const checked = entry?.sentence === sentence ? entry : undefined
    const proposal = kept.find(
      (lesson) =>
        lesson.id === id &&
        lesson.about === 'product' &&
        comparableSentence(lesson.sentence) === comparableSentence(sentence) &&
        adopted(lesson)
    )
    const before = proposal?.changesRead
    const foundBefore = proposal?.beforeMatches
    const since = checked?.since
    lines.push(
      `  ${id}  ${sentence}`,
      before === undefined || foundBefore === undefined
        ? '      Before: unknown.'
        : `      Before: ${foundBefore} of ${before} changes.`
    )
    if (checked !== undefined) lines.push(`      Last look: ${look?.date}.`)
    if (since === undefined) lines.push('      Since: no count yet.')
    else if (since === null) lines.push('      Since: unknown because the lesson’s merge time could not be found.')
    else {
      lines.push(
        `      Since: ${since.returnedIn.length} of ${since.lookedAt} changes. Left out with unknown start: ${since.leftOut}.`
      )
      if (since.lookedAt < MIN_CHANGES_SINCE) lines.push('      Too early to tell.')
      else if (
        before !== undefined &&
        foundBefore !== undefined &&
        since.returnedIn.length * before >= foundBefore * since.lookedAt
      ) {
        lines.push('      The lesson is not helping.')
      }
    }
  }
  lines.push('', 'These numbers count what reviewers reported and do not prove that the lesson caused the result.', '')
  return lines.join('\n')
}

const lessonsInUse = (content: string | null): ProjectLesson[] =>
  parseProjectLessons(content ?? '').lessons.slice(0, MAX_PROJECT_LESSONS)

async function withoutReplacedChecks(
  lessons: readonly Lesson[],
  runtimeDir: string,
  deps: LessonsDeps
): Promise<Lesson[]> {
  const remaining: Lesson[] = []
  for (const lesson of lessons) {
    // A lesson never accepted has no adoption document, so no check can have replaced it.
    if (lesson.checkable && (lesson.state === 'accepted' || lesson.decision?.adoption !== undefined)) {
      try {
        if (await deps.adoption?.checkReplacement?.(runtimeDir, lesson)) continue
      } catch (error) {
        deps.stderr(`vinaya lessons: replacement unverified for ${lesson.id} — ${errorText(error)}\n`)
        remaining.push(lesson)
        continue
      }
      deps.stderr(
        `vinaya lessons: replacement unverified for ${lesson.id}. The available records do not confirm a merged check. The check must come from the \`vinaya build\` of this lesson’s document, confirmed by a Principal’s comment on its merged pull request whose first line is \`Verified lesson replacement ${lesson.id} at <merge-commit-sha>: <check-file>\`.\n`
      )
    }
    remaining.push(lesson)
  }
  return remaining
}

function nameUnreadable(paths: readonly string[], deps: LessonsDeps): void {
  for (const path of paths) deps.stderr(`vinaya lessons: a lesson file cannot be read: ${path}\n`)
}

// ── Commands ────────────────────────────────────────────────────────────────

type FindFlags = { changes: number; agent?: AgentFlag } | { error: string }

function parseFind(args: readonly string[]): FindFlags {
  let changes = DEFAULT_CHANGES
  let agent: AgentFlag | undefined
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    if (flag !== '--changes' && flag !== '--agent')
      return { error: `unknown argument ${JSON.stringify(flag)}; ${USAGE.find}` }
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value; ${USAGE.find}` }
    if (flag === '--changes') {
      if (!/^[1-9][0-9]{0,4}$/.test(value))
        return { error: `--changes ${JSON.stringify(value)} is not a number from 1 to 99999` }
      changes = Number(value)
    } else if (Object.hasOwn(AGENT_OF, value)) agent = value as AgentFlag
    else return { error: `--agent ${JSON.stringify(value)} is not one of ${Object.keys(AGENT_OF).join(', ')}` }
  }
  return { changes, ...(agent === undefined ? {} : { agent }) }
}

async function find(args: readonly string[], deps: LessonsDeps): Promise<number> {
  const flags = parseFind(args)
  if ('error' in flags) {
    deps.stderr(`vinaya lessons: ${flags.error}\n`)
    return 1
  }
  const nothing = (why: string): number => {
    deps.stderr(`vinaya lessons: ${why}\nNothing was kept.\n`)
    return 1
  }
  const runtimeDir = await deps.runtimeDir()
  const held = (): string | null => {
    const pause = deps.pause(runtimeDir)
    return pause === null ? null : describeHostPause(pause)
  }
  const paused = held()
  if (paused !== null) return nothing(`no session was started: ${paused}.`)

  const kept = readLessons(runtimeDir)
  nameUnreadable(kept.unreadable, deps)

  let read: Awaited<ReturnType<typeof readRemarks>>
  try {
    read = await readRemarks(deps.forge, flags.changes)
  } catch (error) {
    return nothing(`the reviews could not be read from the code host — ${errorText(error)}`)
  }
  const reviewed = new Set(read.remarks.map((remark) => remark.pullRequest)).size
  const repoRoot = deps.repoRoot()
  const adoption = deps.adoption
  let standing: Awaited<ReturnType<typeof lessonWindows>> = []
  if (adoption !== undefined) {
    try {
      const { current, merged } = await adoption.snapshot(repoRoot)
      standing = await lessonWindows(current, merged, read.numbers, read.principals, adoption)
    } catch (error) {
      return nothing(`the lessons in use could not be read — ${errorText(error)}`)
    }
  }
  if (reviewed < MIN_PULL_REQUESTS && standing.length === 0) {
    return nothing(
      `too few reviews: ${counted(read.pullRequests, 'merged pull request')} read, and ${reviewed} of them ${reviewed === 1 ? 'holds' : 'hold'} a review remark. A lesson needs remarks from at least ${MIN_PULL_REQUESTS}. No session was started.`
    )
  }

  const agent = AGENT_OF[flags.agent ?? deps.configuredAgent() ?? 'claude']
  const commit = deps.commit(repoRoot)
  deps.stdout(
    `Reading ${counted(read.remarks.length, 'review remark')} from ${counted(reviewed, 'pull request')} (of ${read.pullRequests} merged ones read) with ${agent}: up to two sessions on your subscription; this can take minutes.\n`
  )
  const date = deps.now().toISOString()
  const outcome = await searchLessons(
    {
      remarks: read.remarks,
      kept: kept.lessons,
      standing,
      repoRoot,
      commit,
      agent,
      day: date.slice(0, 10),
      timeoutMs: deps.timeoutMs ?? LESSONS_TIMEOUT_MS,
      held,
      ...(deps.scratchParent === undefined ? {} : { scratchParent: deps.scratchParent })
    },
    deps.launcher ?? engineLessonsLauncher
  )
  if (outcome.kind === 'thrown-away') {
    return nothing(
      'the result was thrown away: the second session found an invented lesson in the reviews, one that no review can show, so what it found for the others cannot be trusted.'
    )
  }
  if (outcome.kind === 'failed') return nothing(outcome.detail)
  if (outcome.kind === 'held') return nothing(`no further session was started: ${outcome.detail}.`)
  if (standing.length > 0) {
    keepReturnLook(runtimeDir, { date: deps.now().toISOString(), lessons: outcome.returns })
    deps.stdout(`Recorded the latest look for ${counted(standing.length, 'lesson')} in use.\n`)
  }
  return keep(outcome, { agent, commit, date, runtimeDir, changesRead: read.pullRequests }, deps)
}

function keep(
  outcome: Extract<SearchOutcome, { kind: 'found' }>,
  found: { agent: string; commit: string; date: string; runtimeDir: string; changesRead: number },
  deps: LessonsDeps
): number {
  const { runtimeDir, ...stamp } = found
  const lessons: Lesson[] = []
  let repeated = outcome.repeated
  for (const lesson of outcome.lessons) {
    // Another search may have kept the same sentence while this one ran.
    const stored = keepLesson(runtimeDir, { ...lesson, ...stamp })
    if (stored === null) repeated += 1
    else lessons.push(stored)
  }
  for (const why of outcome.refused) deps.stdout(`Refused ${why}.\n`)
  if (outcome.unconfirmed > 0) {
    deps.stdout(
      `Dropped ${counted(outcome.unconfirmed, 'lesson')}: the two sessions named fewer than ${MIN_PULL_REQUESTS} of the same pull requests.\n`
    )
  }
  if (repeated > 0) deps.stdout(`Left out ${counted(repeated, 'lesson')} that repeats a kept one.\n`)
  deps.stdout(lessons.length === 0 ? 'No new lesson was kept.\n' : `Kept ${counted(lessons.length, 'new lesson')}.\n\n`)
  deps.stdout(renderLessons(lessons))
  return 0
}

async function list(args: readonly string[], deps: LessonsDeps): Promise<number> {
  if (args.length > 0) {
    deps.stderr(`vinaya lessons: unexpected argument ${JSON.stringify(args[0])}; ${USAGE.list}\n`)
    return 1
  }
  const runtimeDir = await deps.runtimeDir()
  const { lessons, unreadable } = readLessons(runtimeDir)
  nameUnreadable(unreadable, deps)
  let current: ProjectLesson[] = []
  let adoptions: ReadonlyMap<string, string> = new Map()
  let branches: ReadonlyMap<string, string> = new Map()
  let look: ReturnLook | null = null
  try {
    current = lessonsInUse(await deps.projectFile.file())
  } catch (error) {
    deps.stderr(`vinaya lessons: lessons in use could not be read from the default branch — ${errorText(error)}\n`)
  }
  const snapshot = deps.adoption?.snapshot
  const inUse = new Set(current.map(({ id }) => id))
  if (
    snapshot !== undefined &&
    lessons.some(
      (lesson) => inUse.has(lesson.id) && lesson.beforeMatches !== undefined && lesson.decision?.adoption !== undefined
    )
  ) {
    try {
      const facts = await snapshot(deps.repoRoot())
      current = facts.current
      adoptions = facts.adoptions ?? adoptions
      branches = facts.branches ?? branches
    } catch (error) {
      deps.stderr(`vinaya lessons: adoption provenance could not be read — ${errorText(error)}\n`)
    }
  }
  try {
    look = readReturnLook(runtimeDir)
  } catch (error) {
    deps.stderr(`vinaya lessons: the latest look could not be read — ${errorText(error)}\n`)
  }
  // Either the pull request carries the receipt, or its branch is a task of the plan built from the document.
  const adopted = (lesson: Lesson): boolean => {
    const adoption = lesson.decision?.adoption
    if (adoption === undefined) return false
    if (adoptions.get(lesson.id) === adoption) return true
    const branch = branches.get(lesson.id)
    return (
      branch !== undefined &&
      lessonPlans(runtimeDir, lesson).some(({ tranche, tasks }) =>
        tasks.some(({ number, issue }) => issue !== null && branch === `task/${tranche}/${number}`)
      )
    )
  }
  deps.stdout(renderStanding(current, lessons, look, adopted))
  const other = await withoutReplacedChecks(
    lessons.filter((lesson) => !current.some(({ id }) => id === lesson.id)),
    runtimeDir,
    deps
  )
  deps.stdout(other.length === 0 && current.length === 0 ? 'No lessons are kept.\n' : renderLessons(other))
  return 0
}

async function show(args: readonly string[], deps: LessonsDeps): Promise<number> {
  const [id, ...extra] = args
  if (id === undefined || extra.length > 0 || id.startsWith('--')) {
    deps.stderr(`vinaya lessons: ${USAGE.show}\n`)
    return 1
  }
  const runtimeDir = await deps.runtimeDir()
  try {
    deps.stdout(renderLesson(readLesson(runtimeDir, id)))
    return 0
  } catch (error) {
    const why = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'it is not kept' : errorText(error)
    deps.stderr(`vinaya lessons: ${JSON.stringify(id)} cannot be shown — ${why}\n`)
    return 1
  }
}

type Choice = '--accept' | '--reject' | '--remove'
type DecideFlags = { id: string; choice: Choice; reason: string } | { error: string }

function parseDecide(args: readonly string[]): DecideFlags {
  let id: string | undefined
  let reason: string | undefined
  const choices = new Set<Choice>()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string
    if (arg === '--accept' || arg === '--reject' || arg === '--remove') choices.add(arg)
    else if (arg === '--reason') {
      i += 1
      const value = args[i]
      if (value === undefined || value.startsWith('--')) return { error: `--reason needs a value; ${USAGE.decide}` }
      reason = value.trim()
    } else if (arg.startsWith('--') || id !== undefined)
      return { error: `unknown argument ${JSON.stringify(arg)}; ${USAGE.decide}` }
    else id = arg
  }
  if (id === undefined) return { error: USAGE.decide }
  const [choice] = choices
  if (choices.size !== 1 || choice === undefined) {
    return { error: `give one of --accept, --reject and --remove; ${USAGE.decide}` }
  }
  if (!reason) return { error: `a decision needs --reason; ${USAGE.decide}` }
  return { id, choice, reason }
}

/** Why the project cannot take this lesson, or whether it already stands on the default branch. */
async function roomFor(
  lesson: Lesson,
  runtimeDir: string,
  deps: LessonsDeps
): Promise<{ standing: boolean } | { refused: string }> {
  const { lessons } = parseProjectLessons((await deps.projectFile.file()) ?? '')
  if (lessons.some((held) => held.id === lesson.id)) return { standing: true }
  const kept = readLessons(runtimeDir)
  nameUnreadable(kept.unreadable, deps)
  const others = kept.lessons.filter((other) => other.id !== lesson.id)
  const waiting = await withoutReplacedChecks(await waitingLessons(others, lessons, deps.projectFile), runtimeDir, deps)
  if (lessons.length + waiting.length < MAX_PROJECT_LESSONS) return { standing: false }
  const named = waiting.length === 0 ? '' : ` (${waiting.map((w) => w.id).join(', ')})`
  return {
    refused: `the project holds ${MAX_PROJECT_LESSONS} lessons at most: ${lessons.length} stand in ${PROJECT_LESSONS_FILE} on the default branch and ${waiting.length} accepted on this computer wait for their merge${named}. Remove a line from the file and merge that, or reject a waiting one that will not become a line.`
  }
}

async function decide(args: readonly string[], deps: LessonsDeps): Promise<number> {
  const refuse = (why: string): number => {
    deps.stderr(`vinaya lessons: ${why}\nNothing was decided.\n`)
    return 1
  }
  const flags = parseDecide(args)
  if ('error' in flags) return refuse(flags.error)
  const runtimeDir = await deps.runtimeDir()
  if (flags.choice === '--remove') {
    const { lessons } = parseProjectLessons((await deps.projectFile.file()) ?? '')
    const standing = lessons.find(({ id }) => id === flags.id)
    if (standing === undefined) return refuse(`${JSON.stringify(flags.id)} does not stand in ${PROJECT_LESSONS_FILE}.`)
    const path = writeRemovalDocument(runtimeDir, standing, flags.reason)
    const agent = deps.configuredAgent() ?? 'claude'
    deps.stdout(
      `Removal document for ${standing.id}: ${JSON.stringify(path)}\nTo make the change, run:\n  vinaya build ${shellPath(path)} --agent ${agent}\n`
    )
    return 0
  }
  let lesson: Lesson
  try {
    lesson = readLesson(runtimeDir, flags.id)
  } catch (error) {
    const why = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'it is not kept' : errorText(error)
    return refuse(`${JSON.stringify(flags.id)} cannot be decided — ${why}`)
  }
  const name = deps.gitUserName(deps.repoRoot())?.trim()
  if (!name) {
    return refuse('no Git user name is set, so there is no name to keep this under; run `git config user.name <name>`.')
  }
  const decision = { name, date: deps.now().toISOString(), reason: flags.reason }

  if (flags.choice === '--reject') {
    decideLesson(runtimeDir, lesson.id, 'rejected', decision)
    deps.stdout(
      `Rejected ${lesson.id}. A search on this computer does not propose it again. No line of ${PROJECT_LESSONS_FILE} is removed by this.\n`
    )
    return 0
  }
  if (lesson.about === 'paperwork') {
    return refuse(`${lesson.id} is about Vinaya's own paperwork: it is no rule for the project and cannot be accepted.`)
  }

  let room: Awaited<ReturnType<typeof roomFor>>
  try {
    room = await roomFor(lesson, runtimeDir, deps)
  } catch (error) {
    return refuse(`${PROJECT_LESSONS_FILE} could not be read from the default branch — ${errorText(error)}`)
  }
  if ('refused' in room) return refuse(room.refused)
  const adoption = lesson.decision?.adoption ?? (room.standing ? undefined : newLessonAdoption())
  const accepted = decideLesson(runtimeDir, lesson.id, 'accepted', {
    ...decision,
    ...(room.standing ? { stood: true } : {}),
    ...(adoption ? { adoption } : {})
  })
  if (room.standing) {
    deps.stdout(`Accepted ${lesson.id}. It already stands in ${PROJECT_LESSONS_FILE} on the default branch.\n`)
    return 0
  }
  const path = writeLessonDocument(runtimeDir, accepted)
  // `vinaya build` refuses a document without an agent.
  const agent = deps.configuredAgent() ?? 'claude'
  deps.stdout(
    `Accepted ${lesson.id}. Nothing in the repository was changed. The document: ${JSON.stringify(path)}\nTo make the change, run:\n  vinaya build ${shellPath(path)} --agent ${agent}\n`
  )
  return 0
}

/** Runs one subcommand and returns its exit code. */
export async function runLessons(subcommand: string, args: readonly string[], deps: LessonsDeps): Promise<number> {
  const command = { find, list, show, decide }[subcommand]
  if (command === undefined) {
    deps.stderr(`vinaya lessons: unknown subcommand ${JSON.stringify(subcommand)}\n`)
    return 1
  }
  try {
    return await command(args, deps)
  } catch (error) {
    // A folder that cannot be resolved or written ends the command with a message, never an unhandled rejection.
    deps.stderr(`vinaya lessons: ${errorText(error)}\n`)
    return 1
  }
}

/** A task's comments through the tracker. A failed read throws, so it is never a task with no comments. */
export function liveTaskComments(repository: string, runner?: AsyncForgeRunner): ChangeStartReads['issueComments'] {
  const tracker = resolveTracker(repository, { timeoutMs: READ_TIMEOUT_MS, ...(runner ? { runner } : {}) })
  return async (issue) =>
    (await tracker.listComments(String(issue))).map(({ author, body, createdAt }) => ({ author, body, createdAt }))
}

/** The reads of GitHub a search makes, through `gh` in the current repository. */
export function liveLessonsForge(repository: string, runner: AsyncForgeRunner = readTaskEvidence): LessonsForge {
  return {
    principals: () => resolveTrustedPrincipals(() => readDefaultBranchFile(repository, 'vinaya.config.json')),
    // One page at a time: the shared list reader would read every closed pull request.
    closedPage: (page) =>
      ghApiGetAsync(`repos/${repository}/pulls?state=closed&sort=created&direction=desc&per_page=100&page=${page}`),
    comments: async (pullRequest) =>
      (await readPullRequestConversation(repository, pullRequest, runner)).map((comment) => ({
        body: comment.body,
        author: comment.author?.login ?? null
      }))
  }
}

const CLOSED_TASK_QUERY = `query($owner: String!, $repo: String!, $pull: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pull) {
      body
      mergedAt
      mergeCommit { oid }
      closingIssuesReferences(first: 100, includeClosed: true) {
        pageInfo { hasNextPage }
        nodes {
          number closed repository { nameWithOwner }
          timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
            nodes {
              ... on ClosedEvent {
                closer {
                  ... on PullRequest { number repository { nameWithOwner } }
                  ... on Commit { oid }
                }
              }
            }
          }
        }
      }
    }
  }
}`

const READ_TIMEOUT_MS = 10_000
const readTaskEvidence = timedGhRunner(READ_TIMEOUT_MS)

type ClosingIssues = {
  pageInfo: { hasNextPage: boolean }
  nodes: {
    number: number
    closed: boolean
    repository: { nameWithOwner: string }
    timelineItems?: {
      nodes: {
        closer?: {
          number?: number
          repository?: { nameWithOwner: string }
          oid?: string
        } | null
      }[]
    }
  }[]
}

/** Restrict a governed PR to its closing block, then let trusted briefs identify an unanchored task. */
export function closedTaskReferences(
  repository: string,
  pull: { number: number; mergeCommit?: { oid: string } | null; body: string },
  closing: ClosingIssues
): number[] {
  if (closing.pageInfo.hasNextPage) return []
  const references =
    anchoredRegion(pull.body, 'CLOSES', REGION_PREFIXES) === null ? null : extractClosesReferences(pull.body)
  return closing.nodes
    .filter((issue) => {
      if (!issue.closed || issue.repository.nameWithOwner.toLowerCase() !== repository.toLowerCase()) return false
      const closer = issue.timelineItems?.nodes[0]?.closer
      if (!closer) return false
      return (
        (closer.number === pull.number &&
          closer.repository?.nameWithOwner.toLowerCase() === repository.toLowerCase()) ||
        (pull.mergeCommit?.oid !== undefined && closer.oid === pull.mergeCommit.oid)
      )
    })
    .map(({ number }) => number)
    .filter((number) => references?.has(number) ?? true)
}

async function closedTasks(
  owner: string,
  repo: string,
  pull: number
): Promise<{ issues: number[]; mergedAt: string | null }> {
  const response = await readTaskEvidence(
    [
      'api',
      'graphql',
      '-f',
      `query=${CLOSED_TASK_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `repo=${repo}`,
      '-F',
      `pull=${pull}`
    ],
    4 * 1024 * 1024
  )
  const { data } = JSON.parse(response) as {
    data?: {
      repository?: {
        pullRequest?: {
          body: string
          mergedAt: string | null
          mergeCommit?: { oid: string } | null
          closingIssuesReferences?: ClosingIssues
        }
      }
    }
  }
  const pr = data?.repository?.pullRequest
  if (pr?.closingIssuesReferences === undefined || !pr.mergedAt) return { issues: [], mergedAt: null }
  return {
    issues: closedTaskReferences(`${owner}/${repo}`, { ...pr, number: pull }, pr.closingIssuesReferences),
    mergedAt: pr.mergedAt
  }
}

async function introductions(root: string, repo: string, sha: string, current: ProjectLesson[]) {
  try {
    return projectLessonIntroductions(root, sha, current)
  } catch {
    // A stale or shallow checkout cannot prove which commit introduced a lesson.
  }
  const scratch = await mkdtemp(join(tmpdir(), 'vinaya-lesson-history-'))
  try {
    const history = join(scratch, 'history')
    await promisify(execFile)(
      'gh',
      ['repo', 'clone', repo, history, '--', '--bare', '--filter=blob:none', '--single-branch', '--no-tags'],
      { cwd: scratch, timeout: 90_000, killSignal: 'SIGKILL' }
    )
    return projectLessonIntroductions(history, sha, current)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function adoptionSnapshot(root: string, repo: string): Promise<AdoptionSnapshot> {
  const { default_branch: branch } = await ghApiGetAsync<{ default_branch: string }>(`repos/${repo}`)
  const {
    commit: { sha }
  } = await ghApiGetAsync<{ commit: { sha: string } }>(`repos/${repo}/branches/${encodeURIComponent(branch)}`)
  const current = lessonsInUse(await readProjectLessonsFile(repo, sha))
  const merged = new Map<string, number>()
  if (current.length === 0) return { current, merged }
  let introduced: Map<string, string>
  try {
    introduced = await introductions(root, repo, sha, current)
  } catch {
    return { current, merged }
  }
  const mergeFacts = new Map<string, { time: number; body: string; branch?: string }>()
  const adoptions = new Map<string, string>()
  const branches = new Map<string, string>()
  for (const [id, commit] of introduced) {
    if (!mergeFacts.has(commit)) {
      let time = Number.NaN
      let body = ''
      let branch: string | undefined
      try {
        const prs = await ghApiGetAsync<
          {
            merged_at: string | null
            body: string | null
            merge_commit_sha: string | null
            base: { ref: string; repo: { full_name: string } }
            head: { ref: string; repo: { full_name: string } | null }
          }[]
        >(`repos/${repo}/commits/${commit}/pulls?per_page=100`)
        const matches = prs.filter(
          (pr) => pr.merged_at && pr.base.ref === branch && pr.base.repo.full_name.toLowerCase() === repo.toLowerCase()
        )
        const exact = matches.filter((pr) => pr.merge_commit_sha === commit)
        const candidates = exact.length > 0 ? exact : matches
        if (candidates.length === 1) {
          time = Date.parse(candidates[0]?.merged_at ?? '')
          body = candidates[0]?.body ?? ''
          const head = candidates[0]?.head
          if (head?.repo?.full_name.toLowerCase() === repo.toLowerCase()) branch = head.ref
        }
      } catch {
        // The other lessons can still be dated.
      }
      mergeFacts.set(commit, { time, body, ...(branch === undefined ? {} : { branch }) })
    }
    const fact = mergeFacts.get(commit)
    if (fact !== undefined && Number.isFinite(fact.time)) {
      merged.set(id, fact.time)
      const adoption = readLineAdoption(fact.body, id)
      if (adoption !== undefined) adoptions.set(id, adoption)
      if (fact.branch !== undefined) branches.set(id, fact.branch)
    }
  }
  return { current, merged, adoptions, branches }
}

/** The stored tranche plans built from this lesson's adoption document, whatever the file was named. */
function lessonPlans(runtimeDir: string, lesson: Lesson): PlanDraft[] {
  const documents = new Set([lessonDocument(lesson).trim(), lessonDocument({ ...lesson, decision: undefined }).trim()])
  return [...readPlanDrafts(runtimeDir)].filter(
    ({ singleIssue, scopeDocument }) =>
      !singleIssue && scopeDocument !== undefined && documents.has(scopeDocument.trim())
  )
}

/** Resolve replacement evidence from the published tasks of the matching adoption document. */
export async function lessonCheckMerged(
  runtimeDir: string,
  lesson: Lesson,
  readTask: (branch: string, issue: number) => Promise<{ replaced: boolean } | null>
): Promise<boolean> {
  // The document holds conditional items, so a plan may leave some out and still have installed the check.
  for (const draft of lessonPlans(runtimeDir, lesson)) {
    let complete = true
    let replaced = false
    for (const { number, issue } of draft.tasks) {
      const task = issue === null ? null : await readTask(`task/${draft.tranche}/${number}`, issue)
      if (task === null) {
        complete = false
        break
      }
      replaced ||= task.replaced
    }
    if (complete && replaced) return true
  }
  return false
}

/** A Principal attests to the installed check on the linked PR after its exact merge. */
export function replacementCheckPaths(
  lessonId: string,
  merge: { sha: string; date: string },
  comments: readonly { body: string; author: string | null; createdAt?: string }[],
  principals: string[]
): ReadonlySet<string> {
  const paths = new Set<string>()
  const mergedAt = Date.parse(merge.date)
  if (!/^[0-9a-f]{40}$/.test(merge.sha) || !Number.isFinite(mergedAt)) return paths
  const prefix = `Verified lesson replacement ${lessonId} at ${merge.sha}: `
  for (const { body, author, createdAt } of comments) {
    if (!isPrincipal(author, principals) || !(Date.parse(createdAt ?? '') > mergedAt)) continue
    const first = body.split(/\r?\n/, 1)[0]
    if (!first?.startsWith(prefix)) continue
    const path = first.slice(prefix.length)
    if (path && path === path.trim() && path !== PROJECT_LESSONS_FILE) paths.add(path)
  }
  return paths
}

export function pullAddsCheck(
  paths: ReadonlySet<string>,
  files: readonly { filename: string; status: string; additions: number }[]
): boolean {
  return files.some((file) => paths.has(file.filename) && file.status !== 'removed' && file.additions > 0)
}

async function readMergedAdoptionTask(
  owner: string,
  repo: string,
  branch: string,
  head: string,
  issue: number,
  lessonId: string,
  principals: () => string[]
): Promise<{ replaced: boolean } | null> {
  const repository = `${owner}/${repo}`
  const matches = await ghApiGetAsync<
    {
      number: number
      merged_at: string | null
      merge_commit_sha: string | null
      base: { ref: string }
    }[]
  >(`repos/${repository}/pulls?state=closed&head=${encodeURIComponent(`${owner}:${head}`)}&per_page=100`)
  const merged = matches.filter((pr) => pr.merged_at !== null && pr.base.ref === branch)
  const pr = merged[0]
  if (
    matches.length >= 100 ||
    merged.length !== 1 ||
    pr?.merged_at == null ||
    pr.merge_commit_sha === null ||
    !(await closedTasks(owner, repo, pr.number)).issues.includes(issue)
  )
    return null

  const comments = await readPullRequestConversation(repository, pr.number, readTaskEvidence)
  const paths = replacementCheckPaths(
    lessonId,
    { sha: pr.merge_commit_sha, date: pr.merged_at },
    comments.map(({ body, author, createdAt }) => ({
      body,
      author: author?.login ?? null,
      ...(createdAt ? { createdAt } : {})
    })),
    principals()
  )
  if (paths.size === 0) return { replaced: false }

  const { changed_files: fileCount } = await ghApiGetAsync<{ changed_files: number }>(
    `repos/${repository}/pulls/${pr.number}`
  )
  if (!Number.isSafeInteger(fileCount) || fileCount < 1 || fileCount > 3000) return { replaced: false }
  for (let page = 1; (page - 1) * 100 < fileCount; page++) {
    const files = await ghApiGetAsync<{ filename: string; status: string; additions: number }[]>(
      `repos/${repository}/pulls/${pr.number}/files?per_page=100&page=${page}`
    )
    if (pullAddsCheck(paths, files)) {
      return { replaced: true }
    }
    if (files.length < 100) break
  }
  return { replaced: false }
}

function gitUserName(repoRoot: string): string | undefined {
  const result = spawnSync('git', ['config', 'user.name'], { cwd: repoRoot, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

/** Runs one `vinaya lessons` subcommand against this repository and sets the process exit code. */
export async function runLessonsLive(subcommand: string, args: string[]): Promise<void> {
  const found = await resolveRepo(undefined, { quiet: true })
  const repository = found === null ? null : `${found.owner}/${found.repo}`
  const missingRepository = (): never => {
    throw new Error('this repository has no remote on the code host')
  }
  let defaultBranch: Promise<string> | undefined
  const readDefaultBranch = () =>
    (defaultBranch ??= ghApiGetAsync<{ default_branch: string }>(`repos/${repository}`).then(
      ({ default_branch }) => default_branch
    ))
  const forge =
    repository === null
      ? { principals: missingRepository, closedPage: missingRepository, comments: missingRepository }
      : liveLessonsForge(repository)
  process.exitCode = await runLessons(subcommand, args, {
    forge,
    repoRoot: () => repoRootSync() ?? process.cwd(),
    runtimeDir: async () => runtimeDirForRepoAsync(found),
    commit: (repoRoot) => {
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' })
      if (head.status !== 0) throw new Error('the repository has no commit to read')
      return head.stdout.trim()
    },
    configuredAgent: () => configProvider().loadConfig()?.dispatch?.agent,
    pause: (runtimeDir) => readHostPause(hostPauseFolder(runtimeDir)),
    now: () => new Date(),
    projectFile: {
      // Without a remote this rejects, and `list` says the lessons in use could not be read and prints the kept ones.
      file: async (ref) => readProjectLessonsFile(repository ?? missingRepository(), ref),
      commitsSince: (since) => readProjectLessonsCommits(repository ?? missingRepository(), since)
    },
    ...(found === null || repository === null
      ? {}
      : {
          adoption: {
            snapshot: (root) => adoptionSnapshot(root, repository),
            closedTasks: (pull) => closedTasks(found.owner, found.repo, pull),
            checkReplacement: (runtimeDir, lesson) =>
              lessonCheckMerged(runtimeDir, lesson, async (head, issue) =>
                readMergedAdoptionTask(
                  found.owner,
                  found.repo,
                  await readDefaultBranch(),
                  head,
                  issue,
                  lesson.id,
                  () => [...forge.principals()]
                )
              ),
            issueComments: liveTaskComments(repository)
          }
        }),
    gitUserName,
    stdout: (text) => {
      process.stdout.write(text)
    },
    stderr: (text) => {
      process.stderr.write(text)
    }
  })
}
