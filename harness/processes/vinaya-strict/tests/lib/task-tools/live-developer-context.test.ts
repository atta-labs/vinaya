import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { CORPUS_REL } from '@harness/workflow/integration/conformance/unit/refresh-loop-baseline'
import {
  FIXTURE_LOOP_FILE,
  makeGeneratedOutputRepo
} from '@harness/workflow/tools/task-contract/generated-output-fixture'
import { generatedCommitTrailer } from '@harness/workflow/tools/task-contract/generated-output'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultControlStoreDeps, readEffect } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { tasksExecutionRoot } from '@harness/kernel/run-paths'
import {
  bindPublicationGit,
  controllerAuthEntriesFromScoped,
  controllerGitAuthEntries,
  continuedPublicationOrigin,
  continuedPublicationRuntime,
  engineLiveDevToolsContext,
  publicationReadyPolicies,
  publicationHookExtras,
  publicationRepository,
  publicationRuntime,
  readNonScopeContinuation,
  readPublicationRef,
  readUnpublishedWork,
  recordRunFlow,
  remoteHeadOf
} from '@harness/workflow/bin/run-engine'
import { recordedBeyondSurfacePaths } from '@harness/workflow/tools/task-contract/issue-validation'
import { stripVinayaEnv } from '../dispatch/dispatch-fixtures'
import { askToLookInside, fixtureGit, INNER_FORMS, innerRepository } from '../../inner-repository-fixture'
import {
  defaultClassifyAgainstDefaultTip,
  defaultGitWorktreeChangedPaths,
  defaultMergeDefaultTip,
  defaultGitWorktreeUntrackedPaths,
  defaultReadMergedDefaultCommit,
  defaultRebaseOntoDefaultTip,
  defaultReadDefaultBranchTip,
  defaultRestoreWorktreeHead,
  ownChangesRangeBase,
  readTaskSurface
} from '@harness/workflow/loops/dev-review/driver/git-defaults'
import { ownHistoryPath } from '@harness/workflow/loops/dev-review/driver/own-history'
import { controllerStoreReachableBy, taskControlDir } from '@harness/kernel/isolation/worker-boundary'
import {
  newestRoundRefusalIsOutage,
  type RefusalReceipt,
  tallyRefusals
} from '@harness/workflow/executing/developer/developer-turn-result'
import {
  defaultBuildVendoredCliIfMissing,
  defaultCommitWorktree
} from '@harness/workflow/loops/dev-review/driver/developer-defaults'
import { dispatchDevTool } from '@harness/kernel/tools/dev-tools-server'
import { vinayaToolGrantPolicy } from '@harness/workflow/integration/policies/vinaya-policies'
import { readUnpushedWorkDetail } from '@harness/workflow/loops/dev-review/driver/unpushed-work'
import type { IssueSurface } from '@harness/workflow/tools/task-contract/issue-validation'
import { pushBranchClassified } from '@harness/workflow/loops/dev-review/driver/developer-defaults'
import { failedCheckLogsOnHead } from '@harness/workflow/loops/dev-review/driver/developer-defaults'
import {
  attributeDriverToolCalls,
  commitAndPushPrompt,
  createGeneratedOutputControl,
  remoteDefaultRefs,
  createLiveDeveloperContext,
  openDraftPullRequest,
  writeDraftPullRequestBody,
  type GeneratedOutputControl,
  createLivePublicationState,
  defaultPushTaskBranch,
  LeasePushRejected,
  PushHookRefusal,
  pushTraceProof,
  type LiveDeveloperContextParams,
  type LivePublicationScope,
  mergeMovedDefaultBranchReport,
  mergeInProgress,
  publishDeveloperTurn,
  pushedCommitRangeBase
} from '@harness/workflow/loops/dev-review/actions/live-developer-context'
import {
  BASE,
  BRANCH,
  brokerPush,
  type PushInput,
  fakeDeps,
  makeWorld,
  OUTSIDE,
  OWN,
  passedPushHookTrace,
  withPublicationLaunch,
  WORKFLOW,
  type World
} from '../../live-developer-context-world'

const HEADER = 'Fix(cli): Share live context'

let runtimeRoot: string
beforeEach(() => {
  runtimeRoot = mkdtempSync(join(tmpdir(), 'live-developer-context-'))
})
afterEach(() => {
  rmSync(runtimeRoot, { recursive: true, force: true })
})

function paramsFor(
  world: World,
  state = createLivePublicationState(BASE),
  deps = fakeDeps(world)
): LiveDeveloperContextParams {
  return {
    d: deps,
    task: 8,
    branch: BRANCH,
    repo: null,
    worktree: '/worktree',
    runtimeRoot,
    loopLogPath: join(runtimeRoot, 'driver.log'),
    state,
    agent: 'claude',
    round: () => 1,
    helpers: {
      ownChangesRangeBase: (_worktree, base) => base,
      defaultGitWorktreeUntrackedPaths: () => [],
      worktreeCheckEnv: (input) => ({ BRANCH: input.branch })
    }
  }
}

const PR_BODY = '## Report\n\nbody'

