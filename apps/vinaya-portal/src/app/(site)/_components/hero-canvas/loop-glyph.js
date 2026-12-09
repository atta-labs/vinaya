/* The infinity as a glyph, for the word "loop" (its two o's): the same lemniscate as infinity-flow.js (lobes squashed
   alike), three hairlines in the text's own colour, and the same packets, amber → red → green, running one loop every
   1 / 0.07 s — the 3D current's speed. Styled in hero-core.css. LOOP_PATH is the line itself (viewBox 0 0 100 40), for
   a glyph drawn by React (HeroPortalCopy.tsx). */
export const LOOP_PATH = (() => {
  const pts = []
  for (let i = 0; i <= 96; i++) {
    const t = Math.PI / 2 - (2 * Math.PI * i) / 96
    const d = 1 + Math.sin(t) ** 2
    pts.push(
      `${(50 + (46 * Math.cos(t)) / d).toFixed(2)},${(20 - ((46 * Math.sin(t) * Math.cos(t)) / d) * 1.12).toFixed(2)}`
    )
  }
  return `M${pts.join('L')}Z`
})()
