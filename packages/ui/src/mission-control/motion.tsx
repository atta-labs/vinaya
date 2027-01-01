'use client'

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react'

type Motion = { paused: boolean; setPaused: (paused: boolean) => void }

const MotionContext = createContext<Motion>({ paused: false, setPaused: () => {} })

const STORAGE_KEY = 'vinaya-motion-paused'

/** The page's one pause switch, kept in this browser: the header holds it, the board's glyphs and running dots read it. */
export function MotionProvider({ children }: { children?: ReactNode }) {
  const [paused, setState] = useState(false)
  // read once the page runs: the server cannot know, and both must first draw the same
  useEffect(() => {
    try {
      setState(window.localStorage.getItem(STORAGE_KEY) === 'true')
    } catch {
      // a browser that keeps nothing starts moving
    }
  }, [])
  const setPaused = useCallback((next: boolean) => {
    setState(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next))
    } catch {
      // the switch still holds until the page is left
    }
  }, [])
  // one value for as long as `paused` holds: a new object on each render would re-render every reader under it,
  // memoized ones included, whenever the provider's parent re-renders
  const value = useMemo(() => ({ paused, setPaused }), [paused, setPaused])
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>
}

export function useMotion(): Motion {
  return useContext(MotionContext)
}
