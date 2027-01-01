/**
 * Where a draft lives: one file per tranche slug, on this machine, under the
 * run folder in a plan scope of its own (`harness/kernel/run-paths.ts`) — never
 * in the repository and never on the forge. A draft and its review rounds
 * survive a new chat on the same machine and do not follow anyone to another.
 *
 * Writing a slug that already has a draft replaces it, whole and atomically: a
 * reader sees the old draft or the new one, never a mix.
 */

import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths'
import { type PlanDraft, parsePlanDraft } from './draft'

const DRAFT_FILE = 'draft.json'

/** Exclusive across processes, released by SQLite even when the owner exits without closing. */
export function takePlanLock(
  runtimeDir: string,
  tranche: string,
  use: 'build' | 'correction' | 'write'
): (() => void) | null {
  const scope = { plan: tranche }
  ensureRunDir(runPath(runtimeDir, scope, { area: 'task' }), runtimeDir)
  const path = runPath(runtimeDir, scope, { area: 'task', file: `${use}-lock.sqlite` })
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
  const database = new DatabaseSync(path)
  try {
    database.exec('BEGIN IMMEDIATE')
  } catch (error) {
    database.close()
    // Node reports SQLite's result as errcode, while Bun uses the named SQLite code.
    const { errcode, code } = error as { errcode?: number; code?: string }
    if (errcode === 5 || code === 'SQLITE_BUSY') return null
    throw error
  }
  return () => database.close()
}

/** The one file holding the draft of `tranche`. */
export function draftFilePath(runtimeDir: string, tranche: string): string {
  return runPath(runtimeDir, { plan: tranche }, { area: 'task', file: DRAFT_FILE })
}

/** The stored form: keys in a fixed order at every level, two-space indent, one trailing newline. */
function storedForm(draft: PlanDraft): string {
  const ordered = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(ordered)
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, x]) => [k, ordered(x)])
      )
    }
    return v
  }
  return `${JSON.stringify(ordered(draft), null, 2)}\n`
}

/** Stores `draft`, replacing any draft of the same tranche. Returns the file written. */
export function writePlanDraft(runtimeDir: string, draft: PlanDraft): string {
  const file = draftFilePath(runtimeDir, draft.tranche)
  ensureRunDir(runPath(runtimeDir, { plan: draft.tranche }, { area: 'task' }), runtimeDir)
  const staging = `${file}.${process.pid}.tmp`
  writeFileSync(staging, storedForm(draft), { encoding: 'utf8', mode: 0o600 })
  renameSync(staging, file)
  return file
}

/** The stored draft of `tranche`, or `null` when none exists or the stored file is not a valid draft. */
export function readPlanDraft(runtimeDir: string, tranche: string): PlanDraft | null {
  let text: string
  try {
    text = readFileSync(draftFilePath(runtimeDir, tranche), 'utf8')
  } catch {
    return null
  }
  try {
    const parsed = parsePlanDraft(JSON.parse(text))
    return parsed.ok ? parsed.draft : null
  } catch {
    return null
  }
}

/** Read the drafts stored on this machine, using their actual tranche names. */
export function* readPlanDrafts(runtimeDir: string): Iterable<PlanDraft> {
  const folder = dirname(runPath(runtimeDir, { plan: 'example' }, { area: 'task' }))
  try {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9-]*$/.test(entry.name)) continue
      const draft = readPlanDraft(runtimeDir, entry.name)
      if (draft?.tranche === entry.name) yield draft
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
