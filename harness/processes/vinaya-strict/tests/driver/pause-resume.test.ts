/**
 * `fenceStartedEffectsAsUncertain`'s own resilience to a concurrent
 * duplicate/replayed `--cancel` bumping the task's shared control-store
 * epoch mid-flight: `resolveEscalation`
 * always calls `acquireOwnership` before it knows whether its own
 * resolution will be consumed or refused as a replay, so a losing call can
 * still advance the epoch a WINNING call is already fencing under. Exercised
 * here via the function's own injectable `deps` parameter — a scratch
 * `defaultControlStoreDeps(() => dir)`, never the real global
 * `~/.vinaya/control-store/`, the same isolation `effects/executor.test.ts`
 * already uses for the identical reason.
 */
import type { PauseReason } from '@harness/workflow/tools/dev-review-policy/types'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  recordTaskRunner,
  taskRunnerRecordPath
} from '@harness/workflow/loops/dev-review/run-control/task-run-engine.js'
import {
  acquireOwnership,
  type ControlStoreDeps,
  defaultControlStoreDeps,
  consumeResolutionOnce,
  readEffect,
  readEscalation,
  writeEffect,
  writeEscalation
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  newestPrincipalRulingOrdinal,
  principalRulingMarker,
  rulingCommand
} from '@harness/workflow/tools/task-contract/ruling-ordinal'

