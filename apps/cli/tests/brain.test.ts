import { afterEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  BOOTSTRAP_ROUTE,
  bootstrapUrl,
  choosePort,
  FALLBACK_PORT,
  isPortFree,
  isWellFormedHostName,
  launchBrain as launchBrainWith,
  parsePortFlag,
  parseRepoFlags,
  parseServeFlags,
  planLaunch,
  PRIMARY_PORT,
  remoteHost,
  remoteIdentity,
  resolveLaunchRepositories,
  resolveBrainTarget,
  runBrainService,
  type ServiceDeps,
  type BrainDeps,
  BRAIN_HOST,
  brainEnv
} from '../src/commands/brain'

const SECRET = 'A'.repeat(43)

/** Launches with a fixed repository, so a test that is not about repositories needs no git checkout. */
function launchBrain(cwd: string, args: string[], deps: BrainDeps = {}) {
  return launchBrainWith(cwd, args, {
    repositories: () => ({ repositories: [{ root: '/work/repo', remote: { owner: 'acme', repo: 'widgets' } }] }),
    secret: SECRET,
    ...deps
  })
}
import {
  packBrainNodeModules,
  repairBrainNodeModules,
  BRAIN_APP_RELPATH,
  BRAIN_ENTRY_FILENAME,
  BRAIN_NODE_MODULES_PACKED_DIRNAME,
  brainServerDir
} from '../src/lib/brain-bundle'

const roots: string[] = []
const closers: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'brain-test-'))
  roots.push(root)
  return root
}

/** An installed package whose shipped Brain is a tiny server that reports the HOSTNAME it was started with. */
function fakeInstall(withBundle: boolean): { root: string; moduleUrl: string; bundleRoot: string } {
  const root = scratch()
  writeFileSync(join(root, 'package.json'), '{"name":"@attalabs/vinaya"}')
  mkdirSync(join(root, 'dist'), { recursive: true })
  const bundleRoot = join(root, 'brain-standalone')
  if (withBundle) {
    const serverDir = brainServerDir(bundleRoot)
    mkdirSync(serverDir, { recursive: true })
    mkdirSync(join(bundleRoot, BRAIN_NODE_MODULES_PACKED_DIRNAME, 'next'), { recursive: true })
    writeFileSync(
      join(serverDir, BRAIN_ENTRY_FILENAME),
      `import http from 'node:http'\nhttp.createServer((req, res) => res.end(process.env.HOSTNAME)).listen(Number(process.env.PORT), process.env.HOSTNAME)\n`
    )
  }
  return { root, moduleUrl: pathToFileURL(join(root, 'dist', 'index.js')).href, bundleRoot }
}

function occupy(port = 0): Promise<{ port: number }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(port, BRAIN_HOST, () => {
      closers.push(() => new Promise<void>((done) => server.close(() => done())))
      resolve({ port: (server.address() as net.AddressInfo).port })
    })
  })
}

async function freePort(): Promise<number> {
  const { port } = await occupy()
  await closers.pop()?.()
  return port
}

describe('brain target resolution', () => {
  test('a checkout is found by the app package name, walking up from a nested folder', () => {
    const root = scratch()
    const appDir = join(root, ...BRAIN_APP_RELPATH.split('/'))
    mkdirSync(appDir, { recursive: true })
    writeFileSync(join(appDir, 'package.json'), '{"name":"@vinaya/brain"}')
    const nested = join(root, 'a', 'b')
    mkdirSync(nested, { recursive: true })
    expect(resolveBrainTarget(nested, fakeInstall(false).moduleUrl)).toEqual({ kind: 'checkout', appDir })
  })

  test('a folder named like the app but with another package name is not a checkout', () => {
    const root = scratch()
    const appDir = join(root, ...BRAIN_APP_RELPATH.split('/'))
    mkdirSync(appDir, { recursive: true })
    writeFileSync(join(appDir, 'package.json'), '{"name":"somebody-else"}')
    expect(resolveBrainTarget(root, fakeInstall(false).moduleUrl).kind).toBe('missing')
  })

  test('the shipped Brain is found inside the installed package', () => {
    const install = fakeInstall(true)
    expect(resolveBrainTarget(scratch(), install.moduleUrl)).toEqual({
      kind: 'shipped',
      bundleRoot: install.bundleRoot,
      serverDir: brainServerDir(install.bundleRoot)
    })
  })

  test('neither present is missing', () => {
    expect(resolveBrainTarget(scratch(), fakeInstall(false).moduleUrl)).toEqual({ kind: 'missing' })
  })

  test('a launch with neither refuses with a message saying the package is missing the Brain', async () => {
    const errors: string[] = []
    const result = await launchBrain(scratch(), [], {
      moduleUrl: fakeInstall(false).moduleUrl,
      error: (line) => errors.push(line)
    })
    expect(result).toEqual({ exitCode: 1 })
    expect(errors.join('\n')).toContain('missing the Brain')
  })
})

