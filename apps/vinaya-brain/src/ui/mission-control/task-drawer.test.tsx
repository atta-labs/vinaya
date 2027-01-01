import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AdviceSessionView, AdviceView, RoundView, TaskView } from '@/lib/mission-control/protocol'
import { TaskDrawer } from './task-drawer'

const NOW = Date.parse('2026-11-01T10:30:00.000Z')
const MIN = 60_000
const TRACKER = 'https://example.com/issues/17?view=open'

function task(overrides: Partial<TaskView>): TaskView {
  return {
    task: 17,
    title: 'Show the details',
    state: 'running',
    amber: false,
    reason: null,
    decision: null,
    pr: null,
    prState: null,
    prStateSince: null,
    nowLine: 'Review underway',
    lastSign: NOW,
    whoActs: 'developer',
    command: null,
    model: null,
    machine: null,
    reviewerRoles: [],
    attentionSince: null,
    story: [],
    rounds: [],
    tokens: {},
    ...overrides
  }
}

function round(overrides: Partial<RoundView>): RoundView {
  return {
    n: 1,
    startedAt: null,
    endedAt: null,
    wallMs: null,
    outcome: null,
    checksGreen: null,
    agents: {},
    seats: [],
    confidence: null,
    reviewers: [],
    findings: null,
    ...overrides
  }
}

let dom: JSDOM
let root: Root
const saved = new Map<string, PropertyDescriptor | undefined>()

beforeAll(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  const window = dom.window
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
})

afterAll(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  dom.window.close()
})

beforeEach(() => {
  root = createRoot(document.getElementById('root') as HTMLElement)
})

afterEach(async () => {
  await act(async () => root.unmount())
})

async function show(overrides: Partial<TaskView>) {
  await act(async () =>
    root.render(<TaskDrawer repository='example/own-repo' task={task(overrides)} now={NOW} open onClose={() => {}} />)
  )
  const dialog = document.querySelector('[role="dialog"]')
  if (!dialog) throw new Error('Task drawer did not open')
  return dialog
}

async function chooseTab(name: string) {
  const tab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
    (element) => element.textContent === name
  )
  if (!tab) throw new Error(`No ${name} tab`)
  await act(async () => tab.click())
  expect(tab.getAttribute('aria-selected')).toBe('true')
  const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '')
  if (!panel) throw new Error(`No ${name} panel`)
  return panel
}

