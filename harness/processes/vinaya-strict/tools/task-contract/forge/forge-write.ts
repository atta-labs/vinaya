/**
 * Shared machinery for the validated forge-write commands (`pr create/edit`,
 * `task_issue_create/edit`). Two concerns live here:
 *
 *  1. **Same-bytes body plumbing** (`locateBody` / `resolveShippableArgs`) —
 *     adapted from `harness/processes/vinaya-strict/tools/pull-request/bin/open-pr.ts`'s own fix, NEVER
 *     imported (those bins `process.chdir(REPO_ROOT)` and shell out to this
 *     repo's `bin/*` gate scripts; dragging them into a distributable CLI
 *     drags this repo's layout in). A stream/heredoc body is empty on a
 *     SECOND read by the time `gh` opens the original path, so the body is
 *     buffered ONCE, validated, then materialized into a fresh temp file whose
 *     path replaces the `--body-file` slot — `gh` reads the same bytes this
 *     process validated.
 *
 *  2. **The config-defined brief-schema validation runner**
 *     (`validateForgeWrite`) — pure over its inputs, built on `@attalabs/process-vinaya`
 *     public exports, emitting the versioned `CheckError` contract instead of
 *     human text (the same move `src/checks/bin/check-brief-shape.ts` makes for
 *     the check runner). WHICH sections a body must carry comes from
 *     `vinaya.config.json`'s `briefSchema` key, never hardcoded here — this
 * repo's required-section set is just one config instance.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { identifyVendorFromModelShape, isAgentVendor, type AgentVendor } from '../agent-model'
import { classifyDocumentationSource, parseIssueDocumentation } from '@attalabs/harness/issue-documentation'
import { documentationSourceId } from '@harness/kernel/tools/fetch-documentation'
import { normalizeSourceIdentity } from '@harness/workflow/loops/dev-review/driver/turn-result'
import { readGeneratedArtifactSources } from '../generated-artifacts'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import {
  isForgeReadOversize,
  readIssueBody,
  readIssueComments,
  type ForgeRunner,
  ghRunner
} from '@harness/kernel/adapters/code-host/github/forge-read'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { repositoryTracker } from './task-tracker'
import { ghApiGetAllPages } from '@harness/kernel/adapters/code-host/github/gh'
import { resolveAliasedPath } from '@harness/kernel/imports/alias-table.js'
import { checkQuotedCommandsExist } from '../named-commands'
import { checkConditionWordsNeedPremise, checkProsePathsExist } from '../prose-facts'
import {
  boundaryPinnedFiles,
  checkBlastRadiusScope,
  checkBoundaryClaimsNeedPremise,
  checkDocsWithinSurface,
  checkEdgeIdsWholeNumbers,
  checkEdgeSpansOpenTheField,
  checkEdgesInBackticks,
  checkFileCollisions,
  checkIssueBriefSections,
  checkIssueObjectives,
  checkIssuePremises,
  checkIssueRationale,
  checkIntroducedCommandsCovered,
  checkIntroducedConfigKeysCovered,
  checkSchemaAndConfigSplit,
  type CommandReferenceFacts,
  type ConfigReferenceFacts,
  checkNoBriefContent,
  checkNoForeignTaskOwnership,
  checkProseAllowsBeyondSurfaceEdit,
  checkCrossTaskValuesPinned,
  checkObjectivesRespectBoundary,
  checkPartsCiteDefinedObjectives,
  checkPartsCoverageAndSequence,
  checkPinnedFileChecksDecided,
  checkPinnedFileImportersCovered,
  type PinnedFileChecks,
  checkDataSources,
  checkNewTestFilesCoverShards,
  checkGeneratedArtifactsCovered,
  checkNewLoopFilesCoverInvariantMap,
  checkDocumentationReadable,
  checkDocumentationPathsExist,
  type IssueSectionResult,
  isNonPublicHost,
  type DocumentationProbe,
  type PinnedFileImporters,
  surfaceForcedSet,
  type SurfaceForcedSet,
  checkPremiseDependencyDeclared,
  checkProjectsRegistered,
  checkRationaleNamesDocs,
  checkRationaleSurfaceCoverage,
  checkDocAckNeedsExternalPointer,
  checkSurfaceExcludesBoundDoc,
  checkSurfaceGlobsResolve,
  checkTestPlanDeveloperRunnable,
  frozenSectionsChanged,
  isTaskIssueBodyShaped,
  isTaskIssueLabelSet,
  isVibeSingleIssue,
  objectivesEditCommentRefusal,
  parseIssueSurface,
  type ProjectPath,
  type TaskFileFacts,
  TEST_FILE_ARG_RE
} from '../issue-validation'
import { checkIssueSummary, checkKnownIssueSections } from '../issue-sections'
import { checkTestPlanProof } from '../test-plan-proof'
import {
  checkAutonomyClause,
  checkClosesNPresence as checkBriefClosesN,
  checkBriefSections,
  checkDocUpdateList,
  checkForField,
  checkForgeTitle,
  checkPremiseCoverage,
  checkPrincipalPlaceholder,
  checkProjectField,
  checkStopConditions,
  checkSurfaceMap,
  checkTestPlan,
  checkTestPlanExclusivity,
  checkTierField,
  checkWorktreeStep0,
  type FrozenBriefCandidate,
  headerRegion,
  isBriefShaped,
  isTaskBranch,
  readRepairsLine,
  resolveNewestFrozenBrief
} from '../brief-validation'
import type { GateCutovers } from '../gate-cutovers'
import { checkMilestoneShape } from '../milestone-validation'
import {
  DEFERRED_FINDINGS_MARKER,
  DOCUMENTATION_EDIT_MARKER,
  OBJECTIVES_VERSION_MARKER,
  PRINCIPAL_RULING_MARKER,
  markerSpellings
} from '../../legacy-markers'
import { principalRulingMarker, type RulingKind } from '../ruling-ordinal'
import { DEFERRAL_REASON_TEXT, type DeferralReason } from '../review-policy'
import {
  deriveBuiltinCrossCuttingDefaults,
  deriveWorkspacePackageDomains,
  parsePnpmWorkspaceYaml
} from '../blast-radius-domains'
import { extractBoundaryFilePaths, parseRationaleFields } from '../brief-render'
import { findTrancheSlug, trancheLabel } from './labels'
import { labelExists } from '@harness/kernel/gates/ring2-audits/ensure-label'
import { TITLE_PATTERN } from './list-tasks'
import { isPrincipal } from '../waiver-label'
import { parseRegistry } from '../parse-registry'
import { readTierFromPrBody } from '../pr-tier'
import { CHANGESET_RELEASE_BRANCH, isChangesetsReleasePr } from '../../review-gate'
import { classifyProseFile, DEFAULT_SPEC_PATHS, normalizeSpecPath } from '../../reader-resolvable-prose'
import type { DispatchBlockerClass } from '../../dispatch-gate'
import { DOC_OWNERS_PATH } from '../../doc-owners'
import { globToRegex } from '@harness/kernel/gates/glob-to-regex'
import {
  assembleAndRenderBrief,
  assembleAndRenderBriefForIssue,
  type AssembleAndRenderBriefResult,
  buildWorkspaceConsumersOf,
  canRenderBriefFromHere,
  DRAFT_ISSUE_SENTINEL,
  expandGlob,
  listTrackedFiles,
  repeatUnansweredSync,
  resolveBoundaryPaths,
  resolveTrancheTaskId,
  type TrancheForgeReads
} from '../brief-assembly'
import {
  findMilestoneAttachTargetForSlug,
  hasExplicitMilestoneFlag,
  resolveMilestoneAttachTarget,
  tranchesAttachedToMilestone
} from './fetch-milestone'
import {
  AmbiguousBareEdgeError,
  classifyEdge,
  parseRationaleDeps,
  requireTrancheQualifiedEdges
} from './parse-rationale-deps'
import { COMMANDS } from '@harness/workflow/integration/commands.js'
import { CONFIG_REFERENCE } from '@harness/workflow/integration/config-reference.js'
import { CORE_CHECK_RING, coreCheckRegistry } from '@harness/workflow/checks/registry'
import { resolveChecks } from '@harness/kernel/gates/checks/resolver'
import { defaultParallelism, runChecks } from '@harness/kernel/gates/checks/runner'
import {
  CHECK_SCHEMA_VERSION,
  type CheckError,
  type CheckSpec,
  emitCheckError
} from '@harness/kernel/gates/checks/contract'
import {
  type BriefBuiltin,
  type BriefSection,
  VinayaConfigSchema,
  loadConfig,
  loadConfigChecked,
  loadTrustAnchorConfig,
  PrincipalsUnresolvedError,
  resolveCollisionThreshold,
  resolveGateCutovers,
  resolveReleaseActor,
  resolveTrustedPrincipals
} from '@harness/workflow/integration/config/compose'
import { printJson } from '@harness/kernel/effects/envelope'
import { writeForgeRefused, writeForgeValidated, writeForgeWritten } from '@harness/kernel/log/outside-log.js'
import type { EffectIdentity, EffectReconcileResult } from '@harness/kernel/effects/effects.js'
import { sha256Hex } from '@harness/kernel/effects/effects.js'

// ---------------------------------------------------------------------------
// Arg errors — a malformed `--body-file` is a refusal in the CheckError shape,
// same as a failed brief-schema gate, so agents get one uniform contract.
// ---------------------------------------------------------------------------

/** A structural problem with the invocation itself (missing body path, etc.). */
export class ForgeArgError extends Error {}

// ---------------------------------------------------------------------------
// Same-bytes body plumbing (adapted from open-pr.ts / open-issue.ts).
// ---------------------------------------------------------------------------

/** Where a validated body's bytes came from — a file/stream path, or an inline arg value. */
export type BodySource = { kind: 'file'; argIndex: number; inlineForm: boolean } | { kind: 'inline' }

export type BodyResult = {
  body: string
  source: BodySource
}

/**
 * Reads the body exactly once and records where it came from. `argIndex` +
 * `inlineForm` let `resolveShippableArgs` find and replace the same slot later
 * — the read here and the value shipped to `gh` must be the same buffered
 * string, not two independent reads of the same path (empty for a stream on
 * the second read). Returns null when no body flag is present.
 */
/**
 * A run delivers one source per Documentation line, under the id
 * `prepareSources` gives it, and accepts a completed result only when each
 * cited source equals a delivered id after `normalizeSourceIdentity`. A line
 * whose source text, so normalized, differs from the normalized id the run
 * would deliver for it (two paths, a path and a symbol) can never be cited,
 * so it is refused here with the run's own functions. Passes the `None`
 * sentinel, a section that does not parse, and a source no run can locate
 * (reported elsewhere).
 */
export function checkDocumentationSourcesDeliverable(body: string): IssueSectionResult {
  const documentation = parseIssueDocumentation(body)
  if (!documentation.ok || documentation.value.kind === 'none') return { status: 'pass', errors: [] }
  const errors: string[] = []
  for (const { source } of documentation.value.sources) {
    const locator = classifyDocumentationSource(source)
    if (locator.kind === 'unresolvable') continue
    const deliveredId = locator.kind === 'repository' ? locator.path : documentationSourceId(source)
    if (normalizeSourceIdentity(source) !== normalizeSourceIdentity(deliveredId)) {
      errors.push(
        `issue-validation Documentation/one-source: "${source}" is not one source — a run delivers \`${deliveredId}\` for it, and the Developer must cite the source text exactly, so the two can never match. Give each source its own line, and put a symbol name after the dash.`
      )
    }
  }
  return { status: errors.length > 0 ? 'fail' : 'pass', errors }
}

export function locateBody(args: string[]): BodyResult | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (a === '--body-file' || a === '-F') {
      const p = args[i + 1]
      if (!p) throw new ForgeArgError('`--body-file` was given with no path.')
      return { body: readFileSync(p, 'utf8'), source: { kind: 'file', argIndex: i + 1, inlineForm: false } }
    }
    if (a.startsWith('--body-file=')) {
      const p = a.slice('--body-file='.length)
      if (!p) throw new ForgeArgError('`--body-file=` was given with no path.')
      return { body: readFileSync(p, 'utf8'), source: { kind: 'file', argIndex: i, inlineForm: true } }
    }
    if (a === '--body' || a === '-b') {
      const v = args[i + 1]
      if (v === undefined) throw new ForgeArgError('`--body` was given with no value.')
      return { body: v, source: { kind: 'inline' } }
    }
    if (a.startsWith('--body=')) return { body: a.slice('--body='.length), source: { kind: 'inline' } }
  }
  return null
}

/**
 * Materializes an already-buffered body into a fresh temp file and rewrites
 * the `--body-file`/`-F` slot to point at it, so `gh`'s own read sees the SAME
 * bytes this process validated — never a second read of the original path.
 * Inline `--body`/`-b` args are untouched: no file, no second read, no risk.
 */
