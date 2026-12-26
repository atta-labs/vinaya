import { join } from 'node:path'

/** O3: the subpaths, relative to a task's own worktree, Claude's own configuration lives at — the Developer's `.mcp.json` registration and its own `.claude/` directory (commands, hooks, settings). */
export const CLAUDE_OWN_CONFIG_SUBPATHS = ['.claude', '.mcp.json'] as const

/** O3: the subpaths, relative to a task's own worktree, Codex's own configuration lives at — its `.codex/` directory and the `.agents/` tree this repo's own skill/plugin emitters write into. */
export const CODEX_OWN_CONFIG_SUBPATHS = ['.codex', '.agents'] as const

/** `CLAUDE_OWN_CONFIG_SUBPATHS`/`CODEX_OWN_CONFIG_SUBPATHS` for the named agent, or `[]` for a vendor with no agent-native configuration path of its own. */
export function agentOwnConfigSubpaths(agent: string): readonly string[] {
  if (agent === 'claude') return CLAUDE_OWN_CONFIG_SUBPATHS
  if (agent === 'codex') return CODEX_OWN_CONFIG_SUBPATHS
  return []
}

/**
 * The ABSOLUTE paths, inside `worktreeDir`, a Developer dispatch keeps
 * write-denied: every one of this agent's own configuration paths, always.
 * Nothing a task's Surface names shrinks this list.
 */
export function agentConfigProtectedSubpaths(worktreeDir: string, agent: string): string[] {
  return agentOwnConfigSubpaths(agent).map((rel) => join(worktreeDir, rel))
}
