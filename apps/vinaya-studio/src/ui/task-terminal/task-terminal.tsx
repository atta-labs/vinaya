'use client'

import {
  Button,
  Code,
  Dialog,
  DialogContent,
  DialogTitle,
  Flex,
  Heading,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Text,
  Toggle
} from '@vinaya/ui'
import { Check, ChevronRight, Diamond, type LucideIcon, TriangleAlert, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  parseTerminalPage,
  TERMINAL_ROUTE,
  type TerminalLineView,
  type TerminalMarkName,
  type TerminalPageView
} from '@/lib/mission-control-protocol'
import { SPAN_NAMES } from '@attalabs/vinaya-log-sdk/catalogue'

/** How often the terminal asks for lines after the newest it holds. */
export const TERMINAL_POLL_MS = 2_000
const DRAWER_LINE_LIMIT = 200
const BOTTOM_SLACK_PX = 8
const SEATS = ['Developer', 'Code review', 'Security', 'Loop'] as const

/** The shell follower's five marks as line icons, each with its name for hover and assistive technology. */
const MARKS: Record<TerminalMarkName, { Icon: LucideIcon; name: string }> = {
  working: { Icon: ChevronRight, name: 'working' },
  done: { Icon: Check, name: 'done' },
  failed: { Icon: X, name: 'failed' },
  waiting: { Icon: TriangleAlert, name: 'waiting' },
  round: { Icon: Diamond, name: 'round' }
}

/** A recorded time as UTC to the second. */
export function clockText(at: number): string {
  return at > 0 ? new Date(at).toISOString().slice(11, 19) : 'unknown'
}

export type TerminalReading = 'loading' | 'open' | 'not-found' | 'failed'
type TerminalPlacement = 'page' | 'drawer'
export type TerminalTurn = { seat: string; round: number; startedAt: number | null; endedAt: number | null }

type TerminalPresentation = {
  embedded?: boolean
  /** A new request jumps to the first visible line for this seat and round within the recorded turn bounds. */
  scrollToTurn?: TerminalTurn
}

export type TerminalViewProps = TerminalPresentation & {
  repository: string
  task: number
  lines: readonly TerminalLineView[]
  leftOut: number
  reading: TerminalReading
  placement?: TerminalPlacement
  received?: number
}

function readingText(reading: TerminalReading, empty: boolean): string | null {
  if (reading === 'not-found') return 'This task is not in the picture Studio holds.'
  if (reading === 'failed') return 'The terminal could not be read; the lines shown are the last ones read.'
  if (reading === 'loading') return 'Reading the terminal…'
  return empty ? 'No line recorded yet.' : null
}

/** Finished step records carry the formatted duration at the end of their narrated words. */
function recordedDuration(line: TerminalLineView): string | undefined {
  const { recordName } = line
  if (recordName !== SPAN_NAMES.step && !recordName?.startsWith(`${SPAN_NAMES.step} `)) return undefined
  const suffix = / (in|after) (\d+ms|\d+\.\ds|\d+m \d+s)(?:, (?:no test failed|\d+ tests? failed))?$/
  const match = suffix.exec(line.words)
  if (line.mark === 'done' && line.words.startsWith('Finished ') && match?.[1] === 'in') return match[2]
  if (line.mark === 'failed' && line.words.startsWith('Failed ') && match?.[1] === 'after') return match[2]
  return undefined
}

