'use client'

import type { FindingAnswer, FindingStatus, SourceState } from '@vinaya/statistics'
import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  AlertTitle,
  Badge,
  type BadgeTone,
  Button,
  Frame,
  FrameSurface,
  Heading,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatePanel,
  Text
} from '../components'
import { countText, durationText } from '../lib/format'
import { cn } from '../lib/utils'
import { ReadingLog } from '../brain/reading-log'
import { UnreadMark } from '../brain/unread-mark'

/**
 * What the Findings and Proposals screens share: reading one of their endpoints, the page's frame, and the words for
 * a date, a source and damaged proposal files. Everything an answer holds is drawn as text.
 */

export type Read<T> =
  | { state: 'reading' }
  | { state: 'read'; value: T }
  | { state: 'failed'; status: number | null; message: string; sources: readonly SourceState[] }

const ASK_AGAIN_MS = 3_000

/** Reads `address`; a newer address replaces an older read, and `retry` asks the same one again. */
export function useAnswer<T>(address: string): { read: Read<T>; retry: () => void } {
  const [attempt, setAttempt] = useState(0)
  const [held, setHeld] = useState<{ key: string; read: Read<T> } | null>(null)
  const key = `${attempt} ${address}`
  const retry = useCallback(() => setAttempt((made) => made + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    let again: ReturnType<typeof setTimeout> | undefined
    const answered = (read: Read<T>) => {
      if (!controller.signal.aborted) setHeld({ key, read })
    }
    const ask = () =>
      fetch(address, { cache: 'no-store', signal: controller.signal }).then(async (response) => {
        // the server is still reading the Log: nothing is shown as none, and it is asked again
        if (response.status === 202) {
          again = setTimeout(() => void ask().catch(failed), ASK_AGAIN_MS)
          return
        }
        if (response.ok) return answered({ state: 'read', value: (await response.json()) as T })
        const body = (await response.json().catch(() => null)) as {
          error?: string
          sources?: readonly SourceState[]
        } | null
        answered({
          state: 'failed',
          status: response.status,
          message: `The server answered ${response.status}${body?.error ? `: ${body.error}` : ''}`,
          sources: body?.sources ?? []
        })
      })
    const failed = (error: unknown) =>
      answered({
        state: 'failed',
        status: null,
        message: error instanceof Error ? error.message : 'the read failed',
        sources: []
      })
    void ask().catch(failed)
    return () => {
      controller.abort()
      clearTimeout(again)
    }
  }, [address, key])
  // an answer to an earlier address is never shown under this one
  return { read: held?.key === key ? held.read : { state: 'reading' }, retry }
}

/** The address of a Brain page or endpoint: `path`, the current query, and `changes` to it (`null` removes one). */
export function addressWith(
  path: string,
  current: { toString: () => string },
  changes: Record<string, string | null>
): string {
  const query = new URLSearchParams(current.toString())
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) query.delete(name)
    else query.set(name, value)
  }
  const text = query.toString()
  return text ? `${path}?${text}` : path
}

export function Reading() {
  return <ReadingLog label='Reading the Log' detail='The first read takes a while: the whole Log is read first.' />
}

