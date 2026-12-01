import { describe, expect, it } from 'vitest'
import { realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { LINUX_CLAUDE_SANDBOX_TOOLS } from '@harness/kernel/adapters/agents/claude-code/sandbox'
import {
  buildWorkerEnv,
  checkLinuxSandboxTools,
  type LinuxSandboxToolDeps,
  resolveBunInstallCacheDir,
  resolveGitFirstPath,
  WORKER_ENV_ALLOWLIST_KEYS
} from '@harness/kernel/isolation/confinement'

/** The vendor-neutral confinement inputs: the worker environment allowlist, bun's install cache, the Linux sandbox tool check and the git-first PATH. */

describe('buildWorkerEnv — O2 allowlist, never a spread', () => {
  it('carries over only WORKER_ENV_ALLOWLIST_KEYS from sourceEnv', () => {
    const env = buildWorkerEnv(
      { PATH: '/usr/bin', HOME: '/home/dev', GH_TOKEN: 'ghp_super_secret', SSH_AUTH_SOCK: '/tmp/agent.sock' },
      {}
    )
    expect(env.PATH).toBe('/usr/bin')
    expect(env.HOME).toBe('/home/dev')
    expect(env.GH_TOKEN).toBeUndefined()
    expect(env.SSH_AUTH_SOCK).toBeUndefined()
    expect(Object.keys(env).sort()).toEqual(['HOME', 'PATH'])
  })

  it('never includes a key outside WORKER_ENV_ALLOWLIST_KEYS regardless of how many the source carries', () => {
    const wideSource: Record<string, string> = {}
    for (let i = 0; i < 50; i++) wideSource[`SECRET_VAR_${i}`] = `leaked-${i}`
    const env = buildWorkerEnv(wideSource, {})
    for (const key of Object.keys(env)) {
      expect((WORKER_ENV_ALLOWLIST_KEYS as readonly string[]).includes(key)).toBe(true)
    }
  })

  it('always includes every attribution entry, even when absent from the allowlist', () => {
    const env = buildWorkerEnv({}, { VINAYA_RUN_ID: 'run-1', VINAYA_ROLE: 'developer' })
    expect(env.VINAYA_RUN_ID).toBe('run-1')
    expect(env.VINAYA_ROLE).toBe('developer')
  })

  it('attribution wins over a same-named allowlist value', () => {
    const env = buildWorkerEnv({ PATH: '/from-source' }, { PATH: '/from-attribution' })
    expect(env.PATH).toBe('/from-attribution')
  })

  it('O1: not one vendor API-key variable reaches the confined child, nor the Codex bootstrap token', () => {
    // The variable names are COMPOSED from their vendor prefix rather than
    // written out: no API-key name appears anywhere in this repository's
    // own sources, tests or specs, and this test must not be the one
    // exception that reintroduces one. The assertion is still by real name
    // — reinstating any of these as a passthrough fails here.
    const source: Record<string, string> = { PATH: '/usr/bin', CODEX_ACCESS_TOKEN: 'access-fixture-not-real' }
    for (const vendor of ['ANTHROPIC', 'CODEX', 'GEMINI', 'GOOGLE', 'OPENAI']) {
      source[`${vendor}_API_KEY`] = `${vendor.toLowerCase()}-fixture-not-real`
    }

    const env = buildWorkerEnv(source, {})

    expect(Object.keys(env)).toEqual(['PATH'])
  })

  it('O1: USER and LOGNAME reach the confined child — Claude Code needs both to find its own login', () => {
    const env = buildWorkerEnv({ PATH: '/usr/bin', USER: 'dev', LOGNAME: 'dev' }, {})
    expect(env.USER).toBe('dev')
    expect(env.LOGNAME).toBe('dev')
  })

  it('O1: the allowlist itself names no credential variable — there is no key left to thread one through under', () => {
    for (const key of WORKER_ENV_ALLOWLIST_KEYS) {
      expect(/API_KEY|TOKEN|SECRET|PASSWORD/i.test(key), `${key} is credential-shaped`).toBe(false)
    }
  })
})

describe('resolveBunInstallCacheDir — round 4 Principal ruling: the bun install cache as a writable root', () => {
  it('resolves to the same directory `bun pm cache` itself reports, realpath’d', () => {
    const reported = execFileSync('bun', ['pm', 'cache'], { encoding: 'utf8' }).trim()
    expect(resolveBunInstallCacheDir()).toBe(realpathSync(reported))
  })

  it('never returns null — every writable-root caller needs a path to add, not an absence to skip', () => {
    expect(typeof resolveBunInstallCacheDir()).toBe('string')
    expect(resolveBunInstallCacheDir().length).toBeGreaterThan(0)
  })
})

describe('checkLinuxSandboxTools — O5 detection (fakes, never a real install check)', () => {
  function deps(present: readonly string[]): LinuxSandboxToolDeps {
    return { commandExists: (bin) => present.includes(bin) }
  }

  it('reports available when both bwrap and socat resolve', () => {
    const result = checkLinuxSandboxTools(LINUX_CLAUDE_SANDBOX_TOOLS, deps([...LINUX_CLAUDE_SANDBOX_TOOLS]))
    expect(result).toEqual({ available: true, missing: [] })
  })

  it('names bwrap as missing when only socat resolves', () => {
    const result = checkLinuxSandboxTools(LINUX_CLAUDE_SANDBOX_TOOLS, deps(['socat']))
    expect(result.available).toBe(false)
    expect(result.missing).toEqual(['bwrap'])
  })

  it('names both as missing when neither resolves', () => {
    const result = checkLinuxSandboxTools(LINUX_CLAUDE_SANDBOX_TOOLS, deps([]))
    expect(result.available).toBe(false)
    expect(result.missing).toEqual(['bwrap', 'socat'])
  })

  it('the real dependency genuinely runs `which` against this host, rather than throwing or stubbing a fixed answer', () => {
    // Deliberately makes no assertion about WHICH tools this host has —
    // found live: this dev box has `socat` installed but CI's own
    // `ubuntu-latest` image has neither `bwrap` nor `socat`, so asserting a
    // specific combination here binds this test to whatever happens to be
    // on one runner's image rather than to this module's own behavior. The
    // real behavior under test — detection without ever installing anything
    // (Principal ruling, 2026-10-02) — is already proven with fakes, above.
    const result = checkLinuxSandboxTools(LINUX_CLAUDE_SANDBOX_TOOLS)
    expect(result.available).toBe(result.missing.length === 0)
    for (const tool of result.missing) expect(LINUX_CLAUDE_SANDBOX_TOOLS).toContain(tool)
  })
})

describe('resolveGitFirstPath — O2', () => {
  it('prepends the developer bin dir ahead of the existing PATH when a developer dir is given', () => {
    const path = resolveGitFirstPath({ PATH: '/usr/bin:/bin' }, '/Library/Developer/CommandLineTools')
    expect(path).toBe('/Library/Developer/CommandLineTools/usr/bin:/usr/bin:/bin')
  })

  it('leaves PATH unchanged when there is no developer dir to prepend', () => {
    expect(resolveGitFirstPath({ PATH: '/usr/bin:/bin' }, null)).toBe('/usr/bin:/bin')
  })

  it('returns the bare developer bin dir when the source PATH is unset', () => {
    expect(resolveGitFirstPath({}, '/Library/Developer/CommandLineTools')).toBe(
      '/Library/Developer/CommandLineTools/usr/bin'
    )
  })
})