export function resolveShippableArgs(
  args: string[],
  bodyResult: BodyResult | null
): { finalArgs: string[]; cleanup: () => void } {
  if (bodyResult?.source.kind !== 'file') {
    return { finalArgs: args, cleanup: () => {} }
  }
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-forge-body-'))
  const tempPath = join(dir, 'body.md')
  writeFileSync(tempPath, bodyResult.body, 'utf8')
  const finalArgs = [...args]
  const { argIndex, inlineForm } = bodyResult.source
  finalArgs[argIndex] = inlineForm ? `--body-file=${tempPath}` : tempPath
  return { finalArgs, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** Extracts `--title`/`-t` from the passthrough args, if present. */
export function extractTitle(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (a === '--title' || a === '-t') return args[i + 1] ?? null
    if (a.startsWith('--title=')) return a.slice('--title='.length)
  }
  return null
}

/** Collects every `--label`/`-l`/`--add-label` value (comma-split), like open-issue.ts. */
export function extractLabels(args: string[]): string[] {
  const labels: string[] = []
  const push = (v: string | undefined) => {
    if (v) for (const s of v.split(',').map((x) => x.trim())) if (s) labels.push(s)
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (a === '--label' || a === '-l' || a === '--add-label') push(args[i + 1])
    else if (a.startsWith('--label=')) push(a.slice('--label='.length))
    else if (a.startsWith('--add-label=')) push(a.slice('--add-label='.length))
  }
  return labels
}

// ---------------------------------------------------------------------------
// Refusal — the CheckError contract, one JSON line per finding on stderr.
// ---------------------------------------------------------------------------

/** Builds a well-formed `CheckError` with the current schema version. `severity` defaults to `'error'` — the one shape every existing call site already produced; a caller naming an informational finding (O2, `harness/processes/vinaya-strict/tools/dispatch-gate.ts`'s `depends-on-not-merged`/`conflicts-with` classes, folded by `validateRenderedBriefForIssue`) passes `'warning'` explicitly. */
export function makeCheckError(
  check: string,
  message: string,
  agentRecoveryPrompt: string,
  severity: CheckError['severity'] = 'error'
): CheckError {
  return {
    schema: CHECK_SCHEMA_VERSION,
    check,
    severity,
    message,
    agent_recovery_prompt: agentRecoveryPrompt
  }
}

/** Thrown by `refuse()` inside a `captureRefusal` scope, carrying the findings the exit would have printed. */
export class RefusalCaptured extends Error {
  constructor(readonly errors: CheckError[]) {
    super(errors.map((e) => e.message).join('\n'))
    this.name = 'RefusalCaptured'
  }
}

const refusalScope = new AsyncLocalStorage<true>()

/**
 * Runs `fn` with `refuse()` turned into a returned finding list: a refusal
 * anywhere beneath it, however deep, yields `{ ok: false, errors }` instead of
 * ending the process. Outside a scope `refuse()` is unchanged.
 */
export async function captureRefusal<T>(
  fn: () => T | Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; errors: CheckError[] }> {
  try {
    return { ok: true, value: await refusalScope.run(true, fn) }
  } catch (err) {
    if (err instanceof RefusalCaptured) return { ok: false, errors: err.errors }
    throw err
  }
}

/** Synchronous `captureRefusal`, for a helper that never awaits. */
export function captureRefusalSync<T>(fn: () => T): { ok: true; value: T } | { ok: false; errors: CheckError[] } {
  try {
    return { ok: true, value: refusalScope.run(true, fn) }
  } catch (err) {
    if (err instanceof RefusalCaptured) return { ok: false, errors: err.errors }
    throw err
  }
}

/**
 * The write the gate is working on, as the Log names it: the action and its target, set when a write is checked and
 * read by the refusal or the write that follows. Only the action, its target and the refusal reason are ever
 * recorded — never the body of a write.
 */
type WriteInView = { action: string; target: string }
let writeInView: WriteInView | null = null
const UNKNOWN_WRITE_TARGET = 'unknown'

/** Runs one Log write for the gate; a Log that cannot be written never changes what the gate decides. */
function recordForge(write: () => void): void {
  try {
    write()
  } catch {
    // Observation only: the Log never controls a forge write.
  }
}

/** Records a refusal as `log.forge.refused`: the write in view (or the gate's own action) and why, as the names of the checks that refused. */
function recordForgeRefusal(errors: CheckError[]): void {
  const view = writeInView
  writeInView = null
  const why = [...new Set(errors.map((e) => e.check))].join(',') || 'refused'
  recordForge(() =>
    writeForgeRefused({
      action: view?.action ?? 'forge-write',
      target: view?.target ?? UNKNOWN_WRITE_TARGET,
      why
    })
  )
}

/** The action a gh write is recorded under: its command and subcommand, such as `issue edit`. */
export function ghWriteAction(ghCmd: string[]): string {
  return ghCmd.slice(0, 2).join(' ')
}

/**
 * Records a forge write that was made, as `log.forge.written`. The action and target the gate named when it checked
 * the write win; a write that was never checked here (a caller that went straight to the forge) names its own.
 */
export function recordForgeWritten(own: { action: string; target: string }): void {
  const view = writeInView
  writeInView = null
  recordForge(() =>
    writeForgeWritten({
      action: view?.action ?? own.action,
      target: view !== null && view.target !== UNKNOWN_WRITE_TARGET ? view.target : own.target
    })
  )
}

/** Emits every finding as a JSON line on stderr, then exits 1. Nothing reached the forge. Inside a `captureRefusal` scope it throws the findings instead. Either way the refusal is recorded as `log.forge.refused`. */
export function refuse(errors: CheckError[]): never {
  recordForgeRefusal(errors)
  if (refusalScope.getStore()) throw new RefusalCaptured(errors)
  for (const e of errors) emitCheckError(e)
  process.exit(1)
}

/**
 * The Principal list from the default branch (`resolveTrustedPrincipals`), or
 * a refusal: a gate or command that decides who counts as a Principal and
 * cannot resolve the list refuses with one `CheckError` under `check`, whose
 * message is the resolver's own — naming the fix, or why the read failed —
 * rather than deciding against a list the repository never configured.
 */
export function resolvePrincipalsOrRefuse(check: string, retryCommand: string): string[] {
  try {
    return resolveTrustedPrincipals()
  } catch (err) {
    if (!(err instanceof PrincipalsUnresolvedError)) throw err
    refuse([
      makeCheckError(
        check,
        err.message,
        err.kind === 'not-configured'
          ? `Commit \`"principals": [...]\` to vinaya.config.json on the default branch, then re-run \`${retryCommand}\`.`
          : `Make the default branch's vinaya.config.json readable through \`gh\` (\`gh auth status\`), then re-run \`${retryCommand}\`.`
      )
    ])
  }
}

// ---------------------------------------------------------------------------
// Tranche label — the real creation path the `vinaya/tranche:<slug>` prefix
// family lacked: its suffix is open-ended by design, so
// no fixed install-time list can seed it, and until now nothing created it
// either — cutting a tranche's first task Issue failed outright at `gh` with
// `not found`, worked around by hand-running `gh label create`. This is the
// point that mints it: `issueCreateCommand`/`issueEditCommand` are the
// shipped `task_issue_create`/`edit` — the only commands that attach a
// `vinaya/tranche:*` label to a forge object. No `-R` flag: `gh` resolves
// the current repo from cwd, the adopter's own repo the CLI runs in.
// Existing labels are never modified, matching every create-if-absent label
// path in this repo.
// ---------------------------------------------------------------------------
const TRANCHE_LABEL_COLOR = '1D76DB'

/** Returning form of `ensureTrancheLabelExists`: the refusal findings, or `[]` when the label exists or was created. */
export function ensureTrancheLabelExistsOutcome(slug: string): CheckError[] {
  const name = trancheLabel(slug)
  let exists: boolean
  try {
    exists = labelExists('{owner}/{repo}', name, (args) =>
      execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    )
  } catch (err) {
    return [
      makeCheckError(
        'forge-fetch',
        `Could not read label '${name}' (\`gh api\`): ${(err as Error).message}`,
        'Check `gh auth status` and network, then retry.'
      )
    ]
  }
  if (exists) return []
  try {
    execFileSync('gh', ['label', 'create', name, '--color', TRANCHE_LABEL_COLOR, '--description', `Tranche: ${slug}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (err) {
    return [
      makeCheckError(
        'forge-fetch',
        `Could not create tranche label '${name}' (\`gh label create\`): ${(err as Error).message}`,
        'Check `gh auth status`/repo write access, then retry.'
      )
    ]
  }
  return []
}

export function ensureTrancheLabelExists(slug: string): void {
  const errors = ensureTrancheLabelExistsOutcome(slug)
  if (errors.length > 0) refuse(errors)
}

/**
 * `task_issue_create`'s Milestone auto-attach: appends `--milestone <title>` to a
 * task Issue's argv when the tranche it declares has a matching OPEN
 * Milestone and the caller didn't already pass one. Never a hard refusal —
 * `findMilestoneAttachTargetForSlug` throwing (network/auth) or resolving
 * nothing degrades to "create without --milestone", identically to
 * `ensureTrancheLabelExists`'s label-write half being best-effort here: a
 * cosmetic GitHub-view attachment is never worth blocking the write for.
 * `labels` is the full label set already computed by the caller — not
 * re-derived — the same union of argv `--label`s and the ensured tranche
 * label `issueCreateCommand` already has in hand.
 */
export function resolveMilestoneAttachOutcome(
  ghArgs: string[],
  labels: string[]
): { args: string[]; notice: string | null } {
  if (!isTaskIssueLabelSet(labels)) return { args: ghArgs, notice: null }
  if (hasExplicitMilestoneFlag(ghArgs)) return { args: ghArgs, notice: null }
  const slug = findTrancheSlug(labels)
  if (!slug) return { args: ghArgs, notice: null }

  let target: ReturnType<typeof findMilestoneAttachTargetForSlug>
  try {
    target = findMilestoneAttachTargetForSlug('{owner}', '{repo}', slug)
  } catch {
    return {
      args: ghArgs,
      notice: `vinaya: milestone lookup for '${slug}' failed (\`gh api\`) — creating without --milestone.\n`
    }
  }
  return { args: target ? [...ghArgs, '--milestone', target.title] : ghArgs, notice: null }
}

export function resolveMilestoneAttachArgs(ghArgs: string[], labels: string[]): string[] {
  const { args, notice } = resolveMilestoneAttachOutcome(ghArgs, labels)
  if (notice) process.stderr.write(notice)
  return args
}

/**
 * Resolves the config-defined required-section set for a command. Uses the
 * LOUD loader (`loadConfigChecked`): a malformed `vinaya.config.json` is a hard
 * refusal, never a silent `null` that would skip validation and let a broken
 * config print green over an unvalidated forge write. No config / no
 * `briefSchema` for this kind → an empty set (adopter-generic pass-through).
 *
 * `rings.ring1_forgeWriteInterception` means what it says: `true` (the
 * default — an absent key resolves the same way) RUNS forge-write
 * interception, so brief-schema validation runs exactly as it always has.
 * `false` is the opt-OUT — the only value that changes behavior — and skips
 * brief-schema validation entirely by resolving to an empty section set.
 * (Prior to issue-545/O2 this boolean's sense was inverted; `vinaya upgrade`
 * migrates a config still holding the old values.)
 */
export function resolveSections(kind: 'pr' | 'issue' | 'milestone', retryCommand: string): BriefSection[] {
  const result = loadConfigChecked()
  if (!result.ok) {
    refuse([
      makeCheckError(
        'config',
        `${result.path}: invalid vinaya.config.json — ${result.error}`,
        `Fix the invalid key/value named above in ${result.path}, then re-run \`${retryCommand}\`.`
      )
    ])
  }
  if (result.config?.rings?.ring1_forgeWriteInterception === false) return []
  return result.config?.briefSchema?.[kind]?.sections ?? []
}

// ---------------------------------------------------------------------------
// The config-defined brief-schema validation runner.
// ---------------------------------------------------------------------------

export type ForgeValidationInput = {
  body: string
  /** The `--title` value, or null. When present it is grammar-checked (`checkForgeTitle`). */
  title: string | null
  /** The config-defined required-section set for this command (pr/issue). */
  sections: BriefSection[]
  /** The write's changed-file list — drives `premiseCoverage`. Empty for issues. */
  changedFiles: string[]
  /** The exact command the agent should re-run after fixing (named in every recovery prompt). */
  retryCommand: string
  /**
   * The branch this write lands on, when it can be resolved — the current
   * checkout for `pr create`, the PR's `headRefName` for `pr edit`.
   *
   * Present so this authoring-time gate applies the same branch grammar the
   * CI-time gate applies (`checks/bin/check-brief-shape.ts`). Without it a
   * standalone `fix/*` PR is refused here for a `Closes #N` its branch cannot
   * carry, while CI passes the identical body — the divergence
   * `harness/processes/vinaya-strict/doctrine/enforcement.md` rules out: "one codebase, two enforcement
   * points, so the local gates and CI can never disagree".
   *
   * Omitted, empty, or the literal `HEAD` (git's detached-HEAD sentinel) all
   * mean "branch not resolvable", and the validation stays fail-closed: every
   * configured section is enforced. Issue writes never set it (an Issue has
   * no branch).
   *
   * Note this is deliberately STRICTER than the CI-time check on that one
   * axis: `check-brief-shape.ts` reads `BRANCH` from the environment and
   * drops `closesN` when it is unset, whereas an unresolvable branch here
   * enforces everything. Erring toward enforcement is the safe direction for
   * a prevention-layer gate, and it is what this change's own safety
   * argument rests on.
   */
  branch?: string
  /**
   * The target Issue's number, for the `objectives` builtin's
   * `OBJECTIVES_SINCE_ISSUE` cutover — `null` for `task_issue_create` (no number
   * exists until the write completes) and unused by a `pr` write (the
   * builtin never appears in a `pr` section list). `checkIssueObjectives`
   * treats `null` as NOT exempted (fail-closed), the same posture
   * `partitionBriefErrorsByRollout` takes for an unparseable PR number.
   */
  issueNumber?: number | null
  /**
   * The resolved gate cutovers for the `objectives`/`briefSections` builtins.
   * Injectable (tests); when omitted, `validateForgeWrite` resolves it from the
   * working-tree config (`resolveGateCutovers(loadConfig())`), so an absent
   * `gateCutovers` key means no cutover — the Issue gate applies from Issue 1
   * (O1) — and this repo's own key restates its historical cutovers (O2).
   */
  gateCutovers?: GateCutovers
  /**
   * The Issue is a single fix — its labels carry no `vinaya/tranche:<slug>` —
   * so the `issueRationale` builtin grades the single-fix form, which omits
   * Sizing, Project(s) + blast radius and Dependency rationale. Omitted means
   * the full eight-field form; a `pr` or Milestone write never sets it.
   */
  singleFix?: boolean
  /**
   * The Issue is a light vibe record (`isVibeSingleIssue`): the `issueRationale`
   * builtin requires only its Boundary, and the `briefSections` builtin only its
   * Surface and at most three objectives. Chosen once, by the Issue write gate's
   * entry, from the label set alone.
   */
  light?: boolean
}

const CHECK_BRIEF_SCHEMA = 'brief-schema'
const CHECK_FORGE_TITLE = 'forge-title'

/**
 * O2 — every recovery prompt this file emits quotes the specific finding it
 * refuses (the underlying check's own message already names the offending
 * line/field, e.g. `checkForgeTitle`'s `"<bad title>" matches neither…`),
 * THEN states the edit that clears it. A prompt built only from a per-check
 * static template restates the rule; prefixing the quoted message makes every
 * prompt name its own fix rather than its rule, per-instance, not per-check-kind.
 */
function nameTheFix(message: string, fixInstruction: string): string {
  return `Refused for: \`${message}\` — ${fixInstruction}`
}

/**
 * Maps each built-in section name to the process validator that backs
 * it. The `Record<BriefBuiltin, …>` type makes this exhaustive — adding a name
 * to `BRIEF_BUILTINS` without wiring it here is a compile error.
 */
function runBuiltin(name: BriefBuiltin, input: ForgeValidationInput, cutovers: GateCutovers): string[] {
  const { body, changedFiles } = input
  const table: Record<BriefBuiltin, () => { errors: string[] }> = {
    tier: () => checkTierField(body, readTierFromPrBody),
    testPlan: () => checkTestPlan(body),
    testPlanExclusivity: () => checkTestPlanExclusivity(body),
    principalPlaceholder: () => checkPrincipalPlaceholder(body),
    surfaceMap: () => checkSurfaceMap(body),
    docUpdateList: () => checkDocUpdateList(body),
    worktreeStep0: () => checkWorktreeStep0(body),
    stopConditions: () => checkStopConditions(body),
    autonomyClause: () => checkAutonomyClause(body),
    project: () => checkProjectField(body),
    for: () => checkForField(body),
    closesN: () => checkBriefClosesN(body),
    premiseCoverage: () => checkPremiseCoverage(body, changedFiles),
    issueRationale: () =>
      checkIssueRationale(body, { singleFix: input.singleFix === true, light: input.light === true }),
    objectives: () => checkIssueObjectives(body, input.issueNumber ?? null, cutovers.objectivesSinceIssue),
    briefSections: () =>
      checkIssueBriefSections(
        body,
        input.issueNumber ?? null,
        cutovers.briefSectionsSinceIssue,
        cutovers.documentationSinceIssue,
        { light: input.light === true }
      ),
    milestoneShape: () => {
      const result = checkMilestoneShape(body)
      return { errors: result.status === 'fail' ? result.errors : [] }
    }
  }
  return table[name]().errors
}

/** The corrective instruction per built-in — the command to run, never a restatement of the diagnosis. */
const BUILTIN_RECOVERY: Record<BriefBuiltin, string> = {
  tier: 'Add a `Tier: 0`, `Tier: 1`, or `Tier: 3` field to the body header block (before the first `##` heading), then re-run `{cmd}`.',
  testPlan:
    'Add a Test Plan section with at least one `**[agent]**` or `**[principal]**` checklist item (or the `Test Plan: unit-tests-only` sentinel), then re-run `{cmd}`.',
  testPlanExclusivity:
    'Remove either the `Test Plan: unit-tests-only` sentinel or the tagged `- [ ]` checklist items — declare one form, not both — then re-run `{cmd}`.',
  principalPlaceholder:
    'Delete the `**[principal]**` "None" placeholder checklist item entirely (an untickable box blocks the merge gate forever), then re-run `{cmd}`.',
  surfaceMap: 'Add a `## Technical surface map` section listing the files this change touches, then re-run `{cmd}`.',
  docUpdateList: 'Add a `## Documentation-update list` section, then re-run `{cmd}`.',
  worktreeStep0:
    'Add the Step 0 worktree command to the body — `git worktree add …` or `cd .worktrees/… && …` — then re-run `{cmd}`.',
  stopConditions: 'Add a `## Stop conditions` section, then re-run `{cmd}`.',
  autonomyClause:
    'Add the standing autonomy clause ("Do not stop to ask clarifying questions…") to the body, then re-run `{cmd}`.',
  project:
    'Add a `Project: <name>` field to the body header block (before the first `##` heading), then re-run `{cmd}`.',
  for: 'Add a `For: <model + environment>` field to the body header block (before the first `##` heading), then re-run `{cmd}`.',
  closesN: 'Add a `Closes #<N>` reference naming the task Issue to the body, then re-run `{cmd}`.',
  premiseCoverage: 'Add a `Premise:` assertion whose path matches a file this change touches, then re-run `{cmd}`.',
  issueRationale:
    'Add the missing Planner-rationale field named above (a tranche task Issue carries all eight fields; a single-fix Issue all but Sizing, Project(s) + blast radius and Dependency rationale), then re-run `{cmd}`.',
  objectives:
    'Add a `## Objectives` section of numbered `O<n>. <sentence>` lines (one observable outcome each), then re-run `{cmd}`.',
  briefSections:
    'Add the missing `## Surface`/`## Parts`/`## Test plan`/`## Stop conditions`/`## Documentation` section(s) named above, well-formed per their own grammar (`## Documentation` accepts an explicit `None` line when no normative source governs this task; otherwise at least one source must cite a real `## Objectives` id via a trailing `(O<n>)`), then re-run `{cmd}`.',
  milestoneShape:
    'Fix the Milestone description as named above — a goal, an optional well-formed `Release:` field, and an optional parseable `### Tranche intents` section — then re-run `{cmd}`.'
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The declarative (non-built-in) section forms an adopter authors for their own required sections. */
type CustomSection =
  | Extract<BriefSection, { heading: string }>
  | Extract<BriefSection, { field: string }>
  | Extract<BriefSection, { phrase: string }>

/** Evaluates a declarative custom-section matcher against the body. Returns a diagnosis or null (pass). */
function runCustomSection(section: CustomSection, body: string): string | null {
  if ('heading' in section) {
    const re = new RegExp(`^#{1,6}\\s+.*${escapeRegExp(section.heading)}`, 'im')
    if (re.test(body)) return null
    const name = section.name ?? section.heading
    return `brief-schema ${name}: no "${section.heading}" heading found in the body.`
  }
  if ('field' in section) {
    const re = new RegExp(`^(?:\\*\\*)?\\s*${escapeRegExp(section.field)}\\s*(?:\\*\\*)?\\s*:`, 'im')
    if (re.test(body)) return null
    const name = section.name ?? section.field
    return `brief-schema ${name}: no "${section.field}:" field found in the body.`
  }
  // phrase
  if (body.toLowerCase().includes(section.phrase.toLowerCase())) return null
  const name = section.name ?? section.phrase
  return `brief-schema ${name}: required phrase "${section.phrase}" not found in the body.`
}

/** Recovery instruction for a custom-section failure — names how to satisfy it and the command to re-run. */
function customRecovery(section: CustomSection, retryCommand: string): string {
  const cmd = `\`${retryCommand}\``
  if ('heading' in section) {
    return `Add a \`## ${section.heading}\` heading (with its section) to the body, then re-run ${cmd}.`
  }
  if ('field' in section) {
    return `Add a \`${section.field}: <value>\` field to the body, then re-run ${cmd}.`
  }
  return `Add the required phrase "${section.phrase}" to the body, then re-run ${cmd}.`
}

/**
 * Runs the full config-defined brief-schema validation over a body (+ optional
 * title). Pure: no `fs`, no `gh`, no `process`. Returns every finding as a
 * `CheckError`; an empty array means the write may proceed.
 */
export function validateForgeWrite(input: ForgeValidationInput): CheckError[] {
  // A write left in view by an earlier check never carries into this one.
  writeInView = null
  const errors = checkForgeWrite(input)
  // The write now in view: its command and its branch when it has one (a pull request); a title is free text and is never recorded. The body
  // is never named. A write that passes is recorded as validated; one that does not is recorded when it is refused.
  writeInView = { action: input.retryCommand, target: input.branch || UNKNOWN_WRITE_TARGET }
  if (errors.length === 0) {
    const view = writeInView
    recordForge(() => writeForgeValidated(view))
  }
  return errors
}

function checkForgeWrite(input: ForgeValidationInput): CheckError[] {
  const errors: CheckError[] = []
  // Resolved once per write from the working-tree config (an absent
  // `gateCutovers` key → no cutover → the `objectives`/`briefSections`
  // builtins apply from Issue 1, O1); injectable for tests via `input`.
  const cutovers = input.gateCutovers ?? resolveGateCutovers(loadConfig())

  if (input.title !== null) {
    const t = checkForgeTitle(input.title)
    if (t.status === 'fail') {
      for (const message of t.errors) {
        errors.push(
          makeCheckError(
            CHECK_FORGE_TITLE,
            message,
            nameTheFix(
              message,
              `Rewrite \`--title\` (currently \`${input.title}\`) to match the forge-title grammar (\`Type: description\` / \`Type(scope): description\`, or \`[tranche] id — description\`), then re-run \`${input.retryCommand}\`.`
            )
          )
        )
      }
    }
  }

  // The branch grammar. It matches `checks/bin/check-brief-shape.ts`'s on
  // every branch that check can see; the one deliberate difference is the
  // unresolvable case, where this side is STRICTER (see below). The title
  // check above stays outside the grammar, since title grammar binds on every
  // branch. An unresolvable branch keeps the pre-change fail-closed
  // behaviour: `branchKnown` false enforces every configured section.
  //
  // `HEAD` counts as unresolvable, not as a branch named "HEAD". Git prints
  // that literal for a detached HEAD (`rev-parse --abbrev-ref`), and reading
  // it as an ordinary non-task branch is a fail-OPEN: it would take the
  // relaxed path and, for a non-brief-shaped body, skip every section. Call
  // sites resolve via `symbolic-ref` so the sentinel should never arrive
  // here, but the guard is kept because the cost of a future call site
  // reintroducing it is a silently disabled gate. Lossless: git refuses to
  // create a branch named `HEAD`, so no real branch is swallowed.
  const rawBranch = input.branch ?? ''
  const branch = rawBranch === 'HEAD' ? '' : rawBranch
  const branchKnown = branch !== ''
  const taskBranch = isTaskBranch(branch)

  // A non-task branch whose body isn't brief-shaped has no brief to grade — an
  // ordinary one-line dependency-bump PR must not be forced to grow one.
  if (branchKnown && !taskBranch && !isBriefShaped(input.body)) {
    return errors
  }

  for (const section of input.sections) {
    // `Closes #N` names the task Issue a task branch closes; a standalone
    // `fix/*` PR has none, so requiring it there is unsatisfiable by
    // construction. Mirrors `requireClosesN: isTaskBranch(branch)`.
    if (branchKnown && !taskBranch && 'builtin' in section && section.builtin === 'closesN') {
      continue
    }
    if ('builtin' in section) {
      const instruction = BUILTIN_RECOVERY[section.builtin].replace('{cmd}', input.retryCommand)
      for (const message of runBuiltin(section.builtin, input, cutovers)) {
        errors.push(makeCheckError(CHECK_BRIEF_SCHEMA, message, nameTheFix(message, instruction)))
      }
    } else {
      const message = runCustomSection(section, input.body)
      if (message !== null) {
        errors.push(
          makeCheckError(CHECK_BRIEF_SCHEMA, message, nameTheFix(message, customRecovery(section, input.retryCommand)))
        )
      }
    }
  }

  return errors
}

// ---------------------------------------------------------------------------
// O1/O2 — the ONE registry-runner call every forge-write path
// shares. `resolvedRegistry()` merges the core registry with whatever an
// adopter's own `vinaya.config.json` adds (`resolveChecks`, the same merge
// `commands/check.ts`/`commands/doctor.ts` already apply) — a config-
// registered check declaring `validates: 'body'`/`'issue'` is enforced here
// exactly like a core one, same discipline as every other `CheckSpec` field.
// ---------------------------------------------------------------------------

function resolvedRegistry(): CheckSpec[] {
  const result = loadConfigChecked()
  const configChecks = result.ok ? result.config?.checks : undefined
  return resolveChecks(coreCheckRegistry(), configChecks).resolved.map((rc) => rc.spec)
}

/**
 * Runs every registered check whose `validates` is `'body'` over the exact
 * bytes about to reach the forge — the SAME `runChecks` entry point
 * `vinaya check <name>`/`--all` spawns, so a body this refuses is, by
 * construction, a body CI's `vinaya-checks.yml`/`vinaya-body-checks.yml`
 * would also refuse, and a check registered `validates: 'body'` LATER is
 * enforced here with zero further wiring.
 *
 * `prNumber` distinguishes the two shapes every body write actually has:
 * `undefined` (no PR exists yet — `pr create`, before the write) excludes
 * selected `requiresOpenPr` checks unless their core ring pairing is zero.
 * Ring-0 body checks grade the outgoing draft even though hooks skip them
 * without a body. Pull-request-bound checks and adopter checks declaring
 * `requiresOpenPr` remain skipped until a real PR number is available.
 * With a real number (`pr edit`, `pr report --push`), the full selected set
 * runs with `PR_NUMBER` forwarded so checks resolve the existing PR.
 *
 * Skipped entirely when `rings.ring1_forgeWriteInterception` is `false` —
 * the same opt-out `resolveSections` already honors to skip
 * `validateForgeWrite`'s config-driven sections; that value's whole point is
 * "skip brief-schema validation entirely," and running this pass
 * unconditionally underneath it would silently reintroduce exactly the
 * validation the opt-out was set to remove.
 *
 * A check whose every reported error is `pending: true` is excluded from the
 * refusal decision (`isPendingOnlyFailure` below) — the wait state a
 * `pending` error names is never a statement that these outgoing bytes are
 * wrong, which is the only question a pre-write validation answers. A
 * structural failure on the same check — no `pending` errors at all, or a
 * mix of pending and non-pending errors — still refuses, because that half
 * the author can actually fix.
 *
 * Refuses (never returns) on any other finding — same contract as
 * `refuse()` itself, which this calls.
 */
export async function runBodyChecks(
  body: string,
  branch: string,
  prNumber: number | undefined,
  retryCommand: string
): Promise<void> {
  const errors = await collectBodyCheckErrors(body, branch, prNumber)
  if (errors.length === 0) return
  refuse(
    errors.map((e) =>
      makeCheckError(e.check, e.message, `${e.agent_recovery_prompt} Fix the body, then re-run \`${retryCommand}\`.`)
    )
  )
}

/**
 * The non-refusing half of `runBodyChecks` above — runs the exact same
 * `validates: 'body'` registry over `body` and returns the aggregated
 * findings as an ordinary array (empty on pass) instead of calling
 * `refuse()`. Same `ring1_forgeWriteInterception` opt-out, same
 * `localOnly`/`PR_NUMBER` handling, same `isPendingOnlyFailure` exclusion as
 * `runBodyChecks` — the two must never drift apart, which is why
 * `runBodyChecks` now delegates to this rather than duplicating the logic.
 * Exists for a caller that needs the findings without the process ever being
 * able to exit underneath it (`pr-report-engine.ts`'s
 * `bodyCheckRefusalMessage`, called from the developer-review loop's own
 * long-lived driver, where `refuse()`'s `process.exit(1)` would kill the
 * whole driver instead of just this one write).
 */
export async function collectBodyCheckErrors(
  body: string,
  branch: string,
  prNumber: number | undefined
): Promise<CheckError[]> {
  const config = loadConfigChecked()
  if (config.ok && config.config?.rings?.ring1_forgeWriteInterception === false) return []

  const specs = resolvedRegistry().filter((s) => s.validates === 'body')
  if (specs.length === 0) return []

  const callerEnv: NodeJS.ProcessEnv = { ...process.env, PR_BODY: body, BRANCH: branch }
  if (prNumber === undefined) delete callerEnv.PR_NUMBER
  else callerEnv.PR_NUMBER = String(prNumber)

  const outcomes = await runChecks(specs, {
    parallel: defaultParallelism(),
    diffOnly: false,
    changedFiles: null,
    defaultTimeoutMs: 30_000,
    callerEnv,
    where: 'write',
    localOnly: false,
    excludeChecks:
      prNumber === undefined
        ? specs.filter((s) => s.requiresOpenPr && CORE_CHECK_RING[s.name] !== 0).map((s) => s.name)
        : []
  })

  return outcomes
    .filter((o) => o.status === 'fail' || o.status === 'error')
    .flatMap((o) => {
      if (isPendingOnlyFailure(o.errors)) return []
      return o.errors
    })
}

/**
 * The body-write path's one exclusion rule: a failing check whose EVERY
 * reported error is `pending: true` never refuses the write.
 *
 * `CheckError.pending` means "has not happened YET", never "is wrong" (see
 * its own doc comment in `harness/kernel/gates/checks/contract.ts`). A pre-write
 * validation answers exactly one question — are the bytes about to reach the
 * forge wrong? — so a wait state is never an answer to it: refusing there
 * blocks the very write whose landing is often what clears the wait. The
 * concrete incident: `principal-test-plan-wait` reports one all-`pending`
 * error while a `[principal]` Test Plan box is unticked, so the per-round
 * Evidence splice was refused for the whole life of a green loop, and the
 * Principal's own tick then re-ran the body checks against the untouched
 * template placeholder and turned `evidence-fresh` red.
 *
 * Reads the errors alone, never the `CheckSpec` — deliberately NOT gated on
 * `principalOwed`. That flag also feeds the mechanical gate's red/green
 * reading (`isRunFailed`, `harness/processes/vinaya-strict/checks/check.ts`) and, through it,
 * the loop's CI reader; marking `principal-test-plan-wait` with it to get
 * this write through would have changed what makes a run red, and an
 * unticked `[principal]` box must stay a merge condition. `isRunFailed`
 * therefore keeps its own, NARROWER rule — `principalOwed` AND pending-only
 * — on purpose: the two are not meant to converge, because they answer
 * different questions. Every enforcement an excluded error represents is
 * untouched: `principal-test-plan-wait` still runs in its own CI job and
 * stays red until the box is ticked, which is its whole job.
 *
 * Empty errors are never pending-only — a check that emitted nothing has said
 * nothing about a wait state, so this never widens to "no errors at all".
 * That is the predicate's own contract, not a claim about what such a check
 * does to a write: `collectBodyCheckErrors` aggregates emitted `CheckError`s,
 * so a failure carrying none (a timeout, a malformed stderr) contributes no
 * finding here and never refused a body write before this rule existed
 * either. Unchanged, and separate from this rule.
 */
export function isPendingOnlyFailure(errors: CheckError[]): boolean {
  return errors.length > 0 && errors.every((e) => e.pending === true)
}

/**
 * Runs every registered check whose `validates` is `'issue'` over a task
 * Issue's own content — title grammar, Objectives numbering, Parts coverage,
 * Surface glob resolution, Milestone attach — the five write-only rules.
 * These never apply to a pull request (a PR body has no Milestone, no
 * `## Objectives` numbering of its own to grade), so their executables run
 * by name ONLY from an Issue write path, through this runner — never
 * selected into a pull-request workflow, matching every `validates: 'issue'`
 * entry's `ownWorkflow: true` declaration. The coherence sweep never spawns
 * one; its R1 rule calls two of the same rule functions directly
 * (`checkIssueObjectives`, `checkPartsCiteDefinedObjectives`).
 *
 * Every fact these checks need is precomputed and injected by the caller as
 * an env var (`ISSUE_*`) — mirroring `brief-shape`'s own PR_BODY/BRANCH/
 * PR_NUMBER shape — rather than having each bin re-fetch the same forge
 * state the caller already fetched for its OWN gates.
 *
 * **O1 — returns findings, never refuses.** Used to call `refuse()` directly
 * on any finding; `collectTaskIssueErrors` needs this group's findings
 * returned instead, so they fold into the same union every other group
 * contributes to, refused once by the caller.
 */
export async function runIssueChecks(input: {
  body: string
  labels: string[]
  title: string | null
  issueNumber: number | null
  currentMilestoneTitle: string | null
  resolvedMilestoneTitle: string | null
  retryCommand: string
}): Promise<CheckError[]> {
  const specs = resolvedRegistry().filter((s) => s.validates === 'issue')
  if (specs.length === 0) return []

  const callerEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ISSUE_BODY: input.body,
    ISSUE_LABELS: input.labels.join(','),
    ISSUE_TITLE: input.title ?? '',
    ISSUE_NUMBER: input.issueNumber !== null ? String(input.issueNumber) : '',
    CURRENT_MILESTONE_TITLE: input.currentMilestoneTitle ?? '',
    RESOLVED_MILESTONE_TITLE: input.resolvedMilestoneTitle ?? ''
  }

  const outcomes = await runChecks(specs, {
    parallel: defaultParallelism(),
    diffOnly: false,
    changedFiles: null,
    defaultTimeoutMs: 30_000,
    callerEnv,
    where: 'write'
  })

  const errors = outcomes.filter((o) => o.status === 'fail' || o.status === 'error').flatMap((o) => o.errors)
  return errors.map((e) =>
    makeCheckError(
      e.check,
      e.message,
      `${e.agent_recovery_prompt} Fix the Issue body, then re-run \`${input.retryCommand}\`.`
    )
  )
}

// ---------------------------------------------------------------------------
// Issue-only content gate — `checkBlastRadiusScope`, `checkNoBriefContent`,
// `checkRationaleNamesDocs` (`harness/processes/vinaya-strict/thinking/planner/tools/open-issue.ts`'s A/B/D
// block; C, `checkConflictCompleteness`, is warn-only and stays out of this
// gate). These three are NOT `briefSchema` sections and cannot live in
// `runBuiltin`'s table above: they grade what the rationale fields SAY
// against the surface the task touches, not whether a section is present —
// `checkNoBriefContent` in particular REFUSES brief-shaped content, the
// opposite of what every `runBuiltin` entry proves. Unconditional for a task
// Issue (`isTaskIssueLabelSet`), exactly like the presence gate one level up:
// config decides which sections are required, never whether this gate runs.
// ---------------------------------------------------------------------------

/** Array-form execFileSync — no shell, mirrors `pr.ts`'s own local `git()` helper. */
function git(args: string[]): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

/**
 * The adopter repo's git top-level, or `''` outside a git repo. Resolved at
 * call time (never this monorepo's own static `REPO_ROOT` the way
 * `open-issue.ts` does it) because `apps/cli` runs against whichever repo
 * invokes it — the same reason this file never imports the bin scripts (see
 * the file header). `''` propagates to a dormant, non-crashing result, same
 * posture as `checks/bin/check-coherence.ts`'s `readRegisteredProjectNames`.
 */
function repoRoot(): string {
  return git(['rev-parse', '--show-toplevel'])
}

function readWorkspaceGlobs(root: string): string[] {
  const fromPackageJson = (): string[] => {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { workspaces?: unknown }
      return Array.isArray(pkg.workspaces) ? pkg.workspaces.filter((w): w is string => typeof w === 'string') : []
    } catch {
      return []
    }
  }
  const fromPnpmWorkspaceYaml = (): string[] => {
    try {
      return parsePnpmWorkspaceYaml(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))
    } catch {
      return []
    }
  }
  return [...fromPackageJson(), ...fromPnpmWorkspaceYaml()]
}

