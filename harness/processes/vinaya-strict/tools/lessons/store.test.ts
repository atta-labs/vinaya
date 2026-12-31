import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keepLesson, lessonsFolder, type NewLesson, readLesson, readLessons, sentenceProblem } from './store'

const root = mkdtempSync(join(tmpdir(), 'lessons-store-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let counter = 0
const runtime = (): string => {
  const dir = join(root, `runtime-${counter++}`)
  mkdirSync(dir)
  return dir
}

const lesson = (sentence: string, over: Partial<NewLesson> = {}): NewLesson => ({
  sentence,
  about: 'product',
  checkable: false,
  pullRequests: [1, 2, 3],
  agent: 'claude-code',
  commit: 'c'.repeat(40),
  date: '2027-01-02T00:00:00.000Z',
  ...over
})

describe('the kept lessons', () => {
  test('a kept lesson is read back as proposed, in its own file', () => {
    const dir = runtime()
    const kept = keepLesson(dir, lesson('Close what you open.'))
    expect(kept?.state).toBe('proposed')
    expect(readLesson(dir, kept?.id ?? '')).toEqual(kept as never)
    expect(readdirSync(lessonsFolder(dir))).toEqual([`${kept?.id}.json`])
  })

  test('the same sentence is not kept twice, and the kept file is left as it is', () => {
    const dir = runtime()
    const first = keepLesson(dir, lesson('Close what you open.'))
    expect(keepLesson(dir, lesson('close  what you open', { pullRequests: [7, 8, 9] }))).toBeNull()
    expect(readLessons(dir).lessons).toEqual([first] as never)
  })

  test('a file that cannot be read is named and hides no other', () => {
    const dir = runtime()
    keepLesson(dir, lesson('Close what you open.'))
    const broken = join(lessonsFolder(dir), 'ffffffffffff.json')
    writeFileSync(broken, '{')
    const read = readLessons(dir)
    expect(read.lessons.map((l) => l.sentence)).toEqual(['Close what you open.'])
    expect(read.unreadable).toEqual([broken])
  })

  test('a folder that does not exist holds none', () => {
    expect(readLessons(runtime())).toEqual({ lessons: [], unreadable: [] })
  })

  test('a sentence is one line of at most two hundred characters with no HTML comment', () => {
    expect(sentenceProblem('x'.repeat(200))).toBeNull()
    for (const bad of ['', 'x'.repeat(201), 'a\nb', 'a\u2028b', 'a <!-- b', 'a\u001b[31mb', 'a\u202eb']) {
      expect(sentenceProblem(bad)).not.toBeNull()
    }
  })
})
