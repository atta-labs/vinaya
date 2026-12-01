import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { BRAIN_PAGES, brainNeighbours } from './BrainPager'
import { SITE_ROUTES, findSitePage } from './site-pages'

const SITE_APP = join(__dirname, '..')

/** A Brain address is a page when the catch-all route declares it or a page file is built by hand under it. */
const isPage = (href: string) =>
  findSitePage(href) !== undefined || existsSync(join(SITE_APP, ...href.split('/').filter(Boolean), 'page.tsx'))

describe('BRAIN_PAGES', () => {
  it('lists each Brain page once, every one a page that exists', () => {
    const hrefs = BRAIN_PAGES.map((page) => page.href)
    expect(new Set(hrefs).size).toBe(hrefs.length)
    for (const href of hrefs) {
      expect(href.startsWith('/brain/')).toBe(true)
      expect(isPage(href)).toBe(true)
    }
  })

  it('includes every Brain page the catch-all route declares', () => {
    const declared = Object.values(SITE_ROUTES)
      .map((page) => page.href)
      .filter((href) => href.startsWith('/brain/'))
    for (const href of declared) expect(BRAIN_PAGES.map((page) => page.href)).toContain(href)
  })
})

describe('brainNeighbours', () => {
  it('gives every Brain page the pages on either side, none past the ends', () => {
    BRAIN_PAGES.forEach((page, i) => {
      const around = brainNeighbours(page.href)
      expect(around?.at).toBe(i)
      expect(around?.prev).toBe(BRAIN_PAGES[i - 1])
      expect(around?.next).toBe(BRAIN_PAGES[i + 1])
    })
  })

  it('gives a page outside the Brain no pager', () => {
    expect(brainNeighbours('/harness')).toBeNull()
  })
})
