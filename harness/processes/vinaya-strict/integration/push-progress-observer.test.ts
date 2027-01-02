import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A } from '@attalabs/vinaya-log-sdk/catalogue'
import { createFolderSource, createReader } from '@attalabs/vinaya-log-sdk/reader'
import {
  appendProgressBytes,
  appendProgressRecord,
  beginProgressSession,
  PROGRESS_MARKER,
  type startProgressObserver
} from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import { withV2DevTools, stagedPullRequestStore } from '../loops/dev-review/v2/flow-v2-live'
import { progressObserverEntry } from '../tools/programs'
import { emptyRecordMemory, translateRecord } from '../tools/record-lines'
import type { DevToolContext } from '@harness/kernel/tools/dev-tools-server'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

/**
 * A file this test runs or copies, never a tree it reads: the only directories it lists are its own registry and
 * fixtures under the temporary folder.
 */
function ownFile(...parts: string[]): string {
  return join(import.meta.dir, ...parts)
}
const HELPER = ownFile('pre-push-progress-dir.ts')
const PROGRESS_MODULE = ownFile('..', '..', '..', 'kernel', 'gates', 'ring0-hooks', 'pre-push', 'push-progress.ts')
const FAKE_HOOK = ownFile(
  '..',
  '..',
  '..',
  'kernel',
  'gates',
  'ring0-hooks',
  'pre-push',
  'fixtures',
  'fake-pre-push-hook.sh'
)
const PROGRAMS_MODULE = ownFile('..', 'tools', 'programs.ts')
const OBSERVER = ownFile('push-progress-observer.ts')
const TASK = 9

let base: string
const saved = new Map<string, string | undefined>()
function setEnv(key: string, value: string | undefined): void {
  if (!saved.has(key)) saved.set(key, process.env[key])
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'push-progress-observer-'))
  // The writer resolves the runtime directory the way every run file does: here, the one handed down to it.
  setEnv('VINAYA_RUNTIME_DIR', join(base, 'runtime'))
  setEnv('VINAYA_PROCESS_REGISTRY_DIR', join(base, 'registry'))
  // The hook's own capture (`mktemp`) lands in the test's folder, as the ready push gives its hook a folder of its own.
  setEnv('TMPDIR', base)
  setEnv('VINAYA_FAKE_PROGRESS_HELPER', HELPER)
  setEnv('VINAYA_FAKE_SELECTED', '2')
  setEnv('VINAYA_FAKE_RECORD', join(base, 'failure-record.log'))
  setEnv('VINAYA_FAKE_RECEIPT', join(base, 'receipt.txt'))
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) setEnv(key, undefined)
})
afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  saved.clear()
  rmSync(base, { recursive: true, force: true })
})

/** A child's environment: no ambient `VINAYA_*` key, only the ones this test set itself. */
const childEnv = (): NodeJS.ProcessEnv => {
  const env = stripVinayaEnv()
  for (const key of saved.keys()) if (process.env[key] !== undefined) env[key] = process.env[key]
  return env
}
const runDir = () => join(base, 'runtime', 'engine-runs', String(TASK))
/** The task's driver log under the same runtime directory: where the driver's own wiring points the observer. */
const logPath = () => join(base, 'runtime', 'tasks-execution', String(TASK), 'output', 'driver.log')
const driverLog = () => (existsSync(logPath()) ? readFileSync(logPath(), 'utf8') : '')

/**
 * Runs the real observer program over the progress directory, with a run id and no injected callback, until the driver
 * log holds `until`; then `finish` writes what ends the run and the observer is stopped as the driver stops it.
 * Returns the driver log's words and the records the run's local Log holds, each with the words a follower shows.
 */
