import { describe, expect, it } from 'vitest'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CODEX_POLICY_RULES_FILE,
  refreshStagedCodexLogin,
  resolveCodexAccessToken,
  stageCodexPolicyHome
} from '@harness/kernel/adapters/agents/codex/auth.js'

/** Codex's access token, its staged policy home and the operator login it stages and refreshes. */

function tempDir(prefix: string): string {
  // `realpathSync`: on macOS `tmpdir()` is `/var/...`, a symlink to
  // `/private/var/...`, and the profile builder writes the CANONICAL path.
  // Comparing against the uncanonical one fails on Darwin only — the exact
  // host this boundary is built for. Canonicalise here, once.
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

describe('resolveCodexAccessToken — subscription authentication', () => {
  it('reads only the access token from the cached Codex session', () => {
    let requestedPath = ''
    const token = resolveCodexAccessToken({}, '/home/dev', (path) => {
      requestedPath = path
      return JSON.stringify({ tokens: { access_token: 'fixture-access', refresh_token: 'must-not-cross' } })
    })
    expect(requestedPath).toBe('/home/dev/.codex/auth.json')
    expect(token).toBe('fixture-access')
  })

  it('refuses malformed or missing cached sessions', () => {
    expect(
      resolveCodexAccessToken(
        {},
        '/home/dev',
        () => null,
        () => null
      )
    ).toBeNull()
    expect(
      resolveCodexAccessToken(
        {},
        '/home/dev',
        () => '{bad',
        () => null
      )
    ).toBeNull()
    expect(
      resolveCodexAccessToken(
        {},
        '/home/dev',
        () => JSON.stringify({ tokens: {} }),
        () => null
      )
    ).toBeNull()
  })

  it('honors an explicitly brokered access token without reading auth.json', () => {
    let read = false
    const token = resolveCodexAccessToken({ CODEX_ACCESS_TOKEN: 'brokered' }, '/home/dev', () => {
      read = true
      return null
    })
    expect(token).toBe('brokered')
    expect(read).toBe(false)
  })

  it('loads a keychain-backed Codex session when auth.json is absent', () => {
    let requestedHome = ''
    const token = resolveCodexAccessToken(
      {},
      '/home/dev',
      () => null,
      (codexHome) => {
        requestedHome = codexHome
        return JSON.stringify({ tokens: { access_token: 'keychain-access', refresh_token: 'must-not-cross' } })
      }
    )
    expect(requestedHome).toBe('/home/dev/.codex')
    expect(token).toBe('keychain-access')
  })
})

describe('stageCodexPolicyHome — Issue #884 round 2 (F1): the floor rides a non-boundary Codex dispatch too', () => {
  const RULES = 'prefix_rule(pattern = ["sudo"], decision = "forbidden", justification = "x")\n'
  // An environment with no CODEX_HOME, so the login is read from `.codex`
  // under the fixture home whatever the test process's own environment holds.
  const NO_CODEX_HOME = {}

  function operatorHome(prefix: string, opts: { auth?: boolean; extraRule?: boolean } = {}): string {
    const realHome = tempDir(prefix)
    const codex = join(realHome, '.codex')
    mkdirSync(codex, { recursive: true })
    if (opts.auth !== false) {
      writeFileSync(join(codex, 'auth.json'), '{"tokens":{"access_token":"operator-token"}}')
    }
    writeFileSync(join(codex, 'config.toml'), 'model = "gpt-5.6-sol"\n')
    if (opts.extraRule) {
      mkdirSync(join(codex, 'rules'), { recursive: true })
      writeFileSync(join(codex, 'rules', 'operator.rules'), 'prefix_rule(pattern = ["foo"], decision = "prompt")\n')
    }
    return realHome
  }

  it('re-homes the operator ~/.codex by symlink and overlays a real rules dir carrying the floor', () => {
    const realHome = operatorHome('vinaya-codex-policy-op-', { extraRule: true })
    const targetDir = join(tempDir('vinaya-codex-policy-target-'), 'codex-home')

    const result = stageCodexPolicyHome({ targetDir, realHome, env: NO_CODEX_HOME, execpolicyRules: RULES })
    expect(result).not.toBeNull()
    expect(result?.codexHome).toBe(targetDir)

    // auth.json and config.toml are SYMLINKS to the operator's real files, so
    // authentication and configuration are exactly the unstaged run's.
    expect(lstatSync(join(targetDir, 'auth.json')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(targetDir, 'auth.json'))).toBe(join(realHome, '.codex', 'auth.json'))
    expect(readFileSync(join(targetDir, 'auth.json'), 'utf8')).toContain('operator-token')
    expect(lstatSync(join(targetDir, 'config.toml')).isSymbolicLink()).toBe(true)

    // rules is a REAL directory (not a symlink), carrying our floor as a real
    // file plus the operator's own rules symlinked through.
    expect(lstatSync(join(targetDir, 'rules')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(targetDir, 'rules', CODEX_POLICY_RULES_FILE)).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(targetDir, 'rules', CODEX_POLICY_RULES_FILE), 'utf8')).toBe(RULES)
    expect(lstatSync(join(targetDir, 'rules', 'operator.rules')).isSymbolicLink()).toBe(true)
  })

  it('returns null when the operator has no auth.json to re-home from (keychain-only login), never overriding CODEX_HOME', () => {
    const realHome = operatorHome('vinaya-codex-policy-noauth-', { auth: false })
    const targetDir = join(tempDir('vinaya-codex-policy-noauth-target-'), 'codex-home')
    expect(stageCodexPolicyHome({ targetDir, realHome, env: NO_CODEX_HOME, execpolicyRules: RULES })).toBeNull()
  })

  it('is idempotent across a resumed turn that reuses the same run-scoped path', () => {
    const realHome = operatorHome('vinaya-codex-policy-resume-')
    const targetDir = join(tempDir('vinaya-codex-policy-resume-target-'), 'codex-home')
    expect(stageCodexPolicyHome({ targetDir, realHome, env: NO_CODEX_HOME, execpolicyRules: RULES })).not.toBeNull()
    // A second call (a resumed turn) must not throw on the already-symlinked entries.
    const second = stageCodexPolicyHome({ targetDir, realHome, env: NO_CODEX_HOME, execpolicyRules: RULES })
    expect(second).not.toBeNull()
    expect(readFileSync(join(targetDir, 'rules', CODEX_POLICY_RULES_FILE), 'utf8')).toBe(RULES)
  })

  describe('O1–O3, O7 (task 4): sandboxConfigToml given — copy, never symlink, auth.json/config.toml', () => {
    const SANDBOX_TOML = 'sandbox_mode = "workspace-write"\n'

    it('copies auth.json as a real file, never a symlink, and its content matches the operator real file', () => {
      const realHome = operatorHome('vinaya-codex-sandbox-op-')
      const targetDir = join(tempDir('vinaya-codex-sandbox-target-'), 'codex-home')

      const result = stageCodexPolicyHome({
        targetDir,
        realHome,
        env: NO_CODEX_HOME,
        execpolicyRules: RULES,
        sandboxConfigToml: SANDBOX_TOML
      })
      expect(result).not.toBeNull()
      expect(lstatSync(join(targetDir, 'auth.json')).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(targetDir, 'auth.json'), 'utf8')).toContain('operator-token')
      // O7: never the operator's own real path — a real file has no link target to read.
      expect(() => readlinkSync(join(targetDir, 'auth.json'))).toThrow()
    })

    it("writes this run's OWN config.toml as a real file, never a symlink to — or the content of — the operator's real one", () => {
      const realHome = operatorHome('vinaya-codex-sandbox-op-cfg-')
      const targetDir = join(tempDir('vinaya-codex-sandbox-target-cfg-'), 'codex-home')

      const result = stageCodexPolicyHome({
        targetDir,
        realHome,
        env: NO_CODEX_HOME,
        execpolicyRules: RULES,
        sandboxConfigToml: SANDBOX_TOML
      })
      expect(result).not.toBeNull()
      expect(lstatSync(join(targetDir, 'config.toml')).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(targetDir, 'config.toml'), 'utf8')).toBe(SANDBOX_TOML)
    })

    it('O4: symlinks NO other operator ~/.codex entry through — the confined CODEX_HOME holds only auth.json, config.toml and rules/', () => {
      const realHome = operatorHome('vinaya-codex-sandbox-op-other-', { extraRule: true })
      // An entry the operator's real ~/.codex carries that is none of the three
      // this confined run is allowed — an installed plugin's cache, say.
      mkdirSync(join(realHome, '.codex', 'plugins'), { recursive: true })
      writeFileSync(join(realHome, '.codex', 'plugins', 'marker.json'), '{}')
      mkdirSync(join(realHome, '.codex', 'sessions'), { recursive: true })
      const targetDir = join(tempDir('vinaya-codex-sandbox-target-other-'), 'codex-home')

      stageCodexPolicyHome({
        targetDir,
        realHome,
        env: NO_CODEX_HOME,
        execpolicyRules: RULES,
        sandboxConfigToml: SANDBOX_TOML
      })
      expect(existsSync(join(targetDir, 'plugins'))).toBe(false)
      expect(existsSync(join(targetDir, 'sessions'))).toBe(false)
      // `rules/` still exists as a real directory, carrying the operator's
      // own authored rules symlinked through alongside this run's own floor —
      // O4 is about ~/.codex's OTHER top-level entries, never this one.
      expect(lstatSync(join(targetDir, 'rules')).isSymbolicLink()).toBe(false)
      expect(lstatSync(join(targetDir, 'rules', 'operator.rules')).isSymbolicLink()).toBe(true)
      // Only the three O4 names.
      expect(readdirSync(targetDir).sort()).toEqual(['auth.json', 'config.toml', 'rules'])
    })

    it('omitted (every pre-O1 caller): both files are symlinked through exactly as before, byte for byte', () => {
      const realHome = operatorHome('vinaya-codex-sandbox-omitted-')
      const targetDir = join(tempDir('vinaya-codex-sandbox-omitted-target-'), 'codex-home')

      const result = stageCodexPolicyHome({ targetDir, realHome, env: NO_CODEX_HOME, execpolicyRules: RULES })
      expect(result).not.toBeNull()
      expect(lstatSync(join(targetDir, 'auth.json')).isSymbolicLink()).toBe(true)
      expect(lstatSync(join(targetDir, 'config.toml')).isSymbolicLink()).toBe(true)
    })
  })
})

