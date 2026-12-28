'use client'

import type { ReactNode } from 'react'
import { cn } from '@vinaya/ui'
import { DiagramCard, DiagramContainer } from './DiagramCard'
import { Linked } from './links'
import { bands, type DiagramNode, type Drawn, nodes, shows } from './nodes'

/**
 * The diagram's chunks. One component per stage; each takes what is drawn and
 * renders its own cards of it. `ProcessDiagram` composes them.
 */
type StageProps = { drawn: Drawn }

/** Whether any of these nodes is drawn: a row or column with none is left out whole. */
const anyShown = (ids: string[], drawn: Drawn) => ids.some((id) => shows(nodes[id] as DiagramNode, drawn))

/** A row of cards: the whole diagram's fixed columns, or, when only one flow's part is drawn, equal columns for
 * whatever cards remain, so the row closes up instead of leaving holes. */
const row = (drawn: Drawn, columns: string) => (drawn === 'all' ? columns : 'grid-flow-col auto-cols-fr')

const Card = ({
  id,
  drawn,
  className,
  children
}: StageProps & { id: string; className?: string; children?: ReactNode }) => {
  const n = nodes[id] as DiagramNode
  if (!shows(n, drawn)) return null
  return (
    <DiagramCard node={n} className={className}>
      {children}
    </DiagramCard>
  )
}

/** The frame of a stage: its label on top, its cards in it. */
function StageGroup({
  band,
  className,
  children
}: {
  band: keyof typeof bands
  className?: string
  children: ReactNode
}) {
  return (
    <Linked id={band}>
      <DiagramContainer title={bands[band].label} data-node={band} className={className}>
        {children}
      </DiagramContainer>
    </Linked>
  )
}

/** Where the need comes from: Linear, Jira, or the engineer. */
function UpstreamCards(p: StageProps) {
  return (
    <div className={cn('grid gap-3', row(p.drawn, 'grid-cols-12'))}>
      <Card id='linear' drawn={p.drawn} className={p.drawn === 'all' ? 'col-span-4' : undefined} />
      <Card id='jira' drawn={p.drawn} className={p.drawn === 'all' ? 'col-span-5' : undefined} />
      <Card id='need' drawn={p.drawn} className={p.drawn === 'all' ? 'col-span-3' : undefined} />
    </div>
  )
}

export function StageUpstream(p: StageProps) {
  return (
    <StageGroup band='product' className='border-dashed'>
      <UpstreamCards {...p} />
    </StageGroup>
  )
}

export function StageThinking(p: StageProps) {
  // The whole diagram keeps its fixed columns (the Architect sits over the tranche Planner, the
  // planned bar under the three Planners). One flow's part draws fewer cards: each row then
  // centres its cards at half width, so a lone Architect and Planner sit in the middle, stacked.
  const only = p.drawn !== 'all'
  const rowCls = only ? 'flex justify-center gap-3' : 'grid grid-cols-12 gap-3'
  const cardCls = only ? 'w-[calc((100%-0.75rem)/2)]' : 'col-span-3'
  return (
    <StageGroup band='stage1' className='gap-8'>
      {anyShown(['architect'], p.drawn) && (
        <div className={rowCls}>
          <Card id='architect' {...p} className={cardCls} />
        </div>
      )}
      <div className={rowCls}>
        <Card id='planner-tranche' {...p} className={cardCls} />
        <Card id='planner-standalone' {...p} className={cardCls} />
        <Card id='planner-backlog' {...p} className={cardCls} />
        <Card id='hot-issue' {...p} className={cardCls} />
      </div>
      {anyShown(['planned-bar'], p.drawn) && (
        <div className='grid grid-cols-12 gap-3'>
          <Card id='planned-bar' {...p} className={only ? 'col-span-12' : 'col-span-9'} />
        </div>
      )}
    </StageGroup>
  )
}