const noSession: AdviceSessionView = {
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
const checked: AdviceView = {
  asked: true,
  open: true,
  reason: null,
  advisor: { ...noSession, state: 'done', outcome: 'ruling' },
  checker: { ...noSession, state: 'done', outcome: 'holds' },
  decision: null
}

test.each<[string, Partial<AdviceView>, string]>([
  ['ready', {}, 'A checked answer is ready.'],
  ['working', { advisor: { ...noSession, state: 'working' }, checker: noSession }, 'The Advisor is at work.'],
  ['checking', { checker: { ...noSession, state: 'working' } }, 'The Advisor’s answer is being checked.'],
  ['held back', { checker: { ...checked.checker, outcome: 'not_proven' } }, 'The Advisor’s answer was held back.'],
  [
    'held back after the check fell silent',
    { checker: { ...noSession, state: 'no_word' } },
    'The Advisor’s answer was held back.'
  ],
  [
    'left to a person',
    { advisor: { ...checked.advisor, outcome: 'person' }, checker: noSession },
    'The Advisor says a person must decide.'
  ],
  [
    'no answer',
    { advisor: { ...checked.advisor, outcome: 'no_answer' }, checker: noSession },
    'No answer came from the Advisor.'
  ],
  ['silent', { advisor: { ...noSession, state: 'no_word' }, checker: noSession }, 'No answer came from the Advisor.'],
  ...(
    [
      ['switched_off', 'the Advisor is switched off'],
      ['not_set', 'the Advisor was not enabled for this run'],
      ['no_question', 'there was no question to ask'],
      ['person_only', 'the question requires a person'],
      ['host_paused', 'the host paused Advisor requests'],
      ['daily_limit', 'the daily limit was reached'],
      ['unreadable', 'information needed to ask could not be read']
    ] as const
  ).map(([reason, why]): [string, Partial<AdviceView>, string] => [
    reason,
    { asked: false, reason, advisor: noSession, checker: noSession },
    `The Advisor was not asked because ${why}.`
  ]),
  [
    'unknown reason',
    { asked: false, reason: 'future_reason', advisor: noSession, checker: noSession },
    'The Advisor was not asked, and the reason is unknown.'
  ]
])('states the open pause’s advice status when %s', async (_, overrides, sentence) => {
  const command = 'vinaya pr rule 17 --file <ruling.md>'
  const dialog = await show({
    state: 'needs_you',
    reason: 'A ruling is due',
    command,
    rounds: [
      round({ n: 1, advice: [{ ...checked, open: false }] }),
      round({
        n: 2,
        advice: [
          { ...checked, ...overrides },
          { ...checked, open: false }
        ]
      })
    ]
  })
  const notice = dialog.querySelector('[aria-label="What to do"]')
  const status = notice?.querySelectorAll('[data-advice-notice]')
  expect(status?.length).toBe(1)
  expect(status?.[0]?.textContent).toBe(sentence)
  expect(status?.[0]?.previousElementSibling?.textContent).toBe('A ruling is due')
  expect(notice?.querySelector('[data-slot="alert-action"]')?.textContent).toContain(command)
})

test('leaves advice history out of the notice and shows its verdicts only on the recorded rounds', async () => {
  const dialog = await show({
    state: 'needs_you',
    reason: 'Another ruling is due',
    command: 'vinaya task resume',
    rounds: [
      round({ advice: [{ ...checked, open: false, decision: { decision: 'dismissed', at: NOW } }] }),
      round({ n: 2 })
    ]
  })
  expect(dialog.querySelector('[data-advice-notice]')).toBeNull()
  const panel = await chooseTab('Rounds')
  const headings = Array.from(panel.querySelectorAll('thead th'), (cell) => cell.textContent)
  expect(headings).toEqual(['Rnd', 'Time', 'Confid.'])
  const rows = panel.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(3)
  const [first, advice, second] = rows
  expect(first?.querySelector('th')?.textContent).toBe('R1')
  expect(advice?.children).toHaveLength(1)
  const cell = advice?.querySelector('td')
  expect(cell?.getAttribute('colspan')).toBe(String(headings.length))
  expect(cell?.getAttribute('headers')).toBe(first?.querySelector('th')?.id)
  expect(cell?.textContent).toBe(
    "AdvisorProposed a rulingAdvice checkAnswer holdsPerson's decisionDismissed the advice"
  )
  expect(second?.querySelector('th')?.textContent).toBe('R2')
})

test('spans the row of an advice over the reviewer columns too, and gives a round without one no row', async () => {
  await show({
    reviewerRoles: ['code-reviewer', 'security'],
    rounds: [round({ n: 1 }), round({ n: 2, advice: [checked, { ...checked, open: false }] })]
  })
  const panel = await chooseTab('Rounds')
  const rows = panel.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(3)
  expect(rows[1]?.querySelector('th')?.textContent).toBe('R2')
  expect(rows[2]?.querySelector('td')?.getAttribute('colspan')).toBe('5')
  expect(rows[2]?.querySelectorAll('dl')).toHaveLength(2)
})

test('shows the recorded tracker and task identity, needs-you command and note, and privacy foot', async () => {
  const dialog = await show({
    trackerUrl: TRACKER,
    model: 'opus',
    machine: 'brain-dev',
    group: 'Board',
    state: 'needs_you',
    attentionSince: NOW - 2 * MIN,
    reason: 'A ruling is due',
    command: 'vinaya task status'
  })
  const head = dialog.querySelector('[data-slot="sheet-header"]')
  expect(head?.textContent).toContain('example/own-repo')
  expect(head?.textContent).toContain('· opus')
  expect(head?.textContent).not.toContain('brain-dev')
  expect(head?.querySelector('h2')?.textContent).toBe('Show the details')
  const tracker = head?.querySelector('a[target="_blank"]')
  expect(tracker?.getAttribute('href')).toBe(TRACKER)
  expect(tracker?.textContent?.trim()).toBe('#17')
  expect(tracker?.querySelector('svg')).not.toBeNull()
  const page = head?.querySelector('a[href="/mission-control/task/example/own-repo/17"]')
  expect(page?.textContent?.trim()).toBe('Open task page')
  expect(dialog.querySelector('button[data-slot="sheet-close"]')?.textContent).toBe('Close')

  const needsYou = dialog.querySelector('[role="region"][aria-label="What to do"]')
  expect(needsYou?.textContent).toContain('WAITING ON YOU · 2m')
  expect(needsYou?.getAttribute('data-emphasis')).toBe('strong')
  expect(needsYou?.textContent).toContain('A ruling is due')
  expect(needsYou?.textContent).toContain('vinaya task status')
  expect(needsYou?.textContent).toContain(
    'Vinaya Brain only reads. Run it from a checkout of example/own-repo; the task moves on when the loop picks it up.'
  )
  expect(dialog.querySelector('[data-slot="sheet-footer"]')).toBeNull()
})

test("says where the task and its pull request stand, in the board's words and colours", async () => {
  const PR = 'https://example.com/pull/91'
  const dialog = await show({ state: 'merged', pr: 91, prUrl: PR, prState: 'merged', prStateSince: NOW })
  const standing = dialog.querySelector('[aria-label="Where it stands"]')
  const marks = Array.from(standing?.querySelectorAll('[data-slot="status-mark"]') ?? [])
  expect(marks.map((mark) => [mark.getAttribute('data-kind'), mark.textContent])).toEqual([
    ['task', 'Merged'],
    ['pull-request', 'Merged']
  ])
  for (const mark of marks) expect(mark.className).toContain('text-chart-5')
  expect(standing?.querySelector('a')?.getAttribute('href')).toBe(PR)
  expect(standing?.querySelector('a')?.textContent?.trim()).toBe('pull request 91')

  const none = (await show({ state: 'needs_a_look' })).querySelector('[aria-label="Where it stands"]')
  expect(none?.textContent).toBe('Needs a lookNo pull request')
  expect(none?.querySelector('[data-kind="task"]')?.className).toContain('text-warning-ink')
})

test('uses plain task numbers for missing or unsafe tracker links and names unknown usage', async () => {
  for (const trackerUrl of [
    undefined,
    'javascript:void(0)',
    'https://[invalid',
    'https://user:password@example.com/17'
  ]) {
    const dialog = await show({ trackerUrl, state: 'needs_you', waitedMs: MIN })
    const head = dialog.querySelector('[data-slot="sheet-header"]')
    expect(head?.textContent).toContain('#17')
    expect(head?.textContent).toContain('· model unknown')
    expect(head?.querySelectorAll('a')).toHaveLength(1)
    expect(dialog.querySelector('[role="region"][aria-label="What to do"]')?.textContent).toContain(
      'WAITING ON YOU · unknown'
    )
  }
  const usage = await chooseTab('Usage')
  expect(figuresOf(usage)).toEqual(['Running for', 'unknown', 'Waited on you', 'unknown', 'Tokens', 'unknown'])
})

test('opens a recorded tracker link on browsers without URL.parse', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(URL, 'parse')
  Object.defineProperty(URL, 'parse', { configurable: true, value: undefined })
  try {
    const dialog = await show({ trackerUrl: TRACKER })
    expect(dialog.querySelector('a[target="_blank"]')?.getAttribute('href')).toBe(TRACKER)
  } finally {
    if (descriptor) Object.defineProperty(URL, 'parse', descriptor)
    else Reflect.deleteProperty(URL, 'parse')
  }
})