async function observed(until: string, finish: () => void = () => {}) {
  const home = join(base, 'home')
  const cwd = join(base, 'checkout')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  // The program's own clock runs a hundred times faster, so its 60-second lines come within a second.
  const clock = join(base, 'fast-clock.ts')
  writeFileSync(clock, 'const real = Date.now\nconst start = real()\nDate.now = () => start + (real() - start) * 100\n')
  const observer = spawn(
    process.execPath,
    ['--preload', clock, OBSERVER, progressDir(), logPath(), String(process.pid)],
    {
      cwd,
      env: { ...childEnv(), HOME: home, VINAYA_RUN_ID: 'observed-run', VINAYA_TASK: String(TASK), VINAYA_REPO: 'o/r' },
      stdio: 'ignore'
    }
  )
  const exited = new Promise<void>((resolve) => observer.on('exit', () => resolve()))
  const budget = setTimeout(() => observer.kill('SIGKILL'), 20_000)
  const deadline = Date.now() + 15_000
  while (!driverLog().includes(until) && Date.now() < deadline) await Bun.sleep(25)
  expect(driverLog()).toContain(until)
  finish()
  observer.kill('SIGTERM')
  await exited
  clearTimeout(budget)
  const folder = join(base, 'runtime', 'logs', 'o-r')
  const { records } = await createReader(createFolderSource({ folder, runId: 'observed-run', home }), {
    home,
    patience: 1,
    firstSequence: 1
  }).pull()
  const recorded = records.map((record) => {
    const line = translateRecord(emptyRecordMemory(), record).translation?.line
    return { attributes: record.attributes, words: line?.kind === 'primary' ? line.words : '' }
  })
  const said = driverLog()
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(line.indexOf('  ') + 2))
  return { said, recorded }
}
const progressDir = () => join(runDir(), 'progress')

describe('the run’s local Log holds what the driver log says', () => {
  it.each([
    ['a push’s selected tests', 'tests-42', 'selected', 'selected tests', 'Push tests'],
    ['a round’s tests', 'round-tests-42', 'round', 'round tests', 'Round tests'],
    ['an explicit command’s test files', 'cmd-0', 'command', 'bun test ./tests', 'Command tests']
  ])(
    'every line of %s, with its start and its end',
    async (_name, stream, testRun, label, title) => {
      const dir = progressDir()
      mkdirSync(dir, { recursive: true })
      const selected = ['tests/a.test.ts', 'tests/b.test.ts', 'tests/c.test.ts']
      const total = testRun === 'command' ? null : 3
      appendProgressRecord(dir, `${stream}.ndjson`, {
        v: 1,
        kind: 'tests-start',
        stream,
        total,
        label,
        ...(testRun === 'selected' ? { selected, source: 'capture' as const } : {})
      })
      appendProgressBytes(
        dir,
        `${stream}.out`,
        [
          'tests/a.test.ts:',
          '(pass) one [2.00ms]',
          'tests/b.test.ts:',
          '(fail) two breaks [4.00ms]',
          'tests/c.test.ts:',
          ''
        ].join('\n')
      )
      const { said, recorded } = await observed(' files done, ', () =>
        appendProgressRecord(dir, `${stream}.ndjson`, { v: 1, kind: 'tests-end', stream, result: 'failed' })
      )
      const of = total === null ? '' : '/3'
      const left = total === null ? '' : ', about 3 ms left for 1 files'
      expect([...new Set(said)]).toEqual([
        `test progress: 1${of} tests/a.test.ts ✓, 2 ms`,
        `test progress: 2${of} tests/b.test.ts ✗, 4 ms — first failing test: two breaks`,
        `test progress: 2${of} files done, 1 failing, 0.0 s per file${left}`,
        'test progress: tests/c.test.ts interrupted — outcome unknown'
      ])
      // The start and the end are the Log's alone; every line between them is the driver log's own.
      expect(recorded.slice(1, -1).map((record) => record.words)).toEqual(said)
      expect(recorded[0]?.words).toBe(total === null ? `${title} started.` : `${title} started: 3 files.`)
      expect(recorded.at(-1)?.words).toStartWith(`${title} failed: 2 files, 1 failing in `)
      expect(new Set(recorded.map((record) => record.attributes[A.changeTestRun]))).toEqual(new Set([testRun]))
      expect(new Set(recorded.map((record) => record.attributes[A.changePushId])).size).toBe(1)
    },
    30_000
  )

  it('every lint, typecheck, check, commands-start and command line', async () => {
    const dir = progressDir()
    mkdirSync(dir, { recursive: true })
    const check = (file: string, name: string, outcome: 'pass' | 'fail' | 'skip' | 'error' | 'timeout', ms: number) =>
      appendProgressRecord(dir, file, { v: 1, kind: 'check', name, outcome, ms })
    check('a.ndjson', 'lint', 'pass', 1_500)
    check('a.ndjson', 'typecheck', 'fail', 61_000)
    check('a.ndjson', 'doc-claims', 'skip', 0)
    check('a.ndjson', 'surface', 'error', 5)
    check('a.ndjson', 'slow', 'timeout', 5)
    appendProgressRecord(dir, 'b.ndjson', { v: 1, kind: 'commands-start', count: 2 })
    appendProgressRecord(dir, 'b.ndjson', { v: 1, kind: 'command', command: 'bun test a', outcome: 'pass', ms: 900 })
    appendProgressRecord(dir, 'b.ndjson', { v: 1, kind: 'command', command: 'bun b', outcome: 'reused', ms: 0 })
    const { said, recorded } = await observed('bun b')
    expect(said).toEqual([
      'push progress: check lint ✓, 1.5 s',
      'push progress: check typecheck ✗, 1 min 01 s',
      'push progress: check doc-claims skipped, 0 ms',
      'push progress: check surface ✗ error, 5 ms',
      'push progress: check slow ✗ timed out, 5 ms',
      'ready push: running 2 explicit Test Plan commands',
      'command progress: ✓, 900 ms: bun test a',
      'command progress: ✓ receipt reused, 0 ms: bun b'
    ])
    expect(recorded.map((record) => record.words)).toEqual(said)
  }, 30_000)
})

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

