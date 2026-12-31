import { describe, expect, test } from 'bun:test'
import { runsUnderAll } from '@harness/kernel/gates/checks/registry'
import {
  CORE_CHECK_CASES,
  coverageGap,
  ISSUE_CASES,
  PULL_REQUEST_CASES,
  renderedHook,
  runCase,
  runIssueCase,
  runPullRequestCase,
  workflowCheckCommand,
  type CoreCheckCase,
  type PullRequestCase
} from './core-check-cases'
import { coreCheckRegistry } from './registry'

/**
 * Every core check an installed hook runs has a case where the real hook, run by real git in a throwaway repository,
 * names the check with its finding, and refuses when the check blocks. The same case without its fault leaves the
 * check passing. The cases read no network and no agent session.
 */

const REGISTRY = coreCheckRegistry()
/** The checks a hook reaches: selected by `--all` and needing no open pull request. Derived from the registry's own fields. */
const HOOK_RUN = REGISTRY.filter((spec) => runsUnderAll(spec) && spec.requiresOpenPr !== true)
const HOOK_RUN_NAMES = HOOK_RUN.map((spec) => spec.name)
const CASED_NAMES = CORE_CHECK_CASES.map((testCase) => testCase.check)
/** Two runs of a real hook, a second or two each when the machine is quiet. */
const CASE_BUDGET_MS = 120_000

function findingsMentioning(findings: string[], fragment: string, severity: 'error' | 'warning'): string[] {
  return findings.filter((finding) => finding.startsWith(`${severity}:`) && finding.includes(fragment))
}

describe('the hooks run the core checks the cases cover', () => {
  test('the two hooks are the adopter rendering, whose checks start with npx', () => {
    expect(renderedHook('pre-commit')).toContain('npx --yes -p @attalabs/vinaya@')
    expect(renderedHook('pre-commit')).toContain('check --all --diff-only --local --skip-full')
    expect(renderedHook('pre-push')).toContain('check --all --local')
  })

  test('twenty-two checks are reached by a hook: eighteen block and four are advisory', () => {
    expect(HOOK_RUN_NAMES).toHaveLength(22)
    expect(HOOK_RUN.filter((spec) => spec.advisory !== true)).toHaveLength(18)
    expect(HOOK_RUN.filter((spec) => spec.advisory === true).map((spec) => spec.name)).toEqual([
      'doc-coverage-push',
      'doctrine-portability',
      'workspace-escape',
      'quoted-command'
    ])
  })

  test('each hook-run check has exactly one case, in the hook its scope runs in and with the severity its registration gives', () => {
    expect([...CASED_NAMES].sort()).toEqual([...HOOK_RUN_NAMES].sort())
    expect(new Set(CASED_NAMES).size).toBe(CASED_NAMES.length)
    for (const spec of HOOK_RUN) {
      const testCase = CORE_CHECK_CASES.find((candidate) => candidate.check === spec.name) as CoreCheckCase
      expect({ check: spec.name, hook: testCase.hook }).toEqual({
        check: spec.name,
        hook: spec.scope === 'diff' ? 'pre-commit' : 'pre-push'
      })
      expect({ check: spec.name, blocks: testCase.blocks }).toEqual({
        check: spec.name,
        blocks: spec.advisory !== true
      })
    }
  })
})

describe('a planted fault makes the installed hook name its check; without it the check passes', () => {
  for (const testCase of CORE_CHECK_CASES) {
    const kind = testCase.blocks ? 'refuses' : 'warns'
    test(
      `${testCase.check}: the ${testCase.hook === 'pre-commit' ? 'commit' : 'push'} hook ${kind} on the fault and passes without it`,
      () => {
        const faulty = runCase(testCase, 'faulty')
        expect(faulty.line).not.toBeNull()
        if (testCase.blocks) {
          expect(faulty.line).toStartWith(`✗ ${testCase.check}:`)
          expect(findingsMentioning(faulty.findings, testCase.finding, 'error').length).toBeGreaterThan(0)
          expect(faulty.status).not.toBe(0)
        } else {
          // An advisory check names its finding as a warning and still reads as passing: it never turns the run red.
          expect(faulty.line).toStartWith(`✓ ${testCase.check}: pass`)
          expect(faulty.line).toEndWith('— advisory')
          expect(findingsMentioning(faulty.findings, testCase.finding, 'warning').length).toBeGreaterThan(0)
          expect(findingsMentioning(faulty.findings, testCase.finding, 'error')).toEqual([])
          if (testCase.alsoRefusedBy === undefined) expect(faulty.status).toBe(0)
        }

        const clean = runCase(testCase, 'clean')
        expect(clean.line).toStartWith(`✓ ${testCase.check}: pass`)
        expect(findingsMentioning(clean.findings, testCase.finding, 'error')).toEqual([])
        expect(findingsMentioning(clean.findings, testCase.finding, 'warning')).toEqual([])
      },
      CASE_BUDGET_MS
    )
  }
})