/** Whether the temporary folder's file system creates a name that is not valid UTF-8. */
function holdsNonUtf8Names(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'non-utf8-name-'))
  try {
    mkdirSync(Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0xff])]))
    return true
  } catch {
    return false
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('Engine publication transport reconciliation', () => {
  test('binds the complete repository name and captured authentication across restarts', async () => {
    expect(publicationRepository('git@github.com:owner/service.api.git')).toEqual({
      owner: 'owner',
      repo: 'service.api'
    })
    expect(publicationRepository('https://github.com/owner/service.api.git')).toEqual({
      owner: 'owner',
      repo: 'service.api'
    })
    const checkout = join(runtimeRoot, 'controller')
    mkdirSync(checkout)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' })
    git('init', '-q')
    git('config', '--local', 'credential.helper', 'untrusted-fixture-helper')
    git('config', '--local', 'core.hooksPath', '.git/hooks')
    writeFileSync(join(checkout, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const config = join(runtimeRoot, 'controller.gitconfig')
    const conditional = join(runtimeRoot, 'checkout.gitconfig')
    const controller = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' }
    writeFileSync(config, `[includeIf "gitdir:${realpathSync(checkout)}/.git"]\npath = "${conditional}"\n`)
    writeFileSync(conditional, '[http "https://github.com/owner/service.api.git"]\nextraHeader = Example: fixture\n')
    const https = 'https://github.com/owner/service.api.git'
    const bound = await bindPublicationGit(checkout, runtimeRoot, 8, https, controller)
    expect(Object.values(bound.env)).toContain('Example: fixture')
    expect(Object.values(bound.env)).not.toContain('untrusted-fixture-helper')
    expect(readFileSync(bound.managedPath, 'utf8')).toContain('check --all --local')
    expect(bound.env.GIT_ALLOW_PROTOCOL).toBe('https')
    writeFileSync(conditional, '[http]\nextraHeader = Example: rotated\n[core]\nsshCommand = ssh -o BatchMode=yes\n')
    const rotated = await bindPublicationGit(
      checkout,
      runtimeRoot,
      8,
      https,
      controller,
      () => '#!/bin/sh\n# updated\n'
    )
    expect(Object.values(rotated.env)).toContain('Example: rotated')
    expect(readFileSync(rotated.managedPath, 'utf8')).toContain('# updated')
    const ssh = await bindPublicationGit(checkout, runtimeRoot, 8, 'git@github.com:owner/service.api.git', controller)
    expect(ssh.env.GIT_ALLOW_PROTOCOL).toBe('ssh')
    expect(Object.values(ssh.env)).toContain('ssh -o BatchMode=yes')
    await expect(
      bindPublicationGit(checkout, runtimeRoot, 8, 'https://github.com/owner/service.git', controller)
    ).rejects.toThrow('differs')
  })

  test('continues the original transport after an origin change and scopes runtime lookup to v2', async () => {
    const checkout = join(runtimeRoot, 'controller')
    const runtime = join(runtimeRoot, 'selected-runtime')
    mkdirSync(checkout)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout })
    git('init', '-q')
    const selected = 'git@github.com:owner/selected.git'
    git('remote', 'add', 'origin', selected)
    expect(publicationRuntime(checkout, runtimeRoot, runtime)).toBe(runtime)
    recordRunFlow(runtime, 8, 'v2')
    recordRunFlow(runtime, 9, 'v1')
    await bindPublicationGit(checkout, runtime, 8, selected)
    git('remote', 'set-url', 'origin', 'https://github.com/owner/unrelated.git')
    expect(continuedPublicationRuntime(checkout, runtimeRoot, undefined, 8)).toBe(runtime)
    expect(continuedPublicationRuntime(checkout, runtimeRoot, 'v1', 8)).toBeNull()
    expect(continuedPublicationRuntime(checkout, runtimeRoot, undefined, 9)).toBeNull()
    expect(continuedPublicationOrigin(checkout, runtime, 8)).toBe(selected)
    expect(() => publicationRuntime(checkout, runtimeRoot, join(runtimeRoot, 'unrelated-runtime'))).toThrow('differs')
  })

  test('both ready policy reads use the bound repository', () => {
    const reads: string[] = []
    const required = { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
    const policies = publicationReadyPolicies('owner/selected', (repository) => {
      reads.push(repository)
      return Buffer.from(JSON.stringify({ prePush: { readyTests: { mode: 'ci', ...required } } })).toString('base64')
    })
    expect(policies.readyTestsPolicy()).toEqual({ mode: 'ci', ...required })
    expect(policies.requiredCiPolicy()).toEqual(required)
    expect(reads).toEqual(['owner/selected', 'owner/selected'])
  })

  test('the shared storage and ready hook respects extra checks in the controller installation', async () => {
    const checkout = join(runtimeRoot, 'controller')
    mkdirSync(join(checkout, '.vinaya', 'hooks'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: checkout })
    writeFileSync(
      join(checkout, '.vinaya', 'hooks', 'pre-push'),
      [
        '#!/bin/sh',
        'echo installed-refusal',
        'exit 7',
        '# >>> vinaya:managed:pre-push >>>',
        'echo old-managed',
        '# <<< vinaya:managed:pre-push <<<'
      ].join('\n')
    )
    const bound = await bindPublicationGit(
      checkout,
      runtimeRoot,
      8,
      'https://github.com/owner/service.git',
      process.env,
      () => '#!/bin/sh\necho new-managed\n'
    )
    for (const mode of ['storage', 'ready']) {
      const run = spawnSync('sh', [bound.hookPath, 'origin', 'https://github.com/owner/service.git'], {
        cwd: checkout,
        env: { ...stripVinayaEnv(process.env), VINAYA_PUSH_MODE: mode },
        input: 'fixture ref\n',
        encoding: 'utf8',
        timeout: 30_000,
        killSignal: 'SIGKILL'
      })
      expect(run.status).toBe(7)
      expect(run.stdout.trim()).toBe('installed-refusal')
    }
  })

  test('controller hook extras refuse relative, worker-writable, symlinked and malformed sources', () => {
    const checkout = join(runtimeRoot, 'controller')
    mkdirSync(join(checkout, '.vinaya', 'hooks'), { recursive: true })
    mkdirSync(join(checkout, '.worktrees'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: checkout })
    const tracked = join(checkout, '.vinaya', 'hooks', 'pre-push')
    const write = (path: string, text: string) => writeFileSync(path, text, { mode: 0o700 })
    expect(() => publicationHookExtras(checkout, 'relative/pre-push')).toThrow('absolute path')
    const inGit = join(checkout, '.git', 'hooks', 'extra')
    write(inGit, '#!/bin/sh\nexit 0\n')
    expect(() => publicationHookExtras(checkout, inGit)).toThrow('worker-writable')
    const inWorktree = join(checkout, '.worktrees', 'extra')
    write(inWorktree, '#!/bin/sh\nexit 0\n')
    expect(() => publicationHookExtras(checkout, inWorktree)).toThrow('worker-writable')
    const real = join(runtimeRoot, 'real-hook')
    write(real, '#!/bin/sh\nexit 0\n')
    symlinkSync(real, tracked)
    expect(() => publicationHookExtras(checkout)).toThrow('regular checkout file')
    rmSync(tracked)
    const start = '# >>> vinaya:managed:pre-push >>>'
    const end = '# <<< vinaya:managed:pre-push <<<'
    for (const body of [`${end}\n${start}\n`, `${start}\n${end}\n${start}\n${end}\n`, `${start}\n`]) {
      write(tracked, `#!/bin/sh\necho extra\n${body}`)
      expect(() => publicationHookExtras(checkout)).toThrow('invalid managed block markers')
    }
  })

  test('the real governed push and its ref read ignore a repointed worktree origin', async () => {
    await withPublicationLaunch(runtimeRoot, 'claude', async () => {
      const worktree = join(runtimeRoot, 'worktree')
      const remoteUrl = join(runtimeRoot, 'selected.git')
      const unrelated = join(runtimeRoot, 'other.git')
      mkdirSync(worktree)
      const git = (...args: string[]) => execFileSync('git', args, { cwd: worktree, encoding: 'utf8' }).trim()
      git('init', '-q', '-b', BRANCH)
      git('init', '-q', '--bare', remoteUrl)
      git('init', '-q', '--bare', unrelated)
      git('remote', 'add', 'origin', unrelated)
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'test')
      const head = git('rev-parse', 'HEAD')
      const world = makeWorld({ head, remote: null, dirty: [] })
      const params = paramsFor(world)
      params.state.turnPreHead = head
      const hookMarker = join(runtimeRoot, 'hook-ran')
      const bound = await bindPublicationGit(
        worktree,
        runtimeRoot,
        8,
        'https://github.com/owner/service.api.git',
        process.env,
        () => `#!/bin/sh\ntouch "${hookMarker}"\n`
      )
      git('config', '--local', `url.${unrelated}.insteadOf`, remoteUrl)
      git('config', '--local', 'core.hooksPath', join(runtimeRoot, 'missing-hooks'))
      const env = {
        ...bound.env,
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_OBJECT_DIRECTORY: git('rev-parse', '--path-format=absolute', '--git-path', 'objects'),
        VINAYA_PUBLICATION_WORKTREE: worktree,
        VINAYA_PUBLICATION_HOOK: bound.hookPath
      }
      const read = (url: string) =>
        remoteHeadOf(
          { resolveHead: (branch) => readPublicationRef(url, branch, { gitDir: bound.gitDir, env }) },
          BRANCH
        )
      let pushes = 0
      const context = createLiveDeveloperContext({
        ...params,
        worktree,
        enginePublication: {
          remoteUrl,
          readHead: () => read(remoteUrl),
          push: (input, tracePath, lease) => {
            pushes++
            pushBranchClassified(worktree, input.branch, lease, {
              remoteUrl,
              sha: input.sha,
              tracePath,
              gitDir: bound.gitDir,
              env
            })
            throw new Error('transport lost the acknowledgement')
          }
        }
      })
      expect(await context.publishChanges(HEADER)).toMatchObject({ ok: true, result: { pushedHead: head } })
      expect(await Bun.file(hookMarker).exists()).toBe(true)
      expect(read(remoteUrl)).toBe(head)
      expect(read(unrelated)).toBeNull()
      expect(readUnpublishedWork(worktree, read(remoteUrl))).toEqual({ aheadCount: 0, dirtyFiles: [] })
      expect(pushes).toBe(1)
    })
  })

  for (const agent of ['claude', 'codex'] as const) {
    test(`${agent} returns the original effect head after transport loses the acknowledgement`, async () => {
      await withPublicationLaunch(runtimeRoot, agent, async () => {
        const world = makeWorld()
        const params = paramsFor(world)
        params.state.turnPreHead = world.head
        let pushes = 0
        const context = createLiveDeveloperContext({
          ...params,
          agent,
          enginePublication: {
            remoteUrl: 'https://github.com/controller/repo.git',
            readHead: () => world.remote,
            push: (input, trace) => {
              pushes++
              expect(input.branch).toBe(BRANCH)
              writeFileSync(trace, passedPushHookTrace())
              world.remote = input.sha
              throw new Error('connection reset after writing the ref')
            }
          }
        })
        expect(await context.publishChanges(HEADER)).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
        expect(await context.publishChanges(HEADER)).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
        expect(world.commits).toEqual([HEADER])
        expect(pushes).toBe(1)
        const store = defaultControlStoreDeps(() => tasksExecutionRoot(runtimeRoot))
        expect(readEffect(store, 8, 'branch-push-commit-1')).toMatchObject({
          status: 'ok',
          value: { status: 'verified', inputVersion: 1, url: 'commit-1' }
        })
      })
    })
  }

  for (const kind of ['different', 'absent', 'unreadable', 'hook', 'lease', 'missing-hook'] as const) {
    test(`preserves the commit and reports the ${kind} outcome`, async () => {
      await withPublicationLaunch(runtimeRoot, 'codex', async () => {
        const world = makeWorld()
        const params = paramsFor(world)
        params.state.turnPreHead = world.head
        let attempted = false
        let postReads = 0
        const context = createLiveDeveloperContext({
          ...params,
          agent: 'codex',
          enginePublication: {
            remoteUrl: 'https://github.com/controller/repo.git',
            readHead: () => {
              if (attempted) postReads++
              if (attempted && kind === 'unreadable') throw new Error('read failed')
              return world.remote
            },
            push: (input, trace) => {
              attempted = true
              if (kind === 'hook' || kind === 'lease') {
                world.remote = input.sha
                throw kind === 'hook'
                  ? new PushHookRefusal('✗ alpha: fail (1ms)\n    error: a finding')
                  : new LeasePushRejected('stale lease')
              }
              if (kind === 'missing-hook') {
                world.remote = input.sha
                writeFileSync(trace, JSON.stringify({ sid: 'push', event: 'exit', code: 0 }))
                return
              }
              writeFileSync(trace, passedPushHookTrace())
              world.remote = kind === 'absent' ? null : 'unrelated'
              throw new Error('connection reset')
            }
          }
        })
        const result = await context.publishChanges(HEADER)
        expect(result.ok).toBe(false)
        if (result.ok) throw new Error('unexpected success')
        expect(result.error.output).toContain(
          {
            different: 'holds unrelated',
            absent: 'is absent',
            unreadable: 'could not read',
            hook: 'error: a finding',
            lease: 'stale lease',
            'missing-hook': 'has no successful hook proof'
          }[kind]
        )
        expect(result.error.effectState).toBe(kind === 'hook' || kind === 'lease' ? 'not_committed' : 'uncertain')
        expect(postReads).toBe(kind === 'hook' || kind === 'lease' ? 0 : 1)
        expect(world.head).toBe('commit-1')
        expect(world.commits).toEqual([HEADER])
      })
    })
  }
})

describe('a refused hook push message', () => {
  test('names the first failing check and its first finding', () => {
    const refusal = new PushHookRefusal('✗ alpha: fail (1ms)\n    error: a finding\n    error: another')
    expect(refusal.message).toBe('✗ alpha: fail (1ms) — error: a finding')
    expect(new PushHookRefusal('(fail) a test').message).toBe('(fail) a test')
  })
})

describe('controller authentication for the publication push', () => {
  test("keeps every scope Git resolves except the checkout's own, including the installation's built-in file", () => {
    // Apple's Git sets its keychain helper in a built-in file Git reports as scope `unknown`.
    const output = [
      'unknown',
      'credential.helper\nosxkeychain',
      'global',
      'http.extraheader\nExample: global',
      'system',
      'credential.username\nsystem-user',
      'local',
      'credential.helper\nuntrusted-checkout-helper',
      'worktree',
      'credential.helper\nuntrusted-worktree-helper',
      'command',
      'core.sshcommand\nuntrusted-command',
      ''
    ].join('\0')
    expect(controllerAuthEntriesFromScoped(output)).toEqual([
      'credential.helper\nosxkeychain',
      'http.extraheader\nExample: global',
      'credential.username\nsystem-user'
    ])
    expect(controllerAuthEntriesFromScoped('')).toEqual([])
  })

  test("the installed Git's own listing outside the checkout is what the reader returns", () => {
    const checkout = join(runtimeRoot, 'controller-real-git')
    mkdirSync(checkout)
    const git = (env: NodeJS.ProcessEnv, ...args: string[]) =>
      execFileSync('git', args, { cwd: checkout, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const global = join(runtimeRoot, 'controller-real-git.gitconfig')
    writeFileSync(
      global,
      '[credential]\n\thelper = global-fixture-helper\n[http]\n\textraheader = X-Fixture: global\n[core]\n\tsshCommand = global-fixture-ssh\n'
    )
    // The controller's environment: the installation's system and built-in files stay live; only the global file is a fixture.
    const controller: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: global }
    delete controller.GIT_CONFIG_SYSTEM
    delete controller.GIT_CONFIG_NOSYSTEM
    delete controller.GIT_CONFIG_COUNT
    for (const name of Object.keys(controller))
      if (/^GIT_CONFIG_(KEY|VALUE|PARAMETERS)/.test(name)) delete controller[name]
    git(controller, 'init', '-q')
    git(controller, 'config', '--local', 'credential.helper', 'untrusted-checkout-helper')
    git(controller, 'config', '--local', 'http.extraheader', 'X-Fixture: untrusted-checkout')
    git(controller, 'config', '--local', 'core.sshcommand', 'untrusted-checkout-ssh')
    const pattern =
      '^(credential\\.(helper|username|usehttppath|[^ ]+\\.(helper|username|usehttppath))|http\\.(extraheader|[^ ]+\\.extraheader)|core\\.sshcommand)$'
    // Git's own scoped listing, filtered here rather than by the code under test.
    const listing = git(controller, 'config', '--show-scope', '--null', '--includes', '--get-regexp', pattern).split(
      '\0'
    )
    const expected: string[] = []
    for (let i = 0; i + 1 < listing.length; i += 2) {
      const scope = listing[i] ?? ''
      if (!['local', 'worktree', 'command'].includes(scope) && listing[i + 1]) expected.push(listing[i + 1] as string)
    }
    const entries = controllerGitAuthEntries(checkout, controller, pattern)
    expect(entries).toEqual(expected)
    expect(entries).toContain('credential.helper\nglobal-fixture-helper')
    expect(entries).toContain('http.extraheader\nX-Fixture: global')
    expect(entries).toContain('core.sshcommand\nglobal-fixture-ssh')
    expect(entries.join('\0')).not.toContain('untrusted-checkout')
  })

  test('a system-scope helper reaches the publication environment and a local one never does', async () => {
    const checkout = join(runtimeRoot, 'controller-system')
    mkdirSync(checkout)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' })
    git('init', '-q')
    git('config', '--local', 'credential.helper', 'untrusted-fixture-helper')
    git('config', '--local', 'core.hooksPath', '.git/hooks')
    writeFileSync(join(checkout, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const system = join(runtimeRoot, 'controller-system.gitconfig')
    writeFileSync(system, '[credential]\nhelper = system-fixture-helper\n')
    const controller: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(runtimeRoot, 'empty.gitconfig'),
      GIT_CONFIG_SYSTEM: system
    }
    delete controller.GIT_CONFIG_NOSYSTEM
    const bound = await bindPublicationGit(checkout, runtimeRoot, 9, 'https://github.com/owner/repo.git', controller)
    expect(Object.values(bound.env)).toContain('system-fixture-helper')
    expect(Object.values(bound.env)).not.toContain('untrusted-fixture-helper')
    expect(bound.env.GIT_CONFIG_NOSYSTEM).toBe('1')
  })
})

describe('the push trace proof', () => {
  const traceOf = (events: object[]): string => {
    const path = join(runtimeRoot, `trace-${Math.random().toString(36).slice(2)}.jsonl`)
    writeFileSync(path, events.map((event) => JSON.stringify(event)).join('\n'))
    return path
  }

  test('a push that exits non-zero before its pre-push hook starts proves no remote write', () => {
    // The shape of a push that could not authenticate: the transport child fails, the root exits 128.
    const path = traceOf([
      { event: 'start', sid: 'root' },
      { event: 'child_start', sid: 'root', child_class: 'remote-https', child_id: 0 },
      { event: 'exit', sid: 'root/child', code: 128 },
      { event: 'child_exit', sid: 'root', child_id: 0, code: 128 },
      { event: 'exit', sid: 'root', code: 128 }
    ])
    expect(pushTraceProof(path)).toBe('unstarted')
  })

  test('a hook that started proves nothing about the write until it exits', () => {
    const started = traceOf([
      { event: 'start', sid: 'root' },
      { event: 'child_start', sid: 'root', child_class: 'hook', hook_name: 'pre-push', child_id: 1 },
      { event: 'exit', sid: 'root', code: 128 }
    ])
    expect(pushTraceProof(started)).toBeNull()
    const refused = traceOf([
      { event: 'start', sid: 'root' },
      { event: 'child_start', sid: 'root', child_class: 'hook', hook_name: 'pre-push', child_id: 1 },
      { event: 'child_exit', sid: 'root', child_id: 1, code: 1 },
      { event: 'exit', sid: 'root', code: 1 }
    ])
    expect(pushTraceProof(refused)).toBe('refused')
  })

  // The shape git leaves when its process is stopped while the hook runs: no exit of the hook, none of git.
  const cutOff = (sid: string, ...after: object[]): string =>
    traceOf([
      { event: 'start', sid },
      { event: 'child_start', sid, child_class: 'hook', hook_name: 'pre-push', child_id: 1 },
      { event: 'start', sid: `${sid}/20260101T000000.000000Z-H1-P00000002` },
      ...after
    ])
  const ROOT_SID = '20260101T000000.000000Z-H0a1b2c3d-P000004d2'
  const gone = () => false

  test('a gone process stopped during its pre-push hook sent nothing', () => {
    const asked: number[] = []
    const proof = pushTraceProof(cutOff(ROOT_SID), 'branch-push', (pid) => {
      asked.push(pid)
      return false
    })
    expect(proof).toBe('interrupted')
    // The root session's process, never the nested one's.
    expect(asked).toEqual([0x4d2])
  })

  test('a running process whose trace looks stopped during its pre-push hook proves nothing', () => {
    expect(pushTraceProof(cutOff(ROOT_SID), 'branch-push', () => true)).toBeNull()
  })

  test('a trace that names no process, stopped during its pre-push hook, proves nothing', () => {
    expect(pushTraceProof(cutOff('root'), 'branch-push', gone)).toBeNull()
  })

  test('a lease push stopped during its pre-push hook sent nothing, and a trace of no named push proves nothing', () => {
    expect(pushTraceProof(cutOff(ROOT_SID), 'branch-lease-push', gone)).toBe('interrupted')
    expect(pushTraceProof(cutOff(ROOT_SID), undefined, gone)).toBeNull()
  })

  test('a hook that ended, or a git exit, is not a push stopped during its pre-push hook', () => {
    const ended = (code: number) => cutOff(ROOT_SID, { event: 'child_exit', sid: ROOT_SID, child_id: 1, code })
    expect(pushTraceProof(ended(0), 'branch-push', gone)).toBe('passed')
    expect(pushTraceProof(ended(1), 'branch-push', gone)).toBe('refused')
    const exited = cutOff(ROOT_SID, { event: 'exit', sid: ROOT_SID, code: 128 })
    expect(pushTraceProof(exited, 'branch-push', gone)).toBeNull()
  })

  test('a clean root exit with no hook, or only a nested session failing, proves nothing', () => {
    expect(
      pushTraceProof(
        traceOf([
          { event: 'start', sid: 'root' },
          { event: 'exit', sid: 'root', code: 0 }
        ])
      )
    ).toBeNull()
    expect(
      pushTraceProof(
        traceOf([
          { event: 'start', sid: 'root' },
          { event: 'exit', sid: 'root/child', code: 128 }
        ])
      )
    ).toBeNull()
    expect(pushTraceProof(join(runtimeRoot, 'missing-trace.jsonl'))).toBeNull()
  })
})

/**
 * A real repository with a remote, where the default branch moves a protected path during a turn and the hook of the
 * lease push that follows the rebase kills its own git process, as a restart of the computer would.
 */
async function withStoppedLeasePush(run: (scene: Awaited<ReturnType<typeof stoppedScene>>) => Promise<void>) {
  await withPublicationLaunch(runtimeRoot, 'claude', async () => {
    const hold = mkdtempSync(join(tmpdir(), 'live-stopped-lease-'))
    try {
      await run(await stoppedScene(hold))
    } finally {
      rmSync(hold, { recursive: true, force: true })
    }
  })
}

async function stoppedScene(hold: string) {
  const remote = join(hold, 'remote.git')
  const root = join(hold, 'repo')
  mkdirSync(remote)
  mkdirSync(root)
  fixtureGit(remote, 'init', '-q', '--bare', '-b', 'main')
  const git = (...args: string[]) => fixtureGit(root, ...args)
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const commit = (message: string) => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@t')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.hooksPath', '.git/hooks')
  const hook = (body: string) =>
    writeFileSync(join(root, '.git', 'hooks', 'pre-push'), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  hook('exit 0')
  write('.mcp.json', 'one\n')
  write(OWN, 'one\n')
  commit('Chore: first')
  git('push', '-q', remote, 'main')
  git('checkout', '-q', '-b', BRANCH)
  write(OWN, 'pushed\n')
  const pushed = commit('Feat(cli): pushed work')
  git('push', '-q', remote, BRANCH)
  write(OWN, 'unpushed\n')
  const before = commit('Feat(cli): unpushed work')

  const moveDefault = (content: string) => {
    git('checkout', '-q', 'main')
    write('.mcp.json', content)
    const tip = commit('Chore: the default branch moves a protected path')
    git('push', '-q', remote, 'main')
    git('checkout', '-q', BRANCH)
    return tip
  }
  const head = () => git('rev-parse', 'HEAD')
  const remoteHead = () => git('ls-remote', remote, `refs/heads/${BRANCH}`).split(/\s+/)[0] ?? null
  const holds = (ancestor: string) =>
    spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', ancestor, 'HEAD']).status === 0
  const record = join(taskControlDir(runtimeRoot, 8), 'lease-push-before-rebase.json')
  const recordedAtPush: boolean[] = []
  let tip = ''
  let afterPush = () => {}
  const deps = {
    ...fakeDeps(makeWorld()),
    readWorktreeHead: head,
    readUnpushedWorkDetail,
    gitMergeBase: async () => git('merge-base', 'HEAD', 'main'),
    gitIsAncestor: (ancestor: string, of: string) =>
      spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', ancestor, of]).status === 0,
    // The default branch's protected path shows as a change only until the branch holds the tip that moved it.
    gitWorktreeChangedPaths: () => (holds(tip) ? [OWN] : ['.mcp.json']),
    classifyAgainstDefaultTip: () => ({ sameAsTip: [], mainDrift: ['.mcp.json'], taskChanged: [] }),
    readDefaultBranchTip: () => defaultReadDefaultBranchTip(remote),
    rebaseOntoDefaultTip: defaultRebaseOntoDefaultTip,
    restoreWorktreeHead: defaultRestoreWorktreeHead,
    mergeDefaultTip: (worktree: string, at: string) => defaultMergeDefaultTip(worktree, at, remote)
  }
  const session = () =>
    engineLiveDevToolsContext({
      enginePublication: {
        remoteUrl: remote,
        readHead: remoteHead,
        push: (input, tracePath, lease) => {
          recordedAtPush.push(existsSync(record))
          pushBranchClassified(root, input.branch, lease, { remoteUrl: remote, sha: input.sha, tracePath })
          afterPush()
        }
      },
      branch: BRANCH,
      worktreePath: root,
      task: 8,
      runtimeDir: runtimeRoot,
      agent: 'claude',
      repo: null,
      round: () => 1,
      deps,
      readContinuation: () => null,
      generatedOutputs: { produce: () => ({ ok: true, committed: null }), verify: () => new Set<string>() }
    })
  const scope: LivePublicationScope = {
    d: deps,
    task: 8,
    branch: BRANCH,
    repo: null,
    worktree: root,
    runtimeRoot,
    loopLogPath: join(runtimeRoot, 'driver.log'),
    state: createLivePublicationState(null),
    agent: 'claude'
  }

  /** A turn during which the default branch moves and the lease push is killed inside its hook. */
  const stop = async () => {
    const first = session()
    await first.beginTurn()
    tip = moveDefault('two\n')
    hook('kill -9 $PPID')
    const result = await first.context.publishChanges(HEADER)
    hook('exit 0')
    expect(result).toMatchObject({ ok: false, error: { effectState: 'uncertain' } })
    const rebased = head()
    expect(rebased).not.toBe(before)
    expect(remoteHead()).toBe(pushed)
    return rebased
  }
  return {
    remote,
    root,
    git,
    write,
    commit,
    hook,
    head,
    remoteHead,
    record,
    recordedAtPush,
    pushed,
    before,
    session,
    scope,
    stop,
    moveAgain: () => {
      tip = moveDefault('three\n')
      return tip
    },
    tip: () => tip,
    onPush: (then: () => void) => {
      afterPush = then
    },
    /** The record's push trace, rewritten. */
    rewriteTrace: (change: (trace: string, rootSid: string) => string) => {
      const { trace } = JSON.parse(readFileSync(record, 'utf8')) as { trace: string }
      const text = readFileSync(trace, 'utf8')
      const sid = (JSON.parse(text.split('\n')[0]!) as { sid: string }).sid
      writeFileSync(trace, change(text, sid))
    }
  }
}

describe('a stopped push with a lease', () => {
  for (const movedAgain of [false, true]) {
    test(`goes back before the turn and the publication lands${movedAgain ? ', the default branch moved again' : ''}`, () =>
      withStoppedLeasePush(async (scene) => {
        await scene.stop()
        const tip = movedAgain ? scene.moveAgain() : scene.tip()
        const next = scene.session()
        expect(await next.beginTurn()).toEqual({ conflictFiles: null })
        expect(scene.git('rev-parse', 'HEAD^1')).toBe(scene.before)
        expect(scene.git('rev-parse', 'HEAD^2')).toBe(tip)
        expect(existsSync(scene.record)).toBe(false)
        const merged = scene.head()
        expect(await next.context.publishChanges(HEADER)).toMatchObject({ ok: true, result: { pushedHead: merged } })
        expect(scene.remoteHead()).toBe(merged)
      }))
  }

  test('keeps uncommitted changes when the branch goes back', () =>
    withStoppedLeasePush(async (scene) => {
      await scene.stop()
      scene.write(OWN, 'uncommitted\n')
      scene.write('notes/untracked.txt', 'untracked\n')
      await scene.session().beginTurn()
      expect(scene.head()).toBe(scene.before)
      expect(readFileSync(join(scene.root, OWN), 'utf8')).toBe('uncommitted\n')
      expect(readFileSync(join(scene.root, 'notes/untracked.txt'), 'utf8')).toBe('untracked\n')
    }))

  test('stops when a changed file stands in the way of going back', () =>
    withStoppedLeasePush(async (scene) => {
      const rebased = await scene.stop()
      scene.write('.mcp.json', 'uncommitted\n')
      await expect(scene.session().beginTurn()).rejects.toThrow('without losing changed files')
      expect(scene.head()).toBe(rebased)
      expect(readFileSync(join(scene.root, '.mcp.json'), 'utf8')).toBe('uncommitted\n')
    }))

  test('overwrites nothing when the remote branch moved', () =>
    withStoppedLeasePush(async (scene) => {
      await scene.stop()
      const other = scene.git('commit-tree', `${scene.pushed}^{tree}`, '-p', scene.pushed, '-m', 'other')
      scene.git('push', '-q', '--no-verify', scene.remote, `${other}:refs/heads/${BRANCH}`)
      const next = scene.session()
      await next.beginTurn()
      expect(scene.git('rev-parse', 'HEAD^1')).toBe(scene.before)
      expect(await next.context.publishChanges(HEADER)).toMatchObject({
        ok: false,
        error: { check: 'task-branch-push' }
      })
      expect(scene.remoteHead()).toBe(other)
    }))

  test('takes nothing back when the remote holds the rebased commit', () =>
    withStoppedLeasePush(async (scene) => {
      const rebased = await scene.stop()
      scene.git('push', '-q', '--no-verify', '--force', scene.remote, `${rebased}:refs/heads/${BRANCH}`)
      await expect(scene.session().beginTurn()).rejects.toThrow('no successful hook proof')
      mergeMovedDefaultBranchReport(scene.scope)
      expect(scene.head()).toBe(rebased)
    }))

  test('takes nothing back under a commit made on top of the rebased one', () =>
    withStoppedLeasePush(async (scene) => {
      await scene.stop()
      scene.write(OWN, 'on top\n')
      const top = scene.commit('Feat(cli): on top')
      mergeMovedDefaultBranchReport(scene.scope)
      expect(scene.head()).toBe(top)
    }))

  const asToday: Record<string, (scene: Awaited<ReturnType<typeof stoppedScene>>) => void> = {
    'a running process': (scene) =>
      scene.rewriteTrace((trace, sid) =>
        trace.replaceAll(sid, sid.replace(/-P[0-9a-f]+$/i, `-P${process.pid.toString(16).padStart(8, '0')}`))
      ),
    'a hook that ended': (scene) =>
      scene.rewriteTrace(
        (trace, sid) => `${trace}\n${JSON.stringify({ event: 'child_exit', sid, child_id: hookChild(trace), code: 0 })}`
      ),
    'a commit before the rebase that was not written down': (scene) => rmSync(scene.record)
  }
  for (const [name, change] of Object.entries(asToday)) {
    test(`reads as before with ${name}`, () =>
      withStoppedLeasePush(async (scene) => {
        const rebased = await scene.stop()
        change(scene)
        await expect(scene.session().beginTurn()).rejects.toThrow('interrupted publication')
        mergeMovedDefaultBranchReport(scene.scope)
        expect(scene.head()).toBe(rebased)
      }))
  }

  test('leaves no record after a landed push, and wrote it before the push', () =>
    withStoppedLeasePush(async (scene) => {
      const turn = scene.session()
      await turn.beginTurn()
      scene.moveAgain()
      expect(await turn.context.publishChanges(HEADER)).toMatchObject({ ok: true })
      expect(scene.recordedAtPush).toEqual([true])
      expect(existsSync(scene.record)).toBe(false)
    }))
})

/** The id of the pre-push hook's child in a push trace. */
function hookChild(trace: string): number | undefined {
  return trace
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { child_class?: string; child_id?: number })
    .find((event) => event.child_class === 'hook')?.child_id
}

describe('a push that changes workflow files while a draft is open', () => {
  function publish(changed: string[], find: () => number | null) {
    const world = makeWorld({ changed, dirty: changed, surface: { in: changed, out: [] } })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const deps = { ...fakeDeps(world), findOpenDraft: find }
    return { world, result: createLiveDeveloperContext(paramsFor(world, state, deps)).publishChanges(HEADER) }
  }
  const WORKFLOW = ['.github/workflows/ci.yml']

  // Nothing is pushed and the draft stays open, so the pre-push check on a branch with a closed pull request never applies.
  test('the push is refused and the draft is left open', async () => {
    const run = publish(WORKFLOW, () => 70)
    const result = await run.result
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('draft pull request #70 is open')
    expect(run.world.pushes).toEqual([])
  })

  test('nothing is pushed when the draft cannot be looked up', async () => {
    const run = publish(WORKFLOW, () => {
      throw new Error('HTTP 502')
    })
    expect((await run.result).ok).toBe(false)
    expect(run.world.pushes).toEqual([])
  })

  test('with no draft open the push goes', async () => {
    const run = publish(WORKFLOW, () => null)
    expect(await run.result).toMatchObject({ ok: true })
    expect(run.world.pushes).toHaveLength(1)
  })

  test('a push that changes no workflow file asks for no draft', async () => {
    let asked = 0
    const run = publish(['a.ts'], () => {
      asked += 1
      return 70
    })
    await run.result
    expect(asked).toBe(0)
  })
})

describe('a credential-shaped title or body on the draft', () => {
  const secret = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_')

  function scopeFor(writes: unknown[]) {
    const world = makeWorld()
    const d = {
      ...fakeDeps(world),
      openTaskPullRequest: (input: unknown) => {
        writes.push(input)
        return { number: 70 }
      },
      fetchPrBody: () => 'old',
      updatePrBody: async (input: unknown) => void writes.push(input)
    }
    const params = paramsFor(world, createLivePublicationState(BASE), d)
    return {
      d,
      task: 7,
      branch: 'task/x/7',
      repo: null,
      worktree: runtimeRoot,
      runtimeRoot,
      loopLogPath: join(runtimeRoot, 'loop.log'),
      state: params.state
    }
  }

  test('opens no draft and writes nothing', async () => {
    const writes: unknown[] = []
    const scope = scopeFor(writes)
    const opened = await openDraftPullRequest(scope, { title: 't', body: secret, round: 1, agent: 'claude' })
    expect(opened).toMatchObject({ ok: false, reason: expect.stringContaining('credential-scan') })
    await expect(writeDraftPullRequestBody(scope, 70, secret, 't')).rejects.toThrow('credential-scan')
    await expect(writeDraftPullRequestBody(scope, 70, 'body', secret)).rejects.toThrow('credential-scan')
    expect(writes).toEqual([])
  })

  test('a clean one is written with its title', async () => {
    const writes: unknown[] = []
    await writeDraftPullRequestBody(scopeFor(writes), 70, 'body', 'the newer title')
    expect(writes).toMatchObject([{ prNumber: 70, title: 'the newer title' }])
  })
})

describe('publication preconditions on the shared live context', () => {
  test('a worktree on another branch is refused before any commit or push', async () => {
    const world = makeWorld({ branch: 'wrong' })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('not the task branch')
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
  })

  test('a head that moved off the recorded pre-turn head is refused', async () => {
    const world = makeWorld({ head: 'moved' })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = 'head-0'
    const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('head moved')
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
  })

  test('the same head against the recorded head publishes, and a repeat publish makes no second commit', async () => {
    const world = makeWorld()
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const context = createLiveDeveloperContext(paramsFor(world, state))
    const first = await context.publishChanges(HEADER)
    expect(first).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
    // A second call in the same turn finds a clean worktree at the remote's head: it commits and pushes nothing.
    const second = await context.publishChanges(HEADER)
    expect(second).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
    expect(world.commits).toEqual([HEADER])
    expect(world.pushes).toHaveLength(1)
    expect(state.turnPreHead).toBe('commit-1')
  })

  test('a merged moved parent publishes, re-records the base and head, and measures paths from the new base', async () => {
    const world = makeWorld({ head: 'merge-1' })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = 'head-0'
    const deps = {
      ...fakeDeps(world),
      gitMergeBase: async () => 'base-1',
      readDefaultBranchTip: () => 'tip-1'
    }
    const result = await createLiveDeveloperContext(paramsFor(world, state, deps)).publishChanges(HEADER)
    expect(result.ok).toBe(true)
    expect(world.pushes).toHaveLength(1)
    expect(world.rangeBases).toContain('base-1')
    expect(world.rangeBases).not.toContain(BASE)
    expect(state.publicationExpectedBase).toBe('base-1')
    expect(state.turnPreHead).toBe('commit-1')
  })

  test('a moved base that is not an ancestor relation is refused and nothing is re-recorded', async () => {
    const world = makeWorld({ head: 'merge-1' })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = 'head-0'
    const deps = {
      ...fakeDeps(world),
      gitMergeBase: async () => 'base-1',
      readDefaultBranchTip: () => 'tip-1',
      gitIsAncestor: () => false
    }
    const result = await createLiveDeveloperContext(paramsFor(world, state, deps)).publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('not the expected base')
    expect(world.pushes).toEqual([])
    expect(state.publicationExpectedBase).toBe(BASE)
    expect(state.turnPreHead).toBe('head-0')
  })

  test('a path beyond the Surface is recorded in the pull request body, never refused', async () => {
    const world = makeWorld({ changed: [OWN, OUTSIDE] })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const context = createLiveDeveloperContext(paramsFor(world, state))
    const published = await context.publishChanges(HEADER)
    expect(published.ok).toBe(true)
    expect(world.pushes).toHaveLength(1)
    const opened = await context.openPullRequest('[t] 8 — Title', PR_BODY)
    expect(opened).toEqual({ ok: true, result: { prNumber: 7 } })
    expect(world.opened).toHaveLength(1)
    const body = world.opened[0]?.body ?? ''
    expect(body).toContain('VINAYA:BEYOND-SURFACE')
    expect(body).toContain(OUTSIDE)
    expect(body).not.toContain(OWN)
  })

  describe('the Principal scope boundary after a non-scope ruling continued the run', () => {
    const continued = { rulingId: '7-2', kind: 'continue' }
    const publish = async (
      world: World,
      readContinuation: () => { rulingId: string; kind: string } | null,
      deps = fakeDeps(world)
    ) => {
      const state = createLivePublicationState(BASE)
      state.turnPreHead = world.head
      return createLiveDeveloperContext({ ...paramsFor(world, state, deps), readContinuation }).publishChanges(HEADER)
    }

    test('an out-of-Surface path stops before the commit and the push, naming the path and the ruling', async () => {
      const world = makeWorld({ changed: [OWN, OUTSIDE] })
      const result = await publish(world, () => continued)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.check).toBe('scope-boundary')
        expect(result.error.output).toContain(OUTSIDE)
        expect(result.error.output).toContain('7-2')
        expect(result.error.output).toContain('continue')
        expect(result.error.output).not.toContain(OWN)
      }
      expect(world.commits).toEqual([])
      expect(world.pushes).toEqual([])
    })

    test('with scopeBoundary refuse, an out-of-Surface path refuses as under the default', async () => {
      const world = makeWorld({ changed: [OWN, OUTSIDE] })
      const state = createLivePublicationState(BASE)
      state.turnPreHead = world.head
      const result = await createLiveDeveloperContext({
        ...paramsFor(world, state),
        readContinuation: () => continued,
        scopeBoundary: () => 'refuse'
      }).publishChanges(HEADER)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.check).toBe('scope-boundary')
      expect(world.pushes).toEqual([])
    })

    test('with scopeBoundary record, an out-of-Surface path publishes, is logged, and its block line names the ruling', async () => {
      const world = makeWorld({ changed: [OWN, OUTSIDE] })
      const state = createLivePublicationState(BASE)
      state.turnPreHead = world.head
      const context = createLiveDeveloperContext({
        ...paramsFor(world, state),
        readContinuation: () => continued,
        scopeBoundary: () => 'record'
      })
      const result = await context.publishChanges(HEADER)
      expect(result.ok).toBe(true)
      expect(world.pushes).toHaveLength(1)
      const log = readFileSync(join(runtimeRoot, 'driver.log'), 'utf8')
      expect(log).toContain(OUTSIDE)
      expect(log).toContain('7-2')
      // The mark survives a driver restart: a fresh context over the same runtime root still writes it.
      const restarted = createLiveDeveloperContext({ ...paramsFor(world, state), readContinuation: () => continued })
      await restarted.openPullRequest('[t] 8 — Title', PR_BODY)
      const body = world.opened[0]?.body ?? ''
      expect(body).toContain(`\`${OUTSIDE}\` matches no \`in:\` glob, added after the ruling \`7-2\``)
      expect(recordedBeyondSurfacePaths(body)).toEqual([OUTSIDE])
    })

    test('with scopeBoundary record, a protected path the Surface does not cover is still refused before any push, and never logged', async () => {
      const world = makeWorld({ changed: [OWN, WORKFLOW] })
      world.push = brokerPush(() => runtimeRoot)
      const state = createLivePublicationState(BASE)
      state.turnPreHead = world.head
      const result = await createLiveDeveloperContext({
        ...paramsFor(world, state),
        readContinuation: () => continued,
        scopeBoundary: () => 'record'
      }).publishChanges(HEADER)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.output).toContain('protected administrative policy path')
      expect(world.remote).toBe('head-0')
      let log = ''
      try {
        log = readFileSync(join(runtimeRoot, 'driver.log'), 'utf8')
      } catch {
        log = ''
      }
      expect(log).not.toContain(WORKFLOW)
    })

    test('with scopeBoundary record, an unreadable continuation or Surface still refuses', async () => {
      for (const unreadable of ['continuation', 'surface'] as const) {
        const world = makeWorld({ changed: [OWN, OUTSIDE] })
        const state = createLivePublicationState(BASE)
        state.turnPreHead = world.head
        const deps = unreadable === 'surface' ? { ...fakeDeps(world), resolveTaskSurface: () => null } : fakeDeps(world)
        const result = await createLiveDeveloperContext({
          ...paramsFor(world, state, deps),
          readContinuation: () => {
            if (unreadable === 'continuation') throw new Error('forge unreadable')
            return continued
          },
          scopeBoundary: () => 'record'
        }).publishChanges(HEADER)
        expect(result.ok).toBe(false)
        expect(world.pushes).toEqual([])
      }
    })

    test('only the refusal of a path outside the Surface carries the reason the controller reads', async () => {
      const unreadableSurface = (world: World) => ({ ...fakeDeps(world), resolveTaskSurface: () => null })
      const unreadableRuling = () => {
        throw new Error('forge unreadable')
      }
      // A directory where the ruling marks are stored makes the write of a mark fail.
      const unwritableMark = () =>
        mkdirSync(join(taskControlDir(runtimeRoot, 8), 'beyond-surface-rulings.json'), { recursive: true })
      for (const refusal of ['outside', 'ruling', 'surface', 'mark'] as const) {
        const world = makeWorld({ changed: [OWN, OUTSIDE] })
        const state = createLivePublicationState(BASE)
        state.turnPreHead = world.head
        if (refusal === 'mark') unwritableMark()
        const result = await createLiveDeveloperContext({
          ...paramsFor(world, state, refusal === 'surface' ? unreadableSurface(world) : fakeDeps(world)),
          readContinuation: refusal === 'ruling' ? unreadableRuling : () => continued,
          scopeBoundary: () => (refusal === 'mark' ? 'record' : 'refuse')
        }).publishChanges(HEADER)
        expect(result.ok).toBe(false)
        if (!result.ok) {
          expect(result.error.check).toBe('scope-boundary')
          expect([refusal, result.error.reason]).toEqual([
            refusal,
            refusal === 'outside' ? 'outside-surface-unruled' : undefined
          ])
        }
        expect(world.pushes).toEqual([])
      }
    })

    test('in-Surface work still publishes', async () => {
      const world = makeWorld({ changed: [OWN] })
      const result = await publish(world, () => continued)
      expect(result.ok).toBe(true)
      expect(world.pushes).toHaveLength(1)
    })

    test('a run continued by a scope ruling (no guard) publishes the same out-of-Surface path', async () => {
      const world = makeWorld({ changed: [OWN, OUTSIDE] })
      const result = await publish(world, () => null)
      expect(result.ok).toBe(true)
      expect(world.pushes).toHaveLength(1)
    })

    test('a continuing ruling that cannot be read stops before publication', async () => {
      const world = makeWorld({ changed: [OWN] })
      const result = await publish(world, () => {
        throw new Error('forge unreadable')
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.output).toContain('forge unreadable')
      expect(world.commits).toEqual([])
      expect(world.pushes).toEqual([])
    })

    test('a Surface that cannot be read stops before publication', async () => {
      const world = makeWorld({ changed: [OWN] })
      const result = await publish(world, () => continued, { ...fakeDeps(world), resolveTaskSurface: () => null })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.output).toContain('Surface could not be read')
      expect(world.pushes).toEqual([])
    })
  })

  test('a push that moves the branch rewrites the open pull request body with the beyond-Surface record', async () => {
    const world = makeWorld({ changed: [OWN, OUTSIDE], pr: { number: 7 }, prBody: PR_BODY })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(result.ok).toBe(true)
    expect(world.bodyWrites).toHaveLength(1)
    expect(world.bodyWrites[0]).toContain(OUTSIDE)
  })
})

