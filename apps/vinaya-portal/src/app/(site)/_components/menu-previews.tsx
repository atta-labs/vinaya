'use client'

import { Code, GitPullRequest, Lightbulb, ListChecks, NotebookPen, ShieldCheck } from 'lucide-react'
import { motion, useIsPresent, useReducedMotion } from 'motion/react'
import { Fragment, type ReactNode, useEffect, useState } from 'react'
import { BrandIcon, type Brand } from '@/process/components/BrandIcon'
import { improveFindings, improveProposals, improveStats, timeSplit } from '@/process/fixtures/lifecycle'
import { cn, FadeSwap, ScoreBadge, Text } from '@vinaya/ui'
import { ELEMENT_ICONS, NamedIcon } from './icons'
import { BRAIN_PARTS } from './site-pages'

// The Product menu's right-hand scenes: each feature's own content, played once per menu opening and then held on
// its last frame. The Brain overview's three steps are the one that keeps going while the menu is open. Under reduced
// motion every scene draws its last frame. Each fills the panel's 446 × 176 visual area.

const START_MS = 180

// What has already played in this opening. NavigationMenuContent remains mounted for its Motion exit, so presence —
// not mounting — defines the session boundary and stops work as soon as the menu starts closing.
const played = new Set<string>()

function usePlayOnce(key: string, durationMs: number) {
  const isPresent = useIsPresent()
  const reduced = useReducedMotion()
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!isPresent) {
      played.clear()
      setElapsed(0)
      return
    }
    let raf = 0
    if (reduced || played.has(key)) setElapsed(Number.POSITIVE_INFINITY)
    else {
      played.add(key)
      const t0 = performance.now()
      const tick = (now: number) => {
        const e = now - t0 - START_MS
        setElapsed(e)
        if (e < durationMs) raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(raf)
  }, [key, durationMs, isPresent, reduced])
  return elapsed
}

const ease = (p: number) => 1 - (1 - Math.min(1, Math.max(0, p))) ** 3

/* The Brain menu's four scenes share one frame, so the panel reads the same whichever row is pointed at: a caption
   line, then three rows of one height under hairlines. A row says one thing in the scene's body size and gives one
   detail in its small print; nothing in a scene is larger than that. */
const SCENE = 'flex w-full flex-col'
const CAPTION = 'mb-2 h-4 items-center gap-3'
const ROW = 'h-14 border-t border-border/50'

/** A scene's body line: the one thing a row says. */
function Body({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Text as='span' size='sm' weight='medium' leading='tight' className={cn('truncate', className)}>
      {children}
    </Text>
  )
}

/** A scene's small print: the one detail beside it. */
function Small({ children, className, mono }: { children: ReactNode; className?: string; mono?: boolean }) {
  return (
    <Text
      as='span'
      size='2xs'
      leading='none'
      tone='muted'
      family={mono ? 'mono' : undefined}
      className={cn('whitespace-nowrap', className)}
    >
      {children}
    </Text>
  )
}

/** The line over a scene's rows: what the example is, and one live note at the right. */
function Caption({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <span className={cn(CAPTION, 'flex justify-between')}>
      <Text as='span' variant='eyebrow' size='2xs' leading='none' tone='muted' className='whitespace-nowrap'>
        {children}
      </Text>
      {note ? <Small className='tabular-nums'>{note}</Small> : null}
    </span>
  )
}

/* ── Statistics: three questions about one milestone, each answered by a figure and the bar that shows it ── */

// The Checkout v2 report's own figures (`improveStats`, `timeSplit`): the menu shows three of them, each with the
// shares its bar draws.
const TIME = improveStats[0]
const TASKS = 52
const SECOND_ROUNDS = 19
const PROBLEMS = { all: 418, blockers: 9, major: 71 }

type Part = { share: number; className: string }
type Answer = { question: string; to: number; show: (n: number) => string; note: string; parts: Part[] }

