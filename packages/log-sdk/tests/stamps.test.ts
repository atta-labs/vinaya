import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { harness } from './helpers.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }

test("every record carries the package's own version, as its resource's SDK version and its scope's version", () => {
  const h = harness()
  h.handle.run.started()
  h.handle.round.started({ number: 1 })
  h.handle.round.ended()
  h.handle.run.ended()
  const spans = h.spans.getFinishedSpans()
  const events = h.logs.getFinishedLogRecords()
  expect(spans.length).toBeGreaterThan(0)
  expect(events.length).toBeGreaterThan(0)
  for (const span of spans) {
    expect(span.resource.attributes['vinaya.sdk.version']).toBe(manifest.version)
    expect(span.instrumentationScope.version).toBe(manifest.version)
  }
  for (const event of events) {
    expect(event.resource.attributes['vinaya.sdk.version']).toBe(manifest.version)
    expect(event.instrumentationScope.version).toBe(manifest.version)
  }
})

test('the built package reads its version from the manifest beside its dist folder, not from a constant', () => {
  const root = mkdtempSync(join(tmpdir(), 'log-sdk-built-version-'))
  try {
    const out = join(root, 'dist')
    const packageRoot = join(import.meta.dir, '..')
    const build = Bun.spawnSync(['bunx', 'tsc', '-p', 'tsconfig.build.json', '--outDir', out], {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe'
    })
    expect(build.stdout.toString() + build.stderr.toString()).toBe('')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'copy', type: 'module', version: '7.8.9-built' }))
    const built = join(out, 'contract', 'version.js')
    const read = Bun.spawnSync(
      [
        'node',
        '--input-type=module',
        '-e',
        `import { SDK_VERSION } from ${JSON.stringify(built)}; process.stdout.write(SDK_VERSION)`
      ],
      { stderr: 'pipe', stdout: 'pipe' }
    )
    expect(read.stderr.toString()).toBe('')
    expect(read.stdout.toString()).toBe('7.8.9-built')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 120_000)

function drive(h: ReturnType<typeof harness>) {
  h.handle.run.started()
  h.handle.run.alive()
  h.handle.round.started({ number: 1 })
  h.handle.round.ended()
  h.handle.run.ended()
}

const all = (h: ReturnType<typeof harness>) => [
  ...h.spans.getFinishedSpans().map((s) => s.attributes),
  ...h.logs.getFinishedLogRecords().map((e) => e.attributes)
]

test('one handle numbers its records 1, 2, 3 across spans and events', () => {
  const h = harness()
  drive(h)
  const records = all(h)
  const seqs = records.map((a) => a['vinaya.seq'] as number).sort((a, b) => a - b)
  expect(seqs).toEqual([1, 2, 3, 4, 5])
  expect(new Set(records.map((a) => a['vinaya.writer.id'])).size).toBe(1)
  expect(records.map((a) => a['vinaya.writer.id'])[0]).toBe(h.handle.writerId)
})

test("a span's number is above its started event's", () => {
  const h = harness()
  drive(h)
  const events = h.logs.getFinishedLogRecords()
  const startedRun = events.find((e) => e.eventName === 'vinaya.run.started')
  const runSpan = h.spans.getFinishedSpans().find((s) => s.name === 'invoke_workflow')
  expect(runSpan?.attributes['vinaya.seq'] as number).toBeGreaterThan(startedRun?.attributes['vinaya.seq'] as number)
})

test('two handles of one run carry different writer identifiers', () => {
  const a = harness()
  const b = harness()
  drive(a)
  drive(b)
  expect(a.handle.writerId).not.toBe(b.handle.writerId)
})

test('every event carries an event id unique within the run', () => {
  const a = harness()
  const b = harness()
  drive(a)
  drive(b)
  const ids = [...a.logs.getFinishedLogRecords(), ...b.logs.getFinishedLogRecords()].map(
    (e) => e.attributes['vinaya.event.id']
  )
  expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true)
  expect(new Set(ids).size).toBe(ids.length)
  const first = a.logs.getFinishedLogRecords()[0]
  expect(first?.attributes['vinaya.event.id']).toBe(`${a.handle.writerId}:${first?.attributes['vinaya.seq']}`)
})

test('provenance is reported unless connect was told governed, and every record carries a trust', () => {
  const reported = harness()
  const governed = harness({ provenance: 'governed', trust: 'parent_attributed' })
  drive(reported)
  drive(governed)
  for (const a of all(reported)) {
    expect(a['vinaya.provenance']).toBe('reported')
    expect(a['vinaya.trust']).toBe('unavailable')
  }
  for (const a of all(governed)) {
    expect(a['vinaya.provenance']).toBe('governed')
    expect(a['vinaya.trust']).toBe('parent_attributed')
  }
})

