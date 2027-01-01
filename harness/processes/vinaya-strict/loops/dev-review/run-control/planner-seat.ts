/**
 * What a command that starts a Planner for the Principal shares: the Planner's tool server and the client that calls
 * its real operations, the Planner dispatch without the approval and publish tools, and the approving run's own
 * guards, approval and publication. `vinaya vibe ship` and `vinaya build` are its two callers.
 */

import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { stripCode } from '@harness/kernel/adapters/code-host/github/strip-code.js'
import { projectFieldFromBody } from '@harness/workflow/tools/task-contract/forge/list-tasks.js'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label.js'
import { trancheLabel } from '@harness/workflow/tools/task-contract/forge/labels.js'
import { quietRepositoryTracker, type TrackerSource } from '@harness/workflow/tools/task-contract/forge/task-tracker.js'
import { cliEntryFor, programFile } from '@harness/workflow/tools/programs.js'
import type { dispatchRole, PlannerSeatRegistration } from '../dispatch/dispatch.js'
import type { BuildStopKind } from './start-refusal.js'

/** The planner tools the dispatched Planner never holds: only the command's second invocation approves and publishes. */
export const WITHHELD_PLANNER_TOOLS = ['plan_approve', 'plan_publish'] as const

/** Replaces the live Project declaration, or removes it for comparison. Preserves examples and line endings. */
export function replaceVibeIssueProject(body: string, project: string | null): string | null {
  // stripCode blanks block code without changing line numbers and keeps backticks around project names.
  const prose = stripCode(body, { inlineSpans: 'keep' })
  const field = /^[^\S\r\n]*(?:\*\*)?Project(?:\(s\))?(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.+)$/im.exec(prose)
  if (field === null) return null
  const start = prose.slice(0, field.index).split('\n').length - 1
  const lines = field[0].split('\n')
  const parts = body.split(/(\r\n?|\n)/)
  // A multiline declaration cannot consume masked examples between the label and its value.
  if (!lines.every((line, index) => line === parts[(start + index) * 2])) return null
  parts.splice(start * 2, lines.length * 2 - 1, project === null ? '' : `**Project:** ${project}`)
  const updated = parts.join('')
  if (project === null) return updated
  const parsed = projectFieldFromBody(updated)
  return parsed.declared && !parsed.unreadable && parsed.unparsed.length === 0 && parsed.names.join(', ') === project
    ? updated
    : null
}

/** An agent's usage limit a step met: whose it is, and when it resets, `null` when no time was given. */
export type LimitMet = { agent: 'claude' | 'codex'; resetAtMs: number | null }

/** One answer of the Planner's tool server: the tool's result, or the refusal's message and every finding it carries. */
export type PlannerCall =
  | { ok: true; result: Record<string, unknown> }
  | {
      ok: false
      message: string
      findings?: readonly string[]
      busy?: true
      usageLimit?: LimitMet
      /** Why a plan review round produced no review. */
      lostReview?: string
    }

/** A connection to the Planner's tool server, over which the command calls the real planner operations. */
export type PlannerSeatClient = {
  call: (tool: string, args: Record<string, unknown>) => Promise<PlannerCall>
  close: () => void
}

export class Refusal extends Error {
  constructor(
    message: string,
    readonly stop?: BuildStopKind | 'unrecorded'
  ) {
    super(message)
  }
}
/** A step an agent's usage limit ended: a caller may wait for the reset; any other stops as on every refusal. */
export class UsageLimitRefusal extends Refusal {
  constructor(
    message: string,
    readonly limit: LimitMet
  ) {
    super(message, 'usage_limit')
  }
}
/** A plan review round that produced no review: `said` is the tool's own account, `reason` why it was lost. */
export class LostReviewRefusal extends Refusal {
  constructor(
    message: string,
    readonly said: string,
    readonly reason: string,
    stop?: Refusal['stop']
  ) {
    super(message, stop)
  }
}
export const refuse = (message: string, stop?: Refusal['stop']): never => {
  throw new Refusal(message, stop)
}

export function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

