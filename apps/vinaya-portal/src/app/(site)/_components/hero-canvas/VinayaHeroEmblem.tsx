'use client'

import './hero-core.css'

import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { Heading } from '@vinaya/ui'
import { useHeroLockupNodes } from '../hero-lockup-context'
import { HeroArrival } from './HeroArrival'
import { HeroPortalCopy } from './HeroPortalCopy'
import { type HeroTimeline, SELF_PLAYING_TIMELINE } from './hero-timeline'
import { dockImmediately, resetLockup } from './lockup-flip'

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

function EmblemInner({ timeline, copy }: { timeline: HeroTimeline; copy?: ReactNode }) {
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
    const fallback = window.setTimeout(shown, LOCKUP_FALLBACK_MS)
    heroScene?.then(({ mountHeroScene }) => {
      if (cancelled || !canvasRef.current) return
      scene = mountHeroScene({
        canvas: canvasRef.current,
        root: rootRef.current,
        frameShiftRem: timeline.frameShiftRem,
        timeline,
        onFirstFrame: shown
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
    const fade = () => {
      const screen = Math.max(1, hero.clientHeight)
      const pinned = Math.max(0, track.clientHeight / screen - 1)
      const left = -track.getBoundingClientRect().top / screen
      /* not pinned, the scene scrolls away with the page and fades onto the sky over its first 0.8 screen */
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

  /* the page does not scroll while the intro plays, from the first paint until the energy is out of main and rising
     in view (the viewport's `data-hero-energy`), so the hero's lower edge never comes up over a scene still building.
     The hold is server-rendered (`data-hero-hold`, hero-core.css), so no scroll gets in before the scripts run; this
     lifts it. Never with reduced motion (the CSS skips it), at once when the page opens already scrolled (a restored
     position), and never later than INTRO_LOCK_MAX_MS, whatever the scene does. */
  useEffect(() => {
    const hero = heroViewportRef.current
    if (!hero?.hasAttribute('data-hero-hold')) return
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
  }, [])

  // The hero renders no wordmark of its own: the lockup sits in the top bar from the start, docked here before paint
  // (a layout effect) and revealed with the scene's first painted frame, so main, the fabric and the lockup arrive in
  // the same frame. The lockup nodes live in the persisted `(site)/layout.tsx` topbar and outlive this component, so
  // the cleanup clears every inline write back to the CSS rest state (`resetLockup`).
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
          data-hero-hold={skyUnder ? '' : undefined}
          className={`sticky top-0 h-dvh w-full overflow-hidden ${skyUnder ? '' : 'bg-background'}`}
        >
          {/* Covers the whole viewport box from y = 0, so the fabric runs under the transparent top bar to the very
              top edge. The image's downward nudge is the timeline's `frameShiftRem`, applied inside the render. */}
          {/* the whole scene fades in once its first frame is painted, never popping in */}
          <div
            ref={fadeRef}
            data-on='off'
            className='absolute inset-0 z-0 opacity-0 transition-opacity duration-1600 ease-out data-[on=on]:opacity-100 motion-reduce:opacity-100'
          >
            <canvas ref={canvasRef} className='absolute inset-0 block h-full w-full' />
          </div>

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

          {copy ?? (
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
          )}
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
//
// `copy` puts a page's own words over the scene in place of the landing's (HeroPortalCopy); the scene keeps its
// shield under the copy's element marked `data-hero-h1b`, when it has one.
export function VinayaHeroEmblem({
  timeline = SELF_PLAYING_TIMELINE,
  copy
}: {
  /** The landing still passes this; the hero is always the one scene now. */
  portal?: boolean
  /* the hero's timeline (hero-timeline.ts); the landing's when not given */
  timeline?: HeroTimeline
  copy?: ReactNode
}) {
  return (
    <section id='hero' className={timeline.skyUnder ? 'relative w-full' : 'relative w-full bg-background'}>
      <EmblemInner timeline={timeline} copy={copy} />
    </section>
  )
}
