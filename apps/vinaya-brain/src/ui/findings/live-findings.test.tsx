import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { FindingAnswer, FindingsAnswer, ProposalAnswer, ProposalRow, ProposalsAnswer } from '@vinaya/statistics'
import { mockNextNavigation, TestSearchParams } from '@/testing/next-navigation'

mockNextNavigation()
const { LiveFindings } = await import('@vinaya/ui')
const { LiveProposals } = await import('@/ui/proposals/live-proposals')

const finding = (n: number, over: Partial<FindingAnswer> = {}): FindingAnswer => ({
  kind: 'pause',
  key: `pause:red-ci:${n}`,
  detail: `finding number ${n}`,
  count: 3,
  denominator: { known: false, reason: 'no population' },
  per: 'none',
  rate: null,
  runsOutsideRate: 0,
  runs: 2,
  tasks: ['acme/one#1', 'acme/one#2'],
  runsWithoutTask: 0,
  keptTasks: 4,
  cost: {
    rounds: { known: true, value: 4 },
    stops: { known: true, value: 0 },
    minutes: { known: true, value: 20 }
  },
  loss: { knownMinutes: 20, missingTimes: 0 },
  firstSeen: '2026-12-01T00:00:00.000Z',
  lastSeen: '2026-12-07T00:00:00.000Z',
  quiet: { since: null, laterRuns: null },
  threshold: null,
  runIds: ['r1', 'r2'],
  status: 'new',
  statusWords: 'new',
  proposals: [],
  ...over
})

const answer = (over: Partial<FindingsAnswer> = {}): FindingsAnswer => ({
  repository: 'acme/one',
  readAt: '2026-12-07T10:42:00.000Z',
  period: { name: '7d', from: '2026-11-30T00:00:00.000Z', to: '2026-12-07T00:00:00.000Z', unknownStartExcluded: 0 },
  status: 'findings',
  runsRead: 9,
  runsKept: 8,
  tooFew: null,
  thresholds: {} as FindingsAnswer['thresholds'],
  unknown: {},
  security: { stoppedTasks: 0, lastApprovedTasks: 0 },
  refusals: { count: 0, tasks: 0 },
  findings: [],
  sources: [
    { source: 'local-copy', state: 'read' },
    { source: 'log-server', state: 'read' },
    { source: 'proposals', state: 'read' }
  ],
  unreadableProposals: 0,
  ...over
})

const PROPOSAL_ID = '20261207T000000000Z-0123abcd'

const row = (n: number, group: ProposalRow['group']): ProposalRow => ({
  id: `20261207T00000000${n}Z-0123abcd`,
  date: '2026-12-07T00:00:00.000Z',
  decision: group === 'decided' ? 'accepted' : 'open',
  established: group !== 'no-cause',
  group,
  finding: { kind: 'pause', key: `pause:${n}`, detail: `proposal of finding ${n}`, count: 3 },
  cause: group === 'no-cause' ? null : `cause ${n}`,
  causeKind: null,
  change: null,
  expectedEffect: null,
  missingEvidence: group === 'no-cause' ? 'the records stop early' : null,
  agent: 'claude-code',
  model: null,
  decided:
    group === 'decided'
      ? { decision: 'accepted', name: 'Ada', reason: 'worth it', date: '2026-12-07T00:00:00.000Z' }
      : null
})

const whole = (): ProposalAnswer => ({
  repository: 'acme/one',
  proposal: {
    schemaVersion: 1,
    id: PROPOSAL_ID,
    finding: finding(1),
    coverage: { runsRead: 9, runsKept: 8, firstStart: null, lastStart: null, unknown: {} },
    runs: { behind: 2, read: [{ runId: 'r1', startedAt: null, records: 5 }], unreadable: ['r2'] },
    established: true,
    cause: 'the <b>cache</b> is cold',
    kind: null,
    change: null,
    expectedEffect: null,
    missingEvidence: null,
    against: ['a flaky test'],
    citations: [],
    agent: 'claude-code',
    model: null,
    commit: 'abc',
    date: '2026-12-07T00:00:00.000Z',
    decisions: [],
    group: 'waiting',
    decision: 'open'
  },
  sources: [{ source: 'proposals', state: 'read' }],
  unreadableProposals: 0
})

