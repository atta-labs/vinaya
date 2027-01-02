import { execFileSync } from 'node:child_process'
import { programCommandLine } from '../../programs.js'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveMeteringCapability } from '@harness/kernel/adapters/agents/claude-code/claude-code-transcript'
import { describe, expect, it, beforeAll, afterAll } from 'bun:test'
import {
  agentCommandText,
  anyGateFailed,
  bodiesAgreeOutsideRegions,
  buildReport as buildLiveReport,
  bunTestFileArgs,
  computeGroupA,
  computeGroupC as computeLiveGroupC,
  DEFAULT_COMMAND_TIMEOUT_MS,
  defaultTestRunCache,
  extractAgentCommandLines,
  fileBackedTestRunCache,
  type GateOutcome,
  type GateRunner,
  type GateRunResult,
  GitCommandError,
  groupCFailed,
  MissingEvidenceAnchorError,
  prReportCommand,
  prReportExitCode,
  recordGreenTestRun,
  renderGroupC,
  replaceEvidenceBlock,
  resolveCommandTimeoutMs,
  runAgentCommand,
  spliceIntoLiveBody,
  type TestRunCache,
  type TestRunCacheRecord,
  testRunCacheKey,
  testRunStateKey,
  UnresolvableMergeBaseError
} from './pr-report'
import { agentCommandEnv } from '../pr-report-engine'
import { spawnBudgetedAsync, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { linkedIssueGh } from '@harness/workflow/tests/linked-issue-gh.js'

const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../../../../apps/cli')
const INDEX = join(CLI_ROOT, 'src', 'index.ts')

type CliResult = { status: number; stdout: string; stderr: string }

function runCli(args: string[], cwd: string): CliResult {
  try {
    const stdout = execFileSync('bun', programCommandLine(args) ?? [INDEX, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env
    })
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') }
  }
}

// Fixed inputs throughout — no real `git`/`gh` calls, no real gate suite. See
// pr-report.ts's module doc, "Recursion, and why gate running is
// injectable": this test suite runs under `bunx turbo test`, and a case here
// that let `--write` shell out to the real `check --all --diff-only` would
// couple a unit test of this command's formatting logic to the CLI's own
// build/network-dependent checks.
// These cases exercise ordinary reports, including in a checkout where a
// ready or repair push recorded a live CI deferral for its current head.
const noDeferredRecord = { readRecord: () => null }

function buildReport(options: NonNullable<Parameters<typeof buildLiveReport>[0]>) {
  return buildLiveReport({ testRunCache: memoryTestRunCache(), deferral: noDeferredRecord, ...options })
}

function computeGroupC(body: string, cwd: string | undefined, extraEnv: Record<string, string>, cache: TestRunCache) {
  return computeLiveGroupC(body, cwd, extraEnv, cache, noDeferredRecord)
}

const FIXED_GROUP_A = {
  head: 'a'.repeat(40),
  base: 'b'.repeat(40),
  numstat: '2\t1\tharness/processes/vinaya-strict/tools/pr-report/bin/pr-report.ts'
}

const PASSING_GATES: GateRunResult = {
  outcomes: [
    { name: 'brief-shape', status: 'pass', errors: [] },
    { name: 'doc-coverage', status: 'pass', errors: [] }
  ],
  failed: false
}

const FAILING_GATES: GateRunResult = {
  outcomes: [
    { name: 'brief-shape', status: 'pass', errors: [] },
    {
      name: 'doc-coverage',
      status: 'fail',
      errors: [{ severity: 'error', message: 'C5: apps/cli/src/foo.ts touches a bound doc' }]
    }
  ],
  failed: true
}

describe('buildReport', () => {
  it('emits Group A and Group B as distinguishable, anchor-wrapped sections', async () => {
    // Non-empty body: a `pr-report-density`/`doc-coverage`-shaped pass on an
    // EMPTY body renders `skipped` (O3, see the dedicated describe block
    // below) — this test is about section shape, not that distinction, so it
    // uses a real body like any actual invocation would carry.
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => PASSING_GATES,
      body: 'a real PR body'
    })
    expect(result.block).toStartWith('<!-- VINAYA:EVIDENCE:START -->')
    expect(result.block).toEndWith('<!-- VINAYA:EVIDENCE:END -->')
    expect(result.block).toContain('### Group A — recomputable')
    expect(result.block).toContain('### Group B — attested')
    expect(result.block).toContain(`Head: ${FIXED_GROUP_A.head}`)
    expect(result.block).toContain(FIXED_GROUP_A.numstat)
    expect(result.block).toContain('brief-shape: pass')
    expect(result.block).toContain('doc-coverage: pass')
  })

  it("Group A's command line names the REAL resolved base and head, not a hardcoded origin/main label", async () => {
    const result = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => PASSING_GATES, body: '' })
    expect(result.block).toContain(`git diff ${FIXED_GROUP_A.base}...${FIXED_GROUP_A.head} --numstat`)
    // The old hardcoded label would lie on the `main`/BASE_SHA fallback path — must be gone.
    expect(result.block).not.toContain('$(git merge-base origin/main HEAD)')
  })

  it('every line is transcribed command output — no summary/count/rewrite of the gate result', async () => {
    const result = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => FAILING_GATES, body: '' })
    // The exact error message string survives verbatim, not a paraphrase or count.
    expect(result.block).toContain('C5: apps/cli/src/foo.ts touches a bound doc')
    expect(result.block).not.toMatch(/\d+ (pass|fail)(ed|ing)?\b/i)
  })

  it('gatesFailed is true when any gate outcome is fail/error/timeout', async () => {
    const passing = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => PASSING_GATES, body: '' })
    const failing = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => FAILING_GATES, body: '' })
    expect(passing.gatesFailed).toBe(false)
    expect(failing.gatesFailed).toBe(true)
  })

  it('is byte-identical across two runs at the same inputs, regardless of outcome array order', async () => {
    const shuffled: GateRunResult = { outcomes: [...PASSING_GATES.outcomes].reverse(), failed: false }
    const first = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => PASSING_GATES, body: '' })
    const second = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => shuffled, body: '' })
    expect(first.block).toBe(second.block)
  })

  it('carries no free-text field — every emitted field traces to a group', async () => {
    const result = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => PASSING_GATES, body: '' })
    // Only the three labelled sections and the Head line — no Summary/Notes/etc.
    const headings = [...result.blockInner.matchAll(/^###.*$/gm)].map((m) => m[0])
    expect(headings).toEqual([
      '### Group A — recomputable',
      '### Group B — attested',
      '### Group C — Test Plan commands'
    ])
  })

  it('excludes evidence-fresh from Group B entirely — grading the block this run is about to replace reads as a live red it is not (O6, misread on PR #409)', async () => {
    const staleEvidenceFresh: GateRunResult = {
      outcomes: [
        { name: 'brief-shape', status: 'pass', errors: [] },
        {
          name: 'evidence-fresh',
          status: 'fail',
          errors: [{ severity: 'error', message: 'the VINAYA:EVIDENCE block is malformed' }]
        }
      ],
      failed: true
    }
    const result = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => staleEvidenceFresh, body: '' })
    expect(result.block).not.toContain('evidence-fresh')
    expect(result.gateOutcomes.map((o) => o.name)).not.toContain('evidence-fresh')
  })

  it('a stale evidence-fresh: fail is never counted toward gatesFailed on its own — a genuinely clean run stays clean', async () => {
    const onlyEvidenceFreshFails: GateRunResult = {
      outcomes: [
        { name: 'brief-shape', status: 'pass', errors: [] },
        { name: 'evidence-fresh', status: 'fail', errors: [{ severity: 'error', message: 'stale block' }] }
      ],
      failed: true
    }
    const result = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => onlyEvidenceFreshFails, body: '' })
    expect(result.gatesFailed).toBe(false)
  })

  it('a REAL failure alongside a stale evidence-fresh still fails — exclusion is scoped to evidence-fresh only', async () => {
    const both: GateRunResult = {
      outcomes: [
        {
          name: 'doc-coverage',
          status: 'fail',
          errors: [{ severity: 'error', message: 'C5: apps/cli/src/foo.ts touches a bound doc' }]
        },
        { name: 'evidence-fresh', status: 'fail', errors: [{ severity: 'error', message: 'stale block' }] }
      ],
      failed: true
    }
    const result = await buildReport({ groupA: FIXED_GROUP_A, gateRunner: () => both, body: '' })
    expect(result.gatesFailed).toBe(true)
    expect(result.block).toContain('doc-coverage: fail')
    expect(result.block).not.toContain('evidence-fresh')
  })
})

describe('buildReport — graded body source (O2)', () => {
  it('names the drafted file as the graded source in --write mode', async () => {
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => PASSING_GATES,
      body: 'a real drafted body',
      gradedBodySource: 'write'
    })
    expect(result.block).toContain('Graded body: the drafted body file (`--write`)')
  })

  it('names the live pull-request body as the graded source in --push mode', async () => {
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => PASSING_GATES,
      body: 'a real live body',
      gradedBodySource: 'push'
    })
    expect(result.block).toContain('Graded body: the live pull-request body (`--push`)')
  })
})

describe('buildReport — no-body checks render skipped, never pass (O3)', () => {
  it('a body-reading check that passed on an empty body renders skipped, never pass', async () => {
    const emptyBodyGates: GateRunResult = {
      outcomes: [
        // `pr-report-density` declares `PR_BODY` in its registry env and
        // exits 0 with no error when handed an empty body — the exact shape
        // of PR #481's incident.
        { name: 'pr-report-density', status: 'pass', errors: [] },
        // Doesn't read PR_BODY at all — a real pass, must stay pass.
        { name: 'exec-bits', status: 'pass', errors: [] }
      ],
      failed: false
    }
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => emptyBodyGates,
      body: '',
      gradedBodySource: 'write'
    })
    expect(result.block).toContain('pr-report-density: skipped')
    expect(result.block).not.toContain('pr-report-density: pass')
    expect(result.block).toContain('exec-bits: pass')
    expect(result.gateOutcomes.find((o) => o.name === 'pr-report-density')?.status).toBe('skipped')
  })

  it('a body-reading check that genuinely FAILED on an empty body is left alone — never upgraded to skipped', async () => {
    const emptyBodyGates: GateRunResult = {
      outcomes: [
        {
          name: 'closes-n',
          status: 'fail',
          errors: [{ severity: 'error', message: 'no Closes #N in the PR body' }]
        }
      ],
      failed: true
    }
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => emptyBodyGates,
      body: '',
      gradedBodySource: 'write'
    })
    expect(result.block).toContain('closes-n: fail')
    expect(result.gatesFailed).toBe(true)
  })

  it('a body-reading check is NOT rendered skipped when the graded body is non-empty — a real pass stays pass', async () => {
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => PASSING_GATES,
      body: 'a real drafted body',
      gradedBodySource: 'write'
    })
    expect(result.block).toContain('brief-shape: pass')
    expect(result.block).not.toContain('brief-shape: skipped')
  })
})