function listWorkspaceChildDirs(dir: string, root: string): string[] {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    return []
  }
}

/**
 * `<root>/vinaya.config.json`'s `blastRadius.extraDomains` — read WITHOUT the
 * cwd-walking, global-fallback `loadConfig()`, same reason `doctor.ts`'s own
 * `readConfig(repoRoot)` avoids it: this must resolve `root`'s own file, never
 * an ancestor repo's config and never the adopter's machine-wide
 * `~/.vinaya/config.json`. `loadConfig()` here would silently fold an
 * unrelated global `blastRadius.extraDomains` into THIS repo's blast-radius
 * check — a false refusal on legitimate content.
 */
function readConfigExtraDomains(root: string): string[] {
  try {
    const parsed = VinayaConfigSchema.safeParse(JSON.parse(readFileSync(join(root, 'vinaya.config.json'), 'utf8')))
    return parsed.success ? (parsed.data.blastRadius?.extraDomains ?? []) : []
  } catch {
    return []
  }
}

/**
 * The full collision-domain list `checkBlastRadiusScope` consumes: live
 * workspace derivation + built-in cross-cutting defaults +
 * `vinaya.config.json`'s `blastRadius.extraDomains`. No knowledge of the
 * retired static packages file — retired here AND in `open-issue.ts`'s own
 * `readSharedPackages`, in the same wave, zero backward compatibility on
 * either side (Principal decision: no real adopter depends on it, and it's
 * being removed from attalabs, the one real consumer, at the same time).
 * Mirrors `open-issue.ts`'s own `readSharedPackages` otherwise (`apps/cli`
 * cannot import that bin file — see this file's header — so this is the
 * adopter-runtime equivalent, built from the same public
 * process primitives that function itself uses). A fresh
 * adopter with none of the optional inputs still gets the live-derived +
 * built-in-default set; outside a git repo this returns `[]` and the check
 * goes dormant, never crashes.
 */
export function readSharedPackages(root: string = repoRoot()): string[] {
  if (!root) return []
  const derived = deriveWorkspacePackageDomains(readWorkspaceGlobs(root), (dir) => listWorkspaceChildDirs(dir, root))
  const defaults = deriveBuiltinCrossCuttingDefaults((p) => existsSync(join(root, p)))
  const configExtra = readConfigExtraDomains(root)
  return [...new Set([...derived, ...defaults, ...configExtra])]
}

/** Registry rows (`.vinaya/projects.md`) — absent ⇒ nothing is owned, the check goes dormant. */
export function readProjectPaths(root: string = repoRoot()): ProjectPath[] {
  if (!root) return []
  try {
    return parseRegistry(readFileSync(join(root, '.vinaya/projects.md'), 'utf8'))
  } catch {
    return []
  }
}

/**
 * `.vinaya/doc-owners`, read the same way `doc-coverage` reads it — a tree
 * file, never the forge — for `checkSurfaceExcludesBoundDoc`. Absent ⇒
 * `null`, the same dormancy value `evaluateC5`'s own caller passes.
 */
export function readDocOwnersContent(root: string = repoRoot()): string | null {
  if (!root) return null
  try {
    return readFileSync(join(root, DOC_OWNERS_PATH), 'utf8')
  } catch {
    return null
  }
}

/**
 * The tracked file holding this repository's command reference, or `null`.
 * The path is this product's own layout, checked for existence rather than
 * assumed: an adopter that consumes the published CLI carries no copy of the
 * reference in its own tree, and asking it to widen a Surface to reach a file
 * it does not have would be a refusal with no satisfiable fix — so the rule
 * goes dormant there, the same posture `readDocOwnersContent` takes for an
 * absent manifest.
 */
const COMMAND_REFERENCE_FILE = 'harness/processes/vinaya-strict/integration/commands.ts'
/** The adopter-facing configuration reference, and the schema that validates the same keys — a new key is an edit to both. */
const CONFIG_REFERENCE_FILES = [
  'harness/processes/vinaya-strict/integration/config-reference.ts',
  'harness/processes/vinaya-strict/integration/config/compose.ts'
]
/** The modules the one composed configuration schema is built from: the kernel fragment, the ordered-shape helper, Vinaya's section and the composition. */
const CONFIG_SCHEMA_SOURCE_FILES = [
  'harness/kernel/config/schema/config-schema.ts',
  'harness/kernel/config/schema/process-config-section.ts',
  'harness/processes/vinaya-strict/integration/config/vinaya-config-section.ts',
  'harness/processes/vinaya-strict/integration/config/compose.ts'
]
/** The CLI binary an invocation in an Issue is written with. */
const CLI_BINARY = 'vinaya'

/** Command names and their documented flags, read from the reference module this repository ships (`COMMANDS`) — never re-derived from the argv parser. */
export function readCommandReference(root: string = repoRoot()): CommandReferenceFacts {
  const present = root !== '' && existsSync(join(root, COMMAND_REFERENCE_FILE))
  return {
    file: present ? COMMAND_REFERENCE_FILE : null,
    binary: CLI_BINARY,
    commands: COMMANDS.map((c) => ({ name: c.name, flags: (c.flags ?? []).map((f) => f.flag), needs: c.needs })),
    text: COMMANDS.flatMap((c) => [
      c.description,
      ...(c.details ?? []),
      ...(c.flags ?? []).map((f) => f.description)
    ]).join('\n')
  }
}

/** Configuration keys, read from the same authored registry the web reference renders (`CONFIG_REFERENCE`); `files` holds only the reference/schema files this tree actually carries. */
export function readConfigReference(root: string = repoRoot()): ConfigReferenceFacts {
  const files = root === '' ? [] : CONFIG_REFERENCE_FILES.filter((f) => existsSync(join(root, f)))
  return {
    files,
    keys: CONFIG_REFERENCE.map((f) => f.key),
    text: CONFIG_REFERENCE.flatMap((f) => [...f.semantics, f.example, f.warning ?? '']).join('\n')
  }
}

/**
 * How many distinct tokens one validation may probe the tree for. The body
 * being validated is attacker-reachable — anyone who can write an Issue writes
 * its Objectives — and each distinct token costs one full-tree `git grep`, so
 * an unbounded probe count turns a body listing thousands of invented flags
 * into thousands of repository scans on every `task_issue_create`/`task_issue_edit`. A
 * real task introduces a handful of flags or keys; this bound sits far above
 * that and far below anything that costs real time.
 */
const MAX_TREE_PROBES = 40

/**
 * Does the tracked tree already spell this token out anywhere? A fixed-string
 * `git grep`, never a regex — the tokens asked about are literals (`--issue`,
 * `logs.url`) and a regex reading of one would match by accident. A token the
 * tree already carries is shipped, so an Issue quoting it introduces nothing;
 * `''` (outside a git repository) answers `false` for everything, which leaves
 * the rules grading against the reference alone.
 *
 * `-w` makes the match a whole word, not a substring: without it a longer
 * token already in the tree answered for a shorter one nested inside it
 * (`--deep` excused by an existing `--deeper`), which is the same
 * accidental-match failure `-F` exists to prevent, one level up.
 *
 * Past `MAX_TREE_PROBES` distinct tokens it answers `true` — "already
 * shipped", the direction that refuses NOTHING — without running a further
 * grep. A body past that bound is not a real task's Objectives, and the worst
 * outcome of the cap is a rule that stays quiet on such a body; answering
 * `false` there would turn the same cheap flood into a wall of refusals
 * instead, which is the more damaging half of the same abuse.
 *
 * Runs with `-C root` rather than the process's own directory, so the tree
 * asked about is always the repository the write is being validated against —
 * and a test can point it at a fixture tree instead of this one.
 */
export function tokenExistsInTree(root: string = repoRoot()): (token: string) => boolean {
  if (!root) return () => false
  const seen = new Map<string, boolean>()
  return (token: string) => {
    const cached = seen.get(token)
    if (cached !== undefined) return cached
    if (seen.size >= MAX_TREE_PROBES) return true
    const found = git(['-C', root, 'grep', '-l', '-F', '-w', '-e', token]) !== ''
    seen.set(token, found)
    return found
  }
}

const DOCUMENTATION_PROBE_TIMEOUT_SECONDS = 5
const DOCUMENTATION_PROBE_MAX_HOPS = 5
/** A path segment naming a sign-in page — where a login-gated host sends an unauthenticated reader. */
const LOGIN_PATH_RE = /\/(?:log-?in|sign-?in|signin|sso|auth|oauth|authorize)(?:[/?#]|$)/i

/** One unauthenticated response, reduced to what the probe reads: status, redirect target and lower-cased header names. */
export type DocumentationResponse = { code: number; location: string; headers: ReadonlyMap<string, string> }

/** Fetches one URL without following redirects; `undefined` on a timeout, a missing `curl` or no network. */
export type DocumentationFetch = (url: string) => DocumentationResponse | undefined

/** Parses `curl -D -` output (header blocks, then a `<code> <redirect_url>` line from `-w`) — the last block's headers win. */
function parseCurlResponse(out: string): DocumentationResponse {
  const lines = out.split(/\r?\n/)
  const [codeText = '', location = ''] = (lines.pop() ?? '').trim().split(' ')
  const headers = new Map<string, string>()
  for (const line of lines) {
    if (/^HTTP\//i.test(line)) headers.clear()
    const colon = line.indexOf(':')
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim())
  }
  return { code: Number.parseInt(codeText, 10), location, headers }
}

const curlDocumentationFetch: DocumentationFetch = (url) => {
  try {
    const out = execFileSync(
      'curl',
      [
        '-sS',
        '--globoff',
        '-o',
        '/dev/null',
        '-D',
        '-',
        '--max-time',
        String(DOCUMENTATION_PROBE_TIMEOUT_SECONDS),
        '-w',
        '\n%{http_code} %{redirect_url}',
        url
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: (DOCUMENTATION_PROBE_TIMEOUT_SECONDS + 2) * 1000
      }
    )
    return parseCurlResponse(out)
  } catch {
    return undefined
  }
}

/** A rate-limited reply: 429, a 403 whose `x-ratelimit-remaining` is 0, or any reply carrying `retry-after`. */
function isRateLimited(response: DocumentationResponse): boolean {
  if (response.code === 429 || response.headers.has('retry-after')) return true
  return response.code === 403 && response.headers.get('x-ratelimit-remaining') === '0'
}

/**
 * An unauthenticated fetch of one Documentation URL. Redirects are followed by
 * hand, only while they stay on the URL's own host; a redirect to another host,
 * to a sign-in path, or a non-success final status is `unreadable`. A timeout,
 * a missing `curl` or no network is `unknown` — a warning, so planning offline
 * still works — and so is a rate-limited reply (`reason: 'rate-limited'`): the
 * link was not checked now, and is re-probed on the next gate run. No host is
 * special-cased. `fetchUrl` is injectable so tests never touch the network.
 */
export function probeDocumentationUrl(
  url: string,
  fetchUrl: DocumentationFetch = curlDocumentationFetch
): DocumentationProbe {
  let host: string
  try {
    host = new URL(url).host
  } catch {
    return { kind: 'unreadable', detail: 'not a valid URL' }
  }
  if (isNonPublicHost(new URL(url).hostname)) {
    return { kind: 'unreadable', detail: 'a non-public host is never public documentation' }
  }
  let current = url
  for (let hop = 0; hop <= DOCUMENTATION_PROBE_MAX_HOPS; hop++) {
    const response = fetchUrl(current)
    if (response === undefined) return { kind: 'unknown' }
    const { code, location } = response
    if (code >= 300 && code < 400 && location !== '') {
      let next: URL
      try {
        next = new URL(location)
      } catch {
        return { kind: 'unreadable', detail: 'redirects to an invalid location' }
      }
      if (isNonPublicHost(next.hostname)) return { kind: 'unreadable', detail: 'redirects to a non-public host' }
      if (next.host !== host) return { kind: 'unreadable', detail: `redirects to another host, ${next.host}` }
      if (LOGIN_PATH_RE.test(next.pathname)) return { kind: 'unreadable', detail: 'redirects to a sign-in page' }
      current = next.href
      continue
    }
    if (code >= 200 && code < 300) return { kind: 'readable' }
    if (isRateLimited(response)) return { kind: 'unknown', reason: 'rate-limited' }
    return code === 0 || Number.isNaN(code) ? { kind: 'unknown' } : { kind: 'unreadable', detail: `status ${code}` }
  }
  return { kind: 'unreadable', detail: 'too many redirects' }
}

/** Only a code module can be imported — a pinned `.md` spec or `.json` config has no importers, whatever its basename collides with. */
const IMPORTABLE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'] as const

/**
 * The files searched for import sites — the same extensions a pinned file may
 * carry, never a narrower set. Searching only `*.ts`/`*.tsx` while accepting a
 * pinned `.mjs` reported an empty importer list for it, and an empty list is
 * how this seam says "dormant": the rule then never fired for that pin, even
 * where a real uncovered importer existed.
 */
const IMPORT_SEARCH_PATHSPEC = IMPORTABLE_EXTENSIONS.map((e) => `*${e}`)

/** A specifier's own module extension, dropped — `'./gate.js'` and `'./gate'` name the same module, and so do the `.mjs`/`.cjs` forms. */
function stripImportableExtension(path: string): string {
  const extension = IMPORTABLE_EXTENSIONS.find((e) => path.endsWith(e))
  return extension === undefined ? path : path.slice(0, -extension.length)
}

/** A literal made safe for `git grep -E` — a pinned basename may carry a `.` (`config.schema.ts`), which is a wildcard unescaped. */
function escapeForExtendedRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `a/b/../c` → `a/c`, and a leading `./` dropped — the specifier resolution below never touches disk, so it normalizes the path itself. */
function normalizeRelative(path: string): string {
  const out: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') out.pop()
    else out.push(segment)
  }
  return out.join('/')
}

/**
 * Every relative import specifier written in `line`, resolved against the
 * importing file's own directory. A bare package specifier (`@attalabs/…`,
 * `node:fs`) resolves to no file here and is skipped — it names a package, never
 * a path in this tree; `packageImporters` resolves a workspace package's name
 * by shared binding instead.
 */
function resolvedSpecifiers(importerFile: string, line: string, root: string): string[] {
  const dir = importerFile.includes('/') ? importerFile.slice(0, importerFile.lastIndexOf('/')) : ''
  const out: string[] = []
  for (const m of line.matchAll(/['"]([^'"]*)['"]/g)) {
    const resolved = resolveSpecifierPath(dir, m[1] as string, root)
    if (resolved !== null) out.push(resolved)
  }
  return out
}

/**
 * The repository path (extension dropped) a relative or aliased specifier names from a file in `dir`; `null` for
 * anything else, a package name included. An alias resolves through the repository's own alias table, which is empty
 * in a repository that declares none.
 */
function resolveSpecifierPath(dir: string, specifier: string, root: string): string | null {
  if (specifier.startsWith('.')) return normalizeRelative(`${dir}/${stripImportableExtension(specifier)}`)
  const aliased = resolveAliasedPath(root, specifier)
  return aliased === null ? null : normalizeRelative(stripImportableExtension(aliased))
}

/** A workspace package's import specifier (`@scope/pkg`, `@scope/pkg/log`) and the tracked index file it resolves to. */
type PackageEntry = { specifier: string; index: string }

/** The tracked file an `exports`/`main` target names, minus a leading `./`. */
function packageTargetPath(dir: string, target: string): string {
  return normalizeRelative(`${dir}/${target}`)
}

/**
 * Every workspace package's entry points, read from the `package.json` files
 * under `packages/` and `apps/` — never a typed list. Text-only: the manifests
 * are parsed as JSON, the entry files are never loaded as modules.
 */
function workspacePackageEntries(root: string): PackageEntry[] {
  const manifests = git(['-C', root, 'ls-files', '--', 'packages/*/package.json', 'apps/*/package.json'])
  const entries: PackageEntry[] = []
  for (const manifest of manifests === '' ? [] : manifests.split('\n')) {
    let parsed: { name?: unknown; main?: unknown; exports?: unknown }
    try {
      parsed = JSON.parse(readFileSync(join(root, manifest), 'utf8'))
    } catch {
      continue
    }
    if (typeof parsed.name !== 'string' || parsed.name === '') continue
    const dir = manifest.slice(0, manifest.lastIndexOf('/'))
    const targets: Array<[string, string]> = []
    if (typeof parsed.exports === 'object' && parsed.exports !== null) {
      for (const [key, value] of Object.entries(parsed.exports as Record<string, unknown>)) {
        if (typeof value === 'string' && key.startsWith('.')) targets.push([key.slice(1), value])
      }
    }
    if (!targets.some(([key]) => key === '') && typeof parsed.main === 'string') targets.push(['', parsed.main])
    for (const [key, target] of targets) {
      entries.push({ specifier: `${parsed.name}${key}`, index: packageTargetPath(dir, target) })
    }
  }
  return entries
}

/** The names a `{ a, b as c, type d }` list binds: each item's original name (left of `as`) and the name it is known by (right of `as`). */
function bindingList(list: string): Array<{ original: string; alias: string }> {
  const out: Array<{ original: string; alias: string }> = []
  for (const raw of list.split(',')) {
    const item = raw.replace(/^\s*type\s+/, '').trim()
    if (item === '') continue
    const [original, alias] = item.split(/\s+as\s+/) as [string, string | undefined]
    out.push({ original: original.trim(), alias: (alias ?? original).trim() })
  }
  return out
}

/** The names a module declares with `export` — declarations and `export { … }` lists without a `from`; a default export names no binding. */
function ownExports(text: string): Set<string> {
  const names = new Set<string>()
  for (const m of text.matchAll(
    /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm
  )) {
    names.add(m[1] as string)
  }
  for (const m of text.matchAll(/^\s*export\s+(?:type\s+)?\{([^}]*)\}\s*(?!from)(?:;|$)/gm)) {
    for (const b of bindingList(m[1] as string)) names.add(b.alias)
  }
  return names
}

/**
 * The binding names an index file exposes from the pinned module: the names in
 * `export { … } from './<module>'` (an alias matches by its alias) and, for
 * `export * from './<module>'`, the module's own exports.
 */
function reexportedBindings(
  indexFile: string,
  indexText: string,
  target: string,
  pinnedText: string,
  root: string
): Set<string> {
  const dir = indexFile.includes('/') ? indexFile.slice(0, indexFile.lastIndexOf('/')) : ''
  const resolve = (spec: string) => resolveSpecifierPath(dir, spec, root)
  const names = new Set<string>()
  for (const m of indexText.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    if (resolve(m[2] as string) !== target) continue
    for (const b of bindingList(m[1] as string)) names.add(b.alias)
  }
  for (const m of indexText.matchAll(/export\s+(?:type\s+)?\*\s*from\s*['"]([^'"]+)['"]/g)) {
    if (resolve(m[1] as string) !== target) continue
    for (const name of ownExports(pinnedText)) names.add(name)
  }
  return names
}

/**
 * Tracked files that import `pinned` through a workspace package's name: the
 * package's index re-exports the pinned module, and the importing file names at
 * least one binding the module exports and the index re-exports. An importer of
 * the same package that names only other bindings is not an importer.
 */
function packageImporters(root: string, pinned: string, target: string): string[] {
  let pinnedText: string
  try {
    pinnedText = readFileSync(join(root, pinned), 'utf8')
  } catch {
    return []
  }
  const importers = new Set<string>()
  for (const entry of workspacePackageEntries(root)) {
    let indexText: string
    try {
      indexText = readFileSync(join(root, entry.index), 'utf8')
    } catch {
      continue
    }
    // A subpath whose export target is the pinned module itself exposes its own exports.
    const bindings =
      entry.index === pinned
        ? ownExports(pinnedText)
        : reexportedBindings(entry.index, indexText, target, pinnedText, root)
    if (bindings.size === 0) continue
    const quoted = escapeForExtendedRegex(entry.specifier)
    const candidates = git(['-C', root, 'grep', '-lE', `['"]${quoted}['"]`, '--', ...IMPORT_SEARCH_PATHSPEC])
    const importRe = new RegExp(
      `(?:import|export)\\s+(?:type\\s+)?(?:[\\w$]+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*['"]${quoted}['"]`,
      'g'
    )
    for (const file of candidates === '' ? [] : candidates.split('\n')) {
      if (file === pinned) continue
      let text: string
      try {
        text = readFileSync(join(root, file), 'utf8')
      } catch {
        continue
      }
      for (const m of text.matchAll(importRe)) {
        if (bindingList(m[1] as string).some((b) => bindings.has(b.original))) {
          importers.add(file)
          break
        }
      }
    }
  }
  return [...importers]
}

/** A line that is only a comment — `//`, a block comment's opening, body or closing. */
function isCommentLine(line: string): boolean {
  return /^\s*(?:\/\/|\/\*|\*)/.test(line)
}

