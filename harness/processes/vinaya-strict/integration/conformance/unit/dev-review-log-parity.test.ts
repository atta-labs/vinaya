import { describe, expect, it } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import corpus from '@harness/workflow/fixtures/dev-review-engine-scenarios.json'
import stated from '@harness/workflow/fixtures/dev-review-engine-log-records.json'
import type { LogSinkDeps, ResolvedLogDestination } from '@harness/kernel/log/log-sink.js'
import { RUNTIME_DIR_ENV_KEY } from '@harness/kernel/run-paths.js'
import { type CorpusSink, storedEngineScenario } from '@harness/workflow/tests/engine-corpus-store.js'

/**
 * The Engine's Log records for every corpus scenario, checked against the records stated for it.
 *
 * Each scenario runs on the Engine with each agent through a sink that records to the scenario's own Log folder. Its
 * records — the events and the spans the run wrote — are read from that folder, each reduced to its name and its
 * fields, and compared with the scenario's list in `dev-review-engine-log-records.json`. A field whose value names this run (an id, a
 * sequence number, a commit, a time, the process's own version) is compared for presence only; a commit sha and the
 * agent's name inside a value are masked, so both agents must record the same list.
 */

/** The shared sink, recording to the scenario's own Log folder whatever the machine's config names. */
const recording = (env: NodeJS.ProcessEnv): ResolvedLogDestination => ({
  kind: 'folder',
  folder: join(env[RUNTIME_DIR_ENV_KEY]!, 'logs')
})
const RECORDING_SINK: Partial<LogSinkDeps> = {
  resolveLogDestination: (_repo, env) => recording(env),
  unresolvedLogDestination: recording
}
/** The same sink as the corpus store names it: a recorded run is its own entry, apart from a run given no sink. */
const STORED_RECORDING_SINK: CorpusSink = { kind: 'recording-runtime-logs', deps: RECORDING_SINK }

const AGENTS = ['claude', 'codex'] as const

/** The fields whose values name this run: only whether each is present is compared. */
const IDENTITY = new Set<string>([
  'vinaya.run.id',
  'vinaya.event.id',
  'vinaya.seq',
  'vinaya.writer.id',
  'vinaya.span.parent_id',
  'vinaya.person.key',
  'vinaya.round.start_commit',
  'vinaya.input.brief',
  'vinaya.input.policy',
  'vinaya.input.objectives',
  'vinaya.process.version',
  'vinaya.run.total_ms',
  'vinaya.run.time_to_green_ms',
  // The vendor's own wording for a turn whose usage it did not report differs by agent.
  'vinaya.usage.unknown_reason'
])

/** The record attribute value, in its plain form. */
type AttributeValue = {
  stringValue?: string
  intValue?: number | string
  boolValue?: boolean
  doubleValue?: number
  arrayValue?: { values?: AttributeValue[] }
}
interface RunRecord {
  name: string
  attributes?: { key: string; value: AttributeValue }[]
}

function plain(value: AttributeValue): unknown {
  if (value.arrayValue !== undefined) return (value.arrayValue.values ?? []).map(plain)
  return value.stringValue ?? value.intValue ?? value.boolValue ?? value.doubleValue ?? null
}

/** A commit sha and the agent the run was dispatched under, inside a value. */
function masked(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(masked)
  if (typeof value !== 'string') return value
  return value.replace(/\b[0-9a-f]{40}\b/g, '<sha>').replace(/\b(claude|codex)\b/g, '<agent>')
}

