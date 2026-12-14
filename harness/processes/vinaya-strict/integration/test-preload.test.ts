/**
 * The shared test setup loads only what every test needs. A change to a Log SDK source file selects the tests that
 * load it, so the setup must reach the SDK through its custom-event entry alone and must not load the task Issue
 * validation module, which imports the event names.
 */
import { expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture'

const REPOSITORY = resolve(import.meta.dir, '../../../..')

/** Runs a test file that only lists the modules loaded so far, under the repository's bunfig preload; returns those paths. */
function loadedBySetup(): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-test-preload-'))
  try {
    const out = join(dir, 'loaded.json')
    const entry = join(dir, 'empty.test.ts')
    writeFileSync(
      entry,
      "import { it } from 'bun:test'\n" +
        "import { writeFileSync } from 'node:fs'\n" +
        `it('records what the setup loaded', () => writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(require.cache))))\n`
    )
    const result = spawnSyncBudgeted('bun', ['test', entry], {
      cwd: REPOSITORY,
      env: { ...process.env, NODE_ENV: 'test' },
      encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    return JSON.parse(readFileSync(out, 'utf8')) as string[]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const loaded = loadedBySetup()

it('the setup file alone loads one Log SDK source file, the custom-event contract', () => {
  const sdk = loaded.filter((path) => path.includes('packages/log-sdk/src/'))
  expect(sdk.map((path) => path.slice(path.indexOf('packages/log-sdk/src/')))).toEqual([
    'packages/log-sdk/src/contract/custom.ts'
  ])
})

it('the setup file alone does not load the task Issue validation module', () => {
  expect(loaded.filter((path) => path.endsWith('tools/task-contract/issue-validation.ts'))).toEqual([])
})
