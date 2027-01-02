import type { Catalogue } from './entry.js'
import { type OpenOptions, readLocalFiles, readSharedFiles } from './open.js'
import { defaultBranchFile, type Layers, resolveSettings, type Settings } from './resolve.js'
import { type Layer, readLayer, SettingsError } from './values.js'

// The trusted opening: this computer's files and the default branch's copy of
// the team's file, which alone gives a protected setting its team value. The
// caller passes the fetch, so the package reaches no network of its own.

/**
 * Gives the team's file of the default branch, base64-encoded as the forge
 * contents API returns it, and throws when it does not.
 */
export type DefaultBranchFetch = () => string

export type TrustedOptions = OpenOptions & { fetchDefaultBranch: DefaultBranchFetch }

export type TrustedAsyncOptions = OpenOptions & { fetchDefaultBranch: () => Promise<string> }

type Fetched = { content: string } | { error: unknown }

type FetchError = { message?: string; code?: unknown; stderr?: { toString(): string } | string }

/**
 * Why a failed fetch is a failed read, or `null` when it says the file is not on the default branch. The whole error
 * and its `stderr` are searched: the forge's 404 text sits below the command's own first line.
 */
function whyUnreadable(error: unknown): string | null {
  const { message = '', code, stderr } = (error ?? {}) as FetchError
  const written = stderr?.toString() ?? ''
  // A client that could not be started answered nothing, though its message may say "not found".
  if (code !== 'ENOENT' && /\b404\b|not found/i.test(`${message}\n${written}`)) return null
  return written.trim().split('\n')[0]?.trim() || message.split('\n')[0] || 'unknown error'
}

function branchLayer(catalogue: Catalogue, fetched: Fetched): Layer | null {
  const file = defaultBranchFile(catalogue)
  const stop = (reason: string): never => {
    const all = [...catalogue.settings.values()]
    const held = all.filter((setting) => setting.readFrom === 'default-branch')
    const names = (held.length > 0 ? held : all).map((setting) => setting.name)
    throw new SettingsError(file, names, `cannot be read — ${reason}`)
  }
  if ('error' in fetched) {
    const reason = whyUnreadable(fetched.error)
    return reason === null ? null : stop(reason)
  }
  const content = fetched.content.trim()
  // The forge also answers with no content for a file too large to send.
  if (!content) return stop('it is empty, or its content was not sent')
  return readLayer(file, Buffer.from(content, 'base64').toString('utf-8'), catalogue)
}

function finish(catalogue: Catalogue, options: OpenOptions, local: Layers, fetched: Fetched): Settings {
  return resolveSettings(catalogue, local, branchLayer(catalogue, fetched), options.env ?? process.env)
}

/**
 * The trusted opening for a caller that can wait. Rejects with `SettingsError`
 * for a file of this computer or of the default branch that cannot be used,
 * and for a default branch that cannot be read; a default branch with no file
 * gives the defaults.
 */
export async function openTrustedSettings(catalogue: Catalogue, options: TrustedAsyncOptions): Promise<Settings> {
  const local = readLocalFiles(catalogue, options)
  let fetched: Fetched
  try {
    fetched = { content: await options.fetchDefaultBranch() }
  } catch (error) {
    fetched = { error }
  }
  return finish(catalogue, options, local, fetched)
}

function fetchSync(fetch: DefaultBranchFetch): Fetched {
  try {
    return { content: fetch() }
  } catch (error) {
    return { error }
  }
}

/** `openTrustedSettings` for a synchronous caller: the same answers, and the same failures thrown. */
export function openTrustedSettingsSync(catalogue: Catalogue, options: TrustedOptions): Settings {
  const local = readLocalFiles(catalogue, options)
  return finish(catalogue, options, local, fetchSync(options.fetchDefaultBranch))
}

/** The trusted answers before any own file: what a change to one is measured against. */
export function openTeamSettings(catalogue: Catalogue, options: TrustedOptions): Settings {
  const shared = readSharedFiles(catalogue, options)
  return finish(catalogue, options, shared, fetchSync(options.fetchDefaultBranch))
}
