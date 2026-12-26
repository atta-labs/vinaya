// What the page's surfaces are made of: a visitor's pick, kept in this browser and marked on <html>. The style sheet
// answers the mark for every textured surface (end of `globals.css`); what draws on a canvas reads it here. This is the
// one place that knows where the pick is kept, how it is marked, and what picture it stands for.

import { COLOR_SCHEME_ATTRIBUTE } from './color-scheme'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass } from './texture'

/** What the site can be made of; the first is what it is made of until a visitor picks. */
export const PAGE_MATERIALS = ['titanium', 'flat', 'aluminium'] as const
export type PageMaterial = (typeof PAGE_MATERIALS)[number]
export const DEFAULT_PAGE_MATERIAL: PageMaterial = PAGE_MATERIALS[0]

const MATERIAL_ATTRIBUTE = 'data-material'
const STORAGE_KEY = 'vinaya-material-trial'

export const isPageMaterial = (id: string | null): id is PageMaterial =>
  PAGE_MATERIALS.some((material) => material === id)

/** The material the page is marked with. */
export function pageMaterial(): PageMaterial {
  const marked = document.documentElement.getAttribute(MATERIAL_ATTRIBUTE)
  return isPageMaterial(marked) ? marked : DEFAULT_PAGE_MATERIAL
}

/** The visitor's own pick, none before there is one. */
export function storedMaterial(): PageMaterial | null {
  const stored = window.localStorage.getItem(STORAGE_KEY)
  return isPageMaterial(stored) ? stored : null
}

export function storeMaterial(id: PageMaterial): void {
  window.localStorage.setItem(STORAGE_KEY, id)
}

/** Marks the page, then writes the colour scheme again, same value, which is what tells every canvas to repaint. */
export function markMaterial(id: PageMaterial): void {
  const root = document.documentElement
  root.setAttribute(MATERIAL_ATTRIBUTE, id)
  root.setAttribute(COLOR_SCHEME_ATTRIBUTE, root.getAttribute(COLOR_SCHEME_ATTRIBUTE) ?? '')
}

/** A script for the page's head that marks the page with the visitor's pick before anything is painted. */
export function buildMaterialScript(): string {
  const [attribute, key, materials] = [MATERIAL_ATTRIBUTE, STORAGE_KEY, PAGE_MATERIALS].map((v) => JSON.stringify(v))
  return `(function(){try{var m=localStorage.getItem(${key});if(${materials}.indexOf(m)>=0)document.documentElement.setAttribute(${attribute},m);}catch(e){}})();`
}

/** Calls `changed` whenever the page's material or its colour scheme is marked anew; what comes back stops it. */
export function onSurfaceChange(changed: () => void): () => void {
  const marks = new MutationObserver(changed)
  marks.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [MATERIAL_ATTRIBUTE, COLOR_SCHEME_ATTRIBUTE]
  })
  return () => marks.disconnect()
}

/** The picture a material is laid with, and how large it is laid side by side, in CSS pixels; no size where the style
 * sheet gives none in pixels. */
export interface MaterialSheet {
  url: string
  size: [number, number] | null
}

/** The picture the style sheet lays now on what every container is made of, under `host`: the last of its layers, over
 * which it draws only light. None for a flat material. */
export function materialSheet(host: Element): MaterialSheet | null {
  return onContainer(host, ({ backgroundImage, backgroundSize }) => readSheet(backgroundImage, backgroundSize))
}

/** The colour of what every container is made of, under `host`, as a computed style gives it: what its material is laid over. */
export function containerColor(host: Element): string {
  return onContainer(host, ({ backgroundColor }) => backgroundColor)
}

/** Reads the style of what every container is made of, under `host`. */
function onContainer<T>(host: Element, read: (style: CSSStyleDeclaration) => T): T {
  const probe = document.createElement('span')
  probe.hidden = true
  probe.className = textureClass(CONTAINER_MATERIAL, CONTAINER_TONE) ?? ''
  host.append(probe)
  const answer = read(getComputedStyle(probe))
  probe.remove()
  return answer
}

/** The last picture of a computed `background-image`, and its share of the computed `background-size`. */
export function readSheet(backgroundImage: string, backgroundSize: string): MaterialSheet | null {
  const url = [...backgroundImage.matchAll(/url\("([^"]+)"\)/g)].at(-1)?.[1]
  if (!url) return null
  const [w, h = w] = (
    backgroundSize
      .split(',')
      .at(-1)
      ?.match(/[\d.]+(?=px)/g) ?? []
  ).map(Number)
  return { url, size: w === undefined || h === undefined ? null : [w, h] }
}
