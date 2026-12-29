import { execFileSync, spawnSync } from 'node:child_process'
import { programCommandLine } from '@harness/workflow/tools/programs.js'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from '@harness/workflow/tools/task-contract/review-policy'
import {
  extractCodeReviewVerdict,
  extractSecurityReviewVerdict
} from '@harness/workflow/tools/task-contract/verdict-extraction'
import { OBJECTIVES_SINCE_ISSUE } from '@harness/workflow/tools/task-contract/issue-validation'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  checkDocCorrectnessSearch,
  checkObjectiveIdCoverage,
  checkRenderedComment,
  deriveCodeReviewVerdict,
  deriveSecurityVerdict,
  type Finding,
  findingClass,
  findingsOutsideDelta,
  findPriorVerdictComment,
  invalidObjectiveEvidenceReason,
  isEscalationClass,
  missingPriorIds,
  noneFoundClaimCitesScanCheck,
  opensNoneFoundClaim,
  decideCleanSecretsClaim,
  readSecretScan,
  SECRET_SCAN_CHECK,
  secretScanRegistered,
  namesSecretScan,
  unregisteredSecretsLine,
  type ObjectiveResult,
  ObjectivesParseError,
  parseFindingsFile,
  FindingsParseError,
  parseObjectivesFile,
  parsePriorFindingIds,
  renderCodeReviewComment,
  renderEscalationComment,
  renderObjectivesBlock,
  renderSecurityComment,
  verifyPostedCodeReview,
  verifyPostedEscalation,
  verifyPostedSecurity
} from './review-post'
import { parseChangedLineRanges } from '@harness/kernel/connectors/git/changed-line-ranges'

/** The default branch's `vinaya.config.json` every `gh` stub here serves to the Principal read (`gh api repos/<owner>/<repo>/contents/vinaya.config.json`), base64-encoded as the contents API returns it. */
const PRINCIPALS_CONFIG_B64 = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')

const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..', 'apps', 'cli')
const INDEX = join(CLI_ROOT, 'src', 'index.ts')
const HEAD = 'a'.repeat(40)
const TOKENS = {
  taskId: 't',
  model: 'claude-sonnet-5',
  tokensIn: '-',
  tokensOut: '-',
  cost: '-',
  sessionId: 'sess-abc123'
}

type CliResult = { status: number; stdout: string; stderr: string }

/**
 * Runs `review post` the way a hand reviewer does: the judged manifest is
 * exported first (`--export-manifest`, nothing written to the forge) and the
 * snapshot file is passed to the post as `--manifest-file`. A call that already
 * carries `--manifest-file` or `--export-manifest`, names no `--pr`, or whose
 * export is refused (a broken forge, which the call's own assertions expect)
 * runs exactly as given.
 */
function runCli(args: string[], opts: { cwd: string; env?: Record<string, string | undefined> }): CliResult {
  const prIndex = args.indexOf('--pr')
  if (prIndex === -1 || args.includes('--manifest-file') || args.includes('--export-manifest')) {
    return runCliRaw(args, opts)
  }
  const exported = runCliRaw(['review', 'post', '--export-manifest', '--pr', String(args[prIndex + 1])], opts)
  const file = join(mkdtempSync(join(tmpdir(), 'judged-manifest-')), 'manifest.json')
  writeFileSync(file, exported.status === 0 ? exported.stdout : PLACEHOLDER_SNAPSHOT)
  return runCliRaw([...args, '--manifest-file', file], opts)
}

/** A well-formed snapshot for a call whose own forge reads are expected to fail: the post gets past the snapshot's shape check and meets the failure the call asserts. */
const PLACEHOLDER_SNAPSHOT = JSON.stringify({
  manifestVersion: 2,
  headSha: 'b'.repeat(40),
  baseSha: 'a'.repeat(40),
  briefHash: null,
  objectivesVersion: null,
  rulingOrdinal: 0,
  pauseBoundRuling: null,
  policyDigest: 'c'.repeat(64)
})

function runCliRaw(args: string[], opts: { cwd: string; env?: Record<string, string | undefined> }): CliResult {
  try {
    const stdout = execFileSync('bun', programCommandLine(args) ?? [INDEX, ...args], {
      cwd: opts.cwd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: opts.env ?? process.env
    })
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') }
  }
}

/**
 * The Objectives cutover now comes from `vinaya.config.json` (`gateCutovers`,
 * read by `review post` from the working tree — an absent key means no cutover,
 * O1). These end-to-end tests run in throwaway dirs with a `Closes #1` PR, and
 * rely on #1 being PRE-cutover (objectives grading skipped) so their unrelated
 * assertions aren't perturbed — so each writes this repo's own historical
 * cutover into its own working dir, restoring the pre-config behaviour.
 */
const GATE_CUTOVERS_CONFIG = JSON.stringify({ gateCutovers: { objectivesSinceIssue: 404 } })
function writeGateCutoversConfig(dir: string): void {
  writeFileSync(join(dir, 'vinaya.config.json'), GATE_CUTOVERS_CONFIG, 'utf8')
}

/**
 * A deliberately broken `gh`, placed ahead of the real one on `PATH` — the
 * same trick `pr-verify-evidence-cwd.test.ts` uses. Any refusal test that
 * claims "before any forge contact" runs against this: if the command ever
 * actually calls `gh`, the stub's stderr line proves it and the test fails
 * loudly rather than passing for the wrong reason.
 */
function brokenGhPath(): { dir: string; env: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-broken-'))
  const gh = join(dir, 'gh')
  writeFileSync(gh, '#!/bin/sh\necho "gh: unreachable (test stub)" >&2\nexit 1\n')
  chmodSync(gh, 0o755)
  return { dir, env: { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'acme/widget' } }
}

/**
 * A working `gh` stub that serves `pr view --json headRefName`, `pr view
 * --json headRefOid`, `pr view --json comments`, `api .../git/ref/heads/<branch>`
 * and `pr comment --body-file` against a small JSON state file in `stateDir`
 * — round-tripping a posted comment back into the next `--json comments`
 * fetch, the way the real forge does. Writing it as a Bun script (not
 * `/bin/sh`) is what makes the JSON read-modify-write tractable.
 *
 * `headRefName` resolves to a branch name no real repo under test ever
 * literally has (`stub-branch`), so `git ls-remote origin refs/heads/<name>`
 * always comes back empty and `resolveHeadSha` falls through to the
 * `git/ref/heads` API stub below, which answers with the same `headSha` the
 * caller passed — preserving every existing test's semantics (the value
 * that used to come straight from `headRefOid`) without asserting anything
 * about a real branch's true head. The stale-vs-true disagreement itself is
 * covered by its own dedicated test, below, against a real throwaway repo.
 */
function workingGhPath(
  stateDir: string,
  headSha: string,
  author: string,
  /** The default branch's configuration the stub serves; the Principal list alone registers no check. */
  defaultBranchConfig: string = PRINCIPALS_CONFIG_B64
): { dir: string; env: Record<string, string> } {
  // Seed empty only if the caller hasn't already seeded fixture comments —
  // `seedComments` may run before or after this, and must never be clobbered.
  try {
    readFileSync(join(stateDir, 'comments.json'), 'utf8')
  } catch {
    writeFileSync(join(stateDir, 'comments.json'), '[]')
  }
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-working-'))
  const gh = join(dir, 'gh')
  writeFileSync(
    gh,
    `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'api' && String(args[1]).endsWith('/contents/vinaya.config.json')) {
  process.stdout.write('${defaultBranchConfig}')
  process.exit(0)
}
const commentsPath = ${JSON.stringify(join(stateDir, 'comments.json'))}
function readComments() {
  try { return JSON.parse(readFileSync(commentsPath, 'utf8')) } catch { return [] }
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('baseRefName')) {
  process.stdout.write('main')
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}/git/ref/heads/main') {
  process.stdout.write(${JSON.stringify('a'.repeat(40))})
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('headRefName')) {
  process.stdout.write('stub-branch')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('headRefOid')) {
  process.stdout.write(${JSON.stringify(headSha)})
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}/git/ref/heads/stub-branch') {
  process.stdout.write(${JSON.stringify(headSha)})
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('body')) {
  process.stdout.write('Closes #1')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('comments')) {
  const list = readComments()
  process.stdout.write(JSON.stringify({ comments: list.map((c) => ({ body: c.body, author: { login: c.author } })) }))
  process.exit(0)
}
if (args[0] === 'api' && /^repos\\/\\{owner\\}\\/\\{repo\\}\\/issues\\/\\d+\\/comments/.test(args[1])) {
  process.stdout.write('[]')
  process.exit(0)
}
if (args[0] === 'issue' && args[1] === 'view' && args.includes('comments')) {
  // resolveBriefHashForPr (task 4, #478, O1) always reaches this call —
  // this PR's own "Closes #1" resolves to a real Issue number. No
  // principal-authored frozen-brief comment here is the legitimate
  // "nothing to bind against yet" case, not an error.
  process.stdout.write('{"comments":[]}')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'comment') {
  const bodyFile = args[args.indexOf('--body-file') + 1]
  const body = readFileSync(bodyFile, 'utf8')
  const list = readComments()
  list.push({ body, author: ${JSON.stringify(author)} })
  writeFileSync(commentsPath, JSON.stringify(list))
  process.stdout.write('https://github.com/atta-labs/vinaya/pull/1#issuecomment-1')
  process.exit(0)
}
process.stderr.write('gh stub: unhandled invocation: ' + args.join(' ') + '\\n')
process.exit(1)
`
  )
  chmodSync(gh, 0o755)
  return { dir, env: { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'acme/widget' } }
}

function seedComments(stateDir: string, comments: Array<{ body: string; author: string }>): void {
  writeFileSync(join(stateDir, 'comments.json'), JSON.stringify(comments))
}

/**
 * Same shape as `workingGhPath`, plus a caller-chosen PR body (`resolveObjectivesForPr`'s
 * `gh pr view --json body` read) and an optional Issue body (`gh issue view`,
 * only reached when `prBody` carries a `Closes #N` at/above `OBJECTIVES_SINCE_ISSUE`)
 * — for the objectives-resolution tests below, which need to control what
 * `resolveObjectivesForPr` sees.
 */
function workingGhPathWithObjectives(
  stateDir: string,
  headSha: string,
  author: string,
  prBody: string,
  issueBody?: string
): { dir: string; env: Record<string, string> } {
  try {
    readFileSync(join(stateDir, 'comments.json'), 'utf8')
  } catch {
    writeFileSync(join(stateDir, 'comments.json'), '[]')
  }
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-objectives-'))
  const gh = join(dir, 'gh')
  writeFileSync(
    gh,
    `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'api' && String(args[1]).endsWith('/contents/vinaya.config.json')) {
  process.stdout.write('${PRINCIPALS_CONFIG_B64}')
  process.exit(0)
}
const commentsPath = ${JSON.stringify(join(stateDir, 'comments.json'))}
function readComments() {
  try { return JSON.parse(readFileSync(commentsPath, 'utf8')) } catch { return [] }
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('baseRefName')) {
  process.stdout.write('main')
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}/git/ref/heads/main') {
  process.stdout.write(${JSON.stringify('a'.repeat(40))})
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('headRefName')) {
  process.stdout.write('stub-branch')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('headRefOid')) {
  process.stdout.write(${JSON.stringify(headSha)})
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}/git/ref/heads/stub-branch') {
  process.stdout.write(${JSON.stringify(headSha)})
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('body')) {
  process.stdout.write(${JSON.stringify(prBody)})
  process.exit(0)
}
if (args[0] === 'api' && /^repos\\/\\{owner\\}\\/\\{repo\\}\\/issues\\/\\d+\\/comments/.test(args[1])) {
  process.stdout.write('[]')
  process.exit(0)
}
if (args[0] === 'issue' && args[1] === 'view' && args.includes('comments')) {
  // \`resolveBriefHashForPr\` (task 4, #478, O1) — a DIFFERENT real call from
  // the \`--json body\` one below (\`resolveObjectivesForPr\`), which always
  // runs first and refuses before this is ever reached when \`issueBody\` is
  // undefined (the Issue-not-found case). When the Issue DOES resolve, no
  // principal-authored \`vinaya:brief:v<k>\` comment here is the legitimate
  // "nothing to bind against yet" case, not an error.
  process.stdout.write('{"comments":[]}')
  process.exit(0)
}
if (args[0] === 'issue' && args[1] === 'view') {
  ${issueBody === undefined ? "process.stderr.write('GraphQL: could not resolve to an Issue with the number of 1.')\n  process.exit(1)" : `process.stdout.write(${JSON.stringify(issueBody)})\n  process.exit(0)`}
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('comments')) {
  const list = readComments()
  process.stdout.write(JSON.stringify({ comments: list.map((c) => ({ body: c.body, author: { login: c.author } })) }))
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'comment') {
  const bodyFile = args[args.indexOf('--body-file') + 1]
  const body = readFileSync(bodyFile, 'utf8')
  const list = readComments()
  list.push({ body, author: ${JSON.stringify(author)} })
  writeFileSync(commentsPath, JSON.stringify(list))
  process.stdout.write('https://github.com/atta-labs/vinaya/pull/1#issuecomment-1')
  process.exit(0)
}
process.stderr.write('gh stub: unhandled invocation: ' + args.join(' ') + '\\n')
process.exit(1)
`
  )
  chmodSync(gh, 0o755)
  return { dir, env: { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'acme/widget' } }
}

