'use client'

import { ChromeFrame, LiveFeed, LiveList, ShowcaseHead, Text } from '@vinaya/ui'
import { useMemo } from 'react'
import { boardState, type LivePicture } from '@/lib/live/wire'
import { BoardSkeleton, LiveBadge, LiveLine, NoPicture } from './LiveStatus'
import { FinishedWork } from './FinishedWork'
import { LIVE_LINKS, useLive, visitorTimeZone } from './live-picture'

/* The live board: Mission Control itself, on the real Log of Vinaya's own repository, with its feed and the work that
   last finished under it. Everything on it is read, and nothing on it can be acted on. */

export function LiveMissionControl() {
  const { picture, standing, now } = useLive()
  return (
    <section aria-labelledby='live-title' className='flex flex-col gap-8 px-4 pt-6 pb-24 lg:gap-10 lg:px-10 lg:pt-10'>
      <div className='flex flex-col gap-5'>
        <ShowcaseHead
          eyebrow='Live'
          context='Vinaya Brain'
          badge={<LiveBadge standing={standing} />}
          docs='/docs/features/studio/mission-control'
          titleId='live-title'
          title='Vinaya builds Vinaya'
          line='Watch it happen'
        >
          This is the real Mission Control of Vinaya&rsquo;s own repository, read from its Log as the agents work. Open
          a task to see its rounds, its reviewers and its terminal.
        </ShowcaseHead>
        <LiveLine standing={standing} picture={picture} now={now} />
      </div>
      {picture ? (
        <Board picture={picture} live={standing === 'live'} now={now} />
      ) : standing === 'offline' || standing === 'unavailable' ? (
        <NoPicture standing={standing} />
      ) : (
        <ChromeFrame variant='window'>
          <BoardSkeleton />
        </ChromeFrame>
      )}
    </section>
  )
}

function Board({ picture, live, now }: { picture: LivePicture; live: boolean; now: number }) {
  const { board, feed } = useMemo(() => {
    const options = { live, timeZone: visitorTimeZone() }
    const { tasks } = picture.repository
    // The feed also tells how the finished tasks ended, so it has lines when nothing runs.
    const feed = boardState(picture, [...picture.finished, ...tasks], options)
    return { board: boardState(picture, tasks, options), feed }
  }, [picture, live])
  const { limits } = picture.repository.coverage
  return (
    <div className='flex flex-col gap-4 lg:gap-6'>
      <ChromeFrame variant='window' className='flex min-h-112 flex-col'>
        <LiveList state={board} now={now} links={LIVE_LINKS} />
      </ChromeFrame>
      <div className='grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-6'>
        <ChromeFrame variant='window' className='flex h-120 flex-col'>
          <LiveFeed state={feed} />
        </ChromeFrame>
        <ChromeFrame variant='window' className='flex flex-col lg:h-120'>
          <FinishedWork tasks={picture.finished} now={now} />
        </ChromeFrame>
      </div>
      {limits.length > 0 && (
        <Text size='xs' family='mono' tone='muted' data-live-limits=''>
          What this page reads: {limits.map((limit) => limit.detail).join(' ')}
        </Text>
      )}
    </div>
  )
}
