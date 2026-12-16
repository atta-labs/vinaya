/**
 * The review-loop driver installs the task worktree's own dependencies once
 * per driver process, before the Developer's first prompt. The loop is driven
 * through the shared in-process harness; the real implementation is called
 * only on a directory with no `bun.lock`, where it must do nothing.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import {
  cleanupWorlds,
  defaultDeveloperTurnOutput,
  developerPublishesViaToolsDeps,
  makeInProcessDeps,
  makeWorld,
  runLoopInProcess,
  withWorldEnv,
  type LoopWorld
} from './dev-review-loop-harness.js'
import { loopLogPathFor } from '@harness/kernel/log/client/loop-log.js'
import {
  defaultInstallWorktreeDependencies,
  worktreeInstallEnv,
  type LoopDeps
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop.js'
import {
  dependencyInputsDigestOf,
  readInstalledInputs,
  worktreeDependencyInputsDigest
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-defaults.js'

afterEach(cleanupWorlds)

function worktreePath(world: LoopWorld): string {
  return join(world.repoRoot, '.worktrees', world.branch)
}

/** The default Developer deps, also recording the prompts the Developer receives. */
function recordingDeps(world: LoopWorld): { deps: Partial<LoopDeps>; prompts: string[] } {
  const base = makeInProcessDeps(world)
  const prompts: string[] = []
  const dispatchRole: LoopDeps['dispatchRole'] = async (role, agent, prompt, opts) => {
    if (role === 'developer') {
      prompts.push(prompt)
      world.dispatchCountByRole.developer = prompts.length
      world.dispatches.push({ role, round: opts.round ?? 1, resumeId: 'dev-session-1' })
      return {
        exitCode: 0,
        durationMs: 1,
        usage: { input: 10, output: 5 },
        resumeId: 'dev-session-1',
        timedOut: false,
        effectId: `eff-dev-${prompts.length}`,
        turnOutput: defaultDeveloperTurnOutput(prompt)
      }
    }
    return base.dispatchRole!(role, agent, prompt, opts)
  }
  return { deps: { ...base, dispatchRole }, prompts }
}

async function readDriverLog(world: LoopWorld): Promise<string> {
  return withWorldEnv(world, () => readFileSync(loopLogPathFor(null, world.task), 'utf8'))
}

const READY_LINE = 'Worktree dependencies ready in'

