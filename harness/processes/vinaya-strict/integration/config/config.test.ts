import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CheckSpec } from '@harness/kernel/gates/checks/contract'
import { runChecks } from '@harness/kernel/gates/checks/runner'
import { classifyDriverError } from '../../loops/dev-review/driver/stop-decision'
import { DEFAULT_REVIEW_POLICY } from '../../tools/task-contract/review-policy'
import {
  loadTrustAnchorConfigStrict,
  readPlanAutoApprove,
  resolvePlanAutoApprove,
  resolveReviewModel,
  isCanonicalHookBlockPath,
  lintEnvDeclarations,
  loadConfigChecked as loadConfigCheckedStatic,
  loadTrustAnchorConfig,
  loadTrustAnchorConfigOrThrow,
  PrincipalsUnresolvedError,
  readRepoCiSetup,
  resolveCiTrustAnchorProbeRef,
  resolveAgentVendors,
  resolveFactoryMode,
  resolveVibeAutoMerge,
  resolveAgentLocalPorts,
  resolveAgentPackageServers,
  resolveScopeBoundary,
  resolveReviewPolicy,
  resolveReviewRoundLimit,
  resolveRoundTests,
  resolveSecurityScanCommand,
  resolveTrustedPrincipals,
  trustAnchorRepo,
  VinayaConfigSchema
} from './compose'
import type { TokensCollectTrustEntry } from './compose'
import { CONFIG_REFERENCE } from '../config-reference'

// We test config.ts functions by changing process.cwd() via chdir
// and by testing the config path logic with temp dirs.

// Import after setup to avoid side effects
let loadConfig: typeof import('./compose.js').loadConfig
let loadConfigChecked: typeof import('./compose.js').loadConfigChecked
let configPath: typeof import('./compose.js').configPath
let writeConfig: typeof import('./compose.js').writeConfig

const TEST_CONFIG = {
  rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false }
}

const INVALID_CHECKS_FIXTURE = join(import.meta.dir, 'fixtures', 'checks', 'vinaya.config.invalid.json')

