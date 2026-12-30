import { installVinayaCheckRegistry } from '@harness/workflow/checks/registry'
installVinayaCheckRegistry()
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DoctorDeps } from '../../src/commands/doctor.js'
import { runDoctor } from '../../src/commands/doctor.js'
import type { InitDeps } from '../../src/commands/init.js'
import { runInit } from '../../src/commands/init.js'
import type { UpgradeDeps } from '../../src/commands/upgrade.js'
import { runUpgrade } from '../../src/commands/upgrade.js'
import { CONFIG_PATH, TRACKED_HOOK_DIR } from '@harness/workflow/integration/artifacts.js'
import {
  CLAUDE_SETTINGS_PATH,
  CLAUDE_STOP_HOOK_MARKER,
  CLAUDE_STOP_HOOK_SCRIPT_PATH,
  logHookCommand
} from '@harness/workflow/integration/claude-stop-hook-emitter.js'
import { CLAUDE_CODE_EVENTS } from '@attalabs/vinaya-log-sdk/hooks'

type Settings = { hooks: Record<string, { hooks: { command: string }[] }[]> } & Record<string, unknown>
const commandsFor = (settings: Settings, event: string): string[] =>
  (settings.hooks[event] ?? []).flatMap((group) => group.hooks.map((h) => h.command))
const TRANSCRIPT = `$CLAUDE_PROJECT_DIR/${CLAUDE_STOP_HOOK_SCRIPT_PATH}`
import type { LabelGateway } from '@harness/kernel/gates/ops.js'

// Task 3 (#397): a repo that ran `vinaya init` before the Claude Code Stop
// hook existed has a `claude`-selected manifest with no record of either
// Stop-hook artifact and neither file on disk — exactly the shape that made
// PR #396's token rows read `—/—/—` (`resolveMeteringCapability` had no
// transcript pointer to find because nothing ever wrote one). `vinaya
// upgrade` must retrofit both artifacts the same way `init` would on a
// fresh install, and record them so a second run — and `doctor` — see them
// as genuinely owned, not perpetually "not installed".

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
    hookDirFor: () => TRACKED_HOOK_DIR,
    customHooksPath: async () => null,
    setHooksPath: async () => {},
    confirm: async () => true,
    ...overrides
  }
}

function upgradeDeps(overrides: Partial<UpgradeDeps> = {}): UpgradeDeps {
  return {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    hookDirFor: () => TRACKED_HOOK_DIR,
    readHooksPath: async () => TRACKED_HOOK_DIR,
    setHooksPath: async () => {},
    confirm: async () => true,
    ...overrides
  }
}

function doctorDeps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    ghAuthStatus: async () => ({ authenticated: true, detail: 'ok' }),
    branchProtectionConfigured: async () => null,
    readGitHub: async () => undefined,
    hookDirFor: () => TRACKED_HOOK_DIR,
    readHooksPath: async () => TRACKED_HOOK_DIR,
    nodeVersion: () => 'v99.0.0',
    bunVersion: () => null,
    packageVersion: () => '0.1.0-test',
    meteringCapability: () => ({ capable: false, reason: 'no-transcript-resolved', detail: 'fixture' }),
    // This fixture declares no destination: doctor's log-destination check then reads nothing real — no folder, no network.
    resolveLogDestination: async () => ({
      destination: { kind: 'none', reason: 'this fixture declares no destination' },
      credentialVars: []
    }),
    probeLogServer: async () => ({ kind: 'accepted', status: 200 }),
    ...overrides
  }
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

/** Strip the two Stop-hook manifest records and delete the files on disk —
 * simulating a `claude`-vendor install recorded before the Stop hook
 * existed, without hand-writing a whole synthetic manifest. */
function revertToPreStopHookInstall(): void {
  const configAbs = join(root, CONFIG_PATH)
  const cfg = JSON.parse(readFileSync(configAbs, 'utf-8'))
  cfg.managed.files = cfg.managed.files.filter((f: string) => f !== CLAUDE_SETTINGS_PATH)
  cfg.managed.blocks = cfg.managed.blocks.filter(
    (b: { path: string; marker: string }) =>
      !(b.path === CLAUDE_STOP_HOOK_SCRIPT_PATH && b.marker === CLAUDE_STOP_HOOK_MARKER)
  )
  writeFileSync(configAbs, `${JSON.stringify(cfg, null, 2)}\n`, 'utf-8')
  rmSync(join(root, '.claude'), { recursive: true, force: true })
}

