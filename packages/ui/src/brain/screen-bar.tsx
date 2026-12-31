import type { ReactNode } from 'react'
import { Heading, Text } from '../components'
import { cn } from '../lib/utils'

/**
 * The one bar over a Brain screen's data: the screen's name, what was read in a few words, and every control that changes
 * what shows. It stands under the top bar and stays at the window's top while the page scrolls. On a phone it has two
 * rows: the name with the view switch, then the filters side by side; without `filters`, the name, then `view` in full width.
 * `picture` draws it still and without a heading, for a screen shown inside a page.
 */
export function ScreenBar({
  title,
  summary,
  about,
  filters,
  view,
  picture = false,
  children,
  ...data
}: {
  title: string
  summary?: ReactNode
  /** A small button after the summary that tells the rest of what was read. */
  about?: ReactNode
  /** The menus that change what is read or shown; on a phone they share one row and shorten to fit it. */
  filters?: ReactNode
  /** The switch between the screen's views, at the bar's end. A screen with a single menu puts it here, before the switch. */
  view?: ReactNode
  picture?: boolean
  /** The controls beside the name. */
  children?: ReactNode
  [data: `data-${string}`]: string
}) {
  return (
    <section
      aria-label='Views and filters'
      data-slot='screen-bar'
      className={cn(
        '@container border-b border-border',
        !picture &&
          'sticky top-(--brain-bar,0px) z-20 bg-background transition-[top] duration-200 ease-out motion-reduce:transition-none'
      )}
      {...data}
    >
      <div className='mx-auto flex min-h-13 w-full max-w-7xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 sm:px-7 @min-[1201px]:py-0'>
        <div className='flex min-w-0 items-center gap-3'>
          <Heading level={1} plain={picture} size='md' weight='semibold' tone='foreground' className='m-0'>
            {title}
          </Heading>
          {summary ? (
            <Text as='span' size='sm' tone='muted' className='whitespace-nowrap tabular-nums'>
              {summary}
            </Text>
          ) : null}
          {about}
        </div>
        {children}
        {filters ? (
          <div className='flex min-w-0 items-center gap-2 *:min-w-0 @max-[701px]:order-last @max-[701px]:w-full @min-[701px]:ml-auto'>
            {filters}
          </div>
        ) : null}
        {view ? (
          <div
            className={cn(
              'flex items-center gap-2',
              filters
                ? '@max-[701px]:ml-auto @min-[701px]:-ml-3'
                : '@max-[701px]:w-full @max-[701px]:justify-between @min-[701px]:ml-auto'
            )}
          >
            {view}
          </div>
        ) : null}
      </div>
    </section>
  )
}
