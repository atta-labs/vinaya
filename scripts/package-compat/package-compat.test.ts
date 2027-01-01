/**
 * The package-compatibility suite: every published package's consumer surface,
 * read from a packed install outside this repository, matches the committed
 * snapshot (`scripts/package-compat/snapshot.json`). Two packages are published,
 * the command-line package and the Log SDK; the command-line tarball carries the
 * tool bridge program beside the bundle, and the Log SDK's its built `dist/`.
 *
 * It deliberately imports the packages' public subpaths — from the scratch
 * install, never from the workspace — and the build job runs it on every pull
 * request. A difference fails naming the package, the subpath and what
 * differs; `bun scripts/package-compat/facts.ts --write` records an intended one.
 */
import { beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import ts from 'typescript'
import { parse } from 'yaml'
import { fixtureDir } from '../../harness/kernel/conformance/unit/test-temp-fixture.ts'
import {
  allowlistProblems,
  type CompatRun,
  compareFacts,
  type PackageFacts,
  publishedPackages,
  REPO_ROOT,
  readSnapshot,
  runCompat,
  type Snapshot,
  tarballFiles
} from './facts.ts'

const WHOLE_RUN_MS = 600_000
const snapshot = readSnapshot()
const published = publishedPackages()

/** Each file's digest under a folder, `node_modules` and build output left out. */
function treeDigest(folder: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.turbo'].includes(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else out[path.slice(folder.length + 1)] = createHash('sha256').update(readFileSync(path)).digest('hex')
    }
  }
  walk(folder)
  return out
}

const gitStatus = () => execFileSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' })

let scratch = ''
let run: CompatRun
let statusBefore = ''
let packagesBefore: Record<string, Record<string, string>> = {}

beforeAll(() => {
  statusBefore = gitStatus()
  packagesBefore = Object.fromEntries(published.map((p) => [p.name, treeDigest(join(REPO_ROOT, p.dir, 'src'))]))
  scratch = realpathSync(fixtureDir('package-compat-'))
  run = runCompat(scratch, REPO_ROOT)
}, WHOLE_RUN_MS)

