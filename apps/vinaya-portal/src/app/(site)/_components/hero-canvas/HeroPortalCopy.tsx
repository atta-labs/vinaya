'use client'

import { useEffect, useRef } from 'react'
import { ArrowDown } from 'lucide-react'
import { Button, clamp01, Heading, TerminalCommand, Text } from '@vinaya/ui'
import { BrandIcon } from '@/process/components/BrandIcon'
import { ButtonLink } from '../landing/ButtonLink'
import { DOCS_NAV } from '../../docs/_lib/portal-docs'
import { LetterText } from './LetterText'
import { type HeroTimeline, heroOpening, LANDING_TIMELINE, opensAtOnce } from './hero-timeline'
import { LOOP_PATH } from './loop-glyph'

/* The portal test's words over the scene (the hero's `portal` option). The name, big, at the bottom left: its letters
   come in one by one in a random order, each flickering up out of nothing, from the moment the shock wave leaves the
   harness (hero-scene.js marks it on the viewport, `data-hero-wave`). The words ride the page: as it scrolls they move
   up with it and out at the top, and the line of what Vinaya does follows from below, each of its lines lighting as it
   comes up into view, gone before the ring above the harness becomes Vinaya's mark. Once the mark is whole (the
   viewport's `data-hero-at-ring`), the title comes up above it, its letters flickering in.
   The top bar slides away while the page scrolls down and comes back as soon as it scrolls up, and shows its logo and
   its menus: no colour-scheme switch. */

const NAME = ['Vinaya', 'Development intelligence']
/* the line after the name, word by word (each word lights as it comes up); "loop" draws its o's as the infinity */
const LINE = 'One governed loop for your agents to plan, build, review, and improve'.split(' ')
/* the title under the mark */
const TITLE = ['The engineering harness', 'for software teams']
/* the same words as one plain line under the name, on a timeline that asks for it (`nameSub`) */
const NAME_SUB = TITLE.join(' ')
/* the install command, on a timeline that shows it on the first screen (`firstScreen`) */
const INSTALL = 'npx @attalabs/vinaya quickstart'
/* what Vinaya does, in one line, shown with the install command */
const PITCH = 'Agents build, review and merge. You approve the plan.'
/* where the words sit: the title centred over the mark, the name at the bottom left; on one screen the title is at
   the bottom left and the name centred under the top bar, over the mark */
const NAME_OVER_MARK = 'absolute inset-x-0 top-[clamp(4.5rem,11vh,7rem)] flex flex-col items-center px-4 text-center'
const TITLE_OVER_MARK = 'absolute inset-x-0 top-[clamp(6rem,21vh,13rem)] flex justify-center px-4 text-center'
/* the way on, centred under the mark, level with the title at the bottom left */
const SEE_MORE =
  'pointer-events-none absolute inset-x-0 bottom-[clamp(2rem,8vh,5rem)] flex justify-center px-4 max-md:hidden'
/* the first part of the page after the hero: the hero's own section, then the page's first section */
const seeMore = () =>
  document.getElementById('hero')?.nextElementSibling?.querySelector('section')?.scrollIntoView({ behavior: 'smooth' })
/* on a phone the words sit centred at the bottom, and the way on is left out: the command takes its place */
const NAME_BOTTOM_LEFT =
  'absolute bottom-[clamp(2rem,8vh,5rem)] left-[clamp(1rem,5vw,5rem)] max-md:inset-x-0 max-md:flex max-md:flex-col max-md:items-center max-md:px-4 max-md:text-center'

/* the name's letters: each starts within LETTER_SPREAD of the wave and takes LETTER_IN to come in, flickering at
   LETTER_FLICKER while it does (seconds, per second) */
const LETTER_SPREAD = 1.6
const LETTER_IN = 0.7
const LETTER_FLICKER = 11
/* on one screen the words are read before the scene plays: their letters all land within the first second, and the
   install command and the ways on fade in under them as the last letters settle (seconds from the page's start) */
