'use client'

import { type ReactNode, useEffect, useId, useRef } from 'react'
import { useScrolls } from '../lib/scroll-box'
import { useScrollEdges } from '../lib/use-scroll-edges'
import { cn } from '../lib/utils'
import { ScoreBadge, ScoreBadgeLook } from './score-badge'
import { Stat } from './stat'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from './table'
import {
  ACROSS,
  PINNED,
  TABLE_FOLD,
  TableDisclosureRow,
  type TableFold,
  TableRowTitle,
  useOpenRow
} from './table-disclosure-row'
import { Text } from './typography/text'

/** One of a column's totals. Totals with the same label stand on one line across the columns. */
export interface ComparisonFigure {
  /** What it counts, one of a kind in its column. */
  label: string
  /** The figure, already written; `null` when it is not known. */
  value: ReactNode
  /** Quiet lines under it. An empty one is left out. */
  notes?: readonly ReactNode[]
}

/** One of the things compared. */
export interface ComparisonColumn {
  id: string
  /** Its whole name, over its part of an opened row. */
  name: string
  /** The name its column carries, when the whole one is long. It wraps between its words and is never cut. */
  shortName?: string
  /** One or two short lines under the name: what its figures rest on. Each stands level with the other columns' own. */
  lines?: readonly [string, string?]
  /** Its totals, under its name: one over the other in a wide table, two across in a narrow one. */
  figures?: readonly ComparisonFigure[]
}

/** What each mark in the table means, in the words of what is counted. */
export interface ComparisonLegend {
  all?: string
  some?: string
  none?: string
  /** A row this column was not given. */
  missing?: string
}

/** What they are compared on. */
export interface ComparisonRow {
  /** One of a kind in the table, with no space in it. */
  id: string
  title: string
  /** A quiet word or two beside the title. */
  line?: ReactNode
}

export interface ComparisonGroup<Row extends ComparisonRow = ComparisonRow> {
  id: string
  name: string
  /** Quiet facts beside the group's name. */
  notes?: readonly string[]
  rows: readonly Row[]
}

export interface ComparisonTableProps<
  Row extends ComparisonRow = ComparisonRow,
  Column extends ComparisonColumn = ComparisonColumn
> {
  /** The table's name, for a reader who cannot see what stands over it. */
  label: string
  /** What the rows are, at the head of the first column. */
  rowsName: string
  columns: readonly Column[]
  groups: readonly ComparisonGroup<Row>[]
  /** One thing on one row. Rows and columns may carry more than the table reads, for this to use. */
  cell: (row: Row, column: Column) => ReactNode
  /** What a row opens to about itself. A row with nothing here nor in `cellDetail` does not open. */
  detail?: (row: Row) => ReactNode
  /** What a row opens to about each column: under the column in a wide table, under its name in a narrow one. */
  cellDetail?: (row: Row, column: Column) => ReactNode
  /** The row that is open at first. */
  defaultOpen?: string
  /** The words for the marks, under the rows' name. `false` for a table whose cells are not scores. */
  legend?: ComparisonLegend | false
  /**
   * The names of the columns stay at the top of what scrolls while the table passes. `true` where a bar stands over the
   * scrolling content, inside the box that scrolls: the names then stop under it, 3.5rem down.
   */
  underBar?: boolean
}

const holds = (node: ReactNode) => node !== null && node !== undefined && node !== false

const nameOf = ({ name, shortName }: ComparisonColumn) => shortName ?? name

/** How wide the table must be to stand its columns beside the titles. Narrower, a title stands over its row's values. */
export function foldFor(columns: number): TableFold {
  return columns <= 3 ? '4xl' : '5xl'
}

/** How wide each step is, in rem, as Tailwind's container scale has it. */
const STEP: Record<TableFold, number> = { '4xl': 56, '5xl': 64 }
/** The least room for the titles, in rem: `w-80`. */
const TITLES = 20
/** The least room for a column beside the titles, in rem. */
const COLUMN = 7.5