let dom: JSDOM
let root: Root
let container: HTMLElement
let answers: Response[] = []
let asked: string[] = []
const saved = new Map<string, PropertyDescriptor | undefined>()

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
    fetch: async (address: string) => {
      asked.push(address)
      return answers.shift() ?? new Response(null, { status: 500 })
    },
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
  answers = []
  asked = []
  container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
})

async function show(screen: () => ReactNode, address: string, ...replies: unknown[]) {
  answers = replies.map((reply) => (reply instanceof Response ? reply : Response.json(reply)))
  await act(async () =>
    root.render(
      <TestSearchParams.Provider value={new URLSearchParams(address)}>
        {createElement(screen)}
      </TestSearchParams.Provider>
    )
  )
}

const text = () => container.textContent ?? ''
const button = (label: string) =>
  Array.from(container.querySelectorAll('button')).find((each) => each.textContent?.startsWith(label))
const links = () => Array.from(container.querySelectorAll('a'), (a) => a.getAttribute('href') ?? '')

/** The page with what opened over it. */
const everything = () => document.body.textContent ?? ''
const openReading = () =>
  act(async () => (container.querySelector('button[aria-label="What was read"]') as HTMLElement | null)?.click())

/** A window whose foot the list's end reaches each time `reach` is called. */
function scrolledWindow() {
  let near: (() => void) | null = null
  class Watch {
    constructor(told: (seen: { isIntersecting: boolean }[]) => void) {
      near = () => told([{ isIntersecting: true }])
    }
    observe() {}
    disconnect() {
      near = null
    }
  }
  Object.assign(globalThis, { IntersectionObserver: Watch })
  return {
    reach: () => act(async () => near?.()),
    restore: () => Reflect.deleteProperty(globalThis, 'IntersectionObserver')
  }
}

const many = Array.from({ length: 45 }, (_, at) => finding(at + 1))
const twelve = Array.from({ length: 12 }, (_, at) => finding(at + 1))

test('findings open as rows in the server’s order, twenty first and more as the end comes near', async () => {
  const findings = [many[44], ...many.slice(0, 44)] as FindingAnswer[]
  const page = scrolledWindow()
  try {
    await show(LiveFindings, '', answer({ findings }))
    const listed = () => Array.from(container.querySelectorAll('tbody a'), (a) => a.textContent)
    expect(asked).toEqual(['/api/findings?period=7d'])
    expect(listed()).toEqual(findings.slice(0, 20).map((each) => each.detail))
    await page.reach()
    expect(listed()).toHaveLength(40)
    await page.reach()
    expect(listed()).toEqual(findings.map((each) => each.detail))
  } finally {
    page.restore()
  }
})

test('what was read stands behind the button beside the count', async () => {
  await show(LiveFindings, '', answer({ findings: twelve }))
  expect(text()).toContain('12 in 8 runs')
  await openReading()
  expect(everything()).toContain('9 runs read, 8 kept')
  expect(everything()).toContain('observed, not a diagnosis')
})

test('time unknown for some cases is said so, never zero', async () => {
  await show(
    LiveFindings,
    'view=list',
    answer({
      findings: [
        finding(1, { loss: { knownMinutes: 0, missingTimes: 3 } }),
        finding(2, { loss: { knownMinutes: 5, missingTimes: 1 } }),
        finding(3, { loss: undefined })
      ]
    })
  )
  expect(text()).toContain('Time lost not recorded')
  expect(text()).toContain('at least 5m 00s')
  expect(text()).toContain('not measured')
  expect(text()).not.toMatch(/lost 0/i)
})

test('one finding opens from its address, with its figures, proposals and command', async () => {
  const one = finding(1, {
    proposals: [{ id: PROPOSAL_ID, date: '2026-12-07T00:00:00.000Z', decision: 'open', established: true }]
  })
  await show(LiveFindings, `finding=${encodeURIComponent(one.key)}`, answer({ findings: [finding(2), one] }))
  expect(text()).toContain('finding number 1')
  expect(text()).not.toContain('finding number 2')
  expect(text()).toContain('acme/one#2')
  expect(text()).toContain("vinaya council investigate 'pause:red-ci:1'")
  expect(links()).toContain(`/proposals?id=${PROPOSAL_ID}`)
})

