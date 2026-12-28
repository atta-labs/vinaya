import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const ROOT = join(import.meta.dir, '../../..')
const CHECK = 'atta-labs/architecture'
const CHECK_PATH = 'harness/kernel/tests/architecture-check.ts'
const TEST_PATH = 'harness/kernel/tests/architecture.test.ts'
const RATCHET_PATH = 'harness/kernel/tests/architecture-ratchet.ts'
const COUNTED = 'apps/cli/src/commands/example.ts'
const WEB_APP = 'apps/vinaya-studio/src/page.tsx'
const BASELINE = 'harness/kernel/tests/architecture-baseline.json'
const EXCEPTIONS = 'harness/kernel/tests/architecture-exceptions.json'
const LONG_IMPORT_EXCEPTIONS = 'harness/kernel/tests/long-import-exceptions.json'
const OWNERSHIP_MAP = 'harness/kernel/tests/ownership-map.json'
const ALIASES = 'packages/typescript-config/base.json'
const WORKFLOW = '.github/workflows/ci.yml'
const FIXTURE_TIMEOUT = 180_000
const config = (await Bun.file(join(ROOT, 'vinaya.config.json')).json()) as {
  checks: Record<string, unknown>
}
const spec = config.checks[CHECK]

describe('the registration of the structure check', () => {
  test('registers a full check with a two-minute timeout and an optional base', () => {
    expect(spec).toMatchObject({
      run: `./${CHECK_PATH}`,
      scope: 'full',
      timeoutMs: 120_000,
      env: { BASE_SHA: { optional: true } }
    })
  })

  test('registers without an include list', () => {
    expect(spec).not.toHaveProperty('include')
  })
})

const scratch = mkdtempSync(join(tmpdir(), 'architecture-check-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function git(root: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Structure fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Structure fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid'
    }
  }).trim()
}

function put(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

function commit(root: string): string {
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'Architecture fixture', '--no-gpg-sign'])
  return git(root, ['rev-parse', 'HEAD'])
}

function fixture(): { root: string; base: string } {
  const root = mkdtempSync(join(scratch, 'repo-'))
  git(root, ['init', '-q', '--template='])
  // The existing test and comparison resolve their inputs relative to their own copies.
  for (const path of [
    CHECK_PATH,
    TEST_PATH,
    RATCHET_PATH,
    'harness/kernel/tests/long-import-ratchet.ts',
    'harness/kernel/imports/alias-table.ts',
    'harness/kernel/isolation/policy.ts',
    'harness/kernel/isolation/probe.ts',
    'harness/kernel/isolation/shell-eval.ts',
    'harness/processes/vinaya-strict/integration/bin/log-emit.ts',
    'harness/processes/vinaya-strict/checks/baseline-capture.ts',
    'apps/cli/tests/package-root.test.ts',
    'packages/log-sdk/package.json',
    ALIASES,
    WORKFLOW
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    copyFileSync(join(ROOT, path), join(root, path))
  }
  put(
    root,
    'tsconfig.json',
    JSON.stringify({ compilerOptions: { paths: { '@harness/kernel/*': ['./harness/kernel/*'] } } })
  )
  put(root, '.gitignore', 'node_modules\n')
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'dir')
  put(root, COUNTED, 'export {}\n')
  put(root, 'apps/log-server/src/example.ts', 'export {}\n')
  put(root, BASELINE, '{}')
  put(root, EXCEPTIONS, '[]')
  put(root, LONG_IMPORT_EXCEPTIONS, '[]')
  const baseline = bun(root, [RATCHET_PATH, '--write'])
  expect(baseline.stderr).toBe('')
  expect(baseline.status).toBe(0)
  const entries = JSON.parse(baselineFor(root)) as Record<string, number>
  put(
    root,
    EXCEPTIONS,
    JSON.stringify(Object.keys(entries).map((file) => ({ file, reason: 'Fixture', owner: 'Fixture' })))
  )
  const base = commit(root)
  git(root, ['update-ref', 'refs/remotes/origin/main', base])
  return { root, base }
}

function baselineFor(root: string): string {
  return readFileSync(join(root, BASELINE), 'utf8')
}

function bun(cwd: string, args: string[], base?: string) {
  return spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, BASE_SHA: base, NO_COLOR: '1', FORCE_COLOR: '0' }
  })
}

