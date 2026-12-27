import { ArrowUpRight } from 'lucide-react'
import {
  ShowcaseClose,
  ShowcaseGrid,
  ShowcaseHead,
  ShowcaseHeading,
  ShowcasePage,
  ShowcaseTile,
  ShowcaseTilePicture,
  Button,
  NextLink
} from '@vinaya/ui'
import { SeeLive } from '@/app/(site)/_components/SeeLive'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { BoardPanel, FeedPanel, TaskPanel } from './MissionControlShowcase'
import { ConnectionShot, NeedsYouShot, RoundsShot, SilenceShot, TokensShot } from './shots'

/* Mission Control's own page, told like every Brain part's: a head, the board, the feed and one task on big panels,
   a bento of what it counts and what it says when it cannot know, and a close. The board and the task are the real
   app playing a made-up day; the tiles are crops of it. On a phone every section stacks, words above picture. */

const [SEE] = BRAIN_PARTS

export function MissionControlGrid() {
  return (
    <ShowcasePage id={SEE.id} titleId='mc-title' className='bg-background'>
      <ShowcaseHead
        eyebrow='See'
        context='Vinaya Brain'
        docs={SEE.docs}
        titleId='mc-title'
        title='Mission Control'
        line='Every agent and every task, live'
        actions={<SeeLive />}
      >
        One board for every task in every repository, live from the Log. Vinaya Brain only reads: it shows you what to
        run, and never runs it for you.
      </ShowcaseHead>

      <ShowcaseHeading
        id='mc-board'
        title='Every agent, every task, one board'
        line='See every agent at work, what needs you, and one live feed for every repository.'
      >
        <BoardPanel />
      </ShowcaseHeading>

      <ShowcaseHeading
        id='mc-feed'
        title='Watch it happen, line by line'
        line="One live feed with every task's story as it happens. Open one task's terminal to follow it alone."
      >
        <FeedPanel />
      </ShowcaseHeading>

      <ShowcaseHeading
        id='mc-task'
        title='Open any task, see everything'
        line="Its rounds, each agent's verdict, and its terminal, line by line."
      >
        <TaskPanel />
      </ShowcaseHeading>

      <ShowcaseHeading
        id='mc-honest'
        title='Nothing hidden, nothing guessed'
        line='Every minute and every token, counted from the Log. When it needs you, it says so; what it cannot know, it says too.'
      >
        <ShowcaseGrid>
          <ShowcaseTile
            size='md'
            title='Every turn, timed'
            picture={
              <ShowcaseTilePicture>
                <RoundsShot all />
              </ShowcaseTilePicture>
            }
          >
            Each agent's turn with when it started, how long it took and its verdict.
          </ShowcaseTile>
          <ShowcaseTile
            size='md'
            title='When a task stops, it says why'
            picture={
              <ShowcaseTilePicture>
                <NeedsYouShot />
              </ShowcaseTilePicture>
            }
          >
            A paused or stopped task shows its reason and the exact command to run.
          </ShowcaseTile>
          <ShowcaseTile
            title='Every token, counted'
            picture={
              <ShowcaseTilePicture>
                <TokensShot />
              </ShowcaseTilePicture>
            }
          >
            Each role's tokens in each round, from the Log. Unknown is never shown as zero.
          </ShowcaseTile>
          <ShowcaseTile
            title='Silence turns amber, then red'
            picture={
              <ShowcaseTilePicture>
                <SilenceShot />
              </ShowcaseTilePicture>
            }
          >
            Five quiet minutes turn amber; ten mean presumed dead.
          </ShowcaseTile>
          <ShowcaseTile
            className='md:col-span-6 xl:col-span-2'
            title="It only reads, and says when it can't"
            picture={
              <ShowcaseTilePicture>
                <ConnectionShot />
              </ShowcaseTilePicture>
            }
          >
            When the feed drops, the header says so and every age keeps counting.
          </ShowcaseTile>
        </ShowcaseGrid>
      </ShowcaseHeading>

      <ShowcaseClose
        id='mc-close'
        title='Runs on your machine today'
        line='Mission Control is a local app that reads your Log.'
        actions={
          <>
            <Button asChild size='lg'>
              <NextLink variant='unstyled' href={SEE.docs}>
                Read the docs <ArrowUpRight aria-hidden className='size-4' />
              </NextLink>
            </Button>
            <SeeLive />
          </>
        }
      />
    </ShowcasePage>
  )
}