describe('prReportCommand — --write forwards PR_BODY/BRANCH to Group B, never PR_NUMBER (O1)', () => {
  class ExitCalled extends Error {
    constructor(public code: number | undefined) {
      super(`process.exit(${code})`)
    }
  }

  async function runCapturingExit(args: string[], testOverrides?: { gateRunner?: GateRunner }): Promise<void> {
    const originalExit = process.exit
    process.exit = ((code?: number) => {
      throw new ExitCalled(code)
    }) as never
    try {
      await prReportCommand(args, testOverrides)
    } catch (err) {
      if (!(err instanceof ExitCalled)) throw err
    } finally {
      process.exit = originalExit
    }
  }

  it("forwards the drafted body file's text and the current branch to Group B the same way --push forwards the live body, and never sets PR_NUMBER", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-write-env-'))
    const originalCwd = process.cwd()
    const originalPrBody = process.env.PR_BODY
    const originalBranch = process.env.BRANCH
    const originalPrNumber = process.env.PR_NUMBER
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
      execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir })
      execFileSync('git', ['checkout', '-q', '-b', 'task/task-run-v1/5'], { cwd: dir })

      const bodyPath = join(dir, 'body.md')
      writeFileSync(bodyPath, 'a real drafted body\n')

      let capturedEnv: { PR_BODY?: string; BRANCH?: string; PR_NUMBER?: string } = {}
      const recordingRunner: GateRunner = () => {
        capturedEnv = {
          PR_BODY: process.env.PR_BODY,
          BRANCH: process.env.BRANCH,
          PR_NUMBER: process.env.PR_NUMBER
        }
        return PASSING_GATES
      }

      delete process.env.PR_NUMBER
      process.chdir(dir)
      await runCapturingExit(['--write', bodyPath], { gateRunner: recordingRunner })

      expect(capturedEnv.PR_BODY).toBe('a real drafted body\n')
      expect(capturedEnv.BRANCH).toBe('task/task-run-v1/5')
      expect(capturedEnv.PR_NUMBER).toBeUndefined()
    } finally {
      process.chdir(originalCwd)
      if (originalPrBody === undefined) delete process.env.PR_BODY
      else process.env.PR_BODY = originalPrBody
      if (originalBranch === undefined) delete process.env.BRANCH
      else process.env.BRANCH = originalBranch
      if (originalPrNumber === undefined) delete process.env.PR_NUMBER
      else process.env.PR_NUMBER = originalPrNumber
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('prReportCommand — a failed report says on standard error what failed', () => {
  /** Runs `--write` on `body` in a scratch repository and returns what it printed and the code it exited with. */
  async function writeReport(body: string, gates: GateRunResult) {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-failures-'))
    const saved = {
      cwd: process.cwd(),
      exit: process.exit,
      stdout: process.stdout.write,
      error: console.error,
      env: { PR_BODY: process.env.PR_BODY, BRANCH: process.env.BRANCH, PR_NUMBER: process.env.PR_NUMBER }
    }
    const printed = { stdout: '', stderr: '', code: undefined as number | undefined, bodyPath: join(dir, 'body.md') }
    const exited = new Error('exited')
    try {
      for (const args of [
        ['init', '-q', '-b', 'main'],
        ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init']
      ])
        execFileSync('git', args, { cwd: dir })
      writeFileSync(printed.bodyPath, body)
      delete process.env.PR_NUMBER
      process.chdir(dir)
      process.exit = ((code?: number) => {
        printed.code = code
        throw exited
      }) as never
      process.stdout.write = ((text: string) => {
        printed.stdout += text
        return true
      }) as never
      console.error = (...parts: unknown[]) => {
        printed.stderr += `${parts.join(' ')}\n`
      }
      await prReportCommand(['--write', printed.bodyPath], { gateRunner: () => gates })
    } catch (err) {
      if (err !== exited) throw err
    } finally {
      process.chdir(saved.cwd)
      process.exit = saved.exit
      process.stdout.write = saved.stdout
      console.error = saved.error
      for (const [key, value] of Object.entries(saved.env)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      rmSync(dir, { recursive: true, force: true })
    }
    return printed
  }

  const testPlan = (command: string) => `## Test plan\n\n\`\`\`\n${command}\n\`\`\`\n`

  it('names a failed check with its messages, leaving standard output and the exit code as they were', async () => {
    const printed = await writeReport('a body\n', FAILING_GATES)
    expect(printed.stderr).toBe('check failed: doc-coverage\n  C5: apps/cli/src/foo.ts touches a bound doc\n')
    expect(printed.stdout).toBe(`Wrote VINAYA:EVIDENCE block to ${printed.bodyPath}\n`)
    expect(printed.code).toBe(1)
  })

  it('names a failed Test Plan command', async () => {
    const printed = await writeReport(testPlan('exit 3'), PASSING_GATES)
    expect(printed.stderr).toBe('Test plan command failed: exit 3\n')
    expect(printed.code).toBe(1)
  })

  it('cuts a long message and a long account', async () => {
    const errors = Array.from({ length: 40 }, () => ({ severity: 'error', message: 'x'.repeat(1000) }))
    const printed = await writeReport('a body\n', { outcomes: [{ name: 'big', status: 'fail', errors }], failed: true })
    expect(printed.stderr.split('\n')[1]).toHaveLength(300)
    expect(printed.stderr.length).toBeLessThanOrEqual(4001)
  })

  it('keeps every later name when the first check has more messages than fit', async () => {
    const errors = Array.from({ length: 40 }, () => ({ severity: 'error', message: 'x'.repeat(1000) }))
    const outcomes = [
      { name: 'big', status: 'fail', errors },
      { name: 'late', status: 'fail', errors: [{ severity: 'error', message: 'the late message' }] }
    ]
    const printed = await writeReport(testPlan('exit 3'), { outcomes, failed: true })
    expect(printed.stderr).toContain('check failed: big\n')
    expect(printed.stderr).toContain('check failed: late\n  the late message\n')
    expect(printed.stderr).toContain('Test plan command failed: exit 3\n')
    expect(printed.stderr.length).toBeLessThanOrEqual(4001)
  })

  it('prints nothing there for a clean report', async () => {
    const printed = await writeReport('a body\n', PASSING_GATES)
    expect(printed.stderr).toBe('')
    expect(printed.code).toBe(0)
  })
})

describe('extractAgentCommandLines / agentCommandText — task 12, #387', () => {
  it('extracts each non-blank line of the first fenced block in the Test Plan section', () => {
    const body = ['## Test Plan', '', '```', 'bun run test → 0 fail', 'bun run typecheck → clean', '```'].join('\n')
    expect(extractAgentCommandLines(body)).toEqual(['bun run test → 0 fail', 'bun run typecheck → clean'])
  })

  it('is empty for the unit-tests-only sentinel', () => {
    expect(extractAgentCommandLines('Test Plan: unit-tests-only')).toEqual([])
  })

  it('is empty when the body has no locatable Test Plan section at all', () => {
    expect(extractAgentCommandLines('## Summary\n\nno test plan here')).toEqual([])
  })

  it('is empty for the pre-#387 checkbox shape — no fenced block to read', () => {
    const body = ['## Test Plan', '', '- [ ] **[agent]** `bun run test` → green.'].join('\n')
    expect(extractAgentCommandLines(body)).toEqual([])
  })

  it('agentCommandText strips the trailing "→ <observable>" half of a line', () => {
    expect(agentCommandText('bun run test → summary line ends "0 fail"')).toBe('bun run test')
  })

  it('agentCommandText returns the whole line unchanged when there is no arrow', () => {
    expect(agentCommandText('bun run test')).toBe('bun run test')
  })
})

describe('runAgentCommand — real subprocess, no network', () => {
  it('captures stdout, a zero exit code, and never times out for a fast command', async () => {
    const result = await runAgentCommand('echo hello')
    expect(result.output).toBe('hello')
    expect(result.exitCode).toBe(0)
    expect(result.timedOut).toBe(false)
  })

  it("captures a non-zero exit code and the command's own output", async () => {
    const result = await runAgentCommand('echo oops >&2; exit 3')
    expect(result.output).toBe('oops')
    expect(result.exitCode).toBe(3)
  })

  it('never forwards GH_TOKEN/GITHUB_TOKEN to a §9 command (Principal ruling, PR open-1 addendum)', async () => {
    const previousGhToken = process.env.GH_TOKEN
    const previousGithubToken = process.env.GITHUB_TOKEN
    process.env.GH_TOKEN = 'secret-gh-token'
    process.env.GITHUB_TOKEN = 'secret-github-token'
    try {
      const result = await runAgentCommand('env')
      expect(result.output).not.toContain('secret-gh-token')
      expect(result.output).not.toContain('secret-github-token')
      expect(result.output).not.toContain('GH_TOKEN')
      expect(result.output).not.toContain('GITHUB_TOKEN')
    } finally {
      if (previousGhToken === undefined) {
        delete process.env.GH_TOKEN
      } else {
        process.env.GH_TOKEN = previousGhToken
      }
      if (previousGithubToken === undefined) {
        delete process.env.GITHUB_TOKEN
      } else {
        process.env.GITHUB_TOKEN = previousGithubToken
      }
    }
  })

  for (const javaHome of ['/invented/jdk 21', undefined]) {
    const title = javaHome === undefined ? 'none when it is not set' : 'the value of the process, unchanged'
    it(`runAgentCommand and agentCommandEnv pass JAVA_HOME on: ${title}, and no forge token`, async () => {
      const saved = { JAVA_HOME: process.env.JAVA_HOME, GH_TOKEN: process.env.GH_TOKEN }
      process.env.GH_TOKEN = 'secret-gh-token'
      if (javaHome === undefined) delete process.env.JAVA_HOME
      else process.env.JAVA_HOME = javaHome
      try {
        const env = agentCommandEnv({ PR_BODY: 'body' })
        const result = await runAgentCommand('echo "java=${JAVA_HOME-<unset>} token=${GH_TOKEN-<unset>}"')
        expect(env.JAVA_HOME).toBe(javaHome)
        expect('JAVA_HOME' in env).toBe(javaHome !== undefined)
        expect(env.GH_TOKEN).toBeUndefined()
        expect(result.output).toBe(`java=${javaHome ?? '<unset>'} token=<unset>`)
      } finally {
        for (const [name, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      }
    })
  }

  // issue-545, O5 — the budget is policy (`report.commandTimeoutMs`), and a
  // command that exceeds it is recorded with the budget it exceeded.
  it('a command that exceeds an explicit timeoutMs is recorded with that exact budget, never a bare "timeout"', async () => {
    const result = await runAgentCommand('sleep 5', 50)
    expect(result.timedOut).toBe(true)
    expect(result.exitCode).toBeNull()
    expect(result.output).toBe('timeout (budget 50ms)')
  })
})

describe('resolveCommandTimeoutMs (issue-545, O5)', () => {
  it('defaults to DEFAULT_COMMAND_TIMEOUT_MS (900000) with no vinaya.config.json report key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-timeout-default-'))
    const cwd = process.cwd()
    process.chdir(dir)
    try {
      expect(resolveCommandTimeoutMs()).toBe(DEFAULT_COMMAND_TIMEOUT_MS)
    } finally {
      process.chdir(cwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads report.commandTimeoutMs from vinaya.config.json when set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-timeout-config-'))
    writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ report: { commandTimeoutMs: 1_800_000 } }))
    const cwd = process.cwd()
    process.chdir(dir)
    try {
      expect(resolveCommandTimeoutMs()).toBe(1_800_000)
    } finally {
      process.chdir(cwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a report written outside a run keeps the team’s time with a personal file present', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-timeout-personal-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ report: { commandTimeoutMs: 50 } }))
    writeFileSync(join(dir, 'vinaya.config.local.json'), JSON.stringify({ report: { commandTimeoutMs: 600_000 } }))
    const saved = { VINAYA_ROLE: process.env.VINAYA_ROLE, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS }
    delete process.env.VINAYA_ROLE
    delete process.env.GITHUB_ACTIONS
    const cwd = process.cwd()
    process.chdir(dir)
    try {
      expect(resolveCommandTimeoutMs()).toBe(50)
      expect((await runAgentCommand('sleep 5')).output).toBe('timeout (budget 50ms)')
    } finally {
      process.chdir(cwd)
      for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runAgentCommand with no explicit timeoutMs picks up the config-resolved budget', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-timeout-wired-'))
    writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ report: { commandTimeoutMs: 50 } }))
    const cwd = process.cwd()
    process.chdir(dir)
    try {
      const result = await runAgentCommand('sleep 5')
      expect(result.timedOut).toBe(true)
      expect(result.output).toBe('timeout (budget 50ms)')
    } finally {
      process.chdir(cwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('groupCFailed', () => {
  it('false when every command exited 0', () => {
    expect(
      groupCFailed({ commands: [{ command: 'x', output: '', exitCode: 0, timedOut: false, overflowed: false }] })
    ).toBe(false)
  })

  it('true when any command exited non-zero', () => {
    expect(
      groupCFailed({ commands: [{ command: 'x', output: '', exitCode: 1, timedOut: false, overflowed: false }] })
    ).toBe(true)
  })

  it('true when any command timed out', () => {
    expect(
      groupCFailed({
        commands: [{ command: 'x', output: 'timeout', exitCode: null, timedOut: true, overflowed: false }]
      })
    ).toBe(true)
  })

  it('true when any command overflowed its output budget (O4, Issue #707)', () => {
    expect(
      groupCFailed({
        commands: [{ command: 'x', output: 'output overflow', exitCode: null, timedOut: false, overflowed: true }]
      })
    ).toBe(true)
  })

  it('false for zero commands', () => {
    expect(groupCFailed({ commands: [] })).toBe(false)
  })
})

describe('computeGroupC — extracts and runs, end to end', () => {
  it('runs every command in the fenced list and records its real output', async () => {
    const body = ['## Test Plan', '', '```', 'echo one → one', 'echo two → two', '```'].join('\n')
    const groupC = await computeGroupC(body, undefined, {}, memoryTestRunCache())
    expect(groupC.commands).toHaveLength(2)
    expect(groupC.commands[0]).toEqual({
      command: 'echo one',
      output: 'one',
      exitCode: 0,
      timedOut: false,
      overflowed: false
    })
    expect(groupC.commands[1]).toEqual({
      command: 'echo two',
      output: 'two',
      exitCode: 0,
      timedOut: false,
      overflowed: false
    })
  })

  it('is the empty commands list for a body with no Test Plan command list', async () => {
    expect(await computeGroupC('Test Plan: unit-tests-only', undefined, {}, memoryTestRunCache())).toEqual({
      commands: []
    })
  })

  // A `[agent]` command that itself reads `PR_BODY` (any `vinaya check`
  // invocation, e.g. `closes-n`) must see the graded body here: were
  // `runAgentCommand`'s own env not to carry it, the command would always
  // see an empty body, and Group C's own evidence could never demonstrate a
  // Test Plan's "→ exits 0" claim for such a command, no matter when it ran.
  it('threads the graded body through as PR_BODY, so a command that reads it sees the SAME text Group C extracted its own command list from', async () => {
    const body = ['## Test Plan', '', '```', 'echo "body was: $PR_BODY"', '```'].join('\n')
    const groupC = await computeGroupC(body, undefined, {}, memoryTestRunCache())
    expect(groupC.commands[0]?.output).toBe(`body was: ${body}`)
  })

  it('threads PR_NUMBER/BRANCH through when the caller supplies them, never on its own', async () => {
    const body = ['## Test Plan', '', '```', 'echo "pr=$PR_NUMBER branch=$BRANCH"', '```'].join('\n')
    const withoutExtras = await computeGroupC(body, undefined, {}, memoryTestRunCache())
    expect(withoutExtras.commands[0]?.output).toBe('pr= branch=')
    const withExtras = await computeGroupC(
      body,
      undefined,
      { PR_NUMBER: '623', BRANCH: 'task/worker-isolation-v1/3' },
      memoryTestRunCache()
    )
    expect(withExtras.commands[0]?.output).toBe('pr=623 branch=task/worker-isolation-v1/3')
  })
})

/** An in-memory `TestRunCache` for a test — no disk, no shared state with another test or the real machine's runtime directory. */
function memoryTestRunCache(): TestRunCache {
  const store = new Map<string, TestRunCacheRecord>()
  return {
    get: (key) => store.get(key),
    set: (key, record) => store.set(key, record)
  }
}

function initTestGitRepo(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  writeFileSync(join(dir, 'README.md'), 'hello\n')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
}

// Issue #707, O3 — a Test-plan command that already ran green against the
// exact head and working tree is reused, never run again, and the evidence
// names the run it reused. `counterFile` (appended to by the command itself)
// is the ground truth for "did this actually re-run", independent of
// whatever `runAgentCommand` reports about itself.
describe('runAgentCommand / computeGroupC — test-run reuse (O3, Issue #707)', () => {
  it('a second run of the identical command against the identical head and working tree reuses the first — the command itself never runs twice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-reuse-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    // Outside `dir` on purpose: the command's OWN write must never itself
    // become an untracked file the working-tree hash picks up, or every
    // "same tree" run would look different from the last.
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-reuse-counter-')), 'counter.txt')
    const command = `echo -n x >> ${counterFile}`

    const first = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(first.reusedFrom).toBeUndefined()
    expect(first.exitCode).toBe(0)
    expect(readFileSync(counterFile, 'utf8')).toBe('x')

    const second = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(second.reusedFrom).toBeDefined()
    expect(second.reusedFrom).toContain('pr-report')
    expect(second.exitCode).toBe(0)
    expect(second.timedOut).toBe(false)
    expect(second.overflowed).toBe(false)
    // The counter file still holds exactly one `x` — the command itself was
    // never spawned a second time.
    expect(readFileSync(counterFile, 'utf8')).toBe('x')
  })

  it('a working-tree change invalidates reuse — the command runs again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-reuse-tree-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-reuse-tree-counter-')), 'counter.txt')
    const command = `echo -n x >> ${counterFile}`

    await runAgentCommand(command, undefined, dir, {}, cache)
    expect(readFileSync(counterFile, 'utf8')).toBe('x')

    // A real, uncommitted change to the working tree — the same head, a
    // different tree.
    writeFileSync(join(dir, 'README.md'), 'hello, changed\n')

    const afterChange = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(afterChange.reusedFrom).toBeUndefined()
    expect(readFileSync(counterFile, 'utf8')).toBe('xx')
  })

  it('a failing command is never cached — reruns every time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-reuse-fail-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-reuse-fail-counter-')), 'counter.txt')
    const command = `echo -n x >> ${counterFile}; exit 1`

    const first = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(first.exitCode).toBe(1)
    expect(first.reusedFrom).toBeUndefined()

    const second = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(second.exitCode).toBe(1)
    expect(second.reusedFrom).toBeUndefined()
    // Ran twice — a failing result is never a green run worth reusing.
    expect(readFileSync(counterFile, 'utf8')).toBe('xx')
  })

  it('computeGroupC threads the cache through every command in the list, and a second call on the same head/tree finishes without re-running any of them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-reuse-groupc-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-reuse-groupc-counter-')), 'counter.txt')
    const body = ['## Test Plan', '', '```', `echo -n a >> ${counterFile}`, `echo -n b >> ${counterFile}`, '```'].join(
      '\n'
    )

    const first = await computeGroupC(body, dir, {}, cache)
    expect(first.commands.every((c) => c.reusedFrom === undefined)).toBe(true)
    expect(readFileSync(counterFile, 'utf8')).toBe('ab')

    const second = await computeGroupC(body, dir, {}, cache)
    expect(second.commands.every((c) => c.reusedFrom !== undefined)).toBe(true)
    // Reused, not re-run: neither command appended to the counter a second time. The counter is the proof, not a
    // wall-clock bound, which a busy host running several test files at once can exceed.
    expect(readFileSync(counterFile, 'utf8')).toBe('ab')
  })

  it('renderGroupC names the run a reused command reused, right below its own fence', () => {
    const rendered = renderGroupC({
      commands: [
        {
          command: 'bun test x.test.ts',
          output: '1 pass, 0 fail',
          exitCode: 0,
          timedOut: false,
          overflowed: false,
          reusedFrom: 'a green run recorded 2026-09-24T00:00:00.000Z (pr-report)'
        }
      ]
    })
    expect(rendered).toContain('1 pass, 0 fail')
    expect(rendered).toContain('Reused from a green run recorded 2026-09-24T00:00:00.000Z (pr-report) — not re-run.')
  })
})

