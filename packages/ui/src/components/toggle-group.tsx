'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { motion, useReducedMotion } from 'motion/react'
import * as React from 'react'
import { cn } from '../lib/utils'
import { RadioGroup, type RadioGroupProps, RadioItem, type RadioItemProps } from './radio-group'

// shadcn's ToggleGroup on the library's own RadioGroup: one Tab stop, the arrows move and pick, Space and Enter pick.
// One item is always on: pressing the one that is on leaves it on.

const toggleGroupVariants = cva('inline-flex w-fit max-w-full items-center gap-1 rounded-lg p-1', {
  variants: {
    variant: {
      default: 'bg-muted',
      outline: 'border border-border'
    }
  },
  defaultVariants: { variant: 'default' }
})

const toggleGroupItemVariants = cva(
  [
    'relative isolate inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md font-normal text-muted-foreground transition-colors',
    'hover:text-foreground data-checked:text-primary-foreground',
    'disabled:pointer-events-none disabled:opacity-50',
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
  ],
  {
    variants: {
      size: {
        sm: 'h-8 px-3 text-sm',
        default: 'h-9 px-4 text-base max-lg:h-11',
        lg: 'h-11 px-5 text-base',
        // a sign alone, square
        icon: 'size-8 max-lg:size-11'
      }
    },
    defaultVariants: { size: 'default' }
  }
)

type ToggleGroupSize = NonNullable<VariantProps<typeof toggleGroupItemVariants>['size']>

const ToggleGroupContext = React.createContext<{ size: ToggleGroupSize; fill: string }>({ size: 'default', fill: '' })

type ToggleGroupProps = Omit<RadioGroupProps, 'value'> &
  VariantProps<typeof toggleGroupVariants> & {
    /** One of the items is on. Several at once are not in the library: use a `Toggle` for each. */
    type: 'single'
    value?: string
    size?: ToggleGroupSize
  }

/** Two or three views or settings side by side, one of them on. Name it with `aria-label`. */
function ToggleGroup({ type, variant, size = 'default', className, ...props }: ToggleGroupProps) {
  // one name a group, so the fill slides between its own items and never to another group's
  const fill = React.useId()
  const context = React.useMemo(() => ({ size, fill }), [size, fill])
  return (
    <ToggleGroupContext.Provider value={context}>
      <RadioGroup
        className={cn(toggleGroupVariants({ variant }), className)}
        {...props}
        data-slot='toggle-group'
        data-type={type}
        data-variant={variant ?? 'default'}
      />
    </ToggleGroupContext.Provider>
  )
}

type ToggleGroupItemProps = Omit<RadioItemProps, 'render'>

function ToggleGroupItem({ className, children, ...props }: ToggleGroupItemProps) {
  const { size, fill } = React.useContext(ToggleGroupContext)
  const store = Ariakit.useRadioContext()
  const on = Ariakit.useStoreState(store, (state) => state?.value === props.value)
  const still = useReducedMotion() ?? false
  return (
    <RadioItem
      render={<button type='button' />}
      // Ariakit adds it once the page runs; written here it is in the server's page too
      role='radio'
      className={cn(toggleGroupItemVariants({ size }), className)}
      {...props}
      data-slot='toggle-group-item'
    >
      {on ? (
        <motion.span
          aria-hidden
          data-slot='toggle-group-fill'
          layoutId={fill}
          transition={still ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 38 }}
          className='absolute inset-0 -z-10 rounded-md bg-primary'
        />
      ) : null}
      {children}
    </RadioItem>
  )
}

export { ToggleGroup, ToggleGroupItem, type ToggleGroupItemProps, type ToggleGroupProps }
