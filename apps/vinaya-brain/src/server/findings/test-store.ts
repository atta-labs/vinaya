/** A made-up checkout, its runtime folder and runs, for the Findings and Proposals tests. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store.ts'
import { known, type RunSummary, unknown } from '@harness/kernel/telemetry/statistics/summary.ts'
import { type NewProposal, storeProposal } from '@harness/workflow/tools/council/store.ts'
import type { RouteHandler } from '../host.ts'
import { findingsPlaceOf, resolveBrainRepositories, statisticsPlaceOf } from '../repositories.ts'

export const NEWEST = Date.parse('2026-12-07T00:00:00.000Z')
const DAY = 86_400_000

export const daysBefore = (days: number): string => new Date(NEWEST - days * DAY).toISOString()

const none = () => unknown('not recorded')

/** A run of `task` that failed `lint`, reached `rounds` rounds and stood stopped for twenty minutes. */
export function run(n: number, days: number, task: string, rounds = 3): RunSummary {
  const startedAt = daysBefore(days)
  return {
    runId: known(`r${n}`),
    traceId: String(n).padStart(32, '0'),
    workRef: known(task),
    startedAt: known(startedAt),
    endedAt: known(startedAt),
    finished: true,
    outcome: known('ok'),
    stopRule: known('approved'),
    rounds: known(rounds),
    totalMs: known(600_000),
    timeToGreenMs: known(500_000),
    pauses: 1,
    pauseEntries: known([
      {
        round: 1,
        why: 'blocked',
        cause: 'red-ci',
        verifiedCause: null,
        startedAt: known(startedAt),
        end: known({ at: new Date(Date.parse(startedAt) + 1_200_000).toISOString() }),
        ruling: none()
      }
    ]),
    checkJudged: known({
      lint: {
        toolCalls: known(10),
        toolRefused: known(0),
        refusalReasons: known({}),
        checkRuns: known(4),
        notPassed: known(2)
      }
    }),
    waitedMs: known(0),
    seats: [],
    agentClockMs: known(1),
    roundSummaries: [],
    checks: none(),
    failedNames: none(),
    notPassed: [],
    checkTimeMs: none(),
    phaseTimeMs: none(),
    processName: known('vinaya'),
    processVersion: known('1.0.0'),
    flowVersion: none(),
    processDigest: none(),
    pullRequestNumber: none(),
    pullRequestState: none(),
    reverts: 0,
    incidents: 0
  } as unknown as RunSummary
}

export type Checkout = ReturnType<typeof checkout>

/** A checkout whose configuration keeps its runtime folder beside it, resolved as the Brain resolves one. */
export function checkout(config: Record<string, unknown> = {}, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'brain-findings-'))
  const repoRoot = join(root, 'checkout')
  const runtimeDir = join(root, 'runtime')
  mkdirSync(repoRoot)
  mkdirSync(runtimeDir)
  writeFileSync(join(repoRoot, 'vinaya.config.json'), JSON.stringify({ runtimeDir, ...config }))
  const [repository] = resolveBrainRepositories([{ root: repoRoot, remote: { owner: 'acme', repo: 'one' } }], { env })
  const place = repository && statisticsPlaceOf(repository)
  if (!repository || !place || !findingsPlaceOf(repository)) throw new Error('the checkout did not resolve')
  return { root, repoRoot, runtimeDir, repository, place, remove: () => rmSync(root, { recursive: true, force: true }) }
}

export async function keep(storeDir: string, runs: readonly RunSummary[]): Promise<void> {
  const store = createStatisticsStore(storeDir)
  for (const summary of runs) await store.put(summary)
}

/** Stores a proposal of the finding `kind`/`key`, `days` before the newest run. */
export function propose(
  runtimeDir: string,
  days: number,
  input: { kind?: string; key: string; established?: boolean; cause?: string }
) {
  const established = input.established ?? true
  return storeProposal(
    runtimeDir,
    {
      finding: { kind: input.kind ?? 'pause', key: input.key, detail: `about ${input.key}`, count: 3 },
      coverage: {},
      runs: { behind: 1, read: [], unreadable: [] },
      established,
      cause: established ? (input.cause ?? 'a cause') : null,
      kind: null,
      change: null,
      expectedEffect: null,
      missingEvidence: established ? null : 'the records stop early',
      against: [],
      citations: [],
      agent: 'claude-code',
      model: null,
      commit: 'abc',
      date: daysBefore(days)
    } as unknown as NewProposal,
    new Date(NEWEST - days * DAY)
  )
}

/** Calls a route handler with a request for `path` and returns the status, the text and the JSON it answered. */
export async function call(handler: RouteHandler, path: string, method = 'GET') {
  let text = ''
  const res = {
    statusCode: 200,
    setHeader: () => {},
    end: (body?: string) => {
      text = body ?? ''
    }
  } as unknown as ServerResponse
  await handler({ method, url: path } as IncomingMessage, res)
  return { status: res.statusCode, text, json: text ? JSON.parse(text) : null }
}

/** Keeps in the store the record of a proposal stored under another runtime folder, as collecting another machine's would. */
export async function collectElsewhere(storeDir: string, proposal: ReturnType<typeof propose>): Promise<void> {
  const { decisions: _decisions, ...content } = proposal
  const { kind, key } = proposal.finding
  await createStatisticsStore(storeDir).putFindingRecord({
    record: 'proposal',
    eventId: `w:${proposal.id}`,
    at: proposal.date,
    proposalId: proposal.id,
    finding: { kind, key },
    proposal: content
  })
}
