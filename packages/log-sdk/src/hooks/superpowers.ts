import { z } from 'zod'

/** The seats a plan task's agents sit in; any other agent keeps the host's own agent type. */
export const SEATS = {
  implementer: 'implementer',
  reviewer: 'task-reviewer',
  rereviewer: 're-reviewer'
} as const

export type Role = (typeof SEATS)[keyof typeof SEATS]
export type Severity = 'Critical' | 'Important' | 'Minor'
export type Verdict = 'approve' | 'changes_requested' | 'unknown'

/** What a dispatch says of itself: its role and, when it carries them, the plan task's number and name. */
export type Dispatch = { role: Role; task?: number; name?: string }

/** What a reviewer's reply came to: the verdict and the severity of each finding, never the reply's text. */
export type ReviewReading = { verdict: Verdict; severities: Severity[] }

const count = z.number().int().nonnegative()
const roleSchema = z.enum([SEATS.implementer, SEATS.reviewer, SEATS.rereviewer])
const severitySchema = z.enum(['Critical', 'Important', 'Minor'])

export const reviewState = z
  .object({
    verdict: z.enum(['approve', 'changes_requested', 'unknown']),
    severities: z.array(severitySchema).max(64)
  })
  .strict()

/** The recognition state one session keeps: dispatches waiting for their agent, agents seated, plan tasks open. */
export const superpowersState = z
  .object({
    pending: z
      .array(z.object({ callId: z.string(), role: roleSchema.optional(), task: count.optional() }).strict())
      .max(16),
    seats: z.record(z.object({ role: roleSchema, task: count }).strict()),
    tasks: z.record(
      z
        .object({
          name: z.string().max(120),
          startTime: count,
          round: count,
          roundStart: count,
          ended: z.boolean().optional()
        })
        .strict()
    )
  })
  .strict()

export type SuperpowersState = z.infer<typeof superpowersState>

const taskNumber = (value: string | undefined): number | undefined => {
  const parsed = value === undefined ? undefined : Number(value)
  return parsed !== undefined && Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined
}

const taskName = (value: string | undefined): string | undefined => {
  const name = value
    ?.split(/\r\n|\r|\n/)[0]
    ?.trim()
    .slice(0, 120)
  return name === undefined || name === '' ? undefined : name
}

/** Claude Code: the Agent call's short description, as the dispatch templates word it. */
export function claudeDispatch(input: Record<string, unknown>): Dispatch | undefined {
  const description = typeof input.description === 'string' ? input.description.trim() : ''
  const implement = description.match(/^Implement Task (\d{1,6}): (.+)$/)
  if (implement !== null) {
    const task = taskNumber(implement[1])
    const name = taskName(implement[2])
    if (task !== undefined && name !== undefined) return { role: SEATS.implementer, task, name }
    return undefined
  }
  const rereview = description.match(/^Re-review Task (\d{1,6}) fix round \d{1,3}$/)
  if (rereview !== null) {
    const task = taskNumber(rereview[1])
    return task === undefined ? undefined : { role: SEATS.rereviewer, task }
  }
  const review = description.match(/^Review Task (\d{1,6}) \(spec \+ quality\)$/)
  if (review !== null) {
    const task = taskNumber(review[1])
    return task === undefined ? undefined : { role: SEATS.reviewer, task }
  }
  return undefined
}

