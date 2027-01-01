import { expect, test } from 'bun:test'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ATTRIBUTE_NAMES as A, createFolderSource, createReader, EVENT_NAMES as E, redact } from '../src/index.js'
import { copyFolder } from '../src/local-copy/file-exporters.js'
import { harness, NO_SETTINGS_ROOT } from './helpers.js'

test('outside events carry targets, results and error classes and omit input content', () => {
  const { handle, logs, errors } = harness({ home: '/private-home' })
  const detail = {
    action: 'write',
    target: '/private-home/work',
    errorType: 'timeout',
    arguments: ['private argument'],
    body: 'private comment'
  }
  handle.forge.validated(detail)
  handle.forge.refused({ ...detail, why: 'too_long' })
  handle.forge.written(detail)
  handle.action.verified({ ...detail, result: 'failure' })
  handle.command.completed({ ...detail, result: 'error' })
  expect(errors).toEqual([])
  const records = logs.getFinishedLogRecords()
  expect(records.map((r) => r.eventName)).toEqual([
    E.forgeValidated,
    E.forgeRefused,
    E.forgeWritten,
    E.actionVerified,
    E.commandCompleted
  ])
  for (const event of records) {
    expect(event.attributes).toMatchObject({ [A.action]: 'write', [A.target]: '~/work' })
    expect(JSON.stringify(event.attributes)).not.toContain('private')
  }
  expect(records[1]?.attributes[A.reason]).toBe('too_long')
  expect(records[3]?.attributes).toMatchObject({ [A.result]: 'failure', 'error.type': 'timeout' })
  expect(records[4]?.attributes).toMatchObject({ [A.result]: 'error', 'error.type': 'timeout' })
})

const long = (word: string): string => `${word} `.repeat(400).trim()

function proposal(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: '20261229T101500000Z-0a1b2c3d',
    finding: { kind: 'pause', key: 'pause:usage-limit', title: 'Runs pause' },
    established: true,
    cause: long('cause'),
    against: [long('against')],
    decisions: [{ decision: 'dismissed', name: 'Ada', reason: 'earlier', date: '2026-12-01' }],
    ...overrides
  }
}

const contentOf = (record: { attributes: Record<string, unknown> } | undefined) =>
  JSON.parse(String(record?.attributes[A.proposalContent])) as Record<string, unknown>

test('a judgement holds the finding, what was judged, the value, the links, the name and the whole reason', () => {
  const { handle, logs, errors } = harness()
  const judged = { kind: 'pause', key: 'pause:usage-limit', name: 'Ada', reason: long('reason') }
  const first = handle.finding.judged({ ...judged, judged: 'state', value: 'fixed', issue: 41, proposalId: 'p-1' })
  const second = handle.finding.judged({ ...judged, judged: 'valid', value: 'no' })
  expect(errors).toEqual([])
  const records = logs.getFinishedLogRecords()
  expect(records.map((r) => r.eventName)).toEqual([E.findingJudged, E.findingJudged])
  expect(records.map((r) => r.attributes[A.eventId])).toEqual([first, second])
  expect(first).not.toBe(second)
  expect(records[0]?.attributes).toMatchObject({
    [A.findingKind]: 'pause',
    [A.findingKey]: 'pause:usage-limit',
    [A.findingAspect]: 'state',
    [A.findingValue]: 'fixed',
    [A.findingIssue]: 41,
    [A.proposalId]: 'p-1',
    [A.actor]: 'Ada',
    [A.reason]: judged.reason
  })
  for (const absent of [A.findingIssue, A.proposalId]) expect(absent in (records[1]?.attributes ?? {})).toBe(false)
})

test('a proposal longer than 500 characters in one text is read back whole from the local copy, without its decisions', async () => {
  const { handle, errors } = harness()
  const stored = proposal()
  const eventId = handle.proposal.stored({ proposal: stored })
  await handle.flush()
  expect(errors).toEqual([])
  const folder = copyFolder({
    repository: 'acme/widgets',
    repoRoot: NO_SETTINGS_ROOT,
    settings: handle.settings as NonNullable<typeof handle.settings>
  })
  const { records } = await createReader(createFolderSource({ folder, runId: 'run-1' })).readAll()
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ name: E.proposalStored, eventId })
  const { decisions: _decisions, ...whole } = stored
  expect(contentOf(records[0])).toEqual(whole)
  expect(records[0]?.attributes[A.proposalId]).toBe(stored.id)
})

test('a decision holds the proposal, the decision, the name, the whole reason and the date', () => {
  const { handle, logs, errors } = harness()
  const reason = long('because')
  const eventId = handle.proposal.decided({
    proposalId: 'p-1',
    decision: 'accepted',
    name: 'Ada',
    reason,
    date: '2026-12-29'
  })
  expect(errors).toEqual([])
  const [record] = logs.getFinishedLogRecords()
  expect(record?.eventName).toBe(E.proposalDecided)
  expect(record?.attributes).toMatchObject({
    [A.eventId]: eventId,
    [A.proposalId]: 'p-1',
    [A.proposalDecision]: 'accepted',
    [A.actor]: 'Ada',
    [A.reason]: reason,
    [A.proposalDate]: '2026-12-29'
  })
})

