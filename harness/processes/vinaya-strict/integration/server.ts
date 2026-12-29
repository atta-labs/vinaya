/**
 * The shared, transport-agnostic task-tool surface (O1) — the ONE place the
 * catalog (`@attalabs/process-vinaya`'s `TASK_TOOL_CATALOG`) is bound to the CLI-side
 * handlers (`handlers.ts` for the two outbox reads, `pr-read.ts` for the
 * forge read; `start.ts` for `task_start`), and the ONE place the MCP wire
 * protocol is spoken. Both
 * runtime adapters (`adapters.ts`: Claude's `.mcp.json`, Codex's `[mcp_servers]`
 * TOML) register the SAME server command; they differ only in the registration
 * file format, never in the protocol or the tools exposed. So a fixture that
 * drives this server over stdio proves both adapters at once — each adapter's
 * declared command is this server, and this server is what a client discovers
 * against.
 *
 * MCP is a transport, not authorization (the catalog's own module doc, and
 * this task's own traps): the wire layer here NEVER reads a caller's identity
 * from a tool-call argument. Authority is a property of the invocation
 * context — the environment this server was started in — carried as
 * `CallerContext` and handed to every handler, which is what lets `task_start`
 * refuse a call with no authenticated caller (O2) while a read tool ignores it.
 *
 * Protocol version pinned at `2025-06-18` (modelcontextprotocol.io server/tools
 * spec) — the version both adapters were verified against, recorded alongside
 * each runtime's own version in `apps/cli/specs/self-hosting.md`. The stdio
 * transport is newline-delimited JSON-RPC 2.0: one message per line, no
 * embedded newlines, UTF-8 — implemented directly here rather than pulling in
 * an MCP SDK, so the change adds no dependency and every protocol fixture runs
 * hermetically against real framing (this task's PR body records that decision).
 *
 * One launch serves one seat. The kernel's seat host (`seat-host.ts`) serves
 * whatever seat it is given; this module is Vinaya's seat table
 * (`vinayaToolSeats`) — which seats exist and, for each, its catalog entries,
 * handlers and grant — and the server program's own `--seat` launch argument,
 * written by the generated configuration, picks one. A launch with no seat
 * argument serves the Operator.
 */

import {
  isTaskToolName,
  TASK_TOOL_CATALOG,
  type TaskToolDefinition,
  type TaskToolError,
  type TaskToolName
} from '@harness/kernel/tools/catalog/task-tools'
import {
  createSeatHost,
  dispatchSeatCall,
  readSeatArgument,
  type SeatHandler,
  type SeatTable,
  type Seat,
  selectSeat,
  validateSeatTable
} from '@harness/kernel/tools/host/seat-host.js'
import { spawn, spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Writable } from 'node:stream'
import { setBranchIssueFallback } from '@harness/kernel/log/log-sink.js'
import { defaultTaskCancelHandler } from '../loops/dev-review/run-control/cancel.js'
import type { TaskToolCallResult } from '../loops/dev-review/run-control/handlers.js'
import { taskEscalationReadHandler, taskStatusHandler } from '../loops/dev-review/run-control/handlers.js'
import {
  createMcpServerCore,
  MCP_PROTOCOL_VERSION,
  type McpServerCore,
  type McpToolOutcome
} from '@harness/kernel/tools/mcp-protocol.js'
import { taskPrReadHandler } from '../loops/dev-review/run-control/pr-read.js'
import { createTaskToolRouter } from '@harness/kernel/tools/host/router.js'
import { vinayaRouterPolicies } from './policies/vinaya-policies.js'
import {
  VINAYA_ARCHITECT_ROUTER_ROLES,
  VINAYA_TRANCHE_ARCHIVIST_ROUTER_ROLES,
  VINAYA_PLANNER_ROUTER_ROLES
} from './policies/roles.js'
import { ARCHITECT_TOOL_ENTRIES, architectToolHandlers } from '../thinking/architect/tools/architect-tools.js'
import { MILESTONE_TOOL_ENTRIES, milestoneToolHandlers } from '../tools/milestone/milestone-tools.js'
import { PLANNER_TOOL_ENTRIES, plannerToolHandlers } from '../thinking/planner/tools/planner-tools.js'
import { defaultTaskResumeHandler } from '../loops/dev-review/run-control/resume.js'
import { defaultTaskStartHandler } from '../loops/dev-review/run-control/start.js'
import {
  ARCHITECT_SEAT,
  ARCHITECT_TOOLS_MCP_SERVER_NAME,
  OPERATOR_SEAT,
  PLANNER_SEAT,
  PLANNER_TOOLS_MCP_SERVER_NAME,
  TASK_TOOLS_MCP_SERVER_NAME,
  TRANCHE_ARCHIVIST_SEAT,
  TRANCHE_ARCHIVIST_TOOLS_MCP_SERVER_NAME,
  VINAYA_SEAT_NAMES,
  type VinayaSeatName
} from './seat-names.js'

