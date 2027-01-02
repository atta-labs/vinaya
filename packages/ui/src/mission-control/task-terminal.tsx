'use client'

import { atNewest, LOG_TOP_SLACK_PX, LogLines } from './log-lines'
import {
  Button,
  Code,
  DescriptionItem,
  DescriptionList,
  Dialog,
  DialogBody,
  DialogContent,
  DialogTitle,
  Flex,
  Heading,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatePanel,
  type StatePanelState,
  Text,
  Toggle
} from '../components'
import { clockText, countText, UNKNOWN_WORD } from '../lib/format'
import { cn } from '../lib/utils'
import { ArrowUp, Check, CircleDashed, Diamond, type LucideIcon, Play, X } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  currentSeatTitle,
  seatTitle,
  STEP_RECORD_NAME,
  TERMINAL_SEATS,
  type TerminalLineView,
  type TerminalTestCountView,
  type TerminalMarkName
} from '@vinaya/mission-control'
import type { TerminalFetch } from '@vinaya/mission-control'

/** How often the terminal asks for lines after the newest it holds. */
export const TERMINAL_POLL_MS = 2_000
const DRAWER_LINE_LIMIT = 200

/** The shell follower's five marks as line icons, each with its name for hover and assistive technology. */
const MARKS: Record<TerminalMarkName, { Icon: LucideIcon; name: string; fill?: string }> = {
  working: { Icon: Play, name: 'working', fill: 'fill-current' },
  done: { Icon: Check, name: 'done' },
  failed: { Icon: X, name: 'failed' },
  waiting: { Icon: CircleDashed, name: 'waiting' },
  round: { Icon: Diamond, name: 'round', fill: 'fill-current' }
}

/** The loop's grey, also worn by a line whose seat no record names. */
const LOOP_INK = 'text-muted-foreground'

/**
 * Each seat's own colour, as the shell follower gives each its own: a series colour of the theme, mixed toward the
 * text colour so words in it stay readable in both schemes.
 */
const SEAT_INKS: Readonly<Record<string, string>> = {
  developer: 'text-[color-mix(in_oklch,var(--chart-1)_65%,var(--foreground))]',
  'code-reviewer': 'text-[color-mix(in_oklch,var(--chart-2)_65%,var(--foreground))]',
  security: 'text-[color-mix(in_oklch,var(--chart-3)_65%,var(--foreground))]',
  planner: 'text-[color-mix(in_oklch,var(--chart-4)_65%,var(--foreground))]',
  principal: 'text-[color-mix(in_oklch,var(--chart-5)_65%,var(--foreground))]',
  'plan-reviewer': 'text-[color-mix(in_oklch,color-mix(in_oklch,var(--chart-1),var(--chart-4))_65%,var(--foreground))]',
  archivist: 'text-[color-mix(in_oklch,color-mix(in_oklch,var(--chart-2),var(--chart-4))_65%,var(--foreground))]',
  architect: 'text-[color-mix(in_oklch,color-mix(in_oklch,var(--chart-3),var(--chart-5))_65%,var(--foreground))]'
}

const INK_BY_TITLE: ReadonlyMap<string, string> = new Map(
  Object.entries(SEAT_INKS).map(([seat, ink]) => [seatTitle(seat), ink])
)

function seatInk(title: string): string {
  return INK_BY_TITLE.get(currentSeatTitle(title)) ?? LOOP_INK
}

/** The running test run's files done and failures, above the lines so it is read without scrolling. */
function TestCount({ tests, sticky, underBar }: { tests: TerminalTestCountView; sticky: boolean; underBar?: boolean }) {
  const done =
    tests.total === null
      ? `${countText(tests.done)} file${tests.done === 1 ? '' : 's'}`
      : `${countText(tests.done)} of ${countText(tests.total)} files`
  return (
    <Text
      size='sm'
      family='mono'
      className={cn(sticky && 'sticky z-10 bg-background', sticky && (underBar ? 'top-12' : 'top-0'))}
      data-test-count
    >
      Tests running: {done} done ·{' '}
      <span className={tests.failed > 0 ? 'text-destructive' : undefined}>{countText(tests.failed)} failing</span>
    </Text>
  )
}

