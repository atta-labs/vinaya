'use client'

import {
  STATISTICS_STATIONS,
  STATISTICS_TOPICS,
  type StatisticsAnswer,
  type StatisticsAnswerId,
  type StatisticsCard,
  type StatisticsGroup,
  type StatisticsLinks,
  type StatisticsVibe
} from '@vinaya/statistics'
import { ArrowUpRight, ListChecks } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  ActivityGlyph,
  Button,
  Frame,
  FrameSurface,
  Heading,
  PullRequestIcon,
  StationTile,
  Text,
  Wire
} from '../components'
import { NextLink } from '../lib/next-link'
import { seatMark } from '../mission-control/task-words'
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

const GLYPHS: Record<string, ReactNode> = {
  agents: <ActivityGlyph size='lg' mark={seatMark('developer')} state='working' seat='developer' animated={false} />,
  checks: <ListChecks aria-hidden className='size-6' />,
  reviewers: (
    <>
      <ActivityGlyph size='lg' mark={seatMark('code-reviewer')} state='working' seat='code-reviewer' animated={false} />
      <ActivityGlyph size='lg' mark={seatMark('security')} state='working' seat='security' animated={false} />
    </>
  ),
  green: <PullRequestIcon state='approved' size='md' className='border-transparent [&>svg]:size-6' />
}

/** The steps a change passes, on one wire, the answers of each step under it. */
export function StatisticsLine({
  answers,
  topic,
  open
}: {
  answers: readonly StatisticsAnswer[]
  topic: string | null
  open: StatisticsOpen
}) {
  const wanted = STATISTICS_TOPICS.find((each) => each.id === topic)?.answers
  return (
    <section aria-label='The line of a run' data-slot='statistics-line'>
      <Frame>
        <ol className='m-0 grid list-none grid-cols-1 gap-x-2 gap-y-6 p-0 pt-3 @min-[701px]:grid-cols-4 @min-[701px]:gap-y-2'>
          {STATISTICS_STATIONS.map((station, at) => (
            // one row for the step and one for each of its answers, shared across the steps so the cards line up
            <li
              key={station.id}
              className='relative flex min-w-0 flex-col gap-2 @min-[701px]:row-span-4 @min-[701px]:grid @min-[701px]:grid-rows-subgrid'
            >
              <div className='relative flex flex-col gap-2'>
                {at < STATISTICS_STATIONS.length - 1 ? (
                  <Wire done className='absolute top-8 left-1/2 hidden w-[calc(100%+0.5rem)] @min-[701px]:block' />
                ) : null}
                <span aria-hidden className='flex justify-center'>
                  <StationTile
                    at={station.id === 'green' ? 'done' : 'working'}
                    size='lg'
                    pulse={false}
                    className={station.id === 'reviewers' ? 'w-28' : undefined}
                  >
                    {GLYPHS[station.id]}
                  </StationTile>
                </span>
                <header className='flex flex-col items-center px-2 pb-2 text-center'>
                  <Heading level={2} plain={open.picture} size='lg' weight='semibold' tone='foreground' className='m-0'>
                    {station.title}
                  </Heading>
                  <Text size='sm' tone='muted' className='m-0'>
                    {station.line}
                  </Text>
                </header>
              </div>
              {answersOf(station, answers)
                .filter((answer) => !wanted || wanted.includes(answer.id))
                .map((answer) => (
                  <div key={answer.id} className='grid grid-cols-1 grid-rows-[auto_auto_auto_1fr]'>
                    <Card answer={answer} open={open} />
                  </div>
                ))}
            </li>
          ))}
        </ol>
      </Frame>
    </section>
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
      <Text as='span' size='sm' weight='medium'>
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
          <Text as='span' size='sm' tone='muted'>
            {answer.figureLabel}
          </Text>
          <Text as='span' size='sm' tone='muted'>
            {answer.coverage}
          </Text>
          {answer.note ? (
            <Text size='sm' tone='muted' className='m-0'>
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
 * its table. Topics head the list; a vibe list has no topics.
 */
export function StatisticsList({
  answers,
  groups,
  picked,
  onPick,
  detail,
  open
}: {
  answers: readonly (StatisticsAnswer | StatisticsCard)[]
  groups: readonly { id: string; title: string; answers: readonly string[] }[]
  picked: string | null
  onPick: (id: string) => void
  detail?: (id: StatisticsAnswerId) => ReactNode
  open: StatisticsOpen
}) {
  const inOrder = groups.flatMap((group) => group.answers.flatMap((id) => answers.find((each) => each.id === id) ?? []))
  const chosen = inOrder.find((each) => each.id === picked) ?? inOrder[0]
  if (!chosen) return null
  const openable = STATISTICS_TOPICS.flatMap((topic) => topic.answers).find((id) => id === chosen.id) ?? null
  return (
    <section aria-label='Answers as a list' data-slot='statistics-list'>
      <Frame className='grid grid-cols-1 items-start @min-[901px]:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]'>
        <FrameSurface className='flex flex-col self-stretch p-2'>
          <StatisticsQuestionList answers={answers} groups={groups} picked={chosen.id} onPick={onPick} />
        </FrameSurface>
        <div className='flex min-w-0 flex-col gap-2'>
          <PickedAnswer answer={chosen} openable={openable} open={open} />
          {openable === null ? null : detail?.(openable)}
        </div>
      </Frame>
    </section>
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
        <Text size='xs' tone='muted' className='m-0 px-4 pt-1 pb-2'>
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
