'use client'

import '../../_components/hero-canvas/hero-core.css'
import { Repeat } from 'lucide-react'
import { type ReactNode, type RefObject, useCallback, useRef, useState } from 'react'
import { BrandIcon, type Brand } from '@/process/components/BrandIcon'
import { Badge, Card, Heading, Text, cn, easeInOutQuad, progressBetween } from '@vinaya/ui'
import { NamedIcon } from '../../_components/icons'
import { LetterText } from '../../_components/hero-canvas/LetterText'
import { useReducedMotion } from '../../_components/landing/LandingInteractions'
import { surface } from '../../_components/PageHead'
import { BRAIN_PARTS } from '../../_components/site-pages'
import { useFitToPin, usePinnedFrames } from '../../vinaya-process/_components/use-pinned-progress'
import { LOG_SAMPLE } from './BrainHero'
import motion from './brain-hero.module.css'

/* "How it learns", under the Brain page's hero: three full screens on one pinned horizontal track, built the way the
   harness page's Life cycle is (TwoWorlds in ProcessLanding.tsx, on usePinnedFrames): any workflow, the Log it writes,
   and the Brain that reads it. The camera holds on each screen and slides to the next between holds. Each screen's
   title and line come in letter by letter (LetterText) every time the camera arrives on it, and a small Brain mark
   stays at the top left the whole way. Under reduced motion nothing is pinned or moves: the three screens stand one
   under the other, their words already there. */

/** One step of a workflow, with the brand that does it where the step is a tool of its own. */
interface Step {
  name: string
  brand?: Brand
}

/** A run of steps; `loop` when the workflow really repeats them until they pass, with the loop's name if it has one. */
interface StepGroup {
  steps: readonly Step[]
  loop?: boolean
  label?: string
}

/** A workflow's mark: a registry icon, a brand from BrandIcon, or, where no vector mark is published, its initial. */
type Mark = { icon: string } | { brand: Brand } | { initial: string }

interface Workflow {
  name: string
  mark: Mark
  note?: string
  plan: readonly StepGroup[]
  build: readonly StepGroup[]
}

const steps = (...names: string[]): readonly Step[] => names.map((name) => ({ name }))

const VINAYA: Workflow = {
  name: 'Vinaya harness',
  mark: { icon: 'vinaya-harness' },
  note: 'writes the Log itself',
  plan: [{ loop: true, label: 'plan loop', steps: steps('Planner', 'Reviewer') }],
  build: [{ loop: true, label: 'dev loop', steps: steps('Developer', 'Code review', 'Security') }]
}

/* Superpowers and OpenSpec publish raster marks only, and GSD's published mark is set in type and Compound
   Engineering's is a traced image, neither a path that fits 24 × 24: those four show their initial. */
const INTEGRATIONS: readonly Workflow[] = [
  {
    name: 'Superpowers',
    mark: { initial: 'S' },
    plan: [{ steps: steps('Brainstorm', 'Write plan', 'Your review') }],
    build: [{ loop: true, steps: steps('Implementer', 'Task reviewer') }, { steps: steps('Final review') }]
  },
  {
    name: 'Spec Kit',
    mark: { brand: 'github' },
    plan: [{ steps: steps('Specify', 'Plan', 'Tasks') }],
    build: [{ loop: true, steps: steps('Implement', 'Converge') }]
  },
  {
    name: 'OpenSpec',
    mark: { initial: 'O' },
    plan: [{ steps: steps('Propose') }],
    build: [{ steps: steps('Apply', 'Verify (optional)', 'Archive') }]
  },
  {
    name: 'GSD',
    mark: { initial: 'G' },
    plan: [{ steps: steps('Discuss') }, { loop: true, label: 'plan loop', steps: steps('Planner', 'Plan checker') }],
    build: [{ steps: steps('Execute', 'Verify', 'Ship') }]
  },
  {
    name: 'BMad Method',
    mark: { brand: 'bmad' },
    plan: [{ steps: steps('Spec', 'Architecture', 'Stories') }],
    build: [{ loop: true, steps: steps('Build', 'Review') }, { steps: steps('You verify') }]
  },
  {
    name: 'Compound Engineering',
    mark: { initial: 'C' },
    plan: [{ steps: steps('Brainstorm', 'Plan', 'Doc review') }],
    build: [{ steps: steps('Work', 'Code review', 'Compound') }]
  },
  {
    name: 'Your own mix',
    mark: { icon: 'own-loop' },
    plan: [{ steps: [{ name: 'Spec Kit', brand: 'github' }] }],
    build: [
      {
        steps: [
          { name: 'Copilot agent', brand: 'copilot' },
          { name: 'CodeRabbit', brand: 'coderabbit' },
          { name: 'Greptile', brand: 'greptile' }
        ]
      }
    ]
  }
]