/** The MCP spec revision this server implements and both adapters were verified against. */
export { MCP_PROTOCOL_VERSION }

/** The seat and server names live in the names-only module; re-exported so every importer keeps its import. */
export {
  ARCHITECT_SEAT,
  ARCHITECT_TOOLS_MCP_SERVER_NAME,
  OPERATOR_SEAT,
  PLANNER_SEAT,
  PLANNER_TOOLS_MCP_SERVER_NAME,
  TASK_TOOLS_MCP_SERVER_NAME,
  TRANCHE_ARCHIVIST_SEAT,
  TRANCHE_ARCHIVIST_TOOLS_MCP_SERVER_NAME
}

// --- caller context (authority lives in the transport, never in an argument) -

/**
 * The authenticated caller resolved from the INVOCATION CONTEXT — never from a
 * tool-call argument (a caller's own claim about who it is authenticates
 * nothing). `null` means the context carried no caller, which is the safe
 * default: `task_start` refuses, the reads still answer.
 */
export type Caller = { id: string }
export type CallerContext = { caller: Caller | null }

/** The env var an attended operator's session exports to authenticate itself to the server (O2). Absent → no caller → `task_start` refuses. */
export const CALLER_ENV_VAR = 'VINAYA_MCP_CALLER'

/** Resolves the caller from an environment map — the transport's own identity, read once at server start, never per call from arguments. */
export function resolveCallerFromEnv(env: Record<string, string | undefined>): CallerContext {
  const raw = env[CALLER_ENV_VAR]
  const id = typeof raw === 'string' ? raw.trim() : ''
  return { caller: id.length > 0 ? { id } : null }
}

// --- the bound handler surface ----------------------------------------------

/** Every handler takes the validated-or-not input and the caller context; reads ignore the context, `task_start` requires it. */
export type ToolHandler = (
  input: unknown,
  ctx: CallerContext
) => TaskToolCallResult<unknown> | Promise<TaskToolCallResult<unknown>>

export type TaskToolHandlers = Record<TaskToolName, ToolHandler>

/**
 * The default binding: the two pure reads from `handlers.ts`, the forge read
 * from `pr-read.ts`, and the three real, caller-context-aware mutating
 * handlers, each from its own module — `task_start` (`start.ts`),
 * `task_resume` (`resume.ts`), `task_cancel` (`cancel.ts`). This is the
 * single wiring point O1 names — a catalog tool with no entry here is a type
 * error, not a silent gap. `task_pr_read` ignores the caller context for the
 * same reason the other reads do: it performs no effect to authenticate, and
 * holds no credential the caller could be granted.
 */
export const defaultTaskToolHandlers: TaskToolHandlers = {
  task_status: (input) => taskStatusHandler(input),
  task_escalation_read: (input) => taskEscalationReadHandler(input),
  task_pr_read: (input) => taskPrReadHandler(input),
  task_resume: (input, ctx) => defaultTaskResumeHandler(input, ctx),
  task_cancel: (input, ctx) => defaultTaskCancelHandler(input, ctx),
  task_start: (input, ctx) => defaultTaskStartHandler(input, ctx)
}

