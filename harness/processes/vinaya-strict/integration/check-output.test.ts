import { afterAll, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const RUNNER = join(import.meta.dir, '../checks/check.ts')
const root = mkdtempSync(join(tmpdir(), 'check-output-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('the human-readable output of a check run', () => {
  it('lets no line of a finding read as a workflow command', () => {
    const message = '##[group]first\n::add-mask::second\r  ::error::third\r\nfourth ##[endgroup]'
    const finding = { schema: 1, check: 'acme/names', severity: 'error', message, agent_recovery_prompt: 'fix' }
    writeFileSync(join(root, 'finding.json'), `${JSON.stringify(finding)}\n`)
    writeFileSync(join(root, 'names.sh'), '#!/bin/sh\ncat finding.json >&2\nexit 1\n')
    chmodSync(join(root, 'names.sh'), 0o755)
    writeFileSync(
      join(root, 'vinaya.config.json'),
      JSON.stringify({ checks: { 'acme/names': { run: './names.sh', scope: 'full' } } })
    )

    const result = spawnSync(process.execPath, [RUNNER, 'acme/names'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, HOME: root }
    })

    expect(result.status, result.stdout + result.stderr).toBe(1)
    for (const line of result.stdout.split(/\r\n|\r|\n/)) {
      expect(line.trimStart()).not.toStartWith('::')
      expect(line).not.toContain('##[')
    }
    expect(result.stdout).toContain('add-mask')
    expect(result.stdout).toContain('fourth')
    // The finding itself keeps its own words for whoever reads the JSON line.
    const emitted = result.stderr.split('\n').find((line) => line.includes('acme/names'))
    expect(JSON.parse(emitted as string).message).toBe(message)
  }, 60_000)
})
