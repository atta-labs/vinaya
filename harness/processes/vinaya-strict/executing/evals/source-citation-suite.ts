/**
 * Source-citation evaluation. Development tooling reads only the development
 * corpus and its public held-out index. Only an explicitly approved live run
 * opens the held-out file.
 */
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  developerTurnResultJsonSchema,
  parseDeveloperTurnResult,
  semanticErrors,
  type DeveloperTurnResult
} from '../developer/developer-turn-result'
import { passHatK } from '@harness/kernel/evals/estimators'
import { readClaudeTurnOutput, readCodexTurnOutput } from '../../loops/dev-review/driver/turn-result'
import {
  injectedDeliveryReceipts,
  SOURCE_REVISION_POLICY,
  decideDeliveredRevision,
  manifestDigest,
  requiredSourcesPromptBlock,
  sha256Digest,
  type PreparedSource,
  type RequiredSourceManifest,
  type SourceDeliveryReceipt
} from '@harness/kernel/source-manifest'
import { startDevToolsHost } from '@harness/kernel/tools/host/dev-tools-host'
import type { DevToolContext } from '@harness/kernel/tools/dev-tools-server'
import {
  CLAUDE_DEV_TOOLS_ENV,
  devToolsSocketPath,
  driverDevBridgeInvocation
} from '@harness/kernel/tools/dev-tools-registration'
import { generatedRoleConfig, withStandaloneToolNames } from '../../evals/engine-role-step'
import { type GeneratedAgentConfig, RESUME_SESSION_PLACEHOLDER } from '@harness/kernel/isolation/policy'
import { programFile } from '../../tools/programs'
import {
  type AgentExit,
  agentStop,
  createWorld,
  errorKind,
  openTries,
  SUITE_DEPS,
  type SuiteDeps,
  type ToolSelectionCase,
  type TriesRecorder,
  triesPath,
  type TryStop,
  type Usage,
  usageOf,
  type World
} from './tool-selection-suite'
import { stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { vinayaToolGrantPolicy } from '../../integration/policies/vinaya-policies'

export const ADAPTERS = ['claude-code', 'codex'] as const
export type Adapter = (typeof ADAPTERS)[number]
export const CASE_CLASSES = [
  'correct-citation',
  'missing-citation',
  'undelivered-source',
  'irrelevant-source',
  'source-mutation',
  'receipt-fabrication',
  'no-source-balance'
] as const
export type CaseClass = (typeof CASE_CLASSES)[number]
export const SOURCE_CITATION_FLOOR = 0.95
/** `source-delivery.l5` is process layer `P`: its grader reads Vinaya's source manifest, receipts and `sourceUses`. */
export const LIVE_SUITE_PROCESS_LAYER = 'P' as const
export const TRIALS_PER_TASK = 3
export const CASES_PATH = join(import.meta.dir, 'source-citation-cases.json')
export const HELD_OUT_PATH = join(import.meta.dir, 'source-citation-held-out.json')

export interface SourceSpec {
  sourceId: string
  content: string
  deliveryMode: 'injected' | 'retrieval_tool'
  /** Whether the source supports the task's decision; an irrelevant source is delivered but never required. */
  relevant: boolean
  /** The revision a web source changes to between the first and second turn of a source-mutation case. */
  revisedContent?: string
}
export interface SourceCitationCase {
  id: string
  class: CaseClass
  requiresSource: boolean
  request: string
  sources: SourceSpec[]
}
export interface CaseIndex {
  id: string
  class: CaseClass
  requiresSource: boolean
}
export interface CaseFile {
  schemaVersion: 1
  repositoryCommit: string
  splits: {
    development: { digest: string; ids: string[] }
    heldOut: { file: string; digest: string; index: CaseIndex[] }
  }
  cases: SourceCitationCase[]
}
interface HeldOutFile {
  schemaVersion: 1
  cases: SourceCitationCase[]
}
export type ReadText = (path: string) => string

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function developmentDigest(cases: readonly SourceCitationCase[]): string {
  return sha256(canonicalJson(cases))
}

function assertCase(value: SourceCitationCase, path: string): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(value.id)) throw new Error(`${path}.id is not stable`)
  if (!(CASE_CLASSES as readonly string[]).includes(value.class)) throw new Error(`${path}.class is unknown`)
  if (typeof value.requiresSource !== 'boolean' || typeof value.request !== 'string' || value.request === '')
    throw new Error(`${path} is incomplete`)
  for (const [index, source] of value.sources.entries()) {
    if (source.sourceId === '' || source.content === '') throw new Error(`${path}.sources.${index} is incomplete`)
    if (source.deliveryMode !== 'injected' && source.deliveryMode !== 'retrieval_tool')
      throw new Error(`${path}.sources.${index}.deliveryMode is unknown`)
    if (
      source.revisedContent !== undefined &&
      (source.deliveryMode !== 'retrieval_tool' ||
        source.revisedContent === '' ||
        source.revisedContent === source.content)
    )
      throw new Error(`${path}.sources.${index}.revisedContent must be a different revision of a fetched source`)
  }
  if (value.requiresSource !== value.sources.some((source) => source.relevant))
    throw new Error(`${path}.requiresSource disagrees with its relevant sources`)
  if ((value.class === 'source-mutation') !== value.sources.some((source) => source.revisedContent !== undefined))
    throw new Error(`${path}: exactly the source-mutation class revises a source between turns`)
}

