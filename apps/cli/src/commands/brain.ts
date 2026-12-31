import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import net from 'node:net'
import { homedir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  prepareShippedBrain,
  BRAIN_APP_RELPATH,
  BRAIN_ENTRY_FILENAME,
  BRAIN_PACKAGE_NAME
} from '../lib/brain-bundle.js'

/** The Brain listens on the user's own machine only. */
export const BRAIN_HOST = '127.0.0.1'
export const PRIMARY_PORT = 3008
export const FALLBACK_PORT = 3108

/** The one-time bootstrap route the Brain's server answers before any other request; the launcher's address carries its secret. */
export const BOOTSTRAP_ROUTE = '/__brain/bootstrap'

/** Where a checkout's Brain host is bundled for Node before it starts, beside Next's own output. */
const CHECKOUT_HOST_RELPATH = join('.next', 'brain-host', 'entry.mjs')

/** The `bun build` arguments that bundle one TypeScript entry for Node, leaving the named packages external. */
export function brainBuildArgs(entry: string, outfile: string, externals: readonly string[] = []): string[] {
  const flags = externals.map((name) => `--external=${name}`)
  return ['build', entry, '--target=node', '--format=esm', ...flags, `--outfile=${outfile}`]
}

const GIT_TIMEOUT_MS = 5_000
const WAIT_FOR_PORT_MS = 120_000
const POLL_MS = 150

export type BrainTarget =
  | { kind: 'checkout'; appDir: string }
  | { kind: 'shipped'; bundleRoot: string; serverDir: string }
  | { kind: 'missing' }

/**
 * The one resolution seam, in this order:
 *   1. checkout — walk up from `cwd` for `apps/vinaya-brain/package.json` named `@vinaya/brain`; the Brain runs from
 *      its source, for development.
 *   2. shipped — this installed package's own `brain-standalone/` deployment bundle, assembled at pack time by
 *      `scripts/bundle-brain.ts`. `moduleUrl` is a parameter so a test can hand in a fake install root.
 *   3. missing — neither found.
 */
export function resolveBrainTarget(cwd: string, moduleUrl: string = import.meta.url): BrainTarget {
  let dir = cwd
  for (;;) {
    const appDir = join(dir, ...BRAIN_APP_RELPATH.split('/'))
    const manifest = join(appDir, 'package.json')
    if (existsSync(manifest)) {
      try {
        if ((JSON.parse(readFileSync(manifest, 'utf-8')) as { name?: unknown }).name === BRAIN_PACKAGE_NAME) {
          return { kind: 'checkout', appDir }
        }
      } catch {
        // an unreadable manifest is not the Brain — keep walking up
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  const shipped = prepareShippedBrain(moduleUrl)
  return shipped ? { kind: 'shipped', ...shipped } : { kind: 'missing' }
}

export type PortChoice = { ok: true; port: number } | { ok: false; message: string }

/** True when nothing is listening on the loopback address at `port`. */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer()
    tester.once('error', () => resolve(false))
    tester.once('listening', () => tester.close(() => resolve(true)))
    tester.listen(port, BRAIN_HOST)
  })
}

/** True once something accepts a connection on the loopback address at `port`. */
export function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: BRAIN_HOST })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

/**
 * Which port the Brain takes: an explicit port exactly, or a refusal when it is taken; otherwise the primary port, or
 * the fallback when the primary is taken, or a refusal when both are.
 */
export async function choosePort(
  explicit: number | null,
  free: (port: number) => Promise<boolean> = isPortFree,
  ports: { primary: number; fallback: number } = { primary: PRIMARY_PORT, fallback: FALLBACK_PORT }
): Promise<PortChoice> {
  if (explicit !== null) {
    return (await free(explicit))
      ? { ok: true, port: explicit }
      : { ok: false, message: `Port ${explicit} is taken. Pick another with --port, or leave the port unset.` }
  }
  if (await free(ports.primary)) return { ok: true, port: ports.primary }
  if (await free(ports.fallback)) return { ok: true, port: ports.fallback }
  return { ok: false, message: `Ports ${ports.primary} and ${ports.fallback} are both taken. Pick one with --port.` }
}