test('includes reviewer seats recorded before a verdict or policy is available', async () => {
  await show({
    rounds: [
      round({
        seats: [
          { seat: 'developer', state: 'done' },
          { seat: 'code-reviewer', state: 'working' },
          { seat: 'accessibility', state: 'not_started' }
        ]
      })
    ]
  })
  const rounds = await chooseTab('Rounds')
  expect(Array.from(rounds.querySelectorAll('thead th'), (cell) => cell.textContent)).toEqual([
    'Rnd',
    'Time',
    'Confid.',
    'code-reviewer',
    'accessibility'
  ])
  const cells = Array.from(rounds.querySelectorAll('tbody tr:nth-child(1) td'), (c) => c.textContent)
  expect(cells[2]).toBe('unknown')
  expect(cells[3]).toBe('unknown')
})

test('reads the story and the rounds in the zone the server served', async () => {
  await show({
    timeZone: 'Asia/Bangkok',
    story: [
      { id: 'a', at: Date.UTC(2026, 10, 1, 4, 33, 34), kind: 'done', text: 'Done', personNeeded: false, command: null }
    ],
    rounds: [round({ startedAt: Date.UTC(2026, 10, 1, 4, 33, 34) })]
  })
  const story = await chooseTab('Story')
  expect(story.textContent).toContain('11:33:34')
  expect(story.querySelector('[title="11:33:34 Asia/Bangkok"]')).not.toBeNull()
  const rounds = await chooseTab('Rounds')
  expect(rounds.querySelector('[title="started 11:33:34 Asia/Bangkok"]')).not.toBeNull()
})

