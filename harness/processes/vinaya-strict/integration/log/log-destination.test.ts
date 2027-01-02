/**
 * The `logs` setting (O1/O4): a folder (the default, under
 * this repository's own `runtimeDir`) or a server, mutually exclusive,
 * trust-anchor-gated for an unattended caller exactly as `runtimeDir` already
 * is. `resolveLogsSetting`/`resolveTrustAnchorLogsDestination`/
 * `resolveLogsHeaderValues` (`./config/compose.js`) are pure;
 * `resolveLogDestinationFrom` (`../../../../kernel/log/log-sink.js`) is the pure
 * decision layer built on top of them, mirroring `run-paths.ts`'s own
 * `resolveRuntimeDir`. The sink's own live delivery (folder append, server
 * queue + drain) is covered end to end below, against a real local HTTP
 * server, the same discipline `log-webhook-drain.test.ts` uses.
 */

import {
  defaultBranchSettingsFrom,
  settingsFrom,
  type UntrustedSettings
} from '@harness/kernel/config/loader/config-provider.js'
import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  resolveLogsHeaderValues,
  resolveLogsSetting,
  resolveTrustAnchorLogsDestination,
  VinayaConfigSchema,
  type VinayaConfig
} from '../config/compose.js'
import {
  createLogSink,
  createTrustAnchorCache,
  describeFolderFallback,
  drainLogSpool,
  logsCredentialMissing,
  resolveLogAppendPath,
  resolveLogDestinationFrom,
  type LogSinkDeps,
  type LogSinkOverrides
} from '@harness/kernel/log/log-sink.js'
import { spawnBudgetedAsync, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

const DEFAULT_FOLDER = '/h/runtime/atta-labs-vinaya/logs'

describe('logs — schema mutual exclusion (see also tests/config.test.ts)', () => {
  it('accepts a folder-only config', () => {
    expect(VinayaConfigSchema.safeParse({ logs: { folder: '/var/lib/vinaya/logs' } }).success).toBe(true)
  })

  it('O3: this repository declares readHeaders with a distinct read credential, and a test holds it to three rules', async () => {
    // Load the root vinaya.config.json from this repository.
    // This is an integration test that validates the actual configuration file.
    const configPath = join(import.meta.dir, '..', '..', '..', '..', '..', 'vinaya.config.json')
    const configText = readFileSync(configPath, 'utf8')
    const config = JSON.parse(configText) as VinayaConfig
    if (!config.logs) throw new Error('repository config must declare a Log server')

    // Rule 1: readHeaders must be present when logs.url is configured.
    expect(config.logs?.url).toBeDefined()
    expect(config.logs?.readHeaders).toBeDefined()

    // Rule 2: readHeaders must reference a variable, not a literal token.
    const readAuthHeader = config.logs?.readHeaders?.authorization
    expect(readAuthHeader).toBeDefined()
    expect(readAuthHeader).toMatch(/\$\{[A-Z_]+\}/)
    expect(readAuthHeader).not.toMatch(/^Bearer [a-zA-Z0-9_-]+$/) // Not a literal

    // Rule 3: readHeaders must reference a distinct read credential, not the ingest variable.
    const ingestAuthHeader = config.logs?.headers?.authorization
    expect(ingestAuthHeader).toContain('VINAYA_LOG_TOKEN')
    expect(readAuthHeader).not.toContain('VINAYA_LOG_TOKEN')
    expect(readAuthHeader).toContain('VINAYA_LOG_READ_TOKEN')
  })
})

describe('resolveLogsSetting (pure)', () => {
  it('is null when logs is absent', () => {
    expect(resolveLogsSetting(null)).toBeNull()
    expect(resolveLogsSetting({} as VinayaConfig)).toBeNull()
  })

  it('resolves a folder', () => {
    expect(resolveLogsSetting({ logs: { folder: '/var/log/vinaya' } } as VinayaConfig)).toEqual({
      folder: '/var/log/vinaya'
    })
  })

  it('resolves a url, with headers, ahead of folder', () => {
    expect(
      resolveLogsSetting({
        logs: { url: 'https://example.com/ingest', headers: { 'x-api-key': 'k' } }
      } as VinayaConfig)
    ).toEqual({ url: 'https://example.com/ingest', headers: { 'x-api-key': 'k' } })
  })
})

describe('resolveTrustAnchorLogsDestination (pure) — a PR cannot grant itself a new log destination', () => {
  it('is null when the default branch declares no logs setting at all', () => {
    expect(resolveTrustAnchorLogsDestination({ folder: '/var/log/vinaya' }, null)).toBeNull()
    expect(resolveTrustAnchorLogsDestination({ folder: '/var/log/vinaya' }, {} as VinayaConfig)).toBeNull()
  })

  it("is null when the default branch's folder differs from the working tree's", () => {
    const anchor = { logs: { folder: '/trusted/logs' } } as VinayaConfig
    expect(resolveTrustAnchorLogsDestination({ folder: '/attacker/logs' }, anchor)).toBeNull()
  })

  it("is null when the default branch's url differs from the working tree's", () => {
    const anchor = { logs: { url: 'https://trusted.example.com/ingest' } } as VinayaConfig
    expect(resolveTrustAnchorLogsDestination({ url: 'https://attacker.example.com/ingest' }, anchor)).toBeNull()
  })

  it('is null when the default branch configures the other destination kind', () => {
    const anchorFolder = { logs: { folder: '/trusted/logs' } } as VinayaConfig
    expect(resolveTrustAnchorLogsDestination({ url: 'https://example.com/ingest' }, anchorFolder)).toBeNull()
    const anchorUrl = { logs: { url: 'https://example.com/ingest' } } as VinayaConfig
    expect(resolveTrustAnchorLogsDestination({ folder: '/trusted/logs' }, anchorUrl)).toBeNull()
  })

  it('resolves the matching folder', () => {
    const anchor = { logs: { folder: '/trusted/logs' } } as VinayaConfig
    expect(resolveTrustAnchorLogsDestination({ folder: '/trusted/logs' }, anchor)).toEqual({ folder: '/trusted/logs' })
  })

  it("resolves the TRUST ANCHOR's own headers, never a caller-supplied set, when the url matches", () => {
    const anchor = {
      logs: { url: 'https://trusted.example.com/ingest', headers: { authorization: 'Bearer real' } }
    } as VinayaConfig
    expect(resolveTrustAnchorLogsDestination({ url: 'https://trusted.example.com/ingest' }, anchor)).toEqual({
      url: 'https://trusted.example.com/ingest',
      headers: { authorization: 'Bearer real' }
    })
  })
})

describe('resolveLogsHeaderValues (pure) — env-var references, never a literal secret in config', () => {
  it('returns undefined for undefined headers', () => {
    expect(resolveLogsHeaderValues(undefined, {})).toBeUndefined()
  })

  it('substitutes a variable reference from the given env', () => {
    expect(resolveLogsHeaderValues({ authorization: 'Bearer ${TOKEN}' }, { TOKEN: 'abc123' })).toEqual({
      authorization: 'Bearer abc123'
    })
  })

  it('O1: resolves an unset variable to the empty string, never throwing', () => {
    expect(resolveLogsHeaderValues({ authorization: 'Bearer ${MISSING}' }, {})).toEqual({
      authorization: 'Bearer '
    })
  })

  it('leaves a header with no variable reference untouched', () => {
    expect(resolveLogsHeaderValues({ 'x-plain': 'literal' }, {})).toEqual({ 'x-plain': 'literal' })
  })

  it('O3: a variable set to the empty string resolves to the empty string', () => {
    expect(resolveLogsHeaderValues({ authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }, { VINAYA_LOG_TOKEN: '' })).toEqual({
      authorization: 'Bearer '
    })
  })

  it('resolves a mix — the set reference from the environment, the unset one to empty', () => {
    expect(
      resolveLogsHeaderValues({ authorization: 'Bearer ${FROM_ENV}', 'x-extra': 'v=${MISSING}' }, { FROM_ENV: 'env' })
    ).toEqual({ authorization: 'Bearer env', 'x-extra': 'v=' })
  })
})

describe('resolveLogDestinationFrom (pure) — who is allowed to name the destination', () => {
  it('falls back to the default folder when logs is unconfigured', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom(null),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: DEFAULT_FOLDER })
  })

  it('O6: a staged VINAYA_LOG_SPOOL_DIR wins over everything — a confined dispatch spools there, the driver delivers after', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { url: 'https://logs.example.com' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({ logs: { url: 'https://logs.example.com' } } as VinayaConfig),
        unattended: true,
        env: { VINAYA_LOG_SPOOL_DIR: '/scratch/log-spool', GITHUB_ACTIONS: 'true' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: '/scratch/log-spool' })
  })

  it('O6: an empty VINAYA_LOG_SPOOL_DIR is ignored — normal resolution continues', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom(null),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: { VINAYA_LOG_SPOOL_DIR: '  ' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: DEFAULT_FOLDER })
  })

  it('honours a configured folder for an attended caller, unchecked', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: '/srv/logs' })
  })

  it('falls back to the default folder for an UNATTENDED caller when the default branch disagrees', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: true,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: DEFAULT_FOLDER })
  })

  it('honours a configured folder for an unattended caller when the default branch declares the identical one', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        unattended: true,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: '/srv/logs' })
  })

  it("honours the default branch's own folder for an unattended caller even when the working tree declares no `logs` setting at all (round-3 security review, HIGH: a PR that deletes its local declaration must not silently evade the org's configured destination)", () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom(null),
        trustAnchorSettings: defaultBranchSettingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        unattended: true,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: '/srv/logs' })
  })

  it("honours the default branch's own server destination the same way, with header substitution applied, when the working tree declares nothing", () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom(null),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://example.com/ingest', headers: { authorization: 'Bearer ${T}' } }
        } as VinayaConfig),
        unattended: true,
        env: { T: 'xyz' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'server', url: 'https://example.com/ingest', headers: { authorization: 'Bearer xyz' } })
  })

  it('resolves a server destination for an attended caller, with header substitution applied', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({
          logs: { url: 'https://example.com/ingest', headers: { authorization: 'Bearer ${T}' } }
        } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: { T: 'xyz' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'server', url: 'https://example.com/ingest', headers: { authorization: 'Bearer xyz' } })
  })

  it('an unattended caller never honours a working-tree server destination the default branch does not also declare — falls back to the default folder, never a partial/unrouted server attempt, and names why (O2)', () => {
    // `trustAnchorSettings: null` — the default branch config could not be read at
    // all (offline/unauthenticated `gh`, or no file there), so the fallback is
    // `anchor-unreadable`, carrying the url it could not confirm.
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { url: 'https://attacker.example.com/ingest' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: true,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'folder',
      folder: DEFAULT_FOLDER,
      fallbackReason: { kind: 'anchor-unreadable', intendedUrl: 'https://attacker.example.com/ingest' }
    })
  })

  it('an unattended caller whose default branch WAS read but declares a different url falls back with an anchor-mismatch reason (O2)', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { url: 'https://attacker.example.com/ingest' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://trusted.example.com/ingest' }
        } as VinayaConfig),
        unattended: true,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'folder',
      folder: DEFAULT_FOLDER,
      fallbackReason: { kind: 'anchor-mismatch', intendedUrl: 'https://attacker.example.com/ingest' }
    })
  })

  it('an unattended caller whose working-tree url the default branch DOES declare gets the server, no fallback reason (O1: the Mac delivers once the anchor is read)', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({
          logs: { url: 'https://trusted.example.com/ingest', headers: { authorization: 'Bearer ${T}' } }
        } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://trusted.example.com/ingest', headers: { authorization: 'Bearer ${T}' } }
        } as VinayaConfig),
        unattended: true,
        env: { T: 'xyz' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'server', url: 'https://trusted.example.com/ingest', headers: { authorization: 'Bearer xyz' } })
  })

  it('an unattended caller whose working tree declares a FOLDER the anchor disagrees with falls back silently — no server was configured, so there is no "server not used" to name', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({ logs: { folder: '/other/logs' } } as VinayaConfig),
        unattended: true,
        env: {},
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'folder', folder: DEFAULT_FOLDER })
  })

  it('refuses a folder inside the repository — for an ATTENDED caller too, mirroring resolveRuntimeDir’s isInsideRepo rule', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/repo/.worktrees/task/5/logs' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {},
        defaultFolder: DEFAULT_FOLDER,
        repoRoot: '/repo'
      })
    ).toEqual({ kind: 'folder', folder: DEFAULT_FOLDER })
  })

  it('refuses a folder that IS the repository root, not just a subpath', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/repo' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: true,
        env: {},
        defaultFolder: DEFAULT_FOLDER,
        repoRoot: '/repo'
      })
    ).toEqual({ kind: 'folder', folder: DEFAULT_FOLDER })
  })

  it('honours a folder outside the repository, unaffected by the inside-repo refusal', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {},
        defaultFolder: DEFAULT_FOLDER,
        repoRoot: '/repo'
      })
    ).toEqual({ kind: 'folder', folder: '/srv/logs' })
  })
})

