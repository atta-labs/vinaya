import { createHash } from 'node:crypto'
import { win32 } from 'node:path'
import type {
  FeedLine,
  FindingCounts,
  RoundPicture,
  TaskPicture,
  TerminalEntry
} from '../../../../harness/processes/vinaya-strict/tools/mission-control/picture.ts'
import type {
  CoverageView,
  FindingCountsView,
  RepositoryView,
  RoundView,
  StatusView,
  StoryEntryView,
  TaskView,
  TerminalLineView,
  TerminalPageView
} from '../lib/mission-control-protocol.ts'
import {
  REVIEWER_ROLES_MAX,
  SEATS_PER_ROUND_MAX,
  STORY_PER_TASK_MAX,
  TASKS_PER_REPOSITORY_MAX,
  TERMINAL_PAGE_MAX,
  TEXT_MAX
} from '../lib/mission-control-protocol.ts'
import type { RepositorySnapshot } from './picture-service.ts'

/**
 * The browser-safe projection: an explicit allowlist of presentation fields, built field by field. The internal task
 * picture is never spread onto the wire — it carries gate reads (recorded payloads), the feed's narration, machine
 * names, loop identities and the terminal lines. A field reaches the page only by being named below. The terminal
 * lines, with each step's file or command, reach it only through `terminalPage`, which the terminal endpoint serves.
 */

function text(value: string): string {
  return value.length > TEXT_MAX ? `${value.slice(0, TEXT_MAX - 3)}...` : value
}
const nullableText = (value: string | null): string | null => (value === null ? null : text(value))

const CREDENTIAL_PARAMETER =
  /(?:^|[_-])(?:authorization|token|secret|password|passwd|credentials?|signature|sig)(?:$|[_-])|^(?:oauth|api|access|client|private)[_-]?(?:key|token|secret)$/i

/** Keep filesystem locators and credentials out of the task frame. */
function trackerAddress(value: string | null): string | null {
  if (value === null || value.length > TEXT_MAX || !/^https?:/i.test(value) || value.includes('<redacted>')) return null
  const address = URL.parse(value)
  if (!address || (address.protocol !== 'https:' && address.protocol !== 'http:')) return null
  if (address.username || address.password) return null
  const fragmentParams = new URLSearchParams(address.hash.slice(1))
  for (const params of [address.searchParams, fragmentParams]) {
    for (const name of params.keys()) {
      if (CREDENTIAL_PARAMETER.test(name)) return null
    }
  }
  return value
}

/** Only repository-relative paths belong in the source disclosure. */
function isSourcePath(source: string): boolean {
  const path = source.trim()
  return (
    path.length > 0 &&
    !win32.isAbsolute(path) &&
    !path.startsWith('~') &&
    !/^[a-z][a-z0-9+.-]*:/i.test(path) &&
    !path.includes('://') &&
    !path.split(/[/\\]/).includes('..')
  )
}

function counts(value: FindingCounts | null): FindingCountsView | null {
  return value === null
    ? null
    : { blocking: value.blocking, nonBlocking: value.nonBlocking, unclassified: value.unclassified }
}

function roundView(round: RoundPicture): RoundView {
  return {
    n: round.n,
    startedAt: round.startedAt,
    endedAt: round.endedAt,
    wallMs: round.wallMs,
    outcome: round.outcome,
    checksGreen: round.checksGreen,
    agents: { ...round.agents },
    seats: round.seats.slice(0, SEATS_PER_ROUND_MAX).map((s) => ({ seat: text(s.seat), state: s.state })),
    confidence: round.confidence?.value ?? null,
    reviewers: round.reviewers.map((r) => ({
      role: text(r.role),
      outcome: r.outcome,
      blocking: r.blocking,
      shared: r.shared
    })),
    findings: counts(round.findings)
  }
}

/** The opaque identity of a story entry: a hash of the source event's own identity, the same on every replay and reconnect. */
export function storyId(identity: string): string {
  return createHash('sha256').update(`vinaya-studio:story:${identity}`).digest('hex').slice(0, 24)
}

