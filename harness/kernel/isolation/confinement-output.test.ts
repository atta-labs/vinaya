/**
 * Pins the exact text the confinement builders generate for fixed inputs, so a
 * move of any builder between modules is checked against output that does not
 * change. Every host-dependent value — the home folder, bun's install cache,
 * the worktree's git directory, the driver-tool socket root and the resolved
 * real paths — is replaced by a placeholder after the builder ran, so the same
 * expected output holds on macOS and on Linux. No fake value is passed into a
 * builder: each builder reads its host facts itself, and that read is part of
 * what is pinned.
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { devToolsSocketRoot } from '../tools/dev-tools-registration.js'
import { buildWorkerEnv, type ConfinementRequest, resolveBunInstallCacheDir } from './confinement.js'
import { resolveGitDir } from '../connectors/git/git-dirs.js'
import {
  buildClaudeSandboxSettings,
  claudeSandboxProbeArgs,
  resolveClaudeConfinement
} from '../adapters/agents/claude-code/sandbox.js'
import {
  buildCodexSandboxConfigToml,
  codexSandboxProbeArgs,
  resolveCodexConfinement
} from '../adapters/agents/codex/sandbox.js'

const realOrSelf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

const root = realOrSelf(mkdtempSync(join(tmpdir(), 'confinement-output-')))
const worktreeDir = join(root, 'worktree')
const scratchDir = join(root, 'scratch')
const reviewDir = join(root, 'review-out')
const controllerDir = join(root, 'controller-store')
for (const dir of [worktreeDir, scratchDir, reviewDir, controllerDir]) mkdirSync(dir, { recursive: true })
execFileSync('git', ['init', '--quiet', worktreeDir], { stdio: 'ignore' })

afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Replaces each host-dependent value, longest first, so a nested path keeps its most specific placeholder. */
function normalize<T>(value: T): T {
  const hostValues = (
    [
      [resolveGitDir(worktreeDir) ?? '', '<GIT_DIR>'],
      [worktreeDir, '<WORKTREE>'],
      [scratchDir, '<SCRATCH>'],
      [reviewDir, '<REVIEW_DIR>'],
      [controllerDir, '<CONTROLLER_DIR>'],
      [resolveBunInstallCacheDir(), '<BUN_CACHE>'],
      [devToolsSocketRoot(), '<SOCKET_ROOT>'],
      [realOrSelf(devToolsSocketRoot()), '<SOCKET_ROOT>'],
      [realOrSelf(homedir()), '<HOME>'],
      [homedir(), '<HOME>']
    ] as Array<[string, string]>
  )
    .filter(([host]) => host !== '')
    .sort((a, b) => b[0].length - a[0].length)
  let text = JSON.stringify(value)
  for (const [host, placeholder] of hostValues) text = text.replaceAll(JSON.stringify(host).slice(1, -1), placeholder)
  return JSON.parse(text) as T
}

const request: ConfinementRequest = {
  role: 'developer',
  agent: 'claude',
  worktreeDir,
  scratchDir,
  allowedHosts: ['github.com', 'registry.npmjs.org'],
  extraWritableDirs: [reviewDir],
  controllerOwnedDirs: [controllerDir]
}

const ALLOWED_DOMAINS = [
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'registry.npmjs.org',
  'api.anthropic.com'
]

const CREDENTIAL_ROUTES = [
  '.ssh',
  '.aws',
  '.config/gh',
  '.git-credentials',
  '.config/git/credentials',
  '.netrc',
  '.gnupg',
  '.codex/auth.json',
  '.claude/.credentials.json',
  'Library/Keychains',
  '.local/share/keyrings'
]

const EXPECTED_CLAUDE_SETTINGS = {
  sandbox: {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    excludedCommands: [],
    network: { allowedDomains: ALLOWED_DOMAINS },
    filesystem: {
      denyRead: ['<SOCKET_ROOT>'],
      allowRead: [],
      allowWrite: ['<WORKTREE>', '<SCRATCH>', '<BUN_CACHE>', '<GIT_DIR>', '<REVIEW_DIR>'],
      denyWrite: ['<CONTROLLER_DIR>']
    },
    credentials: { files: CREDENTIAL_ROUTES.map((route) => ({ path: `<HOME>/${route}`, mode: 'deny' })) }
  },
  permissionsDeny: []
}

const EXPECTED_CLAUDE_OPT_IN_NETWORK = { allowedDomains: ALLOWED_DOMAINS, allowAllUnixSockets: true }

const EXPECTED_CODEX_CONFIG = [
  'sandbox_mode = "workspace-write"',
  'web_search = "live"',
  '',
  '[sandbox_workspace_write]',
  'network_access = true',
  '',
  '[features.network_proxy]',
  'enabled = true',
  '',
  '[features.network_proxy.domains]',
  '"github.com" = "allow"',
  '"registry.npmjs.org" = "allow"',
  '"developers.openai.com" = "allow"',
  '"platform.openai.com" = "allow"',
  '"docs.anthropic.com" = "allow"',
  '"code.claude.com" = "allow"',
  ''
].join('\n')