describe("bunTestFileArgs — parsing a Test-plan command's own file arguments (O1, Issue #715)", () => {
  it('extracts the file arguments of a bare `bun test <files>` command', () => {
    expect(bunTestFileArgs('bun test a.test.ts b.test.ts')).toEqual(['a.test.ts', 'b.test.ts'])
  })

  it("drops flags and the `--` separator, matching the pre-push hook's own recorded command shape", () => {
    expect(bunTestFileArgs('bun test --timeout=30000 -- /abs/a.test.ts /abs/b.test.ts')).toEqual([
      '/abs/a.test.ts',
      '/abs/b.test.ts'
    ])
  })

  it('returns null for a command that is not a `bun test` invocation at all', () => {
    expect(bunTestFileArgs('bun apps/cli/src/index.ts check --all')).toBeNull()
    expect(bunTestFileArgs('echo hi')).toBeNull()
  })

  it('returns null for `bun test` with no file arguments — nothing for per-file reuse to match against', () => {
    expect(bunTestFileArgs('bun test --timeout=30000')).toBeNull()
  })
})

// Issue #715, O1 — `pr report` reused a pre-push result only when a
// Test-plan command's text matched the recorded run VERBATIM. A Test-plan
// `bun test <files>` command naming a subset of a recorded green run's own
// files never reused it, even though every file it named had already run
// green at this exact head/tree. These tests hold the fix: reuse keyed on
// head/tree/machine plus the requested FILE SET, never the command text.
describe('runAgentCommand — per-file reuse of a recorded green run (O1, Issue #715)', () => {
  /** A fake `bun` on `PATH` that appends one byte to `counterFile` and exits 0 — proves whether a command actually ran, without paying for a real `bun test` subprocess or depending on real test files existing. */
  function fakeBunBinDir(counterFile: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-fake-bun-'))
    const script = join(dir, 'bun')
    writeFileSync(script, `#!/bin/sh\nprintf r >> ${counterFile}\necho "0 pass, 0 fail"\n`)
    chmodSync(script, 0o755)
    return dir
  }

  it("a Test-plan command naming a subset of a recorded run's files reuses it — nothing re-runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-perfile-subset-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const files = Array.from({ length: 12 }, (_, i) => join(dir, `f${i}.test.ts`))
    const recordedCommand = `bun test --timeout=30000 -- ${files.join(' ')}`
    const recorded = await recordGreenTestRun(recordedCommand, '12 pass, 0 fail', dir, 'pre-push', cache)
    expect(recorded).toBe(true)

    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-perfile-subset-counter-')), 'counter.txt')
    const subsetCommand = `bun test ${files[0]} ${files[1]}`
    const result = await runAgentCommand(
      subsetCommand,
      undefined,
      dir,
      { PATH: `${fakeBunBinDir(counterFile)}:${process.env.PATH}` },
      cache
    )

    expect(result.reusedFrom).toBeDefined()
    expect(result.reusedFrom).toContain('pre-push')
    expect(result.reusedFrom).toContain('covering 12 file(s)')
    expect(result.exitCode).toBe(0)
    expect(result.output).toBe('12 pass, 0 fail')
    // The fake `bun` never ran — the counter file was never created.
    expect(() => readFileSync(counterFile, 'utf8')).toThrow()
  })

  it('refuses reuse when a named file was not in the recorded run — it actually runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-perfile-refuse-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const covered = [join(dir, 'covered-0.test.ts'), join(dir, 'covered-1.test.ts')]
    const recordedCommand = `bun test --timeout=30000 -- ${covered.join(' ')}`
    await recordGreenTestRun(recordedCommand, '2 pass, 0 fail', dir, 'pre-push', cache)

    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-perfile-refuse-counter-')), 'counter.txt')
    const notCovered = join(dir, 'not-covered.test.ts')
    const command = `bun test ${covered[0]} ${notCovered}`
    const result = await runAgentCommand(
      command,
      undefined,
      dir,
      { PATH: `${fakeBunBinDir(counterFile)}:${process.env.PATH}` },
      cache
    )

    expect(result.reusedFrom).toBeUndefined()
    // The fake `bun` DID run — proving this was a real execution, not a
    // silent skip that merely failed to report itself as reused.
    expect(readFileSync(counterFile, 'utf8')).toBe('r')
  })

  it('a repo-relative Test-plan file argument matches an absolute-path recorded run for the same file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-perfile-relative-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const absoluteFile = join(dir, 'nested', 'a.test.ts')
    const recordedCommand = `bun test --timeout=30000 -- ${absoluteFile}`
    await recordGreenTestRun(recordedCommand, '1 pass, 0 fail', dir, 'pre-push', cache)

    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-perfile-relative-counter-')), 'counter.txt')
    const relativeCommand = 'bun test nested/a.test.ts'
    const result = await runAgentCommand(
      relativeCommand,
      undefined,
      dir,
      { PATH: `${fakeBunBinDir(counterFile)}:${process.env.PATH}` },
      cache
    )

    expect(result.reusedFrom).toContain('pre-push')
    expect(() => readFileSync(counterFile, 'utf8')).toThrow()
  })

  it('a working-tree change invalidates per-file reuse exactly as it does exact-command reuse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-perfile-tree-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const files = [join(dir, 'a.test.ts'), join(dir, 'b.test.ts')]
    await recordGreenTestRun(`bun test --timeout=30000 -- ${files.join(' ')}`, '2 pass, 0 fail', dir, 'pre-push', cache)

    writeFileSync(join(dir, 'README.md'), 'hello, changed\n')

    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-perfile-tree-counter-')), 'counter.txt')
    const result = await runAgentCommand(
      `bun test ${files[0]}`,
      undefined,
      dir,
      { PATH: `${fakeBunBinDir(counterFile)}:${process.env.PATH}` },
      cache
    )
    expect(result.reusedFrom).toBeUndefined()
    expect(readFileSync(counterFile, 'utf8')).toBe('r')
  })

  it('recordGreenTestRun also writes the per-file coverage record `testRunStateKey` addresses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-perfile-staterecord-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const file = join(dir, 'a.test.ts')
    await recordGreenTestRun(`bun test ${file}`, '1 pass, 0 fail', dir, 'pre-push', cache)

    const stateKey = await testRunStateKey(dir)
    expect(stateKey).not.toBeNull()
    const coverage = cache.get(`files:${stateKey}`)
    expect(coverage?.files).toEqual([file])
    expect(coverage?.source).toBe('pre-push')
  })

  // Writing a green run's own coverage record must never `cache.set` a
  // brand-new record that discards whatever an EARLIER run at the identical
  // head/tree had already proven — or a second, narrower `bun test <files>`
  // command run moments later inside the SAME `pr report` invocation would
  // silently erase the first command's own coverage, forcing a real re-run
  // for a file that had already run green seconds earlier. Two non-overlapping commands
  // both stay reusable, and a third command asking for the FIRST command's
  // own file still reuses it — never re-runs it just because a second,
  // unrelated command wrote to the same state key in between.
  it("a second, non-overlapping bun-test command at the same state never discards the first command's own coverage", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-perfile-union-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-perfile-union-counter-')), 'counter.txt')
    const fakeBunDir = fakeBunBinDir(counterFile)
    const extraEnv = { PATH: `${fakeBunDir}:${process.env.PATH}` }
    const fileA = join(dir, 'a.test.ts')
    const fileB = join(dir, 'b.test.ts')
    const fileC = join(dir, 'c.test.ts')

    // Command 1: files A and B — a real run (cache miss), recorded.
    const first = await runAgentCommand(`bun test ${fileA} ${fileB}`, undefined, dir, extraEnv, cache)
    expect(first.reusedFrom).toBeUndefined()
    expect(readFileSync(counterFile, 'utf8')).toBe('r')

    // Command 2: file C alone — does not overlap A/B at all, so it is also
    // a real run (cache miss). Before the fix, writing THIS run's coverage
    // record overwrote command 1's, leaving only C recorded.
    const second = await runAgentCommand(`bun test ${fileC}`, undefined, dir, extraEnv, cache)
    expect(second.reusedFrom).toBeUndefined()
    expect(readFileSync(counterFile, 'utf8')).toBe('rr')

    // Command 3: file A alone — already proven green by command 1. Must
    // reuse command 1's own run, never re-run just because command 2 wrote
    // a second, unrelated coverage entry at the same state key in between.
    const third = await runAgentCommand(`bun test ${fileA}`, undefined, dir, extraEnv, cache)
    expect(third.reusedFrom).toBeDefined()
    expect(third.exitCode).toBe(0)
    // Still exactly two real executions — command 3 never ran the fake bun.
    expect(readFileSync(counterFile, 'utf8')).toBe('rr')
  })
})

