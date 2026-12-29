import { parseArgs } from 'node:util'
import { isSafeRepoSegment } from '@harness/kernel/run-paths'
import { BATCH_LOG_FILE_ENV } from '@harness/workflow/loops/dev-review/run-control/batch-background.js'
import { BATCH_SUPERVISOR_ENV } from '@harness/workflow/loops/dev-review/run-control/batch-source-copies.js'
import { type BatchStatusReader, printBatchStatus } from '../lib/batch-status.js'
import { type BunCheck, refusedWithoutBun } from '../lib/require-bun.js'
import { type GateReadDeps, LIVE_GATE_READ, warnWhenGateCannotStart } from './build.js'

type BatchRunInput = {
  tranche: string
  agent: 'claude' | 'codex'
  model?: string | undefined
  effort?: string | undefined
  capacity?: number
  background?: boolean
}

/** The batch over every plan: the options of a batch of one plan, and no plan name. */
type EveryPlanInput = Omit<BatchRunInput, 'tranche'> & { all: true }

type BatchHandle = { pid: number; logFile: string | null; started: boolean }

const USAGE =
  'Usage: vinaya batch run <tranche> --agent <claude|codex> [--model <model>] [--effort <low|medium|high|xhigh>] [--capacity <n>] [--background]\n       vinaya batch run --all --agent <claude|codex> [--model <model>] [--effort <low|medium|high|xhigh>] [--capacity <n>] [--background]\n       vinaya batch run --all --dry-run [--capacity <n>]'

/** The list across plans: it starts nothing, so it takes no plan name and no agent. */
type QueueInput = { all: true; capacity?: number }

function parseCapacity(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const capacity = Number(raw)
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(capacity) || capacity < 1) {
    throw new Error('--capacity requires a positive integer.')
  }
  return capacity
}

function parseBatchArgs(args: string[]): BatchRunInput | EveryPlanInput | QueueInput {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      capacity: { type: 'string' },
      background: { type: 'boolean' },
      all: { type: 'boolean' },
      'dry-run': { type: 'boolean' }
    }
  })
  const [tranche] = positionals
  const all = values.all === true
  const dryRun = values['dry-run'] === true
  if (all && positionals.length > 0) throw new Error('--all takes every plan: it takes no tranche slug.')
  if (dryRun && !all) throw new Error('--dry-run works only together with --all.')
  if (all && dryRun) {
    if (values.background === true) throw new Error('--background has nothing to run with --dry-run.')
    const capacity = parseCapacity(values.capacity)
    return { all: true, ...(capacity === undefined ? {} : { capacity }) }
  }
  if (!all && (positionals.length !== 1 || !tranche || !isSafeRepoSegment(tranche))) {
    throw new Error('Provide one valid tranche slug.')
  }
  const { agent, model } = values
  if (agent !== 'claude' && agent !== 'codex') throw new Error('--agent requires claude or codex.')
  if (model !== undefined && model.trim().length === 0) throw new Error('--model requires a model name.')

  const { effort } = values

  const capacity = parseCapacity(values.capacity)
  return {
    ...(all ? { all: true as const } : { tranche: tranche as string }),
    agent,
    model,
    effort,
    ...(capacity === undefined ? {} : { capacity }),
    ...(values.background === true ? { background: true } : {})
  }
}

function printHandle(handle: BatchHandle): void {
  console.log(`${handle.started ? 'Batch running in the background' : 'Batch already running'}: process ${handle.pid}`)
  if (handle.logFile === null) {
    console.log('Log file: none (it runs in a terminal)')
  } else {
    console.log(`Log file: ${handle.logFile}`)
    console.log(`Follow the log: tail -f ${handle.logFile}`)
  }
  console.log(`Stop the batch: kill ${handle.pid}`)
}

export async function batchRunCommand(
  args: string[],
  runBatch: (
    input: BatchRunInput | EveryPlanInput | QueueInput,
    hooks: {
      onRecord: (record: unknown) => void
      onBackground: (handle: BatchHandle) => void
      onTable: (table: string) => void
    }
  ) => Promise<{ exitCode: number }>,
  bun: BunCheck,
  gate: GateReadDeps = LIVE_GATE_READ
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(USAGE)
    return
  }

  let input: BatchRunInput | EveryPlanInput | QueueInput
  try {
    input = parseBatchArgs(args)
  } catch (error) {
    console.error(`vinaya batch run: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    process.exitCode = 2
    return
  }
  // The list across plans, `--dry-run`, is the one form with no agent: it starts nothing, so it needs no Bun.
  if ('agent' in input && refusedWithoutBun('batch run', bun)) return
  // The batch's own processes, the background one and the one on new source, run this command again: the person
  // was told by the command that started the batch.
  const startedByBatch =
    process.env[BATCH_LOG_FILE_ENV] !== undefined || process.env[BATCH_SUPERVISOR_ENV] !== undefined
  if ('agent' in input && !startedByBatch) await warnWhenGateCannotStart(gate)
  const onTable = (table: string) => console.log(table)
  // Neither of these prints a record first, so a failure is one message.
  if (!('agent' in input) || input.background) {
    try {
      const { exitCode } = await runBatch(input, { onRecord: () => undefined, onBackground: printHandle, onTable })
      process.exitCode = exitCode
    } catch (error) {
      console.error(`vinaya batch run: ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    }
    return
  }
  const { exitCode } = await runBatch(input, {
    onRecord: (record) => console.log(JSON.stringify(record, null, 2)),
    onBackground: printHandle,
    onTable
  })
  process.exitCode = exitCode
}

export async function batchStatusCommand(args: string[], read: BatchStatusReader): Promise<void> {
  const usage = 'Usage: vinaya batch status <tranche> [--json]\n       vinaya batch status --all [--json]'
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(usage)
    return
  }
  let tranche: string | null
  let json: boolean
  try {
    const options = { json: { type: 'boolean' }, all: { type: 'boolean' } } as const
    const parsed = parseArgs({ args, options, allowPositionals: true })
    const [slug] = parsed.positionals
    const all = parsed.values.all === true
    if (all && parsed.positionals.length > 0) throw new Error('--all takes every plan: it takes no tranche slug.')
    if (!all && (parsed.positionals.length !== 1 || !slug || !isSafeRepoSegment(slug))) {
      throw new Error('Provide one valid tranche slug.')
    }
    tranche = all ? null : (slug as string)
    json = parsed.values.json === true
  } catch (error) {
    console.error(`vinaya batch status: ${error instanceof Error ? error.message : String(error)}\n${usage}`)
    process.exitCode = 2
    return
  }
  await printBatchStatus(read, tranche, json)
}
