import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { EjectHookFiles, HookMergeOp, LabelGateway, Op } from './ops.js'
import {
  applyEject,
  applyInstall,
  classifyHookMerge,
  containedAbs,
  containedManagedBlockAbs,
  inspectGitHook,
  planEject,
  planInstall,
  renderBlock,
  renderEjectDiff,
  renderInstallDiff
} from './ops.js'
import type { ManagedManifest } from '../config/schema/config-schema'

function scratch(): string {
  const dir = join(tmpdir(), `vinaya-ops-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const noLabels: LabelGateway = {
  async exists() {
    return true // "already exists" → never created, never recorded
  },
  async create() {}
}

const recordingLabels = (created: string[]): LabelGateway => ({
  async exists() {
    return false
  },
  async create(name) {
    created.push(name)
  }
})

const ops: Op[] = [
  { kind: 'create-file', path: '.github/workflows/vinaya-checks.yml', content: 'name: checks\n', group: 'wf' },
  {
    kind: 'managed-block',
    path: '.husky/pre-commit',
    marker: 'pre-commit',
    body: '# Vinaya commit-time gate. Runs the checks.\nvinaya check --all --diff-only',
    comment: 'hash',
    hostPreamble: '#!/usr/bin/env sh\n',
    mode: 0o755,
    group: 'hooks'
  },
  { kind: 'create-label', name: 'vinaya/tier:0', color: 'ededed', description: 'trivial', group: 'labels' }
]

describe('planInstall', () => {
  it('keeps the blank line a tracked standalone hook has before its block', () => {
    const hook = ops.find((op) => op.kind === 'managed-block')
    if (!hook) throw new Error('expected the pre-commit operation')
    const compactPreamble = '#!/usr/bin/env sh\n'
    const tracked = { ...hook, path: '.vinaya/hooks/pre-commit' }
    for (const preamble of [compactPreamble, `${compactPreamble}\n`]) {
      const original = `${preamble}${renderBlock(tracked)}\n`
      expect(inspectGitHook(tracked, original)).toEqual({ state: 'current', replacement: original })
    }
  })

  it('classifies fresh create/create-host on an empty repo', () => {
    const root = scratch()
    const plan = planInstall(ops, root)
    const create = plan.entries.find((e) => e.kind === 'create-file')
    const block = plan.entries.find((e) => e.kind === 'managed-block')
    expect(create?.kind === 'create-file' && create.action).toBe('create')
    expect(block?.kind === 'managed-block' && block.action).toBe('create-host')
    expect(plan.hasRefusals).toBe(false)
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses to overwrite foreign content at a create-file path', () => {
    const root = scratch()
    mkdirSync(join(root, '.github/workflows'), { recursive: true })
    writeFileSync(join(root, '.github/workflows/vinaya-checks.yml'), 'name: someone-elses\n')
    const plan = planInstall(ops, root)
    const create = plan.entries.find((e) => e.kind === 'create-file')
    expect(create?.kind === 'create-file' && create.action).toBe('refuse-foreign')
    expect(plan.hasRefusals).toBe(true)
    rmSync(root, { recursive: true, force: true })
  })

  it('plans a shared block for a pre-existing adopter hook', () => {
    const root = scratch()
    mkdirSync(join(root, '.husky'), { recursive: true })
    writeFileSync(join(root, '.husky/pre-commit'), '#!/usr/bin/env sh\nnpm test\n')
    const plan = planInstall(ops, root)
    const block = plan.entries.find((e) => e.kind === 'managed-block')
    expect(block?.kind === 'managed-block' && block.action).toBe('append')
    rmSync(root, { recursive: true, force: true })
  })
})

describe('applyInstall → dry-run equals install', () => {
  it('writes exactly the content the diff shows', async () => {
    const root = scratch()
    const plan = planInstall(ops, root)
    const diff = renderInstallDiff(plan)
    await applyInstall(plan, root, noLabels)
    const written = readFileSync(join(root, '.github/workflows/vinaya-checks.yml'), 'utf-8')
    expect(written).toBe('name: checks\n')
    // The diff the user would confirm contained that exact content.
    expect(diff).toContain('name: checks')
    rmSync(root, { recursive: true, force: true })
  })

  it('records created labels in the manifest, skips existing ones', async () => {
    const root = scratch()
    const created: string[] = []
    const plan = planInstall(ops, root)
    const manifest = await applyInstall(plan, root, recordingLabels(created))
    expect(created).toEqual(['vinaya/tier:0'])
    expect(manifest.labels).toEqual(['vinaya/tier:0'])
    rmSync(root, { recursive: true, force: true })
  })
})

describe('eject round-trip', () => {
  it('deletes vinaya-created files and reports labels, never deletes them', async () => {
    const root = scratch()
    const plan = planInstall(ops, root)
    const manifest = await applyInstall(plan, root, noLabels)
    manifest.labels = ['vinaya/tier:0'] // as if created

    const ejectPlan = planEject(manifest, root)
    const { removedLabelsToReport } = applyEject(ejectPlan, root)

    expect(existsSync(join(root, '.github/workflows/vinaya-checks.yml'))).toBe(false)
    expect(existsSync(join(root, '.github'))).toBe(false)
    expect(removedLabelsToReport).toEqual(['vinaya/tier:0'])
    rmSync(root, { recursive: true, force: true })
  })

  it('strips only the managed block, keeping the adopter hook + their lines', async () => {
    const root = scratch()
    mkdirSync(join(root, '.husky'), { recursive: true })
    const adopterHook = '#!/usr/bin/env sh\nnpm test\n'
    writeFileSync(join(root, '.husky/pre-commit'), adopterHook)

    const plan = planInstall(ops, root)
    const manifest = await applyInstall(plan, root, noLabels)

    // The shared block and the adopter lines are both present.
    const afterInstall = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(afterInstall).toContain('npm test')
    expect(afterInstall).toContain('vinaya:managed:pre-commit')

    applyEject(planEject(manifest, root), root)

    const afterEject = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(afterEject).toContain('npm test')
    expect(afterEject).not.toContain('vinaya:managed')
    expect(existsSync(join(root, '.husky/pre-commit'))).toBe(true)
    rmSync(root, { recursive: true, force: true })
  })

  it.each([
    '#!/bin/sh\ntrue\n',
    'true\n',
    '#!/bin/sh\n\ntrue\n',
    '#!/bin/sh\ntrue',
    '#!/bin/sh\n# café\ntrue\n',
    '',
    '#!/bin/sh'
  ])('restores the exact project hook bytes for %j', async (script) => {
    const root = scratch()
    const hook = join(root, '.husky/pre-commit')
    mkdirSync(dirname(hook), { recursive: true })
    const bytes = Buffer.from(script, 'latin1')
    writeFileSync(hook, bytes)
    const manifest = await applyInstall(planInstall(ops, root), root, noLabels)
    applyEject(planEject(manifest, root), root)
    expect(readFileSync(hook)).toEqual(bytes)
    rmSync(root, { recursive: true, force: true })
  })

  it('removes a legacy Git hook block and its separator while preserving adjacent project lines', async () => {
    const root = scratch()
    const hook = join(root, '.husky/pre-commit')
    mkdirSync(dirname(hook), { recursive: true })
    const manifest = await applyInstall(planInstall(ops, root), root, noLabels)
    const block = readFileSync(hook, 'utf-8').split('\n').slice(1).join('\n')
    const before = '#!/bin/sh\n\ntrue\n\n'
    const after = '\n# project line without a final newline'
    writeFileSync(hook, `${before}\n${block}${after}`)
    applyEject(planEject(manifest, root), root)
    expect(readFileSync(hook, 'utf-8')).toBe(`${before}${after}`)
    rmSync(root, { recursive: true, force: true })
  })

  it.each(['#!/bin/sh\n\n\n', '#!/bin/sh\nx=$((1<<2))\n'])(
    'preserves the original legacy hook bytes for %j',
    async (project) => {
      const root = scratch()
      const hook = join(root, '.husky/pre-commit')
      const manifest = await applyInstall(planInstall(ops, root), root, noLabels)
      const block = readFileSync(hook, 'utf-8').split('\n').slice(1).join('\n')
      writeFileSync(hook, `${project}\n${block}`)
      applyEject(planEject(manifest, root), root)
      expect(readFileSync(hook, 'utf-8')).toBe(project)
      rmSync(root, { recursive: true, force: true })
    }
  )

  const begin = '# >>> vinaya:managed:pre-commit >>>'
  const end = '# <<< vinaya:managed:pre-commit <<<'
  const whole = `${begin}\n# Vinaya commit-time gate. Runs the checks.\ntrue\n${end}\n`

  it.each([
    ['project marker text around no gate line', `#!/bin/sh\ncat <<'P'\n${begin}\nprivate-project-value\n${end}\nP\n`],
    ['two blocks', `#!/bin/sh\n${whole}false\n${whole}`],
    ['a begin marker without its end', `#!/bin/sh\n${begin}\nfalse\n`],
    ['an end marker before its begin', `#!/bin/sh\n${end}\n# Vinaya commit-time gate. \n${begin}\n`],
    ['project marker text beside a real block', `#!/bin/sh\necho '${begin}'\n${whole}`],
    ['an edited marker line', `#!/bin/sh\n  ${whole}`],
    ['the gate line of another hook', `#!/bin/sh\n${whole.replace('commit-time', 'pre-push')}`]
  ])('neither installs into nor ejects from a hook with %s', async (_label, content) => {
    const root = scratch()
    const hook = join(root, '.husky/pre-commit')
    mkdirSync(dirname(hook), { recursive: true })
    writeFileSync(hook, content)
    const plan = planInstall(ops, root)
    expect(plan.hasRefusals).toBe(true)
    expect(renderInstallDiff(plan)).toContain('REFUSE .husky/pre-commit')
    expect(renderInstallDiff(plan)).not.toContain('private-project-value')
    await expect(applyInstall(plan, root, noLabels)).rejects.toThrow('.husky/pre-commit')
    const manifest: ManagedManifest = {
      version: 1,
      files: [],
      blocks: [{ path: '.husky/pre-commit', marker: 'pre-commit', comment: 'hash' }],
      labels: []
    }
    const ejectPlan = planEject(manifest, root)
    expect(ejectPlan.unclear).toEqual(['.husky/pre-commit'])
    applyEject(ejectPlan, root)
    expect(readFileSync(hook, 'utf-8')).toBe(content)
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps a legacy tracked host that originally held only a shebang', async () => {
    const root = scratch()
    const op = ops.find((entry) => entry.kind === 'managed-block')
    if (!op) throw new Error('expected the pre-commit operation')
    const tracked = { ...op, path: '.vinaya/hooks/pre-commit' }
    const hook = join(root, tracked.path)
    const manifest = await applyInstall(planInstall([tracked], root), root, noLabels)
    const original = '#!/usr/bin/env sh\n'
    writeFileSync(hook, `${original}\n${renderBlock(tracked)}\n`)
    applyEject(planEject(manifest, root), root)
    expect(readFileSync(hook, 'utf-8')).toBe(original)
    rmSync(root, { recursive: true, force: true })
  })

  it.each(['#!/usr/bin/env python3', '#!/bin/ash', '#!/bin/fish'])(
    "takes an earlier version's appended block out of a %s hook on eject",
    async (shebang) => {
      const root = scratch()
      const hook = join(root, '.husky/pre-commit')
      const manifest = await applyInstall(planInstall(ops, root), root, noLabels)
      const block = readFileSync(hook, 'utf-8').split('\n').slice(1).join('\n')
      const project = `${shebang}\nprint("project")\n`
      writeFileSync(hook, `${project}\n${block}`)
      const plan = planEject(manifest, root)
      expect(renderEjectDiff(plan)).toContain('strip managed block from .husky/pre-commit')
      applyEject(plan, root)
      expect(readFileSync(hook, 'utf-8')).toBe(project)
      rmSync(root, { recursive: true, force: true })
    }
  )

  it('deletes a vinaya-CREATED hook host entirely on eject', async () => {
    const root = scratch()
    const plan = planInstall(ops, root) // no pre-existing hook → create-host
    const manifest = await applyInstall(plan, root, noLabels)
    expect(existsSync(join(root, '.husky/pre-commit'))).toBe(true)

    applyEject(planEject(manifest, root), root)
    // vinaya created the host (shebang + block only) → removed whole
    expect(existsSync(join(root, '.husky/pre-commit'))).toBe(false)
    rmSync(root, { recursive: true, force: true })
  })
})

