import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import { createRepositoryTracker } from '../../tools/task-contract/forge/task-tracker'
import { markedCommentBody } from '../../tools/task-contract/forge/forge-write.js'
import { briefMarkerFor } from '../../tools/task-contract/brief-validation'
import {
  FROZEN_BRIEF_V1_MARKER,
  assignIssueAtRunStart,
  briefHash,
  contentAfterTwoLines,
  createDispatchTrackerDeps,
  createDispatchTrackerOps,
  createIssueAssignmentDeps,
  createRepairDeps,
  type DispatchRepairDeps,
  type DispatchTaskDeps,
  DispatchTaskError,
  dispatchTask,
  extractAgentClass,
  gradeWidenedSurface,
  runIssueWriteGate,
  type IssueAssignmentDeps,
  type PrepareIssueTaskDeps,
  type PrepareTaskDeps,
  prepareIssueTask,
  prepareTask,
  resolveModelFromRationale,
  repairIssueAtDispatch,
  validateIssueWriteGate,
  widenSurfaceInLine
} from '../../tools/task-contract/dispatch-task.js'
import { checkPinnedFileImportersCovered, boundaryPinnedFiles } from '../../tools/task-contract/issue-validation'
import { DEPENDENCY_WAIT_BOUND_MS } from '../../tools/task-contract/plan-repair'
import { readReviewRecord, type ReviewRecordReaders } from '../../tools/task-contract/brief-assembly'
import { PLAN_REVIEW_QUESTION_VERSION } from '../../tools/plan-review/result'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import {
  type IssueText,
  issueJudgedPartsHash,
  issueTextHash,
  judgePlanReviewRecord,
  PLAN_REVIEW_RECORD_MARKER,
  type RecordComment,
  refreshPlanReviewRecord,
  renderPlanReviewRecord
} from '@harness/workflow/tools/plan-review/record'

/** The default branch's `vinaya.config.json` the Principal read (`gh api repos/<owner>/<repo>/contents/vinaya.config.json`) is served, base64-encoded as the contents API returns it. */
const PRINCIPALS_CONFIG_B64 = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')

it('lazily shares the repository tracker with dispatch and retries failed construction', async () => {
  const tracker = createMemoryTracker()
  await tracker.createTask({ title: 'Issue', body: 'shared body' })
  const built: string[] = []
  const source = createRepositoryTracker(
    async () => ({ owner: 'o', repo: 'r' }),
    (repository) => {
      built.push(repository)
      if (built.length === 1) throw new Error('error connecting to api.github.com')
      return tracker
    }
  )
  const waits: number[] = []
  const dispatch = createDispatchTrackerOps(
    source,
    (number) => `memory-${number}`,
    async (ms) => {
      waits.push(ms)
    }
  )
  expect(built).toEqual([])
  expect(await dispatch.fetchIssueBody(1)).toBe('shared body')
  expect(waits).toHaveLength(1)
  expect(await source('o/r')).toBe(tracker)
  expect(built).toEqual(['o/r', 'o/r'])
})

/**
 * Puts a `gh` on `PATH` that answers only the Principal read, and names the
 * repository through `GITHUB_REPOSITORY`, for a fixture that stubs no other
 * `gh` call; returns the function that restores both.
 */
