import { createReadStream } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { UsageRecorded } from '../writer/agent.js'
import { openRegularFile } from './core.js'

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
    // The host can still be appending the last line.
    return undefined
  }
}

export async function transcriptUsage(path: string | undefined): Promise<UsageRecorded> {
  if (!path) return { unknownReason: 'missing_transcript_path' }
  const file = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
  if (!isAbsolute(file)) return { unknownReason: 'invalid_transcript_path' }
  const seen = new Set<string>()
  const totals: UsageRecorded = {}
  try {
    const stream = createReadStream(file, { fd: openRegularFile(file), encoding: 'utf8' })
    const lines = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY })
    try {
      for await (const line of lines) {
        const entry = transcriptEntry(line)
        if (entry?.type !== 'assistant') continue
        const message = object(entry.message)
        const id = message?.id
        const usage = object(message?.usage)
        if (typeof id !== 'string' || id === '' || seen.has(id) || usage === undefined) continue
        let counted = false
        for (const [field, counter] of counters) {
          const value = wholeNumber(usage[field])
          if (value === undefined || value < 0) continue
          totals[counter] = (totals[counter] ?? 0) + value
          counted = true
        }
        if (counted) seen.add(id)
      }
    } finally {
      lines.close()
      stream.destroy()
    }
  } catch {
    return { unknownReason: 'unreadable_transcript' }
  }
  return seen.size === 0 ? { unknownReason: 'no_assistant_usage' } : { ...totals, costUnknownReason: 'not_reported' }
}
