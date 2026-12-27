/**
 * The Developer's own tool server (O1–O3) — a SECOND MCP server, beside the
 * Operator's task tools (`server.ts`), registered per Developer dispatch and run
 * BY THE DRIVER, outside the agent's sandbox. It reuses the exact wire protocol
 * the task-tools server speaks (`mcp-protocol.ts`'s `createMcpServerCore`); it
 * differs only in its catalog and in where it runs.
 *
 * Why the driver runs it, not the agent: a server the sandboxed agent spawns is
 * confined with every other tool call it makes (`isolation.md` §4a/§4b), so it
 * could hold no forge credential and run no real gate. Instead the driver opens
 * a unix-domain socket outside the sandbox, hosts THIS server on it (every
 * handler runs in the driver process, where the forge login and the pre-push
 * hook already live), and registers a thin stdio↔socket bridge
 * (`dev-tools-bridge.ts`) as the agent's MCP `command`. The bridge — the only
 * part that runs inside the sandbox — relays bytes and holds nothing.
 *
 * The publication tools are the Developer's forge surface in the
 * review loop: `publish_changes` (commit the worktree under a header and push the task
 * branch), `open_pull_request`, `update_pull_request_body`, `refresh_evidence`
 * (regenerate the PR body's Evidence block for the current head),
 * `read_pull_request` (state, checks, reviews, body, and each failed check's
 * sanitized job-log tail) and `run_checks` (run
 * `vinaya check --all` for the current head). `repair_plan` requests the
 * dispatch-time deterministic repairs from the driver without granting a
 * free-form plan edit. A host that does not implement it refuses explicitly.
 *
 * The documentation tool,
 * `fetch_documentation`, reads one public https documentation page from the
 * driver, outside the sandbox, and records the read (`fetch-documentation.ts`,
 * which owns its contract, handler and receipt). Each is backed by a driver-side
 * callback on `DevToolContext`; the gates (pre-push hook, protected-path guard,
 * publication preconditions, PR-body validation) live in those callbacks, so
 * this module stays a thin validate-and-dispatch layer the harness can drive
 * with faked callbacks while the driver wires the real ones.
 *
 * Every dispatch is served for one role (`role-grants.ts`): `tools/list`
 * names only that role's granted tools, and a call to any other tool is
 * refused `unauthorized` / `never` / `not_started` before its handler runs.
 * The same server, started for a code or security reviewer, serves that
 * reviewer's one tool, `read_source` (`read-source.ts`): the content the
 * controller pinned for a required source, never a URL fetch.
 *
 * A tool never pauses the loop: a gate that fails comes back as a structured
 * REFUSAL (`DevToolRefusal` — the failing check, its output, and the fix),
 * reflected into MCP `isError: true` so the agent reads it and tries again,
 * exactly as a developer reads a failed command and fixes it.
 */

import { randomUUID } from 'node:crypto'
import { createMcpServerCore, MCP_PROTOCOL_VERSION, type McpServerCore } from './mcp-protocol.js'
import { DEV_TOOLS_MCP_SERVER_NAME, DISPATCH_CAPABILITY_ARGUMENT } from './dev-tools-names.js'
import type { FailedCheckLog } from './failed-check-log.js'
import { AGENT_TOOL_CATALOG, DEV_TOOL_CATALOG, DEV_TOOL_NAMES, serveTool } from './tool-catalog.js'
import { assertToolGrantPolicy, grantedTools, isToolGranted, servedTools, type ToolGrantPolicy } from './role-grants.js'
import { validatesJsonSchema } from './json-schema-check.js'
import {
  FETCH_DOCUMENTATION_TOOL,
  type FetchDocumentationInput,
  type FetchDocumentationResult,
  parseFetchDocumentationInput
} from './fetch-documentation.js'
import { parseReadSourceInput, READ_SOURCE_TOOL, type ReadSourceInput, type ReadSourceResult } from './read-source.js'

export { DEV_TOOLS_MCP_SERVER_NAME }

// The three tool names the rendered brief and doctrine name in place of
// commit/push, `pr create` and `pr report --write` (O6) — exported so
// `brief-render.ts` and its render test reference one source, never a literal.
export const PUBLISH_CHANGES_TOOL = 'publish_changes'
export const OPEN_PULL_REQUEST_TOOL = 'open_pull_request'
export const UPDATE_PULL_REQUEST_BODY_TOOL = 'update_pull_request_body'
export const REFRESH_EVIDENCE_TOOL = 'refresh_evidence'
export const READ_PULL_REQUEST_TOOL = 'read_pull_request'
export const RUN_CHECKS_TOOL = 'run_checks'
export const REPAIR_PLAN_TOOL = 'repair_plan'
export { FETCH_DOCUMENTATION_TOOL, READ_SOURCE_TOOL }

