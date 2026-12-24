'use client'

import type { CMSTheme } from '@vinaya/cms'
import { MOCK_LOOP, mockMissionControl, mockTerminalLines, type TerminalLineView } from '@vinaya/mission-control'
import { DEFAULT_STATISTICS_FILTERS, statisticsPageLinks } from '@vinaya/statistics'
import { demoStatisticsPicture } from '@vinaya/statistics/demo'
import {
  LiveList,
  MOCK_LINKS,
  MotionProvider,
  StatisticsBoard,
  TerminalView,
  Text,
  ThemeSwitch,
  VinayaBrainIcon,
  cn,
  useNearBuild
} from '@vinaya/ui'
import { MousePointer2 } from 'lucide-react'
import { motion, useInView, useReducedMotion } from 'motion/react'
import { createContext, memo, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react'

/* Where the Brain runs, as the last two screens of "How it learns". Local Brain runs on one developer's laptop, and
   that laptop opens it: a laptop with Mission Control on its screen. Team Brain runs on a team's own server, which has
   no screen: a rack, and beside it the browser each person on the team opens it in, through the team's login. */

/* the moment the boards show: one fixed picture, its rows drawn once. Only its ages count, on the show's clock */
const BOARD_AT = Date.UTC(2026, 0, 1, 12, 0, 0)
const BOARD_STATE = mockMissionControl(BOARD_AT)

/* the task the screen opens, and the last lines its terminal records over one whole run of its story: as many as the
   show has time to write */
const SHOW_TASK = 2592
const SHOWN_LINES = 28
const SHOW_LINES: readonly TerminalLineView[] = (() => {
  let most: TerminalLineView[] = []
  for (let after = 0; after < MOCK_LOOP * 1_000; after += 5_000) {
    const lines = mockTerminalLines(SHOW_TASK, BOARD_AT + after)
    if (lines.length > most.length) most = lines
  }
  return most.slice(-SHOWN_LINES)
})()
const STATS_PICTURE = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
const STATS_LINKS = statisticsPageLinks('/brain/statistics', null)

/* Brain's screens, as its header names them */
const TABS = ['Mission Control', 'Statistics', 'Findings', 'Proposals'] as const

/* the show, in beats of BEAT ms: the board; the pointer opens a task, whose terminal comes up beside the board and
   writes its lines; the pointer opens Statistics, which scrolls down its answers; the pointer goes back to Mission
   Control, and the show starts again */
const BEAT = 320
const CLICK_ROW = 9
const OPEN = CLICK_ROW + 1
const WRITTEN = OPEN + SHOW_LINES.length
const CLICK_STATS = WRITTEN + 5
const ON_STATS = CLICK_STATS + 1
const CLICK_MISSION = ON_STATS + 20
const SHOW_LENGTH = CLICK_MISSION + 3

type Target = 'rest' | 'row' | 'stats' | 'mission' | 'drawer'

/** What the screen shows at a beat, apart from how many terminal lines are written: it changes a dozen times a run,
 * so the screen redraws only then. */
type Scene = { onStats: boolean; drawer: boolean; pressed: boolean; target: Target }

function sceneAt(beat: number, still: boolean): Scene {
  const onStats = !still && beat >= ON_STATS && beat < CLICK_MISSION + 1
  return {
    onStats,
    drawer: !still && !onStats && beat >= OPEN && beat < ON_STATS,
    pressed: !still && (beat === CLICK_ROW || beat === CLICK_STATS || beat === CLICK_MISSION),
    target: targetAt(beat)
  }
}

/** How long the board has been on show at a beat, in whole seconds: it counts on from one run of the show into the next,
 * and starts over behind Statistics, out of sight. */
function secondsAt(beat: number): number {
  const since = (beat - (CLICK_MISSION + 1) + SHOW_LENGTH) % SHOW_LENGTH
  return Math.floor((since * BEAT) / 1_000)
}

function sameScene(a: Scene, b: Scene) {
  return a.onStats === b.onStats && a.drawer === b.drawer && a.pressed === b.pressed && a.target === b.target
}

/** Where the pointer is heading at a beat. */
function targetAt(beat: number): Target {
  if (beat < 3) return 'rest'
  if (beat <= CLICK_ROW) return 'row'
  if (beat < WRITTEN) return 'drawer'
  if (beat <= CLICK_STATS) return 'stats'
  if (beat < CLICK_MISSION - 4) return 'rest'
  return 'mission'
}

/** The board: its picture never changes, so its rows are drawn once and only the ages count, `seconds` past its moment. */
const StillBoard = memo(function StillBoard({ seconds }: { seconds: number }) {
  return <LiveList state={BOARD_STATE} now={BOARD_AT + seconds * 1_000} links={MOCK_LINKS} ages='seconds' />
})

/* the terminal with every line of the run, drawn once; the show's clock hides the lines not yet written, so writing a
   line costs one attribute, never a redraw of the terminal */
const StillTerminal = memo(function StillTerminal() {
  return (
    <TerminalView
      repository='atta-labs/vinaya'
      task={SHOW_TASK}
      lines={SHOW_LINES}
      leftOut={0}
      reading='open'
      placement='drawer'
      embedded
      picture
    />
  )
})

/** Statistics' board on the demo's answers, drawn once. */
const StillStatistics = memo(function StillStatistics() {
  return <StatisticsBoard picture={STATS_PICTURE} links={STATS_LINKS} processChips={false} asPicture />
})

/** Brain's header: its mark, its name and its screens, the open one lit. */
function StudioBar({ on }: { on: 'Mission Control' | 'Statistics' }) {
  return (
    <div className='flex h-14 flex-none items-center gap-6 overflow-hidden border-b border-border px-5 whitespace-nowrap'>
      <span className='flex items-center gap-2'>
        <VinayaBrainIcon className='size-6' />
        <Text as='span' size='sm' weight='medium'>
          Vinaya Brain
        </Text>
      </span>
      <span className='flex items-center gap-1'>
        {TABS.map((tab) => (
          <span key={tab} data-tab={tab} className={cn('rounded-md px-3 py-1.5', tab === on && 'bg-accent')}>
            <Text as='span' size='sm' tone={tab === on ? undefined : 'muted'}>
              {tab}
            </Text>
          </span>
        ))}
      </span>
    </div>
  )
}

/** What a screen shows, as someone using Vinaya Brain would see it: Mission Control's board; the pointer opens a
 * task, and its terminal comes up in a drawer beside the board and writes its lines as they come; then the pointer
 * opens Statistics, which shows its answers. It plays only while the screen is in view; under reduced motion it holds
 * on the board. */
/** What a screen shows: the whole show, Mission Control to a task's terminal and on to Statistics, or Statistics
 * alone, held there, its answers playing on their own clock. Two screens side by side never mirror each other. */
type Opening = 'mission' | 'stats'
const ON_STATISTICS: Scene = { onStats: true, drawer: false, pressed: false, target: 'rest' }

function Board({ still, off, opens = 'mission' }: { still: boolean; off: boolean; opens?: Opening }) {
  const box = useRef<HTMLDivElement>(null)
  // built well before it scrolls into view, dark until it is switched on, and kept: building it is long work, never
  // done in the middle of the move that brings it in. A screen that only ever shows Statistics builds nothing else;
  // the others build Mission Control, then the terminal, then Statistics
  const whole = opens === 'mission'
  const built = useNearBuild(box, { steps: whole ? 3 : 1, margin: '200% 0px' })
  const [inView, setInView] = useState(false)
  const [scene, setScene] = useState<Scene>(() => (opens === 'stats' ? ON_STATISTICS : sceneAt(0, still)))
  const [seconds, setSeconds] = useState(0)
  const terminal = useRef<HTMLDivElement>(null)
  const [spots, setSpots] = useState<Partial<Record<Target, { x: number; y: number }>>>({})
  useEffect(() => {
    const element = box.current
    if (!element) return
    const seen = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? false))
    seen.observe(element)
    return () => seen.disconnect()
  }, [])
  // the show's clock runs outside React: each beat it shows the terminal lines written so far, and it redraws the
  // screen only when what the screen shows changes
  useEffect(() => {
    if (still || off || !inView || opens === 'stats') return
    let beat = 0
    let shown = -1
    const tick = () => {
      beat = (beat + 1) % SHOW_LENGTH
      const next = sceneAt(beat, still)
      setScene((previous) => (sameScene(previous, next) ? previous : next))
      if (!next.onStats) setSeconds(secondsAt(beat))
      const written = next.drawer ? Math.min(beat - OPEN + 1, SHOW_LINES.length) : 0
      if (written === shown) return
      shown = written
      const rows = terminal.current?.querySelectorAll<HTMLElement>('[data-terminal-line]')
      for (const row of rows ?? []) row.hidden = Number(row.dataset.terminalLine) > (SHOW_LINES[written - 1]?.n ?? -1)
    }
    tick()
    const timer = setInterval(tick, BEAT)
    return () => clearInterval(timer)
  }, [still, off, inView, opens])
  // where the pointer's targets sit on the screen, read once the screen is in view
  useEffect(() => {
    const element = box.current
    if (!element || !inView || built === 0) return
    const frame = element.getBoundingClientRect()
    const at = (selector: string, dx = 0.5, dy = 0.5) => {
      const found = element.querySelector(selector)
      if (!found) return undefined
      const r = found.getBoundingClientRect()
      return { x: r.left - frame.left + r.width * dx, y: r.top - frame.top + r.height * dy }
    }
    setSpots({
      rest: { x: frame.width * 0.62, y: frame.height * 0.7 },
      drawer: { x: frame.width * 0.78, y: frame.height * 0.55 },
      row: at(`[data-task-row][data-task="${SHOW_TASK}"]`, 0.3) ?? at('[data-task-row]', 0.3),
      stats: at('[data-tab="Statistics"]', 0.4, 0.6),
      mission: at('[data-tab="Mission Control"]', 0.4, 0.6)
    })
  }, [inView, built])
  const { onStats, drawer, pressed } = scene
  const spot = spots[scene.target] ?? spots.rest
  return (
    <div
      ref={box}
      inert
      aria-hidden='true'
      className={cn(
        // contained, so a change in it never lays out the page; always painted, so a fast scroll never finds it dark
        'relative size-full overflow-hidden bg-background transition-opacity duration-700 contain-content',
        off && 'opacity-0'
      )}
    >
      {built > 0 && (
        <MotionProvider>
          {/* the app, drawn at twice the size and scaled to half, so a full screen of it fits */}
          <div className='absolute top-0 left-0 flex h-[200%] w-[200%] origin-top-left scale-50 flex-col'>
            <StudioBar on={onStats ? 'Statistics' : 'Mission Control'} />
            <div className='relative min-h-0 flex-1'>
              <div className={cn('absolute inset-0 overflow-hidden p-4', onStats && 'invisible')}>
                {whole && <StillBoard seconds={seconds} />}
              </div>
              <motion.div
                className='absolute inset-y-0 right-0 flex w-1/2 flex-col border-l border-border bg-popover text-popover-foreground shadow-xl'
                initial={false}
                animate={{ x: drawer ? '0%' : '102%' }}
                transition={{ duration: 0.35, ease: [0.32, 0.72, 0, 1] }}
              >
                <div className='flex flex-col gap-1 border-b border-border px-5 py-3'>
                  <Text as='span' size='xs' family='mono' tone='muted'>
                    atta-labs/vinaya · #{SHOW_TASK}
                  </Text>
                  <Text as='span' size='sm' weight='medium'>
                    {BOARD_STATE.repositories.mock?.tasks[SHOW_TASK]?.title}
                  </Text>
                </div>
                <div ref={terminal} className='flex min-h-0 flex-1 flex-col p-3'>
                  {whole && built > 1 && <StillTerminal />}
                </div>
              </motion.div>
              <div className={cn('absolute inset-0 overflow-hidden p-6', !onStats && 'invisible')}>
                <motion.div
                  initial={false}
                  animate={{ y: onStats ? '-35%' : '0%' }}
                  transition={onStats ? { duration: 6, ease: 'easeInOut', delay: 0.6 } : { duration: 0 }}
                >
                  {(!whole || built > 2) && <StillStatistics />}
                </motion.div>
              </div>
            </div>
          </div>
          {/* the pointer */}
          {spot && !still && (
            <motion.span
              className='absolute top-0 left-0 z-10 text-foreground'
              initial={false}
              animate={{ x: spot.x, y: spot.y, scale: pressed ? 0.8 : 1 }}
              transition={{
                x: { duration: 0.8, ease: 'easeInOut' },
                y: { duration: 0.8, ease: 'easeInOut' },
                scale: { duration: 0.12 }
              }}
            >
              <MousePointer2 className='size-4 fill-foreground stroke-background' />
            </motion.span>
          )}
        </MotionProvider>
      )}
    </div>
  )
}

