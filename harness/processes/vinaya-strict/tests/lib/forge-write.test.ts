import { reconcilePullRequestComment } from '@harness/kernel/adapters/code-host/github/pull-request-comments'
import { afterEach, beforeEach, describe, expect, it, beforeAll, afterAll } from 'bun:test'
import { programCommandLine } from '../../tools/programs.js'
import { DEFERRED_FINDINGS_MARKER } from '../../tools/legacy-markers'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPrincipalTestPlanWaitErrors } from '../../checks/bin/check-principal-test-plan-wait'
import { CHECK_SCHEMA_VERSION, type CheckError } from '@harness/kernel/gates/checks/contract'
import { sha256Hex } from '@harness/kernel/effects/effects'
import { resetResolveRepoCache } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import {
  DEFAULT_COLLISION_THRESHOLD,
  checkIntroducedCommandsCovered,
  checkMilestoneAttach,
  checkIntroducedConfigKeysCovered,
  checkTestPlanDeveloperRunnable
} from '../../tools/task-contract/issue-validation'
import {
  buildCollisionPeers,
  captureRefusalSync,
  collectTaskIssueErrors,
  type MilestoneSource,
  DEFERRED_FINDINGS_LABEL,
  ensureTrancheLabelExistsOutcome,
  deferredFindingsMarker,
  isPendingOnlyFailure,
  readCommandReference,
  recordForgeWritten,
  refuse,
  readPinnedFileImporters,
  renderDeferredFindingsIssueBody,
  tokenExistsInTree,
  runIssueChecks,
  type TaskIssueValidationDeps,
  upsertDeferredFindingsIssue,
  validateForgeWrite,
  validateIssueContent,
  validateRenderedBriefForIssue,
  fetchForgeTitleBestEffort,
  readIssueMilestoneFromForge,
  readLiveIssueBody,
  captureRefusal,
  currentGhLogin,
  fetchForgeLabelsOutcome,
  readGateTask,
  refuseUnlessPrincipal,
  resolveMilestoneAttachOutcome
} from '../../tools/task-contract/forge/forge-write'
import { createGhRepository } from '../../tools/task-contract/forge/task-tracker'
import { readFileSync } from 'node:fs'
import { createGitHubTracker } from '@harness/kernel/adapters/tracker/github-issues/github-tracker'
import { createMemoryTracker, type MemoryTrackerOptions } from '@harness/kernel/adapters/tracker/memory-tracker'
import { type Task, type Tracker, TrackerError } from '@harness/kernel/adapters/tracker/tracker'
import { resolveMilestoneAttachTarget } from '../../tools/task-contract/forge/fetch-milestone'
import { COMMANDS } from '../../integration/commands.js'
import { currentRunId } from '@harness/kernel/log/log-sink'
import { isolatedLocalCopy } from '../../integration/log/client/local-copy-fixture'

const CLI_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..', 'apps', 'cli')
const REPO_ROOT = join(CLI_ROOT, '..', '..')
const INDEX = join(CLI_ROOT, 'src', 'index.ts')
const FAKE_PRINCIPAL_OWED_CHECK = join(
  import.meta.dir,
  '..',
  '..',
  'fixtures',
  'forge',
  'fake-principal-owed-check.cjs'
)

// ---------------------------------------------------------------------------
// O1 — the write gate runs every group over one body and refuses once with
// the union of findings, instead of stopping at the first group.
//
// `collectTaskIssueErrors` (`issue create`/`issue edit`'s own aggregation
// core) is the unit under test — real for the schema and content groups
// (both pure, no I/O), injected for the rendered-brief-shape and registry
// groups (both need live forge/filesystem/template state that a fixture-less
// unit test should not have to stand up — the CLI-level `pr create`/
// `issue create` suites already exercise those for real).
// ---------------------------------------------------------------------------

// The three forced-companion rules are exercised in
// `harness/processes/vinaya-strict/tools/task-contract/issue-validation.test.ts` against fixture references;
// here they are handed their dormant (nothing-in-this-tree) facts, so these
// cases keep grading exactly the check each one names.
const DORMANT_COMMAND_REFERENCE = { file: null, binary: 'vinaya', commands: [], text: '' }
const DORMANT_CONFIG_REFERENCE = { files: [], keys: [], text: '' }

/** The default branch's `vinaya.config.json` the Principal read (`gh api repos/<owner>/<repo>/contents/vinaya.config.json`) is served, base64-encoded as the contents API returns it. */
const PRINCIPALS_CONFIG_B64 = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')

/** The `gh` stub line answering that read; every stub below that reaches a Principal-deciding path carries it. */
const PRINCIPALS_GH_LINE = `if [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${PRINCIPALS_CONFIG_B64}'; exit 0; fi`

/**
 * Puts a `gh` on `PATH` that answers only the Principal read, and names the
 * repository through `GITHUB_REPOSITORY`, for a fixture that stubs no other
 * `gh` call; returns the function that restores both.
 */
function servePrincipalsConfig(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-principals-gh-'))
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\n${PRINCIPALS_GH_LINE}\nexit 1\n`)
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

// The gate reads the repository `gh` acts on; the stand-in commands here answer for this one.
const savedGhRepo = process.env.GH_REPO
beforeAll(() => {
  process.env.GH_REPO = 'test-owner/test-repo'
})
afterAll(() => {
  if (savedGhRepo === undefined) delete process.env.GH_REPO
  else process.env.GH_REPO = savedGhRepo
})

describe('collectTaskIssueErrors — one gate sequence, every group, one refusal (O1)', () => {
  let cwd: string
  let originalCwd: string

  beforeEach(() => {
    // Isolated from the real repo's own `vinaya.config.json` (whose
    // `briefSchema.issue.sections` requires far more than this fixture
    // means to exercise) — an empty section set here means the schema
    // group's ONLY possible finding is title grammar, which always runs
    // regardless of config. A real (if tiny) git repo, with a tracked file
    // under `apps/cli`, so `checkSurfaceGlobsResolve`'s `in: apps/cli` glob
    // resolves — this fixture means to name exactly one content-group
    // defect (the Surface-versus-Test-plan one), not a second, unrelated one.
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-collect-task-issue-errors-'))
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ briefSchema: { issue: { sections: [] } } }), 'utf8')
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    mkdirSync(join(cwd, 'apps', 'cli'), { recursive: true })
    writeFileSync(join(cwd, 'apps', 'cli', 'dummy.ts'), '')
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })
    originalCwd = process.cwd()
    process.chdir(cwd)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  // Surface `out:` and a Test plan command line both name
  // `apps/cli/src/checks/foo.test.ts` — `apps/cli/src/checks` is excluded by
  // `out:`, so `checkObjectivesRespectBoundary` (the `issue-content` group)
  // refuses it. `Docs to keep coherent` carries the `no-doc-surface`
  // sentinel so the OTHER content check this body would otherwise also trip
  // (`checkRationaleNamesDocs`) stays quiet — this fixture means to name
  // exactly one content-group defect, not two.
  const surfaceVsTestPlanBody = [
    '## Surface',
    '',
    'in: apps/cli',
    'out: apps/cli/src/checks',
    '',
    '## Test plan',
    '',
    '```',
    'bun test apps/cli/src/checks/foo.test.ts → 0 fail',
    '```',
    '',
    '**Docs to keep coherent** — no-doc-surface.'
  ].join('\n')

  const fakeConsumerTestFinding: CheckError = {
    schema: CHECK_SCHEMA_VERSION,
    check: 'brief-shape',
    severity: 'error',
    message:
      'brief-validation consumer tests: §4 names a path under packages/core/, and apps/cli depends on @attalabs/core, but no test path under apps/cli is named in §4 — name one, or add `consumer-tests: none — <reason>`.',
    agent_recovery_prompt:
      'Refused for: `brief-validation consumer tests: §4 names a path under packages/core/, and apps/cli depends on @attalabs/core, but no test path under apps/cli is named in §4 — name one, or add `consumer-tests: none — <reason>`.` — Name a test path under apps/cli in §4, or add the `consumer-tests: none — <reason>` sentinel, then re-run `vinaya issue create --validate-only …`.'
  }

  it("a body failing title grammar, a Surface-versus-Test-plan rule, and the rendered brief's consumer-test rule is refused once with three findings", async () => {
    const deps: TaskIssueValidationDeps = {
      computeRenderedBriefErrors: async () => ({ errors: [fakeConsumerTestFinding], skipped: null }),
      runIssueChecks: async () => []
    }

    const { errors } = await collectTaskIssueErrors(
      surfaceVsTestPlanBody,
      'not a valid title',
      [],
      'vinaya issue create --validate-only …',
      null,
      undefined,
      deps
    )

    expect(errors.length).toBe(3)
    expect(errors.map((e) => e.check).sort()).toEqual(['brief-shape', 'forge-title', 'issue-content'])
  })

  it('the same body with all three defects fixed passes in one run', async () => {
    const fixedBody = [
      '## Surface',
      '',
      'in: apps/cli',
      // No longer overlaps the Test plan's named path.
      'out: apps/cli/src/other',
      '',
      '## Test plan',
      '',
      '```',
      'bun test apps/cli/src/checks/foo.test.ts → 0 fail',
      '```',
      '',
      '**Docs to keep coherent** — no-doc-surface.'
    ].join('\n')

    const deps: TaskIssueValidationDeps = {
      computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
      runIssueChecks: async () => []
    }

    const { errors } = await collectTaskIssueErrors(
      fixedBody,
      'Feat: a well-formed title',
      [],
      'vinaya issue create --validate-only …',
      null,
      undefined,
      deps
    )

    expect(errors).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The Issue gate grades a single-fix Issue — no tranche label — against the
// single-fix rationale form, and a tranche task Issue against all eight fields.
// ---------------------------------------------------------------------------

describe('the issueRationale builtin grades the single-fix form when the labels carry no tranche', () => {
  let cwd: string
  let originalCwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-single-fix-rationale-'))
    writeFileSync(
      join(cwd, 'vinaya.config.json'),
      JSON.stringify({ briefSchema: { issue: { sections: [{ builtin: 'issueRationale' }] } } }),
      'utf8'
    )
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    mkdirSync(join(cwd, 'apps', 'cli'), { recursive: true })
    writeFileSync(join(cwd, 'apps', 'cli', 'dummy.ts'), '')
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })
    originalCwd = process.cwd()
    process.chdir(cwd)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  // Every rationale field except Sizing, Project(s) + blast radius and
  // Dependency rationale.
  const singleFixBody = [
    '**Project:** cli',
    '',
    "## Planner's rationale",
    '',
    '**Boundary** — One fix. Pinned files: `apps/cli/dummy.ts`.',
    '',
    '**Traps to avoid** — Do not widen it.',
    '',
    '**Suggested agent-class** — mid.',
    '',
    '**Stop-and-escalate** — If a second file is needed, stop.',
    '',
    '**Docs to keep coherent** — no-doc-surface.'
  ].join('\n')

  const deps: TaskIssueValidationDeps = {
    computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
    runIssueChecks: async () => []
  }

  const rationaleFindings = (errors: CheckError[]) =>
    errors.filter((e) => e.check === 'brief-schema' && e.message.includes('rationale field not found'))

  it('validateForgeWrite passes the single-fix body with `singleFix` and refuses the three tranche-only fields without it', () => {
    const base = { body: singleFixBody, title: null, changedFiles: [], retryCommand: 'vinaya issue create …' }
    const sections = [{ builtin: 'issueRationale' as const }]
    expect(validateForgeWrite({ ...base, sections, singleFix: true })).toEqual([])
    const full = validateForgeWrite({ ...base, sections })
    expect(full.map((e) => e.message.split(':')[0]).sort()).toEqual([
      'issue-validation Dependency rationale',
      'issue-validation Project(s) + blast radius',
      'issue-validation Sizing'
    ])
  })

  it('`issue create` with no tranche label accepts the single-fix body', async () => {
    const { errors } = await collectTaskIssueErrors(
      singleFixBody,
      'Fix(cli): a single fix',
      ['vinaya/type:fix'],
      'vinaya issue create --validate-only …',
      null,
      undefined,
      deps
    )
    expect(rationaleFindings(errors)).toEqual([])
  })

  it('`issue create` with a tranche label still refuses the body for each of the three tranche-only fields', async () => {
    const { errors } = await collectTaskIssueErrors(
      singleFixBody,
      '[some-tranche-v1] 1 — a task',
      ['vinaya/tranche:some-tranche-v1', 'vinaya/type:fix'],
      'vinaya issue create --validate-only …',
      null,
      undefined,
      deps
    )
    expect(rationaleFindings(errors)).toHaveLength(3)
  })

  it('a single-fix body missing the Suggested agent-class is still refused', async () => {
    const body = singleFixBody.replace('**Suggested agent-class** — mid.\n\n', '')
    expect(body).not.toBe(singleFixBody)
    const { errors } = await collectTaskIssueErrors(
      body,
      'Fix(cli): a single fix',
      ['vinaya/type:fix'],
      'vinaya issue create --validate-only …',
      null,
      undefined,
      deps
    )
    const findings = rationaleFindings(errors)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.message).toContain('issue-validation Suggested agent-class')
  })
})

// ---------------------------------------------------------------------------
// A `gh` fetch failure inside the collision-peer lookup must fold into the
// SAME union `collectTaskIssueErrors` builds, never call `refuse()`
// directly: that would discard every finding already pushed into the union
// (the schema group's own findings, computed just before this lookup runs)
// and stop at the first failing group, one layer down inside the content
// group.
// ---------------------------------------------------------------------------

describe('a gh fetch failure inside the content group folds into the union instead of discarding prior findings', () => {
  let cwd: string
  let originalCwd: string
  let originalPath: string | undefined

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-peer-fetch-failure-'))
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ briefSchema: { issue: { sections: [] } } }), 'utf8')
    // One tracked file for the body to pin, so the collision-peer lookup runs.
    mkdirSync(join(cwd, 'src'))
    writeFileSync(join(cwd, 'src', 'a.ts'), 'export {}\n')
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    execFileSync('git', ['add', 'src/a.ts'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })

    // A fake `gh` that fails the tracker's list of open Issues (the
    // collision-peer query) and records that it was asked.
    const gh = join(cwd, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh
case "$2" in repos/test-owner/test-repo/issues\\?state=open*)
  echo "$2" >> '${join(cwd, 'listed')}'
  echo "gh: Server Error (HTTP 500)" >&2
  exit 1 ;;
