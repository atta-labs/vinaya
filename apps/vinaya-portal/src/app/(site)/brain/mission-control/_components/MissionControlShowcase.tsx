'use client'

import { MOCK_REPOSITORY, mockMissionControl, mockTerminal } from '@vinaya/mission-control'
import {
  LiveFeed,
  LiveList,
  MotionProvider,
  TaskPageView,
  TaskTerminal,
  cn,
  useMockMissionControl,
  ShowcasePanel,
  ShowcasePiece
} from '@vinaya/ui'
import { type ReactNode, useEffect, useMemo, useRef } from 'react'

/* Mission Control, alive: the real app's parts from `@vinaya/ui`, fed by the mock engine from `@vinaya/mission-control`,
   laid out as a picture on one big panel: one part behind running off the edge, one in front, both cut and faded. The
   parts are pictures here (inert), except the board's counts, which filter it in place. On a phone both parts show at
   their own phone layout: the one behind at the top, the one in front laid over its lower half. */

/** The mock task the task panel shows: five rounds, four sent back, approved in the fifth. */
const PAGE_TASK = 2597

/** The task panel is a still picture, held at the moment every round has its times, verdicts and tokens: 420 seconds
   into the task's 480-second loop, after round 5's approval. The loop's length and start are the mock script's. */
const PAGE_LOOP_S = 480
const PAGE_OFFSET_S = 140
const PAGE_HOLD_S = 420

function pageMoment(now: number): number {
  const loopMs = PAGE_LOOP_S * 1000
  const loopStart = Math.floor((now + PAGE_OFFSET_S * 1000) / loopMs) * loopMs - PAGE_OFFSET_S * 1000
  return loopStart + PAGE_HOLD_S * 1000
}

/** A fixed morning, so the server and the browser draw the same still picture. */
const PAGE_NOW = pageMoment(Date.UTC(2026, 11, 7, 9, 0, 0))

/** The mock task whose terminal the feed panel opens: another task than the task panel's. */
const TERMINAL_TASK = 2611

/** Where a part sits on a wide panel (a `lg:` position and width), its height there, and the zoom it is drawn at. */
type Placement = { at: string; height: string; zoom: string; fade?: boolean; front?: boolean }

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
    <ShowcasePanel colors={['purple']}>
      <Part live place={{ at: 'lg:left-[5%] lg:top-12 lg:w-[80%]', height: 'lg:h-[600px]', zoom: 'lg:[zoom:0.9]' }}>
        <LiveList state={state} now={now} links={links} />
      </Part>
      <Part
        place={{
          at: 'lg:-right-[6%] lg:top-[180px] lg:w-[53%]',
          height: 'lg:h-[560px]',
          zoom: 'lg:[zoom:0.85]',
          front: true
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
    <ShowcasePanel colors={['orange']}>
      {/* A piece of the feed, big: every task's lines in one stream. */}
      <Part live place={{ at: 'lg:left-[5%] lg:top-12 lg:w-[62%]', height: 'lg:h-[600px]', zoom: 'lg:[zoom:1.1]' }}>
        <LiveFeed state={state} />
      </Part>
      {/* A piece of one task's terminal, big, in front. */}
      <Part
        live
        place={{
          at: 'lg:-right-[4%] lg:top-[200px] lg:w-[50%]',
          height: 'lg:h-[540px]',
          zoom: 'lg:[zoom:1.1]',
          front: true
        }}
      >
        <div className='p-6 [&_[data-terminal-lines]]:pl-1'>
          <TaskTerminal repository={MOCK_REPOSITORY} task={TERMINAL_TASK} read={read} embedded />
        </div>
      </Part>
    </ShowcasePanel>
  )
}

function Task() {
  const task = useMemo(() => mockMissionControl(PAGE_NOW).repositories.mock?.tasks[PAGE_TASK], [])
  const read = useMemo(() => mockTerminal(MOCK_REPOSITORY, PAGE_TASK, () => PAGE_NOW), [])
  return (
    <ShowcasePanel colors={['green', 'purple']}>
      {/* A piece of the task page, big: its head and its rounds. */}
      <Part place={{ at: 'lg:left-[5%] lg:top-12 lg:w-[110%]', height: 'lg:h-[600px]', zoom: 'lg:[zoom:1.1]' }}>
        <div className='[&_[role=complementary]]:hidden [&_div:has(>[role=complementary])]:grid-cols-1'>
          <TaskPageView
            repository={MOCK_REPOSITORY}
            taskNumber={PAGE_TASK}
            task={task}
            now={PAGE_NOW}
            read={read}
            backHref='/brain/mission-control'
          />
        </div>
      </Part>
      {/* A piece of the same task's terminal, big, in front. */}
      <Part
        live
        place={{
          at: 'lg:-right-[2%] lg:top-[140px] lg:w-[44%]',
          height: 'lg:h-[520px]',
          zoom: 'lg:[zoom:1.1]',
          front: true
        }}
      >
        <div className='p-6 [&_[data-terminal-lines]]:pl-1'>
          <TaskTerminal repository={MOCK_REPOSITORY} task={PAGE_TASK} read={read} embedded />
        </div>
      </Part>
    </ShowcasePanel>
  )
}

/** One part of the app on the panel, placed by the shared showcase piece: a window of it, cut to its height. A part
 * behind runs off the panel's edge; a part in front is laid over it in a showcase frame. */
function Part({ place, live, children }: { place: Placement; live?: boolean; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null)
  // The board's counts filter it in place; everything else on a part is a picture. The rows and the live feed's
  // button would open a drawer over the page, so they are made inert after each render (the list is redrawn when a
  // count filters it).
  useEffect(() => {
    if (!live) return
    for (const el of frame.current?.querySelectorAll(PICTURE_ONLY) ?? []) el.setAttribute('inert', '')
  })
  return (
    <ShowcasePiece front={place.front} at={place.at} height={place.height} fade={place.fade} inert={!live}>
      <div ref={frame} className='h-full'>
        <Window zoom={place.zoom}>{children}</Window>
      </div>
    </ShowcasePiece>
  )
}

/** A window of the app: its content in a rounded, bordered box, drawn at its zoom. */
function Window({ zoom, children }: { zoom: string; children: ReactNode }) {
  return (
    <div className='h-full overflow-hidden rounded-xl border border-border bg-card text-card-foreground'>
      <div className={cn(zoom, 'max-lg:[zoom:1]')}>{children}</div>
    </div>
  )
}
