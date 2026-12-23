import { execFileSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'bun:test'
import { attachedRunNotice } from '../../../../../apps/cli/src/commands/task-run.js'
import {
  capturedStderrSize,
  launchDetached,
  readCapturedStderr,
  waitForLiveDriver
} from '../../loops/dev-review/run-control/detached-launch.js'
import { stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture.js'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('detached launch', () => {
  it('keeps the launched process running after the process that launched it exits', async () => {
    const script = `
      import { launchDetached } from ${JSON.stringify(join(SRC, 'loops', 'dev-review', 'run-control', 'detached-launch.ts'))}
      const child = launchDetached('sleep', ['30'], ['ignore', 'ignore', 'ignore'])
      child.unref()
      process.stdout.write(String(child.pid))
    `
    const out = execFileSync(process.argv[0] as string, ['-e', script], {
      encoding: 'utf8',
      env: stripVinayaEnv(),
      timeout: 15_000,
      killSignal: 'SIGKILL'
    })
    const pid = Number(out.trim())
    try {
      expect(Number.isInteger(pid) && pid > 0).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(alive(pid)).toBe(true)
    } finally {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        // already gone
      }
    }
  })

  it('puts the launched process in a process group of its own', () => {
    const child = launchDetached('sleep', ['30'], ['ignore', 'ignore', 'ignore'])
    try {
      // A group whose id is the child's own pid exists only if the child leads it.
      expect(() => process.kill(-(child.pid as number), 0)).not.toThrow()
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('reports a launch that exits before its driver appears as exited, with its stderr', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'detached-launch-'))
    const stderrPath = join(dir, 'stderr.log')
    writeFileSync(stderrPath, 'boom\n')
    const child = launchDetached('sh', ['-c', 'exit 3'], ['ignore', 'ignore', 'ignore'])
    const result = await waitForLiveDriver(child, dir, 1, stderrPath, 5_000, 20)
    expect(result.status).toBe('exited')
    if (result.status === 'exited') {
      expect(result.error.message).toContain('code 3')
      expect(result.error.message).toContain('boom')
    }
  })

  it('reports only its own output for a second launch that appends to the same stderr file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'detached-launch-'))
    const stderrPath = join(dir, 'stderr.log')
    const launchWriting = async (text: string, offset: number | undefined) => {
      const fd = openSync(stderrPath, 'a')
      const child = launchDetached('sh', ['-c', `echo ${text} >&2; exit 3`], ['ignore', 'ignore', fd])
      closeSync(fd)
      return waitForLiveDriver(child, dir, 1, stderrPath, 5_000, 20, offset)
    }
    const first = await launchWriting('first-attempt', undefined)
    const offset = capturedStderrSize(stderrPath)
    expect(offset).toBeGreaterThan(0)
    const second = await launchWriting('second-attempt', offset)
    expect(first.status === 'exited' && first.error.message).toContain('first-attempt')
    expect(second.status).toBe('exited')
    if (second.status === 'exited') {
      expect(second.error.message).toContain('second-attempt')
      expect(second.error.message).not.toContain('first-attempt')
    }
    // With no offset the whole file is still reported.
    expect(readCapturedStderr(stderrPath)).toContain('first-attempt')
    expect(readCapturedStderr(stderrPath)).toContain('second-attempt')
  })

  it('reports a launch still alive when the wait ends as starting, not failed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'detached-launch-'))
    const child = launchDetached('sleep', ['30'], ['ignore', 'ignore', 'ignore'])
    try {
      const result = await waitForLiveDriver(child, dir, 1, join(dir, 'none.log'), 150, 20)
      expect(result.status).toBe('starting')
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('is the only launch path of the background run and both Operator tools', () => {
    for (const file of [
      'loops/dev-review/run-control/task-run-background.ts',
      'loops/dev-review/run-control/start.ts',
      'loops/dev-review/run-control/resume.ts'
    ]) {
      const text = readFileSync(join(SRC, file), 'utf8')
      expect(text).not.toContain('detached: true')
      expect(text).not.toMatch(/\bspawn\(/)
    }
    for (const file of ['loops/dev-review/run-control/start.ts', 'loops/dev-review/run-control/resume.ts']) {
      expect(readFileSync(join(SRC, file), 'utf8')).not.toContain('function waitForLiveDriver')
    }
  })
})

describe('attached run notice', () => {
  const tranche = { tranche: 'demo-v1', n: 4, agent: 'claude' as const }

  it('names the background command for a tranche task from a terminal', () => {
    const notice = attachedRunNotice(tranche, true)
    expect(notice).toContain('stops when the terminal closes')
    expect(notice).toContain('vinaya task run demo-v1 4 --agent claude --background')
  })

  it('carries the issue address and the model into the command', () => {
    const notice = attachedRunNotice({ issue: 12, agent: 'codex', model: 'gpt-x' }, true)
    expect(notice).toContain('vinaya task run --issue 12 --agent codex --model gpt-x --background')
  })

  it('stays quiet when standard input is not a terminal', () => {
    expect(attachedRunNotice(tranche, false)).toBeNull()
  })
})
