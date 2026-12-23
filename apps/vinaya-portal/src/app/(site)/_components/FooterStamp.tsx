'use client'

import { usePathname } from 'next/navigation'
import { EngravedMark, VINAYA_STAMP_SIZE } from '@vinaya/ui'

/** The footer's engraved logo, on every page but the landing: there the plate right above the footer carries the mark. */
export function FooterStamp() {
  return usePathname() === '/' ? null : <EngravedMark hover={false} className={VINAYA_STAMP_SIZE} />
}
