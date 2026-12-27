'use client'

import type {
  StatisticsAnswerDetail,
  StatisticsCell,
  StatisticsColumn,
  StatisticsLinks,
  StatisticsRow,
  StatisticsRun
} from '@vinaya/statistics'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import { useState } from 'react'
import { Button, Frame, FrameSurface, Heading, StatePanel, StatusMark, Text } from '../components'
import { countText } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { STATISTICS_TONE_INK, StatisticsCountStrip } from './parts'
import { StatisticsGapNotice } from './states'

/** Each column kind's width on a wide screen; the key column comes first. */
const KEY_WIDTH = '12rem'
const COLUMN_WIDTH: Record<StatisticsColumn['kind'], string> = {
  value: '5.75rem',
  wide: 'minmax(0,1fr)',
  end: '9.5rem'
}

/** Below 700px of its own width a row is a block of labelled values: two to a line, the key and any wide value on
 * lines of their own. A table of one value column keeps the key and its value on one line, unlabelled. */
const NARROW_ROW = '@max-[700px]:grid-cols-2! @max-[700px]:gap-y-2.5 @max-[700px]:py-4'
const NARROW_SINGLE_ROW = '@max-[700px]:grid-cols-[minmax(0,1fr)_auto]! @max-[700px]:py-3.5'

/** A value's column, spoken before it on every row; drawn over it too where the row is a block of labelled values. */
function ColumnLabel({ label, drawn }: { label: string; drawn: boolean }) {
  return (
    <>
      <Text
        as='span'
        size='sm'
        tone='muted'
        className={cn('sr-only', drawn && '@max-[700px]:not-sr-only @max-[700px]:mb-0.5 @max-[700px]:block')}
      >
        {label}
      </Text>{' '}
    </>
  )
}

/** The columns' widths. They always fill the row: with no wide column to take the room left, the values share it. */
function templateOf(columns: readonly StatisticsColumn[]): string {
  if (columns.length === 1) return 'minmax(0,1fr) minmax(0,1fr)'
  const filled = columns.some((column) => column.kind === 'wide')
  return [
    KEY_WIDTH,
    ...columns.map(({ kind }) => (kind === 'value' && !filled ? 'minmax(5.75rem,1fr)' : COLUMN_WIDTH[kind]))
  ].join(' ')
}

/** The rounds a key went green in, as three bars and their counts, as long as the key's share of the longest row. */
function RoundsCell({ counts, most }: { counts: readonly [number, number, number]; most: number }) {
  const [first, second, later] = counts
  const shades = ['bg-success', 'bg-success/55', 'bg-success/25']
  const total = first + second + later
  return (
    <span
      role='img'
      className='flex w-full min-w-0 items-center gap-3'
      aria-label={`Green in round 1: ${first}, round 2: ${second}, round 3 or later: ${later}`}
    >
      {/* As long as this key's green runs against the row with the most, so rows compare by length; the counts
          follow the bar, and the room they need is kept free so a large count never leaves its column. Each round
          takes its share of the bar. */}
      {total > 0 ? (
        <span
          aria-hidden
          className='flex h-2.5 flex-none gap-0.5 overflow-hidden rounded-sm'
          style={{ width: `calc((100% - 5.5rem) * ${total / Math.max(most, total)})` }}
        >
          {counts.map((count, index) =>
            count > 0 ? (
              <span
                key={index}
                className={cn('h-full rounded-sm', shades[index])}
                style={{ width: `${(count / total) * 100}%` }}
              />
            ) : null
          )}
        </span>
      ) : null}
      <Text as='span' aria-hidden size='sm' tone='muted' className='flex-none tabular-nums'>
        {first}, {second}, {later}
      </Text>
    </span>
  )
}

function Cell({
  cell,
  column,
  single,
  most
}: {
  cell: StatisticsCell
  column: StatisticsColumn
  single: boolean
  most: number
}) {
  const align =
    column.kind === 'end' ? cn('text-right', !single && '@max-[700px]:text-left') : single ? 'text-right' : 'text-left'
  const wide = column.kind === 'wide' && !single ? '@max-[700px]:col-span-full' : ''
  const label = <ColumnLabel label={column.label} drawn={!single} />
  if (cell.kind === 'rounds') {
    return (
      <span className={cn('relative', wide)}>
        {label}
        <RoundsCell counts={cell.counts} most={most} />
      </span>
    )
  }
  return (
    <span className={cn('relative', align, wide, STATISTICS_TONE_INK[cell.tone])}>
      {label}
      {cell.text}
    </span>
  )
}

/**
 * The per-key list, laid out as a table: one row per key, the picked row's runs shown under it. Each row is a button
 * that picks it and names every value with its column, so it is a group of buttons to assistive technology, not a table.
 */
