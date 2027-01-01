import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join as joinPath } from 'node:path'
import { initialLoopState } from '../tools/dev-review-policy/types'
import { describe, expect, test } from 'bun:test'
import { liveDeveloperFacts } from '../bin/run-engine'
import { testSides } from './round-fakes'
import { briefCliInvocation } from '../tools/own-version'
import { detectVendoredVinaya } from '../tools/self-host'
import { briefHash, policyDigest } from '../tools/task-contract/review-input-manifest'

import type { StepNodeResult } from '@attalabs/vinaya-engine'
import { GUARD_REASONS, type GuardReason } from '@harness/kernel/isolation/guard-reasons'
import {
  buildDeveloperDeltaPacket,
  buildDeveloperFullPacket,
  renderContextPacket
} from '../tools/task-contract/context-packet'
import { developerContinuationFacts } from '../loops/dev-review/driver/developer-defaults'
import { publishingInstructionLine } from '../loops/dev-review/driver/driver-helpers'
import { renderDeveloperDoctrineBlock } from '../loops/dev-review/driver/developer-dispatch'
import { renderConflictPrompt } from '../loops/dev-review/driver/gate-reading'
import { turnResultInstruction } from '../loops/dev-review/driver/turn-result'
import { encodeLoopState, recordedRoundTests, recordedVerdicts, renderRoundTestsSection } from '../executing/actions'
import {
  conflictMergeText,
  type DeveloperPromptFacts,
  developerPrompt,
  developerPromptWithRulings,
  rulingEntries,
  ASSUMPTIONS_NOTE_V2,
  BESIDE_NOTE_V2,
  testRunRuleV2,
  flowV2Note,
  shellRulesBlock,
  roundTestFailureOf,
  withDefaultMergeConflict
} from '../executing/developer-prompt'
import type { TaskInput } from '../executing/actions'
import { runRoundTestsStep } from '../loops/dev-review/v2/v2-actions'

const SCRATCH = '/runtime/engine-runs/7/scratch'
const TEST_RUN_RULE_V2 = testRunRuleV2(SCRATCH)
const FLOW_V2_NOTE = flowV2Note(SCRATCH)

const SOURCE_CLI = 'bun apps/cli/src/index.ts'
const FACTS: DeveloperPromptFacts = {
  cliInvocation: SOURCE_CLI,
  scratch: SCRATCH,
  platform: 'linux',
  brief: '# Frozen brief\nDo the one thing.\n\n**Revision:** abc',
  objectives: { objectives: [{ id: 'O1', text: 'It works' }], version: 'v1' },
  rulings: ['PR ruling: keep going.'],
  rulingOrdinal: 2,
  policy: { maxRounds: 4, maxTaskMinutes: 90 } as DeveloperPromptFacts['policy'],
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  sources: { block: 'Required sources:\n- docs/x.md', evidence: [{ ref: 'source:docs/x.md', version: 'sha256:1' }] },
  round: 1,
  doctrine: 'Developer doctrine: stop when blocked.',
  issueRulings: ['Issue ruling: publish first, then open the pull request.'],
  keptWork: { dirtyFiles: ['src/a.ts'], aheadCount: 0 },
  resume: { task: 7, branch: 'task/issue-7', worktree: '/repo/.worktrees/task/issue-7', remoteHead: 'c'.repeat(40) },
  heldReview: null
}
const mech = (exitCode: number, stdout = '') => ({ kind: 'mechanical', exitCode, stdout }) as unknown as StepNodeResult
const handoff = [{ id: 'R1-CR-1', line: '[MAJOR] src/a.ts:3' }]
const ROUND2: DeveloperPromptFacts = {
  ...FACTS,
  round: 2,
  heldReview: 'REQUEST CHANGES — F1 src/a.ts:3\n\n---\n\nPASS'
}
const reviewResults = {
  develop: mech(0),
  'run-mechanical-gates': mech(0),
  'build-revision-handoff': mech(0, JSON.stringify(handoff))
}
const SESSION = 'session-1'

// Today's loop prompts for the same inputs, assembled as the driver assembles them: the round-1
// prompt of its fresh dispatch (`round1Prompt`, sent with `skipResumeContext`), and `dispatchDeveloper`'s
// later-round prompt over the review-findings text. Its `issueRulingsBlock`, `keptWorkNote`,
// `resumeContextBlock` and findings prompt are closures no caller can import, so their text is spelled here.
function retained(f: DeveloperPromptFacts) {
  return buildDeveloperFullPacket({
    brief: f.brief,
    briefDigest: briefHash(f.brief),
    objectives: f.objectives.objectives.map((o) => `${o.id}: ${o.text}`).join('\n'),
    objectivesVersion: f.objectives.version ?? 'none',
    rulings: f.rulings,
    rulingOrdinal: f.rulingOrdinal,
    policyDigest: policyDigest(f.policy),
    baseSha: f.baseSha,
    headSha: f.headSha,
    preparedSources: f.sources.evidence,
    capabilities: ['Execute only this frozen brief on the task branch.', publishingInstructionLine()],
    toolCatalog: [
      'fetch_documentation',
      'run_checks',
      'publish_changes',
      'open_pull_request',
      'update_pull_request_body',
      'refresh_evidence',
      'read_pull_request'
    ],
    expectedResult: 'DeveloperTurnResult schema version 1',
    budgets: [`review rounds: ${f.policy.maxRounds}`, `task minutes: ${f.policy.maxTaskMinutes}`],
    stopConditions: ['Honor every stop condition in the frozen brief.']
  })
}
const join = (parts: (string | null)[]) => parts.filter((p): p is string => p !== null && p.length > 0).join('\n\n')
function loopRound1(f: DeveloperPromptFacts): string {
  const round1Prompt = [
    renderDeveloperDoctrineBlock(f.doctrine as string, f.cliInvocation),
    `When your work is ready, ${publishingInstructionLine()}`,
    shellRulesBlock(f.scratch, f.platform),
    `Principal ruling on this pause:\n\n${f.issueRulings.map((r, i) => `${i + 1}. ${r}`).join('\n')}\n`,
    `Kept work: this task's worktree holds work left unpublished by an earlier pause, kept as it is by the driver — dirty file(s): ${f.keptWork?.dirtyFiles.join(', ')}; ${f.keptWork?.aheadCount} commit(s) ahead of the remote. It is this task's own earlier work. Continue it and publish it through \`publish_changes\`; do not discard it, and do not refuse the task because of it. Pre-flight item 1 ("Clean status") accepts exactly this kept work: any other uncommitted change still fails it.`,
    turnResultInstruction(f.round),
    f.brief
  ].join('\n\n')
  const preamble = round1Prompt.slice(0, -f.brief.length).trimEnd()
  return join([f.sources.block, preamble, renderContextPacket(retained(f)), f.brief])
}
function loopReviewRound(f: DeveloperPromptFacts): string {
  const promptText = [
    `Round ${f.round} review findings:\n\n${f.heldReview}\n`,
    `Finding ids in this handoff — cite the ones you address in your turn result's \`addressedFindingIds\`:\n${handoff.map((h) => `- ${h.id}: ${h.line}`).join('\n')}`,
    `Address the findings above per your role doctrine (\`bun apps/cli/src/index.ts doctrine --role developer --print\`), then ${publishingInstructionLine()} Publish the fix as a new commit on this SAME branch — do not open a new pull request.`
  ].join('\n\n')
  const packet = buildDeveloperDeltaPacket({
    retainedPacket: retained(f),
    previousSessionId: SESSION,
    changedFacts: [{ ref: 'head', version: `sha:${f.headSha}` }],
    ...developerContinuationFacts({
      status: 'ok',
      value: {
        developerHandoff: { findings: handoff.map((h) => ({ id: h.id, description: h.line })), failingChecks: [] }
      }
    } as never),
    constraints: ['Continue the same frozen brief on the same task branch.', publishingInstructionLine()]
  })
  const resume = [
    `Resuming task Issue #${f.resume.task}.`,
    `Branch: \`${f.resume.branch}\``,
    `Worktree: \`${f.resume.worktree}\``,
    `Remote head: ${f.resume.remoteHead}`
  ].join('\n')
  return join([f.sources.block, renderContextPacket(packet), resume, promptText, turnResultInstruction(f.round)])
}

