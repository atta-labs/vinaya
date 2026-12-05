import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveGateStep } from '@harness/workflow/checks/registry.js'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { checkTaskDispatchReadiness } from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-dispatch.js'

const PKG = join(import.meta.dir, '..', '..', '..', '..', '..', '..', '..', 'apps', 'cli')
let buildRoot: string
let distIndex: string

beforeAll(() => {
  buildRoot = mkdtempSync(join(tmpdir(), 'vinaya-readiness-build-'))
  distIndex = pathToFileURL(join(buildRoot, 'dist', 'index.js')).href
  const built = spawnSyncBudgeted(
    'bun',
    ['scripts/build.ts', '--out', buildRoot],
    { cwd: PKG, encoding: 'utf8', env: stripVinayaEnv() },
    90_000
  )
  if (built.status !== 0) throw new Error(`build failed: ${built.stderr}`)
}, 120_000)

afterAll(() => {
  if (buildRoot) rmSync(buildRoot, { recursive: true, force: true })
})

describe('readiness gate outside this repository', () => {
  it('runs the gate itself from a foreign directory against the built distribution and reaches a verdict', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-adopter-'))
    const prev = process.cwd()
    try {
      process.chdir(cwd)
      const result = checkTaskDispatchReadiness(
        'task/issue-1',
        undefined,
        () => ({ control: 'local-gate', active: true, detail: '', remedy: '' }),
        (step) => resolveGateStep(step, buildRoot, distIndex)
      )
      expect(typeof result.ready).toBe('boolean')
      expect(result.output).toContain(
        `$ bun ${join(buildRoot, 'dist', 'checks', 'bin', 'check-dispatch-readiness.js')} --issue 1`
      )
      expect(result.output).toContain(
        `$ bun ${join(buildRoot, 'dist', 'checks', 'bin', 'verify-dispatch.js')} --issue 1 --existing-work`
      )
      expect(result.output).not.toContain('Module not found')
      expect(result.output).not.toContain('Cannot find module')
      expect(result.output).not.toContain('package is incomplete')
    } finally {
      process.chdir(prev)
      rmSync(cwd, { recursive: true, force: true })
    }
  }, 120_000)

  it('starts verify-docs and verify-coherence from the built gate, not from the caller directory, when run outside this repository', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-adopter-counts-'))
    try {
      const gate = pathToFileURL(join(buildRoot, 'dist', 'checks', 'bin', 'verify-dispatch.js')).href
      const ran = spawnSyncBudgeted(
        'bun',
        [
          '-e',
          `const m = await import(${JSON.stringify(gate)}); console.log(JSON.stringify(m.currentFindingCounts()))`
        ],
        { cwd, encoding: 'utf8', env: stripVinayaEnv() },
        60_000
      )
      expect(ran.status).toBe(0)
      const counts = JSON.parse(String(ran.stdout).trim().split('\n').pop() ?? '[]') as { diagnostic?: string }[]
      expect(counts.length).toBe(2)
      for (const count of counts) {
        expect(count.diagnostic ?? '').not.toContain('Module not found')
        expect(count.diagnostic ?? '').not.toContain('Cannot find module')
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }, 120_000)

  it('is not ready, naming the missing step and the incomplete package, when a step cannot be found', () => {
    const result = checkTaskDispatchReadiness(
      'task/issue-1',
      () => 'ok',
      () => ({ control: 'local-gate', active: true, detail: '', remedy: '' }),
      (step) => (step === 'verify-dispatch' ? null : '/resolved/check-dispatch-readiness.js')
    )
    expect(result.ready).toBe(false)
    expect(result.output).toContain("gate step 'verify-dispatch' is missing")
    expect(result.output).toContain('installed @attalabs/vinaya package is incomplete')
    expect(result.output).not.toContain('Module not found')
  })

  it('passes the resolved step paths to the gate, never a cwd-relative source path', () => {
    const seen: string[] = []
    const result = checkTaskDispatchReadiness(
      'task/issue-1',
      (script) => {
        seen.push(script)
        return 'ok'
      },
      () => ({ control: 'local-gate', active: true, detail: '', remedy: '' })
    )
    expect(result.ready).toBe(true)
    expect(seen.length).toBe(2)
    for (const script of seen) {
      expect(existsSync(script)).toBe(true)
      expect(script.startsWith('/')).toBe(true)
    }
  })

  it('reports no path for a step missing from an incomplete package', () => {
    const empty = mkdtempSync(join(tmpdir(), 'vinaya-incomplete-'))
    try {
      expect(resolveGateStep('verify-dispatch', empty, pathToFileURL(join(empty, 'dist', 'index.js')).href)).toBeNull()
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})
