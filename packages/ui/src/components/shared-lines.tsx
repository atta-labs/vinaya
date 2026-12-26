import { ArrowUpRight, Check, CircleDashed, Info } from 'lucide-react'
import type { ReactNode } from 'react'
import { NextLink } from '../lib/next-link'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import type { HeadingLevel } from '../types'
import { Card, CardTitle } from './card'
import { Code } from './code'
import { Frame, FrameSurface } from './frame'
import { ShowcaseGridWash } from './showcase-motion'
import { Heading } from './typography/heading'
import { Text } from './typography/text'

/* Four ways to set several things side by side on shared lines. The same part of each (icon, title, text, foot) stands on
   the same line as its neighbours', through rows they share (`subgrid`), and none is stretched past what it holds. They
   bring their own spacing, sizes and folds, measured on the box they stand in, so a call site hands over words and icons
   and no classes. */

/** How many stand in a row once there is room for all: never a number that leaves one over. */
function perRow(count: number): 2 | 3 | 4 {
  if (count % 4 === 0) return 4
  return count % 3 === 0 ? 3 : 2
}

/** An item's own drawing: decoration beside its title, sized here whatever size it came with. */
function Mark({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span aria-hidden className={cn('flex shrink-0 text-foreground', className)}>
      {children}
    </span>
  )
}

const ITEM_TITLE = { size: 'xl', weight: 'semibold', tone: 'foreground', leading: 'tight' } as const

export interface RuleStripItem {
  icon?: ReactNode
  /** One string, or the title's two lines: they break there wherever items stand side by side. */
  title: string | readonly [string, string]
  text: ReactNode
}

export interface RuleStripProps {
  items: readonly RuleStripItem[]
  /** Counts them, `01` first: for things that have an order or are known by their number. */
  numbered?: boolean
  /** The titles' place in the page's outline: one step under the heading they stand beneath. */
  level?: HeadingLevel
}

const STRIP_COLUMNS = {
  2: { grid: '@2xl:grid-cols-2', break: '@2xl:inline' },
  3: { grid: '@3xl:grid-cols-3', break: '@3xl:inline' },
  4: { grid: '@lg:grid-cols-2 @5xl:grid-cols-4', break: '@lg:inline' }
} as const

/** Several short, equal items as the columns of one framed panel, a hairline between them. Four fold to two by two, then one. */
export function RuleStrip({ items, numbered, level = 3 }: RuleStripProps) {
  const columns = STRIP_COLUMNS[perRow(items.length)]
  const marked = numbered || items.some(({ icon }) => icon)
  const List = numbered ? 'ol' : 'ul'
  return (
    <div data-slot='rule-strip' className='@container'>
      <Frame>
        <FrameSurface className='overflow-hidden'>
          {/* each item draws the hairline over it and on its left; the outermost ones are cut off at the panel's edge */}
          <List className={cn('m-0 -mt-px -ml-px grid list-none grid-cols-1 p-0', columns.grid)}>
            {items.map(({ icon, title, text }, at) => {
              const lines = typeof title === 'string' ? [title] : title
              return (
                <li
                  key={lines.join(' ')}
                  data-slot='rule-strip-item'
                  className={cn(
                    'grid grid-cols-1 grid-rows-subgrid border-t border-l border-border px-6 py-8',
                    marked ? 'row-span-3' : 'row-span-2'
                  )}
                >
                  {marked && (
                    <div className='mb-4 flex items-center justify-between'>
                      {icon && <Mark className='[&>svg]:size-7'>{icon}</Mark>}
                      {numbered && (
                        <Text as='span' size='xs' family='mono' tone='muted' aria-hidden>
                          {String(at + 1).padStart(2, '0')}
                        </Text>
                      )}
                    </div>
                  )}
                  <Heading level={level} {...ITEM_TITLE} className='m-0'>
                    {lines[0]}
                    {lines[1] && (
                      <>
                        {' '}
                        <br className={cn('hidden', columns.break)} />
                        {lines[1]}
                      </>
                    )}
                  </Heading>
                  <Text size='sm' tone='muted' className='m-0 mt-4 text-balance'>
                    {text}
                  </Text>
                </li>
              )
            })}
          </List>
        </FrameSurface>
      </Frame>
    </div>
  )
}

export interface PairedListItem {
  label: string
  /** A command or a key, in mono on the row's right edge. */
  chip?: string
}

export interface PairedList {
  title: string
  /** `solid`: it is there. `coming`: it is not yet, on a dashed card. */
  variant?: 'solid' | 'coming'
  /** The sign before every row, in place of the variant's own: a green check, or a dashed circle. */
  mark?: ReactNode
  items: readonly PairedListItem[]
}

export interface PairedListsProps {
  lists: readonly PairedList[]
  /** One sentence about all of them, on a line of its own under the cards. */
  note?: ReactNode
  level?: HeadingLevel
}

const LIST_MARK = {
  solid: <Check className='text-success' />,
  coming: <CircleDashed className='text-muted-foreground' />
} as const