/** Does a path-like string literal name `pinned` — as its repository path, or as a path relative to the reader's own directory? */
function literalNamesFile(literal: string, reader: string, pinned: string): boolean {
  if (literal === pinned || literal.endsWith(`/${pinned}`)) return true
  if (!literal.startsWith('.')) return false
  const dir = reader.includes('/') ? reader.slice(0, reader.lastIndexOf('/')) : ''
  return normalizeRelative(`${dir}/${literal}`) === pinned
}

/**
 * Tracked source and test files that name `pinned` as a string — a
 * `readFileSync` or `join` of its repository path, or of a path relative to the
 * reader's own directory — which no import specifier would show. A match in a
 * comment line, or in a file under a `fixtures` directory, is not a reader.
 */
function pathStringReaders(root: string, pinned: string): string[] {
  const base = pinned.split('/').pop() as string
  const hits = git(['-C', root, 'grep', '-nF', base, '--', ...IMPORT_SEARCH_PATHSPEC])
  const readers = new Set<string>()
  for (const hit of hits === '' ? [] : hits.split('\n')) {
    const cut = hit.indexOf(':')
    const lineStart = hit.indexOf(':', cut + 1)
    if (cut === -1 || lineStart === -1) continue
    const reader = hit.slice(0, cut)
    const text = hit.slice(lineStart + 1)
    if (reader === pinned || reader.split('/').includes('fixtures') || isCommentLine(text)) continue
    // Whole literals, each consumed in one piece, so a backtick inside a quoted sentence never opens a literal of its own.
    for (const m of text.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\\n]|\\.)*)`/g)) {
      if (literalNamesFile((m[1] ?? m[2] ?? m[3]) as string, reader, pinned)) {
        readers.add(reader)
        break
      }
    }
  }
  return [...readers]
}

/**
 * Every tracked source file that imports one of the Boundary's pinned files,
 * or names its repository path as a string (`pathStringReaders`).
 *
 * Resolution is path-exact, never basename-exact: `git grep` prefilters the
 * lines whose specifier ENDS in the pinned module's own basename, then each of
 * those specifiers is resolved against its own importing file's directory and
 * compared to the pinned path. A basename match alone is not an import of this
 * file — `apps/log-server/specs/server.md` and
 * `harness/processes/vinaya-strict/integration/server.ts` share a basename and nothing else,
 * and a prefilter-only answer named every importer of the second as an
 * importer of the first.
 *
 * A workspace package's name is a second route to the same module: a file that
 * imports, from the package's name, a binding the pinned module exports and the
 * package's index re-exports is an importer too (`packageImporters`).
 *
 * Outside a git repository, with no pinned file named, or with a pinned file
 * that is not an importable module at all, this returns an empty importer list
 * and the rule goes dormant rather than guessing — same posture as every other
 * seam resolved here.
 */
export function readPinnedFileImporters(body: string, root: string = repoRoot()): PinnedFileImporters[] {
  if (!root) return []
  return boundaryPinnedFiles(body).map((file) => {
    const extension = IMPORTABLE_EXTENSIONS.find((e) => file.endsWith(e))
    if (extension === undefined) return { file, importers: pathStringReaders(root, file).sort() }
    const base = escapeForExtendedRegex((file.split('/').pop() as string).slice(0, -extension.length))
    const suffixes = IMPORTABLE_EXTENSIONS.map((e) => escapeForExtendedRegex(e)).join('|')
    const pattern = `['"][^'"]*/${base}(${suffixes})?['"]`
    const hits = git(['-C', root, 'grep', '-nE', pattern, '--', ...IMPORT_SEARCH_PATHSPEC])
    const importers = new Set<string>()
    for (const hit of hits === '' ? [] : hits.split('\n')) {
      const cut = hit.indexOf(':')
      if (cut === -1) continue
      const importer = hit.slice(0, cut)
      if (importer === file) continue
      const lineStart = hit.indexOf(':', cut + 1)
      const text = lineStart === -1 ? '' : hit.slice(lineStart + 1)
      const target = file.slice(0, -extension.length)
      if (resolvedSpecifiers(importer, text, root).includes(target)) importers.add(importer)
    }
    for (const importer of packageImporters(root, file, file.slice(0, -extension.length))) importers.add(importer)
    for (const reader of pathStringReaders(root, file)) importers.add(reader)
    return { file, importers: [...importers].sort() }
  })
}

/**
 * The registered checks whose declared file scope covers each pinned file,
 * read from what the configuration and the check sources already declare: a
 * check's `include` globs, and the reader-resolvable-prose check's own
 * `proseGates` — its specification class and its source-comment globs. A
 * check declaring no scope is listed as unresolved, never guessed.
 */
export function readPinnedFileChecks(body: string): PinnedFileChecks[] {
  const config = loadConfig()
  const specPaths = [...DEFAULT_SPEC_PATHS, ...(config?.proseGates?.specPaths ?? [])].map(normalizeSpecPath)
  const sourceComments = config?.proseGates?.sourceComments
  const registry = resolvedRegistry()
  const unresolved = registry.filter((c) => !c.include || c.include.length === 0).map((c) => c.name)
  return boundaryPinnedFiles(body).map((file) => {
    const checks: PinnedFileChecks['checks'] = []
    for (const spec of registry) {
      const glob = (spec.include ?? []).find((g) => globToRegex(g).test(file))
      if (glob !== undefined) checks.push({ check: spec.name, covers: glob })
    }
    if (!checks.some((c) => c.check === 'reader-resolvable-prose')) {
      // The sentinel prefix matches no path, so only the specification class can classify the file.
      if (classifyProseFile(file, '\0', '\0', '\0', specPaths) === 'spec') {
        checks.push({ check: 'reader-resolvable-prose', covers: 'proseGates specification class' })
      } else {
        const glob = file.endsWith('.ts')
          ? (sourceComments?.globs ?? []).find((g) => file === g || file.startsWith(`${g.replace(/\/+$/, '')}/`))
          : undefined
        if (glob !== undefined && !(sourceComments?.allowlist ?? []).includes(file)) {
          checks.push({ check: 'reader-resolvable-prose', covers: `proseGates.sourceComments.globs ${glob}` })
        }
      }
    }
    return { file, checks, unresolved }
  })
}

/**
 * What a draft Issue's Boundary pins force on its Surface (`task_issue_surface`),
 * read through the same importer listing and tracked-file
 * snapshot the write gate passes to `validateIssueContent`, so the report and
 * the refusal decide every importer from one listing with one function.
 * `null` when `## Surface` does not parse.
 */
export function readSurfaceForcedSet(
  body: string,
  root: string = repoRoot(),
  tracked: string[] = listTrackedFiles()
): SurfaceForcedSet | null {
  return surfaceForcedSet(body, readPinnedFileImporters(body, root), tracked, readPinnedFileChecks(body))
}

/**
 * The mark a disclaimed importer carries when it is a test file: a test kept
 * outside the Surface may assert the very behaviour the task changes, so the
 * Planner opens it, and the Plan reviewer reads it, before accepting that it
 * stays unchanged. The mark never refuses a write.
 */
export const DISCLAIMED_TEST_NOTE = ' — a test: open it before declaring it unchanged'

/**
 * The plain-text `task_issue_surface` report: every pinned file with each importer
 * and its decision, then the shard list and the loop map when a pinned file
 * is new. Each undecided line names the `in:` glob that would reach it, and a
 * disclaimed importer that is a test file carries `DISCLAIMED_TEST_NOTE`.
 */
export function renderSurfaceForcedSet(set: SurfaceForcedSet): string {
  const lines: string[] = []
  if (set.importers.length === 0) lines.push('The Boundary pins no file.')
  for (const { file, importers } of set.importers) {
    lines.push(`${file} — ${importers.length === 0 ? 'no tracked importer' : `${importers.length} importer(s)`}`)
    for (const d of importers) {
      if (d.state === 'reached') lines.push(`  reached     ${d.importer} (in: ${d.by})`)
      else if (d.state === 'disclaimed')
        lines.push(
          `  disclaimed  ${d.importer} (Boundary Out: ${d.by})${TEST_FILE_ARG_RE.test(d.importer) ? DISCLAIMED_TEST_NOTE : ''}`
        )
      else lines.push(`  uncovered   ${d.importer} (add ${d.fix} to in:, or name it in the Boundary's Out: clause)`)
    }
  }
  for (const { file, checks, unresolved } of set.checks) {
    if (checks.length === 0 && unresolved.length === 0) continue
    lines.push(`${file} — ${checks.length} covering check(s)`)
    for (const c of checks) {
      lines.push(
        c.decided
          ? `  decided     ${c.check} (scope ${c.covers})`
          : `  undecided   ${c.check} (scope ${c.covers}) — add a line naming it in backticks, a colon, and how the change satisfies it`
      )
    }
    if (unresolved.length > 0) lines.push(`  not resolvable (no declared scope): ${unresolved.join(', ')}`)
  }
  if (set.ciShards !== null) {
    const { newFiles, companion, fix } = set.ciShards
    lines.push(
      `CI shard list — new test file(s) ${newFiles.join(', ')}: ${companion.reached ? `reached (${fix})` : `uncovered (add ${fix} to in:)`}`
    )
  }
  if (set.loopInvariantMap !== null) {
    const { newFiles, companions, fix } = set.loopInvariantMap
    lines.push(`Loop invariant map — new loop file(s) ${newFiles.join(', ')}:`)
    for (const c of companions) lines.push(`  ${c.reached ? 'reached  ' : 'uncovered'}   ${c.path}`)
    if (fix.length > 0) lines.push(`  add ${fix.join(' and ')} to in:`)
  }
  const undecided =
    set.importers.flatMap((f) => f.importers).filter((d) => d.state === 'uncovered').length +
    (set.ciShards !== null && !set.ciShards.companion.reached ? 1 : 0) +
    (set.loopInvariantMap?.fix.length ?? 0)
  lines.push(
    undecided === 0
      ? 'Every forced file is reached or disclaimed.'
      : `${undecided} forced file(s) undecided — \`task_issue_create\`/\`task_issue_edit\` refuse this Surface.`
  )
  return `${lines.join('\n')}\n`
}

/**
 * The whole of `task_issue_surface`: reads the draft body named by
 * `--body-file`, prints the forced set (`--json` for the enveloped form), and
 * returns the exit code — `0` with the report, `2` when the body cannot be
 * read or its `## Surface` does not parse. Writes nothing.
 */
export function issueSurfaceOutcome(
  args: string[]
): { ok: true; set: SurfaceForcedSet; json: boolean } | { ok: false; message: string } {
  const json = args.includes('--json')
  let body: string | null = null
  try {
    body = locateBody(args.filter((a) => a !== '--json'))?.body ?? null
  } catch (e) {
    return { ok: false, message: `task_issue_surface: ${e instanceof Error ? e.message : String(e)}\n` }
  }
  if (body === null) {
    return { ok: false, message: 'task_issue_surface: supply the draft Issue text in the `body` field.\n' }
  }
  const set = readSurfaceForcedSet(body)
  if (set === null) {
    const parsed = parseIssueSurface(body)
    const why = parsed.ok ? '' : ` ${parsed.errors.join(' ')}`
    return { ok: false, message: `task_issue_surface: the body's \`## Surface\` does not parse.${why}\n` }
  }
  return { ok: true, set, json }
}

export function runIssueSurface(args: string[]): number {
  const r = issueSurfaceOutcome(args)
  if (!r.ok) {
    process.stderr.write(r.message)
    return 2
  }
  if (r.json) printJson(r.set)
  else process.stdout.write(renderSurfaceForcedSet(r.set))
  return 0
}

/**
 * One repository-relative path out of the working checkout, or `null` when it
 * does not exist — the `readFile` seam O1's premise check reads through. A path
 * is resolved against the repository root and refused if it escapes it: a
 * premise is a claim about THIS repository, and `parseIssuePremises` already
 * refuses an absolute or `..`-bearing path, so this is the second, independent
 * guard on the same property at the point the read actually happens.
 */
export function readCheckoutFile(path: string, root: string = repoRoot()): string | null {
  if (!root) return null
  const resolved = resolve(root, path)
  if (resolved !== root && !resolved.startsWith(root + sep)) return null
  try {
    return readFileSync(resolved, 'utf8')
  } catch {
    return null
  }
}

const CHECK_ISSUE_CONTENT = 'issue-content'

function issueAgentAndModelFields(body: string): { agents: string[]; models: string[] } {
  const header = headerRegion(body)
  function values(label: 'Agent' | 'Model'): string[] {
    const pattern = new RegExp(
      `^(?:\\*\\*)?[ \\t]*${label}[ \\t]*(?:\\*\\*)?[ \\t]*:[ \\t]*(?:\\*\\*)?[ \\t]*([^\\r\\n·]*)`,
      'gim'
    )
    return Array.from(header.matchAll(pattern), ([, value]) => value!.trim())
  }
  return { agents: values('Agent'), models: values('Model') }
}

/**
 * The task's dispatch preference from the Issue header, using the plain and
 * bold line forms of `headerField`. Markdown context for field-shaped lines
 * inside HTML comments or code spans is outside this reader's scope.
 */
export function readIssueAgentAndModel(body: string): { agent: AgentVendor; model?: string } | null {
  const { agents, models } = issueAgentAndModelFields(body)
  if (agents.length !== 1 || models.length > 1) return null
  const [agent] = agents
  const [model] = models
  if (agent === undefined || !isAgentVendor(agent)) return null
  return model ? { agent, model } : { agent }
}

function checkIssueAgentAndModel(body: string): string[] {
  const { agents, models } = issueAgentAndModelFields(body)
  if (agents.length > 1) return ['issue-validation `**Agent:**` must appear at most once in the header.']
  if (models.length > 1) return ['issue-validation `**Model:**` must appear at most once in the header.']
  const [agent] = agents
  const [model] = models
  if (agent !== undefined && !isAgentVendor(agent)) {
    return ['issue-validation `**Agent:**` must name `claude` or `codex`.']
  }
  if (model === undefined) return []
  if (agent === undefined) return ['issue-validation `**Model:**` requires an `**Agent:**` line.']
  const vendor = identifyVendorFromModelShape(model)
  if (vendor !== null && vendor !== agent) {
    return [`issue-validation \`**Model:**\` names a ${vendor} model for the \`${agent}\` agent.`]
  }
  return []
}

function checkIssueRepairs(body: string): string[] {
  const { error } = readRepairsLine(body)
  return error === null ? [] : [`issue-validation ${error}`]
}

const ISSUE_CONTENT_RECOVERY = {
  repairsLine:
    'Write one header line holding only the repaired Issues, such as `**Repairs:** #12, #34`, or delete the line, then re-run `{cmd}`.',
  agentAndModel: 'Correct the named header line or omit the optional selection, then re-run `{cmd}`.',
  knownIssueSections:
    'Delete the section named above from the Issue body, or rename it to a known section — content the Developer needs belongs in a rationale field, or in an in-repository source listed under `## Documentation`. Then re-run `{cmd}`.',
  issueSummary:
    'Rewrite the `## Summary` section as plain sentences within the word limit, or delete the section — it is optional. Then re-run `{cmd}`.',
  generatedArtifacts:
    'Add the named directory glob to `in:` and regenerate the named file with `vinaya upgrade`, then re-run `{cmd}`.',
  blastRadius:
    'Add a second registered `Project(s)` this task also touches, or a `blast-radius-ack: <why one lens is enough>` line, then re-run `{cmd}`.',
  projectsRegistered:
    'Fix the `**Project:**` field so it names a project the registry lists (the registered names are quoted above), or register the project with `vinaya init product <name> --path <folder>` first. Then re-run `{cmd}`.',
  noBriefContent:
    "Move the brief-shaped section named above out of the Issue body and into the brief — the Issue carries the Planner's durable rationale, not the brief's just-in-time surface — then re-run `{cmd}`.",
  dataSources:
    'Fix the named Data sources entry: cite only objectives `## Objectives` defines, name each file in backticks, keep every file under a `## Surface` `in:` glob, and name only files that exist at the checked revision or that the Boundary pins. Then re-run `{cmd}`.',
  rationaleNamesDocs:
    'Name a concrete doc/skill path (e.g. `harness/processes/vinaya-strict/…`, `.claude/skills/…/SKILL.md`) in "Docs to keep coherent" or "Traps", or write the `no-doc-surface` sentinel if the surface genuinely has none, then re-run `{cmd}`.',
  surfaceGlobsResolve:
    'Fix the named `## Surface` `in:` glob so it matches at least one real tracked file (a typo, or a directory that does not exist yet), then re-run `{cmd}`.',
  partsCiteObjectives:
    'Fix the named Part to cite an objective id the `## Objectives` section actually defines, or add the missing objective, then re-run `{cmd}`.',
  edgeIdsWholeNumbers:
    'Rewrite the named `Depends-on`/`Conflicts-with` edge to a whole-number task id (`1`, `2`), a `#<NNN>` Issue ref, or a `<slug> <n>` cross-tranche reference — task ids are never lettered — then re-run `{cmd}`.',
  selfEdge:
    'Remove the named `Depends-on`/`Conflicts-with` edge: a task never depends on or conflicts with itself. Write the task or Issue it really waits on or collides with instead, then re-run `{cmd}`.',
  edgesInBackticks:
    'Wrap the named `Depends-on`/`Conflicts-with` label and its ids in one backtick span (`Depends-on: #5`) — an edge written outside backticks is not read — then re-run `{cmd}`.',
  edgeSpansOpenTheField:
    'Move the named `Depends-on`/`Conflicts-with` span into the declaration that opens the `**Dependency rationale**` field (`**Dependency rationale** — `Depends-on: 1`; `Conflicts-with: —`. Why: …`), or write it without backticks if it only describes another task. Then re-run `{cmd}`.',
  docsWithinSurface:
    'Move the named doc pointer to a path `## Surface`\'s `in:` globs actually cover (never widen the surface just to fit the pointer — that renders an unusable brief), or drop it from "Docs to keep coherent" if this task does not really keep it coherent, then re-run `{cmd}`.',
  surfaceExcludesBoundDoc:
    'Either move the named `out:` glob so it no longer covers the bound document, or narrow the `in:` glob so it no longer reaches the doc-owners binding — the Issue cannot declare both at once. Then re-run `{cmd}`.',
  docAckNeedsExternalPointer:
    'A `Doc-ack:` line clears only a document outside the repository. Edit the named in-repository document in this task instead, cover it with a `## Surface` `in:` glob, and drop the `Doc-ack` instruction. Then re-run `{cmd}`.',
  rationaleSurfaceCoverage:
    'Widen the named `## Surface` `in:` directory glob to cover the Boundary path (nearest entry named above) — `## Surface` lists directories, never a file path, so widen the glob rather than adding the file path itself — or correct the path if it was mistyped, then re-run `{cmd}`.',
  objectivesRespectBoundary:
    "Drop or rewrite the named Objective/Part/Test plan line so it no longer names a path the Boundary's `Out:` clause or the Surface's `out:` list excludes — this task cannot both exclude and require that path. Then re-run `{cmd}`.",
  noForeignTaskOwnership:
    "Rewrite the named sentence so it does not assign ownership of this task's own objective to another task — depend on the other task instead (`Dependency rationale`), or fold the work back into this task's own Objectives/Parts. Then re-run `{cmd}`.",
  proseAllowsBeyondSurfaceEdit:
    "Rewrite the named sentence so it no longer forbids, or stops on, a change to that path — a change beyond the Surface is published and recorded in the pull request body's beyond-Surface block, never refused. If the path really is this task's to change, add its directory to `## Surface`'s `in:` instead. Then re-run `{cmd}`.",
  partsCoverageAndSequence:
    'Fix the named `## Parts` defect — cite every declared objective from at least one Part, and number Parts contiguously from 1 — then re-run `{cmd}`.',
  fileCollision:
    "Declare a `Conflicts-with` entry naming the other task (either direction is enough) so the two serialize, or narrow this task's Boundary `Pinned files:` so it no longer shares that many files with work already in flight. Then re-run `{cmd}`.",
  introducedCommands:
    "Add the named directory glob to `## Surface`'s `in:` list so this task can write the command reference row the flag/command needs, or drop the flag/command from the Objectives and Parts. Then re-run `{cmd}`.",
  introducedConfigKeys:
    "Add the named directory globs to `## Surface`'s `in:` list so this task can write both the configuration schema and its reference row, or drop the key from the Objectives and Parts. Then re-run `{cmd}`.",
  schemaAndItsUse:
    "Remove either the named schema file or `vinaya.config.json` from the Boundary's pinned files and move it to a follow-up task that declares `Depends-on` on this one: the schema and the code that reads the key first, the configuration that uses it second. Then re-run `{cmd}`.",
  pinnedFileImporters:
    "Add the named directory glob to `## Surface`'s `in:` list so the call site can be updated, or name the importer (or its directory) in the Boundary's `Out:` clause to exclude it deliberately. Then re-run `{cmd}`.",
  pinnedFileChecks:
    'Add a line for each named check, in backticks followed by a colon and how the change satisfies it. Then re-run `{cmd}`.',
  newTestFilesCoverShards:
    "Add the named CI shard directory glob to `## Surface`'s `in:` list so the new test file can be listed in a shard, or pin an existing test file instead. Then re-run `{cmd}`.",
  newLoopFilesCoverInvariantMap:
    "Add the named directory globs to `## Surface`'s `in:` list so the loop invariant map's fixture and spec can map the new file, or pin an existing loop file instead. Then re-run `{cmd}`.",
  testPlanDeveloperRunnable:
    'Rewrite the named `## Test plan` line as a command the Developer runs inside its sandbox — a test file of its own or a `vinaya-check` command that proves the same outcome — or move the step to a `**[principal]**` item when only the Principal can perform it. Then re-run `{cmd}`.',
  testPlanProof:
    "Make the `## Test plan` and the `## Objectives` name each other: end each fenced line with its observable and then the ids it proves, `bun test <test file> → 0 fail (O1, O2)`; put each `**[principal]**` or `**[live]**` item's ids in one code span, `(O1)` in backticks; and give every objective at least one line or item. Replace the `unit-tests-only` sentinel with fenced lines naming the test files. Then re-run `{cmd}`.",
  documentationPathsExist:
    'Correct the named `## Documentation` path to a file the repository contains, or drop the source if it does not exist yet. Then re-run `{cmd}`.',
  documentationSourcesDeliverable:
    'Give each `## Documentation` source its own line, with one code-spanned path or one URL before the dash, and move a symbol name after the dash. Then re-run `{cmd}`.',
  documentationReadable:
    'Put the knowledge the unreadable URL carries into an in-repository spec and cite the spec in `## Documentation` instead of the URL. Then re-run `{cmd}`.',
  issuePremises:
    'Fix the named `## Premises` line so the file really contains the text (re-read the code, then write what it holds), or — when a task that has not merged yet is what makes it true — prefix the premise `after #<n>:` and declare `Depends-on` on that Issue. Then re-run `{cmd}`.',
  premiseDependencyDeclared:
    'Add the missing `Depends-on` edge for the deferred premise named above to the `**Dependency rationale**` field (`task_issue_edit`), or drop the `after #<n>:` prefix and write a premise that holds now. Then re-run `{cmd}`.',
  boundaryClaimsNeedPremise:
    "Add a `## Premises` section pinning what the Boundary asserts already exists — one `` `<path>` contains `<text>` `` line per claim — or rewrite the Boundary so it no longer states the code's current shape. Then re-run `{cmd}`.",
  conditionWordsNeedPremise:
    "Add a `## Premises` section pinning what the named field or Part says about the code — one `` `<path>` contains `<text>` `` line per claim — or reword it so it no longer states the code's current condition. Then re-run `{cmd}`.",
  prosePathsExist:
    "Write the full repository path of a file that exists, or — when this task creates the file — name it in the Boundary's `Pinned files:` clause, or — when a task this one depends on creates it — add a `## Premises` line `` after #<n>: `<path>` contains `<text>` `` and the `Depends-on` edge. Then re-run `{cmd}`.",
  quotedCommandsExist:
    'Rewrite the named code span or `## Test plan` line to quote a command the command reference carries — a separate program is written with its own hyphenated name — or introduce the command in the Objectives or Parts. Then re-run `{cmd}`.',
  crossTaskValuesPinned:
    'Add a `## Premises` line `` after #<n>: `<path>` contains `<value>` `` for the named value, on the `Depends-on` task that creates it, or say in the same sentence that this task adds it. Then re-run `{cmd}`.'
} as const