describe('a build that fails before the publication commit', () => {
  test("answers the Developer with the build's error line, and neither commits nor pushes", async () => {
    const worktree = join(runtimeRoot, 'vendoring')
    mkdirSync(join(worktree, 'apps', 'cli'), { recursive: true })
    fixtureGit(worktree, 'init', '-q')
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }))
    const missingExport = 'error: No matching export in "src/a.ts" for import "gone"'
    writeFileSync(
      join(worktree, 'apps', 'cli', 'package.json'),
      JSON.stringify({
        name: '@attalabs/vinaya',
        bin: './dist/index.js',
        scripts: { build: 'bun run bundle', bundle: 'sh build.sh' }
      })
    )
    writeFileSync(join(worktree, 'apps', 'cli', 'build.sh'), `echo 'bundling'\necho '${missingExport}' >&2\nexit 1\n`)
    const world = makeWorld()
    const context = createLiveDeveloperContext({
      ...paramsFor(world, createLivePublicationState(BASE), {
        ...fakeDeps(world),
        buildVendoredCliIfMissing: defaultBuildVendoredCliIfMissing
      }),
      worktree
    })
    const answer = await dispatchDevTool(vinayaToolGrantPolicy(), context, 'developer', 'publish_changes', {
      header: HEADER
    })
    expect(answer).toMatchObject({
      ok: false,
      error: { output: `vendored CLI build failed before publication commit:\n${missingExport}` }
    })
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
  })
})

describe('the pushed commit range', () => {
  test('is the remote head when the branch has one, else the recorded base', () => {
    expect(pushedCommitRangeBase('remote', 'base')).toBe('remote')
    expect(pushedCommitRangeBase(null, 'base')).toBe('base')
  })

  test('authorizes exactly the commits after the remote head', async () => {
    const world = makeWorld({ remote: 'remote-1', head: 'remote-1', changed: [OWN] })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    // The changed paths the push is authorized for are measured from the remote head, not the older base.
    expect(world.rangeBases.every((base) => base === 'remote-1')).toBe(true)
    expect(world.pushes).toHaveLength(1)
    expect(world.pushes[0]?.touchedPaths).toEqual([OWN])
    expect(world.pushes[0]?.sha).toBe('commit-1')
  })

  test('falls back to the recorded base for a branch with no remote head', async () => {
    const world = makeWorld({ remote: null })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(world.rangeBases.every((base) => base === BASE)).toBe(true)
    expect(world.pushes).toHaveLength(1)
  })
})

describe('write attribution', () => {
  test('wraps exactly the calls that write driver-owned records', async () => {
    const attributed: string[] = []
    const calls: string[] = []
    const record = <T>(name: string, result: T): T => {
      calls.push(name)
      return result
    }
    const inner = {
      publishChanges: async () => record('publish_changes', { ok: true as const, result: { pushedHead: 'h' } }),
      openPullRequest: async () => record('open_pull_request', { ok: true as const, result: { prNumber: 1 } }),
      updatePullRequestBody: async () =>
        record('update_pull_request_body', { ok: true as const, result: { prNumber: 1 } }),
      refreshEvidence: async () =>
        record('refresh_evidence', { ok: true as const, result: { head: 'h', checksPassed: true, evidence: '' } }),
      readPullRequest: async () => record('read_pull_request', { ok: true as const, result: {} as never }),
      runChecks: async () => record('run_checks', { ok: true as const, result: { passed: true, output: '' } }),
      fetchDocumentation: async () => record('fetch_documentation', { ok: true as const, result: {} as never })
    }
    const context = attributeDriverToolCalls(inner, async (call) => {
      attributed.push(calls.length === 0 ? 'before' : (calls[calls.length - 1] ?? ''))
      const result = await call()
      attributed.push(calls[calls.length - 1] ?? '')
      return result
    })
    await context.publishChanges('x')
    await context.openPullRequest('t', 'b')
    await context.updatePullRequestBody('b')
    await context.refreshEvidence()
    await context.fetchDocumentation({ url: 'https://example.com' })
    const wrapped = attributed.length
    await context.readPullRequest()
    await context.runChecks()
    expect(attributed).toHaveLength(wrapped)
    expect(calls).toEqual([
      'publish_changes',
      'open_pull_request',
      'update_pull_request_body',
      'refresh_evidence',
      'fetch_documentation',
      'read_pull_request',
      'run_checks'
    ])
    // Five calls each passed through the attribution (one entry before the call, one after).
    expect(wrapped).toBe(10)
  })
})

