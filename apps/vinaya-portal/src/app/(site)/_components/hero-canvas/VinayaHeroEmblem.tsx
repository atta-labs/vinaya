'use client'

import './hero-core.css'

import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useServerInsertedHTML } from 'next/navigation'
import { Heading } from '@vinaya/ui'
import { useHeroLockupNodes } from '../hero-lockup-context'
import { FactoryCopy } from './FactoryCopy'
import { drawFirstStars, ENTRANCE_MS, FIRST_STARS, playEntrance } from './first-stars'
import type { LedScene } from './FactoryOpening'
import { HeroArrival } from './HeroArrival'
import { HeroPortalCopy } from './HeroPortalCopy'
import {
  type HeroTimeline,
  heroOpening,
  NAMED_OPENINGS,
  opensAtOnce,
  RETRACT_TIMELINE,
  SELF_PLAYING_TIMELINE
} from './hero-timeline'
import { dockImmediately, resetLockup } from './lockup-flip'

/* The scene's chunk (and `three` with it) starts downloading as soon as this module runs on the
   client, not after hydration's effects, so main and the fabric are ready as early as they can be.
   Still a dynamic import, so `three` stays out of the SSR module graph. */
const heroScene = typeof window === 'undefined' ? null : import('./hero-scene')

/* the homepage's default opening (hero-timeline.ts FACTORY_TIMELINE), fetched only where it plays */
const factoryOpening = () => import('./FactoryOpening')
const FactoryOpening = lazy(() => factoryOpening().then((m) => ({ default: m.FactoryOpening })))
/* a page that loads there fetches it, and its scene, along with the hero's own, not one after another once React is up */
if (typeof window !== 'undefined' && window.location.pathname === '/') {
  factoryOpening()
  import('./factory-scene')
}

/* The lockup waits for the scene's first painted frame, so main, the fabric and the wordmark all
   appear in the same frame. If the scene never paints (no WebGL, an unreadable theme), the lockup
   shows anyway after this long. */
const LOCKUP_FALLBACK_MS = 2500
/* the longest the intro holds the page still, should the scene never reach the mark */
const INTRO_LOCK_MAX_MS = 15000

/* The homepage's own render has the default opening's words (FactoryCopy.tsx) and needs no script for them. An opening
   asked for by name has the hero's older ones, but the render cannot read the address: this marks <html> before
   anything is painted, so hero-core.css keeps the default's words out of sight until the older ones take their place. */
const NAMED_WORDS = `if(${JSON.stringify(NAMED_OPENINGS)}.includes(new URLSearchParams(location.search).get('opening')))document.documentElement.dataset.heroWords='named'`