const ANSWERS: Answer[] = [
  {
    question: 'How long does a task take?',
    to: Number.parseInt(TIME?.value ?? '0', 10),
    show: (n) => `${n} min`,
    note: timeSplit.map((part) => `${part.label} ${part.share}%`).join(' · '),
    parts: timeSplit.map((part, i) => ({
      share: part.share,
      className: i === 0 ? 'bg-foreground' : 'bg-muted-foreground/50'
    }))
  },
  {
    question: 'How often is a second round needed?',
    to: SECOND_ROUNDS,
    show: (n) => `${n} of ${TASKS}`,
    note: `${TASKS - SECOND_ROUNDS} passed first time`,
    parts: [
      { share: (SECOND_ROUNDS / TASKS) * 100, className: 'bg-warning' },
      { share: ((TASKS - SECOND_ROUNDS) / TASKS) * 100, className: 'bg-success/60' }
    ]
  },
  {
    question: 'What was caught before merge?',
    to: PROBLEMS.all,
    show: String,
    note: `${PROBLEMS.blockers} blockers · ${PROBLEMS.major} major`,
    parts: [
      { share: (PROBLEMS.blockers / PROBLEMS.all) * 100, className: 'bg-destructive' },
      { share: (PROBLEMS.major / PROBLEMS.all) * 100, className: 'bg-warning' },
      {
        share: ((PROBLEMS.all - PROBLEMS.blockers - PROBLEMS.major) / PROBLEMS.all) * 100,
        className: 'bg-muted-foreground/40'
      }
    ]
  }
]
const ANSWER_STEP = 420

export function TelemetryScene() {
  const e = usePlayOnce('telemetry', ANSWER_STEP * ANSWERS.length + 900)
  const reduced = useReducedMotion()
  return (
    <span aria-hidden='true' className={SCENE}>
      <Caption note='Checkout v2'>Example · {TASKS} tasks</Caption>
      {ANSWERS.map((answer, i) => {
        const at = i * ANSWER_STEP
        const on = e >= at
        return (
          <motion.span
            key={answer.question}
            initial={false}
            animate={{ opacity: on ? 1 : 0, y: on ? 0 : 4 }}
            transition={{ duration: reduced ? 0 : 0.4, ease: 'easeOut' }}
            className={cn(ROW, 'grid grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-4 gap-y-2')}
          >
            <Body>{answer.question}</Body>
            <Body className='justify-self-end tabular-nums'>
              {Number.isFinite(e) ? answer.show(Math.round(answer.to * ease((e - at) / 800))) : answer.show(answer.to)}
            </Body>
            <span className='flex h-1 gap-px overflow-hidden bg-border/40'>
              {answer.parts.map((part, order) => (
                <motion.span
                  key={part.className}
                  initial={false}
                  animate={{ scaleX: on ? 1 : 0 }}
                  transition={{ duration: reduced ? 0 : 0.7, delay: reduced ? 0 : order * 0.12, ease: 'easeOut' }}
                  className={cn('block h-full origin-left', part.className)}
                  style={{ width: `${part.share}%` }}
                />
              ))}
            </span>
            <Small className='justify-self-end'>{answer.note}</Small>
          </motion.span>
        )
      })}
    </span>
  )
}

/* ── Evals: three cases, each with how many of its tries were right ── */

const EVAL_EXAMPLES = [
  { change: 'A bug hidden in a big change', right: 2, tries: 2 },
  { change: 'A rule that blocks too much', right: 1, tries: 2 },
  { change: 'A lock nobody lets go of', right: 0, tries: 2 }
] as const

export function EvalsScene() {
  const e = usePlayOnce('evals', ANSWER_STEP * EVAL_EXAMPLES.length + 400)
  const reduced = useReducedMotion()
  return (
    <span aria-hidden='true' className={SCENE}>
      <Caption note='Two tries each'>Example · one model</Caption>
      {EVAL_EXAMPLES.map(({ change, right, tries }, i) => {
        const on = e >= i * ANSWER_STEP
        return (
          <motion.span
            key={change}
            initial={false}
            animate={{ opacity: on ? 1 : 0, y: on ? 0 : 4 }}
            transition={{ duration: reduced ? 0 : 0.4, ease: 'easeOut' }}
            className={cn(ROW, 'flex items-center justify-between gap-4')}
          >
            <Body>{change}</Body>
            <ScoreBadge right={right} tries={tries} />
          </motion.span>
        )
      })}
    </span>
  )
}

/* ── Studio: the dev review loop monitor lighting its rounds ── */

type Role = 'dev' | 'code' | 'sec'
type CellState = 'pend' | 'run' | 'ok' | 'bad'
type Round = Record<Role, CellState>
type LoopEvent = readonly [number, number, readonly Role[], CellState, string]

