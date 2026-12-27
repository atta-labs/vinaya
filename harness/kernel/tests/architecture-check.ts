#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const CHECK = 'atta-labs/architecture'
const ROOT = join(import.meta.dir, '../../..')
const TEST_FILE = 'harness/kernel/tests/architecture.test.ts'
const RATCHET = 'harness/kernel/tests/architecture-ratchet.ts'

type Finding = { message: string; agent_recovery_prompt: string; file?: string }

function run(command: string, args: string[], cwd = ROOT) {
  return spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
  })
}

function unanswered(command: string, result: ReturnType<typeof run>): Finding {
  const detail = result.error?.message ?? result.signal ?? `exit ${result.status}`
  const output = (result.stderr || result.stdout || '').trim()
  return {
    message: `${command} ended without an answer (${detail}).${output ? `\n${output}` : ''}`,
    agent_recovery_prompt: `Run ${command}, fix the cause of the incomplete run, then re-run this check.`
  }
}

function testFindings(): Finding[] {
  const command = 'bun test tests/architecture.test.ts from harness/kernel'
  const result = run('bun', ['test', 'tests/architecture.test.ts'], join(ROOT, 'harness/kernel'))
  const report = result.stderr ?? ''

  // Bun prints assertion diagnostics before the corresponding test result on stderr.
  // Its closing list repeats failed names without the diagnostics.
  const findings: Finding[] = []
  let diagnostics: string[] = []
  for (const line of report.split(/\r?\n/)) {
    if (/^\s*\d+ tests? failed:$/.test(line)) break
    const match = /^\((pass|fail|skip|todo)\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(line)
    if (!match) {
      diagnostics.push(line)
      continue
    }
    if (match[1] === 'fail') {
      const detail = diagnostics.join('\n').trim() || 'Bun supplied no assertion details.'
      findings.push({
        message: `${match[2]}\n${detail}`,
        file: TEST_FILE,
        agent_recovery_prompt: `Read the failed assertion in ${TEST_FILE}, correct the source or exception it names, and re-run this check.`
      })
    }
    diagnostics = []
  }

  const failed = /^\s*(\d+) fail$/m.exec(report)?.[1]
  if (
    !result.error &&
    ((result.status === 0 && failed === '0' && /^\s*[1-9]\d* pass$/m.test(report)) ||
      (result.status === 1 &&
        findings.length > 0 &&
        Number(failed) === findings.length &&
        !/^\s*[1-9]\d* errors?$/m.test(report)))
  ) {
    return findings
  }
  return [...findings, unanswered(command, result)]
}

function comparisonFindings(base: string): Finding[] {
  const result = run('bun', [RATCHET, '--compare-base', base])
  const report = result.stdout ?? ''
  if (
    result.status === 0 &&
    !result.error &&
    /^architecture ratchet: .+/m.test(report) &&
    /^long import ratchet: .+/m.test(report)
  ) {
    return []
  }

  // The comparison writes one refusal per line. Bun's runtime errors use a different format.
  const stderr = result.stderr ?? ''
  const refusals = stderr.trimEnd().split(/\r?\n/).filter(Boolean)
  if (
    !result.error &&
    (result.status === 1 || result.status === 2) &&
    refusals.length > 0 &&
    !/^(?:error: |[ \t]+at )/m.test(stderr)
  ) {
    return refusals.map((message) => ({
      message,
      agent_recovery_prompt:
        'Remove the added process or role name, shorten the import, or correct the declaration named in the refusal, then re-run this check.'
    }))
  }
  return [unanswered(`bun ${RATCHET} --compare-base ${base}`, result)]
}

function main(): number {
  const ref = process.env.BASE_SHA?.trim() || 'origin/main'
  const mergeBase = run('git', ['merge-base', '--', 'HEAD', ref])
  const base = mergeBase.stdout?.trim()
  const findings = testFindings()
  if (mergeBase.status === 0 && base) {
    findings.push(...comparisonFindings(base))
  } else {
    findings.push({
      message: `The architecture base cannot be read. git merge-base could not resolve HEAD and ${ref}.`,
      agent_recovery_prompt:
        'Fetch the remote default branch or set BASE_SHA to a readable commit, then re-run this check.'
    })
  }

  for (const finding of findings) {
    process.stderr.write(`${JSON.stringify({ schema: 1, check: CHECK, severity: 'error', ...finding })}\n`)
  }
  return findings.length === 0 ? 0 : 1
}

if (import.meta.main) process.exitCode = main()