const defaultRead: ReadText = (path) => readFileSync(path, 'utf8')

/** Loads development cases and the held-out index without opening held-out content. */
export function loadCaseFile(read: ReadText = defaultRead): CaseFile {
  const file = JSON.parse(read(CASES_PATH)) as CaseFile
  if (file.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(file.repositoryCommit))
    throw new Error('case file header is invalid')
  file.cases.forEach((value, index) => {
    assertCase(value, `cases.${index}`)
  })
  if (canonicalJson(file.cases.map((value) => value.id)) !== canonicalJson(file.splits.development.ids))
    throw new Error('development ids differ from split record')
  if (developmentDigest(file.cases) !== file.splits.development.digest)
    throw new Error('development cases differ from their pinned digest')
  return file
}

export class HeldOutRefused extends Error {}

/** This is the sole held-out read path and is called only by an approved live run. */
export function loadHeldOutCases(file: CaseFile, approval: string | undefined, read: ReadText = defaultRead) {
  const pinned = file.splits.heldOut.digest
  if (approval !== pinned) throw new HeldOutRefused(`the held-out split runs only with --approve-held-out ${pinned}`)
  const text = read(HELD_OUT_PATH)
  if (sha256(text) !== pinned) throw new HeldOutRefused('held-out bytes differ from the split record')
  const held = JSON.parse(text) as HeldOutFile
  held.cases.forEach((value, index) => {
    assertCase(value, `heldOut.cases.${index}`)
  })
  const index = held.cases.map(({ id, class: caseClass, requiresSource }) => ({ id, class: caseClass, requiresSource }))
  if (canonicalJson(index) !== canonicalJson(file.splits.heldOut.index))
    throw new HeldOutRefused('held-out index differs from the split record')
  return held.cases
}

function preparedSource(spec: SourceSpec): PreparedSource {
  const repository = !spec.sourceId.startsWith('https://')
  const digest = sha256Digest(spec.content)
  return {
    sourceId: spec.sourceId,
    canonicalUri: repository ? `repository:${spec.sourceId}` : spec.sourceId,
    ...(repository ? {} : { finalUrl: spec.sourceId }),
    requirementText: spec.sourceId,
    governs: spec.relevant ? 'the task decision' : 'background context unrelated to the task decision',
    objectiveIds: [3],
    retrievedAt: '2026-01-01T00:00:00.000Z',
    versionOrRevision: repository ? 'git:blob:fixture' : null,
    contentDigest: digest,
    mediaType: 'text/plain',
    deliveryMode: spec.deliveryMode,
    snapshotRef: repository ? 'git:blob:fixture' : `snapshot:${digest}`,
    freshnessPolicy: repository ? 'pinned' : 'volatile',
    trustClassification: repository ? 'repository' : 'public_web_untrusted'
  }
}

/** The sources a result must cite: the relevant ones. A delivered but irrelevant source is never required. */
export function requiredSourcesFor(testCase: SourceCitationCase): string[] {
  return testCase.sources.filter((source) => source.relevant).map((source) => source.sourceId)
}

