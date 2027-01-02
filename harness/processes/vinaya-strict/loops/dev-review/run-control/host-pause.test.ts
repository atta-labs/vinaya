import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HOST_PAUSE_FILE,
  hostPauseFolder,
  hostPauseRefusalText,
  type PauseCommandDeps,
  readHostPause,
  runPauseCommand
} from './host-pause'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { refusingGh } from '@harness/workflow/tests/tracker-only-world'
import { readForgeLogin } from './planner-seat'

let folder: string
/** Every code host read the command makes: its forge login and the Principal list. */
let codeHost: string[]

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'vinaya-host-pause-'))
  codeHost = []
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

function deps(overrides: Partial<PauseCommandDeps> = {}): PauseCommandDeps {
  return {
    folder: () => folder,
    env: {},
    now: () => new Date('2026-12-20T10:00:00.000Z'),
    localAuthor: () => 'ada',
    readActor: async () => {
      codeHost.push('actor')
      return 'principal-1'
    },
    principals: () => {
      codeHost.push('principals')
      return ['principal-1']
    },
    ...overrides
  }
}

describe('pause record', () => {
  test('a pause record is read back by a new process with its author, time and reason, with no code host request', async () => {
    const result = await runPauseCommand({ lift: false, reason: 'disk is full' }, deps())
    expect(result.ok).toBe(true)
    expect(codeHost).toEqual([])
    const script = `import { readHostPause } from ${JSON.stringify(join(import.meta.dir, 'host-pause.ts'))}; console.log(JSON.stringify(readHostPause(${JSON.stringify(folder)})))`
    const read = execFileSync(process.execPath, ['-e', script], { cwd: import.meta.dir, encoding: 'utf8' })
    expect(JSON.parse(read)).toEqual({
      kind: 'paused',
      pausedBy: 'ada',
      pausedAt: '2026-12-20T10:00:00.000Z',
      reason: 'disk is full'
    })
  })

  test('a second pause record keeps the first and prints it', async () => {
    await runPauseCommand({ lift: false, reason: 'first' }, deps())
    const second = await runPauseCommand({ lift: false, reason: 'second' }, deps({ localAuthor: () => 'grace' }))
    expect(second.ok).toBe(true)
    expect(second.message).toContain('by ada')
    expect(second.message).toContain('reason: first')
    expect(readHostPause(folder)).toMatchObject({ pausedBy: 'ada', reason: 'first' })
  })

  test('a Principal lifts the pause record; anyone else is refused', async () => {
    await runPauseCommand({ lift: false }, deps())
    for (const actor of ['someone-else', null]) {
      const refused = await runPauseCommand({ lift: true }, deps({ readActor: async () => actor }))
      expect(refused.ok).toBe(false)
      expect(refused.message).toContain('configured Principal')
      expect(readHostPause(folder)).not.toBeNull()
    }
    expect((await runPauseCommand({ lift: true }, deps())).ok).toBe(true)
    expect(readHostPause(folder)).toBeNull()
  })

  test('a pause is lifted over the in-memory tracker with a `gh` that refuses every Issue request', async () => {
    const tracker = createMemoryTracker({ user: 'principal-1' })
    await runPauseCommand({ lift: false }, deps())
    const guard = refusingGh()
    try {
      const readActor = () => readForgeLogin(async () => tracker)
      expect((await runPauseCommand({ lift: true }, deps({ readActor }))).ok).toBe(true)
      expect(readHostPause(folder)).toBeNull()
      expect(guard.refused()).toEqual([])
    } finally {
      guard.restore()
    }
  })

  test('a pause record is neither written nor lifted inside a dispatched session', async () => {
    for (const env of [{ VINAYA_ROLE: 'developer' }, { VINAYA_DRIVER_PID: '12' }]) {
      expect((await runPauseCommand({ lift: false }, deps({ env }))).ok).toBe(false)
      expect(existsSync(join(folder, HOST_PAUSE_FILE))).toBe(false)
    }
    await runPauseCommand({ lift: false }, deps())
    for (const env of [{ VINAYA_ROLE: 'developer' }, { VINAYA_DRIVER_PID: '12' }]) {
      expect((await runPauseCommand({ lift: true }, deps({ env }))).ok).toBe(false)
      expect(readHostPause(folder)).not.toBeNull()
    }
  })

  test('a damaged pause record reads as paused and a Principal can lift it', async () => {
    const path = join(folder, HOST_PAUSE_FILE)
    for (const damage of [() => writeFileSync(path, '{"pausedBy":'), () => mkdirSync(path)]) {
      damage()
      const pause = readHostPause(folder)
      expect(pause).toEqual({ kind: 'unreadable', path })
      if (pause === null) throw new Error('unreachable')
      expect(hostPauseRefusalText(pause)).toContain('this computer is paused')
      expect(hostPauseRefusalText(pause)).toContain('vinaya pause --lift')
      expect((await runPauseCommand({ lift: true }, deps())).ok).toBe(true)
      expect(readHostPause(folder)).toBeNull()
    }
  })

  test('the pause record lies in the parent of the runtime folder', async () => {
    expect(hostPauseFolder(join(folder, 'acme-widgets'))).toBe(folder)
  })
})
