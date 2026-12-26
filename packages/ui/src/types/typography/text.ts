/** @category typography */
import type * as React from 'react'

/**
 * Text element options.
 */
export type TextAs =
  | 'p'
  | 'span'
  | 'small'
  | 'strong'
  | 'em'
  | 'label'
  | 'div'
  | 'li'
  | 'dt'
  | 'dd'
  | 'pre'
  | 'figcaption'

/**
 * Text size options.
 */
export type TextSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl'

/** A size that grows with the window: from the start, from the `sm` width and from the `lg` width. */
export type TextSizeAt = { base: TextSize; sm?: TextSize; lg?: TextSize }

/**
 * Text weight options.
 */
export type TextWeight = 'normal' | 'medium' | 'semibold' | 'bold'

/**
 * Typographic roles. Each carries its own size, line height and tracking; a prop you write beats the role's.
 * - `eyebrow`: mono, uppercase, open tracking — a label above a title
 * - `lead`: the paragraph under a section title
 * - `intro`: a larger lead, for a page or a hero
 * - `title`: a card or step title set in body text
 * - `figure`: a large number or symbol
 * - `stat`: a headline figure in a row of statistics, larger than `figure`
 */
export type TextVariant = 'eyebrow' | 'lead' | 'intro' | 'title' | 'figure' | 'stat'

/**
 * Font family, from the theme's `--font-sans`, `--font-mono` and `--font-serif`.
 */
export type TypeFamily = 'sans' | 'mono' | 'serif'

/**
 * Text colour, from the theme: `muted` (secondary), `foreground` (full ink, inside a muted
 * parent), `accent` (the theme's `--ring`, darkened in the light scheme so it reads small), or a status: `success`, `warning`, `destructive`.
 */
export type TypeTone = 'muted' | 'foreground' | 'accent' | 'success' | 'warning' | 'destructive'

/**
 * Line height.
 */
export type TypeLeading = 'none' | 'tight' | 'snug' | 'normal' | 'relaxed' | 'loose'
/**
 * Letter spacing, from Tailwind's tracking scale; `normal` is the theme's `--tracking-normal`.
 */
export type TypeTracking = 'tighter' | 'tight' | 'normal' | 'wide' | 'wider' | 'widest'

/**
 * Text component props contract.
 * Renders semantic text elements with consistent typography.
 * All template implementations must satisfy this interface.
 */
export interface TextProps extends React.HTMLAttributes<HTMLElement> {
  /** Render as different element
   * @default 'p'
   */
  as?: TextAs
  /** Typographic role */
  variant?: TextVariant
  /** Visual size, one for every screen width or one from each width on; beats the role's own at every width
   * @default the role's size, 'md' without one
   */
  size?: TextSize | TextSizeAt
  /** Text weight; the role's own when omitted */
  weight?: TextWeight
  /** Font family; inherited when omitted */
  family?: TypeFamily
  /** Text colour; inherited when omitted */
  tone?: TypeTone
  /** Line height; the role's or the size's own when omitted */
  leading?: TypeLeading
  /** Letter spacing; the role's own when omitted */
  tracking?: TypeTracking
  /** Set in capitals */
  caps?: boolean
  /** Set in italics */
  italic?: boolean
}
