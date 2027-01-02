#!/usr/bin/env bun
/**
 * atta-labs/ui-pictures — a custom vinaya check: a vibe ship of a branch that
 * changes the user interface waits for pictures of a screen.
 *
 * It asks only when `VINAYA_VIBE_SHIP` is `1`, which the vibe check sets when it
 * judges the last commit alone. Otherwise it exits 0 before it calls git.
 *
 * A branch passes when no interface file differs from the merge base, when a
 * screen has its four pictures of those files as they are now, or when a commit
 * of the branch carries `UI-Pictures: none, <reason>` and no interface file has
 * changed since. `ui-pictures-take.ts` takes the pictures and reads the same
 * functions, so both agree on what the files are.
 *
 * Contract: one JSON line on stderr per finding, then exit 0 (pass) or 1.
 * Standalone: no import from the vinaya CLI's own source tree.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { join } from 'node:path'

const CHECK_NAME = 'atta-labs/ui-pictures'
export const SIGNAL = 'VINAYA_VIBE_SHIP'
export const SHOTS = ['light-phone', 'light-desktop', 'dark-phone', 'dark-desktop'] as const
export type Shot = (typeof SHOTS)[number]

export const TAKE_COMMAND = 'bun scripts/vinaya-checks/ui-pictures-take.ts <address>...'
export const HAND_OVER_COMMAND =
  'bun scripts/vinaya-checks/ui-pictures-take.ts --screen "<name>" --light-phone <file> --light-desktop <file> --dark-phone <file> --dark-desktop <file>'
export const LOOK_LIST = 'the list headed "Look at it rendered" in .agents/skills/ui-design-page/SKILL.md'

const APP_RE =
  /^apps\/vinaya-(?:brain|portal)\/(?:src|public)\/.+\.(?:tsx|jsx|css|js|svg|png|jpg|jpeg|webp|avif|gif|mp4)$/
const LIBRARY_RE = /^packages\/ui\/src\/.+\.(?:tsx|jsx|css|js|svg|png|jpg|jpeg|webp|avif|gif|mp4|ts)$/
const NEVER_RE = /(?:^|\/)(?:fixtures|testing|__tests__)\/|\.(?:test|spec)\.[^/]+$/

export function isInterfaceFile(path: string): boolean {
  return (APP_RE.test(path) || LIBRARY_RE.test(path)) && !NEVER_RE.test(path)
}

export function git(cwd: string, args: readonly string[], input?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    ...(input === undefined ? {} : { input })
  })
}

function tryGit(cwd: string, args: readonly string[]): string | null {
  try {
    return git(cwd, args).trim()
  } catch {
    return null
  }
}

const zList = (out: string): string[] => out.split('\0').filter(Boolean)

export function repositoryTop(cwd: string): string {
  return git(cwd, ['rev-parse', '--show-toplevel']).trim()
}

function resolveMergeBase(top: string): string {
  const explicit = process.env.BASE_SHA?.trim()
  for (const ref of [explicit, 'origin/main', 'main']) {
    if (!ref) continue
    const base = tryGit(top, ['merge-base', 'HEAD', ref])
    if (base) return base
  }
  throw new Error('Could not resolve the merge base from BASE_SHA, origin/main or main.')
}

/** An interface file and the hash git gives its present content, `null` when it is deleted. */
export type InterfaceFile = { path: string; hash: string | null }
export type InterfaceState = { base: string; files: InterfaceFile[]; fingerprint: string }

function presentHash(top: string, path: string): string | null {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(join(top, path))
  } catch {
    return null
  }
  // Git stores a link's target as its content; `hash-object <path>` would follow the link.
  if (stat.isSymbolicLink()) return git(top, ['hash-object', '--stdin'], readlinkSync(join(top, path))).trim()
  if (!stat.isFile()) return null
  return git(top, ['hash-object', '--', path]).trim()
}

/** The interface files that differ from the merge base, as the working tree holds them, and their fingerprint. */
export function interfaceState(top: string): InterfaceState {
  const base = resolveMergeBase(top)
  const tracked = zList(git(top, ['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=all', base, '--']))
  const untracked = zList(git(top, ['ls-files', '-z', '--others', '--exclude-standard']))
  const files = [...new Set([...tracked, ...untracked])]
    .filter(isInterfaceFile)
    .sort()
    .map((path) => ({ path, hash: presentHash(top, path) }))
  const fingerprint = createHash('sha256')
    .update(files.map((file) => `${file.path}\0${file.hash ?? 'deleted'}\n`).join(''))
    .digest('hex')
  return { base, files, fingerprint }
}

