import {
  ShowcaseClose,
  ShowcaseGrid,
  ShowcaseHead,
  ShowcaseHeading,
  ShowcasePage,
  ShowcasePanel,
  ShowcasePiece,
  ShowcaseTile,
  ShowcaseTilePicture
} from '@vinaya/ui'
import { PROPOSALS_ENGRAVING } from '@/app/(site)/_components/engravings'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { PartBadge } from '../../_components/PartBadge'
import { ApproveShot, KindsShot, ProposalShot, QuestionsShot, VersionShot } from './shots'

/* Proposals' own page, told like every Brain part's: a head, one proposal on a big panel with the approval laid over
   it, a bento of what a proposal changes and how, and a close. Proposals is defined, not built: every figure is
   illustrative. */

const IMPROVE = BRAIN_PARTS[3]

export function ProposalsGrid() {
  return (
    <ShowcasePage id={IMPROVE.id} titleId='proposals-title' className='bg-background'>
      <ShowcaseHead
        eyebrow='Improve'
        context='Vinaya Brain'
        badge={<PartBadge status='defined' />}
        docs={IMPROVE.docs}
        titleId='proposals-title'
        title='Proposals'
        line='It proposes. You decide'
      >
        Planned: the Council reads the Log across many runs and proposes changes to the process. A person approves, and
        the change becomes a new process version. The pictures on this page are an example of the planned workflow.
      </ShowcaseHead>

      <ShowcaseHeading
        id='proposals-what'
        title='What changes, and why'
        line='Planned, shown as an example: each proposal names one change and the finding behind it. Nothing applies itself: a named person approves.'
      >
        <ShowcasePanel
          colors={['orange', 'green']}
          height='h-190 md:h-160'
          light='top-right'
          mark={PROPOSALS_ENGRAVING}
          flip
        >
          <ShowcasePiece height='md:h-140'>
            <ProposalShot />
          </ShowcasePiece>
          <ShowcasePiece front height='md:h-100'>
            <div className='h-full overflow-hidden [&>*]:mt-0'>
              <ApproveShot />
            </div>
          </ShowcasePiece>
        </ShowcasePanel>
      </ShowcaseHeading>

      <ShowcaseHeading
        id='proposals-change'
        title='A new version, never mid-run'
        line='Planned: a proposal starts from the record, changes the process itself, and lands as a new version runs pick up next.'
      >
        <ShowcaseGrid>
          <ShowcaseTile
            colors={['green']}
            size='lg'
            title='Runs keep their version'
            picture={
              <ShowcaseTilePicture className='[&>*]:mt-0'>
                <VersionShot />
              </ShowcaseTilePicture>
            }
          >
            An approved change becomes a new version. Runs in progress keep the one they started with.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['purple']}
            className='md:col-span-6 xl:col-span-2'
            title='It starts from the record'
            picture={
              <ShowcaseTilePicture className='[&>*]:mt-0'>
                <QuestionsShot />
              </ShowcaseTilePicture>
            }
          >
            Ten questions the Log can answer. The Council looks for the patterns behind them.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['amber']}
            size='full'
            title='Four kinds of change'
            picture={
              <ShowcaseTilePicture className='[&>*]:mt-0'>
                <KindsShot />
              </ShowcaseTilePicture>
            }
          >
            Its instructions, its gates, its settings or its roles.
          </ShowcaseTile>
        </ShowcaseGrid>
      </ShowcaseHeading>

      <ShowcaseClose
        id='proposals-close'
        title='Defined, not built yet'
        line='How a proposal is made, approved and versioned is written down in the docs.'
        docs={IMPROVE.docs}
      />
    </ShowcasePage>
  )
}