test('a key no safe command can be written for shows none', async () => {
  await show(LiveFindings, 'finding=-x', answer({ findings: [finding(1, { key: '-x' })] }))
  expect(text()).toContain('none can be written safely')
  expect(text()).not.toContain('vinaya council investigate')
})

test('too few runs and sources not read are said', async () => {
  await show(
    LiveFindings,
    '',
    answer({
      runsKept: 2,
      tooFew: { runsKept: 2, minRuns: 5, missing: 3 },
      sources: [
        { source: 'local-copy', state: 'read' },
        { source: 'log-server', state: 'not-read', reason: 'the read credential is not set' },
        { source: 'proposals', state: 'not-read', reason: 'the folder cannot be listed' }
      ],
      unreadableProposals: null
    })
  )
  expect(text()).toContain('3 missing')
  expect(text()).toContain('Log server: not read (the read credential is not set)')
  expect(text()).toContain('The stored proposals could not be read')
})

test('findings say they are reading, then that a read failed, and try again', async () => {
  const fetch = globalThis.fetch
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch
  await show(LiveFindings, '')
  expect(text()).toContain('Reading the Log')
  globalThis.fetch = fetch
  await act(async () => root.unmount())
  root = createRoot(container)
  await show(LiveFindings, '', new Response(null, { status: 500 }))
  expect(text()).toContain('Findings could not be read')
  answers = [Response.json(answer())]
  await act(async () => button('Try again')?.click())
  expect(text()).toContain('No findings in this period')
})

test('proposals are one list in the server’s order, each with its status and one short sentence', async () => {
  const list: ProposalsAnswer = {
    repository: 'acme/one',
    proposals: [row(1, 'waiting'), row(2, 'no-cause'), row(3, 'decided')],
    sources: [{ source: 'proposals', state: 'read' }],
    unreadableProposals: 1
  }
  await show(LiveProposals, '', list)
  const rows = () => Array.from(container.querySelectorAll('tbody tr'), (each) => each.textContent ?? '')
  expect(container.querySelectorAll('table')).toHaveLength(1)
  expect(rows()).toHaveLength(3)
  expect(rows()[0]).toContain('waiting for you')
  expect(rows()[1]).toContain('the records stop early')
  expect(rows()[1]).toContain('cause unknown')
  expect(rows()[2]).toContain('fix accepted')
  expect(text()).toContain('3 proposals. 1 waits for your decision.')
  expect(text()).toContain('1 proposal file could not be read')
  expect(button('Show all')).toBeUndefined()

  await act(async () => root.unmount())
  root = createRoot(container)
  await show(LiveProposals, 'status=accepted', list)
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toContain('fix accepted')

  await act(async () => root.unmount())
  root = createRoot(container)
  await show(LiveProposals, 'status=dismissed', list)
  expect(container.querySelector('table')).toBeNull()
  expect(text()).toContain('No proposal has this status')
})

test('proposals that are unknown are never shown as none', async () => {
  await show(LiveProposals, '', {
    repository: 'acme/one',
    proposals: null,
    sources: [{ source: 'proposals', state: 'not-read', reason: 'the folder cannot be listed' }],
    unreadableProposals: null
  } satisfies ProposalsAnswer)
  expect(text()).toContain('Proposals could not be read')
  expect(text()).not.toContain('No proposals stored')
})

test('one proposal opens from its address, as text, with both commands', async () => {
  await show(LiveProposals, `id=${PROPOSAL_ID}`, whole())
  expect(asked).toEqual([`/api/proposals?id=${PROPOSAL_ID}`])
  expect(text()).toContain('the <b>cache</b> is cold')
  expect(container.querySelector('b')).toBeNull()
  expect(text()).toContain(`vinaya council decide ${PROPOSAL_ID} --accept --reason ''`)
  expect(text()).toContain(`vinaya council decide ${PROPOSAL_ID} --dismiss --reason ''`)
  expect(links()).toContain('/findings?finding=pause%3Ared-ci%3A1&period=all')
})

test('an unknown proposal says so', async () => {
  await show(LiveProposals, 'id=nope', Response.json({ error: 'no such proposal' }, { status: 404 }))
  expect(text()).toContain('No such proposal')
})

