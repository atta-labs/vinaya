import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk'
import { emptyPicture, type RecordEvent } from '@harness/workflow/tools/mission-control/picture.ts'
import { reduceRecord } from '@harness/workflow/tools/mission-control/reading.ts'
import { MOCK_REPOSITORY, mockMissionControl, mockTerminal, STORY_ID_PATTERN } from '@vinaya/mission-control'
import { JSDOM } from 'jsdom'
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ConnectionSocket, MissionControlState, RepositoryState } from '@/lib/mission-control/connection'
import { TaskDrawer, TaskPageView } from '@vinaya/ui'
import type { AdviceSessionView, CoverageView, StatusView, TaskView } from '@/lib/mission-control/protocol'
import { taskView } from '@/server/mission-control/projection'
import { BrainAppHeaderView } from '@/ui/header'
import { MissionControlProvider } from './connection-provider'
import {
  ageText,
  boardStatus,
  LiveFeed,
  LiveList,
  MissionControlLiveList,
  MissionControlLiveView,
  pulseOf
} from './live-list'
import { MotionProvider, useMotion } from './motion'

const NOW = Date.parse('2026-11-01T10:30:00.000Z')
const MIN = 60_000

const STARTING = 'Starting. Its first round begins soon.'
const FAILED = 'The start failed before the first round.'

/** Read the same task before its run, after a failed start, or after its first run records. */
function readStart(phase: 'starting' | 'failed' | 'working'): TaskView {
  const event = (
    position: number,
    name: string,
    attributes: Record<string, string | number>,
    kind: RecordEvent['record']['kind'] = 'event'
  ): RecordEvent => {
    const at = NOW - 2 * MIN - 5 + position
    return {
      position,
      receivedAt: at,
      record: {
        kind,
        name,
        traceId: 'run',
        spanId: 'span',
        parentSpanId: null,
        startTime: null,
        time: String(BigInt(at) * 1_000_000n),
        attributes,
        resource: phase === 'failed' ? {} : { [A.osType]: 'darwin' },
        seq: null,
        writerId: null,
        eventId: null,
        provenance: 'reported',
        source: 'test'
      }
    }
  }
  let picture = reduceRecord(
    emptyPicture(),
    event(1, E.commandCompleted, {
      [A.workRef]: '5',
      [A.workTitle]: 'A task that begins',
      [A.action]: 'task_start',
      [A.target]: 'issue:5',
      [A.result]: 'ok'
    })
  )
  if (phase === 'failed')
    picture = reduceRecord(
      picture,
      event(2, E.commandCompleted, { [A.action]: 'cli_command', [A.target]: 'task run', [A.result]: 'error' })
    )
  if (phase === 'working') {
    picture = reduceRecord(picture, event(2, E.runStarted, { [A.workRef]: '5', [A.roundLimit]: 6 }, 'started'))
    picture = reduceRecord(picture, event(3, E.roundStarted, { [A.roundNumber]: 1 }, 'started'))
    picture = reduceRecord(picture, event(4, E.changeOpened, { [A.change]: '17' }))
  }
  const read = picture.tasks[0]
  if (!read) throw new Error('The start record did not produce a task')
  return taskView(read)
}

function task(n: number, over: Partial<TaskView> = {}): TaskView {
  return {
    task: n,
    title: `Task ${n}`,
    state: 'running',
    amber: false,
    reason: null,
    decision: null,
    pr: null,
    prState: null,
    prStateSince: null,
    nowLine: 'Round 1 under way',
    lastSign: NOW - 2 * MIN,
    whoActs: 'developer',
    command: null,
    model: 'opus',
    machine: null,
    reviewerRoles: [],
    attentionSince: null,
    story: [],
    rounds: [],
    tokens: {},
    ...over
  }
}

const LIVE: StatusView = { live: true, connection: 'live', reason: null }
const COMPLETE: CoverageView = { complete: true, limits: [] }

function repo(id: string, tasks: TaskView[], over: Partial<RepositoryState> = {}): RepositoryState {
  return {
    id,
    remote: `acme/${id}`,
    status: LIVE,
    coverage: COMPLETE,
    tasks: Object.fromEntries(tasks.map((t) => [t.task, t])),
    ...over
  }
}

function stateOf(repositories: RepositoryState[], over: Partial<MissionControlState> = {}): MissionControlState {
  return {
    phase: 'open',
    generation: 1,
    repositories: Object.fromEntries(repositories.map((r) => [r.id, r])),
    lastUpdateAt: NOW,
    attempts: 0,
    ...over
  }
}

/** The board and its live feed side by side, as markup: the board opens the feed in a drawer, which a static render never shows. */
const board = (props: {
  state: MissionControlState
  now: number
  repository?: string | null
  ages?: 'unit' | 'seconds'
}) =>
  renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      createElement(LiveList, props),
      createElement(LiveFeed, { state: props.state, repository: props.repository })
    )
  )
const html = (state: MissionControlState) => board({ state, now: NOW })
/** A row's recorded facts as markup: repository, number, model and machine, each its own word. */
const facts = (repository: string, n: number, model: string, machine: string) =>
  `${repository}</span><span>#${n}</span><span>${model}</span><span>${machine}</span>`

describe('the connected list scope', () => {
  const two = stateOf([repo('widgets', [task(7)]), repo('gadgets', [task(8)])])
  const view = (named: string | null, workflow: 'vinaya-strict' | 'superpowers' | 'gsd' = 'vinaya-strict') =>
    renderToStaticMarkup(createElement(MissionControlLiveView, { state: two, named, workflow, now: NOW }))

  it("points the quiet screen's Statistics card into the demo, with the chosen repository", () => {
    const out = renderToStaticMarkup(
      createElement(MissionControlLiveView, {
        state: stateOf([repo('widgets', [task(1, { state: 'needs_a_look' })])]),
        named: 'acme/widgets',
        workflow: 'vinaya-strict',
        pathname: '/demo/mission-control',
        now: NOW
      })
    )
    expect(out).toContain('href="/demo/statistics?repository=acme%2Fwidgets"')
    // Findings and Proposals are built here: each card opens its screen and none says "Soon"
    expect(out).toContain('href="/findings?repository=acme%2Fwidgets"')
    expect(out).toContain('href="/proposals?repository=acme%2Fwidgets"')
    expect(out).not.toContain('Soon')
  })

  it('shows only the first repository by owner/repo when the address names none, or one the launch lacks', () => {
    for (const named of [null, 'acme/none']) {
      const out = view(named)
      expect(out.match(/data-task-row/g)).toHaveLength(1)
      expect(out).toContain('acme/gadgets')
      expect(out).not.toContain('acme/widgets')
    }
    expect(view('acme/widgets')).toContain('acme/widgets')
    expect(view('acme/widgets')).not.toContain('acme/gadgets')
  })

  it('says it does not show Superpowers or GSD tasks, and shows no row under their name', () => {
    for (const [workflow, name] of [
      ['superpowers', 'Superpowers'],
      ['gsd', 'GSD']
    ] as const) {
      const out = view(null, workflow)
      expect(out).toContain('data-board-part="workflow-not-read"')
      expect(out).toContain(`Mission Control does not show ${name} tasks yet`)
      expect(out).not.toContain('data-task-row')
    }
    expect(view(null)).not.toContain('workflow-not-read')
  })
})

describe('the live list rows', () => {
  it('names the repository on every row, so identical task numbers stay distinct', () => {
    const out = html(stateOf([repo('widgets', [task(7)]), repo('gadgets', [task(7)])]))
    expect(out).toContain('acme/widgets')
    expect(out).toContain('acme/gadgets')
    expect(out.match(/data-task-row/g)).toHaveLength(2)
  })

  it('shows the recorded title, or the task by its number when none was recorded', () => {
    const out = html(stateOf([repo('widgets', [task(1, { title: 'Ship it' }), task(2, { title: null })])]))
    expect(out).toContain('Ship it')
    const untitled = out.split('data-task="2"')[1] ?? ''
    expect(untitled).toContain('data-cell="title"')
    expect(untitled).toContain('>Task 2</span>')
    expect(untitled).toContain(facts('acme/widgets', 2, 'opus', 'machine unknown'))
  })

  it('lays the row out left to right: state icon, title and label, rounds, pull request, now-line, last sign', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(3, {
            state: 'ready_to_merge',
            pr: 42,
            prState: 'approved',
            model: 'opus',
            rounds: [round(1, [{ seat: 'developer', state: 'done' }])]
          })
        ])
      ])
    )
    const row = out.split('data-task-row')[1] ?? ''
    const at = (needle: string) => row.indexOf(needle)
    const order = [
      'data-state-icon="ready_to_merge"',
      'data-cell="title"',
      'data-round-cell',
      'data-pr-icon="approved"',
      'data-cell="now"',
      'data-cell="last-sign"'
    ]
    const positions = order.map(at)
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    // the state is named on hover and to assistive technology, with no word beside the icon
    expect(row).toContain('title="Ready to merge"')
    expect(row).toContain(facts('acme/widgets', 3, 'opus', 'machine unknown'))
    expect(row).toContain('Round 1 under way')
    expect(row).toContain('ready unknown')
    expect(row).not.toContain('confidence')
  })

  it('breaks the text about now inside its column, in both row layouts', () => {
    const word = 'developer_turn_'.repeat(8)
    const state = stateOf([repo('widgets', [task(3, { nowLine: word })])])
    for (const compact of [false, true]) {
      const out = renderToStaticMarkup(createElement(LiveList, { state, now: NOW, compact }))
      const now = out.match(/<p[^>]*data-cell="now"[^>]*>/)?.[0] ?? ''
      expect(now).toContain('wrap-anywhere')
      // the compact row is the one with a clamp, so both layouts are drawn
      expect(now.includes('line-clamp-2')).toBe(compact)
    }
  })

  it('says unknown for what is missing', () => {
    const unknown = html(stateOf([repo('widgets', [task(3, { model: null, pr: null, lastSign: 0 })])]))
    expect(unknown).toContain('model unknown')
    expect(unknown).toContain('data-pr-icon="none"')
    expect(unknown).toContain('data-cell="last-sign"')
    expect(unknown).toContain('>unknown<')
    expect(unknown).not.toContain('0s ago')
  })
})

const round = (n: number, seats: { seat: string; state: TaskView['rounds'][number]['seats'][number]['state'] }[]) => ({
  n,
  startedAt: null,
  endedAt: null,
  wallMs: null,
  outcome: null,
  checksGreen: null,
  agents: {},
  seats,
  confidence: null,
  reviewers: [],
  findings: null
})

const unstartedAdvice: AdviceSessionView = {
  state: 'not_started',
  agent: null,
  model: null,
  startedAt: null,
  endedAt: null,
  durationMs: null,
  inputTokens: null,
  outputTokens: null,
  cacheReadInputTokens: null,
  outcome: null,
  reason: null
}