/** How many letters the longer line has when a name is set on two lines, broken where they come out most even. */
function onTwoLines(name: string): number {
  const words = name.trim().split(/\s+/)
  const splits = words.slice(1).map((_, at) => {
    const first = words.slice(0, at + 1).join(' ').length
    return Math.max(first, words.slice(at + 1).join(' ').length)
  })
  return Math.min(name.trim().length, ...splits)
}

/**
 * The room the columns of these names need, in rem. A name takes two lines and is never cut, so the names set how narrow a
 * column can be, up to a length past which one takes more lines. The narrow form has no titles beside its values, and on
 * a phone hardly any padding. What does not fit in the frame scrolls sideways in it.
 */
export function roomFor(names: readonly string[]) {
  // a letter of a name takes about 0.6rem; what is added is the cell's own padding
  const line = Math.min(Math.max(0, ...names.map(onTwoLines)), 16) * 0.6
  const column = Math.max(COLUMN, line + 2)
  return {
    wide: TITLES + names.length * column,
    narrow: names.length * (line + 2),
    phone: names.length * (line + 0.5),
    /** Every column fits in the three fifths the titles leave, from the narrowest wide form up: it never scrolls. */
    roomy: names.length * column <= STEP[foldFor(names.length)] * 0.6
  }
}

/** In the wide form a value is as tall as a title's first line; in the narrow one it stands closer to the row's foot. */
const VALUE: Record<TableFold, { cell: string; box: string }> = {
  '4xl': { cell: '@max-4xl/tbl:pb-3', box: '@4xl/tbl:min-h-11' },
  '5xl': { cell: '@max-5xl/tbl:pb-3', box: '@5xl/tbl:min-h-11' }
}

/** A soft edge over the columns, which takes no press. */
const FADE = 'pointer-events-none absolute inset-y-0 z-20 from-background to-transparent'

const LEGEND = { all: 'All right', some: 'Some right', none: 'None right', missing: 'Not run' }

/** The marks and what they mean, drawn with the marks themselves. */
function Legend({ words, className }: { words: ComparisonLegend; className?: string }) {
  const { all, some, none, missing } = { ...LEGEND, ...words }
  return (
    <ul aria-label='What the marks mean' className={cn('flex', className)}>
      <li>
        <ScoreBadge label={all} tone='success' />
      </li>
      <li>
        <ScoreBadge label={some} tone='warning' />
      </li>
      <li>
        <ScoreBadge label={none} tone='destructive' />
      </li>
      <li>
        <ScoreBadge label={missing} tone='muted' />
      </li>
    </ul>
  )
}

/** Every label the columns' totals carry, each in the place its own column gives it. */
function labelsOf(columns: readonly ComparisonColumn[]): string[] {
  const labels: string[] = []
  for (const { figures = [] } of columns) {
    let at = 0
    for (const { label } of figures) {
      const known = labels.indexOf(label)
      if (known < 0) labels.splice(at, 0, label)
      at = (known < 0 ? at : known) + 1
    }
  }
  return labels
}

function Total({ figure }: { figure: ComparisonFigure | undefined }) {
  return figure ? <Stat size='md' value={figure.value} label={figure.label} notes={figure.notes} /> : null
}

/** A column with its lines and its totals, in the list a narrow table opens with. */
function ColumnSummary({ column, twoLines }: { column: ComparisonColumn; twoLines: boolean }) {
  const [first, second] = column.lines ?? []
  return (
    <div className='min-w-0'>
      <Text as='span' weight='semibold' tone='foreground' className='block'>
        {nameOf(column)}
      </Text>
      {first ? (
        <Text as='span' tone='muted' className='block'>
          {first}
        </Text>
      ) : null}
      {second ? (
        <Text as='span' tone='muted' className='block'>
          {second}
        </Text>
      ) : twoLines ? (
        // side by side, a column with no second line keeps its room, so the totals stay level
        <Text as='span' aria-hidden className='hidden @2xl/tbl:block'>
          &nbsp;
        </Text>
      ) : null}
      {column.figures?.length ? (
        <span className='mt-3 grid grid-cols-2 gap-x-4 gap-y-3'>
          {column.figures.map((figure) => (
            <Total key={figure.label} figure={figure} />
          ))}
        </span>
      ) : null}
    </div>
  )
}

