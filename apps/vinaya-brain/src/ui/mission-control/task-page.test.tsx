import { TaskPageView as LibraryTaskPage } from '@vinaya/ui'
import { VINAYA_LOG_ROLES } from '@harness/workflow/integration/log/log-roles'
import { currentSeatTitle, EARLIER_SEAT_TITLES, SEAT_TITLES, TERMINAL_SEATS } from '@vinaya/mission-control'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { BoardStatus } from '@vinaya/ui'
import type {
  AdviceSessionView,
  AdviceView,
  RoundView,
  TaskView,
  TerminalLineView
} from '@/lib/mission-control/protocol'
import { mockNextNavigation, TestSearchParams } from '@/testing/next-navigation'
import type { TerminalFetch } from './task-terminal'

mockNextNavigation()
const { TaskPageView } = await import('./task-page')

const REPOSITORY = 'acme/own-repo'
const START = Date.parse('2026-11-01T10:00:00Z')
const MIN = 60_000
const NOW = START + 12 * MIN
const TRACKER = 'https://tracker.example/tasks/17'
const PULL_REQUEST = 'https://forge.example/changes/91'
const firstRound: RoundView = {
  n: 1,
  startedAt: START,
  endedAt: START + 4 * MIN,
  wallMs: 4 * MIN,
  outcome: 'changes_requested',
  checksGreen: true,
  agents: {},
  seats: [
    { seat: 'developer', state: 'done', startedAt: START, endedAt: START + MIN },
    { seat: 'code-reviewer', state: 'changes_requested', startedAt: START + MIN, endedAt: START + 4 * MIN }
  ],
  confidence: null,
  reviewers: [
    {
      role: 'code-reviewer',
      outcome: 'changes_requested',
      blocking: 1,
      shared: false,
      findings: { blocking: 1, nonBlocking: 1, unclassified: 0, severities: { high: 1, low: 1 } }
    }
  ],
  findings: null,
  tokens: { developer: { input: 1000, output: 200, unknownTurns: 0 } }
}
const secondRound: RoundView = {
  ...firstRound,
  n: 2,
  startedAt: START + 5 * MIN,
  endedAt: null,
  wallMs: null,
  outcome: null,
  seats: [
    { seat: 'developer', state: 'done', startedAt: START + 5 * MIN, endedAt: START + 8 * MIN },
    { seat: 'security', state: 'no_word' }
  ],
  confidence: 91,
  reviewers: [{ role: 'security', outcome: 'not_reviewed', blocking: null, shared: true }],
  tokens: {
    developer: { input: 100, output: 50, unknownTurns: 0 },
    security: { input: null, output: null, unknownTurns: 1 }
  }
}

const waitingTask: TaskView = {
  task: 17,
  title: 'Show task details',
  trackerUrl: TRACKER,
  state: 'needs_you',
  amber: false,
  reason: 'A ruling is due',
  decision: null,
  command: 'vinaya task resume',
  pr: 91,
  prUrl: PULL_REQUEST,
  prState: 'in_review',
  prStateSince: null,
  nowLine: 'Waiting',
  lastSign: NOW,
  whoActs: 'principal',
  model: 'codex',
  machine: 'brain-dev',
  reviewerRoles: ['code-reviewer', 'security'],
  startedAt: START,
  roundLimit: 3,
  waitedMs: 3 * MIN,
  attentionSince: NOW - 2 * MIN,
  story: [],
  rounds: [firstRound, secondRound],
  tokens: {
    developer: { input: 1100, output: 350, unknownTurns: 0 },
    security: { input: null, output: null, unknownTurns: 1 }
  }
}

function line(n: number, seat: string, round: number, at: number): TerminalLineView {
  return { n, at, mark: 'working', seat, round, words: `Step ${n}`, detail: null }
}