/** One record in its stated form: its kind and name, then each field as `key=value`, sorted by key. */
function statedForm(kind: 'event' | 'span', record: RunRecord): string {
  const fields = (record.attributes ?? [])
    .map(({ key, value }) => [key, IDENTITY.has(key) ? '<present>' : JSON.stringify(masked(plain(value)))] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
  return [`${kind} ${String(masked(record.name))}`, ...fields].join(' | ')
}

/** Every record under a Log folder, in its stated form, sorted: the order files are written in is not a fact. */
function recordsUnder(logsRoot: string): string[] {
  const lines = (suffix: string): Record<string, any>[] =>
    !existsSync(logsRoot)
      ? []
      : readdirSync(logsRoot).flatMap((segment) => {
          const folder = join(logsRoot, segment)
          const names = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(suffix)) : []
          return names.flatMap((name) =>
            readFileSync(join(folder, name), 'utf8')
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line) as Record<string, any>)
          )
        })
  const spans = lines('.traces.jsonl').flatMap((r) =>
    (r.resourceSpans ?? []).flatMap((g: any) => (g.scopeSpans ?? []).flatMap((s: any) => s.spans ?? []))
  ) as RunRecord[]
  const events = lines('.logs.jsonl').flatMap((r) =>
    (r.resourceLogs ?? []).flatMap((g: any) =>
      (g.scopeLogs ?? []).flatMap((s: any) =>
        (s.logRecords ?? []).map((l: any) => ({ name: l.eventName, attributes: l.attributes }))
      )
    )
  ) as RunRecord[]
  return [...events.map((e) => statedForm('event', e)), ...spans.map((s) => statedForm('span', s))].sort()
}

/** Every record the run wrote that is not stated, and every stated record it did not write. */
function recordDifferences(stated: readonly string[], recorded: readonly string[]): string[] {
  const remaining = [...recorded]
  const out: string[] = []
  for (const record of stated) {
    const at = remaining.indexOf(record)
    if (at === -1) out.push(`missing: ${record}`)
    else remaining.splice(at, 1)
  }
  for (const record of remaining) out.push(`unexpected: ${record}`)
  return out
}

/**
 * A defect the Engine is known to record: the stated records give `field` its `stated` value, and a recorded `record`
 * whose `field` holds `recorded` instead is read as the stated one. The check fails once no run records it any more.
 */
interface KnownDefect {
  record: string
  field: string
  stated: string
  recorded: string
  reason: string
}

/** The recorded records with each known defect read as its stated value, and how many records each defect changed. */
function withKnownDefects(
  recorded: readonly string[],
  defects: readonly KnownDefect[]
): { records: string[]; seen: number[] } {
  const seen = defects.map(() => 0)
  const records = recorded.map((record) => {
    const parts = record.split(' | ')
    return parts
      .map((part) => {
        const at = defects.findIndex((d) => parts[0] === d.record && part === `${d.field}=${d.recorded}`)
        if (at === -1) return part
        seen[at] = (seen[at] ?? 0) + 1
        return `${defects[at]!.field}=${defects[at]!.stated}`
      })
      .join(' | ')
  })
  return { records, seen }
}

const scenarios = corpus.scenarios as Array<{ id: string }>
const statedLog = stated.scenarios as Record<string, string[] | undefined>
const logOf = (id: string): string[] => statedLog[id] ?? []
const KNOWN_DEFECTS = stated.knownDefects as KnownDefect[]

