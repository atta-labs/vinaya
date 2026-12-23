import { LOG_RULING_KINDS } from '@attalabs/vinaya-log-sdk/contract'
import { expect, test } from 'bun:test'
import { RULING_KINDS } from '../tools/task-contract/ruling-ordinal'

test('the Log ruling-kind list equals the marker kinds followed by other and unknown', () => {
  expect([...LOG_RULING_KINDS]).toEqual([...RULING_KINDS, 'other', 'unknown'])
})
