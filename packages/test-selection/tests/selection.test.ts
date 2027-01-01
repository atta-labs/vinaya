// The selection library's own tests. They import only the public entrypoint
// and their fixture helper, read only their committed fixture repositories,
// and need no preload, global or configuration — they run unchanged from a
// copy of this directory.
import { describe, expect, it } from 'bun:test'
import { posix } from 'node:path'
import {
  type InventoryDeclarations,
  inventoryViewOf,
  lineDiffRanges,
  memoryRepository,
  passEntryKey,
  parseHunkRanges,
  plannedTests,
  readWorkspacePatterns,
  READ_RECORD_SCHEMA,
  type ReadRecord,
  type RecordedTest,
  type RepositoryReader,
  type ResolvedEdge,
  revisionTree,
  SelectionInputError,
  type SelectionPlan,
  selectTests,
  stableHash,
  validateInventory,
  validateInventoryView,
  WORKSPACE_INVENTORY_SCHEMA,
  workspaceInventory
} from '../src/index.js'
import { FIXTURES, type Fixture, fixture, type Scenario, scenarioInput, TEST_NAME, viewOf } from './fixture-repos.js'

const setup = (fx: Fixture, scenario: Scenario, overrides: { repo?: RepositoryReader } = {}) =>
  scenarioInput(fx, scenario, overrides)

const semantic = (plan: SelectionPlan): Omit<SelectionPlan, 'profile'> => {
  const { profile: _profile, ...rest } = plan
  return rest
}

// ── The scenarios ──────────────────────────────────────────────────────────

describe('selectTests on two differently structured repositories', () => {
  for (const name of FIXTURES) {
    const fx = fixture(name)
    for (const scenario of fx.scenarios) {
      it(`${name}: ${scenario.name}`, () => {
        const plan = selectTests(setup(fx, scenario))
        expect(plan.required.map((t) => t.test)).toEqual([...scenario.required].sort())
        expect(plan.fallbacks.map((f) => f.id)).toEqual(scenario.fallbacks)
        expect(plan.removedTests).toEqual(scenario.removedTests ?? [])
        expect(plan.renamedTests).toEqual(scenario.renamedTests ?? [])
        if (scenario.policies) expect(plan.policies.map((p) => p.id)).toEqual(scenario.policies)
        for (const [test, revision] of Object.entries(scenario.requiredRevision ?? {}))
          expect(plan.required.find((t) => t.test === test)?.reasons.map((r) => r.revision)).toEqual([revision])
        // Every change is accounted for, and every required test says why.
        expect(plan.changes.length).toBeGreaterThan(0)
        for (const change of plan.changes) expect(change.accountedBy.length).toBeGreaterThan(0)
        for (const test of plan.required) expect(test.reasons.length).toBeGreaterThan(0)
        // A fallback scope is every test, said so — never a silent expansion.
        const every = setup(fx, scenario)
          .inventory.head.tests.map((t) => t.id)
          .sort()
        for (const scope of plan.fallbacks) {
          expect(scope.reason.length).toBeGreaterThan(0)
          expect(scope.tests).toEqual(every)
        }
      })
    }
  }

  it('the same immutable inputs give the same ordered plan, whatever order the reader lists in', () => {
    const fx = fixture('workspaces-repo.json')
    const scenario = fx.scenarios[1] as Scenario
    const first = selectTests(setup(fx, scenario))
    const second = selectTests(setup(fx, scenario))
    expect(JSON.stringify(semantic(second))).toBe(JSON.stringify(semantic(first)))
    const sorted = setup(fx, scenario).repo
    const reversed: RepositoryReader = {
      list: (revision) => [...sorted.list(revision)].reverse(),
      read: (revision, path) => sorted.read(revision, path),
      identity: (revision, path) => sorted.identity?.(revision, path) ?? null
    }
    expect(selectTests(setup(fx, scenario, { repo: reversed })).identity).toBe(first.identity)
    // Timings live in `profile` and never reach the identity.
    const { identity, ...rest } = semantic(first)
    expect(stableHash(rest)).toBe(identity)
  })

  it('reads only the two requested revisions, through the reader alone, and runs nothing', () => {
    const fx = fixture('workspaces-repo.json')
    const scenario = fx.scenarios[2] as Scenario
    const inner = setup(fx, scenario).repo
    const calls: string[] = []
    const instrumented: RepositoryReader = {
      list: (revision) => {
        calls.push(`list ${revision}`)
        return inner.list(revision)
      },
      read: (revision, path) => {
        calls.push(`read ${revision}`)
        return inner.read(revision, path)
      },
      identity: (revision, path) => {
        calls.push(`identity ${revision}`)
        return inner.identity?.(revision, path) ?? null
      }
    }
    const before = JSON.stringify(fx)
    const plan = selectTests(setup(fx, scenario, { repo: instrumented }))
    expect(plan.required.length).toBeGreaterThan(0)
    expect(new Set(calls.map((c) => c.split(' ')[1]))).toEqual(new Set(['base', 'head']))
    expect(new Set(calls.map((c) => c.split(' ')[0]))).toEqual(new Set(['list', 'read', 'identity']))
    expect(JSON.stringify(fx)).toBe(before)
  })

  it('obligations are explicit additions, never part of what the change requires', () => {
    const fx = fixture('workspaces-repo.json')
    const scenario = fx.scenarios[0] as Scenario
    const bare = selectTests(setup(fx, scenario))
    const input = setup(fx, scenario)
    const withObligations = selectTests({
      ...input,
      policy: {
        ...input.policy,
        obligations: [
          { id: 'always', kind: 'policy', reason: 'runs on every change', tests: ['packages/app/tests/add.test.ts'] },
          { id: 'linux', kind: 'platform', reason: 'the platform job runs the suite', suites: ['app'] }
        ]
      }
    })
    expect(withObligations.required).toEqual(bare.required)
    expect(withObligations.obligations.filter((o) => o.obligation === 'always').map((o) => o.test)).toEqual([
      'packages/app/tests/add.test.ts'
    ])
    expect(withObligations.obligations.filter((o) => o.obligation === 'linux')).toHaveLength(12)
    expect(withObligations.identity).not.toBe(bare.identity)
    expect(plannedTests(withObligations)).toContain('packages/app/tests/add.test.ts')
  })

  it('a base with no valid inventory falls back for every change, named', () => {
    const fx = fixture('workspaces-repo.json')
    const scenario = fx.scenarios[0] as Scenario
    const input = setup(fx, scenario)
    const plan = selectTests({ ...input, inventory: { head: input.inventory.head, base: null } })
    expect(plan.fallbacks.map((f) => f.id)).toEqual(['base-unmodeled'])
    expect(plan.fallbacks[0]?.paths).toEqual(['packages/core/src/mul.ts'])
  })

  it('the text-scan graph never selects less than the compiler graph', () => {
    const fx = fixture('workspaces-repo.json')
    for (const scenario of fx.scenarios) {
      const compiler = selectTests(setup(fx, scenario))
      const text = selectTests(setup(fx, { ...scenario, policy: { ...scenario.policy, resolver: 'text-scan' } }))
      expect(text.context.resolver).toBe('text-scan')
      for (const test of plannedTests(compiler)) expect(plannedTests(text)).toContain(test)
    }
  })
})

