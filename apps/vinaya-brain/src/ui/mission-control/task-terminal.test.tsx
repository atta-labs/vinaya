import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import TaskTerminalPage from '@/app/mission-control/task/[owner]/[repo]/[task]/page'
import {
  parseTerminalPage,
  type TaskView,
  type TerminalLineView,
  type TerminalPageView
} from '@/lib/mission-control/protocol'
import { TaskDrawer } from '@/ui/mission-control/task-drawer'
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
  it('put a line that arrived late at its own time, and keep the arrival order within one moment', () => {
    const html = renderToStaticMarkup(
      createElement(TerminalView, {
        repository: 'acme/widgets',
        task: 7,
        reading: 'open',
        leftOut: 0,
        lines: [line(1), line(5), line(6, { at: T0 + 5000 }), line(7, { at: T0 + 2000 }), line(8, { at: 0 })]
      })
    )
    const rows = linesOf(new JSDOM(html).window.document)
    expect(rows.map((r) => r.getAttribute('data-terminal-line'))).toEqual(['6', '5', '8', '7', '1'])
  })

  it('render newest first with time, mark, seat, round and words, and a failed step’s error line beneath', () => {
    const html = renderToStaticMarkup(
      createElement(TerminalView, {
        repository: 'acme/widgets',
        task: 7,
        reading: 'open',
        leftOut: 0,
        lines: [
          line(1, { mark: 'round', seat: 'Loop', words: 'Round 1 · develop' }),
          line(2, { words: 'Editing src/file-2.ts +4 −0' }),
          line(3, {
            mark: 'failed',
            words: 'Failed running bun test after 2.0s',
            detail: 'exit 1 · expected 1, got 2'
          }),
          line(4, { mark: 'failed', detail: 'read timed out' }),
          line(5, { words: 'Creating src/file-5.ts +3' }),
          line(6, { words: 'Editing src/file-6.ts' })
        ]
      })
    )
    const dom = new JSDOM(html)
    const rows = linesOf(dom.window.document)
    expect(rows.map((r) => r.getAttribute('data-terminal-line'))).toEqual(['6', '5', '4', '3', '2', '1'])
    const [sixth, fifth, fourth, third, second, first] = rows as [Element, Element, Element, Element, Element, Element]
    expect(cell(first, 'time')).toBe('10:00:01')
    expect(first.getAttribute('data-mark')).toBe('round')
    expect(cell(first, 'seat')).toBe('Loop')
    expect(cell(second, 'round')).toBe('R1')
    expect(cell(second, 'words')).toBe('Editing src/file-2.ts +4 −0')
    expect(third.getAttribute('data-mark')).toBe('failed')
    expect(third.querySelector('[aria-label="failed"]')).not.toBeNull()
    expect(cell(third, 'detail')).toBe('exit 1 · expected 1, got 2')
    expect(cell(fourth, 'detail')).toBe('read timed out')
    expect(cell(fifth, 'words')).toBe('Creating src/file-5.ts +3')
    expect(cell(sixth, 'words')).toBe('Editing src/file-6.ts')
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
    const at = Date.UTC(2026, 10, 1, 4, 33, 34)
    expect(clockText(at)).toBe('04:33:34')
    expect(clockText(at, 'Asia/Bangkok')).toBe('11:33:34')
    expect(clockText(at, 'Not/AZone')).toBe('04:33:34')
    const zoned = renderToStaticMarkup(
      createElement(TerminalView, {
        repository: 'acme/widgets',
        task: 7,
        reading: 'open',
        leftOut: 0,
        lines: [{ ...line(1), at }],
        timeZone: 'Asia/Bangkok'
      })
    )
    expect(zoned).toContain('11:33:34')
  })

  it('a page with a line out of order, an unbounded text or an unknown mark is refused', () => {
    expect(parseTerminalPage(JSON.stringify(page([line(1), line(2)])))).not.toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([line(2), line(1)])))).toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([line(1, { words: 'x'.repeat(501) })])))).toBeNull()
    expect(parseTerminalPage(JSON.stringify(page([{ ...line(1), mark: 'sparkle' as 'done' }])))).toBeNull()
  })
})