describe('brain host, port and launch plan', () => {
  test("the caller's HOSTNAME and PORT never win over loopback and the chosen port", () => {
    const env = brainEnv({ HOSTNAME: '0.0.0.0', PORT: '1', KEEP: 'yes' }, 3108)
    expect(env).toMatchObject({ HOSTNAME: '127.0.0.1', PORT: '3108', KEEP: 'yes' })
  })

  test('the ingest token, forge tokens and API keys never reach the Brain server; the read token does', () => {
    const env = brainEnv(
      { VINAYA_LOG_TOKEN: 'i', GH_TOKEN: 'g', GITHUB_TOKEN: 'g', ANTHROPIC_API_KEY: 'a', VINAYA_LOG_READ_TOKEN: 'r' },
      3008
    )
    expect(Object.keys(env).sort()).toEqual(['HOSTNAME', 'PORT', 'VINAYA_LOG_READ_TOKEN'])
  })

  test('a checkout bundles the Brain host for Node, then runs it in development mode with its context on stdin', () => {
    const plan = planLaunch({ kind: 'checkout', appDir: '/repo/apps/vinaya-brain' }, '/repo', 3108, {
      HOSTNAME: '0.0.0.0'
    })
    expect(plan.command).toBe('node')
    expect(plan.args).toEqual([
      join('.next', 'brain-host', 'entry.mjs'),
      '--dir',
      '/repo/apps/vinaya-brain',
      '--dev',
      '--context-stdin'
    ])
    expect(plan.prepare?.command).toBe('bun')
    expect(plan.prepare?.args).toContain(`--outfile=${join('.next', 'brain-host', 'entry.mjs')}`)
    // The Log SDK's readers are bundled into the host itself: nothing else is built beside it.
    expect(Object.keys(plan)).not.toContain('prepareRuntime')
    expect(plan.cwd).toBe('/repo/apps/vinaya-brain')
    expect(plan.env).toMatchObject({ HOSTNAME: '127.0.0.1', PORT: '3108' })
  })

  test('the installed package runs the bundled Brain host under node, from its own folder', () => {
    const serverDir = brainServerDir('/pkg/brain-standalone')
    const plan = planLaunch({ kind: 'shipped', bundleRoot: '/pkg/brain-standalone', serverDir }, '/work', 3008, {})
    expect(plan.command).toBe('node')
    expect(plan.args).toEqual([join(serverDir, BRAIN_ENTRY_FILENAME), '--dir', serverDir, '--context-stdin'])
    expect(plan.cwd).toBe('/work')
  })

  test('the primary port is 3008 and the fallback 3108', async () => {
    expect([PRIMARY_PORT, FALLBACK_PORT]).toEqual([3008, 3108])
    expect(await choosePort(null, async () => true)).toEqual({ ok: true, port: 3008 })
    expect(await choosePort(null, async (p) => p !== 3008)).toEqual({ ok: true, port: 3108 })
  })

  test('both default ports taken is a refusal', async () => {
    const choice = await choosePort(null, async () => false)
    expect(choice.ok).toBe(false)
  })

  test('an explicit port is used exactly, or refused when taken, never replaced by a fallback', async () => {
    expect(await choosePort(4100, async () => true)).toEqual({ ok: true, port: 4100 })
    const taken = await choosePort(4100, async (p) => p !== 4100)
    expect(taken.ok).toBe(false)
  })

  test('the port flag parses both forms and refuses a non-port', () => {
    expect(parsePortFlag([])).toEqual({ port: null })
    expect(parsePortFlag(['--port', '4100'])).toEqual({ port: 4100 })
    expect(parsePortFlag(['--port=4101'])).toEqual({ port: 4101 })
    expect('error' in parsePortFlag(['--port', 'abc'])).toBe(true)
    expect('error' in parsePortFlag(['--port'])).toBe(true)
    expect('error' in parsePortFlag(['--port', '70000'])).toBe(true)
  })
})