describe('the Engine Log records of every corpus scenario', () => {
  it('states the records of every corpus scenario, and of no other', () => {
    expect(scenarios.filter((scenario) => logOf(scenario.id).length === 0).map((scenario) => scenario.id)).toEqual([])
    expect(Object.keys(statedLog).sort()).toEqual(scenarios.map((scenario) => scenario.id).sort())
  })

  it('records each scenario with each agent exactly as stated, apart from the known defects, each still recorded', async () => {
    const all: string[] = []
    const seen = KNOWN_DEFECTS.map(() => 0)
    for (const scenario of scenarios) {
      for (const agent of AGENTS) {
        let recorded: string[] = []
        await storedEngineScenario(scenario.id, agent, {
          sink: STORED_RECORDING_SINK,
          inspect: (run) => {
            recorded = recordsUnder(join(run.runtimeDir, 'logs'))
          }
        })
        const read = withKnownDefects(recorded, KNOWN_DEFECTS)
        read.seen.forEach((n, i) => {
          seen[i] = (seen[i] ?? 0) + n
        })
        for (const d of recordDifferences(logOf(scenario.id), read.records)) all.push(`${scenario.id} (${agent}) ${d}`)
      }
    }
    expect(all).toEqual([])
    // A known defect no run records any more is fixed: its exception must go.
    expect(KNOWN_DEFECTS.filter((_, i) => seen[i] === 0).map((d) => `${d.record} ${d.field}`)).toEqual([])
  }, 600_000)

  it('a known defect is read as its stated value only on its own record and field', () => {
    const defect: KnownDefect = {
      record: 'span invoke_agent code-reviewer',
      field: 'vinaya.seat',
      stated: '"code-reviewer"',
      recorded: '"security"',
      reason: 'a probe'
    }
    const wrong = 'span invoke_agent code-reviewer | gen_ai.agent.name="code-reviewer" | vinaya.seat="security"'
    const other = 'span invoke_agent security | gen_ai.agent.name="security" | vinaya.seat="security"'
    expect(withKnownDefects([wrong, other], [defect])).toEqual({
      records: [
        'span invoke_agent code-reviewer | gen_ai.agent.name="code-reviewer" | vinaya.seat="code-reviewer"',
        other
      ],
      seen: [1]
    })
    // Fixed, the defect changes nothing and is seen nowhere.
    expect(withKnownDefects([other], [defect])).toEqual({ records: [other], seen: [0] })
  })

  it('a changed, missing or extra record, or an identity field that is gone, is reported', () => {
    const record: RunRecord = {
      name: 'vinaya.round.started',
      attributes: [
        { key: 'vinaya.round.number', value: { intValue: 1 } },
        { key: 'vinaya.run.id', value: { stringValue: 'one-run' } },
        { key: 'vinaya.round.start_commit', value: { stringValue: 'a'.repeat(40) } }
      ]
    }
    const stated = [statedForm('event', record)]
    expect(stated).toEqual([
      'event vinaya.round.started | vinaya.round.number=1 | vinaya.round.start_commit=<present> | vinaya.run.id=<present>'
    ])
    // Another run's ids are the same record.
    const otherRun = {
      ...record,
      attributes: record.attributes!.map((a) =>
        a.key === 'vinaya.run.id' ? { ...a, value: { stringValue: 'two' } } : a
      )
    }
    expect(recordDifferences(stated, [statedForm('event', otherRun)])).toEqual([])
    const changed = {
      ...record,
      attributes: [{ key: 'vinaya.round.number', value: { intValue: 2 } }, ...record.attributes!.slice(1)]
    }
    const noRunId = { ...record, attributes: record.attributes!.filter((a) => a.key !== 'vinaya.run.id') }
    expect(recordDifferences(stated, [statedForm('event', changed)])).toEqual([
      `missing: ${stated[0]}`,
      `unexpected: ${statedForm('event', changed)}`
    ])
    expect(recordDifferences(stated, [statedForm('event', noRunId)])).toHaveLength(2)
    expect(recordDifferences(stated, [])).toEqual([`missing: ${stated[0]}`])
    expect(recordDifferences(stated, [...stated, ...stated])).toEqual([`unexpected: ${stated[0]}`])
  })

  it("an agent's name or a commit inside a value is masked, so both agents state one record", () => {
    const agentRecord = (agent: string): RunRecord => ({
      name: 'invoke_agent developer',
      attributes: [
        { key: 'gen_ai.provider.name', value: { stringValue: agent } },
        { key: 'vinaya.pause.why', value: { stringValue: `head ${'b'.repeat(40)}` } }
      ]
    })
    expect(statedForm('span', agentRecord('claude'))).toBe(statedForm('span', agentRecord('codex')))
    expect(statedForm('span', agentRecord('claude'))).toContain('"<agent>"')
    expect(statedForm('span', agentRecord('claude'))).toContain('head <sha>')
  })
})
