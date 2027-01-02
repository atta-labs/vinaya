'use client'

import { ReadingBar } from '@vinaya/ui'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

type StickyDocHeaderProps = {
  /** The page title, always shown on the left of the bar. */
  title: string
  /** The headings that name the page's sections. */
  headingSelector?: string
  /**
   * How far below the scroll pane's top edge a heading still counts as
   * reached. Matches the headings' `scroll-mt-16`, so a deep-linked heading
   * lands just under the bar with the bar already naming it.
   */
  activeOffset?: number
}

/**
 * A docs page's reading bar: once the title scrolls away it fades in, pinned
 * to the top of the pane, frosted over the text beneath, and names the
 * section and sub-section being read (up to three levels with the title). Each
 * level cross-fades as it changes.
 */
export function StickyDocHeader({
  title,
  headingSelector = '.doc-page-content h2, .doc-page-content h3',
  activeOffset = 64
}: StickyDocHeaderProps) {
  const [shown, setShown] = useState(false)
  // The docs pane's full-width slot (`(guide)/layout.tsx`), so the bar spans the pane rather than the article.
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useEffect(() => setSlot(document.getElementById('doc-sticky-slot')), [])
  const [active, setActive] = useState<{ section: string | null; sub: string | null }>({
    section: null,
    sub: null
  })

  useEffect(() => {
    const pane = document.querySelector('[data-docs-scroll]')
    const article = document.querySelector('[data-doc-article]')
    if (!pane || !article) return
    const onScroll = () => {
      const top = pane.getBoundingClientRect().top
      setShown(pane.scrollTop > 120)
      // The last `h2` reached is the section; the last `h3` reached after it, the sub-section.
      let section: string | null = null
      let sub: string | null = null
      for (const heading of article.querySelectorAll(headingSelector)) {
        if (heading.getBoundingClientRect().top - top > activeOffset) break
        if (heading.tagName === 'H2') {
          section = heading.textContent
          sub = null
        } else sub = heading.textContent
      }
      setActive((prev) => (prev.section === section && prev.sub === sub ? prev : { section, sub }))
    }
    pane.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => pane.removeEventListener('scroll', onScroll)
  }, [headingSelector, activeOffset])

  const bar = (
    <ReadingBar
      shown={shown}
      title={title}
      section={active.section ?? 'Overview'}
      sub={active.sub}
      // the article's own box (`(guide)/layout.tsx`)
      boxClassName='max-w-[51rem] lg:px-12'
    />
  )
  return slot ? createPortal(bar, slot) : bar
}