function servePrincipalsConfig(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-principals-gh-'))
  const gitPath = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  writeFileSync(
    join(dir, 'git'),
    `#!/bin/sh\nif [ "$1" = "ls-remote" ]; then printf '%s\\tHEAD\\n' '${head}'; exit 0; fi\nexec '${gitPath.replaceAll("'", "'\\''")}' "$@"\n`
  )
  execFileSync('chmod', ['+x', join(dir, 'git')])
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh\nif [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${PRINCIPALS_CONFIG_B64}'; exit 0; fi\nexit 1\n`
  )
  execFileSync('chmod', ['+x', join(dir, 'gh')])
  const originalPath = process.env.PATH
  const originalRepository = process.env.GITHUB_REPOSITORY
  process.env.PATH = `${dir}:${process.env.PATH ?? ''}`
  process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
  return () => {
    process.env.PATH = originalPath
    if (originalRepository === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = originalRepository
    rmSync(dir, { recursive: true, force: true })
  }
}

const BRIEF_TEXT = '**For:** Sonnet\n**Tier:** 1\n\nCloses #427\n\nYou are the Vinaya Developer.'
const CLI_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..', 'apps', 'cli')
const REPO_ROOT = join(CLI_ROOT, '..', '..')

/**
 * `contentAfterTwoLines` and `FROZEN_BRIEF_V1_MARKER` are the promoted
 * `@attalabs/process-vinaya` exports — `dispatch-task.ts`
 * re-exports them rather than carrying its own copy. Pinned identically in
 * `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.content-after-two-lines.test.ts`,
 * proving both packages agree on the SAME function.
 */
const CONTENT_AFTER_TWO_LINES_VECTORS: Array<{ name: string; input: string; expected: string }> = [
  {
    name: 'marker, hash line, then brief text with a trailing newline',
    input: '<!-- vinaya:brief:v1 -->\nBrief hash: abc123\nThe brief text.\nMore text.\n',
    expected: 'The brief text.\nMore text.\n'
  },
  {
    name: 'marker and hash line only, no body at all',
    input: '<!-- vinaya:brief:v1 -->\nBrief hash: abc123',
    expected: ''
  },
  {
    name: 'a body with no newline anywhere',
    input: 'no newline at all',
    expected: ''
  },
  {
    name: 'exactly two lines (no third line to slice out)',
    input: '<!-- vinaya:brief:v1 -->\nBrief hash: abc123\n',
    expected: ''
  },
  {
    name: 'a blank line immediately after the hash line survives verbatim',
    input: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\n\nBrief text after a blank line.\n',
    expected: '\nBrief text after a blank line.\n'
  },
  {
    name: 'brief text that itself contains a line starting with the marker string',
    input: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nSee <!-- vinaya:brief:v1 --> for details.\n',
    expected: 'See <!-- vinaya:brief:v1 --> for details.\n'
  }
]

function deps(overrides: Partial<DispatchTaskDeps> = {}): DispatchTaskDeps {
  const neverCalled = (name: string) => () => {
    throw new Error(`${name} should not have been called`)
  }
  return {
    assembleAndRenderBrief: neverCalled(
      'assembleAndRenderBrief'
    ) as unknown as DispatchTaskDeps['assembleAndRenderBrief'],
    findExistingFrozenBrief: neverCalled(
      'findExistingFrozenBrief'
    ) as unknown as DispatchTaskDeps['findExistingFrozenBrief'],
    postMarkedComment: neverCalled('postMarkedComment') as unknown as DispatchTaskDeps['postMarkedComment'],
    dispatchRole: neverCalled('dispatchRole') as unknown as DispatchTaskDeps['dispatchRole'],
    resolveDispatchAuthorization: () => ({ authorized: true, login: 'a-principal' }),
    resolveModelForDispatch: () => undefined,
    runIssueWriteGate: async () => {},
    widenSurface: neverCalled('widenSurface') as unknown as DispatchTaskDeps['widenSurface'],
    readReviewRecord: () => ({ state: 'current' }),
    ...overrides
  }
}

/** The common, non-`--agent` deps shape most tests below actually exercise —
 * `assembleAndRenderBrief`/`findExistingFrozenBrief` are real functions there,
 * so the `deps()` default above (which refuses if either is called) is
 * overridden explicitly per test instead of loosened globally, keeping the
 * "never called" default meaningful for the authorization tests it exists for. */
function postingDeps(overrides: Partial<DispatchTaskDeps> = {}): DispatchTaskDeps {
  return deps({
    assembleAndRenderBrief: async () => ({ ok: true, brief: BRIEF_TEXT, issue: 427 }),
    findExistingFrozenBrief: () => null,
    ...overrides
  })
}

describe('dispatchTask', () => {
  it('posts one comment whose first two lines are the marker and the hash of the rest', async () => {
    let posted: { kind: string; ref: string; marker: string; body: string } | null = null
    const result = await dispatchTask(
      { tranche: 'plan-brief-v1', n: 427 },
      postingDeps({
        postMarkedComment: (kind, ref, marker, body) => {
          posted = { kind, ref, marker, body }
          return 'https://github.com/acme/widget/issues/427#issuecomment-1'
        }
      })
    )

    expect(result.posted).toBe(true)
    expect(result.commentUrl).toBe('https://github.com/acme/widget/issues/427#issuecomment-1')
    expect(posted).not.toBeNull()
    const p = posted as unknown as { kind: string; ref: string; marker: string; body: string }
    expect(p.kind).toBe('issue')
    expect(p.ref).toBe('427')
    expect(p.marker).toBe(FROZEN_BRIEF_V1_MARKER)

    // The full posted comment, as `postMarkedComment` would actually write it
    // (marker line, then the body verbatim, then its own trailing newline) —
    // a reader recomputes the hash over exactly this reconstruction.
    const fullComment = `${FROZEN_BRIEF_V1_MARKER}\n${p.body}\n`
    const reconstructed = contentAfterTwoLines(fullComment)
    expect(reconstructed).toBe(`${BRIEF_TEXT}\n`)
    const hashLine = p.body.split('\n')[0]
    expect(hashLine).toBe(`Brief hash: ${briefHash(BRIEF_TEXT)}`)
  })

  it('posts on the resolved Issue, not the task id, when the two differ (task 5, Issue #447, O1)', async () => {
    const findCalls: number[] = []
    const postCalls: string[] = []
    const result = await dispatchTask(
      { tranche: 'plan-brief-v1', n: 3 },
      postingDeps({
        assembleAndRenderBrief: async () => ({ ok: true, brief: BRIEF_TEXT, issue: 986 }),
        findExistingFrozenBrief: (issue: number) => {
          findCalls.push(issue)
          return null
        },
        postMarkedComment: (_kind, ref) => {
          postCalls.push(ref)
          return 'https://github.com/acme/widget/issues/986#issuecomment-1'
        }
      })
    )
    expect(result.posted).toBe(true)
    // Live bug this regresses: task id 3 must never be used as the Issue
    // number just because it's numerically a valid one — dispatching task 3
    // once posted its brief on the unrelated, already-merged Issue #3.
    expect(findCalls).toEqual([986])
    expect(postCalls).toEqual(['986'])
  })

  it('refuses a second dispatch on the same Issue, naming the existing comment url — nothing posted', async () => {
    let postCalled = false
    await expect(
      dispatchTask(
        { tranche: 'plan-brief-v1', n: 427 },
        postingDeps({
          findExistingFrozenBrief: () => ({
            body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
            url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
            author: 'a-principal',
            version: 1
          }),
          postMarkedComment: () => {
            postCalled = true
            return 'unused'
          }
        })
      )
    ).rejects.toThrow(/already dispatched.*issuecomment-1/s)
    expect(postCalled).toBe(false)
  })

  it('refuses before ever checking for an existing comment when the render itself refuses', async () => {
    let existingCheckCalled = false
    await expect(
      dispatchTask(
        { tranche: 'plan-brief-v1', n: 427 },
        postingDeps({
          assembleAndRenderBrief: async () => ({
            ok: false,
            missing: ['Test plan (Issue has no `## Test plan` section)']
          }),
          findExistingFrozenBrief: () => {
            existingCheckCalled = true
            return null
          }
        })
      )
    ).rejects.toThrow(DispatchTaskError)
    expect(existingCheckCalled).toBe(false)
  })

  it('with --agent, calls the statically-imported dispatchRole with the posted brief and a real promptFile', async () => {
    const calls: unknown[][] = []
    await dispatchTask(
      { tranche: 'plan-brief-v1', n: 427, agent: 'claude' },
      postingDeps({
        postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-1',
        dispatchRole: (async (...args: unknown[]) => {
          calls.push(args)
        }) as unknown as DispatchTaskDeps['dispatchRole']
      })
    )
    expect(calls.length).toBe(1)
    const [role, agent, prompt, opts] = calls[0] as [string, string, string, { task: number; promptFile: string }]
    expect(role).toBe('developer')
    expect(agent).toBe('claude')
    expect(prompt).toBe(BRIEF_TEXT)
    expect(opts.task).toBe(427)
    // `dispatchRole`'s real `DispatchOpts.promptFile` is required — this is
    // the exact gap a signature mismatch across the old dynamic-import
    // boundary let through uncaught by `tsc` (found live, security/code
    // review) — the static import now makes any such mismatch a build error.
    expect(typeof opts.promptFile).toBe('string')
    expect(opts.promptFile.length).toBeGreaterThan(0)
  })

  it('O3: an explicit --model wins over resolution, and reaches dispatchRole', async () => {
    const calls: unknown[][] = []
    let resolveArgs: unknown = null
    await dispatchTask(
      { tranche: 'plan-brief-v1', n: 427, agent: 'claude', model: 'opus' },
      postingDeps({
        postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-1',
        dispatchRole: (async (...args: unknown[]) => {
          calls.push(args)
        }) as unknown as DispatchTaskDeps['dispatchRole'],
        resolveModelForDispatch: (agent, issue, explicitModel) => {
          resolveArgs = [agent, issue, explicitModel]
          return explicitModel
        }
      })
    )
    expect(resolveArgs).toEqual(['claude', 427, 'opus'])
    const [, , , opts] = calls[0] as [string, string, string, { model?: string }]
    expect(opts.model).toBe('opus')
  })

  it('O3: no --model given — dispatchRole receives whatever the resolver comes back with, undefined included', async () => {
    const calls: unknown[][] = []
    await dispatchTask(
      { tranche: 'plan-brief-v1', n: 427, agent: 'claude' },
      postingDeps({
        postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-1',
        dispatchRole: (async (...args: unknown[]) => {
          calls.push(args)
        }) as unknown as DispatchTaskDeps['dispatchRole'],
        resolveModelForDispatch: () => 'sonnet'
      })
    )
    const [, , , opts] = calls[0] as [string, string, string, { model?: string }]
    expect(opts.model).toBe('sonnet')
  })

  it('MAJOR 1 (#456 round 1): a throwing model resolution posts nothing — the frozen brief never exists to make the task undispatchable', async () => {
    let postCalled = false
    await expect(
      dispatchTask(
        { tranche: 'plan-brief-v1', n: 427, agent: 'claude' },
        postingDeps({
          postMarkedComment: () => {
            postCalled = true
            return 'https://github.com/acme/widget/issues/427#issuecomment-1'
          },
          dispatchRole: (async () => {
            throw new Error('dispatchRole should never be reached')
          }) as unknown as DispatchTaskDeps['dispatchRole'],
          resolveModelForDispatch: () => {
            // The live bug this regresses: this throwing today, AFTER the
            // brief was already posted, left the task permanently
            // undispatchable — the "already dispatched" guard keys on the
            // comment's mere existence, with no flag to override it (#465).
            throw new DispatchTaskError(
              "could not fetch Issue #427's body (`gh issue view`) to resolve its suggested agent-class: boom"
            )
          }
        })
      )
    ).rejects.toThrow(DispatchTaskError)
    expect(postCalled).toBe(false)
  })

  describe('dispatch authorization — Principal-only, with or without --agent', () => {
    it('refuses before any render, comment check, or post when the actor is not on the Principal allowlist (--agent given)', async () => {
      await expect(
        dispatchTask(
          { tranche: 'plan-brief-v1', n: 427, agent: 'claude' },
          deps({ resolveDispatchAuthorization: () => ({ authorized: false, login: 'random-collaborator' }) })
        )
      ).rejects.toThrow(/random-collaborator.*Principal allowlist/s)
    })

    it('refuses (fail-closed) when the actor identity cannot be resolved at all (--agent given)', async () => {
      await expect(
        dispatchTask(
          { tranche: 'plan-brief-v1', n: 427, agent: 'claude' },
          deps({ resolveDispatchAuthorization: () => ({ authorized: false, login: null }) })
        )
      ).rejects.toThrow(/could not resolve the identity/)
    })

    it('refuses before any render, comment check, or post when the actor is not on the Principal allowlist — no --agent, posting alone is gated too', async () => {
      let postCalled = false
      await expect(
        dispatchTask(
          { tranche: 'plan-brief-v1', n: 427 },
          deps({
            resolveDispatchAuthorization: () => ({ authorized: false, login: 'random-collaborator' }),
            postMarkedComment: () => {
              postCalled = true
              return 'unused'
            }
          })
        )
      ).rejects.toThrow(/random-collaborator.*Principal allowlist/s)
      expect(postCalled).toBe(false)
    })

    it('proceeds to post when the actor IS on the Principal allowlist, no --agent needed', async () => {
      const result = await dispatchTask(
        { tranche: 'plan-brief-v1', n: 427 },
        postingDeps({
          postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-1',
          resolveDispatchAuthorization: () => ({ authorized: true, login: 'a-principal' })
        })
      )
      expect(result.posted).toBe(true)
    })
  })
})

/**
 * O1 (task-run-v1 task 1) — `prepareTask` is `dispatchTask` minus the
 * developer-start half: its own deps type (`PrepareTaskDeps`) has no
 * `DispatchAgent`, no model, no `dispatchRole` field at all, so
 * there is structurally nothing here that could start a worker — the type
 * itself is the "starts no agent" proof, not merely an assertion at runtime.
 */
function prepareDeps(overrides: Partial<PrepareTaskDeps> = {}): PrepareTaskDeps {
  const neverCalled = (name: string) => () => {
    throw new Error(`${name} should not have been called`)
  }
  return {
    assembleAndRenderBrief: neverCalled(
      'assembleAndRenderBrief'
    ) as unknown as PrepareTaskDeps['assembleAndRenderBrief'],
    findExistingFrozenBrief: neverCalled(
      'findExistingFrozenBrief'
    ) as unknown as PrepareTaskDeps['findExistingFrozenBrief'],
    postMarkedComment: neverCalled('postMarkedComment') as unknown as PrepareTaskDeps['postMarkedComment'],
    resolveDispatchAuthorization: () => ({ authorized: true, login: 'a-principal' }),
    runIssueWriteGate: async () => {},
    widenSurface: neverCalled('widenSurface') as unknown as PrepareTaskDeps['widenSurface'],
    readReviewRecord: () => ({ state: 'current' }),
    ...overrides
  }
}

function preparePostingDeps(overrides: Partial<PrepareTaskDeps> = {}): PrepareTaskDeps {
  return prepareDeps({
    assembleAndRenderBrief: async () => ({ ok: true, brief: BRIEF_TEXT, issue: 427 }),
    findExistingFrozenBrief: () => null,
    ...overrides
  })
}

describe('prepareTask (O1, task-run-v1 task 1)', () => {
  it('renders, posts the frozen comment, and returns the Issue, brief and comment url — no beforePost given', async () => {
    let posted: { kind: string; ref: string; marker: string; body: string } | null = null
    const result = await prepareTask(
      { tranche: 'task-run-v1', n: 1 },
      preparePostingDeps({
        postMarkedComment: (kind, ref, marker, body) => {
          posted = { kind, ref, marker, body }
          return 'https://github.com/acme/widget/issues/427#issuecomment-1'
        }
      })
    )
    expect(result).toEqual({
      issue: 427,
      brief: BRIEF_TEXT,
      version: 1,
      commentUrl: 'https://github.com/acme/widget/issues/427#issuecomment-1'
    })
    expect(posted).not.toBeNull()
  })

  it('refuses before any render, comment check, or post when the actor is not on the Principal allowlist', async () => {
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1 },
        prepareDeps({ resolveDispatchAuthorization: () => ({ authorized: false, login: 'random-collaborator' }) })
      )
    ).rejects.toThrow(/random-collaborator.*Principal allowlist/s)
  })

  it('refuses before ever checking for an existing comment when the render itself refuses', async () => {
    let existingCheckCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1 },
        preparePostingDeps({
          assembleAndRenderBrief: async () => ({
            ok: false,
            missing: ['Test plan (Issue has no `## Test plan` section)']
          }),
          findExistingFrozenBrief: () => {
            existingCheckCalled = true
            return null
          }
        })
      )
    ).rejects.toThrow(DispatchTaskError)
    expect(existingCheckCalled).toBe(false)
  })

  it('refuses, naming the dependency, only after the dependency wait bound is spent', async () => {
    let existingCheckCalled = false
    let now = 0
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1 },
        preparePostingDeps({
          dependencyClock: {
            now: () => now,
            sleep: async (ms) => {
              now += ms
            }
          },
          assembleAndRenderBrief: async () => ({
            ok: false,
            missing: ['dispatch-gate depends-on: task 1 depends on #999, whose PR is not merged yet.'],
            dispatchBlockerDetails: [
              {
                class: 'depends-on-not-merged',
                message: 'dispatch-gate depends-on: task 1 depends on #999, whose PR is not merged yet.'
              }
            ]
          }),
          findExistingFrozenBrief: () => {
            existingCheckCalled = true
            return null
          }
        })
      )
    ).rejects.toThrow(/depends on #999/)
    expect(now).toBe(DEPENDENCY_WAIT_BOUND_MS)
    expect(existingCheckCalled).toBe(false)
  })

  it('a supersede renders as a preview, so an unmerged dependency never refuses or delays the new brief', async () => {
    let now = 0
    const previews: boolean[] = []
    let posted = false
    const result = await prepareTask(
      { tranche: 'task-run-v1', n: 1, supersede: { reason: 'objectives reworded' } },
      preparePostingDeps({
        dependencyClock: {
          now: () => now,
          sleep: async (ms) => {
            now += ms
          }
        },
        assembleAndRenderBrief: async (_tranche, _id, _globs, _body, opts) => {
          previews.push(opts?.preview === true)
          const message = 'dispatch-gate depends-on: task 1 depends on #999, whose PR is not merged yet.'
          return opts?.preview === true
            ? { ok: true, brief: BRIEF_TEXT, issue: 427, waiting: [message] }
            : { ok: false, missing: [message], dispatchBlockerDetails: [{ class: 'depends-on-not-merged', message }] }
        },
        findExistingFrozenBrief: () => ({
          body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
          url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
          author: 'a-principal',
          version: 1
        }),
        postMarkedComment: () => {
          posted = true
          return 'https://github.com/acme/widget/issues/427#issuecomment-2'
        }
      })
    )
    expect(result.version).toBe(2)
    expect(posted).toBe(true)
    expect(previews).toEqual([true])
    expect(now).toBe(0)
  })

  it('refuses when a frozen brief already exists, naming the existing comment url — nothing posted', async () => {
    let postCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1 },
        preparePostingDeps({
          findExistingFrozenBrief: () => ({
            body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
            url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
            author: 'a-principal',
            version: 1
          }),
          postMarkedComment: () => {
            postCalled = true
            return 'unused'
          }
        })
      )
    ).rejects.toThrow(/already dispatched.*issuecomment-1/s)
    expect(postCalled).toBe(false)
  })

  it('calls beforePost with the resolved Issue number, after the existing-comment guard, before the post', async () => {
    const order: string[] = []
    const captured: { issue: number | null } = { issue: null }
    await prepareTask(
      { tranche: 'task-run-v1', n: 1 },
      preparePostingDeps({
        findExistingFrozenBrief: () => {
          order.push('existing-check')
          return null
        },
        beforePost: (issue) => {
          order.push('beforePost')
          captured.issue = issue
        },
        postMarkedComment: () => {
          order.push('post')
          return 'https://github.com/acme/widget/issues/427#issuecomment-1'
        }
      })
    )
    expect(order).toEqual(['existing-check', 'beforePost', 'post'])
    expect(captured.issue).toBe(427)
  })

  it('a throwing beforePost posts nothing — the ordering guarantee MAJOR 1 (#456) relies on', async () => {
    let postCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1 },
        preparePostingDeps({
          beforePost: () => {
            throw new DispatchTaskError('boom')
          },
          postMarkedComment: () => {
            postCalled = true
            return 'unused'
          }
        })
      )
    ).rejects.toThrow(DispatchTaskError)
    expect(postCalled).toBe(false)
  })
})

describe('prepareTask — the Issue write gate runs before freezing (O2)', () => {
  it('calls runIssueWriteGate with the resolved Issue number, after the render, before the existing-comment check', async () => {
    const order: string[] = []
    await prepareTask(
      { tranche: 'task-run-v1', n: 1 },
      preparePostingDeps({
        runIssueWriteGate: async (issue) => {
          order.push(`write-gate:${issue}`)
        },
        findExistingFrozenBrief: () => {
          order.push('existing-check')
          return null
        },
        postMarkedComment: () => {
          order.push('post')
          return 'https://github.com/acme/widget/issues/427#issuecomment-1'
        }
      })
    )
    expect(order).toEqual(['write-gate:427', 'existing-check', 'post'])
  })

  it('refuses before ever checking for an existing comment or posting when the write gate refuses — same findings, nothing frozen', async () => {
    let existingCheckCalled = false
    let postCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1 },
        preparePostingDeps({
          runIssueWriteGate: async () => {
            throw new DispatchTaskError(
              "Issue #427's write gate refused — the same findings `task_issue_edit` would report:\n  - [body-bare-digits] a whole-suite Test plan line"
            )
          },
          findExistingFrozenBrief: () => {
            existingCheckCalled = true
            return null
          },
          postMarkedComment: () => {
            postCalled = true
            return 'unused'
          }
        })
      )
    ).rejects.toThrow(/write gate refused/)
    expect(existingCheckCalled).toBe(false)
    expect(postCalled).toBe(false)
  })
})

