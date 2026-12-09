import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunRecorder } from '@harness/kernel/log/run-recorder.js'
import { listRunIds, readRunRecords } from '@harness/kernel/telemetry/statistics/collect.js'
import { summarizeRun } from '@harness/kernel/telemetry/statistics/summary.js'
import { ATTRIBUTE_NAMES } from '@attalabs/vinaya-log-sdk'
import {
  briefHash,
  compareManifest,
  policyDigest
} from '@harness/workflow/tools/task-contract/review-input-manifest.js'
import { DEFAULT_REVIEW_POLICY } from '@harness/workflow/tools/task-contract/review-policy.js'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict
} from '@harness/workflow/tools/task-contract/verdict-extraction.js'
import type { ReviewGateComment, ReviewGateInput } from '@harness/workflow/tools/review-gate.js'
import { SECRET_SCAN_CHECK } from '../bin/review-post.js'
import { reviewerCandidateInputPaths } from '../standalone/dev-review-loop/reviewer-isolation.js'
import { reviewWorktreeArgs, runVibeReview, secretScanStatusFromJobLog } from './vibe-review.js'

const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const OBJECTIVES = 'c'.repeat(64)
const BRIEF = 'The frozen brief for this change.'
const PR = 21
const ISSUE = 34
type Deps = NonNullable<Parameters<typeof runVibeReview>[1]>

