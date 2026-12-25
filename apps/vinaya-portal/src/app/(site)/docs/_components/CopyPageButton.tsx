'use client'

import { CopyButton } from '@vinaya/ui'

/** Copies the page's text, for pasting into an agent or a chat. */
export function CopyPageButton() {
  return (
    <CopyButton variant='subtle' value={() => document.querySelector<HTMLElement>('[data-doc-article]')?.innerText}>
      Copy page
    </CopyButton>
  )
}