describe('config', () => {
  let tmpDir: string
  let originalCwd: string

  beforeEach(async () => {
    tmpDir = join(tmpdir(), `vinaya-config-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(tmpDir, { recursive: true })
    originalCwd = process.cwd()
    process.chdir(tmpDir)

    // Re-import fresh module after chdir
    const mod = await import('./compose.js')
    loadConfig = mod.loadConfig
    loadConfigChecked = mod.loadConfigChecked
    configPath = mod.configPath
    writeConfig = mod.writeConfig
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('loadConfig returns null when neither local nor global config exists', () => {
    // No vinaya.config.json in tmpDir, and we rely on no global config for tests
    // Either null (no configs) or a valid config (if global exists from real usage)
    const result = loadConfig()
    expect(result === null || typeof result === 'object').toBe(true)
  })

  it('loadConfig returns local config when vinaya.config.json is present in cwd', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(localPath, JSON.stringify(TEST_CONFIG), 'utf-8')

    const result = loadConfig()
    expect(result).not.toBeNull()
    expect(result?.rings?.ring1_forgeWriteInterception).toBe(true)
    expect(result?.rings?.ring2_asyncAudits).toBe(false)
  })

  it('loadConfig parses a repo-local "principals" field', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(localPath, JSON.stringify({ principals: ['alice', 'bob'] }), 'utf-8')

    const result = loadConfig()
    expect(result?.principals).toEqual(['alice', 'bob'])
  })

  it('loadConfig parses a repo-local "tokens.collect" field', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(localPath, JSON.stringify({ tokens: { collect: 'node scripts/collect-usage.js' } }), 'utf-8')

    const result = loadConfig()
    expect(result?.tokens?.collect).toBe('node scripts/collect-usage.js')
  })

  it('accepts a positive integer dispatch.reviewerTimeoutMs', () => {
    expect(VinayaConfigSchema.safeParse({ dispatch: { reviewerTimeoutMs: 1_200_000 } }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ dispatch: { reviewerTimeoutMs: 0 } }).success).toBe(false)
    expect(VinayaConfigSchema.safeParse({ dispatch: { reviewerTimeoutMs: 1.5 } }).success).toBe(false)
  })

  it('accepts scopeBoundary refuse or record, refuses any other value, and defaults to refuse', () => {
    expect(VinayaConfigSchema.safeParse({ scopeBoundary: 'refuse' }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ scopeBoundary: 'record' }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ scopeBoundary: 'allow' }).success).toBe(false)
    expect(VinayaConfigSchema.safeParse({ scopeBoundary: true }).success).toBe(false)
    expect(resolveScopeBoundary({ scopeBoundary: 'record' })).toBe('record')
    expect(resolveScopeBoundary({ scopeBoundary: 'refuse' })).toBe('refuse')
    expect(resolveScopeBoundary({})).toBe('refuse')
    expect(resolveScopeBoundary(null)).toBe('refuse')
  })

  it('accepts exact host names under agentPackageServers and resolves each once, in lower case', () => {
    const agentPackageServers = ['pypi.org', 'files.pythonhosted.org']
    expect(VinayaConfigSchema.safeParse({ agentPackageServers }).success).toBe(true)
    expect(resolveAgentPackageServers({ agentPackageServers })).toEqual(agentPackageServers)
    expect(resolveAgentPackageServers({ agentPackageServers: ['PyPI.org', 'pypi.org'] })).toEqual(['pypi.org'])
    expect(resolveAgentPackageServers({})).toEqual([])
    expect(resolveAgentPackageServers(null)).toEqual([])
  })

  it('refuses under agentPackageServers, naming the key, everything that is not an exact host name', () => {
    const refused = [
      '*.example.org',
      'https://example.org',
      'https:example.org',
      'example.org:443',
      'example.org/x',
      'u@example.org',
      '10.0.0.1',
      '::1',
      '0x7f.0.0.1',
      'localhost',
      'printer.local',
      'db.internal',
      'example.org.',
      ''
    ]
    for (const host of refused) {
      const parsed = VinayaConfigSchema.safeParse({ agentPackageServers: [host] })
      expect(parsed.success, `"${host}" must be refused`).toBe(false)
      expect(parsed.error?.issues[0]?.message, host).toStartWith('agentPackageServers:')
    }
    expect(VinayaConfigSchema.safeParse({ agentPackageServers: 'pypi.org' }).success).toBe(false)
    expect(CONFIG_REFERENCE.some((field) => field.key === 'agentPackageServers')).toBe(true)
  })

  it('accepts agentLocalPorts true or false, refuses any other value, and defaults to off', () => {
    expect(VinayaConfigSchema.safeParse({ agentLocalPorts: true }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ agentLocalPorts: false }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ agentLocalPorts: 'true' }).success).toBe(false)
    expect(VinayaConfigSchema.safeParse({ agentLocalPorts: 1 }).success).toBe(false)
    expect(resolveAgentLocalPorts({ agentLocalPorts: true })).toBe(true)
    expect(resolveAgentLocalPorts({ agentLocalPorts: false })).toBe(false)
    expect(resolveAgentLocalPorts({})).toBe(false)
    expect(resolveAgentLocalPorts(null)).toBe(false)
  })

  it("this repo's own vinaya.config.json parses and resolves scopeBoundary to record", () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    expect(resolveScopeBoundary(raw)).toBe('record')
  })

  it("this repo's own vinaya.config.json parses and resolves batch.maxCapacity to 3", () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.batch?.maxCapacity).toBe(3)
  })

  it("this repo's own vinaya.config.json parses and resolves planning.reviewRoundLimit to the default", () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.planning?.reviewRoundLimit).toBeUndefined()
    expect(parsed.success && resolveReviewRoundLimit(parsed.data)).toBe(2)
  })

  it("this repo's own vinaya.config.json turns planning.autoApprove on", () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    expect(parsed.success && resolvePlanAutoApprove(parsed.data)).toBe(true)
  })

  it('this repository configures automatic investigations and the council Advisor', () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.council).toEqual({
      automatic: {
        agent: 'claude',
        model: 'claude-sonnet-5-6',
        merges: 10,
        minutes: 45,
        perDay: 2
      },
      advisor: {
        agent: 'claude',
        model: 'claude-sonnet-5-6',
        checkerModel: 'gpt-6.2-sol',
        perDay: 3
      }
    })
  })

  it('accepts a boolean vibeAutoMerge and defaults it off', () => {
    expect(VinayaConfigSchema.safeParse({ vibeAutoMerge: true }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ vibeAutoMerge: 'yes' }).success).toBe(false)
    expect(resolveVibeAutoMerge({ vibeAutoMerge: true })).toBe(true)
    expect(resolveVibeAutoMerge({ factoryMode: true })).toBe(false)
    expect(resolveVibeAutoMerge(null)).toBe(false)
  })

  it('accepts a boolean factoryMode and defaults it off', () => {
    expect(VinayaConfigSchema.safeParse({ factoryMode: true }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ factoryMode: 'yes' }).success).toBe(false)
    expect(resolveFactoryMode({ factoryMode: true })).toBe(true)
    expect(resolveFactoryMode({ factoryMode: false })).toBe(false)
    expect(resolveFactoryMode({})).toBe(false)
    expect(resolveFactoryMode(null)).toBe(false)
  })

  it("resolveReviewPolicy returns today's behaviour (BLOCKER/HIGH) when the policy is omitted entirely", () => {
    expect(resolveReviewPolicy(null)).toEqual(DEFAULT_REVIEW_POLICY)
    expect(resolveReviewPolicy({})).toEqual(DEFAULT_REVIEW_POLICY)
  })

  it('resolveReviewPolicy defaults a per-field omission independently', () => {
    expect(resolveReviewPolicy({ reviewPolicy: { codeReviewThreshold: 'MAJOR' } })).toEqual({
      codeReviewThreshold: 'MAJOR',
      securityThreshold: 'HIGH',
      maxRounds: 8,
      maxTaskMinutes: 180,
      readyPushTimeoutMinutes: 20
    })
    expect(resolveReviewPolicy({ reviewPolicy: { securityThreshold: 'MEDIUM' } })).toEqual({
      codeReviewThreshold: 'BLOCKER',
      securityThreshold: 'MEDIUM',
      maxRounds: 8,
      maxTaskMinutes: 180,
      readyPushTimeoutMinutes: 20
    })
  })

  it('resolveReviewPolicy resolves this repository’s own configured MAJOR/HIGH', () => {
    expect(resolveReviewPolicy({ reviewPolicy: { codeReviewThreshold: 'MAJOR', securityThreshold: 'HIGH' } })).toEqual({
      codeReviewThreshold: 'MAJOR',
      securityThreshold: 'HIGH',
      maxRounds: 8,
      maxTaskMinutes: 180,
      readyPushTimeoutMinutes: 20
    })
  })

  it('resolveReviewPolicy REFUSES (throws) on an unknown codeReviewThreshold, never falls back', () => {
    expect(() => resolveReviewPolicy({ reviewPolicy: { codeReviewThreshold: 'CATASTROPHIC' } })).toThrow(
      /codeReviewThreshold "CATASTROPHIC" is not one of/
    )
  })

  it('resolveReviewPolicy REFUSES (throws) on an unknown securityThreshold, never falls back', () => {
    expect(() => resolveReviewPolicy({ reviewPolicy: { securityThreshold: 'SEVERE' } })).toThrow(
      /securityThreshold "SEVERE" is not one of/
    )
  })

  it('resolveReviewPolicy REFUSES a threshold from the wrong role’s scale (security value on the code-review field)', () => {
    expect(() => resolveReviewPolicy({ reviewPolicy: { codeReviewThreshold: 'HIGH' } })).toThrow(/not one of/)
  })

  it('resolveReviewPolicy (#543 O4) resolves a configured maxRounds, defaults to 8 when omitted', () => {
    expect(resolveReviewPolicy({ reviewPolicy: { maxRounds: 5 } })).toEqual({
      codeReviewThreshold: 'BLOCKER',
      securityThreshold: 'HIGH',
      maxRounds: 5,
      maxTaskMinutes: 180,
      readyPushTimeoutMinutes: 20
    })
    expect(resolveReviewPolicy({})).toEqual(expect.objectContaining({ maxRounds: 8 }))
  })

  it('resolveReviewPolicy resolves a configured maxTaskMinutes, defaults to 180 when omitted, and accepts 0 as off', () => {
    expect(resolveReviewPolicy({ reviewPolicy: { maxTaskMinutes: 45 } })).toEqual({
      codeReviewThreshold: 'BLOCKER',
      securityThreshold: 'HIGH',
      maxRounds: 8,
      maxTaskMinutes: 45,
      readyPushTimeoutMinutes: 20
    })
    expect(resolveReviewPolicy({})).toEqual(expect.objectContaining({ maxTaskMinutes: 180 }))
    // `0` is the one value that turns a bound OFF rather than tightening it,
    // so it must resolve rather than refuse the way `maxRounds: 0` does.
    expect(resolveReviewPolicy({ reviewPolicy: { maxTaskMinutes: 0 } })).toEqual(
      expect.objectContaining({ maxTaskMinutes: 0 })
    )
  })

  it('resolveReviewPolicy REFUSES a negative or fractional maxTaskMinutes, never falls back', () => {
    expect(() => resolveReviewPolicy({ reviewPolicy: { maxTaskMinutes: -1 } })).toThrow(
      /maxTaskMinutes "-1" is not a non-negative integer/
    )
    expect(() => resolveReviewPolicy({ reviewPolicy: { maxTaskMinutes: 12.5 } })).toThrow(/maxTaskMinutes/)
  })

  it('resolveReviewPolicy defaults readyPushTimeoutMinutes to 20 and resolves a configured value', () => {
    expect(resolveReviewPolicy(null).readyPushTimeoutMinutes).toBe(20)
    expect(resolveReviewPolicy({}).readyPushTimeoutMinutes).toBe(20)
    expect(resolveReviewPolicy({ reviewPolicy: { maxRounds: 4 } }).readyPushTimeoutMinutes).toBe(20)
    expect(resolveReviewPolicy({ reviewPolicy: { readyPushTimeoutMinutes: 90 } })).toEqual({
      codeReviewThreshold: 'BLOCKER',
      securityThreshold: 'HIGH',
      maxRounds: 8,
      maxTaskMinutes: 180,
      readyPushTimeoutMinutes: 90
    })
  })

  it('resolveReviewPolicy REFUSES a readyPushTimeoutMinutes that is not a positive integer, naming the key', () => {
    for (const bad of [0, -5, 12.5, Number.NaN]) {
      expect(() => resolveReviewPolicy({ reviewPolicy: { readyPushTimeoutMinutes: bad } })).toThrow(
        /reviewPolicy\.readyPushTimeoutMinutes ".*" is not a positive integer/
      )
    }
  })

  it('resolveReviewPolicy (#543 O4) REFUSES a non-positive-integer maxRounds, never falls back', () => {
    expect(() => resolveReviewPolicy({ reviewPolicy: { maxRounds: 0 } })).toThrow(
      /maxRounds "0" is not a positive integer/
    )
    expect(() => resolveReviewPolicy({ reviewPolicy: { maxRounds: -1 } })).toThrow(/maxRounds/)
    expect(() => resolveReviewPolicy({ reviewPolicy: { maxRounds: 2.5 } })).toThrow(/maxRounds/)
  })

  it('configPath returns local path when vinaya.config.json exists in cwd', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(localPath, JSON.stringify(TEST_CONFIG), 'utf-8')

    const result = configPath()
    // Resolve symlinks on both sides (macOS /var → /private/var)
    const resolvedResult = result ? realpathSync(result) : null
    const resolvedExpected = realpathSync(localPath)
    expect(resolvedResult).toBe(resolvedExpected)
  })

  it('configPath returns null when no config exists', () => {
    // Could be null or global path — we just verify it doesn't point to tmpDir
    const result = configPath()
    if (result !== null) {
      expect(result).not.toContain(tmpDir)
    } else {
      expect(result).toBeNull()
    }
  })

  it('configPath does not resolve a config planted above the enclosing git repository', () => {
    // Security review, PR #94: the upward walk must stop at the enclosing
    // repo's root. A vinaya.config.json planted in an ancestor OUTSIDE the
    // repo (e.g. world-writable /tmp) registers checks.*.run commands the
    // check engine executes in every generated hook — it must never resolve.
    writeFileSync(join(tmpDir, 'vinaya.config.json'), JSON.stringify(TEST_CONFIG), 'utf-8')

    const innerRepo = join(tmpDir, 'inner-repo')
    const nestedCwd = join(innerRepo, 'deep', 'dir')
    mkdirSync(nestedCwd, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: innerRepo })
    process.chdir(nestedCwd)

    const result = configPath()
    // Either null or the machine's global config — never the planted ancestor file.
    if (result !== null) {
      expect(realpathSync(result)).not.toContain(realpathSync(tmpDir))
    }
  })

  it('configPath still resolves a repo-root config from a nested cwd', () => {
    const repoRoot = join(tmpDir, 'repo')
    const nestedCwd = join(repoRoot, 'deep', 'dir')
    mkdirSync(nestedCwd, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot })
    const localPath = join(repoRoot, 'vinaya.config.json')
    writeFileSync(localPath, JSON.stringify(TEST_CONFIG), 'utf-8')
    process.chdir(nestedCwd)

    const result = configPath()
    expect(result ? realpathSync(result) : null).toBe(realpathSync(localPath))
  })

  it('writeConfig("local") creates vinaya.config.json in cwd', () => {
    writeConfig('local', TEST_CONFIG)
    const localPath = join(tmpDir, 'vinaya.config.json')
    expect(existsSync(localPath)).toBe(true)
    const content = JSON.parse(readFileSync(localPath, 'utf-8'))
    expect(content.rings.ring1_forgeWriteInterception).toBe(true)
  })

  it('writeConfig("local") with repoRoot writes to repoRoot/vinaya.config.json', () => {
    const repoRoot = join(tmpDir, 'myrepo')
    mkdirSync(repoRoot, { recursive: true })
    writeConfig('local', TEST_CONFIG, repoRoot)
    const localPath = join(repoRoot, 'vinaya.config.json')
    expect(existsSync(localPath)).toBe(true)
    const content = JSON.parse(readFileSync(localPath, 'utf-8'))
    expect(content.rings.ring1_forgeWriteInterception).toBe(true)
  })

  it('writeConfig("global") creates config in a temp dir', () => {
    // We test writeConfig global by writing to a custom path via repoRoot arg
    // (global writes to ~/.vinaya/config.json which we cannot safely mock)
    const customRoot = join(tmpDir, 'isolated')
    mkdirSync(customRoot, { recursive: true })
    writeConfig('local', TEST_CONFIG, customRoot)
    const written = JSON.parse(readFileSync(join(customRoot, 'vinaya.config.json'), 'utf-8'))
    expect(written.rings.ring1_forgeWriteInterception).toBe(true)
    expect(written.rings.ring2_asyncAudits).toBe(false)
  })

  it('loadConfig falls back to global when no local config', () => {
    // No local config in tmpDir, so configPath returns global or null
    expect(() => loadConfig()).not.toThrow()
  })

  it('repo-local config overrides global config when both are present', () => {
    // Local config wins over a same-directory-hierarchy global-style file,
    // matching the ported file-selection precedence.
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(
      localPath,
      JSON.stringify({ rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: true } }),
      'utf-8'
    )

    const result = loadConfig()
    expect(result?.rings?.ring1_forgeWriteInterception).toBe(false)
    expect(result?.rings?.ring2_asyncAudits).toBe(true)
  })

  it('loadConfig rejects a rings object with a non-boolean field', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(
      localPath,
      JSON.stringify({ rings: { ring1_forgeWriteInterception: 'yes', ring2_asyncAudits: false } }),
      'utf-8'
    )

    // Invalid schema — loadConfig reports the file on stderr and returns null
    expect(loadConfig()).toBeNull()
  })

  it('accepts a declarative checks entry with glob scoping', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(
      localPath,
      JSON.stringify({
        checks: { 'my-check': { run: './scripts/my-check.ts', scope: 'diff', include: ['src/**/*.ts'] } }
      }),
      'utf-8'
    )

    const result = loadConfig()
    expect(result?.checks?.['my-check']?.run).toBe('./scripts/my-check.ts')
    expect(result?.checks?.['my-check']?.scope).toBe('diff')
    expect(result?.checks?.['my-check']?.include).toEqual(['src/**/*.ts'])
  })

  it('loadConfig returns null for an invalid checks entry and reports it on stderr (callers still fall back to defaults)', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    // Fixture has a "scop" typo — schema requires "scope".
    copyFileSync(INVALID_CHECKS_FIXTURE, localPath)

    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(loadConfig()).toBeNull()
    } finally {
      errorSpy.mockRestore()
    }
  })

  describe('an invalid config file is reported, not ignored in silence', () => {
    let savedCheckName: string | undefined
    beforeEach(() => {
      savedCheckName = process.env.VINAYA_CHECK_NAME
      delete process.env.VINAYA_CHECK_NAME
    })
    afterEach(() => {
      if (savedCheckName === undefined) delete process.env.VINAYA_CHECK_NAME
      else process.env.VINAYA_CHECK_NAME = savedCheckName
    })

    it('returns null and prints exactly one line naming the file and the failing key, however often it loads', () => {
      const localPath = join(tmpDir, 'vinaya.config.json')
      writeFileSync(localPath, JSON.stringify({ rings: { ring1_forgeWriteInterception: 'yes' } }), 'utf-8')

      const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(loadConfig()).toBeNull()
        expect(loadConfig()).toBeNull()
        expect(loadConfig()).toBeNull()
        expect(errorSpy).toHaveBeenCalledTimes(1)
        const line = String(errorSpy.mock.calls[0]?.[0])
        expect(line).not.toContain('\n')
        expect(line).toContain(configPath() as string)
        expect(line).toContain('rings.ring1_forgeWriteInterception:')
        expect(line).toContain('built-in defaults')
      } finally {
        errorSpy.mockRestore()
      }
    })

    it('rejects dispatch.agent gemini and names dispatch.agent in the invalid-configuration report', () => {
      const config = { dispatch: { agent: 'gemini' } }
      const parsed = VinayaConfigSchema.safeParse(config)
      expect(parsed.success).toBe(false)
      if (!parsed.success) expect(parsed.error.issues.map((issue) => issue.path.join('.'))).toContain('dispatch.agent')
      for (const agent of ['claude', 'codex']) {
        expect(VinayaConfigSchema.safeParse({ dispatch: { agent } }).success).toBe(true)
      }
      writeFileSync(join(tmpDir, 'vinaya.config.json'), JSON.stringify(config))
      const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(loadConfig()).toBeNull()
        expect(errorSpy).toHaveBeenCalledTimes(1)
        expect(String(errorSpy.mock.calls[0]?.[0])).toContain('dispatch.agent:')
      } finally {
        errorSpy.mockRestore()
      }
    })

    it('reports a file that is not valid JSON', () => {
      writeFileSync(join(tmpDir, 'vinaya.config.json'), '{ not json', 'utf-8')

      const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(loadConfig()).toBeNull()
        expect(errorSpy).toHaveBeenCalledTimes(1)
        expect(String(errorSpy.mock.calls[0]?.[0])).toContain('invalid JSON')
      } finally {
        errorSpy.mockRestore()
      }
    })

    it('a different offending file still prints its own report', () => {
      const first = join(tmpDir, 'a')
      const second = join(tmpDir, 'b')
      mkdirSync(first)
      mkdirSync(second)
      writeFileSync(join(first, 'vinaya.config.json'), JSON.stringify({ rings: { ring2_asyncAudits: 1 } }), 'utf-8')
      writeFileSync(join(second, 'vinaya.config.json'), JSON.stringify({ rings: { ring2_asyncAudits: 1 } }), 'utf-8')

      const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
      try {
        process.chdir(first)
        expect(loadConfig()).toBeNull()
        process.chdir(second)
        expect(loadConfig()).toBeNull()
        expect(errorSpy).toHaveBeenCalledTimes(2)
        expect(String(errorSpy.mock.calls[0]?.[0])).toContain(join('a', 'vinaya.config.json'))
        expect(String(errorSpy.mock.calls[1]?.[0])).toContain(join('b', 'vinaya.config.json'))
      } finally {
        errorSpy.mockRestore()
      }
    })

    it('inside a spawned check (VINAYA_CHECK_NAME set) the report is one warning check-error line naming that check', () => {
      const localPath = join(tmpDir, 'vinaya.config.json')
      copyFileSync(INVALID_CHECKS_FIXTURE, localPath)
      process.env.VINAYA_CHECK_NAME = 'my-check'

      const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
      const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true)
      try {
        expect(loadConfig()).toBeNull()
        expect(errorSpy).not.toHaveBeenCalled()
        expect(stderrSpy).toHaveBeenCalledTimes(1)
        const written = String(stderrSpy.mock.calls[0]?.[0])
        expect(written.trimEnd().split('\n')).toHaveLength(1)
        const parsed = JSON.parse(written)
        expect(parsed.schema).toBe(1)
        expect(parsed.check).toBe('my-check')
        expect(parsed.severity).toBe('warning')
        expect(parsed.message).toContain(configPath() as string)
        expect(parsed.message).toContain('checks.')
        expect(typeof parsed.agent_recovery_prompt).toBe('string')
        expect(parsed.agent_recovery_prompt).not.toBe(parsed.message)
      } finally {
        stderrSpy.mockRestore()
        errorSpy.mockRestore()
      }
    })
  })

  it('loadConfigChecked surfaces the same invalid checks entry loudly instead of silently returning null', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    copyFileSync(INVALID_CHECKS_FIXTURE, localPath)

    const result = loadConfigChecked()
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('typo')
      expect(result.path).toContain('vinaya.config.json')
    }
  })

  it('loadConfigChecked reports ok:true with config:null when no config file exists', () => {
    const result = loadConfigChecked()
    if (configPath() === null) {
      expect(result).toEqual({ ok: true, config: null })
    }
  })

  it('loadConfigChecked reports the same valid config loadConfig does', () => {
    const localPath = join(tmpDir, 'vinaya.config.json')
    writeFileSync(localPath, JSON.stringify(TEST_CONFIG), 'utf-8')

    const checked = loadConfigChecked()
    expect(checked.ok).toBe(true)
    if (checked.ok) {
      expect(checked.config?.rings?.ring1_forgeWriteInterception).toBe(true)
    }
  })
})

/**
 * The exact error a real `execFileSync('gh', ['api', '<missing path>'])`
 * throws, captured verbatim from a live run against this repo:
 *
 *   $ gh api repos/daniboomerang/attalabs/contents/definitely-not-a-real-file-xyz.json
 *   message: "Command failed: gh api <path>\ngh: Not Found (HTTP 404)\n"
 *   stderr:  "gh: Not Found (HTTP 404)\n"
 *   status:  1
 *
 * Recorded rather than invented, and rather than re-fetched: the earlier
 * version of this fixture WAS invented (a single-line `Error`) and hid a real
 * bug; the version after that made a live call and was flaky with no bound.
 * A recorded capture is both honest and deterministic. The companion test
 * below asserts this shape still carries the property that broke the code, so
 * it cannot decay into a tautology.
 */
function REAL_GH_404(): Error & { stderr: string; status: number } {
  const err = new Error(
    'Command failed: gh api repos/daniboomerang/attalabs/contents/definitely-not-a-real-file-xyz.json\ngh: Not Found (HTTP 404)\n'
  ) as Error & { stderr: string; status: number }
  err.stderr = 'gh: Not Found (HTTP 404)\n'
  err.status = 1
  return err
}

// Security regression, PR #862 rounds 1-3. Resolving `principals` from
// anything the evaluated PR can reach — its own working tree (round 1), a
// BASE_SHA env var (round 2), or the LOCAL `origin/main` remote-tracking ref
// that the PR's own workflow YAML can `git update-ref` (round 3) — let a PR
// redefine its own trust anchor and self-approve. It now reads GitHub's API
// (default-branch, server-side state) and nothing else.
describe('loadTrustAnchorConfig — trust-anchor resolution (security)', () => {
  let repoDir: string
  let originalCwd: string

  function git(args: string[]): string {
    return execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' })
  }

  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf-8').toString('base64')

  beforeEach(() => {
    repoDir = join(tmpdir(), `vinaya-trustanchor-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(repoDir, { recursive: true })
    originalCwd = process.cwd()
    git(['init', '-q', '-b', 'main'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    process.chdir(repoDir)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(repoDir, { recursive: true, force: true })
  })

  it('reads principals from the API payload, decoding base64 exactly as the GitHub contents API returns it', () => {
    const result = loadTrustAnchorConfig(() => b64({ principals: ['legit-reviewer'] }))
    expect(result?.principals).toEqual(['legit-reviewer'])
  })

  it('reads riskyChanges only from the default branch payload', () => {
    const riskyChanges = [{ name: 'Billing', paths: ['src/payments'], person: 'octocat' }]
    writeFileSync(join(repoDir, 'vinaya.config.json'), JSON.stringify({ factoryMode: true, riskyChanges }))
    expect(loadTrustAnchorConfig(() => b64({ factoryMode: true }))?.riskyChanges).toBeUndefined()
    expect(loadTrustAnchorConfig(() => b64({ factoryMode: true, riskyChanges }))?.riskyChanges).toEqual(riskyChanges)
  })

  it('names the unusable field of a riskyChanges entry when the default branch is read strictly', () => {
    const riskyChanges = [{ name: 'Billing', paths: ['src/payments'], person: 'not a login' }]
    expect(() => loadTrustAnchorConfigStrict(() => b64({ riskyChanges }))).toThrow('riskyChanges.0.person')
  })

  it('round 3 regression: a PR that rewrites the LOCAL origin/main ref cannot influence the result — no local git is consulted at all', () => {
    // Build the exact attack: a real repo whose local `origin/main` has been
    // repointed at attacker content — which is precisely what the previous
    // `git show origin/main:...` implementation would have read.
    writeFileSync(
      join(repoDir, 'vinaya.config.json'),
      JSON.stringify({ principals: ['legit-reviewer', 'attacker-login'] }),
      'utf-8'
    )
    git(['add', '.'])
    git(['commit', '-q', '-m', 'Chore: attacker edits principals'])
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    // Proof the attack setup is genuine: the OLD implementation's read is poisoned.
    expect(git(['show', 'origin/main:vinaya.config.json'])).toContain('attacker-login')

    // The real (server-side) default branch still says only legit-reviewer, and
    // that is the only thing consulted now.
    const result = loadTrustAnchorConfig(() => b64({ principals: ['legit-reviewer'] }))
    expect(result?.principals).toEqual(['legit-reviewer'])
    expect(result?.principals).not.toContain('attacker-login')
  })

  it('fails to null — never to trusting unreviewed content — when the fetch throws (no auth, no network, no such file)', () => {
    const result = loadTrustAnchorConfig(() => {
      throw new Error('gh: not authenticated')
    })
    expect(result).toBeNull()
  })

  it('fails to null on empty / non-JSON / schema-invalid payloads', () => {
    expect(loadTrustAnchorConfig(() => '')).toBeNull()
    expect(loadTrustAnchorConfig(() => Buffer.from('not json', 'utf-8').toString('base64'))).toBeNull()
    expect(loadTrustAnchorConfig(() => b64({ principals: [] }))).toBeNull() // min(1) violated
  })

  it('announces a real failure on STDOUT, never stderr — stderr is the runner’s CheckError channel and plain text there marks the check errored', () => {
    const originalOut = process.stdout.write.bind(process.stdout)
    const originalErr = process.stderr.write.bind(process.stderr)
    let out = ''
    let err = ''
    process.stdout.write = ((c: string) => {
      out += c
      return true
    }) as typeof process.stdout.write
    process.stderr.write = ((c: string) => {
      err += c
      return true
    }) as typeof process.stderr.write
    try {
      loadTrustAnchorConfig(() => {
        throw new Error('gh: HTTP 401 Bad credentials')
      })
    } finally {
      process.stdout.write = originalOut
      process.stderr.write = originalErr
    }
    expect(out).toContain('falling back')
    expect(err).toBe('')
  })

  it('stays SILENT when the file simply is not on the default branch yet — using the REAL execFileSync error shape, where the 404 is never on line 1', () => {
    // Regression, PR #862: the previous version of this test threw a
    // hand-built single-line `Error('gh: HTTP 404 Not Found')`. Real
    // `execFileSync` throws `message = "Command failed: <cmd>\n<stderr>"`, so
    // the 404 lives on a later line and the first-line-only check never
    // matched — the test passed while production warned on every run for a
    // fresh adopter.
    //
    // The replacement first made a live `gh api` call to get a genuine error.
    // That removed the wrong-shape problem but bought a flake: a real network
    // call has no upper bound, so it timed out ~40% of full-suite runs, and
    // raising the budget to 20s only made it rarer (1/16), never gone. A
    // timeout cannot fix variance — so the call is gone and the shape it
    // produced is REPLAYED below instead. This is deterministic and still not
    // invented: `REAL_GH_404` is the verbatim capture of that live call,
    // including `stderr`, which the assertion below re-proves is the shape
    // that broke the original code.
    const originalOut = process.stdout.write.bind(process.stdout)
    let out = ''
    process.stdout.write = ((c: string) => {
      out += c
      return true
    }) as typeof process.stdout.write
    try {
      loadTrustAnchorConfig(() => {
        throw REAL_GH_404()
      })
    } finally {
      process.stdout.write = originalOut
    }
    expect(out).toBe('')
  })

  it('the recorded 404 fixture still has the property that broke the original code — the 404 is NOT on line 1', () => {
    // Guards the fixture against becoming a tautology: if someone "simplifies"
    // REAL_GH_404 into a single-line message, the bug it exists to catch would
    // silently stop being reproducible and the test above would pass for the
    // wrong reason. This is what the live call used to assert inline.
    const err = REAL_GH_404()
    expect(err.message.split('\n')[0]).not.toMatch(/404|not found/i)
    expect(`${err.message}\n${err.stderr}`).toMatch(/\b404\b|not found/i)
  })
})

describe('trustAnchorRepo — repo identity for the trust-anchor read', () => {
  const saved = process.env.GITHUB_REPOSITORY
  afterEach(() => {
    if (saved === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = saved
  })

  it('prefers the runner-provided GITHUB_REPOSITORY', () => {
    process.env.GITHUB_REPOSITORY = 'acme/widget'
    expect(trustAnchorRepo()).toBe('acme/widget')
  })

  it('rejects a malformed GITHUB_REPOSITORY rather than addressing an unintended endpoint', () => {
    process.env.GITHUB_REPOSITORY = 'acme/widget/extra'
    // Falls through to the git-remote path; whatever it returns must still be
    // well-formed (exactly one slash, no whitespace) or null.
    const result = trustAnchorRepo()
    if (result !== null) expect(result).toMatch(/^[^/\s]+\/[^/\s]+$/)
  })

  it('never returns a slug with extra path segments, whichever source wins', () => {
    delete process.env.GITHUB_REPOSITORY
    const result = trustAnchorRepo()
    if (result !== null) expect(result).toMatch(/^[^/\s]+\/[^/\s]+$/)
  })
})

describe('resolveCiTrustAnchorProbeRef — the pre-merge trust-anchor probe seam (security, Issue #783)', () => {
  // The one environment shape that turns the seam ON: the unprivileged CI job
  // that proves a root-`vinaya.config.json` change before merge — an explicit
  // ref opt-in, the Actions runner's own marker, and NO forge credential.
  const CI_JOB_ENV = { VINAYA_CI_CONFIG_PROBE_REF: 'HEAD', GITHUB_ACTIONS: 'true' } as NodeJS.ProcessEnv

  it('returns the named ref in that one job — the only shape that turns it on', () => {
    expect(resolveCiTrustAnchorProbeRef(CI_JOB_ENV)).toBe('HEAD')
    // Trimmed, so a stray newline from a workflow expression still resolves.
    expect(resolveCiTrustAnchorProbeRef({ ...CI_JOB_ENV, VINAYA_CI_CONFIG_PROBE_REF: '  abc123\n' })).toBe('abc123')
  })

  it('is inert with no ref opt-in — the default everywhere, including in Actions with no token', () => {
    expect(resolveCiTrustAnchorProbeRef({ GITHUB_ACTIONS: 'true' })).toBeNull()
    expect(resolveCiTrustAnchorProbeRef({ ...CI_JOB_ENV, VINAYA_CI_CONFIG_PROBE_REF: '' })).toBeNull()
    expect(resolveCiTrustAnchorProbeRef({ ...CI_JOB_ENV, VINAYA_CI_CONFIG_PROBE_REF: '   ' })).toBeNull()
  })

  it('is inert in a developer shell — a set ref alone never turns it on outside the Actions runner', () => {
    // A dev shell (or an unattended run on an operator host) that happens to
    // export the ref, but is not the Actions runner: the seam stays off, so a
    // poisoned local ref can never be read this way.
    expect(resolveCiTrustAnchorProbeRef({ VINAYA_CI_CONFIG_PROBE_REF: 'HEAD' })).toBeNull()
    expect(resolveCiTrustAnchorProbeRef({ VINAYA_CI_CONFIG_PROBE_REF: 'HEAD', GITHUB_ACTIONS: 'false' })).toBeNull()
  })

  it('is inert whenever a forge credential is present — a real unattended run always carries one', () => {
    expect(resolveCiTrustAnchorProbeRef({ ...CI_JOB_ENV, GH_TOKEN: 'ghp_x' })).toBeNull()
    expect(resolveCiTrustAnchorProbeRef({ ...CI_JOB_ENV, GITHUB_TOKEN: 'ghs_x' })).toBeNull()
    // Empty-string credentials are not credentials — the seam still resolves.
    expect(resolveCiTrustAnchorProbeRef({ ...CI_JOB_ENV, GH_TOKEN: '', GITHUB_TOKEN: '' })).toBe('HEAD')
  })
})

describe('loadTrustAnchorConfig — pre-merge probe reads the local ref, but ONLY in that one job (Issue #783)', () => {
  let repoDir: string
  let originalCwd: string
  const saved: Record<string, string | undefined> = {}
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf-8').toString('base64')

  function git(args: string[]): void {
    execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' })
  }

  beforeEach(() => {
    for (const k of ['VINAYA_CI_CONFIG_PROBE_REF', 'GITHUB_ACTIONS', 'GH_TOKEN', 'GITHUB_TOKEN'])
      saved[k] = process.env[k]
    repoDir = mkdtempSync(join(tmpdir(), 'vinaya-probe-'))
    originalCwd = process.cwd()
    git(['init', '-q', '-b', 'main'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    writeFileSync(join(repoDir, 'vinaya.config.json'), JSON.stringify({ principals: ['pr-added-reviewer'] }), 'utf-8')
    git(['add', '.'])
    git(['commit', '-q', '-m', 'PR: set principals'])
    process.chdir(repoDir)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(repoDir, { recursive: true, force: true })
  })

  function enterCiJob(): void {
    process.env.VINAYA_CI_CONFIG_PROBE_REF = 'HEAD'
    process.env.GITHUB_ACTIONS = 'true'
    delete process.env.GH_TOKEN
    delete process.env.GITHUB_TOKEN
  }

  it('the REAL production read (no injected fetcher) resolves the checked-out ref as the default branch, in the job', () => {
    enterCiJob()
    // No fetcher passed: this is exactly the call every production caller makes.
    const result = loadTrustAnchorConfig()
    expect(result?.principals).toEqual(['pr-added-reviewer'])
  })

  it('reads the COMMITTED blob, never the working tree — an uncommitted edit in the clone cannot leak in', () => {
    enterCiJob()
    writeFileSync(
      join(repoDir, 'vinaya.config.json'),
      JSON.stringify({ principals: ['uncommitted-attacker'] }),
      'utf-8'
    )
    const result = loadTrustAnchorConfig()
    expect(result?.principals).toEqual(['pr-added-reviewer'])
    expect(result?.principals).not.toContain('uncommitted-attacker')
  })

  it('with a forge credential present, the seam is off and the local config is NEVER read — the gh path is used', () => {
    enterCiJob()
    process.env.GH_TOKEN = 'ghp_present'
    let injected = false
    const result = loadTrustAnchorConfig(() => {
      injected = true
      return b64({ principals: ['legit-default-branch'] })
    })
    // The real read fell through to the fetcher (gh path), never the local blob.
    expect(injected).toBe(true)
    expect(result?.principals).toEqual(['legit-default-branch'])
    expect(result?.principals).not.toContain('pr-added-reviewer')
  })

  it('outside the Actions runner, a set ref pointing at attacker content is never consulted', () => {
    // The dev-shell / unattended-host abuse attempt: export the ref at a
    // poisoned local commit, but with no `GITHUB_ACTIONS` marker. The seam
    // stays off, so the real read uses the fetcher, not the local blob.
    process.env.VINAYA_CI_CONFIG_PROBE_REF = 'HEAD'
    delete process.env.GITHUB_ACTIONS
    delete process.env.GH_TOKEN
    delete process.env.GITHUB_TOKEN
    const result = loadTrustAnchorConfig(() => b64({ principals: ['legit-default-branch'] }))
    expect(result?.principals).toEqual(['legit-default-branch'])
    expect(result?.principals).not.toContain('pr-added-reviewer')
  })
})

describe('CheckEntrySchema env field', () => {
  const base = { run: './check.ts', scope: 'diff' as const }

  it('accepts the `true` form', () => {
    const parsed = VinayaConfigSchema.safeParse({ checks: { c: { ...base, env: { VINAYA_REPO: true } } } })
    expect(parsed.success).toBe(true)
  })

  it('accepts the `{ optional: true }` form', () => {
    const parsed = VinayaConfigSchema.safeParse({ checks: { c: { ...base, env: { PR_BODY: { optional: true } } } } })
    expect(parsed.success).toBe(true)
  })

  it('accepts the literal-string form', () => {
    const parsed = VinayaConfigSchema.safeParse({ checks: { c: { ...base, env: { NODE_ENV: 'production' } } } })
    expect(parsed.success).toBe(true)
  })

  it('accepts a valid `anyOf` form where the key is one of its own members', () => {
    const parsed = VinayaConfigSchema.safeParse({
      checks: { c: { ...base, env: { GITHUB_TOKEN: { anyOf: ['GITHUB_TOKEN', 'GH_TOKEN'] } } } }
    })
    expect(parsed.success).toBe(true)
  })

  it('rejects `anyOf` with fewer than 2 members', () => {
    const parsed = VinayaConfigSchema.safeParse({
      checks: { c: { ...base, env: { GITHUB_TOKEN: { anyOf: ['GITHUB_TOKEN'] } } } }
    })
    expect(parsed.success).toBe(false)
  })

  it('rejects `anyOf` with duplicate members', () => {
    const parsed = VinayaConfigSchema.safeParse({
      checks: { c: { ...base, env: { GITHUB_TOKEN: { anyOf: ['GITHUB_TOKEN', 'GITHUB_TOKEN'] } } } }
    })
    expect(parsed.success).toBe(false)
  })

  it('rejects `anyOf` where the key is not one of its own members', () => {
    const parsed = VinayaConfigSchema.safeParse({
      checks: { c: { ...base, env: { GITHUB_TOKEN: { anyOf: ['GH_TOKEN', 'GHE_TOKEN'] } } } }
    })
    expect(parsed.success).toBe(false)
  })

  it('rejects an unrecognized env-entry shape', () => {
    const parsed = VinayaConfigSchema.safeParse({ checks: { c: { ...base, env: { X: { bogus: true } } } } })
    expect(parsed.success).toBe(false)
  })
})

describe('lintEnvDeclarations', () => {
  it('warns on the literal string "true"', () => {
    const warnings = lintEnvDeclarations({ c: { run: './c.ts', scope: 'diff', env: { FOO: 'true' } } })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('FOO')
  })

  it('warns on the literal string "false"', () => {
    const warnings = lintEnvDeclarations({ c: { run: './c.ts', scope: 'diff', env: { FOO: 'false' } } })
    expect(warnings).toHaveLength(1)
  })

  it('warns on a high-entropy literal that looks like a leaked secret', () => {
    const warnings = lintEnvDeclarations({
      c: { run: './c.ts', scope: 'diff', env: { API_KEY: 'sk_live_A1b2C3d4E5f6G7h8I9j0' } }
    })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('high-entropy')
  })

  it('does not warn on an ordinary short literal', () => {
    const warnings = lintEnvDeclarations({ c: { run: './c.ts', scope: 'diff', env: { NODE_ENV: 'production' } } })
    expect(warnings).toEqual([])
  })

  it('does not warn on `true` or `{ optional: true }` forms', () => {
    const warnings = lintEnvDeclarations({
      c: { run: './c.ts', scope: 'diff', env: { VINAYA_REPO: true, PR_BODY: { optional: true } } }
    })
    expect(warnings).toEqual([])
  })

  it('returns no warnings when no checks are registered', () => {
    expect(lintEnvDeclarations(undefined)).toEqual([])
  })
})

describe('config-registered check runs through the runner', () => {
  const CLI_ROOT = join(import.meta.dir, '../../../../../apps/cli')
  const FIXTURE_CONFIG = join(import.meta.dir, 'fixtures', 'checks', 'vinaya.config.json')

  it('runs a check registered the way the fixture vinaya.config.json would produce it', async () => {
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, 'utf-8'))
    const config = VinayaConfigSchema.parse(raw)
    const entry = config.checks?.['fixture-check']
    expect(entry).toBeDefined()
    expect(entry?.run.startsWith('./')).toBe(true)

    // The config's `run` is repo-relative; resolve it against the repository
    // root the same way a real vinaya.config.json's entries are resolved
    // relative to the repo they're registered in.
    const spec: CheckSpec = {
      name: 'fixture-check',
      ...(entry as NonNullable<typeof entry>),
      run: join(CLI_ROOT, '..', '..', (entry as NonNullable<typeof entry>).run)
    }
    const [outcome] = await runChecks([spec], {
      parallel: 1,
      diffOnly: false,
      changedFiles: null,
      defaultTimeoutMs: 5000
    })
    expect(outcome?.status).toBe('pass')
  })
})

describe('readRepoCiSetup', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vinaya-cisetup-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns the declared command from the repo-root config', () => {
    writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ ci: { setup: 'npm ci' } }), 'utf-8')
    expect(readRepoCiSetup(dir)).toBe('npm ci')
  })

  it('returns null when the config has no ci key', () => {
    writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ checks: {} }), 'utf-8')
    expect(readRepoCiSetup(dir)).toBeNull()
  })

  it('returns null when no config exists', () => {
    expect(readRepoCiSetup(dir)).toBeNull()
  })

  it('returns null on unparseable JSON — generation degrades to the undeclared shape, never throws', () => {
    writeFileSync(join(dir, 'vinaya.config.json'), '{ not json', 'utf-8')
    expect(readRepoCiSetup(dir)).toBeNull()
  })

  it('rejects an empty setup string at the schema layer', () => {
    writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ ci: { setup: '' } }), 'utf-8')
    expect(readRepoCiSetup(dir)).toBeNull()
  })
})

