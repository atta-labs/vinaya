/**
 * The lessons this computer keeps (`lessons.md`).
 *
 * One lesson is one file under the repository's runtime folder, outside the repository, written whole. Its id comes
 * from its sentence, so the same sentence is never kept twice, and a kept file is never written over. A file that
 * cannot be read is reported by name and hides no other. Only a person's decision writes a kept file again.
 *
 * The lessons a project has adopted stand in `LESSONS.md` at its root, one line each; the form of that file, its limit
 * and the document an accepted lesson gives are here too.
 */

import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { linkSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isMissingFileError } from '@harness/kernel/config/loader/config-loader.js'
import { ensureRunDir } from '@harness/kernel/run-paths'
import { z } from 'zod/v4'

export const LESSON_SCHEMA_VERSION = 1
export const LESSON_SUBJECTS = ['product', 'paperwork'] as const
export type LessonSubject = (typeof LESSON_SUBJECTS)[number]
export const MAX_SENTENCE_CHARS = 200

/** The file at a project's root that holds its adopted lessons. */
export const PROJECT_LESSONS_FILE = 'LESSONS.md'
export const MAX_PROJECT_LESSONS = 10

const LESSONS_FOLDER = 'lessons'
const PROJECT_LINE = /^- ([0-9a-f]{12}): (.+)$/
const READ_TIMEOUT_MS = 10_000
const LESSON_ID = /^[0-9a-f]{12}$/

/**
 * Why a sentence cannot be a lesson, or `null`: it is one line of at most two hundred characters, with no HTML comment
 * and no control or formatting character, so it prints as it reads.
 */
export function sentenceProblem(sentence: string): string | null {
  if (sentence.trim() === '') return 'it is empty'
  if (/[\n\r\u2028\u2029]/.test(sentence)) return 'it has a line break'
  if (/[\p{Cc}\p{Cf}]/u.test(sentence)) return 'it holds a control or formatting character'
  if (sentence.includes('<!--') || sentence.includes('-->')) return 'it holds an HTML comment'
  if (Array.from(sentence).length > MAX_SENTENCE_CHARS) return `it is longer than ${MAX_SENTENCE_CHARS} characters`
  return null
}

/** A sentence as two lessons are compared: case, spacing and a closing full stop make no difference. */
export function comparableSentence(sentence: string): string {
  return sentence.trim().replace(/\s+/g, ' ').replace(/\.+$/, '').toLowerCase()
}

export function lessonId(sentence: string): string {
  return createHash('sha256').update(comparableSentence(sentence)).digest('hex').slice(0, 12)
}

const DecisionSchema = z
  .object({
    name: z.string().min(1),
    date: z.string().min(1),
    reason: z.string().min(1),
    /** Adoption provenance survives changes to the local decision. */
    adoption: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .optional(),
    /** The default branch's file already held the lesson when it was accepted, so it waits for no merge. */
    stood: z.boolean().optional()
  })
  .strict()

export type LessonDecision = z.infer<typeof DecisionSchema>

export const LessonSchema = z
  .object({
    schemaVersion: z.literal(LESSON_SCHEMA_VERSION),
    id: z.string().regex(LESSON_ID),
    sentence: z.string().refine((sentence) => sentenceProblem(sentence) === null, 'not a lesson sentence'),
    about: z.enum(LESSON_SUBJECTS),
    /** Whether a program could check it, as the first session judged. */
    checkable: z.boolean(),
    /** Where a lesson stands: a search only ever proposes. */
    state: z.string().min(1),
    /** The pull requests both sessions named. */
    pullRequests: z.array(z.number().int().min(1)).min(1),
    /** How many merged pull requests the proposing search read. Older proposals may lack this. */
    changesRead: z.number().int().positive().optional(),
    /** The distinct changes found by the second session, including ones the first did not name. */
    beforeMatches: z.number().int().positive().optional(),
    agent: z.string().min(1),
    commit: z.string().min(1),
    date: z.string().min(1),
    /** The newest decision a person made; absent while the lesson is only proposed. */
    decision: DecisionSchema.optional()
  })
  .strict()
  .refine((lesson) => {
    const confirmed = new Set(lesson.pullRequests).size
    if (lesson.changesRead === undefined) return lesson.beforeMatches === undefined
    return (
      confirmed <= lesson.changesRead &&
      (lesson.beforeMatches === undefined ||
        (lesson.beforeMatches >= confirmed && lesson.beforeMatches <= lesson.changesRead))
    )
  })

