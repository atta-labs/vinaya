'use client'

import type { IconSize } from '@vinaya/ui'
import { NamedIcon } from './icons'
import iconCycle from './menu-icon-cycle.module.css'

/** Three icons taking turns in one place. A client component, so a menu can draw it at the size of its own slot. */
export function CyclingMenuIcon({
  names,
  size = 'card'
}: {
  names: readonly [string, string, string]
  size?: IconSize
}) {
  return (
    <span className={iconCycle.cycle} aria-hidden='true'>
      {names.map((name) => (
        <span key={name}>
          <NamedIcon name={name} size={size} still />
        </span>
      ))}
    </span>
  )
}