/** The `--port <n>` or `--port=<n>` flag: null when absent, an error message when it is not a port. */
export function parsePortFlag(args: string[]): { port: number | null } | { error: string } {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    let raw: string | undefined
    if (arg === '--port') raw = args[i + 1]
    else if (arg.startsWith('--port=')) raw = arg.slice('--port='.length)
    else continue
    const port = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : Number.NaN
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { error: `--port needs a number from 1 to 65535, got "${raw ?? ''}".` }
    }
    return { port }
  }
  return { port: null }
}

/**
 * The environment the Brain server starts with. Loopback and the chosen port are set AFTER the caller's
 * environment is spread, so a caller's `HOSTNAME` or `PORT` can never make the Brain listen on another interface.
 */
export function brainEnv(base: NodeJS.ProcessEnv, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(base)) if (!isWithheldFromBrain(name)) env[name] = value
  return { ...env, HOSTNAME: BRAIN_HOST, PORT: String(port) }
}

/**
 * The Brain reads a Log and shows it; it never writes one or acts on the forge. The Log ingest token, forge tokens and
 * provider API keys stay out of its environment. The read credential a repository's `logs.readHeaders` names is not
 * among them, so it still resolves.
 */
const WITHHELD_NAMES = new Set(['VINAYA_LOG_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN'])
function isWithheldFromBrain(name: string): boolean {
  return WITHHELD_NAMES.has(name) || /_API_KEY$/.test(name)
}

/**
 * A host name team mode serves: a lower-case DNS name of dot-separated labels (each 1 to 63 letters, digits or inner
 * hyphens), optionally followed by `:<port>`. The Brain server applies the same rule to its team launch context; the
 * CLI checks it too, so a malformed name is refused before anything starts.
 */
const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const HOST_NAME_PATTERN = new RegExp(`^(${HOST_LABEL}(?:\\.${HOST_LABEL})*)(?::(\\d{1,5}))?$`)

export function isWellFormedHostName(value: string): boolean {
  const match = HOST_NAME_PATTERN.exec(value)
  if (!match || (match[1]?.length ?? 0) > 253) return false
  const port = match[2]
  return port === undefined || (Number(port) >= 1 && Number(port) <= 65_535)
}

/**
 * The team-mode flags: `--serve`, and every `--host-name <name>` / `--host-name=<name>`, in order. `--serve` needs at
 * least one host name, a host name needs `--serve`, and each must be well formed; any fault is an error naming it.
 */
export function parseServeFlags(args: string[]): { serve: boolean; hostNames: string[] } | { error: string } {
  let serve = false
  const hostNames: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--serve') {
      serve = true
      continue
    }
    let raw: string | undefined
    if (arg === '--host-name') raw = args[++i]
    else if (arg.startsWith('--host-name=')) raw = arg.slice('--host-name='.length)
    else continue
    if (!raw) return { error: "--host-name needs the host name the team's proxy forwards to the Brain." }
    if (!isWellFormedHostName(raw)) {
      return { error: `--host-name "${raw}" is not a lower-case DNS name with an optional port.` }
    }
    if (!hostNames.includes(raw)) hostNames.push(raw)
  }
  if (serve && hostNames.length === 0) {
    return {
      error: "--serve needs at least one --host-name <name>: the host names the team's proxy forwards to the Brain."
    }
  }
  if (!serve && hostNames.length > 0) {
    return { error: '--host-name is only for team mode: add --serve to serve the Brain to a team.' }
  }
  return { serve, hostNames }
}

/** A fresh one-time launch secret: 256 random bits, base64url. */
export function createLaunchSecret(): string {
  return randomBytes(32).toString('base64url')
}

/** The address the launcher opens: the bootstrap route carrying the launch secret. */
export function bootstrapUrl(origin: string, secret: string): string {
  return `${origin}${BOOTSTRAP_ROUTE}?token=${secret}`
}

export type LaunchRepository = {
  root: string
  remote: { owner: string; repo: string }
  /** The remote's host, only when it is not github.com, so the Brain asks GitHub nothing about it. */
  host?: string
}

/** Every `--repo <path>` / `--repo=<path>`, in order. A flag with no value is an error. */
export function parseRepoFlags(args: string[]): { paths: string[] } | { error: string } {
  const paths: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    let raw: string | undefined
    if (arg === '--repo') raw = args[++i]
    else if (arg.startsWith('--repo=')) raw = arg.slice('--repo='.length)
    else continue
    if (!raw) return { error: '--repo needs the path of a local checkout.' }
    paths.push(raw)
  }
  return { paths }
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS
    }).trim()
  } catch {
    return null
  }
}

