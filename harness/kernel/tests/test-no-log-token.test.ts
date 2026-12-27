import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Glob } from 'bun'

const ROOT = resolve(import.meta.dir, '../../..')

/** The folders a test run starts in: the root, the two halves of the tooling and every workspace with a test. */
function testFolders(): string[] {
  const found = new Set(['.', 'harness', 'harness/kernel', 'scripts'])
  for (const file of new Glob('{apps,packages}/*/{src,scripts,test}/**/*.test.{ts,tsx}').scanSync(ROOT)) {
    found.add(file.split('/').slice(0, 2).join('/'))
  }
  // the log server's tests run under another runner, inside the server's own sandbox
  found.delete('apps/log-server')
  return [...found].sort()
}

describe('a test run carries no Log server credential', () => {
  it('has a test setup in every folder a run starts in', () => {
    const without = testFolders().filter((folder) => {
      const file = join(ROOT, folder, 'bunfig.toml')
      return (
        !existsSync(file) ||
        !/^preload = ".*(test-no-log-token|test-preload|test-env-preload)\.ts"$/m.test(readFileSync(file, 'utf8'))
      )
    })
    expect(without).toEqual([])
  })

  it('removes both credentials before any test', () => {
    expect([process.env.VINAYA_LOG_TOKEN, process.env.VINAYA_LOG_READ_TOKEN]).toEqual([undefined, undefined])
  })
})