/** Lists side by side, a card each: their titles stand on one line, and so does every row with the row beside it. */
export function PairedLists({ lists, note, level = 3 }: PairedListsProps) {
  const rows = Math.max(...lists.map(({ items }) => items.length))
  return (
    <div data-slot='paired-lists' className='@container'>
      <div
        className={cn(
          '-mt-4 grid grid-cols-1 gap-x-4',
          perRow(lists.length) === 3 ? '@5xl:grid-cols-3' : '@3xl:grid-cols-2'
        )}
      >
        {lists.map(({ title, variant = 'solid', mark = LIST_MARK[variant], items }) => (
          <Card
            key={title}
            data-variant={variant}
            variant={variant === 'coming' ? 'placeholder' : 'default'}
            className={cn(
              'mt-4 grid grid-cols-1 grid-rows-subgrid px-6 pt-6 pb-2',
              variant === 'coming' && 'border-muted-foreground/60'
            )}
            // the title's row and one for each row of the longest list
            style={{ gridRow: `span ${rows + 1}` }}
          >
            <CardTitle level={level} size='xl' className='mb-2'>
              {title}
            </CardTitle>
            <ul className='m-0 grid list-none grid-cols-1 grid-rows-subgrid p-0' style={{ gridRow: `span ${rows}` }}>
              {items.map(({ label, chip }) => (
                <li
                  key={label}
                  className='flex min-h-12 items-center gap-3 border-t border-border py-3 first:border-t-0'
                >
                  <Mark className='[&>svg]:size-4'>{mark}</Mark>
                  <Text as='span' size='sm' className='min-w-0 grow'>
                    {label}
                  </Text>
                  {chip && <Code className='shrink-0 px-2 text-xs whitespace-nowrap'>{chip}</Code>}
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
      {note && (
        <div data-slot='paired-lists-note' className='mt-6 flex gap-3 px-6'>
          <Mark className='mt-0.5 text-muted-foreground [&>svg]:size-4'>
            <Info />
          </Mark>
          <Text size='sm' tone='muted' className='m-0'>
            {note}
          </Text>
        </div>
      )}
    </div>
  )
}

export interface RowPanelItem {
  icon?: ReactNode
  title: string
  text: ReactNode
}

export interface RowPanelProps {
  items: readonly RowPanelItem[]
  level?: HeadingLevel
}

/**
 * Items whose texts differ much in length, as the rows of one framed panel: every title in the left column, every text in
 * the right one, each row as tall as its own text. On a narrow box the text goes under its title.
 */
export function RowPanel({ items, level = 3 }: RowPanelProps) {
  return (
    <div data-slot='row-panel' className='@container'>
      <Frame>
        <FrameSurface>
          <ul className='m-0 list-none divide-y divide-border p-0'>
            {items.map(({ icon, title, text }) => (
              // the title and the first line of its text stand on one baseline
              <li key={title} className='flex flex-col gap-3 p-6 @3xl:flex-row @3xl:items-baseline @3xl:gap-8 @3xl:p-8'>
                <Heading level={level} {...ITEM_TITLE} className='m-0 flex shrink-0 items-center gap-4 @3xl:w-80'>
                  {/* taller than the title's line, it does not push that line down */}
                  {icon && <Mark className='-my-0.5 [&>svg]:size-7'>{icon}</Mark>}
                  <span className='self-baseline'>{title}</span>
                </Heading>
                <Text tone='muted' leading='normal' className='m-0 min-w-0 grow'>
                  {text}
                </Text>
              </li>
            ))}
          </ul>
        </FrameSurface>
      </Frame>
    </div>
  )
}

export interface FootedCard {
  icon: ReactNode
  title: string
  text: ReactNode
  /** One short fact, in mono at the card's foot. */
  fact: string
  /** Where the card leads: all of it is the link, and an arrow at its foot says so. */
  href?: string
}

export interface FootedCardsProps {
  cards: readonly FootedCard[]
  level?: HeadingLevel
}

const CARD_COLUMNS = { 2: '@2xl:grid-cols-2', 3: '@4xl:grid-cols-3', 4: '@2xl:grid-cols-2 @6xl:grid-cols-4' } as const

/** Separate cards in a row: icon, title, text and foot each on one line across them. The fact is pinned under a hairline. */
export function FootedCards({ cards, level = 3 }: FootedCardsProps) {
  return (
    <div data-slot='footed-cards' className='@container'>
      <div className='relative isolate'>
        {cards.some(({ href }) => href) && <ShowcaseGridWash tile='a[data-slot=footed-card]' />}
        <ul className={cn('m-0 -mt-3 grid list-none grid-cols-1 gap-x-3 p-0', CARD_COLUMNS[perRow(cards.length)])}>
          {cards.map(({ icon, title, text, fact, href }) => {
            const look = {
              'data-slot': 'footed-card',
              'data-texture': CONTAINER_MATERIAL,
              className: cn(
                'group row-span-4 grid min-w-0 grid-cols-1 grid-rows-subgrid rounded-xl px-6 pt-8 pb-6 tile-rest',
                textureClass(CONTAINER_MATERIAL, CONTAINER_TONE)
              )
            }
            const parts = (
              <>
                <Mark className='[&>svg]:size-9'>{icon}</Mark>
                <Heading level={level} {...ITEM_TITLE} className='m-0 mt-3'>
                  {title}
                </Heading>
                <Text tone='muted' leading='normal' className='m-0 mt-3'>
                  {text}
                </Text>
                <div className='mt-6 flex items-start justify-between gap-2 border-t border-border pt-4 text-muted-foreground'>
                  <Text as='span' size='xs' family='mono'>
                    {fact}
                  </Text>
                  {href && (
                    <ArrowUpRight
                      aria-hidden
                      className='size-3.5 shrink-0 transition-colors group-hover:text-foreground'
                    />
                  )}
                </div>
              </>
            )
            return (
              <li key={title} className='row-span-4 mt-3 grid grid-cols-1 grid-rows-subgrid'>
                {href ? (
                  <NextLink href={href} variant='unstyled' {...look}>
                    {parts}
                  </NextLink>
                ) : (
                  <div {...look}>{parts}</div>
                )}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