describe('selectTests refuses inputs it cannot answer for', () => {
  const fx = fixture('workspaces-repo.json')
  const scenario = fx.scenarios[0] as Scenario

  it('an inventory built for another revision', () => {
    const input = setup(fx, scenario)
    expect(() => selectTests({ ...input, head: 'elsewhere' })).toThrow(SelectionInputError)
    expect(() => selectTests({ ...input, base: 'elsewhere' })).toThrow(SelectionInputError)
  })

  it('a revision the reader cannot list', () => {
    const input = setup(fx, scenario)
    const broken: RepositoryReader = {
      list: (revision) => {
        if (revision === 'base') throw new Error('object not found')
        return input.repo.list(revision)
      },
      read: (revision, path) => input.repo.read(revision, path)
    }
    expect(() => selectTests({ ...input, repo: broken })).toThrow(/cannot be listed/)
  })

  it('a view whose edge names a reader that is not one of its tests', () => {
    const input = setup(fx, scenario)
    const head = input.inventory.head
    const bad = {
      ...head,
      edges: [...head.edges, { ...(head.edges[0] as ResolvedEdge), readers: ['nowhere.test.ts'] }]
    }
    expect(validateInventory({ head: bad, base: null }).map((p) => p.detail)).toEqual([
      'edge suite:app names nowhere.test.ts, which is not a test of this view'
    ])
    expect(() => selectTests({ ...input, inventory: { head: bad, base: input.inventory.base } })).toThrow(
      SelectionInputError
    )
  })
})

// ── Tests that start a script ──────────────────────────────────────────────

describe('a test that starts a script is linked to that script, not to the whole program folder', () => {
  const fx = fixture('workspaces-repo.json')
  const startTest = (name: string, body: string[]) => [
    `packages/app/tests/${name}.test.ts`,
    [
      "import { expect, test } from 'bun:test'",
      "import { readFileSync } from 'node:fs'",
      "import { spawnSync } from 'node:child_process'",
      "import { join } from 'node:path'",
      '',
      "const TOOLS = join(import.meta.dir, '../../../tools')",
      ...body,
      ''
    ].join('\n')
  ]
  const files: Record<string, string> = {
    ...fx.files,
    'tools/build.ts': "import { format } from './format.js'\n\nconsole.log(format(['build']))\n",
    'tools/lone.ts': 'export const lone = 1\n',
    'tools/relay.ts': "import { spawnSync } from 'node:child_process'\n\nspawnSync('bun', ['--version'])\n",
    ...Object.fromEntries([
      startTest('build', [
        "test('build', () => expect(spawnSync('bun', [join(TOOLS, 'build.ts'), 'tools/lone.ts']).status).toBe(0))"
      ]),
      startTest('hash', [
        "test('build', () => expect(spawnSync('bun', [join(TOOLS, 'build.ts')]).status).toBe(0))",
        "test('hash', () => expect(readFileSync(join(TOOLS, 'cli.ts'), 'utf8').length).toBeGreaterThan(0))"
      ]),
      startTest('relay', ["test('relay', () => expect(spawnSync('bun', [join(TOOLS, 'relay.ts')]).status).toBe(0))"])
    ])
  }
  const required = (path: string, text: string): string[] => {
    const head = { ...files, [path]: text }
    const plan = selectTests({
      repo: memoryRepository({ base: files, head }),
      base: 'base',
      head: 'head',
      inventory: { head: viewOf('head', head, fx.inventory), base: viewOf('base', files, fx.inventory) },
      policy: { depth: 'transitive', ...fx.policy }
    })
    return plan.required.map((t) => t.test)
  }
  const FORMAT = "export function format(args: string[]): string {\n  return args.join('+')\n}\n"

  it('a `bun <script>` start is selected by a change the script imports, and not by one it does not', () => {
    expect(required('tools/format.ts', FORMAT)).toContain('packages/app/tests/build.test.ts')
    // `tools/lone.ts` is only an argument after the script — never linked.
    expect(required('tools/lone.ts', 'export const lone = 2\n')).not.toContain('packages/app/tests/build.test.ts')
  })

  it('a test that also names a program path without `bun` on the same call keeps the coarse folder edge', () => {
    expect(required('tools/lone.ts', 'export const lone = 2\n')).toContain('packages/app/tests/hash.test.ts')
  })

  it('a test starting a script that itself starts `bun` keeps the coarse folder edge', () => {
    expect(required('tools/lone.ts', 'export const lone = 2\n')).toContain('packages/app/tests/relay.test.ts')
    expect(required('tools/format.ts', FORMAT)).toContain('packages/app/tests/relay.test.ts')
  })
})

// ── An independent oracle ──────────────────────────────────────────────────

/**
 * Which repository files each test reads by a literal path, derived from the
 * test's own source text — a different mechanism from the inventory's edges,
 * so a reader the inventory forgot shows up as a miss.
 */
