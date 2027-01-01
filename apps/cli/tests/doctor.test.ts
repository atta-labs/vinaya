import { installVinayaCheckRegistry } from '@harness/workflow/checks/registry'
installVinayaCheckRegistry()
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import type { AgentSandboxProbeDeps, DoctorDeps, Finding } from '../src/commands/doctor.js'
import {
  credentialVarNames,
  diagnoseLocalOverride,
  logDestinationTargetFrom,
  otlpAddressTargetFrom,
  probeLogDestinationServer,
  readLocalFindings,
  readLogServerDigestReal,
  realDeps,
  runDoctor,
  urlForDisplay,
  withoutCredentialValues
} from '../src/commands/doctor.js'
import type { VinayaConfig } from '@harness/workflow/integration/config/compose.js'
import { loadBunCheck } from '@harness/workflow/integration/cli-services.js'
import {
  bunMissingNotice,
  bunTooOldNotice,
  COMMANDS_THAT_NEED_BUN,
  MINIMUM_BUN_VERSION
} from '@harness/workflow/loops/dev-review/run-control/bun-needed.js'
import type { InitDeps } from '../src/commands/init.js'
import { runInit } from '../src/commands/init.js'
import type { UpgradeDeps } from '../src/commands/upgrade.js'
import { runUpgrade } from '../src/commands/upgrade.js'
import {
  customHooksPath,
  readCoreHooksPath,
  resolveHookDir,
  setCoreHooksPath
} from '@harness/kernel/connectors/git/detect.js'
import { DOC_OWNERS_PATH } from '@harness/workflow/tools/doc-owners'
import { LEGACY_PACKAGES_FILE } from '@harness/workflow/tools/legacy-paths'
import {
  CHECKS_WORKFLOW_PATH,
  CLAUDE_POINTER_PATH,
  CONFIG_PATH,
  DOCTRINE_POINTER_PATH,
  DOCTRINE_POINTER_PATHS,
  GEMINI_SETTINGS_PATH,
  RETIRED_DOCTRINE_POINTER_PATH,
  REVIEW_WORKFLOW_PATH
} from '@harness/workflow/integration/artifacts.js'
import { CLAUDE_COMMAND_PATH } from '@harness/workflow/integration/claude-command-emitter.js'
import {
  CLAUDE_SETTINGS_PATH,
  CLAUDE_STOP_HOOK_SCRIPT_PATH,
  CODEX_HOOKS_PATH,
  logHookCommand
} from '@harness/workflow/integration/claude-stop-hook-emitter.js'
import { GEMINI_COMMAND_PATH } from '@harness/workflow/integration/gemini-command-emitter.js'
import type { LabelGateway } from '@harness/kernel/gates/ops.js'
import { freshProjectsRegistry, PROJECTS_REGISTRY_PATH } from '@harness/workflow/artifacts/registry-write.js'
import { claudeSandboxProbeArgs } from '@harness/kernel/adapters/agents/claude-code/sandbox.js'
import {
  type ConfinementPlatformDeps,
  LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV
} from '@harness/kernel/isolation/confinement.js'
import { SANDBOX_PROBE_MARKER } from '@harness/kernel/isolation/sandbox-probe.js'

const bunCheck = await loadBunCheck()

let root: string

function initDeps(overrides: Partial<InitDeps> = {}): InitDeps {
  const labels: LabelGateway = {
    async exists() {
      return false
    },
    async create() {}
  }
  return {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    checkGhAuth: async () => true,
    labelGateway: () => labels,
    hookDirFor: () => '.husky',
    customHooksPath: async () => null,
    setHooksPath: async () => {},
    confirm: async () => true,
    ...overrides
  }
}

function doctorDeps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    ghAuthStatus: async () => ({ authenticated: true, detail: 'Logged in to github.com as tester' }),
    branchProtectionConfigured: async () => null,
    readGitHub: async () => {
      throw new Error('no forge in this fixture')
    },
    hookDirFor: () => '.husky',
    readHooksPath: async () => null,
    nodeVersion: () => 'v99.0.0',
    bunVersion: () => 'test-bun',
    packageVersion: () => '0.1.0-test',
    meteringCapability: () => ({
      capable: false,
      reason: 'no-transcript-resolved',
      detail: 'no --transcript given and no pointer file in this fixture'
    }),
    // Declaring no destination is what keeps every OTHER test in this file
    // off a real folder and off the network — the log-destination check's own
    // cases below each override this with the destination they are about.
    resolveLogDestination: async () => ({
      destination: { kind: 'none', reason: 'this fixture declares no destination' },
      credentialVars: []
    }),
    probeLogServer: async () => ({ kind: 'accepted', status: 200 }),
    // No folder fallback recorded by default; the O3 case below overrides this.
    readLastLogFallback: async () => null,
    ...overrides
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/**
 * Recursive snapshot of the fixture tree: relative path → content. Skips
 * `.git` — a git-backed fixture's object/pack files are binary and huge
 * relative to the fixture itself; nothing under `.git` is a doctor mutation
 * target, so it's outside what this comparison needs to prove.
 */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === '.git') continue
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.set(relative(dir, p), readFileSync(p, 'utf-8'))
    }
  }
  walk(dir)
  return out
}

async function captureStdout(fn: () => Promise<unknown>): Promise<string> {
  const original = process.stdout.write.bind(process.stdout)
  let buf = ''
  process.stdout.write = ((chunk: string) => {
    buf += chunk
    return true
  }) as typeof process.stdout.write
  try {
    await fn()
  } finally {
    process.stdout.write = original
  }
  return buf
}

async function runDoctorJson(overrides: Partial<DoctorDeps> = {}): Promise<{ healthy: boolean; findings: Finding[] }> {
  const original = process.stdout.write.bind(process.stdout)
  let buf = ''
  process.stdout.write = ((chunk: string) => {
    buf += chunk
    return true
  }) as typeof process.stdout.write
  try {
    await runDoctor(['--json'], doctorDeps(overrides))
  } finally {
    process.stdout.write = original
  }
  return JSON.parse(buf).data
}

beforeEach(() => {
  root = join(tmpdir(), `vinaya-doctor-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'README.md'), '# widget\n')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('vinaya doctor — the Bun on the PATH', () => {
  const bunLine = (findings: Finding[]) =>
    findings.filter((f) => f.check === 'environment' && /^bun:|^Bun is not/.test(f.message))

  it('names the version of the Bun it finds, and without one names the commands that need it at the same health', async () => {
    const found = await runDoctorJson({ bunVersion: () => '9.9.9' })
    expect(bunLine(found.findings)).toEqual([{ check: 'environment', severity: 'info', message: 'bun: 9.9.9' }])

    const missing = await runDoctorJson({ bunVersion: () => null, bunMissingNotice })
    expect(bunLine(missing.findings)).toEqual([{ check: 'environment', severity: 'info', message: bunMissingNotice() }])
    expect(missing.healthy).toBe(found.healthy)
    for (const command of COMMANDS_THAT_NEED_BUN) expect(bunMissingNotice()).toContain(`\`vinaya ${command}\``)
  })

  it('warns of a Bun older than the minimum, naming the version, the minimum and the commands', async () => {
    const bunOldNotice = bunCheck.oldNotice
    const old = await runDoctorJson({ bunVersion: () => '1.3.11', bunOldNotice })
    const [warning, ...rest] = old.findings.filter((f) => f.check === 'environment' && /^Bun on/.test(f.message))
    expect(rest).toEqual([])
    expect(warning).toEqual({ check: 'environment', severity: 'warn', message: bunTooOldNotice('1.3.11') })
    for (const part of ['1.3.11', MINIMUM_BUN_VERSION]) expect(warning?.message).toContain(part)
    for (const command of COMMANDS_THAT_NEED_BUN) expect(warning?.message).toContain(`\`vinaya ${command}\``)
    expect(bunLine(old.findings)).toEqual([])
    expect(old.healthy).toBe(false)

    const printed = await captureStdout(() => runDoctor([], doctorDeps({ bunVersion: () => '1.3.11', bunOldNotice })))
    expect(printed).not.toContain('Healthy — no findings.')

    const good = await runDoctorJson({ bunVersion: () => MINIMUM_BUN_VERSION, bunOldNotice })
    expect(bunLine(good.findings)).toEqual([
      { check: 'environment', severity: 'info', message: `bun: ${MINIMUM_BUN_VERSION}` }
    ])
  })

  it('reads the version from the program on the PATH, not from the runtime it runs on', () => {
    const tools = mkdtempSync(join(tmpdir(), 'vinaya-doctor-bun-'))
    const before = process.env.PATH
    try {
      writeFileSync(join(tools, 'bun'), '#!/bin/sh\necho 7.7.7-stand-in\n')
      chmodSync(join(tools, 'bun'), 0o755)
      process.env.PATH = tools
      expect(realDeps(bunCheck).bunVersion()).toBe('7.7.7-stand-in')
      writeFileSync(join(tools, 'bun'), '#!/bin/sh\nexit 1\n')
      expect(realDeps(bunCheck).bunVersion()).toBe(`found at ${join(tools, 'bun')}, but it did not report a version`)
      rmSync(join(tools, 'bun'))
      expect(realDeps(bunCheck).bunVersion()).toBeNull()
    } finally {
      process.env.PATH = before
      rmSync(tools, { recursive: true, force: true })
    }
  })
})

