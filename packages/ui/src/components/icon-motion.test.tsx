import { afterAll, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { LiveMark } from './live-mark'
import { VinayaBrainIcon } from './vinaya-brain-icon'

describe('drawn motion under reduced motion', () => {
  const g = globalThis as Record<string, unknown>
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const
  const saved = keys.map((key) => [key, g[key]] as const)
  afterAll(() => {
    for (const [key, value] of saved) g[key] = value
  })

  it('takes over what the server drew, and only then holds still', async () => {
    const tree = () =>
      createElement('div', null, createElement(VinayaBrainIcon), createElement(LiveMark, { signal: 'live' }))
    const served = renderToString(tree())
    const dom = new JSDOM(`<!doctype html><div id="root">${served}</div>`, { url: 'http://localhost/' })
    dom.window.matchMedia = ((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      addEventListener: () => {},
      removeEventListener: () => {}
    })) as never
    g.window = dom.window
    g.document = dom.window.document
    g.IS_REACT_ACT_ENVIRONMENT = true
    const container = dom.window.document.getElementById('root') as HTMLElement
    const mismatches: unknown[] = []
    let root: ReturnType<typeof hydrateRoot> | undefined
    await act(async () => {
      root = hydrateRoot(container, tree(), { onRecoverableError: (error) => mismatches.push(error) })
    })
    expect(mismatches).toEqual([])
    // the still drawing is the resting one: no part is left at the first frame of its loop
    expect(container.innerHTML).not.toBe(served)
    await act(async () => root?.unmount())
  })
})