describe('brain launch of the shipped server', () => {
  test('binds loopback whatever HOSTNAME the caller sets, and repairs the packed dependencies folder', async () => {
    const install = fakeInstall(true)
    const port = await freePort()
    const launch = await launchBrain(scratch(), ['--port', String(port)], {
      moduleUrl: install.moduleUrl,
      env: { ...process.env, HOSTNAME: '0.0.0.0', PORT: '1' },
      openBrowser: async () => true,
      log: () => {},
      error: () => {}
    })
    if ('exitCode' in launch) throw new Error(`launch failed with exit ${launch.exitCode}`)
    closers.push(async () => {
      launch.child.kill()
      await launch.exited
    })
    expect(launch.port).toBe(port)
    const body = await (await fetch(`http://127.0.0.1:${port}/`)).text()
    expect(body).toBe('127.0.0.1')
    expect(existsSync(join(install.bundleRoot, 'node_modules', 'next'))).toBe(true)
    expect(existsSync(join(install.bundleRoot, BRAIN_NODE_MODULES_PACKED_DIRNAME))).toBe(false)
  })

  test('falls back when the primary port is taken and the fallback is bound', async () => {
    const install = fakeInstall(true)
    const primary = (await occupy()).port
    const fallback = await freePort()
    const logs: string[] = []
    const launch = await launchBrain(scratch(), [], {
      moduleUrl: install.moduleUrl,
      ports: { primary, fallback },
      openBrowser: async () => true,
      log: (line) => logs.push(line),
      error: () => {}
    })
    if ('exitCode' in launch) throw new Error(`launch failed with exit ${launch.exitCode}`)
    closers.push(async () => {
      launch.child.kill()
      await launch.exited
    })
    expect(launch.port).toBe(fallback)
    expect((await fetch(`http://127.0.0.1:${fallback}/`)).ok).toBe(true)
    expect(logs.join('\n')).toContain(String(primary))
  })

  test('an explicit port that is taken is refused and nothing is started', async () => {
    const taken = (await occupy()).port
    const errors: string[] = []
    const result = await launchBrain(scratch(), ['--port', String(taken)], {
      moduleUrl: fakeInstall(true).moduleUrl,
      openBrowser: async () => true,
      error: (line) => errors.push(line)
    })
    expect(result).toEqual({ exitCode: 1 })
    expect(errors.join('\n')).toContain(String(taken))
  })

  test('opens the browser on the address and prints no address when it opened', async () => {
    const port = await freePort()
    const opened: string[] = []
    const logs: string[] = []
    const launch = await launchBrain(scratch(), ['--port', String(port)], {
      moduleUrl: fakeInstall(true).moduleUrl,
      openBrowser: async (url) => {
        opened.push(url)
        return true
      },
      log: (line) => logs.push(line),
      error: () => {}
    })
    if ('exitCode' in launch) throw new Error(`launch failed with exit ${launch.exitCode}`)
    closers.push(async () => {
      launch.child.kill()
      await launch.exited
    })
    expect(opened).toEqual([bootstrapUrl(`http://127.0.0.1:${port}`, SECRET)])
    expect(logs.join('\n')).not.toContain(`127.0.0.1:${port}`)
  })

  test('a browser that cannot be opened does not fail the launch, and the address is printed once', async () => {
    for (const openBrowser of [async () => false, async () => Promise.reject(new Error('no opener'))]) {
      const port = await freePort()
      const logs: string[] = []
      const launch = await launchBrain(scratch(), ['--port', String(port)], {
        moduleUrl: fakeInstall(true).moduleUrl,
        openBrowser,
        log: (line) => logs.push(line),
        error: () => {}
      })
      if ('exitCode' in launch) throw new Error(`launch failed with exit ${launch.exitCode}`)
      closers.push(async () => {
        launch.child.kill()
        await launch.exited
      })
      const address = bootstrapUrl(`http://127.0.0.1:${port}`, SECRET)
      expect(logs.join('\n').split(address).length - 1).toBe(1)
    }
  })

  test('the launch context reaches the server on standard input only, never in its arguments or environment', async () => {
    const install = fakeInstall(true)
    const report = join(scratch(), 'context.json')
    // The fake server writes what its standard input, arguments and environment hold, then answers on its port.
    writeFileSync(
      join(brainServerDir(install.bundleRoot), BRAIN_ENTRY_FILENAME),
      `import http from 'node:http'\nimport { writeFileSync } from 'node:fs'\nlet stdin = ''\nprocess.stdin.on('data', (d) => (stdin += d))\nprocess.stdin.on('end', () => {\n  writeFileSync(${JSON.stringify(report)}, JSON.stringify({ stdin, argv: process.argv.slice(2), env: process.env }))\n  http.createServer((req, res) => res.end('ok')).listen(Number(process.env.PORT), process.env.HOSTNAME)\n})\n`
    )
    const port = await freePort()
    const root = realpathSync(scratch())
    const launch = await launchBrain(root, ['--port', String(port)], {
      moduleUrl: install.moduleUrl,
      env: { ...process.env, VINAYA_LOG_TOKEN: 'ingest-secret' },
      repositories: () => ({ repositories: [{ root, remote: { owner: 'acme', repo: 'widgets' } }] }),
      openBrowser: async () => true,
      log: () => {},
      error: () => {}
    })
    if ('exitCode' in launch) throw new Error(`launch failed with exit ${launch.exitCode}`)
    closers.push(async () => {
      launch.child.kill()
      await launch.exited
    })
    const seen = JSON.parse(readFileSync(report, 'utf-8')) as { stdin: string; argv: string[]; env: NodeJS.ProcessEnv }
    expect(JSON.parse(seen.stdin)).toEqual({
      secret: SECRET,
      repositories: [{ root, remote: { owner: 'acme', repo: 'widgets' } }]
    })
    expect(JSON.stringify(seen.argv)).not.toContain(SECRET)
    expect(JSON.stringify(seen.env)).not.toContain(SECRET)
    expect(seen.env.VINAYA_LOG_TOKEN).toBeUndefined()
  })

  test('a launch from a folder that is no git checkout is refused before anything starts', async () => {
    const errors: string[] = []
    const result = await launchBrainWith(scratch(), [], {
      moduleUrl: fakeInstall(true).moduleUrl,
      error: (line) => errors.push(line)
    })
    expect(result).toEqual({ exitCode: 2 })
    expect(errors.join('\n')).toContain('not inside a git checkout')
  })
})

