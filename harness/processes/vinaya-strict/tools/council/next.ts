/**
 * Whether an investigation is due, and which finding of lost time it is on (`council.md`). A pure function: no I/O, no
 * clock. The losses are those `computeFindings` measures over the runs that ended after a moment; a run with no
 * recorded end adds only its stop that has not ended.
 */

import { computeFindings, type FindingKind, type FindingsThresholds } from '@harness/kernel/telemetry/findings/findings'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import { findingId } from './store'

const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS
/** A stop that has not ended is counted to this long after it began: a killed run never records an end. */
const OPEN_STOP_MS = DAY_MS
const MINUTE_MS = 60_000

export type ChoiceInput = {
  readonly summaries: readonly RunSummary[]
  readonly thresholds: FindingsThresholds
  /** The moment the records began to be read. */
  readonly now: number
  /** The last start of any investigation; `null` before the first. */
  readonly lastStart: number | null
  /** By `findingId`, when each finding was last looked into. */
  readonly lookedInto: ReadonlyMap<string, number>
  /** How many merged tasks make an investigation due. */
  readonly merges: number
  /** How many lost minutes make an investigation due, and the least a picked finding lost. */
  readonly minutes: number
}

export type Choice =
  | { readonly kind: 'not-due'; readonly merged: number; readonly missing: number }
  | { readonly kind: 'nothing' }
  | { readonly kind: 'pick'; readonly finding: FindingKind; readonly key: string; readonly minutes: number }

type OpenStop = { readonly id: string; readonly group: string; readonly start: number }

const timeOf = (figure: { known: true; value: string } | { known: false } | undefined): number | null => {
  const time = figure?.known ? Date.parse(figure.value) : Number.NaN
  return Number.isFinite(time) ? time : null
}

/** The tasks whose change merged after `since`: each change counts from its first recorded merge. */
function mergedTasks(summaries: readonly RunSummary[], since: number): number {
  const changes = new Map<string, { task: string; at: number }>()
  for (const run of summaries) {
    const at = timeOf(run.mergedAt)
    if (at === null || !run.workRef.known) continue
    const change = run.pullRequestNumber.known ? `change:${run.pullRequestNumber.value}` : `task:${run.workRef.value}`
    const held = changes.get(change)
    if (held === undefined || at < held.at) changes.set(change, { task: run.workRef.value, at })
  }
  return new Set([...changes.values()].filter((c) => c.at > since).map((c) => c.task)).size
}

/** The stops that have not ended, of the runs with no recorded end, each under the key its stop time is found by. */
function openStops(summaries: readonly RunSummary[]): OpenStop[] {
  return summaries.flatMap((run) => {
    if (run.endedAt.known || !run.pauseEntries?.known) return []
    const group = run.workRef.known ? `task:${run.workRef.value}` : `run:${run.traceId}`
    /** The verified cause an earlier pause of the same round, why and cause left, for one raised again. */
    const verified = new Map<string, string>()
    return run.pauseEntries.value.flatMap((entry): OpenStop[] => {
      const same = JSON.stringify([entry.round, entry.why, entry.cause])
      const cause = entry.verifiedCause ?? (entry.raisedAgain ? verified.get(same) : undefined)
      if (cause !== undefined) verified.set(same, cause)
      const start = timeOf(entry.startedAt)
      if (start === null || entry.end === undefined || entry.end.known) return []
      return [{ id: findingId('stop-time', `stop-time:${cause ?? entry.cause}`), group, start }]
    })
  })
}

/** The time the open stops of one finding took after `from`, overlaps within one task counted once. */
function openMs(stops: readonly OpenStop[], from: number, now: number): number {
  const through = new Map<string, number>()
  let total = 0
  for (const stop of [...stops].sort((a, b) => a.start - b.start)) {
    const end = Math.min(now, stop.start + OPEN_STOP_MS)
    const start = Math.max(from, stop.start, through.get(stop.group) ?? Number.NEGATIVE_INFINITY)
    if (end <= start) continue
    total += end - start
    through.set(stop.group, end)
  }
  return total
}

export function chooseFinding(input: ChoiceInput): Choice {
  const { summaries, now, lastStart } = input
  const weekAgo = now - WEEK_MS
  const computed = new Map<number, Map<string, { kind: FindingKind; key: string; minutes: number }>>()
  /** The losses of the runs that ended after `from`, by `findingId`. Each run counts whole. */
  const lossesAfter = (from: number) => {
    let losses = computed.get(from)
    if (losses === undefined) {
      const ended = summaries.filter((run) => (timeOf(run.endedAt) ?? Number.NEGATIVE_INFINITY) > from)
      losses = new Map(
        computeFindings(ended, {}, input.thresholds).findings.flatMap((f) =>
          f.loss === undefined
            ? []
            : [[findingId(f.kind, f.key), { kind: f.kind, key: f.key, minutes: f.loss.knownMinutes }] as const]
        )
      )
      computed.set(from, losses)
    }
    return losses
  }
  const open = openStops(summaries)
  const openOf = (id: string) => open.filter((stop) => stop.id === id)
  const costAfter = (id: string, from: number): number =>
    (lossesAfter(from).get(id)?.minutes ?? 0) + openMs(openOf(id), from, now) / MINUTE_MS

  const ids = new Set([...lossesAfter(weekAgo).keys(), ...open.map((stop) => stop.id)])
  const since = (id: string): number => Math.max(weekAgo, input.lookedInto.get(id) ?? weekAgo)

  const merged = mergedTasks(summaries, lastStart ?? weekAgo)
  const lostEnough = (): boolean =>
    [...ids].some((id) => costAfter(id, Math.max(since(id), lastStart ?? weekAgo)) >= input.minutes)
  if (merged < input.merges && !lostEnough()) return { kind: 'not-due', merged, missing: input.merges - merged }

  const [picked] = [...ids]
    .map((id) => ({ id, minutes: costAfter(id, since(id)) }))
    .filter((c) => c.minutes >= input.minutes)
    .sort((a, b) => b.minutes - a.minutes || (a.id < b.id ? -1 : 1))
  if (picked === undefined) return { kind: 'nothing' }
  const [finding = '', key = ''] = picked.id.split('\u0000')
  return { kind: 'pick', finding: finding as FindingKind, key, minutes: picked.minutes }
}
