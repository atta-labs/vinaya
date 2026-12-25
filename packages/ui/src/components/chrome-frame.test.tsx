import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChromeFrame } from './chrome-frame'

/** The class list the frame renders, one class per entry. */
function classesOf(markup: string): string[] {
  return (/class="([^"]*)"/.exec(markup)?.[1] ?? '').split(/\s+/)
}

describe('ChromeFrame', () => {
  test('the window variant draws a bordered window with rounded corners on the card fill', () => {
    const markup = renderToStaticMarkup(<ChromeFrame variant='window'>Mission Control</ChromeFrame>)
    const classes = classesOf(markup)
    expect(markup).toContain('data-slot="chrome-frame"')
    expect(markup).toContain('Mission Control')
    expect(classes).toEqual(
      expect.arrayContaining(['border', 'border-border', 'rounded-lg', 'bg-card', 'text-card-foreground'])
    )
    expect(classes).toContain('overflow-hidden')
  })

  test('the window variant adds no shadow', () => {
    const classes = classesOf(renderToStaticMarkup(<ChromeFrame variant='window' />))
    expect(classes.some((name) => name.startsWith('shadow'))).toBe(false)
  })

  test("a call site's layout class joins the window's and replaces its display", () => {
    const classes = classesOf(renderToStaticMarkup(<ChromeFrame variant='window' className='grid gap-3' />))
    expect(classes).toEqual(expect.arrayContaining(['grid', 'gap-3', 'rounded-lg', 'border']))
    expect(classes).not.toContain('block')
  })

  test('the bar variant runs edge to edge, with one line under it and no radius', () => {
    const classes = classesOf(renderToStaticMarkup(<ChromeFrame variant='bar' />))
    expect(classes).toEqual(expect.arrayContaining(['flex', 'w-full', 'bg-card', 'border-b']))
    expect(classes).not.toContain('rounded-lg')
    expect(classes).not.toContain('border')
  })
})
