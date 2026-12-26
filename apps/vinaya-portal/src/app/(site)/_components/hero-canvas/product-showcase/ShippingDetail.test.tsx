import { describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { renderToStaticMarkup } from 'react-dom/server'
import { AGENTS, ShippingDetail } from './ShippingDetail'

describe('the Harness stages diagram', () => {
  const at = (progress: number) =>
    new JSDOM(renderToStaticMarkup(<ShippingDetail progress={progress} />)).window.document

  it('draws every station by its name, and the three ways back', () => {
    const cycle = at(0)
    const names = [...cycle.querySelectorAll('li[aria-label]')].map((li) => li.getAttribute('aria-label'))
    expect(names).toEqual(AGENTS.map(({ name }) => name))
    for (const words of ['plan revised', 'changes requested', 'the next plan'])
      expect(cycle.body.textContent).toContain(words)
  })

  it('moves from the first station to the last with the scroll', () => {
    const current = (progress: number) =>
      at(progress).querySelector('[aria-current="step"]')?.getAttribute('aria-label')
    expect(current(0)).toBe(AGENTS[0]?.name)
    expect(current(1)).toBe(AGENTS.at(-1)?.name)
  })
})
