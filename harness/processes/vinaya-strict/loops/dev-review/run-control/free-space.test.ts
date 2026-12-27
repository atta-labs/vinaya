import { describe, expect, test } from 'bun:test'
import {
  createRoomReaders,
  describeShortages,
  judgeRoom,
  readRoom,
  recentStartCount,
  RECENT_START_MS,
  type RoomSources,
  unreadRoomLines
} from './free-space'

const GB = 1_000_000_000
const GIB = 1024 ** 3

const blocks = (bytes: number) => ({ bsize: 4096, bavail: bytes / 4096 })

function sources(disk: Record<string, number>, memory: number | null, total = 36 * GIB): RoomSources {
  return {
    statfs: (path) => {
      const bytes = disk[path]
      if (bytes === undefined) throw new Error(`cannot read ${path}`)
      return blocks(bytes)
    },
    availableMemory: async () => memory,
    totalMemory: () => total
  }
}

const judge = async (from: RoomSources, recentStarts = 0, folders = ['/repo', '/runtime']) =>
  judgeRoom(await readRoom(createRoomReaders(folders, from)), recentStarts)

describe('room for a start', () => {
  const plenty = 20 * GIB

  test('the smaller of two file systems counts', async () => {
    const short = await judge(sources({ '/repo': 100 * GB, '/runtime': 3 * GB }, plenty))
    expect(short).toEqual([{ amount: 'disk', availableBytes: 3 * GB, neededBytes: 5 * GB, folder: '/runtime' }])
  })

  test('5 GB of disk is enough for a first start and 4.9 GB is not', async () => {
    expect(await judge(sources({ '/repo': 5 * GB, '/runtime': 5 * GB }, plenty))).toEqual([])
    expect(await judge(sources({ '/repo': 4.9 * GB, '/runtime': 4.9 * GB }, plenty))).toHaveLength(1)
  })

  test('on 36 GiB of memory 5.6 GiB is enough and 5.5 GiB is not; a small computer needs a quarter', async () => {
    const disk = { '/repo': 100 * GB, '/runtime': 100 * GB }
    expect(await judge(sources(disk, Math.ceil(5.6 * GIB)))).toEqual([])
    expect((await judge(sources(disk, 5.5 * GIB))).map((s) => s.amount)).toEqual(['memory'])
    // A quarter of 8 GiB is less than a tenth of it plus 2 GiB.
    expect(await judge(sources(disk, 2 * GIB, 8 * GIB))).toEqual([])
    expect(await judge(sources(disk, 2 * GIB - 1, 8 * GIB))).toHaveLength(1)
  })

  test('a start within ten minutes raises both needs by 2 GB, and after ten minutes it does not', async () => {
    const from = sources({ '/repo': 6 * GB, '/runtime': 6 * GB }, Math.ceil(5.6 * GIB))
    const startedAt = [1_000]
    expect(await judge(from, recentStartCount([], 1_000))).toEqual([])
    const during = await judge(from, recentStartCount(startedAt, 1_000 + RECENT_START_MS - 1))
    expect(during.map((s) => s.neededBytes)).toEqual([7 * GB, Math.floor(5.6 * GIB) + 2 * GB])
    expect(await judge(from, recentStartCount(startedAt, 1_000 + RECENT_START_MS))).toEqual([])
  })

  test('when both are short the answer names both, with what there is, the need and the folder', async () => {
    const short = await judge(sources({ '/repo': 4.9 * GB, '/runtime': 40 * GB }, 3 * GIB))
    expect(describeShortages(short)).toBe(
      'disk space: 4 GB available at /repo, 5 GB needed; memory: 3 GB available, 6.1 GB needed'
    )
  })

  test('a folder or a memory that cannot be read says so and lets the other amount decide', async () => {
    const reading = await readRoom(createRoomReaders(['/repo', '/gone'], sources({ '/repo': GB }, null)))
    expect(unreadRoomLines(reading)).toEqual([
      'could not read the free disk space at /gone; starts go on without that reading',
      'could not read the available memory; starts go on without that reading'
    ])
    expect(judgeRoom(reading).map((s) => s.amount)).toEqual(['disk'])
    const noDisk = await readRoom(createRoomReaders(['/gone'], sources({}, GIB)))
    expect(judgeRoom(noDisk).map((s) => s.amount)).toEqual(['memory'])
    expect(judgeRoom(await readRoom(createRoomReaders(['/gone'], sources({}, null))))).toEqual([])
  })
})
