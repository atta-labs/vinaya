import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'bun:test'
import {
  generateMetadata as docsMetadata,
  generateStaticParams
} from '@/app/(site)/docs/(guide)/[group]/[[...slug]]/page'
import { DOCS_PAGES } from '@/app/(site)/docs/_lib/portal-docs'
import { CHECKS } from '@/content/checks'
import robots from '@/app/robots'
import sitemap from '@/app/sitemap'
import {
  homeMetadata,
  LEFT_OUT_PAGES,
  rootMetadata,
  SITE_DESCRIPTION,
  SITE_ORIGIN,
  SITE_TITLE,
  structuredDataJson
} from './site-metadata'
import { darkThemeHex, paintDark, sharePictureParts } from './theme-hex'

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

/** Every page and layout file under `src/app`, by its path from there. */
const routeFiles = readdirSync(APP_ROOT, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /^(page|layout)\.tsx$/.test(entry.name))
  .map((entry) => relative(APP_ROOT, join(entry.parentPath, entry.name)))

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

  it('no page or layout but the root sets card tags of its own, which would drop the picture and the site name', () => {
    expect(routeFiles).toContain('layout.tsx')
    expect(routeFiles.length).toBeGreaterThan(1)
    const own = routeFiles
      .filter((file) => file !== 'layout.tsx')
      .filter((file) => /\b(openGraph|twitter)\b['"]?\s*[:,}]/.test(readFileSync(join(APP_ROOT, file), 'utf-8')))
    expect(own).toEqual([])
  })

  it('only the home page takes the home metadata, and it hands over what the root resolved', () => {
    const source = (file: string) => readFileSync(join(APP_ROOT, file), 'utf-8')
    expect(routeFiles.filter((file) => source(file).includes('homeMetadata'))).toEqual(['(site)/page.tsx'])
    expect(source('(site)/page.tsx')).toMatch(
      /export const generateMetadata = async \(_props: unknown, parent: ResolvingMetadata\) => homeMetadata\(await parent\)/
    )
  })

  it('the home page names the site address in full and keeps the rest of the root card', () => {
    const images = [{ url: new URL('https://vinaya.attalabs.dev/opengraph-image'), width: 1200, height: 630 }]
    const home = homeMetadata({ openGraph: { type: 'website', title: null, images } as never })
    const address = sitemap()[0]?.url
    expect(address).toBe('https://vinaya.attalabs.dev')
    // no relative part, so the path the server is asked for cannot change either address
    expect(home.alternates?.canonical).toBe(address)
    expect(home.openGraph).toEqual({ ...rootMetadata([]).openGraph, url: address, images })
    // anything else set here would replace what the root says
    expect(Object.keys(home).sort()).toEqual(['alternates', 'openGraph'])
  })

  it('each docs page is described by its own line from the docs nav', async () => {
    const pages = DOCS_PAGES.filter((page) => page.source)
    const params = generateStaticParams()
    expect(params.length).toBe(pages.length)
    for (const [i, { group = '', slug }] of params.entries()) {
      const metadata = await docsMetadata({
        params: Promise.resolve({ group, slug }),
        searchParams: Promise.resolve({})
      })
      expect(metadata.description).toBe(pages[i]?.line)
      expect(metadata.description).toBeTruthy()
    }
  })

  it('a docs address without an entry names no description, so the root one holds', async () => {
    const params = Promise.resolve({ group: 'no-such-page' })
    expect(await docsMetadata({ params, searchParams: Promise.resolve({}) })).not.toHaveProperty('description')
  })

  it('a page with a lead is described by that lead', () => {
    const source = (file: string) => readFileSync(join(APP_ROOT, '(site)', file), 'utf-8')
    for (const [file, shown] of [
      ['harness/engine/page.tsx', 'lead: LEAD,'],
      ['harness/dev-review-loop/page.tsx', 'lead: LEAD,'],
      ['harness/plan-review-loop/page.tsx', 'lead: LEAD,'],
      ['docs/(guide)/process/checks/page.tsx', 'line={LEAD}']
    ] as const) {
      expect(source(file), file).toContain('description: LEAD')
      expect(source(file), file).toContain(shown)
    }
    const described = source('brain/page.tsx').match(/description: '([^']+)'/)?.[1]
    const lead = source('brain/_components/BrainHero.tsx').match(/<Text [^>]*variant='intro'[^>]*>([^<]+)<\/Text>/)?.[1]
    expect(described).toBeTruthy()
    expect(described).toBe(lead?.replace(/\s+/g, ' ').trim())
  })

  it('the checks page counts the checks its table lists', () => {
    const checks = readFileSync(join(APP_ROOT, '(site)/docs/(guide)/process/checks/page.tsx'), 'utf-8')
    expect(checks).toContain(`All ${CHECKS.length} core checks`)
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

  it('replaces a variable together with a fallback that holds brackets', () => {
    const plain = paintDark('<path fill="var(--ring)" stroke="var(--foreground)"/>', theme)
    expect(plain).toMatch(/^<path fill="#[0-9a-f]{6}" stroke="#[0-9a-f]{6}"\/>$/)
    for (const fallback of ['rgb(0, 0, 0)', 'var(--foreground, rgb(0, 0, 0))']) {
      expect(paintDark(`<path fill="var(--ring, ${fallback})" stroke="var(--foreground)"/>`, theme)).toBe(plain)
    }
  })

  it('refuses a variable that never closes or has no readable name', () => {
    expect(paintDark('<path fill="var(--ring, rgb(0, 0, 0)"/>', theme)).toBeNull()
    expect(paintDark('<path fill="var(ring)"/>', theme)).toBeNull()
  })
})

describe('whether the share picture is drawn', () => {
  // sample theme values, in the notation the live theme holds
  const [black, white, grey, orange] = ['oklch(0 0 0)', 'oklch(1 0 0)', 'oklch(0.7 0 0)', 'oklch(0.6 0.1 40)']
  const dark = { background: black, foreground: white, mutedForeground: grey, ring: orange }
  const theme = { _id: 't', name: 't', dark }
  const logo = '<svg><path fill="var(--foreground)"/><path fill="var(--ring)"/></svg>'

  it('draws with a complete theme and a mark', () => {
    const parts = sharePictureParts(theme, logo)
    expect(parts).toEqual({
      ground: darkThemeHex(theme, 'background')!,
      ink: darkThemeHex(theme, 'foreground')!,
      quietInk: darkThemeHex(theme, 'mutedForeground')!,
      mark: paintDark(logo, theme)!
    })
    expect(parts?.mark).not.toContain('var(')
  })

  it.each(['background', 'foreground', 'mutedForeground'])('refuses a theme without %s', (field) => {
    // a mark that needs no colour, so only the picture's own colour is missing
    expect(sharePictureParts({ ...theme, dark: { ...dark, [field]: '' } }, '<svg></svg>')).toBeNull()
  })

  it('refuses when there is no theme', () => {
    expect(sharePictureParts(null, logo)).toBeNull()
  })

  it('refuses a mark that cannot be painted', () => {
    expect(sharePictureParts({ ...theme, dark: { ...dark, ring: '' } }, logo)).toBeNull()
  })

  it('refuses a mark that could not be read', () => {
    expect(sharePictureParts(theme, null)).toBeNull()
  })

  it('the picture route asks this, and answers a refusal with a 404 that is not stored', () => {
    expect(pictureSource).toContain('sharePictureParts(config?.userInterface?.theme, await getLogoMarkup(branding))')
    expect(pictureSource).toContain(
      "if (!parts) return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } })"
    )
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
    expect(graph[1]).toEqual({
      '@type': 'Organization',
      '@id': 'https://attalabs.dev/#organization',
      name: 'AttaLabs',
      url: 'https://attalabs.dev'
    })
  })
})
