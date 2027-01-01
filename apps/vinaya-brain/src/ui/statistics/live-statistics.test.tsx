import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import {
  DEFAULT_STATISTICS_FILTERS,
  type StatisticsAnswer,
  type StatisticsGap,
  type StatisticsReply
} from '@vinaya/statistics'
import { demoStatisticsPicture } from '@vinaya/statistics/demo'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { mockNextNavigation, TestSearchParams } from '@/testing/next-navigation'

mockNextNavigation()
const { LiveStatisticsAnswer, LiveStatisticsBoard } = await import('./live-statistics')

/** The board's reply with no run in it: the Log read in full, or with `gap` missing from it. */
const noRuns = (gap: StatisticsGap | null): StatisticsReply => ({
  kind: 'picture',
  picture: {
    kind: 'empty',
    filters: { ...DEFAULT_STATISTICS_FILTERS, repository: 'acme/shop' },
    processRuns: { 'vinaya-strict': 0, superpowers: 0, gsd: 0 },
    gap
  }
})

let dom: JSDOM
let root: Root
let container: HTMLElement
/** What the endpoint answers next, one entry a read; the addresses it was asked for. */
let answers: Response[] = []
let asked: string[] = []
const saved = new Map<string, PropertyDescriptor | undefined>()

beforeAll(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  const { window } = dom
  const globals = {
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    fetch: async (address: string) => {
      asked.push(address)
      return answers.shift() ?? new Response(null, { status: 500 })
    },
    IS_REACT_ACT_ENVIRONMENT: true
  }
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
})

afterAll(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  dom.window.close()
})

beforeEach(() => {
  answers = []
  asked = []
  container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
})

const boardState = () => container.querySelector('[data-slot="statistics-board"]')?.getAttribute('data-state')
const tryAgain = () =>
  Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Try again')

test('the Advisor’s question is in the list under its topic and opens', async () => {
  const shown = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
  if (shown.kind !== 'answers') throw new Error('the demo holds no answers')
  const advisor: StatisticsAnswer = {
    id: 'advisor',
    number: 'Q12',
    question: 'Does the Advisor help?',
    figure: null,
    figureLabel: 'no question to the Advisor was recorded',
    figureTone: 'muted',
    bars: [],
    unknowns: [],
    note: null,
    coverage: '12 runs'
  }
  answers = [Response.json({ kind: 'picture', picture: { ...shown, answers: [...shown.answers, advisor] } })]
  await act(async () =>
    root.render(
      <TestSearchParams.Provider value={new URLSearchParams('view=list&question=advisor')}>
        <LiveStatisticsBoard />
      </TestSearchParams.Provider>
    )
  )
  const row = container.querySelector('[role="group"][aria-label="Outcome"] [data-answer="advisor"]')
  expect(row?.getAttribute('aria-pressed')).toBe('true')
  expect(row?.textContent).toContain('Does the Advisor help?')
  expect(container.querySelector('a[href*="/statistics/advisor"]')?.textContent).toContain('Open answer')
})

test('Try again keeps the keyboard’s place: busy while it reads, and the focus stays where the button was', async () => {
  await act(async () => root.render(<LiveStatisticsBoard />))
  const button = tryAgain() as HTMLButtonElement
  let answer: (response: Response) => void = () => {}
  const waiting = new Promise<Response>((done) => {
    answer = done
  })
  const read = globalThis.fetch
  globalThis.fetch = (() => waiting) as unknown as typeof fetch
  try {
    button.focus()
    await act(async () => button.click())
    // what was said stays, on the same button, and it cannot be pressed twice
    expect(boardState()).toBe('failed')
    expect(tryAgain()).toBe(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(document.activeElement).toBe(button)
    await act(async () => answer(Response.json(noRuns(null))))
  } finally {
    globalThis.fetch = read
  }
  expect(boardState()).toBe('empty')
  expect(document.activeElement?.getAttribute('data-slot')).toBe('keep-place')
})

test('a read that failed is said to have failed, and Try again reads once more', async () => {
  answers = [new Response(null, { status: 500 }), Response.json(noRuns(null))]
  await act(async () => root.render(<LiveStatisticsBoard />))
  expect(boardState()).toBe('failed')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Statistics could not be read')
  expect(container.textContent).toContain('The Brain answered 500')
  expect(container.textContent).not.toContain('No finished')

  await act(async () => tryAgain()?.click())
  expect(asked).toHaveLength(2)
  expect(asked[1]).toBe(asked[0] as string)
  expect(boardState()).toBe('empty')
  expect(container.textContent).toContain('No finished Vinaya strict runs in the last 30 days')
  expect(tryAgain()).toBeUndefined()
})

test('an opened answer that could not be read says so, and Try again asks for the same answer', async () => {
  await act(async () => root.render(<LiveStatisticsAnswer id='q1' />))
  expect(boardState()).toBe('failed')
  expect(container.textContent).not.toContain('No finished')
  await act(async () => tryAgain()?.click())
  expect(asked).toHaveLength(2)
  expect(asked.every((address) => address.includes('answer=q1'))).toBe(true)
})

test('an answer with no run behind it says why, from the board’s own read', async () => {
  const missed = noRuns({
    title: 'Log server not reached.',
    text: '',
    sources: [
      { name: 'this machine', reached: true, detail: 'read' },
      { name: 'Log server', reached: false, detail: 'not reached' }
    ]
  })
  answers = [Response.json({ kind: 'detail', detail: null } satisfies StatisticsReply), Response.json(missed)]
  await act(async () => root.render(<LiveStatisticsAnswer id='q1' />))
  expect(boardState()).toBe('partial')
  expect(container.textContent).not.toContain('No finished Vinaya strict runs')
})
