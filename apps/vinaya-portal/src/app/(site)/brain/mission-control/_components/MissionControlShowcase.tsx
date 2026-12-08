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

/* Mission Control, alive: the real app's parts from `@vinaya/ui`, fed by the mock engine from `@vinaya/mission-control`,
   laid out as a picture on one big panel: one part behind running off the edge, one in front, both cut and faded. The
   parts are pictures here (inert), except the board's counts, which filter it in place. On a phone both parts show at
   their own phone layout: the one behind at the top, the one in front laid over its lower half. */

/** The mock task the task panel shows: five rounds, four sent back, approved in the fifth. */
const PAGE_TASK = 2597

/** The mock task whose terminal the feed panel opens: another task than the task panel's. */
const TERMINAL_TASK = 2611

/** A part's height on a phone, and whether it sits in front (and `tall`, down the panel's
 * whole height); the shared piece places it on a wide panel. */
type Placement = { height: string; fade?: boolean; front?: boolean; tall?: boolean }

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
    <ShowcasePanel colors={['purple']} height='h-114 lg:h-145'>
      <Part live place={{ height: 'lg:h-150' }}>
        <LiveList state={state} now={now} links={links} />
      </Part>
      <Part
        live
        place={{
          height: 'lg:h-140',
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
    <ShowcasePanel colors={['green', 'purple']} height='h-114 lg:h-175'>
      {/* A piece of the task page, big: its head and its rounds. */}
      <Part place={{ height: 'lg:h-150' }}>
        <div className='[&_[role=complementary]]:hidden [&_div:has(>[role=complementary])]:grid-cols-1'>
          <TaskPageView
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
          height: 'lg:h-130',
          front: true,
          tall: true
        }}
      >
        <div className='flex min-h-0 flex-1 flex-col p-6 [&_[data-terminal-lines]]:pl-1'>
          <TaskTerminal repository={MOCK_REPOSITORY} task={PAGE_TASK} read={read} placement='drawer' embedded />
        </div>
      </Part>
    </ShowcasePanel>
  )
}

/** One part of the app on the panel, placed by the shared showcase piece: a window of it, cut to its height. A part
 * behind runs off the panel's edge; a part in front is laid over it in a showcase frame. */
function Part({ place, live, children }: { place: Placement; live?: boolean; children: ReactNode }) {
  return (
    <ShowcasePiece front={place.front} tall={place.tall} height={place.height} fade={place.fade} inert={!live}>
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
