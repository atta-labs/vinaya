import { ArrowUpRight, Check, GitCommitHorizontal, GitPullRequest, ScanSearch } from 'lucide-react'
import {
  Button,
  cn,
  NextLink,
  ShowcaseClose,
  ShowcaseGrid,
  ShowcaseHeading,
  ShowcaseSection,
  ShowcaseTile,
  TerminalCommand,
  Text
} from '@vinaya/ui'
import { NamedIcon } from '@/app/(site)/_components/icons'
import { docsFor } from '@/app/(site)/_components/site-pages'

/* The Harness page's own sections after its workflow: every size of work on the same path, the gates nothing merges
   without, who does what with the decisions a person keeps, and the way in. Each is told the way every showcase page
   tells a section (ShowcaseHeading: a big centred title and a line over what it shows). */

/** The four ways work comes in: one row inside one frame, each way its own column, each a link to its docs. */
const WAYS = [
  {
    name: 'Complex work',
    docs: 'complexWork',
    line: 'A feature with product specs: one milestone, planned as several batches of tasks.'
  },
  { name: 'Medium work', docs: 'mediumWork', line: 'An engineering change of a few tasks, planned as one batch.' },
  { name: 'Simple task', docs: 'simpleTask', line: 'A single fix found along the way: one issue, no plan needed.' },
  {
    name: 'Vibe issue',
    docs: 'hotIssue',
    line: 'Pair with an agent and watch the change work live. The issue is written from the finished diff, then reviewed through the same gates.'
  }
] as const

export function WaysOfWork() {
  return (
    <ShowcaseHeading
      id='ways-of-work'
      title='Start with the work you have'
      line='Start with a feature, a batch of tasks, a single issue, or a change you pair on live. Each path has its own planning and review steps, and each leaves a record.'
    >
      <ShowcaseSection colors={['purple']}>
        <ul className='m-0 grid list-none divide-y divide-border p-0 md:grid-cols-2 md:divide-y-0 lg:grid-cols-4 lg:divide-x'>
          {WAYS.map((way, i) => (
            <li key={way.name} className={cn('flex', i < 2 && 'md:border-b md:border-border lg:border-b-0')}>
              <NextLink
                href={docsFor(way.docs) ?? '/docs/process'}
                variant='unstyled'
                className='group flex w-full flex-col gap-4 p-6 transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none lg:p-8'
              >
                <NamedIcon name={way.name} size='heading' />
                <span className='flex flex-col gap-2'>
                  <Text as='span' size='lg' weight='semibold' leading='tight' tracking='tight' className='m-0'>
                    {way.name}
                  </Text>
                  <Text as='span' size='sm' tone='muted' leading='normal' className='m-0'>
                    {way.line}
                  </Text>
                </span>
              </NextLink>
            </li>
          ))}
        </ul>
      </ShowcaseSection>
    </ShowcaseHeading>
  )
}

/** Where the checks run: the three places, in the order a change meets them. */
const GATES = [
  {
    icon: GitCommitHorizontal,
    title: 'On every commit',
    line: 'Every commit and push runs your checks on your machine, before anything reaches GitHub.'
  },
  {
    icon: GitPullRequest,
    title: 'On every pull request',
    line: 'GitHub runs the same checks again in CI. When the repository requires them in its branch protection, which Vinaya recommends and does not apply itself, GitHub blocks the merge while any is red, whoever made the change.'
  },
  {
    icon: ScanSearch,
    title: 'Audits after merge',
    line: 'Scheduled audits check main and report anything that got in around the rules, whoever wrote it.'
  }
] as const

export function Gates() {
  return (
    <ShowcaseHeading
      id='what-you-get'
      title='Nothing merges unchecked'
      line='Local checks run on commit and push. GitHub runs the same checks again, and with required checks in branch protection it blocks a red merge. Scheduled audits report drift on the main branch.'
    >
      <ShowcaseGrid>
        {GATES.map((gate, i) => (
          <ShowcaseTile
            key={gate.title}
            colors={[(['orange', 'green', 'purple'] as const)[i] ?? 'orange']}
            icon={<gate.icon aria-hidden className='size-7 text-foreground' strokeWidth={1.5} />}
            title={gate.title}
            // one under the other until the screen is wide enough for all three across: never two and one left over
            className='md:col-span-6 lg:col-span-2'
          >
            {gate.line}
          </ShowcaseTile>
        ))}
      </ShowcaseGrid>
    </ShowcaseHeading>
  )
}

/** Who does what, by the stage they work in, in the order work meets them. */
const TEAM = [
  {
    stage: 'Thinking',
    roles: [
      ['Architect', 'Turns a product goal into a milestone and its batches of tasks.'],
      ['Planner', 'Reads the code first, then writes each task as a GitHub issue with its brief.'],
      ['Plan reviewer', 'Checks the plan before any task starts.']
    ]
  },
  {
    stage: 'Executing',
    roles: [
      ['Operator', 'Starts, watches, resumes and stops tasks. Never plans, never decides for you.'],
      ['Developer', 'Builds one task in its own sandbox, with only the tools it is given.'],
      ['Code reviewer', 'Reviews the change with fresh eyes every round.'],
      ['Security reviewer', 'Reviews it for security risks, independently of the code reviewer.']
    ]
  },
  {
    stage: 'Retrospecting',
    roles: [
      ['Archivist', 'Checks the task is closed and archives it after you merge.'],
      ['Tranche archivist', 'Writes up a batch of tasks once its last one merges.']
    ]
  }
] as const

/** The roles whose drawing is another role's: the plan reviewer and the code reviewer are reviewers. */
const ICON_OF: Record<string, string> = { 'Plan reviewer': 'Reviewer', 'Code reviewer': 'Reviewer' }

/** The decisions that stay with a person. */
const DECISIONS = [
  ['Approve the plan', 'Before any task starts.'],
  ['Decide at a pause', 'When a task cannot continue safely, it waits for you.'],
  ['Merge', 'Only you, once every required check is green.'],
  ['Adopt an improvement', 'Planned: Vinaya Brain proposes from the run history. Nothing changes until you approve.']
] as const

export function Team() {
  return (
    <ShowcaseHeading
      id='agents'
      title='Agents do the work. You decide'
      line='Each agent has only the tools its role needs. The engineer responsible for the work is the Principal: four decisions stay with you.'
    >
      <ShowcaseSection colors={['green', 'orange']}>
        <div className='grid divide-y divide-border lg:grid-cols-3 lg:divide-x lg:divide-y-0'>
          {TEAM.map((group) => (
            <div key={group.stage} className='flex flex-col gap-6 p-6 lg:p-8'>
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
            </div>
          ))}
        </div>
        <div className='border-t border-border bg-background p-6 lg:p-8'>
          <h3 className='m-0 mb-5'>
            <Text as='span' size='sm' tone='accent'>
              You decide
            </Text>
          </h3>
          <ul className='m-0 grid list-none gap-x-8 gap-y-5 p-0 sm:grid-cols-2 lg:grid-cols-5'>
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
        </div>
      </ShowcaseSection>
    </ShowcaseHeading>
  )
}

const INSTALL = 'npx @attalabs/vinaya quickstart'

export function Start() {
  return (
    <ShowcaseClose
      id='start'
      title='Start in one line'
      line='One command sets Vinaya up in your repository. It shows you every file it will write before it writes it.'
      actions={
        <div className='flex flex-col items-center gap-4'>
          <TerminalCommand command={INSTALL} />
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
