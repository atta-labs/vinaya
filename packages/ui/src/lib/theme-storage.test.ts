import { afterEach, describe, expect, it } from 'bun:test'
import type { CMSTheme } from '@vinaya/cms'
import { buildThemeScript, storedTheme, storeTheme } from './theme-storage'

const theme = { _id: 'iris', name: 'Iris', light: { primary: '#123456' }, dark: {} } as unknown as CMSTheme

const had = { window: globalThis.window, localStorage: globalThis.localStorage, document: globalThis.document }

function browser() {
  const kept = new Map<string, string>()
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key)
  }
  const style = { textContent: 'site' }
  Object.assign(globalThis, {
    window: { localStorage: storage },
    localStorage: storage,
    document: { getElementById: (id: string) => (id === 'theme' ? style : null) }
  })
  return { kept, style }
}

afterEach(() => void Object.assign(globalThis, had))

describe('a visitor’s own theme', () => {
  it('is kept, put back into the style tag before paint, and forgotten on request', () => {
    const { style } = browser()
    expect(storedTheme()).toBeNull()
    storeTheme(theme)
    expect(storedTheme()?._id).toBe('iris')

    new Function(buildThemeScript('theme'))()
    expect(style.textContent).toContain('--primary')

    storeTheme(null)
    style.textContent = 'site'
    new Function(buildThemeScript('theme'))()
    expect(style.textContent).toBe('site')
    expect(storedTheme()).toBeNull()
  })

  it('leaves the site’s theme where what is kept cannot be read', () => {
    const { kept, style } = browser()
    kept.set('vinaya-theme', '{not json')
    new Function(buildThemeScript('theme'))()
    expect(style.textContent).toBe('site')
    expect(storedTheme()).toBeNull()
  })
})
