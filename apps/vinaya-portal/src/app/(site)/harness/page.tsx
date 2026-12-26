import { ShowcasePage } from '@vinaya/ui'
import { VinayaSections } from '@/app/(site)/_components/hero-canvas/VinayaPresentation'
import { HarnessHero } from './_components/HarnessHero'
import { HarnessLifeCycle } from './_components/HarnessLifeCycle'
import { Gates, Start, Team, WaysOfWork } from './_components/HarnessSections'

export const metadata = {
  title: 'Vinaya Harness',
  description:
    'A workflow of coding agents that takes a product need to a merged pull request: planned, reviewed, built, checked and archived.'
}

/* The Harness page: the hero, the stages (product hands work over, and Vinaya defines, builds and merges it, TwoWorlds), every size of
   work on the same path, the planning and the build and review loop on real screens (VinayaSections), the gates
   nothing merges without, who does what with the decisions a person keeps, and the install. The anchors the site's
   menu opens (three-stages, ways-of-work, agents, what-you-get) stay on the sections that tell them. */
export default function HarnessPage() {
  return (
    <main className='bg-background text-foreground'>
      <HarnessHero />
      <HarnessLifeCycle />
      <VinayaSections only={['plan', 'dispatch']} />
      <ShowcasePage className='pt-24 lg:pt-40'>
        <Gates />
        <Team />
        <WaysOfWork />
        <Start />
      </ShowcasePage>
    </main>
  )
}