describe('the Broker refuses a protected path the Surface does not name', () => {
  const push = brokerPush(() => runtimeRoot)

  test('a workflow file outside the Surface is refused with nothing committed or pushed', async () => {
    const world = makeWorld({ changed: [OWN, WORKFLOW] })
    world.push = push
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('protected administrative policy path')
    expect(world.commits).toEqual([])
    expect(world.remote).toBe('head-0')
  })

  test('the same file inside the Surface is pushed', async () => {
    const world = makeWorld({ changed: [WORKFLOW], surface: { in: ['.github/**'], out: [] } })
    world.push = push
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(result).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
    expect(world.remote).toBe('commit-1')
  })
})

describe('controller-generated output at publication', () => {
  const push = brokerPush(() => runtimeRoot)
  const control = (
    verified: string[],
    produce: GeneratedOutputControl['produce'] = () => ({ ok: true, committed: null })
  ) => ({
    produce: mock(produce),
    verify: () => new Set(verified)
  })

  test('the broker authorizes a protected path only when the controller proved it, and no other', async () => {
    const world = makeWorld({ changed: [OWN, WORKFLOW] })
    world.push = push
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const exempt = control([WORKFLOW])
    const result = await createLiveDeveloperContext({
      ...paramsFor(world, state),
      generatedOutputs: exempt
    }).publishChanges(HEADER)
    expect(result).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
    expect(world.remote).toBe('commit-1')
    expect(exempt.produce).toHaveBeenCalledTimes(1)

    const other = makeWorld({ changed: [OWN, WORKFLOW] })
    other.push = push
    const otherState = createLivePublicationState(BASE)
    otherState.turnPreHead = other.head
    const refused = await createLiveDeveloperContext({
      ...paramsFor(other, otherState),
      generatedOutputs: control([OWN])
    }).publishChanges(HEADER)
    expect(refused.ok).toBe(false)
    expect(other.remote).toBe('head-0')
  })

  test('a failed or nondeterministic generation publishes nothing and keeps the committed work', async () => {
    const world = makeWorld()
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const stopped = control([], () => ({
      ok: false,
      reason: 'generator produced different paths or bytes in two runs'
    }))
    const context = createLiveDeveloperContext({ ...paramsFor(world, state), generatedOutputs: stopped })
    const result = await context.publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.check).toBe('generated-output')
      expect(result.error.output).toContain('different paths or bytes')
    }
    expect(world.commits).toEqual([HEADER])
    expect(world.pushes).toHaveLength(0)
    expect(world.remote).toBe('head-0')
  })

  describe('a Developer edit to a declared generated output after a non-scope ruling', () => {
    const continued = { rulingId: '7-2', kind: 'continue' }
    const publishWith = async (changed: string[], generatedOutputs: GeneratedOutputControl) => {
      const world = makeWorld({ changed })
      const state = createLivePublicationState(BASE)
      state.turnPreHead = world.head
      const result = await createLiveDeveloperContext({
        ...paramsFor(world, state),
        readContinuation: () => continued,
        generatedOutputs
      }).publishChanges(HEADER)
      return { world, result }
    }
    const declaring = (
      paths: string[],
      restore: NonNullable<GeneratedOutputControl['restore']>,
      produce: GeneratedOutputControl['produce'] = () => ({ ok: true, committed: null })
    ): GeneratedOutputControl => ({
      produce: mock(produce),
      verify: () => new Set(),
      outputPaths: () => new Set(paths),
      restore: mock(restore)
    })

    test('is put back before the generator runs, publishes, and the result names the path', async () => {
      const order: string[] = []
      const control = declaring(
        [OUTSIDE],
        () => {
          order.push('restore')
          return { ok: true, restored: [OUTSIDE] }
        },
        () => {
          order.push('produce')
          return { ok: true, committed: null }
        }
      )
      const { world, result } = await publishWith([OWN, OUTSIDE], control)
      expect(order).toEqual(['restore', 'produce'])
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.result.pushedHead).toBe('commit-1')
        expect(result.result.note).toContain(OUTSIDE)
        expect(result.result.note).not.toContain('\n')
      }
      expect(world.pushes).toHaveLength(1)
    })

    test('an ordinary path outside the Surface is still refused, though a declared output sits beside it', async () => {
      const control = declaring([WORKFLOW], () => ({ ok: true, restored: [] }))
      const { world, result } = await publishWith([OWN, OUTSIDE, WORKFLOW], control)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.check).toBe('scope-boundary')
        expect(result.error.output).toContain(OUTSIDE)
        expect(result.error.output).not.toContain(WORKFLOW)
      }
      expect(world.pushes).toEqual([])
      expect(control.produce).not.toHaveBeenCalled()
    })

    test('a path no configuration declares is refused even with a control present', async () => {
      const control = declaring([], () => ({ ok: true, restored: [] }))
      const { result } = await publishWith([OWN, OUTSIDE], control)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.check).toBe('scope-boundary')
    })

    test('a generator that fails still refuses after the put-back', async () => {
      const control = declaring(
        [OUTSIDE],
        () => ({ ok: true, restored: [OUTSIDE] }),
        () => ({ ok: false, reason: 'generator crashed' })
      )
      const { world, result } = await publishWith([OWN, OUTSIDE], control)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.check).toBe('generated-output')
        expect(result.error.output).toContain('generator crashed')
      }
      expect(world.pushes).toEqual([])
    })

    test('a put-back that fails refuses and publishes nothing', async () => {
      const control = declaring([OUTSIDE], () => ({ ok: false, reason: 'could not be put back' }))
      const { world, result } = await publishWith([OWN, OUTSIDE], control)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.check).toBe('generated-output')
      expect(world.pushes).toEqual([])
      expect(control.produce).not.toHaveBeenCalled()
    })
  })

  test('after a stop the retry generates once more and pushes without a second Developer commit', async () => {
    const world = makeWorld()
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    let ready = false
    const flaky = control([], () => (ready ? { ok: true, committed: null } : { ok: false, reason: 'crashed' }))
    const context = createLiveDeveloperContext({ ...paramsFor(world, state), generatedOutputs: flaky })
    expect((await context.publishChanges(HEADER)).ok).toBe(false)
    ready = true
    expect(await context.publishChanges(HEADER)).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
    expect(world.commits).toEqual([HEADER])
    expect(flaky.produce).toHaveBeenCalledTimes(2)
  })
})

describe("Vinaya's own first lines in a project with its own commit format", () => {
  const format = { pattern: '^(chore|fix): [a-z].*$', template: 'chore: {summary}' }
  const config = { 'loop-scenario-baseline': [CORPUS_REL] }

  test('the regenerated-output and put-back commits match the pattern, and the trailer is still read', () => {
    const repo = makeGeneratedOutputRepo(config)
    try {
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 2\n')
      repo.commit('chore: change the loop')
      repo.write('vinaya.config.json', JSON.stringify({ generatedOutputs: config, commits: format }))
      const control = createGeneratedOutputControl({
        worktree: repo.root,
        runtimeRoot,
        task: 8,
        trustedRefs: () => ['origin/main']
      })
      const subject = () => repo.git('log', '-1', '--format=%s').trim()
      expect(control.produce(repo.git('rev-parse', 'HEAD').trim())).toMatchObject({ ok: true })
      expect(subject()).toBe('chore: regenerate controller-generated outputs')
      expect(subject().length).toBeLessThanOrEqual(72)
      expect(generatedCommitTrailer(repo.git('log', '-1', '--format=%B'))).toBe('loop-scenario-baseline')
      const generated = repo.git('rev-parse', 'HEAD').trim()
      expect([...control.verify(generated)]).toEqual([CORPUS_REL])

      repo.write(CORPUS_REL, `${repo.git('show', `HEAD:${CORPUS_REL}`)} `)
      const edited = repo.commit('fix: hand edit the baseline', CORPUS_REL)
      expect(control.restore?.(edited)).toEqual({ ok: true, restored: [CORPUS_REL] })
      expect(subject()).toBe('chore: put back edited controller-generated outputs')
      expect(subject().length).toBeLessThanOrEqual(72)
    } finally {
      repo.cleanup()
    }
  })

  test('a settled interrupted publication passes its own header through the declared format', () =>
    withStoppedLeasePush(async (scene) => {
      scene.write('.git/info/exclude', 'vinaya.config.json\n')
      scene.write('vinaya.config.json', JSON.stringify({ commits: format }))
      const away = `${scene.remote}.away`
      // The push lands, and the remote cannot be read to confirm it.
      scene.onPush(() => renameSync(scene.remote, away))
      scene.moveAgain()
      const first = scene.session()
      await first.beginTurn()
      expect(await first.context.publishChanges('fix: share live context')).toMatchObject({
        ok: false,
        error: { effectState: 'uncertain' }
      })
      renameSync(away, scene.remote)
      scene.onPush(() => {})
      expect(await scene.session().beginTurn()).toEqual({ conflictFiles: null })
      expect(scene.remoteHead()).toBe(scene.head())
    }))
})

describe('the controller generated-output control over a real repository', () => {
  const config = { 'loop-scenario-baseline': [CORPUS_REL] }
  const open = () => {
    const repo = makeGeneratedOutputRepo(config)
    repo.write(FIXTURE_LOOP_FILE, 'export const a = 2\n')
    repo.commit('Feat(engine): change the loop')
    const control = createGeneratedOutputControl({
      worktree: repo.root,
      runtimeRoot,
      task: 8,
      trustedRefs: () => ['origin/main']
    })
    return { repo, control }
  }

  test('commits the output once, records the evidence and verifies it before and after a restart', () => {
    const { repo, control } = open()
    try {
      const head = repo.git('rev-parse', 'HEAD').trim()
      const made = control.produce(head)
      expect(made).toMatchObject({ ok: true, committed: { parent: head } })
      const generated = repo.git('rev-parse', 'HEAD').trim()
      expect([...control.verify(generated)]).toEqual([CORPUS_REL])
      // A restarted controller reads the same evidence and makes no second commit.
      const restarted = createGeneratedOutputControl({
        worktree: repo.root,
        runtimeRoot,
        task: 8,
        trustedRefs: () => ['origin/main']
      })
      expect(restarted.produce(generated)).toEqual({ ok: true, committed: null })
      expect(repo.git('rev-parse', 'HEAD').trim()).toBe(generated)
      expect([...restarted.verify(generated)]).toEqual([CORPUS_REL])
    } finally {
      repo.cleanup()
    }
  })

  test('a crash after the output was written commits that same output, never a second effect', () => {
    const { repo, control } = open()
    try {
      const head = repo.git('rev-parse', 'HEAD').trim()
      const sentinel = control.produce(head)
      expect(sentinel.ok).toBe(true)
      // Simulate the crash: undo the commit but leave the bytes written.
      repo.git('reset', '-q', '--mixed', head)
      expect(repo.git('status', '--porcelain')).toContain(CORPUS_REL)
      const again = control.produce(head)
      expect(again).toMatchObject({ ok: true, committed: { parent: head } })
      expect(repo.git('rev-list', '--count', `${head}..HEAD`).trim()).toBe('1')
      expect(repo.git('status', '--porcelain').trim()).toBe('')
    } finally {
      repo.cleanup()
    }
  })

  test('a committed Developer edit to the output is put back by a new commit, then regenerated and verified', () => {
    const { repo, control } = open()
    try {
      repo.write(CORPUS_REL, `${repo.git('show', `HEAD:${CORPUS_REL}`)} `)
      const edited = repo.commit('Fix(engine): hand edit the baseline')
      const restored = control.restore?.(edited)
      expect(restored).toEqual({ ok: true, restored: [CORPUS_REL] })
      const afterRestore = repo.git('rev-parse', 'HEAD').trim()
      expect(repo.git('rev-parse', `${afterRestore}~1`).trim()).toBe(edited)
      expect(repo.git('show', `HEAD:${CORPUS_REL}`)).toBe(repo.git('show', `origin/main:${CORPUS_REL}`))
      expect(repo.git('status', '--porcelain').trim()).toBe('')
      expect(control.produce(afterRestore)).toMatchObject({ ok: true, committed: { parent: afterRestore } })
      const generated = repo.git('rev-parse', 'HEAD').trim()
      expect([...control.verify(generated)]).toEqual([CORPUS_REL])
      // A second publication finds nothing to put back and makes no further commit.
      expect(control.restore?.(generated)).toEqual({ ok: true, restored: [] })
      expect(repo.git('rev-parse', 'HEAD').trim()).toBe(generated)
    } finally {
      repo.cleanup()
    }
  })

  test('an uncommitted Developer edit to the output is put back, then regenerated and verified', () => {
    const { repo, control } = open()
    try {
      const head = repo.git('rev-parse', 'HEAD').trim()
      repo.write(CORPUS_REL, `${repo.git('show', `HEAD:${CORPUS_REL}`)} `)
      expect(control.restore?.(head)).toEqual({ ok: true, restored: [CORPUS_REL] })
      expect(repo.git('rev-parse', 'HEAD').trim()).toBe(head)
      expect(repo.git('status', '--porcelain').trim()).toBe('')
      expect(control.produce(head)).toMatchObject({ ok: true, committed: { parent: head } })
      expect([...control.verify(repo.git('rev-parse', 'HEAD').trim())]).toEqual([CORPUS_REL])
    } finally {
      repo.cleanup()
    }
  })

  test.each([
    ['committed', true],
    ['uncommitted', false]
  ])(
    'a %s edit to the hand-written part of the corpus stays, and its digests are refreshed over it',
    (_name, commit) => {
      const { repo, control } = open()
      try {
        repo.write('loop/gone.ts', 'export const gone = 1\n')
        const corpus = JSON.parse(repo.git('show', `HEAD:${CORPUS_REL}`))
        const edited = { ...corpus, guarantees: ['kept'] }
        edited.baseline.loopSurface.push({ path: 'loop/gone.ts', sha256: '0'.repeat(64) })
        repo.write(CORPUS_REL, `${JSON.stringify(edited, null, 2)}\n`)
        if (commit) repo.commit('Refactor(engine): change the listed files')
        expect(control.restore?.(repo.git('rev-parse', 'HEAD').trim())).toEqual({ ok: true, restored: [] })
        const head = commit
          ? repo.git('rev-parse', 'HEAD').trim()
          : repo.commit('Refactor(engine): change the listed files')
        expect(control.produce(head)).toMatchObject({ ok: true, committed: { parent: head } })
        const generated = repo.git('rev-parse', 'HEAD').trim()
        const made = JSON.parse(repo.git('show', `HEAD:${CORPUS_REL}`))
        expect(made.guarantees).toEqual(['kept'])
        expect(made.baseline.loopSurface.map((e: { path: string }) => e.path)).toEqual([
          FIXTURE_LOOP_FILE,
          'loop/gone.ts'
        ])
        expect(made.baseline.loopSurface.some((e: { sha256: string }) => /^0+$/.test(e.sha256))).toBe(false)
        // Hand-written content earns no exemption: the task's Surface judges the path.
        expect([...control.verify(generated)]).toEqual([])
        expect(control.restore?.(generated)).toEqual({ ok: true, restored: [] })
      } finally {
        repo.cleanup()
      }
    }
  )

  test('an edit that changes only digests is put back', () => {
    const { repo, control } = open()
    try {
      const text = repo.git('show', `HEAD:${CORPUS_REL}`)
      repo.write(CORPUS_REL, text.replace('0'.repeat(64), 'a'.repeat(64)))
      const edited = repo.commit('Chore(engine): refresh the digests by hand')
      expect(control.restore?.(edited)).toEqual({ ok: true, restored: [CORPUS_REL] })
    } finally {
      repo.cleanup()
    }
  })

  test('a path the configuration does not declare is left alone', () => {
    const { repo, control } = open()
    try {
      const head = repo.git('rev-parse', 'HEAD').trim()
      repo.write(FIXTURE_LOOP_FILE, 'export const a = 3\n')
      expect(control.restore?.(head)).toEqual({ ok: true, restored: [] })
      expect(repo.git('status', '--porcelain')).toContain(FIXTURE_LOOP_FILE)
    } finally {
      repo.cleanup()
    }
  })

  test('the generated commit of a tampered output is not authorized', () => {
    const { repo, control } = open()
    try {
      const head = repo.git('rev-parse', 'HEAD').trim()
      control.produce(head)
      repo.write(CORPUS_REL, `${repo.git('show', `HEAD:${CORPUS_REL}`)} `)
      const tampered = repo.commit('Fix(engine): tamper')
      expect(control.verify(tampered).size).toBe(0)
    } finally {
      repo.cleanup()
    }
  })
})

describe('a refused push and the code host rate limit', () => {
  const refusalOf = async (refusal: string) => {
    const world = makeWorld()
    world.pushResults.push({ ok: false, refusal, hook: true })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const refused = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(refused.ok).toBe(false)
    return refused.ok ? null : refused.error
  }

  test('a hook output carrying the rate-limit wording waits for the reset', async () => {
    const error = await refusalOf('(fail) check-coherence\nGraphQL: API rate limit exceeded for user ID 1234567.')
    expect(error).toMatchObject({
      errorClass: 'policy_refusal',
      retryDisposition: 'after_reset',
      effectState: 'not_committed',
      check: 'pre-push-hook'
    })
    expect(error?.fix).toContain('rate limit to reset')
  })

  test('a hook output without it keeps its disposition and fix', async () => {
    const error = await refusalOf('(fail) check-coherence: the plan names a file that does not exist')
    expect(error).toMatchObject({ retryDisposition: 'same_attempt', effectState: 'not_committed' })
    expect(error?.fix).toBe('Fix what the pre-push hook refused, then call publish_changes again.')
  })

  const outageRefusal = async (push: { refusal: string; hook: boolean; outage?: boolean }) => {
    const world = makeWorld()
    world.pushResults.push({ ok: false, ...push })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const refused = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(refused.ok).toBe(false)
    return refused.ok ? null : refused.error
  }

  test('a hook refusal marked as the code host outage waits for the host and counts as no refusal', async () => {
    const error = await outageRefusal({ refusal: '✗ check-coherence: fail', hook: true, outage: true })
    expect(error).toMatchObject({
      errorClass: 'dependency_unavailable',
      retryDisposition: 'after_reset',
      effectState: 'not_committed',
      check: 'pre-push-hook'
    })
    expect(error?.fix).toContain('tooling_unavailable')
  })

  test('a hook refusal not marked as an outage is an ordinary refusal', async () => {
    const error = await outageRefusal({ refusal: '✗ check-coherence: fail', hook: true })
    expect(error).toMatchObject({ errorClass: 'policy_refusal', retryDisposition: 'same_attempt' })
  })

  test('a marked refusal that also carries the rate-limit wording keeps its rate-limit answer', async () => {
    const error = await outageRefusal({
      refusal: 'GraphQL: API rate limit exceeded for user ID 1234567.',
      hook: true,
      outage: true
    })
    expect(error).toMatchObject({ errorClass: 'policy_refusal', retryDisposition: 'after_reset' })
    expect(error?.fix).toContain('rate limit to reset')
  })

  test('a push that could not reach the remote waits, with the effect state uncertain', async () => {
    const error = await outageRefusal({
      refusal:
        "git exit 128: fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 503",
      hook: false
    })
    expect(error).toMatchObject({
      errorClass: 'dependency_unavailable',
      retryDisposition: 'after_reset',
      effectState: 'uncertain'
    })
  })
})