describe('every published package matches the snapshot from a scratch install outside the repository', () => {
  test('the scratch install lies outside the repository', () => {
    expect(scratch.startsWith(`${REPO_ROOT}${sep}`)).toBe(false)
    expect(realpathSync(run.installDir).startsWith(`${REPO_ROOT}${sep}`)).toBe(false)
  })

  test('the published packages are the fixed release group, and the snapshot records each one', () => {
    const config = JSON.parse(readFileSync(join(REPO_ROOT, '.changeset/config.json'), 'utf8')) as { fixed: string[][] }
    expect(published.map((p) => p.name).sort()).toEqual([...(config.fixed[0] ?? [])].sort())
    expect(Object.keys(snapshot.packages).sort()).toEqual(published.map((p) => p.name).sort())
  })

  test('the command-line package and the Log SDK are the published packages, and each tarball carries its built entry', () => {
    expect(published.map((p) => p.name).sort()).toEqual(['@attalabs/vinaya', '@attalabs/vinaya-log-sdk'])
    expect(tarballFiles(run.tarballs['@attalabs/vinaya'] as string)).toContain(
      'dist/kernel/tools/host/dev-tools-bridge.js'
    )
    expect(tarballFiles(run.tarballs['@attalabs/vinaya-log-sdk'] as string)).toEqual(
      expect.arrayContaining(['dist/index.js', 'dist/index.d.ts', 'dist/bin/vinaya-log.js'])
    )
  })

  test('every @attalabs package resolved from its local tarball, and the install loaded nothing from the repository', () => {
    const lock = readFileSync(join(run.installDir, 'bun.lock'), 'utf8')
    for (const tarball of Object.values(run.tarballs)) expect(lock).toContain(tarball)
    expect(lock).not.toContain(REPO_ROOT)
    expect(run.problems).toEqual([])
  })

  test('the packed command line lists the Log SDK as a dependency at its own version, and the install resolved that package from its tarball', () => {
    const cliManifest = JSON.parse(
      readFileSync(join(run.installDir, 'node_modules/@attalabs/vinaya/package.json'), 'utf8')
    ) as { version: string; dependencies?: Record<string, string> }
    const sdkManifest = JSON.parse(
      readFileSync(join(run.installDir, 'node_modules/@attalabs/vinaya-log-sdk/package.json'), 'utf8')
    ) as { version: string }
    expect(cliManifest.dependencies?.['@attalabs/vinaya-log-sdk']).toBe(cliManifest.version)
    expect(sdkManifest.version).toBe(cliManifest.version)
  })

  test("the installed command line imports the Log SDK by name and holds none of the SDK's source", () => {
    const dist = join(run.installDir, 'node_modules/@attalabs/vinaya/dist')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.name.endsWith('.js')) files.push(path)
      }
    }
    walk(dist)
    // Two strings only the SDK's source holds: its semantic-conventions version and the emit usage it prints.
    const sdkOnly = ['semantic-conventions-genai@main-2026-11-18', 'Use vinaya-log emit <event> --run <id>']
    const holding = files.filter((file) => sdkOnly.some((text) => readFileSync(file, 'utf8').includes(text)))
    expect(holding.map((file) => file.slice(dist.length + 1))).toEqual([])
    const importing = files.filter((file) =>
      /from\s*["']@attalabs\/vinaya-log-sdk(?:\/[a-z]+)?["']/.test(readFileSync(file, 'utf8'))
    )
    expect(importing.length).toBeGreaterThan(0)
  })

  test('from the packed install, vinaya version and vinaya-log-send --help exit 0, and vinaya-log-emit with no event exits 2 with its usage', () => {
    const bin = (name: string, args: string[]) => {
      const result = spawnSync(join(run.installDir, 'node_modules/.bin', name), args, {
        cwd: run.installDir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(run.installDir, '.home'), TMPDIR: tmpdir() },
        input: ''
      })
      return { status: result.status, out: `${result.stdout}${result.stderr}` }
    }
    const version = bin('vinaya', ['version'])
    expect({ status: version.status, out: version.out.slice(0, 600) }).toMatchObject({ status: 0 })
    const send = bin('vinaya-log-send', ['--help'])
    expect({ status: send.status, out: send.out.slice(0, 600) }).toMatchObject({ status: 0 })
    const emit = bin('vinaya-log-emit', [])
    expect({ status: emit.status, out: emit.out.slice(0, 600) }).toMatchObject({ status: 2 })
    expect(emit.out).toContain('Usage: vinaya-log-emit <event>')
  }, 30_000)

  test('every subpath each manifest exports was imported under Bun and typechecked', () => {
    for (const pkg of published) {
      const manifest = JSON.parse(readFileSync(join(REPO_ROOT, pkg.dir, 'package.json'), 'utf8')) as {
        exports?: Record<string, string>
      }
      expect({ [pkg.name]: Object.keys(run.facts[pkg.name]?.subpaths ?? {}) }).toEqual({
        [pkg.name]: Object.keys(manifest.exports ?? {}).sort()
      })
    }
  })

  test('the facts equal the snapshot', () => {
    expect(compareFacts(snapshot, run.facts)).toEqual([])
  })

  test("the snapshot's internal-module allowlists hold only reasoned, non-entry modules", () => {
    expect(allowlistProblems(snapshot)).toEqual([])
  })

  test('packing changed no workspace file', () => {
    expect(gitStatus()).toBe(statusBefore)
    for (const pkg of published)
      expect({ [pkg.name]: treeDigest(join(REPO_ROOT, pkg.dir, 'src')) }).toEqual({
        [pkg.name]: packagesBefore[pkg.name] ?? {}
      })
  })
})

// ── A customer's repository, on Node alone ──────────────────────────────────

/** What a program prints when it dies of an error in its own code: Node's uncaught-error footer, or its own message. */
const OWN_ERROR =
  /^Node\.js v\d+|ERR_INVALID_ARG|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (module|package)|argument must be of type|\bis not defined\b/m

const ISSUE = JSON.stringify({
  body: '## Surface\n\nin: src\nout: vendor\n',
  title: 'A task',
  state: 'OPEN',
  labels: []
})

/** The same Issue as the REST read of it answers, which is how the tracker asks for a task. */
const ISSUE_ROW = JSON.stringify({
  number: 7,
  html_url: 'https://github.com/acme/shop/issues/7',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...(JSON.parse(ISSUE) as { body: string; title: string }),
  state: 'open',
  labels: []
})

