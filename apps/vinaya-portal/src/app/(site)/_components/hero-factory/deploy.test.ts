import { describe, expect, it } from 'bun:test'
import { FACTORY as PLATE, PRODUCTS } from '@/app/(site)/factory/_components/FactoryTilesHero'
import { outside, TALL } from '../hero-spec/hexagon'
import { CORNER } from '../hero-spec/metal'
import { SHAPE } from '../hero-tiles/tiles-tokens'
import { timesOf } from '../hero-tiles/tiles-timing'
import { pipeWay } from './deploy-pipe'
import { AT, EDGE, FACTORY, NARROW, OVER, PIPE, placeOn, poseAt, restingRects, WAYS, weighsAt } from './deploy'

const ways = Object.keys(WAYS) as (keyof typeof WAYS)[]
/* the canvas at the widths FactoryStage gives it, a little taller than its stage */
const CANVASES = [
  [1008, 345],
  [768, 279],
  [390, 408],
  [320, 371]
] as const

describe('the opening of the factory', () => {
  it.each(ways)('starts with the factory alone (%s)', (way) => {
    const { open, tiles, pipes } = poseAt(way, 0)
    expect(open).toBe(0)
    for (const { out } of tiles) expect(out).toBe(0)
    for (const { drawn, lit } of pipes) expect([drawn, lit]).toEqual([0, 0])
  })

  it.each(ways)(
    'has each tile rise into its frame while the factory is lifted, the first a little ahead (%s)',
    (way) => {
      for (let T = AT.rises[0]![0]! + 0.05; T < AT.shuts[0]!; T += 0.05) {
        const { open, tiles, pipes } = poseAt(way, T)
        expect(open).toBeGreaterThan(0.5)
        expect(tiles[0]!.out).toBeGreaterThanOrEqual(tiles[1]!.out)
        expect(pipes[0]!.drawn).toBeGreaterThanOrEqual(pipes[1]!.drawn)
      }
    }
  )

  it.each(ways)('and is down again, both tiles cut, once all is at rest (%s)', (way) => {
    const { open, tiles } = poseAt(way, AT.end)
    expect(open).toBe(0)
    expect(tiles.every(({ out }) => out === 1)).toBe(true)
    expect(AT.burns + timesOf({ ...PRODUCTS, together: true }).end).toBeLessThanOrEqual(AT.end)
  })

  it('has its own mark cut before all is at rest', () => {
    expect(timesOf({ tiles: [PLATE] }).end).toBeLessThan(AT.end)
  })

  it('cuts both tiles at once, each finished before all is at rest', () => {
    const { land, ready } = timesOf({ ...PRODUCTS, together: true })
    expect(land[0]).toBe(land[1]!)
    for (const cold of ready) expect(AT.burns + cold).toBeLessThan(AT.end)
  })
})

describe('where the two tiles come to rest', () => {
  it.each(CANVASES)('is inside a canvas %i by %i, side by side and apart', (width, height) => {
    const [first, second] = restingRects(width, height) as [DOMRect, DOMRect]
    for (const { x, y, width: w, height: h } of [first, second]) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(width)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y + h).toBeLessThanOrEqual(height)
    }
    expect(second.x).toBeGreaterThan(first.x + first.width)
    expect(second.y).toBeCloseTo(first.y, 6)
    // on a narrow one they are under the factory
    const { y, k } = placeOn(width, height)
    if (width < NARROW) expect(first.y + first.height / 2).toBeGreaterThan(y + (FACTORY / 2) * k)
  })

  it('is as large as a tile of the other heroes on a wide stage', () => {
    expect(restingRects(1008, 298 * 1.16)[0]?.width).toBeCloseTo(SHAPE.w, 0)
  })
})

describe('the pipe round each of the two', () => {
  const way = pipeWay() as [number, number][]

  it('comes out of the side of the factory and goes back in, and never touches the tile it runs round', () => {
    const { tiles } = poseAt('row', AT.end)
    const middle = tiles[1]?.x ?? 0
    for (const end of [way[0], way.at(-1)]) expect(end?.[0]).toBeLessThan(EDGE)
    expect(way[0]?.[1]).toBe(-(way.at(-1)?.[1] ?? 0))
    for (const [x, y] of way) {
      const off = outside(x - middle, y, SHAPE.w / 2, SHAPE.w * CORNER)
      expect(off - PIPE.wide / 2).toBeGreaterThan(10)
      // no higher and no lower than the factory, so the three are level
      expect(Math.abs(y) + PIPE.wide / 2).toBeLessThanOrEqual((FACTORY * TALL) / 2 + 0.01)
    }
  })

  it('is round its tile before that is cut through, and burns once it is closed', () => {
    const [, brain] = poseAt('row', AT.pipes[1]?.[1] ?? 0).pipes
    expect(brain).toEqual({ drawn: 1, lit: 0 })
    expect(poseAt('row', 0).pipes.every(({ drawn }) => drawn === 0)).toBe(true)
    expect(poseAt('row', AT.end).pipes.every(({ drawn, lit }) => drawn === 1 && lit === 1)).toBe(true)
  })
})

describe('the fabric far below the three', () => {
  const [width, height] = CANVASES[0]
  const stage = height / (1 + 2 * OVER)
  const at = (T: number) => weighsAt(width, stage, T)

  it('has only the factory weigh on it at first, and the two as they rise, each less than it', () => {
    expect(at(0).map(({ weight }) => weight)).toEqual([1, 0, 0])
    for (const { weight } of at(AT.end).slice(1)) {
      expect(weight).toBeGreaterThan(0.5)
      expect(weight).toBeLessThan(1)
    }
    // where the page lays their links
    for (const [i, { x, y, width: w, height: h }] of restingRects(width, height).entries()) {
      expect(at(AT.end)[i + 1]?.x).toBeCloseTo(x + w / 2, 4)
      expect((at(AT.end)[i + 1]?.y ?? 0) + OVER * stage).toBeCloseTo(y + h / 2, 4)
    }
  })
})
