import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import type { StepNodeResult } from '@attalabs/vinaya-engine'
import {
  type CheckpointCommit,
  CheckpointCorruptError,
  type CheckpointProvenance,
  SqliteCheckpointer
} from './sqlite-checkpointer'

// The execution round as checkpoint authority, and the agent in checkpoint provenance. Other runner code reads the
// execution round and the recorded agent through these functions and never changes the checkpoint format itself.
//
// The execution round lives in the result of the step that advances it, under the graph's existing `results`
// channel (the executor's state schema is fixed, so there is no top-level field): a mechanical step carries it in its
// `stderr`, which no reader of the step's own `stdout` sees and which the executor's narrowing keeps whole. Recovery reads it from the
// effective resumed state, which includes the pending writes LangGraph keeps apart from full checkpoints, never
// from the last full checkpoint's results alone.

/** The vendor a run was started with. A checkpoint is only ever resumed on the same one. */
export type CheckpointAgent = 'claude' | 'codex'

/** The execution round as the advancing step records it inside its own result. */
export interface ExecutionRoundRecord {
  /** The round the run is in once this step has completed. */
  round: number
  /** The step id that advanced the round; nothing else increments it. */
  advancedBy: string
}

/** The results a run would continue from on resume: the last full checkpoint plus its committed pending writes. */
export interface EffectiveResumedState {
  results: Readonly<Record<string, StepNodeResult>>
  /** The checkpoint id these results were read at, for the control-store mirror's key. */
  checkpointId: string
}

/**
 * Checkpoint provenance including the agent and the reasoning effort; each is null on a checkpoint written before it
 * was recorded.
 */
export interface AgentCheckpointProvenance extends CheckpointProvenance {
  agent: CheckpointAgent | null
  effort: string | null
}

/** The control-store mirror of the execution round, written after the checkpoint commits. The checkpoint wins. */
export interface ExecutionRoundMirror {
  repository: string
  task: number
  threadId: string
  checkpointId: string
  round: number
}

const isAgent = (value: unknown): value is CheckpointAgent => value === 'claude' || value === 'codex'

/** Encodes `record` into the advancing step's `stderr`, so the executor stores it under `results` with the step. */
export function encodeExecutionRound(record: ExecutionRoundRecord): string {
  if (!Number.isInteger(record.round) || record.round < 1) throw new Error(`not an execution round: ${record.round}`)
  return JSON.stringify({ executionRound: { round: record.round, advancedBy: record.advancedBy } })
}

/** The execution round one step's recorded output carries, or null when it carries none. */
export function decodeExecutionRound(text: string): ExecutionRoundRecord | null {
  if (!text.startsWith('{"executionRound"')) return null
  try {
    const parsed = (JSON.parse(text) as { executionRound?: { round?: unknown; advancedBy?: unknown } }).executionRound
    return typeof parsed?.round === 'number' &&
      Number.isInteger(parsed.round) &&
      parsed.round >= 1 &&
      typeof parsed.advancedBy === 'string'
      ? { round: parsed.round, advancedBy: parsed.advancedBy }
      : null
  } catch {
    return null
  }
}

/**
 * The execution round recorded in `state`, or null when no step has recorded one yet. The round never moves back, so
 * of the records the steps carry, the highest is the one the run is in.
 */
export function readExecutionRound(state: Pick<EffectiveResumedState, 'results'>): ExecutionRoundRecord | null {
  let found: ExecutionRoundRecord | null = null
  for (const result of Object.values(state.results)) {
    if (result === null || typeof result !== 'object' || result.kind !== 'mechanical') continue
    const record = typeof result.stderr === 'string' ? decodeExecutionRound(result.stderr) : null
    if (record !== null && (found === null || record.round > found.round)) found = record
  }
  return found
}

/** The effective resumed state of `threadId` on an open saver, pending writes included; null with no checkpoint. */
export async function readEffectiveResumedStateFrom(
  saver: Pick<SqliteCheckpointer, 'effectiveResults'>,
  threadId: string
): Promise<EffectiveResumedState | null> {
  const effective = await saver.effectiveResults(threadId)
  if (effective === undefined) return null
  return { checkpointId: effective.checkpointId, results: effective.results as Record<string, StepNodeResult> }
}

