import { installVinayaCheckRegistry } from '@harness/workflow/checks/registry'
installVinayaCheckRegistry()
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DOC_OWNERS_PATH } from '@harness/workflow/tools/doc-owners'
import type { DoctorDeps } from '../src/commands/doctor.js'
import type { InitDeps } from '../src/commands/init.js'
import type { QuickstartDeps } from '../src/commands/quickstart.js'
import { runQuickstart } from '../src/commands/quickstart.js'
import { PROJECTS_REGISTRY_PATH } from '@harness/workflow/artifacts/registry-write.js'
import type { LabelGateway } from '@harness/kernel/gates/ops.js'
import { programFile } from '@harness/workflow/tools/programs.js'
import { FIXTURE_HOOK_PARALLEL, HOOK_TEST_BOUND_MS, stripAmbientFixtureEnv } from './fixture-env.js'

// The real CLI source, invoked directly by `bun` — same technique
// `demo.test.ts` uses, needed here because `demo break` (reached when the
// fixture accepts that prompt) shells to the REAL installed git hook, and
// `runInit`'s own hook body always embeds a real `npx --yes @attalabs/
// vinaya@<version>` invocation (not test-controllable via any dep). Swapping
// that hook's content for one that calls this workspace's own source
// directly keeps the test fast and network-free.
const INDEX_TS = fileURLToPath(new URL('../src/index.ts', import.meta.url))

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

// Swaps ALL THREE generated hooks, not just `pre-commit`: `runInit`'s real
// `pre-push`/`commit-msg` bodies embed the same real `npx --yes @attalabs/
// vinaya@<version>` invocation (`ownVersion()`, read from this repo's OWN
// `apps/cli/package.json` at generation time). On `changeset-release/main`,
// changesets bumps that version ahead of what's published to npm — so any
// test whose `git push` (or, since Issue #63, `git commit`) hits a real hook
// fails deterministically with `npm error code ETARGET` until the bump is
// actually published (live: PR #207, `push status honesty` and the `--yes`
// passthrough test, the only two tests here that push for real). Leaving any
// of the three real was never safe, it just never got exercised on a
// version-bumped-but-unpublished checkout until that PR's CI run.
function makeHookLocal(root: string): void {
  const preCommit = `#!/usr/bin/env sh\nbun ${programFile('check')} --all --diff-only ${FIXTURE_HOOK_PARALLEL} || exit 1\n`
  writeFileSync(join(root, '.git/hooks/pre-commit'), preCommit, { mode: 0o755 })
  const prePush = `#!/usr/bin/env sh\nbun ${programFile('check')} --all --local ${FIXTURE_HOOK_PARALLEL} || exit 1\n`
  writeFileSync(join(root, '.git/hooks/pre-push'), prePush, { mode: 0o755 })
  const commitMsg = `#!/usr/bin/env sh\nbun ${programFile('commit-msg')} "$1" "$2" || exit 1\n`
  writeFileSync(join(root, '.git/hooks/commit-msg'), commitMsg, { mode: 0o755 })
}

