#!/usr/bin/env node
/**
 * Prints the repo-root-relative paths of every file
 * changed since the remote base, one per line, for the pre-push hook's
 * Biome step. Shares `resolveRemoteBase`/`changedFilesSinceRemoteBase` with
 * `pre-push-select-tests.ts` so "changed since the remote base" is
 * computed identically for both — never a second, hand-written `git diff`
 * in the generated shell that could quietly drift from the TypeScript one.
 *
 * A change git cannot be read for is a refusal (status 1, nothing on stdout), never an empty list: the hook
 * would read an empty list as "nothing changed". A first push from a repository with no base at all lists every
 * tracked file instead.
 */
import { execFileSync } from 'node:child_process'
import { changedFilesSinceRemoteBase, type ReadFailure } from '@harness/kernel/connectors/git/remote-base.js'
import { pushBase } from './push-base.js'

function trackedFiles(repoRoot: string): string[] {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env,
    maxBuffer: 64 * 1024 * 1024
  })
  return out.split('\0').filter(Boolean)
}

function main(): void {
  const repoRoot = process.cwd()
  const base = pushBase(repoRoot)
  if (base === null) {
    for (const file of trackedFiles(repoRoot)) process.stdout.write(`${file}\n`)
    return
  }
  const failure: ReadFailure = { failed: false }
  const files = changedFilesSinceRemoteBase(repoRoot, base, failure)
  if (failure.failed) {
    process.stderr.write(`vinaya pre-push: could not read the files changed since ${base}\n`)
    process.exitCode = 1
    return
  }
  for (const file of files) process.stdout.write(`${file}\n`)
}

main()
