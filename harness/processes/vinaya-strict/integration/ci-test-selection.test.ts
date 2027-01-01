import { describe, expect, it } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  CONVENTIONAL_LAYOUT,
  type CiFacts,
  decideCiSelection,
  discoveredLayout,
  isSelectablePath,
  readLayoutFile,
  shardFilesToRun
} from './ci-test-selection'
import { lastJson, personalCheckout } from '../tests/lib/personal-checkout'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'

const ROOT = '/repo'
const REPO_ROOT = join(import.meta.dir, '../../../..')

function facts(overrides: Partial<CiFacts> = {}): CiFacts {
  return {
    baseResolves: true,
    gitDiff: ['apps/cli/src/lib/widget.ts'],
    selectionChanged: ['apps/cli/src/lib/widget.ts'],
    select: () => [`${ROOT}/apps/cli/tests/widget.test.ts`],
    ...overrides
  }
}

describe('which changed paths the selector can judge', () => {
  it('accepts the portal, changesets and TypeScript sources under apps/ and packages/', () => {
    for (const path of [
      'apps/vinaya-portal/app/page.tsx',
      'apps/vinaya-portal/README.md',
      'apps/vinaya-portal/public/logo.svg',
      '.changeset/quiet-fox.md',
      'apps/cli/src/lib/widget.ts',
      'apps/cli/tests/widget.test.ts',
      'packages/core/src/brief.ts',
      'packages/widgets/src/view.tsx'
    ]) {
      expect(isSelectablePath(path), path).toBe(true)
    }
  })

  it('refuses every other kind of path', () => {
    for (const path of [
      '.github/workflows/ci.yml',
      'doc-root/enforcement.md',
      'apps/cli/specs/self-hosting.md',
      'apps/cli/package.json',
      'harness/processes/vinaya-strict/fixtures/repo/src/index.ts',
      'packages/core/src/fixtures/brief.ts',
      'harness/processes/vinaya-strict/integration/test-preload.ts',
      'apps/cli/tests/ci-shards/shard-1.txt',
      'bunfig.toml',
      'tsconfig.json',
      'vinaya.config.json',
      'scripts/build.ts',
      'apps/cli/scripts/bundle-doctrine.ts',
      'apps/cli/scripts/bundle-doctrine.test.ts',
      'packages/core/bin/verify-dispatch.ts',
      'apps/cli/vitest.config.ts',
      'packages/core/vitest.config.ts',
      'apps/cli/index.ts',
      'apps/cli/tsconfig.json',
      'apps/cli/src/lib/tool.py'
    ]) {
      expect(isSelectablePath(path), path).toBe(false)
    }
  })
})

describe('a pull request falls back to everything', () => {
  it('when the base commit does not resolve, without running the selection', () => {
    let ran = false
    const decision = decideCiSelection(
      facts({
        baseResolves: false,
        select: () => {
          ran = true
          return []
        }
      })
    )
    expect(decision).toEqual({ scope: 'all', reason: 'the base commit does not resolve' })
    expect(ran).toBe(false)
  })

  it('when any changed path is one the selector cannot judge', () => {
    const decision = decideCiSelection(
      facts({ gitDiff: ['apps/cli/src/lib/widget.ts', 'apps/cli/specs/self-hosting.md'] })
    )
    expect(decision.scope).toBe('all')
    expect(decision.scope === 'all' && decision.reason).toContain('apps/cli/specs/self-hosting.md')
  })

  it('when the selection saw no changed file while git diff lists some', () => {
    expect(decideCiSelection(facts({ selectionChanged: [] })).scope).toBe('all')
  })

  it('when the selection throws', () => {
    const decision = decideCiSelection(
      facts({
        select: () => {
          throw new Error('graph build failed')
        }
      })
    )
    expect(decision).toEqual({ scope: 'all', reason: 'the selection failed: graph build failed' })
  })

  it('and a run-everything decision keeps the whole shard list in its order', () => {
    const shard = ['tests/b.test.ts', 'tests/a.test.ts']
    expect(shardFilesToRun(ROOT, shard, { scope: 'all', reason: 'x' })).toEqual(shard)
  })
})

