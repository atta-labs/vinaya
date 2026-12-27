import {
  Code,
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
   it, a bento of what a proposal changes and how, and a close. A first command is built and the screen is planned:
   every figure is illustrative. */

const IMPROVE = BRAIN_PARTS[3]

export function ProposalsGrid() {
  return (
    <ShowcasePage id={IMPROVE.id} titleId='proposals-title' className='bg-background'>
      <ShowcaseHead
        eyebrow='Improve'
        context='Vinaya Brain'
        badge={<PartBadge />}
        docs={IMPROVE.docs}
        titleId='proposals-title'
        title='Proposals'
        line='It proposes. You decide'
      >
        Today the command <Code>vinaya council</Code> takes one finding and proposes one change, and you accept or
        dismiss it. The screen is planned, with approval there and each approved change a new process version. The
        pictures on this page are an example of it.
      </ShowcaseHead>

      <ShowcaseHeading
        id='proposals-what'
        title='What changes, and why'
        line='Shown as an example: each proposal names one change and the finding behind it. Nothing applies itself: a named person approves.'
      >
        <ShowcasePanel height='h-190' light='top-right' mark={PROPOSALS_ENGRAVING} flip>
          <ShowcasePiece height='md:h-140'>
            <ProposalShot />
          </ShowcasePiece>
          {/* low in the corner, inside the panel, under what the proposal behind says (the panel is flipped: `right` is its left) */}
          <ShowcasePiece front height='md:h-70' at='md:right-[2%] md:top-118 md:w-[34%]'>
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
        title='The command is built, the screen is planned'
        line='The docs say how to run it, and how a proposal is made and decided.'
        docs={IMPROVE.docs}
      />
    </ShowcasePage>
  )
}