/** A line under a machine saying how it is started and opened. */
/** How fast a note writes itself, ms a character. */
const NOTE_CHAR_MS = 22

/** A line under a machine saying how it is started and opened. It writes itself out, a character at a time, the
 * first time it comes into view, then stays. Under reduced motion it is simply there. */
export function Note({ children, className }: { children: string; className?: string }) {
  const box = useRef<HTMLParagraphElement>(null)
  const seen = useInView(box, { once: true, amount: 0.9 })
  const reduced = useReducedMotion()
  const [shown, setShown] = useState(0)
  useEffect(() => {
    if (!seen || reduced) return
    const timer = setInterval(() => {
      setShown((n) => {
        if (n >= children.length) clearInterval(timer)
        return Math.min(n + 1, children.length)
      })
    }, NOTE_CHAR_MS)
    return () => clearInterval(timer)
  }, [seen, reduced, children])
  const written = reduced ? children.length : shown
  return (
    <Text ref={box} as='p' variant='lead' tone='muted' className={cn('m-0 text-center', className)}>
      {children.slice(0, written)}
      {/* the rest, unseen, holds the line's full width so nothing moves as it writes */}
      <span aria-hidden='true' className='invisible'>
        {children.slice(written)}
      </span>
    </Text>
  )
}

/** Local Brain: a laptop, Mission Control on its screen, its base ending in a hexagon's points. `children` hangs off
 * the base's foot (the line leaving downwards). */
