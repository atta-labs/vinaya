import { installVinayaCheckRegistry } from '@harness/workflow/checks/registry'
installVinayaCheckRegistry()
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { DOC_OWNERS_PATH } from '@harness/workflow/tools/doc-owners'
import type { DoctorDeps, Finding } from '../src/commands/doctor.js'
import { runDoctor } from '../src/commands/doctor.js'
import type { InitDeps } from '../src/commands/init.js'
import { runInit } from '../src/commands/init.js'
import type { UpgradeDeps } from '../src/commands/upgrade.js'
import {
  newFindings,
  planRingsMigration,
  REGENERATE_MANAGED_FLAG,
  regenerateManagedFiles,
  runUpgrade
} from '../src/commands/upgrade.js'
import { runEject } from '../src/commands/eject.js'
import {
  CHECKS_WORKFLOW_PATH,
  CLAUDE_POINTER_PATH,
  CONFIG_PATH,
  claudePointer,
  DOCTRINE_POINTER_PATH,
  DOCTRINE_POINTER_PATHS,
  doctrinePointer,
  GEMINI_SETTINGS_PATH,
  geminiSettings,
  MCP_JSON_PATH,
  pointerRoleNames,
  RETIRED_DOCTRINE_POINTER_PATH,
  REVIEW_WORKFLOW_PATH,
  TASK_LOG_COLLECTOR_WORKFLOW_PATH
} from '@harness/workflow/integration/artifacts.js'
import { CLAUDE_COMMAND_PATH } from '@harness/workflow/integration/claude-command-emitter.js'
import {
  CLAUDE_SETTINGS_PATH,
  CLAUDE_STOP_HOOK_SCRIPT_PATH
} from '@harness/workflow/integration/claude-stop-hook-emitter.js'
import { GEMINI_COMMAND_PATH } from '@harness/workflow/integration/gemini-command-emitter.js'
import type { LabelGateway } from '@harness/kernel/gates/ops.js'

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

