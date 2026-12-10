import { ArrowDown, ArrowRight, ArrowUpRight, Check, FileText, Repeat } from 'lucide-react'
import { ChromeFrame, Text, cn } from '@vinaya/ui'
import { Fragment, type ReactNode } from 'react'
import s from './findings.module.css'

/* The six pictures the Findings page shows, all from one illustrative example: a documentation check that fails late
   in eight of 24 review runs, each run paying an extra round. Findings is not built yet, so these are drawings of
   what its docs describe, never crops of a running app. On a wide screen each is drawn at its own size and the tile
   around it scales and cuts it; on a phone each is drawn at full size across the tile, its content reflowed to the
   narrow width. */

/** A window's header line: small mono caps over a rule. */
function WinHead({ children }: { children: ReactNode }) {
  return (
    <ChromeFrame variant='bar' className='gap-2.5 px-4 py-3.5'>
      {children}
    </ChromeFrame>
  )
}

/** The 24 review runs of the example, the eight where the documentation check failed late marked true. */
const RUNS: readonly boolean[] = [
  false,
  false,
  true,
  false,
  false,
  true,
  false,
  false,
  false,
  true,
  false,
  true,
  false,
  false,
  true,
  false,
  false,
  false,
  true,
  false,
  true,
  false,
  true,
  false
]

/** One run as a small square: amber where the pattern showed, quiet where it did not. */
function RunCell({ hit, className }: { hit: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'rounded-sm border',
        hit ? 'border-warning/70 bg-warning/35' : 'border-border bg-secondary',
        className
      )}
    />
  )
}

/* ---------- 1 · The finding ---------- */

const FACTS: { label: string; value: string; note: string; warn?: boolean }[] = [
  { label: 'HOW OFTEN', value: '8 of 24', note: 'review runs', warn: true },
  { label: 'WHAT IT COSTS', value: '+1 round', note: 'in each of those runs', warn: true },
  { label: 'FIRST SEEN', value: '3 Nov', note: 'run 3 of 24' },
  { label: 'LAST SEEN', value: '1 Dec', note: 'run 23 of 24' }
]

export function FindingShot() {
  return (
    <ChromeFrame variant='window' className={s.zoomWide}>
      <WinHead>
        <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
          FINDING
        </Text>
        <span className='grow' />
        <span className='rounded-sm border border-border px-2 py-1'>
          <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
            ILLUSTRATIVE
          </Text>
        </span>
      </WinHead>
      <div className='flex flex-col gap-5 px-4 pb-5 pt-4 lg:gap-7 lg:px-8 lg:pb-8 lg:pt-7'>
        <div className='flex flex-col items-start gap-3 lg:flex-row lg:gap-4'>
          <div className='flex min-w-0 grow flex-col gap-2'>
            <Text as='span' variant='title' size='lg' weight='semibold' leading='snug' className='lg:text-2xl'>
              The documentation check fails late
            </Text>
            <Text as='span' size='sm' leading='normal' tone='muted'>
              It passes on the machine, then fails in review. The run goes back for another round.
            </Text>
          </div>
          <span className='inline-flex shrink-0 rounded-full border border-warning/50 bg-warning/10 px-3 py-1 lg:px-3.5 lg:py-2'>
            <Text as='span' size='xs' family='mono' tone='warning' className='inline-flex items-center gap-2'>
              <span aria-hidden className='size-2 rounded-full bg-current' />
              status · open
            </Text>
          </span>
        </div>
        <div className='grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border lg:grid-cols-4'>
          {FACTS.map((fact) => (
            <div key={fact.label} className='flex flex-col gap-1 bg-card px-3 py-2.5 lg:gap-1.5 lg:px-5 lg:py-4'>
              <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
                {fact.label}
              </Text>
              <Text
                as='span'
                size='xl'
                weight='semibold'
                tone={fact.warn ? 'warning' : 'foreground'}
                className='lg:text-2xl'
              >
                {fact.value}
              </Text>
              <Text as='span' size='xs' tone='muted'>
                {fact.note}
              </Text>
            </div>
          ))}
        </div>
        <div className='flex flex-col gap-3'>
          <div className='flex items-baseline'>
            <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
              24 REVIEW RUNS
            </Text>
            <span className='grow' />
            <Text as='span' variant='eyebrow' size='2xs' tone='muted' className='hidden lg:inline'>
              THE LOG RECORDS BEHIND EACH MARKED RUN ARE LINKED
            </Text>
          </div>
          <div className='grid grid-cols-12 gap-1.5 lg:grid-cols-[repeat(24,minmax(0,1fr))]'>
            {RUNS.map((hit, i) => (
              <RunCell key={i} hit={hit} className='h-6 lg:h-9' />
            ))}
          </div>
        </div>
      </div>
    </ChromeFrame>
  )
}

