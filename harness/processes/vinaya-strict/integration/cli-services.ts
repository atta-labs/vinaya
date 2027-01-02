import { processHasLogDestination } from '../../../../apps/cli/src/lib/log-destination.js'

type InstallProcessModule = typeof import('@harness/kernel/dev-process-socket/contract/install-process.js')
type IntegrationModule = typeof import('./process/process-integration.js')
type ConfigProviderModule = typeof import('@harness/kernel/config/loader/config-provider.js')
type OutsideLogModule = typeof import('@harness/kernel/log/outside-log.js')
type OperationLogModule = typeof import('@harness/kernel/log/client/cli-operation-log.js')
type ComposeModule = typeof import('./config/compose.js')

/** The commands that run with a broken settings file: they report on it, or repair the installation around it. */
function runsWithBrokenSettings(command: string, args: readonly string[]): boolean {
  if (args.includes('--help') || args.includes('-h')) return true
  if (command === 'init') return args[0] !== 'product'
  return command === 'version' || command === 'doctor' || command === 'upgrade'
}

/** Stops every other command on a broken settings file, before it does anything. */
export function assertCommandSettings(command: string, args: readonly string[]): void {
  if (runsWithBrokenSettings(command, args)) return
  const compose = require('./config/compose.js') as ComposeModule
  if (command !== 'config') {
    compose.assertSettingsValid()
    return
  }
  // `config` prints no header value, and a parser's words quote the file around the fault.
  const broken = compose.findBrokenSettings()[0]
  if (!broken) return
  const detail = broken.detail.replace(/invalid JSON(?::| —).*$/s, 'invalid JSON')
  throw new Error(compose.brokenSettingsMessage({ path: broken.path, detail }))
}

let servicesInstalled = false

/**
 * The composition root: the Log sink factory, the configuration provider kernel code reads configuration through,
 * and the check registry. They install the first time something needs them, never at startup, so a start that
 * runs `version` or prints help loads none of them. The Log client builds its default sink from the installed
 * factory, never on its own. This module imports none of them statically, so the program's entry can import it.
 */
export function installServices(): void {
  if (servicesInstalled) return
  servicesInstalled = true
  const kernel = require('@harness/kernel/dev-process-socket/contract/install-process.js') as InstallProcessModule
  const { vinayaProcessIntegration } = require('./process/process-integration.js') as IntegrationModule
  kernel.installProcess(vinayaProcessIntegration, ['log', 'config', 'checks'])
}

/**
 * Registers the exit record of this invocation, loading the Log client only when the process has a Log
 * destination: a synchronous exit handler cannot await an import, so the client loads here, once, or not at all.
 * The services install before the record is written, because the sink reads configuration through the provider.
 */
export function registerOperationRecord(argv: readonly string[]): void {
  if (!processHasLogDestination(process.env)) return
  const operationLog = require('@harness/kernel/log/client/cli-operation-log.js') as OperationLogModule
  operationLog.recordCliOperationAtExit(argv, {
    on: (event, handler) => process.on(event, handler),
    record: (record) => {
      installServices()
      // The invocation's settings are read as the process reads them, so a setting it ignores is reported once.
      ;(require('@harness/kernel/config/loader/config-provider.js') as ConfigProviderModule).readConfigIfValid()
      ;(require('@harness/kernel/log/outside-log.js') as OutsideLogModule).writeCommand(record)
    }
  })
}
/** What the ruling commands leave in the Log when they answer a kept outcome of the Advisor (`council.md`). */
export async function loadRulingRecord() {
  return (await import('../tools/council/ruling-decision.js')).prepareRulingRecord
}
/** The reading of the review gate's trigger, and what marks a process the batch started itself. */
export async function loadGateTrigger() {
  const policy = await import('./gate-trigger-policy.js')
  const { BATCH_LOG_FILE_ENV } = await import('../loops/dev-review/run-control/batch-background.js')
  const { BATCH_SUPERVISOR_ENV } = await import('../loops/dev-review/run-control/batch-source-copies.js')
  return {
    event: policy.GATE_TRIGGER_EVENT,
    files: policy.GATE_TRIGGER_WORKFLOW_PATHS,
    heading: policy.GATE_TRIGGER_HEADING,
    isPublic: policy.readRepositoryIsPublic,
    policy: policy.readGateTriggerPolicy,
    batchProcessKeys: [BATCH_LOG_FILE_ENV, BATCH_SUPERVISOR_ENV]
  }
}
/**
 * What the program's entry hands each command that needs Bun: the PATH lookup the Engine uses, and the wording. The
 * modules load here, when such a command runs.
 */
