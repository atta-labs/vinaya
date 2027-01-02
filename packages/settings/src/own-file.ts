import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

// Where a developer's own file lies and whether it can be trusted. It is looked
// up at the primary checkout's root (the parent of the git common directory),
// never by walking up.

const GIT_TIMEOUT_MS = 5_000

export type OwnFile = {
  path: string
  /** Why the file cannot be trusted at all, or `null`. */
  unusable: string | null
  /** Why a file that would be trusted cannot be read, or `null`. */
  unreadable: string | null
  /** Why git could not be asked where this folder is, or `null`. */
  unasked: string | null
  linkedWorktree: boolean
  /** The file's text, when it could be read. */
  text: string | null
}

function gitPath(folder: string, flag: '--git-common-dir' | '--absolute-git-dir'): string | null {
  try {
    const raw = execFileSync('git', ['rev-parse', flag], {
      cwd: folder,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT_MS
    }).trim()
    return raw ? realpathSync(resolve(folder, raw)) : null
  } catch {
    return null
  }
}

/** The git common directory as the folders record it, for when git cannot be asked. Throws on an unreadable record. */
function commonDirOnDisk(folder: string): string | null {
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    const dotGit = join(dir, '.git')
    if (!existsSync(dotGit)) {
      if (dir === dirname(dir)) return null
      continue
    }
    if (lstatSync(dotGit).isDirectory()) return realpathSync(dotGit)
    const gitDir = resolve(
      dir,
      readFileSync(dotGit, 'utf-8')
        .replace(/^gitdir:/, '')
        .trim()
    )
    const shared = join(gitDir, 'commondir')
    return realpathSync(existsSync(shared) ? resolve(gitDir, readFileSync(shared, 'utf-8').trim()) : gitDir)
  }
}

/** Only git's own "no such path" answer means untracked: a question left unanswered never lets the file in. */
export function isTrackedByGit(root: string, fileName: string): boolean {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', `:(top,icase)${fileName}`], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT_MS
    })
    return true
  } catch (err) {
    return (err as { status?: number }).status !== 1
  }
}

/**
 * The primary checkout's root, where an own file lies or would be created, or
 * `null` when there is none or it cannot be found.
 */
export function ownFileRoot(folder: string): string | null {
  try {
    const common = gitPath(folder, '--git-common-dir') ?? commonDirOnDisk(folder)
    return common !== null && basename(common) === '.git' ? dirname(common) : null
  } catch {
    return null
  }
}

/** Whether git ignores `fileName` at `root`; `null` when git cannot say. */
export function isIgnoredByGit(root: string, fileName: string): boolean | null {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', fileName], { cwd: root, stdio: 'ignore', timeout: GIT_TIMEOUT_MS })
    return true
  } catch (err) {
    return (err as { status?: number }).status === 1 ? false : null
  }
}

/**
 * The own file for `folder`, or `null` when there is no file and no place for
 * one (no repository, or one without a primary checkout).
 */
export function findOwnFile(folder: string, fileName: string): OwnFile | null {
  const asked = gitPath(folder, '--git-common-dir')
  let common = asked
  const found = (
    path: string,
    unusable: string | null,
    text: string | null = null,
    unreadable: string | null = null
  ): OwnFile => ({
    path,
    unusable,
    unreadable,
    unasked: asked === null ? 'git could not say where the primary checkout is' : null,
    linkedWorktree: asked !== null && gitPath(folder, '--absolute-git-dir') !== asked,
    text
  })
  if (common === null) {
    try {
      common = commonDirOnDisk(folder)
    } catch {
      return found(fileName, 'the primary checkout could not be found')
    }
  }
  if (common === null || basename(common) !== '.git') return null
  const root = dirname(common)
  const path = join(root, fileName)
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return found(path, 'it is a link')
    if (!stat.isFile()) return found(path, 'it is not a regular file')
    // A tracked file is still read, so that what it would have set can be named.
    const text = readFileSync(path, 'utf-8')
    return found(path, isTrackedByGit(root, fileName) ? 'git tracks it' : null, text)
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    if (isTrackedByGit(root, fileName)) return found(path, 'git tracks it')
    return found(path, null, null, `cannot be read (${code ?? 'unknown error'})`)
  }
}
