import { Button, NextLink, ShowcaseHead, cn } from '@vinaya/ui'
import { band } from '../../_components/section-fill'
import { BRAIN_PARTS, brainPartHref } from '../../_components/site-pages'
import { BrainSky } from './BrainSky'

/* The Brain page's opening screen: the showcase's page head, centred (what the Brain is in one line and the two ways
   in), over the landing's universe and fabric (BrainSky). How it connects (any workflow writes the Log, the Brain
   reads it) is the "How it learns" scroll right under it. */

export function BrainHero({ shade }: { shade: boolean | number }) {
  return (
    <section aria-labelledby='brain-hero-title' className={cn(band(shade), 'relative overflow-hidden bg-background')}>
      <BrainSky />
      <div className='relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 py-16'>
        <ShowcaseHead
          center
          eyebrow='Vinaya Brain'
          titleId='brain-hero-title'
          title='Your harness, learning from every run'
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
          Connect your workflow's Log to Vinaya Brain. Mission Control shows every run live and Statistics measure what
          the work costs across runs. Findings, proposals and your approval of them are planned.
        </ShowcaseHead>
      </div>
    </section>
  )
}