esac
exit 1
`
    )
    execFileSync('chmod', ['+x', gh])

    originalPath = process.env.PATH
    process.env.PATH = `${cwd}:${process.env.PATH ?? ''}`
    originalCwd = process.cwd()
    process.chdir(cwd)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    process.env.PATH = originalPath
    rmSync(cwd, { recursive: true, force: true })
  })

  it("keeps the schema group's own findings when the collision-peer fetch fails, refusing once with both", async () => {
    const deps: TaskIssueValidationDeps = {
      computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
      runIssueChecks: async () => []
    }

    const { errors } = await collectTaskIssueErrors(
      // The Boundary pins one tracked file, so the collision-peer fetch runs
      // and the fake `gh` above fails it.
      "## Task Issue — Planner's rationale\n\n**Boundary** — Pinned files: `src/a.ts`. Out: nothing.\n\n**Docs to keep coherent** — no-doc-surface.",
      'not a valid title', // trips the schema group's title-grammar check
      [],
      'vinaya issue create --validate-only …',
      null,
      { kind: 'create', ghArgs: [] },
      deps
    )

    const checks = errors.map((e) => e.check)
    expect(checks.filter((c) => c === 'forge-fetch')).toHaveLength(1)
    expect(checks).toContain('forge-title')
    expect(errors.find((e) => e.check === 'forge-fetch')?.message).toContain('pinned-file collisions')
    expect(readFileSync(join(cwd, 'listed'), 'utf8')).toContain('issues?state=open')
  })
})

// ---------------------------------------------------------------------------
// The audit below exercises
// `validateForgeWrite`'s and `validateIssueContent`'s real output, but the
// rendered-brief-shape group's real (non-injected) output was only ever
// proven compliant by a hand-built fixture. This drives the REAL render
// path (`collectTaskIssueErrors`'s default deps, no injection) against a
// body missing `## Stop conditions` — a genuine render gap — so the
// `brief-render` finding this produces carries `nameTheFix`'s ACTUAL
// wrapping, not a stand-in.
// ---------------------------------------------------------------------------

