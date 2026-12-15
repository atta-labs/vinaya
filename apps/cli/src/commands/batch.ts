import { parseArgs } from 'node:util'
import { isSafeRepoSegment } from '@harness/kernel/run-paths'
import { type BatchStatusReader, printBatchStatus } from '../lib/batch-status.js'

type BatchRunInput = {
  tranche: string
  agent: 'claude' | 'codex'
  model?: string | undefined
  effort?: string | undefined
  capacity?: number
}

const USAGE =
  'Usage: vinaya batch run <tranche> --agent <claude|codex> [--model <model>] [--effort <low|medium|high|xhigh>] [--capacity <n>]'

function parseBatchArgs(args: string[]): BatchRunInput {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      capacity: { type: 'string' }
    }
  })
  const [tranche] = positionals
  if (positionals.length !== 1 || !tranche || !isSafeRepoSegment(tranche)) {
    throw new Error('Provide one valid tranche slug.')
  }
  const { agent, model } = values
  if (agent !== 'claude' && agent !== 'codex') throw new Error('--agent requires claude or codex.')
  if (model !== undefined && model.trim().length === 0) throw new Error('--model requires a model name.')

  const { effort } = values

  const capacity = values.capacity === undefined ? undefined : Number(values.capacity)
  if (
    capacity !== undefined &&
    (!/^[0-9]+$/.test(values.capacity ?? '') || !Number.isSafeInteger(capacity) || capacity < 1)
  ) {
    throw new Error('--capacity requires a positive integer.')
  }
  return { tranche, agent, model, effort, ...(capacity === undefined ? {} : { capacity }) }
}

export async function batchRunCommand(
  args: string[],
  runBatch: (input: BatchRunInput, hooks: { onRecord: (record: unknown) => void }) => Promise<{ exitCode: number }>
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(USAGE)
    return
  }

  let input: BatchRunInput
  try {
    input = parseBatchArgs(args)
  } catch (error) {
    console.error(`vinaya batch run: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    process.exitCode = 2
    return
  }
  const { exitCode } = await runBatch(input, { onRecord: (record) => console.log(JSON.stringify(record, null, 2)) })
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
