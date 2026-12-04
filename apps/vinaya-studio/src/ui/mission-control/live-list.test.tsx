import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk'
import { emptyPicture } from '@harness/workflow/tools/mission-control/picture.ts'
import { reduceRecord } from '@harness/workflow/tools/mission-control/reading.ts'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ConnectionSocket, MissionControlState, RepositoryState } from '@/lib/mission-control-connection'
import type { CoverageView, StatusView, TaskView } from '@/lib/mission-control-protocol'
import { taskView } from '@/server/projection'
import { StudioHeaderView } from '@/ui/header'
import { MissionControlProvider } from './connection-provider'
import { ageText, boardStatus, LiveList, MissionControlLiveList } from './live-list'

const NOW = Date.parse('2026-11-01T10:30:00.000Z')
const MIN = 60_000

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

const html = (state: MissionControlState) => renderToStaticMarkup(createElement(LiveList, { state, now: NOW }))

describe('the live list rows', () => {
  it('names the repository on every row, so identical task numbers stay distinct', () => {
    const out = html(stateOf([repo('widgets', [task(7)]), repo('gadgets', [task(7)])]))
    expect(out).toContain('acme/widgets')
    expect(out).toContain('acme/gadgets')
    expect(out.match(/data-task-row/g)).toHaveLength(2)
  })

  it('shows the recorded title, or "Task" with the label when none was recorded', () => {
    const out = html(stateOf([repo('widgets', [task(1, { title: 'Ship it' }), task(2, { title: null })])]))
    expect(out).toContain('Ship it')
    const untitled = out.split('data-task="2"')[1] ?? ''
    expect(untitled).toContain('data-cell="title"')
    expect(untitled).toContain('>Task</span>')
    expect(untitled).toContain('acme/widgets · #2 · opus · machine unknown')
  })

  it('lays the row out left to right: state icon, title and label, rounds, pull request, now-line, last sign', () => {
    const out = html(
      stateOf([repo('widgets', [task(3, { state: 'ready_to_merge', pr: 42, prState: 'approved', model: 'opus' })])])
    )
    const row = out.split('data-task-row')[1] ?? ''
    const at = (needle: string) => row.indexOf(needle)
    const order = [
      'data-state-icon="ready_to_merge"',
      'data-cell="title"',
      'data-cell="rounds"',
      'data-pr-icon="approved"',
      'data-cell="now"',
      'data-cell="last-sign"'
    ]
    const positions = order.map(at)
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    // the state is named on hover and to assistive technology, with no word beside the icon
    expect(row).toContain('title="Ready to merge"')
    expect(row).toContain('acme/widgets · #3 · opus · machine unknown')
    expect(row).toContain('Round 1 under way')
    expect(row).toContain('ready unknown')
    expect(row).not.toContain('confidence')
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

  it('tells all six states apart by shape and by a text equivalent, with no colour needed', () => {
    const states = ['not_started', 'working', 'done', 'changes_requested', 'needs_you', 'no_word'] as const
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
    const glyphs = out.match(/<svg[^>]*data-ring=""[\s\S]*?<\/svg>/g) ?? []
    expect(glyphs).toHaveLength(6)
    const shapes = glyphs.map((g) => g.match(/<circle[^>]*>/)?.[0].replace(/class="[^"]*"/, '') ?? '')
    const withBadge = glyphs.map((g) => g.split('<circle').length > 2 || g.includes('M5 19 19 5'))
    // every state has its own outline thickness, dash and extra marks: no two look alike once colour is removed
    const signature = glyphs.map((g, i) => `${shapes[i]}|${withBadge[i]}|${g.includes('fill-transparent')}`)
    expect(new Set(signature).size).toBe(6)
    for (const label of ['not started', 'working', 'done', 'changes requested', 'needs a person', 'no word back']) {
      expect(out).toContain(`aria-label="developer: ${label}"`)
    }
  })

  it('heads the rounds R1, R2 and on, and keeps the identity columns outside the sideways scroll', () => {
    const rounds = [1, 2, 3, 4, 5].map((n) => round(n, [{ seat: 'developer', state: 'done' }]))
    const out = html(stateOf([repo('widgets', [task(1, { rounds })])]))
    expect(out).toContain('>R1<')
    expect(out).toContain('>R5<')
    expect(out).toContain('w-[21rem]')
    expect(out).toContain('overflow-x-auto')
    // identity (state icon, title) comes before and outside the row's scroller
    const row = out.slice(out.indexOf('data-task-row'))
    expect(row.indexOf('data-state-icon')).toBeLessThan(row.indexOf('data-rounds-scroll'))
    expect(row.indexOf('data-cell="title"')).toBeLessThan(row.indexOf('data-rounds-scroll'))
  })

  it('bounds the title column by the longest title up to a maximum and offers the full title on hover', () => {
    const long = 'A'.repeat(90)
    const out = html(stateOf([repo('widgets', [task(1, { title: long }), task(2, { title: 'Short' })])]))
    expect(out).toContain('width:40ch')
    expect(out).toContain(`title="${long}"`)
    expect(out).toContain('truncate')
    const short = html(stateOf([repo('widgets', [task(2, { title: 'Short' })])]))
    expect(short).toContain('width:5ch')
  })
})

describe('pull request icon and leaving rows', () => {
  it('is dim in review, lit when approved, ticked when merged and crossed when closed', () => {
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
    for (const s of ['in_review', 'approved', 'merged', 'closed']) expect(out).toContain(`data-pr-icon="${s}"`)
    expect(out).toContain('text-muted-foreground/50')
    expect(out).toContain('text-success')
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
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const g = globalThis as Record<string, unknown>
    const saved = { window: g.window, document: g.document, IS: g.IS_REACT_ACT_ENVIRONMENT }
    g.window = dom.window
    g.document = dom.window.document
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
      await act(async () => root.render(createElement(LiveList, { state, now: NOW })))
      // only the working glyph and the three running dots pulse; reduced motion switches these classes off in CSS
      expect(container.querySelectorAll('[data-glyph][data-pulse]')).toHaveLength(1)
      expect(container.querySelector('[data-running-dots]')?.getAttribute('data-running-dots')).toBe('moving')
      expect(container.innerHTML.match(/motion-safe:animate-pulse/g)).toHaveLength(4)
      const toggle = container.querySelector('[data-board-control="pause-motion"]') as HTMLElement
      await act(async () => toggle.click())
      expect(container.querySelector('[data-board-status]')?.getAttribute('data-motion')).toBe('paused')
      expect(container.querySelectorAll('[data-glyph][data-pulse]')).toHaveLength(0)
      expect(container.querySelector('[data-running-dots]')?.getAttribute('data-running-dots')).toBe('still')
      expect(container.innerHTML).not.toContain('motion-safe:animate-pulse')
      await act(async () => root.unmount())
    } finally {
      g.window = saved.window
      g.document = saved.document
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
    expect(out).toContain('data-board-field="repository"')
    expect(out).toContain('data-board-control="pause-motion"')
  })
})

const countsOf = (out: string) =>
  [...out.matchAll(/data-count="(\w+)"[^>]*>.*?data-count-value="">(\d+)</g)].map((m) => `${m[1]}:${m[2]}`)

describe('the counts bar', () => {
  it('shows six counts in the product order, with no count for merged or closed', () => {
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
      'stopped_itself:0',
      'presumed_dead:0',
      'needs_a_look:1',
      'ready_to_merge:1'
    ])
    expect(out).not.toContain('data-count="merged"')
    expect(out.indexOf('need you')).toBeLessThan(out.indexOf('ready to merge'))
  })

  it('makes "need you" the only bright block, and reads 0 in grey when none need you', () => {
    const some = html(stateOf([repo('widgets', [task(1, { state: 'needs_you' })])]))
    expect(some.match(/data-bright/g)).toHaveLength(1)
    expect(some).toMatch(/data-count="needs_you" data-bright=""/)
    const none = html(stateOf([repo('widgets', [task(1)])]))
    expect(none).not.toContain('data-bright')
    expect(countsOf(none)[0]).toBe('needs_you:0')
    expect(none).toMatch(/bg-secondary[^"]*"[^>]*data-count="needs_you"|data-count="needs_you"[^>]*bg-secondary/)
  })
})

describe('the waiting strip', () => {
  it('is absent when no task needs a person, and a task that needs a look has no chip', () => {
    expect(html(stateOf([repo('widgets', [task(1), task(2, { state: 'needs_a_look' })])]))).not.toContain('data-chip=')
  })

  it('has one chip per waiting task, oldest wait first, unknown wait last, ties by launch order then number', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(9, { state: 'needs_you', reason: 'ruling owed', attentionSince: NOW - 5 * MIN }),
          task(3, { state: 'presumed_dead', reason: 'no sign for ten minutes', attentionSince: NOW - 30 * MIN }),
          task(4, { state: 'stopped_itself', reason: null, attentionSince: null, lastSign: NOW - 90 * MIN }),
          task(2, { state: 'needs_you', attentionSince: null })
        ]),
        repo('gadgets', [task(1, { state: 'needs_you', attentionSince: NOW - 5 * MIN })])
      ])
    )
    const order = [...out.matchAll(/data-chip="([\w:]+)"/g)].map((m) => m[1])
    expect(order).toEqual(['widgets:3', 'widgets:9', 'gadgets:1', 'widgets:2', 'widgets:4'])
    expect(out).toContain('ruling owed')
    expect(out).toContain('waiting 30m')
    expect(out).toContain('waiting 5m')
    expect(out).toContain('waiting unknown')
    expect(out).toContain('reason not recorded')
    // the wait is never the last sign
    expect(out).not.toContain('waiting 1h')
  })

  it('focuses the task row when a chip is chosen', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const saved = {
      window: globalThis.window,
      document: globalThis.document,
      MutationObserver: globalThis.MutationObserver,
      ResizeObserver: globalThis.ResizeObserver,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
      getComputedStyle: globalThis.getComputedStyle,
      navigator: globalThis.navigator,
      HTMLElement: globalThis.HTMLElement,
      Node: globalThis.Node
    }
    // The colour switch draws on a canvas; the test only needs it not to throw.
    const noop = new Proxy({}, { get: () => () => {} })
    dom.window.HTMLCanvasElement.prototype.getContext = (() => noop) as never
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
    try {
      const container = dom.window.document.getElementById('root') as HTMLElement
      const root = createRoot(container)
      const state = stateOf([repo('widgets', [task(5, { state: 'needs_you', attentionSince: NOW - MIN })])])
      await act(async () => root.render(createElement(LiveList, { state, now: NOW })))
      expect(container.querySelector('[data-focused]')).toBeNull()
      await act(async () => {
        ;(container.querySelector('[data-chip="widgets:5"]') as HTMLElement).click()
      })
      expect(container.querySelector('[data-task-row][data-focused]')?.getAttribute('data-task')).toBe('5')
      await act(async () => root.unmount())
    } finally {
      Object.assign(globalThis, saved)
      dom.window.close()
    }
  })
})

