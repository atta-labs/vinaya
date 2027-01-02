import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  createConfigLoader,
  InvalidConfigError,
  isMissingFileError,
  isTrackedByGit,
  locateLocalOverrideFile,
  readLocalOverrideFile,
  readStopFile,
  resolveCiTrustAnchorProbeRef,
  schemaIssueDetail
} from './config-loader'
import { defaultBranchWorld, fingerprint } from './default-branch-copy-world'

const LOCAL = 'kernel-loader-test.config.json'
const schema = z.object({ name: z.string().optional(), secret: z.string().optional(), size: z.number().optional() })
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf-8').toString('base64')

describe('the configuration loader', () => {
  let root: string
  let home: string
  let cwd: string
  let tolerated: boolean
  let loader: ReturnType<typeof createConfigLoader<typeof schema>>

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'kernel-config-loader-')))
    home = join(root, 'home')
    mkdirSync(home)
    mkdirSync(join(root, 'repo', '.git'), { recursive: true })
    mkdirSync(join(root, 'repo', 'nested', 'deeper'), { recursive: true })
    cwd = process.cwd()
    tolerated = false
    loader = createConfigLoader({
      schema,
      localFileName: LOCAL,
      homeDir: home,
      globalFileName: 'global.json',
      globalOnlyKeys: [
        { key: 'secret', present: (c) => Boolean(c.secret), warning: (path) => `${path}: secret is local-only` }
      ],
      invalidMessage: (path, detail) => `${path} | ${detail}`,
      toleratesInvalid: () => tolerated,
      trustAnchorFallbackWarning: (why) => `fallback (${why})\n`,
      probeRefVariable: 'KERNEL_LOADER_TEST_PROBE_REF'
    })
  })

  afterEach(() => {
    process.chdir(cwd)
    rmSync(root, { recursive: true, force: true })
  })

  test('finds the local file walking up, never past the repository root, and falls back to the global file', () => {
    writeFileSync(join(root, LOCAL), JSON.stringify({ name: 'above' }))
    process.chdir(join(root, 'repo', 'nested', 'deeper'))
    expect(loader.configPath()).toBeNull()
    writeFileSync(join(home, 'global.json'), JSON.stringify({ name: 'global' }))
    expect(loader.loadConfig()).toEqual({ name: 'global' })
    expect(loader.loadConfigChecked('repo-local')).toEqual({ ok: true, config: null })
    writeFileSync(join(root, 'repo', 'nested', LOCAL), JSON.stringify({ name: 'local', secret: 's' }))
    expect(loader.loadConfig()).toEqual({ name: 'local', secret: 's' })
    expect(loader.loadConfigChecked('repo-local')).toEqual({ ok: true, config: { name: 'local', secret: 's' } })
    expect(loader.repoLocalConfigDir()).toBe(join(root, 'repo', 'nested'))
  })

  test('strips a global-only key from the global file, warning once per process', () => {
    process.chdir(join(root, 'repo'))
    writeFileSync(join(home, 'global.json'), JSON.stringify({ name: 'g', secret: 's' }))
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(loader.loadConfig()).toEqual({ name: 'g', secret: undefined })
      expect(loader.loadConfigChecked()).toEqual({ ok: true, config: { name: 'g', secret: undefined } })
      expect(error.mock.calls).toEqual([[`⚠ ${join(home, 'global.json')}: secret is local-only`]])
    } finally {
      error.mockRestore()
    }
  })

  test('an invalid file throws, and is never read as absent; the checked loader returns the detail', () => {
    process.chdir(join(root, 'repo'))
    const path = join(root, 'repo', LOCAL)
    writeFileSync(path, JSON.stringify({ size: 'big' }))
    expect(() => loader.loadConfig()).toThrow(InvalidConfigError)
    expect(() => loader.loadConfig()).toThrow(`${path} | size: Expected number, received string`)
    expect(loader.fileProblem(path)).toBe('size: Expected number, received string')
    expect(loader.loadConfigChecked()).toEqual({ ok: false, path, error: 'size: Expected number, received string' })
    const parsed = schema.safeParse({ size: 'big' })
    expect(parsed.success ? '' : schemaIssueDetail(parsed.error)).toBe('size: Expected number, received string')

    tolerated = true
    expect(loader.loadConfig()).toBeNull()
  })

  test('a missing file has no problem and reads as the default', () => {
    process.chdir(join(root, 'repo'))
    expect(loader.fileProblem(join(root, 'repo', LOCAL))).toBeNull()
    expect(loader.loadConfig()).toBeNull()
  })

  test('the repository-root reader and the writer use the local file name', () => {
    loader.writeConfig('local', { name: 'written' }, join(root, 'repo'))
    expect(loader.readRepoConfig(join(root, 'repo'))).toEqual({ name: 'written' })
    expect(loader.readRepoConfig(root)).toBeNull()
  })

  test('the writer swaps the file in: a link stays a link, the mode stays and nothing is left beside it', () => {
    const repo = join(root, 'repo')
    const real = join(repo, 'real.json')
    writeFileSync(real, '{}')
    chmodSync(real, 0o600)
    symlinkSync(real, join(repo, LOCAL))
    const before = statSync(real).ino

    loader.writeConfig('local', { name: 'written' }, repo)

    expect(lstatSync(join(repo, LOCAL)).isSymbolicLink()).toBe(true)
    expect(statSync(real).ino).not.toBe(before)
    expect(statSync(real).mode & 0o777).toBe(0o600)
    expect(readdirSync(repo).sort()).toEqual(['.git', LOCAL, 'nested', 'real.json'])
  })

  test('the trust-anchor read parses, falls back with the named warning, and stays silent on a missing file', () => {
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      expect(loader.loadTrustAnchorConfig(() => encode({ name: 'anchored' }))).toEqual({ name: 'anchored' })
      expect(loader.loadTrustAnchorConfig(() => encode({ size: 'big' }))).toBeNull()
      expect(loader.loadTrustAnchorConfig(() => Buffer.from('{', 'utf-8').toString('base64'))).toBeNull()
      expect(
        loader.loadTrustAnchorConfig(() => {
          throw new Error('Command failed: gh api\ngh: Not Found (HTTP 404)')
        })
      ).toBeNull()
      expect(out.mock.calls).toEqual([
        ['fallback (it did not satisfy the config schema)\n'],
        ['fallback (it was not readable as JSON)\n']
      ])
    } finally {
      out.mockRestore()
    }
  })

  test('the throwing variant rethrows a failed read and reads a missing file as null', async () => {
    expect(() =>
      loader.loadTrustAnchorConfigOrThrow(() => {
        throw new Error('rate limited')
      })
    ).toThrow('could not read the trust-anchor config from the default branch: rate limited')
    expect(
      loader.loadTrustAnchorConfigOrThrow(() => {
        throw new Error('HTTP 404')
      })
    ).toBeNull()
    expect(await loader.loadTrustAnchorConfigAsync(async () => encode({ name: 'a' }), { quiet: true })).toEqual({
      name: 'a'
    })
    expect(isMissingFileError({ message: 'Command failed', stderr: 'Not Found' })).toBe(true)
  })

  test('a local override is off while a suppressing variable is set', () => {
    process.env.KERNEL_LOADER_TEST_SUPPRESS = '1'
    try {
      expect(
        readLocalOverrideFile({
          fileName: 'x.json',
          overridableKeys: [],
          suppressedBy: ['KERNEL_LOADER_TEST_SUPPRESS']
        })
      ).toBeNull()
    } finally {
      delete process.env.KERNEL_LOADER_TEST_SUPPRESS
    }
  })

  test('the async read tells a failed read from a repository without the file, and prints nothing', async () => {
    const fails = (message: string, code?: string) => async () => {
      throw Object.assign(new Error(message), code ? { code } : {})
    }
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      expect(await loader.loadTrustAnchorConfigRead(async () => encode({ name: 'a' }))).toEqual({
        kind: 'config',
        config: { name: 'a' }
      })
      expect(await loader.loadTrustAnchorConfigRead(fails('gh: Not Found (HTTP 404)'))).toEqual({ kind: 'missing' })
      expect(await loader.loadTrustAnchorConfigRead(fails('could not connect'))).toEqual({
        kind: 'unreadable',
        reason: 'could not connect'
      })
      expect((await loader.loadTrustAnchorConfigRead(fails('"gh" not found in $PATH', 'ENOENT'))).kind).toBe(
        'unreadable'
      )
      expect((await loader.loadTrustAnchorConfigRead(async () => encode({ size: 'big' }))).kind).toBe('unreadable')
      expect(out).not.toHaveBeenCalled()
    } finally {
      out.mockRestore()
    }
  })

  test('the throwing read says once that it found a file it could not use', () => {
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      expect(loader.loadTrustAnchorConfigOrThrow(() => encode({ size: 'big' }))).toBeNull()
      expect(loader.takeUnusableTrustAnchor()).toBe(true)
      expect(loader.takeUnusableTrustAnchor()).toBe(false)
      expect(loader.loadTrustAnchorConfigOrThrow(() => encode({}))).toEqual({})
      expect(loader.takeUnusableTrustAnchor()).toBe(false)
    } finally {
      out.mockRestore()
    }
  })

  test('a local override file is found from a linked worktree, marked as such, and known to git or not', () => {
    const repo = join(root, 'checkout')
    mkdirSync(repo)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
    git('init', '-q')
    git('-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
    const linked = join(repo, '.worktrees', 'wt')
    git('worktree', 'add', '-q', '-b', 'wt', linked)
    const options = { fileName: 'personal.json', overridableKeys: [], suppressedBy: [] }
    expect(locateLocalOverrideFile(options, repo)).toBeNull()
    writeFileSync(join(repo, 'personal.json'), '{}')
    expect(locateLocalOverrideFile(options, repo)?.linkedWorktree).toBe(false)
    expect(locateLocalOverrideFile(options, linked)?.linkedWorktree).toBe(true)
    expect(readLocalOverrideFile(options, linked)).toBeNull()
    expect(isTrackedByGit(repo, 'personal.json')).toBe(false)
    git('add', '-f', 'personal.json')
    expect(isTrackedByGit(repo, 'personal.json')).toBe(true)
    // A question git does not answer never lets the file in.
    expect(isTrackedByGit(join(root, 'home'), 'personal.json')).toBe(true)
  })
})

