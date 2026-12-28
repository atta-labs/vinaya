import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import type { CMSTheme } from '@vinaya/cms'
import { SIGNATURE, STATE_PANEL_STATES, STATUS_TABLE, ThemeProvider, ThemeSwitch, VINAYA_SITE_URL } from '@vinaya/ui'
import { act, type ReactElement } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { VinayaIntro } from '../../(site)/_components/hero-canvas/VinayaIntro'
import { FindingsGrid } from '../../(site)/brain/findings/_components/FindingsGrid'
import { MissionControlGrid } from '../../(site)/brain/mission-control/_components/MissionControlGrid'
import { Controls } from './controls/Controls'
import { SPECIMENS } from './controls/specimens'
import { pixels, shadowWords } from './look/lengths'
import { Look } from './look/Look'
import { PIECES } from './product/pieces'
import { DesignSystemFoot } from './shell/DesignSystemFoot'
import { DesignSystemShell } from './shell/DesignSystemShell'
import { RAIL } from './shell/PageRail'
import * as colourData from '../_data/colour-roles'
import * as controlsData from '../_data/controls'
import * as keptData from '../_data/kept'
import * as lookData from '../_data/look'
import * as navData from '../_data/nav'
import * as productData from '../_data/product'
import * as rulesData from '../_data/rules'
import { contrastOf, passes } from '../_lib/contrast'
import contrastFixture from '../_lib/contrast.fixture.json'
import { readSchemes } from '../_lib/theme-schemes'
import { inWords } from '../_lib/words'
import OldComponentsPage from '../components/page'
import OldFoundationsPage from '../foundations/page'
import GuidancePage, { metadata as guidanceMeta } from '../guidance/page'
import OverviewPage from '../page'
import ProductPage, { metadata as productMeta } from '../product/page'
import { HarnessHero } from '../../(site)/harness/_components/HarnessHero'
import { ELEMENT_ICONS } from '../../(site)/_components/icons/registry'

const { COLOUR_MEETINGS, COLOUR_ROLE_NAMES } = colourData
const { anchorOf, CONTROLS } = controlsData
const { KEPT } = keptData
const { CARVED } = lookData
const { DESIGN_SYSTEM_PAGES, LOOK } = navData
const { PIECES_SHOWN, PRODUCT_GROUPS } = productData
const { RULES } = rulesData

/* The layout, and the two pages that read the CMS, are drawn from their views: each only hands on what the CMS said. */

const THEMES = ['one', 'two'].map((id) => ({ _id: id, name: id, light: {}, dark: {} }) as unknown as CMSTheme)

const at = (href: string, page: ReactElement, themes = THEMES) =>
  new JSDOM(
    renderToStaticMarkup(
      <PathnameContext.Provider value={href}>
        <ThemeProvider theme={themes[0] ?? null} styleId='theme'>
          <DesignSystemShell mark='Vinaya' themes={themes} foot={<DesignSystemFoot />}>
            {page}
          </DesignSystemShell>
        </ThemeProvider>
      </PathnameContext.Provider>
    )
  ).window.document

const VIEWS: Record<string, ReactElement> = {
  '/design-system': <OverviewPage />,
  '/design-system/look': <Look themes={[]} />,
  '/design-system/product': <ProductPage />,
  '/design-system/controls': <Controls themes={[]} />,
  '/design-system/guidance': <GuidancePage />
}

const PAGES = Object.entries(VIEWS).map(([href, view]) => ({ href, page: at(href, view) }))
const pageOf = (href: string) => {
  const found = PAGES.find((each) => each.href === href)
  if (!found) throw new Error(`no page at ${href}`)
  return found.page
}

/** The class of the rows the rail replaces, as a selector writes it. */
const CSS_RAIL_REPLACES = RAIL.replaces.replace(':', '\\:')

/** What a picture holds is no part of the page's own outline. */
const outside = (elements: Iterable<Element>) => [...elements].filter((each) => !each.closest('[inert]'))