describe('the operator Codex login is read from the directory CODEX_HOME names, else .codex under the home', () => {
  const RULES = 'prefix_rule(pattern = ["sudo"], decision = "forbidden", justification = "x")\n'
  const SANDBOX_TOML = 'sandbox_mode = "workspace-write"\n'

  // A home whose `.codex` holds a login, and a separate Codex directory that
  // CODEX_HOME can name. Neither is the test process's own login.
  function fixture(opts: { codexHomeAuth?: boolean } = {}) {
    const realHome = tempDir('vinaya-codex-home-resolve-')
    mkdirSync(join(realHome, '.codex', 'rules'), { recursive: true })
    writeFileSync(join(realHome, '.codex', 'auth.json'), '{"tokens":{"access_token":"home-token"}}')
    writeFileSync(join(realHome, '.codex', 'home-only.json'), '{}')
    writeFileSync(
      join(realHome, '.codex', 'rules', 'home.rules'),
      'prefix_rule(pattern = ["a"], decision = "prompt")\n'
    )
    const codexHome = tempDir('vinaya-codex-home-resolve-env-')
    mkdirSync(join(codexHome, 'rules'), { recursive: true })
    if (opts.codexHomeAuth !== false) {
      writeFileSync(join(codexHome, 'auth.json'), '{"tokens":{"access_token":"env-token"}}')
    }
    writeFileSync(join(codexHome, 'env-only.json'), '{}')
    writeFileSync(join(codexHome, 'rules', 'env.rules'), 'prefix_rule(pattern = ["b"], decision = "prompt")\n')
    const targetDir = join(tempDir('vinaya-codex-home-resolve-target-'), 'codex-home')
    return { realHome, codexHome, targetDir }
  }

  function setMtime(path: string, seconds: number): void {
    utimesSync(path, seconds, seconds)
  }

  describe('staging', () => {
    it('with CODEX_HOME set, copies the login from that directory', () => {
      const { realHome, codexHome, targetDir } = fixture()
      const staged = stageCodexPolicyHome({
        targetDir,
        realHome,
        execpolicyRules: RULES,
        sandboxConfigToml: SANDBOX_TOML,
        env: { CODEX_HOME: codexHome }
      })
      expect(staged).not.toBeNull()
      expect(lstatSync(join(targetDir, 'auth.json')).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(targetDir, 'auth.json'), 'utf8')).toContain('env-token')
      expect(lstatSync(join(targetDir, 'rules', 'env.rules')).isSymbolicLink()).toBe(true)
      expect(existsSync(join(targetDir, 'rules', 'home.rules'))).toBe(false)
    })

    it("with CODEX_HOME set, links the operator's own entries from that directory", () => {
      const { realHome, codexHome, targetDir } = fixture()
      const staged = stageCodexPolicyHome({
        targetDir,
        realHome,
        execpolicyRules: RULES,
        env: { CODEX_HOME: codexHome }
      })
      expect(staged).not.toBeNull()
      expect(readlinkSync(join(targetDir, 'auth.json'))).toBe(join(codexHome, 'auth.json'))
      expect(readlinkSync(join(targetDir, 'env-only.json'))).toBe(join(codexHome, 'env-only.json'))
      expect(existsSync(join(targetDir, 'home-only.json'))).toBe(false)
      expect(readlinkSync(join(targetDir, 'rules', 'env.rules'))).toBe(join(codexHome, 'rules', 'env.rules'))
      expect(existsSync(join(targetDir, 'rules', 'home.rules'))).toBe(false)
    })

    it('with CODEX_HOME unset, takes the login and entries from .codex under the home directory', () => {
      const { realHome, targetDir } = fixture()
      const staged = stageCodexPolicyHome({ targetDir, realHome, execpolicyRules: RULES, env: {} })
      expect(staged).not.toBeNull()
      expect(readlinkSync(join(targetDir, 'auth.json'))).toBe(join(realHome, '.codex', 'auth.json'))
      expect(readlinkSync(join(targetDir, 'home-only.json'))).toBe(join(realHome, '.codex', 'home-only.json'))
      expect(existsSync(join(targetDir, 'env-only.json'))).toBe(false)
    })

    it("with no environment passed, never reads the process environment's CODEX_HOME: a made-up home stages its own login", () => {
      const { realHome, codexHome, targetDir } = fixture()
      const saved = process.env.CODEX_HOME
      process.env.CODEX_HOME = codexHome
      try {
        const staged = stageCodexPolicyHome({
          targetDir,
          realHome,
          execpolicyRules: RULES,
          sandboxConfigToml: SANDBOX_TOML
        })
        expect(staged).not.toBeNull()
        expect(readFileSync(join(targetDir, 'auth.json'), 'utf8')).toContain('home-token')
      } finally {
        if (saved === undefined) delete process.env.CODEX_HOME
        else process.env.CODEX_HOME = saved
      }
    })

    it('with CODEX_HOME naming a directory without a login, returns null and never reads the home directory login', () => {
      const { realHome, codexHome, targetDir } = fixture({ codexHomeAuth: false })
      expect(
        stageCodexPolicyHome({ targetDir, realHome, execpolicyRules: RULES, env: { CODEX_HOME: codexHome } })
      ).toBeNull()
      expect(
        stageCodexPolicyHome({
          targetDir,
          realHome,
          execpolicyRules: RULES,
          sandboxConfigToml: SANDBOX_TOML,
          env: { CODEX_HOME: codexHome }
        })
      ).toBeNull()
      expect(existsSync(join(targetDir, 'auth.json'))).toBe(false)
    })
  })

  describe('refreshing', () => {
    function staged(): { realHome: string; codexHome: string; stagedHome: string } {
      const { realHome, codexHome, targetDir } = fixture()
      mkdirSync(targetDir, { recursive: true })
      writeFileSync(join(targetDir, 'auth.json'), '{"tokens":{"access_token":"stale-token"}}')
      setMtime(join(targetDir, 'auth.json'), 1_000)
      return { realHome, codexHome, stagedHome: targetDir }
    }

    it('with CODEX_HOME set, compares and copies the login in that directory', () => {
      const { realHome, codexHome, stagedHome } = staged()
      setMtime(join(codexHome, 'auth.json'), 2_000)
      // The home directory's login is older: only CODEX_HOME's is compared.
      setMtime(join(realHome, '.codex', 'auth.json'), 500)
      expect(refreshStagedCodexLogin({ realHome, codexHome: stagedHome, env: { CODEX_HOME: codexHome } })).toBe(true)
      expect(readFileSync(join(stagedHome, 'auth.json'), 'utf8')).toContain('env-token')
    })

    it('with CODEX_HOME set to a directory whose login is older, leaves the copy even when the home directory login is newer', () => {
      const { realHome, codexHome, stagedHome } = staged()
      setMtime(join(codexHome, 'auth.json'), 500)
      setMtime(join(realHome, '.codex', 'auth.json'), 2_000)
      expect(refreshStagedCodexLogin({ realHome, codexHome: stagedHome, env: { CODEX_HOME: codexHome } })).toBe(false)
      expect(readFileSync(join(stagedHome, 'auth.json'), 'utf8')).toContain('stale-token')
    })

    it('with CODEX_HOME unset, compares and copies the login in .codex under the home directory', () => {
      const { realHome, stagedHome } = staged()
      setMtime(join(realHome, '.codex', 'auth.json'), 2_000)
      expect(refreshStagedCodexLogin({ realHome, codexHome: stagedHome, env: {} })).toBe(true)
      expect(readFileSync(join(stagedHome, 'auth.json'), 'utf8')).toContain('home-token')
    })

    it("with no environment passed, never reads the process environment's CODEX_HOME", () => {
      const { realHome, codexHome, stagedHome } = staged()
      setMtime(join(codexHome, 'auth.json'), 2_000)
      setMtime(join(realHome, '.codex', 'auth.json'), 500)
      const saved = process.env.CODEX_HOME
      process.env.CODEX_HOME = codexHome
      try {
        expect(refreshStagedCodexLogin({ realHome, codexHome: stagedHome })).toBe(false)
        expect(readFileSync(join(stagedHome, 'auth.json'), 'utf8')).toContain('stale-token')
      } finally {
        if (saved === undefined) delete process.env.CODEX_HOME
        else process.env.CODEX_HOME = saved
      }
    })

    it('with CODEX_HOME naming a directory without a login, returns false and never reads the home directory login', () => {
      const { realHome, stagedHome } = staged()
      const empty = tempDir('vinaya-codex-home-resolve-empty-')
      setMtime(join(realHome, '.codex', 'auth.json'), 2_000)
      expect(refreshStagedCodexLogin({ realHome, codexHome: stagedHome, env: { CODEX_HOME: empty } })).toBe(false)
      expect(readFileSync(join(stagedHome, 'auth.json'), 'utf8')).toContain('stale-token')
    })
  })
})

// --- O1/O2/O5: the provider-neutral confinement interface -------------------