const SCREENS = [
  { title: 'Any workflow', line: 'Plan, code, review: the Vinaya harness, or your own tools.' },
  { title: 'Vinaya Log', line: 'Every plan, review, check and stop, written as it happens.' },
  {
    title: 'Vinaya Brain',
    line: 'Keeps the Log. Every answer says how much data it used and what is unknown.',
    more: 'A fix you approve ships as a new workflow version. The next runs show whether it helped.'
  }
] as const

function WorkflowMark({ mark }: { mark: Mark }) {
  if ('icon' in mark) return <NamedIcon name={mark.icon} size='row' />
  if ('brand' in mark) return <BrandIcon brand={mark.brand} className='size-5 text-foreground' />
  return (
    <span
      aria-hidden='true'
      className='flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted font-mono text-xs text-foreground'
    >
      {mark.initial}
    </span>
  )
}

function StepChip({ step }: { step: Step }) {
  return (
    <span className='inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 py-0.5 text-card-foreground'>
      {step.brand && <BrandIcon brand={step.brand} className='size-3.5 text-foreground' />}
      <Text as='span' size='xs'>
        {step.name}
      </Text>
    </span>
  )
}

/** A run of steps; a loop is framed, with the loop icon and its name, and only a loop is. */
function Group({ group }: { group: StepGroup }) {
  const chips = group.steps.map((step) => <StepChip key={step.name} step={step} />)
  if (!group.loop) return <>{chips}</>
  return (
    <span className='inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-ring/50 bg-ring/5 px-1.5 py-1'>
      <span className='flex items-center gap-1 px-0.5 text-ring'>
        <Repeat className='size-3.5' strokeWidth={1.75} aria-label='loop' />
        {group.label && (
          <Text as='span' size='xs' family='mono' tone='muted'>
            {group.label}
          </Text>
        )}
      </span>
      {chips}
    </span>
  )
}

function Groups({ groups }: { groups: readonly StepGroup[] }) {
  return (
    <div className='flex flex-wrap items-center gap-1.5'>
      {groups.map((group) => (
        <Group key={group.steps.map((step) => step.name).join('/')} group={group} />
      ))}
    </div>
  )
}

const ROW = 'grid grid-cols-[10.5rem_minmax(0,1fr)_minmax(0,1.15fr)_2.5rem] items-center gap-x-4'

/** One workflow's row: its mark and name, its plan steps, its code-and-review steps, and its line to the Log. */
function WorkflowRow({ workflow }: { workflow: Workflow }) {
  return (
    <li className={cn(ROW, 'border-b border-border/60 py-2')}>
      <span className='flex min-w-0 items-center gap-2.5'>
        <span className='flex size-6 shrink-0 items-center justify-center'>
          <WorkflowMark mark={workflow.mark} />
        </span>
        <span className='flex min-w-0 flex-col'>
          <Text as='span' size='sm'>
            {workflow.name}
          </Text>
          {workflow.note && (
            <Text as='span' size='xs' tone='muted'>
              {workflow.note}
            </Text>
          )}
        </span>
      </span>
      <Groups groups={workflow.plan} />
      <Groups groups={workflow.build} />
      {/* the row's line into the Log, which stands as one bar beside the table */}
      <span aria-hidden='true' className='flex items-center'>
        <span className='h-px flex-1 bg-border' />
        <span className='size-1.5 rounded-full bg-ring' />
      </span>
    </li>
  )
}

