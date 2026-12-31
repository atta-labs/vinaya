'use client'

import * as Ariakit from '@ariakit/react'
import * as React from 'react'
import { cn } from '../lib/utils'

/** The colour of the side that is picked. */
export type SwitchTone = 'muted' | 'accent' | 'success' | 'primary'

const SIDE_TONES: Record<SwitchTone, string> = {
  muted: 'bg-muted-foreground/25 text-foreground ring-1 ring-muted-foreground',
  accent: 'bg-ring/15 text-foreground ring-1 ring-ring',
  success: 'bg-success/15 text-success ring-1 ring-success',
  primary: 'bg-primary text-primary-foreground ring-1 ring-primary'
}

export type SwitchProps = Omit<
  React.ComponentProps<'button'>,
  'onChange' | 'defaultChecked' | 'children' | 'value' | 'role' | 'type'
> & {
  checked?: boolean
  defaultChecked?: boolean
  onCheckedChange?: (checked: boolean) => void
  /**
   * What it switches between, off first: two short words, or two drawings. The picked side is filled and edged. Without
   * them it is a plain on and off, a thumb in a track. Either way `aria-label` says what being on means.
   */
  sides?: readonly [off: React.ReactNode, on: React.ReactNode]
  /** With `sides`, the colour of each while it is picked, off first; the one in the accent colours the whole edge. */
  tones?: readonly [off: SwitchTone, on: SwitchTone]
  /** `placeholder` has a dashed edge, for a switch that works here but whose setting is not there yet. */
  variant?: 'default' | 'placeholder'
  /**
   * Shows the value and nothing else: said to be read only, out of the keyboard's order, no hover and no change. Its
   * value stays at full ink, unlike a disabled one. Say the picked side in `aria-label` when there are two.
   */
  readOnly?: boolean
}

/** One side of a two-sided switch. */
function Side({ picked, tone, children }: { picked: boolean; tone: SwitchTone; children: React.ReactNode }) {
  return (
    <span
      data-slot='switch-side'
      data-picked={picked ? '' : undefined}
      className={cn(
        'grid h-9 min-w-9 place-items-center rounded-md px-2 text-sm leading-none font-medium transition-colors duration-200 motion-reduce:transition-none lg:h-8 lg:min-w-8',
        picked ? SIDE_TONES[tone] : 'text-muted-foreground'
      )}
    >
      {children}
    </span>
  )
}

/**
 * On or off, taking effect at once: a `switch` for assistive technology. A filter or a tool that stays pressed is a
 * `Toggle` instead.
 */
export function Switch({
  checked,
  defaultChecked = false,
  onCheckedChange,
  sides,
  tones = ['muted', 'primary'],
  variant = 'default',
  readOnly = false,
  className,
  ...props
}: SwitchProps) {
  const [uncontrolled, setUncontrolled] = React.useState(defaultChecked)
  const on = checked ?? uncontrolled
  const tone = tones[on ? 1 : 0]
  return (
    <Ariakit.Checkbox
      render={<button type='button' />}
      role='switch'
      data-slot='switch'
      data-variant={variant}
      data-state={on ? 'on' : 'off'}
      checked={on}
      aria-readonly={readOnly || undefined}
      tabIndex={readOnly ? -1 : undefined}
      onChange={() => {
        if (readOnly) return
        if (checked === undefined) setUncontrolled(!on)
        onCheckedChange?.(!on)
      }}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center border transition-colors duration-200 hover:border-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
        sides
          ? cn(
              'gap-1 rounded-lg bg-card p-1 active:bg-muted',
              tone === 'accent' ? 'border-ring' : 'border-muted-foreground'
            )
          : cn(
              'h-6 w-11 rounded-full px-0.75',
              on
                ? 'border-primary bg-primary hover:bg-primary/90'
                : 'border-muted-foreground bg-transparent active:bg-muted'
            ),
        variant === 'placeholder' && 'border-dashed',
        readOnly && 'pointer-events-none cursor-default',
        className
      )}
      {...(props as unknown as Omit<Ariakit.CheckboxProps, 'render' | 'checked' | 'onChange'>)}
    >
      {sides ? (
        <>
          <Side picked={!on} tone={tones[0]}>
            {sides[0]}
          </Side>
          <Side picked={on} tone={tones[1]}>
            {sides[1]}
          </Side>
        </>
      ) : (
        <span
          aria-hidden
          data-slot='switch-thumb'
          className={cn(
            'size-4 rounded-full transition-transform duration-200 motion-reduce:transition-none',
            on ? 'translate-x-5 bg-primary-foreground' : 'bg-muted-foreground'
          )}
        />
      )}
    </Ariakit.Checkbox>
  )
}
