import { join } from 'node:path'
import { InvalidConfigError } from '@harness/kernel/config/loader/config-loader'
import { checkoutCopyAt } from '../../integration/config/read-settings'

/** The fix a refusal names: the one config edit that makes the scripts runnable. */
export const PRINCIPALS_CONFIG_FIX = 'add "principals": [...] to vinaya.config.json'

export type ConfigPrincipalsResult = { ok: true; principals: string[] } | { ok: false; reason: string }

/**
 * `principals` of the file in `repoRoot` — the logins every process script counts as a Principal — asked of the
 * settings library by name.
 *
 * Never a default: a missing or unusable file, or a file that names no Principal, is a refusal whose reason names the
 * fix. The read is of the working tree, unlike the trust-anchored default-branch read. `repoRoot` defaults to the
 * current working directory; a caller that has not `chdir`'d to the repo root passes it explicitly.
 */
export function readConfigPrincipals(repoRoot = '.'): ConfigPrincipalsResult {
  const path = join(repoRoot, 'vinaya.config.json')
  const refuse = (why: string): ConfigPrincipalsResult => ({ ok: false, reason: `${why} — ${PRINCIPALS_CONFIG_FIX}` })
  try {
    const settings = checkoutCopyAt(repoRoot)
    if (settings === null) return refuse(`there is no ${path}`)
    const principals = settings.get('principals') as string[] | undefined
    if (principals === undefined) return refuse(`${path} declares no Principal list`)
    if (principals.includes('')) return refuse(`${path}'s "principals" holds an empty login`)
    return { ok: true, principals }
  } catch (error) {
    if (error instanceof InvalidConfigError) return refuse(error.message)
    throw error
  }
}