function KeyTable({
  detail,
  picked,
  onPick
}: {
  detail: StatisticsAnswerDetail
  picked: string | null
  onPick: (key: string) => void
}) {
  const template = templateOf(detail.columns)
  const single = detail.columns.length === 1
  // The most green runs any row's rounds add up to: every rounds bar is drawn against it.
  const most = Math.max(
    0,
    ...detail.rows.flatMap((row) =>
      row.cells.map((cell) => (cell.kind === 'rounds' ? cell.counts[0] + cell.counts[1] + cell.counts[2] : 0))
    )
  )
  return (
    <div role='group' aria-label={detail.tableLabel} className='overflow-x-auto px-3 py-2'>
      <div className='min-w-0 @min-[701px]:min-w-[56rem]'>
        <div
          aria-hidden
          className='grid gap-3 border-b border-border px-3 py-3.5 @max-[700px]:hidden'
          style={{ gridTemplateColumns: template }}
        >
          {[{ label: detail.keyLabel, kind: 'value' as const }, ...detail.columns].map((column, at) => (
            <Text
              key={column.label}
              as='span'
              size='sm'
              tone='muted'
              className={column.kind === 'end' || (single && at === 1) ? 'text-right' : undefined}
            >
              {column.label}
            </Text>
          ))}
        </div>
        {detail.rows.map((row) => (
          <Button
            key={row.key}
            variant='ghost'
            size='block'
            aria-pressed={picked === row.key}
            onClick={() => onPick(row.key)}
            className={cn(
              // the list cuts at its edges, so the focus line stands inside the row
              'grid w-full items-center gap-3 rounded-none border-b border-border px-3 py-3.5 font-mono text-foreground -outline-offset-2',
              picked === row.key && 'bg-primary/5',
              single ? NARROW_SINGLE_ROW : NARROW_ROW
            )}
            style={{ gridTemplateColumns: template }}
          >
            <Text
              as='span'
              size='md'
              weight='semibold'
              className={cn('wrap-anywhere', !single && '@max-[700px]:col-span-full')}
            >
              {row.key}
            </Text>
            {row.cells.map((cell, index) => {
              const column = detail.columns[index]
              return column ? <Cell key={column.label} cell={cell} column={column} single={single} most={most} /> : null
            })}
          </Button>
        ))}
      </div>
    </div>
  )
}

/** Whether every row says only what a bar of the answer already says beside it. */
function repeatsBars({ answer, columns, rows }: StatisticsAnswerDetail): boolean {
  if (columns.length !== 1) return false
  return rows.every(({ key, cells: [cell] }) =>
    answer.bars.some(({ label, value }) => label === key && cell?.kind !== 'rounds' && cell?.text === value)
  )
}

/** The picked answer's per-key table on its own surface; none when the bars above it say the same. */
export function StatisticsAnswerTable({ detail }: { detail: StatisticsAnswerDetail }) {
  const [picked, setPicked] = useState<string | null>(detail.rows[0]?.key ?? null)
  if (repeatsBars(detail)) return null
  return (
    <FrameSurface className='@container'>
      <KeyTable detail={detail} picked={picked} onPick={setPicked} />
    </FrameSurface>
  )
}

/**
 * One run behind a figure: its state, title, repository and work, process, rounds, time, and its task page. Its six
 * columns need about 1000px; in a narrower frame (a showcase panel, a side pane) the run's words take the first line
 * and its process, rounds and time the second, so no column is ever squeezed to nothing and wrapped word by word.
 */
function StatisticsRunRow({ run, href }: { run: StatisticsRun; href: string | null }) {
  return (
    <div
      data-slot='statistics-run'
      data-state={run.state}
      className='grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,max-content)_6rem_6rem_9.5rem] items-center gap-3.5 border-b border-border px-5 py-3 last:border-b-0 @max-[1000px]:grid-cols-[1.75rem_auto_auto_auto_minmax(0,1fr)] @max-[1000px]:gap-x-5 @max-[1000px]:gap-y-1.5 @max-[1000px]:[&>:nth-child(1)]:col-start-1 @max-[1000px]:[&>:nth-child(1)]:row-start-1 @max-[1000px]:[&>:nth-child(1)]:row-span-2 @max-[1000px]:[&>:nth-child(1)]:self-start @max-[1000px]:[&>:nth-child(2)]:col-start-2 @max-[1000px]:[&>:nth-child(2)]:col-span-4 @max-[1000px]:[&>:nth-child(2)]:row-start-1 @max-[1000px]:[&>:nth-child(n+3)]:row-start-2 @max-[1000px]:[&>:nth-child(3)]:col-start-2 @max-[1000px]:[&>:nth-child(4)]:col-start-3 @max-[1000px]:[&>:nth-child(5)]:col-start-4 @max-[1000px]:[&>:nth-child(6)]:col-start-5'
    >
      <StatusMark kind='run' state={run.state} iconOnly />
      <span className='flex min-w-0 flex-col gap-0.5'>
        <Text as='span' size='md' weight='medium' tone='foreground' className='truncate'>
          {run.title}
        </Text>
        <Text as='span' size='sm' family='mono' tone='muted'>
          <span className='text-foreground'>{run.repository}</span> · {run.reference}
          {run.sweptBecause === undefined ? null : (
            <span data-slot='statistics-run-swept'> · ended by the sweep: {run.sweptBecause}</span>
          )}
        </Text>
      </span>
      <Text as='span' size='sm' family='mono' tone='muted'>
        {run.process}
      </Text>
      <Text as='span' size='md' family='mono'>
        {run.rounds}
      </Text>
      <Text as='span' size='md' family='mono' tone='muted'>
        {run.time}
      </Text>
      {href ? (
        <Button asChild variant='inline' className='min-h-6 justify-end gap-1.5 text-foreground'>
          <NextLink href={href} variant='unstyled'>
            <Text as='span' size='sm' family='mono'>
              Mission Control
            </Text>
            <ArrowUpRight aria-hidden className='size-3.5' />
          </NextLink>
        </Button>
      ) : (
        <span />
      )}
    </div>
  )
}