const lines = [
  line(1, 'Developer', 1, START - 2 * MIN),
  line(2, 'Developer', 2, START - MIN),
  line(3, 'Security review', 2, START - 1),
  line(4, 'Developer', 1, START),
  line(5, 'Code review', 1, START + MIN),
  line(6, 'Developer', 2, START + 4 * MIN),
  line(7, 'Developer', 2, START + 5 * MIN),
  line(8, 'Developer', 2, START + 6 * MIN),
  { ...line(9, 'Code review', 1, NOW), mark: 'failed' as const }
]
const read: TerminalFetch = async (after) => ({ lines: after === 0 ? lines : [], next: 9, more: false, leftOut: 0 })
const jumped: (string | null)[] = []
const saved = new Map<string, PropertyDescriptor | undefined>()
let dom: JSDOM
let root: Root

beforeAll(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  const { window } = dom
  const globals = {
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true
  }
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  window.Element.prototype.scrollIntoView = function () {
    jumped.push(this.getAttribute('data-terminal-line'))
  }
})

afterEach(async () => {
  await act(async () => root.unmount())
  jumped.length = 0
})

afterAll(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  dom.window.close()
})

async function render(task: TaskView = waitingTask, searchParams?: URLSearchParams) {
  const container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
  await act(async () =>
    root.render(
      <TestSearchParams.Provider value={searchParams ?? null}>
        <TaskPageView repository={REPOSITORY} taskNumber={task.task} task={task} now={NOW} read={read} />
      </TestSearchParams.Provider>
    )
  )
  return container
}

/** Press Details in the page's head and give the window it opens. */
async function openDetails(root: HTMLElement): Promise<HTMLElement> {
  const button = root.querySelector<HTMLButtonElement>('[data-task-control="details"]')
  if (!button) throw new Error('Missing Details control')
  await act(async () => button.click())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!dialog) throw new Error('Missing details window')
  return dialog
}

test('shows the facts, waiting card and rounds in the zone the server served', async () => {
  const root = await render({ ...waitingTask, timeZone: 'Asia/Bangkok' })
  const facts = root.querySelector('[aria-label="Task facts"]')
  expect(facts?.textContent).toContain('started 17:00:00 Asia/Bangkok')
  expect(root.textContent).toContain('SINCE 17:10:00 Asia/Bangkok')
  expect(root.textContent).toContain('started 17:00:00 Asia/Bangkok · 4m 00s')
  expect(root.textContent).not.toContain('UTC')
})

test('shows the way back, recorded links, task state, facts and waiting instructions', async () => {
  const root = await render()
  const back = root.querySelector('a[data-task-back]')
  expect(back?.getAttribute('aria-label')).toBe('Back to Mission Control')
  expect(back?.getAttribute('href')).toBe('/mission-control')
  expect(root.querySelector('h1')?.textContent).toBe('Show task details')
  expect(root.querySelector('h1 + *')?.textContent).toBe('Needs you')
  const facts = root.querySelector('[aria-label="Task facts"]')
  expect([...(facts?.querySelectorAll('a') ?? [])].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
    ['task 17', TRACKER],
    ['pull request 91', PULL_REQUEST]
  ])
  expect([...(facts?.children ?? [])].map((el) => el.textContent)).toEqual([
    REPOSITORY,
    'task 17',
    'pull request 91',
    'codex',
    'brain-dev',
    'started 10:00:00 UTC',
    'running 12m 00s',
    'round 2 of 3'
  ])
  expect(root.textContent).toContain('WAITING ON YOU · 2m 00s · SINCE 10:10:00 UTC')
  expect(root.querySelector('[aria-label="What to do"]')?.getAttribute('data-emphasis')).toBe('strong')
  expect(root.textContent).toContain('A ruling is due')
  expect(root.textContent).toContain('vinaya task resume')
  expect(root.textContent).toContain(
    `Vinaya Brain only reads. Run it from a checkout of ${REPOSITORY}; the task moves on when the loop picks it up.`
  )
})

test('without a terminal reader it has no terminal, and its rounds show the same facts with nothing to press', async () => {
  const container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
  await act(async () =>
    root.render(
      <LibraryTaskPage repository={REPOSITORY} taskNumber={17} task={waitingTask} now={NOW} backHref='/live' />
    )
  )
  expect(container.querySelector('[aria-label="Terminal"]')).toBeNull()
  expect(container.textContent).not.toContain('Click an agent')
  expect(container.querySelectorAll('[data-seat-row]')).toHaveLength(4)
  expect(container.querySelector('[data-seat-row] button')).toBeNull()
  expect(container.textContent).toContain('confidence 91')
})

