import { Button, Heading, NextLink, Text, cn } from '@vinaya/ui'
import { band } from '../../_components/PageHead'
import { BRAIN_PARTS, brainPartHref } from '../../_components/site-pages'
import { BrainSky } from './BrainSky'

/* The Brain page's opening screen: what the Brain is in one line, the two ways in and what is built today, centred
   over the landing's universe and fabric (BrainSky). How it connects (any workflow writes the Log, the Brain reads it)
   is the "How it learns" scroll right under it. */

export function BrainHero({ shade }: { shade: boolean | number }) {
  return (
    <section aria-labelledby='brain-hero-title' className={cn(band(shade), 'relative overflow-hidden bg-background')}>
      <BrainSky />
      <div className='relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col items-center justify-center gap-6 px-6 py-16 text-center'>
        <Text as='span' variant='eyebrow' tone='muted'>
          Vinaya Brain
        </Text>
        <Heading
          id='brain-hero-title'
          level={1}
          weight='normal'
          variant='display'
          className='text-balance sm:text-7xl lg:text-8xl'
        >
          Your harness, learning from every run.
        </Heading>
        <Text variant='lead' tone='muted' className='max-w-3xl text-balance'>
          Connect your workflow's Log to Vinaya Brain. It shows every run live, measures what the work costs, finds what
          keeps costing you, and proposes the fix.
        </Text>
        <div className='flex flex-wrap justify-center gap-3 pt-1'>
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
        </div>
      </div>
    </section>
  )
}
