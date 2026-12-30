import type { TerminalFetch, TerminalLineView } from '@vinaya/mission-control'
import { LIVE_TERMINAL_ROUTE, type LiveTerminalReply, parseLiveTerminal } from './wire'

/** Time between two reads of a terminal that has nothing more to hand. */
export const TERMINAL_EVERY_MS = 4_000

export type TerminalReaderOptions = {
  fetchImpl?: (url: string) => Promise<Pick<Response, 'ok' | 'text'>>
  /** Resolves when the next read may start: after a pause, and once the page is in front of someone. */
  rest?: () => Promise<void>
}

/** A pause, then, while the tab is hidden, the wait for it to come back. */
async function restInView(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, TERMINAL_EVERY_MS))
  while (document.hidden) {
    await new Promise((resolve) => document.addEventListener('visibilitychange', resolve, { once: true }))
  }
}

const contentOf = (line: TerminalLineView) =>
  JSON.stringify([line.at, line.recordName, line.seat, line.round, line.words, line.detail])

/** One run of the component from its first line on: where it stands in the current reading, and what it was handed. */
type Session = {
  reading: string | null
  cursor: number
  handed: number
  resting: boolean
  /** How many times each line was handed, and how many of those the current reading has shown again. */
  shown: Map<string, number>
  again: Map<string, number>
}

const newSession = (): Session => ({
  reading: null,
  cursor: 0,
  handed: 0,
  resting: false,
  shown: new Map(),
  again: new Map()
})

function isNew(session: Session, line: TerminalLineView): boolean {
  const content = contentOf(line)
  const repeats = (session.again.get(content) ?? 0) + 1
  session.again.set(content, repeats)
  if (repeats <= (session.shown.get(content) ?? 0)) return false
  session.shown.set(content, repeats)
  return true
}

/**
 * Reads one task's terminal for the shared terminal component, which adds every page it is handed to the ones it has.
 *
 * Several servers answer the live page, each with its own reading of the Log, and two readings may number the same
 * lines differently. So a cursor is only good at the reading that gave it. When another reading answers, this reads its
 * lines from the start and hands on only those not handed before, by what they say. The numbers the component sees are
 * this reader's own.
 */
export function createTerminalReader(task: number, options: TerminalReaderOptions = {}): TerminalFetch {
  const fetchImpl = options.fetchImpl ?? ((url) => fetch(url))
  const rest = options.rest ?? restInView
  let current = newSession()
  let failing = false

  async function page(after: number): Promise<LiveTerminalReply | null> {
    try {
      const response = await fetchImpl(`${LIVE_TERMINAL_ROUTE}?task=${task}&after=${after}`)
      return response.ok ? parseLiveTerminal(await response.text()) : null
    } catch {
      return null
    }
  }

  /** The next page of the session's reading; `null` when none could be read, or when the readings changed twice over. */
  async function nextPage(session: Session): Promise<LiveTerminalReply | null> {
    const answer = await page(session.cursor)
    if (answer === null || answer.reading === session.reading) return answer
    const first = session.cursor === 0 ? answer : await page(0)
    session.reading = answer.reading
    session.cursor = 0
    session.again = new Map()
    return first?.reading === answer.reading ? first : null
  }

  return async (after) => {
    // The component asks from 0 when it starts over and holds nothing. An earlier run's late answer keeps its own session.
    if (after === 0) current = newSession()
    const session = current
    if (session.resting || failing) await rest()
    const answer = await nextPage(session)
    failing = answer === null
    if (answer === null) return 'failed'
    session.cursor = answer.next
    session.resting = !answer.more
    const lines = answer.lines
      .filter((line) => isNew(session, line))
      .map((line) => {
        session.handed += 1
        return { ...line, n: session.handed }
      })
    // Lines a later reading never held were handed already, or were never this session's to count.
    const leftOut = after === 0 ? answer.leftOut : 0
    return {
      lines,
      next: Math.max(session.handed, 1),
      more: answer.more,
      leftOut,
      ...(answer.tests ? { tests: answer.tests } : {})
    }
  }
}