/** Reads the effective resumed state of `threadId`, pending writes included; throws when it has no checkpoint. */
export async function readEffectiveResumedState(
  checkpointPath: string,
  threadId: string
): Promise<EffectiveResumedState> {
  const saver = new SqliteCheckpointer({ path: checkpointPath, revision: 'unknown' })
  try {
    const state = await readEffectiveResumedStateFrom(saver, threadId)
    if (state === null) throw new Error(`the checkpoint file ${checkpointPath} holds no checkpoint of ${threadId}`)
    return state
  } finally {
    saver.close()
  }
}

/**
 * Writes the control-store mirror once the saver's database write has succeeded, through `write` (the control
 * store's own writer). A failure throws: it is a required write, and the caller pauses progression without
 * re-running the committed transition.
 */
export function writeExecutionRoundMirror(
  mirror: ExecutionRoundMirror,
  write: (mirror: ExecutionRoundMirror) => void
): void {
  write(mirror)
}

/**
 * The saver's `onCommit` that mirrors the execution round: after each committed write that carries a round other
 * than the one last mirrored for its thread, it writes the mirror. A failed write throws to the saver, which keeps
 * it for the run's persistence barrier.
 */
export function mirrorExecutionRoundOnCommit(
  identity: { repository: string; task: number },
  write: (mirror: ExecutionRoundMirror) => void
): (commit: CheckpointCommit) => void {
  const mirrored = new Map<string, number>()
  return (commit) => {
    const record = readExecutionRound({ results: commit.results as Record<string, StepNodeResult> })
    if (record === null || mirrored.get(commit.threadId) === record.round) return
    writeExecutionRoundMirror(
      { ...identity, threadId: commit.threadId, checkpointId: commit.checkpointId, round: record.round },
      write
    )
    mirrored.set(commit.threadId, record.round)
  }
}

/**
 * The provenance of the latest checkpoint of `threadId`, including the agent it was started with; null when the file
 * or the thread has no checkpoint. Read-only: a file written before the agent was recorded is read as it stands, its
 * agent null, and is never migrated by the read. A file it cannot read raises `CheckpointCorruptError`.
 */
export function readAgentProvenance(checkpointPath: string, threadId: string): AgentCheckpointProvenance | null {
  if (!existsSync(checkpointPath)) return null
  let db: Database
  try {
    db = new Database(checkpointPath, { readonly: true })
  } catch (error) {
    throw new CheckpointCorruptError(checkpointPath, error)
  }
  try {
    const columns = new Set(
      db
        .query<{ name: string }, []>('PRAGMA table_info(checkpoints)')
        .all()
        .map((column) => column.name)
    )
    if (columns.size === 0) return null
    const optional = (name: string) => (columns.has(name) ? name : `NULL AS ${name}`)
    const row = db
      .query<
        {
          revision: string
          model: string
          format_version: number | null
          runtime_version: string | null
          agent: string | null
          effort: string | null
        },
        [string]
      >(
        `SELECT revision, model, ${optional('format_version')}, ${optional('runtime_version')}, ${optional('agent')}, ${optional('effort')}
         FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = '' ORDER BY checkpoint_id DESC LIMIT 1`
      )
      .get(threadId)
    if (!row) return null
    return {
      revision: row.revision,
      model: row.model,
      formatVersion: row.format_version,
      runtimeVersion: row.runtime_version,
      agent: isAgent(row.agent) ? row.agent : null,
      effort: row.effort ?? null
    }
  } catch (error) {
    throw error instanceof CheckpointCorruptError ? error : new CheckpointCorruptError(checkpointPath, error)
  } finally {
    db.close()
  }
}

/** The vendor session a resume of a step would continue, and the agent that started it. */
export interface StoredSession {
  sessionId: string
  /** Null when nothing in the file names the agent: proof of no other agent. */
  agent: CheckpointAgent | null
}

/** SQL for one value of a JSON blob column, null for a blob that is not JSON, so SQLite picks the rows itself. */
const jsonAt = (column: string): string =>
  `CASE WHEN type = 'json' AND json_valid(CAST(${column} AS TEXT)) THEN json_extract(CAST(${column} AS TEXT), ?) END`