const LOOP_TASKS = [
  { name: 'Custom events', meta: '#893 · opus' },
  { name: 'Streaming parser', meta: '#895 · sonnet' },
  { name: 'Retry delivery', meta: '#421 · codex' }
]
const LOOP_START: Round[][] = [
  [
    { dev: 'ok', code: 'run', sec: 'run' },
    { dev: 'pend', code: 'pend', sec: 'pend' }
  ],
  [
    { dev: 'run', code: 'pend', sec: 'pend' },
    { dev: 'pend', code: 'pend', sec: 'pend' }
  ],
  [
    { dev: 'run', code: 'pend', sec: 'pend' },
    { dev: 'pend', code: 'pend', sec: 'pend' }
  ]
]
const LOOP_EVENTS: readonly LoopEvent[] = [
  [0, 0, ['sec'], 'ok', 'Security: pass'],
  [0, 0, ['code'], 'bad', 'Code review: changes requested'],
  [1, 0, ['dev'], 'ok', 'Developer: round 1 done'],
  [0, 1, ['dev'], 'run', 'Round 2: developer addressing the findings'],
  [1, 0, ['code', 'sec'], 'run', 'Reviewers dispatched in parallel'],
  [1, 0, ['sec'], 'ok', 'Security: pass'],
  [0, 1, ['dev'], 'ok', 'Developer: round 2 done'],
  [0, 1, ['code', 'sec'], 'run', 'Reviewers dispatched in parallel'],
  [1, 0, ['code'], 'ok', 'Code review: approved · PR #895 up'],
  [0, 1, ['code', 'sec'], 'ok', 'Both approved, PR #893 up'],
  [2, 0, ['dev'], 'ok', 'Developer: round 1 done'],
  [2, 0, ['code', 'sec'], 'run', 'Reviewers dispatched in parallel']
]
const LOOP_STEP = 260

const CELL: Record<CellState, string> = {
  pend: 'text-muted-foreground opacity-30',
  run: 'text-foreground',
  ok: 'text-success',
  bad: 'text-destructive'
}
const FRESH_CELL = 'scale-115'
// The ring that marks the pull request when it has just opened.
const FRESH = 'ring-2 ring-current ring-offset-2 ring-offset-card'
// The role's own agent mark, no circle: the mark itself takes the cell's state colour, its accent detail included,
// and moves while that role is running.
const ROLE_MARK = '[&_.stroke-ring]:stroke-current [&_.fill-ring]:fill-current'
const ROLE_ELEMENT = { dev: 'developer', code: 'reviewer', sec: 'security-reviewer' } as const
function RoleMark({ role, state }: { role: Role; state: CellState }) {
  const Icon = ELEMENT_ICONS[ROLE_ELEMENT[role]]
  return <Icon size='fill' className={ROLE_MARK} still={state !== 'run'} />
}
// the name, then the two rounds side by side, then whatever room is left, and the pull request at the far right
const LOOP_GRID = 'grid grid-cols-[8.5rem_4.75rem_4.75rem_minmax(0,1fr)_1.25rem] items-center gap-x-3'

function Cell({ state, fresh, children }: { state: CellState; fresh: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        'grid size-5 place-items-center transition-[color,opacity,transform] duration-300 motion-reduce:transition-none',
        CELL[state],
        fresh && FRESH_CELL
      )}
    >
      {children}
    </span>
  )
}