/** Each usage figure as its label, then its value, in the order they stand. */
const figuresOf = (usage: Element) =>
  Array.from(usage.querySelectorAll('[data-slot="stat"]'), (stat) => [
    stat.querySelector('[data-slot="stat-label"]')?.textContent,
    stat.querySelector('[data-slot="stat-value"]')?.textContent
  ]).flat()

test('uses the recorded ready time and shows unknown when an ended run lacks it', async () => {
  for (const [readyAt, expected] of [
    [undefined, 'unknown'],
    [null, 'unknown'],
    [NOW - 3 * MIN, '7m 00s']
  ] as const) {
    await show({ state: 'ready_to_merge', startedAt: NOW - 10 * MIN, readyAt })
    const usage = await chooseTab('Usage')
    expect(figuresOf(usage).slice(0, 2)).toEqual(['Running for', expected])
  }
})

test('shows the total wait only when the current wait can be aged or there is no current wait', async () => {
  for (const [state, attentionSince, waitedMs, expected] of [
    ['ready_to_merge', null, 0, 'unknown'],
    ['needs_a_look', null, 3 * MIN, 'unknown'],
    ['ready_to_merge', NOW - 2 * MIN, 0, '2m 00s'],
    ['needs_a_look', NOW - 2 * MIN, 3 * MIN, '5m 00s'],
    ['running', null, 0, '0s'],
    ['merged', null, 3 * MIN, '3m 00s'],
    ['closed', null, 3 * MIN, '3m 00s']
  ] as const) {
    await show({ state, attentionSince, waitedMs })
    const usage = await chooseTab('Usage')
    expect(figuresOf(usage).slice(2, 4)).toEqual(['Waited on you', expected])
  }
})

test('draws the story newest first, each length on its own entry, and leaves the data oldest first', async () => {
  const entry = (id: string, at: number, lengthMs: number | null): TaskView['story'][number] => ({
    id,
    at,
    kind: 'done',
    text: `${id} finished`,
    personNeeded: false,
    command: null,
    lengthMs
  })
  const story = [
    entry('oldest', NOW - 3 * MIN, 4_000),
    entry('middle', NOW - 2 * MIN, null),
    entry('newest', NOW - MIN, 9_000)
  ]
  const dialog = await show({ story })
  const lines = Array.from(dialog.querySelectorAll('[data-story-line]'))
  expect(lines.map((line) => line.getAttribute('data-story-line'))).toEqual(['newest', 'middle', 'oldest'])
  expect(lines.map((line) => line.querySelector('[title="Duration"]')?.textContent)).toEqual(['9s', '', '4s'])
  expect(story.map((line) => line.id)).toEqual(['oldest', 'middle', 'newest'])
})

