'use client'

import { type MountStage, TilesStage, writtenStill } from '../hero-tiles/TilesStage'
import openDark from '../hero-tiles/tiles-still-factory-dark.webp'
import openDarkSmall from '../hero-tiles/tiles-still-factory-dark-small.webp'
import openLight from '../hero-tiles/tiles-still-factory-light.webp'
import openLightSmall from '../hero-tiles/tiles-still-factory-light-small.webp'
import restDark from '../hero-tiles/tiles-still-factory-rest-dark.webp'
import restDarkSmall from '../hero-tiles/tiles-still-factory-rest-dark-small.webp'
import restLight from '../hero-tiles/tiles-still-factory-rest-light.webp'
import restLightSmall from '../hero-tiles/tiles-still-factory-rest-light-small.webp'
import type { Tile, TilesConfig } from '../hero-tiles/tiles-scene'
import { weighsAt } from './deploy'

/* fetched only here, by the browser */
const loadScene = (plate: Tile): Promise<MountStage> =>
  import('./deploy-scene').then(
    ({ mountDeploy }) =>
      (options) =>
        mountDeploy({ ...options, plate })
  )

/* The room it takes, from the width of what it stands in: a unit of the scene is as large as on every other hero of tiles
   (TilesStage.tsx `ROOM`), so its two products are as large as their tiles. Under 640px, `NARROW` in deploy.js, they go down
   and not sideways, and it takes the height that needs. In a row it is 54 units taller than the tiles' stage: those hang into
   the free room under it and take none in the page's flow, so the shell (TilesShell.tsx) shares out the same room as on the
   other heroes and the words over the stage stand at the same height. The canvas is a little taller, both ways (`OVER` in
   deploy.js). */
const ROOM =
  'relative mx-auto h-[calc(298*min(1px,0.113cqw,0.2046px+0.0789cqw))] w-full max-w-[63rem] -mb-[calc(54*min(1px,0.113cqw,0.2046px+0.0789cqw))] @max-[640px]:mb-0 @max-[640px]:h-[min(352px,100cqw)]'
const CANVAS = 'absolute inset-x-0 -top-[8%] h-[116%]'

/* The stills are the scene's own pictures, as tall as its canvas (scripts/hero-tiles-stills.ts): the first of its opening,
   until the canvas has drawn; and the last, all of it at rest, for a visitor who asked for less motion. */
const STILL = 'absolute top-0 left-1/2 h-full w-auto max-w-none -translate-x-1/2 [[data-drawn]_&]:invisible'
const OPEN = 'motion-reduce:hidden'
const REST = 'hidden motion-reduce:block'
const SHOWN_ON = {
  dark: 'not-dark:hidden! @max-[640px]:hidden!',
  light: 'dark:hidden! @max-[640px]:hidden!',
  darkSmall: 'not-dark:hidden! @min-[640px]:hidden!',
  lightSmall: 'dark:hidden! @min-[640px]:hidden!'
}
const KINDS = ['dark', 'light', 'darkSmall', 'lightSmall'] as const
const OPENS = { dark: openDark, light: openLight, darkSmall: openDarkSmall, lightSmall: openLightSmall }
const RESTS = { dark: restDark, light: restLight, darkSmall: restDarkSmall, lightSmall: restLightSmall }

/**
 * The stage of the Factory hero: the factory as one tile, `plate`, and the two of `config`, each a product with its page's own
 * mark, on a pipe from it (deploy-scene.js), on the tiles' own stage (TilesStage), with its backdrop, its links and
 * its still picture.
 */
export function FactoryStage({ config, plate, label }: { config: TilesConfig; plate: Tile; label: string }) {
  return (
    <TilesStage
      config={config}
      label={label}
      scene={() => loadScene(plate)}
      weighs={weighsAt}
      room={ROOM}
      canvas={CANVAS}
      still={KINDS.flatMap((kind) => [
        // biome-ignore lint/performance/noImgElement: a baked picture, already at its one size, that must show before any script runs
        <img
          key={kind}
          src={writtenStill('factory', kind) ?? OPENS[kind].src}
          alt=''
          loading='eager'
          decoding='sync'
          suppressHydrationWarning
          data-still='open'
          className={`${STILL} ${OPEN} ${SHOWN_ON[kind]}`}
        />,
        // biome-ignore lint/performance/noImgElement: as above, and fetched only where it is shown
        <img
          key={`${kind}-rest`}
          src={RESTS[kind].src}
          alt=''
          loading='lazy'
          decoding='async'
          data-still='rest'
          className={`${STILL} ${REST} ${SHOWN_ON[kind]}`}
        />
      ])}
    />
  )
}
