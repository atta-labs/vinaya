import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  copyListingProbe,
  coverageOfRun,
  exitStatusOutcome,
  indexRecordedTest,
  isReadRecord,
  lookupFolders,
  mergeShardRecords,
  moduleLookups,
  type NativeGroup,
  PROBE_FILE,
  parseShard,
  passedWhileRecorded,
  probedLaunch,
  READ_RECORD_SCHEMA,
  READ_RECORD_VERSION,
  RECORD_FILE,
  type ReadRecord,
  type RecordedTest,
  readProbeLog,
  readShardOutputs,
  readsOfTrace,
  recordCommand,
  recordedTestOf,
  recordReach,
  repositoryFolder,
  SHARD_FILE,
  STRACE_ARGS,
  type Shard,
  type ShardManifest,
  type TestIdentity,
  scannedFolders,
  scanSources,
  shardTests,
  type TraceOptions,
  withCoverage,
  withProbeFirst,
  workspacePackages
} from '@attalabs/test-selection'
import { RECORD_FILE as FETCHED_RECORD_FILE } from '../test-suites/read-records.js'
import { GROUP_TIME_LIMIT_MS, groupOutcomeOf, runnerLaunch } from '../test-suites/schedule.js'
import { absoluteOf, globPrefix, PROBE_LOG_ENV } from './listing-probe.js'
import { REPOSITORY_COMMAND, REPOSITORY_RECORDER, tracedLaunch } from './record-reads.js'

/**
 * The record entries the repository's recorder built for the captured trace and probe log before the recorder moved
 * into the selection package, as the record file writes them: every field, in its order. The moved recorder must build
 * exactly these.
 */
const PINNED_RECORD =
  '{"reads":["bun.lock#zod","fixtures/data","lib/modules"],"listed":["bin","docs","fixtures/data","fixtures/tree","fixtures/tree/deep","harness/x","lib/cache","lib/modules","packages/core/src","scripts","tmp-unknown"],"scanned":["bin","docs","fixtures/data","fixtures/tree/","harness/x","packages/core/src","scripts","tmp-unknown"]}'
const PINNED_FALLBACK_RECORD =
  '{"reads":["bun.lock#zod","fixtures/data","lib/modules"],"listed":["bin","docs","fixtures/data","fixtures/tree","fixtures/tree/deep","harness/x","lib/cache","lib/modules","packages/core/src","scripts","tmp-unknown"],"scanned":["bin","docs","fixtures/data","fixtures/tree/","harness/x","packages/core/src","scripts","tmp-unknown"],"fallback":"git-read","gitReaders":["git cat-file -p HEAD","git show HEAD"],"branchesOnPlatform":true}'

/** A record entry without the fields version 2 added, as a version-1 record holds it. */
const version1Fields = (entry: RecordedTest): RecordedTest => {
  const { opens: _opens, childOpens: _childOpens, coverage: _coverage, ...v1 } = entry
  return v1
}

const TESTS = [
  'apps/cli/tests/b.test.ts',
  'apps/cli/tests/a.test.ts',
  'harness/kernel/tests/c.test.ts',
  'harness/kernel/tests/d.test.ts',
  'packages/x/tests/e.test.ts',
  'packages/x/tests/f.test.ts',
  'scripts/test-suites/g.test.ts'
]

const entry = (test: string): RecordedTest => ({
  reads: [test, `${test.split('/')[0]}/package.json`].sort(),
  listed: ['.'],
  // A record taken with the listing probe carries `scanned`, one taken before it does not: the merge keeps both.
  ...(test.startsWith('apps/') ? { scanned: test.endsWith('a.test.ts') ? ['.'] : [] } : {}),
  ...(test.endsWith('c.test.ts') ? { fallback: 'git-read' as const } : {}),
  ...(test.endsWith('e.test.ts') ? { branchesOnPlatform: true } : {})
})

/** The record an unsharded run writes: every passing test, keys sorted. `f` did not pass, so it has no entry. */
const UNRECORDED = ['packages/x/tests/f.test.ts']
const fullRecord = (commit = 'abc123'): ReadRecord => {
  const tests: Record<string, RecordedTest> = {}
  for (const test of [...TESTS].sort()) if (!UNRECORDED.includes(test)) tests[test] = entry(test)
  return { schema: READ_RECORD_SCHEMA, schemaVersion: 1, commit, platform: 'linux', tests }
}

/** What one shard writes: its partial record and manifest, built the way `recordReads` builds them. */
const shardOutput = (shard: Shard, commit = 'abc123'): { shard: ShardManifest; record: ReadRecord } => {
  const slice = shardTests(TESTS, shard)
  const tests: Record<string, RecordedTest> = {}
  for (const test of slice) if (!UNRECORDED.includes(test)) tests[test] = entry(test)
  return {
    shard: { ...shard, commit, tests: slice, unrecorded: slice.filter((t) => UNRECORDED.includes(t)) },
    record: { schema: READ_RECORD_SCHEMA, schemaVersion: 1, commit, platform: 'linux', tests }
  }
}

const allShards = (count: number) => Array.from({ length: count }, (_, at) => shardOutput({ index: at + 1, count }))

describe('parseShard', () => {
  it('reads <i>/<n> with 1 <= i <= n and refuses anything else', () => {
    expect(parseShard('1/8')).toEqual({ index: 1, count: 8 })
    expect(parseShard('8/8')).toEqual({ index: 8, count: 8 })
    for (const bad of ['0/8', '9/8', '1/0', '1', 'a/b', '1/8/2', '-1/8']) expect(parseShard(bad)).toBeNull()
  })
})

describe('shardTests', () => {
  for (const count of [1, 2, 3, 7, 8, 10]) {
    it(`puts every test in exactly one of ${count} shard(s), with sizes within one of each other`, () => {
      const slices = Array.from({ length: count }, (_, at) => shardTests(TESTS, { index: at + 1, count }))
      const seen = slices.flat()
      expect(seen.sort()).toEqual([...TESTS].sort())
      expect(new Set(seen).size).toBe(TESTS.length)
      const sizes = slices.map((s) => s.length)
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1)
    })
  }

  it('does not depend on the order the tests arrive in', () => {
    const shard = { index: 2, count: 3 }
    expect(shardTests([...TESTS].reverse(), shard)).toEqual(shardTests(TESTS, shard))
  })
})