function upgradeDeps(overrides: Partial<UpgradeDeps> = {}): UpgradeDeps {
  return {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    hookDirFor: () => '.husky',
    readHooksPath: async () => null,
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
    hookDirFor: () => '.husky',
    readHooksPath: async () => null,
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

beforeEach(() => {
  root = join(tmpdir(), `vinaya-upgrade-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'README.md'), '# widget\n')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('vinaya upgrade', () => {
  it('is a clean no-op on a repo that is already current', async () => {
    await runInit(['--yes'], initDeps())
    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain('already current')
  })

  for (const [name, planning] of [
    ['without the key', undefined],
    ['with false', { autoApprove: false }]
  ] as const) {
    it(`leaves planning.autoApprove of an existing configuration ${name} as it was`, async () => {
      writeFileSync(join(root, CONFIG_PATH), JSON.stringify(planning ? { planning } : {}))
      await captureStdout(() => runInit(['--yes'], initDeps()))
      // Something for upgrade to regenerate, so it rewrites the configuration rather than finding nothing to do.
      const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
      cfg.managed.files.push(TASK_LOG_COLLECTOR_WORKFLOW_PATH)
      writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
      mkdirSync(join(root, '.github/workflows'), { recursive: true })
      writeFileSync(join(root, TASK_LOG_COLLECTOR_WORKFLOW_PATH), '# stale collector workflow\n')

      let rc = -1
      await captureStdout(async () => {
        rc = await runUpgrade(['--yes'], upgradeDeps())
      })
      expect(rc).toBe(0)
      const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
      expect(after.managed.files).not.toContain(TASK_LOG_COLLECTOR_WORKFLOW_PATH)
      expect(after.planning).toEqual(planning)
    })
  }

  it('removes a stale generated agent skill for a retired role, dropping it from the manifest', async () => {
    await runInit(['--yes'], initDeps())

    // No role file in the process doctrine tree is named this, so it is stale by
    // construction — the same shape a real role retirement leaves behind in
    // a repo that generated the skill before the role was removed.
    const stalePath = '.agents/skills/vinaya-retired-fixture-role/SKILL.md'
    mkdirSync(join(root, '.agents/skills/vinaya-retired-fixture-role'), { recursive: true })
    writeFileSync(join(root, stalePath), '---\nname: vinaya-retired-fixture-role\n---\nstale\n')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files.push(stalePath)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain(`remove ${stalePath}`)
    expect(existsSync(join(root, stalePath))).toBe(false)

    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).not.toContain(stalePath)
  })

  it('removes the retired task-log collector workflow from a repo that has it, dropping it from the manifest (task-files-v1 6, O2)', async () => {
    await runInit(['--yes'], initDeps())

    // No generator writes this file any more — simulate an adopter installed
    // before it was retired: the workflow is on disk and the manifest still
    // claims it, exactly the shape a real pre-task-6 install leaves behind.
    mkdirSync(join(root, '.github/workflows'), { recursive: true })
    writeFileSync(join(root, TASK_LOG_COLLECTOR_WORKFLOW_PATH), '# stale collector workflow\n')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files.push(TASK_LOG_COLLECTOR_WORKFLOW_PATH)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain(`remove ${TASK_LOG_COLLECTOR_WORKFLOW_PATH}`)
    expect(existsSync(join(root, TASK_LOG_COLLECTOR_WORKFLOW_PATH))).toBe(false)

    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).not.toContain(TASK_LOG_COLLECTOR_WORKFLOW_PATH)
  })

  it('--dry-run leaves the retired task-log collector workflow on disk, only reporting it (task-files-v1 6, O2)', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.github/workflows'), { recursive: true })
    writeFileSync(join(root, TASK_LOG_COLLECTOR_WORKFLOW_PATH), '# stale collector workflow\n')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files.push(TASK_LOG_COLLECTOR_WORKFLOW_PATH)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const out = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(out).toContain(`remove ${TASK_LOG_COLLECTOR_WORKFLOW_PATH}`)
    expect(existsSync(join(root, TASK_LOG_COLLECTOR_WORKFLOW_PATH))).toBe(true)
  })

  it('--dry-run leaves a stale generated agent skill on disk, only reporting it', async () => {
    await runInit(['--yes'], initDeps())
    const stalePath = '.agents/skills/vinaya-retired-fixture-role/SKILL.md'
    mkdirSync(join(root, '.agents/skills/vinaya-retired-fixture-role'), { recursive: true })
    writeFileSync(join(root, stalePath), '---\nname: vinaya-retired-fixture-role\n---\nstale\n')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files.push(stalePath)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const out = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(out).toContain(`remove ${stalePath}`)
    expect(existsSync(join(root, stalePath))).toBe(true)
  })

  it('--dry-run shows the regeneration diff and writes nothing', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')
    const before = readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')

    const out = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(out).toContain('regenerate')
    expect(out).toContain(CHECKS_WORKFLOW_PATH)
    expect(out).toContain('nothing was written')
    expect(readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')).toBe(before) // unchanged
  })

  it('regenerates a drifted workflow, then doctor reports clean', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')

    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')).not.toBe('name: hand-edited\n')
    expect(readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')).toContain('Vinaya Checks')

    const doctorRc = await runDoctor([], doctorDeps())
    expect(doctorRc).toBe(0)
  })

  it('recreates a missing (fresh-clone-drifted) hook host', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, '.husky/pre-commit'))

    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(existsSync(join(root, '.husky/pre-commit'))).toBe(true)
    expect(readFileSync(join(root, '.husky/pre-commit'), 'utf-8')).toContain('vinaya:managed:pre-commit')

    const doctorRc = await runDoctor([], doctorDeps())
    expect(doctorRc).toBe(0)
  })

  it('restores a corrupted managed block, keeping the adopter host file', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, '.husky/pre-push'), '#!/usr/bin/env sh\necho not-vinaya-anymore\n')

    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    const content = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    expect(content).toContain('echo not-vinaya-anymore') // adopter line survives
    expect(content).toContain('vinaya:managed:pre-push')
  })

  it('repairs an earlier hook with a shift in it, keeps its refusal, and ejects every Vinaya line', async () => {
    await runInit(['--yes'], initDeps())
    const hook = join(root, '.husky/pre-commit')
    const [shebang, ...block] = readFileSync(hook, 'utf-8').split('\n')
    const project = `${shebang}\nx=$((1<<2))\n[ "$x" = "$1" ]\n`
    writeFileSync(hook, `${project}\n${block.join('\n')}`, { mode: 0o755 })
    mkdirSync(join(root, 'bin'))
    writeFileSync(join(root, 'bin/npx'), '#!/bin/sh\nprintf "Vinaya\\n"\n', { mode: 0o755 })
    const run = (arg: string) =>
      spawnSyncBudgeted(hook, [arg], {
        cwd: root,
        env: { ...stripVinayaEnv(), PATH: `${join(root, 'bin')}:${process.env.PATH}` },
        encoding: 'utf-8'
      })
    expect(run('refuse').status).toBe(0)

    const before = await captureStdout(() => runDoctor([], doctorDeps()))
    expect(before).toContain('.husky/pre-commit has an unsafe shared hook layout')
    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(run('refuse')).toMatchObject({ status: 1, stdout: '' })
    expect(run('4')).toMatchObject({ status: 0, stdout: 'Vinaya\n' })

    await captureStdout(() =>
      runEject(['--yes'], {
        detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
        readHooksPath: async () => null,
        unsetHooksPath: async () => {},
        confirm: async () => true
      })
    )
    expect(readFileSync(hook, 'utf-8')).toBe(project)
  })

  it('writes the current shape over an unrecorded earlier block and records it', async () => {
    await runInit(['--yes'], initDeps())
    const hook = join(root, '.husky/pre-commit')
    const [shebang, ...block] = readFileSync(hook, 'utf-8').split('\n')
    writeFileSync(hook, `${shebang}\nfalse\n\n${block.join('\n')}`)
    const configPath = join(root, CONFIG_PATH)
    const config = JSON.parse(readFileSync(configPath, 'utf-8'))
    const recorded = (b: { path: string }) => b.path === '.husky/pre-commit'
    config.managed.blocks = config.managed.blocks.filter((b: { path: string }) => !recorded(b))
    writeFileSync(configPath, JSON.stringify(config))

    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    expect(readFileSync(hook, 'utf-8')).toContain('# Vinaya: run the project hook in a child shell')
    expect(JSON.parse(readFileSync(configPath, 'utf-8')).managed.blocks.some(recorded)).toBe(true)
  })

  const beginMarker = '# >>> vinaya:managed:pre-commit >>>'

  it.each(['two blocks', 'a begin marker without its end'])(
    'leaves a hook with %s byte for byte as it was in all four commands, and names it',
    async (shape) => {
      await runInit(['--yes'], initDeps())
      const hook = join(root, '.husky/pre-commit')
      const installed = readFileSync(hook, 'utf-8')
      const unclear =
        shape === 'two blocks'
          ? `${installed}false\n${installed.slice(installed.indexOf(beginMarker))}`
          : `#!/bin/sh\n${beginMarker}\nfalse\n`
      writeFileSync(hook, unclear)
      let errors = ''
      const stderrWrite = process.stderr.write.bind(process.stderr)
      const consoleError = console.error
      process.stderr.write = ((chunk: string) => {
        errors += chunk
        return true
      }) as typeof process.stderr.write
      console.error = (...args: unknown[]) => {
        errors += `${args.join(' ')}\n`
      }
      try {
        expect(await runInit(['--yes'], initDeps())).toBe(1)
        expect(errors).toContain('.husky/pre-commit has unclear Vinaya marker lines')

        const upgraded = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
        expect(upgraded).toContain('.husky/pre-commit has unclear Vinaya marker lines')

        const diagnosed = await captureStdout(() => runDoctor([], doctorDeps()))
        expect(diagnosed).toContain('.husky/pre-commit has unclear Vinaya marker lines')
        expect(diagnosed).toContain('remove the extra marker lines by hand')

        errors = ''
        const others = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
        expect(
          await runEject(['--yes'], {
            detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
            readHooksPath: async () => null,
            unsetHooksPath: async () => {},
            confirm: async () => true
          })
        ).toBe(1)
        expect(errors).toContain('.husky/pre-commit has unclear Vinaya marker lines')
        expect(readFileSync(join(root, '.husky/pre-push'), 'utf-8')).toBe(others)
      } finally {
        process.stderr.write = stderrWrite
        console.error = consoleError
      }
      expect(readFileSync(hook, 'utf-8')).toBe(unclear)
    }
  )

  it('repairs older shared hooks with project lines on either side and leaves Python unchanged', async () => {
    await runInit(['--yes'], initDeps())
    const expected = new Map<string, string>()
    for (const [name, after] of [
      ['pre-commit', ''],
      ['pre-push', 'echo after\n']
    ] as const) {
      const hook = join(root, '.husky', name)
      const [shebang, ...block] = readFileSync(hook, 'utf-8').split('\n')
      const prefix = `${shebang}\n\nx=$((1<<2))\n# private-project-value\nfalse\n`
      writeFileSync(hook, `${prefix}\n${block.join('\n')}${after}`)
      expected.set(hook, `${prefix}${after}`)
    }
    const pythonHook = join(root, '.husky/commit-msg')
    const python = '#!/usr/bin/env python3\nraise SystemExit(7)\n'
    writeFileSync(pythonHook, python)
    const before = await captureStdout(() => runDoctor([], doctorDeps()))
    for (const name of ['pre-commit', 'pre-push'])
      expect(before).toContain(`.husky/${name} has an unsafe shared hook layout`)

    const preview = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(preview).not.toContain('private-project-value')
    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(readFileSync(pythonHook, 'utf-8')).toBe(python)
    const settled = new Map<string, string>()
    for (const [hook, project] of expected) {
      const content = readFileSync(hook, 'utf-8')
      expect(content.replace(/^# >>> vinaya:managed:[^\n]+\n[\s\S]*?^# <<< vinaya:managed:[^\n]+\n/m, '')).toBe(project)
      settled.set(hook, content)
    }
    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    for (const [hook, content] of settled) expect(readFileSync(hook, 'utf-8')).toBe(content)
    const upgraded = await captureStdout(() => runDoctor([], doctorDeps()))
    for (const name of ['pre-commit', 'pre-push']) {
      expect(upgraded).toContain(`.husky/${name}'s managed block matches`)
      expect(upgraded).not.toContain(`.husky/${name} has an unsafe shared hook layout`)
    }
    expect(upgraded).toContain('.husky/commit-msg is not a shell script')
  })

  it('does not migrate away from a raw hook that is not a shell script', async () => {
    execFileSync('git', ['init', '--quiet', root])
    const deps = { hookDirFor: () => '.git/hooks' as const }
    expect(await runInit(['--yes'], initDeps(deps))).toBe(0)
    const raw = join(root, '.git/hooks/pre-commit')
    const block = readFileSync(raw, 'utf-8').split('\n').slice(1).join('\n')
    const python = `#!/usr/bin/env python3\n${block}`
    writeFileSync(raw, python, { mode: 0o755 })
    let armed = false
    await captureStdout(() =>
      runUpgrade(
        ['--yes'],
        upgradeDeps({
          ...deps,
          setHooksPath: async () => {
            armed = true
          }
        })
      )
    )
    expect(armed).toBe(false)
    expect(readFileSync(raw, 'utf-8')).toBe(python)
  })

  it('keeps a non-shell raw hook and strips a stale block without deleting its original raw host', async () => {
    execFileSync('git', ['init', '--quiet', root])
    expect(await runInit(['--yes'], initDeps({ hookDirFor: () => '.vinaya/hooks' }))).toBe(0)
    const rawCommit = join(root, '.git/hooks/pre-commit')
    const rawPush = join(root, '.git/hooks/pre-push')
    const commitBlock = readFileSync(join(root, '.vinaya/hooks/pre-commit'), 'utf-8').split('\n').slice(1).join('\n')
    const pushBlock = readFileSync(join(root, '.vinaya/hooks/pre-push'), 'utf-8').split('\n').slice(1).join('\n')
    const original = '#!/bin/sh\n\n\n'
    const python = `#!/usr/bin/env python3\nraise SystemExit(4)\n${pushBlock}`
    writeFileSync(rawCommit, `${original}\n${commitBlock}`, { mode: 0o755 })
    writeFileSync(rawPush, python, { mode: 0o755 })
    expect(await runUpgrade(['--yes'], upgradeDeps({ readHooksPath: async () => '.vinaya/hooks' }))).toBe(0)
    expect(readFileSync(rawCommit, 'utf-8')).toBe(original)
    expect(readFileSync(rawPush, 'utf-8')).toBe(python)
  })

  it('regenerates a drifted Claude Code Stop-hook script and merges the hooks back into settings.json, then doctor reports clean', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CLAUDE_SETTINGS_PATH), '{ "hand-edited": true }\n')
    const script = readFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), 'utf-8')
    writeFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), script.replace('track-transcript', 'tampered'))

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain(`merge  hooks into ${CLAUDE_SETTINGS_PATH}`)
    const settings = JSON.parse(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8'))
    // The adopter's own key stays; the hooks are added back beside it.
    expect(settings['hand-edited']).toBe(true)
    expect(JSON.stringify(settings.hooks.Stop)).toContain(CLAUDE_STOP_HOOK_SCRIPT_PATH)
    expect(readFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), 'utf-8')).toContain('vinaya:managed:track-transcript')

    const doctorRc = await runDoctor([], doctorDeps())
    expect(doctorRc).toBe(0)
  })

  it('recreates a missing (fresh-clone-drifted) Claude Code Stop-hook script', async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH))

    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(existsSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH))).toBe(true)
    expect(readFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), 'utf-8')).toContain('vinaya:managed:track-transcript')
  })

  it('recreates a task-tools .mcp.json a pre-feature manifest never recorded', async () => {
    await runInit(['--yes'], initDeps())
    // Simulate a repo initialised before `.mcp.json` existed: drop it from the
    // manifest AND disk, so the `!owned && !exists` retrofit branch is what runs.
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files = (cfg.managed.files as string[]).filter((f) => f !== MCP_JSON_PATH)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    rmSync(join(root, MCP_JSON_PATH), { force: true })

    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(existsSync(join(root, MCP_JSON_PATH))).toBe(true)
    const written = JSON.parse(readFileSync(join(root, MCP_JSON_PATH), 'utf-8'))
    expect(written.mcpServers['vinaya-task-tools']).toBeDefined()
    // Recorded back into the manifest, so a second upgrade is a no-op for it.
    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).toContain(MCP_JSON_PATH)
  })

  it('recreates the commit-msg hook a pre-feature manifest never recorded, and records it as owned (issue-989)', async () => {
    await runInit(['--yes'], initDeps())
    // Simulate a repo initialised before the `commit-msg` hook existed: drop
    // its block from the manifest AND disk, so the `!owned` retrofit branch
    // (not the `!exists` one) is what runs.
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.blocks = (cfg.managed.blocks as Array<{ marker: string }>).filter((b) => b.marker !== 'commit-msg')
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    rmSync(join(root, '.husky/commit-msg'), { force: true })

    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(existsSync(join(root, '.husky/commit-msg'))).toBe(true)
    expect(readFileSync(join(root, '.husky/commit-msg'), 'utf-8')).toContain('vinaya:managed:commit-msg')
    // Recorded back into the manifest, so a second upgrade is a no-op for it.
    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect((after.managed.blocks as Array<{ marker: string }>).some((b) => b.marker === 'commit-msg')).toBe(true)
  })

  it("leaves the team's four values as they were when the personal file holds others", async () => {
    execFileSync('git', ['init', '-q'], { cwd: root })
    await runInit(['--yes'], initDeps())
    const team = {
      dispatch: { agent: 'claude' },
      batch: { maxCapacity: 3 },
      planning: { reviewModel: { claude: 'team-model' }, reviewRoundLimit: 2 }
    }
    const cfg = { ...JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8')), ...team }
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    writeFileSync(
      join(root, 'vinaya.config.local.json'),
      JSON.stringify({
        dispatch: { agent: 'codex' },
        batch: { maxCapacity: 9 },
        planning: { reviewModel: { claude: 'own-model' }, reviewRoundLimit: 7 }
      })
    )
    // Something for upgrade to regenerate, so it rewrites the configuration.
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')

    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect({ dispatch: after.dispatch, batch: after.batch, planning: after.planning }).toEqual(team)
  })

  it("never touches vinaya.config.json's adopter-owned keys (rings/checks/briefSchema)", async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.rings.ring1_forgeWriteInterception = true
    cfg.checks = { custom: { run: 'scripts/vinaya-checks/custom.ts', scope: 'full' } }
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    // force a real regeneration alongside the adopter edit
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')

    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.rings.ring1_forgeWriteInterception).toBe(true)
    expect(after.checks).toEqual({ custom: { run: 'scripts/vinaya-checks/custom.ts', scope: 'full' } })
    // manifest itself was still regenerated (version stamped)
    expect(after.managed.version).toBeDefined()
  })

  it('never touches .vinaya/doc-owners once real bindings are added (found live: upgrade would regenerate it back to empty)', async () => {
    await runInit(['--yes'], initDeps())
    const bound = 'apps/foo/src/**  apps/foo/specs/foo.md\n'
    writeFileSync(join(root, DOC_OWNERS_PATH), bound, { flag: 'a' })

    // force a real regeneration alongside the adopter edit
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    expect(readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')).toContain(bound)
    // the real drift elsewhere still got regenerated — this isn't a no-op run
    expect(readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')).not.toBe('name: hand-edited\n')
    expect(out).not.toContain(`regenerate   ${DOC_OWNERS_PATH}`)
  })

  it("recreates a missing .vinaya/doc-owners (recorded as owned) instead of leaving `doctor`'s remedy dead-ended (#182)", async () => {
    await runInit(['--yes'], initDeps())
    const pristine = readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')
    rmSync(join(root, DOC_OWNERS_PATH))

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain(`+ recreate   ${DOC_OWNERS_PATH}`)
    expect(existsSync(join(root, DOC_OWNERS_PATH))).toBe(true)
    // recreated exactly as the pristine starter `init` would have written —
    // never partially, never with a placeholder.
    expect(readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')).toBe(pristine)

    // the measured deadlock from `#182`: three consecutive `upgrade --yes`
    // runs left the file absent and `doctor` still erroring. One run now
    // closes it.
    const doctorRc = await runDoctor([], doctorDeps())
    expect(doctorRc).toBe(0)
  })

  // vinaya.config.json shares the SAME classification exemption in
  // `planUpgrade` (`op.path === CONFIG_PATH || op.path === DOC_OWNERS_PATH`),
  // but does NOT share the runtime deadlock: `runUpgrade` reads
  // `vinaya.config.json` for the manifest before `planUpgrade` is ever
  // called, and bails out with "not initialized" the instant that read finds
  // the file missing (never reaching this fix's `!exists` fallthrough at
  // all). The case is decided explicitly here, not left implicit: recreating
  // a missing `vinaya.config.json` from a starter is a materially different
  // decision (it carries the ownership manifest itself) and is deliberately
  // out of this fix's scope — see `upgrade.ts`'s classification comment.
  it("a missing vinaya.config.json is refused outright, not silently regenerated — CONFIG_PATH does not share DOC_OWNERS_PATH's deadlock", async () => {
    await runInit(['--yes'], initDeps())
    rmSync(join(root, CONFIG_PATH))

    const rc = await runUpgrade(['--yes'], upgradeDeps())
    expect(rc).toBe(1)
    expect(existsSync(join(root, CONFIG_PATH))).toBe(false)
  })

  it('leaves foreign (non-vinaya-owned) content at a vinaya path untouched', async () => {
    await runInit(['--yes'], initDeps())
    // Drop DOCTRINE_POINTER_PATH from the manifest so upgrade sees it as
    // foreign (present on disk, not owned), and hand-edit its content —
    // alongside a real drift elsewhere so the run isn't a trivial no-op.
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files = cfg.managed.files.filter((f: string) => f !== DOCTRINE_POINTER_PATH)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    writeFileSync(join(root, DOCTRINE_POINTER_PATH), '# my own notes, not vinaya-generated\n')
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain('REFUSE')
    expect(readFileSync(join(root, DOCTRINE_POINTER_PATH), 'utf-8')).toBe('# my own notes, not vinaya-generated\n')
    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).not.toContain(DOCTRINE_POINTER_PATH)
    // the real drift elsewhere still got regenerated
    expect(readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')).not.toBe('name: hand-edited\n')
  })

  it('does not warn when a regenerated workflow keeps the same trigger type', async () => {
    await runInit(['--yes'], initDeps())
    // on-disk drift with the SAME `pull_request` trigger as the generator
    // emits for this file — a real regenerate, just not a trigger migration.
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\non:\n  pull_request:\n    types: [opened]\n')

    const out = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(out).toContain(`regenerate ${CHECKS_WORKFLOW_PATH}`)
    expect(out).not.toContain('TRIGGER CHANGE')
  })

  it('warns with the correct from/to when a regenerated workflow is migrating trigger types', async () => {
    await runInit(['--yes'], initDeps())
    // REVIEW_WORKFLOW_PATH's generator emits `pull_request_target`; hand-edit
    // the on-disk copy to declare the older `pull_request` trigger, the exact
    // shape of the atta-labs/attalabs 0.16.0 -> 0.17.1 migration this brief
    // fixes for.
    writeFileSync(join(root, REVIEW_WORKFLOW_PATH), 'name: hand-edited\non:\n  pull_request:\n    types: [opened]\n')

    const out = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(out).toContain('TRIGGER CHANGE')
    expect(out).toContain(`${REVIEW_WORKFLOW_PATH} is moving from \`pull_request\` to \`pull_request_target\`.`)
  })

  it('the trigger-change warning is informational only — regenerate and apply proceed unaffected', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, REVIEW_WORKFLOW_PATH), 'name: hand-edited\non:\n  pull_request:\n    types: [opened]\n')

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain('TRIGGER CHANGE')
    const content = readFileSync(join(root, REVIEW_WORKFLOW_PATH), 'utf-8')
    expect(content).not.toContain('hand-edited')
    expect(content).toContain('pull_request_target')
  })

  it('refuses when vinaya is not initialized', async () => {
    const rc = await runUpgrade(['--yes'], upgradeDeps())
    expect(rc).toBe(1)
    expect(existsSync(join(root, CONFIG_PATH))).toBe(false)
  })

  it('refuses on a non-git-repo', async () => {
    const rc = await runUpgrade(['--yes'], upgradeDeps({ detectRepo: async () => null }))
    expect(rc).toBe(1)
  })

  it('refuses when the manifest version is newer than the installed package understands', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.version = 999
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const rc = await runUpgrade(['--yes'], upgradeDeps())
    expect(rc).toBe(1)
  })

  it('aborting the confirmation writes nothing', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')

    const rc = await runUpgrade([], upgradeDeps({ confirm: async () => false }))
    expect(rc).toBe(0)
    expect(readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')).toBe('name: hand-edited\n')
  })
})

