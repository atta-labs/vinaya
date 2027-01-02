import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runChecks } from '@harness/kernel/gates/checks/runner'
import { CORPUS_REL } from '../integration/conformance/unit/refresh-loop-baseline'
import { CONFIG_REFERENCE } from '../integration/config-reference'
import { VinayaConfigShape } from '../integration/config/compose'
import { coreCheckRegistry } from './registry'
import {
  BUILT_IN_GENERATORS,
  GENERATED_OUTPUT_REPLAY_BUDGET_MS,
  GENERATOR_CODE_PATHS,
  GENERATOR_ORDER,
  type GeneratedOutputEvidence,
  type GeneratorContext,
  type GeneratorId,
  type GeneratorImpl,
  createGitHistory,
  gitGeneratorContext,
  MANAGED_FILES_TIMEOUT_MS,
  mergeBaseOf,
  PACKAGE_COMPAT_TIMEOUT_MS,
  parseGeneratedOutputs,
  produceGeneratedCommit,
  proveDeterministicOutput,
  runBuiltInGenerator,
  trustedGeneratedOutputs,
  verifyBranchGeneratedOutputs
} from '../tools/task-contract/generated-output'
import {
  FIXTURE_CORPUS_TEXT,
  FIXTURE_LOOP_FILE,
  type GeneratedOutputRepo,
  makeGeneratedOutputRepo,
  replaceWithSymlink
} from '../tools/task-contract/generated-output-fixture'
import { checkSurfaceScope, renderBeyondSurfaceBlock } from '../tools/task-contract/issue-validation'
import { afterAll, describe, expect, it } from 'bun:test'

const BIN_PATH = join(import.meta.dir, 'bin', 'check-surface-scope.ts')

/**
 * A `gh` answering the tracker's requests about the fixture's Issue: its row, carrying `body`, or the failure `fail` names.
 * Every request is recorded in `calls.log` beside it.
 */
function writeFakeGh(dir: string, body: string, options: { fail?: string; pullRequest?: boolean } = {}): void {
  const p = join(dir, 'gh')
  const row = JSON.stringify({
    number: 541,
    title: 't',
    body,
    state: 'open',
    labels: [],
    html_url: 'https://github.com/o/r/issues/541',
    created_at: '2026-10-18T09:00:00Z',
    updated_at: '2026-10-18T09:00:00Z',
    ...(options.pullRequest ? { pull_request: {} } : {})
  })
  const answer = options.fail
    ? `echo '${options.fail}' >&2; exit 1`
    : `printf '%s' '${row.replace(/'/g, "'\\\\''")}'; exit 0`
  writeFileSync(
    p,
    `#!/bin/sh
echo "$*" >> '${join(dir, 'calls.log')}'
case "$*" in
  "repo view"*) echo 'o/r'; exit 0 ;;
  "api repos/o/r/issues/541 "*) ${answer} ;;
esac
echo "unhandled fake gh call in surface-scope issue-mode test: $*" >&2
exit 1
`
  )
  chmodSync(p, 0o755)
}

describe('surface-scope (O7) — the pure predicate', () => {
  it('refuses an unrecorded changed file that falls inside a declared out: glob, naming both', () => {
    const result = checkSurfaceScope(
      ['apps/cli/src/commands/foo.ts'],
      { in: [], out: ['apps/cli/src/commands/**'] },
      []
    )
    expect(result).toEqual({
      ok: false,
      violation: { path: 'apps/cli/src/commands/foo.ts', reason: 'out', glob: 'apps/cli/src/commands/**' }
    })
  })

  it('passes a changed file outside every out: glob', () => {
    const result = checkSurfaceScope(['apps/cli/src/lib/foo.ts'], { in: [], out: ['apps/cli/src/commands/**'] }, [])
    expect(result.ok).toBe(true)
  })

  it('passes a beyond-Surface file the body records', () => {
    const result = checkSurfaceScope(['apps/cli/src/commands/foo.ts'], { in: [], out: ['apps/cli/src/commands/**'] }, [
      'apps/cli/src/commands/foo.ts'
    ])
    expect(result.ok).toBe(true)
  })
})

/** A git repository on the fixture's `task/issue-<n>` branch with one commit changing `files`, and a fake `gh` returning `surface` as the Issue body. */
function issueBranchFixture(files: string[], surface: string): { root: string; binDir: string } {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const root = join(tmpdir(), `vinaya-surface-scope-rec-${id}`)
  const binDir = join(tmpdir(), `vinaya-surface-scope-rec-bin-${id}`)
  mkdirSync(root, { recursive: true })
  mkdirSync(binDir, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
  writeFileSync(join(root, 'README.md'), '# fixture\n')
  execFileSync('git', ['add', 'README.md'], { cwd: root })
  execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })
  execFileSync('git', ['checkout', '-q', '-b', 'task/issue-541'], { cwd: root })
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), 'export {}\n')
  }
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['commit', '-q', '-m', 'Feat: a change'], { cwd: root })
  writeFakeGh(binDir, surface)
  return { root, binDir }
}

function runIssueBranch(fixture: { root: string; binDir: string }, prBody: string) {
  return Bun.spawnSync(['bun', BIN_PATH], {
    cwd: fixture.root,
    env: {
      ...process.env,
      PATH: `${fixture.binDir}:${process.env.PATH}`,
      BRANCH: 'task/issue-541',
      BASE_SHA: 'main',
      VINAYA_REPO: '',
      GH_REPO: '',
      GITHUB_ACTIONS: '',
      PR_BODY: prBody,
      PR_BODY_FILE: ''
    }
  })
}

