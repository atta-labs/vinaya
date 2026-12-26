import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { DOCS_NAV, DOCS_PAGES, findDocsPage, groupForPath, sectionId } from './portal-docs'

const read = (source: string) => readFileSync(join(import.meta.dir, '../../../../content/docs-tree', source), 'utf8')

/** The addresses of a page's headings. A heading inside a fenced block is drawn as a step, which has no address. */
const anchorsOf = (source: string) =>
  [
    ...read(source)
      .replace(/^(`{3,}).*\n[\s\S]*?^\1$/gm, '')
      .matchAll(/^#{2,3} (.+)$/gm)
  ].map(([, title = '']) => sectionId(title.replaceAll('`', '')))

describe('the docs nav', () => {
  it('gives the factory a set of its own, after Start and before its two products', () => {
    expect(DOCS_NAV.map(({ id }) => id).slice(0, 4)).toEqual(['start', 'factory', 'process', 'brain'])
    expect(groupForPath('/docs/start/factory')?.id).toBe('factory')
    expect(groupForPath('/docs/start/get-started')?.id).toBe('start')
  })

  it('has a page on disk for every Markdown source, and one address for each page', () => {
    for (const { source } of DOCS_PAGES) if (source) expect(read(source).length).toBeGreaterThan(0)
    const hrefs = DOCS_PAGES.map(({ href }) => href)
    expect(hrefs.filter((href, i) => hrefs.indexOf(href) !== i)).toEqual([])
  })

  it('leads every link of a docs page to a page that exists, and to a heading that page has', () => {
    const broken = DOCS_PAGES.flatMap(({ href, source }) =>
      [...(source ? read(source) : '').matchAll(/\]\((\/docs\/[^)#\s]+|)(?:#([^)\s]+))?\)/g)].flatMap(
        ([link, at = '', anchor]) => {
          const page = findDocsPage(at || href)
          if (!page) return [`${href}: ${link}`]
          return anchor && page.source && !anchorsOf(page.source).includes(anchor) ? [`${href}: ${link}`] : []
        }
      )
    )
    expect(broken).toEqual([])
  })
})

describe('the software factory page', () => {
  const text = read(findDocsPage('/docs/start/factory')?.source ?? '')

  it('names the five stages in order, each with its product', () => {
    expect([...text.matchAll(/^\d\. \*\*(\w+)\*\* \((\w+)\)/gm)].map(([, stage, product]) => [stage, product])).toEqual(
      [
        ['Define', 'Harness'],
        ['Build', 'Harness'],
        ['Merge', 'Harness'],
        ['Learn', 'Brain'],
        ['Propose', 'Brain']
      ]
    )
  })

  it('is what the docs’ front page leads to, and is not told twice', () => {
    const front = read('start-overview.md')
    expect(front).toContain('(/docs/start/factory)')
    expect(front).not.toContain('A station is a point')
  })
})