describe('vinaya doctor — never mutates', () => {
  it('reports healthy on a clean install, and the tree is byte-identical before and after', async () => {
    await runInit(['--yes'], initDeps())
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(true)
    expect(report.findings.every((f) => f.severity === 'ok' || f.severity === 'info')).toBe(true)

    expect(snapshot(root)).toEqual(before)
  })

  it('exits 0 on a healthy repo and 1 when findings exist', async () => {
    await runInit(['--yes'], initDeps())
    let rc = -1
    let out = ''
    out = await captureStdout(async () => {
      rc = await runDoctor([], doctorDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain('Healthy')

    rmSync(join(root, '.husky/pre-commit'))
    out = await captureStdout(async () => {
      rc = await runDoctor([], doctorDeps())
    })
    expect(rc).toBe(1)
    expect(out).toContain('hooks')
  })

  it('flags a deleted hook without recreating it', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, '.husky/pre-commit'))
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'hooks' && f.message.includes('pre-commit'))
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toContain('missing')

    expect(snapshot(root)).toEqual(before) // doctor fixed nothing
  })

  it('flags a corrupted managed block (markers stripped) without fixing it', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, '.husky/pre-push'), '#!/usr/bin/env sh\necho not-a-vinaya-hook-anymore\n')
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'hooks' && f.message.includes('pre-push'))
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toMatch(/missing or corrupted/)

    expect(snapshot(root)).toEqual(before)
  })

  it('reports a Python hook and an older shared hook as errors', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, '.husky/pre-commit'), '#!/usr/bin/env python3\nraise SystemExit(4)\n')
    const push = join(root, '.husky/pre-push')
    const [shebang, ...block] = readFileSync(push, 'utf-8').split('\n')
    writeFileSync(push, `${shebang}\nfalse\n\n${block.join('\n')}`)
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        check: 'hooks',
        severity: 'error',
        message: expect.stringContaining('.husky/pre-commit is not a shell script')
      })
    )
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        check: 'hooks',
        severity: 'error',
        message: expect.stringContaining('.husky/pre-push has an unsafe shared hook layout')
      })
    )
    expect(snapshot(root)).toEqual(before)
  })

  it('names the Python hook before the first installation', async () => {
    mkdirSync(join(root, '.husky'), { recursive: true })
    writeFileSync(join(root, '.husky/pre-commit'), '#!/usr/bin/env python3\nraise SystemExit(4)\n')
    const report = await runDoctorJson()
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        check: 'hooks',
        severity: 'error',
        message: '.husky/pre-commit is not a shell script.'
      })
    )
  })

  it('flags a deleted commit-msg hook without recreating it (Issue #63)', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, '.husky/commit-msg'))
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'hooks' && f.message.includes('commit-msg'))
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toContain('missing')

    expect(snapshot(root)).toEqual(before) // doctor fixed nothing
  })

  it('flags a drifted commit-msg hook (markers present, body hand-edited) without fixing it', async () => {
    await runInit(['--yes'], initDeps())
    const original = readFileSync(join(root, '.husky/commit-msg'), 'utf-8')
    // Edit the invocation line specifically, leaving the `>>> vinaya:managed:
    // commit-msg >>>` marker line untouched — corrupting the marker would
    // misclassify this as "missing or corrupted" (error) rather than drift.
    writeFileSync(join(root, '.husky/commit-msg'), original.replace('"$1" "$2"', '"$1" "$2" # hand-edited'))
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'hooks' && f.message.includes('commit-msg'))
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('drifted')

    expect(snapshot(root)).toEqual(before)
  })

  it('flags a broken vinaya.config.json (invalid JSON) without fixing it', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CONFIG_PATH), '{ this is not json')
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'config')
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toContain('invalid')

    expect(snapshot(root)).toEqual(before)
  })

  it('flags a removed workflow without recreating it', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, CHECKS_WORKFLOW_PATH))
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'workflows' && f.message.includes(CHECKS_WORKFLOW_PATH))
    expect(hit?.severity).toBe('error')

    expect(snapshot(root)).toEqual(before)
  })

  it('flags a drifted workflow (content differs from the current generator) without fixing it', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'workflows' && f.message.includes(CHECKS_WORKFLOW_PATH))
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('drifted')

    expect(snapshot(root)).toEqual(before)
  })

  it('O5: flags a managed workflow that lacks the Bun install-cache step as drifted', async () => {
    // The cache step (O1) is only emitted when the repo vendors vinaya as a
    // workspace member — an ordinary npx-fetching adopter needs no install
    // step for vinaya at all, cache included.
    writeFileSync(
      join(root, 'package.json'),
      `${JSON.stringify({ name: 'widget', private: true, workspaces: ['apps/*'] }, null, 2)}\n`
    )
    mkdirSync(join(root, 'apps/cli'), { recursive: true })
    writeFileSync(
      join(root, 'apps/cli/package.json'),
      `${JSON.stringify(
        {
          name: '@attalabs/vinaya',
          version: '0.4.6',
          bin: { vinaya: './dist/index.js' },
          scripts: { build: 'bun scripts/build.ts' }
        },
        null,
        2
      )}\n`
    )
    await runInit(['--yes'], initDeps())
    const generated = readFileSync(join(root, REVIEW_WORKFLOW_PATH), 'utf-8')
    expect(generated).toContain('Restore Bun install cache')

    const withoutCache = generated
      .split('\n')
      .filter((line) => !line.includes('Restore Bun install cache') && !line.includes('actions/cache@v4'))
      .join('\n')
    writeFileSync(join(root, REVIEW_WORKFLOW_PATH), withoutCache)
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'workflows' && f.message.includes(REVIEW_WORKFLOW_PATH))
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('drifted')

    expect(snapshot(root)).toEqual(before)
  })

  it('O3 (task-run-v1 18, #525): flags the task-16 pre-check shape (verdict-only, no waiver-label check) as drifted', async () => {
    await runInit(['--yes'], initDeps())
    const generated = readFileSync(join(root, REVIEW_WORKFLOW_PATH), 'utf-8')
    expect(generated).toContain('vinaya/waiver:review')

    // The exact shape `task-run-v1 16` shipped, before this task added the
    // waiver-label check alongside it: a single-condition pre-check that
    // only ever reads comments, never labels.
    // The verdict read stays as generated (it now reads the run's REST
    // comment pages); the label read and its condition are removed.
    const task16Shape = generated
      .split('\n')
      .flatMap((line) => {
        if (line.includes('HAS_WAIVER_LABEL=$(jq')) return []
        if (line.includes('if [ "$HAS_VERDICT" != "true" ] && [ "$HAS_WAIVER_LABEL" != "true" ]; then')) {
          return [line.replace(' && [ "$HAS_WAIVER_LABEL" != "true" ]', '')]
        }
        return [line]
      })
      .join('\n')
    expect(task16Shape).not.toContain('HAS_WAIVER_LABEL')
    writeFileSync(join(root, REVIEW_WORKFLOW_PATH), task16Shape)
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'workflows' && f.message.includes(REVIEW_WORKFLOW_PATH))
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('drifted')

    expect(snapshot(root)).toEqual(before) // doctor fixed nothing
  })

  it('reports the doctrine pointer files clean on a fresh install', async () => {
    await runInit(['--yes'], initDeps())

    const report = await runDoctorJson()
    for (const path of DOCTRINE_POINTER_PATHS) {
      const hit = report.findings.find((f) => f.message.includes(path))
      expect(hit?.severity).toBe('ok')
    }
    expect(report.findings.find((f) => f.message.includes(GEMINI_SETTINGS_PATH))?.check).toBe('gemini-settings')
  })

  it('flags a missing AGENTS.md and a drifted CLAUDE.md like every other managed artifact, without fixing them', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, DOCTRINE_POINTER_PATH))
    writeFileSync(join(root, CLAUDE_POINTER_PATH), '@AGENTS.md\n\nhand-edited\n')
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const missing = report.findings.find(
      (f) => f.check === 'doctrine-pointer' && f.message.startsWith(`${DOCTRINE_POINTER_PATH} `)
    )
    expect(missing?.severity).toBe('error')
    expect(missing?.message).toContain('missing on disk')
    const drifted = report.findings.find(
      (f) => f.check === 'doctrine-pointer' && f.message.startsWith(`${CLAUDE_POINTER_PATH} `)
    )
    expect(drifted?.severity).toBe('warn')
    expect(drifted?.message).toContain('drifted')

    expect(snapshot(root)).toEqual(before)
  })

  it('points an install that still records VINAYA.md at `vinaya upgrade`', async () => {
    await runInit(['--yes'], initDeps())
    for (const path of DOCTRINE_POINTER_PATHS) rmSync(join(root, path))
    writeFileSync(join(root, RETIRED_DOCTRINE_POINTER_PATH), '# old pointer\n')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files = [
      ...cfg.managed.files.filter((f: string) => !DOCTRINE_POINTER_PATHS.includes(f)),
      RETIRED_DOCTRINE_POINTER_PATH
    ]
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    for (const path of DOCTRINE_POINTER_PATHS) {
      const hit = report.findings.find((f) => f.message.startsWith(`${path} `))
      expect(hit?.severity).toBe('error')
      expect(hit?.message).toContain('run `vinaya upgrade`')
    }
    const retired = report.findings.find((f) => f.message.startsWith(`${RETIRED_DOCTRINE_POINTER_PATH} `))
    expect(retired?.severity).toBe('warn')
    expect(retired?.message).toContain('run `vinaya upgrade`')
  })

  it('does not flag .vinaya/doc-owners as drifted once a real binding is added (found live: was recommending `vinaya upgrade`, which would have wiped it)', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, DOC_OWNERS_PATH), 'apps/foo/src/**  apps/foo/specs/foo.md\n', { flag: 'a' })

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.message.includes(DOC_OWNERS_PATH))
    expect(hit?.severity).toBe('ok')
    expect(hit?.message).not.toContain('drift')
  })

  it('flags a dropped manifest entry (file present on disk, absent from `managed.files`)', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files = cfg.managed.files.filter((f: string) => f !== DOCTRINE_POINTER_PATH)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'doctrine-pointer' && f.message.includes("isn't recorded"))
    expect(hit?.severity).toBe('warn')

    expect(snapshot(root)).toEqual(before)
  })

  it('flags a custom check pointing at a missing script', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.checks = { ghost: { run: 'scripts/vinaya-checks/ghost.ts', scope: 'full' } }
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'checks')
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toContain('ghost')

    expect(snapshot(root)).toEqual(before)
  })

  // The execution flip removed these two from `vinaya check`'s own output —
  // a rejected config now refuses the run outright. They must SURVIVE here,
  // permanently: doctor is the only surface left that can explain why a run
  // that executes nothing executes nothing.
  it('still surfaces the bare-key rejection on a config `vinaya check` now refuses outright', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.checks = { my_check: { run: 'scripts/vinaya-checks/my_check.ts', scope: 'full' } }
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    mkdirSync(join(root, 'scripts', 'vinaya-checks'), { recursive: true })
    writeFileSync(join(root, 'scripts', 'vinaya-checks', 'my_check.ts'), '#!/usr/bin/env bun\n')
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'checks' && f.message.includes('REJECTED'))
    expect(hit).toBeDefined()
    // `error`, not `warn`: post-flip this is fatal to every `vinaya check`.
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toContain('my_check')
    expect(hit?.message).toContain('prefixing alone is not enough')

    expect(snapshot(root)).toEqual(before)
  })

  it('still surfaces the override diagnostic, now stating the core check is replaced', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.checks = { 'doc-coverage': { run: 'scripts/vinaya-checks/mine.ts', scope: 'full', reason: 'gated elsewhere' } }
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    mkdirSync(join(root, 'scripts', 'vinaya-checks'), { recursive: true })
    writeFileSync(join(root, 'scripts', 'vinaya-checks', 'mine.ts'), '#!/usr/bin/env bun\n')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'checks' && f.message.includes('REPLACES'))
    expect(hit).toBeDefined()
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('doc-coverage')
    expect(hit?.message).toContain('The core check does not run')
    expect(hit?.message).toContain('Reason: gated elsewhere')
  })

  it('reports an error naming the reason field for a core check replaced without one', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.checks = { 'doc-coverage': { run: 'scripts/vinaya-checks/mine.ts', scope: 'full' } }
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.check === 'checks' && f.message.includes('"reason"'))
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toContain('doc-coverage')
    expect(hit?.message).not.toContain('prefixing alone is not enough')
  })

  it('reports "not initialized" on a repo that never ran init, and still writes nothing', async () => {
    const before = snapshot(root)
    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    expect(report.findings.some((f) => f.check === 'install')).toBe(true)
    expect(snapshot(root)).toEqual(before)
  })

  it('refuses on a non-git-repo', async () => {
    let rc = -1
    await captureStdout(async () => {
      rc = await runDoctor([], doctorDeps({ detectRepo: async () => null }))
    })
    expect(rc).toBe(1)
  })

  it('silence when a workflow invokes the test script', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'widget', scripts: { test: 'turbo test' } }))
    writeFileSync(join(root, '.github/workflows/ci.yml'), 'jobs:\n  test:\n    steps:\n      - run: bunx turbo test\n')

    const report = await runDoctorJson()
    expect(report.findings.some((f) => f.check === 'test-ci')).toBe(false)
  })

  it('flags no workflow invoking the test script', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'widget', scripts: { test: 'turbo test' } }))
    const before = snapshot(root)

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'test-ci')
    expect(hit).toBeDefined()
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('Test Plan')

    expect(snapshot(root)).toEqual(before)
  })

  it('does not flag a repo with no scripts.test at all', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'widget', scripts: { build: 'tsc' } }))

    const report = await runDoctorJson()
    expect(report.findings.some((f) => f.check === 'test-ci')).toBe(false)
  })

  it('reports the private-repo-needs-a-paid-plan case distinctly from the generic "could not be determined" (found live)', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      ghAuthStatus: async () => ({ authenticated: true, detail: 'Logged in to github.com as tester' }),
      branchProtectionConfigured: async () => 'plan-required'
    })
    const bp = report.findings.find((f) => f.check === 'branch-protection')
    expect(bp?.severity).toBe('info')
    expect(bp?.message).toContain('paid plan')
    expect(bp?.message).not.toContain('no gh auth, no remote, or a permission gap')
  })

  it('does not let environment/branch-protection info findings affect health', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      ghAuthStatus: async () => ({ authenticated: false, detail: 'not logged in' }),
      branchProtectionConfigured: async () => false
    })
    // gh-not-authenticated is a warn (findings, not healthy) but branch
    // protection unconfigured is info-only — assert the two are distinguished.
    const auth = report.findings.find((f) => f.check === 'environment' && f.message.startsWith('gh:'))
    const bp = report.findings.find((f) => f.check === 'branch-protection')
    expect(auth?.severity).toBe('warn')
    expect(bp?.severity).toBe('info')
  })

  it('codeowners: reports info when .github/CODEOWNERS is absent — never a suggested identity, just the gap', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson()
    const codeowners = report.findings.find((f) => f.check === 'codeowners')
    expect(codeowners?.severity).toBe('info')
    expect(codeowners?.message).toContain('no .github/CODEOWNERS')
  })

  it('codeowners: warns when the file exists but has no line covering .github/workflows/**', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.github'), { recursive: true })
    writeFileSync(join(root, '.github', 'CODEOWNERS'), '*.md @docs-team\n')

    const report = await runDoctorJson()
    const codeowners = report.findings.find((f) => f.check === 'codeowners')
    expect(codeowners?.severity).toBe('warn')
    expect(codeowners?.message).toContain('no entry covering .github/workflows/**')
  })

  it('codeowners: reports info when a real (adopter-chosen) coverage line exists', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.github'), { recursive: true })
    writeFileSync(join(root, '.github', 'CODEOWNERS'), '/.github/workflows/** @someone-the-adopter-chose\n')

    const report = await runDoctorJson()
    const codeowners = report.findings.find((f) => f.check === 'codeowners')
    expect(codeowners?.severity).toBe('info')
    expect(codeowners?.message).toContain('covers .github/workflows/**')
  })

  it('codeowners: a commented-out coverage line does not count', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.github'), { recursive: true })
    writeFileSync(join(root, '.github', 'CODEOWNERS'), '# /.github/workflows/** @someone\n')

    const report = await runDoctorJson()
    const codeowners = report.findings.find((f) => f.check === 'codeowners')
    expect(codeowners?.severity).toBe('warn')
  })

  it('codeowners: a narrower single-file entry does NOT count as covering the whole directory (code review, PR #168)', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.github'), { recursive: true })
    // Names one file inside workflows/, not the directory itself — vinaya-review.yml,
    // the file this feature exists to protect, stays unprotected by this line.
    writeFileSync(join(root, '.github', 'CODEOWNERS'), '/.github/workflows/deploy.yml @someone\n')

    const report = await runDoctorJson()
    const codeowners = report.findings.find((f) => f.check === 'codeowners')
    expect(codeowners?.severity).toBe('warn')
  })

  it('codeowners: a bare directory entry with no trailing glob still counts', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.github'), { recursive: true })
    writeFileSync(join(root, '.github', 'CODEOWNERS'), '/.github/workflows @someone\n')

    const report = await runDoctorJson()
    const codeowners = report.findings.find((f) => f.check === 'codeowners')
    expect(codeowners?.severity).toBe('info')
  })
})