describe('a pull request the selector can judge', () => {
  it('runs only the shard entries the selection picked, compared on one path form', () => {
    const decision = decideCiSelection(
      facts({
        select: () => [`${ROOT}/apps/cli/tests/a.test.ts`, `${ROOT}/apps/vinaya-portal/tests/page.test.ts`]
      })
    )
    expect(decision.scope).toBe('selected')
    expect(shardFilesToRun(ROOT, ['tests/b.test.ts', 'tests/a.test.ts'], decision)).toEqual(['tests/a.test.ts'])
  })

  it('runs nothing in a shard none of whose files were selected', () => {
    const decision = decideCiSelection(facts({ select: () => [] }))
    expect(decision).toEqual({ scope: 'selected', selected: [] })
    expect(shardFilesToRun(ROOT, ['tests/a.test.ts'], decision)).toEqual([])
  })

  it('narrows a diff that only touches the portal and a changeset', () => {
    const decision = decideCiSelection(
      facts({
        gitDiff: ['apps/vinaya-portal/app/page.tsx', '.changeset/quiet-fox.md'],
        selectionChanged: ['apps/vinaya-portal/app/page.tsx', '.changeset/quiet-fox.md']
      })
    )
    expect(decision.scope).toBe('selected')
  })

  it('narrows an empty diff with an empty selection', () => {
    expect(decideCiSelection(facts({ gitDiff: [], selectionChanged: [], select: () => [] }))).toEqual({
      scope: 'selected',
      selected: []
    })
  })
})

