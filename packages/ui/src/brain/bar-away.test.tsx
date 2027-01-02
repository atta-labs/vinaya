import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { LiveMark, type LiveMarkSignal } from '../components/live-mark'
import { barRoom, useBarAway } from './bar-away'

const g = globalThis as Record<string, unknown>
const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const
const saved = keys.map((key) => [key, g[key]] as const)

describe('the bar that makes way', () => {
  let dom: JSDOM
  let root: Root
  let bar: ReturnType<typeof useBarAway>

  function Bar() {
    bar = useBarAway(true, true)
    return null
  }

  const scrollTo = (y: number) =>
    act(async () => {
      Object.defineProperty(dom.window, 'scrollY', { value: y, configurable: true })
      dom.window.dispatchEvent(new dom.window.Event('scroll'))
    })

  beforeAll(async () => {
    dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    g.window = dom.window
    g.document = dom.window.document
    g.IS_REACT_ACT_ENVIRONMENT = true
    Object.defineProperty(dom.window.document.documentElement, 'scrollHeight', { value: 5000 })
    root = createRoot(dom.window.document.getElementById('root') as HTMLElement)
    await act(async () => root.render(createElement(Bar)))
  })

  afterAll(async () => {
    await act(async () => root.unmount())
    for (const [key, value] of saved) g[key] = value
  })

  it('goes on a scroll down, stays on a small slip, and comes back on a scroll up', async () => {
    expect(bar.away).toBe(false)
    expect(barRoom()).toBe(56)
    await scrollTo(400)
    expect(bar.away).toBe(true)
    expect(barRoom()).toBe(0)
    await scrollTo(396)
    expect(bar.away).toBe(true)
    await scrollTo(380)
    expect(bar.away).toBe(false)
    expect(barRoom()).toBe(56)
  })

  it('is there at the top of the page, and when the keyboard reaches it', async () => {
    await scrollTo(600)
    expect(bar.away).toBe(true)
    await scrollTo(0)
    expect(bar.away).toBe(false)
    await scrollTo(600)
    await act(async () => bar.show())
    expect(bar.away).toBe(false)
  })
})

describe('the live mark', () => {
  const drawn = (signal: LiveMarkSignal, wide: boolean) =>
    renderToString(createElement(LiveMark, { signal, wide, animated: false }))
  const hexagons = (html: string) => html.split('lucide-hexagon').length - 1

  it('is three hexagons while updating at every width, and a line while quiet where there is room', () => {
    expect(hexagons(drawn('updating', true))).toBe(3)
    expect(hexagons(drawn('updating', false))).toBe(3)
    expect(hexagons(drawn('quiet', true))).toBe(0)
    expect(drawn('quiet', true)).toContain('<path')
  })

  it('is one hexagon for every other signal where there is not', () => {
    for (const signal of ['live', 'quiet', 'down'] as const) expect(hexagons(drawn(signal, false))).toBe(1)
  })
})
