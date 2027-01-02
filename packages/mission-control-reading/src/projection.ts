import { createHash } from 'node:crypto'
import { classifyDocumentationSource } from '@harness/kernel/issue-documentation'
import { terminalText } from '@harness/workflow/tools/record-lines'
import {
  type AdviceEntry,
  type AdviceSession,
  type FeedLine,
  type FindingCounts,
  type RoleTokens,
  type RoundPicture,
  type TaskPicture,
  terminalCutoff,
  terminalEnd,
  terminalEntriesAfter,
  terminalTestCount,
  type TerminalEntry
} from '@harness/workflow/tools/mission-control/picture'
import type {
  AdviceSessionView,
  AdviceView,
  CoverageView,
  FindingCountsView,
  RepositoryView,
  RoundView,
  StatusView,
  StoryEntryView,
  TaskView,
  TerminalLineView,
  TerminalPageView,
  TokensView
} from '@vinaya/mission-control'
import {
  ADVICE_PER_ROUND_MAX,
  FINDING_SEVERITIES_MAX,
  FINDING_SEVERITY_PATTERN,
  isPullRequestUrl,
  REVIEWER_ROLES_MAX,
  ROLES_PER_ROUND_MAX,
  ROUND_LIMIT_MAX,
  SEATS_PER_ROUND_MAX,
  TURNS_PER_SEAT_MAX,
  STORY_PER_TASK_MAX,
  TASKS_PER_REPOSITORY_MAX,
  TERMINAL_PAGE_MAX,
  TEXT_MAX
} from '@vinaya/mission-control'
import type { RepositorySnapshot } from './picture-service'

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

function counts(value: FindingCounts | null): FindingCountsView | null {
  return value === null
    ? null
    : {
        blocking: value.blocking,
        nonBlocking: value.nonBlocking,
        unclassified: value.unclassified,
        severities: Object.fromEntries(
          Object.entries(value.severities)
            .filter(([name]) => FINDING_SEVERITY_PATTERN.test(name))
            .slice(0, FINDING_SEVERITIES_MAX)
        )
      }
}

/** Tokens by role copied field by field; unknown stays `null`, and no more than the bound's roles are sent. */
function tokensView(tokens: Record<string, RoleTokens> | undefined, max: number): TokensView {
  const view: TokensView = {}
  for (const [role, t] of Object.entries(tokens ?? {}).slice(0, max)) {
    view[text(role)] = { input: t.input, output: t.output, unknownTurns: t.unknownTurns }
  }
  return view
}

function adviceSessionView(session: AdviceSession): AdviceSessionView {
  return {
    state: session.state,
    agent: nullableText(session.agent),
    model: nullableText(session.model),
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    durationMs: session.durationMs,
    inputTokens: session.inputTokens,
    outputTokens: session.outputTokens,
    cacheReadInputTokens: session.cacheReadInputTokens,
    outcome: session.outcome,
    reason: session.reason
  }
}

/** The question's key and the advice's id stay on the server. */
function adviceView(entry: AdviceEntry): AdviceView {
  return {
    asked: entry.asked,
    reason: entry.reason,
    open: entry.open,
    advisor: adviceSessionView(entry.advisor),
    checker: adviceSessionView(entry.checker),
    decision: entry.decision ? { decision: entry.decision.decision, at: entry.decision.at } : null
  }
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
    seats: round.seats.slice(0, SEATS_PER_ROUND_MAX).map((s) => ({
      seat: text(s.seat),
      state: s.state,
      startedAt: s.startedAt ?? null,
      endedAt: s.endedAt ?? null,
      ...(s.turns
        ? {
            turns: s.turns
              .slice(-TURNS_PER_SEAT_MAX)
              .map(({ state, startedAt, endedAt }) => ({ state, startedAt, endedAt }))
          }
        : {})
    })),
    confidence: round.confidence?.value ?? null,
    reviewers: round.reviewers.map((r) => ({
      role: text(r.role),
      outcome: r.outcome,
      blocking: r.blocking,
      findings: counts(r.findings),
      shared: r.shared
    })),
    findings: counts(round.findings),
    tokens: tokensView(round.tokens, ROLES_PER_ROUND_MAX),
    ...(round.advice ? { advice: round.advice.slice(-ADVICE_PER_ROUND_MAX).map(adviceView) } : {})
  }
}

/** The opaque identity of a story entry: a hash of the source event's own identity, the same on every replay and reconnect. */
export function storyId(identity: string): string {
  return createHash('sha256').update(`vinaya-brain:story:${identity}`).digest('hex').slice(0, 24)
}

