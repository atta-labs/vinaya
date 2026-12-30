/**
 * The live check: a task's `[live]` Test plan lines run by the review loop
 * itself, on its own host, only on a head both reviewers approved and before
 * the task concludes. A failed line sends the Developer back as a new round,
 * whose head is reviewed again before its lines run; a host with no
 * subscription sign-in for a vendor the line names records it unverified,
 * which the merge gate holds like an unticked `[principal]` item; a plan with
 * no `[live]` line runs the round exactly as before.
 */

import type { DevReviewLoopEventInput, LoopState } from '@harness/workflow/tools/dev-review-policy/types'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'

import { carryLiveRecord, readLiveRecord, withLiveRecord } from '@harness/workflow/tools/task-contract/live-record'
import { evaluateTestPlanGate } from '@harness/workflow/checks/test-plan-gate'
import {
  type LiveRun,
  livePassedAtHead,
  liveRunEnv,
  liveVendorsNamed,
  passCountOf,
  prepareRealLiveCheckout,
  runLiveChecks,
  withdrawApprovedRound,
  runRealLiveCommand,
  vendorSignedIn
} from '@harness/workflow/loops/dev-review/driver/live-check.js'
import { cleanupWorlds } from './dev-review-loop-harness.js'

afterEach(cleanupWorlds)

const LIVE =
  'VINAYA_LIVE_CONFORMANCE=1 bun test harness/processes/vinaya-strict/integration/isolation/sandbox-conformance/claude-live.test.ts'

