import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'bun:test'
import { METAL } from './metal'

it("shades a light tile as the style sheet shades the page's own metal plates", () => {
  const css = readFileSync(join(import.meta.dir, '../../../../../../../packages/ui/src/styles/globals.css'), 'utf8')
  const { x, y, rx, ry, from, ink } = METAL.plate
  const at = (v: number) => `${Math.round((0.5 + v) * 100)}%`
  const share = (v: number) => `${Math.round(v * 100)}%`
  for (const material of ['titanium', 'aluminium'])
    expect(css.split(`@utility texture-${material}-toned {`)[1]?.split('@variant dark')[0]).toContain(
      `radial-gradient(${share(rx)} ${share(ry)} at ${at(x)} ${at(y)}, transparent ${share(from)}, color-mix(in oklch, var(--foreground) ${share(ink)}, transparent))`
    )
})
