/**
 * The review-loop driver installs the task worktree's own dependencies once
 * per driver process, before the Developer's first prompt. The loop is driven
 * through the shared in-process harness; the real implementation is called
 * only on a directory with no `bun.lock`, where it must do nothing.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanupWorlds } from './dev-review-loop-harness.js'
import {
  defaultInstallWorktreeDependencies,
  worktreeInstallEnv
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-defaults.js'
import {
  dependencyInputsDigestOf,
  readInstalledInputs,
  worktreeDependencyInputsDigest
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-defaults.js'

afterEach(cleanupWorlds)

describe('installing the task worktree dependencies before the Developer starts', () => {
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
