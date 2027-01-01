import { afterAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  briefHash,
  compareManifest,
  policyDigest
} from '@harness/workflow/tools/task-contract/review-input-manifest.js'
import { DEFAULT_REVIEW_POLICY } from '@harness/workflow/tools/task-contract/review-policy.js'
import { briefMarkerFor } from '@harness/workflow/tools/task-contract/brief-validation.js'
import { type Objective, objectivesVersion } from '@harness/workflow/tools/task-contract/objectives.js'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict
} from '@harness/workflow/tools/task-contract/verdict-extraction.js'
import {
  checkReviewGate,
  newestVerdictBodies,
  type ReviewGateComment,
  type ReviewGateInput
} from '@harness/workflow/tools/review-gate.js'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker.js'
import { SECRET_SCAN_CHECK } from '../bin/review-post.js'
import { lintReviewerPrompt, secretsRule } from '../driver/reviewer-dispatch.js'
import { reviewerCandidateInputPaths } from '../driver/reviewer-isolation.js'
import {
  type ChangeReader,
  frozenBriefHashes,
  gitChangeReader,
  reviewWorktreeArgs,
  runVibeReview,
  secretScanStatusFromJobLog,
  trackerActor,
  trackerTitle,
  VIBE_CHANGE_COMMENT_MARKER
} from './vibe-review.js'
import { refusingGh } from '@harness/workflow/tests/tracker-only-world.js'

const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const OBJECTIVES = 'c'.repeat(64)
const BRIEF = 'The frozen brief for this change.'
const PR = 21
const ISSUE = 34
type Deps = NonNullable<Parameters<typeof runVibeReview>[1]>

function securitySummary(claim: 'uncited' | 'labelled' | 'labelled-uncited' | undefined): string {
  if (claim === 'uncited') return 'none found'
  if (claim === 'labelled') return `SECRETS: none found — ${SECRET_SCAN_CHECK} passed`
  if (claim === 'labelled-uncited') return 'secrets: none found'
  return `none found — ${SECRET_SCAN_CHECK} passed`
}