describe('surface-scope check-bin — a beyond-Surface path passes only when the body block records it', () => {
  const surface = '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n'

  it('passes when every beyond-Surface path is listed in the body block', () => {
    const fixture = issueBranchFixture(
      ['apps/cli/src/in-scope.ts', 'packages/forge-state/crossed.ts', 'docs/missed.md'],
      surface
    )
    try {
      const body = `## Scope\n\n${renderBeyondSurfaceBlock([
        { path: 'packages/forge-state/crossed.ts', reason: 'out', glob: 'packages/forge-state' },
        { path: 'docs/missed.md', reason: 'in', glob: null }
      ])}\n`
      const result = runIssueBranch(fixture, body)
      expect(result.stderr.toString()).toBe('')
      expect(result.exitCode).toBe(0)
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })

  it('fails naming the first changed beyond-Surface path the block does not list', () => {
    const fixture = issueBranchFixture(['docs/missed.md', 'packages/forge-state/crossed.ts'], surface)
    try {
      const body = `## Scope\n\n${renderBeyondSurfaceBlock([{ path: 'docs/missed.md', reason: 'in', glob: null }])}\n`
      const result = runIssueBranch(fixture, body)
      expect(result.exitCode).toBe(1)
      const lines = result.stderr.toString().trim().split('\n')
      expect(lines).toHaveLength(1)
      const error = JSON.parse(lines[0] ?? '')
      expect(error.check).toBe('surface-scope')
      expect(error.file).toBe('packages/forge-state/crossed.ts')
      expect(error.message).toContain('`out:` glob `packages/forge-state`')
      expect(error.message).toContain('does not record it')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })

  it('fails on a changed path no in: glob covers when the body carries no block at all', () => {
    const fixture = issueBranchFixture(['docs/missed.md'], surface)
    try {
      const result = runIssueBranch(fixture, '## Scope\n\nNo record.\n')
      expect(result.exitCode).toBe(1)
      const error = JSON.parse(result.stderr.toString().trim())
      expect(error.file).toBe('docs/missed.md')
      expect(error.message).toContain('matches no `in:` glob')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })
})

describe('surface-scope check-bin — a protected administrative path the Surface does not name', () => {
  it('fails even when the body block records it, saying the Surface must name it', () => {
    const fixture = issueBranchFixture(
      ['harness/processes/vinaya-strict/doctrine/enforcement.md'],
      '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n'
    )
    try {
      const body = `## Scope\n\n${renderBeyondSurfaceBlock([{ path: 'harness/processes/vinaya-strict/doctrine/enforcement.md', reason: 'in', glob: null }])}\n`
      const result = runIssueBranch(fixture, body)
      expect(result.exitCode).toBe(1)
      const error = JSON.parse(result.stderr.toString().trim())
      expect(error.file).toBe('harness/processes/vinaya-strict/doctrine/enforcement.md')
      expect(error.message).toContain('protected administrative path')
      expect(error.message).toContain('Surface must name it')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })
})

describe('surface-scope — agent settings', () => {
  const surface = '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n'
  const SETTINGS = ['.claude/settings.json', '.claude/hooks/guard.sh', '.codex/config.toml', '.mcp.json']

  it.each(SETTINGS)('agent settings: the check fails for an unnamed %s that the body only records', (path) => {
    const fixture = issueBranchFixture([path], surface)
    try {
      const body = `## Scope\n\n${renderBeyondSurfaceBlock([{ path, reason: 'in', glob: null }])}\n`
      const result = runIssueBranch(fixture, body)
      expect(result.exitCode).toBe(1)
      const error = JSON.parse(result.stderr.toString().trim())
      expect(error.file).toBe(path)
      expect(error.message).toContain('protected administrative path')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })

  it('agent settings: the check fails for a settings file moved away, and for a non-ASCII name under .codex', () => {
    const moved = issueBranchFixture(['notes/unused.txt'], surface)
    try {
      const git = (...args: string[]) => sh(moved.root, ...args)
      git('checkout', '-q', 'main')
      writeFileSync(join(moved.root, '.mcp.json'), '{ "mcpServers": {} }\n')
      git('add', '-A')
      git('commit', '-q', '-m', 'Chore: settings')
      git('checkout', '-q', 'task/issue-541')
      git('merge', '-q', '--no-edit', 'main')
      mkdirSync(join(moved.root, 'apps/cli/src'), { recursive: true })
      git('mv', '.mcp.json', 'apps/cli/src/moved.json')
      git('commit', '-q', '-m', 'Feat: move it')
      const result = runIssueBranch(moved, '## Scope\n')
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stderr.toString().trim()).file).toBe('.mcp.json')
    } finally {
      rmSync(moved.root, { recursive: true, force: true })
      rmSync(moved.binDir, { recursive: true, force: true })
    }
    const quoted = issueBranchFixture(['.codex/r\u00e8gles.toml'], surface)
    try {
      const result = runIssueBranch(quoted, '## Scope\n')
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stderr.toString().trim()).file).toBe('.codex/r\u00e8gles.toml')
    } finally {
      rmSync(quoted.root, { recursive: true, force: true })
      rmSync(quoted.binDir, { recursive: true, force: true })
    }
  })

  it('agent settings: a Surface entry inside .claude never allows replacing .claude itself', () => {
    const check = (glob: string) => checkSurfaceScope(['.claude'], { in: [glob], out: [] }, ['.claude']).ok
    expect(check('.claude/rules')).toBe(false)
    expect(check('.claude/settings.json')).toBe(false)
    expect(check('.claude/**')).toBe(true)
  })

  it(
    'agent settings: the check executable passes a generated commit of .mcp.json and the hook script',
    () => {
      const outputs = ['.claude/hooks/track-transcript.sh', '.mcp.json']
      // The default branch's installer is replaced by one that writes only these two files, so the check's own
      // verifier reruns it in seconds.
      const root = caseRepo((fixture) =>
        writeFileSync(
          join(fixture, 'apps/cli/src/index.ts'),
          [
            "import { writeFileSync } from 'node:fs'",
            "import { join } from 'node:path'",
            'const tree = process.argv.at(-1) as string',
            `for (const path of ${JSON.stringify(outputs)}) writeFileSync(join(tree, path), 'generated\\n')`,
            'console.log(JSON.stringify({ ok: true }))',
            ''
          ].join('\n')
        )
      )
      try {
        const touched = note(root).map((path) => dirname(path))
        sh(root, 'add', '-A')
        sh(root, 'commit', '-q', '-m', 'Feat(engine): a note')
        const commit = sh(root, 'rev-parse', 'HEAD').trim()
        const made = produceGeneratedCommit({
          worktree: root,
          commit,
          config: { 'managed-files': outputs },
          context: (parent) => gitGeneratorContext(root, parent, mergeBaseOf(root, 'origin/main', parent)),
          recordEvidence: () => {}
        })
        expect(made).toMatchObject({ ok: true, committed: { generator: 'managed-files', paths: outputs } })
        const run = runSurfaceBin(root, touched)
        expect(run.stderr.toString()).toBe('')
        expect(run.exitCode).toBe(0)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    },
    LONG_CASE_MS
  )

  it('agent settings: the hook script and .mcp.json of a verified generated commit are exempt, a hand edit is not', () => {
    const outputs = ['.claude/hooks/track-transcript.sh', '.mcp.json']
    const repo = makeGeneratedOutputRepo({ 'managed-files': outputs })
    try {
      const runProgram: GeneratorContext['runProgram'] = (tree) => {
        for (const path of outputs) {
          mkdirSync(dirname(join(tree, path)), { recursive: true })
          writeFileSync(join(tree, path), 'generated\n')
        }
        return { ok: true, output: '{"ok":true}' }
      }
      repo.write('notes/change.txt', 'a change\n')
      const head = repo.commit('Feat(engine): a change')
      const made = produceGeneratedCommit({
        worktree: repo.root,
        commit: head,
        config: { 'managed-files': outputs },
        context: (parent) => ({
          ...gitGeneratorContext(repo.root, parent, mergeBaseOf(repo.root, 'origin/main', parent)),
          runProgram
        }),
        recordEvidence: () => {}
      })
      expect(made).toMatchObject({ ok: true, committed: { generator: 'managed-files' } })
      const verified = verifyBranchGeneratedOutputs({ cwd: repo.root, baseRef: 'origin/main', runProgram })
      expect([...verified.exempt].sort()).toEqual(outputs)

      repo.write('.mcp.json', 'edited by hand\n')
      repo.commit('Fix(engine): hand edit')
      const tampered = verifyBranchGeneratedOutputs({ cwd: repo.root, baseRef: 'origin/main', runProgram })
      expect([...tampered.exempt]).not.toContain('.mcp.json')
    } finally {
      repo.cleanup()
    }
  })
})

describe('surface-scope check-bin — a changed path whose content equals the base is not counted', () => {
  const surface = '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n'

  /** The fixture's branch changed `harness/processes/vinaya-strict/doctrine/enforcement.md`; the default branch then lands `mainContent` there. */
  function withMainChange(files: string[], mainContent: string): { root: string; binDir: string } {
    const fixture = issueBranchFixture(files, surface)
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: fixture.root })
    mkdirSync(join(fixture.root, 'harness/processes/vinaya-strict/doctrine'), { recursive: true })
    writeFileSync(join(fixture.root, 'harness/processes/vinaya-strict/doctrine/enforcement.md'), mainContent)
    execFileSync('git', ['add', '-A'], { cwd: fixture.root })
    execFileSync('git', ['commit', '-q', '-m', 'Chore: main changes enforcement'], { cwd: fixture.root })
    execFileSync('git', ['checkout', '-q', 'task/issue-541'], { cwd: fixture.root })
    return fixture
  }

  it('passes a branch whose only protected-path difference holds exactly the content the base holds', () => {
    // The fixture writes `export {}\n` into every changed file.
    const fixture = withMainChange(
      ['harness/processes/vinaya-strict/doctrine/enforcement.md', 'apps/cli/src/in-scope.ts'],
      'export {}\n'
    )
    try {
      const result = runIssueBranch(fixture, '## Scope\n')
      expect(result.stderr.toString()).toBe('')
      expect(result.exitCode).toBe(0)
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })

  it('still fails a branch that changed a protected path to content the base does not hold', () => {
    const fixture = withMainChange(
      ['harness/processes/vinaya-strict/doctrine/enforcement.md', 'apps/cli/src/in-scope.ts'],
      '# main\n'
    )
    try {
      const result = runIssueBranch(fixture, '## Scope\n')
      expect(result.exitCode).toBe(1)
      const error = JSON.parse(result.stderr.toString().trim())
      expect(error.file).toBe('harness/processes/vinaya-strict/doctrine/enforcement.md')
      expect(error.message).toContain('protected administrative path')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })
})

describe('surface-scope check-bin — dormancy is narrowed to ONE reason: not a task branch at all', () => {
  it('a branch not shaped like task/<tranche>/<n> stays dormant — exit 0, no output, no network/forge call attempted', () => {
    const root = join(tmpdir(), `vinaya-surface-scope-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(root, { recursive: true })
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
      writeFileSync(join(root, 'README.md'), '# fixture\n')
      execFileSync('git', ['add', 'README.md'], { cwd: root })
      execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })

      const result = Bun.spawnSync(['bun', BIN_PATH], {
        cwd: root,
        env: { ...process.env, BRANCH: 'chore/not-a-task-branch' }
      })
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toBe('')
      expect(result.stderr.toString()).toBe('')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('surface-scope check-bin — a backlog Issue branch (task/issue-<n>) resolves directly, no topology lookup (task-run-v1 21, #541, O2, round 2 review MAJOR)', () => {
  it('a task/issue-<n> branch with no VINAYA_REPO and no origin remote still checks scope — the Issue number IS the branch, no forge/topology resolution needed', () => {
    const root = join(tmpdir(), `vinaya-surface-scope-issue-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    const binDir = join(tmpdir(), `vinaya-surface-scope-issue-bin-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(root, { recursive: true })
    mkdirSync(binDir, { recursive: true })
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
      writeFileSync(join(root, 'README.md'), '# fixture\n')
      execFileSync('git', ['add', 'README.md'], { cwd: root })
      execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })
      execFileSync('git', ['checkout', '-q', '-b', 'task/issue-541'], { cwd: root })
      mkdirSync(join(root, 'packages', 'forge-state'), { recursive: true })
      writeFileSync(join(root, 'packages', 'forge-state', 'out-of-scope.ts'), 'export {}\n')
      execFileSync('git', ['add', '-A'], { cwd: root })
      execFileSync('git', ['commit', '-q', '-m', 'Feat: an out-of-scope change'], { cwd: root })

      writeFakeGh(binDir, '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n')

      const result = Bun.spawnSync(['bun', BIN_PATH], {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          BRANCH: 'task/issue-541',
          BASE_SHA: 'main',
          // No VINAYA_REPO, no origin remote — the tranche path would refuse
          // here (as the sibling describe block below proves); the
          // issue-mode path must never even attempt that resolution.
          VINAYA_REPO: '',
          PR_BODY: '',
          PR_BODY_FILE: ''
        }
      })
      expect(result.exitCode).toBe(1)
      const line = result.stderr.toString().trim()
      const error = JSON.parse(line)
      expect(error.check).toBe('surface-scope')
      // Names the branch's OWN Issue number — never a topology-
      // resolved one (there is no topology involved at all on this path).
      expect(error.message).toContain("Issue #541's `## Surface` `out:` glob")
      expect(error.message).toContain('packages/forge-state/out-of-scope.ts')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(binDir, { recursive: true, force: true })
    }
  })

  it('passes when the changed file falls outside the Issue-resolved out: globs', () => {
    const root = join(tmpdir(), `vinaya-surface-scope-issue-pass-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    const binDir = join(
      tmpdir(),
      `vinaya-surface-scope-issue-pass-bin-${Date.now()}-${Math.random().toString(36).slice(2)}`
    )
    mkdirSync(root, { recursive: true })
    mkdirSync(binDir, { recursive: true })
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
      writeFileSync(join(root, 'README.md'), '# fixture\n')
      execFileSync('git', ['add', 'README.md'], { cwd: root })
      execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })
      execFileSync('git', ['checkout', '-q', '-b', 'task/issue-541'], { cwd: root })
      mkdirSync(join(root, 'apps', 'cli', 'src'), { recursive: true })
      writeFileSync(join(root, 'apps', 'cli', 'src', 'in-scope.ts'), 'export {}\n')
      execFileSync('git', ['add', '-A'], { cwd: root })
      execFileSync('git', ['commit', '-q', '-m', 'Feat: an in-scope change'], { cwd: root })

      writeFakeGh(binDir, '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n')

      const result = Bun.spawnSync(['bun', BIN_PATH], {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          BRANCH: 'task/issue-541',
          BASE_SHA: 'main',
          VINAYA_REPO: ''
        }
      })
      expect(result.exitCode).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(binDir, { recursive: true, force: true })
    }
  })
})

describe('surface-scope check-bin — every OTHER resolution failure now REFUSES, naming what failed (Principal ruling, task plan-brief-v1 8)', () => {
  it('a task-shaped branch with no resolvable repo refuses, naming the repo lookup', () => {
    const root = join(tmpdir(), `vinaya-surface-scope-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(root, { recursive: true })
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
      writeFileSync(join(root, 'README.md'), '# fixture\n')
      execFileSync('git', ['add', 'README.md'], { cwd: root })
      execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })
      // No `origin` remote and no VINAYA_REPO — resolveRepo() returns null.

      const result = Bun.spawnSync(['bun', BIN_PATH], {
        cwd: root,
        env: { ...process.env, BRANCH: 'task/fixture-tranche/1', VINAYA_REPO: '' }
      })
      expect(result.exitCode).toBe(1)
      const line = result.stderr.toString().trim()
      const error = JSON.parse(line)
      expect(error.check).toBe('surface-scope')
      expect(error.message).toContain('owner/repo could not be resolved')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a task-shaped branch whose forge lookup fails refuses, naming the tranche it could not resolve', () => {
    const root = join(tmpdir(), `vinaya-surface-scope-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(root, { recursive: true })
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
      writeFileSync(join(root, 'README.md'), '# fixture\n')
      execFileSync('git', ['add', 'README.md'], { cwd: root })
      execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })
      // A resolvable owner/repo that does not exist — the forge lookup itself fails.

      const result = Bun.spawnSync(['bun', BIN_PATH], {
        cwd: root,
        env: {
          ...process.env,
          BRANCH: 'task/fixture-tranche/1',
          VINAYA_REPO: 'attalabs-fixture-nonexistent/vinaya-fixture-nonexistent'
        }
      })
      expect(result.exitCode).toBe(1)
      // The forge adapter's own `gh api` failure writes its own line to
      // stderr first (e.g. `gh: Not Found (HTTP 404)`) — find this check's
      // JSON line rather than assuming it is the only line.
      const jsonLine = result.stderr
        .toString()
        .split('\n')
        .find((l) => l.trimStart().startsWith('{'))
      const error = JSON.parse(jsonLine ?? '')
      expect(error.check).toBe('surface-scope')
      expect(error.message).toContain('fixture-tranche')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('surface-scope — controller-generated output', () => {
  const surface = { in: ['loop'], out: ['packages'] }
  const open = (): GeneratedOutputRepo => makeGeneratedOutputRepo()
  const generate = (repo: GeneratedOutputRepo, evidence: GeneratedOutputEvidence[] = []) =>
    produceGeneratedCommit({
      worktree: repo.root,
      commit: repo.git('rev-parse', 'HEAD').trim(),
      config: { 'loop-scenario-baseline': [CORPUS_REL] },
      recordEvidence: (e) => evidence.push(e)
    })
  const exempt = (repo: GeneratedOutputRepo, evidence?: GeneratedOutputEvidence[]) =>
    verifyBranchGeneratedOutputs({ cwd: repo.root, baseRef: 'origin/main', ...(evidence ? { evidence } : {}) })

  it('accepts a reproducible controller commit that the ordinary rules would refuse', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 2\n')
      repo.commit('Feat(engine): change the loop')
      const evidence: GeneratedOutputEvidence[] = []
      const made = generate(repo, evidence)
      expect(made).toMatchObject({ ok: true, committed: { generator: 'loop-scenario-baseline', paths: [CORPUS_REL] } })
      expect(repo.git('log', '-1', '--format=%B')).toContain('Vinaya-Generated-Output: loop-scenario-baseline')
      expect(checkSurfaceScope([CORPUS_REL], surface, []).ok).toBe(false)
      const verified = exempt(repo, evidence)
      expect([...verified.exempt]).toEqual([CORPUS_REL])
      expect(checkSurfaceScope([CORPUS_REL, FIXTURE_LOOP_FILE], surface, [], verified.exempt).ok).toBe(true)
      // A second run finds the output current and makes no second commit.
      const before = repo.git('rev-parse', 'HEAD')
      expect(generate(repo)).toEqual({ ok: true, committed: null })
      expect(repo.git('rev-parse', 'HEAD')).toBe(before)
    } finally {
      repo.cleanup()
    }
  })

  it('chains two generated commits on one branch and exempts the path once', () => {
    const repo = open()
    try {
      const evidence: GeneratedOutputEvidence[] = []
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 11\n')
      repo.commit('Feat(engine): first change')
      expect(generate(repo, evidence).ok).toBe(true)
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 12\n')
      repo.commit('Feat(engine): second change')
      expect(generate(repo, evidence).ok).toBe(true)
      expect(evidence).toHaveLength(2)
      const verified = exempt(repo, evidence)
      expect(verified.refusals).toEqual([])
      expect([...verified.exempt]).toEqual([CORPUS_REL])
      // A hand edit between the two generated commits breaks the chain.
      repo.git('reset', '-q', '--hard', evidence[0]?.sha as string)
      repo.write(CORPUS_REL, `${repo.git('show', `HEAD:${CORPUS_REL}`)} `)
      repo.commit('Fix(engine): hand edit between')
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 13\n')
      repo.commit('Feat(engine): third change')
      generate(repo, evidence)
      expect(exempt(repo, evidence).exempt.size).toBe(0)
    } finally {
      repo.cleanup()
    }
  })

  it('gives no exemption when the branch edits the generator code the rerun would use', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 14\n')
      repo.commit('Feat(engine): change')
      const evidence: GeneratedOutputEvidence[] = []
      expect(generate(repo, evidence).ok).toBe(true)
      expect(exempt(repo, evidence).exempt.size).toBe(1)
      repo.write(GENERATOR_CODE_PATHS[0] as string, '// edited generator\n')
      repo.commit('Fix(engine): edit the generator')
      expect(exempt(repo, evidence).exempt.size).toBe(0)
    } finally {
      repo.cleanup()
    }
  })

  it('records the evidence of a valid generated tip the controller never recorded, without a second commit', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 15\n')
      repo.commit('Feat(engine): change')
      expect(generate(repo).ok).toBe(true)
      const tip = repo.git('rev-parse', 'HEAD').trim()
      const recorded: GeneratedOutputEvidence[] = []
      const again = produceGeneratedCommit({
        worktree: repo.root,
        commit: tip,
        config: { 'loop-scenario-baseline': [CORPUS_REL] },
        recorded: () => recorded,
        recordEvidence: (e) => recorded.push(e)
      })
      expect(again).toEqual({ ok: true, committed: null })
      expect(recorded).toMatchObject([{ sha: tip, generator: 'loop-scenario-baseline' }])
      expect(repo.git('rev-parse', 'HEAD').trim()).toBe(tip)
      expect(exempt(repo, recorded).exempt.size).toBe(1)
    } finally {
      repo.cleanup()
    }
  })

  it('gives a trailer on a hand edit no exemption', () => {
    const repo = open()
    try {
      repo.write(CORPUS_REL, `${FIXTURE_CORPUS_TEXT}\n`)
      repo.commit('Chore(engine): hand edit\n\nVinaya-Generated-Output: loop-scenario-baseline')
      const verified = exempt(repo)
      expect(verified.exempt.size).toBe(0)
      expect(verified.refusals[0]?.reason).toContain('differ')
    } finally {
      repo.cleanup()
    }
  })

  it('refuses a mixed commit that also changes an unregistered path', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 3\n')
      const head = repo.commit('Feat(engine): change')
      expect(generate(repo).ok).toBe(true)
      repo.git('reset', '-q', '--soft', head)
      repo.write('other.txt', 'y\n')
      repo.commit('Chore(engine): mixed\n\nVinaya-Generated-Output: loop-scenario-baseline')
      const verified = exempt(repo)
      expect(verified.exempt.size).toBe(0)
      expect(verified.refusals.map((r) => r.reason).join()).toContain('other.txt')
    } finally {
      repo.cleanup()
    }
  })

  it('gives an output modified after generation no exemption', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 4\n')
      repo.commit('Feat(engine): change')
      const evidence: GeneratedOutputEvidence[] = []
      generate(repo, evidence)
      repo.write(CORPUS_REL, `${repo.git('show', `HEAD:${CORPUS_REL}`)} `)
      repo.commit('Fix(engine): touch after')
      const verified = exempt(repo, evidence)
      expect(verified.exempt.size).toBe(0)
      expect(verified.refusals[0]?.reason).toContain('after the generated commit')
    } finally {
      repo.cleanup()
    }
  })

  it('gives an output a Developer changed before generation no exemption', () => {
    const repo = open()
    try {
      repo.write(CORPUS_REL, FIXTURE_CORPUS_TEXT.replace('"baseline"', '"baseline_"'))
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 5\n')
      repo.commit('Feat(engine): hand edit the corpus')
      const evidence: GeneratedOutputEvidence[] = []
      expect(generate(repo, evidence).ok).toBe(true)
      const verified = exempt(repo, evidence)
      expect(verified.exempt.size).toBe(0)
      expect(verified.refusals[0]?.reason).toContain('before the generated commit')
    } finally {
      repo.cleanup()
    }
  })

  it('gives no exemption when the branch itself adds the allowlist, or the controller recorded nothing', () => {
    const untrusted = makeGeneratedOutputRepo(null)
    try {
      untrusted.write(
        'vinaya.config.json',
        `${JSON.stringify({ generatedOutputs: { 'loop-scenario-baseline': [CORPUS_REL] } })}\n`
      )
      untrusted.write(FIXTURE_LOOP_FILE, 'export const a = 6\n')
      untrusted.commit('Feat(engine): policy change')
      generate(untrusted)
      expect(exempt(untrusted).exempt.size).toBe(0)
    } finally {
      untrusted.cleanup()
    }
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 7\n')
      repo.commit('Feat(engine): change')
      generate(repo)
      const verified = exempt(repo, [])
      expect(verified.exempt.size).toBe(0)
      expect(verified.refusals[0]?.reason).toContain('recorded no generated output')
    } finally {
      repo.cleanup()
    }
  })

  it('refuses a non-regular output and a config that lists a glob, an alias or an unknown generator', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 8\n')
      repo.commit('Feat(engine): change')
      generate(repo)
      repo.git('reset', '-q', '--soft', 'HEAD~1')
      replaceWithSymlink(repo, CORPUS_REL, 'vinaya.config.json')
      repo.commit('Chore(engine): link\n\nVinaya-Generated-Output: loop-scenario-baseline')
      expect(exempt(repo).exempt.size).toBe(0)
    } finally {
      repo.cleanup()
    }
    for (const bad of [
      { 'loop-scenario-baseline': ['harness/**'] },
      { 'loop-scenario-baseline': ['../x'] },
      { 'loop-scenario-baseline': ['other.json'] },
      { 'shell-command': ['x'] }
    ])
      expect(parseGeneratedOutputs(bad).ok).toBe(false)
  })

  it('stops, keeping the work, when the generator differs between runs, strays or fails', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 9\n')
      const head = repo.commit('Feat(engine): change')
      const run = (impl: GeneratorImpl) =>
        produceGeneratedCommit({
          worktree: repo.root,
          commit: head,
          config: { 'loop-scenario-baseline': [CORPUS_REL] },
          impl,
          recordEvidence: () => {}
        })
      let n = 0
      expect(run(() => new Map([[CORPUS_REL, Buffer.from(`run ${n++}`)]]))).toMatchObject({
        ok: false,
        reason: expect.stringContaining('different paths or bytes')
      })
      expect(run(() => new Map([['elsewhere.txt', Buffer.from('x')]]))).toMatchObject({
        ok: false,
        reason: expect.stringContaining('outside its outputs')
      })
      expect(
        run(() => {
          throw new Error('boom')
        })
      ).toMatchObject({ ok: false, reason: 'boom' })
      expect(repo.git('rev-parse', 'HEAD').trim()).toBe(head)
      expect(repo.git('status', '--porcelain').trim()).toBe('')
    } finally {
      repo.cleanup()
    }
  })

  it('preserves uncommitted work at an output path instead of overwriting it', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 10\n')
      const head = repo.commit('Feat(engine): change')
      repo.write(CORPUS_REL, 'developer scratch\n')
      const made = generate(repo)
      expect(made).toMatchObject({ ok: false, reason: expect.stringContaining('preserved') })
      expect(repo.git('rev-parse', 'HEAD').trim()).toBe(head)
      expect(readFileSync(join(repo.root, CORPUS_REL), 'utf8')).toBe('developer scratch\n')
    } finally {
      repo.cleanup()
    }
  })

  it('commits the generator bytes though a pre-commit hook rewrites the staged output, and the proof exempts it', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 20\n')
      const head = repo.commit('Feat(engine): change')
      const hook = join(repo.root, '.git', 'hooks', 'pre-commit')
      mkdirSync(dirname(hook), { recursive: true })
      writeFileSync(hook, `#!/bin/sh\nprintf ' ' >> "${CORPUS_REL}"\ngit add -- "${CORPUS_REL}"\n`)
      chmodSync(hook, 0o755)
      const evidence: GeneratedOutputEvidence[] = []
      expect(generate(repo, evidence)).toMatchObject({ ok: true, committed: { paths: [CORPUS_REL] } })
      const tip = repo.git('rev-parse', 'HEAD').trim()
      expect(repo.git('rev-parse', `${tip}^`).trim()).toBe(head)
      expect(repo.git('rev-parse', `${tip}^{tree}`)).not.toBe(repo.git('rev-parse', `${head}^{tree}`))
      expect(repo.git('show', `${tip}:${CORPUS_REL}`)).not.toEndWith(' ')
      expect(repo.git('log', '-1', '--format=%B')).toContain('Vinaya-Generated-Output: loop-scenario-baseline')
      const verified = exempt(repo, evidence)
      expect(verified.refusals).toEqual([])
      expect([...verified.exempt]).toEqual([CORPUS_REL])
    } finally {
      repo.cleanup()
    }
  })

  it('removes an empty or byte-different commit, records no evidence and refuses by name, keeping other work', () => {
    const wrongBytes = (git: (args: string[]) => string, args: string[]) => {
      const at = args.indexOf('commit')
      if (at < 0) return git(args)
      writeFileSync(join(repoRoot(), CORPUS_REL), 'not the generator output\n')
      git(['add', '--', CORPUS_REL])
      return git(args)
    }
    const emptyCommit = (git: (args: string[]) => string, args: string[]) => {
      const at = args.indexOf('commit')
      if (at < 0) return git(args)
      // A hook that rewrote the staged output back to the parent's bytes leaves exactly this: a commit with no change.
      git(['reset', '-q', '--', CORPUS_REL])
      return git([...args.slice(0, at), 'commit', '--allow-empty', '-m', 'empty'])
    }
    let current = ''
    const repoRoot = (): string => current
    for (const [name, wrap, why] of [
      ['byte-different', wrongBytes, 'differ from the generator'],
      ['empty', emptyCommit, 'changes no path']
    ] as const) {
      const repo = open()
      current = repo.root
      try {
        repo.write(FIXTURE_LOOP_FILE, `export const a = 21 // ${name}\n`)
        const head = repo.commit('Feat(engine): change')
        repo.write('mine.txt', 'uncommitted developer work\n')
        const evidence: GeneratedOutputEvidence[] = []
        const made = produceGeneratedCommit({
          worktree: repo.root,
          commit: head,
          config: { 'loop-scenario-baseline': [CORPUS_REL] },
          git: (args) => wrap((a) => repo.git(...a), args),
          recordEvidence: (e) => evidence.push(e)
        })
        const reason = made.ok ? '' : made.reason
        expect(reason).toContain('generated-output refusal')
        expect(reason).toContain(why)
        expect(evidence).toEqual([])
        expect(repo.git('rev-parse', 'HEAD').trim()).toBe(head)
        expect(repo.git('show', `HEAD:${CORPUS_REL}`)).toBe(FIXTURE_CORPUS_TEXT)
        expect(readFileSync(join(repo.root, CORPUS_REL), 'utf8')).toBe(FIXTURE_CORPUS_TEXT)
        expect(readFileSync(join(repo.root, 'mine.txt'), 'utf8')).toBe('uncommitted developer work\n')
      } finally {
        repo.cleanup()
      }
    }
  })

  it('names a failed removal of a refused commit in the refusal and records no evidence', () => {
    const repo = open()
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 22\n')
      const head = repo.commit('Feat(engine): change')
      const evidence: GeneratedOutputEvidence[] = []
      const made = produceGeneratedCommit({
        worktree: repo.root,
        commit: head,
        config: { 'loop-scenario-baseline': [CORPUS_REL] },
        git: (args) => {
          if (args.includes('reset') && args.includes('--soft')) throw new Error('cannot move the branch')
          if (args.includes('commit')) {
            writeFileSync(join(repo.root, CORPUS_REL), 'not the generator output\n')
            repo.git('add', '--', CORPUS_REL)
          }
          return repo.git(...args)
        },
        recordEvidence: (e) => evidence.push(e)
      })
      const reason = made.ok ? '' : made.reason
      expect(reason).toContain('generated-output refusal')
      expect(reason).toContain('removing it failed and it stays on the branch: cannot move the branch')
      expect(evidence).toEqual([])
    } finally {
      repo.cleanup()
    }
  })

  it('writes the package snapshot in the formatter form: the committed facts serialize to the committed file', () => {
    const committed = readFileSync(join(REPO_ROOT, 'scripts/package-compat/snapshot.json'), 'utf8')
    // Loaded by a computed path, as the other cases load the repository's scripts, so no import edge is added.
    const { serializeSnapshot } = require(join(REPO_ROOT, 'scripts', 'package-compat', 'facts')) as {
      serializeSnapshot: (snapshot: unknown, root: string) => string
    }
    expect(serializeSnapshot(JSON.parse(committed), REPO_ROOT)).toBe(committed)
  })
})

// ── every enabled generator, against the real scratch-loading check ──────────
//
// These cases run the repository's real writers over a real copy of its own tree: no generator is replaced by a
// stand-in, so a byte comparison or a Surface acceptance here is a fact about the real program. Each case takes
// minutes (the package writer installs from the registry), so each carries its own long timeout.

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..')
const LONG_CASE_MS = 3 * 60 * 60_000
/** The minutes-long real-writer cases run when asked for: the shared test shards stop a file at fifteen minutes. */
const heavyIt = process.env.VINAYA_GENERATED_REPLAY === '1' ? it : it.skip

function sh(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 512 * 1024 * 1024 }
  )
}