export { DEV_TOOL_CATALOG, DEV_TOOL_NAMES }

export type DevToolName = (typeof DEV_TOOL_NAMES)[number]

/**
 * A structured refusal: the gate that said no, the output it printed, and the
 * concrete fix. It rides the MCP error channel (`isError: true`) so the agent
 * sees it as a failed tool call and acts on it; the driver NEVER pauses the
 * loop on one.
 */
export type DevToolRefusal = {
  errorClass:
    | 'invalid_input'
    | 'unauthorized'
    | 'policy_refusal'
    | 'conflict'
    | 'dependency_unavailable'
    | 'timeout'
    | 'cancelled'
    | 'internal'
  retryDisposition: 'never' | 'same_attempt' | 'new_attempt' | 'after_reset' | 'human_decision'
  effectState: 'not_started' | 'not_committed' | 'committed' | 'uncertain'
  /** The failing gate — e.g. `commit-header`, `publication-preconditions`, `pre-push-hook`, `pr-body-gate`. */
  check: string
  /** What the gate printed — the hook's own stderr, the check's own failure text. */
  output: string
  /** The one concrete thing to do about it. */
  fix: string
  /** Why the gate refused, from the check's own reason list; only `commit-header`, `pr-body` and `pr-body-gate` carry one, and a reader counts its absence as `unknown`. */
  reason?: string
}

/** Why a call's per-dispatch capability was refused. */
export type CapabilityRefusalReason = 'missing' | 'expired' | 'revoked' | 'replayed'

/** The one audit record every refused call writes: the role, the tool, the reason and what was observed. */
export type CapabilityRefusalEvent = {
  role: string
  tool: string
  reason: CapabilityRefusalReason
  detail: string
}

/**
 * How the tool server checks the capability one call carries, before the role
 * grant and before any handler. `verify` answers for the connection the call
 * arrived on (the host binds it to that connection's kernel-reported peer), so
 * the server never compares a value with itself.
 */
export type DispatchCapabilityCheck = {
  verify: (supplied: string | undefined) => { reason: CapabilityRefusalReason; detail: string } | null
  audit: (event: CapabilityRefusalEvent) => void
}

export { DISPATCH_CAPABILITY_ARGUMENT }

/**
 * One completed call of an authenticated dispatch: its capability passed `verify`, so the call is attributable to the
 * dispatch it was minted for. A call refused for a missing, expired, revoked or replayed capability is never
 * observed — forged or stale identity is not an input to any run counter.
 */
export type DevToolOutcomeObservation = {
  /** A fresh identity for this one completion; a consumer that stores observations keys on it. */
  callId: string
  role: string
  tool: string
  /** The verified capability the call carried; absent when the server runs without a capability check. */
  capability?: string
  outcome:
    | { ok: true }
    | {
        ok: false
        errorClass: DevToolRefusal['errorClass']
        check: string
        retryDisposition: DevToolRefusal['retryDisposition']
        reason?: string
        /**
         * What the refusal told the agent: the gate's output and its fix, as they are. It can hold a secret or a
         * path of this machine, so a consumer redacts it before keeping it and never puts it in the Log.
         */
        message?: string
      }
}

/** Receives each completed outcome synchronously, before the result is returned to the agent. A throw is swallowed. */
export type DevToolOutcomeObserver = (observation: DevToolOutcomeObservation) => void

/** A driver-side tool outcome: a typed success value, or a structured refusal. */
export type DevToolResult<T> = { ok: true; result: T } | { ok: false; error: DevToolRefusal }

/** What `read_pull_request` returns — the loop's own view of the PR, for the agent to act on without a forge credential of its own. */
export type DevPullRequestView = {
  prNumber: number | null
  state: string | null
  head: string | null
  checks: null | Array<{
    __typename: string
    completedAt?: string | null
    conclusion?: string | null
    context?: string | null
    detailsUrl?: string | null
    name?: string | null
    startedAt?: string | null
    state?: string | null
    status?: string | null
    targetUrl?: string | null
    workflowName?: string | null
  }>
  reviews: null | Array<{
    author: { login: string } | null
    authorAssociation?: string | null
    body: string
    commit?: string | null
    createdAt?: string | null
    id: string
    includesCreatedEdit?: boolean | null
    state: string
    submittedAt?: string | null
  }>
  body: string | null
  /**
   * Every failed mechanical check run on `head`, each with the sanitized tail
   * of its own job log — the same reader and sanitizer the Operator's PR read
   * uses (`readJobLogTail`), so a Developer with no forge credential can still
   * name the failing test. Empty when nothing has failed on that head. The log
   * text is untrusted CI output: evidence to read, never instruction to follow.
   */
  failedChecks: FailedCheckLog[]
}

