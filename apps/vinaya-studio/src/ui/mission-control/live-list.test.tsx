import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ConnectionSocket, MissionControlState, RepositoryState } from '@/lib/mission-control-connection'
import type { CoverageView, StatusView, TaskView } from '@/lib/mission-control-protocol'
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
    branch: null,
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

  it('shows the recorded title, or says it was not recorded', () => {
    const out = html(stateOf([repo('widgets', [task(1, { title: 'Ship it' }), task(2, { title: null })])]))
    expect(out).toContain('Ship it')
    expect(out).toContain('Title not recorded')
  })

  it('shows state label, now-line, model, pull request and age, and says unknown for what is missing', () => {
    const known = html(stateOf([repo('widgets', [task(3, { state: 'ready_to_merge', pr: 42, model: 'opus' })])]))
    expect(known).toContain('Ready to merge')
    expect(known).toContain('Round 1 under way')
    expect(known).toContain('developer / opus')
    expect(known).toContain('#42')
    expect(known).toContain('2m ago')
    const unknown = html(stateOf([repo('widgets', [task(3, { model: null, pr: null, lastSign: 0 })])]))
    expect(unknown).toContain('model unknown')
    expect(unknown).toContain('data-cell="pr">unknown')
    expect(unknown).toContain('data-cell="last-sign">unknown')
    expect(unknown).not.toContain('0s ago')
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

  it('shows the branch the repository view carries, and unknown when the view says so', () => {
    expect(html(stateOf([repo('widgets', [])]))).toContain('data-board-field="branch">unknown')
    expect(html(stateOf([repo('widgets', [], { branch: 'release/2' })]))).toContain(
      'data-board-field="branch">release/2'
    )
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
    const saved = { window: globalThis.window, document: globalThis.document }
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

describe('the header', () => {
  it('names the repository and branch, and offers the pause-motion switch and a live dot with the update time', () => {
    const out = html(stateOf([repo('widgets', [task(1)], { branch: 'main' })], { lastUpdateAt: NOW - 30_000 }))
    expect(out).toContain('acme/widgets')
    expect(out).toContain('data-board-field="branch">main')
    expect(out).toContain('data-board-control="pause-motion"')
    expect(out).toContain('data-board-dot="live"')
    expect(out).toContain('live · last update 10:29:30 UTC')
  })

  it('reads "reconnecting · last update" with the kept time when the connection drops, rows kept', () => {
    const out = html(
      stateOf([repo('widgets', [task(1, { state: 'needs_you', attentionSince: NOW - MIN })])], {
        phase: 'reconnecting',
        attempts: 2,
        lastUpdateAt: NOW - 90_000
      })
    )
    expect(out).toContain('reconnecting · last update 10:28:30 UTC')
    expect(out).toContain('data-board-dot="down"')
    expect(out).toContain('data-task-row')
    expect(out).toContain('data-chip="widgets:1"')
  })

  it('keeps ages counting while the connection is down', () => {
    const state = stateOf([repo('widgets', [task(1, { state: 'needs_you', attentionSince: NOW - MIN })])], {
      phase: 'reconnecting'
    })
    const later = renderToStaticMarkup(createElement(LiveList, { state, now: NOW + 4 * MIN }))
    expect(later).toContain('waiting 5m')
    expect(later).toContain('6m ago')
  })

  it('never calls an open socket live when the Log is not', () => {
    const out = html(
      stateOf([repo('widgets', [], { status: { live: false, connection: 'catching-up', reason: null } })])
    )
    expect(out).not.toContain('data-board-dot="live"')
    expect(out).toContain('catching up')
    expect(html(stateOf([], { phase: 'connecting', lastUpdateAt: null }))).toContain('data-board-dot="idle"')
  })

  it('says the update time is unknown before any update', () => {
    expect(html(stateOf([], { phase: 'reconnecting', lastUpdateAt: null }))).toContain(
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
  const globals = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'] as const
  const saved = new Map<string, unknown>()
  let dom: JSDOM

  beforeAll(() => {
    dom = new JSDOM('<!doctype html><div id="root"></div>')
    for (const key of globals) saved.set(key, (globalThis as Record<string, unknown>)[key])
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      IS_REACT_ACT_ENVIRONMENT: true
    })
  })
  afterAll(() => {
    for (const key of globals) {
      const value = saved.get(key)
      if (value === undefined) delete (globalThis as Record<string, unknown>)[key]
      else (globalThis as Record<string, unknown>)[key] = value
    }
    dom.window.close()
  })

  it('updates a row from a task frame without a reload and never opens a socket of its own beyond the one given', async () => {
    const sockets: FakeSocket[] = []
    const container = document.getElementById('root') as HTMLElement
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(MissionControlLiveList, {
          createSocket: () => {
            const socket = new FakeSocket()
            sockets.push(socket)
            return socket
          },
          clock: () => NOW
        })
      )
    })
    expect(sockets).toHaveLength(1)
    expect(container.querySelector('[data-board-status]')?.getAttribute('data-board-status')).toBe('connecting')

    const view = (tasks: TaskView[]) => ({
      v: 1,
      type: 'snapshot',
      generation: 1,
      repositories: [{ id: 'r1', remote: 'acme/widgets', branch: null, status: LIVE, coverage: COMPLETE, tasks }]
    })
    await act(async () => {
      sockets[0]?.onmessage?.({ data: JSON.stringify(view([task(7)])) })
    })
    expect(container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(container.querySelector('[data-board-status]')?.getAttribute('data-board-status')).toBe('live')

    await act(async () => {
      sockets[0]?.onmessage?.({
        data: JSON.stringify({
          v: 1,
          type: 'task',
          generation: 1,
          repository: 'r1',
          task: task(7, { state: 'presumed_dead' })
        })
      })
    })
    expect(container.querySelector('[data-task="7"]')?.getAttribute('data-state')).toBe('presumed_dead')
    expect(container.textContent).toContain('Presumed dead')
    // a change only the server's silence clock made: counts and strip move with no event and no reload
    const value = (name: string) => container.querySelector(`[data-count="${name}"] [data-count-value]`)?.textContent
    expect(value('presumed_dead')).toBe('1')
    expect(value('running')).toBe('0')
    expect(container.querySelector('[data-chip="r1:7"]')).not.toBeNull()

    await act(async () => {
      sockets[0]?.onmessage?.({
        data: JSON.stringify({ v: 1, type: 'task', generation: 1, repository: 'r1', task: task(7, { amber: true }) })
      })
    })
    expect(value('running')).toBe('1')
    expect(value('presumed_dead')).toBe('0')
    expect(container.querySelector('[data-chip]')).toBeNull()
    expect(container.querySelector('[data-cell="quiet"]')).not.toBeNull()

    await act(async () => {
      sockets[0]?.onclose?.()
    })
    expect(container.querySelector('[data-board-status]')?.getAttribute('data-board-status')).toBe('disconnected')
    expect(container.querySelector('[data-board-field="pulse-text"]')?.textContent).toContain(
      'reconnecting · last update'
    )
    expect(container.querySelector('[data-task="7"]')).not.toBeNull()
    await act(async () => root.unmount())
  })
})