describe('mergeShardRecords', () => {
  for (const count of [1, 3, 8]) {
    it(`merges ${count} shard(s) into the record an unsharded run writes`, () => {
      const merged = mergeShardRecords(allShards(count).reverse())
      expect(merged.record).toEqual(fullRecord())
      expect(JSON.stringify(merged.record)).toBe(JSON.stringify(fullRecord()))
      expect(merged.attempted).toEqual([...TESTS].sort())
      expect(merged.unrecorded).toEqual(UNRECORDED)
    })
  }

  it('refuses a missing shard', () => {
    expect(() => mergeShardRecords(allShards(3).slice(1))).toThrow('expected shards 1..3 exactly once')
  })

  it('refuses a shard given twice', () => {
    const parts = allShards(2)
    expect(() => mergeShardRecords([...parts, parts[0] as (typeof parts)[number]])).toThrow('exactly once')
  })

  it('refuses shards of different counts', () => {
    expect(() => mergeShardRecords([shardOutput({ index: 1, count: 2 }), shardOutput({ index: 2, count: 3 })])).toThrow(
      'exactly once'
    )
  })

  it('refuses shards recorded at different commits', () => {
    expect(() =>
      mergeShardRecords([shardOutput({ index: 1, count: 2 }), shardOutput({ index: 2, count: 2 }, 'def456')])
    ).toThrow('another commit')
  })

  it('refuses a test attempted by two shards', () => {
    const [one, two] = allShards(2) as [ReturnType<typeof shardOutput>, ReturnType<typeof shardOutput>]
    two.shard.tests.push(one.shard.tests[0] as string)
    expect(() => mergeShardRecords([one, two])).toThrow('recorded by two shards')
  })

  it('refuses nothing to merge', () => {
    expect(() => mergeShardRecords([])).toThrow('no shard output')
  })

  it('keeps the shards’ record version, and refuses shards that wrote records of different versions', () => {
    const v2 = allShards(2).map((part) => ({
      ...part,
      record: { ...part.record, schemaVersion: READ_RECORD_VERSION }
    }))
    expect(mergeShardRecords(v2).record.schemaVersion).toBe(2)
    expect(mergeShardRecords(allShards(2)).record.schemaVersion).toBe(1)
    expect(() => mergeShardRecords([v2[0] as (typeof v2)[number], allShards(2)[1] as (typeof v2)[number]])).toThrow(
      'shard 2 wrote a version-1 record, not version 2'
    )
  })
})

describe('readShardOutputs', () => {
  it('reads each shard folder the merge job downloads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-record-shards-'))
    try {
      for (const part of allShards(3)) {
        const folder = join(dir, `read-record-part-${part.shard.index}`)
        mkdirSync(folder)
        writeFileSync(join(folder, SHARD_FILE), JSON.stringify(part.shard))
        writeFileSync(join(folder, RECORD_FILE), JSON.stringify(part.record))
      }
      expect(mergeShardRecords(readShardOutputs(dir)).record).toEqual(fullRecord())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a folder whose record is not a read record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-record-shards-'))
    try {
      const folder = join(dir, 'read-record-part-1')
      mkdirSync(folder)
      writeFileSync(join(folder, SHARD_FILE), JSON.stringify(shardOutput({ index: 1, count: 1 }).shard))
      writeFileSync(join(folder, RECORD_FILE), JSON.stringify({ schema: 'something-else' }))
      expect(() => readShardOutputs(dir)).toThrow('is not a read record')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('carries each test’s scanned folders through the merge, and leaves them out where a shard recorded none', () => {
    const merged = mergeShardRecords(allShards(3)).record.tests
    expect(merged['apps/cli/tests/a.test.ts']?.scanned).toEqual(['.'])
    expect(merged['apps/cli/tests/b.test.ts']?.scanned).toEqual([])
    expect(merged['harness/kernel/tests/d.test.ts']?.scanned).toBeUndefined()
  })
})

// ── The listing probe ───────────────────────────────────────────────────────

const FIXTURES = join(import.meta.dir, 'fixtures', 'listing-probe')
const TARGET = join(realpathSync(FIXTURES), 'target')

/** A scratch folder outside the repository holding a copy of the probe, as the recorder makes one. */
const probeScratch = (): { dir: string; probe: string; log: string } => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-listing-probe-')))
  // The shipped probe, copied as the package's recorder copies it, so every run below is a direct `bun --preload` of it.
  const probe = copyListingProbe(dir)
  expect(probe).toBe(join(dir, PROBE_FILE))
  return { dir, probe, log: join(dir, 'probe.jsonl') }
}

type ProbeLine = { pid: number; start?: true; list?: string; recursive?: boolean; whole?: string }
const logLines = (log: string): ProbeLine[] => {
  try {
    return readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ProbeLine)
  } catch {
    return []
  }
}

/** Runs a fixture with Bun, with the probe preloaded or without it, and returns what it printed. */
const runFixture = (args: string[], probe: { probe: string; log: string } | null): string => {
  const env: Record<string, string | undefined> = { ...process.env, [PROBE_LOG_ENV]: probe?.log }
  if (!probe) delete env[PROBE_LOG_ENV]
  const run = Bun.spawnSync([process.execPath, ...(probe ? ['--preload', probe.probe] : []), ...args], {
    cwd: FIXTURES,
    env,
    stdout: 'pipe',
    stderr: 'pipe'
  })
  if (run.exitCode !== 0) throw new Error(`${args.join(' ')} failed: ${run.stderr.toString()}`)
  return run.stdout.toString()
}

