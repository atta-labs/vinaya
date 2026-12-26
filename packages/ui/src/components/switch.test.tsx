import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Switch } from './switch'

describe('Switch', () => {
  test('is a switch that says whether it is on, under the name it is given', () => {
    const on = renderToStaticMarkup(<Switch checked aria-label='Vinaya merges' />)
    expect(on).toMatch(/^<button[^>]*role="switch"/)
    expect(on).toContain('aria-checked="true"')
    expect(on).toContain('aria-label="Vinaya merges"')
    expect(renderToStaticMarkup(<Switch aria-label='Vinaya merges' />)).toContain('aria-checked="false"')
    expect(renderToStaticMarkup(<Switch disabled aria-label='Vinaya merges' />)).toContain('disabled=""')
  })

  test('with two sides fills the one that is picked, in its own tone', () => {
    const pickedOf = (checked: boolean) =>
      /<span data-slot="switch-side" data-picked="" class="([^"]*)">([^<]*)/.exec(
        renderToStaticMarkup(
          <Switch checked={checked} aria-label='Merge' sides={['Person', 'Vinaya']} tones={['accent', 'success']} />
        )
      )
    expect(pickedOf(false)?.[2]).toBe('Person')
    expect(pickedOf(false)?.[1]).toContain('ring-ring')
    expect(pickedOf(true)?.[2]).toBe('Vinaya')
    expect(pickedOf(true)?.[1]).toContain('ring-success')
  })

  test('moves its thumb only for a reader who did not ask for less motion', () => {
    expect(renderToStaticMarkup(<Switch aria-label='Merge' />)).toMatch(
      /switch-thumb"[^>]*motion-reduce:transition-none/
    )
  })
})
