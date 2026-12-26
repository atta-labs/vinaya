/**
 * github-rate-limit.ts — recognise a GitHub rate-limit refusal in a `gh`
 * error and say when it lifts, for the check binaries that read the forge.
 *
 * The wording test deliberately duplicates the review loop's own copy rather
 * than importing it: a check binary carries no dependency on the loop.
 */

import { execFileSync } from 'node:child_process'

/** The rate-limit wording GitHub's REST and GraphQL APIs use, primary and secondary — nothing that merely mentions GitHub matches. */
const GITHUB_RATE_LIMIT_WORDING = /api rate limit (?:already )?exceeded|secondary rate limit|rate limit exceeded/i

const SECONDARY_RATE_LIMIT_WORDING = /secondary rate limit/i

/** Which of GitHub's separately counted budgets a refused call drew on. */
export type RateLimitBudget = 'GraphQL' | 'REST'

/** Is this `gh` error text GitHub refusing the call because of a rate limit? */
export function isGithubRateLimitError(text: string): boolean {
  return GITHUB_RATE_LIMIT_WORDING.test(text)
}

/** `gh` prefixes every GraphQL API error with `GraphQL:`; anything else came from the REST API. */
export function rateLimitBudget(errorText: string): RateLimitBudget {
  return errorText.trimStart().startsWith('GraphQL:') ? 'GraphQL' : 'REST'
}

/** Answers with the budgets in the form `GET /rate_limit` prints them. Injectable so tests need no forge. */
export type RateLimitReader = () => string

/**
 * The GraphQL question whose answer's headers say what is left of the budget it was counted in. GitHub counts one
 * login's GraphQL requests in more than one budget, and `GET /rate_limit` can report one that was not refused.
 */
export const GRAPHQL_RESET_QUESTION_ARGS: readonly string[] = [
  'api',
  '-i',
  'graphql',
  '-f',
  'query=query { viewer { login } }'
]

/** How often the question is put when its answers still have requests left. */
export const GRAPHQL_RESET_MAX_QUESTIONS = 4

/** The time limit of one question, so that a network that hangs does not hold the pause. */
export const GRAPHQL_RESET_QUESTION_TIMEOUT_MS = 10_000

/**
 * What one answer printed by `gh api -i` says: `spent` when its budget has no request left, with that budget's reset
 * in epoch seconds; `left` when it still has requests; `unreadable` when its headers do not say.
 */
export type GraphqlResetAnswer = { kind: 'spent'; reset: number } | { kind: 'left' } | { kind: 'unreadable' }

export function readGraphqlResetAnswer(response: string): GraphqlResetAnswer {
  const header = (name: string): number | null => {
    const match = new RegExp(`^x-ratelimit-${name}:[ \\t]*(\\d+)\\s*$`, 'im').exec(response)
    return match?.[1] === undefined ? null : Number(match[1])
  }
  const remaining = header('remaining')
  if (remaining === null) return { kind: 'unreadable' }
  if (remaining > 0) return { kind: 'left' }
  const reset = header('reset')
  return reset === null || reset <= 0 ? { kind: 'unreadable' } : { kind: 'spent', reset }
}

/** One question. A refused request makes `gh` exit with an error while the answer is still on its standard output. */
function askGraphql(): string {
  try {
    return execFileSync('gh', [...GRAPHQL_RESET_QUESTION_ARGS], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GRAPHQL_RESET_QUESTION_TIMEOUT_MS
    })
  } catch (err) {
    const stdout = (err as { stdout?: unknown }).stdout
    return typeof stdout === 'string' ? stdout : ''
  }
}

/** The GraphQL budget that has no request left, as the question's answers report it; no budget when none does. */
const graphqlReader: RateLimitReader = () => {
  for (let asked = 0; asked < GRAPHQL_RESET_MAX_QUESTIONS; asked += 1) {
    const answer = readGraphqlResetAnswer(askGraphql())
    if (answer.kind === 'spent')
      return JSON.stringify({ resources: { graphql: { remaining: 0, reset: answer.reset } } })
    if (answer.kind === 'unreadable') break
  }
  return JSON.stringify({ resources: {} })
}

/** The `rate_limit` endpoint does not count against any budget, so asking it never makes the refusal worse. */
const restReader: RateLimitReader = () =>
  execFileSync('gh', ['api', 'rate_limit'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** Both readers inherit this process's environment, so `gh` answers with the token the refused call ran with. */
const defaultReader = (budget: RateLimitBudget): RateLimitReader => (budget === 'GraphQL' ? graphqlReader : restReader)

/**
 * The budget's reset, in epoch seconds. A REST budget's is `GET /rate_limit`'s
 * `resources.core.reset`; a GraphQL budget's comes from the headers of a GraphQL
 * answer that has no request left. `null` when no reset applies: the read
 * failed, the reply carries no usable reset, or no budget read is spent — the
 * refusal was then a secondary limit, which reports no reset.
 */
export function readRateLimitReset(
  budget: RateLimitBudget,
  read: RateLimitReader = defaultReader(budget)
): number | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(read())
  } catch {
    return null
  }
  const resources = (parsed as { resources?: Record<string, { reset?: unknown; remaining?: unknown }> }).resources
  const entry = resources?.[budget === 'GraphQL' ? 'graphql' : 'core']
  if (!entry || typeof entry.reset !== 'number' || !Number.isFinite(entry.reset) || entry.reset <= 0) return null
  if (typeof entry.remaining === 'number' && entry.remaining > 0) return null
  return entry.reset
}

/** Epoch seconds as `HH:MM UTC`. */
export function formatResetUtc(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm} UTC`
}

/**
 * "GitHub rate limit (<budget>), resets at HH:MM UTC", or "… resets in a few
 * minutes" when no reset is reported (a secondary limit).
 */
export function rateLimitMessage(errorText: string, read?: RateLimitReader): string {
  const budget = rateLimitBudget(errorText)
  const reset = SECONDARY_RATE_LIMIT_WORDING.test(errorText) ? null : readRateLimitReset(budget, read)
  const when = reset === null ? 'resets in a few minutes' : `resets at ${formatResetUtc(reset)}`
  return `GitHub rate limit (${budget}), ${when}`
}

/** The stderr `execFileSync` captured on a failed `gh` call, plus its message, as one text. */
export function execErrorText(err: unknown): string {
  const e = err as { stderr?: unknown; message?: unknown }
  const stderr = e?.stderr === undefined || e.stderr === null ? '' : String(e.stderr)
  const message = typeof e?.message === 'string' ? e.message : ''
  return stderr.trim() !== '' ? `${stderr}\n${message}` : message
}