const FIRST_SPREAD = 0.45
const FIRST_IN = 0.4
const INSTALL_AT = 0.55
/* where the hero sends a visitor: the code, then the docs */
export const GITHUB = 'https://github.com/atta-labs/vinaya'
export const DOCS_HOME = DOCS_NAV.find((group) => group.id === 'start')?.href ?? '/docs'
/* a line lights over this share of the viewport's height as it rises from the bottom */
const LINE_LIGHT = 0.3

/* The top bar, found afresh each frame (its own component may re-render or remount): slid away by an inline
   transform, which no re-render of the bar overwrites since the bar sets no style of its own. It slides away while
   the page scrolls down and back as it scrolls up, and stays while the mark's title is up. Over the hero it shows its
   logo (the link home) and the menus, both still from the first frame; once the page is past the hero its
   colour-scheme switch paints in, in its place, so nothing moves.
   What shows is CSS (hero-core.css), keyed on this copy's server-rendered `data-portal-bar`, so the hidden part
   is hidden from the first paint and on any node the bar mounts later; the loop only flips the key. */
const BAR = '[data-bare]'
const BAR_LATER = 'button[aria-label="Dark mode"]'
const BAR_SLIDE = 'transform 600ms ease-out'

/* "loop" with its two o's drawn as the hero's infinity (loop-glyph.js; styled in hero-core.css) */
function LoopWord({ tail }: { tail: string }) {
  const packet = (len: number, cls: string) => (
    <path
      className={`hero-loop-packet ${cls}`}
      d={LOOP_PATH}
      pathLength={100}
      strokeDasharray={`${len} ${100 / 3 - len}`}
    />
  )
  return (
    <>
      l
      <svg className='hero-loop' viewBox='0 0 100 40' role='img' aria-label='oo' focusable='false'>
        <defs>
          <linearGradient id='hero-loop-ink' x1='0' x2='1' y1='0' y2='0'>
            <stop offset='0' stopColor='var(--warning)' />
            <stop offset='0.5' stopColor='var(--destructive)' />
            <stop offset='1' stopColor='var(--success)' />
          </linearGradient>
        </defs>
        {[-1.4, 0, 1.4].map((dy) => (
          <path key={dy} className='hero-loop-base' d={LOOP_PATH} transform={`translate(0 ${dy})`} pathLength={100} />
        ))}
        {packet(20, 'hero-loop-tail')}
        {packet(11, 'hero-loop-mid')}
        {packet(5, 'hero-loop-head')}
      </svg>
      {`p${tail}`}
    </>
  )
}

/** Writes a data attribute only when its value changes: a write every frame makes the browser restyle the page. */
function setData(el: HTMLElement, key: string, value: string) {
  if (el.dataset[key] !== value) el.dataset[key] = value
}

