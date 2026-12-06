'use client'

import { createContext, type ReactNode, useContext, useState } from 'react'

type Motion = { paused: boolean; setPaused: (paused: boolean) => void }

const MotionContext = createContext<Motion>({ paused: false, setPaused: () => {} })

/** The page's one pause switch: the header holds it, the board's glyphs and running dots read it. */
export function MotionProvider({ children }: { children?: ReactNode }) {
  const [paused, setPaused] = useState(false)
  return <MotionContext.Provider value={{ paused, setPaused }}>{children}</MotionContext.Provider>
}

export function useMotion(): Motion {
  return useContext(MotionContext)
}