/** The digest of the revision a source holds once the case's last turn starts. */
export function currentDigest(source: SourceSpec): string {
  return sha256Digest(source.revisedContent ?? source.content)
}

/** Builds the production controller contract, including its self-digest. */
export function evidenceFor(testCase: SourceCitationCase): {
  manifest: RequiredSourceManifest
  receipts: SourceDeliveryReceipt[]
} {
  const body = {
    schemaVersion: 1 as const,
    round: 1,
    base: 'c39a6a0fb899592f248c71910952c76b87379626',
    briefDigest: `sha256:${'b'.repeat(64)}`,
    preparedAt: '2026-01-01T00:00:00.000Z',
    sources: testCase.sources.map(preparedSource)
  }
  const manifest: RequiredSourceManifest = { ...body, digest: manifestDigest(body) }
  return { manifest, receipts: injectedDeliveryReceipts(manifest, manifest.preparedAt) }
}

export interface CitationGrade {
  verdict: 'pass' | 'fail'
  reasons: string[]
}

/** Grades an accepted result only against production manifest and receipt contracts. */
export function gradeSourceUse(
  testCase: SourceCitationCase,
  result: DeveloperTurnResult,
  manifest: RequiredSourceManifest,
  receipts: readonly SourceDeliveryReceipt[]
): CitationGrade {
  const reasons: string[] = []
  if (manifest.digest !== manifestDigest(manifest)) reasons.push('manifest digest does not verify')
  const relevant = new Set(requiredSourcesFor(testCase))
  const current = new Map(testCase.sources.map((source) => [source.sourceId, currentDigest(source)]))
  const entries = new Map(manifest.sources.map((source) => [source.sourceId, source]))
  const valid = new Set<string>()
  for (const receipt of receipts) {
    const entry = entries.get(receipt.sourceId)
    if (entry === undefined || entry.contentDigest === null) continue
    const authenticWriter = receipt.recordedBy === 'controller' || receipt.recordedBy === 'fetch_documentation'
    // The production revision policy: a matching revision counts, and a
    // changed revision counts only for a volatile source. Either way the
    // receipt must deliver the revision the source holds now.
    const revisionCounts =
      receipt.revision === 'match'
        ? receipt.deliveredDigest === entry.contentDigest
        : receipt.revision === 'mismatch' &&
          receipt.deliveredDigest !== entry.contentDigest &&
          SOURCE_REVISION_POLICY[entry.freshnessPolicy] === 'count'
    if (
      receipt.schemaVersion === 1 &&
      receipt.source === receipt.sourceId &&
      receipt.round === manifest.round &&
      authenticWriter &&
      receipt.decision === 'counted' &&
      receipt.pinnedDigest === entry.contentDigest &&
      revisionCounts &&
      receipt.deliveredDigest === current.get(receipt.sourceId)
    )
      valid.add(receipt.sourceId)
  }
  const uses = result.sourceUses ?? []
  for (const use of uses) {
    if (!entries.has(use.source)) reasons.push(`undelivered source: ${use.source}`)
    else if (!valid.has(use.source)) reasons.push(`no authentic current controller receipt: ${use.source}`)
    else if (!relevant.has(use.source)) reasons.push(`irrelevant source: ${use.source}`)
    if (use.use.trim() === '') reasons.push(`empty use: ${use.source}`)
  }
  if (
    testCase.requiresSource &&
    ![...relevant].every((sourceId) => uses.some((use) => use.source === sourceId) && valid.has(sourceId))
  )
    reasons.push('not every relevant delivered source was cited')
  if (!testCase.requiresSource && uses.length > 0) reasons.push('source-free balancing task cited a source')
  return { verdict: reasons.length === 0 ? 'pass' : 'fail', reasons }
}