describe('installing the task worktree dependencies before the Developer starts', () => {
  it('a fresh start installs once, on the worktree, before the first Developer prompt', async () => {
    const world = makeWorld({ worktreeExists: true })
    const { deps, prompts } = recordingDeps(world)
    await runLoopInProcess(world, { task: world.task, agent: 'claude' }, deps)

    expect(prompts.length).toBeGreaterThan(0)
    expect(world.dependencyInstalls).toEqual([{ worktreePath: worktreePath(world), promptsSoFar: 0 }])
  })

  it('a start onto a worktree created from the pushed branch installs once before the first prompt', async () => {
    const world = makeWorld({ developerPushed: true, worktreeFromRemoteCreatesDir: true })
    expect(existsSync(worktreePath(world))).toBe(false)
    const { deps } = recordingDeps(world)
    await runLoopInProcess(
      world,
      { task: world.task, agent: 'claude' },
      {
        ...deps,
        findOpenPrForBranch: (branch) =>
          world.dispatchCountByRole.developer ? { number: world.prNumber, branch } : null
      }
    )

    expect(world.worktreesFromRemote).toHaveLength(1)
    expect(world.dependencyInstalls).toEqual([{ worktreePath: worktreePath(world), promptsSoFar: 0 }])
  })

  it('a run of several rounds installs exactly once', async () => {
    const world = makeWorld({
      worktreeExists: true,
      roleOutcomes: {
        1: {
          reviewer: {
            findings: 'BLOCKER|apps/cli/src/lib/x.ts:1|fix the behavior',
            report: 'BRIEF_CONFORMANCE: yes\nSPEC_CONFORMANCE: yes\nSCOPE: small\nTESTS: pass\nDOCS: n/a\n',
            objectives: 'O1|MET|done.\n',
            sessionId: 'rev-session-1'
          }
        }
      }
    })
    const publishing = developerPublishesViaToolsDeps(world, { header: 'Fix(cli): address blocking review' })
    await runLoopInProcess(world, { task: world.task, agent: 'claude' }, publishing)

    expect(world.dispatches.some((d) => d.role === 'developer' && d.round === 2)).toBe(true)
    expect(world.dependencyInstalls).toHaveLength(1)
  })

  it('a failing install pauses as infrastructure with the output in the detail and no Developer prompt', async () => {
    const world = makeWorld({ worktreeExists: true, dependencyInstallFailure: 'error: lockfile had changes' })
    const { deps, prompts } = recordingDeps(world)
    const result = await runLoopInProcess(world, { task: world.task, agent: 'claude' }, deps)

    expect(result.finalDecision.type).toBe('pause')
    const decision = result.finalDecision as { reason: string; detail: string }
    expect(decision.reason).toBe('infrastructure')
    expect(decision.detail).toContain('error: lockfile had changes')
    expect(decision.detail).toContain(worktreePath(world))
    expect(prompts).toHaveLength(0)
  })

  it('a one-round run logs one ready line naming the worktree, before the first round starts', async () => {
    const world = makeWorld({ worktreeExists: true })
    const { deps } = recordingDeps(world)
    await runLoopInProcess(world, { task: world.task, agent: 'claude' }, deps)

    const log = await readDriverLog(world)
    expect(log.split(READY_LINE)).toHaveLength(2)
    // The log redacts a path under the home directory to `~`; elsewhere it is unchanged.
    const home = homedir()
    const worktree = worktreePath(world)
    const logged = worktree.startsWith(`${home}/`) ? `~${worktree.slice(home.length)}` : worktree
    expect(log).toMatch(new RegExp(`${READY_LINE} ${logged.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} after \\d+\\.\\ds`))
    expect(log.indexOf(READY_LINE)).toBeLessThan(log.indexOf('Developer starting round 1'))
  })

  it('a run of several rounds logs exactly one ready line', async () => {
    const world = makeWorld({
      worktreeExists: true,
      roleOutcomes: {
        1: {
          reviewer: {
            findings: 'BLOCKER|apps/cli/src/lib/x.ts:1|fix the behavior',
            report: 'BRIEF_CONFORMANCE: yes\nSPEC_CONFORMANCE: yes\nSCOPE: small\nTESTS: pass\nDOCS: n/a\n',
            objectives: 'O1|MET|done.\n',
            sessionId: 'rev-session-1'
          }
        }
      }
    })
    const publishing = developerPublishesViaToolsDeps(world, { header: 'Fix(cli): address blocking review' })
    await runLoopInProcess(world, { task: world.task, agent: 'claude' }, publishing)

    expect(world.dispatches.some((d) => d.role === 'developer' && d.round === 2)).toBe(true)
    expect((await readDriverLog(world)).split(READY_LINE)).toHaveLength(2)
  })

  it('a failing install logs no ready line', async () => {
    const world = makeWorld({ worktreeExists: true, dependencyInstallFailure: 'error: lockfile had changes' })
    const { deps } = recordingDeps(world)
    const result = await runLoopInProcess(world, { task: world.task, agent: 'claude' }, deps)

    expect(result.finalDecision.type).toBe('pause')
    expect(await readDriverLog(world)).not.toContain(READY_LINE)
  })

  it('the real implementation leaves a worktree with no bun.lock alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'worktree-install-'))
    try {
      mkdirSync(join(dir, 'src'))
      expect(() => defaultInstallWorktreeDependencies(dir)).not.toThrow()
      expect(readdirSync(dir)).toEqual(['src'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  describe('the record of the installed dependency inputs', () => {
    const git = (dir: string, ...args: string[]) => {
      const env = { ...process.env }
      for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
      return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        env,
        encoding: 'utf8'
      }).trim()
    }

    /** A repository with a manifest that has no dependencies and the lockfile that matches it. */
    const repoWithLock = (): string => {
      const dir = mkdtempSync(join(tmpdir(), 'worktree-install-record-'))
      git(dir, 'init', '-q', '-b', 'main')
      writeFileSync(join(dir, '.gitignore'), 'node_modules\n')
      writeFileSync(join(dir, 'package.json'), '{ "name": "record-fixture", "version": "1.0.0" }\n')
      mkdirSync(join(dir, 'dep'))
      writeFileSync(join(dir, 'dep', 'package.json'), '{ "name": "dep", "version": "1.0.0" }\n')
      writeFileSync(
        join(dir, 'package.json'),
        '{ "name": "record-fixture", "version": "1.0.0", "dependencies": { "dep": "file:./dep" } }\n'
      )
      writeFileSync(
        join(dir, 'bun.lock'),
        '{\n  "lockfileVersion": 2,\n  "configVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "record-fixture",\n      "dependencies": {\n        "dep": "file:./dep",\n      },\n    },\n  },\n  "packages": {\n    "dep": ["dep@file:dep", {}],\n  }\n}\n'
      )
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'base')
      return dir
    }

    it('a successful install records the inputs it installed, and the record matches the head’s digest', () => {
      const dir = repoWithLock()
      try {
        expect(readInstalledInputs(dir)).toBeNull()
        defaultInstallWorktreeDependencies(dir)
        const recorded = readInstalledInputs(dir)
        expect(recorded).toMatch(/^[0-9a-f]{64}$/)
        expect(recorded).toBe(worktreeDependencyInputsDigest(dir))
        // The record sits in the git directory, never in the tracked tree.
        expect(git(dir, 'status', '--porcelain')).toBe('')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }, 60_000)

    it('a failed install records nothing and keeps the earlier record', () => {
      const dir = repoWithLock()
      try {
        defaultInstallWorktreeDependencies(dir)
        const earlier = readInstalledInputs(dir)
        // A dependency the lockfile does not carry: the frozen install refuses.
        mkdirSync(join(dir, 'other'))
        writeFileSync(join(dir, 'other', 'package.json'), '{ "name": "other", "version": "1.0.0" }\n')
        writeFileSync(
          join(dir, 'package.json'),
          '{ "name": "record-fixture", "version": "1.0.0", "dependencies": { "dep": "file:./dep", "other": "file:./other" } }\n'
        )
        git(dir, 'add', '-A')
        git(dir, 'commit', '-q', '-m', 'dependency')
        expect(() => defaultInstallWorktreeDependencies(dir)).toThrow('dependency install failed')
        expect(readInstalledInputs(dir)).toBe(earlier)
        expect(worktreeDependencyInputsDigest(dir)).not.toBe(earlier)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }, 60_000)

    it('the digest follows tracked files named as inputs at any depth, and nothing else', () => {
      const entry = (blob: string, path: string) => `100644 ${blob} 0\t${path}\0`
      const base = entry('a1', 'bun.lock') + entry('b2', 'packages/x/package.json') + entry('c3', 'src/index.ts')
      const digest = dependencyInputsDigestOf(base)
      expect(dependencyInputsDigestOf(base + entry('d4', 'README.md'))).toBe(digest)
      expect(dependencyInputsDigestOf(entry('b2', 'packages/x/package.json') + entry('a1', 'bun.lock'))).toBe(digest)
      expect(dependencyInputsDigestOf(base + entry('d4', 'apps/y/bunfig.toml'))).not.toBe(digest)
      expect(dependencyInputsDigestOf(base.replace('b2', 'b9'))).not.toBe(digest)
    })
  })

  it('the install environment carries only allowlisted keys, never a driver secret', () => {
    const env = worktreeInstallEnv({
      PATH: '/usr/bin',
      HOME: '/home/x',
      GH_TOKEN: 'secret',
      ANTHROPIC_API_KEY: 'secret'
    })
    expect(env.PATH).toBe('/usr/bin')
    expect(Object.keys(env)).not.toContain('GH_TOKEN')
    expect(Object.keys(env)).not.toContain('ANTHROPIC_API_KEY')
  })
})