describe("the loader's fetch with a local copy of the default branch's file", () => {
  const held = '{"name":"held"}\n'
  const loader = createConfigLoader({
    schema,
    localFileName: LOCAL,
    homeDir: '/nonexistent-home-for-this-test',
    globalFileName: 'global.json',
    globalOnlyKeys: [],
    invalidMessage: (path, detail) => `${path} | ${detail}`,
    trustAnchorFallbackWarning: (why) => `fallback (${why})\n`,
    probeRefVariable: 'KERNEL_LOADER_TEST_PROBE_REF'
  })

  for (const [name, fetch] of [
    ['fetchTrustAnchorConfig', async () => loader.fetchTrustAnchorConfig()],
    ['fetchTrustAnchorConfigAsync', () => loader.fetchTrustAnchorConfigAsync()]
  ] as const) {
    test(`${name} makes one conditional call and returns the local content`, async () => {
      const world = defaultBranchWorld({ file: LOCAL, content: held })
      try {
        expect(await fetch()).toBe(Buffer.from(held).toString('base64'))
        expect(world.calls()).toEqual([
          `api repos/o/r/contents/${LOCAL} --include -H If-None-Match: "${fingerprint(held)}"`
        ])
      } finally {
        world.cleanup()
      }
    })
  }
})

describe('the pre-merge probe ref', () => {
  const VARIABLE = 'KERNEL_LOADER_TEST_PROBE_REF'
  const job = { [VARIABLE]: ' refs/pr ', GITHUB_ACTIONS: 'true' }

  test('reads the variable the process names, only in a credential-free Actions job', () => {
    expect(resolveCiTrustAnchorProbeRef(job, VARIABLE)).toBe('refs/pr')
    expect(resolveCiTrustAnchorProbeRef(job, 'SOME_OTHER_VARIABLE')).toBeNull()
    expect(resolveCiTrustAnchorProbeRef({ ...job, GITHUB_ACTIONS: undefined }, VARIABLE)).toBeNull()
    expect(resolveCiTrustAnchorProbeRef({ ...job, GH_TOKEN: 'x' }, VARIABLE)).toBeNull()
    expect(resolveCiTrustAnchorProbeRef({ ...job, GITHUB_TOKEN: 'x' }, VARIABLE)).toBeNull()
  })
})

