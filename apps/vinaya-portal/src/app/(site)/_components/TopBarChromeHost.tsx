'use client'

import { usePathname } from 'next/navigation'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { usesDocsShell } from './docs-shell-route'
import { useHeroLockupRegister } from './hero-lockup-context'
import { isLandingRoute } from './landing-route'

/**
 * The bar's strip (and any open nav panel) sits over the content but outside the scroller
 * (`SiteContentPad`, its sibling), so a wheel or a touch drag that starts on it scrolled
 * nothing. A wheel or a vertical drag on the bar is handed to the scroller (`[data-site-scroll]`).
 * Nothing is prevented, so clicks, taps and hover menus behave as before. Nothing is handed on while the landing's
 * intro holds the page at the top (`data-hero-hold`, VinayaHeroEmblem.tsx): `scrollBy` would move it anyway.
 */
function useForwardScrollToPage(barRef: { current: HTMLElement | null }, pathname: string) {
  useEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const page = () =>
      document.querySelector('[data-hero-hold]') ? null : document.querySelector<HTMLElement>('[data-site-scroll]')
    const onWheel = (event: WheelEvent) => {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1
      page()?.scrollBy({ top: event.deltaY * unit, left: event.deltaX * unit })
    }
    let lastY = 0
    const onTouchStart = (event: TouchEvent) => {
      lastY = event.touches[0]?.clientY ?? 0
    }
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch) return
      page()?.scrollBy({ top: lastY - touch.clientY })
      lastY = touch.clientY
    }
    bar.addEventListener('wheel', onWheel, { passive: true })
    bar.addEventListener('touchstart', onTouchStart, { passive: true })
    bar.addEventListener('touchmove', onTouchMove, { passive: true })
    return () => {
      bar.removeEventListener('wheel', onWheel)
      bar.removeEventListener('touchstart', onTouchStart)
      bar.removeEventListener('touchmove', onTouchMove)
    }
  }, [barRef, pathname])
}

/**
 * The wrapper around the topbar. Fixed
 * to the viewport top (not in normal flow) so the hero section can sit flush at the true
 * page top and paint its canvas underneath — that's what makes `chromeClassName`'s
 * transparency actually show fabric through the bar instead of blurring nothing. Every
 * other route compensates with `SiteContentPad`'s `pt-14`, carried on the shell's scroll
 * container itself (see its own doc comment for how that interacts with `sticky`).
 *
 * Registers itself as the `bar` node the landing hero writes to (`hero-lockup-context.tsx`), and finds it by
 * `data-bare`, which says the bar has no surface of its own. No page renders it so: the landing's bar is the same bar,
 * logo and all, from the page's own render on.
 *
 * On a first load of the landing the bar fades in with the hero's words, right behind the stars: `data-bar-enters`, in
 * the page's own render, marks it as one that does (hero-canvas/hero-core.css). It is only ever there on that load: gone
 * once another page is visited, and not back on a return, so the bar never fades again as the visitor moves about.
 *
 * Renders nothing on a docs-shell route (`usesDocsShell`): there the bar lives inside the
 * docs body, scoped to its width and without the logo, because the wordmark sits at the
 * top of the docs sidebar instead. Every other route gets this exact element unchanged.
 */
export function TopBarChromeHost({ children }: { children: ReactNode }) {
  const setNode = useHeroLockupRegister()
  const pathname = usePathname() ?? ''
  const barRef = useRef<HTMLDivElement | null>(null)
  useForwardScrollToPage(barRef, pathname)
  const isLanding = isLandingRoute(pathname)
  const [enters, setEnters] = useState(isLanding)
  if (enters && !isLanding) setEnters(false)
  if (usesDocsShell(pathname)) return null

  return (
    <div
      ref={(el) => {
        barRef.current = el
        setNode('bar', el)
      }}
      data-bare='false'
      data-bar-enters={enters ? '' : undefined}
      className='fixed inset-x-0 top-0 z-30'
    >
      {children}
    </div>
  )
}
