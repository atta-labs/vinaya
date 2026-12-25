import { normalizeTouchedPath } from '@attalabs/harness/tools/host/touched-path'
import { DOCTRINE_REPO_PATHS } from '../doctrine/doctrine-map'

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
  // What decides what an agent may do in this repository. The settings file of one machine
  // (`.claude/settings.local.json`) is deliberately not listed.
  '.claude/settings.json',
  '.claude/hooks/',
  '.codex/',
  '.mcp.json',
  ...DOCTRINE_REPO_PATHS
]

/** True when the path, once normalized, is a protected administrative path or sits under one. */
export function isProtectedAdminPath(path: string): boolean {
  const normalized = normalizeTouchedPath(path)
  return PROTECTED_ADMIN_PATHS.some((entry) => {
    if (!entry.endsWith('/')) return normalized === entry
    // The folder's own name counts too: a link or a file put in its place replaces everything under it.
    return normalized === entry.slice(0, -1) || normalized.startsWith(entry)
  })
}
