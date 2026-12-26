/* WCAG 2 contrast between theme colours, with no page and no browser in it: an `oklch` value as the theme writes it, to
   sRGB, laid over what is under it, to a ratio. A colour outside sRGB is clipped to it, as a plain screen shows it. A
   ratio is cut to two decimals, never rounded up: 4.499 is not 4.5. */

/** A colour in encoded sRGB, each channel from 0 to 1. */
export interface Paint {
  rgb: readonly [number, number, number]
  alpha: number
}

/** What a pair has to reach: words, or large words and the shapes a control needs to be seen. */
export const LIMITS = { text: 4.5, shape: 3 } as const
export type Limit = keyof typeof LIMITS

const OKLCH = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+|none)(?:deg)?\s*(?:\/\s*([\d.]+)(%?)\s*)?\)$/i

const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
const clip = (x: number) => Math.min(1, Math.max(0, x))

/** An `oklch(…)` value as paint; null for anything else, such as a gradient or a variable the theme does not set. */
export function paintOf(value: string | undefined): Paint | null {
  const found = OKLCH.exec(value?.trim() ?? '')
  if (!found) return null
  const [, light, lightUnit, chroma, hue, alpha, alphaUnit] = found
  const L = Number(light) / (lightUnit ? 100 : 1)
  const turn = hue === 'none' ? 0 : (Number(hue) * Math.PI) / 180
  const a = Number(chroma) * Math.cos(turn)
  const b = Number(chroma) * Math.sin(turn)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return {
    rgb: [
      encode(clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
      encode(clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
      encode(clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))
    ],
    alpha: alpha === undefined ? 1 : Number(alpha) / (alphaUnit ? 100 : 1)
  }
}

/** A see-through colour laid over an opaque one, as a browser does it. */
export function over(top: Paint, under: Paint): Paint {
  const mix = (at: 0 | 1 | 2) => top.rgb[at] * top.alpha + under.rgb[at] * (1 - top.alpha)
  return { rgb: [mix(0), mix(1), mix(2)], alpha: 1 }
}

const luminance = ({ rgb: [r, g, b] }: Paint) => 0.2126 * decode(r) + 0.7152 * decode(g) + 0.0722 * decode(b)

/** The contrast of an ink on a ground, cut to two decimals; null when either is not a colour this can read. */
export function contrastOf(ink: string | undefined, ground: string | undefined): number | null {
  const [top, under] = [paintOf(ink), paintOf(ground)]
  if (!top || !under) return null
  const [x, y] = [luminance(over(top, under)), luminance(under)]
  const ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  // the tiny step keeps a whole result, such as 21, from falling to 20.99
  return Math.floor(ratio * 100 + 1e-9) / 100
}

export const passes = (ratio: number, limit: Limit) => ratio >= LIMITS[limit]
