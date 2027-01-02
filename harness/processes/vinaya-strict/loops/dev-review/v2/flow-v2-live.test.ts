import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { CORPUS_REL } from '@harness/workflow/integration/conformance/unit/refresh-loop-baseline'
import { createGitHistory, produceGeneratedCommit } from '@harness/workflow/tools/task-contract/generated-output'
import {
  FIXTURE_LOOP_FILE,
  makeGeneratedOutputRepo
} from '@harness/workflow/tools/task-contract/generated-output-fixture'
import {
  createGeneratedOutputControl,
  driverLogListener,
  createLiveDeveloperContext,
  createLivePublicationState,
  type GeneratedOutputControl
} from '../actions/live-developer-context'
import { addEvidenceSection, realEvidenceBlock } from '@harness/workflow/tools/pr-report/evidence-section'
import { REGION_PREFIXES } from '@harness/workflow/tools/legacy-markers'
import { ScanContext } from '@harness/kernel/gates/checks/scan-context'
import { checkBareDigits } from '@harness/workflow/tools/body-bare-digits-logic'
import { EVIDENCE_PLACEHOLDER_TEXT } from '@harness/workflow/checks/evidence-fresh-logic'
import { BASE, BRANCH, fakeDeps, makeWorld, type World } from '@harness/workflow/tests/live-developer-context-world'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { DevToolContext } from '@harness/kernel/tools/dev-tools-server'
import { DEV_TOOL_CATALOG } from '@harness/kernel/tools/tool-catalog'
import { validatesJsonSchema } from '@harness/kernel/tools/json-schema-check'
import {
  gitPath,
  LAST_PUSH_RESULT,
  SELECTION_NOTE
} from '@harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests'
import {
  PROGRESS_MARKER,
  testGroupEndLine,
  testGroupStartLine
} from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import {
  DEFERRAL_MARKER_TTL_MS,
  parseDeferralMarker,
  READY_DEFERRAL_MARKER,
  READY_TESTS_DEFERRED_RECORD
} from '@harness/workflow/tools/pre-push-ready-policy'
import {
  DeferredEvidenceError,
  lookupGreenRun,
  resolveDeferredGroupC,
  type TestRunCache,
  type TestRunCacheRecord
} from '@harness/workflow/tools/pr-report/pr-report-engine'
import { spawnBudgetedAsync, spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture'
import {
  beginReadyDeferral,
  beginStoragePushes,
  endReadyDeferral,
  endStoragePushes,
  budgetKilledCaseNames,
  failedCaseNames,
  groupDirectoryOf,
  liveV2Functions,
  NO_LOCAL_TESTS_MARKER,
  progressContextOf,
  READY_GATE_DEADLINE_MS,
  readFetchedMainTip,
  readyGateEvidence,
  isWholeSuiteCommand,
  runExplicitCommandsLive,
  runReadyGateLive,
  classifyReadyFailuresLive,
  readRoundTestFailure,
  runRoundTestsLive,
  stagedPullRequestStore,
  withV2DevTools
} from './flow-v2-live'
import { unmetPersonChecks } from './person-checks'
import { runLocalChecks, runRoundTestsStep, type V2Functions } from './v2-actions'
import type { TaskInput } from '@harness/workflow/executing/actions'
import { acquireRoundTestLock, ROUND_TEST_FILE_CONCURRENCY } from './round-test-lock'
import { runWaitPath } from '../run-control/run-wait'
import {
  repairDeveloperPlan,
  toolPlanRepairCovers,
  type MidRunPlanRepairDeps,
  type MidRunPlanState,
  type ToolPlanRepair
} from './flow-v2-live'
import {
  changedReviewInputs,
  classifyRoundTestFailure,
  ROUND_TEST_FILE_BUDGET_MS,
  type RecordedRoundTestFailure
} from '@harness/workflow/executing/actions'
import { briefHash, type ReviewInputManifest } from '@harness/workflow/tools/task-contract/review-input-manifest'
import { checkPinnedFileImportersCovered } from '@harness/workflow/tools/task-contract/issue-validation'
import { CHECK_SCHEMA_VERSION } from '@harness/kernel/gates/checks/contract'
import {
  liveTaskInput,
  liveForge,
  readPublicationRef,
  remoteHeadOf,
  type EngineForge
} from '@harness/workflow/bin/run-engine'
import { stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { records, runV2, setUpWorld, tearDownWorld } from './v2-world'
import { testTracker } from '@harness/workflow/tests/round-fakes'

describe('external-CI reruns across a restart', () => {
  beforeAll(setUpWorld)
  afterAll(tearDownWorld)
  const REQUIRED = { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
  const setupRed = (runAttempt: number) => ({
    state: 'red' as const,
    runId: 1,
    runAttempt,
    runUrl: 'https://github.com/o/r/actions/runs/1',
    failures: [
      {
        job: 'Sandbox conformance (Linux)',
        jobId: 12,
        url: null,
        step: 'Install the Linux sandbox tools',
        kind: 'infrastructure' as const,
        diagnostic: 'the setup step "Install the Linux sandbox tools" failed'
      }
    ]
  })
  const pending = { state: 'pending' as const, detail: 'run 1 is queued' }

  const intents = (observed: Awaited<ReturnType<typeof runV2>>) => {
    const reads = records(observed, 'read-ci-once')
    const last = reads[reads.length - 1]
    return {
      last,
      asked: (last?.rerunLedger as Array<{ head: string; runId: number; attemptBefore: number }> | undefined) ?? []
    }
  }

  test('restart and lost acknowledgements preserve attempt identity and do not issue a third request', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'ci', ...REQUIRED },
      stagedBody: 'Closes #7\n',
      ciPolls: 8,
      // Attempt 1 fails and its rerun is asked; the forge keeps showing attempt 1's failure (the acknowledgement or
      // the new attempt is not visible yet), which is never the rerun's result; attempt 2 fails and is the second
      // request; attempt 3 fails with both spent.
      requiredCi: [setupRed(1), setupRed(1), setupRed(1), setupRed(2), pending, setupRed(3)]
    })
    expect(observed.outcome).toBe('pause:infrastructure')
    const { last, asked } = intents(observed)
    expect(asked.map((intent) => [intent.runId, intent.attemptBefore])).toEqual([
      [1, 1],
      [1, 2]
    ])
    expect(observed.world.reruns).toEqual([1, 1])
    expect(String(last?.decision?.detail)).toContain('after 2 of 2 allowed rerun(s)')
  })

  test('a pause and resume keeps the count of the head it was asked on, and a new head has its own two', async () => {
    const observed = await runV2('claude', {
      readyTests: { mode: 'ci', ...REQUIRED },
      stagedBody: 'Closes #7\n',
      ciPolls: 2,
      continueAfterPause: { beforeResume: () => {} },
      requiredCi: [setupRed(1), pending, setupRed(1), pending]
    })
    const heads = new Set(intents(observed).asked.map((intent) => intent.head))
    // The resumed leg published a new head, which has spent none of the first head's reruns.
    expect(heads.size).toBe(2)
    expect(observed.world.reruns).toEqual([1, 1])
  })
})

describe('mid-run deterministic plan repair', () => {
  const body =
    '## Objectives\nO1. Preserve behavior.\n\n## Surface\nin: src\nout: —\n\n**Boundary** — Pinned files: `src/module.ts`. Out: other work.\n\n**Traps to avoid** — Keep it bounded.\n'
  const render = (body: string) =>
    '## Objectives\nO1. Preserve behavior.\n\n## 4. Technical surface map\n**Surface in:** `src`\n\n' +
    body.slice(body.indexOf('**Boundary**'))
  function fixture() {
    let state: MidRunPlanState = {
      body,
      brief: render(body),
      title: 'task',
      labels: [],
      version: 1,
      url: 'fixture://brief',
      objectivesVersion: 'objectives'
    }
    const records: ToolPlanRepair[] = []
    let writes = 0
    const importers = [{ file: 'src/module.ts', importers: ['consumer/use.ts'] }]
    const deps: MidRunPlanRepairDeps = {
      read: () => ({ ...state }),
      collect: async (body) =>
        checkPinnedFileImportersCovered(body, importers).errors.map((message) => ({
          schema: CHECK_SCHEMA_VERSION,
          check: 'issue-content',
          severity: 'error',
          message,
          agent_recovery_prompt: 'Request repair.'
        })),
      importers: () => importers,
      renames: () => [],
      render: async (body) => render(body),
      publish: (body, brief) => {
        writes++
        state = { ...state, body, brief, version: state.version + 1 }
      },
      record: (record) => records.push(record)
    }
    return { deps, records, state: () => state, writes: () => writes }
  }
  const manifest = (hash: string): ReviewInputManifest => ({
    headSha: 'head',
    baseSha: 'base',
    briefHash: hash,
    objectivesVersion: 'objectives',
    rulingOrdinal: 0,
    policyDigest: 'policy'
  })

  test('returns dispatch-time repair, records its hash, and exempts only that transition without editing the manifest', async () => {
    const f = fixture()
    const before = manifest(briefHash(f.state().brief))
    const frozen = JSON.stringify(before)
    const result = await repairDeveloperPlan(f.deps)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.output)
    expect(result.result.brief).toContain('`consumer/use.ts`')
    expect(result.result.reasons).toHaveLength(1)
    expect(f.writes()).toBe(1)
    expect(f.records).toEqual([
      {
        tool: 'repair_plan',
        beforeHash: before.briefHash!,
        afterHash: result.result.briefHash,
        objectivesVersion: 'objectives'
      }
    ])
    const repaired = manifest(result.result.briefHash)
    const trusted = (a: ReviewInputManifest, b: ReviewInputManifest) => toolPlanRepairCovers(f.records, a, b)
    expect(changedReviewInputs(before, repaired, trusted)).toEqual([])
    expect(changedReviewInputs(before, repaired)).toEqual(['briefHash'])
    expect(changedReviewInputs(before, manifest('external-change'), trusted)).toEqual(['briefHash'])
    expect(changedReviewInputs(before, { ...repaired, objectivesVersion: 'changed' }, trusted)).toContain(
      'objectivesVersion'
    )
    expect(changedReviewInputs(before, { ...repaired, objectivesVersion: 'changed' }, trusted)).toContain('briefHash')
    expect(changedReviewInputs(before, { ...repaired, rulingOrdinal: 1 }, trusted)).toContain('rulingOrdinal')
    expect(JSON.stringify(before)).toBe(frozen)
    expect((await repairDeveloperPlan(f.deps)).ok).toBe(true)
    expect(f.writes()).toBe(1)
  })

  test('a repair that would change Surface is refused by the publication guard and leaves the recorded inputs alone', async () => {
    const f = fixture()
    f.deps.render = async (body) => render(body).replace('**Surface in:** `src`', '**Surface in:** `src`, `other`')
    const before = briefHash(f.state().brief)
    const result = await repairDeveloperPlan(f.deps)
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected refusal')
    expect(result.error.retryDisposition).toBe('human_decision')
    expect(result.error.output).toContain('objectives or Surface')
    expect(f.writes()).toBe(0)
    expect(f.records).toEqual([])
    expect(briefHash(f.state().brief)).toBe(before)
  })

  test('an unrepairable finding needs a ruling and publishes nothing', async () => {
    const f = fixture()
    f.deps.renames = () => []
    f.deps.importers = () => []
    const result = await repairDeveloperPlan(f.deps)
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected refusal')
    expect(result.error.retryDisposition).toBe('human_decision')
    expect(result.error.output).toContain('[issue-content]')
    expect(f.writes()).toBe(0)
    expect(f.records).toEqual([])
  })

  test('the Engine tool persists attribution and a reconstructed input reads it without a forge call', async () => {
    const f = fixture()
    const root = fixtureDir('plan-repair-engine-')
    const before = manifest(briefHash(f.state().brief))
    const forge = Object.fromEntries(
      Object.keys(liveForge).map((name) => [
        name,
        () => {
          throw new Error(`Unexpected forge call: ${name}`)
        }
      ])
    ) as unknown as EngineForge
    const input = () =>
      liveTaskInput({ task: 1, agent: 'codex', dryRun: false, flow: 'v2' }, root, root, 'repair-test', {
        fetchTitle: () => 'Task',
        fetchLabels: () => [],
        forge,
        tracker: testTracker(),
        planRepair: f.deps
      })
    const task = await input()
    const result = await task.repairPlan()
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.output)
    const current = manifest(result.result.briefHash)
    expect(task.isToolBriefRepair!(before, current)).toBe(true)
    const reconstructed = await input()
    expect(reconstructed.isToolBriefRepair!(before, current)).toBe(true)
    expect(changedReviewInputs(before, manifest('external-edit'), reconstructed.isToolBriefRepair)).toEqual([
      'briefHash'
    ])
  })

  test('the live tranche renderer repairs a task whose bare sibling dependency merged', () => {
    const dir = repo()
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/module.ts'), 'export const value = true\n')
    git('add', 'src/module.ts')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fixture')
    const sha = git('rev-parse', 'HEAD')
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const realGit = Bun.which('git')!.replaceAll("'", "'\\''")
    // No command may reach a real forge or remote discovery. Only local git is delegated.
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase "$1" in\nls-remote) printf 'ref: refs/heads/main\\tHEAD\\n%s\\tHEAD\\n' '${sha}' ;;\nfetch|push|pull) exit 92 ;;\n*) exec '${realGit}' "$@" ;;\nesac\n`,
      { mode: 0o755 }
    )
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 93\n', { mode: 0o755 })
    const script = join(dir, 'tranche-render.test.ts')
    const strict = join(import.meta.dir, '../../..')
    // REAL PROCESS: mock only forge/config inputs in an isolated module graph; the assembler,
    // sibling-edge resolver, dispatch gate, renderer and deterministic repair function stay real.
    writeFileSync(
      script,
      `
import { expect, mock, test } from 'bun:test'
const strict = ${JSON.stringify(strict)}
globalThis.fetch = async () => { throw new Error('Unexpected network call') }
const sourcePath = strict + '/tools/sources/forge-adapter.ts'
const source = await import(sourcePath)
const issuesPath = strict + '/tools/task-contract/forge/fetch-open-issues.ts'
const issues = await import(issuesPath)
const factsPath = strict + '/tools/task-contract/forge/fetch-forge-facts.ts'
const facts = await import(factsPath)
const composePath = strict + '/integration/config/compose.ts'
const compose = await import(composePath)
const body = [
  '**Project:** cli',
  '## Objectives', 'O1. Preserve behavior.',
  '## Documentation', 'None.',
  '## Surface', 'in: src', 'out: —',
  '## Parts', 'Part 1 (O1) — Preserve behavior.',
  '## Test plan', 'Test Plan: unit-tests-only',
  '## Stop conditions', '- Stop on scope changes.',
  "**Boundary** — Pinned files: \u0060src/module.ts\u0060. Out: other work.",
  '**Sizing** — Small fixture.',
  '**Project(s) + blast radius** — Project: cli. No shared-primitive fan-out.',
  '**Dependency rationale** — Depends-on: 1; Conflicts-with: —.',
  '**Traps to avoid** — Keep scope.',
  '**Suggested agent-class** — fast — fixture.',
  '**Stop-and-escalate** — Stop on scope changes.',
  '**Docs to keep coherent** — no-doc-surface.'
].join('\\n\\n')
let merged = true
const tasks = [
  { id: '1', issue: 101, title: 'Dependency', projects: ['cli'], dependsOn: [], conflictsWith: [] },
  { id: '2', issue: 102, title: 'Repair', projects: ['cli'], dependsOn: ['1'], conflictsWith: [] }
]
mock.module(sourcePath, () => ({ ...source, createForgeSource: () => ({ getTranche: async () => ({ tasks }) }) }))
mock.module(issuesPath, () => ({ ...issues, readOpenIssuesByLabel: async () => ({ ok: true, issues: new Map([
  ['repair-fixture', [{ number: 102, body, labels: ['vinaya/tranche:repair-fixture'] }]]
]) }) }))
mock.module(factsPath, () => ({ ...facts, fetchForgeFacts: async () => ({
  facts: new Map([['1', { prState: merged ? 'merged' : 'open' }]]), unavailable: false
}) }))
mock.module(composePath, () => ({ ...compose, loadConfig: () => null, resolveTrustedPrincipals: () => ['fixture'] }))
const { livePlanRepairDeps } = await import(strict + '/bin/run-engine.ts')
const { repairDeveloperPlan } = await import(strict + '/loops/dev-review/v2/flow-v2-live.ts')
const { checkPinnedFileImportersCovered } = await import(strict + '/tools/task-contract/issue-validation.ts')
test('merged bare dependency renders through the production repair path', async () => {
  const forbiddenForge = new Proxy({}, { get: (_, name) => () => { throw new Error('Unexpected forge call: ' + String(name)) } })
  const live = livePlanRepairDeps(102, 'task/repair-fixture/2', process.cwd(), forbiddenForge)
  let state = { body, title: 'Repair', labels: ['vinaya/tranche:repair-fixture'], version: 1,
    url: 'fixture://brief', objectivesVersion: 'objectives', brief: '' }
  state.brief = await live.render(body, state)
  const importers = [{ file: 'src/module.ts', importers: ['consumer/use.ts'] }]
  const records = []
  const repaired = await repairDeveloperPlan({
    read: () => ({ ...state }),
    collect: async (candidate) => checkPinnedFileImportersCovered(candidate, importers).errors.map(message => ({
      schema: 1, check: 'issue-content', severity: 'error', message, agent_recovery_prompt: 'Repair the importer.'
    })),
    importers: () => importers, renames: () => [], render: live.render,
    publish: (body, brief) => { state = { ...state, body, brief, version: state.version + 1 } },
    record: (record) => records.push(record)
  })
  expect(repaired.ok, JSON.stringify(repaired)).toBe(true)
  expect(repaired.result.brief).toContain('consumer/use.ts')
  expect(repaired.result.brief).toContain('Depends-on: 1')
  expect(records).toHaveLength(1)
  merged = false
  await expect(live.render(state.body, state)).rejects.toThrow(/depend|merged/i)
})
`
    )
    const output = execFileSync(process.execPath, ['test', script], {
      cwd: dir,
      env: {
        ...stripVinayaEnv(process.env),
        PATH: `${bin}:${process.env.PATH}`,
        GH_TOKEN: 'fixture',
        GITHUB_TOKEN: 'fixture',
        VINAYA_REPO: 'fixture/repo'
      },
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    expect(output).not.toContain('Unexpected network call')
  }, 20_000)

  test('render refusal and an unconfirmed publication return findings and gain no exemption', async () => {
    const f = fixture()
    f.deps.render = async () => {
      throw new Error('Premise cannot be repaired')
    }
    const refused = await repairDeveloperPlan(f.deps)
    expect(refused.ok).toBe(false)
    if (refused.ok) throw new Error('expected refusal')
    expect(refused.error.output).toContain('Premise cannot be repaired')
    expect(refused.error.retryDisposition).toBe('human_decision')
    expect(f.writes()).toBe(0)
    f.deps.render = async (body) => render(body)
    f.deps.publish = () => {}
    const uncertain = await repairDeveloperPlan(f.deps)
    expect(uncertain.ok).toBe(false)
    if (uncertain.ok) throw new Error('expected refusal')
    expect(uncertain.error.effectState).toBe('uncertain')
    expect(f.records).toEqual([])
  })

  test.each(['objectives', 'surface'])('refuses a rendered repair that changes %s', async (change) => {
    const f = fixture()
    f.deps.render = async (body) =>
      change === 'objectives'
        ? render(body).replace('Preserve behavior.', 'Change behavior.')
        : render(body).replace('`src`', '`src`, `consumer`')
    const result = await repairDeveloperPlan(f.deps)
    expect(result.ok).toBe(false)
    expect(f.writes()).toBe(0)
    expect(f.records).toEqual([])
  })

  test('a concurrent brief edit is refused before publication', async () => {
    const f = fixture()
    let reads = 0
    const read = f.deps.read
    f.deps.read = async () => {
      const state = await read()
      return { ...state, brief: ++reads === 1 ? state.brief : 'external edit' }
    }
    expect((await repairDeveloperPlan(f.deps)).ok).toBe(false)
    expect(f.writes()).toBe(0)
    expect(f.records).toEqual([])
  })

  test('an unconfirmed write gains no exemption; chained repairs require matching objectives', () => {
    const repairs: ToolPlanRepair[] = [
      { tool: 'repair_plan', beforeHash: 'a', afterHash: 'b', objectivesVersion: 'objectives' },
      { tool: 'repair_plan', beforeHash: 'b', afterHash: 'c', objectivesVersion: 'objectives' }
    ]
    expect(toolPlanRepairCovers(repairs, manifest('a'), manifest('c'))).toBe(true)
    expect(toolPlanRepairCovers(repairs.slice(1), manifest('a'), manifest('c'))).toBe(false)
    expect(toolPlanRepairCovers(repairs, manifest('a'), { ...manifest('c'), objectivesVersion: 'different' })).toBe(
      false
    )
  })
})

// The live wiring of version 2: the staged pull request, the storage-push marker and the ready push run through
// the worktree's real pre-push hook, against throwaway repositories.

function repo(): string {
  const dir = fixtureDir('flow-v2-live-')
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, stdio: 'ignore' })
  git('init', '-q', '-b', 'task/issue-1')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base')
  return dir
}

/** Runs with this process's `JAVA_HOME` set to `value`, or removed, and puts the old value back. */
async function withJavaHome<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const saved = process.env.JAVA_HOME
  if (value === undefined) delete process.env.JAVA_HOME
  else process.env.JAVA_HOME = value
  try {
    return await run()
  } finally {
    if (saved === undefined) delete process.env.JAVA_HOME
    else process.env.JAVA_HOME = saved
  }
}

/** The values of `JAVA_HOME` a case runs with, and what a started command then shows. */
const JAVA_HOME_CASES = [
  ['set', '/invented/jdk 21', '/invented/jdk 21'],
  ['not set', undefined, '<unset>']
] as const

const baseTools = (calls: string[]): DevToolContext =>
  ({
    publishChanges: async () => {
      calls.push('publish')
      return { ok: true, result: { pushedHead: 'h1' } }
    },
    openPullRequest: async () => {
      calls.push('open')
      return { ok: true, result: { prNumber: 9 } }
    },
    updatePullRequestBody: async () => {
      calls.push('update')
      return { ok: true, result: { prNumber: 9 } }
    }
  }) as unknown as DevToolContext

describe('a saved text always has the Evidence section', () => {
  const block = `<!-- VINAYA:EVIDENCE:START -->\n${EVIDENCE_PLACEHOLDER_TEXT}\n<!-- VINAYA:EVIDENCE:END -->`
  const bare = 'Closes #1\n\n## Scope\n\nmore\n'
  const added = `Closes #1\n\n## Evidence\n\n${block}\n\n## Scope\n\nmore\n`
  const already = `Closes #1\r\n\r\n## Evidence\r\n${block}\r\n\r\n\r\n## Scope\r\nmore`

  const composed = (body: string) => `This change covers y.\n\n# Details for the agents\n\n${body}`

  const staging = () => {
    const dir = repo()
    const store = stagedPullRequestStore(join(dir, 'run'))
    const validated: string[] = []
    const tools = withV2DevTools(baseTools([]), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/1',
      store,
      findOpenPullRequest: () => null,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      validateBody: async (_title, body) => {
        validated.push(body)
        return { ok: true }
      }
    })
    return { store, tools, validated }
  }

  test('open saves a text sent without the section with one placeholder block under an Evidence heading', async () => {
    const { store, tools } = staging()
    await tools.openPullRequest('t', bare)
    expect(store.read()?.body).toBe(composed(added))
  })

  test('update saves a text sent without the section with one placeholder block under an Evidence heading', async () => {
    const { store, tools } = staging()
    await tools.openPullRequest('t', already)
    await tools.updatePullRequestBody(bare)
    expect(store.read()).toEqual({ title: 't', body: composed(added) })
  })

  test('the validation receives the same text that is saved', async () => {
    const { store, tools, validated } = staging()
    await tools.openPullRequest('t', bare)
    expect(validated).toEqual([composed(added)])
    expect(store.read()?.body).toBe(validated[0])
  })

  test('a text that has the block is saved byte for byte by open and by update', async () => {
    const { store, tools, validated } = staging()
    await tools.openPullRequest('t', already)
    expect(store.read()?.body).toBe(composed(already))
    expect(validated).toEqual([composed(already)])
    await tools.updatePullRequestBody(`${already}\r\n`)
    expect(store.read()?.body).toBe(composed(`${already}\r\n`))
  })
})