describe('the listing probe', () => {
  const FORMS = [
    'named',
    'namespace',
    'default',
    'require',
    'createRequire',
    'computed',
    'package',
    'promisesMember',
    'promisesImport',
    'opendir',
    'glob',
    'recursive',
    'url',
    'chdir'
  ]

  for (const form of FORMS) {
    it(`logs a listing made through the ${form} form, as its absolute folder, and changes nothing the fixture prints`, () => {
      const scratch = probeScratch()
      try {
        const probed = runFixture(['lists.ts', form], scratch)
        expect(probed).toBe(runFixture(['lists.ts', form], null))
        const lines = logLines(scratch.log)
        expect(lines[0]?.start).toBe(true)
        expect(lines.some((line) => line.list === TARGET && line.recursive === (form === 'recursive'))).toBe(true)
        expect(lines.every((line) => line.pid === lines[0]?.pid)).toBe(true)
      } finally {
        rmSync(scratch.dir, { recursive: true, force: true })
      }
    })
  }

  it('logs nothing for a fixture that only imports a module from the folder, and changes nothing it prints', () => {
    const scratch = probeScratch()
    try {
      expect(runFixture(['imports.ts'], scratch)).toBe(runFixture(['imports.ts'], null))
      expect(logLines(scratch.log).map((line) => Object.keys(line).sort())).toEqual([['pid', 'start']])
    } finally {
      rmSync(scratch.dir, { recursive: true, force: true })
    }
  })

  it('marks a process that starts a worker thread wholly scanned', () => {
    const scratch = probeScratch()
    try {
      expect(runFixture(['starts-worker.ts'], scratch)).toBe(runFixture(['starts-worker.ts'], null))
      expect(logLines(scratch.log).filter((line) => line.whole)).toEqual([
        { pid: logLines(scratch.log)[0]?.pid as number, whole: 'worker_threads.Worker' }
      ])
    } finally {
      rmSync(scratch.dir, { recursive: true, force: true })
    }
  })

  it('does not mark a process wholly scanned that only imports a module mentioning Bun’s resolve and bun:ffi', () => {
    const scratch = probeScratch()
    try {
      expect(runFixture(['imports-mention.ts'], scratch)).toBe(runFixture(['imports-mention.ts'], null))
      expect(logLines(scratch.log).map((line) => Object.keys(line).sort())).toEqual([['pid', 'start']])
    } finally {
      rmSync(scratch.dir, { recursive: true, force: true })
    }
  })

  // Each form and the whole-process lines it logs, in order: `linkSymbols` and `CFunction` call a pointer `cc` compiled
  // first from C that lists `target/` with raw syscalls, so each logs `cc` and then itself.
  const CALLS: [string, string[]][] = [
    ['resolveSync', ['Bun.resolveSync']],
    ['resolve', ['Bun.resolve']],
    ['namedResolveSync', ['Bun.resolveSync']],
    ['dlopen', ['bun:ffi.dlopen']],
    ['namespaceDlopen', ['bun:ffi.dlopen']],
    ['dynamicDlopen', ['bun:ffi.dlopen']],
    ['requireDlopen', ['bun:ffi.dlopen']],
    ['cc', ['bun:ffi.cc']],
    ['linkSymbols', ['bun:ffi.cc', 'bun:ffi.linkSymbols']],
    ['CFunction', ['bun:ffi.cc', 'bun:ffi.CFunction']]
  ]
  for (const [form, whole] of CALLS) {
    const what = whole.at(-1) as string
    it(`marks a process that calls ${what} through the ${form} form wholly scanned, and changes nothing it prints`, () => {
      const scratch = probeScratch()
      try {
        const probed = runFixture(['resolves.ts', form], scratch)
        expect(probed).toBe(runFixture(['resolves.ts', form], null))
        // `bun:ffi` keeps its other exports, and every import form sees the one wrapped `dlopen`.
        expect(JSON.parse(probed)).toMatchObject({ form, sameDlopen: true })
        const lines = logLines(scratch.log)
        expect(lines.filter((line) => line.whole)).toEqual(
          whole.map((name) => ({ pid: lines[0]?.pid as number, whole: name }))
        )
      } finally {
        rmSync(scratch.dir, { recursive: true, force: true })
      }
    })
  }

  it('runs first when it heads the run configuration’s preload list, and the shell keeps its helpers', () => {
    const scratch = probeScratch()
    const project = join(scratch.dir, 'project')
    mkdirSync(project)
    try {
      writeFileSync(
        join(project, 'lists-at-load.ts'),
        "import { readdirSync } from 'node:fs'\nreaddirSync(import.meta.dir)\n"
      )
      writeFileSync(
        join(project, 'shell.test.ts'),
        [
          "import { $ } from 'bun'",
          "import { expect, it } from 'bun:test'",
          "it('shell', async () => {",
          "  expect($.escape('a b')).toContain('a')",
          "  expect((await $`echo hi`.text()).trim()).toBe('hi')",
          '})'
        ].join('\n')
      )
      writeFileSync(join(project, 'bunfig.toml'), '[test]\npreload = "./lists-at-load.ts"\n')
      const launch = probedLaunch(
        { command: ['bun', 'test', './shell.test.ts'], env: {} },
        { cwd: project, report: join(scratch.dir, '0.xml'), probe: scratch.probe, log: scratch.log }
      )
      expect(readFileSync(join(scratch.dir, '0.xml.bunfig.toml'), 'utf8')).toContain(
        `preload = [${JSON.stringify(scratch.probe)}, "./lists-at-load.ts"]`
      )
      const run = Bun.spawnSync([process.execPath, ...launch.command.slice(1)], {
        cwd: project,
        env: { ...process.env, ...launch.env },
        stdout: 'pipe',
        stderr: 'pipe'
      })
      expect(run.exitCode).toBe(0)
      const lines = logLines(scratch.log)
      expect(lines[0]?.start).toBe(true)
      expect(lines.findIndex((line) => line.list === project)).toBeGreaterThan(0)
      expect(lines.some((line) => line.whole === 'Bun.$')).toBe(true)
    } finally {
      rmSync(scratch.dir, { recursive: true, force: true })
    }
  })

  it('resolves a URL, a file: string or a relative path to an absolute folder', () => {
    expect(absoluteOf(new URL('file:///work/repo/a/'))).toBe('/work/repo/a')
    expect(absoluteOf('file:///work/repo/b')).toBe('/work/repo/b')
    expect(absoluteOf('c/d', '/work/repo')).toBe('/work/repo/c/d')
    expect(absoluteOf(Buffer.from('/work/repo/e'))).toBe('/work/repo/e')
    expect(absoluteOf(3)).toBeNull()
  })

  it('takes a glob’s static prefix against its cwd, and a wildcard segment with more after it reaches beneath', () => {
    expect(globPrefix('src/*.ts', '/r')).toEqual({ folder: '/r/src', recursive: false })
    expect(globPrefix('src/*/index.ts', '/r')).toEqual({ folder: '/r/src', recursive: true })
    expect(globPrefix('src/**', '/r')).toEqual({ folder: '/r/src', recursive: true })
    expect(globPrefix('*.json', '/r')).toEqual({ folder: '/r', recursive: false })
    expect(globPrefix('/abs/x/{a,b}.ts', '/r')).toEqual({ folder: '/abs/x', recursive: false })
    expect(globPrefix('lib/a.ts', '/r')).toEqual({ folder: '/r/lib', recursive: false })
  })
})

