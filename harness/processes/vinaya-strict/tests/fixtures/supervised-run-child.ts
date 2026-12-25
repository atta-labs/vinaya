#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { SpawnedProcessLike } from '@attalabs/vinaya-engine'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import { RUNTIME_DIR_ENV_KEY } from '@harness/kernel/run-paths'
import { classifyGateResult, dispatchReviewers, ACTION_BINDINGS, type TaskInput } from '../../executing/actions'
import {
  type EngineRunOptions,
  parseArgs,
  runEngine,
  supervisedChildOf,
  withReservedEngineChild
} from '../../bin/run-engine'
import { liveResumeDeps } from '../../bin/run-lifecycle'
import { recordedHandoff } from '../handoff-fakes'

// The supervised runner as a real child process, for the test that kills it: stand-in agents, a forge read from files
// in the folder `SUPERVISED_CHILD_WORLD` names, and everything it does recorded there, one JSON line each.
//
//   events.jsonl     what each child did: start, agent, paused (waiting in a pause), watching, ended
//   ruling           present once a ruling is posted
//   hold-agent       present while an agent must not return
//   pr-state         what the child reads for its pull request
//   resolution.json  the pause's consumed resolution

const world = process.env.SUPERVISED_CHILD_WORLD ?? ''
const note = (event: string, extra: Record<string, unknown> = {}): void =>
  appendFileSync(join(world, 'events.jsonl'), `${JSON.stringify({ pid: process.pid, event, ...extra })}\n`)
const flagged = (name: string): boolean => existsSync(join(world, name))

const args = parseArgs(process.argv.slice(2))
const runtimeDir = process.env[RUNTIME_DIR_ENV_KEY] ?? ''
const supervised = supervisedChildOf(process.env)
const token = process.env.VINAYA_ENGINE_SOURCE_LOCK ?? ''
const revision = process.env.VINAYA_ENGINE_SOURCE_REVISION || 'supervised-child'
const supervisor = process.ppid
note('start', { ...supervised, source: token !== '' })

// A real runner holds open handles while it waits; a stand-in agent that never returns holds none.
setInterval(() => {}, 1000)

function stubAgent(): SpawnedProcessLike {
  const closed: Array<(code: number | null) => void> = []
  const out: Array<(chunk: string) => void> = []
  return {
    stdin: {
      write: () => {},
      end: () => {
        if (flagged('hold-agent')) return
        setTimeout(() => {
          for (const listener of out) listener('{"type":"result"}\n')
          for (const listener of closed) listener(0)
        }, 0)
      }
    },
    stdout: { on: (_event, listener) => void out.push(listener as (chunk: string) => void) },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closed.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      setTimeout(() => {
        for (const listener of closed) listener(null)
      }, 0)
    }
  } as SpawnedProcessLike
}

const actions: ActionRegistry = Object.fromEntries(
  Object.keys(ACTION_BINDINGS).map((name) => [
    name,
    async (context) => {
      if (name === 'vinaya.classify-gate-result') return classifyGateResult(context)
      if (name === 'vinaya.dispatch-reviewers') return dispatchReviewers()
      return { exitCode: 0 }
    }
  ])
)

/** Notes a wait once, then waits a short poll. */
const waiting = (event: string): ((ms: number) => Promise<void>) => {
  let noted = false
  return async (ms) => {
    if (!noted) note(event)
    noted = true
    await Bun.sleep(ms)
  }
}

const rulingOrdinal = (): number => (flagged('ruling') ? 1 : 0)
const resolutionPath = join(world, 'resolution.json')
const watch: NonNullable<NonNullable<EngineRunOptions['lifecycle']>['watch']> = {
  deps: {
    ...liveResumeDeps,
    infrastructureRetries: () => 0,
    readEscalationRecord: () => ({ rulingOrdinal: 0 }) as never,
    readResolution: () => (existsSync(resolutionPath) ? JSON.parse(readFileSync(resolutionPath, 'utf8')) : null),
    resolveEscalation: (task, escalationId, _pr, decision, authenticatedBy, authenticatedFrom) => {
      const resolution = { task, escalationId, decision, authenticatedBy, authenticatedFrom, consumedAt: 'now' }
      writeFileSync(resolutionPath, JSON.stringify(resolution))
      return { escalation: {} as never, resolution: resolution as never, epoch: 1 }
    },
    fetchPrState: () => 'OPEN',
    fetchNewestRulingOrdinal: rulingOrdinal,
    fetchNewestRulingAuthor: () => 'principal-1',
    fetchNewestIssueRulingOrdinal: rulingOrdinal,
    fetchNewestIssueRulingAuthor: () => 'principal-1'
  },
  pollMs: 20,
  now: () => 0,
  sleep: waiting('paused')
}

const run = async (): Promise<number> => {
  const result = await runEngine({
    args,
    process: loadProcess(resolve(import.meta.dir, '../..'), { flow: 'v1' }),
    repoRoot: resolve(import.meta.dir, '../../../../..'),
    runtimeDir,
    loopId: `supervised-${process.pid}`,
    taskInput: {
      branch: 'task/issue-7',
      bound: { findOpenPrForBranch: () => ({ number: 70 }) },
      inputVersions: () => ({ briefHash: null, objectivesVersion: null, rulingOrdinal: 0, policyDigest: 'test' })
    } as unknown as TaskInput,
    handoffDeps: recordedHandoff().deps,
    heldPullRequestConflicts: async () => false,
    actions,
    sink: { log: () => {}, drain: async () => {} },
    startHost: async () => ({ close: async () => {} }),
    devToolsContext: {} as never,
    out: () => {},
    revision,
    spawnFn: () => {
      note('agent')
      return stubAgent()
    },
    lifecycle: {
      killGraceMs: 200,
      ...(supervised ? { supervised } : {}),
      ...(token === ''
        ? {}
        : {
            source: {
              token,
              supervisor,
              check: () => revision,
              ...(supervised?.resumeBy ? { resumeBy: supervised.resumeBy } : {})
            }
          }),
      watch,
      publishedWatch: {
        fetchPrState: () => readFileSync(join(world, 'pr-state'), 'utf8') as 'OPEN' | 'MERGED' | 'CLOSED',
        fetchMergeableState: () => 'MERGEABLE',
        pollMs: 20,
        sleep: waiting('watching')
      },
      recordChangeEnded: (ended) => note('ended', { state: ended.state })
    }
  })
  return result.exitCode
}

process.exit(token === '' ? await run() : await withReservedEngineChild(runtimeDir, args.task, supervisor, token, run))