export function tryGit(cwd: string, args: readonly string[]): string | null {
  try {
    return git(cwd, args)
  } catch {
    return null
  }
}

/**
 * The Planner's tool server program and its seat argument. It runs with `bun`:
 * the plan review it serves keeps its checkpoints in Bun's SQLite, which is
 * also why this module never imports the planner operations itself.
 */
export function plannerSeatServer(): { command: string; args: string[] } {
  return { command: 'bun', args: [programFile('task-tools-serve'), '--seat', 'planner'] }
}

/** The usage limit a finding carries as fields, or `null`. */
function limitOf(value: unknown): LimitMet | null {
  const { agent, resetAtMs } = (value ?? {}) as { agent?: unknown; resetAtMs?: unknown }
  if (agent !== 'claude' && agent !== 'codex') return null
  return { agent, resetAtMs: typeof resetAtMs === 'number' ? resetAtMs : null }
}

/**
 * What a refusal's `detail` lists as JSON: the messages of its findings, or none when it lists none, whether one says
 * another operation holds the plan, the usage limit one of them names and why a plan review was lost.
 */
export function refusalFindings(detail: unknown): {
  findings: string[]
  busy?: true
  usageLimit?: LimitMet
  lostReview?: string
} {
  try {
    const listed = JSON.parse(String(detail)) as {
      message?: unknown
      busy?: unknown
      usageLimit?: unknown
      lostReview?: unknown
    }[]
    if (!Array.isArray(listed)) return { findings: [] }
    const findings = listed.map((f) => String(f?.message ?? '')).filter((m) => m !== '')
    const usageLimit = listed.map((f) => limitOf(f?.usageLimit)).find((limit) => limit !== null)
    const lostReview = listed.map((f) => f?.lostReview).find((reason) => typeof reason === 'string')
    return {
      findings,
      ...(lostReview === undefined ? {} : { lostReview }),
      ...(listed.some((f) => f?.busy === true) ? { busy: true as const } : {}),
      ...(usageLimit ? { usageLimit } : {})
    }
  } catch {
    return { findings: [] }
  }
}

/**
 * Starts the Planner's tool server in `cwd`, under `env` and named `client`, and speaks its line-delimited JSON-RPC
 * over standard input and output.
 */
export function startPlannerSeat(cwd: string, client: string, env: NodeJS.ProcessEnv = process.env): PlannerSeatClient {
  const server = plannerSeatServer()
  const child = spawn(server.command, server.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map<number, (message: Record<string, unknown>) => void>()
  let stderr = ''
  let ended: string | null = null
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000)
  })
  const fail = (why: string) => {
    ended = why
    for (const resolve of pending.values()) resolve({ error: { message: why } })
    pending.clear()
  }
  child.on('error', (error) => fail(`the Planner's tool server could not start: ${error.message}`))
  child.on('exit', (code) => fail(`the Planner's tool server exited (${code}): ${stderr.trim()}`))
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message: Record<string, unknown>
    try {
      message = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const resolve = typeof message.id === 'number' ? pending.get(message.id) : undefined
    if (resolve) {
      pending.delete(message.id as number)
      resolve(message)
    }
  })
  let nextId = 1
  const request = (method: string, params: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      if (ended !== null) return resolve({ error: { message: ended } })
      const id = nextId++
      pending.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const ready = request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: client, version: '1' }
  }).then(() => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`))
  return {
    call: async (tool, args) => {
      await ready
      const answer = await request('tools/call', { name: tool, arguments: args })
      const error = answer.error as { message?: string } | undefined
      if (error) return { ok: false, message: error.message ?? 'the call failed' }
      const result = answer.result as { isError?: boolean; structuredContent?: Record<string, unknown> } | undefined
      const content = result?.structuredContent ?? {}
      if (result?.isError) {
        const refusal = content.error as { message?: string; detail?: unknown } | undefined
        return {
          ok: false,
          message: refusal?.message ?? JSON.stringify(content),
          ...refusalFindings(refusal?.detail)
        }
      }
      return { ok: true, result: content }
    },
    close: () => {
      child.stdin.end()
      child.kill()
    }
  }
}

/** Calls one planner tool and refuses with `what` and the tool's own refusal, every finding of it, when it refuses. */
export async function callPlanner(
  seat: PlannerSeatClient,
  tool: string,
  args: Record<string, unknown>,
  what: string,
  stop?: BuildStopKind
): Promise<Record<string, unknown>> {
  let answer: PlannerCall
  try {
    answer = await seat.call(tool, args)
  } catch (error) {
    if (stop === undefined) throw error
    return refuse(error instanceof Error ? error.message : String(error), stop)
  }
  if (answer.ok) return answer.result
  if (answer.usageLimit) throw new UsageLimitRefusal(refusalText(what, answer), answer.usageLimit)
  if (answer.lostReview) throw new LostReviewRefusal(refusalText(what, answer), answer.message, answer.lostReview, stop)
  return refuse(refusalText(what, answer), answer.busy ? 'unrecorded' : stop)
}

/** `what` and the tool's own refusal, every finding of it. */
export function refusalText(what: string, answer: Extract<PlannerCall, { ok: false }>): string {
  const findings = answer.findings ?? []
  return findings.length > 1 ? `${what}:\n${findings.map((f) => `- ${f}`).join('\n')}` : `${what}: ${answer.message}`
}

function quoteShellPath(path: string): string {
  return /^[A-Za-z0-9_./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`
}

