'use client'

import { type RefObject, useEffect, useState } from 'react'
import type { DesignSystemPage } from '../../_data/nav'

/**
 * How far under the top of the window a section's start still counts as reached, in px. It stands a little under the bar
 * (56), below where a link to a section stops it (80).
 */
const REACHED = 224

/**
 * The id of the section being read: the last one whose start has passed under the bar. The first until then, and
 * the last at the very end of the page, which a short one never reaches.
 */
export function useSectionInView(
  page: DesignSystemPage,
  /** The box the page scrolls in. */
  box: RefObject<HTMLElement | null>,
  main: RefObject<HTMLElement | null>
): string | undefined {
  const [found, setFound] = useState<{ href: string; id: string } | null>(null)
  useEffect(() => {
    const pane = box.current
    if (!pane) return
    let frame = 0
    const read = () => {
      frame = 0
      const { top } = pane.getBoundingClientRect()
      let id = page.sections[0]?.id
      for (const section of page.sections) {
        const start = document.getElementById(section.id)?.getBoundingClientRect().top
        if (start !== undefined && start - top <= REACHED) id = section.id
      }
      if (pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2)
        id = page.sections.at(-1)?.id
      if (id) setFound((last) => (last?.href === page.href && last.id === id ? last : { href: page.href, id }))
    }
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(read)
    }
    read()
    pane.addEventListener('scroll', soon, { passive: true })
    // a picture that arrives late, or a narrower window, moves the sections with no scroll
    const sized = new ResizeObserver(soon)
    sized.observe(pane)
    if (main.current) sized.observe(main.current)
    return () => {
      pane.removeEventListener('scroll', soon)
      sized.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [page, box, main])
  return found?.href === page.href ? found.id : page.sections[0]?.id
}