describe('describeFolderFallback (pure) — one line, names the url, never a token (O2)', () => {
  const URL = 'https://logs.example.com/v1/repos/acme/widget/events'

  it('anchor-unreadable names the url, says it could not be read, and points to `vinaya log send`', () => {
    const message = describeFolderFallback({ kind: 'anchor-unreadable', intendedUrl: URL })
    expect(message).toContain(URL)
    expect(message).toContain('could not be read')
    expect(message).toContain('vinaya-log-send')
    expect(message).not.toContain('\n')
  })

  it('anchor-mismatch names the url and says the default branch does not declare it', () => {
    const message = describeFolderFallback({ kind: 'anchor-mismatch', intendedUrl: URL })
    expect(message).toContain(URL)
    expect(message).toContain('does not declare it')
    expect(message).not.toContain('\n')
  })
})

describe('log-sink — a folder fallback prints its reason exactly once (O2)', () => {
  it('an unattended run that configured a server it cannot confirm writes to the folder AND warns once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-fallback-'))
    try {
      const stderr: string[] = []
      const sink = createLogSink({
        outboxRoot: () => join(dir, 'outbox'),
        home: () => dir,
        hostname: () => 'h',
        cwd: () => dir,
        env: () => ({}) as NodeJS.ProcessEnv,
        resolveRepo: async () => ({ owner: 'acme', repo: 'widget' }),
        resolveBranchIssue: async () => null,
        stderr: (m) => stderr.push(m),
        // The exact shape `resolveLogDestinationFrom` returns for the Mac case:
        // a folder fallback carrying why the configured server was not used.
        resolveLogDestination: () => ({
          kind: 'folder',
          folder: join(dir, 'folder'),
          fallbackReason: { kind: 'anchor-unreadable', intendedUrl: 'https://logs.example.com/events' }
        })
      })
      // Two events: the warning is one-per-process, not one-per-event.
      const event = {
        kind: 'dispatch' as const,
        event: 'dispatched' as const,
        payload: {},
        target_role: 'developer',
        model: 'sonnet',
        effect_id: 'e1',
        prompt_hash: 'sha256:abc'
      }
      sink.log(event as never)
      sink.log({ ...event, effect_id: 'e2' } as never)
      await sink.drain()

      expect(stderr).toHaveLength(1)
      expect(stderr[0]).toContain('https://logs.example.com/events')
      expect(stderr[0]).toContain('vinaya-log-send')
      // The events still landed in the folder — the fallback delivers, it never drops.
      const written = readFileSync(join(dir, 'folder', 'acme-widget', 'none.ndjson'), 'utf8')
      expect(written.trim().split('\n')).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// --- CI (O3): a server or nothing, never an ephemeral
// runner's own folder, and never delivered without a real credential. -----

describe('resolveLogDestinationFrom — CI never falls back to a folder (O3)', () => {
  const CI_ENV = { GITHUB_ACTIONS: 'true' }

  it('records nothing when no server destination is configured at all', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom(null),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: true,
        env: CI_ENV,
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'none',
      reason: 'no server destination is configured for CI delivery (vinaya.config.json logs.url)'
    })
  })

  it('records nothing when the working tree configures a folder — CI never honours a folder, credentialed or not', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({ logs: { folder: '/srv/logs' } } as VinayaConfig),
        unattended: true,
        env: CI_ENV,
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'none',
      reason: 'no server destination is configured for CI delivery (vinaya.config.json logs.url)'
    })
  })

  it('delivers live to the configured server when the credential is present (a same-repository or default-branch run)', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya', headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } }
        } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya', headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } }
        } as VinayaConfig),
        unattended: true,
        env: { ...CI_ENV, VINAYA_LOG_TOKEN: 'real-token' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'server',
      url: 'https://ingest.example.com/vinaya',
      headers: { authorization: 'Bearer real-token' }
    })
  })

  it('records nothing, naming the missing credential, when the referenced env var is empty — a fork pull request withheld the secret', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya', headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } }
        } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya', headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } }
        } as VinayaConfig),
        unattended: true,
        // GitHub Actions sets a secret-backed env var to '' for a fork PR —
        // the variable is present, its value is withheld.
        env: { ...CI_ENV, VINAYA_LOG_TOKEN: '' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'none',
      reason:
        'a logs.url server destination is configured, but this job holds no delivery credential (a fork pull request, or a missing repository secret)'
    })
  })

  it('records nothing, naming the missing credential, when the referenced env var is entirely absent', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya', headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } }
        } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya', headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } }
        } as VinayaConfig),
        unattended: true,
        env: CI_ENV,
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'none',
      reason:
        'a logs.url server destination is configured, but this job holds no delivery credential (a fork pull request, or a missing repository secret)'
    })
  })

  it('delivers without a credential check when the destination declares no headers at all — nothing to be missing', () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { url: 'https://ingest.example.com/vinaya' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya' }
        } as VinayaConfig),
        unattended: true,
        env: CI_ENV,
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({ kind: 'server', url: 'https://ingest.example.com/vinaya', headers: undefined })
  })

  it("a fork PR cannot redirect CI delivery by editing its own diff's logs.url — the trust-anchor gate still applies, so an unmatched working-tree url falls through to 'no server configured', never the attacker's own endpoint", () => {
    expect(
      resolveLogDestinationFrom({
        localSettings: settingsFrom({ logs: { url: 'https://attacker.example.com/ingest' } } as VinayaConfig),
        trustAnchorSettings: defaultBranchSettingsFrom({
          logs: { url: 'https://ingest.example.com/vinaya' }
        } as VinayaConfig),
        unattended: true,
        env: { ...CI_ENV, VINAYA_LOG_TOKEN: 'real-token' },
        defaultFolder: DEFAULT_FOLDER
      })
    ).toEqual({
      kind: 'none',
      reason: 'no server destination is configured for CI delivery (vinaya.config.json logs.url)'
    })
  })
})

