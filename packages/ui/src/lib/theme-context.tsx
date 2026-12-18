'use client'

import { createContext, useCallback, useContext, useState } from 'react'
import { type CMSTheme, generateThemeCSS, loadThemeFonts } from '@vinaya/cms'

interface ThemeContextValue {
  theme: CMSTheme | null
  styleId: string
  /** Swap the page's theme in place: rewrites the theme style tag (both schemes) and loads the new theme's fonts. */
  setTheme: (theme: CMSTheme) => void
}

const ThemeContext = createContext<ThemeContextValue>({ theme: null, styleId: '', setTheme: () => {} })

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
  const setTheme = useCallback(
    (next: CMSTheme) => {
      const styleEl = styleId ? document.getElementById(styleId) : null
      if (styleEl) styleEl.textContent = generateThemeCSS(next)
      if (next.typography) loadThemeFonts(next.typography)
      setThemeState(next)
    },
    [styleId]
  )
  return <ThemeContext.Provider value={{ theme, styleId, setTheme }}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  return useContext(ThemeContext)
}