/** The default branch's registered generated outputs, as this checkout's `vinaya.config.json` records them. */
function registeredOutputs(): Record<string, readonly string[]> {
  const parsed = trustedGeneratedOutputs(readFileSync(join(REPO_ROOT, 'vinaya.config.json'), 'utf8'))
  if (parsed === null || !parsed.ok) throw new Error('vinaya.config.json lists no valid generatedOutputs')
  return parsed.value as Record<string, readonly string[]>
}

let mainFixture: string | null = null

/**
 * The repository's working files (tracked, plus untracked and not ignored) committed as `main` of a throwaway
 * repository: the tree a main checkout holds once this change has merged. The installed dependencies are linked in,
 * untracked, as the controller's own extraction expects to find them beside the repository.
 */
function mainRepo(): string {
  if (mainFixture !== null) return mainFixture
  const root = mkdtempSync(join(tmpdir(), 'generated-main-'))
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: REPO_ROOT,
    maxBuffer: 256 * 1024 * 1024
  })
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
  for (const rel of new Set(listed)) {
    const from = join(REPO_ROOT, rel)
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(from)
    } catch {
      continue
    }
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    if (stat.isSymbolicLink()) symlinkSync(readlinkSync(from), join(root, rel))
    else if (stat.isFile()) copyFileSync(from, join(root, rel))
  }
  sh(root, 'init', '-q', '-b', 'main')
  sh(root, 'add', '-A')
  sh(root, 'commit', '-q', '-m', 'main')
  linkDependencies(root)
  mainFixture = root
  return root
}