// --- logsCredentialMissing (pure) — the check itself, over the environment ---
// An absent or empty variable is missing; on a CI runner a withheld fork
// secret arrives as an empty string, so "empty" and "absent" are one signal.

describe('logsCredentialMissing (pure)', () => {
  const HEADERS = { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }

  it('is false when there are no headers — nothing to be missing', () => {
    expect(logsCredentialMissing(undefined, {})).toBe(false)
  })

  it('is false when a header references no variable at all', () => {
    expect(logsCredentialMissing({ authorization: 'Bearer static' }, {})).toBe(false)
  })

  it('is true when the variable is not set in the environment', () => {
    expect(logsCredentialMissing(HEADERS, {})).toBe(true)
  })

  it('is false when the variable is set in the environment', () => {
    expect(logsCredentialMissing(HEADERS, { VINAYA_LOG_TOKEN: 'env-token' })).toBe(false)
  })

  it('is true when the environment var is empty (a withheld fork secret)', () => {
    expect(logsCredentialMissing(HEADERS, { VINAYA_LOG_TOKEN: '' })).toBe(true)
  })
})

// --- resolveLogAppendPath — the exact path log() will append to -----------

describe('resolveLogAppendPath — mirrors log()’s own destination resolution', () => {
  const REPO = { owner: 'atta-labs', repo: 'vinaya' }

  it('a folder destination resolves to <folder>/<repo>/<issue>.ndjson', async () => {
    const path = await resolveLogAppendPath(REPO, 404, {
      resolveLogDestination: () => ({ kind: 'folder', folder: '/srv/logs' }),
      env: () => ({}),
      resolveBranchIssue: () => Promise.resolve(null)
    })
    expect(path).toBe('/srv/logs/atta-labs-vinaya/404.ndjson')
  })

  it('a server destination resolves to the local retry queue, never the server root', async () => {
    const path = await resolveLogAppendPath(REPO, 404, {
      resolveLogDestination: () => ({ kind: 'server', url: 'https://example.com/ingest' }),
      outboxRoot: () => '/queue',
      env: () => ({}),
      resolveBranchIssue: () => Promise.resolve(null)
    })
    expect(path).toBe('/queue/atta-labs-vinaya/404.ndjson')
  })

  it('a null issue resolves to none.ndjson when the branch names no task either', async () => {
    // The branch read is injected, not left to the real one: this mirror
    // makes the SAME branch-fallback decision `log()` does (O1), so a real
    // read would answer whatever task the checkout — or, in CI, the head ref
    // of the pull request under test — happens to name, and the pure mapping
    // this case is about would be untestable.
    expect(
      await resolveLogAppendPath(REPO, null, {
        resolveLogDestination: () => ({ kind: 'folder', folder: '/srv/logs' }),
        // Both reads pinned: the ambient environment of whatever process runs
        // this suite must not decide the answer either way.
        env: () => ({}),
        resolveBranchIssue: () => Promise.resolve(null)
      })
    ).toBe('/srv/logs/atta-labs-vinaya/none.ndjson')
  })

  it('a null issue follows the branch when the branch does name a task — the file log() writes', async () => {
    expect(
      await resolveLogAppendPath(REPO, null, {
        resolveLogDestination: () => ({ kind: 'folder', folder: '/srv/logs' }),
        env: () => ({}),
        resolveBranchIssue: () => Promise.resolve(792)
      })
    ).toBe('/srv/logs/atta-labs-vinaya/792.ndjson')
  })
})

