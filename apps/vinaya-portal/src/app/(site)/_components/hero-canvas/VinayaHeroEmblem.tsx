'use client'

import './hero-core.css'

import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { Heading, Text } from '@vinaya/ui'
import { useHeroLockupNodes } from '../hero-lockup-context'
import { HeroArrival } from './HeroArrival'
import { HeroPortalCopy } from './HeroPortalCopy'
import { type HeroTimeline, LANDING_TIMELINE } from './hero-timeline'
import { attachLockupFlip, dockImmediately, resetLockup } from './lockup-flip'

/* Class strings for the letters `hero-scene.js` splits into <i> tags — authored here so
   Tailwind's @source scan (which only reads .ts/.tsx) actually generates them; a class
   string literal inside the .js factory compiles to nothing. */
const LETTER_CLASS = { word: 'inline-block whitespace-nowrap', letter: 'inline-block not-italic' }

/* How far down (rem) the rendered scene sits in the hero, per live feedback that it read
   too close to the wordmark above it. `hero-scene.js` applies it as a camera view offset,
   so the harness's framing stays exactly as authored while the canvas still paints fabric
   edge to edge — including the strip under the transparent top bar. */
const FRAME_SHIFT_REM = 3

/* The scene's chunk (and `three` with it) starts downloading as soon as this module runs on the
   client, not after hydration's effects, so main and the fabric are ready as early as they can be.
   Still a dynamic import, so `three` stays out of the SSR module graph. */
const heroScene = typeof window === 'undefined' ? null : import('./hero-scene')

/* The lockup waits for the scene's first painted frame, so main, the fabric and the wordmark all
   appear in the same frame. If the scene never paints (no WebGL, an unreadable theme), the lockup
   shows anyway after this long. */
const LOCKUP_FALLBACK_MS = 2500
/* the longest the intro holds the page still, should the scene never reach the mark */
const INTRO_LOCK_MAX_MS = 15000