describe('deriveCodeReviewVerdict — the command decides, not the caller', () => {
  it('no findings → APPROVE', () => {
    expect(deriveCodeReviewVerdict([], DEFAULT_REVIEW_POLICY)).toBe('APPROVE')
  })
  it('MAJOR only → APPROVE under the default (BLOCKER) policy', () => {
    expect(
      deriveCodeReviewVerdict([{ severity: 'MAJOR', location: 'a.ts:1', description: 'x' }], DEFAULT_REVIEW_POLICY)
    ).toBe('APPROVE')
  })
  it('one BLOCKER → REQUEST_CHANGES', () => {
    expect(
      deriveCodeReviewVerdict(
        [
          { severity: 'MINOR', location: 'a.ts:1', description: 'x' },
          { severity: 'BLOCKER', location: 'b.ts:2', description: 'y' }
        ],
        DEFAULT_REVIEW_POLICY
      )
    ).toBe('REQUEST_CHANGES')
  })

  const THIS_REPO_POLICY: ReviewPolicy = {
    codeReviewThreshold: 'MAJOR',
    securityThreshold: 'HIGH',
    maxRounds: 3,
    maxTaskMinutes: 180
  }

  it("a MAJOR → REQUEST_CHANGES under this repository's own MAJOR/HIGH policy (which severities block is repository policy, #506, O1)", () => {
    expect(
      deriveCodeReviewVerdict([{ severity: 'MAJOR', location: 'a.ts:1', description: 'x' }], THIS_REPO_POLICY)
    ).toBe('REQUEST_CHANGES')
  })
  it('a MINOR alone still → APPROVE under the MAJOR threshold — MINOR never blocks', () => {
    expect(
      deriveCodeReviewVerdict([{ severity: 'MINOR', location: 'a.ts:1', description: 'x' }], THIS_REPO_POLICY)
    ).toBe('APPROVE')
  })

  // O4: derivation reads `resolved` through the SAME `consequentialFindings`
  // filter the process package exports (no local `isResolved` any more), so it agrees
  // with the gate and publication about which findings count.
  it('a BLOCKER marked `resolved` → APPROVE — resolved keeps its severity but never drives the verdict', () => {
    expect(
      deriveCodeReviewVerdict(
        [{ severity: 'BLOCKER', location: 'b.ts:2', description: 'F1 correctness resolved: fixed' }],
        DEFAULT_REVIEW_POLICY
      )
    ).toBe('APPROVE')
  })
  for (const state of ['open', 'fix-claimed', 'reproduced'] as const) {
    it(`a BLOCKER marked \`${state}\` still → REQUEST_CHANGES`, () => {
      expect(
        deriveCodeReviewVerdict(
          [{ severity: 'BLOCKER', location: 'b.ts:2', description: `F1 correctness ${state}: still open` }],
          DEFAULT_REVIEW_POLICY
        )
      ).toBe('REQUEST_CHANGES')
    })
  }
  it('a BLOCKER with no state token still → REQUEST_CHANGES (fail-closed)', () => {
    expect(
      deriveCodeReviewVerdict(
        [{ severity: 'BLOCKER', location: 'b.ts:2', description: 'F1 correctness: unstated' }],
        DEFAULT_REVIEW_POLICY
      )
    ).toBe('REQUEST_CHANGES')
  })
})

describe('deriveSecurityVerdict — the command decides, not the caller', () => {
  it('no findings → PASS', () => {
    expect(deriveSecurityVerdict([], DEFAULT_REVIEW_POLICY)).toBe('PASS')
  })
  it('MEDIUM/LOW only → PASS', () => {
    expect(
      deriveSecurityVerdict(
        [
          { severity: 'MEDIUM', location: 'a.ts:1', description: 'x' },
          { severity: 'LOW', location: 'b.ts:1', description: 'y' }
        ],
        DEFAULT_REVIEW_POLICY
      )
    ).toBe('PASS')
  })
  it('a HIGH → FAIL', () => {
    expect(
      deriveSecurityVerdict([{ severity: 'HIGH', location: 'a.ts:1', description: 'x' }], DEFAULT_REVIEW_POLICY)
    ).toBe('FAIL')
  })
  it('a CRITICAL → FAIL', () => {
    expect(
      deriveSecurityVerdict([{ severity: 'CRITICAL', location: 'a.ts:1', description: 'x' }], DEFAULT_REVIEW_POLICY)
    ).toBe('FAIL')
  })
  // O4: the security shape reads `resolved` through the same shared filter.
  it('a CRITICAL marked `resolved` → PASS', () => {
    expect(
      deriveSecurityVerdict(
        [{ severity: 'CRITICAL', location: 'a.ts:1', description: 'F2 secret resolved: rotated' }],
        DEFAULT_REVIEW_POLICY
      )
    ).toBe('PASS')
  })
  it('a CRITICAL marked `reproduced` still → FAIL', () => {
    expect(
      deriveSecurityVerdict(
        [{ severity: 'CRITICAL', location: 'a.ts:1', description: 'F2 secret reproduced: still there' }],
        DEFAULT_REVIEW_POLICY
      )
    ).toBe('FAIL')
  })
})