/** The runs behind the picked key. */
function RunsBehind({ row, links }: { row: StatisticsRow; links: StatisticsLinks }) {
  return (
    <section aria-label='Runs behind this figure' data-slot='statistics-runs' className='flex flex-col'>
      <div className='flex flex-wrap items-baseline gap-3 border-b border-border px-5 py-3.5'>
        <Text as='span' size='md' weight='semibold' tone='foreground'>
          Runs behind {row.key}
        </Text>
        <Text as='span' size='md' tone='muted'>
          {countText(row.runCount)} runs, showing {countText(row.runs.length)}
        </Text>
      </div>
      {row.runs.length > 0 ? (
        <div className='flex flex-col'>
          {row.runs.map((run) => (
            <StatisticsRunRow key={run.id} run={run} href={links.runHref(run)} />
          ))}
        </div>
      ) : (
        <StatePanel size='line' state='empty' title='No run is listed behind this figure.' className='px-5 py-4' />
      )}
    </section>
  )
}

/** The way back to every answer, a link or a button, drawn the same. */
const BACK = 'min-h-6 w-fit gap-1.5 text-muted-foreground'
const BACK_LABEL = (
  <>
    <ArrowLeft aria-hidden className='size-3.5' />
    <Text as='span' size='md'>
      All answers
    </Text>
  </>
)

/**
 * One answer opened: the way back, its number and question, what it counts, its coverage strip, the per-key table
 * and the runs behind the picked key, the first row to begin with. `onBack`
 * goes back in place instead of following the board's link; `back={false}` draws no way back, for a place that keeps
 * every answer in view beside it.
 */
export function StatisticsAnswerPage({
  detail,
  links,
  period,
  onBack,
  back = true,
  onRetry,
  retrying,
  picture = false
}: {
  detail: StatisticsAnswerDetail
  links: StatisticsLinks
  /** The period the answer covers, in words, for a page that fixes one. */
  period?: string
  onBack?: () => void
  back?: boolean
  /** Reads the Log again; offered where a source of the answer was not read. */
  onRetry?: () => void
  /** It is being read again: the answer stays, with the button busy. */
  retrying?: boolean
  /** Draw the question as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  const [picked, setPicked] = useState<string | null>(detail.rows[0]?.key ?? null)
  const row = detail.rows.find((r) => r.key === picked) ?? null
  return (
    <div data-slot='statistics-answer-page' data-answer={detail.answer.id} className='@container flex flex-1 flex-col'>
      <div className='flex flex-col gap-2 p-2 @min-[701px]:gap-4 @min-[701px]:px-7 @min-[701px]:pt-5'>
        <section className='flex flex-col gap-2.5 px-4 pt-1'>
          {!back ? null : onBack ? (
            <Button variant='inline' onClick={onBack} className={BACK}>
              {BACK_LABEL}
            </Button>
          ) : (
            <Button asChild variant='inline' className={BACK}>
              <NextLink href={links.boardHref} variant='unstyled'>
                {BACK_LABEL}
              </NextLink>
            </Button>
          )}
          <div className='flex flex-wrap items-baseline gap-3.5'>
            <Text as='span' size='sm' family='mono' tone='muted' tracking='widest'>
              {detail.answer.number}
            </Text>
            <Heading
              level={1}
              plain={picture}
              variant='title'
              weight='semibold'
              tracking='normal'
              tone='foreground'
              className='m-0'
            >
              {detail.answer.question}
            </Heading>
          </div>
          <Text size='md' tone='muted' leading='normal' className='m-0 max-w-3xl'>
            {detail.summary}
          </Text>
          {period ? (
            <Text size='sm' family='mono' tone='muted' className='m-0'>
              {period}
            </Text>
          ) : null}
        </section>
        {detail.gap ? <StatisticsGapNotice gap={detail.gap} onRetry={onRetry} retrying={retrying} /> : null}
        <StatisticsCountStrip counts={detail.coverage} label='Coverage' />
        <Frame className='flex flex-col'>
          <FrameSurface>
            <KeyTable detail={detail} picked={picked} onPick={setPicked} />
          </FrameSurface>
          {row ? (
            <FrameSurface>
              <RunsBehind row={row} links={links} />
            </FrameSurface>
          ) : null}
        </Frame>
      </div>
      <footer className='mt-auto px-4 pt-2 pb-5.5 @min-[701px]:px-11'>
        <Text size='md' tone='muted' className='m-0'>
          {detail.footnote}
        </Text>
      </footer>
    </div>
  )
}