describe('a refused push', () => {
  test('leaves the work committed and unpushed, and the refusal is quoted in the next prompt', async () => {
    const world = makeWorld()
    world.pushResults.push({ ok: false, refusal: '(fail) tests/a.test.ts > breaks', hook: true })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const context = createLiveDeveloperContext(paramsFor(world, state))
    const refused = await context.publishChanges(HEADER)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error.output).toContain('(fail) tests/a.test.ts > breaks')
    // Committed, not pushed.
    expect(world.commits).toEqual([HEADER])
    expect(world.remote).toBe('head-0')
    expect(world.head).toBe('commit-1')
    expect(state.lastPushRefusal).toBe('(fail) tests/a.test.ts > breaks')
    expect(state.turnPublicationAttempted).toBe(true)
    expect(state.turnPublicationRefusal).toContain('pre-push-hook')
    const prompt = commitAndPushPrompt(state.lastPushRefusal, 'Publish through the tools.', 'vinaya')
    expect(prompt).toContain('(fail) tests/a.test.ts > breaks')
    expect(prompt).toContain('refused by the pre-push hook')

    // The retry pushes the committed work: no second commit, and the refusal is cleared.
    const retried = await context.publishChanges(HEADER)
    expect(retried).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
    expect(world.commits).toEqual([HEADER])
    expect(world.pushes).toHaveLength(2)
    expect(state.lastPushRefusal).toBeNull()
    expect(state.turnPublicationRefusal).toBeNull()
  })

  test('a refusal that is not the pre-push hook is raised as a failure, not quoted as a hook refusal', async () => {
    const world = makeWorld()
    world.pushResults.push({ ok: false, refusal: 'no developer launch record', hook: false })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('outside the pre-push hook')
    expect(state.lastPushRefusal).toBeNull()
  })
})

describe('a clean worktree with an open pull request', () => {
  test('publishes nothing', async () => {
    const world = makeWorld({ dirty: [], pr: { number: 7 }, prBody: PR_BODY })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
    expect(result).toMatchObject({ ok: true, result: { pushedHead: 'head-0' } })
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
    expect(world.opened).toEqual([])
    const turn = await publishDeveloperTurn({
      worktreePath: process.cwd(),
      branch: BRANCH,
      turnPreStop: null,
      findOpenPullRequest: () => world.pr,
      readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
      fetchDeveloperStop: async () => null,
      noPushDetail: () => 'none',
      refusal: () => {
        throw new Error('must not refuse')
      }
    })
    expect(turn).toEqual({ kind: 'nothing' })
  })

  test('a Developer stop that cannot be read is never taken for no stop', async () => {
    await expect(
      publishDeveloperTurn({
        worktreePath: process.cwd(),
        branch: BRANCH,
        turnPreStop: null,
        findOpenPullRequest: () => null,
        readUnpushedWork: () => ({ dirtyFiles: [], aheadCount: 0 }),
        fetchDeveloperStop: async () => {
          throw new Error('the tracker did not answer')
        },
        noPushDetail: () => 'none',
        refusal: () => {
          throw new Error('must not refuse')
        }
      })
    ).rejects.toThrow('the tracker did not answer')
  })

  test('a restart with the pull request open attaches without a second commit, push or open', async () => {
    const world = makeWorld({ dirty: [], pr: { number: 7 }, prBody: PR_BODY })
    // A fresh process: new publication state, a new context, the pull request already open.
    const state = createLivePublicationState(null)
    state.turnPreHead = world.head
    const context = createLiveDeveloperContext(paramsFor(world, state))
    const published = await context.publishChanges(HEADER)
    expect(published.ok).toBe(true)
    const opened = await context.openPullRequest('[t] 8 — Title', PR_BODY)
    expect(opened.ok).toBe(false)
    if (!opened.ok) {
      expect(opened.error.check).toBe('pr-exists')
      expect(opened.error.output).toContain('already open')
    }
    expect(world.commits).toEqual([])
    expect(world.pushes).toEqual([])
    expect(world.opened).toEqual([])
  })

  test('a second open of the same pull request is refused, so the invariant holds without a restart', async () => {
    const world = makeWorld()
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const context = createLiveDeveloperContext(paramsFor(world, state))
    await context.publishChanges(HEADER)
    expect((await context.openPullRequest('[t] 8 — Title', PR_BODY)).ok).toBe(true)
    const again = await context.openPullRequest('[t] 8 — Title', PR_BODY)
    expect(again.ok).toBe(false)
    expect(world.opened).toHaveLength(1)
  })
})

describe('invariants asserted on the shared context', () => {
  // INV-032: a pull request already open for the branch is never opened a second time.
  test('INV-032: the duplicate open is refused naming the open pull request', async () => {
    const world = makeWorld({ pr: { number: 7 }, prBody: PR_BODY })
    const result = await createLiveDeveloperContext(paramsFor(world)).openPullRequest('[t] 8 — Title', PR_BODY)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.output).toContain('pull request 7 is already open')
    expect(world.opened).toEqual([])
  })

  // INV-035: publishing again in one turn, and retrying a refused push, never makes a second commit.
  test('INV-035: a repeated publish and a retried push make one commit', async () => {
    const world = makeWorld()
    world.pushResults.push({ ok: false, refusal: 'hook says no', hook: true })
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const context = createLiveDeveloperContext(paramsFor(world, state))
    await context.publishChanges(HEADER)
    await context.publishChanges(HEADER)
    await context.publishChanges(HEADER)
    expect(world.commits).toHaveLength(1)
  })

  // INV-121: refresh_evidence regenerates the body for the head and records the beyond-Surface block afterwards.
  test('INV-121: refresh_evidence refreshes the open pull request and rewrites the beyond-Surface record', async () => {
    const world = makeWorld({ pr: { number: 7 }, prBody: PR_BODY, changed: [OUTSIDE] })
    const result = await createLiveDeveloperContext(paramsFor(world)).refreshEvidence()
    expect(result).toEqual({ ok: true, result: { head: 'head-0', checksPassed: true, evidence: 'evidence' } })
    // A body of the earlier layout is converted whole first, then the record is written into the converted body.
    expect(world.bodyWrites).toHaveLength(2)
    for (const body of world.bodyWrites) expect(body.startsWith('This change covers keep the list saved.')).toBe(true)
    expect(world.bodyWrites[1]).toContain(OUTSIDE)
  })

  test('INV-121: refresh_evidence with no open pull request is refused, writing nothing', async () => {
    const world = makeWorld()
    const result = await createLiveDeveloperContext(paramsFor(world)).refreshEvidence()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.check).toBe('no-open-pr')
    expect(world.bodyWrites).toEqual([])
  })
})

describe('read_pull_request', () => {
  test('returns the job-log tail of each failed check', async () => {
    const world = makeWorld({ pr: { number: 7 } })
    const failedChecks = failedCheckLogsOnHead(
      'head-0',
      () => [
        { name: 'unit', id: 41 },
        { name: 'workflow ci', id: 99, detail: 'workflow ci run 99 ended failure' }
      ],
      (id) => (id === 41 ? 'expected 1, received 2' : null)
    )
    world.view = {
      prNumber: 7,
      state: 'OPEN',
      head: 'head-0',
      checks: [],
      reviews: [],
      body: PR_BODY,
      failedChecks
    }
    const result = await createLiveDeveloperContext(paramsFor(world)).readPullRequest()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // The workflow-level failure has no job log; the job's own tail reaches the Developer.
    expect(result.result.failedChecks).toEqual([{ check: 'unit', runId: 41, logTail: 'expected 1, received 2' }])
  })
})

describe('the unpublished-turn prompt', () => {
  test('quotes the refusal and tells the Developer to fix its cause', () => {
    const prompt = commitAndPushPrompt('lint failed', 'Publish through the tools.', 'vinaya')
    expect(prompt).toContain('lint failed')
    expect(prompt).toContain('Fix the cause of that refusal')
    expect(commitAndPushPrompt(null, 'Publish through the tools.', 'vinaya')).not.toContain(
      'refused by the pre-push hook'
    )
  })
})

describe('the Broker-governed push', () => {
  // INV-037: with no launch record to authenticate against, the push is refused and nothing is pushed.
  test('INV-037: a push with no developer launch record is refused before git runs', () => {
    let pushed = false
    const result = defaultPushTaskBranch(
      {
        task: 987_654_321,
        branch: BRANCH,
        sha: 'commit-1',
        touchedPaths: [OWN],
        surface: null,
        round: 1,
        agent: 'claude',
        repo: null,
        worktreePath: '/nonexistent'
      },
      () => {
        pushed = true
      }
    )
    expect(result).toMatchObject({ ok: false, hook: false })
    if (!result.ok) expect(result.refusal).toContain('no developer launch record for task 987654321')
    expect(pushed).toBe(false)
  })
})