test('the coverage line names the day of an old answer and shows only the time for today', async () => {
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const at = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  await show(LiveFindings, '', answer({ readAt: today.toISOString() }))
  await openReading()
  expect(everything()).toContain(`read at ${at.format(today)}`)
  await show(LiveFindings, 'period=30d', answer({ readAt: yesterday.toISOString() }))
  if (!everything().includes('read on')) await openReading()
  expect(everything()).toContain(`read on ${day.format(yesterday)} at ${at.format(yesterday)}`)
})

test('a finding’s first sentence is its link and title, and the rest is on the opened finding', async () => {
  const detail = 'Rounds came back since 0.49.0 began. The cause was not recorded.'
  await show(LiveFindings, 'view=list', answer({ findings: [finding(1, { detail })] }))
  expect(container.querySelector('tbody a')?.textContent).toBe('Rounds came back since 0.49.0 began.')
  expect(text()).not.toContain('The cause was not recorded.')
  await act(async () => root.unmount())
  root = createRoot(container)
  await show(LiveFindings, 'finding=pause%3Ared-ci%3A1', answer({ findings: [finding(1, { detail })] }))
  expect(container.querySelector('h1')?.textContent).toBe('Rounds came back since 0.49.0 began.')
  expect(text()).toContain('The cause was not recorded.')
})

test('an opened finding shows ten tasks and runs first, and all on request', async () => {
  const tasks = Array.from({ length: 12 }, (_, at) => `task-${at + 1}`)
  const runIds = Array.from({ length: 11 }, (_, at) => `run-${at + 1}`)
  await show(LiveFindings, 'finding=pause%3Ared-ci%3A1', answer({ findings: [finding(1, { tasks, runIds })] }))
  expect(text()).not.toContain('task-11')
  expect(text()).not.toContain('run-11')
  await act(async () => button('Show all 12')?.click())
  await act(async () => button('Show all 11')?.click())
  expect(text()).toContain('task-12')
  expect(text()).toContain('run-11')
})

test('the overview draws one card a finding, and never a zero for a time not recorded', async () => {
  const findings = [finding(1, { loss: { knownMinutes: 0, missingTimes: 3 } }), ...twelve.slice(1)]
  await show(LiveFindings, 'view=overview', answer({ findings }))
  const cards = () => container.querySelectorAll('[data-slot="statistics-answer-card"]')
  expect(cards()).toHaveLength(12)
  expect(cards()[0]?.textContent).toContain('Not known')
  expect(cards()[1]?.textContent).toContain('20m')
  expect(links()).toContain('/?view=overview&finding=pause%3Ared-ci%3A2')
})

const causeLine = () => container.querySelector('[data-slot="finding-cause"]')
const follows = (first: Node | null | undefined, then: Node | null | undefined) =>
  Boolean(first && then && first.compareDocumentPosition(then) & Node.DOCUMENT_POSITION_FOLLOWING)
const leaf = (words: string) => Array.from(container.querySelectorAll('*')).find((each) => each.textContent === words)

test('the cause stands under the title and above the figure in list and overview, and above the figures when opened', async () => {
  const one = finding(1, { cause: { state: 'found', line: 'the <b>cache</b> is cold' } })
  const again = async (address: string, screen: () => ReactNode = LiveFindings) => {
    await act(async () => root.unmount())
    root = createRoot(container)
    await show(screen, address, answer({ findings: [one] }))
  }

  await show(LiveFindings, 'view=overview', answer({ findings: [one] }))
  expect(causeLine()?.textContent).toBe('the <b>cache</b> is cold')
  expect(container.querySelector('b')).toBeNull()
  expect(causeLine()?.previousElementSibling?.textContent).toBe('finding number 1')
  expect(follows(causeLine(), leaf('20m 00s'))).toBe(true)

  await again('view=list')
  const cell = causeLine()?.closest('td')
  expect(cell?.textContent).toBe('finding number 1the <b>cache</b> is cold')
  expect(follows(cell?.querySelector('a'), causeLine())).toBe(true)

  await again('finding=pause%3Ared-ci%3A1')
  expect(follows(container.querySelector('h1'), causeLine())).toBe(true)
  expect(follows(causeLine(), leaf('times it happened'))).toBe(true)

  const Public = () => <LiveFindings decisions={false} />
  for (const address of ['view=overview', 'view=list', 'finding=pause%3Ared-ci%3A1']) {
    await again(address, Public)
    expect(causeLine()).toBeNull()
  }
})

