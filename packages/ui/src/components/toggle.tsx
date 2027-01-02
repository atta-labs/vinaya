'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'motion/react'
import * as React from 'react'
import { cn } from '../lib/utils'

const toggleVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[color,background-color,box-shadow] duration-200 ease-in-out hover:bg-muted hover:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 relative isolate aria-invalid:border-destructive data-[state=on]:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-transparent',
        outline: 'border border-input bg-transparent hover:bg-accent/40 hover:text-accent-foreground',
        // No fill at rest, on hover or when pressed: the content is the whole look.
        bare: 'bg-transparent hover:bg-transparent hover:text-current data-[state=on]:text-current',
        // A filter chip: outlined and quiet at rest, filled with the primary ink while pressed.
        chip: 'border border-input bg-transparent font-normal text-muted-foreground data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground',
        // One of a row of words in a bar: quiet at rest, in ink with a line along the bar's foot while pressed.
        text: 'rounded-none bg-transparent font-normal text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:text-foreground data-[state=on]:after:absolute data-[state=on]:after:inset-x-1.5 data-[state=on]:after:bottom-0 data-[state=on]:after:h-0.5 data-[state=on]:after:bg-foreground',
        // The same chip for a failures filter: red at rest, filled red while pressed.
        'chip-destructive':
          'border border-destructive/40 bg-transparent font-normal text-destructive hover:text-destructive data-[state=on]:border-destructive data-[state=on]:bg-destructive data-[state=on]:text-destructive-foreground',
        // A count in a strip of tiles that filters what is shown, edged in ink while pressed. A zero count is disabled but
        // stays at full strength in quiet ink, as a reading. The page lays the tile's material over it.
        tile: 'h-auto rounded-xl text-foreground hover:text-foreground disabled:text-muted-foreground disabled:opacity-100 data-[state=on]:ring-2 data-[state=on]:ring-foreground data-[state=on]:ring-offset-2 data-[state=on]:ring-offset-secondary data-[state=on]:text-foreground',
        // The same tile when its count calls for a person: filled with the warning colour, too near the accent for the focus
        // line to show on it, so a band of the page's colour stands under the line.
        'tile-alert':
          '-outline-offset-2 focus-visible:inset-ring-4 focus-visible:inset-ring-background h-auto rounded-xl bg-warning text-[var(--warning-foreground)] hover:bg-warning/90 hover:text-[var(--warning-foreground)] data-[state=on]:ring-2 data-[state=on]:ring-foreground data-[state=on]:ring-offset-2 data-[state=on]:ring-offset-secondary data-[state=on]:text-[var(--warning-foreground)]'
      },
      size: {
        default: 'h-9 min-w-9 px-2',
        sm: 'h-8 min-w-8 px-1.5',
        lg: 'h-10 min-w-10 px-2.5',
        icon: 'size-9',
        // a sign alone that a finger can take below the wide screen
        'icon-touch': 'size-11 lg:size-9'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

/** The variants that spring the accent highlight in behind the content; the rest draw their own pressed look. */
const DRAWS_HIGHLIGHT: ReadonlySet<string> = new Set(['default', 'outline'])

type ToggleProps = Omit<Ariakit.ButtonProps, 'onChange'> &
  VariantProps<typeof toggleVariants> & {
    pressed?: boolean
    defaultPressed?: boolean
    onPressedChange?: (pressed: boolean) => void
  }

// The highlight animates only for a press. A change from outside (a page
// syncing the state after mount) jumps, so nothing fades in or out on load.
// `custom` is whether this change came from a press; AnimatePresence hands
// the current value to a highlight that is leaving.
const highlight = {
  hidden: (pressedNow: boolean) =>
    pressedNow ? { opacity: 0, scale: 0.85 } : { opacity: 0, transition: { duration: 0 } },
  shown: { opacity: 1, scale: 1, transition: { type: 'spring', duration: 0.3, bounce: 0.2 } }
} satisfies Variants

/**
 * A two-state button: `aria-pressed` for assistive technology, `data-state="on|off"` for styling.
 * Pressing it springs an accent highlight in behind the content (and out when released), except
 * in the `bare` variant, which draws no fill at all, and the chip and stat variants, which draw their
 * own pressed look. The button keeps its size on press.
 */
function Toggle({
  className,
  variant,
  size,
  pressed: pressedProp,
  defaultPressed = false,
  onPressedChange,
  onClick,
  children,
  ...props
}: ToggleProps) {
  const [uncontrolled, setUncontrolled] = React.useState(defaultPressed)
  const pressed = pressedProp ?? uncontrolled
  const reduce = useReducedMotion()
  const fromPress = React.useRef(false)
  const animated = fromPress.current && !reduce
  // Cleared after each commit, not during render (React may render twice).
  React.useEffect(() => {
    fromPress.current = false
  })
  return (
    <Ariakit.Button
      render={<motion.button />}
      data-slot='toggle'
      data-state={pressed ? 'on' : 'off'}
      aria-pressed={pressed}
      className={cn(toggleVariants({ variant, size }), className)}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented) return
        fromPress.current = true
        if (pressedProp === undefined) setUncontrolled(!pressed)
        onPressedChange?.(!pressed)
      }}
      {...props}
    >
      <AnimatePresence initial={false} custom={animated}>
        {pressed && DRAWS_HIGHLIGHT.has(variant ?? 'default') && (
          <motion.span
            aria-hidden
            className='absolute inset-0 -z-10 rounded-[inherit] bg-accent'
            custom={animated}
            variants={highlight}
            initial={animated ? 'hidden' : false}
            animate='shown'
            exit='hidden'
          />
        )}
      </AnimatePresence>
      {children}
    </Ariakit.Button>
  )
}

export { Toggle, type ToggleProps }