function world(
  options: {
    state?: string
    noBrief?: boolean
    moved?: boolean
    /** The pull request's overall CI line; red when absent. */
    ci?: 'red' | 'pending'
    /** The security reviewer's whole summary, in place of the clean claim `claim` words. */
    summary?: string
    scan?: 'absent' | 'pending' | 'fail'
    scanAfter?: 'pending' | 'fail'
    /** The repository registers no secret scan: at every read, or only at the reads before or after the first. */
    unregistered?: 'always' | 'first' | 'later'
    /** The scan reads pending this many times, then passes. */
    pendingReads?: number
    /** How the security summary words its clean claim; the default cites the scan by name. */
    claim?: 'uncited' | 'labelled' | 'labelled-uncited'
    foreignScan?: boolean
    /** The code host's answer on the pull request; it merges when absent. `throws` is a read that fails. */
    merge?: { mergeable?: string; head?: string } | 'throws'
    /** The task Issue lacks the vibe label. */
    plannedIssue?: boolean
    finding?: 'code-reviewer' | 'security'
    failed?: boolean
    unfinished?: boolean
    rejected?: boolean
    tamper?: (body: string) => string
    agent?: 'claude' | 'codex'
    titleFails?: boolean
    logFails?: boolean
    /** Every write on the run's Log handle throws. */
    logRefuses?: boolean
    /** Handing the pull request over to be followed fails. */
    followFails?: boolean
    /** Nothing is recorded: there is no Log handle for the run. */
    recordingOff?: boolean
    /** A seat's findings, in the order its reviewer returns them. */
    findings?: Partial<Record<'code-reviewer' | 'security', { severity: string; category?: string }[]>>
    /** The seat that returns a blocked result only the Principal can settle. */
    escalates?: 'code-reviewer' | 'security'
    actor?: string
    /** The person stops being a configured Principal once a verdict is about to be posted. */
    demoted?: boolean
    actorUnread?: boolean
    sourceUnavailable?: boolean
    postFails?: boolean
    checkoutFails?: boolean
    /** The judged head, base and brief; the shared constants when absent. */
    head?: string
    base?: string
    brief?: string
    /** Today's outcomes; one outcome, under the fixed version, when absent. */
    objectives?: Objective[]
    /** Comments already on the pull request before the review. */
    comments?: ReviewGateComment[]
    /** The task Issue's comments, or a read that fails. */
    issueComments?: ReviewGateComment[] | 'fails'
    change?: (base: string) => ChangeReader
    full?: boolean
    /** The comment naming the starting commit cannot be posted. */
    scopeCommentFails?: boolean
    /** Collaborators that replace this world's stand-ins. */
    over?: Partial<Deps>
  } = {}
) {
  const head = options.head ?? HEAD
  const base = options.base ?? BASE
  const brief = options.brief ?? BRIEF
  const objectives = options.objectives ?? [{ id: 'O1', text: 'Ship the change.' }]
  const objectivesVer = options.objectives === undefined ? OBJECTIVES : objectivesVersion(objectives)
  const prompts: Record<string, string> = {}
  const checkouts: { priorFindings: string; changeDiff: string | null }[] = []
  const events: string[] = []
  const followed: unknown[] = []
  const runLog: {
    started?: Record<string, unknown>
    verdicts: unknown[]
    ended?: unknown
    exited?: unknown
    flushed: number
  } = { verdicts: [], flushed: 0 }
  const refuse = () => {
    if (options.logRefuses) throw new Error('The Log refuses the write.')
  }
  const models = { 'code-reviewer': 'opus-fixture', security: 'sonnet-fixture' }
  const dispatchedModels: Record<string, string | undefined> = {}
  const posts: ReviewGateComment[] = [...(options.comments ?? [])]
  const readbacks: number[] = []
  const dispatches: { role: string; agent: string; workRef: string | undefined; flow: string | undefined }[] = []
  const gate: ReviewGateInput = {
    manifestVersion: 2,
    headSha: head,
    baseSha: base,
    briefHash: briefHash(brief),
    policy: DEFAULT_REVIEW_POLICY,
    objectivesVersion: objectivesVer,
    rulingOrdinal: 3,
    pauseBoundRuling: { rulingId: 'ruling', pauseId: 'pause', contentDigest: 'd'.repeat(64) },
    principalAllowlist: ['principal'],
    labels: [],
    waiverLabelActor: null,
    comments: posts
  }
  let reads = 0
  let scanReads = 0
  let sleeps = 0
  let sourceToolsClosed = 0
  const deps: Deps = {
    readRepository: () => 'acme/widgets',
    readTitle: (repository, issue) => {
      expect([repository, issue]).toEqual(['acme/widgets', ISSUE])
      if (options.titleFails) throw new Error('The Issue could not be read.')
      return 'The Issue title, distinct from the pull request'
    },
    resolveModels: () => models,
    openRun: ({ runId, repository, workRef }) => {
      expect(repository).toBe('acme/widgets')
      expect(workRef).toBe(`acme/widgets#${ISSUE}`)
      expect(runId).toBe(process.env.VINAYA_RUN_ID as string)
      if (options.recordingOff) return undefined
      return {
        run: {
          started: (started) => {
            refuse()
            events.push('run-started')
            runLog.started = started
            if (options.logFails) throw new Error('The Log is down.')
          },
          ended: (ended) => {
            refuse()
            events.push('run-ended')
            runLog.ended = ended
            if (options.logFails) throw new Error('The Log is down.')
          },
          exited: (exited) => {
            refuse()
            events.push('run-exited')
            runLog.exited = exited
          }
        },
        review: {
          verdicts: (detail) => {
            refuse()
            events.push('verdicts')
            runLog.verdicts.push(detail)
          }
        },
        flush: async () => {
          refuse()
          runLog.flushed++
        }
      }
    },
    follow: async (input) => {
      events.push('follow')
      followed.push(input)
      if (options.followFails) throw new Error('The pull request could not be followed.')
    },
    readPr: () => ({
      state: options.state ?? 'OPEN',
      body: `Closes #${ISSUE}`,
      headRefOid: options.moved && reads++ > 0 ? BASE : head,
      headRefName: `task/issue-${ISSUE}`,
      baseRefName: 'main',
      isCrossRepository: false
    }),
    readBrief: (issue) => {
      expect(issue).toBe(ISSUE)
      if (options.noBrief) throw new Error('No frozen brief on the Issue.')
      return brief
    },
    readGate: () => ({
      ok: true,
      input: options.demoted && dispatches.length > 0 ? { ...gate, principalAllowlist: ['someone-else'] } : gate
    }),
    readActor: trackerActor(async () =>
      createMemoryTracker({
        user: options.actor ?? 'principal',
        faults: options.actorUnread ? { authenticatedUser: 'no answer' } : undefined
      })
    ),
    readObjectives: () => ({
      version: objectivesVer,
      text: objectives.map((o) => `${o.id}. ${o.text}`).join('\n'),
      objectives,
      edit: null
    }),
    readIssueComments: (issue) => {
      expect(issue).toBe(ISSUE)
      if (options.issueComments === 'fails') throw new Error('The Issue comments could not be read.')
      return options.issueComments ?? []
    },
    readChange: options.change ?? (() => ({ isAncestor: () => null, patchIdOf: () => null, interdiff: () => null })),
    readRulings: () => ['A Principal ruling.'],
    readMerge: () => {
      if (options.merge === 'throws') throw new Error('forge unreachable')
      const trunk = { base: 'trunk', defaultBranch: 'trunk' }
      return { mergeable: 'MERGEABLE', head, ...trunk, ...options.merge }
    },
    isVibeIssue: () => !options.plannedIssue,
    cliCommand: () => 'bun apps/cli/src/index.ts',
    readCi: () => options.ci ?? 'red',
    scanConfig: () => ({ kind: 'ran', output: 'Configuration scanner output' }),
    prepareSources: async ({ base, round }) => ({
      unavailable: options.sourceUnavailable
        ? [{ sourceId: 'README.md', unavailable: { reason: 'not_found', detail: 'gone' } } as never]
        : [],
      manifest: {
        schemaVersion: 1,
        round,
        base,
        preparedAt: '2026-12-09T01:00:00Z',
        briefDigest: 'fixture',
        digest: 'fixture',
        sources: [
          {
            sourceId: 'README.md',
            canonicalUri: 'repository:README.md',
            requirementText: 'README.md',
            governs: 'the fixture',
            objectiveIds: [],
            deliveryMode: 'retrieval_tool',
            contentDigest: 'fixture',
            retrievedAt: '2026-12-09T01:00:00Z',
            versionOrRevision: HEAD,
            mediaType: 'text/plain',
            snapshotRef: null,
            freshnessPolicy: 'pinned',
            trustClassification: 'repository'
          }
        ]
      }
    }),
    startTools: async () => ({
      bridge: { command: 'fixture', args: [] },
      close: async () => {
        sourceToolsClosed++
      }
    }),
    sleep: () => {
      sleeps++
      // A scan that is pending must settle before any reviewer starts.
      expect(dispatches).toEqual([])
    },
    readScan: (pr, branch, scanned) => {
      expect([pr, branch, scanned]).toEqual([PR, `task/issue-${ISSUE}`, head])
      if (options.pendingReads !== undefined && sleeps < options.pendingReads) return { status: 'pending' }
      const later = scanReads++ > 0
      if (options.unregistered === 'always' || options.unregistered === (later ? 'later' : 'first'))
        return { status: 'unregistered' }
      const status = later ? (options.scanAfter ?? options.scan) : options.scan
      if (status) return { status }
      return {
        status: 'pass',
        evidence: `${SECRET_SCAN_CHECK} passed on ${options.foreignScan ? BASE : head} (Actions job ID 82)`
      }
    },
    checkout: ({ manifest, brief: checkedOutBrief, priorFindings, changeDiff }) => {
      if (options.checkoutFails) throw new Error('The worktree could not be added.')
      expect(checkedOutBrief).toBe(brief)
      expect(manifest.headSha).toBe(head)
      checkouts.push({ priorFindings, changeDiff })
      const staged = (dir: string) => ({ dir, paths: reviewerCandidateInputPaths(dir) })
      return {
        sourceStore: '/workspace/sources',
        changedPaths: () => ['.agents/example.md'],
        stager: {
          stage: async () => staged('/workspace/candidate'),
          stageAttempt: async (_round, role, attempt) => staged(`/workspace/${role}-${attempt}`)
        },
        close: () => {}
      }
    },
    dispatch: async (role, agent, prompt, opts) => {
      events.push(`dispatch:${role}`)
      prompts[role] = prompt
      dispatchedModels[role] = opts.model
      dispatches.push({ role, agent, flow: process.env.VINAYA_FLOW, workRef: process.env.VINAYA_WORK_REF })
      expect(opts.task).toBe(ISSUE)
      expect(opts.pr).toBe(PR)
      expect(opts.unattended).toBe(true)
      expect(opts.devToolsBridge?.command).toBe('fixture')
      expect(prompt).toContain('REQUIRED SOURCES')
      expect(prompt).toContain('README.md')
      expect(prompt).toContain(`CI: ${options.ci ?? 'red'}`)
      expect(prompt.includes('Configuration scanner output')).toBe(role === 'security')
      expect(prompt).toContain(reviewerCandidateInputPaths(opts.cwd ?? '').brief)
      expect(prompt).toContain('Reviewer doctrine for the fixture.')
      if (role === 'security' && options.failed) throw new Error('Vendor dispatch failed.')
      const reviewResult: Record<string, unknown> = {
        role: role === 'security' ? 'security-reviewer' : role,
        schemaVersion: 1,
        status: 'completed',
        headSha: prompt.match(/headSha ([a-f0-9]+)/)?.[1],
        manifestDigest: prompt.match(/manifestDigest ([a-f0-9]+)/)?.[1],
        summary: role === 'security' ? (options.summary ?? securitySummary(options.claim)) : 'The change conforms.',
        findings: options.findings?.[role as 'code-reviewer' | 'security']
          ? options.findings[role as 'code-reviewer' | 'security']?.map((f, i) => ({
              ...f,
              file: 'src/example.ts',
              line: 20 + i,
              description: 'A secret wording of the finding.'
            }))
          : options.finding === role
            ? [
                {
                  severity: role === 'security' ? 'HIGH' : 'BLOCKER',
                  file: 'src/example.ts',
                  line: 12,
                  description: 'The path drops a required result.'
                }
              ]
            : [],
        objectiveResults:
          role === 'security' && options.rejected
            ? []
            : objectives.map(({ id }) => ({
                id,
                status: 'MET',
                evidence: 'src/example.ts:12 returns the recorded result.'
              }))
      }
      if (options.escalates === role) {
        reviewResult.status = 'blocked'
        reviewResult.blocker = { kind: 'scope_unclear', detail: 'A secret wording of the blocker.' }
        delete reviewResult.findings
        delete reviewResult.objectiveResults
      }
      return {
        exitCode: 0,
        durationMs: 1,
        usage: null,
        resumeId: `fixture-${role}`,
        timedOut: false,
        reviewOutput: {
          adapter: 'codex --output-schema',
          event: null,
          raw: role === 'security' && options.unfinished ? null : { reviewResult }
        }
      }
    },
    resolveDoctrine: async () => 'Reviewer doctrine for the fixture.',
    post: (_pr, body) => {
      if (options.postFails) throw new Error('The forge refused the verdict.')
      if (options.scopeCommentFails && body.startsWith(VIBE_CHANGE_COMMENT_MARKER))
        throw new Error('The forge refused the comment.')
      return posts.push({ author: 'principal', body: options.tamper?.(body) ?? body })
    },
    readComment: (id) => {
      readbacks.push(id)
      const comment = posts[id - 1]
      if (!comment) throw new Error('Missing comment')
      return comment
    }
  }
  Object.assign(deps, options.over)
  return {
    run: () =>
      runVibeReview(
        { pr: PR, agent: options.agent ?? 'codex', ...(options.full === undefined ? {} : { full: options.full }) },
        deps
      ),
    prompts,
    checkouts,
    events,
    followed,
    runLog,
    models,
    dispatchedModels,
    posts,
    readbacks,
    dispatches,
    gate,
    sourceToolsClosed: () => sourceToolsClosed
  }
}