describe('the packed install is used from a repository without Vinaya source, on Node with no Bun on the PATH', () => {
  let env: Record<string, string> = {}
  let inside = ''
  let excluded = ''
  let installed = ''

  /** A repository on a single Issue task's branch, one commit past the default branch, changing `file`. */
  const customerRepo = (file: string): string => {
    const root = realpathSync(fixtureDir('package-compat-customer-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, env, stdio: 'pipe' })
    const commit = (path: string, message: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), 'export {}\n')
      git('add', '-A')
      git('commit', '-q', '-m', message)
    }
    git('init', '-q', '-b', 'main')
    git('remote', 'add', 'origin', 'https://github.com/acme/shop.git')
    commit('src/index.js', 'Chore: start the shop')
    git('update-ref', 'refs/remotes/origin/main', 'main')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git('switch', '-q', '-c', 'task/issue-7')
    commit(file, 'Feat: a change')
    return root
  }

  type Started = { status: number | null; stdout: string; stderr: string; failedToStart: boolean }

  /** Runs a program with its input closed; the time bound kills its whole process group. */
  const start = (program: string, args: string[], cwd: string, timeout = 60_000) =>
    new Promise<Started>((resolve) => {
      const child = spawn(program, args, { cwd, env, detached: true })
      let stdout = ''
      let stderr = ''
      let stopped = false
      const timer = setTimeout(() => {
        stopped = true
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
      }, timeout)
      child.stdin.on('error', () => {})
      child.stdin.end()
      child.stdout.setEncoding('utf8').on('data', (text: string) => {
        stdout += text
      })
      child.stderr.setEncoding('utf8').on('data', (text: string) => {
        stderr += text
      })
      const done = (status: number | null, spawnError?: Error) => {
        clearTimeout(timer)
        // 126 and 127 are the shell's and `env`'s "cannot run this" statuses.
        const failedToStart = !stopped && (spawnError !== undefined || status === 126 || status === 127)
        resolve({ status, stdout, stderr: spawnError ? String(spawnError) : stderr, failedToStart })
      }
      child.on('error', (error) => done(null, error))
      child.on('close', (status) => done(status))
    })

  /** Starts several programs at a time and returns, in order, each one that never started or died of its own error. */
  const died = async (starts: Array<{ name: string; start: () => Promise<Started> }>): Promise<string[]> => {
    const found: string[] = []
    let next = 0
    const worker = async () => {
      while (next < starts.length) {
        const index = next++
        const program = starts[index] as (typeof starts)[number]
        const { stdout, stderr, failedToStart } = await program.start()
        if (failedToStart || OWN_ERROR.test(`${stdout}\n${stderr}`))
          found[index] = `${program.name}: ${stderr.slice(-600)}`
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker))
    return found.filter(Boolean)
  }

  type Outcome = { name: string; status: string; errors: Array<{ message: string }> }
  const check = async (cwd: string, ...args: string[]): Promise<Outcome[]> => {
    const bin = join(run.installDir, 'node_modules/.bin/vinaya-check')
    const result = await start(bin, [...args, '--json'], cwd, 300_000)
    const json = result.stdout.slice(result.stdout.indexOf('{'))
    expect({ stderr: result.stderr.slice(-2000), json: json.startsWith('{') }).toMatchObject({ json: true })
    return (JSON.parse(json) as { data: { checks: Outcome[] } }).data.checks
  }

  beforeAll(() => {
    installed = join(run.installDir, 'node_modules/@attalabs/vinaya')
    const tools = realpathSync(fixtureDir('package-compat-tools-'))
    const node = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim()
    symlinkSync(node, join(tools, 'node'))
    writeFileSync(
      join(tools, 'gh'),
      `#!/bin/sh\nif [ "$1 $2" = "issue view" ]; then\n  printf '%s' '${ISSUE}'\n  exit 0\nfi\nif [ "$1 $2" = "api repos/acme/shop/issues/7" ]; then\n  printf '%s' '${ISSUE_ROW}'\n  exit 0\nfi\ncase "$1 $2" in\n "api "*|"pr list"|"issue list") echo "[]"; exit 0 ;;\nesac\necho "stand-in gh: not handled: $*" >&2\nexit 1\n`
    )
    chmodSync(join(tools, 'gh'), 0o755)
    env = {
      PATH: `${tools}:/usr/bin:/bin`,
      HOME: realpathSync(fixtureDir('package-compat-home-')),
      TMPDIR: tmpdir()
    }
    inside = customerRepo('src/cart.js')
    excluded = customerRepo('vendor/lib.js')
  }, 120_000)

  test('no bun is found on that PATH', () => {
    expect(spawnSync('/bin/sh', ['-c', 'command -v bun'], { env }).status).not.toBe(0)
  })

  test('the Surface check passes a branch inside the Surface and refuses an excluded path by name', async () => {
    expect(await check(inside, 'surface-scope')).toMatchObject([{ name: 'surface-scope', status: 'pass' }])
    const [refused] = await check(excluded, 'surface-scope')
    expect(refused).toMatchObject({ name: 'surface-scope', status: 'fail' })
    expect(refused?.errors.map((e) => e.message).join('\n')).toContain('`vendor/lib.js`')
  }, 120_000)

  test('the whole registered check set reports no check as crashed', async () => {
    const outcomes = await check(inside, '--all')
    expect(outcomes.map((o) => o.name)).toContain('surface-scope')
    const crashed = outcomes.filter((o) => o.status === 'error' || o.errors.some((e) => OWN_ERROR.test(e.message)))
    expect(crashed.map((o) => `${o.name}: ${o.errors.map((e) => e.message).join(' | ')}`)).toEqual([])
  }, 360_000)

  test('a batch of the installed command line answers on its own: a run says it needs Bun, and status has no record to show', async () => {
    const bin = join(run.installDir, 'node_modules/.bin/vinaya')
    const repo = customerRepo('src/cart.js')
    const started = await start(bin, ['batch', 'run', 'nothing-here', '--agent', 'claude'], repo)
    expect({ status: started.status, stderr: started.stderr.slice(-2000) }).toMatchObject({ status: 3 })
    expect(started.stderr).toContain('`vinaya batch run` needs Bun, and Bun is not on the PATH')
    const shown = await start(bin, ['batch', 'status', 'nothing-here'], repo)
    expect({ status: shown.status, stderr: shown.stderr.slice(-2000) }).toMatchObject({ status: 1 })
    expect(shown.stderr).toContain('No batch record for tranche nothing-here on this host.')
  }, 150_000)

  test('no built program that Node runs reads a module location value only Bun has', () => {
    const dist = join(installed, 'dist')
    // The Engine runner is the one program that runs on Bun.
    const files = (readdirSync(dist, { recursive: true }) as string[]).filter(
      (file) => file.endsWith('.js') && file !== join('programs', 'run-engine.js')
    )
    expect(files).toContain('index.js')
    const reading: string[] = []
    for (const file of files) {
      const source = ts.createSourceFile(file, readFileSync(join(dist, file), 'utf8'), ts.ScriptTarget.Latest, true)
      const read = (name: ts.Node | undefined) => {
        if (
          name &&
          (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
          ['dir', 'path', 'file'].includes(name.text)
        )
          reading.push(`dist/${file}: import.meta.${name.text}`)
      }
      // The three ways to read a property: by dot, by bracket and by destructuring.
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression)) read(node.name)
        if (ts.isElementAccessExpression(node) && ts.isMetaProperty(node.expression)) read(node.argumentExpression)
        if (
          ts.isVariableDeclaration(node) &&
          node.initializer &&
          ts.isMetaProperty(node.initializer) &&
          ts.isObjectBindingPattern(node.name)
        )
          for (const element of node.name.elements) read(element.propertyName ?? element.name)
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    expect(reading).toEqual([])
  }, 120_000)

  test('no shipped check program dies of an error in its own code', async () => {
    const binDir = join(installed, 'dist/checks/bin')
    const programs = readdirSync(binDir).filter((file) => file.endsWith('.js'))
    expect(programs).toContain('check-surface-scope.js')
    const starts = programs.map((file) => {
      const path = join(binDir, file)
      // These two sweep a whole repository when started, so they are only imported.
      const importOnly = file === 'verify-docs.js' || file === 'verify-coherence.js'
      const args = importOnly ? ['--input-type=module', '-e', `await import(${JSON.stringify(path)})`] : [path]
      return { name: file, start: () => start('node', args, inside) }
    })
    expect(await died(starts)).toEqual([])
  }, 600_000)

  test('no installed command but the Engine runner dies of an error in its own code', async () => {
    const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as {
      bin: Record<string, string>
    }
    // The Engine runner is the one command that runs on Bun.
    const commands = Object.keys(manifest.bin).filter((name) => name !== 'vinaya-run-engine')
    expect(commands).toContain('vinaya')
    // Some commands ignore the help option and do their work, so they get a repository of their own and a time bound.
    const repo = customerRepo('src/cart.js')
    const starts = commands.map((name) => ({
      name,
      start: () => start(join(run.installDir, 'node_modules/.bin', name), ['--help'], repo, 20_000)
    }))
    expect(await died(starts)).toEqual([])
  }, 900_000)
})