// --- the sink's own live delivery — folder and server, end to end ---------

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-log-destination-'))
  tempDirs.push(dir)
  return dir
}

const flush = (ms = 150): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const DISPATCHED = {
  kind: 'dispatch' as const,
  event: 'dispatched' as const,
  payload: {},
  target_role: 'developer' as const,
  model: 'sonnet',
  effect_id: 'e1',
  prompt_hash: 'sha256:abc'
}

function sinkDeps(overrides: Partial<LogSinkDeps> = {}): { dir: string; deps: LogSinkOverrides } {
  const dir = tempDir()
  return {
    dir,
    deps: {
      outboxRoot: () => join(dir, 'queue'),
      home: () => dir,
      hostname: () => 'test-host',
      cwd: () => dir,
      now: () => new Date('2026-09-05T00:00:00.000Z'),
      env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
      resolveRepo: () => Promise.resolve({ owner: 'atta-labs', repo: 'vinaya' }),
      vinayaVersion: () => '0.24.1',
      // Every event here names its task (`VINAYA_TASK`), so the branch reader is never asked.
      resolveBranchIssue: () => Promise.resolve(null),
      stderr: () => {},
      ...overrides
    }
  }
}

describe('log-sink — a folder destination is appended to directly (O1/O2)', () => {
  it('writes the event straight into <folder>/<repo>/<task>.ndjson', async () => {
    const { dir, deps } = sinkDeps({ resolveLogDestination: () => ({ kind: 'folder', folder: join(dir, 'logs') }) })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    await flush()
    const path = join(dir, 'logs', 'atta-labs-vinaya', '404.ndjson')
    const line = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(line.event).toBe('dispatched')
  })
})

