'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Terminal } from 'lucide-react'
import { useCopy } from '../lib/use-copy'
import { cn } from '../lib/utils'
import { CopySign, CopyStatus } from './copy-button'

// A terminal-styled, click-to-copy command: `$ <command>` in a box that stays dark in both colour schemes (the
// foreground ink as a fill in light, the card surface in dark). The box stays perfectly still: no scale and no
// hover treatment, which is why it is its own component and not a `Button` variant.
const terminalCommandVariants = cva(
  'flex max-w-full cursor-pointer items-center rounded-lg border border-border bg-foreground text-left font-mono leading-none text-background dark:bg-card dark:text-card-foreground',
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
  const { answer, copy } = useCopy(command)
  return (
    <>
      <Ariakit.Button
        data-slot='terminal-command'
        onClick={copy}
        aria-label={`Copy ${command}`}
        className={terminalCommandVariants({ size })}
      >
        <Terminal className='size-[1.1em] shrink-0 text-success' />
        <span className='text-background/60 dark:text-muted-foreground'>$</span>
        <span data-slot='terminal-command-text' className='min-w-0 whitespace-normal [overflow-wrap:anywhere]'>
          {command}
        </span>
        <CopySign
          answer={answer}
          className={cn('size-[1.1em] shrink-0', !answer && 'text-background/60 dark:text-muted-foreground')}
        />
      </Ariakit.Button>
      <CopyStatus answer={answer} />
    </>
  )
}