describe('the real (non-injected) rendered-brief-shape group also names its own fix', () => {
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

  // Deliberately missing `## Stop conditions` — a section the brief renderer
  // requires past its own cutover — so rendering this body genuinely fails
  // (`rendered.ok === false`), producing a real `brief-render` finding.
  const bodyMissingStopConditions = [
    '**Project:** cli',
    '',
    '## Objectives',
    '',
    'O1. The fixture exercises the real render path.',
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
    'Test Plan: unit-tests-only',
    '',
    RATIONALE
  ].join('\n')

  let restorePrincipals: () => void = () => {}

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-real-render-'))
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

  it('a real render-gap finding quotes the gap and states the fix, not just the rule', async () => {
    // No `deps` override — `computeRenderedBriefErrors` runs the REAL
    // `validateRenderedBriefForIssue`, exercising its own `nameTheFix` calls.
    const { errors } = await collectTaskIssueErrors(
      bodyMissingStopConditions,
      'Feat: a well-formed title',
      [],
      'vinaya issue create --validate-only …',
      null
    )

    const renderFindings = errors.filter((e) => e.check === 'brief-render' || e.check === 'brief-shape')
    expect(renderFindings.length).toBeGreaterThan(0)
    for (const e of renderFindings) expect(recoveryNamesItsFix(e)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Issue #849 (O1/O2/O3) — the plan-time write gate renders the brief exactly as
// dispatch does, in EVERY repository (not only Vinaya's own) and at task CREATE
// time. The fixture is an adopter repo with NO doctrine folder of its own — the
// exact shape that installs Vinaya from the registry: it has the PACKAGED
// template dispatch renders from, and nothing more. It is given the body that
// dispatch refused at brief render (the `## Surface` `in:` resolves to a tracked
// file, but the Boundary names none of them to pin) and must be refused HERE,
// at create, with dispatch's own message; a corrected body passes; and a
// checkout that genuinely cannot render reports WHY, never a silent pass.
// ---------------------------------------------------------------------------

describe('the plan-time gate renders as dispatch does — adopter with no doctrine folder, at create time (Issue #849)', () => {
  let cwd: string
  let originalCwd: string
  let originalRepo: string | undefined

  const RATIONALE = (boundary: string): string =>
    [
      "## Task Issue — Planner's rationale",
      '',
      `**Boundary** — ${boundary}`,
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

  const bodyWithBoundary = (boundary: string): string =>
    [
      '**Project:** cli',
      '',
      '## Objectives',
      '',
      'O1. The plan-time gate renders the brief exactly as dispatch does.',
      '',
      '## Documentation',
      '',
      'None.',
      '',
      '## Surface',
      '',
      'in: src',
      'out: —',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — the only part, citing the only objective.',
      '',
      '## Test plan',
      '',
      'Test Plan: unit-tests-only',
      '',
      '## Stop conditions',
      '',
      '- None.',
      '',
      RATIONALE(boundary)
    ].join('\n')

  // The incident: the Surface `in:` resolves to a tracked file, but the
  // Boundary names none of them to pin — exactly what dispatch refuses.
  const incidentBody = bodyWithBoundary('In: the plan-time gate itself, described in prose only. Out: nothing.')
  // Corrected: the Boundary names the real in-scope file, so a premise pin exists.
  const correctedBody = bodyWithBoundary('In: `src/fixture.ts`, the committed source file. Out: nothing.')

  // The exact substring of `brief-render.ts`'s premise-pins refusal —
  // dispatch's own message, which this gate must now reproduce.
  const PREMISE_PINS_MESSAGE = 'the Boundary names none of them to pin'

  let restorePrincipals: () => void = () => {}

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-adopter-no-doctrine-'))
    writeFileSync(
      join(cwd, 'vinaya.config.json'),
      JSON.stringify({ briefSchema: { issue: { sections: [{ builtin: 'issueRationale' }] } } }),
      'utf8'
    )
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    // A tracked file under the Surface `in:` glob — but DELIBERATELY no
    // doctrine folder of its own. If this gate still switched itself off for a
    // missing workspace doctrine folder (the O1 bug), the incident below would
    // falsely pass and this test would prove nothing.
    mkdirSync(join(cwd, 'src'), { recursive: true })
    writeFileSync(join(cwd, 'src', 'fixture.ts'), 'export const fixture = true\n')
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })

    originalRepo = process.env.VINAYA_REPO
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    originalCwd = process.cwd()
    process.chdir(cwd)
    restorePrincipals = servePrincipalsConfig()
  })

  afterEach(() => {
    restorePrincipals()
    process.chdir(originalCwd)
    if (originalRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = originalRepo
    rmSync(cwd, { recursive: true, force: true })
  })

  it("refuses a tranche-task CREATE (no Issue number yet) with dispatch's premise-pins message (O1, O2)", async () => {
    const { errors, renderSkipped } = await collectTaskIssueErrors(
      incidentBody,
      '[demo] 1 — the incident, at create time',
      ['vinaya/tranche:demo'],
      'vinaya issue create --validate-only …',
      null // no Issue number — a create
    )
    // The render RAN: no local doctrine folder did not switch the gate off (O1).
    expect(renderSkipped).toBeNull()
    const renderFinding = errors.find((e) => e.check === 'brief-render' && e.message.includes(PREMISE_PINS_MESSAGE))
    expect(renderFinding, JSON.stringify(errors)).toBeDefined()
    expect(renderFinding?.severity).toBe('error')
  }, 60000)

  it('passes the same tranche-task CREATE once the Boundary names the real in-scope file (O1, O2)', async () => {
    const { errors, renderSkipped } = await collectTaskIssueErrors(
      correctedBody,
      '[demo] 1 — the incident, corrected',
      ['vinaya/tranche:demo'],
      'vinaya issue create --validate-only …',
      null
    )
    expect(renderSkipped).toBeNull()
    // No render finding — the draft brief renders and premise-pins are satisfied.
    expect(
      errors.some((e) => e.check === 'brief-render'),
      JSON.stringify(errors)
    ).toBe(false)
  }, 60000)

  it('refuses a backlog CREATE (no tranche label) with the same message — the fix is adopter-wide, not tranche-only (O1)', async () => {
    const { errors, renderSkipped } = await collectTaskIssueErrors(
      incidentBody,
      'Fix: the incident on a backlog Issue',
      [],
      'vinaya issue create --validate-only …',
      null
    )
    expect(renderSkipped).toBeNull()
    expect(errors.some((e) => e.check === 'brief-render' && e.message.includes(PREMISE_PINS_MESSAGE))).toBe(true)
  }, 60000)

  it('when the render cannot run (no resolvable repo), reports the skip reason and no brief-render finding (O3)', async () => {
    delete process.env.VINAYA_REPO // this fixture's origin is unresolvable, so the repo no longer resolves
    const { errors, renderSkipped } = await collectTaskIssueErrors(
      incidentBody,
      '[demo] 1 — the incident',
      ['vinaya/tranche:demo'],
      'vinaya issue create --validate-only …',
      null
    )
    expect(renderSkipped).not.toBeNull()
    expect(renderSkipped).toMatch(/owner\/repo/)
    expect(errors.some((e) => e.check === 'brief-render')).toBe(false)
  }, 60000)
})

// ---------------------------------------------------------------------------
// O2 (Issue #588) — an unmerged `Depends-on` or an open `Conflicts-with` PR
// is a fact about the forge right now, not a defect in the Issue being
// edited: the write gate's rendered-brief validation folds it in as
// `severity: 'warning'` and does not refuse the edit for it alone.
// `task run`/`dispatchTask` (`dispatch-task.test.ts`) is untouched by this —
// it never reads the new classification field and keeps refusing on the
// same render gap exactly as before.
// ---------------------------------------------------------------------------

describe('an unmerged Depends-on folds into the write gate as informational, never a refusal (O2, Issue #588)', () => {
  let tmpDir: string
  let localDir: string
  let originalCwd: string
  let originalRepo: string | undefined
  let originalPath: string | undefined
  let originalRepository: string | undefined

  const RATIONALE_WITH_OPEN_DEPENDENCY = [
    "## Task Issue — Planner's rationale",
    '',
    // issue-657, O3 — the render now refuses when the Surface resolves to a
    // tracked file but the Boundary names none of them; this fixture's own
    // a `## Surface` `in:` glob resolves to the fixture's own committed
    // `harness/processes/vinaya-strict/artifacts/templates/brief-template.md`, so the Boundary must name a
    // real file to keep this fixture isolating the ONE dependency-not-merged
    // blocker, not a premise-pins one.
    "**Boundary** — In: `harness/processes/vinaya-strict/artifacts/templates/brief-template.md`, the fixture's own committed doctrine file. Out: nothing.",
    '',
    // Every check whose scope covers the pinned doctrine file carries a decision.
    ...[
      'reader-resolvable-prose',
      'retired-vocabulary',
      'doctrine-portability',
      'doctrine-no-procedures',
      'doc-claims',
      'quoted-command',
      'workspace-escape'
    ].map((c) => `- \`${c}\`: the fixture edits no prose, so it satisfies this check.`),
    '',
    '**Sizing** — n/a, test fixture.',
    '',
    '**Project(s) + blast radius** — `Project: cli`. No shared-primitive fan-out.',
    '',
    '**Dependency rationale** — `Depends-on: #999`; `Conflicts-with: —`.',
    '',
    '**Traps to avoid** — n/a.',
    '',
    '**Suggested agent-class** — fast — test fixture.',
    '',
    '**Stop-and-escalate** — n/a.',
    '',
    '**Docs to keep coherent** — no-doc-surface.'
  ].join('\n')

  // A COMPLETE body (every section `renderBrief` requires, unlike
  // `bodyMissingStopConditions` above) — the fixture means to isolate the ONE
  // dependency-not-merged blocker as the render's only gap, not conflate it
  // with a genuine shape defect.
  const bodyWithOpenDependency = [
    '**Project:** cli',
    '',
    '## Objectives',
    '',
    'O1. The fixture exercises the real render path against a real, open (not-merged) dependency edge.',
    '',
    '## Documentation',
    '',
    'None — no externally-normative source governs this task.',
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
    'bun test apps/cli/tests/lib/forge-write.test.ts → 0 fail (O1)',
    '```',
    '',
    '## Stop conditions',
    '',
    '- n/a.',
    '',
    RATIONALE_WITH_OPEN_DEPENDENCY
  ].join('\n')

  beforeEach(() => {
    // A clone, not a bare `git init` — `assembleAndRenderBriefForIssue` first
    // asserts HEAD equals the remote default branch tip
    // (`checkStaleAgainstRemote`), which needs a resolvable `origin`; the
    // clone's local file-path remote resolves it with no live network call,
    // same fixture shape `brief-assembly.test.ts`'s own
    // `assembleAndRenderBriefForIssue` describe block already uses.
    tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-open-dependency-'))
    const remoteDir = join(tmpDir, 'remote')
    localDir = join(tmpDir, 'local')
    mkdirSync(remoteDir, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: remoteDir })
    execFileSync('git', ['config', 'user.email', 'a@example.com'], { cwd: remoteDir })
    execFileSync('git', ['config', 'user.name', 'A'], { cwd: remoteDir })
    mkdirSync(join(remoteDir, 'harness/processes/vinaya-strict/artifacts/templates'), { recursive: true })
    cpSync(
      join(REPO_ROOT, 'harness/processes/vinaya-strict/artifacts/templates/brief-template.md'),
      join(remoteDir, 'harness/processes/vinaya-strict/artifacts/templates/brief-template.md')
    )
    writeFileSync(
      join(remoteDir, 'vinaya.config.json'),
      JSON.stringify({ briefSchema: { issue: { sections: [] } } }),
      'utf8'
    )
    execFileSync('git', ['add', '.'], { cwd: remoteDir })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: remoteDir })
    execFileSync('git', ['clone', '-q', remoteDir, localDir], { cwd: tmpDir })
    execFileSync('git', ['config', 'user.email', 'a@example.com'], { cwd: localDir })
    execFileSync('git', ['config', 'user.name', 'A'], { cwd: localDir })

    // A fake `gh` answering Issue #999's own state — open, closed by no
    // merged pull request — the live "not merged yet" fact this fixture
    // means to exercise for real, never a stand-in string. It also answers
    // the two listings the pinned-file collision gate makes (this fixture's
    // Boundary pins a real file, so that gate runs) with an empty forge: the
    // fixture isolates the ONE dependency-not-merged blocker, never a fetch
    // failure on top of it.
    const gh = join(localDir, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh
${PRINCIPALS_GH_LINE}
if [ "$1" = "issue" ] && [ "$2" = "view" ]; then
  echo '{"state":"OPEN","stateReason":null,"closedByPullRequestsReferences":[]}'
  exit 0
fi
if [ "$2" = "list" ]; then
  echo '[]'
  exit 0
fi
# The open Issues, as the tracker lists them.
case "$2" in repos/*/issues\\?*) echo '[]'; exit 0 ;; esac
exit 1
`
    )
    execFileSync('chmod', ['+x', gh])

    originalRepo = process.env.VINAYA_REPO
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    originalRepository = process.env.GITHUB_REPOSITORY
    process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
    originalPath = process.env.PATH
    process.env.PATH = `${localDir}:${process.env.PATH ?? ''}`
    originalCwd = process.cwd()
    process.chdir(localDir)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    process.env.VINAYA_REPO = originalRepo
    if (originalRepository === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = originalRepository
    process.env.PATH = originalPath
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('is reported with `severity: "warning"`, naming the dependency, and blocks nothing', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWithOpenDependency,
      'Feat: a well-formed title',
      [],
      'vinaya issue edit …',
      null
    )

    const dependencyFinding = errors.find((e) => e.message.includes('depends on') && e.message.includes('#999'))
    expect(dependencyFinding).toBeDefined()
    expect(dependencyFinding?.severity).toBe('warning')
    // A wait says it starts once the dependency merges; it never asks for a fix.
    expect(dependencyFinding?.agent_recovery_prompt).toContain('starts once the dependency')
    expect(JSON.stringify(dependencyFinding)).not.toContain('Fix the named gap')
    expect(JSON.stringify(dependencyFinding)).not.toContain('Refused for')

    // The fixture names exactly one live fact (the open dependency) — every
    // finding this run produces must be that same warning, never a refusal.
    const blocking = errors.filter((e) => e.severity !== 'warning')
    expect(blocking).toEqual([])
  })

  // The plan-time premise gate filters deferred premises out, and this SAME
  // write must not re-check them, unfiltered, through the pre-write brief
  // render. These two run the whole `issue create`/`issue edit` aggregation
  // with the REAL render path (default deps), the only place such a
  // mismatch is visible: a unit test of the content gate alone cannot see it.
  const bodyWithDeferredPremise = bodyWithOpenDependency.replace(
    RATIONALE_WITH_OPEN_DEPENDENCY,
    [
      '## Premises',
      '',
      'after #999: `harness/processes/vinaya-strict/artifacts/templates/brief-template.md` contains `a literal the template does not carry`',
      '',
      RATIONALE_WITH_OPEN_DEPENDENCY
    ].join('\n')
  )

  it('never asserts a deferred premise, on the real render path the write gate runs', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWithDeferredPremise,
      'Feat: a well-formed title',
      [],
      'vinaya issue edit …',
      null
    )

    expect(errors.filter((e) => /premise/i.test(e.message))).toEqual([])
    const blocking = errors.filter((e) => e.severity !== 'warning')
    expect(blocking).toEqual([])
  })

  it('never asserts a deferred premise on the tranche-draft create render either', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWithDeferredPremise,
      '[demo] 1 — a well-formed tranche task title',
      ['vinaya/tranche:demo'],
      'vinaya issue create …',
      null
    )

    expect(errors.filter((e) => /premise/i.test(e.message))).toEqual([])
  })

  it('still asserts the same premise, on that same path, once the `after` prefix is gone', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWithDeferredPremise.replace('after #999: ', ''),
      'Feat: a well-formed title',
      [],
      'vinaya issue edit …',
      null
    )

    expect(errors.some((e) => e.message.includes('premise 1 binds'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// O2 — every recovery prompt names its own fix, not its rule: it quotes the
// specific finding it refuses (never merely the check's static rule text)
// and states the edit that clears it.
// ---------------------------------------------------------------------------

/** True only when `finding`'s recovery prompt both quotes the finding it refuses AND states a concrete edit — never a bare restatement of the rule. */
function recoveryNamesItsFix(finding: CheckError): boolean {
  const quotesTheFinding = finding.agent_recovery_prompt.includes(finding.message)
  const isJustTheRuleRestated = finding.agent_recovery_prompt.trim() === finding.message.trim()
  const namesAnEdit = /\b(Add|Remove|Delete|Fix|Rewrite|Move|Widen|Narrow|Drop|Correct|Name)\b/.test(
    finding.agent_recovery_prompt
  )
  return quotesTheFinding && !isJustTheRuleRestated && namesAnEdit
}

describe('every brief-schema/issue-content recovery prompt names its own fix (O2)', () => {
  // A representative registry of gate messages: one fixture per builtin/
  // content-check family already exercised elsewhere in this test suite,
  // reused here rather than re-derived, so this audit tracks the real
  // registry of messages `forge-write.ts` emits.
  it('every finding from a title-grammar failure quotes the bad title and states the fix', () => {
    const errors = validateForgeWrite({
      body: 'irrelevant',
      title: 'not a valid title',
      sections: [],
      changedFiles: [],
      retryCommand: 'vinaya pr create --validate-only …'
    })
    expect(errors.length).toBeGreaterThan(0)
    for (const e of errors) expect(recoveryNamesItsFix(e)).toBe(true)
  })

  it('every finding from a missing built-in section quotes the diagnosis and states the fix', () => {
    const errors = validateForgeWrite({
      body: 'Nothing here.',
      title: null,
      sections: [{ builtin: 'tier' }, { builtin: 'testPlan' }, { builtin: 'surfaceMap' }],
      changedFiles: [],
      retryCommand: 'vinaya pr create --validate-only …'
    })
    expect(errors.length).toBe(3)
    for (const e of errors) expect(recoveryNamesItsFix(e)).toBe(true)
  })

  it('every finding from a missing rationale field quotes the field and states the fix', () => {
    const errors = validateForgeWrite({
      body: 'A task Issue body carrying none of the eight rationale fields.',
      title: null,
      sections: [{ builtin: 'issueRationale' }],
      changedFiles: [],
      retryCommand: 'vinaya issue create --validate-only …'
    })
    expect(errors.length).toBe(8)
    for (const e of errors) expect(recoveryNamesItsFix(e)).toBe(true)
  })

  it('every finding from a Surface-versus-Test-plan violation quotes the line and states the fix', () => {
    const body = [
      '## Surface',
      '',
      'in: apps/cli',
      'out: apps/cli/src/checks',
      '',
      '## Test plan',
      '',
      '```',
      'bun test apps/cli/src/checks/foo.test.ts → 0 fail',
      '```',
      '',
      '**Docs to keep coherent** — no-doc-surface.'
    ].join('\n')
    const errors = validateIssueContent({
      body,
      labels: [],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: 'vinaya issue create --validate-only …',
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors.length).toBe(1)
    for (const e of errors) expect(recoveryNamesItsFix(e)).toBe(true)
  })

  it('a labeled edge span written after prose is refused, naming the span and its fix', () => {
    const base = {
      labels: [] as string[],
      sharedPackages: [] as string[],
      projectPaths: [],
      retryCommand: 'vinaya issue create --validate-only …',
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [] as string[],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    }
    const late =
      '**Dependency rationale** — No Depends-on of its own; the sibling declares `Depends-on: 2` for it.\n\n**Traps to avoid** — none.'
    const opening =
      '**Dependency rationale** — `Depends-on: 2`. No other edge; the sibling mentions it as Depends-on: 2.\n\n**Traps to avoid** — none.'
    const refused = validateIssueContent({ ...base, body: late }).filter((e) => e.message.includes('edge declaration'))
    expect(refused).toHaveLength(1)
    expect(refused[0]?.message).toContain('`Depends-on: 2`')
    expect(refused[0]?.agent_recovery_prompt).toMatch(/Move the named/)
    expect(recoveryNamesItsFix(refused[0] as CheckError)).toBe(true)
    expect(
      validateIssueContent({ ...base, body: opening }).filter((e) => e.message.includes('edge declaration'))
    ).toEqual([])
  })

  it('a finding whose recovery prompt only restates the rule fails this same audit', () => {
    const ruleOnly: CheckError = {
      schema: CHECK_SCHEMA_VERSION,
      check: 'brief-schema',
      severity: 'error',
      message: 'brief-schema tier: no `Tier:` field found in the body header.',
      // Bare restatement of the rule — no quote of a specific finding beyond
      // the rule itself, no edit named.
      agent_recovery_prompt: 'brief-schema tier: no `Tier:` field found in the body header.'
    }
    expect(recoveryNamesItsFix(ruleOnly)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// `runIssueChecks` (O1) — returns findings instead of refusing, so
// `collectTaskIssueErrors` can fold its registry-check group into the same
// union every other group contributes to.
// ---------------------------------------------------------------------------

describe('runIssueChecks returns findings rather than refusing (O1)', () => {
  it("resolves an empty array for a subject every registered `validates: 'issue'` check passes", async () => {
    const errors = await runIssueChecks({
      body: "## Objectives\n\nO1. Something happens.\n\n## Planner's rationale\n\nsome rationale\n",
      labels: ['vinaya/tranche:demo-v1'],
      title: 'Feat: a well-formed title',
      issueNumber: null,
      currentMilestoneTitle: null,
      resolvedMilestoneTitle: null,
      retryCommand: 'vinaya issue create'
    })
    expect(errors).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The content gate refuses three facts the shape checks never graded: a
// `**Project:**` name with no registry row, a Test plan line the dispatched
// Developer cannot run, and an in-repository Documentation path the checkout
// does not contain. Each body with the defect is refused, the same body
// without it passes, and every refusal names its fix.
// ---------------------------------------------------------------------------

describe('validateIssueContent refuses an unregistered project, an unrunnable Test plan line, and a missing Documentation path', () => {
  const REGISTRY = [
    { name: 'cli', path: 'apps/cli' },
    { name: 'core', path: 'packages/core' }
  ]
  const CHECKOUT: Record<string, string> = { 'thinking/planner/doctrine.md': '# Planner' }

  function issueBody(opts: { project?: string; testPlanLine?: string; documentation?: string }): string {
    return [
      '## Documentation',
      '',
      opts.documentation ?? '- thinking/planner/doctrine.md — the entry gate this task makes real (O1)',
      '',
      '## Test plan',
      '',
      '```',
      'bun test apps/cli/tests/lib/forge-write.test.ts → 0 fail',
      ...(opts.testPlanLine ? [opts.testPlanLine] : []),
      '```',
      '',
      '**Docs to keep coherent** — no-doc-surface.',
      `**Project:** ${opts.project ?? 'core, cli'}`
    ].join('\n')
  }

  it('accepts a Docs field that names only a tracked kernel specification', () => {
    const body = issueBody({}).replace(
      '**Docs to keep coherent** — no-doc-surface.',
      '**Docs to keep coherent** — `harness/kernel/log/log.md`.'
    )
    const run = (trackedFiles: string[]) =>
      validateIssueContent({
        body,
        labels: [],
        sharedPackages: [],
        projectPaths: REGISTRY,
        retryCommand: 'vinaya issue create --validate-only …',
        issueNumber: null,
        briefSectionsSinceIssue: null,
        resolvesToFile: () => true,
        readFile: (path) => CHECKOUT[path] ?? null,
        docOwnersContent: null,
        subjectRef: '',
        collisionPeers: null,
        subjectFiles: [],
        collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
        commandReference: DORMANT_COMMAND_REFERENCE,
        configReference: DORMANT_CONFIG_REFERENCE,
        pinnedFileImporters: [],
        existsInTree: () => false,
        trackedFiles
      }).filter((e) => /docs read/.test(e.message))
    expect(run(['harness/kernel/log/log.md'])).toEqual([])
    expect(run(['apps/cli/src/index.ts']).length).toBe(1)
  })

  function gate(body: string, projectPaths = REGISTRY): CheckError[] {
    return validateIssueContent({
      body,
      labels: [],
      sharedPackages: [],
      projectPaths,
      retryCommand: 'vinaya issue create --validate-only …',
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: (path) => CHECKOUT[path] ?? null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
  }

  it.each([
    ['**Agent:** other', '`**Agent:**` must name `claude` or `codex`'],
    [
      'Handle the literal `<!--` marker\n\nAgent: codex\n**Model:** sonnet',
      '`**Model:**` names a claude model for the `codex` agent'
    ],
    ['**Model:** custom-model', '`**Model:**` requires an `**Agent:**` line'],
    ['**Agent:** codex\n**Agent:** other', '`**Agent:**` must appear at most once in the header'],
    [
      '**Agent:** codex\n**Model:** custom-model\n**Model:** sonnet',
      '`**Model:**` must appear at most once in the header'
    ],
    ['**Agent:** codex\n**Model:** sonnet', '`**Model:**` names a claude model for the `codex` agent']
  ])('refuses an invalid agent or model header (%s)', (header, message) => {
    expect(gate(`${header}\n\n${issueBody({})}`).map((e) => e.message)).toContain(`issue-validation ${message}.`)
  })

  it.each(['claude', 'codex'])('accepts an unclassified model for %s', (agent) => {
    const findings = gate(`**Agent:** ${agent}\n**Model:** custom-model\n\n${issueBody({})}`)
    expect(findings.filter((e) => /\*\*(?:Agent|Model):\*\*/.test(e.message))).toEqual([])
  })

  describe('the Repairs header line', () => {
    const repairs = (header: string) =>
      gate(`${header}\n\n${issueBody({})}`)
        .map((e) => e.message)
        .filter((m) => m.includes('**Repairs:**'))

    it.each([
      ['one number', '**Repairs:** #12'],
      ['two numbers', '**Repairs:** #12, #34'],
      ['no line', '**Tier:** 1'],
      ['a line inside an HTML comment', '<!--\n**Repairs:** soon\n-->']
    ])('passes with %s', (_case, header) => {
      expect(repairs(header)).toEqual([])
    })

    const onlyNumbers = 'issue-validation `**Repairs:**` must hold only `#<number>` entries separated by commas.'

    it.each([
      ['a word', '**Repairs:** #12 and #34'],
      ['a number without `#`', '**Repairs:** 12'],
      ['nothing', '**Repairs:**'],
      ['another field on the line', '**Tier:** 1 · **Repairs:** #12']
    ])('refuses %s, naming the line', (_case, header) => {
      expect(repairs(header)).toEqual([onlyNumbers])
    })

    it('refuses a second line, naming the line', () => {
      expect(repairs('**Repairs:** #12\n**Repairs:** #34')).toEqual([
        'issue-validation `**Repairs:**` must appear at most once in the header.'
      ])
    })
  })

  describe('the schema and its use', () => {
    const SPLIT_BODY = issueBody({}).replace(
      '## Documentation',
      "## Planner's rationale\n\n**Boundary** — One change. Pinned files: `harness/processes/vinaya-strict/integration/config/compose.ts`, `vinaya.config.json`. Out: nothing else.\n\n## Documentation"
    )
    const run = (light: boolean) =>
      validateIssueContent({
        body: SPLIT_BODY,
        labels: [],
        light,
        sharedPackages: [],
        projectPaths: REGISTRY,
        retryCommand: 'vinaya issue create --validate-only …',
        issueNumber: null,
        briefSectionsSinceIssue: null,
        resolvesToFile: () => true,
        readFile: (path) => CHECKOUT[path] ?? null,
        docOwnersContent: null,
        subjectRef: '',
        collisionPeers: null,
        subjectFiles: [],
        collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
        commandReference: DORMANT_COMMAND_REFERENCE,
        configReference: DORMANT_CONFIG_REFERENCE,
        pinnedFileImporters: [],
        existsInTree: () => false
      }).filter((e) => /schema and its use/.test(e.message))

    it('refuses a body pinning both, with the split recovery', () => {
      const errors = run(false)
      expect(errors.length).toBe(1)
      expect(errors[0]?.agent_recovery_prompt).toContain('follow-up task that declares `Depends-on`')
    })

    it('does not grade a light record', () => {
      expect(run(true)).toEqual([])
    })
  })

  it('passes the body that carries none of the three defects', () => {
    expect(gate(issueBody({}))).toEqual([])
  })

  it('refuses a project with no registry row, naming it and the registered rows', () => {
    const errors = gate(issueBody({ project: 'core, nonexistent' }))
    expect(errors.length).toBe(1)
    const [e] = errors as [CheckError]
    expect(e.message).toContain('nonexistent')
    expect(e.message).toContain('registered: cli, core')
    expect(e.agent_recovery_prompt).toContain('names a project the registry lists')
    expect(recoveryNamesItsFix(e)).toBe(true)
  })

  it('leaves a repository with no registry unaffected', () => {
    expect(gate(issueBody({ project: 'nonexistent' }), [])).toEqual([])
  })

  it('refuses a body with an unlisted level-two section, naming its heading and where the content goes', () => {
    const errors = gate(`${issueBody({})}\n\n## Developer notes\n\nWatch the cache.\n`)
    expect(errors.length).toBe(1)
    const [e] = errors as [CheckError]
    expect(e.message).toContain('## Developer notes')
    expect(e.message).toContain('`## Premises`')
    expect(e.message).toContain('rationale field')
    expect(e.message).toContain('## Documentation')
    expect(recoveryNamesItsFix(e)).toBe(true)
  })

  it('refuses a Test plan line that merges a pull request, naming the line', () => {
    const line = 'gh pr merge 12 --squash'
    const errors = gate(issueBody({ testPlanLine: line }))
    expect(errors.length).toBe(1)
    const [e] = errors as [CheckError]
    expect(e.message).toContain(line)
    expect(e.message).toContain('the dispatched Developer cannot run')
    expect(e.agent_recovery_prompt).toContain('Rewrite the named `## Test plan` line')
    expect(recoveryNamesItsFix(e)).toBe(true)
  })

  it('refuses a Documentation path the checkout lacks, naming the path', () => {
    const errors = gate(
      issueBody({ documentation: '- executing/missing/doctrine.md — a spec that was never written (O1)' })
    )
    expect(errors.length).toBe(1)
    const [e] = errors as [CheckError]
    expect(e.message).toContain('`executing/missing/doctrine.md`')
    expect(e.agent_recovery_prompt).toContain('Correct the named `## Documentation` path')
    expect(recoveryNamesItsFix(e)).toBe(true)
  })
})

describe('the Developer-runnable rule reads the command reference, never a typed list', () => {
  const reference = readCommandReference()
  const plan = (line: string): string => ['## Test plan', '', '```', line, '```', ''].join('\n')
  const verdict = (line: string) => checkTestPlanDeveloperRunnable(plan(line), reference)

  it('carries every command declaration through readCommandReference', () => {
    expect(reference.commands.map((c) => [c.name, c.needs])).toEqual(COMMANDS.map((c) => [c.name, c.needs]))
  })

  it('refuses exactly the commands that declare a need, in both spellings', () => {
    for (const command of COMMANDS) {
      for (const prefix of ['bun apps/cli/src/index.ts', 'vinaya']) {
        const refused = verdict(`${prefix} ${command.name}`).status === 'fail'
        expect(refused, `${prefix} ${command.name}`).toBe(command.needs.length > 0)
      }
    }
  })

  it.each([
    'bun apps/cli/src/index.ts task status',
    'bun apps/cli/src/index.ts task run --issue 123',
    'bun apps/cli/src/index.ts pr rule 123 --file ruling.md'
  ])('refuses `%s`, naming the need', (line) => {
    const result = verdict(line)
    expect(result.status).toBe('fail')
    expect(result.errors[0]).toContain('needs a forge credential')
  })

  it.each([
    'bun test apps/cli/tests/lib/forge-write.test.ts',
    'bun apps/cli/src/index.ts check --all',
    'bun apps/cli/src/index.ts doctrine --role developer --print'
  ])('accepts `%s`', (line) => {
    expect(verdict(line)).toEqual({ status: 'pass', errors: [] })
  })
})

// ---------------------------------------------------------------------------
// `reconcilePullRequestComment` — the `gh`-backed
// `EffectReconciler` `harness/kernel/effects/effects.ts`'s `EffectExecutor` calls
// on recovery. A fake `gh` answers `{issue,pr} view --json comments` with a
// fixed comment list, and the default branch's `vinaya.config.json` with
// `principals: ['daniboomerang']` — the Principal list the reconciler reads.
// ---------------------------------------------------------------------------

describe('reconcilePullRequestComment (security review, round 2, HIGH: principal-authored match only)', () => {
  let cwd: string
  let originalPath: string | undefined
  let commentsFile: string

  function writeComments(comments: { body: string; url?: string; author?: { login: string } }[]): void {
    writeFileSync(commentsFile, JSON.stringify({ comments }), 'utf8')
  }

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-reconcile-gh-comment-'))
    commentsFile = join(cwd, 'comments.json')
    writeComments([])

    const gh = join(cwd, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh
${PRINCIPALS_GH_LINE}
if [ "$1" = "issue" ] && [ "$2" = "view" ] && [ "$4" = "--json" ] && [ "$5" = "comments" ]; then
  cat "${commentsFile}"
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ] && [ "$4" = "--json" ] && [ "$5" = "comments" ]; then
  cat "${commentsFile}"
  exit 0
fi
echo "gh: not found" >&2
exit 1
`
    )
    execFileSync('chmod', ['+x', gh])

    originalPath = process.env.PATH
    process.env.PATH = `${cwd}:${process.env.PATH ?? ''}`
  })

  afterEach(() => {
    process.env.PATH = originalPath
    rmSync(cwd, { recursive: true, force: true })
  })

  const trustedAuthor = () => (login: string | null) => login === 'daniboomerang'
  const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('the body') }

  it('confirms a digest match authored by an allowlisted principal', () => {
    writeComments([{ body: 'the body', url: 'https://example.com/c/1', author: { login: 'daniboomerang' } }])
    const result = reconcilePullRequestComment('1', trustedAuthor)(identity)
    expect(result).toEqual({ outcome: 'confirmed', url: 'https://example.com/c/1' })
  })

  it('does NOT confirm a byte-identical body authored by a non-principal — a spoofed comment is not evidence the real post landed', () => {
    writeComments([{ body: 'the body', url: 'https://example.com/c/1', author: { login: 'some-other-commenter' } }])
    const result = reconcilePullRequestComment('1', trustedAuthor)(identity)
    expect(result).toEqual({ outcome: 'absent' })
  })

  it('does NOT confirm a digest match with no author at all', () => {
    writeComments([{ body: 'the body', url: 'https://example.com/c/1' }])
    const result = reconcilePullRequestComment('1', trustedAuthor)(identity)
    expect(result).toEqual({ outcome: 'absent' })
  })

  it('reports absent when a successful read carries no matching principal-authored body', () => {
    writeComments([{ body: 'a different body', author: { login: 'daniboomerang' } }])
    const result = reconcilePullRequestComment('1', trustedAuthor)(identity)
    expect(result).toEqual({ outcome: 'absent' })
  })

  it('reports ambiguous, never absent, when gh itself fails', () => {
    const gh = join(cwd, 'gh')
    writeFileSync(gh, `#!/bin/sh\necho "gh: network unreachable" >&2\nexit 1\n`)
    execFileSync('chmod', ['+x', gh])
    const result = reconcilePullRequestComment('1', trustedAuthor)(identity)
    expect(result.outcome).toBe('ambiguous')
  })

  it('reports ambiguous, never absent, when the JSON does not parse', () => {
    writeFileSync(commentsFile, 'not json', 'utf8')
    const result = reconcilePullRequestComment('1', trustedAuthor)(identity)
    expect(result.outcome).toBe('ambiguous')
  })
})

// ---------------------------------------------------------------------------
// task driver-lifecycle-v1/5 — `runBodyChecks` excludes a `principalOwed`
// check's failure from the body-write refusal decision ONLY when every error
// it reported is `pending: true`, matching `isRunFailed`'s
// (`commands/check.ts`) own rule exactly. `refuse()` calls `process.exit(1)`
// directly (see the comment above the O1 describe block in
// `tests/forge-write.test.ts`), so the refusal path is exercised as a real
// subprocess — `vinaya pr edit <n> --validate-only` — never in-process. A
// fake `gh` answers the one `gh pr view` call `pr edit` makes; a
// config-registered fixture check (`fake-principal-owed-check.cjs`) stands in
// for `test-plan`'s real pending/structural distinction, driven by a marker
// in the body so the three outcomes (pending-only, structural, mixed) are
// each independently reproducible without a live PR.
// ---------------------------------------------------------------------------

describe("runBodyChecks — a principalOwed check's pending-only failure never refuses (O1/O2)", () => {
  let cwd: string
  let bodyPath: string

  function bodyWithCase(marker: string): string {
    return ['**Project:** cli', '', '## Fixture case', '', marker, ''].join('\n')
  }

  function writeVinayaConfig(): void {
    writeFileSync(
      join(cwd, 'vinaya.config.json'),
      JSON.stringify({
        briefSchema: { pr: { sections: [] } },
        checks: {
          'fixture/principal-owed': {
            run: 'node',
            args: [FAKE_PRINCIPAL_OWED_CHECK, 'fixture/principal-owed'],
            scope: 'full',
            validates: 'body',
            principalOwed: true,
            env: { PR_BODY: { optional: true } }
          },
          // The same fixture binary, registered WITHOUT `principalOwed` —
          // standing in for `principal-test-plan-wait`, whose every error is
          // `pending: true` and which must never carry that flag (it would
          // turn its own red green at the gate). Driven by the fixture's
          // `CASE_UNFLAGGED_*` marker family, so the entry above stays
          // passing for these bodies and vice versa (the fixture reads its own
          // name from `argv[2]` to keep the two entries from ever reporting on
          // one body together).
          'fixture/unflagged-wait': {
            run: 'node',
            args: [FAKE_PRINCIPAL_OWED_CHECK, 'fixture/unflagged-wait'],
            scope: 'full',
            validates: 'body',
            env: { PR_BODY: { optional: true } }
          }
        }
      }),
      'utf8'
    )
  }

  function writeFakeGh(): void {
    const gh = join(cwd, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  echo '{"headRefName":"fix/fixture","files":[]}'
  exit 0
fi
exit 1
`
    )
    execFileSync('chmod', ['+x', gh])
  }

  function runPrEdit(): { status: number; stderr: string } {
    try {
      execFileSync(
        'bun',
        programCommandLine(['pr', 'edit', 'one', '--validate-only', '--body-file', bodyPath]) as string[],
        {
          cwd,
          encoding: 'utf8',
          env: { ...process.env, PATH: `${cwd}:${process.env.PATH ?? ''}` },
          stdio: ['ignore', 'pipe', 'pipe']
        }
      )
      return { status: 0, stderr: '' }
    } catch (e) {
      const err = e as { status?: number; stderr?: string }
      return { status: err.status ?? 1, stderr: String(err.stderr ?? '') }
    }
  }

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-body-checks-principal-owed-'))
    writeVinayaConfig()
    writeFakeGh()
    bodyPath = join(cwd, 'pr-body.md')
  })

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  it('does not refuse when the only failure is a principalOwed check reporting all-pending errors (O1)', () => {
    writeFileSync(bodyPath, bodyWithCase('CASE_PENDING_ONLY'), 'utf8')
    const r = runPrEdit()
    expect(r.status).toBe(0)
  })

  it('still refuses a structural failure on the same principalOwed check — no pending errors at all (O2)', () => {
    writeFileSync(bodyPath, bodyWithCase('CASE_STRUCTURAL'), 'utf8')
    const r = runPrEdit()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('"check":"fixture/principal-owed"')
  })

  it('still refuses when the same principalOwed check reports a mix of pending and non-pending errors (O2)', () => {
    writeFileSync(bodyPath, bodyWithCase('CASE_MIXED'), 'utf8')
    const r = runPrEdit()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('"check":"fixture/principal-owed"')
  })

  // -------------------------------------------------------------------------
  // The write path's exclusion reads `CheckError.pending` alone
  // (`isPendingOnlyFailure`), never the `principalOwed` spec flag — so a check
  // that reports a wait state but must KEEP making a run red (the real one:
  // `principal-test-plan-wait`) does not refuse a body write either. Same
  // harness, same fixture binary, one config entry without the flag.
  // -------------------------------------------------------------------------

  it('does not refuse an all-pending failure on a check that is NOT principalOwed (O1)', () => {
    writeFileSync(bodyPath, bodyWithCase('CASE_UNFLAGGED_PENDING_ONLY'), 'utf8')
    const r = runPrEdit()
    expect(r.status).toBe(0)
  })

  it('still refuses a structural failure on that same unflagged check — no pending errors at all (O3)', () => {
    writeFileSync(bodyPath, bodyWithCase('CASE_UNFLAGGED_STRUCTURAL'), 'utf8')
    const r = runPrEdit()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('"check":"fixture/unflagged-wait"')
  })

  it('still refuses when that same unflagged check reports a mix of pending and non-pending errors (O3)', () => {
    writeFileSync(bodyPath, bodyWithCase('CASE_UNFLAGGED_MIXED'), 'utf8')
    const r = runPrEdit()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('"check":"fixture/unflagged-wait"')
  })

  // Boundary guard, not this rule's behavior: `collectBodyCheckErrors`
  // aggregates emitted `CheckError`s, so a check that fails emitting none
  // (a timeout, a malformed stderr) contributes no finding and lets the write
  // through — pre-existing, true before the exclusion rule existed, recorded
  // here so a future change to the rule cannot be mistaken for its cause.
  it('surfaces no finding for a check that fails emitting no error at all — pre-existing, not the exclusion rule', () => {
    writeFileSync(bodyPath, bodyWithCase('CASE_UNFLAGGED_SILENT_FAILURE'), 'utf8')
    const r = runPrEdit()
    expect(r.status).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// The rule itself, against the REAL wait-state check's REAL errors: the
// `pr edit` harness above can only reach `principal-test-plan-wait` through a
// live PR (it is `requiresOpenPr`, so `--validate-only`'s `localOnly` run
// skips it), and the production incident this closes was exactly that check
// refusing `vinaya pr report --push`. `buildPrincipalTestPlanWaitErrors` is
// the same function its bin calls, so this binds the real errors to the real
// exclusion predicate with no fixture standing in for either half.
// ---------------------------------------------------------------------------

describe('isPendingOnlyFailure — the real principal wait state never refuses a body write (O1/O3)', () => {
  const BODY_WITH_UNTICKED_PRINCIPAL = [
    'Closes #1',
    '',
    '## Test Plan',
    '',
    '- [x] [agent] `bun test` → 0 fail',
    '- [ ] [principal] Open the PR in a signed-in browser and confirm the block reads fresh',
    ''
  ].join('\n')

  it("excludes principal-test-plan-wait's own errors — every one of them is pending", () => {
    const errors = buildPrincipalTestPlanWaitErrors(BODY_WITH_UNTICKED_PRINCIPAL, 'task/x')
    expect(errors.length).toBeGreaterThan(0)
    expect(errors.every((e) => e.pending === true)).toBe(true)
    expect(isPendingOnlyFailure(errors)).toBe(true)
  })

  it('never excludes an empty error list — a check that failed silently still refuses', () => {
    expect(isPendingOnlyFailure([])).toBe(false)
  })

  it('never excludes a mix of pending and non-pending errors', () => {
    const pendingError = buildPrincipalTestPlanWaitErrors(BODY_WITH_UNTICKED_PRINCIPAL, 'task/x')[0] as CheckError
    const structural: CheckError = {
      schema: CHECK_SCHEMA_VERSION,
      check: pendingError.check,
      severity: 'error',
      message: 'structural failure on the same check',
      agent_recovery_prompt: 'fix the body'
    }
    expect(isPendingOnlyFailure([pendingError, structural])).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The tree-side halves of the forced-companion rules: which files really
// import a Boundary-pinned module, and whether a token already exists in the
// tree. Both run against a fixture git tree built here, never this
// repository's own — a real import moving must not be able to flip a case.
// ---------------------------------------------------------------------------

describe('readPinnedFileImporters — path-exact, not basename-exact', () => {
  let fixture: string

  const write = (path: string, content: string) => {
    const full = join(fixture, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'vinaya-importers-'))
    execFileSync('git', ['init', '-q'], { cwd: fixture })
    write('packages/core/src/gate.ts', 'export const gate = 1\n')
    write('packages/core/src/index.ts', "export { gate } from './gate'\n")
    write('apps/cli/src/commands/issue.ts', "import { gate } from '../../../../packages/core/src/gate'\n")
    // Same basename, different file — a basename-only match would call every
    // importer of THIS one an importer of the pinned file above.
    write('apps/cli/src/lib/gate.ts', 'export const other = 2\n')
    write('apps/cli/src/lib/user.ts', "import { other } from './gate'\n")
    // Not a module at all: its importers are never imports of it.
    write('apps/cli/specs/gate.md', '# gate\n')
    // A non-TypeScript module, imported only from another non-TypeScript one —
    // invisible while the search pathspec was narrower than the extensions a
    // pinned file may carry.
    write('packages/core/src/legacy.mjs', 'export const legacy = 3\n')
    write('packages/core/scripts/run.mjs', "import { legacy } from '../src/legacy.mjs'\n")
    // A basename carrying its own dot.
    write('packages/core/src/config.schema.ts', 'export const schema = 4\n')
    write('apps/cli/src/commands/read.ts', "import { schema } from '../../../../packages/core/src/config.schema'\n")
    // An ordinary English word a command could be named after, and a longer
    // flag a shorter one must not be excused by.
    write('packages/core/src/fsops.ts', "import { rename } from 'node:fs/promises'\nexport { rename }\n")
    write('apps/cli/src/commands/deep.ts', "export const FLAGS = ['--deeper']\n")
    // A dotted token this tree already spells out — code that exists, never a key a task introduces.
    write('apps/cli/src/lib/settings.ts', 'export const retries = settings.retries\n')
    // Readers that name a pinned file by path string, which no import specifier shows.
    write('apps/cli/specs/mirror.md', '# mirror\n')
    write(
      'apps/cli/src/lib/mirror-read.ts',
      "const text = readFileSync(join(root, 'apps/cli/specs/mirror.md'), 'utf8')\n"
    )
    write(
      'apps/cli/src/lib/mirror-relative.ts',
      "const text = readFileSync(join(__dirname, '../../specs/mirror.md'), 'utf8')\n"
    )
    write('apps/cli/src/lib/mirror-comment.ts', '// see apps/cli/specs/mirror.md\nexport const x = 1\n')
    write('apps/cli/src/lib/mirror-other.ts', "const text = readFileSync(join(root, 'docs/specs/mirror.md'), 'utf8')\n")
    write('apps/cli/src/lib/mirror-prose.ts', "export const NOTE = 'Reads `apps/cli/specs/mirror.md` when present'\n")
    write('harness/processes/vinaya-strict/fixtures/mirror-fixture.ts', "export const f = 'apps/cli/specs/mirror.md'\n")
    execFileSync('git', ['add', '-A'], { cwd: fixture })
    execFileSync('git', ['-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-qm', 'fixture'], { cwd: fixture })
  })

  afterEach(() => {
    rmSync(fixture, { recursive: true, force: true })
  })

  const bodyPinning = (path: string) =>
    [
      "## Planner's rationale",
      '',
      `**Boundary** — In: the gate. Pinned files: \`${path}\`. Out: nothing else.`,
      '',
      '## Objectives',
      '',
      'O1. The gate refuses the body.',
      '',
      '## Surface',
      '',
      'in: packages/core/src',
      'out: apps/log-server'
    ].join('\n')

  it('names only the importers whose specifier resolves to the pinned file', () => {
    const result = readPinnedFileImporters(bodyPinning('packages/core/src/gate.ts'), fixture)
    expect(result).toEqual([
      {
        file: 'packages/core/src/gate.ts',
        importers: ['apps/cli/src/commands/issue.ts', 'packages/core/src/index.ts']
      }
    ])
  })

  it('searches every importable extension, not only TypeScript', () => {
    expect(readPinnedFileImporters(bodyPinning('packages/core/src/legacy.mjs'), fixture)).toEqual([
      { file: 'packages/core/src/legacy.mjs', importers: ['packages/core/scripts/run.mjs'] }
    ])
  })

  it('resolves a pinned file whose own basename carries a dot', () => {
    expect(readPinnedFileImporters(bodyPinning('packages/core/src/config.schema.ts'), fixture)).toEqual([
      { file: 'packages/core/src/config.schema.ts', importers: ['apps/cli/src/commands/read.ts'] }
    ])
  })

  it('finds no importer for a pinned file that is not an importable module', () => {
    expect(readPinnedFileImporters(bodyPinning('apps/cli/specs/gate.md'), fixture)).toEqual([
      { file: 'apps/cli/specs/gate.md', importers: [] }
    ])
  })

  it('counts a file that reads a pinned specification by path string, and ignores comments, fixtures and other paths', () => {
    expect(readPinnedFileImporters(bodyPinning('apps/cli/specs/mirror.md'), fixture)).toEqual([
      {
        file: 'apps/cli/specs/mirror.md',
        importers: ['apps/cli/src/lib/mirror-read.ts', 'apps/cli/src/lib/mirror-relative.ts']
      }
    ])
  })

  it('is dormant outside a git repository', () => {
    expect(readPinnedFileImporters(bodyPinning('packages/core/src/gate.ts'), '')).toEqual([])
  })

  it('answers tokenExistsInTree from that same tree, and false everywhere outside a repository', () => {
    const inTree = tokenExistsInTree(fixture)
    expect(inTree('export const gate')).toBe(true)
    expect(inTree('--never-shipped')).toBe(false)
    expect(tokenExistsInTree('')('export const gate')).toBe(false)
  })

  // The rules' own refusals, run against the REAL tree probe rather than a
  // stub — the arrangement where a tree answer can suppress a refusal, and so
  // the only one that proves it cannot suppress the wrong ones.
  const commandReference = {
    file: 'harness/processes/vinaya-strict/integration/commands.ts',
    binary: 'vinaya',
    commands: [
      { name: 'issue create', flags: ['--body-file'], needs: ['forge'] },
      { name: 'check', flags: ['--all', '--deeper'], needs: [] }
    ],
    text: ''
  }
  const objective = (text: string) =>
    [
      "## Planner's rationale",
      '',
      '**Boundary** — In: the gate. Out: nothing else.',
      '',
      '## Objectives',
      '',
      `O1. ${text}`,
      '',
      '## Surface',
      '',
      'in: packages/core/src',
      'out: apps/log-server',
      '',
      '## Parts',
      '',
      'Part 1 (O1) — the new thing happens.'
    ].join('\n')

  it('refuses an introduced command even though its own word is all over the tree', () => {
    const result = checkIntroducedCommandsCovered(
      objective('`vinaya issue rename` renames the Issue.'),
      commandReference,
      tokenExistsInTree(fixture)
    )
    expect(tokenExistsInTree(fixture)('rename')).toBe(true)
    expect(result.status).toBe('fail')
    expect(result.errors[0]).toContain('`vinaya issue rename`')
    expect(result.errors[0]).toContain('Add `harness/processes/vinaya-strict/integration` to `in:`')
  })

  it('refuses a brand-new configuration key the tree has never carried, in any wording', () => {
    const configReference = {
      files: [
        'harness/processes/vinaya-strict/integration/config-reference.ts',
        'harness/processes/vinaya-strict/integration/config/compose.ts'
      ],
      keys: ['logs', 'reviewPolicy.maxRounds'],
      text: 'A folder (`logs.folder`) or a server (`logs.url`), never both.'
    }
    const inTree = tokenExistsInTree(fixture)
    for (const wording of [
      'Add a setting `telemetry.endpoint` for event routing.',
      'A new configuration key `telemetry.endpoint` names where events go.'
    ]) {
      const refused = checkIntroducedConfigKeysCovered(objective(wording), configReference, inTree)
      expect(refused.status).toBe('fail')
      expect(refused.errors[0]).toContain('`telemetry.endpoint`')
    }
    expect(inTree('telemetry.endpoint')).toBe(false)

    // A dotted token the fixture tree does spell out is code that exists, not a key this task introduces.
    expect(inTree('settings.retries')).toBe(true)
    expect(
      checkIntroducedConfigKeysCovered(
        objective('`settings.retries` already bounds the retry loop.'),
        configReference,
        inTree
      ).status
    ).toBe('pass')
  })

  it('refuses an introduced flag the tree does not carry, and excuses one it does', () => {
    const inTree = tokenExistsInTree(fixture)
    const refused = checkIntroducedCommandsCovered(
      objective('`vinaya check --deep` runs the slow lens.'),
      commandReference,
      inTree
    )
    expect(refused.status).toBe('fail')
    expect(refused.errors[0]).toContain('`--deep`')
    const excused = checkIntroducedCommandsCovered(
      objective('`vinaya check --other-shipped` runs the other lens.'),
      commandReference,
      () => true
    )
    expect(excused.status).toBe('pass')
  })

  it('matches a whole token, so a longer one in the tree never excuses a shorter one', () => {
    const inTree = tokenExistsInTree(fixture)
    expect(inTree('--deeper')).toBe(true)
    expect(inTree('--deep')).toBe(false)
  })

  it('stops probing the tree past its cap, answering "already shipped" rather than refusing', () => {
    const inTree = tokenExistsInTree(fixture)
    const answers = Array.from({ length: 60 }, (_, i) => inTree(`--absent-flag-${i}`))
    // Under the cap the tree's real answer comes back; past it the cheap,
    // refuses-nothing one does, so a flooded body costs a bounded number of greps.
    expect(answers[0]).toBe(false)
    expect(answers[answers.length - 1]).toBe(true)
    expect(answers.filter((answer) => answer === false).length).toBe(40)
  })
})

// ---------------------------------------------------------------------------
// #854 — `upsertDeferredFindingsIssue`: one backlog Issue per pull request for
// the findings a round set aside, found by a body marker naming the pull
// request (never by title), idempotent on a republish (O2).
// ---------------------------------------------------------------------------

/** An in-memory tracker that records each write made to it. */
function recordingTracker(options: MemoryTrackerOptions = {}) {
  // GitHub's references are numbers, which the published summary links by.
  const memory = createMemoryTracker({ reference: (_kind, sequence) => String(4241 + sequence), ...options })
  const writes: string[] = []
  const tracker: Tracker = {
    ...memory,
    ensureLabel: async (label) => {
      const known = (await memory.listLabels()).some((l) => l.name === label.name)
      if (!known) writes.push(`label ${label.name} ${label.color} ${label.description}`)
      return memory.ensureLabel(label)
    },
    createTask: (task) => {
      writes.push(`create ${(task.labels ?? []).join(',')}`)
      return memory.createTask(task)
    },
    updateTask: (ref, update) => {
      writes.push(`update ${ref} ${Object.keys(update).join(',')}`)
      return memory.updateTask(ref, update)
    }
  }
  const source = async () => tracker
  const issues = () => memory.listTasks({ state: 'all' })
  return { memory, source, writes, issues }
}

const OUTSIDE = {
  round: 1,
  reviewer: 'reviewer',
  severity: 'MAJOR',
  location: 'x.ts:1',
  reason: 'outside-surface' as const,
  description: 'outside description'
}
const UNCHANGED = {
  round: 2,
  reviewer: 'security',
  severity: 'MEDIUM',
  location: 'y.ts:2',
  reason: 'unchanged-line' as const,
  description: 'unchanged description'
}

describe('upsertDeferredFindingsIssue — one deferred findings tracking Issue per pull request', () => {
  const creations = (writes: string[]) => writes.filter((w) => w.startsWith('create '))

  it('creates the deferred findings Issue listing each finding, labelled and marked, when none exists (O1)', async () => {
    const forge = recordingTracker()
    const ref = await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE, UNCHANGED] }, forge.source)
    const issues = await forge.issues()
    expect(issues.map((i) => Number(i.ref))).toEqual([ref.issue])
    const body = issues[0]!.body ?? ''
    // The marker names the pull request, and every finding is listed with its
    // reviewer, severity, `file:line` and reason (the shared reason wording).
    expect(body).toContain(deferredFindingsMarker(55))
    expect(body).toContain('- round 1 — reviewer — MAJOR x.ts:1 — outside the Surface — outside description')
    expect(body).toContain('- round 2 — security — MEDIUM y.ts:2 — unchanged line — unchanged description')
    // Fixed backlog label, no tranche label, so no plan gate applies.
    expect(issues[0]!.labels).toEqual([DEFERRED_FINDINGS_LABEL])
  })

  it('updates the SAME deferred findings Issue on a republish, never a second (O2)', async () => {
    const forge = recordingTracker()
    const first = await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)
    const second = await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE, UNCHANGED] }, forge.source)
    expect(second.issue).toBe(first.issue)
    expect(creations(forge.writes)).toHaveLength(1)
    const issues = await forge.issues()
    expect(issues).toHaveLength(1)
    expect(issues[0]!.body).toContain('y.ts:2')
  })

  it('a deferred findings Issue under the retired marker spelling stays the one tracker', async () => {
    const forge = recordingTracker()
    const old = await forge.memory.createTask({
      title: 'old',
      body: `<!-- ${DEFERRED_FINDINGS_MARKER.old}:pr-55 -->\n\n- round 1 — reviewer — MAJOR x.ts:1 — old`,
      labels: [DEFERRED_FINDINGS_LABEL]
    })
    const ref = await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)
    expect(ref.issue).toBe(Number(old.ref))
    expect(creations(forge.writes)).toEqual([])
    const issues = await forge.issues()
    expect(issues[0]!.body!.split('\n')[0]).toBe(deferredFindingsMarker(55))
    expect(deferredFindingsMarker(55)).toBe(`<!-- ${DEFERRED_FINDINGS_MARKER.current}:pr-55 -->`)
  })

  it('finds its deferred findings Issue by marker, not title — a different PR opens its own (O2)', async () => {
    const forge = recordingTracker()
    await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)
    await upsertDeferredFindingsIssue({ prNumber: 66, entries: [OUTSIDE] }, forge.source)
    const issues = await forge.issues()
    expect(issues).toHaveLength(2)
    expect(issues[0]!.body).toContain(deferredFindingsMarker(55))
    expect(issues[1]!.body).toContain(deferredFindingsMarker(66))
  })

  it('an identical deferred set writes nothing on a republish', async () => {
    const forge = recordingTracker()
    await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)
    const before = forge.writes.length
    await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)
    expect(forge.writes.slice(before)).toEqual([])
  })

  it('reopens a closed deferred findings Issue before updating it', async () => {
    const forge = recordingTracker()
    const first = await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)
    await forge.memory.updateTask(String(first.issue), { state: 'closed' })
    const before = forge.writes.length
    await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE, UNCHANGED] }, forge.source)
    expect(forge.writes.slice(before)).toEqual([`update ${first.issue} state`, `update ${first.issue} body`])
    expect((await forge.issues())[0]!.state).toBe('open')
  })

  it('finds a deferred findings Issue beyond the first page of its label and writes nothing', async () => {
    const row = (number: number, body: string) => ({
      number,
      title: `t${number}`,
      body,
      state: 'open',
      labels: [{ name: DEFERRED_FINDINGS_LABEL }],
      html_url: `https://github.com/o/r/issues/${number}`,
      created_at: '2026-10-18T09:00:00Z',
      updated_at: '2026-10-18T09:00:00Z'
    })
    const marked = renderDeferredFindingsIssueBody(55, [OUTSIDE])
    const requests: string[] = []
    const tracker = createGitHubTracker({
      repository: 'o/r',
      runner: async (args) => {
        requests.push(args.join(' '))
        const path = args[1] ?? ''
        if (path === 'repos/o/r/labels/vinaya%2Fdeferred') return JSON.stringify({ name: DEFERRED_FINDINGS_LABEL })
        if (!path.startsWith('repos/o/r/issues?state=all&labels=')) throw new Error(`unexpected request: ${path}`)
        const page = Number(/[?&]page=(\d+)/.exec(path)?.[1])
        const rows = page === 1 ? Array.from({ length: 100 }, (_, i) => row(1000 + i, 'unrelated')) : [row(7, marked)]
        return JSON.stringify(rows)
      }
    })
    const ref = await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, async () => tracker)
    expect(ref.issue).toBe(7)
    expect(requests).toHaveLength(3)
    expect(requests.some((r) => r.includes('POST') || r.includes('PATCH'))).toBe(false)
  })

  it('creates the fixed deferred findings label when it is missing, then the Issue', async () => {
    const forge = recordingTracker()
    await upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)
    expect(forge.writes).toEqual([
      `label ${DEFERRED_FINDINGS_LABEL} BFD4F2 Findings a review round set aside rather than let block`,
      `create ${DEFERRED_FINDINGS_LABEL}`
    ])
  })

  it('reports a failed deferred findings read and creates nothing', async () => {
    const forge = recordingTracker({ faults: { listTasks: 'gh: Server Error (HTTP 500)' } })
    await expect(upsertDeferredFindingsIssue({ prNumber: 55, entries: [OUTSIDE] }, forge.source)).rejects.toThrow(
      'HTTP 500'
    )
    expect(creations(forge.writes)).toEqual([])
  })

  it('renders `(no location)` for a finding that carried none', () => {
    const body = renderDeferredFindingsIssueBody(7, [
      {
        round: 1,
        reviewer: 'reviewer',
        severity: 'BLOCKER',
        location: '',
        reason: 'outside-surface',
        description: 'description without a location'
      }
    ])
    expect(body).toContain(
      '- round 1 — reviewer — BLOCKER (no location) — outside the Surface — description without a location'
    )
  })
})