// ── The comparison ──────────────────────────────────────────────────────────

describe('a difference fails naming the package, the subpath and the difference', () => {
  const NAME = '@attalabs/example'
  const facts = (): PackageFacts => ({
    subpaths: {
      '.': {
        symbols: ['Kept', 'removed'],
        runtimeExports: ['removed'],
        declarations: { Kept: ['type Kept = string;'], removed: ['function removed(): void;'] }
      },
      './extra': { symbols: [], runtimeExports: [], declarations: {} }
    },
    files: ['package.json', 'src/index.ts']
  })
  const recorded: Snapshot = {
    schema: 'vinaya.package-compat-snapshot',
    schemaVersion: 1,
    packages: { [NAME]: { dir: 'packages/example', internalModules: [], ...facts() } }
  }

  test('unchanged facts give no difference', () => {
    expect(compareFacts(recorded, { [NAME]: facts() })).toEqual([])
  })

  test('a removed symbol, a changed declaration, a removed subpath and an added file are each named', () => {
    const changed = facts()
    const root = changed.subpaths['.'] as PackageFacts['subpaths'][string]
    root.symbols = ['Kept', 'added']
    root.runtimeExports = []
    root.declarations = { Kept: ['type Kept = number;'], added: ['const added: 1;'] }
    delete changed.subpaths['./extra']
    changed.files = ['package.json', 'src/index.ts', 'src/internal.ts']
    expect(compareFacts(recorded, { [NAME]: changed })).toEqual([
      `${NAME} ./extra: subpath in the snapshot is missing from the exports map`,
      `${NAME} .: symbol removed is no longer exported`,
      `${NAME} .: symbol added is exported but not in the snapshot`,
      `${NAME} .: runtime export removed is missing from the Bun import`,
      `${NAME} .: declaration of Kept differs — snapshot ["type Kept = string;"], tarball ["type Kept = number;"]`,
      `${NAME}: tarball file src/internal.ts is not in the snapshot and no internal-module entry allows it`
    ])
  })

  test('a file change an internal-module entry names is allowed', () => {
    const changed = facts()
    changed.files = ['package.json', 'src/index.ts', 'src/internal.ts']
    const allow = () => [{ path: 'src/internal.ts', source: 'harness/kernel/internal.ts', reason: 'moved' }]
    expect(compareFacts(recorded, { [NAME]: changed }, allow)).toEqual([])
  })
})

// ── Continuous integration ──────────────────────────────────────────────────

describe('continuous integration runs this suite on every pull request', () => {
  const STEP = 'Check every published package against its compatibility snapshot'
  const workflow = parse(readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: Record<
      string,
      {
        if?: unknown
        steps: Array<{ name?: string; if?: unknown; run?: string; uses?: string; with?: Record<string, unknown> }>
      }
    >
  }

  test('a job that carries no condition runs it, after setting up Node 22, in a step that carries none either', () => {
    const job = workflow.jobs['test-types-packages']
    expect(job?.if).toBeUndefined()
    const steps = job?.steps ?? []
    const node = steps.findIndex((s) => s.uses?.startsWith('actions/setup-node@'))
    expect(node).toBeGreaterThan(-1)
    expect(steps[node]?.with?.['node-version']).toBe(22)
    expect(node).toBeLessThan(steps.findIndex((s) => s.name === STEP))
    const step = steps.find((s) => s.name === STEP)
    expect(step).toBeDefined()
    expect(step?.if).toBeUndefined()
    expect(step?.run?.trim()).toBe('bun test ./scripts/package-compat/package-compat.test.ts')
  })
})
