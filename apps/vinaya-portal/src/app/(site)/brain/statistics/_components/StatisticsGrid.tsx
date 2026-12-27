import { ArrowUpRight } from 'lucide-react'
import { ShowcaseClose, ShowcaseHead, ShowcaseHeading, ShowcasePage, Button, NextLink } from '@vinaya/ui'
import { SeeLive } from '@/app/(site)/_components/SeeLive'
import { BRAIN_PARTS } from '@/app/(site)/_components/site-pages'
import { StatisticsBoardPanel, StatisticsQuestionsPanel } from './StatisticsShowcase'

/* Statistics' own page, told like every Brain part's: a head, the questions with one answer opened beside them, the
   board with its filters, and a close. Every picture is a shared Statistics component from `@vinaya/ui` on the real
   answers to the demo's made-up Log, and it works: a question or a card opens its answer in place. */

const [, MEASURE] = BRAIN_PARTS

export function StatisticsGrid() {
  return (
    <ShowcasePage id={MEASURE.id} titleId='stats-title' className='bg-background'>
      <ShowcaseHead
        eyebrow='Measure'
        context='Vinaya Brain'
        docs={MEASURE.docs}
        titleId='stats-title'
        title='Statistics'
        line='What the Log adds up to'
        actions={<SeeLive href='/live/statistics' />}
      >
        Ten questions, plus a confidence comparison, answered from what the Log stored. Each answer is a figure, or
        unknown with the reason, and says how much it rests on. The answers below are worked out from a demo Log: the
        tasks Mission Control plays, and the weeks of runs before them.
      </ShowcaseHead>

      <ShowcaseHeading
        id='stats-questions'
        title='Eleven answers from the Log'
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
        actions={
          <>
            <Button asChild size='lg'>
              <NextLink variant='unstyled' href={MEASURE.docs}>
                Read the docs <ArrowUpRight aria-hidden className='size-4' />
              </NextLink>
            </Button>
            <SeeLive href='/live/statistics' />
          </>
        }
      />
    </ShowcasePage>
  )
}
