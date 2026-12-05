'use client'

import { clamp01, cn } from '@vinaya/ui'
import { useReducedMotion } from 'motion/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { CastPlayer } from '@/process/components/CastPlayer'
import { ImproverProposals, MilestoneReport } from '../landing/FeatureSections'

/* What a landing section shows beside its words. Scroll picks the step: each of the section's three points is a step,
   and the window shows that step's part of the story, played by time, never by scroll; it starts over each time the
   step comes up. */
export interface SectionStage {
  /** The window that shows step `step` under way: one window a step. */
  Window: (props: { step: number }) => ReactNode
}

/** The part of a recording each step plays, in seconds of the recording; `END` is the recording's end. */
type Part = readonly [from: number, to: number]
const END = Number.POSITIVE_INFINITY

// a real recording of the Operator in Claude Code, on a demo repository: it starts the first task and follows its
// loop, the Developer, the checks and the reviews, until its pull request is up and green, waiting for a merge
const DISPATCH_CAST = '/casts/dispatch-claude.json'
// and the merge that follows: the checks all green, the pull request squashed and merged
const MERGE_CAST = '/casts/merge-claude.json'
// the Operator starting the task (the first step); the loop is a desktop recording (the second); the merge the third
const DISPATCH_START: Part = [0, 80]
// a real screen recording of the Claude desktop app following a task's loop (`vinaya task status --follow`) through
// its second round's review: the checks, the security reviewer at work in red and its findings, the verdicts asking
// for changes, and the third round starting; played seven times faster
const DISPATCH_ROUND_CLIP: Clip = {
  src: '/clips/dispatch-review-round2.mp4',
  poster: '/clips/dispatch-review-round2.jpg'
}

function DispatchWindow({ step }: { step: number }) {
  const [from, to] = DISPATCH_START
  return (
    <div className={WINDOW_BOX}>
      <div className={cn(TURN, turn(step === 0), 'grid')}>
        <CastPlayer src={DISPATCH_CAST} title='claude — ~/code/notes' active={step === 0} from={from} to={to} />
      </div>
      <div className={cn(TURN, turn(step === 1), 'grid')}>
        <ScreenClip clip={DISPATCH_ROUND_CLIP} playing={step === 1} />
      </div>
      <div className={cn(TURN, turn(step === 2), 'grid')}>
        <CastPlayer src={MERGE_CAST} title='bash — ~/code/notes' active={step === 2} />
      </div>
    </div>
  )
}

/* windows that take turns in one place: each fills the same box, the one on show faded in. On a narrow screen the box
   is the recordings' own shape, so it holds them with no empty band above or below; from `lg` it is a fixed height */
const TURN = 'col-start-1 row-start-1 h-full min-h-0 transition-opacity duration-500 motion-reduce:transition-none'
const turn = (on: boolean) => (on ? 'opacity-100' : 'pointer-events-none opacity-0')
const WINDOW_BOX = 'grid aspect-[11/8] max-h-full w-full grid-rows-1 lg:aspect-auto lg:h-[min(34rem,60dvh)]'

// Stay in your agent: four steps, one window each: Claude Code's terminal, its desktop app, Codex's terminal, its
// desktop app.

// real recordings on a demo repository: the Planner starting in Claude Code's terminal, and in Codex's
const AGENT_CLAUDE_CAST = '/casts/agent-claude.json'
const AGENT_CODEX_CAST = '/casts/agent-codex.json'

// real screen recordings of the desktop apps: Claude's, its sidebar and the task typed into its terminal, then the
// loop's first round six times faster; Codex's, its rail and chat, the same command, then the tests eight times faster.
// Each shows the whole app window, nothing hidden, and is its agent's desktop step.
const AGENT_CLAUDE_DESKTOP: Clip = { src: '/clips/desktop-claude-start.mp4', poster: '/clips/desktop-claude-start.jpg' }
const AGENT_CODEX_DESKTOP: Clip = { src: '/clips/desktop-codex-start.mp4', poster: '/clips/desktop-codex-start.jpg' }
/** A screen recording, recorded with the app in the dark: it stays dark on either page, like a dark terminal on a light
 * one. */
