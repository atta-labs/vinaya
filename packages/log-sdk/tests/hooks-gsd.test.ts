import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../src/contract/catalogue.js'
import { hookRunId } from '../src/hooks/core.js'
import { frontmatter, phasesNamed, phasesWritten, readCodeReview, readVerification } from '../src/hooks/gsd.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import { createReader } from '../src/reader/source.js'
import { fixture } from './bin-fixture.js'

const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))
const DIR = '.planning/phases/01-text-utils'

function harness(host: 'claude-code' | 'codex', sessionId: string) {
  const log = fixture()
  const runId = hookRunId(host, sessionId)
  const send = async (event: string, fields: Record<string, unknown> = {}) => {
    const child = Bun.spawn([process.execPath, entry, 'hook', host], {
      cwd: log.cwd,
      env: { ...process.env, CLAUDE_PROJECT_DIR: log.cwd, VINAYA_REPO: '', VINAYA_LOG_FORGE_SYNC: 'off' },
      stdin: Buffer.from(JSON.stringify({ hook_event_name: event, session_id: sessionId, ...fields })),
      stdout: 'pipe',
      stderr: 'pipe'
    })
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text()
    ])
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
  }
  let call = 0
  /** One tool call that writes `file` with `content` (written to disk between its pre and post hooks). */
  const write = async (agent: Record<string, unknown>, file: string, content: string) => {
    call += 1
    const input =
      host === 'claude-code'
        ? { tool_name: 'Write', tool_input: { file_path: join(log.cwd, file), content: 'x' } }
        : {
            tool_name: 'apply_patch',
            tool_input: { command: `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch` }
          }
    const fields = { ...agent, ...input, tool_use_id: `call-${call}` }
    await send('PreToolUse', fields)
    mkdirSync(join(log.cwd, file, '..'), { recursive: true })
    writeFileSync(join(log.cwd, file), content)
    await send('PostToolUse', { ...fields, tool_response: {} })
  }
  const read = async (agent: Record<string, unknown>, file: string) => {
    call += 1
    const fields = { ...agent, tool_name: 'Bash', tool_input: { command: `cat ${file}` }, tool_use_id: `call-${call}` }
    await send('PreToolUse', fields)
    await send('PostToolUse', { ...fields, tool_response: {} })
  }
  return {
    ...log,
    runId,
    send,
    write,
    read,
    readRun: async (id: string) => createReader(createFolderSource({ folder: log.folder, runId: id })).readAll()
  }
}

const verification = (status: string) =>
  `---\nphase: 01-text-utils\nstatus: ${status}\nscore: 1/2\n---\n\nprivate notes\n`
const review = [
  '---',
  'phase: 01-text-utils',
  'findings:',
  '  critical: 0',
  '  warning: 1',
  '  info: 2',
  '  total: 3',
  'status: issues_found',
  '---',
  '',
  'private finding text'
].join('\n')

test('reads GSD phase folders, frontmatter, verification and review files', () => {
  expect(phasesNamed({ file_path: `/repo/${DIR}/01-01-PLAN.md` })).toEqual([
    { phase: '1', dir: '01-text-utils', name: 'text utils' }
  ])
  // A decimal phase inserted after phase 2 is a phase of its own, never phase 2.
  expect(
    phasesNamed(
      'ls .planning/phases/02-base/ .planning/phases/02.1-hotfix-x/ .planning/phases/02.10-y .planning/phases/03-more'
    )
  ).toEqual([
    { phase: '2', dir: '02-base', name: 'base' },
    { phase: '2.1', dir: '02.1-hotfix-x', name: 'hotfix x' },
    { phase: '2.10', dir: '02.10-y', name: 'y' },
    { phase: '3', dir: '03-more', name: 'more' }
  ])
  expect(frontmatter(review)).toEqual({
    phase: '01-text-utils',
    findings: { critical: '0', warning: '1', info: '2', total: '3' },
    status: 'issues_found'
  })
  const file = (text: string) => ({ digest: 'd'.repeat(64), fields: frontmatter(text) })
  expect(readCodeReview(file(review))).toEqual({
    verdict: 'changes_requested',
    severities: ['Important', 'Minor', 'Minor']
  })
  expect(readCodeReview(file('---\nstatus: skipped\n---\n'))).toBeUndefined()
  expect(readVerification(file(verification('passed')))).toEqual({ verdict: 'approve', outcome: 'green' })
  expect(readVerification(file(verification('gaps_found')))?.outcome).toBe('changes_requested')
  expect(readVerification(file(verification('human_needed')))?.outcome).toBe('escalated')
  expect(readVerification(file('no frontmatter'))).toBeUndefined()
})

