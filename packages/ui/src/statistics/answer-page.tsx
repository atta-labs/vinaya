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
import {
  Button,
  Frame,
  Heading,
  StatePanel,
  StatusMark,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text
} from '../components'
import { countText } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { STATISTICS_TONE_INK, StatisticsCountStrip } from './parts'
import { StatisticsGapNotice } from './states'

/** Under 700px of the table's own width a row is a block of labelled values, two to a line, the key and any wide value
 * on lines of their own. A table of one value column keeps the key and its value on one line, unlabelled. */
const NARROW_ROW = '@max-[701px]/tbl:grid @max-[701px]/tbl:grid-cols-2 @max-[701px]/tbl:py-2'
const NARROW_SINGLE_ROW = '@max-[701px]/tbl:grid @max-[701px]/tbl:grid-cols-[minmax(0,1fr)_auto]'
const CELL =
  'px-3 py-3 @min-[701px]/tbl:first:pl-5 @min-[701px]/tbl:last:pr-5 @max-[701px]/tbl:px-4 @max-[701px]/tbl:py-1.5'

/** A value's column, before it where the narrow row has no head: drawn, or only spoken in a table of one value. */
function ColumnLabel({ label, drawn }: { label: string; drawn: boolean }) {
  return (
    <Text
      as='span'
      size='sm'
      family='sans'
      tone='muted'
      className={cn('@min-[701px]/tbl:hidden', drawn ? 'mb-0.5 block' : 'sr-only')}
    >
      {label}{' '}
    </Text>
  )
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
  return (
    <TableCell
      className={cn(
        CELL,
        single
          ? 'text-right'
          : column.kind === 'end' && '@min-[701px]/tbl:text-right @min-[701px]/tbl:whitespace-nowrap',
        column.kind === 'wide' && !single && '@max-[701px]/tbl:col-span-full @min-[701px]/tbl:w-1/3',
        cell.kind !== 'rounds' && STATISTICS_TONE_INK[cell.tone]
      )}
    >
      <ColumnLabel label={column.label} drawn={!single} />
      {cell.kind === 'rounds' ? <RoundsCell counts={cell.counts} most={most} /> : cell.text}
    </TableCell>
  )
}

