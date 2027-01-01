import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  decideLesson,
  developerLessons,
  keepLesson,
  keepReturnLook,
  type Lesson,
  lessonDocument,
  readLineAdoption,
  lessonsFolder,
  type NewLesson,
  parseProjectLessons,
  projectLessonLine,
  readLesson,
  readLessons,
  readProjectLessonsFile,
  readReturnLook,
  sentenceProblem,
  waitingLessons,
  writeRemovalDocument
} from './store'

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

test('refreshing a removal draft replaces the entry and preserves a linked file', () => {
  const dir = runtime()
  const entry = { id: 'abcdef123456', sentence: 'Close what you open.' }
  const destination = join(dir, 'existing.md')
  writeFileSync(destination, 'Keep this file intact.\n')
  mkdirSync(lessonsFolder(dir))
  const path = join(lessonsFolder(dir), `remove-${entry.id}.md`)
  symlinkSync(destination, path)
  expect(writeRemovalDocument(dir, entry, 'Prepare a removal.')).toBe(path)
  expect(readFileSync(destination, 'utf8')).toBe('Keep this file intact.\n')
  expect(readFileSync(path, 'utf8')).toContain(projectLessonLine(entry))
  writeRemovalDocument(dir, entry, 'Updated reason.')
  expect(readFileSync(path, 'utf8')).toContain('Updated reason.')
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

test('a new look replaces the previous snapshot without disturbing a kept proposal', () => {
  const dir = runtime()
  const kept = keepLesson(dir, lesson('Close what you open.', { changesRead: 6 }))
  if (kept === null) throw new Error('expected a new proposal')
  const { id, sentence } = kept
  const date = '2027-01-02T00:00:00.000Z'
  keepReturnLook(dir, { date, lessons: { [id]: { sentence, since: null } } })
  expect(readReturnLook(dir)?.lessons[id]?.since).toBeNull()
  const look = {
    date,
    lessons: { [id]: { sentence, since: { lookedAt: 10, returnedIn: [12], leftOut: 3 } } }
  }
  keepReturnLook(dir, look)
  expect(readReturnLook(dir)).toEqual(look)
  expect(readLesson(dir, id)).toEqual(kept)
  const removal = writeRemovalDocument(dir, { id, sentence }, 'Reviewers still saw the mistake.')
  expect(readFileSync(removal, 'utf8')).toContain(projectLessonLine(kept))
  expect(readLesson(dir, id)).toEqual(kept)
})

describe("the project's file", () => {
  const id = (n: number) => String(n).padStart(12, '0')
  const lines = (count: number) =>
    Array.from({ length: count }, (_, i) => projectLessonLine({ id: id(i + 1), sentence: `Rule ${i + 1}.` })).join('\n')

  test('a line is written and read in one form', () => {
    const line = projectLessonLine({ id: id(1), sentence: 'Close what you open.' })
    expect(line).toBe('- 000000000001: Close what you open.')
    expect(parseProjectLessons(`${line}\r\n\n`)).toEqual({
      lessons: [{ id: id(1), sentence: 'Close what you open.' }],
      notLessons: 0
    })
  })

  test('twelve lines and a line that is no lesson give the first ten and one line about the rest', () => {
    const read = developerLessons(`# Lessons\n${lines(12)}\n`)
    expect(read.sentences).toEqual(Array.from({ length: 10 }, (_, i) => `Rule ${i + 1}.`))
    expect(read.leftOut).toContain('2 lesson(s) past the first 10 and 1 line(s) that are no lesson')
    expect(developerLessons(lines(10)).leftOut).toBeNull()
    expect(developerLessons(null)).toEqual({ sentences: [], leftOut: null })
  })

  test('the file is asked of the forge, and a missing one is null while a failed read throws', async () => {
    const asked: string[] = []
    const found = await readProjectLessonsFile('o/r', undefined, async (args) => {
      asked.push(args.join(' '))
      return Buffer.from('- x').toString('base64')
    })
    expect(found).toBe('- x')
    expect(asked).toEqual(['api repos/o/r/contents/LESSONS.md --jq .content'])
    const failing = (message: string) => async () => {
      throw new Error(message)
    }
    expect(await readProjectLessonsFile('o/r', undefined, failing('HTTP 404: Not Found'))).toBeNull()
    await expect(readProjectLessonsFile('o/r', undefined, failing('HTTP 502'))).rejects.toThrow('502')
  })

  test('an accepted lesson waits until a version of the file holds it, and not again once it is removed', async () => {
    const dir = runtime()
    const kept = keepLesson(dir, lesson('Close what you open.')) as Lesson
    const accepted = decideLesson(dir, kept.id, 'accepted', { name: 'n', date: '2027-01-03', reason: 'r' })
    const reads = (versions: string[]) => ({
      commitsSince: async () => versions.map((_, i) => String(i)),
      file: async (ref?: string) => versions[Number(ref)] ?? null
    })
    expect(await waitingLessons([accepted], [], reads([]))).toEqual([accepted])
    expect(await waitingLessons([accepted], [], reads([lines(1)]))).toEqual([accepted])
    // Added, then removed by a later commit.
    expect(await waitingLessons([accepted], [], reads(['', projectLessonLine(accepted)]))).toEqual([])
    expect(await waitingLessons([accepted], [accepted], reads([]))).toEqual([])
  })

  test("a checkable lesson's document asks for a check first, another for the sentence, both for the pointer", () => {
    const dir = runtime()
    const kept = keepLesson(dir, lesson('Close what you open.', { checkable: true })) as Lesson
    const checkable = lessonDocument(kept)
    expect(checkable).toContain('Add a check')
    expect(checkable.indexOf('Add a check')).toBeLessThan(checkable.indexOf(projectLessonLine(kept)))
    expect(checkable).toContain('Only if no such check is possible')
    const other = lessonDocument({ ...kept, checkable: false })
    expect(other).not.toContain('Add a check')
    expect(other).toContain(projectLessonLine(kept))
    for (const document of [checkable, other]) {
      expect(document).toContain('point to `LESSONS.md`')
      expect(document).toContain('#1, #2, #3')
    }
  })

  test('a document asks for the receipt of a lesson line and none for a check', () => {
    const kept = keepLesson(runtime(), lesson('Close what you open.', { checkable: true })) as Lesson
    const adoption = 'a'.repeat(32)
    const accepted: Lesson = {
      ...kept,
      state: 'accepted',
      decision: { name: 'Ada', date: '2027-01-03T00:00:00.000Z', reason: 'Use a check.', adoption }
    }
    const document = lessonDocument(accepted)
    expect(document).toContain(`VinayaLesson${adoption} ${kept.id} line`)
    expect(document).not.toContain(`${kept.id} check`)
    // The receipt the document asks for is the one the command reads back from a report.
    const receipt = /^Use (`.*`)\.$/m.exec(document)?.[1]
    expect(readLineAdoption(`## Decisions\n\n- ${receipt}\r\n`, kept.id)).toBe(adoption)
    expect(readLineAdoption(`- ${receipt}\n`, 'b'.repeat(12))).toBeUndefined()
  })

  test('a decision is read back from the file with its name, date and reason', () => {
    const dir = runtime()
    const kept = keepLesson(dir, lesson('Close what you open.')) as Lesson
    const decision = { name: 'Ada', date: '2027-01-03T00:00:00.000Z', reason: 'seen often' }
    decideLesson(dir, kept.id, 'rejected', decision)
    expect(readLesson(dir, kept.id)).toEqual({ ...kept, state: 'rejected', decision })
    expect(keepLesson(dir, lesson('Close what you open.'))).toBeNull()
    expect(readdirSync(lessonsFolder(dir))).toEqual([`${kept.id}.json`])
  })
})
