'use client'

import {
  STATISTICS_TOPICS,
  type StatisticsAnswer,
  type StatisticsAnswerId,
  type StatisticsCard,
  type StatisticsGroup,
  type StatisticsLinks,
  type StatisticsVibe
} from '@vinaya/statistics'
import { ArrowUpRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button, Frame, FrameSurface, Heading, Text } from '../components'
import { NextLink } from '../lib/next-link'
import { ScrollBox } from '../lib/scroll-box'
import { useRoomBelow } from '../lib/use-room-below'
import { cn } from '../lib/utils'
import { StatisticsPanelTitle } from './about'
import { StatisticsAnswerCard, UNKNOWN_FIGURE } from './answer-card'
import { STATISTICS_TONE_INK, StatisticsBarList, StatisticsUnknownRow } from './parts'
import { StatisticsQuestionList } from './question-list'

/** How a view opens an answer: its own page, or in place where `onOpenAnswer` is given. */
export type StatisticsOpen = {
  links: StatisticsLinks
  onOpenAnswer?: (id: StatisticsAnswerId) => void
  picture?: boolean
}

/** The answers of a group that the picture holds, in the group's order. */
export function answersOf(group: StatisticsGroup, answers: readonly StatisticsAnswer[]): StatisticsAnswer[] {
  return group.answers.flatMap((id) => answers.find((answer) => answer.id === id) ?? [])
}

function Card({ answer, open }: { answer: StatisticsAnswer; open: StatisticsOpen }) {
  const { links, onOpenAnswer, picture } = open
  return (
    <StatisticsAnswerCard
      answer={answer}
      href={links.answerHref(answer.id)}
      onOpen={onOpenAnswer ? () => onOpenAnswer(answer.id) : undefined}
      picture={picture}
    />
  )
}

/** Cards side by side by the width of the panel round them, never the window's. */
const CARD_GRID = 'grid grid-cols-1 gap-2 @min-[701px]:grid-cols-2 @min-[1101px]:grid-cols-3'

/** One panel of cards under each topic. */
export function StatisticsOverview({
  answers,
  topic,
  open
}: {
  answers: readonly StatisticsAnswer[]
  topic: string | null
  open: StatisticsOpen
}) {
  return (
    <div data-slot='statistics-answer-grid' className='flex flex-col gap-4'>
      {STATISTICS_TOPICS.filter((each) => topic === null || each.id === topic).map((group) => {
        const held = answersOf(group, answers)
        return held.length === 0 ? null : (
          <section key={group.id} aria-label={group.title}>
            <Frame className='flex flex-col'>
              <StatisticsPanelTitle title={group.title} line={group.line} picture={open.picture} />
              <div className={cn(CARD_GRID, held.length === 2 && '@min-[1101px]:grid-cols-2')}>
                {held.map((answer) => (
                  <Card key={answer.id} answer={answer} open={open} />
                ))}
              </div>
            </Frame>
          </section>
        )
      })}
    </div>
  )
}

/** The picked answer in full: the figure, what it was built from, every bar, its note and every reason not known. */
function PickedAnswer({
  answer,
  openable,
  open
}: {
  answer: StatisticsAnswer | StatisticsCard
  /** Its id when the answer has a page of its own; a vibe card has none. */
  openable: StatisticsAnswerId | null
  open: StatisticsOpen
}) {
  const { links, onOpenAnswer, picture } = open
  const label = (
    <>
      <Text as='span' size='md' weight='medium'>
        Open answer
      </Text>
      <ArrowUpRight aria-hidden className='size-3.5' />
    </>
  )
  return (
    <FrameSurface className='@container flex flex-col gap-4 px-6 py-5'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <Heading level={2} plain={picture} size='xl' weight='semibold' tone='foreground' className='m-0 min-w-0 flex-1'>
          {answer.question}
        </Heading>
        {openable === null ? null : onOpenAnswer ? (
          <Button variant='outline' size='sm' onClick={() => onOpenAnswer(openable)}>
            {label}
          </Button>
        ) : (
          <Button asChild variant='outline' size='sm'>
            <NextLink href={links.answerHref(openable)} variant='unstyled'>
              {label}
            </NextLink>
          </Button>
        )}
      </div>
      <div className='grid grid-cols-1 gap-6 @min-[560px]:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]'>
        <div className='flex flex-col gap-2'>
          <Text
            as='span'
            size='xl'
            weight='bold'
            leading='tight'
            className={cn(
              'tabular-nums text-4xl wrap-anywhere',
              STATISTICS_TONE_INK[answer.figure === null ? 'muted' : answer.figureTone]
            )}
          >
            {answer.figure ?? UNKNOWN_FIGURE}
          </Text>
          <Text as='span' size='md' tone='muted'>
            {answer.figureLabel}
          </Text>
          <Text as='span' size='md' tone='muted'>
            {answer.coverage}
          </Text>
          {answer.note ? (
            <Text size='md' tone='muted' className='m-0'>
              {answer.note.lead} {answer.note.text}
            </Text>
          ) : null}
          {answer.unknowns.map((unknown) => (
            <StatisticsUnknownRow key={unknown.what} unknown={unknown} />
          ))}
        </div>
        <StatisticsBarList bars={answer.bars} />
      </div>
    </FrameSurface>
  )
}