import { storedEvents, storedSpans } from '@harness/kernel/gates/checks/runner/local-copy-probe'
import {
  FORGE_OUTAGE_PAUSE_DETAIL,
  MAX_INFRASTRUCTURE_RETRIES,
  rateLimitPauseDetail
} from '@harness/workflow/loops/dev-review/driver/round-assess'
import { signInPauseDetail } from '@harness/workflow/loops/dev-review/driver/sign-in-refusal'
import { cleanupWorlds, type LoopWorld, makeWorld, outboxLines, withWorldEnv } from './dev-review-loop-harness'
import { escalationFactsFor, personRecordsOf, raiseInAnotherProcess } from './person-span-support'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { createLineReader, latestOpenStart, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { runRecorder } from '@harness/kernel/log/run-recorder'
import {
  pauseProfileFor,
  askPersonAgain,
  readEscalationRecord,
  effortForRun,
  type EscalationFacts,
  escalationIdFor,
  isAutomaticRecoveryPause,
  isHostRepairPause,
  fenceStartedEffectsAsUncertain,
  noPushResumeArgv,
  noPushResumeCommandFor,
  missingEscalationNextStep,
  PAUSE_REASON_PROFILE,
  pauseGrantsBareResume,
  postWithRetry,
  postTaskPauseWithRetry,
  readPauseState,
  reraiseSpentEscalation,
  renderNoPushStopComment,
  renderPauseComment,
  resolveEscalation,
  writeEscalationRecord,
  writePauseState
} from '@harness/workflow/loops/dev-review/driver/pause-resume'

let dir: string
let deps: ControlStoreDeps

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pause-resume-fence-test-'))
  deps = defaultControlStoreDeps(() => dir)
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const TASK = 556

describe('automatic-recovery missing-escalation guidance', () => {
  const staleDriverPause = {
    task: TASK,
    round: 1,
    head: 'headsha1',
    branch: 'task/x/1',
    prNumber: 900,
    reason: 'stale_driver' as const,
    pausedAt: '2026-10-08T00:00:00.000Z',
    escalationId: `${TASK}-1-headsha1`
  }

  it('offers task run for a stale driver within its retry budget', () => {
    expect(pauseGrantsBareResume(staleDriverPause)).toBe(true)
    const root = mkdtempSync(join(tmpdir(), 'pause-resume-advice-'))
    try {
      // No runner recorded: the Engine runner, the loop's default.
      expect(missingEscalationNextStep(staleDriverPause, undefined, root)).toContain(
        'Continue it with `vinaya task run x 1 --runner vinaya-engine`'
      )
      recordTaskRunner(TASK, 'vinaya-engine', root)
      expect(missingEscalationNextStep(staleDriverPause, undefined, root)).toContain(
        'Continue it with `vinaya task run x 1 --runner vinaya-engine`'
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('names the Engine in the host-repair line', () => {
    const root = mkdtempSync(join(tmpdir(), 'pause-resume-advice-'))
    try {
      const held = {
        ...staleDriverPause,
        prNumber: null,
        reason: 'sandbox_refused' as const
      }
      expect(missingEscalationNextStep(held, undefined, root)).toContain('--runner vinaya-engine`')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('says a task recorded on the removed runner cannot be continued, naming no command', () => {
    const root = mkdtempSync(join(tmpdir(), 'pause-resume-advice-'))
    try {
      const path = taskRunnerRecordPath(TASK, root)
      mkdirSync(dirname(path), { recursive: true })
      const record = `${JSON.stringify({ schemaVersion: 1, runner: 'standalone', recordedAt: '2026-01-01T00:00:00.000Z' })}\n`
      writeFileSync(path, record)
      const step = missingEscalationNextStep(staleDriverPause, undefined, root)
      expect(step).toContain(`task ${TASK}`)
      expect(step).toContain('cannot be continued')
      expect(step).not.toContain('--runner')
      expect(step).not.toContain('dev-review-loop')
      expect(readFileSync(path, 'utf8')).toBe(record)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires a Principal decision for a stale driver past its retry budget', () => {
    const exhausted = { ...staleDriverPause, infrastructureRetries: MAX_INFRASTRUCTURE_RETRIES }
    expect(pauseGrantsBareResume(exhausted)).toBe(false)
    expect(missingEscalationNextStep(exhausted)).toContain('is a Principal decision')
  })
})

function startedEffect(deps: ControlStoreDeps, task: number, epoch: number, key: string): void {
  writeEffect(deps, task, epoch, key, {
    operation: 'pr-comment',
    target: 'pr:1',
    inputVersion: 1,
    payloadDigest: 'deadbeef',
    status: 'started',
    recordedAt: '2026-09-15T00:00:00.000Z'
  })
}

describe('fenceStartedEffectsAsUncertain', () => {
  it('marks every still-started effect uncertain when the epoch it is handed is already current', () => {
    const acquired = acquireOwnership(deps, TASK, 'cancel-a')
    const epoch = acquired.acquired ? acquired.epoch : -1
    startedEffect(deps, TASK, epoch, 'k1')
    startedEffect(deps, TASK, epoch, 'k2')

    const fenced = fenceStartedEffectsAsUncertain(TASK, epoch, deps)

    expect(fenced.sort()).toEqual(['k1', 'k2'])
    expect(readEffect(deps, TASK, 'k1')).toMatchObject({ status: 'ok', value: { status: 'uncertain' } })
    expect(readEffect(deps, TASK, 'k2')).toMatchObject({ status: 'ok', value: { status: 'uncertain' } })
  })

  it('re-acquires and completes fencing when the epoch already moved out from under it before the call even starts (the race the finding names)', () => {
    const first = acquireOwnership(deps, TASK, 'cancel-a')
    const staleEpoch = first.acquired ? first.epoch : -1
    startedEffect(deps, TASK, staleEpoch, 'k1')
    // A concurrent duplicate/replayed cancel races in and bumps the epoch
    // AFTER `resolveEscalation`'s winning call already committed to
    // `staleEpoch` for its own fencing — simulated here by simply acquiring
    // again before `fenceStartedEffectsAsUncertain` ever runs.
    acquireOwnership(deps, TASK, 'cancel-b-duplicate')

    const fenced = fenceStartedEffectsAsUncertain(TASK, staleEpoch, deps)

    expect(fenced).toEqual(['k1'])
    expect(readEffect(deps, TASK, 'k1')).toMatchObject({ status: 'ok', value: { status: 'uncertain' } })
  })

  it('is a no-op that returns an empty list when nothing is started', () => {
    const acquired = acquireOwnership(deps, TASK, 'cancel-a')
    const epoch = acquired.acquired ? acquired.epoch : -1

    expect(fenceStartedEffectsAsUncertain(TASK, epoch, deps)).toEqual([])
  })
})

/**
 * `[task-log-v1] 9` (Issue #631, O1): before this task, `renderPauseComment`
 * carried a doc comment claiming `detail` rendered for only three of
 * `PauseReason`'s twelve members — a stale claim the function's own
 * unconditional ternary never actually enforced, but which reflected a real
 * gap one level up: several reasons (`confidence`, `reappearance`, the
 * `assessRound`-decided `no_progress`, a reviewer's own `escalation`) never
 * had a `detail` computed for them at all, so they rendered with none in
 * practice. This locks the renderer itself — every `PauseReason` member,
 * given a `detail`, must render it; none may render an empty body.
 */
const ALL_PAUSE_REASONS = Object.keys(PAUSE_REASON_PROFILE) as PauseReason[]

describe('renderPauseComment (pure) — O1: every pause reason renders its detail, none renders an empty body', () => {
  it.each(ALL_PAUSE_REASONS)('reason %s carries a passed detail into the rendered comment', (reason) => {
    const body = renderPauseComment(42, reason, 'a concrete, observed fact about this pause', { agent: 'claude' }, 42)
    expect(body).toContain(reason)
    expect(body).toContain('a concrete, observed fact about this pause')
    expect(body).toContain('vinaya task run --issue 42 --agent claude --runner vinaya-engine')
    expect(body).not.toContain('dev-review-loop --resume')
  })

  it.each(ALL_PAUSE_REASONS)(
    'reason %s still renders a non-empty body naming the reason with no detail at all',
    (reason) => {
      const body = renderPauseComment(42, reason)
      expect(body.trim().length).toBeGreaterThan(0)
      expect(body).toContain(reason)
      expect(body).not.toContain('undefined')
    }
  )

  it('a detail carrying an em dash does not collide with the separator between the reason and the detail', () => {
    const body = renderPauseComment(
      1,
      'no_progress',
      'round 4 findings delivered again — guard: local marker file present'
    )
    expect(body).toContain(
      'The dev-review-loop paused: no_progress — round 4 findings delivered again — guard: local marker file present.'
    )
  })

  it('renders the exact vendor and model required to resume the same execution path, as an Engine command', () => {
    const body = renderPauseComment(
      682,
      'infrastructure',
      undefined,
      { agent: 'codex', model: 'gpt-5.6-terra', branch: 'task/unattended-run-v1/22' },
      785
    )
    expect(body).toContain(
      'vinaya task run unattended-run-v1 22 --agent codex --model gpt-5.6-terra --runner vinaya-engine'
    )
    expect(body).not.toContain('dev-review-loop --resume')
  })

  it('names `vinaya task run` for the task when the pause knows no branch, and never the standalone program', () => {
    const body = renderPauseComment(682, 'escalation', 'a decision is needed', { agent: 'claude' }, 785)
    expect(body).toContain('vinaya task run --issue 785 --agent claude --runner vinaya-engine')
    expect(body).not.toContain('dev-review-loop --resume')
  })

  it('says an outage pause needs no ruling and names no limit that resets', () => {
    for (const body of [
      renderPauseComment(682, 'infrastructure', FORGE_OUTAGE_PAUSE_DETAIL),
      renderNoPushStopComment(631, 'task/issue-631', 'infrastructure', FORGE_OUTAGE_PAUSE_DETAIL)
    ]) {
      expect(body).toContain('No Principal ruling is needed')
      expect(body).toContain('waits five minutes')
      expect(body).not.toMatch(/limit/i)
      expect(body).not.toContain('A Principal ruling is needed')
    }
  })

  for (const [agent, command] of [
    ['claude', 'claude auth login'],
    ['codex', 'codex login']
  ] as const)
    it(`${agent} signed out: the pull request and Issue comments name the sign-in command and ask for no ruling`, () => {
      const detail = signInPauseDetail(agent)
      for (const body of [
        renderPauseComment(682, 'infrastructure', detail),
        renderNoPushStopComment(631, 'task/issue-631', 'infrastructure', detail)
      ]) {
        expect(body).toContain(`\`${command}\``)
        expect(body).toContain('No Principal ruling is needed')
        expect(body).toContain('the run goes on by itself')
        expect(body).not.toContain('A Principal ruling is needed')
        expect(body).not.toContain('vinaya:ruling')
      }
    })

  it('says a running loop picks up a ruling and reserves --resume for a stopped process', () => {
    const body = renderPauseComment(682, 'escalation', 'a decision is needed')
    expect(body).toContain('loop process still running picks up a posted ruling by itself')
    expect(body).toContain('only when that process has stopped')
  })
})

describe('renderNoPushStopComment (pure) — the no-PR-yet variant carries detail the same way', () => {
  it.each(ALL_PAUSE_REASONS)('reason %s carries a passed detail into the Issue-posted comment', (reason) => {
    const body = renderNoPushStopComment(631, 'task/issue-631', reason, 'a concrete, observed fact about this pause')
    expect(body).toContain(reason)
    expect(body).toContain('a concrete, observed fact about this pause')
    expect(body).toContain('vinaya task run --issue 631')
  })

  it('names a command the reader can run verbatim — never an unfilled `<tranche>` placeholder', () => {
    const body = renderNoPushStopComment(631, 'task/issue-631', 'escalation', 'refused at the entry gate', {
      agent: 'codex',
      model: 'gpt-5.6-terra'
    })
    expect(body).toContain('vinaya task run --issue 631 --agent codex --model gpt-5.6-terra')
    expect(body).not.toContain('<tranche>')
    // The Operator's own path out of this pause, which reads the same ruling
    // off this Issue.
    expect(body).toContain('task_resume')
  })

  it('addresses a TRANCHE task by its tranche and ordinal — the `--issue` form is refused for one', () => {
    const body = renderNoPushStopComment(781, 'task/unattended-run-v1/22', 'escalation', 'refused at the entry gate', {
      agent: 'claude'
    })
    expect(body).toContain('vinaya task run unattended-run-v1 22 --agent claude')
    // The form that cannot work for this task: `--issue <n>` is the
    // tranche-LESS backlog path, refused for a `vinaya/tranche:*`-labeled
    // Issue before any run starts.
    expect(body).not.toContain('--issue 781')
  })

  /**
   * The marker the comment prints is fed back through the REAL parser the
   * authority gates use, and the assertion is the property that matters —
   * the parsed ordinal exceeds the recorded baseline. A literal string compare
   * is what let the slots be swapped: the marker is `<ref>-<ordinal>` and the
   * ordinal is the SECOND number, so a rendered `ruling:5-1` for a baseline of
   * `4` parsed as ordinal `1` and the gate refused every ruling written exactly
   * as instructed. Round-tripping cannot pass while the two disagree.
   */
  function parsedOrdinalOf(body: string): number {
    const marker = body.split('\n').find((l) => l.startsWith('<!-- vinaya:principal:ruling:')) ?? ''
    return newestPrincipalRulingOrdinal([{ body: marker, author: 'principal-1' }], ['principal-1'])
  }

  it.each([0, 1, 4, 37])('names a ruling marker whose PARSED ordinal exceeds the recorded baseline %s', (baseline) => {
    const body = renderNoPushStopComment(781, 'task/unattended-run-v1/22', 'escalation', undefined, undefined, baseline)
    expect(parsedOrdinalOf(body)).toBeGreaterThan(baseline)
  })

  it('names the task as the marker reference, so the printed marker is the one `principalRulingMarker` builds', () => {
    const body = renderNoPushStopComment(781, 'task/unattended-run-v1/22', 'escalation', undefined, undefined, 4)
    expect(body).toContain(principalRulingMarker(781, 5))
  })

  it('starts the marker ordinal at one when the escalation recorded no ruling baseline', () => {
    const body = renderNoPushStopComment(781, 'task/unattended-run-v1/22', 'escalation')
    expect(parsedOrdinalOf(body)).toBe(1)
  })

  it('never prints an injectable command line for a tranche segment taken from an Issue title', () => {
    // `developerBranchFor` builds the tranche segment from the Issue title's
    // own `[^\]]+`, so it is unvalidated forge input — and this command sits
    // in a fenced block a human or an Operator agent is told to run.
    const hostile = 'task/; echo pwned | sh/22'
    const body = renderNoPushStopComment(781, hostile, 'escalation')
    const printed = body.split('\n').find((l) => l.startsWith('vinaya task run')) ?? ''
    // The payload survives as DATA — one shell-quoted argument — never as a
    // command separator and a pipe the reader's shell would act on.
    expect(printed).toBe("vinaya task run '; echo pwned | sh' 22 --runner vinaya-engine")
    // And it is exactly the argv the launcher spawns, not a weaker rendering.
    expect(noPushResumeArgv(781, hostile)).toEqual([
      'task',
      'run',
      '; echo pwned | sh',
      '22',
      '--runner',
      'vinaya-engine'
    ])
  })
})

describe('a pause comment names the command that posts a ruling', () => {
  const onIssue = (reason: PauseReason, detail?: string) =>
    renderNoPushStopComment(781, 'task/unattended-run-v1/22', reason, detail)
  const onPr = (reason: PauseReason, detail?: string) => renderPauseComment(682, reason, detail)

  it.each(['escalation', 'infrastructure'] as const)('%s on an Issue: the command, then the marker', (reason) => {
    const body = onIssue(reason)
    expect(body).toContain(`\n${rulingCommand('issue', 781)}\n`)
    expect(body).toContain('vinaya task rule 781 --kind')
    expect(body).toContain(principalRulingMarker(781, 1))
    expect(body.indexOf('vinaya task rule')).toBeLessThan(body.indexOf(principalRulingMarker(781, 1)))
  })

  it.each(['escalation', 'infrastructure'] as const)('%s on a pull request: the command with its number', (reason) => {
    expect(onPr(reason)).toContain(`\n${rulingCommand('pr', 682)}\n`)
    expect(onPr(reason)).not.toContain('task rule')
  })

  it.each([
    ['stale_driver', undefined, 'The run tries again by itself'],
    ['objectives_changed', { agent: 'claude', inputRecovery: true }, 'on the inputs as they read now'],
    ['ruling_posted', { agent: 'claude', inputRecovery: true }, 'on the inputs as they read now'],
    ['brief_superseded', { agent: 'claude', inputRecovery: true }, 'on the inputs as they read now'],
    ['policy_changed', { agent: 'claude', inputRecovery: true }, 'on the inputs as they read now']
  ] as const)('%s goes on by itself: neither comment demands a ruling now', (reason, invocation, says) => {
    for (const body of [
      renderPauseComment(682, reason, undefined, invocation),
      renderNoPushStopComment(631, 'task/issue-631', reason, undefined, invocation)
    ]) {
      expect(body).toContain(says)
      expect(body).toContain('only once these tries are used up')
      expect(body).not.toContain('A Principal ruling is needed before this can continue')
    }
  })

  it('a pause for a broken settings file points at the file, never at the sandbox', () => {
    const detail = '/h/.vinaya/config.json is not a valid Vinaya configuration (setting `x`) — fix the file.'
    for (const body of [onIssue('sandbox_refused', detail), onPr('sandbox_refused', detail)]) {
      expect(body).toContain('Once the file is repaired')
      expect(body).not.toContain('sandbox could not run')
    }
    expect(pauseProfileFor('sandbox_refused', detail).nextActions.join(' ')).not.toContain('sandbox')
    expect(pauseProfileFor('sandbox_refused', 'the probe failed')).toBe(PAUSE_REASON_PROFILE.sandbox_refused)
  })

  it('a moved review input the run does not continue by itself asks for a ruling now', () => {
    expect(onPr('objectives_changed')).toContain('A Principal ruling is needed before this can continue')
    expect(onIssue('objectives_changed')).toContain('A Principal ruling is needed before this can continue')
  })

  it('both comments say in one line each what continue and widen-surface do', () => {
    for (const body of [onIssue('escalation'), onPr('escalation')]) {
      expect(body.split('\n').filter((l) => l.startsWith('- `continue`:'))).toHaveLength(1)
      expect(body.split('\n').filter((l) => l.startsWith('- `widen-surface`:'))).toHaveLength(1)
    }
  })

  it.each([
    ['a usage limit', 'infrastructure', "Usage limit: claude's usage limit was reached"],
    ['a rate limit', 'infrastructure', rateLimitPauseDetail(2)],
    ['a code host outage', 'infrastructure', FORGE_OUTAGE_PAUSE_DETAIL],
    ['a sign-out', 'infrastructure', signInPauseDetail('claude')],
    ['a host that needs repair', 'sandbox_refused', 'the sandbox refused a command']
  ] as const)('%s: neither comment names a ruling command', (_name, reason, detail) => {
    for (const body of [onIssue(reason, detail), onPr(reason, detail)]) {
      expect(body).not.toContain(' rule ')
      expect(body).not.toContain('widen-surface')
    }
  })
})

describe('readPauseState — a record with no pull request reads as having none', () => {
  it('round-trips a null prNumber written by the before-any-push escalation', () => {
    writePauseState(dir, {
      task: TASK,
      round: 1,
      head: 'unknown',
      branch: 'task/x/1',
      prNumber: null,
      reason: 'escalation',
      pausedAt: '2026-01-01T00:00:00.000Z'
    })
    expect(readPauseState(dir, TASK)?.prNumber).toBeNull()
  })

  it.each([-1, 0])('normalizes the %s sentinel an older producer already wrote to disk', (sentinel) => {
    // Written by hand as the old producer wrote it — a `-1` that every
    // reader's own `=== null` guard let through, into `gh pr view -1`.
    const control = join(dir, 'tasks-execution', String(TASK), 'control')
    mkdirSync(control, { recursive: true })
    writeFileSync(
      join(control, 'pause-state.json'),
      JSON.stringify({
        task: TASK,
        round: 1,
        head: 'unknown',
        branch: 'task/x/1',
        prNumber: sentinel,
        reason: 'escalation',
        pausedAt: '2026-01-01T00:00:00.000Z'
      })
    )
    expect(readPauseState(dir, TASK)?.prNumber).toBeNull()
  })

  it('leaves a real pull request number exactly as written', () => {
    writePauseState(dir, {
      task: TASK,
      round: 2,
      head: 'headsha1',
      branch: 'task/x/1',
      prNumber: 900,
      reason: 'max_rounds',
      pausedAt: '2026-01-01T00:00:00.000Z'
    })
    expect(readPauseState(dir, TASK)?.prNumber).toBe(900)
  })
})

describe('noPushResumeCommandFor / noPushResumeArgv — the address form comes from the branch', () => {
  it('shell-quotes a token the argv carries verbatim, so the printed form is that argv and not a weaker join', () => {
    // A space-joined render produced a DIFFERENT command than the one that
    // runs for any tranche carrying whitespace — the same single-builder claim
    // the module documents, broken by the rendering step rather than the argv.
    const argv = noPushResumeArgv(781, 'task/two words/22', 'claude')
    expect(argv).toEqual(['task', 'run', 'two words', '22', '--agent', 'claude', '--runner', 'vinaya-engine'])
    expect(noPushResumeCommandFor(781, 'task/two words/22', 'claude')).toBe(
      "vinaya task run 'two words' 22 --agent claude --runner vinaya-engine"
    )
  })

  it('leaves an ordinary slug unquoted', () => {
    expect(noPushResumeCommandFor(781, 'task/unattended-run-v1/22', 'claude', 'opus')).not.toContain("'")
  })

  it('addresses a backlog task by its Issue number', () => {
    expect(noPushResumeCommandFor(781, 'task/issue-781')).toBe('vinaya task run --issue 781 --runner vinaya-engine')
    expect(noPushResumeCommandFor(781, 'task/issue-781', 'claude')).toBe(
      'vinaya task run --issue 781 --agent claude --runner vinaya-engine'
    )
    expect(noPushResumeCommandFor(781, 'task/issue-781', 'codex', 'gpt-5.6-terra')).toBe(
      'vinaya task run --issue 781 --agent codex --model gpt-5.6-terra --runner vinaya-engine'
    )
  })

  it('addresses a tranche task by tranche and ordinal, never by `--issue`', () => {
    expect(noPushResumeCommandFor(781, 'task/unattended-run-v1/22')).toBe(
      'vinaya task run unattended-run-v1 22 --runner vinaya-engine'
    )
    expect(noPushResumeCommandFor(781, 'task/unattended-run-v1/22', 'claude', 'opus')).toBe(
      'vinaya task run unattended-run-v1 22 --agent claude --model opus --runner vinaya-engine'
    )
  })

  it('falls back to the Issue form for a branch that parses as neither shape', () => {
    // The only address derivable from a task number alone — better than
    // emitting a malformed tranche pair from an unrecognized branch.
    expect(noPushResumeCommandFor(781, 'not-a-task-branch')).toBe('vinaya task run --issue 781 --runner vinaya-engine')
  })

  it('renders exactly the argv the launcher spawns, so the printed command and the launch cannot diverge', () => {
    expect(noPushResumeArgv(781, 'task/unattended-run-v1/22', 'claude')).toEqual([
      'task',
      'run',
      'unattended-run-v1',
      '22',
      '--agent',
      'claude',
      '--runner',
      'vinaya-engine'
    ])
    expect(`vinaya ${noPushResumeArgv(781, 'task/unattended-run-v1/22', 'claude').join(' ')}`).toBe(
      noPushResumeCommandFor(781, 'task/unattended-run-v1/22', 'claude')
    )
  })
})

describe('task pause post retries', () => {
  it('serves a timer while backing off and finds a lost post after an inconclusive read', async () => {
    let posts = 0
    let reads = 0
    const pending = postTaskPauseWithRetry(
      async () => {
        posts++
        throw new Error('post accepted but response lost')
      },
      async () => {
        reads++
        return reads === 1
          ? { outcome: 'ambiguous', reason: 'network timeout' }
          : { outcome: 'confirmed', url: 'posted' }
      },
      3,
      20,
      () => {}
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(reads).toBe(0)
    expect(await pending).toBe('posted')
    expect(posts).toBe(1)
    expect(reads).toBe(2)
  })
})

describe('postWithRetry (round 2/round 4 review, MINOR — carried over unaddressed until this round) — a poster() call that landed remotely but threw locally is never duplicated on retry', () => {
  const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: 'deadbeef' }

  afterEach(() => {
    delete process.env.VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS
    delete process.env.VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_ATTEMPTS
  })

  it('reconciles before the second poster() attempt and returns the already-landed url without calling poster() again', () => {
    process.env.VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS = '0'
    let posts = 0
    let reconciles = 0
    let reportedAttempts = -1
    const url = postWithRetry(
      () => {
        posts++
        // Attempt 1: the forge accepted the write, but the response never
        // reached this process (a dropped connection, a killed process) —
        // the caller sees a thrown error even though the comment landed.
        throw new Error('response lost after the write landed')
      },
      () => {
        reconciles++
        return { outcome: 'confirmed', url: 'https://example.com/comment/already-there' }
      },
      identity,
      (n) => {
        reportedAttempts = n
      }
    )
    expect(url).toBe('https://example.com/comment/already-there')
    expect(posts).toBe(1)
    expect(reconciles).toBe(1)
    expect(reportedAttempts).toBe(1)
  })

  it('a successful read confirming absence lets a retry post again', () => {
    process.env.VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS = '0'
    let posts = 0
    let reconciles = 0
    const url = postWithRetry(
      () => {
        posts++
        if (posts === 1) throw new Error('transient failure, nothing landed')
        return 'https://example.com/comment/posted-on-retry'
      },
      () => {
        reconciles++
        return { outcome: 'absent' }
      },
      identity,
      () => {}
    )
    expect(url).toBe('https://example.com/comment/posted-on-retry')
    expect(posts).toBe(2)
    expect(reconciles).toBe(1)
  })

  it('spends its retries on reads when every reconciliation is inconclusive', () => {
    process.env.VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS = '0'
    process.env.VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_ATTEMPTS = '3'
    let posts = 0
    let reads = 0
    expect(() =>
      postWithRetry(
        () => {
          posts++
          throw new Error('response lost')
        },
        () => {
          reads++
          return { outcome: 'ambiguous', reason: 'network timeout' }
        },
        identity,
        () => {}
      )
    ).toThrow('response lost')
    expect(posts).toBe(1)
    expect(reads).toBe(2)
  })
})

describe('round 5 review, MAJOR — createEffectExecutor is called from INSIDE the try block in both post functions', () => {
  // `createEffectExecutor` itself can throw (a contended control-store
  // epoch — `acquireOwnership` returning `acquired: false`), and a throw
  // from outside the `try` a function's own doc comment promises never
  // throws is exactly the reason-clobbering bug this fix closes: the
  // outer crash handler would catch it, log a synthetic
  // `pause{reason:'infrastructure'}`, and overwrite `writePauseState`'s
  // already-correct reason. A behavioral reproduction needs a genuine
  // control-store epoch race against the real, process-memoized runtime
  // directory these functions resolve internally (`controlStoreRoot()`),
  // which every OTHER test manipulating that state does from a spawned
  // subprocess, never in-process, for exactly that reason — this asserts
  // the code SHAPE directly instead: `createEffectExecutor` must appear
  // strictly after the function's own `try {` token, never before it.
  const source = readFileSync(
    join(import.meta.dir, '..', '..', 'loops', 'dev-review', 'driver', 'pause-resume.ts'),
    'utf8'
  )

  function bodyOf(fnSignature: string): string {
    const start = source.indexOf(fnSignature)
    expect(start).toBeGreaterThan(-1)
    const end = source.indexOf('\nexport function ', start + fnSignature.length)
    expect(end).toBeGreaterThan(start)
    return source.slice(start, end)
  }

  it('postIssuePauseComment never calls createEffectExecutor before its own try block', () => {
    const body = bodyOf('export async function postIssuePauseComment(')
    const tryIndex = body.indexOf('try {')
    const executorIndex = body.indexOf('createEffectExecutor(')
    expect(tryIndex).toBeGreaterThan(-1)
    expect(executorIndex).toBeGreaterThan(tryIndex)
  })

  it('postPauseComment never calls createEffectExecutor before its own try block', () => {
    const body = bodyOf('export function postPauseComment(')
    const tryIndex = body.indexOf('try {')
    const executorIndex = body.indexOf('createEffectExecutor(')
    expect(tryIndex).toBeGreaterThan(-1)
    expect(executorIndex).toBeGreaterThan(tryIndex)
  })
})

describe('round 5 review, MINOR — a failure that never reaches postWithRetry/reconcileRetry still reports a loggable, positive attempts count', () => {
  // Same in-process-vs-real-control-store constraint as the describe block
  // above — a genuine `'corrupt'`-record reproduction needs the real,
  // process-memoized `controlStoreRoot()`. Asserts the code shape instead:
  // neither catch block returns the raw `attempts` variable un-normalized
  // (which would still be `0` — the `infrastructure_retry` schema's
  // `positive()` constraint would refuse to log it, and `0` reads
  // identically to the harmless already-verified-skip case either way).
  const source = readFileSync(
    join(import.meta.dir, '..', '..', 'loops', 'dev-review', 'driver', 'pause-resume.ts'),
    'utf8'
  )

  it('both catch blocks normalize a zero attempts count to a loggable positive one', () => {
    const matches = source.match(/attempts:\s*attempts\s*\|\|\s*1/g) ?? []
    expect(matches).toHaveLength(2)
  })
})

describe('PAUSE_REASON_PROFILE — every reason whose next-action mentions `detail` presumes one is rendered (O3)', () => {
  it('carries exactly the nineteen documented PauseReason members, no more, no fewer', () => {
    expect(ALL_PAUSE_REASONS.sort()).toEqual(
      [
        'escalation',
        'max_rounds',
        'ready_push_failed',
        'approved_repairs_spent',
        'no_progress',
        'confidence',
        'reappearance',
        'repeat_finding',
        'repeat_failure',
        'time_budget',
        'infrastructure',
        'no_push',
        'objectives_changed',
        'ruling_posted',
        'stale_driver',
        'brief_superseded',
        'policy_changed',
        'sandbox_refused',
        'missing_source'
      ].sort()
    )
  })
})

describe('the infrastructure escalation covers every condition it is written for', () => {
  it('a setup or provider pause states what holds for each of its conditions', () => {
    const { attemptedRecovery, nextActions } = PAUSE_REASON_PROFILE.infrastructure
    expect(attemptedRecovery).toContain('a setup or provider condition')
    for (const condition of [
      'a missing role or artifact',
      'an unreadable code host',
      'a required check still red on an unchanged head'
    ]) {
      expect(attemptedRecovery).toContain(condition)
    }
    expect(attemptedRecovery).toContain('`detail` says which')
    expect(nextActions).toEqual(['Resolve the condition named in `detail`, then resume.'])
  })
})

describe('a repeated mechanical failure is addressed to the Principal', () => {
  afterEach(cleanupWorlds)

  it('the profile names the Principal and asks for a decision on the failure in detail', () => {
    expect(PAUSE_REASON_PROFILE.repeat_failure.requestedAuthority).toBe('principal')
    expect(PAUSE_REASON_PROFILE.repeat_failure.nextActions.join(' ')).toContain('Rule on the mechanical failure')
  })
})

/**
 * A sandbox capability refusal — the dispatch refused before the agent
 * started because the agent's sandbox probe failed on this host — pauses once,
 * addressed to the Operator, and is never retried as infrastructure: the host
 * does not change by itself. Driven in-process on the real loop and the real
 * watching driver, with only the forge and the agents faked; the refusal is
 * the handle `dispatchRole` returns for it, `failureReason: 'refused'` plus
 * the typed probe result.
 */
describe('a sandbox capability refusal pauses once for the Operator and is never retried as infrastructure', () => {
  afterEach(cleanupWorlds)

  it('classifies by the typed probe result, never by the shared refused reason, and keeps the reason out of automatic recovery', () => {
    expect(isHostRepairPause('sandbox_refused')).toBe(true)
    expect(isAutomaticRecoveryPause('sandbox_refused')).toBe(false)
    expect(PAUSE_REASON_PROFILE.sandbox_refused.requestedAuthority).toBe('operator')
    const held = {
      task: TASK,
      round: 1,
      head: 'headsha1',
      branch: 'task/x/1',
      prNumber: null,
      reason: 'sandbox_refused' as const,
      pausedAt: '2026-10-10T00:00:00.000Z',
      // However many infrastructure pauses came before, this one owes no ruling.
      infrastructureRetries: MAX_INFRASTRUCTURE_RETRIES
    }
    expect(pauseGrantsBareResume(held)).toBe(true)
    expect(missingEscalationNextStep(held)).toContain('needs the host repaired, not a ruling')
  })
})

/** Answers an escalation from a second process, as a later start or a task tool does. */
function resolveInAnotherProcess(
  task: number,
  escalationId: string,
  pr: number | null,
  decision: 'resume' | 'cancel',
  by: string,
  from = 'from-another-process'
): string {
  const module = join(import.meta.dir, '../../loops/dev-review/driver/pause-resume.ts')
  const script = `import { resolveEscalation } from ${JSON.stringify(module)}
await resolveEscalation(${task}, ${JSON.stringify(escalationId)}, ${JSON.stringify(pr)}, ${JSON.stringify(decision)}, ${JSON.stringify(by)}, ${JSON.stringify(from)})
process.exit(0)`
  const run = spawnSyncBudgeted(process.execPath, ['-e', script], {
    env: {
      ...stripVinayaEnv(),
      HOME: process.env.HOME,
      VINAYA_RUNTIME_DIR: process.env.VINAYA_RUNTIME_DIR,
      VINAYA_TASK: process.env.VINAYA_TASK,
      VINAYA_REPO: process.env.VINAYA_REPO
    },
    cwd: process.cwd(),
    encoding: 'utf8'
  })
  if (run.status !== 0) throw new Error(`the second process failed: ${run.stderr}`)
  return run.stderr
}

/**
 * An escalation is a person the harness asks and, later, their answer: `writeEscalationRecord` writes
 * `log.person.asked` and `resolveEscalation` writes `log.person.answered`. These drive both directly, in-process
 * for the asking and in a second process for the answering, and read back what the run's local copy holds.
 */
describe('writeEscalationRecord / resolveEscalation — the person the harness asks and their answer', () => {
  afterEach(() => {
    cleanupWorlds()
  })

  function escalationFacts(world: LoopWorld, overrides: Partial<EscalationFacts> = {}): EscalationFacts {
    return {
      task: world.task,
      round: 1,
      head: world.head,
      branch: world.branch,
      pr: world.prNumber,
      runId: 'run-1',
      agent: 'claude',
      reason: 'escalation',
      detail: 'a concrete, observed fact about this pause',
      briefHash: 'deadbeef',
      objectivesVersion: null,
      rulingOrdinal: 0,
      policyDigest: 'policy-digest',
      ...overrides
    }
  }

  /** The local copy of one world, read with the shared reader. */
  function copyOf(world: LoopWorld) {
    const logs = join(world.runtimeDir, 'logs')
    const folders = existsSync(logs)
      ? readdirSync(logs, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(logs, entry.name))
      : []
    return {
      asked: () => folders.flatMap((f) => storedEvents(f)).filter((e) => e.name === 'vinaya.person.asked'),
      spans: () => folders.flatMap((f) => storedSpans(f)).filter((s) => s.name.startsWith('vinaya.person ')),
      earlier: () => outboxLines(world).filter((e) => e.kind === 'handoff')
    }
  }

  it('asks one person, with the ruling command to answer, and asks nothing again on an idempotent rerun of the identical pause', async () => {
    const world = makeWorld()
    const facts = escalationFacts(world)

    await withWorldEnv(world, async () => {
      writeEscalationRecord(facts)
      writeEscalationRecord(facts)
    })

    const seen = copyOf(world)
    const asked = seen.asked()
    expect(asked).toHaveLength(1)
    expect(asked[0]?.attributes).toMatchObject({
      'vinaya.person.kind': 'authority',
      'vinaya.person.why': 'escalation',
      'vinaya.person.decision': 'ruling',
      'vinaya.person.how_to_answer': rulingCommand('pr', world.prNumber)
    })
    expect(seen.earlier()).toEqual([])
  })

  it.each(ALL_PAUSE_REASONS)(
    'a %s pause asks one person when its authority is not the driver’s own, and none otherwise',
    async (reason) => {
      const world = makeWorld()
      const facts = escalationFacts(world, { reason })

      await withWorldEnv(world, async () => {
        writeEscalationRecord(facts)
      })

      const driverOwn = PAUSE_REASON_PROFILE[reason].requestedAuthority === 'self'
      expect(copyOf(world).asked()).toHaveLength(driverOwn ? 0 : 1)
    }
  )

  it('a usage-limit pause still asks one person, and an automatic rate limit asks none', async () => {
    const usage = makeWorld()
    await withWorldEnv(usage, async () => {
      writeEscalationRecord(
        escalationFacts(usage, {
          reason: 'infrastructure',
          detail: "Usage limit: claude's usage limit was reached; resets later; a person may switch the agent."
        })
      )
    })
    expect(copyOf(usage).asked()).toHaveLength(1)

    const rate = makeWorld()
    await withWorldEnv(rate, async () => {
      writeEscalationRecord(escalationFacts(rate, { automaticRateLimit: true }))
    })
    expect(copyOf(rate).asked()).toHaveLength(0)
  })

  it('a resumed driver-own pause writes no person span and no question', async () => {
    const world = makeWorld()
    const facts = escalationFacts(world, { reason: 'ruling_posted' })
    const escalationId = escalationIdFor(facts.task, facts.round, facts.head)

    await withWorldEnv(world, async () => {
      writeEscalationRecord(facts)
      await resolveEscalation(facts.task, escalationId, facts.pr, 'resume', 'daniboomerang', `${facts.pr}-1`)
    })

    const seen = copyOf(world)
    expect(seen.asked()).toEqual([])
    expect(seen.spans()).toEqual([])
  })

  it('gives the pause reason’s first next action as how to answer when the run has no pull request', async () => {
    const world = makeWorld()
    const facts = escalationFacts(world, { pr: null })

    await withWorldEnv(world, async () => {
      writeEscalationRecord(facts)
    })

    expect(copyOf(world).asked()[0]?.attributes['vinaya.person.how_to_answer']).toBe(
      PAUSE_REASON_PROFILE.escalation.nextActions[0]
    )
  })

  it('a genuinely different pause colliding on the same round and head asks its own person', async () => {
    const world = makeWorld()
    const facts = escalationFacts(world)
    const collidingFacts = escalationFacts(world, { detail: 'a different pause condition, same round and head' })

    await withWorldEnv(world, async () => {
      writeEscalationRecord(facts)
      writeEscalationRecord(collidingFacts)
    })

    expect(copyOf(world).asked()).toHaveLength(2)
  })

  it('a resume resolved in another process ends the person span: one asked event and one whole span, no earlier-format handoff', async () => {
    const world = makeWorld()
    const facts = escalationFacts(world)
    const escalationId = escalationIdFor(facts.task, facts.round, facts.head)

    await withWorldEnv(world, async () => {
      writeEscalationRecord(facts)
      resolveInAnotherProcess(facts.task, escalationId, facts.pr, 'resume', 'daniboomerang')
    })

    const seen = copyOf(world)
    expect(seen.asked()).toHaveLength(1)
    const spans = seen.spans()
    expect(spans).toHaveLength(1)
    expect(spans[0]?.name).toBe('vinaya.person authority')
    expect(spans[0]?.attributes).toMatchObject({
      'vinaya.person.why': 'escalation',
      'vinaya.person.decision': 'ruling',
      'vinaya.person.answer': 'resume',
      'vinaya.person.answered_by': 'daniboomerang',
      'vinaya.person.how_to_answer': rulingCommand('pr', world.prNumber)
    })
    expect(seen.earlier()).toEqual([])
  })

  it('a cancel writes no answer, leaving the one asked event', async () => {
    const world = makeWorld()
    const facts = escalationFacts(world)
    const escalationId = escalationIdFor(facts.task, facts.round, facts.head)

    await withWorldEnv(world, async () => {
      writeEscalationRecord(facts)
      await resolveEscalation(facts.task, escalationId, facts.pr, 'cancel', 'daniboomerang', `${facts.pr}-1`)
    })

    const seen = copyOf(world)
    expect(seen.spans()).toEqual([])
    expect(seen.asked()).toHaveLength(1)
  })

  it('a replayed resolve is refused and writes no second person span', async () => {
    const world = makeWorld()
    const facts = escalationFacts(world)
    const escalationId = escalationIdFor(facts.task, facts.round, facts.head)

    await withWorldEnv(world, async () => {
      writeEscalationRecord(facts)
      await resolveEscalation(facts.task, escalationId, facts.pr, 'resume', 'daniboomerang', `${facts.pr}-1`)
      await expect(
        resolveEscalation(facts.task, escalationId, facts.pr, 'resume', 'daniboomerang', `${facts.pr}-2`)
      ).rejects.toThrow()
    })

    expect(copyOf(world).spans()).toHaveLength(1)
  })
})

describe('a pause that asked nobody records no answer', () => {
  afterEach(cleanupWorlds)

  it.each([
    ['the run', 'driver-self', 'infrastructure-retry'],
    ['a ruling', 'principal', '123-1']
  ])('a pause that asked nobody records no answer when %s resumes it', async (_who, by, from) => {
    const world = makeWorld()
    const facts = escalationFactsFor(world, { reason: 'infrastructure', retriedByItself: true })

    await withWorldEnv(world, async () => {
      raiseInAnotherProcess(facts)
      const escalationId = escalationIdFor(facts.task, facts.round, facts.head)
      const warnings = resolveInAnotherProcess(facts.task, escalationId, facts.pr, 'resume', by, from)
      expect(warnings).toBe('')
    })

    const seen = personRecordsOf(world)
    expect(seen.asked()).toEqual([])
    expect(seen.spans()).toEqual([])
  })
})

describe('an infrastructure pause comment says the run tries again', () => {
  const retries = 'The run tries again by itself, up to five times'
  const onlyThen = 'a Principal ruling is needed only once these tries are used up'
  const before = 'A Principal ruling is needed before this can continue'

  it('an infrastructure pause comment says the run tries again, on a pull request', () => {
    const body = renderPauseComment(682, 'infrastructure', 'the child exited')
    expect(body).toContain(retries)
    expect(body).toContain(onlyThen)
    expect(body).not.toContain(before)
  })

  it('an infrastructure pause comment says the run tries again, on the Issue, and keeps the marker line', () => {
    const body = renderNoPushStopComment(631, 'task/issue-631', 'infrastructure', 'the child exited', undefined, 2)
    expect(body).toContain(retries)
    expect(body).toContain(onlyThen)
    expect(body).not.toContain(before)
    expect(body).toContain(principalRulingMarker(631, 3))
    expect(body).toContain('vinaya task run --issue 631')
  })

  it('an infrastructure pause comment says the run tries again, and every other comment reads as before', () => {
    const others: [PauseReason, string, string, string][] = [
      ['escalation', 'a decision is needed', before, 'A Principal ruling is needed before this can continue. Post it'],
      [
        'infrastructure',
        rateLimitPauseDetail(2),
        'No Principal ruling is needed. Once the limit has reset, resume with:',
        'No Principal ruling is needed. Once the limit has reset, continue with:'
      ],
      [
        'infrastructure',
        "Usage limit: claude's usage limit was reached",
        'No Principal ruling is needed. Once the limit has reset, resume with:',
        'No Principal ruling is needed. Once the limit has reset, continue with:'
      ],
      [
        'infrastructure',
        FORGE_OUTAGE_PAUSE_DETAIL,
        'The run waits five minutes and continues once GitHub answers',
        'The run waits five minutes and continues once GitHub answers'
      ],
      [
        'sandbox_refused',
        'the sandbox refused a command',
        'the loop does not retry this by itself',
        'the loop does not retry this by itself'
      ]
    ]
    for (const [reason, detail, onPr, onIssue] of others) {
      const pr = renderPauseComment(682, reason, detail)
      const issue = renderNoPushStopComment(631, 'task/issue-631', reason, detail)
      expect(pr).toContain(onPr)
      expect(issue).toContain(onIssue)
      expect(pr).not.toContain(retries)
      expect(issue).not.toContain(retries)
    }
  })
})

// --- the run's effort -------------------------------------------------------------

describe('effort — held across every way a run continues', () => {
  afterEach(cleanupWorlds)

  it('effortForRun: the one given, else the held one, else medium; a held value outside the levels is ignored', () => {
    expect(effortForRun('high', 'low')).toBe('high')
    expect(effortForRun(undefined, 'low')).toBe('low')
    expect(effortForRun(undefined, undefined)).toBe('medium')
    expect(effortForRun(undefined, 'max')).toBe('medium')
  })

  it('every printed resume command carries --effort', () => {
    expect(noPushResumeArgv(7, 'task/issue-7', 'claude', 'opus', 'high')).toEqual([
      'task',
      'run',
      '--issue',
      '7',
      '--agent',
      'claude',
      '--model',
      'opus',
      '--effort',
      'high',
      '--runner',
      'vinaya-engine'
    ])
    expect(noPushResumeCommandFor(7, 'task/issue-7', 'codex', undefined, 'low')).toBe(
      'vinaya task run --issue 7 --agent codex --effort low --runner vinaya-engine'
    )
    expect(
      renderPauseComment(
        682,
        'infrastructure',
        undefined,
        { agent: 'codex', effort: 'high', branch: 'task/issue-7' },
        7
      )
    ).toContain('vinaya task run --issue 7 --agent codex --effort high --runner vinaya-engine')
    expect(
      renderNoPushStopComment(631, 'task/issue-631', 'escalation', 'refused', { agent: 'claude', effort: 'xhigh' })
    ).toContain('vinaya task run --issue 631 --agent claude --effort xhigh --runner vinaya-engine')
  })
})

describe('a repeated question', () => {
  afterEach(cleanupWorlds)

  /** Every record of a world's local copy, as the Log's own reader reads it. */
  function recordsOf(world: LoopWorld): OtelRecord[] {
    const logs = join(world.runtimeDir, 'logs')
    const lines = createLineReader('local-copy')
    return readdirSync(logs, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        readdirSync(join(logs, entry.name))
          .filter((name) => /\.(traces|logs)\.jsonl$/.test(name))
          .flatMap((name) => readFileSync(join(logs, entry.name, name), 'utf8').split('\n'))
      )
      .filter((line) => line.trim() !== '')
      .flatMap((line) => lines.readLine(line).records)
  }
  const askedOf = (world: LoopWorld) =>
    recordsOf(world).filter((r) => r.kind === 'started' && r.name === 'vinaya.person.asked')
  const spansOf = (world: LoopWorld) =>
    recordsOf(world).filter((r) => r.kind === 'span' && r.name.startsWith('vinaya.person '))
  const openIn = (world: LoopWorld, traceId: string) =>
    latestOpenStart(recordsOf(world), 'vinaya.person.asked', traceId)

  /** Raises the pause in another process, then repeats its question from this one, as the watch does. */
  async function repeat(facts: EscalationFacts): Promise<string> {
    raiseInAnotherProcess(facts)
    const escalationId = escalationIdFor(facts.task, facts.round, facts.head)
    const record = readEscalationRecord(facts.task, escalationId)
    if (record === null) throw new Error('the escalation was not stored')
    askPersonAgain(record)
    await runRecorder().drain()
    return escalationId
  }

  it('is not written for a pause the run retries by itself', async () => {
    const world = makeWorld()
    const facts = escalationFactsFor(world, { reason: 'infrastructure', retriedByItself: true })

    await withWorldEnv(world, async () => {
      await repeat(facts)
    })

    expect(personRecordsOf(world).asked()).toEqual([])
  })

  it('is a record of its own on the first question’s span, saying the same at the same time', async () => {
    const world = makeWorld()

    await withWorldEnv(world, async () => {
      await repeat(escalationFactsFor(world, { reason: 'infrastructure' }))
    })

    const [first, second, ...more] = askedOf(world)
    expect(more).toEqual([])
    expect(second?.spanId).toBe(first?.spanId)
    expect(second?.traceId).toBe(first?.traceId)
    expect(second?.time).toBe(first?.time)
    expect(second?.eventId).toBeTruthy()
    expect(second?.eventId).not.toBe(first?.eventId)
    for (const name of ['vinaya.person.why', 'vinaya.person.how_to_answer', 'vinaya.person.decision'])
      expect(second?.attributes[name]).toBe(first?.attributes[name])
  })

  it.each(['the same process', 'another process'])('is closed by one answer from %s', async (where) => {
    const world = makeWorld()
    const facts = escalationFactsFor(world, { reason: 'infrastructure' })

    await withWorldEnv(world, async () => {
      const escalationId = await repeat(facts)
      if (where === 'another process')
        resolveInAnotherProcess(facts.task, escalationId, facts.pr, 'resume', 'daniboomerang')
      else await resolveEscalation(facts.task, escalationId, facts.pr, 'resume', 'daniboomerang', `${facts.pr}-1`)
      await runRecorder().drain()
    })

    const first = askedOf(world)[0]
    expect(askedOf(world)).toHaveLength(2)
    expect(openIn(world, first?.traceId ?? '')).toBeUndefined()
    expect(spansOf(world)).toHaveLength(1)
    expect(spansOf(world)[0]?.startTime).toBe(first?.time)
  })

  it('belongs to the run of the second raise when the pause was raised twice', async () => {
    const world = makeWorld()
    const facts = escalationFactsFor(world, { reason: 'infrastructure', runId: 'run-1' })
    let secondRaisedAt = ''

    await withWorldEnv(world, async () => {
      raiseInAnotherProcess(facts)
      await new Promise((resolve) => setTimeout(resolve, 5))
      const escalationId = await repeat({ ...facts, runId: 'run-2' })
      secondRaisedAt = readEscalationRecord(facts.task, escalationId)?.recordedAt ?? ''
      await resolveEscalation(facts.task, escalationId, facts.pr, 'resume', 'daniboomerang', `${facts.pr}-1`)
      await runRecorder().drain()
    })

    const [first, repeated, ...more] = [...askedOf(world)].sort((a, b) => (BigInt(a.time) < BigInt(b.time) ? -1 : 1))
    expect(more).toEqual([])
    expect(repeated?.traceId).not.toBe(first?.traceId)
    expect(repeated?.time).toBe(String(BigInt(Date.parse(secondRaisedAt)) * 1_000_000n))
    expect(openIn(world, repeated?.traceId ?? '')).toBeUndefined()
    expect(spansOf(world)).toHaveLength(1)
    expect(spansOf(world)[0]?.traceId).toBe(repeated?.traceId)
    expect(spansOf(world)[0]?.startTime).toBe(repeated?.time)
    // The first run's question stays open, as it does with no repeat.
    expect(openIn(world, first?.traceId ?? '')?.time).toBe(first?.time)
  })
})

describe('reraiseSpentEscalation reads the held pause under the claim that replaces its escalation', () => {
  it('takes the escalation another caller moved the pause to while this one was claiming it', () => {
    const task = 561
    const id = `${task}-1-headsha1`
    const acquired = acquireOwnership(deps, task, 'fixture')
    if (!acquired.acquired) throw new Error('fixture: could not acquire epoch')
    writeEscalation(deps, task, acquired.epoch, {
      escalationId: id,
      round: 1,
      head: 'headsha1',
      branch: 'task/x/1',
      pr: null,
      runId: 'run-1',
      pid: 12345,
      host: 'test-host',
      agent: 'claude',
      reason: 'escalation',
      attemptedRecovery: 'none',
      requestedDecision: 'resume or cancel',
      recipient: 'principal',
      briefHash: null,
      objectivesVersion: null,
      rulingOrdinal: 0,
      policyDigest: 'digest',
      recordedAt: '2026-01-02T00:00:00.000Z'
    })
    consumeResolutionOnce(deps, task, acquired.epoch, {
      escalationId: id,
      decision: 'resume',
      authenticatedBy: 'principal-1',
      authenticatedFrom: `issue-${task}-1`,
      consumedAt: '2026-01-01T00:00:00.000Z'
    })
    const held = {
      task,
      prNumber: null,
      round: 1,
      head: 'headsha1',
      branch: 'task/x/1',
      reason: 'escalation' as const,
      pausedAt: '2026-01-02T00:00:00.000Z',
      escalationId: id
    }
    writePauseState(dir, held)
    // The other caller moves the pause as this one writes its ownership claim.
    const claiming: ControlStoreDeps = {
      ...deps,
      pid: () => {
        writePauseState(dir, { ...held, escalationId: `${id}-2` })
        return process.pid
      }
    }

    expect(reraiseSpentEscalation(dir, held, id, claiming)).toBe(`${id}-2`)
    expect(readEscalation(deps, task, `${id}-2`).status).toBe('absent')
  })
})