const head = (state: MissionControlState, over: { chosen?: string | null; pathname?: string } = {}) =>
  renderToStaticMarkup(
    createElement(StudioHeaderView, {
      state,
      pathname: over.pathname ?? '/',
      chosen: over.chosen ?? null,
      onChoose: () => {}
    })
  )

describe('the header', () => {
  it('reads VINAYA BRAIN with the four screens in order, the filter and the live dot with the update time', () => {
    const out = head(stateOf([repo('widgets', [task(1)])], { lastUpdateAt: NOW - 30_000 }))
    expect(out).toContain('VINAYA BRAIN')
    const labels = ['Mission Control', 'Statistics', 'Findings', 'Proposals'].map((l) => out.indexOf(`>${l}<`))
    expect(labels.every((i) => i > 0)).toBe(true)
    expect(labels).toEqual([...labels].sort((x, y) => x - y))
    expect(out).not.toContain('Milestones')
    expect(out).toContain('data-header-field="repository-filter">All repositories')
    expect(out).toContain('data-board-dot="live"')
    expect(out).toContain('live · last update 10:29:30 UTC')
    expect(out).not.toContain('branch')
  })

  it('reads the chosen repository on the closed filter and keeps it in every screen link', () => {
    const out = head(stateOf([repo('widgets', [task(1)])]), { chosen: 'acme/widgets' })
    expect(out).toContain('data-header-field="repository-filter">acme/widgets')
    expect(out).toContain('href="/statistics?repository=acme%2Fwidgets"')
    expect(out).toContain('href="/?repository=acme%2Fwidgets"')
  })

  it('reads "reconnecting · last update" with the kept time when the connection drops, rows kept', () => {
    const state = stateOf([repo('widgets', [task(1, { state: 'needs_you', attentionSince: NOW - MIN })])], {
      phase: 'reconnecting',
      attempts: 2,
      lastUpdateAt: NOW - 90_000
    })
    const out = head(state)
    expect(out).toContain('reconnecting · last update 10:28:30 UTC')
    expect(out).toContain('data-board-dot="down"')
    expect(html(state)).toContain('data-task-row')
    expect(html(state)).toContain('data-chip="widgets:1"')
  })

  it('keeps ages counting while the connection is down', () => {
    const state = stateOf([repo('widgets', [task(1, { state: 'needs_you', attentionSince: NOW - MIN })])], {
      phase: 'reconnecting'
    })
    const later = renderToStaticMarkup(createElement(LiveList, { state, now: NOW + 4 * MIN }))
    expect(later).toContain('waiting 5m')
  })

  it('never calls an open socket live when the Log is not', () => {
    const out = head(
      stateOf([repo('widgets', [], { status: { live: false, connection: 'catching-up', reason: null } })])
    )
    expect(out).not.toContain('data-board-dot="live"')
    expect(out).toContain('catching up')
    expect(head(stateOf([], { phase: 'connecting', lastUpdateAt: null }))).toContain('data-board-dot="idle"')
  })

  it('says the update time is unknown before any update', () => {
    expect(head(stateOf([], { phase: 'reconnecting', lastUpdateAt: null }))).toContain(
      'reconnecting · last update unknown'
    )
  })
})