test('says why it has no task to show, and says the connection dropped while it holds one', async () => {
  const container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
  const show = (kind: BoardStatus['kind'], task?: TaskView) =>
    act(async () =>
      root.render(
        <TaskPageView
          repository={REPOSITORY}
          taskNumber={17}
          task={task}
          now={NOW}
          read={read}
          status={{ kind, label: 'Disconnected', detail: 'The picture below may be out of date.' }}
        />
      )
    )
  const panel = () => container.querySelector('[data-slot="state-panel"], [data-slot="reading-log"]')
  for (const [kind, state, words] of [
    ['connecting', 'loading', 'Reading this task'],
    ['disconnected', 'disconnected', 'this task was not received'],
    ['credential-failure', 'failed', 'This task could not be read'],
    ['source-limited', 'partial', 'This task is not in what was read'],
    ['live', 'not-found', 'This task is not on the board']
  ] as const) {
    await show(kind)
    expect(panel()?.getAttribute('data-state') ?? 'loading').toBe(state)
    expect(panel()?.textContent).toContain(words)
  }
  await show('disconnected', waitingTask)
  expect(container.querySelector('[aria-label="Connection"]')?.textContent).toContain('may be out of date')
  expect(container.querySelector('[aria-label="Task facts"]')).not.toBeNull()
  await show('live', waitingTask)
  expect(container.querySelector('[aria-label="Connection"]')).toBeNull()
})

test('keeps the focus on the page when the task arrives after a Reconnect', async () => {
  const container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
  const show = (kind: BoardStatus['kind'], onRetry?: () => void, task?: TaskView) =>
    act(async () =>
      root.render(
        <TaskPageView
          repository={REPOSITORY}
          taskNumber={17}
          task={task}
          now={NOW}
          read={read}
          status={{ kind, label: 'Disconnected', detail: 'Not connected.' }}
          onRetry={onRetry}
        />
      )
    )
  await show('disconnected', () => {})
  const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Reconnect')
  button?.focus()
  await act(async () => button?.click())
  await show('connecting')
  await show('live', undefined, waitingTask)
  expect(container.contains(button ?? null)).toBe(false)
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Task 17"]'))
})

test('preserves the header repository choice on the way back to Mission Control', async () => {
  const root = await render(waitingTask, new URLSearchParams({ repository: 'acme/other-repo', ignored: 'value' }))
  expect(root.querySelector('a[data-task-back]')?.getAttribute('href')).toBe(
    '/mission-control?repository=acme%2Fother-repo'
  )
})

test('shows the recorded tracker link in a browser without URL.parse', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(URL, 'parse')
  Object.defineProperty(URL, 'parse', { configurable: true, value: undefined })
  try {
    const root = await render()
    expect(root.querySelector('[aria-label="Task facts"] a')?.getAttribute('href')).toBe(TRACKER)
  } finally {
    if (descriptor) Object.defineProperty(URL, 'parse', descriptor)
    else Reflect.deleteProperty(URL, 'parse')
  }
})

test('shows turns, the recorded verdict and separate finding counts, and the task details panels', async () => {
  const root = await render()
  const rounds = root.querySelector('[aria-label="Rounds"]')
  expect(rounds?.querySelector('[aria-label="Code review: changes requested"]')).not.toBeNull()
  expect(rounds?.textContent).toContain('started 10:00:00 UTC · 4m 00s')
  expect(rounds?.textContent).toContain('10:05:00 → 10:08:00 · 3m 00sconfidence 91%')
  expect(rounds?.textContent).toContain('Code reviewChanges requested')
  expect(rounds?.querySelector('[data-seat-row="code-reviewer"] [data-verdict-counts]')?.textContent).toBe(
    'Blocking: 1 · Findings: 1 high · 1 low'
  )
  expect(rounds?.textContent).toContain('Not reviewed')
  expect(rounds?.textContent).not.toContain('Blocking: 0')
  expect(rounds?.textContent?.indexOf('Round 2')).toBeLessThan(rounds?.textContent?.indexOf('Round 1') ?? -1)
  const details = await openDetails(root)
  expect(details?.textContent).toContain('Developer4m 00sCode review3m 00sSecurity reviewunknownWaiting on you5m 00s')
  expect(details?.textContent).toContain(
    'TokensRound 1Developer1,200Code reviewnot countedRound 2Developer150Security reviewnot counted'
  )
  expect(details?.textContent).toContain('Total1,450, some turns not counted')
  expect(details?.textContent).toContain('Stated confidenceRound 1not asked in round oneRound 291%')
  expect(details?.textContent).toContain('FactsRepositoryacme/own-repoMachinebrain-devModelcodexRound limit3')
  expect(details?.textContent).toContain('Mergednot yet, per the Log')
})

