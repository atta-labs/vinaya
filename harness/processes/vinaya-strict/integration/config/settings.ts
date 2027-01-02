import {
  type OpenOptions,
  openSettings,
  openTrustedSettingsSync,
  type Settings,
  type TrustedOptions,
  type UntrustedSettings
} from '@attalabs/vinaya-settings'
import { VINAYA_CATALOGUE } from './catalogue-all.js'

/**
 * Opens a folder against every setting of `vinaya.config.json`. With `fetchDefaultBranch` it answers for all of them;
 * without it, for the settings read from the checkout alone. It joins no two settings: a rule spanning keys stays the
 * configuration schema's (`compose.ts`).
 */
export function openVinayaSettings(options: TrustedOptions): Settings
export function openVinayaSettings(options: OpenOptions): UntrustedSettings
export function openVinayaSettings(options: OpenOptions | TrustedOptions): Settings | UntrustedSettings {
  return 'fetchDefaultBranch' in options
    ? openTrustedSettingsSync(VINAYA_CATALOGUE, options)
    : openSettings(VINAYA_CATALOGUE, options)
}