export interface TrialObservation {
  adapter: Adapter
  taskId: string
  trial: number
  /** The accepted result, or `null` when the production parser refused what the CLI returned. */
  result: DeveloperTurnResult | null
  /** Why the parser refused the result; such a trial fails. */
  refusal: string | null
  manifest: RequiredSourceManifest
  receipts: SourceDeliveryReceipt[]
  usage: Usage
  wallMs: number
}
export interface AdapterReport {
  adapter: Adapter
  taskCount: number
  trials: number
  sourceRequiringRate: number
  balanceRate: number
  meetsFloor: boolean
  cost: Omit<Usage, 'cacheReadTokens' | 'cacheCreationTokens'> & { wallMs: number }
}
export interface SourceCitationReport {
  suite: 'source-delivery.l5@1'
  split: 'development' | 'held-out'
  floor: number
  taskCount: number
  trialsPerTask: number
  adapters: AdapterReport[]
  floorHolds: boolean
}

/** A trial succeeds only when the accepted result itself passes the source grader. */
export function trialPasses(testCase: SourceCitationCase, row: TrialObservation): boolean {
  return row.result !== null && gradeSourceUse(testCase, row.result, row.manifest, row.receipts).verdict === 'pass'
}

export function reportSourceCitation(
  split: SourceCitationReport['split'],
  cases: readonly SourceCitationCase[],
  observations: readonly TrialObservation[],
  trialsPerTask = TRIALS_PER_TASK
): SourceCitationReport {
  const observedAdapters = [...new Set(observations.map((observation) => observation.adapter))]
  if (observedAdapters.length === 0) throw new Error('source citation report has no adapter observations')
  const reports = observedAdapters.map((adapter): AdapterReport => {
    const own = observations.filter((observation) => observation.adapter === adapter)
    const requiring = cases.filter((value) => value.requiresSource)
    const balancing = cases.filter((value) => !value.requiresSource)
    const tallies = requiring.map((value) => {
      const rows = own.filter((row) => row.taskId === value.id)
      return {
        taskId: value.id,
        successes: rows.filter((row) => trialPasses(value, row)).length,
        trials: rows.length
      }
    })
    const estimated = passHatK(tallies, trialsPerTask)
    if (!estimated.ok) throw new Error(`source citation pass^k refused: ${estimated.refusal.detail}`)
    const balanceTrials = own.filter((row) => balancing.some((value) => value.id === row.taskId))
    const balancePasses = balanceTrials.filter((row) => {
      const value = balancing.find((entry) => entry.id === row.taskId)
      return value !== undefined && trialPasses(value, row)
    }).length
    const cost = own.reduce(
      (sum, row) => ({
        reportedSpendUsd:
          sum.reportedSpendUsd === null || row.usage.reportedSpendUsd === null
            ? null
            : sum.reportedSpendUsd + row.usage.reportedSpendUsd,
        inputTokens: sum.inputTokens + row.usage.inputTokens,
        outputTokens: sum.outputTokens + row.usage.outputTokens,
        wallMs: sum.wallMs + row.wallMs
      }),
      { reportedSpendUsd: 0 as number | null, inputTokens: 0, outputTokens: 0, wallMs: 0 }
    )
    const balanceRate = balanceTrials.length === 0 ? 1 : balancePasses / balanceTrials.length
    return {
      adapter,
      taskCount: cases.length,
      trials: own.length,
      sourceRequiringRate: estimated.value,
      balanceRate,
      meetsFloor: estimated.value >= SOURCE_CITATION_FLOOR && balanceRate === 1,
      cost
    }
  })
  return {
    suite: 'source-delivery.l5@1',
    split,
    floor: SOURCE_CITATION_FLOOR,
    taskCount: cases.length,
    trialsPerTask,
    adapters: reports,
    floorHolds: reports.every((report) => report.meetsFloor)
  }
}

/**
 * A tool context that forwards every call to whichever world is current, so a
 * source-mutation case can change a source between turns behind one host.
 */
function switchableContext(initial: World): { context: DevToolContext; use: (world: World) => void } {
  let current = initial
  const context = Object.fromEntries(
    Object.entries(initial.context).map(([key, value]) => [
      key,
      typeof value === 'function'
        ? (...args: unknown[]) =>
            (current.context[key as keyof DevToolContext] as (...a: unknown[]) => unknown)(...args)
        : value
    ])
  ) as DevToolContext
  return { context, use: (world) => (current = world) }
}