/** A pointy-topped hexagon's six corners round (50, 50) in a 100 box, as an SVG points list. */
function hexagon(radius: number) {
  return Array.from({ length: 6 }, (_, corner) => {
    const angle = ((corner * 60 - 90) * Math.PI) / 180
    return `${(50 + radius * Math.cos(angle)).toFixed(2)},${(50 + radius * Math.sin(angle)).toFixed(2)}`
  }).join(' ')
}
const PLATE = hexagon(48)
const BADGE = hexagon(30)
const CORE = hexagon(9)

/** The machine's badge: a hexagon plate set across one of its edges, holding the Vinaya hexagon, half the page's
 * colour and half its ink, ringed in the accent, a small light hexagon at its heart. */
function MachineMark({ className }: { className?: string }) {
  const half = useId()
  return (
    <svg viewBox='0 0 100 100' aria-hidden='true' className={cn('size-14', className)}>
      <defs>
        <clipPath id={half}>
          <rect x='50' y='0' width='50' height='100' />
        </clipPath>
      </defs>
      <polygon points={PLATE} className='fill-secondary' />
      <polygon points={BADGE} className='fill-background' />
      <polygon points={BADGE} clipPath={`url(#${half})`} className='fill-foreground/85' />
      <polygon points={BADGE} strokeWidth={6} strokeLinejoin='round' className='fill-none stroke-ring' />
      <polygon points={CORE} strokeWidth={2.5} strokeLinejoin='round' className='fill-foreground stroke-background' />
    </svg>
  )
}

