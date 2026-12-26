'use client'

import { ChevronRightIcon } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { cn } from '../lib/utils'
import { Button } from './button'
import { TableCell, TableHead, TableRow } from './table'
import { Text } from './typography/text'

/** One open row at a time, by its id: opening a row closes the one that was open. */
export function useOpenRow(first: string | null = null) {
  const [open, setOpen] = useState<string | null>(first)
  return { open, toggle: (id: string) => setOpen((current) => (current === id ? null : id)) }
}

/** How wide a table must be for its rows to stand on one line, as a step of the container scale: narrower, they stack. */
export type TableFold = '4xl' | '5xl'

/** What shows only in the wide form, and only in the narrow one. Written out whole, so Tailwind finds them. */
export const TABLE_FOLD: Record<TableFold, { wideOnly: string; narrowOnly: string }> = {
  '4xl': { wideOnly: '@max-4xl/tbl:hidden', narrowOnly: '@4xl/tbl:hidden' },
  '5xl': { wideOnly: '@max-5xl/tbl:hidden', narrowOnly: '@5xl/tbl:hidden' }
}

/**
 * What stands in a cell across the columns stays in view, as wide as the table's frame, where the columns under it scroll
 * sideways. The cell's own padding (1rem a side) and the frame's edge are taken off.
 */
export const ACROSS = 'sticky left-4 w-[calc(100cqw-2rem-2px)]'

/** A cell of the titles' column, held at the left edge while the other columns scroll: opaque, in the colour of its row. */
export const PINNED =
  'sticky left-0 z-1 bg-background transition-colors [tr:hover>&]:bg-[color-mix(in_oklch,var(--muted)_50%,var(--background))] [tr[data-state=selected]>&]:bg-muted'

export interface TableRowTitleProps {
  title: ReactNode
  /** A quiet word or two beside the title. */
  line?: ReactNode
  /** Cuts a title that does not fit instead of wrapping it; the whole of it shows under a pointer. */
  oneLine?: boolean
}

/** A row's title and its quiet line, alike whether the row opens or not. */
export function TableRowTitle({ title, line, oneLine = false }: TableRowTitleProps) {
  return (
    <span className={cn('flex min-w-0 items-baseline gap-x-3', !oneLine && 'flex-wrap')}>
      <Text
        as='span'
        tone='foreground'
        title={oneLine && typeof title === 'string' ? title : undefined}
        className={cn(oneLine && 'min-w-0 truncate')}
      >
        {title}
      </Text>
      {line ? (
        <Text as='span' tone='muted' className={cn(oneLine && 'shrink-0 whitespace-nowrap')}>
          {line}
        </Text>
      ) : null}
    </span>
  )
}

interface TableRowToggleProps extends TableRowTitleProps {
  open: boolean
  /** The id of the row it opens. */
  controls: string
  onToggle: () => void
}

/** The whole of the first cell is the button. */
function TableRowToggle({ open, controls, onToggle, oneLine = false, ...title }: TableRowToggleProps) {
  return (
    <Button
      variant='inline'
      size='block'
      aria-expanded={open}
      // the row it opens is in the page only while it is open
      aria-controls={open ? controls : undefined}
      onClick={onToggle}
      // the padding a one-line title stands centred with, so its first line stays in place when the rest of it shows
      className={cn('min-h-11 w-full items-center justify-start hover:no-underline', oneLine ? 'py-2.5' : 'py-1')}
    >
      <span className='flex min-w-0 items-start gap-2'>
        <ChevronRightIcon
          aria-hidden
          data-open={open ? '' : undefined}
          className='mt-1 size-4 shrink-0 text-muted-foreground transition-transform data-[open]:rotate-90 motion-reduce:transition-none'
        />
        <TableRowTitle {...title} oneLine={oneLine && !open} />
      </span>
    </Button>
  )
}

export interface TableDisclosureRowProps extends Omit<TableRowTitleProps, 'oneLine'> {
  /** Cuts a title that does not fit while the row is closed. An open row shows the whole of it, its cells level with the first line. */
  oneLine?: boolean
  /** The id of the row it opens, one of a kind on the page. */
  id: string
  open: boolean
  onToggle: () => void
  /** The row's other cells, each a `TableCell`. */
  children: ReactNode
  /** How many columns the table has, the first one counted. */
  columns: number
  /** What the row opens to, across every column. */
  detail: ReactNode
  /**
   * In a narrow table the title takes a line of its own over the other cells. The table's head then hides its first cell
   * there (`@max-4xl/tbl:hidden`): the width is the table's own, not the screen's. A table of many columns names a wider
   * step to fold at.
   */
  stacked?: boolean | TableFold
  /** The table scrolls sideways where it is wide: the title stays at its left edge. */
  pinned?: boolean
  /** With `stacked`: the detail as one `TableCell` for each column, where the table is wide. `detail` is then the narrow form alone. */
  detailCells?: ReactNode
}

/**
 * A table row whose first cell is a button, and the row it opens to. Which row is open is the table's to know:
 * `useOpenRow`. With `oneLine`, give the first column its width on the table's head.
 */
export function TableDisclosureRow({
  id,
  open,
  onToggle,
  title,
  line,
  oneLine,
  children,
  columns,
  detail,
  stacked = false,
  pinned = false,
  detailCells
}: TableDisclosureRowProps) {
  const fold = stacked ? TABLE_FOLD[stacked === true ? '4xl' : stacked] : undefined
  const split = fold !== undefined && detailCells !== undefined
  const narrowId = split ? `${id}-narrow` : id
  const state = open ? 'selected' : undefined
  const toggle = { open, onToggle, title, line }
  return (
    <>
      {fold && (
        <TableRow data-state={state} className={cn('border-b-0', fold.narrowOnly)}>
          <TableCell colSpan={columns - 1} className='pt-3 pb-0'>
            <div className={ACROSS}>
              <TableRowToggle {...toggle} controls={narrowId} />
            </div>
          </TableCell>
        </TableRow>
      )}
      <TableRow
        data-slot='table-disclosure-row'
        data-state={state}
        className={cn('text-base', open && oneLine && '[&>*]:align-top')}
      >
        <TableHead
          scope='row'
          className={cn('py-1.5 font-normal', oneLine && 'max-w-0', pinned && PINNED, fold?.wideOnly)}
        >
          <TableRowToggle {...toggle} oneLine={oneLine} controls={id} />
        </TableHead>
        {children}
      </TableRow>
      {open && (
        <TableRow id={narrowId} data-state='selected' className={cn('text-base', split && fold.narrowOnly)}>
          {/* a stacked table has one column less while it is narrow: a cell across all of them would add an empty one */}
          <TableCell colSpan={fold ? columns - 1 : columns}>
            {fold ? <div className={ACROSS}>{detail}</div> : detail}
          </TableCell>
          {fold && !split && <TableCell aria-hidden className={fold.wideOnly} />}
        </TableRow>
      )}
      {open && split && (
        <TableRow id={id} data-state='selected' className={cn('text-base', fold.wideOnly)}>
          {detailCells}
        </TableRow>
      )}
    </>
  )
}