for (const host of ['claude-code', 'codex'] as const) {
  test(`${host}: a GSD phase replays as its own run, with a round per verification and the review's findings`, async () => {
    const log = harness(host, `gsd-${host}`)
    mkdirSync(join(log.cwd, `.${host === 'codex' ? 'codex' : 'claude'}/get-shit-done`), { recursive: true })
    writeFileSync(join(log.cwd, `.${host === 'codex' ? 'codex' : 'claude'}/get-shit-done/VERSION`), '1.42.3\n')
    const main = {}
    const executor = { agent_id: 'e1', agent_type: 'gsd-executor' }
    const reviewer = { agent_id: 'c1', agent_type: 'gsd-code-reviewer' }
    const verifier = { agent_id: 'v1', agent_type: 'gsd-verifier' }
    const verifier2 = { agent_id: 'v2', agent_type: 'gsd-verifier' }
    try {
      await log.send(host === 'codex' ? 'UserPromptSubmit' : 'SessionStart', { prompt: 'go' })
      await log.write(main, `${DIR}/01-CONTEXT.md`, 'private context')
      for (const [agent, work] of [
        [executor, () => log.write(executor, 'src/text.ts', 'code')],
        [reviewer, () => log.write(reviewer, `${DIR}/01-REVIEW.md`, review)],
        [verifier, () => log.write(verifier, `${DIR}/01-VERIFICATION.md`, verification('gaps_found'))],
        [verifier2, () => log.write(verifier2, `${DIR}/01-VERIFICATION.md`, verification('passed'))]
      ] as const) {
        await log.send('SubagentStart', agent)
        await log.read(agent, `${DIR}/01-01-PLAN.md`)
        await work()
        // A later read of an unchanged file is no new verdict.
        await log.read(agent, `${DIR}/01-VERIFICATION.md`)
        await log.send('SubagentStop', { ...agent, last_assistant_message: 'private done' })
      }
      await log.send(host === 'codex' ? 'Stop' : 'SessionEnd')

      const result = await log.readRun(`${log.runId}-phase-1`)
      expect(result.gaps).toEqual([])
      const spans = result.records.filter((r) => r.kind === 'span')
      const root = spans.find((r) => r.name === 'invoke_workflow gsd')
      expect(root?.attributes).toMatchObject({
        [A.processName]: 'gsd',
        [A.workRef]: 'Phase 1',
        [A.runOutcome]: 'ready',
        [A.runRounds]: 2
      })
      expect(typeof root?.attributes[A.runTimeToGreenMs]).toBe('number')
      const started = result.records.find((r) => r.name === E.runStarted)
      expect(started?.attributes[A.processVersion]).toBe('1.42.3')
      expect(started?.attributes[A.workTitle]).toBe('text utils')
      expect(spans.find((r) => r.name === 'vinaya.round 1')?.attributes[A.roundOutcome]).toBe('changes_requested')
      expect(spans.find((r) => r.name === 'vinaya.round 2')?.attributes[A.roundOutcome]).toBe('green')
      for (const seat of ['gsd-executor', 'gsd-code-reviewer', 'gsd-verifier'])
        expect(spans.some((r) => r.name === `invoke_agent ${seat}`)).toBe(true)
      const verdicts = result.records.filter((r) => r.name === E.reviewVerdicts)
      expect(verdicts.map((r) => [r.attributes[A.seats], r.attributes[A.verdicts]])).toEqual([
        [['gsd-code-reviewer'], ['changes_requested']],
        [['gsd-verifier'], ['changes_requested']],
        [['gsd-verifier'], ['approve']]
      ])
      expect(verdicts[0]?.attributes[A.findingSeverities]).toEqual(['Important', 'Minor', 'Minor'])
      // Each verdict sits under the round it was given in, though another process started that round.
      const roundSpan = (n: number) => spans.find((r) => r.name === `vinaya.round ${n}`)?.spanId ?? `no round ${n}`
      expect(verdicts.map((r) => r.spanId)).toEqual([roundSpan(1), roundSpan(1), roundSpan(2)])
      expect(result.records.filter((r) => r.name === E.stopRuleMet).map((r) => r.attributes[A.rule])).toEqual([
        'approved'
      ])
      expect(JSON.stringify(result.records)).not.toMatch(/private/)
    } finally {
      log.clean()
    }
  }, 180_000)
}

