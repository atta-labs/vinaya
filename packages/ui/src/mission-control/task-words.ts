/**
 * What a task's row says and in which colour, worked out from the task alone. No React here, so each is tested as a
 * function.
 */
import type {
  AdviceSessionView,
  AdviceView,
  RanView,
  RoundView,
  TaskStateName,
  TaskView
} from '@vinaya/mission-control'
import type { StatisticsProcess } from '@vinaya/statistics'
import type { ActivityGlyphMark } from '../components/activity-glyph'
import type { StationAt } from '../components/station-tile'
import { STATUS_INK, statusOf } from '../components/status-table'
import { toneClasses } from '../components/typography/type-classes'
import { type AgeDetail, ageText, UNKNOWN_WORD, waitText } from '../lib/format'

/** The two advice sessions have their own titles and never enter the table of Log seats. */
export const ADVICE_AGENTS = [
  { role: 'advisor', title: 'Advisor', mark: 'advisor' },
  { role: 'checker', title: 'Advice check', mark: 'advice-check' }
] as const

/** The sessions to draw. One that never ran is not drawn as unknown; a check that has not started is left out. */
export function adviceAgents({ advisor, checker }: AdviceView) {
  const ran = advisor.state !== 'not_started' || advisor.startedAt != null || advisor.outcome != null
  const checked = checker.state !== 'not_started' || checker.startedAt != null || checker.outcome != null
  return ADVICE_AGENTS.filter(({ role }) => (role === 'advisor' ? ran : checked))
}

const ADVICE_VERDICTS = {
  ruling: 'Proposed a ruling',
  person: 'Left to a person',
  refused: 'Refused to answer',
  no_answer: 'No answer',
  holds: 'Answer holds',
  wrong: 'Answer is wrong',
  not_proven: 'Answer is unproven',
  unchecked: 'Answer was left unchecked'
}

const ADVICE_DECISIONS = {
  posted: 'Posted as the ruling',
  posted_changed: 'Changed and posted as the ruling',
  other_ruling: 'Posted a different ruling',
  accepted: 'Accepted the advice',
  dismissed: 'Dismissed the advice'
}

const NOT_ASKED_REASONS = {
  switched_off: 'the Advisor is switched off',
  not_set: 'the Advisor was not enabled for this run',
  no_question: 'there was no question to ask',
  person_only: 'the question requires a person',
  host_paused: 'the host paused Advisor requests',
  daily_limit: 'the daily limit was reached',
  agent_missing: 'the Advisor could not start',
  unreadable: 'information needed to ask could not be read'
}

function adviceWord(words: Readonly<Record<string, string>>, code: string | null | undefined): string {
  return code != null && Object.hasOwn(words, code) ? (words[code] ?? UNKNOWN_WORD) : UNKNOWN_WORD
}

export function adviceVerdict(session: AdviceSessionView): string {
  return adviceWord(ADVICE_VERDICTS, session.outcome)
}

export function adviceDecision(entry: AdviceView): string {
  return adviceWord(ADVICE_DECISIONS, entry.decision?.decision)
}

/** The decision in one word, for the right side of its row. */
export function adviceDecisionShort({ decision }: AdviceView): string {
  if (decision?.decision === 'accepted') return 'Accepted'
  if (decision?.decision === 'dismissed') return 'Dismissed'
  return decision && Object.hasOwn(ADVICE_DECISIONS, decision.decision) ? 'Ruled' : UNKNOWN_WORD
}

/** The recorded session state, with a completed session's verdict expressed in the existing glyph states. */
export function adviceGlyphState({ state, outcome }: AdviceSessionView): Seat['state'] {
  if (state !== 'done') return state
  switch (outcome) {
    case 'ruling':
    case 'holds':
      return 'done'
    case 'person':
      return 'needs_you'
    case 'no_answer':
      return 'no_word'
    case 'refused':
    case 'wrong':
    case 'not_proven':
    case 'unchecked':
      return 'changes_requested'
    default:
      return 'no_verdict'
  }
}