/* ---------- 2 · The evidence ---------- */

const EVIDENCE: { run: string; when: string; event: string }[] = [
  { run: 'run 3', when: '3 Nov', event: 'documentation check failed in review' },
  { run: 'run 6', when: '8 Nov', event: 'documentation check failed in review' },
  { run: 'run 10', when: '14 Nov', event: 'documentation check failed in review' },
  { run: 'run 12', when: '17 Nov', event: 'documentation check failed in review' },
  { run: 'run 15', when: '21 Nov', event: 'documentation check failed in review' }
]

/** How many evidence rows a phone shows; the rest are counted under them. */
const PHONE_ROWS = 3

export function EvidenceShot() {
  return (
    <ChromeFrame variant='window'>
      <WinHead>
        <FileText aria-hidden className='size-3 text-muted-foreground' />
        <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
          EVIDENCE · 8 RUNS
        </Text>
      </WinHead>
      {EVIDENCE.map((row, i) => (
        <div
          key={row.run}
          className={cn(
            'grid grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-3 border-b border-border px-4 py-3 lg:grid-cols-[64px_minmax(0,1fr)_auto]',
            i >= PHONE_ROWS && 'hidden lg:grid'
          )}
        >
          <Text as='span' size='xs' family='mono' tone='foreground'>
            {row.run}
          </Text>
          <div className='flex min-w-0 flex-col gap-0.5'>
            <Text as='span' size='sm' className='lg:truncate'>
              {row.event}
            </Text>
            <Text as='span' size='2xs' family='mono' tone='muted'>
              {row.when} · <span className='hidden lg:inline'>then round 2 · </span>
              <Text as='span' size='2xs' family='mono' tone='warning'>
                +1 round
              </Text>
            </Text>
          </div>
          <Text as='span' size='xs' family='mono' tone='success' className='inline-flex items-center gap-1'>
            <span className='hidden lg:inline'>Log</span>
            <ArrowUpRight aria-hidden className='size-3' />
          </Text>
        </div>
      ))}
      <Text as='div' size='xs' family='mono' tone='muted' className='px-4 py-3'>
        <span className='lg:hidden'>+ {8 - PHONE_ROWS} more runs</span>
        <span className='hidden lg:inline'>+ {8 - EVIDENCE.length} more runs</span>
      </Text>
    </ChromeFrame>
  )
}

/* ---------- 3 · Many runs, never one ---------- */

export function ManyRunsShot() {
  return (
    <div className='flex flex-col gap-4 lg:mt-6'>
      <ChromeFrame variant='window' className='flex items-center gap-4 px-4 py-3.5 opacity-70'>
        <RunCell hit className='size-7 shrink-0' />
        <div className='flex flex-col gap-0.5'>
          <Text as='span' size='sm'>
            One run failed the check
          </Text>
          <Text as='span' size='xs' family='mono' tone='muted'>
            an event, not a finding
          </Text>
        </div>
      </ChromeFrame>
      <ChromeFrame variant='window' className='flex flex-col gap-3.5 px-4 py-4'>
        <div className='grid grid-cols-8 gap-1.5 lg:grid-cols-6 lg:gap-2'>
          {RUNS.map((hit, i) => (
            <RunCell key={i} hit={hit} className='aspect-square' />
          ))}
        </div>
        <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
          <Text as='span' size='xl' family='mono' weight='semibold' tone='warning'>
            8 of 24
          </Text>
          <Text as='span' size='sm' tone='muted'>
            the same check, again and again
          </Text>
        </div>
      </ChromeFrame>
    </div>
  )
}

/* ---------- 4 · Where rounds are lost ---------- */

const CATCHES: { check: string; n: number }[] = [
  { check: 'documentation', n: 8 },
  { check: 'type check', n: 3 },
  { check: 'tests', n: 2 },
  { check: 'lint', n: 1 }
]

const TOP = Math.max(...CATCHES.map((row) => row.n))

