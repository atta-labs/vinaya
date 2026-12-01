/**
 * Vinaya's role facts — every role name the broker, the per-turn worker
 * boundary, the driver-run tool server and the task-tool router enforce
 * against. The enforcing modules hold the logic and name no role; they read
 * these facts through the policies `vinaya-policies.ts` composes.
 */

import type { TaskToolName } from '@harness/kernel/tools/catalog/task-tools'
import { VINAYA_LOG_ROLE_NAMES } from '../log/log-roles'
import type { BrokerRolePolicy } from '@harness/kernel/tools/host/broker.js'
import type { ToolGrantPolicy } from '@harness/kernel/tools/role-grants.js'
import type { RouterRolePolicy } from '@harness/kernel/tools/host/router.js'
import type { BoundaryRolePolicy } from '@harness/kernel/isolation/worker-boundary.js'

// --- tool grants (`harness/processes/vinaya-strict/loops/dev-review/dev-review-capabilities-contracts.md` §3) --

/** The roles the driver dispatches against the tool server's grant table. The controller is listed so its empty grant is explicit, not implied. */
export const GRANTED_ROLES = ['developer', 'code-reviewer', 'security', 'plan-reviewer', 'controller'] as const

export type GrantedRole = (typeof GRANTED_ROLES)[number]

/**
 * Per role, every tool it may call: the Developer its driver tools, each
 * reviewer only `read_source` — the pinned required sources, never a URL
 * fetch or a Developer tool. The Operator's tools are a separate server with
 * its own launch, and are not granted through this table.
 */
export const ROLE_TOOL_GRANTS: Readonly<Record<GrantedRole, readonly string[]>> = {
  developer: [
    'repair_plan',
    'fetch_documentation',
    'run_checks',
    'publish_changes',
    'open_pull_request',
    'update_pull_request_body',
    'refresh_evidence',
    'read_pull_request'
  ],
  'code-reviewer': ['read_source'],
  security: ['read_source'],
  // The Plan reviewer reads and searches the code and its history with its own shell and holds no driver tool.
  'plan-reviewer': [],
  controller: []
}

export const VINAYA_TOOL_GRANTS: ToolGrantPolicy = { roles: GRANTED_ROLES, grants: ROLE_TOOL_GRANTS }

// --- the broker ---------------------------------------------------------------

/**
 * The broker recognizes exactly Vinaya's Log roles (`log/log-roles.ts`), and
 * maps only the Developer — `isolation.md` §1's "Worker" row — to the Worker
 * grant. `code-reviewer` and `security` are real dispatched roles that hold no
 * Worker grant; `principal`, `planner`, `archivist` and `architect` are never
 * dispatched-child values at all. A protected-path refusal sends the path to
 * the Planner, who owns the task's Surface.
 */
export const VINAYA_BROKER_ROLES: BrokerRolePolicy = {
  recognizedRoles: VINAYA_LOG_ROLE_NAMES,
  workerRoles: ['developer'],
  surfaceOwner: 'the Planner'
}

// --- the per-turn worker boundary --------------------------------------------

/**
 * The sessions area names a role by prefix; `code-reviewer` is listed first
 * because its own hyphen would otherwise read as role `code`. The Developer's
 * round directory is literally `developer`; a reviewer's is `reviewer-work` or
 * `security-work`, with a `-retry<k>` or `-redispatch<k>` sibling — the result
 * directories reviewers wrote before they returned their review as structured
 * output, still attributed to their role. The code and security reviewers
 * are dispatched concurrently, in one `Promise.all`, for the same round.
 */
export const VINAYA_BOUNDARY_ROLES: BoundaryRolePolicy = {
  sessionRoles: ['code-reviewer', 'developer', 'security'],
  roundDirectory: (role) => {
    if (role === 'developer') return { name: 'developer', suffixed: false }
    return { name: role === 'code-reviewer' ? 'reviewer-work' : 'security-work', suffixed: true }
  },
  concurrentSibling: (role) => (role === 'code-reviewer' ? 'security' : role === 'security' ? 'code-reviewer' : null)
}

// --- the Operator's tool grant, the boundary the seat host enforces ---------