describe('every body opens with the plain summary of its task', () => {
  const saved = 'You can now save the list.'
  const task = {
    title: '[t] 1 — Fix(x): Keep the list saved',
    body: `## Summary\n\n${saved}\n\n## Objectives\nO1. x\n`
  }
  const written = 'Closes #1\n\n## Decisions\n\n- kept it small\n'
  const composed = (body: string, preamble: string = saved) => `${preamble}\n\n# Details for the agents\n\n${body}`
  const titleSentence = 'This change covers keep the list saved.'

  /** Version 2's tools over the Developer's real context, before or after the pull request is open. */
  const setUp = (
    agent: 'claude' | 'codex',
    input: {
      open?: boolean
      readTask?: () => unknown
      validate?: (body: string) => { ok: true } | { ok: false; reason: string; outage?: boolean }
    } = {}
  ) => {
    const dir = repo()
    const world = makeWorld(input.open ? { pr: { number: 9 } } : {})
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const readTask = input.readTask ?? (() => task)
    const context = createLiveDeveloperContext({
      d: { ...fakeDeps(world), readLinkedTask: async () => readTask() as { title: string; body: string } },
      task: 8,
      branch: BRANCH,
      repo: null,
      worktree: '/worktree',
      runtimeRoot: join(dir, 'run'),
      loopLogPath: join(dir, 'driver.log'),
      state,
      agent,
      round: () => 1,
      helpers: {
        ownChangesRangeBase: (_worktree, base) => base,
        defaultGitWorktreeUntrackedPaths: () => [],
        worktreeCheckEnv: () => ({})
      }
    })
    const store = stagedPullRequestStore(join(dir, 'run'))
    const tools = withV2DevTools(context, {
      worktreePath: dir,
      runId: 'run-1',
      branch: BRANCH,
      store,
      findOpenPullRequest: () => (input.open ? { number: 9 } : null),
      onStoragePush: () => {},
      readTask,
      ...(input.validate ? { validateBody: async (_title: string, body: string) => input.validate!(body) } : {})
    })
    return { tools, context, store, world }
  }

  for (const agent of ['claude', 'codex'] as const) {
    test(`${agent}: a saved text opens with the summary, once, however often it is sent`, async () => {
      const { tools, store } = setUp(agent)
      expect((await tools.openPullRequest('t', written)).ok).toBe(true)
      const first = store.read()?.body ?? ''
      expect(first).toBe(composed(addEvidenceSection(written)))
      await tools.openPullRequest('t', first)
      expect(store.read()?.body).toBe(first)
      await tools.updatePullRequestBody(written)
      expect(store.read()?.body).toBe(first)
    })

    test(`${agent}: a summary the Developer wrote, in either layout, is replaced by the task's`, async () => {
      const { tools, store } = setUp(agent)
      await tools.openPullRequest('t', composed(written, 'My own words.'))
      expect(store.read()?.body).toBe(composed(addEvidenceSection(written)))
      await tools.updatePullRequestBody(written.replace('## Decisions', '## Summary\n\nMy own words.\n\n## Decisions'))
      expect(store.read()?.body).toBe(composed(addEvidenceSection(written)))
    })

    test(`${agent}: a write to an open pull request, and a live open, carry the summary`, async () => {
      const updated = setUp(agent, { open: true })
      expect((await updated.tools.updatePullRequestBody(written)).ok).toBe(true)
      expect(updated.world.prBody.startsWith(`${saved}\n\n# Details for the agents\n\nCloses #1`)).toBe(true)
      expect(updated.world.prBody.split('# Details for the agents')).toHaveLength(2)
      const opened = setUp(agent)
      expect((await opened.context.openPullRequest('t', written)).ok).toBe(true)
      expect(opened.world.prBody.startsWith(`${saved}\n\n# Details for the agents\n\n`)).toBe(true)
    })

    test(`${agent}: a task with no summary gets a sentence from its title`, async () => {
      const { tools, store } = setUp(agent, { readTask: () => ({ ...task, body: '## Objectives\nO1. x\n' }) })
      await tools.openPullRequest('t', written)
      expect(store.read()?.body).toBe(composed(addEvidenceSection(written), titleSentence))
    })

    test(`${agent}: a task that cannot be read stops the write, and the same write succeeds once it can`, async () => {
      for (const open of [false, true]) {
        let reads = 0
        let failing = true
        const readTask = () => {
          reads++
          if (failing) throw new Error('gh: could not resolve host')
          return task
        }
        const { tools, store, world } = setUp(agent, { open, readTask })
        for (const result of [await tools.openPullRequest('t', written), await tools.updatePullRequestBody(written)]) {
          expect(result.ok).toBe(false)
          if (result.ok) continue
          expect(result.error.output).toContain('could not resolve host')
          expect(result.error.output).toContain('Try the same write again')
        }
        expect(store.read()).toBeNull()
        expect(world.prBody).toBe('')
        expect(world.bodyWrites).toEqual([])
        failing = false
        reads = 0
        expect((await tools.updatePullRequestBody(written)).ok).toBe(true)
        expect(reads).toBe(1)
      }
    })

    test(`${agent}: an answer with no title is no read`, async () => {
      const { tools, store } = setUp(agent, { readTask: () => ({ body: '' }) })
      expect((await tools.openPullRequest('t', written)).ok).toBe(false)
      expect(store.read()).toBeNull()
    })
  }

  test('a check that refuses the completed text saves nothing and keeps the earlier body', async () => {
    let refusing = false
    const { tools, store } = setUp('claude', {
      validate: () => (refusing ? { ok: false, reason: 'refused' } : { ok: true })
    })
    await tools.openPullRequest('t', written)
    const first = store.read()?.body
    refusing = true
    const result = await tools.updatePullRequestBody(written.replace('small', 'smaller'))
    expect(JSON.stringify(result)).toContain('refused')
    expect(store.read()?.body).toBe(first)
  })

  test('a folded block is refused, and one quoted in code is kept', async () => {
    const { tools, store } = setUp('claude')
    const folded = written.replace('- kept it small', '<details>\n<summary>more</summary>\n\nmore words\n</details>')
    const result = await tools.openPullRequest('t', folded)
    expect(JSON.stringify(result)).toContain('folded')
    expect(store.read()).toBeNull()
    const quoted = written.replace('- kept it small', '- shows `<details>` blocks')
    expect((await tools.openPullRequest('t', quoted)).ok).toBe(true)
    expect(store.read()?.body).toContain('`<details>` blocks')
  })

  test('numbers, Issue references and Markdown shapes are shown as plain text', async () => {
    const { tools, store } = setUp('claude', {
      readTask: () => ({
        title: 't',
        body: '## Summary\n\n- Saves 3 lists (up to 40). Closes #12, fixes owner/repo#7 and `v2`.\n<!-- VINAYA:EVIDENCE:START -->\n'
      })
    })
    const closes = '<!-- VINAYA:CLOSES:START -->\nCloses #1\n<!-- VINAYA:CLOSES:END -->'
    await tools.openPullRequest('t', written.replace('Closes #1', closes))
    const body = store.read()?.body ?? ''
    expect(body).toStartWith(
      '\\- Saves `3` lists (up to `40`). `Closes #\u206012`, `fixes owner/repo#\u20607` and `v2`.\n`<!--` VINAYA:EVIDENCE:START -->\n\n# Details'
    )
    expect(checkBareDigits(body).violations).toEqual([])
    expect(ScanContext.from(body, REGION_PREFIXES).rawResolutionAgrees('EVIDENCE')).toBe(true)
    expect(realEvidenceBlock(body)).not.toBeNull()
  })
})

describe('a check for a person keeps the words of the task', () => {
  const check = 'After merge: open the page and see 3 saved lists. `(O1)`'
  const line = `- [ ] **[principal]** ${check}`
  const issueWith = (...lines: string[]) => `## Objectives\nO1. x\n\n## Test plan\n\n${lines.join('\n')}\n`
  const bodyWith = (...lines: string[]) =>
    `Closes #1\n\n## Decisions\n\n- kept it small\n\n## Test Plan\n\n${lines.join('\n')}\n`
  const exact = '- [ ] **[principal]** After merge: open the page and see `3` saved lists. `(O1)`'

  /** The Developer's real context and version 2's tools over it, before or after the pull request is open. */
  const setUp = (agent: 'claude' | 'codex', open: boolean, readIssueBody: () => string) => {
    const dir = repo()
    const world = makeWorld(open ? { pr: { number: 9 } } : {})
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const context = createLiveDeveloperContext({
      d: fakeDeps(world),
      task: 8,
      branch: BRANCH,
      repo: null,
      worktree: '/worktree',
      runtimeRoot: join(dir, 'run'),
      loopLogPath: join(dir, 'driver.log'),
      state,
      agent,
      round: () => 1,
      helpers: {
        ownChangesRangeBase: (_worktree, base) => base,
        defaultGitWorktreeUntrackedPaths: () => [],
        worktreeCheckEnv: () => ({})
      }
    })
    const store = stagedPullRequestStore(join(dir, 'run'))
    const tools = withV2DevTools(context, {
      worktreePath: dir,
      runId: 'run-1',
      branch: BRANCH,
      store,
      findOpenPullRequest: () => (open ? { number: 9 } : null),
      onStoragePush: () => {},
      readTask: () => ({ title: 't', body: readIssueBody() })
    })
    /** What the Developer's text reached: the saved one before the pull request is open, its own body after. */
    const reached = () => (open ? world.prBody : (store.read()?.body ?? ''))
    return { tools, store, world, reached }
  }

  /** Both writing tools on one refused text: each answers with `wanted`, and nothing is saved or sent. */
  const refused = async (issue: string, body: string, wanted: string[]) => {
    for (const agent of ['claude', 'codex'] as const) {
      for (const open of [false, true]) {
        const { tools, store, world } = setUp(agent, open, () => issue)
        for (const result of [await tools.openPullRequest('t', body), await tools.updatePullRequestBody(body)]) {
          expect(result.ok).toBe(false)
          if (result.ok) continue
          expect(result.error.check).toBe('person-checks')
          expect(result.error.retryDisposition).toBe('same_attempt')
          for (const each of wanted) expect(result.error.output).toContain(each)
          expect(result.error.fix).toContain('in place of')
          expect(result.error.fix).toContain('backticks')
        }
        expect(store.read()).toBeNull()
        expect(world.prBody).toBe('')
      }
    }
  }

  /** The text is taken by both agents: saved before the pull request is open, written after. */
  const taken = async (readIssueBody: () => string, body: string, kept: string[]) => {
    for (const agent of ['claude', 'codex'] as const) {
      for (const open of [false, true]) {
        const { tools, reached } = setUp(agent, open, readIssueBody)
        if (!open) expect((await tools.openPullRequest('t', body)).ok).toBe(true)
        expect((await tools.updatePullRequestBody(body)).ok).toBe(true)
        for (const each of kept) expect(reached()).toContain(each)
      }
    }
  }

  test('a comma for the colon, a free wording and a check left out are each refused with the task’s line', async () => {
    const issue = issueWith(line)
    await refused(issue, bodyWith(exact.replace('After merge:', 'After merge,')), [line])
    await refused(issue, bodyWith('- [ ] **[principal]** After merge: look at the saved lists.'), [line])
    await refused(issue, bodyWith('Nothing for a person.'), [line])
    await refused(issue, 'Closes #1\n\n## Decisions\n\n- kept it small\n', [line])
  })

  test('the task’s line as written is taken', async () => {
    await taken(() => issueWith(line), bodyWith(exact), [exact])
  })

  test('backticks, blank space, letter case, a tick, the list mark and missing objective ids are taken', async () => {
    for (const own of [
      exact,
      '- [ ] **[principal]**   after MERGE:   Open the page  and see `3` saved lists. `(O1)`',
      '* [x] [principal] After merge: open the page and see `3` saved lists.',
      '- [X] **[principal]** After merge: open the page and `see 3` saved lists. (O1)'
    ])
      await taken(() => issueWith(line), bodyWith(own), [own])
  })

  test('objective ids that differ from the task’s only in backticks are taken', async () => {
    const plain = '- [ ] **[principal]** After merge: see the lists.'
    for (const [asked, own] of [
      ['`O1`', 'O1'],
      ['O1', '`O1`'],
      ['`(O1)`', '(`O1`)'],
      ['(O1)', '`O1`'],
      ['`(O1, O2)`', '(`O1`, `O2`)'],
      ['`O1`', '']
    ])
      await taken(() => issueWith(`${plain} ${asked}`), bodyWith(`${plain} ${own}`), [`${plain} ${own}`])
  })

  test('a line of id lists and backtick runs is read at once', () => {
    const long = `${line} ${'```O1```'.repeat(2000)}!`
    expect(unmetPersonChecks(issueWith(line), bodyWith(long))).toEqual([line])
    expect(unmetPersonChecks(issueWith(long), bodyWith(exact))).toHaveLength(1)
  })

  test('a longer check that contains the task’s words is refused', async () => {
    await refused(issueWith(line), bodyWith(`${exact.replace(' `(O1)`', '')} Then close it.`), [line])
  })

  test('two equal checks with only one in the text are refused, naming the missing one once', async () => {
    const issue = issueWith(line, line.replace('[ ]', '[x]'))
    await refused(issue, bodyWith(exact), [line])
    const { tools } = setUp('claude', false, () => issue)
    const result = await tools.openPullRequest('t', bodyWith(exact))
    expect(result.ok ? 0 : result.error.output.split(line).length - 1).toBe(1)
    await taken(() => issue, bodyWith(exact, exact), [`${exact}\n${exact}`])
  })

  test('a mark the gate does not read as due after merge is refused', async () => {
    await refused(issueWith(line), bodyWith(exact.replace('After merge:', 'After  merge:')), [line])
    await refused(issueWith(line), bodyWith(exact.replace('After merge:', '`After merge:`')), [line])
  })

  test('a check of the Developer’s own is saved beside the task’s, both as sent', async () => {
    const own = '- [ ] **[principal]** Try it on a phone.'
    await taken(() => issueWith(line), bodyWith(exact, own), [`${exact}\n${own}`])
  })

  test('no person’s check or no Test plan leaves the text as before', async () => {
    const body = bodyWith('- [ ] **[principal]** After merge, anything.')
    for (const readIssueBody of [
      () => issueWith('```', 'bun test ./a.test.ts → 0 fail (O1)', '```'),
      () => '## Objectives\nO1. x\n'
    ])
      await taken(readIssueBody, body, ['After merge, anything.'])
  })
})

describe('withV2DevTools', () => {
  test('while no pull request is open: publish is a storage push, open and update stage the body', async () => {
    const dir = repo()
    const store = stagedPullRequestStore(join(dir, 'run'))
    const calls: string[] = []
    const pushes: string[] = []
    const tools = withV2DevTools(baseTools(calls), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/1',
      store,
      findOpenPullRequest: () => null,
      onStoragePush: (head) => pushes.push(head),
      readTask: () => ({ title: 'Feat(x): y', body: '' })
    })
    expect((await tools.publishChanges('Feat(x): y')).ok).toBe(true)
    expect(pushes).toEqual(['h1'])
    expect(existsSync(gitPath(dir, 'vinaya/push-mode') as string)).toBe(true)
    const opened = await tools.openPullRequest('Feat(x): y', 'Closes #1')
    expect(opened.ok && (opened.result as unknown as { staged: boolean }).staged).toBe(true)
    await tools.updatePullRequestBody('Closes #1\n\nmore')
    expect(store.read()).toEqual({
      title: 'Feat(x): y',
      body: `This change covers y.\n\n# Details for the agents\n\n${addEvidenceSection('Closes #1\n\nmore')}`
    })
    expect(calls).toEqual(['publish'])
  })

  test('once a pull request is open every tool is the version 1 one, and no storage push is reported', async () => {
    const dir = repo()
    const calls: string[] = []
    const pushes: string[] = []
    const tools = withV2DevTools(baseTools(calls), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/1',
      store: stagedPullRequestStore(join(dir, 'run')),
      findOpenPullRequest: () => ({ number: 9 }),
      onStoragePush: (head) => pushes.push(head),
      readTask: () => ({ title: 'Feat(x): y', body: '' })
    })
    await tools.publishChanges('Feat(x): y')
    await tools.openPullRequest('t', 'b')
    await tools.updatePullRequestBody('b')
    expect(calls).toEqual(['publish', 'open', 'update'])
    expect(pushes).toEqual([])
  })

  test('run_checks runs the local checks with the staged body while no pull request is open', async () => {
    const dir = repo()
    const store = stagedPullRequestStore(join(dir, 'run'))
    store.write({ title: 't', body: 'Closes #1' })
    const seen: Record<string, string>[] = []
    const calls: string[] = []
    const base = { ...baseTools(calls), runChecks: async () => ({ ok: true, result: { passed: false, output: 'v1' } }) }
    const tools = withV2DevTools(base as unknown as DevToolContext, {
      worktreePath: dir,
      runId: 'run-1',
      store,
      findOpenPullRequest: () => null,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      branch: 'task/issue-1',
      runLocalChecks: (env) => {
        seen.push(env)
        return { passed: true, output: 'local' }
      }
    })
    expect(await tools.runChecks()).toEqual({ ok: true, result: { passed: true, output: 'local' } })
    expect(seen).toEqual([{ BRANCH: 'task/issue-1', PR_BODY: 'Closes #1' }])
  })

  for (const agent of ['claude', 'codex'] as const) {
    for (const named of [false, true]) {
      test(`${agent}: run_checks judges a protected change before anything of the branch runs, folder ${named ? 'named' : 'unnamed'}`, async () => {
        const dir = repo()
        const world = makeWorld({
          changed: ['.vinaya/hooks/pre-commit'],
          ...(named ? { surface: { in: ['.vinaya/hooks/**'], out: [] } } : {})
        })
        const context = createLiveDeveloperContext({
          d: fakeDeps(world),
          task: 8,
          branch: BRANCH,
          repo: null,
          worktree: '/worktree',
          runtimeRoot: join(dir, 'run'),
          loopLogPath: join(dir, 'driver.log'),
          state: createLivePublicationState(BASE),
          agent,
          round: () => 1,
          helpers: {
            ownChangesRangeBase: (_worktree, base) => base,
            defaultGitWorktreeUntrackedPaths: () => [],
            worktreeCheckEnv: () => ({})
          }
        })
        const started: string[] = []
        const tools = withV2DevTools(context, {
          worktreePath: dir,
          runId: 'run-1',
          branch: BRANCH,
          store: stagedPullRequestStore(join(dir, 'run')),
          findOpenPullRequest: () => null,
          onStoragePush: () => {},
          readTask: () => ({ title: 'Feat(x): y', body: '' }),
          runLocalChecks: () => {
            started.push('local checks')
            return { passed: true, output: 'local' }
          }
        })
        const result = await tools.runChecks()
        if (named) {
          expect(result).toEqual({ ok: true, result: { passed: true, output: 'local' } })
          expect(started).toEqual(['local checks'])
          return
        }
        expect(result).toMatchObject({ ok: false, error: { check: 'protected-path' } })
        if (!result.ok) {
          expect(result.error.output).toContain('- `.vinaya/hooks/pre-commit`')
          expect(result.error.output).toContain('Restore each file as the default branch has it')
          expect(result.error.output).toContain('widen_surface')
        }
        expect(started).toEqual([])
      })
    }
  }

  test('a staged body the opening checks refuse is refused at once, and nothing is saved', async () => {
    const dir = repo()
    const store = stagedPullRequestStore(join(dir, 'run'))
    const tools = withV2DevTools(baseTools([]), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/1',
      store,
      findOpenPullRequest: () => null,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      validateBody: async () => ({ ok: false, reason: 'closes-n: no Closes line', code: 'bare-digits' })
    })
    const result = await tools.openPullRequest('t', 'no closes')
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).toContain('closes-n: no Closes line')
    if (!result.ok) {
      expect(result.error.check).toBe('pr-body')
      expect(result.error.reason).toBe('bare-digits')
    }
    expect(store.read()).toBeNull()
  })

  test('a body refused for an unreadable diff carries the changed-files-unreadable reason', async () => {
    const dir = repo()
    const store = stagedPullRequestStore(join(dir, 'run'))
    const tools = withV2DevTools(baseTools([]), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/1',
      store,
      findOpenPullRequest: () => null,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      validateBody: async () => ({ ok: false, reason: 'unreadable', code: 'changed-files-unreadable' })
    })
    const result = await tools.openPullRequest('t', 'body')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.check).toBe('pr-body')
      expect(result.error.reason).toBe('changed-files-unreadable')
    }
  })

  test('a staged body refused only because the Issue comments could not be read waits for the code host', async () => {
    const dir = repo()
    const store = stagedPullRequestStore(join(dir, 'run'))
    const tools = withV2DevTools(baseTools([]), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/1',
      store,
      findOpenPullRequest: () => null,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      validateBody: async () => ({
        ok: false,
        reason: 'task-issue-comments: could not read the comments\ngh: Service Unavailable (HTTP 503)',
        code: 'body-check',
        outage: true
      })
    })
    const result = await tools.openPullRequest('t', 'body')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.retryDisposition).toBe('after_reset')
      expect(result.error.errorClass).toBe('dependency_unavailable')
      expect(result.error.fix).toContain('tooling_unavailable')
      expect(result.error.output).toContain('HTTP 503')
    }
    expect(store.read()).toBeNull()
  })

  test('the same outage beside a bare-digits error is an ordinary refusal that carries both messages', async () => {
    const dir = repo()
    const tools = withV2DevTools(baseTools([]), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/1',
      store: stagedPullRequestStore(join(dir, 'run')),
      findOpenPullRequest: () => null,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      validateBody: async () => ({
        ok: false,
        reason: 'body-bare-digits: a bare number; task-issue-comments: gh: Service Unavailable (HTTP 503)',
        code: 'bare-digits'
      })
    })
    const result = await tools.openPullRequest('t', 'body')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.retryDisposition).toBe('same_attempt')
      expect(result.error.output).toContain('a bare number')
      expect(result.error.output).toContain('HTTP 503')
    }
  })

  test('the storage marker is written and removed', () => {
    const dir = repo()
    beginStoragePushes(dir, { runId: 'run-1', branch: 'task/1' })
    const marker = gitPath(dir, 'vinaya/push-mode') as string
    expect(existsSync(marker)).toBe(true)
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({
      version: 1,
      mode: 'storage',
      runId: 'run-1',
      branch: 'task/1',
      pid: process.pid
    })
    endStoragePushes(dir)
    expect(existsSync(marker)).toBe(false)
  })
})