const EXPECTED_WORKER_ENV = {
  PATH: '/usr/bin:/bin',
  LANG: 'attribution-wins',
  HOME: '/home/someone',
  HTTPS_PROXY: 'http://proxy.example:3128',
  HTTP_PROXY: 'http://proxy.example:3128',
  NO_PROXY: 'localhost',
  TMPDIR: '/tmp',
  USER: 'someone',
  LOGNAME: 'someone',
  VINAYA_TASK: '7'
}

const EXPECTED_CLAUDE_PROBE_ARGS = [
  '-p',
  '--verbose',
  '--output-format',
  'stream-json',
  '--model',
  'haiku',
  '--max-turns',
  '3',
  '--tools',
  'Bash',
  '--allowedTools',
  'Bash(echo vinaya-sandbox-probe-ok)',
  '--strict-mcp-config',
  '--settings',
  '<SETTINGS_PATH>'
]

const EXPECTED_CODEX_PROBE_ARGS = ['sandbox', '--config', 'sandbox_mode="workspace-write"']

const EXPECTED_CLAUDE_WARNINGS = [
  {
    ok: true,
    confined: false,
    warning: "Claude Code's own sandbox needs bwrap and socat on Linux; missing: bwrap, socat.",
    missingTools: ['bwrap', 'socat']
  },
  {
    ok: true,
    confined: false,
    warning: "Claude Code's own sandbox needs bwrap and socat on Linux; missing: socat.",
    missingTools: ['socat']
  },
  {
    ok: true,
    confined: false,
    warning: "Claude Code's own sandbox names no mechanism for platform 'win32'.",
    missingTools: []
  }
]

const EXPECTED_CODEX_REFUSALS = [
  { ok: false, reason: "Codex's own sandbox and network proxy need bwrap on Linux; missing: bwrap" },
  { ok: false, reason: "Codex's own sandbox and network proxy name no mechanism for platform 'win32'" }
]

describe('confinement builders — pinned output', () => {
  it('the standalone Claude sandbox settings', () => {
    expect(normalize(buildClaudeSandboxSettings(request)) as unknown).toEqual(EXPECTED_CLAUDE_SETTINGS)
  })

  it('the Claude sandbox settings with the Linux Unix-socket opt-in', () => {
    expect(
      normalize(buildClaudeSandboxSettings(request, { allowAllUnixSockets: true })).sandbox.network as unknown
    ).toEqual(EXPECTED_CLAUDE_OPT_IN_NETWORK)
  })

  it('the Codex sandbox configuration', () => {
    expect(buildCodexSandboxConfigToml(request)).toBe(EXPECTED_CODEX_CONFIG)
  })

  it('the worker environment', () => {
    const env = buildWorkerEnv(
      {
        PATH: '/usr/bin:/bin',
        LANG: 'C',
        HOME: '/home/someone',
        HTTPS_PROXY: 'http://proxy.example:3128',
        HTTP_PROXY: 'http://proxy.example:3128',
        NO_PROXY: 'localhost',
        TMPDIR: '/tmp',
        USER: 'someone',
        LOGNAME: 'someone',
        SSH_AUTH_SOCK: '/tmp/agent.sock',
        GITHUB_TOKEN: 'not-passed-through'
      },
      { VINAYA_TASK: '7', LANG: 'attribution-wins' }
    )
    expect(env).toEqual(EXPECTED_WORKER_ENV)
  })

  it('both sandbox probe argument builders', () => {
    expect(claudeSandboxProbeArgs('<SETTINGS_PATH>')).toEqual(EXPECTED_CLAUDE_PROBE_ARGS)
    expect(codexSandboxProbeArgs('sandbox_mode = "workspace-write"\n')).toEqual(EXPECTED_CODEX_PROBE_ARGS)
    expect(codexSandboxProbeArgs('default_permissions = "vinaya_writer"\nweb_search = "live"\n')).toEqual([
      'sandbox',
      '--config',
      'default_permissions="vinaya_writer"'
    ])
    expect(codexSandboxProbeArgs('web_search = "live"\n')).toBeNull()
  })

  it('the Claude resolver warnings', () => {
    const missingBoth = resolveClaudeConfinement(request, {
      platform: 'linux',
      linuxTools: { available: false, missing: ['bwrap', 'socat'] },
      developerDir: null
    })
    const missingOne = resolveClaudeConfinement(request, {
      platform: 'linux',
      linuxTools: { available: false, missing: ['socat'] },
      developerDir: null
    })
    const otherPlatform = resolveClaudeConfinement(request, {
      platform: 'win32',
      linuxTools: { available: true, missing: [] },
      developerDir: null
    })
    expect([missingBoth, missingOne, otherPlatform] as unknown).toEqual(EXPECTED_CLAUDE_WARNINGS)
  })

  it('the Codex resolver refusals', () => {
    const missing = resolveCodexConfinement(request, {
      platform: 'linux',
      linuxTools: { available: false, missing: ['bwrap'] },
      developerDir: null
    })
    const otherPlatform = resolveCodexConfinement(request, {
      platform: 'win32',
      linuxTools: { available: true, missing: [] },
      developerDir: null
    })
    expect([missing, otherPlatform] as unknown).toEqual(EXPECTED_CODEX_REFUSALS)
  })
})