/**
 * The session `stepId` of `threadId` would resume, pending writes included, and the agent that started it; null when
 * none is stored. A later agent's rows hold the id too, so the owner is the first proof of it: the agent of a write
 * that recorded it, else of the earliest checkpoint row that holds it. An id only an unnamed pending write holds is
 * the agent's of the row that write applies to, and is recorded on the write here: the resume that follows puts the id
 * into a row of its own agent, which must not read as the owner later.
 */
export function settleStoredSession(checkpointPath: string, threadId: string, stepId: string): StoredSession | null {
  if (!existsSync(checkpointPath)) return null
  let db: Database | undefined
  try {
    db = new Database(checkpointPath, { readwrite: true })
    const has = (table: 'checkpoints' | 'writes') =>
      db!
        .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
        .all()
        .some((column) => column.name === 'agent')
    const rowAgents = has('checkpoints')
    const writeAgents = has('writes')
    const inRow = `$.channel_values.sessions."${stepId}"`
    const inWrite = `$."${stepId}"`
    const latest = db
      .query<{ checkpoint_id: string; agent: string | null; session: unknown }, [string, string]>(
        `SELECT checkpoint_id, ${rowAgents ? 'agent' : 'NULL AS agent'}, ${jsonAt('checkpoint')} AS session
         FROM checkpoints WHERE thread_id = ?2 AND checkpoint_ns = '' ORDER BY checkpoint_id DESC LIMIT 1`
      )
      .get(inRow, threadId)
    if (!latest) return null
    const pending = db
      .query<{ session: unknown }, [string, string, string]>(
        `SELECT ${jsonAt('value')} AS session FROM writes
         WHERE thread_id = ?2 AND checkpoint_ns = '' AND checkpoint_id = ?3 AND channel = 'sessions'
         ORDER BY task_id, idx`
      )
      .all(inWrite, threadId, latest.checkpoint_id)
    let sessionId = latest.session
    for (const write of pending) if (typeof write.session === 'string') sessionId = write.session
    if (typeof sessionId !== 'string') return null

    if (writeAgents) {
      const written = db
        .query<{ agent: string }, [string, string, string]>(
          `SELECT agent FROM writes
           WHERE thread_id = ?1 AND checkpoint_ns = '' AND channel = 'sessions' AND agent IS NOT NULL
             AND ${jsonAt('value').replace('?', '?2')} = ?3
           ORDER BY checkpoint_id LIMIT 1`
        )
        .get(threadId, inWrite, sessionId)
      if (written && isAgent(written.agent)) return { sessionId, agent: written.agent }
    }
    const holds = `checkpoints WHERE thread_id = ?1 AND checkpoint_ns = '' AND ${jsonAt('checkpoint').replace('?', '?2')} = ?3`
    if (rowAgents) {
      const first = db
        .query<{ agent: string }, [string, string, string]>(
          `SELECT agent FROM ${holds} AND agent IS NOT NULL ORDER BY checkpoint_id LIMIT 1`
        )
        .get(threadId, inRow, sessionId)
      if (first && isAgent(first.agent)) return { sessionId, agent: first.agent }
    }
    // A row without an agent holds it: the file predates the record, so nothing names another agent.
    const held = db
      .query<object, [string, string, string]>(`SELECT 1 FROM ${holds} LIMIT 1`)
      .get(threadId, inRow, sessionId)
    if (held || !isAgent(latest.agent)) return { sessionId, agent: null }
    if (!writeAgents) db.run('ALTER TABLE writes ADD COLUMN agent TEXT')
    db.query(
      `UPDATE writes SET agent = ?1
       WHERE thread_id = ?2 AND checkpoint_ns = '' AND checkpoint_id = ?3 AND channel = 'sessions' AND agent IS NULL`
    ).run(latest.agent, threadId, latest.checkpoint_id)
    return { sessionId, agent: latest.agent }
  } catch (error) {
    throw new CheckpointCorruptError(checkpointPath, error)
  } finally {
    db?.close()
  }
}