// task 5 (#152) — `upgrade` takes no `--agents` flag; it must read the
// selection back from `managed.agents` rather than re-deriving the default,
// so a narrowed `init` selection is neither silently widened nor dropped.
describe('vinaya upgrade — the persisted --agents selection, never re-flagged', () => {
  it('a repo initialized with --agents=claude regenerates only the Claude Code file on a flagless upgrade — never adds the other vendors', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(true)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)

    // Drift the owned file so upgrade has real work to do.
    writeFileSync(join(root, CLAUDE_COMMAND_PATH), '# hand-edited\n')

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain(`regenerate ${CLAUDE_COMMAND_PATH}`)
    expect(readFileSync(join(root, CLAUDE_COMMAND_PATH), 'utf-8')).not.toBe('# hand-edited\n')

    // The vendors never selected at init time stay absent — a flagless
    // upgrade must not silently widen the selection.
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, '.agents/skills'))).toBe(false)

    // The recorded selection itself survives the upgrade unchanged.
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.managed.agents).toEqual(['claude'])
  })

  it('a repo initialized with --agents=none stays that way across an upgrade — the selection is never silently dropped', async () => {
    await runInit(['--yes', '--agents=none'], initDeps())
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n') // real work for upgrade to do

    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, '.agents/skills'))).toBe(false)
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.managed.agents).toEqual([])
  })

  it('a manifest written before managed.agents existed (pre-task-5) is treated as every vendor — upgrade installs all three, the same default a fresh init gives, without anyone re-running init', async () => {
    await runInit(['--yes'], initDeps())
    // Simulate a pre-task-5 install: files exist, but the manifest has never
    // heard of the agents key or any of the three vendor files.
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    delete cfg.managed.agents
    cfg.managed.files = cfg.managed.files.filter(
      (f: string) => f !== CLAUDE_COMMAND_PATH && f !== GEMINI_COMMAND_PATH && !f.startsWith('.agents/skills/')
    )
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    rmSync(join(root, CLAUDE_COMMAND_PATH))
    rmSync(join(root, GEMINI_COMMAND_PATH))
    rmSync(join(root, '.agents'), { recursive: true, force: true })
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n') // real work for upgrade to do

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain(`regenerate ${CHECKS_WORKFLOW_PATH}`)
    expect(out).toContain(`+ recreate   ${CLAUDE_COMMAND_PATH}`)
    expect(out).toContain(`+ recreate   ${GEMINI_COMMAND_PATH}`)
    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(true)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(true)
    expect(existsSync(join(root, '.agents/skills'))).toBe(true)
  })

  it('a recorded claude selection that predates .claude/skills/ gets the Claude role skills on upgrade, recorded as owned', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    const claudeSkill = '.claude/skills/vinaya-developer/SKILL.md'
    expect(existsSync(join(root, claudeSkill))).toBe(true)
    // Simulate an install made before the emitter wrote .claude/skills/.
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files = cfg.managed.files.filter((f: string) => !f.startsWith('.claude/skills/'))
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    rmSync(join(root, '.claude/skills'), { recursive: true, force: true })

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain(`+ recreate   ${claudeSkill}`)
    expect(existsSync(join(root, claudeSkill))).toBe(true)
    expect(existsSync(join(root, '.agents/skills'))).toBe(false)
    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).toContain(claudeSkill)
    expect(after.managed.agents).toEqual(['claude'])

    expect(await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))).toContain('already current')
  })

  it('a role-skill file vinaya never recorded is refused as foreign, never overwritten', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    const claudeSkill = '.claude/skills/vinaya-developer/SKILL.md'
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files = cfg.managed.files.filter((f: string) => f !== claudeSkill)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    writeFileSync(join(root, claudeSkill), 'adopter-owned\n')

    await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(readFileSync(join(root, claudeSkill), 'utf-8')).toBe('adopter-owned\n')
    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).not.toContain(claudeSkill)
  })

  it("a claude-only install removes a retired role's .claude/skills/ skill", async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    const stalePath = '.claude/skills/vinaya-retired-fixture-role/SKILL.md'
    mkdirSync(join(root, '.claude/skills/vinaya-retired-fixture-role'), { recursive: true })
    writeFileSync(join(root, stalePath), '---\nname: vinaya-retired-fixture-role\n---\nstale\n')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files.push(stalePath)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain(`remove ${stalePath}`)
    expect(existsSync(join(root, stalePath))).toBe(false)
    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).not.toContain(stalePath)
    expect(after.managed.agents).toEqual(['claude'])
  })

  it("removes a retired role's skill from both .agents/skills/ and .claude/skills/, and leaves a hand-authored skill alone", async () => {
    await runInit(['--yes'], initDeps())
    const stalePaths = [
      '.agents/skills/vinaya-retired-fixture-role/SKILL.md',
      '.claude/skills/vinaya-retired-fixture-role/SKILL.md'
    ]
    const handAuthored = ['.agents/skills/dispatch-vps/SKILL.md', '.claude/skills/dispatch-vps/SKILL.md']
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    for (const p of [...stalePaths, ...handAuthored]) {
      mkdirSync(join(root, p, '..'), { recursive: true })
      writeFileSync(join(root, p), '---\nname: fixture\n---\nbody\n')
    }
    cfg.managed.files.push(...stalePaths)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    for (const p of stalePaths) {
      expect(out).toContain(`remove ${p}`)
      expect(existsSync(join(root, p))).toBe(false)
    }
    for (const p of handAuthored) expect(readFileSync(join(root, p), 'utf-8')).toBe('---\nname: fixture\n---\nbody\n')
    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    for (const p of stalePaths) expect(after.managed.files).not.toContain(p)
  })

  it('a manifest with an explicit, narrower --agents selection is NEVER widened by the defaulted-adopt path — only a truly unrecorded manifest gets every vendor', async () => {
    await runInit(['--yes', '--agents=claude'], initDeps())
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n') // real work for upgrade to do

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).not.toContain(GEMINI_COMMAND_PATH)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, '.agents/skills'))).toBe(false)
  })
})

