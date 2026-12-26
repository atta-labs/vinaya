// Judges what a draft pull request on a task's branch can start. The code host
// runs the pull request's own copy of its workflow files, before any reviewer
// has read them, so no job such a draft starts may hold a write right or a
// secret other than the code host's read token.

import { parse } from 'yaml'
import { DRAFT_SKIP_CONDITION } from './artifacts.js'

export type WorkflowFile = { path: string; text: string }

/** `job` is null when the file as a whole cannot be read. */
export type DraftRunRisk = { path: string; job: string | null; reason: string }

// `workflow_run` is deliberately not judged: the code host takes that
// workflow's file from the default branch, so a draft cannot change what runs.
const DRAFT_EVENTS = ['pull_request', 'pull_request_target']

const READ_TOKEN = 'GITHUB_TOKEN'

const UNREADABLE = 'cannot be read'

type Mapping = Record<string, unknown>

function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The event names of one `on:` value, or null when its shape is not one. */
function eventNames(on: unknown): unknown[] | null {
  if (typeof on === 'string') return [on]
  if (Array.isArray(on)) return on.every((event) => typeof event === 'string') ? on : null
  return isMapping(on) ? Object.keys(on) : null
}

function rightsRisks(rights: unknown): string[] {
  if (rights === undefined || rights === null) return ['has no written rights']
  if (rights === 'read-all') return []
  if (rights === 'write-all') return ['has a write right: write-all']
  if (!isMapping(rights)) return [`rights ${UNREADABLE}`]
  return Object.entries(rights).flatMap(([scope, level]) => {
    if (level === 'read' || level === 'none') return []
    return [level === 'write' ? `has a write right: ${scope}` : `rights ${UNREADABLE}: ${scope}`]
  })
}

// A quoted string, the end of an expression, a name, or any other character.
const EXPRESSION_TOKEN = /'(?:[^']|'')*'?|\}\}|[A-Za-z_][\w-]*|\S/g

/** What one expression, given as its tokens, takes from the `secrets` context. */
function secretsNamedBy(tokens: string[]): string[] {
  return tokens.flatMap((token, i) => {
    // Context names are case-insensitive; `x.secrets` is a property, not the context.
    if (token.toLowerCase() !== 'secrets' || tokens[i - 1] === '.') return []
    const [access, key, close] = tokens.slice(i + 1, i + 4)
    let name: string | undefined
    if (access === '.' && key !== '*') name = key
    if (access === '[' && key?.startsWith("'") && close === ']') name = key.slice(1, -1)
    if (name === undefined) return ['passes its secrets on']
    return name.toUpperCase() === READ_TOKEN ? [] : [`is given the secret ${name}`]
  })
}

/** The secret risks of one string: of each `${{ }}` in it, or of all of it when `bare`. */
function textSecretRisks(text: string, bare: boolean): string[] {
  if (bare) return secretsNamedBy(text.match(EXPRESSION_TOKEN) ?? [])
  const risks: string[] = []
  const tokenizer = new RegExp(EXPRESSION_TOKEN)
  let open = text.indexOf('${{')
  while (open !== -1) {
    tokenizer.lastIndex = open + 3
    const tokens: string[] = []
    let match = tokenizer.exec(text)
    while (match !== null && match[0] !== '}}') {
      tokens.push(match[0])
      match = tokenizer.exec(text)
    }
    risks.push(...secretsNamedBy(tokens))
    open = match === null ? -1 : text.indexOf('${{', tokenizer.lastIndex)
  }
  return risks
}

/** Every secret risk under one value. An `if:` is an expression with or without `${{ }}`. */
function secretRisks(value: unknown, key = '', seen = new Set<unknown>()): string[] {
  if (typeof value === 'string') return textSecretRisks(value, key === 'if' && !value.includes('${{'))
  if (typeof value !== 'object' || value === null || seen.has(value)) return []
  seen.add(value)
  return Object.entries(value).flatMap(([childKey, child]) => [
    ...textSecretRisks(childKey, false),
    ...secretRisks(child, childKey, seen)
  ])
}

function jobRisks(job: unknown, workflow: Mapping): string[] {
  if (!isMapping(job)) return [UNREADABLE]
  if (job.if === DRAFT_SKIP_CONDITION) return []
  const risks = rightsRisks('permissions' in job ? job.permissions : workflow.permissions)
  if ('uses' in job) risks.push(`${UNREADABLE}: it calls another workflow file`)
  if (job.secrets === 'inherit') risks.push('passes its secrets on')
  risks.push(...secretRisks(job), ...secretRisks(workflow.env))
  return [...new Set(risks)]
}

function fileRisks({ path, text }: WorkflowFile): DraftRunRisk[] {
  const unreadable = [{ path, job: null, reason: UNREADABLE }]
  let workflow: unknown
  try {
    workflow = parse(text)
  } catch {
    return unreadable
  }
  if (!isMapping(workflow)) return unreadable

  // A YAML 1.1 reader turns the key `on` into the boolean `true`; 1.2 keeps the word.
  const triggers = ['on', 'true'].filter((key) => key in workflow).map((key) => eventNames(workflow[key]))
  if (triggers.length === 0 || triggers.includes(null)) return unreadable
  if (!triggers.flat().some((event) => DRAFT_EVENTS.includes(event as string))) return []

  const jobs = workflow.jobs
  if (!isMapping(jobs)) return unreadable
  return Object.entries(jobs).flatMap(([job, definition]) =>
    jobRisks(definition, workflow).map((reason) => ({ path, job, reason }))
  )
}

/**
 * Every job a draft on a task's branch starts that could write, or that holds a
 * secret. It reads no folder: the caller gives it the files of the head.
 */
export function draftRunRisks(files: WorkflowFile[]): DraftRunRisk[] {
  return files.flatMap(fileRisks)
}
