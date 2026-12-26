import { describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FootedCards, PairedLists, RowPanel, RuleStrip } from './shared-lines'

const draw = (element: ReactElement) => new JSDOM(renderToStaticMarkup(element)).window.document
const texts = (all: Iterable<Element>) => [...all].map(({ textContent }) => textContent)
const icon = <svg data-icon='' />

describe('RuleStrip', () => {
  const items = [
    { icon, title: ['Off by', 'default'], text: 'One' },
    { icon, title: 'In the Log', text: 'Two' }
  ] as const

  test('numbers its items in an ordered list, each on the three rows they share', () => {
    const page = draw(<RuleStrip numbered items={items} />)
    const rows = [...page.querySelectorAll('ol > li')]
    expect(texts(rows)).toEqual(['01Off by defaultOne', '02In the LogTwo'])
    for (const row of rows) {
      expect(row.childElementCount).toBe(3)
      expect([...row.classList]).toEqual(expect.arrayContaining(['grid-rows-subgrid', 'row-span-3']))
    }
    expect(texts(page.querySelectorAll('h3'))).toEqual(['Off by default', 'In the Log'])
  })

  test('keeps no row for marks nobody has', () => {
    const page = draw(<RuleStrip level={4} items={[{ title: 'Bare', text: 'One' }]} />)
    expect(page.querySelector('ul > li')?.className).toContain('row-span-2')
    expect(page.querySelector('h4')?.textContent).toBe('Bare')
  })

  test('never leaves one over: three in a row, or four that fold by two', () => {
    const grid = (count: number) =>
      draw(
        <RuleStrip items={Array.from({ length: count }, (_, at) => ({ title: `${at}`, text: '' }))} />
      ).querySelector('ul')?.className
    expect(grid(3)).not.toContain('grid-cols-2')
    expect(grid(3)).toContain('grid-cols-3')
    expect(grid(4)).toContain('grid-cols-2')
    expect(grid(4)).toContain('grid-cols-4')
  })
})

describe('PairedLists', () => {
  const page = draw(
    <PairedLists
      note='About both'
      lists={[
        { title: 'Built', items: [{ label: 'The command', chip: 'vinaya build' }, { label: 'The limits' }] },
        { title: 'Coming', variant: 'coming', items: [{ label: 'A switch' }] }
      ]}
    />
  )
  const cards = [...page.querySelectorAll<HTMLElement>('[data-slot=card]')]

  test('gives every card the rows of the longest list and its title', () => {
    expect(cards.map(({ style }) => style.gridRow)).toEqual(['span 3', 'span 3'])
    expect(cards.map((card) => card.querySelector('ul')?.style.gridRow)).toEqual(['span 2', 'span 2'])
    expect(cards.map((card) => card.querySelectorAll('li').length)).toEqual([2, 1])
  })

  test('sets a command apart as code, a coming list on a dashed card, and the note under both', () => {
    expect(texts(page.querySelectorAll('li code'))).toEqual(['vinaya build'])
    expect(cards[0]?.className).not.toContain('border-dashed')
    expect(cards[1]?.className).toContain('border-dashed')
    expect(page.querySelector('[data-slot=paired-lists-note]')?.textContent).toBe('About both')
    expect(cards.some((card) => card.textContent?.includes('About both'))).toBe(false)
  })
})

test('RowPanel puts each title and its text in one row of a list', () => {
  const page = draw(
    <RowPanel
      items={[
        { icon, title: 'First', text: 'Short' },
        { icon, title: 'Second', text: 'Longer' }
      ]}
    />
  )
  expect(texts(page.querySelectorAll('ul > li > h3'))).toEqual(['First', 'Second'])
  expect(texts(page.querySelectorAll('li > h3 + p'))).toEqual(['Short', 'Longer'])
  expect(page.querySelectorAll('[aria-hidden] > svg')).toHaveLength(2)
})

describe('FootedCards', () => {
  const card = { icon, title: 'Simple task', text: 'One fix', fact: '1 issue' }

  test('is one link with an arrow where it leads somewhere', () => {
    const page = draw(<FootedCards cards={[{ ...card, href: '/docs' }]} />)
    expect(page.querySelectorAll('a')).toHaveLength(1)
    expect(page.querySelector('li > a')?.getAttribute('href')).toBe('/docs')
    expect(page.querySelector('a > div:last-child')?.textContent).toBe('1 issue')
    expect(page.querySelectorAll('a > div:last-child svg')).toHaveLength(1)
  })

  test('shows the fact alone where it leads nowhere, on the same four rows', () => {
    const page = draw(<FootedCards cards={[card]} />)
    expect(page.querySelector('a')).toBeNull()
    const box = page.querySelector('[data-slot=footed-card]')
    expect(box?.childElementCount).toBe(4)
    expect(box?.className).toContain('grid-rows-subgrid')
    expect(box?.lastElementChild?.querySelector('svg')).toBeNull()
  })
})