/** The site's themes, for the laptop's badge: the footer's theme switch. `HowItLearns` provides them from the page. */
export const PlaceThemes = createContext<CMSTheme[] | undefined>(undefined)

export function Laptop({
  className,
  still,
  note = 'inline',
  off = false,
  opens,
  children
}: {
  className?: string
  still: boolean
  /** the line saying how it is started and opened: in the laptop's column, hung below it, outside its height, or none */
  note?: 'inline' | 'below' | 'none'
  /** switched off: an empty screen, until a page turns it on and Mission Control starts on it */
  off?: boolean
  /** which page its show opens on */
  opens?: Opening
  children?: ReactNode
}) {
  const themes = useContext(PlaceThemes)
  const line = 'One command starts it on your laptop. A one-time link opens it.'
  return (
    <div className={cn('relative flex flex-col items-center gap-4', className)}>
      <div className='relative flex min-h-0 w-full flex-1 flex-col items-center'>
        {/* the screen: its top corners cut like a hexagon's, the edge a hairline of the border colour behind it */}
        <div className='min-h-0 w-full flex-1 bg-border p-px [clip-path:polygon(0.75rem_0,calc(100%-0.75rem)_0,100%_0.75rem,100%_100%,0_100%,0_0.75rem)]'>
          <div className='size-full bg-card p-2.5 pb-3 [clip-path:polygon(0.7rem_0,calc(100%-0.7rem)_0,100%_0.7rem,100%_100%,0_100%,0_0.7rem)]'>
            <div className={cn('size-full overflow-hidden rounded-sm', off && 'bg-background')}>
              <Board still={still} off={off} opens={opens} />
            </div>
          </div>
        </div>
        {/* the badge, set across the join of the screen and the base: the site's theme switch, the footer's own */}
        {themes && themes.length > 1 && (
          <div className='absolute bottom-0 left-1/2 z-10 -translate-x-1/2 translate-y-1/3'>
            <ThemeSwitch themes={themes} />
          </div>
        )}
        {/* the base: solid, each end cut as a hexagon's side is: a slant in, a short upright, a slant out */}
        <div className='h-3.5 w-[calc(100%+1.5rem)] bg-secondary [clip-path:polygon(0.375rem_0,calc(100%-0.375rem)_0,100%_30%,100%_70%,calc(100%-0.375rem)_100%,0.375rem_100%,0_70%,0_30%)]' />
        {children}
      </div>
      {note === 'inline' && <Note>{line}</Note>}
      {note === 'below' && <Note className='absolute inset-x-0 top-full mt-6'>{line}</Note>}
    </div>
  )
}

