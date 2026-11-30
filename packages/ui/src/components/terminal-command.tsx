'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Check, Copy, Terminal } from 'lucide-react'
import { useState } from 'react'

// A terminal-styled, click-to-copy command: `$ <command>` in a box that stays dark in both colour schemes (the
// foreground ink as a fill in light, the card surface in dark). The box stays perfectly still: no scale and no
// hover treatment, which is why it is its own component and not a `Button` variant.
const terminalCommandVariants = cva(
  'flex max-w-full cursor-pointer items-center rounded-lg border border-border bg-foreground text-left font-mono leading-none text-background outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-card dark:text-card-foreground',
  {
    variants: {
      size: {
        default: 'gap-4 px-7 py-5 text-base sm:text-xl',
        sm: 'gap-3 px-4 py-3 text-sm'
      }
    },
    defaultVariants: { size: 'default' }
  }
)

export function TerminalCommand({ command, size }: { command: string } & VariantProps<typeof terminalCommandVariants>) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    await navigator.clipboard.writeText(command)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  return (
    <Ariakit.Button onClick={copy} aria-label={`Copy ${command}`} className={terminalCommandVariants({ size })}>
      <Terminal className='size-[1.1em] shrink-0 text-success' />
      <span className='text-background/60 dark:text-muted-foreground'>$</span>
      <span className='min-w-0 whitespace-normal [overflow-wrap:anywhere]'>{command}</span>
      {copied ? (
        <Check className='size-[1.1em] shrink-0' />
      ) : (
        <Copy className='size-[1.1em] shrink-0 text-background/60 dark:text-muted-foreground' />
      )}
    </Ariakit.Button>
  )
}
