import { describe, expect, it } from 'bun:test'
import { HARNESS_TIMELINE, type HeroTimeline, LANDING_TIMELINE, SELF_PLAYING_TIMELINE } from './hero-timeline'

const TIMELINES: [string, HeroTimeline][] = [
  ['LANDING_TIMELINE', LANDING_TIMELINE],
  ['SELF_PLAYING_TIMELINE', SELF_PLAYING_TIMELINE],
  ['HARNESS_TIMELINE', HARNESS_TIMELINE]
]

describe.each(TIMELINES)('%s', (_name, t) => {
  it('splits its track into shares between 0 and 1, the turn ending before the camera reaches the ring', () => {
    for (const share of [t.split, t.ringReached, t.riseAt]) {
      expect(share).toBeGreaterThanOrEqual(0)
      expect(share).toBeLessThanOrEqual(1)
    }
    expect(t.split).toBeLessThan(t.ringReached)
  })

  it('takes no negative time and runs the loop at least at its own pace', () => {
    for (const seconds of [t.riseSeconds, t.autoSeconds, t.holdSeconds]) expect(seconds).toBeGreaterThanOrEqual(0)
    expect(t.loopRush).toBeGreaterThanOrEqual(1)
  })

  it('starts the rise on its own clock only when the rise has a clock', () => {
    if (t.riseAt > 0) expect(t.riseSeconds).toBeGreaterThan(0)
  })

  it('names its track with a height Tailwind can generate', () => {
    expect(t.trackClass).toMatch(/\bh-\[\d+(vh|dvh)\]/)
  })
})
