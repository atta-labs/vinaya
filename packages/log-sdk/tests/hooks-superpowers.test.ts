import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../src/contract/catalogue.js'
import { hookRunId } from '../src/hooks/core.js'
import {
  briefTask,
  claudeDispatch,
  codexDispatch,
  readReview,
  SEATS,
  superpowersVersion
} from '../src/hooks/superpowers.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import { createReader } from '../src/reader/source.js'
import { fixture } from './bin-fixture.js'

const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))

function harness(host: 'claude-code' | 'codex', sessionId: string) {
  const log = fixture()
  const runId = hookRunId(host, sessionId)
  return {
    ...log,
    runId,
    send: async (event: string, fields: Record<string, unknown> = {}) => {
      const child = Bun.spawn([process.execPath, entry, 'hook', host], {
        cwd: log.cwd,
        env: { ...process.env, CLAUDE_PROJECT_DIR: log.cwd, VINAYA_REPO: '' },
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
    },
    readRun: async (id: string) => createReader(createFolderSource({ folder: log.folder, runId: id })).readAll(),
    // Every record of the given runs as text, read back through the reader.
    raw: async (...ids: string[]) => {
      const runs = await Promise.all(
        ids.map(
          async (id) => (await createReader(createFolderSource({ folder: log.folder, runId: id })).readAll()).records
        )
      )
      return JSON.stringify(runs)
    }
  }
}

const approved = [
  '### Spec Compliance',
  '- ✅ Spec compliant',
  '### Strengths',
  'private praise',
  '### Issues',
  '#### Critical (Must Fix)',
  'None',
  '#### Important (Should Fix)',
  'None',
  '#### Minor (Nice to Have)',
  '- private nit one',
  '- private nit two',
  '### Assessment',
  '**Task quality:** Approved'
].join('\n')

const needsFixes = [
  '### Spec Compliance',
  '- ❌ Issues found: private gap',
  '#### Critical (Must Fix)',
  'None',
  '#### Important (Should Fix)',
  '1. private src/secret.ts:4 wrong',
  '2. private src/secret.ts:9 wrong',
  '#### Minor (Nice to Have)',
  '- private nit',
  '### Assessment',
  '**Task quality:** Needs fixes'
].join('\n')

const addressed = [
  '### Finding Verdicts',
  '- **private one** — ADDRESSED',
  '### New Breakage in the Fix Diff',
  'None',
  '### Verdict',
  '**Fix round:** All findings addressed, no new Critical/Important breakage'
].join('\n')

test('reads dispatches from the descriptions and the messages the templates word', () => {
  expect(claudeDispatch({ description: 'Implement Task 3: Parse the thing' })).toEqual({
    role: SEATS.implementer,
    task: 3,
    name: 'Parse the thing'
  })
  expect(claudeDispatch({ description: 'Review Task 3 (spec + quality)' })).toEqual({ role: SEATS.reviewer, task: 3 })
  expect(claudeDispatch({ description: 'Re-review Task 3 fix round 2' })).toEqual({ role: SEATS.rereviewer, task: 3 })
  expect(claudeDispatch({ description: 'Final whole-branch review' })).toBeUndefined()
  expect(codexDispatch({ message: 'You are implementing Task 4: Wire it\nmore' })).toEqual({
    role: SEATS.implementer,
    task: 4,
    name: 'Wire it'
  })
  expect(codexDispatch({ message: "You are reviewing one task's implementation: first" })).toEqual({
    role: SEATS.reviewer
  })
  expect(codexDispatch({ message: 'hello' })).toBeUndefined()
})

test('reads a review reply into a verdict and severities, and an unfollowed format into unknown', () => {
  expect(readReview(approved, SEATS.reviewer)).toEqual({ verdict: 'approve', severities: ['Minor', 'Minor'] })
  expect(readReview(needsFixes, SEATS.reviewer)).toEqual({
    verdict: 'changes_requested',
    severities: ['Important', 'Important', 'Minor']
  })
  expect(readReview(addressed, SEATS.rereviewer)).toEqual({ verdict: 'approve', severities: [] })
  expect(readReview('**Fix round:** Findings remain open — one', SEATS.rereviewer).verdict).toBe('changes_requested')
  expect(readReview('Looks fine to me.', SEATS.reviewer)).toEqual({ verdict: 'unknown', severities: [] })
  expect(readReview(undefined, SEATS.reviewer).verdict).toBe('unknown')
})

test('a Claude Code session replays as one run per plan task with seats, rounds and verdicts', async () => {
  const log = harness('claude-code', 'sdd-claude')
  const task = `${log.runId}-task-1`
  const dispatch = (id: string, description: string) => ({
    tool_name: 'Agent',
    tool_use_id: id,
    tool_input: { description, prompt: 'private prompt text' }
  })
  const agent = (id: string) => ({ agent_id: id, agent_type: 'general-purpose' })
  try {
    await log.send('SessionStart', { model: 'm' })
    // Task 1: implement, a review asking for fixes, a resumed implementer, an approving re-review.
    const implement = dispatch('call-impl', 'Implement Task 1: Parse the thing')
    await log.send('PreToolUse', implement)
    await log.send('SubagentStart', agent('impl-1'))
    const read = { ...agent('impl-1'), tool_name: 'Read', tool_use_id: 'call-read', tool_input: {} }
    await log.send('PreToolUse', read)
    await log.send('PostToolUse', { ...read, tool_response: {} })
    await log.send('SubagentStop', { ...agent('impl-1'), last_assistant_message: 'private DONE' })
    await log.send('PostToolUse', { ...implement, tool_response: {} })

    const review = dispatch('call-review', 'Review Task 1 (spec + quality)')
    await log.send('PreToolUse', review)
    await log.send('SubagentStart', agent('rev-1'))
    await log.send('SubagentStop', { ...agent('rev-1'), last_assistant_message: needsFixes })
    await log.send('PostToolUse', { ...review, tool_response: {} })

    await log.send('SubagentStart', agent('impl-1'))
    await log.send('SubagentStop', { ...agent('impl-1'), last_assistant_message: 'private fixed' })

    const rereview = dispatch('call-rereview', 'Re-review Task 1 fix round 1')
    await log.send('PreToolUse', rereview)
    await log.send('SubagentStart', agent('rev-2'))
    const handback = { ...agent('rev-2'), tool_name: 'SubagentHandback', tool_use_id: 'call-hand' }
    await log.send('PreToolUse', { ...handback, tool_input: { message: addressed } })
    await log.send('SubagentStop', { ...agent('rev-2'), last_assistant_message: '' })
    await log.send('PostToolUse', { ...rereview, tool_response: {} })

    // Two dispatches wait at once: nothing is guessed. The final review is no plan task's.
    const one = dispatch('call-a', 'Implement Task 2: Second')
    const two = dispatch('call-b', 'Final whole-branch review')
    await log.send('PreToolUse', one)
    await log.send('PreToolUse', two)
    await log.send('SubagentStart', agent('either'))
    await log.send('SubagentStop', { ...agent('either') })
    await log.send('SessionEnd')

    const first = await log.readRun(task)
    expect(first.gaps).toEqual([])
    const spans = first.records.filter((r) => r.kind === 'span')
    const root = spans.find((r) => r.name === 'invoke_workflow superpowers')
    expect(root?.attributes).toMatchObject({
      [A.processName]: 'superpowers',
      [A.workRef]: 'Task 1',
      [A.workTitle]: 'Parse the thing',
      [A.runOutcome]: 'ready',
      [A.runRounds]: 2
    })
    const rounds = spans.filter((r) => r.name.startsWith('vinaya.round'))
    expect(rounds.map((r) => r.attributes[A.roundOutcome])).toEqual(['changes_requested', 'green'])
    expect(rounds.every((r) => r.parentSpanId === root?.spanId)).toBe(true)
    const seats = spans.filter((r) => r.name.startsWith('invoke_agent')).map((r) => r.attributes[A.agentName])
    expect(seats.sort()).toEqual(['implementer', 'implementer', 're-reviewer', 'task-reviewer'])
    const implementer = spans.find((r) => r.name === 'invoke_agent implementer')
    expect(implementer?.parentSpanId).toBe(rounds[0]?.spanId)
    const step = spans.find((r) => r.attributes[A.toolCallId] === 'call-read')
    expect(step?.parentSpanId).toBe(implementer?.spanId)
    expect(step?.traceId).toBe(implementer?.traceId)
    const verdicts = first.records.filter((r) => r.name === E.reviewVerdicts)
    expect(verdicts).toHaveLength(2)
    expect(verdicts[0]?.attributes).toMatchObject({
      [A.seats]: ['task-reviewer'],
      [A.verdicts]: ['changes_requested'],
      [A.blockingCount]: 2,
      [A.findingIds]: ['1', '2', '3'],
      [A.findingSeverities]: ['Important', 'Important', 'Minor'],
      [A.findingBlocking]: [true, true, false],
      [A.findingPlaces]: ['', '', '']
    })
    expect(verdicts[1]?.attributes).toMatchObject({ [A.verdicts]: ['approve'], [A.blockingCount]: 0 })

    // The session's own run keeps the second dispatch's agent under the host's agent type.
    const session = await log.readRun(log.runId)
    const sessionAgents = session.records.filter((r) => r.kind === 'span' && r.name.startsWith('invoke_agent'))
    expect(sessionAgents.map((r) => r.attributes[A.agentName]).sort()).toEqual(['general-purpose', 'main'])
    expect(session.records.some((r) => r.attributes[A.workRef] === 'Task 1')).toBe(false)

    // Task 2 opened its run and its first round, still open.
    const second = await log.readRun(`${log.runId}-task-2`)
    expect(second.records.filter((r) => r.name === E.runStarted)).toHaveLength(1)
    expect(second.records.filter((r) => r.name === E.roundStarted)).toHaveLength(1)
    expect(await log.raw(log.runId, task, `${log.runId}-task-2`)).not.toMatch(/private/)
  } finally {
    log.clean()
  }
}, 120_000)

test('a Codex session replays as one run per plan task, a review naming no task joining the open one', async () => {
  const log = harness('codex', 'sdd-codex')
  const worker = { agent_id: 'w1', agent_type: 'default' }
  const spawn = (id: string, message: string) => ({
    tool_name: 'spawn_agent',
    tool_use_id: id,
    tool_input: { message, task_name: 'private name' }
  })
  try {
    await log.send('SessionStart')
    const implement = spawn('s1', 'You are implementing Task 1: Do the work\nprivate body')
    await log.send('PreToolUse', implement)
    await log.send('SubagentStart', { ...worker, model: 'm' })
    await log.send('PostModelRequest', {
      ...worker,
      token_usage: { input_tokens: 5, cached_input_tokens: 1, output_tokens: 2 }
    })
    await log.send('SubagentStop', { ...worker, last_assistant_message: 'private done' })
    await log.send('PostToolUse', { ...implement, tool_response: { agent_id: 'w1' } })

    const review = spawn('s2', "You are reviewing one task's implementation: private")
    await log.send('PreToolUse', review)
    await log.send('SubagentStart', { agent_id: 'r1', agent_type: 'default' })
    await log.send('SubagentStop', { agent_id: 'r1', agent_type: 'default', last_assistant_message: approved })
    await log.send('PostToolUse', { ...review, tool_response: { agent_id: 'r1' } })
    await log.send('Stop')

    const result = await log.readRun(`${log.runId}-task-1`)
    expect(result.gaps).toEqual([])
    const spans = result.records.filter((r) => r.kind === 'span')
    const root = spans.find((r) => r.name === 'invoke_workflow superpowers')
    expect(root?.attributes).toMatchObject({
      [A.workRef]: 'Task 1',
      [A.workTitle]: 'Do the work',
      [A.runOutcome]: 'ready',
      [A.runRounds]: 1
    })
    const implementer = spans.find((r) => r.name === 'invoke_agent implementer')
    expect(implementer?.attributes).toMatchObject({ [A.usageInputTokens]: 5, [A.usageOutputTokens]: 2 })
    expect(spans.find((r) => r.name === 'invoke_agent task-reviewer')).toBeDefined()
    expect(spans.find((r) => r.name === 'vinaya.round 1')?.attributes[A.roundOutcome]).toBe('green')
    const verdict = result.records.find((r) => r.name === E.reviewVerdicts)
    expect(verdict?.attributes).toMatchObject({ [A.verdicts]: ['approve'], [A.findingSeverities]: ['Minor', 'Minor'] })
    expect(await log.raw(log.runId, `${log.runId}-task-1`)).not.toMatch(/private/)
  } finally {
    log.clean()
  }
}, 120_000)

test('a reply that does not follow the review format records an unknown verdict and keeps the round open', async () => {
  const log = harness('claude-code', 'sdd-unknown')
  const implement = {
    tool_name: 'Agent',
    tool_use_id: 'i',
    tool_input: { description: 'Implement Task 7: Seven' }
  }
  const review = { tool_name: 'Agent', tool_use_id: 'r', tool_input: { description: 'Review Task 7 (spec + quality)' } }
  const agent = { agent_id: 'a', agent_type: 'general-purpose' }
  try {
    await log.send('SessionStart')
    await log.send('PreToolUse', implement)
    await log.send('SubagentStart', agent)
    await log.send('SubagentStop', agent)
    await log.send('PostToolUse', { ...implement, tool_response: {} })
    await log.send('PreToolUse', review)
    await log.send('SubagentStart', { agent_id: 'b', agent_type: 'general-purpose' })
    await log.send('SubagentStop', {
      agent_id: 'b',
      agent_type: 'general-purpose',
      last_assistant_message: 'private ok'
    })
    const result = await log.readRun(`${log.runId}-task-7`)
    const verdict = result.records.find((r) => r.name === E.reviewVerdicts)
    expect(verdict?.attributes).toMatchObject({ [A.verdicts]: ['unknown'], [A.blockingCount]: 0 })
    expect(result.records.filter((r) => r.kind === 'span' && r.name.startsWith('vinaya.round'))).toHaveLength(0)
    expect(result.records.filter((r) => r.kind === 'span' && r.name === 'invoke_workflow superpowers')).toHaveLength(0)
  } finally {
    log.clean()
  }
}, 120_000)

test('a verdict line written with a dash instead of a colon reads the same', () => {
  expect(
    readReview(approved.replace('**Task quality:** Approved', '**Task quality** — Approved.'), SEATS.reviewer)
  ).toEqual(readReview(approved, SEATS.reviewer))
  const fixRound = addressed.replace('**Fix round:** All', '**Fix round** – All')
  expect(readReview(fixRound, SEATS.rereviewer).verdict).toBe('approve')
})

test('with the dispatch text encrypted, agents are seated in a plan task by the task brief they read', async () => {
  const log = harness('codex', 'sdd-codex-brief')
  const brief = '.superpowers/sdd/plan/task-1-brief.md'
  mkdirSync(join(log.cwd, '.superpowers/sdd/plan'), { recursive: true })
  writeFileSync(join(log.cwd, brief), '### Task 1: Slugify text\n\nprivate requirements\n')
  const spawn = (id: string) => ({
    tool_name: 'collaborationspawn_agent',
    tool_use_id: id,
    tool_input: { message: 'gAAAAABencrypted', task_name: 'task1', agent_type: 'default' }
  })
  const agent = async (id: string, call: string, reply: string) => {
    await log.send('PreToolUse', spawn(call))
    await log.send('SubagentStart', { agent_id: id, agent_type: 'default', model: 'm' })
    const read = { agent_id: id, agent_type: 'default', tool_name: 'Bash', tool_use_id: `${id}-read` }
    await log.send('PreToolUse', { ...read, tool_input: { command: `cat ${brief}` } })
    await log.send('PostToolUse', { ...read, tool_input: { command: `cat ${brief}` }, tool_response: {} })
    await log.send('PostModelRequest', {
      agent_id: id,
      agent_type: 'default',
      status: 'completed',
      token_usage: { input_tokens: 3, cached_input_tokens: 0, output_tokens: 1 }
    })
    await log.send('SubagentStop', { agent_id: id, agent_type: 'default', last_assistant_message: reply })
    await log.send('PostToolUse', { ...spawn(call), tool_response: { agent_id: id } })
  }
  const plugin = join(log.cwd, 'plugins/superpowers')
  mkdirSync(join(plugin, '.codex-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.codex-plugin/plugin.json'), JSON.stringify({ name: 'superpowers', version: '6.3.0' }))
  try {
    await log.send('UserPromptSubmit', { prompt: 'go' })
    const skill = {
      tool_name: 'Bash',
      tool_use_id: 'skill',
      tool_input: { command: `sed -n 1,200p ${plugin}/skills/subagent-driven-development/SKILL.md` }
    }
    await log.send('PreToolUse', skill)
    await log.send('PostToolUse', { ...skill, tool_response: {} })
    await agent('w1', 'c1', '**Status:** DONE\nprivate report')
    await agent('r1', 'c2', needsFixes.replace('**Task quality:** Needs fixes', '**Task quality** — Needs fixes'))
    await agent('w2', 'c3', '**Status:** DONE\nprivate fix')
    await agent('r2', 'c4', addressed)
    await log.send('Stop')

    const result = await log.readRun(`${log.runId}-task-1`)
    expect(result.gaps).toEqual([])
    const spans = result.records.filter((r) => r.kind === 'span')
    const root = spans.find((r) => r.name === 'invoke_workflow superpowers')
    expect(root?.attributes).toMatchObject({
      [A.workRef]: 'Task 1',
      [A.workTitle]: 'Slugify text',
      [A.runOutcome]: 'ready',
      [A.runRounds]: 2
    })
    expect(typeof root?.attributes[A.runTimeToGreenMs]).toBe('number')
    expect(result.records.find((r) => r.name === E.runStarted)?.attributes[A.processVersion]).toBe('6.3.0')
    expect(spans.filter((r) => r.name === 'invoke_agent implementer')).toHaveLength(2)
    expect(spans.filter((r) => r.name === 'invoke_agent task-reviewer')).toHaveLength(1)
    expect(spans.filter((r) => r.name === 'invoke_agent re-reviewer')).toHaveLength(1)
    expect(spans.find((r) => r.name === 'vinaya.round 1')?.attributes[A.roundOutcome]).toBe('changes_requested')
    expect(spans.find((r) => r.name === 'vinaya.round 2')?.attributes[A.roundOutcome]).toBe('green')
    const verdicts = result.records.filter((r) => r.name === E.reviewVerdicts).map((r) => r.attributes[A.verdicts])
    expect(verdicts).toEqual([['changes_requested'], ['approve']])
    const roundSpan = (n: number) => spans.find((r) => r.name === `vinaya.round ${n}`)?.spanId ?? `no round ${n}`
    expect(result.records.filter((r) => r.name === E.reviewVerdicts).map((r) => r.spanId)).toEqual([
      roundSpan(1),
      roundSpan(2)
    ])
    expect(result.records.find((r) => r.name === E.stopRuleMet)?.attributes[A.rule]).toBe('approved')
    expect(await log.raw(log.runId, `${log.runId}-task-1`)).not.toMatch(/private/)
  } finally {
    log.clean()
  }
}, 120_000)

test('a task brief with no heading is named from the plan it was cut from', () => {
  const root = mkdtempSync(join(tmpdir(), 'vinaya-brief-'))
  try {
    mkdirSync(join(root, '.superpowers/sdd/wrap'), { recursive: true })
    mkdirSync(join(root, 'docs/superpowers/plans'), { recursive: true })
    mkdirSync(join(root, 'plans'), { recursive: true })
    const plan =
      '# Plan\n\n```\n### Task 1: fenced decoy\n```\n\n### Task 1: indent\n\nprivate\n\n### Task 12: wrapWords\n'
    writeFileSync(join(root, 'docs/superpowers/plans/wrap.md'), plan)
    writeFileSync(join(root, '.superpowers/sdd/wrap/task-1-brief.md'), '# Global Constraints\n- none\n')
    const read = (n: number) => briefTask({ command: `cat .superpowers/sdd/wrap/task-${n}-brief.md` }, root)
    expect(read(1)).toEqual({ task: 1, name: 'indent' })
    expect(read(12)).toEqual({ task: 12, name: 'wrapWords' })
    // The ledger's plan path wins over the default plan folder.
    writeFileSync(join(root, 'plans/other.md'), '### Task 1: from the ledger\n')
    writeFileSync(join(root, '.superpowers/sdd/wrap/progress.md'), '# SDD ledger — plan: plans/other.md\n')
    expect(read(1)).toEqual({ task: 1, name: 'from the ledger' })
    // A ledger naming a file outside the project is not read; with no plan heading the brief's own heading names it.
    writeFileSync(join(root, '.superpowers/sdd/wrap/progress.md'), '# SDD ledger — plan: /etc/hosts.md\n')
    rmSync(join(root, 'docs/superpowers/plans/wrap.md'))
    writeFileSync(join(root, '.superpowers/sdd/wrap/task-1-brief.md'), 'x\n\n### Task 1: from the brief\n')
    expect(read(1)).toEqual({ task: 1, name: 'from the brief' })
    expect(read(3)).toEqual({ task: 3, name: 'Task 3' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the Superpowers version is read from the plugin a skill is loaded from, on either host', () => {
  const root = mkdtempSync(join(tmpdir(), 'vinaya-sp-version-'))
  try {
    const project = join(root, 'project')
    const claude = join(root, 'claude')
    const codexPlugin = join(root, 'codex/plugins/superpowers')
    mkdirSync(project)
    mkdirSync(join(claude, 'plugins'), { recursive: true })
    mkdirSync(join(codexPlugin, '.codex-plugin'), { recursive: true })
    writeFileSync(
      join(codexPlugin, '.codex-plugin/plugin.json'),
      JSON.stringify({ name: 'superpowers', version: '7.0.1' })
    )
    const read = `cat ${codexPlugin}/skills/subagent-driven-development/SKILL.md`
    const codexHome = join(root, 'codex')
    expect(superpowersVersion('exec_command', { cmd: read }, project, claude, codexHome)).toBe('7.0.1')
    // A Superpowers folder outside the project and the hosts' own folders is never read.
    expect(superpowersVersion('exec_command', { cmd: read }, project, claude, join(root, 'elsewhere'))).toBeUndefined()
    // A skill of another plugin, or a manifest that is not Superpowers', gives no version.
    expect(
      superpowersVersion('Bash', { command: `cat ${root}/other/skills/x/SKILL.md` }, project, claude)
    ).toBeUndefined()
    writeFileSync(join(codexPlugin, '.codex-plugin/plugin.json'), JSON.stringify({ name: 'other', version: '1.0.0' }))
    expect(superpowersVersion('exec_command', { cmd: read }, project, claude, codexHome)).toBeUndefined()

    const entry = (scope: string, version: string, projectPath?: string) => ({
      scope,
      version,
      installPath: '/x',
      ...(projectPath === undefined ? {} : { projectPath })
    })
    const installed = (entries: unknown[]) =>
      writeFileSync(
        join(claude, 'plugins/installed_plugins.json'),
        JSON.stringify({ version: 2, plugins: { 'superpowers@market': entries } })
      )
    const skill = { skill: 'superpowers:subagent-driven-development' }
    installed([entry('user', '6.3.0'), entry('local', '6.4.0', project)])
    expect(superpowersVersion('Skill', skill, project, claude)).toBe('6.4.0')
    installed([entry('user', '6.3.0'), entry('local', '6.4.0', join(root, 'elsewhere'))])
    expect(superpowersVersion('Skill', skill, project, claude)).toBe('6.3.0')
    expect(superpowersVersion('Skill', { skill: 'caveman:caveman' }, project, claude)).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