/**
 * Routes one Operator-seat tool call to its handler through the seat host's
 * two refusals (`dispatchSeatCall`), both BEFORE a handler runs so a
 * forbidden call reaches no effect: first, a name not in the catalog at all;
 * second, `grantCheck` (by default the `refuseUngrantedTool` of a router built
 * from `vinayaRouterPolicies` — the Operator's grant), a catalog name outside
 * the grant. `grantCheck` is injectable, like `handlers`, so a fixture can
 * force the refusal branch without a global module mock or a catalog tool
 * that is actually outside the grant (there is none — the Operator is granted
 * all six). Every other refusal (malformed input, absent caller, unknown run)
 * is the handler's own typed `TaskToolError`, returned unchanged. A served
 * launch reaches the same function through its seat's host
 * (`createSeatHost`), built over the seat's own grant.
 */
export async function dispatchToolCall(
  handlers: TaskToolHandlers,
  name: string,
  input: unknown,
  ctx: CallerContext,
  grantCheck: (tool: string) => TaskToolError | null = createTaskToolRouter(vinayaRouterPolicies()).refuseUngrantedTool
): Promise<TaskToolCallResult<unknown>> {
  return dispatchSeatCall({ isEntry: isTaskToolName, refuseUngranted: grantCheck, handlers }, name, input, ctx)
}

// --- the seat table: every seat Vinaya serves, in one place -------------------

/**
 * Vinaya's seat table — the one place it declares which seats its tool server
 * serves and, for each, the catalog entries, the handlers and the grant. It
 * declares four seats. The Architect holds all six Milestone tools and the
 * Tranche Archivist holds status and close. The Operator's seat — the six task tools, their handlers, and
 * `VINAYA_ROUTER_ROLES` (the Operator's grant) — and the Planner's — its six
 * Issue, objectives and brief tools, their handlers, and
 * `VINAYA_PLANNER_ROUTER_ROLES`. The Operator's seat is the default, and it
 * keeps the server name every generated configuration already registers, so a
 * server started with no seat argument still serves it. `handlers` and
 * `plannerHandlers` are injectable so a fixture drives the real seat host with
 * recording handlers.
 */
export function vinayaToolSeats(
  handlers: TaskToolHandlers = defaultTaskToolHandlers,
  plannerHandlers: Record<string, SeatHandler<CallerContext>> = plannerToolHandlers()
): SeatTable<CallerContext> {
  const contents: Record<VinayaSeatName, Omit<Seat<CallerContext>, 'name' | 'serverName'>> = {
    [OPERATOR_SEAT]: {
      entries: TASK_TOOL_CATALOG.map((def) => toolListEntry(def)),
      handlers,
      grant: vinayaRouterPolicies().roles
    },
    [PLANNER_SEAT]: {
      entries: PLANNER_TOOL_ENTRIES,
      handlers: plannerHandlers,
      grant: VINAYA_PLANNER_ROUTER_ROLES
    },
    [ARCHITECT_SEAT]: {
      entries: [...ARCHITECT_TOOL_ENTRIES, ...MILESTONE_TOOL_ENTRIES],
      handlers: { ...architectToolHandlers(), ...milestoneToolHandlers() },
      grant: VINAYA_ARCHITECT_ROUTER_ROLES
    },
    [TRANCHE_ARCHIVIST_SEAT]: {
      entries: MILESTONE_TOOL_ENTRIES,
      handlers: milestoneToolHandlers(),
      grant: VINAYA_TRANCHE_ARCHIVIST_ROUTER_ROLES
    }
  }
  return validateSeatTable<CallerContext>({
    defaultSeat: VINAYA_SEAT_NAMES.defaultSeat,
    seats: VINAYA_SEAT_NAMES.seats.map((seat) => ({
      name: seat.name,
      serverName: seat.serverName,
      ...contents[seat.name]
    }))
  })
}

// --- tool input JSON Schemas (the wire needs JSON Schema, the catalog is Zod) -

