import { execFileSync } from 'node:child_process'

/** How much later than a record a process may start and still be the process that wrote it: five minutes. */
export const PROCESS_START_MARGIN_MS = 5 * 60 * 1000

/** Runs `ps` with the given arguments and environment and returns what it printed; a failure throws. */
export type RunPs = (args: string[], env: NodeJS.ProcessEnv) => string

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const defaultRunPs: RunPs = (args, env) =>
  execFileSync('ps', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })

/**
 * The time a process started, read from `ps` with a fixed time zone and locale so the answer is the same whatever
 * zone the machine is in now: `ps` prints local time, and the text is parsed as UTC. Absent when the process is gone
 * or the answer cannot be read.
 */
export function readProcessStart(pid: number, runPs: RunPs = defaultRunPs): Date | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  let out: string
  try {
    out = runPs(['-p', String(pid), '-o', 'lstart='], { ...process.env, TZ: 'UTC', LC_ALL: 'C', LANG: 'C' })
  } catch {
    return null
  }
  // `Mon Dec 22 10:00:00 2026`, with a space-padded day on some systems.
  const match = /^\s*[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(out.trim())
  if (!match) return null
  const month = MONTHS.indexOf(match[1] as string)
  if (month < 0) return null
  const [day, hour, minute, second, year] = [match[2], match[3], match[4], match[5], match[6]].map(Number) as [
    number,
    number,
    number,
    number,
    number
  ]
  const at = Date.UTC(year, month, day, hour, minute, second)
  return Number.isFinite(at) ? new Date(at) : null
}

/**
 * Whether the process that holds `pid` now started more than the margin after `recordedAt`, so it is not the process
 * that wrote the record. A record time or a start time that cannot be read, and a difference inside the margin, all
 * answer false: the process stays read as the one that wrote the record. Ask only for a pid that answered a plain probe.
 */
export function processStartedAfterRecord(
  pid: number,
  recordedAt: string,
  options: { marginMs?: number; runPs?: RunPs } = {}
): boolean {
  const recorded = Date.parse(recordedAt)
  if (!Number.isFinite(recorded)) return false
  const started = readProcessStart(pid, options.runPs)
  if (!started) return false
  return started.getTime() - recorded > (options.marginMs ?? PROCESS_START_MARGIN_MS)
}
