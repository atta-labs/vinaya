import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk/catalogue'
import { createFolderSource, createReader, type OtelRecord, type ReaderUpdate } from '@attalabs/vinaya-log-sdk/reader'
import { CUSTOM_TEXT_MAX_LENGTH } from '@attalabs/vinaya-log-sdk/custom'
import { redact } from '@attalabs/vinaya-log-sdk/contract'
import { isProgressLine } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress.js'
import { lookupRole, registeredRoles } from '@harness/kernel/log/roles.js'
import type { Role } from '@harness/kernel/log/schema.js'
import {
  createFollowRenderer,
  type DriverLogLine,
  type FollowViewOptions,
  parseDriverLogLine,
  REFUSAL_WORDS_PREFIX
} from './follow-view.js'
import { emptyRecordMemory, rememberAgent, terminalText, translateRecord } from './record-lines.js'

type RunReader = { pull: () => Promise<ReaderUpdate> }

/**
 * Follow each matching run from the beginning, keeping its reader across polls.
 *
 * A discovery lists the folder and reads each run not yet known to belong to the task. A run it finds
 * matching moves to the poll, which owns it from then on, together with the records of that first read.
 * A poll reads only the runs already matched, so it never waits for a discovery.
 */
export function readTaskRuns(
  folder: string,
  issue: number,
  home: string,
  makeReader: (runId: string) => RunReader = (runId) =>
    // A Log SDK writer numbers its records from 1; a converted earlier writer from 0 reads as early, not missing.
    createReader(createFolderSource({ folder, runId, home }), { home, patience: 1, firstSequence: 1 })
) {
  const undecided = new Map<string, { reader: RunReader; gaps: ReaderUpdate['gaps'] }>()
  const seen = new Set<string>()
  const matched: RunReader[] = []
  let handedOver: { run: RunReader; records: OtelRecord[]; gaps: ReaderUpdate['gaps'] }[] = []
  const discover = async (): Promise<void> => {
    const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
      const runId = /^([A-Za-z0-9][A-Za-z0-9._-]*)~[A-Za-z0-9._-]+~\d{12}\.(?:logs|traces)\.jsonl$/.exec(name)?.[1]
      if (!runId || runId.includes('..') || seen.has(runId)) continue
      seen.add(runId)
      undecided.set(runId, { reader: makeReader(runId), gaps: [] })
    }
    for (const [runId, run] of [...undecided]) {
      const update = await run.reader.pull()
      // A run's work reference is fixed. An empty or torn first write can be retried.
      const refs = update.records.map((record) => record.attributes[A.workRef]).filter((ref) => ref != null)
      if (refs.length === 0) {
        run.gaps.push(...update.gaps)
        continue
      }
      undecided.delete(runId)
      if (refs.includes(String(issue)))
        handedOver.push({ run: run.reader, records: update.records, gaps: [...run.gaps, ...update.gaps] })
    }
  }
  const poll = async (): Promise<Pick<ReaderUpdate, 'records' | 'gaps'> | null> => {
    const batches: OtelRecord[][] = []
    const gaps: ReaderUpdate['gaps'] = []
    const arrived = handedOver
    handedOver = []
    for (const hand of arrived) {
      matched.push(hand.run)
      if (hand.records.length > 0) batches.push(hand.records)
      gaps.push(...hand.gaps)
    }
    const fresh = new Set(arrived.map((hand) => hand.run))
    for (const run of matched) {
      if (fresh.has(run)) continue
      const update = await run.pull()
      if (update.records.length > 0) batches.push(update.records)
      gaps.push(...update.gaps)
    }
    return matched.length > 0 ? { records: mergeRuns(batches), gaps } : null
  }
  return {
    discover,
    poll,
    /** One discovery, then one poll. */
    async pull(): Promise<Pick<ReaderUpdate, 'records' | 'gaps'> | null> {
      await discover()
      return poll()
    }
  }
}

