#!/usr/bin/env bun
/**
 * atta-labs/no-binary-sources — a custom vinaya check that keeps every tracked
 * file text to git, unless an allowlist pattern with its reason covers it.
 *
 * Contract: emit one JSON line on stderr per finding via `emitCheckError`,
 * then exit 0 (pass) or 1 (findings or an undecidable state). The RUNNER
 * enforces the timeout. This file is standalone (no import from the vinaya
 * CLI's own source tree).
 *
 * Why: a file git classifies as binary drops out of every text tool this
 * repository's verification rests on. `git diff` shows `Bin … bytes` and no
 * lines, so a reviewer sees no diff; `git grep -n` answers `Binary file …
 * matches` with no line number; `--numstat` reports `-` for both counts. A
 * source file once held a NUL sentinel written as a literal control character,
 * and a duplicate helper in it survived several verification passes because
 * `git grep` could not show it. Writing the NUL as a `\u0000` escape gives the
 * same byte at runtime and keeps the file text.
 *
 * What it refuses, for every file `git ls-files` lists outside the allowlist:
 *   - a regular file that holds a zero byte anywhere (read with `lstat`, so a
 *     tracked link is never followed; a tracked path absent from the working
 *     tree is skipped);
 *   - a file a git attribute marks `binary`, asked of git in one batched
 *     `git check-attr --stdin -z binary` call, which hides a file from
 *     `git grep` exactly like a zero byte does.
 * Untracked files are never read.
 *
 * What it allows: the data file beside this script holds an `allowlist` of
 * globs, each with its reason. A glob may cover a folder of pictures by their
 * extension, so a picture added there later needs no new entry, while a text
 * file in that folder is still checked.
 */

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

type CheckError = {
  schema: 1
  check: string
  severity: 'error' | 'warning'
  message: string
  agent_recovery_prompt: string
  file?: string
  line?: number
}

export type AllowlistEntry = { glob: string; reason: string }
export type GuardData = { allowlist: AllowlistEntry[] }

/** Why git treats a file as binary: a zero byte in it, or a `binary` attribute on it. */
export type Cause = 'zero-byte' | 'attribute'
export type Offender = { file: string; cause: Cause }
/** The refused files, and how many regular files outside the allowlist were actually read. */
export type Outcome = { offenders: Offender[]; read: number }

const CHECK_NAME = 'atta-labs/no-binary-sources'
export const DATA_FILE = 'scripts/vinaya-checks/no-binary-sources.allowlist.json'

const ZERO = 0

export class Undecidable extends Error {
  constructor(
    message: string,
    readonly recovery: string,
    readonly file?: string
  ) {
    super(message)
  }
}

function emitCheckError(error: CheckError): void {
  process.stderr.write(`${JSON.stringify(error)}\n`)
}

/** Validate the data file's shape; throws `Undecidable` naming what is wrong. */
export function parseGuardData(text: string, file = DATA_FILE): GuardData {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new Undecidable(
      `${file} is not valid JSON: ${(error as Error).message}`,
      `Fix the JSON in ${file}, then re-run this check.`,
      file
    )
  }
  const allowlist =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).allowlist : undefined
  const keys = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.keys(raw) : []
  const entriesOk =
    Array.isArray(allowlist) &&
    allowlist.every(
      (e) =>
        e &&
        typeof e === 'object' &&
        !Array.isArray(e) &&
        typeof (e as AllowlistEntry).glob === 'string' &&
        (e as AllowlistEntry).glob.trim() !== '' &&
        typeof (e as AllowlistEntry).reason === 'string'
    )
  if (!entriesOk || keys.length !== 1) {
    throw new Undecidable(
      `${file} must be an object holding only an \`allowlist\` array of { glob, reason } entries, each glob a non-empty string.`,
      `Restore the shape of ${file}, then re-run this check.`,
      file
    )
  }
  const entries = allowlist as AllowlistEntry[]
  const reasonless = entries.filter((e) => e.reason.trim() === '').map((e) => e.glob)
  if (reasonless.length > 0) {
    throw new Undecidable(
      `${file} has an allowlist pattern with an empty reason: ${reasonless.join(', ')}.`,
      `Write in ${file} why each of these patterns may hold binary files, or remove the pattern.`,
      file
    )
  }
  return { allowlist: entries }
}

export function allowlisted(file: string, allowlist: AllowlistEntry[]): boolean {
  return allowlist.some((entry) => new Bun.Glob(entry.glob).match(file))
}

