import type { Metadata, MetadataRoute, ResolvedMetadata } from 'next'
import { DOCS_PAGES } from '@/app/(site)/docs/_lib/portal-docs'

/**
 * What the site tells search engines and the apps that draw a card for a shared link: the one source the root
 * layout, the share picture, `robots.txt` and `sitemap.xml` read. It holds no server-only import, so a test loads it.
 */

/** The public address, whatever host serves the page: a preview deployment still names the real site as canonical. */
export const SITE_ORIGIN = 'https://vinaya.attalabs.dev'
export const SITE_TITLE = 'Vinaya Development Intelligence'
export const SITE_DESCRIPTION =
  'A development process teams can govern: coding agents on planned tasks, checked by machine before merge.'

/** The share picture's size in pixels: the shape every link card is cut to. */
export const SHARE_PICTURE_SIZE = { width: 1200, height: 630 }
export const SHARE_PICTURE_ALT = `${SITE_TITLE}. ${SITE_DESCRIPTION}`

const absolute = (path: string) => (path === '/' ? SITE_ORIGIN : `${SITE_ORIGIN}${path}`)

/** What every page's card says beside its own title, description, address and picture. */
const CARD = { type: 'website', siteName: SITE_TITLE, locale: 'en_US' } as const

/**
 * The root layout's whole metadata. `openGraph` and `twitter` name no title or description on purpose: Next fills
 * them from each page's own. `./` resolves to each page's own path. The picture comes from `app/opengraph-image.tsx`.
 * A page that sets its own `openGraph` or `alternates` replaces this whole set, so none but the home page should, and
 * that one through `homeMetadata`.
 */
export function rootMetadata(icons: Metadata['icons']): Metadata {
  return {
    metadataBase: new URL(SITE_ORIGIN),
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    alternates: { canonical: './' },
    openGraph: { ...CARD, url: './' },
    twitter: { card: 'summary_large_image' },
    icons
  }
}

/**
 * The home page's own address, written out in full. A host may ask the server for the home page as `/index`, and `./`
 * would then name that path. `openGraph` replaces the root's set, so it repeats the card and takes the picture the
 * root resolved; the title, the description and the `twitter` set still come from the root.
 */
export function homeMetadata(root: Pick<ResolvedMetadata, 'openGraph'>): Metadata {
  return {
    alternates: { canonical: SITE_ORIGIN },
    openGraph: { ...CARD, url: SITE_ORIGIN, images: root.openGraph?.images }
  }
}

export function siteRobots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/' }, sitemap: absolute('/sitemap.xml') }
}

/** Every page file with a fixed address that a reader can land on. */
const FIXED_PAGES = [
  '/',
  '/harness',
  '/harness/plan-review-loop',
  '/harness/dev-review-loop',
  '/harness/engine',
  '/brain',
  '/brain/mission-control',
  '/brain/statistics',
  '/brain/findings',
  '/brain/proposals',
  '/live',
  '/live/statistics',
  '/live/findings',
  '/live/configuration',
  '/factory',
  '/evals',
  '/docs/process/checks',
  '/design-system',
  '/design-system/look',
  '/design-system/product',
  '/design-system/controls',
  '/design-system/guidance'
]

/** Page files with a fixed address that stay out of the sitemap: old addresses that only redirect. */
export const LEFT_OUT_PAGES = ['/design-system/components', '/design-system/foundations']

/** The fixed pages, then every docs page a Markdown file renders. No dates: the site records none. */
export function siteSitemap(): MetadataRoute.Sitemap {
  const docs = DOCS_PAGES.filter((page) => page.source).map((page) => page.href)
  return [...FIXED_PAGES, ...docs].map((path) => ({ url: absolute(path) }))
}

const ORGANIZATION_ID = 'https://attalabs.dev/#organization'

/** The structured data every page carries. It repeats what the site already says and adds no other fact. */
const STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': `${SITE_ORIGIN}/#website`,
      name: SITE_TITLE,
      url: SITE_ORIGIN,
      description: SITE_DESCRIPTION,
      publisher: { '@id': ORGANIZATION_ID }
    },
    {
      '@type': 'Organization',
      '@id': ORGANIZATION_ID,
      name: 'AttaLabs',
      url: 'https://attalabs.dev'
    }
  ]
}

/** The structured data as a script's text; `<` is escaped so no value can close the script. */
export const structuredDataJson = () => JSON.stringify(STRUCTURED_DATA).replace(/</g, '\\u003c')