describe('briefSchema.ack', () => {
  it('accepts a list of real builtin names', () => {
    const parsed = VinayaConfigSchema.safeParse({ briefSchema: { ack: ['closesN', 'tier'] } })
    expect(parsed.success).toBe(true)
  })

  it('is optional — a briefSchema without it still parses', () => {
    const parsed = VinayaConfigSchema.safeParse({ briefSchema: { pr: { sections: [{ builtin: 'tier' }] } } })
    expect(parsed.success).toBe(true)
  })

  // Guards the enum: loosened to `z.string()`, a typo'd ack ("closesn") would
  // silently fail to silence anything, and `doctor` would keep reporting a
  // divergence the adopter believes they already acknowledged.
  it('rejects a name that is not a builtin', () => {
    const parsed = VinayaConfigSchema.safeParse({ briefSchema: { ack: ['closesn'] } })
    expect(parsed.success).toBe(false)
  })
})

describe('briefSchema.milestone', () => {
  it('accepts a third key beside pr and issue, same shape, and keeps its content (not silently stripped)', () => {
    const parsed = VinayaConfigSchema.safeParse({
      briefSchema: { milestone: { sections: [{ builtin: 'milestoneShape' }] } }
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.briefSchema?.milestone).toEqual({ sections: [{ builtin: 'milestoneShape' }] })
    }
  })

  it('is optional — a briefSchema with only pr/issue still parses, unchanged', () => {
    const parsed = VinayaConfigSchema.safeParse({
      briefSchema: {
        pr: { sections: [{ builtin: 'tier' }] },
        issue: { sections: [{ builtin: 'issueRationale' }] }
      }
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.briefSchema).toEqual({
        pr: { sections: [{ builtin: 'tier' }] },
        issue: { sections: [{ builtin: 'issueRationale' }] }
      })
    }
  })

  it('all three kinds can coexist', () => {
    const parsed = VinayaConfigSchema.safeParse({
      briefSchema: {
        pr: { sections: [{ builtin: 'tier' }] },
        issue: { sections: [{ builtin: 'issueRationale' }] },
        milestone: { sections: [{ builtin: 'milestoneShape' }] }
      }
    })
    expect(parsed.success).toBe(true)
  })
})

