// GitHub blocks the `pull_request_target` event on a public repository unless an
// Actions policy allows it, so the generated workflows that use it never start
// there. This module holds what Vinaya tells the owner about that: the two
// files, the printed text with the one command that allows the event for them,
// and the reading of the repository's policies. Vinaya never sets a policy.

import {
  BODY_CHECKS_WORKFLOW_PATH,
  REVIEW_WORKFLOW_PATH
} from '@harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.js'

export const GATE_TRIGGER_EVENT = 'pull_request_target'

/** The generated workflow files that use `GATE_TRIGGER_EVENT`, and no other. */
export const GATE_TRIGGER_WORKFLOW_PATHS = [REVIEW_WORKFLOW_PATH, BODY_CHECKS_WORKFLOW_PATH] as const

/** The heading of the printed text — what `vinaya doctor` names to point at it. */
export const GATE_TRIGGER_HEADING = 'Public repository: allow the event the review gate starts on'

const POLICY = {
  name: 'Vinaya review gate',
  enforcement: 'active',
  conditions: { workflow_path: { include: GATE_TRIGGER_WORKFLOW_PATHS, exclude: [] } },
  rules: [{ type: 'restrict_action_events', parameters: { allowed_events: [GATE_TRIGGER_EVENT] } }]
}

export const GATE_TRIGGER_NOTE = `${GATE_TRIGGER_HEADING}

GitHub blocks the event ${GATE_TRIGGER_EVENT} on a public repository by default.
There the required review gate never starts, and no pull request can merge
until you allow the event. A private or internal repository needs nothing.

This command (an Actions policy, for an admin of the repository) allows it for
the two generated workflow files that use it, and for no other file:

  gh api -X POST repos/{owner}/{repo}/actions/policies --input - <<<'${JSON.stringify(POLICY, null, 2).replace(/\n/g, '\n  ')}'

The same is done in the repository's settings: Settings, Actions, Policies.

It is safe for these two files: every job in them checks out the default branch
only, never runs code of the pull request and holds no write permission. One job
fetches the commits of the pull request as git objects to compare them, and
never checks them out. Neither file uses another event, so nothing else of the
repository changes.

To undo it, delete the "${POLICY.name}" policy under Settings, Actions, Policies.`

/** `unknown` is "could not be checked", and is never to be reported as allowed. */
export type GateTriggerReading = 'allowed' | 'blocked' | 'unknown'

/** One GitHub REST read by path: resolves to the parsed answer, throws when refused. */
export type GitHubRead = (path: string) => Promise<unknown>

type Coverage = 'covers' | 'does-not-cover' | 'unknown'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

/** A workflow file path naming exactly one file: no glob, no `~` keyword, no other spelling. */
const isPlainPath = (entry: string): boolean => /^\.github\/workflows\/[A-Za-z0-9._-]+$/.test(entry)

function coverage(conditions: unknown, file: string): Coverage {
  if (conditions === undefined || conditions === null) return 'covers'
  if (!isRecord(conditions)) return 'unknown'
  const condition = conditions.workflow_path
  if (condition === undefined) return 'covers'
  if (!isRecord(condition)) return 'unknown'
  const { include, exclude } = condition
  if (!isStringArray(include) || !isStringArray(exclude)) return 'unknown'
  if (exclude.includes(file)) return 'does-not-cover'
  const excludeRead = exclude.every(isPlainPath)
  // An empty include takes every file the exclude leaves.
  if (include.length === 0 || include.includes('~ALL') || include.includes(file)) {
    return excludeRead ? 'covers' : 'unknown'
  }
  return include.every(isPlainPath) ? 'does-not-cover' : 'unknown'
}

/** One policy's answer for one file; `null` when it says nothing about which events start it. */
function policyAnswer(policy: unknown, file: string): GateTriggerReading | null {
  if (!isRecord(policy) || typeof policy.enforcement !== 'string' || !Array.isArray(policy.rules)) return 'unknown'
  if (policy.enforcement !== 'active') return null
  const allowedLists: unknown[] = []
  for (const rule of policy.rules) {
    if (!isRecord(rule) || typeof rule.type !== 'string') return 'unknown'
    if (rule.type !== 'restrict_action_events') continue
    allowedLists.push(isRecord(rule.parameters) ? rule.parameters.allowed_events : undefined)
  }
  if (allowedLists.length === 0) return null
  const covered = coverage(policy.conditions, file)
  if (covered === 'does-not-cover') return null
  if (covered === 'unknown' || !allowedLists.every(isStringArray)) return 'unknown'
  return allowedLists.every((events) => events.includes(GATE_TRIGGER_EVENT)) ? 'allowed' : 'blocked'
}

/**
 * GitHub layers the policies that count, so every one must allow the event, and
 * with none that counts its default block holds. One that denies decides even
 * when another could not be read.
 */
function fileReading(policies: unknown[], file: string): GateTriggerReading {
  const answers = policies.map((policy) => policyAnswer(policy, file)).filter((answer) => answer !== null)
  if (answers.includes('blocked')) return 'blocked'
  if (answers.includes('unknown')) return 'unknown'
  return answers.length === 0 ? 'blocked' : 'allowed'
}

async function readOrNothing(read: GitHubRead, path: string): Promise<unknown> {
  try {
    return await read(path)
  } catch {
    return undefined
  }
}

/**
 * Whether the repository's Actions policies let both files start. The list
 * answers without conditions and rules, so each active policy is read by its
 * id. Both reads need administration rights on the repository.
 */
export async function readGateTriggerPolicy(
  read: GitHubRead,
  owner: string,
  repo: string
): Promise<GateTriggerReading> {
  const base = `repos/${owner}/${repo}/actions/policies`
  const list = await readOrNothing(read, `${base}?per_page=100`)
  if (!isRecord(list) || !Array.isArray(list.policies) || typeof list.total_count !== 'number') return 'unknown'
  // A list cut short could leave out the policy that denies.
  if (list.total_count > list.policies.length) return 'unknown'

  const policies: unknown[] = []
  for (const entry of list.policies) {
    if (!isRecord(entry) || typeof entry.id !== 'number' || typeof entry.enforcement !== 'string') {
      policies.push(undefined)
    } else if (entry.enforcement === 'active') {
      policies.push(await readOrNothing(read, `${base}/${entry.id}`))
    }
  }

  const readings = GATE_TRIGGER_WORKFLOW_PATHS.map((file) => fileReading(policies, file))
  if (readings.includes('blocked')) return 'blocked'
  return readings.includes('unknown') ? 'unknown' : 'allowed'
}

/** Whether GitHub's default block applies to this repository at all; `unknown` when its visibility was not read. */
export async function readRepositoryIsPublic(
  read: GitHubRead,
  owner: string,
  repo: string
): Promise<boolean | 'unknown'> {
  const answer = await readOrNothing(read, `repos/${owner}/${repo}`)
  if (!isRecord(answer)) return 'unknown'
  if (answer.visibility === 'public') return true
  if (answer.visibility === 'private' || answer.visibility === 'internal') return false
  return 'unknown'
}