export type TerminalReading = 'loading' | 'open' | 'not-found' | 'failed'
type TerminalPlacement = 'page' | 'drawer'
export type TerminalTurn = {
  seat: string
  round: number
  startedAt: number | null
  endedAt: number | null
  /** `startedAt` is the turn's own start, not the run's standing in for it. */
  timed: boolean
}

type TerminalPresentation = {
  embedded?: boolean
  /** The lines run down with the box around the terminal, marked `data-scroll-box`, and have no scroll of their own. */
  flow?: boolean
  /** With `flow`, a bar is pinned over the top of the scroll, so what sticks there stands under it. */
  underBar?: boolean
  /** On a wide page the lines take the height left in the column the terminal stands in; narrower, a share of the window. */
  fill?: boolean
  /** Draw the page's title as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
  /** A new request jumps to the first visible line for this seat and round within the recorded turn bounds. */
  scrollToTurn?: TerminalTurn
  /** The zone the served times are read in; UTC when the payload named none. */
  timeZone?: string | null
}

export type TerminalViewProps = TerminalPresentation & {
  repository: string
  task: number
  lines: readonly TerminalLineView[]
  leftOut: number
  reading: TerminalReading
  placement?: TerminalPlacement
  received?: number
  /** The test run going now, as the server counted it; absent or `null` when none is. */
  tests?: TerminalTestCountView | null
}

/** What the terminal says about its own reading; nothing while it is read and holds lines. */
function readingWords(
  reading: TerminalReading,
  empty: boolean
): { state: StatePanelState; title: string; text?: string } | null {
  if (reading === 'not-found') return { state: 'not-found', title: 'This task is not in the picture the Brain holds.' }
  if (reading === 'failed')
    return {
      state: 'failed',
      title: 'The terminal could not be read.',
      text: empty
        ? 'It is tried again by itself.'
        : 'The lines shown are the last ones read. It is tried again by itself.'
    }
  if (reading === 'loading') return { state: 'loading', title: 'Reading the terminal' }
  return empty ? { state: 'empty', title: 'No line recorded yet.' } : null
}

/** Finished step records carry the formatted duration at the end of their narrated words. */
function recordedDuration(line: TerminalLineView): string | undefined {
  const { recordName } = line
  if (recordName !== STEP_RECORD_NAME && !recordName?.startsWith(`${STEP_RECORD_NAME} `)) return undefined
  const suffix = / (in|after) (\d+ms|\d+\.\ds|\d+m \d+s)(?:, (?:no test failed|\d+ tests? failed))?$/
  const match = suffix.exec(line.words)
  if (line.mark === 'done' && line.words.startsWith('Finished ') && match?.[1] === 'in') return match[2]
  if (line.mark === 'failed' && line.words.startsWith('Failed ') && match?.[1] === 'after') return match[2]
  return undefined
}

function RecordDetails({ line }: { line: TerminalLineView }) {
  const fields = [
    ['Record name', line.recordName || UNKNOWN_WORD],
    ['Seat', line.seat],
    ['Round', line.round === null ? UNKNOWN_WORD : `R${line.round}`],
    ['Outcome', MARKS[line.mark].name],
    ['Took', recordedDuration(line) ?? UNKNOWN_WORD],
    ['Position', line.position ?? UNKNOWN_WORD]
  ]
  return (
    <DescriptionList>
      {fields.map(([term, value]) => (
        <DescriptionItem key={term} term={term}>
          {value}
        </DescriptionItem>
      ))}
    </DescriptionList>
  )
}

/**
 * `lines` by their own time, oldest first. They arrive in the order the server read them, and a line about an earlier
 * moment can arrive late. Lines of one moment, and a line with no readable time, keep the place they arrived in.
 */
function byTime(lines: readonly TerminalLineView[]): TerminalLineView[] {
  let last = 0
  return lines
    .map((line) => {
      if (line.at > 0) last = line.at
      return { line, at: last }
    })
    .sort((a, b) => a.at - b.at)
    .map(({ line }) => line)
}

