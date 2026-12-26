import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ENGRAVING_CLASSES, ENGRAVING_CUT, ENGRAVING_FIRE, ENGRAVING_LIT } from '../lib/engraving'
import { EngravedMark } from './engraved-mark'

describe('EngravedMark', () => {
  test('is simply engraved by default, with nothing of the fire in it', () => {
    const markup = renderToStaticMarkup(<EngravedMark />)
    expect(markup).toContain('data-state="engraved"')
    expect(markup).not.toContain('stroke-dashoffset')
    expect(markup).not.toContain('feTurbulence')
  })

  test('with fire, starts as bare metal until it is seen', () => {
    const markup = renderToStaticMarkup(<EngravedMark fire />)
    expect(markup).toContain('data-state="bare"')
    expect(markup).toContain('stroke-dashoffset')
  })

  test('is as dark on a page as the numbers other drawings of it read say', () => {
    const classes = ([dark = 0, light = 0]: number[]) =>
      `opacity-${Math.round(light * 100)} dark:opacity-${Math.round(dark * 100)}`
    expect(ENGRAVING_CLASSES).toEqual({ floor: classes(ENGRAVING_CUT.floor), wall: classes(ENGRAVING_CUT.wall) })
  })

  test('is decoration: hidden from assistive technology', () => {
    expect(renderToStaticMarkup(<EngravedMark />)).toContain('aria-hidden="true"')
  })

  test('is defined at rest and lit, each for both schemes', () => {
    const { dark, light } = ENGRAVING_LIT
    const glows = [light.floor, ...light.heat, light.lip, light.spill]
    for (const pair of [ENGRAVING_CUT.floor, ENGRAVING_CUT.wall]) expect(pair).toHaveLength(2)
    const strengths = [
      ...ENGRAVING_CUT.floor,
      ...ENGRAVING_CUT.wall,
      dark.floor,
      ...[dark.wall, light.wall, ...glows].map((l) => l.strength)
    ]
    for (const strength of strengths) {
      expect(strength).toBeGreaterThan(0)
      expect(strength).toBeLessThanOrEqual(1)
    }
    for (const { color } of glows) expect(ENGRAVING_FIRE[color]).toContain('var(--')
  })
})
