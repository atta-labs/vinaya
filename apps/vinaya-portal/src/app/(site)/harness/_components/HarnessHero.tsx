'use client'

import type { ReactNode } from 'react'
import { Button, NextLink, ShowcaseHead, Text } from '@vinaya/ui'
import { PART_WORDS } from '@/app/(site)/_components/hero-canvas/part-words'
import { HarnessTilesHero } from './HarnessTilesHero'

function Head({ children }: { children: ReactNode }) {
  return (
    <ShowcaseHead
      center
      eyebrow={PART_WORDS.harness.title}
      titleId='harness-hero-title'
      title='From plan to merge.'
      actions={
        <div className='flex flex-wrap justify-center gap-3'>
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
    <HarnessTilesHero
      head={
        <Head>
          <Text as='span' variant='intro' tone='muted' className='block text-balance'>
            Your coding agents do the work. You approve the plan.
          </Text>
        </Head>
      }
    />
  )
}
