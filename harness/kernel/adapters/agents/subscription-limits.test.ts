import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type CodexLimitInputs,
  LIMIT_REASONS,
  type LimitResult,
  readClaudeLimitLine,
  readCodexLimits,
  startProgram
} from './subscription-limits'

const NOW = new Date('2030-02-02T02:02:02.000Z')
const inputs = { key: 'example-key', clock: () => NOW }
const RESET = 1900000000
const MARK = 'MARKED-invented-9999'

const fullLine = () => ({
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed',
    rateLimitType: 'seven_day',
    resetsAt: RESET,
    isUsingOverage: false,
    overageStatus: 'rejected',
    overageDisabledReason: 'example_reason',
    unifiedWindows: {
      five_hour: { utilization: 0.12, resetsAt: RESET },
      seven_day: { utilization: 0.34, resetsAt: RESET, status: 'allowed' },
      seven_day_overage_included: { utilization: 0.05, resetsAt: RESET, status: 'allowed' }
    },
    fastWeeklyPace: { utilization: 0.2, resetsAt: RESET },
    usageScopes: {
      others: { 'example-scope-id': { utilization: 0.1, resets_at: RESET, at_limit: false } }
    }
  } as Record<string, unknown>,
  session_id: 'example-session',
  uuid: 'example-line',
  written_at: '2030-01-01T00:00:00.000Z' as string | undefined
})

const read = (line: unknown, over: Partial<typeof inputs> = {}) =>
  readClaudeLimitLine(typeof line === 'string' ? line : JSON.stringify(line), { ...inputs, ...over })

function readingOf(result: LimitResult) {
  if (!result.ok) throw new Error(result.reason)
  return result.reading
}

const window = (name: string, usedPercent: number, status: string | null) => ({
  name,
  usedPercent,
  resetsAt: RESET,
  status,
  fields: []
})

