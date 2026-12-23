'use client'

import { lazy, type ReactNode } from 'react'
import { Button, NextLink, ShowcaseHead, Text } from '@vinaya/ui'
import { BRAIN_PARTS, brainPartHref } from '../../_components/site-pages'
import { HeroSwitch } from '@/app/(site)/_components/hero-tiles/HeroSwitch'
import { BrainTilesHero } from './BrainTilesHero'

/* the page's hero before the tiles (`/brain?hero=3d`), its code fetched for that address only */
const BrainSceneHero = lazy(() => import('./BrainSceneHero').then((m) => ({ default: m.BrainSceneHero })))

/* The showcase's page head, centred: what the Brain is in one line and the two ways in. */
function Head({ children }: { children: ReactNode }) {
  return (
    <ShowcaseHead
      center
      eyebrow='Vinaya Brain'
      titleId='brain-hero-title'
      title='See every run.'
      line='Learn from the record.'
      actions={
        <>
          <Button asChild size='lg'>
            <NextLink href='#where-it-runs' variant='unstyled'>
              Install
            </NextLink>
          </Button>
          <Button asChild size='lg' variant='outline'>
            <NextLink href={brainPartHref(BRAIN_PARTS[0])} variant='unstyled'>
              See Mission Control
            </NextLink>
          </Button>
        </>
      }
    >
      {children}
    </ShowcaseHead>
  )
}

/* The Brain page's opening screen: its head over the four metal tiles of the Brain's parts (BrainTilesHero). How it
   connects (any workflow writes the Log, the Brain reads it) is the "How it learns" scroll right under it. */
export function BrainHero({ shade }: { shade: boolean | number }) {
  return (
    <HeroSwitch
      hero={
        <BrainTilesHero
          shade={shade}
          head={
            <Head>
              <span className='block text-balance'>Monitor your agents as they work. Measure every run.</span>
            </Head>
          }
        />
      }
      old={
        <BrainSceneHero
          shade={shade}
          head={
            <Head>
              Monitor your agents as they work. Measure outcomes, costs and bottlenecks across your development
              workflows.
              <br />
              <Text as='span' size='sm' tone='muted'>
                Planned: findings, proposals and your approval of them.
              </Text>
            </Head>
          }
        />
      }
    />
  )
}