it.each([
  ['working', null, 'not_started', null, 'working', 'not started'],
  ['done', 'ruling', 'working', null, 'done', 'working'],
  ['done', 'ruling', 'done', 'holds', 'done', 'done'],
  ['done', 'ruling', 'done', 'not_proven', 'done', 'changes requested'],
  ['no_word', null, 'not_started', null, 'no word back', 'not started']
] as const)(
  'draws every asked question under its round for %s / %s / %s / %s',
  (a, answer, c, check, advisor, checker) => {
    const base = round(1, [
      { seat: 'developer', state: 'done' },
      { seat: 'code-reviewer', state: 'done' }
    ])
    const entry = {
      asked: true,
      open: true,
      reason: null,
      decision: null,
      advisor: { ...unstartedAdvice, state: a, outcome: answer },
      checker: { ...unstartedAdvice, state: c, outcome: check }
    }
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, {
            rounds: [{ ...base, advice: [entry, { ...entry, open: false, advisor: unstartedAdvice }] }]
          })
        ])
      ])
    )
    // both asked questions, in order; the check only where one ran
    expect([...out.matchAll(/data-mark="([\w-]+)"/g)].map((m) => m[1])).toEqual([
      'developer',
      'reviewer',
      'advisor',
      ...(c === 'not_started' ? [] : ['advice-check']),
      'advisor',
      ...(c === 'not_started' ? [] : ['advice-check'])
    ])
    expect(out).toContain(`aria-label="Advisor: ${advisor}"`)
    expect(out).toContain(`title="Advisor: ${advisor}"`)
    expect(out.includes(`aria-label="Advice check: ${checker}"`)).toBe(c !== 'not_started')
    expect(out.includes(`title="Advice check: ${checker}"`)).toBe(c !== 'not_started')
  }
)

it('keeps earlier questions and leaves out a pause that did not ask the Advisor', () => {
  const base = round(1, [{ seat: 'developer', state: 'done' }])
  const entry = {
    asked: true,
    open: false,
    reason: null,
    decision: null,
    advisor: unstartedAdvice,
    checker: unstartedAdvice
  }
  const out = html(
    stateOf([
      repo('widgets', [
        task(1, {
          rounds: [
            {
              ...base,
              advice: [
                { ...entry, advisor: { ...unstartedAdvice, state: 'no_word' } },
                { ...entry, advisor: { ...unstartedAdvice, state: 'done', outcome: 'person' } },
                { ...entry, asked: false, open: true, reason: 'person_only' }
              ]
            }
          ]
        })
      ])
    ])
  )
  expect(out.match(/data-advice-trail/g)).toHaveLength(2)
  expect(out).toContain('Advisor gave no answer')
  expect(out).toContain('Advisor proposed no ruling')
  expect(out).not.toContain('data-mark="advice-check"')
})

it('keeps the original round markup and station widths on older task views', () => {
  const base = round(1, [
    { seat: 'developer', state: 'done' },
    { seat: 'security', state: 'not_started' }
  ])
  const draw = (view: TaskView['rounds'][number]) => html(stateOf([repo('widgets', [task(1, { rounds: [view] })])]))
  const before = draw(base)
  expect(before).toBe(draw({ ...base, advice: [] }))
  expect(before).toBe(
    draw({
      ...base,
      advice: [
        {
          asked: false,
          open: true,
          reason: 'daily_limit',
          decision: null,
          advisor: unstartedAdvice,
          checker: unstartedAdvice
        }
      ]
    })
  )
  const stations = before.match(/<span[^>]*data-slot="station-tile"[^>]*>/g) ?? []
  expect(stations.slice(0, 2).map((station) => station.match(/\bsize-13\b/)?.[0])).toEqual(['size-13', 'size-13'])
  expect([...before.matchAll(/data-mark="([\w-]+)"/g)].map((m) => m[1])).toEqual(['developer', 'security-reviewer'])
})

describe('seat glyphs', () => {
  it('gives each known seat its mark and an unnamed seat the plain dot with its name underneath', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, {
            rounds: [
              round(1, [
                { seat: 'developer', state: 'done' },
                { seat: 'code-reviewer', state: 'done' },
                { seat: 'security', state: 'working' },
                { seat: 'accessibility', state: 'not_started' }
              ])
            ]
          })
        ])
      ])
    )
    const marks = [...out.matchAll(/data-mark="([\w-]+)"/g)].map((m) => m[1])
    expect(marks).toEqual(['developer', 'reviewer', 'security-reviewer', 'dot'])
    expect(out).toContain('>accessibility</span>')
  })

  it('tells all seven states apart by tint, line and wash, and by a text equivalent', () => {
    const states = [
      'not_started',
      'working',
      'done',
      'changes_requested',
      'needs_you',
      'no_word',
      'no_verdict'
    ] as const
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, {
            rounds: [
              round(
                1,
                states.map((state) => ({ seat: 'developer', state }))
              )
            ]
          })
        ])
      ])
    )
    const glyphs = out.match(/<span[^>]*data-glyph=""[^>]*>/g) ?? []
    expect(glyphs).toHaveLength(7)
    // no ring around the agent icon: the state is its tint, its line and its wash, and the words on hover
    expect(out).not.toContain('data-ring')
    const signature = glyphs.map((g) => g.match(/class="([^"]*)"/)?.[1] ?? '')
    expect(new Set(signature).size).toBe(7)
    for (const label of [
      'not started',
      'working',
      'done',
      'changes requested',
      'needs a person',
      'no word back',
      'finished, no verdict recorded'
    ]) {
      expect(out).toContain(`aria-label="developer: ${label}"`)
    }
  })

  it('draws each recorded round in order, numbered, with its time and outcome, and the rounds the limit still allows', () => {
    const rounds = [2, 1].map((n) => ({
      ...round(n, [{ seat: 'developer', state: 'done' as const }]),
      wallMs: n * MIN,
      outcome: n === 1 ? ('changes_requested' as const) : ('green' as const)
    }))
    const out = html(stateOf([repo('widgets', [task(1, { rounds, roundLimit: 6 })])]))
    expect([...out.matchAll(/data-round-label="(\d+)"/g)].map((m) => m[1])).toEqual(['1', '2'])
    expect(out).toContain('1m 00s')
    expect(out).toContain('Changes requested')
    expect(out).toContain('Green')
    expect(out).toContain('4 rounds left')
    expect(out).toContain('Round 2 of 6,')
    expect(html(stateOf([repo('widgets', [task(1, { rounds })])]))).toContain('round limit unknown')
    expect(html(stateOf([repo('widgets', [task(1)])]))).toContain('No round yet')
    const merged = task(1, { rounds, roundLimit: 6, state: 'merged', prState: 'merged', prStateSince: NOW })
    expect(html(stateOf([repo('widgets', [merged])]))).not.toContain('rounds left')
    // identity (state icon, title) comes before the rounds
    const row = out.slice(out.indexOf('data-task-row'))
    expect(row.indexOf('data-state-icon')).toBeLessThan(row.indexOf('data-round-cell'))
    expect(row.indexOf('data-cell="title"')).toBeLessThan(row.indexOf('data-round-cell'))
  })

  it('keeps a round with no seat recorded as an empty station, and offers the decision only to a waiting task', () => {
    const waiting = task(1, { state: 'needs_you', rounds: [round(1, [])] })
    const out = html(stateOf([repo('widgets', [waiting])]))
    expect(out).toContain('data-round-cell=""')
    expect(out).toContain('data-slot="station-tile"')
    expect(out).toContain('Waiting on you')
    expect(out).toContain('See the decision')
    expect(html(stateOf([repo('widgets', [task(1)])]))).not.toContain('See the decision')
  })

  it('shows the whole of a long title, never cut, and offers the recorded one on hover', () => {
    const long = 'A'.repeat(90)
    const out = html(stateOf([repo('widgets', [task(1, { title: long })])]))
    expect(out).toContain(`title="${long}"`)
    expect(out).toContain(`>${long}</span>`)
    expect(out.slice(out.indexOf('data-cell="title"'), out.indexOf(long))).not.toContain('truncate')
  })
})

describe('pull request icon and leaving rows', () => {
  it('is dashed with none, grey in review, green when approved, purple when merged, grey when closed', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, { pr: 1, prState: 'in_review' }),
          task(2, { pr: 2, prState: 'approved' }),
          task(3, { pr: 3, prState: 'merged', state: 'merged', prStateSince: NOW - MIN }),
          task(4, { pr: 4, prState: 'closed', state: 'closed', prStateSince: NOW - MIN })
        ])
      ])
    )
    const inks = {
      in_review: 'text-muted-foreground',
      approved: 'text-success',
      merged: 'text-chart-5',
      closed: 'text-muted-foreground'
    }
    for (const [state, ink] of Object.entries(inks))
      expect(out).toMatch(new RegExp(`data-pr-icon="${state}" class="[^"]*${ink}`))
    expect(html(stateOf([repo('widgets', [task(1, { pr: null, prState: null })])]))).toContain('border-dashed')
  })

  it('keeps a merged or closed row for one hour after its own record, then drops it', () => {
    const merged = (n: number, since: number | null, lastSign: number) =>
      task(n, { state: 'merged', prState: 'merged', prStateSince: since, lastSign })
    const out = html(
      stateOf([
        repo('widgets', [
          merged(1, NOW - 59 * MIN, NOW - 2 * 60 * MIN),
          merged(2, NOW - 61 * MIN, NOW - MIN),
          { ...merged(3, NOW - 61 * MIN, NOW), state: 'closed', prState: 'closed' }
        ])
      ])
    )
    const kept = [...out.matchAll(/data-task="(\d+)"/g)].map((m) => m[1])
    expect(kept).toEqual(['1'])
  })
})

