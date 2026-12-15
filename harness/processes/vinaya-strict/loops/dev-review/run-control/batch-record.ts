import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { exclusiveCreateFile, syncDirectory } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { type BatchScope, ensureRunDir, runPath } from '@harness/kernel/run-paths'
import { DISPATCH_EFFORT_LEVELS } from '../dispatch/dispatch'
import { DISPATCH_AGENTS } from '@harness/workflow/tools/task-contract/dispatch-task'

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
  repo: z.object({ owner: z.string(), repo: z.string() }),
  version: z.literal(1),
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  tasks: z.array(taskSchema)
})

export type BatchIdentity = z.infer<typeof identitySchema>
export type BatchTask = z.infer<typeof taskSchema>
export type BatchRecord = z.infer<typeof recordSchema>

export function batchRecordPath(runtimeDir: string, scope: BatchScope): string {
  return runPath(runtimeDir, scope, { area: 'task', file: 'batch.json' })
}

/** A concurrent reader can see a linked record before its publisher syncs the name. */
function syncBatchPath(path: string, runtimeDir: string): void {
  const root = resolve(runtimeDir)
  let directory = dirname(resolve(path))
  while (directory !== root) {
    syncDirectory(directory)
    directory = dirname(directory)
  }
  syncDirectory(root)
}

/** Before linking a record, finish syncing any runtime ancestors created by a concurrent starter. */
function syncRuntimeParents(runtimeDir: string): void {
  let directory = dirname(resolve(runtimeDir))
  for (;;) {
    try {
      syncDirectory(directory)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EACCES' || code === 'EPERM') return
      throw error
    }
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

function canonicalRepo(repo: BatchScope['repo']): BatchScope['repo'] {
  return { owner: repo.owner.toLowerCase(), repo: repo.repo.toLowerCase() }
}

/** A corrupt or unreadable record still occupies the batch slot. */
export function readBatchRecord(runtimeDir: string, scope: BatchScope): BatchRecord | null {
  const path = batchRecordPath(runtimeDir, scope)
  let fd: number
  try {
    lstatSync(path)
    ensureRunDir(dirname(path), runtimeDir)
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }

  try {
    if (!fstatSync(fd).isFile()) throw new Error('expected a regular file')
    const record = recordSchema.parse(JSON.parse(readFileSync(fd, 'utf8')))
    const repo = canonicalRepo(scope.repo)
    if (record.tranche !== scope.batch || record.repo.owner !== repo.owner || record.repo.repo !== repo.repo) {
      throw new Error('the stored repository or tranche does not match its path')
    }
    syncBatchPath(path, runtimeDir)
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
export function existingBatch(
  runtimeDir: string,
  repo: BatchScope['repo'],
  identity: BatchIdentity,
  capacityError?: string
): BatchRecord | null {
  const record = readBatchRecord(runtimeDir, { batch: identity.tranche, repo })
  if (
    record &&
    (record.agent !== identity.agent ||
      record.model !== identity.model ||
      record.effort !== identity.effort ||
      record.capacity !== identity.capacity)
  ) {
    throw new Error(
      [`Tranche ${identity.tranche} already has live batch ${record.id} with different start options.`, capacityError]
        .filter(Boolean)
        .join(' ')
    )
  }
  return record
}

export function recordBatch(
  runtimeDir: string,
  repo: BatchScope['repo'],
  identity: BatchIdentity,
  tasks: BatchTask[]
): BatchRecord {
  const record = recordSchema.parse({
    tranche: identity.tranche,
    repo: canonicalRepo(repo),
    agent: identity.agent,
    ...(identity.model === undefined ? {} : { model: identity.model }),
    ...(identity.effort === undefined ? {} : { effort: identity.effort }),
    capacity: identity.capacity,
    version: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    tasks
  })
  const path = batchRecordPath(runtimeDir, { batch: identity.tranche, repo })
  ensureRunDir(dirname(path), runtimeDir, true)
  syncRuntimeParents(runtimeDir)
  const claim = exclusiveCreateFile(path, `${JSON.stringify(record, null, 2)}\n`, runtimeDir)
  if (claim.created) {
    syncBatchPath(path, runtimeDir)
    return record
  }

  // Another starter linked its record first. Apply the same identity rule to its record.
  const winner = existingBatch(runtimeDir, repo, identity)
  if (!winner) throw new Error(`The batch record for ${identity.tranche} disappeared during start.`)
  return winner
}