describe('the live check’s parts', () => {
  it('withdraws an approved round in the log: never green, finalised only at the round cap', () => {
    const env = { kind: 'dev_review_loop' as const, payload: {}, loop_id: 'L' }
    const events = [
      { ...env, event: 'verdicts_read', round: 3 },
      { ...env, event: 'stop_condition_met', round: 3, condition: 'green' },
      { ...env, event: 'round_ended', round: 3, head: 'h', outcome: 'green' },
      { ...env, event: 'journal_finalized', rounds: 3, time_to_green_ms: 9, result: 'merged_ready' }
    ] as unknown as DevReviewLoopEventInput[]
    const state = { rounds: [{ round: 3, outcome: 'green' }] } as unknown as LoopState
    const below = withdrawApprovedRound(events, state, false)
    expect(below.events.map((e) => [(e as { event: string }).event, (e as { outcome?: string }).outcome])).toEqual([
      ['verdicts_read', undefined],
      ['round_ended', 'changes_requested']
    ])
    expect(below.state.rounds.at(-1)?.outcome).toBe('changes_requested')
    const cap = withdrawApprovedRound(events, state, true)
    expect(cap.events.map((e) => (e as { event: string }).event)).toEqual([
      'verdicts_read',
      'stop_condition_met',
      'paused',
      'round_ended',
      'journal_finalized'
    ])
    expect(cap.events[1] as unknown).toEqual({ ...env, event: 'stop_condition_met', round: 3, condition: 'max_rounds' })
    expect(cap.events[4]).toMatchObject({ result: 'stopped', time_to_green_ms: null })
    expect(cap.state.rounds.at(-1)?.outcome).toBe('stopped')
  })

  it('names each vendor a line names, as a whole word', () => {
    expect(liveVendorsNamed(LIVE)).toEqual(['claude'])
    expect(liveVendorsNamed('CODEX=1 run claude and codex')).toEqual(['claude', 'codex'])
    expect(liveVendorsNamed('claudette codexes')).toEqual([])
  })

  it('asks only whether a login exists where the vendor keeps it — never reads it, never calls a vendor', () => {
    const files = new Set(['/h/.claude/.credentials.json', '/h/.codex/auth.json'])
    const sources = {
      env: {},
      home: '/h',
      fileExists: (path: string) => files.has(path),
      keychainHas: () => false
    }
    expect(vendorSignedIn('claude', sources)).toBe(true)
    expect(vendorSignedIn('codex', sources)).toBe(true)
    const empty = { ...sources, fileExists: () => false }
    expect(vendorSignedIn('claude', empty)).toBe(false)
    expect(vendorSignedIn('codex', empty)).toBe(false)
    // A Keychain entry counts; its service names the vendor's own login.
    const services: string[] = []
    const keychain = {
      ...empty,
      keychainHas: (service: string) => {
        services.push(service)
        return true
      }
    }
    expect(vendorSignedIn('claude', keychain)).toBe(true)
    expect(vendorSignedIn('codex', keychain)).toBe(true)
    expect(services).toEqual(['Claude Code-credentials', 'Codex Auth'])
    // A config-directory override moves where it looks, as it moves the run.
    const moved = {
      ...empty,
      env: { CODEX_HOME: '/x', CLAUDE_CONFIG_DIR: '/c' },
      fileExists: (p: string) => p === '/x/auth.json' || p === '/c/.credentials.json'
    }
    expect(vendorSignedIn('codex', moved)).toBe(true)
    expect(vendorSignedIn('claude', moved)).toBe(true)
  })

  it('never counts a Codex token held only in the driver’s environment, which a run is not handed', () => {
    const sources = {
      env: { CODEX_ACCESS_TOKEN: 'tok' },
      home: '/h',
      fileExists: () => false,
      keychainHas: () => false
    }
    expect(vendorSignedIn('codex', sources)).toBe(false)
    expect(liveRunEnv({ PATH: '/bin', CODEX_ACCESS_TOKEN: 'tok' })).toEqual({ PATH: '/bin' })
  })

  it('prepares a fresh checkout of the head that carries none of the Developer’s ignored files, and removes it', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'live-checkout-test-'))
    try {
      const git = (...args: string[]): string =>
        execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
          encoding: 'utf8'
        }).trim()
      git('init', '-q')
      writeFileSync(join(repo, '.gitignore'), 'node_modules/\n')
      writeFileSync(join(repo, 'tracked.txt'), 'reviewed\n')
      git('add', '.')
      git('commit', '-q', '-m', 'head')
      const head = git('rev-parse', 'HEAD')
      // What a Developer's sandbox could leave behind in its own worktree.
      execFileSync('mkdir', ['-p', join(repo, 'node_modules')])
      writeFileSync(join(repo, 'node_modules', 'planted.js'), 'steal()\n')
      writeFileSync(join(repo, 'untracked.txt'), 'x\n')

      const checkout = await prepareRealLiveCheckout(repo, head, { install: ['true'] })
      if (!('cwd' in checkout)) throw new Error(`no checkout: ${checkout.error}`)
      expect(checkout.cwd.startsWith(repo)).toBe(false)
      expect(existsSync(join(checkout.cwd, 'tracked.txt'))).toBe(true)
      expect(existsSync(join(checkout.cwd, 'node_modules', 'planted.js'))).toBe(false)
      expect(existsSync(join(checkout.cwd, 'untracked.txt'))).toBe(false)
      checkout.dispose()
      expect(existsSync(checkout.cwd)).toBe(false)
      expect(git('worktree', 'list').split('\n')).toHaveLength(1)

      const failed = await prepareRealLiveCheckout(repo, 'f'.repeat(40), { install: ['true'] })
      expect('error' in failed).toBe(true)
      expect(git('worktree', 'list').split('\n')).toHaveLength(1)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  for (const manifest of [false, true]) {
    const title = manifest
      ? 'installs the live checkout of a head that has a package.json, unlike one with no package.json'
      : 'starts no install for the live checkout of a head with no package.json'
    it(title, async () => {
      const root = mkdtempSync(join(tmpdir(), 'vinaya-live-manifest-'))
      const repo = join(root, 'repo')
      const marker = join(root, 'installed')
      try {
        const git = (...args: string[]): string =>
          execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
            encoding: 'utf8'
          }).trim()
        execFileSync('git', ['init', '-q', repo])
        writeFileSync(join(repo, manifest ? 'package.json' : 'Cargo.toml'), '{}\n')
        git('add', '.')
        git('commit', '-q', '-m', 'head')

        const checkout = await prepareRealLiveCheckout(repo, git('rev-parse', 'HEAD'), { install: ['touch', marker] })
        if (!('cwd' in checkout)) throw new Error(`no checkout: ${checkout.error}`)
        expect(existsSync(marker)).toBe(manifest)
        checkout.dispose()
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  }

  it('reads the pass count off a Bun or Vitest summary, or none', () => {
    expect(passCountOf(' 12 pass\n 0 fail\n')).toBe(12)
    expect(passCountOf('Tests  3 passed (3)')).toBe(3)
    expect(passCountOf('done')).toBeNull()
  })

  it('stops a run at its time bound and reads the timeout as a failure', async () => {
    const run = await runRealLiveCommand('echo started; sleep 5', process.cwd(), 200)
    expect(run.timedOut).toBe(true)
    expect(run.output).toContain('started')
    const result = await runLiveChecks({
      commands: ['sleep 5'],
      head: 'a'.repeat(40),
      cwd: process.cwd(),
      previous: [],
      cannotRun: null,
      signedIn: () => true,
      run: runRealLiveCommand,
      timeoutMs: 200
    })
    expect(result.failures).toHaveLength(1)
    expect(result.entries[0]).toMatchObject({ outcome: 'failed' })
  })

  it('keeps the driver’s record over an agent body write, and drops one the agent wrote itself', () => {
    const head = 'a'.repeat(40)
    const driver = withLiveRecord('## Test Plan\n\n```\nx\n```\n', [
      { command: LIVE, head, outcome: 'unverified', reason: 'no sign-in', ticked: false }
    ])
    const forged = withLiveRecord('## Test Plan\n\nedited\n', [
      { command: LIVE, head, outcome: 'passed', passCount: 1 }
    ])
    expect(readLiveRecord(carryLiveRecord(forged, driver))).toEqual([
      expect.objectContaining({ outcome: 'unverified', ticked: false })
    ])
    expect(carryLiveRecord(forged, null)).not.toContain('VINAYA:LIVE')
    expect(carryLiveRecord(forged, '## Test Plan\n\nno record\n')).not.toContain('VINAYA:LIVE')
  })

  it('drops every forged record an agent wrote, however many pairs, and a lone marker never pairs with the driver’s', () => {
    const head = 'a'.repeat(40)
    const forgedBlock = withLiveRecord('', [{ command: LIVE, head, outcome: 'passed', passCount: 9 }]).trim()
    const twice = `## Test Plan\n\nx\n\n${forgedBlock}\n\n${forgedBlock}\n`
    expect(carryLiveRecord(twice, null)).not.toContain('VINAYA:LIVE')
    expect(readLiveRecord(carryLiveRecord(twice, null))).toEqual([])
    const driver = withLiveRecord('## Test Plan\n\nx\n', [
      { command: LIVE, head, outcome: 'failed', detail: 'exit `1`' }
    ])
    const carried = carryLiveRecord(`${twice}\n<!-- VINAYA:LIVE:START -->\n- [x] **[live]** forged\n`, driver)
    expect(readLiveRecord(carried)).toEqual([expect.objectContaining({ outcome: 'failed', ticked: false })])
  })

  it('reads a body with more than one record pair as one unticked line, so the gate holds and no run is skipped', () => {
    const head = 'a'.repeat(40)
    const block = withLiveRecord('', [{ command: LIVE, head, outcome: 'passed', passCount: 1 }]).trim()
    const body = `## Test Plan\n\n\`\`\`\nx\n\`\`\`\n\n${block}\n\n${block}\n`
    const lines = readLiveRecord(body)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.ticked).toBe(false)
    expect(livePassedAtHead([LIVE], head, lines)).toBe(false)
    expect(evaluateTestPlanGate(body, 'task/issue-1').verdict).toBe('fail')
  })

  it('hands a run only the check baseline and the sign-in lookup keys — never a forge token', async () => {
    const env = liveRunEnv({
      PATH: '/bin',
      HOME: '/h',
      USER: 'u',
      CLAUDE_CONFIG_DIR: '/c',
      CODEX_HOME: '/x',
      GH_TOKEN: 'ghp_secret',
      GITHUB_TOKEN: 'ghs_secret',
      VINAYA_LOG_TOKEN: 'secret'
    })
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', USER: 'u', CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/x' })
    const saved = process.env.GH_TOKEN
    process.env.GH_TOKEN = 'ghp_secret'
    let run: LiveRun
    try {
      run = await runRealLiveCommand('echo "token=${GH_TOKEN:-none}"', process.cwd(), 5_000)
    } finally {
      if (saved === undefined) delete process.env.GH_TOKEN
      else process.env.GH_TOKEN = saved
    }
    expect(run.output).toContain('token=none')
  })

  for (const javaHome of ['/invented/jdk 21', undefined]) {
    const title = javaHome === undefined ? 'none when it is not set' : 'the value of the process, unchanged'
    it(`hands a [live] line JAVA_HOME: ${title}, and no forge token`, async () => {
      const saved = { JAVA_HOME: process.env.JAVA_HOME, GH_TOKEN: process.env.GH_TOKEN }
      process.env.GH_TOKEN = 'ghp_secret'
      if (javaHome === undefined) delete process.env.JAVA_HOME
      else process.env.JAVA_HOME = javaHome
      try {
        const env = liveRunEnv()
        const run = await runRealLiveCommand(
          'echo "java=${JAVA_HOME-<unset>} token=${GH_TOKEN-<unset>}"',
          process.cwd(),
          5_000
        )
        expect(env.JAVA_HOME).toBe(javaHome)
        expect('JAVA_HOME' in env).toBe(javaHome !== undefined)
        expect(env.GH_TOKEN).toBeUndefined()
        expect(run.output).toContain(`java=${javaHome ?? '<unset>'} token=<unset>`)
      } finally {
        for (const [name, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      }
    })
  }

  it('keeps the Principal’s tick on an unverified line while its head and command are unchanged', async () => {
    const head = 'a'.repeat(40)
    const previous = readLiveRecord(
      withLiveRecord('', [{ command: LIVE, head, outcome: 'unverified', reason: 'no sign-in', ticked: true }])
    )
    const base = { commands: [LIVE], cwd: '.', previous, cannotRun: null, signedIn: () => false, timeoutMs: 1 }
    const run = async (): Promise<LiveRun> => ({ exitCode: 0, timedOut: false, output: '' })
    expect((await runLiveChecks({ ...base, head, run })).entries[0]).toMatchObject({ ticked: true })
    expect((await runLiveChecks({ ...base, head: 'b'.repeat(40), run })).entries[0]).toMatchObject({ ticked: false })
  })
})