function check(root: string, base?: string) {
  const result = bun(root, [CHECK_PATH], base)
  expect(result.stdout).toBe('')
  const messages = result.stderr
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const finding = JSON.parse(line) as { message: string }
      expect(finding).toMatchObject({
        schema: 1,
        check: CHECK,
        severity: 'error',
        agent_recovery_prompt: expect.any(String)
      })
      return finding.message
    })
  return { status: result.status, messages }
}

function compareCommands(root: string, base: string, expected: [number, number], checkBase?: string) {
  const tests = bun(join(root, 'harness/kernel'), ['test', 'tests/architecture.test.ts'])
  const comparison = bun(root, [RATCHET_PATH, '--compare-base', base])
  expect([tests.status, comparison.status], tests.stderr + comparison.stderr).toEqual(expected)
  const result = check(root, checkBase)
  expect(result.status, result.messages.join('\n')).toBe(expected.some((status) => status !== 0) ? 1 : 0)
  const refusals = comparison.status === 1 ? comparison.stderr.trimEnd().split('\n').filter(Boolean) : []
  for (const refusal of refusals) expect(result.messages.filter((message) => message === refusal)).toHaveLength(1)
  return { messages: result.messages, refusals }
}

describe('the structure check', () => {
  test(
    'passes an unchanged tree on repeated runs using the remote base',
    () => {
      const { root, base } = fixture()
      expect(compareCommands(root, base, [0, 0]).messages).toEqual([])
      expect(check(root)).toEqual({ status: 0, messages: [] })
    },
    FIXTURE_TIMEOUT
  )

  test(
    'reports a new role name both as a failed assertion and as base refusals',
    () => {
      const { root, base } = fixture()
      put(root, COUNTED, '// developer\nexport {}\n')
      commit(root)
      const { messages, refusals } = compareCommands(root, base, [1, 1])
      expect(refusals.length).toBeGreaterThan(1)
      expect(messages, messages.join('\n')).toHaveLength(refusals.length + 1)
      expect(messages[0]).toContain('every scanned file counts exactly its baseline entry')
      expect(messages[0]).toMatch(/Expected:|^- (?:Expected|\[)/m)
      expect(messages[0]).toContain(COUNTED)
    },
    FIXTURE_TIMEOUT
  )

  test(
    'reports base refusals when a raised count is committed with its baseline',
    () => {
      const { root, base } = fixture()
      put(root, COUNTED, '// developer\nexport {}\n')
      const entries = JSON.parse(baselineFor(root)) as Record<string, number>
      put(root, BASELINE, JSON.stringify({ ...entries, [COUNTED]: 1 }))
      const rows = JSON.parse(readFileSync(join(root, EXCEPTIONS), 'utf8')) as {
        file: string
        reason: string
        owner: string
      }[]
      put(root, EXCEPTIONS, JSON.stringify([...rows, { file: COUNTED, reason: 'Fixture', owner: 'Fixture' }]))
      const head = commit(root)
      git(root, ['update-ref', 'refs/remotes/origin/main', head])
      const { messages, refusals } = compareCommands(root, base, [0, 1], base)
      expect(messages).toEqual(refusals)
      expect(messages.some((message) => message.includes(COUNTED) && message.includes('counts 1, base 0'))).toBe(true)
    },
    FIXTURE_TIMEOUT
  )

  test(
    'reports each refusal for a new long import in a web application',
    () => {
      const { root, base } = fixture()
      put(root, WEB_APP, "import { value } from '../../../packages/example/value'\nexport { value }\n")
      commit(root)
      const { messages, refusals } = compareCommands(root, base, [0, 1])
      expect(messages).toEqual(refusals)
      expect(messages).toHaveLength(2)
      expect(messages[0]).toContain(WEB_APP)
      expect(messages[1]).toContain('base exceptions list does not allow it')
    },
    FIXTURE_TIMEOUT
  )

  test(
    'reports the test and expected rows when an exception names no counted file',
    () => {
      const { root, base } = fixture()
      const rows = JSON.parse(readFileSync(join(root, EXCEPTIONS), 'utf8')) as {
        file: string
        reason: string
        owner: string
      }[]
      put(root, EXCEPTIONS, JSON.stringify([...rows, { file: COUNTED, reason: 'Fixture', owner: 'Fixture' }]))
      commit(root)
      const { messages } = compareCommands(root, base, [1, 0])
      expect(messages, messages.join('\n')).toHaveLength(1)
      expect(messages[0]).toContain('every file the baseline counts has one exception row')
      expect(messages[0]).toMatch(/Expected:|^- (?:Expected|\[)/m)
      expect(messages[0]).toContain(COUNTED)
    },
    FIXTURE_TIMEOUT
  )

  test(
    'reports an unreadable explicit base even when the remote base is available',
    () => {
      const { root } = fixture()
      const result = compareCommands(root, 'missing-base', [0, 2], 'missing-base')
      expect(result.messages).toEqual([expect.stringContaining('base cannot be read')])
    },
    FIXTURE_TIMEOUT
  )

  test(
    'a test that needs more than five seconds passes',
    () => {
      const { root } = fixture()
      put(
        root,
        TEST_PATH,
        [
          "import { test } from 'bun:test'",
          "test('takes six seconds', async () => { await Bun.sleep(6_000) })",
          ''
        ].join('\n')
      )
      expect(check(root)).toEqual({ status: 0, messages: [] })
    },
    FIXTURE_TIMEOUT
  )

  test('fails when Bun exits successfully without a test verdict', () => {
    const { root, base } = fixture()
    put(root, TEST_PATH, 'process.exit(0)\n')
    expect(bun(join(root, 'harness/kernel'), ['test', 'tests/architecture.test.ts']).status).toBe(0)
    expect(bun(root, [RATCHET_PATH, '--compare-base', base]).status).toBe(0)
    expect(check(root)).toEqual({
      status: 1,
      messages: [
        expect.stringContaining(
          'bun test --timeout=30000 tests/architecture.test.ts from harness/kernel ended without an answer'
        )
      ]
    })
  })

  test(
    'keeps the reason Bun prints after a failed test with that test',
    () => {
      const { root } = fixture()
      put(
        root,
        TEST_PATH,
        [
          "import { expect, test } from 'bun:test'",
          "test('ends in time', async () => { await Bun.sleep(5_000) }, 50)",
          "test('holds the value', () => { expect(1).toBe(2) })",
          ''
        ].join('\n')
      )
      const { status, messages } = check(root)
      expect(status).toBe(1)
      expect(messages, messages.join('\n')).toHaveLength(2)
      expect(messages[0]).toStartWith('ends in time\n')
      expect(messages[0]).toContain('this test timed out after 50ms')
      expect(messages[0]).not.toContain('no assertion details')
      expect(messages[1]).toStartWith('holds the value\n')
      expect(messages[1]).toContain('Expected: 2')
      expect(messages[1]).not.toContain('timed out')
    },
    FIXTURE_TIMEOUT
  )

  test(
    'preserves a refusal for a counted file with a line break in its name',
    () => {
      const { root, base } = fixture()
      const file = 'apps/cli/src/commands/line\nbreak.ts'
      put(root, file, '// developer\nexport {}\n')
      commit(root)

      const comparison = bun(root, [RATCHET_PATH, '--compare-base', base])
      expect(comparison.status).toBe(1)
      const result = check(root)
      expect(result.status).toBe(1)
      const refusals = result.messages.slice(1)
      expect(refusals).toHaveLength(2)
      expect(refusals[0]).toStartWith(`${file}: counts 1, base 0`)
      expect(`${refusals.join('\n')}\n`).toBe(comparison.stderr)
    },
    FIXTURE_TIMEOUT
  )

  test(
    'reports an unreadable ownership map and still compares long imports',
    () => {
      const { root, base } = fixture()
      put(root, OWNERSHIP_MAP, '{')
      put(root, WEB_APP, "import { value } from '../../../packages/example/value'\nexport { value }\n")
      commit(root)

      expect(bun(root, [RATCHET_PATH, '--compare-base', base]).status).toBe(1)
      const result = check(root)
      expect(result.status).toBe(1)
      expect(result.messages.filter((message) => message.startsWith('The counted architecture comparison'))).toEqual([
        expect.stringContaining('ended without an answer')
      ])
      expect(result.messages.filter((message) => message.startsWith(`${WEB_APP} imports`))).toHaveLength(2)
    },
    FIXTURE_TIMEOUT
  )
})