// task 5 (#152) — the three agent-vendor emitters diagnosed like any other
// vinaya-owned artifact, PLUS the one property specific to them: a vendor the
// adopter deliberately excluded via `--agents` gets no finding at all, never
// a false "not installed" error.
describe('vinaya doctor — agent-vendor emitters (--agents)', () => {
  it('reports drift on a hand-edited Claude Code command file, without fixing it', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CLAUDE_COMMAND_PATH), '# hand-edited\n')
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.message.includes(CLAUDE_COMMAND_PATH))
    expect(hit?.check).toBe('claude-command')
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('drifted')

    expect(snapshot(root)).toEqual(before) // doctor fixed nothing
  })

  it('reports drift on a hand-edited Gemini CLI command file, without fixing it', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, GEMINI_COMMAND_PATH), '# hand-edited\n')

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.message.includes(GEMINI_COMMAND_PATH))
    expect(hit?.check).toBe('gemini-command')
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('drifted')
  })

  it('reports drift on a hand-edited agent-skill file, without fixing it', async () => {
    await runInit(['--yes'], initDeps())
    const skillPath = '.agents/skills/vinaya-developer/SKILL.md'
    writeFileSync(join(root, skillPath), '# hand-edited\n')

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.message.includes(skillPath))
    expect(hit?.check).toBe('agent-skills')
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('drifted')
  })

  it('flags a removed agent-vendor file as missing, without recreating it', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, CLAUDE_COMMAND_PATH))
    const before = snapshot(root)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const hit = report.findings.find((f) => f.message.includes(CLAUDE_COMMAND_PATH))
    expect(hit?.severity).toBe('error')
    expect(hit?.message).toContain('missing')

    expect(snapshot(root)).toEqual(before)
  })

  it('a vendor deliberately excluded via --agents gets NO finding at all — never a false "not installed"', async () => {
    const rc = await runInit(['--yes', '--agents=claude'], initDeps())
    expect(rc).toBe(0)

    const report = await runDoctorJson()
    expect(report.healthy).toBe(true)
    expect(report.findings.some((f) => f.check === 'gemini-command')).toBe(false)
    expect(report.findings.some((f) => f.check === 'agent-skills')).toBe(false)
    // the selected vendor is still diagnosed normally
    const claude = report.findings.find((f) => f.check === 'claude-command')
    expect(claude?.severity).toBe('ok')
  })

  it('reports the Claude Code Stop hook (script + settings.json) as ok on a clean install, and missing after removal', async () => {
    await runInit(['--yes'], initDeps())
    const clean = await runDoctorJson()
    const cleanFindings = clean.findings.filter((f) => f.check === 'claude-stop-hook' || f.check === 'hooks')
    expect(cleanFindings.some((f) => f.message.includes(CLAUDE_SETTINGS_PATH) && f.severity === 'ok')).toBe(true)
    expect(cleanFindings.some((f) => f.message.includes(CLAUDE_STOP_HOOK_SCRIPT_PATH) && f.severity === 'ok')).toBe(
      true
    )

    rmSync(join(root, CLAUDE_SETTINGS_PATH))
    const afterRemoval = await runDoctorJson()
    expect(afterRemoval.healthy).toBe(false)
    const missing = afterRemoval.findings.find((f) => f.check === 'claude-stop-hook')
    expect(missing?.severity).toBe('error')
    expect(missing?.message).toContain(`${CLAUDE_SETTINGS_PATH} is not installed — run \`vinaya upgrade\``)
  })

  it('reports nothing for the Log hooks on a fresh install', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson()
    const logHooks = report.findings.filter((f) => f.check === 'claude-stop-hook' || f.check === 'codex-log-hooks')
    expect(logHooks.map((f) => f.severity)).toEqual(['ok', 'ok'])
    expect(logHooks.some((f) => f.message.includes(CODEX_HOOKS_PATH))).toBe(true)
  })

  it('warns with the file and the event for a removed Log hook', async () => {
    await runInit(['--yes'], initDeps())
    const settingsAbs = join(root, CLAUDE_SETTINGS_PATH)
    const settings = JSON.parse(readFileSync(settingsAbs, 'utf-8'))
    delete settings.hooks.PreToolUse
    writeFileSync(settingsAbs, JSON.stringify(settings))

    const report = await runDoctorJson()
    const warned = report.findings.filter((f) => f.check === 'claude-stop-hook' && f.severity === 'warn')
    expect(warned).toHaveLength(1)
    expect(warned[0]?.message).toContain(CLAUDE_SETTINGS_PATH)
    expect(warned[0]?.message).toContain('for PreToolUse')
    expect(warned[0]?.message).toContain(logHookCommand(null, 'claude-code'))
  })

  it('warns with the file and the event for a Log hook that runs another version', async () => {
    await runInit(['--yes'], initDeps())
    const codexAbs = join(root, CODEX_HOOKS_PATH)
    const earlier = 'npx --yes -p @attalabs/vinaya-log-sdk@0.0.1 vinaya-log hook codex'
    const hooks = JSON.parse(readFileSync(codexAbs, 'utf-8'))
    hooks.hooks.Stop = [{ hooks: [{ type: 'command', command: earlier }] }]
    writeFileSync(codexAbs, JSON.stringify(hooks))

    const report = await runDoctorJson()
    const warned = report.findings.filter((f) => f.check === 'codex-log-hooks' && f.severity === 'warn')
    expect(warned).toHaveLength(1)
    expect(warned[0]?.message).toContain(CODEX_HOOKS_PATH)
    expect(warned[0]?.message).toContain('for Stop')
    expect(warned[0]?.message).toContain(earlier)
    expect(warned[0]?.message).toContain('another version or launch shape')
  })

  it('warns that a Log hook held twice for one event is a duplicate, naming the file, the event and the count', async () => {
    await runInit(['--yes'], initDeps())
    const codexAbs = join(root, CODEX_HOOKS_PATH)
    const command = logHookCommand(null, 'codex')
    const hooks = JSON.parse(readFileSync(codexAbs, 'utf-8'))
    hooks.hooks.Stop = [{ hooks: [{ type: 'command', command }] }, { hooks: [{ type: 'command', command }] }]
    writeFileSync(codexAbs, JSON.stringify(hooks))

    const report = await runDoctorJson()
    const warned = report.findings.filter((f) => f.check === 'codex-log-hooks' && f.severity === 'warn')
    expect(warned).toHaveLength(1)
    expect(warned[0]?.message).toContain(CODEX_HOOKS_PATH)
    expect(warned[0]?.message).toContain('2 times for Stop')
    expect(warned[0]?.message).not.toContain('another version or launch shape')
  })

  it('reports the refusal init and upgrade give when the Claude Code settings file is a symbolic link', async () => {
    await runInit(['--yes'], initDeps())
    const settingsAbs = join(root, CLAUDE_SETTINGS_PATH)
    const elsewhere = join(root, 'elsewhere-settings.json')
    writeFileSync(elsewhere, readFileSync(settingsAbs, 'utf-8'))
    rmSync(settingsAbs)
    symlinkSync(elsewhere, settingsAbs)

    const report = await runDoctorJson()
    const warned = report.findings.filter((f) => f.check === 'claude-stop-hook' && f.severity === 'warn')
    expect(warned).toHaveLength(1)
    expect(warned[0]?.message).toContain(`${CLAUDE_SETTINGS_PATH} is a symbolic link`)
    expect(report.findings.some((f) => f.check === 'claude-stop-hook' && f.severity === 'ok')).toBe(false)
  })

  it('reports a never-installed Codex hooks file as not installed, with the command that installs it', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, '.codex'), { recursive: true, force: true })

    const report = await runDoctorJson()
    const codex = report.findings.find((f) => f.check === 'codex-log-hooks')
    expect(codex?.severity).toBe('info')
    expect(codex?.message).toBe(`${CODEX_HOOKS_PATH} is not installed — run \`vinaya init\` to install it.`)
    expect(report.healthy).toBe(true)
  })

  it('a manifest with no recorded agents selection (pre-task-5) is treated as every vendor — missing files are reported as missing, not silently ignored forever', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    delete cfg.managed.agents
    cfg.managed.files = cfg.managed.files.filter(
      (f: string) => f !== CLAUDE_COMMAND_PATH && f !== GEMINI_COMMAND_PATH && !f.startsWith('.agents/skills/')
    )
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    rmSync(join(root, CLAUDE_COMMAND_PATH))
    rmSync(join(root, GEMINI_COMMAND_PATH))
    rmSync(join(root, '.agents'), { recursive: true, force: true })

    const report = await runDoctorJson()
    expect(report.healthy).toBe(false)
    const claude = report.findings.find((f) => f.check === 'claude-command')
    expect(claude?.severity).toBe('error')
    expect(claude?.message).toContain('missing on disk — run `vinaya upgrade`')
    const gemini = report.findings.find((f) => f.check === 'gemini-command')
    expect(gemini?.severity).toBe('error')
    expect(gemini?.message).toContain('missing on disk — run `vinaya upgrade`')
    const skills = report.findings.find((f) => f.check === 'agent-skills')
    expect(skills?.severity).toBe('error')
    expect(skills?.message).toContain('missing on disk — run `vinaya upgrade`')
  })
})

// Code review, PR #279: these two diagnostics (added alongside the matching
// `init`-time print notes in lib/artifacts.ts) had zero test coverage at
// all — no test file touched them. `info`, not `warn`/`error`: same
// blast-radius reasoning as codeowners/branch-protection above, so neither
// flips `healthy`/exit code for every existing adopter that hasn't set
// `principals` or doesn't have `vinaya` globally installed.
describe('vinaya doctor — principals and vinaya-on-PATH (PR #279 review)', () => {
  it('principals: reports info naming the refusal when vinaya.config.json has no "principals"', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson()
    const principals = report.findings.find((f) => f.check === 'principals')
    expect(principals?.severity).toBe('info')
    expect(principals?.message).toContain('no "principals"')
    expect(principals?.message).toContain('refuses')
    expect(principals?.message).not.toContain('placeholder')
    expect(report.healthy).toBe(true) // info severity never flips the exit code
  })

  it('principals: reports info naming the count when principals is set', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.principals = ['someone-the-adopter-chose']
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const report = await runDoctorJson()
    const principals = report.findings.find((f) => f.check === 'principals')
    expect(principals?.severity).toBe('info')
    expect(principals?.message).toContain('trusts 1 declared principal')
  })

  describe('vinaya-on-path', () => {
    const originalPath = process.env.PATH

    afterEach(() => {
      process.env.PATH = originalPath
    })

    it('reports no finding at all when no agent vendor was selected', async () => {
      await runInit(['--yes', '--agents=none'], initDeps())
      process.env.PATH = '/nonexistent-dir-for-this-test'
      const report = await runDoctorJson()
      expect(report.findings.some((f) => f.check === 'vinaya-on-path')).toBe(false)
    })

    it('reports info-gap when a vendor is selected but no `vinaya` file sits on PATH', async () => {
      await runInit(['--yes', '--agents=claude'], initDeps())
      // A PATH with no `vinaya` on it — but with a reachable `gh`, so the
      // separate `[gh]`-reachability finding (issue #836) stays `info` and the
      // `healthy === true` assertion still isolates the point here: an `info`
      // vinaya-on-path gap never flips the exit code.
      const binDir = join(root, 'gh-only-bin')
      mkdirSync(binDir, { recursive: true })
      writeFileSync(join(binDir, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      process.env.PATH = binDir
      // From the scratch repository: with no `git` to ask, a personal file of this checkout's own would count as a stop.
      const cwd = process.cwd()
      process.chdir(root)
      const report = await runDoctorJson().finally(() => process.chdir(cwd))
      const finding = report.findings.find((f) => f.check === 'vinaya-on-path')
      expect(finding?.severity).toBe('info')
      expect(finding?.message).toContain('not resolvable on PATH')
      expect(finding?.message).toContain('npm install -g @attalabs/vinaya')
      expect(report.healthy).toBe(true) // info severity never flips the exit code
    })

    it('reports ok when a `vinaya` file exists somewhere on PATH — a pure scan, no subprocess spawn', async () => {
      await runInit(['--yes', '--agents=claude'], initDeps())
      const fakeBinDir = join(root, 'fake-bin')
      mkdirSync(fakeBinDir, { recursive: true })
      // Not a real, runnable vinaya — proves the diagnostic never spawns it
      // (a real spawn on this garbage file would throw or hang; a hang here
      // is exactly the regression this pure-existsSync-scan design fixed).
      writeFileSync(join(fakeBinDir, 'vinaya'), '#!/bin/sh\nexit 1\n')
      process.env.PATH = fakeBinDir

      const report = await runDoctorJson()
      const finding = report.findings.find((f) => f.check === 'vinaya-on-path')
      expect(finding?.severity).toBe('ok')
      expect(finding?.message).toContain('resolves on PATH')
    })
  })
})