describe('review post — end-to-end derivation refusals (brief Test Plan)', () => {
  let cwd: string
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-derive-'))
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  it('--escalate together with --verdict refuses before any forge contact', () => {
    const { dir, env } = brokenGhPath()
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--escalate',
          'strategy',
          '--summary',
          'x',
          '--verdict',
          'APPROVE',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('--escalate')
      expect(r.stderr).toContain('--verdict')
      expect(r.stderr).not.toContain('unreachable (test stub)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a BLOCKER finding with --verdict APPROVE refuses naming REQUEST_CHANGES, before any forge contact', () => {
    const { dir, env } = brokenGhPath()
    const findingsFile = join(cwd, 'findings.txt')
    writeFileSync(findingsFile, 'BLOCKER|src/foo.ts:1|off-by-one\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--verdict',
          'APPROVE',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('REQUEST_CHANGES')
      expect(r.stderr).not.toContain('unreachable (test stub)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a matching --verdict is accepted (no disagreement refusal) — proceeds to (and fails on) the forge call', () => {
    const { dir, env } = brokenGhPath()
    const findingsFile = join(cwd, 'findings.txt')
    writeFileSync(findingsFile, 'MAJOR|src/foo.ts:1|nit\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--verdict',
          'APPROVE',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      // No disagreement — reaches the forge call, which the broken stub fails.
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('unreachable (test stub)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('omitting --verdict entirely derives it silently', () => {
    const { dir, env } = brokenGhPath()
    const findingsFile = join(cwd, 'findings.txt')
    writeFileSync(findingsFile, 'BLOCKER|src/foo.ts:1|off-by-one\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      // No --verdict given at all: derives REQUEST_CHANGES and proceeds to the forge call.
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('unreachable (test stub)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('isEscalationClass', () => {
  it('accepts the three declared classes', () => {
    expect(isEscalationClass('authority')).toBe(true)
    expect(isEscalationClass('strategy')).toBe(true)
    expect(isEscalationClass('product')).toBe(true)
  })
  it('rejects anything else', () => {
    expect(isEscalationClass('urgent')).toBe(false)
    expect(isEscalationClass('')).toBe(false)
  })
})

describe('renderEscalationComment — never a line the gate reads as a verdict', () => {
  it('renders ESCALATE and Judged head, and carries no VERDICT substring anywhere', () => {
    const body = renderEscalationComment({
      ...TOKENS,
      headSha: HEAD,
      escalationClass: 'strategy',
      summary: 'the brief assumes approach A but the codebase went a different way',
      role: 'review',
      roleLabel: 'Reviewer',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null
    })
    expect(body).toContain('ESCALATE: strategy')
    expect(body).toContain(`Judged head: ${HEAD}`)
    expect(body).not.toContain('VERDICT')
  })

  it('self-verifies as no-verdict through both real gate extractors', () => {
    const body = renderEscalationComment({
      ...TOKENS,
      headSha: HEAD,
      escalationClass: 'product',
      summary: 'x',
      role: 'security',
      roleLabel: 'Security',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null
    })
    expect(extractCodeReviewVerdict([body]).danglingNote).not.toBeNull()
    expect(extractSecurityReviewVerdict([body]).danglingNote).not.toBeNull()
    expect(verifyPostedEscalation([{ body, author: 'daniboomerang' }], body).ok).toBe(true)
  })

  it('a real VERDICT comment present elsewhere does not make an unrelated escalation self-verify clean — verifyPostedEscalation matches by exact posted body', () => {
    const escalation = renderEscalationComment({
      ...TOKENS,
      headSha: HEAD,
      escalationClass: 'authority',
      summary: 'x',
      role: 'review',
      roleLabel: 'Reviewer',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null
    })
    const result = verifyPostedEscalation([{ body: 'VERDICT: APPROVE', author: 'daniboomerang' }], escalation)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('could not be found on re-fetch')
  })
})

describe('review post — escalation refusals (brief Part 2)', () => {
  let cwd: string
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-escalate-'))
    writeGateCutoversConfig(cwd)
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  it('refuses an unknown escalation class before any forge contact', () => {
    const { dir, env } = brokenGhPath()
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--escalate',
          'urgent',
          '--summary',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('authority')
      expect(r.stderr).toContain('strategy')
      expect(r.stderr).toContain('product')
      expect(r.stderr).not.toContain('unreachable (test stub)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses an escalation carrying a BLOCKER finding, before any forge contact', () => {
    const { dir, env } = brokenGhPath()
    const findingsFile = join(cwd, 'findings.txt')
    writeFileSync(findingsFile, 'BLOCKER|src/foo.ts:1|off-by-one\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--escalate',
          'strategy',
          '--summary',
          'x',
          '--findings-file',
          findingsFile,
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('BLOCKER')
      expect(r.stderr).not.toContain('unreachable (test stub)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses an escalation carrying a CRITICAL/HIGH finding for the security role', () => {
    const { dir, env } = brokenGhPath()
    const findingsFile = join(cwd, 'findings.txt')
    writeFileSync(findingsFile, 'HIGH|src/foo.ts:1|hardcoded key\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'security',
          '--pr',
          '1',
          '--escalate',
          'authority',
          '--summary',
          'x',
          '--findings-file',
          findingsFile,
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('CRITICAL/HIGH')
      expect(r.stderr).not.toContain('unreachable (test stub)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('posts and self-verifies a clean escalation end-to-end', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'gh-state-'))
    const { dir, env } = workingGhPath(stateDir, HEAD, 'daniboomerang')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--escalate',
          'strategy',
          '--summary',
          'the brief needs a Type 1 decision it does not specify',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).toBe(0)
      expect(r.stdout).toContain('ESCALATE: strategy')
      expect(r.stdout).toContain('Self-verification: clean')
      // The rendered, actually-posted comment — not just the pure-function
      // unit test above — never contains the substring the merge-verdict
      // workflow triggers on.
      expect(r.stdout).not.toContain('VERDICT')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})

describe('review post — verdict binds to the true branch head, not a stale headRefOid (Issue #402 O1)', () => {
  it('resolves the head via git ls-remote over gh pr view headRefOid, warning on disagreement', () => {
    const repo = mkdtempSync(join(tmpdir(), 'vinaya-review-post-truehead-'))
    const identityEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'x',
      GIT_AUTHOR_EMAIL: 'x@x.com',
      GIT_COMMITTER_NAME: 'x',
      GIT_COMMITTER_EMAIL: 'x@x.com'
    }
    execFileSync('git', ['init', '-q'], { cwd: repo })
    writeFileSync(join(repo, 'a.txt'), 'one\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-q', '-m', 'old'], { cwd: repo, env: identityEnv })
    const oldSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()

    // The push `gh pr view` hasn't caught up with yet.
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-q', '-m', 'new'], { cwd: repo, env: identityEnv })
    const newSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()

    execFileSync('git', ['remote', 'add', 'origin', repo], { cwd: repo })
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
    writeGateCutoversConfig(repo) // untracked — keeps #1 pre-cutover (O1), never perturbs the git delta

    const stateDir = mkdtempSync(join(tmpdir(), 'gh-state-truehead-'))
    writeFileSync(join(stateDir, 'comments.json'), '[]')
    const dir = mkdtempSync(join(tmpdir(), 'fake-gh-truehead-'))
    const gh = join(dir, 'gh')
    writeFileSync(
      gh,
      `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'api' && String(args[1]).endsWith('/contents/vinaya.config.json')) {
  process.stdout.write('${PRINCIPALS_CONFIG_B64}')
  process.exit(0)
}
const commentsPath = ${JSON.stringify(join(stateDir, 'comments.json'))}
function readComments() {
  try { return JSON.parse(readFileSync(commentsPath, 'utf8')) } catch { return [] }
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('baseRefName')) {
  process.stdout.write('main')
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}/git/ref/heads/main') {
  process.stdout.write(${JSON.stringify('a'.repeat(40))})
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('headRefName')) {
  process.stdout.write(${JSON.stringify(branch)})
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('headRefOid')) {
  process.stdout.write(${JSON.stringify(oldSha)})
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('body')) {
  process.stdout.write('Closes #1')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('comments')) {
  const list = readComments()
  process.stdout.write(JSON.stringify({ comments: list.map((c) => ({ body: c.body, author: { login: c.author } })) }))
  process.exit(0)
}
if (args[0] === 'api' && /^repos\\/\\{owner\\}\\/\\{repo\\}\\/issues\\/\\d+\\/comments/.test(args[1])) {
  process.stdout.write('[]')
  process.exit(0)
}
if (args[0] === 'issue' && args[1] === 'view' && args.includes('comments')) {
  // resolveBriefHashForPr (task 4, #478, O1) always reaches this call —
  // this PR's own "Closes #1" resolves to a real Issue number. No
  // principal-authored frozen-brief comment here is the legitimate
  // "nothing to bind against yet" case, not an error.
  process.stdout.write('{"comments":[]}')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'comment') {
  const bodyFile = args[args.indexOf('--body-file') + 1]
  const body = readFileSync(bodyFile, 'utf8')
  const list = readComments()
  list.push({ body, author: 'daniboomerang' })
  writeFileSync(commentsPath, JSON.stringify(list))
  process.stdout.write('https://github.com/atta-labs/vinaya/pull/1#issuecomment-1')
  process.exit(0)
}
process.stderr.write('gh stub: unhandled invocation: ' + args.join(' ') + '\\n')
process.exit(1)
`
    )
    chmodSync(gh, 0o755)
    const env = { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'acme/widget' }
    try {
      const exported = spawnSync(
        'bun',
        [...(programCommandLine(['review', 'post']) as string[]), '--export-manifest', '--pr', '1'],
        { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } }
      )
      expect(exported.status).toBe(0)
      const manifestFile = join(stateDir, 'judged-manifest.json')
      writeFileSync(manifestFile, exported.stdout)
      // `spawnSync`, not `runCli`: `runCli` discards stderr on a successful
      // (exit 0) run, and the headRefOid-disagreement warning below is
      // logged on the success path, not a failure path.
      const r = spawnSync(
        'bun',
        [
          ...(programCommandLine(['review', 'post']) as string[]),
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-',
          '--manifest-file',
          manifestFile
        ],
        { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } }
      )
      expect(r.status).toBe(0)
      expect(r.stdout).toContain(`Judged head: ${newSha}`)
      expect(r.stdout).not.toContain(oldSha)
      expect(r.stderr).toContain('disagrees with the true head')
      expect(r.stderr).toContain(oldSha)
      expect(r.stderr).toContain(newSha)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(repo, { recursive: true, force: true })
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})

describe('parsePriorFindingIds', () => {
  it('reads ids off rendered finding lines and the Judged head line', () => {
    const body = [
      'VERDICT: REQUEST CHANGES',
      '',
      `Judged head: ${HEAD}`,
      '',
      'FINDINGS (ordered by severity):',
      '1. [BLOCKER] a.ts:1 — F1 correctness: off-by-one',
      '2. [MINOR] b.ts:2 — F2 readability: nit'
    ].join('\n')
    expect(parsePriorFindingIds(body)).toEqual({ ids: ['F1', 'F2'], objectiveIds: [], judgedHead: HEAD })
  })

  it('de-duplicates a repeated id and returns null judgedHead when absent', () => {
    const body = '1. [MAJOR] a.ts:1 — F3 perf: slow\n2. [MAJOR] a.ts:2 — F3 perf resolved: fixed'
    expect(parsePriorFindingIds(body)).toEqual({ ids: ['F3'], objectiveIds: [], judgedHead: null })
  })

  it('finds no ids in an ordinary "None." findings section', () => {
    expect(parsePriorFindingIds('FINDINGS (ordered by severity):\nNone.').ids).toEqual([])
  })

  it('reads objective ids off a rendered OBJECTIVES: block too (#412, O1), de-duplicated', () => {
    const body = ['OBJECTIVES:', 'O1: MET — clean.', 'O2: NOT MET — missing test.', 'O1: MET — clean.'].join('\n')
    expect(parsePriorFindingIds(body).objectiveIds).toEqual(['O1', 'O2'])
  })
})

describe('missingPriorIds', () => {
  it('is empty when every prior id is carried forward with a state', () => {
    const findings: Finding[] = [
      { severity: 'MINOR', location: 'a.ts:1', description: 'F1 readability resolved: fixed' }
    ]
    expect(missingPriorIds(['F1'], findings)).toEqual([])
  })

  it('names an id present with no state token as still missing', () => {
    const findings: Finding[] = [
      { severity: 'MINOR', location: 'a.ts:1', description: 'F1 readability: still here, no state' }
    ]
    expect(missingPriorIds(['F1'], findings)).toEqual(['F1'])
  })

  it('names an id absent from the new findings file entirely', () => {
    expect(missingPriorIds(['F1', 'F2'], [])).toEqual(['F1', 'F2'])
  })
})

describe('parseChangedLineRanges — bounds are exactly the -U0 hunk headers', () => {
  it('parses a single-file, single-hunk diff', () => {
    const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -5,0 +6,3 @@', '+x', '+y', '+z'].join(
      '\n'
    )
    expect(parseChangedLineRanges(diff)).toEqual({ 'a.ts': [[6, 8]] })
  })

  it('a single-line hunk with no count defaults to a span of one', () => {
    const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1 +1 @@', '-x', '+y'].join('\n')
    expect(parseChangedLineRanges(diff)).toEqual({ 'a.ts': [[1, 1]] })
  })

  it('a pure-deletion hunk (zero new-side count) contributes no range', () => {
    const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -3,2 +2,0 @@', '-x', '-y'].join('\n')
    expect(parseChangedLineRanges(diff)).toEqual({})
  })

  it('tracks multiple files independently', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,0 +2,1 @@',
      '+x',
      'diff --git a/b.ts b/b.ts',
      '--- a/b.ts',
      '+++ b/b.ts',
      '@@ -10,0 +11,2 @@',
      '+y',
      '+z'
    ].join('\n')
    expect(parseChangedLineRanges(diff)).toEqual({ 'a.ts': [[2, 2]], 'b.ts': [[11, 12]] })
  })
})

describe('findingsOutsideDelta', () => {
  const ranges = { 'a.ts': [[10, 20] as [number, number]] }

  it('keeps a finding whose line falls inside a changed range', () => {
    const findings: Finding[] = [{ severity: 'MINOR', location: 'a.ts:15', description: 'x' }]
    expect(findingsOutsideDelta(findings, ranges)).toEqual([])
  })

  it('surfaces a finding whose line falls outside every changed range', () => {
    const findings: Finding[] = [{ severity: 'MINOR', location: 'a.ts:5', description: 'x' }]
    expect(findingsOutsideDelta(findings, ranges)).toEqual(findings)
  })

  it('surfaces a finding in a file with no entry in changedRanges at all', () => {
    const findings: Finding[] = [{ severity: 'MINOR', location: 'other.ts:5', description: 'x' }]
    expect(findingsOutsideDelta(findings, ranges)).toEqual(findings)
  })

  it('surfaces a finding whose location cannot be parsed', () => {
    const findings: Finding[] = [{ severity: 'MINOR', location: 'no-colon-here', description: 'x' }]
    expect(findingsOutsideDelta(findings, ranges)).toEqual(findings)
  })
})

describe('findPriorVerdictComment', () => {
  it('returns null when no comment carries a clear verdict — round one', () => {
    expect(findPriorVerdictComment(['just some prose'], extractCodeReviewVerdict)).toBeNull()
  })

  it('returns the most recent comment that parses clean, matching the extractors\' own "latest wins" rule', () => {
    const older = `VERDICT: REQUEST CHANGES\n\nJudged head: ${'b'.repeat(40)}`
    const newer = `VERDICT: APPROVE\n\nJudged head: ${HEAD}`
    expect(findPriorVerdictComment([older, newer], extractCodeReviewVerdict)).toBe(newer)
  })
})

describe('review post — round-two refusals (brief Part 3), end-to-end against a real throwaway git repo', () => {
  let repo: string
  let stateDir: string
  let judgedHead: string
  let resolvedHead: string

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'vinaya-review-post-round2-repo-'))
    const identityEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'x',
      GIT_AUTHOR_EMAIL: 'x@x.com',
      GIT_COMMITTER_NAME: 'x',
      GIT_COMMITTER_EMAIL: 'x@x.com'
    }
    execFileSync('git', ['init', '-q'], { cwd: repo })
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src', 'foo.ts'), 'line1\nline2\nline3\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo, env: identityEnv })
    judgedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()

    writeFileSync(join(repo, 'src', 'foo.ts'), 'line1\nline2\nline3\nline4\nline5\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-q', '-m', 'add lines 4-5'], { cwd: repo, env: identityEnv })
    resolvedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()

    // `computeChangedRanges` now does `git fetch origin <resolvedHead>` before
    // diffing — a self-referential `origin` (this same repo, by path) makes
    // that fetch a real, successful no-op: every commit it could ask for
    // already exists locally.
    execFileSync('git', ['remote', 'add', 'origin', repo], { cwd: repo })
    writeGateCutoversConfig(repo) // untracked — keeps #1 pre-cutover (O1), never perturbs the git delta

    stateDir = mkdtempSync(join(tmpdir(), 'gh-state-round2-'))
  })
  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
    rmSync(stateDir, { recursive: true, force: true })
  })

  function priorComment(findingLine: string): string {
    return [
      'VERDICT: REQUEST CHANGES',
      '',
      `Judged head: ${judgedHead}`,
      '',
      'BRIEF CONFORMANCE: x',
      'SPEC CONFORMANCE: x',
      '',
      'FINDINGS (ordered by severity):',
      findingLine,
      '',
      'SCOPE: x',
      'TESTS: x',
      'DOCS: x'
    ].join('\n')
  }

  it('refuses when the new findings file drops a prior id without a state', () => {
    seedComments(stateDir, [
      { body: priorComment('1. [MINOR] src/foo.ts:4 — F1 readability: nit'), author: 'daniboomerang' }
    ])
    const { dir, env } = workingGhPath(stateDir, resolvedHead, 'daniboomerang')
    const findingsFile = join(repo, 'findings.txt')
    // F1 is never mentioned at all in round two.
    writeFileSync(findingsFile, 'MINOR|src/foo.ts:5|a different nit\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd: repo, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('F1')
      expect(r.stderr).toContain('without a state')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a non-blocking finding whose file:line is outside the delta since the judged head', () => {
    seedComments(stateDir, [
      { body: priorComment('1. [MINOR] src/foo.ts:4 — F1 readability: nit'), author: 'daniboomerang' }
    ])
    const { dir, env } = workingGhPath(stateDir, resolvedHead, 'daniboomerang')
    const findingsFile = join(repo, 'findings.txt')
    // F1 carried forward with a state (satisfies the id-carry check), but a
    // NEW finding sits on line 1 — never touched since judgedHead.
    writeFileSync(
      findingsFile,
      ['MINOR|src/foo.ts:4|F1 readability resolved: fixed', 'MINOR|src/foo.ts:1|unrelated, unchanged line'].join('\n')
    )
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd: repo, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('src/foo.ts:1')
      expect(r.stderr).toContain('outside the diff')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a BLOCKER outside the delta is still accepted — round two never exempts a blocking severity', () => {
    seedComments(stateDir, [
      { body: priorComment('1. [MINOR] src/foo.ts:4 — F1 readability: nit'), author: 'daniboomerang' }
    ])
    const { dir, env } = workingGhPath(stateDir, resolvedHead, 'daniboomerang')
    const findingsFile = join(repo, 'findings.txt')
    writeFileSync(
      findingsFile,
      [
        'MINOR|src/foo.ts:4|F1 readability resolved: fixed',
        'BLOCKER|src/foo.ts:1|a real bug, on an untouched line'
      ].join('\n')
    )
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd: repo, env: { ...process.env, ...env } }
      )
      // Not refused by the outside-delta check — reaches the real post and
      // self-verifies clean against the working stub.
      expect(r.status).toBe(0)
      expect(r.stdout).toContain('VERDICT: REQUEST CHANGES')
      expect(r.stdout).toContain('Self-verification: clean')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prior F1-F3 restated with states at locations outside the delta are accepted — a carried-forward id is never new scope (round 6 ruling on #392, F1)', () => {
    seedComments(stateDir, [
      {
        body: priorComment(
          [
            '1. [MINOR] src/foo.ts:1 — F1 readability: nit',
            '2. [MINOR] src/foo.ts:2 — F2 readability: nit',
            '3. [MINOR] src/foo.ts:3 — F3 readability: nit'
          ].join('\n')
        ),
        author: 'daniboomerang'
      }
    ])
    const { dir, env } = workingGhPath(stateDir, resolvedHead, 'daniboomerang')
    const findingsFile = join(repo, 'findings.txt')
    // All three restated at their TRUE (untouched-since-judgedHead) locations,
    // each carrying a state — none of them is new scope, so the delta filter
    // must not see them at all.
    writeFileSync(
      findingsFile,
      [
        'MINOR|src/foo.ts:1|F1 readability resolved: fixed',
        'MINOR|src/foo.ts:2|F2 readability reproduced: still there',
        'MINOR|src/foo.ts:3|F3 readability open: not yet addressed'
      ].join('\n')
    )
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd: repo, env: { ...process.env, ...env } }
      )
      expect(r.status).toBe(0)
      expect(r.stdout).toContain('Self-verification: clean')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a NEW non-blocking finding outside the delta is still refused even when prior ids are correctly carried (round 6 ruling on #392, F1)', () => {
    seedComments(stateDir, [
      { body: priorComment('1. [MINOR] src/foo.ts:4 — F1 readability: nit'), author: 'daniboomerang' }
    ])
    const { dir, env } = workingGhPath(stateDir, resolvedHead, 'daniboomerang')
    const findingsFile = join(repo, 'findings.txt')
    // F1 carried forward with a state at a location outside the delta (fine —
    // it is the record). F4 is brand new, id-less, and also outside the
    // delta — the exemption is for carried ids only, not for every finding
    // once one carried id is present.
    writeFileSync(
      findingsFile,
      ['MINOR|src/foo.ts:4|F1 readability resolved: fixed', 'MINOR|src/foo.ts:2|a brand-new nit, on an old line'].join(
        '\n'
      )
    )
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd: repo, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('src/foo.ts:2')
      expect(r.stderr).toContain('outside the diff')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('no prior verdict comment on the PR — round one, no round-two checks at all', () => {
    seedComments(stateDir, [])
    const { dir, env } = workingGhPath(stateDir, resolvedHead, 'daniboomerang')
    const findingsFile = join(repo, 'findings.txt')
    writeFileSync(findingsFile, 'MINOR|src/foo.ts:1|first-round nit, on an old line\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--findings-file',
          findingsFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd: repo, env: { ...process.env, ...env } }
      )
      expect(r.status).toBe(0)
      expect(r.stdout).toContain('Self-verification: clean')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('self-verification refuses cross-role contamination', () => {
  const PRINCIPALS = ['daniboomerang']
  const asComment = (body: string, author: string | null = 'daniboomerang') => [{ body, author }]

  // All markers are read from a comment's first FIVE lines only (round-4
  // ruling, `#392`, widened to five by `#412`) — the contaminating line must sit inside that window to
  // actually exercise the check; a line past it would extract as no verdict
  // by construction, proving nothing about the cross-role check itself.
  it('a code-review post that also re-parses as a security VERDICT fails self-verification', () => {
    const body = `VERDICT: APPROVE\nVERDICT: PASS\nJudged head: ${HEAD}\n\nRuling ordinal: 0`
    const result = verifyPostedCodeReview(asComment(body), 'APPROVE', HEAD, PRINCIPALS, body, null, 0)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('cross-role contamination')
    expect(result.reason).toContain('security')
  })

  it('a security post that also re-parses as a code-review VERDICT fails self-verification', () => {
    const body = `VERDICT: PASS\nVERDICT: APPROVE\nJudged head: ${HEAD}\n\nRuling ordinal: 0`
    const result = verifyPostedSecurity(asComment(body), 'PASS', HEAD, PRINCIPALS, body, null, 0)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('cross-role contamination')
    expect(result.reason).toContain('code-review')
  })

  it('an ordinary clean code-review post does not trip the cross-role check', () => {
    const body = `VERDICT: APPROVE\n\nJudged head: ${HEAD}\n\nRuling ordinal: 0`
    expect(verifyPostedCodeReview(asComment(body), 'APPROVE', HEAD, PRINCIPALS, body, null, 0).ok).toBe(true)
  })

  it('an ordinary clean security post does not trip the cross-role check', () => {
    const body = `VERDICT: PASS\n\nJudged head: ${HEAD}\n\nRuling ordinal: 0`
    expect(verifyPostedSecurity(asComment(body), 'PASS', HEAD, PRINCIPALS, body, null, 0).ok).toBe(true)
  })

  it('a security PASS never cross-reads as a code-review LGTM even though both extractors could plausibly hit unrelated text', () => {
    // Sanity check on the disjoint value vocabularies (APPROVE/REQUEST_CHANGES/LGTM
    // vs PASS/FAIL) — an ordinary security post must never fail this check.
    const body = `VERDICT: PASS\n\nJudged head: ${HEAD}\n\nRuling ordinal: 0\n\nCONFIG SCAN: clean\nSECRETS: none found`
    expect(verifyPostedSecurity(asComment(body), 'PASS', HEAD, PRINCIPALS, body, null, 0).ok).toBe(true)
  })
})

describe('checkRenderedComment — the pre-post dry run (round-4 ruling: replaces the whole field-guard layer)', () => {
  it('a clean code-review APPROVE passes: intended extractor matches, the other returns none', () => {
    const body = renderCodeReviewComment({
      ...TOKENS,
      headSha: HEAD,
      verdict: 'APPROVE',
      briefConformance: 'x',
      specConformance: 'x',
      findings: [],
      scope: 'x',
      scopeEvidence: null,
      tests: 'x',
      docs: 'x',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null,
      objectiveResults: null
    })
    expect(checkRenderedComment(body, { kind: 'code-review', verdict: 'APPROVE' })).toEqual({ ok: true })
  })

  it('a clean security PASS passes: intended extractor matches, the other returns none', () => {
    const body = renderSecurityComment({
      ...TOKENS,
      headSha: HEAD,
      verdict: 'PASS',
      findings: [],
      configScan: 'clean',
      secrets: 'none found',
      secretsEvidence: '(scanner ran, 0 findings)',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null,
      objectiveResults: null
    })
    expect(checkRenderedComment(body, { kind: 'security', verdict: 'PASS' })).toEqual({ ok: true })
  })

  it('a clean escalation passes: both extractors return none', () => {
    const body = renderEscalationComment({
      ...TOKENS,
      headSha: HEAD,
      escalationClass: 'strategy',
      summary: 'x',
      role: 'review',
      roleLabel: 'Reviewer',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null
    })
    expect(checkRenderedComment(body, { kind: 'escalation' })).toEqual({ ok: true })
  })

  it('a real render whose --summary/--scope/findings happen to contain the word VERDICT is now SAFE — none of those fields ever OPEN a line inside the five-line read window', () => {
    // The exact content the round-2/round-3 field guards used to refuse
    // outright. Round 4 moved the fix to the extractor's read window
    // (`verdict-extraction.ts`, later widened from three to five lines by
    // dev-review-loop-v1 task 2), so this is no longer refused at all — and
    // the pre-post check here proves it still extracts cleanly.
    const body = renderCodeReviewComment({
      ...TOKENS,
      headSha: HEAD,
      verdict: 'APPROVE',
      briefConformance: 'VERDICT: not actually a marker, just prose that mentions it',
      specConformance: 'x',
      findings: [{ severity: 'MINOR', location: 'a.ts:1', description: 'a nit that says VERDICT in passing' }],
      scope: 'clean\nmulti-line is fine now too',
      scopeEvidence: null,
      tests: 'x',
      docs: 'x',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null,
      objectiveResults: null
    })
    expect(checkRenderedComment(body, { kind: 'code-review', verdict: 'APPROVE' })).toEqual({ ok: true })
  })

  it('refuses when the comment does not extract the intended value at all', () => {
    const result = checkRenderedComment('not a real verdict comment', { kind: 'code-review', verdict: 'APPROVE' })
    expect(result.ok).toBe(false)
  })

  it('refuses a manufactured cross-role contamination (a second VERDICT-shaped line inside the first five lines)', () => {
    const body = 'VERDICT: APPROVE\n\nVERDICT: PASS'
    const result = checkRenderedComment(body, { kind: 'code-review', verdict: 'APPROVE' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('cross-role contamination')
  })

  it('refuses a manufactured escalation that also carries a real VERDICT line inside the window', () => {
    const body = 'ESCALATE: strategy\n\nVERDICT: APPROVE'
    const result = checkRenderedComment(body, { kind: 'escalation' })
    expect(result.ok).toBe(false)
  })

  it("a REAL renderEscalationComment render whose free-text summary opens with a VERDICT-shaped line no longer collides at all (pre-cutover) — Ruling ordinal: renders unconditionally ahead of it, pushing summary past line 5 to line 7, outside the extractors' own window (review-validity-v1 task 3, #477, O1)", () => {
    const body = renderEscalationComment({
      ...TOKENS,
      headSha: HEAD,
      escalationClass: 'strategy',
      summary: 'VERDICT: APPROVE\n\nrest of the summary text',
      role: 'review',
      roleLabel: 'Reviewer',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null
    })
    // Brief hash:/Policy digest: (task 4, #478) and now Judged base: (`#555`,
    // O1) all render unconditionally ahead of the summary, pushing it from
    // line 7 to line 13 — still well outside every extractor's own read window.
    expect(body.split('\n')[12]).toBe('VERDICT: APPROVE')
    const result = checkRenderedComment(body, { kind: 'escalation' })
    expect(result.ok).toBe(true)
  })
})

describe('deriveCodeReviewVerdict / deriveSecurityVerdict — a resolved finding keeps its severity but never drives the verdict', () => {
  it('a BLOCKER marked resolved does not force REQUEST_CHANGES', () => {
    const findings: Finding[] = [
      { severity: 'BLOCKER', location: 'a.ts:1', description: 'F1 correctness resolved: fixed in this round' }
    ]
    expect(deriveCodeReviewVerdict(findings, DEFAULT_REVIEW_POLICY)).toBe('APPROVE')
  })

  it('a BLOCKER marked fix-claimed (not yet resolved) still forces REQUEST_CHANGES', () => {
    const findings: Finding[] = [
      {
        severity: 'BLOCKER',
        location: 'a.ts:1',
        description: 'F1 correctness fix-claimed: says it is fixed, not yet reproduced'
      }
    ]
    expect(deriveCodeReviewVerdict(findings, DEFAULT_REVIEW_POLICY)).toBe('REQUEST_CHANGES')
  })

  it('a BLOCKER with no state token (a brand-new finding) still forces REQUEST_CHANGES', () => {
    const findings: Finding[] = [{ severity: 'BLOCKER', location: 'a.ts:1', description: 'F1 correctness: off-by-one' }]
    expect(deriveCodeReviewVerdict(findings, DEFAULT_REVIEW_POLICY)).toBe('REQUEST_CHANGES')
  })

  it('a resolved BLOCKER alongside an open one still forces REQUEST_CHANGES — one open blocker is enough', () => {
    const findings: Finding[] = [
      { severity: 'BLOCKER', location: 'a.ts:1', description: 'F1 correctness resolved: fixed' },
      { severity: 'BLOCKER', location: 'b.ts:2', description: 'F2 correctness open: still broken' }
    ]
    expect(deriveCodeReviewVerdict(findings, DEFAULT_REVIEW_POLICY)).toBe('REQUEST_CHANGES')
  })

  it('a CRITICAL marked resolved does not force FAIL', () => {
    const findings: Finding[] = [
      { severity: 'CRITICAL', location: 'a.ts:1', description: 'F1 secrets resolved: rotated' }
    ]
    expect(deriveSecurityVerdict(findings, DEFAULT_REVIEW_POLICY)).toBe('PASS')
  })

  it('a HIGH marked resolved does not force FAIL', () => {
    const findings: Finding[] = [
      { severity: 'HIGH', location: 'a.ts:1', description: 'F1 injection resolved: sanitized' }
    ]
    expect(deriveSecurityVerdict(findings, DEFAULT_REVIEW_POLICY)).toBe('PASS')
  })

  it('a HIGH marked reproduced still forces FAIL', () => {
    const findings: Finding[] = [
      { severity: 'HIGH', location: 'a.ts:1', description: 'F1 injection reproduced: still exploitable' }
    ]
    expect(deriveSecurityVerdict(findings, DEFAULT_REVIEW_POLICY)).toBe('FAIL')
  })
})

describe('review post — --scope-evidence-file: a fence directly below the verdict block, safe now that extraction is windowed', () => {
  let cwd: string
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-scope-evidence-'))
    writeGateCutoversConfig(cwd)
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  it('renders the evidence file contents as a fence right after Judged head, and posts and self-verifies cleanly', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'gh-state-scope-evidence-'))
    const { dir, env } = workingGhPath(stateDir, HEAD, 'daniboomerang')
    const evidenceFile = join(cwd, 'scope-evidence.txt')
    writeFileSync(
      evidenceFile,
      ' 2 files changed, 10 insertions(+), 2 deletions(-)\nsrc/a.ts | 6 +++---\nsrc/b.ts | 6 +++---'
    )
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'clean, diff-stat quoted below',
          '--scope-evidence-file',
          evidenceFile,
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).toBe(0)
      expect(r.stdout).toContain('Self-verification: clean')
      // `loadTrustAnchorConfig`'s own default fetcher may print an unrelated
      // stdout warning line first (real behavior, unrelated to this test) —
      // locate the rendered comment's own lines by content, not by a fixed
      // index.
      const lines = r.stdout.split('\n')
      const verdictLine = lines.indexOf('VERDICT: APPROVE')
      expect(verdictLine).toBeGreaterThan(-1)
      expect(lines[verdictLine + 2]).toBe(`Judged head: ${HEAD}`)
      // Ruling ordinal:/Brief hash:/Policy digest: all render unconditionally,
      // ahead of the scope-evidence fence (task 3, `#477`, O1; task 4, `#478`, O1/O5).
      expect(lines[verdictLine + 4]).toBe('Ruling ordinal: 0')
      expect(lines[verdictLine + 6]).toBe('Brief hash: (none)')
      expect(lines[verdictLine + 8]).toMatch(/^Policy digest: [0-9a-f]{64}$/)
      // Judged base: renders last of the head lines (`#555`, O1), ahead of the
      // scope-evidence fence, which shifts down by two. The judged snapshot's
      // `Manifest version:` and `Pause-bound ruling:` lines follow it.
      expect(lines[verdictLine + 10]).toMatch(/^Judged base: /)
      expect(lines[verdictLine + 12]).toBe('Manifest version: 2')
      expect(lines[verdictLine + 14]).toBe('Pause-bound ruling: (none)')
      expect(lines[verdictLine + 16]).toBe('```')
      expect(lines[verdictLine + 17]).toContain('2 files changed')
      // The fence closes before BRIEF CONFORMANCE — evidence sits directly
      // below the verdict block, not mixed into the free-text fields.
      const fenceClose = lines.indexOf('```', verdictLine + 17)
      expect(lines[fenceClose + 2]).toBe('BRIEF CONFORMANCE: x')
      // No Objectives version: line either — this PR is `Closes #1`, well
      // below `OBJECTIVES_SINCE_ISSUE`, so `resolveObjectivesForPr` returns
      // `{ kind: 'skip' }` and nothing objectives-shaped renders at all.
      expect(r.stdout).not.toContain('Objectives version:')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})

// ---- objectives (`#412`, O1/O2) ---------------------------------------------

describe('parseObjectivesFile', () => {
  it('parses MET/NOT MET lines, evidence as the rest of the line after the second `|`', () => {
    const parsed = parseObjectivesFile('O1|MET|does the thing\nO2|NOT MET|missing a | pipe in the evidence too')
    expect(parsed).toEqual([
      { id: 'O1', status: 'MET', evidence: 'does the thing' },
      { id: 'O2', status: 'NOT MET', evidence: 'missing a | pipe in the evidence too' }
    ])
  })

  it('skips blank lines', () => {
    expect(parseObjectivesFile('\nO1|MET|x\n\n').length).toBe(1)
  })

  it('throws on a line with fewer than 2 `|` delimiters', () => {
    expect(() => parseObjectivesFile('O1 MET x')).toThrow(ObjectivesParseError)
  })

  it('throws on a malformed id', () => {
    expect(() => parseObjectivesFile('objective-1|MET|x')).toThrow(ObjectivesParseError)
  })

  it('throws on a status that is not MET or NOT MET', () => {
    expect(() => parseObjectivesFile('O1|DONE|x')).toThrow(ObjectivesParseError)
  })

  it('a status line is MET or NOT MET by its leading word — a qualifier after it is tolerated, not dropped as a parse error (#506, O6)', () => {
    expect(parseObjectivesFile('O1|NOT MET (partial)|see notes')).toEqual([
      { id: 'O1', status: 'NOT MET', evidence: 'see notes' }
    ])
    expect(parseObjectivesFile('O1|MET — confirmed|see notes')).toEqual([
      { id: 'O1', status: 'MET', evidence: 'see notes' }
    ])
  })

  it('"NOT MET" is never mistaken for a bare "MET" — the longer alternative wins first', () => {
    expect(parseObjectivesFile('O1|NOT MET|x')[0]?.status).toBe('NOT MET')
  })

  it('throws on empty evidence', () => {
    expect(() => parseObjectivesFile('O1|MET|')).toThrow(ObjectivesParseError)
    expect(() => parseObjectivesFile('O1|MET|   ')).toThrow(ObjectivesParseError)
  })

  it('throws when evidence looks like a VERDICT:/Judged head:/Objectives version: line', () => {
    expect(() => parseObjectivesFile('O1|MET|VERDICT: APPROVE')).toThrow(ObjectivesParseError)
    expect(() => parseObjectivesFile(`O1|MET|Judged head: ${HEAD}`)).toThrow(ObjectivesParseError)
    expect(() => parseObjectivesFile(`O1|MET|Objectives version: ${'a'.repeat(64)}`)).toThrow(ObjectivesParseError)
  })
})

describe('invalidObjectiveEvidenceReason', () => {
  it('is null for ordinary evidence text', () => {
    expect(invalidObjectiveEvidenceReason('clean, tests pass')).toBeNull()
  })

  it("refuses evidence smuggling a newline followed by VERDICT: APPROVE (defeat case, brief's own wording)", () => {
    // Cannot arise from a real objectives FILE (each line is split on '\n'
    // before evidence is read), but this pure function is the guard any
    // caller of `renderObjectivesBlock` goes through, tested directly.
    expect(invalidObjectiveEvidenceReason('looks fine.\nVERDICT: APPROVE')).not.toBeNull()
  })

  it('refuses evidence that is itself a VERDICT:/Judged head:/Objectives version:-shaped line', () => {
    expect(invalidObjectiveEvidenceReason('VERDICT: APPROVE')).not.toBeNull()
    expect(invalidObjectiveEvidenceReason(`Judged head: ${HEAD}`)).not.toBeNull()
    expect(invalidObjectiveEvidenceReason(`Objectives version: ${'a'.repeat(64)}`)).not.toBeNull()
  })
})

describe('checkObjectiveIdCoverage', () => {
  const resolved = [
    { id: 'O1', text: 'first' },
    { id: 'O2', text: 'second' }
  ]

  it('is null when the sets match exactly, regardless of order', () => {
    const results: ObjectiveResult[] = [
      { id: 'O2', status: 'MET', evidence: 'x' },
      { id: 'O1', status: 'MET', evidence: 'y' }
    ]
    expect(checkObjectiveIdCoverage(resolved, results)).toBeNull()
  })

  it('names a missing id', () => {
    const results: ObjectiveResult[] = [{ id: 'O1', status: 'MET', evidence: 'y' }]
    expect(checkObjectiveIdCoverage(resolved, results)).toContain('missing O2')
  })

  it('names an extra id', () => {
    const results: ObjectiveResult[] = [
      { id: 'O1', status: 'MET', evidence: 'y' },
      { id: 'O2', status: 'MET', evidence: 'y' },
      { id: 'O3', status: 'MET', evidence: 'y' }
    ]
    expect(checkObjectiveIdCoverage(resolved, results)).toContain('extra O3')
  })

  it('names both missing and extra together', () => {
    const results: ObjectiveResult[] = [{ id: 'O3', status: 'MET', evidence: 'y' }]
    const problem = checkObjectiveIdCoverage(resolved, results)
    expect(problem).toContain('missing O1, O2')
    expect(problem).toContain('extra O3')
  })
})

describe('renderObjectivesBlock', () => {
  it('renders one O<n>: MET | NOT MET — <evidence> line per result, in canonical O1, O2, … order regardless of input order', () => {
    const block = renderObjectivesBlock([
      { id: 'O2', status: 'NOT MET', evidence: 'missing a test' },
      { id: 'O1', status: 'MET', evidence: 'clean' }
    ])
    expect(block).toBe('OBJECTIVES:\nO1: MET — clean\nO2: NOT MET — missing a test')
  })
})

describe('renderCodeReviewComment/renderSecurityComment/renderEscalationComment — objectives version and block (#412, O1/O2)', () => {
  const OBJ_VERSION = 'a'.repeat(64)
  const RESULTS: ObjectiveResult[] = [{ id: 'O1', status: 'MET', evidence: 'clean' }]

  it('code-review: Objectives version: renders as line 5, blank line 6, and the block after SPEC CONFORMANCE:', () => {
    const body = renderCodeReviewComment({
      ...TOKENS,
      headSha: HEAD,
      verdict: 'APPROVE',
      briefConformance: 'x',
      specConformance: 'x',
      findings: [],
      scope: 'x',
      scopeEvidence: null,
      tests: 'x',
      docs: 'x',
      objectivesVersion: OBJ_VERSION,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null,
      objectiveResults: RESULTS
    })
    const lines = body.split('\n')
    expect(lines[4]).toBe(`Objectives version: ${OBJ_VERSION}`)
    expect(lines[5]).toBe('')
    const specIdx = lines.indexOf('SPEC CONFORMANCE: x')
    expect(lines[specIdx + 1]).toBe('')
    expect(lines[specIdx + 2]).toBe('OBJECTIVES:')
    expect(lines[specIdx + 3]).toBe('O1: MET — clean')
  })

  it('code-review: renders no Objectives version:/OBJECTIVES: when objectivesVersion/objectiveResults are null (pre-cutover) — Ruling ordinal: still renders unconditionally (review-validity-v1 task 3, #477, O1)', () => {
    const body = renderCodeReviewComment({
      ...TOKENS,
      headSha: HEAD,
      verdict: 'APPROVE',
      briefConformance: 'x',
      specConformance: 'x',
      findings: [],
      scope: 'x',
      scopeEvidence: null,
      tests: 'x',
      docs: 'x',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null,
      objectiveResults: null
    })
    expect(body).not.toContain('Objectives version:')
    expect(body).not.toContain('OBJECTIVES:')
    expect(body.split('\n')[4]).toBe('Ruling ordinal: 0')
    expect(body.split('\n')[6]).toBe('Brief hash: (none)')
    // Judged base: renders last of the head lines (`#555`, O1), pushing BRIEF
    // CONFORMANCE: down by two.
    expect(body.split('\n')[10]).toBe('Judged base: (none)')
    expect(body.split('\n')[12]).toBe('BRIEF CONFORMANCE: x')
  })

  it('security: Objectives version: renders as line 5, and the block before CONFIG SCAN:', () => {
    const body = renderSecurityComment({
      ...TOKENS,
      headSha: HEAD,
      verdict: 'PASS',
      findings: [],
      configScan: 'clean',
      secrets: 'none found',
      secretsEvidence: null,
      objectivesVersion: OBJ_VERSION,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null,
      objectiveResults: RESULTS
    })
    const lines = body.split('\n')
    expect(lines[4]).toBe(`Objectives version: ${OBJ_VERSION}`)
    const objectivesIdx = lines.indexOf('OBJECTIVES:')
    const scanIdx = lines.indexOf('CONFIG SCAN: clean')
    expect(objectivesIdx).toBeGreaterThan(-1)
    expect(lines[objectivesIdx + 1]).toBe('O1: MET — clean')
    expect(objectivesIdx).toBeLessThan(scanIdx)
  })

  it('escalation: carries the version line but no OBJECTIVES: block', () => {
    const body = renderEscalationComment({
      ...TOKENS,
      headSha: HEAD,
      escalationClass: 'strategy',
      summary: 'x',
      role: 'review',
      roleLabel: 'Reviewer',
      objectivesVersion: OBJ_VERSION,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null
    })
    const lines = body.split('\n')
    expect(lines[4]).toBe(`Objectives version: ${OBJ_VERSION}`)
    expect(body).not.toContain('OBJECTIVES:')
  })

  it('escalation: renders no version line when objectivesVersion is null', () => {
    const body = renderEscalationComment({
      ...TOKENS,
      headSha: HEAD,
      escalationClass: 'strategy',
      summary: 'x',
      role: 'review',
      roleLabel: 'Reviewer',
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null,
      policyDigest: 'p'.repeat(64),
      baseSha: null
    })
    expect(body).not.toContain('Objectives version:')
  })
})

describe('verifyPostedCodeReview/verifyPostedSecurity — objectives version binding (#412, O2)', () => {
  const OBJ_VERSION = 'a'.repeat(64)
  const OTHER_VERSION = 'b'.repeat(64)

  it('fails self-verification when the re-extracted objectives version does not match the rendered one', () => {
    const body = `VERDICT: APPROVE\n\nJudged head: ${HEAD}\n\nObjectives version: ${OTHER_VERSION}\n\nRuling ordinal: 0`
    const result = verifyPostedCodeReview(
      [{ body, author: 'daniboomerang' }],
      'APPROVE',
      HEAD,
      ['daniboomerang'],
      body,
      OBJ_VERSION,
      0
    )
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('objectives version')
  })

  it('passes when the re-extracted objectives version matches', () => {
    const body = `VERDICT: PASS\n\nJudged head: ${HEAD}\n\nObjectives version: ${OBJ_VERSION}\n\nRuling ordinal: 0`
    const result = verifyPostedSecurity(
      [{ body, author: 'daniboomerang' }],
      'PASS',
      HEAD,
      ['daniboomerang'],
      body,
      OBJ_VERSION,
      0
    )
    expect(result.ok).toBe(true)
  })
})

describe('verifyPostedCodeReview/verifyPostedSecurity — the post is checked against the full current manifest (#1853)', () => {
  const BASE = 'a'.repeat(40)
  const DIGEST = 'c'.repeat(64)
  const CURRENT = {
    manifestVersion: 2 as const,
    headSha: HEAD,
    baseSha: BASE,
    briefHash: null,
    objectivesVersion: null,
    rulingOrdinal: 0,
    pauseBoundRuling: null,
    policyDigest: DIGEST
  }
  const bodyOf = (value: string, lines: Partial<Record<string, string>> = {}): string =>
    [
      `VERDICT: ${value}`,
      '',
      `Judged head: ${lines.head ?? HEAD}`,
      '',
      'Ruling ordinal: 0',
      '',
      'Brief hash: (none)',
      '',
      `Policy digest: ${lines.policy ?? DIGEST}`,
      '',
      `Judged base: ${BASE}`,
      '',
      `Manifest version: ${lines.version ?? '2'}`,
      '',
      `Pause-bound ruling: ${lines.pause ?? '(none)'}`
    ].join('\n')
  const comments = (body: string) => [{ body, author: 'daniboomerang' }]

  for (const [role, verify, value] of [
    ['code-reviewer', verifyPostedCodeReview, 'APPROVE'],
    ['security', verifyPostedSecurity, 'PASS']
  ] as const) {
    it(`${role}: a post that echoes every current binding verifies clean`, () => {
      const body = bodyOf(value)
      const result = verify(comments(body), value as never, HEAD, ['daniboomerang'], body, null, 0, CURRENT)
      expect(result.ok).toBe(true)
    })

    it(`${role}: a policy digest that is not the current one fails the post-write check`, () => {
      const body = bodyOf(value, { policy: 'd'.repeat(64) })
      const result = verify(comments(body), value as never, HEAD, ['daniboomerang'], body, null, 0, CURRENT)
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('policyDigest')
    })

    it(`${role}: a pause-bound ruling the current manifest does not carry fails the post-write check`, () => {
      const body = bodyOf(value, { pause: `pr:1:ruling:1|p1|${'e'.repeat(64)}` })
      const result = verify(comments(body), value as never, HEAD, ['daniboomerang'], body, null, 0, CURRENT)
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('pauseBoundRuling')
    })

    it(`${role}: a missing manifest version line fails the post-write check`, () => {
      const body = bodyOf(value).replace('Manifest version: 2\n\n', '')
      const result = verify(comments(body), value as never, HEAD, ['daniboomerang'], body, null, 0, CURRENT)
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('manifestVersion')
    })
  }
})

describe('review post — objectives resolution and refusals end-to-end (#412, O1)', () => {
  const ISSUE_NUMBER = OBJECTIVES_SINCE_ISSUE
  const ISSUE_BODY = '## Objectives\n\nO1. Does the thing observably.\n'
  let stateDir: string

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'gh-state-objectives-'))
  })
  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true })
  })

  const baseArgs = (extra: string[]): string[] => [
    'review',
    'post',
    '--role',
    'code-reviewer',
    '--pr',
    '1',
    '--brief-conformance',
    'x',
    '--spec-conformance',
    'x',
    '--scope',
    'x',
    '--tests',
    'x',
    '--docs',
    'x',
    '--task-id',
    't',
    '--model',
    'm',
    '--tokens-in',
    '-',
    '--tokens-out',
    '-',
    '--cost',
    '-',
    ...extra
  ]

  it('posts a clean verdict carrying the OBJECTIVES: block and Objectives version: line when the Issue resolves', () => {
    const { dir, env } = workingGhPathWithObjectives(
      stateDir,
      HEAD,
      'daniboomerang',
      `Closes #${ISSUE_NUMBER}`,
      ISSUE_BODY
    )
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    const objectivesFile = join(cwd, 'objectives.txt')
    writeFileSync(objectivesFile, 'O1|MET|confirmed by direct execution\n')
    try {
      const r = runCli(baseArgs(['--objectives-file', objectivesFile]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).toBe(0)
      expect(r.stdout).toContain('Objectives version:')
      expect(r.stdout).toContain('OBJECTIVES:')
      expect(r.stdout).toContain('O1: MET — confirmed by direct execution')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('refuses an APPROVE together with a NOT MET objective', () => {
    const { dir, env } = workingGhPathWithObjectives(
      stateDir,
      HEAD,
      'daniboomerang',
      `Closes #${ISSUE_NUMBER}`,
      ISSUE_BODY
    )
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    const objectivesFile = join(cwd, 'objectives.txt')
    writeFileSync(objectivesFile, 'O1|NOT MET|not actually confirmed\n')
    try {
      const r = runCli(baseArgs(['--objectives-file', objectivesFile]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('NOT MET')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('refuses when --objectives-file does not cover the resolved objectives list exactly', () => {
    const { dir, env } = workingGhPathWithObjectives(
      stateDir,
      HEAD,
      'daniboomerang',
      `Closes #${ISSUE_NUMBER}`,
      ISSUE_BODY
    )
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    const objectivesFile = join(cwd, 'objectives.txt')
    writeFileSync(objectivesFile, 'O2|MET|not on the real list\n')
    try {
      const r = runCli(baseArgs(['--objectives-file', objectivesFile]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('missing O1')
      expect(r.stderr).toContain('extra O2')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('refuses when this PR has objectives to judge but no --objectives-file was given', () => {
    const { dir, env } = workingGhPathWithObjectives(
      stateDir,
      HEAD,
      'daniboomerang',
      `Closes #${ISSUE_NUMBER}`,
      ISSUE_BODY
    )
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    try {
      const r = runCli(baseArgs([]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('no `--objectives-file` was given')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('refuses --objectives-file on a pre-cutover PR — nothing to judge it against', () => {
    const { dir, env } = workingGhPath(stateDir, HEAD, 'daniboomerang') // Closes #1, pre-cutover
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    const objectivesFile = join(cwd, 'objectives.txt')
    writeFileSync(objectivesFile, 'O1|MET|x\n')
    try {
      const r = runCli(baseArgs(['--objectives-file', objectivesFile]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('no objectives to judge against')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('renders a verdict with no objectives block, no refusal, when the PR closes no Issue and has no ## Objectives section at all (task-run-v1, O1)', () => {
    const { dir, env } = workingGhPathWithObjectives(stateDir, HEAD, 'daniboomerang', 'no Closes, no Objectives here.')
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    try {
      const r = runCli(baseArgs([]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).toBe(0)
      expect(r.stdout).not.toContain('Objectives version:')
      expect(r.stdout).not.toContain('OBJECTIVES:')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('still refuses `--objectives-file` on a PR that closes no Issue and has no ## Objectives section — nothing to judge it against', () => {
    const { dir, env } = workingGhPathWithObjectives(stateDir, HEAD, 'daniboomerang', 'no Closes, no Objectives here.')
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    const objectivesFile = join(cwd, 'objectives.txt')
    writeFileSync(objectivesFile, 'O1|MET|x\n')
    try {
      const r = runCli(baseArgs(['--objectives-file', objectivesFile]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('no objectives to judge against')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('an Issue that does not resolve at/above the cutover also refuses — "no objectives to judge against", not a silent skip', () => {
    const { dir, env } = workingGhPathWithObjectives(stateDir, HEAD, 'daniboomerang', `Closes #${ISSUE_NUMBER}`)
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    try {
      const r = runCli(baseArgs([]), { cwd, env: { ...process.env, ...env } })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('no objectives to judge against')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('--escalate together with --objectives-file is refused before any forge contact', () => {
    const { dir, env } = brokenGhPath()
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-'))
    const objectivesFile = join(cwd, 'objectives.txt')
    writeFileSync(objectivesFile, 'O1|MET|x\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--escalate',
          'strategy',
          '--summary',
          'x',
          '--objectives-file',
          objectivesFile,
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('--escalate')
      expect(r.stderr).toContain('--objectives-file')
      expect(r.stderr).not.toContain('gh: unreachable')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})

describe('review post — round two restates every prior objective too (#412, O1)', () => {
  it('refuses when the new objectives file drops a prior O<n>', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'gh-state-objectives-round2-'))
    const priorBody = [
      'VERDICT: REQUEST CHANGES',
      '',
      `Judged head: ${HEAD}`,
      '',
      'Objectives version: ' + 'a'.repeat(64),
      '',
      'BRIEF CONFORMANCE: x',
      'SPEC CONFORMANCE: x',
      '',
      'OBJECTIVES:',
      'O1: MET — clean',
      'O2: NOT MET — missing test',
      '',
      'FINDINGS (ordered by severity):',
      'None.',
      '',
      'SCOPE: x',
      'TESTS: x',
      'DOCS: x'
    ].join('\n')
    seedComments(stateDir, [{ body: priorBody, author: 'daniboomerang' }])
    const ISSUE_NUMBER = OBJECTIVES_SINCE_ISSUE
    // The CURRENT Issue only carries O1 — the prior round's O2 was judged
    // under an objectives list that has since shrunk. Coverage against the
    // current list (O1 alone) passes; `checkRoundTwo`'s own prior-objective
    // check is what must catch the dropped O2, not the coverage check.
    const ISSUE_BODY = '## Objectives\n\nO1. Does the thing observably.\n'
    const { dir, env } = workingGhPathWithObjectives(
      stateDir,
      HEAD,
      'daniboomerang',
      `Closes #${ISSUE_NUMBER}`,
      ISSUE_BODY
    )
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-objectives-round2-'))
    const objectivesFile = join(cwd, 'objectives.txt')
    // O2 is silently dropped in this round.
    writeFileSync(objectivesFile, 'O1|MET|still clean\n')
    try {
      const r = runCli(
        [
          'review',
          'post',
          '--role',
          'code-reviewer',
          '--pr',
          '1',
          '--objectives-file',
          objectivesFile,
          '--brief-conformance',
          'x',
          '--spec-conformance',
          'x',
          '--scope',
          'x',
          '--tests',
          'x',
          '--docs',
          'x',
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('drops prior objective')
      expect(r.stderr).toContain('O2')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})

describe('a doc-correctness finding must carry a repo-wide Search: pattern (Issue #434, round 1)', () => {
  const CR = ['BLOCKER', 'MAJOR', 'MINOR'] as const
  const withSearch =
    'MAJOR|doctrine/roles/reviewer.md:132|F1 doc-correctness: the read window is stated as three lines. Search: first.three.lines'

  it('reads the class token out of the description', () => {
    expect(findingClass('F1 doc-correctness: x')).toBe('doc-correctness')
    expect(findingClass('F2 doc-correctness resolved: x')).toBe('doc-correctness')
    expect(findingClass('F3 correctness: x')).toBe('correctness')
    expect(findingClass('F4 other:naming: x')).toBe('other:naming')
    expect(findingClass('no id at all')).toBeNull()
  })

  it('accepts a doc-correctness finding carrying a repo-wide pattern', () => {
    const parsed = parseFindingsFile(withSearch, CR)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.description).toContain('Search:')
  })

  it('refuses a doc-correctness finding with no Search: field', () => {
    const line = 'MAJOR|doctrine/roles/reviewer.md:132|F1 doc-correctness: the read window is stated as three lines.'
    expect(() => parseFindingsFile(line, CR)).toThrow(FindingsParseError)
    expect(() => parseFindingsFile(line, CR)).toThrow(/must end its description with `Search: <pattern>`/)
  })

  it('refuses a Search: pattern carrying a path filter, which is how a sibling copy survives', () => {
    const line =
      'MAJOR|doctrine/roles/reviewer.md:132|F1 doc-correctness: stale window. Search: first.three.lines -- doctrine'
    expect(() => parseFindingsFile(line, CR)).toThrow(/carries a path filter/)
  })

  it('does not mistake a double hyphen inside the pattern itself for a path filter', () => {
    const line = 'MAJOR|a/b.md:1|F1 doc-correctness: stale. Search: first--three--lines'
    expect(() => parseFindingsFile(line, CR)).not.toThrow()
  })

  it('leaves every other finding class alone', () => {
    const line = 'BLOCKER|src/a.ts:10|F1 correctness: off-by-one, no Search: field needed here'
    expect(() => parseFindingsFile(line, CR)).not.toThrow()
  })

  it('carries the obligation onto a later round, where the finding is restated with a state token', () => {
    const resolved = 'MAJOR|a/b.md:1|F1 doc-correctness resolved: fixed everywhere.'
    expect(() => parseFindingsFile(resolved, CR)).toThrow(/Search: <pattern>/)
  })

  it('checkDocCorrectnessSearch names the offending findings-file line', () => {
    expect(() => checkDocCorrectnessSearch('F1 doc-correctness: no pattern', 7)).toThrow(/line 7/)
  })
})

describe('a Search: pattern using `|` alternation no longer breaks parsing (review-validity-v1 task 8, #506, O6)', () => {
  it('a doc-correctness Search: pattern carrying `|` alternation now parses cleanly — the grammar splits on its first two `|` only, so a Search: pattern is free to use real regex alternation', () => {
    const line = 'MAJOR|a/b.md:1|F1 doc-correctness: stale. Search: first.(three|five).lines'
    const findings = parseFindingsFile(line, ['BLOCKER', 'MAJOR', 'MINOR'])
    expect(findings).toEqual([
      {
        severity: 'MAJOR',
        location: 'a/b.md:1',
        description: 'F1 doc-correctness: stale. Search: first.(three|five).lines'
      }
    ])
  })

  it('a description carrying an ordinary (non-Search:) `|` also parses cleanly — the rest of the line after the second `|` is the whole description', () => {
    const findings = parseFindingsFile('MAJOR|a/b.md:1|F1 correctness: x|y', ['MAJOR'])
    expect(findings).toEqual([{ severity: 'MAJOR', location: 'a/b.md:1', description: 'F1 correctness: x|y' }])
  })

  it('the alternation hint still fires for a line with too few `|` delimiters that also mentions Search:', () => {
    expect(() => parseFindingsFile('BLOCKER Search: x', ['BLOCKER'])).toThrow(/cannot use `\|` alternation/)
  })

  it('says nothing about alternation for an ordinary malformed line (too few `|` delimiters, no Search: text)', () => {
    expect(() => parseFindingsFile('MAJOR|a/b.md:1', ['MAJOR'])).toThrow(/at least 2/)
    expect(() => parseFindingsFile('MAJOR|a/b.md:1', ['MAJOR'])).not.toThrow(/alternation/)
  })
})

describe('noneFoundClaimCitesScanCheck — one SECRETS: rule for the loop and review post', () => {
  it('a "none found" claim with no citation of the required check is unbacked', () => {
    expect(noneFoundClaimCitesScanCheck('none found', null)).toBe(false)
    expect(noneFoundClaimCitesScanCheck('none found', '(scanner ran, 0 findings)')).toBe(false)
    expect(noneFoundClaimCitesScanCheck('None-found', 'gitleaks: 0 leaks detected')).toBe(false)
  })

  it('a "none found" claim citing atta-labs/secret-scan is backed, in the claim or in the evidence', () => {
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan passed', null)).toBe(true)
    expect(noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan: pass')).toBe(true)
  })

  it('a claim that reports findings is not held to the citation', () => {
    expect(noneFoundClaimCitesScanCheck('listed above, redacted', null)).toBe(true)
  })
})

describe('opensNoneFoundClaim — a trailed clean claim is held to the same evidence rule', () => {
  it('a claim that opens with "none found" is a clean claim even with trailing text', () => {
    expect(opensNoneFoundClaim('none found')).toBe(true)
    expect(opensNoneFoundClaim('None-found — no leaks')).toBe(true)
    expect(opensNoneFoundClaim('none found (unverified)')).toBe(true)
  })

  it('a claim that reports findings is not', () => {
    expect(opensNoneFoundClaim('listed above, redacted')).toBe(false)
  })

  it('a trailed clean claim with no citation is unbacked, as on the loop path', () => {
    expect(noneFoundClaimCitesScanCheck('none found — no leaks', null)).toBe(false)
  })
})

describe('noneFoundClaimCitesScanCheck — only the words after the check name decide', () => {
  it('accepts a passing citation whatever note the line carries, including "no" and "not"', () => {
    expect(
      noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan passed; found no real token in the diff', null)
    ).toBe(true)
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan passing, nothing is not fine', null)).toBe(
      true
    )
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan success', null)).toBe(true)
    expect(noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan\tpass\t5s\tno url')).toBe(true)
  })
})

describe('noneFoundClaimCitesScanCheck — the cited check must have passed', () => {
  it('refuses a clean claim naming the check beside a failing, missing or negated conclusion', () => {
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan failed', null)).toBe(false)
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan missing from the checks', null)).toBe(false)
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan not present', null)).toBe(false)
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan skipped, no token', null)).toBe(false)
    expect(noneFoundClaimCitesScanCheck('none found — checks passed, atta-labs/secret-scan', null)).toBe(false)
    expect(noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan\tfail\t5s')).toBe(false)
    expect(noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan\tpending')).toBe(false)
  })

  it('refuses evidence holding a passing and a failing line for the check', () => {
    expect(
      noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan\tpass\t5s\natta-labs/secret-scan\tfail\t9s')
    ).toBe(false)
  })

  it('accepts the check named with a passing conclusion, as `gh pr checks` prints it', () => {
    expect(noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan\tpass\t5s')).toBe(true)
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan passed', null)).toBe(true)
  })

  it('a clean passing citation is not poisoned by negations in trailing explanatory prose', () => {
    // One `SECRETS:` value is a single physical line of several sentences. Only
    // the word right after the check's name decides the conclusion; the honest
    // prose that follows ("I did not run a scanner myself", "no live
    // credential", "not a real secret") never negates it, since the rule reads
    // nothing past that word.
    expect(
      noneFoundClaimCitesScanCheck(
        'none found — atta-labs/secret-scan passed. I did not run a scanner myself; my read of the diff found no live credential: the only match is a synthetic placeholder, not a real secret.',
        null
      )
    ).toBe(true)
    // A second naming of the check later in the line is weighed the same way — its own following word passes too.
    expect(
      noneFoundClaimCitesScanCheck(
        'none found — atta-labs/secret-scan passed; evidence block shows "atta-labs/secret-scan: pass". I could not re-run it locally.',
        null
      )
    ).toBe(true)
    // But a non-passing word right after the check's name rejects — the word after each naming is all that decides.
    expect(
      noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan did not pass. Nothing else to report.', null)
    ).toBe(false)
  })
})

describe('noneFoundClaimCitesScanCheck — the evidence must tie to the judged head', () => {
  const HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
  const OTHER = 'f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5'

  it('accepts when the evidence names the passing check beside the judged head', () => {
    const evidence = `HEAD ${HEAD}\natta-labs/secret-scan\tpass\t5s`
    expect(noneFoundClaimCitesScanCheck('none found', evidence, HEAD)).toBe(true)
  })

  it('accepts an abbreviated judged-head sha in the evidence', () => {
    const evidence = `${HEAD.slice(0, 12)} atta-labs/secret-scan passed`
    expect(noneFoundClaimCitesScanCheck('none found', evidence, HEAD)).toBe(true)
  })

  it('refuses when the passing check is tied to no head at all', () => {
    expect(noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan\tpass\t5s', HEAD)).toBe(false)
  })

  it('refuses when the evidence names a different commit than the judged head', () => {
    const evidence = `HEAD ${OTHER}\natta-labs/secret-scan\tpass\t5s`
    expect(noneFoundClaimCitesScanCheck('none found', evidence, HEAD)).toBe(false)
  })

  it('refuses a passing line for the judged head sitting beside a foreign head', () => {
    const evidence = `judged ${HEAD} passed; earlier ${OTHER} also on file\natta-labs/secret-scan\tpass\t5s`
    expect(noneFoundClaimCitesScanCheck('none found', evidence, HEAD)).toBe(false)
  })

  it('still refuses a failing check even when the judged head is named', () => {
    const evidence = `HEAD ${HEAD}\natta-labs/secret-scan\tfail\t9s`
    expect(noneFoundClaimCitesScanCheck('none found', evidence, HEAD)).toBe(false)
  })

  it('does not mistake a decimal check-run id for a foreign commit sha', () => {
    // `gh pr checks` output carries a 10-digit run id in its URL — purely
    // decimal, so it is never read as a commit and never a foreign head.
    const evidence = `HEAD ${HEAD}\natta-labs/secret-scan\tpass\t5s\thttps://github.com/o/r/actions/runs/1234567890`
    expect(noneFoundClaimCitesScanCheck('none found', evidence, HEAD)).toBe(true)
  })

  it('skips the head check entirely when no judged head is supplied (the dispatched-loop path)', () => {
    expect(noneFoundClaimCitesScanCheck('none found — atta-labs/secret-scan passed', null)).toBe(true)
    expect(noneFoundClaimCitesScanCheck('none found', 'atta-labs/secret-scan\tpass\t5s')).toBe(true)
  })
})

// ---- a repository with and without a registered secret scan ------------------

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64')
const REGISTERING_CONFIG = {
  principals: ['daniboomerang'],
  checks: { [SECRET_SCAN_CHECK]: { run: './checks/secret-scan.ts', scope: 'full' } }
}
const OTHER_CHECK_CONFIG = {
  principals: ['daniboomerang'],
  checks: { 'acme/other': { run: './checks/other.ts', scope: 'full' } }
}
const NOT_REGISTERED_LINE = 'no secret scan is registered in this repository'

describe('secretScanRegistered — the default branch configuration decides', () => {
  const serves = (content: string) => () => content
  const fails = (message: string) => () => {
    throw new Error(message)
  }

  it('demands the scan where the default branch registers the check', () => {
    expect(secretScanRegistered(serves(b64(REGISTERING_CONFIG)))).toBe(true)
  })

  it('drops the demand only where a readable configuration does not register it', () => {
    expect(secretScanRegistered(serves(b64(OTHER_CHECK_CONFIG)))).toBe(false)
    expect(secretScanRegistered(serves(b64({ principals: ['daniboomerang'] })))).toBe(false)
  })

  it('keeps the demand with no configuration file, an unreadable one and an invalid one', () => {
    expect(secretScanRegistered(fails('HTTP 404: Not Found'))).toBe(true)
    expect(secretScanRegistered(fails('HTTP 502: Bad Gateway'))).toBe(true)
    expect(secretScanRegistered(serves(Buffer.from('{ not json').toString('base64')))).toBe(true)
    expect(secretScanRegistered(serves(b64({ checks: 'none' })))).toBe(true)
  })

  it('never takes the working copy over the default branch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-scan-working-copy-'))
    const before = process.cwd()
    try {
      process.chdir(dir)
      writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify(REGISTERING_CONFIG))
      expect(secretScanRegistered(serves(b64(OTHER_CHECK_CONFIG)))).toBe(false)
      writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify(OTHER_CHECK_CONFIG))
      expect(secretScanRegistered(serves(b64(REGISTERING_CONFIG)))).toBe(true)
    } finally {
      process.chdir(before)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('unregisteredSecretsLine — which words name a scan', () => {
  it.each([
    'none found — no secrets checked in',
    'none found — I scanned every changed line by hand',
    'none found — I read the diff and its scanner fixtures',
    'none found — the agent-config scan was not applicable',
    'not reported clean — a token sits in a scanner fixture',
    'none found — I did a secrets check of every line by hand',
    'none found — the scanner module adds no key',
    'none found — the secret-scan test fixtures are fake'
  ])('keeps the reviewer words of %j', (summary) => {
    expect(namesSecretScan(summary)).toBe(false)
    expect(unregisteredSecretsLine(summary)).toBe(`${summary} — ${NOT_REGISTERED_LINE}`)
  })

  it.each([
    `none found — ${SECRET_SCAN_CHECK} passed`,
    'none found — the secret scan passed',
    'none found — secrets check green',
    'none found — the scan has not run yet',
    'none found — CI scan is clean',
    'none found — scanning passed',
    'none found — gitleaks reports nothing',
    'none found — the leak detection job passed',
    'none found — clean scan on this head',
    'none found — passed every scan',
    'none found — no findings from the automated scanner',
    'none found — secret detection passed'
  ])('replaces %j', (summary) => {
    expect(unregisteredSecretsLine(summary)).toBe(`none found — ${NOT_REGISTERED_LINE}; the reviewer read the change`)
  })
})

describe('a clean claim where the check is registered', () => {
  for (const status of ['absent', 'pending', 'fail'] as const) {
    it(`is refused while the scan is ${status} and the claim cites no result`, () => {
      const decision = decideCleanSecretsClaim('none found', {
        registered: () => true,
        read: () => ({ status }),
        boundMs: 0
      })
      expect(decision.ok).toBe(false)
    })
  }
})

describe('readSecretScan where the repository registers no check', () => {
  it('answers without asking for any workflow run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-scan-unregistered-'))
    try {
      const log = join(dir, 'gh.log')
      const gh = join(dir, 'gh')
      writeFileSync(gh, `#!/bin/sh\necho "$*" >> '${log}'\nprintf '%s' '${b64(OTHER_CHECK_CONFIG)}'\n`)
      chmodSync(gh, 0o755)
      const script = join(dir, 'read.ts')
      const module = fileURLToPath(new URL('./review-post.ts', import.meta.url))
      writeFileSync(
        script,
        `import { readSecretScan } from ${JSON.stringify(module)}\nprocess.stdout.write(JSON.stringify(readSecretScan(1, 'task/issue-1', '${HEAD}')))\n`
      )
      const { VINAYA_CI_CONFIG_PROBE_REF: _probe, ...env } = process.env
      const run = spawnSync('bun', [script], {
        cwd: CLI_ROOT,
        encoding: 'utf8',
        env: { ...env, PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'acme/widget' }
      })
      expect(run.stdout).toContain('{"status":"unregistered"}')
      const calls = readFileSync(log, 'utf8')
      expect(calls).toContain('contents/vinaya.config.json')
      expect(calls).not.toContain('actions/')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('review post — the SECRETS line with and without a registered scan', () => {
  let cwd: string
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-review-post-registration-'))
    writeGateCutoversConfig(cwd)
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  function post(defaultBranch: unknown, secrets: string, evidence: string | null): CliResult {
    const stateDir = mkdtempSync(join(tmpdir(), 'gh-state-registration-'))
    const { dir, env } = workingGhPath(stateDir, HEAD, 'daniboomerang', b64(defaultBranch))
    const extra: string[] = []
    if (evidence !== null) {
      writeFileSync(join(cwd, 'secrets-evidence.txt'), evidence)
      extra.push('--secrets-evidence-file', join(cwd, 'secrets-evidence.txt'))
    }
    try {
      return runCli(
        [
          'review',
          'post',
          '--print-only',
          '--role',
          'security',
          '--pr',
          '1',
          '--config-scan',
          'not applicable',
          '--secrets',
          secrets,
          ...extra,
          '--task-id',
          't',
          '--model',
          'm',
          '--tokens-in',
          '-',
          '--tokens-out',
          '-',
          '--cost',
          '-'
        ],
        { cwd, env: { ...process.env, ...env } }
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(stateDir, { recursive: true, force: true })
    }
  }

  const secretsLine = (r: CliResult): string => r.stdout.split('\n').find((line) => line.startsWith('SECRETS:')) ?? ''

  for (const state of ['absent', 'pending', 'fail']) {
    it(`registered: refuses a clean claim whose evidence shows the scan ${state}`, () => {
      const r = post(REGISTERING_CONFIG, 'none found', `${HEAD} ${SECRET_SCAN_CHECK}: ${state}`)
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('does not show a passing')
    })
  }

  it('registered: refuses a clean claim with no evidence file', () => {
    const r = post(REGISTERING_CONFIG, 'none found', null)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('no `--secrets-evidence-file` was given')
  })

  it.each([
    ['none found', `SECRETS: none found — ${NOT_REGISTERED_LINE}`],
    [
      'none found — I read every changed line',
      `SECRETS: none found — I read every changed line — ${NOT_REGISTERED_LINE}`
    ],
    [
      `none found — ${SECRET_SCAN_CHECK} passed`,
      `SECRETS: none found — ${NOT_REGISTERED_LINE}; the reviewer read the change`
    ]
  ])('not registered: accepts %j without an evidence file', (secrets, line) => {
    const r = post(OTHER_CHECK_CONFIG, secrets, null)
    expect(r.status).toBe(0)
    expect(secretsLine(r)).toBe(line)
    expect(secretsLine(r)).not.toContain('passed')
    expect(secretsLine(r)).not.toContain('has not run yet')
  })

  it('not registered: refuses an evidence file that names the scan', () => {
    const r = post(OTHER_CHECK_CONFIG, 'none found', `${HEAD} ${SECRET_SCAN_CHECK}: pass`)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('names a secret scan')
  })
})
