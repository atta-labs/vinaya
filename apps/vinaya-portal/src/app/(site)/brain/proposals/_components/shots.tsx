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
import { Button, ChromeFrame, Text, cn } from '@vinaya/ui'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import s from './proposals.module.css'

/* The six shots the Proposals page shows: one proposal with its finding and evidence, the four kinds of change, the
   approve control with and without a login, the version a run keeps, the questions the Council starts from, and the
   path from any process through the Log to a proposal. Proposals is not built yet: every shot is a sketch of what the
   docs describe, and every figure in it is illustrative. */

/** A window's top bar: a mono label and whatever sits on its right. */
function Bar({ label, children }: { label: ReactNode; children?: ReactNode }) {
  return (
    <ChromeFrame variant='bar' className='gap-3 px-4 py-3.5 lg:px-5'>
      <Text as='span' variant='eyebrow' tone='muted' className='min-w-0'>
        {label}
      </Text>
      <span className='grow' />
      {children ? <span className='flex shrink-0'>{children}</span> : null}
    </ChromeFrame>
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
    <ChromeFrame variant='window' className={s.zoomWide}>
      <Bar
        label={
          <>
            <span className='lg:hidden'>PLANNED EXAMPLE · AWAITING APPROVAL</span>
            <span className='max-lg:hidden'>EXAMPLE OF THE PLANNED WORKFLOW · PROPOSAL WAITING FOR APPROVAL</span>
          </>
        }
      >
        <span className='inline-flex rounded-sm border border-ring/40 bg-ring/10 px-2.5 py-1.5'>
          <Text as='span' size='xs' family='mono' tone='accent' className='inline-flex items-center gap-2'>
            <ShieldCheck aria-hidden className='size-3' />
            Gate
          </Text>
        </span>
      </Bar>
      <div className='grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]'>
        <div className='flex flex-col gap-5 border-b border-border px-4 py-5 lg:border-b-0 lg:border-r lg:px-7 lg:py-6'>
          <div className='flex flex-col gap-2'>
            <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
              WHAT CHANGES
            </Text>
            <Text as='span' variant='title' size='xl' weight='medium' className='lg:text-2xl'>
              Run the documentation check before push
            </Text>
          </div>
          <div className='grid grid-cols-1 gap-x-4 gap-y-1 rounded-md border border-border bg-background px-4 py-3.5 lg:grid-cols-[72px_1fr] lg:gap-y-2'>
            <Text as='span' size='xs' family='mono' tone='muted'>
              now
            </Text>
            <Text as='span' size='xs' family='mono' tone='destructive'>
              <del className='decoration-destructive/50'>documentation check · after push</del>
            </Text>
            <Text as='span' size='xs' family='mono' tone='muted' className='max-lg:mt-2'>
              proposed
            </Text>
            <Text as='span' size='xs' family='mono' tone='success'>
              documentation check · before push
            </Text>
          </div>
          <div className='flex flex-col gap-2 max-lg:hidden'>
            <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
              WHY
            </Text>
            <Text as='span' size='sm' leading='normal'>
              The documentation check fails late in 8 of 24 review runs, and each late failure costs one extra round.
              Run it before push and the failure shows while the change is still local.
            </Text>
          </div>
          <div className='flex flex-wrap items-center gap-3 pt-1'>
            <SketchButton>
              <UserCheck aria-hidden className='size-[13px]' />
              Approve
            </SketchButton>
            <Text as='span' size='xs' tone='muted'>
              Nothing changes until a person approves.
            </Text>
          </div>
        </div>
        <div className='flex flex-col gap-4 bg-background/40 px-4 py-5 lg:px-7 lg:py-6'>
          <div className='flex flex-col gap-2'>
            <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
              FROM THE FINDING
            </Text>
            <span className='flex items-start gap-2.5 rounded-md border border-warning/40 bg-warning/8 px-3.5 py-3'>
              <Lightbulb aria-hidden className={cn('mt-0.5 size-4 shrink-0', s.warnInk)} />
              <Text as='span' size='sm' leading='snug'>
                The same check fails late, round after round
              </Text>
            </span>
          </div>
          <div className='flex flex-col gap-2'>
            <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
              EVIDENCE · FROM THE LOG
            </Text>
            <div className='flex flex-col'>
              {EVIDENCE.map(([label, value]) => (
                <div
                  key={label}
                  className='flex items-baseline justify-between gap-4 border-b border-border py-2 last:border-b-0'
                >
                  <Text as='span' size='sm' tone='muted'>
                    {label}
                  </Text>
                  <Text as='span' size='sm' family='mono'>
                    {value}
                  </Text>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </ChromeFrame>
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
    <ChromeFrame variant='window' className={cn(s.zoomHalf, 'mt-6')}>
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
            <Text as='span' size='md' weight='medium'>
              {kind}
            </Text>
            <Text as='span' size='sm' leading='snug' tone='muted'>
              {what}
            </Text>
          </span>
        </div>
      ))}
    </ChromeFrame>
  )
}

/* ---------- 3 · A named person approves ---------- */

