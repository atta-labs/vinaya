import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  agentConfigProtectedSubpaths,
  agentOwnConfigSubpaths,
  CLAUDE_OWN_CONFIG_SUBPATHS,
  CODEX_OWN_CONFIG_SUBPATHS
} from '@harness/kernel/adapters/agents/own-config-paths'

/** Each agent's own configuration paths, all of them kept protected. */

describe('agentOwnConfigSubpaths / agentConfigProtectedSubpaths (O3)', () => {
  it("names exactly .claude and .mcp.json for 'claude', and .codex and .agents for 'codex'", () => {
    expect(agentOwnConfigSubpaths('claude')).toEqual([...CLAUDE_OWN_CONFIG_SUBPATHS])
    expect(agentOwnConfigSubpaths('codex')).toEqual([...CODEX_OWN_CONFIG_SUBPATHS])
  })

  it('names nothing for a vendor with no agent-native configuration path of its own', () => {
    expect(agentOwnConfigSubpaths('gemini')).toEqual([])
  })

  it('resolves every configuration path, absolute and inside the worktree, as protected — a Surface never shrinks this list', () => {
    expect(agentConfigProtectedSubpaths('/wt', 'claude')).toEqual([join('/wt', '.claude'), join('/wt', '.mcp.json')])
    expect(agentConfigProtectedSubpaths('/wt', 'codex')).toEqual([join('/wt', '.codex'), join('/wt', '.agents')])
  })
})
