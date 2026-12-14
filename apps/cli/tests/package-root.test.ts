import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { packageRoot } from '../src/lib/package-root'
import { resolveAuthorRepoSourceEntry } from '@harness/workflow/tools/self-host'
import { spawnBudgetedAsync, spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

describe('packageRoot', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = join(tmpdir(), `vinaya-package-root-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(tmpDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('resolves the nearest package.json above the calling module', () => {
    const pkgRoot = join(tmpDir, 'pkg')
    const moduleDir = join(pkgRoot, 'src', 'deep')
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: 'fixture-pkg' }))

    const result = packageRoot(pathToFileURL(join(moduleDir, 'mod.js')).href)

    expect(realpathSync(result)).toBe(realpathSync(pkgRoot))
  })

  it('does not walk past the enclosing git repository to a planted package.json', () => {
    // Security review, PR #94: same walk class as studio.ts/config.ts. When
    // no package.json exists inside the enclosing repo, the walk must stop
    // at the repo root rather than resolving a planted ancestor file.
    writeFileSync(join(tmpDir, 'package.json'), JSON.stringify({ name: 'planted' }))

    const innerRepo = join(tmpDir, 'inner-repo')
    const moduleDir = join(innerRepo, 'deep')
    mkdirSync(moduleDir, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: innerRepo })

    const result = packageRoot(pathToFileURL(join(moduleDir, 'mod.js')).href)

    expect(realpathSync(result)).toBe(realpathSync(innerRepo))
    expect(realpathSync(result)).not.toBe(realpathSync(tmpDir))
  })
})

/**
 * Issue #505: inside the author repository the tree is the CLI. A fixture
 * repo (a real git toplevel, so `resolveDoctrineRootInfo`'s own `git
 * rev-parse --show-toplevel` probe resolves it) carrying its own
 * process doctrine tree and `apps/cli/src/index.ts` is the author repo; an
 * installed `vinaya` invoked with its cwd inside it must re-exec that file.
 */
describe('resolveAuthorRepoSourceEntry', () => {
  let repoRoot: string

  beforeEach(() => {
    repoRoot = join(tmpdir(), `vinaya-author-repo-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(repoRoot, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot })
  })

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true })
  })

  function withAuthorRepoShape(): string {
    const roleFile = join(repoRoot, 'harness/processes/vinaya-strict/doctrine/skills/vinaya/SKILL.md')
    mkdirSync(dirname(roleFile), { recursive: true })
    writeFileSync(roleFile, '# x\n')
    const entry = join(repoRoot, 'apps', 'cli', 'src', 'index.ts')
    mkdirSync(dirname(entry), { recursive: true })
    writeFileSync(entry, '// fixture source entry\n')
    writeFileSync(join(repoRoot, 'apps', 'cli', 'package.json'), JSON.stringify({ name: '@attalabs/vinaya' }))
    return entry
  }

  it('resolves the tree source entry when an installed caller runs with cwd inside the author repo', () => {
    const entry = withAuthorRepoShape()
    const installedPkg = join(tmpdir(), 'fake-install', 'node_modules', '@attalabs', 'vinaya')

    expect(realpathSync(resolveAuthorRepoSourceEntry(installedPkg, repoRoot) as string)).toBe(realpathSync(entry))
  })

  it('never defers when the caller itself is running from source — the self-guard against a loop', () => {
    withAuthorRepoShape()
    const sourceLookingPkg = join(repoRoot, 'apps', 'cli')

    expect(resolveAuthorRepoSourceEntry(sourceLookingPkg, repoRoot)).toBeNull()
  })

  it('returns null when the repo carries the process doctrine tree but no apps/cli/src/index.ts of its own', () => {
    const roleFile = join(repoRoot, 'harness/processes/vinaya-strict/doctrine/skills/vinaya/SKILL.md')
    mkdirSync(dirname(roleFile), { recursive: true })
    writeFileSync(roleFile, '# x\n')
    const installedPkg = join(tmpdir(), 'fake-install', 'node_modules', '@attalabs', 'vinaya')

    expect(resolveAuthorRepoSourceEntry(installedPkg, repoRoot)).toBeNull()
  })

  it('returns null when cwd is an ordinary repo with no process doctrine tree of its own', () => {
    const installedPkg = join(tmpdir(), 'fake-install', 'node_modules', '@attalabs', 'vinaya')

    expect(resolveAuthorRepoSourceEntry(installedPkg, repoRoot)).toBeNull()
  })

  it('returns null when the directory shape matches but apps/cli/package.json is not really @attalabs/vinaya (security review, PR #513)', () => {
    // The exact spoof named in review: a repo that merely carries the two
    // paths (a shared sample/tutorial/fork) must not be treated as the
    // author repository just because the shape matches.
    const roleFile = join(repoRoot, 'harness/processes/vinaya-strict/doctrine/skills/vinaya/SKILL.md')
    mkdirSync(dirname(roleFile), { recursive: true })
    writeFileSync(roleFile, '# x\n')
    const entry = join(repoRoot, 'apps', 'cli', 'src', 'index.ts')
    mkdirSync(dirname(entry), { recursive: true })
    writeFileSync(entry, '// fixture source entry\n')
    writeFileSync(join(repoRoot, 'apps', 'cli', 'package.json'), JSON.stringify({ name: 'totally-not-vinaya' }))
    const installedPkg = join(tmpdir(), 'fake-install', 'node_modules', '@attalabs', 'vinaya')

    expect(resolveAuthorRepoSourceEntry(installedPkg, repoRoot)).toBeNull()
  })

  it('returns null when apps/cli/package.json is missing entirely, even though the directory shape matches', () => {
    const roleFile = join(repoRoot, 'harness/processes/vinaya-strict/doctrine/skills/vinaya/SKILL.md')
    mkdirSync(dirname(roleFile), { recursive: true })
    writeFileSync(roleFile, '# x\n')
    const entry = join(repoRoot, 'apps', 'cli', 'src', 'index.ts')
    mkdirSync(dirname(entry), { recursive: true })
    writeFileSync(entry, '// fixture source entry\n')
    const installedPkg = join(tmpdir(), 'fake-install', 'node_modules', '@attalabs', 'vinaya')

    expect(resolveAuthorRepoSourceEntry(installedPkg, repoRoot)).toBeNull()
  })
})