export async function loadBunCheck() {
  const { findBunOnPath, oldBunRefusal, readBunVersion } = await import(
    '../loops/dev-review/run-control/task-run-engine.js'
  )
  const { bunMissingNotice, bunNeededSentence, bunTooOldNotice, isBunTooOld } = await import(
    '../loops/dev-review/run-control/bun-needed.js'
  )
  return {
    find: (): string | null => findBunOnPath(),
    // Methods, not properties, so the command line can type them by a plain command name.
    needed(command: Parameters<typeof bunNeededSentence>[0]): string {
      return bunNeededSentence(command)
    },
    missingNotice: (): string => bunMissingNotice(),
    oldRefusal(command: Parameters<typeof bunNeededSentence>[0], path: string): string | null {
      return oldBunRefusal(command, path)
    },
    version: (path: string): string | null => readBunVersion(path),
    oldNotice: (version: string): string | null => (isBunTooOld(version) ? bunTooOldNotice(version) : null)
  }
}

export async function runVibeReview(input: { pr: number; agent: 'claude' | 'codex'; full?: boolean }) {
  const { runVibeReview } = await import('../loops/dev-review/run-control/vibe-review.js')
  return runVibeReview(input)
}
export async function runVibeShip(
  input: { agent: 'claude' | 'codex'; adds?: readonly string[]; approve?: string } | { approve: string }
) {
  const { runVibeShip } = await import('../loops/dev-review/run-control/vibe-ship.js')
  return runVibeShip(input)
}
export async function runBuild(
  input: Parameters<typeof import('../loops/dev-review/run-control/build.js').runBuild>[0]
) {
  const { runBuild: run } = await import('../loops/dev-review/run-control/build.js')
  return run(input)
}
/** Show, and without `list` continue, every batch and run of this repository that was cut off. */
export async function runTaskContinue(
  input: { list: boolean },
  overrides?: Parameters<typeof import('../loops/dev-review/run-control/task-continue.js').runTaskContinue>[1]
) {
  const { runTaskContinue: run } = await import('../loops/dev-review/run-control/task-continue.js')
  return run(input, overrides)
}
export async function runVibeCheck(input: { cwd: string; committed: boolean }) {
  const { formatVibeCheck, runVibeCheck: run } = await import('./vibe-check.js')
  const report = await run(input)
  return { ok: report.ok, text: formatVibeCheck(report) }
}
/** What `vinaya config` shows: every setting as it counts in `folder`, redacted. The catalogue loads here. */
export async function readSettings(folder: string) {
  const { readVinayaSettings } = await import('./config-command.js')
  return readVinayaSettings(folder)
}
/** What `vinaya config set` and `unset` would write, and the writing of it. The catalogue loads here. */
export async function planSettingChange(folder: string, request: import('./config-command.js').SettingChangeRequest) {
  const { planVinayaSettingChange } = await import('./config-command.js')
  return planVinayaSettingChange(folder, request)
}
export async function runCouncil(subcommand: string, args: string[]) {
  const { runCouncilLive } = await import('./council-command.js')
  return runCouncilLive(subcommand, args)
}
export async function runLessons(subcommand: string, args: string[]) {
  const { runLessonsLive } = await import('./lessons-command.js')
  return runLessonsLive(subcommand, args)
}
export async function runFindingsJudge(subcommand: 'judge' | 'plan' | 'dismiss' | 'reopen', args: string[]) {
  const { runFindingsJudgeLive } = await import('./findings-judge-command.js')
  return runFindingsJudgeLive(subcommand, args)
}
export async function newestProposals(runtimeDir: string, storeDir: string) {
  const { newestProposals: read } = await import('./council-command.js')
  return read(runtimeDir, storeDir)
}
type BatchRun = typeof import('../loops/dev-review/run-control/batch-run.js')

type EveryPlanInput = Omit<Parameters<BatchRun['runBatch']>[0], 'tranche' | 'everyPlan'> & { all: true }

/**
 * Start or continue one tranche's batch, or, for `all`, the batch over every plan when an agent is named, and
 * otherwise print the list across plans and start nothing.
 */
export async function runBatch(
  input: Parameters<BatchRun['runBatch']>[0] | EveryPlanInput | { all: true; capacity?: number },
  hooks?: Parameters<BatchRun['runBatch']>[1] & { onTable?: (table: string) => void }
) {
  const run = await import('../loops/dev-review/run-control/batch-run.js')
  if (!('all' in input)) return run.runBatch(input, hooks)
  if ('agent' in input) {
    const { all: _all, ...options } = input
    const { EVERY_PLAN_BATCH } = await import('../loops/dev-review/run-control/batch-record.js')
    return run.runBatch({ ...options, tranche: EVERY_PLAN_BATCH, everyPlan: true }, hooks)
  }
  await run.runQueueDryRun(input, { onTable: hooks?.onTable ?? ((table) => console.log(table)) })
  return { record: null, exitCode: 0 }
}

export async function runPause(
  input: Parameters<typeof import('../loops/dev-review/run-control/host-pause.js').runPauseCommand>[0]
) {
  const { runPauseCommand } = await import('../loops/dev-review/run-control/host-pause.js')
  return runPauseCommand(input)
}

/** `tranche` null: the batch over every plan. */
export async function readBatchStatus(tranche: string | null, json: boolean): Promise<string> {
  const { batchStatus } = await import('../loops/dev-review/run-control/batch-status.js')
  return batchStatus(tranche, json)
}
