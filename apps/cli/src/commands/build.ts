import { parseArgs } from 'node:util'
import { type BunCheck, refusedWithoutBun } from '../lib/require-bun.js'

const USAGE = [
  'Usage: vinaya build <document> --agent <claude|codex> [--model <model>]',
  '   or: vinaya build --approve <fingerprint>',
  '',
  '--model names the model that plans the document and runs the batch; --approve keeps it. The plan review takes',
  '`planning.reviewModel` from vinaya.config.json.'
].join('\n')

type BuildInput = { document: string; agent: 'claude' | 'codex'; model?: string } | { approve: string }

/** Parses one document with `--agent`, or `--approve` alone; `null` for anything else. */
export function parseBuildArgs(args: readonly string[]): BuildInput | null {
  let parsed: {
    values: { agent?: string | undefined; approve?: string | undefined; model?: string | undefined }
    positionals: string[]
  }
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { agent: { type: 'string' }, approve: { type: 'string' }, model: { type: 'string' } }
    })
  } catch {
    return null
  }
  const { agent, approve, model } = parsed.values
  if (model !== undefined && !/^\S+$/.test(model)) return null
  const [document] = parsed.positionals
  if (approve !== undefined) {
    return agent === undefined && model === undefined && document === undefined && /^\S+$/.test(approve)
      ? { approve }
      : null
  }
  if (parsed.positionals.length !== 1 || !document || (agent !== 'claude' && agent !== 'codex')) return null
  return { document, agent, ...(model === undefined ? {} : { model }) }
}

/** Parse the document and its vendor, or the fingerprint to approve, then run the one build function. */
export async function buildCommand(
  args: string[],
  runBuild: (input: BuildInput) => Promise<{ kind: 'stopped' | 'started' | 'refused'; message: string }>,
  bun: BunCheck
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const input = parseBuildArgs(args)
  if (input === null) {
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (refusedWithoutBun('build', bun)) return
  const result = await runBuild(input)
  if (result.kind === 'refused') {
    console.error(result.message)
    process.exitCode = 3
  } else {
    process.stdout.write(`${result.message}\n`)
  }
}
