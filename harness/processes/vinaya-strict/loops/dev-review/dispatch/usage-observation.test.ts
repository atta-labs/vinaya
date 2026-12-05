/**
 * O2 — the vendor-level `usage` observation (input/output/cache, honest
 * `unknownReason`) `dispatchRole` now logs alongside its pre-existing
 * `usage` field. Pure unit tests, no spawn: `apps/cli/tests/lib/dispatch.test.ts`
 * and `harness/processes/vinaya-strict/tests/standalone/lib/dev-review-loop/driver-integration.test.ts` already exercise these
 * through a real dispatched attempt end to end.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { classifyRoleAttemptOutcome, parseClaudeUsageUnits, parseCodexModel, parseCodexUsageUnits } from './dispatch.js'

describe('parseCodexModel', () => {
  const threadId = '019a1b2c-3d4e-7f50-8a9b-0c1d2e3f4a5b'
  const stdout = [
    JSON.stringify({ type: 'thread.started', thread_id: threadId }),
    JSON.stringify({ type: 'turn.started' })
  ].join('\n')
  const homes: string[] = []
  afterAll(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true })
  })

  function homeWithRecord(lines: unknown[] | null): string {
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'))
    homes.push(home)
    if (lines !== null) {
      const dir = join(home, 'sessions', '2026', '12', '05')
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, `rollout-2026-12-05T10-00-00-${threadId}.jsonl`),
        `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`
      )
    }
    return home
  }

  it('returns the model Codex recorded in the turn context of the thread session record', () => {
    const home = homeWithRecord([
      { type: 'session_meta', payload: { id: threadId } },
      { type: 'turn_context', payload: { cwd: '/work', model: 'gpt-6.1-terra' } }
    ])
    expect(parseCodexModel(stdout, home)).toBe('gpt-6.1-terra')
  })

  it('returns the last turn context of a resumed thread record', () => {
    const home = homeWithRecord([
      { type: 'turn_context', payload: { model: 'first-model' } },
      { type: 'turn_context', payload: { model: 'resumed-model' } }
    ])
    expect(parseCodexModel(stdout, home)).toBe('resumed-model')
  })

  it('returns null when there is no session record, no thread id, or the record names no model', () => {
    expect(parseCodexModel(stdout, homeWithRecord(null))).toBeNull()
    expect(parseCodexModel('', homeWithRecord([{ type: 'turn_context', payload: { model: 'x-model' } }]))).toBeNull()
    expect(parseCodexModel(stdout, homeWithRecord([{ type: 'turn_context', payload: { cwd: '/work' } }]))).toBeNull()
  })
})

describe('parseClaudeUsageUnits', () => {
  it('sums cache_creation_input_tokens and cache_read_input_tokens into one cache figure', () => {
    const stdout = JSON.stringify({
      usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 30, cache_read_input_tokens: 12 }
    })
    expect(parseClaudeUsageUnits(stdout)).toEqual({
      units: { input: 100, output: 50, cache: 42 },
      unknownReason: null,
      costUsd: null
    })
  })

  it('treats an absent cache field as zero, not unknown — the usage object itself DID parse', () => {
    const stdout = JSON.stringify({ usage: { input_tokens: 5, output_tokens: 2 } })
    expect(parseClaudeUsageUnits(stdout)).toEqual({
      units: { input: 5, output: 2, cache: 0 },
      unknownReason: null,
      costUsd: null
    })
  })

  it('reads total_cost_usd from the same terminal result line as the tokens', () => {
    const stdout = JSON.stringify({
      type: 'result',
      total_cost_usd: 0.0421,
      usage: { input_tokens: 5, output_tokens: 2 }
    })
    expect(parseClaudeUsageUnits(stdout).costUsd).toBe(0.0421)
  })

  it('reads no cost when the terminal result line carries none, never a zero or a figure from another line', () => {
    const stdout = [
      JSON.stringify({ type: 'assistant', total_cost_usd: 9.99 }),
      JSON.stringify({ type: 'result', usage: { input_tokens: 5, output_tokens: 2 } })
    ].join('\n')
    expect(parseClaudeUsageUnits(stdout).costUsd).toBeNull()
  })

  it('reads no cost from a non-numeric total_cost_usd', () => {
    const stdout = JSON.stringify({ total_cost_usd: '0.5', usage: { input_tokens: 5, output_tokens: 2 } })
    expect(parseClaudeUsageUnits(stdout).costUsd).toBeNull()
  })

  it('an unparseable stream reports null units with an explicit reason, never a fabricated zero', () => {
    const result = parseClaudeUsageUnits('not json\nalso not json')
    expect(result.units).toEqual({ input: null, output: null, cache: null })
    expect(result.unknownReason).toMatch(/no.*stream-json line/)
  })

  it('scans from the end, matching parseClaudeUsage’s own precedent', () => {
    const stdout = [
      JSON.stringify({ usage: { input_tokens: 1, output_tokens: 1 } }),
      JSON.stringify({ usage: { input_tokens: 999, output_tokens: 888, cache_read_input_tokens: 7 } })
    ].join('\n')
    expect(parseClaudeUsageUnits(stdout).units).toEqual({ input: 999, output: 888, cache: 7 })
  })
})

describe('parseCodexUsageUnits', () => {
  it('reads input/output from the terminal turn.completed event', () => {
    const stdout = JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 10 } })
    expect(parseCodexUsageUnits(stdout)).toEqual({
      units: { input: 20, output: 10, cache: null },
      unknownReason: null,
      costUsd: null
    })
  })

  it('reads cached_input_tokens when present', () => {
    const stdout = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 20, output_tokens: 10, cached_input_tokens: 4 }
    })
    expect(parseCodexUsageUnits(stdout).units).toEqual({ input: 20, output: 10, cache: 4 })
  })

  it('no turn.completed event at all: null units with an explicit reason', () => {
    const result = parseCodexUsageUnits(JSON.stringify({ type: 'turn.started' }))
    expect(result.units).toEqual({ input: null, output: null, cache: null })
    expect(result.unknownReason).toMatch(/turn\.completed/)
  })
})

describe('classifyRoleAttemptOutcome — the generic launcher’s own honest classification', () => {
  it('refused takes precedence over every other signal', () => {
    expect(classifyRoleAttemptOutcome(true, true, true, 0)).toBe('capability_refused')
  })

  it('timed out, never refused, reads timed_out', () => {
    expect(classifyRoleAttemptOutcome(false, true, true, null)).toBe('timed_out')
  })

  it('a spawn/exit crash reads infrastructure_failed', () => {
    expect(classifyRoleAttemptOutcome(false, false, true, 1)).toBe('infrastructure_failed')
  })

  it('a clean exit 0 reads completed', () => {
    expect(classifyRoleAttemptOutcome(false, false, false, 0)).toBe('completed')
  })

  it('a non-zero exit with no other signal reads incomplete, never completed', () => {
    expect(classifyRoleAttemptOutcome(false, false, false, 1)).toBe('incomplete')
  })

  it('no exit code at all (never reached exit) reads incomplete', () => {
    expect(classifyRoleAttemptOutcome(false, false, false, null)).toBe('incomplete')
  })
})