/** `owner/repo` from an `origin` URL, whatever the host or scheme; null when it does not name one. */
export function remoteIdentity(url: string): { owner: string; repo: string } | null {
  const m = url.trim().match(/[:/]([^/:\s]+)\/([^/\s]+?)(?:\.git)?\/?$/)
  return m?.[1] && m[2] ? { owner: m[1], repo: m[2] } : null
}

/** The host an `origin` URL names, in either form (`https://host/…`, `user@host:…`), without user or port. */
export function remoteHost(url: string): string {
  const text = url.trim()
  const m = text.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]*)/i) ?? text.match(/^(?:[^@/]*@)?([^/:]+):/)
  return (m?.[1] ?? '').toLowerCase()
}

/** The names GitHub itself answers git under. */
const GITHUB_HOSTS = ['github.com', 'www.github.com', 'ssh.github.com']

/**
 * The checkouts one launch observes, from local git only: each path (the current directory when no `--repo` is given)
 * becomes its canonical top-level folder, so a nested folder or a linked worktree resolves the same way anywhere, and
 * its `origin` URL becomes the owner/repo identity. Nothing asks the forge.
 */
export function resolveLaunchRepositories(
  cwd: string,
  paths: string[]
): { repositories: LaunchRepository[] } | { error: string } {
  const repositories: LaunchRepository[] = []
  for (const path of paths.length > 0 ? paths : ['.']) {
    const from = resolve(cwd, path)
    const top = git(from, ['rev-parse', '--show-toplevel'])
    if (!top) return { error: `${from} is not inside a git checkout.` }
    const root = realpathSync(top)
    if (repositories.some((r) => r.root === root)) continue
    const url = git(root, ['remote', 'get-url', 'origin'])
    if (!url) {
      return {
        error: `${root} has no "origin" remote, so the Brain cannot name it. Add one with: git remote add origin <url>`
      }
    }
    const remote = remoteIdentity(url)
    if (!remote) {
      return { error: `${root} has an "origin" remote (${url}) that does not name an owner and a repository.` }
    }
    const twin = repositories.find((r) => r.remote.owner === remote.owner && r.remote.repo === remote.repo)
    if (twin) {
      return {
        error: `${root} and ${twin.root} are both checkouts of ${remote.owner}/${remote.repo}. Launch one checkout of each repository.`
      }
    }
    const host = remoteHost(url)
    repositories.push({ root, remote, ...(GITHUB_HOSTS.includes(host) ? {} : { host: host || 'unknown' }) })
  }
  return { repositories }
}

export type SpawnPlan = {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  /** Runs once before `command`, to bundle a checkout's host for Node. */
  prepare?: { command: string; args: string[] }
}

/**
 * How each shape starts: the same Brain host (`apps/vinaya-brain/src/server`), which reads `HOSTNAME` and `PORT` from
 * its environment, never the app's `dev` script (it fixes host and port and would never let the fallback port apply),
 * and its launch context from standard input (`--context-stdin`). Both shapes run the host bundled for Node: the
 * installed package from its shipped folder, a checkout from a bundle made just before it starts, in development mode.
 */
export function planLaunch(
  target: Exclude<BrainTarget, { kind: 'missing' }>,
  cwd: string,
  port: number,
  base: NodeJS.ProcessEnv
): SpawnPlan {
  const env = brainEnv(base, port)
  if (target.kind === 'checkout') {
    return {
      command: 'node',
      args: [CHECKOUT_HOST_RELPATH, '--dir', target.appDir, '--dev', '--context-stdin'],
      cwd: target.appDir,
      env,
      prepare: {
        command: 'bun',
        args: brainBuildArgs(join('src', 'server', 'entry.ts'), CHECKOUT_HOST_RELPATH, ['next', 'ws'])
      }
    }
  }
  return {
    command: 'node',
    args: [join(target.serverDir, BRAIN_ENTRY_FILENAME), '--dir', target.serverDir, '--context-stdin'],
    cwd,
    env
  }
}

/** Opens `url` in the user's browser with the platform's own opener; resolves false when it cannot. */
export function openInBrowser(url: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const [command, args] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', url]]
        : ['xdg-open', [url]]
  return new Promise((resolve) => {
    try {
      const child = spawn(command as string, args as string[], { stdio: 'ignore', detached: true })
      child.once('error', () => resolve(false))
      child.once('exit', (code) => resolve(code === 0))
      child.unref()
    } catch {
      resolve(false)
    }
  })
}

