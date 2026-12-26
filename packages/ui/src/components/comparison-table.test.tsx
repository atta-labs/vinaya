import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, type ReactElement } from 'react'
import type { Root } from 'react-dom/client'
import { ComparisonTable, foldFor, roomFor, type ComparisonTableProps } from './comparison-table'
import { ScoreBadge } from './score-badge'
import { Table, TableBody, TableCell } from './table'
import { TableDisclosureRow, useOpenRow } from './table-disclosure-row'

/* A page of its own for these tests, taken away after them, so no other test finds a browser. */
const page = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true
}).window
class Never {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const values: Record<string, unknown> = {
  window: page,
  document: page.document,
  navigator: page.navigator,
  getComputedStyle: page.getComputedStyle.bind(page),
  requestAnimationFrame: page.requestAnimationFrame.bind(page),
  cancelAnimationFrame: page.cancelAnimationFrame.bind(page),
  ResizeObserver: Never,
  IS_REACT_ACT_ENVIRONMENT: true
}
for (const name of ['Node', 'Element', 'HTMLElement', 'MutationObserver', 'Event', 'FocusEvent'])
  values[name] = (page as unknown as Record<string, unknown>)[name]
const before = new Map(Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
let root: Root | undefined

beforeAll(() => {
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
})
afterAll(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was)
    else delete (globalThis as Record<string, unknown>)[name]
  }
})
afterEach(async () => {
  await act(async () => root?.unmount())
  page.document.body.replaceChildren()
})

const draw = async (element: ReactElement) => {
  const { createRoot } = await import('react-dom/client')
  const made = createRoot(page.document.body.appendChild(page.document.createElement('div')))
  root = made
  await act(async () => made.render(element))
  return page.document
}
const all = (selector: string) => [...page.document.querySelectorAll<HTMLElement>(selector)]
const click = (on: HTMLElement | undefined) => act(async () => on?.click())
const openTo = (button: HTMLElement | undefined) =>
  page.document.getElementById(button?.getAttribute('aria-controls') ?? '')

describe('TableDisclosureRow', () => {
  function Runs() {
    const { open, toggle } = useOpenRow()
    return (
      <Table aria-label='Runs'>
        <TableBody>
          {['one', 'two'].map((id) => (
            <TableDisclosureRow
              key={id}
              id={`run-${id}`}
              open={open === id}
              onToggle={() => toggle(id)}
              title={`Run ${id}`}
              line='Monday'
              columns={2}
              detail={`About ${id}`}
            >
              <TableCell>5</TableCell>
            </TableDisclosureRow>
          ))}
        </TableBody>
      </Table>
    )
  }
  const open = () => all('button[aria-expanded=true]').map(({ textContent }) => textContent)

  // a native button: the browser itself presses it with Enter and Space
  test('starts with a real button that names the row, closed and pointing at nothing', async () => {
    await draw(<Runs />)
    const [button] = all('th[scope=row] > button')
    expect(button?.textContent).toBe('Run oneMonday')
    expect(button?.getAttribute('aria-expanded')).toBe('false')
    expect(button?.hasAttribute('aria-controls')).toBe(false)
    expect(button?.className).toContain('min-h-11')
    expect(button?.querySelector('svg')?.getAttribute('class')).toContain('motion-reduce:transition-none')
  })

  test('opens to a row across every column, one at a time, and closes again', async () => {
    await draw(<Runs />)
    const [one, two] = all('button')
    one?.focus()
    await click(one)
    expect(openTo(one)?.tagName).toBe('TR')
    expect(openTo(one)?.textContent).toBe('About one')
    expect(openTo(one)?.querySelector('td')?.colSpan).toBe(2)
    expect(one?.closest('tr')?.nextElementSibling).toBe(openTo(one))
    expect(page.document.activeElement).toBe(one ?? null)
    await click(two)
    expect(open()).toEqual(['Run twoMonday'])
    expect(page.document.body.textContent).not.toContain('About one')
    await click(two)
    expect(open()).toEqual([])
  })
})

