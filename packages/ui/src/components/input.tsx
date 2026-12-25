import * as Ariakit from '@ariakit/react'
import type * as React from 'react'
import { cn } from '../lib/utils'

type InputProps = Omit<React.ComponentProps<'input'>, 'render'>

function Input({ className, type, ...props }: InputProps) {
  return (
    <Ariakit.Role.input
      data-slot='input'
      type={type}
      className={cn(
        'h-9 w-full min-w-0 rounded-md border border-muted-foreground/70 bg-transparent px-3 py-1 text-base text-foreground transition-colors dark:bg-input/30 md:text-sm',
        'placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground',
        'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        'aria-invalid:border-destructive',
        className
      )}
      {...props}
    />
  )
}

export { Input, type InputProps }
