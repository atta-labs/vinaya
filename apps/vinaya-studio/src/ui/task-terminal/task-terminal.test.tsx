import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseTerminalPage, type TerminalLineView, type TerminalPageView } from '@/lib/mission-control-protocol'
import { clockText, TaskTerminal, type TerminalFetch, TerminalView } from './task-terminal'

const T0 = Date.parse('2026-11-01T10:00:00.000Z')

function line(n: number, over: Partial<TerminalLineView> = {}): TerminalLineView {
  return {
    n,
    at: T0 + n * 1000,
    mark: 'working',
    seat: 'Developer',
    round: 1,
    words: `Reading src/file-${n}.ts`,
    detail: null,
    ...over
  }
}

const page = (lines: TerminalLineView[], over: Partial<TerminalPageView> = {}): TerminalPageView => ({
  lines,
  next: lines.at(-1)?.n ?? 0,
  more: false,
  leftOut: 0,
  ...over
})

const linesOf = (root: ParentNode) => [...root.querySelectorAll('[data-terminal-line]')]
const cell = (el: Element, name: string) => el.querySelector(`[data-cell="${name}"]`)?.textContent ?? null

describe('the terminal lines', () => {
  it('render oldest first with time, mark, seat, round and words, and a failed step’s error line beneath', () => {
    const html = renderToStaticMarkup(
      createElement(TerminalView, {
        repository: 'acme/widgets',
        task: 7,
        reading: 'open',
        leftOut: 0,
        lines: [
          line(1, { mark: 'round', seat: 'Loop', words: 'Round 1 · develop' }),
          line(2),
          line(3, { mark: 'failed', words: 'Failed running bun test after 2.0s', detail: 'expected 1, got 2' })
        ]
      })
    )
    const dom = new JSDOM(html)
    const rows = linesOf(dom.window.document)
    expect(rows.map((r) => r.getAttribute('data-terminal-line'))).toEqual(['1', '2', '3'])
    const [first, second, third] = rows as [Element, Element, Element]
    expect(cell(first, 'time')).toBe('10:00:01')
    expect(first.getAttribute('data-mark')).toBe('round')
    expect(cell(first, 'seat')).toBe('Loop')
    expect(cell(second, 'round')).toBe('R1')
    expect(cell(second, 'words')).toBe('Reading src/file-2.ts')
    expect(third.getAttribute('data-mark')).toBe('failed')
    expect(third.querySelector('[aria-label="failed"]')).not.toBeNull()
    expect(cell(third, 'detail')).toBe('· expected 1, got 2')
    expect(cell(second, 'detail')).toBeNull()
  })

  it('says how many older lines are not shown, and an unknown time reads unknown', () => {
    const html = renderToStaticMarkup(
      createElement(TerminalView, {
        repository: 'acme/widgets',
        task: 7,
        reading: 'open',
        leftOut: 12,
        lines: [line(13)]
      })
    )
    expect(html).toContain('12 older lines are not shown.')
    expect(clockText(0)).toBe('unknown')
  })

  it('a page with a line out of order, an unbounded text or an unknown mark is refused', () => {
    expect(parseTerminalPage(JSON.stringify(page([line(1), line(2)])))).not.toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([line(2), line(1)])))).toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([line(1, { words: 'x'.repeat(501) })])))).toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([{ ...line(1), mark: 'sparkle' as 'done' }])))).toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([line(1)], { revision: -1 })))).toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([line(1)], { revision: 1 })))?.revision).toBe(1)
  })
})

describe('the live terminal page', () => {
  const globals = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'] as const
  const saved = new Map<string, unknown>()
  let dom: JSDOM
  beforeAll(() => {
    dom = new JSDOM('<!doctype html><div id="root"></div>')
    for (const key of globals) saved.set(key, (globalThis as Record<string, unknown>)[key])
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      IS_REACT_ACT_ENVIRONMENT: true
    })
  })
  afterAll(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete (globalThis as Record<string, unknown>)[key]
      else (globalThis as Record<string, unknown>)[key] = value
    }
  })

  it('a later endpoint page appends below the lines already shown, read from the cursor it was given', async () => {
    const asked: number[] = []
    const answers: (TerminalPageView | 'not-found' | 'failed')[] = [
      page([line(1), line(2)], { more: true }),
      page([line(3)]),
      page([], { next: 3 }),
      page([line(4, { mark: 'done', words: 'Finished reading src/file-4.ts in 1.0s' })])
    ]
    const read: TerminalFetch = async (after) => {
      asked.push(after)
      return answers.shift() ?? page([], { next: after })
    }
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    await act(async () =>
      root.render(createElement(TaskTerminal, { repository: 'acme/widgets', task: 7, read, pollMs: 5 }))
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    const rows = linesOf(container)
    expect(rows.map((r) => r.getAttribute('data-terminal-line'))).toEqual(['1', '2', '3', '4'])
    expect(cell(rows[3] as Element, 'words')).toBe('Finished reading src/file-4.ts in 1.0s')
    // The first page said more were held: the next was asked at once, then every poll from the newest line held.
    expect(asked.slice(0, 4)).toEqual([0, 2, 3, 3])
    await act(async () => root.unmount())
  })

  it('an unknown task is said to be not found, never shown as an empty terminal', async () => {
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    const read: TerminalFetch = async () => 'not-found'
    await act(async () =>
      root.render(createElement(TaskTerminal, { repository: 'acme/widgets', task: 9, read, pollMs: 1_000 }))
    )
    expect(container.querySelector('[data-terminal-reading="not-found"]')).not.toBeNull()
    await act(async () => root.unmount())
  })

  it('rereads the terminal when a late stage ending replaces a provisional line', async () => {
    const opening = line(1, { words: 'Round 1 · develop' })
    const provisional = line(2, { words: 'Still in develop (round 1) after 5m' })
    const ending = line(2, { words: 'The driver exited.' })
    const asked: number[] = []
    const read: TerminalFetch = async (after) => {
      asked.push(after)
      if (asked.length === 1) return page([opening, provisional])
      return after === 0 ? page([opening, ending], { revision: 1 }) : page([], { next: after, revision: 1 })
    }
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    await act(async () =>
      root.render(createElement(TaskTerminal, { repository: 'acme/widgets', task: 7, read, pollMs: 5 }))
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    expect(asked.slice(0, 3)).toEqual([0, 2, 0])
    expect(linesOf(container).map((row) => cell(row, 'words'))).toEqual([opening.words, ending.words])
    await act(async () => root.unmount())
  })
})