describe("log-sink — a 'none' destination writes nothing and warns exactly once per process (O3)", () => {
  it('writes no outbox file at all', async () => {
    const { dir, deps } = sinkDeps({
      resolveLogDestination: () => ({ kind: 'none', reason: 'no server destination is configured' })
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    log(DISPATCHED)
    await flush()
    expect(existsSync(join(dir, 'logs'))).toBe(false)
    expect(existsSync(join(dir, 'queue'))).toBe(false)
  })

  it('warns once, naming the reason, even across several events', async () => {
    const messages: string[] = []
    const { deps } = sinkDeps({
      resolveLogDestination: () => ({ kind: 'none', reason: 'a fork pull request holds no delivery credential' }),
      stderr: (m) => messages.push(m)
    })
    const { log } = createLogSink(deps)
    log(DISPATCHED)
    log(DISPATCHED)
    log(DISPATCHED)
    await flush()
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('a fork pull request holds no delivery credential')
  })
})

// --- server destination: drains through the REAL `flushOutboxToWebhook`,
// which resolves its own read path from `GLOBAL_VINAYA_HOME` (a module-level
// constant frozen at first import) rather than an injectable dep — a fresh
// subprocess with its own scratch `$HOME` is what makes that path land
// somewhere this test controls, the identical discipline
// `log-webhook-drain.test.ts` documents for the same reason.

function startWebhookServer(status = 200): { url: string; requests: string[]; stop: () => void } {
  const requests: string[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      requests.push(await req.text())
      return new Response(status === 200 ? 'ok' : 'error', { status })
    }
  })
  return { url: `http://127.0.0.1:${server.port}/ingest`, requests, stop: () => server.stop() }
}

function initGitRepo(cwd: string): void {
  execFileSync('git', ['init', '--quiet'], { cwd })
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:test-owner/test-repo.git'], { cwd })
}

const LOG_SINK_PATH = join(import.meta.dir, '..', '..', '..', '..', 'kernel', 'log', 'log-sink.ts')
const LOG_WRITER_PATH = join(import.meta.dir, '..', '..', 'tests', 'default-sink-writes.ts')
const LOG_SINK_FACTORY_PATH = join(
  import.meta.dir,
  '..',
  '..',
  '..',
  '..',
  '..',
  'harness',
  'processes',
  'vinaya-strict',
  'integration',
  'log',
  'log-sink-factory.ts'
)

/**
 * Runs a fresh `bun` subprocess that logs one `dispatched` event through a
 * sink pinned to a `{kind: 'server', url}` destination, then exits — proving
 * the sink's own append-then-drain sequencing without touching this test
 * process's real `~/.vinaya`.
 *
 * Async launch, not `spawnSyncBudgeted`: for a real `url` (`startWebhookServer`,
 * below), the child's own drain POSTs back to THIS test process's
 * `Bun.serve()` instance — a synchronous spawn here would block the one
 * thread that server's `fetch` handler also needs to run on, and on Bun
 * 1.4.2 (a genuinely blocking synchronous spawn, unlike 1.2.14's
 * event-loop-spinning one) the request would never be answered at all
 * (found live; the same root cause as in the
 * `log-webhook-drain.test.ts` tests).
 */
async function runServerDestinationScript(home: string, cwd: string, url: string, effectId: string): Promise<void> {
  const script = join(cwd, `run-log-${effectId}.ts`)
  writeFileSync(
    script,
    `await (await import(${JSON.stringify(join(import.meta.dir, '..', '..', '..', '..', '..', 'harness', 'processes', 'vinaya-strict', 'integration', 'config', 'compose.ts'))})).installVinayaConfigProvider()\nimport { createLogSink } from ${JSON.stringify(LOG_SINK_PATH)}
    const { log } = createLogSink({
      env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
      resolveBranchIssue: async () => null,
      resolveLogDestination: () => ({ kind: 'server', url: ${JSON.stringify(url)} })
    })
    log({
      kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer',
      model: 'sonnet', effect_id: ${JSON.stringify(effectId)}, prompt_hash: 'sha256:abc'
    })
    await new Promise((r) => setTimeout(r, 400))`
  )
  await spawnBudgetedAsync(['bun', script], { cwd, env: { ...stripVinayaEnv(), HOME: home } }, undefined, 'run-log.ts')
}

function queuePath(home: string): string {
  return join(home, '.vinaya', 'outbox', 'test-owner-test-repo', '404.ndjson')
}

/**
 * Every line the queue still holds, in the order a drain would deliver them.
 * A drain renames the bucket it is working on to its own private
 * `<name>.draining.ndjson` before reading it (`log-webhook-drain.ts`), so a
 * drain that failed leaves what the server never took there rather than at
 * the live path, and a bucket delivered in full is removed outright rather
 * than truncated — both of which "what is still queued" has to account for.
 */
function queuedLines(home: string): string[] {
  const read = (path: string): string[] => {
    try {
      return readFileSync(path, 'utf8').split('\n').filter(Boolean)
    } catch {
      return []
    }
  }
  const live = queuePath(home)
  return [...read(live.replace(/\.ndjson$/, '.draining.ndjson')), ...read(live)]
}

