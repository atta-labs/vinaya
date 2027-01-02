import { describe, expect, it } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BarLine } from './bar-line'

describe('the line along the top bar while the Log is read', () => {
  it('takes no room, being laid over the foot of the bar and unread by assistive technology', () => {
    const html = renderToStaticMarkup(createElement(BarLine))
    expect(html).toContain('data-slot="bar-line"')
    expect(html).toContain('absolute inset-x-0 bottom-0')
    expect(html).toContain('aria-hidden="true"')
  })
})