describe('mergeInProgress', () => {
  test('a default-branch merge resolved to the branch side still reads as in progress, and committing concludes it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-merge-probe-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'probe.md'), 'base\n')
    git('add', '-A')
    git('commit', '-qm', 'base')
    git('checkout', '-qb', 'task')
    writeFileSync(join(dir, 'probe.md'), 'ours\n')
    git('commit', '-qam', 'ours')
    git('checkout', '-q', 'main')
    writeFileSync(join(dir, 'probe.md'), 'theirs\n')
    git('commit', '-qam', 'theirs')
    git('checkout', '-q', 'task')
    expect(() => git('merge', '--no-commit', 'main')).toThrow()
    writeFileSync(join(dir, 'probe.md'), 'ours\n')
    git('add', '-A')
    expect(git('status', '--porcelain').trim()).toBe('')
    expect(mergeInProgress(dir)).toBe(true)
    git('commit', '-qm', 'merge main')
    expect(mergeInProgress(dir)).toBe(false)
    expect(git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toHaveLength(3)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('the ruling that continued a halted run', () => {
  const pause = { task: 8, round: 1, head: 'h', escalationId: 'esc-1' }
  const resolution = (over: Record<string, unknown> = {}) => ({
    escalationId: 'esc-1',
    decision: 'resume',
    authenticatedBy: 'daniboomerang',
    authenticatedFrom: '7-2',
    ...over
  })
  const read = (
    resolved: Record<string, unknown> | null,
    kind: ReturnType<typeof fakeKind> = 'continue',
    held: unknown = pause
  ) =>
    readNonScopeContinuation('/runtime', 8, {
      readPause: (() => held) as never,
      readResolution: (() => resolved) as never,
      readRulingKind: (() => kind) as never
    })
  const fakeKind = (): string | null => null

  test('a non-scope ruling is reported with its identity and kind', async () => {
    expect(await read(resolution())).toEqual({ rulingId: '7-2', kind: 'continue' })
    expect(await read(resolution({ authenticatedFrom: 'issue-8-1' }), 'answer')).toEqual({
      rulingId: 'issue-8-1',
      kind: 'answer'
    })
  })

  test('a scope ruling, a legacy untyped one and an unknown kind lift the guard', async () => {
    for (const kind of ['widen-surface', 'change-objectives', 'waive', 'untyped', 'malformed'])
      expect(await read(resolution(), kind)).toBeNull()
  })

  test('no pause, no resolution, a cancel, a self-recovery and a non-ruling identity continue by no ruling', async () => {
    expect(await read(resolution(), 'continue', null)).toBeNull()
    expect(await read(null)).toBeNull()
    expect(await read(resolution({ decision: 'cancel' }))).toBeNull()
    expect(await read(resolution({ authenticatedBy: 'driver-self' }))).toBeNull()
    expect(await read(resolution({ authenticatedFrom: '7-usage-limit-reset' }))).toBeNull()
  })

  test('a ruling that is missing or ambiguous is refused rather than read as scope or operational', async () => {
    await expect(read(resolution(), null)).rejects.toThrow('no single principal ruling comment')
  })
})

describe('agent settings at publication', () => {
  const SETTINGS = ['.claude/settings.json', '.claude/hooks/guard.sh', '.codex/config.toml', '.mcp.json']

  // The production push: the Developer's launch record, the Broker and its protected-path policy.
  const realPush = (pushed: string[]) => (input: PushInput) =>
    defaultPushTaskBranch(input, () => {
      pushed.push(input.sha)
    })

  for (const agent of ['claude', 'codex'] as const) {
    test(`agent settings: ${agent} is refused with every file named and both next steps, and nothing is pushed`, async () => {
      await withPublicationLaunch(runtimeRoot, agent, async () => {
        const world = makeWorld({ changed: [OWN, ...SETTINGS] })
        const pushed: string[] = []
        world.push = realPush(pushed)
        const state = createLivePublicationState(BASE)
        state.turnPreHead = world.head
        const result = await createLiveDeveloperContext({ ...paramsFor(world, state), agent }).publishChanges(HEADER)
        expect(result.ok).toBe(false)
        if (result.ok) return
        expect(result.error).toMatchObject({ errorClass: 'policy_refusal', check: 'protected-path' })
        expect(result.error.output).toContain('protected administrative policy path')
        for (const path of SETTINGS) expect(result.error.output).toContain(`- \`${path}\``)
        expect(result.error.output).not.toContain(OWN)
        expect(result.error.output).toContain('Restore each file as the default branch has it')
        expect(result.error.output).toContain('widen_surface')
        expect(world.commits).toEqual([])
        expect(pushed).toEqual([])
        expect(world.remote).toBe('head-0')
      })
    })
  }

  test('agent settings: the refusal names only the files the task changed, not one only the default branch moved', async () => {
    const world = makeWorld({ changed: ['.mcp.json', '.codex/config.toml'] })
    world.push = brokerPush(() => runtimeRoot)
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const deps = {
      ...fakeDeps(world),
      readDefaultBranchTip: () => 'tip-1',
      classifyAgainstDefaultTip: () => ({ sameAsTip: [], mainDrift: ['.codex/config.toml'], taskChanged: [] })
    }
    const result = await createLiveDeveloperContext(paramsFor(world, state, deps)).publishChanges(HEADER)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.output).toContain('- `.mcp.json`')
    expect(result.error.output).not.toContain('- `.codex/config.toml`')
  })

  test('agent settings: a generated .mcp.json stays out of the push that follows a rebase', async () => {
    const world = makeWorld({ changed: ['.mcp.json', '.codex/config.toml'] })
    const leased: Array<readonly string[]> = []
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const deps = {
      ...fakeDeps(world),
      readDefaultBranchTip: () => 'tip-1',
      classifyAgainstDefaultTip: () => ({ sameAsTip: [], mainDrift: ['.codex/config.toml'], taskChanged: [] }),
      rebaseOntoDefaultTip: () => ({ ok: true as const, head: 'rebased-1' }),
      gitWorktreeChangedPaths: (_worktree: string, base: string) =>
        base === 'tip-1' ? [OWN, '.mcp.json'] : ['.mcp.json', '.codex/config.toml'],
      pushTaskBranchWithLease: (input: PushInput) => {
        leased.push(input.touchedPaths)
        return { ok: true as const }
      }
    }
    const result = await createLiveDeveloperContext({
      ...paramsFor(world, state, deps as never),
      generatedOutputs: { produce: () => ({ ok: true, committed: null }), verify: () => new Set(['.mcp.json']) }
    }).publishChanges(HEADER)
    expect(result.ok).toBe(true)
    expect(leased).toEqual([[OWN]])
  })

  test('agent settings: the same files inside the Surface are pushed', async () => {
    await withPublicationLaunch(runtimeRoot, 'claude', async () => {
      const world = makeWorld({
        changed: SETTINGS,
        surface: { in: ['.claude/settings.json', '.claude/hooks/**', '.codex', '.mcp.json'], out: [] }
      })
      const pushed: string[] = []
      world.push = realPush(pushed)
      const state = createLivePublicationState(BASE)
      state.turnPreHead = world.head
      const result = await createLiveDeveloperContext(paramsFor(world, state)).publishChanges(HEADER)
      expect(result).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
      expect(pushed).toEqual(['commit-1'])
    })
  })

  /** A live context over a real repository: the real diff, classification, rebase and commit. */
  function overRepository(
    repo: ReturnType<typeof makeGeneratedOutputRepo>,
    base: string,
    generatedOutputs?: GeneratedOutputControl
  ) {
    const pushed: Array<readonly string[]> = []
    const tip = repo.git('rev-parse', 'main').trim()
    const world = makeWorld({ remote: null })
    const broker = brokerPush(() => runtimeRoot)
    const push = (input: PushInput) => {
      const result = broker(input)
      if (result.ok) pushed.push(input.touchedPaths)
      return result
    }
    const state = createLivePublicationState(base)
    state.turnPreHead = repo.git('rev-parse', 'HEAD').trim()
    const context = createLiveDeveloperContext({
      ...paramsFor(world, state, {
        ...fakeDeps(world),
        readWorktreeHead: () => repo.git('rev-parse', 'HEAD').trim(),
        readUnpushedWorkDetail: () => ({ dirtyFiles: [], aheadCount: 1 }),
        gitMergeBase: async () => repo.git('merge-base', 'HEAD', 'main').trim(),
        gitWorktreeChangedPaths: defaultGitWorktreeChangedPaths,
        readDefaultBranchTip: () => tip,
        classifyAgainstDefaultTip: defaultClassifyAgainstDefaultTip,
        rebaseOntoDefaultTip: defaultRebaseOntoDefaultTip,
        pushTaskBranch: push,
        pushTaskBranchWithLease: (input: PushInput) => ({ lease: false, ...push(input) })
      }),
      worktree: repo.root,
      ...(generatedOutputs ? { generatedOutputs } : {})
    })
    return { context, pushed }
  }

  test('agent settings: a settings file moved to another name is refused at the push', async () => {
    const repo = makeGeneratedOutputRepo(null)
    try {
      repo.git('checkout', '-q', 'main')
      for (const path of SETTINGS) repo.write(path, `the content of ${path}\n`)
      repo.commit('Chore: settings')
      repo.git('checkout', '-q', 'task/fixture/1')
      repo.git('merge', '-q', '--no-edit', 'main')
      const base = repo.git('rev-parse', 'HEAD').trim()
      mkdirSync(join(repo.root, 'notes'))
      for (const [index, path] of SETTINGS.entries()) repo.git('mv', path, `notes/moved-${index}`)
      repo.commit('Feat(engine): move the settings')
      const { context, pushed } = overRepository(repo, base)
      const result = await context.publishChanges(HEADER)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error.check).toBe('protected-path')
      for (const path of SETTINGS) expect(result.error.output).toContain(`- \`${path}\``)
      expect(pushed).toEqual([])
    } finally {
      repo.cleanup()
    }
  })

  for (const merged of [true, false]) {
    test(`agent settings: a file the default branch brought is not refused, ${merged ? 'merged' : 'not merged'}`, async () => {
      const repo = makeGeneratedOutputRepo(null)
      try {
        repo.git('config', 'user.name', 't')
        repo.git('config', 'user.email', 't@t')
        repo.git('config', 'commit.gpgsign', 'false')
        const base = repo.git('rev-parse', 'HEAD').trim()
        repo.write('notes/own.txt', 'the task change\n')
        repo.commit('Feat(engine): the task change')
        repo.git('checkout', '-q', 'main')
        for (const path of SETTINGS) repo.write(path, 'from the default branch\n')
        repo.commit('Chore: the default branch changes the settings')
        repo.git('checkout', '-q', 'task/fixture/1')
        if (merged) repo.git('merge', '-q', '--no-edit', '--no-ff', 'main')
        const { context, pushed } = overRepository(repo, base)
        const result = await context.publishChanges(HEADER)
        expect(result).toMatchObject({ ok: true })
        expect(pushed).toEqual([['notes/own.txt']])
      } finally {
        repo.cleanup()
      }
    })
  }

  test('agent settings: .mcp.json and the hook script from a verified generated commit are not refused', async () => {
    const outputs = ['.claude/hooks/track-transcript.sh', '.mcp.json']
    const repo = makeGeneratedOutputRepo({ 'managed-files': outputs })
    try {
      const base = repo.git('rev-parse', 'HEAD').trim()
      repo.git('config', 'user.name', 't')
      repo.git('config', 'user.email', 't@t')
      repo.git('config', 'commit.gpgsign', 'false')
      repo.write('notes/own.txt', 'the task change\n')
      repo.commit('Feat(engine): the task change')
      const control = createGeneratedOutputControl({
        worktree: repo.root,
        runtimeRoot,
        task: 8,
        trustedRefs: () => ['main'],
        runProgram: (tree) => {
          for (const path of outputs) {
            mkdirSync(dirname(join(tree, path)), { recursive: true })
            writeFileSync(join(tree, path), 'generated\n')
          }
          return { ok: true, output: '{"ok":true}' }
        }
      })
      const { context, pushed } = overRepository(repo, base, control)
      const result = await context.publishChanges(HEADER)
      expect(result).toMatchObject({ ok: true })
      for (const path of outputs) expect(repo.git('show', `HEAD:${path}`)).toBe('generated\n')
      expect(pushed).toEqual([['notes/own.txt']])
    } finally {
      repo.cleanup()
    }
  })
})

describe('a protected change is refused before anything of the branch runs', () => {
  const HOOK = '.vinaya/hooks/pre-commit'
  const WORKFLOW_FILE = '.github/workflows/ci.yml'
  const NAMED: IssueSurface = { in: ['apps/cli/**', '.vinaya/hooks/**'], out: [] }

  /** A task branch cut from a default branch that already holds the hook and a workflow file. */
  function taskRepo(config: unknown | null = null) {
    const repo = makeGeneratedOutputRepo(config)
    repo.git('config', 'user.name', 't')
    repo.git('config', 'user.email', 't@t')
    repo.git('config', 'commit.gpgsign', 'false')
    repo.git('checkout', '-q', 'main')
    repo.write(HOOK, 'original\n')
    repo.write(WORKFLOW_FILE, 'original\n')
    repo.commit('Chore: the protected files')
    repo.git('checkout', '-q', 'task/fixture/1')
    repo.git('merge', '-q', '--ff-only', 'main')
    return repo
  }

  function session(
    repo: ReturnType<typeof makeGeneratedOutputRepo>,
    agent: 'claude' | 'codex',
    options: { surface?: IssueSurface; generatedOutputs?: GeneratedOutputControl } = {}
  ) {
    const git = (...args: string[]) => repo.git(...args).trim()
    const base = git('merge-base', 'HEAD', 'main')
    const started: string[] = []
    const hookAtCommit: string[] = []
    const world = makeWorld({ remote: null, surface: options.surface ?? makeWorld().surface })
    const state = createLivePublicationState(base)
    state.turnPreHead = git('rev-parse', 'HEAD')
    const context = createLiveDeveloperContext({
      ...paramsFor(world, state, {
        ...fakeDeps(world),
        readWorktreeHead: () => git('rev-parse', 'HEAD'),
        readUnpushedWorkDetail,
        gitMergeBase: async () => git('merge-base', 'HEAD', 'main'),
        gitWorktreeChangedPaths: defaultGitWorktreeChangedPaths,
        readDefaultBranchTip: () => git('rev-parse', 'main'),
        readMergedDefaultCommit: (worktree, since) => defaultReadMergedDefaultCommit(worktree, since, repo.root),
        classifyAgainstDefaultTip: defaultClassifyAgainstDefaultTip,
        buildVendoredCliIfMissing: () => {
          started.push('build')
        },
        commitWorktree: (worktree, header) => {
          started.push('commit')
          hookAtCommit.push(readFileSync(join(worktree, HOOK), 'utf8'))
          return defaultCommitWorktree(worktree, header)
        },
        pushTaskBranch: (input) => {
          started.push('push')
          return brokerPush(() => runtimeRoot)(input)
        },
        runWorktreeChecks: async () => {
          started.push('checks')
          return { passed: true, output: '' }
        }
      }),
      worktree: repo.root,
      agent,
      helpers: {
        ownChangesRangeBase,
        defaultGitWorktreeUntrackedPaths,
        worktreeCheckEnv: (input) => ({ BRANCH: input.branch })
      },
      ...(options.generatedOutputs ? { generatedOutputs: options.generatedOutputs } : {})
    })
    return { context, started, hookAtCommit, state }
  }

  async function expectRefused(run: ReturnType<typeof session>, named: string[]) {
    for (const call of [() => run.context.publishChanges(HEADER), () => run.context.runChecks()]) {
      const result = await call()
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toMatchObject({ check: 'protected-path', effectState: 'not_started' })
      expect(result.error.output).toContain('protected administrative policy path')
      expect(result.error.output).toContain('Restore each file as the default branch has it')
      expect(result.error.output).toContain('widen_surface')
      for (const path of named) expect(result.error.output).toContain(`- \`${path}\``)
    }
    expect(run.started).toEqual([])
  }

  for (const agent of ['claude', 'codex'] as const) {
    for (const committed of [false, true]) {
      const state = committed ? 'already committed' : 'uncommitted'

      test(`${agent}: an unnamed protected change, ${state}, starts no build, commit, push or check`, async () => {
        const repo = taskRepo()
        try {
          repo.write(HOOK, 'edited\n')
          repo.write('.vinaya/Hooks-new/unrelated.txt', 'x\n')
          repo.write('.vinaya/hooks/added', 'new\n')
          if (committed) repo.commit('Feat(engine): edit the hooks')
          await expectRefused(session(repo, agent), [HOOK, '.vinaya/hooks/added'])
        } finally {
          repo.cleanup()
        }
      })

      test(`${agent}: the same change, ${state}, goes on when the Surface names the folder`, async () => {
        const repo = taskRepo()
        try {
          await withPublicationLaunch(runtimeRoot, agent, async () => {
            repo.write(HOOK, 'edited\n')
            if (committed) repo.commit('Feat(engine): edit the hooks')
            const run = session(repo, agent, { surface: NAMED })
            expect(await run.context.runChecks()).toMatchObject({ ok: true })
            expect(await run.context.publishChanges(HEADER)).toMatchObject({ ok: true })
            expect(run.started).toContain('checks')
            expect(run.started).toContain('push')
          })
        } finally {
          repo.cleanup()
        }
      })
    }

    test(`${agent}: the refusal runs no hook of the worktree, not even while reading it`, async () => {
      const repo = taskRepo()
      try {
        const marker = join(runtimeRoot, 'hook-ran')
        repo.git('config', 'core.hooksPath', '.vinaya/hooks')
        repo.write('.vinaya/hooks/post-index-change', `#!/bin/sh\ntouch '${marker}'\n`)
        chmodSync(join(repo.root, '.vinaya/hooks/post-index-change'), 0o755)
        // Stale stat data makes a plain `git status` rewrite the index, which runs that hook.
        utimesSync(join(repo.root, WORKFLOW_FILE), new Date(0), new Date(0))
        await expectRefused(session(repo, agent), ['.vinaya/hooks/post-index-change'])
        expect(existsSync(marker)).toBe(false)
      } finally {
        repo.cleanup()
      }
    })

    test(`${agent}: a hook folder reached through a link is refused, though every file in it reads the same`, async () => {
      const repo = taskRepo()
      try {
        cpSync(join(repo.root, '.vinaya'), join(repo.root, 'x'), { recursive: true })
        repo.write('x/hooks/post-commit', '#!/bin/sh\n')
        rmSync(join(repo.root, '.vinaya'), { recursive: true })
        symlinkSync('x', join(repo.root, '.vinaya'))
        await expectRefused(session(repo, agent), ['.vinaya', HOOK])
      } finally {
        repo.cleanup()
      }
    })

    test(`${agent}: a protected file only the default branch moved is accepted`, async () => {
      const repo = taskRepo()
      try {
        repo.write('notes/own.txt', 'the task change\n')
        repo.commit('Feat(engine): the task change')
        repo.git('checkout', '-q', 'main')
        repo.write(HOOK, 'moved on the default branch\n')
        repo.commit('Chore: move the hook')
        repo.git('checkout', '-q', 'task/fixture/1')
        repo.git('merge', '-q', '--no-edit', '--no-ff', 'main')
        repo.git('checkout', '-q', 'main')
        repo.write(WORKFLOW_FILE, 'moved again\n')
        repo.commit('Chore: move the workflow')
        repo.git('checkout', '-q', 'task/fixture/1')
        expect(await session(repo, agent).context.runChecks()).toMatchObject({ ok: true })
      } finally {
        repo.cleanup()
      }
    })

    test(`${agent}: a merge left open brings protected files in, and only the Developer's own edit is refused`, async () => {
      const repo = taskRepo()
      try {
        repo.write('notes/own.txt', 'the task change\n')
        repo.commit('Feat(engine): the task change')
        repo.git('checkout', '-q', 'main')
        repo.write(HOOK, 'merged version\n')
        repo.write('.vinaya/hooks/pre-push', 'brought in\n')
        repo.commit('Chore: change the hooks')
        repo.git('checkout', '-q', 'task/fixture/1')
        repo.git('merge', '-q', '--no-commit', '--no-ff', 'main')
        expect(await session(repo, agent).context.runChecks()).toMatchObject({ ok: true })
        // The default branch moves on: the files of the open merge are still those of the commit being merged.
        repo.git('update-ref', 'refs/heads/main', moveMain(repo))
        expect(await session(repo, agent).context.runChecks()).toMatchObject({ ok: true })
        repo.write(HOOK, 'the Developer edit\n')
        await expectRefused(session(repo, agent), [HOOK])
        // Keeping the content from before the merge is the Developer's edit too.
        repo.write(HOOK, 'original\n')
        await expectRefused(session(repo, agent), [HOOK])
      } finally {
        repo.cleanup()
      }
    })

    test(`${agent}: a hand edit of a generated hook is put back before the commit and accepted`, async () => {
      const repo = taskRepo({ 'managed-files': [HOOK] })
      try {
        await withPublicationLaunch(runtimeRoot, agent, async () => {
          const control = createGeneratedOutputControl({
            worktree: repo.root,
            runtimeRoot,
            task: 8,
            trustedRefs: () => ['main'],
            runProgram: (tree) => {
              mkdirSync(dirname(join(tree, HOOK)), { recursive: true })
              writeFileSync(join(tree, HOOK), 'original\n')
              return { ok: true, output: '{"ok":true}' }
            }
          })
          repo.write(HOOK, 'the Developer edit\n')
          repo.write('notes/own.txt', 'the task change\n')
          const run = session(repo, agent, { generatedOutputs: control })
          expect(await run.context.publishChanges(HEADER)).toMatchObject({ ok: true })
          expect(run.hookAtCommit).toEqual(['original\n'])
          expect(repo.git('show', `HEAD:${HOOK}`)).toBe('original\n')
        })
      } finally {
        repo.cleanup()
      }
    })

    for (const form of ['in the worktree too', 'in the commit only', 'behind an index mark'] as const) {
      test(`${agent}: a hook edit in a commit that forges the generated trailer, ${form}, is put back`, async () => {
        const repo = taskRepo({ 'managed-files': [HOOK] })
        try {
          await withPublicationLaunch(runtimeRoot, agent, async () => {
            const control = createGeneratedOutputControl({
              worktree: repo.root,
              runtimeRoot,
              task: 8,
              trustedRefs: () => ['main'],
              runProgram: (tree) => {
                mkdirSync(dirname(join(tree, HOOK)), { recursive: true })
                writeFileSync(join(tree, HOOK), 'original\n')
                return { ok: true, output: '{"ok":true}' }
              }
            })
            repo.write(HOOK, 'the Developer edit\n')
            repo.commit('Chore(engine): forged\n\nVinaya-Generated-Output: managed-files')
            if (form === 'in the commit only') repo.write(HOOK, 'original\n')
            if (form === 'behind an index mark') repo.git('update-index', '--assume-unchanged', HOOK)
            repo.write('notes/own.txt', 'the task change\n')
            const run = session(repo, agent, { generatedOutputs: control })
            expect(await run.context.publishChanges(HEADER)).toMatchObject({ ok: true })
            expect(run.hookAtCommit).toEqual(['original\n'])
            expect(repo.git('show', `HEAD:${HOOK}`)).toBe('original\n')
            expect(readFileSync(join(repo.root, HOOK), 'utf8')).toBe('original\n')
          })
        } finally {
          repo.cleanup()
        }
      })
    }

    for (const mark of ['--assume-unchanged', '--skip-worktree']) {
      test(`${agent}: an edit hidden by ${mark}, of a hook and of the configuration, is refused`, async () => {
        const repo = taskRepo({})
        try {
          repo.git('update-index', mark, HOOK, 'vinaya.config.json')
          repo.write(HOOK, 'edited\n')
          repo.write('vinaya.config.json', '{ "edited": true }\n')
          await expectRefused(session(repo, agent), [HOOK, 'vinaya.config.json'])
        } finally {
          repo.cleanup()
        }
      })
    }

    test(`${agent}: a graft cannot make a committed protected change read as the default branch's`, async () => {
      const repo = taskRepo()
      try {
        repo.write(HOOK, 'edited\n')
        repo.commit('Feat(engine): edit the hook')
        const head = repo.git('rev-parse', 'HEAD').trim()
        repo.write('.git/info/grafts', `${repo.git('rev-parse', 'main').trim()} ${head}\n`)
        await expectRefused(session(repo, agent), [HOOK])
      } finally {
        repo.cleanup()
      }
    })

    test(`${agent}: a moved local origin/main declares no output and supplies no put-back base`, async () => {
      const repo = taskRepo({})
      try {
        repo.write('vinaya.config.json', JSON.stringify({ generatedOutputs: { 'managed-files': [HOOK] } }))
        repo.write(HOOK, 'edited\n')
        repo.commit('Feat(engine): declare the hook and edit it')
        repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
        const control = createGeneratedOutputControl({
          worktree: repo.root,
          runtimeRoot,
          task: 8,
          trustedRefs: () =>
            remoteDefaultRefs(repo.root, repo.root, {
              readDefaultBranchTip: () => repo.git('rev-parse', 'main').trim()
            })
        })
        expect([...(control.outputPaths?.() ?? [])]).toEqual([])
        await expectRefused(session(repo, agent, { generatedOutputs: control }), [HOOK, 'vinaya.config.json'])
      } finally {
        repo.cleanup()
      }
    })
  }

  test('under a shallow file no changed path is sorted as the default branch drift', () => {
    const repo = taskRepo()
    try {
      repo.write(HOOK, 'edited\n')
      repo.commit('Feat(engine): edit the hook')
      const head = repo.git('rev-parse', 'HEAD').trim()
      const tip = repo.git('rev-parse', 'main').trim()
      const sort = () => defaultClassifyAgainstDefaultTip(repo.root, head, tip, [HOOK], null)
      expect(sort()?.taskChanged).toEqual([HOOK])
      repo.write('.git/shallow', `${tip}\n`)
      expect(sort()).toBeNull()
    } finally {
      repo.cleanup()
    }
  })

  /** A nested repository recorded in the index, whose own configuration names a program git runs to read its file. */
  function nestedRepo(repo: ReturnType<typeof makeGeneratedOutputRepo>): string {
    const marker = join(runtimeRoot, 'nested-ran')
    const nested = join(repo.root, 'notes/nested')
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', nested, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
    repo.write('notes/nested/a.txt', 'a\n')
    git('init', '-q')
    git('add', '.')
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'nested')
    repo.git('add', 'notes/nested')
    git('config', 'filter.probe.clean', `touch '${marker}'; cat`)
    repo.write('notes/nested/.git/info/attributes', '*.txt filter=probe\n')
    utimesSync(join(nested, 'a.txt'), new Date(0), new Date(0))
    return marker
  }

  for (const agent of ['claude', 'codex'] as const) {
    test(`${agent}: nothing configured in a nested repository runs before the refusal or the pre-turn merge`, async () => {
      const repo = taskRepo()
      try {
        const marker = nestedRepo(repo)
        // The default branch records it: one it does not is refused before any protected change is judged.
        repo.git('commit', '-q', '-m', 'Feat(engine): record the nested repository')
        repo.git('branch', '-f', 'main', 'HEAD')
        repo.git('branch', '-f', 'origin/main', 'HEAD')
        repo.write(HOOK, 'edited\n')
        await expectRefused(session(repo, agent), [HOOK])
        // The worktree is clean again, so the pre-turn merge below runs.
        repo.git('checkout', '-q', '--', HOOK)
        repo.git('checkout', '-q', 'main')
        repo.write('notes/moved.txt', 'moved\n')
        repo.git('add', 'notes/moved.txt')
        repo.git('commit', '-q', '-m', 'Chore: move on')
        const tip = repo.git('rev-parse', 'HEAD').trim()
        repo.git('checkout', '-q', 'task/fixture/1')
        utimesSync(join(repo.root, 'notes/nested/a.txt'), new Date(1000), new Date(1000))
        defaultMergeDefaultTip(repo.root, tip, null)
        expect(existsSync(marker)).toBe(false)
        // The program does run for a plain read, so the absence above is the controller's doing.
        utimesSync(join(repo.root, 'notes/nested/a.txt'), new Date(2000), new Date(2000))
        repo.git('status', '--porcelain')
        expect(existsSync(marker)).toBe(true)
      } finally {
        repo.cleanup()
      }
    })

    test(`${agent}: a changed-file listing over a megabyte still names the protected change`, async () => {
      const repo = taskRepo()
      try {
        for (let n = 0; n < 6000; n++) repo.write(`notes/many/${'n'.repeat(190)}-${n}`, '')
        repo.write(HOOK, 'edited\n')
        repo.git('add', '-A')
        await expectRefused(session(repo, agent), [HOOK])
      } finally {
        repo.cleanup()
      }
    })
  }

  test('a changed-file listing that cannot be read is no empty listing', () => {
    const repo = taskRepo()
    try {
      expect(() => defaultGitWorktreeChangedPaths(repo.root, 'no-such-commit')).toThrow()
      expect(() => defaultGitWorktreeUntrackedPaths(runtimeRoot)).toThrow()
    } finally {
      repo.cleanup()
    }
  })

  /** A commit on top of `main` that changes the hook again, made without touching the worktree of the open merge. */
  function moveMain(repo: ReturnType<typeof makeGeneratedOutputRepo>): string {
    const index = join(runtimeRoot, 'move-main.index')
    const env = { ...process.env, GIT_INDEX_FILE: index }
    const run = (args: string[], input?: string) =>
      execFileSync('git', ['-C', repo.root, ...args], { env, encoding: 'utf8', ...(input ? { input } : {}) }).trim()
    run(['read-tree', 'main'])
    const blob = run(['hash-object', '-w', '--stdin'], 'the default branch moved on\n')
    run(['update-index', '--cacheinfo', `100644,${blob},${HOOK}`])
    return run(['commit-tree', run(['write-tree']), '-p', 'main', '-m', 'Chore: move on'])
  }
})

const OWN_HOOK = '.vinaya/hooks/pre-commit'
const OWN_SURFACE: IssueSurface = { in: ['notes/**'], out: [] }

/**
 * A task's worktree and the configured remote, both real, under the live context with the Engine's own operations for
 * the questions of whose change a file is. The forge, the build, the checks and the push are counted fakes.
 */
function ownScene() {
  const hold = mkdtempSync(join(tmpdir(), 'live-own-history-'))
  const remote = join(hold, 'remote.git')
  const root = join(hold, 'repo')
  mkdirSync(remote)
  mkdirSync(root)
  fixtureGit(remote, 'init', '-q', '--bare', '-b', 'main')
  const git = (...args: string[]) => fixtureGit(root, ...args)
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const commit = (message: string) => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@t')
  git('config', 'commit.gpgsign', 'false')
  write(OWN_HOOK, 'original\n')
  write('notes/shared.txt', 'shared\n')
  commit('Chore: first')
  git('push', '-q', remote, 'main')
  git('checkout', '-q', '-b', BRANCH)

  /** Moves the default branch, pushes it, and comes back to the task branch. */
  const moveDefault = (path: string, content: string) => {
    git('checkout', '-q', 'main')
    write(path, content)
    const tip = commit(`Chore: move ${path}`)
    git('push', '-q', remote, 'main')
    git('checkout', '-q', BRANCH)
    return tip
  }

  const started: string[] = []
  const waits: number[] = []
  let onWait: () => void = () => {}
  // The branch's base as the run recorded it before anything was forged.
  const recordedBase = git('rev-parse', 'HEAD')
  const bodyWrites: string[] = []
  const context = (
    agent: 'claude' | 'codex',
    timeoutMs?: number,
    overrides?: Partial<LiveDeveloperContextParams['d']>,
    generatedOutputs?: GeneratedOutputControl
  ) => {
    const world = makeWorld({ remote: null, surface: OWN_SURFACE, pr: { number: 7 }, prBody: PR_BODY })
    const base = recordedBase
    const state = createLivePublicationState(base)
    state.turnPreHead = git('rev-parse', 'HEAD')
    return createLiveDeveloperContext({
      ...paramsFor(world, state, {
        ...fakeDeps(world),
        readWorktreeHead: () => git('rev-parse', 'HEAD'),
        readUnpushedWorkDetail,
        gitMergeBase: async () => base,
        readMergedDefaultCommit: defaultReadMergedDefaultCommit,
        gitWorktreeChangedPaths: defaultGitWorktreeChangedPaths,
        classifyAgainstDefaultTip: defaultClassifyAgainstDefaultTip,
        readDefaultBranchTip: defaultReadDefaultBranchTip,
        buildVendoredCliIfMissing: () => void started.push('build'),
        commitWorktree: (worktree, header) => {
          started.push('commit')
          return defaultCommitWorktree(worktree, header)
        },
        runWorktreeChecks: async () => {
          started.push('checks')
          return { passed: true, output: '' }
        },
        refreshPrEvidence: async () => {
          started.push('report')
          return { head: git('rev-parse', 'HEAD'), checksPassed: true, evidence: 'evidence' }
        },
        updatePrBody: async ({ body }) => void bodyWrites.push(body),
        ...overrides
      }),
      worktree: root,
      agent,
      ...(generatedOutputs ? { generatedOutputs } : {}),
      enginePublication: { remoteUrl: remote, readHead: () => null, push: () => void started.push('push') },
      helpers: {
        ownChangesRangeBase,
        defaultGitWorktreeUntrackedPaths,
        worktreeCheckEnv: (input) => ({ BRANCH: input.branch })
      },
      ownCopy: {
        retryWait: async () => {
          waits.push(1)
          onWait()
        },
        ...(timeoutMs === undefined ? {} : { timeoutMs })
      }
    })
  }
  return {
    hold,
    remote,
    root,
    git,
    write,
    commit,
    moveDefault,
    started,
    bodyWrites,
    waits,
    context,
    copy: ownHistoryPath(runtimeRoot, 8),
    setOnWait: (run: () => void) => {
      onWait = run
    },
    stopRemote: () => renameSync(remote, `${remote}.gone`),
    startRemote: () => renameSync(`${remote}.gone`, remote),
    cleanup: () => rmSync(hold, { recursive: true, force: true })
  }
}

type OwnScene = ReturnType<typeof ownScene>

for (const agent of ['claude', 'codex'] as const) {
  test(`evidence refresh is judged first for ${agent}`, () =>
    withOwnScene(async (scene) => {
      const context = scene.context(agent)
      const paths = [OWN_HOOK, '.vinaya/hooks/new-hook']
      for (const path of paths) scene.write(path, 'changed\n')
      for (const committed of [false, true]) {
        if (committed) scene.commit('Feat(engine): change protected files')
        const result = await context.refreshEvidence()
        expect(result.ok).toBe(false)
        if (result.ok) throw new Error('Evidence refresh accepted a protected change')
        expect(result.error).toMatchObject({ errorClass: 'policy_refusal', check: 'protected-path' })
        for (const path of paths) expect(result.error.output).toContain(path)
        expect(result.error.output).toContain('Restore each file as the default branch has it')
        expect(result.error.output).toContain('widen_surface')
      }
      expect(scene.started).toEqual([])
      expect(scene.bodyWrites).toEqual([])
    }))

  test(`evidence refresh is judged first for ${agent} with a nested repository`, () =>
    withOwnScene(async (scene) => {
      const folder = join(scene.root, 'vendor/nested')
      scene.write('vendor/nested/readme', 'nested fixture\n')
      fixtureGit(folder, 'init', '-q')
      fixtureGit(folder, 'add', '.')
      fixtureGit(folder, 'commit', '-qm', 'nested fixture')
      const result = await scene.context(agent).refreshEvidence()
      expect(result.ok).toBe(false)
      if (result.ok) throw new Error('Evidence refresh accepted a nested repository')
      expect(result.error).toMatchObject({ errorClass: 'policy_refusal', check: 'inner-repository' })
      expect(result.error.output).toContain('vendor/nested')
      expect(scene.started).toEqual([])
      expect(scene.bodyWrites).toEqual([])
    }))

  for (const change of ['named', 'merged', 'open merge', 'generated'] as const) {
    test(`evidence refresh is judged first for ${agent} with an allowed ${change} change`, () =>
      withOwnScene(async (scene) => {
        scene.write('notes/task.txt', 'a task change\n')
        scene.commit('Feat(engine): task change')
        if (change === 'merged' || change === 'open merge') {
          const tip = scene.moveDefault(OWN_HOOK, 'default branch change\n')
          scene.git('merge', '-q', '--no-ff', change === 'merged' ? '--no-edit' : '--no-commit', tip)
        } else {
          scene.write(OWN_HOOK, 'hook change\n')
          if (change === 'generated') scene.commit('Chore(engine): generated hook')
        }
        const context = scene.context(
          agent,
          undefined,
          change === 'named' ? { resolveTaskSurface: () => ({ in: [OWN_HOOK], out: [] }) } : undefined,
          change === 'generated'
            ? { produce: () => ({ ok: true, committed: null }), verify: () => new Set([OWN_HOOK]) }
            : undefined
        )
        expect(await context.refreshEvidence()).toEqual({
          ok: true,
          result: { head: scene.git('rev-parse', 'HEAD'), checksPassed: true, evidence: 'evidence' }
        })
        expect(scene.started).toEqual(['report'])
      }))
  }

  test(`evidence refresh is judged first for ${agent} when the Surface read fails`, () =>
    withOwnScene(async (scene) => {
      const bin = join(scene.hold, 'bin')
      mkdirSync(bin)
      writeFileSync(join(bin, 'gh'), '#!/bin/sh\nprintf "fixture forge unavailable\\n" >&2\nexit 1\n', { mode: 0o755 })
      const previous = process.env.PATH
      process.env.PATH = `${bin}:${previous ?? ''}`
      try {
        const context = scene.context(agent, undefined, { readTaskSurface })
        scene.write(OWN_HOOK, 'hook change\n')
        const result = await context.refreshEvidence()
        expect(result).toMatchObject({
          ok: false,
          error: { errorClass: 'dependency_unavailable', check: 'protected-path', effectState: 'not_started' }
        })
        expect(scene.started).toEqual([])
        expect(scene.bodyWrites).toEqual([])
        scene.git('restore', '--', OWN_HOOK)
        expect((await context.refreshEvidence()).ok).toBe(true)
        expect(scene.started).toEqual(['report'])
      } finally {
        if (previous === undefined) delete process.env.PATH
        else process.env.PATH = previous
      }
    }))
}

async function withOwnScene(run: (scene: OwnScene) => Promise<void>): Promise<void> {
  const scene = ownScene()
  try {
    await run(scene)
  } finally {
    scene.cleanup()
  }
}

/** A check call and a publication both refuse, and nothing of the branch has run. */
async function expectBothRefused(scene: OwnScene, agent: 'claude' | 'codex', checks: readonly string[]) {
  const context = scene.context(agent)
  for (const call of [() => context.runChecks(), () => context.publishChanges(HEADER)]) {
    const result = await call()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(checks).toContain(result.error.check)
    expect(result.error.retryDisposition).toBe('same_attempt')
  }
  expect(scene.started).toEqual([])
}

/** Every file of the copy with its size and write time. */
function filesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((name) => {
      const stat = lstatSync(join(dir, name))
      return `${name} ${stat.isDirectory() ? 'dir' : `${stat.size} ${stat.mtimeMs}`}`
    })
}

