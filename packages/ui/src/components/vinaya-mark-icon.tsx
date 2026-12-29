'use client'

import { DOT, Glyph, LINE } from './glyph'
import type { IconProps } from './icon-motion'

/** Vinaya itself, where the whole of it acts and not one of its products: the logo's hexagon with its two blades. */
export function VinayaMarkIcon({ className, size, weight, align }: IconProps) {
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='38.6 7 434.8 498'>
      <path {...LINE} d='M256 20L460.4 138V374L256 492L51.6 374V138Z' />
      <path fill='currentColor' d='M64.6 145.5L134.6 105.1Q172 300 262 458L256 477Q118 298 64.6 145.5Z' />
      <path fill='currentColor' d='M447.4 145.5L377.4 105.1Q340 300 250 458L256 477Q394 298 447.4 145.5Z' />
      <path {...DOT} d='M256 205L299 230V280L256 305L213 280V230Z' />
    </Glyph>
  )
}
