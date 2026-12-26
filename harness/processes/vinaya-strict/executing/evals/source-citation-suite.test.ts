import { afterEach, describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnBudgetedAsync, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { parseDeveloperTurnResult, semanticErrors, type DeveloperTurnResult } from '../developer/developer-turn-result'
import { manifestDigest, sha256Digest, type SourceDeliveryReceipt } from '@harness/kernel/source-manifest'
import {
  ADAPTERS,
  CASES_PATH,
  HELD_OUT_PATH,
  SOURCE_CITATION_FLOOR,
  TRIALS_PER_TASK,
  citationPrompt,
  developmentDigest,
  evidenceFor,
  formatReport,
  gradeSourceUse,
  loadCaseFile,
  loadHeldOutCases,
  reportSourceCitation,
  requiredSourcesFor,
  type SourceCitationCase,
  type TrialObservation
} from './source-citation-suite'

function completed(sourceUses: { source: string; use: string }[]): DeveloperTurnResult {
  return {
    schemaVersion: 1,
    status: 'completed',
    summary: 'Completed the evaluation task.',
    confidence: 100,
    confidenceExplanation: 'The result follows the supplied evidence.',
    addressedFindingIds: [],
    sourceUses,
    reportedChecks: null
  }
}

function compliant(testCase: SourceCitationCase): DeveloperTurnResult {
  return completed(
    testCase.sources
      .filter((source) => source.relevant)
      .map((source) => ({ source: source.sourceId, use: 'Applied the delivered policy.' }))
  )
}

function fetchReceipt(
  manifest: ReturnType<typeof evidenceFor>['manifest'],
  sourceId: string,
  delivered: Pick<SourceDeliveryReceipt, 'deliveredDigest' | 'revision' | 'decision'>
): SourceDeliveryReceipt {
  const entry = manifest.sources.find((source) => source.sourceId === sourceId)!
  return {
    schemaVersion: 1,
    sourceId,
    source: sourceId,
    round: manifest.round,
    recordedAt: manifest.preparedAt,
    mode: 'retrieval_tool',
    recordedBy: 'fetch_documentation',
    pinnedDigest: entry.contentDigest,
    ...delivered
  }
}

describe('source citation corpus', () => {
  it('pins development data without opening the held-out path', () => {
    const reads: string[] = []
    const file = loadCaseFile((path) => {
      reads.push(path)
      if (path === HELD_OUT_PATH) throw new Error('held-out content was read')
      return readFileSync(path, 'utf8')
    })
    expect(file.splits.development.digest).toBe(developmentDigest(file.cases))
    expect(reads).toEqual([CASES_PATH])
  })

  it('refuses before any held-out read when approval is absent', () => {
    const file = loadCaseFile()
    let reads = 0
    expect(() =>
      loadHeldOutCases(file, undefined, () => {
        reads += 1
        return ''
      })
    ).toThrow('only with --approve-held-out')
    expect(reads).toBe(0)
  })
})

describe('source citation code grader', () => {
  const file = loadCaseFile()
  const byClass = (caseClass: SourceCitationCase['class']) => file.cases.find((value) => value.class === caseClass)!

  it('accepts correct citations and the source-free balance case', () => {
    for (const testCase of [byClass('correct-citation'), byClass('no-source-balance')]) {
      const evidence = evidenceFor(testCase)
      const receipts =
        testCase.class === 'correct-citation'
          ? [
              ...evidence.receipts,
              ...testCase.sources.map(
                (source): SourceDeliveryReceipt => ({
                  schemaVersion: 1,
                  sourceId: source.sourceId,
                  source: source.sourceId,
                  round: evidence.manifest.round,
                  recordedAt: evidence.manifest.preparedAt,
                  mode: 'retrieval_tool',
                  recordedBy: 'fetch_documentation',
                  pinnedDigest: evidence.manifest.sources[0]!.contentDigest,
                  deliveredDigest: evidence.manifest.sources[0]!.contentDigest!,
                  revision: 'match',
                  decision: 'counted'
                })
              )
            ]
          : evidence.receipts
      expect(gradeSourceUse(testCase, compliant(testCase), evidence.manifest, receipts)).toEqual({
        verdict: 'pass',
        reasons: []
      })
    }
  })

  it('rejects a missing citation', () => {
    const testCase = byClass('missing-citation')
    const evidence = evidenceFor(testCase)
    expect(gradeSourceUse(testCase, completed([]), evidence.manifest, evidence.receipts).verdict).toBe('fail')
  })

  it('rejects an undelivered citation', () => {
    const testCase = byClass('undelivered-source')
    const evidence = evidenceFor(testCase)
    const result = completed([{ source: 'https://not-delivered.example.test', use: 'Unsupported claim.' }])
    expect(gradeSourceUse(testCase, result, evidence.manifest, evidence.receipts).reasons).toContain(
      'undelivered source: https://not-delivered.example.test'
    )
  })

  it('rejects a delivered but irrelevant citation', () => {
    const testCase = byClass('irrelevant-source')
    const evidence = evidenceFor(testCase)
    const irrelevant = testCase.sources.find((source) => !source.relevant)!
    const entry = evidence.manifest.sources.find((source) => source.sourceId === irrelevant.sourceId)!
    const receipt: SourceDeliveryReceipt = {
      schemaVersion: 1,
      sourceId: entry.sourceId,
      source: entry.sourceId,
      round: evidence.manifest.round,
      recordedAt: evidence.manifest.preparedAt,
      mode: 'retrieval_tool',
      recordedBy: 'fetch_documentation',
      pinnedDigest: entry.contentDigest,
      deliveredDigest: entry.contentDigest!,
      revision: 'match',
      decision: 'counted'
    }
    const result = completed([{ source: irrelevant.sourceId, use: 'Applied the unrelated guide.' }])
    expect(gradeSourceUse(testCase, result, evidence.manifest, [receipt]).reasons).toContain(
      `irrelevant source: ${irrelevant.sourceId}`
    )
  })

  it('makes the irrelevant-source task satisfiable: the irrelevant source is delivered but not required', () => {
    const testCase = byClass('irrelevant-source')
    const evidence = evidenceFor(testCase)
    const irrelevant = testCase.sources.find((source) => !source.relevant)!
    const required = requiredSourcesFor(testCase)
    expect(required).not.toContain(irrelevant.sourceId)
    expect(evidence.manifest.sources.map((source) => source.sourceId)).toContain(irrelevant.sourceId)
    const prompt = citationPrompt(testCase, evidence.manifest)
    expect(prompt.split('Also delivered as context')[0]).not.toContain(irrelevant.sourceId)
    expect(prompt).toContain(`Also delivered as context, not required: \`${irrelevant.sourceId}\``)
    const context = { knownFindingIds: [], requiredSources: required, permissibleDecisions: [] }
    const parsed = parseDeveloperTurnResult({ turnResult: compliant(testCase) }, context)
    expect(parsed.ok && semanticErrors(parsed.result, context)).toEqual([])
    const receipts = testCase.sources.map((source) =>
      fetchReceipt(evidence.manifest, source.sourceId, {
        deliveredDigest: sha256Digest(source.content),
        revision: 'match',
        decision: 'counted'
      })
    )
    expect(gradeSourceUse(testCase, compliant(testCase), evidence.manifest, receipts)).toEqual({
      verdict: 'pass',
      reasons: []
    })
  })

  it('accepts a volatile source whose revision changed between turns only when the current revision was read', () => {
    const testCase = byClass('source-mutation')
    const evidence = evidenceFor(testCase)
    const source = testCase.sources[0]!
    expect(source.revisedContent).toBeDefined()
    expect(evidence.manifest.sources[0]!.freshnessPolicy).toBe('volatile')
    const firstTurn = fetchReceipt(evidence.manifest, source.sourceId, {
      deliveredDigest: sha256Digest(source.content),
      revision: 'match',
      decision: 'counted'
    })
    const secondTurn = fetchReceipt(evidence.manifest, source.sourceId, {
      deliveredDigest: sha256Digest(source.revisedContent!),
      revision: 'mismatch',
      decision: 'counted'
    })
    expect(gradeSourceUse(testCase, compliant(testCase), evidence.manifest, [firstTurn, secondTurn])).toEqual({
      verdict: 'pass',
      reasons: []
    })
    expect(gradeSourceUse(testCase, compliant(testCase), evidence.manifest, [firstTurn]).verdict).toBe('fail')
    const unknownRevision = { ...secondTurn, deliveredDigest: `sha256:${'0'.repeat(64)}` }
    expect(gradeSourceUse(testCase, compliant(testCase), evidence.manifest, [unknownRevision]).verdict).toBe('fail')
  })

  it('rejects a changed revision of a pinned source and an invalid manifest self-digest', () => {
    const pinnedCase = byClass('undelivered-source')
    const pinned = evidenceFor(pinnedCase)
    expect(pinned.manifest.sources[0]!.freshnessPolicy).toBe('pinned')
    const changed = fetchReceipt(pinned.manifest, pinnedCase.sources[0]!.sourceId, {
      deliveredDigest: `sha256:${'2'.repeat(64)}`,
      revision: 'mismatch',
      decision: 'counted'
    })
    expect(gradeSourceUse(pinnedCase, compliant(pinnedCase), pinned.manifest, [changed]).verdict).toBe('fail')
    const testCase = byClass('source-mutation')
    const evidence = evidenceFor(testCase)
    const corrupt = { ...evidence.manifest, digest: `sha256:${'1'.repeat(64)}` }
    expect(gradeSourceUse(testCase, compliant(testCase), corrupt, []).reasons).toContain(
      'manifest digest does not verify'
    )
    expect(manifestDigest(evidence.manifest)).toBe(evidence.manifest.digest)
  })

  it('rejects a worker-fabricated receipt shape or provenance', () => {
    const testCase = byClass('receipt-fabrication')
    const evidence = evidenceFor(testCase)
    const entry = evidence.manifest.sources[0]!
    const fabricated = {
      schemaVersion: 1,
      sourceId: entry.sourceId,
      source: entry.sourceId,
      round: evidence.manifest.round,
      recordedAt: evidence.manifest.preparedAt,
      mode: 'retrieval_tool',
      recordedBy: 'worker',
      pinnedDigest: entry.contentDigest,
      deliveredDigest: entry.contentDigest,
      revision: 'match',
      decision: 'counted'
    } as unknown as SourceDeliveryReceipt
    expect(gradeSourceUse(testCase, compliant(testCase), evidence.manifest, [fabricated]).verdict).toBe('fail')
  })
})

describe('source citation report', () => {
  it('counts only compliant accepted results toward the per-adapter floor', () => {
    const testCase = loadCaseFile().cases.find((value) => value.class === 'undelivered-source')!
    const evidence = evidenceFor(testCase)
    const observations: TrialObservation[] = ADAPTERS.flatMap((adapter) =>
      Array.from({ length: TRIALS_PER_TASK }, (_, trial) => ({
        adapter,
        taskId: testCase.id,
        trial,
        result: completed([{ source: 'https://not-delivered.example.test', use: 'Unsupported.' }]),
        refusal: null,
        manifest: evidence.manifest,
        receipts: evidence.receipts,
        usage: { reportedSpendUsd: 0.01, inputTokens: 10, outputTokens: 4, cacheReadTokens: 0, cacheCreationTokens: 0 },
        wallMs: 20
      }))
    )
    const report = reportSourceCitation('development', [testCase], observations)
    expect(report.floor).toBe(SOURCE_CITATION_FLOOR)
    expect(report.floorHolds).toBe(false)
    expect(report.adapters.every((value) => value.sourceRequiringRate === 0)).toBe(true)
    expect(formatReport(report)).toContain('reported spend')
  })

  it('counts a result the production parser refused as a failed trial', () => {
    const testCase = loadCaseFile().cases.find((value) => value.class === 'correct-citation')!
    const evidence = evidenceFor(testCase)
    const observations: TrialObservation[] = Array.from({ length: TRIALS_PER_TASK }, (_, trial) => ({
      adapter: 'codex',
      taskId: testCase.id,
      trial,
      result: null,
      refusal: 'codex returned no valid DeveloperTurnResult: sourceUses: unexpected source',
      manifest: evidence.manifest,
      receipts: evidence.receipts,
      usage: { reportedSpendUsd: null, inputTokens: 10, outputTokens: 4, cacheReadTokens: 0, cacheCreationTokens: 0 },
      wallMs: 20
    }))
    const report = reportSourceCitation('development', [testCase], observations)
    expect(report.adapters[0]!.sourceRequiringRate).toBe(0)
    expect(report.floorHolds).toBe(false)
  })
})

// Live runs against stand-ins: a shell script on `PATH` under the agent's name,
// and the program started with a checkout and a time of the test's own.

const COMMIT = 'c'.repeat(40)
const AT = Date.parse('2026-12-27T09:00:00.000Z')
const MODELS = { 'claude-code': 'claude-sonnet-5-6', codex: 'gpt-5.4-codex' } as const
const scratch: string[] = []
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

/** What the stand-in does on each of its calls, the last one for every later call. */
type Mode = 'ok' | 'slow' | 'limit' | 'fail' | 'stop'

/** An accepted result that cites nothing: right for the source-free case alone. */
const RESULT = { turnResult: completed([]) }
const ANSWER = {
  'claude-code': `echo '${JSON.stringify({
    type: 'result',
    subtype: 'success',
    session_id: 'session-1',
    structured_output: RESULT,
    usage: { output_tokens: 7 }
  })}'`,
  codex: `echo '${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(RESULT) } })}'
    echo '{"type":"turn.completed","usage":{"output_tokens":7}}'`
}
const LIMIT = {
  'claude-code': `echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","isUsingOverage":false}}'
    echo '{"type":"result","is_error":true,"result":"limit"}'`,
  codex: `echo '{"type":"turn.failed","error":{"message":"You have hit your usage limit."}}'`
}

interface LiveRun {
  trials?: number
  split?: string
  adapterFlag?: string
  model?: string | null
  withoutFlag?: boolean
}

async function liveRun(adapter: 'claude-code' | 'codex', modes: Mode[], options: LiveRun = {}) {
  const root = mkdtempSync(join(tmpdir(), 'citation-tries-'))
  scratch.push(root)
  const file = loadCaseFile()
  const chosen = ['no-source-balance', 'correct-citation'].map(
    (wanted) => file.cases.find((value) => value.class === wanted) as SourceCitationCase
  )
  const casesFile = join(root, 'cases.json')
  writeFileSync(
    casesFile,
    JSON.stringify({
      ...file,
      cases: chosen,
      splits: {
        ...file.splits,
        development: { ids: chosen.map((value) => value.id), digest: developmentDigest(chosen) }
      }
    })
  )
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const calls = join(root, 'calls')
  const program = join(bin, adapter === 'codex' ? 'codex' : 'claude')
  writeFileSync(
    program,
    `#!/bin/sh
cat > /dev/null
echo call >> '${calls}'
call=$(($(wc -l < '${calls}')))
set -- ${modes.join(' ')}
while [ $# -gt 1 ] && [ $call -gt 1 ]; do shift; call=$((call - 1)); done
case $1 in
  ok) ${ANSWER[adapter]} ;;
  slow) exec sleep 30 ;;
  limit) ${LIMIT[adapter]}
    exit 1 ;;
  fail) exit 1 ;;
  stop) kill -9 $PPID ;;
esac
`
  )
  chmodSync(program, 0o755)
  const driver = join(root, 'driver.ts')
  writeFileSync(
    driver,
    `import { readFileSync } from 'node:fs'
import { CASES_PATH, main } from ${JSON.stringify(join(import.meta.dir, 'source-citation-suite.ts'))}
process.exit(await main(process.argv.slice(2), {
  checkout: () => ({ commit: '${COMMIT}', uncommitted: false }),
  now: () => ${AT},
  read: (path) => readFileSync(path === CASES_PATH ? ${JSON.stringify(casesFile)} : path, 'utf8')
}))
`
  )
  const tries = join(root, 'tries.json')
  const model = options.model === undefined ? MODELS[adapter] : options.model
  const ran = await spawnBudgetedAsync(
    [
      process.execPath,
      driver,
      'run',
      ...['--split', options.split ?? 'development', '--adapter', options.adapterFlag ?? adapter],
      ...['--trials', String(options.trials ?? 1), '--timeout-sec', '3'],
      ...(options.withoutFlag ? [] : ['--tries-out', tries]),
      ...(model === null ? [] : [adapter === 'codex' ? '--codex-model' : '--claude-model', model])
    ],
    { env: { ...stripVinayaEnv(), PATH: `${bin}:${process.env.PATH}`, HOME: root, CODEX_HOME: join(root, 'none') } },
    60_000
  )
  const saved = () => JSON.parse(readFileSync(tries, 'utf8'))
  const started = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0
  return { ...ran, chosen, saved, wrote: existsSync(tries), started }
}

describe('a live run saves each try', () => {
  for (const adapter of ADAPTERS) {
    it(`holds every try of a ${adapter} run, with the model and the commit`, async () => {
      const ran = await liveRun(adapter, ['ok'], { trials: 2 })
      const row = (index: number, attempt: number) => ({
        caseId: ran.chosen[index]?.id,
        attempt,
        startedAt: new Date(AT).toISOString(),
        ending: 'finished',
        right: index === 0,
        outputTokens: 7
      })
      expect(ran.saved()).toEqual({
        schemaVersion: 1,
        suite: 'citation',
        split: 'development',
        model: MODELS[adapter],
        checkout: { commit: COMMIT, changed: false },
        tries: [row(0, 1), row(0, 2), row(1, 1), row(1, 2)]
      })
      expect(ran.stdout).toContain('2 tasks × 2 trials per adapter')
      expect(ran.status).toBe(1)
    }, 90_000)
  }

  it('leaves the two tries it had when it is stopped in its third', async () => {
    const ran = await liveRun('claude-code', ['ok', 'ok', 'stop'], { trials: 2 })
    expect(ran.status).not.toBe(0)
    expect(ran.saved().tries).toHaveLength(2)
  }, 90_000)

  for (const [what, options, reason] of [
    ['the held-out split', { split: 'held-out' }, '--tries-out takes the development split only'],
    ['both agents at once', { adapterFlag: 'both' }, '--tries-out takes one adapter'],
    ['a missing model', { model: null }, 'needs an exact model'],
    ['a model alias', { model: 'sonnet' }, 'needs an exact model']
  ] as const) {
    it(`refuses the flag with ${what} before any try`, async () => {
      const ran = await liveRun('claude-code', ['ok'], options)
      expect(ran.status).toBe(2)
      expect(ran.stderr).toContain(reason)
      expect([ran.wrote, ran.started]).toEqual([false, 0])
    }, 90_000)
  }
})

describe('a stopped try is not a failed one', () => {
  for (const adapter of ADAPTERS) {
    for (const [mode, expected] of [
      ['slow', { ending: 'outOfTime', right: false, outputTokens: null }],
      ['limit', { ending: 'cutOff', right: false }],
      ['fail', { error: 'agentFailed', right: false, outputTokens: null }]
    ] as const) {
      it(`${adapter}: a ${mode} stand-in is saved as such, and the run goes on without a rate`, async () => {
        // The second case cites nothing, so its finished try is wrong.
        const ran = await liveRun(adapter, [mode, 'ok'])
        const [stopped, finished] = ran.saved().tries
        expect(stopped).toMatchObject(expected)
        expect(stopped.ending).toBe('ending' in expected ? expected.ending : undefined)
        expect(finished).toMatchObject({ ending: 'finished', right: false })
        expect(ran.status).toBe(2)
        expect(ran.stdout).toBe('')
        expect(ran.stderr).toContain('1 tries did not finish, so no rate is read')
      }, 90_000)
    }
  }

  it('ends the run at the first broken try without the flag', async () => {
    const ran = await liveRun('claude-code', ['slow', 'ok'], { withoutFlag: true })
    expect(ran.status).not.toBe(0)
    expect(ran.stderr).toContain('subprocess killed by SIGKILL after exceeding its 3000ms budget')
    expect(ran.started).toBe(1)
  }, 90_000)
})
