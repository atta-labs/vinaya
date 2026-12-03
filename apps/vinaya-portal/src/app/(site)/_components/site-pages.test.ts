import { describe, expect, it } from 'bun:test'
import { findDocsPage } from '../docs/_lib/portal-docs'
import { SITE_MENUS } from './site-nav'
import { BRAIN_HREF, BRAIN_PARTS, SITE_DOCS, brainPartHref, docsFor } from './site-pages'

const brainMenu = SITE_MENUS.find((menu) => menu.name === 'Vinaya Brain')
const brainRows = brainMenu?.sections.flatMap((section) => section.items) ?? []

describe('the Brain menu', () => {
  it('opens each of its four rows at its section of the one Brain page', () => {
    expect(brainRows.map((row) => [row.label, row.href])).toEqual([
      ['Mission Control', '/brain#mission-control'],
      ['Statistics', '/brain#statistics'],
      ['Findings', '/brain#findings'],
      ['Proposals', '/brain#proposals']
    ])
  })

  it('declares no page under the Brain: every part is a section of its one page', () => {
    for (const part of BRAIN_PARTS) expect(brainPartHref(part)).toBe(`${BRAIN_HREF}#${part.id}`)
    for (const menu of SITE_MENUS) {
      for (const section of [...menu.sections, ...(menu.footer ?? [])]) {
        for (const item of section.items) expect(item.href.startsWith(`${BRAIN_HREF}/`)).toBe(false)
      }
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
