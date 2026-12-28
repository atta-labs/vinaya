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

/** The index just past the bracket that closes the one opened before `from`, or -1 when none does. */
function closingEnd(text: string, from: number): number {
  let depth = 1
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i + 1
  }
  return -1
}

/**
 * `markup` with each `var(--x)`, its fallback included, replaced by the dark theme's own colour. Null when one of them
 * has no colour or cannot be read: a fallback is never used in its place.
 */
export function paintDark(markup: string, theme: CMSTheme | null | undefined): string | null {
  let painted = ''
  let at = 0
  for (let start = markup.indexOf('var('); start !== -1; start = markup.indexOf('var(', at)) {
    const inside = start + 'var('.length
    const end = closingEnd(markup, inside)
    const name = end === -1 ? undefined : markup.slice(inside, end - 1).match(/^\s*--([a-z0-9-]+)\s*(?:,|$)/)?.[1]
    const field = name?.replace(/-([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase())
    const hex = field ? darkThemeHex(theme, field) : null
    if (!hex) return null
    painted += markup.slice(at, start) + hex
    at = end
  }
  return painted + markup.slice(at)
}

/**
 * What the share picture is drawn with: its three colours and the painted mark. Null when any of them is missing, and
 * then there is no picture at all, so a picture without the mark is never shown or stored.
 */
export function sharePictureParts(theme: CMSTheme | null | undefined, logoMarkup: string | null) {
  const ground = darkThemeHex(theme, 'background')
  const ink = darkThemeHex(theme, 'foreground')
  const quietInk = darkThemeHex(theme, 'mutedForeground')
  const mark = logoMarkup ? paintDark(logoMarkup, theme) : null
  return ground && ink && quietInk && mark ? { ground, ink, quietInk, mark } : null
}