describe('the reading of a Claude Code limit line', () => {
  it('gives every window, each part of the week and the time the line gave', () => {
    const reading = readingOf(read(fullLine()))
    expect(reading.windows).toEqual([
      window('five_hour', 12, null),
      window('seven_day', 34, 'allowed'),
      window('seven_day_overage_included', 5, 'allowed'),
      window('fastWeeklyPace', 20, null)
    ])
    expect(reading.scopes).toEqual([
      {
        label: expect.stringMatching(/^[0-9a-f]{16}$/),
        group: 'others',
        usedPercent: 10,
        resetsAt: RESET,
        atLimit: false,
        fields: []
      }
    ])
    expect(reading).toMatchObject({
      agent: 'claude-code',
      takenAt: '2030-01-01T00:00:00.000Z',
      takenAtFrom: 'line',
      subscription: null
    })
    expect(reading.fields).toEqual([
      { name: 'isUsingOverage', type: 'boolean', value: false },
      { name: 'overageStatus', type: 'string' },
      { name: 'overageDisabledReason', type: 'string' }
    ])
  })

  it('reads a line with one window only, its numbers beside the type, and marks its own time', () => {
    const line = {
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed_warning',
        rateLimitType: 'seven_day',
        utilization: 0.76,
        surpassedThreshold: 0.75,
        resetsAt: RESET
      }
    }
    const reading = readingOf(read(line))
    expect(reading.windows).toEqual([
      {
        ...window('seven_day', 76, 'allowed_warning'),
        fields: [{ name: 'surpassedThreshold', type: 'number', value: 0.75 }]
      }
    ])
    expect(reading).toMatchObject({ takenAt: NOW.toISOString(), takenAtFrom: 'vinaya', scopes: [] })
  })

  it('reads the second shape of the parts of the week', () => {
    const line = fullLine()
    line.rate_limit_info.usageScopes = {
      claimed: { usage_scope: 'example-scope-id', utilization: 0.1, resets_at: RESET, at_limit: true },
      others: {}
    }
    const [scope] = readingOf(read(line)).scopes
    expect(scope).toMatchObject({ group: 'claimed', usedPercent: 10, resetsAt: RESET, atLimit: true })
    expect(scope?.label).toBe(readingOf(read(fullLine())).scopes[0]?.label as string)
  })

  it('gives no identifier, and the same label for the same identifier under the same key', () => {
    const line = fullLine()
    const info = line.rate_limit_info
    info.usageScopes = {
      claimed: { usage_scope: MARK, utilization: 0.1, [MARK]: 1 },
      others: { [`${MARK}-other`]: { utilization: 0.2, scopeId: 9999 } }
    }
    info.accountId = MARK
    info.creditBalance = 9999
    line.session_id = MARK
    line.uuid = MARK
    ;(line as Record<string, unknown>)[MARK] = { balance: MARK }
    ;(info.unifiedWindows as Record<string, unknown>)[MARK] = { utilization: 0.5, note: MARK }

    const reading = readingOf(read(line))
    expect(JSON.stringify(reading)).not.toContain(MARK)
    expect(JSON.stringify(reading)).not.toContain('9999')
    expect(reading.fields).toContainEqual({ name: 'accountId', type: 'string' })
    expect(reading.fields).toContainEqual({ name: 'creditBalance', type: 'number' })
    expect(readingOf(read(line)).scopes[0]?.label).toBe(reading.scopes[0]?.label as string)
    expect(readingOf(read(line, { key: 'another-key' })).scopes[0]?.label).not.toBe(reading.scopes[0]?.label)
  })

  it('keeps of an unknown field its name and type, and the value only of a number or a boolean', () => {
    const line = fullLine()
    Object.assign(line, { note: 'text', count: 3, on: true, list: [1], nested: { a: 1 }, gone: null })
    expect(readingOf(read(line)).fields.slice(0, 6)).toEqual([
      { name: 'note', type: 'string' },
      { name: 'count', type: 'number', value: 3 },
      { name: 'on', type: 'boolean', value: true },
      { name: 'list', type: 'array' },
      { name: 'nested', type: 'object' },
      { name: 'gone', type: 'null' }
    ])
  })

  it('gives no reading and a reason from the list for a missing, changed or broken line', () => {
    const changed = (change: (info: Record<string, unknown>) => void) => {
      const line = fullLine()
      change(line.rate_limit_info)
      return read(line)
    }
    const weekly = (utilization: unknown) =>
      changed((info) => {
        info.unifiedWindows = { seven_day: { utilization, resetsAt: RESET } }
      })
    const cases: Array<[LimitResult, string]> = [
      [read(''), LIMIT_REASONS.claudeNotJson],
      [readClaudeLimitLine(undefined, inputs), LIMIT_REASONS.claudeNotJson],
      [read(`{"broken ${MARK}`), LIMIT_REASONS.claudeNotJson],
      [read({ type: MARK }), LIMIT_REASONS.claudeNotLimitLine],
      [read({ type: 'rate_limit_event' }), LIMIT_REASONS.claudeUnknownShape],
      [
        read({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day' } }),
        LIMIT_REASONS.claudeNoPercentage
      ],
      [weekly(undefined), LIMIT_REASONS.claudeNoPercentage],
      [weekly(MARK), LIMIT_REASONS.claudeNoPercentage],
      [weekly(34), LIMIT_REASONS.claudeNoPercentage],
      [changed((info) => Object.assign(info, { unifiedWindows: MARK })), LIMIT_REASONS.claudeUnknownShape],
      [changed((info) => Object.assign(info, { usageScopes: { claimed: {} } })), LIMIT_REASONS.claudeUnknownShape],
      [read({ ...fullLine(), written_at: MARK }), LIMIT_REASONS.claudeUnknownShape]
    ]
    for (const [result, reason] of cases) expect(result).toEqual({ ok: false, reason } as LimitResult)
  })
})

const folder = mkdtempSync(join(tmpdir(), 'limits-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const answer = () => ({
  ordinaryUsageAllowed: true,
  rateLimits: {
    limitId: 'example-limit',
    limitName: null,
    primary: { usedPercent: 6, windowDurationMins: 300, resetsAt: RESET },
    secondary: { usedPercent: 78, windowDurationMins: 10080, resetsAt: RESET },
    credits: { hasCredits: false, unlimited: false, balance: '0' },
    planType: 'example',
    rateLimitReachedType: null
  } as Record<string, unknown>,
  rateLimitsByLimitId: { 'example-limit': {} } as Record<string, unknown>,
  rateLimitResetCredits: { availableCount: 0, credits: [] as unknown[] },
  accountId: 'example-account'
})

/**
 * A stand-in for `codex app-server`: it records each line it is sent, answers
 * the limits only after it got `initialize`, and writes another line before
 * each answer. With `second` null it never answers the second question.
 */
let standIns = 0
function standIn(second: Record<string, unknown> | null, over: Partial<CodexLimitInputs> = {}) {
  standIns += 1
  const script = join(folder, `codex-${standIns}.js`)
  const record = join(folder, `sent-${standIns}.jsonl`)
  writeFileSync(
    script,
    `const { appendFileSync, writeFileSync } = require('node:fs')
writeFileSync(${JSON.stringify(`${record}.pid`)}, String(process.pid))
const write = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
process.stderr.write(${JSON.stringify(`${MARK}\n`)})
let initialized = false
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  appendFileSync(${JSON.stringify(record)}, line + '\\n')
  const message = JSON.parse(line)
  const second = ${JSON.stringify(second)}
  if (message.id === 1) {
    initialized = true
    process.stdout.write('a diagnostic that is no JSON\\n')
    write({ id: 1, result: {} })
  }
  if (message.id === 2 && initialized && second !== null) {
    write({ method: 'account/updated', params: {} })
    write({ id: 2, ...second })
  }
})
setInterval(() => {}, 1000)
`
  )
  const result = readCodexLimits({
    ...inputs,
    env: { PATH: process.env.PATH, OPENAI_API_KEY: MARK },
    home: folder,
    start: (env) => {
      expect(env.OPENAI_API_KEY).toBeUndefined()
      expect(env.CODEX_HOME).toBe(join(folder, '.codex'))
      return startProgram(process.execPath, [script], env)
    },
    ...over
  })
  const sent = () =>
    readFileSync(record, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
  /** Whether the program is gone; left alone it would stay for good. */
  const ended = async () => {
    const pid = Number(readFileSync(`${record}.pid`, 'utf8'))
    for (let wait = 0; wait < 200; wait++) {
      try {
        process.kill(pid, 0)
      } catch {
        return true
      }
      await Bun.sleep(10)
    }
    return false
  }
  return { result, sent, ended }
}

describe('the question to Codex', () => {
  it('sends the three messages in their order and gives the windows by their length', async () => {
    const codex = standIn({ result: answer() })
    const reading = readingOf(await codex.result)
    expect(codex.sent()).toStrictEqual([
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'vinaya', version: '1' } } },
      { method: 'initialized' },
      { id: 2, method: 'account/rateLimits/read' }
    ])
    expect(await codex.ended()).toBe(true)
    expect(reading.windows).toEqual([window('five_hour', 6, null), window('seven_day', 78, null)])
    expect(reading).toMatchObject({ agent: 'codex', takenAt: NOW.toISOString(), takenAtFrom: 'vinaya', scopes: [] })
    expect(reading.subscription).toMatch(/^[0-9a-f]{16}$/)
  })

  it('ends a program that never answers within the time limit', async () => {
    const codex = standIn(null, { timeoutMs: 1500 })
    const started = Date.now()
    expect(await codex.result).toEqual({ ok: false, reason: LIMIT_REASONS.codexTimedOut })
    expect(Date.now() - started).toBeLessThan(5000)
    expect(await codex.ended()).toBe(true)
  })

  it('gives no identifier and no balance, and labels the subscription by the key', async () => {
    const marked = answer()
    marked.accountId = MARK
    marked.rateLimits.limitId = MARK
    marked.rateLimits.credits = { balance: MARK }
    marked.rateLimits.balance = 9999
    marked.rateLimitsByLimitId = { [MARK]: { limitId: MARK } }
    marked.rateLimitResetCredits.credits = [{ id: MARK }]
    const reading = readingOf(await standIn({ result: marked }).result)
    expect(JSON.stringify(reading)).not.toContain(MARK)
    expect(JSON.stringify(reading)).not.toContain('9999')
    const again = readingOf(await standIn({ result: marked }).result)
    const other = readingOf(await standIn({ result: marked }, { key: 'another-key' }).result)
    expect(again.subscription).toBe(reading.subscription)
    expect(other.subscription).not.toBe(reading.subscription)
  })

  it('gives no reading and a reason from the list for an error or a changed answer', async () => {
    const without = answer()
    without.rateLimits = { primary: { windowDurationMins: 300, resetsAt: RESET } }
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ error: { code: 1, message: MARK, data: { accountId: MARK } } }, LIMIT_REASONS.codexError],
      [{ result: without }, LIMIT_REASONS.codexNoPercentage],
      [{ result: { accountId: MARK } }, LIMIT_REASONS.codexUnknownShape]
    ]
    for (const [second, reason] of cases)
      expect(await standIn(second).result).toEqual({ ok: false, reason } as LimitResult)
  })

  it('says when the Codex program is missing or ends without an answer', async () => {
    const missing = await readCodexLimits({
      ...inputs,
      start: (env) => startProgram(join(folder, 'no-such-codex'), ['app-server'], env)
    })
    expect(missing).toEqual({ ok: false, reason: LIMIT_REASONS.codexNotStarted })
    const ended = await readCodexLimits({
      ...inputs,
      start: (env) => startProgram(process.execPath, ['-e', `console.error('${MARK}')`], env)
    })
    expect(ended).toEqual({ ok: false, reason: LIMIT_REASONS.codexEnded })
  })
})