/** Interleave runs without undoing the SDK's per-run ordering. */
function mergeRuns(batches: OtelRecord[][]): OtelRecord[] {
  const positions = batches.map(() => 0)
  const output: OtelRecord[] = []
  for (;;) {
    let next: OtelRecord | undefined
    let from = 0
    for (const [i, batch] of batches.entries()) {
      const candidate = batch[positions[i] ?? 0]
      if (candidate && (!next || BigInt(candidate.time) < BigInt(next.time))) {
        next = candidate
        from = i
      }
    }
    if (!next) return output
    output.push(next)
    positions[from] = (positions[from] ?? 0) + 1
  }
}

/** Two time-ordered line lists as one, each list keeping its own order; a line with no time stays where it is. */
function inTimeOrder(first: DriverLogLine[], second: DriverLogLine[]): DriverLogLine[] {
  const at = (line: DriverLogLine | undefined): number =>
    line !== undefined && 'at' in line ? line.at : Number.NEGATIVE_INFINITY
  const out: DriverLogLine[] = []
  let i = 0
  let j = 0
  while (i < first.length || j < second.length) {
    if (j >= second.length || (i < first.length && at(first[i]) <= at(second[j]))) out.push(first[i++] as DriverLogLine)
    else out.push(second[j++] as DriverLogLine)
  }
  return out
}

const word = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)
const timeOf = (record: OtelRecord): number => Number(BigInt(record.time) / 1_000_000n)

type Runner = Extract<DriverLogLine, { kind: 'runner' }>

/** Progress lines already shown, by their time in milliseconds; each stands for one copy still to come. */
type ShownLines = Map<number, string[]>

function noteShown(shown: ShownLines, at: number, words: string): void {
  const same = shown.get(at)
  if (same) same.push(words)
  else shown.set(at, [words])
}

/** Takes one shown line of that time out, if one matches: a line shown once covers one copy of it, never two. */
function takeShown(shown: ShownLines, at: number, matches: (words: string) => boolean): boolean {
  const same = shown.get(at)
  const index = same?.findIndex(matches) ?? -1
  if (!same || index < 0) return false
  same.splice(index, 1)
  if (same.length === 0) shown.delete(at)
  return true
}

/**
 * Whether a driver-log progress line and a record's words are the same line. The Log redacts what it records and cuts
 * a long text, ending it with `…`, so the driver's words are redacted the same way and a cut matches what it left out.
 */
function sameProgress(driver: string, recorded: string): boolean {
  const full = redact(driver, homedir())
  if (full === recorded) return true
  if (recorded.length < CUSTOM_TEXT_MAX_LENGTH - 1) return false
  const parts = recorded.split('…')
  const last = parts.pop() ?? ''
  let from = 0
  for (const [index, part] of parts.entries()) {
    const found = full.indexOf(part, from)
    if (found < 0 || (index === 0 && found !== 0)) return false
    from = found + part.length
  }
  return parts.length > 0 && full.length - last.length >= from && full.endsWith(last)
}

type Primary = Extract<DriverLogLine, { kind: 'primary' }>
type Step = { call: string; line: Primary }
type Detail = { at: number; call?: string; label: string; text: string; poll: number }

function escapeRecordLine(line: DriverLogLine): DriverLogLine {
  if (line.kind === 'primary') {
    return {
      ...line,
      words: terminalText(line.words),
      label: terminalText(line.label),
      ...(line.details ? { details: line.details.map(terminalText) } : {}),
      ...(typeof line.meta.reason === 'string'
        ? { meta: { ...line.meta, reason: terminalText(line.meta.reason) } }
        : {})
    }
  }
  if (line.kind === 'runner' || line.kind === 'step-detail') return { ...line, text: terminalText(line.text) }
  return line
}

