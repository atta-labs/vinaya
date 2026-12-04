import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import TaskTerminalPage from '@/app/task/[owner]/[repo]/[task]/page'
import {
  parseTerminalPage,
  type TaskView,
  type TerminalLineView,
  type TerminalPageView
} from '@/lib/mission-control-protocol'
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
  it('render oldest first with time, mark, seat, round and words, and a failed step’s error line beneath', () => {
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
    expect(rows.map((r) => r.getAttribute('data-terminal-line'))).toEqual(['1', '2', '3', '4', '5', '6'])
    const [first, second, third, fourth, fifth, sixth] = rows as [Element, Element, Element, Element, Element, Element]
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
  })

  it('an unknown task is said to be not found, never shown as an empty terminal', async () => {
    const read: TerminalFetch = async () => 'not-found'
    await act(async () =>
      root.render(createElement(TaskTerminal, { repository: 'acme/widgets', task: 9, read, pollMs: 1_000 }))
    )
    expect(container.querySelector('[data-terminal-reading="not-found"]')).not.toBeNull()
  })

  it('combines seat, round, failures and file or command filters and restores every line when cleared', async () => {
    await renderLines([
      line(1),
      line(2, { seat: 'Code review', round: 2 }),
      line(3, { seat: 'Security', round: 2, mark: 'failed', words: 'Failed running bun test' }),
      line(4, { seat: 'Loop', round: null, mark: 'failed', words: 'A check failed' }),
      line(5, { seat: 'Agent' })
    ])
    const shown = () => linesOf(container).map((row) => Number(row.getAttribute('data-terminal-line')))
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    if (!input) throw new Error('No terminal search input')
    expect(input.getAttribute('data-slot')).toBe('input')
    const find = (value: string) =>
      act(async () => {
        input.value = value
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
    for (const [seat, n] of [
      ['Developer', 1],
      ['Code review', 2],
      ['Security', 3],
      ['Loop', 4]
    ] as const) {
      await choose(seat)
      expect(shown()).toEqual([n])
      await choose(seat)
    }
    await choose('Code review')
    await choose('Security')
    expect(shown()).toEqual([2, 3])
    await choose('R1')
    expect(shown()).toEqual([])
    await choose('R2')
    expect(shown()).toEqual([2, 3])
    await choose('Failures only (2)')
    expect(shown()).toEqual([3])
    await find('  BUN TEST  ')
    expect(shown()).toEqual([3])
    await find('file-2.ts')
    expect(shown()).toEqual([])
    await choose('Failures only (2)')
    expect(shown()).toEqual([2])
    await choose('All')
    await choose('Code review')
    await choose('Security')
    await find('')
    expect(shown()).toEqual([1, 2, 3, 4, 5])
  })

  it('counts arrivals after scrolling up and resumes following with back to live', async () => {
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
    expect(viewport.scrollTop).toBe(300)
    await scrollTo(30)
    expect(container.textContent).toContain('Not following · you scrolled up')
    expect(container.textContent).toContain('0 new lines · back to live')
    await show(5)
    expect(viewport.scrollTop).toBe(30)
    expect(linesOf(viewport)).toHaveLength(5)
    await choose('2 new lines · back to live')
    expect(viewport.scrollTop).toBe(500)
    expect(container.textContent).not.toContain('Not following')
    await show(6)
    expect(viewport.scrollTop).toBe(600)
    await scrollTo(30)
    await show(7)
    expect(container.textContent).toContain('1 new line · back to live')
    await scrollTo(600)
    expect(container.textContent).not.toContain('Not following')
    expect(container.textContent).not.toContain('back to live')
    await show(8)
    expect(viewport.scrollTop).toBe(800)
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
      expect(container.textContent).toContain('Not following · you scrolled up')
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
      expect(container.textContent).toContain('Not following · you scrolled up')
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
        seat: 'Security',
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
    await act(async () => container.querySelector<HTMLButtonElement>('[data-terminal-line="1"]')?.click())
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.querySelector('h2')?.textContent).toBe('Terminal record')
    expect([...document.querySelectorAll('[role="dialog"] tbody tr > *')].map((el) => el.textContent)).toEqual([
      'Record name',
      'execute_tool Bash',
      'Seat',
      'Security',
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
      await act(async () => container.querySelector<HTMLButtonElement>(`[data-terminal-line="${n}"]`)?.click())
      const record = document.querySelector('[role="dialog"]')
      if (!record) throw new Error('No terminal record dialog')
      const row = [...record.querySelectorAll('tr')].find((entry) => entry.querySelector('th')?.textContent === 'Took')
      expect(row?.querySelector('td')?.textContent).toBe(took)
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
      expect(container.textContent).not.toContain('all on the task page')
      await act(async () => root.render(createElement(TaskTerminal, { repository, task: 7, placement: 'drawer' })))
      const rows = linesOf(container)
      expect(rows).toHaveLength(200)
      expect(rows[0]?.getAttribute('data-terminal-line')).toBe('6')
      expect(rows.at(-1)?.getAttribute('data-terminal-line')).toBe('205')
      expect(container.textContent).toContain('last 200 lines · all on the task page')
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
      expect(drawer.textContent).toContain('last 200 lines · all on the task page')
      expect(asked.at(-1)).toBe('/api/mission-control/terminal?owner=acme&repo=widgets&task=8&after=0')
      await act(async () => drawer.querySelector<HTMLButtonElement>('[data-terminal-line="1"]')?.click())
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
