import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { RoundView, TaskView } from '@/lib/mission-control/protocol'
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

test('shows the recorded tracker and task identity, needs-you command and note, and privacy foot', async () => {
  const dialog = await show({
    trackerUrl: TRACKER,
    model: 'opus',
    machine: 'studio-dev',
    group: 'Board',
    state: 'needs_you',
    attentionSince: NOW - 2 * MIN,
    reason: 'A ruling is due',
    command: 'vinaya task status'
  })
  const head = dialog.querySelector('[data-slot="sheet-header"]')
  expect(head?.textContent).toContain('example/own-repo')
  expect(head?.textContent).toContain('· opus')
  expect(head?.textContent).not.toContain('studio-dev')
  expect(head?.querySelector('h2')?.textContent).toBe('Show the details')
  const tracker = head?.querySelector('a[target="_blank"]')
  expect(tracker?.getAttribute('href')).toBe(TRACKER)
  expect(tracker?.textContent?.trim()).toBe('#17')
  expect(tracker?.querySelector('svg')).not.toBeNull()
  const page = head?.querySelector('a[href="/mission-control/task/example/own-repo/17"]')
  expect(page?.textContent?.trim()).toBe('Open task page')
  expect(dialog.querySelector('button[data-slot="sheet-close"]')?.textContent).toBe('Close')

  const needsYou = dialog.querySelector('[aria-label="Needs you"]')
  expect(needsYou?.textContent).toContain('NEEDS YOU · WAITING 2m')
  expect(needsYou?.textContent).toContain('A ruling is due')
  expect(needsYou?.textContent).toContain('vinaya task status')
  expect(needsYou?.textContent).toContain(
    'Vinaya Brain only reads. Run it from a checkout of example/own-repo; the row moves on when the loop picks it up.'
  )
  expect(dialog.querySelector('[data-slot="sheet-footer"]')).toBeNull()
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
    expect(dialog.querySelector('[aria-label="Needs you"]')?.textContent).toContain('WAITING unknown')
  }
  const usage = await chooseTab('Usage')
  expect(Array.from(usage.querySelectorAll('span'), (field) => field.textContent)).toEqual([
    'Running for',
    'unknown',
    'Waited on you',
    'unknown',
    'Tokens',
    'unknown'
  ])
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

test('uses the recorded ready time and shows unknown when an ended run lacks it', async () => {
  for (const [readyAt, expected] of [
    [undefined, 'unknown'],
    [null, 'unknown'],
    [NOW - 3 * MIN, '7m']
  ] as const) {
    await show({ state: 'ready_to_merge', startedAt: NOW - 10 * MIN, readyAt })
    const usage = await chooseTab('Usage')
    expect(Array.from(usage.querySelectorAll('span'), (field) => field.textContent).slice(0, 2)).toEqual([
      'Running for',
      expected
    ])
  }
})

test('shows the total wait only when the current wait can be aged or there is no current wait', async () => {
  for (const [state, attentionSince, waitedMs, expected] of [
    ['ready_to_merge', null, 0, 'unknown'],
    ['needs_a_look', null, 3 * MIN, 'unknown'],
    ['ready_to_merge', NOW - 2 * MIN, 0, '2m'],
    ['needs_a_look', NOW - 2 * MIN, 3 * MIN, '5m'],
    ['running', null, 0, '0s'],
    ['merged', null, 3 * MIN, '3m'],
    ['closed', null, 3 * MIN, '3m']
  ] as const) {
    await show({ state, attentionSince, waitedMs })
    const usage = await chooseTab('Usage')
    expect(Array.from(usage.querySelectorAll('span'), (field) => field.textContent).slice(2, 4)).toEqual([
      'Waited on you',
      expected
    ])
  }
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
  expect(cellsOf(second)[2]?.textContent).toBe('changes')
  expect(cellsOf(second)[2]?.querySelector('[title="Changes requested · blocking unknown"]')).not.toBeNull()
  expect(cellsOf(second)[3]?.textContent).toBe('approved')
  expect(cellsOf(second)[3]?.querySelector('[title="Approved · blocking 0"]')).not.toBeNull()

  const usage = await chooseTab('Usage')
  expect(Array.from(usage.querySelectorAll('span'), (field) => field.textContent)).toEqual([
    'Running for',
    '10m',
    'Waited on you',
    '5m',
    'Tokens',
    '1,600+'
  ])
})
