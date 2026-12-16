import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readOtlpDocument } from '@attalabs/vinaya-log-sdk/reader'
import { connect, defaultRuntimeDir, type LogHandle, repoSegment } from '@attalabs/vinaya-log-sdk/writer'
import { resolveOriginRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { repoRoot } from '@harness/kernel/connectors/git/diff-evidence'
import { syncDirectory } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { processLocalCopyPlace } from '@harness/kernel/log/log-sink'
import { isSafeRepoSegment, runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import { loadConfigChecked } from '@harness/workflow/integration/config/compose'
import { createForgeSource } from '@harness/workflow/tools/sources/forge-adapter'
import { DISPATCH_EFFORT_LEVELS, DISPATCH_EFFORT_REFUSAL } from '../dispatch/dispatch'
import { type BatchLogDelivery, createDefaultBatchController } from './batch-controller'
import type { BatchRecord } from './batch-record'
import { startBatch } from './batch-start'

type BatchRunInput = {
  tranche: string
  agent: 'claude' | 'codex'
  model?: string | undefined
  effort?: string | undefined
  capacity?: number
}

export async function resolveBatchRepo() {
  const resolved = await resolveOriginRepo()
  if (!resolved || !isSafeRepoSegment(resolved.owner) || !isSafeRepoSegment(resolved.repo)) {
    throw new Error('Cannot resolve a GitHub repository for this batch.')
  }
  const repo = { owner: resolved.owner.toLowerCase(), repo: resolved.repo.toLowerCase() }
  const target = process.env.VINAYA_REPO
  if (target && target.toLowerCase() !== `${repo.owner}/${repo.repo}`) {
    throw new Error(
      'VINAYA_REPO does not match the checkout origin. Run the batch command from the target repository checkout.'
    )
  }
  return repo
}

/** A transition uses a fresh SDK writer, so its first segment is the receipt for its one event. */
export function batchLogRecordExists(
  folder: string,
  repository: string | undefined,
  batchId: string,
  writerId: string
): boolean {
  const uuid = /^[0-9a-f-]{36}$/i
  if (!uuid.test(batchId) || !uuid.test(writerId)) return false
  const directory = join(folder, repoSegment(repository))
  const path = join(directory, `${batchId}~${writerId}~000000000000.logs.jsonl`)
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  try {
    if (!fstatSync(fd).isFile()) return false
    const line = readFileSync(fd, 'utf8')
    if (
      !line.endsWith('\n') ||
      !readOtlpDocument(JSON.parse(line), path)?.some((event) => event.writerId === writerId)
    ) {
      return false
    }
    fsyncSync(fd)
    syncDirectory(directory)
    return true
  } finally {
    closeSync(fd)
  }
}

/** Start or continue the checkout's batch. The Log handle follows the batch's stored identity. */
export async function runBatch(input: BatchRunInput, hooks: { onRecord?: (record: BatchRecord) => void } = {}) {
  let log: LogHandle | undefined
  let repo: Awaited<ReturnType<typeof resolveBatchRepo>> | undefined
  let runtimeDir: string | undefined
  let logPlace: ReturnType<typeof processLocalCopyPlace>
  let lookedUpLog = false
  function openLog(batchId: string): LogHandle | undefined {
    try {
      const repository = repo ? `${repo.owner}/${repo.repo}` : undefined
      if (!lookedUpLog) {
        lookedUpLog = true
        logPlace = processLocalCopyPlace(repository)
      }
      const place = logPlace
      if (!place) return undefined
      return connect({
        runId: batchId,
        ...(repository ? { repository } : {}),
        runtimeDir: defaultRuntimeDir(repository),
        repoRoot: repoRoot() ?? process.cwd(),
        destination: { folder: place.folder },
        ...(place.keepDays === undefined ? {} : { keepDays: place.keepDays }),
        provenance: 'governed'
      })
    } catch {
      // Resolving or opening telemetry is independent of starting the batch.
      return undefined
    }
  }

  function deliveryFor(batchId: string): BatchLogDelivery {
    const repository = repo ? `${repo.owner}/${repo.repo}` : undefined
    return {
      open: (emit) => {
        const handle = openLog(batchId)
        if (!handle?.enabled) return undefined
        return {
          writerId: handle.writerId,
          write: () => {
            emit(handle.batch)
            void handle.shutdown()
          }
        }
      },
      recorded: (writerId) =>
        logPlace !== undefined &&
        [logPlace.folder, join(defaultRuntimeDir(repository), 'logs')].some((folder) =>
          batchLogRecordExists(folder, repository, batchId, writerId)
        )
    }
  }

  try {
    let record: BatchRecord
    try {
      const effort = DISPATCH_EFFORT_LEVELS.find((level) => level === input.effort)
      if (input.effort !== undefined && effort === undefined) throw new Error(DISPATCH_EFFORT_REFUSAL)
      repo = await resolveBatchRepo()
      const loaded = loadConfigChecked('repo-local')
      if (!loaded.ok) throw new Error(`${loaded.path}: ${loaded.error}`)
      runtimeDir = await runtimeDirForRepoAsync(repo)
      record = await startBatch(
        { ...input, effort },
        {
          source: createForgeSource(repo),
          repo,
          runtimeDir,
          maxCapacity: loaded.config?.batch?.maxCapacity,
          onCreated: ({ id }) => {
            log = openLog(id)
            log?.batch.started({ tranche: input.tranche, batchId: id })
          }
        }
      )
    } catch (error) {
      const batchId = randomUUID()
      log = openLog(batchId)
      log?.batch.startRefused({
        tranche: input.tranche,
        batchId,
        reason: 'batch start refused'
      })
      throw error
    }

    log ??= openLog(record.id)
    hooks.onRecord?.(record)
    const controller = createDefaultBatchController(
      record,
      { runtimeDir, repo },
      (line) => console.error(line),
      log?.enabled ? deliveryFor(record.id) : undefined
    )
    return { record, exitCode: await controller.run() }
  } finally {
    await log?.shutdown()
  }
}
