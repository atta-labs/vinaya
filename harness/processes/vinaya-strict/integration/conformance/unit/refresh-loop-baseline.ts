#!/usr/bin/env bun
/**
 * Rewrites, in place, the `sha256` of every entry already listed in the
 * scenario corpus's `baseline.loopSurface` whose file bytes changed. The
 * corpus is read and written as text and only the digest strings are
 * replaced, so no other byte moves: no reformatting, no added or removed
 * entries, and `baseline.commit` and `baseline.branch` stay as they are.
 * A second run with no change in between leaves the file byte-identical.
 *
 * Run it after a loop-module change and commit its result:
 *   bun harness/processes/vinaya-strict/integration/conformance/unit/refresh-loop-baseline.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CORPUS_REL, refreshLoopBaseline as refreshAt } from '@harness/workflow/tools/task-contract/generated-output'

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..', '..')
export { CORPUS_REL }
export const REFRESH_COMMAND =
  'bun harness/processes/vinaya-strict/integration/conformance/unit/refresh-loop-baseline.ts'

/** The corpus text with each listed loop module's digest replaced in place by its file's current digest. */
export function refreshLoopBaseline(corpusText: string, root: string = REPO_ROOT): string {
  return refreshAt(corpusText, root)
}

if (import.meta.main) {
  const corpusPath = join(REPO_ROOT, CORPUS_REL)
  const before = readFileSync(corpusPath, 'utf8')
  const after = refreshLoopBaseline(before)
  if (after !== before) writeFileSync(corpusPath, after)
  process.stdout.write(after === before ? 'loop baseline already current\n' : `refreshed ${CORPUS_REL}\n`)
}
