/** How many pixels a theme length is, at the site's 16px root; null for one this cannot read. */
export function pixels(value: string | undefined): number | null {
  const found = /^([\d.]+)(rem|px)$/.exec(value?.trim() ?? '')
  return found ? Number(found[1]) * (found[2] === 'rem' ? 16 : 1) : null
}

/** A theme shadow in few words: its offsets, and how much of the shadow colour it takes. The value itself otherwise. */
export function shadowWords(value: string | undefined): string {
  if (!value) return '–'
  const found =
    /^(.*?)\s*color-mix\([^)]*?\)\s*([\d.]+%)/.exec(value) ?? /^([^,]*?)\s*color-mix\(.*?([\d.]+%)/.exec(value)
  return found ? `${found[1]}, ${found[2]}` : value
}
