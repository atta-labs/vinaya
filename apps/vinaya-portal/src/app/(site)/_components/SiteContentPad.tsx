'use client'

import { usePathname } from 'next/navigation'
import { type ReactNode, useLayoutEffect, useRef } from 'react'
import { usesDocsShell } from './docs-shell-route'
import { isLandingRoute } from './landing-route'

/**
 * The (site) app shell's one scroll container, and the definite-height ancestor every
 * docs-family shell's `h-full` resolves against. `h-dvh` gives it a real height,
 * `overflow-y-auto` makes it the element that scrolls, and it sits directly around the
 * route's `{children}` (`FooterGate` renders no DOM node of its own), so a docs shell's
 * `h-full` is the viewport minus this box's padding — a definite height, not `auto` —
 * and its sidebar and content pane each scroll inside it while this box itself never does.
 *
 * It also compensates for the fixed `TopBarChromeHost` reserving no space in flow: every
 * route gets `pt-14` (3.5rem, the bar's own `h-14`) except the landing route (`isLandingRoute`,
 * which also matches Next's internal `/index` name for it), whose hero
 * section deliberately sits flush at the true page top so its canvas paints under the
 * transparent bar (see `TopBarChromeHost`). This is the only place that height is asserted
 * for the content region; nothing else repeats it as a `calc(100dvh-…)`.
 *
 * `position: sticky`'s stick offset is measured inside its scroll container's padding, and
 * the padding lands on the SAME element that scrolls: on the landing route it carries
 * none, so the hero's `sticky top-0` still pins at the true page top; on every other route
 * a `sticky top-0` pins just under the fixed bar rather than behind it.
 *
 * It carries `data-site-scroll`, the marker `TopBarChromeHost` uses to hand it the wheel and touch moves that start on the fixed bar (a sibling, not an ancestor).
 *
 * A docs-shell route (`usesDocsShell`) gets no `pt-14` either: `TopBarChromeHost` renders
 * no fixed bar there, and `DocsShell` draws its own bar in flow at the top of its body.
 *
 * A new page opens at the top. This box outlives navigation, and Next brings a new page into view with
 * `scrollIntoView` on its first element, which lands that element at the box's edge, under the `pt-14`: the page
 * opened 3.5rem down, its top behind the bar. So on every new path, unless the address names a place on the page, the
 * box goes back to the top after Next has scrolled.
 */
export function SiteContentPad({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? ''
  const overlayHeader = isLandingRoute(pathname)
  const noBarPad = overlayHeader || usesDocsShell(pathname)
  const box = useRef<HTMLDivElement>(null)
  // on each new path
  useLayoutEffect(() => {
    if (box.current && !window.location.hash) box.current.scrollTop = 0
  }, [pathname])
  return (
    <div
      ref={box}
      data-site-scroll=''
      data-overlay-header={overlayHeader ? '' : undefined}
      className={`group/site-scroll relative h-dvh overflow-y-auto${noBarPad ? '' : ' pt-14'}`}
    >
      {children}
    </div>
  )
}