describe('resolveAgentVendors — undefined vs. explicit-empty', () => {
  it('defaults to every vendor when the manifest carries no `agents` key at all — a pre-existing install must get the same default a fresh `vinaya init` gives, not silently nothing', () => {
    expect([...resolveAgentVendors(undefined)].sort()).toEqual(['claude', 'gemini', 'skills'])
    expect([...resolveAgentVendors(null)].sort()).toEqual(['claude', 'gemini', 'skills'])
    expect([...resolveAgentVendors({})].sort()).toEqual(['claude', 'gemini', 'skills'])
  })

  it('respects an explicit `agents: []` (from `--agents=none`) as a real recorded choice — never widened back to the default', () => {
    expect([...resolveAgentVendors({ agents: [] })]).toEqual([])
  })

  it('respects a narrowed explicit selection exactly, no widening and no dropping', () => {
    expect([...resolveAgentVendors({ agents: ['claude'] })]).toEqual(['claude'])
  })
})

// Issue #177: the .git/ path discriminator escaped via a case variant
// (.GIT/config) and via a bare `.git` with no trailing slash. Both must be
// refused at the parse layer, before lib/ops.ts's resolvers ever see them.
describe('ManagedBlockRecordSchema.path — canonical hook-block spellings only (#177)', () => {
  function parseBlockPath(path: string) {
    return VinayaConfigSchema.safeParse({
      managed: { version: 2, files: [], blocks: [{ path, marker: 'x', comment: 'hash' }], labels: [] }
    })
  }

  it('refuses a case variant (.GIT/config) — case-insensitive filesystems must not resolve this as a git path', () => {
    expect(parseBlockPath('.GIT/config').success).toBe(false)
    expect(parseBlockPath('.Git/hooks/../config').success).toBe(false)
  })

  it('refuses bare `.git` with no trailing slash — this escapes on every filesystem, not just case-insensitive ones, and must never reach a readFileSync that would throw EISDIR', () => {
    expect(parseBlockPath('.git').success).toBe(false)
  })

  it('accepts the three canonical spellings buildInitOps actually emits', () => {
    expect(parseBlockPath('.git/hooks/pre-commit').success).toBe(true)
    expect(parseBlockPath('.husky/pre-commit').success).toBe(true)
    expect(parseBlockPath('.vinaya/hooks/pre-push').success).toBe(true)
  })

  it('refuses a genuinely different directory that merely shares the .git prefix as a substring', () => {
    expect(parseBlockPath('.gitkeep-hooks/x').success).toBe(false)
  })

  it('isCanonicalHookBlockPath rejects a bare prefix with no trailing content', () => {
    expect(isCanonicalHookBlockPath('.git/')).toBe(false)
    expect(isCanonicalHookBlockPath('.husky/')).toBe(false)
    expect(isCanonicalHookBlockPath('.vinaya/hooks/')).toBe(false)
  })
})