describe('eligibility follows the workspace members discovery finds', () => {
  /** A repository holding both layouts' members: today's `harness` and the target's nested kernel and process. */
  function layoutsRepo(): string {
    const root = fixtureDir('ci-layouts-')
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    write('package.json', JSON.stringify({ workspaces: ['apps/*', 'harness/kernel', 'harness/processes/*'] }))
    write('bunfig.toml', '[test]\npreload = "./harness/processes/vinaya-strict/integration/test-preload.ts"\n')
    write('apps/cli/package.json', JSON.stringify({ name: '@fx/cli' }))
    write('harness/kernel/package.json', JSON.stringify({ name: '@fx/kernel' }))
    write(
      'harness/kernel/bunfig.toml',
      '[test]\ntimeout = 5\npreload = ["./tests/setup.ts", "./tests/env.ts"]\n\n[run]\npreload = "./ignored.ts"\n'
    )
    write('harness/processes/strict/package.json', JSON.stringify({ name: '@fx/strict' }))
    write('tools/x/package.json', JSON.stringify({ name: '@fx/not-a-member' }))
    return root
  }

  it("discovers the members from the manifest and every preload the root's or a member's bunfig names", () => {
    const layout = discoveredLayout(layoutsRepo())
    expect(layout.packageDirs).toEqual(['apps/cli', 'harness/kernel', 'harness/processes/strict'])
    expect(layout.preloads).toEqual([
      'harness/kernel/tests/env.ts',
      'harness/kernel/tests/setup.ts',
      'harness/processes/vinaya-strict/integration/test-preload.ts'
    ])
  })

  it("admits the target tree's members' source folders and nothing a member does not model", () => {
    const layout = discoveredLayout(layoutsRepo())
    for (const path of [
      'harness/kernel/src/config/loader.ts',
      'harness/processes/strict/tests/flow.test.ts',
      'apps/cli/src/a.ts'
    ])
      expect(isSelectablePath(path, layout), path).toBe(true)
    for (const path of [
      'harness/kernel/config/loader.ts', // a folder the member does not model by default
      'harness/kernel/tests/setup.ts', // a preload its bunfig names
      'harness/kernel/vitest.config.ts',
      'harness/processes/strict/bin/run.ts',
      'tools/x/src/a.ts', // under a package the manifest never names: its dependencies are not modeled
      'harness/processes/strict/tests/fixtures/repo/a.ts'
    ])
      expect(isSelectablePath(path, layout), path).toBe(false)
  })

  it('a layout naming a member’s own source folders admits them, still never its bin, scripts, top-level files or opaque paths', () => {
    const layout = {
      ...discoveredLayout(layoutsRepo()),
      sourceRoots: { 'harness/kernel': ['.'] },
      opaque: ['harness/kernel/spawned/']
    }
    expect(isSelectablePath('harness/kernel/config/loader.ts', layout)).toBe(true)
    for (const path of [
      'harness/kernel/bin/run.ts',
      'harness/kernel/scripts/x.ts',
      'harness/kernel/index.ts',
      'harness/kernel/spawned/p.ts'
    ])
      expect(isSelectablePath(path, layout), path).toBe(false)
  })

  it("this repository's discovered layout answers the conventional lists exactly as before", () => {
    const layout = discoveredLayout(REPO_ROOT)
    const judged = [
      'apps/vinaya-portal/app/page.tsx',
      '.changeset/quiet-fox.md',
      'apps/cli/src/lib/widget.ts',
      'apps/cli/tests/widget.test.ts',
      'packages/typescript-config/src/brief.ts',
      'packages/typescript-config/src/view.tsx'
    ]
    const refused = [
      '.github/workflows/ci.yml',
      'harness/processes/vinaya-strict/fixtures/repo/src/index.ts',
      'harness/processes/vinaya-strict/integration/test-preload.ts',
      'vinaya.config.json',
      'scripts/build.ts',
      'apps/cli/scripts/bundle-doctrine.ts',
      'packages/core/bin/verify-dispatch.ts',
      'apps/cli/index.ts'
    ]
    for (const path of judged)
      expect([path, isSelectablePath(path, layout)]).toEqual([path, isSelectablePath(path, CONVENTIONAL_LAYOUT)])
    for (const path of refused) expect([path, isSelectablePath(path, layout)]).toEqual([path, false])
    // Members the fixed folder list never covered are found, and only their source folders are admitted.
    expect(layout.packageDirs).toContain('harness/kernel')
    expect(layout.packageDirs).toContain('harness/processes/vinaya-strict')
    expect(isSelectablePath('harness/processes/vinaya-strict/bin/run-engine.ts', layout)).toBe(false)
  })

  it('the decision reads the layout the facts carry', () => {
    const gitDiff = ['harness/kernel/src/a.ts']
    expect(decideCiSelection(facts({ gitDiff, selectionChanged: gitDiff })).scope).toBe('all')
    const layout = discoveredLayout(layoutsRepo())
    expect(decideCiSelection(facts({ gitDiff, selectionChanged: gitDiff, layout })).scope).toBe('selected')
  })

  it('a layout file is read and refused when malformed', () => {
    const dir = fixtureDir('ci-layout-file-')
    writeFileSync(
      join(dir, 'good.json'),
      JSON.stringify({ packageDirs: ['apps/cli'], sourceRoots: { 'apps/cli': ['src'] } })
    )
    writeFileSync(join(dir, 'bad.json'), JSON.stringify({ packageDirs: 'apps/cli' }))
    expect(readLayoutFile(join(dir, 'good.json')).packageDirs).toEqual(['apps/cli'])
    expect(() => readLayoutFile(join(dir, 'bad.json'))).toThrow('packageDirs')
  })

  it('--explain writes the decision and why each selected test was picked, leaving STDOUT as it was', () => {
    const root = fixtureDir('ci-explain-')
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    write('package.json', JSON.stringify({ workspaces: ['packages/*'] }))
    write('packages/a/package.json', JSON.stringify({ name: '@fx/a' }))
    write('packages/a/src/a.ts', 'export const a = 1\n')
    write('packages/a/tests/a.test.ts', "import { a } from '../src/a'\nexport const t = a\n")
    const git = (...args: string[]) =>
      spawnSyncBudgeted('git', ['-c', 'user.email=f@x', '-c', 'user.name=f', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: stripVinayaEnv()
      })
    git('init', '-q')
    git('add', '-A')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD').stdout.trim()
    write('packages/a/src/a.ts', 'export const a = 2\n')
    git('commit', '-qam', 'change')
    const explain = join(root, 'explain.json')
    const run = spawnSyncBudgeted(
      'bun',
      [
        join(REPO_ROOT, 'harness/processes/vinaya-strict/integration/ci-test-selection.ts'),
        '--base',
        base,
        '--packages',
        '--explain',
        explain
      ],
      { cwd: root, encoding: 'utf8', env: stripVinayaEnv() },
      60_000
    )
    expect(run.status).toBe(0)
    expect(run.stdout).toBe('affected\n')
    const written = JSON.parse(readFileSync(explain, 'utf8')) as {
      decision: { scope: string }
      explanations: { test: string; kind: string }[]
    }
    expect(written.decision.scope).toBe('selected')
    expect(written.explanations).toEqual([
      expect.objectContaining({ test: 'packages/a/tests/a.test.ts', kind: 'direct-dependency' })
    ])
  }, 60_000)

  it('--decision writes the selected Bun files and, apart, the selected tests another native runner owns', () => {
    const root = fixtureDir('ci-decision-')
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    write('package.json', JSON.stringify({ workspaces: ['packages/*'] }))
    write('packages/a/package.json', JSON.stringify({ name: '@fx/a', scripts: { test: 'bun test' } }))
    write('packages/a/src/a.ts', 'export const a = 1\n')
    write('packages/a/tests/a.test.ts', "import { a } from '../src/a'\nexport const t = a\n")
    write('packages/v/package.json', JSON.stringify({ name: '@fx/v', scripts: { test: 'vitest run' } }))
    write('packages/v/src/v.test.ts', "import { a } from '../../a/src/a'\nexport const t = a\n")
    write('packages/v/src/unrelated.test.ts', 'export const t = 0\n')
    const git = (...args: string[]) =>
      spawnSyncBudgeted('git', ['-c', 'user.email=f@x', '-c', 'user.name=f', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: stripVinayaEnv()
      })
    git('init', '-q')
    git('add', '-A')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD').stdout.trim()
    const decide = () => {
      const out = join(root, '.git', 'decision.json')
      const run = spawnSyncBudgeted(
        'bun',
        [
          join(REPO_ROOT, 'harness/processes/vinaya-strict/integration/ci-test-selection.ts'),
          '--base',
          base,
          '--decision',
          out
        ],
        { cwd: root, encoding: 'utf8', env: stripVinayaEnv() },
        60_000
      )
      expect(run.status).toBe(0)
      return { stdout: run.stdout, written: JSON.parse(readFileSync(out, 'utf8')) as unknown }
    }
    write('packages/a/src/a.ts', 'export const a = 2\n')
    git('commit', '-qam', 'change')
    expect(decide()).toEqual({
      stdout: 'selected\n',
      written: {
        scope: 'selected',
        selected: ['packages/a/tests/a.test.ts'],
        native: ['packages/v/src/v.test.ts'],
        changed: ['packages/a/src/a.ts']
      }
    })
    // A path the selector cannot judge runs everything, and says why.
    write('packages/v/vitest.config.ts', 'export default {}\n')
    git('add', '-A')
    git('commit', '-qm', 'config')
    const all = decide()
    expect(all.stdout).toBe('all\n')
    expect(all.written).toEqual({
      scope: 'all',
      reason: 'the selector cannot judge 1 changed path(s), first packages/v/vitest.config.ts'
    })
  }, 60_000)

  it('a decision carries the native selection only when the facts report one', () => {
    expect(decideCiSelection(facts())).toEqual({
      scope: 'selected',
      selected: [`${ROOT}/apps/cli/tests/widget.test.ts`]
    })
    expect(decideCiSelection(facts({ native: () => [`${ROOT}/packages/v/src/v.test.ts`] }))).toEqual({
      scope: 'selected',
      selected: [`${ROOT}/apps/cli/tests/widget.test.ts`],
      native: [`${ROOT}/packages/v/src/v.test.ts`]
    })
  })
})

describe('the configuration a pull request’s test selection reads', () => {
  it('is the team’s, with a personal file that differs', () => {
    const team = { dispatch: { agent: 'claude' }, batch: { maxCapacity: 3 }, prePush: { alwaysRun: ['a.test.ts'] } }
    const checkout = personalCheckout({
      team,
      personal: { dispatch: { agent: 'codex' }, batch: { maxCapacity: 9 }, prePush: { alwaysRun: [] } }
    })
    try {
      const compose = JSON.stringify(join(import.meta.dir, 'config', 'compose'))
      const read = checkout.run(`import { loadConfig } from ${compose}
console.log(JSON.stringify(loadConfig()))
process.exit(0)
`)
      expect(lastJson(read)).toEqual(team)
      expect(checkout.ghCalls()).toEqual([])
    } finally {
      checkout.cleanup()
    }
  }, 60_000)
})
