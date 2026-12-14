import { resolveOriginRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { isSafeRepoSegment, runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import { loadConfigChecked } from '@harness/workflow/integration/config/compose'
import { type BatchStartInput, startBatch } from '@harness/workflow/loops/dev-review/run-control/batch-start'
import { createForgeSource } from '@harness/workflow/tools/sources/forge-adapter'

export async function runBatch(input: BatchStartInput) {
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
  return startBatch(input, {
    source: createForgeSource(repo),
    repo,
    runtimeDir: await runtimeDirForRepoAsync(repo),
    maxCapacity: loaded.config?.batch?.maxCapacity
  })
}
