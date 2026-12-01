import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  agentConfigProtectedSubpaths,
  agentOwnConfigDirs,
  agentOwnConfigSubpaths,
  CLAUDE_OWN_CONFIG_SUBPATHS,
  CODEX_OWN_CONFIG_SUBPATHS,
  resolveOpenedAgentConfigPaths
} from '@harness/kernel/adapters/agents/own-config-paths'

/** Each agent's own configuration paths and the resolution of the directories a Surface opens. */

function tempDir(prefix: string): string {
  // `realpathSync`: on macOS `tmpdir()` is `/var/...`, a symlink to
  // `/private/var/...`, and the profile builder writes the CANONICAL path.
  // Comparing against the uncanonical one fails on Darwin only — the exact
  // host this boundary is built for. Canonicalise here, once.
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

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

  it('names only configuration directories as openable — never the .mcp.json file', () => {
    expect(agentOwnConfigDirs('claude')).toEqual(['.claude'])
    expect(agentOwnConfigDirs('codex')).toEqual(['.codex', '.agents'])
    expect(agentOwnConfigDirs('gemini')).toEqual([])
  })
})

describe('resolveOpenedAgentConfigPaths — the driver-side, fail-closed resolution of opened configuration directories', () => {
  it('opens an existing directory as its real path inside the real worktree', () => {
    const wt = tempDir('vinaya-opened-existing-')
    mkdirSync(join(wt, '.claude', 'rules'), { recursive: true })
    expect(resolveOpenedAgentConfigPaths(wt, [{ path: '.claude/rules', createIfMissing: false }])).toEqual([
      join(realpathSync(wt), '.claude', 'rules')
    ])
  })

  it('creates a missing directory named with /** and opens it', () => {
    const wt = tempDir('vinaya-opened-create-')
    expect(resolveOpenedAgentConfigPaths(wt, [{ path: '.agents/skills', createIfMissing: true }])).toEqual([
      join(realpathSync(wt), '.agents', 'skills')
    ])
    expect(existsSync(join(wt, '.agents', 'skills'))).toBe(true)
  })

  it('opens nothing and creates nothing for a missing entry without /**', () => {
    const wt = tempDir('vinaya-opened-missing-')
    expect(resolveOpenedAgentConfigPaths(wt, [{ path: '.claude/rules', createIfMissing: false }])).toEqual([])
    expect(existsSync(join(wt, '.claude'))).toBe(false)
  })

  it('opens nothing when the opened path itself is a symbolic link', () => {
    const wt = tempDir('vinaya-opened-link-')
    const outside = tempDir('vinaya-opened-link-target-')
    mkdirSync(join(wt, '.claude'), { recursive: true })
    symlinkSync(outside, join(wt, '.claude', 'rules'))
    expect(resolveOpenedAgentConfigPaths(wt, [{ path: '.claude/rules', createIfMissing: true }])).toEqual([])
  })

  it('opens nothing, and creates nothing behind it, when an ancestor inside the worktree is a symbolic link', () => {
    const wt = tempDir('vinaya-opened-ancestor-link-')
    const outside = tempDir('vinaya-opened-ancestor-target-')
    symlinkSync(outside, join(wt, '.claude'))
    expect(resolveOpenedAgentConfigPaths(wt, [{ path: '.claude/rules', createIfMissing: true }])).toEqual([])
    expect(readdirSync(outside)).toEqual([])
  })

  it('opens nothing when a component is a file rather than a directory', () => {
    const wt = tempDir('vinaya-opened-file-')
    mkdirSync(join(wt, '.claude'), { recursive: true })
    writeFileSync(join(wt, '.claude', 'settings.json'), '{}')
    expect(resolveOpenedAgentConfigPaths(wt, [{ path: '.claude/settings.json', createIfMissing: false }])).toEqual([])
  })

  it('refuses a path that climbs out of the worktree', () => {
    const wt = tempDir('vinaya-opened-climb-')
    expect(resolveOpenedAgentConfigPaths(wt, [{ path: '.claude/../../x', createIfMissing: true }])).toEqual([])
  })

  it('resolves against the real worktree when the worktree is reached through a symbolic link', () => {
    const real = tempDir('vinaya-opened-real-wt-')
    const container = tempDir('vinaya-opened-wt-link-')
    const linked = join(container, 'wt')
    symlinkSync(real, linked)
    expect(resolveOpenedAgentConfigPaths(linked, [{ path: '.codex', createIfMissing: true }])).toEqual([
      join(realpathSync(real), '.codex')
    ])
  })
})
