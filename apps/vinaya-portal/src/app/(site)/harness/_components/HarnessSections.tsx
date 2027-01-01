import { ArrowUpRight, Check, GitCommitHorizontal, GitPullRequest, ScanSearch } from 'lucide-react'
import {
  Button,
  FootedCards,
  Frame,
  FrameSurface,
  type HeadingLevel,
  NextLink,
  RowPanel,
  ShowcaseClose,
  ShowcaseHeading,
  ShowcaseSection,
  TerminalCommand,
  Text
} from '@vinaya/ui'
import { ArrowLink } from '@/app/(site)/_components/ArrowLink'
import { NamedIcon } from '@/app/(site)/_components/icons'
import { INSTALL_COMMAND } from '@/app/(site)/_components/install-command'
import { BRAIN_HREF, WAY_DOCS } from '@/app/(site)/_components/site-pages'

/* The Harness page's own sections after its workflow: every size of work on the same path, the gates nothing merges
   without, who does what with the decisions a person keeps, and the way in. Each is told the way every showcase page
   tells a section (ShowcaseHeading: a big centred title and a line over what it shows). */

/** The four ways work comes in, each a link to its docs, with its size at its foot. */
const WAYS = [
  {
    name: 'Complex work',
    docs: 'complexWork',
    line: 'A feature with product specs: one milestone, planned as several batches of tasks.',
    fact: '1 milestone · several batches'
  },
  {
    name: 'Medium work',
    docs: 'mediumWork',
    line: 'An engineering change of a few tasks, planned as one batch.',
    fact: '1 batch · a few tasks'
  },
  {
    name: 'Simple task',
    docs: 'simpleTask',
    line: 'A single fix found along the way: one issue, no plan needed.',
    fact: '1 issue · no plan'
  },
  {
    name: 'Vibe issue',
    docs: 'hotIssue',
    line: 'Pair with an agent and watch the change work live. The issue is written from the finished diff, then reviewed through the same gates.',
    fact: 'live pair · issue written last'
  }
] as const

/** The four cards alone, with no words over them. */
export function WayCards({ level }: { level?: HeadingLevel }) {
  return (
    <FootedCards
      level={level}
      cards={WAYS.map(({ name, docs, line, fact }) => ({
        // against its start edge, so a narrow drawing begins where its title does
        icon: <NamedIcon name={name} size='heading' align='start' />,
        title: name,
        text: line,
        fact,
        href: WAY_DOCS[docs]
      }))}
    />
  )
}

export function WaysOfWork() {
  return (
    <ShowcaseHeading
      id='ways-of-work'
      title='Start with the work you have'
      line='Start with a feature, a batch of tasks, a single issue, or a change you pair on live. Each path has its own planning and review steps, and each leaves a record.'
    >
      <WayCards />
    </ShowcaseHeading>
  )
}

/** Where the checks run: the three places, in the order a change meets them. */
const GATES = [
  {
    icon: <GitCommitHorizontal strokeWidth={1.5} />,
    title: 'On every commit',
    text: 'Every commit and push runs your checks on your machine, before anything reaches GitHub.'
  },
  {
    icon: <GitPullRequest strokeWidth={1.5} />,
    title: 'On every pull request',
    text: 'GitHub runs the same checks again in CI. When the repository requires them in its branch protection, which Vinaya recommends and does not apply itself, GitHub blocks the merge while any is red, whoever made the change.'
  },
  {
    icon: <ScanSearch strokeWidth={1.5} />,
    title: 'Audits after merge',
    text: 'Scheduled audits check the default branch and report anything that got in around the rules, whoever wrote it.'
  }
] as const

/** The three gates alone, with no words over them. */
export function GateRows({ level }: { level?: HeadingLevel }) {
  return <RowPanel items={GATES} level={level} />
}

export function Gates() {
  return (
    <ShowcaseHeading
      id='what-you-get'
      title='Nothing merges unchecked'
      line='Local checks run on commit and push. GitHub runs the same checks again, and with required checks in branch protection it blocks a red merge. Scheduled audits report drift on the default branch.'
    >
      <GateRows />
    </ShowcaseHeading>
  )
}

/** Who does what, by the stage they work in, in the order work meets them. No agent has Merge for its stage: a person
 * merges, or Vinaya with the merge switch on. Retrospecting is the process's own word for closing what merged. */