/** The command line that prints the Planner's doctrine, used in the prompt and the seat's shell permissions. */
export const plannerDoctrineCommand = (): string =>
  `${quoteShellPath(process.execPath)} ${quoteShellPath(cliEntryFor())} doctrine --role planner --print`

/** The dispatched Planner's tool server and permissions. */
export const dispatchedPlannerSeat = (): PlannerSeatRegistration => ({
  ...plannerSeatServer(),
  withheldTools: WITHHELD_PLANNER_TOOLS,
  allowedShellCommands: [plannerDoctrineCommand()]
})

/** The login the tracker knows this machine's credential by, or `null` when it cannot be read. */
export async function readForgeLogin(source: TrackerSource = quietRepositoryTracker): Promise<string | null> {
  try {
    return await (await source()).authenticatedUser()
  } catch {
    return null
  }
}

/** Whether the tracker already holds an open or closed Issue of this tranche; rejects when it cannot be read. */
export async function planTrancheHasIssues(
  tranche: string,
  source: TrackerSource = quietRepositoryTracker
): Promise<boolean> {
  const tracker = await source()
  const held = await tracker.listTasks({ state: 'all', labels: [trancheLabel(tranche)], omitBody: true, limit: 1 })
  return held.length > 0
}

/** What to do about a failed Planner, from the agent's own error: sign in again when that is what it says. */
function nextStep(agent: 'claude' | 'codex', said: string): string {
  return /authenticat|oauth|\blog(ged)?[ -]?in\b|\bsign(ed)?[ -]?in\b|\b401\b|api key/i.test(said)
    ? `Sign in again with \`${agent === 'claude' ? 'claude auth login' : 'codex login'}\`, then run the command again.`
    : 'Fix that, then run the command again.'
}

/**
 * Dispatches one Planner on `agent` with `prompt` in `cwd`, and refuses when the
 * dispatch fails, naming the agent's own reason and what to do next.
 */
