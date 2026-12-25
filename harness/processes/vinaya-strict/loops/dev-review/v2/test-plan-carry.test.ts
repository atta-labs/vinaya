import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  carriedPass,
  carryKey,
  isMissingNamedTest,
  missingNamedTests,
  namedTestLines,
  passCarries,
  repositorySelectionBetween,
  runNamedTest,
  testPlanTargets
} from './test-plan-carry'

const REPO_ROOT = join(import.meta.dir, '../../../../../..')
const P = 'harness/processes/vinaya-strict'

describe('which Test Plan commands can carry a pass', () => {
  it('a bun test over named files, after one cd, gives its files repository-relative', () => {
    expect(
      testPlanTargets(
        `cd ${P} && bun test --isolate --timeout=120000 loops/dev-review/v2/test-plan-carry.test.ts tools/actions.test.ts`,
        REPO_ROOT
      )
    ).toEqual([`${P}/loops/dev-review/v2/test-plan-carry.test.ts`, `${P}/tools/actions.test.ts`])
    expect(testPlanTargets(`bun test ./${P}/tools`, REPO_ROOT)).toEqual([`${P}/tools`])
  })

  it('any other shape runs again', () => {
    for (const command of [
      `cd ${P} && bun test`,
      `cd ${P} && bun test missing.test.ts`,
      `cd ${P} && bun test tools/actions.test.ts | tail -1`,
      `cd ${P} && cd .. && bun test x.test.ts`,
      'bun run test',
      'bunx turbo run test --affected',
      'bun scripts/ci/replay.ts',
      'bun test ../outside.test.ts'
    ])
      expect([command, testPlanTargets(command, REPO_ROOT)]).toEqual([command, null])
  })
})

describe('whether a pass still stands', () => {
  const targets = [`${P}/tools/actions.test.ts`, `${P}/checks`]
  it('stands when the change selects none of its tests and falls back nowhere', () => {
    expect(passCarries(targets, { tests: ['apps/cli/tests/other.test.ts'], fallbacks: [] })).toBe(true)
  })
  it('falls when the change selects one of its files, a test under one of its folders, or any fallback', () => {
    expect(passCarries(targets, { tests: [`${P}/tools/actions.test.ts`], fallbacks: [] })).toBe(false)
    expect(passCarries(targets, { tests: [`${P}/checks/a.test.ts`], fallbacks: [] })).toBe(false)
    expect(passCarries(targets, { tests: [], fallbacks: ['unattributed'] })).toBe(false)
    expect(passCarries(targets, null)).toBe(false)
  })
})

describe('carrying a recorded pass to a later head', () => {
  const command = `cd ${P} && bun test tools/actions.test.ts`
  const record = { head: 'aaaa', output: 'ok' }
  const base = { command, repoRoot: REPO_ROOT, head: 'bbbb', record, ancestor: () => true }
  it('carries when nothing since the recorded head reaches its tests', () => {
    expect(carriedPass({ ...base, select: () => ({ tests: [], fallbacks: [] }) })?.output).toBe('ok')
  })
  it('runs again when the change reaches its tests, the head is not a descendant, or it is the same head', () => {
    expect(
      carriedPass({ ...base, select: () => ({ tests: [`${P}/tools/actions.test.ts`], fallbacks: [] }) })
    ).toBeNull()
    expect(carriedPass({ ...base, ancestor: () => false, select: () => ({ tests: [], fallbacks: [] }) })).toBeNull()
    expect(carriedPass({ ...base, head: 'aaaa', select: () => ({ tests: [], fallbacks: [] }) })).toBeNull()
    expect(carriedPass({ ...base, record: undefined, select: () => ({ tests: [], fallbacks: [] }) })).toBeNull()
  })
  it('keys a command per worktree', () => {
    expect(carryKey(command, '/a')).not.toBe(carryKey(command, '/b'))
  })
})

