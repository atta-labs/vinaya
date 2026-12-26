'use client'

import { COLOR_SCHEME_ATTRIBUTE, type ColorScheme, useTheme } from '@vinaya/ui'
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react'

/* The live theme, read in the browser: every value a page here shows comes from the theme the page is wearing now, in
   both colour schemes, and is read again when the visitor switches the scheme or picks another theme. */

export type ThemeValues = Record<string, string>
export type Schemes = Record<ColorScheme, ThemeValues>

/**
 * Both schemes' values of the named variables (without their dashes). The scheme on show is the page's own computed
 * style. The other one is on the page too, in the theme's style tag, but no element wears it, so it is read from that
 * tag's rules: the dark block, and the plain `:root` one for light.
 */
export function readSchemes(names: readonly string[], page: Document, styleId: string): Schemes {
  const root = page.documentElement
  const shown: ColorScheme = root.getAttribute(COLOR_SCHEME_ATTRIBUTE) === 'light' ? 'light' : 'dark'
  const worn = (page.defaultView ?? window).getComputedStyle(root)
  const tag = styleId ? page.getElementById(styleId) : null
  const rules = [...((tag as HTMLStyleElement | null)?.sheet?.cssRules ?? [])].filter(
    (rule): rule is CSSStyleRule => 'selectorText' in rule
  )
  const isDark = (rule: CSSStyleRule) => rule.selectorText.includes('dark')
  const block = {
    light: rules.find((rule) => !isDark(rule))?.style,
    dark: rules.find(isDark)?.style
  }
  const read = (scheme: ColorScheme) => {
    const style = scheme === shown ? worn : block[scheme]
    return Object.fromEntries(names.map((name) => [name, style?.getPropertyValue(`--${name}`).trim() ?? '']))
  }
  return { light: read('light'), dark: read('dark') }
}

const SchemesContext = createContext<Schemes | null>(null)

/** Reads the theme once for everything inside it, and again whenever it changes. */
export function LiveTheme({ names, children }: { names: readonly string[]; children: ReactNode }) {
  const { styleId } = useTheme()
  const [schemes, setSchemes] = useState<Schemes | null>(null)
  useEffect(() => {
    const read = () => setSchemes(readSchemes(names, document, styleId))
    read()
    const watch = new MutationObserver(read)
    // `style` too: a theme previewed from the CMS is written onto the element itself
    watch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [COLOR_SCHEME_ATTRIBUTE, 'style']
    })
    const tag = styleId ? document.getElementById(styleId) : null
    if (tag) watch.observe(tag, { childList: true, characterData: true, subtree: true })
    return () => watch.disconnect()
  }, [names, styleId])
  return <SchemesContext.Provider value={schemes}>{children}</SchemesContext.Provider>
}

/** Both schemes' values, or null in the page's first render, before anything has been read. */
export const useSchemes = () => useContext(SchemesContext)