describe('the design system’s pages', () => {
  it('are the five the side navigation knows', () => {
    expect(PAGES.map(({ href }) => href)).toEqual(DESIGN_SYSTEM_PAGES.map(({ href }) => href))
    expect(DESIGN_SYSTEM_PAGES.map(({ name }) => name)).toEqual(['Overview', 'Look', 'Product', 'Controls', 'Guidance'])
  })

  it('have no page of decisions', () => {
    expect(existsSync(join(import.meta.dir, '../product/page.tsx'))).toBe(true)
    expect(existsSync(join(import.meta.dir, '../decisions'))).toBe(false)
  })

  it('say what the system is, not what it lacks', () => {
    const words = (value: unknown): string[] =>
      typeof value === 'string'
        ? [value]
        : value !== null && typeof value === 'object'
          ? Object.values(value).flatMap(words)
          : []
    const said = [colourData, controlsData, keptData, lookData, navData, productData, rulesData].flatMap((data) =>
      words({ ...data })
    )
    expect(said).toContain('Bento')
    const faults =
      /known gap|not built|not yet|nothing yet|does not work|falls? short|mislead|missing|weak|wrong|gave up|no code uses|no automatic check/i
    expect(said.filter((each) => faults.test(each))).toEqual([])
  })

  it('name themselves in the browser’s tab', () => {
    expect(productMeta.title).toBe('Product · Vinaya design system')
    expect(guidanceMeta.title).toBe('Guidance · Vinaya design system')
  })

  it('answer their old addresses with the new ones', () => {
    const movedTo = (page: () => void) => {
      try {
        page()
      } catch (moved) {
        return (moved as { digest?: string }).digest?.split(';')[2]
      }
      return undefined
    }
    expect(movedTo(OldFoundationsPage)).toBe('/design-system/look')
    expect(movedTo(OldComponentsPage)).toBe('/design-system/controls')
  })

  for (const { href, page } of PAGES)
    describe(href, () => {
      it('has one main title, and skips no level under it', () => {
        expect(page.querySelectorAll('main')).toHaveLength(1)
        expect(page.querySelectorAll('h1')).toHaveLength(1)
        const levels = outside(page.querySelectorAll('main :is(h1, h2, h3, h4, h5, h6)')).map((h) =>
          Number(h.tagName[1])
        )
        expect(levels[0]).toBe(1)
        for (const [i, level] of levels.entries()) expect(level - (levels[i - 1] ?? 0)).toBeLessThanOrEqual(1)
      })

      it('shows every page in its side navigation, and marks this one', () => {
        const nav = page.querySelector('nav[aria-label="Design system"]')
        const links = [...(nav?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))
        for (const each of DESIGN_SYSTEM_PAGES) expect(links).toContain(each.href)
        for (const each of [
          ...LOOK.map(({ id }) => `look#${id}`),
          ...PRODUCT_GROUPS.map(({ id }) => `product#${id}`),
          ...KEPT.map(({ id }) => `guidance#${id}`)
        ])
          expect(links).toContain(`/design-system/${each}`)
        const here = [...(nav?.querySelectorAll('[aria-current="page"]') ?? [])]
        expect(here.map((a) => a.getAttribute('href'))).toEqual([href])
      })

      it('fills one row of the side navigation: the deepest one being read', () => {
        const nav = page.querySelector('nav[aria-label="Design system"]')
        const filled = [...(nav?.querySelectorAll('[data-active]') ?? [])]
        const marked = [...(nav?.querySelectorAll('[aria-current]') ?? [])]
        expect(filled).toHaveLength(1)
        expect(filled[0]).toBe(marked.at(-1))
      })

      it('lists its deepest rows in the side navigation only where the rail does not show', () => {
        const nav = page.querySelector('nav[aria-label="Design system"]')
        const rail = page.querySelector('nav[aria-label="On this page"]')?.closest('.sticky')
        expect([...(rail?.classList ?? [])]).toEqual(expect.arrayContaining(['hidden', RAIL.shown]))
        // one width for the rail and all that gives way to it
        const widths = Object.values(RAIL).flatMap((each) => each.split(' ').filter((one) => one.includes(':')))
        expect(new Set(widths.map((each) => each.split(':')[0])).size).toBe(1)
        const beside = [...(nav?.querySelectorAll('a') ?? [])].filter((a) => !a.closest(`ul.${CSS_RAIL_REPLACES}`))
        expect(beside.map((a) => a.getAttribute('href'))).toEqual(
          DESIGN_SYSTEM_PAGES.flatMap((each) => [
            each.href,
            ...(each.open ? each.sections.filter(({ under }) => !under).map(({ id }) => `${each.href}#${id}`) : [])
          ])
        )
      })

      it('fills one row beside the rail too: the deepest one still listed', () => {
        const nav = page.querySelector('nav[aria-label="Design system"]')
        const beside = [...(nav?.querySelectorAll('a') ?? [])].filter((a) => !a.closest(`ul.${CSS_RAIL_REPLACES}`))
        const filled = beside.filter((a) => a.hasAttribute('data-active') || a.classList.contains(RAIL.fill))
        expect(filled).toHaveLength(1)
        expect(filled[0]).toBe(beside.filter((a) => a.hasAttribute('aria-current')).at(-1))
      })

      it('has a place for every anchor its rail, and any link on it, points at', () => {
        const rail = [...page.querySelectorAll('nav[aria-label="On this page"] a')].map((a) => a.getAttribute('href'))
        const sections = DESIGN_SYSTEM_PAGES.find((each) => each.href === href)?.sections ?? []
        expect(rail).toEqual(sections.map(({ id }) => `#${id}`))
        for (const a of page.querySelectorAll('a[href*="#"]')) {
          const [path, id = ''] = (a.getAttribute('href') ?? '').split('#')
          const target = path === '' ? page : PAGES.find((each) => each.href === path)?.page
          if (target)
            expect([a.getAttribute('href'), target.getElementById(id) !== null]).toEqual([a.getAttribute('href'), true])
        }
      })

      it('has no id twice, and a name for every table and every row of tabs', () => {
        const ids = [...page.querySelectorAll('[id]')].map(({ id }) => id)
        expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
        for (const each of page.querySelectorAll('main :is(table, [role="tablist"])'))
          expect(each.getAttribute('aria-label')).toBeTruthy()
        for (const button of page.querySelectorAll('main button'))
          expect(button.getAttribute('aria-label') || button.textContent?.trim()).toBeTruthy()
      })
    })
})

