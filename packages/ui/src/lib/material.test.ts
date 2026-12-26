import { afterEach, describe, expect, test } from 'bun:test'
import {
  buildMaterialScript,
  DEFAULT_PAGE_MATERIAL,
  markMaterial,
  pageMaterial,
  readSheet,
  storedMaterial,
  storeMaterial
} from './material'

/** a page of its own: its `<html>`, what is written on it in order, and what the browser keeps */
const page = (kept: Record<string, string> = {}) => {
  const attributes = new Map<string, string>()
  const written: string[] = []
  const root = {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      attributes.set(name, value)
      written.push(`${name}=${value}`)
    }
  }
  const localStorage = {
    getItem: (key: string) => kept[key] ?? null,
    setItem: (key: string, value: string) => {
      kept[key] = value
    }
  }
  Object.assign(globalThis, { document: { documentElement: root }, window: { localStorage }, localStorage })
  return { root, written }
}
const own = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage }
afterEach(() => void Object.assign(globalThis, own))

describe('the material of the page', () => {
  test('is the default until a visitor picks, and the pick from then on', () => {
    page()
    expect(storedMaterial()).toBeNull()
    expect(pageMaterial()).toBe(DEFAULT_PAGE_MATERIAL)
    storeMaterial('aluminium')
    expect(storedMaterial()).toBe('aluminium')
    markMaterial('aluminium')
    expect(pageMaterial()).toBe('aluminium')
  })

  test('marks the page, and then its scheme again, unchanged, for every canvas that listens to that', () => {
    const { root, written } = page()
    root.setAttribute('data-theme', 'dark')
    markMaterial('flat')
    expect(written.slice(1)).toEqual(['data-material=flat', 'data-theme=dark'])
  })

  test('is marked before the first paint by a script that reads the same pick, and only a real one', () => {
    const run = () => new Function(buildMaterialScript())()
    page()
    storeMaterial('flat')
    run()
    expect(pageMaterial()).toBe('flat')
    const { written } = page({ 'vinaya-material-trial': 'marble' })
    run()
    expect(written).toEqual([])
  })
})

describe('the picture of a material', () => {
  test('is the last of the layers, at the last of the sizes', () => {
    expect(
      readSheet('linear-gradient(red, blue), url("/a.webp"), url("/b.webp")', 'auto, 10px 20px, 300px 200px')
    ).toEqual({
      url: '/b.webp',
      size: [300, 200]
    })
    expect(readSheet('url("/b.webp")', '300px')).toEqual({ url: '/b.webp', size: [300, 300] })
    expect(readSheet('url("/b.webp")', 'cover')).toEqual({ url: '/b.webp', size: null })
  })

  test('is none where the style sheet lays only light', () => {
    expect(readSheet('linear-gradient(red, blue)', 'auto')).toBeNull()
    expect(readSheet('none', 'auto')).toBeNull()
  })
})
