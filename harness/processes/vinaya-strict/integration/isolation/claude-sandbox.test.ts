import { describe, expect, it } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { CREDENTIAL_HOME_ROUTES, credentialDenyRead } from '@harness/kernel/adapters/agents/claude-code/settings'
import { devToolsSocketRoot } from '@harness/kernel/tools/dev-tools-registration'
import {
  buildClaudeSandboxSettings,
  CLAUDE_SANDBOX_ALLOWED_DOMAINS,
  CLAUDE_SANDBOX_EXCLUDED_COMMANDS,
  claudeRunsCommandUnsandboxed,
  resolveClaudeConfinement
} from '@harness/kernel/adapters/agents/claude-code/sandbox'
import { type ConfinementRequest, resolveBunInstallCacheDir } from '@harness/kernel/isolation/confinement'
import { resolveGitCommonDir, resolveGitDir } from '@harness/kernel/connectors/git/git-dirs'

/** Claude's standalone sandbox settings, its confinement resolver and its unsandboxed-line rule. */

function tempDir(prefix: string): string {
  // `realpathSync`: on macOS `tmpdir()` is `/var/...`, a symlink to
  // `/private/var/...`, and the profile builder writes the CANONICAL path.
  // Comparing against the uncanonical one fails on Darwin only — the exact
  // host this boundary is built for. Canonicalise here, once.
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

/**
 * Principal ruling 1, failure 2: a REAL git repo with a REAL linked
 * worktree (`git worktree add`) — a plain temp directory never exercises
 * `resolveGitCommonDir`'s own `git -C <dir> rev-parse --git-common-dir`,
 * since that call fails outright on a non-worktree and contributes nothing.
 */
function initRealGitWorktree(): { repoDir: string; worktreeDir: string; gitCommonDir: string } {
  const repoDir = tempDir('vinaya-wb-git-common-repo-')
  execFileSync('git', ['init', '-b', 'main', repoDir])
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
  execFileSync('git', ['-C', repoDir, 'commit', '--allow-empty', '-m', 'initial'])
  const worktreeDir = join(repoDir, '.worktrees', 'task', 'x', '1')
  execFileSync('git', ['-C', repoDir, 'worktree', 'add', worktreeDir, '-b', 'task/x/1'])
  const gitCommonDir = realpathSync(
    execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8'
    }).trim()
  )
  return { repoDir, worktreeDir, gitCommonDir }
}