test('work and input versions appear when named and are absent otherwise', () => {
  const bare = harness()
  drive(bare)
  for (const a of all(bare)) {
    for (const name of [
      'vinaya.work.ref',
      'vinaya.work.change',
      'vinaya.work.commit',
      'vinaya.input.brief',
      'vinaya.input.objectives',
      'vinaya.input.ruling',
      'vinaya.input.policy'
    ]) {
      expect(name in a, name).toBe(false)
    }
  }

  const named = harness({
    workRef: '42',
    work: { change: 'pr-7', commit: 'abc' },
    inputs: { brief: 'b1', objectives: 'o1', policy: 'p1' }
  })
  named.handle.run.started({ inputs: { ruling: 3 } })
  named.handle.run.alive()
  named.handle.run.ended()
  for (const a of all(named)) {
    expect(a['vinaya.work.ref']).toBe('42')
    expect(a['vinaya.work.change']).toBe('pr-7')
    expect(a['vinaya.work.commit']).toBe('abc')
    expect(a['vinaya.input.brief']).toBe('b1')
    expect(a['vinaya.input.objectives']).toBe('o1')
    expect(a['vinaya.input.ruling']).toBe('3')
    expect(a['vinaya.input.policy']).toBe('p1')
  }
})

test('the run names its work, and a later change names itself on every record after', () => {
  const h = harness()
  h.handle.run.started({ work: { ref: '9', title: 'Fix' } })
  h.handle.change.opened({ change: 'pr-1', commit: 'c1' })
  h.handle.run.alive()
  const [started, opened, alive] = h.logs.getFinishedLogRecords()
  expect(started?.attributes['vinaya.work.title']).toBe('Fix')
  expect(started?.attributes['vinaya.work.change']).toBeUndefined()
  expect(opened?.attributes['vinaya.work.change']).toBe('pr-1')
  expect(alive?.attributes['vinaya.work.commit']).toBe('c1')
  expect(alive?.attributes['vinaya.work.ref']).toBe('9')
})

test('records carry vinaya.round while a round is open and not after', () => {
  const h = harness()
  h.handle.run.started()
  h.handle.run.alive()
  h.handle.round.started({ number: 2 })
  h.handle.run.alive()
  h.handle.round.ended()
  h.handle.run.alive()
  h.handle.run.ended()
  const rounds = h.logs
    .getFinishedLogRecords()
    .filter((e) => e.eventName === 'vinaya.run.alive')
    .map((e) => e.attributes['vinaya.round'])
  expect(rounds).toEqual([undefined, 2, undefined])
  const roundSpan = h.spans.getFinishedSpans().find((s) => s.name === 'vinaya.round 2')
  expect(roundSpan?.attributes['vinaya.round']).toBe(2)
  const runSpan = h.spans.getFinishedSpans().find((s) => s.name === 'invoke_workflow')
  expect(runSpan?.attributes['vinaya.round']).toBeUndefined()
})

test('an agent span and every record inside it carry the seat', () => {
  const h = harness()
  h.handle.run.started()
  h.handle.run.alive()
  h.handle.agent.sent({ seat: 'reviewer' })
  const step = h.handle.agent.stepStarted({ tool: 'Bash' })
  h.handle.agent.confidenceStated({ confidence: 70 })
  h.handle.agent.stepEnded(step)
  h.handle.agent.returned()
  h.handle.run.alive()
  const events = h.logs.getFinishedLogRecords()
  const seats = events.map((e) => [e.eventName, e.attributes['vinaya.seat']])
  expect(seats).toEqual([
    ['vinaya.run.started', undefined],
    ['vinaya.run.alive', undefined],
    ['vinaya.agent.started', 'reviewer'],
    ['vinaya.step.started', 'reviewer'],
    ['vinaya.agent.confidence_stated', 'reviewer'],
    ['vinaya.run.alive', undefined]
  ])
  for (const name of ['invoke_agent reviewer', 'execute_tool Bash']) {
    expect(h.spans.getFinishedSpans().find((s) => s.name === name)?.attributes['vinaya.seat']).toBe('reviewer')
  }
})

/** Two agents open at once, the second started after the first. */
function sideBySide() {
  const h = harness()
  h.handle.run.started()
  h.handle.round.started({ number: 1 })
  const first = h.handle.agent.sent({ seat: 'code-reviewer' })
  const second = h.handle.agent.sent({ seat: 'security' })
  const seatOfSpan = (name: string) =>
    h.spans.getFinishedSpans().find((s) => s.name === name)?.attributes['vinaya.seat']
  const seatsOfEvents = (name: string) =>
    h.logs
      .getFinishedLogRecords()
      .filter((e) => e.eventName === name)
      .map((e) => e.attributes['vinaya.seat'])
  return { h, first, second, seatOfSpan, seatsOfEvents }
}

