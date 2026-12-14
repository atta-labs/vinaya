import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { exclusiveCreateFile } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { ensureRunDir, runPath } from '@harness/kernel/run-paths'
import { DISPATCH_EFFORT_LEVELS } from '../dispatch/dispatch'
import { DISPATCH_AGENTS } from '../../../tools/task-contract/dispatch-task'

const identitySchema = z.object({
  tranche: z.string(),
  agent: z.enum(DISPATCH_AGENTS),
  model: z.string().min(1).optional(),
  effort: z.enum(DISPATCH_EFFORT_LEVELS).optional(),
  capacity: z.number().int().positive()
})

const taskSchema = z.object({
  id: z.string(),
  issue: z.number().int().positive(),
  dependsOn: z.array(z.string()),
  conflictsWith: z.array(z.string())
})

const recordSchema = identitySchema.extend({
  version: z.literal(1),
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  tasks: z.array(taskSchema)
})

export type BatchIdentity = z.infer<typeof identitySchema>
export type BatchTask = z.infer<typeof taskSchema>
export type BatchRecord = z.infer<typeof recordSchema>

export function batchRecordPath(runtimeDir: string, tranche: string): string {
  return runPath(runtimeDir, { batch: tranche }, { area: 'task', file: 'batch.json' })
}

/** A corrupt or unreadable record still occupies the batch slot. */
export function readBatchRecord(runtimeDir: string, tranche: string): BatchRecord | null {
  const path = batchRecordPath(runtimeDir, tranche)
  let fd: number
  try {
    lstatSync(path)
    ensureRunDir(runPath(runtimeDir, { batch: tranche }, { area: 'task' }), runtimeDir)
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }

  try {
    if (!fstatSync(fd).isFile()) throw new Error('expected a regular file')
    const record = recordSchema.parse(JSON.parse(readFileSync(fd, 'utf8')))
    if (record.tranche !== tranche) throw new Error('the stored tranche does not match its path')
    return record
  } catch (error) {
    throw new Error(
      `Cannot read the batch record at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  } finally {
    closeSync(fd)
  }
}

/** A held record represents a live batch for the tranche. */
export function existingBatch(runtimeDir: string, identity: BatchIdentity): BatchRecord | null {
  const record = readBatchRecord(runtimeDir, identity.tranche)
  if (
    record &&
    (record.agent !== identity.agent ||
      record.model !== identity.model ||
      record.effort !== identity.effort ||
      record.capacity !== identity.capacity)
  ) {
    throw new Error(`Tranche ${identity.tranche} already has live batch ${record.id} with different start options.`)
  }
  return record
}

export function recordBatch(runtimeDir: string, identity: BatchIdentity, tasks: BatchTask[]): BatchRecord {
  const record = recordSchema.parse({
    tranche: identity.tranche,
    agent: identity.agent,
    ...(identity.model === undefined ? {} : { model: identity.model }),
    ...(identity.effort === undefined ? {} : { effort: identity.effort }),
    capacity: identity.capacity,
    version: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    tasks
  })
  const path = batchRecordPath(runtimeDir, identity.tranche)
  const claim = exclusiveCreateFile(path, `${JSON.stringify(record, null, 2)}\n`, runtimeDir)
  if (claim.created) return record

  // Another starter linked its record first. Apply the same identity rule to its record.
  const winner = existingBatch(runtimeDir, identity)
  if (!winner) throw new Error(`The batch record for ${identity.tranche} disappeared during start.`)
  return winner
}
