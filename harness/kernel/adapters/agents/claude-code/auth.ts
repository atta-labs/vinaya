import { join } from 'node:path'

/** The macOS Keychain service name Claude Code keeps its subscription login under — the entry `claude` itself reads and writes, in place of `.credentials.json`, on a Mac. */
export const CLAUDE_KEYCHAIN_SERVICE = 'Claude Code-credentials'

/**
 * Resolves Claude Code's config directory from `sourceEnv.CLAUDE_CONFIG_DIR`
 * or the default `<realHome>/.claude`. The live sign-in check uses this
 * directory to locate `.credentials.json`.
 */
export function resolveOAuthConfigSourceDir(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  realHome: string
): string {
  return sourceEnv.CLAUDE_CONFIG_DIR ?? join(realHome, '.claude')
}

// --- Container mode: a one-task container is the boundary -------------------

/**
 * Container-mode Claude dispatch reads the subscription token printed by
 * `claude setup-token` from this variable. On a host, Claude Code's main
 * process reads its own login file or Keychain entry outside its tool sandbox.
 */
export const CLAUDE_CONTAINER_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN'

/**
 * Container mode's Claude login, as the child-environment entries that carry
 * it: the subscription token in `CLAUDE_CODE_OAUTH_TOKEN`, named, with
 * `CLAUDE_FORCE_OAUTH=1` so Claude Code takes it as a subscription login.
 * `null` outside container mode and when the token is unset or empty. Only
 * that one variable is read; no API-key variable is read or forwarded.
 */
export function containerClaudeLogin(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  containerMode: boolean
): Record<string, string> | null {
  if (!containerMode) return null
  const token = sourceEnv[CLAUDE_CONTAINER_TOKEN_ENV]
  if (token === undefined || token === '') return null
  return { [CLAUDE_CONTAINER_TOKEN_ENV]: token, CLAUDE_FORCE_OAUTH: '1' }
}