function EmblemInner({
  landingActions,
  portal = false,
  timeline = LANDING_TIMELINE
}: {
  landingActions?: ReactNode
  portal?: boolean
  timeline?: HeroTimeline
}) {
  const isLanding = landingActions !== undefined || portal
  const skyUnder = portal && timeline.skyUnder
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const heroViewportRef = useRef<HTMLDivElement>(null)
  const veilRef = useRef<HTMLDivElement>(null)
  const getLockupNodes = useHeroLockupNodes()
  /* set by the lockup's layout effect, called by the scene's first frame (whichever comes second runs it) */
  const revealLockup = useRef<(() => void) | null>(null)
  const sceneShown = useRef(false)

  // Mounts the hero scene from a dynamic import so `three` stays out of
  // the SSR module graph (the `/life-cycle` precedent). `cancelled` guards the async
  // import racing an unmount; App Router remounts on client navigation and React 18
  // StrictMode double-invokes effects in dev, so `dispose()` is mandatory, not defensive.
  useEffect(() => {
    let cancelled = false
    let scene: { dispose: () => void } | undefined
    const shown = () => {
      sceneShown.current = true
      if (veilRef.current) veilRef.current.dataset.on = 'on'
      revealLockup.current?.()
    }
    const fallback = window.setTimeout(shown, LOCKUP_FALLBACK_MS)
    heroScene?.then(({ mountHeroScene }) => {
      if (cancelled || !canvasRef.current) return
      scene = mountHeroScene({
        canvas: canvasRef.current,
        root: rootRef.current,
        labelClass: LETTER_CLASS,
        frameShiftRem: portal ? timeline.frameShiftRem : FRAME_SHIFT_REM,
        portal,
        timeline,
        onFirstFrame: shown
      })
    })
    return () => {
      cancelled = true
      window.clearTimeout(fallback)
      scene?.dispose()
    }
  }, [portal, timeline])

  /* Over a pinned sky (the timeline's `skyUnder`) the scene does not scroll away: it stays pinned while the page moves
     on and fades out in place, onto the sky, which draws the same points from the scene's own camera (sky-link.js),
     so nothing in the sky moves or ends. Set here, from the page's scroll alone, so it holds from the first moment,
     before the scene has loaded or drawn a frame. */
  useEffect(() => {
    const canvas = canvasRef.current
    const hero = heroViewportRef.current
    const track = hero?.parentElement
    if (!skyUnder || !canvas || !hero || !track) return
    const fade = () => {
      const screen = Math.max(1, hero.clientHeight)
      const pinned = Math.max(0, track.clientHeight / screen - 1)
      const left = -track.getBoundingClientRect().top / screen
      /* EXPERIMENT: not pinned, the scene scrolls away with the page and fades onto the sky over its first 0.8 screen */
      const gone =
        pinned > 0
          ? Math.min(1, Math.max(0, (left - pinned * 0.7) / (pinned * 0.3)))
          : Math.min(1, Math.max(0, left / 0.8))
      canvas.style.opacity = String(1 - gone * gone * (3 - 2 * gone))
    }
    fade()
    document.addEventListener('scroll', fade, { capture: true, passive: true })
    window.addEventListener('resize', fade)
    return () => {
      document.removeEventListener('scroll', fade, { capture: true })
      window.removeEventListener('resize', fade)
      canvas.style.opacity = ''
    }
  }, [skyUnder])

  /* EXPERIMENT: the page does not scroll while the intro plays, from the first frame until the energy has carried the
     camera on its way up to the mark (the viewport's `data-hero-stage` leaving `hero`), so nothing of the page after it ever comes up over a
     scene still building. Only from the top of the page, never with reduced motion, and never for longer than
     INTRO_LOCK_MAX_MS, whatever the scene does. */
  useEffect(() => {
    const hero = heroViewportRef.current
    if (!skyUnder || !hero || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let scroller: HTMLElement | null = hero.parentElement
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    if (!scroller || scroller.scrollTop > 0) return
    const locked = scroller
    locked.style.overflowY = 'hidden'
    const release = () => {
      locked.style.overflowY = ''
      watch.disconnect()
      window.clearTimeout(cap)
    }
    const watch = new MutationObserver(() => {
      const stage = hero.dataset.heroStage
      if (stage === 'rise' || stage === 'ring') release()
    })
    watch.observe(hero, { attributes: true, attributeFilter: ['data-hero-stage'] })
    const cap = window.setTimeout(release, INTRO_LOCK_MAX_MS)
    return release
  }, [skyUnder])

  // The hero renders no wordmark of its own — it only writes a `transform` onto the
  // topbar's real lockup node (the single-lockup rule, stated in `hero-lockup-context.tsx`). `getLockupNodes()` reads a plain
  // mutable object populated by callback refs during commit, so it's already correct by
  // the time this effect runs (no re-render/subscription needed).
  //
  // Statically imported, unlike `hero-scene.js` above: that dynamic import exists to keep
  // `three` out of the SSR module graph, a real cost this tiny DOM/math module doesn't
  // carry. A dynamic import here bought nothing but a load race — the giant, centered
  // hero-scale transform this effect applies only appears once its network+parse round
  // trip resolves, so a slow chunk load left the lockup visibly sitting at its tiny
  // natural topbar position (the "not centered" reports) until it resolved. A static
  // import runs synchronously on mount instead.
  //
  // A LAYOUT effect, not a passive one: `useEffect` runs after the browser has already
  // painted the committed DOM, so on a client navigation to landing (and on every commit
  // where nothing else hides it) the lockup got one painted frame at its small, natural
  // topbar position before this effect moved it — the load flash. `useLayoutEffect` runs
  // after commit but BEFORE paint, and `attachLockupFlip` writes its first frame
  // synchronously before returning (see its header comment), so by the time `opacity` is
  // flipped on, the hero-scale transform is already on the node. That reveal waits for the
  // scene's first painted frame (`revealLockup`), so the wordmark never shows over an empty
  // canvas: main, the fabric and the lockup arrive in the same frame. On a hard
  // reload the SSR'd HTML is painted before any JS runs at all; that window is covered by
  // `HeroLockup.tsx`'s `[[data-bare=true]_&]:opacity-0` (the SSR'd `data-bare` is `'true'`
  // on landing), which is lifted only once the transform exists.
  //
  // The per-letter cascade (`HeroLockup.tsx`'s `Letters`) is revealed in the SAME
  // pass: each letter already carries its own CSS `transitionDelay`, so flipping them
  // all to visible at once is enough to produce the staggered letter-by-letter
  // reveal — no per-letter timing logic needed on this side.
  //
  // Cleanup has to UNDO, not just stop. The lockup nodes live in the persisted
  // `(site)/layout.tsx` topbar and outlive this component, so cancelling the rAF loop
  // leaves the last frame's inline `transform`/`opacity`/`marginTop`/`width` on them — a
  // frozen mid-animation fragment on whichever route was navigated to. `resetLockup`
  // clears every inline write back to the CSS rest state (see its own comment). It runs
  // from this layout effect's cleanup, i.e. synchronously inside the commit that unmounts
  // the hero, before the destination route paints, and before any later commit could
  // re-mount a hero — so a rapid nav away-and-back can't interleave a stale cleanup with
  // a fresh attach. The reduced-motion branch writes the same nodes (`dockImmediately`),
  // so it gets the same cleanup.
  useLayoutEffect(() => {
    const { lockup, word, desc, mark, bar } = getLockupNodes()
    const hero = heroViewportRef.current
    if (!hero || !lockup || !word) return

    const reveal = () => {
      revealLockup.current = null
      lockup.style.opacity = '1'
      for (const el of lockup.querySelectorAll<HTMLElement>('[data-letter]')) {
        el.style.opacity = '1'
        el.style.transform = 'translateY(0)'
      }
    }
    const revealWithScene = () => {
      if (sceneShown.current) reveal()
      else revealLockup.current = reveal
    }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    /* the portal test shows no big wordmark: the lockup sits in the top bar from the start */
    if (reduced || portal) {
      dockImmediately({ lockup, desc, mark, bar })
      revealWithScene()
      return () => {
        revealLockup.current = null
        resetLockup({ lockup, word, desc, mark, bar })
      }
    }
    const stop = attachLockupFlip({ hero, lockup, word, desc, mark, bar })
    revealWithScene()
    return () => {
      revealLockup.current = null
      stop()
      resetLockup({ lockup, word, desc, mark, bar })
    }
  }, [getLockupNodes, portal])

  return (
    <div ref={rootRef} className='relative h-full w-full'>
      {/* the hero's track; on the portal test longer: the scroll also rises to the ring, where Discover dives in (hero-scene.js) */}
      <div data-hero-track className={portal ? timeline.trackClass : 'relative h-[320vh] w-full'}>
        <div
          ref={heroViewportRef}
          data-hero-viewport
          className={`sticky top-0 h-dvh w-full overflow-hidden ${skyUnder ? '' : 'bg-background'}`}
        >
          {/* Covers the whole viewport box from y = 0, so the fabric runs under the
              transparent top bar to the very top edge. The image's downward nudge is
              `FRAME_SHIFT_REM`, applied inside the render, not a translate on this node. */}
          <canvas ref={canvasRef} className='absolute inset-0 z-0 block h-full w-full' />

          {/* a timeline whose harness stands built from the first frame brings it in with one fade: a veil of the
              page's own background over the middle of the scene, lifted once the scene has painted, so the stars
              round it are there from the start */}
          {portal && timeline.instantBuild ? (
            <div
              ref={veilRef}
              data-on='off'
              className='pointer-events-none absolute inset-0 z-1 bg-[radial-gradient(circle_closest-side_at_50%_55%,var(--background)_70%,transparent)] transition-opacity duration-[1800ms] ease-out data-[on=on]:opacity-0'
            />
          ) : null}

          {/* title + sub: hidden at scroll 0, revealed a line at a time */}
          {isLanding ? (
            <div
              data-hero-copy
              className={`pointer-events-none absolute inset-x-0 top-0 z-2 flex h-[52%] flex-col items-center justify-center gap-2 px-6 text-center ${portal ? 'invisible' : ''}`}
            >
              <Heading
                level={1}
                weight='normal'
                variant='headline'
                family='serif'
                tone='foreground'
                className='m-0 text-balance'
              >
                <span data-hero-h1a data-text='The development harness' />
                <br />
                <span data-hero-h1b data-text='for software teams' />
              </Heading>
              {portal ? null : (
                <Text variant='intro' family='sans' tone='muted' className='m-0 mt-3.5 text-balance'>
                  <span
                    data-hero-sub
                    data-text='One governed loop for your agents to plan, build, review, and improve.'
                  />
                </Text>
              )}
            </div>
          ) : (
            <div className='pointer-events-none absolute inset-x-0 top-0 z-2 flex h-[52%] flex-col items-center justify-center gap-2 px-6 text-center'>
              <Heading level={1} variant='page' family='sans' tone='foreground' className='m-0 text-balance'>
                Sustainable software development
                <br />
                for the <span className='rounded-lg bg-accent px-3'>AI era</span>.
              </Heading>
              <Text variant='lead' tone='muted' className='m-0 text-balance'>
                A harness for your software engineering process
              </Text>
            </div>
          )}

          {/* the portal test's own words: the name at the bottom left, then a paragraph on scroll */}
          {portal ? <HeroPortalCopy timeline={timeline} /> : null}

          {/* the portal test's other side: the products, readable, once the dive has crossed the tunnel */}
          {portal ? <HeroArrival /> : null}

          {/* the two ways in, under the harness: they arrive once the line above has finished (hero-scene.js) */}
          {landingActions !== undefined && !portal ? (
            <div
              data-hero-actions
              className='absolute inset-x-0 bottom-[clamp(3rem,13vh,7.5rem)] z-2 flex justify-center px-4 opacity-0'
            >
              {landingActions}
            </div>
          ) : null}

          {/* scroll cue, shown only once the build has finished */}
          <div
            data-hero-descend
            className={`pointer-events-none absolute bottom-[clamp(1.5rem,5vh,3rem)] left-1/2 flex -translate-x-1/2 flex-col items-center gap-2.5 opacity-0 transition-opacity duration-600 ease-out ${portal ? 'invisible' : ''}`}
          >
            <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>Scroll</span>
            <span className='flex flex-col items-center gap-[0.1667rem]'>
              <span className='block h-px w-[1.8889rem] bg-foreground' />
              <span className='block h-px w-[1.2222rem] bg-foreground/55' />
              <span className='block h-px w-[0.6667rem] bg-foreground/30' />
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

// Outer — a normal in-flow section (NOT a fixed overlay), so it scrolls away like every
// other section: the page is a flat stack. Its height follows the sticky scroll
// track inside it rather than a fixed viewport height. No `overflow-hidden` here: that
// would make this section itself an intervening scroll container for the inner sticky
// viewport (CSS gives every `overflow` value but `visible` a scrollport), which breaks
// `position: sticky` — the viewport's own `overflow-hidden` clips the canvas instead.
// `SiteContentPad` (`(site)/_components/SiteContentPad.tsx`) skips its `pt-14` on the
// landing route specifically so this section starts at the true page top, y=0 — the
// canvas paints under the fixed, transparent TopBarChromeHost.
export function VinayaHeroEmblem({
  landingActions,
  portal,
  timeline
}: {
  landingActions?: ReactNode
  portal?: boolean
  /* the portal hero's timeline (hero-timeline.ts); the landing's own when not given */
  timeline?: HeroTimeline
}) {
  return (
    <section id='hero' className={portal && timeline?.skyUnder ? 'relative w-full' : 'relative w-full bg-background'}>
      <EmblemInner landingActions={landingActions} portal={portal} timeline={timeline} />
    </section>
  )
}