/** A shipped Brain whose fake server records its standard input and arguments, then answers on its port. */
function recordingInstall(): { moduleUrl: string; report: string } {
  const install = fakeInstall(true)
  const report = join(scratch(), 'context.json')
  writeFileSync(
    join(brainServerDir(install.bundleRoot), BRAIN_ENTRY_FILENAME),
    `import http from 'node:http'\nimport { writeFileSync } from 'node:fs'\nlet stdin = ''\nprocess.stdin.on('data', (d) => (stdin += d))\nprocess.stdin.on('end', () => {\n  writeFileSync(${JSON.stringify(report)}, JSON.stringify({ stdin, argv: process.argv.slice(2) }))\n  http.createServer((req, res) => res.end('ok')).listen(Number(process.env.PORT), process.env.HOSTNAME)\n})\n`
  )
  return { moduleUrl: install.moduleUrl, report }
}

describe('brain team mode', () => {
  test('--serve with two host names sends the team context with no secret, opens no browser and prints its address', async () => {
    const { moduleUrl, report } = recordingInstall()
    const primary = await freePort()
    const fallback = await freePort()
    const opened: string[] = []
    const logs: string[] = []
    const root = realpathSync(scratch())
    const launch = await launchBrain(
      scratch(),
      ['--serve', '--host-name', 'brain.example', '--host-name=brain.team.example:8443'],
      {
        moduleUrl,
        ports: { primary, fallback },
        repositories: () => ({ repositories: [{ root, remote: { owner: 'acme', repo: 'widgets' } }] }),
        openBrowser: async (url) => {
          opened.push(url)
          return true
        },
        log: (line) => logs.push(line),
        error: () => {}
      }
    )
    if ('exitCode' in launch) throw new Error(`launch failed with exit ${launch.exitCode}`)
    closers.push(async () => {
      launch.child.kill()
      await launch.exited
    })
    expect(launch.port).toBe(primary)
    const seen = JSON.parse(readFileSync(report, 'utf-8')) as { stdin: string; argv: string[] }
    expect(JSON.parse(seen.stdin)).toEqual({
      mode: 'team',
      hostNames: ['brain.example', 'brain.team.example:8443'],
      repositories: [{ root, remote: { owner: 'acme', repo: 'widgets' } }]
    })
    // The shipped production bundle runs, never development mode, and the host names are not in its arguments.
    expect(seen.argv).not.toContain('--dev')
    expect(JSON.stringify(seen.argv)).not.toContain('brain.example')
    expect(opened).toEqual([])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain(`127.0.0.1:${primary}`)
    expect(logs[0]).toContain('brain.example')
    expect(logs[0]).toContain('brain.team.example:8443')
    expect(logs[0]).not.toContain(BOOTSTRAP_ROUTE)
    expect(logs[0]).not.toContain(SECRET)
  })

  test('--serve uses exactly the --port given', async () => {
    const port = await freePort()
    const launch = await launchBrain(scratch(), ['--serve', '--host-name', 'brain.example', '--port', String(port)], {
      moduleUrl: recordingInstall().moduleUrl,
      openBrowser: async () => true,
      log: () => {},
      error: () => {}
    })
    if ('exitCode' in launch) throw new Error(`launch failed with exit ${launch.exitCode}`)
    closers.push(async () => {
      launch.child.kill()
      await launch.exited
    })
    expect(launch.port).toBe(port)
  })

  test('a taken primary port is refused, never moved to the fallback, and nothing starts', async () => {
    const primary = (await occupy()).port
    const fallback = await freePort()
    const errors: string[] = []
    const { moduleUrl, report } = recordingInstall()
    const result = await launchBrain(scratch(), ['--serve', '--host-name', 'brain.example'], {
      moduleUrl,
      ports: { primary, fallback },
      openBrowser: async () => true,
      log: () => {},
      error: (line) => errors.push(line)
    })
    expect(result).toEqual({ exitCode: 1 })
    expect(errors.join('\n')).toContain(String(primary))
    expect(existsSync(report)).toBe(false)
    expect(await isPortFree(fallback)).toBe(true)
  })

  test('the default team port is 3008, the same primary as the laptop launch', async () => {
    const asked: number[] = []
    const errors: string[] = []
    const result = await launchBrain(scratch(), ['--serve', '--host-name', 'brain.example'], {
      moduleUrl: recordingInstall().moduleUrl,
      free: async (p) => {
        asked.push(p)
        return false
      },
      error: (line) => errors.push(line)
    })
    expect(result).toEqual({ exitCode: 1 })
    expect(asked).toEqual([3008])
    expect(errors.join('\n')).toContain('3008')
  })

  for (const [name, args, fault] of [
    ['--serve with no --host-name', ['--serve'], '--serve needs at least one --host-name'],
    ['--host-name without --serve', ['--host-name', 'brain.example'], 'add --serve'],
    ['a malformed host name', ['--serve', '--host-name', 'Brain.Example'], 'Brain.Example'],
    ['a host name with a scheme', ['--serve', '--host-name=https://brain.example'], 'https://brain.example'],
    ['a host name flag with no value', ['--serve', '--host-name'], '--host-name needs']
  ] as const) {
    test(`${name} exits 2 naming the fault and starts nothing`, async () => {
      const errors: string[] = []
      const { moduleUrl, report } = recordingInstall()
      const result = await launchBrain(scratch(), [...args], {
        moduleUrl,
        openBrowser: async () => {
          throw new Error('no browser in this test')
        },
        error: (line) => errors.push(line)
      })
      expect(result).toEqual({ exitCode: 2 })
      expect(errors.join('\n')).toContain(fault)
      expect(existsSync(report)).toBe(false)
    })
  }

  test('--serve from a checkout of this repository exits 2: team mode runs only from an installed package', async () => {
    const root = scratch()
    const appDir = join(root, ...BRAIN_APP_RELPATH.split('/'))
    mkdirSync(appDir, { recursive: true })
    writeFileSync(join(appDir, 'package.json'), '{"name":"@vinaya/brain"}')
    const errors: string[] = []
    const result = await launchBrain(root, ['--serve', '--host-name', 'brain.example'], {
      moduleUrl: fakeInstall(true).moduleUrl,
      free: async () => {
        throw new Error('no port is chosen for a refused launch')
      },
      error: (line) => errors.push(line)
    })
    expect(result).toEqual({ exitCode: 2 })
    expect(errors.join('\n')).toContain('Team mode runs only from an installed package')
  })

  test('host names follow the server rule: a lower-case DNS name with an optional port', () => {
    for (const good of ['brain.example', 'a', 'brain-1.team.example:8443', 'localhost:3008']) {
      expect(isWellFormedHostName(good)).toBe(true)
    }
    for (const bad of ['', 'Brain.example', 'brain.example/', 'brain.example:0', 'brain..example', '[::1]:3008']) {
      expect(isWellFormedHostName(bad)).toBe(false)
    }
    expect(parseServeFlags([])).toEqual({ serve: false, hostNames: [] })
    expect(parseServeFlags(['--serve', '--host-name', 'a.example', '--host-name=a.example'])).toEqual({
      serve: true,
      hostNames: ['a.example']
    })
  })
})

