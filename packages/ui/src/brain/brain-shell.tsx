import type { ReactNode } from 'react'
import { VinayaFooter, type VinayaFooterProps } from '../footer'

type FooterProps = Pick<VinayaFooterProps, 'logoUrl' | 'logoMarkup' | 'siteUrl' | 'brainHref'>

export type BrainShellProps = {
  /** The header, then the screen in its `main`. */
  children: ReactNode
} & (({ footer?: true } & FooterProps) | { footer: false })

/**
 * Vinaya Brain's frame: the whole window, its header and screen on the one page background every Brain screen shares,
 * and the Vinaya footer at the foot unless the app turns it off with `footer={false}`.
 */
export function BrainShell({ children, ...shell }: BrainShellProps) {
  return (
    <div className='flex min-h-dvh w-full flex-col bg-background text-foreground'>
      {children}
      {shell.footer === false ? null : <BrainFooter {...shell} />}
    </div>
  )
}

function BrainFooter({ logoUrl, logoMarkup, siteUrl, brainHref }: FooterProps) {
  return <VinayaFooter logoUrl={logoUrl} logoMarkup={logoMarkup} siteUrl={siteUrl} brainHref={brainHref} />
}
