'use client'

import {
  DEFAULT_STATISTICS_FILTERS,
  statisticsPageLinks,
  type StatisticsAnswer,
  type StatisticsAnswerId,
  type StatisticsFilters,
  snapshotStatisticsDetail,
  snapshotStatisticsPicture
} from '@vinaya/statistics'
import {
  cn,
  SHOWCASE_BACKDROP,
  ShowcasePanel,
  ShowcasePiece,
  ShowcaseSection,
  StatisticsAnswerCard,
  StatisticsAnswerPage,
  StatisticsBoard,
  StatisticsQuestionList
} from '@vinaya/ui'
import { type ReactNode, useMemo, useRef, useState } from 'react'

/* Statistics, as the app draws it: the real components from `@vinaya/ui`, fed a fixed copy of the real answers from
   Vinaya's own Log (`@vinaya/statistics`'s snapshot). Everything a visitor presses works in place: a question opens
   its answer beside the list, a board's card opens its answer over the board, the filters switch the board's picture.
   Only a run's link would leave the page, and the snapshot names none. */

/** Links that stay on this page; a run names no task page here. */
const LINKS = statisticsPageLinks('/brain/statistics', null)

/** The snapshot's answers over the last 30 days, Vinaya strict runs only: what the question list shows. */
function snapshotAnswers(): readonly StatisticsAnswer[] {
  const picture = snapshotStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
  return picture.kind === 'answers' ? picture.answers : []
}

/** A window of the app on the backdrop. */
function Window({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('overflow-hidden rounded-xl border border-border bg-card text-card-foreground', className)}>
      {children}
    </div>
  )
}

/** Every question on the left, the picked one opened on the right; on a phone the answer sits under the list. */
export function StatisticsQuestionsPanel() {
  const answers = useMemo(snapshotAnswers, [])
  const [picked, setPicked] = useState<StatisticsAnswerId>('q1')
  const detail = snapshotStatisticsDetail(picked)
  const answer = useRef<HTMLDivElement>(null)
  // On a phone the answer sits under the list, out of sight: bring it up when a question is picked.
  const pick = (id: StatisticsAnswerId) => {
    setPicked(id)
    if (window.matchMedia('(max-width: 767.98px)').matches) answer.current?.scrollIntoView({ behavior: 'smooth' })
  }
  return (
    <ShowcaseSection colors={['purple', 'orange']}>
      <div
        className={cn(
          'grid gap-4 rounded-2xl p-3 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:p-6 lg:gap-6 lg:p-8',
          SHOWCASE_BACKDROP
        )}
      >
        <Window className='self-start'>
          <StatisticsQuestionList answers={answers} picked={picked} onPick={pick} />
        </Window>
        {/* As tall as the list on a wide screen, scrolling inside; a fixed height on a phone. */}
        <Window className='relative h-[640px] md:h-auto md:min-h-[560px]'>
          <div ref={answer} className='absolute inset-0 scroll-mt-24 overflow-y-auto'>
            {detail ? <StatisticsAnswerPage key={picked} detail={detail} links={LINKS} back={false} picture /> : null}
          </div>
        </Window>
      </div>
    </ShowcaseSection>
  )
}

/** The board on the snapshot, its filters live; a card's Open lays its answer over the board, and back closes it. */
export function StatisticsBoardPanel() {
  return (
    <ShowcasePanel colors={['green', 'purple']}>
      <StatisticsBoardPieces />
    </ShowcasePanel>
  )
}

/** The board's parts for any showcase panel, this page's and the landing's Brain section alike: the board behind, and the
 * answer a card opens in front of it; `opened` names the answer open to begin with. */
export function StatisticsBoardPieces({
  opened: first = null,
  at = { board: 'md:left-[5%] md:top-12 md:w-[90%]', answer: 'md:-right-10 md:top-[150px] md:w-[60%]' },
  scroll = true
}: {
  opened?: StatisticsAnswerId | null
  /** Where the board and the opened answer sit on a wide screen (ShowcasePiece's `at`). */
  at?: { board: string; answer: string }
  /** Whether each piece scrolls its own content; when not, each shows its top, cut at its foot. */
  scroll?: boolean
}) {
  const [filters, setFilters] = useState<StatisticsFilters>(DEFAULT_STATISTICS_FILTERS)
  const [opened, setOpened] = useState<StatisticsAnswerId | null>(first)
  const picture = useMemo(() => snapshotStatisticsPicture(filters), [filters])
  const detail = opened ? snapshotStatisticsDetail(opened) : null
  return (
    <>
      <ShowcasePiece at={at.board} height='md:h-[640px]' className='max-md:h-[720px]'>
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
        <ShowcasePiece front at={at.answer} height='md:h-[540px]'>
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
  const answers = snapshotAnswers()
  const shown = id ? answers.find((each) => each.id === id) : answers[0]
  return shown ? <StatisticsAnswerCard answer={shown} picture /> : null
}
