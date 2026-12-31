import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { sha256Hex } from '@harness/kernel/effects/effects.js'
import type { BatchScope } from '@harness/kernel/run-paths'
import {
  type PersonAnsweredRecord,
  type PersonAskedRecord,
  type RecordScope,
  writePersonAnswered,
  writePersonAsked
} from '@harness/kernel/log/outside-log.js'
import { markedCommentBody, postMarkedCommentOrThrow } from '@harness/workflow/tools/task-contract/forge/forge-write'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import type { MergeStepOutcome, RiskyTouch } from './batch-merge'
import type { BatchTask } from './batch-record'
import { sanitizeForgeText } from './pr-facts'

/**
 * Tells a person that an approved change does not merge: one comment on the pull request and one question in the Log,
 * after the same reasons have stood at the same head for long enough. Listed changes get a request to merge.
 * What it knows lives in memory; a restarted process finds its own comment and repeats nothing.
 */

/** The first line of the comment. It reads as no verdict, ruling or pause. */
export const MERGE_WAIT_MARKER = '<!-- vinaya:merge-waiting -->'

/** How long the same reasons stand before a person is told. */
export const MERGE_WAIT_LIMIT_MS = 5 * 60_000
/** The same, while something on the head has not finished or a required check has not reported. */
export const MERGE_WAIT_UNFINISHED_LIMIT_MS = 60 * 60_000
/**
 * The longest gap between two readings that counts in full: a quiet batch waits up to five minutes between its
 * readings, and the reading itself takes some time.
 */
export const MERGE_WAIT_MAX_COUNTED_GAP_MS = 6 * 60_000
/** What a longer gap counts as: a computer that slept has not waited. */
export const MERGE_WAIT_LONG_GAP_MS = 2 * 60_000

/** One outcome of the merge step, as the notice is handed it. */
export type MergeNoticeSeen = {
  task: Pick<BatchTask, 'id'> & Partial<Pick<BatchTask, 'issue'>>
  pr: number
  outcome: MergeStepOutcome
  /** Factory mode is off or the computer is paused: nothing is written and the time does not count on. */
  held: boolean
  /** Set when the outcome is the code host refusing the merge call: the head it was asked to merge. */
  refusedHead?: string
  /** Resolve paths only if a comment about another wait is about to be posted. */
  readRisk?: () => RiskyTouch[] | null
  beforeOrdinaryNotice?: () => string | null
  principals?: readonly string[]
}

export type MergeWaitNotice = (seen: MergeNoticeSeen) => void | 'changed_files_unreadable' | { reason: string }

export type MergeWaitNoticeDeps = {
  now: () => number
  /** Whether the pull request already holds exactly this comment; `unknown` when the comments cannot be read. */
  findComment: (
    pr: number,
    marker: string,
    body: string,
    principals?: readonly string[]
  ) => 'there' | 'absent' | 'unknown'
  /** Find a request to the same person at this head, even if the list or other wait has changed. */
  findRiskyComment?: (pr: number, marker: string, principals?: readonly string[]) => 'there' | 'absent' | 'unknown'
  postComment: (pr: number, marker: string, body: string) => void
  askPerson: (record: PersonAskedRecord, scope: RecordScope) => void
  answerPerson: (record: PersonAnsweredRecord, scope: RecordScope) => void
  log: (line: string) => void
}

/** The longest one `gh` call of the notice may hold the merge step. */
const GH_TIMEOUT_MS = 20_000

export function defaultMergeWaitNoticeDeps(
  repo: BatchScope['repo'],
  timeoutMs: number = GH_TIMEOUT_MS
): MergeWaitNoticeDeps {
  const ref = (pr: number) => `https://github.com/${repo.owner}/${repo.repo}/pull/${pr}`
  const find = (
    pr: number,
    principals: readonly string[],
    matches: (body: string) => boolean,
    acceptViewer = false
  ) => {
    try {
      const raw = execFileSync('gh', ['pr', 'view', ref(pr), '--json', 'comments'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
        maxBuffer: 64 * 1024 * 1024,
        timeout: timeoutMs
      })
      const { comments } = JSON.parse(raw) as {
        comments: {
          body: string
          viewerDidAuthor?: boolean
          author?: { login?: string } | null
        }[]
      }
      const trusted = [...principals]
      return comments.some(
        (comment) =>
          matches(comment.body) &&
          ((acceptViewer && comment.viewerDidAuthor === true) || isPrincipal(comment.author?.login ?? null, trusted))
      )
        ? 'there'
        : 'absent'
    } catch {
      return 'unknown'
    }
  }
  return {
    now: Date.now,
    findComment: (pr, marker, body, principals = []) =>
      find(pr, principals, (text) => text === markedCommentBody(marker, body)),
    findRiskyComment: (pr, marker, principals = []) =>
      find(pr, principals, (body) => body.split('\n', 1)[0] === marker, true),
    postComment: (pr, marker, body) => {
      postMarkedCommentOrThrow('pr', ref(pr), marker, body, timeoutMs)
    },
    askPerson: writePersonAsked,
    answerPerson: writePersonAnswered,
    log: (line) => {
      process.stderr.write(`vinaya: ${line}\n`)
    }
  }
}