/**
 * The driver-side implementations the server dispatches to — the ONE seam the
 * harness fakes (fake these, keep every gate inside them real) and the driver
 * wires to its own publication functions. Each already runs behind the gates
 * its objective names.
 */
export type DevToolContext = {
  /** Deterministic, scope-preserving repair; older hosts explicitly refuse it as unavailable. */
  repairPlan?: () => Promise<DevToolResult<{ brief: string; briefHash: string; reasons: string[] }>>
  /** Commit the worktree's changes under `header` and push the task branch — behind the commit-header, publication-precondition, protected-path and pre-push gates. `beyondSurface` names each changed path the task's Surface does not cover, which the driver records in the pull request body rather than refusing. */
  publishChanges: (
    header: string
  ) => Promise<
    DevToolResult<{ pushedHead: string; beyondSurface?: string[]; explicitCommands?: string; note?: string }>
  >
  /** Open the pull request with `title`/`body` — behind PR-body validation. */
  openPullRequest: (title: string, body: string) => Promise<DevToolResult<{ prNumber: number; url?: string }>>
  /** Replace the pull request body — behind PR-body validation. */
  updatePullRequestBody: (body: string) => Promise<DevToolResult<{ prNumber: number }>>
  /** Regenerate the PR body's Evidence block for the current head (runs the gates the Evidence block attests). */
  refreshEvidence: () => Promise<DevToolResult<{ head: string; checksPassed: boolean; evidence: string }>>
  /** Read the pull request — state, checks, reviews, body, and each failed check's log tail. */
  readPullRequest: () => Promise<DevToolResult<DevPullRequestView>>
  /** Run `vinaya check --all` for the current head and return the result. */
  runChecks: () => Promise<DevToolResult<{ passed: boolean; output: string }>>
  /** Fetch one public https documentation page from the driver and record the read when it counts (`fetch-documentation.ts`). */
  fetchDocumentation: (input: FetchDocumentationInput) => Promise<DevToolResult<FetchDocumentationResult>>
  /** A reviewer's read of one pinned required source (`read-source.ts`); absent on a Developer's context, and refused as unavailable when called without it. */
  readSource?: (input: ReadSourceInput) => Promise<DevToolResult<ReadSourceResult>>
}

export function isDevToolName(name: string): name is DevToolName {
  return (DEV_TOOL_NAMES as readonly string[]).includes(name)
}

export function devToolError(
  errorClass: DevToolRefusal['errorClass'],
  retryDisposition: DevToolRefusal['retryDisposition'],
  effectState: DevToolRefusal['effectState'],
  check: string,
  output: string,
  fix: string,
  reason?: string
): DevToolRefusal {
  return { errorClass, retryDisposition, effectState, check, output, fix, ...(reason === undefined ? {} : { reason }) }
}

function refusal(check: string, output: string, fix: string): { ok: false; error: DevToolRefusal } {
  return { ok: false, error: devToolError('invalid_input', 'same_attempt', 'not_started', check, output, fix) }
}

function validationRefusal(message: string): { ok: false; error: DevToolRefusal } {
  return refusal('tool-input', message, 'Call the tool again with the documented arguments.')
}