/** Whether the tracked path is a regular file holding a zero byte, or `undefined` when it is not read at all. */
export function holdsZeroByte(root: string, file: string): boolean | undefined {
  const absolute = join(root, file)
  let size: number
  try {
    const stat = lstatSync(absolute)
    if (!stat.isFile()) return undefined
    size = stat.size
  } catch {
    // Tracked but absent from the working tree (deleted, or a sparse checkout).
    return undefined
  }
  if (size === 0) return false
  return readFileSync(absolute).includes(ZERO)
}

/** Every given path whose `binary` git attribute is set, from one `git check-attr` call. */
export function attributeBinary(root: string, files: string[]): string[] {
  if (files.length === 0) return []
  let out: string
  try {
    out = execFileSync('git', ['check-attr', '--stdin', '-z', 'binary'], {
      cwd: root,
      input: files.map((f) => `${f}\0`).join(''),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'ignore']
    })
  } catch {
    throw new Undecidable(
      '`git check-attr` failed — the binary attribute of the tracked files could not be read.',
      'Run `git check-attr binary -- <file>` by hand to see the real error, fix the cause, and re-run this check.'
    )
  }
  const fields = out.split('\0')
  const marked: string[] = []
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === 'set') marked.push(fields[i] as string)
  }
  return marked
}

export function trackedFiles(root: string): string[] {
  let out: string
  try {
    out = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    throw new Undecidable(
      '`git ls-files` failed — the tracked files could not be listed.',
      'Run `git ls-files` by hand to see the real error, fix the cause, and re-run this check.'
    )
  }
  return out.split('\0').filter(Boolean)
}

/** Run the whole check over the repository at `root` with the given data. */
export function checkRepository(root: string, data: GuardData): Outcome {
  const files = trackedFiles(root).filter((file) => !allowlisted(file, data.allowlist))
  const offenders: Offender[] = []
  let read = 0
  for (const file of files) {
    const zero = holdsZeroByte(root, file)
    if (zero === undefined) continue
    read++
    if (zero) offenders.push({ file, cause: 'zero-byte' })
  }
  for (const file of attributeBinary(root, files)) offenders.push({ file, cause: 'attribute' })
  // A listing whose files are all absent (a sparse checkout) would pass without reading anything.
  if (files.length > 0 && read === 0) {
    throw new Undecidable(
      `git lists ${files.length} tracked file(s) outside the allowlist, but none is a regular file in the working tree, so none could be read.`,
      'Run this check in a full checkout of the repository, where the tracked files are present.'
    )
  }
  return { offenders, read }
}

function repositoryRoot(): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    throw new Undecidable(
      'Not inside a git repository — the tracked files could not be listed.',
      'Run this check from inside the repository checkout.'
    )
  }
}

function message(offender: Offender): { message: string; recovery: string } {
  if (offender.cause === 'zero-byte') {
    return {
      message: `${offender.file} holds a zero byte, so git treats it as binary: no reviewable diff, and no line numbers from \`git grep\`.`,
      recovery: `Write the zero byte in ${offender.file} as a \`\\u0000\` escape in source. Only if it is a real binary asset, add a pattern covering it to ${DATA_FILE} with its reason.`
    }
  }
  return {
    message: `${offender.file} is marked \`binary\` by a git attribute, so git treats it as binary even with no zero byte in it: no reviewable diff, and no line numbers from \`git grep\`.`,
    recovery: `Remove the \`binary\` attribute for ${offender.file} from the .gitattributes file that sets it. Only if it is a real binary asset, add a pattern covering it to ${DATA_FILE} with its reason.`
  }
}

function main(): void {
  let outcome: Outcome
  try {
    const root = repositoryRoot()
    let text: string
    try {
      text = readFileSync(join(root, DATA_FILE), 'utf8')
    } catch {
      throw new Undecidable(
        `${DATA_FILE} is missing.`,
        `Restore ${DATA_FILE} from the main branch, then re-run this check.`,
        DATA_FILE
      )
    }
    outcome = checkRepository(root, parseGuardData(text))
  } catch (error) {
    if (!(error instanceof Undecidable)) throw error
    emitCheckError({
      schema: 1,
      check: CHECK_NAME,
      severity: 'error',
      message: error.message,
      agent_recovery_prompt: error.recovery,
      ...(error.file ? { file: error.file } : {})
    })
    process.exit(1)
  }

  if (outcome.offenders.length === 0) {
    process.stdout.write(
      `${CHECK_NAME}: no tracked file outside the allowlist is binary to git (${outcome.read} files read).\n`
    )
    process.exit(0)
  }

  for (const offender of outcome.offenders) {
    const text = message(offender)
    emitCheckError({
      schema: 1,
      check: CHECK_NAME,
      severity: 'error',
      message: text.message,
      agent_recovery_prompt: text.recovery,
      file: offender.file
    })
  }
  process.exit(1)
}

if (import.meta.main) main()
