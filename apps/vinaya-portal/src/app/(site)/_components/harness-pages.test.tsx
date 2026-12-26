import { describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import FactoryPage from '../factory/page'
import EnginePage from '../harness/engine/page'
import DevReviewLoopPage from '../harness/dev-review-loop/page'
import HarnessPage from '../harness/page'
import PlanReviewLoopPage from '../harness/plan-review-loop/page'
import { menuIcon } from '@/ui/topbar/preview-menu'
import { VinayaEngineIcon } from './icons/harness'
import { ENGINE_HREF, WAY_DOCS } from './site-pages'
import { SITE_MENUS } from './site-nav'

function dom(element: ReactElement) {
  return new JSDOM(renderToStaticMarkup(element)).window.document
}

const PAGES = { engine: EnginePage, 'plan review loop': PlanReviewLoopPage, 'dev review loop': DevReviewLoopPage }

describe('the Harness part pages', () => {
  it.each(Object.entries(PAGES))('builds the %s page from the shared sections', (_, Page) => {
    const sections = [...dom(<Page />).querySelectorAll('main > section, main > div > section')]
    // the hero, three blocks, then one frame holding the figures, what the part runs on and the next part
    expect(sections).toHaveLength(5)
    expect(sections[0]!.className).toContain('min-h-[calc(100dvh-3.5rem)]')
  })

  it.each(Object.entries(PAGES))('opens the %s page on a centred head and numbers its steps', (_, Page) => {
    const doc = dom(<Page />)
    expect(doc.querySelector('header')!.className).toContain('items-center')
    const steps = [...doc.querySelectorAll('main section[aria-labelledby]')].map(
      (s) => s.querySelector('span')!.textContent!
    )
    expect(steps.slice(0, 3).map((e) => e.slice(0, 4))).toEqual(['01 ·', '02 ·', '03 ·'])
  })

  it.each(Object.entries({ ...PAGES, Harness: HarnessPage, factory: FactoryPage }))(
    'ends no section title on the %s page with a full stop',
    (_, Page) => {
      const titles = [...dom(<Page />).querySelectorAll('h2')].map((h) => h.textContent!.trim())
      expect(titles.length).toBeGreaterThan(2)
      for (const title of titles) expect(title.endsWith('.')).toBe(false)
    }
  )

  it('gives every part page the same section markup', () => {
    const shape = (Page: () => ReactElement) =>
      [...dom(<Page />).querySelectorAll('main section')].map((s) => s.className)
    expect(shape(PlanReviewLoopPage)).toEqual(shape(EnginePage))
    expect(shape(DevReviewLoopPage)).toEqual(shape(EnginePage))
  })
})

describe('the Harness page’s own sections', () => {
  const page = new JSDOM(renderToStaticMarkup(<HarnessPage />)).window.document

  it('tells the three gates as the rows of one panel', () => {
    const rows = [...page.querySelectorAll('[data-slot=row-panel] li')]
    expect(rows.map((row) => row.querySelector('h3')?.textContent)).toEqual([
      'On every commit',
      'On every pull request',
      'Audits after merge'
    ])
    for (const row of rows) expect(row.querySelector('h3 + p')?.textContent).toBeTruthy()
  })

  it('names its three stages as the docs name them', () => {
    const stages = page.getElementById('three-stages')
    expect(stages?.querySelector('h2')?.textContent).toBe('Define, Build, Merge')
    expect(page.body.textContent).not.toContain('Life cycle')
  })

  it('groups its agents by stage, and leaves Learn and Propose to the Brain', () => {
    const agents = page.getElementById('agents')?.closest('section')
    const groups = [...(agents?.querySelectorAll('h3') ?? [])].map((h3) => h3.textContent)
    expect(groups).toEqual(['Define', 'Build', 'Retrospecting', 'You decide'])
    expect(agents?.textContent).toContain('Learn and Propose belong to Vinaya Brain.')
    expect(agents?.querySelector('a[href="/brain"]')?.textContent).toContain('See the Brain')
  })

  it('links each way of work to its guide, with its size at the foot', () => {
    const cards = [...page.querySelectorAll('a[data-slot=footed-card]')]
    expect(
      cards.map((card) => [
        card.getAttribute('href'),
        card.querySelector('h3')?.textContent,
        card.lastElementChild?.textContent
      ])
    ).toEqual([
      [WAY_DOCS.complexWork, 'Complex work', '1 milestone · several batches'],
      [WAY_DOCS.mediumWork, 'Medium work', '1 batch · a few tasks'],
      [WAY_DOCS.simpleTask, 'Simple task', '1 issue · no plan'],
      [WAY_DOCS.hotIssue, 'Vibe issue', 'live pair · issue written last']
    ])
  })
})

describe('the Harness menu', () => {
  it('leads its Run row to the Engine page with a New badge', () => {
    const harness = SITE_MENUS.find((menu) => menu.name === 'Vinaya Harness')!
    const rows = harness.sections.flatMap((section) => section.items ?? [])
    const engine = rows.find((row) => row.href === ENGINE_HREF)!
    expect(engine.eyebrow).toBe('Run')
    expect(renderToStaticMarkup(engine.badge)).toContain('New')
  })

  it('starts every menu icon drawing at the left edge of its box', () => {
    const icon = menuIcon(<VinayaEngineIcon still />, 'row') as ReactElement
    expect(dom(icon).querySelector('svg')!.getAttribute('preserveAspectRatio')).toBe('xMinYMid meet')
  })
})

describe('the Vinaya Engine icon', () => {
  const paths = (size: 'row' | 'sidebar' | 'display') =>
    dom(<VinayaEngineIcon size={size} still />).querySelectorAll('path, polygon, circle').length

  it('leaves its coils out at the compact sizes', () => {
    expect(paths('row')).toBe(paths('sidebar'))
    expect(paths('display') - paths('row')).toBe(6)
  })
})