describe('prepareTask --supersede (O3, task-run-v1 task 4, #483)', () => {
  it('appends a v2 comment naming the v1 predecessor url and the reason, never editing v1', async () => {
    let posted: { kind: string; ref: string; marker: string; body: string } | null = null
    const result = await prepareTask(
      { tranche: 'task-run-v1', n: 1, supersede: { reason: 'wrong tier' } },
      preparePostingDeps({
        findExistingFrozenBrief: () => ({
          body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
          url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
          author: 'a-principal',
          version: 1
        }),
        postMarkedComment: (kind, ref, marker, body) => {
          posted = { kind, ref, marker, body }
          return 'https://github.com/acme/widget/issues/427#issuecomment-2'
        }
      })
    )
    expect(result.version).toBe(2)
    expect(result.commentUrl).toBe('https://github.com/acme/widget/issues/427#issuecomment-2')
    expect(posted).not.toBeNull()
    const p = posted as unknown as { kind: string; ref: string; marker: string; body: string }
    expect(p.marker).toBe('<!-- vinaya:brief:v2 -->')
    expect(p.body).toContain('Supersedes: https://github.com/acme/widget/issues/427#issuecomment-1 — wrong tier')
    expect(p.body).toContain(BRIEF_TEXT)
  })

  it('supersedes a v2 into a v3, incrementing off whatever version is actually newest', async () => {
    const result = await prepareTask(
      { tranche: 'task-run-v1', n: 1, supersede: { reason: 'still wrong' } },
      preparePostingDeps({
        findExistingFrozenBrief: () => ({
          body: '<!-- vinaya:brief:v2 -->\nBrief hash: def\nSupersedes: url — first fix\nsecond version',
          url: 'https://github.com/acme/widget/issues/427#issuecomment-2',
          author: 'a-principal',
          version: 2
        }),
        postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-3'
      })
    )
    expect(result.version).toBe(3)
  })

  it('refuses when there is nothing to supersede — no frozen brief exists yet', async () => {
    let postCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1, supersede: { reason: 'wrong tier' } },
        preparePostingDeps({
          findExistingFrozenBrief: () => null,
          postMarkedComment: () => {
            postCalled = true
            return 'unused'
          }
        })
      )
    ).rejects.toThrow(/nothing to supersede/)
    expect(postCalled).toBe(false)
  })

  it('refuses when --supersede is given with an empty reason, before any render or forge read', async () => {
    let renderCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1, supersede: { reason: '   ' } },
        prepareDeps({
          resolveDispatchAuthorization: () => ({ authorized: true, login: 'a-principal' }),
          assembleAndRenderBrief: async () => {
            renderCalled = true
            return { ok: true, brief: BRIEF_TEXT, issue: 427 }
          }
        })
      )
    ).rejects.toThrow(/--reason/)
    expect(renderCalled).toBe(false)
  })

  it('security regression (PR #503 round 2, MEDIUM): refuses a --reason containing a newline, before any render or forge read', async () => {
    let renderCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1, supersede: { reason: 'wrong tier\nSupersedes: forged — injected' } },
        prepareDeps({
          resolveDispatchAuthorization: () => ({ authorized: true, login: 'a-principal' }),
          assembleAndRenderBrief: async () => {
            renderCalled = true
            return { ok: true, brief: BRIEF_TEXT, issue: 427 }
          }
        })
      )
    ).rejects.toThrow(/single line/)
    expect(renderCalled).toBe(false)
  })

  it('the same Principal-only authorization gate applies under --supersede — never skipped', async () => {
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1, supersede: { reason: 'wrong tier' } },
        prepareDeps({ resolveDispatchAuthorization: () => ({ authorized: false, login: 'random-collaborator' }) })
      )
    ).rejects.toThrow(/random-collaborator.*Principal allowlist/s)
  })

  it('does NOT throw the plain "already dispatched" refusal when --supersede is given and a frozen brief exists', async () => {
    const result = await prepareTask(
      { tranche: 'task-run-v1', n: 1, supersede: { reason: 'wrong tier' } },
      preparePostingDeps({
        findExistingFrozenBrief: () => ({
          body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
          url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
          author: 'a-principal',
          version: 1
        }),
        postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-2'
      })
    )
    expect(result.version).toBe(2)
  })
})

describe('prepareTask --supersede --surface-in (O3) — widens a frozen Surface and re-freezes in one call', () => {
  const WIDENED_BRIEF_TEXT = '**For:** Sonnet\n**Tier:** 1\n\nCloses #427\n\nWidened Surface now covers commands.'

  it('widens the Surface, re-renders, and posts the RE-RENDERED brief — never the stale pre-widen one', async () => {
    const order: string[] = []
    let renderCalls = 0
    const result = await prepareTask(
      {
        tranche: 'task-run-v1',
        n: 1,
        supersede: { reason: 'widen for commands', surfaceIn: ['apps/cli/src/commands'] }
      },
      preparePostingDeps({
        assembleAndRenderBrief: async () => {
          renderCalls += 1
          return renderCalls === 1
            ? { ok: true, brief: BRIEF_TEXT, issue: 427 }
            : { ok: true, brief: WIDENED_BRIEF_TEXT, issue: 427 }
        },
        findExistingFrozenBrief: () => ({
          body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
          url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
          author: 'a-principal',
          version: 1
        }),
        widenSurface: async (issue, addedGlobs) => {
          order.push(`widen:${issue}:${addedGlobs.join(',')}`)
        },
        postMarkedComment: (_kind, _ref, _marker, _body) => {
          order.push('post')
          return 'https://github.com/acme/widget/issues/427#issuecomment-2'
        }
      })
    )
    expect(order).toEqual(['widen:427:apps/cli/src/commands', 'post'])
    expect(renderCalls).toBe(2)
    expect(result.brief).toBe(WIDENED_BRIEF_TEXT)
    expect(result.brief).not.toContain(BRIEF_TEXT)
  })

  it('never widens when --surface-in is absent — supersede works exactly as before', async () => {
    let widenCalled = false
    await prepareTask(
      { tranche: 'task-run-v1', n: 1, supersede: { reason: 'wrong tier' } },
      preparePostingDeps({
        findExistingFrozenBrief: () => ({
          body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
          url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
          author: 'a-principal',
          version: 1
        }),
        widenSurface: async () => {
          widenCalled = true
        },
        postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-2'
      })
    )
    expect(widenCalled).toBe(false)
  })

  it('refuses, never calling widenSurface, when there is no frozen brief to supersede yet', async () => {
    let widenCalled = false
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1, supersede: { reason: 'widen', surfaceIn: ['apps/cli/src/commands'] } },
        preparePostingDeps({
          findExistingFrozenBrief: () => null,
          widenSurface: async () => {
            widenCalled = true
          }
        })
      )
    ).rejects.toThrow(/nothing to supersede/)
    expect(widenCalled).toBe(false)
  })

  it('refuses, posting nothing, when the widened Issue no longer renders a valid brief', async () => {
    let postCalled = false
    let renderCalls = 0
    await expect(
      prepareTask(
        { tranche: 'task-run-v1', n: 1, supersede: { reason: 'widen', surfaceIn: ['apps/cli/src/commands'] } },
        preparePostingDeps({
          assembleAndRenderBrief: async () => {
            renderCalls += 1
            return renderCalls === 1
              ? { ok: true, brief: BRIEF_TEXT, issue: 427 }
              : { ok: false, missing: ['a genuine post-widen render gap'] }
          },
          findExistingFrozenBrief: () => ({
            body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
            url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
            author: 'a-principal',
            version: 1
          }),
          widenSurface: async () => {},
          postMarkedComment: () => {
            postCalled = true
            return 'unused'
          }
        })
      )
    ).rejects.toThrow(/no longer renders a valid brief/)
    expect(postCalled).toBe(false)
  })
})

describe('prepareTask / prepareIssueTask --supersede --surface-in — the gate grades the widened body', () => {
  const FROZEN = {
    body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
    url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
    author: 'a-principal',
    version: 1
  }

  /** A stateful stand-in for the Issue: the gate refuses an uncovered importer and, when `otherFinding`, a second unrelated finding. */
  function issueFake(otherFinding: boolean) {
    const state = { covered: false, gateRuns: [] as string[] }
    const gate = async () => {
      state.gateRuns.push(state.covered ? 'widened' : 'live')
      const findings: string[] = []
      if (!state.covered) findings.push('pinned file has an undecided importer')
      if (otherFinding) findings.push('Objectives section is unrelated-broken')
      if (findings.length > 0) throw new Error(`write gate refused: ${findings.join('; ')}`)
    }
    const widen = async () => {
      state.covered = true
      await gate()
    }
    return { state, gate, widen }
  }

  const render = async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 427 })
  const common = {
    findExistingFrozenBrief: () => FROZEN,
    postMarkedComment: () => 'https://github.com/acme/widget/issues/427#issuecomment-2',
    resolveDispatchAuthorization: () => ({ authorized: true as const, login: 'a-principal' }),
    readReviewRecord: () => ({ state: 'current' as const })
  }
  const supersede = { reason: 'widen', surfaceIn: ['apps/cli/src/importer'] }

  const forms: Array<[string, (fake: ReturnType<typeof issueFake>) => Promise<unknown>]> = [
    [
      '<tranche> <n>',
      (fake) =>
        prepareTask({ tranche: 'task-run-v1', n: 1, supersede }, {
          ...common,
          assembleAndRenderBrief: render,
          runIssueWriteGate: fake.gate,
          widenSurface: fake.widen
        } as PrepareTaskDeps)
    ],
    [
      '--issue <n>',
      (fake) =>
        prepareIssueTask({ issue: 1, supersede }, {
          ...common,
          assembleAndRenderBriefForIssue: render,
          runIssueWriteGate: fake.gate,
          widenSurface: fake.widen
        } as PrepareIssueTaskDeps)
    ]
  ]

  for (const [form, run] of forms) {
    it(`${form}: a body refused only for an uncovered importer passes once the added glob covers it`, async () => {
      const fake = issueFake(false)
      await run(fake)
      expect(fake.state.gateRuns).toEqual(['widened'])
    })

    it(`${form}: still refused, naming the finding, when a second unrelated finding remains`, async () => {
      const fake = issueFake(true)
      await expect(run(fake)).rejects.toThrow(/Objectives section is unrelated-broken/)
    })
  }

  it('a supersede without --surface-in still grades the live body first', async () => {
    const fake = issueFake(false)
    await expect(
      prepareTask({ tranche: 'task-run-v1', n: 1, supersede: { reason: 'wrong tier' } }, {
        ...common,
        assembleAndRenderBrief: render,
        runIssueWriteGate: fake.gate,
        widenSurface: fake.widen
      } as PrepareTaskDeps)
    ).rejects.toThrow(/undecided importer/)
    expect(fake.state.gateRuns).toEqual(['live'])
  })
})

describe('prepareTask / prepareIssueTask --supersede — an unmerged dependency never refuses the new brief', () => {
  const FROZEN = {
    body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nold brief',
    url: 'https://github.com/acme/widget/issues/427#issuecomment-1',
    author: 'a-principal',
    version: 1
  }
  const WAITING = 'dispatch-gate depends-on: task 1 depends on #999, whose PR is not merged yet.'

  /** A render that refuses on the unmerged dependency unless asked for a preview, recording each call's mode. */
  function waitingRender(previews: boolean[]) {
    return async (...args: unknown[]) => {
      const opts = args[args.length - 1] as { preview?: boolean } | undefined
      const preview = typeof opts === 'object' && opts !== null && opts.preview === true
      previews.push(preview)
      return preview
        ? { ok: true as const, brief: BRIEF_TEXT, issue: 427, waiting: [WAITING] }
        : {
            ok: false as const,
            missing: [WAITING],
            dispatchBlockerDetails: [{ class: 'depends-on-not-merged' as const, message: WAITING }]
          }
    }
  }

  const supersedes: Array<[string, { reason: string; surfaceIn?: string[] }]> = [
    ['an objectives edit', { reason: 'objectives reworded' }],
    ['a Surface widen', { reason: 'widen', surfaceIn: ['apps/cli/src/importer'] }]
  ]

  for (const [edit, supersede] of supersedes) {
    for (const form of ['<tranche> <n>', '--issue <n>'] as const) {
      it(`${form}: ${edit} posts the new brief at once, every render a preview`, async () => {
        const previews: boolean[] = []
        let posted = false
        let now = 0
        const common = {
          findExistingFrozenBrief: () => FROZEN,
          postMarkedComment: () => {
            posted = true
            return 'https://github.com/acme/widget/issues/427#issuecomment-2'
          },
          resolveDispatchAuthorization: () => ({ authorized: true as const, login: 'a-principal' }),
          runIssueWriteGate: async () => {},
          widenSurface: async () => {},
          dependencyClock: {
            now: () => now,
            sleep: async (ms: number) => {
              now += ms
            }
          }
        }
        const result =
          form === '<tranche> <n>'
            ? await prepareTask({ tranche: 'task-run-v1', n: 1, supersede }, {
                ...common,
                assembleAndRenderBrief: waitingRender(previews)
              } as unknown as PrepareTaskDeps)
            : await prepareIssueTask({ issue: 1, supersede }, {
                ...common,
                assembleAndRenderBriefForIssue: waitingRender(previews)
              } as unknown as PrepareIssueTaskDeps)
        expect(result.version).toBe(2)
        expect(posted).toBe(true)
        expect(previews.length).toBe(supersede.surfaceIn ? 2 : 1)
        expect(previews.every(Boolean)).toBe(true)
        expect(now).toBe(0)
      })
    }
  }
})

