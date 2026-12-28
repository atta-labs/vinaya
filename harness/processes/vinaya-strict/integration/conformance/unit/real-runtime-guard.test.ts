/**
 * Guard: no test in this suite may create or change a file under the REAL
 * per-repository runtime directory (`~/.vinaya/runtime/<owner>-<repo>`).
 * Leaks of that kind outlive the test run — they showed up as task folders
 * numbered like fixtures (9, 9001, 9201) that the start-up sweep then logged
 * forge errors for on every loop start.
 *
 * The whole-run check lives in `test-env-preload.ts` (an `afterAll` every test
 * process loads, so every CI shard and every local run fails on its own leak;
 * the real directory itself fails a run on a CI runner only). This
 * file is that observer's own test, plus a mid-run check whose TITLE names any
 * leaked path — a failing run's summary lists titles, not assertion output.
 */
import { describe, expect, it } from 'bun:test'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { spawnBudgetedAsync, spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import {
  BATCHES_DIRNAME,
  DRIVER_LOG_PATH,
  driverRanSincePrefixes,
  exemptPrefixes,
  failingLeaks,
  FORGE_SYNC_STATE_DIRNAME,
  isAgentHookState,
  isBatchesFolderPath,
  isBatchFolderPath,
  isForgeSyncState,
  isLocalCopyDeliveryState,
  isLogCacheReaderIndex,
  isPlanDraftsPath,
  isSanctionedAppend,
  isStatisticsStorePath,
  isTaskLaunchFile,
  isTaskSweepCtimeOnly,
  liveTaskPrefixes,
  PER_TASK_STORES,
  PLAN_DRAFTS_DIRNAME as GUARD_PLAN_DRAFTS_DIRNAME,
  SANCTIONED_APPEND_STREAMS,
  START_REQUEST_NAME,
  START_STDERR_LOG_NAME,
  STATISTICS_STORE_DIRNAME,
  touchedSince
} from '@harness/kernel/conformance/unit/real-runtime-guard-core'
import { TEST_TEMP_ROOT_ENV } from '@harness/kernel/conformance/unit/test-temp'
import { GATE_STREAM } from '@harness/kernel/gates/checks/runner'
import {
  JUNIT_CONFIGURED_ENV,
  JUNIT_REPORT_ENV,
  junitRunConfig
} from '@harness/kernel/gates/ring0-hooks/pre-push/junit-store'
import { CLI_OPERATION_STREAM } from '@harness/kernel/log/client/cli-operation-log'
import { type BatchScope, PLAN_DRAFTS_DIRNAME, runPath } from '@harness/kernel/run-paths'
import { STATISTICS_DIRNAME } from '@harness/kernel/telemetry/statistics/store'
import { refusalLedgerPath } from '@harness/workflow/executing/actions'
import { runWordsPath } from '@harness/workflow/executing/run-words'
import {
  generatedOutputEvidencePath,
  generatedOutputObservationsPath
} from '@harness/workflow/loops/dev-review/actions/live-developer-context'
import { writePlanDraft } from '@harness/workflow/tools/plan-draft/store'
import { emptyReviewState, writeReviewState } from '@harness/workflow/tools/plan-review/coordinator'

/** The CLI's own entry point, run from source as the shipped program runs it. */
const CLI_ENTRY = join(import.meta.dir, '..', '..', '..', '..', '..', '..', 'apps', 'cli', 'src', 'index.ts')

/** The CLI package folder and the repository root: the real folders whose Bun configuration names a shared report. */
const CLI_DIR = join(import.meta.dir, '../../../../../../apps/cli')
const REPO_ROOT = join(import.meta.dir, '../../../../../..')

/** This run's test-temp root, forwarded to every child: `stripVinayaEnv` drops it, and a child without it sweeps the shared one. */
const FORWARDED_TEST_TEMP: NodeJS.ProcessEnv = process.env[TEST_TEMP_ROOT_ENV]
  ? { [TEST_TEMP_ROOT_ENV]: process.env[TEST_TEMP_ROOT_ENV] }
  : {}

/**
 * How a child `bun test` started in a real package folder (or the repository root) runs: under a per-run copy of the
 * folder's Bun configuration whose JUnit path is `report`, in the test's own temp directory, with both JUnit variables
 * set after the environment is stripped — the one route that keeps the child's report out of the repository's git
 * directory and its shared report link folder. The run's test-temp root, which the stripping drops, is forwarded.
 */
function childTestRun(
  cwd: string,
  report: string,
  env: NodeJS.ProcessEnv
): { config: string[]; env: NodeJS.ProcessEnv } {
  const own = junitRunConfig(cwd, report)
  if (own === null) throw new Error(`${cwd}/bunfig.toml names no single JUnit report path`)
  expect(own.env).toEqual({ [JUNIT_REPORT_ENV]: report, [JUNIT_CONFIGURED_ENV]: report })
  return { config: own.args, env: { ...stripVinayaEnv(), ...FORWARDED_TEST_TEMP, ...env, ...own.env } }
}

/** Checks a child wrote its report where its own configuration named it: `report`, inside the test's temp directory. */
function expectOwnReport(config: string[], report: string, temp: string): void {
  expect(report.startsWith(`${temp}/`)).toBe(true)
  const file = config[0]?.slice('--config='.length) ?? ''
  expect(file.startsWith(`${temp}/`)).toBe(true)
  expect(readFileSync(file, 'utf8')).toContain(`junit = ${JSON.stringify(report)}`)
  expect(existsSync(report)).toBe(true)
}

/** A batch's scope on a fixture repository: the run paths module names its folder from it. */
const BATCH_SCOPE: BatchScope = { batch: 'some-tranche', repo: { owner: 'Acme', repo: 'Widgets' } }

/** The variable a CI runner sets, handed to a child test process to choose the CI rule for the real directory. */
const ON_CI: NodeJS.ProcessEnv = { GITHUB_ACTIONS: 'true' }

/** The process preload, as a child test process loads it. */
const PROCESS_PRELOAD = join(import.meta.dir, '..', '..', 'test-preload.ts')

/**
 * A child test process whose real runtime directory is a fixture (`root`), waiting while a separate process writes
 * `files`. `env` is added to the child's own: `ON_CI` or nothing chooses the rule under test.
 */
function besideWriter() {
  const home = mkdtempSync(join(tmpdir(), 'guard-home-'))
  const work = mkdtempSync(join(tmpdir(), 'guard-probe-'))
  const root = join(home, '.vinaya', 'runtime', 'o-r')
  const ready = join(work, 'ready')
  const go = join(work, 'go')
  const probe = join(work, 'probe.test.ts')
  writeFileSync(
    probe,
    `import { it } from 'bun:test'\nimport { existsSync, writeFileSync } from 'node:fs'\nit('waits while another process writes', async () => {\n  writeFileSync(${JSON.stringify(ready)}, 'x')\n  const until = Date.now() + 30000\n  while (!existsSync(${JSON.stringify(go)}) && Date.now() < until) await Bun.sleep(20)\n}, 40000)\n`
  )
  const run = async (files: string[], env: NodeJS.ProcessEnv) => {
    rmSync(ready, { force: true })
    rmSync(go, { force: true })
    rmSync(root, { recursive: true, force: true })
    mkdirSync(join(root, 'tasks-execution'), { recursive: true })
    // the core backdates its start by one second; the fixture tree must predate it
    Bun.sleepSync(1100)
    // Started, not awaited: the test process waits for `go` while the writer below runs beside it.
    const child = spawnBudgetedAsync(['bun', 'test', '--preload', PROCESS_PRELOAD, probe], {
      cwd: work,
      env: { ...stripVinayaEnv(), ...FORWARDED_TEST_TEMP, HOME: home, VINAYA_REPO: 'o/r', ...env }
    })
    try {
      const until = Date.now() + 15_000
      while (!existsSync(ready) && Date.now() < until) await Bun.sleep(20)
      expect(existsSync(ready)).toBe(true)
      // A separate process that starts and ends while the test process runs creates the folders and writes the files.
      const script = `const { mkdirSync, writeFileSync } = require('node:fs')\nconst { dirname } = require('node:path')\nfor (const f of ${JSON.stringify(files)}) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, 'x') }\n`
      const writer = spawnSyncBudgeted('bun', ['-e', script], { env: stripVinayaEnv(), encoding: 'utf8' })
      expect(writer.status).toBe(0)
    } finally {
      // Releases the test process even when a step above failed, so it never outlives this test.
      writeFileSync(go, 'x')
    }
    const out = await child
    return { status: out.status, output: `${out.stdout}${out.stderr}` }
  }
  return { home, work, root, run }
}

/** A child test process running `body` as its one test, its real runtime directory a fixture under `home`. */
function probeRun(
  home: string,
  work: string,
  body: string[],
  env: NodeJS.ProcessEnv = {}
): { status: number; output: string } {
  const probe = join(work, 'probe.test.ts')
  writeFileSync(
    probe,
    [
      "import { it } from 'bun:test'",
      "import { execFileSync, spawn, spawnSync } from 'node:child_process'",
      "it('probe', async () => {",
      ...body,
      '})',
      ''
    ].join('\n')
  )
  const out = spawnSyncBudgeted('bun', ['test', '--preload', PROCESS_PRELOAD, probe], {
    cwd: work,
    env: { ...stripVinayaEnv(), ...FORWARDED_TEST_TEMP, HOME: home, VINAYA_REPO: 'o/r', ...env },
    encoding: 'utf8'
  })
  return { status: out.status, output: `${out.stdout}${out.stderr}` }
}

/** Taken at module load so the test's own TITLE names the leaked paths. */
const leakedAtLoad = failingLeaks(process.env)
const TITLE = 'no test so far has written into the real runtime directory'
const title = leakedAtLoad.length > 0 ? `${TITLE} — LEAKED: ${leakedAtLoad.join(' ').slice(0, 800)}` : TITLE

describe('real runtime directory guard', () => {
  it(title, () => {
    expect(failingLeaks(process.env)).toEqual([])
  })

  it('detects a write newer than the cutoff and ignores exempt paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      mkdirSync(join(root, 'tasks-execution', '7'), { recursive: true })
      mkdirSync(join(root, 'tasks-execution', '9'), { recursive: true })
      writeFileSync(join(root, 'tasks-execution', '7', 'a'), 'x')
      writeFileSync(join(root, 'tasks-execution', '9', 'b'), 'x')
      const found = touchedSince(root, Date.now() - 60_000, [join('tasks-execution', '7')])
      expect(found).toContain(join('tasks-execution', '9', 'b'))
      expect(found.some((p) => p.startsWith(join('tasks-execution', '7')))).toBe(false)
      expect(touchedSince(root, Date.now() + 60_000, [])).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("ignores a reader's touch of the log cache's shared-memory index, never a write to the cache itself", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const cache = join(root, 'logs-cache')
      mkdirSync(cache)
      for (const name of ['cache.sqlite', 'cache.sqlite-shm', 'cache.sqlite-wal']) writeFileSync(join(cache, name), 'x')
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // Another process on the host only reads the cache: SQLite updates its index file.
      writeFileSync(join(cache, 'cache.sqlite-shm'), 'y')
      expect(touchedSince(root, since, [])).toEqual([])
      // A write reaches the write-ahead log, which stays judged.
      writeFileSync(join(cache, 'cache.sqlite-wal'), 'y')
      expect(touchedSince(root, since, [])).toEqual([join('logs-cache', 'cache.sqlite-wal')])
      expect(isLogCacheReaderIndex(join('logs-cache', 'cache.sqlite-shm'))).toBe(true)
      expect(isLogCacheReaderIndex(join('logs-cache', 'cache.sqlite'))).toBe(false)
      expect(isLogCacheReaderIndex(join('tasks-execution', 'logs-cache', 'cache.sqlite-shm'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("ignores another process's delivery state of a local copy, never a record written into the copy", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const folder = join(root, 'logs', 'acme-widgets')
      mkdirSync(folder, { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // Another process on the host delivers the repository's local copy: its receipts and staged lines.
      mkdirSync(join(folder, '.otlp-delivery', 'staged'), { recursive: true })
      writeFileSync(join(folder, '.otlp-delivery', 'line.sent'), 'x')
      writeFileSync(join(folder, '.otlp-delivery', 'staged', 'line.json'), 'x')
      expect(touchedSince(root, since, [])).toEqual([])
      // A record a test writes into the copy, under a name no segment carries, stays judged.
      writeFileSync(join(folder, 'stray.jsonl'), 'y')
      expect(touchedSince(root, since, [])).toEqual([join('logs', 'acme-widgets', 'stray.jsonl')])
      expect(isLocalCopyDeliveryState(join('logs', 'acme-widgets', '.otlp-delivery', 'line.sent'))).toBe(true)
      expect(isLocalCopyDeliveryState(join('tasks-execution', 'acme-widgets', '.otlp-delivery', 'x'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("ignores an agent session's hook state, never a record written into the copy", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const folder = join(root, 'logs', 'acme-widgets')
      mkdirSync(folder, { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // A Claude Code session working in the repository rewrites its hook state on each action, mid-run.
      mkdirSync(join(folder, '.hook-state', 'claude-code-abc.locks'), { recursive: true })
      writeFileSync(join(folder, '.hook-state', 'claude-code-abc.json'), 'x')
      expect(touchedSince(root, since, [])).toEqual([])
      writeFileSync(join(folder, 'stray.jsonl'), 'y')
      expect(touchedSince(root, since, [])).toEqual([join('logs', 'acme-widgets', 'stray.jsonl')])
      expect(isAgentHookState(join('logs', 'acme-widgets', '.hook-state', 'claude-code-abc.json'))).toBe(true)
      expect(isAgentHookState(join('tasks-execution', 'acme-widgets', '.hook-state', 'x'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('skips the delivery folder and accepts segments without a stat, over 20,000 of each', async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const folder = join(root, 'logs', 'acme-widgets')
      const delivery = join(folder, '.otlp-delivery')
      mkdirSync(delivery, { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      for (let i = 0; i < 20_000; i++) {
        writeFileSync(join(delivery, `receipt-${i}.sent`), 'x')
        writeFileSync(join(folder, `run~writer~${String(i).padStart(12, '0')}.logs.jsonl`), 'x')
      }
      writeFileSync(join(folder, 'stray.jsonl'), 'y')
      // A symlink named like a segment is judged like any path: by its own times.
      symlinkSync(join(root, 'target'), join(folder, `run~writer~${'9'.repeat(12)}.traces.jsonl`))
      const statted: string[] = []
      const counting = ((path: string, ...rest: unknown[]) => {
        statted.push(path)
        return (lstatSync as (...a: unknown[]) => unknown)(path, ...rest)
      }) as typeof lstatSync
      const found = touchedSince(root, since, [], [], counting)
      expect(statted.filter((p) => p.includes('.otlp-delivery'))).toEqual([])
      expect(statted.filter((p) => /~\d{12}\.(logs|traces)\.jsonl$/.test(p) && !p.includes('9'.repeat(12)))).toEqual([])
      expect(found.sort()).toEqual(
        [
          join('logs', 'acme-widgets', 'stray.jsonl'),
          join('logs', 'acme-widgets', `run~writer~${'9'.repeat(12)}.traces.jsonl`)
        ].sort()
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("ignores a Planner's stored draft and review state, never a file beside the plan drafts folder", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      mkdirSync(join(root, 'tasks-execution'), { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // The folder is born during the run, as are the tranche's folder, both stored files and their staging files.
      writePlanDraft(root, { tranche: 'new-plan' } as unknown as Parameters<typeof writePlanDraft>[1])
      writeReviewState(root, emptyReviewState('new-plan'))
      const tranche = join(root, PLAN_DRAFTS_DIRNAME, 'new-plan')
      writeFileSync(join(tranche, `draft.json.${process.pid}.tmp`), 'x')
      writeFileSync(join(tranche, `review-state.json.${process.pid}.tmp`), 'x')
      expect(touchedSince(root, since, [])).toEqual([])
      // A sibling whose name only starts the same way, and a task folder, stay judged.
      mkdirSync(join(root, `${PLAN_DRAFTS_DIRNAME}-old`))
      writeFileSync(join(root, `${PLAN_DRAFTS_DIRNAME}-old`, 'x'), 'y')
      writeFileSync(join(root, 'tasks-execution', 'stray'), 'y')
      expect(touchedSince(root, since, []).sort()).toEqual(
        [`${PLAN_DRAFTS_DIRNAME}-old`, join(`${PLAN_DRAFTS_DIRNAME}-old`, 'x'), join('tasks-execution', 'stray')].sort()
      )
      expect(isPlanDraftsPath(join(PLAN_DRAFTS_DIRNAME, 'new-plan', 'draft.json'))).toBe(true)
      expect(isPlanDraftsPath(join('tasks-execution', PLAN_DRAFTS_DIRNAME, 'x'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("holds the plan drafts folder's name equal to the run paths module's", () => {
    expect(GUARD_PLAN_DRAFTS_DIRNAME).toBe(PLAN_DRAFTS_DIRNAME)
  })

  it("ignores a stats run's store, never a sibling whose name only starts the same way", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      mkdirSync(join(root, 'tasks-execution'), { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // The store's folder is born during the run, with a nested folder and files in it.
      mkdirSync(join(root, STATISTICS_STORE_DIRNAME, 'runs'), { recursive: true })
      writeFileSync(join(root, STATISTICS_STORE_DIRNAME, 'index.json'), 'x')
      writeFileSync(join(root, STATISTICS_STORE_DIRNAME, 'runs', 'a.json'), 'x')
      expect(touchedSince(root, since, [])).toEqual([])
      mkdirSync(join(root, `${STATISTICS_STORE_DIRNAME}-old`))
      writeFileSync(join(root, `${STATISTICS_STORE_DIRNAME}-old`, 'x'), 'y')
      expect(touchedSince(root, since, []).sort()).toEqual(
        [`${STATISTICS_STORE_DIRNAME}-old`, join(`${STATISTICS_STORE_DIRNAME}-old`, 'x')].sort()
      )
      expect(isStatisticsStorePath(join(STATISTICS_STORE_DIRNAME, 'runs', 'a.json'))).toBe(true)
      expect(isStatisticsStorePath(join('tasks-execution', STATISTICS_STORE_DIRNAME, 'x'))).toBe(false)
      // A regular file named like the store, directly under the runtime directory, is not the store.
      rmSync(join(root, STATISTICS_STORE_DIRNAME), { recursive: true, force: true })
      writeFileSync(join(root, STATISTICS_STORE_DIRNAME), 'y')
      expect(touchedSince(root, since, [])).toContain(STATISTICS_STORE_DIRNAME)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("holds the statistics store's folder name equal to the statistics store's", () => {
    expect(STATISTICS_STORE_DIRNAME).toBe(STATISTICS_DIRNAME)
  })

  it("ignores a batch's own files, also in folders born during the run, never a file above its folder or beside it", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      mkdirSync(join(root, 'tasks-execution'), { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // The batches folder, the owner's, the repository's and the tranche's are all born during the run.
      const record = runPath(root, BATCH_SCOPE, { area: 'task', file: 'batch.json' })
      const completion = runPath(root, BATCH_SCOPE, { area: 'task', file: 'completed.json' })
      const control = runPath(root, BATCH_SCOPE, { area: 'control', file: 'batch-process.json' })
      mkdirSync(dirname(control), { recursive: true })
      for (const file of [record, completion, control, `${control}.move-1-staging`]) writeFileSync(file, 'x')
      // A completed batch's folder, set aside beside the tranche's under its own name.
      const tranche = runPath(root, BATCH_SCOPE, { area: 'task' })
      mkdirSync(`${tranche}.completed-b1`)
      writeFileSync(join(`${tranche}.completed-b1`, 'batch.json'), 'x')
      expect(touchedSince(root, since, [])).toEqual([])
      // A file above the tranche's folder, a sibling whose name only starts the same way, and a task folder stay judged.
      const repository = dirname(tranche)
      const owner = dirname(repository)
      const batches = dirname(owner)
      for (const folder of [batches, owner, repository]) writeFileSync(join(folder, 'stray'), 'y')
      mkdirSync(join(root, `${BATCHES_DIRNAME}-old`))
      writeFileSync(join(root, `${BATCHES_DIRNAME}-old`, 'x'), 'y')
      writeFileSync(join(root, 'tasks-execution', 'stray'), 'y')
      expect(touchedSince(root, since, []).sort()).toEqual(
        [
          relative(root, join(batches, 'stray')),
          relative(root, join(owner, 'stray')),
          relative(root, join(repository, 'stray')),
          `${BATCHES_DIRNAME}-old`,
          join(`${BATCHES_DIRNAME}-old`, 'x'),
          join('tasks-execution', 'stray')
        ].sort()
      )
      // A regular file named like the folder, directly under the runtime directory, is not the batches folder.
      rmSync(batches, { recursive: true, force: true })
      writeFileSync(batches, 'y')
      expect(touchedSince(root, since, [])).toContain(BATCHES_DIRNAME)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('holds the batch folder the check accepts equal to the one the run paths module gives a batch', () => {
    const root = join(tmpdir(), 'real-runtime-guard-unwritten')
    const tranche = relative(root, runPath(root, BATCH_SCOPE, { area: 'task' }))
    expect(tranche.split(sep)[0]).toBe(BATCHES_DIRNAME)
    expect(tranche.split(sep)).toHaveLength(4)
    expect(isBatchesFolderPath(tranche)).toBe(true)
    for (const file of [
      runPath(root, BATCH_SCOPE, { area: 'task', file: 'batch.json' }),
      runPath(root, BATCH_SCOPE, { area: 'task', file: 'completed.json' }),
      runPath(root, BATCH_SCOPE, { area: 'control', file: 'batch-process.json' })
    ])
      expect(isBatchFolderPath(relative(root, file))).toBe(true)
    expect(isBatchFolderPath(join(dirname(tranche), 'stray'))).toBe(false)
  })

  it('a child that would use the real runtime directory is given the trap', () => {
    const home = mkdtempSync(join(tmpdir(), 'guard-home-'))
    const work = mkdtempSync(join(tmpdir(), 'guard-probe-'))
    try {
      const own = join(work, 'own-runtime')
      const real = { HOME: home, VINAYA_REPO: 'o/r' }
      const cases: Record<string, { env: Record<string, string>; cwd?: string }> = {
        named: { env: real },
        emptyRuntimeDir: { env: { ...real, VINAYA_RUNTIME_DIR: '' } },
        noHome: { env: { VINAYA_REPO: 'o/r' } },
        inCheckout: { env: { HOME: home }, cwd: REPO_ROOT },
        ownRuntimeDir: { env: { ...real, VINAYA_RUNTIME_DIR: own } },
        fixtureHome: { env: { ...real, HOME: work } },
        otherRepository: { env: { HOME: home, VINAYA_REPO: 'other/repository' }, cwd: REPO_ROOT },
        outsideCheckout: { env: { HOME: home }, cwd: work }
      }
      const out = probeRun(home, work, [
        `  const cases = ${JSON.stringify(cases)}`,
        // The shell expands this, not the probe: split so it does not read as a template placeholder.
        `  const args = ['-c', 'echo ${'$'}{VINAYA_RUNTIME_DIR-unset}']`,
        '  const seen = {}',
        '  for (const [name, options] of Object.entries(cases)) {',
        "    const piped = { ...options, encoding: 'utf8' }",
        '    seen[name] = [',
        "      Bun.spawnSync(['/bin/sh', ...args], options).stdout.toString(),",
        "      Bun.spawnSync({ cmd: ['/bin/sh', ...args], ...options }).stdout.toString(),",
        "      await new Response(Bun.spawn(['/bin/sh', ...args], { ...options, stdout: 'pipe' }).stdout).text(),",
        "      spawnSync('/bin/sh', args, piped).stdout,",
        "      execFileSync('/bin/sh', args, piped),",
        '      await new Promise((done) => {',
        "        const child = spawn('/bin/sh', args, options)",
        "        let text = ''",
        "        child.stdout.on('data', (chunk) => (text += chunk))",
        "        child.on('close', () => done(text))",
        '      })',
        '    ].map((value) => value.trim())',
        '  }',
        "  console.log('SEEN=' + JSON.stringify({ own: process.env.VINAYA_RUNTIME_DIR, seen }))"
      ])
      expect(out.status).toBe(0)
      const { own: testOwn, seen } = JSON.parse(out.output.match(/SEEN=(.+)/)?.[1] as string) as {
        own: string
        seen: Record<string, string[]>
      }
      const trap = seen.named?.[0] as string
      expect(trap).toContain('vinaya-test-trap-')
      expect(trap).not.toBe(testOwn)
      for (const name of ['named', 'emptyRuntimeDir', 'noHome', 'inCheckout'])
        expect({ name, seen: seen[name] }).toEqual({ name, seen: Array(6).fill(trap) })
      expect(seen.ownRuntimeDir).toEqual(Array(6).fill(own))
      for (const name of ['fixtureHome', 'otherRepository', 'outsideCheckout'])
        expect({ name, seen: seen[name] }).toEqual({ name, seen: Array(6).fill('unset') })
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)

  it('fails a test process whose child wrote into the trap, naming the path', () => {
    const home = mkdtempSync(join(tmpdir(), 'guard-home-'))
    const work = mkdtempSync(join(tmpdir(), 'guard-probe-'))
    try {
      const root = join(home, '.vinaya', 'runtime', 'o-r')
      mkdirSync(root, { recursive: true })
      const folder = '"$VINAYA_RUNTIME_DIR/tasks-execution/9"'
      const write = `mkdir -p ${folder} && echo x > ${folder}/state`
      const env = `{ HOME: ${JSON.stringify(home)}, VINAYA_REPO: 'o/r', PATH: process.env.PATH }`
      const out = probeRun(home, work, [`  execFileSync('/bin/sh', ['-c', ${JSON.stringify(write)}], { env: ${env} })`])
      expect(out.status).not.toBe(0)
      expect(out.output).toContain('(trapped): ')
      expect(out.output).toContain(join('tasks-execution', '9', 'state'))
      expect(existsSync(join(root, 'tasks-execution'))).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)

  it('the mid-run check sees a trapped write everywhere, and a real-directory write on a CI runner only', () => {
    const home = mkdtempSync(join(tmpdir(), 'guard-home-'))
    const work = mkdtempSync(join(tmpdir(), 'guard-probe-'))
    try {
      const core = join(import.meta.dir, '../../../../../kernel/conformance/unit/real-runtime-guard-core.ts')
      const root = join(home, '.vinaya', 'runtime', 'o-r')
      const trapWrite = 'echo x > "$VINAYA_RUNTIME_DIR/trapped-file"'
      const midRun = (env: NodeJS.ProcessEnv) => {
        rmSync(root, { recursive: true, force: true })
        mkdirSync(root, { recursive: true })
        // the core backdates its start by one second; the fixture directory must predate it
        Bun.sleepSync(1100)
        const out = probeRun(
          home,
          work,
          [
            `  execFileSync('/bin/sh', ['-c', ${JSON.stringify(trapWrite)}], { env: { VINAYA_REPO: 'o/r' } })`,
            `  execFileSync('/bin/sh', ['-c', ${JSON.stringify(`echo x > '${join(root, 'real-file')}'`)}])`,
            `  const { failingLeaks } = await import(${JSON.stringify(core)})`,
            "  console.log('MIDRUN=' + JSON.stringify(failingLeaks(process.env)))"
          ],
          env
        )
        return JSON.parse(out.output.match(/MIDRUN=(.+)/)?.[1] as string) as string[]
      }
      expect(midRun({})).toEqual(['trap:trapped-file'])
      expect(midRun(ON_CI)).toEqual(['trap:trapped-file', 'real-file'])
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)

  it('passes a child whose only trapped write is exempt, and still names an empty folder it left', () => {
    const home = mkdtempSync(join(tmpdir(), 'guard-home-'))
    const work = mkdtempSync(join(tmpdir(), 'guard-probe-'))
    try {
      const env = "{ VINAYA_REPO: 'o/r', PATH: process.env.PATH }"
      const run = (script: string) =>
        probeRun(home, work, [`  execFileSync('/bin/sh', ['-c', ${JSON.stringify(script)}], { env: ${env} })`])
      const output = '"$VINAYA_RUNTIME_DIR/tasks-execution/unscoped/output"'
      const hooks = '"$VINAYA_RUNTIME_DIR/logs/o-r/.hook-state"'
      const exempt = run(
        `mkdir -p ${output} ${hooks} && echo x > ${output}/test-run-cache.json && echo x > ${hooks}/session.json`
      )
      expect(exempt.output).not.toContain('(trapped)')
      expect(exempt.status).toBe(0)
      const empty = run(`mkdir -p ${output}`)
      expect(empty.status).not.toBe(0)
      expect(empty.output).toContain(`(trapped): ${join('tasks-execution', 'unscoped', 'output')}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)

  it('passes a test process while another process writes the real runtime directory, warning in one line', async () => {
    const { home, work, root, run } = besideWriter()
    try {
      const out = await run([join(root, 'foreign-file')], {})
      expect(out.status).toBe(0)
      const warnings = out.output.split('\n').filter((line) => line.includes('not attributed to this run'))
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('foreign-file')
      expect(out.output).not.toContain('tests wrote into the real runtime directory')
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 90_000)

  it('on a CI runner the real runtime directory is still read, and a foreign file fails the test process', async () => {
    const { home, work, root, run } = besideWriter()
    try {
      const out = await run([join(root, 'foreign-file')], ON_CI)
      expect(out.status).not.toBe(0)
      expect(out.output).toContain('tests wrote into the real runtime directory: foreign-file')
      expect(out.output).not.toContain('not attributed to this run')
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 90_000)

  // The preload's own end-of-run check, in a child test process, while a separate process writes a batch's files.
  it("passes a test process while another process writes a batch's files, and fails one that writes above them", async () => {
    const { home, work, root, run } = besideWriter()
    const scope: BatchScope = { batch: 'some-tranche', repo: { owner: 'o', repo: 'r' } }
    try {
      const batchFiles = [
        runPath(root, scope, { area: 'task', file: 'batch.json' }),
        runPath(root, scope, { area: 'task', file: 'completed.json' }),
        runPath(root, scope, { area: 'control', file: 'batch-process.json' })
      ]
      const passed = await run(batchFiles, ON_CI)
      expect(passed.output).not.toContain('tests wrote into the real runtime directory')
      expect(passed.status).toBe(0)
      const above = join(dirname(runPath(root, scope, { area: 'task' })), 'stray')
      const failed = await run([...batchFiles, above], ON_CI)
      expect(failed.status).not.toBe(0)
      expect(failed.output).toContain(`tests wrote into the real runtime directory: ${relative(root, above)}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 90_000)

  it("ignores a forge sync's state one repository below logs, never a .forge-sync folder at another depth", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const folder = join(root, 'logs', 'acme-widgets')
      mkdirSync(join(folder, 'x'), { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      mkdirSync(join(folder, FORGE_SYNC_STATE_DIRNAME, 'runs'), { recursive: true })
      writeFileSync(join(folder, FORGE_SYNC_STATE_DIRNAME, 'cursor.json'), 'x')
      writeFileSync(join(folder, FORGE_SYNC_STATE_DIRNAME, 'runs', 'r.json'), 'x')
      expect(touchedSince(root, since, [])).toEqual([])
      // The same name directly under `logs`, or two folders below it, stays judged.
      mkdirSync(join(root, 'logs', FORGE_SYNC_STATE_DIRNAME))
      writeFileSync(join(root, 'logs', FORGE_SYNC_STATE_DIRNAME, 'a'), 'y')
      mkdirSync(join(folder, 'x', FORGE_SYNC_STATE_DIRNAME))
      writeFileSync(join(folder, 'x', FORGE_SYNC_STATE_DIRNAME, 'b'), 'y')
      expect(touchedSince(root, since, []).sort()).toEqual(
        [
          join('logs', FORGE_SYNC_STATE_DIRNAME),
          join('logs', FORGE_SYNC_STATE_DIRNAME, 'a'),
          join('logs', 'acme-widgets', 'x', FORGE_SYNC_STATE_DIRNAME),
          join('logs', 'acme-widgets', 'x', FORGE_SYNC_STATE_DIRNAME, 'b')
        ].sort()
      )
      expect(isForgeSyncState(join('logs', 'acme-widgets', FORGE_SYNC_STATE_DIRNAME, 'cursor.json'))).toBe(true)
      expect(isForgeSyncState(join('logs', FORGE_SYNC_STATE_DIRNAME, 'a'))).toBe(false)
      expect(isForgeSyncState(join('tasks-execution', 'acme-widgets', FORGE_SYNC_STATE_DIRNAME, 'a'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("holds the forge-sync state folder's name equal to the forge sync's own declaration", () => {
    const sync = readFileSync(join(REPO_ROOT, 'packages', 'log-sdk', 'src', 'forge', 'sync.ts'), 'utf-8')
    expect(sync).toContain(`const STATE_DIR = '${FORGE_SYNC_STATE_DIRNAME}'`)
  })

  it("ignores a task launch's two early files and the folders born to hold them, never another file beside them", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      mkdirSync(join(root, 'logs'), { recursive: true })
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // A launch on a host with no `tasks-execution` yet: every folder on the way is born during the run.
      const control = join(root, 'tasks-execution', 'unscoped', 'control')
      const output = join(root, 'tasks-execution', '2685', 'output')
      mkdirSync(control, { recursive: true })
      mkdirSync(output, { recursive: true })
      writeFileSync(join(control, `${START_REQUEST_NAME.prefix}abc123${START_REQUEST_NAME.suffix}`), '{}')
      writeFileSync(join(output, `${START_STDERR_LOG_NAME.prefix}abc123${START_STDERR_LOG_NAME.suffix}`), '')
      expect(touchedSince(root, since, [])).toEqual([])
      // Every other file in those folders, or a launch name at another depth, is judged on its own path.
      writeFileSync(join(control, 'other.json'), 'y')
      writeFileSync(join(output, 'stray.log'), 'y')
      writeFileSync(join(root, 'tasks-execution', '2685', `${START_REQUEST_NAME.prefix}x.json`), 'y')
      mkdirSync(join(root, 'tasks-execution', '9', 'control'), { recursive: true })
      writeFileSync(join(root, 'tasks-execution', '9', 'control', `${START_REQUEST_NAME.prefix}x.json`), 'y')
      writeFileSync(join(control, `${START_STDERR_LOG_NAME.prefix}x${START_STDERR_LOG_NAME.suffix}`), 'y')
      expect(touchedSince(root, since, []).sort()).toEqual(
        [
          join('tasks-execution', 'unscoped', 'control', 'other.json'),
          join(
            'tasks-execution',
            'unscoped',
            'control',
            `${START_STDERR_LOG_NAME.prefix}x${START_STDERR_LOG_NAME.suffix}`
          ),
          join('tasks-execution', '2685', 'output', 'stray.log'),
          join('tasks-execution', '2685', `${START_REQUEST_NAME.prefix}x.json`),
          join('tasks-execution', '9'),
          join('tasks-execution', '9', 'control'),
          join('tasks-execution', '9', 'control', `${START_REQUEST_NAME.prefix}x.json`)
        ].sort()
      )
      expect(isTaskLaunchFile(join('tasks-execution', 'unscoped', 'control', 'start-request-abc.json'))).toBe(true)
      expect(isTaskLaunchFile(join('tasks-execution', '2685', 'output', 'task-start-abc.stderr.log'))).toBe(true)
      expect(isTaskLaunchFile(join('tasks-execution', 'unscoped', 'control', 'start-request-abc.json.tmp'))).toBe(false)
      expect(isTaskLaunchFile(join('tasks-execution', '2685', 'output', 'x', 'task-start-abc.stderr.log'))).toBe(false)
      expect(isTaskLaunchFile(join('tasks-execution', '2685', 'output', 'task-start-.stderr.log'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("ignores a task sweep's ctime-only change inside a task's folder, never a moved mtime or a ctime change elsewhere", async () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const files = [
        join('engine-runs', '9', 'checkpoint.json'),
        join('tasks-execution', '9', 'output', 'run.log'),
        join('tasks-execution', 'swept.json'),
        join('statistics-old', 'x')
      ]
      for (const rel of files) {
        mkdirSync(join(root, rel, '..'), { recursive: true })
        writeFileSync(join(root, rel), 'x')
      }
      await Bun.sleep(30)
      const since = Date.now()
      await Bun.sleep(30)
      // The sweep unlocks each file: its ctime moves, its mtime stays before the run.
      for (const rel of files) chmodSync(join(root, rel), 0o600)
      for (const rel of files) expect(lstatSync(join(root, rel)).mtimeMs).toBeLessThan(since)
      expect(touchedSince(root, since, []).sort()).toEqual(
        [join('tasks-execution', 'swept.json'), join('statistics-old', 'x')].sort()
      )
      // A file in a task's folder whose mtime moved is still flagged.
      writeFileSync(join(root, 'engine-runs', '9', 'checkpoint.json'), 'y')
      expect(touchedSince(root, since, [])).toContain(join('engine-runs', '9', 'checkpoint.json'))
      expect(isTaskSweepCtimeOnly(join('tasks-execution', '9', 'output', 'run.log'))).toBe(true)
      expect(isTaskSweepCtimeOnly(join('tasks-execution', 'swept.json'))).toBe(false)
      expect(isTaskSweepCtimeOnly(join('logs', '9', 'x'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("holds the launch files' names equal to the task launch's own", () => {
    const start = readFileSync(
      join(REPO_ROOT, 'harness', 'processes', 'vinaya-strict', 'loops', 'dev-review', 'run-control', 'start.ts'),
      'utf-8'
    )
    expect(start).toContain(`const START_RECORD_PREFIX = '${START_REQUEST_NAME.prefix}'`)
    expect(start).toContain(`const START_RECORD_SUFFIX = '${START_REQUEST_NAME.suffix}'`)
    expect(start).toContain(
      `file: \`${START_STDERR_LOG_NAME.prefix}\${meta.requestId}${START_STDERR_LOG_NAME.suffix}\``
    )
  })

  it('does not flag a directory whose only change is an exempt entry added inside it', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      mkdirSync(join(root, 'tasks-execution', 'old'), { recursive: true })
      const cutoff = Date.now() + 1000
      Bun.sleepSync(1100)
      mkdirSync(join(root, 'tasks-execution', '7'))
      writeFileSync(join(root, 'tasks-execution', '7', 'a'), 'x')
      expect(touchedSince(root, cutoff, [join('tasks-execution', '7')])).toEqual([])
      // the same directory created after the cutoff, not exempt, is flagged
      expect(touchedSince(root, cutoff, [])).toEqual([join('tasks-execution', '7'), join('tasks-execution', '7', 'a')])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exempts a task whose lock names a running process, not one whose pid is dead', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      // an unused pid: spawn-and-reap a child, whose pid is then free
      const dead = Bun.spawnSync(['true']).pid
      const lock = (pid: number) => JSON.stringify({ pid, startedAt: new Date().toISOString(), token: 't' })
      for (const [task, pid] of [
        ['live', process.pid],
        ['stale', dead]
      ] as const) {
        mkdirSync(join(root, 'tasks-execution', task), { recursive: true })
        mkdirSync(join(root, 'logs', 'owner-repo'), { recursive: true })
        writeFileSync(join(root, 'tasks-execution', task, 'driver.pid.json'), lock(pid))
        writeFileSync(join(root, 'tasks-execution', task, 'state'), 'x')
        writeFileSync(join(root, 'logs', `${task}.ndjson`), 'x')
        writeFileSync(join(root, 'logs', 'owner-repo', `${task}.ndjson`), 'x')
        mkdirSync(join(root, 'engine-runs', task), { recursive: true })
        writeFileSync(join(root, 'engine-runs', task, 'checkpoints.sqlite'), 'x')
      }
      writeFileSync(join(root, 'logs', 'other.ndjson'), 'x')
      const found = touchedSince(root, Date.now() - 60_000, [])
      expect(found.some((p) => p.includes('live'))).toBe(false)
      expect(found).toContain(join('tasks-execution', 'stale', 'state'))
      expect(found).toContain(join('logs', 'stale.ndjson'))
      expect(found).toContain(join('logs', 'owner-repo', 'stale.ndjson'))
      expect(found).toContain(join('logs', 'other.ndjson'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exempts a launched task with no lock whose run record names a running process, not one whose process ended', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const dead = Bun.spawnSync(['true']).pid
      mkdirSync(join(root, 'logs', 'owner-repo'), { recursive: true })
      for (const [task, pids] of [
        ['launched', [dead, process.pid]],
        ['gone', [dead]]
      ] as const) {
        const runDir = join(root, 'tasks-execution', task, 'control', 'run')
        mkdirSync(runDir, { recursive: true })
        for (const [i, pid] of pids.entries()) {
          writeFileSync(join(runDir, `bg-${task}-${i}.json`), JSON.stringify({ pid }))
        }
        writeFileSync(join(root, 'tasks-execution', task, 'request'), 'x')
        writeFileSync(join(root, 'logs', `${task}.ndjson`), 'x')
        writeFileSync(join(root, 'logs', 'owner-repo', `${task}.ndjson`), 'x')
        mkdirSync(join(root, 'engine-runs', task), { recursive: true })
        writeFileSync(join(root, 'engine-runs', task, 'checkpoints.sqlite'), 'x')
      }
      writeFileSync(join(root, 'tasks-execution', 'torn.json'), '{')
      writeFileSync(join(root, 'stray'), 'x')
      const found = touchedSince(root, Date.now() - 60_000, [])
      expect(found.some((p) => p.includes('launched'))).toBe(false)
      expect(found).toContain(join('tasks-execution', 'gone', 'request'))
      expect(found).toContain(join('tasks-execution', 'gone', 'control', 'run', 'bg-gone-0.json'))
      expect(found).toContain(join('logs', 'gone.ndjson'))
      expect(found).toContain(join('logs', 'owner-repo', 'gone.ndjson'))
      expect(found).toContain(join('engine-runs', 'gone', 'checkpoints.sqlite'))
      expect(found).toContain('stray')
      expect(liveTaskPrefixes(root)).toContain(join('tasks-execution', 'launched'))
      expect(liveTaskPrefixes(root)).not.toContain(join('tasks-execution', 'gone'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exempts a task whose loop was live at start and then ended, not one never live', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const dead = Bun.spawnSync(['true']).pid
      const lock = (pid: number) => JSON.stringify({ pid, startedAt: new Date().toISOString(), token: 't' })
      const lockPath = (task: string) => join(root, 'tasks-execution', task, 'driver.pid.json')
      for (const task of ['removed', 'died', 'never', 'late']) {
        mkdirSync(join(root, 'tasks-execution', task), { recursive: true })
        mkdirSync(join(root, 'engine-runs', task), { recursive: true })
      }
      mkdirSync(join(root, 'logs', 'owner-repo'), { recursive: true })
      writeFileSync(lockPath('removed'), lock(process.pid))
      writeFileSync(lockPath('died'), lock(process.pid))
      writeFileSync(lockPath('never'), lock(dead))
      const liveAtStart = liveTaskPrefixes(root)
      // the two loops end — one removes its lock, one leaves it naming a dead pid — and a third starts
      rmSync(lockPath('removed'))
      writeFileSync(lockPath('died'), lock(dead))
      writeFileSync(lockPath('late'), lock(process.pid))
      for (const task of ['removed', 'died', 'never', 'late']) {
        writeFileSync(join(root, 'tasks-execution', task, 'state'), 'x')
        writeFileSync(join(root, 'engine-runs', task, 'checkpoints.sqlite'), 'x')
        writeFileSync(join(root, 'logs', 'owner-repo', `${task}.ndjson`), 'x')
      }
      writeFileSync(join(root, 'stray'), 'x')
      const found = touchedSince(root, Date.now() - 60_000, [], liveAtStart)
      for (const task of ['removed', 'died', 'late']) expect(found.some((p) => p.includes(task))).toBe(false)
      expect(found).toContain(join('tasks-execution', 'never', 'state'))
      expect(found).toContain(join('engine-runs', 'never', 'checkpoints.sqlite'))
      expect(found).toContain(join('logs', 'owner-repo', 'never.ndjson'))
      expect(found).toContain('stray')
      // without the start set, the ended loops are flagged; a directory other than the real one gets none by default
      const withoutStart = touchedSince(root, Date.now() - 60_000, [])
      expect(withoutStart).toContain(join('tasks-execution', 'removed', 'state'))
      expect(withoutStart).toContain(join('tasks-execution', 'died', 'state'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exempts a task with no lock whose driver log changed during the run, never one whose log is unchanged, absent or at another depth', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const cutoff = Date.now() - 60_000
      const before = new Date(cutoff - 3_600_000)
      const tasks = ['ran', 'quiet', 'none', 'shallow', 'deep']
      mkdirSync(join(root, 'logs', 'owner-repo'), { recursive: true })
      for (const task of tasks) {
        mkdirSync(join(root, 'tasks-execution', task, 'output', 'x'), { recursive: true })
        mkdirSync(join(root, 'engine-runs', task), { recursive: true })
      }
      // ran: its driver wrote its log during the run, holding no lock or run record at either read
      writeFileSync(join(root, 'tasks-execution', 'ran', ...DRIVER_LOG_PATH), 'line\n')
      // quiet: its driver log predates the run; touching its metadata moves only the ctime
      const quietLog = join(root, 'tasks-execution', 'quiet', ...DRIVER_LOG_PATH)
      writeFileSync(quietLog, 'line\n')
      utimesSync(quietLog, before, before)
      chmodSync(quietLog, 0o600)
      // shallow and deep: a file named like the driver log, at another depth
      writeFileSync(join(root, 'tasks-execution', 'shallow', 'driver.log'), 'line\n')
      writeFileSync(join(root, 'tasks-execution', 'deep', 'output', 'x', 'driver.log'), 'line\n')
      for (const task of tasks) {
        writeFileSync(join(root, 'tasks-execution', task, 'state'), 'x')
        writeFileSync(join(root, 'engine-runs', task, 'checkpoints.sqlite'), 'x')
        writeFileSync(join(root, 'logs', `${task}.ndjson`), 'x')
        writeFileSync(join(root, 'logs', 'owner-repo', `${task}.ndjson`), 'x')
      }
      writeFileSync(join(root, 'stray'), 'x')
      expect(liveTaskPrefixes(root)).toEqual([])
      expect(driverRanSincePrefixes(root, cutoff)).toEqual([
        join('tasks-execution', 'ran'),
        join('engine-runs', 'ran'),
        join('logs', 'ran.ndjson'),
        join('logs', 'owner-repo', 'ran.ndjson'),
        join('developer-refusals', 'ran.jsonl'),
        join('run-words', 'ran.jsonl'),
        join('generated-output', 'ran.jsonl'),
        join('generated-output', 'ran.observations.jsonl')
      ])
      const found = touchedSince(root, cutoff, [], [])
      expect(found.some((p) => p.includes('ran'))).toBe(false)
      for (const task of ['quiet', 'none', 'shallow', 'deep']) {
        expect(found).toContain(join('tasks-execution', task, 'state'))
        expect(found).toContain(join('engine-runs', task, 'checkpoints.sqlite'))
        expect(found).toContain(join('logs', `${task}.ndjson`))
        expect(found).toContain(join('logs', 'owner-repo', `${task}.ndjson`))
      }
      expect(found).toContain(join('tasks-execution', 'shallow', 'driver.log'))
      expect(found).toContain(join('tasks-execution', 'deep', 'output', 'x', 'driver.log'))
      expect(found).not.toContain(join('tasks-execution', 'quiet', ...DRIVER_LOG_PATH))
      expect(found).toContain('stray')
      // a driver log last written before the cutoff does not count
      expect(driverRanSincePrefixes(root, Date.now() + 60_000)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("holds the driver log's path equal to its writer's", () => {
    const writer = readFileSync(join(REPO_ROOT, 'harness', 'kernel', 'log', 'client', 'loop-log.ts'), 'utf-8')
    expect(DRIVER_LOG_PATH).toEqual(['output', 'driver.log'])
    expect(writer).toContain(
      `return runPath(root, issue, { area: '${DRIVER_LOG_PATH[0]}', file: '${DRIVER_LOG_PATH[1]}' })`
    )
  })

  /** Each per-task store's path for `task`, built by its real writer's own path function. */
  const storeWriterPaths = (root: string, task: string): string[] => [
    refusalLedgerPath(root, Number(task)),
    runWordsPath(root, Number(task)),
    generatedOutputEvidencePath(root, task),
    generatedOutputObservationsPath(root, task)
  ]
  const relTo = (root: string, paths: string[]): string[] => paths.map((p) => p.slice(root.length + 1))

  it("per-task store: exempts a live task's files, never a dead task's or an unrelated file there", () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const dead = Bun.spawnSync(['true']).pid
      for (const [task, pid] of [
        ['4001', process.pid],
        ['4002', dead]
      ] as const) {
        mkdirSync(join(root, 'tasks-execution', task), { recursive: true })
        writeFileSync(join(root, 'tasks-execution', task, 'driver.pid.json'), JSON.stringify({ pid }))
        for (const path of storeWriterPaths(root, task)) {
          mkdirSync(join(path, '..'), { recursive: true })
          writeFileSync(path, 'x')
        }
      }
      for (const store of PER_TASK_STORES) writeFileSync(join(root, store.folder, 'unrelated.txt'), 'x')
      const found = touchedSince(root, Date.now() - 60_000, [])
      for (const rel of relTo(root, storeWriterPaths(root, '4001'))) expect(found).not.toContain(rel)
      for (const rel of relTo(root, storeWriterPaths(root, '4002'))) expect(found).toContain(rel)
      for (const store of PER_TASK_STORES) expect(found).toContain(join(store.folder, 'unrelated.txt'))
      // a dispatched run exempts its own task's files the same way
      const own = exemptPrefixes({ VINAYA_TASK: '4002' } as NodeJS.ProcessEnv)
      const foundOwn = touchedSince(root, Date.now() - 60_000, own)
      for (const rel of relTo(root, storeWriterPaths(root, '4002'))) expect(foundOwn).not.toContain(rel)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('per-task store: exempts the files of a task whose driver log changed during the run', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      mkdirSync(join(root, 'tasks-execution', '4003', 'output'), { recursive: true })
      writeFileSync(join(root, 'tasks-execution', '4003', ...DRIVER_LOG_PATH), 'line\n')
      const prefixes = driverRanSincePrefixes(root, Date.now() - 60_000)
      for (const rel of relTo(root, storeWriterPaths(root, '4003'))) expect(prefixes).toContain(rel)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("per-task store: every listed store is reached by one writer's path function", () => {
    const root = '/runtime'
    const reached = relTo(root, storeWriterPaths(root, '4004')).sort()
    const listed = PER_TASK_STORES.flatMap((store) =>
      store.suffixes.map((suffix) => join(store.folder, `4004${suffix}`))
    ).sort()
    expect(reached).toEqual(listed)
  })

  // That the Log sink honours these names is proven by the real producer runs below, which find their events in these files.
  it('exempts exactly the streams the CLI registration and the check runner name', () => {
    expect([...SANCTIONED_APPEND_STREAMS]).toEqual([CLI_OPERATION_STREAM, GATE_STREAM])
    const repo = 'owner-repo'
    for (const stream of SANCTIONED_APPEND_STREAMS) {
      expect(isSanctionedAppend(join('logs', repo, `${stream}.ndjson`))).toBe(true)
      expect(isSanctionedAppend(join('logs', repo, `${stream}.1.ndjson`))).toBe(true)
      for (const rel of [
        join('logs', repo, `${stream}.draining.ndjson`),
        join('logs', `${stream}.ndjson`),
        join('logs', repo, 'nested', `${stream}.ndjson`),
        join('tasks-execution', repo, `${stream}.ndjson`),
        join('logs', '..', `${stream}.ndjson`)
      ]) {
        expect(isSanctionedAppend(rel)).toBe(false)
      }
    }
    for (const rel of [
      'logs',
      join('logs', repo),
      join('logs', repo, 'none.ndjson'),
      join('logs', repo, '9.ndjson'),
      join('logs', repo, 'none-other.ndjson')
    ]) {
      expect(isSanctionedAppend(rel)).toBe(false)
    }
  })

  it('does not flag the sanctioned append or the parents it creates, and flags every other file in that new tree', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const cutoff = Date.now() - 1000
      const folder = join(root, 'logs', 'owner-repo')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'none-cli-operations.ndjson'), 'x')
      writeFileSync(join(folder, 'none-cli-operations.1.ndjson'), 'x')
      writeFileSync(join(folder, 'none-gates.ndjson'), 'x')
      // only the sanctioned appends, under parents born during the run: nothing to report
      expect(touchedSince(root, cutoff, [])).toEqual([])
      // an unrelated leaking test in the same newly created tree is still caught, file by file
      writeFileSync(join(folder, 'none.ndjson'), 'x')
      writeFileSync(join(folder, '9.ndjson'), 'x')
      writeFileSync(join(root, 'logs', 'stray.ndjson'), 'x')
      mkdirSync(join(folder, 'nested'))
      writeFileSync(join(folder, 'nested', 'none-cli-operations.ndjson'), 'x')
      mkdirSync(join(root, 'logs', 'other-repo'))
      writeFileSync(join(root, 'logs', 'other-repo', 'none.ndjson'), 'x')
      const found = touchedSince(root, cutoff, [])
      expect(found).toContain(join('logs', 'owner-repo', 'none.ndjson'))
      expect(found).toContain(join('logs', 'owner-repo', '9.ndjson'))
      expect(found).toContain(join('logs', 'stray.ndjson'))
      expect(found).toContain(join('logs', 'owner-repo', 'nested'))
      expect(found).toContain(join('logs', 'owner-repo', 'nested', 'none-cli-operations.ndjson'))
      expect(found).toContain(join('logs', 'other-repo'))
      expect(found).toContain(join('logs', 'other-repo', 'none.ndjson'))
      expect(found).not.toContain('logs')
      expect(found).not.toContain(join('logs', 'owner-repo'))
      expect(found.some((p) => p.endsWith(join('owner-repo', 'none-cli-operations.ndjson')))).toBe(false)
      expect(found).not.toContain(join('logs', 'owner-repo', 'none-gates.ndjson'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('flags a new logs tree that holds no sanctioned append, and a non-regular file under the sanctioned name', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const cutoff = Date.now() - 1000
      mkdirSync(join(root, 'logs', 'owner-repo'), { recursive: true })
      expect(touchedSince(root, cutoff, [])).toEqual(['logs', join('logs', 'owner-repo')])
      symlinkSync(join(root, 'elsewhere'), join(root, 'logs', 'owner-repo', 'none-cli-operations.ndjson'))
      expect(touchedSince(root, cutoff, [])).toEqual([
        'logs',
        join('logs', 'owner-repo'),
        join('logs', 'owner-repo', 'none-cli-operations.ndjson')
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('applies one rule whichever coding agent runs the tests', () => {
    const root = mkdtempSync(join(tmpdir(), 'real-runtime-guard-'))
    try {
      const cutoff = Date.now() - 1000
      mkdirSync(join(root, 'logs', 'owner-repo'), { recursive: true })
      writeFileSync(join(root, 'logs', 'owner-repo', 'none-cli-operations.ndjson'), 'x')
      writeFileSync(join(root, 'logs', 'owner-repo', 'none.ndjson'), 'x')
      const claude = { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' }
      const codex = { CODEX_SANDBOX: 'seatbelt', CODEX_SANDBOX_NETWORK_DISABLED: '1' }
      expect(exemptPrefixes(claude)).toEqual(exemptPrefixes(codex))
      const underClaude = touchedSince(root, cutoff, exemptPrefixes(claude))
      expect(underClaude).toEqual([join('logs', 'owner-repo', 'none.ndjson')])
      expect(touchedSince(root, cutoff, exemptPrefixes(codex))).toEqual(underClaude)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // A real producer, run beside a test process whose real runtime directory is a fixture, and the preload's end-of-run check.
  /** Names a producer whose events land in the run's local copy files rather than in a stream file. */
  const LOCAL_COPY = 'local-copy'
  const producerRun = (producer: (work: string) => string[], stream: string) => {
    const home = mkdtempSync(join(tmpdir(), 'guard-home-'))
    const work = mkdtempSync(join(tmpdir(), 'guard-producer-probe-'))
    try {
      const core = join(import.meta.dir, '../../../../../kernel/conformance/unit/real-runtime-guard-core.ts')
      const probe = join(work, 'probe.test.ts')
      const run = (leak: boolean) => {
        // a fresh home each run, so the producer creates the whole runtime tree during the run
        rmSync(home, { recursive: true, force: true })
        mkdirSync(home)
        writeFileSync(
          probe,
          [
            "import { it } from 'bun:test'",
            "import { existsSync, readdirSync, writeFileSync } from 'node:fs'",
            "import { join } from 'node:path'",
            // the very directory the preload's end-of-run check watches
            `const ROOT = (await import(${JSON.stringify(core)})).realRuntimeDir()`,
            "it('an independent producer appends beside the suite', () => {",
            `  const r = Bun.spawnSync(${JSON.stringify(producer(work))}, { cwd: ${JSON.stringify(work)}, env: { ...process.env, NODE_ENV: 'production', HOME: ${JSON.stringify(home)}, VINAYA_RUNTIME_DIR: ROOT } })`,
            "  if (r.exitCode !== 0) throw new Error('producer failed: ' + r.stderr.toString())",
            "  const folders = readdirSync(join(ROOT, 'logs'))",
            "  if (folders.length !== 1) throw new Error('expected one repository folder, found ' + folders.join(' '))",
            stream === LOCAL_COPY
              ? "  const wrote = readdirSync(join(ROOT, 'logs', folders[0])).some((n) => /^[^~]+~[^~]+~\\d{12}\\.(logs|traces)\\.jsonl$/.test(n))"
              : `  const wrote = existsSync(join(ROOT, 'logs', folders[0], ${JSON.stringify(`${stream}.ndjson`)}))`,
            "  if (!wrote) throw new Error('the producer wrote no event to its stream: ' + readdirSync(join(ROOT, 'logs', folders[0])).join(' '))",
            "  if (existsSync(join(ROOT, 'logs', folders[0], 'none.ndjson'))) throw new Error('the producer wrote the shared none.ndjson')",
            "  console.log('PRODUCER_FOLDER=' + folders[0])",
            leak ? "  writeFileSync(join(ROOT, 'logs', folders[0], '9.ndjson'), 'x')" : '',
            '})',
            ''
          ].join('\n')
        )
        // the core backdates its start by one second; the runtime directory is born after it
        const out = spawnSyncBudgeted(
          'bun',
          ['test', '--preload', join(import.meta.dir, '..', '..', 'test-preload.ts'), probe],
          {
            cwd: work,
            env: { ...stripVinayaEnv(), ...FORWARDED_TEST_TEMP, HOME: home, VINAYA_REPO: 'o/r', ...ON_CI },
            encoding: 'utf8'
          }
        )
        return { status: out.status, output: `${out.stdout}${out.stderr}` }
      }
      const clean = run(false)
      expect(clean.output).toContain('PRODUCER_FOLDER=')
      expect(clean.output).not.toContain('tests wrote into the real runtime directory')
      expect(clean.status).toBe(0)
      const leaked = run(true)
      const folder = leaked.output.match(/PRODUCER_FOLDER=(\S+)/)?.[1] as string
      expect(folder).toBeDefined()
      expect(leaked.status).not.toBe(0)
      expect(leaked.output).toContain(
        `tests wrote into the real runtime directory: ${join('logs', folder, '9.ndjson')}`
      )
      expect(leaked.output).not.toContain(join('logs', folder, `${stream}.ndjson`))
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }

  it('passes a run while a taskless CLI command writes its command record to the local copy, and fails one that also leaks beside it', () => {
    producerRun(() => ['bun', CLI_ENTRY, 'version'], LOCAL_COPY)
  }, 60_000)

  it('passes a run while a taskless check run writes its local copy, and fails one that also leaks beside it', () => {
    const integration = join(import.meta.dir, '..', '..')
    const kernel = join(import.meta.dir, '..', '..', '..', '..', '..', 'kernel')
    producerRun((work) => {
      const script = join(work, 'gate-producer.ts')
      writeFileSync(
        script,
        [
          `import { installVinayaConfigProvider } from ${JSON.stringify(join(integration, 'config', 'compose.ts'))}`,
          `import { installVinayaLogSinkFactory } from ${JSON.stringify(join(integration, 'cli-startup.ts'))}`,
          `import { runChecks } from ${JSON.stringify(join(kernel, 'gates', 'checks', 'runner.ts'))}`,
          `import { drainLogSink } from ${JSON.stringify(join(kernel, 'log', 'log-sink.ts'))}`,
          'installVinayaLogSinkFactory()',
          'installVinayaConfigProvider()',
          // one failing check: the run writes its checks span and not-passed event to the run's local copy
          "await runChecks([{ name: 'probe-fails', run: 'false', scope: 'full' }], { parallel: 1, diffOnly: false, changedFiles: null, defaultTimeoutMs: 10000 })",
          'await drainLogSink()',
          ''
        ].join('\n')
      )
      return ['bun', script]
    }, LOCAL_COPY)
  }, 60_000)

  // The preload's own end-of-run check, in a child test process whose real runtime directory is a fixture.
  it('passes a run whose other-task loop ends mid-run, fails one never live, and needs the start set', () => {
    const home = mkdtempSync(join(tmpdir(), 'guard-home-'))
    const work = mkdtempSync(join(tmpdir(), 'guard-probe-'))
    try {
      // The kernel's generic preload and the process preload that imports it first.
      const lib = join(import.meta.dir, '..', '..', '..', '..', '..', 'kernel', 'conformance', 'unit')
      const integration = join(import.meta.dir, '..', '..')
      const kernelRoot = join(lib, '..', '..')
      const root = join(home, '.vinaya', 'runtime', 'o-r')
      const task = join(root, 'tasks-execution', '4242')
      mkdirSync(task, { recursive: true })
      const probe = join(work, 'probe.test.ts')
      writeFileSync(
        probe,
        `import { it } from 'bun:test'\nimport { rmSync, writeFileSync } from 'node:fs'\nit('ends the loop, then writes', () => {\n  rmSync(${JSON.stringify(join(task, 'driver.pid.json'))}, { force: true })\n  writeFileSync(${JSON.stringify(join(task, 'state'))}, 'x')\n})\n`
      )
      // the same preloads, with a core whose start set is removed and every import pointed back at the real files
      const core = readFileSync(join(lib, 'real-runtime-guard-core.ts'), 'utf-8')
      const mutatedCore = core.replace('root === START_ROOT ? LIVE_AT_START : []', '[]')
      expect(mutatedCore).not.toBe(core)
      writeFileSync(join(work, 'real-runtime-guard-core.ts'), mutatedCore)
      const preload = readFileSync(join(lib, 'test-env-preload.ts'), 'utf-8')
        .replace(/from '\.\/test-temp-fixture'/, `from ${JSON.stringify(join(lib, 'test-temp-fixture.ts'))}`)
        .replace(
          /from '\.\.\/\.\.\/gates\/ring0-hooks\/pre-push\/junit-store'/,
          `from ${JSON.stringify(join(lib, '..', '..', 'gates', 'ring0-hooks', 'pre-push', 'junit-store.ts'))}`
        )
      expect(preload).not.toContain("'../../gates/")
      writeFileSync(join(work, 'test-env-preload.ts'), preload)
      const kernelImport = "import '@harness/kernel/conformance/unit/test-env-preload.ts'"
      const processPreload = readFileSync(join(integration, 'test-preload.ts'), 'utf-8')
      expect(processPreload).toContain(kernelImport)
      writeFileSync(
        join(work, 'test-preload.ts'),
        processPreload
          .replace(kernelImport, "import './test-env-preload.ts'")
          .replace(
            "import('@harness/kernel/dev-process-socket/contract/install-process.js')",
            `import(${JSON.stringify(join(kernelRoot, 'dev-process-socket', 'contract', 'install-process.ts'))})`
          )
          .replace(
            "import('./process/process-integration.js')",
            `import(${JSON.stringify(join(integration, 'process', 'process-integration.ts'))})`
          )
      )
      const dead = Bun.spawnSync(['true']).pid
      const run = (pid: number, preloadPath: string) => {
        rmSync(join(task, 'state'), { force: true })
        writeFileSync(join(task, 'driver.pid.json'), JSON.stringify({ pid, startedAt: new Date().toISOString() }))
        // the core backdates its start by one second; the fixture tree must predate it
        Bun.sleepSync(1100)
        const out = spawnSyncBudgeted('bun', ['test', '--preload', preloadPath, probe], {
          cwd: work,
          env: { ...stripVinayaEnv(), ...FORWARDED_TEST_TEMP, HOME: home, VINAYA_REPO: 'o/r', ...ON_CI },
          encoding: 'utf8'
        })
        return { status: out.status, output: `${out.stdout}${out.stderr}` }
      }
      const realPreload = join(integration, 'test-preload.ts')
      const ended = run(process.pid, realPreload)
      expect(ended.output).not.toContain('tests wrote into the real runtime directory')
      expect(ended.status).toBe(0)
      const never = run(dead, realPreload)
      expect(never.status).not.toBe(0)
      expect(never.output).toContain(
        `tests wrote into the real runtime directory: ${join('tasks-execution', '4242', 'state')}`
      )
      const mutated = run(process.pid, join(work, 'test-preload.ts'))
      expect(mutated.status).not.toBe(0)
      expect(mutated.output).toContain(join('tasks-execution', '4242', 'state'))
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)

  // A dispatched session hands its real runtime directory down; the tests it runs must still never write there.
  it('gives a test process a private runtime directory even when one is inherited', () => {
    const inherited = mkdtempSync(join(tmpdir(), 'inherited-runtime-'))
    const temp = mkdtempSync(join(tmpdir(), 'runtime-probe-'))
    const probe = join(temp, 'probe.test.ts')
    writeFileSync(
      probe,
      "import { it } from 'bun:test'\nit('prints', () => console.log('RUNTIME=' + process.env.VINAYA_RUNTIME_DIR))\n"
    )
    const report = join(temp, 'report.xml')
    const child = childTestRun(CLI_DIR, report, { VINAYA_RUNTIME_DIR: inherited })
    const out = spawnSyncBudgeted(
      'bun',
      [
        ...child.config,
        'test',
        '--preload',
        '../../harness/processes/vinaya-strict/integration/test-preload.ts',
        probe
      ],
      { cwd: CLI_DIR, env: child.env, encoding: 'utf8' }
    )
    const line = `${out.stdout}${out.stderr}`.match(/RUNTIME=(\S+)/)?.[1]
    expect(line).toBeDefined()
    expect(line).not.toBe(inherited)
    expect(line).toContain('vinaya-test-runtime-')
    expectOwnReport(child.config, report, temp)
    rmSync(inherited, { recursive: true, force: true })
    rmSync(temp, { recursive: true, force: true })
  })

  // The pre-push hook runs the selected test files from the repository root, where only the root bunfig applies.
  it('gives a test run from the repository root the same private runtime directory', () => {
    const inherited = mkdtempSync(join(tmpdir(), 'inherited-runtime-'))
    const temp = mkdtempSync(join(tmpdir(), 'runtime-probe-'))
    const probe = join(temp, 'probe.test.ts')
    writeFileSync(
      probe,
      "import { it } from 'bun:test'\nit('prints', () => console.log('RUNTIME=' + process.env.VINAYA_RUNTIME_DIR))\n"
    )
    const report = join(temp, 'report.xml')
    const child = childTestRun(REPO_ROOT, report, { VINAYA_RUNTIME_DIR: inherited })
    const out = spawnSyncBudgeted('bun', [...child.config, 'test', '--timeout=30000', '--', probe], {
      cwd: REPO_ROOT,
      env: child.env,
      encoding: 'utf8'
    })
    const line = `${out.stdout}${out.stderr}`.match(/RUNTIME=(\S+)/)?.[1]
    expect(line).toBeDefined()
    expect(line).not.toBe(inherited)
    expect(line).toContain('vinaya-test-runtime-')
    expectOwnReport(child.config, report, temp)
    rmSync(inherited, { recursive: true, force: true })
    rmSync(temp, { recursive: true, force: true })
  })

  // Bun.spawn without an env hands a child the environment the test process started with, unless the preload fixes it.
  it('gives a child a test spawns without an env the same private runtime directory', () => {
    const inherited = mkdtempSync(join(tmpdir(), 'inherited-runtime-'))
    const temp = mkdtempSync(join(tmpdir(), 'runtime-probe-'))
    const probe = join(temp, 'probe.test.ts')
    writeFileSync(
      probe,
      "import { it } from 'bun:test'\nit('prints', () => console.log(Bun.spawnSync(['sh', '-c', 'echo CHILD=$VINAYA_RUNTIME_DIR']).stdout.toString()))\n"
    )
    const report = join(temp, 'report.xml')
    const child = childTestRun(CLI_DIR, report, { VINAYA_RUNTIME_DIR: inherited })
    const out = spawnSyncBudgeted(
      'bun',
      [
        ...child.config,
        'test',
        '--preload',
        '../../harness/processes/vinaya-strict/integration/test-preload.ts',
        probe
      ],
      { cwd: CLI_DIR, env: child.env, encoding: 'utf8' }
    )
    const line = `${out.stdout}${out.stderr}`.match(/CHILD=(\S+)/)?.[1]
    expect(line).toBeDefined()
    expect(line).not.toBe(inherited)
    expect(line).toContain('vinaya-test-runtime-')
    expectOwnReport(child.config, report, temp)
    rmSync(inherited, { recursive: true, force: true })
    rmSync(temp, { recursive: true, force: true })
  })

  // A sandbox names a temporary directory that does not exist yet; the preload creates it, or keeps what it was handed.
  it('starts under a temporary directory that does not exist yet, and under one that cannot be made', () => {
    const temp = mkdtempSync(join(tmpdir(), 'runtime-probe-'))
    const probe = join(temp, 'probe.test.ts')
    writeFileSync(
      probe,
      "import { it } from 'bun:test'\nit('prints', () => console.log('RUNTIME=' + process.env.VINAYA_RUNTIME_DIR))\n"
    )
    const missing = join(mkdtempSync(join(tmpdir(), 'tmp-parent-')), 'claude')
    for (const [index, [tmp, expected]] of [
      [missing, 'vinaya-test-runtime-'],
      ['/dev/null/claude', '/inherited']
    ].entries()) {
      const report = join(temp, `report-${index}.xml`)
      const child = childTestRun(CLI_DIR, report, { TMPDIR: tmp, VINAYA_RUNTIME_DIR: '/inherited' })
      const out = spawnSyncBudgeted(
        'bun',
        [
          ...child.config,
          'test',
          '--preload',
          '../../harness/processes/vinaya-strict/integration/test-preload.ts',
          probe
        ],
        { cwd: CLI_DIR, env: child.env, encoding: 'utf8' }
      )
      expect(`${out.stdout}${out.stderr}`.match(/RUNTIME=(\S+)/)?.[1]).toContain(expected as string)
      expectOwnReport(child.config, report, temp)
    }
    rmSync(temp, { recursive: true, force: true })
  })

  it('takes the repository from GITHUB_REPOSITORY without running git, once per process', () => {
    const bin = mkdtempSync(join(tmpdir(), 'real-runtime-guard-git-'))
    try {
      const marker = join(bin, 'git-called')
      writeFileSync(join(bin, 'git'), `#!/bin/sh\necho called >> "${marker}"\nexit 1\n`, { mode: 0o755 })
      const core = join(import.meta.dir, '../../../../../kernel/conformance/unit/real-runtime-guard-core.ts')
      const env: NodeJS.ProcessEnv = { ...stripVinayaEnv(), PATH: `${bin}:${process.env.PATH ?? ''}` }
      delete env.VINAYA_REPO
      const out = spawnSyncBudgeted(
        'bun',
        ['-e', `const m = await import(${JSON.stringify(core)}); console.log('RUNTIME=' + m.realRuntimeDir())`],
        { cwd: bin, encoding: 'utf8', env: { ...env, GITHUB_REPOSITORY: 'owner/name' } }
      )
      expect(`${out.stdout}${out.stderr}`.match(/RUNTIME=(\S+)/)?.[1]).toBe(
        join(homedir(), '.vinaya', 'runtime', 'owner-name')
      )
      expect(existsSync(marker)).toBe(false)
      // With no repository in the environment, origin is asked once, however many times the directory is read.
      spawnSyncBudgeted(
        'bun',
        ['-e', `const m = await import(${JSON.stringify(core)}); m.realRuntimeDir(); m.realRuntimeDir()`],
        { cwd: bin, encoding: 'utf8', env: { ...env, GITHUB_REPOSITORY: '' } }
      )
      expect(readFileSync(marker, 'utf8').trim().split('\n')).toEqual(['called'])
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  })
})