describe('controller-generated output through the version 2 publication tools', () => {
  const HEADER = 'Fix(cli): Share live context'
  const world0 = () => makeWorld()
  const contextFor = (
    world: World,
    agent: 'claude' | 'codex',
    generatedOutputs: GeneratedOutputControl,
    openPr: { number: number } | null,
    baseline?: () => { ok: true } | { ok: false; reason: string },
    logPath?: string
  ) => {
    const dir = repo()
    const state = createLivePublicationState(BASE)
    state.turnPreHead = world.head
    const base = createLiveDeveloperContext({
      d: fakeDeps(world),
      task: 8,
      branch: BRANCH,
      repo: null,
      worktree: '/worktree',
      runtimeRoot: dir,
      loopLogPath: logPath ?? join(dir, 'driver.log'),
      state,
      agent,
      round: () => 1,
      generatedOutputs,
      helpers: {
        ownChangesRangeBase: (_worktree, b) => b,
        defaultGitWorktreeUntrackedPaths: () => [],
        worktreeCheckEnv: (input) => ({ BRANCH: input.branch })
      }
    })
    return withV2DevTools(base, {
      worktreePath: dir,
      runId: 'run-1',
      branch: BRANCH,
      store: stagedPullRequestStore(join(dir, 'run')),
      findOpenPullRequest: () => openPr,
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      ...(baseline
        ? {
            checkBaseline: baseline,
            readyTestsPolicy: () => ({ mode: 'ci' as const, workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' })
          }
        : {})
    })
  }

  for (const agent of ['claude', 'codex'] as const) {
    test(`${agent}: a deterministic generator publishes once, and the controller's commit is the pushed head`, async () => {
      const world = world0()
      const fixture = makeGeneratedOutputRepo()
      try {
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 2\n')
        fixture.commit('Feat(engine): change the loop')
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main']
        })
        // The fake world's head is not a fixture commit: the real control runs over the fixture's own head.
        const tools = contextFor(
          world,
          agent,
          {
            produce: (_head, onStep) => control.produce(fixture.git('rev-parse', 'HEAD').trim(), onStep),
            verify: control.verify
          },
          null
        )
        expect(await tools.publishChanges(HEADER)).toMatchObject({ ok: true, result: { pushedHead: 'commit-1' } })
        expect(world.commits).toEqual([HEADER])
        expect(fixture.git('log', '-1', '--format=%B')).toContain('Vinaya-Generated-Output: loop-scenario-baseline')
        expect(fixture.git('rev-list', '--count', 'origin/main..HEAD').trim()).toBe('2')
        // A second publication finds the output current and makes no second generated commit.
        await tools.publishChanges(HEADER)
        expect(fixture.git('rev-list', '--count', 'origin/main..HEAD').trim()).toBe('2')
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: a failing or nondeterministic generator stops before publication and keeps the commit`, async () => {
      const dir = repo()
      const history = createGitHistory(dir)
      let n = 0
      const flaky = {
        produce: () =>
          produceGeneratedCommit({
            worktree: dir,
            commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(),
            config: { 'loop-scenario-baseline': [CORPUS_REL] },
            history,
            impl: () => new Map([[CORPUS_REL, Buffer.from(`run ${n++}`)]]),
            recordEvidence: () => {}
          }),
        verify: () => new Set<string>()
      }
      const nondeterministic = world0()
      const stopped = await contextFor(nondeterministic, agent, flaky, null).publishChanges(HEADER)
      expect(stopped.ok).toBe(false)
      if (!stopped.ok) {
        expect(stopped.error.check).toBe('generated-output')
        expect(stopped.error.output).toContain('different paths or bytes')
      }
      expect(nondeterministic.pushes).toHaveLength(0)
      expect(nondeterministic.commits).toEqual([HEADER])

      const failing = world0()
      const failed = await contextFor(
        failing,
        agent,
        { produce: () => ({ ok: false, reason: 'boom' }), verify: () => new Set() },
        null
      ).publishChanges(HEADER)
      expect(failed.ok).toBe(false)
      expect(failing.pushes).toHaveLength(0)
    })

    /**
     * A repository whose default branch holds a process definition, a published package and the loop scenario
     * corpus, with every registered generator listed. The branch is cut from that default branch.
     */
    const publicationRepo = () => {
      const PROCESS = 'harness/processes/vinaya-strict'
      const SNAPSHOT = 'scripts/package-compat/snapshot.json'
      const fixture = makeGeneratedOutputRepo({
        'managed-files': ['AGENTS.md'],
        'process-version': [`${PROCESS}/process.yaml`],
        'package-compat-snapshot': [SNAPSHOT],
        'loop-scenario-baseline': [CORPUS_REL]
      })
      fixture.git('checkout', '-q', 'main')
      fixture.write(`${PROCESS}/process.yaml`, 'version: 1.0.0\nflow: loops/flow.yaml\nroles:\n  - developer\n')
      fixture.write(`${PROCESS}/executing/actions.ts`, 'export const binding = 1\n')
      fixture.write(
        SNAPSHOT,
        `${JSON.stringify({ schema: 's', schemaVersion: 1, packages: { '@x/pkg': { dir: 'packages/pkg', internalModules: [], subpaths: {}, files: [] } } })}\n`
      )
      fixture.write('packages/pkg/src/index.ts', 'export const a = 1\n')
      fixture.write('AGENTS.md', 'old pointer\n')
      fixture.commit('Chore: seed the default branch')
      fixture.git('branch', '-f', 'origin/main', 'main')
      fixture.git('checkout', '-q', '-B', 'task/fixture/1', 'main')
      const programs: string[] = []
      const runProgram = (cwd: string, args: string[]) => {
        programs.push(args[0] === 'scripts/package-compat/facts.ts' ? 'package' : 'managed')
        if (args[0] === 'scripts/package-compat/facts.ts') {
          writeFileSync(join(cwd, SNAPSHOT), `${JSON.stringify({ regenerated: true })}\n`)
          return { ok: true, output: '' }
        }
        writeFileSync(join(cwd, 'AGENTS.md'), 'new pointer\n')
        return { ok: true, output: `${JSON.stringify({ ok: true, changed: ['AGENTS.md'] })}\n` }
      }
      return { fixture, PROCESS, SNAPSHOT, programs, runProgram }
    }

    test(`${agent}: the first publication refreshes the baseline, managed files, version and package snapshot in order`, async () => {
      const { fixture, PROCESS, SNAPSHOT, programs, runProgram } = publicationRepo()
      try {
        fixture.write(`${PROCESS}/executing/actions.ts`, 'export const binding = 2\n')
        fixture.write('packages/pkg/src/index.ts', 'export const a = 2\nexport const b = 1\n')
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 3\n')
        fixture.commit('Feat(engine): change a governed binding, a published source and a loop file')
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main'],
          runProgram
        })
        const tools = contextFor(
          world0(),
          agent,
          {
            produce: (_head, onStep) => control.produce(fixture.git('rev-parse', 'HEAD').trim(), onStep),
            verify: control.verify
          },
          null
        )
        expect(await tools.publishChanges(HEADER)).toMatchObject({ ok: true })
        const trailers = fixture
          .git(
            'log',
            '--reverse',
            '--format=%(trailers:key=Vinaya-Generated-Output,valueonly,separator=)',
            'origin/main..HEAD'
          )
          .split('\n')
          .filter((line) => line.trim() !== '')
        // The developer's commit first, then each generator in the controller's order over the tree before it.
        expect(trailers).toEqual([
          'managed-files',
          'process-version',
          'package-compat-snapshot',
          'loop-scenario-baseline'
        ])
        expect(fixture.git('show', `HEAD:${PROCESS}/process.yaml`)).toContain('version: 1.0.1')
        expect(fixture.git('show', `HEAD:${SNAPSHOT}`)).toContain('regenerated')
        expect(fixture.git('show', 'HEAD:AGENTS.md')).toBe('new pointer\n')
        expect(fixture.git('show', `HEAD:${CORPUS_REL}`)).not.toContain('0'.repeat(64))
        // Each generator ran twice (the determinism proof); the package writer only because its trigger fired.
        expect(programs).toEqual(['managed', 'managed', 'package', 'package'])
        const observations = readFileSync(join(fixture.root, 'generated-output', '8.observations.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(
            (line) =>
              JSON.parse(line) as { generator: string; triggered: boolean; outputDigest: string; elapsedMs: number }
          )
        expect(observations.map((o) => [o.generator, o.triggered])).toEqual([
          ['managed-files', true],
          ['process-version', true],
          ['package-compat-snapshot', true],
          ['loop-scenario-baseline', true]
        ])
        expect(observations.every((o) => /^[0-9a-f]{64}$/.test(o.outputDigest) && o.elapsedMs >= 0)).toBe(true)
        // The controller's own commits are accounted for by their generators: no Developer change remains for them.
        expect([...control.verify(fixture.git('rev-parse', 'HEAD').trim())].sort()).toEqual(
          ['AGENTS.md', CORPUS_REL, `${PROCESS}/process.yaml`, SNAPSHOT].sort()
        )
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: a change that moves no governed file and no published source runs neither the version nor the package writer`, async () => {
      const { fixture, PROCESS, programs } = publicationRepo()
      try {
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 9\n')
        fixture.write('packages/pkg/tests/index.test.ts', 'export {}\n')
        fixture.commit('Feat(engine): change a loop file and a test')
        // Every managed file is current on this branch, so the installer has nothing to write.
        const quiet = (_cwd: string, args: string[]) => {
          programs.push(args[0] === 'scripts/package-compat/facts.ts' ? 'package' : 'managed')
          return { ok: true, output: `${JSON.stringify({ ok: true, changed: [] })}\n` }
        }
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main'],
          runProgram: quiet
        })
        const tools = contextFor(
          world0(),
          agent,
          {
            produce: (_head, onStep) => control.produce(fixture.git('rev-parse', 'HEAD').trim(), onStep),
            verify: control.verify
          },
          null
        )
        expect(await tools.publishChanges(HEADER)).toMatchObject({ ok: true })
        expect(programs.filter((p) => p === 'package')).toEqual([])
        expect(fixture.git('show', `HEAD:${PROCESS}/process.yaml`)).toContain('version: 1.0.0')
        const observed = readFileSync(join(fixture.root, 'generated-output', '8.observations.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { generator: string; triggered: boolean })
        expect(observed.find((o) => o.generator === 'package-compat-snapshot')?.triggered).toBe(false)
        expect(observed.find((o) => o.generator === 'process-version')?.triggered).toBe(false)
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: a managed regeneration that writes an unlisted path stops before publication and keeps the work`, async () => {
      const { fixture } = publicationRepo()
      try {
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 4\n')
        fixture.commit('Feat(engine): change a loop file')
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main'],
          runProgram: (cwd) => {
            writeFileSync(join(cwd, '.mcp.json'), '{}\n')
            return { ok: true, output: `${JSON.stringify({ ok: true, changed: ['.mcp.json'] })}\n` }
          }
        })
        const world = world0()
        const stopped = await contextFor(
          world,
          agent,
          {
            produce: (_head, onStep) => control.produce(fixture.git('rev-parse', 'HEAD').trim(), onStep),
            verify: control.verify
          },
          null
        ).publishChanges(HEADER)
        expect(stopped.ok).toBe(false)
        if (!stopped.ok) {
          expect(stopped.error.check).toBe('generated-output')
          expect(stopped.error.output).toContain('.mcp.json')
        }
        expect(world.pushes).toHaveLength(0)
        expect(fixture.git('rev-list', '--count', 'origin/main..HEAD').trim()).toBe('1')
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: the loop baseline guard still refuses first when the default branch lists no generator`, async () => {
      const world = world0()
      const produce = mock(() => ({ ok: true as const, committed: null }))
      const tools = contextFor(world, agent, { produce, verify: () => new Set() }, { number: 4 }, () => ({
        ok: false,
        reason: 'stale baseline'
      }))
      const refused = await tools.publishChanges(HEADER)
      expect(refused.ok).toBe(false)
      if (!refused.ok) expect(refused.error.check).toBe('loop-baseline')
      expect(produce).not.toHaveBeenCalled()
      expect(world.pushes).toHaveLength(0)
    })

    test(`${agent}: the driver log during regeneration names each step before the next one starts`, async () => {
      const { fixture, PROCESS, programs, runProgram } = publicationRepo()
      const logPath = join(repo(), 'driver.log')
      const readLog = (): string => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '')
      const seen: { program: string; log: string }[] = []
      try {
        fixture.write(`${PROCESS}/executing/actions.ts`, 'export const binding = 2\n')
        fixture.write('packages/pkg/src/index.ts', 'export const a = 2\nexport const b = 1\n')
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 3\n')
        fixture.commit('Feat(engine): change a governed binding, a published source and a loop file')
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main'],
          // The stand-in program reads the driver log while the regeneration is still running.
          runProgram: (cwd, args) => {
            seen.push({
              program: args[0] === 'scripts/package-compat/facts.ts' ? 'package' : 'managed',
              log: readLog()
            })
            return runProgram(cwd, args)
          }
        })
        const tools = contextFor(
          world0(),
          agent,
          {
            produce: (_head, onStep) => control.produce(fixture.git('rev-parse', 'HEAD').trim(), onStep),
            verify: control.verify
          },
          null,
          undefined,
          logPath
        )
        expect(await tools.publishChanges(HEADER)).toMatchObject({ ok: true })
        expect(programs.length).toBeGreaterThan(0)
        // The start line is in the file when the first program runs.
        const first = seen[0] as { program: string; log: string }
        expect(first.log).toContain(
          'Regenerating the generated files: managed-files, process-version, package-compat-snapshot, loop-scenario-baseline'
        )
        expect(first.log).not.toContain('Generator managed-files')
        // An earlier generator's end line is in the file when a later program runs.
        const later = seen.find((s) => s.program === 'package') as { program: string; log: string }
        expect(later.log).toContain('Generator managed-files: made a new commit')
        expect(later.log).toContain('Generator process-version: made a new commit')
        expect(later.log).not.toContain('Generator package-compat-snapshot')
        // The branch is checked again against the real history: every generated commit is proved again.
        control.verify(fixture.git('rev-parse', 'HEAD').trim(), driverLogListener(logPath))
        const log = readLog()
        expect(log).toContain('Generator package-compat-snapshot: made a new commit')
        expect(log).toContain('Generator loop-scenario-baseline: made a new commit')
        expect(log).toMatch(/took \d+\.\ds/)
        // The proof of each generated commit is told again when the publication checks the branch.
        expect(log.match(/Proved generated commit [0-9a-f]+ of generator \S+ again: it holds/g)).toHaveLength(4)
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: the driver log during regeneration has a line for output already current and for nothing to do`, async () => {
      const { fixture, programs } = publicationRepo()
      const logPath = join(repo(), 'driver.log')
      try {
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 9\n')
        fixture.commit('Feat(engine): change a loop file')
        const quiet = (_cwd: string, args: string[]) => {
          programs.push(args[0] ?? '')
          return { ok: true, output: `${JSON.stringify({ ok: true, changed: [] })}\n` }
        }
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main'],
          runProgram: quiet
        })
        const tools = contextFor(
          world0(),
          agent,
          {
            produce: (_head, onStep) => control.produce(fixture.git('rev-parse', 'HEAD').trim(), onStep),
            verify: control.verify
          },
          null,
          undefined,
          logPath
        )
        expect(await tools.publishChanges(HEADER)).toMatchObject({ ok: true })
        // The loop baseline commits once; a second publication finds every output current.
        control.produce(fixture.git('rev-parse', 'HEAD').trim(), driverLogListener(logPath))
        const log = readFileSync(logPath, 'utf8')
        expect(log).toContain('Generator managed-files: nothing to do (every managed file is current)')
        expect(log).toContain('Generator process-version: nothing to do')
        expect(log).toContain('Generator loop-scenario-baseline: made a new commit')
        expect(log).toContain('Generator loop-scenario-baseline: its output is already current')
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: the driver log during regeneration has a line for a refused generator`, async () => {
      const { fixture } = publicationRepo()
      const logPath = join(repo(), 'driver.log')
      try {
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 4\n')
        fixture.commit('Feat(engine): change a loop file')
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main'],
          runProgram: (cwd) => {
            writeFileSync(join(cwd, '.mcp.json'), '{}\n')
            return { ok: true, output: `${JSON.stringify({ ok: true, changed: ['.mcp.json'] })}\n` }
          }
        })
        const stopped = await contextFor(
          world0(),
          agent,
          {
            produce: (_head, onStep) => control.produce(fixture.git('rev-parse', 'HEAD').trim(), onStep),
            verify: control.verify
          },
          null,
          undefined,
          logPath
        ).publishChanges(HEADER)
        expect(stopped.ok).toBe(false)
        const log = readFileSync(logPath, 'utf8')
        expect(log).toContain('Generator managed-files: refused (')
        expect(log).toContain('.mcp.json')
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: the driver log during regeneration tells a repeated proof of a commit left without a record`, async () => {
      const { fixture } = publicationRepo()
      try {
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 5\n')
        fixture.commit('Feat(engine): change a loop file')
        const quiet = () => ({ ok: true, output: `${JSON.stringify({ ok: true, changed: [] })}\n` })
        const options = {
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main'],
          runProgram: quiet
        }
        const control = createGeneratedOutputControl(options)
        const head = fixture.git('rev-parse', 'HEAD').trim()
        expect(control.produce(head)).toMatchObject({ ok: true })
        // The evidence is lost, as after a crash; the generated commit is now the tip.
        rmSync(join(fixture.root, 'generated-output'), { recursive: true, force: true })
        const lines: string[] = []
        const again = createGeneratedOutputControl({ ...options, task: 9 })
        again.produce(fixture.git('rev-parse', 'HEAD').trim(), (step) => {
          if (step.step === 'proof') lines.push(`${step.generator} ${step.result}`)
        })
        expect(lines).toEqual(['loop-scenario-baseline proven'])
      } finally {
        fixture.cleanup()
      }
    })

    test(`${agent}: the driver log during regeneration: a line that cannot be written or a listener that throws changes no commit or refusal`, async () => {
      const fixture = makeGeneratedOutputRepo()
      try {
        fixture.write(FIXTURE_LOOP_FILE, 'export const a = 2\n')
        fixture.commit('Feat(engine): change the loop')
        const control = createGeneratedOutputControl({
          worktree: fixture.root,
          runtimeRoot: fixture.root,
          task: 8,
          trustedRefs: () => ['origin/main']
        })
        const head = fixture.git('rev-parse', 'HEAD').trim()
        const throwing = () => {
          throw new Error('listener failed')
        }
        expect(control.produce(head, throwing)).toMatchObject({ ok: true })
        expect(fixture.git('rev-list', '--count', 'origin/main..HEAD').trim()).toBe('2')
        expect(control.verify(fixture.git('rev-parse', 'HEAD').trim(), throwing).size).toBeGreaterThan(0)
        // The same publication with a driver log that cannot be created.
        const other = makeGeneratedOutputRepo()
        try {
          other.write(FIXTURE_LOOP_FILE, 'export const a = 2\n')
          other.commit('Feat(engine): change the loop')
          const otherControl = createGeneratedOutputControl({
            worktree: other.root,
            runtimeRoot: other.root,
            task: 8,
            trustedRefs: () => ['origin/main']
          })
          const world = world0()
          const published = await contextFor(
            world,
            agent,
            {
              produce: (_h, onStep) => otherControl.produce(other.git('rev-parse', 'HEAD').trim(), onStep),
              verify: otherControl.verify
            },
            null,
            undefined,
            '/dev/null/never/driver.log'
          ).publishChanges(HEADER)
          expect(published).toMatchObject({ ok: true })
          expect(other.git('rev-list', '--count', 'origin/main..HEAD').trim()).toBe('2')
        } finally {
          other.cleanup()
        }
      } finally {
        fixture.cleanup()
      }
    })
  }
})

describe('the package snapshot trigger reads pinned inputs', () => {
  const SNAP = JSON.stringify({
    schema: 's',
    schemaVersion: 1,
    packages: {
      '@x/pkg': {
        dir: 'packages/pkg',
        internalModules: [{ path: 'dist/a.js', source: 'harness/shared/a.ts', reason: 'r' }],
        subpaths: {},
        files: []
      }
    }
  })
  const manifest = (fields: Record<string, unknown>) => JSON.stringify({ name: '@x/pkg', ...fields })
  const decide = async (
    changed: string[],
    head: Record<string, string> = {},
    base: Record<string, string> = {},
    snapshotText: string | null = SNAP
  ) => {
    const facts = (await import(join(import.meta.dir, '../../../../../../scripts/package-compat/facts.ts'))) as {
      compatTrigger: (input: unknown) => { triggered: boolean; reasons: string[] }
    }
    return facts.compatTrigger({
      snapshotText,
      changed,
      readHead: (path: string) => head[path] ?? null,
      readBase: (path: string) => base[path] ?? null
    })
  }

  test('a shipping manifest field fires; a field that ships nothing does not', async () => {
    const path = 'packages/pkg/package.json'
    expect(
      (await decide([path], { [path]: manifest({ exports: { '.': 'a' } }) }, { [path]: manifest({ exports: {} }) }))
        .triggered
    ).toBe(true)
    expect(
      (await decide([path], { [path]: manifest({ version: '2.0.0' }) }, { [path]: manifest({ version: '1.0.0' }) }))
        .triggered
    ).toBe(false)
  })

  test('published source and a reviewed internal module fire; tests, docs and unrelated harness source do not', async () => {
    expect((await decide(['packages/pkg/src/a.ts'])).triggered).toBe(true)
    expect((await decide(['harness/shared/a.ts'])).triggered).toBe(true)
    expect(
      (await decide(['packages/pkg/tests/a.test.ts', 'packages/pkg/README.md', 'harness/other/b.ts'])).triggered
    ).toBe(false)
  })

  test('an added or removed file and a tsconfig edit under a published folder fire; an edit of a file present in both does not', async () => {
    const asset = 'packages/pkg/assets/logo.svg'
    expect((await decide([asset], { [asset]: 'x' }, {})).triggered).toBe(true)
    expect((await decide([asset], {}, { [asset]: 'x' })).triggered).toBe(true)
    expect((await decide([asset], { [asset]: 'y' }, { [asset]: 'x' })).triggered).toBe(false)
    expect(
      (
        await decide(
          ['packages/pkg/tsconfig.build.json'],
          { 'packages/pkg/tsconfig.build.json': '{}' },
          { 'packages/pkg/tsconfig.build.json': '{ }' }
        )
      ).triggered
    ).toBe(true)
    expect(
      (await decide(['packages/pkg/tests/new.test.ts'], { 'packages/pkg/tests/new.test.ts': 'x' }, {})).triggered
    ).toBe(false)
  })

  const PROCESS = 'harness/processes/vinaya-strict'
  const SHIPPED = JSON.stringify({
    schema: 's',
    schemaVersion: 1,
    packages: {
      '@x/pkg': {
        dir: 'packages/pkg',
        internalModules: [],
        subpaths: {},
        files: [
          'dist/types/harness/kernel/loader.d.ts',
          'dist/types/harness/kernel/view.d.ts',
          'dist/vinaya-strict/executing/developer/doctrine.md',
          'dist/vinaya-strict/process.yaml'
        ]
      }
    }
  })
  const against = (path: string, head: string | null, base: string | null) =>
    decide([path], head === null ? {} : { [path]: head }, base === null ? {} : { [path]: base }, SHIPPED)

  test('trigger: a changed or removed file whose type file the snapshot lists starts the rebuild and is named', async () => {
    for (const path of ['harness/kernel/loader.ts', 'harness/kernel/view.tsx']) {
      for (const head of ['b', null]) {
        expect(await against(path, head, 'a')).toEqual({
          triggered: true,
          reasons: [`${path}: its type file is shipped`]
        })
      }
    }
  })

  test.each([
    'harness/processes/vinaya-strict/checks/bin/check-new.ts',
    'harness/processes/vinaya-strict/doctrine/new-page.md'
  ])('trigger: adding or removing %s starts the rebuild', async (path) => {
    expect((await against(path, 'a', null)).reasons).toEqual([`${path}: a harness file was added or removed`])
    expect((await against(path, null, 'a')).triggered).toBe(true)
  })

  test('trigger: a changed program table starts the rebuild', async () => {
    const path = `${PROCESS}/tools/programs.ts`
    expect((await against(path, 'b', 'a')).reasons).toEqual([`${path}: the table of shipped programs changed`])
  })

  test.each([`${PROCESS}/executing/developer/new.test.ts`, `${PROCESS}/new.test.ts`])(
    'trigger: adding or removing the test %s in a shipped folder starts the rebuild',
    async (path) => {
      expect((await against(path, 'a', null)).reasons).toEqual([
        `${path}: a test was added to or removed from a shipped folder`
      ])
      expect((await against(path, null, 'a')).triggered).toBe(true)
    }
  )

  test('trigger: an unlisted harness edit, an edited test and a test of an unshipped folder start nothing', async () => {
    const quiet = { triggered: false, reasons: [] }
    expect(await against('harness/kernel/other.ts', 'b', 'a')).toEqual(quiet)
    expect(await against(`${PROCESS}/doctrine/page.md`, 'b', 'a')).toEqual(quiet)
    expect(await against(`${PROCESS}/executing/developer/old.test.ts`, 'b', 'a')).toEqual(quiet)
    for (const path of [`${PROCESS}/tools/new.test.ts`, 'harness/kernel/new.test.ts']) {
      expect(await against(path, 'a', null)).toEqual(quiet)
      expect(await against(path, null, 'a')).toEqual(quiet)
    }
  })

  test('the snapshot, the release group and an unreadable snapshot fire', async () => {
    expect((await decide(['scripts/package-compat/snapshot.json'])).triggered).toBe(true)
    expect((await decide(['.changeset/config.json'])).triggered).toBe(true)
    expect((await decide([], {}, {}, null)).triggered).toBe(true)
    expect((await decide([])).triggered).toBe(false)
  })
})

describe('runReadyGateLive', () => {
  const withHook = (dir: string, body: string) => {
    const hooks = join(dir, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-push'), `#!/bin/sh\n${body}\n`)
    chmodSync(join(hooks, 'pre-push'), 0o755)
  }

  const headOf = (dir: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()

  test('runs the hook in ready mode against the default branch, with the push ref line on its stdin', async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, 'read line; echo "mode=$VINAYA_PUSH_MODE base=$VINAYA_PUSH_BASE ref=$line"; exit 0')
    const result = await runReadyGateLive({ worktreePath: dir, branch: 'task/issue-1', head, remoteHead: head })
    expect(result.passed).toBe(true)
    expect(result.output).toContain(
      `mode=ready base=origin/main ref=refs/heads/task/issue-1 ${head} refs/heads/task/issue-1 ${head}`
    )
  })

  test.each(JAVA_HOME_CASES)('the hook sees the JAVA_HOME of the process when it is %s', async (_, value, shown) => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, 'echo "java=${JAVA_HOME-<unset>}"; exit 0')
    const result = await withJavaHome(value, () =>
      runReadyGateLive({ worktreePath: dir, branch: 'task/issue-1', head, remoteHead: head })
    )
    expect(result.passed).toBe(true)
    expect(result.output).toContain(`java=${shown}`)
  })

  test('refuses, without running the hook, when the worktree head is not the approved head', async () => {
    const dir = repo()
    withHook(dir, 'echo HOOK-RAN; exit 0')
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head: 'f'.repeat(40),
      remoteHead: null
    })
    expect(result.passed).toBe(false)
    expect(result.output).toContain('not the approved head')
    expect(result.output).not.toContain('HOOK-RAN')
  })

  test('refuses, without running the hook, when the worktree holds uncommitted changes', async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, 'echo HOOK-RAN; exit 0')
    writeFileSync(join(dir, 'stray.ts'), 'export {}\n')
    const result = await runReadyGateLive({ worktreePath: dir, branch: 'task/issue-1', head, remoteHead: head })
    expect(result.passed).toBe(false)
    expect(result.output).toContain('uncommitted changes')
    expect(result.output).not.toContain('HOOK-RAN')
  })

  test('a refusing hook with no fresh record fails every test (`all`)', async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, 'echo refused; exit 1')
    const result = await runReadyGateLive({ worktreePath: dir, branch: 'task/issue-1', head, remoteHead: head })
    expect(result.passed).toBe(false)
    expect(result.failed).toBe('all')
  })

  test('a confirmed remote head still needs the native ready-test result', async () => {
    const dir = repo()
    mkdirSync(join(dir, 'scripts', 'test-suites'), { recursive: true })
    writeFileSync(join(dir, 'scripts', 'test-suites', 'local-run.ts'), '')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'Require native proof'], {
      cwd: dir
    })
    const head = headOf(dir)
    const url = 'https://github.com/controller/repo.git'
    const functions = liveV2Functions({
      worktreePath: dir,
      branch: 'task/issue-1',
      store: stagedPullRequestStore(join(dir, '.git', 'run')),
      findOpenPullRequest: () => null,
      remoteHead: () => head,
      verifyReadyHead: () => head,
      remoteUrl: url,
      openWithDeveloperTool: async () => {
        throw new Error('unexpected open')
      }
    })
    expect(await functions.runReadyGate({ head })).toMatchObject({ passed: false, failed: 'all' })
    const evidence = readFileSync(join(dir, '.git', 'run', 'ready-gate-result.json'), 'utf8')
    expect(evidence).toContain('no pre-push hook to prove the native ready tests')
  })

  test('reads only the named repository and distinguishes an absent task ref from an unreadable repository', () => {
    const controller = repo()
    const unrelated = repo()
    const head = headOf(controller)
    const branch = 'task/issue-1'
    execFileSync('git', ['update-ref', `refs/heads/${branch}`, head], { cwd: controller })
    const suffix = `refs/heads/other/refs/heads/${branch}`
    execFileSync('git', ['update-ref', suffix, head], { cwd: controller })
    execFileSync('git', ['branch', '-m', 'unrelated'], { cwd: unrelated })
    execFileSync('git', ['remote', 'add', 'origin', unrelated], { cwd: controller })
    const read = (path: string, name = branch) =>
      remoteHeadOf({ resolveHead: (ref) => readPublicationRef(path, ref) }, name)
    expect(read(controller)).toBe(head)
    execFileSync('git', ['update-ref', '-d', `refs/heads/${branch}`], { cwd: controller })
    expect(read(controller)).toBeNull()
    expect(read(unrelated)).toBeNull()
    expect(read(controller, 'task/issue')).toBeNull()
    expect(() => read(join(controller, 'missing'))).toThrow()
  })

  for (const recorded of ['fresh', 'stale', 'missing', 'passed'] as const) {
    test(`a failed ready push immediately logs only its files and wall time (${recorded})`, async () => {
      const dir = repo()
      const head = headOf(dir)
      if (recorded !== 'missing') {
        const path = gitPath(dir, LAST_PUSH_RESULT) as string
        mkdirSync(join(dir, '.git', 'vinaya'), { recursive: true })
        writeFileSync(
          path,
          JSON.stringify({
            version: 1,
            outcome: recorded === 'passed' ? 'passed' : 'failed',
            head: recorded === 'stale' ? 'old' : head,
            failed: ['a.test.ts', 'b.test.ts'],
            selection: null
          })
        )
      }
      withHook(dir, 'echo private-test-output; exit 1')
      const lines: string[] = []
      let tick = 0
      const result = await runReadyGateLive({
        worktreePath: dir,
        branch: 'task/issue-1',
        head,
        remoteHead: head,
        now: () => (tick++ === 0 ? 1000 : 3500),
        log: (line) => lines.push(line)
      })
      expect(result.passed).toBe(false)
      const failures = lines.filter((line) => line.startsWith('ready push failed:'))
      expect(failures).toEqual([
        `ready push failed: ${recorded === 'fresh' ? 'a.test.ts, b.test.ts' : 'all'}; wall time 2500 ms`
      ])
      expect(lines.join('\n')).not.toContain('private-test-output')
    })
  }

  test('a failed ready push logs its failing files and, apart, the scheduled files no runner reported', async () => {
    const dir = repo()
    const head = headOf(dir)
    mkdirSync(join(dir, '.git', 'vinaya'), { recursive: true })
    writeFileSync(
      gitPath(dir, LAST_PUSH_RESULT) as string,
      JSON.stringify({
        version: 1,
        outcome: 'failed',
        head,
        failed: ['a.test.ts', 'b.test.ts'],
        unreported: ['b.test.ts'],
        selection: null
      })
    )
    withHook(dir, 'exit 1')
    const lines: string[] = []
    let tick = 0
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      now: () => (tick++ === 0 ? 1000 : 3500),
      log: (line) => lines.push(line)
    })
    expect(result.failed).toEqual(['a.test.ts', 'b.test.ts'])
    expect(lines.filter((line) => line.startsWith('ready push failed:'))).toEqual([
      'ready push failed: a.test.ts; not reported by its runner: b.test.ts; wall time 2500 ms'
    ])
  })

  test('a repository with no pre-push hook is the logged no-local-tests state, not a silent pass', async () => {
    const dir = repo()
    const lines: string[] = []
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'b',
      head: headOf(dir),
      remoteHead: null,
      log: (line) => lines.push(line)
    })
    expect(result.passed).toBe(true)
    expect(result.localTests).toBe('none')
    expect(lines.join('\n')).toContain(NO_LOCAL_TESTS_MARKER)
  })

  test('a hook that declares no test runner is the logged no-local-tests state', async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, `echo "${NO_LOCAL_TESTS_MARKER} (no test runner declared)"; exit 0`)
    const lines: string[] = []
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      log: (line) => lines.push(line)
    })
    expect(result.passed).toBe(true)
    expect(result.localTests).toBe('none')
    expect(lines.some((line) => line.includes(NO_LOCAL_TESTS_MARKER))).toBe(true)
  })

  test('logs the containment backend before the tests start', async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, 'exit 0')
    const lines: string[] = []
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      registryDir: join(dir, 'registry'),
      log: (line) => lines.push(line)
    })
    expect(result.passed).toBe(true)
    expect(result.localTests).toBeUndefined()
    expect(lines[0]).toContain('containment backend: registry')
  })

  describe('the deadline', () => {
    // A fake clock: the deadline fires at once and records the limit it was asked for.
    const fakeClock = () => {
      const asked: number[] = []
      const startDeadline = (fire: () => void, ms: number) => {
        asked.push(ms)
        fire()
        return () => {}
      }
      return { asked, startDeadline }
    }
    const hangingHook = (dir: string) => withHook(dir, 'sleep 30')

    test('a configured limit is the deadline, and the timeout line names those minutes', async () => {
      const dir = repo()
      const head = headOf(dir)
      hangingHook(dir)
      const clock = fakeClock()
      const lines: string[] = []
      const result = await runReadyGateLive({
        worktreePath: dir,
        branch: 'task/issue-1',
        head,
        remoteHead: head,
        deadlineMs: 45 * 60_000,
        startDeadline: clock.startDeadline,
        log: (line) => lines.push(line)
      })
      expect(clock.asked).toEqual([45 * 60_000])
      expect(result.timedOut).toBe(true)
      expect(result.limitMinutes).toBe(45)
      expect(lines).toContain('ready push: timed out after 45 min; the test run was stopped')
    })

    test('the default of twenty minutes applies when no limit is given', async () => {
      const dir = repo()
      const head = headOf(dir)
      hangingHook(dir)
      const clock = fakeClock()
      const lines: string[] = []
      const result = await runReadyGateLive({
        worktreePath: dir,
        branch: 'task/issue-1',
        head,
        remoteHead: head,
        startDeadline: clock.startDeadline,
        log: (line) => lines.push(line)
      })
      expect(clock.asked).toEqual([READY_GATE_DEADLINE_MS])
      expect(result.limitMinutes).toBe(20)
      expect(lines).toContain('ready push: timed out after 20 min; the test run was stopped')
    })

    test('a stopped run reports how many files the selector had chosen for this commit', async () => {
      const dir = repo()
      const head = headOf(dir)
      hangingHook(dir)
      mkdirSync(join(dir, '.git', 'vinaya'), { recursive: true })
      writeFileSync(
        join(dir, '.git', SELECTION_NOTE),
        JSON.stringify({
          version: 1,
          mode: 'full',
          head,
          fullCount: 3,
          selected: ['a.test.ts', 'b.test.ts', 'c.test.ts']
        })
      )
      const result = await runReadyGateLive({
        worktreePath: dir,
        branch: 'task/issue-1',
        head,
        remoteHead: head,
        startDeadline: fakeClock().startDeadline
      })
      expect(result.selectedCount).toBe(3)
    })

    test('a note left by another commit is not counted', async () => {
      const dir = repo()
      const head = headOf(dir)
      hangingHook(dir)
      mkdirSync(join(dir, '.git', 'vinaya'), { recursive: true })
      writeFileSync(
        join(dir, '.git', SELECTION_NOTE),
        JSON.stringify({ version: 1, mode: 'full', head: 'old', fullCount: 1, selected: ['a.test.ts'] })
      )
      const result = await runReadyGateLive({
        worktreePath: dir,
        branch: 'task/issue-1',
        head,
        remoteHead: head,
        startDeadline: fakeClock().startDeadline
      })
      expect(result.selectedCount).toBeUndefined()
    })

    test('the live functions pass the policy limit to the ready push', async () => {
      const dir = repo()
      const head = headOf(dir)
      hangingHook(dir)
      const clock = fakeClock()
      const functions = liveV2Functions({
        worktreePath: dir,
        branch: 'task/issue-1',
        store: stagedPullRequestStore(join(dir, 'run')),
        findOpenPullRequest: () => null,
        remoteHead: () => head,
        openWithDeveloperTool: async () => ({ ok: false, error: { message: 'unused' } }) as never,
        readyPushDeadlineMs: () => 90 * 60_000,
        startDeadline: clock.startDeadline
      })
      const gate = await functions.runReadyGate({ head })
      expect(clock.asked).toEqual([90 * 60_000])
      expect(gate.limitMinutes).toBe(90)
    })
  })

  test('the hook starts only once its registration is acknowledged, in its own process group', async () => {
    const dir = repo()
    const head = headOf(dir)
    const registry = join(dir, 'registry')
    // The hook reports whether a registration for its process group's leader (the live wrapper) existed when it
    // started, and its group. The wrapper stays group leader, so the hook runs inside the wrapper's registered group.
    withHook(
      dir,
      `pg=$(ps -o pgid= -p $$ | tr -d ' '); found=$(grep -l "pid.:$pg," "${registry}"/*/*.json 2>/dev/null | head -1); echo "registered=\${found:+yes} pgid=$pg pid=$$"; exit 0`
    )
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      registryDir: registry
    })
    expect(result.output).toContain('registered=yes')
    const match = /pgid=(\d+) pid=(\d+)/.exec(result.output)
    // Its own process group: led by the wrapper, never the test runner's group.
    const runnerGroup = execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim()
    expect(match?.[1]).toBeDefined()
    expect(match?.[1]).not.toBe(runnerGroup)
    // The run's registrations are removed once it ends.
    expect(existsSync(registry) ? readdirSync(registry) : []).toEqual([])
  })

  test('the repository hook receives only its explicit environment and no planted driver credentials', async () => {
    const dir = repo()
    const head = headOf(dir)
    const keys = [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'AWS_SECRET_ACCESS_KEY',
      'VINAYA_RUNTIME_DIR',
      'UNDECLARED_TEST_SETTING'
    ]
    const previous = keys.map((key) => process.env[key])
    try {
      for (const key of keys) process.env[key] = 'planted-driver-secret'
      withHook(dir, 'env | sort')
      const result = await runReadyGateLive({
        worktreePath: dir,
        branch: 'task/issue-1',
        head,
        remoteHead: head,
        registryDir: join(dir, 'registry')
      })
      expect(result.passed).toBe(true)
      expect(result.output).not.toContain('planted-driver-secret')
      for (const key of keys) expect(result.output).not.toContain(`${key}=`)
      expect(result.output).toContain('PATH=')
      expect(result.output).toContain('HOME=')
      expect(result.output).toContain('TMPDIR=')
      expect(result.output).toContain('VINAYA_PUSH_MODE=ready')
    } finally {
      for (const [i, key] of keys.entries()) {
        if (previous[i] === undefined) delete process.env[key]
        else process.env[key] = previous[i]
      }
    }
  })

  test('the selected tests see their own temp folder, removed when the run ends', async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, 'echo "tmp=$TMPDIR"; touch "$TMPDIR/left-behind"; exit 0')
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      registryDir: join(dir, 'registry')
    })
    const tmp = /tmp=(\S+)/.exec(result.output)?.[1] ?? ''
    expect(tmp).toBeTruthy()
    expect(existsSync(tmp)).toBe(false)
  })
})