/** The one sentence under the reason of the current pause. */
export function adviceNotice({ asked, reason, advisor, checker }: AdviceView): string {
  if (!asked) {
    const why = adviceWord(NOT_ASKED_REASONS, reason)
    return why === UNKNOWN_WORD
      ? 'The Advisor was not asked, and the reason is unknown.'
      : `The Advisor was not asked because ${why}.`
  }
  if (advisor.outcome === 'person') return 'The Advisor says a person must decide.'
  if (advisor.outcome === 'no_answer' || advisor.state === 'no_word') return 'No answer came from the Advisor.'
  if (checker.outcome === 'holds') return 'A checked answer is ready.'
  if (checker.state === 'working') return 'The Advisor’s answer is being checked.'
  if (advisor.state === 'working') return 'The Advisor is at work.'
  return 'The Advisor’s answer was held back.'
}

/** The seat's agent icon by its recorded name. A seat with no icon of its own is the plain mark, never an invented icon. */
export function seatMark(seat: string): ActivityGlyphMark {
  switch (seat.toLowerCase()) {
    case 'developer':
      return 'developer'
    case 'code-reviewer':
    case 'code-review':
      return 'reviewer'
    case 'security':
    case 'security-reviewer':
      return 'security-reviewer'
    default:
      return 'dot'
  }
}

/** The flow a vibe task's runs are recorded under: reviews of chat work, outside the loop. */
const VIBE_FLOW = 'vibe'

/**
 * Whether the task is a vibe one, which records no round limit, stated confidence, engine or loop rules. A run whose
 * start was not read says no flow, so it is not taken for one; nor is a task with a recorded confidence, which only a
 * loop states, though the one start that was read is a vibe run's.
 */
export function isVibeTask(task: TaskView): boolean {
  return task.ran?.loop === VIBE_FLOW && task.rounds.every((round) => round.confidence == null)
}

/**
 * What ran the newest run of the workflow About names; `null` while no task here recorded one. The reading is of Vinaya
 * strict runs, so another workflow has none, and a vibe review is not one of them.
 */
export function latestRan(tasks: readonly TaskView[], workflow: StatisticsProcess): RanView | null {
  if (workflow !== 'vinaya-strict') return null
  let newest: TaskView | null = null
  for (const task of tasks)
    if (task.ran && task.ran.loop !== VIBE_FLOW && (newest === null || (task.startedAt ?? 0) > (newest.startedAt ?? 0)))
      newest = task
  return newest?.ran ?? null
}

const TASK_WORD = 'Task'

/** A planned task's title: its group and number, and maybe a change type, before the sentence a person reads. */
const TITLE_PREFIX = /^\[[^\]]+\]\s+\d+\s+[—–-]\s+(?=\S)/
const CHANGE_TYPE = /^[A-Za-z]+(?:\([^)]*\))?!?:\s+(?=\S)/

/** The recorded title without the code name in front of it, so the sentence comes first; else the task by its number. */
export function taskSentence(title: string | null, task: number): string {
  return title === null ? `${TASK_WORD} ${task}` : title.replace(TITLE_PREFIX, '').replace(CHANGE_TYPE, '')
}

/**
 * Whether nothing has run the task yet, as the server says: it is starting, or its start failed. Its page and panel then
 * show its now line where the rounds stand, and no fact still unknown. A task that only lacks facts is not one.
 */
export function notBegun(task: TaskView): boolean {
  return task.start !== undefined
}

/** `<word> <age>` for a state that counts from a known time; an unknown time reads `<word> unknown`, never zero. */
function sinceText(now: number, word: string, since: number | null | undefined, detail?: AgeDetail): string {
  return `${word} ${waitText(now, since ?? null, detail)}`
}

/** What the last sign says, by the task's state, from the times the task view carries. */
export function lastSignText(now: number, task: TaskView, detail?: AgeDetail): string {
  switch (task.state) {
    case 'needs_you':
      return sinceText(now, 'waiting', task.attentionSince, detail)
    case 'presumed_dead':
      return sinceText(now, 'silent', task.lastSign, detail)
    case 'ready_to_merge':
      return sinceText(now, 'ready', task.readyAt, detail)
    case 'merged':
      return sinceText(now, 'merged', task.prStateSince, detail)
    case 'closed':
      return sinceText(now, 'closed', task.prStateSince, detail)
    case 'running':
    case 'stopped_itself':
    case 'needs_a_look':
      return ageText(now, task.lastSign, detail)
  }
}

