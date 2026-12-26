/**
 * Some of the code host's own Linux runners answer the API name with a loopback address, where a proxy of the code
 * host listens on the runner. The sandboxes refuse a name that resolves to loopback, so on such a runner every forge
 * read of the sandbox suite fails. This step, run before the suite, points the runner back at its usual resolver (the
 * stub file of systemd-resolved) when the answer holds a loopback address, and only then. No sandbox setting changes.
 * Its notices say how often it was needed; once they stop appearing it can be removed.
 */
import { spawnSync } from 'node:child_process'
import { BlockList, isIP } from 'node:net'

const API_HOST = 'api.github.com'
const STUB_RESOLV = '/run/systemd/resolve/stub-resolv.conf'
const LOOKUP_LIMIT_MS = 10_000
const REPAIR_LIMIT_MS = 30_000
const LOOKS = 3
const PAUSE_MS = 5_000

export type ResolverDeps = {
  run: (command: string, args: string[], limitMs: number) => { status: number | null; stdout: string }
  pause: (ms: number) => void
  print: (line: string) => void
}

const loopback = new BlockList()
loopback.addSubnet('127.0.0.0', 8, 'ipv4')
loopback.addAddress('::1', 'ipv6')
loopback.addSubnet('::ffff:127.0.0.0', 104, 'ipv6')

export function isLoopback(address: string): boolean {
  const family = isIP(address)
  return family !== 0 && loopback.check(address, family === 6 ? 'ipv6' : 'ipv4')
}

/** Every address of one lookup, in a new process so no answer comes from memory. A failed or late one is no answer. */
function lookup(run: ResolverDeps['run']): string[] {
  const { status, stdout } = run('getent', ['ahosts', API_HOST], LOOKUP_LIMIT_MS)
  if (status !== 0) return []
  const addresses = stdout.split('\n').map((line) => line.trim().split(/\s+/)[0] ?? '')
  return [...new Set(addresses.filter((address) => isIP(address) !== 0))]
}

const named = (addresses: string[]): string => (addresses.length > 0 ? addresses.join(', ') : 'no address')

/** The exit code of the step: 1 only when a repair was needed and did not give a usable answer. */
export function repairRunnerResolver({ run, pause, print }: ResolverDeps): number {
  const before = lookup(run)
  if (!before.some(isLoopback)) {
    print(`${API_HOST} answers ${named(before)}; the runner's resolver settings stay as they are.`)
    return 0
  }

  run('sudo', ['ln', '-sfn', STUB_RESOLV, '/etc/resolv.conf'], REPAIR_LIMIT_MS)
  // Only drops remembered answers: the looks below judge the result whether or not it worked.
  run('sudo', ['resolvectl', 'flush-caches'], REPAIR_LIMIT_MS)

  let after: string[] = []
  for (let look = 1; look <= LOOKS; look++) {
    if (look > 1) pause(PAUSE_MS)
    after = lookup(run)
    if (after.length > 0 && !after.some(isLoopback)) {
      print(
        `::notice::${API_HOST} answered ${named(before)} on this runner, a loopback address among them; ` +
          `the runner now uses its usual resolver and answers ${named(after)}.`
      )
      return 0
    }
  }

  print(
    `::error::The runner is the cause, not the change under test: ${API_HOST} answered ${named(before)} and, ` +
      `after ${LOOKS} looks with the usual resolver, still answers ${named(after)}.`
  )
  return 1
}

if (import.meta.main) {
  process.exitCode = repairRunnerResolver({
    run: (command, args, limitMs) => {
      const result = spawnSync(command, args, {
        encoding: 'utf8',
        timeout: limitMs,
        killSignal: 'SIGKILL',
        stdio: ['ignore', 'pipe', 'inherit']
      })
      return { status: result.status, stdout: result.stdout ?? '' }
    },
    pause: (ms) => Bun.sleepSync(ms),
    print: (line) => console.log(line)
  })
}