const TASK_REF_JSON_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      properties: { tranche: { type: 'string', minLength: 1 }, id: { type: 'string', minLength: 1 } },
      required: ['tranche', 'id'],
      additionalProperties: false
    },
    {
      type: 'object',
      properties: { issue: { type: 'integer', minimum: 1 } },
      required: ['issue'],
      additionalProperties: false
    }
  ]
} as const

const CURSOR_LIMIT_PROPS = {
  cursor: { type: 'string' },
  limit: { type: 'integer', minimum: 1, maximum: 100 }
} as const

/**
 * One JSON Schema per catalog tool — the shape MCP `tools/list` requires,
 * hand-authored here (Zod 3 ships no JSON-Schema exporter) and kept beside the
 * transport, so the process package stays a pure Zod catalog. A test asserts every
 * catalog name has an entry here, so the two never drift.
 */
export const TASK_TOOL_INPUT_JSON_SCHEMAS: Record<TaskToolName, Record<string, unknown>> = {
  // The ref union at the TOP level — `task_start` takes the two address forms
  // bare rather than under a `task` key, the shape it has always had. The
  // `type` stays declared beside the union: every branch is an object, and a
  // client that reads only `type` (as `tools/list`'s own consumers do) must
  // still see one.
  task_start: { type: 'object', ...TASK_REF_JSON_SCHEMA },
  task_status: {
    type: 'object',
    properties: { task: TASK_REF_JSON_SCHEMA, ...CURSOR_LIMIT_PROPS },
    additionalProperties: false
  },
  task_escalation_read: {
    type: 'object',
    properties: { task: TASK_REF_JSON_SCHEMA, ...CURSOR_LIMIT_PROPS },
    required: ['task'],
    additionalProperties: false
  },
  task_pr_read: {
    type: 'object',
    properties: { task: TASK_REF_JSON_SCHEMA, pr: { type: 'integer', minimum: 1 } },
    required: ['task'],
    additionalProperties: false
  },
  task_resume: {
    type: 'object',
    properties: { task: TASK_REF_JSON_SCHEMA },
    required: ['task'],
    additionalProperties: false
  },
  task_cancel: {
    type: 'object',
    properties: { task: TASK_REF_JSON_SCHEMA, reason: { type: 'string', minLength: 1 } },
    required: ['task', 'reason'],
    additionalProperties: false
  }
}

/** The `tools/list` entry for one catalog tool — name, a description composed from the catalog's own purpose + boundaries, and the tool's JSON-Schema input. */
export function toolListEntry(def: TaskToolDefinition): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
} {
  return {
    name: def.name,
    description: `${def.purpose}\n\n${def.boundaries}`,
    inputSchema: TASK_TOOL_INPUT_JSON_SCHEMAS[def.name]
  }
}

// --- JSON-RPC 2.0 message handling (the wire protocol lives in mcp-protocol) -

/**
 * Backwards-compatible alias for the shared `McpServerCore` — the task-tools
 * server has always returned `{ handleLine, serve }`, and every fixture that
 * drives it over newline-delimited framing uses exactly those two methods.
 */
export type TaskToolsMcpServer = McpServerCore

/**
 * Lets a long-running server notice that the checkout it was started from has
 * moved to other source. `startRevision` is the revision recorded at start;
 * `readRevision` reads the checkout's revision again (called once per
 * `tools/call`, never on a timer); `runFresh` answers one call in a fresh server
 * process of the current source and resolves `null` when it cannot be started
 * or gives no answer. A call that runs out of time resolves a failed outcome of
 * its own.
 */
export type SourceMoveGuard = {
  startRevision: string
  readRevision: () => string | null
  runFresh: (
    call: { name: string; arguments: unknown },
    correction?: { tranche: string; fingerprint: string }
  ) => Promise<McpToolOutcome | null>
}

export type CreateTaskToolsMcpServerOptions = {
  serverVersion: string
  handlers?: TaskToolHandlers
  callerContext?: CallerContext
  /** The seat this launch serves, as its seat argument named it; absent serves the default seat (the Operator's). An undeclared seat throws `UnknownSeatError`. */
  seat?: string | null
  /** When present, a call made after the checkout's revision moved is answered by `runFresh`. Absent, every call is answered in process. */
  sourceMoveGuard?: SourceMoveGuard
  correction?: { tranche: string; fingerprint: string }
}