function world(
  options: {
    state?: string
    noBrief?: boolean
    moved?: boolean
    scan?: 'absent' | 'pending' | 'fail'
    scanAfter?: 'pending' | 'fail'
    foreignScan?: boolean
    finding?: 'code-reviewer' | 'security'
    failed?: boolean
    unfinished?: boolean
    rejected?: boolean
    recorder?: ReturnType<typeof createRunRecorder>
    tamper?: (body: string) => string
  } = {}
) {
  const posts: ReviewGateComment[] = []
  const readbacks: number[] = []
  const dispatches: { role: string; agent: string; workRef: string | undefined; flow: string | undefined }[] = []
  const gate: ReviewGateInput = {
    manifestVersion: 2,
    headSha: HEAD,
    baseSha: BASE,
    briefHash: briefHash(BRIEF),
    policy: DEFAULT_REVIEW_POLICY,
    objectivesVersion: OBJECTIVES,
    rulingOrdinal: 3,
    pauseBoundRuling: { rulingId: 'ruling', pauseId: 'pause', contentDigest: 'd'.repeat(64) },
    principalAllowlist: ['principal'],
    labels: [],
    waiverLabelActor: null,
    comments: posts
  }
  let reads = 0
  let scanReads = 0
  let sourceToolsClosed = 0
  const deps: Deps = {
    readPr: () => ({
      state: options.state ?? 'OPEN',
      body: `Closes #${ISSUE}`,
      headRefOid: options.moved && reads++ > 0 ? BASE : HEAD,
      headRefName: `task/issue-${ISSUE}`,
      baseRefName: 'main',
      isCrossRepository: false
    }),
    readBrief: (issue) => {
      expect(issue).toBe(ISSUE)
      if (options.noBrief) throw new Error('No frozen brief on the Issue.')
      return BRIEF
    },
    readGate: () => ({ ok: true, input: gate }),
    readActor: () => 'principal',
    readObjectives: () => ({
      version: OBJECTIVES,
      text: 'O1. Ship the change.',
      objectives: [{ id: 'O1', text: 'Ship the change.' }],
      edit: null
    }),
    readRulings: () => ['A Principal ruling.'],
    readCi: () => 'red',
    scanConfig: () => ({ kind: 'ran', output: 'Configuration scanner output' }),
    prepareSources: async ({ base, round }) => ({
      unavailable: [],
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
    logHandle: (...args) => options.recorder?.handle(...args),
    readScan: (pr, branch, head) => {
      expect([pr, branch, head]).toEqual([PR, `task/issue-${ISSUE}`, HEAD])
      const status = scanReads++ > 0 ? (options.scanAfter ?? options.scan) : options.scan
      if (status) return { status }
      return {
        status: 'pass',
        evidence: `${SECRET_SCAN_CHECK} passed on ${options.foreignScan ? BASE : HEAD} (Actions job ID 82)`
      }
    },
    checkout: ({ manifest, brief }) => {
      expect(brief).toBe(BRIEF)
      expect(manifest.headSha).toBe(HEAD)
      const staged = (dir: string) => ({ dir, paths: reviewerCandidateInputPaths(dir) })
      return {
        sourceStore: '/workspace/sources',
        changedPaths: () => ['.agents/example.md'],
        stager: {
          stage: () => staged('/workspace/candidate'),
          stageAttempt: (_round, role, attempt) => staged(`/workspace/${role}-${attempt}`)
        },
        close: () => {}
      }
    },
    dispatch: async (role, agent, prompt, opts) => {
      options.recorder
        ?.turn({
          seat: role,
          provider: agent,
          codingAgent: agent,
          runId: process.env.VINAYA_RUN_ID,
          workRef: String(ISSUE),
          round: 1
        })
        .returned()
      dispatches.push({ role, agent, flow: process.env.VINAYA_FLOW, workRef: process.env.VINAYA_WORK_REF })
      expect(opts.task).toBe(ISSUE)
      expect(opts.pr).toBe(PR)
      expect(opts.unattended).toBe(true)
      expect(opts.devToolsBridge?.command).toBe('fixture')
      expect(prompt).toContain('REQUIRED SOURCES')
      expect(prompt).toContain('README.md')
      expect(prompt).toContain('CI: red')
      expect(prompt.includes('Configuration scanner output')).toBe(role === 'security')
      expect(prompt).toContain(reviewerCandidateInputPaths(opts.cwd ?? '').brief)
      expect(prompt).toContain('Reviewer doctrine for the fixture.')
      if (role === 'security' && options.failed) throw new Error('Vendor dispatch failed.')
      const reviewResult = {
        role: role === 'security' ? 'security-reviewer' : role,
        schemaVersion: 1,
        status: 'completed',
        headSha: prompt.match(/headSha ([a-f0-9]+)/)?.[1],
        manifestDigest: prompt.match(/manifestDigest ([a-f0-9]+)/)?.[1],
        summary: role === 'security' ? `none found — ${SECRET_SCAN_CHECK} passed` : 'The change conforms.',
        findings:
          options.finding === role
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
            : [{ id: 'O1', status: 'MET', evidence: 'src/example.ts:12 returns the recorded result.' }]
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
    post: (_pr, body) => posts.push({ author: 'principal', body: options.tamper?.(body) ?? body }),
    readComment: (id) => {
      readbacks.push(id)
      const comment = posts[id - 1]
      if (!comment) throw new Error('Missing comment')
      return comment
    }
  }
  return {
    run: () => runVibeReview({ pr: PR, agent: 'codex' }, deps),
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

  it('records the review pair as a finished vibe run for the Issue', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-vibe-records-'))
    const folder = join(root, 'logs')
    const checkout = join(root, 'checkout')
    mkdirSync(checkout)
    const errors: unknown[] = []
    const recorder = createRunRecorder({
      runId: () => process.env.VINAYA_RUN_ID ?? 'fixture',
      workRef: () => process.env.VINAYA_WORK_REF,
      repository: () => 'example/fixture',
      place: (repository) => ({ folder, repository }),
      processIdentity: () => undefined,
      runIdentity: () => ({ flowId: process.env.VINAYA_FLOW }),
      sender: () => ({ request: () => {}, remember: () => {}, drain: async () => {} }),
      home: () => root,
      cwd: () => checkout,
      onError: (error) => {
        errors.push(error)
      }
    })
    try {
      const fixture = world({ recorder })
      expect((await fixture.run()).kind).toBe('posted')
      expect(fixture.sourceToolsClosed()).toBe(2)
      await recorder.drain()
      expect(errors).toEqual([])
      const repoFolder = join(folder, readdirSync(folder)[0] ?? '')
      const ids = await listRunIds(repoFolder)
      expect(ids).toHaveLength(1)
      const records = await readRunRecords({ folder: repoFolder }, ids[0] ?? '')
      const summary = summarizeRun(records)
      expect(summary?.finished).toBe(true)
      expect(summary?.workRef).toMatchObject({ value: String(ISSUE) })
      expect(summary?.seats).toHaveLength(2)
      expect(records.some((record) => record.resource[ATTRIBUTE_NAMES.flowId] === 'vibe')).toBe(true)
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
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
      { role: 'code-reviewer', agent: 'codex', flow: 'vibe', workRef: String(ISSUE) },
      { role: 'security', agent: 'codex', flow: 'vibe', workRef: String(ISSUE) }
    ])
    expect(process.env.VINAYA_FLOW).toBe(before)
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

  it('refuses a posted comment that lost its manifest version and stops the publication', async () => {
    const fixture = world({ tamper: (body) => body.replace(/^Manifest version:.*\n/m, '') })
    const result = await fixture.run()
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('manifest')
    expect(fixture.posts).toHaveLength(1)
  })
})
