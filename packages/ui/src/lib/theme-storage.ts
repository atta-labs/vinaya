// A visitor's own theme, kept in this browser. The whole theme is kept with its rendered CSS: the CSS is put back before
// anything is painted, the theme after it so the page's controls know what they show. This is the one place that knows
// where the pick is kept.

import { type CMSTheme, generateThemeCSS, getGoogleFontsUrl } from '@vinaya/cms'

const STORAGE_KEY = 'vinaya-theme'
const FONTS_ORIGIN = 'https://fonts.googleapis.com/'

type Kept = { theme: CMSTheme; css: string; fonts: string | null }

/** The visitor's own theme, none before there is one or where the browser keeps nothing. */
export function storedTheme(): CMSTheme | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Kept | null
    return kept?.theme?._id ? kept.theme : null
  } catch {
    return null
  }
}

/** Keeps the pick; `null` forgets it, so the page follows the site's own theme again. */
export function storeTheme(theme: CMSTheme | null): void {
  try {
    if (!theme) {
      window.localStorage.removeItem(STORAGE_KEY)
      return
    }
    const kept: Kept = {
      theme,
      css: generateThemeCSS(theme),
      fonts: theme.typography ? getGoogleFontsUrl(theme.typography) : null
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(kept))
  } catch {
    // a browser that keeps nothing still shows the pick until the page is left
  }
}

/** A script to stand right after the theme's style tag: it puts the visitor's CSS and fonts there before the first paint. */
export function buildThemeScript(styleId: string): string {
  const [key, id, origin] = [STORAGE_KEY, styleId, FONTS_ORIGIN].map((v) => JSON.stringify(v).replace(/</g, '\\u003c'))
  return `(function(){try{var k=JSON.parse(localStorage.getItem(${key})),s=document.getElementById(${id});if(!k||!k.css||!s)return;s.textContent=k.css;if(k.fonts&&k.fonts.indexOf(${origin})===0){var l=document.createElement('link');l.rel='stylesheet';l.href=k.fonts;document.head.appendChild(l);}}catch(e){}})();`
}