export type IssueContentInput = {
  body: string
  labels: string[]
  /**
   * The Issue is a light vibe record (`isVibeSingleIssue`), decided once by the
   * Issue write gate's entry: only the checks in `LIGHT_ISSUE_CONTENT_KINDS` run.
   */
  light?: boolean
  sharedPackages: string[]
  projectPaths: ProjectPath[]
  retryCommand: string
  issueNumber: number | null
  /**
   * The resolved brief-sections cutover (`gateCutovers.briefSectionsSinceIssue`)
   * the Surface-coverage gates below (`checkBlastRadiusScope`,
   * `checkDocsWithinSurface`, `checkRationaleSurfaceCoverage`) grade against —
   * `null` means NO cutover, so each applies from Issue 1 exactly where
   * `## Surface` is itself required from Issue 1 (O1). Resolved by the caller
   * from the working-tree config, the same value `validateForgeWrite` passes
   * `checkIssueBriefSections`, so the mandatory-`## Surface` gate and these
   * Surface-consistency gates can never disagree about the cutover.
   */
  briefSectionsSinceIssue: number | null
  resolvesToFile: (glob: string) => boolean
  /**
   * Reads one repository-relative path out of the checkout the Issue is being
   * cut from — `null` for a path that does not exist. Injected for the same
   * reason `resolvesToFile` is: the process grammar reads no `fs`,
   * and O1's premise check needs the checkout's real bytes.
   */
  readFile: (path: string) => string | null
  generatedArtifacts?: import('../generated-artifacts').GeneratedArtifactSources[]
  docOwnersContent: string | null
  /** How this subject is referred to in a sibling's `Conflicts-with` — its Issue number, or `''` for a not-yet-created Issue (a sibling cannot yet name a number that does not exist). */
  subjectRef: string
  /** The subject's tranche and its task number within it (from its title) — what lets a sibling's `Conflicts-with` name it by task number. Absent when the subject has none or its title carries none. */
  subjectTranche?: string
  subjectTaskId?: string
  /** True when the subject's own title was needed to know its task number and could not be read: a collision refusal then says so, and the pair is never exempted. */
  subjectTitleUnreadable?: boolean
  /**
   * The open task Issues and/or open pull requests this Issue's pinned files
   * are compared against, already resolved by the caller — `null` when they
   * could not be resolved at all, the same seam-is-dormant-when-absent
   * convention `docOwnersContent` already uses here.
   */
  collisionPeers: CollisionPeers | null
  /** This Issue's own pinned files (`pinnedFilesOf`), resolved by the caller from the body about to be written. */
  subjectFiles: string[]
  /** The resolved `planning.collisionThreshold` — `0` turns the refusal off and leaves only the warning. */
  collisionThreshold: number
  /** The command reference this repository ships (`readCommandReference`) — `file: null` ⇒ dormant. */
  commandReference: CommandReferenceFacts
  /** The configuration reference and schema this repository ships (`readConfigReference`) — no files ⇒ dormant. */
  configReference: ConfigReferenceFacts
  /** Each Boundary-pinned file's tracked importers (`readPinnedFileImporters`) — empty ⇒ dormant. */
  pinnedFileImporters: PinnedFileImporters[]
  /** The text of the Issue as it stands, for an edit: an importer it also leaves uncovered under a file it already pins is a warning, not a refusal. Absent ⇒ judged as a create. */
  liveBody?: string | null
  /** Each Boundary-pinned file's covering checks (`readPinnedFileChecks`) — absent or empty ⇒ dormant. */
  pinnedFileChecks?: PinnedFileChecks[]
  /** Does the tracked tree already carry this literal token? (`tokenExistsInTree`) — separates a token this Issue introduces from one it merely quotes. */
  existsInTree: (token: string) => boolean
  /** Every tracked file (`listTrackedFiles`) — what separates a new pinned file from an existing one; absent or empty ⇒ the new-file rules are dormant. */
  trackedFiles?: string[]
  /** An unauthenticated fetch of a Documentation URL (`probeDocumentationUrl`) — absent ⇒ the readability rule is dormant. */
  probeDocumentation?: (url: string) => DocumentationProbe
}

/**
 * The content checks a light vibe record meets. Every other check — importer
 * coverage, covering-check decisions, the blast-radius acknowledgement, the
 * Documentation and docs-read requirements, and the grammar and coverage of
 * Parts and Test plan — asks for sections the record does not carry.
 */
const LIGHT_ISSUE_CONTENT_KINDS: ReadonlySet<keyof typeof ISSUE_CONTENT_RECOVERY> = new Set([
  'projectsRegistered',
  'agentAndModel',
  'repairsLine',
  'noBriefContent',
  'knownIssueSections',
  'issueSummary',
  'surfaceGlobsResolve',
  'edgeIdsWholeNumbers',
  'selfEdge',
  'edgesInBackticks',
  'edgeSpansOpenTheField',
  'rationaleSurfaceCoverage',
  'objectivesRespectBoundary',
  'noForeignTaskOwnership',
  'proseAllowsBeyondSurfaceEdit',
  'prosePathsExist',
  'quotedCommandsExist'
])

/**
 * Runs the Issue-only content checks and returns every finding as a
 * `CheckError`. Pure over its inputs, same discipline as `validateForgeWrite`
 * — the caller (a command file) resolves `sharedPackages`/`projectPaths` from
 * disk/forge and passes them in. `resolvesToFile` is the injected Surface-
 * glob predicate — the caller passes the SAME `expandGlob` implementation
 * `brief-assembly.ts`'s render path already uses, so the gate and the
 * renderer can never disagree about whether a glob resolves.
 */
/** Each edge naming the Issue itself, by its `#<n>` or by its task number from its title. */
function selfEdgeFindings(input: IssueContentInput): string[] {
  const own = findTrancheSlug(input.labels)
  const ownTask = input.subjectTaskId === undefined ? null : Number.parseInt(input.subjectTaskId, 10)
  const { dependsOn, conflictsWith } = parseRationaleDeps(input.body)
  const out: string[] = []
  for (const [field, edges] of [
    ['Depends-on', dependsOn],
    ['Conflicts-with', conflictsWith]
  ] as const) {
    for (const edge of edges) {
      const ref = classifyEdge(edge, own)
      if (ref === null) continue
      const self =
        (ref.kind === 'issue' && input.issueNumber !== null && ref.number === input.issueNumber) ||
        (ref.kind === 'task' && ownTask !== null && Number.isFinite(ownTask) && ref.number === ownTask)
      if (self) out.push(`issue-validation edges: \`${field}\` names \`${edge.trim()}\`, which is this task itself.`)
    }
  }
  return out
}

export function validateIssueContent(input: IssueContentInput): CheckError[] {
  const subjectDeps = parseRationaleDeps(input.body)
  const importerRule = checkPinnedFileImportersCovered(input.body, input.pinnedFileImporters, input.liveBody)

  const findings: Array<[string[], keyof typeof ISSUE_CONTENT_RECOVERY]> = [
    [
      checkBlastRadiusScope(
        input.body,
        input.labels,
        input.sharedPackages,
        input.projectPaths,
        input.issueNumber,
        input.briefSectionsSinceIssue
      ).errors,
      'blastRadius'
    ],
    [
      checkProjectsRegistered(
        input.body,
        input.labels,
        input.projectPaths.map((p) => p.name)
      ).errors,
      'projectsRegistered'
    ],
    [checkIssueAgentAndModel(input.body), 'agentAndModel'],
    [checkIssueRepairs(input.body), 'repairsLine'],
    [checkNoBriefContent(input.body).errors, 'noBriefContent'],
    [checkKnownIssueSections(input.body).errors, 'knownIssueSections'],
    [checkIssueSummary(input.body).errors, 'issueSummary'],
    [checkRationaleNamesDocs(input.body, input.trackedFiles).errors, 'rationaleNamesDocs'],
    [checkDataSources(input.body, input.trackedFiles ?? []).errors, 'dataSources'],
    [checkSurfaceGlobsResolve(input.body, input.resolvesToFile).errors, 'surfaceGlobsResolve'],
    [checkPartsCiteDefinedObjectives(input.body).errors, 'partsCiteObjectives'],
    [checkEdgeIdsWholeNumbers(input.body).errors, 'edgeIdsWholeNumbers'],
    [selfEdgeFindings(input), 'selfEdge'],
    [checkEdgesInBackticks(input.body).errors, 'edgesInBackticks'],
    [checkEdgeSpansOpenTheField(input.body).errors, 'edgeSpansOpenTheField'],
    [
      checkDocsWithinSurface(input.body, input.issueNumber, input.briefSectionsSinceIssue, input.trackedFiles).errors,
      'docsWithinSurface'
    ],
    [checkSurfaceExcludesBoundDoc(input.body, input.docOwnersContent).errors, 'surfaceExcludesBoundDoc'],
    [checkDocAckNeedsExternalPointer(input.body, input.docOwnersContent).errors, 'docAckNeedsExternalPointer'],
    [
      checkRationaleSurfaceCoverage(input.body, input.issueNumber, input.briefSectionsSinceIssue).errors,
      'rationaleSurfaceCoverage'
    ],
    [checkObjectivesRespectBoundary(input.body).errors, 'objectivesRespectBoundary'],
    [checkNoForeignTaskOwnership(input.body).errors, 'noForeignTaskOwnership'],
    [checkProseAllowsBeyondSurfaceEdit(input.body).errors, 'proseAllowsBeyondSurfaceEdit'],
    [checkPartsCoverageAndSequence(input.body).errors, 'partsCoverageAndSequence'],
    [
      checkIntroducedCommandsCovered(input.body, input.commandReference, input.existsInTree).errors,
      'introducedCommands'
    ],
    [
      checkIntroducedConfigKeysCovered(input.body, input.configReference, input.existsInTree).errors,
      'introducedConfigKeys'
    ],
    [checkSchemaAndConfigSplit(input.body, CONFIG_SCHEMA_SOURCE_FILES).errors, 'schemaAndItsUse'],
    [importerRule.errors, 'pinnedFileImporters'],
    [checkGeneratedArtifactsCovered(input.body, input.generatedArtifacts ?? []).errors, 'generatedArtifacts'],
    [checkPinnedFileChecksDecided(input.body, input.pinnedFileChecks ?? []).errors, 'pinnedFileChecks'],
    [checkNewTestFilesCoverShards(input.body, input.trackedFiles ?? []).errors, 'newTestFilesCoverShards'],
    [checkNewLoopFilesCoverInvariantMap(input.body, input.trackedFiles ?? []).errors, 'newLoopFilesCoverInvariantMap'],
    [checkTestPlanDeveloperRunnable(input.body, input.commandReference).errors, 'testPlanDeveloperRunnable'],
    [checkTestPlanProof(input.body).errors, 'testPlanProof'],
    [checkDocumentationPathsExist(input.body, input.readFile).errors, 'documentationPathsExist'],
    [checkDocumentationSourcesDeliverable(input.body).errors, 'documentationSourcesDeliverable'],
    [checkIssuePremises(input.body, input.readFile).errors, 'issuePremises'],
    [checkPremiseDependencyDeclared(input.body, findTrancheSlug(input.labels)).errors, 'premiseDependencyDeclared'],
    [checkBoundaryClaimsNeedPremise(input.body).errors, 'boundaryClaimsNeedPremise'],
    [checkConditionWordsNeedPremise(input.body).errors, 'conditionWordsNeedPremise'],
    [checkProsePathsExist(input.body, input.trackedFiles ?? []).errors, 'prosePathsExist'],
    [checkQuotedCommandsExist(input.body, input.commandReference).errors, 'quotedCommandsExist'],
    [
      checkCrossTaskValuesPinned(input.body, input.existsInTree, findTrancheSlug(input.labels)).errors,
      'crossTaskValuesPinned'
    ]
  ]
  const errors: CheckError[] = []
  const graded = input.light === true ? findings.filter(([, kind]) => LIGHT_ISSUE_CONTENT_KINDS.has(kind)) : findings
  for (const [messages, kind] of graded) {
    const instruction = ISSUE_CONTENT_RECOVERY[kind].replace('{cmd}', input.retryCommand)
    for (const message of messages) {
      errors.push(makeCheckError(CHECK_ISSUE_CONTENT, message, nameTheFix(message, instruction)))
    }
  }

  for (const message of importerRule.warnings ?? []) {
    errors.push(
      makeCheckError(
        CHECK_ISSUE_CONTENT,
        message,
        "No action required for this edit — name the importer in the Boundary's `Out:` clause or add its directory glob to `in:` through the Planner when the plan is next revised.",
        'warning'
      )
    )
  }

  if (input.probeDocumentation !== undefined && input.light !== true) {
    const readable = checkDocumentationReadable(input.body, input.probeDocumentation)
    const instruction = ISSUE_CONTENT_RECOVERY.documentationReadable.replace('{cmd}', input.retryCommand)
    for (const message of readable.errors) {
      errors.push(makeCheckError(CHECK_ISSUE_CONTENT, message, nameTheFix(message, instruction)))
    }
    for (const message of readable.warnings) {
      errors.push(
        makeCheckError(
          CHECK_ISSUE_CONTENT,
          message,
          'No action required if the source is public — the check could not reach it, so planning offline still works.',
          'warning'
        )
      )
    }
  }

  // The file-level collision gate emits findings at BOTH severities from one
  // comparison, which the uniform loop above cannot express: a refusal blocks
  // the write, a warning is printed and the Issue is accepted.
  if (input.collisionPeers !== null) {
    const collisionInstruction = ISSUE_CONTENT_RECOVERY.fileCollision.replace('{cmd}', input.retryCommand)
    const collisions = checkFileCollisions(
      {
        ref: input.subjectRef,
        files: input.subjectFiles,
        conflictsWith: subjectDeps.conflictsWith,
        ...(input.subjectTranche !== undefined && input.subjectTaskId !== undefined
          ? { tranche: input.subjectTranche, taskId: input.subjectTaskId }
          : {})
      },
      input.collisionPeers.peers,
      input.collisionThreshold
    )
    const unreadableNote = input.subjectTitleUnreadable
      ? " This task's own title could not be read, so a `Conflicts-with` edge naming a sibling by its task number could not be matched."
      : ''
    for (const refusal of collisions.refusals) {
      const message = refusal + unreadableNote
      errors.push(makeCheckError(CHECK_ISSUE_CONTENT, message, nameTheFix(message, collisionInstruction)))
    }
    for (const message of collisions.warnings) {
      errors.push(
        makeCheckError(
          CHECK_ISSUE_CONTENT,
          message,
          'No action required — the two tasks run in parallel; whichever pull request merges second resolves the overlap.',
          'warning'
        )
      )
    }
    if (input.collisionPeers.capHit) {
      errors.push(
        makeCheckError(
          CHECK_ISSUE_CONTENT,
          `issue-validation file collision: only the first ${MAX_COLLISION_PULL_REQUESTS} open pull requests were read, so a collision with an older open pull request would not have been seen.`,
          'Close or merge stale open pull requests, or check the older ones by hand, if this repository routinely keeps more open at once than the gate reads.',
          'warning'
        )
      )
    }
  }

  return errors
}

// ---------------------------------------------------------------------------
// The validated `task_issue_edit` write path — extracted verbatim
// out of `commands/issue.ts` so a second command (`task_objectives_edit`)
// can drive the same validated write without importing another command file
// (`commands/*.ts` never imports `commands/*.ts` — shared logic lives here).
// `issueEditCommand` itself now calls `writeValidatedIssueEdit`; behaviour is
// unchanged, its tests stay green.
// ---------------------------------------------------------------------------

/**
 * Runs the `gh` write. `quiet` (default `false`) skips the stdout/JSON print
 * of the URL `gh` returns — for a caller that goes on to print its OWN,
 * more specific URL (`task_objectives_edit` prints its comment's url, never
 * the plain issue-edit url the underlying write also produces).
 */
