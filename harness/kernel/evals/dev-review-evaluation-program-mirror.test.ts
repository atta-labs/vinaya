import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const mirrorPath = join(import.meta.dir, 'dev-review-evaluation-program.md')
const manifestPath = join(import.meta.dir, 'dev-review-evaluation-program.provenance.json')

type Manifest = {
  authorityFile: string
  sourceTitle: string
  revision: number
  chunks: { commentId: number; bytes: number; sha256: string }[]
  totalBytes: number
  sha256: string
  documents: Record<string, { path: string; revisionPinned: boolean } | null>
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest
const mirror = readFileSync(mirrorPath)
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('developer-review evaluation program mirror', () => {
  it('names the repository file as the authority and keeps the source title and revision', () => {
    expect(manifest.authorityFile).toBe('harness/kernel/evals/dev-review-evaluation-program.md')
    expect(join(import.meta.dir, '..', '..', '..', manifest.authorityFile)).toBe(mirrorPath)
    expect(manifest.sourceTitle).toBe('Tech spec — Developer-review evaluation program')
    expect(manifest.revision).toBe(16)
  })

  it('accounts for every named source document', () => {
    expect(manifest.documents).toEqual({
      'Tech spec — Developer-review on Atta Engine': {
        path: 'harness/processes/vinaya-strict/loops/dev-review/dev-review-engine-state-machine.md',
        revisionPinned: false
      },
      'Tech spec — Developer-review capabilities and contracts': {
        path: 'harness/processes/vinaya-strict/loops/dev-review/dev-review-capabilities-contracts.md',
        revisionPinned: false
      },
      'Tech spec — Agent sandbox': {
        path: 'harness/kernel/isolation/isolation.md',
        revisionPinned: false
      },
      'Any Process, One Harness': null
    })
  })

  it('matches the manifest byte count and complete digest', () => {
    expect(mirror.byteLength).toBe(manifest.totalBytes)
    expect(sha256(mirror)).toBe(manifest.sha256)
  })

  it('accounts for every byte through the ordered source chunks', () => {
    expect(manifest.chunks.map(({ commentId }) => commentId)).toEqual([7489193826, 7489194924])
    expect(manifest.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0)).toBe(manifest.totalBytes)

    let offset = 0
    for (const chunk of manifest.chunks) {
      const bytes = mirror.subarray(offset, offset + chunk.bytes)
      expect(bytes.byteLength).toBe(chunk.bytes)
      expect(sha256(bytes)).toBe(chunk.sha256)
      offset += chunk.bytes
    }
    expect(offset).toBe(mirror.byteLength)
  })
})
