import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  FINDING_CATEGORIES,
  LOG_RULING_KINDS,
  PAUSE_CAUSES,
  REFUSAL_REASONS,
  refusalReasonsFor,
  SEND_BACK_CAUSES
} from '../src/contract/vocabulary.js'
import * as contract from '../src/contract-entry.js'

const lists: Record<string, readonly string[]> = {
  PAUSE_CAUSES,
  LOG_RULING_KINDS,
  FINDING_CATEGORIES,
  SEND_BACK_CAUSES,
  ...Object.fromEntries(Object.entries(REFUSAL_REASONS).map(([check, list]) => [`REFUSAL_REASONS.${check}`, list]))
}

test('every list ends in other and unknown and holds no duplicate', () => {
  for (const [name, list] of Object.entries(lists)) {
    expect(list.slice(-2), name).toEqual(['other', 'unknown'])
    expect(new Set(list).size, name).toBe(list.length)
  }
})

test('the causes a round is sent back for are a closed list that tells each one apart', () => {
  expect([...SEND_BACK_CAUSES]).toEqual([
    'review-remark',
    'round-test',
    'local-checks',
    'refused-push',
    'red-ci',
    'conflict',
    'live-check',
    'person-decision',
    'no-result',
    'other',
    'unknown'
  ])
})

test('the lists hold the first version exactly', () => {
  expect(PAUSE_CAUSES).toHaveLength(19)
  expect(PAUSE_CAUSES.slice(-7)).toEqual([
    'forge-unreadable',
    'ci-not-finished',
    'ci-setup-failed',
    'evidence-not-written',
    'run-setup-failed',
    'other',
    'unknown'
  ])
  expect(LOG_RULING_KINDS.slice(0, 11)).toEqual([
    'continue',
    'fresh-run',
    'answer',
    'send-back',
    'rerun',
    'cancel',
    'dismiss-finding',
    'plan-form-fix',
    'widen-surface',
    'change-objectives',
    'waive'
  ])
  expect(FINDING_CATEGORIES).toHaveLength(17)
})

test('the reason lookup returns each check its own list, and other plus unknown for any other check', () => {
  expect(refusalReasonsFor('commit-header')).toEqual([
    'missing',
    'empty',
    'multi-line',
    'format',
    'too-long',
    'other',
    'unknown'
  ])
  expect(refusalReasonsFor('pr-body')).toEqual(refusalReasonsFor('pr-body-gate'))
  expect(refusalReasonsFor('pr-body')).toContain('bare-digits')
  expect(refusalReasonsFor('command-guard')).toEqual([
    'here-document',
    'command-substitution',
    'process-substitution',
    'open-quote',
    'background-work',
    'force-push',
    'hook-bypass',
    'default-branch',
    'inline-program',
    'indirect-command',
    'variable-command',
    'hidden-git-options',
    'output-into-file',
    'denied-command',
    'command-not-allowed',
    'tool-not-allowed',
    'subagent',
    'outside-writable-folders',
    'protected-git-place',
    'other',
    'unknown'
  ])
  expect(refusalReasonsFor('surface-scope')).toEqual(['other', 'unknown'])
  expect(refusalReasonsFor('toString')).toEqual(['other', 'unknown'])
})

test('the contract entry exports the lists through the schema module, and the vocabulary imports nothing', () => {
  expect(contract.PAUSE_CAUSES).toBe(PAUSE_CAUSES)
  expect(contract.refusalReasonsFor).toBe(refusalReasonsFor)
  const source = readFileSync(new URL('../src/contract/vocabulary.ts', import.meta.url), 'utf8')
  expect(source).not.toMatch(/^import /m)
})
