'use client'

import { useEffect, useRef, useState } from 'react'
import { rowId } from './setting-row'

/** The setting in view while the page scrolls; a click names it at once. */
export function useNear(ids: readonly string[]) {
  const [near, setNear] = useState(ids[0]!)
  const held = useRef(0)
  useEffect(() => {
    setNear(ids[0]!)
    const look = () => {
      if (Date.now() < held.current) return
      const end = window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
      const passed = ids.filter((id) => (document.getElementById(rowId(id))?.getBoundingClientRect().top ?? 180) < 180)
      setNear((end ? ids.at(-1) : passed.at(-1)) ?? ids[0]!)
    }
    window.addEventListener('scroll', look, { passive: true })
    return () => window.removeEventListener('scroll', look)
  }, [ids])
  const hold = (id: string) => {
    // the smooth scroll passes other rows on its way, which must not move the mark
    held.current = Date.now() + 1000
    setNear(id)
  }
  // a part just changed to has no row of the one before
  return [ids.includes(near) ? near : ids[0]!, hold] as const
}
