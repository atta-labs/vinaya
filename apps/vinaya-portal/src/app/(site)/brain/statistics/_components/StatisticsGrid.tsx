import { ShowcaseBackdrop, ShowcaseGrid, ShowcasePanel, ShowcasePiece, ShowcaseSection, ShowcaseTile } from '@vinaya/ui'
import { TelemetryLive } from '@/app/(site)/_components/feature-page/live'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { PartClose, PartHead, PartPage, PartSection, TilePicture } from '../../_components/part-page'
import { CoverageShot, PipelineShot, QuestionsShot, SyncShot, TwiceShot } from './shots'

/* Statistics' own page, told like every Brain part's: a head, the questions on one big panel with an answer's
   coverage laid over them, a bento of how the figures are counted, the milestone report, and a close. Statistics is
   defined, not built: every figure is the docs' illustrative example. */

const [, MEASURE] = BRAIN_PARTS

export function StatisticsGrid() {
  return (
    <PartPage id={MEASURE.id} titleId='stats-title'>
      <PartHead
        word='MEASURE'
        status='defined'
        docs={MEASURE.docs}
        titleId='stats-title'
        name='Statistics'
        line='What the Log adds up to.'
      >
        Ten questions, plus a confidence comparison, answered from what the Log stored. Each answer is a figure, or
        unknown with the reason, and says how much it rests on.
      </PartHead>

      <PartSection
        id='stats-questions'
        title='Ten questions, answered from the Log'
        line='Does a cheaper model finish? Where does the time go? Each answer is a figure, or unknown with the reason, and states its coverage.'
      >
        <ShowcasePanel colors={['purple', 'orange']} height='h-[760px] lg:h-[640px]'>
          <ShowcasePiece at='lg:left-[5%] lg:top-12 lg:w-[88%]' height='lg:h-[620px]'>
            <QuestionsShot />
          </ShowcasePiece>
          <ShowcasePiece front at='lg:-right-[3%] lg:top-[220px] lg:w-[42%]' height='lg:h-[440px]'>
            <div className='h-full overflow-hidden [&>*]:mt-0'>
              <CoverageShot />
            </div>
          </ShowcasePiece>
        </ShowcasePanel>
      </PartSection>

      <PartSection
        id='stats-counted'
        title='Counted once, read in bounds'
        line='From stored lines to answers in four steps, never counting a line twice, and never reading more than a run allows.'
      >
        <ShowcaseGrid>
          <ShowcaseTile
            colors={['orange']}
            size='lg'
            title='Four steps from stored lines to answers'
            picture={
              <TilePicture>
                <PipelineShot />
              </TilePicture>
            }
          >
            Read a page from your folder or server, turn each line into a row, keep the rows in a local cache, then ask.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['green']}
            className='md:col-span-6 xl:col-span-2'
            title='Never counted twice'
            picture={
              <TilePicture className='[&>*]:mt-0'>
                <TwiceShot />
              </TilePicture>
            }
          >
            Rows are kept by the event's identity, so reading the same line again adds nothing.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['purple']}
            size='full'
            title='A sync is bounded, and resumes'
            picture={
              <TilePicture className='[&>*]:!w-full [&>*]:![zoom:1]'>
                <SyncShot />
              </TilePicture>
            }
          >
            Each run reads a fixed amount and writes only its own cache. Stop any time; the next run picks up where it
            left off.
          </ShowcaseTile>
        </ShowcaseGrid>
      </PartSection>

      <PartSection
        id='stats-report'
        title='A milestone report, and no claimed causes'
        line='Tasks merged, time per task, second rounds, problems caught, where the time went. What the Log recorded, never that one choice caused another.'
      >
        <ShowcaseSection colors={['green']}>
          <ShowcaseBackdrop className='lg:pb-10'>
            <TelemetryLive />
          </ShowcaseBackdrop>
        </ShowcaseSection>
      </PartSection>

      <PartClose
        id='stats-close'
        title='Defined, not built yet'
        line='The questions, the cache and the coverage every answer reports are written down in the docs.'
        docs={MEASURE.docs}
      />
    </PartPage>
  )
}