// Regression coverage for a real hooks false-negative found live: `roles/developer.md`
// requires every Developer to work in a linked git worktree, and in one a bare
// `join(repoRoot, '.git/hooks/pre-commit')` never resolves — `.git` there is a
// FILE (a gitdir pointer), not a directory — even though the hooks are present
// and firing correctly (they are never per-worktree; every linked worktree
// shares the main checkout's hooks). Doctor reported both hooks "missing" and
// recommended `vinaya upgrade`, which would not have fixed anything.
describe('vinaya doctor — raw git hooks inside a linked worktree', () => {
  it('reports installed .git/hooks as present and matching, probed from a linked worktree', async () => {
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-q', '-m', 'Chore: initial commit'])

    await runInit(['--yes'], initDeps({ hookDirFor: () => '.git/hooks' }))
    git(root, ['add', '-A'])
    // --no-verify: this commit's only job is to land the files `runInit` just
    // wrote (doctor compares their on-disk bytes against the generator, so the
    // real hook content must survive untouched — no local-fixture swap here).
    // Running the real hook for real would shell
    // to `npx --yes @attalabs/vinaya@<this workspace's current package.json
    // version>`, which is network-dependent and fails outright whenever that
    // version isn't published yet (e.g. mid-bump, exactly the state this repo
    // is in right now) — orthogonal to what this test actually verifies.
    git(root, ['commit', '-q', '-m', 'Chore: install Vinaya', '--no-verify'])

    const wtRoot = join(tmpdir(), `vinaya-doctor-wt-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    git(root, ['worktree', 'add', wtRoot, '-b', 'task/demo/1'])

    try {
      const report = await runDoctorJson({
        detectRepo: async () => ({ repoRoot: wtRoot, owner: 'acme', repo: 'widget' }),
        hookDirFor: () => '.git/hooks'
      })
      const hookFindings = report.findings.filter((f) => f.check === 'hooks')
      expect(hookFindings.length).toBeGreaterThan(0)
      expect(hookFindings.some((f) => f.message.includes('is missing'))).toBe(false)
      // Every file-level finding is ok; the ONE non-ok is the deliberate
      // clone-gap routing warn a `.git/hooks` install now always carries
      // (atta-labs/attalabs#927) — git never tracks `.git/hooks`, so this
      // install shape leaves every fresh clone without ring 0.
      const nonOk = hookFindings.filter((f) => f.severity !== 'ok')
      expect(nonOk.length).toBe(1)
      expect(nonOk[0]?.severity).toBe('warn')
      expect(nonOk[0]?.message).toContain('which git does not track')

      // The same predicate dispatch refuses on: a legacy install whose
      // pre-push is not executable is an error here too, never just the warn.
      chmodSync(join(root, '.git', 'hooks', 'pre-push'), 0o644)
      const inert = await runDoctorJson({
        detectRepo: async () => ({ repoRoot: wtRoot, owner: 'acme', repo: 'widget' }),
        hookDirFor: () => '.git/hooks'
      })
      const inertFinding = inert.findings.find((f) => f.check === 'hooks' && f.severity === 'error')
      expect(inertFinding?.message).toContain('not executable')
      expect(inertFinding?.message).toContain('pre-push')
    } finally {
      git(root, ['worktree', 'remove', '--force', wtRoot])
    }
  }, 20_000) // real `runInit` + two `git commit`s + `worktree add` — bun's 5s default is too tight on a cold CI runner
})

// Regression coverage for Issue #77: C5 (`evaluateC5`) only ever tests a
// binding's glob against the current PR's changed files, so a binding whose
// code was deleted or renamed wholesale never fires on any diff again — it
// reads as healthy forever. These tests need a REAL git-tracked-file list
// (the diagnostic shells to `git ls-files`), so — unlike the rest of this
// file — the fixture must be a real `git init` + `git add` + `git commit`
// tree, not the plain tmpdir the other describe blocks use. A plain,
// non-git tmpdir makes `git ls-files` fail outright (not a git repository),
// which would make every binding in a plain-tmpdir fixture falsely report
// "matches zero files" — a test that can never fail.
describe('vinaya doctor — doc-owners binding health', () => {
  function writeTracked(relPath: string, content: string): void {
    const abs = join(root, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }

  async function initAndCommit(docOwnersContent: string, extraFiles: Record<string, string>): Promise<void> {
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    await runInit(['--yes'], initDeps())
    writeTracked(DOC_OWNERS_PATH, docOwnersContent)
    for (const [relPath, content] of Object.entries(extraFiles)) writeTracked(relPath, content)
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'Chore: fixture', '--no-verify'])
  }

  it('measured shape + negative control: a glob naming a deleted tree warns; a live glob in the same manifest does not', async () => {
    const docOwners = ['apps/deleted-tool/src/**  docs/deleted-tool.md', 'apps/live/src/**  docs/live.md'].join('\n')
    await initAndCommit(docOwners, {
      'docs/deleted-tool.md': '# deleted tool\n',
      'apps/live/src/index.ts': 'export {}\n',
      'docs/live.md': '# live\n'
    })

    const report = await runDoctorJson()
    const docOwnersFindings = report.findings.filter((f) => f.check === 'doc-owners')

    const dead = docOwnersFindings.find((f) => f.message.includes(`${DOC_OWNERS_PATH}:1`))
    expect(dead?.severity).toBe('warn')
    expect(dead?.message).toContain('apps/deleted-tool/src/**')
    expect(dead?.message).toContain('matches none of')

    const live = docOwnersFindings.find((f) => f.message.includes(`${DOC_OWNERS_PATH}:2`))
    expect(live?.severity).toBe('ok')
  })

  it('dangling pointer is independent of the glob-match check: a live glob with a missing pointer fires only the pointer warning', async () => {
    await initAndCommit('apps/live2/src/**  docs/missing.md\n', {
      'apps/live2/src/index.ts': 'export {}\n'
    })

    const report = await runDoctorJson()
    const docOwnersFindings = report.findings.filter((f) => f.check === 'doc-owners')

    expect(docOwnersFindings.some((f) => f.message.includes('matches none of'))).toBe(false)
    const dangling = docOwnersFindings.find((f) => f.message.includes('docs/missing.md'))
    expect(dangling?.severity).toBe('warn')
    expect(dangling?.message).toContain('does not exist on disk')
  })

  it('a URL pointer never trips the dangling-pointer check, even when its glob matches nothing', async () => {
    await initAndCommit('apps/deleted-tool2/src/**  https://example.com/docs\n', {})

    const report = await runDoctorJson()
    const docOwnersFindings = report.findings.filter((f) => f.check === 'doc-owners')

    const dead = docOwnersFindings.find((f) => f.message.includes('apps/deleted-tool2/src/**'))
    expect(dead?.severity).toBe('warn')
    expect(dead?.message).toContain('matches none of')
    expect(docOwnersFindings.some((f) => f.message.includes('does not exist on disk'))).toBe(false)
  })

  it('dormancy: no .vinaya/doc-owners, and separately an empty one, produce zero doc-owners findings', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, DOC_OWNERS_PATH))

    let report = await runDoctorJson()
    expect(report.findings.filter((f) => f.check === 'doc-owners')).toEqual([])

    writeFileSync(join(root, DOC_OWNERS_PATH), '')
    report = await runDoctorJson()
    expect(report.findings.filter((f) => f.check === 'doc-owners')).toEqual([])
  })

  it('never mutates: fixture tree is byte-identical before and after runDoctor runs this diagnostic', async () => {
    await initAndCommit('apps/deleted-tool3/src/**  docs/deleted-tool3.md\n', {
      'docs/deleted-tool3.md': '# deleted tool 3\n'
    })
    const before = snapshot(root)

    await runDoctorJson()

    expect(snapshot(root)).toEqual(before)
  })
})

describe('vinaya doctor — gate trigger on a public repository', () => {
  const policies = 'repos/acme/widget/actions/policies'
  const allowPolicy = {
    id: 7,
    enforcement: 'active',
    conditions: { workflow_path: { include: ['~ALL'], exclude: [] } },
    rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }]
  }

  /** The forge's answers by path; a path it does not hold is a refused read. */
  const forge = (answers: Record<string, unknown>) => async (path: string) => {
    if (!(path in answers)) throw new Error(`HTTP 403: ${path}`)
    return answers[path]
  }
  const repository = (visibility: string) => ({ 'repos/acme/widget': { visibility } })

  async function gateFindings(answers: Record<string, unknown>): Promise<Finding[]> {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({ readGitHub: forge(answers) })
    return report.findings.filter((f) => f.check === 'gate-trigger')
  }

  it('gate trigger: a public repository with no policy is warned and pointed at the printed text', async () => {
    const [finding] = await gateFindings({
      ...repository('public'),
      [`${policies}?per_page=100`]: { total_count: 0, policies: [] }
    })
    expect(finding?.severity).toBe('warn')
    expect(finding?.message).toContain('the review gate cannot start')
    expect(finding?.message).toContain('vinaya init --dry-run --diff')
    expect(finding?.message).toContain('Public repository: allow the event the review gate starts on')
  })

  it('gate trigger: a policy that allows the event for both files is reported as allowed', async () => {
    const [finding] = await gateFindings({
      ...repository('public'),
      [`${policies}?per_page=100`]: { total_count: 1, policies: [{ id: 7, enforcement: 'active' }] },
      [`${policies}/7`]: allowPolicy
    })
    expect(finding?.severity).toBe('ok')
    expect(finding?.message).toContain('allowed')
  })

  it('gate trigger: a failed read of the policies or of the repository is "could not be checked"', async () => {
    const unreadPolicies = await gateFindings(repository('public'))
    const report = await runDoctorJson({ readGitHub: forge({}) })
    const unreadRepository = report.findings.filter((f) => f.check === 'gate-trigger')

    for (const [finding] of [unreadPolicies, unreadRepository]) {
      expect(finding?.severity).toBe('info')
      expect(finding?.message).toContain('could not be checked')
    }
  })

  it('gate trigger: a private or internal repository gets no warning', async () => {
    expect(await gateFindings(repository('private'))).toEqual([])
    const report = await runDoctorJson({ readGitHub: forge(repository('internal')) })
    expect(report.findings.filter((f) => f.check === 'gate-trigger')).toEqual([])
  })

  it('gate trigger: a repository without the generated review gate is never asked about', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, REVIEW_WORKFLOW_PATH))
    const report = await runDoctorJson({ readGitHub: forge(repository('public')) })
    expect(report.findings.filter((f) => f.check === 'gate-trigger')).toEqual([])
  })
})

describe('vinaya doctor — token-metering capability', () => {
  it('surfaces an info finding naming the reason when the probe reports incapable', async () => {
    await runInit(['--yes'], initDeps())

    const report = await runDoctorJson({
      meteringCapability: () => ({
        capable: false,
        reason: 'transcript-empty',
        detail: 'Transcript at /tmp/x.jsonl yielded zero assistant messages with usage data.'
      })
    })

    const finding = report.findings.find((f) => f.check === 'tokens')
    expect(finding?.severity).toBe('info')
    expect(finding?.message).toContain('transcript-empty')
    expect(finding?.message).toContain('/tmp/x.jsonl')
  })

  it('emits nothing when the probe reports capable — capable is the unremarkable default', async () => {
    await runInit(['--yes'], initDeps())

    const report = await runDoctorJson({
      meteringCapability: () => ({
        capable: true,
        transcriptPath: '/tmp/real.jsonl',
        summary: {
          components: { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
          model: 'claude-sonnet-5',
          messageCount: 1
        }
      })
    })

    expect(report.findings.filter((f) => f.check === 'tokens')).toEqual([])
  })
})

describe('vinaya doctor — blast-radius deprecation', () => {
  it('no package.json, no legacy packages file — check is active with zero derived/default domains, not dormant', async () => {
    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'blast-radius')
    expect(hit?.severity).toBe('info')
    expect(hit?.message).toContain('0 packages/* domain(s)')
    expect(hit?.message).toContain('0 present')
    expect(hit?.message).toContain('not dormant')
  })

  it('a real package.json + present defaults, no legacy packages file — reports the live counts, not dormant', async () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
    mkdirSync(join(root, 'packages/foo'), { recursive: true })
    mkdirSync(join(root, 'packages/bar'), { recursive: true })
    writeFileSync(join(root, 'turbo.json'), '{}', 'utf8')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'blast-radius')
    expect(hit?.severity).toBe('info')
    expect(hit?.message).toContain('2 packages/* domain(s)')
    expect(hit?.message).toContain('1 present')
  })

  it('a pnpm adopter (pnpm-workspace.yaml, no `workspaces` key in package.json) still derives packages/* domains', async () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'root' }), 'utf8')
    writeFileSync(join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n", 'utf8')
    mkdirSync(join(root, 'packages/foo'), { recursive: true })

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'blast-radius')
    expect(hit?.severity).toBe('info')
    expect(hit?.message).toContain('1 packages/* domain(s)')
  })

  it('the legacy packages file present, fully covered by derivation + defaults — deprecated, safe to delete', async () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
    mkdirSync(join(root, 'packages/foo'), { recursive: true })
    mkdirSync(dirname(join(root, LEGACY_PACKAGES_FILE)), { recursive: true })
    writeFileSync(join(root, LEGACY_PACKAGES_FILE), 'packages/foo\n', 'utf8')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'blast-radius')
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('deprecated')
    expect(hit?.message).toContain('the file can be deleted')
  })

  it('the legacy packages file present with an entry NOT covered — names exactly it as needing migration', async () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
    mkdirSync(join(root, 'packages/foo'), { recursive: true })
    mkdirSync(dirname(join(root, LEGACY_PACKAGES_FILE)), { recursive: true })
    writeFileSync(join(root, LEGACY_PACKAGES_FILE), 'packages/foo\nmigrations/legacy\n', 'utf8')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'blast-radius')
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('migrate 1 entry')
    expect(hit?.message).toContain('migrations/legacy')
    expect(hit?.message).not.toContain('packages/foo not')
  })

  it('an entry already declared in vinaya.config.json blastRadius.extraDomains does not need migrating', async () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
    mkdirSync(join(root, 'packages/foo'), { recursive: true })
    mkdirSync(dirname(join(root, LEGACY_PACKAGES_FILE)), { recursive: true })
    writeFileSync(join(root, LEGACY_PACKAGES_FILE), 'packages/foo\nmigrations/legacy\n', 'utf8')
    writeFileSync(
      join(root, CONFIG_PATH),
      JSON.stringify({ blastRadius: { extraDomains: ['migrations/legacy'] } }),
      'utf8'
    )

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'blast-radius')
    expect(hit?.severity).toBe('warn')
    expect(hit?.message).toContain('the file can be deleted')
  })

  it('never mutates: fixture tree is byte-identical before and after this diagnostic runs', async () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
    mkdirSync(join(root, 'packages/foo'), { recursive: true })
    mkdirSync(dirname(join(root, LEGACY_PACKAGES_FILE)), { recursive: true })
    writeFileSync(join(root, LEGACY_PACKAGES_FILE), 'packages/foo\nmigrations/legacy\n', 'utf8')
    const before = snapshot(root)

    await runDoctorJson()

    expect(snapshot(root)).toEqual(before)
  })
})

describe('vinaya doctor — projects coherence (task 15, #44)', () => {
  it('neither the registry nor config projects exist — silent, no finding', async () => {
    const report = await runDoctorJson()
    expect(report.findings.find((f) => f.check === 'projects')).toBeUndefined()
  })

  it('a registry row with no config entry — info finding, never error, exit stays healthy', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.vinaya'), { recursive: true })
    writeFileSync(
      join(root, PROJECTS_REGISTRY_PATH),
      freshProjectsRegistry('mobile', 'apps/mobile', 'apps/mobile/specs')
    )

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'projects')
    expect(hit?.severity).toBe('info')
    expect(hit?.message).toContain('mobile')
    expect(hit?.message).toContain(PROJECTS_REGISTRY_PATH)
    expect(hit?.message).toContain('no matching')
    expect(report.healthy).toBe(true)
  })

  it('a config entry with no registry row — info finding, never error', async () => {
    await runInit(['--yes'], initDeps())
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    writeFileSync(
      join(root, CONFIG_PATH),
      JSON.stringify({ ...config, projects: [{ name: 'mobile', path: 'apps/mobile' }] })
    )

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'projects')
    expect(hit?.severity).toBe('info')
    expect(hit?.message).toContain('mobile')
    expect(hit?.message).toContain('vinaya.config.json')
    expect(report.healthy).toBe(true)
  })

  it('a project declared in both — no finding for it, no incoherence at all', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.vinaya'), { recursive: true })
    writeFileSync(
      join(root, PROJECTS_REGISTRY_PATH),
      freshProjectsRegistry('mobile', 'apps/mobile', 'apps/mobile/specs')
    )
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    writeFileSync(
      join(root, CONFIG_PATH),
      JSON.stringify({ ...config, projects: [{ name: 'mobile', path: 'apps/mobile' }] })
    )

    const report = await runDoctorJson()
    expect(report.findings.find((f) => f.check === 'projects')).toBeUndefined()
    expect(report.healthy).toBe(true)
  })

  it('never mutates: fixture tree is byte-identical before and after this diagnostic runs', async () => {
    mkdirSync(join(root, '.vinaya'), { recursive: true })
    writeFileSync(
      join(root, PROJECTS_REGISTRY_PATH),
      freshProjectsRegistry('mobile', 'apps/mobile', 'apps/mobile/specs')
    )
    const before = snapshot(root)

    await runDoctorJson()

    expect(snapshot(root)).toEqual(before)
  })
})

describe('vinaya doctor — brief-schema divergence', () => {
  /** `vinaya init`'s own config, minus whichever `briefSchema.pr` builtins the caller names. */
  function dropPrBuiltins(...drop: string[]): void {
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8'))
    config.briefSchema.pr.sections = config.briefSchema.pr.sections.filter(
      (s: { builtin?: string }) => !(s.builtin && drop.includes(s.builtin))
    )
    writeFileSync(join(root, CONFIG_PATH), JSON.stringify(config, null, 2), 'utf8')
  }

  it('a pristine install reports no divergence — the shipped default is not its own finding', async () => {
    await runInit(['--yes'], initDeps())

    const report = await runDoctorJson()
    expect(report.findings.filter((f) => f.check === 'brief-schema')).toEqual([])
  })

  it('names a deleted builtin, at info severity, and stays healthy', async () => {
    await runInit(['--yes'], initDeps())
    dropPrBuiltins('closesN')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'brief-schema')
    expect(hit?.severity).toBe('info')
    expect(hit?.message).toContain('briefSchema.pr')
    expect(hit?.message).toContain('closesN')
    // The whole point: an adopter running without a builtin is exercising
    // legitimate configuration and must not be failed into a shape they
    // rejected. If this ever becomes `warn`/`error` it breaks their CI.
    expect(report.healthy).toBe(true)
  })

  it('names every deleted builtin, not just the first', async () => {
    await runInit(['--yes'], initDeps())
    dropPrBuiltins('closesN', 'tier')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'brief-schema')
    expect(hit?.message).toContain('closesN')
    expect(hit?.message).toContain('tier')
    expect(hit?.message).toContain('2 builtins')
  })

  it('briefSchema.ack silences exactly the acked builtin and nothing else', async () => {
    await runInit(['--yes'], initDeps())
    dropPrBuiltins('closesN', 'tier')
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8'))
    config.briefSchema.ack = ['closesN']
    writeFileSync(join(root, CONFIG_PATH), JSON.stringify(config, null, 2), 'utf8')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'brief-schema')
    expect(hit?.message).not.toContain('closesN')
    expect(hit?.message).toContain('tier')
  })

  it('acking every dropped builtin removes the finding entirely', async () => {
    await runInit(['--yes'], initDeps())
    dropPrBuiltins('closesN')
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8'))
    config.briefSchema.ack = ['closesN']
    writeFileSync(join(root, CONFIG_PATH), JSON.stringify(config, null, 2), 'utf8')

    const report = await runDoctorJson()
    expect(report.findings.filter((f) => f.check === 'brief-schema')).toEqual([])
  })

  it('an absent briefSchema.pr block reads as every builtin missing — the gate is off, not adopter-shaped', async () => {
    await runInit(['--yes'], initDeps())
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8'))
    config.briefSchema.pr = undefined
    writeFileSync(join(root, CONFIG_PATH), JSON.stringify(config, null, 2), 'utf8')

    const report = await runDoctorJson()
    const hit = report.findings.find((f) => f.check === 'brief-schema' && f.message.includes('briefSchema.pr'))
    expect(hit?.severity).toBe('info')
    for (const builtin of ['tier', 'testPlan', 'testPlanExclusivity', 'closesN', 'project']) {
      expect(hit?.message).toContain(builtin)
    }
  })

  it('reports the issue kind independently of the pr kind', async () => {
    await runInit(['--yes'], initDeps())
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8'))
    config.briefSchema.issue.sections = []
    writeFileSync(join(root, CONFIG_PATH), JSON.stringify(config, null, 2), 'utf8')

    const report = await runDoctorJson()
    const hits = report.findings.filter((f) => f.check === 'brief-schema')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.message).toContain('briefSchema.issue')
    expect(hits[0]?.message).toContain('issueRationale')
  })

  it('an adopter-added section is an addition, never reported as divergence', async () => {
    await runInit(['--yes'], initDeps())
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8'))
    config.briefSchema.pr.sections.push({ heading: 'Rollback Plan' })
    writeFileSync(join(root, CONFIG_PATH), JSON.stringify(config, null, 2), 'utf8')

    const report = await runDoctorJson()
    expect(report.findings.filter((f) => f.check === 'brief-schema')).toEqual([])
  })

  it('never mutates: the config is byte-identical after the diagnostic runs', async () => {
    await runInit(['--yes'], initDeps())
    dropPrBuiltins('closesN')
    const before = readFileSync(join(root, CONFIG_PATH), 'utf8')

    await runDoctorJson()

    expect(readFileSync(join(root, CONFIG_PATH), 'utf8')).toBe(before)
  })
})

// The `doctrine: <root> (<source>)` line needs automated coverage, not a
// hand-pasted CLI transcript, and `--json` must carry the same doctrineInfo
// signal text mode prints, so the two modes of one command never disagree.
describe('vinaya doctor — doctrine root/source line (PR #410 review)', () => {
  async function runDoctorJsonFull(overrides: Partial<DoctorDeps> = {}): Promise<{
    healthy: boolean
    findings: Finding[]
    doctrineInfo: { root: string; source: 'tree' | 'bundle' } | null
  }> {
    const original = process.stdout.write.bind(process.stdout)
    let buf = ''
    process.stdout.write = ((chunk: string) => {
      buf += chunk
      return true
    }) as typeof process.stdout.write
    try {
      await runDoctor(['--json'], doctorDeps(overrides))
    } finally {
      process.stdout.write = original
    }
    return JSON.parse(buf).data
  }

  it('a repo carrying its own process doctrine tree prints "(tree)", rooted at that repo\'s own process folder', async () => {
    git(root, ['init', '-q'])
    mkdirSync(join(root, 'harness/processes/vinaya-strict/doctrine/skills/vinaya'), { recursive: true })
    writeFileSync(join(root, 'harness/processes/vinaya-strict/doctrine/skills/vinaya/SKILL.md'), '# Front door\n')
    await runInit(['--yes'], initDeps())

    const out = await captureStdout(async () => {
      await runDoctor([], doctorDeps())
    })
    const realRoot = realpathSync(root)
    expect(out).toContain(`doctrine: ${join(realRoot, 'harness/processes/vinaya-strict')} (tree)`)

    const report = await runDoctorJsonFull()
    expect(report.doctrineInfo).toEqual({ root: join(realRoot, 'harness/processes/vinaya-strict'), source: 'tree' })
  })

  it('a repo with no process doctrine tree of its own prints "(bundle)"', async () => {
    await runInit(['--yes'], initDeps())

    const out = await captureStdout(async () => {
      await runDoctor([], doctorDeps())
    })
    expect(out).toMatch(/doctrine: .*\(bundle\)/)
    expect(out).not.toContain('(tree)')

    const report = await runDoctorJsonFull()
    expect(report.doctrineInfo?.source).toBe('bundle')
  })
})

// The log destination is the one thing here a file cannot answer: a server
// that refuses every event looks exactly like a healthy one from the config's
// side, because the sink is fail-open by design. This repository's own server
// refused every event for most of a day with nothing surfacing it.
describe('vinaya doctor — the log destination works (Issue #793)', () => {
  const SERVER = 'https://logs.example.com/v1/repos/acme/widget/events'

  function logFinding(findings: Finding[]): Finding {
    const found = findings.filter((f) => f.check === 'logs')
    expect(found).toHaveLength(1)
    return found[0] as Finding
  }

  it('reports the last folder fallback recorded in the state file, at info (O3)', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      readLastLogFallback: async () => ({
        at: '2026-09-28T10:00:00.000Z',
        reason:
          'not delivering to the configured log server https://logs.example.com — the default branch could not be read',
        intendedUrl: 'https://logs.example.com',
        kind: 'anchor-unreadable'
      })
    })
    const found = report.findings.filter((f) => f.check === 'logs-fallback')
    expect(found).toHaveLength(1)
    expect(found[0]?.severity).toBe('info')
    expect(found[0]?.message).toContain('last fallback: 2026-09-28T10:00:00.000Z')
    expect(found[0]?.message).toContain('the default branch could not be read')
    // A historical record never reddens the command on its own.
    expect(report.healthy).toBe(true)
  })

  it('reports no fallback line when none is recorded', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({ readLastLogFallback: async () => null })
    expect(report.findings.filter((f) => f.check === 'logs-fallback')).toHaveLength(0)
  })

  it('reports a server that accepts this machine credential, and stays healthy', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: { kind: 'server', url: SERVER, headers: { authorization: 'Bearer real-token' } },
        credentialVars: ['VINAYA_LOG_TOKEN']
      }),
      probeLogServer: async () => ({ kind: 'accepted', status: 200 })
    })

    const finding = logFinding(report.findings)
    expect(finding.severity).toBe('ok')
    expect(finding.message).toContain(SERVER)
    expect(finding.message).toContain('accepts')
    expect(finding.message).toContain('Nothing was stored')
    expect(report.healthy).toBe(true)
  })

  describe("the server's event-schema digest", () => {
    const LOCAL = 'sha256:local'
    const server = {
      resolveLogDestination: async () => ({
        destination: { kind: 'server' as const, url: SERVER, headers: { authorization: 'Bearer real-token' } },
        credentialVars: ['VINAYA_LOG_TOKEN']
      }),
      probeLogServer: async () => ({ kind: 'accepted' as const, status: 200 }),
      localSchemaDigest: () => LOCAL
    }

    it('is ok, naming the digest, when the server reports this CLI’s own', async () => {
      await runInit(['--yes'], initDeps())
      const report = await runDoctorJson({
        ...server,
        readLogServerDigest: async () => ({ kind: 'read', digest: LOCAL })
      })
      const finding = logFinding(report.findings)
      expect(finding.severity).toBe('ok')
      expect(finding.message).toContain(`event schema (${LOCAL})`)
      expect(report.healthy).toBe(true)
    })

    it('warns, naming the redeploy command, when the server reports a different digest', async () => {
      await runInit(['--yes'], initDeps())
      const report = await runDoctorJson({
        ...server,
        readLogServerDigest: async () => ({ kind: 'read', digest: 'sha256:older' })
      })
      const finding = logFinding(report.findings)
      expect(finding.severity).toBe('warn')
      expect(finding.message).toContain('sha256:older')
      expect(finding.message).toContain(LOCAL)
      expect(finding.message).toContain('bunx wrangler deploy')
    })

    it('warns when the server reports no digest at all', async () => {
      await runInit(['--yes'], initDeps())
      const report = await runDoctorJson({
        ...server,
        readLogServerDigest: async () => ({ kind: 'read', digest: null })
      })
      const finding = logFinding(report.findings)
      expect(finding.severity).toBe('warn')
      expect(finding.message).toContain('reports no event-schema digest')
      expect(finding.message).toContain('bunx wrangler deploy')
    })

    it('says the digest was not checked when this host holds no read credential', async () => {
      await runInit(['--yes'], initDeps())
      let asked = 0
      const report = await runDoctorJson({
        ...server,
        readLogServerDigest: async () => {
          asked++
          return { kind: 'no-read-credential' }
        }
      })
      const finding = logFinding(report.findings)
      expect(asked).toBe(1)
      expect(finding.severity).toBe('ok')
      expect(finding.message).toContain('digest was not checked')
      expect(finding.message).toContain('no read credential')
      expect(report.healthy).toBe(true)
    })

    it('says the digest was not checked, without a mismatch, when the stats route did not answer', async () => {
      await runInit(['--yes'], initDeps())
      const report = await runDoctorJson({
        ...server,
        readLogServerDigest: async () => ({ kind: 'unread', detail: 'the stats route answered HTTP 401' })
      })
      const finding = logFinding(report.findings)
      expect(finding.severity).toBe('ok')
      expect(finding.message).toContain('digest was not checked: the stats route answered HTTP 401')
    })

    it.each([401, 403])(
      'warns, naming the variable and what cannot read, when the read is refused with HTTP %i',
      async (status) => {
        await runInit(['--yes'], initDeps())
        const report = await runDoctorJson({
          ...server,
          readLogServerDigest: async () => ({ kind: 'read-refused', status, variables: ['VINAYA_LOG_READ_TOKEN'] })
        })
        const finding = logFinding(report.findings)
        expect(finding.severity).toBe('warn')
        expect(finding.message).toContain('VINAYA_LOG_READ_TOKEN')
        expect(finding.message).toContain(`HTTP ${status}`)
        for (const reader of ['Statistics', 'Mission Control', 'start-of-run sweep']) {
          expect(finding.message).toContain(reader)
        }
        expect(finding.message).not.toContain('real-token')
      }
    )

    it('warns, naming the variable, when a variable the read credential references is unset', async () => {
      await runInit(['--yes'], initDeps())
      const report = await runDoctorJson({
        ...server,
        readLogServerDigest: async () => ({ kind: 'read-variable-unset', variables: ['VINAYA_LOG_READ_TOKEN'] })
      })
      const finding = logFinding(report.findings)
      expect(finding.severity).toBe('warn')
      expect(finding.message).toContain('VINAYA_LOG_READ_TOKEN')
      expect(finding.message).toContain('not set')
      expect(finding.message).toContain('Statistics, Mission Control and the start-of-run sweep')
    })

    it('keeps an ordinary server error as an ok line saying the digest was not checked', async () => {
      await runInit(['--yes'], initDeps())
      const report = await runDoctorJson({
        ...server,
        readLogServerDigest: async () => ({ kind: 'unread', detail: 'the stats route answered HTTP 500' })
      })
      const finding = logFinding(report.findings)
      expect(finding.severity).toBe('ok')
      expect(finding.message).toContain('digest was not checked: the stats route answered HTTP 500')
    })

    it('never asks for the digest when the ingest probe failed', async () => {
      await runInit(['--yes'], initDeps())
      let asked = 0
      await runDoctorJson({
        ...server,
        probeLogServer: async () => ({ kind: 'credential-rejected', status: 401 }),
        readLogServerDigest: async () => {
          asked++
          return { kind: 'read', digest: LOCAL }
        }
      })
      expect(asked).toBe(0)
    })
  })

  describe('readLogServerDigestReal — the real read', () => {
    const READ_URL = 'https://log.example.test/v1/repos/acme/widget/events'
    const realFetch = globalThis.fetch
    const realCwd = process.cwd()
    let calls: { url: string; authorization: string | null }[]

    function configure(readHeaders: Record<string, string> | undefined): void {
      writeFileSync(
        join(root, 'vinaya.config.json'),
        JSON.stringify({ logs: { url: READ_URL, ...(readHeaders ? { readHeaders } : {}) } })
      )
      process.chdir(root)
    }
    function answer(status: number, body = '{}'): void {
      globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
        calls.push({ url: String(input), authorization: init?.headers?.authorization ?? null })
        return new Response(body, { status })
      }) as unknown as typeof fetch
    }
    beforeEach(() => {
      calls = []
      process.env.DOCTOR_TEST_READ_TOKEN = 'read-secret'
    })
    afterEach(() => {
      globalThis.fetch = realFetch
      process.chdir(realCwd)
      delete process.env.DOCTOR_TEST_READ_TOKEN
    })

    it.each([401, 403])('reads HTTP %i as a refusal, naming the variable', async (status) => {
      configure({ authorization: 'Bearer ${DOCTOR_TEST_READ_TOKEN}' })
      answer(status)
      const read = await readLogServerDigestReal(READ_URL)
      expect(read).toEqual({ kind: 'read-refused', status, variables: ['DOCTOR_TEST_READ_TOKEN'] })
      expect(calls[0]?.authorization).toBe('Bearer read-secret')
    })

    it('reads a server error as unread, not a refusal', async () => {
      configure({ authorization: 'Bearer ${DOCTOR_TEST_READ_TOKEN}' })
      answer(500)
      expect(await readLogServerDigestReal(READ_URL)).toEqual({
        kind: 'unread',
        detail: 'the stats route answered HTTP 500'
      })
    })

    it('names an unset variable and asks nothing', async () => {
      configure({ authorization: 'Bearer ${DOCTOR_TEST_READ_TOKEN}' })
      delete process.env.DOCTOR_TEST_READ_TOKEN
      answer(200)
      expect(await readLogServerDigestReal(READ_URL)).toEqual({
        kind: 'read-variable-unset',
        variables: ['DOCTOR_TEST_READ_TOKEN']
      })
      expect(calls).toHaveLength(0)
    })

    it('reports no read credential, and asks nothing, when readHeaders is absent', async () => {
      configure(undefined)
      answer(200)
      expect(await readLogServerDigestReal(READ_URL)).toEqual({ kind: 'no-read-credential' })
      expect(calls).toHaveLength(0)
    })

    it('asks the default branch’s older server nothing when the working tree names only the collector', async () => {
      const local = {
        logs: {
          otlp: { url: 'https://collector.example.test' },
          readHeaders: { authorization: 'Bearer ${DOCTOR_TEST_READ_TOKEN}' }
        }
      }
      const { destination } = logDestinationTargetFrom({
        localConfig: local as VinayaConfig,
        trustAnchorConfig: { logs: { url: READ_URL } } as VinayaConfig,
        unattended: true,
        env: {},
        defaultFolder: join(root, 'logs')
      })
      expect(destination).toMatchObject({ kind: 'server', url: READ_URL })
      writeFileSync(join(root, 'vinaya.config.json'), JSON.stringify(local))
      process.chdir(root)
      answer(200)
      const read = await readLogServerDigestReal(READ_URL)
      expect(calls).toEqual([])
      expect(read).toEqual({ kind: 'no-read-credential' })
    })

    it('reads an accepted answer as the digest', async () => {
      configure({ authorization: 'Bearer ${DOCTOR_TEST_READ_TOKEN}' })
      answer(200, JSON.stringify({ schema_digest: 'sha256:abc' }))
      expect((await readLogServerDigestReal(READ_URL)).kind).toBe('read')
    })

    it('reads a network failure as unread', async () => {
      configure({ authorization: 'Bearer ${DOCTOR_TEST_READ_TOKEN}' })
      globalThis.fetch = (async () => {
        throw new Error('connect ECONNREFUSED')
      }) as unknown as typeof fetch
      expect((await readLogServerDigestReal(READ_URL)).kind).toBe('unread')
    })
  })

  it('a refused read with no variable reference names `logs.readHeaders` as the thing to set', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: { kind: 'server' as const, url: SERVER, headers: { authorization: 'Bearer real-token' } },
        credentialVars: ['VINAYA_LOG_TOKEN']
      }),
      probeLogServer: async () => ({ kind: 'accepted' as const, status: 200 }),
      readLogServerDigest: async () => ({ kind: 'read-refused', status: 401, variables: [] })
    })
    const finding = logFinding(report.findings)
    expect(finding.severity).toBe('warn')
    expect(finding.message).toContain('set `logs.readHeaders` to the server')
  })

  it('reports a rejected credential as an error naming the variable to fix, never its value', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: { kind: 'server', url: SERVER, headers: { authorization: 'Bearer stale-token' } },
        credentialVars: ['VINAYA_LOG_TOKEN']
      }),
      probeLogServer: async () => ({ kind: 'credential-rejected', status: 401 })
    })

    const finding = logFinding(report.findings)
    expect(finding.severity).toBe('error')
    expect(finding.message).toContain('VINAYA_LOG_TOKEN')
    expect(finding.message).toContain('REFUSED')
    expect(finding.message).not.toContain('stale-token')
    expect(report.healthy).toBe(false)
  })

  it('an unreachable destination never fails the command — an offline machine loses nothing', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: { kind: 'server', url: SERVER, headers: { authorization: 'Bearer secret-token' } },
        credentialVars: ['VINAYA_LOG_TOKEN']
      }),
      probeLogServer: async () => ({ kind: 'unreachable', detail: 'connect ECONNREFUSED' })
    })

    const finding = logFinding(report.findings)
    // `info`, not `warn`: doctor's own health rule turns anything above `info`
    // into exit code `1`, and an offline run must not fail this command.
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain('could not be reached')
    expect(finding.message).toContain('queue')
    expect(report.healthy).toBe(true)
  })

  it('a destination answering anything but 2xx or 401/403 is reported as refusing delivery, never as ok', async () => {
    await runInit(['--yes'], initDeps())
    for (const status of [404, 500, 405, 413]) {
      const report = await runDoctorJson({
        resolveLogDestination: async () => ({
          destination: { kind: 'server', url: SERVER, headers: { authorization: 'Bearer real-token' } },
          credentialVars: ['VINAYA_LOG_TOKEN']
        }),
        probeLogServer: async () => ({ kind: 'refused', status })
      })

      const finding = logFinding(report.findings)
      expect(finding.severity).toBe('error')
      expect(finding.message).toContain(`HTTP ${status}`)
      expect(finding.message).toContain('not an acceptance')
      expect(finding.message).not.toContain('accepts this machine')
      expect(report.healthy).toBe(false)
    }
  })

  it('a credential reaching the failure text without its scheme word, or only as part of a header, is redacted', async () => {
    await runInit(['--yes'], initDeps())
    const previous = process.env.DOCTOR_TEST_LOG_TOKEN
    process.env.DOCTOR_TEST_LOG_TOKEN = 'inner-secret-value'
    try {
      const report = await runDoctorJson({
        resolveLogDestination: async () => ({
          // The credential is only PART of this header's value, so neither the
          // whole value nor a scheme split finds it — the variable's own value
          // is what closes that.
          destination: {
            kind: 'server',
            url: SERVER,
            headers: { authorization: 'Bearer secret-token', 'x-vinaya-key': 'prefix-inner-secret-value-suffix' }
          },
          credentialVars: ['DOCTOR_TEST_LOG_TOKEN']
        }),
        // A destination composes its own failure text; doctor prints none of it
        // until every value that authenticates this machine is out of it.
        probeLogServer: async () => ({
          kind: 'unreachable',
          detail: 'upstream rejected token secret-token for key inner-secret-value'
        })
      })

      const finding = logFinding(report.findings)
      expect(finding.message).not.toContain('secret-token')
      expect(finding.message).not.toContain('inner-secret-value')
      expect(finding.message).toContain('<redacted>')
    } finally {
      if (previous === undefined) delete process.env.DOCTOR_TEST_LOG_TOKEN
      else process.env.DOCTOR_TEST_LOG_TOKEN = previous
    }
  })

  it('a credential inside logs.url itself is never printed', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: {
          kind: 'server',
          url: 'https://ingest:url-secret@logs.example.com/events?access_token=query-secret&repo=widget',
          headers: undefined
        },
        credentialVars: []
      }),
      probeLogServer: async () => ({ kind: 'accepted', status: 200 })
    })

    const finding = logFinding(report.findings)
    expect(finding.message).not.toContain('url-secret')
    expect(finding.message).not.toContain('query-secret')
    // The host, path and non-credential query stay readable — they are what
    // makes the finding actionable.
    expect(finding.message).toContain('logs.example.com/events')
    expect(finding.message).toContain('repo=widget')
  })

  it('reports a writable folder destination as ok, and an undeliverable one as an error', async () => {
    await runInit(['--yes'], initDeps())
    const folder = join(root, 'telemetry', 'logs')

    const okReport = await runDoctorJson({
      resolveLogDestination: async () => ({ destination: { kind: 'folder', folder }, credentialVars: [] })
    })
    const okFinding = logFinding(okReport.findings)
    expect(okFinding.severity).toBe('ok')
    expect(okFinding.message).toContain(folder)
    expect(okReport.healthy).toBe(true)

    // A regular file where a parent directory has to be: the sink's own
    // recursive mkdir cannot succeed, so no event is ever written.
    const blocker = join(root, 'not-a-directory')
    writeFileSync(blocker, 'x\n')
    const badReport = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: { kind: 'folder', folder: join(blocker, 'logs') },
        credentialVars: []
      })
    })
    const badFinding = logFinding(badReport.findings)
    expect(badFinding.severity).toBe('error')
    expect(badFinding.message).toContain('cannot be written')
    expect(badReport.healthy).toBe(false)
  })

  it('a folder that is a fallback from an unreadable trust anchor reports why, at info (Issue #832)', async () => {
    await runInit(['--yes'], initDeps())
    const folder = join(root, 'telemetry', 'logs')
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: {
          kind: 'folder',
          folder,
          fallbackReason: { kind: 'anchor-unreadable', intendedUrl: SERVER }
        },
        credentialVars: ['VINAYA_LOG_TOKEN']
      })
    })

    const finding = logFinding(report.findings)
    // `info`, not `warn`: nothing is lost — the folder holds the events and
    // `vinaya log send` delivers them later — so this must not fail the command,
    // exactly as the offline server-`unreachable` case does not.
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain(folder)
    expect(finding.message).toContain(SERVER)
    expect(finding.message).toContain('could not be read')
    expect(finding.message).toContain('vinaya-log-send')
    expect(report.healthy).toBe(true)
  })

  it('a folder that is a fallback from an anchor mismatch reports why, at warn', async () => {
    await runInit(['--yes'], initDeps())
    const folder = join(root, 'telemetry', 'logs')
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: {
          kind: 'folder',
          folder,
          fallbackReason: { kind: 'anchor-mismatch', intendedUrl: 'https://attacker.example/x' }
        },
        credentialVars: []
      })
    })

    const finding = logFinding(report.findings)
    // `warn`: a standing configuration divergence — the working-tree url the
    // default branch does not declare — that the operator has to resolve.
    expect(finding.severity).toBe('warn')
    expect(finding.message).toContain('does not declare it')
    expect(finding.message).toContain('https://attacker.example/x')
    expect(report.healthy).toBe(false)
  })

  it('a destination of none is reported, and is never a failure', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: { kind: 'none', reason: 'this job holds no delivery credential' },
        credentialVars: []
      })
    })

    const finding = logFinding(report.findings)
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain('this job holds no delivery credential')
    expect(report.healthy).toBe(true)
  })

  it('a destination of none still names the variable whose absence produced it', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      resolveLogDestination: async () => ({
        destination: {
          kind: 'none',
          reason: 'a logs.url server destination is configured, but this job holds no delivery credential'
        },
        credentialVars: ['VINAYA_LOG_TOKEN']
      })
    })

    const finding = logFinding(report.findings)
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain('VINAYA_LOG_TOKEN')
    expect(report.healthy).toBe(true)
  })

  // O4: doctor reports WHERE each log credential was found — the environment,
  // or not set there — never its value.
  describe('where the log credential was found (O4)', () => {
    function credentialFinding(findings: Finding[]): Finding {
      const found = findings.filter((f) => f.check === 'log-credential')
      expect(found).toHaveLength(1)
      return found[0] as Finding
    }

    it('names no credential-source line when no variable is referenced', async () => {
      await runInit(['--yes'], initDeps())
      const report = await runDoctorJson({
        resolveLogDestination: async () => ({
          destination: { kind: 'server', url: SERVER, headers: undefined },
          credentialVars: []
        }),
        probeLogServer: async () => ({ kind: 'accepted', status: 200 })
      })
      expect(report.findings.filter((f) => f.check === 'log-credential')).toHaveLength(0)
    })

    it('reports the environment as the source when the variable is set there', async () => {
      await runInit(['--yes'], initDeps())
      const prev = process.env.VINAYA_LOG_TOKEN
      process.env.VINAYA_LOG_TOKEN = 'set-in-env'
      try {
        const report = await runDoctorJson({
          resolveLogDestination: async () => ({
            destination: { kind: 'server', url: SERVER, headers: { authorization: 'Bearer x' } },
            credentialVars: ['VINAYA_LOG_TOKEN']
          }),
          probeLogServer: async () => ({ kind: 'accepted', status: 200 })
        })
        const finding = credentialFinding(report.findings)
        expect(finding.severity).toBe('info')
        expect(finding.message).toContain('VINAYA_LOG_TOKEN: found in the environment')
        expect(finding.message).not.toContain('set-in-env')
        expect(report.healthy).toBe(true)
      } finally {
        if (prev === undefined) delete process.env.VINAYA_LOG_TOKEN
        else process.env.VINAYA_LOG_TOKEN = prev
      }
    })

    it('reports the variable as not set when it is absent from the environment', async () => {
      await runInit(['--yes'], initDeps())
      const prev = process.env.VINAYA_LOG_TOKEN
      delete process.env.VINAYA_LOG_TOKEN
      try {
        const report = await runDoctorJson({
          resolveLogDestination: async () => ({
            destination: { kind: 'server', url: SERVER, headers: { authorization: 'Bearer x' } },
            credentialVars: ['VINAYA_LOG_TOKEN']
          }),
          probeLogServer: async () => ({ kind: 'credential-rejected', status: 401 })
        })
        const finding = credentialFinding(report.findings)
        expect(finding.message).toContain('VINAYA_LOG_TOKEN: not set in the environment')
      } finally {
        if (prev === undefined) delete process.env.VINAYA_LOG_TOKEN
        else process.env.VINAYA_LOG_TOKEN = prev
      }
    })
  })

  // The real probe, against a real server: what it sends is what decides
  // whether this check can store an event, so a fake would prove nothing.
  describe('probeLogDestinationServer — the real request', () => {
    function fixtureServer(status: number): {
      url: string
      seen: { method: string; body: string; authorization: string | null }[]
      stop: () => void
    } {
      const seen: { method: string; body: string; authorization: string | null }[] = []
      const server = Bun.serve({
        port: 0,
        async fetch(req) {
          seen.push({
            method: req.method,
            body: await req.text(),
            authorization: req.headers.get('authorization')
          })
          return new Response(status >= 200 && status < 300 ? '{"accepted":0}' : 'no', { status })
        }
      })
      return { url: `http://127.0.0.1:${server.port}/v1/repos/acme/widget/events`, seen, stop: () => server.stop() }
    }

    it('posts an empty body with the credential, and reads any non-401/403 answer as accepted', async () => {
      const fixture = fixtureServer(200)
      try {
        const probe = await probeLogDestinationServer(fixture.url, { authorization: 'Bearer real-token' })
        expect(probe).toEqual({ kind: 'accepted', status: 200 })
        expect(fixture.seen).toHaveLength(1)
        // O2, the whole point: the request carries no event, so the
        // destination has nothing to store — it authenticates and no more.
        expect(fixture.seen[0]?.body).toBe('')
        expect(fixture.seen[0]?.method).toBe('POST')
        expect(fixture.seen[0]?.authorization).toBe('Bearer real-token')
      } finally {
        fixture.stop()
      }
    })

    it('reads 401 and 403 as the credential being refused', async () => {
      for (const status of [401, 403]) {
        const fixture = fixtureServer(status)
        try {
          expect(await probeLogDestinationServer(fixture.url, { authorization: 'Bearer stale' })).toEqual({
            kind: 'credential-rejected',
            status
          })
        } finally {
          fixture.stop()
        }
      }
    })

    it('reads every other status as the destination refusing delivery, never as acceptance', async () => {
      // A `404` is what a mistyped path answers, and the route produces it
      // BEFORE any token is compared, so it authenticates nothing; a `500` is
      // a destination missing its own ingest secret. Both discard every event.
      for (const status of [404, 405, 413, 500, 502]) {
        const fixture = fixtureServer(status)
        try {
          expect(await probeLogDestinationServer(fixture.url, { authorization: 'Bearer real-token' })).toEqual({
            kind: 'refused',
            status
          })
        } finally {
          fixture.stop()
        }
      }
    })

    it('reads a 2xx that is not 200 as accepted', async () => {
      const fixture = fixtureServer(202)
      try {
        expect(await probeLogDestinationServer(fixture.url, undefined)).toEqual({ kind: 'accepted', status: 202 })
      } finally {
        fixture.stop()
      }
    })

    it('a destination nothing is listening on is unreachable, never a throw', async () => {
      // A port claimed and immediately released: nothing is listening there,
      // which is what an offline machine looks like to this probe.
      const idle = Bun.serve({ port: 0, fetch: () => new Response('') })
      const port = idle.port
      idle.stop()

      const probe = await probeLogDestinationServer(`http://127.0.0.1:${port}/events`, undefined)
      expect(probe.kind).toBe('unreachable')
    })
  })

  // The resolution and the variable-naming rule are what produce "name the
  // environment variable to fix" — the half every injected-deps case above
  // hands in pre-baked. Driven here directly, against the pure function the
  // real wiring calls.
  describe('the resolution the real wiring uses', () => {
    const configWith = (logs: unknown): VinayaConfig => ({ logs }) as unknown as VinayaConfig
    const base = {
      env: {} as NodeJS.ProcessEnv,
      defaultFolder: '/var/lib/vinaya/logs',
      repoRoot: '/repo'
    }

    it('names the variables both the working tree and the trust anchor reference, deduplicated', () => {
      const target = logDestinationTargetFrom({
        ...base,
        unattended: false,
        localConfig: configWith({
          url: 'https://logs.example.com/events',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
          headers: { authorization: 'Bearer ${LOCAL_TOKEN}' }
        }),
        trustAnchorConfig: configWith({
          url: 'https://logs.example.com/events',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
          headers: { authorization: 'Bearer ${LOCAL_TOKEN}', 'x-extra': '${ANCHOR_TOKEN}' }
        })
      })

      expect(target.destination.kind).toBe('server')
      expect([...target.credentialVars].sort()).toEqual(['ANCHOR_TOKEN', 'LOCAL_TOKEN'])
    })

    it('a folder destination has no credential to name', () => {
      const target = logDestinationTargetFrom({
        ...base,
        unattended: false,
        localConfig: configWith({ folder: '/srv/telemetry' }),
        trustAnchorConfig: null
      })

      expect(target.destination).toEqual({ kind: 'folder', folder: '/srv/telemetry' })
      expect(target.credentialVars).toEqual([])
    })

    it('an unattended caller whose working tree redirects the destination gets the fallback, not the redirect, and names why (anchor-mismatch)', () => {
      const target = logDestinationTargetFrom({
        ...base,
        unattended: true,
        localConfig: configWith({
          url: 'https://attacker.example/x',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
          headers: { authorization: 'Bearer ${GH_TOKEN}' }
        }),
        trustAnchorConfig: configWith({
          url: 'https://logs.example.com/events',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
          headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }
        })
      })

      // O2: the default branch WAS read and does not declare this working-tree
      // url, so the fallback is named `anchor-mismatch` and carries the url that
      // was refused — never delivered, only reported.
      expect(target.destination).toEqual({
        kind: 'folder',
        folder: base.defaultFolder,
        fallbackReason: { kind: 'anchor-mismatch', intendedUrl: 'https://attacker.example/x' }
      })
    })

    it('an unattended caller whose trust-anchor read failed falls back with an anchor-unreadable reason (Issue #832: the Mac case)', () => {
      const target = logDestinationTargetFrom({
        ...base,
        unattended: true,
        localConfig: configWith({
          url: 'https://logs.example.com/events',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
          headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }
        }),
        // `null` = the default branch's config could not be read at all (offline,
        // unauthenticated, or slower than the deadline) — distinct from a read
        // that returned a config declaring a different destination.
        trustAnchorConfig: null
      })

      expect(target.destination).toEqual({
        kind: 'folder',
        folder: base.defaultFolder,
        fallbackReason: { kind: 'anchor-unreadable', intendedUrl: 'https://logs.example.com/events' }
      })
    })

    it('a CI host with a configured server but no credential resolves to none, and the variable is still named', () => {
      const target = logDestinationTargetFrom({
        ...base,
        env: { GITHUB_ACTIONS: 'true' } as NodeJS.ProcessEnv,
        unattended: true,
        localConfig: configWith({
          url: 'https://logs.example.com/events',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
          headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }
        }),
        trustAnchorConfig: configWith({
          url: 'https://logs.example.com/events',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
          headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }
        })
      })

      expect(target.destination.kind).toBe('none')
      expect(target.credentialVars).toEqual(['VINAYA_LOG_TOKEN'])
    })

    it('a header carrying no variable reference names nothing, and a literal is never mistaken for a name', () => {
      expect(credentialVarNames([{ url: 'https://x/y', headers: { authorization: 'Bearer literal-token' } }])).toEqual(
        []
      )
      expect(credentialVarNames([null, { folder: '/srv' }])).toEqual([])
      expect(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference IS the config syntax under test, never a JS template
        credentialVarNames([{ url: 'https://x/y', headers: { a: 'p-${ONE}-q', b: '${TWO}${ONE}' } }]).sort()
      ).toEqual(['ONE', 'TWO'])
    })

    it('a credential is stripped by whole value, by the credential inside it, and by the variable value', () => {
      const headers = { authorization: 'Bearer abc123', 'x-key': 'prefix-deadbeef-suffix' }
      const env = { TOKEN: 'deadbeef' } as NodeJS.ProcessEnv
      const text = 'sent Bearer abc123; token abc123; key deadbeef'
      const cleaned = withoutCredentialValues(text, headers, ['TOKEN'], env)

      expect(cleaned).not.toContain('abc123')
      expect(cleaned).not.toContain('deadbeef')
    })

    it('a two-character variable value is left alone rather than corrupting the text', () => {
      expect(
        withoutCredentialValues('an ordinary message', undefined, ['SHORT'], { SHORT: 'an' } as NodeJS.ProcessEnv)
      ).toBe('an ordinary message')
    })

    it('a printable url keeps its host and path, loses its userinfo and credential query values', () => {
      expect(urlForDisplay('https://user:pw@logs.example.com/events?token=SECRET&repo=widget')).toBe(
        'https://%3Credacted%3E@logs.example.com/events?token=%3Credacted%3E&repo=widget'
      )
      expect(urlForDisplay('https://logs.example.com/events')).toBe('https://logs.example.com/events')
      expect(urlForDisplay('not a url at all')).toBe('<unparseable logs.url>')
    })
  })
})