describe('buildClaudeSandboxSettings — O2 the generated sandbox block', () => {
  function request(overrides: Partial<ConfinementRequest> = {}): ConfinementRequest {
    return {
      role: 'developer',
      agent: 'claude',
      worktreeDir: tempDir('vinaya-claude-settings-wt-'),
      scratchDir: tempDir('vinaya-claude-settings-scratch-'),
      allowedHosts: [...CLAUDE_SANDBOX_ALLOWED_DOMAINS],
      ...overrides
    }
  }

  it('sets enabled/failIfUnavailable/allowUnsandboxedCommands exactly as the brief specifies', () => {
    const settings = buildClaudeSandboxSettings(request())
    expect(settings.sandbox.enabled).toBe(true)
    expect(settings.sandbox.failIfUnavailable).toBe(true)
    expect(settings.sandbox.allowUnsandboxedCommands).toBe(false)
  })

  it('runs no Bash command outside Claude’s sandbox, including git fetch and pull', () => {
    const settings = buildClaudeSandboxSettings(request())
    expect(settings.sandbox.excludedCommands).toEqual(CLAUDE_SANDBOX_EXCLUDED_COMMANDS)
    expect(settings.sandbox.excludedCommands).toEqual([])
    expect(settings.sandbox.excludedCommands).not.toContain('gh *')
    expect(settings.sandbox.excludedCommands).not.toContain('git push *')
  })

  it('O3: network.allowedDomains is always the fixed CLAUDE_SANDBOX_ALLOWED_DOMAINS list, never request.allowedHosts — and carries no other key (strictAllowlist is added later, by writeDispatchSettings)', () => {
    const settings = buildClaudeSandboxSettings(request({ allowedHosts: ['not-the-fixed-list.example.com'] }))
    expect(settings.sandbox.network.allowedDomains).toEqual([...CLAUDE_SANDBOX_ALLOWED_DOMAINS])
    expect(settings.sandbox.network.allowedDomains).not.toContain('not-the-fixed-list.example.com')
    expect(Object.keys(settings.sandbox.network)).toEqual(['allowedDomains'])
  })

  it('O3: the fixed list names GitHub, the npm registry and the agent vendor’s own API host', () => {
    const settings = buildClaudeSandboxSettings(request())
    expect(settings.sandbox.network.allowedDomains).toContain('github.com')
    expect(settings.sandbox.network.allowedDomains).toContain('registry.npmjs.org')
    expect(settings.sandbox.network.allowedDomains).toContain('api.anthropic.com')
  })

  it('grants writes only to the worktree and scratch and hides all driver-tool sockets from Bash reads', () => {
    const worktreeDir = tempDir('vinaya-claude-settings-wt-')
    const scratchDir = tempDir('vinaya-claude-settings-scratch-')
    const settings = buildClaudeSandboxSettings(request({ worktreeDir, scratchDir }))

    expect(settings.sandbox.filesystem.allowWrite).toEqual([
      realpathSync(worktreeDir),
      realpathSync(scratchDir),
      resolveBunInstallCacheDir()
    ])
    expect(settings.sandbox.filesystem.denyRead).toEqual([devToolsSocketRoot()])
    expect(settings.sandbox.filesystem.allowRead).toEqual([])
    expect(Object.keys(settings.sandbox.filesystem).sort()).toEqual(['allowRead', 'allowWrite', 'denyRead'])
  })

  it('O1/O3: denies every route of the one credential list under the real home through sandbox.credentials.files in deny mode', () => {
    const settings = buildClaudeSandboxSettings(request())
    const realHome = realpathSync(homedir())
    const paths = settings.sandbox.credentials.files.map((f) => f.path)
    expect(paths).toEqual(CREDENTIAL_HOME_ROUTES.map((route) => join(realHome, route)))
    for (const route of CREDENTIAL_HOME_ROUTES) expect(paths).toContain(join(realHome, route))
    for (const f of settings.sandbox.credentials.files) expect(f.mode).toBe('deny')
  })

  it('O2: the loop dispatch and an Engine role deny the same credential routes under the same home', () => {
    const settings = buildClaudeSandboxSettings(request())
    const realHome = realpathSync(homedir())
    const engineDenied = credentialDenyRead({ HOME: realHome })
    expect(engineDenied).toEqual(CREDENTIAL_HOME_ROUTES.map((route) => join(realHome, route)))
    expect(settings.sandbox.credentials.files.map((f) => f.path)).toEqual(engineDenied)
  })

  it('O1: still covers every location the loop dispatch denied before, the gh token file among them', () => {
    const settings = buildClaudeSandboxSettings(request())
    const realHome = realpathSync(homedir())
    const denied = settings.sandbox.credentials.files.map((f) => f.path)
    const covered = (path: string): boolean => denied.some((d) => path === d || path.startsWith(`${d}${sep}`))
    for (const path of [
      join(realHome, '.ssh'),
      join(realHome, '.aws'),
      join(realHome, '.config', 'gh', 'hosts.yml'),
      join(realHome, '.codex', 'auth.json'),
      join(realHome, '.claude', '.credentials.json')
    ]) {
      expect(covered(path)).toBe(true)
    }
  })

  it('O4: no denied route is, or contains, a directory the dispatch grants', () => {
    const scratchDir = tempDir('vinaya-claude-settings-scratch-')
    const settings = buildClaudeSandboxSettings(request({ scratchDir }))
    const granted = settings.sandbox.filesystem.allowWrite
    expect(granted).toContain(realpathSync(scratchDir))
    for (const { path: denied } of settings.sandbox.credentials.files) {
      for (const dir of granted) {
        expect(dir).not.toBe(denied)
        expect(dir.startsWith(`${denied}${sep}`)).toBe(false)
      }
    }
  })

  it('O1: keeps the home readable except named credentials and the driver-tool socket root', () => {
    const settings = buildClaudeSandboxSettings(request())
    expect(settings.permissionsDeny).toEqual([])
    expect(settings.sandbox.filesystem.denyRead).toEqual([devToolsSocketRoot()])
  })

  it('canonicalizes every substituted path — an unresolved symlinked worktree still resolves to the real target', () => {
    const realDir = tempDir('vinaya-claude-settings-real-')
    const parent = tempDir('vinaya-claude-settings-link-parent-')
    const linkedWorktree = join(parent, 'wt-link')
    symlinkSync(realDir, linkedWorktree)
    const scratchDir = tempDir('vinaya-claude-settings-scratch-')

    const settings = buildClaudeSandboxSettings(request({ worktreeDir: linkedWorktree, scratchDir }))
    expect(settings.sandbox.filesystem.allowWrite).toContain(realpathSync(realDir))
    expect(settings.sandbox.filesystem.allowWrite).not.toContain(linkedWorktree)
  })

  it('grants the exact linked git dir while Claude supplies its shared common-dir access', () => {
    const { repoDir, worktreeDir, gitCommonDir } = initRealGitWorktree()
    const scratchDir = tempDir('vinaya-claude-settings-scratch-')
    try {
      const settings = buildClaudeSandboxSettings(request({ worktreeDir, scratchDir }))
      expect(settings.sandbox.filesystem.allowWrite).toEqual([
        realpathSync(worktreeDir),
        realpathSync(scratchDir),
        resolveBunInstallCacheDir(),
        resolveGitDir(worktreeDir)!
      ])
      expect(settings.sandbox.filesystem.allowWrite).not.toContain(gitCommonDir)
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })
})

describe('resolveClaudeConfinement — O1/O2/O5 the Claude half of the provider-neutral interface', () => {
  function request(): ConfinementRequest {
    return {
      role: 'developer',
      agent: 'claude',
      worktreeDir: tempDir('vinaya-claude-confinement-wt-'),
      scratchDir: tempDir('vinaya-claude-confinement-scratch-'),
      allowedHosts: [...CLAUDE_SANDBOX_ALLOWED_DOMAINS]
    }
  }

  it('is always confined on darwin — needs nothing installed', () => {
    const result = resolveClaudeConfinement(request(), {
      platform: 'darwin',
      linuxTools: { available: false, missing: ['bwrap', 'socat'] },
      developerDir: null
    })
    expect(result.ok).toBe(true)
    expect(result.confined).toBe(true)
    if (result.confined) expect(result.settings.sandbox.enabled).toBe(true)
  })

  it('is confined on linux when bwrap and socat are both present', () => {
    const result = resolveClaudeConfinement(request(), {
      platform: 'linux',
      linuxTools: { available: true, missing: [] },
      developerDir: null
    })
    expect(result.confined).toBe(true)
  })

  it('reports missing confinement, naming the missing tool, on linux without bubblewrap — never installs it', () => {
    const result = resolveClaudeConfinement(request(), {
      platform: 'linux',
      linuxTools: { available: false, missing: ['bwrap'] },
      developerDir: null
    })
    expect(result.confined).toBe(false)
    if (!result.confined) {
      expect(result.warning).toContain('bwrap')
      expect(result.warning.toLowerCase()).not.toContain('install this for you')
      // Structural, for a caller logging the
      // fact to the Vinaya Log rather than parsing `warning`'s own prose.
      expect(result.missingTools).toEqual(['bwrap'])
    }
  })

  it('reports missing confinement, naming both missing tools, on linux without either', () => {
    const result = resolveClaudeConfinement(request(), {
      platform: 'linux',
      linuxTools: { available: false, missing: ['bwrap', 'socat'] },
      developerDir: null
    })
    expect(result.confined).toBe(false)
    if (!result.confined) {
      expect(result.warning).toContain('bwrap')
      expect(result.warning).toContain('socat')
      expect(result.missingTools).toEqual(['bwrap', 'socat'])
    }
  })

  it('reports missing confinement, naming the platform, when no mechanism exists', () => {
    const result = resolveClaudeConfinement(request(), {
      platform: 'win32',
      linuxTools: { available: false, missing: ['bwrap', 'socat'] },
      developerDir: null
    })
    expect(result.confined).toBe(false)
    if (!result.confined) {
      expect(result.warning).toContain('win32')
      expect(result.missingTools).toEqual([])
    }
  })

  it('a resolved, confined launch carries the SAME scratchDir the request named', () => {
    const req = request()
    const result = resolveClaudeConfinement(req, {
      platform: 'darwin',
      linuxTools: { available: false, missing: [] },
      developerDir: null
    })
    expect(result.confined).toBe(true)
    if (result.confined) expect(result.scratchDir).toBe(req.scratchDir)
  })
})

describe('claudeRunsCommandUnsandboxed — every Bash command stays sandboxed', () => {
  it('keeps bare git fetch/pull inside the sandbox', () => {
    expect(claudeRunsCommandUnsandboxed('git fetch origin')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git pull --ff-only')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git fetch --upload-pack=./script .')).toBe(false)
  })

  it('O4: keeps bare `gh` and `git push` INSIDE the sandbox — they are no longer excluded, so a forge write/read runs confined and its credential is denied', () => {
    expect(claudeRunsCommandUnsandboxed('gh issue view 1026 --json number,title')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('gh pr view 1')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git push origin HEAD')).toBe(false)
  })

  it('keeps a CHAINED excluded command inside the sandbox — a suffix `; echo`, a `&&`, a pipe, a `cd …&&` prefix, a substitution', () => {
    expect(claudeRunsCommandUnsandboxed('git fetch origin; echo "exit $?"')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git pull --ff-only && echo done')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git fetch origin | cat')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('cd /tmp && git fetch origin')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git fetch "$(cat x)"')).toBe(false)
  })

  it('keeps a non-excluded command inside the sandbox (its forge reads must be denied, not run with the credential)', () => {
    expect(claudeRunsCommandUnsandboxed('bun apps/cli/src/index.ts check --all')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git status')).toBe(false)
    expect(claudeRunsCommandUnsandboxed('git -C /some/dir push origin HEAD')).toBe(false)
  })
})
