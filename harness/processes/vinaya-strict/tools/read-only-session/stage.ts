/**
 * A read-only copy of the code at one captured revision, in a scratch folder.
 *
 * A session given this copy and nothing else never reads an uncommitted edit of
 * the working tree and has no history or remote to reach. The copy is the
 * revision's own files, plus any extra read-only files the caller hands in,
 * all made non-writable; `remove` makes them writable again and deletes the
 * whole folder.
 */

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

export interface StagedRevision {
  /** The scratch folder of the session: the copy, and whatever else the session generates, all removed together. */
  readonly root: string
  /** The read-only copy of the revision's files, and of the extra files. */
  readonly dir: string
  /** The number of lines of a file of the copy, or `null` when the path is not a file of it. */
  lineCount(path: string): number | null
  /**
   * A file of the copy: its text, and the path it really has inside the copy, which differs from the path
   * asked for when a symbolic link stands on the way. `null` when the path is not a file of the copy.
   */
  readFile(path: string): StagedFile | null
  /** Removes the whole scratch folder; safe to call twice. */
  remove(): void
}

export interface StagedFile {
  /** Relative to the copy's folder, with forward slashes. */
  readonly path: string
  readonly text: string
}

/** One extra read-only file: a path relative to the copy's folder, and its text. */
export interface ExtraReadOnlyFile {
  readonly path: string
  readonly text: string
}

/** The number of lines of a text: a final newline ends the last line, it does not start another. */
export function countLines(text: string): number {
  if (text.length === 0) return 0
  const parts = text.split('\n')
  return text.endsWith('\n') ? parts.length - 1 : parts.length
}

/** The destination of an extra file inside `dir`, or the reason it is refused. */
function extraDestination(dir: string, path: string): string {
  if (path.length === 0 || isAbsolute(path) || path.includes('\0')) {
    throw new Error(`extra file ${JSON.stringify(path)} must be a relative path inside the copy`)
  }
  const destination = resolve(dir, path)
  if (!destination.startsWith(dir + sep)) {
    throw new Error(`extra file ${JSON.stringify(path)} climbs out of the copy`)
  }
  // A symlink the commit tracks must never carry an extra file out of the copy: refuse any link on the way.
  let walked = dir
  for (const part of path.split(/[\\/]/).slice(0, -1)) {
    walked = join(walked, part)
    let link = false
    try {
      link = lstatSync(walked).isSymbolicLink()
    } catch {
      break
    }
    if (link) throw new Error(`extra file ${JSON.stringify(path)} passes through a symbolic link`)
  }
  return destination
}

/**
 * Stages the files of `revision` of the repository at `repoRoot` into a new scratch folder, then writes
 * `extraFiles` beside them and makes the whole copy non-writable. An extra file that is absolute, climbs
 * out of the folder or names a path the revision already holds is refused, and nothing stays staged.
 */
export function stageRevision(
  repoRoot: string,
  revision: string,
  parent: string = tmpdir(),
  extraFiles: readonly ExtraReadOnlyFile[] = []
): StagedRevision {
  // A revision is a full object id: anything else, an option included, is never handed to git.
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error(`cannot stage revision ${revision}: not a full commit id`)
  const root = mkdtempSync(join(parent, 'read-only-session-'))
  const dir = join(root, 'code')
  const remove = (): void => {
    if (!existsSync(root)) return
    try {
      execFileSync('chmod', ['-R', 'u+w', root], { stdio: 'ignore' })
    } catch {
      // a folder that cannot be made writable is removed as far as it can be
    }
    rmSync(root, { recursive: true, force: true })
  }
  try {
    mkdirSync(dir)
    // The archive holds the revision's tracked files only; a failure of either side of the pipe fails the stage.
    execFileSync(
      'bash',
      [
        '-c',
        'set -o pipefail; git -C "$1" archive --format=tar "$2" | tar -x -C "$3"',
        'stage',
        repoRoot,
        revision,
        dir
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    )
    // The extra files are written before the copy is made non-writable.
    for (const extra of extraFiles) {
      const destination = extraDestination(dir, extra.path)
      let taken = false
      try {
        lstatSync(destination)
        taken = true
      } catch {
        // nothing at the path: it is free
      }
      if (taken) throw new Error(`extra file ${JSON.stringify(extra.path)} names a path the copy already holds`)
      mkdirSync(dirname(destination), { recursive: true })
      writeFileSync(destination, extra.text)
    }
    execFileSync('chmod', ['-R', 'a-w', dir], { stdio: 'ignore' })
  } catch (error) {
    remove()
    throw new Error(`cannot stage revision ${revision}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const readStaged = (path: string): StagedFile | null => {
    const file = resolve(dir, path)
    if (!file.startsWith(dir + sep)) return null
    try {
      // A tracked symlink is not a file of the revision's tree: refuse it, and any path through one that leaves.
      if (lstatSync(file).isSymbolicLink()) return null
      const real = realpathSync(file)
      const realDir = `${realpathSync(dir)}${sep}`
      if (!real.startsWith(realDir)) return null
      if (!statSync(file).isFile()) return null
      return { path: real.slice(realDir.length).split(sep).join('/'), text: readFileSync(file, 'utf8') }
    } catch {
      return null
    }
  }
  return {
    root,
    dir,
    lineCount(path) {
      const file = readStaged(path)
      return file === null ? null : countLines(file.text)
    },
    readFile: readStaged,
    remove
  }
}