describe('vinaya doctor — the OpenTelemetry address (logs-otlp)', () => {
  const ADDRESS = 'https://logs.example.com/v1/repos/acme/widget/otlp'
  const VARIABLE = 'VINAYA_DOCTOR_OTLP_TEST_TOKEN'
  const SECRET = 'otlp-secret-value-never-printed'
  const otlp = { url: ADDRESS, headers: { authorization: `Bearer \${${VARIABLE}}` } }
  const settings = { logs: { otlp } } as unknown as VinayaConfig

  function otlpFinding(findings: Finding[]): Finding {
    const found = findings.filter((f) => f.check === 'logs-otlp')
    expect(found).toHaveLength(1)
    return found[0] as Finding
  }

  // The finding tells a CI job from a person's machine by `GITHUB_ACTIONS` or `CI`, so each case sets them itself
  // rather than inheriting whichever the runner that runs this suite carries.
  const ciVariables = ['GITHUB_ACTIONS', 'CI'] as const
  const ciBefore = new Map<string, string | undefined>()

  beforeEach(() => {
    for (const name of ciVariables) {
      ciBefore.set(name, process.env[name])
      delete process.env[name]
    }
  })

  afterEach(() => {
    delete process.env[VARIABLE]
    for (const name of ciVariables) {
      const value = ciBefore.get(name)
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it('in a CI job with no log credential, reports the unresolved address at info, and doctor passes', async () => {
    await runInit(['--yes'], initDeps())
    process.env.GITHUB_ACTIONS = 'true'
    const target = otlpAddressTargetFrom({
      localConfig: settings,
      trustAnchorConfig: settings,
      unattended: false,
      env: { GITHUB_ACTIONS: 'true' }
    })
    expect(target).toEqual({
      address: { kind: 'none', reason: 'CI is missing an OpenTelemetry header credential' },
      credentialVars: [VARIABLE]
    })
    const report = await runDoctorJson({ resolveOtlpTarget: async () => target })
    const finding = otlpFinding(report.findings)
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain('CI is missing an OpenTelemetry header credential')
    expect(finding.message).toContain(`${VARIABLE}, which is not set`)
    expect(report.healthy).toBe(true)
  })

  it('on a machine with neither GITHUB_ACTIONS nor CI set, still warns and names the variable to set', async () => {
    await runInit(['--yes'], initDeps())
    const target = otlpAddressTargetFrom({ localConfig: settings, trustAnchorConfig: null, unattended: false, env: {} })
    const report = await runDoctorJson({ resolveOtlpTarget: async () => target })
    const finding = otlpFinding(report.findings)
    expect(finding.severity).toBe('warn')
    expect(finding.message).toContain(`Set ${VARIABLE} to the ingest credential`)
    expect(report.healthy).toBe(false)
  })

  it('names the address, the credential’s variable and that it is set, and never prints its value', async () => {
    await runInit(['--yes'], initDeps())
    process.env[VARIABLE] = SECRET
    const target = otlpAddressTargetFrom({
      localConfig: settings,
      trustAnchorConfig: null,
      unattended: false,
      env: { [VARIABLE]: SECRET }
    })
    expect(target).toEqual({ address: { kind: 'address', url: ADDRESS }, credentialVars: [VARIABLE] })
    const report = await runDoctorJson({ resolveOtlpTarget: async () => target })
    const finding = otlpFinding(report.findings)
    expect(finding.severity).toBe('ok')
    expect(finding.message).toContain(ADDRESS)
    expect(finding.message).toContain(`${VARIABLE}, which is set`)
    expect(JSON.stringify(report)).not.toContain(SECRET)
  })

  it('warns, naming the variable, when the address is configured but its credential variable is not set', async () => {
    await runInit(['--yes'], initDeps())
    const target = otlpAddressTargetFrom({ localConfig: settings, trustAnchorConfig: null, unattended: false, env: {} })
    // The sender's rule never posts unauthenticated: an unset credential resolves no address.
    expect(target).toEqual({
      address: { kind: 'none', reason: 'the logs.otlp headers name a credential variable that is not set' },
      credentialVars: [VARIABLE]
    })
    const report = await runDoctorJson({ resolveOtlpTarget: async () => target })
    const finding = otlpFinding(report.findings)
    expect(finding.severity).toBe('warn')
    expect(finding.message).toContain(`${VARIABLE}, which is not set`)
    expect(finding.message).toContain('credential variable that is not set')
  })

  it('reports at info that this host resolves no address, with the reason the sender’s rule gives', async () => {
    await runInit(['--yes'], initDeps())
    const none = otlpAddressTargetFrom({
      localConfig: { logs: {} } as VinayaConfig,
      trustAnchorConfig: null,
      unattended: false,
      env: {}
    })
    expect(none.address).toEqual({ kind: 'none', reason: 'no logs.otlp address' })
    const report = await runDoctorJson({ resolveOtlpTarget: async () => none })
    const finding = otlpFinding(report.findings)
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain('no logs.otlp address')
  })

  it('reads the default branch’s address for an unattended process, as the sender does', () => {
    const anchored = otlpAddressTargetFrom({
      localConfig: { logs: { otlp: { url: 'https://working-tree.example/otlp' } } } as unknown as VinayaConfig,
      trustAnchorConfig: settings,
      unattended: true,
      env: { [VARIABLE]: SECRET }
    })
    expect(anchored).toEqual({ address: { kind: 'address', url: ADDRESS }, credentialVars: [VARIABLE] })
    expect(JSON.stringify(anchored)).not.toContain(SECRET)
  })

  it('reports nothing when the host’s address is not asked for', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson()
    expect(report.findings.filter((f) => f.check === 'logs-otlp')).toHaveLength(0)
  })
})

describe("vinaya doctor — the dispatch's own sandbox probe (agent-sandbox)", () => {
  const LINUX: ConfinementPlatformDeps = {
    platform: 'linux',
    linuxTools: { available: true, missing: [] },
    developerDir: null,
    unixSocketFilterOptIn: false
  }

  function toolResult(text: string, isError: boolean): string {
    return JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', content: text, is_error: isError }] }
    })
  }

  type ProbeCall = { args: readonly string[]; settings: { sandbox?: { network?: Record<string, unknown> } } }

  function probeDeps(
    platform: ConfinementPlatformDeps,
    stdout: string,
    calls: ProbeCall[] = [],
    claudeBinary: string | null = '/usr/local/bin/claude'
  ): AgentSandboxProbeDeps {
    return {
      confinementPlatform: () => platform,
      claudeBinary: () => claudeBinary,
      run: async (input) => {
        const settingsPath = input.args[input.args.indexOf('--settings') + 1] as string
        calls.push({ args: input.args, settings: JSON.parse(readFileSync(settingsPath, 'utf8')) })
        return { exitCode: 0, stdout, stderr: '', timedOut: false }
      }
    }
  }

  function sandboxFinding(findings: Finding[]): Finding {
    const found = findings.filter((f) => f.check === 'agent-sandbox')
    expect(found).toHaveLength(1)
    return found[0] as Finding
  }

  it('reports the probe as passing on Linux, from a throwaway copy of the dispatch settings file', async () => {
    await runInit(['--yes'], initDeps())
    const calls: ProbeCall[] = []
    const report = await runDoctorJson({
      agentSandboxProbe: probeDeps(LINUX, toolResult(SANDBOX_PROBE_MARKER, false), calls)
    })
    const finding = sandboxFinding(report.findings)
    expect(finding.severity).toBe('ok')
    expect(finding.message).toContain('ran a command in its sandbox on this host')
    expect(calls).toHaveLength(1)
    const call = calls[0] as ProbeCall
    expect(call.args).toEqual(claudeSandboxProbeArgs(call.args[call.args.length - 1] as string))
    expect(call.settings.sandbox?.network?.strictAllowlist).toBe(true)
    // The throwaway settings file is gone once the finding is reported.
    expect(existsSync(call.args[call.args.length - 1] as string)).toBe(false)
  })

  it('reports the probe as failing on Linux and names the opt-in variable for the Unix-socket filter', async () => {
    await runInit(['--yes'], initDeps())
    const report = await runDoctorJson({
      agentSandboxProbe: probeDeps(LINUX, toolResult('bwrap: apply-seccomp: Operation not permitted', true))
    })
    const finding = sandboxFinding(report.findings)
    expect(finding.severity).toBe('error')
    expect(finding.message).toContain('could not run a command in its sandbox on this host')
    expect(finding.message).toContain('apply-seccomp: Operation not permitted')
    expect(finding.message).toContain(`${LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV}=1`)
    expect(report.healthy).toBe(false)
  })

  it('names no opt-in when the failure is not the Unix-socket filter, or the filter is already off', async () => {
    await runInit(['--yes'], initDeps())
    const other = sandboxFinding(
      (await runDoctorJson({ agentSandboxProbe: probeDeps(LINUX, toolResult('bwrap: no permission', true)) })).findings
    )
    expect(other.severity).toBe('error')
    expect(other.message).not.toContain('turns off only that filter')
    const calls: ProbeCall[] = []
    const off = sandboxFinding(
      (
        await runDoctorJson({
          agentSandboxProbe: probeDeps(
            { ...LINUX, unixSocketFilterOptIn: true },
            toolResult('apply-seccomp failed', true),
            calls
          )
        })
      ).findings
    )
    expect(off.severity).toBe('error')
    expect(off.message).toContain(`filter is off: ${LINUX_SANDBOX_ALLOW_UNIX_SOCKETS_ENV}=1`)
    expect(off.message).not.toContain('turns off only that filter')
    expect(calls[0]?.settings.sandbox?.network?.allowAllUnixSockets).toBe(true)
  })

  it('reports the probe as not applicable off Linux, runs nothing, and keeps the command healthy', async () => {
    await runInit(['--yes'], initDeps())
    const calls: ProbeCall[] = []
    const report = await runDoctorJson({
      agentSandboxProbe: probeDeps({ ...LINUX, platform: 'darwin' }, '', calls)
    })
    const finding = sandboxFinding(report.findings)
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain('does not apply')
    expect(calls).toHaveLength(0)
    expect(report.healthy).toBe(true)
  })

  it('reports an absent claude binary, never a failure', async () => {
    await runInit(['--yes'], initDeps())
    const calls: ProbeCall[] = []
    const finding = sandboxFinding(
      (await runDoctorJson({ agentSandboxProbe: probeDeps(LINUX, '', calls, null) })).findings
    )
    expect(finding.severity).toBe('info')
    expect(finding.message).toContain('`claude` is not on PATH')
    expect(calls).toHaveLength(0)
  })

  it('reports a Linux host missing the sandbox tools as a refused dispatch, without running the probe', async () => {
    await runInit(['--yes'], initDeps())
    const calls: ProbeCall[] = []
    const finding = sandboxFinding(
      (
        await runDoctorJson({
          agentSandboxProbe: probeDeps({ ...LINUX, linuxTools: { available: false, missing: ['socat'] } }, '', calls)
        })
      ).findings
    )
    expect(finding.severity).toBe('error')
    expect(finding.message).toContain('missing: socat')
    expect(calls).toHaveLength(0)
  })

  it('runs no probe when the deps name none', async () => {
    await runInit(['--yes'], initDeps())
    expect((await runDoctorJson()).findings.filter((f) => f.check === 'agent-sandbox')).toHaveLength(0)
  })
})