describe('a light vibe Issue freezes its first brief from the record its publication posts', () => {
  const LIVE: IssueText = {
    title: 'Fix(planner): Accept a vibe Issue',
    body: '**Project:** core\n\n## Objectives\n\nO1. A vibe Issue passes the gate.\n',
    labels: ['vinaya/vibe']
  }
  const POSTED = renderPlanReviewRecord({
    fingerprint: 'sha256:' + 'c'.repeat(64),
    questionVersion: 'q1',
    taskHash: issueTextHash(LIVE),
    taskJudged: issueJudgedPartsHash(LIVE),
    related: []
  })
  const judged = (comments: Array<{ body: string; author: string }>, live: IssueText) =>
    judgePlanReviewRecord({ comments, principals: ['p'], live, related: new Map(), questionVersion: 'q1' })
  const freeze = (comments: Array<{ body: string; author: string }>, live: IssueText) => {
    let marker = ''
    return prepareIssueTask({ issue: 427 }, {
      ...preparePostingDeps({
        readReviewRecord: () => {
          const verdict = judged(comments, live)
          return verdict.state === 'stale' ? { state: 'stale' as const, changed: ['the task'] } : verdict
        },
        postMarkedComment: (_k, _r, m) => {
          marker = m
          return 'https://example.com/brief'
        }
      }),
      assembleAndRenderBriefForIssue: async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 427 })
    } as unknown as PrepareIssueTaskDeps).then((result) => ({ result, marker }))
  }

  it('freezes version 1 with the record the publication posted', async () => {
    const { result, marker } = await freeze([{ body: `${PLAN_REVIEW_RECORD_MARKER}\n${POSTED}\n`, author: 'p' }], LIVE)
    expect(result.version).toBe(1)
    expect(marker).toBe(FROZEN_BRIEF_V1_MARKER)
  })

  it('refuses with no record, and refuses once the Issue was edited after its record was posted', async () => {
    const none = await freeze([], LIVE).catch((e: Error) => e)
    expect((none as Error).message).toContain('no review record')
    const edited = { ...LIVE, body: `${LIVE.body}\nO2. Another outcome.\n` }
    const stale = await freeze([{ body: `${PLAN_REVIEW_RECORD_MARKER}\n${POSTED}\n`, author: 'p' }], edited).catch(
      (e: Error) => e
    )
    expect((stale as Error).message).toContain('stale')
  })
})

describe('a new run needs a current review record; a run already started does not', () => {
  const FROZEN = { body: 'x', url: 'https://github.com/acme/widget/issues/427#issuecomment-1', author: 'p', version: 1 }
  const TOOLS = ['plan_draft_from_issues', 'plan_review_start', 'plan_approve', 'plan_publish']
  const tranche = (overrides: Partial<PrepareTaskDeps>) =>
    prepareTask({ tranche: 'planner-v1', n: 5 }, preparePostingDeps(overrides))
  const backlog = (overrides: Partial<PrepareTaskDeps>) =>
    prepareIssueTask({ issue: 427 }, {
      ...preparePostingDeps(overrides),
      assembleAndRenderBriefForIssue: async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 427 })
    } as unknown as PrepareIssueTaskDeps)
  const forms: Array<[string, (o: Partial<PrepareTaskDeps>) => Promise<unknown>]> = [
    ['a tranche task', tranche],
    ['an Issue outside a tranche', backlog]
  ]

  for (const [form, run] of forms) {
    it(`${form}: a missing record refuses, names the planner tools, and posts nothing`, async () => {
      let posted = false
      let began = false
      const err = await run({
        readReviewRecord: () => ({ state: 'missing' }),
        beforePost: () => {
          began = true
        },
        postMarkedComment: () => {
          posted = true
          return 'u'
        }
      }).catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      const message = (err as Error).message
      expect(message).toContain('no review record')
      for (const tool of TOOLS) expect(message).toContain(`\`${tool}\``)
      expect(posted).toBe(false)
      expect(began).toBe(false)
    })

    it(`${form}: a stale record refuses and says what changed`, async () => {
      let posted = false
      const err = await run({
        readReviewRecord: () => ({ state: 'stale', changed: ["the task's own title, body or labels"] }),
        postMarkedComment: () => {
          posted = true
          return 'u'
        }
      }).catch((e: Error) => e)
      const message = (err as Error).message
      expect(message).toContain('stale')
      expect(message).toContain("the task's own title, body or labels")
      for (const tool of TOOLS) expect(message).toContain(`\`${tool}\``)
      expect(posted).toBe(false)
    })

    for (const ownChanged of [false, true]) {
      const title = ownChanged
        ? 'a change to the task itself beside it keeps the refusal, so not only a related task changed'
        : 'only a related task changed: the refusal names plan_publish first, then the way through review'
      it(`${form}: ${title}`, async () => {
        const text = (label: string): IssueText => ({ title: 'T', body: 'B', labels: [label] })
        const record = refreshPlanReviewRecord(
          {
            fingerprint: 'approved-plan',
            questionVersion: PLAN_REVIEW_QUESTION_VERSION,
            taskHash: '',
            related: [{ issue: 428, hash: '' }]
          },
          text('own'),
          new Map([[428, text('neighbour')]])
        )
        const body = `${PLAN_REVIEW_RECORD_MARKER}\n${renderPlanReviewRecord(record as NonNullable<typeof record>)}\n`
        const readers: ReviewRecordReaders = {
          readIssue: (n) => (n === 428 ? text('neighbour-changed') : text(ownChanged ? 'own-changed' : 'own')),
          readComments: () => [{ author: 'principal', body }],
          principals: () => ['principal'],
          questionVersion: PLAN_REVIEW_QUESTION_VERSION
        }
        let posted = false
        const err = await run({
          readReviewRecord: () => readReviewRecord(427, readers),
          postMarkedComment: () => {
            posted = true
            return 'u'
          }
        }).catch((e: Error) => e)
        const message = (err as Error).message
        expect(message).toContain('related task #428')
        expect(posted).toBe(false)
        const review =
          'Bring the task back with the planner tools: `plan_draft_from_issues` to draft the plan from the published Issues, `plan_review_start` to review it, `plan_approve` to approve it, then `plan_publish` to post the record.'
        if (ownChanged) {
          expect(message.endsWith(`related task #428. ${review}`)).toBe(true)
          expect(message).not.toContain('Only related tasks changed')
        } else {
          expect(message).toContain('Only related tasks changed: call `plan_publish`')
          expect(message).toContain("and the task's own Issue equals the text `plan_draft_preview` shows")
          expect(message).toContain(
            `or a task whose own Issue differs from that text, also by an edit that left its record current: ${review}`
          )
          expect(message.indexOf('`plan_publish`')).toBeLessThan(message.indexOf('`plan_draft_from_issues`'))
        }
      })
    }

    it(`${form}: a record that could not be read is a failed read, never a missing record`, async () => {
      const err = await run({
        readReviewRecord: () => ({ state: 'unread', reason: 'HTTP 502' })
      }).catch((e: Error) => e)
      const message = (err as Error).message
      expect(message).toContain('could not be read')
      expect(message).toContain('HTTP 502')
      expect(message).not.toContain('no review record')
    })

    it(`${form}: a current record posts version 1`, async () => {
      let marker = ''
      const result = (await run({
        readReviewRecord: () => ({ state: 'current' }),
        postMarkedComment: (_k, _r, m) => {
          marker = m
          return 'https://example.com/brief'
        }
      })) as { version: number }
      expect(result.version).toBe(1)
      expect(marker).toBe(FROZEN_BRIEF_V1_MARKER)
    })

    it(`${form}: a started task without --supersede is the already-dispatched refusal, never a record refusal`, async () => {
      let posted = false
      const result = (await run({
        findExistingFrozenBrief: () => FROZEN,
        readReviewRecord: () => {
          throw new Error('the record must not be read for a continuing run')
        },
        postMarkedComment: () => {
          posted = true
          return 'https://example.com/brief-2'
        }
      }).catch((e: Error) => e)) as Error
      // Without --supersede a started task is the "already dispatched" refusal, not a record refusal.
      expect(result.message).toContain('already dispatched')
      expect(posted).toBe(false)
    })
  }

  it('a superseding brief posts version 2 without reading the record, for both forms', async () => {
    const supersede = { reason: 'wrong tier' }
    const base = {
      findExistingFrozenBrief: () => FROZEN,
      readReviewRecord: () => {
        throw new Error('the record must not be read for a continuing run')
      },
      postMarkedComment: () => 'https://example.com/brief-2'
    }
    const a = await prepareTask({ tranche: 'planner-v1', n: 5, supersede }, preparePostingDeps(base))
    expect(a.version).toBe(2)
    const b = await prepareIssueTask({ issue: 427, supersede }, {
      ...preparePostingDeps(base),
      assembleAndRenderBriefForIssue: async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 427 })
    } as unknown as PrepareIssueTaskDeps)
    expect(b.version).toBe(2)
  })
})

describe('contentAfterTwoLines', () => {
  for (const { name, input, expected } of CONTENT_AFTER_TWO_LINES_VECTORS) {
    it(name, () => {
      expect(contentAfterTwoLines(input)).toBe(expected)
    })
  }
})

describe('extractAgentClass (O3, #456)', () => {
  it('reads the class word out of the rendered rationale field, label included', () => {
    expect(
      extractAgentClass(
        '**Suggested agent-class** — mid — the per-vendor flag discovery and the precedence rule are judgment; the wiring is mechanical.'
      )
    ).toBe('mid')
    expect(extractAgentClass('**agent-class** — high — needs a deep dig.')).toBe('high')
    expect(extractAgentClass('**Suggested agent-class** – fast – a quick fix.')).toBe('fast')
  })

  it('returns null for a word outside the three-value vocabulary, never a guess', () => {
    expect(extractAgentClass('**Suggested agent-class** — low — a single small pure function.')).toBeNull()
  })

  it('returns null when the field is missing entirely', () => {
    expect(extractAgentClass('')).toBeNull()
    expect(extractAgentClass('**Boundary** — some unrelated field.')).toBeNull()
  })
})

describe('resolveModelFromRationale (O3/MAJOR 2, #456 round 1) — the real resolution wiring, no faked deps', () => {
  const MID_RATIONALE = '**Suggested agent-class** — mid — the wiring is mechanical.'

  it('an explicit model wins over a resolved class', () => {
    expect(resolveModelFromRationale('claude', MID_RATIONALE, 'opus')).toBe('opus')
  })

  it('a resolved class is used when no model is named', () => {
    expect(resolveModelFromRationale('claude', MID_RATIONALE, undefined)).toBe('sonnet')
    // No verified, non-stale class-to-model table exists for these two
    // (`dispatch.ts`'s own `classModels` doc comment) — `undefined`, never a
    // guessed, version-pinned name.
    expect(resolveModelFromRationale('codex', MID_RATIONALE, undefined)).toBeUndefined()
  })

  it('no rationale field at all, and no explicit model, resolves to undefined rather than guessing', () => {
    expect(resolveModelFromRationale('claude', undefined, undefined)).toBeUndefined()
  })

  it('an unacceptable (wrong-vendor-shaped) explicit model reaches dispatchRole unchanged — this layer never refuses or sanitizes by shape', () => {
    // `dispatch.ts`'s own `identifyVendorFromModelShape`/O4 refusal is what
    // actually blocks a model like this, by name, before any spawn — tested
    // directly there. This layer's own job is narrower: decide which value
    // reaches `dispatchRole` at all, and an explicit caller value always
    // passes through exactly as given, never quietly corrected or dropped
    // just because it looks wrong for the vendor.
    expect(resolveModelFromRationale('codex', MID_RATIONALE, 'claude-opus-5')).toBe('claude-opus-5')
  })
})