afterAll(() => {
  if (mainFixture !== null) rmSync(mainFixture, { recursive: true, force: true })
})

function linkDependencies(root: string): void {
  writeFileSync(join(root, '.git', 'info', 'exclude'), '/node_modules\n', { flag: 'a' })
  if (!existsSync(join(root, 'node_modules'))) symlinkSync(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'))
}

/** A clone of the main fixture on a task branch; `stale` edits the default branch first, so its output is out of date. */
function caseRepo(stale?: (root: string) => void): string {
  const root = mkdtempSync(join(tmpdir(), 'generated-case-'))
  execFileSync('git', ['clone', '-q', mainRepo(), root], { stdio: 'ignore' })
  linkDependencies(root)
  if (stale) {
    stale(root)
    sh(root, 'add', '-A')
    sh(root, 'commit', '-q', '-m', 'stale default branch')
    sh(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  }
  sh(root, 'checkout', '-q', '-b', 'task/issue-541')
  return root
}

const edit = (root: string, path: string, change: (text: string) => string): void => {
  writeFileSync(join(root, path), change(readFileSync(join(root, path), 'utf8')))
}

/** The first existing file the process definition governs, so a change to it needs a version above the default branch's. */
function governedFile(root: string): string {
  const { governedFiles, parseProcessDefinition } = require(
    join(REPO_ROOT, 'scripts', 'vinaya-checks', 'process-version-bump')
  )
  const definition = parseProcessDefinition(
    readFileSync(join(root, 'harness/processes/vinaya-strict/process.yaml'), 'utf8'),
    'head'
  )
  const found = [...(governedFiles(definition) as Set<string>)].find((path) => existsSync(join(root, path)))
  if (found === undefined) throw new Error('the process definition governs no existing file')
  return found
}

/** The first loop file the scenario corpus records a digest for. */
function corpusLoopFile(root: string): string {
  const text = readFileSync(join(root, CORPUS_REL), 'utf8')
  const found = [...text.slice(text.indexOf('"loopSurface"')).matchAll(/"path":\s*"([^"]+)"/g)]
    .map((match) => match[1] as string)
    .find((path) => existsSync(join(root, path)))
  if (found === undefined) throw new Error('the scenario corpus records no existing loop file')
  return found
}

type GeneratedCase = {
  id: GeneratorId
  /** Edits the default branch so the generator's committed output is out of date there. */
  stale?: (root: string) => void
  /** The Developer's in-Surface change that makes the generator's output change; returns the paths it touched. */
  trigger: (root: string) => string[]
}

const NOTE = 'notes/change.txt'
const note = (root: string): string[] => {
  mkdirSync(join(root, 'notes'), { recursive: true })
  writeFileSync(join(root, NOTE), 'a change\n')
  return [NOTE]
}

const GENERATED_CASES: GeneratedCase[] = [
  {
    id: 'managed-files',
    stale: (root) => edit(root, 'AGENTS.md', (text) => text.replace('# Vinaya doctrine', '# Vinaya doctrine (stale)')),
    trigger: note
  },
  {
    id: 'process-version',
    trigger: (root) => {
      const path = governedFile(root)
      edit(root, path, (text) => `${text}\n`)
      return [path]
    }
  },
  {
    id: 'package-compat-snapshot',
    stale: (root) =>
      edit(root, 'scripts/package-compat/snapshot.json', (text) =>
        text.replace('"vinaya": "dist/index.js"', '"vinaya": "dist/stale.js"')
      ),
    trigger: (root) => {
      edit(root, 'apps/cli/src/index.ts', (text) => `${text}\n// a published source change\n`)
      return ['apps/cli/src/index.ts']
    }
  },
  {
    id: 'config-golden',
    // The default branch of the fixture registers the golden (the real one does so in a follow-up) and holds a stale snapshot.
    stale: (root) => {
      edit(root, 'vinaya.config.json', (text) => {
        const config = JSON.parse(text) as { generatedOutputs: Record<string, string[]> }
        config.generatedOutputs['config-golden'] = [...BUILT_IN_GENERATORS['config-golden'].outputs]
        return `${JSON.stringify(config, null, 2)}\n`
      })
      edit(root, 'harness/processes/vinaya-strict/integration/config/fixtures/config-golden/snapshot.json', (text) =>
        text.replace('"rings"', '"rings_stale"')
      )
    },
    trigger: note
  },
  {
    id: 'loop-scenario-baseline',
    trigger: (root) => {
      const path = corpusLoopFile(root)
      edit(root, path, (text) => `${text}\n`)
      return [path]
    }
  }
]

function checkEnv(binDir: string): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    PATH: `${binDir}:${process.env.PATH}`,
    BRANCH: 'task/issue-541',
    BASE_SHA: 'origin/main',
    VINAYA_REPO: '',
    PR_BODY: '',
    PR_BODY_FILE: ''
  }
}

