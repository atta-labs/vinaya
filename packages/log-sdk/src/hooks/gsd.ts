import { createHash } from 'node:crypto'
import { closeSync, fstatSync, readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { openRegularFile } from './files.js'
import type { Severity, Verdict } from './superpowers.js'

/**
 * GSD (get-shit-done) keeps each phase's work in `.planning/phases/<NN>-<slug>/`: its plans, a code review
 * (`<NN>-REVIEW.md`) and the phase verification (`<NN>-VERIFICATION.md`), each with YAML frontmatter. Those files, the
 * same on every host, are what a GSD phase is read from; nothing a person wrote in them is kept but their status words
 * and finding counts.
 */

/** A phase's number as its folder writes it, without leading zeros: `02` is `2`, a decimal phase `02.1` is `2.1`. */
export const PHASE_KEY = /^\d{1,3}(?:\.\d{1,3})?$/

const count = z.number().int().nonnegative()

export const gsdState = z
  .object({
    phases: z.record(
      z.string().regex(PHASE_KEY),
      z
        .object({
          dir: z.string().max(200),
          name: z.string().max(120),
          startTime: count,
          round: count,
          roundStart: count,
          ended: z.boolean().optional(),
          verification: z.string().length(64).optional(),
          review: z.string().length(64).optional()
        })
        .strict()
    )
  })
  .strict()

export type GsdState = z.infer<typeof gsdState>

const PHASE_PATH =
  /\.planning\/phases\/((\d{1,3})(?:\.(\d{1,3}))?-([A-Za-z0-9._-]{1,120}))(?:\/([A-Za-z0-9._-]{1,160}))?/g

/** The phases a tool call names, by their folder under `.planning/phases/`; a decimal phase is a phase of its own. */
export function phasesNamed(input: unknown): { phase: string; dir: string; name: string }[] {
  let text: string
  try {
    text = typeof input === 'string' ? input : JSON.stringify(input ?? '')
  } catch {
    return []
  }
  const found = new Map<string, { phase: string; dir: string; name: string }>()
  for (const match of text.slice(0, 64 * 1024).matchAll(PHASE_PATH)) {
    const dir = match[1]
    if (dir === undefined || match[2] === undefined) continue
    const phase = match[3] === undefined ? `${Number(match[2])}` : `${Number(match[2])}.${Number(match[3])}`
    if (found.has(phase)) continue
    found.set(phase, { phase, dir, name: (match[4] ?? '').replace(/-/g, ' ').slice(0, 120) })
  }
  return [...found.values()]
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
/** A patch's file lines, and the target of a shell redirect, `tee`, `mkdir`, `cp` or `mv`. */
const PATCH_FILE = /\*\*\* (?:Add|Update|Delete) File: ([^\n\\"]{1,400})/g
const SHELL_TARGET = /(?:>>?|\btee(?:\s+-a)?|\bmkdir(?:\s+-p)?|\b(?:cp|mv)\s+[^\s;|&]+)\s*['"]?([^\s'"\\;|&]{1,400})/g

/**
 * The phases a tool call writes in: a file tool's file, a patch's files, or a shell command's write targets. Reading
 * an earlier phase's files for context names its folder too, but works in no phase.
 */
export function phasesWritten(tool: string, input: unknown): Set<string> {
  const fields = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  if (WRITE_TOOLS.has(tool)) {
    const path = fields.file_path ?? fields.notebook_path
    return new Set(typeof path === 'string' ? phasesNamed(path).map((found) => found.phase) : [])
  }
  let text: string
  try {
    text = (typeof input === 'string' ? input : JSON.stringify(input ?? '')).slice(0, 64 * 1024)
  } catch {
    return new Set()
  }
  const targets = [...text.matchAll(PATCH_FILE), ...text.matchAll(SHELL_TARGET)].map((match) => match[1] ?? '')
  return new Set(phasesNamed(targets.join(' ')).map((found) => found.phase))
}

/** A file inside the project, read whole when it is a regular file under 256 KiB; `undefined` otherwise. */
function readInside(repoRoot: string, relative: string): string | undefined {
  try {
    const root = realpathSync(repoRoot)
    const real = realpathSync(join(root, relative))
    if (!real.startsWith(`${root}/`)) return undefined
    const fd = openRegularFile(real)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > 256 * 1024) return undefined
      const buffer = Buffer.alloc(stat.size)
      const read = readSync(fd, buffer, 0, stat.size, 0)
      return buffer.subarray(0, read).toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
}

/** The top-level `key: value` lines of a file's frontmatter, and one level of nesting under a bare `key:`. */
export function frontmatter(text: string): Record<string, string | Record<string, string>> {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines[0]?.trim() !== '---') return {}
  const out: Record<string, string | Record<string, string>> = {}
  let parent: Record<string, string> | undefined
  for (const line of lines.slice(1)) {
    if (line.trim() === '---') break
    const top = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/)
    if (top?.[1] !== undefined) {
      const value = (top[2] ?? '').trim()
      if (value === '') {
        parent = {}
        out[top[1]] = parent
      } else {
        parent = undefined
        out[top[1]] = value.replace(/^["']|["']$/g, '')
      }
      continue
    }
    const nested = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.+)$/)
    if (nested?.[1] !== undefined && parent !== undefined) parent[nested[1]] = (nested[2] ?? '').trim()
  }
  return out
}

export type PhaseFile = { digest: string; fields: Record<string, string | Record<string, string>> }

/** The phase's verification or review file, with a digest that tells a rewrite from a read. */
export function phaseFile(repoRoot: string, dir: string, kind: 'VERIFICATION' | 'REVIEW'): PhaseFile | undefined {
  const number = dir.match(/^(\d{1,3}(?:\.\d{1,3})?)-/)?.[1]
  if (number === undefined) return undefined
  const text = readInside(repoRoot, join('.planning', 'phases', dir, `${number}-${kind}.md`))
  if (text === undefined) return undefined
  return { digest: createHash('sha256').update(text).digest('hex'), fields: frontmatter(text) }
}

export type VerificationReading = { verdict: Verdict; outcome: 'green' | 'changes_requested' | 'escalated' }

/** `status: passed` approves the phase; `gaps_found` sends it round again; `human_needed` hands it to a person. */
export function readVerification(file: PhaseFile): VerificationReading | undefined {
  const status = file.fields.status
  if (status === 'passed') return { verdict: 'approve', outcome: 'green' }
  if (status === 'gaps_found') return { verdict: 'changes_requested', outcome: 'changes_requested' }
  if (status === 'human_needed') return { verdict: 'changes_requested', outcome: 'escalated' }
  return undefined
}

/** A code review's verdict and its findings by severity: critical blocks, a warning blocks, info never does. */
export function readCodeReview(file: PhaseFile): { verdict: Verdict; severities: Severity[] } | undefined {
  const status = file.fields.status
  if (status !== 'clean' && status !== 'issues_found') return undefined
  const findings = typeof file.fields.findings === 'object' ? file.fields.findings : {}
  const n = (key: string) => {
    const value = Number(findings[key] ?? 0)
    return Number.isInteger(value) && value >= 0 ? Math.min(value, 64) : 0
  }
  const severities: Severity[] = [
    ...Array<Severity>(n('critical')).fill('Critical'),
    ...Array<Severity>(n('warning')).fill('Important'),
    ...Array<Severity>(n('info')).fill('Minor')
  ]
  return { verdict: status === 'clean' ? 'approve' : 'changes_requested', severities }
}

/** The GSD version installed in the project, for Claude Code or Codex. */
export function gsdVersion(repoRoot: string): string | undefined {
  for (const host of ['.claude', '.codex']) {
    const text = readInside(repoRoot, join(host, 'get-shit-done', 'VERSION'))?.trim()
    if (text !== undefined && /^[0-9A-Za-z.+-]{1,40}$/.test(text)) return text
  }
  return undefined
}