/** The per-key table: one row per key; a press anywhere on a row picks it, and its runs show under the table. */
function KeyTable({
  detail,
  picked,
  onPick
}: {
  detail: StatisticsAnswerDetail
  picked: string | null
  onPick: (key: string) => void
}) {
  const single = detail.columns.length === 1
  // The most green runs any row's rounds add up to: every rounds bar is drawn against it.
  const most = Math.max(
    0,
    ...detail.rows.flatMap((row) =>
      row.cells.map((cell) => (cell.kind === 'rounds' ? cell.counts[0] + cell.counts[1] + cell.counts[2] : 0))
    )
  )
  return (
    <Table aria-label={detail.tableLabel} containerClassName='bg-card'>
      <TableHeader className='@max-[701px]/tbl:hidden'>
        <TableRow>
          <TableHead className={CELL}>{detail.keyLabel}</TableHead>
          {detail.columns.map((column) => (
            <TableHead key={column.label} className={cn(CELL, (single || column.kind === 'end') && 'text-right')}>
              {column.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody className='font-mono'>
        {detail.rows.map((row) => (
          <TableRow
            key={row.key}
            data-state={picked === row.key ? 'selected' : undefined}
            className={cn('relative', single ? NARROW_SINGLE_ROW : NARROW_ROW)}
          >
            <TableCell className={cn(CELL, !single && '@max-[701px]/tbl:col-span-full')}>
              {/* the button's target is the whole row */}
              <Button
                variant='inline'
                aria-pressed={picked === row.key}
                onClick={() => onPick(row.key)}
                className='whitespace-normal text-left text-foreground after:absolute after:inset-0 @min-[701px]/tbl:whitespace-nowrap'
              >
                <Text as='span' size='md' weight='semibold' family='mono' className='wrap-break-word'>
                  {row.key}
                </Text>
              </Button>
            </TableCell>
            {row.cells.map((cell, index) => {
              const column = detail.columns[index]
              return column ? <Cell key={column.label} cell={cell} column={column} single={single} most={most} /> : null
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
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
  return <KeyTable detail={detail} picked={picked} onPick={setPicked} />
}

/**
 * One run behind a figure: its state, title, repository and work, process, rounds, time, and its task page. In a narrow
 * table the run's words take the first line, and its process, rounds and time the next.
 */
function StatisticsRunRow({ run, href }: { run: StatisticsRun; href: string | null }) {
  const cell = 'px-5 py-3 @max-4xl/tbl:py-1 @max-4xl/tbl:pr-0'
  return (
    <TableRow
      data-slot='statistics-run'
      data-state={run.state}
      className='@max-4xl/tbl:flex @max-4xl/tbl:flex-wrap @max-4xl/tbl:items-center @max-4xl/tbl:py-2'
    >
      <TableCell className={cn(cell, '@max-4xl/tbl:w-full @max-4xl/tbl:pr-5 @4xl/tbl:w-full @4xl/tbl:max-w-0')}>
        <div className='flex items-center gap-3.5'>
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
        </div>
      </TableCell>
      <TableCell className={cn(cell, 'font-mono text-muted-foreground @4xl/tbl:whitespace-nowrap')}>
        {run.process}
      </TableCell>
      <TableCell className={cn(cell, 'whitespace-nowrap font-mono')}>{run.rounds}</TableCell>
      <TableCell className={cn(cell, 'whitespace-nowrap font-mono text-muted-foreground')}>{run.time}</TableCell>
      {href ? (
        <TableCell className={cn(cell, 'whitespace-nowrap')}>
          <Button asChild variant='inline' className='min-h-6 gap-1.5 text-foreground'>
            <NextLink href={href} variant='unstyled'>
              <Text as='span' size='sm' family='mono'>
                Mission Control
              </Text>
              <ArrowUpRight aria-hidden className='size-3.5' />
            </NextLink>
          </Button>
        </TableCell>
      ) : null}
    </TableRow>
  )
}

/** The runs behind the picked key. */
function RunsBehind({ row, links }: { row: StatisticsRow; links: StatisticsLinks }) {
  return (
    <section aria-label='Runs behind this figure' data-slot='statistics-runs' className='flex flex-col'>
      <div className='flex flex-wrap items-baseline gap-3 px-3 py-3'>
        <Text as='span' size='md' weight='semibold' tone='foreground'>
          Runs behind {row.key}
        </Text>
        <Text as='span' size='md' tone='muted'>
          {countText(row.runCount)} runs, showing {countText(row.runs.length)}
        </Text>
      </div>
      {row.runs.length > 0 ? (
        <Table aria-label={`Runs behind ${row.key}`} containerClassName='bg-card'>
          <TableHeader className='@max-4xl/tbl:hidden'>
            <TableRow>
              {['Run', 'Ran with', 'Rounds', 'Time'].map((name) => (
                <TableHead key={name} className='px-5'>
                  {name}
                </TableHead>
              ))}
              {row.runs.some((run) => links.runHref(run)) ? (
                <TableHead>
                  <span className='sr-only'>Open</span>
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {row.runs.map((run) => (
              <StatisticsRunRow key={run.id} run={run} href={links.runHref(run)} />
            ))}
          </TableBody>
        </Table>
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
    <div
      data-slot='statistics-answer-page'
      data-unlit=''
      data-answer={detail.answer.id}
      className='@container flex flex-1 flex-col'
    >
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
          <KeyTable detail={detail} picked={picked} onPick={setPicked} />
          {row ? <RunsBehind row={row} links={links} /> : null}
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
