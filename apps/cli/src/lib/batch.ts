import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { isSafeRepoSegment, runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import { loadConfigChecked } from '@harness/workflow/integration/config/compose'
import { type BatchStartInput, startBatch } from '@harness/workflow/loops/dev-review/run-control/batch-start'
import { createForgeSource } from '@harness/workflow/tools/sources/forge-adapter'

export async function runBatch(input: BatchStartInput) {
  const loaded = loadConfigChecked()
  if (!loaded.ok) throw new Error(`${loaded.path}: ${loaded.error}`)
  const repo = await resolveRepo(undefined, { quiet: true })
  if (!repo || !isSafeRepoSegment(repo.owner) || !isSafeRepoSegment(repo.repo)) {
    throw new Error('Cannot resolve a GitHub repository for this batch.')
  }

  return startBatch(input, {
    source: createForgeSource(repo),
    runtimeDir: await runtimeDirForRepoAsync(repo),
    maxCapacity: loaded.config?.batch?.maxCapacity
  })
}
