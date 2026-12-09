import { ShowcasePage } from '@vinaya/ui'
import { BrainHero } from './_components/BrainHero'
import { HowItLearns } from './_components/HowItLearns'
import { NeverSection, WhereItRunsSection } from './_components/sections'

export const metadata = { title: 'Vinaya Brain' }

/* The Brain page, told the way every showcase page is: the hero, the showcase's page head over the landing's sky
   (BrainHero.tsx), with How it learns right under it on the same fill, both full-screen scenes of their own; then,
   on the showcase page's one column and rhythm, Where it runs and What it never does (sections.tsx), each at the
   anchor the hero opens. Each of the Brain's four parts has a page of its own (brain/<part>), which the How it learns
   tiles and the menu open. */
export default function BrainPage() {
  return (
    <main className='bg-background text-foreground'>
      <BrainHero shade={0} />
      <HowItLearns shade={0} />
      <ShowcasePage className='pt-24 lg:pt-40'>
        <WhereItRunsSection />
        <NeverSection />
      </ShowcasePage>
    </main>
  )
}
