'use client'

import { cn, Text } from '@vinaya/ui'
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { HEXAGON_CLIP } from '../hero-spec/hexagon'
import { MACHINE } from '../hero-spec/metal'
import type { HeroTimeline } from './hero-timeline'

/* the factory opening (the homepage's default, hero-timeline.ts FACTORY_TIMELINE). What its hexagon's
   display says, step by step, as plain markup (the words round it are FactoryCopy.tsx's). The hexagon itself stands in the hero's own scene (factory-hexagon.js); the opening's
   (factory-scene.js) lays the display on the glass and only moves and fades what is marked `data-f`, so the moving is
   transforms and opacity alone.

   The display is a hexagon with a point at the top, drawn at one size, 298 by 344, and the scene places it. What it says
   is set about its middle, clear of its slanted sides. Every colour is the theme's. */

/** The hero's own scene and its clock, led by this opening until it is let go (hero-scene.js `led`). */
export interface LedScene {
  drive: (seconds: number) => void
  draw: () => void
  release: (now: number) => void
  [part: string]: unknown
}

const { w: W, h: H } = MACHINE.screen
/** how many times larger than it is seen the display is laid out; the scene brings it down by as much */
const FINE = 3

/* ── the display's colours. It is lit glass in both schemes, so its ink is the light one of each ── */
const INK = 'text-card dark:text-foreground'
const FIRE =
  'text-[color-mix(in_oklab,var(--ring)_66%,var(--card))] dark:text-[color-mix(in_oklab,var(--ring)_66%,var(--foreground))]'
const GREEN =
  'text-[color-mix(in_oklab,var(--success)_52%,var(--card))] dark:text-[color-mix(in_oklab,var(--success)_66%,var(--foreground))]'
/** The colour the product gives a merged change everywhere (`ActivityGlyph`), a step brighter on the glass. */
const MERGED =
  'text-[color-mix(in_oklab,var(--chart-5)_58%,var(--card))] dark:text-[color-mix(in_oklab,var(--chart-5)_86%,var(--foreground))]'
/** The light the letters throw round themselves on the glass. */
const LIT = '0 0 8px color-mix(in oklab, currentColor 34%, transparent)'

const at = (left: number, top: number, width: number, height: number) => ({ left, top, width, height })

/** What is written, drawn or grown from one side: a window that slides over what stands still under it. */
function Wipe({
  name,
  className,
  style,
  length,
  offset,
  children
}: {
  name: string
  className?: string
  style?: CSSProperties
  /** for a line that is typed: how many letters it has, and how many steps in it starts */
  length?: number
  offset?: number
  children: ReactNode
}) {
  return (
    <div
      data-f={name}
      data-length={length}
      data-at={offset}
      className={cn('absolute overflow-hidden will-change-transform', className)}
      style={style}
    >
      <div data-f={`${name}In`} className='relative size-full will-change-transform'>
        {children}
      </div>
    </div>
  )
}

const face = (i: number) => ({ 'data-f': `face${i}`, className: 'invisible absolute inset-0 opacity-0' })
/** The small line over what the display shows, saying what that is. */
const Label = ({ top, className, children }: { top: number; className?: string; children: ReactNode }) => (
  <Text
    as='span'
    family='mono'
    className={cn('absolute inset-x-0 text-center text-current', className)}
    style={{ top, fontSize: 12.6, lineHeight: '16px' }}
  >
    {children}
  </Text>
)

/* ── define, and propose: one page, twice ── */
interface PageWords {
  title: string
  kind: string
  body: readonly (readonly string[])[]
}
const SPECIFICATION: PageWords = {
  title: 'Causeway 1.0',
  kind: 'Product specification',
  body: [
    ['One payments platform for', 'every market we sell in.'],
    ['Done when fourteen countries', 'pay out through it.']
  ]
}
const PROPOSAL: PageWords = {
  title: 'Causeway 1.1',
  kind: 'Proposal',
  body: [
    ['A failed payout tries again', 'on its own, three times.'],
    ['Learned from 1.0: a bank times', 'out and nobody is told.']
  ]
}

/** The band across the display the page is written in. */
const SHEET = { top: 88, height: 184 }