/** Amber when the server says the task has been quiet too long, red when it presumes the loop dead; never counted here. */
/** The head of the notice over a task that is not waiting on a ruling: its own state, and for how long when known. */
export function waitingHead(task: TaskView, now: number): string {
  const word = task.state === 'presumed_dead' ? 'PRESUMED DEAD' : 'STOPPED ITSELF'
  return task.attentionSince === null ? word : `${word} · ${waitText(now, task.attentionSince)}`
}

export function lastSignTone(task: TaskView): 'amber' | 'red' | 'none' {
  if (task.state === 'presumed_dead') return 'red'
  return task.amber ? 'amber' : 'none'
}

export function lastSignClass(task: TaskView): string {
  const tone = lastSignTone(task)
  return tone === 'red' ? 'text-destructive' : tone === 'amber' ? toneClasses.warning : 'text-muted-foreground'
}

/** The now line's colour, by the server's state and amber flag. A running line is plain ink until the server flags it. */
export function nowClass(task: TaskView): string {
  if (task.state === 'running') return task.amber ? toneClasses.warning : 'text-foreground'
  if (task.state === 'closed') return task.amber ? toneClasses.warning : STATUS_INK['muted-foreground']
  if (task.state === 'merged') return 'text-chart-5'
  return statusOf('task', task.state).ink
}

/** The edge of a task a person should look at; the state icon and the words say it too. */
export const ROW_EDGES: Partial<Record<TaskStateName, string>> = {
  needs_you: 'ring-1 ring-inset ring-warning/55',
  presumed_dead: 'ring-1 ring-inset ring-destructive/55'
}

export type Seat = RoundView['seats'][number]

const STATION_AT: Record<Seat['state'], StationAt> = {
  not_started: 'idle',
  working: 'working',
  done: 'done',
  changes_requested: 'back',
  needs_you: 'waiting',
  no_word: 'quiet',
  no_verdict: 'finished'
}

/** The state the reviewers' one tile takes: what most needs a look wins; done only once every one of them is. */
export function stationOf(seats: Seat[]): StationAt {
  const has = (state: Seat['state']) => seats.some((seat) => seat.state === state)
  const first = (['needs_you', 'working', 'changes_requested', 'no_word'] as const).find(has)
  if (first) return STATION_AT[first]
  if (seats.every((seat) => seat.state === 'done')) return 'done'
  return has('no_verdict') ? 'finished' : 'idle'
}

/** A round's word under its stations: the outcome recorded, else what the task says of its latest round. */
export function roundStatus(task: TaskView, round: RoundView, latest: boolean): { word: string; ink: string } {
  if (latest && task.state === 'needs_you') return { word: 'Waiting on you', ink: toneClasses.warning }
  if (round.outcome) return statusOf('round', round.outcome)
  return { word: latest && task.state === 'running' ? 'Open' : 'No verdict', ink: STATUS_INK['muted-foreground'] }
}

/** A task whose work is over, or waits only for a merge, has no rounds left to speak of. */
const OVER: ReadonlySet<TaskStateName> = new Set(['ready_to_merge', 'merged', 'closed'])

const latestRound = (task: TaskView): number => Math.max(0, ...task.rounds.map((round) => round.n))

/** Which round the task is at, as the Clock view says it. A vibe task has no round limit, so none is named. */
export function clockRound(task: TaskView): string {
  const last = latestRound(task)
  if (isVibeTask(task)) return last === 0 ? 'No round yet' : `Round ${last}`
  return `Round ${last} of ${task.roundLimit ?? UNKNOWN_WORD}`
}

/**
 * The rounds the limit still allows, on a wide board; on a narrow one, which round of how many. A vibe task has no
 * limit, so both say which round it is at, and neither says anything before its first round.
 */
export function roundBudget(task: TaskView): { left: string; of: string } | null {
  if (OVER.has(task.state)) return null
  const last = latestRound(task)
  if (isVibeTask(task)) return last === 0 ? null : { left: `Round ${last}`, of: `Round ${last}` }
  const limit = task.roundLimit ?? null
  if (limit === null) return { left: 'round limit unknown', of: `Round ${last}, limit unknown` }
  const left = Math.max(0, limit - last)
  return {
    left: left === 0 ? 'no rounds left' : `${left} ${left === 1 ? 'round' : 'rounds'} left`,
    of: `Round ${last} of ${limit}`
  }
}

export const PULL_REQUEST_WORDS = {
  in_review: 'In review',
  approved: 'Approved',
  merged: 'Merged',
  closed: 'Closed'
} as const
