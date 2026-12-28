import { LIVE_STATUS_ROUTE, type LiveState, parseLiveState } from '@/lib/live/status'

/** Time between two questions about the Log, while the page is in front of someone. */
export const ASK_EVERY_MS = 60_000

/** `unknown` until the first answer. */
export type LiveSignal = LiveState | 'unknown'

type Page = Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>
type Ask = () => Promise<LiveState>

async function askSite(): Promise<LiveState> {
  try {
    const response = await fetch(LIVE_STATUS_ROUTE)
    return response.ok ? parseLiveState(await response.text()) : 'down'
  } catch {
    return 'down'
  }
}

/**
 * One signal for the whole site, however many links show it: it asks when the first link appears and then at a slow
 * pace, asks nothing while the tab is hidden, and asks again on return if its last answer has grown old. The answer is
 * kept as the visitor moves from page to page.
 */
export function createLiveSignal(ask: Ask = askSite, page: () => Page = () => document, clock = Date.now) {
  let state: LiveSignal = 'unknown'
  let askedAt = Number.NEGATIVE_INFINITY
  let asking = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const watchers = new Set<() => void>()

  async function next() {
    clearTimeout(timer)
    if (watchers.size === 0 || asking || page().hidden) return
    const wait = askedAt + ASK_EVERY_MS - clock()
    if (wait > 0) {
      timer = setTimeout(next, wait)
      return
    }
    asking = true
    askedAt = clock()
    const answer = await ask()
    asking = false
    if (answer !== state) {
      state = answer
      for (const tell of watchers) tell()
    }
    void next()
  }

  return {
    read: () => state,
    subscribe(tell: () => void) {
      watchers.add(tell)
      if (watchers.size === 1) {
        page().addEventListener('visibilitychange', next)
        void next()
      }
      return () => {
        watchers.delete(tell)
        if (watchers.size > 0) return
        clearTimeout(timer)
        page().removeEventListener('visibilitychange', next)
      }
    }
  }
}

export const liveSignal = createLiveSignal()
