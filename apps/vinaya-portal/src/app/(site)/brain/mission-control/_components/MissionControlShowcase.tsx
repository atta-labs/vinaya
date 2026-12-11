'use client'

import { MOCK_REPOSITORY, mockTerminal } from '@vinaya/mission-control'
import {
  LiveFeed,
  LiveList,
  MotionProvider,
  TaskPageView,
  TaskTerminal,
  useMockMissionControl,
  ShowcasePanel,
  ShowcasePiece,
  ShowcaseSplit
} from '@vinaya/ui'
import { type ReactNode, useEffect, useMemo, useRef } from 'react'
import s from './mission-control.module.css'
import { FlowLink } from '@/app/(site)/_components/hero-canvas/product-showcase/FlowLink'
import { StatisticsPeek } from '../../statistics/_components/StatisticsShowcase'

/* Mission Control, alive: the real app's parts from `@vinaya/ui`, fed by the mock engine from `@vinaya/mission-control`,
   laid out as a picture on one big panel: one part behind running off the edge, one in front, both cut to their
   windows. The parts are pictures here (inert), except the board's counts, which filter it in place. On a phone the
   part in front slides in over the one behind. */

/** The mock task the task panel shows: five rounds, four sent back, approved in the fifth. */
const PAGE_TASK = 2597

/** The mock task whose terminal the feed panel opens: another task than the task panel's. */
const TERMINAL_TASK = 2611

/** A part's height on a phone, and whether it sits in front (and `tall`, down the panel's
 * whole height); the shared piece places it on a wide panel. */
type Placement = { height: string; front?: boolean; tall?: boolean }

/** The board's parts that open a drawer over the page: on the landing page they are a picture. */
const PICTURE_ONLY = "[data-board-part='list'], [data-board-control='feed']"

/** The board, every task in every repository, with the live feed in front of it. */
export function BoardPanel() {
  return (
    <MotionProvider>
      <Board />
    </MotionProvider>
  )
}

/** One task's page, its rounds and agents and its terminal, alone on its panel. */
export function TaskPanel() {
  return (
    <MotionProvider>
      <Task />
    </MotionProvider>
  )
}

/** The live feed of every task, with one task's terminal in front of it. */
export function FeedPanel() {
  return (
    <MotionProvider>
      <Feed />
    </MotionProvider>
  )
}

function Board() {
  const { state, now, links } = useMockMissionControl()
  return (
    // five board rows are all the mock has, so the panel is only as tall as they need
    <ShowcasePanel colors={['purple']} height='h-114 md:h-145'>
      <Part live place={{ height: 'md:h-150' }}>
        <LiveList state={state} now={now} links={links} />
      </Part>
      <Part
        live
        place={{
          height: 'md:h-140',
          front: true,
          tall: true
        }}
      >
        <LiveFeed state={state} />
      </Part>
    </ShowcasePanel>
  )
}

function Feed() {
  const { state } = useMockMissionControl()
  const read = useMemo(() => mockTerminal(MOCK_REPOSITORY, TERMINAL_TASK), [])
  return (
    <ShowcaseSplit
      colors={['orange']}
      halves={[
        {
          label: 'All live feeds in one',
          children: (
            <Live>
              <LiveFeed state={state} />
            </Live>
          )
        },
        {
          label: 'Task live feed',
          short: true,
          children: (
            <Live>
              <div className='flex min-h-0 flex-1 flex-col p-6 [&_[data-terminal-lines]]:pl-1'>
                <TaskTerminal
                  picture
                  repository={MOCK_REPOSITORY}
                  task={TERMINAL_TASK}
                  read={read}
                  placement='drawer'
                  embedded
                />
              </div>
            </Live>
          )
        }
      ]}
    />
  )
}

function Task() {
  // The same live mock as the board and the feed: the task's page and its terminal play on the page's clock.
  const { state, now } = useMockMissionControl()
  const task = state.repositories.mock?.tasks[PAGE_TASK]
  const read = useMemo(() => mockTerminal(MOCK_REPOSITORY, PAGE_TASK), [])
  return (
    <ShowcasePanel colors={['green', 'purple']} height='h-114 md:h-175'>
      {/* A piece of the task page, big: its head and its rounds. */}
      <Part place={{ height: 'md:h-150' }}>
        <div className='[&_[role=complementary]]:hidden [&_div:has(>[role=complementary])]:grid-cols-1'>
          <TaskPageView
            picture
            repository={MOCK_REPOSITORY}
            taskNumber={PAGE_TASK}
            task={task}
            now={now}
            read={read}
            backHref='/brain/mission-control'
          />
        </div>
      </Part>
      {/* A piece of the same task's terminal, smaller, in front. */}
      <Part
        live
        place={{
          height: 'md:h-130',
          front: true,
          tall: true
        }}
      >
        <div className='flex min-h-0 flex-1 flex-col p-6 [&_[data-terminal-lines]]:pl-1'>
          <TaskTerminal repository={MOCK_REPOSITORY} task={PAGE_TASK} read={read} placement='drawer' embedded picture />
        </div>
      </Part>
    </ShowcasePanel>
  )
}