const blankAdviceSession: AdviceSessionView = {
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

const recordedAdvice: AdviceView = {
  asked: true,
  open: false,
  reason: null,
  decision: null,
  advisor: {
    state: 'done',
    agent: 'claude-code',
    model: 'sonnet',
    startedAt: START,
    endedAt: START + MIN,
    durationMs: MIN,
    inputTokens: 3000,
    outputTokens: 600,
    cacheReadInputTokens: 720,
    outcome: 'ruling',
    reason: null
  },
  checker: {
    state: 'done',
    agent: 'codex',
    model: 'gpt',
    startedAt: START + MIN,
    endedAt: START + 2 * MIN,
    durationMs: MIN,
    inputTokens: 1600,
    outputTokens: 200,
    cacheReadInputTokens: 0,
    outcome: 'holds',
    reason: null
  }
}

test('shows the Advisor and the advice check, their recorded facts and every decision in words', async () => {
  const decisions = [
    ['posted', 'Posted as the ruling'],
    ['posted_changed', 'Changed and posted as the ruling'],
    ['other_ruling', 'Posted a different ruling'],
    ['accepted', 'Accepted the advice'],
    ['dismissed', 'Dismissed the advice']
  ] as const
  const unread = {
    ...recordedAdvice,
    advisor: { ...blankAdviceSession, state: 'done' as const, outcome: 'toString' },
    checker: blankAdviceSession,
    question: 'PRIVATE QUESTION TEXT',
    answer: 'PRIVATE ANSWER TEXT'
  }
  const root = await render({
    ...waitingTask,
    rounds: [
      {
        ...firstRound,
        advice: [
          ...decisions.map(([decision]) => ({ ...recordedAdvice, decision: { decision, at: START + 3 * MIN } })),
          unread
        ]
      },
      secondRound
    ]
  })
  const cards = root.querySelectorAll('[data-round-advice]')
  expect(cards.length).toBe(6)
  const advisor = cards[0]?.querySelector('[data-advice-agent="advisor"]')
  const checker = cards[0]?.querySelector('[data-advice-agent="checker"]')
  expect(advisor?.textContent).toContain(
    'AdvisorProposed a rulingAgent claude-code · model sonnet10:00:00 → 10:01:00 · 1m 00s'
  )
  expect(checker?.textContent).toContain('Advice checkAnswer holdsAgent codex · model gpt10:01:00 → 10:02:00 · 1m 00s')
  for (const [index, [, words]] of decisions.entries()) {
    expect(cards[index]?.textContent).toContain(`Person's decision${words}Decided at10:03:00`)
  }
  expect(cards[5]?.textContent).toContain('AdvisorunknownAgent unknown · model unknownunknown → unknown · unknown')
  // a check that never ran and a decision not made are left out, not written as unknown
  expect(cards[5]?.textContent).not.toContain('Advice check')
  expect(cards[5]?.textContent).not.toContain("Person's decision")
  expect(root.textContent).not.toContain('PRIVATE QUESTION TEXT')
  expect(root.textContent).not.toContain('PRIVATE ANSWER TEXT')
})

test('lists advice usage separately and preserves the existing total, including its incomplete count', async () => {
  const root = await render({ ...waitingTask, rounds: [{ ...firstRound, advice: [recordedAdvice] }, secondRound] })
  const tokens = (await openDetails(root)).querySelector('[aria-label="Tokens"]')
  expect(tokens?.textContent).toContain('Advisor3,000 input · 600 output · 720 cache read')
  expect(tokens?.textContent).toContain('Advice check1,600 input · 200 output · 0 cache read')
  expect(tokens?.textContent).toContain('Total1,450, some turns not counted')
})

test('keeps the existing round and notice markup for a task from before advice was sent', async () => {
  const root = await render()
  const rounds = root.querySelector('[aria-label="Rounds"]')
  expect(
    Array.from(rounds?.querySelectorAll('[data-seat-row]') ?? [], (node) => node.getAttribute('data-seat-row'))
  ).toEqual(['developer', 'security', 'developer', 'code-reviewer'])
  expect(rounds?.querySelector('[data-round-advice]')).toBeNull()
  const notice = root.querySelector('[aria-label="What to do"]')
  expect(
    Array.from(notice?.firstElementChild?.nextElementSibling?.children ?? [], (node) => node.getAttribute('data-slot'))
  ).toEqual(['alert-title', null, 'alert-action', 'alert-description'])
  const tokens = (await openDetails(root)).querySelector('[aria-label="Tokens"]')
  expect(tokens?.textContent).toContain(
    'Round 1Developer1,200Code reviewnot countedRound 2Developer150Security reviewnot countedTotal1,450'
  )
})

test('a vibe task shows none of the values it never records, and a loop task shows them all', async () => {
  const [developer] = secondRound.seats as [RoundView['seats'][number]]
  const recorded: TaskView = {
    ...waitingTask,
    ran: { release: '1.2.3', engine: 'engine 4', loop: 'vinaya-strict', rules: '7' },
    rounds: [firstRound, { ...secondRound, seats: [developer] }]
  }
  const page = async (task: TaskView) => {
    const container = await render(task)
    const details = await openDetails(container)
    return {
      facts: container.querySelector('[aria-label="Task facts"]')?.textContent,
      cards: container.querySelector('[aria-label="Rounds"]')?.textContent,
      details: details.textContent,
      whole: document.body.textContent
    }
  }
  const loop = await page(recorded)
  expect(loop.facts).toEndWith('round 2 of 3')
  expect(loop.cards).toContain('confidence 91%')
  expect(loop.cards).toContain('confidence not asked in round one')
  expect(loop.details).toContain('Engineengine 4')
  expect(loop.details).toContain('Loop rules7')
  expect(loop.details).toContain('Round limit3')
  expect(loop.details).toContain('Stated confidenceRound 1not asked in round oneRound 291%')

  await act(async () => root.unmount())
  const vibe = await page({
    ...recorded,
    ran: { release: '1.2.3', engine: null, loop: 'vibe', rules: null },
    roundLimit: null,
    reviewerRoles: ['code-reviewer'],
    rounds: recorded.rounds.map((round) => ({ ...round, confidence: null }))
  })
  expect(vibe.facts).toEndWith('round 2')
  expect(vibe.details).toContain('What ranVinaya1.2.3Loopvibe')
  expect(vibe.details).toContain('ModelcodexMerged')
  for (const words of [/confidence/i, /round limit/i, /Engine/, /Loop rules/, /unknown/i, /not recorded/i, / of 3/])
    expect(vibe.whole).not.toMatch(words)
})

test('keeps the confidence recorded on a task whose newest run is a vibe one', async () => {
  const root = await render({ ...waitingTask, ran: { release: null, engine: null, loop: 'vibe', rules: null } })
  expect(root.querySelector('[aria-label="Rounds"]')?.textContent).toContain('confidence 91%')
  expect((await openDetails(root)).textContent).toContain('Stated confidenceRound 1not asked in round oneRound 291%')
})

test('counts the time of a turn still at work up to now', async () => {
  const working = { seat: 'developer', state: 'working' as const, startedAt: NOW - 3 * MIN, endedAt: null }
  const coming = { seat: 'code-reviewer', state: 'not_started' as const }
  const root = await render({
    ...waitingTask,
    state: 'running',
    rounds: [{ ...firstRound, reviewers: [], seats: [working, coming] }]
  })
  const row = (seat: string) => root.querySelector(`[data-seat-row="${seat}"]`)?.textContent
  expect(row('developer')).toContain('10:09:00 → working, 3m 00s')
  expect(row('code-reviewer')).toContain('not started yet')
  expect((await openDetails(root)).textContent).toContain('Developer3m 00s')
})

test('includes usage and unknown turns with no recorded round in the total', async () => {
  const root = await render({
    ...waitingTask,
    rounds: [],
    tokens: {
      developer: { input: 9, output: 4, unknownTurns: 1 }
    }
  })
  expect((await openDetails(root)).textContent).toContain('TokensTotal13, 1 turn not counted')
})

test('marks the total incomplete when a completed seat has no recorded usage', async () => {
  const root = await render({
    ...waitingTask,
    rounds: [firstRound],
    tokens: { developer: { input: 1000, output: 200, unknownTurns: 0 } }
  })
  const details = await openDetails(root)
  expect(details?.textContent).toContain('Code reviewnot countedTotal1,200, some turns not counted')
})

test('marks the total incomplete when a later round has no usage for the same seat', async () => {
  const root = await render({
    ...waitingTask,
    rounds: [
      { ...firstRound, seats: firstRound.seats.filter(({ seat }) => seat === 'developer') },
      { ...secondRound, seats: secondRound.seats.filter(({ seat }) => seat === 'developer'), tokens: undefined }
    ],
    tokens: { developer: { input: 1000, output: 200, unknownTurns: 0 } }
  })
  const details = await openDetails(root)
  expect(details?.textContent).toContain(
    'TokensRound 1Developer1,200Round 2Developernot countedTotal1,200, some turns not counted'
  )
})

test('uses plain numbers and unknown values when the older view omits facts', async () => {
  const root = await render({
    ...waitingTask,
    state: 'merged',
    trackerUrl: 'javascript:void(0)',
    prUrl: undefined,
    prState: 'merged',
    prStateSince: NOW,
    startedAt: undefined,
    roundLimit: undefined,
    rounds: [],
    waitedMs: undefined,
    tokens: {}
  })
  const facts = root.querySelector('[aria-label="Task facts"]')
  expect(facts?.querySelectorAll('a')).toHaveLength(0)
  expect([...(facts?.children ?? [])].map((el) => el.textContent)).toContain('91')
  expect(facts?.textContent).toContain('started unknownrunning unknownround unknown of unknown')
  expect(root.textContent).not.toContain('WAITING ON YOU')
  const details = await openDetails(root)
  expect(details.textContent).toContain('Totalnot counted')
  expect(details.textContent).toContain('Merged10:12:00 UTC')
})

test('choosing a seat jumps to its first visible line and skips older runs, earlier turns and filtered lines', async () => {
  const root = await render()
  expect(root.querySelectorAll('[data-terminal-line]')).toHaveLength(9)
  const choose = async (label: string) => {
    const button = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    if (!button) throw new Error(`Missing control: ${label}`)
    await act(async () => button.click())
  }
  await choose('Show Developer in round 2 in the terminal (done)')
  expect(jumped).toEqual(['7'])
  await choose('Show Developer in round 1 in the terminal (done)')
  expect(jumped).toEqual(['7', '4'])
  await choose('Show Code review in round 1 in the terminal (changes requested)')
  expect(jumped).toEqual(['7', '4', '5'])
  await choose('Show Security review in round 2 in the terminal (no word back)')
  expect(jumped).toEqual(['7', '4', '5'])
  // The seats menu toggles the Developer filter: open it, tick Developer, close it.
  const toggleDeveloper = async () => {
    const trigger = root.querySelector<HTMLElement>('[data-terminal-filter="seats"]')
    if (!trigger) throw new Error('Missing seats terminal filter')
    await act(async () => trigger.click())
    const developer = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent?.trim() === 'Developer'
    )
    if (!developer) throw new Error('Missing Developer terminal filter')
    await act(async () => developer.click())
    if (trigger.getAttribute('aria-expanded') === 'true') await act(async () => trigger.click())
  }
  await toggleDeveloper()
  await choose('Show Code review in round 1 in the terminal (changes requested)')
  expect(jumped).toEqual(['7', '4', '5'])
  await choose('Show Developer in round 2 in the terminal (done)')
  expect(jumped).toEqual(['7', '4', '5', '7'])
  await toggleDeveloper()
  const failures = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === 'Failures (1)'
  )
  if (!failures) throw new Error('Missing Failures terminal filter')
  await act(async () => failures.click())
  expect(
    [...root.querySelectorAll('[data-terminal-line]')].map((line) => line.getAttribute('data-terminal-line'))
  ).toEqual(['9'])
  await choose('Show Code review in round 1 in the terminal (changes requested)')
  expect(jumped).toEqual(['7', '4', '5', '7'])
})

