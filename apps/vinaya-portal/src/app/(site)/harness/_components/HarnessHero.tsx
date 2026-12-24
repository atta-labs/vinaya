'use client'

import { lazy, type ReactNode } from 'react'
import { Button, NextLink, ShowcaseHead } from '@vinaya/ui'
import { PART_WORDS } from '@/app/(site)/_components/hero-canvas/part-words'
import { HeroSwitch } from '@/app/(site)/_components/hero-tiles/HeroSwitch'
import { HarnessTilesHero } from './HarnessTilesHero'

/* the page's hero before the tiles (`/harness?hero=3d`), its code fetched for that address only */
const HarnessSceneHero = lazy(() => import('./HarnessSceneHero').then((m) => ({ default: m.HarnessSceneHero })))

function Head({ children }: { children: ReactNode }) {
  return (
    <ShowcaseHead
      center
      eyebrow={PART_WORDS.harness.title}
      titleId='harness-hero-title'
      title='Your coding agents, from plan to merge'
      actions={
        <div data-hero-h1b className='pointer-events-auto flex flex-wrap justify-center gap-3'>
          <Button asChild size='lg'>
            <NextLink href='/docs/start/get-started' variant='unstyled'>
              Install
            </NextLink>
          </Button>
          <Button asChild size='lg' variant='outline'>
            <NextLink href='#three-stages' variant='unstyled'>
              See how it works
            </NextLink>
          </Button>
        </div>
      }
    >
      {children}
    </ShowcaseHead>
  )
}

/* The Harness page's opening screen: the showcase's page head, centred — the part's name as its eyebrow, what the
   Harness is in one line, and the two ways in — over the four metal tiles of the work (HarnessTilesHero). */
export function HarnessHero() {
  return (
    <HeroSwitch
      hero={
        <HarnessTilesHero
          head={
            <Head>
              <span className='block text-balance'>You approve the plan. Vinaya does the rest.</span>
            </Head>
          }
        />
      }
      old={
        <HarnessSceneHero
          head={
            <Head>
              Vinaya plans the work, builds and reviews every task, and merges it when it is green. You approve the
              plan.
            </Head>
          }
        />
      }
    />
  )
}