describe('the design system’s own chrome', () => {
  const linksOf = (within: Element | null | undefined) =>
    [...(within?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))
  const LOOK_NAME = 'Look: theme, surface and scheme'
  const switches = (page: Document) => [...page.querySelectorAll(`button[aria-label="${LOOK_NAME}"]`)]

  it('stands outside the site’s layout', () => {
    expect(existsSync(join(import.meta.dir, '../layout.tsx'))).toBe(true)
    expect(existsSync(join(import.meta.dir, '../../(site)/design-system/layout.tsx'))).toBe(false)
  })

  for (const { href, page } of PAGES)
    describe(href, () => {
      const bar = page.querySelector('header:not(main *)')
      const back = bar?.querySelector('a[href="/"]')

      it('has one bar: the way back, its name, the five pages with this one marked, and nothing of the site’s', () => {
        expect(page.querySelectorAll('header:not(main *)')).toHaveLength(1)
        const pages = DESIGN_SYSTEM_PAGES.map((each) => each.href)
        expect(linksOf(bar)).toEqual(['/', '/design-system', ...pages])
        expect(back?.getAttribute('aria-label')).toBe('Back to Vinaya')
        expect(back?.textContent).toContain('Vinaya')
        const nav = bar?.querySelector('nav[aria-label="Design system pages"]')
        expect([...(nav?.querySelectorAll('a') ?? [])].map((a) => a.textContent)).toEqual(
          DESIGN_SYSTEM_PAGES.map(({ name }) => name)
        )
        expect([...(bar?.querySelectorAll('[aria-current]') ?? [])].map((a) => a.getAttribute('href'))).toEqual([href])
        expect(page.querySelector('nav[aria-label="Main"]')).toBeNull()
        expect(bar?.textContent).not.toMatch(/Factory|Harness|Brain|Docs/)
      })

      it('stands its two words in line boxes of one height, centred on the bar’s whole height', () => {
        const words = [back, bar?.querySelector('a[href="/design-system"]')]
        for (const each of words) expect(each?.classList.contains('text-sm')).toBe(true)
        expect(words[0]?.parentElement).toBe(words[1]?.parentElement ?? null)
        expect(words[0]?.parentElement?.classList.contains('items-center')).toBe(true)
        expect(bar?.firstElementChild?.classList.contains('border-b-0')).toBe(true)
        expect(bar?.firstElementChild?.classList.contains('border-b')).toBe(false)
      })

      it('has one button for the look and no light and dark toggle beside it', () => {
        const found = [...(bar?.querySelectorAll('button') ?? [])]
        expect(found.map((button) => button.getAttribute('aria-label'))).toEqual([
          LOOK_NAME,
          'Open Design system navigation'
        ])
        expect(found[0]?.getAttribute('aria-expanded')).toBe('false')
      })

      it('shows the menu button only where the side navigation is hidden, and always one of the two', () => {
        const classes = (each: Element | null | undefined) => (each?.className ?? '').split(/\s+/)
        const menu = classes(bar?.querySelector('button[aria-label="Open Design system navigation"]'))
        const side = classes(page.querySelector('nav[aria-label="Design system"]')?.closest('.sticky'))
        expect(menu).toContain('md:hidden')
        expect(side).toContain('hidden')
        expect(side).toContain('md:block')
        // the pages in the middle of the bar come later still, so they never stand beside the menu button
        expect(classes(bar?.querySelector('nav[aria-label="Design system pages"]'))).toContain('lg:flex')
      })

      it('ends on one quiet line, not on the site’s footer', () => {
        const feet = [...page.querySelectorAll('footer:not(main *)')]
        expect(feet).toHaveLength(1)
        expect(linksOf(feet[0])).toEqual(['/'])
        expect(feet[0]?.querySelector('a')?.textContent).toBe(`Back to ${new URL(VINAYA_SITE_URL).host}`)
        expect(feet[0]?.lastElementChild?.textContent).toBe(`© ${new Date().getFullYear()} AttaLabs`)
        expect(feet[0]?.childElementCount).toBe(2)
      })
    })

  it('keeps the look’s button with a single theme: the surface and the scheme are still a choice', () => {
    expect(switches(at('/design-system', <OverviewPage />, THEMES.slice(0, 1)))).toHaveLength(1)
  })
})

