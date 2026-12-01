import { describe, expect, it } from 'vitest'
import { addCodexWritableDirs } from '../../loops/dev-review/dispatch/dispatch'
import { resolveBunInstallCacheDir } from '@harness/kernel/isolation/confinement'

describe("addCodexWritableDirs threads the resolved bun install cache into Codex's own writable roots (round 4 Principal ruling)", () => {
  it('names the bun cache dir via --add-dir on a fresh exec', () => {
    const cacheDir = resolveBunInstallCacheDir()
    const args = addCodexWritableDirs(['exec'], [cacheDir], false)
    expect(args).toEqual(['exec', '--add-dir', cacheDir])
  })

  it('names the bun cache dir via the writable_roots --config override on a resumed exec', () => {
    const cacheDir = resolveBunInstallCacheDir()
    const args = addCodexWritableDirs(['exec', 'resume', 'abc'], [cacheDir], true)
    expect(args).toEqual([
      'exec',
      'resume',
      'abc',
      '--config',
      `sandbox_workspace_write.writable_roots=${JSON.stringify([cacheDir])}`
    ])
  })
})