/**
 * Builds the server for one seat over an explicit handler set and caller
 * context — both injectable so a fixture can drive the real protocol with
 * recording handlers (O3) while the CLI subcommand wires the production
 * defaults. The seat is chosen once, here, from the launch — never per call.
 * The wire protocol itself is the shared `createMcpServerCore`
 * (`mcp-protocol.ts`); this function binds it to the seat host built over the
 * seat's own entries, handlers and grant.
 */
export function createTaskToolsMcpServer(opts: CreateTaskToolsMcpServerOptions): TaskToolsMcpServer {
  const correction = opts.correction ? { ...opts.correction } : undefined
  const host = createSeatHost(
    selectSeat(
      vinayaToolSeats(opts.handlers, correction ? plannerToolHandlers(undefined, correction) : undefined),
      opts.seat ?? null
    )
  )
  const ctx = opts.callerContext ?? { caller: null }
  const callTool = async (name: string, args: unknown): Promise<McpToolOutcome> => {
    const guard = opts.sourceMoveGuard
    if (guard !== undefined) {
      const current = guard.readRevision()
      if (current !== null && current !== guard.startRevision) {
        const answer = await guard
          .runFresh({ name, arguments: args }, correction && { ...correction })
          .catch(() => null)
        if (answer !== null) {
          if (correction && name === 'plan_draft_submit' && answer.ok) {
            const result = answer.result as { tranche?: string; fingerprint?: string } | null
            if (result?.tranche === correction.tranche && typeof result.fingerprint === 'string') {
              correction.fingerprint = result.fingerprint
            }
          }
          return answer
        }
        return {
          ok: false,
          error: {
            kind: 'infrastructure',
            message: `${name} was not answered: this tool server started on source revision ${guard.startRevision}, the checkout is now on ${current}, and a fresh process of the current source could not answer. Restart the tool server.`
          }
        }
      }
    }
    return host.callTool(name, args, ctx)
  }
  let submitting = false
  return createMcpServerCore({
    protocolVersion: MCP_PROTOCOL_VERSION,
    serverName: host.seat.serverName,
    serverVersion: opts.serverVersion,
    listTools: () => host.listTools(),
    callTool: async (name, args) => {
      if (!correction || name !== 'plan_draft_submit') return callTool(name, args)
      if (submitting) {
        return {
          ok: false,
          error: { kind: 'infrastructure', message: 'A correction submission is already in progress.' }
        }
      }
      submitting = true
      try {
        return await callTool(name, args)
      } finally {
        submitting = false
      }
    }
  })
}

/** Set in a fresh process's environment so it never hands a call on again. */
export const FRESH_PROCESS_ENV_VAR = 'VINAYA_TASK_TOOLS_FRESH'

/** The revision of the git checkout holding `dir`, or `null` when `dir` is in no checkout. */
export function readCheckoutRevision(dir: string): string | null {
  const out = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
  const rev = out.status === 0 ? out.stdout.trim() : ''
  return rev.length > 0 ? rev : null
}

/** The root of the git checkout holding `dir`, or `null`. */
function checkoutRoot(dir: string): string | null {
  const out = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' })
  const root = out.status === 0 ? out.stdout.trim() : ''
  return root.length > 0 ? root : null
}

/** How long a call may run in a fresh process. It has to stay above the time limit of the longest call, a plan review round. */
export const FRESH_PROCESS_TIMEOUT_MS = 30 * 60 * 1000

/** How long the programs of an ended call get to exit on SIGTERM before they are killed. */
const FRESH_GROUP_KILL_GRACE_MS = 5_000

/** How often an ended call's process group is checked for being gone. */
const FRESH_GROUP_POLL_MS = 50

/** The signals that end the tool server, and with it the call a fresh process is answering. */
const ENDING_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const

/** Signals the process group `pid` leads; `false` when there is no such group left to signal. */
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