function WorkflowTable() {
  return (
    <div className='flex w-full max-w-6xl flex-col gap-4'>
      <div className='flex items-stretch'>
        <div className='min-w-0 flex-1'>
          <div className={cn(ROW, 'border-b border-border pb-2')}>
            {['Workflow', 'Plan', 'Code and review', ''].map((head) => (
              <Text key={head || 'log'} as='span' variant='eyebrow' size='xs' tone='muted'>
                {head}
              </Text>
            ))}
          </div>
          <ul className='flex flex-col'>
            <WorkflowRow workflow={VINAYA} />
            <li className='pt-4 pb-1'>
              <Text as='span' variant='eyebrow' size='xs' tone='muted'>
                Example integrations
              </Text>
            </li>
            {INTEGRATIONS.map((workflow) => (
              <WorkflowRow key={workflow.name} workflow={workflow} />
            ))}
          </ul>
        </div>
        {/* the Log every row's line runs into */}
        <div className='flex w-12 shrink-0 flex-col items-center justify-center gap-2 rounded-xl border border-ring/50 bg-ring/5 py-4'>
          <NamedIcon name='log' size='row' />
          <Text as='span' variant='eyebrow' size='xs' className='[writing-mode:vertical-rl]'>
            Vinaya Log
          </Text>
        </div>
      </div>
      <Text size='sm' tone='muted'>
        Vinaya records its own runs. Other workflows can send events through the Log SDK, using extensions, command
        wrappers or GitHub webhooks.
      </Text>
    </div>
  )
}

/** The Log's lines as the hero writes them, scrolling up. */
function LogFeed() {
  return (
    <Card variant='terminal' className='flex w-full max-w-xl flex-col gap-3 p-5'>
      <div className='flex items-center justify-between gap-3'>
        <Text as='span' variant='eyebrow' tone='muted' className='flex items-center gap-2'>
          <NamedIcon name='log' size='row' />
          Vinaya Log
        </Text>
        <Badge variant='status' tone='success' size='xs'>
          Live
        </Badge>
      </div>
      <div aria-hidden='true' className={motion.feed}>
        <ul className={cn(motion.feedLines, 'flex flex-col')}>
          {[0, 1].flatMap((copy) =>
            LOG_SAMPLE.map(([time, line]) => (
              <li key={`${copy}-${time}-${line}`} className='flex gap-3 py-1'>
                <Text as='span' size='xs' family='mono' tone='muted'>
                  {time}
                </Text>
                <Text as='span' size='xs' family='mono'>
                  {line}
                </Text>
              </li>
            ))
          )}
        </ul>
      </div>
    </Card>
  )
}

/** The Brain's four parts, centred. */
function BrainParts() {
  return (
    <ul className='flex w-full max-w-md flex-col gap-2'>
      {BRAIN_PARTS.map((part) => (
        <li
          key={part.id}
          className={cn(
            motion.part,
            'grid grid-cols-[1.75rem_4.5rem_minmax(0,1fr)_auto] items-center gap-2.5 rounded-xl border border-border/60 bg-card/90 px-3 py-2.5'
          )}
        >
          <NamedIcon name={part.id} size='row' />
          <Text as='span' size='xs' family='mono' tone='muted'>
            {part.verb}
          </Text>
          <Text as='span' size='sm'>
            {part.name}
          </Text>
          <Badge variant={part.built ? 'status' : 'label'} tone={part.built ? 'success' : undefined} size='xs'>
            {part.built ? 'Built' : 'Defined'}
          </Badge>
        </li>
      ))}
    </ul>
  )
}

const BODIES: readonly ReactNode[] = [<WorkflowTable key='table' />, <LogFeed key='log' />, <BrainParts key='brain' />]

/** The mark that stays at the top left the whole way through. */
function BrainMark() {
  return (
    <span className='flex items-center gap-2'>
      <NamedIcon name='vinaya-brain' size='row' />
      <Text as='span' size='xs' tone='muted'>
        <Text as='span' size='xs' className='text-foreground'>
          Vinaya Brain
        </Text>
        <span aria-hidden='true' className='px-1.5'>
          |
        </span>
        {'Any workflow in. Vinaya Log. Answers out.'}
      </Text>
    </span>
  )
}

/** One screen: its title on top, centred, its line under it, and its body centred in the room left. */
function Screen({
  index,
  screenRef,
  bodyRef,
  pinned
}: {
  index: number
  screenRef?: RefObject<HTMLDivElement | null>
  bodyRef?: RefObject<HTMLDivElement | null>
  pinned: boolean
}) {
  const screen = SCREENS[index]
  if (!screen) return null
  return (
    <div
      ref={screenRef}
      data-play={pinned ? undefined : ''}
      className={cn('flex flex-col items-center px-6 sm:px-10', pinned ? 'h-full w-1/3 pt-16 pb-6' : 'py-16')}
    >
      <div className='flex max-w-3xl flex-col items-center gap-3 text-center'>
        <Heading level={3} weight='normal' variant='page'>
          <LetterText text={screen.title} mode='flicker' />
        </Heading>
        <Text variant='lead' tone='muted'>
          <LetterText text={screen.line} mode='type' delay={0.5} />
        </Text>
        {'more' in screen && (
          <Text size='sm' tone='muted'>
            <LetterText text={screen.more} mode='type' delay={0.5 + screen.line.length * 0.016} />
          </Text>
        )}
      </div>
      <div className={cn('flex w-full justify-center', pinned ? 'relative min-h-0 flex-1 items-center' : 'pt-10')}>
        <div ref={bodyRef} className='flex w-full justify-center'>
          {BODIES[index]}
        </div>
      </div>
    </div>
  )
}