describe('vibe review', () => {
  it('disables Git hooks before checking out the candidate', () => {
    expect(reviewWorktreeArgs('/workspace/judged', HEAD)).toEqual([
      '-c',
      'core.hooksPath=/dev/null',
      'worktree',
      'add',
      '--detach',
      '/workspace/judged',
      HEAD
    ])
  })

  it('keeps the location and severity of a finding in a rejected review', async () => {
    const fixture = world({ rejected: true, finding: 'security' })
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('HIGH src/example.ts:12')
    expect(fixture.posts).toEqual([])
  })

  it('reads the scan result from the checks step even when another check fails', () => {
    const prefix = 'vinaya check --all --diff-only\tRun checks\t2026-12-09T01:00:00Z '
    const pass = `${prefix}✓ ${SECRET_SCAN_CHECK}: pass (12ms)`
    expect(secretScanStatusFromJobLog(`${pass}\n${prefix}✗ format: fail (3ms)`)).toBe('pass')
    expect(secretScanStatusFromJobLog(pass.replace('Run checks', 'Adopter CI setup'))).toBe('absent')
    expect(secretScanStatusFromJobLog(pass.replace('pass (', 'fail ('))).toBe('fail')
    expect(secretScanStatusFromJobLog(pass.replace('pass (', 'skipped ('))).toBe('absent')
  })

  it.each([
    [{ state: 'CLOSED' }, 'closed'],
    [{ noBrief: true }, 'No frozen brief']
  ] as const)('refuses an ineligible pull request before dispatching (%j)', async (options, message) => {
    const fixture = world(options)
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(message)
    expect(fixture.posts).toEqual([])
    expect(fixture.dispatches).toEqual([])
  })

  it('publishes a review over the in-memory tracker with a `gh` that refuses every Issue request', async () => {
    const tracker = createMemoryTracker({ user: 'principal', reference: () => String(ISSUE) })
    await tracker.createTask({ title: 'The Issue title', body: 'A task.', labels: [] })
    const source = async () => tracker
    const guard = refusingGh()
    try {
      // The gate and the objectives are the review gate's own reads, so they stay this world's stand-ins.
      const fixture = world({ over: { readActor: trackerActor(source), readTitle: trackerTitle(source) } })
      expect((await fixture.run()).kind).toBe('posted')
      expect(guard.refused()).toEqual([])
    } finally {
      guard.restore()
    }
  })

  it('posts and re-reads both clean verdicts with all manifest fields and the judged head’s scan', async () => {
    const before = process.env.VINAYA_FLOW
    const fixture = world()
    expect((await fixture.run()).kind).toBe('posted')
    expect(fixture.readbacks).toEqual([1, 2])
    const bodies = fixture.posts.map((c) => c.body)
    const code = extractCodeReviewVerdict(bodies)
    const security = extractSecurityReviewVerdict(bodies)
    const manifest = {
      manifestVersion: 2 as const,
      headSha: HEAD,
      baseSha: BASE,
      briefHash: briefHash(BRIEF),
      objectivesVersion: OBJECTIVES,
      rulingOrdinal: 3,
      pauseBoundRuling: fixture.gate.pauseBoundRuling,
      policyDigest: policyDigest(DEFAULT_REVIEW_POLICY)
    }
    expect([code.value, security.value]).toEqual(['APPROVE', 'PASS'])
    expect(compareManifest(code, manifest).bound).toBe(true)
    expect(compareManifest(security, manifest).bound).toBe(true)
    expect(bodies[1]).toContain(`${SECRET_SCAN_CHECK} passed on ${HEAD} (Actions job ID 82)`)
    expect(fixture.dispatches).toEqual([
      { role: 'code-reviewer', agent: 'codex', flow: 'vibe', workRef: `acme/widgets#${ISSUE}` },
      { role: 'security', agent: 'codex', flow: 'vibe', workRef: `acme/widgets#${ISSUE}` }
    ])
    expect(process.env.VINAYA_FLOW).toBe(before)
  })

  it.each(['claude', 'codex'] as const)(
    'records the run start before the first reviewer, with the Issue reference, title and models (%s)',
    async (agent) => {
      const fixture = world({ agent })
      expect((await fixture.run()).kind).toBe('posted')
      expect(fixture.events[0]).toBe('run-started')
      expect(fixture.events.indexOf('run-started')).toBeLessThan(
        fixture.events.findIndex((e) => e.startsWith('dispatch:'))
      )
      expect(fixture.runLog.started).toEqual({
        process: 'vibe',
        work: { ref: `acme/widgets#${ISSUE}`, title: 'The Issue title, distinct from the pull request' },
        seats: [
          { seat: 'code-reviewer', model: 'opus-fixture' },
          { seat: 'security', model: 'sonnet-fixture' }
        ]
      })
      expect(fixture.dispatchedModels).toEqual({ 'code-reviewer': 'opus-fixture', security: 'sonnet-fixture' })
      expect(fixture.runLog.ended).toEqual({ outcome: 'ready' })
      expect(fixture.runLog.exited).toEqual({ kind: 'finished', code: 0 })
      expect(fixture.runLog.flushed).toBe(1)
    }
  )

  it.each([
    [{ finding: 'code-reviewer' }, 'review_refused'],
    [{ rejected: true }, 'review_missing'],
    [{ failed: true }, 'review_missing'],
    [{ moved: true }, 'input_changed'],
    [{ scan: 'fail' }, 'secret_scan_not_passed']
  ] as const)(
    'ends the run with an error exit, never a successful one, when the review is refused (%j)',
    async (options, errorType) => {
      const before = { ...process.env }
      const fixture = world(options)
      expect((await fixture.run()).kind).toBe('refused')
      expect(fixture.runLog.ended).toEqual({ outcome: 'stopped', errorType })
      expect(fixture.runLog.exited).toEqual({ kind: 'error', code: 1, errorType })
      expect(fixture.runLog.flushed).toBe(1)
      expect(process.env.VINAYA_RUN_ID).toBe(before.VINAYA_RUN_ID)
      expect(process.env.VINAYA_WORK_REF).toBe(before.VINAYA_WORK_REF)
      expect(process.env.VINAYA_FLOW).toBe(before.VINAYA_FLOW)
    }
  )

  it('records no invented title when the Issue cannot be read, and tolerates a Log that fails', async () => {
    const fixture = world({ titleFails: true, logFails: true })
    expect((await fixture.run()).kind).toBe('posted')
    expect(fixture.runLog.started?.work).toEqual({ ref: `acme/widgets#${ISSUE}` })
    // A start that threw still closes the run: end, exit and flush are written.
    expect(fixture.runLog.ended).toEqual({ outcome: 'ready' })
    expect(fixture.runLog.exited).toEqual({ kind: 'finished', code: 0 })
    expect(fixture.runLog.flushed).toBe(1)
  })

  it.each([
    [{ finding: 'code-reviewer' }, 'BLOCKER src/example.ts:12'],
    [{ finding: 'security' }, 'HIGH src/example.ts:12'],
    [{ failed: true }, 'Vendor dispatch failed'],
    [{ unfinished: true }, 'attempt 2'],
    [{ rejected: true }, 'do not cover the resolved objectives'],
    [{ moved: true }, 'head moved'],
    [{ scan: 'absent' }, 'is absent'],
    [{ scan: 'pending' }, 'is pending'],
    [{ scan: 'fail' }, 'is failing'],
    [{ scanAfter: 'pending' }, 'is pending'],
    [{ foreignScan: true }, 'did not cite a clean']
  ] as const)('reports a failed review or changed input without posting (%j)', async (options, message) => {
    const fixture = world(options)
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(message)
    expect(fixture.posts).toEqual([])
  })

  it.each(['uncited', 'labelled', 'labelled-uncited'] as const)(
    'publishes a %s clean claim with the scan result read, under one SECRETS label',
    async (claim) => {
      const fixture = world({ claim })
      expect((await fixture.run()).kind).toBe('posted')
      const security = fixture.posts[1]?.body ?? ''
      expect(security).toContain(`${SECRET_SCAN_CHECK} passed on ${HEAD} (Actions job ID 82)`)
      expect(security.match(/SECRETS:/g)).toHaveLength(1)
    }
  )

  it.each(['pending', 'red'] as const)(
    'gives the security reviewer one secrets rule, from the scan result, when CI reads %s',
    async (ci) => {
      const fixture = world({ ci })
      expect((await fixture.run()).kind).toBe('posted')
      const prompt = fixture.prompts.security ?? ''
      expect(prompt).toContain(secretsRule('pass'))
      expect(prompt).not.toContain('only when CI above is green')
      expect(prompt).not.toContain('For the secrets line, use')
      expect(prompt.match(/decide the secrets line|For the secrets line/g)).toHaveLength(1)
      expect(fixture.prompts['code-reviewer']).not.toContain('secrets line')
    }
  )

  it('shows how the summary opens, and the scan result, when it refuses a summary without the clean claim', async () => {
    const opening = `CI is pending,\nso I cannot cite the scan. ${'x'.repeat(300)}`
    const fixture = world({ ci: 'pending', summary: opening })
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('did not cite a clean')
    expect(result.message).toContain("The scan's result was pass.")
    const shown = opening.replace('\n', ' ').slice(0, 200)
    expect(result.message).toContain(`The security summary opens: "${shown}"`)
    expect(result.message).not.toContain('x'.repeat(200))
    expect(fixture.posts).toEqual([])
  })

  it('starts reviewers only after a pending scan settles to a pass', async () => {
    const fixture = world({ pendingReads: 2 })
    expect((await fixture.run()).kind).toBe('posted')
    expect(fixture.dispatches).toHaveLength(2)
  })

  it.each([{ scan: 'pending' }, { scan: 'fail' }, { scan: 'absent' }] as const)(
    'starts no reviewer when the scan is still not passing (%j)',
    async (options) => {
      const fixture = world(options)
      expect((await fixture.run()).kind).toBe('refused')
      expect(fixture.dispatches).toEqual([])
    }
  )

  it('refuses a posted comment that lost its manifest version and stops the publication', async () => {
    const fixture = world({ tamper: (body) => body.replace(/^Manifest version:.*\n/m, '') })
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('manifest')
    expect(fixture.posts).toHaveLength(1)
  })
})