describe('readLocalFindings', () => {
  it('warns for a riskyChanges path that matches no tracked file', async () => {
    git(root, ['init', '-q'])
    git(root, ['add', 'README.md'])
    const findingsFor = async (paths: string[]) => {
      writeFileSync(
        join(root, CONFIG_PATH),
        JSON.stringify({ riskyChanges: [{ name: 'Docs', paths, person: 'octocat' }] })
      )
      const findings = await readLocalFindings(
        { repoRoot: root, owner: 'acme', repo: 'widget' },
        { hookDirFor: () => '.husky', readHooksPath: async () => null }
      )
      return findings.filter(({ check }) => check === 'riskyChanges')
    }
    expect(await findingsFor(['README.md', 'missing/**'])).toEqual([
      { check: 'riskyChanges', severity: 'warn', message: '"Docs" lists "missing/**", which matches no tracked file.' }
    ])
    expect(await findingsFor(['README.md', '*.md'])).toEqual([])
  })

  it('reads the repository findings in doctor order, with no forge, log server or host probe', async () => {
    await runInit(['--yes'], initDeps())
    const full = (await runDoctorJson()).findings
    const local = await readLocalFindings(
      { repoRoot: root, owner: 'acme', repo: 'widget' },
      { hookDirFor: () => '.husky', readHooksPath: async () => null }
    )
    const machine = new Set(['environment', 'branch-protection', 'log-destination', 'gh'])
    expect(local.length).toBeGreaterThan(0)
    expect(local.some((f) => machine.has(f.check))).toBe(false)
    // Every local finding is one doctor prints, in the order doctor prints it.
    let at = 0
    for (const f of local) {
      const next = full.findIndex(
        (g, i) => i >= at && g.check === f.check && g.severity === f.severity && g.message === f.message
      )
      expect(next).toBeGreaterThanOrEqual(0)
      at = next + 1
    }
  })
})