/**
 * The complete, closed set of tools the Operator seat is granted — the six
 * task tools, and nothing else. This is the machine-readable twin of the
 * Operator role doctrine's `allowed-tools` frontmatter and of the generated
 * skill's `allowed-tools`, and it is the list the Operator's tool server
 * serves; a test binds all four so no representation drifts from another. The
 * seat host refuses every tool outside this set: a registered tool is a
 * capability, but the grant is what says the Operator may call it — a shell,
 * a forge write, an Issue edit, a review publish or a merge is never in it.
 */
export const OPERATOR_TOOL_GRANT = [
  'task_start',
  'task_status',
  'task_escalation_read',
  'task_pr_read',
  'task_resume',
  'task_cancel'
] as const satisfies readonly TaskToolName[]

export type OperatorGrantedTool = (typeof OPERATOR_TOOL_GRANT)[number]

/** True only for a tool inside the Operator's grant. Any name not in `OPERATOR_TOOL_GRANT` (a shell, a forge write, an Issue edit, `merge`, a review publish) is outside the grant. */
export function isOperatorGranted(tool: string): tool is OperatorGrantedTool {
  return (OPERATOR_TOOL_GRANT as readonly string[]).includes(tool)
}

// --- the Planner's tool grant, the boundary its seat enforces -----------------

/**
 * The complete, closed set of tools the Planner seat is granted — the Planner
 * tools (`thinking/planner/tools/planner-tools.ts`), and nothing else.
 * The Planner is granted no task tool and the Operator no Planner tool: each
 * seat serves only its own catalog entries, and a test binds the two grants
 * in both directions.
 */
export const PLANNER_TOOL_GRANT = [
  'task_issue_create',
  'task_issue_edit',
  'task_issue_surface',
  'task_objectives_edit',
  'task_documentation_edit',
  'brief_render',
  'task_issue_validate',
  'plan_draft_submit',
  'plan_draft_from_issues',
  'plan_draft_read',
  'plan_draft_check',
  'plan_draft_preview',
  'plan_review_start',
  'plan_review_status',
  'plan_review_decide',
  'plan_approve',
  'plan_publish'
] as const

export type PlannerGrantedTool = (typeof PLANNER_TOOL_GRANT)[number]

/** The Planner seat's grant: what its refusals name the seat, and who an ungranted act is asked of. */
export const VINAYA_PLANNER_ROUTER_ROLES: RouterRolePolicy = {
  grantedTools: PLANNER_TOOL_GRANT,
  seat: 'the Planner',
  askedOf: 'the Principal'
}

/** Closed Milestone grants; neither seat gains task or Planner tools. */
export const ARCHITECT_TOOL_GRANT = [
  'milestone_create',
  'milestone_edit',
  'milestone_delete',
  'milestone_adopt',
  'milestone_status',
  'milestone_close'
] as const
export const TRANCHE_ARCHIVIST_TOOL_GRANT = ['milestone_status', 'milestone_close'] as const
export const VINAYA_ARCHITECT_ROUTER_ROLES: RouterRolePolicy = {
  grantedTools: ARCHITECT_TOOL_GRANT,
  seat: 'the Architect',
  askedOf: 'the Planner or Principal'
}
export const VINAYA_TRANCHE_ARCHIVIST_ROUTER_ROLES: RouterRolePolicy = {
  grantedTools: TRANCHE_ARCHIVIST_TOOL_GRANT,
  seat: 'the Tranche Archivist',
  askedOf: 'the Architect or Principal'
}

// --- the task-tool router -----------------------------------------------------

/**
 * The Operator's grant (`harness/processes/vinaya-strict/executing/operator/doctrine.md`'s allowed tools, mirrored
 * by `OPERATOR_TOOL_GRANT`), and the names its refusals print: a shell, a forge
 * write, an Issue edit, a review publish or a merge is asked of the Planner or
 * Principal instead.
 */
export const VINAYA_ROUTER_ROLES: RouterRolePolicy = {
  grantedTools: OPERATOR_TOOL_GRANT,
  seat: 'the Operator',
  askedOf: 'the Planner or Principal'
}
