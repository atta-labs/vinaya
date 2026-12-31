/**
 * `vinaya dispatch <role> --agent claude|codex --prompt-file <path>`.
 * Thin argv-parsing shim over
 * `dispatchRole` (`../lib/dispatch.js`) — the real spawn/timeout/attribution
 * logic lives there, including where its own log lines are delivered (the
 * `logs` setting, `../../../../harness/kernel/log/log-sink.js`). This command runs no flush of its
 * own after the dispatch returns: events reach their configured destination
 * live, as `dispatchRole` emits them, so there is nothing left to ship in a
 * trailing step.
 */

import { isEntryPoint } from '@harness/kernel/gates/checks/entry-point.js'
import { readFileSync } from 'node:fs'
import type { Role } from '@harness/kernel/log/schema'
import { VINAYA_LOG_ROLE_NAMES } from '@harness/workflow/integration/log/log-roles'
import {
  AGENT_VENDOR_NAMES,
  dispatchRole,
  installVinayaLogSinkFactory,
  installVinayaCheckRegistry,
  isAgentVendor,
  DISPATCH_EFFORT_REFUSAL,
  parseDispatchEffort,
  type AgentVendor
} from '../dispatch.js'
import { loadConfig, withPersonalSettings } from '@harness/workflow/integration/config/compose.js'
import { printJson } from '@harness/kernel/effects/envelope.js'

// The process's Log sink factory, for the entry point to install before any command runs.
export { installVinayaLogSinkFactory, installVinayaCheckRegistry }

type ParsedArgs = {
  role: string | undefined
  agent: string | undefined
  model: string | undefined
  effort: string | undefined
  effortFlagPresent: boolean
  promptFile: string | undefined
  task: number | undefined
  pr: number | undefined
  round: number | undefined
  resume: string | undefined
  roleLogPath: string | undefined
  json: boolean
  /** Threads `DispatchOpts.unattended` — see that field's own doc comment. Off by default: a manual `vinaya dispatch` invocation is attended unless this flag says otherwise. */
  unattended: boolean
  /** Any `--flag`-shaped or stray positional token this parser does not
   * recognize — `dispatchCommand` refuses rather than silently dropping it.
   * Found live: an unrecognized `--tranche` flag on this command was
   * silently ignored while every other flag still took effect, so a
   * malformed manual-recovery command actually started a real developer
   * while appearing (by the presence of an unknown flag) like it might not
   * have. */
  unknown: string[]
}

const KNOWN_FLAGS = [
  '--agent',
  '--model',
  '--effort',
  '--prompt-file',
  '--task',
  '--pr',
  '--round',
  '--resume',
  '--role-log-path',
  '--json',
  '--unattended'
]

function parseArgs(args: string[]): ParsedArgs {
  const role = args[0]
  let agent: string | undefined
  let model: string | undefined
  let effort: string | undefined
  let effortFlagPresent = false
  let promptFile: string | undefined
  let task: number | undefined
  let pr: number | undefined
  let round: number | undefined
  let resume: string | undefined
  let roleLogPath: string | undefined
  let json = false
  let unattended = false
  const unknown: string[] = []
  for (let i = 1; i < args.length; i++) {
    const a = args[i]
    if (a === '--agent') agent = args[++i]
    else if (a === '--model') model = args[++i]
    else if (a === '--effort') {
      effortFlagPresent = true
      effort = args[++i]
    } else if (a === '--prompt-file') promptFile = args[++i]
    else if (a === '--task') task = Number(args[++i])
    else if (a === '--pr') pr = Number(args[++i])
    else if (a === '--round') round = Number(args[++i])
    else if (a === '--resume') resume = args[++i]
    else if (a === '--role-log-path') roleLogPath = args[++i]
    else if (a === '--json') json = true
    else if (a === '--unattended') unattended = true
    else if (a !== undefined) unknown.push(a)
  }
  return {
    role,
    agent,
    model,
    effort,
    effortFlagPresent,
    promptFile,
    task,
    pr,
    round,
    resume,
    roleLogPath,
    json,
    unattended,
    unknown
  }
}

