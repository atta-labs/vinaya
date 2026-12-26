import { describe, expect, test } from 'bun:test'
import { type FreeMemorySources, MEMORY_REPORT_TIMEOUT_MS, readAvailableMemory, runWithTimeLimit } from './free-memory'

const GIB = 1024 ** 3

const mac = (output: string): FreeMemorySources => ({
  platform: 'darwin',
  totalMemoryBytes: () => 36 * GIB,
  run: async () => output
})

describe('available memory', () => {
  test('83 percent of 36 GiB reads as 29.9 GiB, from the system’s own report', async () => {
    const calls: unknown[] = []
    const bytes = await readAvailableMemory({
      ...mac(''),
      run: async (...call) => {
        calls.push(call)
        return '83\n1\n'
      }
    })
    expect(((bytes as number) / GIB).toFixed(1)).toBe('29.9')
    expect(calls).toEqual([
      [
        '/usr/sbin/sysctl',
        ['-n', 'kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level'],
        MEMORY_REPORT_TIMEOUT_MS
      ]
    ])
  })

  for (const level of [2, 4]) {
    test(`pressure level ${level} reads as nothing to give`, async () => {
      expect(await readAvailableMemory(mac(`83\n${level}\n`))).toBe(0)
    })
  }

  test('the kernel’s line on Linux is read in bytes', async () => {
    const paths: string[] = []
    const bytes = await readAvailableMemory({
      platform: 'linux',
      readText: async (path) => {
        paths.push(path)
        return 'MemTotal:       32000000 kB\nMemFree:          100 kB\nMemAvailable:    2097152 kB\n'
      }
    })
    expect(bytes).toBe(2 * GIB)
    expect(paths).toEqual(['/proc/meminfo'])
  })

  test('a call that fails is not known', async () => {
    const run = async () => {
      throw new Error('spawn EPERM')
    }
    expect(await readAvailableMemory({ ...mac(''), run })).toBeNull()
  })

  test('a call that runs out of time is not known', async () => {
    // The real runner against a program that outlasts its limit.
    const run = () => runWithTimeLimit(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], 100)
    expect(await readAvailableMemory({ ...mac(''), run })).toBeNull()
  })

  test('an unreadable answer is not known', async () => {
    for (const output of ['', '83\n', 'many\n1\n', '83\n3\n', '140\n1\n'])
      expect(await readAvailableMemory(mac(output))).toBeNull()
  })

  test('a Linux without the line is not known', async () => {
    const readText = async () => 'MemTotal: 32000000 kB\nMemFree: 100 kB\n'
    expect(await readAvailableMemory({ platform: 'linux', readText })).toBeNull()
  })

  test('another system is not known', async () => {
    expect(await readAvailableMemory({ ...mac('83\n1\n'), platform: 'win32' })).toBeNull()
  })
})
