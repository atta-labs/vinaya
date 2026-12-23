import { describe, expect, it } from 'bun:test'
import {
  FACTORY_TIMELINE,
  HARNESS_TIMELINE,
  heroOpening,
  NAMED_OPENINGS,
  opensAtOnce,
  LANDING_TIMELINE,
  openingRealAt,
  openingStart,
  UNDEPLOY_HOLD_S,
  UNDEPLOY_S,
  RETRACT_TIMELINE,
  SELF_PLAYING_TIMELINE
} from './hero-timeline'

/* the scene second the build-first opening fires its shock wave on (hero-scene.js: WAVE_T plus the charge's shift) */
const WAVE_AT = 2.38
/* the build-first opening's beats from the wave on, in scene seconds, in the order they play (hero-scene.js and
   hero-timeline.ts: the turn after the build plus `holdSeconds`, the infinity 0.35 s behind the wave, the rise at
   `riseAt` of the turn, the mark whole `riseSeconds` later, the energy drained and the mark lit 2.1 s after that) */
const BEATS: [string, number][] = [
  ['shock wave', WAVE_AT],
  ['turn starts', 2.4 + SELF_PLAYING_TIMELINE.holdSeconds],
  ['infinity leaves main', WAVE_AT + 0.35],
  ['rise starts', 2.7 + SELF_PLAYING_TIMELINE.riseAt * SELF_PLAYING_TIMELINE.split * SELF_PLAYING_TIMELINE.autoSeconds],
  [
    'mark whole',
    2.7 +
      SELF_PLAYING_TIMELINE.riseAt * SELF_PLAYING_TIMELINE.split * SELF_PLAYING_TIMELINE.autoSeconds +
      SELF_PLAYING_TIMELINE.riseSeconds
  ],
  [
    'settled',
    2.7 +
      SELF_PLAYING_TIMELINE.riseAt * SELF_PLAYING_TIMELINE.split * SELF_PLAYING_TIMELINE.autoSeconds +
      SELF_PLAYING_TIMELINE.riseSeconds +
      2.1
  ]
]

describe('the build-first opening', () => {
  it('and every other timeline but the retract one run on their own clock', () => {
    for (const t of [SELF_PLAYING_TIMELINE, LANDING_TIMELINE, HARNESS_TIMELINE])
      expect(openingStart(t, WAVE_AT)).toBe(0)
  })

  it('is what a page renders with outside a browser', () => {
    expect(heroOpening(SELF_PLAYING_TIMELINE)).toBe(SELF_PLAYING_TIMELINE)
  })
})

describe('the retract opening', () => {
  const real = (sceneSecond: number) => openingRealAt(RETRACT_TIMELINE, sceneSecond, WAVE_AT)

  it('is the self-playing timeline with only its own fields added', () => {
    const { undeployHold, undeploySeconds, openingAtOnce, ...rest } = RETRACT_TIMELINE
    expect(rest).toEqual(SELF_PLAYING_TIMELINE)
    expect(undeployHold).toBe(UNDEPLOY_HOLD_S)
    expect(undeploySeconds).toBe(UNDEPLOY_S)
    expect(openingAtOnce).toBe(true)
  })

  it('holds 0.8 to 1 s, then contracts its arms into the centre in 0.7 to 1 s', () => {
    expect(UNDEPLOY_HOLD_S).toBeGreaterThanOrEqual(0.8)
    expect(UNDEPLOY_HOLD_S).toBeLessThanOrEqual(1)
    expect(UNDEPLOY_S).toBeGreaterThanOrEqual(0.7)
    expect(UNDEPLOY_S).toBeLessThanOrEqual(1)
  })

  it('fires the shock wave the instant the arms are in the centre', () => {
    expect(real(WAVE_AT)).toBeCloseTo(UNDEPLOY_HOLD_S + UNDEPLOY_S, 9)
  })

  it('plays every later phase in the original order at the original durations', () => {
    const now = BEATS.map(([, s]) => openingRealAt(SELF_PLAYING_TIMELINE, s, WAVE_AT))
    const variant = BEATS.map(([, s]) => real(s))
    for (let i = 1; i < BEATS.length; i++) {
      expect(variant[i]).toBeGreaterThanOrEqual(variant[i - 1] ?? 0)
      expect((variant[i] ?? 0) - (variant[i - 1] ?? 0)).toBeCloseTo((now[i] ?? 0) - (now[i - 1] ?? 0), 9)
    }
  })

  it('is shorter in total by the original build up to its wave less the hold and the contraction', () => {
    const settled = BEATS[BEATS.length - 1]?.[1] ?? 0
    const saved = openingRealAt(SELF_PLAYING_TIMELINE, settled, WAVE_AT) - real(settled)
    expect(saved).toBeCloseTo(WAVE_AT - UNDEPLOY_HOLD_S - UNDEPLOY_S, 9)
  })
})