/** Ends the process group `pid` leads: SIGTERM, then SIGKILL if the group still exists after the grace period. */
async function endProcessGroup(pid: number): Promise<void> {
  if (!signalGroup(pid, 'SIGTERM')) return
  const deadline = Date.now() + FRESH_GROUP_KILL_GRACE_MS
  while (signalGroup(pid, 0)) {
    if (Date.now() >= deadline) {
      signalGroup(pid, 'SIGKILL')
      return
    }
    await sleep(FRESH_GROUP_POLL_MS)
  }
}

/**
 * Answers one `tools/call` in a fresh server process: the same entry program,
 * started from the same checkout with the same arguments and environment, fed
 * `initialize` and the one call, and ended. Resolves the call's outcome as the
 * fresh process returned it, or `null` when it did not start or gave no answer.
 *
 * The fresh process leads a process group of its own, which holds every program
 * the call starts, except one started in a group of its own (a detached run,
 * which has to outlive its call). That group is ended when the call reaches
 * `timeoutMs` — the outcome is then an error saying so — and when this process
 * is sent SIGTERM, SIGINT or SIGHUP, after which it ends itself with the same
 * signal. The signal handlers exist only while the fresh process runs.
 */
export function runCallInFreshProcess(
  root: string,
  entry: string,
  argv: readonly string[],
  call: { name: string; arguments: unknown },
  timeoutMs: number = FRESH_PROCESS_TIMEOUT_MS
): Promise<McpToolOutcome | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(process.execPath, [entry, ...argv], {
        cwd: root,
        env: { ...process.env, [FRESH_PROCESS_ENV_VAR]: '1' },
        stdio: ['pipe', 'pipe', 'ignore'],
        detached: true
      })
    } catch {
      resolve(null)
      return
    }

    let settled = false
    /** Set once the limit or a signal has decided how the call ends, so the fresh process's own close no longer does. */
    let cutOff = false
    let signalled = false
    let groupEnd: Promise<void> | undefined
    const endGroup = (): Promise<void> => {
      cutOff = true
      clearTimeout(timer)
      groupEnd ??= child.pid === undefined ? Promise.resolve() : endProcessGroup(child.pid)
      return groupEnd
    }

    const onSignal = (signal: NodeJS.Signals): void => {
      if (signalled) return
      signalled = true
      void endGroup().then(() => {
        removeSignalHandlers()
        process.kill(process.pid, signal)
      })
    }
    const handlers = ENDING_SIGNALS.map((signal) => [signal, () => onSignal(signal)] as const)
    const removeSignalHandlers = (): void => {
      for (const [signal, handler] of handlers) process.off(signal, handler)
    }
    for (const [signal, handler] of handlers) process.on(signal, handler)

    const done = (value: McpToolOutcome | null): void => {
      // A signalled server answers nothing: it is about to end.
      if (settled || signalled) return
      settled = true
      clearTimeout(timer)
      removeSignalHandlers()
      resolve(value)
    }
    const timer = setTimeout(() => {
      void endGroup().then(() => {
        // A program in a group of its own may still hold this pipe open.
        child.stdout?.destroy()
        done({
          ok: false,
          error: {
            kind: 'infrastructure',
            message: `${call.name} did not finish: the time ran out after ${Number((timeoutMs / 60_000).toFixed(2))} minutes. The call may have done part of its work, so read its state before calling it again.`
          }
        })
      })
    }, timeoutMs)

    let out = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      out += chunk
    })
    child.on('error', () => done(null))
    child.on('close', () => {
      if (cutOff) return
      for (const line of out.split('\n')) {
        if (line.trim().length === 0) continue
        let msg: { id?: unknown; result?: { isError?: unknown; structuredContent?: unknown } }
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (msg.id !== 2 || msg.result === undefined) continue
        const content = msg.result.structuredContent
        if (msg.result.isError === true) {
          const error = (content as { error?: unknown } | undefined)?.error
          return done({ ok: false, error: error ?? content })
        }
        return done({ ok: true, result: content })
      }
      done(null)
    })
    const lines = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: call.name, arguments: call.arguments } }
    ]
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(`${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)
  })
}

/**
 * The guard for the production server: the checkout holding this module's own
 * source, its revision now, and a runner that restarts the running entry
 * program there. `null` when this source is in no git checkout (a published
 * install) or this process is itself a fresh one — every call is then answered
 * in process.
 */
function productionSourceMoveGuard(argv: readonly string[]): SourceMoveGuard | null {
  if (process.env[FRESH_PROCESS_ENV_VAR] === '1') return null
  const entry = process.argv[1]
  if (entry === undefined) return null
  const here = dirname(fileURLToPath(import.meta.url))
  const root = checkoutRoot(here)
  if (root === null) return null
  const startRevision = readCheckoutRevision(root)
  if (startRevision === null) return null
  const launchCwd = process.cwd()
  return {
    startRevision,
    readRevision: () => readCheckoutRevision(root),
    runFresh: (call, correction) => {
      const args = correction
        ? argv.map((arg) =>
            arg.startsWith('--plan-correction=')
              ? `--plan-correction=${correction.tranche}:${correction.fingerprint}`
              : arg
          )
        : argv
      return runCallInFreshProcess(correction ? launchCwd : root, entry, args, call)
    }
  }
}

/**
 * Runs the production server on this process's stdio (the `vinaya task tools
 * serve` entry point). The one non-obvious property it guarantees: **stdout
 * carries JSON-RPC and nothing else.** Handler code reaches deep into the CLI
 * (`task_status` reads the forge, which can print a trust-anchor warning), and
 * a single stray `process.stdout.write`/`console.log` from anywhere in that
 * call tree would corrupt the protocol stream and wedge the client. So the real
 * stdout is captured for the server's own writes, and the global
 * `process.stdout.write` is redirected to stderr for the process's lifetime —
 * every stray write becomes harmless diagnostic output on stderr, never a
 * malformed protocol frame. `serverVersion` is passed in (never imported from
 * `artifacts.ts` here) to keep this module free of the `artifacts → adapters →
 * server` import cycle.
 *
 * `argv` is the program's own launch arguments: its seat argument
 * (`--seat <name>`) picks the seat, and none serves the Operator. The seat is
 * resolved before any stream is touched, so a launch naming an undeclared
 * seat refuses to start with the declared seats named, rather than serving.
 *
 * Its first step turns the sink's branch-derived Issue fallback off for this
 * process, before any sink is built or used: the server holds calls for
 * several tasks from the main checkout, so a record it writes with no task
 * named keeps `issue: null` instead of taking whatever task the checkout's
 * branch names (`setBranchIssueFallback`, `harness/kernel/log/log.md`).
 */
export async function serveTaskToolsStdio(serverVersion: string, argv: readonly string[] = []): Promise<void> {
  setBranchIssueFallback(false)
  const seat = readSeatArgument(argv)
  const callerContext = resolveCallerFromEnv(process.env)
  const guard = productionSourceMoveGuard(argv)
  const correctionArg = argv.find((arg) => arg.startsWith('--plan-correction='))
  const correction = correctionArg?.match(/^--plan-correction=([a-z0-9-]+):(sha256:[a-f0-9]{64})$/i)
  if (correctionArg !== undefined && (!correction || seat !== PLANNER_SEAT))
    throw new Error('Invalid plan correction seat')
  const server = createTaskToolsMcpServer({
    serverVersion,
    callerContext,
    seat,
    ...(correction ? { correction: { tranche: correction[1] as string, fingerprint: correction[2] as string } } : {}),
    ...(guard === null ? {} : { sourceMoveGuard: guard })
  })

  const realStdoutWrite = process.stdout.write.bind(process.stdout)
  const protocolOut = new Writable({
    write(chunk, _encoding, callback) {
      realStdoutWrite(chunk as string | Uint8Array)
      callback()
    }
  })
  // Any other stdout write (a library warning, a stray console.log) goes to
  // stderr from here on, so it can never land in the JSON-RPC stream.
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write

  await server.serve(process.stdin, protocolOut)
}