describe('planEject on a corrupt/missing manifest is caller-guarded', () => {
  it('produces no destructive action for empty records', () => {
    const empty: ManagedManifest = { version: 1, files: [], blocks: [], labels: [] }
    const plan = planEject(empty, scratch())
    expect(plan.actions).toEqual([])
    expect(plan.escapes).toEqual([])
    expect(plan.unclear).toEqual([])
  })
})

describe('path-traversal containment (a whole file eject deletes stays inside the repo)', () => {
  it('containedAbs rejects `..`, absolute paths, and the repo root itself', () => {
    const root = scratch()
    expect(containedAbs(root, 'a/b.txt')).toBe(join(root, 'a/b.txt'))
    expect(containedAbs(root, '../OUTSIDE.txt')).toBeNull()
    expect(containedAbs(root, 'a/../../OUTSIDE.txt')).toBeNull()
    expect(containedAbs(root, '/etc/passwd')).toBeNull()
    expect(containedAbs(root, '.')).toBeNull() // the root itself
    rmSync(root, { recursive: true, force: true })
  })

  it('planEject flags an escaping manifest path and emits no delete action for it', () => {
    const root = scratch()
    const hostile: ManagedManifest = { version: 1, files: ['../OUTSIDE.txt', 'inside.txt'], blocks: [], labels: [] }
    const plan = planEject(hostile, root)
    expect(plan.escapes).toContain('../OUTSIDE.txt')
    expect(plan.actions.some((a) => a.kind === 'delete-file' && a.path === '../OUTSIDE.txt')).toBe(false)
    expect(plan.actions.some((a) => a.kind === 'delete-file' && a.path === 'inside.txt')).toBe(true)
    rmSync(root, { recursive: true, force: true })
  })

  it('applyEject never deletes an escaping path even if one reaches the action list', () => {
    const parent = scratch()
    const root = join(parent, 'repo')
    mkdirSync(root, { recursive: true })
    const outside = join(parent, 'OUTSIDE.txt')
    writeFileSync(outside, 'do not delete me')
    // Hand-craft an action list with an escaping delete (belt-and-suspenders).
    applyEject(
      { actions: [{ kind: 'delete-file', path: '../OUTSIDE.txt', present: true }], escapes: [], unclear: [] },
      root
    )
    expect(existsSync(outside)).toBe(true)
    rmSync(parent, { recursive: true, force: true })
  })
})

