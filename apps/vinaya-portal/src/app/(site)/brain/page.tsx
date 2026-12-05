import { SitePageView } from '../_components/SitePageView'
import { BRAIN_HREF, BRAIN_PARTS, SITE_ITEMS, type SitePage } from '../_components/site-pages'
import { BrainHero } from './_components/BrainHero'
import { HowItLearns } from './_components/HowItLearns'
import {
  BRAIN_DOCS,
  MissionControlSection,
  NeverSection,
  ProposalsSection,
  StatisticsSection,
  WhereItRunsSection
} from './_components/sections'

const [SEE, MEASURE, LEARN, IMPROVE] = BRAIN_PARTS

/* The page's sections in order, each at the anchor the menu and the hero open. Findings is drawn as a plain section;
   the others are drawn whole (sections.tsx). */
const page: SitePage = {
  href: BRAIN_HREF,
  tag: 'Vinaya Brain',
  title: 'Vinaya Brain',
  line: 'Your harness, learning from every run.',
  sections: [
    { id: SEE.id, tag: SEE.verb, title: SEE.name, line: SITE_ITEMS.missionControl.line, shows: [], docs: SEE.docs },
    { id: MEASURE.id, tag: MEASURE.verb, title: MEASURE.name, line: '', shows: [], docs: MEASURE.docs },
    {
      id: LEARN.id,
      tag: LEARN.verb,
      title: LEARN.name,
      line: SITE_ITEMS.findings.line,
      shows: [],
      visual: 'telemetry',
      docs: LEARN.docs
    },
    { id: IMPROVE.id, tag: IMPROVE.verb, title: IMPROVE.name, line: '', shows: [], docs: IMPROVE.docs },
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
      shades={{ [LEARN.id]: shade(LEARN.id) }}
      blocks={{
        [SEE.id]: <MissionControlSection shade={shade(SEE.id)} />,
        [MEASURE.id]: <StatisticsSection shade={shade(MEASURE.id)} />,
        [IMPROVE.id]: <ProposalsSection shade={shade(IMPROVE.id)} />,
        'where-it-runs': <WhereItRunsSection shade={shade('where-it-runs')} />,
        never: <NeverSection shade={shade('never')} />
      }}
    />
  )
}