describe('readPinnedFileImporters — through a workspace package name', () => {
  let fixture: string

  const write = (path: string, content: string) => {
    const full = join(fixture, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'vinaya-pkg-importers-'))
    execFileSync('git', ['init', '-q'], { cwd: fixture })
    write('packages/core/package.json', JSON.stringify({ name: '@fx/core', main: './src/index.ts' }))
    write(
      'packages/core/src/gate.ts',
      'export const gate = 1\nexport function check(): void {}\nexport type GateKind = string\n'
    )
    write('packages/core/src/other.ts', 'export const other = 2\n')
    write(
      'packages/core/src/index.ts',
      "export { gate, check as gateCheck } from './gate'\nexport type { GateKind } from './gate'\nexport * from './other'\n"
    )
    // Named binding, multi-line, from the package name.
    write('apps/cli/src/uses-gate.ts', "import {\n  other,\n  gate\n} from '@fx/core'\n")
    // An alias in the index matches by its alias; the original name is `check`.
    write('apps/cli/src/uses-alias.ts', "import { gateCheck } from '@fx/core'\n")
    // A type-only import is still an import.
    write('apps/cli/src/uses-type.ts', "import type { GateKind } from '@fx/core'\n")
    // Same package, only a binding the pinned module does not export.
    write('apps/cli/src/uses-other.ts', "import { other } from '@fx/core'\n")
    // Namespace import names no binding.
    write('apps/cli/src/uses-namespace.ts', "import * as core from '@fx/core'\n")
    // A package subpath whose exports target is a module itself, with a default-plus-named import.
    write('packages/sub/package.json', JSON.stringify({ name: '@fx/sub', exports: { './leaf': './src/leaf.ts' } }))
    write('packages/sub/src/leaf.ts', 'export const leaf = 1\n')
    write('apps/cli/src/uses-leaf.ts', "import dflt, { leaf } from '@fx/sub/leaf'\n")
    write('apps/cli/src/relative.ts', "import { gate } from '../../../packages/core/src/gate'\n")
    execFileSync('git', ['add', '-A'], { cwd: fixture })
    execFileSync('git', ['-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-qm', 'fixture'], { cwd: fixture })
  })

  afterEach(() => {
    rmSync(fixture, { recursive: true, force: true })
  })

  const bodyPinning = (path: string) =>
    [
      "## Planner's rationale",
      '',
      `**Boundary** — In: the gate. Pinned files: \`${path}\`. Out: nothing else.`,
      '',
      '## Objectives',
      '',
      'O1. The gate refuses the body.',
      '',
      '## Surface',
      '',
      'in: packages/core/src',
      'out: apps/log-server'
    ].join('\n')

  it('lists a file importing a shared binding by the package name, and the relative importer as before', () => {
    const [result] = readPinnedFileImporters(bodyPinning('packages/core/src/gate.ts'), fixture)
    expect(result?.importers).toEqual([
      'apps/cli/src/relative.ts',
      'apps/cli/src/uses-alias.ts',
      'apps/cli/src/uses-gate.ts',
      'apps/cli/src/uses-type.ts',
      'packages/core/src/index.ts'
    ])
  })

  it('does not list a file importing from the package only bindings the pinned module does not export', () => {
    const [result] = readPinnedFileImporters(bodyPinning('packages/core/src/gate.ts'), fixture)
    expect(result?.importers).not.toContain('apps/cli/src/uses-other.ts')
    expect(result?.importers).not.toContain('apps/cli/src/uses-namespace.ts')
  })

  it("resolves an `export *` re-export through the pinned module's own exports", () => {
    const [result] = readPinnedFileImporters(bodyPinning('packages/core/src/other.ts'), fixture)
    expect(result?.importers).toEqual([
      'apps/cli/src/uses-gate.ts',
      'apps/cli/src/uses-other.ts',
      'packages/core/src/index.ts'
    ])
  })

  it('lists a caller of a package subpath that targets the pinned module itself', () => {
    const [result] = readPinnedFileImporters(bodyPinning('packages/sub/src/leaf.ts'), fixture)
    expect(result?.importers).toEqual(['apps/cli/src/uses-leaf.ts'])
  })
})