/**
 * A reason as one plain line that mentions nobody, redacted and unable to read as a control marker or a verdict: it
 * holds text from the pull request and the code host, and is posted under the loop's own login.
 */
function plainLine(reason: string): string {
  return sanitizeForgeText(reason)
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    .replace(/@(?=[\w-])/g, '@\u200b')
    .trim()
}

function codeSpan(text: string): string {
  const plain = plainLine(text).slice(0, 500)
  const fence = '`'.repeat(1 + Math.max(0, ...(plain.match(/`+/g) ?? []).map((run) => run.length)))
  return `${fence} ${plain} ${fence}`
}

/** The comment depends only on the head and the reasons, so a restarted process writes the same text. */
export function mergeWaitComment(head: string, reasons: readonly string[]): string {
  return [
    `Both reviews approve head ${head}, but the merge step cannot merge this pull request:`,
    '',
    ...reasons.map((reason) => `- ${reason}`),
    '',
    'The loop keeps trying, and merges by itself once these are gone. A person may have to end one of them.'
  ].join('\n')
}

type Question = { spanId: string; startTime: Date; scope: RecordScope }

type Wait = {
  /** The head and the reasons together. */
  name: string
  head: string
  /** The reasons come from a reading the code host had not settled. */
  unsettled: boolean
  /** Unsettled readings in a row since the last settled one of this wait. */
  passing?: { waitedMs: number; readAt: number | null }
  waitedMs: number
  /** The last reading that counted; `null` after one that did not. */
  readAt: number | null
  /** A person has been told, by this process or an earlier one. */
  told: boolean
  /** The question this process asked and has not answered. */
  question?: Question
}

type Reading = { head: string; reasons: string[]; unfinished: boolean; unsettled?: true }

/** The time one reading adds to the one before it. */
function gap(readAt: number | null, now: number): number {
  if (readAt === null) return 0
  const passed = Math.max(now - readAt, 0)
  return passed > MERGE_WAIT_MAX_COUNTED_GAP_MS ? MERGE_WAIT_LONG_GAP_MS : passed
}

/**
 * What an outcome says of the wait: the reasons that stand now, `gone` when the earlier ones no longer do, or
 * `unknown` when it cannot tell.
 */
function readingOf({ outcome, refusedHead }: MergeNoticeSeen): Reading | 'gone' | 'unknown' {
  switch (outcome.kind) {
    case 'merged':
    case 'never':
      return 'gone'
    case 'waiting':
      if (outcome.notice) return { ...outcome.notice, reasons: outcome.reasons }
      return outcome.work?.kind === 'left' ? 'gone' : 'unknown'
    case 'refused':
      return refusedHead === undefined
        ? 'unknown'
        : { head: refusedHead, reasons: [`merge refused: ${outcome.message}`], unfinished: false }
    case 'ready_to_merge':
      return 'unknown'
  }
}

export function createMergeWaitNotice(deps: MergeWaitNoticeDeps): MergeWaitNotice {
  const waits = new Map<number, Wait>()
  const riskyTold = new Map<number, { head: string; people: Set<string> }>()

  const attempt = (what: string, pr: number, write: () => void): boolean => {
    try {
      write()
      return true
    } catch (error) {
      deps.log(`pull request ${pr}: ${what}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  const answer = (pr: number, wait: Wait, how: 'merged' | 'changed'): void => {
    const { question } = wait
    if (!question) return
    attempt('the answer to the merge question could not be recorded', pr, () =>
      deps.answerPerson(
        {
          kind: 'authority',
          spanId: question.spanId,
          startTime: question.startTime,
          why: 'merge_waiting',
          decision: 'fix',
          answer: how,
          by: 'merge-step'
        },
        question.scope
      )
    )
  }

  const tellRisky = (
    seen: MergeNoticeSeen,
    head: string,
    touches: readonly RiskyTouch[],
    reasons: readonly string[]
  ): boolean => {
    const { pr, principals } = seen
    let told = riskyTold.get(pr)
    if (told?.head !== head) {
      told = { head, people: new Set() }
      riskyTold.set(pr, told)
    }
    const byPerson = new Map<string, RiskyTouch[]>()
    for (const touch of touches) {
      const login = touch.person.toLowerCase()
      const parts = byPerson.get(login)
      if (parts === undefined) byPerson.set(login, [touch])
      else parts.push(touch)
    }
    let complete = true
    for (const [person, parts] of byPerson) {
      if (told.people.has(person)) continue
      const marker = `<!-- vinaya:risky-merge head=${head} person=${person} -->`
      const body = [
        `@${person}, please merge this pull request once it is ready. Vinaya is waiting for a person to merge because this change touches:`,
        '',
        ...parts.slice(0, 10).map(({ name, file }) => `- ${codeSpan(name)} (${codeSpan(file)})`),
        ...(parts.length > 10 ? ['- Additional listed parts are also touched.'] : []),
        ...(reasons.length > 0
          ? ['', 'The pull request also waits for:', ...reasons.map((reason) => `- ${codeSpan(reason)}`)]
          : [])
      ].join('\n')
      const done = attempt('the request to merge could not be written', pr, () => {
        const found = deps.findRiskyComment
          ? deps.findRiskyComment(pr, marker, principals)
          : deps.findComment(pr, marker, body, principals)
        if (found === 'unknown') return
        if (found === 'absent') deps.postComment(pr, marker, body)
        told.people.add(person)
      })
      if (!done || !told.people.has(person)) complete = false
    }
    return complete
  }

  const tell = (
    seen: MergeNoticeSeen,
    wait: Wait,
    head: string,
    reasons: readonly string[]
  ): ReturnType<MergeWaitNotice> => {
    const { pr, task } = seen
    const touches = seen.readRisk ? seen.readRisk() : []
    if (touches === null) return 'changed_files_unreadable'
    if (touches.length > 0) {
      wait.told = tellRisky(seen, head, touches, reasons)
      return
    }
    const body = mergeWaitComment(head, reasons)
    let found: ReturnType<MergeWaitNoticeDeps['findComment']> = 'unknown'
    if (
      !attempt(
        'the comments could not be read',
        pr,
        () => (found = deps.findComment(pr, MERGE_WAIT_MARKER, body, seen.principals))
      ) ||
      found === 'unknown'
    )
      return
    // A comment that is there means that the question was asked with it.
    if (found === 'there') {
      wait.told = true
      return
    }
    const reason = seen.beforeOrdinaryNotice?.()
    if (reason) return { reason }
    if (!attempt('the merge comment could not be posted', pr, () => deps.postComment(pr, MERGE_WAIT_MARKER, body)))
      return
    wait.told = true
    const issue = task.issue ?? Number(task.id)
    const question: Question = {
      spanId: randomBytes(8).toString('hex'),
      startTime: new Date(deps.now()),
      scope: Number.isInteger(issue) && issue > 0 ? { task: issue } : {}
    }
    const asked = attempt('the merge question could not be recorded', pr, () =>
      deps.askPerson(
        {
          kind: 'authority',
          key: `person:merge-waiting:${pr}:${sha256Hex(wait.name).slice(0, 16)}`,
          spanId: question.spanId,
          why: 'merge_waiting',
          decision: 'fix',
          howToAnswer: `end what the comment on pull request ${pr} names; the loop merges it by itself`,
          startTime: question.startTime
        },
        question.scope
      )
    )
    if (asked) wait.question = question
  }

  return (seen) => {
    const { pr, outcome } = seen
    const wait = waits.get(pr)
    if (!seen.held && outcome.kind === 'ready_to_merge' && outcome.riskyTouches) {
      if (wait) answer(pr, wait, 'changed')
      waits.delete(pr)
      tellRisky(seen, outcome.head, outcome.riskyTouches, [])
      return
    }
    const reading = seen.held ? 'unknown' : readingOf(seen)
    if (reading === 'unknown') {
      if (wait) wait.readAt = null
      if (wait?.passing) wait.passing.readAt = null
      return
    }
    if (reading === 'gone') {
      if (wait) answer(pr, wait, seen.outcome.kind === 'merged' ? 'merged' : 'changed')
      waits.delete(pr)
      if (outcome.kind === 'merged' || outcome.kind === 'never') riskyTold.delete(pr)
      return
    }
    const now = deps.now()
    const unsettled = reading.unsettled === true
    // A passing unsettled reading says nothing new of a settled wait at the same head; one that lasts does.
    if (wait && unsettled && !wait.unsettled && wait.head === reading.head) {
      const passing = wait.passing ?? { waitedMs: 0, readAt: now }
      passing.waitedMs += gap(passing.readAt, now)
      passing.readAt = now
      wait.passing = passing
      if (passing.waitedMs < MERGE_WAIT_LIMIT_MS) return
    } else if (wait) {
      delete wait.passing
    }
    // Sorted, so the order the code host lists things in starts no new wait.
    const reasons = [...new Set(reading.reasons.map(plainLine))].sort()
    const name = JSON.stringify([reading.head, reasons])
    let current = wait
    if (current?.name !== name) {
      if (current) answer(pr, current, 'changed')
      // Unsettled readings that lasted have already stood for that long.
      const waitedMs = current?.passing?.waitedMs ?? 0
      current = { name, head: reading.head, unsettled, waitedMs, readAt: now, told: false }
      waits.set(pr, current)
    } else {
      current.waitedMs += gap(current.readAt, now)
      current.readAt = now
    }
    const limit = reading.unfinished ? MERGE_WAIT_UNFINISHED_LIMIT_MS : MERGE_WAIT_LIMIT_MS
    if (!current.told && current.waitedMs >= limit) return tell(seen, current, reading.head, reasons)
  }
}
