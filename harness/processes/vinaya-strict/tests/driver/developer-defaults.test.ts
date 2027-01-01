import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { defaultControlStoreDeps } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { createBroker } from '@harness/kernel/tools/host/broker'
import { stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { vinayaBrokerPolicies } from '@harness/workflow/integration/policies/vinaya-policies'
import {
  boundedPushOutput,
  defaultOpenTaskPullRequest,
  type PullRequestOpenIo,
  defaultBuildVendoredCliIfMissing,
  defaultCommitWorktree,
  pullRequestAddressFromCreateOutput,
  pullRequestAddressOfOutcome,
  pushHookRefusalIsOutage,
  readPushHookStop
} from '@harness/workflow/loops/dev-review/driver/developer-defaults.js'
import { installVinayaCheckRegistry, coreCheckRegistry } from '../../checks/registry'
installVinayaCheckRegistry()
import {
  createGeneratedOutputControl,
  openMergeFilesInConflict
} from '../../loops/dev-review/actions/live-developer-context.js'
import {
  defaultGitWorktreeChangedPaths,
  defaultGitWorktreeDiffText,
  ensureDefaultTipObject,
  defaultMergeDefaultTip,
  defaultRebaseOntoDefaultTip,
  uncommittedPaths
} from '../../loops/dev-review/driver/git-defaults.js'
import { readUnpushedWorkDetail } from '../../loops/dev-review/driver/unpushed-work.js'
import { worktreeHasUncommittedAsync } from '../../loops/dev-review/run-control/task-sweep.js'
import { runReadyGateLive } from '../../loops/dev-review/v2/flow-v2-live.js'
import { CORPUS_REL } from '../../integration/conformance/unit/refresh-loop-baseline'
import { FIXTURE_LOOP_FILE, makeGeneratedOutputRepo } from '../../tools/task-contract/generated-output-fixture'
import {
  askToLookInside,
  DUMMY_ENV_KEY,
  DUMMY_ENV_VALUE,
  fixtureGit,
  INNER_FORMS,
  type InnerForm,
  type InnerRepository,
  innerRepository
} from '../inner-repository-fixture'

const address = 'https://github.com/atta-labs/vinaya/pull/12'

describe('pullRequestAddressFromCreateOutput', () => {
  test('returns the last line when it is a pull request address', () => {
    expect(pullRequestAddressFromCreateOutput(`Creating pull request\n\n${address}\n`)).toBe(address)
    expect(pullRequestAddressFromCreateOutput(address)).toBe(address)
  })

  test('returns nothing for empty output, a bare number or a non-https line', () => {
    expect(pullRequestAddressFromCreateOutput('')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('12')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('http://github.com/o/r/pull/12')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput(`${address}\ndone`)).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('https://github.com/o/r')).toBeUndefined()
  })
})

describe('pullRequestAddressOfOutcome', () => {
  test('a posted open yields the address its create output ends in', () => {
    expect(pullRequestAddressOfOutcome({ kind: 'posted', output: `x\n${address}` })).toBe(address)
    expect(pullRequestAddressOfOutcome({ kind: 'posted', output: '12' })).toBeUndefined()
  })

  test('a confirmed (reconciled) open yields none', () => {
    expect(pullRequestAddressOfOutcome({ kind: 'confirmed' })).toBeUndefined()
  })
})

describe('boundedPushOutput findings', () => {
  const hook = [
    '✓ coherence: pass (3ms)',
    '✗ alpha: fail (12ms)',
    '    error: plain words with no marker at /Users/someone/x.ts',
    '    warning: second finding token=abc123',
    `    error: ${'z'.repeat(400)}`,
    '✓ beta: pass (1ms)',
    '(fail) suite > a test',
    'error: expect(received).toEqual(expected)'
  ].join('\n')

  test('keeps a failing check findings beside it in order, before other details, bounded and redacted', () => {
    const lines = boundedPushOutput(hook, 'failing').split('\n')
    expect(lines.slice(0, 3)).toEqual([
      '✗ alpha: fail (12ms)',
      '    error: plain words with no marker at ~/x.ts',
      '    warning: second finding <redacted>'
    ])
    expect(lines[3]?.length).toBeLessThanOrEqual(4 + 301)
    expect(lines[4]).toBe('(fail) suite > a test')
    expect(lines[5]).toBe('error: expect(received).toEqual(expected)')
    expect(lines.length).toBeLessThanOrEqual(40)
  })
})

