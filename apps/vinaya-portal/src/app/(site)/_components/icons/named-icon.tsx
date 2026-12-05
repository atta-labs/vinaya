'use client'

import type { IconProps } from '@vinaya/ui'
import { iconForName } from './registry'

/** The icon beside a product, agent or subject name; nothing for a name with no drawing. */
export function NamedIcon({ name, ...props }: IconProps & { name: string }) {
  const Icon = iconForName(name)
  return Icon ? <Icon {...props} /> : null
}
