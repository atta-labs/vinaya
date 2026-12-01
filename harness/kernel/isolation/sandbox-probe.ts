/**
 * The vendor-neutral half of the pre-spawn sandbox probe: the marker a probe
 * command prints, the probe's time budget, the run and result shapes, the
 * runner type, and the real runner that spawns the probe. Each vendor's own
 * argument builder and result reader live with that vendor's sandbox in its
 * adapter (`harness/kernel/adapters/agents/claude-code/sandbox.ts`,
 * `harness/kernel/adapters/agents/codex/sandbox.ts`).
 */

import { spawn } from 'node:child_process'

/** What a sandboxed probe command prints; the probe passes only when the sandbox's own output carries it. */
export const SANDBOX_PROBE_MARKER = 'vinaya-sandbox-probe-ok'

/** Long enough for one model turn on a slow host; the probe refuses the dispatch past it. */
export const SANDBOX_PROBE_TIMEOUT_MS = 120_000

export type SandboxProbeRun = {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

export type SandboxProbeRunner = (input: {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly stdin: string
  readonly timeoutMs: number
}) => Promise<SandboxProbeRun>

export type SandboxProbeResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly error: string
      /** Set when the Claude probe's turn ran no command, so the failure is not the sandbox's own. */
      readonly noCommandRan?: true
    }

/** Keeps a quoted sandbox error to a readable size in a refusal line. */
export function quoteProbeOutput(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > 2000 ? `${trimmed.slice(0, 2000)}…` : trimmed
}

/** Spawns the probe asynchronously, kills it at its budget, and never throws. */
export const runRealSandboxProbe: SandboxProbeRunner = (input) =>
  new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(input.command, [...input.args], {
        cwd: input.cwd,
        env: input.env,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (err) {
      resolve({ exitCode: null, stdout: '', stderr: (err as Error).message, timedOut: false })
      return
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, input.timeoutMs)
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (err) => {
      stderr += err.message
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code, stdout, stderr, timedOut })
    })
    child.stdin?.on('error', () => {
      // a child that exits before reading its prompt is judged by its output.
    })
    child.stdin?.end(input.stdin)
  })
