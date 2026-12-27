import { classifyDocumentationSource } from '@attalabs/harness/issue-documentation'
import type { RoundView, TaskView, TokensView } from '@vinaya/mission-control'
import { countText, elapsedBetween, elapsedSince } from '../lib/format'

// What the drawer and the task page both work out from a task, once, so the two never say different things about it.

/** The tracker address a task may link to: a web address that carries no user name or password. */
export function trackerHref(address: TaskView['trackerUrl']): string | null {
  if (!address) return null
  const source = classifyDocumentationSource(address)
  if (source.kind !== 'url') return null
  try {
    const url = new URL(source.url)
    return url.username || url.password ? null : source.url
  } catch {
    return null
  }
}

/** How long the run has gone on: to the time it ended ready, else to now; unknown for a finished run with no such time. */
export function runningMs(task: TaskView, now: number): number | null {
  if (task.readyAt != null) return elapsedBetween(task.startedAt, task.readyAt)
  const ended = task.state === 'ready_to_merge' || task.state === 'merged' || task.state === 'closed'
  return ended ? null : elapsedSince(now, task.startedAt)
}

/** How long a round took, or has taken so far while it is the open one of a running task; `null` when not known. */
export function roundLasted(task: TaskView, round: RoundView, now: number): number | null {
  if (round.wallMs !== null) return round.wallMs
  const open = round.outcome === null && task.state === 'running' && task.rounds.every((other) => other.n <= round.n)
  return open && round.startedAt !== null ? elapsedSince(now, round.startedAt) : null
}

/** The moment a turn still at work is counted up to: now, or `null` once the task runs no more and no end will come. */
export function countedTo(task: TaskView, now: number): number | null {
  return task.state === 'running' ? now : null
}

/** How long the task has waited on a person: its finished waits and the one it is in. */
export function waitedMs(task: TaskView, now: number): number | null {
  const waiting = task.state !== 'running' && task.state !== 'merged' && task.state !== 'closed'
  const open = waiting ? elapsedSince(now, task.attentionSince) : 0
  return task.waitedMs == null || open === null ? null : task.waitedMs + open
}

/**
 * The tokens the Log holds, whether some are missing, and how many turns miss their count: `null` when the Log does not
 * say, as for a seat that started and recorded nothing.
 */
export type TokenCount = { known: number | null; partial: boolean; uncounted: number | null }

/** A count with, in words, what it leaves out. */
export function tokenWords({ known, partial, uncounted }: TokenCount): string {
  if (known === null) return 'not counted'
  if (!partial) return countText(known)
  const turns = uncounted === null ? 'some turns' : `${countText(uncounted)} ${uncounted === 1 ? 'turn' : 'turns'}`
  return `${countText(known)}, ${turns} not counted`
}

function countOf(usage: TokensView[string] | undefined): TokenCount {
  const { input, output, unknownTurns } = usage ?? { input: null, output: null, unknownTurns: 0 }
  const partial = input == null || output == null || unknownTurns > 0
  return {
    known: input == null && output == null ? null : (input ?? 0) + (output ?? 0),
    partial,
    uncounted: partial && unknownTurns === 0 ? null : unknownTurns
  }
}

/** A round's tokens by seat: every seat that recorded some, and every seat that started and recorded none. */
export function roundTokens(round: RoundView): { role: string; count: TokenCount }[] {
  const usage = new Map(Object.entries(round.tokens ?? {}))
  const roles = new Set(usage.keys())
  for (const { seat, state } of round.seats) {
    if (state !== 'not_started') roles.add(seat)
  }
  return Array.from(roles, (role) => ({ role, count: countOf(usage.get(role)) }))
}

/** The task's tokens, those recorded without a round included; partial when any turn, seat or round misses its count. */
export function taskTokens({ tokens, rounds }: Pick<TaskView, 'tokens' | 'rounds'>): TokenCount {
  const total: TokenCount = { known: null, partial: false, uncounted: 0 }
  for (const round of rounds) {
    const rows = roundTokens(round)
    const missed = round.seats.some(
      ({ seat, state, endedAt }) =>
        (endedAt != null || state === 'done' || state === 'changes_requested') && !Object.hasOwn(tokens, seat)
    )
    total.partial ||= missed || rows.length === 0 || rows.some(({ count }) => count.partial)
    if (missed || rows.length === 0 || rows.some(({ count }) => count.uncounted === null)) total.uncounted = null
  }
  for (const usage of Object.values(tokens)) {
    const count = countOf(usage)
    total.partial ||= count.partial
    total.uncounted = total.uncounted === null || count.uncounted === null ? null : total.uncounted + count.uncounted
    if (count.known !== null) total.known = (total.known ?? 0) + count.known
  }
  return total
}
