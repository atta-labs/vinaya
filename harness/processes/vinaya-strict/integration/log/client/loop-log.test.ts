import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { narrate } from '@attalabs/vinaya-log-sdk/narration'
import { narrateAgentRecord } from '@harness/kernel/log/client/agent-record-line'
import type { NarrationKind } from '@harness/kernel/log/client/narration'
import {
  appendDriverLine,
  appendLoopLogLine,
  appendRoleLine,
  appendRunStartMarker,
  LOOP_LOG_MAX_BYTES,
  loopLogPathFor,
  marksByKind,
  narrateDriverEvent
} from '@harness/kernel/log/client/loop-log'
import '@harness/workflow/integration/log/log-roles'
import { cleanupWorlds } from '@harness/workflow/tests/standalone/lib/dev-review-loop-harness.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
afterEach(cleanupWorlds)
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('loopLogPathFor', () => {
  it("builds the task's own output/driver.log under the runtime directory", () => {
    const root = tempDir('loop-log-root-')
    expect(loopLogPathFor({ owner: 'acme', repo: 'widget' }, 521, root)).toBe(
      join(root, 'tasks-execution', '521', 'output', 'driver.log')
    )
  })

  it('ignores the repo, which the runtime directory already carries', () => {
    // The log used to sit in a `<owner>-<repo>/` directory of its own. The
    // runtime directory is already per-repository — a configured one belongs
    // to one repo, and the default keeps the segment — so two repositories
    // sharing an Issue number still get two files without the filename
    // repeating what the root already says.
    const root = tempDir('loop-log-root-')
    expect(loopLogPathFor(null, 521, root)).toBe(loopLogPathFor({ owner: 'acme', repo: 'widget' }, 521, root))
  })
})

describe('appendLoopLogLine', () => {
  it('creates the parent directory and the file, appending one line per call', () => {
    const dir = tempDir('loop-log-append-')
    const path = join(dir, 'nested', '521.log')
    appendLoopLogLine(path, 'first line')
    appendLoopLogLine(path, 'second line')
    expect(readFileSync(path, 'utf8')).toBe('first line\nsecond line\n')
  })

  it('appends across separate calls as if across separate process relaunches — never truncates', () => {
    const dir = tempDir('loop-log-append-')
    const path = join(dir, '521.log')
    appendLoopLogLine(path, 'run 1 line')
    // Simulate a fresh process by just calling again — the function itself
    // opens/closes the fd every call, exactly as a relaunch would.
    appendLoopLogLine(path, 'run 2 line')
    const content = readFileSync(path, 'utf8')
    expect(content).toContain('run 1 line')
    expect(content).toContain('run 2 line')
    expect(content.indexOf('run 1 line')).toBeLessThan(content.indexOf('run 2 line'))
  })

  it('never throws when the parent path cannot be created (e.g. a file sitting where a directory is needed)', () => {
    const dir = tempDir('loop-log-append-')
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x')
    const path = join(blocker, '521.log')
    expect(() => appendLoopLogLine(path, 'line')).not.toThrow()
    expect(existsSync(path)).toBe(false)
  })

  it('refuses to follow a symlink at the target path rather than writing through it', () => {
    const dir = tempDir('loop-log-append-')
    const real = join(dir, 'real.log')
    writeFileSync(real, 'pre-existing\n')
    const link = join(dir, 'link.log')
    symlinkSync(real, link)
    appendLoopLogLine(link, 'should not land in real.log')
    expect(readFileSync(real, 'utf8')).toBe('pre-existing\n')
  })

  it('stops writing once the file has grown past LOOP_LOG_MAX_BYTES', () => {
    const dir = tempDir('loop-log-append-')
    const path = join(dir, '521.log')
    writeFileSync(path, 'x'.repeat(LOOP_LOG_MAX_BYTES + 1))
    appendLoopLogLine(path, 'this line must not be appended')
    const content = readFileSync(path, 'utf8')
    expect(content).not.toContain('this line must not be appended')
  })
})

