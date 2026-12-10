import {
  ArrowRight,
  Check,
  FileText,
  Lightbulb,
  Lock,
  Pin,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  Users
} from 'lucide-react'
import { Button, ChromeFrame, cn } from '@vinaya/ui'
import type { LucideIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import s from './proposals.module.css'

/* The six shots the Proposals page shows: one proposal with its finding and evidence, the four kinds of change, the
   approve control with and without a login, the version a run keeps, the questions the Council starts from, and the
   path from any process through the Log to a proposal. Proposals is not built yet: every shot is a sketch of what the
   docs describe, and every figure in it is illustrative. */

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

/** A window's top bar: a mono label and whatever sits on its right. */
function Bar({ label, children }: { label: ReactNode; children?: ReactNode }) {
  return (
    <div className='flex items-center gap-3 border-b border-border px-4 py-3.5 font-mono lg:px-5'>
      <span className='min-w-0 text-xs tracking-[0.12em] text-muted-foreground lg:tracking-[0.16em]'>{label}</span>
      <span className='grow' />
      {children ? <span className='flex shrink-0'>{children}</span> : null}
    </div>
  )
}

/** The library's button inside a sketch: drawn, never pressable, and `inert`, so it takes no focus and no click. */
function SketchButton({ off, children }: { off?: boolean; children: ReactNode }) {
  return (
    <Button inert variant={off ? 'subtle' : 'default'} className='pointer-events-none'>
      {children}
    </Button>
  )
}

/* ---------- 1 · One proposal ---------- */

const EVIDENCE: [string, string][] = [
  ['Runs read', '24'],
  ['Late failure', '8 of 24'],
  ['Cost each time', '1 extra round'],
  ['First seen', '3 weeks ago'],
  ['Last seen', '2 days ago']
]

export function ProposalShot() {
  return (
    <Win className={s.zoomWide}>
      <Bar
        label={
          <>
            <span className='lg:hidden'>PLANNED EXAMPLE · AWAITING APPROVAL</span>
            <span className='max-lg:hidden'>EXAMPLE OF THE PLANNED WORKFLOW · PROPOSAL WAITING FOR APPROVAL</span>
          </>
        }
      >
        <span className='inline-flex items-center gap-2 rounded-sm border border-ring/40 bg-ring/10 px-2.5 py-1.5 text-xs text-ring'>
          <ShieldCheck aria-hidden className='size-3' />
          Gate
        </span>
      </Bar>
      <div className='grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]'>
        <div className='flex flex-col gap-5 border-b border-border px-4 py-5 lg:border-b-0 lg:border-r lg:px-7 lg:py-6'>
          <div className='flex flex-col gap-2'>
            <span className='font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>WHAT CHANGES</span>
            <span className='text-xl font-medium leading-tight lg:text-[26px]'>
              Run the documentation check before push
            </span>
          </div>
          <div className='grid grid-cols-1 gap-x-4 gap-y-1 rounded-md border border-border bg-background px-4 py-3.5 font-mono text-[13px] lg:grid-cols-[72px_1fr] lg:gap-y-2'>
            <span className='text-muted-foreground'>now</span>
            <span className='text-destructive line-through decoration-destructive/50'>
              documentation check · after push
            </span>
            <span className='text-muted-foreground max-lg:mt-2'>proposed</span>
            <span className='text-success'>documentation check · before push</span>
          </div>
          <div className='flex flex-col gap-2 max-lg:hidden'>
            <span className='font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>WHY</span>
            <span className='text-[15px] leading-normal'>
              The documentation check fails late in 8 of 24 review runs, and each late failure costs one extra round.
              Run it before push and the failure shows while the change is still local.
            </span>
          </div>
          <div className='flex flex-wrap items-center gap-3 pt-1'>
            <SketchButton>
              <UserCheck aria-hidden className='size-[13px]' />
              Approve
            </SketchButton>
            <span className='text-[12.5px] text-muted-foreground'>Nothing changes until a person approves.</span>
          </div>
        </div>
        <div className='flex flex-col gap-4 bg-background/40 px-4 py-5 lg:px-7 lg:py-6'>
          <div className='flex flex-col gap-2'>
            <span className='font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>FROM THE FINDING</span>
            <span className='flex items-start gap-2.5 rounded-md border border-warning/40 bg-warning/8 px-3.5 py-3 text-[14px] leading-snug'>
              <Lightbulb aria-hidden className={cn('mt-0.5 size-4 shrink-0', s.warnInk)} />
              The same check fails late, round after round
            </span>
          </div>
          <div className='flex flex-col gap-2'>
            <span className='font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>
              EVIDENCE · FROM THE LOG
            </span>
            <div className='flex flex-col'>
              {EVIDENCE.map(([label, value]) => (
                <div
                  key={label}
                  className='flex items-baseline justify-between gap-4 border-b border-border py-2 text-[13.5px] last:border-b-0'
                >
                  <span className='text-muted-foreground'>{label}</span>
                  <span className='font-mono'>{value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Win>
  )
}

/* ---------- 2 · Four kinds of change ---------- */

const KINDS: { icon: LucideIcon; kind: string; what: string }[] = [
  { icon: FileText, kind: 'Instructions', what: 'What an agent is told to do, and how.' },
  { icon: ShieldCheck, kind: 'Gates', what: 'Which checks run, and when they run.' },
  { icon: SlidersHorizontal, kind: 'Settings', what: 'The values a run starts with.' },
  { icon: Users, kind: 'Roles', what: 'Who takes part in the process.' }
]

export function KindsShot() {
  return (
    <Win className={cn(s.zoomHalf, 'mt-6')}>
      <Bar label='WHAT A PROPOSAL CAN CHANGE' />
      {KINDS.map(({ icon: Icon, kind, what }) => (
        <div
          key={kind}
          className='grid grid-cols-[36px_minmax(0,1fr)] items-center gap-3 border-b border-border px-4 py-3.5 last:border-b-0 lg:grid-cols-[40px_120px_minmax(0,1fr)] lg:px-5 lg:py-4'
        >
          <span className='flex size-9 items-center justify-center rounded-md border border-border bg-background text-ring'>
            <Icon aria-hidden className='size-4' />
          </span>
          <span className='flex min-w-0 flex-col gap-0.5 lg:contents'>
            <span className='text-[15px] font-medium lg:text-[16px]'>{kind}</span>
            <span className='text-[14px] leading-snug text-muted-foreground'>{what}</span>
          </span>
        </div>
      ))}
    </Win>
  )
}

/* ---------- 3 · A named person approves ---------- */

export function ApproveShot() {
  return (
    <div className={cn('mt-6 flex flex-col gap-4', s.zoomHalf)}>
      <Win>
        <Bar label='PLANNED EXAMPLE · SIGNED IN'>
          <span className='inline-flex items-center gap-2 text-xs text-success'>
            <span aria-hidden className='size-[7px] rounded-full bg-success' />a named person
          </span>
        </Bar>
        <div className='flex flex-col items-start gap-3 px-4 py-4 lg:flex-row lg:items-center lg:gap-4 lg:px-5'>
          <span className='min-w-0 grow text-[15px] lg:truncate'>Run the documentation check before push</span>
          <SketchButton>
            <UserCheck aria-hidden className='size-[13px]' />
            Approve
          </SketchButton>
        </div>
      </Win>
      <Win className='opacity-90'>
        <Bar label='PLANNED EXAMPLE · NO LOGIN SET UP'>
          <span className='inline-flex items-center gap-2 text-xs text-muted-foreground'>
            <Lock aria-hidden className='size-3' />
            read-only
          </span>
        </Bar>
        <div className='flex flex-col items-start gap-3 px-4 py-4 lg:flex-row lg:items-center lg:gap-4 lg:px-5'>
          <span className='min-w-0 grow text-[15px] text-muted-foreground lg:truncate'>
            Run the documentation check before push
          </span>
          <SketchButton off>
            <Lock aria-hidden className='size-[13px]' />
            Approve
          </SketchButton>
        </div>
      </Win>
    </div>
  )
}

/* ---------- 4 · A new version; running tasks keep theirs ---------- */

const RUNS: { name: string; version: string; state: string; pinned: boolean }[] = [
  { name: 'Retention policy', version: 'v7', state: 'round 2 · running', pinned: true },
  { name: 'Streaming parser', version: 'v7', state: 'round 1 · running', pinned: true },
  { name: 'Report export', version: 'v8', state: 'started after approval', pinned: false }
]

export function VersionShot() {
  return (
    <Win className={cn(s.zoomHalf, 'mt-6')}>
      <Bar label='PROCESS VERSIONS' />
      <div className='flex flex-wrap items-center gap-2 border-b border-border px-4 py-4 font-mono text-[13px] lg:flex-nowrap lg:gap-3 lg:px-5 lg:py-5'>
        <span className='rounded-md border border-border bg-background px-3 py-2 text-muted-foreground'>v7</span>
        <span aria-hidden className='hidden h-px w-6 bg-input lg:block' />
        <span className='inline-flex items-center gap-1.5 rounded-full border border-success/40 bg-success/10 px-3 py-1.5 text-xs text-success'>
          <Check aria-hidden className='size-3' />
          approved
        </span>
        <ArrowRight aria-hidden className='size-3.5 text-muted-foreground' />
        <span className='rounded-md border border-ring/50 bg-ring/10 px-3 py-2 text-ring'>v8</span>
        <span className='hidden grow lg:block' />
        <span className='basis-full text-xs text-muted-foreground lg:basis-auto'>new runs start here</span>
      </div>
      {RUNS.map((run) => (
        <div
          key={run.name}
          className='grid grid-cols-[minmax(0,1fr)_auto_40px] items-center gap-3 border-b border-border px-4 py-3.5 lg:grid-cols-[minmax(0,1fr)_auto_48px] lg:gap-4 lg:px-5 last:border-b-0'
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='truncate text-[15px]'>{run.name}</span>
            <span className='font-mono text-[11.5px] text-muted-foreground'>{run.state}</span>
          </span>
          {run.pinned ? (
            <span className='inline-flex items-center gap-1.5 font-mono text-[11.5px] text-muted-foreground'>
              <Pin aria-hidden className='size-3' />
              keeps
            </span>
          ) : (
            <span />
          )}
          <span
            className={cn(
              'rounded-sm border px-2 py-1 text-center font-mono text-xs',
              run.pinned ? 'border-border text-muted-foreground' : 'border-ring/50 text-ring'
            )}
          >
            {run.version}
          </span>
        </div>
      ))}
    </Win>
  )
}

/* ---------- 5 · The questions the Council starts from ---------- */

const QUESTIONS = [
  'How often do runs reach green, by model?',
  'How often do reviewers ask for changes?',
  'What does a unit of work cost?',
  'Where does the time go?',
  'Does the product catch anything?',
  'Which checks fail most often?',
  'Are checks deterministic?',
  'Which findings recur?',
  'Is the instruction version the problem?',
  'What change size converges?'
]

export function QuestionsShot() {
  return (
    <Win className={cn(s.zoomHalf, 'mt-6')}>
      <Bar label='WHAT THE RECORD ANSWERS' />
      <ol className='grid grid-cols-1 px-4 py-2 lg:px-5'>
        {QUESTIONS.map((question, i) => (
          <li
            key={question}
            className='grid grid-cols-[32px_minmax(0,1fr)] items-baseline gap-2 border-b border-border py-2.5 text-[14px] last:border-b-0'
          >
            <span className='font-mono text-xs text-ring'>{String(i + 1).padStart(2, '0')}</span>
            <span>{question}</span>
          </li>
        ))}
      </ol>
      <div className='border-t border-border bg-background/40 px-5 py-3 text-[13px] text-muted-foreground'>
        And one more: does stated confidence predict the review outcome?
      </div>
    </Win>
  )
}
