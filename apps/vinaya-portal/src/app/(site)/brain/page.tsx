import { ShowcasePage } from '@vinaya/ui'
import { getPortalThemes } from '@/lib/portal-cms'
import { BrainHero } from './_components/BrainHero'
import { HowItLearns } from './_components/HowItLearns'
import { NeverSection } from './_components/sections'

// the hero's lead word for word; BrainHero is a client file, so a constant of it cannot be read here (a test holds the two equal)
export const metadata = {
  title: 'Vinaya Brain',
  description: 'Monitor your agents as they work. Measure every run.'
}

/* The Brain page, told the way every showcase page is: the hero, the showcase's page head over the landing's sky
   (BrainHero.tsx), with How it learns right under it on the same fill, both full-screen scenes of their own; How it
   learns ends on where the Brain runs. Then, on the showcase page's one column and rhythm, What it never does
   (sections.tsx), each at the anchor the hero opens. Each of the Brain's four parts has a page of its own
   (brain/<part>), which the How it learns tiles and the menu open. */
export default async function BrainPage() {
  const themes = await getPortalThemes()
  return (
    <main className='bg-background text-foreground'>
      <BrainHero shade={0} />
      <HowItLearns shade={0} themes={themes} />
      <ShowcasePage className='pt-24 lg:pt-40'>
        <NeverSection />
      </ShowcasePage>
    </main>
  )
}