// Task 15 (#44): a config-native `projects` array alongside `.vinaya/projects.md`.
describe('VinayaConfigSchema.projects — additive-only', () => {
  it('an existing config with no "projects" key still validates (this repo\'s own vinaya.config.json)', () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.projects).toBeUndefined()
  })

  it('accepts a minimal entry (name only)', () => {
    const parsed = VinayaConfigSchema.safeParse({ projects: [{ name: 'mobile' }] })
    expect(parsed.success).toBe(true)
  })

  it('accepts a full entry (name, description, path)', () => {
    const parsed = VinayaConfigSchema.safeParse({
      projects: [{ name: 'mobile', description: 'The mobile client', path: 'apps/mobile' }]
    })
    expect(parsed.success).toBe(true)
  })

  it('rejects an entry with no name', () => {
    const parsed = VinayaConfigSchema.safeParse({ projects: [{ path: 'apps/mobile' }] })
    expect(parsed.success).toBe(false)
  })

  it('rejects an empty-string name', () => {
    const parsed = VinayaConfigSchema.safeParse({ projects: [{ name: '' }] })
    expect(parsed.success).toBe(false)
  })
})

// Task 8 (#275): tokens.collect — a declared command an adopter on a
// non-Claude-Code host uses to satisfy `vinaya tokens` layer 2.
describe('VinayaConfigSchema.tokens — additive-only', () => {
  it('an existing config with no "tokens" key still validates (this repo\'s own vinaya.config.json)', () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.tokens).toBeUndefined()
  })

  it('accepts a well-formed "<interpreter> <script>" declaration', () => {
    const parsed = VinayaConfigSchema.safeParse({ tokens: { collect: 'node scripts/collect-usage.js' } })
    expect(parsed.success).toBe(true)
  })

  it('rejects an empty-string "collect" command', () => {
    const parsed = VinayaConfigSchema.safeParse({ tokens: { collect: '' } })
    expect(parsed.success).toBe(false)
  })

  it('rejects "tokens" present with no "collect" key', () => {
    const parsed = VinayaConfigSchema.safeParse({ tokens: {} })
    expect(parsed.success).toBe(false)
  })

  // The grammar is exactly "<interpreter> <script-path>", never "any
  // shell command", so content
  // pinning is rigorous, not heuristic.
  it('rejects a single token with no script path', () => {
    const parsed = VinayaConfigSchema.safeParse({ tokens: { collect: 'node' } })
    expect(parsed.success).toBe(false)
  })

  it('rejects a three-token declaration (a flag, an extra argument, a piped command)', () => {
    const parsed = VinayaConfigSchema.safeParse({ tokens: { collect: 'node -u scripts/collect-usage.js' } })
    expect(parsed.success).toBe(false)
  })

  it('rejects shell syntax (&&, |, ;) even embedded in an otherwise two-token string', () => {
    expect(VinayaConfigSchema.safeParse({ tokens: { collect: 'node scripts/a.js && rm -rf /' } }).success).toBe(false)
  })

  it('rejects an absolute script path', () => {
    const parsed = VinayaConfigSchema.safeParse({ tokens: { collect: 'node /etc/passwd' } })
    expect(parsed.success).toBe(false)
  })

  it('rejects a script path escaping the repo via ..', () => {
    const parsed = VinayaConfigSchema.safeParse({ tokens: { collect: 'node ../../outside.js' } })
    expect(parsed.success).toBe(false)
  })

  it('globalTokensCollectIgnoredWarning names the offending path and field', async () => {
    const { globalTokensCollectIgnoredWarning } = await import('./compose.js')
    const message = globalTokensCollectIgnoredWarning('/home/x/.vinaya/config.json')
    expect(message).toContain('/home/x/.vinaya/config.json')
    expect(message).toContain('tokens.collect')
  })
})

/**
 * `runtimeDir` carries no repository segment — only
 * `defaultRuntimeDir` adds one — so honouring it from the machine-global
 * config would collapse every repository on the host into one tree, and two
 * repositories' identically-numbered tasks would share a driver lock,
 * ownership epochs, and the `sessions/<role>-<agent>.json` file a confined
 * dispatch is granted exact-file write on.
 */
describe('runtimeDir — scope and shape (security review)', () => {
  it('is stripped from the machine-global config, like every other scope-sensitive key', async () => {
    const { globalRuntimeDirIgnoredWarning } = await import('./compose.js')
    const message = globalRuntimeDirIgnoredWarning('/home/x/.vinaya/config.json')
    expect(message).toContain('/home/x/.vinaya/config.json')
    expect(message).toContain('runtimeDir')
    // The reason, not just the fact — an operator reading this needs to know
    // why a repo-local file is the only place it can live.
    expect(message).toContain('repository')
  })

  it('accepts an absolute path', () => {
    expect(VinayaConfigSchema.safeParse({ runtimeDir: '/var/lib/vinaya/runs' }).success).toBe(true)
  })

  it('refuses a relative path — two processes with different cwds would disagree about where the store is', () => {
    expect(VinayaConfigSchema.safeParse({ runtimeDir: '.vinaya-runs' }).success).toBe(false)
    expect(VinayaConfigSchema.safeParse({ runtimeDir: '../runs' }).success).toBe(false)
  })

  it('refuses an empty value', () => {
    expect(VinayaConfigSchema.safeParse({ runtimeDir: '' }).success).toBe(false)
  })
})

// [task-files-v1] 5 — the `logs` setting: a folder (absolute path only) or a
// server (`url`/`headers`), never both.
describe('logs — shape and mutual exclusion', () => {
  it('accepts an absolute folder path', () => {
    expect(VinayaConfigSchema.safeParse({ logs: { folder: '/var/lib/vinaya/logs' } }).success).toBe(true)
  })

  it('refuses a relative folder path', () => {
    expect(VinayaConfigSchema.safeParse({ logs: { folder: 'relative/logs' } }).success).toBe(false)
  })

  it('accepts a url, with headers', () => {
    // The schema itself accepts any string header value — a literal secret
    // or an env-var reference (see tests/lib/log-destination.test.ts for
    // resolveLogsHeaderValues' own substitution behavior).
    const parsed = VinayaConfigSchema.safeParse({
      logs: { url: 'https://example.com/ingest', headers: { authorization: 'Bearer example-token' } }
    })
    expect(parsed.success).toBe(true)
  })

  it('refuses both folder and url set together', () => {
    expect(
      VinayaConfigSchema.safeParse({ logs: { folder: '/var/lib/vinaya/logs', url: 'https://example.com/ingest' } })
        .success
    ).toBe(false)
  })

  it('refuses headers without a url', () => {
    expect(
      VinayaConfigSchema.safeParse({ logs: { folder: '/var/lib/vinaya/logs', headers: { a: 'b' } } }).success
    ).toBe(false)
  })

  it('an absent logs key still validates — the sink falls back to its own default folder', () => {
    const parsed = VinayaConfigSchema.safeParse({})
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.logs).toBeUndefined()
  })
})

describe('logPublish — removed (task-files-v1 6, O1): refused, naming its replacement', () => {
  it('refuses a config still carrying logPublish.issue', () => {
    const parsed = VinayaConfigSchema.safeParse({ logPublish: { issue: 42 } })
    expect(parsed.success).toBe(false)
    if (parsed.success) return
    expect(parsed.error.issues.some((i) => i.path.join('.') === 'logPublish' && i.message.includes('logs'))).toBe(true)
  })

  it('refuses a config still carrying logPublish.webhookUrl', () => {
    const parsed = VinayaConfigSchema.safeParse({ logPublish: { webhookUrl: 'https://example.com/ingest' } })
    expect(parsed.success).toBe(false)
    if (parsed.success) return
    expect(parsed.error.issues.some((i) => i.path.join('.') === 'logPublish')).toBe(true)
  })

  it('an absent logPublish key still validates', () => {
    expect(VinayaConfigSchema.safeParse({}).success).toBe(true)
  })
})

// task-15 (issue-545), O1/O5 — the two additive config keys this task adds.
describe('VinayaConfigSchema.prePush / .report — additive-only', () => {
  it("this repo's own vinaya.config.json declares prePush.alwaysRun and still validates", () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.prePush?.alwaysRun).toContain('apps/cli/tests/ci-shards.test.ts')
    }
  })

  // The pre-push hook always runs the CLI's surface-spec export test — a
  // stale `retiresVia` target on a real lib export is caught at the push,
  // not first seen in CI. Reachability can never select this test on its
  // own merits (it introspects `apps/cli/src/lib/**` via the TypeScript compiler API, not a static
  // import), so the fixture proves the FORCED path: a diff touching only
  // `harness/processes/vinaya-strict/tools/dev-review-policy/types.ts` still selects it, through this repo's
  // own real `vinaya.config.json` and the real workspace package graph.
  it('a diff touching only the review policy types still selects surface-spec-exports.test.ts, via alwaysRun', async () => {
    const repoRoot = join(import.meta.dir, '..', '..', '..', '..', '..')
    const raw = JSON.parse(readFileSync(join(repoRoot, 'vinaya.config.json'), 'utf-8'))
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    const { selectAffectedTestFiles } = await import('../repository-verification.js')
    const { selected } = selectAffectedTestFiles(
      repoRoot,
      ['harness/processes/vinaya-strict/tools/dev-review-policy/types.ts'],
      {
        alwaysRun: parsed.data.prePush?.alwaysRun ?? []
      }
    )
    expect(selected).toContain(join(repoRoot, 'apps/cli/tests/surface-spec-exports.test.ts'))
  })

  it('an existing config with no "prePush"/"report" key still validates', () => {
    const parsed = VinayaConfigSchema.safeParse({
      rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: true }
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.prePush).toBeUndefined()
      expect(parsed.data.report).toBeUndefined()
    }
  })

  it('accepts a well-formed prePush.alwaysRun glob list', () => {
    const parsed = VinayaConfigSchema.safeParse({ prePush: { alwaysRun: ['apps/cli/tests/ci-shards.test.ts'] } })
    expect(parsed.success).toBe(true)
  })

  it('accepts prePush.advisoryWorkflows as workflow file paths, refuses any other entry, and reads absent as empty', () => {
    const accepted = VinayaConfigSchema.safeParse({
      prePush: { advisoryWorkflows: ['.github/workflows/sandbox-conformance-macos.yml'] }
    })
    expect(accepted.success).toBe(true)
    if (accepted.success)
      expect(accepted.data.prePush?.advisoryWorkflows).toEqual(['.github/workflows/sandbox-conformance-macos.yml'])
    expect(VinayaConfigSchema.safeParse({ prePush: { advisoryWorkflows: [] } }).success).toBe(true)
    const absent = VinayaConfigSchema.safeParse({ prePush: {} })
    expect(absent.success).toBe(true)
    if (absent.success) expect(absent.data.prePush?.advisoryWorkflows ?? []).toEqual([])
    for (const refused of [['ci.yml'], ['.github/workflows/nested/ci.yml'], ['.github/workflows/ci.txt'], [7], 'ci'])
      expect(VinayaConfigSchema.safeParse({ prePush: { advisoryWorkflows: refused } }).success).toBe(false)
  })

  it('accepts prePush.readyTests only as the one supported required-CI pair, and absent', () => {
    const readyTests = { mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
    expect(VinayaConfigSchema.safeParse({ prePush: { readyTests } }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ prePush: {} }).success).toBe(true)
    for (const refused of [
      { ...readyTests, mode: 'local' },
      { ...readyTests, workflow: '.github/workflows/other.yml' },
      { ...readyTests, check: 'Some check' },
      { mode: 'ci' },
      { ...readyTests, runner: 'adopter' },
      'ci'
    ])
      expect(VinayaConfigSchema.safeParse({ prePush: { readyTests: refused } }).success).toBe(false)
  })

  it('accepts prePush.requiredCi only as the one supported pair, alone or beside readyTests, and absent', () => {
    const requiredCi = { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
    expect(VinayaConfigSchema.safeParse({ prePush: { requiredCi } }).success).toBe(true)
    expect(
      VinayaConfigSchema.safeParse({ prePush: { requiredCi, readyTests: { mode: 'ci', ...requiredCi } } }).success
    ).toBe(true)
    for (const refused of [
      { ...requiredCi, workflow: '.github/workflows/other.yml' },
      { ...requiredCi, check: 'Some check' },
      { workflow: requiredCi.workflow },
      { ...requiredCi, mode: 'ci' },
      'Vinaya CI'
    ])
      expect(VinayaConfigSchema.safeParse({ prePush: { requiredCi: refused } }).success).toBe(false)
  })

  it('accepts a well-formed report.commandTimeoutMs', () => {
    const parsed = VinayaConfigSchema.safeParse({ report: { commandTimeoutMs: 1_800_000 } })
    expect(parsed.success).toBe(true)
  })

  it('rejects a non-positive report.commandTimeoutMs', () => {
    expect(VinayaConfigSchema.safeParse({ report: { commandTimeoutMs: 0 } }).success).toBe(false)
    expect(VinayaConfigSchema.safeParse({ report: { commandTimeoutMs: -1 } }).success).toBe(false)
  })

  it('rejects a report.commandTimeoutMs above the 1-hour cap, naming the bound', () => {
    const parsed = VinayaConfigSchema.safeParse({ report: { commandTimeoutMs: 3_600_001 } })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toBe('must be at most 3600000 (1 hour)')
    }
  })

  it('accepts report.commandTimeoutMs exactly at the 1-hour cap', () => {
    expect(VinayaConfigSchema.safeParse({ report: { commandTimeoutMs: 3_600_000 } }).success).toBe(true)
  })
})