export function HeroPortalCopy({
  timeline = LANDING_TIMELINE,
  words: worded = true
}: {
  timeline?: HeroTimeline
  /** without them this only runs the top bar over the hero, whose words are then another's (FactoryCopy.tsx) */
  words?: boolean
}) {
  const firstScreen = timeline.firstScreen
  /* on one screen the title of what Vinaya is stands at the bottom left from the first moment, and the name comes
     with the mark, over it */
  const opening = firstScreen ? TITLE : NAME
  /* the page's own render, before any script: on the homepage the words and buttons are there from the first paint */
  const atFirst = opensAtOnce(timeline)
  const letterClass = atFirst ? 'inline-block whitespace-pre' : 'inline-block whitespace-pre opacity-0'
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const ringRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLDivElement>(null)
  const installRef = useRef<HTMLDivElement>(null)
  const seeMoreRef = useRef<HTMLDivElement>(null)
  const letterRefs = useRef<(HTMLSpanElement | null)[]>([])
  const lineRefs = useRef<(HTMLSpanElement | null)[]>([])

  useEffect(() => {
    const root = rootRef.current
    const track = root?.closest<HTMLElement>('[data-hero-track]')
    const viewport = root?.closest<HTMLElement>('[data-hero-viewport]')
    if (!root || !track || !viewport) return
    /* each letter's own start (after the wave) and flicker phase, drawn once per visit */
    const spread = firstScreen ? FIRST_SPREAD : LETTER_SPREAD
    const letterIn = firstScreen ? FIRST_IN : LETTER_IN
    /* under reduced motion the words are simply there */
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    /* the homepage's openings that stand assembled (the factory one, retract): the words and buttons are simply there from the
       first frame; the build-first one (`?opening=original`) brings them in with its wave */
    const atOnce = reduced || heroOpening(timeline).openingAtOnce === true
    if (installRef.current) {
      if (atOnce && !reduced) installRef.current.dataset.opening = 'at-once'
      else delete installRef.current.dataset.opening
    }
    const letters = letterRefs.current.map(() => ({ at: Math.random() * spread, phase: Math.random() * 10 }))
    let waveAt = -1
    let last = 0
    let hidden = false
    let raf = 0
    /* past the hero its words are off screen: drawn once more on the way out, then left alone until it is back */
    let left = false
    const frame = () => {
      raf = requestAnimationFrame(frame)
      const now = performance.now() / 1000
      const rect = track.getBoundingClientRect()
      const span = rect.height - window.innerHeight
      const scrolled = Math.max(0, Math.min(span, -rect.top))
      const p = span > 0 ? scrolled / span : 0
      const atRing = viewport.dataset.heroAtRing === 'on'
      const away = rect.bottom <= 0
      if (!away || !left) words(now, scrolled)
      left = away
      /* a hero one screen tall has no track to finish: it is past once it has scrolled out */
      slideBar(-rect.top, span > 0 ? p >= 0.999 : -rect.top >= rect.height - 1, atRing)
    }
    const words = (now: number, scrolled: number) => {
      /* the words ride the page */
      if (scrollRef.current) scrollRef.current.style.transform = `translateY(${(-scrolled).toFixed(1)}px)`
      /* on one screen the name over the mark rides the page too, so it leaves with the rest while the scene stays */
      if (firstScreen && ringRef.current) ringRef.current.style.transform = `translateY(${(-scrolled).toFixed(1)}px)`
      /* the way on is gone within the first tenth of a screen of scroll, before it can ride up over the mark */
      if (seeMoreRef.current) {
        const away = clamp01(scrolled / (window.innerHeight * 0.1))
        seeMoreRef.current.style.opacity = (1 - away).toFixed(3)
        if (seeMoreRef.current.inert !== away >= 1) seeMoreRef.current.inert = away >= 1
      }
      /* the name and the way in step aside while the dive the Discover button asked for plays */
      const diving = viewport.dataset.heroDiscover === 'on'
      root.style.opacity = diving ? '0' : '1'
      if (root.inert !== diving) root.inert = diving
      /* the title comes in while the mark's last particles land (the viewport's `data-hero-title`, hero-scene.js), so
         it is there as the hexagon closes; its letters play each time, and are ready to play again once it is gone */
      const titled = viewport.dataset.heroTitle === 'on'
      if (ringRef.current) setData(ringRef.current, 'on', titled ? 'on' : 'off')
      /* on one screen the title stays from the first moment, and the install command joins it as its letters land */
      if (installRef.current) {
        const shown = atOnce || (waveAt >= 0 && now - waveAt >= INSTALL_AT)
        setData(installRef.current, 'on', shown ? 'on' : 'off')
        if (installRef.current.inert !== !shown) installRef.current.inert = !shown
      }
      const title = titleRef.current
      if (title && titled !== 'play' in title.dataset) {
        if (titled) title.dataset.play = ''
        else delete title.dataset.play
      }
      /* the name's letters, from the wave on */
      /* on one screen the words do not wait for the wave: they start with the page */
      if (waveAt < 0 && (firstScreen || viewport.dataset.heroWave === 'on')) waveAt = now
      letterRefs.current.forEach((el, i) => {
        const l = letters[i]
        if (!el || !l) return
        const a = atOnce ? 1 : waveAt < 0 ? 0 : clamp01((now - waveAt - l.at) / letterIn)
        const flicker = a < 1 ? (Math.sin((now + l.phase) * LETTER_FLICKER * 6.283) > -0.2 ? 1 : 0.35) : 1
        el.style.opacity = (a * a * flicker).toFixed(3)
      })
      /* the line's words, as each comes up into view */
      const h = window.innerHeight
      for (const el of lineRefs.current) {
        if (!el) continue
        const top = el.getBoundingClientRect().top
        el.style.opacity = clamp01((h * 0.95 - top) / (h * LINE_LIGHT)).toFixed(3)
      }
    }
    const slideBar = (pos: number, past: boolean, atRing: boolean) => {
      /* the bar: away while scrolling down, back the moment the scroll turns up, and back with the mark's title */
      const bar = document.querySelector<HTMLElement>(BAR)
      if (bar) {
        if (bar.style.transition !== BAR_SLIDE) bar.style.transition = BAR_SLIDE
        if (pos > last + 0.5 && pos > 4) hidden = true
        else if (pos < last - 0.5 || pos <= 4) hidden = false
        if (atRing) hidden = false
        const slid = hidden ? 'translateY(-100%)' : ''
        if (bar.style.transform !== slid) bar.style.transform = slid
        setData(root, 'portalBar', past ? 'past' : 'hold')
        // written only when it changes: setting `inert` every frame makes the browser redo its work for the whole bar
        for (const el of bar.querySelectorAll<HTMLElement>(BAR_LATER)) if (el.inert !== !past) el.inert = !past
      }
      last = pos
    }
    frame()
    return () => {
      cancelAnimationFrame(raf)
      const bar = document.querySelector<HTMLElement>(BAR)
      if (bar) {
        bar.style.transform = ''
        bar.style.transition = ''
        for (const el of bar.querySelectorAll<HTMLElement>(BAR_LATER)) el.inert = false
      }
    }
  }, [firstScreen, timeline])

  if (!worded) return <div ref={rootRef} data-portal-bar='hold' hidden />

  let k = 0
  let n = 0
  return (
    <div
      ref={rootRef}
      data-portal-bar='hold'
      className='pointer-events-none absolute inset-0 z-2 overflow-hidden transition-opacity duration-500'
    >
      {/* as the mark closes (the viewport's `data-hero-title`, hero-scene.js): the title above it (the view aims
          above the ring, so the mark sits low, the energy rising into it in clear view) */}
      {timeline.title ? (
        <div
          ref={ringRef}
          data-on='off'
          className='invisible absolute inset-0 z-1 opacity-0 transition-[opacity,visibility] duration-600 ease-out data-[on=on]:visible data-[on=on]:opacity-100'
        >
          <div ref={titleRef} className={firstScreen ? NAME_OVER_MARK : TITLE_OVER_MARK}>
            {firstScreen ? (
              <>
                <Heading
                  level={2}
                  variant='display'
                  weight='medium'
                  family='sans'
                  tone='foreground'
                  leading='none'
                  className='m-0'
                >
                  <LetterText text={NAME[0] ?? ''} mode='flicker' spread={0.9} />
                </Heading>
                <Heading level={3} variant='title' weight='normal' family='sans' tone='muted' className='m-0 mt-3'>
                  <LetterText text={NAME[1] ?? ''} mode='flicker' delay={0.25} spread={0.9} />
                </Heading>
              </>
            ) : (
              <Heading
                level={2}
                variant='page'
                weight='normal'
                family='sans'
                tone='foreground'
                leading='none'
                className='m-0'
              >
                {TITLE.map((line, li) => (
                  <span key={line} className='block'>
                    <LetterText text={line} mode='flicker' delay={li * 0.25} spread={0.9} />
                  </span>
                ))}
              </Heading>
            )}
          </div>
          {firstScreen ? (
            <div ref={seeMoreRef} className={SEE_MORE}>
              <Button variant='subtle' size='lg' className='pointer-events-auto' onClick={seeMore}>
                See more
                <ArrowDown />
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <div ref={scrollRef} className='absolute inset-x-0 top-0'>
        {/* the first screen: the name at its bottom left */}
        <div className='relative h-dvh'>
          <div data-hero-words className={NAME_BOTTOM_LEFT}>
            {/* on one screen the title stands a step down from the start, toward its own corner, clear of the mark,
                so the name that later arrives over the mark is the largest words on screen and nothing resizes while
                it is read; on a phone it keeps its full size, the narrow column already holds it small */}
            <div
              className={firstScreen ? 'origin-bottom-left scale-75 max-md:origin-bottom max-md:scale-100' : undefined}
            >
              <Heading
                level={1}
                variant='page'
                weight='medium'
                family='sans'
                tone='foreground'
                leading='none'
                className='m-0'
              >
                {opening.map((line, li) => (
                  <span key={line} className={li === 0 ? 'block' : 'block text-muted-foreground'}>
                    {/* each word kept whole, so a narrow screen breaks the line between words, never inside one */}
                    {line.split(/( )/).map((word, wi) => (
                      <span
                        key={`${wi}-${word}`}
                        className={word === ' ' ? undefined : 'inline-block whitespace-nowrap'}
                      >
                        {Array.from(word).map((ch) => {
                          const i = k++
                          return (
                            <span
                              key={i}
                              ref={(el) => {
                                letterRefs.current[i] = el
                              }}
                              className={letterClass}
                            >
                              {ch}
                            </span>
                          )
                        })}
                      </span>
                    ))}
                  </span>
                ))}
              </Heading>
            </div>
            {timeline.nameSub ? (
              <Text variant='lead' family='sans' tone='muted' className='m-0 mt-4'>
                {Array.from(NAME_SUB).map((ch) => {
                  const i = k++
                  return (
                    <span
                      key={i}
                      ref={(el) => {
                        letterRefs.current[i] = el
                      }}
                      className={letterClass}
                    >
                      {ch}
                    </span>
                  )
                })}
              </Text>
            ) : null}
            {firstScreen ? (
              /* it holds its room from the first frame, so the title never moves; it fades in where it stands, under
                 the title, as the title's last letters land */
              <div
                ref={installRef}
                data-on={atFirst ? 'on' : 'off'}
                data-opening={atFirst ? 'at-once' : undefined}
                className='pointer-events-auto invisible opacity-0 transition-[opacity,visibility] duration-500 ease-out data-[on=on]:visible data-[on=on]:opacity-100 data-[opening=at-once]:transition-none motion-reduce:transition-none'
              >
                <div className='pt-5'>
                  <Text size='lg' tone='foreground' className='m-0 mb-4 max-md:hidden'>
                    {PITCH}
                  </Text>
                  <div className='max-md:hidden'>
                    <TerminalCommand command={INSTALL} size='sm' />
                  </div>
                  <Text size='sm' tone='muted' className='m-0 mt-3 max-md:hidden'>
                    Runs inside Claude Code or Codex, on your own subscription.
                  </Text>
                  <div className='mt-5 flex flex-wrap gap-3 max-md:justify-center'>
                    <ButtonLink href={GITHUB} size='default'>
                      <BrandIcon brand='github' />
                      View on GitHub
                    </ButtonLink>
                    <ButtonLink href={DOCS_HOME} variant='outline' size='default'>
                      Read the docs
                    </ButtonLink>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
        {/* then the line of what Vinaya does, far below the name: it comes up into view as the energy starts to rise from
            main to the ring (about 250vh into the hero's track, hero-scene.js) and has gone by the time the mark forms */}
        <div className={timeline.lineClass}>
          <Heading level={2} variant='page' weight='normal' family='sans' tone='foreground' className='m-0'>
            {LINE.map((word, wi) => {
              const i = n++
              const loop = /^loop(\W*)$/.exec(word)
              return (
                <span key={`${wi}-${word}`}>
                  <span
                    ref={(el) => {
                      lineRefs.current[i] = el
                    }}
                    className='inline-block opacity-0'
                  >
                    {loop ? <LoopWord tail={loop[1] ?? ''} /> : word}
                  </span>{' '}
                </span>
              )
            })}
          </Heading>
        </div>
      </div>
    </div>
  )
}