// Issue #715, O3 — the body `pr report --write` produces must pass every
// PR-body check `pr create` runs, the first time. The stale template this
// body starts from carried a checkbox `[agent]` Test Plan item — a shape
// `brief-validation no agent boxes` refuses outright (Principal ruling,
// 2026-09-03) — so a freshly-drafted, freshly-written body was refused on
// the very first `pr create --validate-only`. These tests hold the fix: a
// body written from the corrected template's shape passes clean.
describe('pr report --write then pr create --validate-only — the written body passes every check the first time (O3, Issue #715)', () => {
  // The Issue the fixture body closes is read for the summary the body is graded with.
  const forge = linkedIssueGh()
  const saved = { PATH: process.env.PATH, GH_REPO: process.env.GH_REPO }
  beforeAll(() => Object.assign(process.env, forge.env))
  afterAll(() => {
    process.env.PATH = saved.PATH
    if (saved.GH_REPO === undefined) delete process.env.GH_REPO
    else process.env.GH_REPO = saved.GH_REPO
    forge.cleanup()
  })

  class ExitCalled extends Error {
    constructor(public code: number | undefined) {
      super(`process.exit(${code})`)
    }
  }

  async function writeCapturingExit(args: string[], testOverrides?: { gateRunner?: GateRunner }): Promise<void> {
    const originalExit = process.exit
    process.exit = ((code?: number) => {
      throw new ExitCalled(code)
    }) as never
    try {
      await prReportCommand(args, testOverrides)
    } catch (err) {
      if (!(err instanceof ExitCalled)) throw err
    } finally {
      process.exit = originalExit
    }
  }

  // Brief-shaped (>= 2 of Technical surface map / Documentation-update list
  // / Stop conditions / Autonomy) so `checkBriefSections` — and its
  // `checkNoAgentBoxes`/`checkPrincipalPlaceholder` rules — actually run
  // against this body directly, exactly as they would for a standalone
  // (non-tranche) task whose brief rides in the PR body itself, rather than
  // short-circuiting on the "not brief-shaped, nothing to grade" bypass.
  const DRAFT_BODY = [
    '<!-- VINAYA:CLOSES:START -->',
    'Closes #715',
    '<!-- VINAYA:CLOSES:END -->',
    '',
    '**For:** `Sonnet` (coding-agent CLI, dispatched locally)',
    '<!-- VINAYA:PROJECT:START -->',
    '**Project:** cli',
    '<!-- VINAYA:PROJECT:END -->',
    '',
    '## Decisions',
    '',
    '- No open choices.',
    '',
    '## Pre-flight',
    '',
    '```',
    'git worktree add .worktrees/task/o3-fixture -b task/o3-fixture origin/main',
    '```',
    '',
    '## Test plan',
    '',
    '<!-- VINAYA:TEST-PLAN:START -->',
    '```',
    'echo fixture-command → passes',
    '```',
    '<!-- VINAYA:TEST-PLAN:END -->',
    '',
    '## Technical surface map',
    '',
    '- apps/cli/src/lib/fixture.ts',
    '',
    '## Documentation-update list',
    '',
    '- none',
    '',
    '## Evidence',
    '',
    '<!-- VINAYA:EVIDENCE:START -->',
    '[run the report writer to populate — do not type this block by hand]',
    '<!-- VINAYA:EVIDENCE:END -->',
    '',
    '## Stop conditions',
    '',
    '- Any pre-flight failure halts the task.',
    '',
    '## Autonomy',
    '',
    'Do not stop to ask clarifying questions; choose the most reasonable option and record it.',
    '',
    '## Scope',
    '',
    'Fixture body for a fixture task.',
    '',
    '<!-- VINAYA:TIER:START -->',
    '**Tier:** 1',
    '<!-- VINAYA:TIER:END -->',
    ''
  ].join('\n')

  it('a freshly written canonical body (correct template shape, [principal] item omitted for a fixture task with no principal-runnable surface) exits 0 on --validate-only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-o3-fixture-'))
    initTestGitRepo(dir)
    const bodyPath = join(dir, 'body.md')
    writeFileSync(bodyPath, DRAFT_BODY)

    const originalCwd = process.cwd()
    process.chdir(dir)
    try {
      await writeCapturingExit(['--write', bodyPath], { gateRunner: () => ({ outcomes: [], failed: false }) })
    } finally {
      process.chdir(originalCwd)
    }

    const written = readFileSync(bodyPath, 'utf8')
    expect(written).toContain('VINAYA:EVIDENCE:START')
    // The one shape the pre-fix template shipped by default and this fix
    // removes — a body this command wrote must never carry it.
    expect(written).not.toMatch(/^-\s*\[[ xX]\]\s*\*{2}\[agent\]\*{2}/im)

    const result = runCli(
      ['pr', 'create', '--body-file', bodyPath, '--title', 'Fix: o3 fixture', '--validate-only'],
      dir
    )
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('the checkbox shape the stale template shipped is refused by pr create — the regression this fix closes', () => {
    const checkboxBody = DRAFT_BODY.replace(
      '```\necho fixture-command → passes\n```',
      '- [ ] **[agent]** run the fixture command'
    )
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-o3-regression-'))
    const bodyPath = join(dir, 'body.md')
    writeFileSync(bodyPath, checkboxBody)

    const result = runCli(
      ['pr', 'create', '--body-file', bodyPath, '--title', 'Fix: o3 regression', '--validate-only'],
      dir
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('no agent boxes')
  })
})

