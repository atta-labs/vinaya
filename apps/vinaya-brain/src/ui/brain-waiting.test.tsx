import { expect, test } from 'bun:test'
import { DEFAULT_STATISTICS_FILTERS } from '@vinaya/statistics'
import { Listening, LISTENING_LINES, MotionProvider, StatisticsBoard, useMotion, WorkingLine } from '@vinaya/ui'
import { JSDOM } from 'jsdom'
import { act, createElement, type ReactNode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

/** Draws `node` in a page of its own, runs `check`, and puts the globals back. */
async function drawn(node: ReactNode, check: (container: HTMLElement) => Promise<void> | void): Promise<void> {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const g = globalThis as Record<string, unknown>
  const names = ['window', 'document', 'HTMLElement', 'Element', 'Node', 'IS_REACT_ACT_ENVIRONMENT']
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(g, name)] as const)
  Object.assign(g, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true
  })
  const container = dom.window.document.getElementById('root') as HTMLElement
  const root = createRoot(container)
  try {
    await act(async () => root.render(node))
    await check(container)
  } finally {
    await act(async () => root.unmount())
    for (const [name, was] of saved) {
      if (was) Object.defineProperty(g, name, was)
      else delete g[name]
    }
  }
}

/** The page with its pause switch pressed. */
function Paused({ children }: { children?: ReactNode }) {
  const { setPaused } = useMotion()
  useEffect(() => setPaused(true), [setPaused])
  return children
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

test('a timed working line counts the seconds it has been there, and its words are read once', async () => {
  await drawn(createElement(WorkingLine, { words: 'Reading the Log', timed: true }), async (container) => {
    expect(container.querySelector('.sr-only')?.textContent).toBe('Reading the Log')
    expect(container.textContent).not.toContain('1s')
    await wait(1_100)
    expect(container.textContent).toContain('1s')
  })
})

test('with motion paused the dots stand still and the listening line stays', async () => {
  const page = createElement(
    MotionProvider,
    null,
    createElement(Paused, null, createElement(Listening, { title: 'No task is on the board.' }))
  )
  await drawn(page, async (container) => {
    expect(container.querySelector('[data-part=dots][data-still]')).not.toBeNull()
    const line = () => container.querySelector('[data-slot=listening-line] .sr-only')?.textContent
    const first = line()
    await wait(4_200)
    expect(line()).toBe(first as string)
  })
}, 10_000)

test('the changing line is kept from assistive technology, and the board words are not', () => {
  const markup = renderToStaticMarkup(createElement(Listening, { title: 'No task is on the board.' }))
  expect(markup).toContain('<span aria-hidden="true" data-slot="listening-line"')
  expect(markup).toContain(LISTENING_LINES[0] as string)
  expect(markup.split('data-slot="listening-line"')[0]).toContain('No task is on the board.')
})

test('the Statistics loading screen says how far the Log is read', () => {
  const picture = {
    kind: 'reading',
    filters: { ...DEFAULT_STATISTICS_FILTERS, repository: 'acme/shop' },
    progress: { read: 3, total: 9 },
    log: { read: 200_000, total: 300_000, since: '2026-12-12T00:00:00.000Z' }
  } as const
  const links = { answerHref: (id: string) => id, boardHref: '/', runHref: () => null, connectHref: '/' }
  const markup = renderToStaticMarkup(createElement(StatisticsBoard, { picture, links }))
  expect(markup).toMatch(/200,000 of 300,000 records · from 12 December · 3 of 9 runs/)
})
