import { describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CommandBand } from './command-band'

const draw = (element: ReactElement) => new JSDOM(renderToStaticMarkup(element)).window.document
const plan = { label: '1 Plan', command: 'vinaya build <document>', href: '/docs/plan' }
const approve = { label: '2 Approve', command: 'vinaya build --approve <fingerprint>', href: '/docs/approve' }

describe('CommandBand', () => {
  test('sets each command under a label that leads to its docs, on a plate', () => {
    const page = draw(<CommandBand commands={[plan, approve]} />)
    expect(page.querySelector('[data-slot=command-band]')?.getAttribute('data-texture')).toBe('titanium')
    expect(
      [...page.querySelectorAll('li')].map((li) => [
        li.querySelector('a')?.textContent,
        li.querySelector('a')?.getAttribute('href'),
        li.querySelector('button')?.getAttribute('aria-label')
      ])
    ).toEqual([
      ['1 Plan', '/docs/plan', 'Copy vinaya build <document>'],
      ['2 Approve', '/docs/approve', 'Copy vinaya build --approve <fingerprint>']
    ])
  })

  test('draws no part it was not given', () => {
    const page = draw(<CommandBand commands={[plan]} />)
    expect(page.querySelector('h2, p, [data-slot=command-band-aside]')).toBeNull()
    expect(page.querySelectorAll('a')).toHaveLength(1)
  })

  test('puts explained commands on three shared rows, and bare ones at their own width', () => {
    const rows = (element: ReactElement) => [...draw(element).querySelectorAll('li')].map(({ className }) => className)
    for (const row of rows(<CommandBand commands={[{ ...plan, does: 'Plans it.' }, approve]} />)) {
      expect(row).toContain('grid-rows-subgrid')
      expect(row).toContain('row-span-3')
    }
    for (const row of rows(<CommandBand commands={[plan, approve]} />)) expect(row).not.toContain('subgrid')
  })

  test('keeps an explained command on one line, scrolled inside its box, and runs the lead under all of them', () => {
    const band = (does?: string, aside?: string) =>
      draw(<CommandBand commands={[{ ...plan, does }, approve]} lead='For all.' aside={aside} />)
    const lead = (page: Document) => page.querySelector('ul')?.parentElement?.nextElementSibling?.className
    expect(band('Plans it.').querySelector('[data-slot=terminal-command-text]')?.textContent).toBe(plan.command)
    expect(band('Plans it.').querySelector('li')?.className).toContain('whitespace-nowrap')
    expect(band().querySelector('li')?.className).not.toContain('whitespace-nowrap')
    expect(lead(band('Plans it.'))).toContain('max-w-3xl')
    expect(lead(band('Plans it.', 'A mark'))).toContain('max-w-xl')
    expect(lead(band())).toContain('max-w-xl')
  })

  test('takes a heading at its level, a lead, a closing link and an aside', () => {
    const page = draw(
      <CommandBand
        level={4}
        heading='One command'
        commands={[{ ...plan, does: 'Plans it.' }]}
        lead='For all of them.'
        link={{ href: '/docs', label: 'Read the guide' }}
        aside={<svg data-mark='' />}
      />
    )
    expect(page.querySelector('h4')?.textContent).toBe('One command')
    expect(page.querySelector('li > p')?.textContent).toBe('Plans it.')
    expect(page.body.textContent).toContain('For all of them.')
    expect(page.querySelector('a[href="/docs"]')?.textContent).toBe('Read the guide')
    expect(page.querySelectorAll('[data-slot=command-band-aside] > [data-mark]')).toHaveLength(1)
  })
})
