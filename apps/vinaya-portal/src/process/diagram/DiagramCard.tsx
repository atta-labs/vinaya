'use client'

import { Laptop } from 'lucide-react'
import type { HTMLAttributes, ReactNode } from 'react'
import { cn, Text } from '@vinaya/ui'
import { BrandIcon } from '../components/BrandIcon'
import { Linked } from './links'
import { DiagramMock } from './mocks'
import type { DiagramNode } from './nodes'

/**
 * One card of the diagram: a `DiagramContainer` in its card style. Its text wraps
 * rather than cutting off, and the tag never wraps.
 */
export function DiagramCard({
  node,
  className,
  children
}: {
  node: DiagramNode
  className?: string
  /** Child cards, for a container such as the loop or the runtimes. */
  children?: ReactNode
}) {
  const body = !node.compact && (node.lines?.length || node.mock || children)
  return (
    <Linked id={node.id}>
      <DiagramContainer
        variant='card'
        as='div'
        data-node={node.id}
        title={node.title}
        tag={node.tag}
        icon={
          <>
            {node.icon && <BrandIcon brand={node.icon} className='size-3.5 text-muted-foreground' />}
            {node.lucide === 'laptop' && <Laptop className='size-3.5 shrink-0 text-muted-foreground' aria-hidden />}
          </>
        }
        compact={node.compact}
        dashed={node.dashed}
        className={className}
      >
        {body && (
          <>
            {node.lines?.map((l, i) => {
              const mono = l.startsWith('#')
              return (
                <Text
                  key={`${i}-${l}`}
                  as='span'
                  size='xs'
                  leading='relaxed'
                  family={mono ? 'mono' : undefined}
                  tone='muted'
                  className='break-words'
                >
                  {mono ? l.slice(1) : l}
                </Text>
              )
            })}
            {node.mock && <DiagramMock mock={node.mock} tone={node.tone} />}
            {children}
          </>
        )}
      </DiagramContainer>
    </Linked>
  )
}

/** A stage's label, mono in ink; dimmed with its frame until reached. */
function DiagramBand({ label }: { label: string }) {
  return (
    <div className='flex items-center gap-3'>
      <Text
        as='span'
        variant='eyebrow'
        size='xs'
        tone='foreground'
        className='min-w-0 transition-colors duration-300 in-data-scroll:group-not-data-active/frame:text-muted-foreground'
      >
        {label}
      </Text>
    </div>
  )
}

/**
 * Every element of the diagram: a frame, a title, and what goes inside. Two
 * title styles: `stage` (the default) puts a mono band on top and lays the
 * children out in a grid, for the stages and the Log and the Brain; `card` puts a
 * bold title, icon and tag on top and the children in a padded body, for every
 * card (`DiagramCard`). The border follows the same rules in both.
 */
export function DiagramContainer({
  variant = 'stage',
  title,
  tag,
  icon,
  compact = false,
  dashed = false,
  as: As = 'section',
  className,
  children,
  ...rest
}: {
  variant?: 'stage' | 'card'
  /** The label on top. */
  title: string
  /** Card style: a short mono tag at the title's right. */
  tag?: string
  /** Card style: an icon before the title. */
  icon?: ReactNode
  /** Card style: a title-only card, so the title row closes the card. */
  compact?: boolean
  dashed?: boolean
  as?: 'section' | 'aside' | 'div'
  className?: string
  children?: ReactNode
} & Omit<HTMLAttributes<HTMLElement>, 'title'>) {
  const card = variant === 'card'
  return (
    <As
      {...rest}
      className={cn(
        // `group/frame`: a frame's own title dims with it while the reader has not reached it.
        'group/frame rounded-md border transition-[border-color] duration-300',
        card
          ? 'relative flex min-w-0 flex-col gap-0 overflow-hidden bg-card p-0 text-card-foreground'
          : 'grid gap-3 p-3',
        // Frames and their labels are drawn in one ink; the tone stays on the graphics.
        // On a still diagram that lights on scroll (`data-scroll`), a frame not reached yet is dimmed (border and title)
        // and a frame reached takes the ring at 70%, and keeps it.
        'in-data-scroll:not-data-active:border-border in-data-scroll:data-active:border-ring/70',
        'border-foreground',
        dashed && 'border-dashed',
        className
      )}
    >
      {card ? (
        <>
          <div
            className={cn('flex flex-row items-center justify-between gap-3 px-3 pt-2.5', compact ? 'pb-2.5' : 'pb-1')}
          >
            <Text
              as='span'
              size='sm'
              weight='semibold'
              tracking='normal'
              className='flex min-w-0 flex-1 items-center gap-2 leading-5 text-card-foreground transition-colors duration-300 in-data-scroll:group-not-data-active/frame:text-muted-foreground'
            >
              {icon}
              <span className='min-w-0 break-words'>{title}</span>
            </Text>
            {tag && (
              <Text as='span' size='2xs' family='mono' tone='muted' className='shrink-0 truncate leading-5'>
                {tag}
              </Text>
            )}
          </div>
          {children && <div className='flex min-h-0 min-w-0 flex-1 flex-col gap-0.5 px-3 pt-0 pb-3'>{children}</div>}
        </>
      ) : (
        <>
          <DiagramBand label={title} />
          {children}
        </>
      )}
    </As>
  )
}
