'use client'

import { useSyncExternalStore } from 'react'

const QUERY = '(prefers-reduced-motion: reduce)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia?.(QUERY)
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

/**
 * The reader's reduced-motion preference, safe to draw with: `false` on the server and while the page is taken over in
 * the browser, so both draw the same, then the reader's own. Use it where the preference changes what is drawn; where
 * it only times an effect, `motion`'s `useReducedMotion` does.
 */
export function useStillPreference(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(QUERY).matches === true,
    () => false
  )
}