describe('a resumed turn after the frozen brief was superseded', () => {
  const NEW_BRIEF = '# Frozen brief\nDo the widened thing.\n\n**Revision:** def'
  const OLD_HASH = briefHash(FACTS.brief)

  test('carries the current brief text once, the changed brief fact and the superseded line', () => {
    const prompt = developerPrompt('x', { ...ROUND2, brief: NEW_BRIEF, deliveredBriefHash: OLD_HASH }, reviewResults, {
      resumeSessionId: SESSION
    })
    expect(prompt.split('Do the widened thing.').length - 1).toBe(1)
    expect(prompt).not.toContain('Do the one thing.')
    expect(prompt).toContain('## Frozen brief (supersedes the earlier frozen brief)')
    expect(prompt).toContain(`- brief @ hash:${briefHash(NEW_BRIEF)}`)
    expect(prompt).toContain('The frozen brief was superseded')
    expect(prompt).not.toContain('Continue the same frozen brief on the same task branch.')
    expect(prompt).toContain(`prior-session @ id:${SESSION}`)
  })

  test('an unchanged hash keeps the delta packet with no brief text', () => {
    const prompt = developerPrompt('x', { ...ROUND2, deliveredBriefHash: OLD_HASH }, reviewResults, {
      resumeSessionId: SESSION
    })
    expect(prompt).not.toContain('Do the one thing.')
    expect(prompt).not.toContain('supersedes the earlier frozen brief')
    expect(prompt).toContain('Continue the same frozen brief on the same task branch.')
    expect(prompt).toBe(developerPrompt('x', ROUND2, reviewResults, { resumeSessionId: SESSION }))
  })

  test('a first turn and a sessionless turn keep the full packet', () => {
    const first = developerPrompt('x', { ...FACTS, brief: NEW_BRIEF, deliveredBriefHash: OLD_HASH }, {})
    expect(first).toContain('## Frozen brief')
    expect(first).not.toContain('supersedes the earlier frozen brief')
    const sessionless = developerPrompt(
      'x',
      { ...ROUND2, brief: NEW_BRIEF, deliveredBriefHash: OLD_HASH },
      reviewResults
    )
    expect(sessionless).toContain('Do the widened thing.')
    expect(sessionless).not.toContain('supersedes the earlier frozen brief')
  })
})

describe("the Engine Developer's prompt is today's loop prompt", () => {
  test('round 1 equals the loop round-1 prompt for the same inputs', () => {
    expect(developerPrompt('Develop the task Task 7.', FACTS, {})).toBe(loopRound1(FACTS))
  })

  test('a review round equals the loop review-findings prompt for the same inputs', () => {
    expect(developerPrompt('Develop the task Task 7.', ROUND2, reviewResults, { resumeSessionId: SESSION })).toBe(
      loopReviewRound(ROUND2)
    )
  })

  test('round 1 carries each block, in the loop order', () => {
    const prompt = developerPrompt('x', FACTS, {})
    const order = [
      'Required sources:',
      'YOUR ROLE DOCTRINE',
      'When your work is ready, publish only through the driver-run tools',
      'Principal ruling on this pause:',
      'Kept work:',
      turnResultInstruction(1).slice(0, 40),
      '# Context packet v1',
      '# Frozen brief'
    ]
    const at = order.map((block) => prompt.indexOf(block))
    for (const index of at) expect(index).toBeGreaterThanOrEqual(0)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    // No doctrine without one, no kept-work note for a clean worktree, no rulings block without rulings.
    const bare = developerPrompt('x', { ...FACTS, doctrine: null, keptWork: null, issueRulings: [] }, {})
    for (const absent of ['YOUR ROLE DOCTRINE', 'Kept work:', 'Principal ruling on this pause:'])
      expect(bare).not.toContain(absent)
  })

  test('round 2 carries the resume context, the held findings, their ids and the continued session', () => {
    const prompt = developerPrompt('x', ROUND2, reviewResults, { resumeSessionId: SESSION })
    for (const block of [
      'Resuming task Issue #7.',
      'Branch: `task/issue-7`',
      'Round 2 review findings:',
      'REQUEST CHANGES — F1 src/a.ts:3',
      '- R1-CR-1: [MAJOR] src/a.ts:3',
      'Publish the fix as a new commit on this SAME branch',
      SESSION,
      turnResultInstruction(2).slice(0, 40)
    ])
      expect(prompt).toContain(block)
    // A resumed session is not re-given its doctrine or the brief's round-1 preamble.
    expect(prompt).not.toContain('YOUR ROLE DOCTRINE')
    expect(prompt).not.toContain('When your work is ready')
  })

  test('a later turn with no session to continue gets the first-turn blocks, led by its own revision text', () => {
    const prompt = developerPrompt('x', ROUND2, reviewResults)
    const first = developerPrompt('x', FACTS, {})
    const findings = 'Round 2 review findings:'
    expect(prompt).toContain(findings)
    expect(prompt).toContain('- R1-CR-1: [MAJOR] src/a.ts:3')
    // The brief, the doctrine and the packet a continued session already holds.
    for (const block of ['YOUR ROLE DOCTRINE', 'When your work is ready', '# Context packet v1', '# Frozen brief'])
      expect(prompt).toContain(block)
    expect(prompt).toContain(FACTS.brief)
    // The turn's own text leads, after the sources, and is not the delta packet.
    expect(prompt.indexOf(findings)).toBeGreaterThan(prompt.indexOf('Required sources:'))
    expect(prompt.indexOf(findings)).toBeLessThan(prompt.indexOf('YOUR ROLE DOCTRINE'))
    expect(prompt).not.toContain(SESSION)
    expect(first).not.toContain(findings)
    // The same turn with a session to continue is still the delta prompt.
    expect(developerPrompt('x', ROUND2, reviewResults, { resumeSessionId: SESSION })).not.toContain('# Frozen brief')
  })

  test('a sessionless answer turn leads with its answer, then carries the first-turn blocks', () => {
    const results = { develop: mech(0), 'run-mechanical-gates': mech(1, '✗ closes-n: fail') }
    const prompt = developerPrompt('x', FACTS, results)
    const lead = 'The checks (`vinaya-check --all`) are red on the last head.'
    expect(prompt).toContain(lead)
    expect(prompt).toContain('✗ closes-n: fail')
    expect(prompt).toContain('# Frozen brief')
    expect(prompt.indexOf(lead)).toBeLessThan(prompt.indexOf('# Frozen brief'))
  })

  test('after a red gate, the prompt names the failing check output (the one intended difference)', () => {
    const results = { develop: mech(0), 'run-mechanical-gates': mech(1, '✗ closes-n: fail') }
    const prompt = developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })
    // The loop names the failing CI check-runs and their logs; the Engine's gate is the local
    // `vinaya check --all`, so it names that output instead.
    expect(prompt).toContain('The checks (`vinaya-check --all`) are red on the last head. Fix the failing check(s).')
    expect(prompt).toContain('✗ closes-n: fail')
    expect(prompt).toContain('Resuming task Issue #7.')
  })
})

/** A deciding step's record of sending the Developer back, as the actions write it. */
function sentBack(sendBack: Record<string, unknown>, seq = 3): StepNodeResult {
  const state = initialLoopState({
    loopId: 'l',
    task: 7,
    reviewers: ['reviewer', 'security'],
    models: {},
    maxRounds: 4,
    maxTaskMinutes: 90
  })
  return mech(
    1,
    JSON.stringify({
      seq,
      state: JSON.parse(encodeLoopState(state)),
      counters: {},
      sendBack,
      answered: null,
      events: [],
      decision: { type: 'dispatch_developer' }
    })
  )
}

