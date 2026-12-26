import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { VinayaFooter } from '@vinaya/ui'
import { DESIGN_SYSTEM_HREF } from '../../design-system/_data/nav'
import { findDocsPage } from '../docs/_lib/portal-docs'
import { SITE_MENUS } from './site-nav'
import { BRAIN_HREF, BRAIN_PARTS, WAY_DOCS, brainPartHref } from './site-pages'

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

describe('the footer', () => {
  it('draws an icon beside every row of its map', () => {
    const rows = SITE_MENUS.flatMap((menu) => (menu.footer ?? menu.sections).flatMap((section) => section.items))
    const bare = rows.filter(({ icon }) => !renderToStaticMarkup(icon as ReactElement).includes('<svg'))
    expect(bare.map(({ label }) => label)).toEqual([])
  })

  it('leads to the design system from its bar, before npm, and not from its map', () => {
    const { document } = new JSDOM(renderToStaticMarkup(createElement(VinayaFooter, { brainHref: BRAIN_HREF }))).window
    const links = [...document.querySelectorAll('footer nav a')].map((a) => [a.textContent, a.getAttribute('href')])
    expect(links.map(([label]) => label)).toEqual([
      'Vinaya Harness',
      'Vinaya Brain',
      'Vinaya Factory',
      'Docs',
      'Design system',
      'npm'
    ])
    expect(links[4]?.[1]).toBe(DESIGN_SYSTEM_HREF)
    const rows = SITE_MENUS.flatMap((menu) => (menu.footer ?? menu.sections).flatMap((section) => section.items))
    expect(rows.map(({ href }) => href)).not.toContain(DESIGN_SYSTEM_HREF)
  })
})

describe('WAY_DOCS', () => {
  it.each(Object.entries(WAY_DOCS))('points %s at a docs page that exists', (_, href) => {
    expect(findDocsPage(href)).toBeDefined()
  })
})