// The default branch's tip a conflict repair is proven against: read from the driver-built URL and fetched from it,
// never through the worktree's own `origin`, and null when it cannot be read.
describe('readFetchedMainTip', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  const setUp = () => {
    const remote = fixtureDir('main-tip-remote-')
    git(remote, 'init', '-q', '-b', 'main')
    git(remote, 'commit', '-q', '--allow-empty', '-m', 'base')
    const worktree = fixtureDir('main-tip-worktree-')
    git(worktree, 'clone', '-q', remote, '.')
    // A tip the worktree has never seen, and a worktree `origin` that points somewhere else entirely.
    git(remote, 'commit', '-q', '--allow-empty', '-m', 'main moves')
    const tip = git(remote, 'rev-parse', 'HEAD')
    git(worktree, 'remote', 'set-url', 'origin', join(fixtureDir('main-tip-elsewhere-'), 'missing.git'))
    return { remote, worktree, tip }
  }

  test('fetches the tip from the URL into the worktree object store, not through its origin', () => {
    const { remote, worktree, tip } = setUp()
    expect(() => git(worktree, 'cat-file', '-e', `${tip}^{commit}`)).toThrow()
    expect(readFetchedMainTip(worktree, `file://${remote}`)).toBe(tip)
    expect(git(worktree, 'cat-file', '-t', tip)).toBe('commit')
  })

  test('is null when the run names no URL, or the URL cannot be read', () => {
    const { worktree } = setUp()
    expect(readFetchedMainTip(worktree, null)).toBeNull()
    expect(readFetchedMainTip(worktree, `file://${join(worktree, 'no-such-repo')}`)).toBeNull()
  })
})

describe('readyGateEvidence for a repaired head', () => {
  test('a ready push that passed on the pre-merge head never stands in for the merge', async () => {
    const dir = fixtureDir('ready-evidence-repaired-')
    const resultPath = join(dir, 'ready-gate.json')
    const judged = 'a'.repeat(40)
    const merged = 'b'.repeat(40)
    writeFileSync(
      resultPath,
      JSON.stringify({
        head: judged,
        gate: { passed: true, output: 'ok', selection: null, failed: [], wallMs: 1 }
      })
    )
    await expect(readyGateEvidence({ body: 'Closes #1', head: merged, resultPath, worktreePath: dir })).rejects.toThrow(
      'no successful ready-gate result for the approved head'
    )
  })
})

describe('the ready push deferring its selected tests to required CI', () => {
  const headOf = (dir: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
  const withHook = (dir: string, body: string) => {
    const hooks = join(dir, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-push'), `#!/bin/sh\n${body}\n`)
    chmodSync(join(hooks, 'pre-push'), 0o755)
  }
  // What the generated hook's deferral step records: the head and run, bound to the marker the driver wrote.
  const deferringHook = (runId: string) =>
    [
      'm="$(git rev-parse --git-path vinaya/ready-deferral)"',
      '[ -f "$m" ] || { echo "no marker"; exit 0; }',
      'read -r line; set -- $line',
      `printf '{"version":1,"kind":"ready","head":"%s","branch":"task/issue-1","runId":"${runId}","workflow":".github/workflows/ci.yml","check":"Vinaya CI","recordedAt":"now"}' "$2" > "$(git rev-parse --git-path vinaya/ready-tests-deferred.json)"`,
      'echo "vinaya pre-push: tests deferred to required CI"',
      'exit 0'
    ].join('\n')

  test('a marked ready push whose hook deferred reads `deferred` from the head- and run-bound record; the marker is gone after', async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, deferringHook('run-1'))
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      deferTests: true,
      runId: 'run-1'
    })
    expect(result).toMatchObject({
      passed: true,
      localTests: 'deferred',
      requiredCi: { check: 'Vinaya CI' },
      selection: null
    })
    expect(existsSync(gitPath(dir, READY_DEFERRAL_MARKER) as string)).toBe(false)
  })

  test("another run's record, or a push the driver did not mark, is never deferred", async () => {
    const dir = repo()
    const head = headOf(dir)
    withHook(dir, deferringHook('someone-else'))
    const other = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      deferTests: true,
      runId: 'run-1'
    })
    expect(other.localTests).toBeUndefined()
    withHook(dir, deferringHook('run-1'))
    const unmarked = await runReadyGateLive({ worktreePath: dir, branch: 'task/issue-1', head, remoteHead: head })
    expect(unmarked.localTests).toBeUndefined()
    expect(unmarked.output).toContain('no marker')
  })

  test('a nested fixture printing the no-local-tests marker inside a real test run never makes it the no-runner state', async () => {
    const dir = repo()
    // A real test file whose own fixture prints the marker line, committed so the worktree is the approved commit.
    const markerLine = `${NO_LOCAL_TESTS_MARKER} (no test runner declared)`
    writeFileSync(
      join(dir, 'nested.test.ts'),
      `import { test } from 'bun:test'\ntest('prints the marker', () => console.log(${JSON.stringify(markerLine)}))\n`
    )
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'nested'], {
      cwd: dir,
      stdio: 'ignore'
    })
    const head = headOf(dir)
    const recorder = join(
      import.meta.dir,
      '..',
      '..',
      '..',
      '..',
      '..',
      '..',
      'harness',
      'kernel',
      'gates',
      'ring0-hooks',
      'pre-push',
      'pre-push-record-tests.ts'
    )
    const selected = join(dir, 'nested.test.ts')
    const note = JSON.stringify({ version: 1, mode: 'full', head, fullCount: 1, selected: [selected] })
    // The hook's own test step: the selector's note, the real supervised `bun test` run and the real recorder.
    withHook(
      dir,
      [
        `mkdir -p "$(dirname "$(git rev-parse --git-path ${SELECTION_NOTE})")"`,
        `printf '%s' '${note}' > "$(git rev-parse --git-path ${SELECTION_NOTE})"`,
        'log="$TMPDIR/nested-test.log"',
        `bun ${JSON.stringify(recorder)} run ${JSON.stringify(selected)} > "$log" 2>&1 || exit 1`,
        'cat "$log"',
        `bun ${JSON.stringify(recorder)} passed "$log" 1 1>&2`,
        'exit 0'
      ].join('\n')
    )
    const result = await runReadyGateLive({ worktreePath: dir, branch: 'task/issue-1', head, remoteHead: head })
    expect(result.passed).toBe(true)
    expect(result.output.split('\n')).toContain(markerLine)
    expect(result.localTests).toBeUndefined()
    expect(result.selection?.selected).toEqual([selected])
  })

  test('the deferral marker names this driver, the run, the branch and the head, and expires', () => {
    const dir = repo()
    expect(
      beginReadyDeferral(dir, { kind: 'ready', runId: 'run-1', branch: 'task/issue-1', head: 'a'.repeat(40) }, () => 0)
    ).toBe(true)
    const marker = parseDeferralMarker(readFileSync(gitPath(dir, READY_DEFERRAL_MARKER) as string, 'utf8'))
    expect(marker).toMatchObject({
      kind: 'ready',
      runId: 'run-1',
      branch: 'task/issue-1',
      driver: { pid: process.pid }
    })
    expect(Date.parse(marker?.expiresAt ?? '')).toBe(DEFERRAL_MARKER_TTL_MS)
    endReadyDeferral(dir)
    expect(existsSync(gitPath(dir, READY_DEFERRAL_MARKER) as string)).toBe(false)
  })

  test('a starting run removes a deferral marker an earlier run left', () => {
    const dir = repo()
    beginReadyDeferral(dir, { kind: 'repair', runId: 'old', branch: 'task/issue-1', pr: 9 })
    liveV2Functions({
      worktreePath: dir,
      branch: 'task/issue-1',
      store: stagedPullRequestStore(join(dir, 'run')),
      findOpenPullRequest: () => null,
      remoteHead: () => null,
      openWithDeveloperTool: async () => ({ ok: true, result: { prNumber: 1 } })
    })
    expect(existsSync(gitPath(dir, READY_DEFERRAL_MARKER) as string)).toBe(false)
  })

  test('the open step returns the address the open tool reported, and the pr_opened event carries it as url', async () => {
    const { prOpenedEvent } = await import('../flow-v2-events')
    const dir = repo()
    const build = (result: { prNumber: number; url?: string }) =>
      liveV2Functions({
        worktreePath: dir,
        branch: 'task/issue-1',
        store: stagedPullRequestStore(join(dir, 'run')),
        findOpenPullRequest: () => null,
        remoteHead: () => null,
        openWithDeveloperTool: async () => ({ ok: true, result }) as never
      })
    const staged = { title: 't', body: 'b' } as never
    const url = 'https://github.com/o/r/pull/9'
    const withUrl = await build({ prNumber: 9, url }).openPullRequest(staged)
    expect(withUrl).toEqual({ ok: true, pr: 9, url })
    const without = await build({ prNumber: 9 }).openPullRequest(staged)
    expect(without).toEqual({ ok: true, pr: 9 })
    const loop = { id: 'loop-1', task: 1, round: 1 } as never
    expect(prOpenedEvent(loop, 9, 'abc', url)).toMatchObject({ event: 'pr_opened', pr: 9, head: 'abc', url })
    expect(prOpenedEvent(loop, 9, 'abc')).not.toHaveProperty('url')
  })
})

describe('a driver-owned repair push on the run’s own open pull request', () => {
  const marked = (dir: string) => existsSync(gitPath(dir, READY_DEFERRAL_MARKER) as string)

  test('with the default branch opting in, the publish carries a repair marker for that pull request, removed after', async () => {
    const dir = repo()
    let seen: unknown = null
    const base = {
      ...baseTools([]),
      publishChanges: async () => {
        seen = parseDeferralMarker(readFileSync(gitPath(dir, READY_DEFERRAL_MARKER) as string, 'utf8'))
        return { ok: true, result: { pushedHead: 'h2' } }
      }
    } as unknown as DevToolContext
    const tools = withV2DevTools(base, {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/issue-1',
      store: stagedPullRequestStore(join(dir, 'run')),
      findOpenPullRequest: () => ({ number: 9 }),
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      readyTestsPolicy: () => POLICY_CI,
      checkBaseline: () => ({ ok: true })
    })
    expect((await tools.publishChanges('Fix(x): y')).ok).toBe(true)
    expect(seen).toMatchObject({ kind: 'repair', pr: 9, runId: 'run-1', branch: 'task/issue-1' })
    expect(marked(dir)).toBe(false)
  })

  test('no opt-in, a failed policy read or no open pull request writes no repair marker', async () => {
    for (const [policy, open] of [
      [() => ({ mode: 'local' as const }), { number: 9 }],
      [
        () => {
          throw new Error('offline')
        },
        { number: 9 }
      ],
      [() => POLICY_CI, null]
    ] as const) {
      const dir = repo()
      let sawMarker = false
      const base = {
        ...baseTools([]),
        publishChanges: async () => {
          sawMarker = marked(dir)
          return { ok: true, result: { pushedHead: 'h' } }
        }
      } as unknown as DevToolContext
      const tools = withV2DevTools(base, {
        worktreePath: dir,
        runId: 'run-1',
        branch: 'task/issue-1',
        store: stagedPullRequestStore(join(dir, 'run')),
        findOpenPullRequest: () => open,
        onStoragePush: () => {},
        readTask: () => ({ title: 'Feat(x): y', body: '' }),
        readyTestsPolicy: policy
      })
      await tools.publishChanges('Fix(x): y')
      expect(sawMarker).toBe(false)
    }
  })

  test('a stale loop baseline refuses the repair publish before anything runs', async () => {
    const dir = repo()
    const calls: string[] = []
    const tools = withV2DevTools(baseTools(calls), {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/issue-1',
      store: stagedPullRequestStore(join(dir, 'run')),
      findOpenPullRequest: () => ({ number: 9 }),
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      readyTestsPolicy: () => POLICY_CI,
      checkBaseline: () => ({ ok: false, reason: 'refresh the baseline' })
    })
    const result = await tools.publishChanges('Fix(x): y')
    expect(result.ok).toBe(false)
    expect(calls).toEqual([])
    expect(marked(dir)).toBe(false)
  })
})

describe('the explicit Test Plan commands the driver runs at the publication boundary', () => {
  const memoryCache = (): TestRunCache => {
    const store = new Map<string, TestRunCacheRecord>()
    return { get: (key) => store.get(key), set: (key, record) => void store.set(key, record) }
  }
  const headOf = (dir: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
  const counter = () => join(fixtureDir('explicit-counter-'), 'runs')
  const count = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').length : 0)

  test('a command runs once and records its receipt; an unchanged head reuses it; a merge head runs it again', async () => {
    const dir = repo()
    const runs = counter()
    const cache = memoryCache()
    const command = `cd . && printf x >> ${JSON.stringify(runs)}`
    const run = (head: string) =>
      runExplicitCommandsLive({
        worktreePath: dir,
        head,
        branch: 'task/issue-1',
        body: '',
        commands: [command],
        deadlineAt: Date.now() + 60_000,
        cache
      })
    const first = await run(headOf(dir))
    expect(first.outcome).toBe('passed')
    expect(count(runs)).toBe(1)
    const second = await run(headOf(dir))
    expect(second.outcome).toBe('passed')
    expect(second.results[0]?.reusedFrom).toBeDefined()
    expect(count(runs)).toBe(1)
    // A driver-made merge head is a new state: its receipt is obtained by running the command again.
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'merge'], {
      cwd: dir
    })
    const merged = await run(headOf(dir))
    expect(merged.outcome).toBe('passed')
    expect(merged.results[0]?.reusedFrom).toBeUndefined()
    expect(count(runs)).toBe(2)
  })

  test('a whole-suite command is left to the required CI shards and never run locally', async () => {
    const dir = repo()
    const result = await runExplicitCommandsLive({
      worktreePath: dir,
      head: headOf(dir),
      branch: 'b',
      body: '',
      commands: ['bunx turbo run test --affected', 'cd sub && bun run test', 'echo ran'],
      deadlineAt: Date.now() + 60_000,
      cache: memoryCache()
    })
    expect(result.outcome).toBe('passed')
    expect(result.results.map((r) => [r.command, r.reusedFrom ?? null])).toEqual([
      ['bunx turbo run test --affected', 'the required CI shards'],
      ['cd sub && bun run test', 'the required CI shards'],
      ['echo ran', null]
    ])
  })

  test('a push with no local tests runs a whole-suite command itself and records its receipt', async () => {
    const dir = repo()
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'whole', private: true, scripts: { test: 'echo suite-ran' } })
    )
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
    execFileSync('git', ['add', '-A'], { cwd: dir, env, stdio: 'ignore' })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'Chore: Script'], {
      cwd: dir,
      env,
      stdio: 'ignore'
    })
    const cache = memoryCache()
    const result = await runExplicitCommandsLive({
      worktreePath: dir,
      head: headOf(dir),
      branch: 'b',
      body: '',
      commands: ['bun run test'],
      deadlineAt: Date.now() + 60_000,
      cache,
      runWholeSuites: true
    })
    expect(result.outcome).toBe('passed')
    expect(result.results.map((r) => [r.command, r.reusedFrom ?? null])).toEqual([['bun run test', null]])
    expect(result.results[0]?.output).toContain('suite-ran')
  })

  test('only a command that runs a whole suite counts as one', () => {
    for (const whole of [
      'bunx turbo run test --affected',
      'turbo run test',
      'cd harness/processes/vinaya-strict && bun run test',
      'cd apps/cli && bun test --timeout=30000',
      'bun test'
    ])
      expect([whole, isWholeSuiteCommand(whole)]).toEqual([whole, true])
    for (const narrow of [
      'cd apps/cli && bun test --timeout=30000 tests/config.test.ts',
      'bun test --isolate --timeout=120000 tools/archive-task.test.ts',
      'bunx turbo run typecheck --affected',
      'bun run test:unit',
      'echo bun test'
    ])
      expect([narrow, isWholeSuiteCommand(narrow)]).toEqual([narrow, false])
  })

  test('a failing command stops the phase with its command and output, and records no receipt', async () => {
    const dir = repo()
    const cache = memoryCache()
    const failing = 'echo "expected 1 to be 2"; exit 3'
    const result = await runExplicitCommandsLive({
      worktreePath: dir,
      head: headOf(dir),
      branch: 'b',
      body: '',
      commands: [failing, 'echo never'],
      deadlineAt: Date.now() + 60_000,
      cache
    })
    expect(result.outcome).toBe('failed')
    expect(result.results).toEqual([
      expect.objectContaining({ command: failing, outcome: 'failed', exitCode: 3, output: 'expected 1 to be 2' })
    ])
    expect(await lookupGreenRun(failing, dir, cache)).toBeNull()
  })

  test('a command past its limit is stopped as a timeout, never a pass', async () => {
    const dir = repo()
    const result = await runExplicitCommandsLive({
      worktreePath: dir,
      head: headOf(dir),
      branch: 'b',
      body: '',
      commands: ['sleep 30'],
      deadlineAt: Date.now() + 60_000,
      cache: memoryCache(),
      commandTimeoutMs: 300
    })
    expect(result.outcome).toBe('timed-out')
  })

  test('a cancel stops the phase', async () => {
    const dir = repo()
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 200)
    await expect(
      runExplicitCommandsLive({
        worktreePath: dir,
        head: headOf(dir),
        branch: 'b',
        body: '',
        commands: ['sleep 30'],
        deadlineAt: Date.now() + 60_000,
        cache: memoryCache(),
        signal: controller.signal
      })
    ).rejects.toThrow('cancelled')
  })

  test('a head that is not the published one runs nothing', async () => {
    const dir = repo()
    const runs = counter()
    const result = await runExplicitCommandsLive({
      worktreePath: dir,
      head: 'f'.repeat(40),
      branch: 'b',
      body: '',
      commands: [`printf x >> ${runs}`],
      deadlineAt: Date.now() + 60_000,
      cache: memoryCache()
    })
    expect(result.outcome).toBe('drift')
    expect(count(runs)).toBe(0)
  })
})

