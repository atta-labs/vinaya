'use client'

import { MISSION_CONTROL_ENGRAVING } from '@/app/(site)/_components/engravings'
import {
  type MissionControlState,
  MOCK_REPOSITORY,
  mockTerminal,
  type StoryEntryView,
  type TerminalFetch
} from '@vinaya/mission-control'
import {
  LiveFeed,
  LiveList,
  LiveProvider,
  MotionProvider,
  TaskPageView,
  TaskTerminal,
  useLive,
  useMockMissionControl,
  ShowcasePanel,
  ShowcasePiece,
  ShowcaseSplit
} from '@vinaya/ui'
import { useInView } from 'motion/react'
import { memo, type ReactNode, useEffect, useMemo, useRef } from 'react'

/* Mission Control, alive: the real app's parts from `@vinaya/ui`, fed by the mock engine from `@vinaya/mission-control`,
   laid out as a picture on one big panel: one part behind running off the edge, one in front, both cut to their
   windows. The parts are pictures here (inert), except the board's counts, which filter it in place. On a phone the
   part in front slides in over the one behind. */

/** The mock task the task panel shows: five rounds, four sent back, approved in the fifth; it is never in its first two. */
const PAGE_TASK = 2597

/** The mock task whose terminal the feed panel opens: another task than the task panel's. */
const TERMINAL_TASK = 2611

/** A part's height on a phone, and whether it sits in front (and `tall`, down the panel's
 * whole height); the shared piece places it on a wide panel, unless `at` does. */
type Placement = { height: string; at?: string; front?: boolean; tall?: boolean }

/** The board's parts that open a drawer over the page: on the landing page they are a picture. */
const PICTURE_ONLY = "[data-board-part='list'], [data-board-control='feed']"

/** The board, every task in every repository, with the live feed in front of it. */
export function BoardPanel() {
  return (
    <MotionProvider>
      <OnScreen>
        <Board />
      </OnScreen>
    </MotionProvider>
  )
}

/** The board alone, for a panel another page draws: the Brain's picture on the home page. Nothing is laid over it, and
 * it stands clear of the panel's carved mark. On a phone, with no part to leave room for, it takes the panel's width. */
export function BoardAlone() {
  return (
    <MotionProvider>
      <OnScreen>
        <AloneBoard />
      </OnScreen>
    </MotionProvider>
  )
}

/** One task's page, its rounds and agents and its terminal, alone on its panel. */
export function TaskPanel() {
  return (
    <MotionProvider>
      <OnScreen>
        <Task />
      </OnScreen>
    </MotionProvider>
  )
}

/** The live feed of every task, with one task's terminal in front of it. */
export function FeedPanel() {
  return (
    <MotionProvider>
      <OnScreen>
        <Feed />
      </OnScreen>
    </MotionProvider>
  )
}

/** Runs a panel's clocks only while the panel is on screen. */
function OnScreen({ children }: { children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null)
  const live = useInView(place)
  return (
    // as tall as what holds it: pieces placed against a panel give this box no height of their own
    <div ref={place} className='h-full'>
      <LiveProvider value={live}>{children}</LiveProvider>
    </div>
  )
}

/** How many lines a feed here draws: more than any window shows, and few enough to redraw as each arrives. */
const FEED_LINES = 30

const needsAttention = ({ kind, personNeeded }: StoryEntryView) =>
  personNeeded || kind === 'waiting' || kind === 'paused' || kind === 'blocked'

/** The live feed over the mock: its newest lines, and every line that asked for attention however old. It is redrawn
 * only when a line arrives, never on the clock's own ticks. */
const SteadyFeed = memo(LiveFeed)
function MockFeed({ state }: { state: MissionControlState }) {
  const shown = useRef<{ key: string; state: MissionControlState }>(null)
  const mock = state.repositories.mock
  if (!mock) return <LiveFeed state={state} />
  const stories = Object.values(mock.tasks)
  const key = stories.map((task) => `${task.task}:${task.story.at(-1)?.id}`).join()
  if (shown.current?.key !== key) {
    const times = stories.flatMap((task) => task.story.map((entry) => entry.at ?? 0)).sort((a, b) => b - a)
    const oldest = times[FEED_LINES - 1] ?? 0
    const tasks = Object.fromEntries(
      stories.map((task) => [
        task.task,
        { ...task, story: task.story.filter((entry) => (entry.at ?? 0) >= oldest || needsAttention(entry)) }
      ])
    )
    shown.current = { key, state: { ...state, repositories: { mock: { ...mock, tasks } } } }
  }
  return <SteadyFeed state={shown.current.state} />
}

/** How many of a task's lines its terminal opens with: more than any window here shows. */
const OPENING_LINES = 30
/** How often a terminal here looks for new lines, in ms: as often as the board's clock ticks. */
const TERMINAL_TICK_MS = 1_000
/** The mock's clock is either the page's, a little behind once it has been off screen, or still the server's fixed one. */
const CLOCK_STARTED_WITHIN_MS = 86_400_000

/** A task's terminal on the same clock as the picture beside it: it opens on its newest lines, and writes none while
 * that clock has not started or stands still. */
