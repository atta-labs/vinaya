import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CORPUS_REL } from '../integration/conformance/unit/refresh-loop-baseline'
import {
  GENERATOR_CODE_PATHS,
  type GeneratedOutputEvidence,
  type GeneratorImpl,
  parseGeneratedOutputs,
  produceGeneratedCommit,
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
import { describe, expect, it } from 'bun:test'

const BIN_PATH = join(import.meta.dir, 'bin', 'check-surface-scope.ts')

function writeFakeGh(dir: string, body: string): void {
  const p = join(dir, 'gh')
  writeFileSync(
    p,
    `#!/bin/sh
if [ "$1" = "issue" ] && [ "$2" = "view" ]; then
  printf '%s' '${body.replace(/'/g, "'\\''")}'
  exit 0
fi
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

/** A git repository on `task/issue-541` with one commit changing `files`, and a fake `gh` returning `surface` as the Issue body. */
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
  writeFakeGh(binDir, JSON.stringify({ body: surface }))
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

      writeFakeGh(
        binDir,
        JSON.stringify({
          body: '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n'
        })
      )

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
      // Names Issue #541 — the branch's OWN number — never a topology-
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

      writeFakeGh(
        binDir,
        JSON.stringify({
          body: '## Surface\n\nin: apps/cli/src\nout: packages/forge-state\n'
        })
      )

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
})