/** Codex: the start of the spawn message, as the dispatch templates open it; a review's opening names no task. */
export function codexDispatch(input: Record<string, unknown>): Dispatch | undefined {
  const message = typeof input.message === 'string' ? input.message.slice(0, 600).trimStart() : ''
  const implement = message.match(/^You are implementing Task (\d{1,6}): (.+)/)
  if (implement !== null) {
    const task = taskNumber(implement[1])
    const name = taskName(implement[2])
    return task === undefined || name === undefined ? undefined : { role: SEATS.implementer, task, name }
  }
  if (/^You are re-reviewing one task's fix round/.test(message)) return { role: SEATS.rereviewer }
  if (/^You are reviewing one task's implementation/.test(message)) return { role: SEATS.reviewer }
  return undefined
}

const none = /^\s*(?:none|n\/a|no (?:issues|findings)[^\n]*|-|—)\.?\s*$/i

/** The findings in a severity section: bullets, numbered lines and deeper headings; a bare "None" is no finding. */
function countItems(body: string): number {
  let items = 0
  for (const line of body.split('\n')) {
    const item = line.match(/^ {0,3}(?:[-*+]|\d+[.)])\s+(.+)$/) ?? line.match(/^#{5,6}\s+(\S.*)$/)
    if (item?.[1] !== undefined && !/^\**none\b/i.test(item[1])) items += 1
  }
  if (items > 0) return items
  const text = body.trim()
  return text === '' || none.test(text) ? 0 : 1
}

function section(reply: string, severity: Severity): string | undefined {
  const lines = reply.split('\n')
  const start = lines.findIndex((line) => new RegExp(`^#{3,5}\\s*${severity}\\b`, 'i').test(line))
  if (start < 0) return undefined
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^#{1,4}\s/.test(line))
  return (end < 0 ? rest : rest.slice(0, end)).join('\n')
}

function reviewSeverities(reply: string): Severity[] {
  const found: Severity[] = []
  for (const severity of ['Critical', 'Important', 'Minor'] as const) {
    const body = section(reply, severity)
    if (body !== undefined) for (let i = 0; i < countItems(body); i += 1) found.push(severity)
  }
  return found
}

function breakageSeverities(reply: string): Severity[] {
  const lines = reply.split('\n')
  const start = lines.findIndex((line) => /^#{2,5}\s*New Breakage\b/i.test(line))
  if (start < 0) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^#{1,5}\s/.test(line))
  const found: Severity[] = []
  for (const line of end < 0 ? rest : rest.slice(0, end)) {
    if (!/^ {0,3}(?:[-*+]|\d+[.)])\s+/.test(line)) continue
    const word = line.match(/\b(Critical|Important|Minor)\b/i)?.[1]?.toLowerCase()
    if (word === 'critical') found.push('Critical')
    else if (word === 'important') found.push('Important')
    else if (word === 'minor') found.push('Minor')
  }
  return found
}

/**
 * Reads a reviewer's reply for its verdict and its findings' severities, following the review templates' format.
 * A reply that does not follow the format reads as unknown; the reply itself is never kept.
 */
export function readReview(reply: string | undefined, role: Role): ReviewReading {
  const text = (reply ?? '').replace(/\r\n?/g, '\n')
  if (text === '') return { verdict: 'unknown', severities: [] }
  if (role === SEATS.rereviewer) {
    const round = text.match(/Fix round:?\**\s*(All findings addressed|Findings remain open)/i)?.[1]?.toLowerCase()
    const severities = breakageSeverities(text)
    if (round === undefined) return { verdict: 'unknown', severities }
    const blocking = severities.some((severity) => severity !== 'Minor')
    return { verdict: round.startsWith('all') && !blocking ? 'approve' : 'changes_requested', severities }
  }
  const quality = text.match(/Task quality:?\**\s*(Approved|Needs fixes)/i)?.[1]?.toLowerCase()
  const severities = reviewSeverities(text)
  if (quality === undefined) return { verdict: 'unknown', severities }
  const specFailed = /^\s*(?:[-*]\s*)?❌/m.test(text)
  const blocking = severities.some((severity) => severity !== 'Minor')
  return { verdict: quality === 'approved' && !specFailed && !blocking ? 'approve' : 'changes_requested', severities }
}

/** Critical and Important findings block; Minor ones never do. */
export function blocks(severity: Severity): boolean {
  return severity !== 'Minor'
}

/** The seat a binding gives the agent that starts next, from the dispatches waiting and the agents already seated. */
export function bindAgent(state: SuperpowersState, agentId: string): { role: Role; task: number } | undefined {
  const known = state.seats[agentId]
  if (known !== undefined) return known
  // Two dispatches waiting at once cannot be told apart: nothing is guessed.
  if (state.pending.length !== 1) return undefined
  const [only] = state.pending
  if (only === undefined) return undefined
  state.pending.length = 0
  if (only.role === undefined || only.task === undefined) return undefined
  const seat = { role: only.role, task: only.task }
  state.seats[agentId] = seat
  const ids = Object.keys(state.seats)
  for (const id of ids.slice(0, Math.max(0, ids.length - 64))) delete state.seats[id]
  return seat
}
