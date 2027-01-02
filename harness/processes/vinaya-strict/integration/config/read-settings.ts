/**
 * How a check, a git hook or an audit asks for a setting: by its catalogue name, on the settings one of these
 * openings gives. Each keeps what its caller does today with a missing file, a broken one and a default branch that
 * does not answer, which the configuration's composition (`compose.ts`) decides.
 */
import { InvalidConfigError, type TrustAnchorFetcher } from '@harness/kernel/config/loader/config-loader.js'
import { type Settings, SettingsError, type UntrustedSettings } from '@attalabs/vinaya-settings'
import { openSettingsText, openTrustedSettingsText } from '@attalabs/vinaya-settings/text'
import { PRINCIPALS_CONFIG_FIX, type ConfigPrincipalsResult } from '../../tools/task-contract/principals-config'
import type { GateCutovers } from '../../tools/task-contract/gate-cutovers'
import { VINAYA_CATALOGUE } from './catalogue-all.js'
import {
  brokenSettingsMessage,
  fetchDefaultTrustAnchorConfig,
  loadConfig,
  loadConfigChecked,
  loadTrustAnchorConfig,
  PrincipalsUnresolvedError,
  refuseBrokenSettings,
  repoLocalConfigDir,
  resolveTrustedPrincipals,
  type VinayaConfig
} from './compose.js'
import { openVinayaSettings } from './settings.js'

/** The library's refusal in the one line every broken settings file is refused with; anything else as it is. */
function asRefusal(error: unknown): unknown {
  if (!(error instanceof SettingsError)) return error
  const detail = `${error.settings.join(', ')}: ${error.reason}`
  return new InvalidConfigError(brokenSettingsMessage({ path: error.file, detail }), error.file, detail)
}

function openFolder(folder: string): UntrustedSettings {
  try {
    return openVinayaSettings({ folder })
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error
    try {
      // A bad own value of a setting the team locked stops nothing, and only the default branch names the locks.
      return openVinayaSettings({ folder, fetchDefaultBranch: fetchDefaultTrustAnchorConfig })
    } catch (again) {
      throw asRefusal(again)
    }
  }
}

/**
 * The checkout's settings, for the settings read from it: the team's file, else the machine-wide one. A broken file
 * is refused as `loadConfig` refuses it, in the check-error form inside a check.
 */
export function checkoutSettings(): UntrustedSettings {
  // The composed schema's refusal, with the rules that join settings, and its notes on ignored machine-wide keys.
  loadConfig()
  try {
    return openFolder(process.cwd())
  } catch (error) {
    if (error instanceof InvalidConfigError) refuseBrokenSettings(error)
    throw error
  }
}

export type CheckedSettings = { ok: true; settings: UntrustedSettings } | { ok: false; path: string; error: string }

/** `checkoutSettings` for a caller that words its own refusal: a broken file comes back instead of stopping. */
export function checkedCheckoutSettings(): CheckedSettings {
  const result = loadConfigChecked()
  if (!result.ok) return result
  try {
    return { ok: true, settings: openFolder(process.cwd()) }
  } catch (error) {
    if (!(error instanceof InvalidConfigError)) throw error
    return { ok: false, path: error.path, error: error.detail }
  }
}

/** The team's file alone: every default when the repository has none, whatever the machine-wide file says. */
export function teamFileSettings(): UntrustedSettings {
  return repoLocalConfigDir() === null ? openSettingsText(VINAYA_CATALOGUE, { team: null }) : checkoutSettings()
}

/**
 * The checkout's own copy of the two settings the catalogue reads from the default branch and some gates grade by the
 * checkout: `principals` and the `gateCutovers` group. Every other setting of this opening is its default.
 */
function checkoutCopy(): Settings {
  const config = loadConfig()
  const text = JSON.stringify({ principals: config?.principals, gateCutovers: config?.gateCutovers })
  return openTrustedSettingsText(VINAYA_CATALOGUE, { team: text, defaultBranch: text })
}

/** The gate cutovers as the checkout declares them; `null` for one it does not. */
export function checkoutGateCutovers(): GateCutovers {
  const settings = checkoutCopy()
  const cutover = (name: keyof GateCutovers) => (settings.get(`gateCutovers.${name}`) as number | undefined) ?? null
  return {
    objectivesSinceIssue: cutover('objectivesSinceIssue'),
    briefSectionsSinceIssue: cutover('briefSectionsSinceIssue'),
    documentationSinceIssue: cutover('documentationSinceIssue'),
    briefRulesSincePr: cutover('briefRulesSincePr'),
    agentBoxesRefusedSincePr: cutover('agentBoxesRefusedSincePr')
  }
}

/** The Principal list of the repository's own file, for the scripts that read the working tree's. */
export function checkoutPrincipals(): ConfigPrincipalsResult {
  const refuse = (why: string): ConfigPrincipalsResult => ({ ok: false, reason: `${why} — ${PRINCIPALS_CONFIG_FIX}` })
  try {
    if (repoLocalConfigDir() === null) return refuse('there is no vinaya.config.json')
    const principals = checkoutCopy().get('principals') as string[] | undefined
    if (principals === undefined) return refuse('vinaya.config.json declares no Principal list')
    return { ok: true, principals }
  } catch (error) {
    if (error instanceof InvalidConfigError) return refuse(error.message)
    throw error
  }
}

/** One of the composition's reads of the default branch, handed the fetch it makes. */
export type DefaultBranchRead = (fetcher: TrustAnchorFetcher) => VinayaConfig | null

/**
 * The default branch's settings, for the settings read from it, opened from the text `read` fetched. `read` decides
 * what a failed fetch and an unusable file are: where it answers `null`, every setting is its default. `config` is
 * what `read` itself gave.
 */
export function readDefaultBranch(
  read: DefaultBranchRead = loadTrustAnchorConfig,
  fetcher: TrustAnchorFetcher = fetchDefaultTrustAnchorConfig
): { config: VinayaConfig | null; settings: Settings } {
  let content = ''
  const config = read(() => {
    content = fetcher()
    return content
  })
  const text = config === null || !content.trim() ? null : Buffer.from(content, 'base64').toString('utf-8')
  try {
    return { config, settings: openTrustedSettingsText(VINAYA_CATALOGUE, { team: null, defaultBranch: text }) }
  } catch (error) {
    throw asRefusal(error)
  }
}

/** The default branch's `principals`, refused as `resolveTrustedPrincipals` refuses it: there is no fallback. */
export function trustedPrincipals(fetcher: TrustAnchorFetcher = fetchDefaultTrustAnchorConfig): string[] {
  let content = ''
  resolveTrustedPrincipals(() => {
    content = fetcher()
    return content
  })
  const text = Buffer.from(content, 'base64').toString('utf-8')
  try {
    const settings = openTrustedSettingsText(VINAYA_CATALOGUE, { team: null, defaultBranch: text })
    return settings.get('principals') as string[]
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error
    throw new PrincipalsUnresolvedError(
      'not-configured',
      `vinaya.config.json on the default branch is unusable: ${error.settings.join(', ')}: ${error.reason}`
    )
  }
}
