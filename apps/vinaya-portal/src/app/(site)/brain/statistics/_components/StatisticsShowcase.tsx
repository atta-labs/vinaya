'use client'

import { STATISTICS_ENGRAVING } from '@/app/(site)/_components/engravings'
import {
  DEFAULT_STATISTICS_FILTERS,
  statisticsPageLinks,
  type StatisticsAnswer,
  type StatisticsAnswerId,
  type StatisticsFilters
} from '@vinaya/statistics'
import { demoStatisticsDetail, demoStatisticsPicture } from '@vinaya/statistics/demo'
import {
  cn,
  ShowcasePanel,
  ShowcasePiece,
  StatisticsAnswerCard,
  StatisticsAnswerPage,
  StatisticsBoard,
  StatisticsQuestionList
} from '@vinaya/ui'
import { type ReactNode, useMemo, useRef, useState } from 'react'

/* Statistics, as the app draws it: the real components from `@vinaya/ui`, fed the real Statistics'
   answers to the demo's made-up Log (`@vinaya/statistics/demo`): the same tasks Mission Control's mock plays. Everything a visitor presses works in place: a question opens
   its answer beside the list, a board's card opens its answer over the board, the filters switch the board's picture.
   Only a run's link would leave the page, and the demo names none. */

/** Links that stay on this page; a run names no task page here. */
const LINKS = statisticsPageLinks('/brain/statistics', null)

/** The demo's answers over the last 30 days, Vinaya strict runs only: what the question list shows. */
function demoAnswers(): readonly StatisticsAnswer[] {
  const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
  return picture.kind === 'answers' ? picture.answers : []
}

/** A window of the app: a tile on a frame's band, so it needs no border of its own. */
function Window({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('overflow-hidden rounded-xl bg-card text-card-foreground', className)}>{children}</div>
}

/** Every question on the left, the picked one opened on the right; on a phone the answer sits under the list. */
export function StatisticsQuestionsPanel() {
  const answers = useMemo(demoAnswers, [])
  const [picked, setPicked] = useState<StatisticsAnswerId>('q1')
  const detail = demoStatisticsDetail(picked)
  const answer = useRef<HTMLDivElement>(null)
  // On a phone the answer sits under the list, out of sight: bring it up when a question is picked.
  const pick = (id: StatisticsAnswerId) => {
    setPicked(id)
    if (window.matchMedia('(max-width: 767.98px)').matches) answer.current?.scrollIntoView({ behavior: 'smooth' })
  }
  return (
    // laid out as Mission Control's board is: the question list behind, inset on the left; the open answer in front,
    // a tall piece down the right side, each scrolling inside its own window
    <ShowcasePanel colors={['green', 'purple']} height='h-160 md:h-150' light='top-left' mark={STATISTICS_ENGRAVING}>
      <ShowcasePiece foot='flat' at='md:left-[10%] md:top-12 md:w-[58%]' height='md:h-auto' className='max-md:h-144'>
        <Window className='h-full overflow-y-auto'>
          <StatisticsQuestionList answers={answers} picked={picked} onPick={pick} />
        </Window>
      </ShowcasePiece>
      <ShowcasePiece
        foot='flat'
        front
        tall
        at='md:-right-[2%] md:-top-2 md:w-[46%]'
        height='md:h-auto'
        className='max-md:h-156'
      >
        <Window className='relative h-full'>
          <div ref={answer} className='absolute inset-0 scroll-mt-24 overflow-y-auto'>
            {detail ? <StatisticsAnswerPage key={picked} detail={detail} links={LINKS} back={false} picture /> : null}
          </div>
        </Window>
      </ShowcasePiece>
    </ShowcasePanel>
  )
}

/** The board on the demo's answers, its filters live; a card's Open lays its answer over the board, and back closes it. */
export function StatisticsBoardPanel() {
  return (
    // shorter than the default panel: the board and its opened answer fit well inside a screen
    <ShowcasePanel colors={['green', 'purple']} height='h-160 md:h-140'>
      <StatisticsBoardPieces />
    </ShowcasePanel>
  )
}

/** The board's parts for any showcase panel, this page's and the landing's Brain section alike: the board behind, and the
 * answer a card opens in front of it; `opened` names the answer open to begin with. */
export function StatisticsBoardPieces({
  opened: first = null,
  at = { board: 'md:left-[5%] md:top-12 md:w-[90%]', answer: 'md:-right-10 md:top-[150px] md:w-[60%]' },
  scroll = true,
  stack = false
}: {
  opened?: StatisticsAnswerId | null
  /** Where the board and the opened answer sit on a wide screen (ShowcasePiece's `at`). */
  at?: { board: string; answer: string }
  /** Whether each piece scrolls its own content; when not, each shows its top, cut at its foot. */
  scroll?: boolean
  /** On a phone, the opened answer under the board rather than over it (ShowcasePiece's `stack`). */
  stack?: boolean
}) {
  const [filters, setFilters] = useState<StatisticsFilters>(DEFAULT_STATISTICS_FILTERS)
  const [opened, setOpened] = useState<StatisticsAnswerId | null>(first)
  const picture = useMemo(() => demoStatisticsPicture(filters), [filters])
  const detail = opened ? demoStatisticsDetail(opened) : null
  return (
    <>
      <ShowcasePiece
        stack={stack}
        at={at.board}
        height='md:h-[640px]'
        className={stack ? 'max-md:h-110' : 'max-md:h-[720px]'}
      >
        <Window className='h-full'>
          <div className={cn('h-full lg:[zoom:0.85]', scroll ? 'overflow-y-auto' : 'overflow-hidden')}>
            <StatisticsBoard
              picture={picture}
              links={LINKS}
              onFiltersChange={setFilters}
              onOpenAnswer={setOpened}
              asPicture
            />
          </div>
        </Window>
      </ShowcasePiece>
      {detail ? (
        <ShowcasePiece
          front
          stack={stack}
          at={at.answer}
          height='md:h-[540px]'
          className={stack ? 'max-md:h-115' : undefined}
        >
          <Window className='h-full'>
            <div className={cn('h-full lg:[zoom:0.85]', scroll ? 'overflow-y-auto' : 'overflow-hidden')}>
              <StatisticsAnswerPage
                picture
                key={detail.answer.id}
                detail={detail}
                links={LINKS}
                onBack={() => setOpened(null)}
              />
            </div>
          </Window>
        </ShowcasePiece>
      ) : null}
    </>
  )
}

/** A peek at Statistics: one answer's card, as the board draws it, with no way to open; the first answer unless
 * `answer` names another. */
export function StatisticsPeek({ answer: id }: { answer?: StatisticsAnswerId } = {}) {
  const answers = demoAnswers()
  const shown = id ? answers.find((each) => each.id === id) : answers[0]
  return shown ? <StatisticsAnswerCard answer={shown} picture /> : null
}