export function ApproveShot() {
  return (
    <div className={cn('mt-6 flex flex-col gap-4', s.zoomHalf)}>
      <ChromeFrame variant='window'>
        <Bar label='PLANNED EXAMPLE · SIGNED IN'>
          <Text as='span' size='xs' family='mono' tone='success' className='inline-flex items-center gap-2'>
            <span aria-hidden className='size-[7px] rounded-full bg-success' />a named person
          </Text>
        </Bar>
        <div className='flex flex-col items-start gap-3 px-4 py-4 lg:flex-row lg:items-center lg:gap-4 lg:px-5'>
          <Text as='span' size='sm' className='min-w-0 grow lg:truncate'>
            Run the documentation check before push
          </Text>
          <SketchButton>
            <UserCheck aria-hidden className='size-[13px]' />
            Approve
          </SketchButton>
        </div>
      </ChromeFrame>
      <ChromeFrame variant='window' className='opacity-90'>
        <Bar label='PLANNED EXAMPLE · NO LOGIN SET UP'>
          <Text as='span' size='xs' family='mono' tone='muted' className='inline-flex items-center gap-2'>
            <Lock aria-hidden className='size-3' />
            read-only
          </Text>
        </Bar>
        <div className='flex flex-col items-start gap-3 px-4 py-4 lg:flex-row lg:items-center lg:gap-4 lg:px-5'>
          <Text as='span' size='sm' tone='muted' className='min-w-0 grow lg:truncate'>
            Run the documentation check before push
          </Text>
          <SketchButton off>
            <Lock aria-hidden className='size-[13px]' />
            Approve
          </SketchButton>
        </div>
      </ChromeFrame>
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
    <ChromeFrame variant='window' className={cn(s.zoomHalf, 'mt-6')}>
      <Bar label='PROCESS VERSIONS' />
      <div className='flex flex-wrap items-center gap-2 border-b border-border px-4 py-4 lg:flex-nowrap lg:gap-3 lg:px-5 lg:py-5'>
        <span className='rounded-md border border-border bg-background px-3 py-2'>
          <Text as='span' size='xs' family='mono' tone='muted'>
            v7
          </Text>
        </span>
        <span aria-hidden className='hidden h-px w-6 bg-input lg:block' />
        <span className='inline-flex rounded-full border border-success/40 bg-success/10 px-3 py-1.5'>
          <Text as='span' size='xs' family='mono' tone='success' className='inline-flex items-center gap-1.5'>
            <Check aria-hidden className='size-3' />
            approved
          </Text>
        </span>
        <ArrowRight aria-hidden className='size-3.5 text-muted-foreground' />
        <span className='rounded-md border border-ring/50 bg-ring/10 px-3 py-2'>
          <Text as='span' size='xs' family='mono' tone='accent'>
            v8
          </Text>
        </span>
        <span className='hidden grow lg:block' />
        <Text as='span' size='xs' family='mono' tone='muted' className='basis-full lg:basis-auto'>
          new runs start here
        </Text>
      </div>
      {RUNS.map((run) => (
        <div
          key={run.name}
          className='grid grid-cols-[minmax(0,1fr)_auto_40px] items-center gap-3 border-b border-border px-4 py-3.5 lg:grid-cols-[minmax(0,1fr)_auto_48px] lg:gap-4 lg:px-5 last:border-b-0'
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <Text as='span' size='sm' className='truncate'>
              {run.name}
            </Text>
            <Text as='span' size='2xs' family='mono' tone='muted'>
              {run.state}
            </Text>
          </span>
          {run.pinned ? (
            <Text as='span' size='2xs' family='mono' tone='muted' className='inline-flex items-center gap-1.5'>
              <Pin aria-hidden className='size-3' />
              keeps
            </Text>
          ) : (
            <span />
          )}
          <span
            className={cn(
              'flex justify-center rounded-sm border px-2 py-1',
              run.pinned ? 'border-border' : 'border-ring/50'
            )}
          >
            <Text as='span' size='xs' family='mono' tone={run.pinned ? 'muted' : 'accent'}>
              {run.version}
            </Text>
          </span>
        </div>
      ))}
    </ChromeFrame>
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
    <ChromeFrame variant='window' className={cn(s.zoomHalf, 'mt-6')}>
      <Bar label='WHAT THE RECORD ANSWERS' />
      <ol className='grid grid-cols-1 px-4 py-2 lg:px-5'>
        {QUESTIONS.map((question, i) => (
          <li
            key={question}
            className='grid grid-cols-[32px_minmax(0,1fr)] items-baseline gap-2 border-b border-border py-2.5 last:border-b-0'
          >
            <Text as='span' size='xs' family='mono' tone='accent'>
              {String(i + 1).padStart(2, '0')}
            </Text>
            <Text as='span' size='sm'>
              {question}
            </Text>
          </li>
        ))}
      </ol>
      <div className='border-t border-border bg-background/40 px-5 py-3'>
        <Text size='xs' tone='muted'>
          And one more: does stated confidence predict the review outcome?
        </Text>
      </div>
    </ChromeFrame>
  )
}