describe('live progress of the ready push and the explicit-command run', () => {
  const HELPER = join(import.meta.dir, '..', '..', '..', 'integration', 'pre-push-progress-dir.ts')
  const headOf = (dir: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
  /** A run directory under its own runtime directory, as the Engine lays it out, and the task's driver log. */
  const context = () => {
    const runtime = fixtureDir('progress-runtime-')
    const progress = progressContextOf(join(runtime, 'engine-runs', '5'))
    if (progress === null) throw new Error('not an Engine run directory')
    return { runtime, progress }
  }
  const lines = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [])
  const at = (line: string | undefined) => Date.parse((line ?? '').split('  ')[0] ?? '')
  // The progress observer registers in the process registry: a private one for these tests.
  const savedRegistry = process.env.VINAYA_PROCESS_REGISTRY_DIR
  beforeEach(() => {
    process.env.VINAYA_PROCESS_REGISTRY_DIR = fixtureDir('progress-registry-')
  })
  afterEach(() => {
    if (savedRegistry === undefined) delete process.env.VINAYA_PROCESS_REGISTRY_DIR
    else process.env.VINAYA_PROCESS_REGISTRY_DIR = savedRegistry
  })

  test('a ready push puts its per-check progress lines in the driver log while it runs', async () => {
    const dir = repo()
    const head = headOf(dir)
    const { runtime, progress } = context()
    expect(progress.logPath).toBe(join(runtime, 'tasks-execution', '5', 'output', 'driver.log'))
    // The hook writes through the real helper, which resolves the runtime directory and the run's mark itself.
    const hooks = join(dir, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(
      join(hooks, 'pre-push'),
      [
        '#!/bin/sh',
        'read line',
        `export VINAYA_RUNTIME_DIR=${JSON.stringify(runtime)}`,
        'S=$(date +%s)',
        `bun ${JSON.stringify(HELPER)} check lint pass "$S" >/dev/null 2>&1`,
        'sleep 2',
        `bun ${JSON.stringify(HELPER)} check typecheck fail "$S" >/dev/null 2>&1`,
        'echo "hook done"',
        'exit 0'
      ].join('\n')
    )
    chmodSync(join(hooks, 'pre-push'), 0o755)
    const result = await runReadyGateLive({
      worktreePath: dir,
      branch: 'task/issue-1',
      head,
      remoteHead: head,
      progress
    })
    const ended = Date.now()
    expect(result.passed).toBe(true)
    expect(result.output).toBe('hook done\n')
    const log = lines(progress.logPath)
    const lint = log.find((line) => line.includes('push progress: check lint ✓, '))
    expect(lint).toBeDefined()
    expect(log.some((line) => line.includes('push progress: check typecheck ✗, '))).toBe(true)
    // Written while the hook was still running, not after it returned.
    expect(at(lint)).toBeLessThan(ended - 1000)
    expect(existsSync(gitPath(dir, PROGRESS_MARKER) as string)).toBe(false)
  }, 60_000)

  test('the explicit-command run puts its start, per-file and per-command lines in the driver log while it runs', async () => {
    const dir = repo()
    const tests = fixtureDir('progress-tests-')
    writeFileSync(
      join(tests, 'a.test.ts'),
      "import { expect, test } from 'bun:test'\ntest('a passes', () => expect(1).toBe(1))\n"
    )
    writeFileSync(
      join(tests, 'b.test.ts'),
      "import { expect, test } from 'bun:test'\ntest('b waits', async () => { await Bun.sleep(1500); expect(1).toBe(1) })\n"
    )
    const { progress } = context()
    // Bun hides passing files from an agent's terminal; the driver's own runs have no agent in their environment.
    const command = `env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u AI_AGENT bun test ${join(tests, 'a.test.ts')} ${join(tests, 'b.test.ts')}`
    const result = await runExplicitCommandsLive({
      worktreePath: dir,
      head: headOf(dir),
      branch: 'task/issue-1',
      body: '',
      commands: [command],
      deadlineAt: Date.now() + 60_000,
      cache: { get: () => undefined, set: () => {} },
      progress
    })
    const ended = Date.now()
    expect(result.outcome).toBe('passed')
    const log = lines(progress.logPath)
    const words = log.map((line) => line.split('  ').slice(1).join('  '))
    expect(words[0]).toBe('ready push: running 1 explicit Test Plan command')
    const first = log.find((line) => /test progress: 1 \S*a\.test\.ts ✓, /.test(line))
    expect(first).toBeDefined()
    expect(log.some((line) => /test progress: 2 \S*b\.test\.ts ✓, /.test(line))).toBe(true)
    expect(words.some((w) => w.startsWith('command progress: ✓, ') && w.endsWith(`: ${command}`))).toBe(true)
    expect(at(first)).toBeLessThan(ended - 1000)
  }, 60_000)

  test('cancelling a running ready push stops its observer and leaves no mark', async () => {
    const dir = repo()
    const head = headOf(dir)
    const { progress } = context()
    const hooks = join(dir, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-push'), '#!/bin/sh\nread line\nsleep 30\n')
    chmodSync(join(hooks, 'pre-push'), 0o755)
    const registry = process.env.VINAYA_PROCESS_REGISTRY_DIR as string
    // The observer's registration, read while the push runs: its own token, never the ready gate's.
    const observers = () =>
      existsSync(registry)
        ? readdirSync(registry)
            .filter((token) => decodeURIComponent(token).startsWith('push-progress-'))
            .flatMap((token) =>
              readdirSync(join(registry, token))
                .filter((file) => file.endsWith('.json'))
                .map((file) => (JSON.parse(readFileSync(join(registry, token, file), 'utf8')) as { pid: number }).pid)
            )
        : []
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    const controller = new AbortController()
    let seen: number[] = []
    const watcher = (async () => {
      const deadline = Date.now() + 10_000
      while (seen.length === 0 && Date.now() < deadline) {
        seen = observers()
        await Bun.sleep(50)
      }
      controller.abort()
    })()
    await expect(
      runReadyGateLive({
        worktreePath: dir,
        branch: 'task/issue-1',
        head,
        remoteHead: head,
        progress,
        signal: controller.signal
      })
    ).rejects.toThrow('cancelled')
    await watcher
    expect(seen).toHaveLength(1)
    expect(alive(seen[0] as number)).toBe(false)
    expect(observers()).toEqual([])
    expect(existsSync(gitPath(dir, PROGRESS_MARKER) as string)).toBe(false)
  }, 60_000)

  test('with no progress context nothing is written and the result is the same', async () => {
    const dir = repo()
    const { progress } = context()
    const result = await runExplicitCommandsLive({
      worktreePath: dir,
      head: headOf(dir),
      branch: 'task/issue-1',
      body: '',
      commands: ['true'],
      deadlineAt: Date.now() + 60_000,
      cache: { get: () => undefined, set: () => {} }
    })
    expect(result.outcome).toBe('passed')
    expect(lines(progress.logPath)).toEqual([])
  })
})

// An 8 GiB, four-processor host: one round-test slot of four test files, whatever machine runs the tests.
const ONE_SLOT_HOST = { totalMemory: () => 8 * 1024 ** 3, processors: () => 4 }

describe('runRoundTestsLive', () => {
  type Adapter = {
    selected?: string[]
    selectFails?: boolean
    groups?: number
    groupMs?: number
    hangMs?: number
    exit?: number
    output?: string
    /** How many characters of passing-test lines `run` prints after `output`, then `outputTail`. */
    fillerChars?: number
    outputTail?: string
    name?: string
    events?: string
    pidFile?: string
    argvFile?: string
    /** Where `run` writes the `VINAYA_TEST_CONCURRENCY` it was started with (`<unset>` when absent). */
    concurrencyFile?: string
    /** Where `run` writes the `JAVA_HOME` it was started with (`<unset>` when absent). */
    javaHomeFile?: string
    /** Where `select` writes the `VINAYA_PUSH_BASE` it was started with (`<unset>` when absent). */
    baseFile?: string
    failedRecord?: boolean
    /** Where `select` writes the arguments it was started with. */
    selectArgvFile?: string
    /** Set for an adapter that honours `--review-round`, recording this many left out; absent ignores the option. */
    leftOut?: number
    /** The runner groups the recorded selection carries (`native.groups`); none when absent. */
    nativeGroups?: { group?: string; runner: string; cwd: string; tests: string[] }[]
    result?: {
      outcome: 'passed' | 'failed'
      failed?: string[]
      unreported?: string[]
      native?: boolean
      completed?: boolean
      /** The failing cases the result records for each failing file, as the real adapter writes them. */
      failures?: { file: string; cases: { name: string; error: string }[]; omitted?: number }[]
    }
  }

  // A fake native adapter: `select` prints the plan, `run` plays its groups one after another and records the
  // structured last-push result the way the real adapter does. `__DIR__` is the repository's own path.
  const adapterSource = (cfg: Adapter): string => `
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const cfg = ${JSON.stringify(cfg)}
const cwd = process.cwd()
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
const note = (line) => { if (cfg.events) appendFileSync(cfg.events, line + '\\n') }
const dir = join(cwd, '.git', 'vinaya')
if (process.argv[2] === 'select') {
  if (cfg.baseFile) writeFileSync(cfg.baseFile, process.env.VINAYA_PUSH_BASE ?? '<unset>')
  if (cfg.selectFails) { console.error('refused: no plan'); process.exit(1) }
  if (cfg.selectArgvFile) writeFileSync(cfg.selectArgvFile, JSON.stringify(process.argv.slice(2)))
  if (process.argv.includes('--review-round')) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'round-asked'), '') }
  console.log((cfg.selected ?? []).join('\\n'))
  process.exit(0)
}
note('in ' + (cfg.name ?? ''))
if (cfg.argvFile) writeFileSync(cfg.argvFile, JSON.stringify(process.argv.slice(2)))
if (cfg.concurrencyFile) writeFileSync(cfg.concurrencyFile, process.env.VINAYA_TEST_CONCURRENCY ?? '<unset>')
if (cfg.javaHomeFile) writeFileSync(cfg.javaHomeFile, process.env.JAVA_HOME ?? '<unset>')
mkdirSync(dir, { recursive: true })
if (cfg.pidFile) writeFileSync(cfg.pidFile, String(process.pid))
if (cfg.failedRecord)
  writeFileSync(join(dir, 'pre-push-failed-tests.json'), JSON.stringify({
    version: 1, head, branch: 'task/issue-1', failed: [join(cwd, 'a.test.ts')],
    failedHoldsUnconfirmed: true, runStartedAt: new Date().toISOString(), recordedAt: new Date().toISOString()
  }))
for (let group = 0; group < (cfg.groups ?? 0); group += 1) {
  note('group-in ' + (cfg.name ?? ''))
  await Bun.sleep(cfg.groupMs ?? 50)
  note('group-out ' + (cfg.name ?? ''))
}
if (cfg.hangMs) await Bun.sleep(cfg.hangMs)
console.log(cfg.output ?? '')
if (cfg.fillerChars) {
  const line = '(pass) a quiet case that passes [0.10ms]\\n'
  process.stdout.write(line.repeat(Math.ceil(cfg.fillerChars / line.length)))
}
if (cfg.outputTail) console.log(cfg.outputTail)
if (cfg.result) {
  const r = cfg.result
  writeFileSync(join(dir, 'pre-push-last-result.json'), JSON.stringify({
    version: 1, head, branch: 'task/issue-1', mode: 'ready', outcome: r.outcome,
    selection: { head, selected: cfg.selected ?? [], ...(cfg.leftOut !== undefined && existsSync(join(dir, 'round-asked')) ? { reviewRound: { leftOut: cfg.leftOut } } : {}), ...(r.native === false ? {} : { native: { version: 1, ...(cfg.nativeGroups ? { groups: cfg.nativeGroups } : {}) } }) },
    failed: r.outcome === 'passed' ? [] : (r.failed ?? 'all'), elapsedSeconds: 1,
    recordedAt: new Date().toISOString(), native: { completed: r.completed !== false },
    ...(r.unreported ? { unreported: r.unreported } : {}),
    ...(r.failures ? { failures: r.failures } : {})
  }))
}
note('out ' + (cfg.name ?? ''))
process.exit(cfg.exit ?? 0)
`

  const git = (dir: string, ...args: string[]) => {
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
    return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: dir,
      env,
      encoding: 'utf8'
    }).trim()
  }

  /** A repository committing a fake native adapter (none for `null`); returns it with its head. */
  const repoWith = (cfg: Adapter | null) => {
    const dir = repo()
    if (cfg !== null) {
      mkdirSync(join(dir, 'scripts', 'test-suites'), { recursive: true })
      writeFileSync(join(dir, 'scripts', 'test-suites', 'local-run.ts'), adapterSource(cfg).replaceAll('__DIR__', dir))
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'adapter')
    }
    return { dir, head: git(dir, 'rev-parse', 'HEAD') }
  }

  /**
   * A stand-in for `bun install`: it appends the directory it ran in to a log, and exits 1 with a fixed error when
   * it ran in the base worktree (`failIn: 'base'`), in the task worktree (`'head'`), or anywhere (`'any'`).
   */
  const fakeInstall = (failIn?: 'head' | 'base' | 'any') => {
    const folder = fixtureDir('round-install-')
    const script = join(folder, 'install.ts')
    const log = join(folder, 'runs.log')
    writeFileSync(
      script,
      `import { appendFileSync } from 'node:fs'
const [log, failIn] = process.argv.slice(2)
appendFileSync(log, process.cwd() + '\\n')
const inBase = process.cwd().includes('round-base')
if (failIn === 'any' || (failIn === 'base' && inBase) || (failIn === 'head' && !inBase)) {
  console.error('error: lockfile had changes, but lockfile is frozen')
  process.exit(1)
}
`
    )
    return {
      argv: [process.execPath, script, log, failIn ?? 'none'],
      runs: (): string[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
    }
  }

  const common = (dir: string, install = fakeInstall()) => ({
    worktreePath: dir,
    registryDir: join(dir, 'registry'),
    lockRoot: fixtureDir('round-root-'),
    lock: { pollMs: 20, ...ONE_SLOT_HOST },
    installArgv: install.argv
  })

  test.each(JAVA_HOME_CASES)(
    'the round tests see the JAVA_HOME of the process when it is %s',
    async (_, value, shown) => {
      const javaHomeFile = join(fixtureDir('round-java-'), 'java-home')
      const { dir, head } = repoWith({ selected: ['a.test.ts'], result: { outcome: 'passed' }, javaHomeFile })
      const result = await withJavaHome(value, () => runRoundTestsLive({ ...common(dir), head }))
      expect(result.outcome).toBe('passed')
      expect(readFileSync(javaHomeFile, 'utf8')).toBe(shown)
    }
  )

  describe('small test round', () => {
    const WORDS = "a review round's smaller plan: 1 test file(s) ran, 7 left out; the required check runs every test"

    /** One round-test step over the live runner and a fake adapter, with the setting as `fns` gives it. */
    const roundStep = async (adapter: Adapter, fns: Pick<V2Functions, 'roundTestsSetting'>) => {
      const selectArgvFile = join(fixtureDir('round-select-'), 'argv.json')
      const { dir } = repoWith({
        selected: ['a.test.ts'],
        result: { outcome: 'passed' },
        leftOut: 7,
        ...adapter,
        selectArgvFile
      })
      const logs: string[] = []
      const log = (line: string) => logs.push(line)
      const task = {
        worktreePath: dir,
        runtimeDir: fixtureDir('round-runtime-'),
        issueNumber: 1,
        reviewRound: () => 1,
        v2: {
          ...fns,
          log,
          runRoundTests: ({ head, reviewRound }) =>
            runRoundTestsLive({ ...common(dir), head, log, ...(reviewRound ? { reviewRound } : {}) })
        } satisfies Partial<V2Functions>
      } as unknown as TaskInput
      const out = await runRoundTestsStep(task, { results: {} } as never)
      const { result } = JSON.parse(out.stdout) as { result: { outcome: string; detail?: string } }
      return { result, logs, argv: JSON.parse(readFileSync(selectArgvFile, 'utf8')) as string[] }
    }

    test('with the setting the adapter is asked for a round’s plan, and the log and detail name it', async () => {
      const { result, logs, argv } = await roundStep({}, { roundTestsSetting: () => 'change' })
      expect(argv).toEqual(['select', '--review-round'])
      expect(result).toMatchObject({ outcome: 'passed', detail: WORDS })
      expect(logs.some((line) => line.startsWith('round tests: passed') && line.includes(WORDS))).toBe(true)
    })

    test('a failed small round names the plan first', async () => {
      const { result, logs } = await roundStep(
        { exit: 1, result: { outcome: 'failed', failed: ['a.test.ts'] } },
        { roundTestsSetting: () => 'change' }
      )
      expect(result.outcome).toBe('failed')
      expect(result.detail?.startsWith(WORDS)).toBe(true)
      expect(logs.some((line) => line.startsWith('round tests: failed for round 1') && line.includes(WORDS))).toBe(true)
    })

    test('without the setting the command is today’s', async () => {
      for (const fns of [{}, { roundTestsSetting: () => 'selection' as const }]) {
        const { result, argv } = await roundStep({}, fns)
        expect(argv).toEqual(['select'])
        expect(result.outcome).toBe('passed')
        expect(result.detail).toBeUndefined()
      }
    })

    test('a setting that cannot be read gives today’s command and one log line', async () => {
      const { logs, argv } = await roundStep(
        {},
        {
          roundTestsSetting: () => {
            throw new Error('the default branch could not be read')
          }
        }
      )
      expect(argv).toEqual(['select'])
      expect(logs.filter((line) => line.includes('could not be read'))).toHaveLength(1)
    })

    test('an adapter that ignores the option is never said to have run a smaller plan', async () => {
      const { result, logs, argv } = await roundStep({ leftOut: undefined }, { roundTestsSetting: () => 'change' })
      expect(argv).toEqual(['select', '--review-round'])
      expect(result.detail).toBeUndefined()
      expect(logs.join('\n')).not.toContain('smaller plan')
    })
  })

  describe('the dependencies a round runs on', () => {
    /** A repository whose head commits a lockfile and a manifest beside a passing fake adapter. */
    const repoWithManifest = (cfg: Adapter = {}) => {
      const { dir } = repoWith({ selected: ['a.test.ts'], result: { outcome: 'passed' }, ...cfg })
      writeFileSync(join(dir, 'bun.lock'), 'lock\n')
      writeFileSync(join(dir, 'package.json'), '{ "name": "x" }\n')
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'manifest')
      return { dir, head: git(dir, 'rev-parse', 'HEAD') }
    }

    test('a head whose manifest changed since the recorded install is installed once, before select, and logs it', async () => {
      const baseFile = join(fixtureDir('round-select-'), 'base')
      const { dir, head } = repoWithManifest({ baseFile })
      const install = fakeInstall()
      const logs: string[] = []
      expect((await runRoundTestsLive({ ...common(dir, install), head, log: (l) => logs.push(l) })).outcome).toBe(
        'passed'
      )
      expect(install.runs()).toEqual([dir])
      expect(logs.filter((line) => line.startsWith('round tests: installing dependencies'))).toHaveLength(1)
      // Unchanged inputs: the record matches, so nothing installs.
      expect((await runRoundTestsLive({ ...common(dir, install), head })).outcome).toBe('passed')
      expect(install.runs()).toEqual([dir])
      // A manifest the head changes after that install is installed again, once.
      writeFileSync(join(dir, 'package.json'), '{ "name": "x", "exports": "./y.ts" }\n')
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'exports')
      const changed = git(dir, 'rev-parse', 'HEAD')
      const again: string[] = []
      expect(
        (await runRoundTestsLive({ ...common(dir, install), head: changed, log: (l) => again.push(l) })).outcome
      ).toBe('passed')
      expect(install.runs()).toEqual([dir, dir])
      expect(again.some((line) => line.includes('differ from the last install'))).toBe(true)
    }, 60_000)

    test('a manifest at any depth counts, an untracked file does not', async () => {
      const { dir, head } = repoWithManifest()
      const install = fakeInstall()
      await runRoundTestsLive({ ...common(dir, install), head })
      writeFileSync(join(dir, 'notes.md'), 'x\n')
      mkdirSync(join(dir, 'packages', 'p'), { recursive: true })
      writeFileSync(join(dir, 'packages', 'p', 'package.json'), '{ "name": "p" }\n')
      expect((await runRoundTestsLive({ ...common(dir, install), head })).outcome).toBe('passed')
      expect(install.runs()).toEqual([dir])
      git(dir, 'add', 'packages')
      git(dir, 'commit', '-q', '-m', 'package')
      await runRoundTestsLive({ ...common(dir, install), head: git(dir, 'rev-parse', 'HEAD') })
      expect(install.runs()).toEqual([dir, dir])
    }, 60_000)

    test('a failed install is unavailable with the installer’s error and runs no test', async () => {
      const baseFile = join(fixtureDir('round-select-'), 'base')
      const { dir, head } = repoWithManifest({ baseFile })
      const result = await runRoundTestsLive({ ...common(dir, fakeInstall('any')), head })
      expect(result.outcome).toBe('unavailable')
      expect(result.detail).toContain('the dependency install failed')
      expect(result.detail).toContain('lockfile had changes, but lockfile is frozen')
      expect(existsSync(baseFile)).toBe(false)
    }, 60_000)

    test('a repository with no lockfile installs nothing', async () => {
      const { dir, head } = repoWith({ selected: ['a.test.ts'], result: { outcome: 'passed' } })
      const install = fakeInstall()
      expect((await runRoundTestsLive({ ...common(dir, install), head })).outcome).toBe('passed')
      expect(install.runs()).toEqual([])
    }, 60_000)
  })

  test('a repository that commits no native adapter is `none`, logged, and runs nothing', async () => {
    const { dir, head } = repoWith(null)
    const logs: string[] = []
    const result = await runRoundTestsLive({ ...common(dir), head, log: (line) => logs.push(line) })
    expect(result).toMatchObject({ head, outcome: 'none' })
    expect(logs).toHaveLength(1)
  })

  test('a complete native pass recorded for the head is `passed`, whatever the exit status says', async () => {
    const { dir, head } = repoWith({ selected: ['a.test.ts'], exit: 1, result: { outcome: 'passed' } })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result).toMatchObject({ head, outcome: 'passed' })
    expect(result.firstFailure).toBeUndefined()
    expect(result.wallMs).toBeGreaterThanOrEqual(0)
  })

  test("the round's test run carries its explicit concurrency: N, capped by the host, never the caller's", async () => {
    const saved = process.env.VINAYA_TEST_CONCURRENCY
    // A caller's own setting never reaches the round: its environment is the fixed baseline plus its own variables.
    process.env.VINAYA_TEST_CONCURRENCY = '7'
    try {
      const seen: string[] = []
      // A large host, a two-processor host, and a host below one round's 8 GiB.
      for (const [gib, processors] of [
        [36, 12],
        [36, 2],
        [4, 12]
      ] as const) {
        const concurrencyFile = join(fixtureDir('round-concurrency-'), 'concurrency')
        const { dir, head } = repoWith({ selected: ['a.test.ts'], concurrencyFile, result: { outcome: 'passed' } })
        const result = await runRoundTestsLive({
          ...common(dir),
          head,
          lock: { pollMs: 20, totalMemory: () => gib * 1024 ** 3, processors: () => processors }
        })
        expect(result.outcome).toBe('passed')
        seen.push(readFileSync(concurrencyFile, 'utf8'))
      }
      expect(seen).toEqual([String(ROUND_TEST_FILE_CONCURRENCY), '2', '1'])
    } finally {
      if (saved === undefined) delete process.env.VINAYA_TEST_CONCURRENCY
      else process.env.VINAYA_TEST_CONCURRENCY = saved
    }
  }, 30_000)

  test('a plan that selected nothing is `none`', async () => {
    const { dir, head } = repoWith({ selected: [], result: { outcome: 'passed' } })
    expect((await runRoundTestsLive({ ...common(dir), head })).outcome).toBe('none')
  })

  test('a verified red run is `failed` with the first failing test, its file:line and an excerpt', async () => {
    const { dir, head } = repoWith({
      selected: ['a.test.ts'],
      exit: 1,
      output:
        'a.test.ts:\nerror: expected 1 to be 2\n      at __DIR__/src/thing.ts:12:3\n(fail) a holds [1.00ms]\n 0 pass\n 1 fail',
      result: { outcome: 'failed', failed: ['__DIR__/a.test.ts'] }
    })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result.outcome).toBe('failed')
    expect(result.firstFailure?.test).toBe('a.test.ts')
    expect(result.firstFailure?.location).toBe('src/thing.ts:12')
    expect(result.firstFailure?.excerpt).toContain('expected 1 to be 2')
  })

  test('a red run with several failing files names every one, the first with its excerpt and the rest as files', async () => {
    const { dir, head } = repoWith({
      selected: ['a.test.ts', 'b.test.ts', 'c.test.ts'],
      exit: 1,
      output:
        'a.test.ts:\nerror: expected 1 to be 2\n      at __DIR__/src/thing.ts:12:3\n(fail) a holds [1.00ms]\n' +
        'b.test.ts:\nerror: expected b to hold\n      at __DIR__/src/b.ts:7:1\n(fail) b holds [1.00ms]\n' +
        'c.test.ts:\nerror: expected c to hold\n      at __DIR__/src/c.ts:9:2\n(fail) c holds [1.00ms]\n 0 pass\n 3 fail',
      result: { outcome: 'failed', failed: ['__DIR__/a.test.ts', '__DIR__/b.test.ts', '__DIR__/c.test.ts'] }
    })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result.outcome).toBe('failed')
    expect(result.firstFailure?.test).toBe('a.test.ts')
    expect(result.otherFailures?.map((other) => other.test)).toEqual(['b.test.ts', 'c.test.ts'])
    expect(result.otherFailures?.map((other) => other.location)).toEqual(['src/b.ts:7', 'src/c.ts:9'])
    expect(result.otherFailures?.[0]?.excerpt).toContain('expected b to hold')
    expect(result.otherFailures?.[1]?.excerpt).toContain('expected c to hold')
    expect(result.otherFailuresOmitted).toBeUndefined()
  })

  const startLine = (tests: string[]) =>
    `vinaya-test-group-start ${JSON.stringify({ group: 'g1', runner: 'bun', cwd: 'pkg', tests })}`
  const endLine = `vinaya-test-group-end ${JSON.stringify({ group: 'g1', executed: [], failed: [] })}`
  const aBlock = [
    ' 5 | expect([1]).toEqual([2])',
    'error: expect(received).toEqual(expected)',
    '',
    '@@ -1,3 +1,3 @@',
    ' [',
    '-  1,',
    '+  2,',
    ' ]',
    '',
    '- Expected  - 1',
    '+ Received  + 1',
    '',
    '      at <anonymous> (__DIR__/pkg/a.ts:5:1)',
    '(fail) a [2ms]'
  ]
  const bBlock = ['error: b failed near a.test.ts', '      at __DIR__/pkg/b.ts:3:1', '(fail) b [1ms]']

  test("a group run from a package directory: each file's lines, difference and location come from its own block", async () => {
    const { dir, head } = repoWith({
      selected: ['pkg/a.test.ts', 'pkg/b.test.ts'],
      exit: 1,
      output: [
        startLine(['pkg/b.test.ts', 'pkg/a.test.ts']),
        './b.test.ts:',
        ...bBlock,
        './a.test.ts:',
        ...aBlock,
        endLine,
        'error: leaked after the group'
      ].join('\n'),
      result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts', '__DIR__/pkg/b.test.ts'] }
    })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result.firstFailure?.test).toBe('pkg/a.test.ts')
    expect(result.firstFailure?.location).toBe('pkg/a.ts:5')
    const excerpt = result.firstFailure?.excerpt ?? ''
    for (const kept of ['@@ -1,3 +1,3 @@', '-  1,', '+  2,', '- Expected  - 1', '+ Received  + 1'])
      expect(excerpt).toContain(kept)
    expect(excerpt).not.toContain('b failed')
    expect(excerpt).not.toContain('leaked')
    expect(result.otherFailures?.[0]?.location).toBe('pkg/b.ts:3')
    expect(result.otherFailures?.[0]?.excerpt).toContain('b failed near a.test.ts')
  })

  test('a capture whose group start line is cut off compares the header with the repository path, as before', async () => {
    const { dir, head } = repoWith({
      selected: ['pkg/a.test.ts'],
      exit: 1,
      output: ['pkg/b.test.ts:', ...bBlock, 'pkg/a.test.ts:', ...aBlock].join('\n'),
      result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts'] }
    })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result.firstFailure?.location).toBe('pkg/a.ts:5')
    expect(result.firstFailure?.excerpt).toContain('+  2,')
    expect(result.firstFailure?.excerpt).not.toContain('b failed')
  })

  const groupLine = (start: Record<string, unknown>) => `vinaya-test-group-start ${JSON.stringify(start)}`

  test("a Bun group's start line gives the first failing file and a further failing file the directory it ran from", async () => {
    const { dir, head } = repoWith({
      selected: ['pkg/a.test.ts', 'pkg/b.test.ts'],
      exit: 1,
      output: [
        startLine(['pkg/a.test.ts', 'pkg/b.test.ts']),
        './a.test.ts:',
        ...aBlock,
        './b.test.ts:',
        ...bBlock
      ].join('\n'),
      result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts', '__DIR__/pkg/b.test.ts'] }
    })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result.firstFailure?.directory).toBe('pkg')
    expect(result.otherFailures?.[0]?.directory).toBe('pkg')
  })

  const noDirectoryCases: Array<{ name: string; output: string[]; directory: string | undefined }> = [
    {
      name: 'a Vitest group',
      output: [
        groupLine({ group: 'g', runner: 'vitest', cwd: 'pkg', tests: ['pkg/a.test.ts'] }),
        'pkg/a.test.ts:',
        ...aBlock
      ],
      directory: undefined
    },
    ...['/etc', '../pkg', 'pkg/../x', 'pkg; rm -rf x', '-pkg'].map((cwd) => ({
      name: `a directory that is not a plain path (${cwd})`,
      output: [groupLine({ group: 'g', runner: 'bun', cwd, tests: ['pkg/a.test.ts'] }), 'pkg/a.test.ts:', ...aBlock],
      directory: undefined
    })),
    {
      name: 'a file outside the group directory',
      output: [
        groupLine({ group: 'g', runner: 'bun', cwd: 'other', tests: ['pkg/a.test.ts'] }),
        'pkg/a.test.ts:',
        ...aBlock
      ],
      directory: undefined
    },
    { name: 'no group line', output: ['pkg/a.test.ts:', ...aBlock], directory: undefined },
    {
      name: 'a cut-off start line',
      output: ['./b.test.ts:', ...bBlock, 'pkg/a.test.ts:', ...aBlock],
      directory: undefined
    }
  ]
  for (const { name, output, directory } of noDirectoryCases) {
    test(`${name} — give no directory`, async () => {
      const { dir, head } = repoWith({
        selected: ['pkg/a.test.ts'],
        exit: 1,
        output: output.join('\n'),
        result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts'] }
      })
      const result = await runRoundTestsLive({ ...common(dir), head })
      expect(result.firstFailure?.directory).toBe(directory)
    })
  }

  test('a complete start line gives the directory the group ran from', async () => {
    const { dir, head } = repoWith({
      selected: ['pkg/a.test.ts'],
      exit: 1,
      output: [startLine(['pkg/a.test.ts']), './a.test.ts:', ...aBlock].join('\n'),
      result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts'] }
    })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result.firstFailure?.directory).toBe('pkg')
  })

  test('groupDirectoryOf reads the directory from the start line of the group naming the file', () => {
    const named = (start: Record<string, unknown>) => `${groupLine(start)}\npkg/a.test.ts:\nerror: x`
    const bun = { group: 'g', runner: 'bun', tests: ['pkg/a.test.ts'] }
    expect(groupDirectoryOf(named({ ...bun, cwd: 'pkg' }), 'pkg/a.test.ts')).toBe('pkg')
    expect(groupDirectoryOf(named({ ...bun, cwd: '.' }), 'pkg/a.test.ts')).toBe('.')
    expect(groupDirectoryOf(named({ ...bun, cwd: 'pkg' }), 'pkg/other.test.ts')).toBeUndefined()
    expect(groupDirectoryOf(named({ ...bun, runner: 'vitest', cwd: 'pkg' }), 'pkg/a.test.ts')).toBeUndefined()
    for (const cwd of ['/etc', '../pkg', 'pkg/../x', 'pkg; rm -rf x', '-pkg', 'other'])
      expect(groupDirectoryOf(named({ ...bun, cwd }), 'pkg/a.test.ts')).toBeUndefined()
    expect(groupDirectoryOf('pkg/a.test.ts:\nerror: x', 'pkg/a.test.ts')).toBeUndefined()
  })

  test('a round that finds no failure says so: nothing is quoted, the file stands alone, and the kept log is named only when it exists', async () => {
    // A header the capture cannot map to the failing file, an output that names the file nowhere, and a file whose
    // own part holds no `(fail)` line: none holds a failure, whatever errors and frames the output prints.
    const outputs = [
      ['./a.test.ts:', ...aBlock].join('\n'),
      ['error: printed by another file', '      at __DIR__/pkg/other.ts:9:1', '(fail) other [1ms]'].join('\n'),
      ['pkg/a.test.ts:', 'error: printed by a passing test', '      at __DIR__/pkg/a.ts:5:1', '(pass) a [1ms]'].join(
        '\n'
      )
    ]
    for (const output of outputs) {
      const { dir, head } = repoWith({
        selected: ['pkg/a.test.ts'],
        exit: 1,
        output,
        result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts'] }
      })
      const result = await runRoundTestsLive({ ...common(dir), head })
      expect(result.outcome).toBe('failed')
      expect(result.firstFailure?.excerpt).toBe('')
      expect(result.firstFailure?.location).toBe('pkg/a.test.ts')
      expect(result.firstFailure?.failedCase).toBeUndefined()
      // No progress directory took a copy of the capture, so no log was kept.
      expect(result.firstFailure?.notFound).toEqual({ log: null })
    }

    // With a progress directory, the copy of the capture outlives the round's own folder: its path is given.
    const savedRegistry = process.env.VINAYA_PROCESS_REGISTRY_DIR
    process.env.VINAYA_PROCESS_REGISTRY_DIR = fixtureDir('round-kept-log-registry-')
    try {
      const { dir, head } = repoWith({
        selected: ['pkg/a.test.ts', 'pkg/b.test.ts'],
        exit: 1,
        output: outputs[0] as string,
        result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts', '__DIR__/pkg/b.test.ts'] }
      })
      const progress = progressContextOf(join(fixtureDir('round-kept-log-runtime-'), 'engine-runs', '9'))
      if (progress === null) throw new Error('not an Engine run directory')
      const result = await runRoundTestsLive({ ...common(dir), head, progress })
      const log = result.firstFailure?.notFound?.log ?? ''
      expect(log).toMatch(/round-tests-\d+\.out$/)
      expect(readFileSync(log, 'utf8')).toContain('./a.test.ts:')
      expect(result.firstFailure?.excerpt).toBe('')
      expect(result.firstFailure?.location).toBe('pkg/a.test.ts')
      // A further failing file with no failure found says the same, with the same kept log.
      expect(result.otherFailures?.[0]).toMatchObject({ test: 'pkg/b.test.ts', location: 'pkg/b.test.ts', excerpt: '' })
      expect(result.otherFailures?.[0]?.notFound).toEqual({ log })
    } finally {
      if (savedRegistry === undefined) delete process.env.VINAYA_PROCESS_REGISTRY_DIR
      else process.env.VINAYA_PROCESS_REGISTRY_DIR = savedRegistry
    }
  }, 120_000)

  type FailureRead = ReturnType<typeof readRoundTestFailure> & { names?: string[] }

  /**
   * One red run, as a repository at `root` would print and record it. The failing file ran first: a passing case of
   * its own printed an error before the real one. A later file's passing case printed an error with a frame too.
   */
  const realFailure = (root: string) => {
    const failingFile = [
      startLine(['pkg/a.test.ts']),
      './a.test.ts:',
      'error: printed by a passing case of the failing file',
      `      at <anonymous> (${root}/pkg/noise.ts:1:1)`,
      '(pass) outer > a quiet case [0.10ms]',
      'error: printed before the failing case ran',
      ' 9 | expect(value).toBe(2)',
      'error: expect(received).toBe(expected)',
      '',
      'Expected: 2',
      'Received: 1',
      '',
      `      at helper (${root}/pkg/src/thing.ts:12:3)`,
      '(fail) outer > holds the value [0.30ms]',
      '(fail) outer > ends in time [50.00ms]',
      '  ^ this test timed out after 50ms.',
      endLine
    ].join('\n')
    const laterFile = [
      'pkg/z.test.ts:',
      'error: printed by a later passing file',
      `      at <anonymous> (${root}/pkg/later.ts:7:1)`,
      '(pass) z [0.10ms]'
    ].join('\n')
    // What the runner's own report held: the error with its stack, relative to the folder the runner started in.
    const error = [
      'AssertionError: expect(received).toBe(expected)',
      '',
      'Expected: 2',
      'Received: 1',
      '',
      '      at toBe (node_modules/lib/index.ts:3:1)',
      '      at helper (src/thing.ts:12:3)',
      '      at a.test.ts:9:5'
    ].join('\n')
    return {
      failingFile,
      laterFile,
      error,
      nativeGroups: [{ group: 'g1', runner: 'bun', cwd: 'pkg', tests: ['pkg/a.test.ts'] }],
      failures: [
        {
          file: `${root}/pkg/a.test.ts`,
          cases: [
            { name: 'outer > holds the value', error },
            { name: 'outer > ends in time', error: 'TimeoutError: test timed out' }
          ],
          omitted: 3
        }
      ]
    }
  }
  /** What passing tests printed: none of it may reach the Developer. */
  const printedByPassingTests = [
    'printed by a passing case of the failing file',
    'printed before the failing case ran',
    'printed by a later passing file',
    'noise.ts',
    'later.ts'
  ]

  /** The failure as the record gives it: the report's own cases and errors, located in the group's folder. */
  const expectFromRecord = (read: FailureRead | undefined, error: string) => {
    expect(read?.failedCase).toEqual({
      name: 'outer > holds the value',
      error: 'AssertionError: expect(received).toBe(expected)'
    })
    expect(read?.location).toBe('pkg/src/thing.ts:12')
    expect(read?.excerpt).toBe(
      [
        error,
        '(fail) outer > holds the value',
        'TimeoutError: test timed out',
        '(fail) outer > ends in time',
        '… and 3 more failing case(s) in this file'
      ].join('\n')
    )
    expect(read?.notFound).toBeUndefined()
    for (const line of printedByPassingTests) expect(read?.excerpt).not.toContain(line)
  }

  /** The failure as the failing file's own part of a short output gives it: each failing case from its last error line. */
  const expectFromOutput = (read: FailureRead | undefined) => {
    expect(read?.failedCase).toEqual({
      name: 'outer > holds the value',
      error: 'error: expect(received).toBe(expected)'
    })
    expect(read?.location).toBe('pkg/src/thing.ts:12')
    const lines = (read?.excerpt ?? '').split('\n')
    expect(lines[0]).toBe('error: expect(received).toBe(expected)')
    expect(lines).toContain('Expected: 2')
    expect(lines).toContain('Received: 1')
    expect(lines).toContain('(fail) outer > holds the value [0.30ms]')
    expect(lines.slice(-2)).toEqual(['(fail) outer > ends in time [50.00ms]', '  ^ this test timed out after 50ms.'])
    expect(read?.notFound).toBeUndefined()
    for (const line of printedByPassingTests) expect(read?.excerpt).not.toContain(line)
  }

  test("a failing file's failure is read from the record, then from its own failing lines, then not at all", () => {
    const root = '/work/repository'
    const run = realFailure(root)
    const file = `${root}/pkg/a.test.ts`
    const base = { file, worktreePath: root, groups: run.nativeGroups, limit: 2_000, keptLog: null }
    // The part of a long run that is read back: the failing file's own part is no longer in it.
    const filler = '(pass) a quiet case that passes [0.10ms]\n'.repeat(11_000)
    const tail = `${run.failingFile}\n${filler}${run.laterFile}`.slice(-400_000)
    expect(tail).not.toContain('a.test.ts:')

    expectFromRecord(readRoundTestFailure({ ...base, output: tail, failures: run.failures }), run.error)
    // The record's cases win over the file's own lines when both are there.
    expectFromRecord(
      readRoundTestFailure({ ...base, output: `${run.failingFile}\n${run.laterFile}`, failures: run.failures }),
      run.error
    )
    // The lines stay inside the limit: the first case's error is cut to fit, and its `(fail)` line still names it.
    const cut = readRoundTestFailure({ ...base, output: tail, failures: run.failures, limit: 80 })
    expect(cut.excerpt.length).toBeLessThanOrEqual(80)
    expect(cut.excerpt.startsWith('AssertionError: expect(received).toBe(expected)')).toBe(true)
    expect(cut.excerpt.endsWith('…\n(fail) outer > holds the value')).toBe(true)
    // With the total limit spent no line is quoted, and the case and the location are still told.
    const spent = readRoundTestFailure({ ...base, output: tail, failures: run.failures, limit: 0 })
    expect(spent).toMatchObject({ excerpt: '', location: 'pkg/src/thing.ts:12' })
    expect(spent.failedCase?.name).toBe('outer > holds the value')
    expect(spent.notFound).toBeUndefined()
    // With no frame inside the repository the location is the file alone.
    const noFrame = [{ file, cases: [{ name: 'a', error: 'Error: boom\n      at node_modules/x/index.ts:1:1' }] }]
    expect(readRoundTestFailure({ ...base, output: tail, failures: noFrame }).location).toBe('pkg/a.test.ts')

    // A result with no cases for the file (an older run adapter wrote it), or with malformed ones: the file's own part.
    for (const failures of [undefined, [], [{ file, cases: [] }], [{ file, cases: [{ name: 1 }] }], 'no list'])
      expectFromOutput(readRoundTestFailure({ ...base, output: `${run.failingFile}\n${run.laterFile}`, failures }))
    // Its own part gone from what was read back: no failure is found, and nothing another file printed is used.
    for (const keptLog of [null, '/runs/7/progress/round-tests-1.out'])
      expect(readRoundTestFailure({ ...base, output: tail, failures: undefined, keptLog })).toEqual({
        location: 'pkg/a.test.ts',
        excerpt: '',
        notFound: { log: keptLog }
      })
  })

  test("a round quotes the real failure, never a passing test's error", async () => {
    const run = realFailure('__DIR__')
    // From the record, with the failing file's output more than 400,000 characters before the end of the capture.
    const long = {
      selected: ['pkg/a.test.ts'],
      exit: 1,
      output: run.failingFile,
      fillerChars: 420_000,
      outputTail: run.laterFile
    }
    const recorded = repoWith({
      ...long,
      nativeGroups: run.nativeGroups,
      result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts'], failures: run.failures }
    })
    const fromRecord = (await runRoundTestsLive({ ...common(recorded.dir), head: recorded.head })).firstFailure
    expectFromRecord(fromRecord, run.error)
    // The case names the classifier compares with a rerun are never the record's: the capture's tail holds none here.
    expect(fromRecord?.names).toEqual([])

    // The same run with no cases in its result: the failing file's part is gone from the capture's tail, so no failure
    // is found, and nothing another file printed is quoted or located.
    const gone = repoWith({
      ...long,
      nativeGroups: run.nativeGroups,
      result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts'] }
    })
    const lost = (await runRoundTestsLive({ ...common(gone.dir), head: gone.head })).firstFailure
    expect(lost).toMatchObject({ excerpt: '', location: 'pkg/a.test.ts', notFound: { log: null } })

    // With no cases in the result and a short output, the failing file's own part gives each failing case.
    const short = repoWith({
      selected: ['pkg/a.test.ts'],
      exit: 1,
      output: `${run.failingFile}\n${run.laterFile}`,
      nativeGroups: run.nativeGroups,
      result: { outcome: 'failed', failed: ['__DIR__/pkg/a.test.ts'] }
    })
    const fromOutput = (await runRoundTestsLive({ ...common(short.dir), head: short.head })).firstFailure
    expectFromOutput(fromOutput)
    expect(fromOutput?.names).toEqual(['outer > holds the value', 'outer > ends in time'])
  }, 180_000)

  test('a failing test with no frame inside the repository names the file alone', async () => {
    const { dir, head } = repoWith({
      selected: ['a.test.ts'],
      output: 'a.test.ts:\nerror: boom\n  at /somewhere/else/node_modules/x.js:3:4\n(fail) a holds [1.00ms]',
      result: { outcome: 'failed', failed: ['__DIR__/a.test.ts'] }
    })
    const result = await runRoundTestsLive({ ...common(dir), head })
    expect(result.firstFailure).toMatchObject({ test: 'a.test.ts', location: 'a.test.ts' })
  })

  test('no record, a runner that crashed before reporting, an incomplete pass and a refused plan are `unavailable`, never `failed`', async () => {
    const cases: Adapter[] = [
      { selected: ['a.test.ts'], exit: 0 },
      { selected: ['a.test.ts'], exit: 1, result: { outcome: 'failed' } },
      {
        selected: ['a.test.ts'],
        result: { outcome: 'failed', failed: ['/x/a.test.ts'], unreported: ['/x/a.test.ts'] }
      },
      { selected: ['a.test.ts'], result: { outcome: 'passed', completed: false } },
      { selected: ['a.test.ts'], result: { outcome: 'passed', native: false } },
      { selectFails: true }
    ]
    for (const cfg of cases) {
      const { dir, head } = repoWith(cfg)
      const logs: string[] = []
      const result = await runRoundTestsLive({ ...common(dir), head, log: (line) => logs.push(line) })
      expect(result.outcome).toBe('unavailable')
      expect(result.detail).toBeTruthy()
      expect(logs).toHaveLength(1)
    }
  }, 60_000)

  test('a record from an earlier run is never taken for this run’s verdict', async () => {
    const { dir, head } = repoWith({ selected: ['a.test.ts'], exit: 0 })
    mkdirSync(join(dir, '.git', 'vinaya'), { recursive: true })
    writeFileSync(
      join(dir, '.git', 'vinaya', 'pre-push-last-result.json'),
      JSON.stringify({
        version: 1,
        head,
        branch: 'task/issue-1',
        mode: 'ready',
        outcome: 'passed',
        selection: { head, selected: ['a.test.ts'], native: { version: 1 } },
        failed: [],
        elapsedSeconds: 1,
        recordedAt: new Date(Date.now() - 3_600_000).toISOString(),
        native: { completed: true }
      })
    )
    expect((await runRoundTestsLive({ ...common(dir), head })).outcome).toBe('unavailable')
  })

  test('a head that is not the worktree’s, or a tracked change, runs nothing and names the drift', async () => {
    const events = join(fixtureDir('round-events-'), 'events.log')
    const { dir, head } = repoWith({ selected: ['a.test.ts'], events, name: 'x', result: { outcome: 'passed' } })
    const wrong = await runRoundTestsLive({ ...common(dir), head: 'f'.repeat(40) })
    expect(wrong.outcome).toBe('unavailable')
    expect(wrong.detail).toContain('not the approved head')
    writeFileSync(join(dir, 'scripts', 'test-suites', 'local-run.ts'), '// changed\n')
    const dirty = await runRoundTestsLive({ ...common(dir), head })
    expect(dirty.outcome).toBe('unavailable')
    expect(dirty.detail).toContain('uncommitted')
    expect(existsSync(events)).toBe(false)
  })

  test('the deadline stops the whole group, keeps the failed record the run wrote, and says so', async () => {
    const pidFile = join(fixtureDir('round-pid-'), 'pid')
    const { dir, head } = repoWith({ selected: ['a.test.ts'], hangMs: 120_000, pidFile, failedRecord: true })
    const result = await runRoundTestsLive({ ...common(dir), head, deadlineMs: 4_000 })
    expect(result).toMatchObject({ outcome: 'timed_out', stoppedBy: 'deadline' })
    expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow()
    // The record the stopped run wrote stays, so the next run re-runs what was not confirmed.
    expect(existsSync(join(dir, '.git', 'vinaya', 'pre-push-failed-tests.json'))).toBe(true)
  }, 30_000)

  test('a cancel stops the group and the result says it was a cancel', async () => {
    const pidFile = join(fixtureDir('round-pid-'), 'pid')
    const { dir, head } = repoWith({ selected: ['a.test.ts'], hangMs: 120_000, pidFile })
    const controller = new AbortController()
    const running = runRoundTestsLive({ ...common(dir), head, signal: controller.signal })
    for (let waited = 0; !existsSync(pidFile) && waited < 20_000; waited += 100)
      await new Promise((resolve) => setTimeout(resolve, 100))
    controller.abort()
    const result = await running
    expect(result).toMatchObject({ outcome: 'unavailable', stoppedBy: 'cancel' })
    expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow()
  }, 30_000)

  test('a lock held for the whole limit is `timed_out`, never `failed`, and nothing ran', async () => {
    const events = join(fixtureDir('round-events-'), 'events.log')
    const { dir, head } = repoWith({ selected: ['a.test.ts'], events, name: 'x', result: { outcome: 'passed' } })
    const shared = common(dir)
    const held = await acquireRoundTestLock({
      ...ONE_SLOT_HOST,
      rootDir: shared.lockRoot,
      deadlineAt: Date.now() + 60_000
    })
    const logs: string[] = []
    const result = await runRoundTestsLive({ ...shared, head, deadlineMs: 400, log: (line) => logs.push(line) })
    if (held.ok) held.release()
    expect(result).toMatchObject({ outcome: 'timed_out', stoppedBy: 'deadline' })
    // The wait's start, then the timeout.
    expect(logs).toHaveLength(2)
    expect(logs[0]).toStartWith('round tests: waiting for a round-test slot')
    expect(existsSync(events)).toBe(false)
  })

  test('two runs on one host never overlap, and each runs its two groups one after the other', async () => {
    const events = join(fixtureDir('round-events-'), 'events.log')
    const lockRoot = fixtureDir('round-root-')
    const make = (name: string) =>
      repoWith({ selected: ['a.test.ts'], groups: 2, groupMs: 150, events, name, result: { outcome: 'passed' } })
    const runs = [make('A'), make('B')]
    const results = await Promise.all(runs.map((r) => runRoundTestsLive({ ...common(r.dir), lockRoot, head: r.head })))
    expect(results.map((r) => r.outcome)).toEqual(['passed', 'passed'])
    const lines = readFileSync(events, 'utf8').trim().split('\n')
    const first = lines[0]?.split(' ')[1] ?? 'A'
    const second = first === 'A' ? 'B' : 'A'
    const block = (name: string) => [
      `in ${name}`,
      `group-in ${name}`,
      `group-out ${name}`,
      `group-in ${name}`,
      `group-out ${name}`,
      `out ${name}`
    ]
    expect(lines).toEqual([...block(first), ...block(second)])
  }, 60_000)

  test('a run that waits for a slot logs when the wait starts and when it takes the slot; a free slot logs neither', async () => {
    const { dir, head } = repoWith({ selected: ['a.test.ts'], result: { outcome: 'passed' } })
    const shared = common(dir)
    const held = await acquireRoundTestLock({
      ...ONE_SLOT_HOST,
      rootDir: shared.lockRoot,
      deadlineAt: Date.now() + 60_000
    })
    if (!held.ok) throw new Error('the slot must be taken')
    setTimeout(() => held.release(), 300)
    const waited: string[] = []
    expect((await runRoundTestsLive({ ...shared, head, log: (line) => waited.push(line) })).outcome).toBe('passed')
    expect(waited.filter((line) => line.startsWith('round tests: waiting for a round-test slot'))).toEqual([
      `round tests: waiting for a round-test slot at ${head.slice(0, 12)}: all 1 on this host are held`
    ])
    expect(
      waited.some((line) => /^round tests: took round-test slot 1 of 1 after waiting (\d+ ms|\d+s)$/.test(line))
    ).toBe(true)
    const free: string[] = []
    expect((await runRoundTestsLive({ ...shared, head, log: (line) => free.push(line) })).outcome).toBe('passed')
    expect(free.some((line) => line.includes('round-test slot'))).toBe(false)
  }, 30_000)

  test('two runs on a host with two slots run at the same time', async () => {
    const events = join(fixtureDir('round-events-'), 'events.log')
    const lockRoot = fixtureDir('round-root-')
    const make = (name: string) =>
      repoWith({ selected: ['a.test.ts'], groups: 1, groupMs: 600, events, name, result: { outcome: 'passed' } })
    const runs = [make('A'), make('B')]
    const twoSlots = { pollMs: 20, totalMemory: () => 16 * 1024 ** 3, processors: () => 8 }
    const results = await Promise.all(
      runs.map((r) => runRoundTestsLive({ ...common(r.dir), lockRoot, lock: twoSlots, head: r.head }))
    )
    expect(results.map((r) => r.outcome)).toEqual(['passed', 'passed'])
    const lines = readFileSync(events, 'utf8').trim().split('\n')
    // Both runs were inside before either came out.
    const firstOut = lines.findIndex((line) => line.startsWith('out '))
    expect(lines.slice(0, firstOut).filter((line) => line.startsWith('in '))).toHaveLength(2)
  }, 60_000)

  test('a passed and a failed run each log the outcome, the selected file count and the wall time', async () => {
    const pass = repoWith({ selected: ['a.test.ts', 'b.test.ts'], result: { outcome: 'passed' } })
    const passLogs: string[] = []
    await runRoundTestsLive({ ...common(pass.dir), head: pass.head, log: (line) => passLogs.push(line) })
    expect(passLogs).toHaveLength(1)
    expect(passLogs[0]).toMatch(/^round tests passed: 2 selected test file\(s\); wall time \d+ ms$/)
    const fail = repoWith({
      selected: ['a.test.ts'],
      output: 'a.test.ts:\nerror: boom\n      at __DIR__/src/thing.ts:12:3\n(fail) a holds [1.00ms]\n 0 pass\n 1 fail',
      result: { outcome: 'failed', failed: ['__DIR__/a.test.ts'] }
    })
    const failLogs: string[] = []
    await runRoundTestsLive({ ...common(fail.dir), head: fail.head, log: (line) => failLogs.push(line) })
    expect(failLogs).toHaveLength(1)
    expect(failLogs[0]).toMatch(/^round tests failed: src\/thing\.ts:12; 1 selected test file\(s\); wall time \d+ ms$/)
  }, 30_000)

  describe('live progress', () => {
    const savedRegistry = process.env.VINAYA_PROCESS_REGISTRY_DIR
    beforeEach(() => {
      process.env.VINAYA_PROCESS_REGISTRY_DIR = fixtureDir('round-progress-registry-')
    })
    afterEach(() => {
      if (savedRegistry === undefined) delete process.env.VINAYA_PROCESS_REGISTRY_DIR
      else process.env.VINAYA_PROCESS_REGISTRY_DIR = savedRegistry
    })

    test('the runner group lines the adapter writes to its capture reach the driver log', async () => {
      const start = testGroupStartLine({ group: 'g@default', runner: 'bun', cwd: '.', tests: ['a.test.ts'] })
      const end = testGroupEndLine({ group: 'g@default', executed: ['a.test.ts'], failed: [] })
      const { dir, head } = repoWith({
        selected: ['a.test.ts'],
        output: `${start}\nbun test v1.4.4\n\na.test.ts:\n(pass) a passes [1.00ms]\n\n 1 pass\n 0 fail\n${end}`,
        result: { outcome: 'passed' }
      })
      const runtime = fixtureDir('round-progress-runtime-')
      const progress = progressContextOf(join(runtime, 'engine-runs', '7'))
      if (progress === null) throw new Error('not an Engine run directory')
      const result = await runRoundTestsLive({ ...common(dir), head, progress })
      expect(result.outcome).toBe('passed')
      const log = existsSync(progress.logPath) ? readFileSync(progress.logPath, 'utf8') : ''
      expect(log).toMatch(/test progress: .*a\.test\.ts ✓/)
    }, 60_000)

    test('with no progress context the run writes no driver log of its own', async () => {
      const { dir, head } = repoWith({ selected: ['a.test.ts'], result: { outcome: 'passed' } })
      const runtime = fixtureDir('round-progress-runtime-')
      const progress = progressContextOf(join(runtime, 'engine-runs', '8'))
      if (progress === null) throw new Error('not an Engine run directory')
      expect((await runRoundTestsLive({ ...common(dir), head })).outcome).toBe('passed')
      expect(existsSync(progress.logPath)).toBe(false)
    }, 30_000)
  })

  test('the round tests ask the adapter to run every group, so a failing group never leaves the rest unconfirmed', async () => {
    const argvFile = join(fixtureDir('round-argv-'), 'argv.json')
    const { dir, head } = repoWith({ selected: ['a.test.ts'], argvFile, result: { outcome: 'passed' } })
    expect((await runRoundTestsLive({ ...common(dir), head })).outcome).toBe('passed')
    const argv = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
    expect(argv[0]).toBe('run')
    expect(argv).toContain('--all-groups')
  })

  describe('a failing file run again at the base commit', () => {
    // The default branch's commit: real Bun test files, a lockfile and a workspace package, under `origin/main`.
    const BASE_FILES: Record<string, string> = {
      '.gitignore': 'node_modules\n',
      'bun.lock': 'base lock\n',
      'packages/pkg/package.json': '{ "name": "@w/pkg", "type": "module", "main": "index.ts" }\n',
      'packages/pkg/index.ts': "export const value = 'base'\n",
      // Fails at the base: a pre-existing failure when it fails on the head too.
      'shared.test.ts': "import { expect, test } from 'bun:test'\ntest('shared', () => expect(1).toBe(2))\n",
      // Passes at the base only through the task worktree's installed dependency and the base's own workspace package.
      'passes.test.ts':
        "import { expect, test } from 'bun:test'\nimport { dep } from 'dep'\nimport { value } from '@w/pkg'\ntest('passes', () => { expect(dep).toBe(41); expect(value).toBe('base') })\n",
      'slow.test.ts':
        "import { test } from 'bun:test'\ntest('slow', async () => { await Bun.sleep(120_000) }, 300_000)\n",
      // Passes at the head and at the base: reported red by the fake round, so it is flaky.
      'stable.test.ts': "import { test } from 'bun:test'\ntest('stable', () => {})\n"
    }
    const groupStart = (tests: string[]) =>
      `vinaya-test-group-start ${JSON.stringify({ group: 'g1', runner: 'bun', cwd: '.', tests })}`

    /** A repository whose `origin/main` is the base commit above, and whose head fails `failing` in the fake run. */
    const repoAtBase = (
      failing: string[],
      cfg: {
        headLock?: boolean
        baseFile?: string
        stableTest?: string
        noStartLine?: boolean
        /** The runner groups the run's recorded selection carries. */
        groups?: { runner: string; cwd: string; tests: string[] }[]
        /** The capture holds each failing file's header and error but no `(fail)` case line. */
        noCaseLines?: boolean
        /** The failing case name the fake round prints per file; the file's own name by default. */
        caseNames?: Record<string, string>
      } = {}
    ) => {
      const dir = repo()
      for (const [path, text] of Object.entries({
        ...BASE_FILES,
        ...(cfg.stableTest !== undefined ? { 'stable.test.ts': cfg.stableTest } : {})
      })) {
        mkdirSync(dirname(join(dir, path)), { recursive: true })
        writeFileSync(join(dir, path), text)
      }
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'base')
      const base = git(dir, 'rev-parse', 'HEAD')
      git(dir, 'update-ref', 'refs/remotes/origin/main', base)
      // The task worktree's installed dependencies: one package, and the workspace package's link into the sources.
      mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true })
      writeFileSync(
        join(dir, 'node_modules', 'dep', 'package.json'),
        '{ "name": "dep", "type": "module", "main": "index.js" }\n'
      )
      writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'export const dep = 41\n')
      mkdirSync(join(dir, 'node_modules', '@w'), { recursive: true })
      symlinkSync('../../packages/pkg', join(dir, 'node_modules', '@w', 'pkg'))
      // The head changes the workspace package, so a base run that read the head's sources would fail `passes`.
      writeFileSync(join(dir, 'packages', 'pkg', 'index.ts'), "export const value = 'head'\n")
      writeFileSync(join(dir, 'new.test.ts'), "import { test } from 'bun:test'\ntest('new', () => {})\n")
      if (cfg.headLock) writeFileSync(join(dir, 'bun.lock'), 'head lock\n')
      mkdirSync(join(dir, 'scripts', 'test-suites'), { recursive: true })
      writeFileSync(
        join(dir, 'scripts', 'test-suites', 'local-run.ts'),
        adapterSource({
          selected: failing,
          exit: 1,
          ...(cfg.baseFile ? { baseFile: cfg.baseFile } : {}),
          ...(cfg.groups ? { nativeGroups: cfg.groups } : {}),
          output: [
            ...(cfg.noStartLine ? [] : [groupStart(failing)]),
            ...failing.flatMap((file) => [
              `${file}:`,
              'error: it failed',
              ...(cfg.noCaseLines
                ? []
                : [`(fail) ${cfg.caseNames?.[file] ?? file.replace(/\.test\.ts$/, '')} [1.00ms]`])
            ])
          ].join('\n'),
          result: { outcome: 'failed', failed: failing.map((file) => `__DIR__/${file}`) }
        }).replaceAll('__DIR__', dir)
      )
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'head')
      return { dir, head: git(dir, 'rev-parse', 'HEAD'), base }
    }

    const failures = (result: Awaited<ReturnType<typeof runRoundTestsLive>>) =>
      [result.firstFailure, ...(result.otherFailures ?? [])].map((failure) => [failure?.test, failure?.atBase])

    const onlyTaskWorktree = (dir: string) =>
      git(dir, 'worktree', 'list', '--porcelain')
        .split('\n')
        .filter((line) => line.startsWith('worktree '))

    test('the base ref is resolved once to a commit the selection measures against, and the failing files run at it', async () => {
      const baseFile = join(fixtureDir('round-base-'), 'base')
      const { dir, head, base } = repoAtBase(['shared.test.ts', 'passes.test.ts', 'new.test.ts'], { baseFile })
      const logs: string[] = []
      const result = await runRoundTestsLive({ ...common(dir), head, log: (line) => logs.push(line) })
      expect(readFileSync(baseFile, 'utf8')).toBe(base)
      expect(result.outcome).toBe('failed')
      expect(result.baseCommit).toBe(base)
      expect(failures(result)).toEqual([
        ['shared.test.ts', { outcome: 'failed', failedNames: ['shared'] }],
        ['passes.test.ts', { outcome: 'passed' }],
        // Added by the task, so it is never rerun: it blocks.
        ['new.test.ts', undefined]
      ])
      const [shared, passes, added] = [result.firstFailure, ...(result.otherFailures ?? [])]
      // The first head attempt of each unchanged file fails, so the attempts stop there and name the failing case.
      expect(shared?.atHead?.attempts).toEqual([{ outcome: 'failed', failedNames: ['shared'] }])
      expect(passes?.atHead?.attempts).toEqual([{ outcome: 'failed', failedNames: ['passes'] }])
      expect(added?.changed).toBe(true)
      expect(added?.atHead).toBeUndefined()
      expect(logs.at(-1)).toContain(`failing at the base ${base.slice(0, 12)} too (pre-existing): shared.test.ts`)
      // The base worktree is gone, and so is its registration; the task worktree's own links are untouched.
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
      expect(existsSync(join(dir, 'node_modules', '.vinaya-junit'))).toBe(false)
    }, 60_000)

    test('a lockfile that differs between the base and the head gives the base worktree its own install, and the file runs there', async () => {
      const { dir, head } = repoAtBase(['shared.test.ts', 'passes.test.ts'], { headLock: true })
      const install = fakeInstall()
      const result = await runRoundTestsLive({ ...common(dir, install), head })
      // The head's own install, then the base worktree's; nothing is linked into the base worktree, so a file that
      // needs the task worktree's installed dependency fails there on its own.
      const runs = install.runs()
      expect(runs).toHaveLength(2)
      expect(runs[0]).toBe(dir)
      expect(runs[1]).toContain('round-base')
      expect(failures(result)).toEqual([
        ['shared.test.ts', { outcome: 'failed', failedNames: ['shared'] }],
        ['passes.test.ts', expect.objectContaining({ outcome: 'failed' })]
      ])
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
    }, 60_000)

    test('a failed base install gives every failing file no verdict naming the install', async () => {
      const { dir, head } = repoAtBase(['shared.test.ts'], { headLock: true })
      const result = await runRoundTestsLive({ ...common(dir, fakeInstall('base')), head })
      const atBase = result.firstFailure?.atBase
      expect(atBase?.outcome).toBe('none')
      expect(atBase?.detail).toContain('the base worktree dependency install failed')
      expect(atBase?.detail).toContain('lockfile had changes, but lockfile is frozen')
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
    }, 60_000)

    test('a matching lockfile reuses the task worktree’s installed folders and installs nothing at the base', async () => {
      const { dir, head } = repoAtBase(['passes.test.ts'])
      const install = fakeInstall()
      const result = await runRoundTestsLive({ ...common(dir, install), head })
      expect(install.runs()).toEqual([dir])
      expect(result.firstFailure?.atBase).toEqual({ outcome: 'passed' })
    }, 60_000)

    test('the ready gate rules an unchanged budget-kill file environment and clears the push', async () => {
      const { dir, head, base } = repoAtBase(['stable.test.ts'])
      let message = ''
      try {
        spawnSyncBudgeted('sleep', ['5'], { encoding: 'utf8' }, 50, 'sleeper')
      } catch (error) {
        message = (error as Error).message
      }
      const tests = ['stable.test.ts']
      const gate = {
        passed: false,
        output: `stable.test.ts:\nerror: ${message}\n(fail) slow case [5001.00ms]\n`,
        selection: {
          version: 1,
          head,
          selected: tests.map((test) => join(dir, test)),
          mode: 'full',
          fullCount: 1,
          native: { base, baseKind: 'merge-base', groups: [{ tests, runner: 'bun', cwd: '.' }] }
        },
        failed: tests.map((test) => join(dir, test)),
        wallMs: 1
      } as unknown as Parameters<typeof classifyReadyFailuresLive>[0]['gate']
      const ruling = await classifyReadyFailuresLive({
        worktreePath: dir,
        head,
        gate,
        deadlineAt: Date.now() + 110_000,
        registryDir: join(dir, 'registry'),
        installArgv: fakeInstall().argv
      })
      expect(ruling.files).toHaveLength(1)
      expect(ruling.files[0]).toMatchObject({
        test: 'stable.test.ts',
        classification: 'environment',
        names: ['slow case'],
        budgetKilled: ['slow case']
      })
    }, 120_000)

    test('the ready gate gives a base with a different lockfile its own install and rules each file', async () => {
      const { dir, head, base } = repoAtBase(['stable.test.ts'], { headLock: true })
      const install = fakeInstall()
      const tests = ['stable.test.ts', 'shared.test.ts']
      const gate = {
        passed: false,
        output: 'shared.test.ts:\n(fail) shared [0.10ms]\n',
        selection: {
          version: 1,
          head,
          selected: tests.map((test) => join(dir, test)),
          mode: 'full',
          fullCount: 2,
          native: { base, baseKind: 'merge-base', groups: [{ tests, runner: 'bun', cwd: '.' }] }
        },
        failed: tests.map((test) => join(dir, test)),
        wallMs: 1
      } as unknown as Parameters<typeof classifyReadyFailuresLive>[0]['gate']
      const ruling = await classifyReadyFailuresLive({
        worktreePath: dir,
        head,
        gate,
        deadlineAt: Date.now() + 110_000,
        registryDir: join(dir, 'registry'),
        installArgv: install.argv
      })
      const byTest = Object.fromEntries(ruling.files.map((file) => [file.test, file]))
      expect(byTest['stable.test.ts']).toMatchObject({ classification: 'flaky' })
      expect(byTest['shared.test.ts']?.classification).toBe('pre-existing')
      expect(install.runs()).toHaveLength(1)
      expect(install.runs()[0]).toContain('round-base')
      const failed = await classifyReadyFailuresLive({
        worktreePath: dir,
        head,
        gate,
        deadlineAt: Date.now() + 110_000,
        registryDir: join(dir, 'registry'),
        installArgv: fakeInstall('base').argv
      })
      expect(failed.files.map((file) => [file.test, file.classification])).toEqual([
        ['stable.test.ts', 'blocking'],
        ['shared.test.ts', 'blocking']
      ])
      expect(failed.files[0]?.atBase?.detail).toContain('the base worktree dependency install failed')
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
    }, 120_000)

    test('a base run stopped at the round deadline gives no verdict, and the base worktree is removed', async () => {
      const { dir, head } = repoAtBase(['slow.test.ts', 'shared.test.ts'])
      const result = await runRoundTestsLive({ ...common(dir), head, deadlineMs: 8_000 })
      expect(result.outcome).toBe('failed')
      // The head attempt of the slow file is stopped at the deadline, so no file has time left for a base run.
      expect(failures(result)).toEqual([
        ['slow.test.ts', { outcome: 'none', detail: "no time was left before the round's limit" }],
        ['shared.test.ts', { outcome: 'none', detail: "no time was left before the round's limit" }]
      ])
      expect(result.firstFailure?.atHead?.attempts).toEqual([])
      expect(result.firstFailure?.atHead?.detail).toBe("timed out at the file's time limit")
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
    }, 60_000)

    test('a file that passes five isolated head attempts and the base run is flaky and logged, never blocking', async () => {
      const { dir, head, base } = repoAtBase(['stable.test.ts'])
      const logs: string[] = []
      const result = await runRoundTestsLive({ ...common(dir), head, log: (line) => logs.push(line) })
      expect(result.outcome).toBe('failed')
      const [stable] = [result.firstFailure]
      expect(stable?.atHead?.attempts).toEqual(Array.from({ length: 5 }, () => ({ outcome: 'passed' })))
      expect(stable?.atBase).toEqual({ outcome: 'passed' })
      expect(classifyRoundTestFailure(stable as RecordedRoundTestFailure, result.baseCommit).classification).toBe(
        'flaky'
      )
      expect(logs.at(-1)).toContain(
        `flaky, passing 5 isolated head attempts and the base ${base.slice(0, 12)} run: stable.test.ts`
      )
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
    }, 120_000)

    // Let real isolated test processes run while controlling only their shared file budget.
    const timeAfterThreePasses = (stop: 'during attempt' | 'between attempts') => {
      const start = Date.now()
      let now = start
      let fileRuns = 0
      return {
        now: () => now,
        deadlineAt: start + 4 * ROUND_TEST_FILE_BUDGET_MS,
        deadlineMs: 4 * ROUND_TEST_FILE_BUDGET_MS,
        startDeadline: (fire: () => void, ms: number) => {
          if (ms === ROUND_TEST_FILE_BUDGET_MS) {
            fileRuns++
            if (stop === 'during attempt' && fileRuns === 4) fire()
            if (stop === 'between attempts' && fileRuns === 3) now += ROUND_TEST_FILE_BUDGET_MS
          }
          return () => {}
        }
      }
    }

    test.each(['during attempt', 'between attempts'] as const)(
      'three isolated passes until the time ran out are recorded and logged when time runs out %s',
      async (stop) => {
        const { dir, head, base } = repoAtBase(['stable.test.ts'])
        const logs: string[] = []
        const result = await runRoundTestsLive({
          ...common(dir),
          ...timeAfterThreePasses(stop),
          head,
          log: (line) => logs.push(line)
        })
        expect(result.outcome).toBe('failed')
        expect(result.firstFailure).toMatchObject({
          changed: false,
          atHead: { attempts: Array.from({ length: 3 }, () => ({ outcome: 'passed' })), timedOut: true },
          atBase: { outcome: 'passed' }
        })
        expect(logs.at(-1)).toContain(
          `flaky, passing 3 isolated head attempts and the base ${base.slice(0, 12)} run: stable.test.ts`
        )
      },
      60_000
    )

    test.each(['passed', 'failed'] as const)(
      'three isolated passes until the time ran out cannot hide a fourth attempt that reported a failure with a %s base',
      async (baseOutcome) => {
        const marker = join(fixtureDir('reported-before-timeout-'), 'reported')
        const { dir, head } = repoAtBase(['stable.test.ts'], {
          noCaseLines: true,
          stableTest: `
import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
const report = process.env.VINAYA_JUNIT_REPORT
const fourth = report?.endsWith('/round-head-junit/0-4.xml')
const redBase = ${baseOutcome === 'failed'} && report?.includes('/round-base-junit/')
test('stable', () => expect(fourth || redBase).toBe(false))
test('hang after the first case reported its result', async () => {
  if (!fourth) return
  writeFileSync(${JSON.stringify(marker)}, '')
  await Bun.sleep(120_000)
}, 300_000)
`
        })
        const start = Date.now()
        let fileRuns = 0
        const logs: string[] = []
        const result = await runRoundTestsLive({
          ...common(dir),
          head,
          now: () => start,
          deadlineMs: 4 * ROUND_TEST_FILE_BUDGET_MS,
          startDeadline: (fire, ms) => {
            if (ms !== ROUND_TEST_FILE_BUDGET_MS || ++fileRuns !== 4) return () => {}
            const poll = setInterval(() => {
              if (existsSync(marker)) fire()
            }, 50)
            const fallback = setTimeout(fire, 10_000)
            return () => {
              clearInterval(poll)
              clearTimeout(fallback)
            }
          },
          log: (line) => logs.push(line)
        })
        expect(result.firstFailure).toMatchObject({
          changed: false,
          names: [],
          atHead: {
            timedOut: true,
            attempts: [
              ...Array.from({ length: 3 }, () => ({ outcome: 'passed' })),
              { outcome: 'failed', failedNames: ['stable'] }
            ]
          },
          atBase: { outcome: baseOutcome }
        })
        expect(logs.at(-1)).not.toContain('flaky')
        expect(logs.at(-1)).not.toContain('pre-existing')
      },
      60_000
    )

    test('the ready push keeps five isolated passes even when an unchanged file runs out of time', async () => {
      const tests = ['stable.test.ts']
      const { dir, head, base } = repoAtBase(tests)
      const gate = {
        passed: false,
        output: 'stable.test.ts:\n(fail) stable [0.10ms]\n',
        selection: {
          version: 1,
          head,
          selected: [join(dir, 'stable.test.ts')],
          mode: 'full',
          fullCount: 1,
          native: { base, baseKind: 'merge-base', groups: [{ tests, runner: 'bun', cwd: '.' }] }
        },
        failed: [join(dir, 'stable.test.ts')],
        wallMs: 1
      } as unknown as Parameters<typeof classifyReadyFailuresLive>[0]['gate']
      const ruling = await classifyReadyFailuresLive({
        ...common(dir),
        ...timeAfterThreePasses('between attempts'),
        head,
        gate
      })
      expect(ruling.files).toHaveLength(1)
      expect(ruling.files[0]).toMatchObject({
        classification: 'blocking',
        changed: false,
        atHead: { attempts: Array.from({ length: 3 }, () => ({ outcome: 'passed' })), timedOut: true },
        atBase: { outcome: 'passed' }
      })
    }, 60_000)

    test.each(JAVA_HOME_CASES)(
      'the second run of a failed test sees the JAVA_HOME of the process when it is %s',
      async (_, value, shown) => {
        const seen = join(fixtureDir('rerun-java-'), 'java-home')
        const tests = ['stable.test.ts']
        const { dir, head, base } = repoAtBase(tests, {
          stableTest: `
import { test } from 'bun:test'
import { appendFileSync } from 'node:fs'
test('stable', () => appendFileSync(${JSON.stringify(seen)}, (process.env.JAVA_HOME ?? '<unset>') + '\\n'))
`
        })
        const gate = {
          passed: false,
          output: 'stable.test.ts:\n(fail) stable [0.10ms]\n',
          selection: {
            version: 1,
            head,
            selected: [join(dir, 'stable.test.ts')],
            mode: 'full',
            fullCount: 1,
            native: { base, baseKind: 'merge-base', groups: [{ tests, runner: 'bun', cwd: '.' }] }
          },
          failed: [join(dir, 'stable.test.ts')],
          wallMs: 1
        } as unknown as Parameters<typeof classifyReadyFailuresLive>[0]['gate']
        await withJavaHome(value, () =>
          classifyReadyFailuresLive({
            worktreePath: dir,
            head,
            gate,
            deadlineAt: Date.now() + 110_000,
            registryDir: join(dir, 'registry'),
            installArgv: fakeInstall().argv
          })
        )
        const lines = readFileSync(seen, 'utf8').split('\n').filter(Boolean)
        expect(lines.length).toBeGreaterThan(0)
        expect(new Set(lines)).toEqual(new Set([shown]))
      },
      120_000
    )

    test('the ready gate rules each failing file at the exact head and the recorded selection base', async () => {
      const { dir, head, base } = repoAtBase(['stable.test.ts'])
      const logs: string[] = []
      const tests = ['stable.test.ts', 'shared.test.ts', 'new.test.ts']
      const gate = {
        passed: false,
        output: 'shared.test.ts:\n(fail) shared [0.10ms]\n',
        selection: {
          version: 1,
          head,
          selected: tests.map((test) => join(dir, test)),
          mode: 'full',
          fullCount: 3,
          native: { base, baseKind: 'merge-base', groups: [{ tests, runner: 'bun', cwd: '.' }] }
        },
        failed: tests.map((test) => join(dir, test)),
        wallMs: 1
      } as unknown as Parameters<typeof classifyReadyFailuresLive>[0]['gate']
      const ruling = await classifyReadyFailuresLive({
        worktreePath: dir,
        head,
        gate,
        deadlineAt: Date.now() + 110_000,
        registryDir: join(dir, 'registry'),
        log: (line) => logs.push(line)
      })
      expect(ruling.head).toBe(head)
      expect(ruling.baseCommit).toBe(base)
      const byTest = Object.fromEntries(ruling.files.map((file) => [file.test, file]))
      // Green on five isolated head attempts and at the base: flaky. The base's own failure with the same case: pre-existing.
      expect(byTest['stable.test.ts']).toMatchObject({ classification: 'flaky' })
      expect(byTest['stable.test.ts']?.atHead?.attempts).toHaveLength(5)
      expect(byTest['shared.test.ts']?.classification).toBe('pre-existing')
      // A file the task added is never rerun, and always blocks.
      expect(byTest['new.test.ts']).toMatchObject({ classification: 'blocking', changed: true })
      expect(byTest['new.test.ts']?.atHead).toBeUndefined()
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
    }, 120_000)

    test('the ready gate rules a file outside the frozen plan, and an unresolvable base, as blocking', async () => {
      const { dir, head } = repoAtBase(['stable.test.ts'])
      const gate = {
        passed: false,
        output: '',
        selection: {
          version: 1,
          head,
          selected: [],
          mode: 'full',
          fullCount: 1,
          native: {
            base: 'not-a-commit',
            baseKind: 'since-green',
            groups: [{ tests: ['stable.test.ts'], runner: 'bun', cwd: '.' }]
          }
        },
        failed: [join(dir, 'stable.test.ts'), join(dir, 'other.test.ts')],
        wallMs: 1
      } as unknown as Parameters<typeof classifyReadyFailuresLive>[0]['gate']
      git(dir, 'update-ref', '-d', 'refs/remotes/origin/main')
      const ruling = await classifyReadyFailuresLive({
        worktreePath: dir,
        head,
        gate,
        deadlineAt: Date.now() + 110_000,
        registryDir: join(dir, 'registry')
      })
      expect(ruling.baseCommit).toBeNull()
      expect(ruling.files.map((file) => [file.test, file.classification])).toEqual([
        ['stable.test.ts', 'blocking'],
        [join(dir, 'other.test.ts'), 'blocking']
      ])
    }, 120_000)

    test('a base run that fails on other test cases than the head does not make the file pre-existing', async () => {
      const { dir, head } = repoAtBase(['shared.test.ts'], { caseNames: { 'shared.test.ts': 'renamed case' } })
      const result = await runRoundTestsLive({ ...common(dir), head })
      expect(result.detail).toBeUndefined()
      expect(result.firstFailure?.names).toEqual(['renamed case'])
      expect(result.firstFailure?.atBase).toEqual({ outcome: 'failed', failedNames: ['shared'] })
      // The file also fails again at the head, which is decided before the base run's cases are compared.
      expect(result.firstFailure?.atHead?.attempts).toEqual([{ outcome: 'failed', failedNames: ['shared'] }])
      expect(classifyRoundTestFailure(result.firstFailure as RecordedRoundTestFailure, result.baseCommit)).toEqual({
        classification: 'blocking',
        reason: 'it failed again at the head'
      })
      // The same base evidence with no failed head attempt is still no match for the renamed case.
      expect(
        classifyRoundTestFailure(
          { ...(result.firstFailure as RecordedRoundTestFailure), atHead: undefined },
          result.baseCommit
        )
      ).toEqual({ classification: 'blocking', reason: 'the base run failed on different test cases' })
    }, 60_000)

    test('a base ref that cannot be resolved leaves the selection on the ref and gives no verdict', async () => {
      const baseFile = join(fixtureDir('round-base-'), 'base')
      const { dir, head } = repoAtBase(['shared.test.ts'], { baseFile })
      git(dir, 'update-ref', '-d', 'refs/remotes/origin/main')
      const result = await runRoundTestsLive({ ...common(dir), head })
      expect(readFileSync(baseFile, 'utf8')).toBe('origin/main')
      expect(result.baseCommit).toBeUndefined()
      expect(failures(result)).toEqual([
        ['shared.test.ts', { outcome: 'none', detail: 'the base ref could not be resolved' }]
      ])
    }, 60_000)

    test('a capture with no group start line is placed by the recorded selection and each file reruns at the head and the base', async () => {
      const tests = ['stable.test.ts', 'shared.test.ts']
      const { dir, head } = repoAtBase(tests, { noStartLine: true, groups: [{ runner: 'bun', cwd: '.', tests }] })
      const result = await runRoundTestsLive({ ...common(dir), head })
      const all = [result.firstFailure, ...(result.otherFailures ?? [])]
      expect(all.map((failure) => failure?.directory)).toEqual(['.', '.'])
      expect(all.map((failure) => failure?.atHead !== undefined)).toEqual([true, true])
      expect(failures(result)).toEqual([
        ['stable.test.ts', { outcome: 'passed' }],
        ['shared.test.ts', { outcome: 'failed', failedNames: ['shared'] }]
      ])
      expect(JSON.stringify(failures(result))).not.toContain('no runner folder was recorded for the file')
      expect(onlyTaskWorktree(dir)).toEqual([`worktree ${dir}`])
    }, 120_000)

    test('a file the recorded selection places under no Bun group has no base verdict naming that', async () => {
      const tests = ['shared.test.ts']
      const { dir, head } = repoAtBase(tests, {
        noStartLine: true,
        groups: [{ runner: 'vitest', cwd: '.', tests }]
      })
      const result = await runRoundTestsLive({ ...common(dir), head })
      expect(failures(result)).toEqual([
        ['shared.test.ts', { outcome: 'none', detail: 'no runner folder was recorded for the file' }]
      ])
      expect(result.firstFailure?.atHead).toBeUndefined()
    }, 60_000)

    test('a file whose capture named no case takes its first failed head attempt’s cases and is pre-existing', async () => {
      const tests = ['shared.test.ts']
      const { dir, head } = repoAtBase(tests, {
        noStartLine: true,
        noCaseLines: true,
        groups: [{ runner: 'bun', cwd: '.', tests }]
      })
      const result = await runRoundTestsLive({ ...common(dir), head })
      expect(result.firstFailure?.names).toEqual(['shared'])
      expect(result.firstFailure?.atHead?.attempts).toEqual([{ outcome: 'failed', failedNames: ['shared'] }])
      expect(result.firstFailure?.atBase).toEqual({ outcome: 'failed', failedNames: ['shared'] })
      expect(classifyRoundTestFailure(result.firstFailure as RecordedRoundTestFailure, result.baseCommit)).toEqual({
        classification: 'pre-existing',
        reason: 'it fails at the base commit with the same failing cases'
      })
    }, 60_000)

    test('a failing file with no recorded runner folder is never run at the base', async () => {
      // The capture keeps no group start line, so the file's runner folder is unknown.
      const { dir, head } = repoAtBase(['shared.test.ts'], { noStartLine: true })
      const result = await runRoundTestsLive({ ...common(dir), head })
      expect(failures(result)).toEqual([
        ['shared.test.ts', { outcome: 'none', detail: 'no runner folder was recorded for the file' }]
      ])
    }, 60_000)
  })

  test('the live function bag binds runRoundTests', () => {
    const { dir, head } = repoWith(null)
    const functions = liveV2Functions({
      worktreePath: dir,
      branch: 'task/issue-1',
      store: stagedPullRequestStore(join(dir, 'run')),
      findOpenPullRequest: () => null,
      remoteHead: () => head,
      openWithDeveloperTool: async () => ({ ok: false, error: { message: 'unused' } }) as never
    })
    expect(typeof functions.runRoundTests).toBe('function')
  })

  describe('waiting for memory', () => {
    const MINUTE = 60_000

    /** A run on a clock that moves only when the lock sleeps; `available` is read at the clock's elapsed time. */
    const waitingRun = async (available: (elapsedMs: number) => number, cfg: Adapter = {}) => {
      const { dir, head } = repoWith({ selected: ['a.test.ts'], result: { outcome: 'passed' }, ...cfg })
      const start = Date.now()
      let at = start
      const logs: string[] = []
      const limits: number[] = []
      const shared = common(dir)
      const result = await runRoundTestsLive({
        ...shared,
        head,
        now: () => at,
        deadlineMs: 20 * MINUTE,
        startDeadline: (_fire, ms) => {
          limits.push(ms)
          return () => {}
        },
        log: (line) => logs.push(line),
        lock: {
          ...shared.lock,
          pollMs: MINUTE,
          sleep: async (ms) => {
            at += ms
          },
          availableMemory: () => available(at - start) * 1024 ** 3
        }
      })
      return { result, logs, limits, head }
    }

    test('after a wait of 25 minutes the tests have their full 20, and the log says both ends once', async () => {
      const { result, logs, limits, head } = await waitingRun((elapsed) => (elapsed < 25 * MINUTE ? 1 : 6))
      expect(result.outcome).toBe('passed')
      expect(limits[0]).toBe(20 * MINUTE)
      expect(logs.filter((line) => line.includes('memory'))).toEqual([
        `round tests: waiting for memory at ${head.slice(0, 12)}: 1.0 GiB available, 2.0 GiB needed`,
        `round tests: going on at ${head.slice(0, 12)}: there is enough memory after waiting 25m 0s`
      ])
    }, 30_000)

    test('a wait of three hours goes on and the tests then pass', async () => {
      const { result } = await waitingRun((elapsed) => (elapsed < 180 * MINUTE ? 0 : 6))
      expect(result.outcome).toBe('passed')
      expect(result.wallMs).toBeGreaterThanOrEqual(180 * MINUTE)
    }, 30_000)

    test('memory that runs short after the tests have started does not end them', async () => {
      let reads = 0
      const { result, logs } = await waitingRun(() => (reads++ === 0 ? 6 : 0), { groups: 2, groupMs: 100 })
      expect(result.outcome).toBe('passed')
      expect(logs.some((line) => line.includes('waiting for memory'))).toBe(false)
    }, 30_000)

    test('the run records its wait where status reads it, and removes the record however the wait ends', async () => {
      for (const ending of ['memory', 'cancel'] as const) {
        const { dir, head } = repoWith({ selectFails: true })
        const root = fixtureDir('round-wait-')
        const record = runWaitPath(root, 7)
        const controller = new AbortController()
        const shared = common(dir)
        const seen: boolean[] = []
        let reads = 0
        await runRoundTestsLive({
          ...shared,
          head,
          signal: controller.signal,
          progress: { runDir: join(root, 'engine-runs', '7'), task: 7, logPath: join(root, 'loop.log') },
          lock: {
            ...shared.lock,
            pollMs: 1,
            availableMemory: () => {
              if (reads++ === 0) return 0
              seen.push(existsSync(record))
              if (ending === 'cancel') controller.abort()
              return 6 * 1024 ** 3
            }
          }
        })
        expect(seen[0]).toBe(true)
        expect(existsSync(record)).toBe(false)
      }
    }, 30_000)

    test('a cancel ends the wait and no test starts', async () => {
      const events = join(fixtureDir('round-events-'), 'events.log')
      const { dir, head } = repoWith({ selected: ['a.test.ts'], events })
      const controller = new AbortController()
      const shared = common(dir)
      const result = await runRoundTestsLive({
        ...shared,
        head,
        signal: controller.signal,
        log: (line) => {
          if (line.includes('waiting for memory')) controller.abort()
        },
        lock: { ...shared.lock, availableMemory: () => 0 }
      })
      expect(result).toMatchObject({ outcome: 'unavailable', stoppedBy: 'cancel' })
      expect(existsSync(events)).toBe(false)
    })
  })

  test('memory check of a real round: the live functions carry the reader, and no memory starts no test', async () => {
    const events = join(fixtureDir('round-events-'), 'events.log')
    const { dir, head } = repoWith({ selected: ['a.test.ts'], events, result: { outcome: 'passed' } })
    const controller = new AbortController()
    let reads = 0
    const logs: string[] = []
    const functions = liveV2Functions({
      worktreePath: dir,
      branch: 'task/issue-1',
      store: stagedPullRequestStore(join(dir, '.git', 'run')),
      findOpenPullRequest: () => null,
      remoteHead: () => head,
      openWithDeveloperTool: async () => ({ ok: false, error: { message: 'unused' } }) as never,
      availableMemory: async () => {
        reads++
        return 0
      },
      log: (line) => {
        logs.push(line)
        if (line.includes('waiting for memory')) controller.abort()
      }
    })
    const result = await functions.runRoundTests?.({ head, signal: controller.signal })
    expect(result).toMatchObject({ outcome: 'unavailable', stoppedBy: 'cancel' })
    expect(reads).toBeGreaterThan(0)
    expect(logs.some((line) => line.includes('waiting for memory'))).toBe(true)
    expect(existsSync(events)).toBe(false)
  }, 30_000)
})