function storyEntry(line: FeedLine): StoryEntryView {
  return {
    id: storyId(line.id),
    at: line.at > 0 ? line.at : null,
    kind: line.kind,
    text: text(line.text),
    personNeeded: line.personNeeded,
    command: nullableText(line.command)
  }
}

export function taskView(task: TaskPicture): TaskView {
  const tokens: TaskView['tokens'] = {}
  for (const [role, t] of Object.entries(task.tokens)) {
    tokens[role] = { input: t.input, output: t.output, unknownTurns: t.unknownTurns }
  }
  return {
    task: task.task,
    title: nullableText(task.title),
    trackerUrl: trackerAddress(task.trackerUrl),
    tracker: nullableText(task.tracker),
    group: nullableText(task.group),
    milestone: nullableText(task.milestone),
    sources: task.sources.filter(isSourcePath).map(text),
    state: task.state,
    amber: task.amber,
    reason: nullableText(task.reason),
    decision: nullableText(task.decision),
    pr: task.pr,
    prState: task.prState,
    prStateSince: task.prStateSince,
    nowLine: text(task.nowLine),
    lastSign: task.lastSign,
    whoActs: text(task.whoActs),
    command: nullableText(task.command),
    model: nullableText(task.model),
    machine: nullableText(task.machine),
    reviewerRoles: task.reviewerRoles.slice(0, REVIEWER_ROLES_MAX).map(text),
    attentionSince: task.attentionSince !== null && task.attentionSince > 0 ? task.attentionSince : null,
    story: task.feed.slice(-STORY_PER_TASK_MAX).map(storyEntry),
    rounds: task.rounds.map(roundView),
    tokens
  }
}

/** A terminal text with the repository's own folder taken out, as the shell follower shows it, then cut to the bound. */
function terminalWords(value: string, root: string): string {
  const local = root.length > 1 ? value.split(`${root}/`).join('').split(root).join('.') : value
  return text(local)
}

function terminalLine(line: TerminalEntry, root: string): TerminalLineView {
  return {
    n: line.n,
    at: line.at,
    mark: line.mark,
    seat: terminalWords(line.seat, root),
    round: line.round,
    words: terminalWords(line.words, root),
    detail: line.detail === null ? null : terminalWords(line.detail, root)
  }
}

/**
 * One page of a task's terminal lines after the cursor `after`, oldest first and at most `TERMINAL_PAGE_MAX`. Lines
 * after the cursor that the task's bound already dropped are counted in `leftOut`, never passed over in silence. Each
 * line is built field by field, its texts cut at `TEXT_MAX`, and the repository's own folder never appears in them.
 */
export function terminalPage(task: TaskPicture, after: number, root: string): TerminalPageView {
  const pending = task.terminal.filter((line) => line.n > after)
  const lines = pending.slice(0, TERMINAL_PAGE_MAX).map((line) => terminalLine(line, root))
  return {
    lines,
    // A cursor inside the dropped stretch moves past it, so the same left-out lines are declared once.
    next: lines.at(-1)?.n ?? Math.max(after, task.terminalLeftOut),
    more: pending.length > lines.length,
    leftOut: Math.max(0, task.terminalLeftOut - after)
  }
}

export function statusView(snapshot: RepositorySnapshot): StatusView {
  const { live, connection, reason } = snapshot.status
  return { live, connection, reason: nullableText(reason) }
}

export function coverageView(snapshot: RepositorySnapshot): CoverageView {
  return {
    complete: snapshot.coverage.complete,
    limits: snapshot.coverage.limits.map((l) => ({ kind: l.kind, detail: text(l.detail) }))
  }
}

/** One repository under its opaque wire id, with its checked-out branch. The local root path never appears. */
export function repositoryView(id: string, snapshot: RepositorySnapshot): RepositoryView {
  return {
    id,
    remote: snapshot.remote,
    branch: nullableText(snapshot.branch),
    status: statusView(snapshot),
    coverage: coverageView(snapshot),
    tasks: snapshot.picture.tasks.slice(0, TASKS_PER_REPOSITORY_MAX).map(taskView)
  }
}