describe('the live terminal page', () => {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  let dom: JSDOM
  let container: HTMLElement
  let root: Root
  beforeAll(() => {
    dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
    const globals = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      HTMLElement: dom.window.HTMLElement,
      Element: dom.window.Element,
      Event: dom.window.Event,
      Node: dom.window.Node,
      MutationObserver: dom.window.MutationObserver,
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
      cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
      IS_REACT_ACT_ENVIRONMENT: true
    }
    for (const [key, value] of Object.entries(globals)) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    }
  })
  afterAll(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    dom.window.close()
  })
  beforeEach(() => {
    container = document.getElementById('root') as HTMLElement
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
  })

  function renderLines(lines: TerminalLineView[]) {
    return act(async () =>
      root.render(
        createElement(TerminalView, { repository: 'acme/widgets', task: 7, reading: 'open', leftOut: 0, lines })
      )
    )
  }

  async function choose(name: string, scope: ParentNode = container) {
    const button = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === name)
    if (!button) throw new Error(`No button named "${name}"`)
    await act(async () => button.click())
    return button
  }

  /** Opens one of the terminal's filter menus and chooses the item with this text. */
  async function pick(menu: 'seats' | 'round', item: string) {
    const trigger = container.querySelector<HTMLElement>(`[data-terminal-filter="${menu}"]`)
    if (!trigger) throw new Error(`No ${menu} menu`)
    await act(async () => trigger.click())
    const choice = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent?.trim() === item
    )
    if (!choice) throw new Error(`No ${menu} item "${item}"`)
    await act(async () => choice.click())
    // A one-value list closes on its pick; a several-value list stays open until closed.
    if (trigger.getAttribute('aria-expanded') === 'true') await act(async () => trigger.click())
  }

  it('a later endpoint page appears above the lines already shown, read from the cursor it was given', async () => {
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
    await act(async () =>
      root.render(createElement(TaskTerminal, { repository: 'acme/widgets', task: 7, read, pollMs: 5 }))
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    const rows = linesOf(container)
    expect(rows.map((r) => r.getAttribute('data-terminal-line'))).toEqual(['4', '3', '2', '1'])
    expect(cell(rows[0] as Element, 'words')).toBe('Finished reading src/file-4.ts in 1.0s')
    // The first page said more were held: the next was asked at once, then every poll from the newest line held.
    expect(asked.slice(0, 4)).toEqual([0, 2, 3, 3])
  })

  it('an unknown task is said to be not found, never shown as an empty terminal', async () => {
    const read: TerminalFetch = async () => 'not-found'
    await act(async () =>
      root.render(createElement(TaskTerminal, { repository: 'acme/widgets', task: 9, read, pollMs: 1_000 }))
    )
    expect(container.querySelector('[data-terminal-reading="not-found"]')).not.toBeNull()
  })

  function renderFilterLines() {
    return renderLines([
      line(1),
      line(2, { seat: 'Code review', round: 2 }),
      line(3, { seat: 'Security review', round: 2, mark: 'failed', words: 'Failed running bun test' }),
      line(4, { seat: 'Loop', round: null, mark: 'failed', words: 'A check failed' }),
      line(5, { seat: 'Agent' })
    ])
  }

  const shown = () => linesOf(container).map((row) => Number(row.getAttribute('data-terminal-line')))

  it.each([
    ['Developer', 1],
    ['Code review', 2],
    ['Security review', 3],
    ['Loop', 4]
  ] as const)('shows only %s lines when that seat alone is ticked', async (seat, n) => {
    await renderFilterLines()
    await pick('seats', seat)
    expect(shown()).toEqual([n])
    await pick('seats', seat)
    expect(shown()).toEqual([5, 4, 3, 2, 1])
  })

  it('shows both ticked seats and labels the menu with the number of seats', async () => {
    await renderFilterLines()
    await pick('seats', 'Code review')
    await pick('seats', 'Security review')
    expect(container.querySelector('[data-terminal-filter="seats"]')?.textContent).toBe('2 seats')
    expect(shown()).toEqual([3, 2])
  })

  it('narrows ticked seats by round and with the Failures toggle', async () => {
    await renderFilterLines()
    await pick('seats', 'Code review')
    await pick('seats', 'Security review')
    await pick('round', 'R1')
    expect(shown()).toEqual([])
    await pick('round', 'R2')
    expect(container.querySelector('[data-terminal-filter="round"]')?.textContent).toBe('R2')
    expect(shown()).toEqual([3, 2])
    await choose('Failures (2)')
    expect(shown()).toEqual([3])
  })

  it('finds part of a file name or command and shows every line when filters are cleared', async () => {
    await renderFilterLines()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    if (!input) throw new Error('No terminal search input')
    expect(input.getAttribute('data-slot')).toBe('input')
    const find = (value: string) =>
      act(async () => {
        input.value = value
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
    await pick('seats', 'Code review')
    await pick('seats', 'Security review')
    await pick('round', 'R2')
    await choose('Failures (2)')
    await find('  BUN TEST  ')
    expect(shown()).toEqual([3])
    await find('file-2.ts')
    expect(shown()).toEqual([])
    await choose('Failures (2)')
    expect(shown()).toEqual([2])
    await pick('round', 'All rounds')
    await pick('seats', 'Code review')
    await pick('seats', 'Security review')
    expect(container.querySelector('[data-terminal-filter="seats"]')?.textContent).toBe('All seats')
    await find('')
    expect(shown()).toEqual([5, 4, 3, 2, 1])
  })

  it('counts arrivals after scrolling down into older lines and resumes following with back to live', async () => {
    await renderLines([line(1), line(2)])
    const viewport = container.querySelector<HTMLElement>('[data-terminal-lines]')
    if (!viewport) throw new Error('No terminal viewport')
    Object.defineProperties(viewport, {
      scrollHeight: { get: () => linesOf(viewport).length * 100 },
      clientHeight: { value: 100 }
    })
    const scrollTo = (top: number) =>
      act(async () => {
        viewport.scrollTop = top
        viewport.dispatchEvent(new dom.window.Event('scroll'))
      })
    const show = (count: number) => renderLines(Array.from({ length: count }, (_, i) => line(i + 1)))
    await show(3)
    expect(viewport.scrollTop).toBe(0)
    await scrollTo(30)
    // Nothing new yet: the button only offers the way back, with no count of zero.
    expect(container.textContent).toContain('Back to live')
    expect(container.textContent).not.toContain('0 new lines')
    await show(5)
    expect(viewport.scrollTop).toBe(30)
    expect(linesOf(viewport)).toHaveLength(5)
    await choose('2 new lines · back to live')
    expect(viewport.scrollTop).toBe(0)
    expect(container.textContent).not.toContain('ack to live')
    await show(6)
    expect(viewport.scrollTop).toBe(0)
    await scrollTo(30)
    await show(7)
    expect(container.textContent).toContain('1 new line · back to live')
    await scrollTo(0)
    expect(container.textContent).not.toContain('ack to live')
    expect(container.textContent).not.toContain('back to live')
    await show(8)
    expect(viewport.scrollTop).toBe(0)
  })

  it('stays paused with its new-line count when find clamps the scroll position', async () => {
    const lines = [line(1), line(2), line(3)]
    await renderLines(lines)
    const viewport = container.querySelector<HTMLElement>('[data-terminal-lines]')
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    if (!viewport || !input) throw new Error('Missing terminal viewport or search input')
    let top = 0
    Object.defineProperties(viewport, {
      scrollHeight: { get: () => Math.max(100, linesOf(viewport).length * 100) },
      clientHeight: { value: 100 },
      scrollTop: {
        get: () => {
          top = Math.min(top, viewport.scrollHeight - viewport.clientHeight)
          return top
        },
        set: (value: number) => {
          top = value
        }
      }
    })
    await act(async () => {
      viewport.scrollTop = 30
      viewport.dispatchEvent(new dom.window.Event('scroll'))
    })
    await renderLines([...lines, line(4), line(5)])
    const expectPaused = () => {
      expect(container.textContent).toContain('2 new lines · back to live')
    }
    expectPaused()

    const find = (value: string) =>
      act(async () => {
        input.value = value
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
    await find('no such command')
    expect(linesOf(viewport)).toHaveLength(0)
    expect(viewport.scrollTop).toBe(0)
    await act(async () => viewport.dispatchEvent(new dom.window.Event('scroll')))
    expectPaused()
    await find('')
    expect(linesOf(viewport)).toHaveLength(5)
    expectPaused()
    expect(viewport.scrollTop).toBe(0)
  })

  it('stays paused when a scroll event from filtering lands at the end of the shortened list', async () => {
    const lines = [line(1), line(2), line(3)]
    await renderLines(lines)
    const viewport = container.querySelector<HTMLElement>('[data-terminal-lines]')
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    if (!viewport || !input) throw new Error('Missing terminal viewport or search input')
    let top = 0
    Object.defineProperties(viewport, {
      scrollHeight: { get: () => Math.max(100, linesOf(viewport).length * 100) },
      clientHeight: { value: 100 },
      scrollTop: {
        get: () => Math.min(top, viewport.scrollHeight - viewport.clientHeight),
        set: (value: number) => {
          top = value
        }
      }
    })
    await act(async () => {
      viewport.scrollTop = 30
      viewport.dispatchEvent(new dom.window.Event('scroll'))
    })
    await renderLines([...lines, line(4, { words: 'Reading needle-a' }), line(5, { words: 'Reading needle-b' })])
    const input$ = (value: string) =>
      act(async () => {
        input.value = value
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
    const expectPaused = () => {
      expect(container.textContent).toContain('2 new lines · back to live')
    }
    await act(async () => {
      flushSync(() => {
        input.value = 'needle'
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      expect(linesOf(viewport)).toHaveLength(2)
      // Deliver the clamp in the same frame as the filter change.
      viewport.scrollTop = 96
      viewport.dispatchEvent(new dom.window.Event('scroll'))
    })
    expectPaused()
    await input$('no such command')
    await input$('')
    expect(linesOf(viewport)).toHaveLength(5)
    expectPaused()
  })

  it('opens the selected line’s record with the metadata it carries', async () => {
    await renderLines([
      line(1, {
        recordName: 'execute_tool Bash',
        mark: 'failed',
        seat: 'Security review',
        round: 2,
        position: 0,
        words: 'Failed running bun test after 1m 5s, 2 tests failed'
      }),
      line(2, { recordName: 'execute_tool Read', mark: 'done', words: 'Finished reading src/file-2.ts in 50ms' }),
      line(3, { recordName: 'vinaya.step.started', words: 'Reading src/file-3.ts' }),
      line(4, { recordName: 'vinaya.run.exited', mark: 'done', words: 'Finished in 2.5s' }),
      line(5, { recordName: 'execute_tool', mark: 'done', words: 'Finished running bun test in 2.0s, no test failed' }),
      line(6, { recordName: 'execute_tool Bash', mark: 'failed', words: 'Failed running bun test after 2.0s' })
    ])
    await act(async () => container.querySelector<HTMLButtonElement>('[data-terminal-line="1"] button')?.click())
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.querySelector('h2')?.textContent).toBe('Terminal record')
    expect([...document.querySelectorAll('[role="dialog"] :is(dt, dd)')].map((el) => el.textContent)).toEqual([
      'Record name',
      'execute_tool Bash',
      'Seat',
      'Security review',
      'Round',
      'R2',
      'Outcome',
      'failed',
      'Took',
      '1m 5s',
      'Position',
      '0'
    ])
    await choose('Close', document)
    for (const [n, took] of [
      [2, '50ms'],
      [3, 'unknown'],
      [4, 'unknown'],
      [5, '2.0s'],
      [6, '2.0s']
    ] as const) {
      await act(async () => container.querySelector<HTMLButtonElement>(`[data-terminal-line="${n}"] button`)?.click())
      const record = document.querySelector('[role="dialog"]')
      if (!record) throw new Error('No terminal record dialog')
      const term = [...record.querySelectorAll('dt')].find((entry) => entry.textContent === 'Took')
      expect(term?.nextElementSibling?.textContent).toBe(took)
      await choose('Close', record)
    }
  })

  it('keeps every served line on the task route and bounds the drawer placement to the newest 200', async () => {
    const asked: string[] = []
    const lines = Array.from({ length: 205 }, (_, i) => line(i + 1, { recordName: 'vinaya.step.started', position: i }))
    const mockFetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        const address = String(input)
        asked.push(address)
        if (address.includes('task=8')) return Response.json(page(lines.slice(0, 1)))
        const firstPage = address.endsWith('after=0')
        return Response.json(firstPage ? page(lines.slice(0, 100), { more: true }) : page(lines.slice(100)))
      },
      { preconnect: fetch.preconnect }
    )
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(mockFetch)
    try {
      const repository = 'acme/widgets'
      const task: TaskView = {
        task: 8,
        title: 'A task',
        state: 'running',
        amber: false,
        reason: null,
        decision: null,
        pr: null,
        prState: null,
        prStateSince: null,
        nowLine: 'Working',
        lastSign: T0,
        whoActs: 'developer',
        command: null,
        model: null,
        machine: null,
        reviewerRoles: [],
        attentionSince: null,
        story: [],
        rounds: [],
        tokens: {}
      }
      const route = await TaskTerminalPage({ params: Promise.resolve({ owner: 'acme', repo: 'widgets', task: '7' }) })
      await act(async () => root.render(route))
      expect(linesOf(container)).toHaveLength(205)
      expect(container.querySelector('h2')?.textContent).toBe('Terminal')
      expect(container.querySelectorAll('h1')).toHaveLength(1)
      expect(container.textContent).not.toContain('Same words as')
      await act(async () => root.render(createElement(TaskTerminal, { repository, task: 7, placement: 'drawer' })))
      const rows = linesOf(container)
      expect(rows).toHaveLength(200)
      expect(rows[0]?.getAttribute('data-terminal-line')).toBe('205')
      expect(rows.at(-1)?.getAttribute('data-terminal-line')).toBe('6')
      expect(container.textContent).not.toContain('Same words as')
      expect(asked).toEqual(
        [0, 100, 0, 100].map((after) => `/api/mission-control/terminal?owner=acme&repo=widgets&task=7&after=${after}`)
      )

      const renderDrawer = (open: boolean) =>
        act(async () => root.render(createElement(TaskDrawer, { repository, task, now: T0, open, onClose: () => {} })))
      await renderDrawer(true)
      expect([...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent)).toEqual([
        'Story',
        'Rounds',
        'Usage',
        'Terminal'
      ])
      expect(asked).toHaveLength(4)
      const tab = await choose('Terminal', document)
      expect(tab.getAttribute('aria-selected')).toBe('true')
      const drawer = document.getElementById(tab.getAttribute('aria-controls') ?? '')
      if (!drawer) throw new Error('No active drawer tab')
      expect(linesOf(drawer)).toHaveLength(1)
      expect(asked.at(-1)).toBe('/api/mission-control/terminal?owner=acme&repo=widgets&task=8&after=0')
      await act(async () => drawer.querySelector<HTMLButtonElement>('[data-terminal-line="1"] button')?.click())
      const record = document.querySelector('[data-slot="dialog-content"]')
      if (!record) throw new Error('No record in drawer')
      expect(record.textContent).toContain('vinaya.step.started')
      await choose('Close', record)
      await renderDrawer(false)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('seat colours and the running test count', () => {
  const view = (lines: TerminalLineView[], tests: TerminalPageView['tests'] | null = null) =>
    new JSDOM(
      renderToStaticMarkup(
        createElement(TerminalView, { repository: 'acme/widgets', task: 7, reading: 'open', leftOut: 0, lines, tests })
      )
    ).window.document
  /** The colour classes of a line's parts: its time and who, its mark and its words. */
  const inksOf = (row: Element) =>
    ['time', 'mark', 'words'].map((name) => {
      let el = row.querySelector(`[data-cell="${name}"]`) as Element | null
      while (el && el !== row && !/(^| )text-(\[color-mix|muted-foreground)/.test(el.getAttribute('class') ?? ''))
        el = el.parentElement
      return (el?.getAttribute('class') ?? '').split(' ').find((c) => /^text-(\[color-mix|muted-foreground)/.test(c))
    })

  it('paint each whole line in its seat’s own colour and the loop’s lines grey', () => {
    const seats = ['Developer', 'Code review', 'Security review', 'Plan review', 'Principal', 'Planner', 'Loop']
    const rows = linesOf(
      view([...seats, 'Security', 'Agent'].map((seat, i) => line(i + 1, { seat, mark: 'failed' })))
    ).reverse()
    const inks = rows.map((row) => {
      const [time, mark, words] = inksOf(row)
      expect([mark, words]).toEqual([time, time])
      return time as string
    })
    expect(new Set(inks.slice(0, 7)).size).toBe(7)
    expect(inks[6]).toBe('text-muted-foreground')
    // A seat's earlier title keeps its colour, and a seat no record names is grey.
    expect(inks.slice(7)).toEqual([inks[2] as string, 'text-muted-foreground'])
  })

  it('say the files done of the total and the number failing above the lines', () => {
    const count = (tests: TerminalPageView['tests'] | null) =>
      view([line(1)], tests).querySelector('[data-test-count]')?.textContent ?? null
    expect(count({ done: 12, total: 40, failed: 1 })).toBe('Tests running: 12 of 40 files done · 1 failing')
    expect(count({ done: 1, total: null, failed: 0 })).toBe('Tests running: 1 file done · 0 failing')
    expect(count(null)).toBeNull()
    const doc = view([line(1)], { done: 1, total: 2, failed: 0 })
    expect(doc.querySelector('[data-terminal-lines] [data-test-count]')).toBeNull()
  })

  it('refuse a page whose count is not whole numbers, and keep one that is', () => {
    const tests = { done: 3, total: null, failed: 1 }
    expect(parseTerminalPage(JSON.stringify(page([line(1)], { tests })))?.tests).toEqual(tests)
    expect(parseTerminalPage(JSON.stringify(page([line(1)], { tests: { ...tests, done: -1 } })))).toBeNull()
  })

  it('keep the served count in a drawer that holds fewer lines than the run has, and drop it when the run ends', async () => {
    const lines = Array.from({ length: 205 }, (_, i) => line(i + 1, { seat: 'Loop' }))
    // The second answer waits to be released, so the first one's count is read before it goes.
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let answers = 0
    const read: TerminalFetch = async () => {
      answers += 1
      if (answers === 1) return page(lines, { tests: { done: 205, total: 300, failed: 7 } })
      await held
      return page([], { next: 205 })
    }
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const before = { window: globalThis.window, document: globalThis.document }
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true
    })
    const container = dom.window.document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          createElement(TaskTerminal, {
            repository: 'acme/widgets',
            task: 7,
            placement: 'drawer',
            read,
            pollMs: 20
          })
        )
      )
      expect(linesOf(container)).toHaveLength(200)
      expect(container.querySelector('[data-test-count]')?.textContent).toBe(
        'Tests running: 205 of 300 files done · 7 failing'
      )
      await act(async () => {
        release()
        await new Promise((resolve) => setTimeout(resolve, 5))
      })
      expect(container.querySelector('[data-test-count]')).toBeNull()
    } finally {
      await act(async () => root.unmount())
      Object.assign(globalThis, before)
    }
  })
})