/** One part of the app on the panel, placed by the shared showcase piece: a window of it, cut to its height. A part
 * behind runs off the panel's edge; a part in front is laid over it in a showcase frame. */
function Part({ place, live, children }: { place: Placement; live?: boolean; children: ReactNode }) {
  return (
    <ShowcasePiece front={place.front} tall={place.tall} height={place.height} inert={!live}>
      <Live>
        <Window>{children}</Window>
      </Live>
    </ShowcasePiece>
  )
}

/** A live part of the app: the board's counts filter it in place; everything else on it is a picture. The rows and
 * the live feed's button would open a drawer over the page, so they are made inert after each render (the list is
 * redrawn when a count filters it). */
function Live({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => {
    for (const el of frame.current?.querySelectorAll(PICTURE_ONLY) ?? []) el.setAttribute('inert', '')
  })
  return (
    <div ref={frame} className='flex h-full min-h-0 flex-col'>
      {/* from a tablet up every live part is drawn at one zoom, 0.8, so the board is wide enough inside for its desktop
          layout (from 900px) and every part's text is one size; a zoomed box's height shrinks with it, so it is set
          to 125% to fill its place. On a phone, at the app's own size */}
      <div className='flex h-full min-h-0 flex-col md:h-[125%] md:[zoom:0.8]'>{children}</div>
    </div>
  )
}

/** A window of the app: its content in a rounded, bordered box. */
function Window({ children }: { children: ReactNode }) {
  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground'>
      <div className='flex min-h-0 flex-1 flex-col'>{children}</div>
    </div>
  )
}

/** A peek at Mission Control for a small tile: the live board alone at its desktop width, running on the mock engine,
 * cut at the tile's edges so only its top left shows. Under the pointer on the tile (its `group`), the board scrolls
 * down to show more of its rows, and back up when the pointer leaves. A picture: nothing in it takes focus or a
 * click. */
/** Where the Brain card spans a whole row, Statistics shows beside Mission Control's board. */
export function MissionControlPeek() {
  return (
    <MotionProvider>
      <PeekBoard />
    </MotionProvider>
  )
}

function PeekBoard() {
  const { state, now, links } = useMockMissionControl()
  return (
    <div inert className='flex h-full gap-4 overflow-hidden'>
      <div className='min-w-0 flex-1 overflow-hidden'>
        <div className='transition-transform duration-[1800ms] ease-in-out group-hover:-translate-y-56 motion-reduce:transition-none'>
          <div className={s.zoomPeek}>
            <Window>
              <LiveList state={state} now={now} links={links} />
            </Window>
          </div>
        </div>
      </div>
      {/* where the card spans a whole row (two columns to the grid), a Statistics answer beside the board */}
      <div className='hidden w-72 shrink-0 overflow-hidden md:max-xl:block'>
        <div className={s.zoomStat}>
          <StatisticsPeek answer='q4' />
        </div>
      </div>
    </div>
  )
}

/** A peek at the Log for a small tile: the live feed, every task's events arriving at the top, as Mission Control
 * draws it. Under the pointer the picture scrolls down past the feed to what reads it: lines run from the Log to
 * Mission Control's board and to a Statistics answer. A picture: nothing in it takes focus or a click. */
export function LogFeedPeek() {
  return (
    <MotionProvider>
      <PeekFeed />
    </MotionProvider>
  )
}

function PeekFeed() {
  const { state, now, links } = useMockMissionControl()
  return (
    <div inert className='h-full overflow-hidden'>
      <div className='flex flex-col transition-transform duration-[1800ms] ease-in-out group-hover:-translate-y-[10.5rem] motion-reduce:transition-none'>
        <div className='h-52 overflow-hidden'>
          <div className={s.zoomFeed}>
            <Window>
              <LiveFeed state={state} />
            </Window>
          </div>
        </div>
        <div className='grid grid-cols-2 gap-3'>
          <FlowLink vertical label='Mission Control' />
          <FlowLink vertical label='Statistics' />
        </div>
        <div className='grid grid-cols-2 gap-3'>
          <div className='h-40 overflow-hidden'>
            <div className={s.zoomPeek}>
              <Window>
                <LiveList state={state} now={now} links={links} />
              </Window>
            </div>
          </div>
          <div className='h-40 overflow-hidden'>
            <div className={s.zoomStat}>
              <StatisticsPeek answer='q4' />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
