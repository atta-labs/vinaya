'use client'

import { type ReactNode, Suspense, useEffect, useRef, useSyncExternalStore } from 'react'
import { useSearchParams, useServerInsertedHTML } from 'next/navigation'

/* A page's hero, and the one it had before, which `?hero=3d` in its address still shows, to compare. The page is rendered
   ahead of any address, so its own render is always `hero`, and the browser switches as soon as it can read the address;
   until then a mark on <html>, set before the first paint, keeps the tiles out of sight (TilesShell.tsx). */
const MARK = `if(new URLSearchParams(location.search).get('hero')==='3d')document.documentElement.dataset.oldHero=''`
const asksForOld = () => new URLSearchParams(window.location.search).get('hero') === '3d'
const askers = new Set<() => void>()
const listen = (ask: () => void) => {
  askers.add(ask)
  return () => askers.delete(ask)
}

/** Has the address read again each time a visitor moves between the two heroes without leaving the page. It stands in a
 * boundary of its own, so the page is still rendered ahead of any address. */
function AddressWatch() {
  const query = useSearchParams().toString()
  useEffect(() => {
    for (const ask of askers) ask()
  }, [query])
  return null
}

/** `hero`, or `old` where the address asks for it. Give `old` as a lazy component: its code is then fetched only there. */
export function HeroSwitch({ hero, old }: { hero: ReactNode; old: ReactNode }) {
  const asked = useSyncExternalStore(listen, asksForOld, () => false)
  const marked = useRef(false)
  useServerInsertedHTML(() => {
    if (marked.current) return null
    marked.current = true
    return <script>{MARK}</script>
  })
  /* the mark is only for the moment before this runs: kept, it would hide the tiles on a later visit without `hero=3d` */
  useEffect(() => {
    delete document.documentElement.dataset.oldHero
  }, [])
  return (
    <>
      <Suspense>
        <AddressWatch />
      </Suspense>
      {asked ? <Suspense fallback={<div className='h-dvh' />}>{old}</Suspense> : hero}
    </>
  )
}
