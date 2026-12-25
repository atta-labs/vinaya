import type { ColorScheme } from '@vinaya/ui'
import type { CSSProperties } from 'react'
import type { Schemes } from '../../_lib/theme-schemes'

/* Half a row in light beside half a row in dark, on one page. The theme writes its light values on the page's root only,
   so on a dark page no class can bring them back inside it. Each half is therefore painted with the values read from the
   live theme, scheme by scheme; until they are read it wears the page's own. */

/** What paints a thing in one scheme's own colours: each property names a variable of the theme. */
export function wear(
  schemes: Schemes | null,
  scheme: ColorScheme,
  parts: Partial<Record<'background' | 'color' | 'borderColor' | 'outlineColor', string>>
): CSSProperties {
  const values = schemes?.[scheme]
  return Object.fromEntries(
    (Object.entries(parts) as [string, string][]).map(([property, name]) => [
      property,
      values?.[name] || `var(--${name})`
    ])
  ) as CSSProperties
}

export const SCHEMES = ['light', 'dark'] as const satisfies readonly ColorScheme[]