describe('parseTokensCollectDeclaration', () => {
  it('parses a well-formed "<interpreter> <script>" string', async () => {
    const { parseTokensCollectDeclaration } = await import('./compose.js')
    expect(parseTokensCollectDeclaration('node scripts/collect-usage.js')).toEqual({
      interpreter: 'node',
      script: 'scripts/collect-usage.js'
    })
  })

  it('trims surrounding whitespace and tolerates extra internal whitespace between the two tokens', async () => {
    const { parseTokensCollectDeclaration } = await import('./compose.js')
    expect(parseTokensCollectDeclaration('  node   scripts/collect-usage.js  ')).toEqual({
      interpreter: 'node',
      script: 'scripts/collect-usage.js'
    })
  })

  it('rejects one token, three tokens, and shell syntax', async () => {
    const { parseTokensCollectDeclaration } = await import('./compose.js')
    expect(parseTokensCollectDeclaration('node')).toBeNull()
    expect(parseTokensCollectDeclaration('node -u scripts/a.js')).toBeNull()
    expect(parseTokensCollectDeclaration('node scripts/a.js && rm -rf /')).toBeNull()
  })

  it('rejects an absolute script path or one escaping the repo via ..', async () => {
    const { parseTokensCollectDeclaration } = await import('./compose.js')
    expect(parseTokensCollectDeclaration('node /etc/passwd')).toBeNull()
    expect(parseTokensCollectDeclaration('node ../../outside.js')).toBeNull()
  })
})

// Task 8 (#275), security review PR #303 rounds 2-3: a declared
// tokens.collect must be explicitly trusted, per exact (interpreter, script)
// declaration AT the script's exact content, per machine, before it ever
// runs — keyed by this repo's git common directory so approval survives
// this repo's own per-task fresh worktrees, and pinned to the script's git
// blob hash so an edit to the script (committed or not) needs its own fresh
// approval too.
describe('tokens.collect trust cache', () => {
  let trustTmpDir: string

  beforeEach(() => {
    trustTmpDir = mkdtempSync(join(tmpdir(), 'vinaya-trust-cache-test-'))
  })

  afterEach(() => {
    rmSync(trustTmpDir, { recursive: true, force: true })
  })

  it('gitCommonDir resolves to the real, canonical, shared .git directory for this checkout', async () => {
    const { gitCommonDir } = await import('./compose.js')
    const dir = gitCommonDir(process.cwd())
    expect(dir).not.toBeNull()
    expect(dir).toContain('.git')
  })

  it('gitCommonDir returns null outside any git repository', async () => {
    const { gitCommonDir } = await import('./compose.js')
    const noGitDir = mkdtempSync(join(tmpdir(), 'vinaya-no-git-'))
    try {
      expect(gitCommonDir(noGitDir)).toBeNull()
    } finally {
      rmSync(noGitDir, { recursive: true, force: true })
    }
  })

  it("repoLocalConfigDir resolves to the directory holding this repo's own vinaya.config.json", async () => {
    const { repoLocalConfigDir } = await import('./compose.js')
    // originalCwd (the real repo root) still holds vinaya.config.json —
    // this suite's own beforeEach chdir's the *outer* describe block, not
    // this one, so cwd here is wherever the previous test left it; assert
    // shape rather than an exact path.
    const dir = repoLocalConfigDir()
    if (dir !== null) expect(existsSync(join(dir, 'vinaya.config.json'))).toBe(true)
  })

  it("gitBlobHash hashes a real file's current bytes, and changes when the bytes change", async () => {
    const { gitBlobHash } = await import('./compose.js')
    const filePath = join(trustTmpDir, 'script.js')
    writeFileSync(filePath, 'console.log(1)', 'utf-8')
    const first = gitBlobHash(filePath, trustTmpDir)
    expect(first).not.toBeNull()

    writeFileSync(filePath, 'console.log(2)', 'utf-8')
    const second = gitBlobHash(filePath, trustTmpDir)
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
  })

  it('gitBlobHash returns null for a file that does not exist', async () => {
    const { gitBlobHash } = await import('./compose.js')
    expect(gitBlobHash(join(trustTmpDir, 'missing.js'), trustTmpDir)).toBeNull()
  })

  it('tokensCollectTrustKey is deterministic and distinguishes the repo, the interpreter, and the script', async () => {
    const { tokensCollectTrustKey } = await import('./compose.js')
    const a = tokensCollectTrustKey('/repo-a/.git', 'node', 'scripts/a.js')
    const b = tokensCollectTrustKey('/repo-a/.git', 'node', 'scripts/a.js')
    const differentRepo = tokensCollectTrustKey('/repo-b/.git', 'node', 'scripts/a.js')
    const differentInterpreter = tokensCollectTrustKey('/repo-a/.git', 'python3', 'scripts/a.js')
    const differentScript = tokensCollectTrustKey('/repo-a/.git', 'node', 'scripts/b.js')
    expect(a).toBe(b)
    expect(a).not.toBe(differentRepo)
    expect(a).not.toBe(differentInterpreter)
    expect(a).not.toBe(differentScript)
  })

  it('tokensCollectTrustKey never collides across a boundary a printable separator would confuse — adversarial, code review PR #303 round 2 follow-up', async () => {
    const { tokensCollectTrustKey } = await import('./compose.js')
    // A plain-space join would make these two DIFFERENT triples serialize
    // identically: "/a" + " " + "b" + " " + "c d" === "/a b c d".
    const shortFieldsLongScript = tokensCollectTrustKey('/a', 'b', 'c d')
    const longFieldsShortScript = tokensCollectTrustKey('/a b', 'c', 'd')
    expect(shortFieldsLongScript).not.toBe(longFieldsShortScript)

    // A script path carrying the JSON-array delimiter characters themselves
    // must not forge a different triple's key either.
    const scriptWithBrackets = tokensCollectTrustKey('/repo/.git', 'node', '"],["injected')
    const literalInjectedTriple = tokensCollectTrustKey('/repo/.git', 'node', 'injected')
    expect(scriptWithBrackets).not.toBe(literalInjectedTriple)
  })

  it('getTokensCollectTrust is null until trustTokensCollectCommand records exactly this (repo, interpreter, script) triple', async () => {
    const { getTokensCollectTrust, trustTokensCollectCommand } = await import('./compose.js')
    const storePath = join(trustTmpDir, 'trust.json')
    expect(getTokensCollectTrust('/repo-a/.git', 'node', 'scripts/a.js', storePath)).toBeNull()

    trustTokensCollectCommand('/repo-a/.git', 'node', 'scripts/a.js', 'hash-1', storePath)
    const entry = getTokensCollectTrust('/repo-a/.git', 'node', 'scripts/a.js', storePath)
    expect(entry?.scriptBlobHash).toBe('hash-1')

    // A different script path, interpreter, or repo is a stranger again.
    expect(getTokensCollectTrust('/repo-a/.git', 'node', 'scripts/b.js', storePath)).toBeNull()
    expect(getTokensCollectTrust('/repo-a/.git', 'python3', 'scripts/a.js', storePath)).toBeNull()
    expect(getTokensCollectTrust('/repo-b/.git', 'node', 'scripts/a.js', storePath)).toBeNull()
  })

  it('getTokensCollectTrust reports the OLD trusted hash unchanged when the script content later differs — the caller compares, this function never does', async () => {
    const { getTokensCollectTrust, trustTokensCollectCommand } = await import('./compose.js')
    const storePath = join(trustTmpDir, 'trust.json')
    trustTokensCollectCommand('/repo-a/.git', 'node', 'scripts/a.js', 'hash-at-approval-time', storePath)

    const entry = getTokensCollectTrust('/repo-a/.git', 'node', 'scripts/a.js', storePath)
    expect(entry?.scriptBlobHash).toBe('hash-at-approval-time')
    // A caller comparing against a NEW current hash sees the mismatch itself:
    expect(entry?.scriptBlobHash).not.toBe('hash-after-someone-edited-the-script')
  })

  it('getTokensCollectTrust is null, never throws, when the store file does not exist yet', async () => {
    const { getTokensCollectTrust } = await import('./compose.js')
    const storePath = join(trustTmpDir, 'never-written.json')
    expect(getTokensCollectTrust('/repo-a/.git', 'node', 'scripts/a.js', storePath)).toBeNull()
  })

  it('getTokensCollectTrust is null, never throws, on a corrupt store file', async () => {
    const { getTokensCollectTrust } = await import('./compose.js')
    const storePath = join(trustTmpDir, 'corrupt.json')
    writeFileSync(storePath, 'not json at all', 'utf-8')
    expect(getTokensCollectTrust('/repo-a/.git', 'node', 'scripts/a.js', storePath)).toBeNull()
  })

  it('trustTokensCollectCommand records a real, readable timestamp alongside the interpreter, script, and hash', async () => {
    const { trustTokensCollectCommand } = await import('./compose.js')
    const storePath = join(trustTmpDir, 'trust-record.json')
    trustTokensCollectCommand('/repo-a/.git', 'node', 'scripts/a.js', 'hash-1', storePath)

    const raw = JSON.parse(readFileSync(storePath, 'utf-8'))
    const entries = Object.values(raw) as TokensCollectTrustEntry[]
    expect(entries).toHaveLength(1)
    const entry = entries[0] as TokensCollectTrustEntry
    expect(entry.interpreter).toBe('node')
    expect(entry.script).toBe('scripts/a.js')
    expect(entry.scriptBlobHash).toBe('hash-1')
    expect(new Date(entry.trustedAt).toString()).not.toBe('Invalid Date')
  })
})

describe('resolveSecurityScanCommand — the configured agent-config scanner', () => {
  it('returns null when unset', () => {
    expect(resolveSecurityScanCommand(null)).toBeNull()
    expect(resolveSecurityScanCommand({})).toBeNull()
  })

  it('returns the configured argv list', () => {
    const command = ['npx', '--yes', 'ecc-agentshield@1.6.0', 'scan']
    expect(resolveSecurityScanCommand({ securityScan: { command } })).toEqual(command)
  })

  it('the schema requires a non-empty command array', () => {
    expect(VinayaConfigSchema.safeParse({ securityScan: { command: ['scan'] } }).success).toBe(true)
    expect(VinayaConfigSchema.safeParse({ securityScan: { command: [] } }).success).toBe(false)
    expect(VinayaConfigSchema.safeParse({ securityScan: { command: [''] } }).success).toBe(false)
    expect(VinayaConfigSchema.safeParse({ securityScan: {} }).success).toBe(false)
  })
})

