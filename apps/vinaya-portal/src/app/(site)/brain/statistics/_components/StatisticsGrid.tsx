import { STATISTICS_SNAPSHOT_TAKEN } from '@vinaya/statistics'
import { ShowcaseClose, ShowcaseHead, ShowcaseHeading, ShowcasePage } from '@vinaya/ui'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { PartBadge } from '../../_components/PartBadge'
import { StatisticsBoardPanel, StatisticsQuestionsPanel } from './StatisticsShowcase'

/* Statistics' own page, told like every Brain part's: a head, the questions with one answer opened beside them, the
   board with its filters, and a close. Every picture is a shared Statistics component from `@vinaya/ui` on a fixed copy
   of the real answers from Vinaya's own Log, and it works: a question or a card opens its answer in place. */

const [, MEASURE] = BRAIN_PARTS

/** The day the snapshot was read from the Log, in words: `7 December 2026`. */
const TAKEN = new Date(`${STATISTICS_SNAPSHOT_TAKEN}T00:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC'
})

export function StatisticsGrid() {
  return (
    <ShowcasePage id={MEASURE.id} titleId='stats-title' className='bg-background'>
      <ShowcaseHead
        eyebrow='MEASURE'
        context='VINAYA BRAIN'
        badge={<PartBadge status='built' />}
        docs={MEASURE.docs}
        titleId='stats-title'
        title='Statistics.'
        line='What the Log adds up to.'
      >
        Ten questions, plus a confidence comparison, answered from what the Log stored. Each answer is a figure, or
        unknown with the reason, and says how much it rests on. The answers below are a fixed copy of Vinaya's own Log,
        taken on {TAKEN}.
      </ShowcaseHead>

      <ShowcaseHeading
        id='stats-questions'
        title='Ten questions, answered from the Log'
        line='Pick a question to open its answer and the runs behind it.'
      >
        <StatisticsQuestionsPanel />
      </ShowcaseHeading>

      <ShowcaseHeading
        id='stats-board'
        title='Every answer on one board'
        line='Filter by period and process. Open a card to see its answer.'
      >
        <StatisticsBoardPanel />
      </ShowcaseHeading>

      <ShowcaseClose
        id='stats-close'
        title='Runs on your machine today'
        line='Statistics is a screen of the local app that reads your Log.'
        docs={MEASURE.docs}
      />
    </ShowcasePage>
  )
}