function Page({ name, words }: { name: string; words: PageWords }) {
  const row = (text: string, top: number, size: number, line: number, className?: string) => (
    <Text
      key={text}
      as='span'
      className={cn('absolute inset-x-0 whitespace-pre text-center text-current', className)}
      style={{ top, fontSize: size, lineHeight: `${line}px` }}
    >
      {text}
    </Text>
  )
  return (
    <>
      <Wipe name={name} style={at(0, SHEET.top, W, SHEET.height)}>
        <Label top={6} className={FIRE}>
          {words.kind}
        </Label>
        {row(words.title, 24, 37, 44, 'font-medium tracking-tight')}
        {words.body.map((lines, i) => lines.map((text, k) => row(text, 81 + i * 51 + k * 21, 15.5, 21, 'opacity-90')))}
      </Wipe>
      {/* where it has got to, as it forms: a line of light, and what it throws on the glass over it */}
      <div
        data-f={`${name}Edge`}
        data-tall={SHEET.height}
        className={cn('absolute inset-x-0 h-0 opacity-0 will-change-transform', FIRE)}
        style={{ top: SHEET.top }}
      >
        <div className='absolute inset-x-0 bottom-0 h-11 bg-linear-to-t from-ring/20 to-transparent' />
        <div
          className='absolute inset-x-0 h-px bg-linear-to-r from-transparent via-current to-transparent'
          style={{ boxShadow: '0 0 12px color-mix(in oklab, currentColor 55%, transparent)' }}
        />
      </div>
    </>
  )
}

/* ── build ── */
const CODE: readonly { indent: number; text: string; added?: boolean }[] = [
  { indent: 0, text: 'async function payout(o) {' },
  { indent: 1, text: 'const r = route(o.country)', added: true },
  { indent: 1, text: 'await reserve(r, o.amount)', added: true },
  { indent: 1, text: 'await notify(o.owner)' },
  { indent: 1, text: 'return settle(r)' },
  { indent: 0, text: '}' }
]
const ROW = 21
const INDENT = 2
/** Geist Mono's letters are this wide, in their size. */
const MONO = 0.6

function Build({ compact }: { compact: boolean }) {
  const size = compact ? 13.6 : 13
  const ch = size * MONO
  const start = 2 * ch
  /* the whole block, its signs included, about the middle */
  const wide = start + Math.max(...CODE.map(({ indent, text }) => indent * INDENT + text.length)) * ch
  return (
    <div {...face(1)} data-length={CODE.reduce((n, { text }) => n + text.length, 0)}>
      <Label top={72} className='opacity-60'>
        payouts.ts
      </Label>
      <div className='absolute' style={at((W - wide) / 2, 100, wide, ROW * CODE.length)}>
        {CODE.map(({ indent, text, added }, i) => (
          <Wipe
            key={text}
            name={`code${i}`}
            length={text.length}
            offset={indent}
            className={added ? GREEN : undefined}
            style={at(start + indent * INDENT * ch, i * ROW, text.length * ch, ROW)}
          >
            <Text
              as='span'
              family='mono'
              className='absolute inset-0 whitespace-pre text-current'
              style={{ fontSize: size, lineHeight: `${ROW}px` }}
            >
              {text}
            </Text>
          </Wipe>
        ))}
        {CODE.map(({ text, added }, i) =>
          added ? (
            <div
              key={text}
              data-f={`plus${i}`}
              className={cn('absolute opacity-0', GREEN)}
              style={at(0, i * ROW, ch, ROW)}
            >
              <Text
                as='span'
                family='mono'
                className='absolute text-current'
                style={{ fontSize: size, lineHeight: `${ROW}px` }}
              >
                +
              </Text>
            </div>
          ) : null
        )}
        <div
          data-f='caret'
          data-ch={ch}
          data-row={ROW}
          data-lead={INDENT}
          className={cn('absolute bg-current will-change-transform', FIRE)}
          style={{ ...at(start + 2, 4, 7, 13), boxShadow: LIT }}
        />
      </div>
      <Text
        as='span'
        family='mono'
        data-f='review'
        className='absolute inset-x-0 whitespace-pre text-center text-current opacity-0'
        style={{ top: 244, fontSize: size, lineHeight: '18px' }}
      >
        <span className='opacity-55'>review</span>
        {'  round 2  '}
        <span data-f='approved' className={cn('opacity-0', GREEN)}>
          approved
        </span>
      </Text>
    </div>
  )
}

/* ── merge: the branch leaves main on the left, passes its checks, and comes back on the right ── */
const BRANCH = { from: 45, down: 87, up: 211, to: 253, main: 124, side: 180, checks: [97, 149, 201] } as const
const PATH = `M${BRANCH.from} ${BRANCH.main}C71 ${BRANCH.main} 61 ${BRANCH.side} ${BRANCH.down} ${BRANCH.side}H${BRANCH.up}C237 ${BRANCH.side} 227 ${BRANCH.main} ${BRANCH.to} ${BRANCH.main}`
const CHECKS = ['types', 'tests', 'review']

