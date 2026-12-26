/**
 * Draws the first pictures of the tile heroes (/harness, /brain and /factory) again: what the page shows before the scene runs.
 *
 *   bun scripts/hero-tiles-stills.ts [origin] [hero ...]      with the dev server running; http://localhost:3107 by default
 *
 * Name the heroes, `harness`, `brain` or `factory`, to draw only those.
 *
 * Run it from apps/vinaya-portal whenever the edge, the groove or the marks of the opening's hexagon change
 * (tiles-tokens.js, tiles-marks.ts). Each picture is drawn by the scene itself, in Chrome, on a stage of
 * the size it is shown at, and has everything but the metal's face: that lies under it, made by the page's own style
 * sheet (TilesStage.tsx), so no picture knows a material and a new material needs none.
 *
 * The Factory hero (hero-factory/) has two: the first of its opening, and all of it at rest, for a visitor who asked for less
 * motion. They are its scene's whole picture, metal and all, in titanium, the material of a
 * first visit: run this again whenever deploy.js, deploy-draw.js or the factory's mark changes.
 *
 * Writes tiles-still-<mark>-<scheme>[-small].webp beside the scene. `CHROME` names the browser when it is not where macOS has it.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { FACTORY as PLATE, PRODUCTS } from '../src/app/(site)/factory/_components/FactoryTilesHero'

const origin = process.argv[2] ?? 'http://localhost:3107'
const app = resolve(import.meta.dir, '..')
const tiles = join(app, 'src/app/(site)/_components/hero-tiles')
const library = resolve(app, '../../packages/ui/src')
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const named = process.argv.slice(3)
const wanted = (hero: string) => named.length === 0 || named.includes(hero)
const MARKS = (['harness', 'brain'] as const).filter(wanted)
const SCHEMES = ['dark', 'light'] as const
/** how high the scene's canvas is on a stage `width` pixels wide: 264 units, each as large as TilesStage.tsx `ROOM`
 * makes it */
const heightOf = (width: number) => 264 * Math.min(1, 0.00113 * width, 0.2046 + 0.000789 * width)
/** the two sizes of a stage: how wide it is, and the pixels of the screens it is seen on */
const SIZES = [
  { name: '', width: 1008, dpr: 2 },
  { name: 'Small', width: 390, dpr: 3 }
] as const
const QUALITY = 0.82
/** the Factory hero's: how high its canvas is on such a stage (FactoryStage.tsx `ROOM` and `CANVAS`), and the piece of it
 * that has something in it, as a share of that height */
const factoryHeightOf = (width: number) => 1.16 * (width < 640 ? Math.min(352, width) : (298 / 264) * heightOf(width))
const FACTORY = [
  { name: 'factory', at: 0, wide: { '': 0.78, Small: 0.46 } },
  { name: 'factory-rest', at: 9, wide: { '': 2.46, Small: 0.92 } }
] as const

const temp = mkdtempSync(join(tmpdir(), 'tiles-stills-'))

/** the scene as one script, with only what it needs of the library */
async function bundle(): Promise<string> {
  const entry = join(temp, 'entry.js')
  writeFileSync(
    entry,
    `import { mountTiles } from ${JSON.stringify(join(tiles, 'tiles-scene.js'))}
import { mountDeploy } from ${JSON.stringify(join(tiles, '../hero-factory/deploy-scene.js'))}
Object.assign(window, { mountTiles, mountDeploy })
`
  )
  const built = await Bun.build({
    entrypoints: [entry],
    format: 'iife',
    plugins: [
      {
        name: 'library',
        setup(build) {
          build.onResolve({ filter: /^@vinaya\/ui$/ }, () => ({ path: 'library', namespace: 'tiles' }))
          build.onLoad({ filter: /.*/, namespace: 'tiles' }, () => ({
            loader: 'js',
            contents: `export { lerp, smoothstep } from ${JSON.stringify(join(library, 'lib/math.ts'))}
export { containerColor, materialSheet, onSurfaceChange, pageMaterial } from ${JSON.stringify(join(library, 'lib/material.ts'))}
export { ENGRAVING_CUT, ENGRAVING_FIRE, ENGRAVING_LIT, ENGRAVING_STROKES } from ${JSON.stringify(join(library, 'lib/engraving.ts'))}
export { VINAYA_ENGRAVING } from ${JSON.stringify(join(library, 'components/engraved-mark.tsx'))}`
          }))
        }
      }
    ]
  })
  if (!built.success) throw new AggregateError(built.logs, 'the scene does not build')
  return (await built.outputs[0]?.text()) ?? ''
}

interface Answer {
  id?: number
  error?: { message: string }
  result?: { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } }
}

