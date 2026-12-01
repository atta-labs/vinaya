import { getPortalCms } from '@/lib/portal-cms'
import { SitePageView } from '../_components/SitePageView'
import { Principal, Roles, ShipAllDay, TwoWorlds } from '../vinaya-process/_components/ProcessLanding'
import type { SitePage } from '../_components/site-pages'

const page: SitePage = {
  href: '/harness',
  tag: 'Vinaya Harness',
  title: 'Vinaya Harness',
  line: 'Run your coding agents through planning, implementation and independent review.',
  sections: [
    {
      id: 'ways-of-work',
      tag: 'Vinaya Harness',
      title: 'Ways of work',
      line: 'Work from a milestone, plan one feature, or start from a single issue.',
      shows: [
        'Complex work spans a milestone and several tranches.',
        'Medium work fits in one tranche.',
        'A simple task starts with one issue.'
      ],
      visual: 'flow-backlog',
      docs: '/docs/process#ways-of-work'
    },
    {
      id: 'three-stages',
      tag: 'Vinaya Harness',
      title: 'Life cycle',
      line: 'Turn work into tasks, run the build and review loop, then close the work after merge.',
      shows: [
        'Thinking shapes the task and freezes its brief.',
        'Executing builds, reviews and checks the change.',
        'Retrospecting closes and archives the work.'
      ],
      docs: '/docs/process#the-three-stages'
    },
    {
      id: 'agents',
      tag: 'Vinaya Harness',
      title: 'Agents',
      line: 'Separate roles plan, build, review, operate and archive the work.',
      shows: [],
      visual: 'studio',
      docs: '/docs/process/roles'
    },
    {
      id: 'what-you-get',
      tag: 'Vinaya Harness',
      title: 'Capabilities',
      line: 'The Harness connects the work in your tracker to the code in your forge.',
      shows: [
        'Coding agents work in isolated task workspaces.',
        'Gates check the change on your machine and on the pull request, with audits after merge.',
        'GitHub is the reference tracker and forge.'
      ],
      docs: '/docs/process/gates'
    }
  ]
}

export const metadata = { title: 'Vinaya Harness' }

// a block drawn in place of a plain section still links to that section's docs page
const docsOf = (id: string) => page.sections?.find((section) => section.id === id)?.docs

// Three of the page's sections are the parts the Vinaya process page already draws, under the names the menu gives
// them: the four ways of work, the crossing from product into Vinaya's stages, and who does what. The crossing lists
// the workflow's three stages; learning from the runs is the Brain's.
export default async function HarnessPage() {
  const { branding } = await getPortalCms()
  const logoUrl = branding?.logoSolidDark?.url ?? branding?.logoSolidLight?.url ?? null
  return (
    <SitePageView
      page={page}
      bare
      shades={{ 'what-you-get': 4 }}
      blocks={{
        'ways-of-work': <ShipAllDay id='ways-of-work' docs={docsOf('ways-of-work')} shade={0} />,
        'three-stages': (
          <TwoWorlds id='three-stages' stages={3} logoUrl={logoUrl} docs={docsOf('three-stages')} shade={1} />
        ),
        agents: (
          <>
            <Roles id='agents' docs={docsOf('agents')} shade={2} />
            <Principal docs={docsOf('agents')} shade={3} />
          </>
        )
      }}
    />
  )
}
