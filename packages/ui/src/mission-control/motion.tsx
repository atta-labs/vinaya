'use client'

import { createContext, type ReactNode, useContext, useMemo, useState } from 'react'

type Motion = { paused: boolean; setPaused: (paused: boolean) => void }

const MotionContext = createContext<Motion>({ paused: false, setPaused: () => {} })

/** The page's one pause switch: the header holds it, the board's glyphs and running dots read it. */
export function MotionProvider({ children }: { children?: ReactNode }) {
  const [paused, setPaused] = useState(false)
  // one value for as long as `paused` holds: a new object on each render would re-render every reader under it,
  // memoized ones included, whenever the provider's parent re-renders
  const value = useMemo(() => ({ paused, setPaused }), [paused])
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>
}

export function useMotion(): Motion {
  return useContext(MotionContext)
}
