import { closeSync, createReadStream, fstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { UsageRecorded } from '../writer/agent.js'
import { openRegularFile } from './core.js'

const MAX_TRANSCRIPT_BYTES = 8 * 1024 * 1024
const MAX_LINE_CHARS = 512 * 1024
const counters = [
  ['input_tokens', 'inputTokens'],
  ['output_tokens', 'outputTokens'],
  ['cache_read_input_tokens', 'cacheReadInputTokens']
] as const

export function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

function transcriptEntry(line: string): Record<string, unknown> | undefined {
  try {
    return object(JSON.parse(line))
  } catch {
    // Claude Code may have written a partial final line.
    return undefined
  }
}

type TranscriptResult = { usage: UsageRecorded; offset?: number }

function unknown(unknownReason: string, offset?: number): TranscriptResult {
  return { usage: { unknownReason }, ...(offset === undefined ? {} : { offset }) }
}

export async function transcriptUsage(
  path: string | undefined,
  deadline: number,
  offset = 0
): Promise<TranscriptResult> {
  if (!path) return unknown('missing_transcript_path')
  const file = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
  if (!isAbsolute(file)) return unknown('invalid_transcript_path')
  const seen = new Set<string>()
  const totals: UsageRecorded = {}
  let fd: number | undefined
  try {
    const remaining = Math.floor(deadline - performance.now())
    if (remaining <= 0) return unknown('transcript_time_limit')
    fd = openRegularFile(file)
    const size = fstatSync(fd).size
    if (size < offset) return unknown('transcript_changed')
    if (size === offset) return unknown('no_assistant_usage', offset)
    if (size - offset > MAX_TRANSCRIPT_BYTES) return unknown('transcript_size_limit')
    const signal = AbortSignal.timeout(remaining)
    const stream = createReadStream(file, { fd, start: offset, end: size - 1, signal })
    fd = undefined
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(chunk as Buffer)
    const bytes = Buffer.concat(chunks)
    if (bytes.length !== size - offset) return unknown('transcript_changed')
    let next = 0
    while (next < bytes.length) {
      if (performance.now() >= deadline) return unknown('transcript_time_limit')
      const newline = bytes.indexOf(10, next)
      const end = newline === -1 ? bytes.length : newline
      if (end - next > MAX_LINE_CHARS) return unknown('transcript_line_limit')
      const entry = transcriptEntry(bytes.toString('utf8', next, end))
      if (newline === -1 && entry === undefined) break
      next = newline === -1 ? end : end + 1
      if (entry?.type !== 'assistant') continue
      const message = object(entry.message)
      const id = message?.id
      const usage = object(message?.usage)
      if (typeof id !== 'string' || id === '' || seen.has(id) || usage === undefined) continue
      let counted = false
      for (const [field, counter] of counters) {
        const value = wholeNumber(usage[field])
        if (value === undefined || value < 0) continue
        const total = (totals[counter] ?? 0) + value
        if (!Number.isSafeInteger(total)) return unknown('invalid_token_total')
        totals[counter] = total
        counted = true
      }
      if (counted) seen.add(id)
    }
    const nextOffset = offset + next
    return seen.size === 0
      ? unknown('no_assistant_usage', nextOffset)
      : { usage: { ...totals, costUnknownReason: 'not_reported' }, offset: nextOffset }
  } catch (error) {
    return unknown(
      (error as NodeJS.ErrnoException).code === 'ABORT_ERR' ? 'transcript_time_limit' : 'unreadable_transcript'
    )
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