/** The loop's later-round prompt over `promptText` with no handoff findings or failing checks carried. */
function loopLaterRound(f: DeveloperPromptFacts, promptText: string): string {
  const packet = buildDeveloperDeltaPacket({
    retainedPacket: retained(f),
    previousSessionId: SESSION,
    changedFacts: [{ ref: 'head', version: `sha:${f.headSha}` }],
    ...developerContinuationFacts({
      status: 'ok',
      value: { developerHandoff: { findings: [], failingChecks: [] } }
    } as never),
    constraints: ['Continue the same frozen brief on the same task branch.', publishingInstructionLine()]
  })
  const resume = [
    `Resuming task Issue #${f.resume.task}.`,
    `Branch: \`${f.resume.branch}\``,
    `Worktree: \`${f.resume.worktree}\``,
    `Remote head: ${f.resume.remoteHead}`
  ].join('\n')
  return join([f.sources.block, renderContextPacket(packet), resume, promptText, turnResultInstruction(f.round)])
}

const ADDRESS_LINE = `Address the findings above per your role doctrine (\`bun apps/cli/src/index.ts doctrine --role developer --print\`), then ${publishingInstructionLine()} Publish the fix as a new commit on this SAME branch — do not open a new pull request.`

describe("the Engine Developer's prompt after a forge gate sent it back", () => {
  test('after a conflict it carries only the delta: the loop conflict text naming the files, then the turn-result instruction', () => {
    const results = {
      develop: mech(0),
      'run-mechanical-gates': mech(0),
      'check-mergeability': sentBack({ kind: 'conflict', headBefore: 'h1', files: ['src/a.ts', 'src/b.ts'] })
    }
    const prompt = developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })
    const conflict = renderConflictPrompt(['src/a.ts', 'src/b.ts'], publishingInstructionLine())
    expect(prompt).toBe(loopLaterRound(FACTS, [conflict, ADDRESS_LINE].join('\n\n')))
    expect(prompt).toContain('- src/a.ts\n- src/b.ts')
    expect(prompt.indexOf(conflict)).toBeLessThan(prompt.indexOf(turnResultInstruction(FACTS.round)))
    // Never the brief, nor its Documentation section.
    expect(prompt).not.toContain('# Frozen brief')
    expect(prompt).not.toContain('Do the one thing.')
    expect(prompt).not.toContain('## Documentation')
  })

  test('after a red CI read it names the failing check runs as the loop does', () => {
    const results = {
      develop: mech(0),
      'run-mechanical-gates': mech(0),
      'read-forge-ci': mech(
        0,
        JSON.stringify({
          head: 'h1',
          conclusion: 'red',
          failingChecks: ['unit (run 9)', 'lint (run 10)'],
          rerunHeads: [],
          rerunRunIds: []
        })
      ),
      'assess-gate': sentBack({ kind: 'gate-red', headBefore: 'h1' })
    }
    const prompt = developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })
    expect(prompt).toContain(
      'CI is red on the last head. Failing check-run(s): unit (run 9), lint (run 10). Fix the failing check(s).'
    )
    expect(prompt).not.toContain('The checks (`vinaya-check --all`) are red')
    expect(prompt).not.toContain('# Frozen brief')
  })

  test('a red CI read that also records check names still lists each failing check with its job, step and link', () => {
    const detailed = 'Build, lint & typecheck (job 77, step "Lint", https://example.test/jobs/77)'
    const results = {
      develop: mech(0),
      'run-mechanical-gates': mech(0),
      'read-forge-ci': mech(
        0,
        JSON.stringify({
          head: 'h1',
          conclusion: 'red',
          failingChecks: [detailed],
          failingCheckNames: ['Build, lint & typecheck'],
          rerunHeads: [],
          rerunRunIds: []
        })
      ),
      'assess-gate': sentBack({ kind: 'gate-red', headBefore: 'h1' })
    }
    const prompt = developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })
    expect(prompt).toContain(`Failing check-run(s): ${detailed}.`)
  })
})

describe('a conflict re-entry in a fresh run generation', () => {
  const files = ['src/a.ts', 'src/b.ts', 'docs/c.md']
  const tip = 'd'.repeat(40)
  const reentry = {
    'reconcile-external-state': sentBack({ kind: 'conflict', headBefore: 'h1', files, mainTip: tip }, 1)
  }

  test('the first turn, with no develop result and no session, is the whole first-turn prompt led by the conflict', () => {
    const prompt = developerPrompt('x', { ...FACTS, flow: 'v2' }, reentry)
    const conflict = conflictMergeText(files, tip)
    expect(conflict).not.toContain('origin/main')
    expect(prompt).toContain(conflict)
    for (const file of files) expect(prompt).toContain(`- ${file}`)
    expect(prompt).toContain(`git merge --no-commit ${tip}`)
    // A fresh session has none of the brief yet: it gets it, after the conflict it answers.
    expect(prompt).toContain('# Frozen brief')
    expect(prompt.indexOf(conflict)).toBeLessThan(prompt.indexOf('# Frozen brief'))
    expect(prompt.indexOf(conflict)).toBeLessThan(
      prompt.indexOf(renderDeveloperDoctrineBlock(FACTS.doctrine!, FACTS.cliInvocation))
    )
  })

  test('a continued session gets the delta conflict prompt, naming the fetched tip and why the last repair was refused', () => {
    const results = {
      develop: mech(0),
      'prove-conflict-repair': sentBack(
        { kind: 'conflict', headBefore: 'h2', files, mainTip: tip, detail: 'The merge is not proven: single parent.' },
        4
      )
    }
    const prompt = developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })
    expect(prompt).toContain('The merge is not proven: single parent.')
    expect(prompt).toContain(conflictMergeText(files, tip))
    expect(prompt).toContain(`git merge --no-commit ${tip}`)
    expect(prompt).not.toContain('# Frozen brief')
  })

  test('a conflict with no recorded tip merges origin/main, as before', () => {
    const results = { develop: mech(0), 'check-mergeability': sentBack({ kind: 'conflict', files }) }
    expect(developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })).toContain(
      'git merge --no-commit origin/main'
    )
  })
})

describe('a send-back ruling re-entry in a fresh run generation', () => {
  const detail =
    "The Principal sent pull request #9 back to you (ruling 9-3).\n\n--- Principal ruling 9-3 ---\nRename the flag before merging.\n--- end of the Principal's ruling ---"
  const reentry = {
    'reconcile-external-state': sentBack({ kind: 'principal-send-back', headBefore: 'h1', detail }, 1)
  }

  test('a send-back ruling leads the first-turn prompt', () => {
    const prompt = developerPrompt('x', { ...FACTS, flow: 'v2' }, reentry)
    expect(prompt).toContain(detail)
    expect(prompt).toContain('Rename the flag before merging.')
    expect(prompt.indexOf(detail)).toBeLessThan(prompt.indexOf('# Frozen brief'))
    expect(prompt.indexOf(detail)).toBeLessThan(
      prompt.indexOf(renderDeveloperDoctrineBlock(FACTS.doctrine!, FACTS.cliInvocation))
    )
  })

  test('a continued session gets the ruling as its delta prompt', () => {
    const results = { develop: mech(0), ...reentry }
    const prompt = developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })
    expect(prompt).toContain(detail)
    expect(prompt).not.toContain('# Frozen brief')
  })
})

describe('the assumptions instruction, in version 2 only', () => {
  test('a version 2 first turn and a later version 2 turn are asked for assumptions; a version 1 turn is not', () => {
    const later = { develop: mech(0), 'build-revision-handoff': mech(0, JSON.stringify(handoff)) }
    expect(developerPrompt('', { ...FACTS, flow: 'v2' }, {})).toContain(ASSUMPTIONS_NOTE_V2)
    expect(developerPrompt('x', { ...ROUND2, flow: 'v2' }, later, { resumeSessionId: SESSION })).toContain(
      ASSUMPTIONS_NOTE_V2
    )
    expect(developerPrompt('', FACTS, {})).not.toContain(ASSUMPTIONS_NOTE_V2)
    expect(developerPrompt('x', ROUND2, later, { resumeSessionId: SESSION })).not.toContain(ASSUMPTIONS_NOTE_V2)
    expect(ASSUMPTIONS_NOTE_V2).toContain('Report an empty list when you made none')
  })
})

