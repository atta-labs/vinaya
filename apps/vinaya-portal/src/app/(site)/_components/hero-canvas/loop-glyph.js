/* The infinity as a glyph, for the word "loop" (its two o's): the same lemniscate as infinity-flow.js (lobes squashed
   alike), three hairlines in the text's own colour, and the same packets, amber → red → green, running one loop every
   1 / 0.07 s — the 3D current's speed. Styled in hero-core.css. LOOP_PATH is the line itself (viewBox 0 0 100 40), for
   a glyph drawn by React (LoopWord.tsx); LOOP_GLYPH the whole glyph as markup, for the hero's typed subtitle
   (hero-scene.js). */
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

export const LOOP_GLYPH = (() => {
  const path = LOOP_PATH
  const strand = (dy) => `<path class="hero-loop-base" d="${path}" transform="translate(0 ${dy})" pathLength="100"/>`
  const packet = (len, cls) =>
    `<path class="hero-loop-packet ${cls}" d="${path}" pathLength="100" stroke-dasharray="${len} ${100 / 3 - len}"/>`
  return (
    '<svg class="hero-loop" viewBox="0 0 100 40" role="img" aria-label="oo" focusable="false">' +
    '<defs><linearGradient id="hero-loop-ink" x1="0" x2="1" y1="0" y2="0">' +
    '<stop offset="0" style="stop-color:var(--warning)"/><stop offset="0.5" style="stop-color:var(--destructive)"/>' +
    '<stop offset="1" style="stop-color:var(--success)"/></linearGradient></defs>' +
    strand(-1.4) +
    strand(0) +
    strand(1.4) +
    packet(20, 'hero-loop-tail') +
    packet(11, 'hero-loop-mid') +
    packet(5, 'hero-loop-head') +
    '</svg>'
  )
})()