export type Lesson = z.infer<typeof LessonSchema>
export type NewLesson = Omit<Lesson, 'schemaVersion' | 'id' | 'state' | 'decision'>

export function lessonsFolder(runtimeDir: string): string {
  return join(runtimeDir, LESSONS_FOLDER)
}

const lessonPath = (runtimeDir: string, id: string): string => {
  if (!LESSON_ID.test(id)) throw new Error(`${JSON.stringify(id)} is not a lesson id`)
  return join(lessonsFolder(runtimeDir), `${id}.json`)
}

/** The kept lesson; a file that is missing or not a valid lesson is an error. */
export function readLesson(runtimeDir: string, id: string): Lesson {
  const parsed = LessonSchema.safeParse(JSON.parse(readFileSync(lessonPath(runtimeDir, id), 'utf8')))
  if (!parsed.success || parsed.data.id !== id) throw new Error('its file does not hold a valid lesson')
  return parsed.data
}

export type KeptLessons = {
  /** Oldest first. */
  lessons: Lesson[]
  /** The paths of the files that cannot be read. */
  unreadable: string[]
}

/** Every kept lesson. A folder that does not exist holds none; one that cannot be listed is an error. */
export function readLessons(runtimeDir: string): KeptLessons {
  const folder = lessonsFolder(runtimeDir)
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    names = []
  }
  const lessons: Lesson[] = []
  const unreadable: string[] = []
  for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
    try {
      lessons.push(readLesson(runtimeDir, name.slice(0, -'.json'.length)))
    } catch {
      unreadable.push(join(folder, name))
    }
  }
  lessons.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  return { lessons, unreadable }
}

/**
 * Keeps a lesson as a new file. `null` when a file of its sentence is already there: it is left as it is, so what a
 * person later decides on a lesson is never lost to another search.
 */
