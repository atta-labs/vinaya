import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { RoundView, TaskView } from '@/lib/mission-control-protocol'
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
  expect(head?.textContent).toContain('opus · studio-dev · tranche Board')
  expect(head?.querySelector('h2')?.textContent).toBe('Show the details')
  const tracker = head?.querySelector('a[target="_blank"]')
  expect(tracker?.getAttribute('href')).toBe(TRACKER)
  expect(tracker?.textContent?.trim()).toBe('#17')
  expect(tracker?.querySelector('svg')).not.toBeNull()
  const page = head?.querySelector('a[href="/task/example/own-repo/17"]')
  expect(page?.textContent).toBe('Open task page')
  expect(dialog.querySelector('button[data-slot="sheet-close"]')?.textContent).toBe('Close')

  const needsYou = dialog.querySelector('[aria-label="Needs you"]')
  expect(needsYou?.textContent).toContain('NEEDS YOU · WAITING 2m')
  expect(needsYou?.textContent).toContain('A ruling is due')
  expect(needsYou?.textContent).toContain('vinaya task status')
  expect(needsYou?.textContent).toContain(
    'Vinaya Brain only reads. Run it from a checkout of example/own-repo; the row moves on when the loop picks it up.'
  )
  expect(dialog.querySelector('[data-slot="sheet-footer"]')?.textContent).toBe(
    "Counts and severity only. Vinaya Brain never shows a finding's text or an agent's reasoning."
  )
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
    expect(head?.textContent).toContain('model unknown · machine unknown')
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
  expect(Array.from(rounds.querySelectorAll('th[scope="col"]'), (cell) => cell.textContent)).toEqual([
    'Round',
    'Time',
    'Confidence',
    'code-reviewer',
    'accessibility'
  ])
  const row = rounds.querySelector<HTMLTableRowElement>('tbody tr')
  expect(row?.cells[3]?.textContent).toBe('unknown')
  expect(row?.cells[4]?.textContent).toBe('unknown')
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
  expect(story?.textContent).toContain('10:29:00 UTC')
  expect(story?.textContent).toContain('Duration 4s')
  expect(story?.textContent).toContain('Duration unknown')
  expect(story?.textContent).toContain('Checks finished')
  expect(story?.querySelector('[aria-label="Done"]')).not.toBeNull()
  expect(story?.querySelector('[aria-label="Needs a person"]')).not.toBeNull()

  const rounds = await chooseTab('Rounds')
  const [first, second] = Array.from(rounds.querySelectorAll<HTMLTableRowElement>('tbody tr'))
  expect(first?.textContent).toContain('10:26:00 UTC')
  expect(first?.textContent).toContain('87%')
  expect(first?.cells[3]?.textContent).toBe('Changes requested2 high · 1 lowBlocking: 1')
  expect(first?.cells[4]?.textContent).toBe('Changes requested1 flaggedBlocking: 1')
  expect(second?.cells[2]?.textContent).toBe('—')
  expect(second?.cells[3]?.textContent).toBe('Changes requestedBlocking: unknown')
  expect(second?.cells[4]?.textContent).toBe('ApprovedBlocking: 0')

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
