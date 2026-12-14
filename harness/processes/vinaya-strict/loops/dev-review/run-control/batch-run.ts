import { resolveOriginRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { isSafeRepoSegment, runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import { loadConfigChecked } from '@harness/workflow/integration/config/compose'
import { createForgeSource } from '@harness/workflow/tools/sources/forge-adapter'
import { DISPATCH_EFFORT_LEVELS, DISPATCH_EFFORT_REFUSAL } from '../dispatch/dispatch'
import { startBatch } from './batch-start'

type BatchRunInput = {
  tranche: string
  agent: 'claude' | 'codex'
  model?: string | undefined
  effort?: string | undefined
  capacity?: number
}

/** Start a batch for the checkout's repository: resolve it, read its configuration, then record the batch. */
export async function runBatch(input: BatchRunInput) {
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
  return startBatch(
    { ...input, effort },
    {
      source: createForgeSource(repo),
      repo,
      runtimeDir: await runtimeDirForRepoAsync(repo),
      maxCapacity: loaded.config?.batch?.maxCapacity
    }
  )
}