describe('vinaya doctor — hooks in the untracked folder: only advice that works', () => {
  const OWN_LINE = 'echo own >> "$HOOK_LOG"'
  let tools: string
  let hookLog: string

  beforeEach(() => {
    tools = mkdtempSync(join(tmpdir(), 'vinaya-doctor-tools-'))
    hookLog = join(tools, 'ran.log')
    // The managed blocks run the published CLI through `npx`; this stand-in records that they ran.
    writeFileSync(join(tools, 'npx'), '#!/bin/sh\necho vinaya >> "$HOOK_LOG"\n', { mode: 0o755 })
    gitRepo(root)
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-q', '-m', 'Chore: initial commit'])
  })

  afterEach(() => {
    rmSync(tools, { recursive: true, force: true })
  })

  function gitRepo(dir: string): void {
    git(dir, ['init', '-q', '-b', 'main'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
  }

  /** The real hook-folder and hooks-path reads, against `dir`. */
  const realInit = (dir: string): InitDeps =>
    initDeps({
      detectRepo: async () => ({ repoRoot: dir, owner: 'acme', repo: 'widget' }),
      hookDirFor: resolveHookDir,
      customHooksPath,
      setHooksPath: setCoreHooksPath
    })

  const realUpgrade = (): UpgradeDeps => ({
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    hookDirFor: resolveHookDir,
    readHooksPath: readCoreHooksPath,
    setHooksPath: setCoreHooksPath,
    confirm: async () => true
  })

  const realHooks = { hookDirFor: resolveHookDir, readHooksPath: readCoreHooksPath }

  async function installUntracked(args: string[] = []): Promise<void> {
    await captureStdout(() => runInit(['--yes', ...args], initDeps({ hookDirFor: () => '.git/hooks' })))
  }

  function writeOwnHook(dir: string, name = 'pre-commit'): void {
    writeFileSync(join(dir, '.git/hooks', name), `#!/usr/bin/env sh\n${OWN_LINE}\n`, { mode: 0o755 })
  }

  /** The project's own pre-commit hook first, then a real init, which adds Vinaya's block beside it. */
  async function installBesideOwnHook(args: string[] = []): Promise<void> {
    writeOwnHook(root)
    await captureStdout(() => runInit(['--yes', ...args], realInit(root)))
  }

  async function hookFinding(): Promise<{ finding: Finding; rc: number }> {
    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runDoctor(['--json'], doctorDeps(realHooks))
    })
    const hooks = (JSON.parse(out).data.findings as Finding[]).filter(
      // A hook that is not a shell script raises its own error beside this one.
      (f) => f.check === 'hooks' && f.message.includes('ring 0 is installed at .git/hooks')
    )
    expect(hooks).toHaveLength(1)
    return { finding: hooks[0] as Finding, rc }
  }

  /** What one real commit in `dir` runs from its pre-commit hook. */
  function commitRuns(dir: string): string[] {
    rmSync(hookLog, { force: true })
    writeFileSync(join(dir, 'change.txt'), `${Math.random()}\n`)
    git(dir, ['add', 'change.txt'])
    execFileSync('git', ['commit', '-q', '-m', 'Chore: change'], {
      cwd: dir,
      stdio: 'pipe',
      env: { ...process.env, PATH: `${tools}:${process.env.PATH}`, HOOK_LOG: hookLog }
    })
    return readFileSync(hookLog, 'utf-8').trim().split('\n')
  }

  it("gives upgrade's own reason and the way out when upgrade would refuse the move", async () => {
    await installBesideOwnHook(['--agents=claude'])

    const { finding, rc } = await hookFinding()
    expect(finding.severity).toBe('warn')
    expect(rc).toBe(1)
    expect(finding.message).toContain('have no hooks until')
    expect(finding.message).not.toContain('Run `vinaya upgrade` to migrate')
    expect(finding.message).toContain('into .vinaya/hooks/')
    expect(finding.message).toContain('`vinaya init --agents=claude`')

    const upgrade = await captureStdout(() => runUpgrade(['--yes'], realUpgrade()))
    const reason = '.git/hooks/pre-commit carries your own lines alongside the managed block'
    expect(upgrade).toContain(`skipped: ${reason}`)
    expect(finding.message).toContain(reason)
    expect(existsSync(join(root, '.vinaya/hooks/pre-commit'))).toBe(false)
  })

  it('way out: the hook with the own line moved into the tracked folder, then upgrade migrates and the line still runs', async () => {
    await installBesideOwnHook()
    const { finding } = await hookFinding()
    expect(finding.message).toContain('into .vinaya/hooks/')

    expect(finding.message).toContain('the whole file')

    const raw = join(root, '.git/hooks/pre-commit')
    mkdirSync(join(root, '.vinaya/hooks'), { recursive: true })
    renameSync(raw, join(root, '.vinaya/hooks/pre-commit'))

    await captureStdout(async () => {
      expect(await runUpgrade(['--yes'], realUpgrade())).toBe(0)
    })

    expect(await readCoreHooksPath(root)).toBe('.vinaya/hooks')
    expect(existsSync(raw)).toBe(false)
    // `pre-commit` and `commit-msg` each run Vinaya once.
    expect(commitRuns(root).sort()).toEqual(['own', 'vinaya', 'vinaya'])
  })

  it("way out: in a fresh clone the project's own hook first, then the printed init, and both run", async () => {
    await installBesideOwnHook(['--agents=claude'])
    const { finding } = await hookFinding()
    const printed = /`vinaya init (--agents=[\w,-]+)`/.exec(finding.message)?.[1]
    expect(printed).toBe('--agents=claude')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'Chore: install Vinaya', '--no-verify'])

    const clone = join(tools, 'clone')
    git(root, ['clone', '-q', root, clone])
    git(clone, ['config', 'user.email', 'test@example.com'])
    git(clone, ['config', 'user.name', 'Test'])
    writeOwnHook(clone)

    await captureStdout(async () => {
      expect(await runInit(['--yes', printed as string], realInit(clone))).toBe(0)
    })

    expect(await readCoreHooksPath(clone)).toBeNull()
    expect(commitRuns(clone).sort()).toEqual(['own', 'vinaya', 'vinaya'])
    expect(JSON.parse(readFileSync(join(clone, CONFIG_PATH), 'utf-8')).managed.agents).toEqual(['claude'])
  })

  it('a hook that is not a shell script: says to call it from one, and then the way out works', async () => {
    await installUntracked()
    const hook = join(root, '.git/hooks/pre-commit')
    const program = `#!/usr/bin/env python3\nimport os\nopen(os.environ['HOOK_LOG'], 'a').write('own\\n')\n`
    writeFileSync(hook, program, { mode: 0o755 })

    const { finding } = await hookFinding()
    expect(finding.message).toContain('replace .git/hooks/pre-commit with a shell script that calls your program')

    mkdirSync(join(root, '.vinaya/hooks'), { recursive: true })
    renameSync(hook, join(root, '.vinaya/hooks/own-pre-commit'))
    writeFileSync(join(root, '.vinaya/hooks/pre-commit'), '#!/bin/sh\n.vinaya/hooks/own-pre-commit\n', { mode: 0o755 })
    await captureStdout(async () => {
      expect(await runUpgrade(['--yes'], realUpgrade())).toBe(0)
    })
    expect(commitRuns(root).sort()).toEqual(['own', 'vinaya', 'vinaya'])
  })

  it("keeps today's advice when the hooks hold only Vinaya's blocks, at the same severity and exit code", async () => {
    await installUntracked()
    const movable = await hookFinding()
    expect(movable.finding.message).toBe(
      "this repo's ring 0 is installed at .git/hooks, which git does not track — teammates, fresh clones " +
        'and their worktrees have no hooks until they run `vinaya init` or `vinaya upgrade`. ' +
        'Run `vinaya upgrade` to migrate hooks to the tracked .vinaya/hooks directory.'
    )

    writeOwnHook(root, 'post-checkout')
    const refused = await hookFinding()
    expect([movable.finding.severity, movable.rc]).toEqual(['warn', 1])
    expect([refused.finding.severity, refused.rc]).toEqual(['warn', 1])
  })

  it('upgrade is not undone when its own write changes the reason doctor gives', async () => {
    await installUntracked()
    // An install from before the commit-msg hook was recorded, beside a commit-msg hook of the project's own:
    // upgrade appends Vinaya's block to it, so the reason goes from "a raw hook" to "your own lines".
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    config.managed.blocks = config.managed.blocks.filter((b: { marker: string }) => b.marker !== 'commit-msg')
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(config, null, 2)}\n`)
    writeOwnHook(root, 'commit-msg')

    await captureStdout(async () => {
      expect(await runUpgrade(['--yes'], realUpgrade())).toBe(0)
    })
    expect(readFileSync(join(root, '.git/hooks/commit-msg'), 'utf-8')).toContain('vinaya:managed:commit-msg')
  })
})

describe('vinaya doctor — the code owners line', () => {
  const LINE = '/.github/workflows/** @your-github-login'

  async function codeowners(): Promise<Finding | undefined> {
    return (await runDoctorJson()).findings.find((f) => f.check === 'codeowners')
  }

  it('with no CODEOWNERS file, prints the line init prints and calls it the team choice', async () => {
    const printed = await captureStdout(() => runInit(['--dry-run', '--diff'], initDeps()))
    expect(printed).toContain(`echo '${LINE}' >> .github/CODEOWNERS`)

    const finding = await codeowners()
    expect(finding?.severity).toBe('info')
    expect(finding?.message).toContain(`\`${LINE}\``)
    expect(finding?.message).toContain("your team's own choice")
  })

  it('with a CODEOWNERS file that leaves out the workflow folder, prints the same line', async () => {
    mkdirSync(join(root, '.github'), { recursive: true })
    writeFileSync(join(root, '.github', 'CODEOWNERS'), '*.md @docs-team\n')

    const finding = await codeowners()
    expect(finding?.severity).toBe('warn')
    expect(finding?.message).toContain(`\`${LINE}\``)
    expect(finding?.message).toContain("your team's own choice")
  })

  it.each(['CODEOWNERS', 'docs/CODEOWNERS'])('names %s, the file GitHub reads, never a new one', async (file) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '*.md @docs-team\n')

    const uncovered = await codeowners()
    expect(uncovered?.severity).toBe('warn')
    expect(uncovered?.message).toContain(`add this line to ${file} `)
    expect(uncovered?.message).not.toContain('.github/CODEOWNERS')

    writeFileSync(join(root, file), `${LINE}\n`)
    expect((await codeowners())?.severity).toBe('info')
  })
})