/* The camera's path through the pin's progress: a hold on each screen, and a slide between two holds. */
const SLIDES = [
  [0.22, 0.38],
  [0.62, 0.78]
] as const

/** The section's id on the Brain page. */
const HOW_IT_LEARNS_ID = 'how-it-learns'

export function HowItLearns({ shade }: { shade: boolean | number }) {
  const ref = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const screen0 = useRef<HTMLDivElement>(null)
  const screen1 = useRef<HTMLDivElement>(null)
  const screen2 = useRef<HTMLDivElement>(null)
  const body0 = useRef<HTMLDivElement>(null)
  const body1 = useRef<HTMLDivElement>(null)
  const body2 = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  const [active, setActive] = useState(0)
  useFitToPin(body0, !reduced)
  useFitToPin(body1, !reduced)
  useFitToPin(body2, !reduced)

  // Every frame of scroll, without a React render: the camera, and each screen's play trigger. A screen is marked to
  // play when the camera arrives on it with the section on screen, and unmarked once the camera has left it, so its
  // words play again on its next arrival.
  const frame = useCallback((p: number) => {
    const at = SLIDES.reduce((sum, [from, to]) => sum + easeInOutQuad(progressBetween(p, from, to)), 0)
    if (track.current) track.current.style.transform = `translateX(${(-at * 100) / 3}%)`
    const section = ref.current?.getBoundingClientRect()
    const inView = !!section && section.top < window.innerHeight * 0.6 && section.bottom > window.innerHeight * 0.4
    ;[screen0, screen1, screen2].forEach((screen, i) => {
      const element = screen.current
      if (!element) return
      const distance = Math.abs(at - i)
      if (inView && distance < 0.05) element.dataset.play = ''
      else if (!inView || distance > 0.5) delete element.dataset.play
    })
    const nearest = Math.round(at)
    setActive((previous) => (previous === nearest ? previous : nearest))
  }, [])
  usePinnedFrames(ref, frame, !reduced)

  if (reduced) {
    return (
      <section
        id={HOW_IT_LEARNS_ID}
        aria-labelledby='how-it-learns-title'
        className={cn('scroll-mt-14', surface(shade))}
      >
        <div className='flex flex-col gap-2 px-6 pt-8 sm:px-10'>
          <BrainMark />
          <Heading id='how-it-learns-title' level={2} className='sr-only'>
            How it learns
          </Heading>
        </div>
        {SCREENS.map((screen, i) => (
          <Screen key={screen.title} index={i} pinned={false} />
        ))}
      </section>
    )
  }

  return (
    <section
      ref={ref}
      id={HOW_IT_LEARNS_ID}
      aria-labelledby='how-it-learns-title'
      className={cn('relative scroll-mt-14', surface(shade))}
    >
      <div className='relative h-[400vh]'>
        <div className='sticky top-0 isolate h-[calc(100dvh-3.5rem)] overflow-hidden'>
          <div className='absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-4 px-6 pt-5 sm:px-10'>
            <BrainMark />
            <span className='flex items-center gap-3'>
              <Heading id='how-it-learns-title' level={2} size='sm' weight='normal'>
                <Text as='span' variant='eyebrow' size='xs' tone='muted'>
                  How it learns
                </Text>
              </Heading>
              <span aria-hidden='true' className='flex gap-1.5'>
                {SCREENS.map((screen, i) => (
                  <span
                    key={screen.title}
                    className={cn(
                      'size-1.5 rounded-full transition-colors duration-300 motion-reduce:transition-none',
                      i === active ? 'bg-ring' : 'bg-border'
                    )}
                  />
                ))}
              </span>
            </span>
          </div>
          <div ref={track} className='flex h-full w-[300%]'>
            <Screen index={0} screenRef={screen0} bodyRef={body0} pinned />
            <Screen index={1} screenRef={screen1} bodyRef={body1} pinned />
            <Screen index={2} screenRef={screen2} bodyRef={body2} pinned />
          </div>
        </div>
      </div>
    </section>
  )
}
