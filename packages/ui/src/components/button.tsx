'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { LoaderCircle } from 'lucide-react'
import type * as React from 'react'
import { singleChild } from '../lib/slot'
import { cn } from '../lib/utils'

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium leading-none transition-[box-shadow,_color,_background-color,_border-color,_outline-color,_text-decoration-color,_fill,_stroke] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        outline:
          'border bg-background hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        ghost: 'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        link: 'text-primary underline-offset-4 hover:underline',
        // the same, underlined at rest: a name in a list that takes the reader to it
        'link-underlined': 'text-primary underline underline-offset-4',
        // a sign beside words that opens more about them, in quiet ink
        quiet: 'text-muted-foreground hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        // one of a list to pick from: a card of its own, and the picked one (`aria-pressed`) edged in the primary
        item: 'border bg-card font-normal text-card-foreground hover:border-foreground/40 aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:ring-1 aria-pressed:ring-primary',
        // a way to something that is running now: the soft success fill, in plain ink
        live: 'border border-success/40 bg-success/12 text-foreground hover:bg-success/20',
        // an outline button at regular weight, for quiet controls
        subtle:
          'border bg-background font-normal hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
        // a word inside running text that acts: the text's own size, family and ink, underlined on hover
        inline:
          'rounded-sm font-[inherit] font-normal text-inherit underline-offset-4 hover:text-foreground hover:underline'
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5',
        lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
        icon: 'size-9',
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-8 rounded-md',
        'icon-lg': 'size-10 rounded-md',
        // a sign alone that a finger can take below the wide screen
        'icon-touch': 'size-11 lg:size-9',
        // words alone in a line of text, tall enough for a finger below the wide screen
        text: 'h-auto px-0 py-1 max-lg:min-h-11',
        // a whole block of content as the button: as tall as it is, text wrapping and left-aligned, no padding
        block: 'h-auto items-stretch justify-start whitespace-normal p-0 text-left font-normal leading-normal'
      }
    },
    // no size gives an inline word a height, a padding or a type size of its own: this comes after the size's classes
    compoundVariants: [
      { variant: 'inline', class: 'h-auto p-0 has-[>svg]:px-0 text-[length:inherit]' },
      { variant: 'item', class: 'h-auto rounded-lg px-3 py-2.5' }
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /**
     * It was pressed and its work is not done: a spinner takes the place of its words and it cannot be pressed again. It
     * keeps its width, its name and the keyboard's focus. A link (`asChild`) has no such state.
     */
    loading?: boolean
    /** A disabled button that keeps the keyboard's focus: said to be disabled, and faded as one. */
    accessibleWhenDisabled?: boolean
  }

/** While it works: its words and signs unseen, not gone, so it keeps its width and its name. */
const LOADING =
  'relative pointer-events-none [-webkit-text-fill-color:transparent] [&_svg:not([data-slot=button-spinner])]:opacity-0'

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  loading = false,
  disabled,
  accessibleWhenDisabled,
  children,
  ...props
}: ButtonProps) {
  const classes = cn(
    buttonVariants({ variant, size }),
    loading && !asChild && LOADING,
    accessibleWhenDisabled && disabled && !loading && 'cursor-not-allowed opacity-50',
    className
  )
  const data = { 'data-slot': 'button', 'data-variant': variant, 'data-size': size }

  // A link (or any element) passed with asChild keeps its own role: Ariakit's
  // Role merges our props into it without adding button semantics.
  if (asChild) {
    const child = singleChild(children)
    if (child) {
      return (
        <Ariakit.Role
          render={child}
          className={classes}
          {...data}
          {...(disabled ? { disabled } : {})}
          {...(props as React.HTMLAttributes<HTMLElement>)}
        />
      )
    }
  }

  return (
    <Ariakit.Button
      className={classes}
      {...data}
      {...props}
      aria-busy={loading || props['aria-busy']}
      // a button that turns `disabled` while it has the focus drops it, so a working one is only said to be
      disabled={loading || disabled}
      accessibleWhenDisabled={loading && !disabled ? true : accessibleWhenDisabled}
    >
      {children}
      {loading ? (
        <span aria-hidden className='absolute inset-0 grid place-items-center'>
          <LoaderCircle data-slot='button-spinner' className='size-4 animate-spin motion-reduce:animate-none' />
        </span>
      ) : null}
    </Ariakit.Button>
  )
}

export { Button, type ButtonProps, buttonVariants }