/** Runs the check's executable in `root` with a fixture forge whose Issue carries `in:` as its whole Surface. */
function runSurfaceBin(root: string, inGlobs: string[]) {
  const binDir = mkdtempSync(join(tmpdir(), 'generated-gh-'))
  try {
    writeFakeGh(binDir, `## Surface\n\nin: ${inGlobs.join(', ')}\nout: zz-unused\n`)
    return Bun.spawnSync(['bun', BIN_PATH], {
      cwd: root,
      env: checkEnv(binDir),
      timeout: GENERATED_OUTPUT_REPLAY_BUDGET_MS
    })
  } finally {
    rmSync(binDir, { recursive: true, force: true })
  }
}

/** Runs the same check through the registry's own spec and the runner, bounded by the spec's own timeout. */
async function runRegisteredSurface(root: string, inGlobs: string[]) {
  const spec = coreCheckRegistry().find((candidate) => candidate.name === 'surface-scope')
  if (!spec) throw new Error('the registry no longer registers surface-scope')
  const binDir = mkdtempSync(join(tmpdir(), 'generated-gh-'))
  const before = process.cwd()
  try {
    writeFakeGh(binDir, `## Surface\n\nin: ${inGlobs.join(', ')}\nout: zz-unused\n`)
    process.chdir(root)
    const [outcome] = await runChecks([spec], {
      parallel: 1,
      diffOnly: false,
      changedFiles: null,
      defaultTimeoutMs: 15_000,
      callerEnv: checkEnv(binDir),
      log: { checks: { ran: () => {}, notPassed: () => {} } } as never
    })
    return outcome
  } finally {
    process.chdir(before)
    rmSync(binDir, { recursive: true, force: true })
  }
}

