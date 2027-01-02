/**
 * Where a draft lives: one file per tranche slug, on this machine, under the
 * run folder in a plan scope of its own (`harness/kernel/run-paths.ts`) — never
 * in the repository and never on the forge. A draft and its review rounds
 * survive a new chat on the same machine and do not follow anyone to another.
 *
 * Writing a slug that already has a draft replaces it, whole and atomically: a
 * reader sees the old draft or the new one, never a mix.
 *
 * Beside the draft, publication keeps a copy of what was approved, one file per
 * fingerprint (`keepApprovedPlan`), which a later draft never replaces.
 */

import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths'
import { type PlanDraft, parsePlanDraft } from './draft'

const DRAFT_FILE = 'draft.json'
const APPROVED_DIR = 'approved'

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

/** What was approved at one fingerprint, as publication keeps it on this machine. */
export type ApprovedPlan = {
  schemaVersion: 1
  tranche: string
  fingerprint: string
  /** When this version was first kept, as an ISO time. */
  keptAt: string
  /** The whole document the plan was cut from; `null` when it was cut from none. */
  document: string | null
  /** Each item of what was asked, with its task or the reason it was left out. */
  scope: PlanDraft['scope']
  tasks: Array<{ number: number; title: string; issue: number | null }>
}

/** The one file holding the approved copy of `tranche` at `fingerprint` (`sha256:<hex>`). */
export function approvedPlanPath(runtimeDir: string, tranche: string, fingerprint: string): string {
  const name = `${fingerprint.replace(/^sha256:/, '')}.json`
  return runPath(runtimeDir, { plan: tranche }, { area: 'task', file: `${APPROVED_DIR}/${name}` })
}

/** The kept copy in `file`, or `null` when there is none; throws when it cannot be read as one. */
function readApprovedPlan(file: string): ApprovedPlan | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  // The parser's own message can quote the file, which holds the document: it is never passed on.
  try {
    const kept = JSON.parse(text) as ApprovedPlan
    if (Array.isArray(kept.tasks)) return kept
  } catch {}
  throw new Error(`${file} is not a kept copy of a plan; move it aside`)
}

/**
 * Keeps the copy of `draft` approved at `fingerprint`, readable by its owner
 * only. A new fingerprint adds a file and touches no earlier one. A fingerprint
 * already kept gains only the Issue numbers the draft has recorded: a number it
 * holds is never cleared, and the file is rewritten only when one changes.
 * Throws when the copy cannot be read or written. The caller holds the plan's
 * write lock.
 */
export function keepApprovedPlan(runtimeDir: string, draft: PlanDraft, fingerprint: string): void {
  const file = approvedPlanPath(runtimeDir, draft.tranche, fingerprint)
  ensureRunDir(runPath(runtimeDir, { plan: draft.tranche }, { area: 'task', file: APPROVED_DIR }), runtimeDir)
  const kept = readApprovedPlan(file)
  const issueOf = new Map(draft.tasks.map((t) => [t.number, t.issue]))
  const next: ApprovedPlan =
    kept === null
      ? {
          schemaVersion: 1,
          tranche: draft.tranche,
          fingerprint,
          keptAt: new Date().toISOString(),
          document: draft.scopeDocument ?? null,
          scope: draft.scope,
          tasks: [...draft.tasks]
            .sort((a, b) => a.number - b.number)
            .map(({ number, title, issue }) => ({ number, title, issue }))
        }
      : { ...kept, tasks: kept.tasks.map((t) => ({ ...t, issue: issueOf.get(t.number) ?? t.issue })) }
  if (kept !== null && JSON.stringify(next) === JSON.stringify(kept)) return
  replaceFile(file, `${JSON.stringify(next, null, 2)}\n`)
}

/** Replaces `file` whole, readable by its owner only. */
function replaceFile(file: string, text: string): void {
  const staging = `${file}.${process.pid}.tmp`
  // A staging file an earlier process left would keep its own rights.
  rmSync(staging, { force: true })
  writeFileSync(staging, text, { encoding: 'utf8', mode: 0o600 })
  renameSync(staging, file)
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
  replaceFile(file, storedForm(draft))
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