describe('the compact theme, surface and scheme switch', () => {
  /* a page of its own for these tests, taken away after them, so no other test finds a browser */
  const page = new JSDOM('<!doctype html><html data-theme="light"><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true
  }).window
  const still = { matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }
  class Never {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const values: Record<string, unknown> = {
    window: page,
    document: page.document,
    navigator: page.navigator,
    localStorage: page.localStorage,
    getComputedStyle: page.getComputedStyle.bind(page),
    requestAnimationFrame: page.requestAnimationFrame.bind(page),
    cancelAnimationFrame: page.cancelAnimationFrame.bind(page),
    IntersectionObserver: Never,
    ResizeObserver: Never,
    IS_REACT_ACT_ENVIRONMENT: true
  }
  for (const name of ['Node', 'Element', 'HTMLElement', 'SVGElement', 'MutationObserver', 'Event', 'FocusEvent'])
    values[name] = (page as unknown as Record<string, unknown>)[name]
  const before = new Map(Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  const themes = ['one', 'two'].map((id) => ({ _id: id, name: id, light: {}, dark: {} }) as unknown as CMSTheme)
  let root: Root

  beforeAll(() => {
    // jsdom lays nothing out, so it says everything is hidden; here everything drawn can take the focus
    Object.assign(page.Element.prototype, { checkVisibility: () => true, scrollIntoView: () => undefined })
    page.matchMedia = ((media: string) => ({ media, ...still })) as unknown as typeof page.matchMedia
    for (const [name, value] of Object.entries(values))
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  })
  afterAll(() => {
    for (const [name, was] of before) {
      if (was) Object.defineProperty(globalThis, name, was)
      else delete (globalThis as Record<string, unknown>)[name]
    }
  })
  beforeEach(async () => {
    const { createRoot } = await import('react-dom/client')
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () =>
      root.render(
        <ThemeProvider theme={themes[0] ?? null} styleId='theme'>
          <ThemeSwitch variant='compact' themes={themes} />
          <ThemeSwitch variant='compact' themes={themes} />
        </ThemeProvider>
      )
    )
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
  })

  const triggers = () => [...document.querySelectorAll<HTMLElement>('[data-slot=theme-switch-trigger]')]
  const trigger = () => triggers()[0] as HTMLElement
  const panel = () => document.querySelector('[data-slot=theme-switch-panel]')
  const options = (group: string) =>
    [...(panel()?.querySelectorAll(`[aria-label=${group}] [role=radio]`) ?? [])].map((o) =>
      o.getAttribute('aria-label')
    )
  const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)))
  const send = async (on: Element, type: string, init: MouseEventInit = {}) => {
    await act(async () => {
      on.dispatchEvent(new page.MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
    })
  }
  const key = async (name: string) => {
    const on = document.activeElement ?? document.body
    await act(async () => {
      on.dispatchEvent(new page.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
      on.dispatchEvent(new page.KeyboardEvent('keyup', { key: name, bubbles: true, cancelable: true }))
    })
  }

  it('opens for a pointer that rests on it and closes a moment after it leaves', async () => {
    await send(trigger(), 'mousemove')
    await wait(200)
    expect(panel()?.getAttribute('aria-label')).toBe('Look: theme, surface and scheme')
    expect(
      [...(panel()?.querySelectorAll('[role=radiogroup]') ?? [])].map((g) => g.getAttribute('aria-label'))
    ).toEqual(['Theme', 'Surface', 'Scheme'])
    // what a first-time visitor reads without pointing at anything
    expect([...(panel()?.querySelectorAll('[data-now]') ?? [])].map((each) => each.textContent)).toEqual([
      'one',
      'Titanium',
      'Light'
    ])
    expect(options('Theme')).toEqual(['one', 'two'])
    expect(options('Surface')).toEqual(['Titanium', 'Brushed aluminium', 'Flat'])
    expect(options('Scheme')).toEqual(['Light', 'Dark'])
    // it wears the material a pick of surface changes, over a fill of its own
    expect(panel()?.className).toContain('texture-titanium-toned')
    // the panel never fades, so nothing under it shows through
    expect(panel()?.className).toContain('bg-popover')
    expect(panel()?.className).not.toMatch(/transition-(\[opacity|opacity)/)
    // its click changes nothing: pointing has already opened it
    await send(trigger(), 'click', { detail: 1 })
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    await send(document.body, 'mousemove')
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    await wait(400)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
  })

  it('opens from the keyboard with the focus inside, and Escape gives it back', async () => {
    trigger().focus()
    await send(trigger(), 'click', { detail: 0 })
    await wait(100)
    expect(panel()?.contains(document.activeElement)).toBe(true)
    expect(document.querySelector('[data-slot=tooltip-content]')?.textContent).toBe('one')
    await key('Escape')
    await wait(100)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())
  })

  it('switches the page between light and dark, and keeps the pick', async () => {
    await send(trigger(), 'click', { detail: 0 })
    await wait(100)
    const pick = (id: string) =>
      send(panel()?.querySelector(`[aria-label=Scheme] [data-value=${id}]`) as Element, 'click', { detail: 0 })
    for (const id of ['dark', 'light']) {
      await pick(id)
      expect(document.documentElement.getAttribute('data-theme')).toBe(id)
      expect(document.cookie).toContain(`=${id}`)
      const checked = [...(panel()?.querySelectorAll('[aria-label=Scheme] [data-checked]') ?? [])]
      expect(checked.map((each) => each.getAttribute('data-value'))).toEqual([id])
    }
  })

  it('shows in one switch what was picked in another', async () => {
    const [first, second] = triggers() as [HTMLElement, HTMLElement]
    await send(first, 'click', { detail: 0 })
    await wait(100)
    await send(panel()?.querySelector('[data-value=flat]') as Element, 'click', { detail: 1 })
    expect(document.documentElement.getAttribute('data-material')).toBe('flat')
    await send(first, 'click', { detail: 0 })
    await wait(100)
    await send(second, 'click', { detail: 0 })
    await wait(100)
    expect(panel()?.querySelector('[data-value=flat]')?.hasAttribute('data-checked')).toBe(true)
  })
})

describe('the Overview', () => {
  const page = pageOf('/design-system')

  it('opens the four other pages', () => {
    const doors = [...page.querySelectorAll('main a')].map((a) => a.getAttribute('href'))
    expect(doors).toEqual(DESIGN_SYSTEM_PAGES.slice(1).map(({ href }) => href))
  })

  it('counts its rules from the list itself', () => {
    const title = `${inWords(RULES.length)} rules`
    expect(page.getElementById('four-rules-title')?.textContent).toBe(title)
    expect(DESIGN_SYSTEM_PAGES[0]?.sections.find(({ id }) => id === 'four-rules')?.name).toBe(title)
    expect([inWords(8), inWords(10), inWords(20), inWords(64)]).toEqual(['Eight', 'Ten', 'Twenty', 'Sixty-four'])
  })
})