export function NotRead({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return <StatePanel state='failed' level={1} mark={<UnreadMark />} title={title} detail={message} onRetry={onRetry} />
}

/** The page's column, at the same insets as the Statistics board. */
export function Screen({
  slot,
  state,
  bar,
  children
}: {
  slot: string
  state: string
  /** The screen's bar, from edge to edge over the column (`ScreenBar`). */
  bar?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div data-slot={slot} data-state={state} data-unlit='' className='flex flex-1 flex-col'>
      {bar}
      <div
        className={cn(
          '@container mx-auto flex w-full max-w-7xl flex-1 flex-col sm:gap-4 sm:px-7 sm:py-5',
          bar ? 'gap-4 px-4 py-4' : 'gap-2 p-2'
        )}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * The page's head, as the Statistics board draws its own: the name and what was read, with what changes the reading at
 * the end of the row. `back` leads to the list and `eyebrow` names what an opened page is.
 */
export function Head({
  title,
  control,
  back,
  eyebrow,
  children
}: {
  title: React.ReactNode
  control?: React.ReactNode
  back?: React.ReactNode
  eyebrow?: string
  children?: React.ReactNode
}) {
  return (
    <Frame>
      <FrameSurface className='flex flex-col gap-3 py-4 pr-4 pl-5'>
        {back ? <div>{back}</div> : null}
        <div className='flex flex-wrap items-start gap-3'>
          <div className='flex min-w-0 flex-1 basis-64 flex-col gap-1'>
            {eyebrow ? (
              <Text as='span' variant='eyebrow' tone='muted'>
                {eyebrow}
              </Text>
            ) : null}
            <Heading level={1} size='xl' weight='semibold' tone='foreground' className='m-0 wrap-anywhere'>
              {title}
            </Heading>
          </div>
          {control}
        </div>
        {children}
      </FrameSurface>
    </Frame>
  )
}

/** A band's name over what stands on it, as the Statistics board names a topic. */
export function Band({ title, line, children }: { title: string; line?: string; children: React.ReactNode }) {
  return (
    <Frame className='flex flex-col'>
      <div className='flex flex-wrap items-baseline gap-x-3 px-3 pt-2'>
        <Heading level={2} size='lg' weight='semibold' tone='foreground' className='m-0'>
          {title}
        </Heading>
        {line ? (
          <Text as='span' size='md' tone='muted'>
            {line}
          </Text>
        ) : null}
      </div>
      {children}
    </Frame>
  )
}

/** One part of an opened finding or proposal: its band over one surface. */
export function Section({ title, line, children }: { title: string; line?: string; children: React.ReactNode }) {
  return (
    <Band title={title} line={line}>
      <FrameSurface className='flex flex-col gap-3 px-5 py-4'>{children}</FrameSurface>
    </Band>
  )
}

/** An opened page's two columns: what to read and do, and beside it the record; one column on a narrow screen. */
export function Columns({ main, side }: { main: React.ReactNode; side: React.ReactNode }) {
  return (
    <div className='grid items-start gap-2 sm:gap-4 @min-[900px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]'>
      <div className='flex min-w-0 flex-col gap-2 sm:gap-4'>{main}</div>
      <div className='flex min-w-0 flex-col gap-2 sm:gap-4'>{side}</div>
    </div>
  )
}

export function Words({ muted, short, children }: { muted?: boolean; short?: boolean; children: React.ReactNode }) {
  return (
    <Text
      as='p'
      size='md'
      tone={muted ? 'muted' : 'foreground'}
      className={`m-0 wrap-anywhere ${short ? 'line-clamp-3' : ''}`}
    >
      {children}
    </Text>
  )
}

/** Recorded texts, one a line. */
export function Lines({ items }: { items: readonly React.ReactNode[] }) {
  return (
    <ul className='m-0 flex list-none flex-col gap-1.5 p-0'>
      {items.map((item, at) => (
        <Text key={at} as='li' size='sm' family='mono' className='wrap-anywhere'>
          {item}
        </Text>
      ))}
    </ul>
  )
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** The day of a recorded moment, as `7 Dec 2026`; `unknown` when none was recorded. */
export function dayText(at: string | null | undefined): string {
  const time = Date.parse(at ?? '')
  return Number.isFinite(time) ? DAY.format(time) : 'unknown'
}

const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** The time of day of a moment, as `10:42`; `unknown` when it is none. */
export function timeText(at: string): string {
  const time = Date.parse(at)
  return Number.isFinite(time) ? CLOCK.format(time) : 'unknown'
}

export const minutesText = (minutes: number): string => durationText(minutes * 60_000)

export const counted = (count: number, noun: string): string => `${countText(count)} ${noun}${count === 1 ? '' : 's'}`

/**
 * Where a finding stands, in the order it asks for attention: a few words, the badge's tone and the fill of its bar.
 * A status of `null` means the stored proposals were not read.
 */
export const STANDINGS: readonly {
  status: FindingStatus
  words: string
  tone?: BadgeTone
  fill: 'primary' | 'warning' | 'destructive' | 'success' | 'muted'
}[] = [
  { status: 'proposal waiting', words: 'waiting for you', tone: 'primary', fill: 'primary' },
  { status: 'new', words: 'not looked at', tone: 'warning', fill: 'warning' },
  { status: 'cause not found', words: 'cause unknown', tone: 'destructive', fill: 'destructive' },
  { status: 'accepted', words: 'fix accepted', tone: 'success', fill: 'success' },
  { status: 'dismissed', words: 'dismissed', fill: 'muted' }
]

export const standingOf = (status: FindingStatus | null) => STANDINGS.find((each) => each.status === status)

/** A status in the screen's words; the server's words where the screen has none. */
export function standingWords(finding: Pick<FindingAnswer, 'status' | 'statusWords'>): string {
  return standingOf(finding.status)?.words ?? finding.statusWords
}

export function StatusBadge({ finding }: { finding: Pick<FindingAnswer, 'status' | 'statusWords'> }) {
  const standing = standingOf(finding.status)
  return (
    <Badge variant='status' size='sm' className='whitespace-nowrap' tone={standing?.tone}>
      {standingWords(finding)}
    </Badge>
  )
}

/** What says where a finding or a proposal stands. */
export type Stood = Pick<FindingAnswer, 'status' | 'statusWords'>

/** A status as the page address writes it. */
export const slug = (status: string) => status.replaceAll(' ', '-')

/** The standings some finding has, each in the words shown for it and with how many share it. */
export function heldBy(findings: readonly Stood[]) {
  return STANDINGS.map((standing) => {
    const those = findings.filter((finding) => finding.status === standing.status)
    return { ...standing, words: those[0] ? standingWords(those[0]) : standing.words, count: those.length }
  }).filter((standing) => standing.count > 0)
}

/** What has one standing, or all: a menu of the standings some finding has. */
export function StatusMenu({
  findings,
  chosen,
  onChoose
}: {
  findings: readonly Stood[]
  chosen: string
  onChoose: (status: string) => void
}) {
  const options = [
    { value: 'all', words: 'All statuses', count: findings.length },
    ...heldBy(findings).map(({ status, words, count }) => ({ value: slug(status), words, count }))
  ]
  // a status kept in the address may have no finding in this period: it is still named
  const shown =
    options.find((option) => option.value === chosen)?.words ??
    STANDINGS.find(({ status }) => slug(status) === chosen)?.words ??
    chosen
  return (
    <Select<string> value={chosen} onValueChange={onChoose}>
      <SelectTrigger size='sm' aria-label='Status'>
        <SelectValue>{() => shown}</SelectValue>
      </SelectTrigger>
      <SelectContent aria-label='Status'>
        {options.map(({ value, words, count }) => (
          <SelectItem key={value} value={value}>
            {words} {count}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The first sentence of a long recorded text, two lines at most: for a row or a card among many. */
export function Brief({ slot, children }: { slot?: string; children: string }) {
  return (
    <Text as='p' size='sm' tone='muted' className='m-0 line-clamp-2 wrap-anywhere' data-slot={slot}>
      {firstSentence(children).first}
    </Text>
  )
}

/**
 * A finding's cause, drawn under its title; nothing when the answer carries none. An investigation writes whole
 * paragraphs, so where many findings stand together it is `brief`: the first sentence of a cause
 * that was found, two lines at most. That none was found is what the status beside it says.
 */
export function CauseLine({ finding, brief = false }: { finding: Pick<FindingAnswer, 'cause'>; brief?: boolean }) {
  if (!finding.cause || (brief && finding.cause.state !== 'found')) return null
  const { line } = finding.cause
  return brief ? (
    <Brief slot='finding-cause'>{line}</Brief>
  ) : (
    <Text as='p' size='md' tone='muted' className='m-0 max-w-prose wrap-anywhere' data-slot='finding-cause'>
      {line}
    </Text>
  )
}

/** The mark of real or noise in words. */
export const validText = (valid: NonNullable<FindingAnswer['valid']> | null): string => valid ?? 'not judged'

/** The linked tasks' Issue numbers, each once; `null` means the stored judgements were not read. */
export function linkedText(linked: FindingAnswer['linkedTasks']): string {
  if (!linked) return 'unknown'
  return [...new Set(linked.map((task) => `#${task.issue}`))].join(', ') || 'none'
}

/**
 * What a person or a merge has said of a finding, in a few words: its state, its mark and its linked tasks. What says
 * nothing yet (open, quiet, not judged, no task) is left to the opened finding, and so are the state's dates.
 */
export function JudgedLine({ finding }: { finding: Pick<FindingAnswer, 'valid' | 'state' | 'linkedTasks'> }) {
  const { valid, state, linkedTasks } = finding
  if (!state) return null
  const said = [
    state.name === 'open' || state.name === 'quiet'
      ? null
      : state.name === 'unknown'
        ? 'state unknown'
        : state.words.split(':')[0],
    valid && valid !== 'unknown' ? `judged ${valid}` : null,
    linkedTasks?.length ? `task ${linkedText(linkedTasks)}` : null
  ].filter(Boolean)
  return said.length > 0 ? (
    <Text as='p' size='sm' tone='foreground' className='m-0 wrap-anywhere' data-slot='finding-judged'>
      {said.join(' · ')}
    </Text>
  ) : null
}

/** The time a finding lost: never a zero where some or all of it was not recorded. */
export function lostText({ loss, count }: Pick<FindingAnswer, 'loss' | 'count'>): string {
  if (loss === undefined) return 'not measured'
  if (loss.missingTimes === 0) return minutesText(loss.knownMinutes)
  const missing = `unknown for ${loss.missingTimes} of ${counted(count, 'time')}`
  return loss.knownMinutes > 0 ? `at least ${minutesText(loss.knownMinutes)}, ${missing}` : missing
}

const SOURCE_NAMES: Record<SourceState['source'], string> = {
  'local-copy': 'Local copy',
  'log-server': 'Log server',
  proposals: 'Stored proposals'
}

export function sourcesText(sources: readonly SourceState[]): string {
  return sources
    .map((source) =>
      source.state === 'read'
        ? `${SOURCE_NAMES[source.source]}: read`
        : `${SOURCE_NAMES[source.source]}: not read (${source.reason ?? 'no reason given'})`
    )
    .join(' · ')
}

/** What is missing of the stored proposals, when something is. */
export function ProposalNotices({
  sources,
  unreadable
}: {
  sources: readonly SourceState[]
  unreadable: number | null
}) {
  const stored = sources.find((source) => source.source === 'proposals')
  return (
    <>
      {stored?.state === 'not-read' ? (
        <Alert variant='warning'>
          <AlertTitle>The stored proposals could not be read: {stored.reason ?? 'no reason given'}.</AlertTitle>
        </Alert>
      ) : null}
      {unreadable ? (
        <Alert variant='warning'>
          <AlertTitle>{counted(unreadable, 'proposal file')} could not be read: damaged or of another form.</AlertTitle>
        </Alert>
      ) : null}
    </>
  )
}

export const SHOWN_FIRST = 10

/** Short recorded texts side by side, the first ten until all are asked for. */
export function FirstLines({ items }: { items: readonly string[] }) {
  const [all, setAll] = useState(false)
  return (
    <div className='flex flex-col items-start gap-3'>
      <div className='flex flex-wrap gap-2'>
        {(all ? items : items.slice(0, SHOWN_FIRST)).map((item) => (
          <Badge key={item} variant='code' size='sm' className='wrap-anywhere'>
            {item}
          </Badge>
        ))}
      </div>
      {!all && items.length > SHOWN_FIRST ? (
        <Button variant='outline' size='sm' onClick={() => setAll(true)}>
          Show all {items.length}
        </Button>
      ) : null}
    </div>
  )
}

/** A sentence ends at `.`, `!` or `?` followed by a new one; a dot inside a number or a name ends none. */
const SENTENCE_END = /[.!?](?=\s+[\p{Lu}\p{N}"'(`])/u

/** A first sentence longer than `max` is cut at a colon or semicolon that leaves at least `min` characters before it. */
const TITLE_BEFORE_LIST = { min: 30, max: 110 }

/** A recorded text cut for display after its first sentence; `rest` is empty when it holds only one. */
export function firstSentence(text: string): { first: string; rest: string } {
  const end = SENTENCE_END.exec(text)
  // a title that runs into a list is cut before the list
  const list = text.search(/[:;] /)
  if (list >= TITLE_BEFORE_LIST.min && (end?.index ?? text.length) > TITLE_BEFORE_LIST.max) {
    return { first: `${text.slice(0, list)}.`, rest: text.slice(list + 2).trim() }
  }
  if (end === null) return { first: text, rest: '' }
  return { first: text.slice(0, end.index + 1), rest: text.slice(end.index + 1).trim() }
}

/** What follows a title's first sentence: smaller and muted, under it. */
export function Rest({ children }: { children: string }) {
  return children ? (
    <Text as='p' size='sm' tone='muted' className='m-0 wrap-anywhere'>
      {children}
    </Text>
  ) : null
}
