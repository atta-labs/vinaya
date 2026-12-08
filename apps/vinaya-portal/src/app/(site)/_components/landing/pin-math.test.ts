import { describe, expect, it } from 'bun:test'
import { enterProgress } from './pin-math'

describe('enterProgress', () => {
  it('starts when the top crosses the start line', () => {
    expect(enterProgress(720, 800, 0.9, 0.6)).toBe(0)
    expect(enterProgress(480, 800, 0.9, 0.6)).toBe(0.5)
    expect(enterProgress(0, 800, 0.9, 0.6)).toBe(1)
  })
})