// ---------------------------------------------------------------------------
// The Milestone-attach rule runs on the edit path only. The registry runner is
// a spy so the test reads exactly the two Milestone inputs it receives; the
// real rule is then applied to them with `checkMilestoneAttach`.
// ---------------------------------------------------------------------------
describe('the write gate decides a collision by shared pinned files alone, in one Milestone or none', () => {
  const LABELS = ['vinaya/tranche:shared-v1', 'vinaya/type:fix']
  const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']

  let cwd: string
  let originalCwd: string
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-collision-rule-'))
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ briefSchema: { issue: { sections: [] } } }), 'utf8')
    mkdirSync(join(cwd, 'src', 'sub'), { recursive: true })
    for (const f of [...FILES, 'src/sub/e.ts']) writeFileSync(join(cwd, f), 'export {}\n')
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })
    originalCwd = process.cwd()
    process.chdir(cwd)
  })
  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  // Both Issues declare a Surface folder the other's covers: `src` and its subfolder `src/sub`.
  const body = (surfaceIn: string, pins: string[], conflictsWith = '—') =>
    [
      '## Surface',
      '',
      `in: ${surfaceIn}`,
      'out: —',
      '',
      "## Task Issue — Planner's rationale",
      '',
      `**Boundary** — Pinned files: ${pins.map((p) => `\`${p}\``).join(', ')}. Out: nothing.`,
      '',
      `**Dependency rationale** — \`Depends-on: —\`; \`Conflicts-with: ${conflictsWith}\`.`
    ].join('\n')

  const OTHER = 900
  const collisionsFor = async (
    pins: string[],
    otherPins: string[],
    source: MilestoneSource | undefined,
    conflictsWith?: string
  ) => {
    const other = { number: OTHER, body: body('src', otherPins), labels: LABELS.map((name) => ({ name })) }
    const deps: TaskIssueValidationDeps = {
      computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
      runIssueChecks: async () => [],
      readIssueMilestone: () => ({ ok: false }),
      readMilestoneTranches: async () => ({ ok: true, tranches: ['shared-v1'] }),
      fetchPeers: (scope, subject, tracked) => ({
        ok: true,
        value: { peers: buildCollisionPeers(scope, subject, [other], [], tracked, null), capHit: false }
      })
    }
    const { errors } = await collectTaskIssueErrors(
      body('src/sub', pins, conflictsWith),
      '[shared-v1] 2 — Fix(cli): the subject',
      LABELS,
      'retry',
      null,
      source,
      deps
    )
    return {
      refusals: errors.filter((e) => e.severity !== 'warning' && e.message.includes('file collision')),
      warnings: errors.filter((e) => e.severity === 'warning' && e.message.includes('file collision')),
      folder: errors.filter((e) => e.message.includes('Surface overlap'))
    }
  }

  const IN_ONE_MILESTONE: MilestoneSource = { kind: 'create', ghArgs: ['--milestone', 'Shared goal'] }

  for (const [where, source] of [
    ['in one Milestone', IN_ONE_MILESTONE],
    ['with no Milestone', undefined]
  ] as const) {
    it(`${where}: two shared files pass with a parallel warning and no folder finding`, async () => {
      const r = await collisionsFor(
        ['src/a.ts', 'src/b.ts', 'src/sub/e.ts'],
        ['src/a.ts', 'src/b.ts', 'src/d.ts'],
        source
      )
      expect(r.refusals).toEqual([])
      expect(r.warnings).toHaveLength(1)
      expect(r.warnings[0]?.message).toContain(`task Issue #${OTHER}`)
      expect(r.folder).toEqual([])
    })

    it(`${where}: three shared files without an edge are refused, and a declared edge lets them through`, async () => {
      const r = await collisionsFor(['src/a.ts', 'src/b.ts', 'src/c.ts'], ['src/a.ts', 'src/b.ts', 'src/c.ts'], source)
      expect(r.refusals).toHaveLength(1)
      expect(r.refusals[0]?.message).toContain(`task Issue #${OTHER}`)
      const declared = await collisionsFor(
        ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        source,
        `#${OTHER}`
      )
      expect(declared.refusals).toEqual([])
      expect(declared.warnings).toEqual([])
    })
  }
})