function storyEntry(line: FeedLine): StoryEntryView {
  return {
    id: storyId(line.id),
    at: line.at > 0 ? line.at : null,
    kind: line.kind,
    text: text(line.text),
    personNeeded: line.personNeeded,
    command: nullableText(line.command),
    lengthMs: line.lengthMs ?? null
  }
}

/** The zone of the machine this server runs on, as that machine's own clock settings give it; UTC when it names none. */
export function machineTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/**
 * A feed in the order of its recorded times, oldest first. Entries with no recorded time keep the place they arrived
 * in; the timed entries fill the remaining places in time order, ties kept in arrival order.
 */
function inTimeOrder(feed: readonly FeedLine[]): FeedLine[] {
  const timed = feed.filter((line) => line.at > 0).sort((a, b) => a.at - b.at)
  let next = 0
  return feed.map((line) => (line.at > 0 ? (timed[next++] as FeedLine) : line))
}

function trackerLink(value: string | null | undefined): string | null {
  if (value == null) return null
  const source = classifyDocumentationSource(value)
  if (source.kind !== 'url') return null
  const url = URL.parse(source.url)
  return url?.username || url?.password ? null : source.url
}

export function taskView(task: TaskPicture, timeZone: string = machineTimeZone()): TaskView {
  const tokens: TaskView['tokens'] = {}
  for (const [role, t] of Object.entries(task.tokens)) {
    tokens[role] = { input: t.input, output: t.output, unknownTurns: t.unknownTurns }
  }
  return {
    task: task.task,
    title: nullableText(task.title),
    // A refused start is not sent: its task is drawn as any other.
    ...(task.signals.start && task.signals.start.as !== 'refused' ? { start: task.signals.start.as } : {}),
    trackerUrl: trackerLink(task.trackerUrl),
    tracker: task.tracker ?? null,
    group: task.group ?? null,
    milestone: task.milestone ?? null,
    sources: (task.sources ?? []).filter((source) => classifyDocumentationSource(source).kind !== 'unresolvable'),
    startedAt: task.startedAt ?? null,
    // A limit beyond the wire bound is sent as unknown, so the page never refuses a frame over it.
    roundLimit:
      task.roundLimit != null && task.roundLimit >= 1 && task.roundLimit <= ROUND_LIMIT_MAX ? task.roundLimit : null,
    ran: task.ran
      ? {
          release: nullableText(task.ran.release),
          engine: nullableText(task.ran.engine),
          loop: nullableText(task.ran.loop),
          rules: nullableText(task.ran.rules)
        }
      : null,
    readyAt: task.readyAt ?? null,
    waitedMs: task.waitedMs ?? 0,
    state: task.state,
    amber: task.amber,
    reason: nullableText(task.reason),
    decision: nullableText(task.decision),
    pr: task.pr,
    prUrl: isPullRequestUrl(task.prUrl) ? task.prUrl : null,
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
    timeZone,
    story: inTimeOrder(task.feed).slice(-STORY_PER_TASK_MAX).map(storyEntry),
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
    recordName: terminalWords(terminalText(line.recordName), root),
    position: line.position,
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
  const tests = terminalTestCount(task)
  const lines: TerminalLineView[] = []
  for (const line of terminalEntriesAfter(task, after)) {
    lines.push(terminalLine(line, root))
    if (lines.length === TERMINAL_PAGE_MAX) break
  }
  const cutoff = terminalCutoff(task)
  const next = lines.at(-1)?.n ?? Math.max(after, cutoff)
  return {
    lines,
    // A cursor inside the dropped stretch moves past it, so the same left-out lines are declared once.
    next,
    more: next < terminalEnd(task),
    leftOut: Math.max(0, cutoff - after),
    ...(tests === null ? {} : { tests }),
    ...(task.terminalRevision === undefined ? {} : { revision: task.terminalRevision })
  }
}

export function statusView(snapshot: RepositorySnapshot): StatusView {
  const { live, connection, reason, holdsNoTask } = snapshot.status
  return { live, connection, reason: nullableText(reason), ...(holdsNoTask ? { holdsNoTask } : {}) }
}

export function coverageView(snapshot: RepositorySnapshot): CoverageView {
  return {
    complete: snapshot.coverage.complete,
    limits: snapshot.coverage.limits.map((l) => ({ kind: l.kind, detail: text(l.detail) }))
  }
}

/** One repository under its opaque wire id. The local root path never appears. */
export function repositoryView(
  id: string,
  snapshot: RepositorySnapshot,
  timeZone: string = machineTimeZone()
): RepositoryView {
  return {
    id,
    remote: snapshot.remote,
    status: statusView(snapshot),
    coverage: coverageView(snapshot),
    timeZone,
    tasks: snapshot.picture.tasks.slice(0, TASKS_PER_REPOSITORY_MAX).map((task) => taskView(task, timeZone))
  }
}