/** A row with nothing more to show: its title stands where an opening row's does, with no button. */
function PlainRow({
  row,
  columns,
  fold,
  pinned,
  children
}: {
  row: ComparisonRow
  columns: number
  fold: TableFold
  pinned: boolean
  children: ReactNode
}) {
  const { wideOnly, narrowOnly } = TABLE_FOLD[fold]
  return (
    <>
      <TableRow className={cn('border-b-0', narrowOnly)}>
        <TableCell colSpan={columns - 1} className='pt-3 pb-0'>
          <span className={cn('flex min-h-11 items-center pl-6', ACROSS)}>
            <TableRowTitle title={row.title} line={row.line} />
          </span>
        </TableCell>
      </TableRow>
      <TableRow>
        <TableHead scope='row' className={cn('py-1.5 font-normal', pinned && PINNED, wideOnly)}>
          <span className='flex min-h-11 items-center pl-6'>
            <TableRowTitle title={row.title} line={row.line} oneLine />
          </span>
        </TableHead>
        {children}
      </TableRow>
    </>
  )
}

/**
 * The same things compared across columns, in named groups. A row opens to its detail, one at a time. Where the table is
 * too narrow for a title beside its values, the columns' totals and the legend come first, over the names, and each row's title takes a line of
 * its own over them. In either form, columns that do not fit scroll sideways in the table's frame, and the titles stay.
 */