describe('the Guidance page', () => {
  const page = pageOf('/design-system/guidance')
  const root = join(import.meta.dir, '../../../../../..')
  const paths = KEPT.flatMap(({ keepers }) => keepers.flatMap((each) => each.paths))

  it('names only files the repository holds, each once', () => {
    expect(paths.length).toBeGreaterThan(0)
    expect(paths.filter((path) => !existsSync(join(root, path)))).toEqual([])
    expect(paths.filter((path, i) => paths.indexOf(path) !== i)).toEqual([])
  })

  it('shows every group as a section of the page, and every row with its name and its paths', () => {
    expect(page.querySelector('main h1')?.textContent).toContain('Guidance')
    expect(page.querySelector('main h1')?.textContent).toContain('How the look is kept')
    expect(DESIGN_SYSTEM_PAGES.at(-1)?.sections.map(({ id }) => id)).toEqual(KEPT.map(({ id }) => id))
    for (const { id, name, keepers } of KEPT) {
      const group = page.getElementById(id)
      expect(group?.querySelector('h2')?.textContent).toBe(name)
      const rows = [...(group?.querySelectorAll('[data-slot=row-panel] li') ?? [])]
      expect(rows.map((row) => row.querySelector('h3')?.textContent)).toEqual(keepers.map((each) => each.name))
      expect(rows.map((row) => [...row.querySelectorAll('[data-paths] > *')].map((path) => path.textContent))).toEqual(
        keepers.map((each) => [...each.paths])
      )
    }
  })

  it('opens every path on GitHub, as the main branch has it, in a new tab', () => {
    const links = [...page.querySelectorAll('main [data-paths] > a')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(
      paths.map((path) => `https://github.com/atta-labs/vinaya/blob/main/${path}`)
    )
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toContain('noreferrer')
    }
  })

  it('says how many files the check’s baseline lists as the baseline itself has it', () => {
    const { baseline } = JSON.parse(readFileSync(join(root, 'scripts/vinaya-checks/ui-rules.baseline.json'), 'utf8'))
    const line = KEPT.flatMap(({ keepers }) => keepers).find(({ paths }) =>
      paths.includes('scripts/vinaya-checks/ui-rules.baseline.json')
    )?.does
    expect(Object.keys(baseline)).toEqual([])
    expect(line).toContain('It lists no file today.')
  })

  it('gives every skill its twin, and both print one text', () => {
    const skills = paths.filter((path) => path.startsWith('.agents/skills/'))
    expect(skills.length).toBeGreaterThan(0)
    for (const skill of skills) {
      const twin = skill.replace('.agents/', '.claude/')
      expect(paths).toContain(twin)
      expect(readFileSync(join(root, twin), 'utf8')).toContain(`!\`cat ${skill}\``)
    }
  })

  describe('gives Claude Code and Codex one text', () => {
    const agentFilesIn = (folder: string): string[] =>
      readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
        const path = `${folder}/${entry.name}`
        if (entry.isDirectory())
          return /^(node_modules|\.next|\.turbo|dist)$/.test(entry.name) ? [] : agentFilesIn(path)
        return entry.name === 'AGENTS.md' ? [path] : []
      })
    const homes = ['apps/vinaya-portal', 'apps/vinaya-studio', 'packages/ui', 'packages/cms']
    const agentFiles = homes.flatMap(agentFilesIn)
    const uiFiles = (folder: string) =>
      readdirSync(join(root, folder))
        .filter((name) => name.startsWith('ui-'))
        .map((name) => (name.endsWith('.md') ? `${folder}/${name}` : `${folder}/${name}/SKILL.md`))
    const guidance = [...uiFiles('.claude/rules'), ...uiFiles('.agents/skills')]

    it('includes every AGENTS.md in a CLAUDE.md beside it', () => {
      expect(agentFiles).toEqual(expect.arrayContaining(homes.map((home) => `${home}/AGENTS.md`)))
      const alone = agentFiles.filter((path) => {
        const beside = join(root, path.replace(/AGENTS\.md$/, 'CLAUDE.md'))
        return !existsSync(beside) || !readFileSync(beside, 'utf8').split('\n').includes('@AGENTS.md')
      })
      expect(alone).toEqual([])
    })

    it('names every UI rule and every UI skill in an AGENTS.md, and lists it here', () => {
      const said = agentFiles.map((path) => readFileSync(join(root, path), 'utf8')).join('\n')
      expect(guidance.length).toBeGreaterThan(0)
      expect(guidance.filter((path) => !said.includes(path))).toEqual([])
      expect(guidance.filter((path) => !paths.includes(path))).toEqual([])
    })
  })
})

/** The blocks of a page's sheet: the name on each, and whether anything stands beside it. */
const blocksOf = (page: Document) =>
  [...page.querySelectorAll('[data-block]')].map((block) => ({
    id: block.id,
    name: block.querySelector(':is(h2, h3)')?.textContent,
    drawn: (block.querySelector('[data-specimen]')?.childElementCount ?? 0) > 0
  }))

