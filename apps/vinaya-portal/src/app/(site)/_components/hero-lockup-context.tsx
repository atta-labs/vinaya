'use client'

import { createContext, type ReactNode, useCallback, useContext, useRef } from 'react'

/**
 * The single-lockup mechanism. This file is the mechanism's home, so its rule is stated here:
 *
 *   There is exactly one lockup in the DOM, and the topbar owns it. The hero renders no
 *   wordmark; it docks the topbar's lockup node at once (via `lockup-flip.js`'s
 *   `dockImmediately`), its transform `none`, so the landing is exact by construction —
 *   the element was never anywhere else.
 *
 * The bar and its logo are whole in the page's own render, on the landing as everywhere, so the docking changes nothing
 * a visitor sees. `data-bare` on `TopBarChromeHost` would say that the bar has no surface of its own; no page renders it
 * so. The nodes reach the hero through this context because the two do not render inside each other: `HeroLockup` is
 * inside the topbar, `VinayaHeroEmblem` inside the page.
 *
 * Registration is via callback refs, not `useRef` + `useEffect`: callback refs fire during
 * React's commit phase, before any component's effects run, regardless of where in the
 * tree the ref-holding element sits. That ordering guarantee is what lets the hero's own
 * mount effect read fully-populated nodes on its very first run, with no subscription or
 * re-render needed — `getNodes()` reads a plain mutable object, not React state.
 *
 * Because the nodes outlive the hero, every inline style the hero writes onto them is the
 * hero's to undo: its unmount cleanup calls `lockup-flip.js`'s `resetLockup` after stopping
 * the loop, so no other route ever inherits a mid-animation transform. The cleanup acts on
 * the nodes the hero captured at attach time, not on a fresh `getNodes()` read: a second
 * `HeroLockup` instance (the mobile menu sheet renders the `logo` slot again) re-registers
 * these keys while it's open and nulls them when it closes.
 */

type LockupNodeKey = 'lockup' | 'word' | 'desc' | 'mark' | 'bar'
type LockupNodes = Record<LockupNodeKey, HTMLElement | null>

interface HeroLockupContextValue {
  setNode: (key: LockupNodeKey, el: HTMLElement | null) => void
  getNodes: () => LockupNodes
}

const HeroLockupContext = createContext<HeroLockupContextValue | null>(null)

export function HeroLockupProvider({ children }: { children: ReactNode }) {
  const nodesRef = useRef<LockupNodes>({ lockup: null, word: null, desc: null, mark: null, bar: null })
  const setNode = useCallback((key: LockupNodeKey, el: HTMLElement | null) => {
    nodesRef.current[key] = el
  }, [])
  const getNodes = useCallback(() => nodesRef.current, [])

  return <HeroLockupContext.Provider value={{ setNode, getNodes }}>{children}</HeroLockupContext.Provider>
}

/** For components that OWN a lockup node (the topbar's lockup, its chrome bar). */
export function useHeroLockupRegister() {
  const ctx = useContext(HeroLockupContext)
  if (!ctx) throw new Error('useHeroLockupRegister must be used within a HeroLockupProvider')
  return ctx.setNode
}

/** For the hero, which reads the registered nodes once and drives them via rAF. */
export function useHeroLockupNodes() {
  const ctx = useContext(HeroLockupContext)
  if (!ctx) throw new Error('useHeroLockupNodes must be used within a HeroLockupProvider')
  return ctx.getNodes
}