function initFixture(): string {
  const root = join(tmpdir(), `vinaya-quickstart-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(root, { recursive: true })
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  writeFileSync(join(root, 'README.md'), '# fixture\n')
  // Doc pointers this file's own tests bind — quickstart now refuses a
  // pointer that doesn't exist on disk (review finding: a typo'd pointer was
  // previously written straight into .vinaya/doc-owners with no check), so
  // the fixture must carry real files at the paths the tests actually bind.
  mkdirSync(join(root, 'apps/foo/specs'), { recursive: true })
  writeFileSync(join(root, 'apps/foo/specs/foo.md'), '# foo\n')
  mkdirSync(join(root, 'apps/bar/specs'), { recursive: true })
  writeFileSync(join(root, 'apps/bar/specs/bar.md'), '# bar\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'Chore: initial commit'])
  return root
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

/**
 * A shared, ordered answer queue drives both `initDeps.confirm` (what
 * `runInit`/`runInitProduct` call internally) and quickstart's own
 * `confirm`/`ask` — exactly one script of canned answers per test, in the
 * same order a real interactive session would receive them. Never touches
 * real stdin: `lib/prompt.ts` is not exercised at all by this file.
 */
function makeDeps(
  root: string,
  answers: string[]
): { deps: QuickstartDeps; questions: string[]; closeStdinCalls: () => number } {
  const queue = [...answers]
  const questions: string[] = []
  let closeStdinCalls = 0
  const next = (): string => {
    const v = queue.shift()
    if (v === undefined) throw new Error(`makeDeps: ran out of canned answers (asked ${questions.length} questions)`)
    return v
  }
  const labels: LabelGateway = {
    async exists() {
      return false
    },
    async create() {}
  }
  const initDeps: InitDeps = {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    checkGhAuth: async () => true,
    labelGateway: () => labels,
    hookDirFor: () => '.git/hooks',
    customHooksPath: async () => null,
    setHooksPath: async () => {},
    confirm: async (q) => {
      questions.push(q)
      return next().toLowerCase().startsWith('y')
    }
  }
  const doctorDeps: DoctorDeps = {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    ghAuthStatus: async () => ({ authenticated: true, detail: 'ok' }),
    branchProtectionConfigured: async () => null,
    hookDirFor: () => '.git/hooks',
    readHooksPath: async () => null,
    nodeVersion: () => 'v99.0.0',
    bunVersion: () => 'test-bun',
    packageVersion: () => '0.1.0-test',
    meteringCapability: () => ({ capable: false, reason: 'no-transcript-resolved', detail: 'fixture' }),
    // This fixture declares no destination: doctor's log-destination check then reads nothing real — no folder, no network.
    resolveLogDestination: async () => ({
      destination: { kind: 'none', reason: 'this fixture declares no destination' },
      credentialVars: []
    }),
    probeLogServer: async () => ({ kind: 'accepted', status: 200 })
  }
  let hookSwapped = false
  const deps: QuickstartDeps = {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    initDeps,
    doctorDeps,
    confirm: async (q, defaultYes) => {
      questions.push(q)
      // `runInit` (already run by the time quickstart's OWN confirm is first
      // called) installs the REAL hook — a real `npx --yes @attalabs/vinaya@…`
      // invocation. `commitInstall()` runs before the demo-break prompt and
      // triggers that same hook on its own `git commit`, so the swap must
      // happen on quickstart's first confirm call (right after `runInit`
      // returns), not gated on the demo-break question text — that gate
      // fired too late, after `commitInstall()` had already hit the real
      // hook and failed in this network-free sandbox.
      if (!hookSwapped) {
        makeHookLocal(root)
        hookSwapped = true
      }
      const raw = next()
      if (raw === '') return defaultYes
      return raw.toLowerCase().startsWith('y')
    },
    ask: async (q) => {
      questions.push(q)
      return next()
    },
    closeStdin: () => {
      closeStdinCalls++
    }
  }
  return { deps, questions, closeStdinCalls: () => closeStdinCalls }
}

let root: string
let restoreFixtureEnv: (() => void) | undefined

// Every fixture below runs git — in-process and in spawned children — against
// its OWN temporary repository, and runs this CLI's own generated hooks inside
// it, so neither an ambient `GIT_DIR`/`GIT_WORK_TREE` from a caller that is
// itself inside a repository nor an ambient `PR_BODY` from a caller grading a
// pull request may reach it. See `./fixture-env.ts`.
beforeAll(() => {
  restoreFixtureEnv = stripAmbientFixtureEnv()
})

afterAll(() => {
  restoreFixtureEnv?.()
})

beforeEach(() => {
  root = initFixture()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('vinaya quickstart', () => {
  it(
    'accept-everything: installs, binds a doc-owner, registers a project, commits, proves the install, and gracefully reports a failed push (no remote)',
    async () => {
      const { deps, closeStdinCalls } = makeDeps(root, [
        '', // press-enter pause before the diff
        'y', // vinaya init's own confirm
        'y', // bind a doc-owner pair?
        'apps/foo/src/**', // glob
        'apps/foo/specs/foo.md', // pointer
        'n', // bind another? — declined
        'y', // register project?
        'demo', // project name
        '', // project path — empty, default '.'
        'n', // register another? — declined
        'y', // run demo break?
        'y' // push?
      ])

      let rc = -1
      const out = await captureStdout(async () => {
        rc = await runQuickstart([], deps)
      })
      expect(rc, out).toBe(0)

      // init actually installed (hooks + config), not just diffed.
      expect(existsSync(join(root, 'vinaya.config.json'))).toBe(true)
      expect(existsSync(join(root, '.git/hooks/pre-commit'))).toBe(true)

      // doc-owners binding threaded through to the Part 1 writer.
      const docOwners = readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')
      expect(docOwners).toContain('apps/foo/src/**  apps/foo/specs/foo.md')

      // project registration threaded through to `runInitProduct`/`registry-write.ts`.
      const registry = readFileSync(join(root, PROJECTS_REGISTRY_PATH), 'utf-8')
      expect(registry).toContain('| demo | `.` |')

      // a real commit landed.
      const log = git(root, ['log', '--oneline'])
      expect(log.split('\n').length, out).toBe(2) // initial commit + install commit
      expect(git(root, ['log', '-1', '--format=%s'])).toBe('Chore: install Vinaya')
      expect(git(root, ['status', '--porcelain'])).toBe('')

      // demo break actually ran (real refusal, real fix, real cleanup).
      expect(out).toContain('✗ Commit refused')
      expect(out).toContain('✓ Commit passed — the fix worked.')
      expect(git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/vinaya/demo-break-*'])).toBe('')

      // the working tree is previewed before the commit lands (review finding, PR
      // #838) — status is captured BEFORE `git add -A` runs, so new files are
      // still untracked (`??`), not staged (`A`).
      expect(out).toContain('Working tree before commit')
      expect(out).toContain('?? vinaya.config.json')

      // doctor ran.
      expect(out).toContain('vinaya doctor')

      // push was attempted and failed gracefully (fixture has no remote) — the
      // command still completes successfully rather than crashing.
      expect(out).toContain('git push failed')

      // next-step hints omit demo break/push since both ran, but the command
      // still finishes cleanly.
      expect(out).toContain('Next steps:')

      expect(closeStdinCalls()).toBe(1)
    },
    HOOK_TEST_BOUND_MS
  )

  it('decline-everything: nothing installed, no commit, no stray artifacts — closeStdin still called exactly once', async () => {
    const { deps, closeStdinCalls } = makeDeps(root, [
      '', // press-enter pause before the diff
      'n', // vinaya init's own confirm — declined
      'n', // bind a doc-owner pair? — declined, no sub-prompts follow
      'n', // register project? — declined, no sub-prompts follow
      'n', // run demo break? — declined
      'n' // push? — declined
    ])

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runQuickstart([], deps)
    })
    expect(rc, out).toBe(0)

    // nothing vinaya-owned was written.
    expect(existsSync(join(root, 'vinaya.config.json'))).toBe(false)
    expect(existsSync(join(root, '.vinaya'))).toBe(false)
    expect(existsSync(join(root, PROJECTS_REGISTRY_PATH))).toBe(false)

    // the working tree preview still fires even when there's nothing to show.
    expect(out).toContain('Working tree before commit')
    expect(out).toContain('(clean)')

    // the commit step is NOT gated by a prompt — it always runs — but since
    // nothing changed, it must no-op rather than create an empty commit.
    expect(out).toContain('Nothing to commit')
    const log = git(root, ['log', '--oneline'])
    expect(log.split('\n').length).toBe(1) // only the original fixture commit
    expect(git(root, ['status', '--porcelain'])).toBe('')

    // demo break never ran — no branch, no artifact, and the skip surfaces
    // in the next-step hints.
    expect(out).not.toContain('✗ Commit refused')
    expect(git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/vinaya/demo-break-*'])).toBe('')

    // push never ran, and its own hint survives.
    expect(out).not.toContain('git push failed')
    expect(out).toContain('  git push')

    expect(closeStdinCalls()).toBe(1)
  })

  it(
    'declining just the doc-owner prompt skips only that step, keeping project registration',
    async () => {
      const { deps } = makeDeps(root, [
        '', // press-enter pause before the diff
        'y', // init
        'n', // bind doc-owner — declined
        'y', // register project
        'demo',
        '.',
        'n', // register another? — declined
        'n', // demo break — declined, keep the test fast
        'n' // push — declined
      ])

      let rc = -1
      await captureStdout(async () => {
        rc = await runQuickstart([], deps)
      })
      expect(rc).toBe(0)

      const docOwners = readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')
      expect(docOwners).not.toContain('apps/foo/src/**')
      expect(existsSync(join(root, PROJECTS_REGISTRY_PATH))).toBe(true)
    },
    HOOK_TEST_BOUND_MS
  )

  it(
    'declining just the project-registration prompt skips only that step, keeping the doc-owner binding',
    async () => {
      const { deps } = makeDeps(root, [
        '', // press-enter pause before the diff
        'y', // init
        'y', // bind doc-owner
        'apps/bar/src/**',
        'apps/bar/specs/bar.md',
        'n', // bind another? — declined
        'n', // register project — declined
        'n', // demo break — declined
        'n' // push — declined
      ])

      let rc = -1
      await captureStdout(async () => {
        rc = await runQuickstart([], deps)
      })
      expect(rc).toBe(0)

      const docOwners = readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')
      expect(docOwners).toContain('apps/bar/src/**  apps/bar/specs/bar.md')
      expect(existsSync(join(root, PROJECTS_REGISTRY_PATH))).toBe(false)
    },
    HOOK_TEST_BOUND_MS
  )

  it(
    'rejects a project name or path containing whitespace/pipe/newline, offers a retry, and skips cleanly on decline (review finding, PR #838)',
    async () => {
      // console.error goes to stderr, which captureStdout does not capture —
      // absence of the registry file is the observable proof the guard fired
      // and runInitProduct was never called, matching this file's own style
      // for the other declined-step tests.
      const { deps: depsBadName } = makeDeps(root, [
        '', // press-enter pause before the diff
        'y', // init
        'n', // bind doc-owner — declined
        'y', // register project
        'bad name', // whitespace in name — invalid
        '.',
        'n', // "Try again?" — declined
        'n', // demo break — declined
        'n' // push — declined
      ])
      let rc = -1
      await captureStdout(async () => {
        rc = await runQuickstart([], depsBadName)
      })
      expect(rc).toBe(0)
      expect(existsSync(join(root, PROJECTS_REGISTRY_PATH))).toBe(false)

      const root2 = initFixture() // separate fixture for the second sub-case
      try {
        const { deps: depsBadPath } = makeDeps(root2, [
          '', // press-enter pause before the diff
          'y', // init
          'n', // bind doc-owner — declined
          'y', // register project
          'demo',
          'apps/foo|bar', // pipe in path — invalid
          'n', // "Try again?" — declined
          'n', // demo break — declined
          'n' // push — declined
        ])
        let rc2 = -1
        await captureStdout(async () => {
          rc2 = await runQuickstart([], depsBadPath)
        })
        expect(rc2).toBe(0)
        expect(existsSync(join(root2, PROJECTS_REGISTRY_PATH))).toBe(false)
      } finally {
        rmSync(root2, { recursive: true, force: true })
      }
    },
    HOOK_TEST_BOUND_MS
  )

  it(
    'retries the doc-owner bind after a bad pointer and succeeds on the second attempt',
    async () => {
      const { deps } = makeDeps(root, [
        '', // press-enter pause before the diff
        'y', // init
        'y', // bind doc-owner
        'apps/foo/src/**', // glob (valid)
        'does-not-exist.md', // pointer — no such file, first attempt fails
        'y', // "Try again?" — accepted
        'apps/foo/src/**', // glob, retried
        'apps/foo/specs/foo.md', // pointer — a real file this time
        'n', // bind another? — declined
        'n', // register project — declined
        'n', // demo break — declined
        'n' // push — declined
      ])

      let rc = -1
      const out = await captureStdout(async () => {
        rc = await runQuickstart([], deps)
      })
      expect(rc, out).toBe(0)

      const docOwners = readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')
      expect(docOwners).toContain('apps/foo/src/**  apps/foo/specs/foo.md')
    },
    HOOK_TEST_BOUND_MS
  )

  it(
    'binds two doc-owner pairs and registers two projects in one run (review finding, live: was one-shot only)',
    async () => {
      const { deps } = makeDeps(root, [
        '', // press-enter pause before the diff
        'y', // init
        'y', // bind doc-owner
        'apps/foo/src/**',
        'apps/foo/specs/foo.md',
        'y', // bind another? — accepted
        'apps/bar/src/**',
        'apps/bar/specs/bar.md',
        'n', // bind another? — declined
        'y', // register project
        'foo',
        'apps/foo',
        'y', // register another? — accepted
        'bar',
        'apps/bar',
        'n', // register another? — declined
        'n', // demo break — declined, keep the test fast
        'n' // push — declined
      ])

      let rc = -1
      const out = await captureStdout(async () => {
        rc = await runQuickstart([], deps)
      })
      expect(rc, out).toBe(0)

      const docOwners = readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')
      expect(docOwners).toContain('apps/foo/src/**  apps/foo/specs/foo.md')
      expect(docOwners).toContain('apps/bar/src/**  apps/bar/specs/bar.md')

      const registry = readFileSync(join(root, PROJECTS_REGISTRY_PATH), 'utf-8')
      expect(registry).toContain('| foo |')
      expect(registry).toContain('| bar |')
    },
    HOOK_TEST_BOUND_MS
  )

  it('closeStdin() is called exactly once when `vinaya init` itself fails', async () => {
    // One answer now: the press-enter pause fires before quickstart even
    // calls runInit, so it's no longer prompt-free — the failure it forces
    // still happens with no FURTHER prompt.
    const { deps, closeStdinCalls } = makeDeps(root, [''])
    deps.initDeps.detectRepo = async () => null // forces runInit to fail fast with rc=1

    let rc = -1
    await captureStdout(async () => {
      rc = await runQuickstart([], deps)
    })
    expect(rc).toBe(1)
    expect(closeStdinCalls()).toBe(1)
  })

  it('closeStdin() is called even when a step throws mid-flow', async () => {
    const { deps, closeStdinCalls } = makeDeps(root, ['', 'y', 'y', 'apps/foo/src/**'])
    // the pointer prompt throws instead of answering — simulates an
    // unexpected failure partway through the flow.
    const realAsk = deps.ask
    deps.ask = async (q: string) => {
      if (q.startsWith('Doc pointer')) throw new Error('boom')
      return realAsk(q)
    }

    let threw = false
    await captureStdout(async () => {
      try {
        await runQuickstart([], deps)
      } catch {
        threw = true
      }
    })
    expect(threw).toBe(true)
    expect(closeStdinCalls()).toBe(1)
  })

  it('returns 1 and never opens a prompt when not run inside a git repository', async () => {
    const { deps, closeStdinCalls, questions } = makeDeps(root, [])
    deps.detectRepo = async () => null

    let rc = -1
    await captureStdout(async () => {
      rc = await runQuickstart([], deps)
    })
    expect(rc).toBe(1)
    expect(questions).toEqual([])
    expect(closeStdinCalls()).toBe(0)
  })
})

describe('vinaya quickstart --yes / --dry-run passthrough (Issue #53)', () => {
  it(
    '--yes completes the full flow with no prompt EVER opened — install, demo break, push all run on their documented defaults',
    async () => {
      const { deps, questions, closeStdinCalls } = makeDeps(root, [])
      // Under `--yes`, quickstart never calls `deps.confirm`/`deps.ask` (proven
      // below via `questions`), so the swap this file's other tests hang off
      // quickstart's own first `confirm` call never fires. `applyInstall`
      // (lib/ops.ts) writes every file — including the hook — in Pass 1, then
      // makes its network-bound label calls in Pass 2, so hooking the swap onto
      // the label gateway's `exists()` (called once per label, all in Pass 2)
      // still lands it before the FIRST post-install `git commit`.
      let hookSwapped = false
      const realLabelGateway = deps.initDeps.labelGateway
      deps.initDeps.labelGateway = (repoRoot: string) => {
        const real = realLabelGateway(repoRoot)
        return {
          async exists(name: string) {
            if (!hookSwapped) {
              makeHookLocal(repoRoot)
              hookSwapped = true
            }
            return real.exists(name)
          },
          async create(name: string, color: string, description: string) {
            return real.create(name, color, description)
          }
        }
      }

      let rc = -1
      const out = await captureStdout(async () => {
        rc = await runQuickstart(['--yes'], deps)
      })
      expect(rc, out).toBe(0)

      // the whole point: zero questions asked, human or otherwise.
      expect(questions).toEqual([])

      // init actually installed — `--yes` reached `runInit`, which is the bug
      // this task fixes (previously `runInit([], ...)` always got empty args).
      expect(existsSync(join(root, 'vinaya.config.json'))).toBe(true)
      expect(existsSync(join(root, '.git/hooks/pre-commit'))).toBe(true)

      // bind/register both default to declined — no sub-prompts, no project
      // registration written.
      expect(existsSync(join(root, PROJECTS_REGISTRY_PATH))).toBe(false)

      // the install landed as a real commit.
      const log = git(root, ['log', '--oneline'])
      expect(log.split('\n').length, out).toBe(2)
      expect(git(root, ['log', '-1', '--format=%s'])).toBe('Chore: install Vinaya')

      // demo break defaults to true and ran for real against the swapped hook.
      expect(out).toContain('✗ Commit refused')
      expect(out).toContain('✓ Commit passed — the fix worked.')

      // push defaults to true and was attempted (fails gracefully — no remote).
      expect(out).toContain('git push failed')

      expect(closeStdinCalls()).toBe(1)
    },
    HOOK_TEST_BOUND_MS
  )

  it('--dry-run previews the install and stops — no commit, no further steps, only the press-enter pause is asked', async () => {
    const { deps, questions } = makeDeps(root, [''])

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runQuickstart(['--dry-run'], deps)
    })
    expect(rc, out).toBe(0)
    expect(questions).toEqual(['Press Enter to see the diff and continue: '])

    expect(out).toContain('--dry-run: nothing was written.')
    expect(out).toContain('stopping here')
    expect(existsSync(join(root, 'vinaya.config.json'))).toBe(false)

    const log = git(root, ['log', '--oneline'])
    expect(log.split('\n').length).toBe(1) // only the fixture's own initial commit
  })

  it('--yes --dry-run previews with no prompt opened at all', async () => {
    const { deps, questions } = makeDeps(root, [])

    let rc = -1
    await captureStdout(async () => {
      rc = await runQuickstart(['--yes', '--dry-run'], deps)
    })
    expect(rc).toBe(0)
    expect(questions).toEqual([])
    expect(existsSync(join(root, 'vinaya.config.json'))).toBe(false)
  })
})

describe('vinaya quickstart — default branch', () => {
  it('stops before writing anything when the hooks would refuse the install commit', async () => {
    const bareRoot = join(tmpdir(), `vinaya-quickstart-default-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    execFileSync('git', ['init', '-q', '--bare', bareRoot])
    git(root, ['remote', 'add', 'origin', bareRoot])
    git(root, ['push', '-q', 'origin', 'main'])
    try {
      const { deps } = makeDeps(root, [])
      let rc = -1
      await captureStdout(async () => {
        rc = await runQuickstart(['--yes'], deps)
      })
      expect(rc).toBe(1)
      expect(git(root, ['status', '--porcelain'])).toBe('')
    } finally {
      rmSync(bareRoot, { recursive: true, force: true })
    }
  })
})