const judgedFinding = () =>
  finding(1, {
    valid: 'real',
    state: {
      name: 'came-back',
      words: 'came back: seen again',
      since: '2026-12-03T00:00:00.000Z',
      laterRuns: null,
      mergeNotRecorded: []
    },
    linkedTasks: [{ issue: 7, proposalId: null, mergedAt: '2026-12-03T00:00:00.000Z' }],
    history: [
      { event: 'first-seen', at: '2026-12-01T00:00:00.000Z' },
      { event: 'investigation', at: '2026-12-01T12:00:00.000Z', proposalId: PROPOSAL_ID },
      {
        event: 'judgement',
        at: '2026-12-02T00:00:00.000Z',
        judged: 'state',
        value: 'planned',
        name: '<i>Ada</i>',
        reason: '<img src=x onerror=alert(1)>',
        issue: 7,
        proposalId: null
      },
      { event: 'merge', at: '2026-12-03T00:00:00.000Z', issue: 7 },
      { event: 'return', at: '2026-12-04T00:00:00.000Z', runId: 'r9' }
    ],
    investigationsRead: true
  })

test('the list, the overview and the opened finding show valid, state and tasks, and the history as text', async () => {
  const one = judgedFinding()
  const line = 'came back · judged real · task #7'
  for (const address of ['view=list', 'view=overview']) {
    await act(async () => root.unmount())
    root = createRoot(container)
    await show(LiveFindings, address, answer({ findings: [one] }))
    expect(container.querySelector('[data-slot="finding-judged"]')?.textContent).toBe(line)
  }

  await act(async () => root.unmount())
  root = createRoot(container)
  await show(LiveFindings, 'finding=pause%3Ared-ci%3A1', answer({ findings: [one] }))
  expect(text()).toContain('came back: seen again')
  expect(text()).toContain('#7 · merged 3 Dec 2026')
  const entries = [
    '1 Dec 2026 · First seen',
    '1 Dec 2026 · Investigated · proposal 0123abcd',
    '2 Dec 2026 · Planned as task #7 by <i>Ada</i>: <img src=x onerror=alert(1)>',
    '3 Dec 2026 · Task #7 merged',
    '4 Dec 2026 · Came back in run r9'
  ]
  const drawn = Array.from(container.querySelectorAll('li'), (li) => li.textContent).filter((each) =>
    entries.includes(each ?? '')
  )
  expect(drawn).toEqual(entries)
  expect(container.querySelector('img, i')).toBeNull()
})

test('a long cause is one short sentence in the list and on a card, and whole on the opened finding', async () => {
  const cause = { state: 'found' as const, line: 'The cache is cold. It is filled again for every run.' }
  const one = finding(1, {
    cause,
    valid: null,
    state: { name: 'open', words: 'open', since: null, laterRuns: null, mergeNotRecorded: [] },
    linkedTasks: []
  })
  for (const address of ['view=list', 'view=overview', 'finding=pause%3Ared-ci%3A1']) {
    await act(async () => root.unmount())
    root = createRoot(container)
    await show(LiveFindings, address, answer({ findings: [one] }))
    expect(causeLine()?.textContent).toBe(address.startsWith('view') ? 'The cache is cold.' : cause.line)
    // nothing was judged, so nothing is said of it
    expect(container.querySelector('[data-slot="finding-judged"]')).toBeNull()
  }
  // the status says that no cause was found, so the list does not say it twice
  await act(async () => root.unmount())
  root = createRoot(container)
  await show(
    LiveFindings,
    'view=list',
    answer({ findings: [{ ...one, cause: { state: 'never looked', line: 'Never looked' } }] })
  )
  expect(links()).not.toHaveLength(0)
  expect(causeLine() === null).toBe(true)
})