export async function dispatchPlanner(
  deps: { cwd: string; dispatch: typeof dispatchRole; plannerSeat: () => PlannerSeatRegistration; model?: string },
  agent: 'claude' | 'codex',
  prompt: string,
  correction?: { tranche: string; fingerprint: string }
): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'vinaya-planner-prompt-'))
  let handle: Awaited<ReturnType<typeof dispatchRole>>
  try {
    const promptFile = join(scratch, 'planner-prompt.md')
    writeFileSync(promptFile, prompt)
    const plannerSeat = deps.plannerSeat()
    handle = await deps.dispatch('planner', agent, prompt, {
      promptFile,
      cwd: deps.cwd,
      ...(deps.model === undefined ? {} : { model: deps.model }),
      plannerSeat: correction
        ? {
            ...plannerSeat,
            args: [...plannerSeat.args, `--plan-correction=${correction.tranche}:${correction.fingerprint}`]
          }
        : plannerSeat
    })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  if (!handle.failureReason) return
  const failed = `The Planner dispatch on ${agent} failed: ${handle.failureReason}.`
  if (handle.failureReason === 'usage-limit') {
    throw new UsageLimitRefusal(failed, { agent, resetAtMs: handle.usageLimit?.resetAtMs ?? null })
  }
  const said = handle.finalMessage?.split('\n')[0]?.trim().replace(/\.$/, '')
  refuse(said ? `${failed}\n${agent} said: ${said}. ${nextStep(agent, said)}` : failed)
}

/**
 * The environment variables every agent session `dispatchRole` starts carries.
 * The approving run refuses under any of them, so a dispatched agent — the
 * Planner this command starts included — never runs the Principal's step.
 */
export const DISPATCHED_SESSION_MARKERS = ['VINAYA_ROLE', 'VINAYA_DRIVER_PID'] as const

/** Refuses the approving run inside a dispatched agent session. */
export function refuseDispatchedSession(env: NodeJS.ProcessEnv): void {
  const marker = DISPATCHED_SESSION_MARKERS.find((name) => (env[name] ?? '') !== '')
  if (marker !== undefined) {
    refuse(
      `The approving run is the Principal's own step and refuses inside a dispatched agent session (${marker} is set).`
    )
  }
}

/** Refuses unless the forge identity is on the Principal allowlist; `what` names what it would approve and publish. */
export async function refuseUnlessPrincipal(
  deps: { readActor: () => Promise<string | null>; principals: () => string[] },
  what: string
): Promise<void> {
  const actor = await deps.readActor()
  if (!isPrincipal(actor, deps.principals())) {
    refuse(`Only a configured Principal can approve and publish ${what} (${actor ?? 'no forge identity'}).`)
  }
}

/** One finding of a publication's answer. */
type PublishFinding = { message: string; recovery: string }

/**
 * Records the Principal's approval of `fingerprint`, unless `approve` is false because the draft already carries the
 * approval the publication rests on, and publishes the draft; returns the Issue number of each task
 * published. Every warning of the publication is shown: with `out`, or, for a published task that got no review record
 * because its Issue is not the approved text, in the refusal, which also names `again`, the command that continues. The
 * caller then records nothing as published, so that command publishes once more and the missing record is posted.
 */
export async function approveAndPublish(
  seat: PlannerSeatClient,
  tranche: string,
  fingerprint: string,
  what: string,
  {
    out,
    again,
    approve = true,
    stop
  }: { out: (line: string) => void; again: string; approve?: boolean; stop?: BuildStopKind }
): Promise<{ task: number; issue: number }[]> {
  if (approve) await callPlanner(seat, 'plan_approve', { tranche, fingerprint }, 'The approval was refused', stop)
  const published = await callPlanner(
    seat,
    'plan_publish',
    { tranche, fingerprint },
    `Publishing ${what} was refused`,
    stop
  )
  // A tool server that answers without the field names no task as missing its record.
  const missing = (published.withoutReviewRecord ?? []) as PublishFinding[]
  for (const warning of (published.warnings ?? []) as PublishFinding[]) {
    if (!missing.some((m) => m.message === warning.message)) out(`Warning: ${warning.message}`)
  }
  if (missing.length > 0) {
    refuse(
      [
        `Publishing ${what} stopped: an Issue is not the approved text.`,
        ...missing.map((m) => `- ${m.message}. ${m.recovery}`),
        `To go on once that is repaired, run \`${again}\` again: no Issue is written twice.`
      ].join('\n'),
      stop
    )
  }
  return ((published.tasks ?? []) as { task?: number; issue?: number }[]).flatMap(({ task, issue }) =>
    typeof task === 'number' && typeof issue === 'number' ? [{ task, issue }] : []
  )
}