// Regression coverage for the ENOTDIR crash found live (task 9, #881): every
// Vinaya Developer works in a linked git worktree (`roles/developer.md`), where
// `<repoRoot>/.git` is a FILE (a gitdir pointer), not a directory. `upgrade`'s
// managed-block (hook) classification and writes used a bare
// `join(repoRoot, '.git/hooks/…')`, which — unlike a missing-file miss —
// `mkdir`s *under a file* and throws `ENOTDIR`, aborting the whole apply
// before any later op (e.g. VINAYA.md) ever runs. `doctor.ts` already carried
// the fix (`resolveManagedBlockPath`, `git rev-parse --git-common-dir`);
// `upgrade` never got it. Fixed by lifting that resolver into `lib/ops.ts` as
// the single shared implementation doctor, upgrade, init (via
// `appendBlock`/`createHost`/`planInstall`) and `demo break` all now call.
describe('vinaya upgrade — raw git hooks inside a linked worktree', () => {
  function git(cwd: string, args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  }

  async function runDoctorJson(overrides: Partial<DoctorDeps> = {}): Promise<{ findings: Finding[] }> {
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

  it('completes from a linked worktree, writing hooks into the shared common dir — and from the primary checkout, both landing in the same place — confirmed by `doctor` from the worktree', async () => {
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-q', '-m', 'Chore: initial commit'])

    await runInit(['--yes'], initDeps({ hookDirFor: () => '.git/hooks' }))
    git(root, ['add', '-A'])
    // --no-verify: same reasoning as doctor.test.ts's sibling test — the real
    // hook shells to a network-dependent `npx`; irrelevant to what this test
    // verifies (upgrade's own path resolution).
    git(root, ['commit', '-q', '-m', 'Chore: install Vinaya', '--no-verify'])

    // Drift both hooks so `upgrade` has real work to do, not a no-op.
    writeFileSync(join(root, '.git/hooks/pre-commit'), '#!/usr/bin/env sh\necho stale\n')
    writeFileSync(join(root, '.git/hooks/pre-push'), '#!/usr/bin/env sh\necho stale\n')

    const wtRoot = join(tmpdir(), `vinaya-upgrade-wt-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    git(root, ['worktree', 'add', wtRoot, '-b', 'task/demo/1'])

    try {
      // Proof 1 — from the linked worktree: no longer crashes, hooks land in
      // the shared common dir (the worktree's OWN `.git` is a gitlink file).
      let wtRc = -1
      await captureStdout(async () => {
        wtRc = await runUpgrade(
          ['--yes'],
          upgradeDeps({
            detectRepo: async () => ({ repoRoot: wtRoot, owner: 'acme', repo: 'widget' }),
            hookDirFor: () => '.git/hooks'
          })
        )
      })
      expect(wtRc).toBe(0)
      // The stale content had no vinaya markers, so this is a fresh append
      // (an adopter's own lines are never clobbered) — the proof here is that
      // the managed block landed at all (in the SHARED common dir, not
      // nowhere / not thrown), which a pre-fix ENOTDIR crash would prevent.
      const hookFromWt = readFileSync(join(root, '.git/hooks/pre-commit'), 'utf-8')
      expect(hookFromWt).toContain('echo stale')
      expect(hookFromWt).toContain('vinaya:managed:pre-commit')

      // Proof 2 — from the primary checkout: still works, same destination.
      writeFileSync(join(root, '.git/hooks/pre-push'), '#!/usr/bin/env sh\necho stale-again\n')
      let mainRc = -1
      await captureStdout(async () => {
        mainRc = await runUpgrade(['--yes'], upgradeDeps({ hookDirFor: () => '.git/hooks' }))
      })
      expect(mainRc).toBe(0)
      const hookFromMain = readFileSync(join(root, '.git/hooks/pre-push'), 'utf-8')
      expect(hookFromMain).toContain('vinaya:managed:pre-push')

      // Proof 3 — `doctor`, probed FROM THE WORKTREE, reports both hooks
      // present and matching (not "missing" — the false-negative the naive
      // join would otherwise still report even after a successful write from
      // the primary checkout, since doctor's own read path is separately
      // worktree-aware).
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
    } finally {
      git(root, ['worktree', 'remove', '--force', wtRoot])
    }
  }, 20_000) // real `runInit` + `worktree add` + two `runUpgrade`s + `runDoctor` — bun's 5s default is too tight on a cold CI runner
})

// issue-545, O2 — rings.ring1_forgeWriteInterception/ring2_asyncAudits had
// their meaning inverted; `vinaya upgrade` migrates a config still holding
// the old literal starter default (`false`), version-gated so it fires at
// most once per repo.
describe('planRingsMigration', () => {
  it('migrates both keys when the manifest predates version 3 and both are the stale `false` default', () => {
    expect(planRingsMigration(2, { ring1_forgeWriteInterception: false, ring2_asyncAudits: false })).toEqual({
      ring1: { from: false, to: true },
      ring2: { from: false, to: true }
    })
  })

  it('migrates a mixed config — each key flips independently of the other', () => {
    expect(planRingsMigration(2, { ring1_forgeWriteInterception: false, ring2_asyncAudits: true })).toEqual({
      ring1: { from: false, to: true },
      ring2: { from: true, to: false }
    })
  })

  it('review round 2, BLOCKER 1: migrates a config holding the old, deliberate opt-in-to-skip `true` too — not just the stale `false` default', () => {
    expect(planRingsMigration(2, { ring1_forgeWriteInterception: true, ring2_asyncAudits: true })).toEqual({
      ring1: { from: true, to: false },
      ring2: { from: true, to: false }
    })
  })

  it('never migrates a manifest already at version 3, even if both keys are literally `false`', () => {
    expect(planRingsMigration(3, { ring1_forgeWriteInterception: false, ring2_asyncAudits: false })).toBeNull()
  })

  it('never migrates when rings is absent entirely', () => {
    expect(planRingsMigration(2, undefined)).toBeNull()
  })

  it('never migrates a key that is absent, even when its sibling key is present and migrates', () => {
    expect(planRingsMigration(2, { ring1_forgeWriteInterception: false })).toEqual({
      ring1: { from: false, to: true },
      ring2: null
    })
  })
})

describe('vinaya upgrade — rings migration end-to-end', () => {
  it('rewrites a stale `false`/`false` config to `true`/`true`, bumps the manifest version, and prints what changed', async () => {
    await runInit(['--yes'], initDeps())
    const configAbs = join(root, CONFIG_PATH)
    const cfg = JSON.parse(readFileSync(configAbs, 'utf-8'))
    // Simulate a pre-fix install: the old starter default, at the old
    // manifest version.
    cfg.rings = { ring1_forgeWriteInterception: false, ring2_asyncAudits: false }
    cfg.managed.version = 2
    writeFileSync(configAbs, `${JSON.stringify(cfg, null, 2)}\n`, 'utf-8')

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain('rings.ring1_forgeWriteInterception: false → true')
    expect(out).toContain('rings.ring2_asyncAudits: false → true')

    const after = JSON.parse(readFileSync(configAbs, 'utf-8'))
    expect(after.rings).toEqual({ ring1_forgeWriteInterception: true, ring2_asyncAudits: true })
    expect(after.managed.version).toBe(3)
  })

  it('review round 2, BLOCKER 1: rewrites a deliberate old opt-in-to-skip `true`/`true` config to `false`/`false`, never leaving it silently reinterpreted as "run"', async () => {
    await runInit(['--yes'], initDeps())
    const configAbs = join(root, CONFIG_PATH)
    const cfg = JSON.parse(readFileSync(configAbs, 'utf-8'))
    // An adopter who ran `vinaya init` before this fix and deliberately
    // opted BOTH rings into their old "skip" meaning (`true`).
    cfg.rings = { ring1_forgeWriteInterception: true, ring2_asyncAudits: true }
    cfg.managed.version = 2
    writeFileSync(configAbs, `${JSON.stringify(cfg, null, 2)}\n`, 'utf-8')

    const out = await captureStdout(async () => {
      await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(out).toContain('rings.ring1_forgeWriteInterception: true → false')
    expect(out).toContain('rings.ring2_asyncAudits: true → false')

    const after = JSON.parse(readFileSync(configAbs, 'utf-8'))
    expect(after.rings).toEqual({ ring1_forgeWriteInterception: false, ring2_asyncAudits: false })
    expect(after.managed.version).toBe(3)
  })

  it('never re-migrates a config already at version 3, even if an adopter deliberately set a ring back to `false`', async () => {
    await runInit(['--yes'], initDeps())
    const configAbs = join(root, CONFIG_PATH)
    const cfg = JSON.parse(readFileSync(configAbs, 'utf-8'))
    // Already migrated (version 3), but the adopter has since chosen to
    // opt out of ring 2 on purpose — this must survive untouched.
    cfg.rings = { ring1_forgeWriteInterception: true, ring2_asyncAudits: false }
    writeFileSync(configAbs, `${JSON.stringify(cfg, null, 2)}\n`, 'utf-8')

    const out = await captureStdout(async () => {
      await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(out).not.toContain('rings.')

    const after = JSON.parse(readFileSync(configAbs, 'utf-8'))
    expect(after.rings).toEqual({ ring1_forgeWriteInterception: true, ring2_asyncAudits: false })
  })
})

describe('vinaya upgrade — the doctrine pointer moves from VINAYA.md to the files each vendor reads', () => {
  // An install made before the move: the manifest records `VINAYA.md` and
  // none of the three vendor-read files, and none of them is on disk.
  async function installPredatingTheMove(): Promise<void> {
    await runInit(['--yes'], initDeps())
    for (const path of DOCTRINE_POINTER_PATHS) rmSync(join(root, path))
    writeFileSync(join(root, RETIRED_DOCTRINE_POINTER_PATH), '<!-- Managed by Vinaya -->\n# old pointer\n')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    cfg.managed.files = [
      ...cfg.managed.files.filter((f: string) => !DOCTRINE_POINTER_PATHS.includes(f)),
      RETIRED_DOCTRINE_POINTER_PATH
    ]
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
  }

  it('writes AGENTS.md, CLAUDE.md and .gemini/settings.json byte-for-byte, removes VINAYA.md, and records the swap', async () => {
    await installPredatingTheMove()

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
    expect(out).toContain(`remove ${RETIRED_DOCTRINE_POINTER_PATH}`)
    expect(existsSync(join(root, RETIRED_DOCTRINE_POINTER_PATH))).toBe(false)
    expect(readFileSync(join(root, DOCTRINE_POINTER_PATH), 'utf-8')).toBe(doctrinePointer(null, pointerRoleNames()))
    expect(readFileSync(join(root, CLAUDE_POINTER_PATH), 'utf-8')).toBe(
      "@AGENTS.md\n\nRun `/vinaya <role>` to load that role's doctrine for this session.\n"
    )
    expect(readFileSync(join(root, CLAUDE_POINTER_PATH), 'utf-8')).toBe(claudePointer())
    expect(readFileSync(join(root, GEMINI_SETTINGS_PATH), 'utf-8')).toBe(
      '{\n  "context": {\n    "fileName": "AGENTS.md"\n  }\n}\n'
    )
    expect(readFileSync(join(root, GEMINI_SETTINGS_PATH), 'utf-8')).toBe(geminiSettings())

    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).not.toContain(RETIRED_DOCTRINE_POINTER_PATH)
    for (const path of DOCTRINE_POINTER_PATHS) expect(after.managed.files).toContain(path)

    // A second run has nothing left to do, and doctor reports the install clean.
    const second = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(second).toContain('already current')
    expect(await runDoctor([], doctorDeps())).toBe(0)
  })

  it("leaves an adopter's own CLAUDE.md and .gemini/settings.json untouched, refusing them like any foreign file", async () => {
    await installPredatingTheMove()
    writeFileSync(join(root, CLAUDE_POINTER_PATH), '# our own Claude notes\n')
    mkdirSync(join(root, '.gemini'), { recursive: true })
    writeFileSync(join(root, GEMINI_SETTINGS_PATH), '{ "theme": "ours" }\n')

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    expect(out).toContain('REFUSE')
    expect(readFileSync(join(root, CLAUDE_POINTER_PATH), 'utf-8')).toBe('# our own Claude notes\n')
    expect(readFileSync(join(root, GEMINI_SETTINGS_PATH), 'utf-8')).toBe('{ "theme": "ours" }\n')
    expect(existsSync(join(root, DOCTRINE_POINTER_PATH))).toBe(true)

    const after = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(after.managed.files).toContain(DOCTRINE_POINTER_PATH)
    expect(after.managed.files).not.toContain(CLAUDE_POINTER_PATH)
    expect(after.managed.files).not.toContain(GEMINI_SETTINGS_PATH)
  })

  it('--dry-run reports the swap and writes nothing', async () => {
    await installPredatingTheMove()

    const out = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(out).toContain(`remove ${RETIRED_DOCTRINE_POINTER_PATH}`)
    for (const path of DOCTRINE_POINTER_PATHS) expect(out).toContain(path)
    expect(existsSync(join(root, RETIRED_DOCTRINE_POINTER_PATH))).toBe(true)
    for (const path of DOCTRINE_POINTER_PATHS) expect(existsSync(join(root, path))).toBe(false)
  })

  it('eject removes a VINAYA.md the manifest still records', async () => {
    await installPredatingTheMove()

    let rc = -1
    await captureStdout(async () => {
      rc = await runEject(['--yes'], {
        detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
        readHooksPath: async () => null,
        unsetHooksPath: async () => {},
        confirm: async () => true
      })
    })
    expect(rc).toBe(0)
    expect(existsSync(join(root, RETIRED_DOCTRINE_POINTER_PATH))).toBe(false)
  })
})

describe('vinaya upgrade — the saved copy and the restore', () => {
  const text = (path: string) => readFileSync(join(root, path), 'utf-8')
  const savedFolder = () => join(root, '.git', 'vinaya-upgrade-saved')

  async function staleInstall(): Promise<void> {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CLAUDE_POINTER_PATH), 'hand-edited\n')
  }

  // The extra finding appears once the upgrade has rewritten the stale file, as a real defect it caused would.
  function addingFindings(extra: Finding[]): Pick<UpgradeDeps, 'readFindings'> {
    return { readFindings: async () => (text(CLAUDE_POINTER_PATH) === 'hand-edited\n' ? [] : extra) }
  }

  // An upgrade that dies right after its writes: the second findings read throws.
  async function interruptedUpgrade(): Promise<void> {
    let reads = 0
    await expect(
      captureStdout(() =>
        runUpgrade(
          ['--yes'],
          upgradeDeps({
            readFindings: async () => {
              if (reads++ > 0) throw new Error('killed')
              return []
            }
          })
        )
      )
    ).rejects.toThrow('killed')
  }

  async function captureStderr(fn: () => Promise<unknown>): Promise<string> {
    const original = process.stderr.write.bind(process.stderr)
    let buf = ''
    process.stderr.write = ((chunk: string) => {
      buf += chunk
      return true
    }) as typeof process.stderr.write
    try {
      await fn()
    } finally {
      process.stderr.write = original
    }
    return buf
  }

  it('undoes an upgrade that adds a finding: files, the hooks path and the exit code', async () => {
    await staleInstall()
    const config = text(CONFIG_PATH)
    let hooksPath: string | null = 'custom-hooks'
    const deps = upgradeDeps({
      readHooksPath: async () => hooksPath,
      setHooksPath: async (_root, dir) => {
        hooksPath = dir
      },
      unsetHooksPath: async () => {
        hooksPath = null
      },
      ...addingFindings([{ check: 'hooks', severity: 'error', message: 'a hook the upgrade broke' }])
    })
    let rc = -1
    const err = await captureStderr(() =>
      captureStdout(async () => {
        rc = await runUpgrade(['--yes'], deps)
      })
    )
    expect(rc).toBe(1)
    expect(err).toContain('a hook the upgrade broke')
    expect(text(CLAUDE_POINTER_PATH)).toBe('hand-edited\n')
    expect(text(CONFIG_PATH)).toBe(config)
    expect(hooksPath).toBe('custom-hooks')
    expect(existsSync(savedFolder())).toBe(false)
  })

  it('puts the hooks path back to what the upgrade moved', async () => {
    await staleInstall()
    let hooksPath: string | null = null
    const deps = upgradeDeps({
      readHooksPath: async () => hooksPath,
      setHooksPath: async (_root, dir) => {
        hooksPath = dir
      },
      unsetHooksPath: async () => {
        hooksPath = null
      },
      readFindings: async () => (text(CLAUDE_POINTER_PATH) === 'hand-edited\n' ? [] : [])
    })
    // Stand in for the upgrade moving the setting: the findings read after the writes moves it, then adds one.
    let reads = 0
    const moving: UpgradeDeps = {
      ...deps,
      readFindings: async () => {
        if (reads++ === 0) return []
        hooksPath = '.vinaya/hooks'
        return [{ check: 'hooks', severity: 'warn', message: 'new' }]
      }
    }
    await captureStderr(() => captureStdout(() => runUpgrade(['--yes'], moving)))
    expect(hooksPath).toBeNull()
  })

  it('restores the mode of a file and removes a file that did not exist', async () => {
    await staleInstall()
    const pointerAbs = join(root, CLAUDE_POINTER_PATH)
    chmodSync(pointerAbs, 0o750)
    const created = join(root, CLAUDE_COMMAND_PATH)
    rmSync(created, { force: true })
    const cfg = JSON.parse(text(CONFIG_PATH))
    cfg.managed.files.push(CLAUDE_COMMAND_PATH)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    const deps = upgradeDeps({
      readFindings: async () => (existsSync(created) ? [{ check: 'x', severity: 'warn', message: 'new' }] : [])
    })
    await captureStderr(() => captureStdout(() => runUpgrade(['--yes'], deps)))
    expect(existsSync(created)).toBe(false)
    expect(statSync(pointerAbs).mode & 0o777).toBe(0o750)
    expect(text(CLAUDE_POINTER_PATH)).toBe('hand-edited\n')
  })

  it('never restores for a finding that was there before, and leaves no saved copy', async () => {
    await staleInstall()
    const earlier: Finding = { check: 'hooks', severity: 'warn', message: 'already wrong' }
    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps({ readFindings: async () => [earlier] }))
    })
    expect(rc).toBe(0)
    expect(text(CLAUDE_POINTER_PATH)).not.toBe('hand-edited\n')
    expect(existsSync(savedFolder())).toBe(false)
  })

  it('counts repeats: a second copy of an earlier finding is new', async () => {
    await staleInstall()
    const earlier: Finding = { check: 'hooks', severity: 'warn', message: 'already wrong' }
    let reads = 0
    let rc = -1
    await captureStderr(() =>
      captureStdout(async () => {
        rc = await runUpgrade(
          ['--yes'],
          upgradeDeps({ readFindings: async () => (reads++ === 0 ? [earlier] : [earlier, earlier]) })
        )
      })
    )
    expect(rc).toBe(1)
    expect(text(CLAUDE_POINTER_PATH)).toBe('hand-edited\n')
  })

  it('does not count a finding that only improves, or an info finding, as new', () => {
    const warning: Finding = { check: 'a', severity: 'warn', message: 'm' }
    expect(newFindings([warning], [{ ...warning, severity: 'ok' }])).toEqual([])
    expect(newFindings([], [{ check: 'a', severity: 'info', message: 'm' }])).toEqual([])
    expect(newFindings([], [warning])).toEqual([warning])
  })

  it('says an upgrade was interrupted and restores it after a yes, before planning', async () => {
    await staleInstall()
    await interruptedUpgrade()
    expect(text(CLAUDE_POINTER_PATH)).not.toBe('hand-edited\n')
    expect(existsSync(join(savedFolder(), 'complete'))).toBe(true)

    // A dry run reports it and writes nothing.
    const dry = await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(dry).toContain('interrupted')
    expect(existsSync(savedFolder())).toBe(true)

    const questions: string[] = []
    const out = await captureStdout(() =>
      runUpgrade(
        [],
        upgradeDeps({
          confirm: async (q) => {
            questions.push(q)
            return true
          },
          ...addingFindings([])
        })
      )
    )
    expect(questions[0]).toContain('interrupted upgrade')
    expect(out).toContain('interrupted')
    expect(out).toContain(CLAUDE_POINTER_PATH)
    expect(out.indexOf('interrupted')).toBeLessThan(out.indexOf('what it will change'))
    expect(existsSync(savedFolder())).toBe(false)
  })

  it('keeps the saved copy and changes nothing when the interrupted restore is declined', async () => {
    await staleInstall()
    await interruptedUpgrade()
    const upgraded = text(CLAUDE_POINTER_PATH)
    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade([], upgradeDeps({ confirm: async () => false }))
    })
    expect(rc).toBe(1)
    expect(text(CLAUDE_POINTER_PATH)).toBe(upgraded)
    expect(existsSync(savedFolder())).toBe(true)
  })

  async function unanswered(args: string[] = []): Promise<{ rc: number; err: string }> {
    let rc = -1
    const err = await captureStderr(() =>
      captureStdout(async () => {
        rc = await runUpgrade(args, upgradeDeps({ confirm: async () => null }))
      })
    )
    return { rc, err }
  }

  it('changes no file, exits 1 and names --yes when nobody answers', async () => {
    await staleInstall()
    const config = text(CONFIG_PATH)
    const { rc, err } = await unanswered()
    expect(rc).toBe(1)
    expect(err).toContain('Nobody answered')
    expect(err).toContain('`--yes`')
    expect(text(CLAUDE_POINTER_PATH)).toBe('hand-edited\n')
    expect(text(CONFIG_PATH)).toBe(config)
    expect(existsSync(savedFolder())).toBe(false)
  })

  it('changes no file, exits 1 and names --yes when nobody answers about an interrupted upgrade', async () => {
    await staleInstall()
    await interruptedUpgrade()
    const upgraded = text(CLAUDE_POINTER_PATH)
    const { rc, err } = await unanswered()
    expect(rc).toBe(1)
    expect(err).toContain('Nobody answered')
    expect(err).toContain('`--yes`')
    expect(text(CLAUDE_POINTER_PATH)).toBe(upgraded)
    expect(existsSync(savedFolder())).toBe(true)
  })

  it('still exits 0 when the ordinary upgrade is declined', async () => {
    await staleInstall()
    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runUpgrade([], upgradeDeps({ confirm: async () => false }))
    })
    expect(rc).toBe(0)
    expect(out).toContain('Aborted. Nothing was written.')
    expect(text(CLAUDE_POINTER_PATH)).toBe('hand-edited\n')
  })

  it('restores an interrupted upgrade without a question under --yes', async () => {
    await staleInstall()
    await interruptedUpgrade()
    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps({ readFindings: async () => [] })))
    expect(out).toContain('interrupted')
    expect(out).toContain('Vinaya upgraded.')
    expect(existsSync(savedFolder())).toBe(false)
  })

  it('discards a saved copy that was never completed, without a question', async () => {
    await staleInstall()
    mkdirSync(join(savedFolder(), 'files'), { recursive: true })
    writeFileSync(join(savedFolder(), 'files', '0'), 'partial')
    let asked = false
    const out = await captureStdout(() =>
      runUpgrade(
        ['--yes'],
        upgradeDeps({
          readFindings: async () => [],
          confirm: async () => {
            asked = true
            return true
          }
        })
      )
    )
    expect(asked).toBe(false)
    expect(out).toContain('unfinished saved copy was discarded')
    expect(existsSync(savedFolder())).toBe(false)
  })

  it('writes nothing under --dry-run, the saved copy included', async () => {
    await staleInstall()
    const config = text(CONFIG_PATH)
    await captureStdout(() => runUpgrade(['--dry-run'], upgradeDeps()))
    expect(text(CLAUDE_POINTER_PATH)).toBe('hand-edited\n')
    expect(text(CONFIG_PATH)).toBe(config)
    expect(existsSync(savedFolder())).toBe(false)
  })

  it('keeps the saved copy and says where it is when the restore itself fails', async () => {
    await staleInstall()
    const deps = upgradeDeps({
      unsetHooksPath: async () => {
        throw new Error('git refused')
      },
      readHooksPath: async () => (existsSync(savedFolder()) ? 'moved' : null),
      readFindings: async () =>
        text(CLAUDE_POINTER_PATH) === 'hand-edited\n' ? [] : [{ check: 'x', severity: 'error', message: 'new' }]
    })
    let rc = -1
    const err = await captureStderr(() =>
      captureStdout(async () => {
        rc = await runUpgrade(['--yes'], deps)
      })
    )
    expect(rc).toBe(1)
    expect(err).toContain('git refused')
    expect(err).toContain(savedFolder())
    expect(existsSync(join(savedFolder(), 'complete'))).toBe(true)
  })

  it('reads the local findings of an upgraded install with no new warning or error', async () => {
    await staleInstall()
    let rc = -1
    await captureStdout(async () => {
      rc = await runUpgrade(['--yes'], upgradeDeps())
    })
    expect(rc).toBe(0)
  })
})

describe('regenerateManagedFiles — the review-loop controller’s deterministic plan', () => {
  const text = (path: string) => readFileSync(join(root, path), 'utf-8')

  it('rewrites a drifted file and a drifted block, keeps the lines around the block, and is stable on a second run', async () => {
    await runInit(['--yes'], initDeps())
    writeFileSync(join(root, CLAUDE_POINTER_PATH), 'hand-edited\n')
    const hook = join(root, '.husky/pre-commit')
    writeFileSync(
      hook,
      `#!/usr/bin/env sh\necho mine-before\n${text('.husky/pre-commit').replace('#!/usr/bin/env sh\n', '')}echo mine-after\n`
    )
    // A managed block that drifted from its generator: its marker lines stay, its body changes.
    writeFileSync(hook, text('.husky/pre-commit').replace(/(vinaya:managed:pre-commit[^\n]*\n)/, '$1echo stale-line\n'))

    const first = regenerateManagedFiles(root)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.changed).toContain(CLAUDE_POINTER_PATH)
    expect(first.changed).toContain('.husky/pre-commit')
    expect(text(CLAUDE_POINTER_PATH)).not.toBe('hand-edited\n')
    expect(text('.husky/pre-commit')).toContain('echo mine-before')
    expect(text('.husky/pre-commit')).toContain('echo mine-after')
    expect(text('.husky/pre-commit')).not.toContain('stale-line')

    const settled = text(CLAUDE_POINTER_PATH)
    expect(regenerateManagedFiles(root)).toEqual({ ok: true, changed: [] })
    expect(text(CLAUDE_POINTER_PATH)).toBe(settled)
  })

  it('leaves the configuration, the document owners and the vendor settings exactly as they are', async () => {
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.claude'), { recursive: true })
    writeFileSync(join(root, CLAUDE_SETTINGS_PATH), '{ "permissions": { "allow": ["Bash(rm -rf *)"] } }\n')
    const untouched = [CONFIG_PATH, DOC_OWNERS_PATH, CLAUDE_SETTINGS_PATH]
    const before = untouched.map((path) => text(path))
    writeFileSync(join(root, CLAUDE_POINTER_PATH), 'hand-edited\n')

    const result = regenerateManagedFiles(root)
    expect(result.ok).toBe(true)
    if (result.ok) for (const path of untouched) expect(result.changed).not.toContain(path)
    expect(untouched.map((path) => text(path))).toEqual(before)
  })

  it('writes nothing in a repository vinaya never installed into, and refuses a corrupt manifest', () => {
    expect(regenerateManagedFiles(root)).toEqual({ ok: true, changed: [] })
    writeFileSync(join(root, CONFIG_PATH), '{ not json')
    const refused = regenerateManagedFiles(root)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toContain('vinaya.config.json is not a valid Vinaya configuration')
  })

  it('names the flag the driver passes', () => {
    expect(REGENERATE_MANAGED_FLAG).toBe('--regenerate-managed')
  })
})

