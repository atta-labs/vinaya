import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPath } from '@harness/kernel/run-paths'
import { type BatchIdentity, batchRecordPath, readBatchRecord, recordBatch } from './batch-record'

const identity: BatchIdentity = {
  tranche: 'published-plan',
  agent: 'claude',
  model: 'test-model',
  effort: 'high',
  capacity: 2
}
const tasks = [{ id: '1', issue: 101, dependsOn: [], conflictsWith: [] }]
let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

test('stores the batch once inside its run-path scope and preserves the original bytes on repeat', () => {
  const path = runPath(runtimeDir, { batch: identity.tranche }, { area: 'task', file: 'batch.json' })
  expect(batchRecordPath(runtimeDir, identity.tranche)).toBe(path)
  expect(readBatchRecord(runtimeDir, identity.tranche)).toBeNull()

  const original = recordBatch(runtimeDir, identity, tasks)
  const bytes = readFileSync(path, 'utf8')
  expect(recordBatch(runtimeDir, identity, [])).toEqual(original)
  expect(readBatchRecord(runtimeDir, identity.tranche)).toEqual(original)
  expect(readFileSync(path, 'utf8')).toBe(bytes)
})

test('refuses to replace a live batch when any start option changes', () => {
  const { id } = recordBatch(runtimeDir, identity, tasks)
  const changes = [{ agent: 'codex' }, { model: 'other' }, { effort: 'medium' }, { capacity: 1 }] as const
  for (const change of changes) {
    expect(() => recordBatch(runtimeDir, { ...identity, ...change }, tasks)).toThrow(`live batch ${id}`)
  }
  expect(readBatchRecord(runtimeDir, identity.tranche)?.id).toBe(id)
})

test('rejects a tranche slug that could escape the batch directory', () => {
  expect(() => recordBatch(runtimeDir, { ...identity, tranche: '../elsewhere' }, tasks)).toThrow('safe path segment')
})
