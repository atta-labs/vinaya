/**
 * Turns an asciinema recording (asciicast v2 or v3) into the screen frames `CastPlayer` plays.
 *
 *   bun scripts/cast-frames.ts <in.cast> <out.json> [--idle 1] [--speed 1] [--from 0] [--to end]
 *                                                 [--replace 'old=>new' ...] [--tight] [--end-at 'text']
 *
 * The recording is run through a headless terminal emulator once, here, at build time, so the page ships only the
 * screens: no emulator in the browser. Each screen keeps its text and a style name per run of cells; the style names
 * are theme classes, never colours, so the same frames play in the light and the dark theme.
 *
 * - `--idle`: the longest pause kept between two outputs, in seconds; a model thinking for a minute plays as one.
 * - `--speed`: plays the whole recording this many times faster.
 * - `--from` / `--to`: the stretch of the recording to keep, in its own seconds, before idle trimming.
 * - `--replace`: rewrites text on the screens: a home path, a plan name, a host. A shorter text keeps the old width.
 * - `--tight`: a shorter replacement is not padded: for a plain shell, whose rows nothing redraws by width.
 * - `--end-at`: ends the recording at the first screen showing this text, held for a moment.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import xterm from '@xterm/headless'

const { Terminal } = xterm as unknown as { Terminal: typeof import('@xterm/headless').Terminal }

type Run = [text: string, style: number]
interface Frame {
  t: number
  /** Changed rows only: [row index, runs]. */
  d: [number, Run[]][]
}

const args = process.argv.slice(2)
const [input, output] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'))
if (!input || !output) {
  console.error('usage: bun scripts/cast-frames.ts <in.cast> <out.json> [--idle s] [--speed x] [--replace a=>b]')
  process.exit(2)
}
const flag = (name: string, fallback: number) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? Number(args[at + 1]) : fallback
}
const idle = flag('idle', 1)
const speed = flag('speed', 1)
const from = flag('from', 0)
const to = flag('to', Number.POSITIVE_INFINITY)
const replaces = args
  .flatMap((a, i) => (a === '--replace' && args[i + 1] ? [args[i + 1] as string] : []))
  .map((r) => r.split('=>') as [string, string])
const tight = args.includes('--tight')
const endAt = args[args.indexOf('--end-at') + 1]
const ending = args.includes('--end-at') ? endAt : undefined

// --- read the recording: v2 has absolute times, v3 the time since the previous event ---
const [headerLine, ...eventLines] = readFileSync(input, 'utf8').split('\n').filter(Boolean)
const header = JSON.parse(headerLine ?? '{}')
const cols: number = header.term?.cols ?? header.width
const rows: number = header.term?.rows ?? header.height
let clock = 0
const events: [number, string][] = []
for (const line of eventLines) {
  if (line.startsWith('#')) continue
  const [time, code, data] = JSON.parse(line) as [number, string, string]
  clock = header.version === 3 ? clock + time : time
  if (code === 'o' && clock >= from && clock <= to) events.push([clock, data])
}

