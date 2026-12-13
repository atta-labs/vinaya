import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { describe, expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { MemorySaver } from '@langchain/langgraph'
import {
  createRunControl,
  runIdentityForRunId,
  type RunControl,
  type SpawnedProcessLike
} from '@attalabs/vinaya-engine'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  resumeProcessRun,
  startProcessRun,
  type ActionRegistry,
  type ProcessRunOptions
} from '@harness/kernel/loops/runtimes/engine/run-process'
import { ACTION_BINDINGS, createRoleLaunchers, decisions } from '../executing/actions'

// A revised round continues the Developer's own vendor session, as the standalone loop resumes its
// Developer (`claude -p -r <id>`, `codex exec resume <id>`), on both vendors.
const loaded = loadProcess(resolve(import.meta.dir, '..'), { flow: 'v1' })
const ROLES = ['developer', 'code-reviewer', 'security-reviewer']

function roleOf(args: readonly string[]): string {
  const joined = args.join(' ')
  return ROLES.find((role) => joined.includes(`/${role}/`)) ?? 'unknown'
}

function agent(lines: string[]): SpawnedProcessLike {
  const close: Array<(code: number | null) => void> = []
  let stdout: ((chunk: string) => void) | undefined
  return {
    stdin: {
      write: () => {},
      end: () =>
        setTimeout(() => {
          stdout?.(`${lines.join('\n')}\n`)
          for (const listener of close) listener(0)
        }, 0)
    },
    stdout: {
      on: (_e, l) => {
        stdout = l as (chunk: string) => void
      }
    },
    stderr: { on: () => {} },
    on: ((event: string, l: (code: number | null) => void) => {
      if (event === 'close') close.push(l)
    }) as SpawnedProcessLike['on'],
    kill: () => {}
  }
}

const turn = JSON.stringify({ turnResult: { schemaVersion: 1, status: 'completed', summary: 's' } })
const STREAMS = {
  'claude-code': (n: number) => [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: `claude-session-${n}` }),
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      session_id: `claude-session-${n}`,
      structured_output: JSON.parse(turn)
    })
  ],
  codex: (n: number) => [
    JSON.stringify({ type: 'thread.started', thread_id: `codex-thread-${n}` }),
    JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: turn } }),
    JSON.stringify({ type: 'turn.completed', usage: {} })
  ]
} as const

for (const vendor of ['claude-code', 'codex'] as const)
  describe(`the Developer's session on ${vendor}`, () => {
    for (const [why, gates, assessments] of [
      ['after a revise decision', [0], [1, 0]],
      ['after a red gate', [1, 0], [0]]
    ] as const)
      test(`round 2 launches with the round-1 session id, ${why}`, async () => {
        const launches: string[][] = []
        const contexts: unknown[] = []
        let developerRuns = 0
        const gateQueue = [...gates]
        const assessQueue = [...assessments]
        const next = (q: number[]) => (q.length > 1 ? (q.shift() as number) : (q[0] ?? 0))
        let lastGate = 0
        const actions: ActionRegistry = Object.fromEntries(
          Object.keys(ACTION_BINDINGS).map((name) => [
            name,
            async () => {
              if (name === 'harness.run-gates') {
                lastGate = next(gateQueue)
                return { exitCode: lastGate }
              }
              // The gate assessment's decision is replaced: a red gate sends the Developer back.
              if (name === 'vinaya.assess-gate') return { exitCode: lastGate === 0 ? 0 : 1 }
              if (name === 'vinaya.assess-round') return { exitCode: next(assessQueue) }
              return { exitCode: 0 }
            }
          ])
        )
        const roles = createRoleLaunchers({ vendor, generatedRoot: fixtureDir('session-roles-') })
        const options: ProcessRunOptions = {
          process: loaded,
          question: 'the task',
          bindings: { actions, decisions, roles },
          checkpointer: new MemorySaver(),
          workingDirectoryRoot: fixtureDir('session-root-'),
          continueSessions: ['develop'],
          stepPrompts: {
            develop: (rendered, _results, context) => {
              contexts.push(context)
              return rendered
            }
          },
          spawnFn: (_command, args) => {
            const role = roleOf(args)
            if (role === 'developer') {
              developerRuns += 1
              launches.push([...args])
              return agent(STREAMS[vendor](developerRuns))
            }
            return agent([JSON.stringify({ reviewResult: {} })])
          }
        }
        const outcome = await startProcessRun(options)
        expect(outcome.reason).toBe('completed')
        expect(launches).toHaveLength(2)
        const first = launches[0] as string[]
        const second = launches[1] as string[]
        const firstSession = vendor === 'claude-code' ? 'claude-session-1' : 'codex-thread-1'
        expect(first).not.toContain(firstSession)
        if (vendor === 'claude-code') expect(second.slice(0, 3)).toEqual(['-p', '--resume', firstSession])
        else expect(second.slice(0, 3)).toEqual(['exec', 'resume', firstSession])
        // Everything after the resume form is the first launch's own argv.
        expect(second.slice(3)).toEqual(first.slice(1))
        expect(contexts).toEqual([{}, { resumeSessionId: firstSession }])
      })
  })

