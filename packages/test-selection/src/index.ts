/**
 * The selection library's public entrypoint — the one contract its consumers
 * import. {@link selectTests} answers which tests a change between two
 * committed revisions requires; {@link groupNativeTests} and
 * {@link validateExecutedIdentities} group an explicit set of tests by how
 * their runner starts and check what each runner executed; the rest is what a
 * consumer needs to call them: repository readers, inventory validation, and
 * the public types.
 *
 * See `README.md` beside this file for usage and dependencies.
 */
export {
  ALL_NAMES,
  affectedNames,
  type FileAffection,
  type LineRange,
  affectedNamesForFile,
  type FileDiff,
  lineDiffRanges,
  parseHunkRanges
} from './changed-names.js'
export {
  type BodyOnlyHunk,
  type ChangeStatus,
  classifyHunks,
  type FileHunkClasses,
  type FunctionLines,
  type Hunk,
  type HunkClass,
  type HunkClassInput,
  type InertAdditionHunk,
  type UnclassifiedHunk,
  type UnclassifiedReason
} from './hunk-classes.js'
export {
  loadLibraryTypeScript,
  loadTypeScript,
  ALL_PREFIX,
  buildCompilerGraph,
  type CompilerGraph,
  EXTERNAL_PREFIX,
  type GraphInput,
  NAME_PREFIX,
  NAME_SEPARATOR,
  OWN_PREFIX,
  PKGMETA_PREFIX,
  SCAN_PREFIX,
  type SourceHost,
  TOUCH_PREFIX,
  type TypeScriptApi
} from './compiler-graph.js'
export {
  changedInputReaders,
  DECLARATION_LISTS,
  declarationListProblems,
  diffTestIdentities,
  edgeCovers,
  type SettledChange,
  settledChange,
  stableHash,
  stableJson,
  validateInventory,
  validateInventoryView
} from './inventory.js'
export { classifyProseChange, type ProseChange } from './prose-change.js'
export { bunLockIdentity, changedLockPackages, lockKeyPackageName, readBunLockIdentity } from './lockfile-identity.js'
export {
  DEFAULT_CONFIGURATION,
  type ExecutedValidation,
  type ExecutionFacts,
  type GroupNativeTestsInput,
  groupNativeTests,
  type NativeGroup,
  type NativeGrouping,
  type NativeProblem,
  type NativeTestRequest,
  validateExecutedIdentities,
  type WholeSuiteRequest
} from './native.js'
export { type InventoryDeclarations, inventoryViewOf, TEST_FILE_NAME } from './memory-inventory.js'
export { type PassKeyInput, passEntryKey, passKeys } from './pass-entries.js'
export { type PathAlias, type PathAliasTable, resolveAliasedSpecifier } from './path-aliases.js'
export { globRegex, globToRegex, inputCovers, underDeclaredRoot } from './path-pattern.js'
export {
  createTraceReader,
  anyDependencyRead,
  DEPENDENCY_PACKAGE_SEPARATOR,
  dependencyRead,
  coverageOfLcov,
  execArguments,
  type FileCoverage,
  fileCoverage,
  gitPathArguments,
  indexRecordedTest,
  installedPackageName,
  isConventionName,
  isGitContentRead,
  isReadRecord,
  type LineSpan,
  lineSpans,
  nameStems,
  neverEnteredFunctions,
  type OwnBodyLines,
  newFolderOf,
  foldersOf,
  type PathChange,
  type ProbeTrace,
  READ_RECORD_SCHEMA,
  READ_RECORD_VERSION,
  repositoryFolder,
  type ReadRecord,
  type ReadRecordVersion,
  type RecordFallback,
  type RecordedTest,
  type RecordIndex,
  readsOfTrace,
  recordReach,
  startsThread,
  type TraceOptions,
  type TraceReads
} from './recorded-reads.js'
// The probe's log variable and path helpers, never the probe itself: importing the probe installs it.
export { absoluteOf, globPrefix, PROBE_LOG_ENV } from './listing-probe-paths.js'
export {
  copyListingProbe,
  coverageOfRun,
  exitStatusOutcome,
  LCOV_FILE,
  lockfileInput,
  lookupFolders,
  mergeShardRecords,
  moduleLookups,
  PROBE_FILE,
  type ProbeListing,
  type ProbeLog,
  parseShard,
  passedWhileRecorded,
  plainLaunch,
  probedLaunch,
  RECORD_FILE,
  type RecordCommandOptions,
  recordCommand,
  type RecordedRun,
  recordedTestOf,
  RECORDER_TIME_LIMIT_MS,
  type RecorderInventory,
  type RecorderLaunch,
  type RecorderOutcome,
  type RecorderRun,
  type RecorderSetup,
  recordReads,
  type RecordSummary,
  recordUsage,
  readProbeLog,
  readShardOutputs,
  realpathOrParent,
  SHARD_FILE,
  type Shard,
  type ShardManifest,
  STRACE_ARGS,
  scannedFolders,
  scanSources,
  shardTests,
  withCoverage,
  withProbeFirst,
  workspacePackages,
  workspaceTestInventory
} from './recorder.js'
export {
  type CommandRunner,
  findReadRecord,
  RECORD_ARTIFACT_PREFIX,
  RECORD_WORKFLOW_FILE,
  type RecordSearch,
  type RecordSource
} from './record-fetch.js'
export {
  type LeftOutPackage,
  type LeftOutReason,
  WORKSPACE_INVENTORY_SCHEMA,
  type WorkspaceInventory,
  workspaceInventory
} from './workspace-inventory.js'
export { type ScannerDeclaration, type ScannerTrigger, scannerTriggered } from './scanner-inputs.js'
export {
  diskTree,
  FAILED_RERUN_OBLIGATION,
  gitRepository,
  leftOutByBranchSide,
  memoryRepository,
  plannedTests,
  revisionTree,
  SELECTION_ENGINE,
  SelectionInputError,
  type SourceTree,
  selectTests
} from './selector.js'
export { spawnEdgeOf, startedScriptsOf, type SpawnClassification, type SpawnProgram } from './spawn-inputs.js'
export type {
  BranchSideInput,
  PassEntry,
  SelectionHistory,
  WholeSuitePolicy,
  EdgeKind,
  FallbackScope,
  FormatParsers,
  InputChange,
  InputFormat,
  InputImpact,
  InventoryProblem,
  InventoryView,
  NativeRunner,
  PlannedChange,
  PlannedObligation,
  PlannedTest,
  PlanReason,
  PlanRecords,
  RecordFallbackScope,
  RecordLeftOut,
  RecordLeftOutRule,
  SelectionRecords,
  PolicyDeclaration,
  ReaderKind,
  RepositoryReader,
  ReproductionContext,
  ResolvedEdge,
  SelectionInventory,
  SelectionObligation,
  SelectionPlan,
  SelectionPolicy,
  SelectTestsInput,
  SettledInput,
  SuiteConfiguration,
  SuiteFacts,
  TestIdentity,
  UnknownScope
} from './types.js'

export {
  discoverWorkspaceDirs,
  discoverWorkspacePackages,
  expandWorkspacePatterns,
  readWorkspacePatterns,
  selectAffectedFiles,
  walkTree,
  extractImportRecords,
  extractImportSpecifiers,
  extractOwnImportRecords,
  type ImportRecord,
  isTestFile,
  resolveAliasedImport,
  resolveRelativeImport,
  type SelectionExplanation,
  type SelectionReasonKind,
  type SelectionResult,
  type TestRunner,
  testRunnerOf,
  type WorkspacePackage
} from './selector.js'
export { type RepoScannerTest, scannedRootsOf, startsProcessIn } from './scanner-inputs.js'
