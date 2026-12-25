import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Button, type ButtonProps } from './button'

/** The class list the button renders, one class per entry. */
function classesOf(props: ButtonProps): string[] {
  return (/class="([^"]*)"/.exec(renderToStaticMarkup(<Button {...props}>word</Button>))?.[1] ?? '').split(/\s+/)
}

describe('Button', () => {
  test('an inline button has no height, padding or type size of its own, whatever its size', () => {
    for (const size of [undefined, 'default', 'xs', 'sm', 'lg', 'block'] as const) {
      const classes = classesOf({ variant: 'inline', size })
      expect(classes).toEqual(expect.arrayContaining(['h-auto', 'p-0', 'text-[length:inherit]']))
      expect(classes.filter((name) => /^(?:h-\d|p[xy]?-[1-9]|text-(?:xs|sm|lg)$)/.test(name))).toEqual([])
    }
  })

  test('any other button keeps the height and padding of its size', () => {
    expect(classesOf({ variant: 'outline' })).toEqual(expect.arrayContaining(['h-9', 'px-4', 'py-2']))
  })

  test('a working button is busy, keeps its words, and is not the kind of disabled that drops the focus', () => {
    const markup = renderToStaticMarkup(<Button loading>Try again</Button>)
    expect(markup).toContain('aria-busy="true"')
    expect(markup).toContain('aria-disabled="true"')
    expect(markup).not.toMatch(/<button[^>]* disabled=/)
    expect(markup).toContain('Try again')
    expect(markup).toContain('animate-spin motion-reduce:animate-none')
    const rest = renderToStaticMarkup(<Button>Try again</Button>)
    expect(rest).not.toMatch(/aria-busy|aria-disabled|button-spinner/)
    // one that is disabled for its own reason stays so while it works
    expect(renderToStaticMarkup(<Button loading disabled />)).toMatch(/<button[^>]* disabled=""/)
  })
})