describe("the controller's commit and build run with a short environment", () => {
  const CREDENTIALS = ['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'VINAYA_LOG_TOKEN']
  const INLINE_OFF = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' }

  function withParentEnv(added: Record<string, string>, run: () => void): void {
    const saved = { ...process.env }
    for (const key of Object.keys(process.env)) if (key.startsWith('GIT_CONFIG_')) delete process.env[key]
    Object.assign(process.env, added)
    try {
      run()
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
      Object.assign(process.env, saved)
    }
  }

  for (const [name, inline, javaHome] of [
    ['turned off in the parent GIT_CONFIG_ variables', INLINE_OFF, '/invented/jdk 21'],
    ['with no GIT_CONFIG_ variable set', {}, '/invented/jdk 21'],
    ['turned off in the parent GIT_CONFIG_ variables', INLINE_OFF, undefined],
    ['with no GIT_CONFIG_ variable set', {}, undefined]
  ] as const) {
    const java = javaHome === undefined ? 'no JAVA_HOME' : 'the JAVA_HOME'
    test(`short environment: no credential and ${java} of the process reach the hook or the build, fsmonitor ${name}`, () => {
      const root = mkdtempSync(join(tmpdir(), 'commit-env-'))
      const worktree = join(root, 'repo')
      const out = (file: string) => join(root, file)
      const script = (path: string, body: string) => {
        writeFileSync(path, `#!/bin/sh\n${body}\n`)
        chmodSync(path, 0o755)
      }
      try {
        mkdirSync(join(worktree, 'apps', 'cli'), { recursive: true })
        mkdirSync(join(worktree, 'hooks'))
        const git = (...args: string[]) =>
          execFileSync('git', ['-C', worktree, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        git('init', '-q')
        writeFileSync(join(worktree, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }))
        writeFileSync(
          join(worktree, 'apps', 'cli', 'package.json'),
          JSON.stringify({
            name: '@attalabs/vinaya',
            bin: './dist/index.js',
            scripts: { build: `env > '${out('build-env')}'` }
          })
        )
        script(join(worktree, 'hooks', 'pre-commit'), `env > '${out('hook-env')}'\ngit status >/dev/null`)
        script(out('fsmonitor'), `echo started >> '${out('fsmonitor-started')}'`)
        git('config', 'user.name', 'Configured Name')
        git('config', 'user.email', 'configured@example.invalid')
        git('config', 'commit.gpgsign', 'false')
        git('config', 'core.hooksPath', 'hooks')
        git('config', 'core.fsmonitor', out('fsmonitor'))
        const credentials = Object.fromEntries(CREDENTIALS.map((key) => [key, 'invented-value']))
        const parent = { ...credentials, ...inline, VINAYA_TASK: '8' }
        withParentEnv(javaHome === undefined ? parent : { ...parent, JAVA_HOME: javaHome }, () => {
          // A host may have a JAVA_HOME of its own: the case without one removes it, and the helper puts it back.
          if (javaHome === undefined) delete process.env.JAVA_HOME
          defaultBuildVendoredCliIfMissing(worktree)
          expect(defaultCommitWorktree(worktree, 'Chore: a commit').ok).toBe(true)
        })
        for (const file of ['hook-env', 'build-env']) {
          const names = readFileSync(out(file), 'utf8')
            .split('\n')
            .map((line) => line.split('=')[0])
          for (const key of CREDENTIALS) expect(names).not.toContain(key)
          expect(names).toContain('PATH')
          expect(names).toContain('VINAYA_TASK')
          const seen = readFileSync(out(file), 'utf8')
            .split('\n')
            .filter((line) => line.startsWith('JAVA_HOME='))
          expect(seen).toEqual(javaHome === undefined ? [] : [`JAVA_HOME=${javaHome}`])
        }
        expect(existsSync(out('fsmonitor-started'))).toBe(false)
        expect(git('-c', 'core.fsmonitor=false', 'log', '-1', '--format=%an <%ae>').trim()).toBe(
          'Configured Name <configured@example.invalid>'
        )
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  }
})

describe('what a failed build before the publication commit tells the Developer', () => {
  const OPENING = 'vendored CLI build failed before publication commit:'

  /** Runs the real build step over a small workspace and returns the message it throws. */
  function refusalOf(scripts: Record<string, string>, buildScript = '', path?: string): string {
    const worktree = mkdtempSync(join(tmpdir(), 'failed-build-'))
    const saved = process.env.PATH
    try {
      mkdirSync(join(worktree, 'apps', 'cli'), { recursive: true })
      writeFileSync(join(worktree, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }))
      writeFileSync(
        join(worktree, 'apps', 'cli', 'package.json'),
        JSON.stringify({ name: '@attalabs/vinaya', bin: './dist/index.js', scripts })
      )
      writeFileSync(join(worktree, 'apps', 'cli', 'build.sh'), buildScript)
      if (path !== undefined) process.env.PATH = path
      try {
        defaultBuildVendoredCliIfMissing(worktree)
      } catch (err) {
        return (err as Error).message
      }
      throw new Error('the build step did not refuse')
    } finally {
      process.env.PATH = saved
      rmSync(worktree, { recursive: true, force: true })
    }
  }

  /** Numbered lines, the odd ones on standard output and the even ones on standard error. */
  const alternating = (line: (n: number) => string, between: (n: number) => string = () => ':') =>
    [
      ...Array.from({ length: 14 }, (_, i) => {
        const n = i + 1
        return `${between(n)}\necho '${line(n)}'${n % 2 === 0 ? ' >&2' : ''}`
      }),
      'exit 1'
    ].join('\n')

  test('the error line alone, past the echoed command and the progress lines', () => {
    const missingExport = 'error: No matching export in "src/a.ts" for import "gone"'
    const message = refusalOf(
      { build: 'bun run bundle', bundle: 'sh build.sh' },
      `echo 'bundling 1/3'\necho 'checked src/error.ts: 0 errors'\necho '${missingExport}' >&2\nexit 1`
    )
    expect(message).toBe(`${OPENING}\n${missingExport}`)
  })

  test('the first ten error lines of both outputs, in the order printed', () => {
    const line = (n: number) => `src/a.ts(${n},1): error TS2305: number ${n}`
    const message = refusalOf(
      { build: 'sh build.sh' },
      alternating(line, (n) => `echo 'progress ${n}'`)
    )
    expect(message).toBe([OPENING, ...Array.from({ length: 10 }, (_, i) => line(i + 1))].join('\n'))
  })

  test('the last ten lines that are not empty when no line reports an error', () => {
    const line = (n: number) => (n === 9 ? `step ${n}: 0 errors` : `step ${n}`)
    const message = refusalOf(
      { build: 'sh build.sh' },
      alternating(line, (n) => (n === 12 ? 'echo' : ':'))
    )
    expect(message).toBe([OPENING, ...Array.from({ length: 10 }, (_, i) => line(i + 5))].join('\n'))
  })

  test('a very long line is cut', () => {
    const message = refusalOf({ build: 'sh build.sh' }, `echo 'error: ${'x'.repeat(5000)}'\nexit 1`)
    expect(message.length).toBe(OPENING.length + 1 + 300)
  })

  test('the exit status of a build that fails silently', () => {
    expect(refusalOf({ build: 'exit 3' })).toBe(`${OPENING} exit 3`)
  })

  test('the start error of a build that cannot be started', () => {
    const message = refusalOf({ build: 'exit 3' }, '', '/nonexistent')
    expect(message).toStartWith(`${OPENING} `)
    expect(message).toContain('Executable not found')
  })
})

type Hostile = { root: string; inner: InnerRepository; base: string; tip: string }

/** A task branch and a default branch that moved, both recording an inner repository that names a program. */
async function inHostileWorktree(form: InnerForm, run: (hostile: Hostile) => unknown): Promise<void> {
  const hold = mkdtempSync(join(tmpdir(), 'hostile-worktree-'))
  const root = join(hold, 'repo')
  const saved = process.env[DUMMY_ENV_KEY]
  try {
    mkdirSync(root)
    fixtureGit(root, 'init', '-q', '-b', 'main')
    fixtureGit(root, 'config', 'user.name', 'Configured Name')
    fixtureGit(root, 'config', 'user.email', 'configured@example.invalid')
    const inner = innerRepository(join(root, 'sub'), join(hold, 'held'), { form })
    askToLookInside(root, 'sub')
    writeFileSync(join(root, 'a.txt'), 'a\n')
    fixtureGit(root, 'add', '.gitmodules', 'a.txt', 'sub')
    fixtureGit(root, 'commit', '-q', '-m', 'base')
    const base = fixtureGit(root, 'rev-parse', 'HEAD')
    writeFileSync(join(root, 'main.txt'), 'main\n')
    fixtureGit(root, 'add', 'main.txt')
    fixtureGit(root, 'commit', '-q', '-m', 'main moves')
    const tip = fixtureGit(root, 'rev-parse', 'HEAD')
    fixtureGit(root, 'checkout', '-q', '-b', 'task/t/1', base)
    writeFileSync(join(root, 'task.txt'), 'task\n')
    fixtureGit(root, 'add', 'task.txt')
    fixtureGit(root, 'commit', '-q', '-m', 'task')
    inner.arm()
    process.env[DUMMY_ENV_KEY] = DUMMY_ENV_VALUE
    await run({ root, inner, base, tip })
  } finally {
    if (saved === undefined) delete process.env[DUMMY_ENV_KEY]
    else process.env[DUMMY_ENV_KEY] = saved
    rmSync(hold, { recursive: true, force: true })
  }
}

describe.each(INNER_FORMS)('a read of a hostile worktree (inner .git %s)', (form) => {
  const quiet = (name: string, run: (hostile: Hostile) => unknown) =>
    test(`${name} starts no program of the inner repository`, async () => {
      await inHostileWorktree(form, async (hostile) => {
        await run(hostile)
        expect(hostile.inner.starts()).toEqual([])
      })
    })

  test('a plain git status does start it, and it sees the environment', async () => {
    await inHostileWorktree(form, ({ root, inner }) => {
      fixtureGit(root, 'status', '--porcelain')
      expect(inner.starts()[0]).toStartWith(`${DUMMY_ENV_VALUE}|`)
    })
  })

  quiet('the list of changed paths', ({ root, base }) => {
    expect(defaultGitWorktreeChangedPaths(root, base)).toEqual(['task.txt'])
  })

  quiet('the list of uncommitted paths', ({ root }) => {
    writeFileSync(join(root, 'a.txt'), 'edited\n')
    expect(uncommittedPaths(root)).toEqual(['a.txt'])
  })

  quiet('the list of unmerged paths', ({ root, inner }) => {
    writeFileSync(join(root, 'main.txt'), 'other\n')
    fixtureGit(root, 'add', 'main.txt')
    fixtureGit(root, 'commit', '-q', '-m', 'conflicting')
    expect(() => fixtureGit(root, 'merge', '--no-edit', 'main')).toThrow()
    inner.forget()
    expect(openMergeFilesInConflict(root)).toEqual(['main.txt'])
    expect(defaultMergeDefaultTip(root, 'main', null)).toMatchObject({ ok: false, conflictFiles: ['main.txt'] })
  })

  quiet('a merge and a rebase that stop and are undone', ({ root, inner, tip }) => {
    writeFileSync(join(root, 'main.txt'), 'other\n')
    fixtureGit(root, 'add', 'main.txt')
    fixtureGit(root, 'commit', '-q', '-m', 'conflicting')
    inner.forget()
    expect(defaultMergeDefaultTip(root, tip, null)).toMatchObject({ ok: false, conflictFiles: ['main.txt'] })
    expect(defaultRebaseOntoDefaultTip(root, tip, null)).toMatchObject({ ok: false, conflictFiles: ['main.txt'] })
  })

  quiet('the fetch of a default branch tip that is not there yet', ({ root, inner }) => {
    const remote = join(root, '..', 'remote')
    fixtureGit(root, 'clone', '-q', '--branch', 'main', root, remote)
    writeFileSync(join(remote, 'later.txt'), 'later\n')
    fixtureGit(remote, 'add', 'later.txt')
    fixtureGit(remote, 'commit', '-q', '-m', 'later')
    const later = fixtureGit(remote, 'rev-parse', 'HEAD')
    writeFileSync(
      join(root, '.gitmodules'),
      '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tfetchRecurseSubmodules = true\n'
    )
    inner.armFetch()
    inner.forget()
    expect(ensureDefaultTipObject(root, later, remote)).toBe(true)
    expect(inner.starts()).toEqual([])
    // A plain fetch in the same worktree does go inside and start it.
    try {
      fixtureGit(root, 'fetch', '-q', remote, 'refs/heads/main')
    } catch {}
    expect(inner.starts().length).toBeGreaterThan(0)
    inner.forget()
  })

  quiet('a rebase that stops at a commit naming the repository otherwise, undone', ({ root, inner, tip }) => {
    const usual = readFileSync(join(root, '.gitmodules'), 'utf8')
    writeFileSync(join(root, '.gitmodules'), usual.replace('[submodule "sub"]', '[submodule "other"]'))
    writeFileSync(join(root, 'main.txt'), 'other\n')
    fixtureGit(root, 'add', '.gitmodules', 'main.txt')
    fixtureGit(root, 'commit', '-q', '-m', 'renamed')
    writeFileSync(join(root, '.gitmodules'), usual)
    fixtureGit(root, 'add', '.gitmodules')
    fixtureGit(root, 'commit', '-q', '-m', 'named back')
    inner.forget()
    expect(defaultRebaseOntoDefaultTip(root, tip, null)).toMatchObject({ ok: false, conflictFiles: ['main.txt'] })
  })

  quiet('a merge and a rebase under a submodule name that is not UTF-8, both refused', ({ root, inner, tip }) => {
    writeFileSync(
      join(root, '.gitmodules'),
      Buffer.from('[submodule "\xff"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n', 'latin1')
    )
    fixtureGit(root, 'add', '.gitmodules')
    fixtureGit(root, 'commit', '-q', '-m', 'renamed')
    const head = fixtureGit(root, 'rev-parse', 'HEAD')
    inner.forget()
    const refused = { ok: false, reason: expect.stringContaining('not valid UTF-8') }
    expect(defaultMergeDefaultTip(root, tip, null)).toMatchObject(refused)
    expect(defaultRebaseOntoDefaultTip(root, tip, null)).toMatchObject(refused)
    expect(fixtureGit(root, 'rev-parse', 'HEAD')).toBe(head)
  })

  quiet('the diff text', ({ root, base }) => {
    expect(defaultGitWorktreeDiffText(root, base)).toContain('+task')
  })

  quiet('the unpushed work', ({ root }) => {
    writeFileSync(join(root, 'a.txt'), 'edited\n')
    expect(readUnpushedWorkDetail(root).dirtyFiles).toEqual(['a.txt'])
  })

  quiet('the update from the default branch by merge', ({ root, tip }) => {
    expect(defaultMergeDefaultTip(root, tip, null)).toMatchObject({ ok: true, merged: true })
  })

  quiet('the update from the default branch by rebase', ({ root, tip }) => {
    expect(defaultRebaseOntoDefaultTip(root, tip, null)).toMatchObject({ ok: true })
  })

  quiet("the drift check before a round's tests", async ({ root }) => {
    const result = await runReadyGateLive({
      worktreePath: root,
      branch: 'task/t/1',
      head: '0'.repeat(40),
      remoteHead: null
    })
    expect(result.output).toContain('not the approved head')
  })

  quiet('the check before a worktree is swept', async ({ root, inner }) => {
    expect(await worktreeHasUncommittedAsync(root)).toBe(false)
    inner.commit('y')
    inner.forget()
    expect(await worktreeHasUncommittedAsync(root)).toBe(true)
  })

  test('the check of generated files starts no program of the inner repository', () => {
    const hold = mkdtempSync(join(tmpdir(), 'hostile-generated-'))
    const repo = makeGeneratedOutputRepo({ 'loop-scenario-baseline': [CORPUS_REL] })
    try {
      const inner = innerRepository(join(repo.root, 'sub'), join(hold, 'held'), { form })
      askToLookInside(repo.root, 'sub')
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 2\n')
      repo.commit('Feat(engine): change the loop', FIXTURE_LOOP_FILE, '.gitmodules', 'sub')
      inner.arm()
      const control = createGeneratedOutputControl({
        worktree: repo.root,
        runtimeRoot: join(hold, 'runtime'),
        task: 8,
        trustedRefs: () => ['origin/main']
      })
      const made = control.produce(repo.git('rev-parse', 'HEAD').trim())
      expect(made).toMatchObject({ ok: true })
      expect([...control.verify(repo.git('rev-parse', 'HEAD').trim())]).toEqual([CORPUS_REL])
      // The generated commit is checked before the fixture's own git runs, which may look inside.
      expect(inner.starts().filter((line) => !/user\.name(=|'=')t'/.test(line))).toEqual([])
    } finally {
      repo.cleanup()
      rmSync(hold, { recursive: true, force: true })
    }
  })
})

describe.each(INNER_FORMS)('an inner repository of the default branch (inner .git %s)', (form) => {
  test('its new commit is staged by name, a file changed only inside it is not, and no program starts', async () => {
    await inHostileWorktree(form, ({ root, inner }) => {
      const moved = inner.commit('y')
      writeFileSync(join(inner.dir, 'only-inside'), 'not committed\n')
      writeFileSync(join(root, 'a.txt'), 'edited\n')
      inner.forget()
      expect(defaultCommitWorktree(root, 'Chore: move it').ok).toBe(true)
      expect(inner.starts()).toEqual([])
      expect(defaultGitWorktreeChangedPaths(root, 'HEAD~1').sort()).toEqual(['a.txt', 'sub'])
      expect(fixtureGit(root, 'rev-parse', 'HEAD:sub')).toBe(moved)
    })
  })

  test('a change staged and then taken back commits nothing and starts no program', async () => {
    await inHostileWorktree(form, ({ root, inner }) => {
      writeFileSync(join(root, 'a.txt'), 'edited\n')
      fixtureGit(root, 'add', 'a.txt')
      writeFileSync(join(root, 'a.txt'), 'a\n')
      inner.forget()
      expect(() => defaultCommitWorktree(root, 'Chore: nothing')).toThrow('nothing to commit')
      expect(inner.starts()).toEqual([])
    })
  })
})

describe('the command that opens a draft', () => {
  /** A forge that holds what `gh pr create` opened, and the real effect record over a temporary store. */
  function forge() {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-draft-open-'))
    const commands: string[][] = []
    const open: { number: number; draft: boolean }[] = []
    const searches: string[] = []
    const io: PullRequestOpenIo = {
      runId: () => 'run-draft-open',
      gh: (args) => {
        commands.push(args)
        open.push({ number: 70 + open.length, draft: args.includes('--draft') })
        return `${address}`
      },
      findOpen: () => {
        searches.push('open')
        return open.find((pr) => !pr.draft) ?? null
      },
      findDraft: () => {
        searches.push('draft')
        return open.find((pr) => pr.draft) ?? null
      },
      store: () => defaultControlStoreDeps(() => root),
      broker: () => createBroker({ ...vinayaBrokerPolicies(), launchRecords: { matchesRun: () => true } })
    }
    const input = {
      task: 3339,
      branch: 'task/x/3',
      title: 'The title',
      body: 'The body',
      round: 1,
      agent: 'claude' as const,
      repo: null
    }
    return { commands, open, searches, io, input, dispose: () => rmSync(root, { recursive: true, force: true }) }
  }

  test('the command that opens a draft carries --draft and is confirmed by the search for a draft', () => {
    const f = forge()
    try {
      expect(defaultOpenTaskPullRequest({ ...f.input, draft: true }, f.io)).toEqual({ number: 70, url: address })
      expect(f.commands).toHaveLength(1)
      expect(f.commands[0]?.slice(0, 3)).toEqual(['pr', 'create', '--draft'])
      expect(new Set(f.searches)).toEqual(new Set(['draft']))
    } finally {
      f.dispose()
    }
  })

  test('the command that opens a draft does not make the final opening of the task read as already done', () => {
    const f = forge()
    try {
      defaultOpenTaskPullRequest({ ...f.input, draft: true }, f.io)
      f.open.length = 0
      expect(defaultOpenTaskPullRequest(f.input, f.io)).not.toBeNull()
      expect(f.commands).toHaveLength(2)
      expect(f.commands[1]).not.toContain('--draft')
    } finally {
      f.dispose()
    }
  })
})

describe('boundedPushOutput and source lines a step printed as context', () => {
  const hook = [
    '  > 12 │ const refusal = new Error("ECONNRESET")',
    "    13 │ it('reports the error of a refusal', () => {",
    '14 |   throw new Error("refusal")',
    // Biome's diff: two numbers on a shared line, one on a line it removes or adds.
    '    10 10 │   expect(result).toEqual(refusal)',
    "    11    │ - const·error·=··'refusal'",
    "       11 │ + const·error·=·'refusal'",
    '✗ alpha: fail (12ms)',
    '    error: the plan is not archived',
    '    12 | a finding that quotes a line',
    '(fail) suite > a refusal is an error',
    'error: expect(received).toEqual(expected)'
  ].join('\n')

  test('leaves numbered source lines out and keeps failing test names and a failing check findings', () => {
    expect(boundedPushOutput(hook, 'failing').split('\n')).toEqual([
      '✗ alpha: fail (12ms)',
      '    error: the plan is not archived',
      '    12 | a finding that quotes a line',
      '(fail) suite > a refusal is an error',
      'error: expect(received).toEqual(expected)'
    ])
  })

  test('leaves them out of the end of an output too', () => {
    const output = '  > 12 │ const refusal = 1\n14 |   error\nsomething is wrong'
    expect(boundedPushOutput(output, 'tail')).toBe('something is wrong')
    expect(boundedPushOutput('12 |  x\nnothing named', 'failing')).toBe('nothing named')
  })
})

describe('readPushHookStop reads what stopped the push', () => {
  const stopLine = (part: string) =>
    `vinaya pre-push: the ${part} step stopped this push — its findings are printed above; with none above it did not start, so install the dependencies and try again`

  /** The check command's own output in a throwaway repository holding only these checks, then the hook's stop line. */
  const checksStop = (): string => {
    const repo = mkdtempSync(join(tmpdir(), 'vinaya-hook-stop-repo-'))
    const home = mkdtempSync(join(tmpdir(), 'vinaya-hook-stop-home-'))
    try {
      const script = (file: string, body: string) => {
        writeFileSync(join(repo, file), `#!/bin/sh\n${body}\n`)
        chmodSync(join(repo, file), 0o755)
        return `./${file}`
      }
      const failing = script('fail.sh', 'exit 1')
      const checks = {
        'team/passes': { run: script('pass.sh', 'exit 0'), scope: 'full' },
        'team/skipped': { run: failing, scope: 'full', requiresOpenPr: true },
        'team/slow': { run: script('slow.sh', 'exec sleep 30'), scope: 'full', timeoutMs: 500 },
        'team/broken': { run: failing, scope: 'full' },
        'team/advice': { run: failing, scope: 'full', advisory: true }
      }
      writeFileSync(join(repo, 'vinaya.config.json'), JSON.stringify({ checks }))
      const result = Bun.spawnSync(['bun', join(import.meta.dir, '../../checks/check.ts'), '--all', '--local'], {
        cwd: repo,
        env: {
          ...stripVinayaEnv(),
          HOME: home,
          VINAYA_CHECK_EXCLUDE: coreCheckRegistry()
            .map((spec) => spec.name)
            .join(',')
        },
        timeout: 60_000,
        killSignal: 'SIGKILL'
      })
      return `${result.stdout.toString()}${result.stderr.toString()}${stopLine('checks')}\n`
    } finally {
      rmSync(repo, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  }

  test('the real output of the check command gives the part and the two lists', () => {
    const output = checksStop()
    // Every state the lists must tell apart is in the output that was read.
    for (const mark of ['✓ team/passes', '· team/skipped', '✗ team/slow', '✗ team/broken', '✗ team/advice'])
      expect(output).toContain(mark)
    expect(readPushHookStop(output)).toEqual({ part: 'checks', failed: ['team/broken'], timedOut: ['team/slow'] })
  }, 120_000)

  test('the refusal for a check that ran out of time holds why, and both readers of its line answer as before', () => {
    const output = checksStop()
    const sentence = 'this check gave no answer within 0.5 seconds; this says nothing about the change'
    expect(boundedPushOutput(output, 'failing')).toContain('timeout (')
    expect(boundedPushOutput(output, 'failing')).toContain(`\n    ${sentence}`)
    const without = output.replace(`    ${sentence}\n`, '')
    expect(without).not.toBe(output)
    expect(readPushHookStop(output)).toEqual(readPushHookStop(without))
    expect(pushHookRefusalIsOutage(output)).toBe(pushHookRefusalIsOutage(without))
    expect(pushHookRefusalIsOutage(output)).toBe(false)
  }, 120_000)

  test("the sentence below a stopped check keeps its place when an earlier check's findings fill the bound", () => {
    const hook = [
      '✗ alpha: fail (12ms)',
      ...Array.from({ length: 60 }, (_, i) => `    error: finding ${i}`),
      '✗ slow: timeout (60000ms)',
      '    this check gave no answer within 60 seconds; this says nothing about the change'
    ].join('\n')
    const lines = boundedPushOutput(hook, 'failing').split('\n')
    expect(lines).toHaveLength(40)
    expect(lines.slice(-2)).toEqual([
      '✗ slow: timeout (60000ms)',
      '    this check gave no answer within 60 seconds; this says nothing about the change'
    ])
  })

  for (const part of ['lint', 'typecheck', 'tests', 'test selection']) {
    test(`the ${part} step is named, with no check`, () => {
      const output = `✓ team/passes: pass (3ms)\nsomething is wrong\n${stopLine(part)}`
      expect(readPushHookStop(output)).toEqual({ part, failed: [], timedOut: [] })
    })
  }

  test('the last stop line wins over one a step printed', () => {
    expect(readPushHookStop(`${stopLine('checks')}\nmore\n${stopLine('tests')}`).part).toBe('tests')
  })

  test('an output with neither line gives no part and no check', () => {
    expect(readPushHookStop('our own hook\nrefused')).toEqual({ part: null, failed: [], timedOut: [] })
  })
})
