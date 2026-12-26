import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { totalmem } from 'node:os'

// How much memory the computer can still give to new programs. The runtime's own free-memory reading is not used:
// on macOS it leaves out what the system gives back on demand, and reads a mostly available computer as full.

/** The system's own memory report on macOS. */
const SYSCTL = '/usr/sbin/sysctl'
/** The share of the total still available (a percentage), then the pressure level: 1 normal, 2 or 4 under pressure. */
const SYSCTL_ARGS = ['-n', 'kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level']
/** How long the report may take before the answer is that it is not known. */
export const MEMORY_REPORT_TIMEOUT_MS = 2_000
const PRESSURE_NORMAL = 1
const PRESSURE_LEVELS = [2, 4]

export interface FreeMemorySources {
  platform?: NodeJS.Platform
  totalMemoryBytes?: () => number
  /** Runs a command and returns its standard output; rejects when it fails or outlasts `timeoutMs`. */
  run?: (file: string, args: string[], timeoutMs: number) => Promise<string>
  readText?: (path: string) => Promise<string>
}

/** Runs one command under a time limit: its standard output, or a rejection when it fails or is stopped at the limit. */
export function runWithTimeLimit(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL' }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)
    )
  })
}

/**
 * The bytes the computer can give to new programs: on macOS the share the system reports of its total memory, on
 * Linux the kernel's `MemAvailable` estimate. A system reporting memory pressure has none to give. `null` — not
 * known — on another system, or when the reading fails or cannot be understood. Never throws.
 */
export async function readAvailableMemory(sources: FreeMemorySources = {}): Promise<number | null> {
  const platform = sources.platform ?? process.platform
  try {
    if (platform === 'darwin') {
      const output = await (sources.run ?? runWithTimeLimit)(SYSCTL, SYSCTL_ARGS, MEMORY_REPORT_TIMEOUT_MS)
      const values = output.trim().split(/\s+/)
      if (values.length !== 2 || !values.every((value) => /^\d+$/.test(value))) return null
      const [percent, pressure] = values.map(Number) as [number, number]
      if (PRESSURE_LEVELS.includes(pressure)) return 0
      if (pressure !== PRESSURE_NORMAL || percent > 100) return null
      return Math.floor(((sources.totalMemoryBytes ?? totalmem)() * percent) / 100)
    }
    if (platform === 'linux') {
      const text = await (sources.readText ?? ((path) => readFile(path, 'utf8')))('/proc/meminfo')
      const kib = /^MemAvailable:\s+(\d+) kB$/m.exec(text)?.[1]
      return kib === undefined ? null : Number(kib) * 1024
    }
    return null
  } catch {
    return null
  }
}
