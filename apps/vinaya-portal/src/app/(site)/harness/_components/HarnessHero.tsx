'use client'

import { Button, NextLink, ShowcaseHead } from '@vinaya/ui'
import { VinayaHeroEmblem } from '@/app/(site)/_components/hero-canvas/VinayaHeroEmblem'
import { HARNESS_TIMELINE } from '@/app/(site)/_components/hero-canvas/hero-timeline'
import { PART_WORDS } from '@/app/(site)/_components/hero-canvas/part-words'

/* The Harness page's opening screen: the landing's own scene (VinayaHeroEmblem), the harness standing on the fabric
   with no loop round it (HARNESS_TIMELINE holds it there), under the showcase's page head, centred: the part's name as
   its eyebrow, what the Harness is in one line, and the two ways in. The scene keeps the harness under the buttons
   (`data-hero-h1b`). */
export function HarnessHero() {
  return (
    <VinayaHeroEmblem
      timeline={HARNESS_TIMELINE}
      copy={
        <div className='pointer-events-none absolute inset-x-0 top-0 z-2 mx-auto flex w-full max-w-5xl flex-col px-6 pt-24'>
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
            Vinaya plans the work into tasks, builds each one, and has it checked and independently reviewed until its
            pull request is ready. Vinaya runs the checks. You merge. Inside Claude Code or Codex, on your own
            subscription.
          </ShowcaseHead>
        </div>
      }
    />
  )
}