describe('classifying a failing round test file from its reruns', () => {
  const BASE = 'b'.repeat(40)
  const green = { outcome: 'passed' as const }
  const fiveGreen = { attempts: Array.from({ length: 5 }, () => green) }
  const failure = (extra: Partial<RecordedRoundTestFailure> = {}): RecordedRoundTestFailure => ({
    test: 'a.test.ts',
    location: 'a.test.ts:1',
    excerpt: 'error: boom',
    names: ['case one'],
    ...extra
  })
  const classOf = (extra: Partial<RecordedRoundTestFailure>, base: string | null = BASE) =>
    classifyRoundTestFailure(failure(extra), base ?? undefined).classification

  test('five green head attempts and a green base run are flaky', () => {
    expect(classOf({ atHead: fiveGreen, atBase: green })).toBe('flaky')
  })

  const threeGreen = { attempts: fiveGreen.attempts.slice(0, 3), timedOut: true as const }

  test('three isolated passes until the time ran out take precedence over a round budget kill', () => {
    const file = failure({ changed: false, budgetKilled: ['case one'], atHead: threeGreen, atBase: green })
    expect(classifyRoundTestFailure(file, BASE, { environment: true, allowTimeLimitedFlakes: true })).toMatchObject({
      classification: 'flaky',
      reason: 'it passed 3 isolated attempts at the head and passes at the base commit'
    })
    expect(classifyRoundTestFailure(file, BASE, { environment: true }).classification).toBe('environment')
    expect(classifyRoundTestFailure(file, BASE).classification).toBe('blocking')
  })

  test.each([3, 4])('three isolated passes until the time ran out clear the round with %i passes', (count) => {
    const file = failure({
      changed: false,
      atHead: { ...threeGreen, attempts: fiveGreen.attempts.slice(0, count) },
      atBase: green
    })
    const options = { allowTimeLimitedFlakes: true }
    expect(classifyRoundTestFailure(file, BASE, options).classification).toBe('flaky')
    expect(classifyRoundTestFailure(file, BASE).classification).toBe('blocking')
  })

  const stillBlocking: Array<[string, Partial<RecordedRoundTestFailure>]> = [
    ['only two passes', { atHead: { ...threeGreen, attempts: threeGreen.attempts.slice(0, 2) } }],
    ['a failed attempt', { atHead: { ...threeGreen, attempts: [...threeGreen.attempts, { outcome: 'failed' }] } }],
    [
      'an attempt with no verdict',
      { atHead: { ...threeGreen, attempts: [...threeGreen.attempts, { outcome: 'none' }] } }
    ],
    ['a cancel', { atHead: { attempts: threeGreen.attempts, detail: 'cancelled' } }],
    ['a changed file', { changed: true }],
    ['an unread change set', { changed: undefined }],
    ['a base run without a verdict', { atBase: { outcome: 'none' } }],
    ['an older record without the time field', { atHead: { attempts: threeGreen.attempts } }]
  ]
  test.each(stillBlocking)('three isolated passes until the time ran out do not clear %s', (_label, extra) => {
    const file = failure({ changed: false, atHead: threeGreen, atBase: green, ...extra })
    expect(classifyRoundTestFailure(file, BASE, { allowTimeLimitedFlakes: true }).classification).toBe('blocking')
  })

  test('a changed or added file blocks whatever its reruns say', () => {
    expect(classOf({ changed: true, atHead: fiveGreen, atBase: green })).toBe('blocking')
    expect(classOf({ changed: true, atBase: { outcome: 'failed', failedNames: ['case one'] } })).toBe('blocking')
  })

  test('fewer than five green attempts, a failed attempt, or an attempt with no verdict never clear a file', () => {
    expect(classOf({ atHead: { attempts: fiveGreen.attempts.slice(0, 4) }, atBase: green })).toBe('blocking')
    expect(
      classOf({ atHead: { attempts: [green, green, { outcome: 'failed', failedNames: ['case one'] }] }, atBase: green })
    ).toBe('blocking')
    expect(
      classOf({
        atHead: { attempts: [...fiveGreen.attempts.slice(0, 4), { outcome: 'none', detail: 'x' }] },
        atBase: green
      })
    ).toBe('blocking')
    expect(classOf({ atHead: { attempts: [green] }, atBase: green })).toBe('blocking')
  })

  test('five green attempts with a missing, unknown or red base run block', () => {
    expect(classOf({ atHead: fiveGreen })).toBe('blocking')
    expect(classOf({ atHead: fiveGreen, atBase: { outcome: 'none', detail: 'timed out' } })).toBe('blocking')
    expect(classOf({ atHead: fiveGreen, atBase: { outcome: 'failed', failedNames: ['other'] } })).toBe('blocking')
  })

  test('a red base run is pre-existing only when it names every failing case of the head', () => {
    expect(classOf({ atBase: { outcome: 'failed', failedNames: ['case one', 'extra'] } })).toBe('pre-existing')
    expect(classOf({ atBase: { outcome: 'failed', failedNames: ['renamed'] } })).toBe('blocking')
    expect(classOf({ atBase: { outcome: 'failed' } })).toBe('blocking')
    expect(classOf({ atBase: { outcome: 'failed', failedNames: [] } })).toBe('blocking')
    expect(classOf({ names: [], atBase: { outcome: 'failed', failedNames: ['case one'] } })).toBe('blocking')
    // A record that kept no case names is an earlier file-level record and matches on the file.
    expect(
      classifyRoundTestFailure({ ...failure(), names: undefined, atBase: { outcome: 'failed' } }, BASE).classification
    ).toBe('pre-existing')
  })

  test('with no recorded base commit every file blocks', () => {
    expect(classOf({ atHead: fiveGreen, atBase: green }, null)).toBe('blocking')
    expect(classOf({ atBase: { outcome: 'failed', failedNames: ['case one'] } }, null)).toBe('blocking')
  })

  describe('a budget kill in a file the task did not change', () => {
    /** The error each process fixture helper really throws when its subprocess outruns a tiny budget. */
    const syncKill = (): string => {
      try {
        spawnSyncBudgeted('sleep', ['5'], { encoding: 'utf8' }, 50, 'sleeper')
      } catch (error) {
        return (error as Error).message
      }
      throw new Error('the subprocess was not killed')
    }
    const asyncKill = async (): Promise<string> => {
      try {
        await spawnBudgetedAsync(['sleep', '5'], {}, 50, 'sleeper')
      } catch (error) {
        return (error as Error).message
      }
      throw new Error('the subprocess was not killed')
    }
    const outputWith = (message: string, other = 'plain failure') =>
      [
        'a.test.ts:',
        `error: ${message}`,
        '      at /repo/a.test.ts:10:5',
        '(fail) slow case [5001.00ms]',
        '(pass) fine [0.10ms]',
        `error: ${other}`,
        '(fail) other case [1.00ms]'
      ].join('\n')

    test('both helpers’ real messages name only the case they killed', async () => {
      for (const message of [syncKill(), await asyncKill()])
        expect(budgetKilledCaseNames(outputWith(message))).toEqual(['slow case'])
    })

    test('a case name that also failed with another error is not wholly a budget kill', async () => {
      const message = await asyncKill()
      const output = [
        `error: ${message}`,
        '(fail) same name [5001.00ms]',
        'error: boom',
        '(fail) same name [1.00ms]'
      ].join('\n')
      expect(budgetKilledCaseNames(output)).toEqual([])
    })

    test('a test runner’s own timeout and any other error are never read as a budget kill', () => {
      expect(
        budgetKilledCaseNames('a.test.ts:\nerror: this test timed out after 5000ms\n(fail) slow case [5001.00ms]')
      ).toEqual([])
      expect(budgetKilledCaseNames('(fail) bare case')).toEqual([])
    })

    const killed = (extra: Partial<RecordedRoundTestFailure> = {}) =>
      failure({ names: ['slow case'], budgetKilled: ['slow case'], changed: false, ...extra })

    test('the round and the ready push class an unchanged file whose every case was killed environment', () => {
      expect(classifyRoundTestFailure(killed(), BASE, { environment: true })).toMatchObject({
        classification: 'environment'
      })
      // Reruns that also time out do not matter: the file's own failure lines decide.
      expect(
        classifyRoundTestFailure(killed({ atHead: { attempts: [{ outcome: 'failed' }] } }), BASE, {
          environment: true
        }).classification
      ).toBe('environment')
    })

    test('the same record called as the required CI run calls it still blocks', () => {
      expect(classifyRoundTestFailure(killed(), BASE).classification).toBe('blocking')
      expect(classifyRoundTestFailure(killed(), BASE, {}).classification).toBe('blocking')
    })

    test('a changed file, a mixed failure and a record that read no case still block', () => {
      const ask = { environment: true }
      expect(classifyRoundTestFailure(killed({ changed: true }), BASE, ask).classification).toBe('blocking')
      expect(classifyRoundTestFailure(killed({ names: ['slow case', 'other case'] }), BASE, ask).classification).toBe(
        'blocking'
      )
      expect(classifyRoundTestFailure(killed({ names: [], budgetKilled: [] }), BASE, ask).classification).toBe(
        'blocking'
      )
      expect(classifyRoundTestFailure(failure(), BASE, ask).classification).toBe('blocking')
      expect(classifyRoundTestFailure(killed(), undefined, ask).classification).toBe('blocking')
      // A file whose change set was never read (no runner folder, a failed diff read) is not known unchanged.
      expect(classifyRoundTestFailure(killed({ changed: undefined }), BASE, ask).classification).toBe('blocking')
    })
  })

  test('the failing cases of a run are read from its fail lines, once each', () => {
    const output = [
      'a.test.ts:',
      '(pass) fine [0.10ms]',
      '(fail) suite > case one [1.25ms]',
      '(fail) suite > case one [1.25ms]',
      '(fail) no time',
      ' 2 fail'
    ].join('\n')
    expect(failedCaseNames(output)).toEqual(['suite > case one', 'no time'])
    expect(failedCaseNames('error: boom')).toEqual([])
  })
})