/** The loop with its driver, Developer and Reviewers: one card, reused wherever the loop is drawn. */
function DevReviewLoop(p: StageProps) {
  return (
    <Card id='loop' {...p}>
      <div className='mt-1 grid gap-6'>
        <Card id='driver' {...p} />
        <div className='grid grid-cols-2 gap-2'>
          <Card id='developer' {...p} />
          <Card id='reviewers' {...p} />
        </div>
      </div>
    </Card>
  )
}

/** The Engine and the four runtimes under the loop. */
function Runtime(p: StageProps) {
  return (
    <div className='@container grid gap-2'>
      {/* four across when the stage is wide enough for the titles, two otherwise: a container query, not a viewport one */}
      <div className='grid grid-cols-2 gap-2 @3xl:grid-cols-4'>
        <Card id='rt-claude' {...p} />
        <Card id='rt-codex' {...p} />
        <Card id='rt-mac' {...p} />
        <Card id='rt-linux' {...p} />
      </div>
    </div>
  )
}

export function StageExecuting(p: StageProps) {
  return (
    <StageGroup band='stage2'>
      {/* the loop and hot mode are the two ways to execute: equal halves */}
      <div className={cn('grid gap-3', row(p.drawn, 'grid-cols-2'))}>
        {anyShown(['loop', 'engine'], p.drawn) && (
          <div className='grid content-start gap-2'>
            <DevReviewLoop {...p} />
            <Card id='engine' {...p} />
          </div>
        )}
        <Card id='hot-mode' {...p} />
      </div>
      {/* the runtimes serve the loop and hot mode alike: full width under both */}
      <Runtime {...p} />
      {/* Everything after the work is part of executing, and automatic: the gates, closure, the record. */}
      <div className='mt-6 grid gap-10'>
        <StageGates {...p} />
        <StageClosure {...p} />
        <StageRetrospecting {...p} />
      </div>
    </StageGroup>
  )
}

function StageGates(p: StageProps) {
  return (
    <StageGroup band='gates'>
      <div className={cn('grid gap-3', row(p.drawn, 'grid-cols-3'))}>
        <Card id='ring0' {...p} />
        <Card id='ring1' {...p} />
        <Card id='ring2' {...p} />
      </div>
    </StageGroup>
  )
}

function StageClosure(p: StageProps) {
  return (
    <StageGroup band='closure'>
      <div className={cn('grid gap-3', row(p.drawn, 'grid-cols-3'))}>
        <Card id='replan' {...p} />
        <Card id='recover' {...p} />
        <Card id='merge' {...p} />
      </div>
    </StageGroup>
  )
}

function StageRetrospecting(p: StageProps) {
  return (
    <StageGroup band='stage3'>
      <div className={cn('grid gap-3', row(p.drawn, 'grid-cols-4'))}>
        <Card id='archivist' {...p} />
        <Card id='tranche-archivist' {...p} />
        <Card id='milestone-close' {...p} />
        <Card id='record' {...p} />
      </div>
    </StageGroup>
  )
}

/** Self-improvement's two cards: the report and the Improver's proposals. */
function ImproverCards(p: StageProps) {
  return (
    <div className='grid grid-cols-2 gap-3'>
      <Card id='stats' drawn={p.drawn} />
      <Card id='improver' drawn={p.drawn} />
    </div>
  )
}

export function StageImprovement(p: StageProps) {
  return (
    <StageGroup band='stage4'>
      <ImproverCards {...p} />
    </StageGroup>
  )
}

/** The Log and the Brain, side by side under the stages. */
export function Observability(p: StageProps) {
  return (
    <DiagramContainer
      as='aside'
      title={bands.observe.label}
      dashed
      className='flex min-h-0 min-w-0 flex-col rounded-none border-x-0 border-b-0 border-foreground/60'
    >
      <div className='flex min-h-0 flex-1 flex-row gap-3'>
        <Card id='log' drawn={p.drawn} className='min-h-0 min-w-0 flex-1' />
        <Card id='brain' drawn={p.drawn} className='min-h-0 min-w-0 flex-1' />
      </div>
    </DiagramContainer>
  )
}