describe('last sign and motion', () => {
  it('is amber when the task says amber, red when presumed dead, and never worked out by the page', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, { amber: true, lastSign: NOW - 60 * MIN }),
          task(2, { state: 'presumed_dead' }),
          task(3, { lastSign: NOW - 600 * MIN })
        ])
      ])
    )
    const tones = [...out.matchAll(/data-last-sign-tone="(\w+)"/g)].map((m) => m[1])
    // task 2's state ranks first, then 1 and 3 by number: red, amber, none (a long silence the server did not flag)
    expect(tones).toEqual(['red', 'amber', 'none'])
  })

  it('moves only the working glyph and the running dots, and the pause switch stops both', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const g = globalThis as Record<string, unknown>
    const saved = {
      window: g.window,
      document: g.document,
      IS: g.IS_REACT_ACT_ENVIRONMENT,
      MutationObserver: g.MutationObserver,
      ResizeObserver: g.ResizeObserver,
      requestAnimationFrame: g.requestAnimationFrame,
      cancelAnimationFrame: g.cancelAnimationFrame,
      getComputedStyle: g.getComputedStyle,
      HTMLElement: g.HTMLElement,
      Node: g.Node,
      Element: g.Element
    }
    // The header's colour switch draws on a canvas; the test only needs it not to throw.
    const noop = new Proxy({}, { get: () => () => {} })
    dom.window.HTMLCanvasElement.prototype.getContext = (() => noop) as never
    g.window = dom.window
    g.document = dom.window.document
    g.MutationObserver = dom.window.MutationObserver
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    g.requestAnimationFrame = () => 0
    g.cancelAnimationFrame = () => {}
    g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
    g.HTMLElement = dom.window.HTMLElement
    g.Node = dom.window.Node
    g.Element = dom.window.Element
    g.IS_REACT_ACT_ENVIRONMENT = true
    try {
      const container = dom.window.document.getElementById('root') as HTMLElement
      const root = createRoot(container)
      const state = stateOf([
        repo('widgets', [
          task(1, {
            state: 'running',
            rounds: [
              round(1, [
                { seat: 'developer', state: 'working' },
                { seat: 'code-reviewer', state: 'done' },
                { seat: 'security', state: 'needs_you' }
              ])
            ]
          })
        ])
      ])
      const Board = () => {
        const motion = useMotion()
        return createElement(
          'div',
          null,
          createElement(BrainAppHeaderView, {
            state,
            pathname: '/',
            chosen: null,
            onChoose: () => {},
            workflow: 'vinaya-strict',
            onChooseWorkflow: () => {},
            paused: motion.paused,
            onPause: motion.setPaused
          }),
          createElement(LiveList, { state, now: NOW })
        )
      }
      await act(async () => root.render(createElement(MotionProvider, null, createElement(Board))))
      // the working glyph pulses and the running state icon's heartbeat moves; the pause switch stops both
      expect(container.querySelectorAll('[data-glyph][data-pulse]')).toHaveLength(1)
      expect(
        container.querySelector('[data-task-row] [data-state-icon="running"]')?.getAttribute('data-state-motion')
      ).toBe('moving')
      expect(container.innerHTML.match(/motion-safe:animate-pulse/g)).toHaveLength(1)
      const look = container.querySelector('[data-header-control="look"]') as HTMLElement
      await act(async () => look.click())
      const toggle = dom.window.document.querySelector('[data-board-control="motion"]') as HTMLElement
      await act(async () => toggle.click())
      expect(container.querySelector('[data-board-status]')?.getAttribute('data-motion')).toBe('paused')
      expect(container.querySelectorAll('[data-glyph][data-pulse]')).toHaveLength(0)
      expect(
        container.querySelector('[data-task-row] [data-state-icon="running"]')?.getAttribute('data-state-motion')
      ).toBe('still')
      expect(container.innerHTML).not.toContain('motion-safe:animate-pulse')
      await act(async () => root.unmount())
    } finally {
      g.window = saved.window
      g.document = saved.document
      g.MutationObserver = saved.MutationObserver
      g.ResizeObserver = saved.ResizeObserver
      g.requestAnimationFrame = saved.requestAnimationFrame
      g.cancelAnimationFrame = saved.cancelAnimationFrame
      g.getComputedStyle = saved.getComputedStyle
      g.HTMLElement = saved.HTMLElement
      g.Node = saved.Node
      g.Element = saved.Element
      g.IS_REACT_ACT_ENVIRONMENT = saved.IS
    }
  })

  it('orders rows by the state rank the server uses, then repository, then task number', () => {
    const out = html(
      stateOf([
        repo('widgets', [task(2, { state: 'running' }), task(1, { state: 'needs_you' })]),
        repo('gadgets', [task(1, { state: 'running' })])
      ])
    )
    const order = [...out.matchAll(/data-repository="(\w+)" data-task="(\d+)" data-state="(\w+)"/g)].map((m) =>
      m.slice(1).join(':')
    )
    expect(order).toEqual(['widgets:1:needs_you', 'gadgets:1:running', 'widgets:2:running'])
  })

  it('shows no branch field and no heading of its own', () => {
    const out = html(stateOf([repo('widgets', [task(1)])]))
    expect(out).not.toContain('data-board-field="branch"')
    expect(out).not.toContain('<h1')
    // the motion switch lives in the top bar's About, never on the board
    expect(out).not.toContain('data-board-control="motion"')
  })
})

const countsOf = (out: string) =>
  [...out.matchAll(/data-count="(\w+)"[^>]*>.*?data-slot="stat-value"[^>]*>(\d+)</g)].map((m) => `${m[1]}:${m[2]}`)

describe('the counts bar', () => {
  it('shows six counts, those with something first, with no count for merged or closed', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, { state: 'ready_to_merge' }),
          task(2, { state: 'needs_you' }),
          task(3, { state: 'merged' }),
          task(4, { state: 'running' }),
          task(5, { state: 'running' }),
          task(6, { state: 'closed' }),
          task(7, { state: 'needs_a_look' })
        ])
      ])
    )
    expect(countsOf(out)).toEqual([
      'needs_you:1',
      'running:2',
      'needs_a_look:1',
      'ready_to_merge:1',
      'stopped_itself:0',
      'presumed_dead:0'
    ])
    expect(out).not.toContain('data-count="merged"')
    expect(out.indexOf('needs you')).toBeLessThan(out.indexOf('ready to merge'))
  })

  it('makes "needs you" the only bright block, and reads 0 in grey when none need you', () => {
    const some = html(stateOf([repo('widgets', [task(1, { state: 'needs_you' })])]))
    expect(some.match(/data-bright/g)).toHaveLength(1)
    expect(some).toMatch(/data-count="needs_you"[^>]*data-bright=""/)
    const none = html(stateOf([repo('widgets', [task(1)])]))
    expect(none).not.toContain('data-bright')
    expect(countsOf(none)).toContain('needs_you:0')
    expect(none).not.toMatch(/data-count="needs_you"[^>]*bg-warning/)
  })
})

describe('the quiet screen', () => {
  it('keeps the screen under an opened task, and gives the whole board when asked', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const saved = { window: globalThis.window, Node: globalThis.Node, document: globalThis.document }
    Object.assign(globalThis, {
      window: dom.window,
      Node: dom.window.Node,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true
    })
    try {
      const container = dom.window.document.getElementById('root') as HTMLElement
      const root = createRoot(container)
      const state = stateOf([repo('widgets', [task(1, { state: 'needs_a_look' })])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW, quietScreen: true })))
      const quiet = () => container.querySelector('[data-slot="quiet-board"]')
      expect(quiet()).not.toBeNull()
      const whole = Array.from(container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('Show the whole board')
      ) as HTMLButtonElement
      await act(async () => whole.click())
      expect(quiet()).toBeNull()
      expect(container.querySelector('[data-task-row]')).not.toBeNull()
      await act(async () => root.unmount())
    } finally {
      Object.assign(globalThis, saved, { IS_REACT_ACT_ENVIRONMENT: undefined })
      dom.window.close()
    }
  })
})

describe('choosing a count', () => {
  it("shows only that state's rows, every row again when pressed twice, and never a count of zero", async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const saved = { window: globalThis.window, Node: globalThis.Node, document: globalThis.document }
    Object.assign(globalThis, {
      window: dom.window,
      Node: dom.window.Node,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true
    })
    try {
      const container = dom.window.document.getElementById('root') as HTMLElement
      const root = createRoot(container)
      const state = stateOf([
        repo('widgets', [
          task(5, { state: 'needs_you', attentionSince: NOW - MIN }),
          task(6, { state: 'running' }),
          task(7, { state: 'running' })
        ])
      ])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW })))
      const rows = () =>
        Array.from(container.querySelectorAll('[data-task-row]'), (row) => row.getAttribute('data-task'))
      const running = () => container.querySelector('[data-count="running"]') as HTMLElement
      expect(rows()).toEqual(['5', '6', '7'])
      await act(async () => running().click())
      expect(rows()).toEqual(['6', '7'])
      expect(running().getAttribute('aria-pressed')).toBe('true')
      expect(countsOf(container.innerHTML)).toContain('needs_you:1')
      await act(async () => running().click())
      expect(rows()).toEqual(['5', '6', '7'])
      // A count of zero is no filter: it cannot be pressed.
      const dead = container.querySelector('[data-count="presumed_dead"]') as HTMLButtonElement
      expect(dead.disabled).toBe(true)
      await act(async () => dead.click())
      expect(rows()).toEqual(['5', '6', '7'])
      // A pressed count that falls to zero lets go, and the board shows every task again.
      await act(async () => running().click())
      const moved = stateOf([
        repo('widgets', [
          task(5, { state: 'needs_you', attentionSince: NOW - MIN }),
          task(6, { state: 'ready_to_merge' }),
          task(7, { state: 'ready_to_merge' })
        ])
      ])
      await act(async () => root.render(createElement(LiveList, { state: moved, now: NOW })))
      expect(rows()).toEqual(['5', '6', '7'])
      expect(running().getAttribute('aria-pressed')).not.toBe('true')
      await act(async () => root.unmount())
    } finally {
      Object.assign(globalThis, saved)
      dom.window.close()
    }
  })
})

describe('the waiting strip', () => {
  it('is gone: the NEEDS YOU count and the rows already say who waits on you', () => {
    const out = html(stateOf([repo('widgets', [task(5, { state: 'needs_you', attentionSince: NOW - MIN })])]))
    expect(out).not.toContain('data-chip')
    expect(out).not.toContain('WAITING ON YOU')
    expect(out).toContain('data-task="5"')
  })
})

const head = (state: MissionControlState, over: { chosen?: string | null; pathname?: string } = {}) =>
  renderToStaticMarkup(
    createElement(BrainAppHeaderView, {
      state,
      pathname: over.pathname ?? '/',
      chosen: over.chosen ?? null,
      onChoose: () => {},
      workflow: 'vinaya-strict',
      onChooseWorkflow: () => {}
    })
  )