/** A worktree on a task branch with a bare remote, and the fake hook as its pre-push hook. */
function repository(): string {
  const remote = join(base, 'remote.git')
  const work = join(base, 'work')
  git(base, 'init', '-q', '--bare', remote)
  git(base, 'init', '-q', '-b', 'task/issue-9', work)
  git(work, 'config', 'user.email', 'test@example.com')
  git(work, 'config', 'user.name', 'Test')
  git(work, 'remote', 'add', 'origin', remote)
  writeFileSync(join(work, 'a.txt'), 'a\n')
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'Chore(test): First')
  mkdirSync(join(work, '.git', 'hooks'), { recursive: true })
  copyFileSync(FAKE_HOOK, join(work, '.git', 'hooks', 'pre-push'))
  chmodSync(join(work, '.git', 'hooks', 'pre-push'), 0o755)
  return work
}

/** A fake test run: Bun-shaped output, with `pause` seconds between the first file's close and the rest. */
function testScript(pause: number, failing = false): void {
  const path = join(base, 'tests.sh')
  writeFileSync(
    path,
    [
      "printf 'bun test v1.4.2\\n\\ntests/first.test.ts:\\n(pass) first one [2.00ms]\\n\\ntests/second.test.ts:\\n'",
      pause > 0 ? `sleep ${pause}` : ':',
      failing
        ? "printf '(fail) second breaks [3.00ms]\\n\\n 1 pass\\n 1 fail\\nRan 2 tests across 2 files. [9.00ms]\\n'; exit 1"
        : "printf '(pass) second one [3.00ms]\\n\\n 2 pass\\n 0 fail\\nRan 2 tests across 2 files. [9.00ms]\\n'"
    ].join('\n')
  )
  setEnv('VINAYA_FAKE_TEST_SCRIPT', path)
}

/** The time a driver-log line was written, by its leading timestamp. */
function lineTime(line: string | undefined): number {
  return Date.parse((line ?? '').split(' ')[0] ?? '')
}

