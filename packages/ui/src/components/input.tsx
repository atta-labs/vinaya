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
        'h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base text-foreground shadow-xs outline-none transition-[color,box-shadow] dark:bg-input/30 md:text-sm',
        'placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground',
        'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className
      )}
      {...props}
    />
  )
}

export { Input, type InputProps }