describe('the header', () => {
  it('shows the Vinaya Brain mark, the screens in order as links, and the live state', () => {
    const out = head(stateOf([repo('widgets', [task(1)])], { lastUpdateAt: NOW - 30_000 }))
    expect(out).toContain('aria-label="Vinaya Brain"')
    const labels = ['Mission Control', 'Statistics', 'Findings', 'Proposals', 'Configuration'].map((l) =>
      out.indexOf(`>${l}<`)
    )
    expect(labels.every((i) => i > 0)).toBe(true)
    expect(labels).toEqual([...labels].sort((x, y) => x - y))
    expect(out).not.toContain('data-screen-soon')
    expect(out).toContain('href="/findings')
    expect(out).toContain('href="/proposals')
    expect(out).not.toContain('Milestones')
    expect(out).not.toMatch(/All\s+repositories/)
    expect(out).toContain('data-pulse="live"')
    expect(out).toContain('live · 10:29:30 UTC')
    expect(out).not.toContain('data-header-control="repository-filter"')
  })

  it('keeps the chosen repository in every screen link', () => {
    const out = head(stateOf([repo('widgets', [task(1)])]), { chosen: 'acme/widgets' })
    expect(out).toContain('href="/statistics?repository=acme%2Fwidgets"')
    expect(out).toContain('href="/?repository=acme%2Fwidgets"')
  })

  it('reads "reconnecting" with the kept time when the connection drops, rows kept', () => {
    const state = stateOf([repo('widgets', [task(1, { state: 'needs_you', attentionSince: NOW - MIN })])], {
      phase: 'reconnecting',
      attempts: 2,
      lastUpdateAt: NOW - 90_000
    })
    const out = head(state)
    expect(out).toContain('reconnecting · 10:28:30 UTC')
    expect(out).toContain('data-pulse="down"')
    expect(html(state)).toContain('data-task-row')
    expect(html(state)).toContain('data-task="1"')
  })

  it('keeps ages counting while the connection is down', () => {
    const state = stateOf([repo('widgets', [task(1, { state: 'needs_you', attentionSince: NOW - MIN })])], {
      phase: 'reconnecting'
    })
    const later = board({ state, now: NOW + 4 * MIN })
    expect(later).toContain('waiting 5m')
  })

  it('never calls an open socket live when the Log is not', () => {
    const out = head(
      stateOf([repo('widgets', [], { status: { live: false, connection: 'catching-up', reason: null } })])
    )
    expect(out).not.toContain('data-pulse="live"')
    expect(out).toContain('catching up')
    expect(head(stateOf([], { phase: 'connecting', lastUpdateAt: null }))).toContain('data-pulse="idle"')
  })

  it('says the update time is unknown before any update', () => {
    expect(head(stateOf([], { phase: 'reconnecting', lastUpdateAt: null }))).toContain('reconnecting · unknown')
  })
})

describe('a Log that holds no task yet', () => {
  const UNSTARTED: StatusView = { ...LIVE, holdsNoTask: true }
  const drawn = (repositories: RepositoryState[]) =>
    renderToStaticMarkup(
      createElement(LiveList, { state: stateOf(repositories), now: NOW, quietScreen: true, keepView: true })
    )

  it('shows one screen when the Log holds no task yet: how to start the first one, with either agent', () => {
    const out = drawn([repo('widgets', [], { status: UNSTARTED })])
    expect(out).toContain('data-board-empty="no-task-yet"')
    expect(out).toContain('The Log holds no task yet')
    expect(out).toContain('write what you want in a document')
    expect(out).toContain('vinaya build &lt;document&gt; --agent claude')
    expect(out).toContain('vinaya build &lt;document&gt; --agent codex')
    expect(out).not.toContain('data-count=')
    expect(out).not.toContain('running: not known')
    expect(out).not.toContain('data-slot="quiet-board"')
    expect(out).not.toContain('No task is on the board')
    expect(out).not.toContain('Reconnect')
    expect(out).not.toContain('cannot be read')
  })

  it('takes the place of the empty board too, where the Log holds no task yet and no quiet screen is asked', () => {
    const out = html(stateOf([repo('widgets', [], { status: UNSTARTED })]))
    expect(out).toContain('data-board-empty="no-task-yet"')
    expect(out).not.toContain('No task is on the board')
    expect(out).not.toContain('data-count=')
  })

  it('shows it for several repositories only when every one of them holds no task yet', () => {
    const none = repo('widgets', [], { status: UNSTARTED })
    expect(drawn([none, repo('gadgets', [], { status: UNSTARTED })])).toContain('no-task-yet')
    expect(drawn([none, repo('gadgets', [task(8)])])).not.toContain('no-task-yet')
    // read, with its tasks long gone from the board
    expect(drawn([none, repo('gadgets', [])])).not.toContain('no-task-yet')
  })

  it('does not say the Log holds no task yet while it cannot be reached: it cannot be read, as before', () => {
    const lost = { live: false, connection: 'unavailable' as const, reason: 'the server cannot be reached' }
    const out = drawn([repo('widgets', [], { status: lost })])
    expect(out).toContain('The Log cannot be read')
    expect(out).not.toContain('no-task-yet')
    const dropped = renderToStaticMarkup(
      createElement(LiveList, {
        state: stateOf([repo('widgets', [], { status: UNSTARTED })], { phase: 'reconnecting' }),
        now: NOW
      })
    )
    expect(dropped).not.toContain('no-task-yet')
  })
})

describe('what the page says about its connection', () => {
  const kind = (state: MissionControlState) => boardStatus(state).kind

  it('shows no connection section when the Log is live: the header already says so', () => {
    const live = html(stateOf([repo('widgets', [task(1)])]))
    expect(live).not.toContain('data-board-part="status"')
    const down = html(stateOf([repo('widgets', [task(1)])], { phase: 'reconnecting' }))
    expect(down).toContain('data-board-part="status"')
  })

  it('is connecting before the first snapshot, never an empty board', () => {
    const state = stateOf([], { phase: 'connecting', lastUpdateAt: null })
    expect(kind(state)).toBe('connecting')
    expect(html(state)).not.toContain('No task is on the board')
    expect(html(state)).toContain('data-board-empty="connecting"')
  })

  it('is catching up while the repository is read, and empty only once it is live and complete', () => {
    const catching = stateOf([
      repo('widgets', [], { status: { live: false, connection: 'catching-up', reason: null } })
    ])
    expect(kind(catching)).toBe('catching-up')
    expect(html(catching)).not.toContain('No task is on the board')
    const empty = stateOf([repo('widgets', [])])
    expect(kind(empty)).toBe('empty')
    expect(html(empty)).toContain('No task is on the board.')
    expect(html(empty)).toContain('data-board-empty="empty"')
  })

  it('listens only while nothing runs: on an empty board, and under tasks that are stuck', () => {
    const listens = (tasks: TaskView[]) => html(stateOf([repo('widgets', tasks)])).includes('data-slot="listening"')
    expect(listens([])).toBe(true)
    expect(listens([task(1, { state: 'presumed_dead' })])).toBe(true)
    expect(listens([task(1)])).toBe(false)
    expect(html(stateOf([], { phase: 'connecting', lastUpdateAt: null }))).not.toContain('data-slot="listening"')
  })

  it('draws the quiet screen only when asked and nothing runs: what waits, what was merged, what comes', () => {
    const quietly = (tasks: TaskView[]) =>
      renderToStaticMarkup(
        createElement(LiveList, { state: stateOf([repo('widgets', tasks)]), now: NOW, quietScreen: true })
      )
    const merged = task(2, { state: 'merged', prState: 'merged', prStateSince: NOW - 3 * MIN })
    const out = quietly([task(1, { state: 'needs_a_look' }), merged])
    expect(out).toContain('data-slot="quiet-board"')
    expect(out).toContain('No worker coding now')
    expect(out).toContain('data-quiet-merged="2"')
    expect(out).toContain('data-quiet-door="findings"')
    expect(out).toContain('data-quiet-door="proposals"')
    expect(out).toContain('data-quiet-door="statistics"')
    // the waiting rows say each task's state, so the screen repeats no counts
    expect(out).not.toContain('data-count=')
    expect(out).not.toContain('Board view')
    expect(quietly([task(1)])).not.toContain('data-slot="quiet-board"')
    expect(html(stateOf([repo('widgets', [])]))).not.toContain('data-slot="quiet-board"')
  })

  it('says every task left once each has outlived its hour, never that none was received', () => {
    const merged = task(1, { state: 'merged', prState: 'merged', prStateSince: NOW - 61 * MIN })
    const out = html(stateOf([repo('widgets', [merged])]))
    expect(out).toContain('data-board-empty="aged-off"')
    expect(out).toContain('Every task received has left the board.')
    expect(out).toContain('leaves one hour after it ends')
    expect(out).not.toContain('No task is on the board')
    expect(out).not.toContain('No tasks received')
  })

  it('prints no count of a Log it has not read, and a real zero once it has', () => {
    const unread = html(stateOf([], { phase: 'connecting', lastUpdateAt: null }))
    expect(countsOf(unread)).toEqual([])
    expect(unread).toContain('aria-label="running: not known"')
    expect(countsOf(html(stateOf([repo('widgets', [])])))).toHaveLength(6)
  })

  it('offers to reconnect once the page stopped trying, and a click asks for it', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const { requestAnimationFrame, cancelAnimationFrame } = globalThis
    const saved = {
      window: globalThis.window,
      Node: globalThis.Node,
      document: globalThis.document,
      requestAnimationFrame,
      cancelAnimationFrame
    }
    Object.assign(globalThis, {
      window: dom.window,
      Node: dom.window.Node,
      document: dom.window.document,
      // a press that moves the focus asks for a frame; this test needs none drawn
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      IS_REACT_ACT_ENVIRONMENT: true
    })
    try {
      const container = dom.window.document.getElementById('root') as HTMLElement
      const root = createRoot(container)
      let asked = 0
      const state = stateOf([repo('widgets', [task(1)])], { phase: 'failed', attempts: 21 })
      await act(async () => root.render(createElement(LiveList, { state, now: NOW, onRetry: () => (asked += 1) })))
      const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Reconnect')
      await act(async () => button?.click())
      expect(asked).toBe(1)
      // the page tries again and withdraws the offer: the same button stays, busy, with the focus it had
      button?.focus()
      const trying = stateOf([repo('widgets', [task(1)])], { phase: 'connecting', attempts: 0 })
      await act(async () => root.render(createElement(LiveList, { state: trying, now: NOW, onRetry: () => {} })))
      expect(button?.isConnected).toBe(true)
      expect(button?.getAttribute('aria-busy')).toBe('true')
      expect(dom.window.document.activeElement).toBe(button as Element)
      // connected, there is nothing left to say
      const open = stateOf([repo('widgets', [task(1)])])
      await act(async () => root.render(createElement(LiveList, { state: open, now: NOW, onRetry: () => {} })))
      expect(button?.isConnected).toBe(false)
      // the focus the button had stays on the board, not at the top of the page
      const kept = dom.window.document.activeElement
      expect(kept).toBe(container.querySelector('[data-board-part="board"]'))
      expect(kept?.getAttribute('aria-label')).toBe('Board')
      await act(async () => root.unmount())
    } finally {
      Object.assign(globalThis, saved)
      dom.window.close()
    }
  })

  it('is live with rows', () => {
    expect(kind(stateOf([repo('widgets', [task(1)])]))).toBe('live')
  })

  it('is source-limited when the coverage declares a limit, and then no empty claim is made', () => {
    const limited = stateOf([
      repo('widgets', [], {
        coverage: { complete: false, limits: [{ kind: 'opening-limited', detail: 'started at 5000' }] }
      })
    ])
    expect(kind(limited)).toBe('source-limited')
    const out = html(limited)
    expect(out).toContain('No recent task on the board')
    expect(out).not.toContain('No task is on the board')
  })

  it('shows no notice and a live dot when only older records were left out, and no live dot when it is not followed', () => {
    const coverage = { complete: false, limits: [{ kind: 'opening-limited' as const, detail: 'started at 5000' }] }
    const limited = stateOf([repo('widgets', [task(1)], { coverage })])
    expect(html(limited)).not.toContain('started at 5000')
    expect(html(limited)).not.toContain('data-board-part="status"')
    expect(pulseOf(limited, boardStatus(limited)).tone).toBe('live')
    const behind = stateOf([
      repo('widgets', [task(1)], { coverage, status: { live: false, connection: 'live', reason: null } })
    ])
    expect(pulseOf(behind, boardStatus(behind)).tone).toBe('working')
  })

  it('is live while a task runs, quiet when nothing does, and updating while it catches up', () => {
    const tone = (state: MissionControlState) => pulseOf(state, boardStatus(state)).tone
    expect(tone(stateOf([repo('widgets', [task(1)])]))).toBe('live')
    expect(tone(stateOf([repo('widgets', [])]))).toBe('quiet')
    expect(tone(stateOf([repo('widgets', [task(1, { state: 'needs_you' })])]))).toBe('quiet')
    const status = { live: false, connection: 'catching-up', reason: null } as const
    expect(tone(stateOf([repo('widgets', [], { status })]))).toBe('updating')
  })

  it('names a refused credential apart from an unreachable source', () => {
    const refused = stateOf([
      repo('widgets', [], { status: { live: false, connection: 'unavailable', reason: 'the server answered 401' } })
    ])
    expect(kind(refused)).toBe('credential-failure')
    const down = stateOf([
      repo('widgets', [], { status: { live: false, connection: 'unavailable', reason: 'connection refused' } })
    ])
    expect(kind(down)).toBe('disconnected')
  })

  it('keeps the rows and says disconnected when the browser or the upstream drops', () => {
    for (const state of [
      stateOf([repo('widgets', [task(1)])], { phase: 'reconnecting', attempts: 1 }),
      stateOf([repo('widgets', [task(1)])], { phase: 'failed', attempts: 21 }),
      stateOf([repo('widgets', [task(1)], { status: { live: false, connection: 'reconnecting', reason: null } })])
    ]) {
      expect(kind(state)).toBe('disconnected')
      const out = html(state)
      expect(out).toContain('data-task-row')
      expect(out).not.toMatch(/No tasks?\b/)
    }
  })
})