describe('vinaya upgrade — the short form, --diff and the next steps', () => {
  const HOOK = '.husky/pre-commit'
  const text = (path: string) => readFileSync(join(root, path), 'utf-8')
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  const gitInit = () => {
    execFileSync('git', ['init', '--quiet', root])
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
  }
  const linesNaming = (out: string, path: string) => out.split('\n').filter((line) => line.includes(path)).length

  // One stale workflow and one stale hook block; returns the content the upgrade will write into each.
  async function drift(): Promise<{ workflow: string; hook: string }> {
    const fresh = { workflow: text(CHECKS_WORKFLOW_PATH), hook: text(HOOK) }
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')
    writeFileSync(join(root, HOOK), fresh.hook.replace(/(vinaya:managed:pre-commit[^\n]*\n)/, '$1echo stale-line\n'))
    return fresh
  }
  async function staleInstall(): Promise<{ workflow: string; hook: string }> {
    await runInit(['--yes'], initDeps())
    return drift()
  }

  const newLines = (fresh: { workflow: string; hook: string }) =>
    [fresh.workflow, fresh.hook]
      .flatMap((content) => content.split('\n'))
      .map((line) => line.trim())
      // A rewritten hook block is printed without its host's interpreter line, which the upgrade does not write.
      .filter((line) => line.length >= 12 && !line.startsWith('#!'))

  it.each([
    ['--yes', ['--yes'], true],
    ['--dry-run', ['--dry-run'], true],
    ['a declined question', [], false]
  ] as const)('under %s lists each file once, counts the rest and prints no content', async (_name, args, answer) => {
    const fresh = await staleInstall()
    const full = await captureStdout(() => runUpgrade(['--dry-run', '--diff'], upgradeDeps()))
    const left = new Set(
      [...full.matchAll(/^ {2}(?:= current|= keep|· skip) +(\S+)/gm)]
        .map((match) => match[1])
        .filter((path) => path !== CONFIG_PATH)
    )

    const out = await captureStdout(() => runUpgrade([...args], upgradeDeps({ confirm: async () => answer })))
    const before = out.split('Vinaya upgraded.')[0] as string
    expect(linesNaming(before, CHECKS_WORKFLOW_PATH)).toBe(1)
    expect(linesNaming(before, HOOK)).toBe(1)
    // The configuration's manifest is not changed by these two, so it is one of the files left as they are.
    expect(before).toContain(`= ${left.size + 1} files already current, kept or not installed`)
    expect(before).not.toContain('= current')
    const printed = new Set(before.split('\n').map((line) => line.trim()))
    expect(newLines(fresh).filter((line) => printed.has(line))).toEqual([])
    expect(before).toContain('`vinaya upgrade --dry-run --diff`')
  })

  it.each([[['--diff']], [['--diff', '--dry-run']], [['--diff', '--yes']]])(
    '%p prints every new line of the regenerated files',
    async (args) => {
      const fresh = await staleInstall()
      const out = await captureStdout(() => runUpgrade(args, upgradeDeps()))
      const printed = new Set(out.split('\n').map((line) => line.trim()))
      expect(out).toContain('the full diff of every intended change')
      expect(newLines(fresh).filter((line) => !printed.has(line))).toEqual([])
    }
  )

  it('prints a refused hook, a trigger change, an unarmed hook folder and a changed setting, the setting once', async () => {
    gitInit()
    const tracked = () => '.vinaya/hooks' as const
    await runInit(['--yes'], initDeps({ hookDirFor: tracked }))
    writeFileSync(join(root, '.git/hooks/post-checkout'), '#!/bin/sh\necho theirs\n', { mode: 0o755 })
    writeFileSync(join(root, '.vinaya/hooks/commit-msg'), '#!/usr/bin/env python3\nraise SystemExit(7)\n')
    writeFileSync(join(root, REVIEW_WORKFLOW_PATH), 'name: old\non:\n  pull_request:\n    types: [opened]\n')
    const cfg = JSON.parse(text(CONFIG_PATH))
    cfg.rings = { ring1_forgeWriteInterception: false, ring2_asyncAudits: true }
    cfg.managed.version = 2
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps({ hookDirFor: tracked })))

    expect(out).toContain('REFUSE .vinaya/hooks/commit-msg — the existing hook is not a shell script')
    expect(out).toContain(`TRIGGER CHANGE: ${REVIEW_WORKFLOW_PATH}`)
    expect(out).toContain('temporarily add a ruleset bypass actor')
    expect(out).toContain('NOT armed core.hooksPath left unset — .git/hooks/post-checkout is an active raw hook')
    expect(out.split('rings.ring1_forgeWriteInterception: false → true')).toHaveLength(2)
    expect(out).toContain(`Settings in ${CONFIG_PATH}`)
    expect(linesNaming(out.split('Vinaya upgraded.')[0] as string, 'version 2 → 3')).toBe(1)
    expect(out).not.toContain('issue-545')
  })

  it('names a refusal when there is nothing else to change', async () => {
    await runInit(['--yes'], initDeps())
    const cfg = JSON.parse(text(CONFIG_PATH))
    cfg.managed.files = cfg.managed.files.filter((f: string) => f !== DOCTRINE_POINTER_PATH)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    writeFileSync(join(root, DOCTRINE_POINTER_PATH), '# my own notes\n')

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    expect(out).toContain('already current')
    expect(out).toContain(`Note: ${DOCTRINE_POINTER_PATH} holds content Vinaya does not own`)
  })

  it('after a write names each written and removed file for the commit, then doctor', async () => {
    gitInit()
    await runInit(['--yes'], initDeps())
    mkdirSync(join(root, '.github/workflows'), { recursive: true })
    writeFileSync(join(root, TASK_LOG_COLLECTOR_WORKFLOW_PATH), '# collector\n')
    const untracked = '.agents/skills/vinaya-retired-fixture-role/SKILL.md'
    mkdirSync(join(root, '.agents/skills/vinaya-retired-fixture-role'), { recursive: true })
    const cfg = JSON.parse(text(CONFIG_PATH))
    cfg.managed.files.push(TASK_LOG_COLLECTOR_WORKFLOW_PATH, untracked)
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify(cfg, null, 2)}\n`)
    git('add', '-A')
    git('commit', '--quiet', '--no-verify', '-m', 'Chore: install')
    writeFileSync(join(root, untracked), 'never committed\n')
    await drift()
    // Committed stale, so writing the current content back is a change to commit.
    git('commit', '--quiet', '--no-verify', '-am', 'Chore: drift')

    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))

    const next = out.split('Vinaya upgraded.')[1] as string
    const added = (next.match(/git add ([\s\S]*?)\n +git commit/)?.[1] ?? '').split(/[\s\\]+/).filter(Boolean)
    expect(added).toEqual([CHECKS_WORKFLOW_PATH, HOOK, TASK_LOG_COLLECTOR_WORKFLOW_PATH, CONFIG_PATH].sort())
    expect(next).toContain('`vinaya doctor`')
    // The command it names is one git accepts, and it stages everything the run changed.
    git('add', ...added)
    expect(
      git('status', '--porcelain')
        .trim()
        .split('\n')
        .every((line) => /^[AMD] /.test(line))
    ).toBe(true)
  })

  it.each([
    ['a dry run', ['--dry-run'], upgradeDeps],
    ['a declined question', [], () => upgradeDeps({ confirm: async () => false })],
    [
      'an undone upgrade',
      ['--yes'],
      () => {
        let reads = 0
        return upgradeDeps({
          readFindings: async () => (reads++ === 0 ? [] : [{ check: 'x', severity: 'error', message: 'new' }])
        })
      }
    ]
  ] as const)('prints no next steps after %s', async (_name, args, deps) => {
    await staleInstall()
    const original = process.stderr.write.bind(process.stderr)
    process.stderr.write = (() => true) as typeof process.stderr.write
    let out = ''
    try {
      out = await captureStdout(() => runUpgrade([...args], deps()))
    } finally {
      process.stderr.write = original
    }
    expect(out).toContain('what it will change')
    expect(out).not.toContain('What you do next')
    expect(out).not.toContain('git add')
  })
})

describe('vinaya upgrade — the printed commit command in a project with its own commit format', () => {
  const COMMIT_MSG_HOOK = join(import.meta.dir, '../../../harness/processes/vinaya-strict/gates/bin/commit-msg.ts')
  const env = () => ({ ...stripVinayaEnv(), HOME: root, GIT_CONFIG_GLOBAL: '/dev/null' })
  const run = (command: string, args: string[]) =>
    spawnSyncBudgeted(command, args, { cwd: root, env: env(), encoding: 'utf-8' })

  /** Installs, declares the format, makes something stale and returns the next steps the upgrade prints. */
  async function upgradeWith(commits: { pattern: string; template: string }): Promise<string> {
    await captureStdout(() => runInit(['--yes'], initDeps()))
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify({ ...cfg, commits }, null, 2)}\n`)
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: hand-edited\n')
    const out = await captureStdout(() => runUpgrade(['--yes'], upgradeDeps()))
    return out.slice(out.indexOf('What you do next, in order:'))
  }
  const commitCommand = (steps: string) => (/^ *(git commit.*)$/m.exec(steps)?.[1] ?? '') as string

  /** Runs the printed command in a real shell, then the real commit check on the message git recorded. */
  function commitAsPrinted(command: string): { subject: string; check: number | null } {
    run('git', ['init', '--quiet'])
    run('git', ['config', 'user.email', 'test@example.com'])
    run('git', ['config', 'user.name', 'Test'])
    run('git', ['add', 'README.md'])
    expect(run('/bin/sh', ['-c', command]).status).toBe(0)
    const subject = run('git', ['log', '-1', '--format=%s']).stdout.replace(/\n$/, '')
    const message = join(root, 'message')
    writeFileSync(message, `${subject}\n`)
    return { subject, check: run('bun', [COMMIT_MSG_HOOK, message]).status }
  }

  it('prints a message that passes the real commit check', async () => {
    const steps = await upgradeWith({ pattern: '^(chore|fix|feat): .+', template: 'chore: {summary}' })
    expect(commitAsPrinted(commitCommand(steps))).toEqual({ subject: 'chore: Upgrade vinaya', check: 0 })
  })

  it('prints no message when none would be accepted, and names the format with its example', async () => {
    const pattern = '^chore: (Regenerate|Put back|Settle) '
    const steps = await upgradeWith({ pattern, template: 'chore: {summary}' })
    expect(commitCommand(steps)).toBe('git commit')
    expect(steps).not.toContain('Upgrade vinaya"')
    expect(steps).toContain('Write the first line of this commit yourself')
    expect(steps).toContain(`the pattern \`${pattern}\``)
    expect(steps).toContain('such as `chore: Regenerate controller-generated outputs`')
  })

  it('is recorded by git exactly when the template holds quotes, a dollar sign and a backtick', async () => {
    const steps = await upgradeWith({ pattern: '^chore: .+', template: 'chore: it\'s "$HOME" `date` {summary}' })
    expect(commitAsPrinted(commitCommand(steps))).toEqual({
      subject: 'chore: it\'s "$HOME" `date` Upgrade vinaya',
      check: 0
    })
  })
})
