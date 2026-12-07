import { ShowcaseGrid, ShowcaseTile } from '@vinaya/ui'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { PartClose, PartHead, PartPage, PartSection, TilePicture } from '../../_components/part-page'
import { BoardPanel, FeedPanel, TaskPanel } from './MissionControlShowcase'
import { ConnectionShot, NeedsYouShot, RoundsShot, SilenceShot, TokensShot } from './shots'

/* Mission Control's own page, told like every Brain part's: a head, the board, the feed and one task on big panels,
   a bento of what it counts and what it says when it cannot know, and a close. The board and the task are the real
   app playing a made-up day; the tiles are crops of it. On a phone every section stacks, words above picture. */

const [SEE] = BRAIN_PARTS

export function MissionControlGrid() {
  return (
    <PartPage id={SEE.id} titleId='mc-title'>
      <PartHead
        word='SEE'
        status='built'
        docs={SEE.docs}
        titleId='mc-title'
        name='Mission Control'
        line='Every agent and every task, live.'
      >
        One board for every task in every repository, live from the Log. Vinaya Brain only reads: it shows you what to
        run, and never runs it for you.
      </PartHead>

      <PartSection
        id='mc-board'
        title='Every agent, every task, one board'
        line='See every agent at work, what needs you, and one live feed for every repository.'
      >
        <BoardPanel />
      </PartSection>

      <PartSection
        id='mc-feed'
        title='Watch it happen, line by line'
        line="One live feed with every task's story as it happens. Open one task's terminal to follow it alone."
      >
        <FeedPanel />
      </PartSection>

      <PartSection
        id='mc-task'
        title='Open any task, see everything'
        line="Its rounds, each agent's verdict, and its terminal, line by line."
      >
        <TaskPanel />
      </PartSection>

      <PartSection
        id='mc-honest'
        title='Nothing hidden, nothing guessed'
        line='Every minute and every token, counted from the Log. When it needs you, it says so; what it cannot know, it says too.'
      >
        <ShowcaseGrid>
          <ShowcaseTile
            colors={['purple']}
            size='md'
            title='Every turn, timed'
            picture={
              <TilePicture>
                <RoundsShot all />
              </TilePicture>
            }
          >
            Each agent's turn with when it started, how long it took and its verdict.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['red']}
            size='md'
            title='When a task stops, it says why'
            picture={
              <TilePicture>
                <NeedsYouShot />
              </TilePicture>
            }
          >
            A paused or stopped task shows its reason and the exact command to run.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['orange']}
            title='Every token, counted'
            picture={
              <TilePicture>
                <TokensShot />
              </TilePicture>
            }
          >
            Each role's tokens in each round, from the Log. Unknown is never shown as zero.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['amber']}
            title='Silence turns amber, then red'
            picture={
              <TilePicture>
                <SilenceShot />
              </TilePicture>
            }
          >
            Five quiet minutes turn amber; ten mean presumed dead.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['green']}
            className='md:col-span-6 xl:col-span-2'
            title="It only reads, and says when it can't"
            picture={
              <TilePicture>
                <ConnectionShot />
              </TilePicture>
            }
          >
            When the feed drops, the header says so and every age keeps counting.
          </ShowcaseTile>
        </ShowcaseGrid>
      </PartSection>

      <PartClose
        id='mc-close'
        title='Runs on your machine today'
        line='Mission Control is a local app that reads your Log.'
        docs={SEE.docs}
      />
    </PartPage>
  )
}
