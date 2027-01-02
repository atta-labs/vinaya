import { checkoutCopyAt } from '../../integration/config/read-settings'

/**
 * `gateCutovers.objectivesSinceIssue` of the file in `repoRoot`, asked of the settings library by name. Kept impure
 * and OUT of `gate-cutovers.ts`, which is pure: its caller resolves the configuration and passes the value in.
 *
 * `null` for an absent file or key: NO cutover, so the Objectives gate applies to every task Issue, from Issue 1.
 * A file that cannot be used throws `InvalidConfigError`. `repoRoot` defaults to the current working directory.
 */
export function readConfigObjectivesSinceIssue(repoRoot = '.'): number | null {
  const settings = checkoutCopyAt(repoRoot)
  return (settings?.get('gateCutovers.objectivesSinceIssue') as number | undefined) ?? null
}