test("side by side, an agent's span ends with its own seat after another agent started", () => {
  const { h, first, second, seatOfSpan } = sideBySide()
  h.handle.agent.returned({ agent: first })
  h.handle.agent.returned({ agent: second })
  expect(seatOfSpan('invoke_agent code-reviewer')).toBe('code-reviewer')
  expect(seatOfSpan('invoke_agent security')).toBe('security')
})

test('side by side, a step under the first agent and every event on either carry the first seat', () => {
  const { h, first, seatOfSpan, seatsOfEvents } = sideBySide()
  const step = h.handle.agent.stepStarted({ tool: 'Bash', parent: first })
  h.handle.agent.confidenceStated({ agent: first, confidence: 70 })
  h.handle.agent.confidenceStated({ agent: step, confidence: 60 })
  h.handle.agent.stepEnded(step)
  expect(seatsOfEvents('vinaya.step.started')).toEqual(['code-reviewer'])
  expect(seatsOfEvents('vinaya.agent.confidence_stated')).toEqual(['code-reviewer', 'code-reviewer'])
  expect(seatOfSpan('execute_tool Bash')).toBe('code-reviewer')
})

test('side by side, an agent that ends after the other one ended still carries its own seat', () => {
  const { h, first, second, seatOfSpan, seatsOfEvents } = sideBySide()
  h.handle.agent.returned({ agent: second })
  h.handle.agent.confidenceStated({ agent: first, confidence: 70 })
  h.handle.agent.failed({ agent: first, errorType: 'timeout' })
  expect(seatsOfEvents('vinaya.agent.confidence_stated')).toEqual(['code-reviewer'])
  expect(seatOfSpan('invoke_agent code-reviewer')).toBe('code-reviewer')
})

test('resource attributes are recorded once per handle', () => {
  const h = harness({ processName: 'driver', serviceVersion: '9.9.9' })
  drive(h)
  const res = h.spans.getFinishedSpans()[0]?.resource.attributes
  expect(res?.['service.name']).toBe('driver')
  expect(res?.['service.version']).toBe('9.9.9')
  expect(res?.['vinaya.repository']).toBe('acme/widgets')
  expect(String(res?.['host.id'])).toMatch(/^[0-9a-f]{32}$/)
  expect(res?.['vinaya.sdk.version']).toBeDefined()
  expect(res?.['vinaya.semconv.version']).toBeDefined()
})

test('a handle given no service version writes no service.version resource attribute', () => {
  const h = harness()
  drive(h)
  const res = h.spans.getFinishedSpans()[0]?.resource.attributes
  expect(res).toBeDefined()
  expect(Object.keys(res ?? {})).not.toContain('service.version')
  expect(res?.['vinaya.sdk.version']).toBeDefined()
})

test('a secret-shaped work title is redacted on events and spans', () => {
  const h = harness()
  const secret = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('')
  h.handle.run.started({ work: { title: `title ${secret}` } })
  h.handle.run.alive()
  h.handle.run.ended()
  for (const a of all(h)) expect(String(a['vinaya.work.title'])).not.toContain(secret)
})

test('usage with an unknown reason records the reason and no figure', () => {
  const h = harness()
  h.handle.run.started()
  h.handle.agent.sent({ seat: 'a' })
  h.handle.usage.recorded({ unknownReason: 'not_reported', inputTokens: 5 })
  h.handle.agent.returned()
  const span = h.spans.getFinishedSpans().find((s) => s.name === 'invoke_agent a')
  expect(span?.attributes['vinaya.usage.unknown_reason']).toBe('not_reported')
  expect('gen_ai.usage.input_tokens' in (span?.attributes ?? {})).toBe(false)
})

const FIVE = {
  tracker: 'github',
  url: 'https://github.com/acme/repo/issues/9',
  group: 'batch-a',
  milestone: 'Goal',
  sources: ['docs/a.md', 'docs/b.md']
}

test('the five start work fields ride on every record once named, and none appear when not named', () => {
  const named = harness()
  named.handle.run.started({ work: { ref: '9', ...FIVE } })
  named.handle.run.alive()
  for (const r of named.logs.getFinishedLogRecords()) {
    expect(r.attributes['vinaya.work.tracker']).toBe('github')
    expect(r.attributes['vinaya.work.url']).toBe(FIVE.url)
    expect(r.attributes['vinaya.work.group']).toBe('batch-a')
    expect(r.attributes['vinaya.work.milestone']).toBe('Goal')
    expect(r.attributes['vinaya.work.sources']).toEqual(FIVE.sources)
  }
  const bare = harness()
  bare.handle.run.started({ work: { ref: '9' } })
  bare.handle.run.alive()
  for (const r of bare.logs.getFinishedLogRecords()) {
    for (const k of ['tracker', 'url', 'group', 'milestone', 'sources']) {
      expect(`vinaya.work.${k}` in r.attributes).toBe(false)
    }
  }
})
