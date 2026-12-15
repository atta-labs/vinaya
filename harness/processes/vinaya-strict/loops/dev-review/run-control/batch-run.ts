import { resolveOriginRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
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

/**
 * Start a batch for the checkout's repository: resolve it, read its configuration, record the batch,
 * then keep dispatching its tasks until it ends. Resolves with the record and the process exit code.
 */
export async function runBatch(input: BatchRunInput, hooks: { onRecord?: (record: BatchRecord) => void } = {}) {
  const effort = DISPATCH_EFFORT_LEVELS.find((level) => level === input.effort)
  if (input.effort !== undefined && effort === undefined) throw new Error(DISPATCH_EFFORT_REFUSAL)

  const resolved = await resolveOriginRepo()
  if (!resolved || !isSafeRepoSegment(resolved.owner) || !isSafeRepoSegment(resolved.repo)) {
    throw new Error('Cannot resolve a GitHub repository for this batch.')
  }
  const repo = { owner: resolved.owner.toLowerCase(), repo: resolved.repo.toLowerCase() }
  const target = process.env.VINAYA_REPO
  if (target && target.toLowerCase() !== `${repo.owner}/${repo.repo}`) {
    throw new Error(
      'VINAYA_REPO does not match the checkout origin. Run the batch from the target repository checkout.'
    )
  }

  const loaded = loadConfigChecked('repo-local')
  if (!loaded.ok) throw new Error(`${loaded.path}: ${loaded.error}`)
  const runtimeDir = await runtimeDirForRepoAsync(repo)
  const record = await startBatch(
    { ...input, effort },
    { source: createForgeSource(repo), repo, runtimeDir, maxCapacity: loaded.config?.batch?.maxCapacity }
  )
  hooks.onRecord?.(record)
  const controller = createDefaultBatchController(record, { runtimeDir, repo }, (line) => console.error(line))
  return { record, exitCode: await controller.run() }
}
