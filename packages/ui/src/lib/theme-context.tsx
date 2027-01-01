'use client'

import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { type CMSTheme, generateThemeCSS, loadThemeFonts } from '@vinaya/cms'
import { COLOR_SCHEME_ATTRIBUTE } from './color-scheme'
import { storedTheme, storeTheme } from './theme-storage'

interface ThemeContextValue {
  theme: CMSTheme | null
  styleId: string
  /** Swap the page's theme in place: rewrites the theme style tag (both schemes) and loads the new theme's fonts. */
  setTheme: (theme: CMSTheme) => void
  /** Holds the visitor's pick against the themes on offer now: an edit of it arrives, and one no longer offered goes. */
  refresh: (themes: readonly CMSTheme[]) => void
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: null,
  styleId: '',
  setTheme: () => {},
  refresh: () => {}
})

export function ThemeProvider({
  theme: initial,
  styleId,
  children
}: {
  theme: CMSTheme | null
  styleId: string
  children: React.ReactNode
}) {
  const [theme, setThemeState] = useState(initial)
  const show = useCallback(
    (next: CMSTheme) => {
      const styleEl = styleId ? document.getElementById(styleId) : null
      if (styleEl) styleEl.textContent = generateThemeCSS(next)
      if (next.typography) loadThemeFonts(next.typography)
      setThemeState(next)
    },
    [styleId]
  )
  /** `show`, then the scheme written again, same value: that tells every canvas to read the new colours. */
  const repaint = useCallback(
    (next: CMSTheme) => {
      show(next)
      const root = document.documentElement
      root.setAttribute(COLOR_SCHEME_ATTRIBUTE, root.getAttribute(COLOR_SCHEME_ATTRIBUTE) ?? '')
    },
    [show]
  )
  const setTheme = useCallback(
    (next: CMSTheme) => {
      // picking the site's own theme is no pick: the page follows the site again, whatever it wears later
      storeTheme(next._id === initial?._id ? null : next)
      repaint(next)
    },
    [initial, repaint]
  )
  const refresh = useCallback(
    (themes: readonly CMSTheme[]) => {
      const kept = storedTheme()
      if (!kept || !initial || themes.length === 0) return
      const fresh = themes.find((each) => each._id === kept._id)
      if (fresh && JSON.stringify(fresh) === JSON.stringify(kept)) return
      storeTheme(fresh ?? null)
      repaint(fresh ?? initial)
    },
    [initial, repaint]
  )
  // the page is rendered in the site's theme; the visitor's own is taken up once it runs in the browser
  useEffect(() => {
    const kept = storedTheme()
    if (kept && initial) repaint(kept)
  }, [initial, repaint])
  return <ThemeContext.Provider value={{ theme, styleId, setTheme, refresh }}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  return useContext(ThemeContext)
}