export type BrainDeps = {
  moduleUrl?: string
  env?: NodeJS.ProcessEnv
  ports?: { primary: number; fallback: number }
  free?: (port: number) => Promise<boolean>
  answers?: (port: number) => Promise<boolean>
  openBrowser?: (url: string) => Promise<boolean>
  waitMs?: number
  /** A test seam for the launch secret. */
  secret?: string
  /** A test seam for the repository resolution. */
  repositories?: (cwd: string, paths: string[]) => { repositories: LaunchRepository[] } | { error: string }
  log?: (line: string) => void
  error?: (line: string) => void
}

export type BrainLaunch = { port: number; url: string; child: ChildProcess; exited: Promise<number> }

/**
 * Starts the Brain and returns once it answers on its port and the browser has been asked to open. Resolves to an exit
 * code instead when the Brain could not be started.
 *
 * With `--serve`, the Brain runs in team mode instead: on the loopback address behind the team's own proxy, answering only
 * the `--host-name` values, on port 3008 or exactly `--port` and never a fallback, since the proxy points at one fixed
 * port. It runs only from an installed package's production bundle, makes no secret, opens no browser and prints no
 * link: it prints one line naming the address it listens on and the host names it serves.
 */
export async function launchBrain(
  cwd: string,
  args: string[],
  deps: BrainDeps = {}
): Promise<BrainLaunch | { exitCode: number }> {
  const log = deps.log ?? ((line: string) => console.log(line))
  const error = deps.error ?? ((line: string) => console.error(line))

  const team = parseServeFlags(args)
  if ('error' in team) {
    error(team.error)
    return { exitCode: 2 }
  }

  const target = resolveBrainTarget(cwd, deps.moduleUrl)
  if (target.kind === 'missing') {
    error(
      'This package is missing the Brain: no Brain app in this checkout and no shipped Brain in this install. ' +
        'Reinstall `@attalabs/vinaya`, or run this from a checkout of the vinaya repository.'
    )
    return { exitCode: 1 }
  }
  if (team.serve && target.kind !== 'shipped') {
    // A checkout runs the Brain in development mode, which serves source maps and the development reload to whoever reaches it.
    error(
      'Team mode runs only from an installed package: a checkout runs the Brain in development mode, which must not be ' +
        'served to a team. Install `@attalabs/vinaya` and run `vinaya brain --serve` from it.'
    )
    return { exitCode: 2 }
  }

  const flag = parsePortFlag(args)
  if ('error' in flag) {
    error(flag.error)
    return { exitCode: 2 }
  }
  const repoFlags = parseRepoFlags(args)
  if ('error' in repoFlags) {
    error(repoFlags.error)
    return { exitCode: 2 }
  }
  const selected = (deps.repositories ?? resolveLaunchRepositories)(cwd, repoFlags.paths)
  if ('error' in selected) {
    error(selected.error)
    return { exitCode: 2 }
  }
  const ports = deps.ports ?? { primary: PRIMARY_PORT, fallback: FALLBACK_PORT }
  let port: number
  if (team.serve) {
    // Team mode takes one fixed port, the primary or the explicit one, refused when taken and never moved to the fallback.
    port = flag.port ?? ports.primary
    if (!(await (deps.free ?? isPortFree)(port))) {
      error(
        `Port ${port} is taken. Team mode listens on one fixed port for the team's proxy: free it, or pick another with --port.`
      )
      return { exitCode: 1 }
    }
  } else {
    const choice = await choosePort(flag.port, deps.free, deps.ports)
    if (!choice.ok) {
      error(choice.message)
      return { exitCode: 1 }
    }
    port = choice.port
  }
  if (!team.serve && flag.port === null && port !== ports.primary) {
    log(`[brain] port ${ports.primary} is taken — using ${port}`)
  }

  const plan = planLaunch(target, cwd, port, deps.env ?? process.env)
  for (const step of plan.prepare ? [plan.prepare] : []) {
    const prepared = spawnSync(step.command, step.args, {
      cwd: plan.cwd,
      env: plan.env,
      stdio: 'inherit'
    })
    if (prepared.status !== 0) {
      error('The Brain could not be bundled for this checkout.')
      return { exitCode: 1 }
    }
  }
  // Team mode has no secret: the team's proxy holds the login, and the Brain answers only the host names it is given.
  const secret = team.serve ? null : (deps.secret ?? createLaunchSecret())
  const context =
    secret === null
      ? { mode: 'team', hostNames: team.hostNames, repositories: selected.repositories }
      : { secret, repositories: selected.repositories }
  const child = spawn(plan.command, plan.args, { cwd: plan.cwd, env: plan.env, stdio: ['pipe', 'inherit', 'inherit'] })
  // The launch context travels over the child's standard input only: not an argument, an environment variable or a URL.
  child.stdin?.on('error', () => {})
  child.stdin?.end(JSON.stringify(context))
  let exitedEarly = false
  const exited = new Promise<number>((resolve) => {
    child.once('error', (e) => {
      error(`Could not start the Brain: ${e.message}`)
      exitedEarly = true
      resolve(1)
    })
    child.once('exit', (code) => {
      exitedEarly = true
      resolve(code ?? 0)
    })
  })

  const probe = deps.answers ?? answers
  const deadline = Date.now() + (deps.waitMs ?? WAIT_FOR_PORT_MS)
  while (!(await probe(port))) {
    if (exitedEarly) return { exitCode: await exited }
    if (Date.now() > deadline) {
      child.kill()
      error(`The Brain did not answer on port ${port} in time.`)
      return { exitCode: 1 }
    }
    await new Promise((r) => setTimeout(r, POLL_MS))
  }

  const url = `http://${BRAIN_HOST}:${port}`
  if (secret === null) {
    log(
      `The Brain team mode is listening on ${BRAIN_HOST}:${port}, serving ${team.hostNames.join(', ')} behind the team's proxy.`
    )
    return { port, url, child, exited }
  }
  const link = bootstrapUrl(url, secret)
  let opened = false
  try {
    opened = await (deps.openBrowser ?? openInBrowser)(link)
  } catch {
    opened = false
  }
  // A browser that cannot be opened never fails the launch; the address is printed once instead.
  if (!opened) log(`The Brain is running. Open ${link} in your browser. The link works once.`)
  return { port, url, child, exited }
}

