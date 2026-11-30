import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { BRAIN_PAGES, brainNeighbours } from './BrainPager'
import { SITE_ROUTES } from './site-pages'

/** Every page under `/brain`: the hand-built ones on disk and the plain ones the catch-all route renders. */
const brainRoutes = [
  ...readdirSync(join(__dirname, '..', 'brain'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `/brain/${entry.name}`),
  ...Object.values(SITE_ROUTES)
    .map((page) => page.href)
    .filter((href) => href.startsWith('/brain/'))
].sort()

describe('BRAIN_PAGES', () => {
  it('lists every Brain page once, and nothing else', () => {
    expect(BRAIN_PAGES.map((page) => page.href).sort()).toEqual(brainRoutes)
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
