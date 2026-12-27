import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { SeeLive } from './SeeLive'

describe('See live now', () => {
  it('leads to the live screen and claims nothing before the Log has answered', () => {
    const html = renderToStaticMarkup(<SeeLive />)
    expect(html).toMatch(/<a[^>]*href="\/live"/)
    expect(html).toContain('See live now')
    expect(html).toContain('data-variant="outline"')
  })

  it('leads to live Statistics where asked', () => {
    expect(renderToStaticMarkup(<SeeLive href='/live/statistics' />)).toMatch(/<a[^>]*href="\/live\/statistics"/)
  })
})
