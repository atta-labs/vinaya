// `vinaya commit-msg` — the `commit-msg` hook's invocation target.
//
// A git `commit-msg` hook receives exactly one parameter: the commit-message
// file's path (githooks(5)). The source keyword (`message`, `merge`, …) belongs
// to `prepare-commit-msg`, so a second argument, if a hook script forwards one,
// is never read here. This validates the message file's FIRST LINE against
// this repo's `Type(scope): Description` convention, or against the pattern
// `commits` in `vinaya.config.json` declares when the project has its own —
// never a staged diff, which is what `pre-commit`/`pre-push` validate instead.
//
// The type vocabulary is `@attalabs/process-vinaya`'s `COMMIT_TYPE_STYLE`/
// `COMMIT_TYPES` — the same list `checkForgeTitle` enforces on PR/Issue
// titles. One list, every call site (including this file's own error text);
// never a second copy here.
//
// A merge commit is skipped outright: its message is written by git itself
// (`Merge branch '…'`, `Merge commit '…' into …`), not by the person running
// the command. Git recognises it by the merge in progress — `MERGE_HEAD`
// exists while the hook runs — so that is what is checked, resolved with
// `git rev-parse --git-path` because `.git` is a file in a linked worktree.

import { isEntryPoint } from '@harness/kernel/gates/checks/entry-point.js'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import {
  COMMIT_TYPE_STYLE,
  COMMIT_TYPES,
  commitExample,
  commitLineMatches
} from '../../tools/task-contract/brief-validation'
import { loadConfig } from '../../integration/config/compose'

function mergeInProgress(): boolean {
  try {
    const marker = execFileSync('git', ['rev-parse', '--git-path', 'MERGE_HEAD'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return marker !== '' && existsSync(marker)
  } catch {
    return false
  }
}

/** The refused line with its type start-case and one space after the colon, when that alone makes it pass. */
export function correctedCommitMessage(line: string): string | null {
  const parts = /^\s*([A-Za-z]+)\s*(\([^)]*\))?\s*:\s*(\S.*)$/.exec(line)
  if (!parts) return null
  const [, type = '', scope = '', description = ''] = parts
  const known = COMMIT_TYPES.find((name) => name.toLowerCase() === type.toLowerCase())
  if (!known) return null
  const corrected = `${known}${scope.replace(/\s+/g, '').toLowerCase()}: ${description.charAt(0).toUpperCase()}${description.slice(1)}`
  return COMMIT_TYPE_STYLE.test(corrected) ? corrected : null
}

export function commitMsgCommand(args: string[]): void {
  const [messageFile] = args
  if (!messageFile) {
    process.stderr.write('Usage: vinaya-commit-msg <message-file>\n')
    process.exitCode = 2
    return
  }

  if (mergeInProgress()) return

  const firstLine = readFileSync(messageFile, 'utf-8').split('\n', 1)[0] ?? ''

  // A project that declares its own format is judged by it alone.
  const format = loadConfig()?.commits
  if (format) {
    if (commitLineMatches(format, firstLine)) return
    process.stderr.write(
      `vinaya commit-msg: "${firstLine}" doesn't match this project's commit format (\`commits\` in vinaya.config.json).\n` +
        `The first line must match the pattern: ${format.pattern}\n` +
        `Example: ${commitExample(format)}\n`
    )
    process.exitCode = 1
    return
  }

  if (COMMIT_TYPE_STYLE.test(firstLine)) return

  const corrected = correctedCommitMessage(firstLine)
  process.stderr.write(
    `vinaya commit-msg: "${firstLine}" doesn't match this repo's commit convention.\n` +
      'Expected `Type: Description` or `Type(scope): Description`, where Type is one of ' +
      `${COMMIT_TYPES.join(', ')} — start-case, a colon, a space, then the description.\n` +
      'Example: Fix(cli): Refuse a malformed commit message\n' +
      (corrected === null ? '' : `Yours passes as: ${corrected}\n`)
  )
  process.exitCode = 1
}

// Run as a program (`vinaya-commit-msg`): started through the shared program entry.
if (isEntryPoint(import.meta.url, 'commit-msg')) {
  const { runProgram } = await import('../../tools/program-entry.js')
  await runProgram('commit-msg', async (argv: string[]) => {
    commitMsgCommand(argv)
  })
}