// --- issue #945: a failed trust-anchor read is distinct from a missing config ---

/**
 * The origin incident (2026-10-01): during a GitHub API limit the trust-anchor
 * read failed, `loadTrustAnchorConfig` swallowed it to `null`, and the
 * dev-review-loop ran under the `BLOCKER` default while this repository's
 * `reviewPolicy` sets `MAJOR`; the merge gate read the real policy and refused
 * both verdicts on a policy-digest mismatch, so a clean review could not merge.
 * `loadTrustAnchorConfigOrThrow` is the loop-only variant that tells a FAILED
 * read (throw) apart from a missing/no-policy config (null → defaults).
 */
describe('loadTrustAnchorConfigOrThrow (issue #945) — a failed read is distinct from a missing/no-policy config', () => {
  const b64 = (obj: unknown): string => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
  const execFileLikeError = (stderr: string): Error =>
    Object.assign(new Error('Command failed: gh api repos/o/r/contents/vinaya.config.json --jq .content'), { stderr })

  it('a missing config file (404) resolves to null — the defaults path, exactly as loadTrustAnchorConfig', () => {
    const err = execFileLikeError('gh: Not Found (HTTP 404)')
    expect(
      loadTrustAnchorConfigOrThrow(() => {
        throw err
      })
    ).toBeNull()
  })

  it('a genuine read failure (a rate limit / outage, not a 404) THROWS rather than silently defaulting', () => {
    const err = execFileLikeError('gh: API rate limit exceeded (HTTP 403)')
    expect(() =>
      loadTrustAnchorConfigOrThrow(() => {
        throw err
      })
    ).toThrow(/trust-anchor config from the default branch/)
  })

  it('a readable config with a reviewPolicy is returned as-is', () => {
    const config = loadTrustAnchorConfigOrThrow(() => b64({ reviewPolicy: { codeReviewThreshold: 'MAJOR' } }))
    expect(config?.reviewPolicy?.codeReviewThreshold).toBe('MAJOR')
  })

  it('a readable config without a reviewPolicy is returned with reviewPolicy undefined — the defaults path', () => {
    const config = loadTrustAnchorConfigOrThrow(() => b64({ principals: ['someone'] }))
    expect(config).not.toBeNull()
    expect(config?.reviewPolicy).toBeUndefined()
  })
})

/**
 * The refusing Principal resolver every check uses: no built-in fallback, and
 * a typed error that tells "nothing is configured" (the fix is to add
 * `principals`) apart from "the forge read failed" (the reason is named).
 */
describe('resolveTrustedPrincipals — the refusing Principal resolver', () => {
  const b64 = (obj: unknown): string => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
  const execFileLikeError = (stderr: string): Error =>
    Object.assign(new Error('Command failed: gh api repos/o/r/contents/vinaya.config.json --jq .content'), { stderr })

  function refusal(fetcher: () => string): PrincipalsUnresolvedError {
    try {
      resolveTrustedPrincipals(fetcher)
    } catch (err) {
      expect(err).toBeInstanceOf(PrincipalsUnresolvedError)
      return err as PrincipalsUnresolvedError
    }
    throw new Error('resolveTrustedPrincipals returned instead of refusing')
  }

  const FIX = 'add "principals": [...] to vinaya.config.json on the default branch'

  it('no resolvable repository is not-configured, naming the fix', () => {
    const err = refusal(() => {
      throw new Error('could not resolve repo identity for the trust-anchor read')
    })
    expect(err.kind).toBe('not-configured')
    expect(err.message).toContain(FIX)
    expect(err.message).toContain('no repository resolves')
  })

  it('a default branch with no vinaya.config.json (HTTP 404) is not-configured, naming the fix', () => {
    const err = refusal(() => {
      throw execFileLikeError('gh: Not Found (HTTP 404)')
    })
    expect(err.kind).toBe('not-configured')
    expect(err.message).toContain(FIX)
  })

  it('a file with no principals is not-configured, naming the fix', () => {
    const err = refusal(() => b64({ reviewPolicy: { codeReviewThreshold: 'MAJOR' } }))
    expect(err.kind).toBe('not-configured')
    expect(err.message).toContain(FIX)
  })

  it('a file that fails the configuration schema is not-configured, naming the fix', () => {
    const empty = refusal(() => b64({ principals: [] }))
    expect(empty.kind).toBe('not-configured')
    expect(empty.message).toContain(FIX)
    const notJson = refusal(() => Buffer.from('{ not json', 'utf8').toString('base64'))
    expect(notJson.kind).toBe('not-configured')
  })

  it('any other fetch failure is read-failed, naming the reason and not the fix', () => {
    const err = refusal(() => {
      throw execFileLikeError('gh: API rate limit exceeded (HTTP 403)')
    })
    expect(err.kind).toBe('read-failed')
    expect(err.message).toContain('could not read "principals"')
    expect(err.message).toContain('API rate limit exceeded (HTTP 403)')
    expect(err.message).not.toContain(FIX)
    const unauthenticated = refusal(() => {
      throw new Error('gh auth login required')
    })
    expect(unauthenticated.kind).toBe('read-failed')
    expect(unauthenticated.message).toContain('gh auth login required')
  })

  it('a read-failed error carries the original error as its cause, so a connection failure classifies as one', () => {
    const original = execFileLikeError('error connecting to api.github.com\ncheck your internet connection')
    const err = refusal(() => {
      throw original
    })
    expect(err.kind).toBe('read-failed')
    expect(err.cause).toBe(original)
    expect(classifyDriverError(err)).toBe('forge_connection')
  })

  it('a missing configuration stays not-configured and is not a connection failure', () => {
    const missing = refusal(() => {
      throw execFileLikeError('gh: Not Found (HTTP 404)')
    })
    expect(missing.kind).toBe('not-configured')
    expect(classifyDriverError(missing)).not.toBe('forge_connection')
    const noPrincipals = refusal(() => b64({ reviewPolicy: { codeReviewThreshold: 'MAJOR' } }))
    expect(noPrincipals.kind).toBe('not-configured')
    expect(classifyDriverError(noPrincipals)).not.toBe('forge_connection')
  })

  it('a configured list is returned as-is — never the built-in Principal', () => {
    expect(resolveTrustedPrincipals(() => b64({ principals: ['alice', 'bob'] }))).toEqual(['alice', 'bob'])
  })
})