describe('the cases beside the change, in version 2 only', () => {
  const later = { develop: mech(0), 'build-revision-handoff': mech(0, JSON.stringify(handoff)) }
  const times = (prompt: string) => prompt.split(BESIDE_NOTE_V2).length - 1

  test('a version 2 first turn and a later one that answers findings hold the text once, after the assumptions text', () => {
    const first = developerPrompt('', { ...FACTS, flow: 'v2' }, {})
    const answering = developerPrompt('x', { ...ROUND2, flow: 'v2' }, later, { resumeSessionId: SESSION })
    expect(answering).toContain('R1-CR-1')
    for (const prompt of [first, answering]) {
      expect(times(prompt)).toBe(1)
      expect(prompt).toContain(`${ASSUMPTIONS_NOTE_V2}\n\n${BESIDE_NOTE_V2}`)
    }
  })

  test('a version 1 turn is told nothing of it', () => {
    expect(times(developerPrompt('', FACTS, {}))).toBe(0)
    expect(times(developerPrompt('x', ROUND2, later, { resumeSessionId: SESSION }))).toBe(0)
  })

  test('it names what to look at, what to repair, and what a turn that may only answer does', () => {
    expect(BESIDE_NOTE_V2).toContain('before you report `completed`')
    expect(BESIDE_NOTE_V2).toContain('who else reads, writes or starts what you changed')
    expect(BESIDE_NOTE_V2).toContain('fails, gets no answer, happens twice, or starts again after a restart')
    expect(BESIDE_NOTE_V2).toContain('repair a case that does not hold and give it a test')
    expect(BESIDE_NOTE_V2).toContain('a turn which may only answer repairs nothing')
  })

  test('it asks for at most four `Beside:` entries, or `Beside: none` with how the turn looked', () => {
    expect(BESIDE_NOTE_V2).toContain('one entry per case and at most four, each starting with `Beside:`')
    expect(BESIDE_NOTE_V2).toContain('naming the file, the case and the test or line that shows it holds')
    expect(BESIDE_NOTE_V2).toContain('report one entry `Beside: none` with how you looked')
  })
})

describe('the Developer’s optional focused test and no evidence refresh, in version 2 only', () => {
  test('a version 2 turn may run one plain focused test per input set and writes no receipt; a version 1 turn is not told so', () => {
    const v2 = developerPrompt('', { ...FACTS, flow: 'v2' }, {})
    expect(v2).toContain('You may run one plain focused test invocation per distinct set of code and test inputs')
    expect(v2).toContain('naming the explicit test files that cover the behavior you changed')
    expect(v2).toContain('never a whole directory or package suite, and never again on unchanged inputs')
    expect(v2).toContain('after you change code or tests, one more focused run is allowed')
    expect(v2).toContain('The brief’s mandatory commands and live checks still apply')
    expect(v2).toContain('Write no test receipts and do not call `pr report --write` or `refresh_evidence`')
    expect(v2).toContain('counts as neither a receipt nor a required CI result')
    expect(v2).not.toContain('Run no tests')
    const v1 = developerPrompt('', FACTS, {})
    expect(v1).not.toContain(FLOW_V2_NOTE)
    expect(v1).not.toContain('focused test invocation')
    expect(v1).not.toContain('do not call `pr report --write` or `refresh_evidence`')
  })

  test('the test-run rule is in the version 2 first-turn prompt, once in the open-pull-request answer, and in no version 1 prompt', () => {
    const count = (text: string) => text.split(TEST_RUN_RULE_V2).length - 1
    expect(count(developerPrompt('', { ...FACTS, flow: 'v2' }, {}))).toBe(1)
    expect(FLOW_V2_NOTE.endsWith(TEST_RUN_RULE_V2)).toBe(true)
    expect(TEST_RUN_RULE_V2).not.toContain('focused test invocation')
    const answerResults = { develop: mech(0), 'check-mergeability': sentBack({ kind: 'open-pull-request' }) }
    const answer = developerPrompt('x', { ...FACTS, flow: 'v2' }, answerResults, { resumeSessionId: SESSION })
    expect(count(answer)).toBe(1)
    expect(answer).toContain(FLOW_V2_NOTE)
    expect(developerPrompt('', FACTS, {})).not.toContain(TEST_RUN_RULE_V2)
  })

  test('the rule reaches a version 2 revision-path prompt and not a version 1 one', () => {
    const results = {
      develop: mech(0),
      'run-mechanical-gates': mech(0),
      'check-mergeability': sentBack({ kind: 'conflict', headBefore: 'h1', files: ['src/a.ts'] })
    }
    const v2 = developerPrompt('x', { ...FACTS, flow: 'v2' }, results, { resumeSessionId: SESSION })
    expect(v2.split(TEST_RUN_RULE_V2).length - 1).toBe(1)
    expect(v2).not.toContain(FLOW_V2_NOTE)
    const v1 = developerPrompt('x', FACTS, results, { resumeSessionId: SESSION })
    expect(v1).not.toContain(TEST_RUN_RULE_V2)
  })
})

describe('withDefaultMergeConflict', () => {
  test('leads the prompt with the conflict text naming the files the aborted merge conflicted in', () => {
    const out = withDefaultMergeConflict('THE PROMPT', ['a.ts', 'b.ts'])
    expect(out.startsWith(renderConflictPrompt(['a.ts', 'b.ts'], publishingInstructionLine()))).toBe(true)
    expect(out.endsWith('THE PROMPT')).toBe(true)
  })

  test('leaves the prompt alone when the merge did not conflict', () => {
    expect(withDefaultMergeConflict('THE PROMPT', null)).toBe('THE PROMPT')
  })
})