const drawing = { viewBox: `0 0 ${W} ${H}`, width: W, height: H, fill: 'none', 'aria-hidden': true } as const
const tick = (x: number, y: number, k: number) => (
  <path
    d={`M${x - 3.1 * k} ${y + 0.2 * k}l${2.2 * k} ${2.3 * k}l${4.2 * k} ${-4.7 * k}`}
    stroke='currentColor'
    strokeWidth='1.8'
    strokeLinecap='round'
    strokeLinejoin='round'
  />
)

function Merge() {
  const line = (
    <svg {...drawing} aria-hidden='true' className='absolute inset-0'>
      <path d={PATH} stroke='currentColor' strokeWidth='7' opacity='.16' />
      <path d={PATH} stroke='currentColor' strokeWidth='2.3' />
    </svg>
  )
  const label = 'absolute -translate-x-1/2 whitespace-pre text-current'
  const small = { fontSize: 12, lineHeight: '15px' }
  const foot = 'absolute inset-x-0 text-center whitespace-pre text-current'
  const footed = { top: 238, fontSize: 13, lineHeight: '18px' }
  return (
    <div {...face(2)}>
      <Label top={72} className='opacity-60'>
        pull request
      </Label>
      <svg {...drawing} aria-hidden='true' className='absolute inset-0 opacity-12'>
        <path d={PATH} stroke='currentColor' strokeWidth='1.2' strokeDasharray='1.5 4' />
      </svg>
      <Wipe name='main' style={at(0, 0, W, H)}>
        <svg {...drawing} aria-hidden='true' className='absolute inset-0 opacity-85'>
          <path d={`M0 ${BRANCH.main}H${W}`} stroke='currentColor' strokeWidth='1.8' />
        </svg>
        <Text
          as='span'
          family='mono'
          className={cn(label, 'opacity-65')}
          style={{ ...small, left: BRANCH.from, top: BRANCH.main - 27 }}
        >
          main
        </Text>
      </Wipe>
      <Wipe name='grown' className={FIRE} style={at(0, 0, W, H)}>
        {line}
      </Wipe>
      <div data-f='merged' className={cn('absolute inset-0 opacity-0', MERGED)}>
        {line}
      </div>
      {/* where it left main, then each check on its way: waiting, then passed */}
      <svg {...drawing} aria-hidden='true' className='absolute inset-0 overflow-visible'>
        <circle
          cx={BRANCH.from}
          cy={BRANCH.main}
          r='4.6'
          strokeWidth='1.8'
          stroke='currentColor'
          className='fill-foreground dark:fill-secondary'
        />
        {BRANCH.checks.map((x) => (
          <circle
            key={x}
            cx={x}
            cy={BRANCH.side}
            r='10.5'
            strokeWidth='1.5'
            stroke='currentColor'
            strokeOpacity='.22'
            className='fill-foreground dark:fill-secondary'
          />
        ))}
      </svg>
      {CHECKS.map((name, i) => {
        const x = BRANCH.checks[i] ?? 0
        return (
          <div key={name}>
            <Text
              as='span'
              family='mono'
              className={cn(label, 'opacity-40')}
              style={{ ...small, left: x, top: BRANCH.side + 17 }}
            >
              {name}
            </Text>
            <div data-f={`check${i}`} className={cn('absolute inset-0 opacity-0', GREEN)}>
              <svg {...drawing} aria-hidden='true' className='absolute inset-0'>
                <circle
                  cx={x}
                  cy={BRANCH.side}
                  r='10.5'
                  strokeWidth='1.5'
                  stroke='currentColor'
                  strokeOpacity='.7'
                  fill='currentColor'
                  fillOpacity='.14'
                />
                {tick(x, BRANCH.side, 1.35)}
              </svg>
              <Text as='span' family='mono' className={label} style={{ ...small, left: x, top: BRANCH.side + 17 }}>
                {name}
              </Text>
            </div>
          </div>
        )
      })}
      {/* where the branch has got to */}
      <div data-f='head' className={cn('absolute top-0 left-0 opacity-0 will-change-transform', FIRE)}>
        <div className='absolute -inset-2.5 rounded-full bg-radial from-ring/70 to-transparent to-70%' />
        <div className='absolute -inset-1 rounded-full bg-current' />
      </div>
      <div data-f='mergedMark' className={cn('absolute inset-0 opacity-0', MERGED)}>
        <div
          className='absolute bg-radial from-current/60 to-transparent to-70%'
          style={at(BRANCH.to - 26, BRANCH.main - 26, 52, 52)}
        />
        <MergedMark />
      </div>
      <div className='absolute inset-0'>
        <div data-f='mergedWords' className={cn(foot, 'opacity-0')} style={footed}>
          <Text as='span' family='mono' className='text-current' style={{ fontSize: 'inherit', lineHeight: 'inherit' }}>
            {'merged into main  '}
            <span className={MERGED}>a41f9c2</span>
          </Text>
        </div>
        {[0, 1, 2, 3].map((n) => (
          <div key={n} data-f={`passed${n}`} className={cn(foot, 'opacity-0')} style={footed}>
            <Text
              as='span'
              family='mono'
              className='text-current'
              style={{ fontSize: 'inherit', lineHeight: 'inherit' }}
            >
              <span className='opacity-55'>{'checks  '}</span>
              <span className={n > 0 ? GREEN : 'opacity-55'}>{n > 0 ? `${n} of 3 passed` : 'running'}</span>
            </Text>
          </div>
        ))}
      </div>
    </div>
  )
}