function gitRepo(origin: string | null): string {
  const root = realpathSync(scratch())
  execFileSync('git', ['init', '-q'], { cwd: root })
  if (origin) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: root })
  return root
}

describe('brain launch repositories', () => {
  test('a nested folder of a checkout resolves to the canonical root with the local remote identity', () => {
    const root = gitRepo('git@github.com:acme/widgets.git')
    const nested = join(root, 'a', 'b')
    mkdirSync(nested, { recursive: true })
    expect(resolveLaunchRepositories(nested, [])).toEqual({
      repositories: [{ root, remote: { owner: 'acme', repo: 'widgets' } }]
    })
  })

  test('a linked worktree resolves to its own root', () => {
    const main = gitRepo('https://github.com/acme/widgets.git')
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'x'], {
      cwd: main
    })
    const worktree = join(realpathSync(scratch()), 'wt')
    execFileSync('git', ['worktree', 'add', '-q', worktree, '-b', 'wt'], { cwd: main })
    const nested = join(worktree, 'deep')
    mkdirSync(nested)
    expect(resolveLaunchRepositories(nested, [])).toEqual({
      repositories: [{ root: realpathSync(worktree), remote: { owner: 'acme', repo: 'widgets' } }]
    })
  })

  test('two explicit checkouts are both selected, each with its own identity; a repeat is dropped', () => {
    const one = gitRepo('https://github.com/acme/one')
    const two = gitRepo('https://github.com/acme/two')
    expect(resolveLaunchRepositories('/', [one, two, join(one, '.')])).toEqual({
      repositories: [
        { root: one, remote: { owner: 'acme', repo: 'one' } },
        { root: two, remote: { owner: 'acme', repo: 'two' } }
      ]
    })
  })

  test('a checkout with no origin is refused, naming its folder', () => {
    const bare = gitRepo(null)
    const result = resolveLaunchRepositories('/', [bare])
    expect('error' in result && result.error).toContain(bare)
    expect('error' in result && result.error).toContain('no "origin" remote')
  })

  test('an origin that names no owner and repository is refused, naming its folder', () => {
    const odd = gitRepo('nonsense')
    const result = resolveLaunchRepositories('/', [odd])
    expect('error' in result && result.error).toContain(odd)
  })

  test('two checkouts of one owner/repo are refused, naming both folders', () => {
    const one = gitRepo('https://github.com/acme/widgets')
    const two = gitRepo('git@github.com:acme/widgets.git')
    const result = resolveLaunchRepositories('/', [one, two])
    const message = 'error' in result ? result.error : ''
    expect(message).toContain(one)
    expect(message).toContain(two)
    expect(message).toContain('acme/widgets')
  })

  test('a path outside any checkout is an error naming it', () => {
    const result = resolveLaunchRepositories('/', [scratch()])
    expect('error' in result && result.error).toContain('not inside a git checkout')
  })

  test('the repo flag parses both forms, repeats, and refuses a missing value', () => {
    expect(parseRepoFlags(['--repo', 'a', '--port', '1', '--repo=b'])).toEqual({ paths: ['a', 'b'] })
    expect(parseRepoFlags([])).toEqual({ paths: [] })
    expect('error' in parseRepoFlags(['--repo'])).toBe(true)
  })

  test('remote identities come from the URL text alone', () => {
    expect(remoteIdentity('ssh://git@host.example/acme/widgets.git')).toEqual({ owner: 'acme', repo: 'widgets' })
    expect(remoteIdentity('nonsense')).toBeNull()
  })

  test('a repository of another host says so, and one of GitHub says nothing', () => {
    for (const url of [
      'https://github.com/acme/widgets',
      'git@github.com:acme/widgets.git',
      'ssh://git@ssh.github.com:443/acme/widgets'
    ])
      expect(['github.com', 'ssh.github.com']).toContain(remoteHost(url))
    expect(remoteHost('https://user:pw@GitLab.example:8443/acme/widgets.git')).toBe('gitlab.example')
    const other = gitRepo('git@gitlab.com:acme/widgets.git')
    expect(resolveLaunchRepositories('/', [other])).toEqual({
      repositories: [{ root: other, remote: { owner: 'acme', repo: 'widgets' }, host: 'gitlab.com' }]
    })
  })
})