/** Runs the `brain` command: launches the Brain and resolves with its exit code once it stops. */
export async function runBrain(cwd: string, args: string[], deps: BrainDeps = {}): Promise<number> {
  const launch = await launchBrain(cwd, args, deps)
  if ('exitCode' in launch) return launch.exitCode
  const stop = () => launch.child.kill()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    return await launch.exited
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

const SERVICE_NAME = 'vinaya-brain'
const LAUNCHD_LABEL = 'com.attalabs.vinaya-brain'
const ENV_FILENAME = 'brain-service.env'

/**
 * The names a service installed under the app's old name carries. Only `install` and `remove` read them, to stop and
 * delete that service: left running, it would hold the port the new one needs.
 */
const OLD_SERVICE_NAME = 'vinaya-studio'
const OLD_LAUNCHD_LABEL = 'com.attalabs.vinaya-studio'
const OLD_ENV_FILENAME = 'studio-service.env'

export type ServiceDeps = {
  platform?: NodeJS.Platform
  home?: string
  env?: NodeJS.ProcessEnv
  user?: string
  uid?: number
  moduleUrl?: string
  /** The version to pin; read from the installed package when absent. */
  version?: string
  /** Finds an executable by name; a test hands in a fixed path. */
  findNpx?: (name: string, path: string | undefined) => string | null
  /** Runs `systemctl` or `launchctl`; a test hands in a recorder. */
  run?: (command: string, args: string[]) => { status: number | null; stderr?: string }
  repositories?: (cwd: string, paths: string[]) => { repositories: LaunchRepository[] } | { error: string }
  log?: (line: string) => void
  error?: (line: string) => void
}

type ServiceNames = { service: string; label: string; envFilename: string }
const NAMES: ServiceNames = { service: SERVICE_NAME, label: LAUNCHD_LABEL, envFilename: ENV_FILENAME }
const OLD_NAMES: ServiceNames = { service: OLD_SERVICE_NAME, label: OLD_LAUNCHD_LABEL, envFilename: OLD_ENV_FILENAME }

type ServicePaths = { envFile: string; unitFile: string; logFile: string }

function servicePaths(
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  names: ServiceNames = NAMES
): ServicePaths {
  const config = env.XDG_CONFIG_HOME?.startsWith('/') ? env.XDG_CONFIG_HOME : join(home, '.config')
  return {
    envFile: join(config, 'vinaya', names.envFilename),
    unitFile:
      platform === 'darwin'
        ? join(home, 'Library', 'LaunchAgents', `${names.label}.plist`)
        : join(config, 'systemd', 'user', `${names.service}.service`),
    logFile: join(home, 'Library', 'Logs', `${names.service}.log`)
  }
}

/**
 * Stops and deletes a service installed under the old name, when its unit or agent file exists. Returns why it could
 * not be stopped, leaving its file in place, or null when nothing of it is left running.
 */
function retireOldService(
  unitFile: string,
  platform: NodeJS.Platform,
  domain: string,
  run: NonNullable<ServiceDeps['run']>,
  log: (line: string) => void
): string | null {
  if (!existsSync(unitFile)) return null
  if (platform === 'linux') {
    const r = run('systemctl', ['--user', 'disable', '--now', `${OLD_SERVICE_NAME}.service`])
    if (r.status !== 0) {
      return `systemctl --user disable --now ${OLD_SERVICE_NAME}.service failed${r.stderr ? `: ${r.stderr.trim()}` : '.'}`
    }
    rmSync(unitFile, { force: true })
    run('systemctl', ['--user', 'daemon-reload'])
  } else {
    const agent = `${domain}/${OLD_LAUNCHD_LABEL}`
    const r = run('launchctl', ['bootout', agent])
    // `bootout` also fails for an agent that is not loaded; only one launchd still knows is one that would not stop.
    if (r.status !== 0 && run('launchctl', ['print', agent]).status === 0) {
      return `launchctl bootout ${agent} failed${r.stderr ? `: ${r.stderr.trim()}` : '.'}`
    }
    rmSync(unitFile, { force: true })
  }
  log(`Removed the service installed under the old name: ${unitFile}`)
  return null
}

/** Moves the old environment file to its new name, unread, unless a file of the new name already exists. */
function carryEnvFile(from: string, to: string, log: (line: string) => void): void {
  if (!existsSync(from)) return
  if (existsSync(to)) {
    log(`${to} already exists and is kept; ${from} is left in place and no longer read.`)
    return
  }
  renameSync(from, to)
  chmodSync(to, 0o600)
  log(`Renamed ${from} to ${to}.`)
}

/** One word of a systemd command line: double-quoted, with backslash, quote, `%` and `$` escaped. */
function systemdWord(word: string): string {
  const escaped = word
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/%/g, '%%')
    .replace(/\$/g, () => '$$')
  return `"${escaped}"`
}

function xmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The unit's text. It holds no credential: the environment file is read when the unit starts. */
export function renderSystemdUnit(p: {
  command: string[]
  cwd: string
  envFile: string
  path: string | undefined
}): string {
  return [
    '[Unit]',
    'Description=Vinaya Brain in team mode',
    'After=network-online.target',
    '',
    '[Service]',
    `WorkingDirectory=${p.cwd.replace(/%/g, '%%')}`,
    `EnvironmentFile=${p.envFile.replace(/%/g, '%%')}`,
    ...(p.path ? [`Environment=${systemdWord(`PATH=${p.path}`)}`] : []),
    `ExecStart=${p.command.map(systemdWord).join(' ')}`,
    'Restart=on-failure',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ].join('\n')
}

/**
 * The launchd agent's text. Its program is `/bin/sh`, which reads the environment file into its own environment and
 * then runs the command, so the agent holds no value.
 */
export function renderLaunchdAgent(p: {
  command: string[]
  cwd: string
  envFile: string
  logFile: string
  path: string | undefined
}): string {
  const script = 'set -a; . "$1"; set +a; shift; exec "$@"'
  const program = ['/bin/sh', '-c', script, SERVICE_NAME, p.envFile, ...p.command]
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${LAUNCHD_LABEL}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...program.map((word) => `    <string>${xmlText(word)}</string>`),
    '  </array>',
    `  <key>WorkingDirectory</key><string>${xmlText(p.cwd)}</string>`,
    ...(p.path
      ? [`  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xmlText(p.path)}</string></dict>`]
      : []),
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    `  <key>StandardOutPath</key><string>${xmlText(p.logFile)}</string>`,
    `  <key>StandardErrorPath</key><string>${xmlText(p.logFile)}</string>`,
    '</dict>',
    '</plist>',
    ''
  ].join('\n')
}