describe('ages', () => {
  it('advance with the local clock', () => {
    expect(ageText(NOW, NOW - 5_000)).toBe('5s ago')
    expect(ageText(NOW + 10 * MIN, NOW - 5_000)).toBe('10m ago')
    expect(ageText(NOW + 3 * 60 * MIN, NOW)).toBe('3h ago')
    expect(ageText(NOW, Number.NaN)).toBe('unknown')
  })

  it('counts an age down to the second only for a page that asks, and to its largest unit by default', () => {
    const waiting = task(7, { state: 'needs_you', attentionSince: NOW - 4 * MIN - 5_000 })
    expect(ageText(NOW, NOW - 5_000, 'seconds')).toBe('5s ago')
    expect(ageText(NOW + 10 * MIN, NOW - 5_000, 'seconds')).toBe('10m\u00a005s ago')
    expect(ageText(NOW + 3 * 60 * MIN, NOW - 61_000, 'seconds')).toBe('3h\u00a001m\u00a001s ago')
    expect(ageText(NOW, Number.NaN, 'seconds')).toBe('unknown')
    const state = mockMissionControl(NOW)
    const mock = state.repositories.mock as RepositoryState
    const shown = { ...state, repositories: { mock: { ...mock, tasks: { 7: waiting } } } }
    expect(board({ state: shown, now: NOW })).toContain('>waiting 4m<')
    expect(board({ state: shown, now: NOW, ages: 'seconds' })).toContain('>waiting 4m\u00a005s<')
  })
})

class FakeSocket implements ConnectionSocket {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  sent: string[] = []
  send(data: string) {
    this.sent.push(data)
  }
  close() {}
}