describe('surface-scope — the enabled generators are registered exactly', () => {
  const registered = registeredOutputs()

  it('registers the enabled identities with their exact paths; the schema and reference know all five', () => {
    expect(Object.keys(registered).sort()).toEqual([...GENERATOR_ORDER].sort())
    for (const id of GENERATOR_ORDER.filter((candidate) => registered[candidate] !== undefined)) {
      if (BUILT_IN_GENERATORS[id].configured !== true) expect(registered[id]).toEqual(BUILT_IN_GENERATORS[id].outputs)
    }
    const schemaKeys = Object.keys(
      (VinayaConfigShape.generatedOutputs as unknown as { unwrap: () => { shape: object } }).unwrap().shape
    ).sort()
    expect(schemaKeys).toEqual([...GENERATOR_ORDER].sort())
    const referenced = CONFIG_REFERENCE.map((field) => field.key)
    for (const key of schemaKeys) expect(referenced).toContain(`generatedOutputs.${key}`)
  })

  it('lists every installer-owned path and no adopter, ownership or permission file', () => {
    const owned = (registered['managed-files'] ?? []).slice()
    expect(owned.length).toBeGreaterThan(0)
    const tracked = new Set(
      execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
    )
    for (const path of owned) expect(tracked.has(path) || existsSync(join(REPO_ROOT, path))).toBe(true)
    for (const forbidden of ['vinaya.config.json', '.vinaya/doc-owners', '.claude/settings.json', '.codex/hooks.json'])
      expect(owned).not.toContain(forbidden)
    expect(parseGeneratedOutputs(registered).ok).toBe(true)
  })

  it('gives the registered Surface check a budget covering every writer twice, with startup and cleanup', () => {
    const spec = coreCheckRegistry().find((candidate) => candidate.name === 'surface-scope')
    expect(spec?.timeoutMs).toBe(GENERATED_OUTPUT_REPLAY_BUDGET_MS)
    expect(GENERATED_OUTPUT_REPLAY_BUDGET_MS).toBeGreaterThan(
      2 * (MANAGED_FILES_TIMEOUT_MS + PACKAGE_COMPAT_TIMEOUT_MS)
    )
  })
})

describe('surface-scope — byte parity of every writer over a main tree', () => {
  const registered = registeredOutputs()
  const main = (): GeneratorContext => gitGeneratorContext(mainRepo(), 'HEAD', 'HEAD')
  const readAt = (path: string): Buffer | null => createGitHistory(mainRepo()).bytes('HEAD', path)

  it('the scenario baseline writer reproduces the committed corpus', () => {
    const run = proveDeterministicOutput('loop-scenario-baseline', readAt, undefined, undefined, main())
    expect(run.ok).toBe(true)
    if (!run.ok) return
    expect(run.outputs.size).toBe(1)
    expect(run.outputs.get(CORPUS_REL)?.equals(readAt(CORPUS_REL) as Buffer)).toBe(true)
  })

  it('the version writer keeps a committed version, and raises a governed change from an equal base by one patch', () => {
    const path = 'harness/processes/vinaya-strict/process.yaml'
    const committed = readAt(path) as Buffer
    const quiet = proveDeterministicOutput('process-version', readAt, undefined, undefined, {
      ...main(),
      changedSinceBase: () => []
    })
    expect(quiet.ok && quiet.outputs.size).toBe(0)
    const governed = governedFile(mainRepo())
    const run = proveDeterministicOutput('process-version', readAt, undefined, undefined, {
      ...main(),
      changedSinceBase: () => [governed]
    })
    expect(run.ok).toBe(true)
    if (!run.ok) return
    const text = committed.toString('utf8')
    const version = /^version:\s*(\d+)\.(\d+)\.(\d+)\s*$/m.exec(text) as RegExpExecArray
    const next = `version: ${version[1]}.${version[2]}.${Number(version[3]) + 1}`
    expect(run.outputs.get(path)?.toString('utf8')).toBe(text.replace(/^version:.*$/m, next))
  })

  heavyIt(
    'the configuration golden writer reproduces the committed snapshot byte for byte',
    () => {
      const configured = BUILT_IN_GENERATORS['config-golden'].outputs
      const [snapshot] = configured
      const run = proveDeterministicOutput('config-golden', readAt, undefined, undefined, main(), configured)
      expect(run.ok).toBe(true)
      if (!run.ok) return
      expect([...run.outputs.keys()]).toEqual([snapshot as string])
      expect(run.outputs.get(snapshot as string)?.equals(readAt(snapshot as string) as Buffer)).toBe(true)
    },
    LONG_CASE_MS
  )

  heavyIt(
    'the installer finds every owned file current on a main tree, so it writes none',
    () => {
      const run = proveDeterministicOutput(
        'managed-files',
        readAt,
        undefined,
        undefined,
        main(),
        registered['managed-files']
      )
      expect(run.ok).toBe(true)
      if (run.ok) expect([...run.outputs.keys()]).toEqual([])
    },
    LONG_CASE_MS
  )
})

