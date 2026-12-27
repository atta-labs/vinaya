import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { DOCS_PAGES } from '@/app/(site)/docs/_lib/portal-docs'
import robots from '@/app/robots'
import sitemap from '@/app/sitemap'
import {
  LEFT_OUT_PAGES,
  rootMetadata,
  SITE_DESCRIPTION,
  SITE_ORIGIN,
  SITE_TITLE,
  structuredDataJson
} from './site-metadata'
import { darkThemeHex, paintDark } from './theme-hex'

/**
 * What a shared link and a search engine read. The root layout and the share picture import the server-only CMS read,
 * so a test cannot load them: it calls the shared functions they use, and checks in their source that they use them.
 */

const APP_ROOT = join(__dirname, '..', 'app')
const layoutSource = readFileSync(join(APP_ROOT, 'layout.tsx'), 'utf-8')
const pictureSource = readFileSync(join(APP_ROOT, 'opengraph-image.tsx'), 'utf-8')

/** The address of each `page.tsx` under `dir`, except those with a dynamic segment. A `(group)` folder adds nothing. */
function fixedAddresses(dir = APP_ROOT, segments: string[] = []): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile()) return entry.name === 'page.tsx' ? [`/${segments.join('/')}`] : []
    if (entry.name.startsWith('[')) return []
    const next = entry.name.startsWith('(') ? segments : [...segments, entry.name]
    return fixedAddresses(join(dir, entry.name), next)
  })
}

const listed = sitemap().map((entry) => new URL(entry.url).pathname)

describe('share tags', () => {
  it('the root layout returns the shared metadata and draws the structured data', () => {
    expect(layoutSource).toMatch(/export async function generateMetadata\(\)[\s\S]*?\n {2}return rootMetadata\(\[/)
    expect(layoutSource).toMatch(/type='application\/ld\+json'[^>]*__html: structuredDataJson\(\)/)
  })

  it('names the site, the card, the canonical address and the icons it is given', () => {
    const icons = [{ rel: 'icon', url: '/favicon.svg' }]
    const metadata = rootMetadata(icons)
    expect(metadata.metadataBase).toEqual(new URL('https://vinaya.attalabs.dev'))
    expect(metadata.title).toBe('Vinaya Development Intelligence')
    expect(metadata.description).toBe(SITE_DESCRIPTION)
    expect(metadata.alternates?.canonical).toBe('./')
    expect(metadata.openGraph).toMatchObject({ type: 'website', siteName: SITE_TITLE, locale: 'en_US', url: './' })
    expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' })
    expect(metadata.icons).toBe(icons)
  })

  it('leaves the card title and description to each page', () => {
    const { openGraph, twitter } = rootMetadata([])
    for (const tags of [openGraph, twitter]) {
      expect(tags).not.toHaveProperty('title')
      expect(tags).not.toHaveProperty('description')
      expect(tags).not.toHaveProperty('images')
    }
  })

  it('the picture says the site name and description', () => {
    expect(pictureSource).toContain('{SITE_TITLE}')
    expect(pictureSource).toContain('{SITE_DESCRIPTION}')
    expect(pictureSource).toContain('export const size = SHARE_PICTURE_SIZE')
    expect(pictureSource).toContain('export const alt = SHARE_PICTURE_ALT')
  })
})

describe('colours of the share picture', () => {
  // the notation the live theme holds, which the picture generator cannot read
  const theme = { _id: 't', name: 't', dark: { foreground: 'oklch(1 0 0)', ring: { value: 'oklch(0 0 0)' } } }

  it('turns a theme colour into hex, in both stored forms', () => {
    expect(Number.parseInt(darkThemeHex(theme, 'foreground')?.slice(1) ?? '', 16)).toBe(0xffffff)
    expect(Number.parseInt(darkThemeHex(theme, 'ring')?.slice(1) ?? '', 16)).toBe(0)
  })

  it('gives nothing for a colour the theme lacks or that cannot be read', () => {
    expect(darkThemeHex(theme, 'background')).toBeNull()
    expect(darkThemeHex(null, 'foreground')).toBeNull()
    expect(darkThemeHex({ ...theme, dark: { foreground: 'no colour' } }, 'foreground')).toBeNull()
  })

  it('paints a logo only when every variable in it has a colour', () => {
    expect(paintDark('<path fill="var(--foreground, currentColor)"/>', theme)).toMatch(/^<path fill="#[0-9a-f]{6}"\/>$/)
    expect(paintDark('<path fill="var(--muted-foreground)"/>', theme)).toBeNull()
  })
})

describe('robots.txt', () => {
  it('allows everything and names the sitemap', () => {
    expect(robots()).toEqual({
      rules: { userAgent: '*', allow: '/' },
      sitemap: 'https://vinaya.attalabs.dev/sitemap.xml'
    })
  })
})

describe('sitemap.xml', () => {
  it('names every page with a fixed address, or the list of left-out pages does', () => {
    const addresses = fixedAddresses()
    expect(addresses).toContain('/')
    const missing = addresses.filter((path) => !listed.includes(path) && !LEFT_OUT_PAGES.includes(path))
    expect(missing, 'add each to FIXED_PAGES or LEFT_OUT_PAGES in site-metadata.ts').toEqual([])
  })

  it('names every docs page that renders', () => {
    const rendered = DOCS_PAGES.filter((page) => page.source).map((page) => page.href)
    expect(rendered.length).toBeGreaterThan(0)
    expect(rendered.filter((path) => !listed.includes(path))).toEqual([])
  })

  it('names no address without a page, none that is left out, and none twice', () => {
    const real = [...fixedAddresses(), ...DOCS_PAGES.filter((page) => page.source).map((page) => page.href)]
    expect(listed.filter((path) => !real.includes(path))).toEqual([])
    expect(listed.filter((path) => LEFT_OUT_PAGES.includes(path))).toEqual([])
    expect(new Set(listed).size).toBe(listed.length)
  })

  it('leaves out only pages that redirect', () => {
    for (const path of LEFT_OUT_PAGES) {
      expect(readFileSync(join(APP_ROOT, path, 'page.tsx'), 'utf-8')).toContain('redirect(')
    }
  })

  it('uses the public address', () => {
    expect(sitemap().every((entry) => new URL(entry.url).origin === SITE_ORIGIN)).toBe(true)
  })
})

describe('structured data', () => {
  it('holds one site and one organization, with nothing that could close its script', () => {
    const json = structuredDataJson()
    expect(json).not.toContain('<')
    const graph = JSON.parse(json)['@graph']
    expect(graph.map((entry: { '@type': string }) => entry['@type'])).toEqual(['WebSite', 'Organization'])
    expect(graph[0]).toMatchObject({ name: SITE_TITLE, url: SITE_ORIGIN, description: SITE_DESCRIPTION })
  })
})
