import { describe, expect, test } from 'bun:test'
import { type FindingStatus, findingCause, findingStatus, statusWords } from './status'

const ALL: FindingStatus[] = ['new', 'cause not found', 'proposal waiting', 'accepted', 'dismissed']

describe('the status of a finding', () => {
  test('is new with no proposal', () => {
    expect(findingStatus(undefined)).toBe('new')
  })
  test('says whether a cause was established while nobody decided', () => {
    expect(findingStatus({ established: false, decision: 'open' })).toBe('cause not found')
    expect(findingStatus({ established: true, decision: 'open' })).toBe('proposal waiting')
  })
  test('is the last decision once there is one, established or not', () => {
    for (const established of [true, false]) {
      expect(findingStatus({ established, decision: 'accepted' })).toBe('accepted')
      expect(findingStatus({ established, decision: 'dismissed' })).toBe('dismissed')
    }
  })
})

describe('the cause of a finding', () => {
  const proposal = { established: true, cause: 'the cache is cold', missingEvidence: null }

  test('is the established cause text', () => {
    expect(findingCause(proposal, true)).toEqual({ state: 'found', line: 'the cache is cold' })
    expect(findingCause(proposal, false)).toEqual({ state: 'found', line: 'the cache is cold' })
  })
  test('is not found, with the missing evidence when named', () => {
    const none = { established: false, cause: 'a best reading', missingEvidence: 'the records stop early' }
    expect(findingCause(none, true)).toEqual({
      state: 'not found',
      line: 'Cause not found. Missing evidence: the records stop early'
    })
    expect(findingCause({ ...none, missingEvidence: null }, true).line).toBe('Cause not found')
  })
  test('is never looked with no proposal when all were read', () => {
    expect(findingCause(undefined, true)).toEqual({ state: 'never looked', line: 'Never looked' })
  })
  test('is unknown with no proposal when they could not all be read', () => {
    expect(findingCause(undefined, false).state).toBe('unknown')
  })
})

describe('the words shown for a status', () => {
  test('are the status itself with no Log server read', () => {
    for (const status of ALL) expect(statusWords(status, false)).toBe(status)
  })
  test('say not investigated on this machine for new when a Log server was read, and change no other', () => {
    expect(statusWords('new', true)).toBe('not investigated on this machine')
    for (const status of ALL.slice(1)) expect(statusWords(status, true)).toBe(status)
  })
  test('are unknown when the proposals could not be read', () => {
    expect(statusWords(null, false)).toBe('unknown')
    expect(statusWords(null, true)).toBe('unknown')
  })
})
