import { parseArgs } from 'node:util'
import { isSafeRepoSegment } from '@harness/kernel/run-paths'
import { runQueueDryRun } from '@harness/workflow/integration/cli-services.js'
import { type BatchStatusReader, printBatchStatus } from '../lib/batch-status.js'

type BatchRunInput = {
  tranche: string
  agent: 'claude' | 'codex'
  model?: string | undefined
  effort?: string | undefined
  capacity?: number
  background?: boolean
}

type BatchHandle = { pid: number; logFile: string | null; started: boolean }

const USAGE =
  'Usage: vinaya batch run <tranche> --agent <claude|codex> [--model <model>] [--effort <low|medium|high|xhigh>] [--capacity <n>] [--background]\n       vinaya batch run --all --dry-run [--capacity <n>]'

/** The list across plans: it starts nothing, so it takes no plan name and no agent. */
type QueueInput = { all: true; capacity?: number }

type QueueDryRun = (input: { capacity?: number }, hooks: { onTable: (table: string) => void }) => Promise<void>

function parseCapacity(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const capacity = Number(raw)
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(capacity) || capacity < 1) {
    throw new Error('--capacity requires a positive integer.')
  }
  return capacity
}

function parseBatchArgs(args: string[]): BatchRunInput | QueueInput {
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
  if (all && positionals.length > 0) throw new Error('--all lists every plan: it takes no tranche slug.')
  if (dryRun && !all) throw new Error('--dry-run works only together with --all.')
  if (all && !dryRun) throw new Error('--all works only together with --dry-run: it starts nothing yet.')
  if (all) {
    if (values.background === true) throw new Error('--background has nothing to run with --dry-run.')
    const capacity = parseCapacity(values.capacity)
    return { all: true, ...(capacity === undefined ? {} : { capacity }) }
  }
  if (positionals.length !== 1 || !tranche || !isSafeRepoSegment(tranche)) {
    throw new Error('Provide one valid tranche slug.')
  }
  const { agent, model } = values
  if (agent !== 'claude' && agent !== 'codex') throw new Error('--agent requires claude or codex.')
  if (model !== undefined && model.trim().length === 0) throw new Error('--model requires a model name.')

  const { effort } = values

  const capacity = parseCapacity(values.capacity)
  return {
    tranche,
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
    input: BatchRunInput,
    hooks: { onRecord: (record: unknown) => void; onBackground: (handle: BatchHandle) => void }
  ) => Promise<{ exitCode: number }>,
  dryRun: QueueDryRun = runQueueDryRun
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(USAGE)
    return
  }

  let input: BatchRunInput | QueueInput
  try {
    input = parseBatchArgs(args)
  } catch (error) {
    console.error(`vinaya batch run: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    process.exitCode = 2
    return
  }
  if ('all' in input) {
    try {
      await dryRun(input.capacity === undefined ? {} : { capacity: input.capacity }, {
        onTable: (table) => console.log(table)
      })
    } catch (error) {
      console.error(`vinaya batch run: ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    }
    return
  }
  if (input.background) {
    try {
      const { exitCode } = await runBatch(input, { onRecord: () => undefined, onBackground: printHandle })
      process.exitCode = exitCode
    } catch (error) {
      console.error(`vinaya batch run: ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    }
    return
  }
  const { exitCode } = await runBatch(input, {
    onRecord: (record) => console.log(JSON.stringify(record, null, 2)),
    onBackground: printHandle
  })
  process.exitCode = exitCode
}

export async function batchStatusCommand(args: string[], read: BatchStatusReader): Promise<void> {
  const usage = 'Usage: vinaya batch status <tranche> [--json]'
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(usage)
    return
  }
  let tranche: string
  let json: boolean
  try {
    const parsed = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true })
    const [slug] = parsed.positionals
    if (parsed.positionals.length !== 1 || !slug || !isSafeRepoSegment(slug)) {
      throw new Error('Provide one valid tranche slug.')
    }
    tranche = slug
    json = parsed.values.json === true
  } catch (error) {
    console.error(`vinaya batch status: ${error instanceof Error ? error.message : String(error)}\n${usage}`)
    process.exitCode = 2
    return
  }
  await printBatchStatus(read, tranche, json)
}
