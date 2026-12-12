import { closeSync, createReadStream, fstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { traceIdFor } from '../contract/ids.js'
import type { UsageRecorded } from '../writer/agent.js'
import { openRegularFile } from './files.js'

const MAX_LINE_BYTES = 512 * 1024
const MAX_CHECKPOINT_MESSAGES = 4096
// Claude reports its uncached input apart from the cache read and the cache creation; each is summed as reported,
// and the usage handed back adds the three into input as OpenTelemetry defines `gen_ai.usage.input_tokens`.
const counters = [
  ['input_tokens', 'inputTokens'],
  ['output_tokens', 'outputTokens'],
  ['cache_read_input_tokens', 'cacheReadInputTokens'],
  ['cache_creation_input_tokens', 'cacheCreationInputTokens']
] as const

type Tokens = { [K in (typeof counters)[number][1]]?: number }

/** `model` is the model the last assistant message read so far names, kept across incremental reads. */
export type TranscriptProgress = Tokens & { file: string; offset: number; seen: string[]; model?: string }
export type TranscriptResult = {
  usage: UsageRecorded
  progress?: TranscriptProgress
  offset?: number
  /** The model the last assistant message read so far names, when one does. */
  model?: string
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

function transcriptEntry(line: Buffer): Record<string, unknown> | undefined {
  try {
    return object(JSON.parse(line.toString('utf8')))
  } catch {
    return undefined
  }
}

/**
 * Every input token as OpenTelemetry defines `gen_ai.usage.input_tokens`: the uncached input, the cache read and the
 * cache creation added together. Absent when the transcript reported none of the three.
 */
function inputWithCache(tokens: Tokens): number | undefined {
  const parts = [tokens.inputTokens, tokens.cacheReadInputTokens, tokens.cacheCreationInputTokens]
  if (parts.every((part) => part === undefined)) return undefined
  const total = parts.reduce<number>((sum, part) => sum + (part ?? 0), 0)
  if (!Number.isSafeInteger(total)) throw new Error('transcript token total overflow')
  return total
}

export async function transcriptUsage(
  path: string | undefined,
  deadline: number,
  offset = 0,
  previous?: TranscriptProgress
): Promise<TranscriptResult> {
  if (!path) return { usage: { unknownReason: 'missing_transcript_path' } }
  const file = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
  if (!isAbsolute(file)) return { usage: { unknownReason: 'invalid_transcript_path' } }

  let progress: TranscriptProgress | undefined
  let fd: number | undefined
  const unknown = (unknownReason: string): TranscriptResult => ({
    usage: { unknownReason },
    ...(progress === undefined ? {} : { progress })
  })
  try {
    const remaining = Math.floor(deadline - performance.now())
    if (remaining <= 0) return unknown('transcript_time_limit')
    fd = openRegularFile(file)
    const stat = fstatSync(fd, { bigint: true })
    const identity = traceIdFor(JSON.stringify([file, String(stat.dev), String(stat.ino)]))
    const size = Number(stat.size)
    if (previous !== undefined && previous.file !== identity) return unknown('transcript_changed')
    progress = previous === undefined ? { file: identity, offset, seen: [] } : { ...previous }
    if (size < progress.offset) return unknown('transcript_changed')

    const seen = new Set(progress.seen)
    let model: string | undefined = progress.model
    const consume = (entry: Record<string, unknown> | undefined) => {
      if (entry?.type !== 'assistant' || progress === undefined) return
      const message = object(entry.message)
      // Claude Code marks messages it makes up itself with a placeholder model; those name no model.
      if (typeof message?.model === 'string' && message.model !== '' && !message.model.startsWith('<'))
        model = message.model.slice(0, 120)
      if (model !== undefined) progress.model = model
      const id = message?.id
      const usage = object(message?.usage)
      if (typeof id !== 'string' || id === '' || usage === undefined) return
      const key = traceIdFor(id)
      if (seen.has(key)) return
      let counted = false
      for (const [field, counter] of counters) {
        const value = wholeNumber(usage[field])
        if (value === undefined || value < 0) continue
        const total = (progress[counter] ?? 0) + value
        if (!Number.isSafeInteger(total)) throw new Error('transcript token total overflow')
        progress[counter] = total
        counted = true
      }
      if (counted) seen.add(key)
    }

    const checkpoint = () => {
      if (progress === undefined) return
      if (seen.size > MAX_CHECKPOINT_MESSAGES) progress = undefined
      else progress.seen = [...seen]
    }
    if (size > progress.offset) {
      const start = progress.offset
      const signal = AbortSignal.timeout(remaining)
      const stream = createReadStream(file, { fd, start, end: size - 1, signal })
      fd = undefined
      let tail = Buffer.alloc(0)
      try {
        for await (const raw of stream) {
          const chunk = raw as Buffer
          const bytes = tail.length === 0 ? chunk : Buffer.concat([tail, chunk])
          let next = 0
          while (next < bytes.length) {
            if (performance.now() >= deadline) {
              checkpoint()
              return unknown('transcript_time_limit')
            }
            const newline = bytes.indexOf(10, next)
            const end = newline === -1 ? bytes.length : newline
            if (end - next > MAX_LINE_BYTES) return { usage: { unknownReason: 'transcript_line_limit' } }
            if (newline === -1) break
            consume(transcriptEntry(bytes.subarray(next, end)))
            progress.offset += newline - next + 1
            next = newline + 1
          }
          tail = Buffer.from(bytes.subarray(next))
        }
        if (progress.offset + tail.length !== size) return { usage: { unknownReason: 'transcript_changed' } }
        // Consume a final complete JSON entry even if it has no trailing newline.
        const entry = transcriptEntry(tail)
        if (entry !== undefined) {
          consume(entry)
          progress.offset += tail.length
        }
      } catch (error) {
        checkpoint()
        throw error
      }
    }
    const { outputTokens, cacheReadInputTokens } = progress
    const inputTokens = inputWithCache(progress)
    const nextOffset = progress.offset
    checkpoint()
    const usage: UsageRecorded =
      seen.size === 0
        ? { unknownReason: 'no_assistant_usage' }
        : { inputTokens, outputTokens, cacheReadInputTokens, costUnknownReason: 'not_reported' }
    return {
      usage,
      ...(progress === undefined ? {} : { progress }),
      offset: nextOffset,
      ...(model === undefined ? {} : { model })
    }
  } catch (error) {
    return unknown(
      (error as NodeJS.ErrnoException).code === 'ABORT_ERR' ? 'transcript_time_limit' : 'unreadable_transcript'
    )
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