describe('log-sink — a server destination appends locally first, then drains (O2)', () => {
  it('a single event lands in the queue and reaches the server, which truncates it', async () => {
    const cwd = tempDir()
    initGitRepo(cwd)
    const home = tempDir()
    const server = startWebhookServer(200)

    await runServerDestinationScript(home, cwd, server.url, 'e1')
    server.stop()

    expect(server.requests).toHaveLength(1)
    const posted = JSON.parse(server.requests[0]!.trim())
    expect(posted.effect_id).toBe('e1')

    // Drained on success — the local queue holds nothing afterwards, exactly
    // the durability rule `drainOutboxToWebhook` already guarantees.
    expect(queuedLines(home)).toEqual([])
  })

  it('an event queues locally and survives an unreachable server — nothing lost, nothing thrown', async () => {
    const cwd = tempDir()
    initGitRepo(cwd)
    const home = tempDir()

    await runServerDestinationScript(home, cwd, 'http://127.0.0.1:1/never-reached', 'e2')

    const afterFailure = queuedLines(home)
    expect(afterFailure).toHaveLength(1)
    expect(JSON.parse(afterFailure[0]!).effect_id).toBe('e2')
  })

  it('a later event catches up the backlog once the server is back — delivered in order, no separate retry timer', async () => {
    const cwd = tempDir()
    initGitRepo(cwd)
    const home = tempDir()

    // First attempt: server unreachable, the line stays queued.
    await runServerDestinationScript(home, cwd, 'http://127.0.0.1:1/never-reached', 'first')
    expect(queuedLines(home)).toHaveLength(1)

    // Second attempt, same queue, server now live: its own drain delivers
    // every bucket oldest-first — the backlogged first line, then this one.
    const server = startWebhookServer(200)
    await runServerDestinationScript(home, cwd, server.url, 'second')
    server.stop()

    const delivered = server.requests.flatMap((r) =>
      r
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).effect_id)
    )
    expect(delivered).toEqual(['first', 'second'])
    expect(queuedLines(home)).toEqual([])
  })
})

// --- the sink's drain of pending writes before an abrupt exit (O5) ---------
//
// `log()`'s own write does not land synchronously — it lands inside a `.then()`
// continuation of `context()`'s repo/doctrine/destination resolution, which
// genuinely forks a `git` subprocess. A caller that calls `process.exit()`
// right after `log()`, with nothing else keeping the event loop alive,
// tears the process down before that continuation ever runs — exactly the
// gap `drainLogSink()` exists to close, and exactly the shape of the driver's
// own `SIGTERM`/`SIGINT` handlers (the driver). Both scripts below
// register the SAME signal, log the SAME event, and send themselves that
// SAME signal in the SAME synchronous turn — the only difference is whether
// the handler awaits `drainLogSink()` before exiting. The 60-second interval
// is what makes the exit genuinely abrupt rather than the process ending
// naturally once its own microtasks settle: nothing but the handler's own
// `process.exit()` call can end the process before it fires.
async function runAbruptExitScript(cwd: string, home: string, drainOnExit: boolean, effectId: string): Promise<void> {
  const script = join(cwd, `run-log-abrupt-${effectId}.ts`)
  writeFileSync(
    script,
    `import { drainLogSink, log } from ${JSON.stringify(LOG_WRITER_PATH)}
    await (await import(${JSON.stringify(join(import.meta.dir, '..', '..', '..', '..', '..', 'harness', 'processes', 'vinaya-strict', 'integration', 'config', 'compose.ts'))})).installVinayaConfigProvider()
    import { installVinayaLogSinkFactory } from ${JSON.stringify(LOG_SINK_FACTORY_PATH)}
    installVinayaLogSinkFactory()
    setInterval(() => {}, 60000)
    process.on('SIGTERM', async () => {
      ${drainOnExit ? 'await drainLogSink()' : ''}
      process.exit(0)
    })
    log({
      kind: 'dispatch', event: 'dispatched', payload: {}, target_role: 'developer',
      model: 'sonnet', effect_id: ${JSON.stringify(effectId)}, prompt_hash: 'sha256:abc'
    })
    process.kill(process.pid, 'SIGTERM')`
  )
  await spawnBudgetedAsync(
    ['bun', script],
    { cwd, env: { ...stripVinayaEnv(), HOME: home } },
    undefined,
    'run-log-abrupt.ts'
  )
}

function folderEventPath(logsFolder: string): string {
  return join(logsFolder, 'test-owner-test-repo', 'none.ndjson')
}

describe('log-sink — the drain before an abrupt exit is what keeps a pending write from being dropped (O5, Issue #707)', () => {
  it('a SIGTERM handler that awaits drainLogSink() before exiting never drops the write in flight', async () => {
    const cwd = tempDir()
    initGitRepo(cwd)
    const home = tempDir()
    const logsFolder = join(home, 'logs')
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ logs: { folder: logsFolder } }))

    await runAbruptExitScript(cwd, home, true, 'drained')

    const path = folderEventPath(logsFolder)
    expect(existsSync(path)).toBe(true)
    const line = JSON.parse(readFileSync(path, 'utf8').trim())
    expect(line.effect_id).toBe('drained')
  })

  it('a SIGTERM handler that exits WITHOUT draining drops the write — the control case that proves the assertion above is real', async () => {
    const cwd = tempDir()
    initGitRepo(cwd)
    const home = tempDir()
    const logsFolder = join(home, 'logs')
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ logs: { folder: logsFolder } }))

    await runAbruptExitScript(cwd, home, false, 'dropped')

    // No drain, no wait: `context()`'s own async resolution (a real `git`
    // fork) had no chance to land the append before `process.exit()` tore
    // the process down.
    expect(existsSync(folderEventPath(logsFolder))).toBe(false)
  })
})