it('the Issue write gate reads Milestone tranches from the resolved repository', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vinaya-write-tranche-read-'))
  const oldPath = process.env.PATH
  const oldRepo = process.env.VINAYA_REPO
  const group = {
    number: 9,
    title: 'Shared goal',
    description: null,
    state: 'open',
    html_url: 'https://github.com/acme/widgets/milestone/9'
  }
  const task = {
    number: 21,
    title: 'Other task',
    state: 'closed',
    labels: ['vinaya/tranche:sibling-v1'],
    milestone: group,
    html_url: 'https://github.com/acme/widgets/issues/21',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z'
  }
  try {
    writeFileSync(
      join(directory, 'gh'),
      [
        '#!/bin/sh',
        'case "$1 $2" in',
        `  'api repos/acme/widgets/milestones?'*) printf '%s' '${JSON.stringify([group])}' ;;`,
        `  'api repos/acme/widgets/milestones/9') printf '%s' '${JSON.stringify(group)}' ;;`,
        `  'api repos/acme/widgets/issues?state=all&milestone=9&'*) printf '%s' '${JSON.stringify([task])}' ;;`,
        '  *) exit 1 ;;',
        'esac'
      ].join('\n'),
      { mode: 0o755 }
    )
    process.env.PATH = `${directory}:${oldPath ?? ''}`
    process.env.VINAYA_REPO = 'acme/widgets'
    resetResolveRepoCache()
    const { errors } = await collectTaskIssueErrors(
      '**Dependency rationale** — `Depends-on: 1`; `Conflicts-with: —`.',
      '[own-v1] 2 — Fix(cli): Task',
      ['vinaya/tranche:own-v1', 'vinaya/type:fix'],
      'retry',
      null,
      { kind: 'create', ghArgs: ['--milestone', group.title] },
      {
        computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
        runIssueChecks: async () => [],
        fetchPeers: () => ({ ok: true, value: { peers: [], capHit: false } })
      }
    )
    const ambiguity = errors.find((error) => error.message.includes('sibling-v1'))
    expect(ambiguity?.message).toContain('own-v1')
    expect(ambiguity?.message).toContain('`1`')
  } finally {
    if (oldPath === undefined) delete process.env.PATH
    else process.env.PATH = oldPath
    if (oldRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = oldRepo
    resetResolveRepoCache()
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('collectTaskIssueErrors — an edge naming the task itself', () => {
  const LABELS = ['vinaya/tranche:shared-v1', 'vinaya/type:fix']
  const bodyOf = (depends: string, conflicts: string) =>
    [
      "## Task Issue — Planner's rationale",
      '',
      `**Dependency rationale** — \`Depends-on: ${depends}\`; \`Conflicts-with: ${conflicts}\`.`
    ].join('\n')
  const selfFindings = async (body: string, issueNumber: number | null) => {
    const deps: TaskIssueValidationDeps = {
      computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
      runIssueChecks: async () => [],
      readIssueMilestone: () => ({ ok: false }),
      readMilestoneTranches: async () => ({ ok: true, tranches: ['shared-v1'] })
    }
    const { errors } = await collectTaskIssueErrors(
      body,
      '[shared-v1] 2 — Fix(cli): the subject',
      LABELS,
      'retry',
      issueNumber,
      undefined,
      deps
    )
    return errors.filter((e) => e.message.includes('which is this task itself'))
  }

  it('refuses the Issue own number and the own task number, naming the edge and its field', async () => {
    const byIssue = await selfFindings(bodyOf('—', '#77'), 77)
    expect(byIssue).toHaveLength(1)
    expect(byIssue[0]?.message).toContain('Conflicts-with')
    expect(byIssue[0]?.message).toContain('#77')
    const byTask = await selfFindings(bodyOf('2', '—'), null)
    expect(byTask).toHaveLength(1)
    expect(byTask[0]?.message).toContain('Depends-on')
  })

  it('accepts edges naming only other tasks and Issues', async () => {
    expect(await selfFindings(bodyOf('1, #76', '3, other-v1 2'), 77)).toEqual([])
  })
})

describe('collectTaskIssueErrors — Milestone attach on edit', () => {
  const TASK_LABELS = ['vinaya/tranche:adopted-v1', 'vinaya/type:fix']
  const TARGET = 'Adopted tranche'
  // Shaped the way `milestone adopt` leaves the forge: legacy Milestone titled
  // with the slug is closed, the target is open and declares the intent line.
  const ADOPTED_MILESTONES = [
    { number: 1, title: 'adopted-v1', description: null, state: 'closed' as const },
    {
      number: 2,
      title: TARGET,
      description: '### Tranche intents\n\n- adopted-v1: ship the adopted work',
      state: 'open' as const
    }
  ]

  let cwd: string
  let originalCwd: string
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-milestone-attach-edit-'))
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ briefSchema: { issue: { sections: [] } } }), 'utf8')
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    writeFileSync(join(cwd, 'seed.txt'), '')
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })
    originalCwd = process.cwd()
    process.chdir(cwd)
  })
  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  async function run(
    source: Parameters<typeof collectTaskIssueErrors>[5],
    live: { ok: true; title: string | null } | { ok: false },
    resolved: string | null
  ) {
    const seen: Array<{ current: string | null; resolved: string | null }> = []
    const deps: TaskIssueValidationDeps = {
      computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
      runIssueChecks: async (input) => {
        seen.push({ current: input.currentMilestoneTitle, resolved: input.resolvedMilestoneTitle })
        return checkMilestoneAttach(input.labels, input.currentMilestoneTitle, input.resolvedMilestoneTitle).errors.map(
          (message) => ({
            schema: CHECK_SCHEMA_VERSION,
            check: 'issue-milestone-attach',
            severity: 'error' as const,
            message,
            agent_recovery_prompt: ''
          })
        )
      },
      readIssueMilestone: () => live,
      resolveLabelMilestone: () => resolved
    }
    const { errors } = await collectTaskIssueErrors('', 'Fix(cli): x', TASK_LABELS, 'retry', 7, source, deps)
    return { seen: seen[0], attach: errors.filter((e) => e.check === 'issue-milestone-attach') }
  }

  it('refuses an Issue in no Milestone, naming the target', async () => {
    const { attach } = await run({ kind: 'edit', issueRef: '7' }, { ok: true, title: null }, TARGET)
    expect(attach).toHaveLength(1)
    expect(attach[0]?.message).toContain(`"${TARGET}"`)
  })

  it('refuses an Issue in a different Milestone', async () => {
    const { attach } = await run({ kind: 'edit', issueRef: '7' }, { ok: true, title: 'Other' }, TARGET)
    expect(attach).toHaveLength(1)
  })

  it('passes an Issue already in the resolved Milestone', async () => {
    const { attach } = await run({ kind: 'edit', issueRef: '7' }, { ok: true, title: TARGET }, TARGET)
    expect(attach).toEqual([])
  })

  it('passes an edit that sets the resolved Milestone itself', async () => {
    const { attach, seen } = await run(
      { kind: 'edit', issueRef: '7', ghArgs: ['--milestone', TARGET] },
      { ok: true, title: null },
      TARGET
    )
    expect(attach).toEqual([])
    expect(seen?.current).toBe(TARGET)
  })

  it('passes a tranche with no open Milestone', async () => {
    const { attach } = await run({ kind: 'edit', issueRef: '7' }, { ok: true, title: null }, null)
    expect(attach).toEqual([])
  })

  it('stays dormant when the live Milestone read fails', async () => {
    const { attach, seen } = await run({ kind: 'edit', issueRef: '7' }, { ok: false }, TARGET)
    expect(attach).toEqual([])
    expect(seen?.resolved).toBeNull()
  })

  it('never runs the comparison on create', async () => {
    const { attach, seen } = await run({ kind: 'create', ghArgs: [] }, { ok: true, title: null }, TARGET)
    expect(attach).toEqual([])
    expect(seen).toEqual({ current: null, resolved: null })
  })

  it('an adopted tranche, Issue in the open target, passes with the real resolver', async () => {
    const target = resolveMilestoneAttachTarget(ADOPTED_MILESTONES, 'adopted-v1')
    expect(target?.title).toBe(TARGET)
    const { attach } = await run({ kind: 'edit', issueRef: '7' }, { ok: true, title: TARGET }, target?.title ?? null)
    expect(attach).toEqual([])
  })
})