function liveObservers(): number[] {
  const registry = join(base, 'registry')
  if (!existsSync(registry)) return []
  const pids: number[] = []
  for (const token of readdirSync(registry)) {
    if (!decodeURIComponent(token).startsWith('push-progress-')) continue
    for (const file of readdirSync(join(registry, token))) {
      if (!file.endsWith('.json')) continue
      const pid = (JSON.parse(readFileSync(join(registry, token, file), 'utf8')) as { pid: number }).pid
      try {
        process.kill(pid, 0)
        pids.push(pid)
      } catch {
        // Gone.
      }
    }
  }
  return pids
}

/** The Developer's publish tool, its base a real synchronous `git push` like the driver's own. */
function devTools(work: string, open: boolean): DevToolContext {
  const base = {
    publishChanges: async () => {
      const pushed = spawnSync('git', ['-C', work, 'push', 'origin', 'HEAD:refs/heads/task/issue-9'], {
        env: childEnv(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
      return pushed.status === 0
        ? { ok: true, result: { pushedHead: git(work, 'rev-parse', 'HEAD') } }
        : { ok: false, error: { code: 'hook', output: `${pushed.stdout}${pushed.stderr}` } }
    }
  } as unknown as DevToolContext
  return withV2DevTools(base, {
    worktreePath: work,
    runId: 'run-1',
    store: stagedPullRequestStore(runDir()),
    findOpenPullRequest: () => (open ? { number: 1 } : null),
    onStoragePush: () => {},
    readTask: () => ({ title: 'Feat(x): y', body: '' }),
    branch: 'task/issue-9',
    readyTestsPolicy: () => ({ mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }),
    checkBaseline: () => ({ ok: true })
  })
}

describe('a real push behind a driver', () => {
  for (const kind of ['storage', 'repair'] as const) {
    it(`a ${kind} push puts per-check and per-file lines in the driver log before it exits`, async () => {
      const work = repository()
      testScript(2)
      const result = await devTools(work, kind === 'repair').publishChanges('Chore(test): Push')
      const exited = Date.now()
      expect(result.ok).toBe(true)
      const lines = driverLog().split('\n').filter(Boolean)
      const words = lines.map((line) => line.split('  ').slice(1).join('  '))
      expect(words.some((w) => w.startsWith('push progress: check lint ✓, '))).toBe(true)
      expect(words.some((w) => w.startsWith('push progress: check typecheck ✓, '))).toBe(true)
      const first = lines.find((line) => line.includes('test progress: 1/2 tests/first.test.ts ✓, 2 ms'))
      expect(first).toBeDefined()
      expect(lines.some((line) => line.endsWith('test progress: 2/2 tests/second.test.ts ✓, 3 ms'))).toBe(true)
      // The first file's line was written while the push was still running its tests.
      expect(lineTime(first)).toBeLessThan(exited - 1000)
      // The mark is gone and the observer stopped with the push.
      expect(existsSync(join(work, '.git', PROGRESS_MARKER))).toBe(false)
      expect(liveObservers()).toEqual([])
    }, 60_000)
  }

  it('a fast final file followed by the capture removal is fully drained', async () => {
    const work = repository()
    testScript(0, true)
    const result = await devTools(work, false).publishChanges('Chore(test): Push')
    expect(result.ok).toBe(false)
    const log = driverLog()
    expect(log).toContain('test progress: 1/2 tests/first.test.ts ✓, 2 ms')
    expect(log).toContain('test progress: 2/2 tests/second.test.ts ✗, 3 ms — first failing test: second breaks')
    expect(log).not.toContain('interrupted')
  }, 60_000)
})

describe('progress changes nothing the hook does', () => {
  /** Runs the fake hook directly, as git would, and returns everything it leaves. */
  function runHook(work: string) {
    rmSync(process.env.VINAYA_FAKE_RECORD as string, { force: true })
    rmSync(process.env.VINAYA_FAKE_RECEIPT as string, { force: true })
    const run = spawnSyncBudgeted('sh', [join(work, '.git', 'hooks', 'pre-push'), 'origin', 'origin'], {
      cwd: work,
      env: childEnv(),
      encoding: 'utf8',
      input: ''
    })
    const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : null)
    return {
      status: run.status,
      stdout: run.stdout,
      stderr: run.stderr,
      record: read(process.env.VINAYA_FAKE_RECORD as string),
      receipt: read(process.env.VINAYA_FAKE_RECEIPT as string)
    }
  }

  for (const failing of [false, true]) {
    it(`with a ${failing ? 'failing' : 'passing'} run: output, failure record, receipt and exit are identical on, off, invalid and unwritable`, async () => {
      const work = repository()
      testScript(0, failing)
      const off = runHook(work)

      const session = await beginProgressSession({
        runDir: runDir(),
        task: TASK,
        worktreePath: work,
        logPath: logPath(),
        observer: { entry: progressObserverEntry() }
      })
      expect(session.dir).not.toBeNull()
      const on = runHook(work)
      // Unwritable storage: the directory exists but refuses writes.
      chmodSync(session.dir as string, 0o500)
      const unwritable = runHook(work)
      chmodSync(session.dir as string, 0o700)
      // A forged mark: a task with no run directory resolves nothing.
      const marker = join(work, '.git', PROGRESS_MARKER)
      writeFileSync(marker, readFileSync(marker, 'utf8').replace(`"task":${TASK}`, '"task":12345'))
      const forged = runHook(work)
      await session.end()

      for (const other of [on, unwritable, forged]) expect(other).toEqual(off)
      expect(off.status).toBe(failing ? 1 : 0)
      expect(off.stderr).toBe('')
      expect(driverLog()).toContain('push progress: check lint ✓')
    }, 60_000)
  }
})

describe('observer failures never reach the push', () => {
  type ObserverOptions = Omit<Parameters<typeof startProgressObserver>[0], 'dir' | 'logPath'>
  const failures: Record<string, () => ObserverOptions> = {
    startup: () => ({ entry: { command: join(base, 'no-such-observer'), args: [] } }),
    registration: () => ({
      entry: progressObserverEntry(),
      register: async () => {
        throw new Error('the registry is unwritable')
      }
    }),
    crash: () => ({ entry: { command: 'sh', args: ['-c', 'exit 3', 'observer'] } }),
    'unresponsive shutdown': () => ({
      entry: { command: 'sh', args: ['-c', "trap '' TERM; sleep 30", 'observer'] },
      shutdownGraceMs: 200
    })
  }

  for (const [name, options] of Object.entries(failures)) {
    it(`an observer ${name} failure leaves the hook and its result unchanged`, async () => {
      const work = repository()
      testScript(0)
      const hookRun = () =>
        spawnSyncBudgeted('sh', [join(work, '.git', 'hooks', 'pre-push')], {
          cwd: work,
          env: childEnv(),
          encoding: 'utf8',
          input: ''
        })
      const baseline = hookRun()
      const session = await beginProgressSession({
        runDir: runDir(),
        task: TASK,
        worktreePath: work,
        logPath: logPath(),
        observer: options()
      })
      const run = hookRun()
      const stopping = Date.now()
      await session.end()
      expect(Date.now() - stopping).toBeLessThan(10_000)
      expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({
        status: baseline.status,
        stdout: baseline.stdout,
        stderr: baseline.stderr
      })
      expect(liveObservers()).toEqual([])
    }, 60_000)
  }
})

describe('driver death and cancellation', () => {
  it('an observer whose driver died exits by itself, and a copier whose hook died does too', async () => {
    const work = repository()
    // A driver process that starts an observer and is then killed without stopping it.
    const script = join(base, 'driver.ts')
    writeFileSync(
      script,
      [
        `import { beginProgressSession } from ${JSON.stringify(PROGRESS_MODULE)}`,
        `import { progressObserverEntry } from ${JSON.stringify(PROGRAMS_MODULE)}`,
        `await beginProgressSession({ runDir: ${JSON.stringify(runDir())}, task: ${TASK}, worktreePath: ${JSON.stringify(work)}, logPath: ${JSON.stringify(logPath())}, observer: { entry: progressObserverEntry() } })`,
        "process.stdout.write('started\\n')",
        'setInterval(() => {}, 1000)'
      ].join('\n')
    )
    const driver = spawn('bun', [script], { stdio: ['ignore', 'pipe', 'inherit'], env: childEnv() })
    // A driver that never reports in is killed rather than left to hang the test.
    const driverBudget = setTimeout(() => driver.kill('SIGKILL'), 20_000)
    await new Promise<void>((resolve) => driver.stdout?.on('data', () => resolve()))
    clearTimeout(driverBudget)
    const observers = liveObservers()
    expect(observers).toHaveLength(1)
    driver.kill('SIGKILL')
    const deadline = Date.now() + 10_000
    while (liveObservers().length > 0 && Date.now() < deadline) await Bun.sleep(100)
    expect(liveObservers()).toEqual([])

    // A copier is the hook's child: with its hook gone it stops following.
    const capture = join(base, 'capture.log')
    writeFileSync(capture, '')
    const session = await beginProgressSession({
      runDir: runDir(),
      task: TASK,
      worktreePath: work,
      logPath: logPath(),
      observer: { entry: progressObserverEntry() }
    })
    const hook = spawn('sh', ['-c', `bun ${HELPER} follow ${capture} tests-1 1 & echo $!; sleep 30`], {
      cwd: work,
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const copier = Number(await new Promise<string>((resolve) => hook.stdout?.once('data', (d) => resolve(String(d)))))
    await Bun.sleep(800)
    hook.kill('SIGKILL')
    const copierDeadline = Date.now() + 10_000
    const alive = () => {
      try {
        process.kill(copier, 0)
        return true
      } catch {
        return false
      }
    }
    while (alive() && Date.now() < copierDeadline) await Bun.sleep(100)
    expect(alive()).toBe(false)
    await session.end()
  }, 60_000)

  it('ending the session — what a cancelled push runs on its way out — stops the observer', async () => {
    const work = repository()
    const session = await beginProgressSession({
      runDir: runDir(),
      task: TASK,
      worktreePath: work,
      logPath: logPath(),
      observer: { entry: progressObserverEntry() }
    })
    expect(liveObservers()).toHaveLength(1)
    await session.end()
    expect(liveObservers()).toEqual([])
    expect(existsSync(join(work, '.git', PROGRESS_MARKER))).toBe(false)
  }, 30_000)
})

describe('the progress helper is a composition root of its own', () => {
  it('resolves the progress directory from the default runtime folder, with no runtime directory handed down', async () => {
    const work = repository()
    // No `VINAYA_RUNTIME_DIR`: the helper resolves the per-repository default under its own home, which reads the
    // repository's configuration through the provider the helper installs.
    const home = join(base, 'home')
    const runtime = join(home, '.vinaya', 'runtime', 'o-r')
    // The driver side runs in this process: its session lives where the helper's default resolves.
    setEnv('VINAYA_RUNTIME_DIR', runtime)
    const session = await beginProgressSession({
      runDir: join(runtime, 'engine-runs', String(TASK)),
      task: TASK,
      worktreePath: work,
      logPath: join(runtime, 'tasks-execution', String(TASK), 'output', 'driver.log'),
      observer: { entry: progressObserverEntry() }
    })
    try {
      expect(session.dir).not.toBeNull()
      const env = childEnv()
      delete env.VINAYA_RUNTIME_DIR
      const out = spawnSyncBudgeted('bun', [HELPER, 'dir'], {
        cwd: work,
        encoding: 'utf8',
        env: { ...env, HOME: home, VINAYA_REPO: 'o/r' }
      })
      expect(out.stdout).toBe('on\n')
      expect(out.status).toBe(0)
    } finally {
      await session.end()
    }
  }, 30_000)
})