export function StudioScene() {
  const e = usePlayOnce('studio', LOOP_EVENTS.length * LOOP_STEP)
  const k = Math.min(LOOP_EVENTS.length, Math.max(0, Math.floor(e / LOOP_STEP) + 1))
  const rounds = LOOP_START.map((task) => task.map((round) => ({ ...round })))
  for (const [task, round, roles, state] of LOOP_EVENTS.slice(0, k)) {
    const target = rounds[task]?.[round]
    if (target) for (const role of roles) target[role] = state
  }
  const last = k > 0 ? (LOOP_EVENTS[k - 1] ?? null) : null
  return (
    <span aria-hidden='true' className={SCENE}>
      <span className={cn(LOOP_GRID, CAPTION)}>
        <Text as='span' variant='eyebrow' size='2xs' leading='none' tone='muted' className='whitespace-nowrap'>
          Example · {LOOP_TASKS.length} runs
        </Text>
        {['r1', 'r2', '', 'pr'].map((column) => (
          <Text
            key={column}
            as='span'
            variant='eyebrow'
            size='2xs'
            leading='none'
            tone='muted'
            className='justify-self-center whitespace-nowrap'
          >
            {column}
          </Text>
        ))}
      </span>
      {LOOP_TASKS.map((task, ti) => {
        const taskRounds = rounds[ti] ?? []
        const pr = taskRounds.some((round) => round.code === 'ok' && round.sec === 'ok')
        const prFresh = last !== null && last[0] === ti && pr && /PR/.test(last[4])
        return (
          <span key={task.name} className={cn(LOOP_GRID, ROW)}>
            <span className='flex min-w-0 flex-col gap-1.5'>
              <Body>{task.name}</Body>
              <Small mono>{task.meta}</Small>
            </span>
            {taskRounds.map((round, ri) => (
              <span key={ri} className='flex items-center gap-0.5 justify-self-center'>
                {(['dev', 'code', 'sec'] as const).map((role, roleIndex) => (
                  <span key={role} className='flex items-center gap-0.5'>
                    {roleIndex === 1 ? <span className='h-px w-1 bg-border' /> : null}
                    <Cell
                      state={round[role]}
                      fresh={last !== null && last[0] === ti && last[1] === ri && last[2].includes(role)}
                    >
                      <RoleMark role={role} state={round[role]} />
                    </Cell>
                  </span>
                ))}
              </span>
            ))}
            <span />
            <span
              className={cn(
                'grid size-5 place-items-center justify-self-center rounded-full border border-dashed transition-[border-color,color,opacity] duration-300 motion-reduce:transition-none',
                pr ? 'border-solid border-border text-ring' : 'border-border text-muted-foreground opacity-60',
                prFresh && FRESH
              )}
            >
              <GitPullRequest className='size-3' />
            </span>
          </span>
        )
      })}
    </span>
  )
}

/* ── Self-improvement: the hero's infinity (hero-canvas/infinity-flow.js), drawn flat, without the harness ── */

export const INF = { w: 446, h: 176, samples: 600, packets: 3, speed: 0.07, draw: 0.6, lobe: 183, squash: 1.28 }
export const STRANDS = [
  { a: 1, ys: 1, rot: 0, width: 1.4, phase: 0, alpha: 1 },
  { a: 0.988, ys: 0.975, rot: 0.006, width: 1.0, phase: 0.04, alpha: 0.7 },
  { a: 1.01, ys: 1.02, rot: -0.005, width: 0.8, phase: 0.08, alpha: 0.5 }
]
export type Pt = { x: number; y: number; u: number }

export function sampleStrand({ a, ys, rot }: (typeof STRANDS)[number]): Pt[] {
  const A = a * INF.lobe
  const c = Math.cos(rot)
  const s = Math.sin(rot)
  const pts: (Pt & { len: number })[] = []
  let len = 0
  for (let i = 0; i <= INF.samples; i++) {
    const t = Math.PI / 2 - 2 * Math.PI * (i / INF.samples)
    const d = 1 + Math.sin(t) ** 2
    const x0 = (A * Math.cos(t)) / d
    const y0 = ((A * Math.sin(t) * Math.cos(t)) / d) * ys * INF.squash
    const x = INF.w / 2 + (x0 * c - y0 * s)
    const y = INF.h / 2 - (x0 * s + y0 * c)
    const prev = pts[i - 1]
    if (prev) len += Math.hypot(x - prev.x, y - prev.y)
    pts.push({ x, y, len, u: 0 })
  }
  for (const p of pts) p.u = p.len / len
  return pts
}

export const rgb = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255] as const
export const lerp = (p: readonly number[], q: readonly number[], s: number) =>
  p.map((v, i) => v + ((q[i] ?? 0) - v) * s)

/* Example data for the menu, distinct from a team's actual Log and proposals: the first finding of the Checkout v2
   report the landing shows, and the change proposed for it. The run counts are the docs' own illustration. */
const EXAMPLE_FINDING = {
  title: improveFindings[0]?.found ?? '',
  runs: 24,
  // which of the runs showed the pattern
  hits: [2, 5, 6, 11, 14, 17, 20, 22],
  impact: 'One extra round each time'
}
const EXAMPLE_PROPOSAL = {
  title: improveProposals[0]?.title ?? '',
  // "cuts an expected…" as the report words it, said as a sentence
  effect: (improveProposals[0]?.text ?? '').replace(/^./, (first) => first.toUpperCase()),
  from: 'on the pull request',
  to: 'before push'
}

/* Findings and Proposals read as one short document, laid out alike: a label at the left of each row, what it says
   beside it. Both open on the same finding, so pointing from one to the other keeps the first row where it is. */