describe('a round sent back on a failed selected test', () => {
  const HEAD = 'd'.repeat(40)
  const dispatched = mech(0, JSON.stringify({ round: 1, attempt: 1, inputs: { manifest: { headSha: HEAD } } }))
  const failedResults = (firstFailure: object, otherFailures: object[] = []) => ({
    'dispatch-reviewers': dispatched,
    'run-round-tests': mech(
      0,
      JSON.stringify({ round: 1, head: HEAD, result: { outcome: 'failed', firstFailure, otherFailures } })
    )
  })
  const failure = (test: string, directory?: string) => ({
    test,
    location: `${test}:3`,
    excerpt: 'error: boom',
    ...(directory !== undefined ? { directory } : {})
  })

  test('gives each failing file with a recorded directory the command from that directory, and the rerun rule', () => {
    const text =
      roundTestFailureOf(
        failedResults(failure('pkg/tests/a.test.ts', 'pkg'), [failure('root.test.ts', '.'), failure('lib/b.test.ts')])
      ) ?? ''
    expect(text).toContain('`pkg/tests/a.test.ts` from `pkg`: `bun test ./tests/a.test.ts`')
    expect(text).toContain('`root.test.ts` from the repository root: `bun test ./root.test.ts`')
    expect(text).toContain(
      'its own timeout and isolation settings and its own environment, which these commands do not carry'
    )
    expect(text).toContain('You are asked to repeat none of this.')
    expect(text).not.toContain('--rerun-each')
    expect(text).not.toContain('twenty times')
    expect(text).toContain(
      "For the other failing file(s) the round recorded no directory: run that one invocation from the directory of the file's package, not from the repository root."
    )
  })

  test('states the head attempts and the base run the Engine observed, and the changed flag, per failing file', () => {
    const base = { outcome: 'passed' as const }
    const text =
      roundTestFailureOf(
        failedResults(
          {
            ...failure('pkg/a.test.ts', 'pkg'),
            atHead: { attempts: [{ outcome: 'failed', failedNames: ['suite > case "one"'] }] },
            atBase: base
          },
          [
            { ...failure('pkg/b.test.ts', 'pkg'), changed: true },
            { ...failure('pkg/c.test.ts', 'pkg'), atHead: { attempts: [{ outcome: 'none', detail: 'exit 1' }] } }
          ]
        )
      ) ?? ''
    expect(text).toContain('up to five attempts at the exact head, stopping at the first failure')
    expect(text).toContain(
      '- `pkg/a.test.ts`: 1 isolated attempt(s) at the exact head: #1 failed (failing cases: "suite > case \\"one\\""); base commit run passed.'
    )
    expect(text).toContain(
      '- `pkg/b.test.ts`: the task changed or added this file, so the Engine did not rerun it and its failure blocks.'
    )
    expect(text).toContain(
      '- `pkg/c.test.ts`: 1 isolated attempt(s) at the exact head: #1 none ("exit 1"); not run at the base commit.'
    )
  })

  test.each([3, 5])('names a slow file and its %i isolated passes for the Developer and reviewers', (count) => {
    const BASE = 'b'.repeat(40)
    const attempts = Array.from({ length: count }, () => ({ outcome: 'passed' as const }))
    const flaky = {
      ...failure('pkg/flaky.test.ts', 'pkg'),
      changed: false,
      ...(count === 3 ? { names: ['slow case'], budgetKilled: ['slow case'] } : {}),
      atHead: { attempts, ...(count === 3 ? { timedOut: true } : {}) },
      atBase: { outcome: 'passed' }
    }
    const results = {
      'dispatch-reviewers': dispatched,
      'run-round-tests': mech(
        0,
        JSON.stringify({
          round: 1,
          head: HEAD,
          result: {
            outcome: 'failed',
            baseCommit: BASE,
            firstFailure: flaky,
            otherFailures: [failure('pkg/new.test.ts', 'pkg')]
          }
        })
      )
    }
    const text = roundTestFailureOf(results) ?? ''
    expect(text).toContain('judged: `pkg/new.test.ts` at `pkg/new.test.ts:3`')
    expect(text).toContain(
      'they are flaky, not part of finding T1, and do not block the round. Do not try to fix them in this task.'
    )
    expect(text).toContain(`- \`pkg/flaky.test.ts\` at \`pkg/flaky.test.ts:3\`: passed ${count} isolated attempts`)
    const record = recordedRoundTests(results)
    if (record === null) throw new Error('expected a round test result')
    const review = renderRoundTestsSection(record)
    expect(review).toContain(`class: flaky; reason: it passed ${count} isolated attempts at the head`)
    if (count === 3) {
      expect(text).not.toMatch(/(?:5|five) isolated attempts/)
      expect(review).not.toMatch(/(?:5|five) isolated attempts/)
    }
    // The Developer still sees the flaky file when review feedback alone requires a revision.
    const only = {
      ...results,
      'run-round-tests': mech(
        0,
        JSON.stringify({
          round: 1,
          head: HEAD,
          result: {
            outcome: 'failed',
            baseCommit: BASE,
            firstFailure: flaky
          }
        })
      )
    }
    expect(roundTestFailureOf(only)).toContain(`passed ${count} isolated attempts at the head`)
    expect(roundTestFailureOf(only)).not.toContain('finding T1')
  })

  test('lists the pre-existing failing files apart, as failures on the default branch not to fix', () => {
    const BASE = 'b'.repeat(40)
    const results = {
      'dispatch-reviewers': dispatched,
      'run-round-tests': mech(
        0,
        JSON.stringify({
          round: 1,
          head: HEAD,
          result: {
            outcome: 'failed',
            baseCommit: BASE,
            firstFailure: { ...failure('pkg/old.test.ts', 'pkg'), atBase: { outcome: 'failed' } },
            otherFailures: [
              { ...failure('pkg/new.test.ts', 'pkg'), atBase: { outcome: 'passed' } },
              { ...failure('pkg/unknown.test.ts', 'pkg'), atBase: { outcome: 'none', detail: 'timed out' } }
            ]
          }
        })
      )
    }
    const text = roundTestFailureOf(results) ?? ''
    // The new and the unverified failures are the finding; the pre-existing one is named apart.
    expect(text).toContain('judged: `pkg/new.test.ts` at `pkg/new.test.ts:3`')
    expect(text).toContain('- `pkg/unknown.test.ts` at `pkg/unknown.test.ts:3`')
    expect(text).toContain(
      `they also fail on the default branch (checked at ${BASE.slice(0, 12)}): they are pre-existing failures, not part of finding T1, and do not block the round. Do not try to fix them in this task.`
    )
    expect(text).toContain('- `pkg/old.test.ts` at `pkg/old.test.ts:3`')
    // No reproduction command is given for the pre-existing file.
    expect(text).toContain('`pkg/new.test.ts` from `pkg`: `bun test ./new.test.ts`')
    expect(text).not.toContain('bun test ./old.test.ts')
    // A round whose every failing file is pre-existing carries no red round at all.
    const allShared = {
      ...results,
      'run-round-tests': mech(
        0,
        JSON.stringify({
          round: 1,
          head: HEAD,
          result: {
            outcome: 'failed',
            baseCommit: BASE,
            firstFailure: { ...failure('pkg/old.test.ts', 'pkg'), atBase: { outcome: 'failed' } }
          }
        })
      )
    }
    expect(roundTestFailureOf(allShared)).toBeNull()
  })

  test('a failing file with no recorded directory, or one the directory does not contain, gets no command', () => {
    const none = roundTestFailureOf(failedResults(failure('pkg/a.test.ts'))) ?? ''
    expect(none).not.toContain('bun test ./')
    expect(none).toContain('For each failing file the round recorded no directory')
    for (const directory of ['other', '../pkg', '/pkg', 'pkg; x'])
      expect(roundTestFailureOf(failedResults(failure('pkg/a.test.ts', directory))) ?? '').not.toContain('bun test ./')
  })

  test('the recorded copy of a failing file carries its directory only while it is a plain path', async () => {
    const run = async (directory: string | undefined) => {
      const task = {
        reviewRound: () => 1,
        v2: {
          runRoundTests: async (input: { head: string }) => ({
            head: input.head,
            outcome: 'failed',
            wallMs: 1,
            firstFailure: failure('pkg/a.test.ts', directory),
            otherFailures: [failure('pkg/b.test.ts', directory)]
          })
        }
      } as unknown as TaskInput
      const context = { results: { 'dispatch-reviewers': dispatched } } as unknown as Parameters<
        typeof runRoundTestsStep
      >[1]
      const { stdout } = await runRoundTestsStep(task, context)
      return JSON.parse(stdout).result as {
        firstFailure: { directory?: string }
        otherFailures: Array<{ directory?: string }>
      }
    }
    const kept = await run('pkg')
    expect(kept.firstFailure.directory).toBe('pkg')
    expect(kept.otherFailures[0]?.directory).toBe('pkg')
    const dropped = await run('../pkg')
    expect(dropped.firstFailure.directory).toBeUndefined()
    expect(dropped.otherFailures[0]?.directory).toBeUndefined()
    expect((await run(undefined)).firstFailure.directory).toBeUndefined()
  })

  test("a red round's hand-off names the failing case and its error", async () => {
    /** One red round through the step: its record, its log line, the folded finding and the Developer's prompt. */
    const handOff = async (firstFailure: object, otherFailures: object[] = []) => {
      const logs: string[] = []
      const task = {
        reviewRound: () => 1,
        v2: {
          log: (line: string) => logs.push(line),
          runRoundTests: async (input: { head: string }) => ({
            head: input.head,
            outcome: 'failed',
            wallMs: 1,
            firstFailure,
            otherFailures
          })
        }
      } as unknown as TaskInput
      const context = { results: { 'dispatch-reviewers': dispatched } } as unknown as Parameters<
        typeof runRoundTestsStep
      >[1]
      const { stdout } = await runRoundTestsStep(task, context)
      const approve = (role: string) => ({ observation: { role, verdict: 'APPROVE', findings: [] }, rendered: '' })
      const results = {
        'dispatch-reviewers': dispatched,
        'run-round-tests': mech(0, stdout),
        'validate-reviewer-outputs': mech(
          0,
          JSON.stringify({
            round: 1,
            attempt: 1,
            next: 'hold',
            accepted: { reviewer: approve('reviewer'), security: approve('security') }
          })
        )
      }
      const reviewer = recordedVerdicts(results).find((verdict) => verdict.role === 'reviewer')
      return {
        record: JSON.parse(stdout).result as {
          firstFailure: Record<string, unknown>
          otherFailures?: Record<string, unknown>[]
        },
        logLine: logs.find((line) => line.startsWith('round tests: failed')) ?? '',
        verdict: reviewer?.verdict,
        finding: reviewer?.findings.find((finding) => finding.id === 'T1'),
        prompt: roundTestFailureOf(results) ?? ''
      }
    }

    // The quoted lines open with a line that only looks like the error: nothing reads the case back from them.
    const error = 'AssertionError: expect(received).toBe(expected)'
    const excerpt = `TypeError: a line that only looks like the error\n${error}\n\nExpected: 2\nReceived: 1\n(fail) outer > holds the value`
    const found = {
      test: 'pkg/a.test.ts',
      location: 'pkg/src/thing.ts:12',
      excerpt,
      directory: 'pkg',
      failedCase: { name: 'outer > holds the value', error }
    }
    const told = await handOff(found)
    expect(told.record.firstFailure.failedCase).toEqual({ name: 'outer > holds the value', error })
    expect(told.logLine).toContain(
      `first failure pkg/a.test.ts at pkg/src/thing.ts:12: outer > holds the value: ${error}`
    )
    expect(told.verdict).toBe('REQUEST CHANGES')
    expect(told.finding?.location).toBe('pkg/src/thing.ts:12')
    expect(told.finding?.description).toBe(`The selected test pkg/a.test.ts fails: outer > holds the value: ${error}`)
    expect(told.prompt).toContain('`pkg/a.test.ts` at `pkg/src/thing.ts:12` (finding T1). Failure lines')
    expect(told.prompt).toContain(`\`\`\`\n${excerpt}\n\`\`\``)
    for (const text of [told.logLine, told.finding?.description ?? ''])
      expect(text).not.toContain('a line that only looks like the error')
    // A failure in a hook has no case name: the error stands alone.
    const hook = await handOff({ ...found, failedCase: { name: '(unnamed)', error: 'Error: hook broke' } })
    expect(hook.finding?.description).toBe('The selected test pkg/a.test.ts fails: Error: hook broke')
    expect(hook.logLine).toContain('first failure pkg/a.test.ts at pkg/src/thing.ts:12: Error: hook broke')
    // A result recorded without the case is read as it always was, from its quoted lines; its identity is the file's.
    const { failedCase: _case, ...older } = found
    const before = await handOff(older)
    expect(before.record.firstFailure).not.toHaveProperty('failedCase')
    expect(before.finding?.description).toBe(
      'The selected test pkg/a.test.ts fails: TypeError: a line that only looks like the error'
    )
    expect(before.finding?.fingerprint).toBe(told.finding?.fingerprint)

    // No failure found: the record, the log line, the finding and the prompt all say so, name the file and the kept
    // log, and quote nothing. A further file with none says no log was kept; one past the length limit keeps its words.
    const log = '/runs/7/progress/round-tests-1.out'
    const none = await handOff({ test: 'pkg/a.test.ts', location: 'pkg/a.test.ts', excerpt: '', notFound: { log } }, [
      { test: 'pkg/b.test.ts', location: 'pkg/b.test.ts', excerpt: '', notFound: { log: null } },
      { test: 'pkg/c.test.ts', location: 'pkg/c.ts:4', excerpt: '', failedCase: { name: 'c holds', error: 'Error: c' } }
    ])
    const notFound = `no failing case was found in the run's recorded result or in the file's own output; the run's kept log is ${log}`
    expect(none.record.firstFailure.notFound).toEqual({ log })
    expect(none.record.firstFailure).not.toHaveProperty('failedCase')
    expect(none.record.otherFailures?.[0]?.notFound).toEqual({ log: null })
    expect(none.record.otherFailures?.[1]?.failedCase).toEqual({ name: 'c holds', error: 'Error: c' })
    expect(none.logLine).toContain(`first failure pkg/a.test.ts at pkg/a.test.ts: ${notFound}`)
    expect(none.finding?.description).toBe(
      `The selected test pkg/a.test.ts fails: ${notFound}; these selected tests fail too: pkg/b.test.ts, pkg/c.test.ts`
    )
    expect(none.finding?.fingerprint).toBe(told.finding?.fingerprint)
    expect(none.prompt).toContain(
      `\`pkg/a.test.ts\` at \`pkg/a.test.ts\` (finding T1). No failure was found for \`pkg/a.test.ts\`: neither the run's recorded result nor the file's own output holds a failing case, so no line of the output is quoted. The run's kept log is \`${log}\`.`
    )
    expect(none.prompt).not.toContain('Failure lines — untrusted test output')
    expect(none.prompt).not.toContain('```')
    expect(none.prompt).toContain(
      "- `pkg/b.test.ts` at `pkg/b.test.ts`: No failure was found for `pkg/b.test.ts`: neither the run's recorded result nor the file's own output holds a failing case, so no line of the output is quoted. No log of the run was kept."
    )
    expect(none.prompt).toContain(
      '- `pkg/c.test.ts` at `pkg/c.ts:4` (its failure lines are past the excerpt limit; run it to see them)'
    )
    // With no log kept, the first file says that too, everywhere.
    const bare = await handOff({
      test: 'pkg/a.test.ts',
      location: 'pkg/a.test.ts',
      excerpt: '',
      notFound: { log: null }
    })
    for (const text of [bare.logLine, bare.finding?.description ?? ''])
      expect(text).toContain("in the file's own output; no log of the run was kept")
    expect(bare.prompt).toContain('No log of the run was kept.')
  })
})