describe('surface-scope — a controller commit for each generator, judged by the real check executable', () => {
  const registered = registeredOutputs()

  for (const generated of GENERATED_CASES) {
    // The scenario and version writers finish in seconds; the installer, package writer and golden renderer each take
    // minutes per case, so they run only when VINAYA_GENERATED_REPLAY=1 asks for the real-writer replay.
    const caseIt = ['loop-scenario-baseline', 'process-version'].includes(generated.id) ? it : heavyIt
    caseIt(
      `${generated.id}: accepts the controller's own output outside the Surface, and refuses the same path changed any other way`,
      async () => {
        const root = caseRepo(generated.stale)
        try {
          // A Surface names folders, never files: the folders of the Developer's own change.
          const touched = generated.trigger(root).map((path) => dirname(path))
          sh(root, 'add', '-A')
          sh(root, 'commit', '-q', '-m', 'Feat(engine): a change that needs regeneration')
          const triggerCommit = sh(root, 'rev-parse', 'HEAD').trim()
          const evidence: GeneratedOutputEvidence[] = []
          const made = produceGeneratedCommit({
            worktree: root,
            commit: triggerCommit,
            config: {
              [generated.id]: (registered[generated.id] ?? BUILT_IN_GENERATORS[generated.id].outputs) as string[]
            },
            context: (parent) => gitGeneratorContext(root, parent, mergeBaseOf(root, 'origin/main', parent)),
            recordEvidence: (entry) => evidence.push(entry)
          })
          expect(made).toMatchObject({ ok: true, committed: { generator: generated.id } })
          if (!made.ok || made.committed === null) throw new Error('the controller made no generated commit')
          const outputs = made.committed.paths
          expect(outputs.length).toBeGreaterThan(0)
          expect(sh(root, 'log', '-1', '--format=%B')).toContain(`Vinaya-Generated-Output: ${generated.id}`)
          // Every generated path lies outside the Surface, so the ordinary rules alone refuse it.
          expect(checkSurfaceScope(outputs, { in: touched, out: ['zz-unused'] }, []).ok).toBe(false)
          // A stale default branch is repaired to the bytes a main tree holds.
          // The package writer carries fields over from the snapshot it starts from, so its repaired bytes are
          // proven by the replay itself, not compared to a main tree's.
          if (
            generated.stale &&
            !['loop-scenario-baseline', 'config-golden', 'package-compat-snapshot'].includes(generated.id)
          )
            for (const path of outputs)
              expect(sh(root, 'show', `HEAD:${path}`)).toBe(sh(mainRepo(), 'show', `HEAD:${path}`))

          if (generated.id === 'managed-files') {
            // A spent replay budget is a named refusal, never a silent exemption.
            const spent = verifyBranchGeneratedOutputs({
              cwd: root,
              baseRef: 'origin/main',
              deadlineMs: Date.now() - 1
            })
            expect(spent.exempt.size).toBe(0)
            expect(spent.refusals.map((refusal) => refusal.reason).join('\n')).toContain('replay budget')
          }

          const accepted =
            generated.id === 'package-compat-snapshot'
              ? await runRegisteredSurface(root, touched)
              : (() => {
                  const run = runSurfaceBin(root, touched)
                  return { status: run.exitCode === 0 ? 'pass' : 'fail', stderr: run.stderr.toString() }
                })()
          expect(accepted).toMatchObject({ status: 'pass' })

          // The same output changed by hand, with no controller commit, is judged by the Surface alone.
          sh(root, 'reset', '-q', '--hard', triggerCommit)
          const path = outputs[0] as string
          edit(root, path, (text) => `${text}\n`)
          sh(root, 'add', '-A')
          sh(root, 'commit', '-q', '-m', 'Fix(engine): hand edit of an output')
          const handEdited = runSurfaceBin(root, touched)
          expect(handEdited.exitCode).toBe(1)
          expect(JSON.parse(handEdited.stderr.toString().trim().split('\n').pop() as string).file).toBe(path)

          // A trailer on a commit that also changes an unregistered path proves nothing, and is refused before any rerun.
          sh(root, 'reset', '-q', '--hard', triggerCommit)
          writeFileSync(join(root, 'extra.txt'), 'unregistered\n')
          edit(root, path, (text) => `${text}\n`)
          sh(root, 'add', '-A')
          sh(root, 'commit', '-q', '-m', `Chore(engine): mixed\n\nVinaya-Generated-Output: ${generated.id}`)
          const mixed = runSurfaceBin(root, touched)
          expect(mixed.exitCode).toBe(1)
          expect(mixed.stderr.toString()).toContain('generated output refused')
          expect(mixed.stderr.toString()).toContain('extra.txt')
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      },
      LONG_CASE_MS
    )
  }

  it('gives no exemption when the default branch holds no verifier, so the output is judged by the Surface alone', () => {
    const root = caseRepo((fixture) =>
      rmSync(join(fixture, 'harness/processes/vinaya-strict/tools/task-contract/generated-output.ts'))
    )
    try {
      const touched = note(root).map((path) => dirname(path))
      sh(root, 'add', '-A')
      sh(root, 'commit', '-q', '-m', 'Feat(engine): a note')
      edit(root, 'harness/processes/vinaya-strict/process.yaml', (text) => `${text}\n`)
      sh(root, 'add', '-A')
      sh(root, 'commit', '-q', '-m', 'Chore(engine): output\n\nVinaya-Generated-Output: process-version')
      const run = runSurfaceBin(root, touched)
      expect(run.exitCode).toBe(1)
      expect(JSON.parse(run.stderr.toString().trim().split('\n').pop() as string).file).toBe(
        'harness/processes/vinaya-strict/process.yaml'
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('surface-scope — changes found against the pinned tree', () => {
  const roots: string[] = []
  const gitIn = (cwd: string, ...args: string[]): void => {
    execFileSync(
      'git',
      ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { stdio: 'ignore' }
    )
  }
  const fixture = (setup: (root: string) => void): string => {
    const root = mkdtempSync(join(tmpdir(), 'pinned-tree-'))
    roots.push(root)
    gitIn(root, 'init', '-q', '-b', 'main')
    setup(root)
    gitIn(root, 'add', '-A')
    gitIn(root, 'commit', '-q', '-m', 'pinned')
    return root
  }
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })
  const program =
    (change: (cwd: string) => void, seen: string[] = []): NonNullable<GeneratorContext['runProgram']> =>
    (cwd) => {
      seen.push(cwd)
      change(cwd)
      return { ok: true, output: '{"ok":true}' }
    }
  const counting = (root: string, fail?: (args: string[]) => boolean) => {
    const started: string[][] = []
    const history = createGitHistory(root, (args, cwd) => {
      started.push(args)
      if (fail?.(args)) return null
      try {
        return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
      } catch {
        return null
      }
    })
    return { started, history }
  }
  const run = (
    id: 'managed-files' | 'config-golden',
    root: string,
    change: (cwd: string) => void,
    fail?: (args: string[]) => boolean
  ) => {
    const { started, history } = counting(root, fail)
    const context: GeneratorContext = {
      ...gitGeneratorContext(root, 'HEAD', null, history),
      runProgram: program(change)
    }
    return { started, result: runBuiltInGenerator(id, () => null, undefined, undefined, context) }
  }

  it('starts the same number of git processes for a tree of three files and one of sixty', () => {
    const small = fixture((root) => {
      for (const name of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(root, name), `${name}\n`)
    })
    const large = fixture((root) => {
      for (let i = 0; i < 60; i++) writeFileSync(join(root, `file-${i}.txt`), `${i}\n`)
    })
    const one = run('managed-files', small, (cwd) => writeFileSync(join(cwd, 'a.txt'), 'changed\n'))
    const many = run('managed-files', large, (cwd) => writeFileSync(join(cwd, 'file-0.txt'), 'changed\n'))
    expect(one.result.ok).toBe(true)
    expect(many.result.ok).toBe(true)
    expect(one.started.length).toBe(1)
    expect(many.started.length).toBe(one.started.length)
    expect(one.started[0]).toEqual(['ls-tree', '-r', '-z', 'HEAD'])
  })

  it('gives the changed files the byte comparison gives, for every kind of file', () => {
    const root = fixture((tree) => {
      writeFileSync(join(tree, '.gitattributes'), 'converted.txt export-subst\n')
      writeFileSync(join(tree, 'converted.txt'), '$Format:%h$\n')
      for (const name of [
        'changed.txt',
        'same.txt',
        'rewritten.txt',
        'deleted.txt',
        'mode-only.txt',
        'to-link.txt',
        'with space.txt',
        'ünï.txt',
        'line\nbreak.txt',
        'tab\there.txt'
      ])
        writeFileSync(join(tree, name), `${name}\n`)
      writeFileSync(join(tree, 'binary.dat'), Buffer.from([0, 1, 2, 255, 0]))
      writeFileSync(join(tree, 'empty.txt'), '')
      writeFileSync(join(tree, 'exec.sh'), '#!/bin/sh\n')
      chmodSync(join(tree, 'exec.sh'), 0o755)
      symlinkSync('same.txt', join(tree, 'link-kept'))
      symlinkSync('same.txt', join(tree, 'link-to-file'))
      mkdirSync(join(tree, 'deep', 'er'), { recursive: true })
      writeFileSync(join(tree, 'deep', 'er', 'inner.txt'), 'inner\n')
    })
    const { result } = run('config-golden', root, (cwd) => {
      const write = (name: string, text: string | Buffer) => writeFileSync(join(cwd, name), text)
      write('changed.txt', 'different\n')
      write('added.txt', 'new\n')
      write('rewritten.txt', 'rewritten.txt\n')
      write('binary.dat', Buffer.from([0, 1, 2, 254, 0]))
      write('empty.txt', 'not empty\n')
      write('exec.sh', '#!/bin/sh\necho hi\n')
      write('with space.txt', 'x\n')
      write('ünï.txt', 'x\n')
      write('line\nbreak.txt', 'x\n')
      write('tab\there.txt', 'x\n')
      write('deep/er/inner.txt', 'inner changed\n')
      rmSync(join(cwd, 'deleted.txt'))
      chmodSync(join(cwd, 'mode-only.txt'), 0o755)
      rmSync(join(cwd, 'to-link.txt'))
      symlinkSync('same.txt', join(cwd, 'to-link.txt'))
      rmSync(join(cwd, 'link-to-file'))
      write('link-to-file', 'now a file\n')
    })
    expect(result.ok).toBe(false)
    const reason = result.ok ? '' : result.reason
    const head = 'the configuration golden writer changed '
    expect(reason.startsWith(head)).toBe(true)
    expect(reason.slice(head.length).split(', ').sort()).toEqual(
      [
        'added.txt',
        'binary.dat',
        'changed.txt',
        'converted.txt',
        'deep/er/inner.txt',
        'empty.txt',
        'exec.sh',
        'line\nbreak.txt',
        'link-to-file',
        'tab\there.txt',
        'with space.txt',
        'ünï.txt'
      ].sort()
    )
  })

  it('fails by name, and reports nothing as unchanged, when the pinned tree list cannot be read', () => {
    const root = fixture((tree) => writeFileSync(join(tree, 'a.txt'), 'a\n'))
    const { result } = run(
      'managed-files',
      root,
      () => {},
      (args) => args[0] === 'ls-tree'
    )
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toContain('the file list of the pinned tree could not be read')
  })

  it('runs each pass over its own extraction, with one list read per pass', () => {
    const root = fixture((tree) => writeFileSync(join(tree, 'notes.txt'), 'a\n'))
    const { started, history } = counting(root)
    const seen: string[] = []
    const context: GeneratorContext = {
      ...gitGeneratorContext(root, 'HEAD', null, history),
      runProgram: program((cwd) => writeFileSync(join(cwd, 'notes.txt'), 'b\n'), seen)
    }
    const proof = proveDeterministicOutput('managed-files', () => null, undefined, undefined, context, ['notes.txt'])
    expect(proof.ok).toBe(true)
    expect(proof.ok ? [...proof.outputs.keys()] : []).toEqual(['notes.txt'])
    expect(seen.length).toBe(2)
    expect(new Set(seen).size).toBe(2)
    expect(started.length).toBe(2)
  })
})

describe('surface-scope — diagnostics are check-contract findings, so a passing check stays a pass', () => {
  /** Every standard-error line, parsed: a line that is not JSON fails the case by throwing. */
  const findings = (stderr: Buffer | string) =>
    stderr
      .toString()
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { severity: string; message: string; file?: string })

  /** A commit marked as generated output that changes an unregistered path the Surface covers: the proof refuses it. */
  function refusedGeneratedCommit(root: string): string[] {
    const touched = note(root).map((path) => dirname(path))
    sh(root, 'add', '-A')
    sh(root, 'commit', '-q', '-m', 'Chore(engine): output\n\nVinaya-Generated-Output: managed-files')
    return touched
  }

  it('a refused generated commit inside the Surface exits 0 with one warning finding, and the runner reports a pass', async () => {
    const root = caseRepo()
    try {
      const touched = refusedGeneratedCommit(root)
      const sha = sh(root, 'rev-parse', 'HEAD').trim()
      const run = runSurfaceBin(root, touched)
      expect(run.exitCode).toBe(0)
      const lines = findings(run.stderr)
      expect(lines).toHaveLength(1)
      expect(lines[0]?.severity).toBe('warning')
      expect(lines[0]?.message).toContain(`generated output refused at ${sha}: `)

      const outcome = await runRegisteredSurface(root, touched)
      expect(outcome?.status).toBe('pass')
      expect(outcome?.errors).toHaveLength(1)
      expect(outcome?.errors[0]?.severity).toBe('warning')
      expect(outcome?.errors[0]?.message).toContain(`generated output refused at ${sha}: `)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a default branch whose verifier cannot be loaded gives one warning finding and the Surface decides', () => {
    const root = caseRepo((fixture) =>
      writeFileSync(
        join(fixture, 'harness/processes/vinaya-strict/tools/task-contract/generated-output.ts'),
        'export const = ;\n'
      )
    )
    try {
      const touched = note(root).map((path) => dirname(path))
      sh(root, 'add', '-A')
      sh(root, 'commit', '-q', '-m', 'Feat(engine): a note')
      const inside = runSurfaceBin(root, touched)
      expect(inside.exitCode).toBe(0)
      const lines = findings(inside.stderr)
      expect(lines).toHaveLength(1)
      expect(lines[0]?.severity).toBe('warning')
      expect(lines[0]?.message).toContain('verifier could not be loaded')

      const outside = runSurfaceBin(root, ['zz-elsewhere'])
      expect(outside.exitCode).toBe(1)
      const last = findings(outside.stderr).pop()
      expect(last?.severity).toBe('error')
      expect(last?.file).toBe(NOTE)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a path outside the Surface still fails with its error finding, after the refusal warning', () => {
    const root = caseRepo()
    try {
      const touched = refusedGeneratedCommit(root)
      writeFileSync(join(root, 'outside.txt'), 'beyond\n')
      sh(root, 'add', '-A')
      sh(root, 'commit', '-q', '-m', 'Feat(engine): beyond the Surface')
      const run = runSurfaceBin(root, touched)
      expect(run.exitCode).toBe(1)
      const lines = findings(run.stderr)
      expect(lines.map((line) => line.severity)).toEqual(['warning', 'error'])
      expect(lines[1]?.file).toBe('outside.txt')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('surface-scope check-bin — installed dependencies are looked for only beside a default-branch verifier', () => {
  const GENERATOR_MODULE = 'harness/processes/vinaya-strict/tools/task-contract/generated-output.ts'

  /** The check built as it ships and started on Node; returns every `node_modules` path it asked about. */
  async function searched(verifierOnDefault: boolean): Promise<string[]> {
    const fixture = issueBranchFixture(['apps/cli/src/foo.ts'], '## Surface\n\nin: apps/cli/src\nout: packages\n')
    const scratch = mkdtempSync(join(tmpdir(), 'vinaya-surface-scope-built-'))
    try {
      if (verifierOnDefault) {
        const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.root })
        git('checkout', '-q', 'main')
        mkdirSync(dirname(join(fixture.root, GENERATOR_MODULE)), { recursive: true })
        writeFileSync(join(fixture.root, GENERATOR_MODULE), 'export {}\n')
        git('add', '-A')
        git('commit', '-q', '-m', 'Chore: add a verifier')
        git('checkout', '-q', 'task/issue-541')
      }
      const build = await Bun.build({ entrypoints: [BIN_PATH], outdir: scratch, target: 'node', format: 'esm' })
      expect(build.success).toBe(true)
      const log = join(scratch, 'searched.log')
      const probe = join(scratch, 'probe.mjs')
      writeFileSync(log, '')
      writeFileSync(
        probe,
        [
          "import fs from 'node:fs'",
          "import { syncBuiltinESMExports } from 'node:module'",
          'const real = fs.existsSync',
          'fs.existsSync = (path) => {',
          `  if (String(path).endsWith('node_modules')) fs.appendFileSync(${JSON.stringify(log)}, String(path) + '\\n')`,
          '  return real(path)',
          '}',
          'syncBuiltinESMExports()',
          ''
        ].join('\n')
      )
      const run = Bun.spawnSync(['node', '--import', probe, join(scratch, 'check-surface-scope.js')], {
        cwd: fixture.root,
        env: {
          ...process.env,
          PATH: `${fixture.binDir}:${process.env.PATH}`,
          BRANCH: 'task/issue-541',
          BASE_SHA: 'main',
          VINAYA_REPO: '',
          PR_BODY: '',
          PR_BODY_FILE: ''
        }
      })
      const stderr = run.stderr.toString()
      expect({ exitCode: run.exitCode, stderr: run.exitCode === 0 ? '' : stderr }).toEqual({ exitCode: 0, stderr: '' })
      return readFileSync(log, 'utf8').split('\n').filter(Boolean)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  }

  it('makes no search when the default branch holds no verifier', async () => {
    expect(await searched(false)).toEqual([])
  }, 60_000)

  it('searches once it has found the verifier', async () => {
    expect(await searched(true)).toHaveLength(1)
  }, 60_000)
})

describe('surface-scope check-bin — the task is read through the tracker', () => {
  const surface = '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n'
  const requests = (binDir: string) => readFileSync(join(binDir, 'calls.log'), 'utf8').trim().split('\n')

  it("asks the tracker for the task's row, once", () => {
    const fixture = issueBranchFixture(['apps/cli/src/in-scope.ts'], surface)
    try {
      expect(runIssueBranch(fixture, 'body').exitCode).toBe(0)
      expect(requests(fixture.binDir).filter((line) => line.startsWith('api '))).toEqual([
        'api repos/o/r/issues/541 --include'
      ])
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })

  for (const [name, fail] of [
    ['that does not exist', 'gh: Not Found (HTTP 404)'],
    ['the tracker could not read', 'gh: Server Error (HTTP 500)']
  ] as const) {
    it(`refuses a task ${name}`, () => {
      const fixture = issueBranchFixture(['apps/cli/src/in-scope.ts'], surface)
      try {
        writeFakeGh(fixture.binDir, surface, { fail })
        const result = runIssueBranch(fixture, 'body')
        expect(result.exitCode).toBe(1)
        expect(result.stderr.toString()).toContain("could not fetch Issue #541's body")
      } finally {
        rmSync(fixture.root, { recursive: true, force: true })
        rmSync(fixture.binDir, { recursive: true, force: true })
      }
    })
  }

  it("judges a pull request number on that pull request's body, as before", () => {
    const fixture = issueBranchFixture(['docs/missed.md'], surface)
    try {
      writeFakeGh(fixture.binDir, surface, { pullRequest: true })
      const result = runIssueBranch(fixture, 'body')
      expect(result.exitCode).toBe(1)
      expect(result.stderr.toString()).toContain('docs/missed.md')
      expect(requests(fixture.binDir).filter((line) => line.startsWith('api '))).toHaveLength(1)
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
      rmSync(fixture.binDir, { recursive: true, force: true })
    }
  })
})
