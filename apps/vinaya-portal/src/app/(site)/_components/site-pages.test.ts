import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { VinayaFooter } from '@vinaya/ui'
import { DESIGN_SYSTEM_HREF } from '../../design-system/_data/nav'
import { findDocsPage, sectionId } from '../docs/_lib/portal-docs'
import { SITE_MENUS } from './site-nav'
import { SiteMap } from './SiteMap'
import { BRAIN_HREF, BRAIN_PARTS, EVALS_HREF, WAY_DOCS, brainPartHref } from './site-pages'

const brainMenu = SITE_MENUS.find((menu) => menu.name === 'Vinaya Brain')
const brainRows = brainMenu?.sections.flatMap((section) => section.items) ?? []

describe('the Brain menu', () => {
  it('opens each of its four parts at the page of that part', () => {
    expect(brainRows.map((row) => [row.label, row.href])).toEqual([
      ['Mission Control', '/brain/mission-control'],
      ['Statistics', '/brain/statistics'],
      ['Findings', '/brain/findings'],
      ['Proposals', '/brain/proposals']
    ])
  })

  it('gives every part a page of its own under the Brain', () => {
    for (const part of BRAIN_PARTS) {
      expect(brainPartHref(part)).toBe(`${BRAIN_HREF}/${part.id}`)
      expect(existsSync(join(import.meta.dir, '..', 'brain', part.id, 'page.tsx'))).toBe(true)
    }
  })

  it('links each Brain part to a docs page that exists', () => {
    for (const part of BRAIN_PARTS) expect(findDocsPage(part.docs)).toBeDefined()
  })
})

/** The footer's map as it is drawn: each menu's blocks, a block's title (none for a menu of one block) and its rows. */
const drawnMap = () => {
  const { document } = new JSDOM(renderToStaticMarkup(createElement(SiteMap))).window
  return [...document.querySelectorAll('nav > section')].map((menu) => ({
    menu: menu.firstElementChild?.textContent,
    blocks: [...menu.querySelectorAll('ul')].map((list) => ({
      title: list.previousElementSibling?.textContent ?? null,
      rows: [...list.querySelectorAll('a')].map((a) => [a.textContent ?? '', a.getAttribute('href') ?? ''] as const)
    }))
  }))
}

