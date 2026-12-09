'use client'

import { Button as AriakitButton } from '@ariakit/react'
import type {
  StatisticsAnswerDetail,
  StatisticsCell,
  StatisticsColumn,
  StatisticsLinks,
  StatisticsRow,
  StatisticsRun,
  StatisticsRunState
} from '@vinaya/statistics'
import { ArrowLeft, ArrowUpRight, CircleCheck, CirclePause, CircleX, Hand, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { STATISTICS_TONE_INK, StatisticsCountStrip } from './parts'
import { StatisticsGapNotice } from './states'

/** Each column kind's width on a wide screen; the key column comes first. */
const KEY_WIDTH = '10rem'
const COLUMN_WIDTH: Record<StatisticsColumn['kind'], string> = {
  value: '5.75rem',
  wide: 'minmax(0,1fr)',
  end: '9.5rem'
}

/** Below 700px of its own width a row is a block of labelled values: two to a line, the key and any wide value on
 * lines of their own. A table of one value column keeps the key and its value on one line, unlabelled. */
const NARROW_ROW = '@max-[700px]:grid-cols-2! @max-[700px]:gap-y-2.5 @max-[700px]:py-4'
const NARROW_SINGLE_ROW = '@max-[700px]:grid-cols-[minmax(0,1fr)_auto]! @max-[700px]:py-3.5'
const NARROW_LABEL =
  '@max-[700px]:before:mb-0.5 @max-[700px]:before:block @max-[700px]:before:text-[0.65625rem] @max-[700px]:before:tracking-[0.14em] @max-[700px]:before:text-muted-foreground @max-[700px]:before:content-[attr(data-k)] @max-[700px]:text-left!'

function templateOf(columns: readonly StatisticsColumn[]): string {
  return [KEY_WIDTH, ...columns.map((column) => COLUMN_WIDTH[column.kind])].join(' ')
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
      <span aria-hidden className='flex-none text-xs text-muted-foreground tabular-nums'>
        {first} · {second} · {later}
      </span>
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
  const align = column.kind === 'end' ? 'text-right' : single ? 'text-left @max-[700px]:text-right' : 'text-left'
  const wide = column.kind === 'wide' && !single ? '@max-[700px]:col-span-full' : ''
  const label = single ? '' : NARROW_LABEL
  if (cell.kind === 'rounds') {
    return (
      <span data-k={column.label} className={cn(label, wide)}>
        <RoundsCell counts={cell.counts} most={most} />
      </span>
    )
  }
  return (
    <span data-k={column.label} className={cn(label, align, wide, STATISTICS_TONE_INK[cell.tone])}>
      {cell.text}
    </span>
  )
}

/** The per-key table: one row per key, the picked row's runs shown under it. A row is pressed to pick it. */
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
    <div role='table' aria-label={detail.tableLabel} className='overflow-x-auto px-4 pt-2 @min-[640px]:px-6'>
      <div className='min-w-0 @min-[701px]:min-w-[56rem]'>
        <div
          role='row'
          className='grid gap-4 border-b border-border px-3 py-3.5 font-mono text-[0.6875rem] tracking-[0.16em] text-muted-foreground @max-[700px]:hidden'
          style={{ gridTemplateColumns: template }}
        >
          <div role='columnheader'>{detail.keyLabel}</div>
          {detail.columns.map((column) => (
            <div key={column.label} role='columnheader' className={column.kind === 'end' ? 'text-right' : undefined}>
              {column.label}
            </div>
          ))}
        </div>
        {detail.rows.map((row) => (
          <AriakitButton
            key={row.key}
            role='row'
            aria-pressed={picked === row.key}
            onClick={() => onPick(row.key)}
            className={cn(
              'grid w-full cursor-pointer items-center gap-4 border-b border-border px-3 py-3.5 text-left font-mono text-sm text-foreground outline-none transition-colors hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50',
              picked === row.key && 'bg-primary/8',
              single ? NARROW_SINGLE_ROW : NARROW_ROW
            )}
            style={{ gridTemplateColumns: template }}
          >
            <span className={cn('font-semibold', !single && '@max-[700px]:col-span-full')}>{row.key}</span>
            {row.cells.map((cell, index) => {
              const column = detail.columns[index]
              return column ? <Cell key={column.label} cell={cell} column={column} single={single} most={most} /> : null
            })}
          </AriakitButton>
        ))}
      </div>
    </div>
  )
}