describe('widenSurfaceInLine (O3) — splices the `in:` and `out:` lines', () => {
  const BODY = [
    '## Objectives',
    '',
    'O1. Something.',
    '',
    '## Surface',
    '',
    'in: apps/cli/src/lib',
    'out: apps/cli/src/checks',
    '',
    '## Parts',
    '',
    'Part 1 (O1) — the only part.'
  ].join('\n')

  it('unions the added globs onto the existing `in:` list, leaving an unrelated `out:` and every other section untouched', () => {
    const { newBody, newIn, newOut } = widenSurfaceInLine(BODY, ['apps/cli/src/commands'])
    expect(newIn).toEqual(['apps/cli/src/lib', 'apps/cli/src/commands'])
    expect(newOut).toEqual(['apps/cli/src/checks'])
    expect(newBody).toContain('in: apps/cli/src/lib, apps/cli/src/commands')
    expect(newBody).toContain('out: apps/cli/src/checks')
    expect(newBody).toContain('## Parts')
    expect(newBody).toContain('Part 1 (O1) — the only part.')
  })

  it('never duplicates a glob already present in `in:`', () => {
    const { newIn } = widenSurfaceInLine(BODY, ['apps/cli/src/lib'])
    expect(newIn).toEqual(['apps/cli/src/lib'])
  })

  it('throws, naming the parse gap, when the body has no `## Surface` heading', () => {
    expect(() => widenSurfaceInLine('## Objectives\n\nO1. Something.', ['apps/cli/src/commands'])).toThrow(
      /does not parse|no `## Surface` heading/
    )
  })

  describe('O2 (#674) — the widened directory never stays shadowed by `out:`', () => {
    it('drops an `out:` glob equal to the added glob, in the same splice', () => {
      const body = [
        '## Surface',
        '',
        'in: apps/cli/src/lib',
        'out: apps/cli/src/checks',
        '',
        '## Parts',
        '',
        'Part 1 (O1) — the only part.'
      ].join('\n')
      const { newBody, newIn, newOut } = widenSurfaceInLine(body, ['apps/cli/src/checks'])
      expect(newIn).toEqual(['apps/cli/src/lib', 'apps/cli/src/checks'])
      expect(newOut).toEqual([])
      expect(newBody).toContain('in: apps/cli/src/lib, apps/cli/src/checks')
      expect(newBody).toContain('out: —')
    })

    it('drops an `out:` glob nested inside (covered by) the added glob, leaving an unrelated `out:` glob untouched', () => {
      const body = [
        '## Surface',
        '',
        'in: apps/cli/src/lib',
        'out: apps/cli/src/checks/legacy, apps/cli/specs',
        '',
        '## Parts',
        '',
        'Part 1 (O1) — the only part.'
      ].join('\n')
      const { newOut } = widenSurfaceInLine(body, ['apps/cli/src/checks'])
      expect(newOut).toEqual(['apps/cli/specs'])
    })

    it('refuses, naming both globs, when a broader `out:` glob still excludes the added glob', () => {
      const body = [
        '## Surface',
        '',
        'in: apps/cli/src/lib',
        'out: apps/cli/src',
        '',
        '## Parts',
        '',
        'Part 1 (O1) — the only part.'
      ].join('\n')
      expect(() => widenSurfaceInLine(body, ['apps/cli/src/checks'])).toThrow(
        /apps\/cli\/src\/checks.*still falls under the broader `out:` glob `apps\/cli\/src`/
      )
    })

    it('never touches `out:` when the added glob has no relation to any `out:` entry', () => {
      const { newOut } = widenSurfaceInLine(BODY, ['apps/cli/src/commands'])
      expect(newOut).toEqual(['apps/cli/src/checks'])
    })
  })
})

describe('validateIssueWriteGate (O2) — the real Issue write gate, exercised against a genuine fixture', () => {
  let cwd: string
  let originalCwd: string
  let originalRepo: string | undefined

  const RATIONALE = [
    "## Task Issue — Planner's rationale",
    '',
    '**Boundary** — In: nothing real. Out: nothing.',
    '',
    '**Sizing** — n/a, test fixture.',
    '',
    '**Project(s) + blast radius** — `Project: cli`. No shared-primitive fan-out.',
    '',
    '**Dependency rationale** — `Depends-on: —`; `Conflicts-with: —`.',
    '',
    '**Traps to avoid** — n/a.',
    '',
    '**Suggested agent-class** — fast — test fixture.',
    '',
    '**Stop-and-escalate** — n/a.',
    '',
    '**Docs to keep coherent** — no-doc-surface.'
  ].join('\n')

  // Otherwise well-formed — every section a genuine dispatchable backlog
  // Issue needs — except its `## Test plan` names a bare `bun test` with no
  // test-file argument, which can run the whole suite once dispatched.
  const bodyWithWholeSuiteTestPlan = [
    '**Project:** cli',
    '',
    '## Objectives',
    '',
    'O1. The fixture exercises the real Issue write gate.',
    '',
    '## Surface',
    '',
    'in: harness/processes/vinaya-strict',
    'out: —',
    '',
    '## Parts',
    '',
    'Part 1 (O1) — the only part, citing the only objective.',
    '',
    '## Test plan',
    '',
    '```',
    'bun test',
    '```',
    '',
    RATIONALE
  ].join('\n')

  let restorePrincipals: () => void = () => {}

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-write-gate-'))
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ briefSchema: { issue: { sections: [] } } }), 'utf8')
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    mkdirSync(join(cwd, 'harness/processes/vinaya-strict/artifacts/templates'), { recursive: true })
    cpSync(
      join(REPO_ROOT, 'harness/processes/vinaya-strict/artifacts/templates/brief-template.md'),
      join(cwd, 'harness/processes/vinaya-strict/artifacts/templates/brief-template.md')
    )
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })
    // `resolveRemoteDefaultBranch`'s staleness guarantee needs a real
    // `origin` remote whose `ls-remote HEAD` matches the local checkout's
    // own HEAD — pointing `origin` at this same working copy satisfies that
    // with no network and no second checkout.
    execFileSync('git', ['remote', 'add', 'origin', cwd], { cwd })

    originalRepo = process.env.VINAYA_REPO
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    originalCwd = process.cwd()
    process.chdir(cwd)
    restorePrincipals = servePrincipalsConfig()
  })

  afterEach(() => {
    restorePrincipals()
    process.chdir(originalCwd)
    process.env.VINAYA_REPO = originalRepo
    rmSync(cwd, { recursive: true, force: true })
  })

  it('refuses a whole-suite `## Test plan` line — the same finding `task_issue_create`/`task_issue_edit` would report', async () => {
    await expect(
      validateIssueWriteGate(bodyWithWholeSuiteTestPlan, [], 427, 'vinaya task brief backlog --issue 427')
    ).rejects.toThrow(/runs a test runner with no test-file argument/)
  })

  // The in-repository source the Issue lists is absent from the fixture checkout; the rule reads the
  // checkout, so no URL is probed and nothing reaches the network.
  const MISSING_SOURCE = 'executing/missing/doctrine.md'
  const bodyWithMissingSource = bodyWithWholeSuiteTestPlan
    .replace('bun test\n', 'bun test harness/processes/vinaya-strict/tests/lib/dispatch-task.test.ts → 0 fail\n')
    .replace(
      '## Test plan',
      `## Documentation\n\n- ${MISSING_SOURCE} — a spec that was never written (O1)\n\n## Test plan`
    )

  it('refuses a source the Issue lists in the repository and the checkout lacks, naming the source', async () => {
    await expect(
      validateIssueWriteGate(bodyWithMissingSource, [], 427, 'vinaya task brief backlog --issue 427')
    ).rejects.toThrow(new RegExp(`\`${MISSING_SOURCE.replaceAll('/', '\\/').replaceAll('.', '\\.')}\``))
  })

  it('starts no task whose listed source is gone: the refusal comes before any brief is posted', async () => {
    const posted: string[] = []
    await expect(
      prepareIssueTask(
        { issue: 427 },
        {
          resolveDispatchAuthorization: () => ({ authorized: true, login: 'principal' }),
          assembleAndRenderBriefForIssue: async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 427 }),
          runIssueWriteGate: () =>
            validateIssueWriteGate(bodyWithMissingSource, [], 427, 'vinaya task brief backlog --issue 427'),
          findExistingFrozenBrief: () => null,
          readReviewRecord: () => ({ state: 'current' }),
          widenSurface: async () => {
            throw new Error('must not widen')
          },
          postMarkedComment: (_target: 'pr' | 'issue', _ref: string, _marker: string, text: string) => {
            posted.push(text)
            return 'https://example.com/brief'
          }
        }
      )
    ).rejects.toThrow(MISSING_SOURCE)
    expect(posted).toEqual([])
  })

  describe('an existing task without a summary', () => {
    const RETRY = 'vinaya task run 427'
    // Every section a brief renders from, and no `## Summary`.
    const liveBody = bodyWithWholeSuiteTestPlan
      .replace('bun test\n', 'bun test harness/processes/vinaya-strict/tests/lib/dispatch-task.test.ts → 0 fail (O1)\n')
      .replace('in: harness/processes/vinaya-strict', 'in: src')
      .replace('## Surface', '## Documentation\n\nNone.\n\n## Surface')
      .replace('**Boundary** — In: nothing real.', '**Boundary** — In: `src/a.ts`.')
      .replace(
        "## Task Issue — Planner's rationale",
        "## Stop conditions\n\n- None.\n\n## Task Issue — Planner's rationale"
      )
    let restoreForge: () => void = () => {}
    beforeEach(() => {
      mkdirSync(join(cwd, 'src'))
      mkdirSync(join(cwd, 'docs'))
      writeFileSync(join(cwd, 'src', 'a.ts'), 'export const a = 1\n')
      writeFileSync(join(cwd, 'docs', 'a.md'), '# A\n')
      execFileSync('git', ['add', 'src', 'docs'], { cwd })
      execFileSync('git', ['commit', '-q', '-m', 'source'], { cwd })
      const restore = servePrincipalsConfig()
      const bin = mkdtempSync(join(tmpdir(), 'vinaya-lists-gh-'))
      const path = process.env.PATH ?? ''
      writeFileSync(
        join(bin, 'gh'),
        [
          '#!/bin/sh',
          `if [ "$1 $2" = "repo view" ]; then echo 'test-owner/test-repo'; exit 0; fi`,
          `if [ "$1 $2" = "pr list" ]; then echo '[]'; exit 0; fi`,
          `case "$2" in repos/*/issues\\?*) echo '[]'; exit 0 ;; esac`,
          `PATH='${path}' exec gh "$@"`,
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
      process.env.PATH = `${bin}:${path}`
      restoreForge = () => {
        process.env.PATH = path
        rmSync(bin, { recursive: true, force: true })
        restore()
      }
    })
    afterEach(() => restoreForge())
    const opsFor = (body: string, written: string[]) =>
      ({
        fetchIssueBody: async () => body,
        fetchIssueLabels: async () => [],
        writeBody: async (_issue: number, next: string) => {
          written.push(next)
        }
      }) as unknown as ReturnType<typeof createDispatchTrackerOps>

    it('freezes its brief through the real write gate', async () => {
      const posted: string[] = []
      await prepareIssueTask(
        { issue: 427 },
        {
          resolveDispatchAuthorization: () => ({ authorized: true, login: 'principal' }),
          assembleAndRenderBriefForIssue: async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 427 }),
          runIssueWriteGate: () => runIssueWriteGate(427, RETRY, opsFor(liveBody, [])),
          findExistingFrozenBrief: () => null,
          readReviewRecord: () => ({ state: 'current' }),
          widenSurface: async () => {
            throw new Error('must not widen')
          },
          postMarkedComment: (_target: 'pr' | 'issue', _ref: string, _marker: string, text: string) => {
            posted.push(text)
            return 'https://example.com/brief'
          }
        }
      )
      expect(posted).toHaveLength(1)
    })

    it('has its Surface repaired with no summary finding', async () => {
      const written: string[] = []
      const { widenSurface } = createDispatchTrackerDeps(opsFor(liveBody, written))
      await widenSurface(427, ['docs'], RETRY)
      expect(written).toHaveLength(1)
      const repair = await createRepairDeps(opsFor(liveBody, [])).collect(liveBody, [], 427, RETRY)
      expect(repair.filter((e) => e.message.includes('issue-validation Summary'))).toEqual([])
    })

    it('is still refused a summary it is given that is not plain sentences', async () => {
      const withList = `## Summary\n\n- one\n\n${liveBody}`
      await expect(runIssueWriteGate(427, RETRY, opsFor(withList, []))).rejects.toThrow(/holds a list/)
    })
  })

  describe('a widening with an unreadable task list', () => {
    const REASON = 'error connecting to api.github.com'
    const RETRY = 'vinaya task run 427'
    const reads = {
      tranche: async (): Promise<never> => {
        throw new Error(REASON)
      }
    }
    const liveBody = bodyWithWholeSuiteTestPlan.replace(
      'bun test\n',
      'bun test harness/processes/vinaya-strict/tests/lib/dispatch-task.test.ts → 0 fail (O1)\n'
    )
    const written: string[] = []
    const ops = {
      fetchIssueBody: async () => liveBody,
      fetchIssueLabels: async () => ['vinaya/tranche:demo'],
      writeBody: async (_issue: number, body: string) => {
        written.push(body)
      }
    } as unknown as ReturnType<typeof createDispatchTrackerOps>

    it('refuses the grading of the widened Surface with the reader’s reason', async () => {
      await expect(gradeWidenedSurface(427, ['docs'], RETRY, ops, reads)).rejects.toThrow(REASON)
    })

    it('refuses the widening itself and sends no edit', async () => {
      const { widenSurface } = createDispatchTrackerDeps(ops, undefined, reads)
      await expect(widenSurface(427, ['docs'], RETRY)).rejects.toThrow(REASON)
      expect(written).toEqual([])
    })

    it('does not refuse the start’s gate over the live text', async () => {
      await runIssueWriteGate(427, RETRY, ops, reads)
    })
  })
})