/**
 * The forge write gate records every write it checks, refuses or makes through the Log: `log.forge.validated` when a
 * write passes the check, `log.forge.refused` with why when it refuses one, `log.forge.written` once the write is
 * made. Only the action, its target and the reason are recorded — never the body — and a write made outside any task
 * run carries this process's own run id.
 */
describe('the forge write gate records through the Log (O3)', () => {
  const BODY = 'a body that must never reach the Log: SECRET-BODY-TEXT'
  const write = (title: string) => ({
    body: BODY,
    title,
    sections: [],
    changedFiles: [],
    retryCommand: 'task_issue_create',
    branch: 'fix/some-change'
  })

  it('a passing write records validated, then written, naming the action and its target and nothing of the body', () => {
    const copy = isolatedLocalCopy()
    try {
      expect(validateForgeWrite(write('Fix(log): A passing title'))).toEqual([])
      recordForgeWritten({ action: 'issue create', target: 'https://example.test/issues/1' })
      const forge = copy.events().filter((e) => e.name.startsWith('vinaya.forge.'))
      expect(forge.map((e) => e.name)).toEqual(['vinaya.forge.validated', 'vinaya.forge.written'])
      for (const e of forge)
        expect(e.attributes).toMatchObject({
          'vinaya.outside.action': 'task_issue_create',
          'vinaya.outside.target': 'fix/some-change'
        })
      expect(JSON.stringify(copy.events())).not.toContain('SECRET-BODY-TEXT')
      expect(copy.earlierFormatFiles()).toEqual([])
    } finally {
      copy.restore()
    }
  })

  it('a refused write records refused with why, as the names of the checks that refused, and no validated record', () => {
    const copy = isolatedLocalCopy()
    try {
      const errors = validateForgeWrite(write('not a valid title'))
      expect(errors.length).toBeGreaterThan(0)
      const outcome = captureRefusalSync(() => refuse(errors))
      expect(outcome.ok).toBe(false)
      const forge = copy.events().filter((e) => e.name.startsWith('vinaya.forge.'))
      expect(forge.map((e) => e.name)).toEqual(['vinaya.forge.refused'])
      expect(forge[0]?.attributes).toMatchObject({
        'vinaya.outside.action': 'task_issue_create',
        'vinaya.outside.target': 'fix/some-change',
        'vinaya.reason': 'forge-title'
      })
      expect(JSON.stringify(copy.events())).not.toContain('SECRET-BODY-TEXT')
    } finally {
      copy.restore()
    }
  })

  it("a write made outside any task run carries this process's own run id", () => {
    const copy = isolatedLocalCopy()
    try {
      validateForgeWrite(write('Fix(log): A passing title'))
      const files = copy.copyFiles().filter((f) => f.endsWith('.logs.jsonl'))
      expect(files.length).toBeGreaterThan(0)
      for (const file of files) expect(file.split('~')[0]).toBe(currentRunId())
    } finally {
      copy.restore()
    }
  })

  it('a Log that cannot be written never changes what the gate answers', () => {
    const copy = isolatedLocalCopy()
    try {
      // The runtime directory is a file, so nothing can be written under it.
      rmSync(copy.runtimeDir, { recursive: true, force: true })
      writeFileSync(copy.runtimeDir, 'not a directory')
      expect(validateForgeWrite(write('Fix(log): A passing title'))).toEqual([])
      expect(captureRefusalSync(() => refuse(validateForgeWrite(write('not a valid title')))).ok).toBe(false)
    } finally {
      copy.restore()
    }
  })
})

// ---------------------------------------------------------------------------
// The Data sources field: per objective, the files its input is read from and
// written to. Optional at the write gate; each entry is checked against the
// objectives, the Surface and the tree.
// ---------------------------------------------------------------------------

describe('the Data sources field at Issue write', () => {
  const READ_FILE = 'apps/demo/src/read.ts'
  const NEW_FILE = 'apps/demo/src/created.ts'

  const issueBody = (dataSources: string | null): string =>
    [
      '## Objectives',
      '',
      'O1. The demo reads its input.',
      'O2. The demo writes its output.',
      '',
      '## Surface',
      '',
      'in: apps/demo/src',
      'out: —',
      '',
      `**Boundary** — The demo. Pinned files: \`${NEW_FILE}\`. Out: nothing.`,
      '',
      '**Docs to keep coherent** — no-doc-surface.',
      ...(dataSources === null ? [] : ['', `**Data sources** — ${dataSources}`])
    ].join('\n')

  const findings = (body: string): string[] =>
    validateIssueContent({
      body,
      labels: [],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: 'vinaya issue create --validate-only …',
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false,
      trackedFiles: [READ_FILE, 'apps/other/src/elsewhere.ts']
    })
      .filter((e) => e.message.includes('Data sources'))
      .map((e) => e.message)

  it('passes a complete field, a pinned new file, and a body with no field', () => {
    expect(findings(issueBody(`O1: reads \`${READ_FILE}\`. O2: writes \`${NEW_FILE}\`.`))).toEqual([])
    expect(findings(issueBody(null))).toEqual([])
  })

  it('refuses an entry for an objective the Issue does not define', () => {
    const refused = findings(issueBody(`O1: reads \`${READ_FILE}\`. O3: writes \`${NEW_FILE}\`.`))
    expect(refused).toHaveLength(1)
    expect(refused[0]).toContain('O3')
  })

  it('refuses a file no Surface in: glob covers', () => {
    const refused = findings(issueBody('O1: reads `apps/other/src/elsewhere.ts`.'))
    expect(refused).toHaveLength(1)
    expect(refused[0]).toContain('apps/other/src/elsewhere.ts')
    expect(refused[0]).toContain('no `## Surface`')
  })

  it('refuses a file that neither exists nor is pinned, and an entry that names no file', () => {
    const refused = findings(issueBody('O1: reads `apps/demo/src/missing.ts`. O2: writes nothing.'))
    expect(refused).toHaveLength(2)
    expect(refused[0]).toContain('apps/demo/src/missing.ts')
    expect(refused[1]).toContain('O2 entry names no file')
  })
})

