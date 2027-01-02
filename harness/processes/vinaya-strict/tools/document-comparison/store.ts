/**
 * What a comparison leaves behind: one file per comparison under the repository's runtime folder, never in the
 * repository. A comparison is written as unfinished before its session starts, so one whose process is killed
 * stays unfinished; its own file is then replaced whole with what came of it. No comparison writes over the
 * file of another.
 */

import { randomUUID } from 'node:crypto'
import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureRunDir } from '@harness/kernel/run-paths'
import type { ReadOnlySessionAgent } from '../read-only-session/session'
import type { Comparison } from './answer'

export const COMPARISONS_FOLDER = 'document-comparisons'

/** One decision the caller hands in: why an item was left out, a cancelled task or a ruling on a task. */
export interface HandedDecision {
  kind: 'left-out' | 'cancelled' | 'ruling'
  /** What it is about: the item or the task. */
  subject: string
  text: string
}

interface ComparisonFacts {
  schemaVersion: 1
  id: string
  tranche: string
  /** The fingerprint of the kept version that holds the document. */
  fingerprint: string
  commit: string
  /** When the comparison started, as an ISO time. */
  date: string
  agent: ReadOnlySessionAgent
  /** The model the agent says ran, else the one asked for; `null` when neither is known. */
  model: string | null
}

export type ComparisonResult = ComparisonFacts &
  (
    | { status: 'unfinished'; reason: string; detail: string }
    | {
        status: 'complete'
        items: readonly { id: string; item: string }[]
        decisions: readonly (HandedDecision & { id: string })[]
        answers: Comparison['items']
        falseSentences: Comparison['falseSentences']
        extraItems: Comparison['extraItems']
      }
  )

/** A new comparison's id: its start time and a random part, so two never share a file. */
export function comparisonId(date: Date): string {
  return `${date.toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
}

export function comparisonPath(runtimeDir: string, id: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(id)) throw new Error(`${JSON.stringify(id)} is not a comparison id`)
  return join(runtimeDir, COMPARISONS_FOLDER, `${id}.json`)
}

/** Writes `result` whole beside its file and returns the staging file's name; readable by its owner only. */
function staged(runtimeDir: string, result: ComparisonResult): { staging: string; file: string } {
  const file = comparisonPath(runtimeDir, result.id)
  ensureRunDir(join(runtimeDir, COMPARISONS_FOLDER), runtimeDir)
  const staging = `${file}.${process.pid}.tmp`
  rmSync(staging, { force: true })
  writeFileSync(staging, `${JSON.stringify(result, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  return { staging, file }
}

/** Creates the file of a new comparison; throws when one of that id exists, which is left as it was. */
export function createComparison(runtimeDir: string, result: ComparisonResult): string {
  const { staging, file } = staged(runtimeDir, result)
  try {
    linkSync(staging, file)
  } finally {
    rmSync(staging, { force: true })
  }
  return file
}

/** Replaces the file of the comparison that created it with what came of it. */
export function finishComparison(runtimeDir: string, result: ComparisonResult): string {
  const { staging, file } = staged(runtimeDir, result)
  renameSync(staging, file)
  return file
}

export function readComparison(runtimeDir: string, id: string): ComparisonResult {
  return JSON.parse(readFileSync(comparisonPath(runtimeDir, id), 'utf8')) as ComparisonResult
}
