'use client'

import { Button, Heading, NextLink, Text } from '@vinaya/ui'
import { VinayaHeroEmblem } from '@/app/(site)/_components/hero-canvas/VinayaHeroEmblem'
import { HARNESS_TIMELINE } from '@/app/(site)/_components/hero-canvas/hero-timeline'
import { PART_WORDS } from '@/app/(site)/_components/hero-canvas/part-words'

/* The Harness page's opening screen: the landing's own scene (VinayaHeroEmblem), the harness standing on the fabric
   with no loop round it (HARNESS_TIMELINE holds it there), under what the Harness is in one line and the two ways in.
   The scene keeps the harness under the buttons (`data-hero-h1b`). */
export function HarnessHero() {
  return (
    <VinayaHeroEmblem
      timeline={HARNESS_TIMELINE}
      copy={
        <div className='pointer-events-none absolute inset-x-0 top-0 z-2 mx-auto flex w-full max-w-5xl flex-col items-center gap-5 px-6 pt-24 text-center'>
          <Text as='span' variant='eyebrow' tone='muted'>
            {PART_WORDS.harness.title}
          </Text>
          <Heading level={1} weight='normal' variant='display' className='text-balance sm:text-6xl lg:text-7xl'>
            Your coding agents, from plan to merge.
          </Heading>
          <Text variant='lead' tone='muted' className='max-w-3xl text-balance'>
            Vinaya plans the work into tasks, builds each one, and has it checked and independently reviewed until its
            pull request is ready. Vinaya runs the checks. You merge. Inside Claude Code or Codex, on your own
            subscription.
          </Text>
          <div data-hero-h1b className='pointer-events-auto flex flex-wrap justify-center gap-3 pt-1'>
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
        </div>
      }
    />
  )
}