function literalReads(files: Record<string, string>): { test: string; input: string }[] {
  const out: { test: string; input: string }[] = []
  for (const [path, text] of Object.entries(files)) {
    if (!TEST_NAME.test(path)) continue
    for (const m of text.matchAll(/join\(import\.meta\.dir, '([^']+)'\)/g)) {
      const input = posix.normalize(posix.join(posix.dirname(path), m[1] as string))
      if (input in files) out.push({ test: path, input })
      else if (Object.keys(files).some((f) => f.startsWith(`${input}/`)))
        for (const f of Object.keys(files)) if (f.startsWith(`${input}/`)) out.push({ test: path, input: f })
    }
    for (const m of text.matchAll(/readFileSync\('([^']+)'/g))
      if ((m[1] as string) in files) out.push({ test: path, input: m[1] as string })
  }
  return out
}

/** A change to `input` that alters what any reader of it reads. */
function mutate(text: string, input: string): string {
  return input.endsWith('.json') ? '{ "oracle": true }\n' : `${text}\n// oracle\n`
}

function oracleMisses(fx: Fixture, dropReader?: { source: string; test: string }): string[] {
  const misses: string[] = []
  const decl = dropReader
    ? {
        ...fx.inventory,
        edges: fx.inventory.edges.map((e) =>
          e.source === dropReader.source ? { ...e, readers: e.readers.filter((r) => r !== dropReader.test) } : e
        )
      }
    : fx.inventory
  for (const { test, input } of literalReads(fx.files)) {
    const head = { ...fx.files, [input]: mutate(fx.files[input] as string, input) }
    const plan = selectTests({
      repo: memoryRepository({ base: fx.files, head }),
      base: 'base',
      head: 'head',
      inventory: { head: viewOf('head', head, decl), base: viewOf('base', fx.files, decl) },
      // The never-miss claim is the transitive walk's; depth one trades it away on purpose.
      policy: { depth: 'transitive', ...fx.policy }
    })
    if (!plannedTests(plan).includes(test)) misses.push(`${test} reads ${input}`)
  }
  return misses
}

describe('an independent mutation oracle', () => {
  it('finds every literal read covered, on both fixtures', () => {
    for (const name of FIXTURES) expect(oracleMisses(fixture(name))).toEqual([])
    expect(literalReads(fixture('workspaces-repo.json').files).length).toBeGreaterThan(5)
  })

  it('detects a deliberately missing reader', () => {
    const fx = fixture('workspaces-repo.json')
    expect(oracleMisses(fx, { source: 'table', test: 'packages/app/tests/data.test.ts' })).toEqual([
      'packages/app/tests/data.test.ts reads packages/app/tests/fixtures/table.txt'
    ])
  })

  it('a read no literal names is still covered, by its unknown scope', () => {
    const fx = fixture('workspaces-repo.json')
    expect(literalReads(fx.files).some((r) => r.test.endsWith('opaque.test.ts'))).toBe(false)
    const head = { ...fx.files, 'opaque/input.json': '{ "value": 3 }\n' }
    const plan = selectTests({
      repo: memoryRepository({ base: fx.files, head }),
      base: 'base',
      head: 'head',
      inventory: { head: viewOf('head', head, fx.inventory), base: viewOf('base', fx.files, fx.inventory) },
      policy: { depth: 'one', ...fx.policy }
    })
    expect(plannedTests(plan)).toContain('packages/app/tests/opaque.test.ts')
  })
})

// ── Recorded reads ─────────────────────────────────────────────────────────

describe('selectTests decided by recorded reads', () => {
  const fx = fixture('workspaces-repo.json')
  const RECORD_COMMIT = 'record'
  const core = 'packages/core/src'
  const reading: Record<string, Partial<RecordedTest>> = {
    'packages/app/tests/add.test.ts': { reads: [`${core}/index.ts`, `${core}/add.ts`] },
    'packages/app/tests/mul.test.ts': { reads: [`${core}/index.ts`, `${core}/mul.ts`, `${core}/add.ts`] },
    'packages/app/tests/square.test.ts': { reads: [`${core}/index.ts`, `${core}/mul.ts`, `${core}/add.ts`] },
    'packages/app/tests/tree.test.ts': { reads: [], listed: [core] },
    'packages/app/tests/opaque.test.ts': { reads: ['opaque/input.json', 'scratch/notes.txt'] }
  }
  /** A record taken at the comparison's base, one entry per test of the fixture unless an override drops it. */
  const record = (overrides: Record<string, Partial<RecordedTest> | null> = {}, commit = 'base'): ReadRecord => {
    const tests: Record<string, RecordedTest> = {}
    for (const test of viewOf('head', fx.files, fx.inventory).tests.map((t) => t.id)) {
      if (overrides[test] === null) continue
      const own = { ...(reading[test] ?? {}), ...(overrides[test] ?? {}) }
      tests[test] = { ...own, reads: [...new Set([test, ...(own.reads ?? [])])], listed: own.listed ?? [] }
    }
    return { schema: READ_RECORD_SCHEMA, schemaVersion: 1, commit, platform: 'linux', tests }
  }
  const scenario = (change: Record<string, string | null>): Scenario => ({
    name: 'recorded',
    depth: 'transitive',
    change,
    required: [],
    fallbacks: []
  })
  const select = (change: Record<string, string | null>, records: ReadRecord | null, platform = 'linux') =>
    selectTests({
      ...scenarioInput(fx, scenario(change)),
      records: records ? { record: records, platform } : null
    })
  const headOf = (change: Record<string, string | null>) => {
    const files = { ...fx.files }
    for (const [path, text] of Object.entries(change)) {
      if (text === null) delete files[path]
      else files[path] = text
    }
    return files
  }

  it('a path nothing models selects only the test whose record read it, and falls back for no one', () => {
    const plan = select({ 'scratch/notes.txt': 'changed\n' }, record())
    expect(plan.required.map((t) => t.test)).toEqual(['packages/app/tests/opaque.test.ts'])
    expect(plan.required[0]?.reasons[0]?.kind).toBe('recorded-read')
    expect(plan.fallbacks).toEqual([])
    expect(plan.records.commit).toBe('base')
    expect(plan.records.fallbacks).toEqual([])
    expect(plan.changes[0]?.accountedBy).toContain('record')
  })

  it('without a record the same change falls back to every test, named', () => {
    const plan = select({ 'scratch/notes.txt': 'changed\n' }, null)
    expect(plan.fallbacks.map((f) => f.id)).toEqual(['unattributed'])
    expect(plan.records.fallbacks.map((f) => f.id)).toEqual(['no-reachable-record'])
    expect(plan.records.recorded).toEqual([])
  })

  it('a test with no record is required while the others are decided by their records', () => {
    const plan = select({ 'scratch/notes.txt': 'changed\n' }, record({ 'packages/app/tests/data.test.ts': null }))
    expect(plan.fallbacks.map((f) => f.id)).toEqual(['unattributed'])
    expect(plan.fallbacks[0]?.tests).toEqual(['packages/app/tests/data.test.ts'])
    expect(plan.required.map((t) => t.test)).toEqual([
      'packages/app/tests/data.test.ts',
      'packages/app/tests/opaque.test.ts'
    ])
    expect(plan.records.fallbacks).toEqual([
      expect.objectContaining({ id: 'no-record', tests: ['packages/app/tests/data.test.ts'] })
    ])
  })

  it('an added or deleted path selects the test that listed its folder; a modified one does not', () => {
    const added = select({ [`${core}/extra.ts`]: 'export const extra = 1\n' }, record())
    expect(added.required.map((t) => t.test)).toEqual(['packages/app/tests/tree.test.ts'])
    const deleted = select({ [`${core}/add.ts`]: null }, record())
    expect(deleted.required.map((t) => t.test)).toContain('packages/app/tests/tree.test.ts')
    const modified = select(
      { [`${core}/add.ts`]: 'export function add(a: number, b: number): number {\n  return b + a\n}\n' },
      record()
    )
    expect(modified.required.map((t) => t.test)).not.toContain('packages/app/tests/tree.test.ts')
  })

  it('a path added inside an existing folder no longer selects a test that only scanned the root; a new folder does', () => {
    const rooted = record({ 'packages/app/tests/cli.test.ts': { listed: ['.'], scanned: ['.'] } })
    const inExisting = select({ 'scratch/later.txt': 'later\n' }, rooted)
    expect(inExisting.required.map((t) => t.test)).not.toContain('packages/app/tests/cli.test.ts')
    const inNew = select({ 'fresh/later.txt': 'later\n' }, rooted)
    expect(inNew.required.map((t) => t.test)).toContain('packages/app/tests/cli.test.ts')
    const removed = select({ 'scratch/notes.txt': null }, rooted)
    expect(removed.required.map((t) => t.test)).toContain('packages/app/tests/cli.test.ts')
  })

  it('the same rule holds between the record commit and the base: a file in an existing folder leaves the record valid', () => {
    const cli = 'packages/app/tests/cli.test.ts'
    const drifted = (added: string) => {
      const base = { ...fx.files, [added]: 'later\n' }
      const head = { ...base, 'opaque/input.json': '{ "value": 9 }\n' }
      const input = scenarioInput(fx, scenario({ 'opaque/input.json': '{ "value": 9 }\n' }))
      const plan = selectTests({
        ...input,
        repo: memoryRepository({ [RECORD_COMMIT]: fx.files, base, head }),
        records: {
          record: record({ [cli]: { listed: ['.'], scanned: ['.'] } }, RECORD_COMMIT),
          platform: 'linux'
        }
      })
      return plan.records.fallbacks.find((f) => f.id === 'record-input-changed')?.tests ?? []
    }
    expect(drifted('scratch/later.txt')).not.toContain(cli)
    expect(drifted('fresh/later.txt')).toContain(cli)
  })

  it('a lookup that failed is a read: the path added later selects the test', () => {
    const plan = select(
      { 'probe/missing.json': '{}\n' },
      record({ 'packages/app/tests/data.test.ts': { reads: ['probe/missing.json'] } })
    )
    expect(plan.required.map((t) => t.test)).toEqual(['packages/app/tests/data.test.ts'])
  })

  it('a changed exported declaration the import closure does not reach narrows the recorded read', () => {
    const mul = fx.files[`${core}/mul.ts`] as string
    const plan = select({ [`${core}/mul.ts`]: mul.replace('return a * a', 'return a ** 2') }, record())
    expect(plan.required.map((t) => t.test)).toEqual(['packages/app/tests/square.test.ts'])
  })

  it('top-level code, an import or an initialiser always selects every test whose record contains the file', () => {
    const mul = fx.files[`${core}/mul.ts`] as string
    const plan = select({ [`${core}/mul.ts`]: `${mul}\nconsole.log('loaded')\n` }, record())
    expect(plan.required.map((t) => t.test)).toEqual([
      'packages/app/tests/mul.test.ts',
      'packages/app/tests/square.test.ts'
    ])
  })

  it('a folder read selects on any path beneath it, and a read under a package build output is its source folder', () => {
    const plan = select(
      { [`${core}/mul.ts`]: `${fx.files[`${core}/mul.ts`]}\n// edit\n` },
      record({ 'packages/app/tests/cli.test.ts': { reads: [`${core}/`] } })
    )
    expect(plan.required.map((t) => t.test)).toContain('packages/app/tests/cli.test.ts')
  })

  it('a test that read under .git/ is decided statically, with the reason', () => {
    const plan = select(
      { 'scratch/notes.txt': 'changed\n' },
      record({ 'packages/app/tests/data.test.ts': { fallback: 'git-read' } })
    )
    expect(plan.records.fallbacks.map((f) => f.id)).toEqual(['record-git-read'])
    expect(plan.fallbacks[0]?.tests).toEqual(['packages/app/tests/data.test.ts'])
  })

  it('a push from another platform is decided by the same Linux record, so it selects what CI selects', () => {
    const records = record({ 'packages/app/tests/data.test.ts': { branchesOnPlatform: true } })
    const linux = select({ 'scratch/notes.txt': 'changed\n' }, records, 'linux')
    const mac = select({ 'scratch/notes.txt': 'changed\n' }, records, 'darwin')
    expect(linux.records.fallbacks).toEqual([])
    expect(mac.records.fallbacks).toEqual([])
    expect(mac.required.map((t) => t.test)).toEqual(linux.required.map((t) => t.test))
  })

  it('a record is used for a test only when none of its paths changed between the record commit and the base', () => {
    const changed = { ...fx.files, 'scratch/notes.txt': 'moved on\n' }
    const input = scenarioInput(fx, scenario({ 'opaque/input.json': '{ "value": 9 }\n' }))
    const plan = selectTests({
      ...input,
      repo: memoryRepository({
        [RECORD_COMMIT]: changed,
        base: fx.files,
        head: headOf({ 'opaque/input.json': '{ "value": 9 }\n' })
      }),
      records: { record: record({}, RECORD_COMMIT), platform: 'linux' }
    })
    const drifted = plan.records.fallbacks.find((f) => f.id === 'record-input-changed')
    expect(drifted?.tests).toEqual(['packages/app/tests/opaque.test.ts'])
    expect(plan.records.recorded).not.toContain('packages/app/tests/opaque.test.ts')
  })

  it('a record whose commit cannot be listed decides nothing', () => {
    const input = scenarioInput(fx, scenario({ 'scratch/notes.txt': 'changed\n' }))
    const plan = selectTests({ ...input, records: { record: record({}, RECORD_COMMIT), platform: 'linux' } })
    expect(plan.records.recorded).toEqual([])
    expect(plan.records.fallbacks.map((f) => f.id)).toEqual(['record-unreadable'])
    expect(plan.fallbacks.map((f) => f.id)).toEqual(['unattributed'])
  })

  it('the inventory readers and the package-level non-source edge no longer decide a recorded test', () => {
    // settings.json is a declared input the static selection reads through a package edge; a record that never read it decides.
    const input = scenarioInput(fx, scenario({ 'packages/app/settings.json': '{ "theme": "light", "lang": "en" }\n' }))
    const statically = selectTests(input)
    expect(plannedTests(statically)).toContain('packages/app/tests/settings.test.ts')
    const decided = selectTests({ ...input, records: { record: record(), platform: 'linux' } })
    expect(decided.required.map((t) => t.test)).toEqual([])
    expect(decided.fallbacks).toEqual([])
  })
})

// ── The line diff ──────────────────────────────────────────────────────────

describe('lineDiffRanges', () => {
  it('reads like git diff -U0 hunks', () => {
    expect(lineDiffRanges('a\nb\nc\n', 'a\nB\nc\n')).toEqual(parseHunkRanges('@@ -2 +2 @@'))
    expect(lineDiffRanges('a\nc\n', 'a\nb\nc\n')).toEqual(parseHunkRanges('@@ -1,0 +2 @@'))
    expect(lineDiffRanges('a\nb\nc\n', 'a\nc\n')).toEqual(parseHunkRanges('@@ -2 +1,0 @@'))
    expect(lineDiffRanges('', 'a\nb\n')).toEqual(parseHunkRanges('@@ -0,0 +1,2 @@'))
    expect(lineDiffRanges('x\ny\n', 'x\ny\n')).toEqual({ beforeRanges: [], afterRanges: [] })
    expect(lineDiffRanges('a\nb\nc\nd\n', 'A\nb\nc\nD\n')).toEqual(parseHunkRanges('@@ -1 +1 @@\n@@ -4 +4 @@'))
  })
})

// ── The entry point: every rule after the change plan ─────────────────────

describe('selectTests holds every rule a caller used to apply', () => {
  const decl = {
    suites: [
      { id: 'app', dir: 'app', runner: 'bun' as const, preload: null },
      { id: 'site', dir: 'site', runner: 'bun' as const, preload: null }
    ],
    edges: [],
    unknowns: [],
    policies: []
  }
  const base: Record<string, string> = {
    'package.json': '{ "name": "entry" }\n',
    'app/package.json': '{ "name": "app" }\n',
    'app/src/a.ts': 'export const a = 1\n',
    'app/src/b.ts': 'export const b = 1\n',
    'app/tests/a.test.ts': "import { a } from '../src/a'\n",
    'app/tests/b.test.ts': "import { b } from '../src/b'\n",
    'site/package.json': '{ "name": "site" }\n',
    'site/style.css': 'a {}\n',
    'site/tests/one.test.ts': 'export {}\n',
    'site/tests/two.test.ts': 'export {}\n'
  }
  type Input = Parameters<typeof selectTests>[0]
  const inputOf = (head: Record<string, string>, extra: Partial<Input> = {}): Input => ({
    repo: memoryRepository({ base, head }),
    base: 'base',
    head: 'head',
    inventory: { head: viewOf('head', head, decl), base: viewOf('base', base, decl) },
    policy: { depth: 'one' },
    ...extra
  })
  const changeA = { ...base, 'app/src/a.ts': 'export const a = 2\n' }
  const recordOf = (tests: ReadRecord['tests']): ReadRecord => ({
    schema: READ_RECORD_SCHEMA,
    schemaVersion: 1,
    commit: 'base',
    platform: 'linux',
    tests
  })

  it('re-runs the failed tests of the last refused run as obligations, whatever the change selects', () => {
    const plan = selectTests(
      inputOf(changeA, { history: { context: 'c', passes: [], failures: ['app/tests/b.test.ts', 'gone.test.ts'] } })
    )
    expect(plan.obligations.map((o) => `${o.obligation} ${o.test}`)).toEqual(['failed-test-rerun app/tests/b.test.ts'])
    expect(plannedTests(plan)).toEqual(['app/tests/a.test.ts', 'app/tests/b.test.ts'])
  })

  it('runs a whole-suite policy suite whole on a change under its folder, for its tests with no record', () => {
    const policy: Input['policy'] = {
      depth: 'one',
      wholeSuites: [{ suite: 'site', reason: 'its styles are not modeled' }]
    }
    const styled = { ...base, 'site/style.css': 'a { color: red }\n' }
    const whole = selectTests(inputOf(styled, { policy }))
    expect(whole.wholeSuites).toEqual([
      {
        suite: 'site',
        reason: 'its styles are not modeled',
        tests: ['site/tests/one.test.ts', 'site/tests/two.test.ts']
      }
    ])
    expect(plannedTests(whole)).toContain('site/tests/two.test.ts')
    // No change under the folder: no whole run.
    expect(selectTests(inputOf(changeA, { policy })).wholeSuites).toEqual([])
    // A recorded test is decided by its record, not run whole.
    const record = recordOf({ 'site/tests/one.test.ts': { reads: ['site/tests/one.test.ts'], listed: [] } })
    const recorded = selectTests(inputOf(styled, { policy, records: { record, platform: 'linux' } }))
    expect(recorded.wholeSuites.map((w) => w.tests)).toEqual([['site/tests/two.test.ts']])
  })

  it('leaves out after a merge the tests only default-branch paths reached, unless the branch side reaches them', () => {
    const merged = { ...base, 'app/src/a.ts': 'export const a = 2\n', 'app/src/b.ts': 'export const b = 2\n' }
    const sideBase = { ...merged, 'app/src/b.ts': base['app/src/b.ts'] as string }
    const repo = memoryRepository({ base, head: merged, side: sideBase })
    const plan = selectTests({
      ...inputOf(merged),
      repo,
      branchSide: {
        paths: ['app/src/b.ts'],
        base: () => ({ commit: 'side', inventory: viewOf('side', sideBase, decl) })
      }
    })
    expect(plan.leftOut).toEqual(['app/tests/a.test.ts'])
    expect(plannedTests(plan)).toEqual(['app/tests/b.test.ts'])
    // A side base that cannot be built leaves nothing out.
    const unbuilt = selectTests({ ...inputOf(merged), repo, branchSide: { paths: ['app/src/b.ts'], base: () => null } })
    expect(unbuilt.leftOut).toEqual([])
  })

  it('reuses a planned test whose earlier pass carries the key at the head, and never a failed one', () => {
    const repo = memoryRepository({ base, head: changeA })
    const records = {
      record: recordOf({
        'app/tests/b.test.ts': { reads: ['app/tests/b.test.ts', 'app/src/b.ts'], listed: [] },
        'site/tests/one.test.ts': { reads: ['site/tests/one.test.ts'], listed: [] },
        'site/tests/two.test.ts': { reads: ['site/tests/two.test.ts'], listed: [] }
      }),
      platform: 'linux'
    }
    const key = passEntryKey({ repo, revision: 'head', context: 'ctx', records, test: 'app/tests/b.test.ts' })
    expect(key).not.toBeNull()
    const pass = { test: 'app/tests/b.test.ts', key: key as string, head: 'earlier', source: 'ci' }
    const history = { context: 'ctx', passes: [pass], failures: [] }
    // An obligation runs `b.test.ts` on every change; the reuse rule is what drops it.
    const policy: Input['policy'] = {
      depth: 'one',
      obligations: [{ id: 'gate', kind: 'policy', reason: 'r', tests: ['app/tests/b.test.ts'] }]
    }
    const reused = selectTests({ ...inputOf(changeA), repo, records, history, policy })
    expect(reused.reused).toEqual([{ test: 'app/tests/b.test.ts', head: 'earlier', source: 'ci' }])
    expect(plannedTests(reused)).toEqual(['app/tests/a.test.ts'])
    // Another context, no context, or a failure of the last refused run: no reuse.
    const again = (h: Input['history']) => selectTests({ ...inputOf(changeA), repo, records, policy, history: h })
    expect(again({ ...history, context: 'other' }).reused).toEqual([])
    expect(again({ ...history, context: null }).reused).toEqual([])
    const failed = again({ ...history, failures: ['app/tests/b.test.ts'] })
    expect(failed.reused).toEqual([])
    expect(plannedTests(failed)).toContain('app/tests/b.test.ts')
  })

  it('keys a pass by its recorded reads while they hold, and by the whole tree once one changed or with no record', () => {
    const records = {
      record: recordOf({ 'app/tests/a.test.ts': { reads: ['app/tests/a.test.ts', 'app/src/a.ts'], listed: [] } }),
      platform: 'linux'
    }
    const unrelated = { ...base, 'app/src/b.ts': 'export const b = 9\n' }
    const repo = memoryRepository({ base, unrelated, touched: changeA })
    const key = (revision: string, recordsIn: typeof records | null = records) =>
      passEntryKey({ repo, revision, context: 'ctx', records: recordsIn, test: 'app/tests/a.test.ts' })
    // An unrelated change keeps the record-scoped key.
    expect(key('unrelated')).toBe(key('base'))
    // A change to a recorded path, or no record at all, keys by the whole tree: any change differs.
    expect(key('touched')).not.toBe(key('base'))
    expect(key('unrelated', null)).not.toBe(key('base', null))
    expect(passEntryKey({ repo, revision: 'base', context: null, records, test: 'app/tests/a.test.ts' })).toBeNull()
  })
})

// ── An inventory from the workspace manifests ─────────────────────────────

describe('workspaceInventory builds one commit’s inventory from its own manifests', () => {
  const files: Record<string, string> = {
    'package.json':
      '{ "name": "mono", "workspaces": ["packages/*", "packages/core/plugins/*", "tools/**"], "scripts": { "test": "bun test" } }\n',
    'scripts/root.test.ts': 'export {}\n',
    'packages/core/package.json': '{ "name": "core", "scripts": { "test": "bun test --timeout=1000" } }\n',
    'packages/core/tests/core.test.ts': 'export {}\n',
    'packages/core/plugins/extra/package.json': '{ "name": "extra", "scripts": { "test": "vitest run" } }\n',
    'packages/core/plugins/extra/tests/extra.spec.ts': 'export {}\n',
    'packages/web/package.json': '{ "name": "web", "scripts": { "test": "jest" } }\n',
    'packages/web/tests/web.test.ts': 'export {}\n',
    'packages/docs/package.json': '{ "name": "docs" }\n',
    'packages/docs/docs.test.ts': 'export {}\n',
    'packages/unnamed/package.json': '{ "private": true, "scripts": { "test": "bun test" } }\n',
    'packages/unnamed/unnamed.test.ts': 'export {}\n',
    'tools/deep/package.json': '{ "name": "deep", "scripts": { "test": "bun test" } }\n',
    'tools/deep/deep.test.ts': 'export {}\n'
  }

  /** A reader that records every revision it is asked about. */
  const recording = (revisions: Record<string, Record<string, string>>) => {
    const inner = memoryRepository(revisions)
    const asked: string[] = []
    const repo: RepositoryReader = {
      list: (revision) => {
        asked.push(revision)
        return inner.list(revision)
      },
      read: (revision, path) => {
        asked.push(revision)
        return inner.read(revision, path)
      }
    }
    return { repo, asked }
  }

  it('gives each Bun or Vitest package a suite, deepest folder first and the root last, and each test to its deepest package', () => {
    const { repo, asked } = recording({ c1: files })
    const { view, leftOut } = workspaceInventory(repo, 'c1')
    expect(view.revision).toBe('c1')
    expect(view.schemaIdentity).toBe(WORKSPACE_INVENTORY_SCHEMA)
    expect(validateInventoryView(view)).toEqual([])
    expect(view.suites.map((s) => [s.id, s.dir, s.runner])).toEqual([
      ['extra', 'packages/core/plugins/extra', 'vitest'],
      ['core', 'packages/core', 'bun'],
      ['mono', '.', 'bun']
    ])
    expect(view.tests.map((t) => [t.id, t.suite, t.cwd])).toEqual([
      ['packages/core/plugins/extra/tests/extra.spec.ts', 'extra', 'packages/core/plugins/extra'],
      ['packages/core/tests/core.test.ts', 'core', 'packages/core'],
      // A left-out package's tests belong to the deepest suite folder holding them: here the root.
      ['packages/docs/docs.test.ts', 'mono', '.'],
      // A member with no `name` is no package: its tests belong to the root.
      ['packages/unnamed/unnamed.test.ts', 'mono', '.'],
      ['packages/web/tests/web.test.ts', 'mono', '.'],
      ['scripts/root.test.ts', 'mono', '.'],
      // A `**` pattern segment is not expanded: the folder is no package.
      ['tools/deep/deep.test.ts', 'mono', '.']
    ])
    expect(leftOut).toEqual({
      packages: [
        { dir: 'packages/docs', name: 'docs', reason: 'no-test-script', script: null },
        { dir: 'packages/web', name: 'web', reason: 'other-runner', script: 'jest' }
      ],
      tests: []
    })
    // Every read went through the reader, for the one commit.
    expect(asked.length).toBeGreaterThan(0)
    expect(new Set(asked)).toEqual(new Set(['c1']))
  })

  const patternsOf = (revision: Record<string, string>) => {
    const repo = memoryRepository({ c1: revision })
    return readWorkspacePatterns(revisionTree(repo, 'c1', repo.list('c1'), '/workspace'))
  }

  it('appends pnpm block entries in order without repeating manifest entries', () => {
    expect(
      patternsOf({
        'package.json': '{"workspaces":{"packages":["apps/*","packages/*"]}}',
        'pnpm-workspace.yaml': [
          'catalog:',
          '  packages: [ignored]',
          'packages: # Members',
          '- packages/* # Already declared',
          "  - 'plugins/#local' # Keep the quoted hash",
          '',
          '  # More members',
          '    - "tools/#private"',
          '- examples/*',
          'other:',
          '  - ignored'
        ].join('\r\n')
      })
    ).toEqual(['apps/*', 'packages/*', 'plugins/#local', 'tools/#private', 'examples/*'])
  })

  it('reads a one-line pnpm list with plain and quoted entries', () => {
    expect(
      patternsOf({
        'package.json': '{"workspaces":["apps/*"]}',
        'pnpm-workspace.yaml': 'packages: [packages/*, \'plugins/#local\', "tools/[one],#private"] # Members\n'
      })
    ).toEqual(['apps/*', 'packages/*', 'plugins/#local', 'tools/[one],#private'])
  })

  it('reads escaped quotes, Unicode escapes, and embedded hashes in both pnpm list shapes', () => {
    const entries = [
      "'plugins/team''s#one'",
      '"plugins/team\\"s#two"',
      'plugins/team#three',
      '"packages/\\u0063ore"',
      '"plugins/\\x23\\U0001f331"'
    ]
    const block = ['packages:', ...entries.map((entry) => '  - ' + entry + ' # Member')].join('\n')
    const inline = 'packages: [' + entries.join(', ') + '] # Members'
    for (const yaml of [block, inline]) {
      expect(patternsOf({ 'package.json': '{}', 'pnpm-workspace.yaml': yaml })).toEqual([
        "plugins/team's#one",
        'plugins/team"s#two',
        'plugins/team#three',
        'packages/core',
        'plugins/#🌱'
      ])
    }
  })

  it.each(['group: packages/extra', '- packages/nested', '|', '>-'])(
    'stops reading a pnpm block list at %s',
    (item) => {
      expect(
        patternsOf({
          'package.json': '{}',
          'pnpm-workspace.yaml': ['packages:', '  - packages/core', '  - ' + item, '  - packages/web'].join('\n')
        })
      ).toEqual(['packages/core'])
    }
  )

  it.each(['catalog:\n  packages: [ignored]', 'packages: other', 'packages: [unclosed', 'packages:[ignored]'])(
    'keeps manifest patterns for an unsupported pnpm workspace declaration (%s)',
    (yaml) => {
      expect(patternsOf({ 'package.json': '{"workspaces":["apps/*"]}', 'pnpm-workspace.yaml': yaml })).toEqual([
        'apps/*'
      ])
    }
  )

  it('uses pnpm patterns for suites and cross-package imports', () => {
    const appTest = 'packages/app/app.test.ts'
    const source = 'packages/core/src/index.ts'
    const base = {
      'package.json': '{"name":"mono"}',
      'pnpm-workspace.yaml': 'packages: [packages/*, packages/core/plugins/*]',
      'packages/core/package.json': '{"name":"@mono/core","main":"./src/index.ts","scripts":{"test":"bun test"}}',
      [source]: 'export const value = 1\n',
      'packages/core/core.test.ts': 'export {}\n',
      'packages/app/package.json': '{"name":"app","scripts":{"test":"vitest"}}',
      [appTest]: "import { value } from '@mono/core'\nexport { value }\n",
      'packages/core/plugins/extra/package.json': '{"name":"extra","scripts":{"test":"vitest run"}}',
      'packages/core/plugins/extra/extra.spec.ts': 'export {}\n'
    }
    const repo = memoryRepository({ base, head: { ...base, [source]: 'export const value = 2\n' } })
    const inventory = { base: workspaceInventory(repo, 'base').view, head: workspaceInventory(repo, 'head').view }
    expect(inventory.head.suites.map((suite) => [suite.id, suite.runner])).toEqual([
      ['extra', 'vitest'],
      ['app', 'vitest'],
      ['@mono/core', 'bun']
    ])
    expect(inventory.head.tests.map((test) => [test.id, test.suite])).toEqual([
      [appTest, 'app'],
      ['packages/core/core.test.ts', '@mono/core'],
      ['packages/core/plugins/extra/extra.spec.ts', 'extra']
    ])
    const plan = selectTests({ repo, base: 'base', head: 'head', inventory, policy: { depth: 'transitive' } })
    expect(plan.required.map((test) => test.test)).toEqual([appTest])
    expect(plan.fallbacks).toEqual([])
  })

  it('applies pnpm exclusions and skips patterns with a double-star segment', () => {
    const revision = {
      ...files,
      'package.json': '{"name":"mono"}',
      'pnpm-workspace.yaml': "packages: [packages/*, '!packages/web', tools/**, '!**/test/**']"
    }
    const { view } = workspaceInventory(memoryRepository({ c1: revision }), 'c1')
    expect(view.workspaces).toEqual(['packages/core', 'packages/docs'])
  })

  it('gives a repository with neither workspace declaration the root suite alone', () => {
    const single = {
      'package.json': '{ "name": "single", "scripts": { "test": "vitest" } }\n',
      'src/a.ts': 'export const a = 1\n',
      'tests/a.test.ts': "import { a } from '../src/a'\n",
      'nested/package.json': '{ "name": "nested", "scripts": { "test": "bun test" } }\n',
      'nested/n.test.ts': 'export {}\n'
    }
    const { view, leftOut } = workspaceInventory(memoryRepository({ c1: single }), 'c1')
    expect(view.suites.map((s) => [s.id, s.dir, s.runner])).toEqual([['single', '.', 'vitest']])
    expect(view.tests.map((t) => t.id)).toEqual(['nested/n.test.ts', 'tests/a.test.ts'])
    expect(leftOut).toEqual({ packages: [], tests: [] })
  })

  it('leaves out each test under no suite folder when the root has no runner', () => {
    const noRootRunner = { ...files, 'package.json': '{ "name": "mono", "workspaces": ["packages/*"] }\n' }
    const { view, leftOut } = workspaceInventory(memoryRepository({ c1: noRootRunner }), 'c1')
    expect(view.suites.map((s) => s.id)).toEqual(['core'])
    expect(view.tests.map((t) => [t.id, t.suite])).toEqual([
      // The plugin folder is no workspace member here, so its test belongs to the suite above it.
      ['packages/core/plugins/extra/tests/extra.spec.ts', 'core'],
      ['packages/core/tests/core.test.ts', 'core']
    ])
    expect(leftOut).toEqual({
      packages: [
        { dir: '.', name: 'mono', reason: 'no-test-script', script: null },
        { dir: 'packages/docs', name: 'docs', reason: 'no-test-script', script: null },
        { dir: 'packages/web', name: 'web', reason: 'other-runner', script: 'jest' }
      ],
      tests: [
        'packages/docs/docs.test.ts',
        'packages/unnamed/unnamed.test.ts',
        'packages/web/tests/web.test.ts',
        'scripts/root.test.ts',
        'tools/deep/deep.test.ts'
      ]
    })
  })

  it('leaves out every test when the root has no runner and declares no workspaces', () => {
    const bare = { 'package.json': '{ "name": "bare" }\n', 'a.test.ts': 'export {}\n' }
    const { view, leftOut } = workspaceInventory(memoryRepository({ c1: bare }), 'c1')
    expect(view.suites).toEqual([])
    expect(view.tests).toEqual([])
    expect(leftOut).toEqual({
      packages: [{ dir: '.', name: 'bare', reason: 'no-test-script', script: null }],
      tests: ['a.test.ts']
    })
  })

  it('builds views selectTests accepts, and the selection follows the change', () => {
    const base = {
      ...files,
      'packages/core/src/x.ts': 'export const x = 0\n',
      'packages/core/tests/core.test.ts': "import { x } from '../src/x'\n"
    }
    const head = { ...base, 'packages/core/src/x.ts': 'export const x = 1\n' }
    const repo = memoryRepository({ base, head })
    const plan = selectTests({
      repo,
      base: 'base',
      head: 'head',
      inventory: { base: workspaceInventory(repo, 'base').view, head: workspaceInventory(repo, 'head').view },
      policy: { depth: 'transitive' }
    })
    expect(plannedTests(plan)).toEqual(['packages/core/tests/core.test.ts'])
  })
})

// ── Entries that add and never decide ──────────────────────────────────────

const ENTRY_A = 'tests/a.test.ts'
const ENTRY_B = 'tests/b.test.ts'
const ENTRY_LIB = 'export function used(): number {\n  return 1\n}\nexport function unused(): number {\n  return 2\n}\n'
const ENTRY_FILES: Record<string, string> = {
  'src/lib.ts': ENTRY_LIB,
  'src/other.ts': 'export const other = 1\n',
  [ENTRY_A]: "import { used } from '../src/lib'\n",
  [ENTRY_B]: "import { unused } from '../src/lib'\nimport { other } from '../src/other'\n",
  'data/table.txt': '1\n',
  'data/stale.txt': 'now\n',
  'data/keys.json': '{ "version": 1, "name": "x" }\n',
  'folder/one.txt': 'one\n'
}
/** `b` is the declared reader of every data file, so the static rules never take `a` for a change of one. */
const ENTRY_DECLARATIONS: InventoryDeclarations = {
  suites: [{ id: 'all', dir: '.', runner: 'bun', preload: null }],
  edges: ['data/table.txt', 'data/stale.txt', 'data/keys.json', 'folder/'].map((input) => ({
    input,
    kind: 'fixture' as const,
    readerKind: 'raw-bytes' as const,
    readers: [ENTRY_B],
    source: 'declared'
  })),
  unknowns: [],
  policies: [],
  settled: [
    { id: 'version', input: 'data/keys.json', format: 'json', domain: { keys: ['version'] }, readers: [ENTRY_B] }
  ]
}
const ENTRY_OF_A: RecordedTest = {
  reads: [ENTRY_A, 'src/lib.ts', 'data/table.txt', 'data/stale.txt', 'data/keys.json'],
  listed: ['folder']
}

/** A selection over the files above, `a` recorded as `entry`; `outdated` takes the record where one file it read differed. */
function selectEntry(
  change: Record<string, string>,
  entry: RecordedTest | null,
  options: { outdated?: boolean; passes?: { test: string; key: string; head: string; source: string }[] } = {}
) {
  const recorded = { ...ENTRY_FILES, ...(options.outdated ? { 'data/stale.txt': 'then\n' } : {}) }
  const head = { ...ENTRY_FILES, ...change }
  const record: ReadRecord = {
    schema: READ_RECORD_SCHEMA,
    schemaVersion: 2,
    commit: options.outdated ? 'recorded' : 'base',
    platform: 'linux',
    tests: {
      [ENTRY_B]: { reads: [ENTRY_B, 'src/lib.ts', 'src/other.ts'], listed: [] },
      ...(entry ? { [ENTRY_A]: entry } : {})
    }
  }
  const repo = memoryRepository({ recorded, base: ENTRY_FILES, head })
  const plan = selectTests({
    repo,
    base: 'base',
    head: 'head',
    inventory: {
      head: inventoryViewOf('head', head, ENTRY_DECLARATIONS),
      base: inventoryViewOf('base', ENTRY_FILES, ENTRY_DECLARATIONS)
    },
    policy: { depth: 'transitive' },
    records: { record, platform: 'linux' },
    ...(options.passes ? { history: { context: 'context', passes: options.passes, failures: [] } } : {})
  })
  const reasons = plan.required.find((t) => t.test === ENTRY_A)?.reasons.map((r) => r.kind) ?? []
  return { plan, planned: plannedTests(plan), reasonsOfA: [...new Set(reasons)].sort(), record, repo }
}

const TABLE_CHANGE = { 'data/table.txt': '2\n' }
const USED_CHANGE = { 'src/lib.ts': ENTRY_LIB.replace('return 1', 'return 3') }
const UNUSED_CHANGE = { 'src/lib.ts': ENTRY_LIB.replace('return 2', 'return 3') }

it('selects tests with no entry or an earlier entry for an unrelated change', () => {
  const change = { 'src/other.ts': 'export const other = 2\n' }
  for (const entry of [null, { ...ENTRY_OF_A, fallback: 'earlier' as const }]) {
    const { plan, planned } = selectEntry(change, entry)
    expect(planned).toEqual([ENTRY_A, ENTRY_B])
    expect(plan.records.fallbacks.map(({ id, tests }) => [id, tests])).toEqual([
      [entry ? 'record-earlier' : 'no-record', [ENTRY_A]]
    ])
    expect(plan.required.find(({ test }) => test === ENTRY_A)?.reasons).toContainEqual(
      expect.objectContaining({ kind: 'conservative-fallback', via: 'src/other.ts' })
    )
    expect(selectEntry({}, entry).planned).toEqual([])
  }
})

/** A pass stored under the key a whole entry gives, offered to a selection that holds the same entry marked `fallback`. */
function storedPass(fallback: NonNullable<RecordedTest['fallback']>) {
  // The entry lists no file the change touches, so a whole one keys the test by what it lists, unchanged.
  const whole: RecordedTest = { reads: [ENTRY_A, 'data/table.txt'], listed: [] }
  const marked = { ...whole, fallback }
  const keyOf = (entry: RecordedTest): string => {
    const { repo, record } = selectEntry(USED_CHANGE, entry)
    return passEntryKey({
      repo,
      revision: 'head',
      context: 'context',
      records: { record, platform: 'linux' },
      test: ENTRY_A
    }) as string
  }
  const wholeKey = keyOf(whole)
  const passes = [{ test: ENTRY_A, key: wholeKey, head: 'earlier', source: 'hand' }]
  const { plan, planned } = selectEntry(USED_CHANGE, marked, { passes })
  return { wholeKey, markedKey: keyOf(marked), reused: plan.reused, planned }
}

describe('an outdated record adds its test', () => {
  const outdated = (change: Record<string, string>, entry: RecordedTest | null = ENTRY_OF_A) =>
    selectEntry(change, entry, { outdated: true })

  it('is selected by a change to a file only its record knows', () => {
    expect(outdated(TABLE_CHANGE, null).reasonsOfA).toEqual(['conservative-fallback'])
    const { planned, reasonsOfA } = outdated(TABLE_CHANGE)
    expect(planned).toEqual([ENTRY_A])
    expect(reasonsOfA).toEqual(['recorded-read'])
  })

  it('is selected by a file added in a folder it listed', () => {
    expect(outdated({ 'folder/two.txt': 'two\n' }).reasonsOfA).toEqual(['recorded-read'])
    expect(outdated({ 'folder/two.txt': 'two\n' }).planned).toEqual([ENTRY_A])
  })

  it('keeps its static reasons beside that, and stays among the tests left to the static rules', () => {
    const without = selectEntry(USED_CHANGE, { fallback: 'git-read', reads: [ENTRY_A], listed: [] }).reasonsOfA
    const { plan, reasonsOfA } = outdated(USED_CHANGE)
    expect(without.length).toBeGreaterThan(0)
    expect(reasonsOfA).toEqual([...without, 'recorded-read' as const].sort())
    expect(plan.records.recorded).toEqual([ENTRY_B])
    expect(plan.records.fallbacks).toEqual([
      {
        id: 'record-input-changed',
        reason: 'a path in the test record changed between the record commit and the base',
        tests: [ENTRY_A]
      }
    ])
  })

  it('is left out by a change its record does not reach and the static rules do not take', () => {
    expect(outdated({ 'src/other.ts': 'export const other = 2\n' }).planned).toEqual([ENTRY_B])
  })

  it('is left out by a settled change, and selected by another change of the same file', () => {
    expect(outdated({ 'data/keys.json': '{ "version": 2, "name": "x" }\n' }).planned).toEqual([])
    expect(outdated({ 'data/keys.json': '{ "version": 1, "name": "y" }\n' }).planned).toEqual([ENTRY_A])
  })

  it('is left out by changed names its imports never reach', () => {
    expect(outdated(UNUSED_CHANGE).planned).toEqual([ENTRY_B])
  })
})

describe('an incomplete entry adds its test', () => {
  const gitRead: RecordedTest = { ...ENTRY_OF_A, fallback: 'git-read', gitReaders: ['git log'] }
  const truncated: RecordedTest = { ...ENTRY_OF_A, fallback: 'truncated-path' }

  for (const entry of [gitRead, truncated])
    it(`selects a test whose entry is ${entry.fallback} for a change of a file only that entry lists`, () => {
      const { plan, planned, reasonsOfA } = selectEntry(TABLE_CHANGE, entry)
      expect(plan.records.commit).toBe('base')
      expect(planned).toEqual([ENTRY_A])
      expect(reasonsOfA).toEqual(['recorded-read'])
      expect(plan.records.fallbacks.map((f) => [f.id, f.tests])).toEqual([[`record-${entry.fallback}`, [ENTRY_A]]])
    })

  it('still selects it where the static rules take it', () => {
    expect(selectEntry(USED_CHANGE, { ...gitRead, reads: [ENTRY_A] }).planned).toContain(ENTRY_A)
  })

  it('leaves it out for a declared settled change', () => {
    expect(selectEntry({ 'data/keys.json': '{ "version": 2, "name": "x" }\n' }, gitRead).planned).toEqual([])
  })

  it('counts no stored pass for it', () => {
    const pass = storedPass('git-read')
    expect(pass.markedKey).not.toBe(pass.wholeKey)
    expect(pass.planned).toContain(ENTRY_A)
    expect(pass.reused).toEqual([])
  })
})

describe('an earlier entry adds its test', () => {
  it('takes the test for a change only its earlier entry knows, with a record of the base itself', () => {
    const { plan, planned } = selectEntry(TABLE_CHANGE, { ...ENTRY_OF_A, fallback: 'earlier' })
    expect(planned).toEqual([ENTRY_A])
    expect(plan.records.fallbacks).toEqual([
      {
        id: 'record-earlier',
        reason: 'the test could not be recorded at the record’s commit, so its entry is from an earlier one',
        tests: [ENTRY_A]
      }
    ])
  })

  it('counts no stored pass for an earlier entry', () => {
    const pass = storedPass('earlier')
    expect(pass.markedKey).not.toBe(pass.wholeKey)
    expect(pass.planned).toContain(ENTRY_A)
    expect(pass.reused).toEqual([])
  })
})