export function QuestionsShot() {
  return (
    <ChromeFrame variant='window' className='lg:mt-6'>
      <WinHead>
        <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
          WHICH CHECKS FAIL MOST OFTEN?
        </Text>
      </WinHead>
      <div className='grid grid-cols-[100px_minmax(0,1fr)_20px] items-center gap-x-3 gap-y-2.5 px-4 py-4'>
        {CATCHES.map((row, i) => (
          <Fragment key={row.check}>
            <Text as='span' size='xs' family='mono' tone='muted'>
              {row.check}
            </Text>
            <span className='h-3 overflow-hidden rounded-full bg-secondary'>
              <span
                className={cn('block h-full rounded-full', i === 0 ? 'bg-warning' : 'bg-muted-foreground/50')}
                style={{ width: `${(row.n / TOP) * 100}%` }}
              />
            </span>
            <Text as='span' size='xs' family='mono' className='justify-self-end'>
              {row.n}
            </Text>
          </Fragment>
        ))}
      </div>
      <div className='flex items-center gap-2.5 border-t border-border px-4 py-3'>
        <Repeat aria-hidden className={cn('size-3.5 shrink-0', s.warnInk)} />
        <Text as='span' size='sm'>
          Recurs: documentation, late, in 8 runs
        </Text>
      </div>
    </ChromeFrame>
  )
}

/* ---------- 5 · From a finding to a proposal ---------- */

function Step({ label, title, note, className }: { label: string; title: string; note: string; className?: string }) {
  return (
    <ChromeFrame
      variant='window'
      className={cn('flex w-full shrink-0 flex-col gap-2 px-4 py-4 lg:w-[220px]', className)}
    >
      <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
        {label}
      </Text>
      <Text as='span' size='sm' weight='medium' leading='snug'>
        {title}
      </Text>
      <Text as='span' size='xs' leading='normal' tone='muted'>
        {note}
      </Text>
    </ChromeFrame>
  )
}

/** The step between two cards: down on a phone, where the cards stack; right on a wide screen. */
function Arrow() {
  return (
    <>
      <ArrowDown aria-hidden className='size-4 shrink-0 text-muted-foreground lg:hidden' />
      <ArrowRight aria-hidden className='hidden size-4 shrink-0 text-muted-foreground lg:block' />
    </>
  )
}

export function ProposalShot() {
  return (
    <div className={cn('flex flex-col items-center gap-2 lg:w-[790px] lg:flex-row lg:gap-3', s.zoomFlow)}>
      <Step label='FINDING' title='The documentation check fails late' note='8 of 24 runs · +1 round each' />
      <Arrow />
      <Step
        label='PROPOSAL'
        title='Run the documentation check before push'
        note='A change to a gate, with the finding as its reason.'
        className='border-ring/50'
      />
      <Arrow />
      <ChromeFrame
        variant='window'
        className='flex w-full shrink-0 flex-col gap-2 border-success/50 px-4 py-4 lg:w-[220px]'
      >
        <Text as='span' variant='eyebrow' size='2xs' tone='success' className='inline-flex items-center gap-1.5'>
          <Check aria-hidden className='size-3' />
          YOU APPROVE
        </Text>
        <Text as='span' size='sm' weight='medium' leading='snug'>
          A new process version
        </Text>
        <Text as='span' size='xs' leading='normal' tone='muted'>
          Runs already in progress keep the version they started with.
        </Text>
      </ChromeFrame>
    </div>
  )
}

/* ---------- 6 · Coverage, stated ---------- */

const COVERAGE: { key: string; value: string; quiet?: boolean }[] = [
  { key: 'rowsRead', value: '4,812' },
  { key: 'lowTrustLeftOut', value: '12' },
  { key: 'unitUnknown', value: '31' },
  { key: 'rowsUsed', value: '4,769' },
  { key: 'gaps', value: '0' },
  { key: 'quarantined', value: '3' },
  { key: 'unknowns', value: "false rejections: 'no labels recorded'", quiet: true }
]

export function CoverageShot() {
  return (
    <ChromeFrame variant='window'>
      <WinHead>
        <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
          COVERAGE · ILLUSTRATIVE
        </Text>
      </WinHead>
      <div className='grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-4 lg:grid-cols-[136px_minmax(0,1fr)] lg:gap-x-4'>
        {COVERAGE.map((row) => (
          <Fragment key={row.key}>
            <Text as='span' size='xs' family='mono' tone='muted'>
              {row.key}
            </Text>
            <Text as='span' size='xs' family='mono' tone={row.quiet ? 'warning' : 'foreground'}>
              {row.value}
            </Text>
          </Fragment>
        ))}
      </div>
      <div className='border-t border-border px-4 py-3'>
        <Text size='xs' family='sans' tone='muted'>
          What the Log recorded, never that one choice caused another.
        </Text>
      </div>
    </ChromeFrame>
  )
}