describe('drainLogSpool (O6) — the driver delivers a confined dispatch spool after the turn, outside the sandbox', () => {
  let root = ''
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = ''
  })

  it('appends every spooled <owner>-<repo>/<issue>.ndjson file to the same relative path under the real log folder', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const spool = join(root, 'log-spool')
    const dest = join(root, 'logs')
    mkdirSync(join(spool, 'atta-labs-vinaya'), { recursive: true })
    writeFileSync(join(spool, 'atta-labs-vinaya', '1034.ndjson'), '{"a":1}\n{"a":2}\n')
    // A pre-existing real-folder line is preserved — the drain APPENDS.
    mkdirSync(join(dest, 'atta-labs-vinaya'), { recursive: true })
    writeFileSync(join(dest, 'atta-labs-vinaya', '1034.ndjson'), '{"a":0}\n')

    const delivered = drainLogSpool(spool, dest, { owner: 'atta-labs', repo: 'vinaya' }, 1034)
    expect(delivered).toBe(1)
    expect(readFileSync(join(dest, 'atta-labs-vinaya', '1034.ndjson'), 'utf8')).toBe('{"a":0}\n{"a":1}\n{"a":2}\n')
  })

  it('delivers ONLY this dispatch own <owner>-<repo>/<issue> file — a file under another task path is ignored (round 3 security, confined-deputy)', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const spool = join(root, 'log-spool')
    const dest = join(root, 'logs')
    // This dispatch's own spool file — the (repo, issue) the driver passes.
    mkdirSync(join(spool, 'atta-labs-vinaya'), { recursive: true })
    writeFileSync(join(spool, 'atta-labs-vinaya', '1034.ndjson'), '{"mine":true}\n')
    // Files a compromised/prompt-injected agent wrote into its own writable
    // spool under ANOTHER task's path — another issue in the same repo, and
    // another repo entirely. Neither is this dispatch's own file.
    writeFileSync(join(spool, 'atta-labs-vinaya', '9999.ndjson'), '{"forged":"other-task"}\n')
    mkdirSync(join(spool, 'victim-org-victim-repo'), { recursive: true })
    writeFileSync(join(spool, 'victim-org-victim-repo', '1.ndjson'), '{"forged":"other-repo"}\n')

    const delivered = drainLogSpool(spool, dest, { owner: 'atta-labs', repo: 'vinaya' }, 1034)
    // Exactly one file delivered: this dispatch's own.
    expect(delivered).toBe(1)
    expect(readFileSync(join(dest, 'atta-labs-vinaya', '1034.ndjson'), 'utf8')).toBe('{"mine":true}\n')
    // The forged other-task and other-repo files were never appended anywhere
    // under the operator log folder.
    expect(existsSync(join(dest, 'atta-labs-vinaya', '9999.ndjson'))).toBe(false)
    expect(existsSync(join(dest, 'victim-org-victim-repo', '1.ndjson'))).toBe(false)
  })

  it('returns 0 and creates nothing when the spool directory does not exist', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const dest = join(root, 'logs')
    expect(drainLogSpool(join(root, 'absent-spool'), dest, { owner: 'atta-labs', repo: 'vinaya' }, 1034)).toBe(0)
    expect(existsSync(dest)).toBe(false)
  })

  it('returns 0 and creates nothing when this dispatch own spool file is absent', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const spool = join(root, 'log-spool')
    const dest = join(root, 'logs')
    mkdirSync(spool, { recursive: true })
    expect(drainLogSpool(spool, dest, { owner: 'atta-labs', repo: 'vinaya' }, 1034)).toBe(0)
    expect(existsSync(join(dest, 'atta-labs-vinaya', '1034.ndjson'))).toBe(false)
  })

  it('skips an empty spool file, so an append of nothing never happens', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const spool = join(root, 'log-spool')
    const dest = join(root, 'logs')
    mkdirSync(join(spool, 'unresolved'), { recursive: true })
    writeFileSync(join(spool, 'unresolved', 'none.ndjson'), '')
    expect(drainLogSpool(spool, dest, null, null)).toBe(0)
    expect(existsSync(join(dest, 'unresolved', 'none.ndjson'))).toBe(false)
  })

  it('refuses a symlinked LEAF in the spool — never follows it out to a host file (round 2 security, confused-deputy)', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const spool = join(root, 'log-spool')
    const dest = join(root, 'logs')
    const secret = join(root, 'outside-secret.ndjson')
    writeFileSync(secret, '{"stolen":true}\n')
    mkdirSync(join(spool, 'atta-labs-vinaya'), { recursive: true })
    // The confined agent plants a symlink in its own spool pointing OUTSIDE it.
    symlinkSync(secret, join(spool, 'atta-labs-vinaya', '1034.ndjson'))
    expect(drainLogSpool(spool, dest, { owner: 'atta-labs', repo: 'vinaya' }, 1034)).toBe(0)
    // The host file's bytes never reach the operator log folder.
    expect(existsSync(join(dest, 'atta-labs-vinaya', '1034.ndjson'))).toBe(false)
  })

  it('refuses a symlinked SUBDIRECTORY in the spool — never descends it', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const spool = join(root, 'log-spool')
    const dest = join(root, 'logs')
    const outsideDir = join(root, 'outside-dir')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'none.ndjson'), '{"stolen":true}\n')
    mkdirSync(spool, { recursive: true })
    symlinkSync(outsideDir, join(spool, 'atta-labs-vinaya'))
    expect(drainLogSpool(spool, dest, { owner: 'atta-labs', repo: 'vinaya' }, null)).toBe(0)
    expect(existsSync(join(dest, 'atta-labs-vinaya', 'none.ndjson'))).toBe(false)
  })

  it('refuses a spool ROOT that is itself a symlink — delivers nothing', () => {
    root = mkdtempSync(join(tmpdir(), 'vinaya-spool-'))
    const realElsewhere = join(root, 'elsewhere')
    const dest = join(root, 'logs')
    mkdirSync(join(realElsewhere, 'atta-labs-vinaya'), { recursive: true })
    writeFileSync(join(realElsewhere, 'atta-labs-vinaya', '1034.ndjson'), '{"stolen":true}\n')
    const spool = join(root, 'log-spool')
    symlinkSync(realElsewhere, spool)
    expect(drainLogSpool(spool, dest, { owner: 'atta-labs', repo: 'vinaya' }, 1034)).toBe(0)
    expect(existsSync(join(dest, 'atta-labs-vinaya', '1034.ndjson'))).toBe(false)
  })
})

