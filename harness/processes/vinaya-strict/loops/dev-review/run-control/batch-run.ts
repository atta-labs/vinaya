import { randomUUID } from 'node:crypto'
import { connect, type LogHandle } from '@attalabs/vinaya-log-sdk'
import { resolveOriginRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { repoRoot } from '@harness/kernel/connectors/git/diff-evidence'
import { isSafeRepoSegment, runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import { loadConfigChecked } from '@harness/workflow/integration/config/compose'
import { createForgeSource } from '@harness/workflow/tools/sources/forge-adapter'
import { DISPATCH_EFFORT_LEVELS, DISPATCH_EFFORT_REFUSAL } from '../dispatch/dispatch'
import { createDefaultBatchController } from './batch-controller'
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

/** Start or continue the checkout's batch. The Log handle follows the batch's stored identity. */
export async function runBatch(input: BatchRunInput, hooks: { onRecord?: (record: BatchRecord) => void } = {}) {
  let log: LogHandle | undefined
  let repo: Awaited<ReturnType<typeof resolveBatchRepo>> | undefined
  let runtimeDir: string | undefined
  function openLog(batchId: string): LogHandle {
    return connect({
      runId: batchId,
      ...(repo ? { repository: `${repo.owner}/${repo.repo}` } : {}),
      ...(runtimeDir ? { runtimeDir } : {}),
      repoRoot: repoRoot() ?? process.cwd(),
      provenance: 'governed'
    })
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
            log.batch.started({ tranche: input.tranche, batchId: id })
          }
        }
      )
    } catch (error) {
      const batchId = randomUUID()
      log = openLog(batchId)
      log.batch.startRefused({
        tranche: input.tranche,
        batchId,
        reason: error instanceof Error ? error.message : String(error)
      })
      throw error
    }

    log ??= openLog(record.id)
    hooks.onRecord?.(record)
    const controller = createDefaultBatchController(
      record,
      { runtimeDir, repo },
      (line) => console.error(line),
      log.enabled ? log.batch : undefined
    )
    return { record, exitCode: await controller.run() }
  } finally {
    await log?.shutdown()
  }
}