const TEAM = [
  {
    stage: 'Define',
    roles: [
      ['Architect', 'Turns a product goal into a milestone and its batches of tasks.'],
      ['Planner', 'Reads the code first, then writes each task as a GitHub issue with its brief.'],
      ['Plan reviewer', 'Checks the plan before any task starts.']
    ]
  },
  {
    stage: 'Build',
    roles: [
      ['Operator', 'The batch runs tasks end to end. The Operator answers only what no rule can decide.'],
      ['Developer', 'Builds one task in its own sandbox, with only the tools it is given.'],
      ['Code reviewer', 'Reviews the change with fresh eyes every round.'],
      ['Security reviewer', 'Reviews it for security risks, independently of the code reviewer.']
    ]
  },
  {
    stage: 'Retrospecting',
    roles: [
      ['Archivist', 'Closes each task once it merges and keeps it in the Log.'],
      ['Tranche archivist', 'Writes up a batch of tasks once its last one merges.']
    ]
  }
] as const

/** The roles whose drawing is another role's: the plan reviewer and the code reviewer are reviewers. */
const ICON_OF: Record<string, string> = { 'Plan reviewer': 'Reviewer', 'Code reviewer': 'Reviewer' }

/** The decisions that stay with a person. */
const DECISIONS = [
  ['Approve the plan', 'No code is written before you do.'],
  ['Rule when a run stops', 'When no rule can decide, it asks you, on your phone.'],
  ['Merge each pull request', 'Or Vinaya does, with the merge switch on.'],
  ['Merge a release', 'Always you. A vibe issue too, unless its own switch is on.']
] as const

export function Team() {
  return (
    <ShowcaseHeading
      id='agents'
      title='Agents do the work. You decide'
      line='Each agent has only the tools its role needs. The engineer responsible for the work is the Principal: these decisions stay with you.'
    >
      <div className='flex flex-col gap-4'>
        <ShowcaseSection colors={['green', 'orange']}>
          {/* the three groups of agents and the decisions, each a titanium surface on one band, as far apart as its edge is thick */}
          <Frame className='grid rounded-none lg:grid-cols-3'>
            {TEAM.map((group) => (
              <FrameSurface key={group.stage} className='flex flex-col gap-6 p-6 lg:p-8'>
                <h3 className='m-0'>
                  <Text as='span' size='sm' tone='muted'>
                    {group.stage}
                  </Text>
                </h3>
                <ul className='m-0 flex list-none flex-col gap-6 p-0'>
                  {group.roles.map(([role, does]) => (
                    <li key={role} className='grid grid-cols-[2.25rem_minmax(0,1fr)] items-start gap-x-4'>
                      <NamedIcon name={ICON_OF[role] ?? role} size='heading' />
                      <span className='flex flex-col gap-1'>
                        <Text as='span' size='md' weight='semibold' leading='tight' className='m-0'>
                          {role}
                        </Text>
                        <Text as='span' size='sm' tone='muted' leading='normal' className='m-0'>
                          {does}
                        </Text>
                      </span>
                    </li>
                  ))}
                </ul>
              </FrameSurface>
            ))}
            <FrameSurface className='p-6 lg:col-span-3 lg:p-8'>
              <h3 className='m-0 mb-5'>
                <Text as='span' size='sm' tone='muted'>
                  You decide
                </Text>
              </h3>
              <ul className='m-0 grid list-none gap-x-8 gap-y-5 p-0 sm:grid-cols-2 lg:grid-cols-4'>
                {DECISIONS.map(([what, when]) => (
                  <li key={what} className='flex gap-3'>
                    <Check aria-hidden className='mt-0.5 size-4 shrink-0 text-ring' strokeWidth={2} />
                    <span className='flex flex-col gap-1'>
                      <Text as='span' size='md' weight='semibold' leading='tight' className='m-0'>
                        {what}
                      </Text>
                      <Text as='span' size='sm' tone='muted' leading='normal' className='m-0'>
                        {when}
                      </Text>
                    </span>
                  </li>
                ))}
              </ul>
            </FrameSurface>
          </Frame>
        </ShowcaseSection>
        <Text size='sm' tone='muted' className='m-0 text-center'>
          Learn and Propose belong to Vinaya Brain.{' '}
          <ArrowLink href={BRAIN_HREF} small>
            See the Brain
          </ArrowLink>
        </Text>
      </div>
    </ShowcaseHeading>
  )
}

export function Start() {
  return (
    <ShowcaseClose
      id='start'
      title='Start in one line'
      line='One command sets Vinaya up in your repository. It shows you every file it will write before it writes it.'
      actions={
        <div className='flex flex-col items-center gap-4'>
          <TerminalCommand command={INSTALL_COMMAND} />
          <Button asChild size='lg' variant='outline'>
            <NextLink variant='unstyled' href='/docs/start/get-started'>
              Read the install guide <ArrowUpRight aria-hidden className='size-4' />
            </NextLink>
          </Button>
        </div>
      }
    />
  )
}