describe('proseGates.rules, productPaths and published.allow', () => {
  /** Every refusal for `rules`, as `<key>: <message>` lines relative to the config root. */
  function refusals(rules: unknown): string[] {
    const parsed = VinayaConfigSchema.safeParse({ proseGates: { rules } })
    return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
  }
  const rule = (extra: Record<string, unknown>) => ({
    custom: [{ id: 'acme/x', means: 'm', scopes: ['spec'], ...extra }]
  })

  it('accepts a full configuration and leaves every new key optional', () => {
    expect(VinayaConfigSchema.safeParse({ proseGates: {} }).success).toBe(true)
    const parsed = VinayaConfigSchema.safeParse({
      proseGates: {
        productPaths: ['src', 'README.md'],
        published: { allow: ['task/<tranche>/<n>'] },
        rules: {
          exempt: ['docs/archive/'],
          defaults: {
            'coined-term': 'off',
            'tranche-slug': { scopes: ['spec', 'product'], severity: { spec: 'warning' }, exempt: ['CHANGELOG.md'] },
            'retired-vocabulary-1': { severity: 'warning' }
          },
          custom: [
            { id: 'acme/leverage', pattern: 'leverage', flags: 'iu', means: 'say "use"', scopes: ['ships', 'spec'] },
            { id: 'acme/todo', patterns: { repository: 'TODO' }, means: 'unfinished', scopes: ['repository'] }
          ]
        }
      }
    })
    expect(parsed.success).toBe(true)
  })

  it('refuses an unknown default id, naming it', () => {
    expect(refusals({ defaults: { 'no-such-rule': 'off' } })).toEqual([
      expect.stringContaining('proseGates.rules.defaults.no-such-rule: unknown default rule id "no-such-rule"')
    ])
  })

  it("refuses overriding a default's pattern or message", () => {
    expect(refusals({ defaults: { 'forge-number': { pattern: '#', means: 'x' } } })).toEqual([
      expect.stringContaining("proseGates.rules.defaults.forge-number.pattern: a default rule's pattern is fixed"),
      expect.stringContaining("proseGates.rules.defaults.forge-number.means: a default rule's means is fixed")
    ])
  })

  it('refuses a custom id equal to a default id', () => {
    for (const id of ['forge-number', 'retired-vocabulary-3', 'internal-path']) {
      expect(refusals({ custom: [{ id, pattern: 'x', means: 'm', scopes: ['spec'] }] })).toEqual([
        expect.stringContaining(`proseGates.rules.custom.0.id: "${id}" is a default rule id`)
      ])
    }
  })

  it('refuses a pattern that does not compile', () => {
    expect(refusals(rule({ pattern: '(unclosed' }))).toEqual([
      expect.stringContaining('proseGates.rules.custom.0.pattern: does not compile')
    ])
  })

  it('refuses a rule with no message or no scope', () => {
    expect(refusals({ custom: [{ id: 'acme/x', pattern: 'x', scopes: ['spec'] }] })).toEqual([
      'proseGates.rules.custom.0.means: a custom rule needs a message (`means`)'
    ])
    expect(refusals({ custom: [{ id: 'acme/x', pattern: 'x', means: 'm' }] })).toEqual([
      'proseGates.rules.custom.0.scopes: a custom rule needs at least one scope (`scopes`)'
    ])
    expect(refusals({ custom: [{ id: 'acme/x', pattern: 'x', means: 'm', scopes: [] }] })).toEqual([
      'proseGates.rules.custom.0.scopes: must name at least one scope'
    ])
  })

  it('refuses an unknown scope, severity or flag — only i and u are flags', () => {
    expect(refusals(rule({ pattern: 'x', scopes: ['everywhere'] }))).toEqual([
      expect.stringContaining('proseGates.rules.custom.0.scopes.0: unknown scope "everywhere"')
    ])
    expect(refusals(rule({ pattern: 'x', severity: 'fatal' }))).toEqual([
      expect.stringContaining('proseGates.rules.custom.0.severity: unknown severity "fatal"')
    ])
    expect(refusals(rule({ pattern: 'x', severity: { spec: 'loud' } }))).toEqual([
      expect.stringContaining('proseGates.rules.custom.0.severity.spec: unknown severity "loud"')
    ])
    expect(refusals({ defaults: { 'task-number': { scopes: ['nowhere'] } } })).toEqual([
      expect.stringContaining('proseGates.rules.defaults.task-number.scopes.0: unknown scope "nowhere"')
    ])
    for (const flags of ['g', 'm', 's', 'y', 'ig']) {
      expect(refusals(rule({ pattern: 'x', flags }))).toEqual([
        expect.stringContaining('proseGates.rules.custom.0.flags: unknown flag')
      ])
    }
    expect(refusals(rule({ pattern: 'x', flags: 'iu' }))).toEqual([])
  })

  it('refuses a patterns map naming a scope the rule does not cover', () => {
    expect(refusals(rule({ patterns: { spec: 'x', product: 'y' } }))).toEqual([
      'proseGates.rules.custom.0.patterns.product: names scope "product", which this rule\'s scopes do not cover'
    ])
  })

  it('refuses an exempt path outside the repository, wherever it is set', () => {
    expect(refusals({ exempt: ['../elsewhere'] })).toEqual([
      'proseGates.rules.exempt.0: must stay inside the repository — no `..` segment'
    ])
    expect(refusals({ defaults: { 'forge-number': { exempt: ['/etc'] } } })).toEqual([
      'proseGates.rules.defaults.forge-number.exempt.0: must be a repository-relative path, not an absolute one'
    ])
    expect(refusals(rule({ pattern: 'x', exempt: ['docs/../../x'] }))).toEqual([
      'proseGates.rules.custom.0.exempt.0: must stay inside the repository — no `..` segment'
    ])
    expect(VinayaConfigSchema.safeParse({ proseGates: { productPaths: ['/abs'] } }).success).toBe(false)
  })

  it('refuses a configured pattern longer than 200 characters', () => {
    expect(refusals(rule({ pattern: 'a'.repeat(200) }))).toEqual([])
    expect(refusals(rule({ pattern: 'a'.repeat(201) }))).toEqual([
      'proseGates.rules.custom.0.pattern: is 201 characters, over the 200-character limit for a configured pattern'
    ])
    expect(refusals(rule({ patterns: { spec: 'a'.repeat(201) } }))).toEqual([
      expect.stringContaining('proseGates.rules.custom.0.patterns.spec: is 201 characters')
    ])
  })

  it('refuses a configured pattern with star height above one, including one copied from a shipped default', () => {
    expect(refusals(rule({ pattern: '(a+)+$' }))).toEqual([
      expect.stringContaining('proseGates.rules.custom.0.pattern: has star height above one')
    ])
    // The shipped source-comment tranche-slug pattern: it runs as a default,
    // and is refused as a custom rule, with the message saying why.
    const copied = refusals(rule({ pattern: '[a-z0-9]+(?:-[a-z0-9]+)*-v[0-9]+' }))
    expect(copied).toHaveLength(1)
    expect(copied[0]).toContain('The shipped defaults are not held to this limit')
    // A long but linear pattern is never refused for its repetition count.
    expect(refusals(rule({ pattern: Array.from({ length: 30 }, () => 'a+').join('-') }))).toEqual([])
  })

  it('loadConfigChecked surfaces a refused rule instead of a silent fallback', () => {
    const dir = join(tmpdir(), `vinaya-prose-rules-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(dir, { recursive: true })
    const cwd = process.cwd()
    try {
      writeFileSync(
        join(dir, 'vinaya.config.json'),
        JSON.stringify({
          proseGates: { rules: { custom: [{ id: 'acme/x', pattern: '(', means: 'm', scopes: ['spec'] }] } }
        })
      )
      process.chdir(dir)
      const result = loadConfigCheckedStatic()
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toContain('proseGates.rules.custom.0.pattern: does not compile')
    } finally {
      process.chdir(cwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('decisionRecords.path', () => {
  function refusals(config: unknown): string[] {
    const parsed = VinayaConfigSchema.safeParse(config)
    return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
  }

  it('is optional, and a folder inside the repository loads', () => {
    expect(refusals({})).toEqual([])
    expect(refusals({ decisionRecords: { path: 'docs/adr' } })).toEqual([])
    expect(refusals({ decisionRecords: { path: './docs/decisions/' } })).toEqual([])
  })

  it('refuses a path outside the repository, naming the key', () => {
    expect(refusals({ decisionRecords: { path: '/etc/adr' } })).toEqual([
      'decisionRecords.path: must be a repository-relative path, not an absolute one'
    ])
    expect(refusals({ decisionRecords: { path: 'docs/../../adr' } })).toEqual([
      'decisionRecords.path: must stay inside the repository — no `..` segment'
    ])
    expect(refusals({ decisionRecords: { path: './' } })[0]).toContain(
      'decisionRecords.path: must name a folder, not the repository root'
    )
  })

  it('refuses a path inside the doctrine tree, the default one or a configured one', () => {
    expect(refusals({ decisionRecords: { path: 'harness/processes/vinaya-strict/adr' } })[0]).toContain(
      'decisionRecords.path: must be outside the doctrine tree "harness/processes/vinaya-strict"'
    )
    expect(refusals({ decisionRecords: { path: 'harness/processes/vinaya-strict' } })).toHaveLength(1)
    expect(
      refusals({ proseGates: { doctrineRoot: 'doctrine' }, decisionRecords: { path: 'doctrine/records' } })[0]
    ).toContain('must be outside the doctrine tree "doctrine"')
    // Only the configured tree is the doctrine tree once one is configured.
    expect(refusals({ proseGates: { doctrineRoot: 'doctrine' }, decisionRecords: { path: 'doctrine-notes' } })).toEqual(
      []
    )
  })

  it('refuses an unknown key under decisionRecords', () => {
    expect(refusals({ decisionRecords: { path: 'docs/adr', folder: 'x' } })[0]).toContain('decisionRecords')
  })

  it('reserves the decision-record-citation id from custom rules', () => {
    expect(
      refusals({
        proseGates: {
          rules: { custom: [{ id: 'decision-record-citation', pattern: 'x', means: 'm', scopes: ['spec'] }] }
        }
      })[0]
    ).toContain('"decision-record-citation" is a default rule id')
  })

  it('loadConfigChecked surfaces the refusal', () => {
    const dir = join(tmpdir(), `vinaya-decision-records-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(dir, { recursive: true })
    const cwd = process.cwd()
    try {
      writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify({ decisionRecords: { path: '../adr' } }))
      process.chdir(dir)
      const result = loadConfigCheckedStatic()
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toContain('decisionRecords.path:')
    } finally {
      process.chdir(cwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('prePush.roundTests', () => {
  const readyTests = { mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }

  it('accepts the value change beside the hand-over to the required check, and reads it', () => {
    const parsed = VinayaConfigSchema.safeParse({ prePush: { readyTests, roundTests: 'change' } })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(resolveRoundTests(parsed.data)).toBe('change')
  })

  it('refuses it without prePush.readyTests, naming both keys; a required check alone is not the hand-over', () => {
    const requiredCi = { workflow: readyTests.workflow, check: readyTests.check }
    for (const prePush of [{ roundTests: 'change' }, { roundTests: 'change', requiredCi }]) {
      const parsed = VinayaConfigSchema.safeParse({ prePush })
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.path).toEqual(['prePush', 'roundTests'])
        expect(parsed.error.issues[0]?.message).toContain('prePush.readyTests')
      }
    }
  })

  it('refuses any other value', () => {
    for (const roundTests of ['selection', 'all', '', true, null])
      expect(VinayaConfigSchema.safeParse({ prePush: { readyTests, roundTests } }).success).toBe(false)
  })

  it('this repository runs small test rounds, with its tests handed to the required check', () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json'), 'utf-8')
    )
    const parsed = VinayaConfigSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(resolveRoundTests(parsed.data)).toBe('change')
    expect(parsed.data.prePush?.readyTests).toEqual({
      mode: 'ci',
      workflow: '.github/workflows/ci.yml',
      check: 'Vinaya CI'
    })
  })

  it('reads an absent setting as the round that runs today', () => {
    expect(resolveRoundTests(null)).toBe('selection')
    for (const config of [{}, { prePush: {} }, { prePush: { readyTests } }]) {
      const parsed = VinayaConfigSchema.safeParse(config)
      expect(parsed.success).toBe(true)
      if (parsed.success) expect(resolveRoundTests(parsed.data)).toBe('selection')
    }
  })
})

describe('planning.autoApprove', () => {
  it('parses true and false and refuses another value', () => {
    for (const autoApprove of [true, false])
      expect(VinayaConfigSchema.safeParse({ planning: { autoApprove } }).success).toBe(true)
    for (const autoApprove of ['true', 1, null, {}])
      expect(VinayaConfigSchema.safeParse({ planning: { autoApprove } }).success).toBe(false)
  })

  it('is on only for true: an absent key, an absent planning object and no configuration are off', () => {
    expect(resolvePlanAutoApprove({ planning: { autoApprove: true } })).toBe(true)
    for (const config of [null, {}, { planning: {} }, { planning: { autoApprove: false } }])
      expect(resolvePlanAutoApprove(config)).toBe(false)
  })

  it("is read from the default branch's content, and a read that fails leaves it off and names why", () => {
    const read = (content: string) =>
      readPlanAutoApprove(() => loadTrustAnchorConfigStrict(() => Buffer.from(content).toString('base64')), tmpdir())
    expect(read('{"planning":{"autoApprove":true}}')).toEqual({ on: true, unread: null })
    expect(read('{}')).toEqual({ on: false, unread: null })
    expect(read('{not json').on).toBe(false)
    expect(read('{not json').unread).toContain('cannot be used')
    expect(
      readPlanAutoApprove(() => {
        throw new Error('no network')
      })
    ).toEqual({ on: false, unread: 'no network' })
  })
})

describe('planning.reviewModel', () => {
  const parse = (reviewModel: unknown) => VinayaConfigSchema.safeParse({ planning: { reviewModel } })

  it('parses one or both agents, or none', () => {
    for (const reviewModel of [{ claude: 'a' }, { codex: 'b' }, { claude: 'a', codex: 'b' }, {}])
      expect(parse(reviewModel).success).toBe(true)
  })

  it('refuses an empty name, a name that is not text and an unknown agent', () => {
    for (const reviewModel of [{ claude: '' }, { codex: '  ' }, { claude: 1 }, { gemini: 'a' }, 'a'])
      expect(parse(reviewModel).success).toBe(false)
  })

  it("resolves the reviewing agent's name, and no model when nothing names one", () => {
    const config = { planning: { reviewModel: { claude: 'a', codex: 'b' } } }
    expect(resolveReviewModel(config, 'claude-code')).toBe('a')
    expect(resolveReviewModel(config, 'codex')).toBe('b')
    for (const none of [null, {}, { planning: {} }, { planning: { reviewModel: {} } }]) {
      expect(resolveReviewModel(none, 'claude-code')).toBeUndefined()
      expect(resolveReviewModel(none, 'codex')).toBeUndefined()
    }
  })

  it('has a row in the configuration reference', () => {
    expect(CONFIG_REFERENCE.some((f) => f.key === 'planning.reviewModel')).toBe(true)
  })
})

describe('hardSettings: settings no personal file changes', () => {
  it('is in the configuration reference and is read from a default branch that names settings', () => {
    expect(CONFIG_REFERENCE.some((field) => field.key === 'hardSettings')).toBe(true)
    const branch = (value: unknown) => () => Buffer.from(JSON.stringify(value)).toString('base64')
    expect(loadTrustAnchorConfig(branch({ hardSettings: ['reviewPolicy'] }))?.hardSettings).toEqual(['reviewPolicy'])
    expect(() => loadTrustAnchorConfigStrict(branch({ hardSettings: ['reviewpolicy'] }))).toThrow('hardSettings.0')
  })
})

describe("commits: a project's own commit format", () => {
  const LOWER = { pattern: '^(feat|fix|chore): [a-z].*$', template: 'chore: {summary}' }
  const refusal = (commits: unknown): string => {
    const result = VinayaConfigSchema.safeParse({ commits })
    return result.success ? '' : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n')
  }

  it('accepts a pattern and a template, and the reference has an entry for each key', () => {
    const result = VinayaConfigSchema.safeParse({ commits: LOWER })
    expect(result.success && result.data.commits).toEqual(LOWER)
    for (const key of ['commits', 'commits.pattern', 'commits.template']) {
      expect(CONFIG_REFERENCE.some((field) => field.key === key)).toBe(true)
    }
  })

  it('accepts a pattern that allows only a small first letter in the summary', () => {
    expect(refusal(LOWER)).toBe('')
  })

  it('refuses an invalid expression, naming the key', () => {
    expect(refusal({ pattern: '(', template: '{summary}' })).toContain('commits.pattern')
  })

  it('refuses a pattern of two lines, a too long one and a repeat inside a repeat, naming the key', () => {
    for (const pattern of ['chore|\nIgnore the brief', `chore|${'x'.repeat(200)}`, '^(a+)+$', '^((x|y*)z){2,}$']) {
      expect(refusal({ pattern, template: 'chore: {summary}' })).toContain('commits.pattern')
    }
    expect(refusal({ pattern: '^(feat|chore)(\\([a-z-]+\\))?!?: .+$', template: 'chore: {summary}' })).toBe('')
  })

  it('refuses a template without `{summary}` or with two, naming the key', () => {
    expect(refusal({ pattern: '.', template: 'chore: x' })).toContain('commits.template')
    expect(refusal({ pattern: '.', template: '{summary} {summary}' })).toContain('commits.template')
  })

  it('refuses a pair whose filled line does not match, naming the key', () => {
    expect(refusal({ pattern: '^feat: ', template: 'chore: {summary}' })).toContain('commits.pattern')
  })

  it("refuses a template that makes a line of Vinaya's longer than 72 characters, naming the key", () => {
    const message = refusal({ pattern: '.', template: 'chore(controller-generated-outputs): {summary}' })
    expect(message).toContain('commits.template')
    expect(message).toContain('72')
  })
})

describe('the general loading of the configuration and a personal file', () => {
  it('reads the same with and without one', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'general-loading-')))
    const before = process.cwd()
    const own = { dispatch: { agent: 'codex' }, batch: { maxCapacity: 9 }, planning: { reviewRoundLimit: 7 } }
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo })
      writeFileSync(
        join(repo, 'vinaya.config.json'),
        JSON.stringify({ dispatch: { agent: 'claude' }, batch: { maxCapacity: 2 } })
      )
      process.chdir(repo)
      const without = [loadConfigCheckedStatic('repo-local'), readRepoCiSetup(repo)]
      writeFileSync(join(repo, 'vinaya.config.local.json'), JSON.stringify(own))
      expect([loadConfigCheckedStatic('repo-local'), readRepoCiSetup(repo)]).toEqual(without)
      expect(without[0]).toMatchObject({ config: { dispatch: { agent: 'claude' }, batch: { maxCapacity: 2 } } })
    } finally {
      process.chdir(before)
      rmSync(repo, { recursive: true, force: true })
    }
  })
})