describe('brain bundle packing', () => {
  test('every node_modules folder is renamed for the packer and restored on first run', () => {
    const root = scratch()
    mkdirSync(join(root, 'node_modules', 'next', 'node_modules', 'dep'), { recursive: true })
    mkdirSync(brainServerDir(root), { recursive: true })
    writeFileSync(join(root, 'node_modules', 'next', 'node_modules', 'dep', 'index.js'), 'x')
    packBrainNodeModules(root)
    expect(existsSync(join(root, 'node_modules'))).toBe(false)
    expect(existsSync(join(root, BRAIN_NODE_MODULES_PACKED_DIRNAME, 'next', BRAIN_NODE_MODULES_PACKED_DIRNAME))).toBe(
      true
    )
    expect(repairBrainNodeModules(root)).toBe(true)
    expect(readFileSync(join(root, 'node_modules', 'next', 'node_modules', 'dep', 'index.js'), 'utf-8')).toBe('x')
    expect(repairBrainNodeModules(root)).toBe(false)
  })

  test('the server folder is two folders below the bundle root, derived from the app path', () => {
    expect(brainServerDir('/b')).toBe(join('/b', 'apps', 'vinaya-brain'))
  })
})

describe('brain service', () => {
  const repos = () => ({ repositories: [{ root: '/work/repo', remote: { owner: 'acme', repo: 'widgets' } }] })

  function setup(platform: NodeJS.Platform, extra: Partial<ServiceDeps> = {}) {
    const home = scratch()
    const calls: string[] = []
    const out: string[] = []
    const errors: string[] = []
    const deps: ServiceDeps = {
      platform,
      home,
      env: { PATH: '/opt/node/bin:/usr/bin' },
      user: 'brain',
      uid: 501,
      moduleUrl: fakeInstall(true).moduleUrl,
      version: '1.2.3',
      findNpx: () => '/opt/node/bin/npx',
      repositories: repos,
      run: (command, args) => {
        calls.push(`${command} ${args.join(' ')}`)
        return { status: 0 }
      },
      log: (line) => out.push(line),
      error: (line) => errors.push(line),
      ...extra
    }
    return { home, calls, out, errors, deps }
  }

  const envFile = (home: string) => join(home, '.config', 'vinaya', 'brain-service.env')

  test('linux install writes a unit pinned to the exact version, an empty owner-only environment file, and starts it', () => {
    const { home, calls, out, deps } = setup('linux')
    const cwd = scratch()
    const code = runBrainService(
      cwd,
      ['install', '--host-name', 'brain.team.example', '--port', '4000', '--repo', '/work/repo'],
      deps
    )
    expect(code).toBe(0)
    const unit = readFileSync(join(home, '.config', 'systemd', 'user', 'vinaya-brain.service'), 'utf-8')
    expect(unit).toContain(
      'ExecStart="/opt/node/bin/npx" "--yes" "@attalabs/vinaya@1.2.3" "brain" "--serve" "--host-name" "brain.team.example" "--port" "4000" "--repo" "/work/repo"'
    )
    expect(unit).toContain(`WorkingDirectory=${cwd}`)
    expect(unit).toContain(`EnvironmentFile=${envFile(home)}`)
    expect(unit).toContain('Restart=on-failure')
    expect(readFileSync(envFile(home), 'utf-8')).toBe('')
    expect(statSync(envFile(home)).mode & 0o777).toBe(0o600)
    expect(calls).toEqual([
      'systemctl --user daemon-reload',
      'systemctl --user enable vinaya-brain.service',
      'systemctl --user restart vinaya-brain.service'
    ])
    expect(out.join('\n')).toContain('sudo loginctl enable-linger brain')
  })

  test('install names the variables logs.readHeaders needs and never writes a value', () => {
    const { home, out, deps } = setup('linux')
    const root = scratch()
    writeFileSync(
      join(root, 'vinaya.config.json'),
      JSON.stringify({
        logs: { url: 'https://log.example', readHeaders: { Authorization: 'Bearer ${LOG_READ_TOKEN}' } }
      })
    )
    deps.repositories = () => ({ repositories: [{ root, remote: { owner: 'acme', repo: 'widgets' } }] })
    expect(runBrainService(root, ['install', '--host-name', 'brain.team.example'], deps)).toBe(0)
    expect(out.join('\n')).toContain('LOG_READ_TOKEN')
    const unit = readFileSync(join(home, '.config', 'systemd', 'user', 'vinaya-brain.service'), 'utf-8')
    expect(unit).not.toContain('Bearer')
    expect(readFileSync(envFile(home), 'utf-8')).toBe('')
  })

  test('install pins the version read from the installed package when none is injected', () => {
    const install = fakeInstall(true)
    writeFileSync(join(install.root, 'package.json'), '{"name":"@attalabs/vinaya","version":"9.8.7"}')
    const { home, deps } = setup('linux', { moduleUrl: install.moduleUrl, version: undefined })
    expect(runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)).toBe(0)
    const unit = readFileSync(join(home, '.config', 'systemd', 'user', 'vinaya-brain.service'), 'utf-8')
    expect(unit).toContain('"@attalabs/vinaya@9.8.7"')
  })

  test('install with no npx on PATH exits 2 and writes nothing', () => {
    const { home, calls, errors, deps } = setup('linux', { findNpx: () => null })
    expect(runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)).toBe(2)
    expect(errors.join('\n')).toContain('npx')
    expect(calls).toEqual([])
    expect(existsSync(join(home, '.config'))).toBe(false)
  })

  test('install keeps an environment file that already holds values', () => {
    const { home, deps } = setup('linux')
    mkdirSync(join(home, '.config', 'vinaya'), { recursive: true })
    writeFileSync(envFile(home), 'LOG_READ_TOKEN=abc\n')
    expect(runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)).toBe(0)
    expect(readFileSync(envFile(home), 'utf-8')).toBe('LOG_READ_TOKEN=abc\n')
  })

  test('darwin install writes a launchd agent whose program is /bin/sh reading the environment file, and loads it', () => {
    const { home, calls, deps } = setup('darwin')
    expect(runBrainService(scratch(), ['install', '--host-name', 'brain.team.example'], deps)).toBe(0)
    const plist = join(home, 'Library', 'LaunchAgents', 'com.attalabs.vinaya-brain.plist')
    const text = readFileSync(plist, 'utf-8')
    expect(text).toContain('<string>/bin/sh</string>')
    expect(text).toContain(`<string>${envFile(home)}</string>`)
    expect(text).toContain('<string>@attalabs/vinaya@1.2.3</string>')
    expect(text).toContain('<key>KeepAlive</key><true/>')
    expect(text).not.toContain('TOKEN')
    expect(statSync(envFile(home)).mode & 0o777).toBe(0o600)
    expect(calls).toEqual([
      'launchctl bootout gui/501/com.attalabs.vinaya-brain',
      `launchctl bootstrap gui/501 ${plist}`
    ])
  })

  test('remove stops and deletes what install wrote and keeps the environment file', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const { home, calls, deps } = setup(platform)
      runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)
      calls.length = 0
      expect(runBrainService(scratch(), ['remove'], deps)).toBe(0)
      const unit =
        platform === 'linux'
          ? join(home, '.config', 'systemd', 'user', 'vinaya-brain.service')
          : join(home, 'Library', 'LaunchAgents', 'com.attalabs.vinaya-brain.plist')
      expect(existsSync(unit)).toBe(false)
      expect(existsSync(envFile(home))).toBe(true)
      expect(calls[0]).toMatch(platform === 'linux' ? /disable --now/ : /bootout/)
    }
  })

  const OLD_TOKEN_LINE = 'LOG_READ_TOKEN=old-secret-value\n'

  /** A server as the old name left it: the unit or agent file, and an environment file holding a credential. */
  function oldService(home: string, platform: NodeJS.Platform): { unit: string; env: string } {
    const unit =
      platform === 'linux'
        ? join(home, '.config', 'systemd', 'user', 'vinaya-studio.service')
        : join(home, 'Library', 'LaunchAgents', 'com.attalabs.vinaya-studio.plist')
    const env = join(home, '.config', 'vinaya', 'studio-service.env')
    mkdirSync(join(unit, '..'), { recursive: true })
    mkdirSync(join(env, '..'), { recursive: true })
    writeFileSync(unit, 'old')
    writeFileSync(env, OLD_TOKEN_LINE, { mode: 0o600 })
    return { unit, env }
  }

  for (const platform of ['linux', 'darwin'] as const) {
    test(`a service of the old name is stopped and deleted before the new one starts, on ${platform}`, () => {
      const { home, calls, out, errors, deps } = setup(platform)
      const old = oldService(home, platform)
      expect(runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)).toBe(0)
      expect(existsSync(old.unit)).toBe(false)
      expect(existsSync(old.env)).toBe(false)
      expect(readFileSync(envFile(home), 'utf-8')).toBe(OLD_TOKEN_LINE)
      expect(statSync(envFile(home)).mode & 0o777).toBe(0o600)
      expect([...out, ...errors].join('\n')).not.toContain('old-secret-value')
      const stopped = calls.findIndex((call) => call.includes('vinaya-studio'))
      const started = calls.findIndex((call) => /enable vinaya-brain|bootstrap/.test(call))
      expect(calls[stopped]).toBe(
        platform === 'linux'
          ? 'systemctl --user disable --now vinaya-studio.service'
          : 'launchctl bootout gui/501/com.attalabs.vinaya-studio'
      )
      expect(stopped).toBeLessThan(started)
    })

    test(`a service of the old name leaves an existing new environment file as it is, on ${platform}`, () => {
      const { home, out, deps } = setup(platform)
      const old = oldService(home, platform)
      writeFileSync(envFile(home), 'LOG_READ_TOKEN=new\n')
      expect(runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)).toBe(0)
      expect(readFileSync(envFile(home), 'utf-8')).toBe('LOG_READ_TOKEN=new\n')
      expect(readFileSync(old.env, 'utf-8')).toBe(OLD_TOKEN_LINE)
      expect(out.join('\n')).toContain('left in place')
    })

    test(`a service of the old name is removed with the new one by remove, on ${platform}`, () => {
      const { home, calls, deps } = setup(platform)
      runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)
      const old = oldService(home, platform)
      calls.length = 0
      expect(runBrainService(scratch(), ['remove'], deps)).toBe(0)
      expect(existsSync(old.unit)).toBe(false)
      expect(existsSync(old.env)).toBe(true)
      expect(calls.some((call) => call.includes('vinaya-brain'))).toBe(true)
      expect(calls.some((call) => call.includes('vinaya-studio'))).toBe(true)
    })

    test(`a service of the old name that will not stop gives exit 1 and no new service, on ${platform}`, () => {
      const { home, calls, errors, deps } = setup(platform)
      const old = oldService(home, platform)
      deps.run = (command, args) => {
        calls.push(`${command} ${args.join(' ')}`)
        // `launchctl print` succeeding says launchd still knows the agent.
        return { status: args.includes('print') ? 0 : args.some((a) => a.includes('vinaya-studio')) ? 1 : 0 }
      }
      expect(runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)).toBe(1)
      expect(errors.join('\n')).toContain('was not installed')
      expect(existsSync(old.unit)).toBe(true)
      expect(readFileSync(old.env, 'utf-8')).toBe(OLD_TOKEN_LINE)
      expect(existsSync(envFile(home))).toBe(false)
      expect(calls.some((call) => call.includes('vinaya-brain'))).toBe(false)
    })
  }

  test('a service of the old name whose agent is not loaded does not stop the install', () => {
    const { home, calls, deps } = setup('darwin')
    const old = oldService(home, 'darwin')
    deps.run = (command, args) => {
      calls.push(`${command} ${args.join(' ')}`)
      return { status: args.some((a) => a.includes('vinaya-studio')) ? 3 : 0 }
    }
    expect(runBrainService(scratch(), ['install', '--host-name', 'a.example'], deps)).toBe(0)
    expect(existsSync(old.unit)).toBe(false)
  })

  test('install over an installed service restarts it, so it runs the newly pinned version', () => {
    const { calls, deps } = setup('linux')
    const args = ['install', '--host-name', 'a.example']
    const cwd = scratch()
    expect(runBrainService(cwd, args, deps)).toBe(0)
    calls.length = 0
    expect(runBrainService(cwd, args, deps)).toBe(0)
    expect(calls.at(-1)).toBe('systemctl --user restart vinaya-brain.service')
  })

  test('--help prints the usage and starts nothing', () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VINAYA_')))
    for (const args of [['--help'], ['-h'], ['install', '--help'], ['--serve', '--help']]) {
      const output = execFileSync('bun', [join(import.meta.dir, '..', 'src', 'index.ts'), 'brain', ...args], {
        encoding: 'utf-8',
        env,
        timeout: 20_000,
        killSignal: 'SIGKILL'
      })
      expect(output).toContain('vinaya brain install --host-name <name>')
      expect(output).toContain('vinaya brain remove')
    }
  })

  test('install from a checkout, on win32, with no host name or a bad flag exits 2 and writes nothing', () => {
    const checkout = scratch()
    mkdirSync(join(checkout, 'apps', 'vinaya-brain'), { recursive: true })
    writeFileSync(join(checkout, 'apps', 'vinaya-brain', 'package.json'), '{"name":"@vinaya/brain"}')
    const cases: Array<[string, NodeJS.Platform, string[], string | undefined]> = [
      ['checkout', 'linux', ['install', '--host-name', 'a.example'], checkout],
      ['win32', 'win32', ['install', '--host-name', 'a.example'], undefined],
      ['no host name', 'linux', ['install'], undefined],
      ['bad host name', 'linux', ['install', '--host-name', 'Bad_Name'], undefined],
      ['bad port', 'linux', ['install', '--host-name', 'a.example', '--port', 'x'], undefined],
      ['unknown flag', 'linux', ['install', '--host-name', 'a.example', '--force'], undefined]
    ]
    for (const [name, platform, args, cwd] of cases) {
      const { home, calls, errors, deps } = setup(platform)
      expect(runBrainService(cwd ?? scratch(), args, deps), name).toBe(2)
      expect(errors.length, name).toBeGreaterThan(0)
      expect(calls, name).toEqual([])
      expect(existsSync(join(home, '.config')), name).toBe(false)
      expect(existsSync(join(home, 'Library')), name).toBe(false)
    }
  })
})
