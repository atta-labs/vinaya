import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// The library has one focus look, written once, in `styles/globals.css`. A control that draws its own, or hides the one
// there is, is caught here.
const files = readdirSync(import.meta.dir, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'))
  .map((file) => ({ file, code: readFileSync(join(import.meta.dir, file), 'utf8') }))

/** Popups: their own container takes focus by code when it opens, so it alone hides the line, once in each file. */
const POPUPS = ['dialog', 'dropdown-menu', 'navigation-menu', 'popover', 'select', 'sheet', 'theme-switch']

describe('the one focus look', () => {
  test('is written once, as a solid line in the accent', () => {
    const css = readFileSync(join(import.meta.dir, 'styles/globals.css'), 'utf8')
    expect(css.match(/outline: 2px solid var\(--ring\);/g)).toHaveLength(1)
    expect(css).not.toContain('outline-ring/')
  })

  test('is the only one: no component draws a halo, a ring or a border of its own on focus', () => {
    const own = /ring-ring\/|focus-visible:(?:ring|border|outline)-/
    expect(files.filter(({ code }) => own.test(code)).map(({ file }) => file)).toEqual([])
  })

  test('is hidden only on a popup’s own container', () => {
    const hiding = files.flatMap(({ file, code }) => (code.match(/outline-(?:none|hidden)/g) ?? []).map(() => file))
    expect(hiding.sort()).toEqual(POPUPS.map((name) => join('components', `${name}.tsx`)))
  })
})