// A test run is reused "in the pre-push hook or an earlier pr report", so
// something must write a `source: 'pre-push'` record.
// `recordGreenTestRun` is what the hook's own `pre-push-cache-test-run.ts`
// calls; these tests prove the write it makes is the SAME cache a later
// `computeGroupC` reads from — the hook-then-report sequence is reachable.
describe('recordGreenTestRun — the pre-push hook half of O3 reuse (round-2 review, BLOCKER)', () => {
  it('a run recorded with source "pre-push" is reused by a later computeGroupC, named as such', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-prepush-reuse-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()

    const recorded = await recordGreenTestRun('bun test x.test.ts', '3 pass, 0 fail', dir, 'pre-push', cache)
    expect(recorded).toBe(true)

    const body = ['## Test Plan', '', '```', 'bun test x.test.ts', '```'].join('\n')
    const groupC = await computeGroupC(body, dir, {}, cache)
    expect(groupC.commands[0]?.output).toBe('3 pass, 0 fail')
    expect(groupC.commands[0]?.reusedFrom).toContain('pre-push')
  })

  it('returns false and records nothing when the working tree cannot be resolved (no git repo at all)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-prepush-nogit-'))
    const cache = memoryTestRunCache()
    const recorded = await recordGreenTestRun('echo hi', 'hi', dir, 'pre-push', cache)
    expect(recorded).toBe(false)
  })

  it("defaultTestRunCache() with no args is a real, usable cache (the pre-push script's own default before a PR exists)", () => {
    const cache = defaultTestRunCache()
    expect(typeof cache.get).toBe('function')
    expect(typeof cache.set).toBe('function')
  })

  it('the real generated hook script (pre-push-cache-test-run.ts), spawned as a subprocess, writes a record a later computeGroupC reuses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-prepush-script-'))
    initTestGitRepo(dir)
    const runtimeDir = mkdtempSync(join(tmpdir(), 'pr-report-prepush-script-runtime-'))
    const logFile = join(dir, 'captured-output.txt')
    writeFileSync(logFile, '2 pass, 0 fail\n')
    const scriptPath = join(
      CLI_ROOT,
      '../../harness/processes/vinaya-strict/tools/pr-report/pre-push-cache-test-run.ts'
    )

    await spawnBudgetedAsync(
      ['bun', scriptPath, 'bun test y.test.ts', logFile],
      { cwd: dir, env: { ...stripVinayaEnv(), VINAYA_RUNTIME_DIR: runtimeDir } },
      undefined,
      'pre-push-cache-test-run.ts'
    )

    const cachePath = join(runtimeDir, 'tasks-execution', 'unscoped', 'output', 'test-run-cache.json')
    const cacheContents = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, { source: string }>
    const records = Object.values(cacheContents)
    // Two records for one green run: the exact-command record this describe
    // block's other tests already exercise, plus the per-file coverage
    // record `${FILE_COVERAGE_PREFIX}${stateKey}` addresses (O1, Issue #715)
    // — `bun test y.test.ts` parses as a file-shaped command, so
    // `recordGreenTestRun` writes both.
    expect(records).toHaveLength(2)
    expect(records.every((r) => r.source === 'pre-push')).toBe(true)
  })
})

// `defaultTestRunCache` never scopes its file by `PR_NUMBER`: the pre-push
// hook's own writer never sets one (it runs at push time, often before a PR
// exists), so a PR-scoped file would leave the hook writing the unscoped
// file while `pr report --push` on a real open PR set `PR_NUMBER` and
// read/wrote a DIFFERENT, PR-scoped file. One shared, always-unscoped file
// serves every caller.
describe('defaultTestRunCache — one shared file regardless of PR_NUMBER (round-3 security review, MEDIUM)', () => {
  it('a run the pre-push hook recorded is reused by buildReport even when PR_NUMBER is set, the real `pr report --push` shape', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-scope-consistency-'))
    initTestGitRepo(dir)
    const runtimeDir = mkdtempSync(join(tmpdir(), 'pr-report-scope-consistency-runtime-'))
    // A real subprocess, not an in-process `VINAYA_RUNTIME_DIR` mutation:
    // `runtimeDirForThisRepo()` memoizes per process, so a fresh child is
    // what actually gets a clean, isolated resolution — the same discipline
    // the spawn test above already uses, and it costs this file no direct
    // import of `run-paths.ts` (which would itself become a NEW depth-one
    // edge into O1's own log-sink/config/run-paths reference change set).
    const script = join(dir, 'scope-consistency.ts')
    const engine = join(
      CLI_ROOT,
      '..',
      '..',
      'harness',
      'processes',
      'vinaya-strict',
      'tools',
      'pr-report',
      'pr-report-engine.ts'
    )
    writeFileSync(
      script,
      `import { buildReport, recordGreenTestRun } from ${JSON.stringify(engine)}
      const command = 'echo hi'
      const recorded = await recordGreenTestRun(command, 'hi', ${JSON.stringify(dir)}, 'pre-push')
      if (!recorded) throw new Error('recordGreenTestRun returned false')
      const fence = String.fromCharCode(96).repeat(3)
      const body = ['## Test Plan', '', fence, command, fence].join('\\n')
      const result = await buildReport({
        groupA: { head: 'a'.repeat(40), base: 'b'.repeat(40), numstat: '' },
        gateRunner: () => ({ outcomes: [], failed: false }),
        body,
        cwd: ${JSON.stringify(dir)},
        envOverlay: { PR_NUMBER: '999' }
      })
      console.log(result.block)`
    )
    const out = await spawnBudgetedAsync(
      ['bun', script],
      { cwd: dir, env: { ...stripVinayaEnv(), VINAYA_RUNTIME_DIR: runtimeDir } },
      undefined,
      'scope-consistency.ts'
    )
    expect(out.stdout).toContain('Reused from a green run recorded')
    expect(out.stdout).toContain('(pre-push)')
  })
})

// Git's default `--porcelain` output QUOTES
// any path with a space, a quote, or a non-ASCII byte (`"a file.txt"`,
// escapes and all); reading that quoted text straight off `git status` and
// joining it onto the working directory always misses the real file, so
// such a path would fall back to the constant `'MISSING'` hash contribution
// and a content-only edit to it would never invalidate a cached result. `-z`
// disables the quoting and NUL-terminates each record instead.
describe('testRunCacheKey — a quoted/escaped path from git status still invalidates reuse (round-3 security review, LOW)', () => {
  it('editing the content of an untracked file whose name contains a space invalidates reuse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-quoted-path-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-quoted-path-counter-')), 'counter.txt')
    const command = `echo -n x >> ${counterFile}`
    const spacedPath = join(dir, 'a file with spaces.txt')
    writeFileSync(spacedPath, 'v1\n')

    await runAgentCommand(command, undefined, dir, {}, cache)
    expect(readFileSync(counterFile, 'utf8')).toBe('x')

    writeFileSync(spacedPath, 'v2\n')

    const afterEdit = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(afterEdit.reusedFrom).toBeUndefined()
    expect(readFileSync(counterFile, 'utf8')).toBe('xx')
  })
})

// A co-tenant on a shared, writable
// `runtimeDir` who cannot touch this process's own hardened directories can
// still pre-plant a SYMLINK at the cache's exact leaf path. A plain
// `writeFileSync` there follows it and overwrites whatever it points at
// (the write half); a plain `readFileSync` follows it and silently trusts
// whatever JSON sits there as a real cached run (the read half). Neither
// test below uses a shared `runtimeDir` — `fileBackedTestRunCache` is
// exercised directly, pointed at an isolated temp path, so the planted
// symlink is unambiguously this test's own doing and nothing else's.
describe('fileBackedTestRunCache — a pre-planted symlink at the cache path is refused, never followed (round-4 security review, HIGH/MEDIUM)', () => {
  it('set() never writes through a symlink at the cache path — the real target is untouched', () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'pr-report-cache-symlink-write-runtime-'))
    const cachePath = join(runtimeDir, 'test-run-cache.json')
    const victimPath = join(mkdtempSync(join(tmpdir(), 'pr-report-cache-symlink-write-victim-')), 'victim.json')
    writeFileSync(victimPath, "not a cache file — a co-tenant's own real data\n")
    symlinkSync(victimPath, cachePath)

    const cache = fileBackedTestRunCache(cachePath, runtimeDir)
    cache.set('some-key', {
      output: 'hi',
      exitCode: 0,
      timedOut: false,
      overflowed: false,
      recordedAt: '2026-09-24T00:00:00.000Z',
      source: 'pre-push'
    })

    // The victim file, reached through the (now former) symlink target,
    // must read back byte-identical to what it held before `set()` ran.
    expect(readFileSync(victimPath, 'utf8')).toBe("not a cache file — a co-tenant's own real data\n")
    // `rename` replaced the symlink itself with a real file at the cache
    // path — the write landed where it was supposed to, just not THROUGH
    // the planted link.
    expect(lstatSync(cachePath).isSymbolicLink()).toBe(false)
    expect(cache.get('some-key')?.output).toBe('hi')
  })

  it('get() never reads through a symlink at the cache path — an attacker-controlled file is never trusted', () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'pr-report-cache-symlink-read-runtime-'))
    const cachePath = join(runtimeDir, 'test-run-cache.json')
    const attackerPath = join(mkdtempSync(join(tmpdir(), 'pr-report-cache-symlink-read-attacker-')), 'attacker.json')
    // A forged record for a key the victim might plausibly look up —
    // exactly the shape a real, honest cache entry would have.
    writeFileSync(
      attackerPath,
      JSON.stringify({
        'some-key': {
          output: 'FORGED — this command never ran',
          exitCode: 0,
          timedOut: false,
          overflowed: false,
          recordedAt: '2026-01-01T00:00:00.000Z',
          source: 'pre-push'
        }
      })
    )
    symlinkSync(attackerPath, cachePath)

    const cache = fileBackedTestRunCache(cachePath, runtimeDir)
    expect(cache.get('some-key')).toBeUndefined()
  })
})

// Hashing a file's own name directly against its own content with no
// delimiter between them (`hash.update(f)` immediately followed by
// `hash.update(content)`), or joining the outer fields
// (hostname/head/status/diff/command) by a bare literal space that can
// itself occur inside any of those free-form values, would let two
// GENUINELY DIFFERENT working-tree states
// concatenate to the IDENTICAL byte stream and hash identically — exactly
// this test's own scenario: an untracked file named `foo` holding `barX`
// versus one named `foobar` holding `X`. So every field is hashed
// as a fixed-width length prefix followed by its bytes (`hashField`), which
// cannot be reinterpreted as spanning a different split between fields.
describe('testRunCacheKey — a filename/content boundary shift never collides with a different working tree (round-5 security review, HIGH)', () => {
  it('two untracked files named "a" and "b", with content shifted across their own name/content boundary, hash differently (same repo, same head, same command, same file NAMES — so git status\'s own listing is byte-identical between the two states too, isolating the per-file loop itself)', async () => {
    // Both states keep the SAME two files present (`a`, `b`) — only their
    // CONTENT differs — so `git status`'s own text is identical between
    // them and cannot be what tells the two states apart; only the per-file
    // loop's own name/content concatenation can. Verified by hand against
    // the PRE-fix scheme (`' ' + f + content` per file, no delimiter
    // between a name and its own content): state A's bytes — " a" + "X" +
    // " b" + "Y bZ" — and state B's — " a" + "X bY" + " b" + "Z" — are both
    // literally " aX bY bZ", byte for byte; the SAME " b" bytes read as
    // either the tail of `a`'s own content or the start of `b`'s own
    // leading marker.
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-key-boundary-'))
    initTestGitRepo(dir)
    writeFileSync(join(dir, 'a'), 'X')
    writeFileSync(join(dir, 'b'), 'Y bZ')

    const keyA = await testRunCacheKey('echo hi', dir)
    expect(keyA).not.toBeNull()

    writeFileSync(join(dir, 'a'), 'X bY')
    writeFileSync(join(dir, 'b'), 'Z')

    const keyB = await testRunCacheKey('echo hi', dir)
    expect(keyB).not.toBeNull()
    expect(keyA).not.toBe(keyB)
  })
})