// the label sits level with the first line of what it names, and the pair is centred in its row
const FIELD = 'grid grid-cols-[4.5rem_minmax(0,1fr)] content-center items-start gap-x-3'

function Field({ label, accent, children }: { label: string; accent?: boolean; children: ReactNode }) {
  return (
    <>
      <Text
        as='span'
        variant='eyebrow'
        size='2xs'
        leading='none'
        tone={accent ? 'accent' : 'muted'}
        className='whitespace-nowrap pt-1'
      >
        {label}
      </Text>
      <span className='flex min-w-0 flex-col gap-1.5'>{children}</span>
    </>
  )
}

/** The finding both scenes open on: what repeats, and how often. */
function FindingField({ shown, reduced }: { shown: boolean; reduced: boolean | null }) {
  return (
    <motion.span
      initial={false}
      animate={{ opacity: shown ? 1 : 0, y: shown ? 0 : 4 }}
      transition={{ duration: reduced ? 0 : 0.45, ease: 'easeOut' }}
      className={cn(ROW, FIELD)}
    >
      <Field label='Finding' accent>
        <Body>{EXAMPLE_FINDING.title}</Body>
        <Small>
          Seen in {EXAMPLE_FINDING.hits.length} of {EXAMPLE_FINDING.runs} runs
        </Small>
      </Field>
    </motion.span>
  )
}

/* ── Findings: run after run goes by, the ones with the same failure light up, and the pattern gets its name ── */

const RUN_STEP = 45
const RUNS_DONE = EXAMPLE_FINDING.runs * RUN_STEP + 150
const HIT_STEP = 110
const HITS_DONE = RUNS_DONE + EXAMPLE_FINDING.hits.length * HIT_STEP

export function FindingScene() {
  const e = usePlayOnce('finding', HITS_DONE + 1300)
  const reduced = useReducedMotion()
  const found = EXAMPLE_FINDING.hits.filter((_, i) => e >= RUNS_DONE + i * HIT_STEP).length
  const costed = e >= HITS_DONE + 550
  return (
    <span aria-hidden='true' className={SCENE}>
      <Caption note='Checkout v2'>Planned · {EXAMPLE_FINDING.runs} runs</Caption>
      <FindingField shown={e >= HITS_DONE + 150} reduced={reduced} />
      <span className={cn(ROW, FIELD)}>
        <Field label='Evidence'>
          {/* one box a run, in the order they ran */}
          <span className='flex gap-1'>
            {Array.from({ length: EXAMPLE_FINDING.runs }, (_, run) => {
              const hit = EXAMPLE_FINDING.hits.indexOf(run)
              const lit = hit >= 0 && e >= RUNS_DONE + hit * HIT_STEP
              return (
                <motion.span
                  key={run}
                  initial={false}
                  animate={{ opacity: e >= run * RUN_STEP ? 1 : 0, scale: lit ? [1, 1.3, 1] : 1 }}
                  transition={{ duration: reduced ? 0 : 0.3, ease: 'easeOut' }}
                  className={cn(
                    'h-4 flex-1 rounded-sm border transition-colors duration-300 motion-reduce:transition-none',
                    lit ? 'border-ring bg-ring/30' : 'border-border bg-muted'
                  )}
                />
              )
            })}
          </span>
          <Small className='tabular-nums'>
            <Text
              as='span'
              size='2xs'
              leading='none'
              tone={found > 0 ? 'accent' : undefined}
              className='whitespace-nowrap'
            >
              {found}
            </Text>{' '}
            of {EXAMPLE_FINDING.runs} runs failed the same way
          </Small>
        </Field>
      </span>
      <motion.span
        initial={false}
        animate={{ opacity: costed ? 1 : 0, y: costed ? 0 : 4 }}
        transition={{ duration: reduced ? 0 : 0.45, ease: 'easeOut' }}
        className={cn(ROW, FIELD)}
      >
        <Field label='Cost'>
          <Body>{EXAMPLE_FINDING.impact}</Body>
          <Small>{EXAMPLE_FINDING.hits.length} extra rounds across these runs</Small>
        </Field>
      </motion.span>
    </span>
  )
}

/* ── Proposals: the finding, the one change proposed for it, and what the change is expected to do ── */

const PROPOSAL_STEP = 500

