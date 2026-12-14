import { deriveTrancheFromForge, readTrancheSnapshot } from '../task-contract/forge/derive-from-forge'
import type { StateSource } from './contract'

export type ForgeSourceConfig = {
  owner: string
  repo: string
}

export type ForgeTrancheSource = StateSource & {
  getTrancheSnapshot(slug: string): Promise<{
    tranche: Awaited<ReturnType<StateSource['getTranche']>>
    openIssues: ReadonlySet<number>
  }>
}

/**
 * Primary StateSource design. Wires the forge-state modules'
 * `deriveTrancheFromForge` behind the contract — imported as a workspace
 * dependency rather than re-homed. The forge-state module is already a
 * clean, general-purpose, repo/owner-parameterized package with no
 * vinaya-specific coupling and existing consumers of its own
 * (the process's bin tools, both apps' `read-root.ts`/`stale-blocker.ts`);
 * re-homing it would be a rename with no functional benefit and would break
 * those consumers.
 */
export function createForgeSource(config: ForgeSourceConfig): ForgeTrancheSource {
  return {
    async getTranche(slug: string) {
      return deriveTrancheFromForge(config.owner, config.repo, slug)
    },
    async getTrancheSnapshot(slug: string) {
      return readTrancheSnapshot(config.owner, config.repo, slug)
    }
  }
}