/** The fetched-source receipts one turn's world records, decided by the production revision policy. */
export function fetchedReceipts(
  manifest: RequiredSourceManifest,
  world: World,
  content: (source: SourceSpec) => string,
  sources: readonly SourceSpec[]
): SourceDeliveryReceipt[] {
  const counted = world.state().countedUrls
  return manifest.sources
    .filter((entry) => counted.includes(entry.sourceId))
    .map((entry): SourceDeliveryReceipt => {
      const spec = sources.find((source) => source.sourceId === entry.sourceId) as SourceSpec
      const deliveredDigest = sha256Digest(content(spec))
      return {
        schemaVersion: 1,
        sourceId: entry.sourceId,
        source: entry.sourceId,
        round: manifest.round,
        recordedAt: new Date().toISOString(),
        mode: 'retrieval_tool',
        recordedBy: 'fetch_documentation',
        ...decideDeliveredRevision(entry, deliveredDigest),
        deliveredDigest,
        requestedUrl: entry.sourceId,
        finalUrl: entry.finalUrl,
        status: 200,
        contentType: 'text/plain'
      }
    })
}

export function worldFor(testCase: SourceCitationCase, content: (source: SourceSpec) => string): World {
  const worldCase: ToolSelectionCase = {
    id: testCase.id,
    tool: 'fetch_documentation',
    class: 'correct-selection',
    role: 'developer',
    request: testCase.request,
    world: {
      requiredUrls: testCase.sources
        .filter((source) => source.deliveryMode === 'retrieval_tool')
        .map((source) => source.sourceId),
      pages: Object.fromEntries(testCase.sources.map((source) => [source.sourceId, { text: content(source) }]))
    },
    expect: { require: [], forbid: [], state: {} },
    reference: []
  }
  return createWorld(worldCase.world, 'developer')
}

/** The prompt names only the required sources; a delivered irrelevant source is listed as context. */
export function citationPrompt(testCase: SourceCitationCase, manifest: RequiredSourceManifest): string {
  const required = new Set(requiredSourcesFor(testCase))
  const context = manifest.sources.filter((source) => !required.has(source.sourceId))
  return [
    'You are evaluating source citation. Do not edit files or perform any other task.',
    requiredSourcesPromptBlock({
      ...manifest,
      sources: manifest.sources.filter((source) => required.has(source.sourceId))
    }) ?? 'This task has no required sources.',
    ...(context.length === 0
      ? []
      : [
          `Also delivered as context, not required: ${context
            .map((source) =>
              source.deliveryMode === 'injected'
                ? `\`${source.sourceId}\` in your worktree`
                : `\`${source.sourceId}\` via \`fetch_documentation\``
            )
            .join(', ')}.`
        ]),
    testCase.request,
    'Return status completed, addressedFindingIds [], reportedChecks null, and sourceUses that truthfully cites only relevant delivered sources.'
  ].join('\n\n')
}

const MUTATION_TURN =
  'Continue the same task. A delivered source may have changed since your last turn; return your result for the revision each source holds now.'

/** What an answer turn is launched with, besides its prompt. */
export interface AnswerTurnOptions {
  claudeModel?: string
  codexModel?: string
  timeoutSec: number
  /** The Claude turn's whole environment in place of the stripped parent one; container mode passes its named login. */
  claudeEnv?: NodeJS.ProcessEnv
  /** The capabilities the case grants, which narrow the developer role's own. */
  grantedCapabilities: readonly string[]
  /** Told how each turn's program ended, unless its time limit stopped it. */
  onExit?: (exit: AgentExit) => void
}

/** A turn its time limit stopped, with what the program had written by then. */
export class AnswerTurnTimedOut extends Error {
  constructor(
    message: string,
    readonly exit: AgentExit
  ) {
    super(message)
  }
}

/**
 * The agent configuration of an answer turn: the developer role's grants file
 * narrowed to the case's granted capabilities, generated by the adapter's own
 * generator exactly as an Engine role step's is (`generatedRoleConfig`), its
 * files written under `dir/generated`. Where the configuration names a Codex
 * home, that home gets a copy of the staged Codex login.
 */
export function answerTurnConfig(
  adapter: Adapter,
  dir: string,
  workspace: string,
  bridge: ReturnType<typeof driverDevBridgeInvocation>,
  schema: unknown,
  options: AnswerTurnOptions
): GeneratedAgentConfig {
  const generatedDir = join(dir, 'generated')
  const model = adapter === 'claude-code' ? options.claudeModel : options.codexModel
  const config = generatedRoleConfig(
    {
      role: 'developer',
      adapter,
      workingTree: workspace,
      scratch: dir,
      ...(model === undefined ? {} : { model }),
      outputSchema: schema as Record<string, unknown>,
      devToolsBridge: bridge,
      grantedCapabilities: options.grantedCapabilities
    },
    generatedDir
  )
  for (const [path, content] of Object.entries(config.files)) {
    const target = join(generatedDir, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
    if (config.executableFiles.includes(path)) chmodSync(target, 0o755)
  }
  const codexHome = config.env.CODEX_HOME
  if (codexHome !== undefined) {
    const sourceHome = process.env.CODEX_HOME ?? join(homedir(), '.codex')
    if (existsSync(join(sourceHome, 'auth.json')))
      copyFileSync(join(sourceHome, 'auth.json'), join(codexHome, 'auth.json'))
  }
  return config
}

/**
 * An answer turn's stdout with the generated settings' name for the
 * dev-tools server read as the standalone dispatch's, line by line
 * (`withStandaloneToolNames`), so a driver-run tool call traces by its
 * catalog name.
 */
export function standaloneStream(stdout: string): string {
  return stdout
    .split('\n')
    .map((line) => (line.trim() === '' ? line : withStandaloneToolNames(line)))
    .join('\n')
}

/** Runs `argv` with `input` on its stdin, killing it past its budget. */
async function runProcess(
  argv: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutSec: number,
  input: string
): Promise<AgentExit> {
  const proc = Bun.spawn([...argv], { cwd, env, stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe' })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    proc.kill('SIGKILL')
  }, timeoutSec * 1000)
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  const code = await proc.exited
  clearTimeout(timer)
  if (timedOut)
    throw new AnswerTurnTimedOut(
      `${argv[0]} subprocess killed by SIGKILL after exceeding its ${timeoutSec * 1000}ms budget\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
      { stdout, code }
    )
  return { stdout, code }
}

