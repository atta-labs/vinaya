/** @category typography */
import type * as React from 'react'
import type { TypeFamily, TypeLeading, TypeTracking, TypeTone } from './text'

/**
 * Heading size options.
 */
export type HeadingSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl'

/**
 * Heading level options (maps to h1-h6).
 */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

/**
 * Heading font-weight options.
 */
export type HeadingWeight = 'normal' | 'medium' | 'semibold' | 'bold'

/**
 * Typographic roles, largest first. Each carries its own size and line height, some a weight or
 * tracking; a prop you write beats the role's.
 * - `display`: a page's hero line
 * - `headline`: a landing section's title
 * - `page`: a document page's title
 * - `title`: a section or panel title
 * - `subtitle`: a sub-section title
 * - `docTitle`, `docSection`, `docSubsection`: the docs scale, 36px, 24px and 18px, all semibold
 */
export type HeadingVariant =
  | 'display'
  | 'headline'
  | 'page'
  | 'title'
  | 'subtitle'
  | 'docTitle'
  | 'docSection'
  | 'docSubsection'

/**
 * Heading component props contract.
 * Renders semantic h1-h6 elements with consistent typography.
 * All template implementations must satisfy this interface.
 */
export interface HeadingProps extends React.HTMLAttributes<HTMLHeadingElement> {
  /** Semantic heading level (renders h1-h6)
   * @default 2
   */
  level?: HeadingLevel
  /** Typographic role; overrides the level's default size */
  variant?: HeadingVariant
  /** Visual size; beats the role's own at every screen width, and the level's default */
  size?: HeadingSize
  /** Font weight; beats the role's own
   * @default the role's weight, 'bold' without one
   */
  weight?: HeadingWeight
  /** Font family; inherited when omitted */
  family?: TypeFamily
  /** Text colour; inherited when omitted */
  tone?: TypeTone
  /** Line height; the role's or size's own when omitted */
  leading?: TypeLeading
  /** Letter spacing; beats the role's own
   * @default the role's tracking, 'tight' without one
   */
  tracking?: TypeTracking
  /** Set in capitals */
  caps?: boolean
  /** Draw the text in the heading's style but not as a heading: no h element, so it adds nothing to the page's outline. */
  plain?: boolean
}