export function ProposalScene() {
  const e = usePlayOnce('proposal', PROPOSAL_STEP * 3 + 900)
  const reduced = useReducedMotion()
  const changed = e >= PROPOSAL_STEP + 600
  const waiting = e >= PROPOSAL_STEP * 3
  const row = (at: number) => ({
    initial: false,
    animate: { opacity: e >= at ? 1 : 0, y: e >= at ? 0 : 4 },
    transition: { duration: reduced ? 0 : 0.45, ease: 'easeOut' as const }
  })
  return (
    <span aria-hidden='true' className={SCENE}>
      <Caption
        note={
          <Text
            as='span'
            size='2xs'
            leading='none'
            tone={waiting ? 'accent' : undefined}
            className={cn(
              'whitespace-nowrap transition-opacity duration-500 motion-reduce:transition-none',
              waiting ? 'opacity-100' : 'opacity-0'
            )}
          >
            ☞ Waiting for approval
          </Text>
        }
      >
        Planned · 1 proposal
      </Caption>
      <FindingField shown={e >= 0} reduced={reduced} />
      <motion.span {...row(PROPOSAL_STEP)} className={cn(ROW, FIELD)}>
        <Field label='Change'>
          <Body>{EXAMPLE_PROPOSAL.title}</Body>
          <Small>
            Doc gate runs{' '}
            <span
              className={cn(
                'transition-opacity duration-500 motion-reduce:transition-none',
                changed && 'line-through opacity-60'
              )}
            >
              {EXAMPLE_PROPOSAL.from}
            </span>
            <span
              className={cn(
                'text-success transition-opacity duration-500 motion-reduce:transition-none',
                changed ? 'opacity-100' : 'opacity-0'
              )}
            >
              {' '}
              → {EXAMPLE_PROPOSAL.to}
            </span>
          </Small>
        </Field>
      </motion.span>
      <motion.span {...row(PROPOSAL_STEP * 2)} className={cn(ROW, FIELD)}>
        <Field label='Effect'>
          <Body>{EXAMPLE_PROPOSAL.effect}</Body>
          <Small>Once approved: a pull request, through the gates</Small>
        </Field>
      </motion.span>
    </span>
  )
}

/* ── The Brain's overview: the Brain page's "How it learns", plain. One step at a time, as the page's scroll goes:
   any workflow (plan, code, review) runs, the Log writes it down, the Brain reads it into its four parts. The caption
   line is the step indicator, and a spark runs along it from one step to the next as the work moves on. ── */

type StepIndex = 0 | 1 | 2

/** The three steps, each with what it says: the Brain page's own three screens. */
const BRAIN_STEPS = [
  { name: 'Any workflow', line: 'Plan, code, review: the Vinaya Harness, or your own tools.' },
  { name: 'Log', line: 'Every plan, review, check and stop, written as it happens.' },
  { name: 'Brain', line: 'Reads the Log into four parts.' }
] as const

/** When each step takes the stage, in ms from the start of a loop. */
const STEP_AT = [0, 3600, 7200] as const
const BRAIN_LOOP = 11000

/** A workflow's step as the scene draws it: an agent's drawn icon, a lucide icon, or a tool's brand. */
type FlowStep = { agent: string } | { Icon: typeof Lightbulb } | { brand: Brand; tone: string }

/** The workflows that write the Log, as on the Brain page: the Vinaya loop, Superpowers, and a loop of your own. */
const FLOWS: readonly { name: string; note: string; steps: readonly FlowStep[] }[] = [
  {
    name: 'Vinaya loop',
    note: 'the harness',
    steps: [{ agent: 'planner' }, { agent: 'developer' }, { agent: 'reviewer' }, { agent: 'security-reviewer' }]
  },
  {
    name: 'Superpowers',
    note: 'obra/superpowers',
    steps: [{ Icon: Lightbulb }, { Icon: NotebookPen }, { Icon: Code }, { Icon: ListChecks }, { Icon: ShieldCheck }]
  },
  {
    name: 'Your own loop',
    note: 'your tools',
    steps: [
      { brand: 'github', tone: 'text-foreground' },
      { brand: 'copilot', tone: 'text-foreground' },
      { brand: 'coderabbit', tone: 'text-ring' },
      { brand: 'greptile', tone: 'text-success' }
    ]
  }
]
const FLOW_AT = 300
const FLOW_STEP = 1000