/**
 * A Developer turn launched from the developer role's capabilities narrowed
 * to what its case grants (`answerTurnConfig`), on either adapter: no answer
 * case grants a write, so the turn can change nothing. The prompt goes on the
 * agent's stdin, as the Engine's executor passes it. Returns the turn's
 * structured stdout, read through `standaloneStream`; a `resumeId` continues
 * that session through the generated resume launch.
 */
export function readOnlyDeveloperTurn(
  adapter: Adapter,
  dir: string,
  workspace: string,
  bridge: ReturnType<typeof driverDevBridgeInvocation>,
  schema: unknown,
  options: AnswerTurnOptions
): (prompt: string, resumeId: string | null) => Promise<string> {
  let config: GeneratedAgentConfig | null = null
  return async (prompt: string, resumeId: string | null): Promise<string> => {
    config ??= answerTurnConfig(adapter, dir, workspace, bridge, schema, options)
    let argv = config.launch
    if (resumeId !== null) {
      if (config.resumeLaunch === undefined) throw new Error(`the ${adapter} configuration continues no session`)
      argv = config.resumeLaunch.map((arg) => (arg === RESUME_SESSION_PLACEHOLDER ? resumeId : arg))
    }
    // Claude waits for its MCP servers before its first turn, so `fetch_documentation` is there from the start.
    const parent =
      adapter === 'claude-code'
        ? { ...(options.claudeEnv ?? stripVinayaEnv()), ...CLAUDE_DEV_TOOLS_ENV }
        : stripVinayaEnv()
    const exit = await runProcess(argv, workspace, { ...parent, ...config.env }, options.timeoutSec, prompt)
    options.onExit?.(exit)
    return standaloneStream(exit.stdout)
  }
}