test('a proposal is redacted text by text, and redacting the record again leaves its JSON whole', () => {
  const { handle, logs, errors } = harness({ home: '/private-home' })
  // Assembled at run time so no credential-shaped literal sits in the file.
  const token = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('')
  const key = (end: string) => ['-----', end, ' PRIVATE KEY-----'].join('')
  handle.proposal.stored({
    proposal: proposal({
      cause: `${token} in /private-home/work`,
      // Each pair is harmless apart and reads as a secret once the texts stand side by side in one JSON text.
      against: ['the header is Bearer ', 'next', key('BEGIN'), key('END'), 'https://example.com', 'me@example.com']
    })
  })
  expect(errors).toEqual([])
  const [record] = logs.getFinishedLogRecords()
  const again = redact(record?.attributes, '')
  expect(contentOf({ attributes: again as Record<string, unknown> })).toMatchObject({
    cause: '<redacted> in ~/work',
    against: ['the header is Bearer ', 'next', key('BEGIN'), key('END'), 'https://example.com', 'me@example.com']
  })
})

test('a record that would pass the server limit, or lacks a part, is reported, not written, and gives no event id', () => {
  const { handle, logs, errors } = harness()
  expect(handle.proposal.stored({ proposal: proposal({ cause: 'x'.repeat(1024 * 1024) }) })).toBeUndefined()
  expect(String(errors[0])).toContain('over the limit')
  const judged = { kind: 'pause', key: 'k', judged: 'valid' as const, value: 'yes', name: 'Ada' }
  expect(handle.finding.judged(judged as Parameters<typeof handle.finding.judged>[0])).toBeUndefined()
  expect(String(errors[1])).toContain('reason')
  expect(errors).toHaveLength(2)
  expect(logs.getFinishedLogRecords()).toEqual([])
})

test('a record the local copy refused gives no event id, and a handle with recording off gives none', () => {
  const { handle, errors } = harness()
  const folder = copyFolder({
    repository: 'acme/widgets',
    repoRoot: NO_SETTINGS_ROOT,
    settings: handle.settings as NonNullable<typeof handle.settings>
  })
  // A file where the folder belongs: nothing can be written to it.
  rmSync(dirname(folder), { recursive: true, force: true })
  writeFileSync(dirname(folder), '')
  expect(existsSync(join(folder))).toBe(false)
  const decided = { proposalId: 'p-1', decision: 'accepted', name: 'Ada', reason: 'sound', date: '2026-12-29' }
  expect(handle.proposal.decided(decided)).toBeUndefined()
  expect(errors).toHaveLength(1)
  expect(harness({ destination: false }).handle.proposal.decided(decided)).toBeUndefined()
})

const advice = { issue: 12, round: 2, key: 'pause:usage-limit', adviceId: 'a-1' }

test('an unknown agent, model, duration or token count of an advice is absent, never zero', () => {
  const { handle, logs, errors } = harness()
  handle.advice.answered({ ...advice, outcome: 'no_answer' })
  handle.advice.checked({
    ...advice,
    agent: '',
    model: undefined,
    durationMs: Number.NaN,
    inputTokens: null as unknown as number
  })
  expect(errors).toEqual([])
  for (const record of logs.getFinishedLogRecords()) {
    for (const key of [
      A.codingAgent,
      A.requestModel,
      A.adviceDurationMs,
      A.adviceInputTokens,
      A.adviceOutputTokens,
      A.adviceCacheReadInputTokens,
      A.usageInputTokens
    ]) {
      expect(key in record.attributes).toBe(false)
    }
  }
  expect(logs.getFinishedLogRecords()).toHaveLength(2)
})

test('the words of a question, an answer or a person are not in any record of an advice', () => {
  const { handle, logs, errors } = harness()
  const words = { question: 'secret question', answer: 'secret answer', check: 'secret check', why: 'secret reason' }
  handle.advice.asked({ ...advice, ...words })
  handle.advice.notAsked({ ...advice, ...words })
  handle.advice.answered({ ...advice, ...words })
  handle.advice.checked({ ...advice, ...words })
  handle.advice.decided({ ...advice, ...words, decision: 'accepted', by: 'Ada' })
  expect(errors).toEqual([])
  const records = logs.getFinishedLogRecords()
  expect(records).toHaveLength(5)
  for (const record of records) expect(JSON.stringify(record.attributes)).not.toContain('secret')
})

test('an unknown outcome, decision or reason code and a missing task write nothing and are reported once', () => {
  const calls: ((log: ReturnType<typeof harness>['handle']) => void)[] = [
    (h) => h.advice.answered({ ...advice, outcome: 'holds' as 'ruling' }),
    (h) => h.advice.checked({ ...advice, outcome: 'ruling' as 'holds' }),
    (h) => h.advice.decided({ ...advice, decision: 'ignored' as 'posted', by: 'Ada' }),
    (h) => h.advice.answered({ ...advice, reason: 'Because I said so' }),
    (h) => h.advice.checked({ ...advice, reason: 'too-long' }),
    (h) => h.advice.notAsked({ ...advice, reason: 'switched off' }),
    (h) => h.advice.asked({ ...advice, issue: undefined as unknown as number }),
    (h) => h.advice.notAsked({ ...advice, issue: 0 }),
    (h) => h.advice.decided({ ...advice, issue: '12' as unknown as number, decision: 'posted', by: 'Ada' })
  ]
  for (const call of calls) {
    const { handle, logs, errors } = harness()
    call(handle)
    expect(errors).toHaveLength(1)
    expect(logs.getFinishedLogRecords()).toEqual([])
  }
})

test('a ruling kind is kept only for a decision that posted a ruling', () => {
  const { handle, logs } = harness()
  const decided = { ...advice, by: 'Ada', rulingKind: 'answer' as const }
  handle.advice.decided({ ...decided, decision: 'other_ruling' })
  handle.advice.decided({ ...decided, decision: 'dismissed' })
  const [posted, dismissed] = logs.getFinishedLogRecords()
  expect(posted?.attributes[A.rulingKind]).toBe('answer')
  expect(A.rulingKind in (dismissed?.attributes ?? {})).toBe(false)
})