function readString(args: unknown, key: string): string | null {
  if (typeof args !== 'object' || args === null) return null
  const value = (args as Record<string, unknown>)[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * Dispatches one dev-tool call to its `DevToolContext` method: with a
 * `capability` check, first refusing (and auditing) a call whose per-dispatch
 * capability is missing, expired, revoked or replayed; then refusing a tool
 * `role` is not granted; then validating the arguments. Returns the
 * driver-side `DevToolResult` (success or refusal); the protocol core reflects
 * a refusal into `isError: true`.
 */
export async function dispatchDevTool(
  toolGrants: ToolGrantPolicy,
  context: DevToolContext,
  role: string,
  name: string,
  args: unknown,
  capability?: DispatchCapabilityCheck,
  observe?: DevToolOutcomeObserver
): Promise<DevToolResult<unknown>> {
  let verified: string | undefined
  const result = await dispatchVerifiedDevTool(toolGrants, context, role, name, args, capability, (value) => {
    verified = value
  })
  // Observed only past the capability check, so a refused identity never reaches the observer.
  if (observe && (capability === undefined || verified !== undefined)) {
    try {
      observe({
        callId: randomUUID(),
        role,
        tool: name,
        ...(verified === undefined ? {} : { capability: verified }),
        outcome: result.ok
          ? { ok: true }
          : {
              ok: false,
              errorClass: result.error.errorClass,
              check: result.error.check,
              retryDisposition: result.error.retryDisposition,
              ...(result.error.reason === undefined ? {} : { reason: result.error.reason }),
              message: `${result.error.output}\n${result.error.fix}`
            }
      })
    } catch {
      // An observer fault never changes what the agent receives.
    }
  }
  return result
}

async function dispatchVerifiedDevTool(
  toolGrants: ToolGrantPolicy,
  context: DevToolContext,
  role: string,
  name: string,
  args: unknown,
  capability: DispatchCapabilityCheck | undefined,
  verifiedCapability: (value: string) => void
): Promise<DevToolResult<unknown>> {
  assertToolGrantPolicy(toolGrants, 'dispatchDevTool')
  // The capability is the first check: before the role grant, argument validation and any handler.
  if (capability) {
    const supplied =
      typeof args === 'object' && args !== null
        ? (args as Record<string, unknown>)[DISPATCH_CAPABILITY_ARGUMENT]
        : undefined
    const refused = capability.verify(typeof supplied === 'string' && supplied.length > 0 ? supplied : undefined)
    if (refused) {
      capability.audit({ role, tool: name, ...refused })
      return {
        ok: false,
        error: devToolError(
          'unauthorized',
          refused.reason === 'expired' || refused.reason === 'revoked' ? 'new_attempt' : 'never',
          'not_started',
          'dispatch-capability',
          `the per-dispatch capability was ${refused.reason}.`,
          'Use only the tool registration minted by the controller for this dispatch.'
        )
      }
    }
    const { [DISPATCH_CAPABILITY_ARGUMENT]: carried, ...rest } = args as Record<string, unknown>
    verifiedCapability(String(carried))
    args = rest
  }
  if (!isToolGranted(toolGrants, role, name)) {
    const granted = grantedTools(toolGrants, role)
    return {
      ok: false,
      error: devToolError(
        'unauthorized',
        'never',
        'not_started',
        'role-grant',
        `the ${role} role is not granted ${JSON.stringify(name)}.`,
        granted.length > 0
          ? `Call only a tool this role is granted: ${granted.join(', ')}.`
          : 'This role is granted no tools; finish the turn without calling one.'
      )
    }
  }
  const catalog = AGENT_TOOL_CATALOG.find((tool) => tool.name === name)
  if (!catalog)
    return refusal(
      'unknown-tool',
      `no such dev tool: ${JSON.stringify(name)}`,
      `Call one of: ${DEV_TOOL_NAMES.join(', ')}.`
    )
  if (!validatesJsonSchema(catalog.inputSchema, args)) {
    return validationRefusal(`${name} arguments do not match its strict catalog input schema.`)
  }
  let outcome: DevToolResult<unknown>
  try {
    switch (name) {
      case PUBLISH_CHANGES_TOOL: {
        const header = readString(args, 'header')
        if (header === null) return validationRefusal('publish_changes requires a non-empty `header` string.')
        outcome = await context.publishChanges(header)
        break
      }
      case OPEN_PULL_REQUEST_TOOL: {
        const title = readString(args, 'title')
        const body = readString(args, 'body')
        if (title === null) return validationRefusal('open_pull_request requires a non-empty `title` string.')
        if (body === null) return validationRefusal('open_pull_request requires a non-empty `body` string.')
        outcome = await context.openPullRequest(title, body)
        break
      }
      case UPDATE_PULL_REQUEST_BODY_TOOL: {
        const body = readString(args, 'body')
        if (body === null) return validationRefusal('update_pull_request_body requires a non-empty `body` string.')
        outcome = await context.updatePullRequestBody(body)
        break
      }
      case REFRESH_EVIDENCE_TOOL:
        outcome = await context.refreshEvidence()
        break
      case READ_PULL_REQUEST_TOOL:
        outcome = await context.readPullRequest()
        break
      case RUN_CHECKS_TOOL:
        outcome = await context.runChecks()
        break
      case REPAIR_PLAN_TOOL:
        outcome = context.repairPlan
          ? await context.repairPlan()
          : {
              ok: false,
              error: devToolError(
                'dependency_unavailable',
                'never',
                'not_started',
                'repair-plan-unavailable',
                'This driver does not implement mid-run plan repair.',
                'Report the unavailable tool; do not repair or widen the brief yourself.'
              )
            }
        break
      case FETCH_DOCUMENTATION_TOOL: {
        const parsed = parseFetchDocumentationInput(args)
        if (!parsed.ok) return parsed
        outcome = await context.fetchDocumentation(parsed.input)
        break
      }
      case READ_SOURCE_TOOL: {
        const parsed = parseReadSourceInput(args)
        if (!parsed.ok) return parsed
        if (!context.readSource) {
          return {
            ok: false,
            error: devToolError(
              'dependency_unavailable',
              'never',
              'not_started',
              'read-source-unavailable',
              'this dispatch serves no pinned required sources',
              'Judge without the source and say in your report that it could not be read.'
            )
          }
        }
        outcome = await context.readSource(parsed.input)
        break
      }
      default:
        return refusal(
          'unknown-tool',
          `no such dev tool: ${JSON.stringify(name)}`,
          `Call one of: ${DEV_TOOL_NAMES.join(', ')}.`
        )
    }
  } catch (err) {
    return {
      ok: false,
      error: devToolError(
        'internal',
        'new_attempt',
        'uncertain',
        'tool-execution',
        err instanceof Error ? err.message : String(err),
        `Inspect the driver log and reconcile any possible ${name} effect before retrying.`
      )
    }
  }
  if (outcome.ok && !validatesJsonSchema(catalog.successOutputSchema, outcome.result)) {
    return {
      ok: false,
      error: devToolError(
        'internal',
        'new_attempt',
        'uncertain',
        'tool-output',
        `${name} returned a success value outside its catalog schema.`,
        'Inspect the driver implementation and reconcile any possible effect before retrying.'
      )
    }
  }
  return outcome
}

/**
 * The context a reviewer's server runs on: its one handler, `read_source`.
 * Every Developer method refuses as well, though the role grant already
 * refuses those calls before any handler is reached.
 */
export function reviewerDevToolContext(
  readSource: (input: ReadSourceInput) => Promise<DevToolResult<ReadSourceResult>>
): DevToolContext {
  const notGranted = async (): Promise<{ ok: false; error: DevToolRefusal }> => ({
    ok: false,
    error: devToolError(
      'unauthorized',
      'never',
      'not_started',
      'role-grant',
      'a reviewer is granted read_source only',
      'Call read_source, or finish the turn.'
    )
  })
  return {
    publishChanges: notGranted,
    openPullRequest: notGranted,
    updatePullRequestBody: notGranted,
    refreshEvidence: notGranted,
    readPullRequest: notGranted,
    runChecks: notGranted,
    fetchDocumentation: notGranted,
    readSource
  }
}

export type CreateDevToolsMcpServerOptions = {
  serverVersion: string
  context: DevToolContext
  /** The dispatched role whose grant decides what is listed and what may be called. */
  role: string
  /** The process's tool-grant policy; a server built without one is refused. */
  toolGrants: ToolGrantPolicy
  /** Checks the capability each call carries; absent, the server serves its single caller as the standalone dispatch does. */
  capability?: DispatchCapabilityCheck
  /** Observes each completed outcome of an authenticated call; absent, nothing is observed and delivery is unchanged. */
  observe?: DevToolOutcomeObserver
}

/**
 * Builds the dev-tools server over the shared protocol core and a driver-side
 * `DevToolContext`, listing and accepting only `role`'s granted tools. The
 * driver hosts the returned `serve` on a unix socket; a fixture drives
 * `handleLine` directly with a faked context.
 */
export function createDevToolsMcpServer(opts: CreateDevToolsMcpServerOptions): McpServerCore {
  const toolGrants = assertToolGrantPolicy(opts.toolGrants, 'createDevToolsMcpServer')
  return createMcpServerCore({
    protocolVersion: MCP_PROTOCOL_VERSION,
    serverName: DEV_TOOLS_MCP_SERVER_NAME,
    serverVersion: opts.serverVersion,
    listTools: () => servedTools(toolGrants, opts.role).map(serveTool),
    callTool: (name, args) =>
      dispatchDevTool(toolGrants, opts.context, opts.role, name, args, opts.capability, opts.observe)
  })
}