/** The variable names every `${NAME}` in the repositories' `logs.readHeaders` refers to. */
function readHeaderVariables(roots: string[]): string[] {
  const names = new Set<string>()
  for (const root of roots) {
    try {
      const config = JSON.parse(readFileSync(join(root, 'vinaya.config.json'), 'utf-8')) as {
        logs?: { readHeaders?: Record<string, unknown> }
      }
      for (const value of Object.values(config.logs?.readHeaders ?? {})) {
        if (typeof value !== 'string') continue
        for (const m of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(m[1] as string)
      }
    } catch {
      // no readable configuration: nothing to name
    }
  }
  return [...names]
}

/** The absolute path of the first `name` found along `path`, or null. */
function findOnPath(name: string, path: string | undefined): string | null {
  for (const dir of (path ?? '').split(':')) {
    if (!dir.startsWith('/')) continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) return candidate
  }
  return null
}

const SERVICE_VALUE_FLAGS = ['--host-name', '--port', '--repo']

/**
 * `vinaya brain install|remove`. Every refusal exits 2 before anything is written. The unit pins the exact
 * version of the package running this command, so a restart never upgrades by surprise.
 */
export function runBrainService(cwd: string, args: string[], deps: ServiceDeps = {}): number {
  const log = deps.log ?? ((line: string) => console.log(line))
  const error = deps.error ?? ((line: string) => console.error(line))
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  const run =
    deps.run ??
    ((command: string, runArgs: string[]) => {
      const r = spawnSync(command, runArgs, { encoding: 'utf-8' })
      return { status: r.status, stderr: r.stderr }
    })
  const [action, ...rest] = args
  if (action !== 'install' && action !== 'remove') {
    error('Usage: vinaya brain install --host-name <name> [--port <n>] [--repo <path>]... | remove')
    return 2
  }
  if (platform !== 'linux' && platform !== 'darwin') {
    error(`brain install and remove run on Linux (systemd) and macOS (launchd), not ${platform}.`)
    return 2
  }
  const paths = servicePaths(deps.home ?? homedir(), env, platform)
  const domain = `gui/${deps.uid ?? process.getuid?.() ?? 0}`
  const old = servicePaths(deps.home ?? homedir(), env, platform, OLD_NAMES)

  if (action === 'remove') {
    if (rest.length > 0) {
      error('brain remove takes no arguments.')
      return 2
    }
    if (platform === 'linux') {
      run('systemctl', ['--user', 'disable', '--now', `${SERVICE_NAME}.service`])
      rmSync(paths.unitFile, { force: true })
      run('systemctl', ['--user', 'daemon-reload'])
    } else {
      run('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`])
      rmSync(paths.unitFile, { force: true })
    }
    const stuck = retireOldService(old.unitFile, platform, domain, run, log)
    if (stuck) {
      error(stuck)
      return 1
    }
    const kept = [paths.envFile, old.envFile].filter((file) => existsSync(file))
    log(`Removed the Brain service. ${kept.length > 0 ? `${kept.join(' and ')} left in place.` : ''}`.trim())
    return 0
  }

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string
    if (SERVICE_VALUE_FLAGS.includes(arg)) i++
    else if (!SERVICE_VALUE_FLAGS.some((flag) => arg.startsWith(`${flag}=`))) {
      error(`brain install does not take "${arg}".`)
      return 2
    }
  }
  const team = parseServeFlags(['--serve', ...rest])
  if ('error' in team) {
    error(team.error)
    return 2
  }
  const flag = parsePortFlag(rest)
  if ('error' in flag) {
    error(flag.error)
    return 2
  }
  const repoFlags = parseRepoFlags(rest)
  if ('error' in repoFlags) {
    error(repoFlags.error)
    return 2
  }
  const selected = (deps.repositories ?? resolveLaunchRepositories)(cwd, repoFlags.paths)
  if ('error' in selected) {
    error(selected.error)
    return 2
  }
  const target = resolveBrainTarget(cwd, deps.moduleUrl)
  if (target.kind !== 'shipped') {
    error(
      'brain installs only from an installed `@attalabs/vinaya`: a checkout has no published version to pin. ' +
        'Install the package on the server and run it from there.'
    )
    return 2
  }
  let version = deps.version
  if (!version) {
    try {
      const manifest = join(dirname(target.bundleRoot), 'package.json')
      version = (JSON.parse(readFileSync(manifest, 'utf-8')) as { version?: string }).version
    } catch {
      version = undefined
    }
  }
  if (!version) {
    error('brain install could not read the version of this package, so it cannot pin one.')
    return 2
  }

  // systemd resolves a bare command only in its own system folders, never through the unit's PATH, so the unit names
  // the absolute path of the `npx` that is on this command's PATH.
  const npx = (deps.findNpx ?? findOnPath)('npx', env.PATH)
  if (!npx) {
    error('brain install could not find `npx` on PATH: install Node.js for this user first, then run it again.')
    return 2
  }
  const command = [
    npx,
    '--yes',
    `@attalabs/vinaya@${version}`,
    'brain',
    '--serve',
    ...team.hostNames.flatMap((name) => ['--host-name', name]),
    ...(flag.port === null ? [] : ['--port', String(flag.port)]),
    ...repoFlags.paths.flatMap((path) => ['--repo', resolve(cwd, path)])
  ]
  // Everything is checked; only now is an old service touched. It must be gone before the new one starts.
  const stuck = retireOldService(old.unitFile, platform, domain, run, log)
  if (stuck) {
    error(`${stuck} The new service was not installed.`)
    return 1
  }
  mkdirSync(dirname(paths.envFile), { recursive: true, mode: 0o700 })
  carryEnvFile(old.envFile, paths.envFile, log)
  if (!existsSync(paths.envFile)) {
    writeFileSync(paths.envFile, '', { mode: 0o600 })
    chmodSync(paths.envFile, 0o600)
  }
  mkdirSync(dirname(paths.unitFile), { recursive: true })
  const failed = (what: string, r: { status: number | null; stderr?: string }): number => {
    error(`${what} failed${r.stderr ? `: ${r.stderr.trim()}` : '.'}`)
    return 1
  }
  if (platform === 'linux') {
    writeFileSync(paths.unitFile, renderSystemdUnit({ command, cwd, envFile: paths.envFile, path: env.PATH }))
    for (const step of [
      ['--user', 'daemon-reload'],
      ['--user', 'enable', `${SERVICE_NAME}.service`],
      // `restart` starts a stopped unit and moves a running one onto the command just written.
      ['--user', 'restart', `${SERVICE_NAME}.service`]
    ]) {
      const r = run('systemctl', step)
      if (r.status !== 0) return failed(`systemctl ${step.join(' ')}`, r)
    }
  } else {
    mkdirSync(dirname(paths.logFile), { recursive: true })
    writeFileSync(
      paths.unitFile,
      renderLaunchdAgent({ command, cwd, envFile: paths.envFile, logFile: paths.logFile, path: env.PATH })
    )
    run('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`])
    const r = run('launchctl', ['bootstrap', domain, paths.unitFile])
    if (r.status !== 0) return failed('launchctl bootstrap', r)
  }

  log(`Brain service installed: ${paths.unitFile}`)
  log(
    `Put the read credential in ${paths.envFile} as NAME=value lines; this command never writes a value there. ` +
      'Keep each value plain (letters, digits and - _ . : / + =, no spaces, quotes, $ or backticks): systemd and the macOS agent read the file by different rules.'
  )
  const names = readHeaderVariables(selected.repositories.map((r) => r.root))
  log(
    names.length > 0
      ? `The repository's logs.readHeaders needs these variables in that file: ${names.join(', ')}`
      : "No variable names found: the repository's logs.readHeaders names the variables that file needs."
  )
  if (platform === 'linux') {
    log('To start it at boot without a login, run once:')
    log(`  sudo loginctl enable-linger ${deps.user ?? userInfo().username}`)
  }
  return 0
}

const BRAIN_USAGE = [
  'vinaya brain — open Vinaya Brain, or keep it running on a server',
  '',
  'USAGE',
  '  vinaya brain [--port <n>] [--repo <path>]...',
  '  vinaya brain --serve --host-name <name>... [--port <n>] [--repo <path>]...',
  '  vinaya brain install --host-name <name>... [--port <n>] [--repo <path>]...',
  '  vinaya brain remove'
].join('\n')

export async function brainCommand(args: string[]): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${BRAIN_USAGE}\n`)
    return
  }
  if (args[0] === 'install' || args[0] === 'remove') {
    process.exitCode = runBrainService(process.cwd(), args)
    return
  }
  process.exitCode = await runBrain(process.cwd(), args)
}
