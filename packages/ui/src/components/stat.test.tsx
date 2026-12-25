import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Stat } from './stat'

describe('Stat', () => {
  test('says the figure and what it counts, in spans, so it may stand inside a button', () => {
    const markup = renderToStaticMarkup(<Stat value='12' label='running' note='of 14' />)
    expect(markup).toMatch(/stat-value"[^>]*>12</)
    expect(markup).toMatch(/stat-label"[^>]*>running</)
    expect(markup).toMatch(/stat-note"[^>]*>of 14</)
    expect(markup).not.toMatch(/<(?!\/?span)/)
  })

  test('a figure that is not known is a dash, spoken as not known, whatever its colour; zero is a figure', () => {
    const unknown = renderToStaticMarkup(<Stat value={null} label='running' tone='success' />)
    expect(unknown).toContain('—')
    expect(unknown).toContain('not known')
    expect(unknown).not.toContain('text-success')
    const zero = renderToStaticMarkup(<Stat value={0} label='running' tone='success' />)
    expect(zero).toMatch(/stat-value"[^>]*>0</)
    expect(zero).toContain('text-success')
    expect(zero).not.toContain('not known')
  })

  test('the one that calls for a person takes the ink of what holds it', () => {
    const markup = renderToStaticMarkup(<Stat value={1} label='needs you' tone='warning' emphasis />)
    expect(markup).toContain('font-bold')
    expect(markup).not.toMatch(/text-(warning|muted|foreground)/)
  })
})