test('shows story lengths, per-seat review results and known or partial usage', async () => {
  const findings = { blocking: 1, nonBlocking: 2, unclassified: 0, severities: { high: 2, low: 1 } }
  const flagged = { blocking: 1, nonBlocking: 0, unclassified: 0, severities: { flagged: 1 } }
  const dialog = await show({
    state: 'needs_you',
    attentionSince: NOW - 2 * MIN,
    startedAt: NOW - 10 * MIN,
    waitedMs: 3 * MIN,
    tokens: {
      developer: { input: 1_000, output: 400, unknownTurns: 0 },
      security: { input: null, output: 200, unknownTurns: 1 }
    },
    story: [
      {
        id: 'first',
        at: NOW - MIN,
        kind: 'done',
        text: 'Checks finished',
        personNeeded: false,
        command: null,
        lengthMs: 4_000
      },
      { id: 'second', at: null, kind: 'waiting', text: 'A ruling is due', personNeeded: true, command: null }
    ],
    reviewerRoles: ['code-reviewer', 'security'],
    rounds: [
      round({
        startedAt: NOW - 4 * MIN,
        wallMs: MIN,
        confidence: 87,
        reviewers: [
          { role: 'code-reviewer', outcome: 'changes_requested', blocking: 1, shared: false, findings },
          { role: 'security', outcome: 'changes_requested', blocking: 1, shared: false, findings: flagged }
        ]
      }),
      round({
        n: 2,
        findings: flagged,
        reviewers: [
          { role: 'code-reviewer', outcome: 'changes_requested', blocking: null, shared: true, findings },
          { role: 'security', outcome: 'approve', blocking: 0, shared: false, findings: null }
        ]
      })
    ]
  })
  const story = dialog.querySelector('[role="tabpanel"]')
  expect(story?.textContent).toContain('10:29:00')
  expect(story?.querySelector('[title="10:29:00 UTC"]')).not.toBeNull()
  expect(story?.textContent).toContain('4s')
  expect(story?.textContent).toContain('Checks finished')
  expect(story?.querySelector('[aria-label="Done"]')).not.toBeNull()
  expect(story?.querySelector('[aria-label="Needs a person"]')).not.toBeNull()

  const rounds = await chooseTab('Rounds')
  const [, first, second] = Array.from(rounds.querySelectorAll('tr'))
  const cellsOf = (row: Element | undefined) => Array.from(row?.querySelectorAll('td') ?? [])
  expect(first?.querySelector('[title="started 10:26:00 UTC"]')).not.toBeNull()
  expect(first?.textContent).toContain('87%')
  expect(cellsOf(first)[2]?.textContent).toBe('1 blocking')
  expect(cellsOf(first)[2]?.querySelector('[title="Changes requested · blocking 1 · 2 high · 1 low"]')).not.toBeNull()
  expect(cellsOf(first)[3]?.textContent).toBe('1 blocking')
  expect(cellsOf(first)[3]?.querySelector('[title$="· 1 flagged"]')).not.toBeNull()
  expect(cellsOf(second)[1]?.textContent).toBe('—')
  expect(cellsOf(second)[2]?.textContent).toBe('Changes requested')
  expect(cellsOf(second)[2]?.querySelector('[title="Changes requested · blocking unknown"]')).not.toBeNull()
  expect(cellsOf(second)[3]?.textContent).toBe('Approved')
  expect(cellsOf(second)[3]?.querySelector('[title="Approved · blocking 0"]')).not.toBeNull()

  const usage = await chooseTab('Usage')
  expect(figuresOf(usage)).toEqual(['Running for', '10m 00s', 'Waited on you', '5m 00s', 'Tokens', '1,600+'])
})

test('keeps its header in place while all under it scrolls', async () => {
  const dialog = await show({ state: 'needs_you', attentionSince: NOW - MIN })
  const header = dialog.querySelector('[data-slot="sheet-header"]')
  const body = dialog.querySelector('[data-slot="dialog-body"]')
  expect(dialog.className).not.toContain('overflow-y-auto')
  expect(header?.className).toContain('shrink-0')
  expect(header?.parentElement === dialog).toBe(true)
  expect(body?.className).toContain('overflow-y-auto')
  expect(body?.contains(header)).toBe(false)
  expect(body?.querySelector('[aria-label="What to do"]')).not.toBeNull()
  expect(body?.querySelector('[role="tablist"]')).not.toBeNull()
})
