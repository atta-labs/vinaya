import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Catalogue } from './entry.js'
import { findOwnFile } from './own-file.js'
import type { Env, Own } from './own-rules.js'
import { type Layers, resolveSettings, type UntrustedSettings } from './resolve.js'
import { type Json, type Layer, parseObject, readLayer, SettingsError } from './values.js'

// Reading the files on this computer, each read and checked once, and the
// untrusted opening, which reads nothing else.

export type OpenOptions = {
  folder: string
  /** The home directory holding `.vinaya`; the user's own by default. */
  home?: string
  env?: Env
}

/** The layer of the file at `path`, or `null` only when there is no file there. */
function readFileLayer(path: string, catalogue: Catalogue): Layer | null {
  let text: string
  try {
    statSync(path)
    text = readFileSync(path, 'utf-8')
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new SettingsError(path, [...catalogue.settings.keys()], `cannot be read (${code ?? 'unknown error'})`)
  }
  return readLayer(path, text, catalogue)
}

/** Walks up from `folder`, never past the enclosing repository's root. */
function readTeamFile(folder: string, catalogue: Catalogue): Layer | null {
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    const layer = readFileLayer(join(dir, catalogue.files.teamFile), catalogue)
    if (layer) return layer
    if (existsSync(join(dir, '.git')) || dir === dirname(dir)) return null
  }
}

/** A file that would be trusted and cannot be read or is no JSON object stops the opening, wherever it runs. */
function readOwnFile(catalogue: Catalogue, folder: string): Own | null {
  const found = findOwnFile(folder, catalogue.files.ownFile)
  if (!found) return null
  const names = [...catalogue.settings.keys()]
  if (found.unreadable !== null) throw new SettingsError(found.path, names, found.unreadable)
  let raw: Json | null = null
  if (found.text !== null) {
    try {
      raw = parseObject(found.path, found.text, names)
    } catch (err) {
      if (found.unusable === null) throw err
    }
  }
  return { ...found, raw }
}

export const machineFilePath = (catalogue: Catalogue, home: string = homedir()): string =>
  join(home, '.vinaya', catalogue.files.machineFile)

/** The team's file and the machine-wide file, without the own file. */
export function readSharedFiles(catalogue: Catalogue, options: OpenOptions): Layers {
  const checkout = readTeamFile(options.folder, catalogue)
  // The machine-wide file is always checked, and stands in only for a missing team's file.
  const machineWide = readFileLayer(machineFilePath(catalogue, options.home), catalogue)
  return { checkout, machineWide, own: null }
}

/** Every file of this computer an opening reads. */
export function readLocalFiles(catalogue: Catalogue, options: OpenOptions): Layers {
  return { ...readSharedFiles(catalogue, options), own: readOwnFile(catalogue, options.folder) }
}

/**
 * The untrusted opening: reads this computer's files for `options.folder` and
 * never the default branch, so it answers only for `checkout` settings. With a
 * lock list declared, no `choose` value of the own file counts, because the
 * locks are not known. Throws `SettingsError` for a file that cannot be read,
 * is not JSON or holds an invalid value; a missing file or setting gives the
 * default. The result is a snapshot: open again to see a later change.
 */
export function openSettings(catalogue: Catalogue, options: OpenOptions): UntrustedSettings {
  return resolveSettings(catalogue, readLocalFiles(catalogue, options), undefined, options.env ?? process.env)
}