describe('the connected list', () => {
  const globals = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'Node',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'getComputedStyle',
    'Element',
    'Event',
    'MutationObserver',
    'ResizeObserver',
    'IS_REACT_ACT_ENVIRONMENT'
  ] as const
  const saved = new Map<string, unknown>()
  let dom: JSDOM

  beforeAll(() => {
    dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
    for (const key of globals) saved.set(key, (globalThis as Record<string, unknown>)[key])
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
      cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      Element: dom.window.Element,
      Event: dom.window.Event,
      MutationObserver: dom.window.MutationObserver,
      ResizeObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      IS_REACT_ACT_ENVIRONMENT: true
    })
    // The colour switch draws on a canvas; these tests only need it not to throw.
    const noop = new Proxy({}, { get: () => () => {} })
    dom.window.HTMLCanvasElement.prototype.getContext = (() => noop) as never
  })
  afterAll(() => {
    for (const key of globals) {
      const value = saved.get(key)
      if (value === undefined) delete (globalThis as Record<string, unknown>)[key]
      else (globalThis as Record<string, unknown>)[key] = value
    }
    dom.window.close()
  })

  it('keeps the rounds strip where the reader left it when it is resized', async () => {
    const g = globalThis as Record<string, unknown>
    const still = g.ResizeObserver
    const resizes: Array<() => void> = []
    g.ResizeObserver = class {
      constructor(callback: () => void) {
        resizes.push(callback)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    // jsdom lays nothing out: a strip 200 wide holding 600 of rounds
    const proto = window.HTMLElement.prototype
    let width = 200
    Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => width })
    Object.defineProperty(proto, 'scrollWidth', { configurable: true, get: () => 600 })
    try {
      const rounds = [1, 2, 3].map((n) => round(n, [{ seat: 'developer', state: 'done' }]))
      const state = stateOf([repo('widgets', [task(1, { rounds })])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW })))
      const strip = container.querySelector('[data-round-strip]') as HTMLElement
      const resize = () =>
        act(async () => {
          for (const run of resizes) run()
        })
      // at the newest: a resize keeps it in view
      strip.scrollLeft = 400
      await act(async () => strip.dispatchEvent(new window.Event('scroll', { bubbles: true })))
      await resize()
      expect(strip.scrollLeft).toBe(600)
      // its arrows appear and narrow it: the scroll that comes before the resize is not the reader's
      width = 150
      strip.scrollLeft = 400
      await act(async () => strip.dispatchEvent(new window.Event('scroll', { bubbles: true })))
      await resize()
      expect(strip.scrollLeft).toBe(600)
      // back on an earlier round: a resize leaves it there
      strip.scrollLeft = 100
      await act(async () => strip.dispatchEvent(new window.Event('scroll', { bubbles: true })))
      await resize()
      expect(strip.scrollLeft).toBe(100)
      const earlier = container.querySelector('[aria-label="Earlier rounds"]') as HTMLElement
      strip.scrollLeft = 0
      await act(async () => strip.dispatchEvent(new window.Event('scroll', { bubbles: true })))
      // the arrow with nowhere to go says so and can still hold the focus
      expect(earlier.getAttribute('aria-disabled')).toBe('true')
      expect(earlier.hasAttribute('disabled')).toBe(false)
      // it is hidden by opacity, and the strip fades only on the side with more to scroll
      expect(earlier.className).toContain('aria-disabled:opacity-0')
      expect(strip.className).toContain('to_left')
      expect(strip.className).not.toContain('to_right')
    } finally {
      await act(async () => root.unmount())
      delete (proto as unknown as Record<string, unknown>).clientWidth
      delete (proto as unknown as Record<string, unknown>).scrollWidth
      g.ResizeObserver = still
    }
  })

  const asked = {
    asked: true,
    open: false,
    reason: null,
    decision: null,
    advisor: { ...unstartedAdvice, state: 'done' as const, outcome: 'person' as const },
    checker: unstartedAdvice
  }
  const seats = [{ seat: 'developer', state: 'done' as const }]

  async function shown(
    view: 'clock' | 'console',
    tasks: TaskView[],
    links: Record<string, unknown>,
    see: (container: HTMLElement) => void | Promise<void>
  ) {
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    window.localStorage.setItem('vinaya-board-view', view)
    try {
      const state = stateOf([repo('widgets', tasks)])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW, keepView: true, links })))
      await see(container)
    } finally {
      await act(async () => root.unmount())
      window.localStorage.clear()
    }
  }

  it('shows only recorded facts in both Line rows before a run', () => {
    for (const phase of ['starting', 'failed'] as const) {
      const state = stateOf([repo('widgets', [readStart(phase)])])
      for (const compact of [false, true]) {
        const out = renderToStaticMarkup(createElement(LiveList, { state, now: NOW, compact }))
        const row = JSDOM.fragment(out).querySelector('[data-task-row]')
        const words = row?.textContent ?? ''
        expect(words).toContain('A task that begins')
        expect(words).toContain('acme/widgets')
        expect(words).toContain('#5')
        expect(row?.querySelector('[data-cell="now"]')?.textContent).toBe(phase === 'starting' ? STARTING : FAILED)
        expect(row?.querySelector('[data-cell="last-sign"]')?.textContent).toBe('2m ago')
        expect(words).not.toMatch(/unknown|no round yet|round limit|rounds left|pull request/i)
        expect(row?.querySelector('[data-cell="rounds"], [data-cell="pr"]')).toBeNull()
        if (phase === 'starting') expect(words).toContain('mac')
      }
    }
  })

  it('keeps the Clock track and shows only recorded facts beside it before a run', async () => {
    for (const phase of ['starting', 'failed'] as const) {
      await shown('clock', [readStart(phase)], {}, (container) => {
        const words = container.querySelector('[data-board-part="clock"] [data-task-row]')?.textContent ?? ''
        expect(words).toContain('A task that begins')
        expect(words).toContain('acme/widgets')
        expect(words).toContain('#5')
        expect(words).toContain(phase === 'starting' ? STARTING : FAILED)
        expect(words).toContain('2m ago')
        expect(words).toContain('No round yet')
        expect(words).not.toMatch(/unknown|round 0|pull request/i)
        if (phase === 'starting') expect(words).toContain('mac')
      })
    }
  })

  it('shows rounds and the pull request when a run records them and names its missing model', async () => {
    const working = readStart('working')
    const state = stateOf([repo('widgets', [working])])
    const line = html(state)
    expect(line).toContain('Round 1 of 6,')
    expect(line).toContain('5 rounds left')
    expect(line).toContain('data-pr="17"')
    expect(line).toContain('model unknown')
    const compact = renderToStaticMarkup(createElement(LiveList, { state, now: NOW, compact: true }))
    expect(compact).toContain('model unknown')
    await shown('clock', [working], {}, (container) => {
      const words = container.querySelector('[data-board-part="clock"] [data-task-row]')?.textContent ?? ''
      expect(words).toContain('Round 1 of 6, PR 17')
      expect(words).toContain('model unknown')
    })
  })

  it('gives each question of a round a lane inside its Clock box', async () => {
    const base = round(1, seats)
    const rounds = [{ ...base, startedAt: NOW - 10 * MIN, advice: [asked, asked] }]
    await shown('clock', [task(1, { rounds })], {}, (container) => {
      expect(container.querySelectorAll('[data-advice-trail]')).toHaveLength(2)
      expect(container.textContent).toContain('no ruling')
    })
  })

  it('leaves an unrecorded round start off the card, and a question with nothing to say', async () => {
    const silent = { ...asked, advisor: unstartedAdvice }
    const rounds = [{ ...round(1, seats), startedAt: null, advice: [silent] }]
    await shown('console', [task(1, { rounds })], {}, (container) => {
      const picked = container.querySelector('[data-console-task]') as HTMLElement
      expect(picked.textContent).toContain('Round 1')
      expect(picked.textContent).not.toContain('started')
      expect(picked.querySelector('[data-round-advice]')).toBeNull()
    })
  })

  it('holds Overview and Terminal tabs on a pinned bar with Open task', async () => {
    const links = { readTerminal: () => () => new Promise(() => {}) }
    await shown('console', [task(1)], links, (container) => {
      const bar = container.querySelector('[data-slot="frame-bar"]') as HTMLElement
      expect([...bar.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(['Overview', 'Terminal'])
      expect(bar.textContent).toContain('Open task')
      expect(bar.className).toContain('sticky')
    })
    await shown('console', [task(1)], {}, (container) => {
      expect([...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(['Overview'])
    })
  })

  it('narrows the Console list to the state of a pressed count', async () => {
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    window.localStorage.setItem('vinaya-board-view', 'console')
    try {
      const state = stateOf([repo('widgets', [task(1), task(2, { state: 'needs_you' })])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW, keepView: true })))
      const rows = () => container.querySelectorAll('[data-board-part="console"] [data-task-row]').length
      expect(rows()).toBe(2)
      await act(async () => (container.querySelector('[data-count="needs_you"]') as HTMLElement).click())
      expect(rows()).toBe(1)
    } finally {
      await act(async () => root.unmount())
      window.localStorage.clear()
    }
  })

  it('floats the notice for a dropped connection, and adds none while the Log is read', () => {
    const down = html(stateOf([repo('widgets', [task(1)])], { phase: 'reconnecting' }))
    expect(down).toMatch(/data-floating=""/)
    const reading = html(stateOf([repo('widgets', [task(1)])], { phase: 'connecting' }))
    expect(reading).not.toContain('data-board-part="status"')
  })

  it('draws Console as two columns that scroll each on their own, with no live feed beside them', async () => {
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    window.localStorage.setItem('vinaya-board-view', 'console')
    try {
      const state = stateOf([repo('widgets', [task(1, { story: [line(1)] })])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW, keepView: true })))
      const console = container.querySelector('[data-board-part="console"]') as HTMLElement
      // each column is a container of its own, and none wraps them both
      expect(
        [...console.children].map((pane) => pane.querySelector('[aria-label]')?.getAttribute('aria-label'))
      ).toEqual(['Task list', 'Picked task'])
      expect(console.children).toHaveLength(2)
      expect(console.parentElement?.closest('[data-slot="frame"]')).toBeNull()
      expect([...console.children].every((pane) => pane.getAttribute('data-slot') === 'frame')).toBe(true)
      expect(container.querySelector('[data-board-part="feed"]')).toBeNull()
      expect(container.querySelector('[aria-label="Open the live feed"]')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
      window.localStorage.clear()
    }
  })

  it('shows Line alone, with no view switch, in a narrow window that kept Console', async () => {
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    window.localStorage.setItem('vinaya-board-view', 'console')
    const before = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 1023px)',
      addEventListener: () => {},
      removeEventListener: () => {}
    })) as never
    try {
      const state = stateOf([repo('widgets', [task(1)])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW, keepView: true })))
      expect(container.querySelector('[aria-label="Board view"]')).toBeNull()
      expect(container.querySelector('[data-task-row]')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
      window.matchMedia = before
      window.localStorage.clear()
    }
  })

  it('opens the live feed in a drawer from the terminal button at the end of the counts bar, and closes it', async () => {
    const closed = renderToStaticMarkup(
      createElement(LiveList, { state: stateOf([repo('widgets', [task(1)])]), now: NOW })
    )
    expect(closed).not.toContain('data-board-part="feed"')
    expect(closed).toContain('aria-label="Open the live feed"')
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    try {
      const state = stateOf([repo('widgets', [task(1, { story: [line(1)] })])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW })))
      const button = () => container.querySelector('[data-board-control="feed"]') as HTMLElement
      const feed = () => document.querySelector('[data-board-part="feed"]')
      expect(feed()).toBeNull()
      await act(async () => button().click())
      expect(feed()).not.toBeNull()
      expect(document.querySelector('[role="dialog"]')?.contains(feed())).toBe(true)
      expect(feed()?.textContent).toContain('LIVE · acme/widgets · 1 task')
      expect(button().getAttribute('aria-pressed')).toBe('true')
      await act(async () => (document.querySelector('[data-feed-control="close"]') as HTMLElement).click())
      // The drawer animates out, so its content may stay mounted a moment; the switch says it is closed.
      expect(button().getAttribute('aria-pressed')).toBe('false')
      expect(button().getAttribute('aria-label')).toBe('Open the live feed')
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('chooses the repository and the workflow inside About, the chosen ones shown, and no "all" choice', async () => {
    const chosenSeen: (string | null)[] = []
    const workflowSeen: string[] = []
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    const state = stateOf([repo('widgets', [task(1), task(2)]), repo('gadgets', [task(3)])])
    await act(async () =>
      root.render(
        createElement(BrainAppHeaderView, {
          state,
          pathname: '/',
          chosen: 'acme/gadgets',
          onChoose: (value) => chosenSeen.push(value),
          workflow: 'vinaya-strict',
          onChooseWorkflow: (value) => workflowSeen.push(value)
        })
      )
    )
    try {
      await act(async () => (container.querySelector('[data-header-control="about"]') as HTMLElement).click())
      const choose = async (name: 'repository' | 'workflow', expected: string[], pick: number) => {
        const trigger = document.querySelector(`[data-about-choice="${name}"]`) as HTMLElement
        await act(async () => trigger.click())
        const options = () => Array.from(document.querySelectorAll('[role="option"]')) as HTMLElement[]
        for (let i = 0; i < 50 && options().length !== expected.length; i++)
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10))
          })
        expect(options().map((item) => item.textContent)).toEqual(expected)
        await act(async () => (options()[pick] as HTMLElement).click())
      }
      await choose('repository', ['acme/gadgets (1)', 'acme/widgets (2)'], 1)
      expect(chosenSeen).toEqual(['acme/widgets'])
      await choose('workflow', ['Vinaya strict', 'Superpowers', 'GSD'], 1)
      expect(workflowSeen).toEqual(['superpowers'])
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('moves the recorded tracker link into the drawer and keeps the source list on the row', async () => {
    const fromStart = (n: number, url: string) => {
      const picture = reduceRecord(emptyPicture(), {
        position: 1,
        receivedAt: NOW,
        record: {
          kind: 'started',
          name: E.runStarted,
          traceId: 'run',
          spanId: 'span',
          parentSpanId: null,
          startTime: null,
          time: String(BigInt(NOW) * 1_000_000n),
          attributes: {
            [A.workRef]: String(n),
            [A.workTitle]: `Task ${n}`,
            [A.workUrl]: url,
            [A.workGroup]: 'Board',
            [A.workMilestone]: 'Brain',
            [A.workSources]: ['docs/What changed?.md', 'release:notes.md', '../secret.md']
          },
          resource: {},
          seq: null,
          writerId: null,
          eventId: null,
          provenance: 'reported',
          source: 'test'
        }
      })
      const recorded = picture.tasks[0]
      if (!recorded) throw new Error('The start record did not produce a task')
      return taskView(recorded)
    }
    const trackerUrl = 'https://example.com/issues/1?show_signature=1'
    const state = stateOf([repo('widgets', [fromStart(1, trackerUrl), fromStart(2, 'javascript:void(0)')])])
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    try {
      await act(async () => root.render(createElement(LiveList, { state, now: NOW })))
      const row = container.querySelector('[data-task="1"]')
      const title = row?.querySelector<HTMLButtonElement>('button[data-cell="title"]')
      expect(title?.textContent).toBe('Task 1')
      expect(row?.querySelector('a')).toBeNull()
      const plain = container.querySelector('[data-task="2"] [data-cell="title"]')
      expect(plain?.textContent).toBe('Task 2')
      expect(plain?.querySelector('a')).toBeNull()
      expect(row?.textContent).not.toContain("As recorded at the run's start")
      expect(Array.from(row?.querySelectorAll('[data-cell="start"] > span') ?? [], (part) => part.textContent)).toEqual(
        ['Board', 'Brain', '2 sources']
      )
      expect(row?.textContent).not.toContain('docs/What changed?.md')

      // the sources show on hover; the row never opens inline
      const sources = row?.querySelector('[data-cell="sources"]')
      expect(sources?.textContent).toBe('2 sources')
      expect(sources?.getAttribute('title')).toBe('docs/What changed?.md\nrelease:notes.md')
      expect(row?.querySelector('[data-slot="collapsible-trigger"]')).toBeNull()

      await act(async () => {
        title?.focus()
        title?.click()
      })
      const drawer = document.querySelector('[data-slot="sheet-content"]')
      const link = drawer?.querySelector('a[target="_blank"]')
      expect(link?.getAttribute('href')).toBe(trackerUrl)
      expect(link?.textContent?.trim()).toBe('#1')
      expect(drawer?.querySelector('[data-slot="sheet-title"]')?.textContent).toBe('Task 1')
      const close = drawer?.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]')
      await act(async () => close?.click())
      expect(title?.getAttribute('aria-expanded')).toBe('false')
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('updates a row from a task frame without a reload and never opens a socket of its own beyond the one given', async () => {
    const sockets: FakeSocket[] = []
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(
          MissionControlProvider,
          {
            createSocket: () => {
              const socket = new FakeSocket()
              sockets.push(socket)
              return socket
            },
            clock: () => NOW
          },
          createElement(MissionControlLiveList)
        )
      )
    })
    expect(sockets).toHaveLength(1)
    expect(container.querySelector('[data-board-status]')?.getAttribute('data-board-status')).toBe('connecting')

    const view = (tasks: TaskView[]) => ({
      v: 1,
      type: 'snapshot',
      generation: 1,
      repositories: [{ id: 'acme/widgets', remote: 'acme/widgets', status: LIVE, coverage: COMPLETE, tasks }]
    })
    await act(async () => {
      sockets[0]?.onmessage?.({ data: JSON.stringify(view([task(7)])) })
    })
    expect(container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(container.querySelector('[data-board-status]')?.getAttribute('data-board-status')).toBe('live')

    const title = container.querySelector<HTMLButtonElement>('button[data-cell="title"]')
    await act(async () => title?.click())
    const drawer = document.querySelector('[data-slot="sheet-content"]')
    expect(drawer?.textContent).toContain('Task 7')

    await act(async () => {
      sockets[0]?.onmessage?.({
        data: JSON.stringify({
          v: 1,
          type: 'task',
          generation: 1,
          repository: 'acme/widgets',
          task: task(7, { state: 'presumed_dead' })
        })
      })
    })
    expect(container.querySelector('[data-task="7"]')?.getAttribute('data-state')).toBe('presumed_dead')
    expect(container.querySelector('[data-state-icon="presumed_dead"]')?.getAttribute('title')).toBe('Presumed dead')
    // a change only the server's silence clock made: the counts move with no event and no reload
    const value = (name: string) =>
      container.querySelector(`[data-count="${name}"] [data-slot="stat-value"]`)?.textContent
    expect(value('presumed_dead')).toBe('1')
    expect(value('running')).toBe('0')
    expect(drawer?.textContent).toContain('PRESUMED DEAD')
    expect(title?.getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      drawer?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(title?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      sockets[0]?.onmessage?.({
        data: JSON.stringify({
          v: 1,
          type: 'task',
          generation: 1,
          repository: 'acme/widgets',
          task: task(7, { amber: true })
        })
      })
    })
    expect(value('running')).toBe('1')
    expect(value('presumed_dead')).toBe('0')
    expect(container.querySelector('[data-last-sign-tone="amber"]')).not.toBeNull()

    await act(async () => {
      sockets[0]?.onclose?.()
    })
    expect(container.querySelector('[data-board-status]')?.getAttribute('data-board-status')).toBe('disconnected')
    expect(container.querySelector('[data-task="7"]')).not.toBeNull()
    await act(async () => root.unmount())
  })
})