describe('the named tests of a brief', () => {
  const FILE = `${P}/loops/dev-review/v2/test-plan-carry.test.ts`
  const brief = [
    '## 9. Test Plan',
    '',
    '```',
    `bun test ${FILE} -t 'a named test that matches nothing is missing' → names it (O1)`,
    "bun test a.test.ts -t 'x' --bail",
    "bun test ../outside.test.ts -t 'x'",
    'bun test a.test.ts',
    '```',
    ''
  ].join('\n')
  const none = () => ({ status: 0, output: 'error: regex "x" matched 0 tests. Searched 1 file' })

  it('reads a bun test line with one file and one -t name and nothing else', () => {
    expect(namedTestLines(brief)).toEqual([
      {
        command: `bun test ${FILE} -t 'a named test that matches nothing is missing'`,
        file: FILE,
        name: 'a named test that matches nothing is missing'
      }
    ])
  })

  it('a named test that matches nothing is missing', () => {
    expect(missingNamedTests(brief, REPO_ROOT, none, 1000).map((line) => line.name)).toEqual([
      'a named test that matches nothing is missing'
    ])
    const absent = "## 9. Test Plan\n\n```\nbun test nope.test.ts -t 'y'\n```\n"
    let ran = 0
    const missing = missingNamedTests(absent, REPO_ROOT, () => (ran++, none()), 1000)
    expect(missing.map((line) => line.file)).toEqual(['nope.test.ts'])
    expect(ran).toBe(0)
  })

  it('a failing named test is present', () => {
    expect(isMissingNamedTest(true, { status: 1, output: '1 fail\nerror: expect(received)' })).toBe(false)
    expect(isMissingNamedTest(true, { status: null, output: 'spawn error' })).toBe(false)
    expect(isMissingNamedTest(true, { status: 0, output: '1 pass' })).toBe(false)
    expect(missingNamedTests(brief, REPO_ROOT, () => ({ status: 1, output: '1 fail' }), 1000)).toEqual([])
  })
})

describe("the short environment of the branch's own programs", () => {
  // An invented name: the test preload already clears the known credential names, so a real one would prove nothing.
  const HELD = 'ACME_INVENTED_HELD_VALUE'
  const before = process.env[HELD]
  let folder = ''
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'named-tests-env-'))
    process.env[HELD] = 'held-by-the-parent'
  })
  afterAll(() => {
    if (before === undefined) delete process.env[HELD]
    else process.env[HELD] = before
    rmSync(folder, { recursive: true, force: true })
  })

  /** Source that writes what its process reads of the invented variable to `file`. */
  const record = (file: string) =>
    `require('node:fs').writeFileSync(${JSON.stringify(file)}, String(process.env.${HELD}))`

  it('a named test runs under the short environment and is found', () => {
    writeFileSync(
      join(folder, 'named.test.ts'),
      `import { it } from 'bun:test'\nit('reads the variable', () => {\n  ${record('named.txt')}\n})\n`
    )
    const brief = "## 9. Test Plan\n\n```\nbun test named.test.ts -t 'reads the variable'\n```\n"
    expect(missingNamedTests(brief, folder, runNamedTest, 60_000)).toEqual([])
    expect(readFileSync(join(folder, 'named.txt'), 'utf8')).toBe('undefined')
  }, 120_000)

  it('the selection runs under the short environment and is read', () => {
    const suites = join(folder, 'scripts', 'test-suites')
    mkdirSync(suites, { recursive: true })
    writeFileSync(
      join(suites, 'repository-selection.ts'),
      `${record('selection.txt')}\nprocess.stdout.write(JSON.stringify({ required: [{ test: 'a.test.ts' }] }))\n`
    )
    expect(repositorySelectionBetween(folder, 'aaaa', 'bbbb')).toEqual({ tests: ['a.test.ts'], fallbacks: [] })
    expect(readFileSync(join(folder, 'selection.txt'), 'utf8')).toBe('undefined')
  }, 120_000)
})

it("reads the repository's own selection from its command line", () => {
  const selection = repositorySelectionBetween(REPO_ROOT, 'HEAD', 'HEAD')
  expect(selection).toEqual({ tests: expect.any(Array), fallbacks: expect.any(Array) })
}, 120_000)