const RUN_MARK: Record<StatisticsRunState, { icon: LucideIcon; label: string; ink: string }> = {
  green: { icon: CircleCheck, label: 'Green', ink: STATISTICS_TONE_INK.success },
  escalated: { icon: Hand, label: 'Escalated to a person', ink: STATISTICS_TONE_INK.warning },
  paused: { icon: CirclePause, label: 'Paused', ink: STATISTICS_TONE_INK.muted },
  stopped: { icon: CircleX, label: 'Stopped', ink: STATISTICS_TONE_INK.destructive }
}

/**
 * One run behind a figure: its state, title, repository and work, process, rounds, time, and its task page. Its six
 * columns need about 1000px; in a narrower frame (a showcase panel, a side pane) the run's words take the first line
 * and its process, rounds and time the second, so no column is ever squeezed to nothing and wrapped word by word.
 */
export function StatisticsRunRow({ run, href }: { run: StatisticsRun; href: string | null }) {
  const mark = RUN_MARK[run.state]
  const Icon = mark.icon
  return (
    <div
      data-slot='statistics-run'
      data-state={run.state}
      className='grid grid-cols-[1.75rem_minmax(0,1fr)_10.5rem_7rem_7rem_9.5rem] items-center gap-3.5 border-b border-border px-5 py-3 last:border-b-0 @max-[1000px]:grid-cols-[1.75rem_auto_auto_auto_minmax(0,1fr)] @max-[1000px]:gap-x-5 @max-[1000px]:gap-y-1.5 @max-[1000px]:[&>:nth-child(1)]:col-start-1 @max-[1000px]:[&>:nth-child(1)]:row-start-1 @max-[1000px]:[&>:nth-child(1)]:row-span-2 @max-[1000px]:[&>:nth-child(1)]:self-start @max-[1000px]:[&>:nth-child(2)]:col-start-2 @max-[1000px]:[&>:nth-child(2)]:col-span-4 @max-[1000px]:[&>:nth-child(2)]:row-start-1 @max-[1000px]:[&>:nth-child(n+3)]:row-start-2 @max-[1000px]:[&>:nth-child(3)]:col-start-2 @max-[1000px]:[&>:nth-child(4)]:col-start-3 @max-[1000px]:[&>:nth-child(5)]:col-start-4 @max-[1000px]:[&>:nth-child(6)]:col-start-5'
    >
      <span role='img' aria-label={mark.label} title={mark.label} className={cn('inline-flex', mark.ink)}>
        <Icon aria-hidden className='size-4.5' />
      </span>
      <span className='flex min-w-0 flex-col gap-0.5'>
        <span className='truncate text-[0.9375rem] font-medium text-foreground'>{run.title}</span>
        <span className='font-mono text-xs text-muted-foreground'>
          <span className='text-foreground'>{run.repository}</span> · {run.reference}
          {run.sweptBecause === undefined ? null : (
            <span data-slot='statistics-run-swept'> · ended by the sweep: {run.sweptBecause}</span>
          )}
        </span>
      </span>
      <span className='font-mono text-xs text-muted-foreground'>{run.process}</span>
      <span className='font-mono text-[0.8125rem]'>{run.rounds}</span>
      <span className='font-mono text-[0.8125rem] text-muted-foreground'>{run.time}</span>
      {href ? (
        <NextLink
          href={href}
          variant='unstyled'
          className='inline-flex items-center justify-end gap-1.5 font-mono text-xs text-foreground hover:text-primary'
        >
          Mission Control
          <ArrowUpRight aria-hidden className='size-3.5' />
        </NextLink>
      ) : (
        <span />
      )}
    </div>
  )
}

