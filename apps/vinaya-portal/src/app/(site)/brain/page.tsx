import { SitePageView } from '../_components/SitePageView'
import { BRAIN_HREF, type SitePage } from '../_components/site-pages'
import { BrainHero } from './_components/BrainHero'
import { HowItLearns } from './_components/HowItLearns'
import { BRAIN_DOCS, NeverSection, WhereItRunsSection } from './_components/sections'

/* The page's sections in order, each at the anchor the hero opens, both drawn whole (sections.tsx). Each of the Brain's
   four parts has a page of its own (brain/<part>), which the How it learns tiles and the menu open. */
const page: SitePage = {
  href: BRAIN_HREF,
  tag: 'Vinaya Brain',
  title: 'Vinaya Brain',
  line: 'Your harness, learning from every run.',
  sections: [
    { id: 'where-it-runs', tag: 'Install', title: 'Where it runs', line: '', shows: [], docs: BRAIN_DOCS },
    { id: 'never', tag: 'What it never does', title: 'It reads. A named person decides.', line: '', shows: [] }
  ]
}

export const metadata = { title: 'Vinaya Brain' }

/* The hero takes the recessed fill and the sections after it take the two fills in turn, so the page ends on the
   recessed fill over the site map. */
const shade = (id: string) => (page.sections?.findIndex((section) => section.id === id) ?? 0) + 1

export default function BrainPage() {
  return (
    <SitePageView
      page={page}
      hero={
        <>
          <BrainHero shade={0} />
          {/* right under the hero, on the hero's fill, so the sections after it keep their turn */}
          <HowItLearns shade={0} />
        </>
      }
      blocks={{
        'where-it-runs': <WhereItRunsSection shade={shade('where-it-runs')} />,
        never: <NeverSection shade={shade('never')} />
      }}
    />
  )
}