export function createRecordFollow(options: FollowViewOptions) {
  const renderer = createFollowRenderer(options)
  // What the shared translation remembers of the records already read (`./record-lines.ts`).
  let memory = emptyRecordMemory()
  const previousSteps: Step[] = []
  let pending: Detail[] = []
  let owner: Primary | undefined
  let poll = 0
  // A runner that records no steps (the Engine today) still writes them to the driver log: those lines stand in
  // until a step record is seen. A live line waits one poll, so a step whose record is only late prints once.
  const titleRoles = new Map<string, Role>(
    registeredRoles().flatMap((name) => {
      const role = lookupRole(name)
      return role === undefined ? [] : [[role.title, name as Role] as const]
    })
  )
  let stepRecordsSeen = false
  let waitingSteps: { step: Step; poll: number }[] = []
  // A progress moment is a driver-log line and a record of the same time and words. Whichever is read first is shown;
  // the other is then recognized and left out.
  const shownDriverLines: ShownLines = new Map()
  const shownRecords: ShownLines = new Map()
  let waitingProgress: Runner[] = []

  function driverStep(line: Primary): Step | undefined {
    const call = word(line.meta.call)
    const role = titleRoles.get(line.label)
    if (!call || !role) return undefined
    return { call, line: { ...line, role, details: [] } }
  }

  /** One record through the shared translation; the memory it leaves is the next record's. */
  function translate(record: OtelRecord): { line: DriverLogLine; step?: Step } | undefined {
    const out = translateRecord(memory, record)
    memory = out.memory
    if (out.translation === undefined) return undefined
    const { line, call } = out.translation
    return call !== undefined && line.kind === 'primary' ? { line, step: { call, line } } : { line }
  }

  /** The driver log's step lines to show this poll: none once the run records its steps. */
  function driverSteps(raw: readonly string[], through: number, backlog: boolean): Step[] {
    for (const text of raw) {
      const line = parseDriverLogLine(text)
      if (line.kind !== 'primary' || line.at <= through) continue
      const step = driverStep(line)
      if (step) waitingSteps.push({ step, poll })
    }
    if (stepRecordsSeen) {
      waitingSteps = []
      return []
    }
    const ready = waitingSteps.filter((waiting) => backlog || waiting.poll < poll).map((waiting) => waiting.step)
    waitingSteps = waitingSteps.filter((waiting) => !(backlog || waiting.poll < poll))
    return ready
  }

  function attachDetails(raw: readonly string[], steps: Step[], through: number): DriverLogLine[] {
    if (!options.details) return []
    for (const text of raw) {
      const line = parseDriverLogLine(text)
      if (line.kind === 'primary') owner = line
      else if (line.kind === 'runner' || line.kind === 'untimed') owner = undefined
      else if (line.kind === 'detail' && owner) {
        // A detail the driver-log view already printed is not shown again; its full command never was.
        if (owner.at <= through && line.meta.command !== true) continue
        const call = word(line.meta.call) ?? word(owner.meta.call)
        pending.push({ at: owner.at, label: owner.label, text: line.text, poll, ...(call ? { call } : {}) })
      }
    }
    const trailing: DriverLogLine[] = []
    const candidates = [...previousSteps, ...steps]
    const fresh = new Set(steps)
    pending = pending.filter((detail) => {
      let match: Step | undefined
      let distance = Number.POSITIVE_INFINITY
      let latest: Step | undefined
      for (const candidate of candidates) {
        const { line } = candidate
        if (line.role !== undefined && line.label !== detail.label) continue
        const delta = Math.abs(line.at - detail.at)
        if (detail.call === candidate.call && delta <= distance) {
          distance = delta
          match = candidate
        }
        if (line.label === detail.label && line.at <= detail.at && (!latest || line.at >= latest.line.at))
          latest = candidate
      }
      // A detail of a driver-log step still waiting to print waits with it.
      if (!match && waitingSteps.some((waiting) => waiting.step.call === detail.call)) return true
      // Let the SDK catch up across one poll before using the seat fallback.
      const canFallback = detail.call === undefined || poll > detail.poll
      const target = match ?? (canFallback ? latest : undefined)
      if (!target) return true
      if (fresh.has(target)) target.line.details?.push(detail.text)
      else
        trailing.push({
          kind: 'step-detail',
          text: `${target.line.label} ${target.call}: ${detail.text}`,
          ...(target.line.role ? { role: target.line.role } : {})
        })
      return false
    })
    previousSteps.push(...steps)
    return trailing
  }

  return {
    /**
     * `through` is the newest driver-log time already printed as narration: records at or before it are not printed
     * again. `printedLines` is how many of `rawDetails`, from the first, were printed: a progress record is left out
     * only when its own line is among them, whatever its time.
     */
    render(
      update: Pick<ReaderUpdate, 'records' | 'gaps'>,
      rawDetails: readonly string[],
      now: Date,
      backlog: boolean,
      through = Number.NEGATIVE_INFINITY,
      printedLines = 0
    ) {
      const lines: DriverLogLine[] = update.gaps.map((gap) => ({
        kind: 'runner',
        at: now.getTime(),
        text: `Log gap (${gap.kind}) at ${gap.place}: ${gap.detail}`
      }))
      const steps: Step[] = []
      // Every agent of the batch is known before any record is translated, so a step finds the agent it runs under.
      for (const record of update.records) memory = rememberAgent(memory, record)
      poll += 1
      const printed: DriverLogLine[] = []
      const narrated: DriverLogLine[] = []
      const driverProgress: Runner[] = []
      for (const [index, text] of rawDetails.entries()) {
        const line = parseDriverLogLine(text)
        if (line.kind !== 'runner') continue
        // No record carries a refusal's words, so they are shown from the driver log, as the progress lines are.
        if (!isProgressLine(line.text) && !line.text.startsWith(REFUSAL_WORDS_PREFIX)) continue
        if (index >= printedLines) driverProgress.push(line)
        else if (isProgressLine(line.text)) noteShown(shownDriverLines, line.at, line.text)
      }
      for (const record of update.records) {
        const translated = translate(record)
        if (!translated) continue
        if (translated.step) stepRecordsSeen = true
        const { line } = translated
        if (record.name === E.changePushProgress && record.attributes[A.provenance] !== 'reported') {
          if (line.kind === 'primary' && isProgressLine(line.words)) {
            const { at, words } = line
            if (takeShown(shownDriverLines, at, (driver) => sameProgress(driver, words))) continue
            noteShown(shownRecords, at, words)
          }
        } else if (timeOf(record) <= through) {
          printed.push(line)
          continue
        }
        narrated.push(line)
        if (translated.step) steps.push(translated.step)
      }
      // Lines the driver-log view already printed still feed the stage and open actions, but print nothing.
      if (printed.length > 0) renderer.render(printed.map(escapeRecordLine), now, true)
      const fromDriver = driverSteps(rawDetails, through, backlog)
      steps.push(...fromDriver)
      lines.push(
        ...inTimeOrder(
          narrated,
          fromDriver.map((step) => step.line)
        )
      )
      lines.unshift(...attachDetails(rawDetails, steps, through))
      // A live progress line waits one poll for its record; with none by then it is shown from the driver log.
      const progress: DriverLogLine[] = []
      const waited = waitingProgress
      waitingProgress = []
      for (const [index, line] of [...waited, ...driverProgress].entries()) {
        if (!isProgressLine(line.text)) progress.push(line)
        else if (takeShown(shownRecords, line.at, (words) => sameProgress(line.text, words))) continue
        else if (backlog || index < waited.length) {
          noteShown(shownDriverLines, line.at, line.text)
          progress.push(line)
        } else waitingProgress.push(line)
      }
      if (progress.length > 0) {
        const trailing = lines.filter((line) => line.kind === 'step-detail')
        const timed = lines.filter((line) => line.kind !== 'step-detail')
        lines.splice(0, lines.length, ...trailing, ...inTimeOrder(timed, progress))
      }
      return renderer.render(lines.map(escapeRecordLine), now, backlog)
    },
    tick: renderer.tick
  }
}