test('choosing a reviewer jumps to its first visible line when the start times are unknown', async () => {
  const root = await render({
    ...waitingTask,
    startedAt: null,
    rounds: [
      {
        ...firstRound,
        startedAt: null,
        seats: [{ seat: 'code-reviewer', state: 'changes_requested', startedAt: null, endedAt: null }]
      }
    ]
  })
  const reviewer = root.querySelector<HTMLButtonElement>(
    'button[aria-label="Show Code review in round 1 in the terminal (changes requested)"]'
  )
  if (!reviewer) throw new Error('Missing Code review control')
  await act(async () => reviewer.click())
  expect(jumped).toEqual(['5'])
})

test.each([null, 7])('choosing a seat finds its turn by its times when its lines carry round %p', async (round) => {
  const unnumbered = [START, START + 3 * MIN].map((at, index) => ({
    ...line(index + 1, 'Developer', 1, at),
    round
  }))
  const container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
  const seats = [{ seat: 'developer', state: 'done' as const, startedAt: START + 2 * MIN, endedAt: START + 4 * MIN }]
  const task: TaskView = { ...waitingTask, rounds: [{ ...firstRound, seats }] }
  const readThem: TerminalFetch = async (after) => ({
    lines: after === 0 ? unnumbered : [],
    next: 2,
    more: false,
    leftOut: 0
  })
  await act(async () =>
    root.render(<TaskPageView repository={REPOSITORY} taskNumber={task.task} task={task} now={NOW} read={readThem} />)
  )
  const developer = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Show Developer in round 1 in the terminal (done)"]'
  )
  if (!developer) throw new Error('Missing Developer control')
  await act(async () => developer.click())
  expect(jumped).toEqual(['2'])
})