/** The folder of all pictures: inside git's shared folder, the same for every worktree and held by no commit. */
export function pictureStore(top: string): string {
  return join(git(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), 'vinaya-pictures')
}

export type Screen = { name: string; address?: string; files: Record<Shot, string> }
export type PictureRecord = { branch: string | null; updatedAt: string; screens: Screen[] }

export function readRecord(folder: string): PictureRecord | null {
  try {
    const record = JSON.parse(readFileSync(join(folder, 'record.json'), 'utf8')) as PictureRecord
    return Array.isArray(record.screens) ? record : null
  } catch {
    return null
  }
}

/** Every readable record of the store. */
export function allRecords(store: string): PictureRecord[] {
  try {
    return readdirSync(store).flatMap((name) => readRecord(join(store, name)) ?? [])
  } catch {
    return []
  }
}

/** The pictures of one screen that are absent or empty. */
function missingShots(folder: string, screen: Screen): Shot[] {
  return SHOTS.filter((shot) => {
    try {
      const stat = statSync(join(folder, screen.files[shot]))
      return !stat.isFile() || stat.size === 0
    } catch {
      return true
    }
  })
}

/** The commit trailer that says there is nothing to see: whether one counts, and why another does not. */
export function writtenReason(top: string, state: InterfaceState): { counts: boolean; problems: string[] } {
  const log = git(top, [
    'log',
    '--format=%H%x00%(trailers:key=UI-Pictures,valueonly,unfold,separator=%x1f)%x1e',
    `${state.base}..HEAD`
  ])
  const problems: string[] = []
  for (const entry of log.split('\x1e')) {
    const [commit = '', values = ''] = entry.trim().split('\0')
    if (!values) continue
    const short = commit.slice(0, 12)
    if (!values.split('\x1f').some((value) => /^none\s*,\s*\S/.test(value.trim()))) {
      problems.push(`commit ${short} has a UI-Pictures trailer with no reason; write "UI-Pictures: none, <reason>"`)
      continue
    }
    const held = new Map(
      zList(
        git(top, ['--literal-pathspecs', 'ls-tree', '-r', '-z', commit, '--', ...state.files.map((f) => f.path)])
      ).map((line) => {
        const [meta = '', path = ''] = line.split('\t')
        return [path, meta.split(' ')[2] ?? '']
      })
    )
    const later = state.files.filter((file) => (held.get(file.path) ?? null) !== file.hash)
    if (later.length === 0) return { counts: true, problems: [] }
    problems.push(
      `the reason in commit ${short} no longer counts: ${later.map((f) => f.path).join(', ')} changed after it`
    )
  }
  return { counts: false, problems }
}

/** The refusal of this branch, or `null` when it passes. */
export function judge(top: string): string | null {
  const state = interfaceState(top)
  if (state.files.length === 0) return null
  const folder = join(pictureStore(top), state.fingerprint)
  const screens = readRecord(folder)?.screens ?? []
  if (screens.some((screen) => missingShots(folder, screen).length === 0)) return null
  const reason = writtenReason(top, state)
  if (reason.counts) return null

  const missing =
    screens.length === 0
      ? [`no screen has pictures of these files as they are now; one screen needs ${SHOTS.join(', ')}`]
      : screens.map((screen) => `screen ${screen.name} lacks ${missingShots(folder, screen).join(', ')}`)
  return [
    'this vibe ship changes the user interface and no screen has its four pictures.',
    'Changed interface files:',
    ...state.files.map((file) => `- ${file.path}${file.hash === null ? ' (deleted)' : ''}`),
    'Missing:',
    ...[...missing, ...reason.problems].map((line) => `- ${line}`),
    `Take them with a local server of this worktree running: ${TAKE_COMMAND}`,
    `For a screen with no address of its own (behind a sign-in, an open dialog): ${HAND_OVER_COMMAND}`,
    'When there is nothing to see, say why in a commit of this branch, as a trailer: UI-Pictures: none, <reason>',
    `Then look at the screen against ${LOOK_LIST}.`
  ].join('\n')
}

function main(): void {
  if (process.env[SIGNAL] !== '1') return
  let message: string | null
  try {
    message = judge(repositoryTop(process.cwd()))
  } catch (error) {
    message = `the pictures could not be judged: ${(error as Error).message}`
  }
  if (message === null) return
  process.stderr.write(
    `${JSON.stringify({
      schema: 1,
      check: CHECK_NAME,
      severity: 'error',
      message,
      agent_recovery_prompt: `Take the pictures with \`${TAKE_COMMAND}\` and look at each one, or write why there is nothing to see as a "UI-Pictures: none, <reason>" commit trailer, then ship again.`
    })}\n`
  )
  process.exitCode = 1
}

if (import.meta.main) main()
