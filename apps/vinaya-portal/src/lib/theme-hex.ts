import type { CMSTheme } from '@vinaya/cms'
import { formatHex } from 'culori'

/**
 * A colour of the CMS theme's dark group as hex. The picture generator reads neither CSS variables nor the `oklch()`
 * values a theme may hold, and paints black for them without an error. Null when the theme lacks the colour or it
 * cannot be read, so the caller decides what to leave out; there is no fallback colour.
 */
export function darkThemeHex(theme: CMSTheme | null | undefined, field: string): string | null {
  const stored = theme?.dark?.[field]
  const value = typeof stored === 'string' ? stored : stored?.value
  return formatHex(value) ?? null
}

/** `markup` with each `var(--x)` replaced by the dark theme's own colour, or null when one of them has none. */
export function paintDark(markup: string, theme: CMSTheme | null | undefined): string | null {
  let complete = true
  const painted = markup.replace(/var\(\s*--([a-z0-9-]+)[^)]*\)/g, (_, name: string) => {
    const field = name.replace(/-([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase())
    const hex = darkThemeHex(theme, field)
    if (!hex) complete = false
    return hex ?? ''
  })
  return complete ? painted : null
}