type Clip = { src: string; poster: string }

/** A real screen recording in the window's place: muted and looping, from its start each time it comes on show, its
 * first frame under reduced motion. */
function ScreenClip({ clip, playing }: { clip: Clip; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  const still = useReducedMotion() === true
  const { src, poster } = clip
  useEffect(() => {
    const video = ref.current
    if (!video) return
    if (playing && !still) {
      video.currentTime = 0
      video.play().catch(() => undefined)
    } else video.pause()
  }, [playing, still, src])
  // the video keeps its own shape, centred in the box, its border round the picture itself, not round the box
  return (
    <div className='flex h-full min-h-0 items-start justify-center lg:items-center'>
      <video
        ref={ref}
        src={src}
        poster={poster}
        muted
        playsInline
        loop
        preload='metadata'
        aria-hidden
        className='block max-h-full max-w-full rounded-lg border border-border'
      />
    </div>
  )
}

function AgentWindow({ step }: { step: number }) {
  return (
    <div className={WINDOW_BOX}>
      <div className={cn(TURN, turn(step === 0), 'grid')}>
        <CastPlayer src={AGENT_CLAUDE_CAST} title='claude — ~/code/notes' active={step === 0} />
      </div>
      <div className={cn(TURN, turn(step === 1), 'grid')}>
        <ScreenClip clip={AGENT_CLAUDE_DESKTOP} playing={step === 1} />
      </div>
      <div className={cn(TURN, turn(step === 2), 'grid')}>
        <CastPlayer src={AGENT_CODEX_CAST} title='codex — ~/code/notes' active={step === 2} />
      </div>
      <div className={cn(TURN, turn(step === 3), 'grid')}>
        <ScreenClip clip={AGENT_CODEX_DESKTOP} playing={step === 3} />
      </div>
    </div>
  )
}

// Plan big: a real screen recording of the Planner in Claude's desktop app, planning the rest of a real project, cut
// into one clip a step: the feature becoming tasks, with the Principal's answers; the draft check and the independent
// review rounds; the approved plan and its publish approval. Waits for answers are cut and quiet stretches sped up.
const PLAN_STEPS: readonly Clip[] = [
  { src: '/clips/plan-ask.mp4', poster: '/clips/plan-ask.jpg' },
  { src: '/clips/plan-review.mp4', poster: '/clips/plan-review.jpg' },
  { src: '/clips/plan-ready.mp4', poster: '/clips/plan-ready.jpg' }
]

function PlanWindow({ step }: { step: number }) {
  return (
    <div className={WINDOW_BOX}>
      {PLAN_STEPS.map((clip, at) => (
        <div key={clip.src} className={cn(TURN, turn(step === at), 'grid')}>
          <ScreenClip clip={clip} playing={step === at} />
        </div>
      ))}
    </div>
  )
}

const FADE = 'transition-[opacity,transform] duration-500 ease-out motion-reduce:transition-none'
const shown = (on: boolean) => (on ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0')

// Record every act: the loop's own record of real tasks, as the desktop apps followed it (`vinaya task status
// --follow`), one phase a step, each from a different recording: the Developer at work; the checks and the reviewers,
// each line typed by who made it; the tests running. Claude's desktop app, then Codex's for the tests, all dark, each
// the whole app window with nothing hidden.
const RECORD_STEPS: readonly Clip[] = [
  { src: '/clips/record-developer-dark.mp4', poster: '/clips/record-developer-dark.jpg' },
  { src: '/clips/desktop-review-rounds.mp4', poster: '/clips/desktop-review-rounds.jpg' },
  { src: '/clips/record-tests-dark.mp4', poster: '/clips/record-tests-dark.jpg' }
]

function RecordWindow({ step }: { step: number }) {
  return (
    <div className={WINDOW_BOX}>
      {RECORD_STEPS.map((clip, at) => (
        <div key={clip.src} className={cn(TURN, turn(step === at), 'grid')}>
          <ScreenClip clip={clip} playing={step === at} />
        </div>
      ))}
    </div>
  )
}

// Learn from every run: the milestone's report fills in, then it gives way to what the Brain found in it and the
// change it proposes for each finding, the first one approved.
const REPORTED = 0.36
const FOUND = 0.72

/** 0..1 over `seconds` from when the component mounts, then staying at 1. */
function useOnce(seconds: number): number {
  const [at, setAt] = useState(0)
  useEffect(() => {
    const start = performance.now()
    let id = 0
    const tick = (now: number) => {
      const next = Math.min(1, (now - start) / 1000 / seconds)
      setAt(next)
      if (next < 1) id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [seconds])
  return at
}

// each step's stretch of the drawn panels' clock: the report filling in, the findings, the first one approved
const LEARN_PARTS: readonly Part[] = [
  [0, REPORTED - 0.02],
  [REPORTED, FOUND],
  [FOUND, 1]
]

function LearnWindow({ step }: { step: number }) {
  // keyed by the step, so each step's clock starts from its own beginning
  return <LearnPanels key={step} step={step} />
}

function LearnPanels({ step }: { step: number }) {
  const [from, to] = LEARN_PARTS[step] ?? [0, 1]
  const progress = from + useOnce(6) * (to - from)
  const report = clamp01(progress / (REPORTED - 0.06))
  const proposals = progress >= REPORTED
  // each proposal's own beat (0.4, 0.52, 0.64 on the panel's clock) laid along the rest of the scroll
  const on = (from: number) => progress >= REPORTED + 0.04 + ((from - 0.4) / 0.24) * (FOUND - REPORTED)
  return (
    // on a narrow screen the panels are drawn smaller, laid out wider, so they fit under the section's words on one
    // screen; smaller still on a short one. Beside the words on a small laptop the column is too narrow for the
    // report's four figures in a row and the proposals' rows, so the panels are drawn smaller there too
    <div className='grid max-lg:[zoom:0.6] max-lg:[@media(max-height:720px)]:[zoom:0.5] lg:max-xl:[zoom:0.75]'>
      {/* the two panels take turns in one place and are one height, the taller one's: each panel's card fills its
          cell, and the report's row of figures takes the room left over, its figures centred in it */}
      <div
        className={cn(FADE, 'col-start-1 row-start-1 min-h-0', shown(!proposals), proposals && 'pointer-events-none')}
      >
        {/* the report is laid out for a full-width page: drawn a little smaller, its four figures keep their row */}
        <div className='h-full [zoom:0.8] [&>div]:h-full [&>div>div:nth-child(2)]:grow [&>div>div:nth-child(2)>div]:justify-center'>
          <MilestoneReport at={(ms) => report >= 0.04 + ((ms - 9000) / 3400) * 0.86} />
        </div>
      </div>
      <div className={cn(FADE, 'col-start-1 row-start-1 [&>div]:h-full', shown(proposals))}>
        <ImproverProposals on={on} />
      </div>
    </div>
  )
}

// Start in one line: a real recording of `vinaya quickstart` in a fresh repository. It shows what it will write and
// commits it, runs a broken commit through the checks to show it refused, then reads the install back.
const START_CAST = '/casts/quickstart.json'
// the install shown and committed; the refusal proof; the doctor reading the install back
const START_PARTS: readonly Part[] = [
  [0, 6.2],
  [6.2, 8.3],
  [8.3, END]
]

function StartWindow({ step }: { step: number }) {
  const [from, to] = START_PARTS[step] ?? [0, END]
  return (
    <div className={WINDOW_BOX}>
      <CastPlayer src={START_CAST} title='bash — ~/code/shop' from={from} to={to} />
    </div>
  )
}

/** The stage of each section that has one, by the section's id. */
export const SECTION_STAGES: Record<string, SectionStage> = {
  agent: { Window: AgentWindow },
  plan: { Window: PlanWindow },
  dispatch: { Window: DispatchWindow },
  record: { Window: RecordWindow },
  learn: { Window: LearnWindow },
  start: { Window: StartWindow }
}
