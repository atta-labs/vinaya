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
  /** Present when the team locks a setting a developer's own file could otherwise change. */
  locked?: true
}

/** One setting of the setting list, as the server read it: what the terminal's `vinaya config` says of it. */
export type SettingEntry = {
  name: string
  help: string
  /** The value in effect, in words, with everything the screen hides left out. */
  value: SettingValue
  source: 'team' | 'machine' | 'own' | 'default'
  /** What applies when nothing is set, in words. */
  standard: string
}

/**
 * What the page shows. `source` says where the team's configuration was read: the default branch on GitHub, or the
 * project folder of the computer the Brain runs on when it was not read from GitHub. Never a credential, a header value,
 * a folder of this computer or an error's text.
 */
export type ConfigurationAnswer =
  | {
      state: 'read'
      source: 'github' | 'folder'
      /** How many settings this computer changes for itself; always 0 on a team server. */
      changedHere: number
      /** This computer's own file, when there is one and it is not wholly used. */
      ownFile?: {
        /** A limit or a choice in it is not valid, so the factory may not start work on this computer. */
        refused: boolean
        /** A value that can only be stricter could not be read, so its strictest value counts. */
        strict: boolean
        /** How many settings in it are not used: the team's alone, locked by the team, or looser than the team's. */
        ignored: number
      }
      /** The team's file as the screen may show it: addresses cut to their server, and no credential. */
      file?: Readonly<Record<string, unknown>>
      /** By setting id. A setting that is absent could not be read. */
      readings: Readonly<Record<string, SettingReading>>
      /** Every setting of the setting list, in its order; on the public site, the public ones alone. */
      entries?: readonly SettingEntry[]
      /** Settings by id that the screen leaves out, because the public site may not show them. */
      hidden?: readonly string[]
    }
  | { state: 'not-read'; reason: string }
