/**
 * The batch summary (`harness/kernel/telemetry/statistics.md`): the records of
 * one batch read into what it did, what refused its starts and what held its
 * tasks back. Pure: no I/O, no clock.
 *
 * A batch writes its waiting reasons as sentences, and the kernel never imports
 * the process that writes them, so `holdsOf` matches the written text. Only the
 * name a sentence gives is kept: an unmatched sentence reads `other` and its
 * text goes nowhere.
 */

import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk/catalogue'
import { identityOf, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { TASK_TOOL_ERROR_KINDS } from '@harness/kernel/tools/catalog/task-tools'
import { type Figure, known, unknown } from './summary'

/** What can hold a task back besides a check or a commit status. `other` stays last. */
export const BATCH_HOLD_REASONS = [
  'dependency',
  'conflict',
  'pause',
  'review',
  'ruling',
  'head',
  'mergeability',
  'checks',
  'code_host',
  'merge',
  'other'
] as const

export type BatchHoldReason = (typeof BATCH_HOLD_REASONS)[number]

export type BatchHold =
  | { readonly type: 'check' | 'status'; readonly name: string }
  | { readonly type: 'reason'; readonly name: BatchHoldReason }

export type BatchRefusalKind = (typeof TASK_TOOL_ERROR_KINDS)[number] | 'other'

type BatchTaskOutcome = {
  readonly task: string
  readonly issue: number | null
  readonly outcome: string | null
  readonly rulings: number | null
}

/**
 * One batch event, reduced to what the summary reads. The store keeps these, so
 * a batch read again from fewer files, or from the server, loses nothing.
 */
export type BatchFact = {
  readonly eventId: string
  readonly at: string
  readonly name: string
  readonly batchId: string
  readonly tranche: string | null
  readonly task: string | null
  readonly issue: number | null
  readonly holds: readonly BatchHold[]
  readonly refusal: BatchRefusalKind | null
  readonly outcomes: readonly BatchTaskOutcome[]
}

export type BatchSummary = {
  readonly batchId: string
  readonly traceId: string
  readonly tranche: Figure<string>
  readonly startedAt: Figure<string>
  readonly endedAt: Figure<string>
  readonly tasks: readonly {
    readonly task: string
    readonly issue: number | null
    readonly outcome: Figure<string>
    readonly rulings: Figure<number>
  }[]
  /** Refused starts by kind: how many refusals, and the tasks refused. */
  readonly refusedStarts: Readonly<Record<string, { readonly refusals: number; readonly tasks: readonly string[] }>>
  /** What held a task back, with the tasks held. */
  readonly heldBack: readonly (BatchHold & { readonly tasks: readonly string[] })[]
  readonly facts: readonly BatchFact[]
}

export type BatchFigures = {
  readonly batches: number
  readonly ended: number
  readonly from: Figure<string>
  readonly to: Figure<string>
  readonly refusedStarts: Readonly<Record<string, { readonly refusals: number; readonly tasks: number }>>
  /** Checks and commit statuses only, most tasks first. */
  readonly heldBack: readonly { readonly type: 'check' | 'status'; readonly name: string; readonly tasks: number }[]
  readonly list: readonly {
    readonly batchId: string
    readonly tranche: Figure<string>
    readonly startedAt: Figure<string>
    readonly endedAt: Figure<string>
  }[]
}

const printable = (text: string): string => text.replace(/\p{Cc}/gu, ' ')

/** Sentences that give no hold: the task is running, or only in its turn. */
const IN_TURN = [
  /^(?:running|ready to dispatch)$/,
  /^waiting for capacity \(\d+\/\d+\)$/,
  /^waiting for a local published round and its pull request checks$/
]

const REASON_SENTENCES: readonly (readonly [RegExp, BatchHoldReason])[] = [
  [/^waiting on conflicting \S+(?:, \S+)*$/, 'conflict'],
  [/^waiting on (?!conflicting )\S+(?:, \S+)*$/, 'dependency'],
  [/^the review gate on the head is /, 'review'],
  [/^no (?:code review approval|security review pass) on the head /, 'review'],
  [/^a send-back ruling is not consumed yet$/, 'ruling'],
  [/^a \S+ ruling is newer than the publication$/, 'ruling'],
  [/^the pull request head branch is /, 'head'],
  [/^the pull request reports head /, 'head'],
  [/^the checks were read for head /, 'head'],
  [/^the code host reports \S+ and \S+, not MERGEABLE and CLEAN or UNSTABLE$/, 'mergeability'],
  [/^no check run is reported on the head$/, 'checks'],
  [/^workflow run .+ ended [a-z_]+$/, 'checks'],
  [/^the code host has not settled whether it is mergeable$/, 'code_host'],
  [/^the workflow runs on the head could not be read$/, 'code_host'],
  [/^the pull request could not be read$/, 'code_host'],
  [/^the published head could not be read from the remote$/, 'code_host'],
  [/^the required check could not be read from /, 'code_host'],
  [/^merge refused$/, 'merge'],
  [/^the changesets release pull request is never merged by a batch$/, 'merge']
]

const CHECK_SENTENCES = [
  /^(?:required )?check (.+?) is (?:completed (?:without a conclusion|[a-z_]+)|queued|in_progress|pending|waiting|requested)(?: \(open: .*)?$/,
  /^the required check (.+) of \S+ is (?:completed without a conclusion|[a-z_]+)$/
]

/** An older record says `commit status` without `required`. */
const STATUS_SENTENCE = /^(?:required )?commit status (.+?) is (?:failure|error|pending|expected)$/

function reasonOfSentence(sentence: string): BatchHold | null {
  const reason = REASON_SENTENCES.find(([pattern]) => pattern.test(sentence))
  return reason ? { type: 'reason', name: reason[1] } : null
}

function holdOfSentence(sentence: string): BatchHold | null {
  for (const pattern of CHECK_SENTENCES) {
    const name = pattern.exec(sentence)?.[1]
    if (name !== undefined) return { type: 'check', name: printable(name) }
  }
  const status = STATUS_SENTENCE.exec(sentence)?.[1]
  if (status !== undefined) return { type: 'status', name: printable(status) }
  return reasonOfSentence(sentence)
}

const holdKey = (hold: BatchHold): string => `${hold.type}:${hold.name}`

/** A sentence that carries free text in brackets: the open items of a wait, or why a required check was unreadable. */
const opensFreeText = (sentence: string): boolean =>
  sentence.includes(' (open: ') || sentence.startsWith('the required check could not be read from ')

/** What one written waiting reason says held the task back; a reason may hold several sentences joined by `; `. */
export function holdsOf(reason: string): BatchHold[] {
  // A pause's detail is free text: the whole reason is the pause.
  if (/^paused for the [a-z]+: /.test(reason)) return [{ type: 'reason', name: 'pause' }]
  const sentences = reason.split('; ')
  // Free text can hold `; ` and brackets, so where it ends cannot be told: it may run up to the last piece that
  // closes a bracket. No check or status is named from those pieces, and the unmatched ones are its rest.
  const opened = sentences.findIndex(opensFreeText)
  const closed = sentences.reduce((last, sentence, i) => (sentence.endsWith(')') ? i : last), -1)
  const holds = new Map<string, BatchHold>()
  sentences.forEach((sentence, i) => {
    // The second half of a sentence that itself holds `; `.
    if (sentence === 'read again next tick' || IN_TURN.some((pattern) => pattern.test(sentence))) return
    const hold =
      opened !== -1 && i > opened && i <= closed
        ? reasonOfSentence(sentence)
        : (holdOfSentence(sentence) ?? ({ type: 'reason', name: 'other' } as const))
    if (hold) holds.set(holdKey(hold), hold)
  })
  return [...holds.values()]
}

/** The kind of a refused start: the word after the last `: `. */
export function refusalKindOf(reason: string): BatchRefusalKind {
  const at = reason.lastIndexOf(': ')
  const word = at === -1 ? '' : reason.slice(at + 2)
  return TASK_TOOL_ERROR_KINDS.find((kind) => kind === word) ?? 'other'
}

const BATCH_EVENTS: ReadonlySet<string> = new Set([
  E.batchStarted,
  E.batchTaskDispatched,
  E.batchTaskWaiting,
  E.batchTaskPaused,
  E.batchTaskReadyToMerge,
  E.batchTaskMerged,
  E.batchCompleted,
  E.batchStartRefused
])

/** Whether a record is one of a batch's events. */
export const isBatchRecord = (record: OtelRecord): boolean => BATCH_EVENTS.has(record.name)

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? printable(value) : null)

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

function factOf(record: OtelRecord, batchId: string): BatchFact {
  const attributes: Record<string, unknown> = record.attributes
  const reason = typeof attributes[A.reason] === 'string' ? (attributes[A.reason] as string) : ''
  const refused = record.name === E.batchStartRefused
  const issues = list(attributes[A.batchTaskIssues])
  const outcomes = list(attributes[A.batchTaskOutcomes])
  const rulings = list(attributes[A.batchTaskRulingCounts])
  return {
    eventId: identityOf(record),
    at: new Date(Number(BigInt(record.time) / 1_000_000n)).toISOString(),
    name: record.name,
    batchId,
    tranche: text(attributes[A.batchTranche]),
    task: refused ? text(/^Task (\S+) \(Issue #\d+\): /.exec(reason)?.[1]) : text(attributes[A.batchTaskNumber]),
    issue: count(attributes[A.batchTaskIssue]),
    holds:
      record.name === E.batchTaskPaused
        ? [{ type: 'reason', name: 'pause' }]
        : record.name === E.batchTaskWaiting
          ? holdsOf(reason)
          : [],
    refusal: refused ? refusalKindOf(reason) : null,
    outcomes: list(attributes[A.batchTaskNumbers]).flatMap((number, i) => {
      const task = text(number)
      return task === null
        ? []
        : [{ task, issue: count(issues[i]), outcome: text(outcomes[i]), rulings: count(rulings[i]) }]
    })
  }
}

/** The batch events among the records, one per event id: a record read from two sources counts once. */
export function batchFacts(records: readonly OtelRecord[]): BatchFact[] {
  const facts = new Map<string, BatchFact>()
  for (const record of records) {
    const batchId = text(record.attributes[A.batchId])
    if (batchId === null || !isBatchRecord(record)) continue
    const fact = factOf(record, batchId)
    facts.set(fact.eventId, fact)
  }
  return [...facts.values()]
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** One batch's summary from its facts, or `null` when there are none. A later copy of an event replaces an earlier one. */
export function summarizeBatchFacts(traceId: string, all: readonly BatchFact[]): BatchSummary | null {
  const facts = [...new Map(all.map((fact) => [fact.eventId, fact])).values()].sort(
    (a, b) => compareText(a.at, b.at) || compareText(a.eventId, b.eventId)
  )
  const first = facts[0]
  if (first === undefined) return null

  const tasks = new Map<string, { issue: number | null; outcome: string | null; rulings: number | null }>()
  const refused = new Map<string, { refusals: number; tasks: Set<string> }>()
  const held = new Map<string, { hold: BatchHold; tasks: Set<string> }>()
  for (const fact of facts) {
    if (fact.task !== null) {
      const before = tasks.get(fact.task)
      tasks.set(fact.task, {
        outcome: before?.outcome ?? null,
        rulings: before?.rulings ?? null,
        issue: fact.issue ?? before?.issue ?? null
      })
    }
    for (const { task, issue, outcome, rulings } of fact.outcomes) {
      tasks.set(task, { issue: issue ?? tasks.get(task)?.issue ?? null, outcome, rulings })
    }
    if (fact.refusal !== null) {
      const entry = refused.get(fact.refusal) ?? { refusals: 0, tasks: new Set<string>() }
      entry.refusals += 1
      if (fact.task !== null) entry.tasks.add(fact.task)
      refused.set(fact.refusal, entry)
    }
    if (fact.task === null) continue
    for (const hold of fact.holds) {
      const entry = held.get(holdKey(hold)) ?? { hold, tasks: new Set<string>() }
      entry.tasks.add(fact.task)
      held.set(holdKey(hold), entry)
    }
  }

  const timeOf = (name: string, reason: string): Figure<string> => {
    const at = [...facts].reverse().find((fact) => fact.name === name)?.at
    return at === undefined ? unknown(reason) : known(at)
  }
  const tranche = facts.find((fact) => fact.tranche !== null)?.tranche
  return {
    batchId: first.batchId,
    traceId,
    tranche: tranche ? known(tranche) : unknown('no tranche recorded'),
    startedAt: timeOf(E.batchStarted, 'no batch start recorded'),
    endedAt: timeOf(E.batchCompleted, 'no batch completion recorded'),
    tasks: [...tasks]
      .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
      .map(([task, { issue, outcome, rulings }]) => ({
        task,
        issue,
        outcome: outcome === null ? unknown('no batch completion recorded') : known(outcome),
        rulings: rulings === null ? unknown('no batch completion recorded') : known(rulings)
      })),
    refusedStarts: Object.fromEntries(
      [...refused].map(([kind, entry]) => [kind, { refusals: entry.refusals, tasks: [...entry.tasks].sort() }])
    ),
    heldBack: [...held.values()].map(({ hold, tasks: of }) => ({ ...hold, tasks: [...of].sort() })),
    facts
  }
}

/** The summary of one batch's records, or `null` when they hold no batch event. */
export function summarizeBatch(records: readonly OtelRecord[]): BatchSummary | null {
  const traceId = records.find(isBatchRecord)?.traceId
  return traceId === undefined ? null : summarizeBatchFacts(traceId, batchFacts(records))
}

/** The figures over batches. A task is told apart by its tranche and id, so two batches of one tranche count it once. */
export function batchFigures(summaries: readonly BatchSummary[]): BatchFigures {
  const refused = new Map<string, { refusals: number; tasks: Set<string> }>()
  const held = new Map<string, { type: 'check' | 'status'; name: string; tasks: Set<string> }>()
  for (const summary of summaries) {
    const tranche = summary.tranche.known ? summary.tranche.value : summary.batchId
    const taskKey = (task: string): string => JSON.stringify([tranche, task])
    for (const [kind, { refusals, tasks }] of Object.entries(summary.refusedStarts)) {
      const entry = refused.get(kind) ?? { refusals: 0, tasks: new Set<string>() }
      entry.refusals += refusals
      for (const task of tasks) entry.tasks.add(taskKey(task))
      refused.set(kind, entry)
    }
    for (const hold of summary.heldBack) {
      if (hold.type === 'reason') continue
      const entry = held.get(holdKey(hold)) ?? { type: hold.type, name: hold.name, tasks: new Set<string>() }
      for (const task of hold.tasks) entry.tasks.add(taskKey(task))
      held.set(holdKey(hold), entry)
    }
  }
  const times = summaries.flatMap((summary) => summary.facts.map((fact) => fact.at)).sort()
  const startOf = (summary: BatchSummary): string => summary.facts[0]?.at ?? ''
  return {
    batches: summaries.length,
    ended: summaries.filter((summary) => summary.endedAt.known).length,
    from: times[0] === undefined ? unknown('no batch read') : known(times[0]),
    to: times.length === 0 ? unknown('no batch read') : known(times[times.length - 1] as string),
    refusedStarts: Object.fromEntries(
      [...refused]
        .sort(([a], [b]) => compareText(a, b))
        .map(([kind, entry]) => [kind, { refusals: entry.refusals, tasks: entry.tasks.size }])
    ),
    heldBack: [...held.values()]
      .map(({ type, name, tasks }) => ({ type, name, tasks: tasks.size }))
      .sort((a, b) => b.tasks - a.tasks || compareText(a.name, b.name) || compareText(a.type, b.type)),
    list: [...summaries]
      .sort((a, b) => compareText(startOf(a), startOf(b)) || compareText(a.batchId, b.batchId))
      .map(({ batchId, tranche, startedAt, endedAt }) => ({ batchId, tranche, startedAt, endedAt }))
  }
}