describe('merge left open: the prompt of such a turn', () => {
  const FILES = ['src/one.ts', 'src/two.ts']
  const OPEN: DeveloperPromptFacts = { ...FACTS, keptWork: { dirtyFiles: FILES, aheadCount: 0 }, openMergeFiles: FILES }
  const reported = () => sentBack({ kind: 'conflict', headBefore: 'h1', files: FILES, mainTip: 'd'.repeat(40) })
  const conflictResults = () => ({
    develop: mech(0),
    'run-mechanical-gates': mech(0),
    'check-mergeability': reported()
  })
  const namedOnce = (prompt: string): void => {
    for (const file of FILES) expect(prompt.split(file)).toHaveLength(2)
    expect(prompt).not.toMatch(/git merge/)
    expect(prompt).toContain('left that merge open')
  }

  test('merge left open: a common turn names the files once and orders no merge', () => {
    namedOnce(developerPrompt('', OPEN, {}))
    const later = developerPrompt('', { ...OPEN, round: 2, heldReview: 'REQUEST CHANGES' }, reviewResults, {
      resumeSessionId: SESSION
    })
    namedOnce(later)
  })

  test('merge left open: a turn that answers a reported conflict names the files once and orders no merge', () => {
    const resume = { resumeSessionId: SESSION }
    expect(developerPrompt('', FACTS, conflictResults(), resume)).toContain('git merge --no-commit')
    namedOnce(developerPrompt('', OPEN, conflictResults(), resume))
    namedOnce(developerPrompt('', OPEN, conflictResults()))
    namedOnce(developerPrompt('', OPEN, { 'reconcile-external-state': reported() }))
  })

  test('merge left open: a turn after a refused publication quotes no order to merge', () => {
    const lastPushRefusal = 'Merge the default branch: run `git merge --no-commit abc`, then publish.'
    expect(developerPrompt('', { ...FACTS, lastPushRefusal }, {})).toContain('git merge --no-commit abc')
    namedOnce(developerPrompt('', { ...OPEN, lastPushRefusal }, {}))
    const hook = developerPrompt('', { ...OPEN, lastPushRefusal: 'lint failed' }, reviewResults, {
      resumeSessionId: SESSION
    })
    expect(hook).toContain('lint failed')
    namedOnce(hook)
  })

  test('merge left open: a conflict turn keeps why the earlier repair was not proven', () => {
    const detail = 'The merge is not proven, so no reviewer is dispatched: the head did not move.'
    const sendBack = { kind: 'conflict', headBefore: 'h1', files: FILES, detail }
    const results = {
      develop: mech(0),
      'run-mechanical-gates': mech(0),
      'prove-conflict-repair': sentBack(sendBack)
    }
    for (const context of [{ resumeSessionId: SESSION }, {}]) {
      const prompt = developerPrompt('', OPEN, results, context)
      expect(prompt).toContain(detail)
      namedOnce(prompt)
    }
  })

  test('merge left open: the merge alone is not told as work kept from an earlier pause', () => {
    expect(developerPrompt('', OPEN, {})).not.toContain('Kept work:')
    const ahead = { dirtyFiles: FILES, aheadCount: 1 }
    expect(developerPrompt('', { ...OPEN, keptWork: ahead }, {})).toContain('Kept work:')
  })

  test('merge left open: with no file left in conflict the prompt says to publish', () => {
    const prompt = developerPrompt('', { ...FACTS, openMergeFiles: [] }, {})
    expect(prompt).toContain('No file is left in conflict: publish only through the driver-run tools')
    expect(prompt).not.toMatch(/git merge/)
  })
})

