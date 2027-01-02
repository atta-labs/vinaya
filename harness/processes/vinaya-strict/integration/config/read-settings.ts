/**
 * How a check, a git hook or an audit asks for a setting: by its catalogue name, on the settings one of these
 * openings gives. Each keeps what its caller does today with a missing file, a broken one and a default branch that
 * does not answer, which the configuration's composition (`compose.ts`) decides.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  InvalidConfigError,
  schemaIssueDetail,
  type TrustAnchorFetcher
} from '@harness/kernel/config/loader/config-loader.js'
import {
  type Catalogue,
  createCatalogue,
  openSettings,
  openTrustedSettingsSync,
  type Setting,
  type Settings,
  SettingsError,
  type UntrustedSettings
} from '@attalabs/vinaya-settings'
import { openSettingsText, openTrustedSettingsText } from '@attalabs/vinaya-settings/text'
import { z } from 'zod'
import type { GateCutovers } from '../../tools/task-contract/gate-cutovers'
import { VINAYA_CATALOGUE } from './catalogue-all.js'
import {
  brokenSettingsMessage,
  fetchDefaultTrustAnchorConfig,
  loadConfig,
  loadConfigChecked,
  loadTrustAnchorConfig,
  PrincipalsUnresolvedError,
  readTeamConfigAt,
  refuseBrokenSettings,
  repoLocalConfigDir,
  resolveTrustedPrincipals,
  type VinayaConfig,
  LOCAL_CONFIG_FILENAME,
  VinayaConfigSchema
} from './compose.js'
import { VINAYA_CONFIG_FRAGMENT } from './vinaya-config-fragment.js'

const REVIEW_POLICY = VINAYA_CONFIG_FRAGMENT.reviewPolicy.unwrap().shape

/**
 * The catalogue these openings read with. Its `reviewPolicy` entries accept what the configuration's schema accepts,
 * not only what the review's resolver does: a value that resolver refuses stops the review, never a check that does
 * not read it.
 */
const READ_CATALOGUE = createCatalogue(
  VINAYA_CATALOGUE.files,
  [...VINAYA_CATALOGUE.settings.values()].map((setting): Setting<any> => {
    const [group, key] = setting.name.split('.')
    if (group !== 'reviewPolicy') return setting
    return { ...setting, schema: REVIEW_POLICY[key as keyof typeof REVIEW_POLICY].unwrap() }
  })
)

/** The library's refusal in the one line every broken settings file is refused with; anything else as it is. */
function asRefusal(error: unknown): unknown {
  if (!(error instanceof SettingsError)) return error
  const detail = `${error.settings.join(', ')}: ${error.reason}`
  return new InvalidConfigError(brokenSettingsMessage({ path: error.file, detail }), error.file, detail)
}