export function runGhWriteOutcome(
  ghCmd: string[],
  ghArgs: string[],
  bodyResult: BodyResult | null
): { ok: true; url: string } | { ok: false; errors: CheckError[]; cause: unknown } {
  const { finalArgs, cleanup } = resolveShippableArgs(ghArgs, bodyResult)
  try {
    const out = execFileSync('gh', [...ghCmd, ...finalArgs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const url = out.trim()
    recordForgeWritten({ action: ghWriteAction(ghCmd), target: url || UNKNOWN_WRITE_TARGET })
    return { ok: true, url }
  } catch (cause) {
    const failure = cause as { stderr?: string; status?: number | null; signal?: string | null; code?: string } | null
    const reason =
      failure?.stderr?.trim() ||
      failure?.code ||
      failure?.signal ||
      (failure?.status != null ? `exit status ${failure.status}` : 'no error detail was returned')
    const message = `The forge write failed: ${reason}`
    return {
      ok: false,
      cause: new Error(message),
      errors: [makeCheckError('forge-write', message, 'Address the reason the forge gave, then re-run the command.')]
    }
  } finally {
    cleanup()
  }
}

export function runGhWrite(
  ghCmd: string[],
  ghArgs: string[],
  bodyResult: BodyResult | null,
  json: boolean,
  quiet = false
): void {
  const r = runGhWriteOutcome(ghCmd, ghArgs, bodyResult)
  if (!r.ok) throw r.cause
  if (quiet) return
  const url = r.url
  if (json) printJson({ validated: true, written: true, url })
  else if (url) process.stdout.write(`${url}\n`)
}

/**
 * Fetches the target Issue's actual current labels from the forge. `edit`
 * invocations don't re-pass `--label`, so argv says nothing about whether the
 * target is a task Issue — the forge is the only truthful source. A
 * failed fetch is a HARD refusal, never treated as "no tranche label".
 */
export function fetchForgeLabelsOutcome(
  issueRef: string,
  retryCommand: string
): { labels: string[] } | { errors: CheckError[] } {
  let out: string
  try {
    out = execFileSync('gh', ['issue', 'view', issueRef, '--json', 'labels'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch {
    return {
      errors: [
        makeCheckError(
          'forge-fetch',
          `Could not fetch Issue ${issueRef}'s labels from the forge (\`gh issue view\`) — the rationale gate cannot decide whether it applies.`,
          `Check \`gh auth status\` and network, then re-run \`${retryCommand}\`. The edit is refused rather than passed through unvalidated.`
        )
      ]
    }
  }
  try {
    return { labels: (JSON.parse(out) as { labels: Array<{ name: string }> }).labels.map((l) => l.name) }
  } catch {
    return {
      errors: [
        makeCheckError(
          'forge-fetch',
          `Could not parse \`gh issue view ${issueRef} --json labels\` output.`,
          `Re-run \`${retryCommand}\`; the edit is refused rather than passed through unvalidated.`
        )
      ]
    }
  }
}

export function fetchForgeLabels(issueRef: string, retryCommand: string): string[] {
  const r = fetchForgeLabelsOutcome(issueRef, retryCommand)
  if ('errors' in r) refuse(r.errors)
  return r.labels
}

/**
 * Fetches an Issue's current body plus its comments in one round trip — O3
 * needs the pre-edit body (to detect a frozen-brief section change) and the
 * comment list (to resolve the newest frozen brief, if any, via
 * `resolveNewestFrozenBrief`). A failed fetch is a HARD refusal, same
 * posture as `fetchForgeLabels` — a `gh` hiccup here must not silently
 * degrade to "no frozen brief", which would let a locked-section edit
 * through unrefused.
 */
/** `FrozenBriefCandidate` plus the comment's own URL — so a caller resolving the newest frozen brief can name it (`ResolvedFrozenBrief<C>` carries every field of `C` through unchanged). */
export type FrozenBriefCandidateWithUrl = FrozenBriefCandidate & { url: string }

export function fetchForgeIssueContext(
  issueRef: string,
  retryCommand: string
): { body: string; comments: FrozenBriefCandidateWithUrl[] } {
  try {
    const body = readIssueBody(issueRef)
    const comments = readIssueComments(issueRef)
    return { body, comments: comments.map((c) => ({ body: c.body, url: c.url, author: c.author?.login ?? null })) }
  } catch (err) {
    if (isForgeReadOversize(err)) {
      refuse([
        makeCheckError(
          'forge-fetch',
          `${err.message} The frozen-brief gate cannot decide whether it applies.`,
          "Trim the Issue's comments, then re-run the command. The edit is refused rather than passed through unvalidated."
        )
      ])
    }
    if (!(err instanceof SyntaxError)) {
      refuse([
        makeCheckError(
          'forge-fetch',
          `Could not fetch Issue ${issueRef}'s body/comments from the forge (\`gh issue view\`) — the frozen-brief gate cannot decide whether it applies: ${(err as Error).message}`,
          `Check \`gh auth status\` and network, then re-run \`${retryCommand}\`. The edit is refused rather than passed through unvalidated.`
        )
      ])
    }
    refuse([
      makeCheckError(
        'forge-fetch',
        `Could not parse \`gh issue view ${issueRef} --json body,comments\` output.`,
        `Re-run \`${retryCommand}\`; the edit is refused rather than passed through unvalidated.`
      )
    ])
  }
}

/**
 * **O3 — refuses a `task_issue_edit` that changes `## Objectives`, `## Surface`,
 * or `## Parts` on a task Issue whose brief is already frozen.** Fetches the
 * live pre-edit body and comment list, resolves the newest principal-authored
 * frozen brief (if any — dormant when none exists, the same
 * seam-is-dormant-when-absent posture this file uses elsewhere), and compares
 * the pre-edit body against `newBody` via `frozenSectionsChanged` (never
 * against the frozen comment's own rendered text — see that function's own
 * doc comment for why). Names the frozen comment's URL,
 * `task_objectives_edit` as the sanctioned path for an Objectives change and
 * `task_documentation_edit` for a Documentation change; `## Surface`/`## Parts`
 * have no self-serve edit path once frozen.
 *
 * `skipCheck`, when true, is `task_objectives_edit`'s own escape hatch: that
 * command IS the sanctioned way to change `## Objectives` on a frozen task
 * (its own write goes through `writeValidatedIssueEdit`, below), and it posts
 * its own superseding `vinaya:brief:v<k+1>` comment after writing — this
 * gate must not refuse the very command it names as the sanctioned escape.
 *
 * `frozenSectionChangeOutcome` is the returning form: the refusal findings, or
 * `[]` when the edit may proceed. The two forge reads beneath it still refuse
 * internally, so only those two calls run inside a narrow capture scope; the
 * frozen-section decision itself returns its finding directly.
 */
export function frozenSectionChangeOutcome(
  issueRef: string,
  newBody: string | null,
  retryCommand: string,
  skipCheck = false,
  readContext: (
    issueRef: string,
    retryCommand: string
  ) => { body: string; comments: FrozenBriefCandidateWithUrl[] } = fetchForgeIssueContext,
  readAllowlist: (check: string, retryCommand: string) => string[] = resolvePrincipalsOrRefuse
): CheckError[] {
  if (skipCheck || newBody === null) return []
  const read = captureRefusalSync(() => ({
    context: readContext(issueRef, retryCommand),
    allowlist: readAllowlist('issue-frozen-brief', retryCommand)
  }))
  if (!read.ok) return read.errors
  const { context, allowlist } = read.value
  const frozen = resolveNewestFrozenBrief(context.comments, allowlist)
  if (frozen === null) {
    // Not frozen yet: `## Objectives` stays tied to the newest objectives-edit comment, if any.
    const refusal = objectivesEditCommentRefusal(
      context.body,
      newBody,
      context.comments,
      allowlist,
      objectivesVersionMarkerPrefixes()
    )
    if (refusal === null) return []
    return [
      makeCheckError(
        'issue-objectives-edit',
        refusal,
        `Use \`task_objectives_edit\` for the Objectives change, or revert \`## Objectives\` in the body, then re-run \`${retryCommand}\`.`
      )
    ]
  }
  const changed = frozenSectionsChanged(context.body, newBody)
  if (changed.length === 0) return []
  const sections = changed.map((s) => `\`## ${s}\``).join(', ')
  return [
    makeCheckError(
      'issue-frozen-brief',
      `This task Issue's brief is already frozen — the frozen comment is at ${frozen.url}. This edit changes ${sections}, which is locked once frozen. Use \`task_objectives_edit\` for an Objectives change and \`task_documentation_edit\` for a Documentation change; \`## Surface\`/\`## Parts\` have no self-serve edit path once frozen — escalate to the Planner to supersede the frozen brief.`,
      `Revert the ${sections} change(s) in the body, or use \`task_objectives_edit\` for an Objectives change or \`task_documentation_edit\` for a Documentation change, then re-run \`${retryCommand}\`.`
    )
  ]
}

export function refuseFrozenSectionChange(
  issueRef: string,
  newBody: string | null,
  retryCommand: string,
  skipCheck = false
): void {
  const errors = frozenSectionChangeOutcome(issueRef, newBody, retryCommand, skipCheck)
  if (errors.length > 0) refuse(errors)
}

/**
 * The Issue number `task_issue_edit`'s target ref names, for `checkIssueObjectives`'s
 * `OBJECTIVES_SINCE_ISSUE` cutover. `edit` targets a REAL, already-existing
 * Issue, so unlike `create`'s genuinely-unknown-until-write number, `null`
 * here means only "this ref's shape carried no digits" — the Issue itself
 * has a number regardless of how the caller spelled the ref. Parses the
 * TRAILING digits so both a bare `123` and a URL (`.../issues/123`) resolve
 * to the real number; only a ref with no digits at all (should never happen
 * in practice — `fetchForgeLabels` already resolved this same ref against
 * the forge before this is called) falls through to `null`, and even then
 * `checkIssueObjectives` treats that fail-closed, never as license to skip.
 */
export function parseIssueNumberFromRef(ref: string): number | null {
  const m = /(\d+)\s*$/.exec(ref.trim())
  return m ? Number.parseInt(m[1] as string, 10) : null
}

/**
 * Runs the task-Issue brief-schema gate for a body whose applicability was
 * already decided from the labels. Non-task Issues never reach here — they
 * pass through unvalidated, exactly like `open-issue.ts`.
 *
 * Two stages, same order as `open-issue.ts`: the config-driven presence gate
 * (rationale fields exist, etc.) refuses first with its own findings; only
 * once it passes does the unconditional content gate (blast-radius scope,
 * no-brief-content, rationale-names-docs) run. `labels` feeds
 * `checkBlastRadiusScope`; `sharedPackages`/`projectPaths` are resolved from
 * the adopter repo on disk, not threaded through from argv.
 */
/** How `validateTaskIssue` resolves the Issue's target Milestone, which the bare task-number edge check reads — an edit reads the Issue's own current Milestone from the forge; a create has none yet, so `resolveMilestoneTitleForCreate` reads an explicit `--milestone` flag or, absent one, the same label-driven auto-attach target `resolveMilestoneAttachArgs` itself resolves at write time. */
export type MilestoneSource =
  | { kind: 'edit'; issueRef: string; ghArgs?: string[] }
  | { kind: 'create'; ghArgs: string[] }

/** Extracts `--milestone`/`-m`'s value from argv, or `null` if absent — the value half of `hasExplicitMilestoneFlag`'s presence check. */
function extractMilestoneFlagValue(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (a === '--milestone' || a === '-m') return args[i + 1] ?? null
    if (a.startsWith('--milestone=')) return a.slice('--milestone='.length)
  }
  return null
}

/** The live Milestone read, with a failed read told apart from an Issue that has none — `{ ok: false }` is a lookup failure, never "unset". */
export type IssueMilestoneRead = { ok: true; title: string | null } | { ok: false }

/** `gh`'s default output buffer for one field of an Issue. */
const ISSUE_FIELD_MAX_BYTES = 1024 * 1024

/** Reads the subject Issue's live Milestone from the forge; a read that gets no answer is repeated, a fetch or parse failure is `{ ok: false }`, a missing Milestone is `{ ok: true, title: null }`. */
export function readIssueMilestoneFromForge(
  issueRef: string,
  runner: ForgeRunner = ghRunner,
  wait?: (ms: number) => void
): IssueMilestoneRead {
  try {
    const out = repeatUnansweredSync(
      () => runner(['issue', 'view', issueRef, '--json', 'milestone'], ISSUE_FIELD_MAX_BYTES),
      wait
    )
    const parsed = JSON.parse(out) as { milestone: { title: string } | null }
    return { ok: true, title: parsed.milestone?.title ?? null }
  } catch {
    return { ok: false }
  }
}

/**
 * The repository's Milestone list, every page, fetched with piped standard error —
 * `null` on any fetch or parse failure of any page. Piped deliberately, rather than
 * reusing `findMilestoneAttachTargetForSlug`: that helper's underlying `gh
 * api` call inherits the real `gh` stderr straight through to THIS process's
 * own stderr (Node's `execFileSync` default), bypassing the caller's
 * try/catch entirely, so a raw `gh` error line (e.g. no git remote in a test
 * fixture) would land on the same stderr stream every reader parses as one
 * `CheckError` JSON per line, tripping `malformed`. Handed to the pure
 * `resolveMilestoneAttachTarget` matcher by each caller.
 */
function fetchForgeMilestoneList(): Array<{
  number: number
  title: string
  description: string | null
  state: 'open' | 'closed'
}> | null {
  try {
    return ghApiGetAllPages<{
      number: number
      title: string
      description: string | null
      state: 'open' | 'closed'
    }>('repos/{owner}/{repo}/milestones?state=all', (args) =>
      execFileSync('gh', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        // A page of a hundred Milestones with long descriptions can pass the 1 MB default.
        maxBuffer: 16 * 1024 * 1024
      })
    )
  } catch {
    return null
  }
}

/** The title of the open Milestone a task Issue's tranche label resolves to, or `null` when the labels name no tranche, no open Milestone matches, or the lookup fails. */
function resolveLabelMilestoneFromForge(labels: string[]): string | null {
  if (!isTaskIssueLabelSet(labels)) return null
  const slug = findTrancheSlug(labels)
  if (!slug) return null
  const milestones = fetchForgeMilestoneList()
  if (milestones === null) return null
  const target = resolveMilestoneAttachTarget(milestones, slug)
  return target ? target.title : null
}

/**
 * The Milestone source for `task_issue_create`: an explicit `--milestone`/`-m`
 * flag wins outright; absent that, mirrors `resolveMilestoneAttachArgs`'s own
 * label-driven auto-attach lookup so the common create workflow (a tranche
 * label, no explicit flag) still resolves a real target instead of leaving
 * the Milestone unknown.
 *
 * Reading only the explicit flag is not enough: a normal
 * `task_issue_create --label vinaya/tranche:<slug>` — the label-driven
 * auto-attach path `resolveMilestoneAttachArgs` itself resolves at write
 * time — would leave `milestoneTitle` `null` and the overlap check dead on
 * `create` in the common case. Same fail-open-to-dormant posture as
 * `resolveMilestoneAttachArgs`: a lookup failure degrades to "no Milestone
 * known" rather than refusing a create over a `gh api` hiccup.
 */
function resolveMilestoneTitleForCreate(ghArgs: string[], labels: string[]): string | null {
  const explicit = extractMilestoneFlagValue(ghArgs)
  if (explicit !== null) return explicit
  if (!isTaskIssueLabelSet(labels)) return null
  const slug = findTrancheSlug(labels)
  if (!slug) return null
  return resolveLabelMilestoneFromForge(labels)
}

/**
 * How many open pull requests the collision gate reads changed files for.
 * A busy repository must never make `task_issue_create` crawl, and the
 * forge charges per pull request for a file list however it is asked for, so
 * the read is bounded rather than exhaustive; when the bound is reached the
 * gate says so in its own output instead of silently grading a subset.
 */
export const MAX_COLLISION_PULL_REQUESTS = 50

/** The most open Issues the collision read lists; a repository holding more is read only this far. */
export const MAX_COLLISION_ISSUES = 2000

/**
 * Which peers a collision run compares against. `task_issue_create`/`task_issue_edit`
 * compare against both open task Issues and open pull requests; a dispatch
 * compares against open pull requests only — by then every other task Issue
 * is a plan, not work in flight, and the question the dispatch is asking is
 * narrower: is anyone editing these files RIGHT NOW.
 */
export type CollisionScope = 'issues-and-pull-requests' | 'pull-requests'

export type CollisionPeers = {
  peers: TaskFileFacts[]
  /** The pull request listing hit its cap. */
  capHit: boolean
  /** Every number the two listings show as open: Issues, pull requests and the Issues those close. */
  open?: number[]
  /** The Issue listing hit its own cap, `MAX_COLLISION_ISSUES`. */
  issueCapHit?: boolean
}
export type FetchCollisionPeersResult = { ok: true; value: CollisionPeers } | { ok: false; error: CheckError }

/** One open Issue, exactly as `gh issue list --json number,body,labels` returns it. */
export type OpenIssueRow = { number: number; body: string; labels: Array<{ name: string }>; title?: string }

/** The task number a task Issue's title carries, or `undefined` when it is not task-shaped. */
function taskNumberOfTitle(title: string): string | undefined {
  const id = TITLE_PATTERN.exec(title)?.[2]?.trim()
  return id === undefined || id === '' ? undefined : id
}
/** One open pull request, exactly as `gh pr list --json number,files,closingIssuesReferences,headRefName,body,author` returns it. */
export type OpenPullRow = {
  number: number
  files: Array<{ path: string }>
  closingIssuesReferences: Array<{ number: number }>
  headRefName: string
  body: string
  author: { login: string } | null
}

/**
 * A task Issue body's own pinned files, resolved to real tracked paths —
 * `extractBoundaryFilePaths` over the Boundary field, then
 * `resolveBoundaryPaths` against a `git ls-files` snapshot. Both are the
 * renderer's own functions (`brief-render.ts` and `brief-assembly.ts`
 * respectively, the pair that builds a brief's own §4 file list), so what the
 * collision gate calls "this task's files" is by construction the same set
 * the frozen brief will pin — never a second parser of the same prose.
 */
export function pinnedFilesOf(body: string, allTrackedFiles: string[]): string[] {
  return resolveBoundaryPaths(extractBoundaryFilePaths(parseRationaleFields(body).boundary ?? ''), allTrackedFiles)
}

/**
 * Every open task Issue in the repository and/or every open pull request,
 * reduced to `TaskFileFacts`. Repo-wide for Issues, never scoped to one
 * Milestone: a file-level collision is a collision whatever Milestone the
 * other task sits in — two tranches editing the same four files collide
 * exactly as hard as two tasks in one.
 *
 * In `pull-requests` scope no Issue row becomes a peer at all: at dispatch
 * the other open task Issues are plans, not edits, and serializing against a
 * plan that may never be dispatched costs a whole task for nothing.
 *
 * An open pull request carries no rationale of its own, so its `conflictsWith`
 * is filled from the task Issue it closes — which is why the Issue listing is
 * still read in both scopes, and only its use as a peer differs. The subject's
 * OWN pull request is dropped, never compared against itself — recognised by
 * its closing reference, its task branch name, or a `Closes #<n>` line in its
 * body, since the forge can return the closing list empty even when the body
 * names the Issue.
 *
 * Pure over two already-fetched listings, so the scope rule, the
 * self-exclusion and the pull-request-to-Issue mapping are all testable
 * without a forge; `fetchCollisionPeers` below adds nothing but the two `gh`
 * calls, and a fetch or parse failure there is a RETURNED finding, never a
 * `refuse()` from inside it, because a `gh` hiccup must not erase the
 * findings the caller has already collected.
 */
/**
 * The task Issue number a task branch names, or null if the branch is not a
 * dispatched task branch. Both dispatched forms end in the Issue number —
 * `task/issue-<n>` (an untranched task) and `task/<slug>/<n>` (a tranche's
 * nth task) — so the match is anchored to the end of the string, and `\d+` is
 * greedy: it consumes the whole trailing run, so a longer branch number is
 * read whole and never yields a shorter subject as a substring.
 */
function branchTaskIssueNumber(branch: string): number | null {
  const match = /^task\/(?:issue-|.+\/)(\d+)$/.exec(branch)
  return match ? Number(match[1]) : null
}

/**
 * Whether a pull-request body names `issue` in a GitHub closing line —
 * `Closes`, `Fixes` or `Resolves` (case-insensitive), then a hash and the
 * Issue number. The number capture is greedy, so it consumes the whole digit
 * run — a longer closing number compares whole and never substring-matches a
 * shorter subject.
 */
function bodyClosesIssue(body: string, issue: number): boolean {
  const closing = /\b(?:closes|fixes|resolves)\b\s*:?\s*#(\d+)/gi
  for (const match of body.matchAll(closing)) {
    if (Number(match[1]) === issue) return true
  }
  return false
}

export function buildCollisionPeers(
  scope: CollisionScope,
  subjectIssueNumber: number | null,
  issues: OpenIssueRow[],
  pulls: OpenPullRow[],
  allTrackedFiles: string[],
  releaseActor: string | null
): TaskFileFacts[] {
  const conflictsByIssue = new Map<number, string[]>()
  const namesByIssue = new Map<number, { tranche?: string; taskId?: string }>()
  const peers: TaskFileFacts[] = []

  for (const issue of issues) {
    const labels = issue.labels.map((l) => l.name)
    if (!isTaskIssueLabelSet(labels) && !isTaskIssueBodyShaped(issue.body)) continue
    conflictsByIssue.set(issue.number, parseRationaleDeps(issue.body).conflictsWith)
    // A peer is named by its task number only inside its own tranche: both the
    // tranche label and a task-shaped title must be present.
    const tranche = findTrancheSlug(labels) ?? undefined
    const taskId = tranche !== undefined && issue.title !== undefined ? taskNumberOfTitle(issue.title) : undefined
    const names = tranche !== undefined && taskId !== undefined ? { tranche, taskId } : {}
    namesByIssue.set(issue.number, names)
    if (scope !== 'issues-and-pull-requests') continue
    if (issue.number === subjectIssueNumber) continue
    const files = pinnedFilesOf(issue.body, allTrackedFiles)
    if (files.length === 0) continue
    peers.push({
      ref: String(issue.number),
      label: `task Issue #${issue.number}`,
      files,
      conflictsWith: conflictsByIssue.get(issue.number) ?? [],
      ...names
    })
  }

  for (const pull of pulls) {
    // The Changesets release pull request is regenerated on every push to the
    // default branch and is never a task to serialize against. It is
    // recognised by branch AND author: anyone can push a branch with the
    // release branch's name, so the branch alone never exempts a pull request.
    if (releaseActor !== null && isChangesetsReleasePr(pull.headRefName, pull.author?.login ?? null, releaseActor))
      continue
    const closes = pull.closingIssuesReferences[0]?.number ?? null
    // The subject's OWN pull request is never a peer of itself. The forge can
    // return an empty `closingIssuesReferences` even for a body that says
    // `Closes #<n>`, so a closing reference is only the first of three ways a
    // pull request can name the subject — its task branch (`task/issue-<n>`,
    // `task/<slug>/<n>`) and a `Closes/Fixes/Resolves #<n>` body line are the
    // other two. A pull request naming no subject Issue by any of the three is
    // compared exactly as before.
    if (
      subjectIssueNumber !== null &&
      (closes === subjectIssueNumber ||
        branchTaskIssueNumber(pull.headRefName) === subjectIssueNumber ||
        bodyClosesIssue(pull.body, subjectIssueNumber))
    )
      continue
    const files = pull.files.map((f) => f.path)
    if (files.length === 0) continue
    peers.push({
      ref: closes === null ? `pull/${pull.number}` : String(closes),
      label: closes === null ? `pull request #${pull.number}` : `pull request #${pull.number} (task Issue #${closes})`,
      files,
      conflictsWith: closes === null ? [] : (conflictsByIssue.get(closes) ?? []),
      ...(closes === null ? {} : (namesByIssue.get(closes) ?? {}))
    })
  }

  return peers
}

export function fetchCollisionPeers(
  scope: CollisionScope,
  subjectIssueNumber: number | null,
  allTrackedFiles: string[],
  retryCommand: string
): FetchCollisionPeersResult {
  const failed = (message: string): FetchCollisionPeersResult => ({
    ok: false,
    error: makeCheckError(
      'forge-fetch',
      message,
      `Check \`gh auth status\` and network, then re-run \`${retryCommand}\`. The write is refused rather than passed through unvalidated.`
    )
  })

  // Even in `pull-requests` scope the Issue listing is still read: an open
  // pull request carries no rationale of its own, so the `Conflicts-with`
  // edges that exempt it live on the Issue it closes.
  let issueOut: string
  try {
    issueOut = execFileSync(
      'gh',
      [
        'issue',
        'list',
        '--state',
        'open',
        '--json',
        'number,body,labels,title',
        '--limit',
        String(MAX_COLLISION_ISSUES)
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
  } catch (err) {
    return failed(
      `Could not list open Issues (\`gh issue list\`) to check pinned-file collisions: ${(err as Error).message}`
    )
  }
  let issues: OpenIssueRow[]
  try {
    issues = JSON.parse(issueOut)
  } catch {
    return failed('Could not parse `gh issue list --json number,body,labels,title` output.')
  }

  let prOut: string
  try {
    prOut = execFileSync(
      'gh',
      [
        'pr',
        'list',
        '--state',
        'open',
        '--json',
        'number,files,closingIssuesReferences,headRefName,body,author',
        '--limit',
        String(MAX_COLLISION_PULL_REQUESTS)
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
  } catch (err) {
    return failed(
      `Could not list open pull requests (\`gh pr list\`) to check pinned-file collisions: ${(err as Error).message}`
    )
  }
  let pulls: OpenPullRow[]
  try {
    pulls = JSON.parse(prOut)
  } catch {
    return failed(
      'Could not parse `gh pr list --json number,files,closingIssuesReferences,headRefName,body,author` output.'
    )
  }

  // The release actor is a forge read: resolved only when a listed pull
  // request sits on the release branch, so an ordinary listing makes none.
  const releaseActor = pulls.some((pull) => pull.headRefName === CHANGESET_RELEASE_BRANCH)
    ? resolveReleaseActor(loadTrustAnchorConfig())
    : null

  return {
    ok: true,
    value: {
      peers: buildCollisionPeers(scope, subjectIssueNumber, issues, pulls, allTrackedFiles, releaseActor),
      capHit: pulls.length >= MAX_COLLISION_PULL_REQUESTS,
      open: [
        ...new Set([
          ...issues.map((i) => i.number),
          ...pulls.flatMap((p) => [p.number, ...(p.closingIssuesReferences ?? []).map((c) => c.number)])
        ])
      ],
      issueCapHit: issues.length >= MAX_COLLISION_ISSUES
    }
  }
}

/**
 * Best-effort read of an Issue's CURRENT title from the forge — used only to
 * fill `validateRenderedBriefForIssue`'s render input when a `task_issue_edit`
 * carries no `--title` of its own (the common case: nobody re-passes
 * `--title` to change only a body). A failed fetch degrades to an empty
 * title, same dormant-on-failure posture `fetchForgeMilestoneBestEffort`
 * already takes here — the title is decorative in the rendered brief
 * (`brief-render.ts` never grades it), so a miss here costs cosmetics, never
 * a false gate result.
 */
export function fetchForgeTitleBestEffort(
  issueRef: string,
  runner: ForgeRunner = ghRunner,
  wait?: (ms: number) => void
): string {
  try {
    return repeatUnansweredSync(
      () => runner(['issue', 'view', issueRef, '--json', 'title', '--jq', '.title'], ISSUE_FIELD_MAX_BYTES),
      wait
    ).trim()
  } catch {
    return ''
  }
}

const CHECK_BRIEF_RENDER = 'brief-render'
const CHECK_BRIEF_SHAPE_PREWRITE = 'brief-shape'

/**
 * O2 — the two dispatch-blocker classes that name a task's OWN edges, not a
 * defect in the Issue being edited: an unmerged `Depends-on` or an open
 * `Conflicts-with` PR are facts about the state of the FORGE right now, not
 * about anything wrong with the brief this edit would render. `task run`
 * (`dispatch-task.ts`, unchanged by this task) still refuses on either —
 * this set exists ONLY to tell the write gate which of `renderBrief`'s
 * `missing` entries to report as informational rather than as a refusal of
 * the edit.
 */
const INFORMATIONAL_DISPATCH_BLOCKER_CLASSES: ReadonlySet<DispatchBlockerClass> = new Set([
  'depends-on-not-merged',
  'conflicts-with'
])

/**
 * **The write gate becomes the brief gate.** Renders the SAME twelve-section
 * brief `task brief`/`vinaya task brief` would produce from this draft —
 * never a second renderer, `assembleAndRenderBrief`/`assembleAndRenderBriefForIssue`
 * are the ones `apps/cli` already has, driven by an `override`/`bodyOverride`
 * escape hatch so each grades the bytes this write is ABOUT to send rather
 * than what is on the forge before it lands — then runs the SAME
 * `brief-shape` gate `pr create` applies (`checkBriefSections`,
 * `@attalabs/process-vinaya`) over the rendered text — never a second validator. A
 * body that would freeze into a brief `pr create` refuses is refused here
 * instead: `checkBriefSections`'s own error strings already name both the
 * section (`brief-validation <Section>: …`) and the rule that failed.
 *
 * **A tranche-labeled Issue renders through the tranche path — at create AND
 * edit.** An EDIT of an Issue already carrying a `vinaya/tranche:*` label has a
 * real Issue number to look up in its tranche's forge-derived task list
 * (`resolveTrancheTaskId`) — found, `assembleAndRenderBrief` renders it with
 * the drafted body substituted in. A tranche-labeled CREATE (`issueNumber ===
 * null`) has no Issue number yet to look up, so it is rendered as a DRAFT (O2)
 * — `assembleAndRenderBriefForIssue`'s draft sentinel plus the task id derived
 * from the `[slug] <n> — …` title — so the same premise-pin/Boundary/section
 * gates run when the Issue is CUT, not only when it is edited later. A backlog
 * Issue (no tranche label at all) always renders through
 * `assembleAndRenderBriefForIssue`, as before.
 *
 * **Freshness is a dispatch-time gate, not this one.** Every render here passes
 * `skipFreshness`: a Planner may cut or edit Issues from a checkout that is
 * behind the remote default branch, and a plan-time write gate must not refuse
 * them for that — the fast-forward/staleness checks stay where `task run`
 * enforces them.
 *
 * **When the render cannot run, it SKIPS with a reason (O3), never a silent
 * pass.** `canRenderBriefFromHere()` false (no template on disk, no resolvable
 * owner/repo, or not inside a git work tree), a tranche create whose title
 * yields no task id, or a tranche edit whose Issue is not yet in the derived
 * task list all return a `skipped` reason and no findings — the caller surfaces
 * that reason rather than printing a plan-time pass for a render that never
 * happened. A real `vinaya` invocation inside a cloned repo always renders.
 *
 * **A task list that cannot be read is not a skip by default.** The edit's
 * lookup learned nothing, so it refuses with the read's reason and the step to
 * run again, unless the caller asks to `skip` (`onUnreadTaskList`).
 *
 * No partition-by-rollout (`partitionBriefErrorsByRollout`): a pre-write
 * gate has no PR number to grandfather against, and `partitionBriefErrorsByRollout`'s
 * own contract treats `prNumber === null` as NOT grandfathered — every
 * finding here is blocking, the same fail-closed posture that contract
 * documents.
 *
 * **O1 — returns findings, never refuses.** Used to call `refuse()` directly
 * (twice — once for a render gap, once for `checkBriefSections`'s own
 * findings), which stopped `validateTaskIssue` from ever reaching its later
 * groups. Returns every finding (and any skip reason) instead so the caller can
 * fold this group's findings into the SAME union every other group
 * contributes to, and refuse once.
 */
/**
 * The plan-time brief-render gate's result: the findings it produced, and — when
 * the render did NOT run — the reason WHY (O3). A `skipped` reason is never a
 * finding: it never refuses, never inflates a finding count, and is surfaced
 * separately so the command that would otherwise print a clean pass reports the
 * skip and its cause instead of silently claiming a plan-time pass for a render
 * that never happened.
 */
export type RenderedBriefValidation = { errors: CheckError[]; skipped: string | null }

/** The `<n>` in a `[slug] <n> — …` task-Issue title, or `null` when it is not task-shaped — O2 derives a tranche create's task id from its title, since no Issue number exists yet. */
function taskIdFromTitle(title: string): string | null {
  return /^\[[a-z0-9._-]+\]\s+(\S+)\s+—/.exec(title)?.[1] ?? null
}

/**
 * The tasks of a plan draft, handed to the plan-time render so a task's
 * `Depends-on` and `Conflicts-with` resolve inside the draft: a bare number
 * names the draft's task of that number, a `#<n>` a published Issue. A render
 * given one is always a tranche-draft render, whatever the Issue number.
 */
export type DraftRenderContext = { tasks: readonly { id: string; issue: number | null }[] }

/**
 * What the render gate does when a published task's tranche task list cannot be
 * read: `refuse` the change, or `skip` the check for a caller that writes no new
 * text of its own and builds the brief itself afterwards.
 */
export type UnreadTaskList = 'refuse' | 'skip'

export async function validateRenderedBriefForIssue(input: {
  issueNumber: number | null
  title: string
  body: string
  labels: string[]
  retryCommand: string
  draft?: DraftRenderContext
  /** What a failed read of the task list does; defaults to `refuse`. */
  onUnreadTaskList?: UnreadTaskList
  /** The reader of the task list; defaults to the live forge. */
  forgeReads?: Pick<TrancheForgeReads, 'tranche'>
}): Promise<RenderedBriefValidation> {
  const renderable = canRenderBriefFromHere()
  if (!renderable.ok) return { errors: [], skipped: renderable.reason }

  const trancheSlug = findTrancheSlug(input.labels)
  let rendered: AssembleAndRenderBriefResult
  // A render with no real Issue number writes its `Closes` line with the
  // render's placeholder, which the brief frozen at start replaces with the
  // Issue's number; that line is the render's own, so it is not graded here.
  let unpublished = false
  // `premiseScope: 'none'` on EVERY branch below. These renders happen at plan
  // time, before the write lands, and premises at plan time belong to
  // `checkIssuePremises` on this same write: it reads the working tree and
  // omits the deferred ones (O1/O2). Asserting them here instead would refuse
  // the very write an `after #<n>:` deferral exists to allow — round 2's
  // review found exactly that — and would read the HEAD commit, which
  // `skipFreshness` leaves unpinned to the default branch. The render that
  // must assert every premise is the dispatch one (`dispatch-task.ts`), which
  // passes no scope and so gets `'all'`.
  if (trancheSlug !== null) {
    if (input.issueNumber === null || input.draft !== undefined) {
      // O2 — a tranche CREATE has no Issue number for the tranche path
      // (`assembleAndRenderBrief`) to look up yet, so render it as a DRAFT:
      // the draft sentinel `assembleAndRenderBriefForIssue` already uses for
      // backlog drafts, plus the task id derived from the `[slug] <n> — …`
      // title, so the very same premise-pin/Boundary/section gates dispatch
      // applies run when the Issue is CREATED, not only when it is edited later.
      const taskId = taskIdFromTitle(input.title)
      if (taskId === null) {
        return {
          errors: [],
          skipped: `the tranche task title \`${input.title}\` is not \`[${trancheSlug}] <n> — …\`-shaped, so its task id could not be derived to render a draft brief`
        }
      }
      unpublished = true
      rendered = await assembleAndRenderBriefForIssue(
        DRAFT_ISSUE_SENTINEL,
        { title: input.title, body: input.body, labels: input.labels },
        {
          skipFreshness: true,
          premiseScope: 'none',
          trancheDraft: {
            slug: trancheSlug,
            taskId,
            ...(input.draft !== undefined ? { tasks: input.draft.tasks } : {})
          }
        }
      )
    } else {
      let taskId: string | null
      try {
        taskId = await resolveTrancheTaskId(trancheSlug, input.issueNumber, input.forgeReads)
      } catch (err) {
        // A failed command's message spans lines; a finding is printed as one.
        const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim()
        const unread = `the task list of tranche \`${trancheSlug}\` could not be read from the code host (${reason})`
        if (input.onUnreadTaskList === 'skip') {
          return {
            errors: [],
            skipped: `${unread}, so the brief of Issue #${input.issueNumber} could not be rendered to grade it`
          }
        }
        const message = `brief-render: ${unread}, so this change to Issue #${input.issueNumber} could not be graded. Run the same step again.`
        return {
          errors: [
            makeCheckError(
              CHECK_BRIEF_RENDER,
              message,
              nameTheFix(message, `Run the same step again: \`${input.retryCommand}\`.`)
            )
          ],
          skipped: null
        }
      }
      if (taskId === null) {
        return {
          errors: [],
          skipped: `Issue #${input.issueNumber} is not yet in tranche \`${trancheSlug}\`'s forge-derived task list, so its brief could not be rendered to grade this edit`
        }
      }
      // Plan-time render: `skipFreshness` — a Planner may edit from a checkout
      // that is behind the remote default branch; freshness is a dispatch-time
      // gate, not this one.
      rendered = await assembleAndRenderBrief(trancheSlug, taskId, undefined, input.body, {
        skipFreshness: true,
        premiseScope: 'none'
      })
    }
  } else {
    unpublished = input.issueNumber === null
    rendered = await assembleAndRenderBriefForIssue(
      input.issueNumber ?? DRAFT_ISSUE_SENTINEL,
      {
        title: input.title,
        body: input.body,
        labels: input.labels
      },
      { skipFreshness: true, premiseScope: 'none' }
    )
  }
  if (!rendered.ok) {
    // O2 — a `missing` entry that came out of a dispatch-blocker class this
    // gate treats as informational (see `INFORMATIONAL_DISPATCH_BLOCKER_CLASSES`)
    // is reported as a `warning`-severity finding, never one that refuses the
    // edit: `checkDispatchReadiness`'s own blocker messages are exactly what
    // `renderBrief` copied verbatim into `missing` (`gate.blockers` is
    // `blockerDetails.map(b => b.message)`), so an exact-string match against
    // `dispatchBlockerDetails` recovers the classification `missing` itself
    // dropped, with no second call to `checkDispatchReadiness`.
    const informationalMessages = new Set(
      (rendered.dispatchBlockerDetails ?? [])
        .filter((b) => INFORMATIONAL_DISPATCH_BLOCKER_CLASSES.has(b.class))
        .map((b) => b.message)
    )
    return {
      errors: rendered.missing.map((m) =>
        makeCheckError(
          CHECK_BRIEF_RENDER,
          `brief-render: ${m}`,
          // An informational blocker is a wait, not a refusal: the edit is
          // accepted and the task starts once the named edge clears.
          informationalMessages.has(m)
            ? `Waiting, not refused: \`${`brief-render: ${m}`}\` — this task starts once the dependency it names merges (or the conflicting work closes); nothing in the Issue needs fixing.`
            : nameTheFix(
                `brief-render: ${m}`,
                `Fix the named gap so this Issue renders a valid brief, then re-run \`${input.retryCommand}\`.`
              ),
          informationalMessages.has(m) ? 'warning' : 'error'
        )
      ),
      skipped: null
    }
  }

  const briefErrors = checkBriefSections(rendered.brief, readTierFromPrBody, {
    consumersOf: buildWorkspaceConsumersOf(),
    requireClosesN: !unpublished
  }).errors
  return {
    errors: briefErrors.map((e) =>
      makeCheckError(
        CHECK_BRIEF_SHAPE_PREWRITE,
        e,
        nameTheFix(
          e,
          `Fix the named section in the Issue body — as written it would freeze into a brief \`pr create\` refuses — then re-run \`${input.retryCommand}\`.`
        )
      )
    ),
    skipped: null
  }
}

/**
 * Test-only injection point (O1) — `collectTaskIssueErrors`'s last two
 * groups are the two that need live forge/filesystem/template state to run
 * for real (a rendered brief, a spawned registry check). Defaulted to the
 * real implementations everywhere except a test that wants to exercise the
 * union across all four groups without standing up that state.
 */
export type TaskIssueValidationDeps = {
  computeRenderedBriefErrors: typeof validateRenderedBriefForIssue
  runIssueChecks: typeof runIssueChecks
  /** The edited Issue's live Milestone; defaults to the forge read. */
  readIssueMilestone?: (issueRef: string) => IssueMilestoneRead
  /** The open Milestone the labels' tranche resolves to; defaults to the forge lookup. */
  resolveLabelMilestone?: (labels: string[]) => string | null
  /**
   * The tranche labels the Issues of a Milestone, named by its title, already
   * carry; defaults to the forge read the dispatch check uses. The gate reads
   * it once per run, and only when the body carries a bare task-number edge.
   */
  readMilestoneTranches?: (milestoneTitle: string) => Promise<MilestoneTranchesRead>
  /** The subject's live title, `null` when it cannot be read; omitted, it is read from the forge. */
  readTitle?: (issueRef: string) => string | null
  /**
   * The text of the Issue as it stands, for the importer rule: given, it is used as is (`null` ⇒ none);
   * omitted, an edit reads it through `readLiveBody` and a create has none.
   */
  liveBody?: string | null
  /** An edited Issue's live text, `null` when it cannot be read — no exemption then; defaults to the forge read. */
  readLiveBody?: (issueRef: string) => string | null
  /** The tasks of a plan not yet all published: a peer recorded here as a published Issue is named by its task number. */
  draftTasks?: DraftRenderContext['tasks']
  /** The open task Issues and pull requests the pinned-file collision gate compares against; omitted, they are read from the forge. */
  fetchPeers?: (
    scope: CollisionScope,
    subjectIssueNumber: number | null,
    allTrackedFiles: string[],
    retryCommand: string
  ) => FetchCollisionPeersResult
}

/** A Milestone's tranche labels, or why they could not be read — an unreadable Milestone is never a pass. */
export type MilestoneTranchesRead = { ok: true; tranches: string[] } | { ok: false; reason: string }

/**
 * Reads the tranches a Milestone holds through `tranchesAttachedToMilestone`,
 * the function the dispatch check reads them with. A title no Milestone
 * carries holds no tranche; a failed read says why.
 */
async function readMilestoneTranchesFromForge(milestoneTitle: string): Promise<MilestoneTranchesRead> {
  try {
    const repo = await resolveRepo(undefined, { quiet: true })
    if (repo === null) return { ok: false, reason: 'the repository could not be resolved' }
    const tracker = await repositoryTracker(`${repo.owner}/${repo.repo}`)
    const milestones = await tracker.listGroups()
    const found = milestones.find((m) => m.title === milestoneTitle)
    if (found === undefined) return { ok: true, tranches: [] }
    return { ok: true, tranches: await tranchesAttachedToMilestone(repo.owner, repo.repo, Number(found.ref), tracker) }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * A bare task-number edge is ambiguous once the Milestone's tranches — those
 * its Issues already carry, plus the Issue's own — number two or more. Refuses
 * every bare edge in one finding, with the message the dispatch check gives;
 * an unreadable Milestone is reported, never passed. Reads the Milestone only
 * when the body names a bare task number.
 */
async function bareEdgeFindings(
  body: string,
  labels: string[],
  milestoneTitle: string | null,
  read: (milestoneTitle: string) => Promise<MilestoneTranchesRead>
): Promise<CheckError[]> {
  if (milestoneTitle === null) return []
  const { dependsOn, conflictsWith } = parseRationaleDeps(body)
  const ids = [...dependsOn, ...conflictsWith]
  if (!ids.some((id) => classifyEdge(id)?.kind === 'task')) return []
  const milestone = await read(milestoneTitle)
  if (!milestone.ok) {
    return [
      makeCheckError(
        CHECK_ISSUE_CONTENT,
        `issue-validation edges: could not determine whether a bare edge id is ambiguous against Milestone "${milestoneTitle}" (${milestone.reason}).`,
        'Re-run the same command once the forge answers; a bare edge cannot be checked until then.'
      )
    ]
  }
  const own = findTrancheSlug(labels)
  const tranches = own !== null && !milestone.tranches.includes(own) ? [...milestone.tranches, own] : milestone.tranches
  try {
    requireTrancheQualifiedEdges(ids, tranches)
    return []
  } catch (e) {
    if (!(e instanceof AmbiguousBareEdgeError)) throw e
    return [
      makeCheckError(
        CHECK_ISSUE_CONTENT,
        e.message,
        'Write each named task as `<slug> <n>` — the tranche slug, a space, the task number — in the Dependency rationale, then re-run the same command.'
      )
    ]
  }
}

/** An edited Issue's live body, or `null` when the forge cannot give it — an unread Issue excuses nothing. A read that gets no answer is repeated first. */
export function readLiveIssueBody(
  issueRef: string,
  runner: ForgeRunner = ghRunner,
  wait?: (ms: number) => void
): string | null {
  try {
    return repeatUnansweredSync(() => readIssueBody(issueRef, `Issue ${issueRef}`, runner), wait)
  } catch {
    return null
  }
}

const defaultTaskIssueValidationDeps = {
  computeRenderedBriefErrors: validateRenderedBriefForIssue,
  runIssueChecks,
  readMilestoneTranches: readMilestoneTranchesFromForge,
  readIssueMilestone: readIssueMilestoneFromForge,
  resolveLabelMilestone: resolveLabelMilestoneFromForge
} satisfies TaskIssueValidationDeps

/**
 * **O1 — runs every gate group over the SAME body/title/labels and returns
 * the union of every finding, never refusing early.** Used to be four
 * separate refusal points (schema, content, rendered-brief-shape, registry),
 * each stopping `validateTaskIssue` before the next group ever ran — opening
 * one Issue with three independent defects cost three round-trips, one group
 * fixed per run, because each run only ever saw the ONE group it happened to
 * reach first. Every group below is independent of the others' outcome (none
 * needs a prior group to have PASSED to run — they all grade the same
 * already-buffered `body`/`title`/`labels`), so all four always run and
 * contribute to one combined list; `validateTaskIssue` refuses ONCE with
 * whatever that list holds.
 *
 * The one render (`deps.computeRenderedBriefErrors`) still happens exactly
 * once, not once per group — the brief-shape group's own findings come out
 * of that single render, same as before this change.
 */
export async function collectTaskIssueErrors(
  body: string,
  title: string | null,
  labels: string[],
  retryCommand: string,
  issueNumber: number | null,
  milestoneSource?: MilestoneSource,
  depsIn: TaskIssueValidationDeps = defaultTaskIssueValidationDeps,
  collisionScope: CollisionScope = 'issues-and-pull-requests',
  // The `pull-requests` scope is the start's gate and a run's repairs of its own task.
  onUnreadTaskList: UnreadTaskList = collisionScope === 'pull-requests' ? 'skip' : 'refuse'
): Promise<{ errors: CheckError[]; renderSkipped: string | null }> {
  const deps = { ...defaultTaskIssueValidationDeps, ...depsIn }
  const errors: CheckError[] = []
  // The one place the light subset is chosen, from the label set alone: the draft check, the
  // publication, the validate tool and the brief freeze's re-run all enter here.
  const light = isVibeSingleIssue(labels)

  const sections = resolveSections('issue', retryCommand)
  errors.push(
    ...validateForgeWrite({
      body,
      title,
      sections,
      changedFiles: [],
      retryCommand,
      issueNumber,
      singleFix: !isTaskIssueLabelSet(labels),
      light
    })
  )

  const liveMilestone: IssueMilestoneRead | null =
    milestoneSource?.kind === 'edit' ? deps.readIssueMilestone(milestoneSource.issueRef) : null
  const milestoneTitle =
    milestoneSource === undefined
      ? null
      : milestoneSource.kind === 'edit'
        ? liveMilestone?.ok
          ? liveMilestone.title
          : null
        : resolveMilestoneTitleForCreate(milestoneSource.ghArgs, labels)
  errors.push(...(await bareEdgeFindings(body, labels, milestoneTitle, deps.readMilestoneTranches)))

  // The pinned-file collision gate's own inputs. A body that pins no
  // resolvable file cannot collide with anything, so the two forge listings
  // are never made for it — that keeps the gate free on a non-task Issue and
  // on any checkout where the pinned tokens resolve to nothing. When they do
  // resolve, a fetch failure folds into the same union every other group
  // contributes to; `null` peers leave the gate dormant rather than silently
  // passing every overlap.
  const allTrackedFiles = listTrackedFiles()
  // A light vibe record meets no collision refusal, so it reads no peers.
  const subjectFiles = light ? [] : pinnedFilesOf(body, allTrackedFiles)
  // The subject's own task number comes from its title: the one it is written
  // with, else its live one. A failed read is remembered, never guessed.
  const subjectTranche = findTrancheSlug(labels) ?? undefined
  // Read only when a collision check can follow: a body pinning no file never
  // needs the subject's task number.
  let liveTitle: string | null = null
  const edgeFields = parseRationaleDeps(body)
  const namesEdges = edgeFields.dependsOn.length + edgeFields.conflictsWith.length > 0
  if ((subjectFiles.length > 0 || namesEdges) && title === null && milestoneSource?.kind === 'edit') {
    liveTitle = deps.readTitle
      ? deps.readTitle(milestoneSource.issueRef)
      : fetchForgeTitleBestEffort(milestoneSource.issueRef) || null
  }
  const knownTitle = title ?? liveTitle
  const subjectTaskId = subjectTranche !== undefined && knownTitle !== null ? taskNumberOfTitle(knownTitle) : undefined
  const subjectTitleUnreadable = subjectFiles.length > 0 && subjectTranche !== undefined && knownTitle === null

  let collisionPeers: CollisionPeers | null = null
  if (subjectFiles.length > 0) {
    const peersResult = (deps.fetchPeers ?? fetchCollisionPeers)(
      collisionScope,
      issueNumber,
      allTrackedFiles,
      retryCommand
    )
    if (peersResult.ok) {
      collisionPeers = peersResult.value
      // A plan being published records which of its tasks are already
      // Issues; those peers are of the subject's own tranche by construction.
      const draftTasks = deps.draftTasks
      if (draftTasks !== undefined && subjectTranche !== undefined) {
        collisionPeers = {
          ...collisionPeers,
          peers: collisionPeers.peers.map((peer) => {
            if (peer.taskId !== undefined) return peer
            const recorded = draftTasks.find((t) => t.issue !== null && String(t.issue) === peer.ref)
            return recorded === undefined ? peer : { ...peer, tranche: subjectTranche, taskId: recorded.id }
          })
        }
      }
    } else errors.push(peersResult.error)
  }

  // The importer rule's live text: read once, for an edit only, and never for a create.
  const liveBody: string | null =
    light || (!('liveBody' in deps) && milestoneSource?.kind !== 'edit')
      ? null
      : 'liveBody' in deps
        ? (deps.liveBody ?? null)
        : (deps.readLiveBody ?? readLiveIssueBody)(milestoneSource?.kind === 'edit' ? milestoneSource.issueRef : '')

  errors.push(
    ...validateIssueContent({
      body,
      labels,
      liveBody,
      sharedPackages: readSharedPackages(),
      projectPaths: readProjectPaths(),
      retryCommand,
      issueNumber,
      briefSectionsSinceIssue: resolveGateCutovers(loadConfig()).briefSectionsSinceIssue,
      resolvesToFile: (glob) => expandGlob(glob).length > 0,
      readFile: readCheckoutFile,
      generatedArtifacts: readGeneratedArtifactSources(repoRoot()),
      docOwnersContent: readDocOwnersContent(),
      subjectRef: issueNumber !== null ? String(issueNumber) : '',
      ...(subjectTranche !== undefined && subjectTaskId !== undefined ? { subjectTranche, subjectTaskId } : {}),
      subjectTitleUnreadable,
      collisionPeers,
      subjectFiles,
      collisionThreshold: resolveCollisionThreshold(loadConfig()),
      commandReference: readCommandReference(),
      configReference: readConfigReference(),
      light,
      pinnedFileImporters: light ? [] : readPinnedFileImporters(body),
      pinnedFileChecks: light ? [] : readPinnedFileChecks(body),
      existsInTree: tokenExistsInTree(),
      trackedFiles: allTrackedFiles,
      probeDocumentation: probeDocumentationUrl
    })
  )

  // Render the brief this write would freeze and grade it with the same
  // brief-shape gate `pr create` applies, before the write. `title` is null
  // on a plain `task_issue_edit`/`task_objectives_edit` that doesn't re-pass
  // `--title`; the Issue's own live title fills the gap (used only on the
  // backlog path — a tranche-labeled render reads its title from the
  // tranche's own task list instead).
  const effectiveTitle =
    title ??
    liveTitle ??
    (subjectFiles.length === 0 && milestoneSource?.kind === 'edit'
      ? fetchForgeTitleBestEffort(milestoneSource.issueRef)
      : '')
  const rendered = await deps.computeRenderedBriefErrors({
    issueNumber,
    title: effectiveTitle,
    body,
    labels,
    retryCommand,
    onUnreadTaskList
  })
  errors.push(...rendered.errors)

  // The five write-only rules, through the SAME registry runner
  // `runBodyChecks` uses. `checkMilestoneAttach` runs on an edit only. A
  // create keeps both Milestone inputs null: its auto-attach happens as part
  // of THIS SAME write, once validation passes, so there is nothing to
  // compare against yet (flagging an attach that has not happened yet as one
  // that never will is exactly the false positive this must not produce).
  // An edit compares the Issue's Milestone AFTER the edit — an explicit
  // `--milestone` on the edit's own arguments, else the live one — against
  // the open Milestone its tranche label resolves to. That is safe for an
  // adopted tranche: `milestone_adopt` closes the legacy Milestone and
  // moves the Issues into the target, and `resolveMilestoneAttachTarget`
  // falls through a closed legacy match to that target, so an adopted Issue
  // already sits in the Milestone its label resolves to. Any failed lookup
  // leaves the resolved side null, which keeps the rule dormant: a failed
  // live read is never read as "no Milestone".
  let currentMilestoneTitle: string | null = null
  let resolvedMilestoneTitle: string | null = null
  if (milestoneSource?.kind === 'edit' && isTaskIssueLabelSet(labels)) {
    const explicit = extractMilestoneFlagValue(milestoneSource.ghArgs ?? [])
    const live = explicit === null ? liveMilestone : ({ ok: true, title: explicit } as const)
    if (live?.ok) {
      const resolved = deps.resolveLabelMilestone(labels)
      if (resolved !== null) {
        currentMilestoneTitle = live.title
        resolvedMilestoneTitle = resolved
      }
    }
  }
  errors.push(
    ...(await deps.runIssueChecks({
      body,
      labels,
      title,
      issueNumber,
      currentMilestoneTitle,
      resolvedMilestoneTitle,
      retryCommand
    }))
  )

  return { errors, renderSkipped: rendered.skipped }
}

/**
 * Returning form of `validateTaskIssue`: every finding (warnings included), whether any
 * is blocking, and the render-skip cause. Never refuses and never prints.
 */
export async function validateTaskIssueOutcome(
  body: string | null,
  title: string | null,
  labels: string[],
  retryCommand: string,
  issueNumber: number | null,
  milestoneSource?: MilestoneSource,
  /** The tasks of a plan not yet all published: given, the brief render resolves a bare task number against them. */
  draftTasks?: DraftRenderContext['tasks'],
  /** Test injection: replaces the forge-reading peer fetch, and survives `draftTasks` being given. */
  fetchPeers?: TaskIssueValidationDeps['fetchPeers']
): Promise<{ errors: CheckError[]; blocking: boolean; renderSkipped: string | null }> {
  if (body === null) {
    return {
      errors: [
        makeCheckError(
          'forge-args',
          'A task Issue (a `vinaya/tranche:*` label) requires a `--body-file <path>` so the rationale gate can validate it.',
          `Add \`--body-file <path>\`, then re-run \`${retryCommand}\`.`
        )
      ],
      blocking: true,
      renderSkipped: null
    }
  }
  const collected = await captureRefusal(() =>
    collectTaskIssueErrors(
      body,
      title,
      labels,
      retryCommand,
      issueNumber,
      milestoneSource,
      draftTasks === undefined && fetchPeers === undefined
        ? undefined
        : {
            ...defaultTaskIssueValidationDeps,
            ...(draftTasks === undefined
              ? {}
              : {
                  draftTasks,
                  computeRenderedBriefErrors: (input: Parameters<typeof validateRenderedBriefForIssue>[0]) =>
                    validateRenderedBriefForIssue({ ...input, draft: { tasks: draftTasks } })
                }),
            ...(fetchPeers === undefined ? {} : { fetchPeers })
          }
    )
  )
  if (!collected.ok) return { errors: collected.errors, blocking: true, renderSkipped: null }
  const { errors, renderSkipped } = collected.value
  return { errors, blocking: errors.some((e) => e.severity !== 'warning'), renderSkipped }
}

export async function validateTaskIssue(
  body: string | null,
  title: string | null,
  labels: string[],
  retryCommand: string,
  issueNumber: number | null,
  // Optional — every call site in `apps/cli/src/commands/issue.ts` now
  // passes it. Left optional rather than required so
  // an omission leaves the Milestone unknown (`milestoneTitle` stays `null`)
  // exactly like a Milestone this process could not determine — never a
  // crash, never a silently-wrong Milestone guess.
  milestoneSource?: MilestoneSource
): Promise<{ renderSkipped: string | null }> {
  if (body === null) {
    refuse([
      makeCheckError(
        'forge-args',
        'A task Issue (a `vinaya/tranche:*` label) requires a `--body-file <path>` so the rationale gate can validate it.',
        `Add \`--body-file <path>\`, then re-run \`${retryCommand}\`.`
      )
    ])
  }

  const { errors, renderSkipped } = await collectTaskIssueErrors(
    body,
    title,
    labels,
    retryCommand,
    issueNumber,
    milestoneSource
  )
  // O2 — a `warning`-severity finding (an unmerged Depends-on, an open
  // Conflicts-with PR: `validateRenderedBriefForIssue`'s own fold, above) is
  // reported but never refuses the edit on its own; only a real `error`
  // finding does. A refusal still prints every finding, warnings included,
  // so a genuine defect's context isn't stripped down to just the blockers.
  const blocking = errors.filter((e) => e.severity !== 'warning')
  if (blocking.length > 0) refuse(errors)
  for (const e of errors) emitCheckError(e)
  // O3 — the caller prints the plan-time result; `renderSkipped` (non-null
  // when the brief render never ran) makes it report the skip and its cause
  // rather than a clean pass.
  return { renderSkipped }
}

/**
 * The validate-then-write core `issueEditCommand` runs for every non-
 * `--validate-only` edit: union the forge's real labels with argv, run
 * `validateTaskIssue` when the target is a task Issue, ensure the tranche
 * label exists, then write. `task_objectives_edit` drives this
 * same path with a temp `--body-file` it wrote itself — one validated write
 * path for every Issue-edit caller, never a second hand-rolled one.
 */
export async function writeValidatedIssueEdit(input: {
  issueRef: string
  ghArgs: string[]
  bodyResult: BodyResult | null
  json: boolean
  retryCommand: string
  quiet?: boolean
  /** `task_objectives_edit`'s own escape hatch — see `refuseFrozenSectionChange`'s doc comment. Every other caller omits this (defaults to `false`, the check runs). */
  skipFrozenSectionsCheck?: boolean
}): Promise<void> {
  const { issueRef, ghArgs, bodyResult, json, retryCommand, quiet, skipFrozenSectionsCheck } = input
  const body = bodyResult?.body ?? null
  const title = extractTitle(ghArgs)

  // Union the forge's real labels with any passed on argv — argv is normally
  // silent on edit, so the forge is what decides task-Issue applicability.
  const labels = [...new Set([...fetchForgeLabels(issueRef, retryCommand), ...extractLabels(ghArgs)])]

  // O3: same widened gate as `issueCreateCommand`'s —
  // a backlog Issue's edit is validated too, minus the tranche-specific
  // label/Milestone machinery below.
  if (isTaskIssueLabelSet(labels) || (body !== null && isTaskIssueBodyShaped(body))) {
    refuseFrozenSectionChange(issueRef, body, retryCommand, skipFrozenSectionsCheck ?? false)
    await validateTaskIssue(body, title, labels, retryCommand, parseIssueNumberFromRef(issueRef), {
      kind: 'edit',
      issueRef,
      ghArgs
    })
  }

  const slugToEnsure = findTrancheSlug(labels)
  if (slugToEnsure) ensureTrancheLabelExists(slugToEnsure)

  runGhWrite(['issue', 'edit', issueRef], ghArgs, bodyResult, json, quiet ?? false)
}

// ---------------------------------------------------------------------------
// Principal-only gate — `task_objectives_edit` and `pr rule` are
// Principal-only actions per `harness/processes/vinaya-strict/doctrine/roles/principal.md`, but `gh`
// authenticates as "whoever is logged in": without this, any collaborator's
// (or co-resident agent session's) token can post a comment indistinguishable
// from a genuine Principal ruling, or silently rewrite a task's Objectives —
// zero gate (a CRITICAL security-review finding). `isPrincipal` itself is
// pre-existing (`review-status.ts`/`review-gate.ts` etc. already use it to
// classify the AUTHOR of an existing comment); what was missing is checking
// it against the CURRENT actor before a Principal-only write, which is what
// this gate adds. Reads `principals` from the DEFAULT branch
// (`resolveTrustedPrincipals`) — never a task branch's own `vinaya.config.json`,
// which the actor being checked could otherwise edit to add themselves — and
// refuses when that list does not resolve.
// ---------------------------------------------------------------------------

/** The login `gh` is currently authenticated as, or `null` if it cannot be resolved. */
export function currentGhLogin(): string | null {
  try {
    const out = execFileSync('gh', ['api', 'user', '-q', '.login'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
    return out || null
  } catch {
    return null
  }
}

/**
 * Refuses unless the identity `gh` is authenticated as resolves to an
 * allowlisted principal. An unresolvable identity refuses the same as a
 * disallowed one — fail-closed, never "no identity found, so let it through".
 * A Principal list that does not resolve refuses the same way
 * (`resolvePrincipalsOrRefuse`).
 */
export function refuseUnlessPrincipal(retryCommand: string): void {
  const login = currentGhLogin()
  const allowlist = resolvePrincipalsOrRefuse('principal-only', retryCommand)
  if (login !== null && isPrincipal(login, allowlist)) return
  refuse([
    makeCheckError(
      'principal-only',
      login === null
        ? 'Could not resolve the identity `gh` is authenticated as — this command is Principal-only and refuses rather than proceeding with an unverified actor.'
        : `\`${login}\` is not on the Principal allowlist — this command is Principal-only.`,
      `Authenticate \`gh\` as an allowlisted principal, then re-run \`${retryCommand}\`.`
    )
  ])
}

// ---------------------------------------------------------------------------
// Marked comments — the `<!-- vinaya:… -->`-prefixed comment shape `pr.ts`'s
// `postBriefComment` established for the brief comment, generalised so
// `task_objectives_edit` and `pr rule` can post their own marked
// comments without duplicating the temp-file-then-`gh comment` dance.
// ---------------------------------------------------------------------------

/**
 * How many of `bodies` open with `prefix`, or with any one of several
 * prefixes — the marker-numbering scheme every marked-comment poster uses
 * (`k = count + 1`). A caller passes every spelling of its marker so a comment
 * posted before the rename is counted with the new ones and no number is
 * reused. Counted on the forge at post time, never derived from a local file.
 */
export function countMarkerComments(bodies: string[], prefix: string | readonly string[]): number {
  const prefixes = typeof prefix === 'string' ? [prefix] : prefix
  return bodies.filter((b) => prefixes.some((p) => b.startsWith(p))).length
}

/**
 * The marker the next ruling on pull request `prRef` carries, always in the
 * current spelling: `k` is one more than the ruling comments already on it,
 * counted in every spelling, so a ruling posted before the rename keeps its
 * number and none is reused. `bodies` are the pull request's comment bodies,
 * read on the forge at post time.
 */
export function nextRulingMarker(prRef: string, bodies: string[], kind?: RulingKind): string {
  const prefixes = markerSpellings(PRINCIPAL_RULING_MARKER).map((m) => `<!-- ${m}:${prRef}-`)
  return principalRulingMarker(Number(prRef), countMarkerComments(bodies, prefixes) + 1, kind)
}

/** The opening of an objectives-version marker, in every spelling, the current one first — the writer posts the first; `k` counts them all. */
export function objectivesVersionMarkerPrefixes(): readonly string[] {
  return markerSpellings(OBJECTIVES_VERSION_MARKER).map((m) => `<!-- ${m}:v`)
}

/** The opening of a Documentation correction's record marker, in every spelling, the current one first — the writer posts the first; `k` counts them all. */
export function documentationEditMarkerPrefixes(): readonly string[] {
  return markerSpellings(DOCUMENTATION_EDIT_MARKER).map((m) => `<!-- ${m}:v`)
}

/** The exact bytes `postMarkedComment` posts — exported so a caller computing a payload digest for reconciliation (`EffectIdentity.payloadDigest`, `harness/kernel/effects/effects.ts`) hashes the SAME string this function actually sends, rather than a hand-reconstructed copy that could drift from it. */
export function markedCommentBody(marker: string, body: string): string {
  return `${marker}\n${body}\n`
}

/**
 * The throwing core: posts `body`, prefixed with `marker` on its own first
 * line, as a comment on an Issue or PR — the same buffered-temp-file shape
 * `pr.ts`'s `postBriefComment` uses, generalised over `kind`. Returns the
 * URL `gh` printed. A failed post throws the raw error — never
 * `process.exit` — so a caller that must survive a post failure and retry
 * it (O1: the dev-review-loop driver's own
 * pause-comment retry, `pause-resume.ts`) can catch it. `postMarkedComment`,
 * below, is the exit-on-failure wrapper every other caller in this repo
 * (a one-shot CLI command, where a hard refusal IS the right behavior)
 * keeps using, unchanged.
 */
export function postMarkedCommentOrThrow(
  kind: 'issue' | 'pr',
  ref: string,
  marker: string,
  body: string,
  timeoutMs?: number
): string {
  const commentBody = markedCommentBody(marker, body)
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-marked-comment-'))
  const tmp = join(dir, 'comment.md')
  writeFileSync(tmp, commentBody, 'utf8')
  try {
    const out = execFileSync('gh', [kind, 'comment', ref, '--body-file', tmp], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // A caller inside a tick bounds the wait: a `gh` that never answers throws instead of holding it. `env` is
      // passed with it for the reason `reconcileGhComment` gives.
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs, env: process.env })
    })
    return out.trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Posts through `postMarkedCommentOrThrow`, above, and turns a failure into
 * this repo's ordinary hard refusal (emit the finding, `process.exit(1)`) —
 * unchanged behavior for every existing caller. A failed post is a hard
 * refusal: nothing durable was recorded.
 */
export function postMarkedComment(kind: 'issue' | 'pr', ref: string, marker: string, body: string): string {
  try {
    return postMarkedCommentOrThrow(kind, ref, marker, body)
  } catch (err) {
    refuse([
      makeCheckError(
        'forge-comment',
        `Could not post comment on ${kind} ${ref} (\`gh ${kind} comment\`): ${err instanceof Error ? err.message : String(err)}`,
        'Check `gh auth status` and network, then retry.'
      )
    ])
  }
}

/**
 * An `EffectReconciler` (`harness/kernel/effects/effects.ts`) over `gh {issue,pr}
 * view --json comments`: fetches every comment on `ref`, and reports
 * `'confirmed'` (with that comment's own url) the instant a PRINCIPAL-
 * AUTHORED one's `body` hashes to `identity.payloadDigest` — exact-body
 * matching, the same assumption `commands/review-post.ts`'s own
 * `verifyPostedEscalation` already makes (`comments.find((c) => c.body ===
 * postedBody)`) for a re-fetched comment against what this process itself
 * posted, but author-filtered first through the SAME `isPrincipal`/
 * `resolveTrustedPrincipals` machinery `principalBodies` (`review-post.ts`)
 * already uses for exactly this trust boundary: every effect this
 * reconciler is wired to reconciles a comment THIS
 * process itself posted as an allowlisted principal, so a byte-identical
 * body from anyone else is not evidence of that — without this filter, any
 * actor able to comment on `ref` could pre-post a spoofed body and have
 * `EffectExecutor` mark the effect `'verified'` against it, skipping the
 * real post entirely. A `gh` failure, or JSON this shape does not parse, is
 * reported `'ambiguous'` — never treated as "confirmed absent," since a
 * failed read proves nothing about the remote. Only a SUCCESSFUL read with
 * no matching principal-authored body is `'absent'`. A Principal list that
 * does not resolve throws `PrincipalsUnresolvedError` out of the reconciler,
 * never an outcome: no list means no body can be matched to a Principal.
 */
export function reconcileGhComment(
  kind: 'issue' | 'pr',
  ref: string,
  timeoutMs?: number
): (identity: EffectIdentity) => EffectReconcileResult {
  return (identity) => {
    let raw: string
    try {
      // `env: process.env` passed explicitly (unlike this file's other
      // `execFileSync('gh', …)` call sites) — proven necessary for this
      // one during review-fix testing: a bare command's own executable
      // resolution did not consistently pick up a live-mutated
      // `process.env.PATH` without it, on the Bun version this repo pins,
      // making a fake `gh` on `PATH` unreliable to test against otherwise.
      // A no-op in production, where `process.env` is never mutated.
      raw = execFileSync('gh', [kind, 'view', ref, '--json', 'comments'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
        ...(timeoutMs === undefined ? {} : { timeout: timeoutMs })
      })
    } catch (err) {
      return {
        outcome: 'ambiguous',
        reason: `could not fetch ${kind} ${ref}'s comments (\`gh ${kind} view --json comments\`): ${err instanceof Error ? err.message : String(err)}`
      }
    }
    let parsed: { comments: { body: string; url?: string; author?: { login?: string | null } | null }[] }
    try {
      parsed = JSON.parse(raw) as {
        comments: { body: string; url?: string; author?: { login?: string | null } | null }[]
      }
    } catch (err) {
      return {
        outcome: 'ambiguous',
        reason: `could not parse ${kind} ${ref}'s comments JSON: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    const allowlist = resolveTrustedPrincipals()
    const match = parsed.comments.find(
      (c) => isPrincipal(c.author?.login ?? null, allowlist) && sha256Hex(c.body) === identity.payloadDigest
    )
    if (match) return { outcome: 'confirmed', url: match.url ?? '' }
    return { outcome: 'absent' }
  }
}

// ---------------------------------------------------------------------------
// Deferred-findings tracking Issue — the one backlog Issue per pull request
// that carries the findings a round set aside rather than let block (the
// deferral rules in the process package). Written through this file like
// every other loop forge write, FOUND by a body marker naming the pull
// request (never by title, so a re-titled Issue is still the same one), and
// labelled `vinaya/deferred` with NO tranche label so it never reads as a
// planned task. See `harness/processes/vinaya-strict/loops/dev-review/loop.md` § "The deferred-findings Issue."
// ---------------------------------------------------------------------------

/** The fixed label every deferred-findings tracking Issue carries — a backlog label, never a `vinaya/tranche:*` task label, so no plan gate applies to it. */
export const DEFERRED_FINDINGS_LABEL = 'vinaya/deferred'

const DEFERRED_FINDINGS_LABEL_COLOR = 'BFD4F2'

/** One deferred finding as the tracking Issue lists it — the facts O1 requires: which reviewer reported it, its severity, `file:line`, and why it was set aside, plus the round. */
export type DeferredFindingEntry = {
  round: number
  /** The review role that reported it — `'reviewer'` (code review) or `'security'` (O1's "reviewer" field). */
  reviewer: string
  severity: string
  /** The finding's own `file:line`, or `''` when it carried none. */
  location: string
  reason: DeferralReason
  /** The redacted, visibly capped reviewer wording; never rebuilt from its fingerprint. */
  description: string
}

/** What `upsertDeferredFindingsIssue` returns — the tracking Issue's own number, for the published summary to link. */
export type DeferredFindingsIssueRef = { issue: number }

/** The hidden marker naming the pull request, on the tracking Issue's first body line — how the Issue is FOUND on a republish, never its title. */
export function deferredFindingsMarker(prNumber: number): string {
  return `<!-- ${DEFERRED_FINDINGS_MARKER.current}:pr-${prNumber} -->`
}

/** Every spelling of the tracker marker for `prNumber`, the current one first — a tracker opened before the rename is still the one tracker for its pull request. */
export function deferredFindingsMarkers(prNumber: number): readonly string[] {
  return markerSpellings(DEFERRED_FINDINGS_MARKER).map((m) => `<!-- ${m}:pr-${prNumber} -->`)
}

/** The tracking Issue's title — human-facing only; the marker, never this, is what a republish matches on. */
function deferredFindingsTitle(prNumber: number): string {
  return `Deferred review findings — pull request #${prNumber}`
}

/**
 * The tracking Issue's body: the marker on line 1, then one bullet per
 * deferred finding in round-then-report order, each naming its round, the
 * reviewer that reported it, its original severity, `file:line` (or
 * `(no location)`), and why it was set aside — the field set O1 requires.
 * `DEFERRAL_REASON_TEXT` is the same shared reason-wording map the published
 * summary's own deferred block reads.
 */
export function renderDeferredFindingsIssueBody(prNumber: number, entries: DeferredFindingEntry[]): string {
  const lines = entries.map((e) => {
    const where = e.location.length > 0 ? e.location : '(no location)'
    return `- round ${e.round} — ${e.reviewer} — ${e.severity} ${where} — ${DEFERRAL_REASON_TEXT[e.reason]} — ${e.description}`
  })
  return [
    deferredFindingsMarker(prNumber),
    '',
    `Findings the review loop set aside rather than let them block pull request #${prNumber} — they fall outside the task's Surface, or land on lines this round did not change. They no longer block a round, so they are tracked here rather than carried forward only by a hand-cut follow-up.`,
    '',
    ...lines,
    ''
  ].join('\n')
}

/** A `gh` invocation returning trimmed stdout — the seam a test overrides to drive the upsert without a real forge; production runs real `gh`. */
export type GhRunner = (args: string[]) => string

const realGhRunner: GhRunner = (args) =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/**
 * Creates the `vinaya/deferred` label if the forge does not already carry it.
 * Throws (never `refuse`/`process.exit`) on a `gh` failure, so a caller inside
 * the loop's own publish step falls to its infrastructure-pause path rather
 * than killing the driver process — unlike `ensureTrancheLabelExists`, whose
 * one-shot-CLI callers do want a hard refusal.
 */
function ensureDeferredFindingsLabel(gh: GhRunner): void {
  if (labelExists('{owner}/{repo}', DEFERRED_FINDINGS_LABEL, gh)) return
  gh([
    'label',
    'create',
    DEFERRED_FINDINGS_LABEL,
    '--color',
    DEFERRED_FINDINGS_LABEL_COLOR,
    '--description',
    'Findings a review round set aside rather than let block'
  ])
}

type ForgeIssueRow = { number: number; body: string | null; state: string }

/**
 * The open-or-closed tracking Issue whose body carries `marker`, or `null` —
 * the find-by-marker that makes a republish idempotent (O2), scoped to the
 * fixed label, never a title match.
 *
 * Lists EVERY `vinaya/deferred` Issue through `gh api --paginate`, which
 * follows the REST `Link` header across all pages, rather than a single capped
 * `gh issue list --limit` page: one tracking Issue persists per pull request
 * (closed ones counted too), so once more than a page of them accumulates
 * repo-wide, an older pull request's Issue would drop off a capped page and
 * its republish would open a second, breaking O2 at scale (security review,
 * round 2, LOW). `--jq` streams one `{number, body, state}` object per line
 * across every page; the REST `state` is lower-case (`open`/`closed`), which
 * the caller's own `toUpperCase()` reopen check already accounts for.
 */
function findDeferredFindingsIssue(gh: GhRunner, markers: readonly string[]): ForgeIssueRow | null {
  const raw = gh([
    'api',
    '--paginate',
    `repos/{owner}/{repo}/issues?state=all&labels=${encodeURIComponent(DEFERRED_FINDINGS_LABEL)}&per_page=100`,
    '--jq',
    '.[] | {number, body, state}'
  ])
  const rows = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ForgeIssueRow)
  return rows.find((r) => markers.some((marker) => (r.body ?? '').includes(marker))) ?? null
}

function writeIssueBodyFromFile(gh: GhRunner, ghCmd: string[], body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-deferred-issue-'))
  const tmp = join(dir, 'body.md')
  writeFileSync(tmp, body, 'utf8')
  try {
    return gh([...ghCmd, '--body-file', tmp])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const ISSUE_URL_TRAILING_NUMBER = /\/(\d+)(?:[#?].*)?$/

/**
 * Opens or updates the one deferred-findings tracking Issue for `prNumber`
 * (O1, O2):
 *
 *   - finds the existing Issue by its body marker, never its title — a
 *     republish of the same pull request updates THAT Issue rather than
 *     opening a second (O2);
 *   - reopens it first if a prior publish's Issue was since closed, so the
 *     backlog record is live again;
 *   - writes the current deferred set as the body, skipping the write when it
 *     already matches (a genuine no-op republish posts nothing);
 *   - creates it with the fixed `vinaya/deferred` label and no tranche label
 *     when none exists yet.
 *
 * Synchronous and throwing (never `refuse`/`process.exit`) so the loop's
 * publish step can call it inline and fall to its own infrastructure-pause on
 * a `gh` failure. The caller opens NO Issue when nothing is deferred (O3) — this
 * is only reached with a non-empty `entries`.
 */
export function upsertDeferredFindingsIssue(
  input: { prNumber: number; entries: DeferredFindingEntry[] },
  gh: GhRunner = realGhRunner
): DeferredFindingsIssueRef {
  const { prNumber, entries } = input
  const body = renderDeferredFindingsIssueBody(prNumber, entries)
  ensureDeferredFindingsLabel(gh)
  const existing = findDeferredFindingsIssue(gh, deferredFindingsMarkers(prNumber))
  if (existing) {
    if (existing.state.toUpperCase() === 'CLOSED') gh(['issue', 'reopen', String(existing.number)])
    if ((existing.body ?? '').trim() !== body.trim())
      writeIssueBodyFromFile(gh, ['issue', 'edit', String(existing.number)], body)
    return { issue: existing.number }
  }
  const url = writeIssueBodyFromFile(
    gh,
    ['issue', 'create', '--title', deferredFindingsTitle(prNumber), '--label', DEFERRED_FINDINGS_LABEL],
    body
  )
  const m = ISSUE_URL_TRAILING_NUMBER.exec(url)
  if (!m) {
    throw new Error(
      `upsertDeferredFindingsIssue: could not read the created Issue number from \`gh issue create\`'s output: ${url}`
    )
  }
  return { issue: Number(m[1]) }
}