describe('a vibe review waits for the merge gate input', () => {
  it('refuses with the words of a task the gate could not read, and posts nothing', async () => {
    const message = "review-gate severity:infra — could not fetch Issue #7's body via `gh issue view`"
    const fixture = world({
      over: {
        readGate: async () => ({ ok: false, failure: { message, agentRecoveryPrompt: 'Retry.' } })
      }
    })
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(message)
    expect(fixture.dispatches).toEqual([])
    expect(fixture.posts).toEqual([])
  })

  it("posts a comment and reads it back with the code host's own requests", () => {
    const dir = mkdtempSync(join(tmpdir(), 'vibe-comment-requests-'))
    try {
      const log = join(dir, 'calls.log')
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/sh
echo "$*" >> '${log}'
case "$2" in
  */comments/9) echo '{"body":"b","user":{"login":"principal"}}' ;;
  *) echo '{"id":9}' ;;
esac
`,
        { mode: 0o755 }
      )
      const helpers = join(import.meta.dir, '../../../../../kernel/adapters/code-host/github/pull-request-comments.ts')
      writeFileSync(
        join(dir, 'post.ts'),
        `import { postPullRequestCommentById, readPullRequestCommentById } from ${JSON.stringify(helpers)}
process.stdout.write(JSON.stringify(readPullRequestCommentById(postPullRequestCommentById(5, 'b'))))\n`
      )
      const out = execFileSync('bun', [join(dir, 'post.ts')], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
      })
      expect(JSON.parse(out)).toEqual({ body: 'b', author: 'principal' })
      expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
        'api repos/{owner}/{repo}/issues/5/comments -f body=b',
        'api repos/{owner}/{repo}/issues/comments/9'
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a vibe review records the verdicts', () => {
  type Seat = 'approve' | 'changes_requested' | 'not_reviewed'
  const finding = (
    id: string,
    seat: 'code-reviewer' | 'security',
    severity: string,
    line: number,
    blocking: boolean,
    category: string
  ) => ({ id, seat, severity, place: `src/example.ts:${line}`, blocking, category })
  const record = (code: Seat, security: Seat, blockingCount: number, findings: ReturnType<typeof finding>[] = []) => ({
    seats: [
      { seat: 'code-reviewer', verdict: code },
      { seat: 'security', verdict: security }
    ],
    blockingCount,
    findings
  })

  it.each([
    ['both seats approving', {}, record('approve', 'approve', 0)],
    [
      'the code reviewer asking for changes with a blocking and a non-blocking finding',
      {
        findings: {
          'code-reviewer': [
            { severity: 'BLOCKER', category: 'correctness' },
            { severity: 'MINOR', category: 'prose' }
          ]
        }
      },
      record('changes_requested', 'approve', 1, [
        finding('F1', 'code-reviewer', 'BLOCKER', 20, true, 'correctness'),
        finding('F2', 'code-reviewer', 'MINOR', 21, false, 'prose')
      ])
    ],
    [
      'the security reviewer failing it',
      { findings: { security: [{ severity: 'HIGH', category: 'injection' }] } },
      record('approve', 'changes_requested', 1, [finding('F1', 'security', 'HIGH', 20, true, 'injection')])
    ],
    ['one reviewer escalating', { escalates: 'code-reviewer' }, record('changes_requested', 'approve', 0)],
    ['one reviewer giving no review', { failed: true }, record('approve', 'not_reviewed', 0)],
    [
      'two seats with a finding of the same id told apart by seat',
      {
        findings: {
          'code-reviewer': [{ severity: 'BLOCKER', category: 'scope' }],
          security: [{ severity: 'HIGH', category: 'auth' }]
        }
      },
      record('changes_requested', 'changes_requested', 2, [
        finding('F1', 'code-reviewer', 'BLOCKER', 20, true, 'scope'),
        finding('F1', 'security', 'HIGH', 20, true, 'auth')
      ])
    ],
    ['a failure while posting', { postFails: true }, record('approve', 'approve', 0)]
  ] as const)('records the verdicts: %s', async (_name, options, expected) => {
    const fixture = world(options as Parameters<typeof world>[0])
    await fixture.run()
    expect(fixture.runLog.verdicts).toStrictEqual([expected])
    expect(fixture.events.indexOf('verdicts')).toBeLessThan(fixture.events.indexOf('run-ended'))
    expect(JSON.stringify(fixture.runLog.verdicts)).not.toContain('secret wording')
    expect(JSON.stringify(fixture.runLog.verdicts)).not.toContain('The change conforms')
  })
})

describe('a stopped vibe review records why it stopped', () => {
  it.each([
    ['a reviewer asked for changes', { finding: 'security' }, 'review_refused'],
    ['a reviewer gave no accepted review', { failed: true }, 'review_missing'],
    ['the secret scan did not pass', { scan: 'fail' }, 'secret_scan_not_passed'],
    ['the scan stopped passing during the review', { scanAfter: 'fail' }, 'secret_scan_not_passed'],
    ['a named source was unavailable', { sourceUnavailable: true }, 'source_unavailable'],
    ['the reviewed input changed meanwhile', { moved: true }, 'input_changed'],
    ['the person may not publish verdicts', { actor: 'drive-by' }, 'publisher_not_allowed'],
    ['the person lost the right during the review', { demoted: true }, 'publisher_not_allowed'],
    ['the signed-in person could not be read', { actorUnread: true }, 'review_failed'],
    ['a verdict could not be posted', { postFails: true }, 'verdict_not_posted'],
    [
      'a posted verdict did not read back',
      { tamper: (body: string) => body.replace(/^Manifest version:.*\n/m, '') },
      'verdict_not_posted'
    ],
    ['a failure outside the list', { checkoutFails: true }, 'review_failed'],
    [
      'a missing review beside a reviewer that asked for changes',
      { finding: 'code-reviewer', failed: true },
      'review_missing'
    ]
  ] as const)('records why it stopped: %s', async (_name, options, errorType) => {
    const fixture = world(options as Parameters<typeof world>[0])
    expect((await fixture.run()).kind).toBe('refused')
    expect(fixture.runLog.ended).toEqual({ outcome: 'stopped', errorType })
    expect(fixture.runLog.exited).toEqual({ kind: 'error', code: 1, errorType })
  })
})

describe('a vibe review with a refusing Log', () => {
  it.each([
    ['approved', {}],
    ['refused', { finding: 'code-reviewer' }]
  ] as const)('returns and posts the same with a refusing Log: %s', async (_name, options) => {
    const working = world(options)
    const refusing = world({ ...options, logRefuses: true })
    const expected = await working.run()
    expect(await refusing.run()).toEqual(expected)
    expect(refusing.posts).toEqual(working.posts)
    expect(refusing.runLog.verdicts).toEqual([])
  })
})

/**
 * A real repository: the default branch, a pull request commit both reviewers approved, a commit on the default
 * branch merged into the pull request, and one new commit on top.
 */
function changeRepository() {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-vibe-change-'))
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args
      ],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    ).trim()
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text)
  const commit = (message: string) => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  write('app.txt', 'one\ntwo\nthree\n')
  write('lib.txt', 'lib\n')
  const start = commit('start')
  git('checkout', '-q', '-b', 'task')
  write('app.txt', 'one\napproved line\ntwo\nthree\n')
  const approved = commit('approved work')
  git('checkout', '-q', 'main')
  write('lib.txt', 'lib\nline from the default branch\n')
  const mainTip = commit('default branch work')
  git('checkout', '-q', 'task')
  git('merge', '-q', '--no-edit', 'main')
  write('new.txt', 'new line\n')
  const head = commit('new work')
  return { dir, start, approved, mainTip, head }
}

describe('vibe review of the change since an approval', () => {
  const repo = changeRepository()
  afterAll(() => rmSync(repo.dir, { recursive: true, force: true }))
  const O1: Objective = { id: 'O1', text: 'Ship the change.' }
  const O2: Objective = { id: 'O2', text: 'Name the starting commit.' }
  const BRIEF_BEFORE = 'The frozen brief the approvals judged.'
  const BRIEF_NOW = 'The frozen brief after the update.'
  const frozen = [
    { author: 'principal', body: `${briefMarkerFor(1)}\nBrief hash: x\n${BRIEF_BEFORE}` },
    { author: 'principal', body: `${briefMarkerFor(2)}\nBrief hash: y\nSupersedes: earlier — update\n${BRIEF_NOW}` }
  ]
  const reader = (base: string) => gitChangeReader(base, { cwd: repo.dir })

  /** The approvals of the approved commit, posted by a first, whole review. */
  async function approvals(agent: 'claude' | 'codex'): Promise<ReviewGateComment[]> {
    const first = world({ agent, head: repo.approved, base: repo.start, brief: BRIEF_BEFORE, objectives: [O1] })
    const result = await first.run()
    expect(result.kind).toBe('posted')
    expect(result.message).toContain('Judged the whole pull request: no code-review and security-review verdict pair')
    return first.posts
  }

  const second = async (agent: 'claude' | 'codex', extra: Partial<NonNullable<Parameters<typeof world>[0]>> = {}) =>
    world({
      agent,
      head: repo.head,
      base: repo.mainTip,
      brief: BRIEF_NOW,
      objectives: [O1, O2],
      comments: await approvals(agent),
      issueComments: frozen,
      change: reader,
      ...extra
    })

  const changedLines = (diff: string) =>
    diff.split('\n').filter((line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---) own patch at /.test(line))

  it.each(['claude', 'codex'] as const)(
    'stages only the new line beside both approvals, judges the added outcome, and names the start (%s)',
    async (agent) => {
      const fixture = await second(agent)
      const approved = newestVerdictBodies(fixture.posts, ['principal'])
      const result = await fixture.run()
      expect(result.kind).toBe('posted')
      expect(result.message).toContain(`Judged only what is new since ${repo.approved}, the commit both approvals name`)
      expect(result.message).toContain('O2')

      const [staged] = fixture.checkouts
      const diff = staged?.changeDiff ?? ''
      const changed = changedLines(diff)
      expect(changed.some((line) => line.includes('new line'))).toBe(true)
      expect(changed.some((line) => line.includes('approved line'))).toBe(false)
      expect(diff).not.toContain('line from the default branch')
      expect(staged?.priorFindings).toContain(approved.reviewer as string)
      expect(staged?.priorFindings).toContain(approved.security as string)
      expect(staged?.priorFindings).toContain('Outcomes added after the approval, each judged in full: O2.')

      for (const role of ['code-reviewer', 'security']) {
        const prompt = fixture.prompts[role] ?? ''
        const paragraph = prompt.slice(prompt.indexOf('## This review judges the change since an approval'))
        expect(paragraph).toStartWith('## This review judges the change since an approval')
        expect(paragraph).toContain(repo.approved)
        expect(paragraph).toContain(`return a verdict for ${repo.head}`)
        expect(paragraph).toContain('O2')
        expect(lintReviewerPrompt(paragraph)).toEqual([])
      }

      // Both verdicts name the new commit and bind the current manifest; the gate passes on every comment posted.
      const posted = newestVerdictBodies(fixture.posts, ['principal'])
      expect(extractCodeReviewVerdict([posted.reviewer as string]).headSha).toBe(repo.head)
      expect(extractSecurityReviewVerdict([posted.security as string]).headSha).toBe(repo.head)
      const comment = fixture.posts.at(-1)?.body ?? ''
      expect(comment.startsWith(VIBE_CHANGE_COMMENT_MARKER)).toBe(true)
      expect(comment).toContain(`started from ${repo.approved}`)
      expect(fixture.posts.filter((c) => c.body.startsWith(VIBE_CHANGE_COMMENT_MARKER))).toHaveLength(1)
      expect(extractCodeReviewVerdict([comment]).danglingNote).toStartWith('no ')
      expect(extractSecurityReviewVerdict([comment]).danglingNote).toStartWith('no ')
      expect(
        checkReviewGate({ ...fixture.gate, comments: fixture.posts, labels: [], waiverLabelActor: null }).verdict
      ).toBe('pass')
    }
  )

  it.each(['claude', 'codex'] as const)('stages the whole pull request with --full (%s)', async (agent) => {
    const fixture = await second(agent, { full: true })
    const before = fixture.posts.length
    const result = await fixture.run()
    expect(result.kind).toBe('posted')
    expect(result.message).toContain('Judged the whole pull request: a whole review was asked for with --full.')
    expect(fixture.checkouts[0]?.changeDiff).toBeNull()
    for (const role of ['code-reviewer', 'security'])
      expect(fixture.prompts[role]).not.toContain('## This review judges the change')
    expect(fixture.posts).toHaveLength(before + 2)
    expect(fixture.posts.some((c) => c.body.startsWith(VIBE_CHANGE_COMMENT_MARKER))).toBe(false)
  })

  const wholeRows: [string, Partial<NonNullable<Parameters<typeof world>[0]>>, string][] = [
    [
      'a brief no Principal froze',
      { issueComments: [frozen[1] as ReviewGateComment] },
      'no configured Principal froze'
    ],
    ['an unreadable Issue', { issueComments: 'fails' }, "the Issue's frozen briefs could not be read"],
    ['a changed outcome', { objectives: [{ id: 'O1', text: 'Ship another change.' }, O2] }, 'word for word'],
    [
      'a head that does not descend',
      { change: (base: string): ChangeReader => ({ ...reader(base), isAncestor: () => false }) },
      'does not descend'
    ]
  ]
  it.each(wholeRows)('reads the whole pull request and prints why: %s', async (_name, extra, reason) => {
    const fixture = await second('codex', extra)
    const result = await fixture.run()
    expect(result.kind).toBe('posted')
    expect(result.message).toContain('Judged the whole pull request:')
    expect(result.message).toContain(reason)
    expect(fixture.checkouts[0]?.changeDiff).toBeNull()
    expect(fixture.posts.some((c) => c.body.startsWith(VIBE_CHANGE_COMMENT_MARKER))).toBe(false)
  })

  it('keeps both verdicts and warns when the comment naming the start cannot be posted', async () => {
    const fixture = await second('claude', { scopeCommentFails: true })
    const result = await fixture.run()
    expect(result.kind).toBe('posted')
    expect(result.message).toContain(
      `Warning: the comment naming the starting commit ${repo.approved} could not be posted`
    )
  })

  it('counts only the briefs a configured Principal froze', () => {
    const forged = { author: 'drive-by', body: `${briefMarkerFor(1)}\nBrief hash: z\nAnother brief.` }
    expect(frozenBriefHashes([...frozen, forged], ['principal'])).toEqual([
      briefHash(BRIEF_BEFORE),
      briefHash(BRIEF_NOW)
    ])
  })

  it('follows its pull request: hands over its run, pull request, Issue and workflow once, before the reviewers start', async () => {
    const fixture = world()
    expect((await fixture.run()).kind).toBe('posted')
    const runId = (fixture.followed[0] as { runId: string }).runId
    expect(fixture.followed).toEqual([
      { runId, repository: 'acme/widgets', pr: PR, workRef: `acme/widgets#${ISSUE}`, workflow: 'vibe' }
    ])
    expect(runId).toMatch(/^[0-9a-f-]{36}$/)
    expect(fixture.events.indexOf('run-started')).toBeLessThan(fixture.events.indexOf('follow'))
    expect(fixture.events.indexOf('follow')).toBeLessThan(fixture.events.findIndex((e) => e.startsWith('dispatch:')))
  })

  it('follows its pull request: a failing hand-over leaves the result of the review as it was', async () => {
    const plain = await world().run()
    const fixture = world({ followFails: true })
    expect(await fixture.run()).toEqual(plain)
    expect(fixture.followed).toHaveLength(1)
    expect(fixture.runLog.ended).toEqual({ outcome: 'ready' })
  })

  it('follows its pull request: with recording off nothing is handed over', async () => {
    const fixture = world({ recordingOff: true })
    expect((await fixture.run()).kind).toBe('posted')
    expect(fixture.followed).toEqual([])
  })
})

