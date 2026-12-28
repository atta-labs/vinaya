#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { compareBase, REPOSITORY_ROOT } from './architecture-ratchet'
import { compareLongImportsToBase } from './long-import-ratchet'

const CHECK = 'atta-labs/architecture'
const TEST_FILE = 'harness/kernel/tests/architecture.test.ts'

type Finding = { message: string; agent_recovery_prompt: string; file?: string }

function run(command: string, args: string[], cwd = REPOSITORY_ROOT) {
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
  const args = ['test', '--timeout=30000', 'tests/architecture.test.ts']
  const command = `bun ${args.join(' ')} from harness/kernel`
  const result = run('bun', args, join(REPOSITORY_ROOT, 'harness/kernel'))
  const report = result.stderr ?? ''

  // Bun prints assertion diagnostics before the corresponding test result on stderr,
  // and some reasons, such as a timeout, on `^` lines right after it.
  // Its closing list repeats failed names without the diagnostics.
  const failures: { name: string; details: string[] }[] = []
  let diagnostics: string[] = []
  let justFailed: (typeof failures)[number] | undefined
  for (const line of report.split(/\r?\n/)) {
    if (/^\s*\d+ tests? failed:$/.test(line)) break
    if (justFailed && /^\s*\^ \S/.test(line)) {
      justFailed.details.push(line)
      continue
    }
    justFailed = undefined
    const match = /^\((pass|fail|skip|todo)\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(line)
    if (!match) {
      diagnostics.push(line)
      continue
    }
    if (match[1] === 'fail') {
      justFailed = { name: match[2] as string, details: diagnostics }
      failures.push(justFailed)
    }
    diagnostics = []
  }
  const findings: Finding[] = failures.map(({ name, details }) => ({
    message: `${name}\n${details.join('\n').trim() || 'Bun supplied no assertion details.'}`,
    file: TEST_FILE,
    agent_recovery_prompt: `Read the failed assertion in ${TEST_FILE}, correct the source or exception it names, and re-run this check.`
  }))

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

function comparisonFindings(
  name: string,
  compare: (root: string, base: string) => { failures: string[] },
  base: string
): Finding[] {
  try {
    return compare(REPOSITORY_ROOT, base).failures.map((message) => ({
      message,
      agent_recovery_prompt:
        'Remove the added process or role name, shorten the import, or correct the declaration named in the refusal, then re-run this check.'
    }))
  } catch (error) {
    return [
      {
        message: `The ${name} comparison against ${base} ended without an answer. ${String(error)}`,
        agent_recovery_prompt: 'Fix the reported comparison error, then re-run this check.'
      }
    ]
  }
}

function main(): number {
  const ref = process.env.BASE_SHA?.trim() || 'origin/main'
  const mergeBase = run('git', ['merge-base', '--', 'HEAD', ref])
  const base = mergeBase.stdout?.trim()
  const findings = testFindings()
  if (mergeBase.status === 0 && base) {
    findings.push(...comparisonFindings('counted architecture', compareBase, base))
    findings.push(...comparisonFindings('long import', compareLongImportsToBase, base))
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
