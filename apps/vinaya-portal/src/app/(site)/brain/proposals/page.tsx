import { ScanEye, Lightbulb, UserCheck } from 'lucide-react'
import { FeaturePage } from '../../_components/feature-page/FeaturePage'
import { ImproverLive } from '../../_components/feature-page/live'

export const metadata = { title: 'Proposals · Vinaya' }

export default function ProposalsPage() {
  return (
    <FeaturePage
      href='/brain/proposals'
      name='Proposals'
      lead='The Improver reads the reports and proposes changes to the process. A person approves, and each one goes back to product.'
      tags={['The Improver', 'Reads the Log', 'You approve', 'Any process']}
      docsHref='/docs/features/proposals'
      liveLabel="The Improver's proposals"
      live={<ImproverLive />}
      shows={{
        eyebrow: 'How it works',
        title: 'From patterns to a new version',
        items: [
          {
            title: 'It reads the Log',
            line: 'Across many runs: where rounds are lost, which gate catches most, what a task costs.',
            href: '/docs/features/proposals',
            icon: (className) => <ScanEye className={className} />
          },
          {
            title: 'It proposes a change',
            line: 'Each pattern becomes a proposal: to instructions, gates, settings or roles.',
            href: '/docs/features/proposals',
            icon: (className) => <Lightbulb className={className} />
          },
          {
            title: 'A person approves',
            line: 'An approved change becomes a new process version, and goes back to product.',
            href: '/docs/features/proposals',
            icon: (className) => <UserCheck className={className} />
          }
        ]
      }}
      never={{
        eyebrow: 'What it never does',
        title: (
          <>
            It proposes.
            <br />
            You decide.
          </>
        ),
        lead: 'The Improver is a harness agent, not a process role. It works for every process that writes the Log.',
        items: [
          ['Never applies itself.', 'Nothing changes until a person approves it.'],
          ['Never touches a running task.', 'Runs in progress keep the version they started with.'],
          ['Never the Operator’s job.', 'The Operator only operates; it never reads the report.']
        ]
      }}
      use={{
        title: 'What the record answers',
        line: 'The questions the Improver starts from.',
        code: ['Does a cheaper model finish?', 'Are the reviewers strict?', 'Which findings recur?']
      }}
    />
  )
}