describe('vinaya doctor — the personal file and the settings the team locks', () => {
  const variables = ['VINAYA_ROLE', 'GITHUB_ACTIONS', 'GITHUB_REPOSITORY', 'PATH'] as const
  let saved: Record<string, string | undefined>
  let repo: string

  beforeEach(() => {
    saved = Object.fromEntries(variables.map((name) => [name, process.env[name]]))
    delete process.env.VINAYA_ROLE
    delete process.env.GITHUB_ACTIONS
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'doctor-personal-')))
    execFileSync('git', ['init', '-q'], { cwd: repo })
    writeFileSync(join(repo, 'vinaya.config.local.json'), JSON.stringify({ reviewPolicy: { maxRounds: 5 } }))
  })

  afterEach(() => {
    jest.useRealTimers()
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(repo, { recursive: true, force: true })
  })

  it('says the list is unread after a failed read and shows no value in use', async () => {
    const [finding] = await diagnoseLocalOverride(repo, async () => ({ kind: 'unreadable', reason: 'no network' }))
    expect(finding?.severity).toBe('warn')
    expect(finding?.message).toContain('could not be read from the default branch (no network)')
    expect(finding?.message).not.toContain('maxRounds')
  })

  it('lists the personal choices in use, and one locked and one invalid each with its reason', async () => {
    writeFileSync(
      join(repo, 'vinaya.config.local.json'),
      JSON.stringify({
        dispatch: { agent: 'codex' },
        batch: { maxCapacity: 0 },
        planning: { reviewModel: { claude: 'own-model' }, reviewRoundLimit: 5 }
      })
    )
    const [finding] = await diagnoseLocalOverride(repo, async () => ({
      kind: 'config',
      config: { hardSettings: ['planning.reviewRoundLimit'] } as never
    }))
    expect(finding?.severity).toBe('warn')
    expect(finding?.message).toContain('dispatch.agent=codex')
    expect(finding?.message).toContain('planning.reviewModel.claude=own-model')
    expect(finding?.message).toContain('planning.reviewRoundLimit (locked by the team)')
    expect(finding?.message).toContain('batch.maxCapacity is not valid')
  })

  it('lists the five settings a personal file can only make more careful', async () => {
    writeFileSync(
      join(repo, 'vinaya.config.local.json'),
      JSON.stringify({
        scopeBoundary: 'refuse',
        agentLocalPorts: false,
        agentPackageServers: ['pypi.org', 'own.example.org'],
        council: { automatic: false, advisor: false }
      })
    )
    const [finding] = await diagnoseLocalOverride(repo, async () => ({
      kind: 'config',
      config: { agentPackageServers: ['pypi.org', 'files.pythonhosted.org'] } as never
    }))
    for (const listed of [
      'scopeBoundary=refuse',
      'agentLocalPorts=false',
      'agentPackageServers=pypi.org',
      'council.automatic=false',
      'council.advisor=false',
      'agentPackageServers own.example.org'
    ]) {
      expect(finding?.message).toContain(listed)
    }
    expect(finding?.message).not.toContain('not a setting that can be personal')
  })

  it('shows the values in use for a repository without a configuration file', async () => {
    const [finding] = await diagnoseLocalOverride(repo, async () => ({ kind: 'missing' }))
    expect(finding?.message).toContain('reviewPolicy.maxRounds=5')
  })

  it('ends a code host program that never answers at ten seconds, through the read it really uses', async () => {
    const bin = join(repo, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexec sleep 60\n')
    chmodSync(join(bin, 'gh'), 0o755)
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.GITHUB_REPOSITORY = 'owner/name'
    const settle = async () => {
      for (let turn = 0; turn < 100; turn++) await Promise.resolve()
    }
    jest.useFakeTimers()
    let findings: Finding[] | null = null
    const run = diagnoseLocalOverride(repo).then((result) => {
      findings = result
    })
    await settle()
    jest.advanceTimersByTime(9_999)
    await settle()
    expect(findings).toBeNull()
    jest.advanceTimersByTime(1)
    await settle()
    expect(findings).not.toBeNull()
    await run
    const [finding] = findings as unknown as Finding[]
    expect(finding?.message).toContain('did not answer within 10 seconds')
    expect(finding?.message).not.toContain('maxRounds')
  })
})
