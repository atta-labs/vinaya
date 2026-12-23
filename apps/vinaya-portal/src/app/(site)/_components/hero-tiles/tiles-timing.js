import { CUTTING, TIMING } from './tiles-tokens'

/** how long after its last spot was lit something is black all over */
const goesBlack = (/** @type {keyof typeof CUTTING.cools} */ kind) =>
  CUTTING.cools[kind] * (1 + CUTTING.uneven + CUTTING.rim)

/**
 * When everything happens, in seconds from the first fire: `settled`, the tiles stand in their places; for each tile, when
 * a spark sets out for it, when the fire reaches it, when its edge closes, and when all that is cut into it is there and
 * cold; and when everything is at rest.
 *
 * @param {Pick<import('./tiles-scene').TilesConfig, 'tiles' | 'opening' | 'enters'>} config
 */
export function timesOf({ tiles, opening, enters }) {
  const settled = opening ? TIMING.hold + TIMING.split : 0
  /** @type {Record<'sets' | 'land' | 'close' | 'ready', number[]>} */
  const { sets, land, close, ready } = { sets: [], land: [], close: [], ready: [] }
  let t = Math.max(0, settled - TIMING.overlap)
  tiles.forEach(({ label, detail, planned }, i) => {
    sets[i] = t
    if (i > 0) t += TIMING.hop
    else if (enters) t += TIMING.enter
    land[i] = t
    const run = i === tiles.length - 1 ? TIMING.lastRun : TIMING.run
    t += run
    close[i] = t
    const cold = (/** @type {keyof typeof CUTTING.cools} */ kind) => TIMING.cuts[kind][1] * run + goesBlack(kind)
    const kind = detail?.kind ?? 'none'
    const all = [cold('word')]
    if (label) all.push(cold('label'))
    if (planned) all.push(cold('planned'))
    if (kind === 'engraving') all.push(cold('icon'))
    else if (kind !== 'none') all.push(TIMING.cuts.detail[1] * run)
    ready[i] = land[i] + Math.max(...all)
  })
  return {
    settled,
    sets,
    land,
    close,
    ready,
    end: t + TIMING.last + TIMING.follows + TIMING.cools
  }
}