/** Ways a Developer can write the worktree's git folder, or its branches, so that git there answers otherwise. */
const FORGERIES: Record<string, (scene: OwnScene) => void> = {
  'a graft': (scene) => {
    const head = scene.git('rev-parse', 'HEAD')
    writeFileSync(join(scene.root, '.git/info/grafts'), `${scene.git('rev-parse', 'main')} ${head}\n`)
  },
  'a replaced commit': (scene) => void scene.git('replace', '-f', 'main', 'HEAD'),
  'a shallow file': (scene) => writeFileSync(join(scene.root, '.git/shallow'), `${scene.git('rev-parse', 'HEAD')}\n`),
  'a moved local default branch': (scene) => {
    scene.git('update-ref', 'refs/heads/main', 'HEAD')
    scene.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  },
  'a changed remote address in the settings': (scene) => {
    const forged = join(scene.hold, 'forged.git')
    execFileSync('git', ['clone', '-q', '--bare', scene.root, forged])
    execFileSync('git', ['-C', forged, 'update-ref', 'refs/heads/main', scene.git('rev-parse', 'HEAD')])
    scene.git('config', 'remote.origin.url', forged)
    scene.git('config', `url.${forged}.insteadOf`, scene.remote)
  },
  'marks in the index': (scene) => void scene.git('update-index', '--assume-unchanged', OWN_HOOK)
}

