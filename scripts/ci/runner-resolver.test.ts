import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSyncBudgeted, stripVinayaEnv } from '../../harness/kernel/conformance/unit/process-fixture'
import { repairRunnerResolver } from './runner-resolver'

const PROGRAM = join(import.meta.dir, 'runner-resolver.ts')
const PUBLIC = '140.82.121.6'
const REPAIR = ['sudo ln -sfn /run/systemd/resolve/stub-resolv.conf /etc/resolv.conf', 'sudo resolvectl flush-caches']

const answer = (addresses: string[]): string => addresses.map((a) => `${a}     STREAM api.github.com\n`).join('')

/** Runs the repair against lookups answered in order (the last one repeats). */
function repair(lookups: string[][], flushStatus = 0) {
  const commands: string[] = []
  const pauses: number[] = []
  const lines: string[] = []
  let looks = 0
  const code = repairRunnerResolver({
    run: (command, args) => {
      if (command === 'getent') {
        const addresses = lookups[Math.min(looks++, lookups.length - 1)]!
        return { status: addresses.length > 0 ? 0 : 2, stdout: answer(addresses) }
      }
      commands.push([command, ...args].join(' '))
      return { status: args[0] === 'resolvectl' ? flushStatus : 0, stdout: '' }
    },
    pause: (ms) => pauses.push(ms),
    print: (line) => lines.push(line)
  })
  return { code, commands, pauses, lines, looks }
}

const notices = (lines: string[]) => lines.filter((line) => line.startsWith('::notice::'))

describe('the runner resolver repair', () => {
  it.each([[['127.0.0.2']], [['::1']], [['::ffff:127.0.0.2']], [[PUBLIC, '127.0.0.2', '140.82.121.5']]])(
    'repairs a runner answering %j',
    (before) => {
      const run = repair([before, [PUBLIC]])
      expect(run.code).toBe(0)
      expect(run.commands).toEqual(REPAIR)
      expect(notices(run.lines)).toHaveLength(1)
      for (const address of [...before, PUBLIC]) expect(notices(run.lines)[0]).toContain(address)
    }
  )

  it.each([[[PUBLIC]], [['12.127.0.1']], [['2606::1']], [[]]])('changes nothing when the answer is %j', (before) => {
    const run = repair([before])
    expect(run.code).toBe(0)
    expect(run.commands).toEqual([])
    expect(notices(run.lines)).toEqual([])
  })

  it('ends with zero when the repair works at the third look', () => {
    const run = repair([['127.0.0.2'], ['127.0.0.2'], [], [PUBLIC]])
    expect(run.code).toBe(0)
    expect(run.looks).toBe(4)
    expect(run.pauses).toEqual([5000, 5000])
    expect(notices(run.lines)).toHaveLength(1)
  })

  it.each([
    [['127.0.0.2'], '127.0.0.2'],
    [[], 'no address']
  ])('ends with one after three looks when %j remains', (after, read) => {
    const run = repair([['127.0.0.2'], after])
    expect(run.code).toBe(1)
    expect(run.looks).toBe(4)
    expect(run.pauses).toEqual([5000, 5000])
    expect(run.lines).toHaveLength(1)
    expect(run.lines[0]).toStartWith('::error::')
    expect(run.lines[0]).toContain(`still answers ${read}`)
    expect(run.lines[0]).toContain('The runner is the cause')
  })

  it('is unchanged by a failing cache flush', () => {
    expect(repair([['127.0.0.2'], [PUBLIC]], 1)).toEqual(repair([['127.0.0.2'], [PUBLIC]]))
  })
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Starts the program with stand-in `getent` and `sudo`; `sudo` repairs the lookup only when `repairs`. */
function program(repairs: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'runner-resolver-'))
  dirs.push(dir)
  const standIn = (name: string, script: string) => {
    writeFileSync(join(dir, name), `#!/bin/bash\n${script}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  standIn('getent', `if [ -e "${dir}/repaired" ]; then a=${PUBLIC}; else a=127.0.0.2; fi\necho "$a     STREAM $2"`)
  standIn('sudo', `echo "sudo $*" >> "${dir}/commands"${repairs ? `\n: > "${dir}/repaired"` : ''}`)
  const result = spawnSyncBudgeted(process.execPath, [PROGRAM], {
    encoding: 'utf8',
    env: { ...stripVinayaEnv(), PATH: `${dir}:/usr/bin:/bin` }
  })
  return { ...result, commands: readFileSync(join(dir, 'commands'), 'utf8').trim().split('\n') }
}

describe('the runner resolver program', () => {
  it('ends with zero and a notice on a runner it repairs', () => {
    const run = program(true)
    expect(run.status).toBe(0)
    expect(run.commands).toEqual(REPAIR)
    expect(run.stdout).toStartWith('::notice::')
    expect(run.stdout).toContain(PUBLIC)
  })

  it('ends with one and names the address on a runner it cannot repair', () => {
    const run = program(false)
    expect(run.status).toBe(1)
    expect(run.commands).toEqual(REPAIR)
    expect(run.stdout).toStartWith('::error::')
    expect(run.stdout).toContain('still answers 127.0.0.2')
  }, 30_000)
})