// A run continued on the other agent keeps its checkpoint but not the old vendor's Developer session: the first
// Developer turn after the switch starts a session of its own, and the one after it resumes that one.
for (const [from, to] of [
  ['claude-code', 'codex'],
  ['codex', 'claude-code']
] as const)
  describe(`a run switched from ${from} to ${to}`, () => {
    test('its first Developer turn launches without resuming a session, and the next resumes the new agent’s own', async () => {
      const launches: Array<{ vendor: 'claude-code' | 'codex'; args: string[] }> = []
      const contexts: unknown[] = []
      let developerRuns = 0
      const control = createRunControl()
      let assessments = 0
      const actions: ActionRegistry = Object.fromEntries(
        Object.keys(ACTION_BINDINGS).map((name) => [
          name,
          async () => {
            // The first leg stops after its gates, so its one Developer turn is all the old agent ran.
            if (name === 'harness.run-gates' && developerRuns === 1) control.halt('stop')
            // The continued leg asks for two revisions, then accepts.
            if (name === 'vinaya.assess-round') return { exitCode: assessments++ < 2 ? 1 : 0 }
            return { exitCode: 0 }
          }
        ])
      )
      let current: 'claude-code' | 'codex' = from
      const checkpointer = new MemorySaver()
      const identity = runIdentityForRunId('engine-task-switch')
      const inherited = new Set<string>()
      const optionsFor = (vendor: 'claude-code' | 'codex', runControl: RunControl): ProcessRunOptions => ({
        process: loaded,
        question: 'the task',
        bindings: {
          actions,
          decisions,
          roles: createRoleLaunchers({ vendor, generatedRoot: fixtureDir('session-switch-roles-') })
        },
        checkpointer,
        workingDirectoryRoot: fixtureDir('session-switch-root-'),
        control: runControl,
        continueSessions: ['develop'],
        discardInheritedSessions: inherited,
        stepPrompts: {
          develop: (rendered, _results, context) => {
            contexts.push(context)
            return rendered
          }
        },
        spawnFn: (_command, args) => {
          if (roleOf(args) === 'developer') {
            developerRuns += 1
            launches.push({ vendor: current, args: [...args] })
            return agent(STREAMS[current](developerRuns))
          }
          return agent([JSON.stringify({ reviewResult: {} })])
        }
      })
      const first = await startProcessRun(optionsFor(from, control), identity)
      expect(first.reason).toBe('paused')
      expect(launches).toHaveLength(1)
      const oldSession = from === 'claude-code' ? 'claude-session-1' : 'codex-thread-1'

      current = to
      inherited.add('develop')
      const resumed = await resumeProcessRun(optionsFor(to, createRunControl()), identity)
      expect(resumed.reason).toBe('completed')
      expect(launches).toHaveLength(3)
      const newSession = to === 'claude-code' ? 'claude-session-2' : 'codex-thread-2'
      // The first turn on the new agent resumes nothing: no resume form, and the old session id is nowhere.
      const fresh = launches[1] as (typeof launches)[number]
      expect(fresh.vendor).toBe(to)
      expect(fresh.args.join(' ')).not.toContain(oldSession)
      expect(fresh.args.slice(0, 3)).not.toContain(to === 'claude-code' ? '--resume' : 'resume')
      // The turn after it resumes the new agent's own session.
      const next = (launches[2] as (typeof launches)[number]).args
      if (to === 'claude-code') expect(next.slice(0, 3)).toEqual(['-p', '--resume', newSession])
      else expect(next.slice(0, 3)).toEqual(['exec', 'resume', newSession])
      expect(contexts).toEqual([{}, {}, { resumeSessionId: newSession }])
      expect(inherited.size).toBe(0)
    })
  })