function EmblemInner({ timeline }: { timeline: HeroTimeline }) {
  const skyUnder = timeline.skyUnder
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const heroViewportRef = useRef<HTMLDivElement>(null)
  const veilRef = useRef<HTMLDivElement>(null)
  const fadeRef = useRef<HTMLDivElement>(null)
  const getLockupNodes = useHeroLockupNodes()
  /* set by the lockup's layout effect, called by the scene's first frame (whichever comes second runs it) */
  const revealLockup = useRef<(() => void) | null>(null)
  const sceneShown = useRef(false)
  const marked = useRef(false)
  useServerInsertedHTML(() => {
    if (marked.current || !opensAtOnce(timeline)) return null
    marked.current = true
    return <script>{`${NAMED_WORDS};${FIRST_STARS}`}</script>
  })
  /* the homepage's words are the default opening's until the address is read, before the browser paints this render */
  const home = opensAtOnce(timeline)
  const [named, setNamed] = useState(false)
  const older = !home || named
  useLayoutEffect(() => {
    if (!home || heroOpening(timeline).factory) return
    const page = document.documentElement
    page.dataset.heroWords = 'named'
    setNamed(true)
    return () => {
      delete page.dataset.heroWords
    }
  }, [home, timeline])
  /* the stars are in the page from its own render (first-stars.ts); on a visit from another page they are
     drawn here, and wherever the window changes before the scene has taken over */
  useLayoutEffect(() => {
    if (!home || heroOpening(timeline).factory === undefined) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const draw = () => {
      if (heroViewportRef.current?.dataset.heroFactory === undefined) drawFirstStars()
    }
    draw()
    /* a page that opened here has had its entrance from its own render; the bar says so (TopBarChromeHost.tsx) */
    if (!document.querySelector('[data-bar-enters]')) playEntrance(ENTRANCE_MS)
    window.addEventListener('resize', draw)
    return () => window.removeEventListener('resize', draw)
  }, [home, timeline])
  /* set once the default opening is to play: it plays over the hero's own scene and leads its clock until it gives way */
  const [factory, setFactory] = useState<{
    timeline: HeroTimeline
    scene: Promise<LedScene>
    shown: () => void
  } | null>(null)

  // Mounts the hero scene from a dynamic import so `three` stays out of
  // the SSR module graph (the `/life-cycle` precedent). `cancelled` guards the async
  // import racing an unmount; App Router remounts on client navigation and React 18
  // StrictMode double-invokes effects in dev, so `dispose()` is mandatory, not defensive.
  useEffect(() => {
    let cancelled = false
    let scene: { dispose: () => void } | undefined
    const shown = () => {
      sceneShown.current = true
      if (fadeRef.current) fadeRef.current.dataset.on = 'on'
      if (veilRef.current) veilRef.current.dataset.on = 'on'
      revealLockup.current?.()
    }
    /* the opening the page's address asks for (hero-timeline.ts heroOpening): the homepage's factory opening, or another
       by name; every other page's timeline as it is */
    const opening = heroOpening(timeline)
    /* the factory opening leads the hero's scene, and with less motion asked for shows its end at once */
    const before = opening.factory !== undefined
    const fallback = window.setTimeout(before ? () => revealLockup.current?.() : shown, LOCKUP_FALLBACK_MS)
    /* an opening that stands assembled from its first frame fades its scene in fast, so the harness reads at once;
       the build-first one fades in slowly, as it always did */
    if (fadeRef.current) {
      if (opening.openingAtOnce) fadeRef.current.dataset.opening = 'at-once'
      else delete fadeRef.current.dataset.opening
    }
    let lead: ((scene: LedScene) => void) | undefined
    if (before) {
      setFactory({
        timeline: opening,
        scene: new Promise((resolve) => {
          lead = resolve
        }),
        shown
      })
    }
    heroScene?.then(({ mountHeroScene }) => {
      if (cancelled || !canvasRef.current) return
      scene = mountHeroScene({
        canvas: canvasRef.current,
        root: rootRef.current,
        frameShiftRem: timeline.frameShiftRem,
        timeline: before ? RETRACT_TIMELINE : opening,
        led: lead,
        onFirstFrame: before ? undefined : shown
      })
    })
    return () => {
      cancelled = true
      window.clearTimeout(fallback)
      scene?.dispose()
    }
  }, [timeline])

  /* Over a pinned sky (the timeline's `skyUnder`) the scene does not scroll away: it stays pinned while the page moves
     on and fades out in place, onto the sky, which draws the same points from the scene's own camera (sky-link.js),
     so nothing in the sky moves or ends. Set here, from the page's scroll alone, so it holds from the first moment,
     before the scene has loaded or drawn a frame. */
  useEffect(() => {
    const canvas = canvasRef.current
    const hero = heroViewportRef.current
    const track = hero?.parentElement
    if (!skyUnder || !canvas || !hero || !track) return
    let near = true
    const fade = () => {
      // off screen the scene is faded out already: nothing to measure
      if (!near) return
      const screen = Math.max(1, hero.clientHeight)
      const pinned = Math.max(0, track.clientHeight / screen - 1)
      const left = -track.getBoundingClientRect().top / screen
      /* not pinned, the scene scrolls away with the page and fades onto the sky over its first 0.8 screen */
      const gone =
        pinned > 0
          ? Math.min(1, Math.max(0, (left - pinned * 0.7) / (pinned * 0.3)))
          : Math.min(1, Math.max(0, left / 0.8))
      canvas.style.opacity = String(1 - gone * gone * (3 - 2 * gone))
      /* its lower edge goes up the page with it: soften that edge, more the further it has gone, so the scene is never
         cut off in a straight line */
      const soft = pinned > 0 ? 0 : Math.min(screen * 0.45, Math.max(0, left * screen * 1.5))
      canvas.style.maskImage = soft > 0 ? `linear-gradient(to top, transparent, black ${soft}px)` : ''
      // the first stars go too, for the same reason as the scene's own (hero-scene.js): the sky's are the only ones
      const stars = hero.querySelector<HTMLElement>('canvas[data-stars]')
      if (stars) stars.style.visibility = left > 0 ? 'hidden' : ''
    }
    fade()
    const watch = new IntersectionObserver((entries) => {
      const now = entries.some((e) => e.isIntersecting)
      if (now) near = true
      fade() // once more on the way out, so the last step of a fast scroll is not missed
      near = now
    })
    watch.observe(track)
    document.addEventListener('scroll', fade, { capture: true, passive: true })
    window.addEventListener('resize', fade)
    return () => {
      watch.disconnect()
      document.removeEventListener('scroll', fade, { capture: true })
      window.removeEventListener('resize', fade)
      canvas.style.opacity = ''
      canvas.style.maskImage = ''
    }
  }, [skyUnder])

  /* the page does not scroll while the intro plays, from the first paint until the energy is out of main and rising
     in view (the viewport's `data-hero-energy`), so the hero's lower edge never comes up over a scene still building.
     The hold is server-rendered (`data-hero-hold`, hero-core.css), so no scroll gets in before the scripts run; this
     lifts it. Never with reduced motion (the CSS skips it), at once when the page opens already scrolled (a restored
     position), and never later than INTRO_LOCK_MAX_MS, whatever the scene does. */
  useEffect(() => {
    const hero = heroViewportRef.current
    if (!hero) return
    /* the homepage's openings stand assembled from the first frame and never hold the page, so its render leaves the
       hold out; only the build-first opening, asked for by name (`?opening=original`), takes it, from here */
    if (heroOpening(timeline).openingAtOnce) {
      hero.removeAttribute('data-hero-hold')
      return
    }
    if (skyUnder && opensAtOnce(timeline)) hero.setAttribute('data-hero-hold', '')
    if (!hero.hasAttribute('data-hero-hold')) return
    const release = () => {
      hero.removeAttribute('data-hero-hold')
      watch.disconnect()
      window.clearTimeout(cap)
    }
    const watch = new MutationObserver(() => {
      if (hero.dataset.heroEnergy === 'on') release()
    })
    const scroller = hero.closest<HTMLElement>('[data-site-scroll]')
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || (scroller && scroller.scrollTop > 0)) {
      hero.removeAttribute('data-hero-hold')
      return
    }
    watch.observe(hero, { attributes: true, attributeFilter: ['data-hero-energy'] })
    const cap = window.setTimeout(release, INTRO_LOCK_MAX_MS)
    /* only stop watching: the hold goes with the hero, and a remount (StrictMode) must find it still in place */
    return () => {
      watch.disconnect()
      window.clearTimeout(cap)
    }
  }, [timeline])

  // The hero renders no wordmark of its own: the lockup sits in the top bar from the start, docked here before paint
  // (a layout effect) and revealed with the scene's first painted frame, so main, the fabric and the lockup arrive in
  // the same frame. The lockup nodes live in the persisted `(site)/layout.tsx` topbar and outlive this component, so
  // the cleanup clears every inline write back to the CSS rest state (`resetLockup`).
  useLayoutEffect(() => {
    const { lockup, word, desc, mark, bar } = getLockupNodes()
    const hero = heroViewportRef.current
    if (!hero || !lockup) return

    const reveal = () => {
      revealLockup.current = null
      lockup.style.opacity = '1'
    }
    dockImmediately({ lockup, desc, mark, bar })
    if (sceneShown.current) reveal()
    else revealLockup.current = reveal
    return () => {
      revealLockup.current = null
      resetLockup({ lockup, word, desc, mark, bar })
    }
  }, [getLockupNodes])

  return (
    <div ref={rootRef} className='relative h-full w-full'>
      <div data-hero-track className={timeline.trackClass}>
        <div
          ref={heroViewportRef}
          data-hero-viewport
          data-hero-hold={skyUnder && !opensAtOnce(timeline) ? '' : undefined}
          className={`sticky top-0 h-dvh w-full overflow-hidden ${skyUnder ? '' : 'bg-background'}`}
        >
          {/* Covers the whole viewport box from y = 0, so the fabric runs under the transparent top bar to the very
              top edge. The image's downward nudge is the timeline's `frameShiftRem`, applied inside the render. */}
          {/* the first stars, under the scene, which has the same ones and fades in over them. Drawn by a script in the page's
              own render, before React knows of it, hence the attributes it did not write */}
          {home && !named ? (
            <canvas
              data-stars
              aria-hidden
              suppressHydrationWarning
              className='pointer-events-none absolute inset-0 block size-full'
            />
          ) : null}
          {/* the whole scene fades in once its first frame is painted, never popping in */}
          <div
            ref={fadeRef}
            data-on='off'
            data-opening={opensAtOnce(timeline) ? 'at-once' : undefined}
            className='absolute inset-0 z-0 opacity-0 transition-opacity duration-1600 ease-out data-[on=on]:opacity-100 data-[opening=at-once]:duration-300 motion-reduce:opacity-100'
          >
            <canvas ref={canvasRef} aria-hidden className='absolute inset-0 block h-full w-full' />
          </div>
          {factory ? (
            <Suspense>
              <FactoryOpening
                hero={canvasRef}
                scene={factory.scene}
                timeline={factory.timeline}
                onFirstFrame={factory.shown}
              />
            </Suspense>
          ) : null}

          {/* a timeline whose harness stands built from the first frame brings it in with one fade: a veil of the
              page's own background over the middle of the scene, lifted once the scene has painted, so the stars
              round it are there from the start */}
          {timeline.instantBuild ? (
            <div
              ref={veilRef}
              data-on='off'
              className='pointer-events-none absolute inset-0 z-1 bg-[radial-gradient(circle_closest-side_at_50%_55%,var(--background)_70%,transparent)] transition-opacity duration-[1800ms] ease-out data-[on=on]:opacity-0'
            />
          ) : null}

          {home && !named ? (
            <>
              <FactoryCopy />
              {/* the top bar's way over the hero, without the older words */}
              <HeroPortalCopy timeline={timeline} words={false} />
            </>
          ) : null}
          {older ? (
            <>
              {/* the heading the scene keeps the shield under (hero-scene.js reads its last line); never shown */}
              <div
                data-hero-copy
                className='pointer-events-none invisible absolute inset-x-0 top-0 z-2 flex h-[52%] flex-col items-center justify-center gap-2 px-6 text-center'
              >
                <Heading
                  level={1}
                  weight='normal'
                  variant='headline'
                  family='serif'
                  tone='foreground'
                  className='m-0 text-balance'
                >
                  <span>The development harness</span>
                  <br />
                  <span data-hero-h1b>for software teams</span>
                </Heading>
              </div>
              {/* the landing's own words: the name at the bottom left, then a paragraph on scroll */}
              <HeroPortalCopy timeline={timeline} />
              {/* the other side: the products, readable, once the dive has crossed the tunnel */}
              <HeroArrival />
            </>
          ) : null}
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
  timeline = SELF_PLAYING_TIMELINE
}: {
  /* the hero's timeline (hero-timeline.ts); the landing's when not given */
  timeline?: HeroTimeline
}) {
  return (
    <section id='hero' className={timeline.skyUnder ? 'relative w-full' : 'relative w-full bg-background'}>
      <EmblemInner timeline={timeline} />
    </section>
  )
}
