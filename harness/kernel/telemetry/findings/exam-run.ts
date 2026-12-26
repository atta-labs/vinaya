/**
 * The start file of the development set (`harness/kernel/telemetry/findings.md`): `freeze` writes a set from a folder
 * of run records and an answer key, `score` checks a set and replays it. The only files of the two that are read or
 * written; the computation is `exam.ts`.
 *
 *   bun harness/kernel/telemetry/findings/exam-run.ts freeze --records <folder> --key <file> --out <folder>
 *   bun harness/kernel/telemetry/findings/exam-run.ts score --set <folder> --out <file>
 *
 * Neither writes inside a Git working tree: real records hold private text.
 */

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  ExamRefusal,
  manifestOf,
  parseKey,
  parseRecords,
  type ReplayScore,
  type SetFile,
  scoreReplay,
  sha256
} from './exam'

const MANIFEST = 'manifest.json'
const KEY = 'key.json'
const RECORDS = 'records'

export type Score = ReplayScore & {
  /** The fingerprint of the set that was scored. */
  readonly fingerprint: string
  /** The commit of the code that scored it. */
  readonly commit: string
  /** Whether that code had changes the commit does not hold. */
  readonly uncommittedChanges: boolean
}

/** The absolute path to write to, refused when it lies inside a Git working tree, through a link or not. */
function outsideGit(target: string): string {
  const path = resolve(target)
  let existing = path
  while (!existsSync(existing)) existing = dirname(existing)
  for (let folder = realpathSync(existing); ; folder = dirname(folder)) {
    if (existsSync(join(folder, '.git')))
      throw new ExamRefusal(`${path} is inside the Git working tree ${folder}: nothing is written there`)
    if (dirname(folder) === folder) return path
  }
}

function read(path: string, name: string): Buffer {
  try {
    return readFileSync(path)
  } catch {
    throw new ExamRefusal(`${name} cannot be read`)
  }
}

function namesIn(folder: string, name: string): string[] {
  try {
    return readdirSync(folder).sort()
  } catch {
    throw new ExamRefusal(`${name} cannot be read`)
  }
}

/** Writes a new set into `out`, which must be absent or an empty folder. Everything is read and checked first. */
export function freezeSet(input: { records: string; key: string; out: string }): { fingerprint: string; runs: number } {
  const out = outsideGit(input.out)
  const present = lstatSync(out, { throwIfNoEntry: false })
  if (present !== undefined && !(present.isDirectory() && readdirSync(out).length === 0))
    throw new ExamRefusal(`${out} already exists and is not an empty folder`)

  const keyBytes = read(input.key, input.key)
  const keyFile = statSync(input.key)
  const key = parseKey(keyBytes.toString('utf8'), input.key)

  const contents = new Map<string, Buffer>([[KEY, Buffer.from(`${JSON.stringify(key, null, 2)}\n`)]])
  for (const name of namesIn(input.records, input.records)) {
    if (!name.endsWith('.json')) continue
    const path = join(input.records, name)
    const file = statSync(path, { throwIfNoEntry: false })
    // The key may sit beside the records; it is not one of them.
    if (file !== undefined && file.dev === keyFile.dev && file.ino === keyFile.ino) continue
    const bytes = read(path, path)
    parseRecords(bytes.toString('utf8'), path)
    contents.set(`${RECORDS}/${name}`, bytes)
  }
  if (contents.size === 1) throw new ExamRefusal(`${input.records} holds no .json file of records`)

  const manifest = manifestOf([...contents].map(([path, bytes]) => ({ path, digest: sha256(bytes) })))
  mkdirSync(join(out, RECORDS), { recursive: true })
  for (const [path, bytes] of contents) writeFileSync(join(out, path), bytes, { flag: 'wx' })
  writeFileSync(join(out, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
  return { fingerprint: manifest.fingerprint, runs: contents.size - 1 }
}

function listedFiles(set: string): { files: SetFile[]; fingerprint: string } {
  const path = join(set, MANIFEST)
  let value: { files?: unknown; fingerprint?: unknown }
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new ExamRefusal(`${path} cannot be read as JSON`)
  }
  const files = Array.isArray(value?.files) ? (value.files as SetFile[]) : []
  // Only the key and the files of the records folder can be listed, so no entry reaches outside the set.
  const listed = (file: SetFile): boolean =>
    typeof file?.digest === 'string' &&
    typeof file.path === 'string' &&
    (file.path === KEY || /^records\/[^/\\]+\.json$/.test(file.path))
  if (!files.every(listed) || !files.some((f) => f.path === KEY) || typeof value.fingerprint !== 'string')
    throw new ExamRefusal(`${path} is not a set's file list`)
  return { files, fingerprint: value.fingerprint }
}

/** The set's files as their digests name them, or a refusal naming the first file that does not match. */
function readSet(set: string): { fingerprint: string; contents: Map<string, string> } {
  const { files, fingerprint } = listedFiles(set)
  const contents = new Map<string, string>()
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const bytes = read(join(set, file.path), file.path)
    if (sha256(bytes) !== file.digest) throw new ExamRefusal(`${file.path} does not match its digest`)
    contents.set(file.path, bytes.toString('utf8'))
  }
  for (const name of namesIn(join(set, RECORDS), RECORDS)) {
    if (name.endsWith('.json') && !contents.has(`${RECORDS}/${name}`))
      throw new ExamRefusal(`${RECORDS}/${name} is not in the set's file list`)
  }
  if (manifestOf(files).fingerprint !== fingerprint)
    throw new ExamRefusal(`${MANIFEST}: the fingerprint does not match the file list`)
  return { fingerprint, contents }
}

/** The commit this code is checked out at, and whether tracked files differ from it. */
function codeVersion(): { commit: string; uncommittedChanges: boolean } {
  // A caller's Git variables (a hook sets them) would point Git at another repository than the code's.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', import.meta.dir, ...args], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  try {
    return {
      commit: git('rev-parse', 'HEAD'),
      uncommittedChanges: git('status', '--porcelain', '--untracked-files=no') !== ''
    }
  } catch {
    throw new ExamRefusal('the commit of the code cannot be read, so the score could not name it')
  }
}

/** Scores a set and saves the score to `out`, a new file. */
export function scoreSet(input: { set: string; out: string }): Score {
  const out = outsideGit(input.out)
  if (lstatSync(out, { throwIfNoEntry: false }) !== undefined) throw new ExamRefusal(`${out} already exists`)
  const { fingerprint, contents } = readSet(input.set)
  const key = parseKey(contents.get(KEY) as string, KEY)
  const runs = [...contents].filter(([path]) => path !== KEY).map(([path, text]) => parseRecords(text, path))
  const score: Score = { fingerprint, ...codeVersion(), ...scoreReplay(runs, key) }
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, `${JSON.stringify(score, null, 2)}\n`, { flag: 'wx' })
  return score
}

const USAGE = `usage: exam-run.ts freeze --records <folder> --key <file> --out <folder>
       exam-run.ts score --set <folder> --out <file>`

function main(argv: string[]): void {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      records: { type: 'string' },
      key: { type: 'string' },
      set: { type: 'string' },
      out: { type: 'string' }
    }
  })
  const { records, key, set, out } = values
  if (positionals[0] === 'freeze' && records && key && out) {
    console.log(JSON.stringify(freezeSet({ records, key, out }), null, 2))
  } else if (positionals[0] === 'score' && set && out) {
    console.log(JSON.stringify(scoreSet({ set, out }), null, 2))
  } else throw new ExamRefusal(USAGE)
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
