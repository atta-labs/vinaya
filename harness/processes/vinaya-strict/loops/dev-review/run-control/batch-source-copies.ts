/**
 * The private source copies a batch runs from, and how a batch moves between them: the first process is the only one
 * that waits. A process that finds newer loop source writes a small hand-over request beside its own copy and ends
 * with the reserved code; the first process checks the request, removes the ended process's copy and starts the next.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { BATCH_EXIT } from './batch-controller'

/** Every batch source copy is a folder of the temporary folder with this name prefix. */
export const BATCH_COPY_PREFIX = 'vinaya-batch-source-'

/** The exit code of a process that handed the batch over: no batch outcome uses it, and it never reaches a caller. */
export const BATCH_HANDOVER_EXIT = 75

/** The environment key that tells a replacement which process waits for it and where its hand-over request goes. */
export const BATCH_SUPERVISOR_ENV = 'VINAYA_BATCH_SUPERVISOR'

const HANDOVER_REQUEST_FILE = 'handover.json'
const COPY_NAME = new RegExp(`^${BATCH_COPY_PREFIX}[A-Za-z0-9]+$`)
const REQUEST_MAX_BYTES = 16_384
const LEFTOVER_AGE_MS = 60 * 60 * 1000

/** A prepared source copy: its folder in the temporary folder, the checkout inside it, and the revision it holds. */
export type BatchCopy = { folder: string; checkout: string; revision: string }

export type HandoverRequest = BatchCopy & {
  /** The process that ends and passes the batch on. */
  pid: number
}

/** Where the process running from the copy in `folder` writes its hand-over request: beside the copy. */
export function handoverRequestPath(folder: string): string {
  return join(folder, HANDOVER_REQUEST_FILE)
}

/** The announcement a waiting process passes to the process it starts. */
export function supervisorAnnouncement(pid: number, requestPath: string): string {
  return `${pid}:${requestPath}`
}

/** Reads the announcement once and removes it from the environment. */
export function takeSupervisor(env: NodeJS.ProcessEnv = process.env): { pid: number; requestPath: string } | null {
  const raw = env[BATCH_SUPERVISOR_ENV]
  delete env[BATCH_SUPERVISOR_ENV]
  if (!raw) return null
  const split = raw.indexOf(':')
  if (split < 1) return null
  const pid = Number(raw.slice(0, split))
  const requestPath = raw.slice(split + 1)
  if (!Number.isInteger(pid) || pid <= 0 || !isAbsolute(requestPath)) return null
  return { pid, requestPath }
}

/** Publishes the request in one rename, so the waiting process never reads half of it. */
export function writeHandoverRequest(path: string, request: HandoverRequest): void {
  const temporary = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(request)}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** The next copy a request names, or null when it is not a request of the process that ended or names no batch copy. */
export function readHandoverRequest(
  path: string,
  endedPid: number | undefined,
  tmp: string = tmpdir()
): BatchCopy | null {
  if (endedPid === undefined) return null
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    let text: string
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > REQUEST_MAX_BYTES) return null
      text = readFileSync(fd, 'utf8')
    } finally {
      closeSync(fd)
    }
    const found = JSON.parse(text) as Partial<HandoverRequest> | null
    if (!found || found.pid !== endedPid) return null
    const { folder, checkout, revision } = found
    if (typeof folder !== 'string' || typeof checkout !== 'string' || typeof revision !== 'string') return null
    if (!revision || !isAbsolute(folder) || !isAbsolute(checkout)) return null
    if (!COPY_NAME.test(basename(folder))) return null
    if (realpathSync(dirname(folder)) !== realpathSync(tmp)) return null
    if (!lstatSync(folder).isDirectory()) return null
    if (!resolve(checkout).startsWith(`${resolve(folder)}${sep}`)) return null
    return { folder, checkout, revision }
  } catch {
    return null
  }
}

/** The folder a request names when it is a batch source copy directly in the temporary folder, whoever wrote it. */
export function namedBatchCopyFolder(path: string, tmp: string = tmpdir()): string | null {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    let text: string
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > REQUEST_MAX_BYTES) return null
      text = readFileSync(fd, 'utf8')
    } finally {
      closeSync(fd)
    }
    const folder = (JSON.parse(text) as { folder?: unknown } | null)?.folder
    if (typeof folder !== 'string' || !isAbsolute(folder) || !COPY_NAME.test(basename(folder))) return null
    if (realpathSync(dirname(folder)) !== realpathSync(tmp)) return null
    return lstatSync(folder).isDirectory() ? folder : null
  } catch {
    return null
  }
}

/** A batch start that is not a move onto new source removes leftover copies; a failure never ends the start. */
export function removeLeftoversUnlessMoved(moved: boolean, remove: () => unknown = removeLeftoverBatchCopies): void {
  if (moved) return
  try {
    remove()
  } catch {
    // Looking for leftovers is independent of running the batch.
  }
}

export type SuperviseDeps = {
  spawnProcess: (argv: string[], env: NodeJS.ProcessEnv) => ChildProcess
  tmp: string
  removeCopy: (folder: string) => void
  log: (line: string) => void
}

