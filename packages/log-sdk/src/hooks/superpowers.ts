import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { readRegularFile } from './files.js'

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
    ),
    version: z.string().max(40).optional()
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
    const round = text
      .match(/Fix round[\s:*\u2013\u2014-]*(All findings addressed|Findings remain open)/i)?.[1]
      ?.toLowerCase()
    const severities = breakageSeverities(text)
    if (round === undefined) return { verdict: 'unknown', severities }
    const blocking = severities.some((severity) => severity !== 'Minor')
    return { verdict: round.startsWith('all') && !blocking ? 'approve' : 'changes_requested', severities }
  }
  const quality = text.match(/Task quality[\s:*\u2013\u2014-]*(Approved|Needs fixes)/i)?.[1]?.toLowerCase()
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

const BRIEF =
  /(?:^|[\s"'=:(/])((?:[^\s"'`;|&<>()]*\/)?\.superpowers\/sdd\/([A-Za-z0-9._-]+)\/task-(\d{1,6})-brief\.md)\b/

/**
 * The plan task a tool call works on, from the task brief file it names: Superpowers writes each task's brief to
 * `.superpowers/sdd/<plan>/task-<N>-brief.md` and every agent of the task reads it — the one place the task shows on
 * a host that keeps the dispatch text from hooks. The task's name is the plan's own `Task <N>: name` heading: the plan
 * the folder's ledger names, else `docs/superpowers/plans/<plan>.md`, else the brief itself, each read only inside the
 * project. A brief the controller wrote by hand may leave the heading out.
 */
export function briefTask(input: unknown, repoRoot: string): { task: number; name: string } | undefined {
  let text: string
  try {
    text = typeof input === 'string' ? input : JSON.stringify(input ?? '')
  } catch {
    return undefined
  }
  const match = BRIEF.exec(text.slice(0, 64 * 1024))
  const task = taskNumber(match?.[3])
  const brief = match?.[1]
  const plan = match?.[2]
  if (brief === undefined || plan === undefined || task === undefined) return undefined
  // The plan's own heading names the task; a brief the controller wrote by hand may carry no heading.
  const ledger = readInside(repoRoot, `.superpowers/sdd/${plan}/progress.md`, 4096)
  const planned = ledger?.match(/^#[^\n]*plan:[ \t]*(\S+\.md)[ \t]*$/m)?.[1]
  for (const file of [planned, `docs/superpowers/plans/${plan}.md`, brief]) {
    if (file === undefined) continue
    const name = taskName(taskHeading(readInside(repoRoot, file, 256 * 1024), task))
    if (name !== undefined) return { task, name }
  }
  return { task, name: `Task ${task}` }
}

/** The name in a `Task <N>: name` heading of the given task, outside fenced code. */
function taskHeading(text: string | undefined, task: number): string | undefined {
  if (text === undefined) return undefined
  let fenced = false
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    if (fenced) continue
    const found = line.match(/^#+[ \t]+Task[ \t]+(\d+)[ \t]*[:.\u2013\u2014-]?[ \t]*(.+)$/)
    if (found !== null && Number(found[1]) === task) return found[2]
  }
  return undefined
}

/** The start of a file inside the project, up to `limit` bytes; `undefined` when it is missing or outside. */
function readInside(repoRoot: string, file: string, limit: number): string | undefined {
  try {
    const root = realpathSync(repoRoot)
    const real = realpathSync(file.startsWith('/') ? file : `${root}/${file}`)
    if (!real.startsWith(`${root}/`)) return undefined
    return readRegularFile(real, limit)?.toString('utf8')
  } catch {
    return undefined
  }
}

/** A task agent seated from its brief: what its hand-back reads as decides its seat. */
export function seatFromReply(reply: string | undefined): Role {
  if (readReview(reply, SEATS.reviewer).verdict !== 'unknown') return SEATS.reviewer
  if (readReview(reply, SEATS.rereviewer).verdict !== 'unknown') return SEATS.rereviewer
  return SEATS.implementer
}

const VERSION = /^[0-9A-Za-z.+-]{1,40}$/
const SKILL_FILE = /(\/[^\s"'`;|&<>()]{1,400}?)\/skills\/[A-Za-z0-9._-]{1,80}\/SKILL\.md/g

/** A small JSON file read whole; `undefined` when it is missing, too large or not JSON. */
function readJsonFile(path: string): unknown {
  const limit = 256 * 1024
  try {
    const head = readRegularFile(realpathSync(path), limit)
    if (head === undefined || head.length === limit) return undefined
    return JSON.parse(head.toString('utf8'))
  } catch {
    return undefined
  }
}

const versionOf = (value: unknown): string | undefined =>
  typeof value === 'string' && VERSION.test(value) ? value : undefined

/** The version a Superpowers plugin folder declares in its Codex or Claude Code manifest. */
function manifestVersion(root: string): string | undefined {
  for (const dir of ['.codex-plugin', '.claude-plugin']) {
    const manifest = readJsonFile(join(root, dir, 'plugin.json')) as { name?: unknown; version?: unknown } | undefined
    if (manifest?.name === 'superpowers' && versionOf(manifest.version) !== undefined)
      return versionOf(manifest.version)
  }
  return undefined
}

const realOrSelf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * The Superpowers version a tool call loads a skill from: a Codex agent reads the skill's `SKILL.md` inside the
 * plugin folder, whose manifest declares the version; Claude Code's Skill tool names `superpowers:<skill>`, and Claude
 * Code's list of installed plugins gives the version installed for the project, else for the user.
 */
export function superpowersVersion(
  tool: string | undefined,
  input: unknown,
  repoRoot: string,
  claudeDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
  codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex')
): string | undefined {
  const skill = (input as { skill?: unknown } | undefined)?.skill
  if (tool === 'Skill' && typeof skill === 'string' && skill.startsWith('superpowers:')) {
    const installed = readJsonFile(join(claudeDir, 'plugins', 'installed_plugins.json')) as
      | { plugins?: Record<string, unknown> }
      | undefined
    const project = realOrSelf(repoRoot)
    const entries = Object.entries(installed?.plugins ?? {})
      .filter(([key, value]) => key.startsWith('superpowers@') && Array.isArray(value))
      .flatMap(
        ([, value]) => value as { scope?: unknown; projectPath?: unknown; version?: unknown; installPath?: unknown }[]
      )
    const chosen =
      entries.find((entry) => typeof entry.projectPath === 'string' && realOrSelf(entry.projectPath) === project) ??
      entries.find((entry) => entry.scope === 'user')
    return (
      versionOf(chosen?.version) ??
      (typeof chosen?.installPath === 'string' ? manifestVersion(chosen.installPath) : undefined)
    )
  }
  let text: string
  try {
    text = typeof input === 'string' ? input : JSON.stringify(input ?? '')
  } catch {
    return undefined
  }
  // Only a plugin the host installed, or one inside the project, is read: a tool call can name any path.
  const places = [repoRoot, claudeDir, codexHome].map(realOrSelf)
  for (const match of text.slice(0, 64 * 1024).matchAll(SKILL_FILE)) {
    const root = match[1]
    if (root === undefined || !root.split('/').some((part) => part.startsWith('superpowers'))) continue
    const real = realOrSelf(root)
    if (!places.some((place) => real.startsWith(`${place}/`))) continue
    const version = manifestVersion(root)
    if (version !== undefined) return version
  }
  return undefined
}
