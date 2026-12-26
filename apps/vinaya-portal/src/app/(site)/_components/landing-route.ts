/**
 * Whether `usePathname()`'s value is the landing page, `/`.
 *
 * `/index` counts too. Next.js names the root page `/index` internally, and a background
 * regeneration of the prerendered landing page can reach the render with that name
 * instead of `/`: Next's own server normalizes it back in several places
 * (`pathname === '/index' ? '/' : pathname` in `base-server.js`, `route-module.js` and
 * the app-page handler), but not every path does it before the layout renders. A
 * `=== '/'` test alone then SSRs the landing page as an ordinary route, and that HTML
 * stays cached until the next regeneration: here, a top bar with its color toggle visible
 * and a `pt-14` gap above the hero, both painted before any JS runs.
 *
 * The one rule `TopBarChromeHost` (the bar's SSR'd `data-bar-enters`), `SiteContentPad`
 * (no `pt-14` on landing) and `FooterStamp` (no logo on landing) read, so they can never
 * disagree about which page is landing, nor the server's render with the browser's first
 * one, which always reads `/`: markup that differs there makes React throw the whole
 * page away and draw it again.
 */
export function isLandingRoute(pathname: string): boolean {
  // `/test` and `/test1` are hero experiments (`(site)/test/page.tsx`, `(site)/test1/page.tsx`): they open like the landing page
  return pathname === '/' || pathname === '/index' || pathname === '/test' || pathname === '/test1'
}
