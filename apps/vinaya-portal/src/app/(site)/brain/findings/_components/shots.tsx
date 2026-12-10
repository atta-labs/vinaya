import { ArrowDown, ArrowRight, ArrowUpRight, Check, FileText, Repeat } from 'lucide-react'
import { ChromeFrame, cn } from '@vinaya/ui'
import { Fragment, type ComponentProps, type ReactNode } from 'react'
import s from './findings.module.css'

/* The six pictures the Findings page shows, all from one illustrative example: a documentation check that fails late
   in eight of 24 review runs, each run paying an extra round. Findings is not built yet, so these are drawings of
   what its docs describe, never crops of a running app. On a wide screen each is drawn at its own size and the tile
   around it scales and cuts it; on a phone each is drawn at full size across the tile, its content reflowed to the
   narrow width. */

/** A window: the library's panel frame with a border and rounded corners, standing on its own fill. */
function Win({ className, ...props }: Omit<ComponentProps<typeof ChromeFrame>, 'variant'>) {
  return (
    <ChromeFrame
      variant='panel'
      className={cn(
        'block h-auto w-auto flex-row overflow-hidden rounded-lg border border-border leading-[normal] text-card-foreground',
        className
      )}
      {...props}
    />
  )
}

/** A window's header line: small mono caps over a rule. */
function WinHead({ children }: { children: ReactNode }) {
  return (
    <div className='flex items-center gap-2.5 border-b border-border px-4 py-3.5 font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>
      {children}
    </div>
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
        'rounded-[3px] border',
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
    <Win className={cn(s.zoomWide)}>
      <WinHead>
        <span>FINDING</span>
        <span className='grow' />
        <span className='rounded-sm border border-border px-2 py-1 tracking-[0.12em]'>ILLUSTRATIVE</span>
      </WinHead>
      <div className='flex flex-col gap-5 px-4 pb-5 pt-4 lg:gap-7 lg:px-8 lg:pb-8 lg:pt-7'>
        <div className='flex flex-col items-start gap-3 lg:flex-row lg:gap-4'>
          <div className='flex min-w-0 grow flex-col gap-2'>
            <span className='text-lg font-semibold leading-snug tracking-[-0.01em] lg:text-[30px] lg:tracking-[-0.02em]'>
              The documentation check fails late
            </span>
            <span className='text-sm leading-normal text-muted-foreground lg:text-base'>
              It passes on the machine, then fails in review. The run goes back for another round.
            </span>
          </div>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-2 rounded-full border border-warning/50 bg-warning/10 px-3 py-1 font-mono text-xs lg:px-3.5 lg:py-2 lg:text-[13px]',
              s.warnInk
            )}
          >
            <span aria-hidden className='size-2 rounded-full bg-current' />
            status · open
          </span>
        </div>
        <div className='grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border lg:grid-cols-4'>
          {FACTS.map((fact) => (
            <div key={fact.label} className='flex flex-col gap-1 bg-card px-3 py-2.5 lg:gap-1.5 lg:px-5 lg:py-4'>
              <span className='font-mono text-[10px] tracking-[0.1em] text-muted-foreground lg:text-[11px] lg:tracking-[0.16em]'>
                {fact.label}
              </span>
              <span className={cn('text-xl font-semibold lg:text-[26px]', fact.warn ? s.warnInk : 'text-foreground')}>
                {fact.value}
              </span>
              <span className='text-xs text-muted-foreground lg:text-[13px]'>{fact.note}</span>
            </div>
          ))}
        </div>
        <div className='flex flex-col gap-3'>
          <div className='flex items-baseline font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>
            <span>24 REVIEW RUNS</span>
            <span className='grow' />
            <span className='hidden lg:inline'>THE LOG RECORDS BEHIND EACH MARKED RUN ARE LINKED</span>
          </div>
          <div className='grid grid-cols-12 gap-1.5 lg:grid-cols-[repeat(24,minmax(0,1fr))]'>
            {RUNS.map((hit, i) => (
              <RunCell key={i} hit={hit} className='h-6 lg:h-9' />
            ))}
          </div>
        </div>
      </div>
    </Win>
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
    <Win>
      <WinHead>
        <FileText aria-hidden className='size-3' />
        <span>EVIDENCE · 8 RUNS</span>
      </WinHead>
      {EVIDENCE.map((row, i) => (
        <div
          key={row.run}
          className={cn(
            'grid grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-3 border-b border-border px-4 py-3 lg:grid-cols-[64px_minmax(0,1fr)_auto]',
            i >= PHONE_ROWS && 'hidden lg:grid'
          )}
        >
          <span className='font-mono text-[13px] text-foreground'>{row.run}</span>
          <div className='flex min-w-0 flex-col gap-0.5'>
            <span className='text-sm lg:truncate'>{row.event}</span>
            <span className='font-mono text-[11.5px] text-muted-foreground'>
              {row.when} · <span className='hidden lg:inline'>then round 2 · </span>
              <span className={s.warnInk}>+1 round</span>
            </span>
          </div>
          <span className='inline-flex items-center gap-1 font-mono text-xs text-success'>
            <span className='hidden lg:inline'>Log</span>
            <ArrowUpRight aria-hidden className='size-3' />
          </span>
        </div>
      ))}
      <div className='px-4 py-3 font-mono text-xs text-muted-foreground'>
        <span className='lg:hidden'>+ {8 - PHONE_ROWS} more runs</span>
        <span className='hidden lg:inline'>+ {8 - EVIDENCE.length} more runs</span>
      </div>
    </Win>
  )
}

