'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/** What came of the last copy; `null` before one, and again a moment after it was said. */
export type CopyAnswer = 'copied' | 'failed' | null

/** The words for what came of a copy, spoken and drawn. */
export const COPY_WORDS: Record<NonNullable<CopyAnswer>, string> = { copied: 'Copied', failed: 'Copy failed' }

/** How long the answer stays, in ms. */
const ANSWER_STAYS_MS = 1800

/**
 * Copies `value` and says what came of it. A browser may refuse the clipboard (outside https, or where the visitor said
 * no), and a `value` read at the press may find nothing: both are `failed`.
 */
export function useCopy(value: string | (() => string | null | undefined)): {
  answer: CopyAnswer
  copy: () => Promise<void>
} {
  const [answer, setAnswer] = useState<CopyAnswer>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = useCallback(async () => {
    let next: CopyAnswer = 'failed'
    try {
      const text = typeof value === 'function' ? value() : value
      if (text) {
        await navigator.clipboard.writeText(text)
        next = 'copied'
      }
    } catch {
      next = 'failed'
    }
    clearTimeout(timer.current)
    setAnswer(next)
    timer.current = setTimeout(() => setAnswer(null), ANSWER_STAYS_MS)
  }, [value])
  return { answer, copy }
}
