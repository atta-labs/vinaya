/**
 * The warning as ink stays amber in the light scheme. The test reads the two rules from the style sheet and computes the
 * mix they ask for, as CSS does it, for many text colours.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

type Colour = { l: number; c: number; h: number | null }

const AMBER = { l: 0.769, c: 0.188, h: 70 }

const sheet = readFileSync(join(import.meta.dir, 'globals.css'), 'utf8')

/** The mix one of the two rules asks for in the light scheme, and what its dark variant paints. */
function ruleOf(utility: string, property: string): { space: string; share: number; dark: string } {
  const found = new RegExp(
    `@utility ${utility} \\{\\s*${property}: color-mix\\(in (\\w+), var\\(--warning\\) (\\d+)%, var\\(--foreground\\)\\);` +
      `\\s*@variant dark \\{\\s*${property}: ([^;]+);`
  ).exec(sheet)
  if (!found) throw new Error(`the rule of ${utility} was not read`)
  return { space: found[1] as string, share: Number(found[2]) / 100, dark: found[3] as string }
}

const radians = (degrees: number) => (degrees * Math.PI) / 180
const degrees = (angle: number) => ((angle * 180) / Math.PI + 360) % 360
const between = (from: number, to: number) => ((to - from + 540) % 360) - 180

function lab({ l, c, h }: Colour) {
  return { l, a: c * Math.cos(radians(h ?? 0)), b: c * Math.sin(radians(h ?? 0)) }
}

/** `color-mix` of `first` at `share` with `second`, in `oklab` or `oklch` (shorter hue, a missing hue taking the other). */
function mix(space: string, share: number, first: Colour, second: Colour): Colour {
  const at = (x: number, y: number) => x * share + y * (1 - share)
  if (space === 'oklch') {
    const from = first.h ?? second.h ?? 0
    const to = second.h ?? from
    return {
      l: at(first.l, second.l),
      c: at(first.c, second.c),
      h: (from + between(from, to) * (1 - share) + 360) % 360
    }
  }
  if (space !== 'oklab') throw new Error(`no mix computed for ${space}`)
  const [x, y] = [lab(first), lab(second)]
  const [a, b] = [at(x.a, y.a), at(x.b, y.b)]
  return { l: at(x.l, y.l), c: Math.hypot(a, b), h: degrees(Math.atan2(b, a)) }
}

describe.each([
  ['text-warning-ink', 'color'],
  ['bg-warning-ink', 'background-color']
])('%s', (utility, property) => {
  const { space, share, dark } = ruleOf(utility, property)
  const ink = (foreground: Colour) => mix(space, share, AMBER, foreground)
  const offAmber = (colour: Colour) => Math.abs(between(AMBER.h, colour.h as number))

  test('keeps the hue of amber with a dark text colour of every tenth hue', () => {
    for (let h = 0; h < 360; h += 10)
      expect({ h, near: offAmber(ink({ l: 0.22, c: 0.05, h })) <= 30 }).toEqual({ h, near: true })
  })

  test('keeps it with a grey, and gives the same colour whether the grey has a hue of 0 or none', () => {
    const withHue = ink({ l: 0.085, c: 0, h: 0 })
    const without = ink({ l: 0.085, c: 0, h: null })
    expect(offAmber(withHue)).toBeLessThanOrEqual(30)
    expect(offAmber(without)).toBeLessThanOrEqual(30)
    expect(withHue.l).toBeCloseTo(without.l, 10)
    expect(withHue.c).toBeCloseTo(without.c, 10)
    expect(withHue.h as number).toBeCloseTo(without.h as number, 10)
  })

  test('is the plain warning in the dark scheme', () => {
    expect(dark).toBe('var(--warning)')
  })
})