/* ---------- 3 · Many runs, never one ---------- */

export function ManyRunsShot() {
  return (
    <div className='flex flex-col gap-4 lg:mt-6'>
      <Win className={cn('flex items-center gap-4 px-4 py-3.5 opacity-70')}>
        <RunCell hit className='size-7 shrink-0' />
        <div className='flex flex-col gap-0.5'>
          <span className='text-sm'>One run failed the check</span>
          <span className='font-mono text-xs text-muted-foreground'>an event, not a finding</span>
        </div>
      </Win>
      <Win className={cn('flex flex-col gap-3.5 px-4 py-4')}>
        <div className='grid grid-cols-8 gap-1.5 lg:grid-cols-6 lg:gap-2'>
          {RUNS.map((hit, i) => (
            <RunCell key={i} hit={hit} className='aspect-square' />
          ))}
        </div>
        <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
          <span className={cn('font-mono text-[22px] font-semibold', s.warnInk)}>8 of 24</span>
          <span className='text-sm text-muted-foreground'>the same check, again and again</span>
        </div>
      </Win>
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
    <Win className={cn('lg:mt-6')}>
      <WinHead>
        <span>WHICH CHECK CATCHES MOST?</span>
      </WinHead>
      <div className='grid grid-cols-[100px_minmax(0,1fr)_20px] items-center gap-x-3 gap-y-2.5 px-4 py-4'>
        {CATCHES.map((row, i) => (
          <Fragment key={row.check}>
            <span className='font-mono text-[12.5px] text-muted-foreground'>{row.check}</span>
            <span className='h-3 overflow-hidden rounded-full bg-secondary'>
              <span
                className={cn('block h-full rounded-full', i === 0 ? 'bg-warning' : 'bg-muted-foreground/50')}
                style={{ width: `${(row.n / TOP) * 100}%` }}
              />
            </span>
            <span className='text-right font-mono text-[12.5px]'>{row.n}</span>
          </Fragment>
        ))}
      </div>
      <div className='flex items-center gap-2.5 border-t border-border px-4 py-3 text-sm'>
        <Repeat aria-hidden className={cn('size-3.5 shrink-0', s.warnInk)} />
        <span>Recurs: documentation, late, in 8 runs</span>
      </div>
    </Win>
  )
}

/* ---------- 5 · From a finding to a proposal ---------- */

function Step({ label, title, note, className }: { label: string; title: string; note: string; className?: string }) {
  return (
    <Win className={cn('flex w-full shrink-0 flex-col gap-2 px-4 py-4 lg:w-[220px]', className)}>
      <span className='font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>{label}</span>
      <span className='text-[15px] font-medium leading-snug'>{title}</span>
      <span className='text-[12.5px] leading-[1.4] text-muted-foreground'>{note}</span>
    </Win>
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
      <Win className={cn('flex w-full shrink-0 flex-col gap-2 border-success/50 px-4 py-4 lg:w-[220px]')}>
        <span className='inline-flex items-center gap-1.5 font-mono text-[11px] tracking-[0.16em] text-success'>
          <Check aria-hidden className='size-3' />
          YOU APPROVE
        </span>
        <span className='text-[15px] font-medium leading-snug'>A new process version</span>
        <span className='text-[12.5px] leading-[1.4] text-muted-foreground'>
          Runs already in progress keep the version they started with.
        </span>
      </Win>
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
    <Win className={cn('font-mono')}>
      <WinHead>
        <span>COVERAGE · ILLUSTRATIVE</span>
      </WinHead>
      <div className='grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-4 text-xs lg:grid-cols-[136px_minmax(0,1fr)] lg:gap-x-4 lg:text-[13px]'>
        {COVERAGE.map((row) => (
          <Fragment key={row.key}>
            <span className='text-muted-foreground'>{row.key}</span>
            <span className={row.quiet ? s.warnInk : 'text-foreground'}>{row.value}</span>
          </Fragment>
        ))}
      </div>
      <div className='border-t border-border px-4 py-3 font-sans text-[12.5px] text-muted-foreground'>
        What the Log recorded, never that one choice caused another.
      </div>
    </Win>
  )
}