/** The runs behind the picked key. */
function RunsBehind({ row, links }: { row: StatisticsRow; links: StatisticsLinks }) {
  return (
    <section
      aria-label='Runs behind this figure'
      data-slot='statistics-runs'
      className='m-4 flex flex-col rounded-lg border border-border bg-background @min-[701px]:m-6'
    >
      <div className='flex flex-wrap items-center gap-3 border-b border-border px-5 py-3.5 font-mono text-[0.8125rem]'>
        <span className='font-bold tracking-[0.12em] uppercase'>Runs behind · {row.key}</span>
        <span className='text-muted-foreground'>
          {row.runCount} runs · showing {row.runs.length}
        </span>
      </div>
      {row.runs.length > 0 ? (
        <div className='flex flex-col'>
          {row.runs.map((run) => (
            <StatisticsRunRow key={run.id} run={run} href={links.runHref(run)} />
          ))}
        </div>
      ) : (
        <p className='m-0 px-5 py-4 text-[0.8125rem] text-muted-foreground'>No run is listed behind this figure.</p>
      )}
    </section>
  )
}

/** The way back to every answer, a link or a button, drawn the same. */
const BACK =
  'inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-sm font-mono text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'

/**
 * One answer opened: the way back, its number and question, what it counts, its coverage strip, the per-key table
 * and the runs behind the picked key. `defaultPicked` names the key picked first; without it, the first row. `onBack`
 * goes back in place instead of following the board's link; `back={false}` draws no way back, for a place that keeps
 * every answer in view beside it.
 */
export function StatisticsAnswerPage({
  detail,
  links,
  defaultPicked,
  onBack,
  back = true,
  picture = false
}: {
  detail: StatisticsAnswerDetail
  links: StatisticsLinks
  defaultPicked?: string
  onBack?: () => void
  back?: boolean
  /** Draw the question as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  const [picked, setPicked] = useState<string | null>(defaultPicked ?? detail.rows[0]?.key ?? null)
  const row = detail.rows.find((r) => r.key === picked) ?? null
  const Title = picture ? 'p' : 'h1'
  return (
    <div data-slot='statistics-answer-page' data-answer={detail.answer.id} className='@container flex flex-1 flex-col'>
      <section className='flex flex-col gap-2.5 border-b border-border px-4 pt-5.5 pb-5 @min-[640px]:px-6'>
        {!back ? null : onBack ? (
          <AriakitButton onClick={onBack} className={BACK}>
            <ArrowLeft aria-hidden className='size-3.5' />
            All answers
          </AriakitButton>
        ) : (
          <NextLink href={links.boardHref} variant='unstyled' className={BACK}>
            <ArrowLeft aria-hidden className='size-3.5' />
            All answers
          </NextLink>
        )}
        <div className='flex flex-wrap items-baseline gap-3.5'>
          <span className='font-mono text-xs tracking-[0.16em] text-muted-foreground'>{detail.answer.number}</span>
          <Title className='m-0 text-[1.75rem] font-semibold text-foreground'>{detail.answer.question}</Title>
        </div>
        <p className='m-0 max-w-3xl text-sm leading-normal text-muted-foreground'>{detail.summary}</p>
      </section>
      {detail.gap ? (
        <div className='border-b border-border px-4 py-4 @min-[640px]:px-6'>
          <StatisticsGapNotice gap={detail.gap} />
        </div>
      ) : null}
      <StatisticsCountStrip counts={detail.coverage} label='Coverage' />
      <KeyTable detail={detail} picked={picked} onPick={setPicked} />
      {row ? <RunsBehind row={row} links={links} /> : null}
      <footer className='mt-auto px-4 pt-1 pb-5.5 text-[0.8125rem] text-muted-foreground @min-[640px]:px-6'>
        {detail.footnote}
      </footer>
    </div>
  )
}