describe('ComparisonTable', () => {
  const props: ComparisonTableProps = {
    label: 'Results by model',
    rowsName: 'Case',
    columns: [
      {
        id: 'a',
        name: 'The first model',
        shortName: 'First',
        lines: ['3 tries each', '4 of 6 cases'],
        figures: [{ label: 'Right', value: '67%', notes: ['4 of 6'] }]
      },
      { id: 'b', name: 'Second' }
    ],
    groups: [
      {
        id: 'easy',
        name: 'Easy',
        notes: ['Second: 1 of 3'],
        rows: [{ id: 'read', title: 'Read a file', line: 'New' }]
      },
      {
        id: 'hard',
        name: 'Hard',
        rows: [
          { id: 'plan', title: 'Plan a change' },
          { id: 'fix', title: 'Fix a bug' }
        ]
      }
    ],
    cell: (row, column) => `${row.id} ${column.id}`,
    detail: (row) => (row.id === 'fix' ? null : `About ${row.id}`),
    cellDetail: (row, column) => (row.id === 'read' ? `Tries of ${column.id}` : null)
  }
  const wide = (selector: string) => all(selector).filter((each) => !each.closest('.\\@4xl\\/tbl\\:hidden'))
  const narrow = (selector: string) => all(selector).filter((each) => !each.closest('.\\@max-4xl\\/tbl\\:hidden'))
  const texts = (elements: Element[]) => elements.map(({ textContent }) => textContent)

  test('names the table, its columns, its groups and its rows for a reader who hears it', async () => {
    await draw(<ComparisonTable {...props} />)
    expect(all('table')[0]?.getAttribute('aria-label')).toBe('Results by model')
    expect(texts(all('th[scope=col]'))).toEqual(['Case', 'First', 'Second'])
    expect(texts(all('tbody > tr:first-child > th[scope=rowgroup]'))).toEqual(['EasySecond: 1 of 3', 'Hard'])
    expect(texts(all('th[scope=row]'))).toEqual(['Read a fileNew', 'Plan a change', 'Fix a bug'])
    expect(all('tbody')).toHaveLength(2)
  })

  test('draws every row against every column, in tabular figures, once', async () => {
    await draw(<ComparisonTable {...props} />)
    const cells = all('tbody td.tabular-nums')
    expect(texts(cells)).toEqual(['read a', 'read b', 'plan a', 'plan b', 'fix a', 'fix b'])
  })

  test('keeps a title on one line where the table is wide, and says the whole of it under a pointer', async () => {
    await draw(<ComparisonTable {...props} />)
    const titles = all('.truncate')
    expect(titles.map(({ title }) => title)).toEqual(['Read a file', 'Plan a change', 'Fix a bug'])
    for (const each of titles) expect(each.closest('.\\@max-4xl\\/tbl\\:hidden')).not.toBeNull()
  })

  test('shows the whole title of an open row, its values level with the first line, and cuts it again when closed', async () => {
    await draw(<ComparisonTable {...props} />)
    const [button] = wide('tbody button')
    const row = button?.closest('tr')
    const cut = () => [row?.querySelectorAll('.truncate').length, row?.querySelectorAll('span[title]').length]
    expect(cut()).toEqual([1, 1])
    await click(button)
    expect(cut()).toEqual([0, 0])
    expect(button?.textContent).toBe('Read a fileNew')
    expect(row?.className).toContain('[&>*]:align-top')
    // the rows that stay closed stay cut
    expect(all('.truncate').map(({ title }) => title)).toEqual(['Plan a change', 'Fix a bug'])
    await click(button)
    expect(cut()).toEqual([1, 1])
    expect(row?.className).not.toContain('align-top')
  })

  test('never cuts a title in a narrow table, open or closed', async () => {
    await draw(<ComparisonTable {...props} defaultOpen='read' />)
    for (const button of narrow('tbody button')) expect(button.querySelector('.truncate')).toBeNull()
  })

  test('in a narrow table draws the totals and the legend over the names, never under one', async () => {
    await draw(<ComparisonTable {...props} />)
    const [summary] = all('[data-slot=comparison-summary]')
    const [strip] = all('[data-slot=comparison-names]')
    expect(summary?.className).toContain('@4xl/tbl:hidden')
    expect(summary?.textContent).toBe(
      'First3 tries each4 of 6 cases67%Right4 of 6Second\u00a0All rightSome rightNone rightNot run'
    )
    const after = (one: Element | undefined, other: Element | undefined) =>
      Boolean(one && other && one.compareDocumentPosition(other) & page.Node.DOCUMENT_POSITION_FOLLOWING)
    expect(after(summary, strip)).toBe(true)
    // every total after the names belongs to the wide form alone
    const totals = narrow('[data-slot=stat]')
    expect(totals).toHaveLength(1)
    for (const total of totals) expect(after(total, strip)).toBe(true)
    // the names stick within what they label, so they cannot reach up over the totals
    expect(strip?.parentElement?.contains(summary ?? null)).toBe(false)
    expect(strip?.parentElement?.querySelector('table')).not.toBeNull()
    expect(narrow('tbody button')).toHaveLength(2)
    expect(wide('tbody button')).toHaveLength(2)
  })

  test('takes its widths from its first row, so no opened row moves a column', async () => {
    await draw(<ComparisonTable {...props} />)
    expect(all('table')[0]?.className).toContain('table-fixed')
    expect(all('th[scope=col]')[0]?.className).toContain('w-2/5')
    // no cell reaches past the columns there are in the narrow form, which has none for the titles
    for (const each of narrow('td, th')) expect((each as HTMLTableCellElement).colSpan).toBeLessThanOrEqual(2)
  })

  test('folds sooner with more than three columns, all of it at one width', async () => {
    const steps = { '4xl': 56, '5xl': 64 }
    expect([2, 3, 4, 5, 6, 10].map(foldFor)).toEqual(['4xl', '4xl', '5xl', '5xl', '5xl', '5xl'])
    for (const count of [2, 3, 4, 5]) {
      const { wide, roomy } = roomFor(Array.from({ length: count }, () => 'Sonnet 5.6'))
      expect(roomy).toBe(true)
      expect(wide).toBeLessThanOrEqual(steps[foldFor(count)])
      expect(steps[foldFor(count)] * 0.4).toBeGreaterThanOrEqual(20)
      expect((steps[foldFor(count)] * 0.6) / count).toBeGreaterThanOrEqual(7.5)
    }
    const columns = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id, lines: ['3 tries'] as [string] }))
    await draw(<ComparisonTable {...props} columns={columns} defaultOpen='read' />)
    const folds = new Set(page.document.body.innerHTML.match(/@(max-)?[4-7]xl\/tbl:(hidden|pb-3|min-h-11)/g))
    expect([...folds].sort()).toEqual([
      '@5xl/tbl:hidden',
      '@5xl/tbl:min-h-11',
      '@max-5xl/tbl:hidden',
      '@max-5xl/tbl:pb-3'
    ])
  })

  test('gives a column the room for its name on two lines, up to a length that takes more', () => {
    // five short names fit a phone's 341px; a longer one asks for more
    expect(roomFor(Array.from({ length: 5 }, () => 'Sonnet 5.6')).phone * 16).toBeLessThanOrEqual(341)
    expect(roomFor(['Large model 10.0']).phone).toBeCloseTo('model 10.0'.length * 0.6 + 0.5)
    expect(roomFor(['Large model 10.0']).narrow).toBeCloseTo('model 10.0'.length * 0.6 + 2)
    expect(roomFor(['x'.repeat(61)]).wide).toBe(roomFor(['x'.repeat(16)]).wide)
    // two long names leave the titles their two fifths, five do not
    expect(roomFor(['Experimental one', 'Experimental two']).roomy).toBe(true)
    expect(roomFor(Array.from({ length: 5 }, () => 'Experimental one')).roomy).toBe(false)
  })

  test('sets each thing the columns share on a row of its own, empty where a column has none', async () => {
    const figure = (label: string) => ({ label, value: '1' })
    await draw(
      <ComparisonTable
        {...props}
        legend={false}
        columns={[
          { id: 'a', name: 'A', lines: ['2 tries each'], figures: [figure('Bugs'), figure('Clean')] },
          {
            id: 'b',
            name: 'B',
            lines: ['1 try each', '25 of 43'],
            figures: [figure('Bugs'), figure('Again'), figure('Clean')]
          },
          { id: 'c', name: 'C' }
        ]}
      />
    )
    const rows = wide('thead tr')
      .slice(1)
      .map((row) => texts([...row.querySelectorAll('td:not([rowspan])')]))
    expect(rows).toEqual([
      ['2 tries each', '1 try each', ''],
      ['', '25 of 43', ''],
      ['1Bugs', '1Bugs', ''],
      ['', '1Again', ''],
      ['1Clean', '1Clean', '']
    ])
    expect(all('thead td[rowspan]').map((each) => (each as HTMLTableCellElement).rowSpan)).toEqual([5])
  })

  test('says what its marks mean, in its own words or none', async () => {
    await draw(<ComparisonTable {...props} columns={[{ id: 'a', name: 'First' }]} legend={{ missing: 'Not given' }} />)
    const lists = all('ul[aria-label="What the marks mean"]')
    expect(lists.map((list) => texts([...list.children]))).toEqual([
      ['All right', 'Some right', 'None right', 'Not given'],
      ['All right', 'Some right', 'None right', 'Not given']
    ])
    await act(async () => root?.unmount())
    await draw(<ComparisonTable {...props} columns={[{ id: 'a', name: 'First' }]} legend={false} />)
    expect(all('ul')).toHaveLength(0)
    expect(all('thead tr')).toHaveLength(1)
  })

  test('draws the names in a strip that sticks to the page, and keeps them as the table’s own heads', async () => {
    await draw(<ComparisonTable {...props} />)
    const strip = all('[data-slot=comparison-names]')[0]
    expect(strip?.getAttribute('aria-hidden')).toBe('true')
    expect(strip?.className).toContain('sticky')
    expect(strip?.className).toContain('top-0')
    // the wide form's row, then the narrow one's
    expect(texts(all('[data-slot=comparison-name]'))).toEqual(['First', 'Second', 'First', 'Second'])
    // a box that scrolls would hold them to itself
    const scroller = all('[data-slot=table-container]')[0]
    expect(scroller?.contains(strip ?? null)).toBe(false)
    expect(scroller?.className).toContain('overflow-x-auto')
    expect(strip?.closest('.overflow-clip')).not.toBeNull()
    await act(async () => root?.unmount())
    await draw(<ComparisonTable {...props} underBar />)
    expect(all('[data-slot=comparison-names]')[0]?.className).toContain('top-14')
  })

  test('takes ten columns: whole names, a least width for each, and the titles held at the edge', async () => {
    const names = Array.from({ length: 10 }, (_, at) => `Invented model ${at + 1}`)
    const columns = names.map((name) => ({ id: name.replaceAll(' ', '-'), name, lines: ['3 tries'] as [string] }))
    await draw(<ComparisonTable {...props} columns={columns} defaultOpen='read' />)
    expect(texts(all('[data-slot=comparison-name]'))).toEqual([...names, ...names])
    for (const name of all('[data-slot=comparison-name]')) expect(name.className).not.toMatch(/truncate|nowrap/)
    // the room it takes, whatever the frame has: 20rem of titles and 7.5rem or more a column
    const widths = all('[data-slot=table-container] [style*=width]').map(({ style }) => Number.parseFloat(style.width))
    expect(widths[0]).toBeGreaterThanOrEqual(20 + 10 * 7.5)
    expect(all('th[scope=col]')[0]?.className).toContain('w-80')
    for (const title of all('th[scope=row], thead td[rowspan]')) expect(title.className).toContain('sticky left-0')
    // and the strip above takes the same room, so that it can follow
    const strip = all('[data-slot=comparison-names] [style*=width]').map(({ style }) => Number.parseFloat(style.width))
    expect(strip).toEqual(widths)
  })

  test('the names follow the columns sideways', async () => {
    await draw(<ComparisonTable {...props} />)
    const scroller = all('[data-slot=table-container]')[0] as HTMLElement
    scroller.scrollLeft = 120
    await act(async () => void scroller.dispatchEvent(new page.Event('scroll')))
    expect(all('[data-slot=comparison-names]')[0]?.scrollLeft).toBe(120)
  })

  test('holds no titles where the columns always fit', async () => {
    await draw(<ComparisonTable {...props} />)
    for (const title of all('th[scope=row]')) expect(title.className).not.toContain('sticky')
    expect(all('th[scope=col]')[0]?.className).toContain('w-2/5')
  })

  test('draws every score it holds plain, the opened ones too', async () => {
    const score = () => <ScoreBadge right={1} tries={2} />
    await draw(<ComparisonTable {...props} cell={score} cellDetail={score} defaultOpen='read' />)
    const marks = all('[data-slot=score-badge]')
    expect(marks.length).toBeGreaterThan(6)
    for (const mark of marks) expect(mark.dataset.variant).toBe('plain')
  })

  test('opens a row under its columns, or under their names in a narrow table', async () => {
    await draw(<ComparisonTable {...props} />)
    const [button] = wide('tbody button')
    await click(button)
    expect(texts([...(openTo(button)?.children ?? [])])).toEqual(['About read', 'Tries of a', 'Tries of b'])
    const [small] = narrow('tbody button')
    expect(small?.getAttribute('aria-expanded')).toBe('true')
    expect(openTo(small)?.textContent).toBe('About readThe first modelTries of aSecondTries of b')
    expect(openTo(small)).not.toBe(openTo(button))
  })

  test('opens a row with no word about each column across all of them, and one at a time', async () => {
    await draw(<ComparisonTable {...props} defaultOpen='read' />)
    const [read, plan] = wide('tbody button')
    expect(read?.getAttribute('aria-expanded')).toBe('true')
    await click(plan)
    expect(read?.getAttribute('aria-expanded')).toBe('false')
    expect(openTo(plan)?.textContent).toBe('About plan')
    // the narrow form's two columns, and an empty cell under the wide form's third
    const cells = [...(openTo(plan)?.querySelectorAll('td') ?? [])]
    expect(cells.map((each) => [each.colSpan, each.className.includes('@max-4xl/tbl:hidden')])).toEqual([
      [2, false],
      [1, true]
    ])
  })

  test('a row with nothing to open to has no button', async () => {
    await draw(<ComparisonTable {...props} />)
    expect(all('th[scope=row]').map((head) => head.querySelector('button') !== null)).toEqual([true, true, false])
  })
})
