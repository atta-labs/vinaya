import { describe, expect, it } from 'bun:test'
import { findDocsPage } from '../docs/_lib/portal-docs'
import { SITE_DOCS, SITE_ROUTES, SITE_TARGETS, docsFor, findSitePage } from './site-pages'

const pages = Object.values(SITE_ROUTES)

describe('SITE_ROUTES', () => {
  it('gives every page its own absolute address', () => {
    const hrefs = pages.map((page) => page.href)
    for (const href of hrefs) expect(href).toMatch(/^\/[a-z0-9/-]+$/)
    expect(new Set(hrefs).size).toBe(hrefs.length)
  })

  it('finds each page at its own address', () => {
    for (const page of pages) expect(findSitePage(page.href)).toBe(page)
  })

  it('finds no page at an address it does not declare', () => {
    expect(findSitePage('/brain')).toBeUndefined()
    expect(findSitePage('/brain/mission-control/')).toBeUndefined()
    expect(findSitePage('')).toBeUndefined()
  })
})

describe('SITE_TARGETS', () => {
  it('sends each placed item to the page declared for it', () => {
    for (const [key, target] of Object.entries(SITE_TARGETS)) {
      expect(target.href).toBe(SITE_ROUTES[key as keyof typeof SITE_ROUTES].href)
    }
  })
})

describe('SITE_DOCS', () => {
  it.each(Object.entries(SITE_DOCS))('points %s at a docs page that exists', (key, href) => {
    expect(findDocsPage(href as string)).toBeDefined()
    expect(docsFor(key as Parameters<typeof docsFor>[0])).toBe(href)
  })

  it('links each page to a docs page that exists, when it links one', () => {
    for (const page of pages) if (page.docs) expect(findDocsPage(page.docs)).toBeDefined()
  })
})
