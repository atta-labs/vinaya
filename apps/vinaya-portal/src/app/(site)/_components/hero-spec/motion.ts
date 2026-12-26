/** The heroes' one curve for a plain move, cubic-bezier(.4, 0, .2, 1): fast out, slow in, and never past the end. `halvings`
 * is how finely it is worked out. */
export const move = (x: number, halvings = 22): number => {
  if (x <= 0) return 0
  if (x >= 1) return 1
  let lo = 0
  let hi = 1
  for (let i = 0; i < halvings; i++) {
    const s = (lo + hi) / 2
    if (3 * (1 - s) * (1 - s) * s * 0.4 + 3 * (1 - s) * s * s * 0.2 + s * s * s < x) lo = s
    else hi = s
  }
  const s = (lo + hi) / 2
  return 3 * (1 - s) * s * s + s * s * s
}
