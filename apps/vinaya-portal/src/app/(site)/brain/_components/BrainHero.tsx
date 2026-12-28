'use client'

import type { ReactNode } from 'react'
import { Button, NextLink, ShowcaseHead, Text } from '@vinaya/ui'
import { SeeLive } from '../../_components/SeeLive'
import { BrainTilesHero } from './BrainTilesHero'

/* The showcase's page head, centred: what the Brain is in one line and the two ways in. */
function Head({ children }: { children: ReactNode }) {
  return (
    <ShowcaseHead
      center
      eyebrow='Vinaya Brain'
      titleId='brain-hero-title'
      title='See every run.'
      actions={
        <>
          <Button asChild size='lg'>
            <NextLink href='/docs/features/brain/run' variant='unstyled'>
              Install
            </NextLink>
          </Button>
          <SeeLive />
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
    <BrainTilesHero
      shade={shade}
      head={
        <Head>
          <Text as='span' variant='intro' tone='muted' className='block text-balance'>
            Monitor your agents as they work. Measure every run.
          </Text>
        </Head>
      }
    />
  )
}
