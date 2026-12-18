import type { CMSTheme } from '@vinaya/cms'
import type * as React from 'react'
import { Logo, ThemeSwitch } from '../components'
import { NextLink } from '../lib/next-link'
import { Footer } from './footer'

/** Where the public Vinaya site lives; an app served from elsewhere links its pages from here. */
export const VINAYA_SITE_URL = 'https://vinaya.attalabs.dev'

export interface VinayaFooterProps {
  /** The CMS branding's solid logo URL, the fallback when its markup could not be inlined. */
  logoUrl?: string | null
  /** The CMS branding's solid logo SVG, sanitized on the server, inlined so it follows the theme. */
  logoMarkup?: string | null
  /**
   * The site the footer's pages live on: empty for the Vinaya site itself, which links them by path, or the site's
   * address for an app served elsewhere, such as Studio on the user's own machine.
   */
  siteUrl?: string
  /** Where "Vinaya Brain" leads: the site's Brain page, or the running Brain itself. */
  brainHref: string
  /** A full map of the site, drawn above the footer bar. */
  map?: React.ReactNode
  /** `card`: the footer bar as a card in a rounded frame (`Footer`'s `card` variant). Defaults to `bands`. */
  variant?: 'bands' | 'card'
  /** The themes a visitor may switch the page to: a single nameless hexagon, unfolding into a row. */
  themes?: CMSTheme[]
}

/**
 * The one Vinaya footer: the CMS logo lockup with "Development Intelligence", and the top bar's menus in its order
 * (the harness, the Brain, the docs) then npm. Every Vinaya web app renders this, so they show the same footer.
 */
export function VinayaFooter({
  logoUrl,
  logoMarkup,
  siteUrl = '',
  brainHref,
  map,
  variant,
  themes
}: VinayaFooterProps) {
  const external = siteUrl !== ''
  return (
    <Footer
      product='vinaya'
      variant={variant}
      map={map}
      aside={themes && themes.length > 1 ? <ThemeSwitch themes={themes} /> : undefined}
      logo={
        <NextLink href={siteUrl || '/'} variant='unstyled' className='flex items-center gap-2'>
          <Logo
            dark={logoUrl ?? undefined}
            markup={logoMarkup}
            alt='Vinaya'
            size='h-10'
            text={['Development', 'Intelligence']}
          />
        </NextLink>
      }
      links={[
        { label: 'Vinaya Harness', href: `${siteUrl}/harness`, external },
        { label: 'Vinaya Brain', href: brainHref },
        { label: 'Docs', href: `${siteUrl}/docs/start`, external },
        { label: 'npm', href: 'https://www.npmjs.com/package/@attalabs/vinaya', external: true }
      ]}
    />
  )
}