export function keepLesson(runtimeDir: string, input: NewLesson): Lesson | null {
  const lesson = LessonSchema.parse({
    schemaVersion: LESSON_SCHEMA_VERSION,
    id: lessonId(input.sentence),
    state: 'proposed',
    ...input
  })
  const file = lessonPath(runtimeDir, lesson.id)
  ensureRunDir(lessonsFolder(runtimeDir), runtimeDir)
  const staging = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(staging, `${JSON.stringify(lesson, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    // A link fails when the name is taken, where a rename would write over it.
    linkSync(staging, file)
    return lesson
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null
    throw error
  } finally {
    rmSync(staging, { force: true })
  }
}

/**
 * Writes a person's decision into the kept lesson, whole. The newest decision stands: an accepted lesson whose change
 * was given up can still be rejected.
 */
export function decideLesson(
  runtimeDir: string,
  id: string,
  state: 'accepted' | 'rejected',
  decision: LessonDecision
): Lesson {
  const previous = readLesson(runtimeDir, id)
  const adoption = previous.decision?.adoption
  const lesson = LessonSchema.parse({
    ...previous,
    state,
    decision: { ...(adoption === undefined ? {} : { adoption }), ...decision }
  })
  const file = lessonPath(runtimeDir, id)
  const staging = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(staging, `${JSON.stringify(lesson, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    renameSync(staging, file)
  } finally {
    rmSync(staging, { force: true })
  }
  return lesson
}

// ── The project's file ──────────────────────────────────────────────────────

export type ProjectLesson = { id: string; sentence: string }

export const projectLessonLine = (lesson: ProjectLesson): string => `- ${lesson.id}: ${lesson.sentence}`

export type ProjectLessons = {
  /** Every line that is a lesson, in the file's order, however many. */
  lessons: ProjectLesson[]
  /** How many lines are neither blank nor a lesson. */
  notLessons: number
}

/** The lines of a `LESSONS.md`. A lesson repeated by its id counts once. */
export function parseProjectLessons(content: string): ProjectLessons {
  const lessons = new Map<string, ProjectLesson>()
  let notLessons = 0
  for (const line of content.split('\n').map((raw) => raw.trimEnd())) {
    if (line === '') continue
    const [, id, sentence] = PROJECT_LINE.exec(line) ?? []
    if (id === undefined || sentence === undefined || sentenceProblem(sentence) !== null) notLessons += 1
    else if (!lessons.has(id)) lessons.set(id, { id, sentence })
  }
  return { lessons: [...lessons.values()], notLessons }
}

/**
 * The sentences a Developer is given from a `LESSONS.md` (`null` for none): the first ten lessons, and one line for the
 * driver log when something of the file is left out.
 */
export function developerLessons(content: string | null): { sentences: string[]; leftOut: string | null } {
  if (content === null) return { sentences: [], leftOut: null }
  const { lessons, notLessons } = parseProjectLessons(content)
  const over = Math.max(0, lessons.length - MAX_PROJECT_LESSONS)
  const what = [
    ...(over > 0 ? [`${over} lesson(s) past the first ${MAX_PROJECT_LESSONS}`] : []),
    ...(notLessons > 0 ? [`${notLessons} line(s) that are no lesson`] : [])
  ]
  return {
    sentences: lessons.slice(0, MAX_PROJECT_LESSONS).map((lesson) => lesson.sentence),
    leftOut:
      what.length === 0
        ? null
        : `${PROJECT_LESSONS_FILE} on the default branch: left out of the Developer's prompt: ${what.join(' and ')}`
  }
}

/** Runs one `gh` read and returns what it printed. */
export type GhRead = (args: string[]) => Promise<string>

const execFileAsync = promisify(execFile)

const liveGhRead: GhRead = async (args) =>
  (await execFileAsync('gh', args, { encoding: 'utf8', timeout: READ_TIMEOUT_MS, killSignal: 'SIGKILL' })).stdout

/**
 * `LESSONS.md` as the forge holds it on the default branch, or at `ref`; `null` when there is no such file. It never
 * reads the working tree or a local ref. A read that fails throws.
 */
export async function readProjectLessonsFile(
  repository: string,
  ref?: string,
  gh: GhRead = liveGhRead
): Promise<string | null> {
  const query = ref === undefined ? '' : `?ref=${encodeURIComponent(ref)}`
  try {
    const path = `repos/${repository}/contents/${PROJECT_LESSONS_FILE}${query}`
    return Buffer.from(await gh(['api', path, '--jq', '.content']), 'base64').toString('utf8')
  } catch (error) {
    if (isMissingFileError(error)) return null
    throw error
  }
}

/** The default branch's commits that changed `LESSONS.md` since a date, newest first. */
export async function readProjectLessonsCommits(
  repository: string,
  since: string,
  gh: GhRead = liveGhRead
): Promise<string[]> {
  const path = `repos/${repository}/commits?path=${PROJECT_LESSONS_FILE}&since=${encodeURIComponent(since)}&per_page=100`
  return (await gh(['api', path, '--jq', '.[].sha'])).split('\n').filter((sha) => sha !== '')
}

export type ProjectFileReads = {
  file: (ref?: string) => Promise<string | null>
  commitsSince: (since: string) => Promise<string[]>
}

/** The first commit on the default branch's first-parent history to hold each current id. */
export function projectLessonIntroductions(
  root: string,
  tip: string,
  current: readonly ProjectLesson[]
): Map<string, string> {
  if (!/^[0-9a-f]{40}$/.test(tip)) throw new Error('the default branch has no readable commit id')
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 })
  if (git('rev-parse', '--is-shallow-repository').trim() !== 'false')
    throw new Error('the checkout has shallow history')
  const commits = git('log', '--first-parent', '--reverse', '--format=%H', tip, '--', PROJECT_LESSONS_FILE)
  const pending = new Set(current.map(({ id }) => id))
  const introduced = new Map<string, string>()
  for (const commit of commits.split('\n').filter(Boolean)) {
    if (!git('ls-tree', commit, '--', PROJECT_LESSONS_FILE)) continue
    const { lessons } = parseProjectLessons(git('show', `${commit}:${PROJECT_LESSONS_FILE}`))
    for (const { id } of lessons) {
      if (pending.delete(id)) introduced.set(id, commit)
    }
    if (pending.size === 0) break
  }
  return introduced
}

