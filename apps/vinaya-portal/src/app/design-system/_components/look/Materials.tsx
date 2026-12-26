import type { CMSTheme } from '@vinaya/cms'
import {
  Card,
  CardDescription,
  CardTitle,
  ChromeFrame,
  EngravedMark,
  Frame,
  FrameSurface,
  ShowcaseHeading,
  ShowcasePanel,
  ShowcaseSection,
  StatisticsBarList,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TerminalCommand,
  Text
} from '@vinaya/ui'
import type { ReactNode } from 'react'
import { Fact, Line, PageSection, Words } from '../page-parts'
import { LitMetal } from './LitMetal'
import { LookSwitch } from './LookSwitch'
import { MATERIALS } from './material-samples'
import { MaterialPlate } from './MaterialPlate'

/** A container or a flat part, with its name and one line under it. */
function Named({ name, line, wide, children }: { name: string; line: string; wide?: boolean; children: ReactNode }) {
  return (
    <figure className={`flex min-w-0 flex-col gap-3 ${wide ? 'md:col-span-2' : ''}`}>
      <div className='flex flex-1 flex-col justify-center'>{children}</div>
      <figcaption className='flex flex-col gap-0.5'>
        <Fact tone='foreground'>{name}</Fact>
        <Text as='span' size='xs' tone='muted'>
          <Words>{line}</Words>
        </Text>
      </figcaption>
    </figure>
  )
}

const CARDS = [
  { variant: 'default', line: 'One object on the page' },
  { variant: 'link', line: 'Its border sharpens on hover' }
] as const

const BARS = [
  { label: 'documentation', value: '8', share: 1, tone: 'muted', state: 'known' },
  { label: 'type check', value: '3', share: 0.375, tone: 'muted', state: 'known' },
  { label: 'tests', value: '2', share: 0.25, tone: 'muted', state: 'known' }
] as const

const RECORD = [
  ['Rows read', '4,812'],
  ['Rows used', '4,769']
] as const

function Three() {
  return (
    <ul className='flex flex-col gap-14 lg:gap-20'>
      {MATERIALS.map((material) => (
        <li key={material.id} className='flex flex-col gap-5'>
          <MaterialPlate material={material} className='grid h-64 place-items-center md:h-96'>
            {/* at rest, and deaf to the pointer: this is about the plate; its light is shown under Carved */}
            <EngravedMark hover={false} className='w-36 md:w-48' />
          </MaterialPlate>
          <div className='grid gap-x-8 gap-y-2 px-1 md:grid-cols-[--spacing(56)_minmax(0,1fr)]'>
            <Text as='span' size='2xl' weight='semibold' tone='foreground' tracking='tight'>
              {material.name}
            </Text>
            <span className='flex flex-col gap-1.5'>
              <Text as='span' tone='muted'>
                {material.line}
              </Text>
              <Fact>{material.code}</Fact>
            </span>
          </div>
        </li>
      ))}
    </ul>
  )
}

function Worn() {
  return (
    <div className='grid gap-x-3 gap-y-10 md:grid-cols-2'>
      <Named wide name='ShowcasePanel' line='The big lit panel, on `background`, with one drifting light'>
        <ShowcasePanel height='h-56'>{null}</ShowcasePanel>
      </Named>
      <Named name='ShowcaseSection' line='A section and every tile, on `background`'>
        <ShowcaseSection colors={['orange', 'purple']} className='h-44'>
          {null}
        </ShowcaseSection>
      </Named>
      <Named name='Frame, FrameSurface' line='The band stays flat; what it holds wears the material'>
        <Frame className='grid h-44 grid-cols-2'>
          <FrameSurface>{null}</FrameSurface>
          <FrameSurface>{null}</FrameSurface>
        </Frame>
      </Named>
      <Named wide name='Card' line='`default` and `link`, on `card`'>
        <div className='grid gap-3 md:grid-cols-2'>
          {CARDS.map(({ variant, line }) => (
            <Card key={variant} variant={variant} className='flex flex-col gap-2 p-6'>
              <CardTitle size='md'>{variant}</CardTitle>
              <CardDescription>{line}</CardDescription>
            </Card>
          ))}
        </div>
      </Named>
    </div>
  )
}

function Never() {
  return (
    <div className='grid gap-x-3 gap-y-10 md:grid-cols-2'>
      <Named name='ChromeFrame' line='Windows of the app'>
        <ChromeFrame variant='window' className='flex h-full flex-col'>
          <span className='border-b border-border px-4 py-3'>
            <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
              Which checks fail most often?
            </Text>
          </span>
          <span className='block p-4'>
            <StatisticsBarList bars={BARS} />
          </span>
        </ChromeFrame>
      </Named>
      <Named name='TerminalCommand' line='Terminals and code'>
        <div className='grid h-full min-h-44 place-items-center rounded-lg border border-border p-4'>
          <TerminalCommand command='vinaya init' />
        </div>
      </Named>
      <Named name='Card warning, destructive' line='Callouts, on 8% of the status colour'>
        <Card variant='warning' className='flex h-full flex-col justify-center gap-2 p-6'>
          <CardTitle size='md'>What to do</CardTitle>
          <CardDescription>A callout that needs a person</CardDescription>
        </Card>
      </Named>
      <Named name='Table' line='Data, and every field, popup, button and badge'>
        <Table variant='data' aria-label='A record'>
          <TableBody>
            {RECORD.map(([name, value]) => (
              <TableRow key={name}>
                <TableHead scope='row'>{name}</TableHead>
                <TableCell>{value}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Named>
    </div>
  )
}

/** Materials: the three, each on its own plate; the site's switches; who wears one, who never does; and the lit metal. */
export function Materials({ themes }: { themes: CMSTheme[] }) {
  return (
    <ShowcaseHeading
      id='materials-title'
      title='Every container is cut from one plate'
      line='Titanium is the default. A visitor can pick brushed aluminium or flat, and every container on the site changes together.'
      className='gap-20 lg:gap-28'
    >
      <PageSection
        id='material-three'
        level={3}
        title='Three materials, one light'
        line='The theme’s colour stays. A material adds only its grain and one soft light from the top left. These three never change with your pick; everything under them does.'
      >
        <Three />
      </PageSection>
      <PageSection
        id='material-switch'
        level={3}
        title='Change it here'
        line='Pick another look and watch the containers below.'
      >
        <LookSwitch themes={themes} />
      </PageSection>
      <PageSection id='material-worn' level={3} title='What wears it' line='None of them has a version of its own.'>
        <Worn />
      </PageSection>
      <PageSection
        id='material-never'
        level={3}
        title='What never does'
        line='Windows, terminals, callouts and data stay flat, so dense text never sits on grain.'
      >
        <Never />
      </PageSection>
      <PageSection
        id='material-metal'
        level={3}
        title='Lit metal is for heroes'
        line='A page may open on it. Below, a page is drawn flat, apart from a few named places.'
      >
        <figure className='flex flex-col gap-3'>
          <LitMetal />
          <figcaption>
            <Line>
              The four steps of the Harness. On hover and keyboard focus, fire runs round a tile’s rim, and on a dark
              page its carved icon and words turn light grey with a thin black edge.
            </Line>
          </figcaption>
        </figure>
      </PageSection>
    </ShowcaseHeading>
  )
}
