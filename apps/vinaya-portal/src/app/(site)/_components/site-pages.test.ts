import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { findDocsPage } from '../docs/_lib/portal-docs'
import { SITE_MENUS } from './site-nav'
import { BRAIN_HREF, BRAIN_PARTS, SITE_DOCS, brainPartHref, docsFor } from './site-pages'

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

describe('SITE_DOCS', () => {
  it.each(Object.entries(SITE_DOCS))('points %s at a docs page that exists', (key, href) => {
    expect(findDocsPage(href as string)).toBeDefined()
    expect(docsFor(key as Parameters<typeof docsFor>[0])).toBe(href)
  })
})