describe('the factory opening (the homepage’s default)', () => {
  it('is the retract opening with only the factory’s beats added', () => {
    const { factory, ...rest } = FACTORY_TIMELINE
    expect(rest).toEqual(RETRACT_TIMELINE)
    expect(factory).toBeDefined()
  })

  it('tells its story in order, one step at a time and none of them long, then gives way', () => {
    const f = FACTORY_TIMELINE.factory
    if (!f) throw new Error('no factory beats')
    const told = [f.appear, f.power, ...f.steps, f.shuts, f.over]
    for (const [from, to] of told) expect(to).toBeGreaterThan(from)
    for (let i = 1; i < told.length; i++) expect(told[i]?.[0]).toBeGreaterThanOrEqual(told[i - 1]?.[0] ?? 0)
    // the hexagon is quick to come
    expect(f.appear[1] - f.appear[0]).toBeLessThanOrEqual(0.5)
    for (let i = 1; i < f.steps.length; i++) expect(f.steps[i]?.[0]).toBe(f.steps[i - 1]?.[1] ?? 0)
    for (const [from, to] of f.steps) expect(to - from).toBeLessThanOrEqual(1.5)
    expect(f.over[0]).toBeGreaterThanOrEqual(f.steps[4][1])
    // the display opens in a plain face, in time for the first page, and is closed again before the view turns
    expect(f.opens[0]).toBeGreaterThanOrEqual(f.appear[1])
    expect(f.opens[1]).toBeLessThan(f.steps[0][1])
    expect(f.shuts[0]).toBeGreaterThanOrEqual(f.steps[4][1])
    expect(f.over[0]).toBeGreaterThanOrEqual(f.shuts[1])
    // its factory starts up as the display closes, and has had half a second and more by the time the view turns
    expect(f.rises).toBeGreaterThan(f.shuts[0])
    expect(f.rises).toBeLessThan(f.shuts[1])
    expect(f.over[0] - f.rises).toBeGreaterThan(0.5)
    // the turn comes in six and a half seconds or so, the last name cools while the mark stands alone
    expect(f.over[0]).toBeLessThanOrEqual(6.6)
    expect(f.settles[0]).toBeGreaterThan(f.over[0])
    expect(f.settles[1]).toBeLessThanOrEqual(f.over[1])
    expect(f.over[1]).toBeLessThanOrEqual(16)
  })

  it('turns up from its factory at one speed, to the energy, which makes the mark at once and fast, then lets the homepage have it', () => {
    const f = FACTORY_TIMELINE.factory
    if (!f) throw new Error('no factory beats')
    // the view, the energy and the mark's first point meet in one moment
    const [from, full, slows, to] = f.tilts
    expect([from, full, slows, to]).toEqual([from, full, slows, to].toSorted((a, b) => a - b))
    expect(f.forms[0]).toBe(to)
    // fast to the last: one short brake, and no drifting
    expect(to - from).toBeLessThan(3.5)
    expect(to - slows).toBeLessThanOrEqual(0.4)
    // the energy starts up as the stacks come to their height, soon after the turn begins, and grows for all the rest of it
    expect(f.leaves).toBeGreaterThan(f.rises + 0.5)
    expect(f.leaves).toBeLessThanOrEqual(6.5)
    expect(to - f.leaves).toBeGreaterThan((to - from) * 0.7)
    expect(to - f.leaves).toBeLessThan(2.5)
    expect(f.forms[1] - f.forms[0]).toBeLessThanOrEqual(1.5)
    // the ways on come with the mark
    expect(Math.abs(f.settles[0] - f.forms[1])).toBeLessThan(0.2)
    // by the end both have drained and lit it, so nothing changes as this lets go
    const settled = openingRealAt(RETRACT_TIMELINE, BEATS[5]?.[1] ?? 0, WAVE_AT)
    expect(f.over[1]).toBeGreaterThanOrEqual(f.over[0] + (settled - f.joins) / f.pace)
    expect(f.over[1]).toBeGreaterThanOrEqual(f.forms[1] + 2.1)
  })

  it('joins the homepage’s opening well after its shock wave, from a scene that has played from its own start', () => {
    const f = FACTORY_TIMELINE.factory
    if (!f) throw new Error('no factory beats')
    expect(f.joins).toBeGreaterThan(openingRealAt(RETRACT_TIMELINE, WAVE_AT, WAVE_AT) + 2)
    expect(f.over[0]).toBeGreaterThan(f.joins)
  })
})