describe('containedManagedBlockAbs — per-kind bounds for a managed block (#68)', () => {
  function gitRepo(): string {
    const root = scratch()
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
    return root
  }

  it('delegates a non-`.git/` path to containedAbs unchanged', () => {
    const root = gitRepo()
    expect(containedManagedBlockAbs(root, '.husky/pre-commit')).toBe(join(root, '.husky/pre-commit'))
    expect(containedManagedBlockAbs(root, '../OUTSIDE')).toBeNull()
    expect(containedManagedBlockAbs(root, '/etc/passwd')).toBeNull()
    rmSync(root, { recursive: true, force: true })
  })

  it('resolves a `.git/hooks/*` path into the git common dir', () => {
    const root = gitRepo()
    expect(containedManagedBlockAbs(root, '.git/hooks/pre-commit')).toBe(join(root, '.git/hooks/pre-commit'))
    rmSync(root, { recursive: true, force: true })
  })

  // Strictly TIGHTER than the old repoRoot rule: in a primary checkout
  // `<repoRoot>/.git` IS the common dir, so these were previously "contained".
  // No managed block has any business outside `hooks/`.
  it('refuses a `.git/` path outside the hooks subtree, and the hooks dir itself', () => {
    const root = gitRepo()
    expect(containedManagedBlockAbs(root, '.git/config')).toBeNull()
    expect(containedManagedBlockAbs(root, '.git/objects/ab/cdef')).toBeNull()
    expect(containedManagedBlockAbs(root, '.git/hooks')).toBeNull()
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses a traversal that climbs back out of the hooks subtree', () => {
    const root = gitRepo()
    expect(containedManagedBlockAbs(root, '.git/hooks/../../../OUTSIDE')).toBeNull()
    expect(containedManagedBlockAbs(root, '.git/hooks/../config')).toBeNull()
    rmSync(root, { recursive: true, force: true })
  })

  // The whole point of the fix: from a linked worktree the hook's real home is
  // the MAIN checkout's shared hooks dir, legitimately outside `repoRoot`.
  it('resolves to the shared common dir from a linked worktree, where containedAbs answers a worktree-local phantom', () => {
    const root = gitRepo()
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
    writeFileSync(join(root, 'README.md'), '# x\n')
    execFileSync('git', ['add', 'README.md'], { cwd: root })
    execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })
    const wt = `${root}-wt`
    execFileSync('git', ['worktree', 'add', '-q', wt, '-b', 'task/demo/1'], { cwd: root })

    try {
      // `realpathSync` on the expectation only: `git rev-parse
      // --git-common-dir` answers with a fully resolved path, and on macOS
      // the tmpdir is a `/var` -> `/private/var` symlink. Nothing in the
      // product compares across that boundary — `target` and `hooksRoot` both
      // come from `gitCommonDir`, so they agree in whichever form git used —
      // but the test's own `root` is the unresolved form.
      expect(containedManagedBlockAbs(wt, '.git/hooks/pre-commit')).toBe(
        join(realpathSync(join(root, '.git/hooks')), 'pre-commit')
      )
      // The old rule, for contrast: it answers with a path inside the
      // WORKTREE, where no hook has ever lived — the worktree's `.git` is a
      // gitlink file. Resolving there is what silently skipped the strip and
      // left an active hook behind in the shared dir.
      expect(containedAbs(wt, '.git/hooks/pre-commit')).toBe(join(wt, '.git/hooks/pre-commit'))
      expect(containedManagedBlockAbs(wt, '.git/hooks/pre-commit')).not.toBe(join(wt, '.git/hooks/pre-commit'))
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', wt], { cwd: root })
      rmSync(wt, { recursive: true, force: true })
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('containedManagedBlockAbs resolves the common dir exactly once', () => {
  /**
   * Pins a BLOCKER a code review found, disproving the earlier code with a `git` shim.
   *
   * An earlier revision let the target and the bound each call `gitCommonDir`
   * independently. They share the same *code*, which is not the same as
   * sharing the same *answer*: a shim that succeeds on the first call and
   * fails on the second puts them on opposite sides of the fallback, and a
   * valid hook in a linked worktree then resolves outside its own hooks root
   * and reads as an escape. It fails closed — nothing wrong is deleted — but
   * `eject` tells the adopter their manifest is corrupt when it is not.
   *
   * Counting spawns is the assertion because the property IS "one call".
   * Asserting only on the returned path would keep passing the moment someone
   * reintroduces a second call, which is exactly how this shipped.
   *
   * It runs in a CHILD process because mutating `process.env.PATH` in-process
   * does not change how Bun resolves `execFileSync('git', …)` — measured: a
   * shim first on the mutated PATH is never reached. The child gets the shim
   * through its own spawn `env`, which does take effect.
   */
  it('spawns `git rev-parse --git-common-dir` once per call, not once per half', () => {
    // `mkdtempSync`, not `scratch()`: this writes an EXECUTABLE `git` and puts
    // it first on a child's PATH, so a predictable directory name on a shared
    // `/tmp` would be a plant-and-win. Matches the discipline
    // `tests/checks/body-bare-digits-changeset-exempt.test.ts` already uses.
    const root = mkdtempSync(join(tmpdir(), 'vinaya-ops-shim-'))
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })

      const shimDir = join(root, 'shim')
      const log = join(root, 'calls.log')
      mkdirSync(shimDir)
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
      // Both interpolations are quoted inside the script: they are
      // `mkdtempSync`/`command -v` output, not attacker input, but an unquoted
      // path in a generated shell script is a habit worth not having.
      writeFileSync(
        join(shimDir, 'git'),
        `#!/bin/sh\ncase " $* " in *" rev-parse "*) echo call >> "${log}" ;; esac\nexec "${realGit}" "$@"\n`
      )
      execFileSync('chmod', ['755', join(shimDir, 'git')])

      const probe = join(root, 'probe.ts')
      const modulePath = join(import.meta.dirname, './ops.ts')
      writeFileSync(
        probe,
        `import { containedManagedBlockAbs } from ${JSON.stringify(modulePath)}\n` +
          `containedManagedBlockAbs(${JSON.stringify(root)}, '.git/hooks/pre-commit')\n`
      )

      // PATH is set on THIS spawn's env only — `process.env` is never mutated,
      // so the shim cannot leak into a sibling test or the parent process.
      execFileSync(process.execPath, [probe], {
        cwd: root,
        env: { ...process.env, PATH: `${shimDir}:${process.env.PATH ?? ''}` }
      })

      const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0
      // The shim must actually be reachable, or `0` would "pass" a broken probe.
      expect(calls).toBeGreaterThan(0)
      expect(calls).toBe(1)
    } finally {
      // `finally`, so an assertion failure still removes the executable shim.
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('hook-merge op', () => {
  const LOG = 'npx --yes -p @attalabs/vinaya-log-sdk@1.2.3 vinaya-log hook claude-code'
  const op: HookMergeOp = {
    kind: 'hook-merge',
    path: '.claude/settings.json',
    hooks: [
      { command: '$CLAUDE_PROJECT_DIR/.claude/hooks/track-transcript.sh', events: ['Stop'], timeout: 5 },
      { command: LOG, events: ['SessionStart', 'Stop'] }
    ],
    createOnUpgrade: true,
    group: 'hooks'
  }
  const settingsOf = (root: string) => JSON.parse(readFileSync(join(root, op.path), 'utf8'))

  it('is planned as create on a missing file, and applied without recording the file as owned', async () => {
    const root = scratch()
    try {
      const plan = planInstall([op], root)
      expect(plan.entries[0]).toMatchObject({ kind: 'hook-merge', classification: { action: 'create' } })
      expect(plan.hasRefusals).toBe(false)
      expect(renderInstallDiff(plan)).toContain(`+ create ${op.path}`)
      const manifest = await applyInstall(plan, root, noLabels)
      expect(manifest.files).toEqual([])
      expect(settingsOf(root).hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: LOG }] }])
      expect(classifyHookMerge(op, root)).toEqual({ action: 'unchanged' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is planned as merge on an existing file and applied without dropping a foreign key or hook', async () => {
    const root = scratch()
    try {
      mkdirSync(join(root, '.claude'))
      const theirs = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-check' }] }
      writeFileSync(
        join(root, op.path),
        JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, env: { A: '1' }, hooks: { PreToolUse: [theirs] } })
      )
      const plan = planInstall([op], root)
      expect(plan.entries[0]).toMatchObject({ classification: { action: 'merge' } })
      expect(renderInstallDiff(plan)).toContain(`~ merge  hooks into ${op.path}`)
      await applyInstall(plan, root, noLabels)
      const settings = settingsOf(root)
      expect(settings.permissions).toEqual({ allow: ['Bash(ls:*)'] })
      expect(settings.env).toEqual({ A: '1' })
      expect(settings.hooks.PreToolUse).toEqual([theirs])
      expect(settings.hooks.Stop).toEqual([
        { hooks: [{ type: 'command', command: '$CLAUDE_PROJECT_DIR/.claude/hooks/track-transcript.sh', timeout: 5 }] },
        { hooks: [{ type: 'command', command: LOG }] }
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is planned as unchanged once every hook is there, and leaves the bytes alone', async () => {
    const root = scratch()
    try {
      await applyInstall(planInstall([op], root), root, noLabels)
      const before = readFileSync(join(root, op.path), 'utf8')
      const plan = planInstall([op], root)
      expect(plan.entries[0]).toMatchObject({ classification: { action: 'unchanged' } })
      expect(renderInstallDiff(plan)).toContain(`= keep   ${op.path}`)
      await applyInstall(plan, root, noLabels)
      expect(readFileSync(join(root, op.path), 'utf8')).toBe(before)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is refused, and writes nowhere, when the file or a folder on its path is a symbolic link', async () => {
    const root = scratch()
    const outside = scratch()
    try {
      const userSettings = join(outside, 'settings.json')
      writeFileSync(userSettings, '{}')
      mkdirSync(join(root, '.claude'))
      symlinkSync(userSettings, join(root, op.path))
      const plan = planInstall([op], root)
      expect(plan.hasRefusals).toBe(true)
      expect(renderInstallDiff(plan)).toContain(`REFUSE ${op.path} — ${op.path} is a symbolic link`)
      await applyInstall(plan, root, noLabels)
      expect(readFileSync(userSettings, 'utf8')).toBe('{}')

      rmSync(join(root, '.claude'), { recursive: true, force: true })
      symlinkSync(outside, join(root, '.claude'))
      expect(classifyHookMerge(op, root)).toMatchObject({ action: 'refuse' })
      expect(classifyHookMerge(op, root)).toMatchObject({
        message: expect.stringContaining('.claude is a symbolic link')
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('prints its notice when it writes the file, and not when the hooks are already there', async () => {
    const root = scratch()
    const original = process.stdout.write.bind(process.stdout)
    let out = ''
    process.stdout.write = ((chunk: string) => {
      out += chunk
      return true
    }) as typeof process.stdout.write
    try {
      const noticed: HookMergeOp = { ...op, notice: 'trust the hooks first' }
      await applyInstall(planInstall([noticed], root), root, noLabels)
      expect(out).toContain('trust the hooks first')
      out = ''
      const again = planInstall([noticed], root)
      expect(renderInstallDiff(again)).not.toContain('trust the hooks first')
      await applyInstall(again, root, noLabels)
      expect(out).toBe('')
    } finally {
      process.stdout.write = original
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is refused, and left untouched, when the file is not a JSON object', async () => {
    const root = scratch()
    try {
      mkdirSync(join(root, '.claude'))
      writeFileSync(join(root, op.path), '{ nope')
      const plan = planInstall([op], root)
      expect(plan.hasRefusals).toBe(true)
      expect(renderInstallDiff(plan)).toContain(`REFUSE ${op.path}`)
      await applyInstall(plan, root, noLabels)
      expect(readFileSync(join(root, op.path), 'utf8')).toBe('{ nope')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('eject takes Vinaya out of the agents hook files', () => {
  const empty: ManagedManifest = { version: 1, files: [], blocks: [], labels: [] }
  // A stand-in for the process's function: a `vinaya` key is the Vinaya entry.
  const remove: EjectHookFiles['remove'] = (text) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return { kind: 'not-object' }
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { kind: 'not-object' }
    const { vinaya, ...rest } = parsed as Record<string, unknown>
    if (vinaya === undefined) return { kind: 'none' }
    return Object.keys(rest).length === 0 ? { kind: 'empty' } : { kind: 'edit', content: `${JSON.stringify(rest)}\n` }
  }
  const hookFiles = (paths: string[]): EjectHookFiles => ({ paths, remove })
  const CLAUDE = '.claude/settings.json'
  const CODEX = '.codex/hooks.json'
  const put = (root: string, path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const run = (root: string, files = hookFiles([CLAUDE, CODEX]), manifest = empty) => {
    const plan = planEject(manifest, root, files)
    const diff = renderEjectDiff(plan)
    applyEject(plan, root)
    return { plan, diff }
  }
  const withRoot = (fn: (root: string) => void) => {
    const root = scratch()
    try {
      fn(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('deletes a file with nothing left and its folder, and edits one that holds other settings', () => {
    withRoot((root) => {
      put(root, CLAUDE, '{"vinaya":1}')
      put(root, CODEX, '{"vinaya":1,"mine":2}')
      const { diff } = run(root)
      expect(existsSync(join(root, CLAUDE))).toBe(false)
      expect(existsSync(join(root, '.claude'))).toBe(false)
      expect(readFileSync(join(root, CODEX), 'utf8')).toBe('{"mine":2}\n')
      expect(diff).toContain(`- delete ${CLAUDE}`)
      expect(diff).toContain('- delete .claude/')
      expect(diff).toContain(`~ remove Vinaya's hooks from ${CODEX}`)
    })
  })

  it('keeps a folder that still holds a file or a link, and drops empty folders inside one that holds none', () => {
    withRoot((root) => {
      put(root, CLAUDE, '{"vinaya":1}')
      put(root, '.claude/commands/mine.md', 'x')
      put(root, CODEX, '{"vinaya":1}')
      mkdirSync(join(root, '.codex/empty/deeper'), { recursive: true })
      const { diff } = run(root)
      expect(existsSync(join(root, '.claude/commands/mine.md'))).toBe(true)
      expect(diff).not.toContain('- delete .claude/ (')
      expect(existsSync(join(root, '.codex'))).toBe(false)
      expect(diff).toContain('- delete .codex/ (')
    })
    withRoot((root) => {
      put(root, CODEX, '{"vinaya":1}')
      symlinkSync(root, join(root, '.codex/link'))
      run(root)
      expect(existsSync(join(root, CODEX))).toBe(false)
      expect(existsSync(join(root, '.codex/link'))).toBe(true)
    })
  })

  it('counts the files eject deletes itself as gone when judging a folder', () => {
    withRoot((root) => {
      put(root, CLAUDE, '{"vinaya":1}')
      put(root, '.claude/hooks/track.sh', 'x')
      const manifest: ManagedManifest = { ...empty, files: ['.claude/hooks/track.sh'] }
      const { diff } = run(root, hookFiles([CLAUDE]), manifest)
      expect(diff).toContain('- delete .claude/')
      expect(existsSync(join(root, '.claude'))).toBe(false)
    })
  })

  it('leaves a file that is not a JSON object, and a linked file holding a hook, byte for byte and names them', () => {
    withRoot((root) => {
      put(root, CLAUDE, '')
      put(root, 'elsewhere.json', '{"vinaya":1}')
      mkdirSync(join(root, '.codex'))
      symlinkSync(join(root, 'elsewhere.json'), join(root, CODEX))
      const { diff } = run(root)
      expect(readFileSync(join(root, CLAUDE), 'utf8')).toBe('')
      expect(readFileSync(join(root, 'elsewhere.json'), 'utf8')).toBe('{"vinaya":1}')
      expect(existsSync(join(root, CODEX))).toBe(true)
      expect(diff).toContain(`keep   ${CLAUDE} unchanged: ${CLAUDE} is not a JSON object`)
      expect(diff).toContain(`keep   ${CODEX} unchanged: ${CODEX} is a symbolic link`)
    })
  })

  it('does not touch a file with no Vinaya hook, and writes nothing for a plan it does not apply', () => {
    withRoot((root) => {
      put(root, CLAUDE, '{ "mine": 1 }')
      put(root, CODEX, '{"vinaya":1}')
      const plan = planEject(empty, root, hookFiles([CLAUDE, CODEX]))
      expect(renderEjectDiff(plan)).not.toContain(CLAUDE)
      expect(readFileSync(join(root, CODEX), 'utf8')).toBe('{"vinaya":1}')
      applyEject(plan, root)
      expect(readFileSync(join(root, CLAUDE), 'utf8')).toBe('{ "mine": 1 }')
    })
  })

  it('edits a recorded whole-file settings file instead of deleting it, passing that it was owned', () => {
    withRoot((root) => {
      put(root, CLAUDE, '{"vinaya":1,"mine":1}')
      const seen: boolean[] = []
      const files: EjectHookFiles = {
        paths: [CLAUDE],
        remove: (text, options) => {
          seen.push(options.ownedFile)
          return remove(text, options)
        }
      }
      const { plan } = run(root, files, { ...empty, files: [CLAUDE] })
      expect(plan.actions.filter((a) => a.kind === 'delete-file')).toEqual([])
      expect(readFileSync(join(root, CLAUDE), 'utf8')).toBe('{"mine":1}\n')
      expect(seen.every(Boolean)).toBe(true)
    })
  })
})
