/**
 * `vinaya lessons` — searches the reviews of merged pull requests for the mistakes that keep coming back, and prints the
 * lessons this computer keeps (`harness/processes/vinaya-strict/tools/lessons/lessons.md`).
 *
 * `find` reads the remarks, runs the two read-only sessions of `tools/lessons/find.ts` and keeps what stands. `list` and
 * `show` read the kept files and start no session. None of them writes to the forge or to the project, and none writes a
 * review's words to the Log. The code host, the folders, the sessions and the clock come in through `LessonsDeps`.
 */

import { spawnSync } from 'node:child_process'
import { configProvider } from '@harness/kernel/config/loader/config-provider.js'
import { repoRootSync, runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { ghApiGetAsync } from '@harness/kernel/adapters/code-host/github/gh.js'
import { ghRunner, readIssueCommentsAsync } from '@harness/kernel/adapters/code-host/github/forge-read'
import { principalAllowlist } from '../loops/dev-review/driver/developer-dispatch'
import {
  describeHostPause,
  type HostPause,
  hostPauseFolder,
  readHostPause
} from '../loops/dev-review/run-control/host-pause'
import {
  DEFAULT_CHANGES,
  engineLessonsLauncher,
  type LessonsForge,
  type LessonsLauncher,
  LESSONS_TIMEOUT_MS,
  MIN_PULL_REQUESTS,
  readRemarks,
  type SearchOutcome,
  searchLessons
} from '../tools/lessons/find'
import { keepLesson, type Lesson, readLesson, readLessons } from '../tools/lessons/store'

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
  stdout: (text: string) => void
  stderr: (text: string) => void
}

const USAGE = {
  find: 'usage: vinaya lessons find [--changes <number>] [--agent <claude|codex>]',
  list: 'usage: vinaya lessons list',
  show: 'usage: vinaya lessons show <id>'
} as const

const AGENT_OF = { claude: 'claude-code', codex: 'codex' } as const
type AgentFlag = keyof typeof AGENT_OF

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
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
        `  ${lesson.id}  ${lesson.sentence}`,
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
    `Found by ${lesson.agent} at commit ${lesson.commit} on ${lesson.date}`,
    ''
  ].join('\n')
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
  if (reviewed < MIN_PULL_REQUESTS) {
    return nothing(
      `too few reviews: ${counted(read.pullRequests, 'merged pull request')} read, and ${reviewed} of them ${reviewed === 1 ? 'holds' : 'hold'} a review remark. A lesson needs remarks from at least ${MIN_PULL_REQUESTS}. No session was started.`
    )
  }

  const repoRoot = deps.repoRoot()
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
  return keep(outcome, { agent, commit, date, runtimeDir }, deps)
}

function keep(
  outcome: Extract<SearchOutcome, { kind: 'found' }>,
  found: { agent: string; commit: string; date: string; runtimeDir: string },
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
  const { lessons, unreadable } = readLessons(await deps.runtimeDir())
  nameUnreadable(unreadable, deps)
  deps.stdout(lessons.length === 0 ? 'No lessons are kept.\n' : renderLessons(lessons))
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

/** Runs one subcommand and returns its exit code. */
export async function runLessons(subcommand: string, args: readonly string[], deps: LessonsDeps): Promise<number> {
  const command = { find, list, show }[subcommand]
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

/** The reads of GitHub a search makes, through `gh` in the current repository. */
export const liveLessonsForge: LessonsForge = {
  principals: principalAllowlist,
  // One page at a time: the shared list reader would read every closed pull request.
  closedPage: (page) =>
    ghApiGetAsync(`repos/{owner}/{repo}/pulls?state=closed&sort=created&direction=desc&per_page=100&page=${page}`),
  comments: async (pullRequest) => {
    const comments = await readIssueCommentsAsync(pullRequest, `PR ${pullRequest}`, ghRunner, {}, (rest) => rest())
    return comments.map((comment) => ({ body: comment.body, author: comment.author?.login ?? null }))
  }
}

/** Runs one `vinaya lessons` subcommand against this repository and sets the process exit code. */
export async function runLessonsLive(subcommand: string, args: string[]): Promise<void> {
  process.exitCode = await runLessons(subcommand, args, {
    forge: liveLessonsForge,
    repoRoot: () => repoRootSync() ?? process.cwd(),
    runtimeDir: async () => runtimeDirForRepoAsync(await resolveRepo(undefined, { quiet: true })),
    commit: (repoRoot) => {
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' })
      if (head.status !== 0) throw new Error('the repository has no commit to read')
      return head.stdout.trim()
    },
    configuredAgent: () => configProvider().loadConfig()?.dispatch?.agent,
    pause: (runtimeDir) => readHostPause(hostPauseFolder(runtimeDir)),
    now: () => new Date(),
    stdout: (text) => {
      process.stdout.write(text)
    },
    stderr: (text) => {
      process.stderr.write(text)
    }
  })
}