const defaultSuperviseDeps: SuperviseDeps = {
  spawnProcess: (argv, env) => spawn(process.execPath, argv, { stdio: 'inherit', env }),
  get tmp() {
    return tmpdir()
  },
  removeCopy: (folder) => {
    try {
      rmSync(folder, { recursive: true, force: true })
    } catch (error) {
      console.error(`could not remove ${folder}: ${error instanceof Error ? error.message : String(error)}`)
    }
  },
  log: (line) => console.error(line)
}

/**
 * Run the batch from `first` and from every copy a process hands it over to, one process at a time, and return the
 * last process's exit code. The signal handlers are registered once for the whole wait. The copy of a process that
 * ended is removed before the next one starts; a signal seen after that, and before the next start, ends the batch.
 */
export async function superviseBatchProcesses(
  first: BatchCopy,
  commandFor: (copy: BatchCopy) => { argv: string[]; env: NodeJS.ProcessEnv },
  overrides: Partial<SuperviseDeps> = {}
): Promise<number> {
  const deps = { ...defaultSuperviseDeps, ...overrides }
  let child: ChildProcess | null = null
  let signalled = false
  const forward = (signal: NodeJS.Signals) => () => {
    signalled = true
    child?.kill(signal)
  }
  const onInt = forward('SIGINT')
  const onTerm = forward('SIGTERM')
  process.on('SIGINT', onInt)
  process.on('SIGTERM', onTerm)
  let copy = first
  try {
    while (true) {
      const command = commandFor(copy)
      const requestPath = handoverRequestPath(copy.folder)
      const env = { ...command.env, [BATCH_SUPERVISOR_ENV]: supervisorAnnouncement(process.pid, requestPath) }
      const started = deps.spawnProcess(command.argv, env)
      child = started
      const code = await new Promise<number | null>((done) => {
        let settled = false
        const end = (value: number | null) => {
          if (settled) return
          settled = true
          done(value)
        }
        started.once('error', () => end(null))
        started.once('exit', (value) => end(value))
      })
      child = null
      const request = code === BATCH_HANDOVER_EXIT ? readHandoverRequest(requestPath, started.pid, deps.tmp) : null
      // A request that is refused may still name a copy the ended process prepared: it is removed with its own.
      const unaccepted = code === BATCH_HANDOVER_EXIT && !request ? namedBatchCopyFolder(requestPath, deps.tmp) : null
      deps.removeCopy(copy.folder)
      if (unaccepted && unaccepted !== copy.folder) deps.removeCopy(unaccepted)
      if (code !== BATCH_HANDOVER_EXIT) return code ?? (signalled ? BATCH_EXIT.cancelled : BATCH_EXIT.failed)
      if (!request) {
        deps.log('a batch process ended with the hand-over code and no valid request; the batch ends as failed')
        return BATCH_EXIT.failed
      }
      // The removal was synchronous: give a signal that arrived meanwhile a turn of the event loop.
      await new Promise((resolveTurn) => setImmediate(resolveTurn))
      if (signalled) {
        deps.removeCopy(request.folder)
        return BATCH_EXIT.cancelled
      }
      copy = request
    }
  } finally {
    process.off('SIGINT', onInt)
    process.off('SIGTERM', onTerm)
  }
}

export type LeftoverDeps = {
  tmp: string
  now: () => number
  /** The full command line of every running process, or null when the processes cannot be read. */
  commands: () => string[] | null
  remove: (folder: string) => void
  log: (line: string) => void
  uid: number | undefined
}

function runningCommands(): string[] | null {
  try {
    const out = execFileSync('ps', ['-axww', '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024
    })
    const lines = out.split('\n').filter((line) => line.trim().length > 0)
    return lines.length > 0 ? lines : null
  } catch {
    return null
  }
}

/**
 * Remove each batch source copy of the temporary folder that no running process names in its command line and that is
 * more than an hour old: the age protects a copy another batch is still installing. A symbolic link, a folder of
 * another user and any other name stay. A copy that cannot be removed is one line and never ends the start.
 */
export function removeLeftoverBatchCopies(overrides: Partial<LeftoverDeps> = {}): string[] {
  const deps: LeftoverDeps = {
    tmp: tmpdir(),
    now: () => Date.now(),
    commands: runningCommands,
    remove: (folder) => rmSync(folder, { recursive: true, force: true }),
    log: (line) => console.error(line),
    uid: process.getuid?.(),
    ...overrides
  }
  const removed: string[] = []
  try {
    const commands = deps.commands()
    if (!commands) return removed
    for (const name of readdirSync(deps.tmp)) {
      if (!COPY_NAME.test(name)) continue
      const folder = join(deps.tmp, name)
      try {
        const stat = lstatSync(folder)
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue
        if (deps.uid !== undefined && stat.uid !== deps.uid) continue
        if (deps.now() - stat.mtimeMs <= LEFTOVER_AGE_MS) continue
        if (commands.some((command) => command.includes(name))) continue
        deps.remove(folder)
        removed.push(folder)
      } catch (error) {
        deps.log(
          `could not remove the leftover batch source copy ${folder}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  } catch (error) {
    deps.log(
      `could not look for leftover batch source copies: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  return removed
}
