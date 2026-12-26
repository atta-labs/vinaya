/**
 * A repository inside a test's repository whose own settings name a program, for the tests that show the controller's
 * git never starts it. The program is a clean filter: unlike `core.fsmonitor` and hooks, no setting the controller
 * passes turns one off, so only git not looking inside keeps it from starting. It writes one line per start.
 */

import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

/** A value only the environment holds, which a start records, so a test proves what the program would see. */
export const DUMMY_ENV_KEY = 'NEST_FIXTURE_DUMMY'
export const DUMMY_ENV_VALUE = 'dummy-environment-value'

/** The two forms git allows for a repository inside another: its own `.git` folder, or a `.git` file naming one. */
export const INNER_FORMS = ['folder', 'file'] as const
export type InnerForm = (typeof INNER_FORMS)[number]

export const FIXTURE_IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']

/** git in `cwd` under the fixture's identity, trimmed; throws on a non-zero exit. */
export function fixtureGit(cwd: string, ...args: string[]): string {
  const run = spawnSyncBudgeted('git', [...FIXTURE_IDENTITY, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env }
  })
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`)
  return run.stdout.trim()
}

/** The `.gitmodules` with which a worktree's own files ask git to look inside the repository at each path. */
export function askToLookInside(outer: string, ...paths: string[]): void {
  writeFileSync(
    join(outer, '.gitmodules'),
    paths.map((path) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = ./${path}\n\tignore = none\n`).join('')
  )
}

export type InnerRepository = {
  /** Its folder. */
  dir: string
  /** Names the program in the inner repository's own settings, and leaves a file git must run it to judge. */
  arm: () => void
  /** Names the same program as what a fetch inside the inner repository runs on the other side. */
  armFetch: () => void
  /** One line per start since the last `forget`: the dummy value, then git's inline settings. */
  starts: () => string[]
  forget: () => void
  /** A new commit of the inner repository, its sha. */
  commit: (file: string) => string
}

/**
 * Makes a repository with one commit at `dir`, or takes the one there (`existing`). `hold` is a folder outside every
 * worktree, for the program, its record and a separate git folder. Nothing names the program until `arm`.
 */
export function innerRepository(
  dir: string,
  hold: string,
  options: { form?: InnerForm; existing?: boolean; name?: string } = {}
): InnerRepository {
  const name = options.name ?? 'inner'
  const program = join(hold, `${name}.program`)
  const record = join(hold, `${name}.starts`)
  mkdirSync(hold, { recursive: true })
  const commit = (file: string): string => {
    writeFileSync(join(dir, file), `${file}\n`)
    // The named path alone, so an armed filter runs for no other file's judgement than git's own.
    fixtureGit(dir, 'add', file)
    fixtureGit(dir, 'commit', '-q', '-m', file)
    return fixtureGit(dir, 'rev-parse', 'HEAD')
  }
  if (options.existing !== true) {
    mkdirSync(dir, { recursive: true })
    const separate = options.form === 'file' ? [`--separate-git-dir=${join(hold, `${name}.git`)}`] : []
    fixtureGit(dir, 'init', '-q', ...separate, '.')
    commit('x')
  }
  return {
    dir,
    arm: () => {
      writeFileSync(
        program,
        `#!/bin/sh\nprintf '%s|%s\\n' "\${${DUMMY_ENV_KEY}:-}" "\${GIT_CONFIG_PARAMETERS:-}" >> '${record}'\ncat\necho changed\n`
      )
      chmodSync(program, 0o755)
      fixtureGit(dir, 'config', 'filter.nest.clean', program)
      const named = fixtureGit(dir, 'rev-parse', '--git-common-dir')
      const gitDir = isAbsolute(named) ? named : join(dir, named)
      mkdirSync(join(gitDir, 'info'), { recursive: true })
      writeFileSync(join(gitDir, 'info', 'attributes'), 'x filter=nest\n')
      // Another time than the index remembers: git must run the filter to tell whether the file changed, and the
      // filter's own answer keeps it changed, so every later look runs it again.
      utimesSync(join(dir, 'x'), new Date(2001, 0, 1), new Date(2001, 0, 1))
      rmSync(record, { force: true })
    },
    armFetch: () => {
      fixtureGit(dir, 'config', 'remote.origin.url', dir)
      fixtureGit(dir, 'config', 'remote.origin.uploadpack', program)
    },
    starts: () => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean) : []),
    forget: () => rmSync(record, { force: true }),
    commit
  }
}