const ReturnLookSchema = z.object({
  date: z.iso.datetime(),
  lessons: z.record(
    z.string().regex(LESSON_ID),
    z.object({
      sentence: z.string(),
      since: z
        .object({
          lookedAt: z.number().int().nonnegative(),
          returnedIn: z.array(z.number().int().positive()),
          leftOut: z.number().int().nonnegative()
        })
        .nullable()
    })
  )
})

export type ReturnLook = z.infer<typeof ReturnLookSchema>
export const MIN_CHANGES_SINCE = 10

export const newLessonAdoption = (): string => randomBytes(16).toString('hex')

/** A searchable receipt that the generated adoption document asks the merged PR report to carry. */
function lessonAdoptionReceipt(id: string, adoption: string): string {
  return `VinayaLesson${adoption} ${id} line`
}

export function readLineAdoption(body: string, id: string): string | undefined {
  const matches = [...body.matchAll(/^- `VinayaLesson([0-9a-f]{32}) ([0-9a-f]{12}) line`\r?$/gm)].filter(
    (match) => match[2] === id
  )
  return matches.length === 1 ? matches[0]?.[1] : undefined
}

const returnLookPath = (runtimeDir: string): string => join(runtimeDir, 'lesson-returns.json')

export function readReturnLook(runtimeDir: string): ReturnLook | null {
  try {
    return ReturnLookSchema.parse(JSON.parse(readFileSync(returnLookPath(runtimeDir), 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Publishes one complete look so readers never see half of a search's counts. */
export function keepReturnLook(runtimeDir: string, look: ReturnLook): void {
  ensureRunDir(lessonsFolder(runtimeDir), runtimeDir)
  const file = returnLookPath(runtimeDir)
  const staging = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(staging, `${JSON.stringify(ReturnLookSchema.parse(look), null, 2)}\n`, { mode: 0o600 })
    renameSync(staging, file)
  } finally {
    rmSync(staging, { force: true })
  }
}

/**
 * The lessons accepted on this computer whose change has not reached the default branch: not in the file now, and in no
 * version of it committed since the decision. One that was merged and later removed waits no longer, and neither does
 * one that already stood in the file when it was accepted.
 */
export async function waitingLessons(
  kept: readonly Lesson[],
  current: readonly ProjectLesson[],
  reads: ProjectFileReads
): Promise<Lesson[]> {
  const holds = (content: string | null, id: string): boolean =>
    content !== null && parseProjectLessons(content).lessons.some((lesson) => lesson.id === id)
  const waiting: Lesson[] = []
  for (const lesson of kept) {
    if (lesson.state !== 'accepted' || lesson.decision === undefined || lesson.decision.stood) continue
    if (current.some((held) => held.id === lesson.id)) continue
    let merged = false
    for (const commit of await reads.commitsSince(lesson.decision.date)) {
      if (holds(await reads.file(commit), lesson.id)) {
        merged = true
        break
      }
    }
    if (!merged) waiting.push(lesson)
  }
  return waiting
}

/** The document an accepted lesson gives `vinaya build`. It quotes no review remark. */
export function lessonDocument(lesson: Lesson, legacyReceipt = false): string {
  const line = ['```', projectLessonLine(lesson), '```']
  const addLine = `add this line to \`${PROJECT_LESSONS_FILE}\` at the root of the repository, creating the file when it is absent. Each line of that file is one lesson; it holds no heading and no other text`
  const change = lesson.checkable
    ? [
        'A program can check this lesson. Add a check that fails when the mistake is made: a test, a lint rule or a Vinaya check, whichever fits the project.',
        '',
        `Only if no such check is possible, ${addLine}:`,
        '',
        ...line
      ]
    : [`No program can check this lesson, so ${addLine}:`, '', ...line]
  return [
    '# A lesson from reviews',
    '',
    lesson.sentence,
    '',
    `Reviewers found this mistake in pull requests ${lesson.pullRequests.map((n) => `#${n}`).join(', ')}.`,
    '',
    '## The change',
    '',
    ...change,
    ...(lesson.decision?.adoption === undefined
      ? []
      : legacyReceipt
        ? [
            '',
            'Put the matching receipt in a list item as inline code under Decisions in the pull request report. It links the merged change to this adoption document.',
            '',
            `For a lesson line, use \`${lessonAdoptionReceipt(lesson.id, lesson.decision.adoption)}\`.`,
            ...(lesson.checkable
              ? [
                  `For a check that replaces the lesson line, use \`VinayaLesson${lesson.decision.adoption} ${lesson.id} check\`.`
                ]
              : [])
          ]
        : [
            '',
            'If the change adds a lesson line, put this receipt in a list item as inline code under Decisions in the pull request report. It links the merged line to this adoption document.',
            '',
            `Use \`${lessonAdoptionReceipt(lesson.id, lesson.decision.adoption)}\`.`
          ]),
    '',
    `Where the line is added, make sure the project's own agent instructions (\`AGENTS.md\`, \`CLAUDE.md\` or the like) point to \`${PROJECT_LESSONS_FILE}\`. Put the pointer outside any block Vinaya manages, which an upgrade writes again; where Vinaya manages the whole file, leave the pointer out.`,
    ''
  ].join('\n')
}

/** Writes the lesson's document in the runtime folder and returns its path. */
export function writeLessonDocument(runtimeDir: string, lesson: Lesson): string {
  ensureRunDir(lessonsFolder(runtimeDir), runtimeDir)
  const path = join(lessonsFolder(runtimeDir), `${lesson.id}.md`)
  writeDraft(path, lessonDocument(lesson))
  return path
}

/** Atomically replace the draft entry, including any symlink, without opening its destination. */
function writeDraft(path: string, content: string): void {
  const staging = `${path}.${process.pid}-${randomBytes(16).toString('hex')}.tmp`
  writeFileSync(staging, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  try {
    renameSync(staging, path)
  } finally {
    rmSync(staging, { force: true })
  }
}

/** Drafts the requested removal outside the repository, targeting one adopted line. */
export function writeRemovalDocument(runtimeDir: string, lesson: ProjectLesson, reason: string): string {
  const folder = lessonsFolder(runtimeDir)
  ensureRunDir(folder, runtimeDir)
  const path = join(folder, `remove-${lesson.id}.md`)
  const document = [
    '# Remove a lesson from reviews',
    '',
    `Remove this lesson line from \`${PROJECT_LESSONS_FILE}\` at the root of the repository. Keep every other lesson line.`,
    '',
    '~~~',
    projectLessonLine(lesson),
    '~~~',
    '',
    'Reason for removal',
    '',
    ...reason.split(/\r?\n/).map((line) => `> ${line}`),
    ''
  ].join('\n')
  writeDraft(path, document)
  return path
}