/** The mark main carries once the branch is back: over its line, in the merged colour. */
function MergedMark() {
  return (
    <svg {...drawing} aria-hidden='true' className='absolute inset-0 overflow-visible'>
      <circle cx={BRANCH.to} cy={BRANCH.main} r='13' className='fill-chart-5' />
      <g className={INK}>{tick(BRANCH.to, BRANCH.main, 1.7)}</g>
    </svg>
  )
}

/* ── learn ── */
function Learn({ compact }: { compact: boolean }) {
  return (
    <div {...face(3)}>
      <div data-f='finding' className='absolute inset-0 opacity-0'>
        <Label top={94} className={FIRE}>
          finding
        </Label>
        <div className='absolute inset-x-0 text-center' style={{ top: 120 }}>
          {['A bank times out and', 'the payout stops.', 'Nobody is told.'].map((text) => (
            <Text
              key={text}
              as='p'
              family='mono'
              className='m-0 whitespace-pre text-current'
              style={{ fontSize: compact ? 17.5 : 17, lineHeight: '27px' }}
            >
              {text}
            </Text>
          ))}
        </div>
      </div>
      <div className='absolute inset-x-0 flex items-center justify-center gap-1.5' style={{ top: 221 }}>
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            data-f={`seen${i}`}
            className={cn('size-1.5 rounded-full bg-current opacity-0', FIRE)}
            style={{ boxShadow: LIT }}
          />
        ))}
        <Text
          as='span'
          family='mono'
          data-f='seen'
          className='ml-1 text-current opacity-0'
          style={{ fontSize: 13, lineHeight: '18px' }}
        >
          seen in 3 runs
        </Text>
      </div>
    </div>
  )
}

/** Whether the screen is a phone's: the display is then small, so what it says is set a little larger. */
function useCompact() {
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 639px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 639px)')
    const on = () => setCompact(query.matches)
    query.addEventListener('change', on)
    return () => query.removeEventListener('change', on)
  }, [])
  return compact
}

/** The factory opening's display, over the hero's own scene. It is mounted in the browser only, once the
 * address has asked for it. */
export function FactoryOpening({
  hero,
  scene,
  timeline,
  onFirstFrame
}: {
  /** the hero's own canvas, unseen until this gives way to it */
  hero: RefObject<HTMLCanvasElement | null>
  scene: Promise<LedScene>
  timeline: HeroTimeline
  onFirstFrame: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const compact = useCompact()

  useEffect(() => {
    let gone = false
    let opening: { dispose: () => void } | undefined
    Promise.all([import('./factory-scene'), scene]).then(([{ mountFactoryScene }, led]) => {
      if (gone || !hero.current || !root.current || !stage.current) return
      opening = mountFactoryScene({
        heroCanvas: hero.current,
        root: root.current,
        stage: stage.current,
        branch: BRANCH,
        fine: FINE,
        led,
        timeline,
        onFirstFrame
      })
    })
    return () => {
      gone = true
      opening?.dispose()
    }
  }, [hero, scene, timeline, onFirstFrame])

  return (
    <div ref={root} aria-hidden data-factory className='pointer-events-none absolute inset-0 z-1 select-none'>
      <div
        ref={stage}
        data-factory-stage
        className={cn('invisible absolute top-0 left-0 origin-top-left', INK)}
        style={{ width: W * FINE, height: H * FINE, clipPath: HEXAGON_CLIP }}
      >
        {/* laid out larger than it is seen, and brought down on the glass, so its letters stay sharp in perspective */}
        <div
          className='relative origin-top-left'
          style={{ width: W, height: H, transform: `scale(${FINE})`, textShadow: LIT }}
        >
          <div {...face(0)}>
            <Page name='pageA' words={SPECIFICATION} />
          </div>
          <Build compact={compact} />
          <Merge />
          <Learn compact={compact} />
          <div {...face(4)}>
            <Page name='pageB' words={PROPOSAL} />
          </div>
        </div>
      </div>
    </div>
  )
}