describe('review records across a dispatch repair', () => {
  const REPAIRED = 427
  const RELATED = 428
  const repairedBody =
    '## Objectives\nO1. Keep the objective.\n\n## Surface\nin: src\nout: —\n\n**Boundary** — Pinned files: `src/module.ts`. Out: other work.\n'
  const relatedBody = '## Objectives\nO1. Another task.\n\n## Surface\nin: lib\nout: —\n'
  const importerFacts = [{ file: 'src/module.ts', importers: ['consumer/use.ts'] }]
  const finding = (message: string): CheckError => ({
    schema: 1,
    check: 'issue-content',
    severity: 'error',
    message,
    agent_recovery_prompt: 'Fix.'
  })

  /** An in-memory forge: Issue texts, their comments and the principal's posts, with the record each task starts with. */
  function forgeWithRecords(bodies: Record<number, string>, names: Record<number, number[]>) {
    const issues = new Map<number, IssueText>(
      Object.entries(bodies).map(([n, body]) => [Number(n), { title: `Task ${n}`, body, labels: [] }])
    )
    const comments = new Map<number, RecordComment[]>()
    const posted: Array<{ issue: number; body: string }> = []
    const post = (issue: number, body: string) =>
      comments.set(issue, [
        ...(comments.get(issue) ?? []),
        { author: 'principal', body: `${PLAN_REVIEW_RECORD_MARKER}\n${body}\n` }
      ])
    const readers = {
      readIssue: (n: number): IssueText => {
        const text = issues.get(n)
        if (text === undefined) throw new Error(`Issue #${n} unreadable`)
        return text
      },
      readComments: (n: number): RecordComment[] => comments.get(n) ?? [],
      principals: () => ['principal'],
      questionVersion: PLAN_REVIEW_QUESTION_VERSION
    } satisfies ReviewRecordReaders
    for (const [n, related] of Object.entries(names)) {
      const record = refreshPlanReviewRecord(
        {
          fingerprint: 'approved-plan',
          questionVersion: PLAN_REVIEW_QUESTION_VERSION,
          taskHash: '',
          related: related.map((issue) => ({ issue, hash: '' }))
        },
        readers.readIssue(Number(n)),
        new Map(related.map((r) => [r, readers.readIssue(r)]))
      )
      post(Number(n), renderPlanReviewRecord(record as NonNullable<typeof record>))
    }
    const repairDeps = (comment: string[][]): DispatchRepairDeps => ({
      collect: async (candidate) => checkPinnedFileImportersCovered(candidate, importerFacts).errors.map(finding),
      importers: () => importerFacts,
      renames: () => [],
      writeBody: (issue, body) => {
        issues.set(issue, { ...readers.readIssue(issue), body })
      },
      records: {
        readers,
        postRecord: (issue, body) => {
          posted.push({ issue, body })
          post(issue, body)
        }
      },
      postRepair: (_issue, reasons) => {
        comment.push(reasons)
      }
    })
    return { issues, readers, posted, repairDeps }
  }

  /** Dispatches task 1 (Issue 427) through the real repair and the real record check, and returns what was frozen and said. */
  async function dispatch(forge: ReturnType<typeof forgeWithRecords>, deps: DispatchRepairDeps) {
    const frozen: string[] = []
    const result = await prepareTask(
      { tranche: 'fixture', n: 1 },
      preparePostingDeps({
        repairIssue: (issue, body, labels, retry) => repairIssueAtDispatch(issue, body, labels, retry, deps),
        assembleAndRenderBrief: async (_slug, _id, _surface, _body, opts) => {
          const body = await opts!.beforeIssueRender!(REPAIRED, forge.readers.readIssue(REPAIRED).body, [])
          return { ok: true as const, brief: body, issue: REPAIRED }
        },
        readReviewRecord: (issue) => readReviewRecord(issue, forge.readers),
        postMarkedComment: (_target, _ref, _marker, text) => {
          frozen.push(text)
          return 'https://example.com/brief'
        }
      })
    )
    return { result, frozen }
  }

  it('a repaired importer keeps a current review record and the brief posts', async () => {
    const forge = forgeWithRecords(
      { [REPAIRED]: repairedBody, [RELATED]: relatedBody },
      { [REPAIRED]: [RELATED], [RELATED]: [REPAIRED] }
    )
    const comment: string[][] = []
    const { result, frozen } = await dispatch(forge, forge.repairDeps(comment))
    expect(result.version).toBe(1)
    expect(frozen).toHaveLength(1)
    expect(forge.readers.readIssue(REPAIRED).body).toContain('consumer/use.ts')
    expect(await readReviewRecord(REPAIRED, forge.readers)).toEqual({ state: 'current' })
    expect(comment[0]?.some((line) => line.includes(`Issue #${REPAIRED}`) && line.includes('refreshed'))).toBe(true)
  })

  it('a related task record stays current after a dispatch repair', async () => {
    const withoutRefresh = forgeWithRecords(
      { [REPAIRED]: repairedBody, [RELATED]: relatedBody },
      { [REPAIRED]: [RELATED], [RELATED]: [REPAIRED] }
    )
    const { records: _off, ...plain } = withoutRefresh.repairDeps([])
    await expect(dispatch(withoutRefresh, plain)).rejects.toThrow(/review record is stale/)
    expect((await readReviewRecord(RELATED, withoutRefresh.readers)).state).toBe('stale')

    const forge = forgeWithRecords(
      { [REPAIRED]: repairedBody, [RELATED]: relatedBody },
      { [REPAIRED]: [RELATED], [RELATED]: [REPAIRED] }
    )
    expect(await readReviewRecord(RELATED, forge.readers)).toEqual({ state: 'current' })
    const comment: string[][] = []
    await dispatch(forge, forge.repairDeps(comment))
    expect(await readReviewRecord(RELATED, forge.readers)).toEqual({ state: 'current' })
    expect(forge.posted.map((p) => p.issue).sort()).toEqual([REPAIRED, RELATED])
    expect(comment[0]?.some((line) => line.includes(`Issue #${RELATED}`) && line.includes('refreshed'))).toBe(true)
    expect(forge.posted.every((p) => p.body.includes('Fingerprint: approved-plan'))).toBe(true)
  })

  it('a record stale before the repair still refuses the start', async () => {
    const forge = forgeWithRecords(
      { [REPAIRED]: repairedBody, [RELATED]: relatedBody },
      { [REPAIRED]: [RELATED], [RELATED]: [REPAIRED] }
    )
    // An objective edited after the review: the record was already stale before the repair.
    forge.issues.set(REPAIRED, {
      ...forge.readers.readIssue(REPAIRED),
      body: repairedBody.replace('Keep the objective.', 'Keep another objective.')
    })
    const { frozen, comment } = await (async () => {
      const comment: string[][] = []
      const frozen: string[] = []
      await expect(
        prepareTask(
          { tranche: 'fixture', n: 1 },
          preparePostingDeps({
            repairIssue: (issue, body, labels, retry) =>
              repairIssueAtDispatch(issue, body, labels, retry, forge.repairDeps(comment)),
            assembleAndRenderBrief: async (_slug, _id, _surface, _body, opts) => {
              const body = await opts!.beforeIssueRender!(REPAIRED, forge.readers.readIssue(REPAIRED).body, [])
              return { ok: true as const, brief: body, issue: REPAIRED }
            },
            readReviewRecord: (issue) => readReviewRecord(issue, forge.readers),
            postMarkedComment: (_target, _ref, _marker, text) => {
              frozen.push(text)
              return 'https://example.com/brief'
            }
          })
        )
      ).rejects.toThrow(/cannot start a new run: the task's review record is stale/)
      return { frozen, comment }
    })()
    expect(frozen).toEqual([])
    expect(forge.posted).toEqual([])
    expect(comment.flat().some((line) => line.includes('refreshed'))).toBe(false)
  })

  it('a repair the write gate refuses refreshes no record', async () => {
    const forge = forgeWithRecords(
      { [REPAIRED]: repairedBody, [RELATED]: relatedBody },
      { [REPAIRED]: [RELATED], [RELATED]: [REPAIRED] }
    )
    const deps = { ...forge.repairDeps([]), collect: async () => [finding('objectives conflict')] }
    await expect(repairIssueAtDispatch(REPAIRED, repairedBody, [], 'retry', deps)).rejects.toThrow(/needs a ruling on/)
    expect(forge.posted).toEqual([])
  })
})

describe('dispatch repairs before rendering or freezing', () => {
  const original =
    '## Objectives\nO1. Keep the objective.\n\n## Surface\nin: src\nout: —\n\n**Boundary** — Pinned files: `src/module.ts`. Out: other work.\n'
  const finding = (message: string): CheckError => ({
    schema: 1,
    check: 'issue-content',
    severity: 'error',
    message,
    agent_recovery_prompt: 'Fix.'
  })

  for (const kind of ['tranche', 'backlog'] as const) {
    for (const repair of ['importer', 'rename'] as const) {
      it(`${kind} repairs an uncovered ${repair} before rendering, records the reason, and freezes the edited body`, async () => {
        let liveBody = original
        const calls: string[] = []
        const importerFacts = repair === 'importer' ? [{ file: 'src/module.ts', importers: ['consumer/use.ts'] }] : []
        const repairIssue: typeof repairIssueAtDispatch = (issue, body, labels, retry) =>
          repairIssueAtDispatch(issue, body, labels, retry, {
            collect: async (candidate) =>
              repair === 'importer'
                ? checkPinnedFileImportersCovered(candidate, importerFacts).errors.map(finding)
                : boundaryPinnedFiles(candidate).includes('src/module.ts')
                  ? [finding('missing pin')]
                  : [],
            importers: () => importerFacts,
            renames: () => (repair === 'rename' ? [{ from: 'src/module.ts', to: 'src/renamed.ts' }] : []),
            writeBody: (issue, candidate) => {
              expect(issue).toBe(427)
              calls.push('write')
              liveBody = candidate
            },
            postRepair: (_, reasons) => {
              expect(reasons.length).toBeGreaterThan(0)
              calls.push('reason')
            }
          })
        const render = async (opts?: {
          beforeIssueRender?: (issue: number, body: string, labels: string[]) => Promise<string>
        }) => {
          expect(opts?.beforeIssueRender).toBeDefined()
          const body = await opts!.beforeIssueRender!(427, liveBody, [])
          calls.push('render')
          expect(body).toBe(liveBody)
          return { ok: true as const, brief: body, issue: 427 }
        }
        const shared = {
          repairIssue,
          findExistingFrozenBrief: () => null,
          readReviewRecord: () => ({ state: 'current' as const }),
          postMarkedComment: (_target: 'pr' | 'issue', _ref: string, _marker: string, text: string) => {
            calls.push('freeze')
            expect(text).toContain(liveBody)
            return 'https://example.com/brief'
          },
          resolveDispatchAuthorization: () => ({ authorized: true, login: 'principal' }),
          runIssueWriteGate: async () => {
            throw new Error('already graded before render')
          },
          widenSurface: async () => {
            throw new Error('must not widen')
          }
        }
        if (kind === 'tranche')
          await prepareTask(
            { tranche: 'fixture', n: 1 },
            {
              ...shared,
              assembleAndRenderBrief: async (_slug, _id, _surface, _body, opts) => render(opts)
            }
          )
        else
          await prepareIssueTask(
            { issue: 427 },
            {
              ...shared,
              assembleAndRenderBriefForIssue: async (_issue, _override, opts) => render(opts)
            }
          )
        expect(calls).toEqual(['write', 'reason', 'render', 'freeze'])
      })
    }
  }

  it('unrepairable findings need a ruling and write or post nothing', async () => {
    await expect(
      repairIssueAtDispatch(427, original, [], 'retry', {
        collect: async () => [finding('objectives conflict')],
        importers: () => [],
        renames: () => [],
        writeBody: () => {
          throw new Error('must not write')
        },
        postRepair: () => {
          throw new Error('must not post')
        }
      })
    ).rejects.toThrow(/needs a ruling on:[\s\S]*objectives conflict/)
  })

  it('an importer the gate only warns about dispatches with no repair, no body write and no post', async () => {
    const warning: CheckError = {
      ...finding('Surface/importers: an importer merged after publication'),
      severity: 'warning'
    }
    const body = await repairIssueAtDispatch(427, original, [], 'retry', {
      collect: async () => [warning],
      importers: () => {
        throw new Error('must not list importers')
      },
      renames: () => {
        throw new Error('must not read renames')
      },
      writeBody: () => {
        throw new Error('must not write')
      },
      postRepair: () => {
        throw new Error('must not post')
      }
    })
    expect(body).toBe(original)
  })

  it('a dependency that merges within the bound is re-rendered and dispatched', async () => {
    let checks = 0
    let now = 0
    const blocker = { class: 'depends-on-not-merged' as const, message: 'dependency not merged' }
    const result = await prepareTask(
      { tranche: 'fixture', n: 1 },
      preparePostingDeps({
        dependencyClock: {
          now: () => now,
          sleep: async (ms) => {
            now += ms
          }
        },
        assembleAndRenderBrief: async () =>
          ++checks === 1
            ? { ok: false, missing: [blocker.message], dispatchBlockerDetails: [blocker] }
            : { ok: true, brief: BRIEF_TEXT, issue: 427 },
        postMarkedComment: () => 'https://example.com/brief'
      })
    )
    expect(result.issue).toBe(427)
    expect(checks).toBe(2)
    expect(now).toBe(30_000)
  })

  it('a dependency plus a missing section refuses immediately', async () => {
    const blocker = { class: 'depends-on-not-merged' as const, message: 'dependency not merged' }
    await expect(
      prepareTask(
        { tranche: 'fixture', n: 1 },
        preparePostingDeps({
          dependencyClock: {
            now: () => 0,
            sleep: async () => {
              throw new Error('must not wait')
            }
          },
          assembleAndRenderBrief: async () => ({
            ok: false,
            missing: [blocker.message, 'missing Test plan'],
            dispatchBlockerDetails: [blocker]
          })
        })
      )
    ).rejects.toThrow(/needs a ruling[\s\S]*missing Test plan/)
  })
})

describe('assignIssueAtRunStart — the Issue is assigned when its task run starts', () => {
  function world(overrides: Partial<IssueAssignmentDeps> = {}) {
    const added: Array<{ issue: number; login: string }> = []
    const warnings: string[] = []
    const deps: IssueAssignmentDeps = {
      fetchAssignees: () => [],
      currentLogin: () => 'principal-login',
      addAssignee: (issue, login) => {
        added.push({ issue, login })
      },
      warn: (message) => {
        warnings.push(message)
      },
      ...overrides
    }
    return { deps, added, warnings }
  }

  it('assigns an unassigned Issue to the authenticated identity, warning nothing', async () => {
    const w = world()
    await assignIssueAtRunStart(427, w.deps)
    expect(w.added).toEqual([{ issue: 427, login: 'principal-login' }])
    expect(w.warnings).toEqual([])
  })

  it('leaves an Issue with any assignee as it is, without resolving the identity or warning', async () => {
    const w = world({
      fetchAssignees: () => ['someone-else'],
      currentLogin: () => {
        throw new Error('the identity is not needed for an assigned Issue')
      }
    })
    await assignIssueAtRunStart(427, w.deps)
    expect(w.added).toEqual([])
    expect(w.warnings).toEqual([])
  })

  it('prints one warning and writes nothing when the assignees cannot be read', async () => {
    const w = world({ fetchAssignees: () => null })
    await assignIssueAtRunStart(427, w.deps)
    expect(w.added).toEqual([])
    expect(w.warnings).toHaveLength(1)
    expect(w.warnings[0]).toContain('current assignees')
  })

  it('prints one warning and writes nothing when the identity cannot be resolved', async () => {
    const w = world({ currentLogin: () => null })
    await assignIssueAtRunStart(427, w.deps)
    expect(w.added).toEqual([])
    expect(w.warnings).toHaveLength(1)
    expect(w.warnings[0]).toContain('authenticated')
  })

  it('prints one warning and never throws when the write fails', async () => {
    const w = world({
      addAssignee: () => {
        throw new Error('HTTP 403')
      }
    })
    await expect(assignIssueAtRunStart(427, w.deps)).resolves.toBeUndefined()
    expect(w.warnings).toHaveLength(1)
    expect(w.warnings[0]).toContain('Issue #427')
    expect(w.warnings[0]).toContain('HTTP 403')
  })
})

describe('dispatch over the in-memory tracker — no GitHub command is reachable', () => {
  const PRINCIPAL = 'a-principal'
  const memoryRef = (issue: number) => `memory-${issue}`
  const REPO_ROOT = join(import.meta.dir, '../../../../..')

  /** A tracker holding one task, memory-1, so Issue 1 names it. */
  async function world(options: Parameters<typeof createMemoryTracker>[0] = {}, body = 'Issue text') {
    const tracker = createMemoryTracker({ user: PRINCIPAL, ...options })
    await tracker.createTask({ title: 'task', body, labels: ['planned'] })
    const ops = createDispatchTrackerOps(async () => tracker, memoryRef)
    const trackerDeps = createDispatchTrackerDeps(ops, () => [PRINCIPAL])
    const base = {
      assembleAndRenderBrief: async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 1 }),
      readReviewRecord: () => ({ state: 'current' as const }),
      ...trackerDeps,
      runIssueWriteGate: async () => {}
    }
    return { tracker, ops, trackerDeps, base }
  }

  const savedPath = process.env.PATH
  beforeEach(() => {
    // No `gh` can run: a dispatch operation that still reaches for it fails here.
    process.env.PATH = '/nonexistent-dir'
  })
  afterEach(() => {
    process.env.PATH = savedPath
  })

  it('posts a first brief with the formatter bytes and returns the tracker-supplied URL', async () => {
    const w = await world()
    const result = await prepareTask({ tranche: 'fixture', n: 1 }, w.base)
    const comments = await w.tracker.listComments('memory-1')
    expect(comments).toHaveLength(1)
    expect(comments[0]?.body).toBe(
      markedCommentBody(FROZEN_BRIEF_V1_MARKER, `Brief hash: ${briefHash(BRIEF_TEXT)}\n${BRIEF_TEXT}`)
    )
    expect(comments[0]?.body.endsWith('\n')).toBe(true)
    expect(result.commentUrl).toBe(comments[0]?.url as string)
    expect(result.version).toBe(1)
  })

  it('refuses a second plain dispatch naming the existing comment, and supersedes with the next version', async () => {
    const w = await world()
    const first = await prepareTask({ tranche: 'fixture', n: 1 }, w.base)
    await expect(prepareTask({ tranche: 'fixture', n: 1 }, w.base)).rejects.toThrow(
      `is already dispatched — see ${first.commentUrl}`
    )
    const second = await prepareTask({ tranche: 'fixture', n: 1, supersede: { reason: 'wrong scope' } }, w.base)
    expect(second.version).toBe(2)
    const comments = await w.tracker.listComments('memory-1')
    expect(comments).toHaveLength(2)
    expect(comments[1]?.body).toBe(
      markedCommentBody(
        briefMarkerFor(2),
        `Brief hash: ${briefHash(BRIEF_TEXT)}\nSupersedes: ${first.commentUrl} — wrong scope\n${BRIEF_TEXT}`
      )
    )
    expect(second.commentUrl).toBe(comments[1]?.url as string)
  })

  it('serves both task address forms from the same tracker', async () => {
    const w = await world()
    const result = await prepareIssueTask(
      { issue: 1 },
      {
        ...w.base,
        assembleAndRenderBriefForIssue: async () => ({ ok: true as const, brief: BRIEF_TEXT, issue: 1 })
      }
    )
    expect(result.issue).toBe(1)
    expect((await w.tracker.listComments('memory-1'))[0]?.url as string).toBe(result.commentUrl)
  })

  it('ignores a frozen brief an untrusted author posted when it picks the newest', async () => {
    // The memory tracker stamps its own login on each comment: here that login is not a Principal.
    const outsider = await world({ user: 'someone-else' })
    await outsider.ops.postMarkedComment(
      1,
      FROZEN_BRIEF_V1_MARKER,
      `Brief hash: ${briefHash(BRIEF_TEXT)}\n${BRIEF_TEXT}`
    )
    expect(await outsider.tracker.listComments('memory-1')).toHaveLength(1)
    expect(await outsider.trackerDeps.findExistingFrozenBrief(1)).toBeNull()
    const trusted = await world()
    await trusted.ops.postMarkedComment(
      1,
      FROZEN_BRIEF_V1_MARKER,
      `Brief hash: ${briefHash(BRIEF_TEXT)}\n${BRIEF_TEXT}`
    )
    expect((await trusted.trackerDeps.findExistingFrozenBrief(1))?.version).toBe(1)
  })

  it('refuses duplicate detection when the comment read fails, posting nothing', async () => {
    const w = await world({ faults: { listComments: 'the tracker is down' } })
    await expect(prepareTask({ tranche: 'fixture', n: 1 }, w.base)).rejects.toThrow(
      /could not fetch Issue #1's comments.*refusing rather than risking a duplicate.*the tracker is down/s
    )
  })

  it('refuses before any read or write when the tracker identity is not a Principal', async () => {
    const w = await world({
      user: 'random-collaborator',
      faults: { getTask: 'must not be read', listComments: 'must not be read' }
    })
    let rendered = false
    await expect(
      prepareTask(
        { tranche: 'fixture', n: 1 },
        {
          ...w.base,
          assembleAndRenderBrief: async () => {
            rendered = true
            return { ok: true as const, brief: BRIEF_TEXT, issue: 1 }
          }
        }
      )
    ).rejects.toThrow(/random-collaborator.*Principal allowlist/s)
    expect(rendered).toBe(false)
  })

  it('treats an unresolvable tracker identity as unauthorized', async () => {
    const w = await world({ faults: { authenticatedUser: 'no identity' } })
    expect(await w.trackerDeps.resolveDispatchAuthorization()).toEqual({ authorized: false, login: null })
  })

  it('awaits delayed callbacks in order: authorization, gate, lookup, review record, before-post, post', async () => {
    const w = await world()
    const order: string[] = []
    const later = <T>(value: T, ms = 5) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))
    await prepareTask(
      { tranche: 'fixture', n: 1 },
      {
        ...w.base,
        repairIssue: undefined,
        resolveDispatchAuthorization: async () => {
          order.push('auth')
          return later({ authorized: true, login: PRINCIPAL })
        },
        runIssueWriteGate: async () => {
          order.push('gate')
          await later(undefined)
        },
        findExistingFrozenBrief: async () => {
          order.push('lookup')
          return later(null)
        },
        readReviewRecord: async () => {
          order.push('record')
          return later({ state: 'current' as const })
        },
        beforePost: async () => {
          order.push('before-post')
          await later(undefined)
        },
        postMarkedComment: async (...args) => {
          order.push('post')
          return later(await w.base.postMarkedComment(...args))
        }
      }
    )
    expect(order).toEqual(['auth', 'gate', 'lookup', 'record', 'before-post', 'post'])
  })

  it('a failed post is a hard refusal, never a success with an empty URL', () => {
    const script = join(mkdtempSync(join(tmpdir(), 'vinaya-failed-post-')), 'post.ts')
    writeFileSync(
      script,
      [
        `import { createMemoryTracker } from ${JSON.stringify(join(REPO_ROOT, 'harness/kernel/adapters/tracker/memory-tracker'))}`,
        `import { createDispatchTrackerOps } from ${JSON.stringify(join(REPO_ROOT, 'harness/processes/vinaya-strict/tools/task-contract/dispatch-task'))}`,
        `const tracker = createMemoryTracker({ faults: { postComment: 'tracker down' } })`,
        `await tracker.createTask({ title: 't' })`,
        `const ops = createDispatchTrackerOps(async () => tracker, (n) => 'memory-' + n)`,
        `const url = await ops.postMarkedComment(1, '<!-- m -->', 'body')`,
        `console.log('SUCCESS:' + url)`
      ].join('\n')
    )
    const run = Bun.spawnSync([process.execPath, script], { cwd: REPO_ROOT, env: { ...process.env, PATH: savedPath } })
    const out = `${run.stdout.toString()}${run.stderr.toString()}`
    expect(run.exitCode).toBe(1)
    expect(out).not.toContain('SUCCESS')
    expect(out).toContain('Could not post comment on issue 1')
    expect(out).toContain('tracker down')
  })

  it('reads body, labels, assignees and identity through the tracker', async () => {
    const w = await world({}, '## Objectives\nO1. x')
    expect(await w.ops.fetchIssueBody(1)).toBe('## Objectives\nO1. x')
    expect(await w.ops.fetchIssueLabels(1)).toEqual(['planned'])
    expect(await w.ops.fetchIssueAssignees(1)).toEqual([])
    expect(await w.ops.currentLogin()).toBe(PRINCIPAL)
  })

  it('a failed body or label read refuses with the failure named', async () => {
    const w = await world({ faults: { getTask: 'gone' } })
    await expect(w.ops.fetchIssueBody(1)).rejects.toThrow(/could not fetch Issue #1's body.*gone/s)
    await expect(w.ops.fetchIssueLabels(1)).rejects.toThrow(/could not fetch Issue #1's labels.*gone/s)
  })

  it('resolves the model from the Issue rationale, and an explicit model never reads the tracker', async () => {
    const w = await world({}, '**Suggested agent-class** — high — hard.')
    const fromRationale = await w.trackerDeps.resolveModelForDispatch('claude', 1, undefined)
    expect(fromRationale).toBe(
      resolveModelFromRationale('claude', '**Suggested agent-class** — high — hard.', undefined)
    )
    const down = await world({ faults: { getTask: 'down' } })
    expect(await down.trackerDeps.resolveModelForDispatch('codex', 1, 'gpt-explicit')).toBe('gpt-explicit')
    expect(await down.trackerDeps.resolveModelForDispatch('claude', 1, 'claude-explicit')).toBe('claude-explicit')
    await expect(down.trackerDeps.resolveModelForDispatch('claude', 1, undefined)).rejects.toThrow(
      /could not fetch Issue #1's body/
    )
  })

  it('resolves the model before the post for both agents, and a failed resolution freezes nothing', async () => {
    for (const agent of ['claude', 'codex'] as const) {
      const w = await world({}, '**Suggested agent-class** — mid — ok.')
      const started: Array<string | undefined> = []
      await dispatchTask(
        { tranche: 'fixture', n: 1, agent },
        {
          ...w.base,
          dispatchRole: (async (_role: string, _agent: string, _prompt: string, opts: { model?: string }) => {
            started.push(opts.model)
            expect(await w.tracker.listComments('memory-1')).toHaveLength(1)
          }) as unknown as DispatchTaskDeps['dispatchRole']
        }
      )
      expect(started).toHaveLength(1)
    }
    const broken = await world({ faults: { getTask: 'down' } })
    await expect(
      dispatchTask(
        { tranche: 'fixture', n: 1, agent: 'claude' },
        {
          ...broken.base,
          dispatchRole: (async () => {
            throw new Error('must not start')
          }) as unknown as DispatchTaskDeps['dispatchRole']
        }
      )
    ).rejects.toThrow(/could not fetch Issue #1's body/)
    expect(await broken.tracker.listComments('memory-1').catch(() => [])).toEqual([])
  })

  describe('assignment', () => {
    it('assigns the tracker identity to an unassigned task', async () => {
      const w = await world()
      await assignIssueAtRunStart(1, createIssueAssignmentDeps(w.ops))
      expect((await w.tracker.getTask('memory-1'))?.assignees).toEqual([PRINCIPAL])
    })

    it('never adds an assignee to an already-assigned task', async () => {
      const w = await world()
      await w.tracker.updateTask('memory-1', { assignees: ['someone-else'] })
      await assignIssueAtRunStart(1, createIssueAssignmentDeps(w.ops))
      expect((await w.tracker.getTask('memory-1'))?.assignees).toEqual(['someone-else'])
    })

    it('warns and continues when the read, the identity or the write fails', async () => {
      for (const fault of ['getTask', 'authenticatedUser', 'updateTask'] as const) {
        const w = await world({ faults: { [fault]: 'down' } })
        const warnings: string[] = []
        await expect(
          assignIssueAtRunStart(1, { ...createIssueAssignmentDeps(w.ops), warn: (m) => warnings.push(m) })
        ).resolves.toBeUndefined()
        expect(warnings).toHaveLength(1)
      }
    })
  })

  describe('repair', () => {
    const original =
      '## Objectives\nO1. Keep the objective.\n\n## Surface\nin: src\nout: —\n\n**Boundary** — Pinned files: `src/module.ts`. Out: other work.\n'
    const finding = (message: string): CheckError => ({
      schema: 1,
      check: 'issue-content',
      severity: 'error',
      message,
      agent_recovery_prompt: 'Fix.'
    })
    const repairDepsFor = (ops: ReturnType<typeof createDispatchTrackerOps>): DispatchRepairDeps => ({
      ...createRepairDeps(ops),
      records: undefined,
      collect: async (candidate) =>
        boundaryPinnedFiles(candidate).includes('src/module.ts') ? [finding('missing pin')] : [],
      importers: () => [],
      renames: () => [{ from: 'src/module.ts', to: 'src/renamed.ts' }]
    })

    it('edits the body, then posts the repair comment with the formatter bytes', async () => {
      const w = await world({}, original)
      const repaired = await repairIssueAtDispatch(1, original, [], 'retry', repairDepsFor(w.ops))
      expect((await w.tracker.getTask('memory-1'))?.body).toBe(repaired)
      const comments = await w.tracker.listComments('memory-1')
      expect(comments).toHaveLength(1)
      expect(
        comments[0]?.body.startsWith(
          '<!-- vinaya:plan-repair:v1 -->\nDispatch repaired the Issue before creating a worktree:\n- '
        )
      ).toBe(true)
      expect(comments[0]?.body.endsWith('\n')).toBe(true)
    })

    it('a failed edit posts nothing', async () => {
      const w = await world({ faults: { updateTask: 'edit refused' } }, original)
      await expect(repairIssueAtDispatch(1, original, [], 'retry', repairDepsFor(w.ops))).rejects.toThrow(
        /edit refused/
      )
      expect(await w.tracker.listComments('memory-1')).toEqual([])
    })
  })
})

describe("a start's reads of its own Issue over a dropped connection", () => {
  const failure = (stderr: string) => Object.assign(new Error('Command failed: gh'), { stderr })
  const DROPPED = 'error connecting to api.github.com\n'
  const ROW = {
    number: 1,
    html_url: 'https://github.com/o/r/issues/1',
    created_at: '2026-10-18T09:00:00Z',
    updated_at: '2026-10-18T10:00:00Z',
    title: 't',
    body: 'the body',
    state: 'open',
    labels: [{ name: 'bug' }],
    assignees: [{ login: 'ada' }]
  }

  /** A GitHub tracker over a `gh` that fails its first `failures` matching calls with `stderr`. */
  function world(opts: { failures: number; stderr?: string; fails?: (args: string[]) => boolean; reply?: string }) {
    const calls: string[][] = []
    const waits: number[] = []
    let left = opts.failures
    const runner = (args: string[]): string => {
      calls.push(args)
      if (left > 0 && (opts.fails?.(args) ?? true)) {
        left -= 1
        throw failure(opts.stderr ?? DROPPED)
      }
      if (opts.reply !== undefined) return opts.reply
      if (args[1] === 'graphql') {
        const page = { pageInfo: { hasNextPage: false, endCursor: null } }
        return JSON.stringify({
          data: {
            repository: {
              issueOrPullRequest: {
                ...ROW,
                __typename: 'Issue',
                url: ROW.html_url,
                createdAt: ROW.created_at,
                updatedAt: ROW.updated_at,
                labels: { ...page, nodes: ROW.labels },
                assignees: { nodes: ROW.assignees },
                comments: { ...page, nodes: [] }
              }
            }
          }
        })
      }
      const path = args.find((arg) => arg === 'user' || arg.startsWith('repos/')) ?? ''
      if (path === 'user') return JSON.stringify({ login: 'ada' })
      if (path.includes('/comments?')) return '[]'
      return JSON.stringify(ROW)
    }
    const tracker = resolveTracker('o/r', { runner, env: {} })
    const ops = createDispatchTrackerOps(
      async () => tracker,
      undefined,
      async (ms) => void waits.push(ms)
    )
    return { ops, calls, waits }
  }

  const READS = [
    {
      name: 'comments',
      run: (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.fetchIssueComments(1),
      answer: [] as unknown,
      lost: /could not fetch Issue #1's comments to check for an existing brief/
    },
    {
      name: 'body',
      run: (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.fetchIssueBody(1),
      answer: 'the body',
      lost: /could not fetch Issue #1's body/
    },
    {
      name: 'labels',
      run: (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.fetchIssueLabels(1),
      answer: ['bug'],
      lost: /could not fetch Issue #1's labels/
    },
    {
      name: 'assignees',
      run: (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.fetchIssueAssignees(1),
      answer: ['ada'],
      lost: null
    },
    {
      name: 'login',
      run: (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.currentLogin(),
      answer: 'ada',
      lost: null
    }
  ]

  for (const read of READS) {
    it(`${read.name}: answers after one and after three dropped connections; a fourth is today's outcome`, async () => {
      for (const failures of [1, 3]) {
        const w = world({ failures })
        expect(await read.run(w.ops)).toEqual(read.answer as never)
        expect(w.waits).toEqual([2000, 5000, 15000].slice(0, failures))
      }
      const w = world({ failures: 4 })
      if (read.lost === null) expect(await read.run(w.ops)).toBeNull()
      else await expect(read.run(w.ops) as Promise<unknown>).rejects.toThrow(read.lost)
      expect(w.waits).toEqual([2000, 5000, 15000])
      expect(w.calls).toHaveLength(4)
    })
  }

  it('asks once on a missing Issue, server error, or unreadable reply', async () => {
    const answers = [
      { failures: 1, stderr: 'gh: Not Found (HTTP 404)' },
      { failures: 1, stderr: 'gh: Server Error (HTTP 503)' },
      { failures: 0, reply: 'not json' }
    ]
    for (const answer of answers) {
      for (const read of READS) {
        const w = world(answer)
        await (read.run(w.ops) as Promise<unknown>).catch(() => undefined)
        expect(w.waits).toEqual([])
        expect(w.calls).toHaveLength(1)
      }
    }
  })

  it('uses the other budget for task and comment reads without waiting for a connection retry', async () => {
    for (const read of READS) {
      const w = world({ failures: 1, stderr: 'gh: API rate limit exceeded (HTTP 403)' })
      if (read.name === 'login') {
        expect(await read.run(w.ops)).toBeNull()
        expect(w.calls).toHaveLength(1)
      } else {
        expect(await read.run(w.ops)).toEqual(read.answer as never)
        expect(w.calls).toHaveLength(2)
        expect(w.calls[1]?.[1]).toBe('graphql')
      }
      expect(w.waits).toEqual([])
    }
  })

  it('sends each comment, assignment and body write once on a dropped connection or a rate refusal', async () => {
    const writes = [
      (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.postMarkedCommentOrThrow(1, '<!-- m -->', 'text'),
      (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.addAssignee(1, 'bob'),
      (ops: ReturnType<typeof createDispatchTrackerOps>) => ops.writeBody(1, 'new body')
    ]
    for (const stderr of [DROPPED, 'gh: API rate limit exceeded (HTTP 403)']) {
      for (const write of writes) {
        const w = world({ failures: 9, stderr, fails: (args) => args.includes('-X') })
        await expect(write(w.ops) as Promise<unknown>).rejects.toThrow()
        expect(w.calls.filter((args) => args.includes('-X'))).toHaveLength(1)
        expect(w.calls.some((args) => args[1] === 'graphql')).toBe(false)
        expect(w.waits).toEqual([])
      }
    }
  })
})

describe('a single start runs on the model its Issue names', () => {
  const CLASS_HIGH = '**Suggested agent-class** — high — hard.'
  const issueBody = (...header: string[]) => [...header, '', CLASS_HIGH].join('\n')
  const NAMED = issueBody('**Agent:** claude', '**Model:** claude-sonnet-5-6')

  async function resolver(body: string) {
    const tracker = createMemoryTracker({ user: 'a-principal' })
    await tracker.createTask({ title: 'task', body, labels: ['planned'] })
    const ops = createDispatchTrackerOps(
      async () => tracker,
      (issue) => `memory-${issue}`
    )
    return createDispatchTrackerDeps(ops).resolveModelForDispatch
  }

  async function resolve(body: string, agent: 'claude' | 'codex', explicit?: string) {
    let source: string | undefined
    const model = await (await resolver(body))(agent, 1, explicit, (reported) => {
      source = reported
    })
    return { model, source }
  }

  it("gives the Issue's model to a start on the agent it names, over the class", async () => {
    expect(await resolve(NAMED, 'claude')).toEqual({ model: 'claude-sonnet-5-6', source: 'model-line' })
  })

  it('gives a codex start no Claude model', async () => {
    expect(await resolve(NAMED, 'codex')).toEqual({ model: undefined, source: 'agent-default' })
  })

  it('gives a claude start no Codex model: the class picks', async () => {
    const body = issueBody('**Agent:** codex', '**Model:** gpt-5.5')
    expect(await resolve(body, 'claude')).toEqual({ model: 'opus', source: 'agent-class' })
  })

  it('keeps a model on the command line', async () => {
    expect(await resolve(NAMED, 'claude', 'fable')).toEqual({ model: 'fable', source: 'command-line' })
  })

  it("picks the class's model, as before, when the Issue has no model line", async () => {
    for (const body of [issueBody('**Agent:** claude'), issueBody()]) {
      expect(await resolve(body, 'claude')).toEqual({ model: 'opus', source: 'agent-class' })
    }
  })

  it.each([
    ['begins with a dash', issueBody('**Agent:** claude', '**Model:** --dangerous'), 'claude'],
    ['begins with a dash on the other agent', issueBody('**Agent:** codex', '**Model:** -m'), 'claude'],
    ['holds a space', issueBody('**Agent:** claude', '**Model:** claude sonnet'), 'claude'],
    ["names a Claude model for codex's header", issueBody('**Agent:** codex', '**Model:** claude-opus-5'), 'codex'],
    ['names a Claude model for another start', issueBody('**Agent:** codex', '**Model:** sonnet'), 'claude']
  ] as const)('refuses a model line that %s, naming the line', async (_name, body, agent) => {
    await expect(resolve(body, agent)).rejects.toThrow(/Issue #1's `\*\*Model:\*\*` line \(".+"\) names a/)
  })

  it('posts no brief and starts no agent when a dispatch meets a refused model line', async () => {
    let posted = false
    await expect(
      dispatchTask(
        { tranche: 'plan-brief-v1', n: 1, agent: 'claude' },
        postingDeps({
          assembleAndRenderBrief: async () => ({ ok: true, brief: BRIEF_TEXT, issue: 1 }),
          resolveModelForDispatch: await resolver(issueBody('**Agent:** claude', '**Model:** --dangerous')),
          postMarkedComment: () => {
            posted = true
            return 'unused'
          }
        })
      )
    ).rejects.toThrow('("--dangerous") names a model that is not a plain model name')
    expect(posted).toBe(false)
  })
})