const hex = (n: number) => n.toString(16).padStart(24, '0')

function line(n: number, over: Partial<TaskView['story'][number]> = {}): TaskView['story'][number] {
  return {
    id: hex(n),
    at: NOW - (100 - n) * 1000,
    kind: 'working',
    text: `Line ${n}`,
    personNeeded: false,
    command: null,
    ...over
  }
}

const feedOrder = (out: string) => [...out.matchAll(/data-feed-line="([^"]+)"/g)].map((m) => m[1])
const marksOf = (out: string) => [...out.matchAll(/data-feed-mark="(\w+)"/g)].map((m) => m[1])
const COMMAND = 'vinaya pr rule 5 --file <ruling.md>'

describe('the live feed', () => {
  it('shares one feed across tasks, newest first, with time, task, one mark and the narrated words', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, { story: [line(1, { kind: 'starting' }), line(3, { kind: 'done', text: 'Round 1 done' })] }),
          task(2, { story: [line(2, { kind: 'failed', text: 'Check failed' })] })
        ])
      ])
    )
    expect(feedOrder(out)).toEqual([`widgets:1:${hex(3)}`, `widgets:2:${hex(2)}`, `widgets:1:${hex(1)}`])
    expect(marksOf(out)).toEqual(['tick', 'cross', 'chevron'])
    expect(out).toContain('Round 1 done')
    // The head says the zone once; each line keeps the clock alone.
    expect(out).toContain('data-feed-part="zone">UTC<')
    expect(out).toContain('data-feed-part="time">10:28:21<')
    expect(out).toContain('#2')
    expect(out).not.toMatch(/[\u{1F300}-\u{1FAFF}☀-➿]/u)
  })

  it('a zoned repository with no tasks still names its zone in the feed head and the pulse', () => {
    const state = stateOf([repo('widgets', [], { timeZone: 'Asia/Bangkok' })], { lastUpdateAt: NOW })
    expect(html(state)).toContain('data-feed-part="zone">Asia/Bangkok<')
    expect(pulseOf(state, boardStatus(state)).text).toContain('Asia/Bangkok')
  })

  it('reads every line in the zone the server served and names it once in the head, with no UTC text', () => {
    const zoned = (n: number, story: TaskView['story']) => task(n, { timeZone: 'Asia/Bangkok', story })
    const out = html(
      stateOf([
        repo('widgets', [zoned(1, [line(1, { kind: 'starting' }), line(3, { kind: 'done', text: 'Round 1 done' })])])
      ])
    )
    expect(out).toContain('data-feed-part="zone">Asia/Bangkok<')
    expect(out).toContain('data-feed-part="time">17:28:21<')
    expect(out).not.toContain('UTC')
    expect(out).not.toContain('data-feed-part="time">10:28:21<')
  })

  it('marks waiting, paused and blocked lines as warnings and a person-needed line as a raised hand', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, {
            story: [
              line(1, { kind: 'blocked' }),
              line(2, { kind: 'paused', personNeeded: true, command: COMMAND }),
              line(3, { kind: 'information' })
            ]
          })
        ])
      ])
    )
    expect(marksOf(out)).toEqual(['chevron', 'person', 'warning'])
  })

  it('adds no duplicate line when a snapshot carries the same entries again, and does not de-duplicate by text', () => {
    const entries = [line(1, { text: 'Same words' }), line(2, { text: 'Same words' })]
    const once = html(stateOf([repo('widgets', [task(1, { story: entries })])]))
    const again = html(stateOf([repo('widgets', [task(1, { story: [...entries, ...entries] })])]))
    expect(feedOrder(once)).toHaveLength(2)
    expect(feedOrder(again)).toEqual(feedOrder(once))
  })

  it('says older lines are not shown when the source declares a limit or a story is at its bound', () => {
    expect(html(stateOf([repo('widgets', [task(1, { story: [line(1)] })])]))).not.toContain('data-feed-notice')
    const limited = html(
      stateOf([
        repo('widgets', [task(1, { story: [line(1)] })], {
          coverage: { complete: false, limits: [{ kind: 'opening', detail: 'Older records are not shown.' }] }
        })
      ])
    )
    expect(limited).toContain('data-feed-notice="older-not-shown"')
    const full = html(
      stateOf([repo('widgets', [task(1, { story: Array.from({ length: 50 }, (_, i) => line(i + 1)) })])])
    )
    expect(full).toContain('data-feed-notice="older-not-shown"')
  })

  it('shows the recorded command on a person-needed line only, and no reasoning, finding text or raw field', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, {
            reason: 'secret reasoning',
            decision: 'finding text here',
            story: [
              line(1, { personNeeded: true, command: COMMAND, kind: 'paused', text: 'Paused for a ruling' }),
              line(2, { command: 'vinaya hidden', text: 'Plain line' })
            ]
          })
        ])
      ])
    )
    expect(out.match(/data-feed-part="command"/g)).toHaveLength(1)
    expect(out).toContain('--file &lt;ruling.md&gt;')
    expect(out).not.toContain('vinaya hidden')
    const feed = out.slice(out.indexOf('data-board-part="feed"'))
    expect(feed).not.toContain('secret reasoning')
    expect(feed).not.toContain('finding text here')
    expect(feed).not.toMatch(/token|cost|attribute/i)
  })

  it('shows Attention only with warning and person-needed lines, and lets go of Following on a scroll down into older lines', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const g = globalThis as Record<string, unknown>
    const saved = { window: g.window, document: g.document, IS: g.IS_REACT_ACT_ENVIRONMENT }
    g.window = dom.window
    g.document = dom.window.document
    g.IS_REACT_ACT_ENVIRONMENT = true
    try {
      const container = dom.window.document.getElementById('root') as HTMLElement
      const root = createRoot(container)
      const story = [
        line(1),
        line(2, { kind: 'blocked', text: 'Blocked' }),
        line(3, { kind: 'paused', personNeeded: true, command: COMMAND, text: 'Needs ruling' }),
        line(4, { kind: 'done' })
      ]
      const render = (extra: TaskView['story']) =>
        act(async () =>
          root.render(
            createElement(LiveFeed, {
              state: stateOf([repo('widgets', [task(1, { story: [...story, ...extra] })])])
            })
          )
        )
      await render([])
      const feed = () => container.querySelector('[data-feed-lines]') as HTMLElement
      const scrollTo = (top: number) =>
        act(async () => {
          feed().scrollTop = top
          feed().dispatchEvent(new dom.window.Event('scroll'))
        })
      expect(feed().getAttribute('data-following')).toBe('true')

      Object.defineProperty(feed(), 'scrollHeight', { configurable: true, value: 1000 })
      Object.defineProperty(feed(), 'clientHeight', { configurable: true, value: 200 })
      // the reader scrolls down into older lines: Following lets go, and a new line does not pull the view up
      await scrollTo(100)
      expect(feed().getAttribute('data-following')).toBe('false')
      await render([line(5)])
      expect(feed().scrollTop).toBe(100)
      // back at the top, Following holds again and keeps the newest line in view
      await scrollTo(4)
      expect(feed().getAttribute('data-following')).toBe('true')
      await render([line(5), line(6)])
      expect(feed().scrollTop).toBe(0)

      const attention = container.querySelector('[data-feed-view="attention"]') as HTMLElement
      await act(async () => attention.click())
      expect(
        [...container.querySelectorAll('[data-feed-line]')].map((el) => el.getAttribute('data-feed-mark'))
      ).toEqual(['person', 'warning'])
      expect(container.querySelector('[data-feed-part="command"]')?.textContent).toBe(COMMAND)
      await act(async () => root.unmount())
    } finally {
      g.window = saved.window
      g.document = saved.document
      g.IS_REACT_ACT_ENVIRONMENT = saved.IS
    }
  })
})

