import { ShowcaseGrid, ShowcasePanel, ShowcasePiece, ShowcaseTile } from '@vinaya/ui'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { PartClose, PartHead, PartPage, PartSection, TilePicture } from '../../_components/part-page'
import { ApproveShot, KindsShot, ProposalShot, QuestionsShot, VersionShot } from './shots'

/* Proposals' own page, told like every Brain part's: a head, one proposal on a big panel with the approval laid over
   it, a bento of what a proposal changes and how, and a close. Proposals is defined, not built: every figure is
   illustrative. */

const IMPROVE = BRAIN_PARTS[3]

export function ProposalsGrid() {
  return (
    <PartPage id={IMPROVE.id} titleId='proposals-title'>
      <PartHead
        word='IMPROVE'
        status='defined'
        docs={IMPROVE.docs}
        titleId='proposals-title'
        name='Proposals'
        line='It proposes. You decide.'
      >
        The Council reads the Log across many runs and proposes changes to the process. A person approves, and the
        change becomes a new process version.
      </PartHead>

      <PartSection
        id='proposals-what'
        title='What changes, and why'
        line='Each proposal names one change and the finding behind it. Nothing applies itself: a named person approves.'
      >
        <ShowcasePanel colors={['orange', 'green']} height='h-[760px] lg:h-[640px]'>
          <ShowcasePiece at='lg:left-[5%] lg:top-12 lg:w-[80%]' height='lg:h-[560px]'>
            <ProposalShot />
          </ShowcasePiece>
          <ShowcasePiece front at='lg:-right-[3%] lg:top-[220px] lg:w-[42%]' height='lg:h-[400px]'>
            <div className='h-full overflow-hidden [&>*]:mt-0'>
              <ApproveShot />
            </div>
          </ShowcasePiece>
        </ShowcasePanel>
      </PartSection>

      <PartSection
        id='proposals-change'
        title='A new version, never mid-run'
        line='A proposal starts from the record, changes the process itself, and lands as a new version runs pick up next.'
      >
        <ShowcaseGrid>
          <ShowcaseTile
            colors={['green']}
            size='lg'
            title='Runs keep their version'
            picture={
              <TilePicture className='[&>*]:mt-0'>
                <VersionShot />
              </TilePicture>
            }
          >
            An approved change becomes a new version. Runs in progress keep the one they started with.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['purple']}
            className='md:col-span-6 xl:col-span-2'
            title='It starts from the record'
            picture={
              <TilePicture className='[&>*]:mt-0'>
                <QuestionsShot />
              </TilePicture>
            }
          >
            Ten questions the Log can answer. The Council looks for the patterns behind them.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['amber']}
            size='full'
            title='Four kinds of change'
            picture={
              <TilePicture className='[&>*]:mt-0'>
                <KindsShot />
              </TilePicture>
            }
          >
            Its instructions, its gates, its settings or its roles.
          </ShowcaseTile>
        </ShowcaseGrid>
      </PartSection>

      <PartClose
        id='proposals-close'
        title='Defined, not built yet'
        line='How a proposal is made, approved and versioned is written down in the docs.'
        docs={IMPROVE.docs}
      />
    </PartPage>
  )
}
