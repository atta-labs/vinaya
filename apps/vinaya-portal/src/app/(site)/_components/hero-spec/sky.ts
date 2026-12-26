/* What every hero stands in: the fabric, a sheet of hairlines, and the fine points drifting over it. The landing
   and the Brain page's last scene draw both on the graphics card (hero-canvas/field-3d.js, cosmos.js `buildEnergyFlow`,
   brain-sky.js); the tiles draw the same on two flat canvases (hero-tiles/tiles-backdrop.js). These are the numbers they share. */

/** The sheet, in the scene's own lengths. */
export const FABRIC = {
  /* the strength of its ink: by the scheme, [dark, light], and the share of it the heroes draw it at */
  ink: [0.12, 0.12],
  share: 0.7,
  /* from its middle to its edge, and how many squares across that is */
  half: 34,
  squares: 272,
  /* the dent the machine stands in: how deep, how wide, and how steeply it falls */
  dent: { depth: 0.62, wide: 2.15, falls: 1.35 },
  /* where its lines go: with the distance from the eye, in shares of the camera's own, and where the sheet is seen nearly
     edge-on */
  far: [0.8, 2.7],
  edgeOn: [0.015, 0.22]
} as const

/** The points. */
export const FLOW = {
  /* the streams they run on. Columns: radius, height, wave amplitude, wave count, speed, width, squash, phase */
  streams: [
    [5.0, 1.8, 0.9, 2, 0.012, 0.42, 0.72, 0.0],
    [6.8, 3.2, 1.3, 3, -0.009, 0.6, 0.8, 1.7],
    [9.0, 1.6, 1.6, 2, 0.007, 0.75, 0.66, 3.1],
    [5.8, 4.4, 0.7, 4, -0.014, 0.36, 0.9, 4.4],
    [11.5, 2.8, 2.2, 3, 0.005, 0.95, 0.7, 5.6],
    [7.6, 1.2, 0.6, 5, 0.01, 0.4, 0.78, 2.4]
  ],
  /* tight rings close round what stands on the sheet */
  close: [
    [3.3, 0.5, 0.2, 3, 0.028, 0.16, 1, 3.1],
    [4.0, 1.1, 0.24, 4, -0.022, 0.2, 1, 4.7]
  ],
  /* how many on each stream, from which seed, how strongly they show, [dark, light], and their clock against the scene's */
  each: 630,
  seed: 31,
  strength: [1, 0.8],
  pace: 0.6
}

/** The same numbers each time, 0 to 1, from one seed. */
export const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
/** and one from them that gathers about 0 */
export const gathered = (random: () => number) =>
  Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