describe('what the page says about its connection', () => {
  const kind = (state: MissionControlState) => boardStatus(state).kind

  it('is connecting before the first snapshot, never an empty board', () => {
    const state = stateOf([], { phase: 'connecting', lastUpdateAt: null })
    expect(kind(state)).toBe('connecting')
    expect(html(state)).not.toContain('No tasks in this Log')
  })

  it('is catching up while the repository is read, and empty only once it is live and complete', () => {
    const catching = stateOf([
      repo('widgets', [], { status: { live: false, connection: 'catching-up', reason: null } })
    ])
    expect(kind(catching)).toBe('catching-up')
    expect(html(catching)).not.toContain('No tasks in this Log')
    const empty = stateOf([repo('widgets', [])])
    expect(kind(empty)).toBe('empty')
    expect(html(empty)).toContain('No tasks in this Log.')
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
    expect(out).toContain('started at 5000')
    expect(out).not.toContain('No tasks in this Log')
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
      expect(out).not.toContain('No tasks')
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
    dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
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

  it('lists All repositories first, then each repository with its task count, the chosen one marked', async () => {
    const chosenSeen: (string | null)[] = []
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    const state = stateOf([repo('widgets', [task(1), task(2)]), repo('gadgets', [task(3)])])
    await act(async () =>
      root.render(
        createElement(StudioHeaderView, {
          state,
          pathname: '/',
          chosen: 'acme/gadgets',
          onChoose: (value) => chosenSeen.push(value)
        })
      )
    )
    const trigger = container.querySelector('[data-header-control="repository-filter"]') as HTMLElement
    await act(async () => trigger.click())
    const items = Array.from(document.querySelectorAll('[role="menuitemradio"]'))
    expect(items.map((item) => item.textContent)).toEqual(['All repositories', 'acme/widgets (2)', 'acme/gadgets (1)'])
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true'])
    await act(async () => (items[1] as HTMLElement).click())
    expect(chosenSeen).toEqual(['acme/widgets'])
    await act(async () => root.unmount())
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
            [A.workMilestone]: 'Studio',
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
      expect(row?.textContent).toContain("As recorded at the run's start")
      expect(row?.textContent).toContain('Group Board')
      expect(row?.textContent).toContain('Milestone Studio')
      expect(row?.textContent).not.toContain('docs/What changed?.md')

      const sources = row?.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]')
      expect(sources?.textContent).toBe('Sources (2)')
      await act(async () => sources?.click())
      expect(sources?.getAttribute('aria-expanded')).toBe('true')
      expect(Array.from(row?.querySelectorAll('li') ?? [], (item) => item.textContent)).toEqual([
        'docs/What changed?.md',
        'release:notes.md'
      ])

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
    // a change only the server's silence clock made: counts and strip move with no event and no reload
    const value = (name: string) => container.querySelector(`[data-count="${name}"] [data-count-value]`)?.textContent
    expect(value('presumed_dead')).toBe('1')
    expect(value('running')).toBe('0')
    expect(container.querySelector('[data-chip="acme/widgets:7"]')).not.toBeNull()
    expect(drawer?.textContent).toContain('NEEDS YOU · WAITING unknown')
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
    expect(container.querySelector('[data-chip]')).toBeNull()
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
  it('shares one feed across tasks, oldest first, with time, task, one mark and the narrated words', () => {
    const out = html(
      stateOf([
        repo('widgets', [
          task(1, { story: [line(1, { kind: 'starting' }), line(3, { kind: 'done', text: 'Round 1 done' })] }),
          task(2, { story: [line(2, { kind: 'failed', text: 'Check failed' })] })
        ])
      ])
    )
    expect(feedOrder(out)).toEqual([`widgets:1:${hex(1)}`, `widgets:2:${hex(2)}`, `widgets:1:${hex(3)}`])
    expect(marksOf(out)).toEqual(['chevron', 'cross', 'tick'])
    expect(out).toContain('Round 1 done')
    expect(out).toContain('10:28:21 UTC')
    expect(out).toContain('#2')
    expect(out).not.toMatch(/[\u{1F300}-\u{1FAFF}☀-➿]/u)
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
    expect(marksOf(out)).toEqual(['warning', 'person', 'chevron'])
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

  it('shows Attention only with warning and person-needed lines, and lets go of Following on a scroll up', async () => {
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
            createElement(LiveList, {
              state: stateOf([repo('widgets', [task(1, { story: [...story, ...extra] })])]),
              now: NOW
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
      // the reader scrolls up: Following lets go, and a new line does not pull the view down
      await scrollTo(100)
      expect(feed().getAttribute('data-following')).toBe('false')
      await render([line(5)])
      expect(feed().scrollTop).toBe(100)
      // back at the end, Following holds again and keeps the newest line in view
      await scrollTo(800)
      expect(feed().getAttribute('data-following')).toBe('true')
      await render([line(5), line(6)])
      expect(feed().scrollTop).toBe(1000)

      const attention = container.querySelector('[data-feed-view="attention"]') as HTMLElement
      await act(async () => attention.click())
      expect(
        [...container.querySelectorAll('[data-feed-line]')].map((el) => el.getAttribute('data-feed-mark'))
      ).toEqual(['warning', 'person'])
      expect(container.querySelector('[data-feed-part="command"]')?.textContent).toBe(COMMAND)
      await act(async () => root.unmount())
    } finally {
      g.window = saved.window
      g.document = saved.document
      g.IS_REACT_ACT_ENVIRONMENT = saved.IS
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

  it('names every task with owner/repo and its machine, with one repository and with two', () => {
    const one = html(stateOf([repo('widgets', [task(1, { machine: 'vps-1', story: [line(1)] })])]))
    expect(one).toContain('acme/widgets · #1 · opus · vps-1')
    expect([...one.matchAll(/data-feed-part="task">([^<]*)</g)].map((m) => m[1])).toEqual(['acme/widgets · #1'])
    const waiting = { state: 'needs_you', attentionSince: NOW - MIN } as const
    const two = html(
      stateOf([
        repo('widgets', [task(1, { ...waiting, story: [line(1)] })]),
        repo('gadgets', [task(2, { ...waiting, story: [line(2)] })])
      ])
    )
    expect(two).toContain('acme/widgets · #1 Task 1')
    expect(two).toContain('acme/gadgets · #2 Task 2')
    expect(two).toContain('acme/gadgets · #2 · opus · machine unknown')
    expect([...two.matchAll(/data-feed-part="task">([^<]*)</g)].map((m) => m[1])).toEqual([
      'acme/widgets · #1',
      'acme/gadgets · #2'
    ])
  })

  it('heads the feed with the number of tasks it covers, and follows the repository filter', () => {
    const waiting = { state: 'needs_you', attentionSince: NOW - MIN } as const
    const state = stateOf([
      repo('widgets', [task(1, { ...waiting, story: [line(1)] }), task(2)]),
      repo('gadgets', [task(3, { ...waiting, story: [line(3)] })])
    ])
    const all = renderToStaticMarkup(createElement(LiveList, { state, now: NOW, repository: null }))
    expect(all).toContain('LIVE · 3 tasks')
    expect(countsOf(all)).toContain('needs_you:2')
    const only = renderToStaticMarkup(createElement(LiveList, { state, now: NOW, repository: 'acme/gadgets' }))
    expect(only).toContain('LIVE · 1 task')
    expect(only.match(/data-task-row/g)?.length).toBe(1)
    expect(only).toContain('data-task="3"')
    expect(only).not.toContain('data-task="1"')
    expect(only).toContain('data-chip="gadgets:3"')
    expect(only).not.toContain('data-chip="widgets:1"')
    expect(only.match(/data-feed-line=/g)?.length).toBe(1)
    expect(countsOf(only)).toContain('needs_you:1')
  })
})
