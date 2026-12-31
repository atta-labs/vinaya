/** The Configuration screen's one route: `GET`, with the chosen repository in `?repository=<owner>/<repo>`. */
export const CONFIGURATION_ROUTE = '/api/configuration'

/** A control's value: on or off, the second of two sides, or the words or digits it shows. */
export type SettingValue = boolean | string

export type SettingReading = {
  value: SettingValue
  /** The values of the setting's `more`, in the same order. */
  more?: readonly SettingValue[]
  /** Present when this computer's own file changes the team's value: what the team has, in words. */
  team?: string
}

/**
 * What the page shows. `source` says where the team's configuration was read: the default branch on GitHub, or the
 * project folder of the computer the Brain runs on when GitHub could not be read. Never a credential, a header value,
 * a folder of this computer or an error's text.
 */
export type ConfigurationAnswer =
  | {
      state: 'read'
      source: 'github' | 'folder'
      /** How many settings this computer changes for itself; always 0 on a team server. */
      changedHere: number
      /** By setting id. A setting that is absent could not be read. */
      readings: Readonly<Record<string, SettingReading>>
    }
  | { state: 'not-read'; reason: string }