export function TerminalView({
  repository,
  task,
  lines,
  leftOut,
  reading,
  placement = 'page',
  received = lines.length,
  tests = null,
  embedded = false,
  flow = false,
  underBar = false,
  fill = false,
  picture = false,
  scrollToTurn,
  timeZone
}: TerminalViewProps) {
  const [seats, setSeats] = useState<readonly string[]>([])
  const [round, setRound] = useState<number | null>(null)
  const [failuresOnly, setFailuresOnly] = useState(false)
  const [find, setFind] = useState('')
  const [pausedAt, setPausedAt] = useState<number | null>(null)
  const [record, setRecord] = useState<TerminalLineView | null>(null)
  const [recordOpen, setRecordOpen] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const count = useRef(received)
  count.current = received
  const lastScrollTop = useRef(0)
  const listChanging = useRef(false)
  const handledTurn = useRef<TerminalTurn | undefined>(undefined)
  const needle = find.trim().toLowerCase()
  const newLines = pausedAt === null ? 0 : received - pausedAt

  const { rounds, failures, visible } = useMemo(() => {
    const rounds = new Set<number>()
    if (round !== null) rounds.add(round)
    let failures = 0
    const visible = lines.filter((line) => {
      if (line.round !== null) rounds.add(line.round)
      if (line.mark === 'failed') failures++
      return (
        (seats.length === 0 || seats.includes(currentSeatTitle(line.seat))) &&
        (round === null || round === line.round) &&
        (!failuresOnly || line.mark === 'failed') &&
        line.words.toLowerCase().includes(needle)
      )
    })
    return { rounds: [...rounds].sort((a, b) => a - b), failures, visible }
  }, [lines, seats, round, failuresOnly, needle])
  const newestFirst = useMemo(() => byTime(visible).reverse(), [visible])

  useLayoutEffect(() => {
    const el = viewport.current
    if (!el) return
    // The log keeps itself at its newest line while following; reading after the list changes captures the
    // browser's clamped position before it dispatches scroll.
    lastScrollTop.current = el.scrollTop
  }, [pausedAt, visible])

  useLayoutEffect(() => {
    if (handledTurn.current === scrollToTurn) return
    handledTurn.current = scrollToTurn
    if (!scrollToTurn) return
    const { seat, round, startedAt, endedAt, timed } = scrollToTurn
    // The turn's first line, set at the foot of the view: newest first, the rest of the turn reads on above it.
    const line = visible.find(
      (line) =>
        currentSeatTitle(line.seat) === currentSeatTitle(seat) &&
        // a turn's own times say which lines are its: many are recorded with no round, or with a resumed run's first
        (timed || line.round === round) &&
        (startedAt === null || line.at >= startedAt) &&
        (endedAt === null || line.at <= endedAt)
    )
    const el = viewport.current
    const row = line && el?.querySelector(`[data-terminal-line="${line.n}"]`)
    if (!el || !row) return
    row.scrollIntoView({ block: 'end' })
    lastScrollTop.current = el.scrollTop
    if (!atNewest(el)) setPausedAt((previous) => previous ?? received)
  }, [scrollToTurn, visible, received])

  // With no scroll of its own, the reader has left the newest line once the log's top is above the box around it.
  useEffect(() => {
    const log = viewport.current
    const box = flow ? log?.closest('[data-scroll-box]') : null
    if (!log || !box) return
    const follow = () => {
      const past = box.getBoundingClientRect().top - log.getBoundingClientRect().top > LOG_TOP_SLACK_PX
      setPausedAt((previous) => (past ? (previous ?? count.current) : null))
    }
    box.addEventListener('scroll', follow, { passive: true })
    return () => box.removeEventListener('scroll', follow)
  }, [flow])

  const backToLive = () => {
    const log = viewport.current
    const box = flow ? log?.closest('[data-scroll-box]') : null
    log?.focus({ preventScroll: true })
    if (log && box) box.scrollTop += log.getBoundingClientRect().top - box.getBoundingClientRect().top
    setPausedAt(null)
  }

  // A filter changing the list makes the browser clamp the scroll position and dispatch a scroll event on the
  // next frame; that event is the list changing, never the reader returning to the end.
  const filter = (apply: () => void) => {
    listChanging.current = true
    requestAnimationFrame(() => {
      listChanging.current = false
    })
    apply()
  }

  const words = readingWords(reading, lines.length === 0)
  const note = words && (
    <StatePanel size='line' state={words.state} title={words.title} data-terminal-reading={reading}>
      {words.text}
    </StatePanel>
  )
  return (
    <Flex
      direction='column'
      gap={3}
      className={cn('min-w-0', placement === 'drawer' && 'min-h-0 flex-1', fill && 'lg:min-h-0 lg:flex-1')}
      data-task-terminal
    >
      {placement === 'page' && !embedded && (
        <>
          <Heading level={1} size='2xl' plain={picture}>
            Task {task}
          </Heading>
          <Text tone='muted' size='sm'>
            Same words as <Code>vinaya task status --follow</Code> shows in a checkout of {repository}.
          </Text>
        </>
      )}
      {/* One row, every control the library's default height: two menus (seats, round), the failures toggle and the find box. */}
      <div
        role='toolbar'
        aria-label='Terminal filters'
        // nothing to filter before the first lines are read
        hidden={reading === 'loading' && lines.length === 0}
        className='flex flex-wrap items-center gap-2'
      >
        <Select<string[]> value={[...seats]} onValueChange={(next) => filter(() => setSeats(next))}>
          <SelectTrigger variant='code' chosen={seats.length > 0} aria-label='Seats' data-terminal-filter='seats'>
            <SelectValue>
              {(value) => (value.length === 0 ? 'All seats' : value.length === 1 ? value[0] : `${value.length} seats`)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent aria-label='Seats'>
            {TERMINAL_SEATS.map((seat) => (
              <SelectItem key={seat} value={seat}>
                {seat}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select<string>
          value={round === null ? 'all' : String(round)}
          onValueChange={(next) => filter(() => setRound(next === 'all' ? null : Number(next)))}
        >
          <SelectTrigger variant='code' chosen={round !== null} aria-label='Round' data-terminal-filter='round'>
            <SelectValue>{(value) => (value === 'all' ? 'All rounds' : `R${value}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent aria-label='Round'>
            <SelectItem value='all'>All rounds</SelectItem>
            {rounds.map((n) => (
              <SelectItem key={n} value={String(n)}>
                R{n}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Toggle
          variant='chip-destructive'
          pressed={failuresOnly}
          onPressedChange={(pressed) => filter(() => setFailuresOnly(pressed))}
          data-terminal-filter='failures'
        >
          Failures ({countText(failures)})
        </Toggle>
        <Input
          type='search'
          aria-label='Find a file or command'
          placeholder='Find file or command'
          value={find}
          onInput={(event) => {
            const { value } = event.currentTarget
            filter(() => setFind(value))
          }}
          className='min-w-40 flex-1'
        />
      </div>
      {tests === null ? null : <TestCount tests={tests} sticky={flow} underBar={underBar} />}
      {leftOut > 0 ? (
        <Text tone='muted' size='xs' family='mono' data-left-out>
          {countText(leftOut)} older line{leftOut === 1 ? ' is' : 's are'} not shown.
        </Text>
      ) : null}
      {/* Over the lines it is about; with no line, it takes their place. */}
      {lines.length > 0 ? note : null}
      <div className={cn('relative flex min-h-0 flex-col', placement === 'drawer' && 'flex-1', fill && 'lg:flex-1')}>
        <LogLines
          empty={
            lines.length === 0 ? note : <StatePanel size='line' state='empty' title='No lines match these filters.' />
          }
          viewportRef={viewport}
          label='Terminal lines'
          oneRowFrom={720}
          following={pausedAt === null}
          onScroll={(event) => {
            const el = event.currentTarget
            if (el.scrollTop === lastScrollTop.current) return
            lastScrollTop.current = el.scrollTop
            if (listChanging.current) return
            const atTop = atNewest(el)
            setPausedAt((previous) => (atTop ? null : (previous ?? received)))
          }}
          className={placement === 'drawer' || flow ? undefined : cn('max-h-[65vh]', fill && 'lg:max-h-none')}
          gutter={false}
          attributes={{ 'data-terminal-lines': '' }}
          lines={newestFirst.map((line) => {
            const mark = MARKS[line.mark]
            return {
              key: String(line.n),
              ink: seatInk(line.seat),
              attributes: { 'data-terminal-line': String(line.n), 'data-mark': line.mark },
              time: <span data-cell='time'>{clockText(line.at, timeZone)}</span>,
              who: (
                <>
                  <span data-cell='seat'>{line.seat}</span>
                  {line.round === null ? null : (
                    <>
                      {' '}
                      <span data-cell='round'>R{line.round}</span>
                    </>
                  )}
                </>
              ),
              mark: (
                <span title={mark.name} className='flex' data-cell='mark'>
                  <mark.Icon className={cn('size-4', mark.fill)} aria-label={mark.name} role='img' />
                </span>
              ),
              words: <span data-cell='words'>{line.words}</span>,
              detail:
                line.detail === null ? undefined : (
                  <>
                    <span aria-hidden>· </span>
                    <span data-cell='detail'>{line.detail}</span>
                  </>
                ),
              onSelect: () => {
                setRecord(line)
                setRecordOpen(true)
              }
            }
          })}
        />
        {pausedAt !== null && (
          // Centred by its row, not by a transform: the button's own hover and tap motion owns its transform.
          // In a flowing log the top is out of sight once left, so the way back stays at the foot of the view.
          <div
            className={cn(
              'pointer-events-none flex justify-center',
              flow ? 'sticky bottom-3' : 'absolute inset-x-0 top-3'
            )}
          >
            <div className='pointer-events-auto rounded-md'>
              <Button size='sm' onClick={backToLive}>
                <ArrowUp aria-hidden />
                {newLines === 0
                  ? 'Back to live'
                  : `${countText(newLines)} new ${newLines === 1 ? 'line' : 'lines'} · back to live`}
              </Button>
            </div>
          </div>
        )}
      </div>
      <Dialog open={recordOpen} onOpenChange={setRecordOpen}>
        <DialogContent data-unlit=''>
          <DialogTitle>Terminal record</DialogTitle>
          <DialogBody>{record && <RecordDetails line={record} />}</DialogBody>
        </DialogContent>
      </Dialog>
    </Flex>
  )
}

/** One read of the endpoint: a page, `'not-found'` for an unknown task, or `'failed'` for anything else. */
export type { TerminalFetch } from '@vinaya/mission-control'

export type TaskTerminalProps = TerminalPresentation & {
  repository: string
  task: number
  placement?: TerminalPlacement
  /** Reads the task's lines: The Brain's endpoint, a test's stub or the mock engine. */
  read: TerminalFetch
  pollMs?: number
}

/** A task's terminal, reading its own lines: a page whose clock ticks round it never draws it again for that. */
export const TaskTerminal = memo(function TaskTerminal(props: TaskTerminalProps) {
  return <LiveTerminal key={`${props.repository}#${props.task}:${props.placement ?? 'page'}`} {...props} />
})

/** Read every page after the last cursor, keeping the drawer's history bounded independently of paging. */
function LiveTerminal({
  repository,
  task,
  read,
  pollMs = TERMINAL_POLL_MS,
  placement = 'page',
  embedded,
  flow,
  underBar,
  fill,
  picture,
  scrollToTurn,
  timeZone
}: TaskTerminalProps) {
  const [{ lines, received }, setHistory] = useState({ lines: [] as TerminalLineView[], received: 0 })
  const [leftOut, setLeftOut] = useState(0)
  const [reading, setReading] = useState<TerminalReading>('loading')
  const [tests, setTests] = useState<TerminalTestCountView | null>(null)

  useEffect(() => {
    const fetchPage = read
    let after = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const step = async (): Promise<void> => {
      const page = await fetchPage(after)
      if (stopped) return
      if (page === 'not-found' || page === 'failed') {
        setReading(page)
      } else {
        after = page.next
        setReading('open')
        setTests(page.tests ?? null)
        if (page.leftOut > 0) setLeftOut((held) => held + page.leftOut)
        if (page.lines.length > 0) {
          setHistory((held) => {
            const appended = [...held.lines, ...page.lines]
            return {
              lines: placement === 'drawer' ? appended.slice(-DRAWER_LINE_LIMIT) : appended,
              received: held.received + page.lines.length
            }
          })
        }
        if (page.more) {
          void step()
          return
        }
      }
      timer = setTimeout(() => void step(), pollMs)
    }
    void step()
    return () => {
      stopped = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [repository, task, read, pollMs, placement])

  return (
    <TerminalView
      repository={repository}
      task={task}
      lines={lines}
      leftOut={leftOut}
      reading={reading}
      placement={placement}
      received={received}
      tests={tests}
      embedded={embedded}
      flow={flow}
      underBar={underBar}
      fill={fill}
      picture={picture}
      scrollToTurn={scrollToTurn}
      timeZone={timeZone}
    />
  )
}