// Collapsing ANY git failure (a lock, a missing binary, a broken worktree)
// to `''` would make it indistinguishable from a real empty answer, so two
// DIFFERENT unresolvable working trees running the identical command could
// collide on the same cache key and one's cached output would be presented
// as evidence for the other's run. So any git failure makes the whole key
// resolution `null`, which every caller
// treats as "no caching this call" — never a key, so never a collision.
describe('testRunCacheKey — a git failure disables caching, never fabricates a colliding key (round-2 security review, HIGH)', () => {
  it('two different non-git directories running the identical command never share a cached result', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'pr-report-nogit-a-'))
    const dirB = mkdtempSync(join(tmpdir(), 'pr-report-nogit-b-'))
    const cache = memoryTestRunCache()
    const counterA = join(mkdtempSync(join(tmpdir(), 'pr-report-nogit-counter-a-')), 'counter.txt')
    const counterB = join(mkdtempSync(join(tmpdir(), 'pr-report-nogit-counter-b-')), 'counter.txt')

    const first = await runAgentCommand(`echo -n x >> ${counterA}`, undefined, dirA, {}, cache)
    expect(first.reusedFrom).toBeUndefined()
    // Same command text, a DIFFERENT unresolvable directory — if the git
    // failure collapsed to a shared key, this would incorrectly reuse A's
    // result instead of running for real.
    const second = await runAgentCommand(`echo -n x >> ${counterB}`, undefined, dirB, {}, cache)
    expect(second.reusedFrom).toBeUndefined()
    expect(readFileSync(counterA, 'utf8')).toBe('x')
    expect(readFileSync(counterB, 'utf8')).toBe('x')
  })

  it('a git repo real head still caches normally — the fix narrows only the failure case', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-realgit-'))
    initTestGitRepo(dir)
    const cache = memoryTestRunCache()
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-realgit-counter-')), 'counter.txt')
    const command = `echo -n x >> ${counterFile}`
    await runAgentCommand(command, undefined, dir, {}, cache)
    const second = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(second.reusedFrom).toBeDefined()
  })
})

// The cache key's working-tree hash covers gitignored paths too: excluding
// them (`git status` with no `--ignored`) would make a behavioral change
// confined to a single gitignored file (a `.env`, a locally patched
// generated file) invisible to the key, so the tree would read as unchanged
// and a stale cached result would keep being reused.
describe("testRunCacheKey — an ignored file's own content is part of the working-tree hash (round-2 security review, MEDIUM)", () => {
  it('editing a gitignored file invalidates reuse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-ignored-'))
    initTestGitRepo(dir)
    writeFileSync(join(dir, '.gitignore'), 'secret.env\n')
    writeFileSync(join(dir, 'secret.env'), 'FIRST=1\n')
    execFileSync('git', ['add', '.gitignore'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'ignore secret.env'], { cwd: dir })
    const cache = memoryTestRunCache()
    const counterFile = join(mkdtempSync(join(tmpdir(), 'pr-report-ignored-counter-')), 'counter.txt')
    const command = `echo -n x >> ${counterFile}`

    await runAgentCommand(command, undefined, dir, {}, cache)
    expect(readFileSync(counterFile, 'utf8')).toBe('x')

    // Only the ignored file changes — no tracked file, nothing new/untracked.
    writeFileSync(join(dir, 'secret.env'), 'FIRST=2\n')

    const afterIgnoredChange = await runAgentCommand(command, undefined, dir, {}, cache)
    expect(afterIgnoredChange.reusedFrom).toBeUndefined()
    expect(readFileSync(counterFile, 'utf8')).toBe('xx')
  })

  it("resolves when expanding an ignored folder would exceed Node's default output buffer", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-large-ignored-'))
    initTestGitRepo(dir)
    writeFileSync(join(dir, '.gitignore'), 'generated/\n')
    execFileSync('git', ['add', '.gitignore'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'ignore generated'], { cwd: dir })
    const generated = join(dir, 'generated')
    mkdirSync(generated)
    for (let i = 0; i < 8_500; i++) {
      writeFileSync(join(generated, `${String(i).padStart(5, '0')}-${'x'.repeat(120)}`), 'x')
    }
    const expanded = execFileSync('git', ['status', '--porcelain=v1', '-uall', '--ignored', '-z'], {
      cwd: dir,
      maxBuffer: 4 * 1024 * 1024
    })
    expect(expanded.byteLength).toBeGreaterThan(1024 * 1024)
    expect(await testRunStateKey(dir)).not.toBeNull()
  })

  it('does not change when a file nested in an ignored folder changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-nested-ignored-'))
    initTestGitRepo(dir)
    writeFileSync(join(dir, '.gitignore'), 'generated/\n')
    execFileSync('git', ['add', '.gitignore'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'ignore generated'], { cwd: dir })
    mkdirSync(join(dir, 'generated'))
    const nested = join(dir, 'generated', 'output.txt')
    writeFileSync(nested, 'first')
    const before = await testRunStateKey(dir)
    writeFileSync(nested, 'second')
    expect(await testRunStateKey(dir)).toBe(before)
  })
})

describe('testRunStateKey — large tracked diffs', () => {
  it("resolves when a tracked diff exceeds Node's default output buffer", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-report-large-diff-'))
    initTestGitRepo(dir)
    const file = join(dir, 'large.txt')
    writeFileSync(file, 'a')
    execFileSync('git', ['add', 'large.txt'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'add large file'], { cwd: dir })
    writeFileSync(file, `${'changed line\n'.repeat(100_000)}`)
    const diff = execFileSync('git', ['diff', 'HEAD'], { cwd: dir, maxBuffer: 4 * 1024 * 1024 })
    expect(diff.byteLength).toBeGreaterThan(1024 * 1024)
    expect(await testRunStateKey(dir)).not.toBeNull()
  })
})

// Issue #707, O4 — an output-buffer overflow is reported as its own outcome,
// never folded into a timeout. Node kills the child on either condition and
// sets `killed: true` both times, so `code` must be checked first.
describe('runAgentCommand — output-buffer overflow is its own outcome, never a timeout (O4, Issue #707)', () => {
  it('a command whose output exceeds the buffer budget is reported as an overflow, not a timeout', async () => {
    // A tiny budget and a command that produces far more than it, but returns
    // almost instantly — proving the failure is about SIZE, not TIME. If this
    // were mis-reported as a timeout, `output` would read `timeout (budget
    // ...ms)`; `overflowed` would be false.
    const result = await runAgentCommand(
      'head -c 100000 /dev/zero | tr "\\0" "x"',
      60_000,
      undefined,
      {},
      undefined,
      1024
    )
    expect(result.overflowed).toBe(true)
    expect(result.timedOut).toBe(false)
    expect(result.exitCode).toBeNull()
    expect(result.output).toContain('output overflow')
    expect(result.output).not.toContain('timeout')
  })

  it('renderGroupC and groupCFailed treat an overflow as a failure, with its own status marker', () => {
    const groupC = {
      commands: [
        {
          command: 'x',
          output: 'output overflow (budget 1024 bytes)',
          exitCode: null,
          timedOut: false,
          overflowed: true
        }
      ]
    }
    expect(groupCFailed(groupC)).toBe(true)
    expect(renderGroupC(groupC)).toContain('[output overflow]')
  })

  it('a genuine timeout at the same small budget is still reported as a timeout, never an overflow', async () => {
    const result = await runAgentCommand('sleep 5', 50, undefined, {}, undefined, 1024)
    expect(result.timedOut).toBe(true)
    expect(result.overflowed).toBe(false)
  })

  // The tests above prove the overflow-vs-
  // timeout DISTINCTION with a custom, tiny `maxBufferBytes` override for
  // speed; none of them exercised the REAL production budget
  // (`AGENT_COMMAND_MAX_BUFFER_BYTES`, 32 MiB — every `[agent]` command a
  // real PR's Test Plan runs goes through this exact default, never a
  // caller-supplied override) end to end. This one does: no sixth argument
  // at all, so `runAgentCommand` falls back to its own real default.
  it('a command whose output exceeds the REAL default 32 MiB budget — no override — is reported as an overflow, not a timeout', async () => {
    const overThirtyTwoMebibytes = 33 * 1024 * 1024
    const result = await runAgentCommand(`head -c ${overThirtyTwoMebibytes} /dev/zero | tr "\\0" "x"`, 60_000)
    expect(result.overflowed).toBe(true)
    expect(result.timedOut).toBe(false)
    expect(result.output).toContain('output overflow')
    expect(result.output).toContain('33554432 bytes')
  })
})

describe('buildReport — Group C wiring', () => {
  it('renders every command and its output inside the Group C fence, and folds a failing command into gatesFailed', async () => {
    const body = ['## Test Plan', '', '```', 'echo hi → hi', 'exit 1 → never reached cleanly', '```'].join('\n')
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => PASSING_GATES,
      body,
      testRunCache: memoryTestRunCache()
    })
    expect(result.block).toContain('### Group C — Test Plan commands')
    expect(result.block).toContain('#### C1: `echo hi`')
    expect(result.block).toContain('hi')
    expect(result.block).toContain('#### C2: `exit 1`')
    expect(result.block).toContain('[exit 1]')
    expect(result.gatesFailed).toBe(true)
  })

  it('renders the "no commands" placeholder, and does not fail the report, for a unit-tests-only body', async () => {
    const result = await buildReport({
      groupA: FIXED_GROUP_A,
      gateRunner: () => PASSING_GATES,
      body: 'Test Plan: unit-tests-only'
    })
    expect(result.block).toContain('(no [agent] commands in the Test Plan section)')
    expect(result.gatesFailed).toBe(false)
  })
})

describe('anyGateFailed — the fail/error/timeout computation, tested directly (mutation-survivor fix)', () => {
  // Direct tests, not routed through `buildReport`'s injected `{ failed }`
  // fixtures: those only prove pass-through, never re-derive this
  // computation, which is exactly how the original test suite stayed green
  // with `FAILING_STATUSES` narrowed to `['fail']` alone (review finding).
  const outcome = (status: string): GateOutcome => ({ name: 'x', status, errors: [] })

  it('false when every outcome is pass or skipped', () => {
    expect(anyGateFailed([outcome('pass'), outcome('skipped')])).toBe(false)
  })

  it('true when any outcome is "fail"', () => {
    expect(anyGateFailed([outcome('pass'), outcome('fail')])).toBe(true)
  })

  it('true when any outcome is "error"', () => {
    expect(anyGateFailed([outcome('pass'), outcome('error')])).toBe(true)
  })

  it('true when any outcome is "timeout"', () => {
    expect(anyGateFailed([outcome('pass'), outcome('timeout')])).toBe(true)
  })

  it('false for an empty outcome list', () => {
    expect(anyGateFailed([])).toBe(false)
  })
})

