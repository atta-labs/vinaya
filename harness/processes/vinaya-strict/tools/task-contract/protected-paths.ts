import { normalizeTouchedPath } from '@attalabs/harness/tools/host/touched-path'
import { DOCTRINE_REPO_PATHS } from '../doctrine/doctrine-map'

/**
 * What decides what an agent may do in this repository. The settings file of one machine
 * (`.claude/settings.local.json`) is deliberately not listed.
 */
const AGENT_SETTINGS_PATHS: readonly string[] = ['.claude/settings.json', '.claude/hooks/', '.codex/', '.mcp.json']

/** The tracked git hook folder, the one Vinaya installs: what it holds runs at a commit and at a push. */
const HOOK_PATHS: readonly string[] = ['.vinaya/hooks/']

/**
 * The folders that hold agent settings or git hooks. A link or a file put in one's place replaces what is under it, so
 * the folder's own name is protected too.
 */
const PROTECTED_FOLDERS: readonly string[] = ['.claude', '.claude/hooks', '.codex', '.vinaya', '.vinaya/hooks']

/** A case-insensitive file system (the macOS default) opens `.MCP.json` for `.mcp.json`. */
const foldCase = (path: string): string => path.toUpperCase().toLowerCase()

/**
 * The administrative policy paths a task may write only when the `in:` globs
 * of its Issue's Surface cover them. The broker's push refusal and the
 * `surface-scope` check both read this one list. An entry ending in `/` is a
 * folder; any other entry is one file.
 */
export const PROTECTED_ADMIN_PATHS: readonly string[] = [
  'vinaya.config.json',
  '.vinaya/doc-owners',
  '.github/',
  ...AGENT_SETTINGS_PATHS,
  ...HOOK_PATHS,
  ...DOCTRINE_REPO_PATHS
]

const matches = (entry: string, path: string): boolean =>
  entry.endsWith('/') ? path.startsWith(entry) : path === entry

/** True when the normalized path is one of the folders whose own name is protected, in any letter case. */
export function isProtectedFolder(normalizedPath: string): boolean {
  return PROTECTED_FOLDERS.includes(foldCase(normalizedPath))
}

/** True when the path, once normalized, is the git hook folder or sits under it, in any letter case. */
export function isHookFolderPath(path: string): boolean {
  const folded = foldCase(normalizeTouchedPath(path))
  return folded === '.vinaya/hooks' || HOOK_PATHS.some((entry) => matches(entry, folded))
}

/**
 * True when the path, once normalized, is a protected administrative path or sits under one. The agent settings and
 * hook folder entries are compared without regard to letter case.
 */
export function isProtectedAdminPath(path: string): boolean {
  const normalized = normalizeTouchedPath(path)
  return (
    isProtectedFolder(normalized) ||
    [...AGENT_SETTINGS_PATHS, ...HOOK_PATHS].some((entry) => matches(entry, foldCase(normalized))) ||
    PROTECTED_ADMIN_PATHS.some((entry) => matches(entry, normalized))
  )
}