const POLICY_CI = { mode: 'ci' as const, workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }

describe('a deferred repair push leaves a receipt for each approved explicit Test Plan command', () => {
  const memoryCache = (): TestRunCache => {
    const store = new Map<string, TestRunCacheRecord>()
    return { get: (key) => store.get(key), set: (key, record) => void store.set(key, record) }
  }
  const headOf = (dir: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
  const planBody = (...commands: string[]) => `## Test Plan\n\n\`\`\`\n${commands.join('\n')}\n\`\`\`\n`
  const count = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').length : 0)

  /** A repair publish whose hook deferred (or not): the fake push writes the record the real hook writes. */
  function setup(input: {
    body: string | null
    open?: boolean
    deferred?: boolean
    liveBody?: string
    commandTimeoutMs?: number
  }) {
    const dir = repo()
    // The run directory lives outside the worktree, as the driver's does: a file in it would read as drift.
    const store = stagedPullRequestStore(fixtureDir('repair-run-'))
    if (input.body !== null) store.write({ title: 't', body: input.body })
    const cache = memoryCache()
    const logs: string[] = []
    const base = {
      ...baseTools([]),
      readPullRequest: async () => ({ ok: true, result: { body: input.liveBody ?? '' } }),
      publishChanges: async () => {
        const head = headOf(dir)
        if (input.deferred !== false) {
          const recordPath = gitPath(dir, READY_TESTS_DEFERRED_RECORD) as string
          mkdirSync(dirname(recordPath), { recursive: true })
          writeFileSync(
            recordPath,
            JSON.stringify({
              version: 1,
              kind: 'repair',
              head,
              branch: 'task/issue-1',
              runId: 'run-1',
              workflow: POLICY_CI.workflow,
              check: POLICY_CI.check,
              recordedAt: new Date().toISOString()
            })
          )
        }
        return { ok: true, result: { pushedHead: head } }
      }
    } as unknown as DevToolContext
    const tools = withV2DevTools(base, {
      worktreePath: dir,
      runId: 'run-1',
      branch: 'task/issue-1',
      store,
      findOpenPullRequest: () => (input.open === false ? null : { number: 9 }),
      onStoragePush: () => {},
      readTask: () => ({ title: 'Feat(x): y', body: '' }),
      readyTestsPolicy: () => POLICY_CI,
      checkBaseline: () => ({ ok: true }),
      commandCache: cache,
      ...(input.commandTimeoutMs !== undefined ? { commandTimeoutMs: input.commandTimeoutMs } : {}),
      log: (line) => logs.push(line)
    })
    // What the report engine's deferred composition reads for this head.
    const compose = (command: string, using: TestRunCache = cache) =>
      resolveDeferredGroupC([`required-ci "${POLICY_CI.check}" ${POLICY_CI.workflow}`, command], dir, using, {
        readPolicy: () => POLICY_CI
      })
    return { dir, tools, compose, logs }
  }
  const counterPath = () => join(fixtureDir('repair-counter-'), 'runs')

  test('a passing command leaves a green receipt the deferred composition accepts, and the same composition refuses without it', async () => {
    const runs = counterPath()
    const command = `printf x >> ${JSON.stringify(runs)}`
    const f = setup({ body: planBody('bun test a.test.ts → 0 fail', command) })
    const result = await f.tools.publishChanges('Fix(x): y')
    expect(result).toEqual({ ok: true, result: { pushedHead: headOf(f.dir) } })
    expect(count(runs)).toBe(1)
    const composed = await f.compose(command)
    expect(composed?.commands.map((c) => c.command)).toContain(command)
    // The same composition refuses a command that holds no receipt at this head (a receipt may also sit in the
    // on-disk store, so an empty in-memory cache is not an absent receipt).
    await expect(f.compose(`printf y >> ${JSON.stringify(runs)}`)).rejects.toBeInstanceOf(DeferredEvidenceError)
  })

  test('a failing command is reported with its name, exit and the pushed head, and leaves no green receipt', async () => {
    const command = 'echo boom-output && exit 3'
    const f = setup({ body: planBody(command) })
    const result = await f.tools.publishChanges('Fix(x): y')
    expect(result.ok).toBe(true)
    const text = JSON.stringify(result)
    expect(text).toContain(headOf(f.dir))
    expect(text).toContain(command)
    expect(text).toContain('exit 3')
    expect(text).toContain('boom-output')
    expect(text).toContain('untrusted')
    await expect(f.compose(command)).rejects.toBeInstanceOf(DeferredEvidenceError)
  })

  test('a staged body that cannot be read is reported with nothing run', async () => {
    const f = setup({ body: null })
    const result = await f.tools.publishChanges('Fix(x): y')
    expect(result.ok).toBe(true)
    expect(JSON.stringify(result)).toContain('could not be read')
    expect(JSON.stringify(result)).toContain(headOf(f.dir))
    expect(f.logs.filter((line) => line.includes('explicit Test Plan commands'))).toEqual([])
  })

  test('a second repair push of the same head and tree runs no command', async () => {
    const runs = counterPath()
    const f = setup({ body: planBody(`printf x >> ${JSON.stringify(runs)}`) })
    await f.tools.publishChanges('Fix(x): y')
    await f.tools.publishChanges('Fix(x): y')
    expect(count(runs)).toBe(1)
  })

  test('only the staged body is read: a command written only in the live body is never run', async () => {
    const staged = counterPath()
    const liveOnly = counterPath()
    // The live body of the open pull request names a command the staged body does not; every live read returns it.
    const live = planBody(`printf x >> ${JSON.stringify(liveOnly)}`)
    const f = setup({ body: planBody(`printf x >> ${JSON.stringify(staged)}`), liveBody: live })
    await f.tools.publishChanges('Fix(x): y')
    expect(count(staged)).toBe(1)
    expect(count(liveOnly)).toBe(0)
  })

  test('a command past its limit is reported as timed out with the pushed head, and the result fits the tool schema', async () => {
    const f = setup({ body: planBody('sleep 5'), commandTimeoutMs: 300 })
    const result = await f.tools.publishChanges('Fix(x): y')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.explicitCommands).toContain('timed out')
    expect(result.result.explicitCommands).toContain(headOf(f.dir))
    expect(result.result.explicitCommands).toContain('sleep 5')
    const entry = DEV_TOOL_CATALOG.find((tool) => tool.name === 'publish_changes')
    expect(validatesJsonSchema(entry?.successOutputSchema, result.result)).toBe(true)
    await expect(f.compose('sleep 5')).rejects.toBeInstanceOf(DeferredEvidenceError)
  })

  test('a publish with no open pull request, and a repair push that did not defer, run no command', async () => {
    for (const input of [{ open: false }, { deferred: false }]) {
      const runs = counterPath()
      const f = setup({ body: planBody(`printf x >> ${JSON.stringify(runs)}`), ...input })
      const result = await f.tools.publishChanges('Fix(x): y')
      expect(result.ok).toBe(true)
      expect(count(runs)).toBe(0)
    }
  })
})

