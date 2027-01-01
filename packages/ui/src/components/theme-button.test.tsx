import { afterAll, beforeAll, describe, expect, it, jest, spyOn } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { usePulse } from './theme-button'

const globals = globalThis as unknown as Record<string, unknown>
const saved = { window: globals.window, document: globals.document, act: globals.IS_REACT_ACT_ENVIRONMENT }

beforeAll(() => {
  jest.useFakeTimers()
  const { window } = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true })
  Object.assign(globals, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  window.setTimeout = globalThis.setTimeout as unknown as typeof window.setTimeout
  window.clearTimeout = globalThis.clearTimeout as unknown as typeof window.clearTimeout
})

afterAll(() => {
  jest.useRealTimers()
  Object.assign(globals, { window: saved.window, document: saved.document, IS_REACT_ACT_ENVIRONMENT: saved.act })
})

describe('the theme button’s pulse', () => {
  it('runs on its own clock, and neither starts nor replays when the visitor comes or goes', async () => {
    let now = 0
    const clock = spyOn(performance, 'now').mockImplementation(() => now)
    const random = spyOn(Math, 'random').mockReturnValue(0)
    let pulse = -1
    const Probe = ({ busy }: { busy: boolean }) => {
      pulse = usePulse(true, busy)
      return null
    }
    const root = createRoot(document.createElement('div'))
    const draw = (busy: boolean) => act(async () => root.render(<Probe busy={busy} />))
    // in steps, so the hook reads a clock that has moved with the timers
    const pass = async (ms: number) => {
      for (let i = 0; i < ms; i += 500) {
        now += 500
        await act(async () => void jest.advanceTimersByTime(500))
      }
    }
    try {
      now = 10_000
      await draw(false)
      expect(pulse).toBe(0)
      await pass(4000)
      expect(pulse).toBe(1)

      await draw(true)
      expect(pulse).toBe(0)
      await pass(12_000)
      expect(pulse).toBe(0)

      await draw(false)
      // leaving brings nothing back, and the one due just after is skipped
      expect(pulse).toBe(0)
      await pass(4000)
      expect(pulse).toBe(0)
      await pass(4000)
      expect(pulse).toBeGreaterThan(0)
    } finally {
      await act(async () => root.unmount())
      clock.mockRestore()
      random.mockRestore()
    }
  })
})
