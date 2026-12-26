import {
  runRealSandboxProbe,
  SANDBOX_PROBE_TIMEOUT_MS,
  SANDBOX_PROBE_MARKER,
  type SandboxProbeResult,
  type SandboxProbeRunner
} from '@harness/kernel/isolation/sandbox-probe.js'
import { CLAUDE_SANDBOX_PROBE_PROMPT, claudeSandboxProbeArgs, readClaudeSandboxProbe } from './claude-code/sandbox.js'
import { codexSandboxProbeArgs, readCodexSandboxProbe } from './codex/sandbox.js'

export type SandboxProbePlan =
  | {
      readonly agent: 'claude'
      readonly binaryPath: string
      readonly cwd: string
      readonly env: NodeJS.ProcessEnv
      /** The dispatch's own settings file, carrying its `sandbox` block. */
      readonly settingsPath: string
    }
  | {
      readonly agent: 'codex'
      readonly binaryPath: string
      readonly cwd: string
      /** Carries the dispatch's staged `CODEX_HOME`. */
      readonly env: NodeJS.ProcessEnv
      /** The staged `config.toml` the dispatch's `CODEX_HOME` holds. */
      readonly configToml: string
      /** Adds the dispatch's own extra writable roots to the probe's argv, as the dispatch receives them. */
      readonly withWritableDirs: (args: readonly string[]) => string[]
    }

/**
 * Runs one trivial command through the agent's real sandbox, configured as
 * the dispatch is, and judges it from the sandbox's own output. Linux only:
 * on any other platform nothing runs and the result is `ok`. Claude Code has
 * no command that runs one line in its sandbox without a model turn, so the
 * Claude probe is one short print-mode turn asked to run the marker command;
 * Codex has `codex sandbox`, so its probe starts no model at all.
 */
export async function probeAgentSandbox(
  plan: SandboxProbePlan,
  deps: { readonly platform: NodeJS.Platform; readonly run: SandboxProbeRunner } = {
    platform: process.platform,
    run: runRealSandboxProbe
  }
): Promise<SandboxProbeResult> {
  if (deps.platform !== 'linux') return { ok: true }
  if (plan.agent === 'claude') {
    const runOnce = async (): Promise<SandboxProbeResult> =>
      readClaudeSandboxProbe(
        await deps.run({
          command: plan.binaryPath,
          args: claudeSandboxProbeArgs(plan.settingsPath),
          cwd: plan.cwd,
          env: plan.env,
          stdin: CLAUDE_SANDBOX_PROBE_PROMPT,
          timeoutMs: SANDBOX_PROBE_TIMEOUT_MS
        })
      )
    const first = await runOnce()
    // A turn that ran no command says nothing about the sandbox; one more
    // turn rules out a passing model or service hiccup before refusing.
    return !first.ok && first.noCommandRan === true ? runOnce() : first
  }
  const baseArgs = codexSandboxProbeArgs(plan.configToml)
  if (baseArgs === null) {
    return {
      ok: false,
      error: 'the staged Codex config names no permission profile and no sandbox_mode, so its sandbox cannot be probed'
    }
  }
  const run = await deps.run({
    command: plan.binaryPath,
    args: [...plan.withWritableDirs(baseArgs), '--', 'echo', SANDBOX_PROBE_MARKER],
    cwd: plan.cwd,
    env: plan.env,
    stdin: '',
    timeoutMs: SANDBOX_PROBE_TIMEOUT_MS
  })
  return readCodexSandboxProbe(run)
}
