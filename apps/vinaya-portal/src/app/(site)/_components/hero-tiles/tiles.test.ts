import { describe, expect, it } from 'bun:test'
import { PARTS } from '@/app/(site)/brain/_components/BrainTilesHero'
import { STEPS } from '@/app/(site)/harness/_components/HarnessTilesHero'
import { strokesOf } from './tiles-letters'
import { OPENING_MARKS } from './tiles-marks'
import { tileRects, type TilesConfig } from './tiles-scene'
import { timesOf } from './tiles-timing'
import { TIMING } from './tiles-tokens'

const rowOf = (count: number, more: Partial<TilesConfig> = {}): TilesConfig => ({
  tiles: Array.from({ length: count }, (_, i) => ({ word: `Tile ${i}` })),
  ...more
})
const PAGES = { harness: STEPS, brain: PARTS }

describe('the run of the tiles', () => {
  it.each(Object.entries(PAGES))('goes from tile to tile and is over in time on the %s page', (_, config) => {
    const { settled, sets, land, close, ready, end } = timesOf(config)
    expect(sets[0]).toBeLessThan(settled)
    for (const [i, lands] of land.entries()) {
      expect(lands).toBeGreaterThan(sets[i] ?? 0)
      expect(close[i]).toBeGreaterThan(lands)
      if (i > 0) expect(sets[i]).toBe(close[i - 1] ?? 0)
    }
    expect(end).toBeGreaterThan(close.at(-1) ?? 0)
    expect(end).toBeLessThanOrEqual(5.8)
    // everything cut into a tile is cold before its flames meet
    for (const [i, cold] of ready.entries()) {
      expect(cold).toBeGreaterThan(land[i] ?? 0)
      expect(cold).toBeLessThanOrEqual(close[i] ?? 0)
    }
  })

  it('breaks the opening only once its edge is closed', () => {
    expect(TIMING.hold).toBeGreaterThan(TIMING.lap)
    expect(timesOf(rowOf(4)).settled).toBe(0)
    expect(timesOf(rowOf(4, { opening: { mark: 'brain' } })).settled).toBeCloseTo(TIMING.hold + TIMING.split, 6)
  })

  it('takes a planned tile like any other', () => {
    const planned = rowOf(3)
    planned.tiles[2] = { word: 'Later', planned: true }
    expect(timesOf(planned).land).toEqual(timesOf(rowOf(3)).land)
  })
})

describe('where the tiles stand', () => {
  it.each([1, 2, 3, 4, 5])('sets %i in one row, inside the stage and apart', (count) => {
    for (const [width, height] of [
      [1008, 264],
      [720, 204],
      [390, 116],
      [320, 95]
    ] as const) {
      const rects = tileRects(rowOf(count), width, height)
      expect(rects).toHaveLength(count)
      for (const [i, { x, y, width: w, height: h }] of rects.entries()) {
        const next = rects[i + 1]
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x + w).toBeLessThanOrEqual(width)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(y + h).toBeLessThanOrEqual(height)
        if (next) expect(next.x).toBeGreaterThan(x + w)
        if (next) expect(next.y).toBe(y)
      }
    }
  })
})

describe('what is cut into the tiles', () => {
  it('has a way through every letter the pages write', () => {
    const words = Object.values(PAGES).flatMap(({ tiles }) => tiles.flatMap(({ word, label = '' }) => [word, label]))
    const letters = new Set([...words, 'Planned'].join('').replaceAll(' ', ''))
    const straight = JSON.stringify(strokesOf('\u0000'))
    for (const letter of letters) expect([letter, JSON.stringify(strokesOf(letter))]).not.toEqual([letter, straight])
  })

  it('knows a mark, with strokes the fire can run, for each opening', () => {
    for (const { engraving: mark } of Object.values(OPENING_MARKS))
      for (const { d, width, duration } of mark.strokes) {
        expect(d).not.toBe('')
        expect(width).toBeGreaterThan(0)
        expect(duration).toBeGreaterThan(0)
      }
    for (const { opening } of Object.values(PAGES)) expect(opening && opening.mark in OPENING_MARKS).toBe(true)
  })
})
