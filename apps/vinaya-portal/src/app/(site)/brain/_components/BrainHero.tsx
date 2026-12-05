import type { ReactNode } from 'react'
import { Badge, Button, Card, Heading, NextLink, Text, cn } from '@vinaya/ui'
import { BrandIcon } from '@/process/components/BrandIcon'
import { NamedIcon } from '../../_components/icons'
import { band } from '../../_components/PageHead'
import { BRAIN_PARTS, brainPartHref } from '../../_components/site-pages'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import motion from './brain-hero.module.css'
import { NeuronBackground } from './NeuronBackground'

/* The Brain page's opening screen: what the Brain is in one line, the two ways in, what is built today, and the
   figure of how it connects: your loops write the Log, the Brain reads it, and a fix you approve goes back to the
   loops. Behind it, neurons fire faintly (NeuronBackground). The figure's motion is its stylesheet's alone, so it
   stops for reduced motion with nothing to run. */

/** One step of a loop: its icon, the step's word in a fixed column, and who does it. */
interface LoopStep {
  icon: ReactNode
  step: string
  name: string
}

const VINAYA_LOOP: readonly LoopStep[] = [
  { icon: <NamedIcon name='planner' size='sidebar' />, step: 'plan', name: 'Planner' },
  { icon: <NamedIcon name='developer' size='sidebar' />, step: 'code', name: 'Developer' },
  { icon: <NamedIcon name='reviewer' size='sidebar' />, step: 'review', name: 'Code review' },
  { icon: <NamedIcon name='security-reviewer' size='sidebar' />, step: 'review', name: 'Security' }
]

const OWN_LOOP: readonly LoopStep[] = [
  { icon: <BrandIcon brand='github' className='text-foreground' />, step: 'plan', name: 'Spec Kit' },
  { icon: <BrandIcon brand='copilot' className='text-foreground' />, step: 'code', name: 'Copilot' },
  { icon: <BrandIcon brand='coderabbit' className='text-ring' />, step: 'review', name: 'CodeRabbit' },
  { icon: <BrandIcon brand='greptile' className='text-success' />, step: 'review', name: 'Greptile' }
]

/** Sample lines of the Log as a run writes them (also the Log's screen in HowItLearns.tsx). */
export const LOG_SAMPLE = [
  ['11:02', 'plan reviewed · round 1 · approved'],
  ['11:03', 'task #418 started · Developer'],
  ['11:05', 'check vinaya-check · passed'],
  ['11:06', 'review · Code review · approved'],
  ['11:06', 'review · Security · approved'],
  ['11:07', 'pull request #893 opened'],
  ['11:09', 'stop · waits on a person'],
  ['11:10', 'ruling recorded · resumed'],
  ['11:12', 'round 2 · Developer'],
  ['11:14', 'pull request #893 merged']
] as const

/** A column's head: its number and name, with an icon or a mark where it has one. */
function ColumnHead({ children, side }: { children: ReactNode; side?: ReactNode }) {
  return (
    <div className='flex items-center justify-between gap-3'>
      <Text as='span' variant='eyebrow' tone='muted' className='flex items-center gap-2'>
        {children}
      </Text>
      {side}
    </div>
  )
}

function LoopCard({
  icon,
  title,
  subtitle,
  steps,
  note
}: {
  icon: string
  title: string
  subtitle: string
  steps: readonly LoopStep[]
  note?: string
}) {
  return (
    <Card variant='flat' className='flex flex-col gap-3 bg-card/90 p-4'>
      <div className='flex items-center gap-2.5'>
        <NamedIcon name={icon} size='row' />
        <span className='flex flex-col'>
          <Text as='span' size='md' tracking='tight'>
            {title}
          </Text>
          <Text as='span' size='xs' tone='muted'>
            {subtitle}
          </Text>
        </span>
      </div>
      <ul className='flex flex-col gap-1.5'>
        {steps.map((step) => (
          <li key={step.name} className='grid grid-cols-[1rem_3.75rem_minmax(0,1fr)] items-center gap-2.5'>
            <span className='flex size-4 items-center justify-center'>{step.icon}</span>
            <Text as='span' size='xs' family='mono' tone='muted'>
              {step.step}
            </Text>
            <Text as='span' size='sm'>
              {step.name}
            </Text>
          </li>
        ))}
      </ul>
      {note && (
        <Text size='xs' tone='muted'>
          {note}
        </Text>
      )}
    </Card>
  )
}

