'use client'

import { Check, Copy, X } from 'lucide-react'
import type * as React from 'react'
import { COPY_WORDS, type CopyAnswer, useCopy } from '../lib/use-copy'
import { cn } from '../lib/utils'
import { Button, type ButtonProps } from './button'

/** The sign on a copy control: two sheets, then a tick or a cross for what came of the press. */
export function CopySign({ answer, className }: { answer: CopyAnswer; className?: string }) {
  const Icon = answer === 'copied' ? Check : answer === 'failed' ? X : Copy
  return <Icon aria-hidden className={className} />
}

/** What came of a copy, for a screen reader: empty until there is something to say. */
export function CopyStatus({ answer }: { answer: CopyAnswer }) {
  return (
    <span role='status' data-slot='copy-status' className='sr-only'>
      {answer ? COPY_WORDS[answer] : ''}
    </span>
  )
}

export type CopyButtonProps = Omit<ButtonProps, 'value' | 'onClick' | 'asChild' | 'loading' | 'children'> & {
  /** What is copied: the text, or how to read it at the press. Reading nothing says the copy failed. */
  value: string | (() => string | null | undefined)
  /** What it copies, for a button that is only its sign. */
  label?: string
  /** Words beside the sign. "Copied" and "Copy failed" take their place without moving anything. */
  children?: React.ReactNode
}

/** Copies a text, and says on the button and to a screen reader whether it worked. */
export function CopyButton({
  value,
  label = 'Copy',
  children,
  variant = 'ghost',
  size = children ? 'sm' : 'icon-sm',
  className,
  ...props
}: CopyButtonProps) {
  const { answer, copy } = useCopy(value)
  return (
    <>
      <Button
        variant={variant}
        size={size}
        aria-label={children ? undefined : label}
        data-copy={answer ?? undefined}
        onClick={copy}
        className={cn('shrink-0', className)}
        {...props}
      >
        <CopySign answer={answer} />
        {children ? (
          // every word it can show lies in one cell, so it is as wide as the longest; its own stays its name
          <span className='grid text-left *:col-start-1 *:row-start-1'>
            <span className={cn(answer && 'opacity-0')}>{children}</span>
            {(['copied', 'failed'] as const).map((each) => (
              <span key={each} aria-hidden className={cn(answer !== each && 'invisible')}>
                {COPY_WORDS[each]}
              </span>
            ))}
          </span>
        ) : null}
      </Button>
      <CopyStatus answer={answer} />
    </>
  )
}