describe('a personal file whose every doubt is a stop', () => {
  const NAME = 'vinaya.config.local.json'

  test('is found from a linked worktree and with a role set, and each doubt has its reason', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'stop-file-')))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
    const role = process.env.VINAYA_ROLE
    try {
      git('init', '-q')
      git('-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
      const worktree = join(root, 'wt')
      git('worktree', 'add', '-q', '-b', 'wt', worktree)
      expect(readStopFile(NAME, worktree)).toBeNull()
      const path = join(root, NAME)
      writeFileSync(path, '{"factoryMode":false}')
      process.env.VINAYA_ROLE = 'developer'
      expect(readStopFile(NAME, worktree)).toEqual({ path, raw: { factoryMode: false } })
      writeFileSync(path, '{')
      expect(readStopFile(NAME, root)).toEqual({ path, unusable: 'it is not valid JSON' })
      git('add', '-f', NAME)
      expect(readStopFile(NAME, root)).toMatchObject({ unusable: expect.stringContaining('git tracks it') })
      git('rm', '-q', '--cached', NAME)
      rmSync(path)
      symlinkSync(join(root, 'nowhere'), path)
      expect(readStopFile(NAME, root)).toEqual({ path, unusable: 'it is a link' })
    } finally {
      if (role === undefined) delete process.env.VINAYA_ROLE
      else process.env.VINAYA_ROLE = role
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('without git, no file is no stop and a file is one', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'stop-file-nogit-')))
    const path = process.env.PATH
    try {
      execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'pipe' })
      const linked = join(root, 'linked')
      mkdirSync(join(root, '.git', 'worktrees', 'linked'), { recursive: true })
      mkdirSync(linked)
      writeFileSync(join(linked, '.git'), `gitdir: ${join(root, '.git', 'worktrees', 'linked')}\n`)
      writeFileSync(join(root, '.git', 'worktrees', 'linked', 'commondir'), '../..\n')
      process.env.PATH = '/nonexistent-dir-for-this-test'
      expect(readStopFile(NAME, root)).toBeNull()
      expect(readStopFile(NAME, linked)).toBeNull()
      writeFileSync(join(root, NAME), '{"factoryMode":false}')
      for (const cwd of [root, linked])
        expect(readStopFile(NAME, cwd)).toMatchObject({ path: join(root, NAME), unusable: expect.any(String) })
    } finally {
      process.env.PATH = path
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('has no place outside a repository or in one without a primary checkout', () => {
    const bare = realpathSync(mkdtempSync(join(tmpdir(), 'stop-file-bare-')))
    try {
      writeFileSync(join(bare, NAME), '{')
      expect(readStopFile(NAME, bare)).toBeNull()
      execFileSync('git', ['init', '-q', '--bare'], { cwd: bare, stdio: 'pipe' })
      expect(readStopFile(NAME, bare)).toBeNull()
    } finally {
      rmSync(bare, { recursive: true, force: true })
    }
  })
})