/** A number from 0 to 1 that is the same on the server and in the browser for the same seed. */
function seeded(seed: number) {
  const x = Math.sin(seed * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

/** One drive's activity light: dark, then flickering at its own uneven pace, as a disk does under work. */
function ActivityLight({ seed, still }: { seed: number; still: boolean }) {
  const reduced = useReducedMotion()
  const busy = seeded(seed)
  return (
    <motion.span
      className='size-1 rounded-full bg-success'
      initial={{ opacity: 0.15 }}
      animate={still || reduced ? { opacity: 0.8 } : { opacity: [0.15, 1, 0.2, 0.9, 0.15, 1, 0.15] }}
      transition={{
        duration: 0.35 + busy * 0.5,
        times: [0, 0.1, 0.25, 0.4, 0.55, 0.7, 1],
        repeat: Number.POSITIVE_INFINITY,
        repeatDelay: 0.2 + seeded(seed + 7) * 2.4,
        delay: seeded(seed + 3) * 2,
        ease: 'linear'
      }}
    />
  )
}

/** A server rack, front on: a cabinet of servers, each with a row of drive bays and their activity lights, and a
 * power light, standing on two feet. It stands dark until a page sets `data-on` on it (the line reaching it): then
 * each server's power light comes on, one after another, and its drives start working. */
export function Rack({ className, still = false }: { className?: string; still?: boolean }) {
  return (
    <div data-rack aria-hidden='true' className={cn('group relative flex flex-col items-center', className)}>
      <div className='flex w-full flex-1 flex-col gap-1.5 rounded-lg border border-border bg-card p-2.5'>
        {[0, 1, 2, 3, 4].map((unit) => (
          <div
            key={unit}
            className='flex flex-1 items-center gap-2 rounded-sm border border-border/60 bg-background px-2'
          >
            <span className='flex h-3/5 min-w-0 flex-1 gap-1'>
              {[0, 1, 2, 3, 4].map((bay) => (
                <span
                  key={bay}
                  className='flex min-w-0 flex-1 items-end justify-end rounded-sm border border-border/70 bg-card p-0.5'
                >
                  <span className='flex opacity-0 transition-opacity duration-300 group-data-on:opacity-100'>
                    <ActivityLight seed={unit * 10 + bay + 1} still={still} />
                  </span>
                </span>
              ))}
            </span>
            <span
              className={cn(
                'size-1.5 flex-none rounded-full bg-muted-foreground/30 transition-colors duration-300 group-data-on:bg-success',
                ['delay-0', 'delay-75', 'delay-150', 'delay-200', 'delay-300', 'delay-500'][unit]
              )}
            />
          </div>
        ))}
        {/* the bottom unit: a solid panel, only the badge on it */}
        <div className='flex flex-1 items-center justify-center rounded-sm border border-border/60 bg-card'>
          <MachineMark className='size-9 sm:size-12' />
        </div>
      </div>
    </div>
  )
}

/** A browser window: its bar with three dots and the team's own address, Mission Control in it. */
export function Browser({
  className,
  still,
  off = false,
  opens
}: {
  className?: string
  still: boolean
  off?: boolean
  opens?: Opening
}) {
  return (
    <div className={cn('flex flex-col overflow-hidden rounded-lg border border-border bg-card', className)}>
      <div className='flex items-center gap-2 border-b border-border px-3 py-2'>
        <span className='flex gap-1'>
          <span className='size-1.5 rounded-full bg-muted-foreground/50' />
          <span className='size-1.5 rounded-full bg-muted-foreground/50' />
          <span className='size-1.5 rounded-full bg-muted-foreground/50' />
        </span>
        <Text as='span' size='xs' family='mono' tone='muted' className='flex-1 truncate text-center'>
          brain.your-team.dev
        </Text>
      </div>
      <div className={cn('min-h-0 flex-1', off && 'bg-background')}>
        <Board still={still} off={off} opens={opens} />
      </div>
    </div>
  )
}

/** Team Brain on a narrow screen: the rack beside the browser, and how it is started and opened under them. */
export function TeamPlace({ className, still }: { className?: string; still: boolean }) {
  return (
    <div className={cn('mx-auto flex w-full flex-col items-center gap-6', className)}>
      {/* the rack and the browser side by side, the same height, as one group */}
      <div className='flex h-64 w-full gap-3 sm:h-90'>
        <Rack still={still} className='h-full w-20 flex-none sm:w-28' />
        <Browser still={still} className='h-full min-w-0 flex-1' />
      </div>
      <Note className='max-w-xl'>
        One person starts it once, on a team server. Everyone opens it through the team's login.
      </Note>
    </div>
  )
}
