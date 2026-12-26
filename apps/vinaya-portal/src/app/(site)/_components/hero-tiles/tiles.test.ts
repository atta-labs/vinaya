import { describe, expect, it } from 'bun:test'
import { ENGRAVING_LIT } from '@vinaya/ui'
import { PARTS } from '@/app/(site)/brain/_components/BrainTilesHero'
import { STEPS } from '@/app/(site)/harness/_components/HarnessTilesHero'
import { dipsOf, sunkAt, viewOf } from './tiles-below'
import { relight } from './tiles-carve'
import { strokesOf } from './tiles-letters'
import { OPENING_MARKS } from './tiles-marks'
import { TILE_WEIGHS, weighsOf } from './tiles-place'
import { tileRects, type TilesConfig } from './tiles-scene'
import { timesOf } from './tiles-timing'
import { ENGRAVING, SHAPE, TIMING } from './tiles-tokens'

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

describe('what weighs on the fabric far below the tiles', () => {
  const [width, height] = [1008, SHAPE.room]
  const view = viewOf({ w: width, h: 480, lowest: 240, wide: SHAPE.w })
  /** how deep the sheet is right under a place on the stage, and in the line across that all the dips lie on */
  const under = (x: number, masses: Parameters<typeof dipsOf>[0]) =>
    sunkAt(((x - width / 2) * view.far) / view.lens, view.far, dipsOf(masses, view), view.far)

  it.each(Object.entries(PAGES))('is one hexagon, and then the four where they stand, on the %s page', (_, config) => {
    const at = weighsOf(config)
    const { settled, end } = timesOf(config)
    expect(at(width, height, 0).filter(({ weight }) => weight > 0)).toEqual([
      { x: width / 2, y: height / 2, w: SHAPE.big, weight: 1 }
    ])
    for (const [i, rect] of tileRects(config, width, SHAPE.tall).entries()) {
      const mass = at(width, height, end)[i]
      expect(mass?.x).toBeCloseTo(rect.x + rect.width / 2, 4)
      expect(mass?.y).toBeCloseTo(rect.y + rect.height / 2, 4)
      expect(mass?.w).toBeCloseTo(rect.width, 4)
      expect(mass?.weight).toBe(TILE_WEIGHS)
    }
    // the sheet never jumps while the hexagon breaks
    const line = (T: number) => Array.from({ length: 60 }, (_, n) => under(n * 17, at(width, height, T)))
    let last = line(TIMING.hold - 0.02)
    for (let T = TIMING.hold; T < settled + 0.1; T += 1 / 60) {
      const now = line(T)
      for (const [i, deep] of now.entries()) expect(Math.abs(deep - (last[i] ?? 0))).toBeLessThan(0.16)
      last = now
    }
  })

  it('has a dip of its own under each tile, none between them and none where nothing hangs', () => {
    const masses = weighsOf(STEPS)(width, height, 99)
    expect(masses).toHaveLength(4)
    for (const [i, { x }] of masses.entries()) {
      const next = masses[i + 1]
      if (next) expect(under((x + next.x) / 2, masses)).toBeLessThan(under(x, masses) * 0.6)
    }
    expect(under(-400, masses)).toBeLessThan(0.001)
    expect(under(width / 2, [])).toBe(0)
  })

  it('has its horizon under the lowest hexagon', () => {
    expect(view.horizon).toBeGreaterThan(240)
    expect(view.horizon + view.drop).toBe(480)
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

  /** what `relight` draws in one scheme, its shape `depth` deep: the colours, and how far from its place the shape is drawn
   * each time in black */
  const relit = (dark: boolean, depth = 1) => {
    /* sheets that only note what is drawn on them */
    const drawn: string[] = []
    const moved: number[] = []
    const spare = () => {
      const c = { save() {}, restore() {}, drawImage() {}, shadowColor: '' } as unknown as CanvasRenderingContext2D
      return { canvas: {} as HTMLCanvasElement, c, w: 10, h: 10 }
    }
    const draw = (c: CanvasRenderingContext2D, color: string, dx: number, dy: number) => {
      drawn.push(color, c.shadowColor)
      if (color === 'black') moved.push(Math.hypot(dx, dy))
    }
    const cutting = { coal: ['ember'], flame: ['flame'], gold: ['bright'] }
    relight({ spare, draw, depth, k: 1, pixel: 1, ink: { dark, cut: () => 'black', bare: () => 'grey', cutting } })
    return { drawn, times: (far: number) => moved.filter((m) => Math.abs(m - far) < 1e-6).length }
  }
  const { dark, light } = ENGRAVING_LIT

  it('turns to bare metal with a thin black edge in a dark plate, with no fire in it', () => {
    const { drawn, times } = relit(true)
    expect(drawn).toContain('grey')
    expect(times(dark.edge.solid)).toBeGreaterThan(8)
    expect(drawn.join(' ')).not.toMatch(/ember|flame|bright/)
  })

  it('has a shorter shadow in the small lines of a dark plate', () => {
    const reach = (far: number, depth: number) => far * depth * Math.hypot(ENGRAVING.wallX, ENGRAVING.wallY)
    const { far, small, shallow } = dark.wall
    expect(relit(true, shallow).times(reach(far, shallow))).toBe(1)
    expect(relit(true, shallow / 2).times(reach(small, shallow / 2))).toBe(1)
  })

  it('glows from its floor in a light plate, in the colours of the fire that cut it', () => {
    const { drawn, times } = relit(false)
    const { floor, heat, spill, lip } = light
    for (const { color, strength } of [floor, ...heat, spill]) expect(drawn).toContain(`rgb(${color} / ${strength})`)
    expect(drawn).toContain(`rgb(${lip.color} / 1)`)
    expect(drawn).not.toContain('grey')
    expect(times(dark.edge.solid)).toBe(0)
  })
})
