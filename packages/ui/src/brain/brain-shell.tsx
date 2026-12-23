import type { ReactNode } from 'react'
import { VinayaFooter, type VinayaFooterProps } from '../footer'

export type BrainShellProps = Pick<VinayaFooterProps, 'logoUrl' | 'logoMarkup' | 'siteUrl' | 'brainHref'> & {
  /** The header, then the screen in its `main`. */
  children: ReactNode
}

/** Vinaya Brain's frame: the whole window, its header and screen on the card surface, and the Vinaya footer at the foot. */
export function BrainShell({ children, ...footer }: BrainShellProps) {
  return (
    <div className='flex min-h-dvh w-full flex-col bg-card text-card-foreground'>
      {children}
      <VinayaFooter {...footer} />
    </div>
  )
}
