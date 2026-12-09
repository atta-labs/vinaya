import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A } from '../src/index.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import { harness } from './helpers.js'

const temp = mkdtempSync(join(tmpdir(), 'log-sdk-swept-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

/** The runner's process with its local copy, and the sweep's on another machine: an empty copy of its own. */
function runnerAndSweep(runId: string) {
  const runtimeDir = mkdtempSync(join(temp, 'runner-'))
  const runner = harness({ runId, runtimeDir })
  const sweep = harness({ runId, runtimeDir: mkdtempSync(join(temp, 'sweep-')) })
  const records = async () => {
    const logs = join(runtimeDir, 'logs')
    const folder = join(logs, readdirSync(logs)[0] as string)
    return (await createFolderSource({ runId, folder }).read()).records
  }
  return { runner, sweep, records }
}

test('the sweep closes an open run from its records: pause, round and run, each marked as the sweep', async () => {
  const { runner, sweep, records } = runnerAndSweep('left-open')
  runner.handle.run.started({ process: 'acme', startTime: new Date(1_000) })
  runner.handle.round.started({ number: 3, startTime: new Date(2_000) })
  runner.handle.run.paused({ round: 3, why: 'escalation', startTime: new Date(3_000) })
  runner.handle.run.exited({ kind: 'paused' })

  const written = sweep.handle.swept({
    records: await records(),
    outcome: 'ready',
    rule: 'pull request merged',
    endTime: new Date(9_000)
  })
  expect(written).toBe(true)
  expect(sweep.errors).toEqual([])

  const spans = sweep.spans.getFinishedSpans()
  const run = spans.find((s) => s.name === 'invoke_workflow acme')
  expect(run?.startTime).toEqual([1, 0])
  expect(run?.endTime).toEqual([9, 0])
  expect(run?.attributes[A.runOutcome]).toBe('ready')
  expect(run?.attributes[A.actor]).toBe('sweep')
  expect(run?.attributes[A.reason]).toBe('pull request merged')
  const pause = spans.find((s) => s.name === 'vinaya.pause')
  expect(pause?.endTime).toEqual([9, 0])
  expect(pause?.attributes[A.pauseBy]).toBe('run')
  expect(pause?.attributes[A.actor]).toBe('sweep')
  const round = spans.find((s) => s.name === 'vinaya.round 3')
  expect(round?.endTime).toEqual([9, 0])
  expect(round?.attributes[A.roundOutcome]).toBe('stopped')
})

test('the sweep never writes over a run a runner ended', async () => {
  const { runner, sweep, records } = runnerAndSweep('ended-already')
  runner.handle.run.started({ process: 'acme', startTime: new Date(1_000) })
  runner.handle.run.ended({ outcome: 'stopped', endTime: new Date(4_000) })

  const written = sweep.handle.swept({
    records: await records(),
    outcome: 'ready',
    rule: 'pull request merged',
    endTime: new Date(9_000)
  })
  expect(written).toBe(false)
  expect(sweep.spans.getFinishedSpans()).toEqual([])
  expect(sweep.errors).toEqual([])
})
