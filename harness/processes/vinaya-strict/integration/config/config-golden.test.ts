/**
 * The configuration golden: for every configuration in the corpus — the
 * repository's own `vinaya.config.json`, every tracked `vinaya.config*.json`
 * fixture, and every configuration value the configuration tests parse
 * (`fixtures/config-golden/corpus.json`) — whether the schema accepts it, the
 * exact issues and text it refuses with, the parsed value it accepts, and what
 * every exported resolver returns for it. `fixtures/config-golden/snapshot.json`
 * holds the recorded answer; this test fails on any difference, so a change to
 * how the schema is assembled can never change one accepted value, one refusal
 * or the order its issues are reported in.
 *
 * The answer is rendered by `config-golden.ts`, the one renderer the review
 * loop's `config-golden` generator also runs.
 *
 * `CONFIG_GOLDEN_WRITE=1` rewrites the snapshot from the current schema. It is
 * for a deliberate change to the configuration's behaviour, reviewed as one.
 */
import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { GOLDEN_DIR, GOLDEN_REPOSITORY_ROOT, renderConfigGolden, writeConfigGoldenSnapshot } from './config-golden.js'

const SNAPSHOT_PATH = join(GOLDEN_DIR, 'snapshot.json')

describe('the configuration module', () => {
  test('accepts named parts with file, folder and wildcard paths', async () => {
    const { VinayaConfigSchema } = await import('./compose.js')
    const riskyChanges = [{ name: 'Billing', paths: ['src/bill.ts', 'payments/', 'data/**/bill*'], person: 'octocat' }]
    expect(VinayaConfigSchema.parse({ riskyChanges })).toEqual({ riskyChanges })
  })

  test('its home and file names are unchanged', async () => {
    const { GLOBAL_CONFIG_PATH, GLOBAL_VINAYA_HOME, LOCAL_CONFIG_FILENAME } = await import('./compose.js')
    expect(GLOBAL_VINAYA_HOME).toBe(join(homedir(), '.vinaya'))
    expect(GLOBAL_CONFIG_PATH).toBe(join(homedir(), '.vinaya', 'config.json'))
    expect(LOCAL_CONFIG_FILENAME).toBe('vinaya.config.json')
  })

  test("installs Vinaya's composed loader as the provider kernel code reads through", async () => {
    const { GLOBAL_VINAYA_HOME, installVinayaConfigProvider, loadConfig } = await import('./compose.js')
    const { configProvider } = await import('@harness/kernel/config/loader/config-provider.js')
    installVinayaConfigProvider()
    expect(configProvider().homeDir).toBe(GLOBAL_VINAYA_HOME)
    expect(configProvider().loadConfig()).toEqual(loadConfig())
  })
})

describe('the composed configuration and `council.advisor`', () => {
  const full = { agent: 'codex', model: 'm-1', checkerModel: 'm-2', perDay: 4 }
  const issuesOf = async (advisor: object): Promise<string[]> => {
    const { VinayaConfigSchema } = await import('./compose.js')
    const parsed = VinayaConfigSchema.safeParse({ council: { advisor } })
    return parsed.success ? [] : parsed.error.issues.map((i) => i.message)
  }

  test('accepts the full setting', async () => {
    expect(await issuesOf(full)).toEqual([])
  })

  test('refuses a missing model, a limit of 0 and an unknown field by name', async () => {
    const { checkerModel: _dropped, ...noChecker } = full
    expect((await issuesOf(noChecker)).join()).toContain('council.advisor.checkerModel')
    expect((await issuesOf({ ...full, perDay: 0 })).join()).toContain('council.advisor.perDay')
    expect((await issuesOf({ ...full, everyDay: 1 })).join()).toContain('everyDay')
  })
})

describe('the configuration golden', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: GOLDEN_REPOSITORY_ROOT, encoding: 'utf-8' })
    .split('\0')
    .filter(Boolean)
  const current = renderConfigGolden(GOLDEN_REPOSITORY_ROOT, tracked)
  if (process.env.CONFIG_GOLDEN_WRITE === '1') writeConfigGoldenSnapshot(GOLDEN_REPOSITORY_ROOT, tracked, SNAPSHOT_PATH)
  const recorded = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf-8')) as Record<string, unknown>

  test('the configuration shape keeps its top-level keys, in order', () => {
    expect(current.shapeKeys).toEqual(recorded.shapeKeys)
  })

  test('every tracked configuration file is accepted, refused and resolved exactly as recorded', () => {
    expect(JSON.parse(JSON.stringify(current.files))).toEqual(recorded.files)
  })

  test('every configuration value the configuration tests parse is answered exactly as recorded', () => {
    expect(JSON.parse(JSON.stringify(current.corpus))).toEqual(recorded.corpus)
  })
})