describe('the importer rule reads the live Issue text for an edit only', () => {
  const LABELS = ['vinaya/tranche:demo']
  const TITLE = '[demo] 2 — Fix(checks): the second task'
  const RETRY = 'vinaya issue edit --validate-only …'
  let cwd: string
  let originalCwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-live-importer-'))
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    mkdirSync(join(cwd, 'src'), { recursive: true })
    mkdirSync(join(cwd, 'lib'), { recursive: true })
    writeFileSync(join(cwd, 'src/mod.ts'), 'export const mod = 1\n')
    writeFileSync(join(cwd, 'lib/user.ts'), "import { mod } from '../src/mod'\n\nexport const used = mod\n")
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })
    originalCwd = process.cwd()
    process.chdir(cwd)
  }, 30000)

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  const body = [
    '## Surface',
    '',
    'in: src',
    'out: —',
    '',
    '**Boundary** — In: the module. Pinned files: `src/mod.ts`. Out: nothing.',
    ''
  ].join('\n')

  const gateDeps = (reads: string[], live: string | null): TaskIssueValidationDeps => ({
    computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
    runIssueChecks: async () => [],
    readIssueMilestone: () => ({ ok: false }),
    fetchPeers: () => ({ ok: true, value: { peers: [], capHit: false } }),
    readTitle: () => TITLE,
    readLiveBody: (ref) => {
      reads.push(ref)
      return live
    }
  })

  const importerFindings = (errors: CheckError[]) => errors.filter((e) => e.message.includes('Surface/importers'))
  const editSource: MilestoneSource = { kind: 'edit', issueRef: '5' }

  it('on edit, an importer the live text also leaves uncovered is a warning; unreadable live text excuses nothing; a create reads nothing', async () => {
    const reads: string[] = []
    const edit = await collectTaskIssueErrors(body, TITLE, LABELS, RETRY, 5, editSource, gateDeps(reads, body))
    expect(importerFindings(edit.errors).map((e) => e.severity)).toEqual(['warning'])
    expect(reads).toEqual(['5'])

    const unreadable = await collectTaskIssueErrors(body, TITLE, LABELS, RETRY, 5, editSource, gateDeps([], null))
    expect(importerFindings(unreadable.errors).map((e) => e.severity)).toEqual(['error'])

    const created: string[] = []
    const create = await collectTaskIssueErrors(
      body,
      TITLE,
      LABELS,
      RETRY,
      null,
      { kind: 'create', ghArgs: [] },
      gateDeps(created, body)
    )
    expect(importerFindings(create.errors).map((e) => e.severity)).toEqual(['error'])
    expect(created).toEqual([])
  }, 60000)
})

describe('the forge write path records its check runs with where write', () => {
  it('passes where write from both of its runChecks calls, never from the environment', () => {
    const source = readFileSync(
      join(import.meta.dir, '..', '..', 'tools', 'task-contract', 'forge', 'forge-write.ts'),
      'utf8'
    )
    const calls = source.split('await runChecks(specs, {').slice(1)
    expect(calls.length).toBe(2)
    for (const call of calls) {
      // The options object closes at the first line that is only `  })`; comments are dropped so a mention
      // of the value in prose cannot satisfy the check, and the value must be its own top-level option.
      const options = call
        .slice(0, call.search(/^ {2}\}\)$/m))
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      expect(options.filter((line) => /^ {4}where: 'write',?$/.test(line))).toHaveLength(1)
    }
  })
})

describe('ensureTrancheLabelExistsOutcome — the label of a new tranche, through the tracker', () => {
  it('creates a missing label once under its exact name, with its colour and description', async () => {
    const forge = recordingTracker()
    expect(await ensureTrancheLabelExistsOutcome('new', forge.source)).toEqual([])
    expect(await ensureTrancheLabelExistsOutcome('new', forge.source)).toEqual([])
    expect(forge.writes).toEqual(['label vinaya/tranche:new 1D76DB Tranche: new'])
  })

  it('creates nothing when the label is already there', async () => {
    const forge = recordingTracker({ labels: [{ name: 'vinaya/tranche:old' }] })
    expect(await ensureTrancheLabelExistsOutcome('old', forge.source)).toEqual([])
    expect(forge.writes).toEqual([])
  })

  it('reports a read that fails and creates nothing', async () => {
    const forge = recordingTracker({ faults: { listLabels: 'gh: Server Error (HTTP 500)' } })
    const errors = await ensureTrancheLabelExistsOutcome('new', forge.source)
    expect(errors.map((e) => e.check)).toEqual(['forge-fetch'])
    expect(errors[0]?.message).toStartWith("Could not read label 'vinaya/tranche:new' (`gh api`): ")
    expect(errors[0]?.message).toContain('HTTP 500')
    expect(forge.writes).toEqual([])
  })

  it('reports a create that fails with its own finding', async () => {
    const forge = recordingTracker({ faults: { ensureLabel: 'gh: Forbidden (HTTP 403)' } })
    const errors = await ensureTrancheLabelExistsOutcome('new', async () => forge.memory)
    expect(errors[0]?.message).toStartWith("Could not create tranche label 'vinaya/tranche:new' (`gh label create`): ")
    expect(errors[0]?.message).toContain('HTTP 403')
  })
})

describe('a task list that cannot be read, at the check before a change of a published task', () => {
  const REASON = 'error connecting to api.github.com'
  const RETRY = 'vinaya issue edit 501 --body-file body.md'
  const LABELS = ['vinaya/tranche:fixture-tranche']
  let originalRepo: string | undefined

  beforeEach(() => {
    originalRepo = process.env.VINAYA_REPO
    process.env.VINAYA_REPO = 'test-owner/test-repo'
  })

  afterEach(() => {
    if (originalRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = originalRepo
  })

  const gate = (tranche: () => Promise<{ tasks: [] }>, scope?: 'pull-requests') =>
    collectTaskIssueErrors(
      'A body.',
      '[fixture-tranche] 1 — Fix(cli): x',
      LABELS,
      RETRY,
      501,
      undefined,
      {
        computeRenderedBriefErrors: (input) => validateRenderedBriefForIssue({ ...input, forgeReads: { tranche } }),
        runIssueChecks: async () => []
      },
      scope
    )
  const unreadable = async (): Promise<{ tasks: [] }> => {
    throw new Error(REASON)
  }
  const briefFindings = (errors: CheckError[]) => errors.filter((e) => e.check === 'brief-render')

  it('refuses the change with the reason and the step to run again, and no skip reason', async () => {
    const { errors, renderSkipped } = await gate(unreadable)
    const findings = briefFindings(errors)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('error')
    expect(findings[0]?.message).toContain('could not be read')
    expect(findings[0]?.message).toContain(REASON)
    expect(findings[0]?.message).toContain('Run the same step again')
    expect(findings[0]?.agent_recovery_prompt).toContain(RETRY)
    expect(renderSkipped).toBeNull()
  })

  it('skips a task the list was read for and does not hold, with the same reason as before', async () => {
    const { errors, renderSkipped } = await gate(async () => ({ tasks: [] }))
    expect(briefFindings(errors)).toEqual([])
    expect(renderSkipped).toContain('is not yet in tranche')
  })

  it('skips the check under the `pull-requests` scope and says the list could not be read', async () => {
    const { errors, renderSkipped } = await gate(unreadable, 'pull-requests')
    expect(briefFindings(errors)).toEqual([])
    expect(renderSkipped).toContain('could not be read')
    expect(renderSkipped).toContain(REASON)
    expect(renderSkipped).not.toContain('is not yet in tranche')
  })
})

describe("the write gate's reads of its own Issue over a dropped connection", () => {
  function tracker(failures: number, stderr = 'error connecting to api.github.com\n') {
    let calls = 0
    const waits: number[] = []
    const source = async () =>
      ({
        getTask: async (): Promise<Task> => {
          calls += 1
          if (calls <= failures) {
            const cause = Object.assign(new Error('Command failed: gh'), { stderr })
            throw new TrackerError('getTask', 'Command failed: gh', { cause })
          }
          return { title: ' a title ', body: 'b', group: 'm' } as Task
        }
      }) as unknown as Tracker
    return { source, waits, wait: async (ms: number) => void waits.push(ms), calls: () => calls }
  }
  const READS = [
    { read: fetchForgeTitleBestEffort, answer: 'a title', lost: '' },
    { read: readLiveIssueBody, answer: 'b', lost: null },
    { read: readIssueMilestoneFromForge, answer: { ok: true, title: 'm' }, lost: { ok: false } }
  ]

  it("the title, the body and the milestone are each read again; after the fourth the outcome is today's", async () => {
    for (const { read, answer, lost } of READS) {
      const answered = tracker(3)
      expect(await read('7', answered.source, answered.wait)).toEqual(answer as never)
      expect(answered.waits).toEqual([2000, 5000, 15000])
      const gone = tracker(4)
      expect(await read('7', gone.source, gone.wait)).toEqual(lost as never)
      expect(gone.calls()).toBe(4)
    }
  })

  it('a refusal, unlike a dropped connection, is asked once', async () => {
    for (const { read, lost } of READS) {
      const refused = tracker(9, 'gh: Forbidden (HTTP 403)')
      expect(await read('7', refused.source, refused.wait)).toEqual(lost as never)
      expect(refused.calls()).toBe(1)
      expect(refused.waits).toEqual([])
    }
  })
})

describe('a rejected tracker read is never taken for an absence', () => {
  const RETRY = 'vinaya issue edit 7'

  it('a failed lookup of the milestone to attach leaves the arguments as they are and says so', async () => {
    const forge = recordingTracker({ faults: { listGroups: 'gh: Server Error (HTTP 500)' } })
    const out = await resolveMilestoneAttachOutcome(['--title', 't'], ['vinaya/tranche:demo-v1'], forge.source)
    expect(out.args).toEqual(['--title', 't'])
    expect(out.notice).toContain('demo-v1')
    expect(out.notice).toContain('creating without --milestone')
  })

  it('a failed label read refuses the write', async () => {
    const forge = recordingTracker({ faults: { getTask: 'gh: Server Error (HTTP 500)' } })
    const out = await fetchForgeLabelsOutcome('7', RETRY, forge.source)
    expect('errors' in out && out.errors.map((e) => e.check)).toEqual(['forge-fetch'])
    expect('errors' in out && out.errors[0]?.message).toContain("Could not fetch Issue 7's labels")
  })

  it('a login that cannot be read is nobody, and a principal-only write is refused', async () => {
    const forge = recordingTracker({ faults: { authenticatedUser: 'gh: Server Error (HTTP 500)' } })
    expect(await currentGhLogin(forge.source)).toBeNull()
    const out = await captureRefusal(() => refuseUnlessPrincipal(RETRY, forge.source))
    expect(out.ok).toBe(false)
    expect(!out.ok && out.errors[0]?.agent_recovery_prompt).toContain(RETRY)
  })
})

describe('an Issue command that names a pull request', () => {
  const noTask = async () => ({ getTask: async () => null }) as unknown as Tracker

  it('is judged on the pull request the code host holds under that number', async () => {
    const asked: string[] = []
    const task = await readGateTask('12', noTask, (number) => {
      asked.push(number)
      return { title: 't', body: 'b', labels: ['bug'], milestone: 'm' }
    })
    expect(task).toEqual({ title: 't', body: 'b', labels: ['bug'], group: 'm' })
    expect(asked).toEqual(['12'])
  })

  it('is refused when neither holds it, or the second read fails', async () => {
    await expect(readGateTask('12', noTask, () => null)).rejects.toThrow('there is no Issue 12')
    await expect(
      readGateTask('12', noTask, () => {
        throw new Error('gh: Server Error (HTTP 500)')
      })
    ).rejects.toThrow('HTTP 500')
  })
})

describe('the repository the gate reads', () => {
  const restore = (name: 'GH_REPO' | 'VINAYA_REPO', value: string | undefined) => {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  let ghRepo: string | undefined
  let vinayaRepo: string | undefined

  beforeEach(() => {
    ghRepo = process.env.GH_REPO
    vinayaRepo = process.env.VINAYA_REPO
    process.env.VINAYA_REPO = 'other/elsewhere'
    delete process.env.GH_REPO
  })

  afterEach(() => {
    restore('GH_REPO', ghRepo)
    restore('VINAYA_REPO', vinayaRepo)
  })

  it('is the one `gh` writes to, whatever `VINAYA_REPO` names, and is asked for once', async () => {
    const calls: string[][] = []
    const repository = createGhRepository(async (args) => {
      calls.push(args)
      return 'upstream/project\n'
    })
    expect(await repository()).toEqual({ owner: 'upstream', repo: 'project' })
    expect(await repository()).toEqual({ owner: 'upstream', repo: 'project' })
    expect(calls).toEqual([['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']])
  })

  it('is `GH_REPO` when it is set, with or without a host, and `gh` is not asked', async () => {
    const repository = createGhRepository(async () => {
      throw new Error('not asked')
    })
    process.env.GH_REPO = 'github.com/named/repo'
    expect(await repository()).toEqual({ owner: 'named', repo: 'repo' })
  })

  it('a failed question is thrown and asked again', async () => {
    let calls = 0
    const repository = createGhRepository(async () => {
      calls += 1
      if (calls === 1) throw new Error('error connecting to api.github.com')
      return 'o/r'
    })
    await expect(repository()).rejects.toThrow('error connecting')
    expect(await repository()).toEqual({ owner: 'o', repo: 'r' })
  })
})
