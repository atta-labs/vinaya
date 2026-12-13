import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CORPUS_REL } from '../../integration/conformance/unit/refresh-loop-baseline'

/** A throwaway git repository that holds a scenario corpus naming one loop file, for tests of generated output. */
export type GeneratedOutputRepo = {
  root: string
  git: (...args: string[]) => string
  write: (path: string, text: string) => void
  commit: (message: string, ...paths: string[]) => string
  cleanup: () => void
}

export const FIXTURE_LOOP_FILE = 'loop/a.ts'
export const FIXTURE_CORPUS_TEXT = `{\n  "baseline": {\n    "loopSurface": [\n      {\n        "path": "${FIXTURE_LOOP_FILE}",\n        "sha256": "${'0'.repeat(64)}"\n      }\n    ]\n  }\n}\n`

/** `config` is the repository's own `generatedOutputs` value on main; `null` writes none. */
export function makeGeneratedOutputRepo(
  config: unknown | null = { 'loop-scenario-baseline': [CORPUS_REL] }
): GeneratedOutputRepo {
  const root = mkdtempSync(join(tmpdir(), 'generated-output-repo-'))
  const git = (...args: string[]): string =>
    execFileSync(
      'git',
      ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  git('init', '-q', '-b', 'main')
  write('vinaya.config.json', `${JSON.stringify(config === null ? {} : { generatedOutputs: config }, null, 2)}\n`)
  write(CORPUS_REL, FIXTURE_CORPUS_TEXT)
  write(FIXTURE_LOOP_FILE, 'export const a = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  git('branch', 'origin/main')
  git('checkout', '-q', '-b', 'task/fixture/1')
  return {
    root,
    git,
    write,
    commit: (message, ...paths) => {
      git('add', '-A', '--', ...(paths.length > 0 ? paths : ['.']))
      git('commit', '-q', '-m', message)
      return git('rev-parse', 'HEAD').trim()
    },
    cleanup: () => rmSync(root, { recursive: true, force: true })
  }
}

/** Replaces `path` with a symlink, for the refusal of a non-regular output. */
export function replaceWithSymlink(repo: GeneratedOutputRepo, path: string, target: string): void {
  rmSync(join(repo.root, path))
  symlinkSync(target, join(repo.root, path))
}
