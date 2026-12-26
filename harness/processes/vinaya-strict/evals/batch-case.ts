/**
 * The batch case: four small tasks on one fixed base commit of this
 * repository, with a known right answer (`batch-case/`). `case.json` names
 * each task, its edges, the file holding its task Issue text, its known
 * solution and its hidden test, and the known content of every file two
 * solutions both change. Solutions and hidden tests are stored as `.txt`, so
 * no type check, linter or test runner of this repository reads them as source.
 *
 * The case measures no model and is compared with nothing, so no suite
 * registry and no freeze record lists it. This module only reads it; nothing
 * here writes to a repository.
 */

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const BATCH_CASE_DIR = resolve(import.meta.dir, 'batch-case')

/** The stand-in agent's program, which `installStandInAgent` puts on a run's `PATH`. */
export const STAND_IN_PROGRAM = resolve(import.meta.dir, 'batch-stand-in.ts')

/** File contents by repository path. */
export type FileSet = Readonly<Record<string, string>>

export interface BatchTask {
  /** The task's number in the tranche; `dependsOn` names these numbers. */
  number: number
  title: string
  dependsOn: number[]
  /** The task's one objective, word for word as its Issue text states it. */
  objective: string
  /** The task Issue body. */
  text: string
  /** The files of the known solution; `null` for the task that pauses and never lands. */
  solution: FileSet | null
  hiddenTest: { path: string; content: string } | null
}

export interface BatchCase {
  tranche: string
  baseCommit: string
  tasks: BatchTask[]
  /** The known content of a file that two solutions change, with both in. */
  resolved: FileSet
}

interface StoredTask extends Omit<BatchTask, 'text' | 'solution' | 'hiddenTest'> {
  text: string
  solution: Record<string, string> | null
  hiddenTest: { path: string; file: string } | null
}

interface StoredCase {
  tranche: string
  baseCommit: string
  tasks: StoredTask[]
  resolved: Record<string, string>
}

/** Reads the case in `dir`, with every file it names read in place of its name. */
export function loadBatchCase(dir: string = BATCH_CASE_DIR): BatchCase {
  const read = (file: string) => readFileSync(join(dir, file), 'utf8')
  const files = (named: Record<string, string>): FileSet =>
    Object.fromEntries(Object.entries(named).map(([path, file]) => [path, read(file)]))
  const stored = JSON.parse(read('case.json')) as StoredCase
  return {
    tranche: stored.tranche,
    baseCommit: stored.baseCommit,
    tasks: stored.tasks.map((task) => ({
      ...task,
      text: read(task.text),
      solution: task.solution && files(task.solution),
      hiddenTest: task.hiddenTest && { path: task.hiddenTest.path, content: read(task.hiddenTest.file) }
    })),
    resolved: files(stored.resolved)
  }
}

const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * Writes the stand-in agent into `binDir` as a program named `claude`, with a
 * file beside it naming the case's folder: a run passes the agent no variable
 * of its own, so the program reads the case's location from beside itself. A
 * run that finds `binDir` first on `PATH` launches it in place of Claude.
 */
export function installStandInAgent(binDir: string, caseDir: string = BATCH_CASE_DIR): string {
  mkdirSync(binDir, { recursive: true })
  const program = join(binDir, 'claude')
  writeFileSync(join(binDir, 'claude.case'), `${caseDir}\n`)
  writeFileSync(
    program,
    `#!/bin/sh\nVINAYA_STAND_IN_CASE_FILE="$(dirname "$0")/claude.case" exec ${quoted(process.execPath)} ${quoted(STAND_IN_PROGRAM)} "$@"\n`
  )
  chmodSync(program, 0o755)
  return program
}