for (const agent of ['claude', 'codex'] as const) {
  describe(`a published pull request sent back by a Principal ruling (${agent})`, () => {
    beforeAll(setUpWorld)
    afterAll(tearDownWorld)
    const ruling = { ordinal: 3, text: 'Rename the flag before merging.' }
    const attachedSentBack = (): Parameters<typeof runV2>[1] => {
      let posted: { reviewer: string; security: string } | null = null
      return {
        attachAtRound: 1,
        setUp: async (world) => {
          world.commit(true)
          // The approvals were cast before the send-back; the review inputs now bind the send-back's ordinal.
          posted = await world.approvalsOfHead({ rulingOrdinal: 0 })
          world.rulingOrdinal = ruling.ordinal
        },
        postedVerdicts: () => posted,
        unconsumedSendBack: () => ruling
      }
    }

    test('a send-back re-entry sends the Developer back with the ruling text on both agents', async () => {
      const observed = await runV2(agent, attachedSentBack())
      expect(observed.spawns.developer).toBeGreaterThanOrEqual(1)
      const first = observed.prompts.developer[0] ?? ''
      expect(first).toContain('Rename the flag before merging.')
      expect(first).toContain("Principal's ruling")
      expect(first.indexOf('Rename the flag before merging.')).toBeLessThan(first.indexOf('# Frozen brief'))
      expect(records(observed, 'reconcile-external-state')[0]?.sendBack?.kind).toBe('principal-send-back')
    })

    test('both reviewers judge the head the sent-back turn produced, with no approval carried', async () => {
      const observed = await runV2(agent, attachedSentBack())
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.steps.map((step) => step.node)).toContain('dispatch-reviewers')
    })

    test('no unconsumed send-back leaves the reconcile step attaching as before', async () => {
      const observed = await runV2(agent, { ...attachedSentBack(), unconsumedSendBack: () => null })
      expect(records(observed, 'reconcile-external-state')[0]?.sendBack ?? null).toBeNull()
    })
  })
}

const NAMED_PLAN = [
  '',
  '## 9. Test Plan',
  '',
  '```',
  "bun test sample.ts -t 'alpha case' → the first case (O1)",
  "bun test absent.test.ts -t 'beta case' → the second case (O2)",
  "bun test sample.ts -t 'gamma case' --timeout 5 → another shape, left alone",
  'bun run typecheck',
  '```',
  ''
].join('\n')

for (const agent of ['claude', 'codex'] as const) {
  describe(`named Test Plan tests before review (${agent})`, () => {
    beforeAll(setUpWorld)
    afterAll(tearDownWorld)

    test('a missing named test sends the Developer back before review on both agents', async () => {
      let calls = 0
      const observed = await runV2(agent, {
        setUp: (world) => {
          world.briefNote = NAMED_PLAN
        },
        // `absent.test.ts` is never in the worktree, so its line is missing on every check; `alpha case` is missing
        // on the first check only.
        namedTest: () => {
          calls += 1
          return calls === 1
            ? { status: 0, output: 'error: regex "alpha case" matched 0 tests. Searched 1 file' }
            : { status: 0, output: '1 pass' }
        }
      })
      const gates = observed.steps.filter((step) => step.node === 'run-mechanical-gates')
      expect(gates[0]?.exitCode).toBe(1)
      expect(gates[0]?.stdout).toContain("- sample.ts -t 'alpha case'")
      expect(gates[0]?.stdout).toContain("- absent.test.ts -t 'beta case'")
      expect(gates[0]?.stdout).not.toContain('gamma case')
      // No reviewer is dispatched before the first red gate has been answered.
      const nodes = observed.steps.map((step) => step.node)
      const reviewAt = nodes.indexOf('dispatch-reviewers')
      if (reviewAt !== -1) expect(reviewAt).toBeGreaterThan(nodes.indexOf('run-mechanical-gates'))
      expect(observed.spawns.developer).toBeGreaterThanOrEqual(2)
      expect(observed.prompts.developer[1] ?? '').toContain("- sample.ts -t 'alpha case'")
      expect(observed.prompts.developer[1] ?? '').toContain("- absent.test.ts -t 'beta case'")
    })

    test('present named tests reach the reviewers', async () => {
      const observed = await runV2(agent, {
        setUp: (world) => {
          world.briefNote = NAMED_PLAN.replace('absent.test.ts', 'sample.ts')
        },
        // A named test that matches but fails is present: the round tests judge pass or fail.
        namedTest: () => ({ status: 1, output: '1 fail' })
      })
      expect(observed.world.namedTestRuns).toEqual(['sample.ts -t alpha case', 'sample.ts -t beta case'])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.spawns.developer).toBe(1)
    })
  })
}

describe('the personal time of one test command inside a run', () => {
  const TEAM = 700_000
  const OWN = 120_000

  /** Runs `body` from a checkout whose team file sets `TEAM` and whose personal file, when given, sets `own`. */
  async function fromCheckout(own: number | null, body: (dir: string) => Promise<void>): Promise<void> {
    const dir = repo()
    const config = JSON.stringify({ report: { commandTimeoutMs: TEAM } })
    writeFileSync(join(dir, 'vinaya.config.json'), config)
    // The worktree has to be clean for the ready step, so the personal file is ignored as in a real checkout.
    writeFileSync(join(dir, '.gitignore'), 'vinaya.config.local.json\nsample.test.ts\n')
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'config'], { cwd: dir })
    if (own !== null)
      writeFileSync(join(dir, 'vinaya.config.local.json'), JSON.stringify({ report: { commandTimeoutMs: own } }))
    const bin = fixtureDir('command-time-gh-')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${Buffer.from(config).toString('base64')}'\n`, { mode: 0o755 })
    const env = { ...process.env }
    const cwd = process.cwd()
    try {
      delete process.env.VINAYA_ROLE
      delete process.env.GITHUB_ACTIONS
      Object.assign(process.env, { PATH: `${bin}:${env.PATH ?? ''}`, GITHUB_REPOSITORY: 'o/r' })
      process.chdir(dir)
      await body(dir)
    } finally {
      process.chdir(cwd)
      for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
      Object.assign(process.env, env)
    }
  }

  /** The limit the ready step's own command run is given, with `left` milliseconds left of the step. */
  async function readyStepLimits(dir: string, left: number): Promise<number[]> {
    const limits: number[] = []
    // One command, and only its limit is read: whether it then passes is the supervision's own tests' concern.
    await runExplicitCommandsLive({
      worktreePath: dir,
      head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(),
      branch: 'task/issue-1',
      body: '',
      commands: ['true'],
      deadlineAt: 1_000 + left,
      now: () => 1_000,
      cache: { get: () => undefined, set: () => {} },
      startDeadline: (_fire, ms) => {
        limits.push(ms)
        return () => {}
      }
    })
    return limits
  }

  /** The limit the check of the named tests gives each test it runs. */
  async function namedCheckLimits(dir: string): Promise<number[]> {
    writeFileSync(join(dir, 'sample.test.ts'), '')
    const limits: number[] = []
    const task = {
      bound: { protectedChangeRefusal: async () => null },
      worktreePath: dir,
      runtimeDir: fixtureDir('command-time-run-'),
      issueNumber: 7,
      branch: 'task/issue-1',
      frozenBrief: () =>
        "## 9. Test Plan\n\n```\nbun test sample.test.ts -t 'alpha' → ok (O1)\nbun test sample.test.ts -t 'beta' → ok (O2)\n```\n",
      v2: {
        stagedPullRequest: () => null,
        runLocalChecks: () => ({ passed: true, output: '' }),
        runNamedTest: (input: { timeoutMs: number }) => {
          limits.push(input.timeoutMs)
          return { status: 0, output: 'matched 0 tests' }
        }
      }
    } as unknown as TaskInput
    await runLocalChecks(task, { results: {} } as never)
    return limits
  }

  test('the ready step gives each command the personal time, and the time left when that is smaller', async () => {
    await fromCheckout(OWN, async (dir) => {
      expect(await readyStepLimits(dir, 3_000_000)).toEqual([OWN])
      expect(await readyStepLimits(dir, 5_000)).toEqual([5_000])
    })
  })

  test('the check of the named tests gives each test the personal time', async () => {
    await fromCheckout(OWN, async (dir) => {
      expect(await namedCheckLimits(dir)).toEqual([OWN, OWN])
    })
  })

  test('without a personal file both give the team’s time', async () => {
    await fromCheckout(null, async (dir) => {
      expect(await readyStepLimits(dir, 3_000_000)).toEqual([TEAM])
      expect(await namedCheckLimits(dir)).toEqual([TEAM, TEAM])
    })
  })

  test('a run keeps the personal time it first read when the file changes', async () => {
    await fromCheckout(OWN, async (dir) => {
      expect(await namedCheckLimits(dir)).toEqual([OWN, OWN])
      writeFileSync(join(dir, 'vinaya.config.local.json'), JSON.stringify({ report: { commandTimeoutMs: 9 } }))
      expect(await readyStepLimits(dir, 3_000_000)).toEqual([OWN])
    })
  })
})