describe('the driver-log module and the Log SDK', () => {
  it('names no Log SDK path, so the round-test progress observer loads without it', () => {
    const source = readFileSync(join(import.meta.dir, '../../../../../kernel/log/client/loop-log.ts'), 'utf8')
    expect(source).not.toContain('log-sdk')
  })

  it('names the Log SDK in no file of the client directory but the agent-record and narration modules', () => {
    const clientDir = join(import.meta.dir, '../../../../../kernel/log/client')
    const naming = readdirSync(clientDir)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) => readFileSync(join(clientDir, file), 'utf8').includes('@attalabs/vinaya-log-sdk'))
    expect([...naming].sort()).toEqual(['agent-record-line.ts', 'narration.ts'])
  })
})

describe('narrateAgentRecord', () => {
  const record = {
    kind: 'event',
    name: 'vinaya.round.started',
    startTime: null,
    time: '1',
    attributes: { 'vinaya.round.number': 2 }
  }

  it('writes into the driver log the line, with the mark, the Log SDK narrates for the record', () => {
    const path = join(tempDir('loop-log-agent-'), '521.log')
    const narrated = narrate(record, {})
    expect(narrated).not.toBeNull()
    const expectedPath = join(tempDir('loop-log-agent-'), 'expected.log')
    const stderr = console.error
    console.error = () => {}
    try {
      narrateAgentRecord(path, record, {})
      appendDriverLine(expectedPath, narrated?.text as string, marksByKind[narrated?.kind as NarrationKind])
    } finally {
      console.error = stderr
    }
    const withoutTime = (file: string): string => readFileSync(file, 'utf8').replace(/^\S+/, '')
    expect(withoutTime(path)).toBe(withoutTime(expectedPath))
    expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('writes nothing for a record with no wording', () => {
    const path = join(tempDir('loop-log-agent-'), '521.log')
    narrateAgentRecord(path, { ...record, name: 'vinaya.unknown' }, {})
    expect(existsSync(path)).toBe(false)
  })
})

describe('appendRoleLine', () => {
  it('writes ASCII, ISO-timed primary and detail lines', () => {
    const dir = tempDir('loop-log-role-')
    const path = join(dir, '521.log')
    appendRoleLine(path, 'developer', 'line one', ['line two'])
    const lines = readFileSync(path, 'utf8').trim().split('\n')
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T.* {2}> Developer {3}line one$/)
    expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2}T.* {2}· line two$/)
  })

  it('writes the line’s real mark', () => {
    const dir = tempDir('loop-log-role-')
    const path = join(dir, '521.log')
    appendRoleLine(path, 'developer', 'Failed running x after 1.0s', ['exit 2'], 'failed')
    appendRoleLine(path, 'developer', 'Finished running x in 1.0s', [], 'done')
    const lines = readFileSync(path, 'utf8').trim().split('\n')
    expect(lines[0]).toMatch(/ {2}x Developer {3}Failed/)
    expect(lines[1]).toMatch(/ {2}· exit 2$/)
    expect(lines[2]).toMatch(/ {2}\+ Developer {3}Finished/)
  })

  it('redacts detail text before persisting it', () => {
    const dir = tempDir('loop-log-role-')
    const path = join(dir, '521.log')
    const token = `ghp_${'0123456789abcdefghijklmnopqrstuvwxyz'}`
    appendRoleLine(path, 'developer', 'running command', [`GITHUB_TOKEN=${token}`])
    const contents = readFileSync(path, 'utf8')
    expect(contents).toContain('GITHUB_TOKEN=')
    expect(contents).not.toContain(token)
  })
})