describe('narrowing the feed', () => {
  const three = () =>
    stateOf([
      repo('widgets', [
        task(1, { state: 'running', story: [line(1), line(4)] }),
        task(2, { state: 'ready_to_merge', story: [line(2)] }),
        task(3, { state: 'running', story: [line(3)] })
      ])
    ])

  it("follows the board's pressed count: only that state's tasks, and the head names the state", () => {
    const out = renderToStaticMarkup(createElement(LiveFeed, { state: three(), taskState: 'running' }))
    expect(feedOrder(out)).toEqual([`widgets:1:${hex(4)}`, `widgets:3:${hex(3)}`, `widgets:1:${hex(1)}`])
    expect(out).toMatch(
      /data-feed-part="head">LIVE · acme\/widgets · (<!-- -->)?2(<!-- -->)? (<!-- -->)?tasks(<!-- -->)? · running</
    )
    const all = renderToStaticMarkup(createElement(LiveFeed, { state: three() }))
    expect(feedOrder(all)).toHaveLength(4)
  })

  it("shows one task's lines when its number is chosen, and every task's again from the number or the head's chip", async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const saved = { window: globalThis.window, document: globalThis.document }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
    try {
      const container = dom.window.document.getElementById('root') as HTMLElement
      const root = createRoot(container)
      await act(async () => root.render(createElement(LiveFeed, { state: three() })))
      const lines = () =>
        Array.from(container.querySelectorAll('[data-feed-line]'), (l) => l.getAttribute('data-feed-line'))
      const numberOf = (n: number) =>
        Array.from(container.querySelectorAll('[data-feed-part="task"]')).find(
          (b) => b.textContent === `#${n}`
        ) as HTMLElement
      expect(lines()).toHaveLength(4)
      await act(async () => numberOf(1).click())
      expect(lines()).toEqual([`widgets:1:${hex(4)}`, `widgets:1:${hex(1)}`])
      const chip = () => container.querySelector('[data-feed-only-task]') as HTMLElement | null
      expect(chip()?.getAttribute('data-feed-only-task')).toBe('1')
      await act(async () => chip()?.click())
      expect(lines()).toHaveLength(4)
      expect(chip()).toBeNull()
      await act(async () => numberOf(2).click())
      expect(lines()).toEqual([`widgets:2:${hex(2)}`])
      await act(async () => numberOf(2).click())
      expect(lines()).toHaveLength(4)
      // A chosen task that leaves the feed lets go: the feed never narrows to nothing.
      await act(async () => numberOf(2).click())
      await act(async () => root.render(createElement(LiveFeed, { state: three(), taskState: 'running' })))
      expect(lines()).toHaveLength(3)
      expect(chip()).toBeNull()
      await act(async () => root.unmount())
    } finally {
      Object.assign(globalThis, saved)
      dom.window.close()
    }
  })
})

describe('every task named with its repository, and the last sign worded by state', () => {
  const sign = (over: Partial<TaskView>) => {
    const out = html(stateOf([repo('widgets', [task(1, over)])]))
    return /data-cell="last-sign"[^>]*>([^<]*)</.exec(out)?.[1]
  }

  it('words the last sign by state from the times the task view carries', () => {
    expect(sign({ lastSign: NOW - 40_000 })).toBe('40s ago')
    expect(sign({ state: 'needs_you', attentionSince: NOW - 6 * MIN })).toBe('waiting 6m')
    expect(sign({ state: 'presumed_dead', lastSign: NOW - 14 * MIN })).toBe('silent 14m')
    expect(sign({ state: 'ready_to_merge', readyAt: NOW - 120 * MIN })).toBe('ready 2h')
    expect(sign({ state: 'merged', prState: 'merged', prStateSince: NOW - 12 * MIN })).toBe('merged 12m')
    expect(sign({ state: 'closed', prState: 'closed', prStateSince: NOW - 12 * MIN })).toBe('closed 12m')
  })

  it('reads unknown, never zero, for a time that is not known', () => {
    expect(sign({ state: 'needs_you', attentionSince: null })).toBe('waiting unknown')
    expect(sign({ state: 'ready_to_merge', readyAt: null })).toBe('ready unknown')
    expect(sign({ state: 'merged', prState: 'merged', prStateSince: null })).toBe('merged unknown')
    expect(sign({ lastSign: 0 })).toBe('unknown')
  })

  it('names every task with owner/repo and its machine; the feed names a lone repository once in its head', () => {
    const one = html(stateOf([repo('widgets', [task(1, { machine: 'vps-1', story: [line(1)] })])]))
    expect(one).toContain(facts('acme/widgets', 1, 'opus', 'vps-1'))
    expect([...one.matchAll(/data-feed-part="task">([^<]*)</g)].map((m) => m[1])).toEqual(['#1'])
    expect(one).toMatch(/data-feed-part="head">LIVE · (<!-- -->)?acme\/widgets · /)
    const waiting = { state: 'needs_you', attentionSince: NOW - MIN } as const
    const two = html(
      stateOf([
        repo('widgets', [task(1, { ...waiting, story: [line(1)] })]),
        repo('gadgets', [task(2, { ...waiting, story: [line(2)] })])
      ])
    )
    expect(two).toContain(facts('acme/widgets', 1, 'opus', 'machine unknown'))
    expect(two).toContain(facts('acme/gadgets', 2, 'opus', 'machine unknown'))
    expect([...two.matchAll(/data-feed-part="task">([^<]*)</g)].map((m) => m[1])).toEqual([
      'acme/gadgets #2',
      'acme/widgets #1'
    ])
  })

  it('heads the feed with the number of tasks it covers, and follows the repository filter', () => {
    const waiting = { state: 'needs_you', attentionSince: NOW - MIN } as const
    const state = stateOf([
      repo('widgets', [task(1, { ...waiting, story: [line(1)] }), task(2)]),
      repo('gadgets', [task(3, { ...waiting, story: [line(3)] })])
    ])
    const all = board({ state, now: NOW, repository: null })
    expect(all).toContain('LIVE · 3 tasks')
    expect(countsOf(all)).toContain('needs_you:2')
    const only = board({ state, now: NOW, repository: 'acme/gadgets' })
    expect(only).toMatch(/LIVE · (<!-- -->)?acme\/gadgets · (<!-- -->)?1(<!-- -->)? (<!-- -->)?task/)
    expect(only.match(/data-task-row/g)?.length).toBe(1)
    expect(only).toContain('data-task="3"')
    expect(only).not.toContain('data-task="1"')
    expect(only.match(/data-feed-line=/g)?.length).toBe(1)
    expect(countsOf(only)).toContain('needs_you:1')
  })
})

describe('the mock engine', () => {
  const AT = Date.UTC(2026, 11, 6, 5, 0, 0)

  it('draws fifteen task rows, the same board for the same moment', () => {
    const first = board({ state: mockMissionControl(AT), now: AT })
    const again = board({ state: mockMissionControl(AT), now: AT })
    expect(first.match(/data-task-row=""/g)?.length).toBe(15)
    expect(again).toBe(first)
  })

  it('gives the same task again until something on it changes, so a board redraws only the rows that moved', () => {
    const at = (ms: number) => mockMissionControl(AT + ms).repositories.mock?.tasks ?? {}
    const [before, after] = [at(0), at(1_000)]
    const same = Object.values(after).filter((task) => before[task.task] === task)
    expect(same.length).toBeGreaterThan(Object.keys(after).length / 2)
    expect(at(0)).toEqual(before)
  })

  it('plays every state its made-up runs reach over an hour, with valid story ids', () => {
    const seen = new Set<string>()
    for (let t = AT; t < AT + 60 * MIN; t += 10_000) {
      for (const task of Object.values(mockMissionControl(t).repositories.mock?.tasks ?? {})) {
        seen.add(task.state)
        for (const entry of task.story) expect(entry.id).toMatch(STORY_ID_PATTERN)
      }
    }
    expect([...seen].sort()).toEqual([
      'merged',
      'needs_you',
      'presumed_dead',
      'ready_to_merge',
      'running',
      'stopped_itself'
    ])
  })

  it('reads a task terminal after its cursor, oldest first', async () => {
    const read = mockTerminal(MOCK_REPOSITORY, 2609, () => AT + 60 * MIN)
    const page = await read(0)
    if (page === 'failed' || page === 'not-found') throw new Error('mock terminal refused')
    expect(page.lines.length).toBeGreaterThan(0)
    expect(page.lines.map((l) => l.n)).toEqual([...page.lines.map((l) => l.n)].sort((a, b) => a - b))
    const rest = await read(page.next)
    expect(rest !== 'failed' && rest !== 'not-found' && rest.lines.length).toBe(0)
  })
})

describe('a task nothing has run yet', () => {
  const UNKNOWN_FACT = /unknown|not recorded|not started|none yet|No rounds recorded/i

  /** What the panel, the page and the drawer each write of one task. */
  async function drawn(shown: TaskView): Promise<{ panel: string; page: string; drawer: string }> {
    const page = renderToStaticMarkup(
      createElement(TaskPageView, {
        repository: 'acme/widgets',
        taskNumber: shown.task,
        task: shown,
        now: NOW,
        backHref: '/'
      })
    ).replace(/<[^>]*>/g, ' ')
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
    const noop = new Proxy({}, { get: () => () => {} })
    dom.window.HTMLCanvasElement.prototype.getContext = (() => noop) as never
    const g = globalThis as Record<string, unknown>
    const globals = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      Element: dom.window.Element,
      Event: dom.window.Event,
      MutationObserver: dom.window.MutationObserver,
      requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
      cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      ResizeObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      IS_REACT_ACT_ENVIRONMENT: true
    }
    const saved = Object.keys(globals).map((key) => [key, g[key]] as const)
    Object.assign(g, globals)
    const container = dom.window.document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    try {
      dom.window.localStorage.setItem('vinaya-board-view', 'console')
      const state = stateOf([repo('widgets', [shown])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW, keepView: true })))
      const panel = container.querySelector('[data-console-task]')?.textContent ?? ''
      await act(async () =>
        root.render(
          createElement(TaskDrawer, {
            repository: 'acme/widgets',
            task: shown,
            now: NOW,
            open: true,
            onClose: () => {}
          })
        )
      )
      const drawer = dom.window.document.querySelector('[data-slot="sheet-content"]')?.textContent ?? ''
      return { panel, page, drawer }
    } finally {
      await act(async () => root.unmount())
      for (const [key, value] of saved) {
        if (value === undefined) delete g[key]
        else g[key] = value
      }
    }
  }

  it('says it is starting where the rounds stand, and no unknown fact', async () => {
    for (const text of Object.values(await drawn(readStart('starting')))) {
      expect(text).toContain('A task that begins')
      expect(text).toContain(STARTING)
      expect(text).not.toMatch(UNKNOWN_FACT)
    }
  })

  it('says that a failed start failed', async () => {
    for (const text of Object.values(await drawn(readStart('failed')))) {
      expect(text).toContain(FAILED)
      expect(text).not.toContain(STARTING)
      expect(text).not.toMatch(UNKNOWN_FACT)
    }
  })

  it('reads a refused task and a sparse one as before', async () => {
    for (const over of [{ state: 'needs_a_look' as const, nowLine: 'The start was refused.' }, {}]) {
      const { panel, page, drawer } = await drawn(task(7, { model: null, ...over }))
      for (const text of [panel, page, drawer]) expect(text).toContain('No rounds recorded.')
    }
  })

  it('reads a task that worked and has no rounds as before', async () => {
    const worked = task(6, { startedAt: NOW - MIN, nowLine: 'Running.' })
    const { panel, page, drawer } = await drawn(worked)
    for (const text of [panel, page, drawer]) expect(text).toContain('No rounds recorded.')
  })
})