export async function dispatchCommand(args: string[]): Promise<void> {
  const parsed = parseArgs(args)

  if (parsed.unknown.length > 0) {
    process.stderr.write(
      `vinaya dispatch: unrecognized flag${parsed.unknown.length > 1 ? 's' : ''} ${parsed.unknown.map((f) => `'${f}'`).join(', ')} — expected one of ${KNOWN_FLAGS.join(', ')}\n`
    )
    process.exit(1)
  }

  // Only a named effort reaches the vendor: omitted, its own configured default decides, as for `--model`.
  const effort = parsed.effortFlagPresent ? parseDispatchEffort(parsed.effort) : undefined
  if (effort === null) {
    process.stderr.write(`vinaya dispatch: ${DISPATCH_EFFORT_REFUSAL}\n`)
    process.exit(1)
  }

  if (!parsed.role || !VINAYA_LOG_ROLE_NAMES.includes(parsed.role)) {
    process.stderr.write(
      `vinaya dispatch: invalid role '${parsed.role ?? '(none)'}' — expected one of ${VINAYA_LOG_ROLE_NAMES.join(', ')}\n`
    )
    process.exit(1)
  }
  const role = parsed.role as Role

  let agentRaw = parsed.agent
  if (agentRaw === undefined) {
    try {
      agentRaw = withPersonalSettings(loadConfig(), ['dispatch.agent'])?.dispatch?.agent
    } catch (error) {
      process.stderr.write(`vinaya dispatch: ${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    }
  }
  if (!agentRaw) {
    process.stderr.write(
      'vinaya dispatch: --agent <claude|codex> is required (or set dispatch.agent in vinaya.config.json)\n'
    )
    process.exit(1)
  }
  if (!isAgentVendor(agentRaw)) {
    process.stderr.write(
      `vinaya dispatch: invalid vendor '${agentRaw}' — expected one of ${AGENT_VENDOR_NAMES.join(', ')}\n`
    )
    process.exit(1)
  }
  const agent: AgentVendor = agentRaw

  if (!parsed.promptFile) {
    process.stderr.write('vinaya dispatch: --prompt-file <path> is required\n')
    process.exit(1)
  }
  const promptFile = parsed.promptFile

  let prompt: string
  try {
    prompt = readFileSync(promptFile, 'utf8')
  } catch (err) {
    process.stderr.write(
      `vinaya dispatch: could not read --prompt-file '${promptFile}': ${err instanceof Error ? err.message : String(err)}\n`
    )
    process.exit(1)
    return
  }

  const handle = await dispatchRole(role, agent, prompt, {
    task: parsed.task,
    pr: parsed.pr,
    round: parsed.round,
    resumeId: parsed.resume,
    model: parsed.model,
    ...(effort ? { effort } : {}),
    promptFile,
    roleLogPath: parsed.roleLogPath,
    unattended: parsed.unattended
  })

  if (parsed.json) {
    printJson({
      exitCode: handle.exitCode,
      durationMs: handle.durationMs,
      usage: handle.usage,
      resumeId: handle.resumeId,
      timedOut: handle.timedOut,
      failureReason: handle.failureReason ?? null
    })
  } else if (handle.failureReason) {
    process.stderr.write(`vinaya dispatch: ${role} via ${agent} failed (${handle.failureReason})\n`)
  } else {
    process.stdout.write(
      `vinaya dispatch: ${role} via ${agent} completed in ${handle.durationMs}ms (resumeId: ${handle.resumeId ?? 'none'})\n`
    )
  }

  if (handle.failureReason) process.exit(1)
}

// Run as a program (`vinaya-dispatch`): started through the shared program entry.
if (isEntryPoint(import.meta.url, 'dispatch')) {
  const { runProgram } = await import('@harness/workflow/tools/program-entry.js')
  await runProgram('dispatch', async (argv: string[]) => {
    await dispatchCommand(argv)
  })
}