describe('choosing the opening from the address', () => {
  const at = (search: string) => {
    const g = globalThis as { window?: unknown }
    const saved = g.window
    g.window = { location: { search } }
    try {
      return heroOpening(SELF_PLAYING_TIMELINE)
    } finally {
      g.window = saved
    }
  }

  it('opens the homepage with the factory opening by default: on the plain address and for any value it does not know', () => {
    expect(at('')).toBe(FACTORY_TIMELINE)
    expect(at('?opening=factory')).toBe(FACTORY_TIMELINE)
    expect(at('?opening=')).toBe(FACTORY_TIMELINE)
    expect(at('?opening=retract-redeploy')).toBe(FACTORY_TIMELINE)
    expect(at('?opening=anything')).toBe(FACTORY_TIMELINE)
    // openings that are gone
    expect(at('?opening=preassembled')).toBe(FACTORY_TIMELINE)
    expect(at('?opening=forge')).toBe(FACTORY_TIMELINE)
    expect(at('?opening=constructor')).toBe(FACTORY_TIMELINE)
  })

  it('still plays the former default, the retract opening, by name', () => {
    expect(at('?opening=retract')).toBe(RETRACT_TIMELINE)
    expect(RETRACT_TIMELINE.factory).toBeUndefined()
  })

  it('still plays the build-first opening by name', () => {
    expect(at('?opening=original')).toBe(SELF_PLAYING_TIMELINE)
    expect(SELF_PLAYING_TIMELINE.factory).toBeUndefined()
  })

  it('names every opening but the default, for the page to know whose words to show', () => {
    expect(NAMED_OPENINGS).toEqual(['retract', 'original'])
    for (const name of NAMED_OPENINGS) expect(at(`?opening=${name}`).factory).toBeUndefined()
  })

  it('freezes any opening for a capture with `at`, the plain address included', () => {
    expect(at('?at=3')).toEqual({ ...FACTORY_TIMELINE, captureAt: 3 })
    expect(at('?opening=retract&at=3')).toEqual({ ...RETRACT_TIMELINE, captureAt: 3 })
    expect(at('?opening=original&at=1')).toEqual({ ...SELF_PLAYING_TIMELINE, captureAt: 1 })
  })

  it('switches only the homepage: every other timeline passes through, and the page renders the homepage at once', () => {
    const other = { ...SELF_PLAYING_TIMELINE, firstScreen: false }
    const g = globalThis as { window?: unknown }
    const saved = g.window
    g.window = { location: { search: '' } }
    try {
      expect(heroOpening(other)).toBe(other)
    } finally {
      g.window = saved
    }
    expect(opensAtOnce(SELF_PLAYING_TIMELINE)).toBe(true)
    expect(opensAtOnce(other)).toBe(false)
  })
})