function RecordDetails({ line }: { line: TerminalLineView }) {
  const fields = [
    ['Record name', line.recordName || 'unknown'],
    ['Seat', line.seat],
    ['Round', line.round === null ? 'unknown' : `R${line.round}`],
    ['Outcome', MARKS[line.mark].name],
    ['Took', recordedDuration(line) ?? 'unknown'],
    ['Position', line.position ?? 'unknown']
  ]
  return (
    <Table aria-label='Record details'>
      <TableBody>
        {fields.map(([label, value]) => (
          <TableRow key={label}>
            <TableHead scope='row'>{label}</TableHead>
            <TableCell>
              <Text as='span' size='sm' family='mono' className='whitespace-normal wrap-anywhere'>
                {value}
              </Text>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

export function TerminalView({
  repository,
  task,
  lines,
  leftOut,
  reading,
  placement = 'page',
  received = lines.length,
  embedded = false,
  scrollToTurn
}: TerminalViewProps) {
  const [seats, setSeats] = useState<readonly string[]>([])
  const [round, setRound] = useState<number | null>(null)
  const [failuresOnly, setFailuresOnly] = useState(false)
  const [find, setFind] = useState('')
  const [pausedAt, setPausedAt] = useState<number | null>(null)
  const [record, setRecord] = useState<TerminalLineView | null>(null)
  const [recordOpen, setRecordOpen] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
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
        (seats.length === 0 || seats.includes(line.seat)) &&
        (round === null || round === line.round) &&
        (!failuresOnly || line.mark === 'failed') &&
        line.words.toLowerCase().includes(needle)
      )
    })
    return { rounds: [...rounds].sort((a, b) => a - b), failures, visible }
  }, [lines, seats, round, failuresOnly, needle])

  useLayoutEffect(() => {
    const el = viewport.current
    if (!el) return
    if (pausedAt === null) el.scrollTop = el.scrollHeight
    // Reading after the list changes captures the browser's clamped position before it dispatches scroll.
    lastScrollTop.current = el.scrollTop
  }, [pausedAt, visible])

  useLayoutEffect(() => {
    if (handledTurn.current === scrollToTurn) return
    handledTurn.current = scrollToTurn
    if (!scrollToTurn) return
    const { seat, round, startedAt, endedAt } = scrollToTurn
    const line = visible.find(
      (line) =>
        line.seat === seat &&
        line.round === round &&
        (startedAt === null || line.at >= startedAt) &&
        (endedAt === null || line.at <= endedAt)
    )
    const el = viewport.current
    const row = line && el?.querySelector(`[data-terminal-line="${line.n}"]`)
    if (!el || !row) return
    row.scrollIntoView({ block: 'start' })
    lastScrollTop.current = el.scrollTop
    if (el.scrollHeight - el.scrollTop - el.clientHeight > BOTTOM_SLACK_PX) {
      setPausedAt((previous) => previous ?? received)
    }
  }, [scrollToTurn, visible, received])

  // A filter changing the list makes the browser clamp the scroll position and dispatch a scroll event on the
  // next frame; that event is the list changing, never the reader returning to the end.
  const filter = (apply: () => void) => {
    listChanging.current = true
    requestAnimationFrame(() => {
      listChanging.current = false
    })
    apply()
  }

  const note = readingText(reading, lines.length === 0)
  return (
    <Flex direction='column' gap={3} className='min-w-0' data-task-terminal>
      {placement === 'page' && !embedded && (
        <>
          <Heading level={1} size='2xl'>
            Task {task}
          </Heading>
          <Text tone='muted' size='sm'>
            Same words as <Code>vinaya task status --follow</Code> shows in a checkout of {repository}.
          </Text>
        </>
      )}
      <Flex role='group' aria-label='Seats' wrap='wrap' gap={2}>
        {SEATS.map((seat) => (
          <Toggle
            key={seat}
            variant='outline'
            size='sm'
            pressed={seats.includes(seat)}
            onPressedChange={(pressed) =>
              filter(() =>
                setSeats((current) => (pressed ? [...current, seat] : current.filter((name) => name !== seat)))
              )
            }
          >
            {seat}
          </Toggle>
        ))}
      </Flex>
      <Flex role='group' aria-label='Rounds' wrap='wrap' gap={2}>
        {[null, ...rounds].map((value) => (
          <Toggle
            key={value ?? 'all'}
            variant='outline'
            size='sm'
            pressed={round === value}
            onClick={() => filter(() => setRound(value))}
          >
            {value === null ? 'All' : `R${value}`}
          </Toggle>
        ))}
      </Flex>
      <Flex align='center' wrap='wrap' gap={2}>
        <Toggle
          variant='outline'
          size='sm'
          pressed={failuresOnly}
          onPressedChange={(pressed) => filter(() => setFailuresOnly(pressed))}
        >
          Failures only ({failures})
        </Toggle>
        <Input
          type='search'
          aria-label='Find a file or command'
          placeholder='Find a file or command'
          value={find}
          onInput={(event) => {
            const { value } = event.currentTarget
            filter(() => setFind(value))
          }}
          className='max-w-sm'
        />
      </Flex>
      {leftOut > 0 ? (
        <Text tone='muted' size='sm' data-left-out>
          {leftOut} older line{leftOut === 1 ? ' is' : 's are'} not shown.
        </Text>
      ) : null}
      <Flex
        ref={viewport}
        direction='column'
        role='region'
        aria-label='Terminal lines'
        tabIndex={0}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          if (scrollTop === lastScrollTop.current) return
          lastScrollTop.current = scrollTop
          if (listChanging.current) return
          const atEnd = scrollHeight - scrollTop - clientHeight <= BOTTOM_SLACK_PX
          setPausedAt((previous) => (atEnd ? null : (previous ?? received)))
        }}
        className={placement === 'drawer' ? 'max-h-80 overflow-y-auto p-1' : 'max-h-[65vh] overflow-y-auto p-1'}
        data-terminal-lines
      >
        {visible.map((line) => {
          const mark = MARKS[line.mark]
          return (
            <Button
              key={line.n}
              variant='ghost'
              size='block'
              hoverScale={1}
              tapScale={1}
              aria-haspopup='dialog'
              className='block shrink-0 px-2 py-1 wrap-anywhere'
              data-terminal-line={line.n}
              data-mark={line.mark}
              onClick={() => {
                setRecord(line)
                setRecordOpen(true)
              }}
            >
              <Text as='span' size='sm' family='mono' tone='muted' data-cell='time'>
                {clockText(line.at)}
              </Text>{' '}
              <Text as='span' title={mark.name} data-cell='mark'>
                <mark.Icon className='inline size-3.5 align-[-0.125em]' aria-label={mark.name} role='img' />
              </Text>{' '}
              <Text as='span' size='sm' family='mono' weight='medium' data-cell='seat'>
                {line.seat}
              </Text>{' '}
              <Text as='span' size='sm' family='mono' tone='muted' data-cell='round'>
                {line.round === null ? '' : `R${line.round}`}
              </Text>{' '}
              <Code data-cell='words' className='whitespace-pre-wrap'>
                {line.words}
              </Code>
              {line.detail === null ? null : (
                <Text
                  as='span'
                  tone='muted'
                  size='sm'
                  family='mono'
                  className='block whitespace-pre-wrap pl-8'
                  data-cell='detail'
                >
                  {line.detail}
                </Text>
              )}
            </Button>
          )
        })}
      </Flex>
      {pausedAt !== null && (
        <Flex align='center' wrap='wrap' gap={2}>
          <Text size='sm' tone='muted' role='status'>
            Not following · you scrolled up
          </Text>
          <Button
            size='sm'
            variant='outline'
            onClick={() => {
              viewport.current?.focus({ preventScroll: true })
              setPausedAt(null)
            }}
          >
            {newLines} new {newLines === 1 ? 'line' : 'lines'} · back to live
          </Button>
        </Flex>
      )}
      {lines.length > 0 && visible.length === 0 && (
        <Text size='sm' tone='muted'>
          No lines match these filters.
        </Text>
      )}
      {note === null ? null : (
        <Text tone='muted' size='sm' data-terminal-reading={reading}>
          {note}
        </Text>
      )}
      {placement === 'drawer' && (
        <Text size='xs' tone='muted'>
          last {DRAWER_LINE_LIMIT} lines · all on the task page
        </Text>
      )}
      <Dialog open={recordOpen} onOpenChange={setRecordOpen}>
        <DialogContent>
          <DialogTitle>Terminal record</DialogTitle>
          {record && <RecordDetails line={record} />}
        </DialogContent>
      </Dialog>
    </Flex>
  )
}