test('choosing the security seat jumps to a line recorded under its old title', async () => {
  const oldLines = [line(1, 'Developer', 1, START), line(2, 'Security', 1, START + MIN)]
  const readOld: TerminalFetch = async (after) => ({
    lines: after === 0 ? oldLines : [],
    next: 2,
    more: false,
    leftOut: 0
  })
  const container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
  const task = {
    ...waitingTask,
    startedAt: null,
    rounds: [
      {
        ...firstRound,
        startedAt: null,
        seats: [{ seat: 'security', state: 'changes_requested' as const, startedAt: null, endedAt: null }]
      }
    ]
  }
  await act(async () =>
    root.render(
      <TestSearchParams.Provider value={null}>
        <TaskPageView repository={REPOSITORY} taskNumber={task.task} task={task} now={NOW} read={readOld} />
      </TestSearchParams.Provider>
    )
  )
  const security = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Show Security review in round 1 in the terminal (changes requested)"]'
  )
  if (!security) throw new Error('Missing Security review control')
  await act(async () => security.click())
  expect(jumped).toEqual(['2'])
})

test("seat titles name every one of Vinaya's Log roles exactly as the roles do", () => {
  expect(SEAT_TITLES).toEqual(Object.fromEntries(VINAYA_LOG_ROLES.map((role) => [role.name, role.title])))
})

test('a line written before a seat was renamed filters under the seat as it is called now', () => {
  expect(currentSeatTitle('Security')).toBe(SEAT_TITLES.security as string)
  expect(currentSeatTitle('Code review')).toBe('Code review')
  for (const now of Object.values(EARLIER_SEAT_TITLES)) expect(Object.values(SEAT_TITLES)).toContain(now)
  expect(TERMINAL_SEATS).toEqual(['Developer', 'Code review', 'Security review', 'Loop'])
})