describe('the Product page', () => {
  const page = pageOf('/design-system/product')

  it('shows every piece in its list, in order, each with its specimen', () => {
    expect(blocksOf(page)).toEqual(PIECES_SHOWN.map(({ id, name }) => ({ id, name, drawn: true })))
    expect(Object.keys(PIECES).sort()).toEqual(PIECES_SHOWN.map(({ id }) => id as string).sort())
    expect(new Set(PIECES_SHOWN.map(({ id }) => id)).size).toBe(PIECES_SHOWN.length)
  })

  it('numbers every piece in its group, from the list itself', () => {
    const eyebrows = [...page.querySelectorAll('[data-block]')].map((block) => block.querySelector('p')?.textContent)
    expect(eyebrows).toEqual(
      PRODUCT_GROUPS.flatMap(({ name, pieces }) =>
        pieces.map((_, at) => `${String(at + 1).padStart(2, '0')} · ${name}`)
      )
    )
  })

  it('has four groups, the layout first and the bento first in it, and still answers their old addresses', () => {
    expect(PRODUCT_GROUPS.map(({ name }) => name)).toEqual(['Layout', 'Harness', 'Brain', 'Data'])
    expect(PIECES_SHOWN.slice(0, 2).map(({ name }) => name)).toEqual(['Bento', 'Showcase panel'])
    expect(page.querySelector('#layout > #page')).not.toBeNull()
    expect(page.querySelector('#bento-grid + #bento h3')?.textContent).toBe('Bento')
    const controls = pageOf('/design-system/controls')
    expect(controls.querySelector('main a[href="/design-system/product#bento"]')).not.toBeNull()
  })

  it('lists every piece in the side navigation while it is read, and on no other page', () => {
    const listed = (from: Document) =>
      [...from.querySelectorAll('nav[aria-label="Design system"] a')].map((a) => a.getAttribute('href'))
    for (const { id } of PIECES_SHOWN) {
      expect(listed(page)).toContain(`/design-system/product#${id}`)
      for (const other of ['/design-system', '/design-system/look', '/design-system/controls'])
        expect(listed(pageOf(other))).not.toContain(`/design-system/product#${id}`)
    }
  })

  it('draws both page heads with no second main title', () => {
    const head = page.getElementById('page-head')
    expect(head?.querySelectorAll('header')).toHaveLength(2)
    expect(head?.querySelector('h1')).toBeNull()
    for (const title of ['From plan to merge.', 'Mission Control']) expect(head?.textContent).toContain(title)
  })

  it('shows the landing’s six product cards in the bento, each one link with its name, its line and its picture', () => {
    const cardsOf = (from: ParentNode) =>
      [...from.querySelectorAll('[data-slot=showcase-grid] > a')].map((card) => ({
        name: card.querySelector('h3')?.textContent,
        line: card.querySelector('p')?.textContent,
        drawn: (card.querySelector('div[aria-hidden]')?.textContent ?? '').length > 0
      }))
    const cards = cardsOf(page.querySelector('#bento figure:first-of-type') ?? page.createElement('div'))
    expect(cards.map(({ name }) => name)).toEqual([
      'Vinaya Harness',
      'Vinaya Factory',
      'Vinaya Brain',
      'Vinaya Log',
      'Vinaya Engine',
      'Log SDK'
    ])
    expect(cards.map(({ drawn }) => drawn)).toEqual(cards.map(() => true))
    // the landing's own cards, word for word
    expect(cards).toEqual(cardsOf(new JSDOM(renderToStaticMarkup(<VinayaIntro />)).window.document))
    // from here each leads to the landing's section, or to the Factory's own page
    const links = [...page.querySelectorAll('#bento a')].map((link) => link.getAttribute('href'))
    expect(links).toEqual([
      '/#part-harness',
      '/factory',
      '/#part-brain',
      '/#part-log',
      '/#part-engine',
      '/#part-log-sdk'
    ])
  })

  it('draws the shapes on shared lines with the pages’ own components and words', () => {
    const drawn = (id: string, slot: string) => page.querySelector(`#${id} [data-specimen] [data-slot=${slot}]`)
    expect(drawn('rule-strip', 'rule-strip')?.querySelectorAll('ol > li h4')).toHaveLength(4)
    expect(drawn('paired-lists', 'paired-lists')?.querySelectorAll('[data-slot=card] li')).toHaveLength(10)
    expect(drawn('row-panel', 'row-panel')?.querySelectorAll('li > h4 + p')).toHaveLength(3)
    expect(drawn('footed-cards', 'footed-cards')?.querySelectorAll('li > a')).toHaveLength(4)
    const band = drawn('command-band', 'command-band')
    expect(band?.querySelector('h4')?.textContent).toBe('One command, twice')
    expect(band?.querySelectorAll('li > button + [data-slot=copy-status] + p')).toHaveLength(2)
    // the gates' address before they were rows
    expect(page.querySelector('#choice-tiles + #row-panel')).not.toBeNull()
  })

  it('says the same words as the pages its tiles and heads come from', () => {
    const said = (page: ReactElement) => new JSDOM(renderToStaticMarkup(page)).window.document
    const text = (all: Iterable<Element>) => [...all].map(({ textContent }) => textContent)
    const findings = text(said(<FindingsGrid />).querySelectorAll('h3, h3 ~ p'))
    for (const each of text(page.querySelectorAll('#bento figure:last-of-type :is(h3, h3 ~ p)')))
      expect(findings).toContain(each)
    const harness = said(<HarnessHero />)
    const [head] = page.querySelectorAll('#page-head header')
    for (const each of [harness.querySelector('h1'), harness.querySelector('h1 ~ p')]) {
      expect(each?.textContent).toBeTruthy()
      expect(head?.textContent).toContain(each?.textContent ?? '')
    }
    const mission = said(<MissionControlGrid />).querySelector('header')
    expect(page.querySelectorAll('#page-head header')[1]?.textContent).toBe(mission?.textContent ?? '')
  })

  it('names every state in words', () => {
    const wordsOf = (id: string) => page.querySelector(`#${id} [data-specimen]`)?.textContent
    for (const word of ['Idle', 'Working', 'Done', 'Sent back']) expect(wordsOf('station-tile')).toContain(word)
    const marks = [...page.querySelectorAll('#status-mark [data-slot=status-mark]')]
    expect(marks.map((mark) => [mark.getAttribute('data-kind'), mark.textContent])).toEqual(
      Object.entries(STATUS_TABLE).flatMap(([kind, states]) => Object.values(states).map(({ word }) => [kind, word]))
    )
  })

  it('shows a score in each of its tones, and the states that stand in its place', () => {
    for (const variant of ['plain', 'pill']) {
      const marks = [...page.querySelectorAll(`#score-badge [data-slot=score-badge][data-variant=${variant}]`)]
      expect(marks.map((mark) => (mark.querySelector('.sr-only') ?? mark).textContent)).toEqual([
        '5 of 5 right',
        '3 of 5 right',
        '0 of 5 right',
        'Stopped',
        'Ran out of time',
        'Not run'
      ])
    }
  })

  it('compares three models on six cases in two groups, one row open', () => {
    const table = page.querySelector('#comparison-table table')
    expect(table?.querySelectorAll('th[scope=col]')).toHaveLength(4)
    expect(table?.querySelectorAll('td[rowspan] ul[aria-label] > li')).toHaveLength(4)
    expect(table?.querySelector('[data-slot=score-badge]:not([data-variant=plain])')).toBeNull()
    expect(table?.querySelectorAll('th[scope=rowgroup]')).toHaveLength(2)
    expect(table?.querySelectorAll('th[scope=row]')).toHaveLength(6)
    // under it, one of ten columns, whose names are whole
    const many = page.querySelectorAll('#comparison-table table')[1]
    expect(many?.querySelectorAll('th[scope=col]')).toHaveLength(11)
    for (const id of ['comparison-table', 'row-that-opens']) {
      const open = page.querySelector(`#${id} th[scope=row] > button[aria-expanded=true]`)
      expect(page.getElementById(open?.getAttribute('aria-controls') ?? '')?.textContent).toBeTruthy()
    }
  })

  it('shows one screen of the app and the six states it can be put in', () => {
    const states = page.getElementById('screen-states')
    const options = [...(states?.querySelectorAll('[role=group][aria-label="State of the screen"] button') ?? [])]
    expect(options.map(({ textContent }) => textContent)).toEqual(
      Object.values(STATE_PANEL_STATES).map(({ word }) => word)
    )
    expect(
      options.filter((each) => each.getAttribute('aria-pressed') === 'true').map(({ textContent }) => textContent)
    ).toEqual(['Empty'])
    expect(states?.querySelectorAll('[data-slot=chrome-frame]')).toHaveLength(1)
    const panels = [...(states?.querySelectorAll('[data-slot=state-panel]') ?? [])]
    // an empty board has nothing at work, so it listens in place of a state panel
    expect(panels).toHaveLength(0)
    expect(states?.querySelectorAll('[data-board-empty=empty] [data-slot=listening]')).toHaveLength(1)
  })
})

