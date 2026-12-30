'use client'

import { type ReactNode, type Ref, type UIEvent, useLayoutEffect, useRef } from 'react'
import { Button } from '../components'
import { useScrolls } from '../lib/scroll-box'
import { cn } from '../lib/utils'

/**
 * One line of a log. Each part is the caller's own node, so the caller keeps its own data attributes on it; the log
 * only lays the parts out. `who` names whose line it is: a task in the board's feed, a seat and round in a task's
 * terminal.
 */
export type LogLineItem = {
  key: string
  time: ReactNode
  who: ReactNode
  mark: ReactNode
  words: ReactNode
  /** A second line under the words, such as a failed step's error. */
  detail?: ReactNode
  /** A text colour class for the whole line, its time and who included, in place of the log's quiet ink. */
  ink?: string
  /** The line's own tone: a background for a line that needs a person, a colour for a failure. */
  className?: string
  /** Data attributes for the line itself. */
  attributes?: Record<`data-${string}`, string | undefined>
  /** A line that opens something when chosen renders as a button. */
  onSelect?: () => void
}

export type LogLinesProps = {
  /** Newest first: a new line appears at the top, where the reader already looks. */
  lines: readonly LogLineItem[]
  /** While following, the log stays at its top as lines arrive. */
  following: boolean
  onScroll?: (event: UIEvent<HTMLDivElement>) => void
  viewportRef?: Ref<HTMLDivElement>
  label: string
  /** Shown in place of the lines when there are none. */
  empty?: ReactNode
  /** After the oldest line, such as a note that older lines are not shown. */
  end?: ReactNode
  className?: string
  attributes?: Record<`data-${string}`, string | undefined>
  /** Whether the log pads its own sides: off when it sits inside a container that already pads them. */
  gutter?: boolean
  /**
   * From what width each line reads on one row. A short `who` (a task number) fits from 480px; a long one (a seat and
   * round, "Security review R1") would take half a narrow row, so it waits for 720px and sits above the words before.
   */
  oneRowFrom?: 480 | 720
}

/** The classes that switch a log to one row per line, written out in full for each width so Tailwind sees them. */
const ONE_ROW = {
  480: {
    line: '@min-[480px]/log:gap-y-0',
    grid: '@min-[480px]/log:grid-cols-[auto_auto_16px_minmax(0,1fr)]',
    lead: '@min-[480px]/log:contents @min-[480px]/log:text-sm'
  },
  720: {
    line: '@min-[720px]/log:gap-y-0',
    grid: '@min-[720px]/log:grid-cols-[auto_auto_16px_minmax(0,1fr)]',
    lead: '@min-[720px]/log:contents @min-[720px]/log:text-sm'
  }
} as const

/** The reader is at the newest line when the log is within a line's height of its top. */
export const LOG_TOP_SLACK_PX = 8

/** Whether a log's viewport is at its newest line. */
export function atNewest(el: HTMLElement): boolean {
  return el.scrollTop <= LOG_TOP_SLACK_PX
}

/** A line's place in the log's grid; the log itself sets the lines' type, so a line that acts keeps the library's look. */
const LINE_CLASS = 'col-span-full grid grid-cols-subgrid gap-x-3 gap-y-0.5 py-0.5 text-left'

/**
 * The one log every Mission Control surface shows: the board's live feed and a task's terminal. Newest first; each
 * line reads time, who, mark and words on one row when the log is wide enough, and puts the time and who on their own
 * smaller row above the mark and words when it is narrow.
 */
export function LogLines({
  lines,
  following,
  onScroll,
  viewportRef,
  label,
  empty,
  end,
  className,
  attributes,
  gutter = true,
  oneRowFrom = 480
}: LogLinesProps) {
  const oneRow = ONE_ROW[oneRowFrom]
  const own = useRef<HTMLDivElement | null>(null)
  const newest = lines[0]?.key ?? null
  const scrolls = useScrolls(own, `${lines.length} ${newest}`)

  useLayoutEffect(() => {
    const el = own.current
    if (following && el) el.scrollTop = 0
  }, [following, newest])

  return (
    <div className={cn('@container/log flex min-h-0 flex-1 flex-col', className)}>
      <div
        ref={(el) => {
          own.current = el
          if (typeof viewportRef === 'function') viewportRef(el)
          else if (viewportRef) viewportRef.current = el
        }}
        role='log'
        aria-label={label}
        // a stop for the Tab key only while there is something to scroll to; the terminal hands it the focus either way
        tabIndex={scrolls ? 0 : -1}
        onScroll={onScroll}
        className={cn(
          'grid min-h-0 flex-1 grid-cols-[16px_minmax(0,1fr)] content-start gap-y-1.75 overflow-y-auto pt-3 pb-4.5 font-mono text-sm leading-normal -outline-offset-2',
          oneRow.grid,
          gutter && 'px-4 lg:px-6'
        )}
        data-following={following ? 'true' : 'false'}
        {...attributes}
      >
        {lines.length === 0 && empty ? <div className='col-span-full'>{empty}</div> : null}
        {lines.map((line) => {
          const parts = (
            <>
              {/* Narrow, the time and who sit on their own row above the mark and words; wide, all four on one row. */}
              <span
                className={cn('col-start-2 flex min-w-0 gap-3 text-xs text-muted-foreground', oneRow.lead, line.ink)}
              >
                <span className='whitespace-nowrap'>{line.time}</span>
                <span className='min-w-0 truncate'>{line.who}</span>
              </span>
              <span className={cn('flex h-5 items-center justify-center', line.ink)}>{line.mark}</span>
              <span className={cn('min-w-0 wrap-anywhere whitespace-pre-wrap', line.ink)}>
                {line.words}
                {line.detail ? (
                  <span className={cn('block', !line.ink && 'text-muted-foreground')}>{line.detail}</span>
                ) : null}
              </span>
            </>
          )
          // The line's own tone and attributes sit on its row; a line that opens its record holds a library button that
          // spans the row, so the button keeps the look the library gives it.
          return (
            <div key={line.key} className={cn(LINE_CLASS, oneRow.line, line.className)} {...line.attributes}>
              {line.onSelect ? (
                <Button
                  variant='ghost'
                  size='block'
                  aria-haspopup='dialog'
                  className={cn(LINE_CLASS, 'py-0 -outline-offset-2')}
                  onClick={line.onSelect}
                >
                  {parts}
                </Button>
              ) : (
                parts
              )}
            </div>
          )
        })}
        {end ? <div className='col-span-full pt-2'>{end}</div> : null}
      </div>
    </div>
  )
}