describe('a vibe review where the scan is registered', () => {
  it.each(['absent', 'pending', 'fail'] as const)(
    'refuses a clean claim that cites no result while the scan is %s',
    async (scan) => {
      const fixture = world({ scan, claim: 'uncited' })
      expect((await fixture.run()).kind).toBe('refused')
      expect(fixture.posts).toEqual([])
    }
  )
})

describe('a vibe review where no secret scan is registered', () => {
  const LINE = 'no secret scan is registered in this repository'

  it.each(['uncited', 'labelled', 'labelled-uncited'] as const)(
    'runs both reviewers without a wait and posts the pair (%s)',
    async (claim) => {
      const fixture = world({ unregistered: 'always', claim })
      expect((await fixture.run()).kind).toBe('posted')
      expect(fixture.dispatches).toHaveLength(2)
      expect(fixture.prompts.security).toContain(secretsRule('unregistered'))
      const security = fixture.posts[1]?.body ?? ''
      const line = security.split('\n').find((entry) => entry.startsWith('SECRETS:')) ?? ''
      expect(line).toContain(LINE)
      expect(line).not.toContain('passed')
      expect(line).not.toContain('has not run yet')
    }
  )

  it('still blocks on a security finding', async () => {
    const fixture = world({ unregistered: 'always', finding: 'security' })
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('HIGH src/example.ts:12')
    expect(fixture.posts).toEqual([])
  })

  it('posts nothing for a summary that does not open with the clean claim', async () => {
    const fixture = world({ unregistered: 'always', summary: 'I did not look.' })
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('The security summary opens: "I did not look."')
    expect(fixture.posts).toEqual([])
  })

  it.each(['first', 'later'] as const)(
    'refuses a registration that changes during the review (unregistered at the %s read)',
    async (unregistered) => {
      const fixture = world({ unregistered })
      const result = await fixture.run()
      expect(result.kind).toBe('refused')
      expect(result.message).toContain('changed during review')
      expect(fixture.runLog.ended).toEqual({ outcome: 'stopped', errorType: 'input_changed' })
      expect(fixture.posts).toEqual([])
    }
  )
})