export function ComparisonTable<Row extends ComparisonRow, Column extends ComparisonColumn>({
  label,
  rowsName,
  columns,
  groups,
  cell,
  detail,
  cellDetail,
  defaultOpen,
  legend = {},
  underBar = false
}: ComparisonTableProps<Row, Column>) {
  const prefix = useId()
  const { open, toggle } = useOpenRow(defaultOpen)
  const count = columns.length + 1
  const fold = foldFor(columns.length)
  const { wideOnly, narrowOnly } = TABLE_FOLD[fold]
  const room = roomFor(columns.map(nameOf))
  const pinned = !room.roomy

  const frame = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const scrolls = useScrolls(frame, columns.length)
  const { start, end } = useScrollEdges(frame)
  // the names stand outside the box that scrolls sideways, so that they stick to the page, and follow it
  useEffect(() => {
    const box = frame.current
    if (!box) return
    const follow = () => {
      if (strip.current) strip.current.scrollLeft = box.scrollLeft
    }
    follow()
    box.addEventListener('scroll', follow, { passive: true })
    return () => box.removeEventListener('scroll', follow)
  }, [])

  const labels = labelsOf(columns)
  const twoLines = columns.some(({ lines }) => lines?.[1])
  // the head under the names, a row for each thing the columns share a line for
  const headRows: { id: string; className?: string; shown: (column: Column) => ReactNode }[] = [
    ...(columns.some(({ lines }) => lines?.[0]) ? [0, 1] : [])
      .filter((at) => at === 0 || twoLines)
      .map((at) => ({
        id: `line-${at}`,
        shown: ({ lines }: Column) => (
          <Text as='span' tone='muted'>
            {lines?.[at]}
          </Text>
        )
      })),
    ...labels.map((label) => ({
      id: `figure-${label}`,
      className: 'pt-3',
      shown: ({ figures }: Column) => <Total figure={figures?.find((figure) => figure.label === label)} />
    }))
  ]
  const summed = headRows.length > 0
  if (!summed && legend) headRows.push({ id: 'legend', shown: () => null })

  const drawRow = (row: Row) => {
    const values = columns.map((column) => (
      <TableCell key={column.id} className={cn('py-1.5 tabular-nums @max-2xl/tbl:px-1', VALUE[fold].cell)}>
        {/* as tall as a title's first line and centred, so a value stands level with it however far the title wraps */}
        <div className={cn('flex items-center', VALUE[fold].box)}>
          <div className='min-w-0'>{cell(row, column)}</div>
        </div>
      </TableCell>
    ))
    const about = detail?.(row)
    const parts = columns.map((column) => ({ column, shown: cellDetail?.(row, column) }))
    const perColumn = parts.some(({ shown }) => holds(shown))
    if (!holds(about) && !perColumn)
      return (
        <PlainRow key={row.id} row={row} columns={count} fold={fold} pinned={pinned}>
          {values}
        </PlainRow>
      )
    return (
      <TableDisclosureRow
        key={row.id}
        id={`${prefix}-${row.id}`}
        open={open === row.id}
        onToggle={() => toggle(row.id)}
        title={row.title}
        line={row.line}
        columns={count}
        stacked={fold}
        pinned={pinned}
        oneLine
        detail={
          <div className='flex flex-col gap-4 py-1 pl-6'>
            {holds(about) && <div>{about}</div>}
            {parts.map(({ column, shown }) =>
              holds(shown) ? (
                <div key={column.id} className='flex flex-col gap-2'>
                  <Text as='span' tone='foreground'>
                    {column.name}
                  </Text>
                  {shown}
                </div>
              ) : null
            )}
          </div>
        }
        detailCells={
          perColumn ? (
            <>
              <TableCell className={cn('align-top', pinned && PINNED)}>
                <div className='pl-6'>{about}</div>
              </TableCell>
              {parts.map(({ column, shown }) => (
                <TableCell key={column.id} className='align-top'>
                  {shown}
                </TableCell>
              ))}
            </>
          ) : undefined
        }
      >
        {values}
      </TableDisclosureRow>
    )
  }

  /** As wide as the frame, or as the columns need where that is more, in either form. */
  const wideEnough = (held: ReactNode) => (
    <div className='grid w-max min-w-full'>
      <div className={wideOnly} style={{ width: `${room.wide}rem` }} />
      <div className={cn('@max-2xl/tbl:hidden', narrowOnly)} style={{ width: `${room.narrow}rem` }} />
      <div className='@2xl/tbl:hidden' style={{ width: `${room.phone}rem` }} />
      {/* what it holds takes this width and asks for none of its own */}
      <div className='contain-inline-size'>{held}</div>
    </div>
  )
  const equal = `repeat(${columns.length}, minmax(0, 1fr))`
  const names = columns.map((column) => (
    <Text
      key={column.id}
      as='span'
      weight='semibold'
      tone='foreground'
      data-slot='comparison-name'
      className='min-w-0 px-4 py-3 @max-2xl/tbl:px-1'
    >
      {nameOf(column)}
    </Text>
  ))

  return (
    <ScoreBadgeLook variant='plain'>
      <div className='@container/tbl w-full min-w-0 max-w-full wrap-break-word'>
        {/* it clips its corners and is no box that scrolls, so the names stick to the page's own */}
        <div className='relative overflow-clip rounded-lg border border-border bg-background'>
          {/* over the names, never under them: a total under another column's name would read as that column's */}
          {(summed || legend) && (
            <div data-slot='comparison-summary' className={cn('border-b border-border p-4', narrowOnly)}>
              {summed && (
                <div className='grid gap-6 @2xl/tbl:grid-cols-2 @4xl/tbl:grid-cols-3'>
                  {columns.map((column) => (
                    <ColumnSummary key={column.id} column={column} twoLines={twoLines} />
                  ))}
                </div>
              )}
              {legend && <Legend words={legend} className={cn('flex-wrap gap-x-5 gap-y-1', summed && 'mt-6')} />}
            </div>
          )}
          <div className='relative'>
            <div
              ref={strip}
              aria-hidden
              data-slot='comparison-names'
              className={cn(
                'sticky z-10 overflow-hidden border-b border-border bg-background',
                underBar ? 'top-14' : 'top-0'
              )}
            >
              {wideEnough(
                <>
                  <div
                    className={cn('grid items-end', wideOnly)}
                    style={{ gridTemplateColumns: `${pinned ? `${TITLES}rem` : '40%'} ${equal}` }}
                  >
                    <Text
                      as='span'
                      weight='semibold'
                      tone='foreground'
                      // as tall as the tallest name, so that nothing shows over or under it as the names pass
                      className={cn(
                        'flex min-w-0 items-end self-stretch px-4 py-3',
                        pinned && 'sticky left-0 z-1 bg-background'
                      )}
                    >
                      {rowsName}
                    </Text>
                    {names}
                  </div>
                  <div className={cn('grid items-end', narrowOnly)} style={{ gridTemplateColumns: equal }}>
                    {names}
                  </div>
                </>
              )}
            </div>
            <div
              ref={frame}
              data-slot='table-container'
              // reached by the Tab key only while there is something to scroll to
              {...(scrolls ? { tabIndex: 0, role: 'group', 'aria-label': `${label}, scrolls sideways` } : {})}
              className='overflow-x-auto -outline-offset-2'
            >
              {wideEnough(
                // The widths come from the first row alone, so no value and no opened row moves a column. A button the
                // keyboard reaches stops clear of a bar and of the names under it.
                <table
                  data-slot='table'
                  aria-label={label}
                  className='w-full table-fixed text-base [&_tbody_button]:scroll-mt-32'
                >
                  <TableHeader className={cn('[&_tr]:border-b-0', headRows.length > 0 && '[&_tr:last-child]:border-b')}>
                    {/* the names as the table's own heads, heard and not drawn: the strip above draws them */}
                    <TableRow>
                      <TableHead scope='col' className={cn('relative h-0 p-0', pinned ? 'w-80' : 'w-2/5', wideOnly)}>
                        <span className='sr-only'>{rowsName}</span>
                      </TableHead>
                      {columns.map((column) => (
                        <TableHead key={column.id} scope='col' className='relative h-0 p-0'>
                          <span className='sr-only'>{nameOf(column)}</span>
                        </TableHead>
                      ))}
                    </TableRow>
                    {headRows.map(({ id, className, shown }, at) => (
                      <TableRow key={id} className={cn('hover:bg-transparent', wideOnly)}>
                        {at === 0 && (
                          <TableCell rowSpan={headRows.length} className={cn('pt-3 align-top', pinned && PINNED)}>
                            {legend && <Legend words={legend} className='flex-col gap-1' />}
                          </TableCell>
                        )}
                        {columns.map((column) => (
                          <TableCell
                            key={column.id}
                            className={cn(
                              'py-0 align-top tabular-nums',
                              className,
                              at === 0 && 'pt-3',
                              at === headRows.length - 1 && 'pb-4'
                            )}
                          >
                            {shown(column)}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableHeader>
                  {groups.map((group) => (
                    <TableBody key={group.id}>
                      <TableRow className='hover:bg-transparent'>
                        <TableHead scope='rowgroup' colSpan={columns.length} className='h-14'>
                          <div className={ACROSS}>
                            <Text as='span' weight='semibold' tone='foreground'>
                              {group.name}
                            </Text>
                            {group.notes?.map((note) => (
                              <Text key={note} as='span' weight='normal' tone='muted' className='ml-3'>
                                {note}
                              </Text>
                            ))}
                          </div>
                        </TableHead>
                        {/* the wide form has one column more, for the titles */}
                        <TableCell aria-hidden className={wideOnly} />
                      </TableRow>
                      {group.rows.map(drawRow)}
                    </TableBody>
                  ))}
                </table>
              )}
            </div>
            {/* a soft edge on the side that holds more; on the left, beside the titles that stay */}
            {end && (
              <>
                <span aria-hidden data-more='end' className={cn(FADE, 'right-0 w-12 bg-linear-to-l', wideOnly)} />
                <span aria-hidden data-more='end' className={cn(FADE, 'right-0 w-6 bg-linear-to-l', narrowOnly)} />
              </>
            )}
            {start && pinned && (
              <span aria-hidden data-more='start' className={cn(FADE, 'left-80 w-12 bg-linear-to-r', wideOnly)} />
            )}
          </div>
        </div>
      </div>
    </ScoreBadgeLook>
  )
}
