/**
 * The completion of a body a command writes to the code host: a pull request linked to a task takes that task's
 * summary, read once; one linked to none keeps its author's plain summary, else gets a sentence from its title.
 */

import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
import { findCredentialPatterns } from '@harness/kernel/isolation/worker-boundary'
import { REGION_PREFIXES } from '../legacy-markers'
import { quietRepositoryTracker, type TrackerSource } from '../task-contract/forge/task-tracker'
import {
  type CompletedBody,
  completeBody,
  completeTaskBody,
  readLinkedTask,
  unlinkedPreamble,
  unreadableTaskReason
} from '@harness/workflow/loops/dev-review/v2/pull-request-summary'

/** `body` completed for a command's write, or why nothing may be written. */
export async function completeForWriting(
  body: string,
  title: string | null,
  source: TrackerSource = quietRepositoryTracker
): Promise<CompletedBody> {
  const { issue } = extractIssue(body, REGION_PREFIXES)
  let completed: CompletedBody
  if (issue === null) completed = completeBody(body, unlinkedPreamble(body, title ?? ''))
  else {
    try {
      const task = await readLinkedTask(async () => {
        const found = await (await source()).getTask(String(issue))
        return found === null ? null : { title: found.title, body: found.body ?? '' }
      })
      completed = completeTaskBody(body, task)
    } catch (error) {
      return { ok: false, reason: unreadableTaskReason(error) }
    }
  }
  if (!completed.ok) return completed
  const found = [
    ...(title === null ? [] : findCredentialPatterns(title, 'the proposed PR title')),
    ...findCredentialPatterns(completed.body, 'the proposed PR body')
  ]
  return found.length === 0
    ? completed
    : {
        ok: false,
        reason: `credential-scan: recognized credential pattern(s): ${found.map((f) => f.pattern).join(', ')}`
      }
}

/** `args` with every body flag replaced by a file holding exactly `body`; `cleanup` removes the file. */
export function withBodyArguments(args: string[], body: string): { args: string[]; cleanup: () => void } {
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (a === '--body-file' || a === '-F' || a === '--body' || a === '-b') i++
    else if (!a.startsWith('--body-file=') && !a.startsWith('--body=')) rest.push(a)
  }
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-body-'))
  const path = join(dir, 'body.md')
  writeFileSync(path, body, 'utf8')
  return { args: [...rest, '--body-file', path], cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}