describe('appendRunStartMarker', () => {
  it('writes a timed round line for a fresh process', () => {
    const dir = tempDir('loop-log-marker-')
    const path = join(dir, '521.log')
    appendRunStartMarker(path, { role: 'dev-review-loop', pid: 12345, runId: 'run-abc' })
    const content = readFileSync(path, 'utf8')
    expect(content).toMatch(/^\d{4}-\d{2}-\d{2}T.* {2}# Loop {3}run started\n$/)
  })

  it('two markers in sequence both survive, in order — the two-relaunch shape', () => {
    const dir = tempDir('loop-log-marker-')
    const path = join(dir, '521.log')
    appendRunStartMarker(path, { role: 'dev-review-loop', pid: 1 })
    appendRoleLine(path, 'developer', 'round 1 narration')
    appendRunStartMarker(path, { role: 'dev-review-loop', pid: 2 })
    appendRoleLine(path, 'developer', 'round 2 narration (after relaunch)')
    const lines = readFileSync(path, 'utf8').trim().split('\n')
    expect(lines.filter((l) => l.includes('# Loop   run started')).length).toBe(2)
    expect(lines.some((line) => line.endsWith('Developer   round 1 narration'))).toBe(true)
    expect(lines.some((line) => line.endsWith('Developer   round 2 narration (after relaunch)'))).toBe(true)
  })
})

describe('appendRunStartMarker — a relaunch', () => {
  it('reads "Resumed" for a relaunch and "run started" for a first start, with no process or run id', () => {
    const path = join(tempDir('loop-log-resumed-'), '521.log')
    appendRunStartMarker(path, { role: 'dev-review-loop', pid: 4242, runId: 'run-abc-123' })
    appendRunStartMarker(path, { role: 'dev-review-loop', pid: 4243, runId: 'run-abc-124', resumed: true })
    const lines = readFileSync(path, 'utf8').trim().split('\n')
    expect(lines[0]).toMatch(/ {2}# Loop {3}run started$/)
    expect(lines[1]).toMatch(/ {2}# Loop {3}Resumed$/)
    expect(readFileSync(path, 'utf8')).not.toMatch(/4242|4243|run-abc/)
  })
})

describe('narrateDriverEvent', () => {
  const loopId = 'loop-1'
  const gate = {
    kind: 'dev_review_loop',
    loop_id: loopId,
    event: 'gate_result_read',
    round: 2,
    head: 'abc',
    green: true,
    confidence_value: 80,
    extra_turn_spent: true
  }
  const ended = {
    kind: 'dev_review_loop',
    loop_id: loopId,
    event: 'round_ended',
    round: 2,
    base_head: 'abc',
    head: 'abd',
    files_changed: 0,
    insertions: 0,
    deletions: 0,
    wall_ms: 61000,
    outcome: 'green'
  }

  it('ends a round with its duration, the stated confidence and the outcome, through the agent-line renderer', () => {
    const path = join(tempDir('loop-log-narrate-'), '521.log')
    const spy = console.error
    console.error = () => {}
    try {
      narrateDriverEvent(path, ended, [gate], 521)
    } finally {
      console.error = spy
    }
    expect(readFileSync(path, 'utf8')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\S+ {2}\+ Loop {3}Round 2 ended after 1m 1s: approved\. Confidence: 80 \(after the extra turn\)\.\n$/
    )
  })

  it('says a dash when no confidence was asked and "not given" when unavailable', () => {
    const path = join(tempDir('loop-log-narrate-'), '521.log')
    const spy = console.error
    console.error = () => {}
    try {
      narrateDriverEvent(path, ended, [{ ...gate, confidence_value: undefined, extra_turn_spent: undefined }], 521)
      narrateDriverEvent(path, ended, [{ ...gate, confidence_value: undefined, confidence_unavailable: true }], 521)
    } finally {
      console.error = spy
    }
    const text = readFileSync(path, 'utf8')
    expect(text).toContain('Confidence: —.')
    expect(text).toContain('Confidence: not given.')
  })

  it('a pause that needs a person names who acts and the Operator task_resume, and never a command', () => {
    const path = join(tempDir('loop-log-narrate-'), '521.log')
    const spy = console.error
    console.error = () => {}
    try {
      narrateDriverEvent(
        path,
        {
          kind: 'dev_review_loop',
          loop_id: loopId,
          event: 'paused',
          round: 3,
          reason: 'escalation',
          reason_code: 'max_rounds'
        },
        [],
        521
      )
    } finally {
      console.error = spy
    }
    const text = readFileSync(path, 'utf8')
    expect(text).toContain('The loop paused for a person: the round limit was reached.')
    expect(text).toContain("The Operator's task_resume for task 521 continues this run, bound to the pause at round 3")
    expect(text).not.toMatch(/vinaya |bun /)
  })

  it('writes nothing for a record with no wording', () => {
    const path = join(tempDir('loop-log-narrate-'), '521.log')
    narrateDriverEvent(path, { kind: 'dev_review_loop', event: 'driver_heartbeat' }, [], 521)
    expect(existsSync(path)).toBe(false)
  })
})