function useMockTerminal(task: number, now: number): TerminalFetch {
  const live = useLive()
  const clock = useRef({ now, live })
  useEffect(() => {
    clock.current = { now, live }
  }, [now, live])
  return useMemo(() => {
    const read = mockTerminal(MOCK_REPOSITORY, task, () => clock.current.now)
    return async (after) => {
      const at = clock.current
      if (!at.live || Date.now() - at.now > CLOCK_STARTED_WITHIN_MS)
        return { lines: [], next: after, more: false, leftOut: 0 }
      const page = await read(after)
      return after === 0 && typeof page === 'object' ? { ...page, lines: page.lines.slice(-OPENING_LINES) } : page
    }
  }, [task])
}

function Board() {
  const { state, now, links } = useMockMissionControl()
  return (
    // tall enough for seven or eight of the mock's rows; the rest fade out at the panel's foot. The board behind runs
    // to the panel's right edge, whole; the feed is laid over it
    <ShowcasePanel height='h-114 md:h-180' light='top-left' mark={MISSION_CONTROL_ENGRAVING}>
      <Part live place={{ height: 'md:h-150', at: 'md:left-[2%] md:top-24 md:w-[98%]' }}>
        <LiveList state={state} now={now} links={links} ages='seconds' compact />
      </Part>
      <Part
        live
        place={{
          height: 'md:h-140',
          at: 'md:-right-[2%] md:-top-2 md:w-[35%]',
          front: true,
          tall: true
        }}
      >
        <MockFeed state={state} />
      </Part>
    </ShowcasePanel>
  )
}

function AloneBoard() {
  const { state, now, links } = useMockMissionControl()
  return (
    <Part live place={{ height: 'h-full md:h-150', at: 'w-full md:left-[5%] md:top-24 md:w-[90%]' }}>
      <LiveList state={state} now={now} links={links} ages='seconds' compact />
    </Part>
  )
}

function Feed() {
  const { state, now } = useMockMissionControl()
  const read = useMockTerminal(TERMINAL_TASK, now)
  return (
    <ShowcaseSplit
      halves={[
        {
          label: 'All live feeds in one',
          children: (
            <Live>
              <Foot>
                <MockFeed state={state} />
              </Foot>
            </Live>
          )
        },
        {
          label: 'Task live feed',
          short: true,
          children: (
            <Live>
              <Foot>
                <div className='flex min-h-0 flex-1 flex-col p-6 [&_[data-terminal-lines]]:pl-1'>
                  <TaskTerminal
                    picture
                    repository={MOCK_REPOSITORY}
                    task={TERMINAL_TASK}
                    read={read}
                    pollMs={TERMINAL_TICK_MS}
                    placement='drawer'
                    embedded
                  />
                </div>
              </Foot>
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
  const read = useMockTerminal(PAGE_TASK, now)
  return (
    <ShowcasePanel height='h-114 md:h-175'>
      {/* A piece of the task page, big, running to the panel's right edge; the terminal is laid over it. */}
      <Part place={{ height: 'md:h-150', at: 'md:left-[2%] md:top-[12%] md:w-[98%]' }}>
        {/* the side column is left out, and its track with it: its frame holds nothing else */}
        <div className='[&_div:has(>[role=complementary])]:hidden [&_div:has(>div>[role=complementary])]:grid-cols-1'>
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
          // inside the panel's edge, so the terminal's search field is whole
          at: 'md:right-0 md:-top-2 md:w-[36%]',
          front: true,
          tall: true
        }}
      >
        <div className='flex min-h-0 flex-1 flex-col p-6 [&_[data-terminal-lines]]:pl-1'>
          <TaskTerminal
            repository={MOCK_REPOSITORY}
            task={PAGE_TASK}
            read={read}
            pollMs={TERMINAL_TICK_MS}
            placement='drawer'
            embedded
            picture
          />
        </div>
      </Part>
    </ShowcasePanel>
  )
}

/** One part of the app on the panel, placed by the shared showcase piece: a window of it, cut to its height. A part
 * behind runs off the panel's edge; a part in front is laid over it in a showcase frame. */
function Part({ place, live, children }: { place: Placement; live?: boolean; children: ReactNode }) {
  return (
    <ShowcasePiece front={place.front} tall={place.tall} height={place.height} at={place.at} inert={!live}>
      <Live>
        <Window>
          <Foot>{children}</Foot>
        </Window>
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
      {/* from a tablet up every live part is drawn at one zoom, 0.8, so every part's text is one size; a zoomed box's
          height shrinks with it, so it is set to 125% to fill its place. On a phone, at the app's own size */}
      <div className='flex h-full min-h-0 flex-col md:h-[125%] md:[zoom:0.8]'>{children}</div>
    </div>
  )
}

/** A window's content, fading out at its foot, so a window that shows part of a long list never cuts a line in half. */
function Foot({ children }: { children: ReactNode }) {
  return <div className='flex min-h-0 flex-1 flex-col overflow-hidden mask-b-from-[calc(100%-40px)]'>{children}</div>
}

/** A window of the app: its content in a rounded, bordered box. */
function Window({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot='window'
      className='flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground'
    >
      <div className='flex min-h-0 flex-1 flex-col'>{children}</div>
    </div>
  )
}