test('what a phase verification said before the run is not the run’s verdict; human_needed escalates', async () => {
  const log = harness('claude-code', 'gsd-before')
  mkdirSync(join(log.cwd, DIR), { recursive: true })
  writeFileSync(join(log.cwd, DIR, '01-VERIFICATION.md'), verification('passed'))
  const verifier = { agent_id: 'v1', agent_type: 'gsd-verifier' }
  try {
    await log.send('SessionStart')
    await log.send('SubagentStart', verifier)
    await log.read(verifier, `${DIR}/01-VERIFICATION.md`)
    await log.send('SubagentStop', { ...verifier, last_assistant_message: 'x' })
    let result = await log.readRun(`${log.runId}-phase-1`)
    expect(result.records.some((r) => r.name === E.reviewVerdicts)).toBe(false)

    await log.send('SubagentStart', { ...verifier, agent_id: 'v2' })
    await log.write({ ...verifier, agent_id: 'v2' }, `${DIR}/01-VERIFICATION.md`, verification('human_needed'))
    await log.send('SubagentStop', { ...verifier, agent_id: 'v2', last_assistant_message: 'x' })
    await log.send('SessionEnd')
    result = await log.readRun(`${log.runId}-phase-1`)
    expect(result.records.find((r) => r.name === E.stopRuleMet)?.attributes[A.rule]).toBe('escalated')
    const root = result.records.find((r) => r.kind === 'span' && r.name === 'invoke_workflow gsd')
    expect(root?.attributes[A.runOutcome]).toBe('escalated')
  } finally {
    log.clean()
  }
}, 120_000)

test('a decimal phase is its own run: phase 2.1 never falls into phase 2', async () => {
  const log = harness('claude-code', 'gsd-decimal')
  const base = '.planning/phases/02-base'
  const hotfix = '.planning/phases/02.1-hotfix'
  const verifier = { agent_id: 'v1', agent_type: 'gsd-verifier' }
  try {
    await log.send('SessionStart')
    await log.write({}, `${base}/02-CONTEXT.md`, 'context')
    await log.send('SubagentStart', verifier)
    await log.write(verifier, `${hotfix}/02.1-VERIFICATION.md`, verification('passed'))
    await log.send('SubagentStop', { ...verifier, last_assistant_message: 'x' })
    await log.send('SessionEnd')

    const decimal = await log.readRun(`${log.runId}-phase-2.1`)
    expect(decimal.gaps).toEqual([])
    const root = decimal.records.find((r) => r.kind === 'span' && r.name === 'invoke_workflow gsd')
    expect(root?.attributes).toMatchObject({ [A.workRef]: 'Phase 2.1', [A.runOutcome]: 'ready' })
    expect(decimal.records.find((r) => r.name === E.runStarted)?.attributes[A.workTitle]).toBe('hotfix')
    expect(decimal.records.some((r) => r.kind === 'span' && r.name === 'invoke_agent gsd-verifier')).toBe(true)
    const whole = await log.readRun(`${log.runId}-phase-2`)
    expect(whole.records.some((r) => r.name === E.reviewVerdicts)).toBe(false)
    expect(whole.records.some((r) => r.kind === 'span' && r.name === 'invoke_agent gsd-verifier')).toBe(false)
  } finally {
    log.clean()
  }
}, 120_000)

test('a FIFO where a phase file belongs is refused at once, never holding the hook open', async () => {
  const log = harness('claude-code', 'gsd-fifo')
  const verifier = { agent_id: 'v1', agent_type: 'gsd-verifier' }
  try {
    const started = Date.now()
    await log.send('SessionStart')
    // The phase is open, so the verifier's read of its files reads them.
    await log.write({}, `${DIR}/01-CONTEXT.md`, 'context')
    expect(Bun.spawnSync(['mkfifo', join(log.cwd, DIR, '01-VERIFICATION.md')]).exitCode).toBe(0)
    await log.send('SubagentStart', verifier)
    await log.read(verifier, `${DIR}/01-VERIFICATION.md`)
    await log.send('SubagentStop', { ...verifier, last_assistant_message: 'x' })
    await log.send('SessionEnd')
    expect(Date.now() - started).toBeLessThan(15_000)
    const result = await log.readRun(`${log.runId}-phase-1`)
    expect(result.records.some((r) => r.name === E.reviewVerdicts)).toBe(false)
  } finally {
    log.clean()
  }
}, 30_000)