describe('Look, Carved', () => {
  const carved = pageOf('/design-system/look').getElementById('carved')

  it('shows the mark at rest, and one in a link that fire cuts, with a way to run it again', () => {
    const marks = [...(carved?.querySelectorAll('[data-slot=engraved-mark]') ?? [])]
    expect(marks.map((mark) => [mark.getAttribute('data-state'), mark.closest('a') !== null])).toEqual([
      ['engraved', false],
      ['bare', true]
    ])
    expect(carved?.querySelector('button[aria-label="Replay the fire"]')).not.toBeNull()
    for (const { name, line } of [CARVED.rest, CARVED.live]) {
      expect(carved?.textContent).toContain(name)
      expect(carved?.textContent).toContain(line)
    }
  })
})

describe('the Controls page', () => {
  const page = pageOf('/design-system/controls')

  it('shows each look of the tabs', () => {
    const lists = [...page.querySelectorAll('#tabs [role=tablist]')]
    expect(lists.map((list) => list.getAttribute('data-variant'))).toEqual(['underline', 'text', 'text', 'steps'])
    expect(lists[2]?.querySelectorAll('[role=tab]')).toHaveLength(9)
  })

  it('shows every control in its list, in order, each with its specimen', () => {
    expect(blocksOf(page)).toEqual(CONTROLS.map(({ name }) => ({ id: anchorOf(name), name, drawn: true })))
    expect(Object.keys(SPECIMENS).sort()).toEqual(CONTROLS.map(({ name }) => name as string).sort())
  })

  it('lists every control in the side navigation while it is read, and on no other page', () => {
    const listed = (from: Document) =>
      [...from.querySelectorAll('nav[aria-label="Design system"] a[href^="/design-system/controls#"]')].map((a) => ({
        href: a.getAttribute('href'),
        name: a.textContent
      }))
    const controls = CONTROLS.map(({ name }) => ({ href: `/design-system/controls#${anchorOf(name)}`, name }))
    expect(listed(page)).toEqual([...controls, { href: '/design-system/controls#keyboard', name: 'By keyboard' }])
    for (const other of ['/design-system', '/design-system/look', '/design-system/product'])
      expect(listed(pageOf(other))).toEqual([])
  })

  it('shows the toggle group with one item on in each', () => {
    const groups = [...page.querySelectorAll('#togglegroup [role=radiogroup]')]
    expect(groups).toHaveLength(5)
    for (const group of groups) expect(group.querySelectorAll('[role=radio][aria-checked=true]')).toHaveLength(1)
  })

  it('fills the control in view in the side navigation, not the page’s own row', () => {
    const filled = [...page.querySelectorAll('nav[aria-label="Design system"] [data-active]')]
    expect(filled.map((a) => a.getAttribute('href'))).toEqual([`/design-system/controls#${anchorOf(CONTROLS[0].name)}`])
  })

  it('fills the page’s own row where the rail lists the controls', () => {
    const row = page.querySelector('nav[aria-label="Design system"] a[href="/design-system/controls"]')
    expect(row?.classList.contains(RAIL.fill)).toBe(true)
    expect(
      [...(row?.children ?? [])].map(({ textContent, classList }) => [textContent, classList.contains('hidden')])
    ).toEqual([
      ['Controls', false],
      ['Controls', true]
    ])
  })

  it('has one keyboard table, with a row for each control that has keys', () => {
    const rows = [...page.querySelectorAll('#keyboard tbody th')].map((row) => row.textContent)
    expect(rows).toEqual(
      (CONTROLS as readonly controlsData.Control[]).filter(({ keys }) => keys).map(({ name }) => name)
    )
  })
})

