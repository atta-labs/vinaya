import { Card, PullRequestIcon, ShowcaseHeading, StoryMark, TaskStateIcon, Text, Badge } from '@vinaya/ui'
import { COLOUR_EXTRAS } from '../../_data/colour-roles'
import { inWords } from '../../_lib/words'
import { Fact, Line, PageSection } from '../page-parts'
import { ExtraColours } from './ExtraColours'
import { RoleTable } from './RoleTable'

const OUTCOMES = [
  {
    name: 'Passed',
    token: 'success',
    line: 'A positive outcome: passed, merged, complete',
    signs: (
      <>
        <Badge variant='status' size='sm' tone='success'>
          passed
        </Badge>
        <PullRequestIcon state='approved' />
        <StoryMark mark='tick' />
      </>
    )
  },
  {
    name: 'Waiting',
    token: 'warning',
    line: 'Needs attention: partial, revised, near a limit',
    signs: (
      <>
        <Badge variant='status' size='sm' tone='warning'>
          needs you
        </Badge>
        <TaskStateIcon state='needs_you' animated={false} />
        <StoryMark mark='warning' />
      </>
    )
  },
  {
    name: 'Failed',
    token: 'destructive',
    line: 'Failure and irreversible actions',
    signs: (
      <>
        <Badge variant='status' size='sm' tone='destructive'>
          failed
        </Badge>
        <TaskStateIcon state='stopped_itself' animated={false} />
        <StoryMark mark='cross' />
      </>
    )
  }
] as const

const NAMES = [
  {
    token: 'ring',
    fill: 'bg-ring',
    line: 'The site’s accent: page names, the current step, the focus line. As a prop it is called `accent`',
    code: '<Text tone="accent">'
  },
  {
    token: 'accent',
    fill: 'bg-accent',
    line: 'The fill under the pointer. It is not the accent',
    code: 'hover:bg-accent'
  }
] as const

/** Colour: every role with its live values and contrast, what the statuses mean, and how a pair is measured. */
export function Colour() {
  return (
    <ShowcaseHeading
      id='colour-title'
      title='Colour is named by its job'
      line='One theme in the CMS gives every value. A surface and its ink are a pair, and every number here is measured on the theme this page is wearing now.'
      className='gap-16 lg:gap-24'
    >
      <PageSection
        id='colour-roles'
        level={3}
        title='Roles'
        line='Each half is drawn on its own ground. The number is the measured contrast: 4.5 for text (AA), 3 for lines and shapes (3:1).'
      >
        <RoleTable />
        <Line className='max-w-160'>
          {
            'Plain dividers need no minimum. `card`, `muted` and `secondary` sit close to the page by design: they are surfaces, not controls.'
          }
        </Line>
      </PageSection>

      <PageSection
        id='colour-outcomes'
        level={3}
        title='An outcome, never a mood'
        line='Green, amber and red say what happened to a piece of work. They never decorate.'
      >
        <div className='grid gap-3 md:grid-cols-3'>
          {OUTCOMES.map(({ name, token, line, signs }) => (
            <Card key={name} variant='flat' className='flex flex-col gap-3 p-6'>
              <div className='flex h-9 items-center gap-3'>{signs}</div>
              <Text as='span' size='lg' weight='semibold' tone='foreground'>
                {name}
              </Text>
              <Line>{line}</Line>
              <Fact className='mt-auto pt-2'>{token}</Fact>
            </Card>
          ))}
        </div>
      </PageSection>

      <PageSection
        id='colour-names'
        level={3}
        title='Two names to know'
        line='In words and in props, “accent” means only the orange. The variable `accent` keeps its shadcn name and means the hover fill.'
      >
        <div className='grid gap-3 md:grid-cols-2'>
          {NAMES.map(({ token, fill, line, code }) => (
            <Card key={token} variant='flat' className='flex gap-4 p-6'>
              <span aria-hidden className={`size-11 shrink-0 rounded-md border border-border ${fill}`} />
              <div className='flex min-w-0 flex-col gap-1.5'>
                <Text as='span' size='sm' family='mono' weight='semibold' tone='foreground'>
                  {token}
                </Text>
                <Line>{line}</Line>
                <Fact>{code}</Fact>
              </div>
            </Card>
          ))}
        </div>
      </PageSection>

      <PageSection
        id='colour-extras'
        level={3}
        title='Outside Tailwind'
        line={`${inWords(COLOUR_EXTRAS.length)} more values have no Tailwind name. Code reads them through \`var()\`.`}
      >
        <ExtraColours />
      </PageSection>

      <PageSection
        id='colour-method'
        level={3}
        title='How it is measured'
        line='WCAG 2 ratio on the flat fill, worked out in your browser from the live theme. Each value is converted to sRGB first, and a see-through one is laid over its ground. Ratios are cut to two decimals, never rounded up. A material adds a little light on top, which is not counted.'
      />
    </ShowcaseHeading>
  )
}