test('a tool call writes in a phase through a file tool, a patch or a shell write; a read writes in none', () => {
  const plan = '.planning/phases/02-next/02-01-PLAN.md'
  const done = '.planning/phases/01-done/01-SUMMARY.md'
  expect([...phasesWritten('Write', { file_path: `/repo/${plan}` })]).toEqual(['2'])
  expect([...phasesWritten('Read', { file_path: `/repo/${plan}` })]).toEqual([])
  expect([
    ...phasesWritten('apply_patch', { command: `*** Begin Patch\n*** Add File: ${plan}\n+x\n*** End Patch` })
  ]).toEqual(['2'])
  expect([...phasesWritten('Bash', { command: `cat ${done} && cat > ${plan} <<EOF` })]).toEqual(['2'])
  expect([...phasesWritten('exec_command', { cmd: `mkdir -p .planning/phases/03-more && cat ${done}` })]).toEqual(['3'])
  expect([...phasesWritten('Bash', { command: `cat ${done} 2>&1 | head` })]).toEqual([])
})

test('an agent reading an earlier phase for context is seated in the phase it writes in, not the earlier one', async () => {
  const log = harness('claude-code', 'gsd-context')
  const planner = { agent_id: 'p2', agent_type: 'gsd-planner' }
  try {
    mkdirSync(join(log.cwd, '.planning/phases/01-done'), { recursive: true })
    writeFileSync(join(log.cwd, '.planning/phases/01-done/01-SUMMARY.md'), 'summary')
    writeFileSync(join(log.cwd, '.planning/phases/01-done/01-VERIFICATION.md'), verification('passed'))
    await log.send('SessionStart')
    await log.send('SubagentStart', planner)
    await log.read(planner, '.planning/phases/01-done/01-SUMMARY.md')
    await log.write(planner, '.planning/phases/02-next/02-01-PLAN.md', 'plan')
    await log.send('SubagentStop', { ...planner, last_assistant_message: 'done' })
    await log.send('SessionEnd')

    expect((await log.readRun(`${log.runId}-phase-1`)).records).toEqual([])
    const next = await log.readRun(`${log.runId}-phase-2`)
    expect(next.records.some((r) => r.kind === 'span' && r.name === 'invoke_agent gsd-planner')).toBe(true)
  } finally {
    log.clean()
  }
}, 120_000)

test('a phase the main thread opens starts at the write that opens it, not at the session start', async () => {
  const log = harness('claude-code', 'gsd-main-start')
  try {
    await log.send('SessionStart')
    await Bun.sleep(1500)
    const before = Date.now()
    await log.write({}, `${DIR}/01-CONTEXT.md`, 'context')
    const started = (await log.readRun(`${log.runId}-phase-1`)).records.find((r) => r.name === E.runStarted)
    expect(Number(BigInt(started?.time ?? '0') / 1_000_000n)).toBeGreaterThanOrEqual(before - 50)
  } finally {
    log.clean()
  }
}, 60_000)

test('an agent whose call names one open phase and another phase never opened is seated in the open one', async () => {
  const log = harness('claude-code', 'gsd-one-open')
  const executor = { agent_id: 'e1', agent_type: 'gsd-executor' }
  try {
    mkdirSync(join(log.cwd, '.planning/phases/01-done'), { recursive: true })
    writeFileSync(join(log.cwd, '.planning/phases/01-done/x.md'), 'x')
    await log.send('SessionStart')
    await log.write({}, '.planning/phases/02-next/02-CONTEXT.md', 'context')
    await log.send('SubagentStart', executor)
    await log.read(executor, '.planning/phases/01-done/x.md .planning/phases/02-next/02-CONTEXT.md')
    await log.send('SubagentStop', { ...executor, last_assistant_message: 'done' })
    await log.send('SessionEnd')
    const next = await log.readRun(`${log.runId}-phase-2`)
    expect(next.records.some((r) => r.kind === 'span' && r.name === 'invoke_agent gsd-executor')).toBe(true)
  } finally {
    log.clean()
  }
}, 120_000)
