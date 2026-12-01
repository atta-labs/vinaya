import { describe, expect, it } from 'vitest'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addCodexWritableDirs } from '../../loops/dev-review/dispatch/dispatch'
import { CLAUDE_SANDBOX_ALLOWED_DOMAINS } from '@harness/kernel/adapters/agents/claude-code/sandbox'
import {
  buildCodexSandboxConfigToml,
  DOCUMENTATION_HOSTS,
  LINUX_CODEX_SANDBOX_TOOLS,
  resolveCodexConfinement
} from '@harness/kernel/adapters/agents/codex/sandbox'
import {
  checkLinuxSandboxTools,
  type ConfinementRequest,
  type LinuxSandboxToolDeps
} from '@harness/kernel/isolation/confinement'

/** Codex's standalone sandbox configuration and its confinement resolver. */

function tempDir(prefix: string): string {
  // `realpathSync`: on macOS `tmpdir()` is `/var/...`, a symlink to
  // `/private/var/...`, and the profile builder writes the CANONICAL path.
  // Comparing against the uncanonical one fails on Darwin only — the exact
  // host this boundary is built for. Canonicalise here, once.
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

describe('buildCodexSandboxConfigToml — O1/O2/O5 the generated config.toml', () => {
  function request(overrides: Partial<ConfinementRequest> = {}): ConfinementRequest {
    return {
      role: 'developer',
      agent: 'codex',
      worktreeDir: tempDir('vinaya-codex-settings-wt-'),
      scratchDir: tempDir('vinaya-codex-settings-scratch-'),
      allowedHosts: [...CLAUDE_SANDBOX_ALLOWED_DOMAINS],
      ...overrides
    }
  }

  it('sets sandbox_mode to workspace-write and sandbox_workspace_write.network_access to true', () => {
    const toml = buildCodexSandboxConfigToml(request())
    expect(toml).toContain('sandbox_mode = "workspace-write"')
    expect(toml).toContain('[sandbox_workspace_write]')
    expect(toml).toContain('network_access = true')
  })

  it('enables the network_proxy feature and names every allowed host under features.network_proxy.domains as "allow"', () => {
    const toml = buildCodexSandboxConfigToml(request({ allowedHosts: ['github.com', 'registry.npmjs.org'] }))
    expect(toml).toContain('[features.network_proxy]')
    expect(toml).toContain('enabled = true')
    expect(toml).toContain('[features.network_proxy.domains]')
    expect(toml).toContain('"github.com" = "allow"')
    expect(toml).toContain('"registry.npmjs.org" = "allow"')
    // O5: a domain list limits WHERE traffic goes, never WHAT is sent to an
    // already-allowed host — this function never writes a "deny" entry,
    // since nothing dispatched here needs one named to stay refused by
    // default (an absent entry already refuses).
    expect(toml).not.toContain('"deny"')
  })

  it('never names sandbox_workspace_write.writable_roots — the task worktree is the implicit primary workspace, and the scratch/extra dirs travel through addCodexWritableDirs instead', () => {
    const toml = buildCodexSandboxConfigToml(request())
    expect(toml).not.toContain('writable_roots')
  })

  it('O9: sets the top-level web_search key to "live", independent of the sandboxed-command network domain rules', () => {
    const toml = buildCodexSandboxConfigToml(request())
    expect(toml).toContain('web_search = "live"')
  })

  it('escapes a double quote or backslash in a substituted host for the TOML string-literal syntax', () => {
    const toml = buildCodexSandboxConfigToml(request({ allowedHosts: ['exa"mple.com', 'back\\slash.com'] }))
    expect(toml).toContain('"exa\\"mple.com" = "allow"')
    expect(toml).toContain('"back\\\\slash.com" = "allow"')
  })

  it('O5: names every official documentation host under features.network_proxy.domains, alongside the request hosts, so a confined Codex Developer can READ a page its web search found', () => {
    const toml = buildCodexSandboxConfigToml(request({ allowedHosts: ['github.com'] }))
    expect(toml).toContain('"github.com" = "allow"')
    for (const host of DOCUMENTATION_HOSTS) {
      expect(toml).toContain(`"${host}" = "allow"`)
    }
    // The live gap this closes: curl to developers.openai.com was refused as
    // "domain is not on the allowlist" — web search found the page, the proxy
    // blocked reading it.
    expect(toml).toContain('"developers.openai.com" = "allow"')
  })

  it('O5: does not duplicate a host already in allowedHosts even if it is also a documentation host', () => {
    const toml = buildCodexSandboxConfigToml(request({ allowedHosts: ['developers.openai.com', 'github.com'] }))
    const occurrences = toml.split('"developers.openai.com" = "allow"').length - 1
    expect(occurrences).toBe(1)
  })
})

describe('checkLinuxCodexSandboxTools — O4 detection (fakes, never a real install check)', () => {
  function deps(present: readonly string[]): LinuxSandboxToolDeps {
    return { commandExists: (bin) => present.includes(bin) }
  }

  it('reports available when bwrap resolves', () => {
    const result = checkLinuxSandboxTools(LINUX_CODEX_SANDBOX_TOOLS, deps([...LINUX_CODEX_SANDBOX_TOOLS]))
    expect(result).toEqual({ available: true, missing: [] })
  })

  it('names bwrap as missing when absent — never socat, which Codex own network proxy does not need', () => {
    const result = checkLinuxSandboxTools(LINUX_CODEX_SANDBOX_TOOLS, deps([]))
    expect(result.available).toBe(false)
    expect(result.missing).toEqual(['bwrap'])
  })

  it("socat presence alone does not satisfy this check — it is Claude's own egress-bridge tool, not Codex's", () => {
    const result = checkLinuxSandboxTools(LINUX_CODEX_SANDBOX_TOOLS, deps(['socat']))
    expect(result.available).toBe(false)
    expect(result.missing).toEqual(['bwrap'])
  })
})

describe('resolveCodexConfinement — O1/O2/O4/O5 the Codex half of the provider-neutral interface', () => {
  function request(): ConfinementRequest {
    return {
      role: 'developer',
      agent: 'codex',
      worktreeDir: tempDir('vinaya-codex-confinement-wt-'),
      scratchDir: tempDir('vinaya-codex-confinement-scratch-'),
      allowedHosts: [...CLAUDE_SANDBOX_ALLOWED_DOMAINS]
    }
  }

  it('is always available on darwin — needs nothing installed', () => {
    const result = resolveCodexConfinement(request(), {
      platform: 'darwin',
      linuxTools: { available: false, missing: ['bwrap'] },
      developerDir: null
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.configToml).toContain('sandbox_mode = "workspace-write"')
  })

  it('is available on linux when bwrap is present', () => {
    const result = resolveCodexConfinement(request(), {
      platform: 'linux',
      linuxTools: { available: true, missing: [] },
      developerDir: null
    })
    expect(result.ok).toBe(true)
  })

  it('O4: refuses — never a silent unconfined fallback — on linux without bwrap, naming the missing capability', () => {
    const result = resolveCodexConfinement(request(), {
      platform: 'linux',
      linuxTools: { available: false, missing: ['bwrap'] },
      developerDir: null
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toContain('bwrap')
      expect(result.reason.toLowerCase()).not.toContain('install this for you')
    }
  })

  it('O4: refuses, naming the platform, on a platform with no named mechanism', () => {
    const result = resolveCodexConfinement(request(), {
      platform: 'win32',
      linuxTools: { available: false, missing: ['bwrap'] },
      developerDir: null
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('win32')
  })

  it('a resolved launch carries the SAME allowed hosts the request named, mapped to "allow"', () => {
    const result = resolveCodexConfinement(request(), {
      platform: 'darwin',
      linuxTools: { available: true, missing: [] },
      developerDir: null
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      for (const host of CLAUDE_SANDBOX_ALLOWED_DOMAINS) expect(result.configToml).toContain(`"${host}" = "allow"`)
    }
  })
})