/** a page of a browser of its own, told what to do over its debugging port */
async function openPage() {
  const port = 9700 + Math.floor(Math.random() * 200)
  const browser = spawn(
    chrome,
    ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${join(temp, 'profile')}`, 'about:blank'],
    { stdio: 'ignore' }
  )
  let address: string | undefined
  for (let i = 0; i < 60 && !address; i++) {
    await Bun.sleep(250)
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then(
      (r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>,
      () => []
    )
    address = pages.find(({ type }) => type === 'page')?.webSocketDebuggerUrl
  }
  if (!address) throw new Error(`no browser at ${chrome}`)
  const socket = new WebSocket(address)
  await new Promise((open) => socket.addEventListener('open', open, { once: true }))
  const waiting = new Map<number, (answer: Answer) => void>()
  socket.addEventListener('message', ({ data }) => {
    const answer = JSON.parse(String(data)) as Answer
    if (answer.id !== undefined) waiting.get(answer.id)?.(answer)
  })
  let id = 0
  const send = (method: string, params: object = {}) =>
    new Promise<Answer>((done) => {
      waiting.set(++id, done)
      socket.send(JSON.stringify({ id, method, params }))
    })
  const run = async (expression: string) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'the page failed')
    return result?.result?.value
  }
  const close = async () => {
    socket.close()
    const gone = new Promise((done) => browser.once('exit', done))
    browser.kill()
    await gone
  }
  return { send, run, close }
}

const script = await bundle()
const page = await openPage()
const pictures: Record<string, Record<string, string>> = {}
try {
  for (const scheme of SCHEMES)
    for (const { name, width, dpr } of SIZES) {
      await page.send('Network.setCookie', { name: 'vinaya-color-scheme', value: scheme, url: origin })
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: Math.max(width, 390),
        height: 900,
        deviceScaleFactor: dpr,
        mobile: false
      })
      await page.send('Page.navigate', { url: `${origin}/harness?at=9` })
      for (let i = 0; i < 80; i++) {
        await Bun.sleep(250)
        const there = await page.run(
          `document.readyState === 'complete' && document.documentElement.dataset.theme === '${scheme}'`
        )
        if (there) break
        if (i === 79) throw new Error(`${origin}/harness did not come up in the ${scheme} scheme`)
      }
      await page.run(`${script};0`)
      for (const mark of MARKS) {
        const picture = await page.run(`(async () => {
          const host = document.createElement('div')
          host.style.cssText = 'position:fixed;inset:0;z-index:99;width:${width}px'
          host.innerHTML = '<canvas style="display:block;width:${width}px;height:${heightOf(width)}px"></canvas>'
          document.body.append(host)
          const canvas = host.firstChild
          const scene = await new Promise((shown) => {
            const mounted = window.mountTiles({
              canvas, host, freezeAt: 0, faceless: true,
              config: { tiles: ['a', 'b', 'c', 'd'].map((word) => ({ word })), opening: { mark: '${mark}' } },
              onShown: () => setTimeout(() => shown(mounted))
            })
          })
          /* the hexagon's own box: 240 by 244 of the canvas's 264 units */
          const unit = canvas.height / 264
          const still = document.createElement('canvas')
          still.width = Math.round(240 * unit)
          still.height = Math.round(244 * unit)
          still.getContext('2d').drawImage(canvas, -Math.round((canvas.width - still.width) / 2), 0)
          scene.dispose()
          host.remove()
          return still.toDataURL('image/webp', ${QUALITY})
        })()`)
        if (typeof picture !== 'string' || !picture.startsWith('data:image/webp'))
          throw new Error(`no picture of ${mark}`)
        pictures[mark] = { ...pictures[mark], [`${scheme}${name}`]: picture }
      }
      for (const { name: hero, at, wide } of wanted('factory') ? FACTORY : []) {
        const picture = await page.run(`(async () => {
          const host = document.createElement('div')
          host.style.cssText = 'position:fixed;inset:0;z-index:99;width:${width}px'
          host.innerHTML = '<canvas style="display:block;width:${width}px;height:${factoryHeightOf(width)}px"></canvas>'
          document.body.append(host)
          const canvas = host.firstChild
          const still = document.createElement('canvas')
          let scene
          await new Promise((shown) => {
            scene = window.mountDeploy({
              canvas, host, freezeAt: ${at},
              config: ${JSON.stringify(PRODUCTS)},
              plate: ${JSON.stringify(PLATE)},
              /* in the same step as it is drawn */
              onShown: () => {
                still.width = Math.round(canvas.height * ${wide[name]})
                still.height = canvas.height
                still.getContext('2d').drawImage(canvas, -Math.round((canvas.width - still.width) / 2), 0)
                shown()
              }
            })
          })
          scene.dispose()
          host.remove()
          return still.toDataURL('image/webp', ${QUALITY})
        })()`)
        if (typeof picture !== 'string' || !picture.startsWith('data:image/webp'))
          throw new Error(`no picture of ${hero}`)
        pictures[hero] = { ...pictures[hero], [`${scheme}${name}`]: picture }
      }
    }
} finally {
  await page.close()
}

/* every file is whole before it takes the old one's place, as a running site reads them */
const put = (name: string, content: string | Buffer) => {
  const ready = join(tiles, `.${name}.part`)
  writeFileSync(ready, content)
  renameSync(ready, join(tiles, name))
}
for (const [mark, kinds] of Object.entries(pictures))
  for (const [kind, picture] of Object.entries(kinds)) {
    const file = `tiles-still-${mark}-${kind.replace('Small', '-small')}.webp`
    const bytes = Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64')
    put(file, bytes)
    console.log(file, bytes.length)
  }
rmSync(temp, { recursive: true, force: true })