describe('vinaya quickstart — push status honesty (Issue #53)', () => {
  it(
    'reports "Nothing to push" — never "✓ Pushed." — on a second run with nothing new to send',
    async () => {
      const bareRoot = join(tmpdir(), `vinaya-quickstart-bare-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      execFileSync('git', ['init', '-q', '--bare', bareRoot])
      git(root, ['remote', 'add', 'origin', bareRoot])

      try {
        const first = makeDeps(root, [
          '', // press-enter
          'y', // init
          'n', // bind doc-owner — declined
          'n', // register project — declined
          'n', // demo break — declined, keep this run fast/offline
          'y' // push
        ])
        let rc1 = -1
        const out1 = await captureStdout(async () => {
          rc1 = await runQuickstart([], first.deps)
        })
        expect(rc1, out1).toBe(0)
        expect(out1).toContain('✓ Pushed.')

        // second run: install is already current, nothing new is committed,
        // and the branch already matches its upstream from the first push.
        const second = makeDeps(root, ['', 'y', 'n', 'n', 'n', 'y'])
        let rc2 = -1
        const out2 = await captureStdout(async () => {
          rc2 = await runQuickstart([], second.deps)
        })
        expect(rc2, out2).toBe(0)
        expect(out2).toContain('Nothing to commit')
        expect(out2).toContain('Nothing to push — already up to date with the remote.')
        expect(out2).not.toContain('✓ Pushed.')
      } finally {
        rmSync(bareRoot, { recursive: true, force: true })
      }
    },
    HOOK_TEST_BOUND_MS
  )
})