describe('the run configuration', () => {
  const P = '/scratch/listing-probe.ts'
  it('puts the probe first in a [test] preload string or list, single- or multi-line', () => {
    expect(withProbeFirst('[test]\npreload = "./a.ts"\n', P)).toBe(`[test]\npreload = ["${P}", "./a.ts"]\n`)
    expect(withProbeFirst("[test]\npreload = ['./a.ts'] # one\n", P)).toBe(
      `[test]\npreload = ["${P}", './a.ts'] # one\n`
    )
    expect(withProbeFirst('[test]\npreload = ["./a.ts", "./b.ts"]\n', P)).toBe(
      `[test]\npreload = ["${P}", "./a.ts", "./b.ts"]\n`
    )
    expect(withProbeFirst('[test]\npreload = [\n  "./a.ts",\n]\n', P)).toBe(
      `[test]\npreload = ["${P}", \n  "./a.ts",\n]\n`
    )
    expect(withProbeFirst('[test]\npreload = []\n', P)).toBe(`[test]\npreload = ["${P}"]\n`)
  })

  it('adds a list to a [test] table without one, or a table to a configuration without one, and leaves other tables', () => {
    const reporter = '[test.reporter]\njunit = "r.xml"\n'
    expect(withProbeFirst(`[test]\ntimeout = 5\n${reporter}`, P)).toBe(
      `[test]\npreload = ["${P}"]\ntimeout = 5\n${reporter}`
    )
    expect(withProbeFirst(reporter, P)).toBe(`${reporter}[test]\npreload = ["${P}"]\n`)
    expect(withProbeFirst('[run]\npreload = "./x.ts"\n', P)).toBe(
      `[run]\npreload = "./x.ts"\n[test]\npreload = ["${P}"]\n`
    )
    expect(withProbeFirst('', P)).toBe(`[test]\npreload = ["${P}"]\n`)
  })

  it('rewrites the configuration the launch names, or writes one from the folder’s own and passes it', () => {
    const scratch = probeScratch()
    try {
      const given = join(scratch.dir, '1.xml.bunfig.toml')
      writeFileSync(given, '[test]\npreload = "./p.ts"\n')
      const rewritten = probedLaunch(
        { command: ['bun', `--config=${given}`, 'test', 'a.test.ts'], env: { A: '1' } },
        { cwd: scratch.dir, report: join(scratch.dir, '1.xml'), probe: P, log: scratch.log }
      )
      expect(rewritten.command).toEqual(['bun', `--config=${given}`, 'test', 'a.test.ts'])
      expect(rewritten.env).toEqual({ A: '1', [PROBE_LOG_ENV]: scratch.log })
      expect(readFileSync(given, 'utf8')).toBe(`[test]\npreload = ["${P}", "./p.ts"]\n`)

      const folder = join(scratch.dir, 'folder')
      mkdirSync(folder)
      writeFileSync(join(folder, 'bunfig.toml'), '[test]\ntimeout = 9\n')
      const written = probedLaunch(
        { command: ['bun', 'test', 'b.test.ts'], env: {} },
        { cwd: folder, report: join(scratch.dir, '2.xml'), probe: P, log: scratch.log }
      )
      expect(written.command).toEqual([
        'bun',
        `--config=${join(scratch.dir, '2.xml.bunfig.toml')}`,
        'test',
        'b.test.ts'
      ])
      expect(readFileSync(join(scratch.dir, '2.xml.bunfig.toml'), 'utf8')).toBe(
        `[test]\npreload = ["${P}"]\ntimeout = 9\n`
      )
      expect(readFileSync(join(folder, 'bunfig.toml'), 'utf8')).toBe('[test]\ntimeout = 9\n')
    } finally {
      rmSync(scratch.dir, { recursive: true, force: true })
    }
  })

  it('traces the calls that start threads and processes and change folders, so each read is attributed to its process', () => {
    expect(STRACE_ARGS.join(' ')).toContain('trace=%file,getdents64,chdir,fchdir,clone,clone3,fork,vfork')
    // Paths stay readable, and no status filter drops the failed lookups the record keeps.
    expect(STRACE_ARGS).toContain('-yy')
    expect(STRACE_ARGS.join(' ')).toContain('-s 4096')
    expect(STRACE_ARGS.join(' ')).not.toContain('status=')
  })
})

// ── Scanned folders ─────────────────────────────────────────────────────────