describe('a readiness check says when it could not read the open Issues', () => {
  test(
    'first-push-dispatch: with no way to sign in, a warning names the failed read and its reason',
    () => {
      const testCase = CORE_CHECK_CASES.find((candidate) => candidate.check === 'first-push-dispatch') as CoreCheckCase
      const run = runCase(testCase, 'faulty')
      expect(findingsMentioning(run.findings, 'could not be read (Bad credentials)', 'warning')).toHaveLength(1)
    },
    CASE_BUDGET_MS
  )
})

/** The run's own result line for the check, read from a case that runs a workflow command. */
function expectRefusedByName(run: ReturnType<typeof runPullRequestCase>, testCase: PullRequestCase): void {
  expect(run.line).not.toBeNull()
  expect(run.line).toStartWith(`✗ ${testCase.check}:`)
  expect(findingsMentioning(run.findings, testCase.finding, 'error').length).toBeGreaterThan(0)
  expect(run.status).not.toBe(0)
}

describe('a pull request check refuses through the command its generated workflow runs; without the fault it passes', () => {
  test('seven checks run in the suite workflow and three run by name in their own workflows', () => {
    const suite = PULL_REQUEST_CASES.filter((testCase) => testCase.workflow === 'checks')
    const byName = PULL_REQUEST_CASES.filter((testCase) => testCase.workflow !== 'checks')
    expect(suite.map((testCase) => testCase.check)).toEqual([
      'brief-shape',
      'pr-report-density',
      'pr-premise-reassert',
      'closes-n',
      'surface-scope',
      'test-plan',
      'evidence-fresh'
    ])
    expect(byName.map((testCase) => testCase.check).sort()).toEqual([
      'body-bare-digits',
      'principal-test-plan-wait',
      'review-gate'
    ])
  })

  test('each case takes its command from the generated workflow, which names the check or runs the whole suite', () => {
    for (const testCase of PULL_REQUEST_CASES) {
      const command = workflowCheckCommand(testCase.workflow, testCase.check)
      expect(command).toContain('vinaya-check')
      expect(command.endsWith(testCase.workflow === 'checks' ? '--all --diff-only' : ` ${testCase.check}`)).toBe(true)
    }
  })

  test('a workflow that does not run a check has no command for it', () => {
    expect(() => workflowCheckCommand('body-checks', 'review-gate')).toThrow('runs no command for review-gate')
  })

  for (const testCase of PULL_REQUEST_CASES) {
    test(
      `${testCase.check}: the ${testCase.workflow} workflow's command refuses on the fault and passes without it`,
      () => {
        expectRefusedByName(runPullRequestCase(testCase, 'faulty'), testCase)
        const clean = runPullRequestCase(testCase, 'clean')
        expect(clean.line).toStartWith(`✓ ${testCase.check}: pass`)
        expect(findingsMentioning(clean.findings, testCase.finding, 'error')).toEqual([])
      },
      CASE_BUDGET_MS
    )
  }
})

describe('an Issue check refuses through the check run an Issue write makes; without the fault it passes', () => {
  test('five checks judge an Issue', () => {
    expect(ISSUE_CASES.map((testCase) => testCase.check)).toEqual([
      'issue-title-grammar',
      'issue-objectives-numbering',
      'issue-parts-coverage',
      'issue-surface-globs',
      'issue-milestone-attach'
    ])
  })

  for (const testCase of ISSUE_CASES) {
    test(
      `${testCase.check}: the Issue write's check run names it on the fault and not without it`,
      async () => {
        const faulty = await runIssueCase(testCase, 'faulty')
        expect(faulty.checks).toContain(testCase.check)
        expect((faulty.messages[testCase.check] ?? []).some((message) => message.includes(testCase.finding))).toBe(true)
        const clean = await runIssueCase(testCase, 'clean')
        expect(clean.checks).not.toContain(testCase.check)
      },
      CASE_BUDGET_MS
    )
  }
})

describe('every registered check has a case', () => {
  const registered = REGISTRY.map((spec) => spec.name)
  const everyCasedName = [...CASED_NAMES, ...PULL_REQUEST_CASES.map((c) => c.check), ...ISSUE_CASES.map((c) => c.check)]

  test('no registered check is left out, and no case names a check that is not registered', () => {
    const gap = coverageGap(registered, everyCasedName)
    expect(gap.uncovered).toEqual([])
    expect(gap.casedButUnregistered).toEqual([])
  })

  test('no check has two cases', () => {
    expect(new Set(everyCasedName).size).toBe(everyCasedName.length)
    expect(registered).toHaveLength(37)
  })

  test('a registered check with no case is refused by name', () => {
    const gap = coverageGap([...registered, 'a-new-core-check'], everyCasedName)
    expect(gap.uncovered).toEqual(['a-new-core-check'])
  })

  test('a case for a check that is not registered is refused by name', () => {
    const gap = coverageGap(registered, [...everyCasedName, 'a-removed-check'])
    expect(gap.casedButUnregistered).toEqual(['a-removed-check'])
  })
})