describe('the footer', () => {
  it('maps the site in the bar’s order, the Harness by its seven blocks', () => {
    const map = drawnMap()
    expect(map.map(({ menu }) => menu)).toEqual(['Vinaya Harness', 'Vinaya Brain', 'Vinaya Factory', 'Docs'])
    expect(map[0]?.blocks.map(({ title, rows }) => [title, rows.map(([label]) => label)])).toEqual([
      ['Ways of work', ['Complex work', 'Medium work', 'Simple task', 'Vibe issue']],
      ['Stages', ['Define', 'Build', 'Merge']],
      ['How it runs', ['Plan review loop', 'Dev review loop', 'Vinaya Engine']],
      ['Agents', ['Roles', 'Plan reviewer', 'Developer', 'Reviewers', 'Operator', 'Archivist']],
      ['Works with', ['Your tracker', 'Your forge', 'Sandboxed agents']],
      ['Gates', ['Pull request checks', 'Task scope', 'Evidence freshness', 'All checks']],
      ['Settings', ['Vinaya keys', 'Your own checks', 'All settings']]
    ])
    expect(map[1]?.blocks.map(({ title, rows }) => [title, rows.map(([label]) => label)])).toEqual([
      ['Vinaya Brain', ['Mission Control', 'Statistics', 'Findings', 'Proposals']],
      ['The Log', ['Log SDK', 'Narration', 'Event contract', 'Delivery']]
    ])
    expect(map[2]?.blocks.map(({ rows }) => rows.map(([label]) => label))).toEqual([
      ['The line', 'Limits', 'Switch rules', 'Built and coming']
    ])
  })

  it('opens each stage of the Harness at the docs page of that stage', () => {
    const stages = drawnMap()[0]?.blocks.find(({ title }) => title === 'Stages')
    expect(stages?.rows).toEqual([
      ['Define', '/docs/process/thinking'],
      ['Build', '/docs/process/executing/the-loop'],
      ['Merge', '/docs/process/executing/batches#merge']
    ])
  })

  it('keeps every name of its map short enough for one line', () => {
    const blocks = SITE_MENUS.flatMap((menu) => menu.footer ?? menu.sections)
    expect(blocks.filter(({ title }) => String(title).length > 16).map(({ title }) => title)).toEqual([])
    const labels = blocks.flatMap(({ items }) => items.map(({ label }) => String(label)))
    expect(labels.filter((label) => label.length > 20)).toEqual([])
  })

  it('opens a different address from every row of its map', () => {
    const hrefs = drawnMap().flatMap(({ blocks }) => blocks.flatMap(({ rows }) => rows.map(([, href]) => href)))
    expect(hrefs.length).toBeGreaterThan(0)
    expect(hrefs.filter((href, i) => hrefs.indexOf(href) !== i)).toEqual([])
  })

  it('leads its map only to docs pages that exist, and to sections those pages have', () => {
    const links = drawnMap().flatMap(({ blocks }) => blocks.flatMap(({ rows }) => rows.map(([, href]) => href)))
    const docs = links.filter((href) => href.startsWith('/docs/'))
    expect(docs.some((href) => href.includes('#'))).toBe(true)
    for (const href of docs) {
      const [at = '', anchor] = href.split('#')
      const page = findDocsPage(at)
      expect([href, page !== undefined]).toEqual([href, true])
      if (!anchor) continue
      const text = readFileSync(join(import.meta.dir, '../../../content/docs-tree', page?.source ?? ''), 'utf8')
      // a heading inside a fenced block is drawn as a step, which has no address
      const headings = [...text.replace(/^(`{3,}).*\n[\s\S]*?^\1$/gm, '').matchAll(/^#{2,3} (.+)$/gm)]
      expect(headings.map(([, title = '']) => sectionId(title.replaceAll('`', '')))).toContain(anchor)
    }
  })

  it('draws an icon beside every row of its map', () => {
    const rows = SITE_MENUS.flatMap((menu) => (menu.footer ?? menu.sections).flatMap((section) => section.items))
    const bare = rows.filter(({ icon }) => !renderToStaticMarkup(icon as ReactElement).includes('<svg'))
    expect(bare.map(({ label }) => label)).toEqual([])
  })

  it('leads to the evals and the design system from its bar, before npm, and not from its map', () => {
    const { document } = new JSDOM(renderToStaticMarkup(createElement(VinayaFooter, { brainHref: BRAIN_HREF }))).window
    const links = [...document.querySelectorAll('footer nav a')].map((a) => [a.textContent, a.getAttribute('href')])
    expect(links.map(([label]) => label)).toEqual([
      'Vinaya Harness',
      'Vinaya Brain',
      'Vinaya Factory',
      'Docs',
      'Evals',
      'Design system',
      'npm'
    ])
    expect([links[4]?.[1], links[5]?.[1]]).toEqual([EVALS_HREF, DESIGN_SYSTEM_HREF])
    const rows = SITE_MENUS.flatMap((menu) => (menu.footer ?? menu.sections).flatMap((section) => section.items))
    const mapped = rows.map(({ href }) => href)
    expect(mapped.filter((href) => href === EVALS_HREF || href === DESIGN_SYSTEM_HREF)).toEqual([])
  })
})

describe('the Docs menu', () => {
  const rows = SITE_MENUS.find((menu) => menu.name === 'Docs')?.sections.flatMap((section) => section.items) ?? []

  it('lists the factory after setup and before its two products', () => {
    expect(rows.map(({ label }) => label)).toEqual([
      'Get started',
      'Vinaya Factory',
      'Vinaya Harness',
      'Vinaya Brain',
      'Log',
      'Configuration',
      'Reference'
    ])
    expect([rows[1]?.href, rows[1]?.description]).toEqual(['/docs/start/factory', 'Document to merged code'])
  })

  it('marks one row, and no other, as the page being read on the factory’s docs page', () => {
    const marked = rows.filter(({ pages }) => pages?.includes('/docs/start/factory'))
    expect(marked.map(({ label }) => label)).toEqual(['Vinaya Factory'])
  })
})

describe('WAY_DOCS', () => {
  it.each(Object.entries(WAY_DOCS))('points %s at a docs page that exists', (_, href) => {
    expect(findDocsPage(href)).toBeDefined()
  })
})