/** A wire between two columns, with dots running along it toward the next. */
function Wire() {
  return (
    <div aria-hidden='true' className='flex justify-center lg:items-center'>
      <div className={motion.wire}>
        <span className={motion.dot} />
        <span className={cn(motion.dot, motion.later)} />
      </div>
    </div>
  )
}

function Figure() {
  return (
    <div className='flex flex-col gap-6'>
      <div className='grid items-stretch gap-3 lg:grid-cols-[minmax(0,1.1fr)_3rem_minmax(0,1fr)_3rem_minmax(0,1fr)] lg:gap-0'>
        {/* 1 · your loops */}
        <div className='flex flex-col gap-3'>
          <ColumnHead>1 · Your loops</ColumnHead>
          <LoopCard icon='loop' title='Vinaya loop' subtitle='writes the Log itself' steps={VINAYA_LOOP} />
          <LoopCard
            icon='own-loop'
            title='Your own loop'
            subtitle='for example'
            steps={OWN_LOOP}
            note='A few Log SDK calls around each step.'
          />
          <Text size='xs' tone='muted'>
            Anything you wrap around your agents.
          </Text>
        </div>

        <Wire />

        {/* 2 · the Log */}
        <div className='flex flex-col gap-3'>
          <ColumnHead
            side={
              <Badge variant='status' tone='success' size='xs'>
                Live
              </Badge>
            }
          >
            2 · The Log
          </ColumnHead>
          <Card variant='terminal' className='flex flex-col gap-3 p-4'>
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
          <Text size='xs' tone='muted'>
            Every plan, review, check and stop, written as it happens.
          </Text>
        </div>

        <Wire />

        {/* 3 · Vinaya Brain */}
        <div className='flex flex-col gap-3'>
          <ColumnHead>
            <NamedIcon name='vinaya-brain' size='row' />3 · Vinaya Brain
          </ColumnHead>
          <ul className='flex flex-col gap-2'>
            {BRAIN_PARTS.map((part) => (
              <li key={part.id} className={cn(motion.part, 'rounded-xl border border-border/60 bg-card/90')}>
                <NextLink
                  href={brainPartHref(part)}
                  variant='unstyled'
                  className='grid grid-cols-[1.75rem_4rem_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-2.5'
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
                </NextLink>
              </li>
            ))}
          </ul>
          <Text size='xs' tone='muted'>
            Keeps the Log. Every answer says how much data it used and what is unknown.
          </Text>
        </div>
      </div>

      {/* the way back: from the Brain to the loops */}
      <div className='flex flex-col gap-2'>
        <div aria-hidden='true' className={motion.back}>
          <span className={motion.backDot} />
        </div>
        <Text size='sm' tone='muted' className='flex items-center gap-2'>
          <span aria-hidden='true'>←</span>A fix you approve ships as a new workflow version. The next runs show whether
          it helped.
        </Text>
      </div>
    </div>
  )
}

export function BrainHero({ shade }: { shade: boolean | number }) {
  return (
    <section aria-labelledby='brain-hero-title' className={cn(band(shade, { top: true }), 'relative overflow-hidden')}>
      <NeuronBackground />
      <div className={cn(WRAP, 'relative z-10 flex flex-col gap-12 pt-10 pb-6')}>
        <div className='flex max-w-4xl flex-col items-start gap-5'>
          <Text as='span' variant='eyebrow' tone='muted' className='flex items-center gap-2'>
            Vinaya Brain
          </Text>
          <Heading id='brain-hero-title' level={1} weight='normal' variant='display'>
            Your harness, learning from every run.
          </Heading>
          <Text variant='lead' tone='muted' className='max-w-3xl'>
            Connect your workflow's Log to Vinaya Brain. It shows every run live, measures what the work costs, finds
            what keeps costing you, and proposes the fix.
          </Text>
          <div className='flex flex-wrap gap-3 pt-1'>
            <Button asChild size='lg'>
              <NextLink href='#where-it-runs' variant='unstyled'>
                Install
              </NextLink>
            </Button>
            <Button asChild size='lg' variant='outline'>
              <NextLink href='#mission-control' variant='unstyled'>
                See Mission Control
              </NextLink>
            </Button>
          </div>
          <Text size='sm' tone='muted'>
            Built today: Mission Control, as a local app on one machine. Defined, not built yet: Statistics, Findings,
            Proposals and the Brain on a team server.
          </Text>
        </div>
        <Figure />
      </div>
    </section>
  )
}