/**
 * Every question on one side, the picked one in full beside it. `detail` draws what a page has read of it besides, such as
 * its table, and `children` stand under it. In a wide window each side scrolls on its own and the page stays still, so the
 * list keeps its place; a narrower one sets them one under the other. Topics head the list; a vibe list has no topics.
 */
export function StatisticsList({
  answers,
  groups,
  picked,
  onPick,
  detail,
  open,
  children
}: {
  answers: readonly (StatisticsAnswer | StatisticsCard)[]
  groups: readonly { id: string; title: string; answers: readonly string[] }[]
  picked: string | null
  onPick: (id: string) => void
  detail?: (id: StatisticsAnswerId) => ReactNode
  open: StatisticsOpen
  children?: ReactNode
}) {
  // a picture is as high as what it holds
  const { box, height } = useRoomBelow(open.picture ? Number.POSITIVE_INFINITY : 1024)
  const inOrder = groups.flatMap((group) => group.answers.flatMap((id) => answers.find((each) => each.id === id) ?? []))
  const chosen = inOrder.find((each) => each.id === picked) ?? inOrder[0]
  if (!chosen) return null
  const openable = STATISTICS_TOPICS.flatMap((topic) => topic.answers).find((id) => id === chosen.id) ?? null
  return (
    <div
      ref={box}
      data-slot='statistics-list'
      className={cn(
        'grid grid-cols-1 items-start gap-4 @min-[901px]:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]',
        height !== undefined && 'min-h-120 grid-rows-1'
      )}
      style={{ height }}
    >
      {/* as high as its questions, and no higher than the window leaves */}
      <Frame className='flex max-h-full min-h-0 flex-col'>
        <ScrollBox as='section' aria-label='Questions' className='min-h-0 overflow-y-auto rounded-xl -outline-offset-2'>
          <FrameSurface className='p-2'>
            <StatisticsQuestionList answers={answers} groups={groups} picked={chosen.id} onPick={onPick} />
          </FrameSurface>
        </ScrollBox>
      </Frame>
      {/* a box of its own for each answer, so a pick shows it from the top */}
      <ScrollBox
        as='section'
        key={chosen.id}
        aria-label='Picked answer'
        className='@container flex max-h-full min-h-0 min-w-0 flex-col gap-4 overflow-y-auto rounded-2xl -outline-offset-2 *:flex-none'
      >
        <Frame className='flex flex-col'>
          <PickedAnswer answer={chosen} openable={openable} open={open} />
          {openable === null ? null : detail?.(openable)}
        </Frame>
        {children}
      </ScrollBox>
    </div>
  )
}

/** The vibe issues' own cards, and what the Log does not hold of them yet. */
export function StatisticsVibeOverview({ vibe, picture }: { vibe: StatisticsVibe; picture?: boolean }) {
  return (
    <section aria-label='Vibe issues' data-slot='statistics-vibe'>
      <Frame className='flex flex-col'>
        <StatisticsPanelTitle
          title='Vibe issues'
          line='Work a person and an agent do together in a chat session, reviewed outside the loop. Counted apart.'
          picture={picture}
        />
        <div className={CARD_GRID}>
          {vibe.cards.map((card) => (
            <StatisticsAnswerCard key={card.id} answer={card} picture={picture} />
          ))}
        </div>
        <StatisticsNotRecorded vibe={vibe} picture={picture} />
        <Text size='sm' tone='muted' className='m-0 px-4 pt-1 pb-2'>
          {vibe.coverage}
        </Text>
      </Frame>
    </section>
  )
}

export function StatisticsNotRecorded({ vibe, picture }: { vibe: StatisticsVibe; picture?: boolean }) {
  return (
    <FrameSurface className='flex flex-col gap-3 px-5 py-4'>
      <Heading level={3} plain={picture} size='md' weight='semibold' tone='foreground' className='m-0'>
        Not recorded yet
      </Heading>
      <div className='grid grid-cols-1 gap-x-8 gap-y-2.5 @min-[901px]:grid-cols-2'>
        {vibe.notRecorded.map((unknown) => (
          <StatisticsUnknownRow key={unknown.what} unknown={unknown} />
        ))}
      </div>
    </FrameSurface>
  )
}
