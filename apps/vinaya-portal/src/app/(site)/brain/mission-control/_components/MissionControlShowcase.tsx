'use client'

import { MISSION_CONTROL_ENGRAVING } from '@/app/(site)/_components/engravings'
import {
  type MissionControlState,
  MOCK_REPOSITORY,
  mockMissionControl,
  mockTerminal,
  type StoryEntryView,
  TASK_STATE_NAMES,
  type TaskView,
  type TerminalFetch
} from '@vinaya/mission-control'
import {
  cn,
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
import { memo, type ReactNode, type RefObject, useEffect, useMemo, useRef } from 'react'
import s from './mission-control.module.css'
import { FlowLink } from '@/app/(site)/_components/hero-canvas/product-showcase/FlowLink'
import { StatisticsPeek } from '../../statistics/_components/StatisticsShowcase'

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
    <div ref={place}>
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
    // tall enough for seven or eight of the mock's rows; the rest fade out at the panel's foot. The board stops where
    // the feed begins, so its last column, each task's last sign, counts in sight
    <ShowcasePanel colors={['purple']} height='h-114 md:h-180' light='top-left' mark={MISSION_CONTROL_ENGRAVING}>
      <Part live place={{ height: 'md:h-150', at: 'md:left-[2%] md:top-24 md:w-[66%]' }}>
        <LiveList state={state} now={now} links={links} ages='seconds' />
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

function Feed() {
  const { state, now } = useMockMissionControl()
  const read = useMockTerminal(TERMINAL_TASK, now)
  return (
    <ShowcaseSplit
      colors={['orange']}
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
    <ShowcasePanel colors={['green', 'purple']} height='h-114 md:h-175'>
      {/* A piece of the task page, big: its head and its rounds, clear of the terminal so its running time counts in sight. */}
      <Part place={{ height: 'md:h-150', at: 'md:left-[2%] md:top-[12%] md:w-[63%]' }}>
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
      {/* from a tablet up every live part is drawn at one zoom, 0.8, so the board is wide enough inside for its desktop
          layout (from 900px) and every part's text is one size; a zoomed box's height shrinks with it, so it is set
          to 125% to fill its place. On a phone, at the app's own size */}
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

/** Hides each of a picture's parts that its box would cut: a part (`items`) past the bottom or the right edge of the
 * box that holds it (its closest `edge`) is not drawn, so a cut picture ends on whole rows and whole counts, never on
 * half of one. Measured again whenever the picture changes or its tile does. */
function useWholeParts(ref: RefObject<HTMLElement | null>, parts: readonly { items: string; edge: string }[]) {
  useEffect(() => {
    const root = ref.current
    if (!root) return
    let frame = 0
    const measure = () => {
      frame = 0
      for (const { items, edge } of parts) {
        for (const item of root.querySelectorAll<HTMLElement>(items)) {
          const box = item.parentElement?.closest(edge)?.getBoundingClientRect()
          if (!box) continue
          const at = item.getBoundingClientRect()
          item.style.visibility = at.bottom > box.bottom + 1 || at.right > box.right + 1 ? 'hidden' : ''
        }
      }
    }
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    const resized = new ResizeObserver(soon)
    resized.observe(root)
    const changed = new MutationObserver(soon)
    changed.observe(root, { childList: true, subtree: true, characterData: true })
    soon()
    return () => {
      resized.disconnect()
      changed.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [ref, parts])
}

/** The board's parts a peek shows whole or not at all: its counts, cut at the counts bar, and its tasks, cut at the
 * window. */
const BOARD_PARTS = [
  { items: '[data-count]', edge: "[aria-label='Counts']" },
  { items: '[data-task]', edge: '[data-peek-window]' }
] as const

/** A peek at Mission Control for a tile: the live board, running on the mock engine, as wide as the tile, drawn small
 * enough that it keeps its desktop layout wherever the tile has room for it, and cut to whole counts and whole rows. A
 * picture: nothing in it takes focus or a click. */
export function MissionControlPeek() {
  return (
    <MotionProvider>
      <PeekBoard />
    </MotionProvider>
  )
}

/** How long the peek shows a task that waits on a person, in ms: a person answered it within the minute. The board's
 * first rows are the ones that wait; held there they would stand still in a tile that shows only one or two rows. */
const PEEK_WAIT_MS = 60_000

/** How many of its first rows a peek draws in full; no tile has room for more. */
const PEEK_ROWS = 4

/** Each task without its rounds, one object for each, so a row that did not move is not drawn again. */
const without = new WeakMap<TaskView, TaskView>()
function roundless(task: TaskView): TaskView {
  const bare = without.get(task) ?? { ...task, rounds: [] }
  without.set(task, bare)
  return bare
}

/** The picture a peek draws: every task that has waited past the peek's minute left out, so its first row is one at
 * work, and the rows no tile has room for without their rounds, so each tick redraws only what shows. */
function peekOf(state: MissionControlState, now: number): MissionControlState {
  const mock = state.repositories.mock
  if (!mock) return state
  const rank = (task: TaskView) => TASK_STATE_NAMES.indexOf(task.state)
  const tasks = Object.values(mock.tasks)
    .filter((task) => !task.amber && (task.attentionSince === null || now - task.attentionSince < PEEK_WAIT_MS))
    .sort((a, b) => rank(a) - rank(b) || a.task - b.task)
    .map((task, row) => [task.task, row < PEEK_ROWS ? task : roundless(task)])
  return { ...state, repositories: { mock: { ...mock, tasks: Object.fromEntries(tasks) } } }
}

/** In a tile with room for one row only, that row is as tall as the window under the counts, so it ends where the window
 * does; the rows after it start past it. */
const PEEK_FILL =
  "@max-[30rem]:[&_[data-board-status]]:min-h-0 @max-[30rem]:[&_[data-board-part='board']]:min-h-0 @max-[30rem]:[&_[data-board-part='list']]:flex-1 @max-[30rem]:[&_[data-board-part='list']>div]:h-full @max-[30rem]:[&_[data-task-row]]:min-h-full @max-[30rem]:[&_[data-task-row]]:shrink-0 @max-[30rem]:[&_[data-task-row]]:content-evenly"

function PeekBoard() {
  const { state: full, now, links } = useMockMissionControl()
  const state = peekOf(full, now)
  const ref = useRef<HTMLDivElement>(null)
  useWholeParts(ref, BOARD_PARTS)
  /* a picture, not a tool: nothing in it scrolls, so no scrollbar is drawn (one that takes room, as on Windows or
     with a mouse on a Mac, would make every row taller and cost the board its second row). Important, because the
     site's own rule gives every element a thin scrollbar (site.css) and is not in a layer. */
  return (
    <div inert ref={ref} className='@container h-full overflow-hidden [&_*]:[scrollbar-width:none]!'>
      {/* the board's width is the tile's, undone by its zoom: wide tiles draw its desktop layout, a narrow one draws
          the layout a phone gets, larger. Across a whole row the board is as tall as its counts, its head and two
          rows, whatever its zoom; in a third of a row or on a phone, as tall as the tile's picture */}
      <div className='h-full md:max-xl:h-70 w-[calc(100cqw/0.78)] [zoom:0.78] @max-[44rem]:w-[calc(100cqw/0.64)] @max-[44rem]:[zoom:0.64] md:max-lg:w-[calc(100cqw/0.64)] md:max-lg:[zoom:0.64] @max-[30rem]:w-[calc(100cqw/0.75)] @max-[30rem]:[zoom:0.75]'>
        <div data-peek-window className={cn('h-full', PEEK_FILL)}>
          <Window>
            <LiveList state={state} now={now} links={links} ages='seconds' />
          </Window>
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

/** The feed's lines a peek shows whole or not at all, cut at the feed's own scrolling box. */
const FEED_PARTS = [{ items: '[data-feed-line]', edge: "[role='log']" }] as const

/** How often the small board under the feed is redrawn, in ms: it shows only under the pointer, and as a thumbnail. */
const THUMBNAIL_MS = 5_000
const SteadyBoard = memo(LiveList)

function PeekFeed() {
  const { state, now, links } = useMockMissionControl()
  const small = Math.floor(now / THUMBNAIL_MS) * THUMBNAIL_MS
  const thumbnail = useMemo(() => peekOf(mockMissionControl(small), small), [small])
  const ref = useRef<HTMLDivElement>(null)
  useWholeParts(ref, FEED_PARTS)
  return (
    <div inert ref={ref} className='h-full overflow-hidden'>
      <div className='flex flex-col transition-transform duration-[1800ms] ease-in-out group-hover:-translate-y-[10.5rem] motion-reduce:transition-none'>
        {/* the feed as wide as the tile and as tall as it, its window whole, drawn a little smaller, so its lines fit
            it rather than run off its edge; a line the window would cut is not drawn */}
        <div className='h-55 overflow-hidden'>
          <div className='h-full [zoom:0.82] max-md:[zoom:0.72]'>
            <Window>
              <MockFeed state={state} />
            </Window>
          </div>
        </div>
        {/* clear of the feed's window, so the lines' sparks never glow over its foot */}
        <div className='grid grid-cols-2 gap-3 pt-3'>
          <FlowLink vertical label='Mission Control' />
          <FlowLink vertical label='Statistics' />
        </div>
        <div className='grid grid-cols-2 gap-3'>
          <div className='h-40 overflow-hidden'>
            <div className={s.zoomPeek}>
              <Window>
                <SteadyBoard state={thumbnail} now={small} links={links} ages='seconds' />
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