/**
 * O2 end to end, against this real checkout: a copy of the built,
 * self-contained `dist/index.js` placed under a `node_modules` segment (the
 * published-tarball shape) — run with `node`, cwd inside this repo — must
 * defer to this repo's own `apps/cli/src/index.ts`, producing stdout
 * byte-identical to running that source file directly, an exit code that
 * matches, and exactly one deferral line on stderr, never on stdout.
 */
describe('vinaya: an installed build defers to this repo’s own source (Issue #505)', () => {
  const CLI_ROOT = join(import.meta.dir, '..')
  const REPO_ROOT = join(CLI_ROOT, '..', '..')
  const SRC_INDEX = join(CLI_ROOT, 'src', 'index.ts')

  // This process's own VINAYA_*
  // environment is stripped before `extraEnv` is applied, and the
  // subprocess is bounded by an explicit budget that throws with its own
  // captured stdout/stderr on expiry, rather than a bare timeout.
  function run(cmd: string, args: string[], cwd: string, extraEnv: Record<string, string> = {}) {
    return spawnSyncBudgeted(
      cmd,
      args,
      { cwd, encoding: 'utf8', env: { ...stripVinayaEnv(), ...extraEnv } },
      undefined,
      cmd
    )
  }

  /** A build folder of the case's own under the system temporary directory, so no case rewrites the package's own `dist/`. */
  function makeBuildOut(): string {
    return realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-package-root-build-')))
  }

  // Give the child its own budget so a build timeout includes its stdout and stderr.
  function buildInto(out: string) {
    return spawnSyncBudgeted(
      'bun',
      ['scripts/build.ts', '--out', out],
      { cwd: CLI_ROOT, encoding: 'utf8', env: stripVinayaEnv() },
      60_000,
      'apps/cli build'
    )
  }

  it('an installed dist build, run from this repo, prints the same stdout as running the source directly, via exactly one stderr deferral line', () => {
    const buildOut = makeBuildOut()
    const installedPkgDir = join(buildOut, 'node_modules', '@attalabs', 'vinaya')
    try {
      const buildResult = buildInto(installedPkgDir)
      expect(buildResult.status, `apps/cli build failed:\n${buildResult.stdout}\n${buildResult.stderr}`).toBe(0)

      const direct = run('bun', [SRC_INDEX, 'version'], REPO_ROOT, { VINAYA_NO_DEFER: '1' })
      const deferred = run('node', [join(installedPkgDir, 'dist', 'index.js'), 'version'], REPO_ROOT, {
        GITHUB_ACTIONS: ''
      })

      expect(deferred.status).toBe(direct.status)
      expect(deferred.stdout).toBe(direct.stdout)
      expect(deferred.stdout).not.toContain('deferring to source')

      const deferralLines = deferred.stderr.split('\n').filter((l) => l.includes('deferring to source at'))
      expect(deferralLines.length).toBe(1)
      expect(deferralLines[0]).toContain(SRC_INDEX)
    } finally {
      rmSync(buildOut, { recursive: true, force: true })
    }
  }, 120_000)

  it('built files carry no Bun pragma line, so Bun reads the title pattern’s em dash as UTF-8', () => {
    const buildOut = makeBuildOut()
    const distDir = join(buildOut, 'dist')
    const scratch = join(tmpdir(), `vinaya-pragma-probe-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    try {
      const buildResult = buildInto(buildOut)
      expect(buildResult.status, `apps/cli build failed:\n${buildResult.stdout}\n${buildResult.stderr}`).toBe(0)

      const jsFiles = (readdirSync(distDir, { recursive: true }) as string[]).filter((f) => f.endsWith('.js'))
      expect(jsFiles.length).toBeGreaterThan(0)
      const pragmaFiles = jsFiles.filter((f) =>
        readFileSync(join(distDir, f), 'utf8')
          .split('\n')
          .some((line) => line.startsWith('// @bun'))
      )
      expect(pragmaFiles).toEqual([])

      mkdirSync(scratch, { recursive: true })
      const titleFile = join(scratch, 'title.txt')
      writeFileSync(titleFile, '[some-slug] 3 — Do the thing', 'utf8')
      const probe = join(scratch, 'probe.js')
      writeFileSync(
        probe,
        [
          "import { readFileSync } from 'node:fs'",
          'const [built, titleFile] = process.argv.slice(2)',
          "const line = readFileSync(built, 'utf8').split('\\n').find((l) => l.startsWith('var TITLE_PATTERN = '))",
          "if (!line) throw new Error('no TITLE_PATTERN line')",
          "const pattern = (0, eval)(line.replace('var TITLE_PATTERN = ', '').replace(/;$/, ''))",
          "const title = readFileSync(titleFile, 'utf8')",
          "process.stdout.write(pattern.test(title) ? 'match' : 'no match')"
        ].join('\n')
      )
      const result = run('bun', [probe, join(distDir, 'checks', 'bin', 'verify-dispatch.js'), titleFile], scratch)
      expect(result.stdout, result.stderr).toBe('match')
    } finally {
      rmSync(scratch, { recursive: true, force: true })
      rmSync(buildOut, { recursive: true, force: true })
    }
  }, 120_000)

  it('builds independent Node CLI and SDK fixtures concurrently from a cold checkout', async () => {
    const scratch = makeBuildOut()
    try {
      const checkout = join(scratch, 'checkout')
      // Stage the build's source and configuration inputs in their usual relative layout.
      const inputs = [
        'tsconfig.json',
        'apps/cli/LICENSE',
        'apps/cli/README.md',
        'apps/cli/package.json',
        'apps/cli/scripts/build.ts',
        'apps/cli/src',
        'apps/cli/templates',
        'apps/cli/tsconfig.json',
        'harness/kernel',
        'harness/processes/vinaya-strict',
        'packages/log-sdk/LICENSE',
        'packages/log-sdk/README.md',
        'packages/log-sdk/package.json',
        'packages/log-sdk/src',
        'packages/log-sdk/tsconfig.build.json',
        'packages/test-selection/src',
        'packages/typescript-config/base.json'
      ]
      for (const path of inputs) {
        const target = join(checkout, path)
        mkdirSync(dirname(target), { recursive: true })
        cpSync(join(REPO_ROOT, path), target, {
          recursive: true,
          filter: (source) => !['dist', 'node_modules', '.turbo'].includes(basename(source))
        })
      }
      // Borrow the installed compiler and third-party packages for the build.
      symlinkSync(join(REPO_ROOT, 'node_modules'), join(checkout, 'node_modules'), 'dir')
      const cli = join(checkout, 'apps', 'cli')
      const sharedOutputs = [join(cli, 'dist'), join(checkout, 'packages', 'log-sdk', 'dist')]
      expect(sharedOutputs.map((path) => existsSync(path))).toEqual([false, false])

      const outputs = [join(scratch, 'first'), join(scratch, 'second')]
      const builds = await Promise.allSettled(
        outputs.map((out) =>
          spawnBudgetedAsync(['bun', 'scripts/build.ts', '--out', out], { cwd: cli, env: stripVinayaEnv() }, 120_000)
        )
      )
      expect(sharedOutputs.map((path) => existsSync(path))).toEqual([false, false])
      for (const build of builds) {
        if (build.status === 'rejected') throw build.reason
        const { status, stdout, stderr } = build.value
        expect(status, `${stdout}\n${stderr}`).toBe(0)
      }
      for (const out of outputs) {
        const index = join(out, 'dist', 'index.js')
        expect(readFileSync(index, 'utf8')).toMatch(/from ["']@attalabs\/vinaya-log-sdk(?:\/[a-z]+)?["']/)
        const probe = join(out, 'sdk-probe.mjs')
        writeFileSync(
          probe,
          "import '@attalabs/vinaya-log-sdk'\nconsole.log(import.meta.resolve('@attalabs/vinaya-log-sdk'))\n"
        )
        const sdk = run('node', [probe], out)
        expect(sdk.status, sdk.stderr).toBe(0)
        expect(sdk.stdout.trim()).toBe(
          pathToFileURL(join(out, 'node_modules/@attalabs/vinaya-log-sdk/dist/index.js')).href
        )
        const version = run('node', [index, 'version'], out)
        expect(version.status, version.stderr).toBe(0)
        expect(version.stdout).toContain(JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')).version)
      }
      expect(sharedOutputs.map((path) => existsSync(path))).toEqual([false, false])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 180_000)
})