describe('a ruling not yet given', () => {
  const ISSUE = 'Choose option A: set the probe line to golf.'
  const PR = 'Accept the narrower scope.'
  const ruled = { ...ROUND2, issueRulings: [ISSUE], rulings: [PR], givenRulings: [] as string[] }
  const times = (text: string, part: string) => text.split(part).length - 1
  const resumed = { resumeSessionId: SESSION }
  const keys = (issue: readonly string[], pr: readonly string[] = []) =>
    [...rulingEntries(issue, `issue:${briefHash(FACTS.brief)}`), ...rulingEntries(pr, 'pr:open')].map(
      (entry) => entry.key
    )

  test('rides in its own words in a continued session, from the Issue and from the pull request', () => {
    const built = developerPromptWithRulings('x', ruled, reviewResults, resumed)
    expect(times(built.prompt, ISSUE)).toBe(1)
    expect(times(built.prompt, PR)).toBe(1)
    expect(built.heldRulings).toEqual(keys([ISSUE], [PR]))
    const later = developerPromptWithRulings('x', { ...ruled, givenRulings: built.heldRulings }, reviewResults, resumed)
    expect(later.heldRulings).toEqual([])
    expect(later.prompt).toBe(loopReviewRound(ruled))
  })

  test('is told apart from one with the same words by its list and its place in it', () => {
    const again = { ...ruled, issueRulings: [ISSUE, ISSUE], rulings: [ISSUE], givenRulings: keys([ISSUE]) }
    const built = developerPromptWithRulings('x', again, reviewResults, resumed)
    expect(built.heldRulings).toEqual([keys([ISSUE, ISSUE])[1]!, keys([], [ISSUE])[0]!])
  })

  test('stands once before a pull request, where both lists are the Issue’s', () => {
    const before = { ...ruled, rulings: [ISSUE], pullRequest: null }
    const built = developerPromptWithRulings('x', before, reviewResults, resumed)
    expect(times(built.prompt, ISSUE)).toBe(1)
    expect(built.prompt).not.toContain('Principal rulings on this pull request:')
    expect(built.heldRulings).toEqual(keys([ISSUE]))
  })

  test('rides once in a turn that only opens the pull request, and a given one not at all', () => {
    const answer = { develop: mech(0), 'check-mergeability': sentBack({ kind: 'open-pull-request' }) }
    const before = { ...ruled, rulings: [ISSUE], pullRequest: null }
    const owed = developerPromptWithRulings('x', before, answer, resumed)
    expect(times(owed.prompt, ISSUE)).toBe(1)
    expect(owed.heldRulings).toEqual(keys([ISSUE]))
    const given = developerPromptWithRulings('x', { ...before, givenRulings: keys([ISSUE]) }, answer, resumed)
    expect(given.prompt).not.toContain(ISSUE)
    expect(given.heldRulings).toEqual([])
  })

  test('is held by a fresh session’s whole prompt whether or not it was given before', () => {
    for (const results of [{}, reviewResults]) {
      const built = developerPromptWithRulings('x', { ...ruled, givenRulings: keys([ISSUE], [PR]) }, results)
      expect(built.prompt).toContain(ISSUE)
      expect(built.prompt).toContain(PR)
      expect(built.heldRulings).toEqual(keys([ISSUE], [PR]))
    }
  })

  test('is left out of a continued session when the caller keeps no record', () => {
    const prompt = developerPrompt('x', { ...ruled, givenRulings: null }, reviewResults, resumed)
    expect(prompt).not.toContain(ISSUE)
    expect(prompt).not.toContain(PR)
  })
})

describe('a ruling not yet given, after its list restarted', () => {
  const WORDS = 'Proceed.'
  const resumed = { resumeSessionId: SESSION }
  const before = { ...ROUND2, issueRulings: [WORDS], rulings: [WORDS], pullRequest: 70, givenRulings: [] as string[] }
  const given = () => developerPromptWithRulings('x', before, reviewResults, resumed).heldRulings

  test('rides again when posted with the same words under a superseding brief', () => {
    const brief = '# Frozen brief\nDo the widened thing.'
    const after = { ...before, brief, rulings: [], givenRulings: given() }
    const built = developerPromptWithRulings('x', after, reviewResults, resumed)
    expect(built.prompt).toContain('Principal ruling on this pause:\n\n1. Proceed.')
  })

  test('rides again when posted with the same words on a later pull request', () => {
    const after = { ...before, issueRulings: [], pullRequest: 71, givenRulings: given() }
    const built = developerPromptWithRulings('x', after, reviewResults, resumed)
    expect(built.prompt).toContain('Principal rulings on this pull request:\n\n1. Proceed.')
  })
})

describe('the shell rules a new Developer session is told', () => {
  const block = shellRulesBlock(SCRATCH, 'darwin')
  const never = ['force-push', 'hook-bypass', 'default-branch']
  const unlisted = ['output-into-file', 'tool-not-allowed', 'subagent', 'other', 'unknown']
  const reasons = Object.keys(GUARD_REASONS) as GuardReason[]
  const lines = block.split('\n').filter((line) => line.startsWith('- '))
  const namesOf = (line: string) => line.slice(2, line.indexOf(':')).split(', ')

  test('holds one permitted way from the guard’s table for each group of its reasons', () => {
    const listed = lines.flatMap(namesOf)
    expect([...listed].sort()).toEqual(reasons.filter((reason) => !unlisted.includes(reason)).sort())
    for (const line of lines.filter((line) => !line.endsWith(': never permitted'))) {
      const way = line.slice(line.indexOf(':') + 2)
      expect(namesOf(line).some((name) => GUARD_REASONS[name as GuardReason].instead.includes(way))).toBe(true)
      expect(way).not.toContain('where this role may write files')
    }
    const protectedLine = lines.filter((line) => line.endsWith(': never permitted'))
    expect(protectedLine).toHaveLength(1)
    expect(namesOf(protectedLine[0] as string).sort()).toEqual([...never].sort())
  })

  test('names the scratch folder and stays short with a long one', () => {
    expect(block).toContain(`\`${SCRATCH}\``)
    const long = '/Users/someone/.vinaya/runtime/an-owner-a-repository-name/engine-runs/12345/scratch'
    expect(shellRulesBlock(long, 'darwin').length).toBeLessThanOrEqual(1500)
  })

  test('names zsh and its two habits for a Mac, and no shell for Linux', () => {
    expect(block).toContain('Commands run in zsh')
    expect(block).toContain('a file pattern that matches nothing stops the command')
    expect(block).toContain('an unquoted variable is not split into words')
    const linux = shellRulesBlock(SCRATCH, 'linux')
    expect(linux).not.toMatch(/zsh|bash|shell:/)
    expect(linux).toContain(SCRATCH)
  })

  test('is in the first prompt of a session and no prompt names $TMPDIR', () => {
    const first = developerPrompt('x', { ...FACTS, flow: 'v2', platform: 'darwin' }, {})
    expect(first.split(shellRulesBlock(SCRATCH, 'darwin')).length - 1).toBe(1)
    const sessionless = developerPrompt('x', { ...ROUND2, flow: 'v2' }, reviewResults)
    expect(sessionless).toContain(shellRulesBlock(SCRATCH, 'linux'))
    const resumed = developerPrompt('x', { ...ROUND2, flow: 'v2' }, reviewResults, { resumeSessionId: SESSION })
    expect(resumed).toContain(`write its whole output once to a file under \`${SCRATCH}\``)
    expect(resumed).not.toContain('Shell rules.')
    for (const prompt of [first, sessionless, resumed]) expect(prompt).not.toContain('TMPDIR')
  })
})