describe('a vibe review with an absent scan on a conflicting pull request', () => {
  const conflicting = { scan: 'absent', merge: { mergeable: 'CONFLICTING' } } as const

  it('names the default branch, that no checks start, and the ship command alone', async () => {
    const fixture = world(conflicting)
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('conflicts with the default branch `trunk`')
    expect(result.message).toContain('starts no pull request checks')
    expect(result.message).toContain('bun apps/cli/src/index.ts vibe ship --agent')
    expect(result.message).not.toContain('bun apps/cli/src/index.ts vibe review')
    expect(result.message).not.toContain('has not started')
    expect(fixture.dispatches).toEqual([])
    expect(fixture.runLog.ended).toEqual({ outcome: 'stopped', errorType: 'secret_scan_not_passed' })
  })

  it('names no ship command for an Issue that is not a vibe Issue', async () => {
    const result = await world({ ...conflicting, plannedIssue: true }).run()
    expect(result.message).toContain('conflicts with the default branch `trunk`')
    expect(result.message).toContain('push the merge and run the review again')
    expect(result.message).not.toContain('vibe ship')
  })

  it.each([
    ['an unsettled answer', { mergeable: 'UNKNOWN' }],
    ['a conflict reported for another commit', { mergeable: 'CONFLICTING', head: BASE }],
    ['a read that throws', 'throws']
  ] as const)('%s refuses as before', async (_name, merge) => {
    const result = await world({ scan: 'absent', merge }).run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('is absent')
    expect(result.message).not.toContain('conflicts with')
  })

  it('still reviews a conflicting pull request whose scan passed', async () => {
    expect((await world({ merge: { mergeable: 'CONFLICTING' } }).run()).kind).toBe('posted')
  })
})