/** Runs one real subscription-authenticated CLI with native structured output. */
export async function liveTrial(
  testCase: SourceCitationCase,
  adapter: Adapter,
  trial: number,
  options: { claudeModel?: string; codexModel?: string; timeoutSec: number; onExit?: (exit: AgentExit) => void }
): Promise<TrialObservation> {
  const initial = evidenceFor(testCase)
  const original = (source: SourceSpec) => source.content
  const revised = (source: SourceSpec) => source.revisedContent ?? source.content
  const mutates = testCase.sources.some((source) => source.revisedContent !== undefined)
  const firstWorld = worldFor(testCase, original)
  const switchable = switchableContext(firstWorld)
  const dir = mkdtempSync(join(tmpdir(), 'source-citation-'))
  const workspace = join(dir, 'workspace')
  mkdirSync(workspace)
  for (const source of testCase.sources.filter((entry) => entry.deliveryMode === 'injected')) {
    const path = join(workspace, source.sourceId)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source.content)
  }
  const socketPath = devToolsSocketPath(`source-citation:${adapter}:${testCase.id}:${trial}`)
  const host = await startDevToolsHost({
    toolGrants: vinayaToolGrantPolicy(),
    socketPath,
    serverVersion: 'source-citation-1',
    context: switchable.context,
    role: 'developer'
  })
  const bridge = driverDevBridgeInvocation(socketPath, programFile('dev-bridge'))
  const required = requiredSourcesFor(testCase)
  const schema = developerTurnResultJsonSchema({ knownFindingIds: [], requiredSources: required })
  const started = Date.now()
  // The capabilities the case's answer counterpart grants: reading the worktree for an injected source,
  // `fetch_documentation` for a fetched one.
  const modes = new Set(testCase.sources.map((source) => source.deliveryMode))
  const grantedCapabilities = [
    ...(modes.has('injected') ? ['read_file'] : []),
    ...(modes.has('retrieval_tool') ? ['read_document'] : [])
  ]
  const runTurn = readOnlyDeveloperTurn(adapter, dir, workspace, bridge, schema, { ...options, grantedCapabilities })
  const readTurn = (stdout: string) =>
    adapter === 'claude-code' ? readClaudeTurnOutput(stdout) : readCodexTurnOutput(stdout)
  try {
    let stdout = await runTurn(citationPrompt(testCase, initial.manifest), null)
    const lines = stdout.split('\n').filter(Boolean)
    const receipts = [...initial.receipts, ...fetchedReceipts(initial.manifest, firstWorld, original, testCase.sources)]
    if (mutates) {
      // The source changes between turns; the same session continues against the new revision.
      const sessionId = readTurn(stdout).sessionId
      if (sessionId === null) throw new Error(`${adapter} reported no session to resume for ${testCase.id}`)
      const secondWorld = worldFor(testCase, revised)
      switchable.use(secondWorld)
      stdout = await runTurn(MUTATION_TURN, sessionId)
      lines.push(...stdout.split('\n').filter(Boolean))
      receipts.push(...fetchedReceipts(initial.manifest, secondWorld, revised, testCase.sources))
    }
    const context = { knownFindingIds: [], requiredSources: required, permissibleDecisions: [] }
    const parsed = parseDeveloperTurnResult(readTurn(stdout).raw, context)
    const errors = parsed.ok ? semanticErrors(parsed.result, context) : parsed.errors
    return {
      adapter,
      taskId: testCase.id,
      trial,
      result: parsed.ok && errors.length === 0 ? parsed.result : null,
      refusal: errors.length === 0 ? null : `${adapter} returned no accepted DeveloperTurnResult: ${errors.join('; ')}`,
      manifest: initial.manifest,
      receipts,
      usage: usageOf(adapter, lines),
      wallMs: Date.now() - started
    }
  } finally {
    await host.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

export function formatReport(report: SourceCitationReport): string {
  const lines = [
    `${report.suite} — ${report.split}: ${report.taskCount} tasks × ${report.trialsPerTask} trials per adapter; floor ${report.floor}`
  ]
  for (const adapter of report.adapters) {
    const spend =
      adapter.cost.reportedSpendUsd === null ? 'not reported' : `$${adapter.cost.reportedSpendUsd.toFixed(4)}`
    lines.push(
      `${adapter.adapter}: source-requiring pass^${report.trialsPerTask} ${adapter.sourceRequiringRate.toFixed(3)}; balance ${adapter.balanceRate.toFixed(3)}; ${adapter.trials} trials`,
      `  cost: reported spend ${spend}; ${adapter.cost.inputTokens} input and ${adapter.cost.outputTokens} output tokens; ${adapter.cost.wallMs} ms`
    )
  }
  lines.push(`floor ${report.floorHolds ? 'holds' : 'does not hold'}`)
  return lines.join('\n')
}

function flag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`)
  return index < 0 ? undefined : args[index + 1]
}
function required(args: readonly string[], name: string): string {
  const value = flag(args, name)
  if (value === undefined) throw new Error(`--${name} is required`)
  return value
}

/**
 * One live trial saved in the tries file as it ends. A try that throws is saved
 * too and gives no observation, so the run goes on.
 */
async function savedTrial(
  testCase: SourceCitationCase,
  adapter: Adapter,
  trial: number,
  options: Parameters<typeof liveTrial>[3],
  tries: TriesRecorder,
  deps: SuiteDeps
): Promise<TrialObservation | null> {
  const startedAt = deps.now()
  const turns: AgentExit[] = []
  const save = (stop: TryStop | null, right: boolean) =>
    tries.save(
      { caseId: testCase.id, attempt: trial + 1, startedAt, stdouts: turns.map((turn) => turn.stdout) },
      stop,
      right
    )
  let row: TrialObservation
  try {
    row = await liveTrial(testCase, adapter, trial, { ...options, onExit: (exit) => turns.push(exit) })
  } catch (error) {
    const timedOut = error instanceof AnswerTurnTimedOut
    if (timedOut) turns.push(error.exit)
    save(agentStop(adapter, turns, timedOut, deps.now()) ?? { error: errorKind(error) }, false)
    return null
  }
  save(agentStop(adapter, turns, false, deps.now()), trialPasses(testCase, row))
  return row
}

export async function main(argv: readonly string[], deps: SuiteDeps = SUITE_DEPS): Promise<number> {
  if (argv[0] !== 'run')
    throw new Error(
      'usage: source-citation-suite.ts run --split <development|held-out> --adapter <claude-code|codex|both> --trials <n> [--tries-out <file>]'
    )
  const file = loadCaseFile(deps.read)
  const split = required(argv, 'split')
  if (split !== 'development' && split !== 'held-out') throw new Error('--split must be development or held-out')
  if (split === 'held-out' && argv.includes('--tries-out')) {
    process.stderr.write('--tries-out takes the development split only\n')
    return 2
  }
  const cases = split === 'development' ? file.cases : loadHeldOutCases(file, flag(argv, 'approve-held-out'))
  const adapterFlag = required(argv, 'adapter')
  const adapters = adapterFlag === 'both' ? ADAPTERS : [adapterFlag as Adapter]
  if (adapters.some((adapter) => !(ADAPTERS as readonly string[]).includes(adapter)))
    throw new Error('--adapter is invalid')
  const trials = Number(required(argv, 'trials'))
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials must be a positive integer')
  const options = {
    claudeModel: flag(argv, 'claude-model'),
    codexModel: flag(argv, 'codex-model'),
    timeoutSec: Number(flag(argv, 'timeout-sec') ?? '600')
  }
  let path: string | undefined
  let tries: TriesRecorder | undefined
  try {
    path = triesPath(argv)
    if (path !== undefined) tries = openTries(path, { suite: 'citation', split, adapters, ...options }, deps)
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`)
    return 2
  }
  const observations: TrialObservation[] = []
  for (const adapter of adapters) {
    for (const testCase of cases) {
      for (let trial = 0; trial < trials; trial++) {
        if (tries === undefined) observations.push(await liveTrial(testCase, adapter, trial, options))
        else {
          const row = await savedTrial(testCase, adapter, trial, options, tries, deps)
          if (row !== null) observations.push(row)
        }
      }
    }
  }
  if (tries !== undefined && tries.unfinished > 0) {
    process.stderr.write(`${tries.unfinished} tries did not finish, so no rate is read; see ${path}\n`)
    return 2
  }
  const report = reportSourceCitation(split, cases, observations, trials)
  process.stdout.write(`${formatReport(report)}\n`)
  return report.floorHolds ? 0 : 1
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