for (const agent of ['claude', 'codex'] as const) {
  describe(`own copy of the history (${agent})`, () => {
    for (const [name, forge] of Object.entries(FORGERIES)) {
      for (const committed of [false, true]) {
        test(`${name} cannot hide a ${committed ? 'committed' : 'uncommitted'} protected edit`, () =>
          withOwnScene(async (scene) => {
            scene.write(OWN_HOOK, 'edited\n')
            if (committed) scene.commit('Feat(engine): edit the hook')
            forge(scene)
            await expectBothRefused(scene, agent, ['protected-path', 'own-history', 'branch-base'])
          }))
      }
    }

    test('a hand-written record of an open merge cannot give a protected file an older content', () =>
      withOwnScene(async (scene) => {
        const older = scene.git('rev-parse', 'main')
        scene.moveDefault(OWN_HOOK, 'newer\n')
        scene.git('merge', '-q', '--no-edit', '--no-ff', 'main')
        scene.write(OWN_HOOK, 'original\n')
        writeFileSync(join(scene.root, '.git/MERGE_HEAD'), `${older}\n`)
        await expectBothRefused(scene, agent, ['protected-path'])
      }))

    for (const forged of ['a graft', 'a replaced commit', 'a hand-written merge record'] as const) {
      test(`a starting commit forged by ${forged} hides no protected path`, () =>
        withOwnScene(async (scene) => {
          let older = scene.git('rev-parse', 'main')
          if (forged === 'a hand-written merge record') {
            scene.moveDefault(OWN_HOOK, 'newer\n')
            scene.git('merge', '-q', '--no-edit', '--no-ff', 'main')
            scene.write(OWN_HOOK, 'original\n')
            writeFileSync(join(scene.root, '.git/MERGE_HEAD'), `${older}\n`)
          } else {
            scene.write(OWN_HOOK, 'edited\n')
            const head = scene.commit('Feat(engine): edit the hook')
            older = scene.git('rev-parse', 'main')
            // The default branch's tip reads as a child of the task's head, or as holding what that head holds.
            if (forged === 'a graft') writeFileSync(join(scene.root, '.git/info/grafts'), `${older} ${head}\n${head}\n`)
            else scene.git('replace', older, scene.git('commit-tree', 'HEAD^{tree}', '-m', 'Chore: forged'))
          }
          // Plain git in the worktree, which honors what was forged, does not list the file.
          const plain = { ...process.env }
          delete plain.GIT_GRAFT_FILE
          delete plain.GIT_NO_REPLACE_OBJECTS
          const gitAsForged = (...args: string[]) =>
            execFileSync('git', ['-C', scene.root, ...args], {
              env: plain,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'ignore']
            }).trim()
          const start = forged === 'a hand-written merge record' ? older : gitAsForged('merge-base', 'HEAD', 'main')
          expect(gitAsForged('diff', '--name-only', start)).not.toContain(OWN_HOOK)
          await expectBothRefused(scene, agent, ['protected-path'])
        }))
    }

    const NEW_HOOK = '.vinaya/hooks/pre-push'

    test("a line in the worktree's exclude file cannot hide a new protected file", () =>
      withOwnScene(async (scene) => {
        scene.write(NEW_HOOK, 'new\n')
        mkdirSync(join(scene.root, '.git/info'), { recursive: true })
        writeFileSync(join(scene.root, '.git/info/exclude'), `${NEW_HOOK}\n`)
        expect(scene.git('status', '--porcelain', '--untracked-files=all')).toBe('')
        await expectBothRefused(scene, agent, ['protected-path'])
      }))

    test('an ignore file the task wrote cannot hide a new protected file', () =>
      withOwnScene(async (scene) => {
        scene.write(NEW_HOOK, 'new\n')
        scene.write('.vinaya/.gitignore', '*\n')
        expect(scene.git('status', '--porcelain', '--untracked-files=all')).toBe('')
        await expectBothRefused(scene, agent, ['protected-path'])
      }))

    test("a forged tree in the worktree's objects cannot hide a staged protected edit", () =>
      withOwnScene(async (scene) => {
        const committed = scene.git('rev-parse', 'HEAD:.vinaya/hooks')
        scene.write(OWN_HOOK, 'edited\n')
        scene.git('add', '-A')
        const edited = scene.git('rev-parse', `${scene.git('write-tree')}:.vinaya/hooks`)
        const object = (id: string) => join(scene.root, '.git/objects', id.slice(0, 2), id.slice(2))
        rmSync(object(committed), { force: true })
        writeFileSync(object(committed), readFileSync(object(edited)))
        await expectBothRefused(scene, agent, ['protected-path'])
      }))

    test("a repository around the temporary folder does not redirect the remote's listing", () =>
      withOwnScene(async (scene) => {
        const temporary = join(scene.hold, 'temporary')
        mkdirSync(temporary)
        fixtureGit(temporary, 'init', '-q')
        fixtureGit(temporary, 'config', `url.${join(scene.hold, 'elsewhere')}.insteadOf`, scene.remote)
        const before = process.env.TMPDIR
        process.env.TMPDIR = temporary
        try {
          expect(await scene.context(agent).runChecks()).toMatchObject({ ok: true })
        } finally {
          if (before === undefined) delete process.env.TMPDIR
          else process.env.TMPDIR = before
        }
      }))

    test('a copy that lacks a commit after a finished fetch refuses, naming the reason', () =>
      withOwnScene(async (scene) => {
        scene.write('notes/one.txt', 'one\n')
        scene.commit('Feat(engine): one')
        scene.write('notes/two.txt', 'two\n')
        const head = scene.commit('Feat(engine): two')
        writeFileSync(join(scene.root, '.git/shallow'), `${head}\n`)
        const result = await scene.context(agent).runChecks()
        expect(result).toMatchObject({
          ok: false,
          error: { errorClass: 'policy_refusal', retryDisposition: 'same_attempt', check: 'own-history' }
        })
        if (!result.ok) expect(result.error.output).toContain('the copy lacks a commit of the task')
        expect(scene.started).toEqual([])
      }))

    test('a fetch from the worktree that does not end refuses, naming the reason', () =>
      withOwnScene(async (scene) => {
        scene.write('notes/one.txt', 'one\n')
        const first = scene.commit('Feat(engine): one')
        scene.write('notes/two.txt', 'two\n')
        scene.commit('Feat(engine): two')
        // A pipe nobody writes, in place of a tree only the serving of a fetch reads.
        const tree = scene.git('rev-parse', `${first}^{tree}`)
        const object = join(scene.root, '.git/objects', tree.slice(0, 2), tree.slice(2))
        rmSync(object, { force: true })
        execFileSync('mkfifo', [object])
        const result = await scene.context(agent, 3000).runChecks()
        expect(result).toMatchObject({
          ok: false,
          error: { errorClass: 'policy_refusal', retryDisposition: 'same_attempt', check: 'own-history' }
        })
        if (!result.ok) expect(result.error.output).toContain('could not be fetched from the worktree, twice')
        expect(scene.started).toEqual([])
      }))

    test("the copy lies in the task's control folder, out of reach of every writable root", () => {
      const production = join(homedir(), '.vinaya', 'runtime', 'fixture')
      const copy = ownHistoryPath(production, 8)
      expect(copy.startsWith(`${taskControlDir(production, 8)}/`)).toBe(true)
      const roots = [join(homedir(), 'fixture', '.worktrees', 'task'), join(production, 'engine-runs', '8', 'scratch')]
      if (agent === 'codex') roots.push('/tmp', tmpdir())
      expect(controllerStoreReachableBy(copy, roots)).toBeNull()
    })

    test('nothing in the copy changes after the call has returned', () =>
      withOwnScene(async (scene) => {
        scene.write('notes/one.txt', 'one\n')
        scene.commit('Feat(engine): one')
        expect(await scene.context(agent).runChecks()).toMatchObject({ ok: true })
        expect(scene.copy.startsWith(`${taskControlDir(runtimeRoot, 8)}/`)).toBe(true)
        const after = filesOf(scene.copy)
        await new Promise((done) => setTimeout(done, 1500))
        expect(filesOf(scene.copy)).toEqual(after)
      }))
  })

  describe(`own copy accepts the default branch (${agent})`, () => {
    const taskWork = (scene: OwnScene) => {
      scene.write('notes/own.txt', 'the task change\n')
      scene.commit('Feat(engine): the task change')
    }
    const accepted = async (scene: OwnScene) => {
      expect(await scene.context(agent).runChecks()).toMatchObject({ ok: true })
    }

    test("a file the default branch's ignore rules name is no change", () =>
      withOwnScene(async (scene) => {
        scene.moveDefault('.gitignore', '*.log\n')
        scene.git('merge', '-q', '--no-edit', '--no-ff', 'main')
        taskWork(scene)
        scene.write('.vinaya/hooks/debug.log', 'noise\n')
        await accepted(scene)
      }))

    test('a protected path only the default branch moved, merged and committed', () =>
      withOwnScene(async (scene) => {
        taskWork(scene)
        scene.moveDefault(OWN_HOOK, 'moved\n')
        scene.git('merge', '-q', '--no-edit', '--no-ff', 'main')
        await accepted(scene)
      }))

    test('the same in a merge git itself left open', () =>
      withOwnScene(async (scene) => {
        taskWork(scene)
        scene.moveDefault(OWN_HOOK, 'moved\n')
        scene.git('merge', '-q', '--no-commit', '--no-ff', 'main')
        await accepted(scene)
      }))

    test('the same in a merge left open after the default branch moved on', () =>
      withOwnScene(async (scene) => {
        taskWork(scene)
        scene.moveDefault(OWN_HOOK, 'moved\n')
        scene.git('merge', '-q', '--no-commit', '--no-ff', 'main')
        // The default branch moves on without the worktree's merge being touched.
        const other = join(scene.hold, 'other')
        execFileSync('git', ['clone', '-q', scene.remote, other])
        writeFileSync(join(other, OWN_HOOK), 'moved again\n')
        fixtureGit(other, 'config', 'user.name', 't')
        fixtureGit(other, 'config', 'user.email', 't@t')
        fixtureGit(other, '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'Chore: move on')
        fixtureGit(other, 'push', '-q', 'origin', 'main')
        await accepted(scene)
      }))

    test('a second call in the same run fetches into the same copy', () =>
      withOwnScene(async (scene) => {
        const context = scene.context(agent)
        expect(await context.runChecks()).toMatchObject({ ok: true })
        const made = lstatSync(join(scene.copy, 'HEAD')).ino
        writeFileSync(join(scene.copy, 'kept'), '')
        scene.moveDefault(OWN_HOOK, 'moved\n')
        scene.git('merge', '-q', '--no-edit', '--no-ff', 'main')
        expect(await context.runChecks()).toMatchObject({ ok: true })
        expect(lstatSync(join(scene.copy, 'HEAD')).ino).toBe(made)
        expect(existsSync(join(scene.copy, 'kept'))).toBe(true)
      }))
  })

  describe(`own copy without the remote (${agent})`, () => {
    const expectOutage = async (scene: OwnScene) => {
      const result = await scene.context(agent).runChecks()
      expect(result).toMatchObject({
        ok: false,
        error: {
          errorClass: 'dependency_unavailable',
          retryDisposition: 'after_reset',
          effectState: 'not_started',
          check: 'own-history'
        }
      })
      expect(scene.waits).toHaveLength(1)
      expect(scene.started).toEqual([])
      return result.ok ? null : result.error
    }

    test('a check call goes on when the task changed only files of its Surface, also after a restart', () =>
      withOwnScene(async (scene) => {
        const context = scene.context(agent)
        expect(await context.runChecks()).toMatchObject({ ok: true })
        scene.stopRemote()
        scene.write('notes/own.txt', 'the task change\n')
        scene.commit('Feat(engine): the task change')
        scene.write('notes/more.txt', 'uncommitted\n')
        expect(await context.runChecks()).toMatchObject({ ok: true })
        expect(await scene.context(agent).runChecks()).toMatchObject({ ok: true })
        expect(scene.waits).toEqual([])
      }))

    for (const where of ['in a later commit', 'inside the merge', 'uncommitted'] as const) {
      test(`a protected file put back to its earlier content ${where} answers as an outage`, () =>
        withOwnScene(async (scene) => {
          scene.write('notes/own.txt', 'the task change\n')
          scene.commit('Feat(engine): the task change')
          expect(await scene.context(agent).runChecks()).toMatchObject({ ok: true })
          scene.started.length = 0
          scene.moveDefault(OWN_HOOK, 'newer\n')
          if (where === 'inside the merge') {
            scene.git('merge', '-q', '--no-commit', '--no-ff', 'main')
            scene.write(OWN_HOOK, 'original\n')
            scene.commit('Chore(engine): merge')
          } else {
            scene.git('merge', '-q', '--no-edit', '--no-ff', 'main')
            scene.write(OWN_HOOK, 'original\n')
            if (where === 'in a later commit') scene.commit('Feat(engine): put the hook back')
          }
          scene.stopRemote()
          await expectOutage(scene)
        }))
    }

    test('with no copy at all it answers as an outage', () =>
      withOwnScene(async (scene) => {
        scene.stopRemote()
        await expectOutage(scene)
      }))

    test('a remote that answers at the second try lets the call go on', () =>
      withOwnScene(async (scene) => {
        scene.stopRemote()
        scene.setOnWait(() => scene.startRemote())
        expect(await scene.context(agent).runChecks()).toMatchObject({ ok: true })
        expect(scene.waits).toHaveLength(1)
      }))

    test('an outage answer leaves the refusals in a row and the review round as they were', () =>
      withOwnScene(async (scene) => {
        scene.stopRemote()
        const error = await expectOutage(scene)
        const refused: RefusalReceipt = { id: 'a', kind: 'tool_refusal', tool: 'run_checks', round: 1 }
        const outage: RefusalReceipt = {
          id: 'b',
          kind: 'tool_refusal',
          tool: 'run_checks',
          check: error?.check,
          disposition: error?.retryDisposition,
          errorClass: error?.errorClass,
          round: 1
        }
        expect(tallyRefusals([refused, outage])).toEqual(tallyRefusals([refused]))
        expect(newestRoundRefusalIsOutage([refused, outage], 1)).toBe(true)
      }))
  })
}

/**
 * The live context over a real worktree: the reads, the staging and the commit are git's own, the forge and the push
 * are faked, and each thing a refusal must come before is counted.
 */
async function overRealWorktree(
  agent: 'claude' | 'codex',
  prepare: (root: string, hold: string) => void,
  run: (scene: {
    root: string
    hold: string
    context: ReturnType<typeof createLiveDeveloperContext>
    pushed: string[]
    ran: string[]
  }) => Promise<void>
): Promise<void> {
  const hold = mkdtempSync(join(tmpdir(), 'live-inner-'))
  const root = join(hold, 'repo')
  try {
    mkdirSync(root)
    fixtureGit(root, 'init', '-q', '-b', 'main')
    fixtureGit(root, 'config', 'user.name', 'Configured Name')
    fixtureGit(root, 'config', 'user.email', 'configured@example.invalid')
    fixtureGit(root, 'config', 'commit.gpgsign', 'false')
    writeFileSync(join(root, 'a.txt'), 'a\n')
    fixtureGit(root, 'add', 'a.txt')
    fixtureGit(root, 'commit', '-q', '-m', 'first')
    prepare(root, hold)
    const base = fixtureGit(root, 'rev-parse', 'origin/main')
    const pushed: string[] = []
    const ran: string[] = []
    const world = makeWorld({ surface: { in: ['**'], out: [] }, remote: base })
    const deps: ReturnType<typeof fakeDeps> = {
      ...fakeDeps(world),
      readWorktreeHead: () => fixtureGit(root, 'rev-parse', 'HEAD'),
      gitMergeBase: async () => base,
      gitWorktreeChangedPaths: (worktree, from) => defaultGitWorktreeChangedPaths(worktree, from),
      readUnpushedWorkDetail: (worktree) => readUnpushedWorkDetail(worktree),
      gitWorktreeDiffText: () => '',
      buildVendoredCliIfMissing: () => void ran.push('build'),
      runWorktreeChecks: async () => {
        ran.push('checks')
        return { passed: true, output: '' }
      },
      commitWorktree: (worktree, header) => {
        ran.push('commit')
        return defaultCommitWorktree(worktree, header)
      },
      pushTaskBranch: () => {
        pushed.push(fixtureGit(root, 'rev-parse', 'HEAD'))
        return { ok: true }
      }
    }
    const state = createLivePublicationState(base)
    state.turnPreHead = base
    const context = createLiveDeveloperContext({
      ...paramsFor(world, state, deps),
      worktree: root,
      agent,
      helpers: {
        ownChangesRangeBase: (_worktree, from) => from,
        defaultGitWorktreeUntrackedPaths,
        worktreeCheckEnv: (input) => ({ BRANCH: input.branch })
      }
    })
    await run({ root, hold, context, pushed, ran })
  } finally {
    rmSync(hold, { recursive: true, force: true })
  }
}

for (const agent of ['claude', 'codex'] as const) {
  describe(`a repository inside the worktree that the default branch does not record (${agent})`, () => {
    for (const state of ['committed', 'staged', 'not added'] as const) {
      for (const call of ['publication', 'check call'] as const) {
        test(`one that is ${state} is refused at a ${call} before anything runs`, async () => {
          let inner: ReturnType<typeof innerRepository> | undefined
          const prepare = (root: string, hold: string) => {
            fixtureGit(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
            const form = state === 'staged' ? 'file' : 'folder'
            inner = innerRepository(join(root, 'vendor', 'dep'), join(hold, 'held'), { form })
            askToLookInside(root, 'vendor/dep')
            if (state !== 'not added') fixtureGit(root, 'add', '.gitmodules', 'vendor/dep')
            if (state === 'committed') fixtureGit(root, 'commit', '-q', '-m', 'bring it along')
            writeFileSync(join(root, 'a.txt'), 'edited\n')
            inner.arm()
          }
          await overRealWorktree(agent, prepare, async ({ root, context, pushed, ran }) => {
            const before = [fixtureGit(root, 'rev-parse', 'HEAD'), fixtureGit(root, 'ls-files', '-s')]
            inner!.forget()
            const result = call === 'publication' ? await context.publishChanges(HEADER) : await context.runChecks()
            expect(inner!.starts()).toEqual([])
            expect(result).toMatchObject({
              ok: false,
              error: { check: 'inner-repository', errorClass: 'policy_refusal', effectState: 'not_started' }
            })
            if (result.ok) return
            expect(result.error.output).toContain('`vendor/dep`')
            expect(result.error.fix).toContain('Remove each named folder, or its `.git`')
            expect(ran).toEqual([])
            expect(pushed).toEqual([])
            expect([fixtureGit(root, 'rev-parse', 'HEAD'), fixtureGit(root, 'ls-files', '-s')]).toEqual(before)
          })
        })
      }
    }
  })

  describe(`a repository inside the worktree whose name is not UTF-8 (${agent})`, () => {
    // Some file systems refuse to create such a name, so whether this one can is tried rather than assumed.
    test.skipIf(!holdsNonUtf8Names())('a staged one is refused at the first check call', async () => {
      const prepare = (root: string, hold: string) => {
        fixtureGit(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
        const inner = innerRepository(join(root, 'dep'), join(hold, 'held'))
        const sha = fixtureGit(inner.dir, 'rev-parse', 'HEAD')
        const name = Buffer.from([0x64, 0x65, 0x70, 0xff])
        renameSync(inner.dir, Buffer.concat([Buffer.from(`${root}/`), name]))
        const staged = spawnSync('git', ['update-index', '--add', '-z', '--index-info'], {
          cwd: root,
          input: Buffer.concat([Buffer.from(`160000 ${sha}\t`), name, Buffer.from([0])])
        })
        expect(staged.status).toBe(0)
      }
      await overRealWorktree(agent, prepare, async ({ context, ran }) => {
        const result = await context.runChecks()
        expect(result).toMatchObject({ ok: false, error: { check: 'inner-repository' } })
        if (!result.ok) expect(result.error.output).toContain('not valid UTF-8')
        expect(ran).toEqual([])
      })
    })
  })

  describe(`an inner repository of the default branch (${agent})`, () => {
    for (const form of INNER_FORMS) {
      test(`a publication beside it lists and publishes its new commit, inner .git ${form}`, async () => {
        let inner: ReturnType<typeof innerRepository> | undefined
        const prepare = (root: string, hold: string) => {
          inner = innerRepository(join(root, 'dep'), join(hold, 'held'), { form })
          askToLookInside(root, 'dep')
          fixtureGit(root, 'add', '.gitmodules', 'dep')
          fixtureGit(root, 'commit', '-q', '-m', 'record it')
          fixtureGit(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
          inner.arm()
        }
        await overRealWorktree(agent, prepare, async ({ root, context, pushed }) => {
          const moved = inner!.commit('y')
          writeFileSync(join(inner!.dir, 'only-inside'), 'not committed\n')
          inner!.forget()
          const result = await context.publishChanges(HEADER)
          expect(inner!.starts()).toEqual([])
          expect(result).toMatchObject({ ok: true })
          expect(pushed).toHaveLength(1)
          expect(defaultGitWorktreeChangedPaths(root, 'origin/main')).toEqual(['dep'])
          expect(fixtureGit(root, 'rev-parse', `${pushed[0]}:dep`)).toBe(moved)
        })
      })
    }
  })
}

describe('the summary on an immediate publication', () => {
  const OPENING = 'This change covers keep the list saved.\n\n# Details for the agents\n\n'

  for (const agent of ['claude', 'codex'] as const)
    test(`the body opened and the body edited both start with it (${agent})`, async () => {
      const world = makeWorld()
      const state = createLivePublicationState(BASE)
      state.turnPreHead = world.head
      const context = createLiveDeveloperContext({ ...paramsFor(world, state), agent })
      await context.publishChanges(HEADER)
      expect((await context.openPullRequest('[t] 8 — Title', PR_BODY)).ok).toBe(true)
      const opened = world.opened[0]!.body
      expect(opened.startsWith(`${OPENING}## Report\n\nbody`)).toBe(true)

      expect((await context.updatePullRequestBody('## Report\n\nthe second text')).ok).toBe(true)
      const edited = world.bodyWrites.at(-1)!
      expect(edited.startsWith(`${OPENING}## Report\n\nthe second text`)).toBe(true)
      expect(edited.split('# Details for the agents')).toHaveLength(2)
    })

  test('a task that cannot be read reaches no body writer', async () => {
    const world = makeWorld()
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const deps = {
      ...fakeDeps(world),
      readLinkedTask: async () => {
        throw new Error('the tracker did not answer')
      }
    }
    const context = createLiveDeveloperContext(paramsFor(world, state, deps))
    await context.publishChanges(HEADER)
    const opened = await context.openPullRequest('[t] 8 — Title', PR_BODY)
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.error.output).toContain('the linked task could not be read')
    world.pr = { number: 7 }
    expect((await context.updatePullRequestBody(PR_BODY)).ok).toBe(false)
    expect(world.opened).toEqual([])
    expect(world.bodyWrites).toEqual([])
  })
})

describe('an Evidence refresh that cannot convert an earlier-layout body', () => {
  const refusal = async (overrides: Record<string, unknown>) => {
    const world = makeWorld({ pr: { number: 7 }, prBody: PR_BODY })
    const deps = { ...fakeDeps(world), ...overrides }
    const result = await createLiveDeveloperContext(
      paramsFor(world, createLivePublicationState(BASE), deps)
    ).refreshEvidence()
    if (result.ok) throw new Error('the refresh was not refused')
    return { error: result.error, world }
  }

  test('an unreadable task asks for the same call again, not for a new body', async () => {
    const { error, world } = await refusal({
      readLinkedTask: async () => {
        throw new Error('the tracker refused')
      }
    })
    expect(error).toMatchObject({
      errorClass: 'dependency_unavailable',
      check: 'linked-task',
      effectState: 'not_started'
    })
    expect(world.bodyWrites).toEqual([])
  })

  test('a code host that does not answer the write is an outage to wait out', async () => {
    const { error } = await refusal({
      updatePrBody: async () => {
        throw new Error('gh: Service Unavailable (HTTP 503)')
      }
    })
    expect(error).toMatchObject({
      errorClass: 'dependency_unavailable',
      retryDisposition: 'after_reset',
      check: 'pr-body'
    })
  })

  test('a body the checks refuse is still a refusal of the body', async () => {
    const { error } = await refusal({
      validatePrBodyForCreate: async () => [{ check: 'body-shape', message: 'refused', group: 'other' }]
    })
    expect(error).toMatchObject({ errorClass: 'policy_refusal', check: 'pr-body' })
  })
})
