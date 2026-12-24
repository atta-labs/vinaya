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
import { FINDINGS_ENGRAVING } from '@/app/(site)/_components/engravings'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { PartBadge } from '../../_components/PartBadge'
import { CoverageShot, EvidenceShot, FindingShot, ManyRunsShot, ProposalShot, QuestionsShot } from './shots'

/* Findings, the Brain's Learn part, told like every Brain part's page: a head, one finding on a big panel with its
   evidence laid over it, a bento of what a finding is and where it leads, and a close. Findings is defined, not
   built: every figure is the docs' illustrative example. */

const LEARN = BRAIN_PARTS.find((part) => part.id === 'findings') ?? BRAIN_PARTS[2]

export function FindingsGrid() {
  return (
    <ShowcasePage id={LEARN.id} titleId='findings-title' className='bg-background'>
      <ShowcaseHead
        eyebrow='Learn'
        context='Vinaya Brain'
        badge={<PartBadge status='defined' />}
        docs={LEARN.docs}
        titleId='findings-title'
        title='Findings'
        line='What keeps costing you, with the evidence'
      >
        A finding, once built, is a pattern that keeps coming back across runs: what it is, how often, what it costs,
        and the Log records behind it. Findings are planned. The pictures and figures on this page are an example of the
        planned workflow.
      </ShowcaseHead>

      <ShowcaseHeading
        id='findings-one'
        title='One finding, the whole pattern'
        line='What keeps happening, how often, what it costs, and the runs and Log events behind it, so you can check the claim yourself.'
      >
        <ShowcasePanel colors={['amber', 'purple']} height='h-190 md:h-160' light='top-left' mark={FINDINGS_ENGRAVING}>
          <ShowcasePiece at='md:left-[3%] md:top-24 md:w-[74%]' height='md:h-140'>
            <FindingShot />
          </ShowcasePiece>
          <ShowcasePiece front height='md:h-110'>
            <div className='h-full overflow-hidden [&>*]:mt-0'>
              <EvidenceShot />
            </div>
          </ShowcasePiece>
        </ShowcasePanel>
      </ShowcaseHeading>

      <ShowcaseHeading
        id='findings-pattern'
        title='A pattern, never an accident'
        line='A single failure is an event. A planned finding is the same thing happening again and again, and it leads to a change you approve.'
      >
        <ShowcaseGrid>
          <ShowcaseTile
            colors={['orange']}
            size='lg'
            title='A finding becomes a proposal you approve'
            picture={
              <ShowcaseTilePicture className='flex items-center lg:pb-7'>
                <ProposalShot />
              </ShowcaseTilePicture>
            }
          >
            A proposal suggests a change, such as running that check before push. You approve it, and it becomes a new
            version of the process.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['amber']}
            title='Patterns across many runs, never one'
            picture={
              <ShowcaseTilePicture className='[&>*]:mt-0'>
                <ManyRunsShot />
              </ShowcaseTilePicture>
            }
          >
            The same thing happening again and again, across runs.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['purple']}
            title='Where rounds are lost'
            picture={
              <ShowcaseTilePicture className='[&>*]:mt-0'>
                <QuestionsShot />
              </ShowcaseTilePicture>
            }
          >
            Statistics answers which checks fail most often. A finding names the pattern worth acting on.
          </ShowcaseTile>
          <ShowcaseTile
            colors={['green']}
            size='lg'
            title='What happened, not why'
            picture={
              <ShowcaseTilePicture>
                <CoverageShot />
              </ShowcaseTilePicture>
            }
          >
            The figures under a finding report what the Log recorded and how much of it they read. Unknown is never
            shown as zero, and a gap is never guessed.
          </ShowcaseTile>
        </ShowcaseGrid>
      </ShowcaseHeading>

      <ShowcaseClose
        id='findings-close'
        title='Defined, not built yet'
        line='What a finding holds, and how one becomes a proposal, is written down in the docs.'
        docs={LEARN.docs}
      />
    </ShowcasePage>
  )
}
