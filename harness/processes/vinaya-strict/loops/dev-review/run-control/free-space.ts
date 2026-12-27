import { statfsSync } from 'node:fs'
import { totalmem } from 'node:os'
import { readAvailableMemory } from './free-memory'

// Whether the computer has room for one more start: free disk space and memory, read and judged here. A batch and a
// start by hand both ask. The amounts are constants, not settings.

const GB = 1_000_000_000
const GIB = 1024 ** 3

/** The free disk space a first start needs: about one start's working copy and run folder, and room for test runs. */
export const DISK_NEEDED_BYTES = 5 * GB
/** The memory one run's own process takes. */
export const MEMORY_RUN_BYTES = 2 * GIB
/** The share of the computer's memory left to the person's other programs: one tenth. */
export const MEMORY_LEFT_DIVISOR = 10
/** The need for memory is never more than this share of the computer's memory: one quarter. */
export const MEMORY_CEILING_DIVISOR = 4
/** What each recent start adds to both needs, while it fills its share. */
export const RECENT_START_BYTES = 2 * GB
/** How long a start counts as recent: ten minutes. */
export const RECENT_START_MS = 10 * 60 * 1000

export type RoomAmount = 'disk' | 'memory'

/** The free bytes of the fuller of the asked file systems, and the folders that could not be read. */
export type DiskReading = { free: { bytes: number; folder: string } | null; unread: string[] }

export type MemoryReading = { availableBytes: number | null; totalBytes: number }

export type RoomReading = { disk: DiskReading; memory: MemoryReading }

export type RoomReaders = {
  disk: () => DiskReading
  memory: () => Promise<MemoryReading>
}

/** One amount that is too small for a start. A disk shortage names the folder it was read at. */
export type Shortage = { amount: RoomAmount; availableBytes: number; neededBytes: number; folder?: string }

/** The system calls behind the readers, replaceable so a test never depends on the computer it runs on. */
export type RoomSources = {
  statfs?: (path: string) => { bsize: number; bavail: number }
  availableMemory?: () => Promise<number | null>
  totalMemory?: () => number
}

/** The readers over this computer: the file systems that hold `folders`, and its memory. */
export function createRoomReaders(folders: readonly string[], sources: RoomSources = {}): RoomReaders {
  const statfs = sources.statfs ?? ((path: string) => statfsSync(path))
  return {
    disk: () => {
      const reading: DiskReading = { free: null, unread: [] }
      for (const folder of folders) {
        try {
          const { bsize, bavail } = statfs(folder)
          // The blocks an ordinary user may use, not all free blocks.
          const bytes = bsize * bavail
          if (!Number.isFinite(bytes)) throw new Error('not a number')
          if (reading.free === null || bytes < reading.free.bytes) reading.free = { bytes, folder }
        } catch {
          reading.unread.push(folder)
        }
      }
      return reading
    },
    memory: async () => {
      let availableBytes: number | null = null
      try {
        availableBytes = await (sources.availableMemory ?? (() => readAvailableMemory()))()
      } catch {
        availableBytes = null
      }
      return { availableBytes, totalBytes: (sources.totalMemory ?? totalmem)() }
    }
  }
}

export async function readRoom(readers: RoomReaders): Promise<RoomReading> {
  return { disk: readers.disk(), memory: await readers.memory() }
}

/** How many of these start times are recent at `now`. */
export function recentStartCount(startedAt: readonly number[], now: number): number {
  return startedAt.filter((at) => now - at < RECENT_START_MS).length
}

export function diskNeededBytes(recentStarts: number): number {
  return DISK_NEEDED_BYTES + recentStarts * RECENT_START_BYTES
}

export function memoryNeededBytes(totalBytes: number, recentStarts: number): number {
  const first = Math.min(totalBytes / MEMORY_LEFT_DIVISOR + MEMORY_RUN_BYTES, totalBytes / MEMORY_CEILING_DIVISOR)
  return Math.floor(first) + recentStarts * RECENT_START_BYTES
}

/** What is short for one more start after `recentStarts`; empty when there is room. An unread amount is never short. */
export function judgeRoom(reading: RoomReading, recentStarts = 0): Shortage[] {
  const short: Shortage[] = []
  const { free } = reading.disk
  const diskNeeded = diskNeededBytes(recentStarts)
  if (free !== null && free.bytes < diskNeeded) {
    short.push({ amount: 'disk', availableBytes: free.bytes, neededBytes: diskNeeded, folder: free.folder })
  }
  const { availableBytes, totalBytes } = reading.memory
  const memoryNeeded = memoryNeededBytes(totalBytes, recentStarts)
  if (availableBytes !== null && availableBytes < memoryNeeded) {
    short.push({ amount: 'memory', availableBytes, neededBytes: memoryNeeded })
  }
  return short
}

/** One line for each amount of a reading that could not be read. */
export function unreadRoomLines(reading: RoomReading): string[] {
  return [
    ...reading.disk.unread.map(
      (folder) => `could not read the free disk space at ${folder}; starts go on without that reading`
    ),
    ...(reading.memory.availableBytes === null
      ? ['could not read the available memory; starts go on without that reading']
      : [])
  ]
}

export const ROOM_AMOUNT_NAMES: Record<RoomAmount, string> = { disk: 'disk space', memory: 'memory' }

/** What is short, without its numbers: it changes only when the cause does. */
export function shortAmountsText(amounts: readonly RoomAmount[]): string {
  return amounts.map((amount) => ROOM_AMOUNT_NAMES[amount]).join(' and ')
}

/**
 * One shortage with its numbers. What there is reads in whole GB rounded down, so a small change does not change the
 * line; the need reads to one decimal rounded up, so it always reads as more than what there is.
 */
function describeShortage({ amount, availableBytes, neededBytes, folder }: Shortage): string {
  const there = Math.floor(availableBytes / GB)
  const needed = Math.ceil(neededBytes / (GB / 10) - 1e-6) / 10
  const where = folder === undefined ? '' : ` at ${folder.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')}`
  return `${ROOM_AMOUNT_NAMES[amount]}: ${there} GB available${where}, ${needed} GB needed`
}

export function describeShortages(short: readonly Shortage[]): string {
  return short.map(describeShortage).join('; ')
}
