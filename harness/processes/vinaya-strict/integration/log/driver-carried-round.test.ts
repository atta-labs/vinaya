import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { taskRunId, writeRunLifecycleEvent } from '../../loops/dev-review/driver/driver-lifecycle'

const root = mkdtempSync(join(tmpdir(), 'carried-round-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** The round starts the run's handle is asked to write when a process starts or carries on `runId`. */
function roundsStarted(runId: string): number[] {
  const rounds: number[] = []
  const log = {
    run: { started: () => {} },
    round: { started: ({ number }: { number: number }) => rounds.push(number) }
  }
  writeRunLifecycleEvent({ kind: 'dev_review_loop', event: 'loop_started', task: 1 }, { runId }, {
    recorder: { handle: () => log },
    round: 1
  } as never)
  return rounds
}

describe('the round a starting process writes', () => {
  it('opens round 1 for a run this process named', () => {
    const runId = taskRunId(root, 1, () => 'named-here')
    expect(taskRunId(root, 1)).toBe(runId)
    expect(roundsStarted(runId)).toEqual([1])
  })

  it('opens none for a run an earlier process began', async () => {
    const earlier = Bun.spawnSync([
      process.execPath,
      '-e',
      `import { taskRunId } from ${JSON.stringify(join(import.meta.dir, '../../loops/dev-review/driver/driver-lifecycle'))}
       taskRunId(${JSON.stringify(root)}, 2, () => 'named-earlier')`
    ])
    expect(earlier.exitCode).toBe(0)
    const runId = taskRunId(root, 2)
    expect(roundsStarted(runId)).toEqual([])
  })
})