/** The Log's lines, as a run writes them: when, which task, what happened, and how it went. */
const LOG_LINES = [
  { time: '11:04:31', task: 'vinaya 893', text: 'Code review: changes requested', tone: 'text-destructive' },
  { time: '11:05:08', task: 'rewind 903', text: 'Security: pass', tone: 'text-success' },
  { time: '11:05:40', task: 'vinaya 907', text: 'Both approved, ready to merge', tone: 'text-success' },
  { time: '11:06:12', task: 'vinaya 897', text: 'Merged', tone: 'text-success' },
  { time: '11:06:30', task: 'vinaya 911', text: 'Plan reviewer: approved', tone: 'text-foreground' },
  { time: '11:06:41', task: 'vinaya 903', text: 'Security wants a ruling', tone: 'text-ring-ink' },
  { time: '11:07:02', task: 'vinaya 901', text: 'No sign of life for 10 min', tone: 'text-destructive' }
] as const
const LINE_AT = STEP_AT[1] + 350
const LINE_STEP = 420
/** How many lines the terminal shows at once: the newest on top, the oldest pushed off the bottom. */
const LINES_SHOWN = 6

const PART_AT = STEP_AT[2] + 350
const PART_STEP = 300

/** Time inside the current loop, and which loop it is, while the menu is open; reduced motion holds the last frame. */
function useBrainLoop() {
  const isPresent = useIsPresent()
  const reduced = useReducedMotion()
  const [clock, setClock] = useState({ e: 0, cycle: 0 })
  useEffect(() => {
    if (!isPresent || reduced) {
      setClock({ e: 0, cycle: 0 })
      return
    }
    const t0 = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const run = Math.max(0, now - t0 - START_MS)
      setClock({ e: run % BRAIN_LOOP, cycle: Math.floor(run / BRAIN_LOOP) })
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [isPresent, reduced])
  return reduced ? { e: Number.POSITIVE_INFINITY, cycle: 0 } : clock
}

const clamp01 = (p: number) => Math.min(1, Math.max(0, p))

/** The stepper: one bar per step, filling while that step is on stage (full once done), its number and name under it (the later two centred). */
function StepIndicator({ step, e }: { step: StepIndex; e: number }) {
  return (
    <span className='mb-3 grid grid-cols-3 gap-3'>
      {BRAIN_STEPS.map(({ name }, i) => {
        const end = i < 2 ? STEP_AT[(i + 1) as StepIndex] : BRAIN_LOOP
        const fill = clamp01((e - STEP_AT[i as StepIndex]) / (end - STEP_AT[i as StepIndex]))
        return (
          <span key={name} className='flex min-w-0 flex-col gap-2'>
            <span className='relative h-0.5 overflow-hidden rounded-full bg-border'>
              <span className='absolute inset-0 origin-left bg-ring' style={{ transform: `scaleX(${fill})` }} />
            </span>
            <Text
              as='span'
              variant='eyebrow'
              size='2xs'
              leading='none'
              tone={i === step ? 'foreground' : 'muted'}
              className={cn(
                'flex items-center gap-1.5 whitespace-nowrap transition-[color,opacity] duration-300 motion-reduce:transition-none',
                i > 0 && 'justify-center',
                i > step && 'opacity-60'
              )}
            >
              <span className={cn('tabular-nums', i <= step && 'text-ring-ink')}>{`0${i + 1}`}</span>
              {name}
            </Text>
          </span>
        )
      })}
    </span>
  )
}

/** One step of a workflow, at the row's icon size. */
function FlowIcon({ step, lit }: { step: FlowStep; lit: boolean }) {
  if ('agent' in step) return <NamedIcon name={step.agent} size='fill' still={!lit} />
  if ('brand' in step) return <BrandIcon brand={step.brand} className={cn('size-full', step.tone)} />
  const { Icon } = step
  return <Icon aria-hidden className='size-full' strokeWidth={1.6} />
}

/** Step 1: three workflows, each running its steps in turn, any of them writing the same Log. */
function WorkflowStep({ e }: { e: number }) {
  return (
    <span className='flex h-full flex-col'>
      {FLOWS.map((flow, row) => {
        const at = FLOW_AT + row * FLOW_STEP
        const per = (FLOW_STEP * 0.8) / flow.steps.length
        return (
          <span
            key={flow.name}
            className='grid flex-1 grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-x-4 border-t border-border/50'
          >
            <span className='flex min-w-0 flex-col gap-1'>
              <Body>{flow.name}</Body>
              <Small mono>{flow.note}</Small>
            </span>
            <span className='flex items-center justify-end gap-2'>
              {flow.steps.map((step, i) => {
                const lit = e >= at + i * per
                return (
                  <Fragment key={i}>
                    {i > 0 ? (
                      <span
                        className={cn(
                          'h-px w-2.5 transition-colors duration-300 motion-reduce:transition-none',
                          lit ? 'bg-ring' : 'bg-border'
                        )}
                      />
                    ) : null}
                    <span
                      className={cn(
                        'size-6 shrink-0 transition-opacity duration-300 motion-reduce:transition-none',
                        lit ? 'opacity-100' : 'opacity-25'
                      )}
                    >
                      <FlowIcon step={step} lit={lit} />
                    </span>
                  </Fragment>
                )
              })}
            </span>
          </span>
        )
      })}
    </span>
  )
}

/** Step 2: the Log as it is, a terminal writing a line for every event, the newest at the bottom. */
function LogStep({ e }: { e: number }) {
  const written = LOG_LINES.filter((_, i) => e >= LINE_AT + i * LINE_STEP).length
  const shown = LOG_LINES.slice(Math.max(0, written - LINES_SHOWN), written).reverse()
  return (
    <span className='flex h-full flex-col overflow-hidden rounded-lg border border-border/60 bg-muted/40 px-3 py-2.5'>
      <span className='flex items-center justify-between pb-2'>
        <Text as='span' variant='eyebrow' size='2xs' leading='none' className='flex items-center gap-1.5'>
          <span className='size-1.5 rounded-full bg-ring' />
          Vinaya Log
        </Text>
        <Text as='span' size='2xs' family='mono' leading='none' tone='muted' className='flex items-center gap-1.5'>
          <span className='size-1.5 animate-pulse rounded-full bg-success motion-reduce:animate-none' />
          live
        </Text>
      </span>
      <FadeSwap swapKey={written} className='min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start'>
        <Text as='span' size='2xs' family='mono' leading='none' className='flex flex-col justify-start gap-1'>
          {shown.map((line) => (
            <span key={line.time} className='flex gap-2.5 whitespace-nowrap'>
              <span className='text-muted-foreground'>{line.time}</span>
              <span className='text-muted-foreground'>{line.task} ·</span>
              <span className={cn('truncate', line.tone)}>{line.text}</span>
            </span>
          ))}
        </Text>
      </FadeSwap>
    </span>
  )
}

/** Step 3: the Brain reading the Log into its four parts, one after another. */
function BrainStep({ e }: { e: number }) {
  return (
    <span className='grid h-full grid-cols-2 grid-rows-2'>
      {BRAIN_PARTS.map((part, i) => {
        const lit = e >= PART_AT + i * PART_STEP
        return (
          <span
            key={part.id}
            className={cn(
              'flex items-center gap-3 border-t border-border/50 transition-opacity duration-300 motion-reduce:transition-none',
              i % 2 === 1 && 'border-l pl-4',
              lit ? 'opacity-100' : 'opacity-35'
            )}
          >
            <motion.span
              initial={false}
              animate={{ scale: lit ? 1 : 0.85 }}
              transition={{ duration: 0.35, ease: 'easeOut' }}
              className='size-8 shrink-0'
            >
              <NamedIcon name={part.name} size='fill' still={!lit} />
            </motion.span>
            <span className='flex min-w-0 flex-col gap-1.5'>
              <Text as='span' variant='eyebrow' size='2xs' leading='none' tone='accent'>
                {part.verb}
              </Text>
              <Body>{part.name}</Body>
            </span>
          </span>
        )
      })}
    </span>
  )
}

export function BrainLearnsScene() {
  const { e, cycle } = useBrainLoop()
  const step: StepIndex = e >= STEP_AT[2] ? 2 : e >= STEP_AT[1] ? 1 : 0
  return (
    <span aria-hidden='true' className={SCENE}>
      <StepIndicator step={step} e={e} />
      {/* the three rows' height: each step fills it whole, so the frame matches the other scenes' */}
      <FadeSwap swapKey={`${cycle}-${step}`} className='h-40 grid-cols-[minmax(0,1fr)]'>
        <span className='flex h-full flex-col gap-2.5'>
          <Text as='span' size='xs' tone='muted' leading='none' className='truncate'>
            {BRAIN_STEPS[step].line}
          </Text>
          <span className='min-h-0 flex-1'>
            {step === 0 ? <WorkflowStep e={e} /> : step === 1 ? <LogStep e={e} /> : <BrainStep e={e} />}
          </span>
        </span>
      </FadeSwap>
    </span>
  )
}