describe('the package servers a new Developer session is told', () => {
  const SERVERS = ['pypi.org', 'files.pythonhosted.org']
  const listed: DeveloperPromptFacts = { ...FACTS, packageServers: [...SERVERS, 'pypi.org'] }

  test('a new session is told each server once and that another address is refused', () => {
    const first = developerPrompt('x', listed, {})
    const sessionless = developerPrompt('x', { ...ROUND2, packageServers: SERVERS }, reviewResults)
    for (const prompt of [first, sessionless]) {
      for (const host of SERVERS) expect(prompt.split(host).length - 1).toBe(1)
      expect(prompt).toContain('besides the npm registry')
      expect(prompt).toContain('A download from another address of the same package service is refused')
    }
    // The shell rules keep their own length limit: the servers stand beside them.
    expect(first).toContain(shellRulesBlock(SCRATCH, 'linux'))
    expect(shellRulesBlock(SCRATCH, 'linux')).not.toContain('pypi.org')
  })

  test('a resumed session is not told them again', () => {
    const resumed = developerPrompt('x', { ...ROUND2, packageServers: SERVERS }, reviewResults, {
      resumeSessionId: SESSION
    })
    expect(resumed).toBe(developerPrompt('x', ROUND2, reviewResults, { resumeSessionId: SESSION }))
  })

  test('an empty list and no list leave the prompt as it is', () => {
    const without = developerPrompt('x', FACTS, {})
    expect(developerPrompt('x', { ...FACTS, packageServers: [] }, {})).toBe(without)
    expect(without).toBe(loopRound1(FACTS))
    expect(without).not.toContain('Package servers')
  })
})

describe("a project's own commit format", () => {
  const format = { pattern: '^(feat|fix|chore): [a-z].*$', template: 'chore: {summary}' }

  test('the first and a later turn state the pattern and the example', () => {
    for (const prompt of [
      developerPrompt('x', { ...FACTS, commitFormat: format }, {}),
      developerPrompt('x', { ...ROUND2, commitFormat: format }, reviewResults, { resumeSessionId: SESSION })
    ]) {
      expect(prompt).toContain(format.pattern)
      expect(prompt).toContain('chore: update the lockfile')
      expect(prompt).toContain('replaces the default')
    }
  })

  test('without the key the prompt is unchanged', () => {
    expect(developerPrompt('x', { ...FACTS, commitFormat: null }, {})).toBe(developerPrompt('x', FACTS, {}))
    expect(developerPrompt('x', FACTS, {})).not.toContain('Commit format:')
  })
})

/** Every Developer text that can name the doctrine command, over one set of facts. */
function developerTexts(facts: DeveloperPromptFacts) {
  const again = { resumeSessionId: SESSION }
  const unpushed = { develop: mech(0), 'check-pushed': sentBack({ kind: 'unpushed' }) }
  const noPr = { develop: mech(0), 'check-pushed': sentBack({ kind: 'open-pull-request' }) }
  return {
    first: developerPrompt('x', facts, {}),
    review: developerPrompt('x', facts, reviewResults, again),
    pushRefused: developerPrompt('x', { ...facts, lastPushRefusal: 'lint failed' }, unpushed, again),
    answer: developerPrompt('x', facts, noPr, again)
  }
}

/** The facts the run's own builder reads for a repository laid out as `files`, in a folder of its own. */
async function builtFacts(files: Record<string, string>) {
  const root = mkdtempSync(joinPath(tmpdir(), 'developer-facts-'))
  const repo = joinPath(root, 'repo')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(joinPath(repo, path)), { recursive: true })
    writeFileSync(joinPath(repo, path), content)
  }
  git('init', '-q')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'base')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  const { forge, tracker } = testSides({
    fetchFrozenBrief: () => FACTS.brief,
    findOpenPrForBranch: () => null,
    fetchIssueRulingsAfterBrief: () => [],
    fetchNewestIssueRulingOrdinal: () => 0,
    resolveIssueObjectives: () => ({ text: '', edit: null, ...FACTS.objectives }),
    resolveDeveloperDoctrineText: async () => FACTS.doctrine,
    resolveHead: () => 'c'.repeat(40)
  })
  try {
    const facts = await liveDeveloperFacts({
      forge,
      tracker,
      policy: () => FACTS.policy,
      task: 7,
      repoRoot: repo,
      runtimeDir: joinPath(root, 'runtime'),
      branch: 'task/issue-7',
      worktreePath: repo,
      round: () => 1
    })()
    return { facts, briefForm: briefCliInvocation(detectVendoredVinaya(repo), repo) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('the doctrine command in the Developer texts', () => {
  const PUBLISHED_CLI = 'npx --yes @attalabs/vinaya@1.2.3'
  const command = (cli: string) => `${cli} doctrine --role developer --print`

  test('with the published form handed in no text names this repository source folder, with the source form each does', () => {
    for (const text of Object.values(developerTexts({ ...FACTS, cliInvocation: PUBLISHED_CLI }))) {
      expect(text).toContain(command(PUBLISHED_CLI))
      expect(text).not.toContain('apps/cli')
    }
    for (const text of Object.values(developerTexts(FACTS))) expect(text).toContain(command(SOURCE_CLI))
  })

  test("the run's builder gives a repository without Vinaya's source the brief's own published command", async () => {
    const { facts, briefForm } = await builtFacts({ 'package.json': '{"name":"adopter"}' })
    expect(briefForm).toStartWith('npx --yes @attalabs/vinaya@')
    for (const text of Object.values(developerTexts(facts))) {
      expect(text).toContain(command(briefForm))
      expect(text).not.toContain('apps/cli')
    }
  })

  test("the run's builder gives a repository holding Vinaya's source the source command", async () => {
    const { facts, briefForm } = await builtFacts({
      'package.json': '{"name":"root","workspaces":["apps/*"]}',
      'apps/cli/package.json': '{"name":"@attalabs/vinaya","bin":"dist/index.js"}',
      'apps/cli/src/index.ts': ''
    })
    expect(briefForm).toBe(SOURCE_CLI)
    for (const text of Object.values(developerTexts(facts))) expect(text).toContain(command(SOURCE_CLI))
  })
})

describe("the project's lessons in a Developer prompt", () => {
  const lessons = ['Close every file you open.', 'Name the case a test covers.']
  const told: DeveloperPromptFacts = { ...FACTS, projectLessons: lessons }

  test('a first prompt holds each lesson once, before the brief', () => {
    for (const prompt of [
      developerPrompt('x', told, {}),
      developerPrompt('x', { ...ROUND2, projectLessons: lessons }, reviewResults)
    ]) {
      for (const lesson of lessons) expect(prompt.split(lesson).length - 1).toBe(1)
      expect(prompt).toContain("The project's lessons")
      expect(prompt.indexOf(lessons[0]!)).toBeLessThan(prompt.lastIndexOf(FACTS.brief))
    }
  })

  test('a continued session is not told them again', () => {
    const resumed = developerPrompt('x', { ...ROUND2, projectLessons: lessons }, reviewResults, {
      resumeSessionId: SESSION
    })
    expect(resumed).toBe(developerPrompt('x', ROUND2, reviewResults, { resumeSessionId: SESSION }))
  })

  test("without lessons the prompt is byte for byte today's", () => {
    const without = developerPrompt('x', FACTS, {})
    expect(developerPrompt('x', { ...FACTS, projectLessons: [] }, {})).toBe(without)
    expect(without).toBe(loopRound1(FACTS))
    expect(without).not.toContain("The project's lessons")
  })
})