/** One read of the endpoint: a page, `'not-found'` for an unknown task, or `'failed'` for anything else. */
export type TerminalFetch = (after: number) => Promise<TerminalPageView | 'not-found' | 'failed'>

export function endpointFetch(repository: string, task: number): TerminalFetch {
  return async (after) => {
    const [owner = '', repo = ''] = repository.split('/')
    const query = new URLSearchParams({ owner, repo, task: String(task), after: String(after) })
    try {
      const response = await fetch(`${TERMINAL_ROUTE}?${query}`, { cache: 'no-store' })
      if (response.status === 404) return 'not-found'
      if (!response.ok) return 'failed'
      return parseTerminalPage(await response.text()) ?? 'failed'
    } catch {
      return 'failed'
    }
  }
}

export type TaskTerminalProps = TerminalPresentation & {
  repository: string
  task: number
  placement?: TerminalPlacement
  /** Replaces the endpoint, for a test. */
  read?: TerminalFetch
  pollMs?: number
}

export function TaskTerminal(props: TaskTerminalProps) {
  return <LiveTerminal key={`${props.repository}#${props.task}:${props.placement ?? 'page'}`} {...props} />
}

/** Read every page after the last cursor, keeping the drawer's history bounded independently of paging. */
function LiveTerminal({
  repository,
  task,
  read,
  pollMs = TERMINAL_POLL_MS,
  placement = 'page',
  embedded,
  scrollToTurn
}: TaskTerminalProps) {
  const [{ lines, received }, setHistory] = useState({ lines: [] as TerminalLineView[], received: 0 })
  const [leftOut, setLeftOut] = useState(0)
  const [reading, setReading] = useState<TerminalReading>('loading')

  useEffect(() => {
    const fetchPage = read ?? endpointFetch(repository, task)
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
      embedded={embedded}
      scrollToTurn={scrollToTurn}
    />
  )
}