function openFolder(folder: string): UntrustedSettings {
  try {
    return openSettings(READ_CATALOGUE, { folder })
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error
    try {
      // A bad own value of a setting the team locked stops nothing, and only the default branch names the locks.
      return openTrustedSettingsSync(READ_CATALOGUE, { folder, fetchDefaultBranch: fetchDefaultTrustAnchorConfig })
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
  return repoLocalConfigDir() === null ? openSettingsText(READ_CATALOGUE, { team: null }) : checkoutSettings()
}

/** The settings the gates and scripts grade by the checkout. */
type CheckoutCopyName = 'principals' | 'blastRadius.extraDomains' | `gateCutovers.${keyof GateCutovers}`

/**
 * What the checkout's copy answers. It is not `Settings`: a pull request controls the checkout, so the copy cannot be
 * handed to a caller that decides a merge.
 */
export type CheckoutCopy = { get: (name: CheckoutCopyName) => unknown }

/** A copy of the team's file of the checkout, for the gates that grade by the checkout. */
function checkoutCopy(config: VinayaConfig | null): CheckoutCopy {
  const text = JSON.stringify(config ?? {})
  const settings = openTrustedSettingsText(READ_CATALOGUE, { team: text, defaultBranch: text })
  return { get: (name) => settings.get(name) }
}

/**
 * `checkoutCopy` of the file in `folder` itself, never one above it nor the machine-wide one: `null` when there is
 * none, and `InvalidConfigError` when it cannot be used.
 */
export function checkoutCopyAt(folder: string): CheckoutCopy | null {
  const config = readTeamConfigAt(folder)
  return config === null ? null : checkoutCopy(config)
}

const EXTRA_DOMAINS = 'blastRadius.extraDomains'

/** The one setting the planner reads, taken as written: nothing else in the file can refuse it. */
const EXTRA_DOMAINS_CATALOGUE = createCatalogue({ ...VINAYA_CATALOGUE.files, lockList: undefined }, [
  { ...(VINAYA_CATALOGUE.settings.get(EXTRA_DOMAINS) as Setting), schema: z.unknown() }
])

/**
 * The planner's extra collision domains: the strings of the list in `folder`'s own file, whatever the rest of that file
 * holds. A file that is missing, cannot be read or is not JSON adds none.
 */
export function plannerExtraDomains(folder: string): string[] {
  let text: string
  try {
    text = readFileSync(join(folder, EXTRA_DOMAINS_CATALOGUE.files.teamFile), 'utf-8')
  } catch {
    return []
  }
  try {
    const extra = openSettingsText(EXTRA_DOMAINS_CATALOGUE, { team: text }).get(EXTRA_DOMAINS)
    return Array.isArray(extra) ? extra.filter((domain): domain is string => typeof domain === 'string') : []
  } catch (error) {
    if (error instanceof SettingsError) return []
    throw error
  }
}

/** The gate cutovers as the checkout declares them; `null` for one it does not. */
export function checkoutGateCutovers(): GateCutovers {
  const settings = checkoutCopy(loadConfig())
  const cutover = (name: keyof GateCutovers) => (settings.get(`gateCutovers.${name}`) as number | undefined) ?? null
  return {
    objectivesSinceIssue: cutover('objectivesSinceIssue'),
    briefSectionsSinceIssue: cutover('briefSectionsSinceIssue'),
    documentationSinceIssue: cutover('documentationSinceIssue'),
    briefRulesSincePr: cutover('briefRulesSincePr'),
    agentBoxesRefusedSincePr: cutover('agentBoxesRefusedSincePr')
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
    return { config, settings: openTrustedSettingsText(READ_CATALOGUE, { team: null, defaultBranch: text }) }
  } catch (error) {
    const refusal = asRefusal(error)
    if (refusal instanceof InvalidConfigError) refuseBrokenSettings(refusal)
    throw refusal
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
    const settings = openTrustedSettingsText(READ_CATALOGUE, { team: null, defaultBranch: text })
    return settings.get('principals') as string[]
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error
    throw new PrincipalsUnresolvedError(
      'not-configured',
      `vinaya.config.json on the default branch is unusable: ${error.settings.join(', ')}: ${error.reason}`
    )
  }
}

/**
 * One team's file opened from its text, for a screen or a server that fetched or found it: every setting by its name,
 * the setting list it was opened with, and `written`, the file as the configuration's schema reads it.
 */
export type TeamSettings = {
  settings: Settings
  catalogue: Catalogue
  written: Readonly<Record<string, unknown>>
}

export type OpenedTeam = { ok: true; team: TeamSettings } | { ok: false; message: string }

/**
 * Opens `text`, or every default for `null`, which says there is no file. Text the configuration refuses, with the
 * rules that join two settings, opens nothing: `message` says why. The one copy given stands for both the checkout
 * and the default branch, so this answers no caller that decides a merge.
 */
export function openTeamText(text: string | null, catalogue: Catalogue = READ_CATALOGUE): OpenedTeam {
  let written: Record<string, unknown> = {}
  if (text !== null) {
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (error) {
      return { ok: false, message: `not readable JSON (${(error as Error).message.split('\n')[0]})` }
    }
    const parsed = VinayaConfigSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, message: `not a valid configuration (${schemaIssueDetail(parsed.error)})` }
    written = parsed.data
  }
  try {
    const settings = openTrustedSettingsText(catalogue, { team: text, defaultBranch: text })
    return { ok: true, team: { settings, catalogue, written } }
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error
    return { ok: false, message: `not a valid configuration (${error.settings.join(', ')}: ${error.reason})` }
  }
}

/**
 * The file of the repository at `root`, else the one at `machinePath` when a caller gives it, else every default.
 * It never looks above `root` or at the working directory. A file that cannot be used is a refusal naming it.
 */
export function openRootSettings(root: string, machinePath: string | null = null): OpenedTeam {
  const local = join(root, LOCAL_CONFIG_FILENAME)
  const path = existsSync(local) ? local : machinePath !== null && existsSync(machinePath) ? machinePath : null
  if (path === null) return openTeamText(null)
  let text: string
  try {
    text = readFileSync(path, 'utf-8')
  } catch (error) {
    return { ok: false, message: `${path} is not readable JSON (${(error as Error).message.split('\n')[0]})` }
  }
  const opened = openTeamText(text)
  return opened.ok ? opened : { ok: false, message: `${path} is ${opened.message}` }
}