describe('computeGroupA — real git, no origin/main fallback (found live, own dogfood run)', () => {
  // A bare local fixture with NO `origin` remote at all — several existing
  // apps/cli fixtures are exactly this shape, and running this command
  // inside one is exactly how the bug below was found: `git merge-base
  // origin/main HEAD` fails outright, and the ORIGINAL code silently
  // swallowed that to an empty base, producing a Group A that claimed no
  // diff existed even though the fixture carried a real one.
  function initFixtureWithFeatureBranch(baseBranch: string): string {
    const root = mkdtempSync(join(tmpdir(), 'pr-report-groupa-'))
    const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    git(['init', '-q', '-b', baseBranch])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    writeFileSync(join(root, 'a.txt'), 'hello\n')
    git(['add', 'a.txt'])
    git(['commit', '-q', '-m', 'Chore: initial'])
    git(['checkout', '-qb', 'feature/x'])
    writeFileSync(join(root, 'a.txt'), 'hello\nworld\n')
    git(['commit', '-aq', '-m', 'Feat: add a line'])
    return root
  }

  async function withFixtureCwd<T>(root: string, fn: () => Promise<T>): Promise<T> {
    const originalCwd = process.cwd()
    try {
      process.chdir(root)
      return await fn()
    } finally {
      process.chdir(originalCwd)
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('resolves a real, non-empty diff via the `main` fallback when `origin/main` does not exist', async () => {
    const root = initFixtureWithFeatureBranch('main')
    await withFixtureCwd(root, async () => {
      const groupA = await computeGroupA()
      expect(groupA.base).not.toBe('')
      expect(groupA.numstat).toContain('a.txt')
    })
  })

  it('refuses (UnresolvableMergeBaseError) rather than writing an empty diff when the default branch is `master` — neither `origin/main` nor `main` resolves', async () => {
    const root = initFixtureWithFeatureBranch('master')
    await withFixtureCwd(root, async () => {
      await expect(computeGroupA()).rejects.toThrow(UnresolvableMergeBaseError)
      try {
        await computeGroupA()
      } catch (err) {
        expect(err).toBeInstanceOf(UnresolvableMergeBaseError)
        const e = err as UnresolvableMergeBaseError
        expect(e.triedRefs).toEqual(['origin/main', 'main'])
        expect(e.message).toContain('origin/main')
        expect(e.message).toContain('main')
      }
    })
  })

  it('BASE_SHA overrides the primary resolution attempt (escape hatch for a non-main default branch)', async () => {
    const root = initFixtureWithFeatureBranch('master')
    const originalBaseSha = process.env.BASE_SHA
    await withFixtureCwd(root, async () => {
      process.env.BASE_SHA = 'master'
      try {
        const groupA = await computeGroupA()
        expect(groupA.base).not.toBe('')
        expect(groupA.numstat).toContain('a.txt')
      } finally {
        if (originalBaseSha === undefined) delete process.env.BASE_SHA
        else process.env.BASE_SHA = originalBaseSha
      }
    })
  })
})

describe('replaceEvidenceBlock', () => {
  it('replaces content between existing anchors in place, leaving the rest of the body untouched', () => {
    const body = [
      '## Summary',
      '',
      'why this shape.',
      '',
      '<!-- VINAYA:EVIDENCE:START -->',
      'stale content',
      '<!-- VINAYA:EVIDENCE:END -->',
      '',
      '## Scope'
    ].join('\n')
    const updated = replaceEvidenceBlock(body, 'Head: deadbeef')
    expect(updated).toContain('## Summary')
    expect(updated).toContain('## Scope')
    expect(updated).not.toContain('stale content')
    expect(updated).toContain('Head: deadbeef')
  })

  it('appends a fresh anchored pair when the body carries none yet', () => {
    const updated = replaceEvidenceBlock('## Summary\n\nwhy.', 'Head: deadbeef')
    expect(updated).toContain('<!-- VINAYA:EVIDENCE:START -->')
    expect(updated).toContain('<!-- VINAYA:EVIDENCE:END -->')
    expect(updated).toContain('Head: deadbeef')
  })

  it('ignores a fenced decoy anchor pair and replaces the real, non-fenced one — regression, found live in this task’s own PR body', () => {
    // A body that quotes a worked example of its own anchor (exactly what
    // this command's Test Plan evidence does) must not have its
    // replacement written into the quoted example.
    const body = [
      '## Test plan',
      '',
      '- [x] example output:',
      '',
      '  ```',
      '  <!-- VINAYA:EVIDENCE:START -->',
      '  decoy — quoted example, not the real field',
      '  <!-- VINAYA:EVIDENCE:END -->',
      '  ```',
      '',
      '## Evidence',
      '',
      '<!-- VINAYA:EVIDENCE:START -->',
      'stale content',
      '<!-- VINAYA:EVIDENCE:END -->',
      '',
      '## Scope'
    ].join('\n')
    const updated = replaceEvidenceBlock(body, 'Head: deadbeef')
    expect(updated).toContain('decoy — quoted example, not the real field')
    expect(updated).not.toContain('stale content')
    expect(updated).toContain('## Scope')
    // Exactly one real (unfenced) Head line — the decoy is untouched, not duplicated.
    const realHeadLines = updated.split('\n').filter((line) => line.trim() === 'Head: deadbeef')
    expect(realHeadLines).toHaveLength(1)
  })
})

describe('computeGroupA refuses rather than degrading', () => {
  // An unresolvable merge-base throws. The same collapse can survive behind
  // the other two git calls: `git()` returns '' for a FAILED command
  // and for one that legitimately printed nothing, so a failure produced the
  // exact bytes a genuinely empty diff produces — and the check, recomputing
  // the same way, compared '' to '' and passed having verified nothing.

  it('throws on an unborn branch instead of emitting an empty head and diff', async () => {
    // No commits yet, so `git rev-parse HEAD` exits non-zero. This previously
    // short-circuited BOTH ternaries in computeGroupA, so resolveMergeBase was
    // never reached and nothing refused.
    const dir = mkdtempSync(join(tmpdir(), 'c126-unborn-'))
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
      const cwd = process.cwd()
      process.chdir(dir)
      try {
        await expect(computeGroupA()).rejects.toThrow(GitCommandError)
      } finally {
        process.chdir(cwd)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a genuinely empty diff is still a normal, non-throwing answer', async () => {
    // The distinction the fix rests on: empty OUTPUT is a real verified
    // answer; a failed COMMAND is not. Only the latter throws.
    const dir = mkdtempSync(join(tmpdir(), 'c126-empty-'))
    try {
      const g = (args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
      g(['init', '-q', '-b', 'main'])
      g(['config', 'user.email', 't@example.com'])
      g(['config', 'user.name', 'test'])
      writeFileSync(join(dir, 'a.txt'), 'a\n')
      g(['add', '-A'])
      g(['commit', '-qm', 'base'])
      const cwd = process.cwd()
      process.chdir(dir)
      try {
        const result = await computeGroupA()
        expect(result.numstat).toBe('')
        expect(result.head).not.toBe('')
        expect(result.base).not.toBe('')
      } finally {
        process.chdir(cwd)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// The metering probe itself is untouched by the retirement of the PR-body
// token table: `vinaya tokens` and the `token-collection-wired` check both
// still resolve capability through it, and the Vinaya log's own `usage`
// events are what record a dispatched turn's spend now. The classification
// these docs ASSERT stays pinned as behaviour — if it ever moves, this goes
// red and names the docs that claim otherwise.
describe('resolveMeteringCapability — the incapable classification the docs describe', () => {
  const deps = (over: Partial<Parameters<typeof resolveMeteringCapability>[0]>) => ({
    env: { TMPDIR: '/tmp', CLAUDE_PROJECT_DIR: '/proj' } as Record<string, string | undefined>,
    cwd: '/proj',
    exists: () => true,
    readFile: () => '',
    ...over
  })

  it('classifies an owned-but-unreadable pointer as `pointer-unusable`', () => {
    const cap = resolveMeteringCapability(
      deps({
        readFile: () => {
          throw new Error('EACCES: permission denied')
        }
      })
    )
    expect(cap.capable).toBe(false)
    expect(cap.capable === false && cap.reason).toBe('pointer-unusable')
  })

  it('classifies a STALE pointer as `no-transcript-resolved`, not `pointer-unusable`', () => {
    const cap = resolveMeteringCapability(
      deps({
        env: { TMPDIR: '/tmp', CLAUDE_PROJECT_DIR: '/proj', CLAUDE_CODE_SESSION_ID: 'mine' },
        readFile: () => 'theirs\t/somewhere/their-transcript.jsonl'
      })
    )
    expect(cap.capable).toBe(false)
    // A stale pointer is another session's, so it is not this session's
    // wiring, and the probe says so rather than claiming this host cannot
    // meter at all.
    expect(cap.capable === false && cap.reason).toBe('no-transcript-resolved')
  })
})

// `prReportCommand` ends in `process.exit`, so without this the exit-code
// rule rests on a manual run alone (code review).
describe('prReportExitCode', () => {
  it('is non-zero for a failing gate and zero otherwise — a red gate still writes the block', () => {
    expect(prReportExitCode({ gatesFailed: false })).toBe(0)
    expect(prReportExitCode({ gatesFailed: true })).toBe(1)
  })
})

// A live body of the shape `artifacts/templates/pr-report-template.md`
// produces: a real (non-fenced) `VINAYA:EVIDENCE` pair, plus — on a pull request
// opened before the token table was retired — an older run's `VINAYA:TOKENS`
// block that nothing writes any more. `spliceIntoLiveBody` must leave
// everything outside the Evidence pair byte-for-byte untouched, that stale
// table included.
const LIVE_BODY = [
  '## Summary',
  '',
  'why this shipped, in the author’s own words.',
  '',
  '## Evidence',
  '',
  '<!-- VINAYA:EVIDENCE:START -->',
  'stale Head: deadbeef',
  '<!-- VINAYA:EVIDENCE:END -->',
  '',
  '## Scope',
  '',
  '**Tier:** 1',
  '',
  '## Token report',
  '',
  '<!-- VINAYA:TOKENS:START -->',
  '| Phase | Role | Agent/Model | Tokens in | Tokens out | Cost | Date |',
  '|---|---|---|---|---|---|---|',
  '| 3: develop | Developer | claude-sonnet-5 | 100 | 50 | — | 2026-09-03 |',
  '<!-- VINAYA:TOKENS:END -->',
  ''
].join('\n')

describe('spliceIntoLiveBody', () => {
  it('keeps every byte outside the VINAYA:EVIDENCE region, replacing only the block content', () => {
    const updated = spliceIntoLiveBody(LIVE_BODY, 'Head: freshsha')
    expect(updated).toContain('## Summary')
    expect(updated).toContain('why this shipped, in the author’s own words.')
    expect(updated).toContain('## Scope')
    expect(updated).toContain('**Tier:** 1')
    expect(updated).not.toContain('stale Head: deadbeef')
    expect(updated).toContain('Head: freshsha')
  })

  // O3: an old body's token table is data this command no longer owns — it is
  // neither refreshed nor removed, and a byte of it never moves.
  it('leaves an older run’s VINAYA:TOKENS block byte-for-byte intact', () => {
    const updated = spliceIntoLiveBody(LIVE_BODY, 'Head: freshsha')
    const region = (body: string) =>
      body.slice(body.indexOf('<!-- VINAYA:TOKENS:START -->'), body.indexOf('<!-- VINAYA:TOKENS:END -->'))
    expect(region(updated)).toBe(region(LIVE_BODY))
    expect(updated).toContain('| 3: develop | Developer | claude-sonnet-5 | 100 | 50 | — | 2026-09-03 |')
  })

  it('refuses (throws, writes nothing) on a live body with no real VINAYA:EVIDENCE pair — never appends one', () => {
    const noPair = '## Summary\n\nwhy.\n\n## Scope\n\n**Tier:** 1'
    expect(() => spliceIntoLiveBody(noPair, 'Head: freshsha')).toThrow(MissingEvidenceAnchorError)
  })

  it('refuses on a live body whose only VINAYA:EVIDENCE pair sits inside a fenced code block', () => {
    const fencedOnly = [
      '## Summary',
      '',
      'why.',
      '',
      '```',
      '<!-- VINAYA:EVIDENCE:START -->',
      'example only, never real',
      '<!-- VINAYA:EVIDENCE:END -->',
      '```',
      '',
      '## Scope'
    ].join('\n')
    expect(() => spliceIntoLiveBody(fencedOnly, 'Head: freshsha')).toThrow(MissingEvidenceAnchorError)
  })

  // O1: a body with no token table never grows one — the anchor pair this
  // command used to create for a fresh draft is gone with the table.
  it('never creates an VINAYA:TOKENS pair in a body that has none', () => {
    const noTokensPair =
      '## Summary\n\nwhy.\n\n<!-- VINAYA:EVIDENCE:START -->\nstale\n<!-- VINAYA:EVIDENCE:END -->\n\n## Scope'
    const updated = spliceIntoLiveBody(noTokensPair, 'Head: freshsha')
    expect(updated).not.toContain('VINAYA:TOKENS')
    expect(updated).not.toContain('Token report')
    expect(updated).toContain('Head: freshsha')
  })
})

describe('bodiesAgreeOutsideRegions', () => {
  it('is true when only the VINAYA:EVIDENCE region was regenerated', () => {
    const before = LIVE_BODY
    const after = spliceIntoLiveBody(before, 'Head: freshsha')
    expect(bodiesAgreeOutsideRegions(before, after)).toBe(true)
  })

  // The region this command no longer writes is now policed like any other
  // untouched prose: a change inside an old token table is real drift.
  it('is false when a byte inside an older run’s token table changed', () => {
    const after = LIVE_BODY.replace('| 100 | 50 |', '| 999 | 50 |')
    expect(bodiesAgreeOutsideRegions(LIVE_BODY, after)).toBe(false)
  })

  it('is false when a single byte outside those regions changed', () => {
    const before = LIVE_BODY
    const after = LIVE_BODY.replace('## Scope', '## SCOPE')
    expect(bodiesAgreeOutsideRegions(before, after)).toBe(false)
  })
})

describe('vinaya pr report --push CLI surface', () => {
  it('refuses --push together with --write, before touching the forge', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-push-cli-'))
    try {
      const result = runCli(['pr', 'report', '--write', 'body.md', '--push', '383'], dir)
      expect(result.status).not.toBe(0)
      expect(result.stderr).toMatch(/--write and --push are mutually exclusive/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('usage line mentions --push', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-push-cli-'))
    try {
      const result = runCli(['pr', 'report', '--push'], dir)
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('--push <pr>')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a non-numeric --push value before touching the forge', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-push-cli-'))
    try {
      const result = runCli(['pr', 'report', '--push', '--body-file'], dir)
      expect(result.status).toBe(2)
      expect(result.stderr).toMatch(/is not a PR number/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses --body-file without --push', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-push-cli-'))
    try {
      const bodyPath = join(dir, 'body.md')
      writeFileSync(bodyPath, 'whatever')
      const result = runCli(['pr', 'report', '--body-file', bodyPath], dir)
      expect(result.status).toBe(2)
      expect(result.stderr).toMatch(/--body-file only applies alongside --push/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a --body-file that does not exist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-push-cli-'))
    try {
      const result = runCli(['pr', 'report', '--push', '383', '--body-file', join(dir, 'missing.md')], dir)
      expect(result.status).toBe(2)
      expect(result.stderr).toMatch(/does not exist/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// --- O6 (#543): --push --body-file writes the WHOLE local body, not only the regenerated blocks ---

describe('prReportCommand — --push --body-file writes the whole local body (#543 O6)', () => {
  class ExitCalled extends Error {
    constructor(public code: number | undefined) {
      super(`process.exit(${code})`)
    }
  }

  async function runCapturingExit(args: string[], testOverrides?: { gateRunner?: GateRunner }): Promise<void> {
    const originalExit = process.exit
    process.exit = ((code?: number) => {
      throw new ExitCalled(code)
    }) as never
    try {
      await prReportCommand(args, testOverrides)
    } catch (err) {
      if (!(err instanceof ExitCalled)) throw err
    } finally {
      process.exit = originalExit
    }
  }

  it("pushes the local body-file's own Decisions bullet — a section outside the VINAYA:EVIDENCE block — to the forge fake, not only the regenerated block", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-push-bodyfile-'))
    const binDir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-push-bodyfile-bin-'))
    const forgeStore = join(dir, 'forge-body.txt')
    const originalCwd = process.cwd()
    const originalPath = process.env.PATH
    const originalPrBody = process.env.PR_BODY
    const originalBranch = process.env.BRANCH
    const originalPrNumber = process.env.PR_NUMBER
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
      execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir })
      execFileSync('git', ['checkout', '-q', '-b', 'task/task-run-v1/6'], { cwd: dir })

      // Ring 1 skips `runBodyChecks` entirely — this test is about the
      // whole-body write path, not the body-validating check registry.
      // `false` skips the ring since issue-545 O2 inverted these keys'
      // meaning (`true` now RUNS a ring, not skips it — config.ts's
      // `MANAGED_MANIFEST_VERSION` doc comment, version 3).
      writeFileSync(
        join(dir, 'vinaya.config.json'),
        JSON.stringify({ rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: false } })
      )

      // A minimal forge fake: `pr view` prints whatever `pr edit --body-file`
      // last wrote, so a real round trip through the fake proves the push
      // landed — not merely that this command CALLED `gh`.
      writeFileSync(forgeStore, 'placeholder — never read for this mode')
      const ghScript = `#!/bin/sh
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  printf '%s' "$(cat "${forgeStore}")"
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "edit" ]; then
  cp "$5" "${forgeStore}"
  exit 0
fi
echo "unhandled fake gh call: $*" >&2
exit 1
`
      const ghPath = join(binDir, 'gh')
      writeFileSync(ghPath, ghScript)
      execFileSync('chmod', ['+x', ghPath])

      const bodyPath = join(dir, 'body.md')
      writeFileSync(
        bodyPath,
        [
          '## Decisions',
          '',
          '- config key name: chose `reviewPolicy.maxRounds` over a bare `maxRounds` — same namespace as the two thresholds.',
          '',
          '## Test plan',
          '',
          'Test Plan: unit-tests-only',
          '',
          '## Evidence',
          '',
          '## Scope',
          '',
          '**Tier:** 1'
        ].join('\n')
      )

      delete process.env.PR_NUMBER
      process.chdir(dir)
      process.env.PATH = `${binDir}:${originalPath}`
      await runCapturingExit(['--push', '383', '--body-file', bodyPath], { gateRunner: () => PASSING_GATES })

      const pushedBody = readFileSync(forgeStore, 'utf8')
      // The Decisions bullet — outside the generated block — reached the
      // forge fake whole, not only the regenerated Evidence content.
      expect(pushedBody).toContain('## Decisions')
      expect(pushedBody).toContain('chose `reviewPolicy.maxRounds`')
      expect(pushedBody).toContain('VINAYA:EVIDENCE:START')
      expect(pushedBody).toContain('Head:')
    } finally {
      process.chdir(originalCwd)
      process.env.PATH = originalPath
      if (originalPrBody === undefined) delete process.env.PR_BODY
      else process.env.PR_BODY = originalPrBody
      if (originalBranch === undefined) delete process.env.BRANCH
      else process.env.BRANCH = originalBranch
      if (originalPrNumber === undefined) delete process.env.PR_NUMBER
      else process.env.PR_NUMBER = originalPrNumber
      rmSync(dir, { recursive: true, force: true })
      rmSync(binDir, { recursive: true, force: true })
    }
  })
})

describe('prReportCommand on a head whose ready push deferred its tests to required CI', () => {
  class DeferredExit extends Error {
    constructor(public code: number | undefined) {
      super(`process.exit(${code})`)
    }
  }

  /** Runs `pr report --write <body>` in a fresh repository; returns the exit code, stderr and whether the sentinel command ran. */
  async function reportOn(opts: { body: (sentinel: string) => string; record?: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-report-deferred-'))
    const sentinel = join(mkdtempSync(join(tmpdir(), 'vinaya-pr-report-deferred-sentinel-')), 'ran')
    const originalCwd = process.cwd()
    const originalExit = process.exit
    const originalError = console.error
    const saved = { PR_BODY: process.env.PR_BODY, BRANCH: process.env.BRANCH }
    const errors: string[] = []
    let code: number | undefined
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
      git('init', '-q', '-b', 'task/issue-1')
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
      git('update-ref', 'refs/remotes/origin/main', head)
      if (opts.record) {
        mkdirSync(join(dir, '.git', 'vinaya'), { recursive: true })
        writeFileSync(
          join(dir, '.git', 'vinaya', 'ready-tests-deferred.json'),
          JSON.stringify({
            version: 1,
            kind: 'ready',
            head,
            branch: 'task/issue-1',
            runId: 'r',
            workflow: '.github/workflows/ci.yml',
            check: 'Vinaya CI',
            recordedAt: 'now'
          })
        )
      }
      const bodyPath = join(dir, 'body.md')
      writeFileSync(bodyPath, opts.body(sentinel))
      process.chdir(dir)
      process.exit = ((c?: number) => {
        throw new DeferredExit(c)
      }) as never
      console.error = (...args: unknown[]) => void errors.push(args.join(' '))
      try {
        await prReportCommand(['--write', bodyPath], { gateRunner: () => PASSING_GATES })
      } catch (err) {
        if (!(err instanceof DeferredExit)) throw err
        code = err.code
      }
      return { code, stderr: errors.join('\n'), ran: existsSync(sentinel) }
    } finally {
      process.exit = originalExit
      console.error = originalError
      process.chdir(originalCwd)
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const plan = (lines: string[]) => ['## Test Plan', '', '```', ...lines, '```', ''].join('\n')
  const ciLine = 'required-ci "Vinaya CI" .github/workflows/ci.yml → passes in required CI'
  const touch = (sentinel: string) => `bun -e 'require("fs").writeFileSync(${JSON.stringify(sentinel)}, "x")' → exits 0`

  it('a required-CI line with no deferred-tests record for the head refuses before any command spawns', async () => {
    const result = await reportOn({ body: (s) => plan([ciLine, touch(s)]) })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('no deferred-tests record names head')
    expect(result.ran).toBe(false)
  })

  it('a deferred head whose body dropped the required-CI line refuses, so an edited body never runs its commands', async () => {
    const result = await reportOn({ record: true, body: (s) => plan([touch(s)]) })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('must carry exactly one')
    expect(result.ran).toBe(false)
  })

  it('an ordinary body on an ordinary head still runs its Test Plan commands', async () => {
    const result = await reportOn({ body: (s) => plan([touch(s)]) })
    expect(result.ran).toBe(true)
  })
})
