import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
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
const repo = { owner: 'acme-tools', repo: 'widgets' }
const scope = { batch: identity.tranche, repo }
const tasks = [{ id: '1', issue: 101, dependsOn: [], conflictsWith: [] }]
let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

test('stores the batch once inside its run-path scope and preserves the original bytes on repeat', () => {
  const path = runPath(runtimeDir, scope, { area: 'task', file: 'batch.json' })
  expect(batchRecordPath(runtimeDir, scope)).toBe(path)
  expect(readBatchRecord(runtimeDir, scope)).toBeNull()

  const original = recordBatch(runtimeDir, repo, identity, tasks)
  const bytes = readFileSync(path, 'utf8')
  expect(recordBatch(runtimeDir, repo, identity, [])).toEqual(original)
  expect(readBatchRecord(runtimeDir, scope)).toEqual(original)
  expect(readFileSync(path, 'utf8')).toBe(bytes)
})

test('refuses to replace a live batch when any start option changes', () => {
  const { id } = recordBatch(runtimeDir, repo, identity, tasks)
  const changes = [{ agent: 'codex' }, { model: 'other' }, { effort: 'medium' }, { capacity: 1 }] as const
  for (const change of changes) {
    expect(() => recordBatch(runtimeDir, repo, { ...identity, ...change }, tasks)).toThrow(`live batch ${id}`)
  }
  expect(readBatchRecord(runtimeDir, scope)?.id).toBe(id)
})

test('rejects a tranche slug that could escape the batch directory', () => {
  expect(() => recordBatch(runtimeDir, repo, { ...identity, tranche: '../elsewhere' }, tasks)).toThrow(
    'safe path segment'
  )
})

test('isolates repositories whose runtime directories have the same default spelling', () => {
  const other = { owner: 'acme', repo: 'tools-widgets' }
  const first = recordBatch(runtimeDir, repo, identity, tasks)
  const second = recordBatch(runtimeDir, other, identity, [{ id: '1', issue: 202, dependsOn: [], conflictsWith: [] }])
  expect(first.id).not.toBe(second.id)
  expect(readBatchRecord(runtimeDir, { ...scope, repo: other })).toEqual(second)
  expect(readBatchRecord(runtimeDir, scope)).toEqual(first)
})

test('creates and replays a batch below a search-only ancestor', () => {
  const parent = join(runtimeDir, 'search-only')
  const root = join(parent, 'runtime')
  mkdirSync(root, { recursive: true })
  chmodSync(parent, 0o100)
  try {
    const original = recordBatch(root, repo, identity, tasks)
    expect(readBatchRecord(root, scope)).toEqual(original)
    expect(() => recordBatch(root, repo, { ...identity, capacity: 1 }, tasks)).toThrow(`live batch ${original.id}`)
  } finally {
    chmodSync(parent, 0o700)
  }
})
