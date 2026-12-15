'use client'

import { useEffect, useRef } from 'react'
import { ArrowDown } from 'lucide-react'
import { Button, clamp01, Heading, TerminalCommand, Text } from '@vinaya/ui'
import { ButtonLink } from '../landing/ButtonLink'
import { LetterText } from './LetterText'
import { type HeroTimeline, LANDING_TIMELINE } from './hero-timeline'
import { LOOP_PATH } from './loop-glyph'

/* The portal test's words over the scene (the hero's `portal` option). The name, big, at the bottom left: its letters
   come in one by one in a random order, each flickering up out of nothing, from the moment the shock wave leaves the
   harness (hero-scene.js marks it on the viewport, `data-hero-wave`). The words ride the page: as it scrolls they move
   up with it and out at the top, and the line of what Vinaya does follows from below, each of its lines lighting as it
   comes up into view, gone before the ring above the harness becomes Vinaya's mark. Once the mark is whole (the
   viewport's `data-hero-at-ring`), the title comes up above it, its letters flickering in.
   The top bar slides away while the page scrolls down and comes back as soon as it scrolls up, and shows only the
   menus: no logo, no colour-scheme switch. */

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
const PITCH = 'Agents build. Vinaya runs the checks and independent review. You merge.'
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
/* a line lights over this share of the viewport's height as it rises from the bottom */
const LINE_LIGHT = 0.3

/* The top bar, found afresh each frame (its own component may re-render or remount): slid away by an inline
   transform, which no re-render of the bar overwrites since the bar sets no style of its own. It slides away while
   the page scrolls down and back as it scrolls up, and stays while the mark's title is up. Over the hero it shows only
   the menus; once the page is past the hero, its logo (the link home), and its colour-scheme switch paint in, each in
   its place, so nothing moves.
   What shows is CSS (hero-core.css), keyed on this copy's server-rendered `data-portal-bar`, so the hidden parts
   are hidden from the first paint and on any node the bar mounts later; the loop only flips the key. */
const BAR = '[data-bare]'
const BAR_LATER = 'a[href="/"], button[aria-label="Dark mode"]'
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

export function HeroPortalCopy({ timeline = LANDING_TIMELINE }: { timeline?: HeroTimeline }) {
  const firstScreen = timeline.firstScreen
  /* on one screen the title of what Vinaya is stands at the bottom left from the first moment, and the name comes
     with the mark, over it */
  const opening = firstScreen ? TITLE : NAME
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const ringRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLDivElement>(null)
  const installRef = useRef<HTMLDivElement>(null)
  const shrinkRef = useRef<HTMLDivElement>(null)
  const seeMoreRef = useRef<HTMLDivElement>(null)
  const letterRefs = useRef<(HTMLSpanElement | null)[]>([])
  const lineRefs = useRef<(HTMLSpanElement | null)[]>([])

  useEffect(() => {
    const root = rootRef.current
    const track = root?.closest<HTMLElement>('[data-hero-track]')
    const viewport = root?.closest<HTMLElement>('[data-hero-viewport]')
    if (!root || !track || !viewport) return
    /* each letter's own start (after the wave) and flicker phase, drawn once per visit */
    const letters = letterRefs.current.map(() => ({ at: Math.random() * LETTER_SPREAD, phase: Math.random() * 10 }))
    let waveAt = -1
    let last = 0
    let hidden = false
    let raf = 0
    const frame = () => {
      raf = requestAnimationFrame(frame)
      const now = performance.now() / 1000
      const rect = track.getBoundingClientRect()
      const span = rect.height - window.innerHeight
      const scrolled = Math.max(0, Math.min(span, -rect.top))
      const p = span > 0 ? scrolled / span : 0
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
      const atRing = viewport.dataset.heroAtRing === 'on'
      /* the title comes in while the mark's last particles land (the viewport's `data-hero-title`, hero-scene.js), so
         it is there as the hexagon closes; its letters play each time, and are ready to play again once it is gone */
      const titled = viewport.dataset.heroTitle === 'on'
      if (ringRef.current) setData(ringRef.current, 'on', titled ? 'on' : 'off')
      /* on one screen the title stays from the first moment; the install command joins it as the mark closes */
      if (shrinkRef.current) setData(shrinkRef.current, 'on', firstScreen && titled ? 'on' : 'off')
      if (installRef.current) {
        setData(installRef.current, 'on', titled ? 'on' : 'off')
        if (installRef.current.inert !== !titled) installRef.current.inert = !titled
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
        const a = waveAt < 0 ? 0 : clamp01((now - waveAt - l.at) / LETTER_IN)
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
      /* the bar: away while scrolling down, back the moment the scroll turns up, and back with the mark's title */
      const bar = document.querySelector<HTMLElement>(BAR)
      const pos = -rect.top
      if (bar) {
        if (bar.style.transition !== BAR_SLIDE) bar.style.transition = BAR_SLIDE
        if (pos > last + 0.5 && pos > 4) hidden = true
        else if (pos < last - 0.5 || pos <= 4) hidden = false
        if (atRing) hidden = false
        bar.style.transform = hidden ? 'translateY(-100%)' : ''
        /* a hero one screen tall has no track to finish: it is past once it has scrolled out */
        const past = span > 0 ? p >= 0.999 : pos >= rect.height - 1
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
  }, [firstScreen])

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
          <div className={NAME_BOTTOM_LEFT}>
            {/* on one screen the title steps back as the name arrives over the mark: it shrinks toward its own corner,
                clear of the mark, and leaves the name the largest words on screen */}
            <div
              ref={shrinkRef}
              data-on='off'
              className='origin-bottom-left transition-transform duration-1000 ease-in-out data-[on=on]:scale-[0.55] max-md:origin-bottom'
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
                              className='inline-block whitespace-pre opacity-0'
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
                      className='inline-block whitespace-pre opacity-0'
                    >
                      {ch}
                    </span>
                  )
                })}
              </Text>
            ) : null}
            {firstScreen ? (
              /* closed, it takes no room, so the title sits at the bottom; it opens slowly, lifting the title as the
                 command comes in under it */
              <div
                ref={installRef}
                data-on='off'
                className='pointer-events-auto invisible grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity,visibility] duration-1000 ease-in-out data-[on=on]:visible data-[on=on]:grid-rows-[1fr] data-[on=on]:opacity-100'
              >
                <div className='min-h-0 overflow-hidden'>
                  <div className='pt-6'>
                    <Text size='sm' tone='foreground' className='m-0 mb-3 max-md:hidden'>
                      {PITCH}
                    </Text>
                    <div className='max-md:hidden'>
                      <TerminalCommand command={INSTALL} size='sm' />
                    </div>
                    <Text size='sm' tone='muted' className='m-0 mt-3 max-md:hidden'>
                      Runs inside Claude Code or Codex, on your own subscription.
                    </Text>
                    <div className='mt-4 flex flex-wrap gap-3 max-md:justify-center'>
                      <ButtonLink href='/harness' size='default'>
                        Explore the Harness
                      </ButtonLink>
                      <ButtonLink href='/docs/start/get-started' variant='outline' size='default'>
                        Get started
                      </ButtonLink>
                    </div>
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
