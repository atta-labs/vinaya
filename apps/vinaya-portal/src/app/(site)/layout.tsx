import type { ReactNode } from 'react'
import { getLogoMarkup } from '@vinaya/cms/logo'
import { getPortalCms, getPortalThemes } from '@/lib/portal-cms'
import { Logo, NextLink, VinayaFooter } from '@vinaya/ui'
import { TopBar } from '@/ui/topbar'
import { DocsChromeProvider } from './_components/DocsChrome'
import { FooterGate } from './_components/FooterGate'
import { FooterStamp } from './_components/FooterStamp'
import { SiteMap } from './_components/SiteMap'
import { HeroLockup } from './_components/HeroLockup'
import { HeroLockupProvider } from './_components/hero-lockup-context'
import { SiteContentPad } from './_components/SiteContentPad'
import { SITE_LINKS, STUDIO_HREF } from './_components/site-nav'
import { TopBarChromeHost } from './_components/TopBarChromeHost'

// Vinaya's own topbar chrome, all of it carried here so the shared ChromeFrame stays
// untouched for every other consumer. Docked: nearly solid glass — `bg-background/90` keeps the nav legible over any
// section, a dark band included, while the fabric still shows faintly through `backdrop-blur-md`. While a menu is open
// (`data-menu-open` on the bar's `nav`), docked or bare, the bar is one of the open menu's tiles, in the popover's
// colour as the blocks inside the menu are. `border-transparent` is unconditional: no hard line. Along its foot the
// bar has the menu's band instead (`after:`), `--secondary` as every frame's band is, so the band runs between the bar
// and the menu's blocks as it runs between the blocks. It shows only while a menu is open: docked at rest the bar
// stays plain glass. Neither the bar's fill nor its band fades: both switch at once with the menu, and the glass's blur
// drops while it is open, so no soft edge shows round the band. Bare (landing
// cold-open, `data-bare="true"` on the `TopBarChromeHost` ancestor): no surface at all —
// background, shadow AND the backdrop blur all drop, so the canvas paints straight through
// the bar. The blur has to go too: over a transparent background it still smears the
// fabric's fine grid lines into a flat, bar-shaped band. The `[[data-bare=true]_&]:`
// ancestor selector outranks the plain utilities, so no order dependence. The docs shell's
// in-body bar has no `data-bare` ancestor, so it always reads docked.
// the bar keeps its look while a menu is open: only the dropdown shows, under it
const TOPBAR_CHROME_CLASS =
  'transform-gpu border-transparent bg-background/90 backdrop-blur-md [[data-bare=true]_&]:bg-transparent [[data-bare=true]_&]:shadow-none [[data-bare=true]_&]:backdrop-blur-none'

export default async function SiteLayout({ children }: { children: ReactNode }) {
  const [{ branding }, themes] = await Promise.all([getPortalCms(), getPortalThemes()])
  const logoUrl = branding?.logoSolidDark?.url ?? branding?.logoSolidLight?.url ?? null
  const logoMarkup = await getLogoMarkup(branding)

  // The docs shell's chrome (see `DocsShell`), built here beside the site-wide bar it replaces on docs routes. The
  // wordmark is the plain static `Logo` — the footer's lockup, not `HeroLockup`, whose nodes belong to the landing
  // hero's FLIP loop.
  const docsWordmark = (
    <NextLink href='/' variant='unstyled' className='flex items-center gap-2'>
      <Logo dark={logoUrl ?? undefined} markup={logoMarkup} alt='Vinaya' size='h-10' />
    </NextLink>
  )
  // The docs bar is the landing page's own bar, logo included and links placed the same way.
  const docsTopStrip = (
    <TopBar
      logo={docsWordmark}
      chromeClassName={`${TOPBAR_CHROME_CLASS} @container/bar`}
      links={SITE_LINKS}
      withAuth={false}
      colorSchemeToggle='end'
    />
  )

  const renderFooter = (map?: ReactNode) => (
    <div className='[&>footer]:border-t-0'>
      <VinayaFooter
        variant='card'
        logoUrl={logoUrl}
        logoMarkup={logoMarkup}
        brainHref={STUDIO_HREF}
        map={map}
        stamp={<FooterStamp />}
        themes={themes}
      />
    </div>
  )

  // App-shell height: TopBarChromeHost is `fixed` (out of flow) so the hero section can
  // sit flush at the true page top and paint its canvas underneath the bar — that's what
  // lets `chromeClassName`'s transparency show fabric through it instead of blurring
  // nothing. `SiteContentPad` is the shell's one `h-dvh overflow-y-auto` scroll container
  // and also carries the `pt-14` that compensates for the bar on every route except
  // landing and the docs routes. Docs fill the viewport and scroll their article pane.
  return (
    <HeroLockupProvider>
      {/* z-30 keeps the TopBar above the hero emblem's canvas (z-0). TopBarChromeHost
          also registers itself as the `bar` node the landing hero's lockup-flip loop
          writes `data-bare` onto — see `hero-lockup-context.tsx` for the mechanism. */}
      <TopBarChromeHost>
        <TopBar
          logo={
            // `lg:min-w-[10.75rem]` keeps the lockup's full width while it sits bare in the
            // hero, so the left-aligned links never jump when it flips into the bar.
            <NextLink href='/' variant='unstyled' className='flex items-center gap-2 lg:min-w-[10.75rem]'>
              <HeroLockup logoUrl={logoUrl} logoMarkup={logoMarkup} />
            </NextLink>
          }
          chromeClassName={TOPBAR_CHROME_CLASS}
          links={SITE_LINKS}
          withAuth={false}
          colorSchemeToggle='end'
        />
      </TopBarChromeHost>
      <SiteContentPad>
        <DocsChromeProvider wordmark={docsWordmark} topStrip={docsTopStrip}>
          <FooterGate footer={renderFooter(<SiteMap />)} docsFooter={<div className='bg-muted'>{renderFooter()}</div>}>
            {children}
          </FooterGate>
        </DocsChromeProvider>
      </SiteContentPad>
    </HeroLockupProvider>
  )
}