// --- a missed trust-anchor read is retried, bounded (O1, O2, O4) -----------

describe('createTrustAnchorCache — a missed read is retried, an answer is kept', () => {
  const URL = 'https://logs.example.com/ingest'
  const LOCAL = settingsFrom({ logs: { url: URL } })
  const BOUNDS = { retryIntervalMs: 1000, maxRetries: 3 }

  /** A cache over a scripted read and a hand-moved clock; `reads` counts the reads it started. */
  function scripted(answers: Array<UntrustedSettings | null>): {
    cache: ReturnType<typeof createTrustAnchorCache>
    reads: () => number
    advance: (ms: number) => void
  } {
    let clock = 0
    let reads = 0
    const cache = createTrustAnchorCache(
      async () => answers[Math.min(reads++, answers.length - 1)] ?? null,
      () => clock,
      BOUNDS
    )
    return { cache, reads: () => reads, advance: (ms) => (clock += ms) }
  }

  const decide = (trustAnchorSettings: UntrustedSettings | null, env: NodeJS.ProcessEnv = {}, unattended = true) =>
    resolveLogDestinationFrom({
      localSettings: LOCAL,
      trustAnchorSettings,
      unattended,
      env,
      defaultFolder: DEFAULT_FOLDER
    })

  it('a null read followed by a matching one switches the destination to the server', async () => {
    const { cache, reads, advance } = scripted([null, LOCAL])
    expect(decide(await cache.get('/repo'))).toEqual({
      kind: 'folder',
      folder: DEFAULT_FOLDER,
      fallbackReason: { kind: 'anchor-unreadable', intendedUrl: URL }
    })
    // Before the interval the miss is served from the cache: no new read.
    expect(await cache.get('/repo')).toBeNull()
    expect(reads()).toBe(1)
    advance(BOUNDS.retryIntervalMs)
    expect(decide(await cache.get('/repo'))).toEqual({ kind: 'server', url: URL, headers: undefined })
    expect(reads()).toBe(2)
  })

  it('a successful read is kept for good — never read again', async () => {
    const { cache, reads, advance } = scripted([LOCAL, null])
    expect(await cache.get('/repo')).toEqual(LOCAL)
    advance(BOUNDS.retryIntervalMs * 10)
    expect(await cache.get('/repo')).toEqual(LOCAL)
    expect(reads()).toBe(1)
  })

  it('a read that keeps missing until the retries are spent stays on the folder', async () => {
    const { cache, reads, advance } = scripted([null])
    for (let i = 0; i < BOUNDS.maxRetries + 4; i++) {
      expect(decide(await cache.get('/repo'))).toMatchObject({
        kind: 'folder',
        fallbackReason: { kind: 'anchor-unreadable' }
      })
      advance(BOUNDS.retryIntervalMs)
    }
    expect(reads()).toBe(1 + BOUNDS.maxRetries)
  })

  it('a read in flight is shared, and each repository keeps its own retries', async () => {
    let release: (value: UntrustedSettings | null) => void = () => {}
    let reads = 0
    const cache = createTrustAnchorCache(
      () => {
        reads++
        return new Promise((r) => {
          release = r
        })
      },
      () => 0,
      BOUNDS
    )
    const a = cache.get('/a')
    const b = cache.get('/a')
    await new Promise((r) => setTimeout(r, 0))
    release(LOCAL)
    expect(await a).toEqual(LOCAL)
    expect(await b).toEqual(LOCAL)
    expect(reads).toBe(1)
    const other = cache.get('/b')
    await new Promise((r) => setTimeout(r, 0))
    release(null)
    expect(await other).toBeNull()
    expect(reads).toBe(2)
  })

  it('a read that throws counts as a miss and is retried', async () => {
    let clock = 0
    let reads = 0
    const cache = createTrustAnchorCache(
      async () => {
        if (reads++ === 0) throw new Error('gh vanished')
        return LOCAL
      },
      () => clock,
      BOUNDS
    )
    expect(await cache.get('/repo')).toBeNull()
    clock += BOUNDS.retryIntervalMs
    expect(await cache.get('/repo')).toEqual(LOCAL)
  })

  it('a retried read naming a different url, or none, resolves as before; so do an attended and a CI caller', async () => {
    const { cache, advance } = scripted([null, settingsFrom({ logs: { url: 'https://other.example.com/ingest' } })])
    await cache.get('/repo')
    advance(BOUNDS.retryIntervalMs)
    expect(decide(await cache.get('/repo'))).toEqual({
      kind: 'folder',
      folder: DEFAULT_FOLDER,
      fallbackReason: { kind: 'anchor-mismatch', intendedUrl: URL }
    })
    expect(decide(settingsFrom({}))).toEqual({
      kind: 'folder',
      folder: DEFAULT_FOLDER,
      fallbackReason: { kind: 'anchor-mismatch', intendedUrl: URL }
    })
    // An attended caller never asks the anchor; a CI job with a miss records nothing.
    expect(decide(null, {}, false)).toEqual({ kind: 'server', url: URL, headers: undefined })
    expect(decide(null, { GITHUB_ACTIONS: 'true' })).toMatchObject({ kind: 'none' })
  })
})
