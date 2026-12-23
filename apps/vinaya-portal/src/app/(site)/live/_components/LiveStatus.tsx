import { Badge, type BadgeTone, Card, NextLink, Text } from '@vinaya/ui'
import { activityText, type Standing, sinceText } from '@/lib/live/standing'
import type { LivePicture } from '@/lib/live/wire'

const STANDINGS: Record<Standing, { label: string; tone?: BadgeTone }> = {
  loading: { label: 'Connecting' },
  live: { label: 'Live', tone: 'success' },
  offline: { label: 'Offline', tone: 'destructive' },
  unavailable: { label: 'Not available' }
}

/** The one word for how the view stands. */
export function LiveBadge({ standing }: { standing: Standing }) {
  const { label, tone } = STANDINGS[standing]
  return (
    <Badge variant='status' size='sm' tone={tone} role='status' data-live-standing={standing}>
      {label}
    </Badge>
  )
}

/** How old the picture is and what is happening in it, on one line. It keeps its line while the first picture loads. */
export function LiveLine({ standing, picture, now }: { standing: Standing; picture: LivePicture | null; now: number }) {
  if (picture === null) {
    return (
      <Text size='sm' tone='muted' family='mono'>
        {standing === 'loading' ? 'Reading the Log…' : ' '}
      </Text>
    )
  }
  const age = sinceText(now, picture.readAt)
  return (
    <Text size='sm' tone='muted' family='mono' data-live-line=''>
      {standing === 'live'
        ? `Updated ${age} ago. ${activityText(picture, now)}`
        : `The Log cannot be reached. This is the picture from ${age} ago; trying again.`}
    </Text>
  )
}

/** What stands in the board's place when there is no picture and none is coming at once. */
export function NoPicture({ standing }: { standing: 'offline' | 'unavailable' }) {
  return (
    <Card
      variant='placeholder'
      className='flex min-h-112 flex-col items-center justify-center gap-3 px-6 py-16 text-center'
      data-live-empty={standing}
    >
      <Text size='lg'>
        {standing === 'unavailable' ? 'The live view is not available here.' : 'The Log cannot be reached right now.'}
      </Text>
      <Text size='sm' tone='muted' className='max-w-120'>
        {standing === 'unavailable'
          ? "This copy of the site has no access to Vinaya's Log, so there is nothing live to show."
          : 'This page keeps trying and fills in by itself.'}
      </Text>
      <NextLink href='/brain/mission-control' variant='link'>
        See how Mission Control works
      </NextLink>
    </Card>
  )
}

const BAR = 'rounded-md bg-muted animate-pulse motion-reduce:animate-none'

/** The board's place while the first picture is read: its counts and a few rows, as tall as the board begins. */
export function BoardSkeleton() {
  return (
    <div aria-hidden className='flex min-h-112 flex-col' data-live-skeleton=''>
      <div className='flex items-center gap-6 border-b border-border px-4 py-4 lg:px-6'>
        {['w-28', 'w-24', 'w-32', 'w-28'].map((width, i) => (
          <span key={`${width}-${i}`} className={`h-5 shrink-0 ${width} ${BAR}`} />
        ))}
      </div>
      {['w-2/3', 'w-1/2', 'w-3/5'].map((width) => (
        <div key={width} className='flex flex-col gap-3 border-b border-border px-4 py-5 lg:px-6'>
          <span className={`h-5 ${width} ${BAR}`} />
          <span className={`h-3.5 w-1/3 ${BAR}`} />
        </div>
      ))}
    </div>
  )
}
