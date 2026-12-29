'use client'

import type { CMSTheme } from '@vinaya/cms'
import {
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Card,
  CardDescription,
  CardTitle,
  Code,
  CodeBlock,
  CodeWindow,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Dialog,
  DialogBody,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Heading,
  Input,
  NextLink,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  type SelectTriggerProps,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Stat,
  Text,
  ThemeSwitchRow,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '@vinaya/ui'
import { ChevronDown, Copy, FileCode2, SquareTerminal } from 'lucide-react'
import { type ComponentType, useState } from 'react'
import type { ControlName } from '../../_data/controls'
import { PRODUCT_HREF } from '../../_data/nav'
import { Row } from '../sheet'

/** What a specimen may need that only the server knows. */
export interface SpecimenNeeds {
  themes: CMSTheme[]
}

/** The looks with an edge: only an edge can turn red, so only these show that they are invalid. */
const EDGED: readonly string[] = ['outline', 'subtle']
const BUTTON_LOOKS = ['default', 'outline', 'subtle', 'secondary', 'ghost', 'link', 'live'] as const
const BUTTON_SIZES = ['lg', 'default', 'sm', 'xs'] as const
const ICON_SIZES = ['icon-lg', 'icon', 'icon-sm', 'icon-xs'] as const

function Buttons() {
  return (
    <>
      {BUTTON_LOOKS.map((variant) => (
        <Row key={variant} name={variant}>
          <Button variant={variant}>Install</Button>
          <Button variant={variant} disabled>
            Disabled
          </Button>
          {EDGED.includes(variant) && (
            <Button variant={variant} aria-invalid>
              Invalid
            </Button>
          )}
        </Row>
      ))}
      <Row name='sizes'>
        {BUTTON_SIZES.map((size) => (
          <Button key={size} size={size}>
            {size}
          </Button>
        ))}
      </Row>
      <Row name='loading'>
        <Button loading>Install</Button>
        <Button variant='outline' loading>
          Try again
        </Button>
      </Row>
      <Row name='icon only'>
        {ICON_SIZES.map((size) => (
          <Button key={size} size={size} variant='outline' aria-label={`Copy, size ${size}`}>
            <Copy aria-hidden />
          </Button>
        ))}
      </Row>
    </>
  )
}

const READINGS = ['By model', 'By run']

function ToggleGroups() {
  return (
    <>
      {(['default', 'outline'] as const).map((variant) => (
        <Row key={variant} name={variant}>
          <ToggleGroup
            type='single'
            variant={variant}
            defaultValue='By model'
            aria-label={`Read the results, ${variant}`}
          >
            {READINGS.map((name) => (
              <ToggleGroupItem key={name} value={name}>
                {name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Row>
      ))}
      <Row name='sizes'>
        {(['lg', 'default', 'sm'] as const).map((size) => (
          <ToggleGroup key={size} type='single' size={size} defaultValue='Day' aria-label={`Period, size ${size}`}>
            {['Day', 'Week', 'Month'].map((name) => (
              <ToggleGroupItem key={name} value={name} disabled={name === 'Month'}>
                {name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ))}
      </Row>
    </>
  )
}

function Switches() {
  return (
    <>
      <Row name='on and off'>
        <Switch defaultChecked aria-label='Pull request comments' />
        <Switch aria-label='Pull request comments, off' />
        <Switch disabled aria-label='Pull request comments, disabled' />
      </Row>
      <Row name='two sides'>
        <Switch aria-label='Vinaya merges' sides={['Person', 'Vinaya']} tones={['muted', 'success']} />
        <Switch defaultChecked aria-label='Vinaya plans' sides={['Person', 'Vinaya']} tones={['muted', 'success']} />
      </Row>
      <Row name='placeholder'>
        <Switch
          variant='placeholder'
          aria-label='Vinaya proposes'
          sides={['Person', 'Vinaya']}
          tones={['accent', 'success']}
        />
      </Row>
    </>
  )
}

function Copies() {
  return (
    <Row name='sign, words'>
      <CopyButton value='vinaya init' label='Copy the command' />
      <CopyButton value='vinaya init' variant='subtle'>
        Copy command
      </CopyButton>
    </Row>
  )
}

function Toggles() {
  const [picked, setPicked] = useState('All')
  return (
    <>
      <Row name='chip'>
        <div role='group' aria-label='Process' className='flex flex-wrap gap-2'>
          {['All', 'Vibe issue', 'Not recorded'].map((name) => (
            <Toggle
              key={name}
              variant='chip'
              size='sm'
              className='px-3'
              disabled={name === 'Not recorded'}
              pressed={picked === name}
              onPressedChange={() => setPicked(name)}
            >
              {name}
            </Toggle>
          ))}
        </div>
      </Row>
      <Row name='text'>
        <div role='group' aria-label='Topic' className='flex flex-wrap gap-2'>
          {['All', 'Vibe issue'].map((name) => (
            <Toggle
              key={name}
              variant='text'
              size='sm'
              pressed={picked === name}
              onPressedChange={() => setPicked(name)}
            >
              {name}
            </Toggle>
          ))}
        </div>
      </Row>
      <Row name='tile'>
        <Toggle variant='tile' className='h-15 px-4'>
          <Stat layout='row' size='md' emphasis value={10} label='running' />
        </Toggle>
      </Row>
      <Row name='default'>
        <Toggle size='lg' defaultPressed aria-label='Live feed'>
          <SquareTerminal aria-hidden />
        </Toggle>
      </Row>
    </>
  )
}

const VIEWS = [
  { name: 'Story', line: 'What happened, line by line.' },
  { name: 'Rounds', line: 'Each review and what it asked for.' },
  { name: 'Usage', line: 'Tokens and time.' }
]
const MANY = [
  'Reading',
  'Writing code',
  'Finding bugs',
  'Naming sources',
  'Choosing tools',
  'Past mistakes',
  'Long tasks',
  'Small fixes',
  'A whole week'
]
const STAGES = [
  { name: 'Plan', line: 'You approve the plan.' },
  { name: 'Build', line: 'An agent writes the code.' },
  { name: 'Review', line: 'Two fresh reviewers read it.' }
]

function TabRows() {
  return (
    <>
      <Row name='underline'>
        <Tabs defaultValue='Story' change='swap' className='w-full max-w-md'>
          <TabsList aria-label='Task details'>
            {VIEWS.map(({ name }) => (
              <TabsTrigger key={name} value={name} disabled={name === 'Usage'}>
                {name === 'Usage' ? 'Disabled' : name}
              </TabsTrigger>
            ))}
          </TabsList>
          {VIEWS.map(({ name, line }) => (
            <TabsContent key={name} value={name}>
              <Text size='sm' tone='muted'>
                {line}
              </Text>
            </TabsContent>
          ))}
        </Tabs>
      </Row>
      <Row name='text'>
        <Tabs defaultValue='Story' className='w-full max-w-md'>
          <TabsList variant='text' aria-label='Task details, in body text'>
            {VIEWS.map(({ name }) => (
              <TabsTrigger key={name} value={name}>
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
          {VIEWS.map(({ name, line }) => (
            <TabsContent key={name} value={name}>
              <Text tone='muted'>{line}</Text>
            </TabsContent>
          ))}
        </Tabs>
      </Row>
      <Row name='text, nine of them'>
        <Tabs defaultValue='Reading' className='w-full max-w-md min-w-0'>
          <TabsList variant='text' aria-label='Nine tests'>
            {MANY.map((name) => (
              <TabsTrigger key={name} value={name}>
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
          {MANY.map((name) => (
            <TabsContent key={name} value={name}>
              <Text tone='muted'>{`The results of “${name}”.`}</Text>
            </TabsContent>
          ))}
        </Tabs>
      </Row>
      <Row name='steps'>
        <Tabs defaultValue='Plan' className='w-full max-w-md'>
          <TabsList variant='steps' aria-label='Three stages'>
            {STAGES.map(({ name }, at) => (
              <TabsTrigger key={name} value={name} step={at + 1}>
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
          {STAGES.map(({ name, line }) => (
            <TabsContent key={name} value={name}>
              <Text size='sm' tone='muted' className='text-center'>
                {line}
              </Text>
            </TabsContent>
          ))}
        </Tabs>
      </Row>
    </>
  )
}

const ROUNDS = ['Round 1', 'Round 2', 'Round 3']
const SEATS = ['developer', 'code-reviewer', 'security']

function OneRound(trigger: Pick<SelectTriggerProps, 'size' | 'disabled'>) {
  const [round, setRound] = useState('Round 1')
  return (
    <Select value={round} onValueChange={setRound}>
      <SelectTrigger aria-label={trigger.disabled ? 'Round, disabled' : 'Round'} {...trigger}>
        {trigger.disabled ? <SelectValue>{() => 'Disabled'}</SelectValue> : <SelectValue />}
      </SelectTrigger>
      <SelectContent aria-label='Round'>
        {ROUNDS.map((each) => (
          <SelectItem key={each} value={each}>
            {each}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function Seats({ start }: { start: string[] }) {
  const [seats, setSeats] = useState(start)
  return (
    <Select<string[]> value={seats} onValueChange={setSeats}>
      <SelectTrigger variant='code' chosen={seats.length > 0} aria-label='Seats'>
        <SelectValue>
          {(value) => (value.length === 0 ? 'All seats' : value.length === 1 ? value[0] : `${value.length} seats`)}
        </SelectValue>
      </SelectTrigger>
      <SelectContent aria-label='Seats'>
        {SEATS.map((seat) => (
          <SelectItem key={seat} value={seat}>
            {seat}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function Selects() {
  return (
    <>
      <Row name='one value'>
        <OneRound />
        <OneRound size='sm' />
        <OneRound disabled />
      </Row>
      <Row name='several'>
        <Seats start={[]} />
        <Seats start={['developer', 'security']} />
      </Row>
    </>
  )
}

function Radios({ themes }: SpecimenNeeds) {
  return (
    <Row name='theme'>
      {themes.length > 1 ? (
        <ThemeSwitchRow themes={themes} />
      ) : (
        <Text size='sm' tone='muted'>
          The theme and surface rows in this page’s bar
        </Text>
      )}
    </Row>
  )
}

function Inputs() {
  return (
    <>
      <Row name='rest'>
        <Input aria-label='Find in the terminal' placeholder='Find in the terminal' className='max-w-72' />
      </Row>
      <Row name='invalid'>
        <Input aria-label='Task number, invalid' aria-invalid defaultValue='Not a task number' className='max-w-72' />
      </Row>
      <Row name='disabled'>
        <Input aria-label='Find, disabled' disabled placeholder='Nothing to find yet' className='max-w-72' />
      </Row>
    </>
  )
}

const PERIODS = ['Last 30 days', 'Last 7 days', 'All time']

function Menu() {
  const [period, setPeriod] = useState('Last 30 days')
  return (
    <Row name='one setting'>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant='subtle'>
            {period}
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label='Period'>
          <DropdownMenuRadioGroup value={period} onValueChange={setPeriod}>
            {PERIODS.map((name) => (
              <DropdownMenuRadioItem key={name} value={name}>
                {name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </Row>
  )
}

function Dialogs() {
  return (
    <Row name='opens'>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant='outline'>Open a dialog</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Terminal record</DialogTitle>
          <DialogBody>
            <Text size='sm' tone='muted'>
              One line, in full.
            </Text>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </Row>
  )
}

function Sheets() {
  return (
    <Row name='opens'>
      <Sheet>
        <SheetTrigger asChild>
          <Button variant='outline'>Open a sheet</Button>
        </SheetTrigger>
        <SheetContent className='p-6'>
          <SheetTitle>One task</SheetTitle>
          <Text size='sm' tone='muted'>
            Its details stand here, beside the page.
          </Text>
        </SheetContent>
      </Sheet>
    </Row>
  )
}

function Tips() {
  return (
    <Row name='on an icon'>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant='outline' size='icon' aria-label='Copy'>
              <Copy aria-hidden />
            </Button>
          }
        />
        <TooltipContent>Copy</TooltipContent>
      </Tooltip>
    </Row>
  )
}

function Fold() {
  return (
    <Row name='question'>
      <Collapsible className='w-full max-w-md border-y border-border'>
        <CollapsibleTrigger asChild>
          <Button variant='link' size='block' className='group w-full items-center justify-between py-3'>
            How does it resume?
            <ChevronDown
              aria-hidden
              className='transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none'
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Text size='sm' tone='muted' className='pb-3'>
            From the last recorded step.
          </Text>
        </CollapsibleContent>
      </Collapsible>
    </Row>
  )
}

function Badges() {
  return (
    <>
      <Row name='status'>
        <Badge variant='status' size='sm'>
          queued
        </Badge>
        <Badge variant='status' size='sm' tone='success'>
          merged
        </Badge>
        <Badge variant='status' size='sm' tone='warning'>
          needs you
        </Badge>
        <Badge variant='status' size='sm' tone='destructive'>
          failed
        </Badge>
      </Row>
      <Row name='code'>
        <Badge variant='code' size='sm'>
          0.50.0
        </Badge>
      </Row>
      <Row name='secondary'>
        <Badge variant='secondary' size='sm'>
          round 2
        </Badge>
      </Row>
    </>
  )
}

const CARDS = [
  { variant: 'default', title: 'Harness setup', line: 'One command turns it on' },
  { variant: 'flat', title: 'Round 2', line: 'Both reviewers approved' },
  { variant: 'placeholder', title: 'Round 3', line: 'Not reached yet' },
  { variant: 'warning', title: 'What to do', line: 'Answer the question' },
  { variant: 'destructive', title: 'Stopped itself', line: 'The round limit was reached' }
] as const

function Cards() {
  return (
    <>
      {CARDS.map(({ variant, title, line }) => (
        <Row key={variant} name={variant}>
          <Card variant={variant} className='flex w-full max-w-72 flex-col gap-1.5 p-4'>
            <CardTitle size='md'>{title}</CardTitle>
            <CardDescription>{line}</CardDescription>
          </Card>
        </Row>
      ))}
      <Row name='link'>
        <NextLink variant='unstyled' href='/docs/start/get-started' className='block w-full max-w-72 rounded-lg'>
          <Card variant='link' className='flex flex-col gap-1.5 p-4'>
            <CardTitle size='md'>Get started</CardTitle>
            <CardDescription>The whole card is the link</CardDescription>
          </Card>
        </NextLink>
      </Row>
      <Text size='sm' tone='muted'>
        For the docs, the top bar’s menus, the factory page and Mission Control. The cards of a page are its{' '}
        <NextLink href={`${PRODUCT_HREF}#bento`}>tiles and panels</NextLink>.
      </Text>
    </>
  )
}

const REVIEWS = [
  { round: '1', verdict: 'changes requested' },
  { round: '2', verdict: 'approved' }
]

function Tables() {
  return (
    <Row name='data'>
      <Table variant='data' aria-label='Review rounds'>
        <TableHeader>
          <TableRow>
            <TableHead scope='col'>Round</TableHead>
            <TableHead scope='col'>Verdict</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {REVIEWS.map(({ round, verdict }) => (
            <TableRow key={round}>
              <TableHead scope='row'>{round}</TableHead>
              <TableCell>{verdict}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Row>
  )
}

function Codes() {
  return (
    <>
      <Row name='a word'>
        <Text size='sm' tone='foreground'>
          Run <Code>vinaya init</Code> once
        </Text>
      </Row>
      <Row name='a block'>
        <CodeBlock className='w-full max-w-md'>{'vinaya init --dry-run\nvinaya doctor'}</CodeBlock>
      </Row>
    </>
  )
}

const CONFIG = `{
  "planning": { "reviewRoundLimit": 2 },
  "merge": "person",
  "roundLimit": 5
}`
const FLOW = `agents:
  developer: claude
  reviewer: codex`

function Files() {
  return (
    <>
      <Row name='one file'>
        <CodeWindow
          name='vinaya.config.json'
          code={CONFIG}
          icon={<FileCode2 aria-hidden />}
          status={
            <Badge variant='status' size='sm'>
              merge: a person
            </Badge>
          }
          lineNumbers
          highlight={[3]}
          size='xs'
          className='w-full max-w-md'
        />
      </Row>
      <Row name='several'>
        <CodeWindow
          label='Example files'
          files={[
            { name: 'flow.yaml', code: FLOW, icon: <FileCode2 aria-hidden /> },
            { name: 'vinaya.config.json', code: CONFIG, icon: <FileCode2 aria-hidden /> }
          ]}
          size='xs'
          className='w-full max-w-md'
        />
      </Row>
    </>
  )
}

function Trail() {
  return (
    <Row name='docs'>
      <Breadcrumb aria-label='An example of a breadcrumb'>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <NextLink variant='unstyled' href='/docs/start'>
                Start
              </NextLink>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>Harness setup</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    </Row>
  )
}

function Texts() {
  return (
    <>
      <Row name='eyebrow'>
        <Text variant='eyebrow' tone='accent'>
          Vinaya Brain
        </Text>
      </Row>
      <Row name='lead'>
        <Text variant='lead'>What keeps happening, and what it costs</Text>
      </Row>
      <Row name='by width'>
        <Text size={{ base: 'lg', lg: '2xl' }}>A size up on a wide screen</Text>
      </Row>
      <Row name='sm, muted'>
        <Text size='sm' tone='muted'>
          Every fact on screen comes from the Log
        </Text>
      </Row>
    </>
  )
}

function Headings() {
  return (
    <>
      {(['headline', 'page', 'title', 'subtitle'] as const).map((variant) => (
        <Row key={variant} name={variant}>
          <Heading plain variant={variant} weight='semibold' tone='foreground'>
            Vinaya Harness
          </Heading>
        </Row>
      ))}
    </>
  )
}

/** Each control's rows. A control in `CONTROLS` without them is a type error. */
export const SPECIMENS: Record<ControlName, ComponentType<SpecimenNeeds>> = {
  Button: Buttons,
  Toggle: Toggles,
  ToggleGroup: ToggleGroups,
  Switch: Switches,
  CopyButton: Copies,
  Tabs: TabRows,
  Select: Selects,
  RadioGroup: Radios,
  Input: Inputs,
  DropdownMenu: Menu,
  Dialog: Dialogs,
  Sheet: Sheets,
  Tooltip: Tips,
  Collapsible: Fold,
  Badge: Badges,
  Card: Cards,
  Table: Tables,
  Code: Codes,
  CodeWindow: Files,
  Breadcrumb: Trail,
  Text: Texts,
  Heading: Headings
}

/** One control's rows, for a page the server draws. */
export function ControlSpecimen({ name, ...needs }: SpecimenNeeds & { name: ControlName }) {
  const Specimen = SPECIMENS[name]
  return <Specimen {...needs} />
}
