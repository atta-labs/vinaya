import type { Catalogue } from './entry.js'
import { defaultBranchFile, resolveSettings, type Settings, type UntrustedSettings } from './resolve.js'
import { type Layer, readLayer } from './values.js'

// Opening settings from a file's text, for a part without a disk. There is no
// machine-wide file and no own file. Nothing here, or in what it imports,
// touches a disk.

export { type Catalogue, createCatalogue, defineSetting, type Setting } from './entry.js'
export type { Explanation, Settings, UntrustedSettings } from './resolve.js'
export { SettingsError } from './values.js'

const layer = (file: string, text: string | null, catalogue: Catalogue): Layer | null =>
  text === null ? null : readLayer(file, text, catalogue)

const open = (catalogue: Catalogue, team: string | null, branch: Layer | null | undefined): Settings =>
  resolveSettings(
    catalogue,
    { checkout: layer(catalogue.files.teamFile, team, catalogue), machineWide: null, own: null },
    branch,
    {}
  )

/** The untrusted opening of the team's file's text; `null` when there is no file. */
export function openSettingsText(catalogue: Catalogue, options: { team: string | null }): UntrustedSettings {
  return open(catalogue, options.team, undefined)
}

/**
 * The trusted opening of two texts: the team's file as the caller has it and as
 * the default branch holds it. `null` says there is no file, and only that: a
 * caller whose read failed must stop instead of passing it.
 */
export function openTrustedSettingsText(
  catalogue: Catalogue,
  options: { team: string | null; defaultBranch: string | null }
): Settings {
  return open(catalogue, options.team, layer(defaultBranchFile(catalogue), options.defaultBranch, catalogue))
}
