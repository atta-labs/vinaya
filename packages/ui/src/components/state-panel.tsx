import { CircleAlert, Inbox, LoaderCircle, type LucideIcon, SearchX, TriangleAlert, Unplug } from 'lucide-react'
import type * as React from 'react'
import { cn } from '../lib/utils'
import type { HeadingLevel } from '../types'
import { Button } from './button'
import { STATUS_INK, type StatusRole } from './status-table'
import { Heading } from './typography/heading'
import { Text } from './typography/text'

export type StatePanelState = 'loading' | 'empty' | 'failed' | 'not-found' | 'partial' | 'disconnected'

/** Every state a place can be in when it cannot simply show its content: when it applies, its sign and how it is spoken. */
export const STATE_PANEL_STATES: Record<
  StatePanelState,
  { word: string; when: string; icon: LucideIcon; tone: StatusRole; role: 'status' | 'alert' }
> = {
  loading: {
    word: 'Loading',
    when: 'It is being read. Nothing is known yet.',
    icon: LoaderCircle,
    tone: 'muted-foreground',
    role: 'status'
  },
  empty: {
    word: 'Empty',
    when: 'It was read in full and holds nothing. Say what would fill it.',
    icon: Inbox,
    tone: 'muted-foreground',
    role: 'status'
  },
  failed: {
    word: 'Failed',
    when: 'It could not be read, so what it holds is not known. Never a count.',
    icon: CircleAlert,
    tone: 'destructive',
    role: 'alert'
  },
  'not-found': {
    word: 'Not found',
    when: 'What the address names is not there.',
    icon: SearchX,
    tone: 'muted-foreground',
    role: 'status'
  },
  partial: {
    word: 'Partly read',
    when: 'Some of it was read. Say what is missing.',
    icon: TriangleAlert,
    tone: 'warning',
    role: 'status'
  },
  disconnected: {
    word: 'Disconnected',
    when: 'The connection dropped. What shows is the last picture received.',
    icon: Unplug,
    tone: 'muted-foreground',
    role: 'status'
  }
}

export type StatePanelProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
  state: StatePanelState
  /** What is so, in one short sentence. */
  title: React.ReactNode
  /** What it means, or what to do about it. */
  children?: React.ReactNode
  /** Evidence under the words, such as the reason recorded or the sources read. */
  detail?: React.ReactNode
  /** `panel` takes the place of the content, centred; `line` is one row inside content or above it. */
  size?: 'panel' | 'line'
  /** Makes the title a heading of this level; without it, it is plain text and adds nothing to the page's outline. */
  level?: HeadingLevel
  /** A drawing of the screen's own, in place of the small sign, where the panel is all there is to see. */
  mark?: React.ReactNode
  /** Draws a button that tries again. */
  onRetry?: () => void
  /** The try is under way: the button stays, busy, and keeps the focus it was pressed with. */
  retrying?: boolean
  /** @default 'Try again' */
  retryLabel?: string
  /** Another way on, such as a link. */
  action?: React.ReactNode
}

/**
 * The one look of a place that has no content to show, or not all of it: a small outlined sign, a sentence, what to do.
 * It draws no box: the place it sits in has its own. The words carry the whole message; the sign is muted, and takes a
 * colour only where the read failed or fell short. An empty place and one that could not be read
 * are different states and never share words.
 */
export function StatePanel({
  state,
  title,
  children,
  detail,
  size = 'panel',
  level,
  mark,
  onRetry,
  retrying = false,
  retryLabel = 'Try again',
  action,
  className,
  ...props
}: StatePanelProps) {
  const { icon: Icon, tone, role } = STATE_PANEL_STATES[state]
  const panel = size === 'panel'
  const heading = { size: panel ? 'md' : 'sm', weight: 'normal', leading: 'snug', tone: 'foreground' } as const
  return (
    <div
      role={role}
      data-slot='state-panel'
      data-state={state}
      data-size={size}
      className={cn(
        panel
          ? 'flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center'
          : 'flex flex-wrap items-start gap-x-2.5 gap-y-2',
        className
      )}
      {...props}
    >
      {mark ?? (
        <Icon
          aria-hidden
          strokeWidth={1.5}
          className={cn(
            'shrink-0',
            panel ? 'size-5' : 'mt-0.5 size-4',
            STATUS_INK[tone],
            state === 'loading' && 'animate-spin motion-reduce:animate-none'
          )}
        />
      )}
      <div className={cn('flex min-w-0 flex-col gap-1', panel ? 'max-w-md items-center' : 'flex-1 basis-60')}>
        {level === undefined ? (
          <Text as='div' {...heading}>
            {title}
          </Text>
        ) : (
          <Heading level={level} tracking='normal' {...heading}>
            {title}
          </Heading>
        )}
        {children ? (
          <Text as='div' size='md' tone='muted' leading='normal'>
            {children}
          </Text>
        ) : null}
        {detail ? (
          <Text as='div' size='xs' family='mono' tone='muted' className='mt-2 w-full wrap-anywhere'>
            {detail}
          </Text>
        ) : null}
      </div>
      {onRetry || retrying || action ? (
        <div className='flex flex-wrap items-center gap-2'>
          {onRetry || retrying ? (
            <Button variant='outline' size='sm' loading={retrying} onClick={onRetry}>
              {retryLabel}
            </Button>
          ) : null}
          {action}
        </div>
      ) : null}
    </div>
  )
}