describe('scanned folders', () => {
  const ROOT = '/work/repo'
  const options: TraceOptions = {
    repoRoot: ROOT,
    startCwd: ROOT,
    realpath: (absolute) => absolute,
    packageDirs: [],
    dependencyInput: 'bun.lock'
  }
  const folderOf = (absolute: string) => repositoryFolder(absolute, options)

  it('yield, from a captured trace and probe log, the folders each process’s code listed', () => {
    const probe = readProbeLog(readFileSync(join(FIXTURES, 'captured.probe.jsonl'), 'utf8'))
    expect([...probe.starts].sort()).toEqual(['100', '400', '600', '800'])
    expect([...probe.wholly]).toEqual(['400'])
    const result = readsOfTrace(readFileSync(join(FIXTURES, 'captured.trace'), 'utf8'), {
      ...options,
      probe: { log: '/scratch/3.probe.jsonl', starts: probe.starts, wholly: probe.wholly }
    })
    expect([...result.listed].sort()).toEqual([
      'bin',
      'docs',
      'fixtures/data',
      'fixtures/tree',
      'fixtures/tree/deep',
      'harness/x',
      'lib/cache',
      'lib/modules',
      'packages/core/src',
      'scripts',
      'tmp-unknown'
    ])
    // Not scanned: `lib/modules` (the probed test process's resolver, from a thread whose start arrived late) and
    // `lib/cache` (a probed child's resolver, before it re-executed). Scanned: git's listing (no probe), a nested
    // `bun` without the probe, a process the probe marked whole, a thread of no known process, the re-executed
    // `find`, a reused process id that never opened the log, and what the probe logged.
    expect([...result.processScanned].sort()).toEqual([
      'bin',
      'docs',
      'harness/x',
      'packages/core/src',
      'scripts',
      'tmp-unknown'
    ])
    expect(
      scannedFolders({ listed: result.listed, processScanned: result.processScanned, probe, resolves: false, folderOf })
    ).toEqual([
      'bin',
      'docs',
      'fixtures/data',
      'fixtures/tree/',
      'harness/x',
      'packages/core/src',
      'scripts',
      'tmp-unknown'
    ])
  })

  it('build, from a captured trace and probe log, exactly the record entry the record file holds', () => {
    const probe = readProbeLog(readFileSync(join(FIXTURES, 'captured.probe.jsonl'), 'utf8'))
    const result = readsOfTrace(readFileSync(join(FIXTURES, 'captured.trace'), 'utf8'), {
      ...options,
      probe: { log: '/scratch/3.probe.jsonl', starts: probe.starts, wholly: probe.wholly }
    })
    const recorded = recordedTestOf({ result, probe, trace: options, sourceRoot: ROOT, packages: new Map() })
    // The version-1 fields are exactly what they were; version 2 appends the open counts (two threads of the test's
    // process opened a folder each) and no child opens.
    expect(JSON.stringify(version1Fields(recorded))).toBe(PINNED_RECORD)
    expect(JSON.stringify(recorded)).toBe(
      `${PINNED_RECORD.slice(0, -1)},"opens":{"fixtures/data":1,"lib/modules":1},"childOpens":[]}`
    )
    // A read source that branches on the platform, and a git content read, add their fields in the same order.
    const sources = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-pinned-record-')))
    try {
      mkdirSync(join(sources, 'fixtures'))
      writeFileSync(join(sources, 'fixtures', 'data'), 'if (process.platform === "linux") {}\n')
      const withFallback = recordedTestOf({
        result: { ...result, git: true, gitReaders: new Set(['git cat-file -p HEAD', 'git show HEAD']) },
        probe,
        trace: options,
        sourceRoot: sources,
        packages: new Map()
      })
      expect(JSON.stringify(version1Fields(withFallback))).toBe(PINNED_FALLBACK_RECORD)
    } finally {
      rmSync(sources, { recursive: true, force: true })
    }
  })

  it('count every listing when no probe ran', () => {
    const result = readsOfTrace(readFileSync(join(FIXTURES, 'captured.trace'), 'utf8'), options)
    expect([...result.processScanned].sort()).toEqual([...result.listed].sort())
  })

  // Fixture sources the scan reads, never runs: a tree laid out as a repository, with `packages/pkg` a workspace package.
  const LOOKUPS = join(import.meta.dir, 'fixtures', 'module-lookups')
  const WORKSPACE = new Map([['@scope/pkg', 'packages/pkg']])
  const LISTED = ['.', 'packages/pkg', 'src/widgets', 'tests']
  const probe = readProbeLog('{"pid":1,"start":true}\n')
  const scannedOf = (reads: string[], packages: ReadonlyMap<string, string> = WORKSPACE): string[] => {
    const sources = scanSources(LOOKUPS, reads, packages)
    return scannedFolders({
      listed: LISTED,
      processScanned: [],
      probe,
      resolves: sources.resolves,
      resolved: sources.resolved,
      folderOf
    })
  }

  it('count only the root, and the workspace package’s folder, for a lookup of a bare literal specifier', () => {
    expect(scanSources(LOOKUPS, ['tests/bare-lookup.ts'], WORKSPACE)).toEqual({
      branchesOnPlatform: false,
      resolves: false,
      resolved: ['.', 'packages/pkg']
    })
    expect(scannedOf(['tests/bare-lookup.ts'])).toEqual(['.', 'packages/pkg'])
    // Not a workspace package: only the root, where the root `baseUrl` can map it.
    expect(scannedOf(['tests/bare-lookup.ts'], new Map())).toEqual(['.'])
  })

  it('count only the folder a relative literal module mock names, from the source’s folder', () => {
    expect(scannedOf(['tests/relative-mock.ts'])).toEqual(['src/widgets'])
    // An added `.tsx` the mock's extensionless specifier now finds still selects the test.
    const index = indexRecordedTest({
      reads: ['tests/relative-mock.ts'],
      listed: LISTED,
      scanned: scannedOf(['tests/relative-mock.ts'])
    })
    expect(recordReach(index, { path: 'src/widgets/widget.tsx', status: 'added' })?.detail).toContain('own code listed')
    // A module added to a folder the mock cannot reach does not.
    expect(recordReach(index, { path: 'tests/other.ts', status: 'added' })).toBeNull()
  })

  it('count every listed folder for a lookup whose specifier is computed', () => {
    expect(scanSources(LOOKUPS, ['tests/computed-lookup.ts'], WORKSPACE).resolves).toBe(true)
    expect(scannedOf(['tests/relative-mock.ts', 'tests/computed-lookup.ts'])).toEqual(LISTED)
  })

  it('count nothing for a source that only mentions Bun’s resolve functions or bun:ffi, which the probe wraps', () => {
    expect(scanSources(LOOKUPS, ['tests/mentions-bun.ts'], WORKSPACE)).toEqual({
      branchesOnPlatform: false,
      resolves: false,
      resolved: []
    })
    expect(scannedOf(['tests/mentions-bun.ts'])).toEqual([])
  })

  it('count nothing for a source that does not look a module up, or a file that is not a module source', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-scan-sources-')))
    try {
      mkdirSync(join(repo, 'tests'))
      writeFileSync(join(repo, 'tests', 'plain.test.ts'), "import { a } from './a'\n")
      writeFileSync(join(repo, 'notes.md'), 'require.resolve(name) is mentioned here only\n')
      expect(scanSources(repo, ['tests/plain.test.ts', 'notes.md'])).toEqual({
        branchesOnPlatform: false,
        resolves: false,
        resolved: []
      })
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('name each workspace package’s folder by its package.json name', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-workspace-packages-')))
    try {
      for (const [dir, name] of [
        ['packages/a', '@scope/a'],
        ['apps/b', 'b']
      ] as const) {
        mkdirSync(join(repo, dir), { recursive: true })
        writeFileSync(join(repo, dir, 'package.json'), JSON.stringify({ name }))
      }
      expect([...workspacePackages(repo, ['packages/a', 'apps/b', 'missing'])]).toEqual([
        ['@scope/a', 'packages/a'],
        ['b', 'apps/b']
      ])
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('resolve a literal specifier to the folders it can land in', () => {
    const packages = new Map([
      ['@attalabs/vinaya', 'apps/cli'],
      ['zod-like', 'packages/zod-like']
    ])
    const at = (specifier: string, source = 'apps/cli/tests/a.test.ts') => lookupFolders(specifier, source, packages)
    expect(at('./fixtures/x.json')).toEqual(['apps/cli/tests/fixtures'])
    expect(at('../src/widget')).toEqual(['apps/cli/src'])
    expect(at('./')).toEqual(['apps/cli/tests'])
    expect(at('..')).toEqual(['apps/cli'])
    expect(at('../../../../outside')).toEqual([])
    expect(at('@attalabs/vinaya/package.json')).toEqual(['.', 'apps/cli'])
    expect(at('@attalabs/vinaya')).toEqual(['.', 'apps/cli'])
    expect(at('@attalabs/vinaya/src/lib/x')).toEqual(['.', 'apps/cli/src/lib'])
    expect(at('zod-like/sub/')).toEqual(['.', 'packages/zod-like/sub'])
    expect(at('@other/pkg/package.json')).toEqual(['.'])
    expect(at('node:fs')).toEqual(['.'])
    for (const unknown of ['/abs/path', 'file:///abs/path', '#internal', '']) expect(at(unknown)).toBeNull()
  })

  it('find a literal lookup through any require function or module mock, and not a path or promise resolve', () => {
    for (const text of [
      'import.meta.resolve("./a")',
      'import.meta.resolveSync("./a")',
      'import.meta.require.resolve("./a")',
      "const req = createRequire(import.meta.url)\nreq.resolve('./a')",
      'const r = module.createRequire(here); r .resolve(`./a`)',
      'createRequire(import.meta.url).resolve("./a")',
      'jest.mock("./a", () => ({}))',
      'vi.doMock( "./a" )',
      "mock.module('./a', () => ({}))"
    ])
      expect(moduleLookups(text)).toEqual({ every: false, specifiers: ['./a'] })
    for (const text of [
      'path.resolve(a, b)',
      'await Promise.resolve(1)',
      'const req = createRequire(import.meta.url)\nreq("x")',
      'mockModule()',
      'Bun.resolveSync("./a", dir)',
      'await Bun.resolve(name, dir)',
      'import { resolveSync } from "bun"',
      'import { dlopen } from "bun:ffi"'
    ])
      expect(moduleLookups(text)).toEqual({ every: false, specifiers: [] })
  })

  it('count every listed folder for a lookup with no one literal specifier, or Bun’s file-system router', () => {
    for (const text of [
      'import.meta.resolve(name)',
      'import.meta.resolve(`./${name}`)',
      "import.meta.resolve('./a' + suffix)",
      'require.resolve("./a\\u0062")',
      'const resolve = require.resolve',
      'const req = createRequire(import.meta.url)\nreq.resolve(spec)',
      'jest.mock(path)',
      "mock.module('./a', () => ({}))\nmock.module(other, () => ({}))",
      'new Bun.FileSystemRouter({ dir })'
    ])
      expect(moduleLookups(text).every).toBe(true)
  })
})

// ── This repository records through the package ─────────────────────────────

// ── The version-2 record: open counts, child opens and coverage ─────────────

describe('the version-2 record', () => {
  // A hand-written trace of a Bun test run from `pkg` (its threads, a `chdir`, a child process, failed lookups and
  // results that arrive on `<... resumed>` lines), and the lcov report Bun wrote for a real run of the same layout.
  const RECORD_FIXTURES = join(import.meta.dir, 'fixtures', 'read-record')
  const ROOT = '/work/repo'
  const RUN_FOLDER = `${ROOT}/pkg`
  const options: TraceOptions = {
    repoRoot: ROOT,
    startCwd: RUN_FOLDER,
    realpath: (absolute) => absolute,
    packageDirs: [],
    dependencyInput: 'bun.lock'
  }
  /**
   * The reads and listed folders the version-1 trace reader (the default branch's before version 2) built from this
   * trace: failed lookups (`idle.tsx`, `absent.json`, `missing.json`, `child-missing`, the failed `chdir`'s folder)
   * included.
   */
  const VERSION_1 =
    '{"reads":["absent-folder","bun.lock#zod","pkg/fixtures/absent.json","pkg/fixtures/data.json","pkg/fixtures/other.json","pkg/lib","pkg/lib/after-failed-chdir.json","pkg/lib/child-missing","pkg/lib/idle.ts","pkg/lib/idle.tsx","pkg/lib/math.ts","pkg/lib/missing.json","pkg/tests/m.test.ts"],"listed":["pkg/lib"]}'
  const lcov = readFileSync(join(RECORD_FIXTURES, 'captured.lcov'), 'utf8')
  const entry = (): RecordedTest =>
    recordedTestOf({
      result: readsOfTrace(readFileSync(join(RECORD_FIXTURES, 'captured.trace'), 'utf8'), options),
      probe: readProbeLog(''),
      trace: options,
      sourceRoot: ROOT,
      packages: new Map(),
      coverage: coverageOfRun(lcov, RUN_FOLDER, options)
    })

  it('holds every read, failed probe and listed folder the version-1 record held from the same trace', () => {
    const recorded = entry()
    expect(JSON.stringify({ reads: recorded.reads, listed: recorded.listed })).toBe(VERSION_1)
    const v1 = JSON.parse(VERSION_1) as { reads: string[]; listed: string[] }
    for (const read of v1.reads) expect(recorded.reads).toContain(read)
    for (const folder of v1.listed) expect(recorded.listed).toContain(folder)
  })

  it('counts each successful open by the test’s own process, its thread included, and names what a child opened', () => {
    const recorded = entry()
    // `math.ts` twice by the process (a second open is a data read), `data.json` twice by its thread (once with the
    // result on a resumed line); a failed open, a failed resumed open and a stat count nothing.
    expect(recorded.opens).toEqual({
      'bun.lock#zod': 1,
      'pkg/fixtures/data.json': 2,
      'pkg/lib': 1,
      'pkg/lib/idle.ts': 1,
      'pkg/lib/math.ts': 2,
      'pkg/tests/m.test.ts': 1
    })
    // The child's opens never add to the process's counts.
    expect(recorded.childOpens).toEqual(['pkg/fixtures/other.json', 'pkg/lib/math.ts'])
  })

  it('resolves relative paths through each process’s chdir, a child starting in its parent’s, a failed chdir moving nothing', () => {
    const { reads } = entry()
    expect(reads).toContain('pkg/lib/missing.json')
    expect(reads).toContain('pkg/lib/child-missing')
    expect(reads).toContain('pkg/lib/after-failed-chdir.json')
  })

  it('stores Bun’s coverage per repository-relative source file, instrumented and executed lines as ranges', () => {
    const recorded = entry()
    // `idle.ts` was loaded but none of its lines ran; `scale` (lines 6 to 8) never ran.
    expect(recorded.coverage).toEqual({
      'pkg/lib/idle.ts': { instrumented: [[1, 2]], executed: [] },
      'pkg/lib/math.ts': {
        instrumented: [
          [1, 2],
          [6, 8],
          [11, 11]
        ],
        executed: [
          [1, 2],
          [11, 11]
        ]
      }
    })
    const record = { schema: READ_RECORD_SCHEMA, schemaVersion: READ_RECORD_VERSION, commit: 'c', platform: 'linux' }
    expect(isReadRecord({ ...record, tests: { 'pkg/tests/m.test.ts': recorded } })).toBe(true)
  })

  it('records no coverage for a run that left no lcov report, and drops a file outside the repository or installed', () => {
    expect(coverageOfRun(null, RUN_FOLDER, options)).toEqual({})
    const outside = ['SF:../../elsewhere.ts', 'DA:1,1', 'end_of_record', 'SF:../node_modules/zod/index.js', 'DA:1,1']
    expect(coverageOfRun(outside.join('\n'), RUN_FOLDER, options)).toEqual({})
    // A Vitest run is given no coverage, and its entry carries none: unknown, not empty.
    const vitest = recordedTestOf({
      result: readsOfTrace('', options),
      probe: readProbeLog(''),
      trace: options,
      sourceRoot: ROOT,
      packages: new Map()
    })
    expect(vitest.coverage).toBeUndefined()
  })

  it('asks Bun for lcov coverage in a folder the recorder names, right after the test command word', () => {
    expect(
      withCoverage(['bun', '--config=/s/0.xml.bunfig.toml', 'test', '--reporter=junit', 't/a.test.ts'], '/s/0.cov')
    ).toEqual([
      'bun',
      '--config=/s/0.xml.bunfig.toml',
      'test',
      '--coverage',
      '--coverage-reporter=lcov',
      '--coverage-dir=/s/0.cov',
      '--reporter=junit',
      't/a.test.ts'
    ])
  })
})

describe('this repository’s recorder', () => {
  it('hands the package everything that decides its record, and keeps the record file the selection fetches', () => {
    expect(REPOSITORY_RECORDER.launch).toBe(tracedLaunch)
    expect(REPOSITORY_RECORDER.outcome).toBe(groupOutcomeOf)
    expect(REPOSITORY_RECORDER.timeLimitMs).toBe(GROUP_TIME_LIMIT_MS)
    expect(REPOSITORY_RECORDER.dependencyInput).toBe('bun.lock')
    expect(RECORD_FILE).toBe(FETCHED_RECORD_FILE)
    expect(REPOSITORY_COMMAND.name).toBe('vinaya record-reads')
  })

  const test = 'pkg/t/a.test.ts'
  const group: NativeGroup = {
    id: 'bun@default',
    suite: 'bun',
    owner: '@fx/x',
    kind: 'workspace',
    runner: 'bun',
    cwd: 'pkg',
    preload: null,
    environment: {},
    configuration: 'default',
    scope: 'files',
    reason: null,
    tests: [test],
    args: ['./t/a.test.ts'],
    exclude: []
  }
  it('gives a traced Bun run ten times its time limit and the time scale, leaves a Vitest launch alone, and gives the scheduler’s own launch neither', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-record-launch-')))
    try {
      const timeoutOf = (command: string[]) => command.filter((arg) => arg.startsWith('--timeout'))
      const limited: NativeGroup = { ...group, environment: { timeoutMs: 30_000 } }
      const scheduled = runnerLaunch(limited, join(root, '0.xml'), root)
      expect(timeoutOf(scheduled.command)).toEqual(['--timeout=30000'])
      expect(scheduled.env.VINAYA_TEST_TIME_SCALE).toBeUndefined()
      const traced = tracedLaunch(limited, join(root, '0.xml'), root)
      expect(timeoutOf(traced.command)).toEqual(['--timeout=300000'])
      expect(traced.env).toEqual({ ...scheduled.env, VINAYA_TEST_TIME_SCALE: '10' })
      // Only the limit changes: the rest of the command is the scheduler's own, in its order.
      expect(traced.command.map((arg) => (arg.startsWith('--timeout') ? '--timeout' : arg))).toEqual(
        scheduled.command.map((arg) => (arg.startsWith('--timeout') ? '--timeout' : arg))
      )

      // No limit in the command: Bun's own 5,000 ms default, times ten, goes in right after `test`.
      const none = runnerLaunch(group, join(root, '1.xml'), root)
      expect(timeoutOf(none.command)).toEqual([])
      const added = tracedLaunch(group, join(root, '1.xml'), root)
      expect(timeoutOf(added.command)).toEqual(['--timeout=50000'])
      expect(added.command[added.command.indexOf('test') + 1]).toBe('--timeout=50000')
      expect(added.env.VINAYA_TEST_TIME_SCALE).toBe('10')
      expect(none.env.VINAYA_TEST_TIME_SCALE).toBeUndefined()

      const vitest: NativeGroup = { ...group, runner: 'vitest', args: ['t/a.test.ts'] }
      expect(tracedLaunch(vitest, join(root, '2.json'), root)).toEqual(runnerLaunch(vitest, join(root, '2.json'), root))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const junit = (files: string[]) =>
    [
      '<testsuites name="bun test" failures="0">',
      ...files.map((file) => `<testsuite name="${file}" file="${file}" failures="0"></testsuite>`),
      '</testsuites>'
    ].join('\n')

  it('records a run only when it exits 0 and its report says the one file passed; a missing or irregular report records nothing', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-record-outcome-')))
    try {
      const recorded = (status: number | null, report: string | null) =>
        passedWhileRecorded(
          status,
          REPOSITORY_RECORDER.outcome(group, { status, signal: null, report }, root, [root]),
          test
        )
      expect(recorded(0, junit(['t/a.test.ts']))).toBe(true)
      expect(recorded(0, null)).toBe(false)
      expect(recorded(0, junit(['t/a.test.ts', 't/other.test.ts']))).toBe(false)
      expect(recorded(0, junit([]))).toBe(false)
      expect(recorded(1, junit(['t/a.test.ts']))).toBe(false)
      // The package's default, for a consumer with no report: the exit status alone confirms the one file.
      const plain = (status: number | null, signal: string | null = null) =>
        passedWhileRecorded(status, exitStatusOutcome(group, { status, signal, report: null }, root, [root]), test)
      expect(plain(0)).toBe(true)
      expect(plain(1)).toBe(false)
      expect(plain(null, 'SIGKILL')).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses a host that is not Linux, or has no strace, with one message, and a missing --out with its usage', async () => {
    const out = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-record-refuse-')))
    try {
      const hosts = [
        [{ platform: 'darwin' as const }, 'vinaya record-reads: the recorder runs on Linux only (strace)\n'],
        [
          { platform: 'linux' as const, hasTracer: () => false },
          'vinaya record-reads: strace cannot be started: the recorder traces every test with it\n'
        ]
      ] as const
      for (const [host, message] of hosts) {
        const written: string[] = []
        const status = await recordCommand(['--out', out], {
          ...REPOSITORY_COMMAND,
          ...host,
          write: (text) => written.push(text)
        })
        expect(status).toBe(2)
        expect(written).toEqual([message])
      }
      const written: string[] = []
      expect(await recordCommand([], { ...REPOSITORY_COMMAND, write: (text) => written.push(text) })).toBe(2)
      expect(written).toEqual([REPOSITORY_COMMAND.usage as string])
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

describe('a record that keeps an earlier entry', () => {
  it('is still one the reader’s own check accepts, with its version unchanged', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-record-earlier-')))
    try {
      const commit = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: import.meta.dir })
        .stdout.toString()
        .trim()
      const [passed, failed] = ['packages/x/tests/e.test.ts', UNRECORDED[0] as string]
      const current = { ...fullRecord(commit), schemaVersion: READ_RECORD_VERSION, tests: { [passed]: entry(passed) } }
      const shard = join(root, 'parts', '1')
      mkdirSync(shard, { recursive: true })
      writeFileSync(
        join(shard, SHARD_FILE),
        JSON.stringify({ index: 1, count: 1, commit, tests: [passed, failed], unrecorded: [failed] })
      )
      writeFileSync(join(shard, RECORD_FILE), JSON.stringify(current))
      const earlier = join(root, 'earlier.json')
      writeFileSync(earlier, JSON.stringify({ ...fullRecord('def456'), tests: { [failed]: entry(failed) } }))
      const status = await recordCommand(
        ['--merge', join(root, 'parts'), '--earlier', earlier, '--out', join(root, 'out')],
        {
          ...REPOSITORY_COMMAND,
          cwd: import.meta.dir,
          inventory: () => ({
            tests: [passed, failed].map((id) => ({ id }) as TestIdentity)
          }),
          write: () => {}
        }
      )
      expect(status).toBe(0)
      const merged = JSON.parse(readFileSync(join(root, 'out', RECORD_FILE), 'utf8')) as ReadRecord
      expect(isReadRecord(merged)).toBe(true)
      expect(merged.schemaVersion).toBe(READ_RECORD_VERSION)
      expect(merged.tests[failed]).toEqual({ ...entry(failed), fallback: 'earlier' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('names the earlier record in the repository command’s usage, for an earlier entry to be asked for', () => {
    expect(REPOSITORY_COMMAND.usage).toContain('--merge <dir> --out <dir> [--earlier <file>]')
  })
})