test('drawn without decisions, no name, reason, state, task link or history is drawn', async () => {
  const Public = () => <LiveFindings decisions={false} />
  for (const address of ['view=list', 'view=overview', 'finding=pause%3Ared-ci%3A1']) {
    await act(async () => root.unmount())
    root = createRoot(container)
    await show(Public, address, answer({ findings: [judgedFinding()] }))
    expect(text()).toContain('finding number 1')
    for (const words of ['Ada', 'onerror', 'came back', 'Valid', 'Linked tasks', 'History', '#7'])
      expect(everything()).not.toContain(words)
  }
})

test('unread judgements are said to be unknown', async () => {
  const one = finding(1, {
    valid: 'unknown',
    state: { name: 'unknown', words: 'unknown: the stored judgements could not be read' },
    linkedTasks: null,
    history: null,
    investigationsRead: false
  })
  await show(LiveFindings, 'finding=pause%3Ared-ci%3A1', answer({ findings: [one] }))
  expect(text()).toContain('Not known: the stored judgements could not be read.')
  expect(text()).toContain('an investigation may be missing')
  expect(text()).not.toContain('not judged')
})

test('a title that runs into a list is cut before the list', async () => {
  const hosts = Array.from({ length: 12 }, (_, at) => `task ${at + 1} on one host`).join(', ')
  const detail = `Infrastructure stops began in different tasks on one host; ${hosts}.`
  await show(LiveFindings, 'view=list', answer({ findings: [finding(1, { detail })] }))
  expect(container.querySelector('tbody a')?.textContent).toBe(
    'Infrastructure stops began in different tasks on one host.'
  )
})

test('each status some finding has is a filter, and the list follows the one in the address', async () => {
  const findings = [finding(1), finding(2, { status: 'accepted', statusWords: 'accepted' })]
  await show(LiveFindings, 'view=list&status=accepted', answer({ findings }))
  expect(text()).toContain('2 findings. Nobody has looked at 1 of them.')
  // the filter stands in the bar that stays in sight, named by the status the address holds
  const menu = container.querySelector('[data-slot="screen-bar"] [aria-label="Status"]') as HTMLElement
  expect(menu.textContent).toBe('fix accepted')
  await act(async () => menu.click())
  const options = () => Array.from(document.querySelectorAll('[role="option"]'), (each) => each.textContent)
  for (let i = 0; i < 50 && options().length !== 3; i++)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
  expect(options()).toEqual(['All statuses 2', 'not looked at 1', 'fix accepted 1'])
  const listed = Array.from(container.querySelectorAll('tbody a'), (a) => a.textContent)
  expect(listed).toEqual([String(findings[1]?.detail)])
})

test('a status in the address that no finding has is still named, and lists nothing', async () => {
  await show(LiveFindings, 'status=dismissed', answer({ findings: [finding(1)] }))
  expect(container.querySelector('[data-slot="screen-bar"] [aria-label="Status"]')?.textContent).toBe('dismissed')
  expect(container.querySelectorAll('tbody a')).toHaveLength(0)
})

test('a finding nobody investigated is said to be not looked at, with no word of a machine', async () => {
  await show(LiveFindings, 'view=list', answer({ findings: [finding(1)] }))
  expect(text()).toContain('1 finding. Nobody has looked at 1 of them.')
  expect(container.querySelector('tbody')?.textContent).toContain('not looked at')
  expect(text()).not.toContain('not looked at here')
  expect(text()).not.toContain('on this machine')
})

test('drawn without decisions, the screen shows no status, no command and no stored proposal', async () => {
  const Public = () => <LiveFindings decisions={false} />
  await show(Public, 'view=list', answer())
  expect(document.body.textContent).not.toContain('Status')
  expect(document.body.textContent).not.toContain('Nobody has looked')
  await show(Public, 'finding=pause%3Ared-ci%3A1', answer())
  expect(document.body.textContent).not.toContain('Investigate')
  expect(document.body.textContent).not.toContain('Stored proposals')
})

test('a server still reading is shown as reading, and asked again until it answers', async () => {
  await show(LiveFindings, '', new Response('{}', { status: 202 }), answer({ findings: [finding(1)] }))
  expect(text()).toContain('Reading the Log')
  expect(text()).not.toContain('finding number 1')
  await act(async () => new Promise((resolve) => setTimeout(resolve, 3_100)))
  expect(asked).toHaveLength(2)
  expect(text()).toContain('finding number 1')
}, 10_000)