beforeEach(() => {
  root = join(tmpdir(), `vinaya-upgrade-stop-hook-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'README.md'), '# widget\n')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('vinaya upgrade — retrofits the Claude Code Stop hook (task 3, #397)', () => {
  it('a scaffold with core.hooksPath=.vinaya/hooks and no .claude/ gets both files, doctor reports them recorded', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    revertToPreStopHookInstall()
    expect(existsSync(join(root, '.claude'))).toBe(false)

    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)

    const settings = JSON.parse(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8'))
    expect(settings.hooks.Stop[0].hooks[0].command).toContain(CLAUDE_STOP_HOOK_SCRIPT_PATH)

    const script = readFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), 'utf-8')
    expect(script).toContain('vinaya:managed:track-transcript')

    for (const event of CLAUDE_CODE_EVENTS)
      expect(commandsFor(settings, event)).toContain(logHookCommand(null, 'claude-code'))

    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    // The settings file is merged into, never owned — so never in the manifest.
    expect(cfg.managed.files).not.toContain(CLAUDE_SETTINGS_PATH)
    expect(cfg.managed.blocks).toContainEqual({
      path: CLAUDE_STOP_HOOK_SCRIPT_PATH,
      marker: CLAUDE_STOP_HOOK_MARKER,
      comment: 'hash'
    })

    const doctorRc = await runDoctor([], doctorDeps())
    expect(doctorRc).toBe(0)
  })

  it('a second upgrade run is a clean no-op once retrofitted — the manifest, not re-derived ownership, now carries it', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    revertToPreStopHookInstall()
    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain('already current')
  })

  it('merges into a foreign .claude/settings.json, keeping its own keys, and never claims it in the manifest', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    revertToPreStopHookInstall()
    mkdirSync(join(root, '.claude'), { recursive: true })
    writeFileSync(join(root, CLAUDE_SETTINGS_PATH), '{ "hand-rolled": true }\n')

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    const settings = JSON.parse(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')) as Settings
    expect(settings['hand-rolled']).toBe(true)
    expect(commandsFor(settings, 'Stop')).toEqual([TRANSCRIPT, logHookCommand(null, 'claude-code')])
    expect(out).toContain(`merge  hooks into ${CLAUDE_SETTINGS_PATH}`)

    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.managed.files).not.toContain(CLAUDE_SETTINGS_PATH)

    // the Stop-hook script (a managed block) is still retrofitted in the same run.
    expect(existsSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH))).toBe(true)
  })

  it('the transcript Stop hook and the Log hooks both stay present after an upgrade over an existing settings file', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    // An install from before the hooks were merged: the manifest owns the
    // settings file whole, which holds the adopter's own hook, the transcript
    // Stop hook, and an earlier version's Log hook.
    const configAbs = join(root, CONFIG_PATH)
    const cfg = JSON.parse(readFileSync(configAbs, 'utf-8'))
    cfg.managed.files = [...cfg.managed.files, CLAUDE_SETTINGS_PATH]
    writeFileSync(configAbs, `${JSON.stringify(cfg, null, 2)}\n`, 'utf-8')
    const earlier = 'npx --yes -p @attalabs/vinaya-log-sdk@0.0.1 vinaya-log hook claude-code'
    const theirs = { hooks: [{ type: 'command', command: 'notify-me' }] }
    writeFileSync(
      join(root, CLAUDE_SETTINGS_PATH),
      `${JSON.stringify(
        {
          env: { KEEP: '1' },
          hooks: {
            Stop: [{ hooks: [{ type: 'command', command: TRANSCRIPT, timeout: 5 }] }, theirs],
            SessionStart: [{ hooks: [{ type: 'command', command: earlier }] }]
          }
        },
        null,
        2
      )}\n`
    )

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain(`release  ${CLAUDE_SETTINGS_PATH} from the ownership manifest`)
    expect(out).toContain("`vinaya eject` removes only Vinaya's hooks from it")

    const settings = JSON.parse(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')) as Settings
    expect(settings.env).toEqual({ KEEP: '1' })
    expect(commandsFor(settings, 'Stop')).toEqual([TRANSCRIPT, 'notify-me', logHookCommand(null, 'claude-code')])
    // The earlier version's Log hook is replaced, never joined by a second one.
    expect(commandsFor(settings, 'SessionStart')).toEqual([logHookCommand(null, 'claude-code')])
    for (const event of CLAUDE_CODE_EVENTS) {
      expect(commandsFor(settings, event).filter((c) => c.endsWith('vinaya-log hook claude-code'))).toHaveLength(1)
    }
    const after = JSON.parse(readFileSync(configAbs, 'utf-8'))
    expect(after.managed.files).not.toContain(CLAUDE_SETTINGS_PATH)

    // A second upgrade changes nothing, and doctor is clean.
    const before = readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')
    expect(await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))).toContain('already current')
    expect(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')).toBe(before)
    expect(await runDoctor([], doctorDeps())).toBe(0)
  })

  it('prints a hook merge with the steps the person takes, before the write and again as a next step', async () => {
    await runInit(['--yes', '--agents=skills'], initDeps())
    writeFileSync(join(root, '.codex/hooks.json'), '{}\n')

    const preview = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(preview).toContain('merge  hooks into .codex/hooks.json')
    expect(preview).toContain('Codex hooks for')

    const [before, after] = (await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))).split('Vinaya upgraded.')
    expect(before?.split('Codex hooks for').length).toBe(preview.split('Codex hooks for').length)
    expect(after?.split('Codex hooks for').length).toBe(preview.split('Codex hooks for').length)
  })

  it('appends to an existing Stop-hook script with foreign content — never overwrites it', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    revertToPreStopHookInstall()
    mkdirSync(join(root, '.claude/hooks'), { recursive: true })
    writeFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), '#!/usr/bin/env sh\necho "hand-rolled"\n')

    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    const script = readFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), 'utf-8')
    expect(script).toContain('echo "hand-rolled"')
    expect(script).toContain('vinaya:managed:track-transcript')
  })
})
