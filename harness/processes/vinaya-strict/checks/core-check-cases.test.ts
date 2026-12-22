import { describe, expect, test } from 'bun:test'
import { runsUnderAll } from '@harness/kernel/gates/checks/registry'
import {
  CHECKS_NOT_YET_COVERED,
  CORE_CHECK_CASES,
  coverageGap,
  renderedHook,
  runCase,
  type CoreCheckCase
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

describe('every registered check has a case or a place on the list of checks not yet covered', () => {
  const registered = REGISTRY.map((spec) => spec.name)

  test('no registered check is left out, and no check sits in both places', () => {
    const gap = coverageGap(registered, CASED_NAMES, CHECKS_NOT_YET_COVERED)
    expect(gap.uncovered).toEqual([])
    expect(gap.coveredButListed).toEqual([])
    expect(gap.listedButUnregistered).toEqual([])
  })

  test('the list holds the fifteen core checks no hook runs, and nothing a hook runs', () => {
    expect(CHECKS_NOT_YET_COVERED).toHaveLength(15)
    expect(new Set(CHECKS_NOT_YET_COVERED).size).toBe(15)
    expect([...CHECKS_NOT_YET_COVERED].sort()).toEqual(
      registered.filter((name) => !HOOK_RUN_NAMES.includes(name)).sort()
    )
    expect(registered).toHaveLength(37)
  })

  test('a registered check with neither a case nor a place on the list is refused by name', () => {
    const gap = coverageGap([...registered, 'a-new-core-check'], CASED_NAMES, CHECKS_NOT_YET_COVERED)
    expect(gap.uncovered).toEqual(['a-new-core-check'])
  })

  test('a listed check that gains a case must leave the list, by name', () => {
    const gap = coverageGap(registered, [...CASED_NAMES, 'review-gate'], CHECKS_NOT_YET_COVERED)
    expect(gap.coveredButListed).toEqual(['review-gate'])
  })

  test('a name on the list that no registered check carries is refused by name', () => {
    const gap = coverageGap(registered, CASED_NAMES, [...CHECKS_NOT_YET_COVERED, 'a-removed-check'])
    expect(gap.listedButUnregistered).toEqual(['a-removed-check'])
  })
})