// --- the style of one cell, as a theme class ---
const ANSI: Record<number, string> = {
  1: 'text-destructive',
  2: 'text-chart-2',
  3: 'text-chart-4',
  4: 'text-chart-3',
  5: 'text-primary',
  6: 'text-chart-3',
  8: 'text-muted-foreground',
  9: 'text-destructive',
  10: 'text-chart-2',
  11: 'text-chart-4',
  12: 'text-chart-3',
  13: 'text-primary',
  14: 'text-chart-3'
}
function rgbClass(rgb: number): string {
  const r = (rgb >> 16) & 255
  const g = (rgb >> 8) & 255
  const b = rgb & 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const sat = max === 0 ? 0 : (max - min) / max
  if (sat < 0.25) return max - min < 12 && (max < 70 || max > 200) ? '' : 'text-muted-foreground'
  let hue = 0
  if (max === r) hue = ((g - b) / (max - min)) % 6
  else if (max === g) hue = (b - r) / (max - min) + 2
  else hue = (r - g) / (max - min) + 4
  hue = (hue * 60 + 360) % 360
  if (hue < 8 || hue >= 340) return 'text-destructive'
  if (hue < 45) return 'text-chart-1'
  if (hue < 70) return 'text-chart-4'
  if (hue < 170) return 'text-chart-2'
  if (hue < 260) return 'text-chart-3'
  return 'text-primary'
}
const styles: string[] = ['']
const styleIndex = new Map<string, number>([['', 0]])
function styleOf(cell: import('@xterm/headless').IBufferCell): number {
  const parts: string[] = []
  let fg = ''
  if (cell.isFgRGB()) fg = rgbClass(cell.getFgColor())
  else if (cell.isFgPalette()) fg = ANSI[cell.getFgColor()] ?? ''
  if (cell.isDim()) fg = 'text-muted-foreground'
  const band = !cell.isBgDefault() || cell.isInverse()
  if (fg) parts.push(fg)
  if (band) parts.push('bg-foreground/10')
  if (cell.isBold()) parts.push('font-bold')
  if (cell.isItalic()) parts.push('italic')
  if (cell.isUnderline()) parts.push('underline')
  const key = parts.join(' ')
  let at = styleIndex.get(key)
  if (at === undefined) {
    at = styles.length
    styles.push(key)
    styleIndex.set(key, at)
  }
  return at
}

// --- play it through the emulator, one screen per burst of output ---
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 })
const write = (data: string) => new Promise<void>((done) => term.write(data, done))
const cell = term.buffer.active.getNullCell()

function screen(): string[] {
  const buffer = term.buffer.active
  const out: string[] = []
  for (let y = 0; y < rows; y++) {
    const line = buffer.getLine(buffer.viewportY + y)
    const runs: Run[] = []
    if (line) {
      for (let x = 0; x < cols; x++) {
        line.getCell(x, cell)
        if (cell.getWidth() === 0) continue
        const text = cell.getChars() || ' '
        const style = styleOf(cell)
        const last = runs.at(-1)
        if (last && last[1] === style) last[0] += text
        else runs.push([text, style])
      }
    }
    // rewritten on the screen, not in the stream: an agent's UI moves the cursor by the old text's width, so a
    // shorter text in the stream tears the rows it redraws; here a shorter text is padded to the old width
    for (const run of runs)
      for (const [from, to] of replaces) run[0] = run[0].split(from).join(tight ? to : to.padEnd(from.length))
    // a row's trailing unstyled spaces carry nothing
    const last = runs.at(-1)
    if (last && last[1] === 0) last[0] = last[0].trimEnd()
    out.push(JSON.stringify(runs.filter(([text]) => text.length > 0)))
  }
  return out
}

const BURST = 1 / 30
const frames: Frame[] = []
let shown: string[] = Array(rows).fill('[]')
let played = 0
let previous = events[0]?.[0] ?? 0
for (let i = 0; i < events.length; i++) {
  const [time, raw] = events[i] as [number, string]
  played += Math.min(time - previous, idle) / speed
  previous = time
  await write(raw)
  // a burst of output is drawn as one screen: wait for its last piece
  if (i + 1 < events.length && (events[i + 1]?.[0] ?? time) - time < BURST) continue
  const now = screen()
  const d: [number, Run[]][] = []
  now.forEach((row, y) => {
    if (row !== shown[y]) d.push([y, JSON.parse(row)])
  })
  if (d.length) frames.push({ t: Math.round(played * 1000) / 1000, d })
  shown = now
  if (
    ending &&
    now.some((row) =>
      (JSON.parse(row) as Run[])
        .map(([text]) => text)
        .join('')
        .includes(ending)
    )
  )
    break
}

const hold = ending ? 2.5 : 0.6
writeFileSync(output, JSON.stringify({ cols, rows, duration: Math.round(played * 1000) / 1000 + hold, styles, frames }))
console.log(`${output}: ${cols}×${rows}, ${frames.length} frames, ${played.toFixed(1)}s, ${styles.length} styles`)
