'use client'

import { Code, Heading, Text } from '@vinaya/ui'
import { Check, ChevronRight, Diamond, type LucideIcon, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  parseTerminalPage,
  TERMINAL_ROUTE,
  type TerminalLineView,
  type TerminalMarkName,
  type TerminalPageView
} from '@/lib/mission-control-protocol'

/**
 * One task's terminal: its lines as `vinaya task status --follow` words them, oldest at the top and newest at the
 * bottom, each with its time, mark, seat, round and words, and a failed step's first error line beneath it. The page
 * reads the terminal endpoint with the session it already holds and adds what each later page returns below. It
 * words nothing itself.
 */

/** How often the page asks for lines after the newest it holds. */
export const TERMINAL_POLL_MS = 2_000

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

export type TerminalViewProps = {
  repository: string
  task: number
  lines: readonly TerminalLineView[]
  leftOut: number
  reading: TerminalReading
}

function readingText(reading: TerminalReading, empty: boolean): string | null {
  if (reading === 'not-found') return 'This task is not in the picture Studio holds.'
  if (reading === 'failed') return 'The terminal could not be read; the lines shown are the last ones read.'
  if (reading === 'loading') return 'Reading the terminal…'
  return empty ? 'No line recorded yet.' : null
}

/** The lines as they stand, with what the page knows about how complete they are. */
export function TerminalView({ repository, task, lines, leftOut, reading }: TerminalViewProps) {
  const note = readingText(reading, lines.length === 0)
  return (
    <section className='flex flex-col gap-3' data-task-terminal>
      <Heading level={1} size='2xl'>
        Task {task}
      </Heading>
      <Text tone='muted' size='sm'>
        Repository {repository} · the terminal, as the shell follower prints it
      </Text>
      {leftOut > 0 ? (
        <Text tone='muted' size='sm' data-left-out>
          {leftOut} older line{leftOut === 1 ? ' is' : 's are'} not shown.
        </Text>
      ) : null}
      <Text as='div' family='mono' size='sm' className='flex flex-col gap-0.5' data-terminal-lines>
        {lines.map((line) => {
          const mark = MARKS[line.mark]
          return (
            <Text as='div' family='mono' size='sm' key={line.n} data-terminal-line={line.n} data-mark={line.mark}>
              <Text as='span' tone='muted' data-cell='time'>
                {clockText(line.at)}
              </Text>{' '}
              <Text as='span' title={mark.name} data-cell='mark'>
                <mark.Icon className='inline size-3.5 align-[-0.125em]' aria-label={mark.name} role='img' />
              </Text>{' '}
              <Text as='span' weight='medium' data-cell='seat'>
                {line.seat}
              </Text>{' '}
              <Text as='span' tone='muted' data-cell='round'>
                {line.round === null ? '' : `R${line.round}`}
              </Text>{' '}
              <Code data-cell='words'>{line.words}</Code>
              {line.detail === null ? null : (
                <Text as='div' tone='muted' size='sm' family='mono' className='pl-8' data-cell='detail'>
                  · {line.detail}
                </Text>
              )}
            </Text>
          )
        })}
      </Text>
      {note === null ? null : (
        <Text tone='muted' size='sm' data-terminal-reading={reading}>
          {note}
        </Text>
      )}
    </section>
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

export type TaskTerminalProps = {
  repository: string
  task: number
  /** Replaces the endpoint, for a test. */
  read?: TerminalFetch
  pollMs?: number
}

/** The live terminal: reads every page after the newest line it holds, then asks again every `pollMs`. */
export function TaskTerminal({ repository, task, read, pollMs = TERMINAL_POLL_MS }: TaskTerminalProps) {
  const [lines, setLines] = useState<TerminalLineView[]>([])
  const [leftOut, setLeftOut] = useState(0)
  const [reading, setReading] = useState<TerminalReading>('loading')

  useEffect(() => {
    const fetchPage = read ?? endpointFetch(repository, task)
    let after = 0
    let revision = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const step = async (): Promise<void> => {
      const page = await fetchPage(after)
      if (stopped) return
      if (page === 'not-found' || page === 'failed') {
        setReading(page)
      } else {
        const receivedRevision = page.revision ?? 0
        if (receivedRevision !== revision) {
          revision = receivedRevision
          setLines([])
          setLeftOut(0)
          if (after !== 0) {
            after = 0
            void step()
            return
          }
        }
        after = page.next
        setReading('open')
        if (page.leftOut > 0) setLeftOut((held) => held + page.leftOut)
        if (page.lines.length > 0) setLines((held) => [...held, ...page.lines])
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
  }, [repository, task, read, pollMs])

  return <TerminalView repository={repository} task={task} lines={lines} leftOut={leftOut} reading={reading} />
}