describe('the look', () => {
  it('stands on one page in the order of the side navigation, material first', () => {
    const page = pageOf('/design-system/look')
    const order = LOOK.map(({ id }) => id as string)
    expect(order[0]).toBe('materials')
    expect([...page.querySelectorAll('main [id]')].map(({ id }) => id).filter((id) => order.includes(id))).toEqual(
      order
    )
  })

  it('shows every drawing of the registry, with nothing to press first', () => {
    const icons = pageOf('/design-system/look').getElementById('icons')
    const shown = [...(icons?.querySelectorAll('[data-icon]') ?? [])].map((each) => each.getAttribute('data-icon'))
    expect(shown).toEqual(Object.keys(ELEMENT_ICONS))
    expect(icons?.querySelectorAll('button')).toHaveLength(0)
  })

  it('names the icons’ easing by its own value', () => {
    expect(pageOf('/design-system/look').getElementById('motion')?.textContent).toContain(
      `cubic-bezier(${SIGNATURE.join(', ')})`
    )
  })

  it('shows each material on a plate the visitor’s pick does not reach', () => {
    const plates = [...pageOf('/design-system/look').querySelectorAll('#material-three [data-swatch]')]
    expect(plates.map((plate) => plate.getAttribute('data-texture'))).toEqual(['titanium', 'aluminium', null])
    expect(plates[0]?.className).toContain('texture-titanium-toned')
    expect(plates[1]?.className).toContain('texture-aluminium-toned')
    expect(plates[2]?.className).not.toContain('texture-')
  })

  it('reads a length and a shadow as the theme writes them', () => {
    expect([pixels('0.625rem'), pixels('4px'), pixels('')]).toEqual([10, 4, null])
    expect(shadowWords('0 1px 2px 0 color-mix(in oklab, var(--shadow-color) 5%, transparent)')).toBe('0 1px 2px 0, 5%')
    expect(shadowWords(undefined)).toBe('–')
  })
})

/* The theme the site was drawn for, as the live page gives it: the values the numbers below were measured on. */
const { light: LIGHT, dark: DARK, edge: EDGE } = contrastFixture

describe('contrast', () => {
  it('measures the pairs as they were measured by hand', () => {
    expect(contrastOf(LIGHT.foreground, LIGHT.background)).toBe(19.86)
    expect(contrastOf(LIGHT['muted-foreground'], LIGHT.muted)).toBe(6.36)
    expect(contrastOf(LIGHT['primary-foreground'], LIGHT.primary)).toBe(16.91)
    expect(contrastOf(LIGHT.warning, LIGHT.background)).toBe(1.64)
    expect(contrastOf(LIGHT.ring, LIGHT.background)).toBe(3.17)
    expect(contrastOf(LIGHT.ring, LIGHT.sidebar)).toBe(2.99)
    expect(contrastOf(DARK.foreground, DARK.background)).toBe(19.32)
    expect(contrastOf(DARK.ring, DARK.background)).toBe(6.16)
    expect(contrastOf(DARK['success-foreground'], DARK.success)).toBe(3.48)
  })

  it('lays a see-through colour over its ground first', () => {
    expect(contrastOf(LIGHT.border, LIGHT.background)).toBe(1.25)
    expect(contrastOf(LIGHT.input, LIGHT.background)).toBe(1.4)
    expect(contrastOf(DARK.border, DARK.background)).toBe(1.21)
  })

  it('never rounds up, and says nothing of what is not a colour', () => {
    expect(contrastOf(EDGE.white, EDGE.black)).toBe(21)
    expect(passes(4.49, 'text')).toBe(false)
    expect(passes(2.99, 'shape')).toBe(false)
    expect(passes(3, 'shape')).toBe(true)
    expect(contrastOf('linear-gradient(red, blue)', LIGHT.background)).toBeNull()
    expect(contrastOf(undefined, LIGHT.background)).toBeNull()
    expect(contrastOf(EDGE['missing-hue'], LIGHT.background)).toBeGreaterThan(1)
  })
})

describe('the live theme', () => {
  const css = (values: Record<string, string>) =>
    Object.entries(values)
      .map(([name, value]) => `--${name}: ${value};`)
      .join(' ')
  const themed = (scheme: string) =>
    new JSDOM(
      `<html data-theme="${scheme}"><head><style id="theme">:root { ${css(LIGHT)} } :root[data-theme="dark"], .dark { ${css(DARK)} }</style></head></html>`
    ).window.document

  for (const scheme of ['light', 'dark'])
    it(`gives both schemes on a ${scheme} page`, () => {
      const { light, dark } = readSchemes(['foreground', 'background', 'nothing'], themed(scheme), 'theme')
      expect(contrastOf(light.foreground, light.background)).toBe(19.86)
      expect(contrastOf(dark.foreground, dark.background)).toBe(19.32)
      expect(light.nothing).toBe('')
    })

  it('names only colours the page reads', () => {
    for (const { ink, on } of COLOUR_MEETINGS)
      for (const name of [ink, on]) expect([...COLOUR_ROLE_NAMES, 'success-foreground']).toContain(name)
  })
})
