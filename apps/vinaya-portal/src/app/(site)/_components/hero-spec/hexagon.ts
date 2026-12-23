/* The heroes' one hexagon, a regular one standing on its point: the landing's machine and its display, the tiles, the
   opening they are cut from, and what is clipped to either. As corners for a canvas or a mask, as a distance for a pixel
   (the same formula here and in GLSL), and as a clip for markup. */

/** its height for a width of 1 */
export const TALL = 2 / Math.sqrt(3)

export type Point = [number, number]

/** The corners of one `w` wide about 0, 0, clockwise from the upper left. */
export const hexagon = (w: number): Point[] => {
  const h = w * TALL
  return [
    [-w / 2, -h / 4],
    [0, -h / 2],
    [w / 2, -h / 4],
    [w / 2, h / 4],
    [0, h / 2],
    [-w / 2, h / 4]
  ]
}

/** The outline as a clip for a box of its own proportions. */
export const HEXAGON_CLIP = 'polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)'
/** The same clip on every link in an element that is not focused from the keyboard: whole, as Tailwind reads it. */
export const HEXAGON_CLIPS_LINKS =
  '[&_a:not(:focus-visible)]:[clip-path:polygon(50%_0%,100%_25%,100%_75%,50%_100%,0%_75%,0%_25%)]'

/** The outline as SVG path data, `w` wide about `x`, `y`, its corners rounded from `corner` before each to as far after. */
export function hexagonPath(w: number, corner: number, [x, y]: Point): string {
  const [first, ...rest] = hexagon(w).map(([a, b]): Point => [x + a, y + b])
  const corners = first ? [...rest, first] : rest // from the top one
  const k = corner / ((w * TALL) / 2)
  const at = (n: number): Point => corners[(n + 6) % 6] ?? [x, y]
  const towards = (n: number, m: number) => {
    const [p, q] = [at(n), at(m)]
    return `${(p[0] + (q[0] - p[0]) * k).toFixed(2)} ${(p[1] + (q[1] - p[1]) * k).toFixed(2)}`
  }
  const way = corners.map(
    (p, n) => `${n ? 'L' : 'M'}${towards(n, n - 1)}Q${p[0]} ${p[1].toFixed(2)} ${towards(n, n + 1)}`
  )
  return `${way.join('')}Z`
}

const [COS, SIN, REACH] = [0.8660254, 0.5, 0.5773503]

/** How far outside the hexagon a place is, less than 0 inside it: `a` from its middle to a side, its corners rounded by
 * `r`. `HEXAGON_GLSL` is this for a shader. */
export const outside = (x: number, y: number, a: number, r: number): number => {
  let px = Math.abs(y)
  let py = Math.abs(x)
  const inner = a - r
  const d = Math.min(-COS * px + SIN * py, 0) * 2
  px += COS * d
  py -= SIN * d
  const reach = REACH * inner
  px -= Math.min(Math.max(px, -reach), reach)
  py -= inner
  return Math.hypot(px, py) * Math.sign(py) - r
}
export const HEXAGON_GLSL = `
  float hexagon(vec2 p, float a, float r) {
    p = abs(p.yx); a -= r;
    const vec3 k = vec3(-${COS}, ${SIN}, ${REACH});
    p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
    p -= vec2(clamp(p.x, -k.z * a, k.z * a), a);
    return length(p) * sign(p.y) - r;
  }`
