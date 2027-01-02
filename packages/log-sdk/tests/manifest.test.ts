import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as contract from '../src/contract-entry.js'
import * as custom from '../src/contract/custom.js'
import * as ids from '../src/contract/ids.js'
import * as forge from '../src/forge-entry.js'
import * as hooks from '../src/hooks-entry.js'
import * as root from '../src/index.js'
import * as narration from '../src/narration-entry.js'
import * as reader from '../src/reader-entry.js'
import * as sender from '../src/sender-entry.js'
import * as writer from '../src/writer-entry.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('publishes the Log SDK publicly from its Vinaya repository directory', () => {
  expect(manifest).not.toHaveProperty('private')
  expect(manifest.publishConfig.access).toBe('public')
  expect(manifest.repository).toEqual({
    type: 'git',
    url: 'git+https://github.com/atta-labs/vinaya.git',
    directory: 'packages/log-sdk'
  })
  expect(manifest.files).toEqual(['dist', 'src', 'README.md', 'LICENSE'])
})

test('releases on one version with the command-line package: both are in the changeset fixed group', () => {
  const config = JSON.parse(readFileSync(new URL('../../../.changeset/config.json', import.meta.url), 'utf8')) as {
    fixed: string[][]
  }
  const group = config.fixed.find((g) => g.includes(manifest.name))
  expect(group).toBeDefined()
  expect(group).toContain('@attalabs/vinaya')
  expect(group).toContain('@attalabs/vinaya-log-sdk')
})

test('uses built entry points for Node and keeps source exports for Bun', () => {
  expect(manifest.bin).toEqual({ 'vinaya-log': 'dist/bin/vinaya-log.js' })
  expect(manifest.types).toBe('./dist/index.d.ts')
  expect(manifest.exports['.']).toEqual({
    source: './src/index.ts',
    bun: './src/index.ts',
    types: './dist/index.d.ts',
    import: './dist/index.js',
    default: './dist/index.js'
  })
})

// The contract entry: the stored-event contract alone, for a receiver — such as the Log server's Worker — that
// cannot load the root entry, whose writer and sender need Node modules a Worker runtime does not provide.
const contractSource = './src/contract-entry.ts'
const IMPORT_OR_EXPORT_FROM = /^\s*(?:import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/gm
// The forms that load a module without a `from` clause: a side-effect import, a dynamic import and a `require` call.
const LOAD_WITHOUT_FROM =
  /^\s*import\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"`]([^'"`]+)['"`]|\brequire\s*\(\s*['"`]([^'"`]+)['"`]/gm

/** Every module a source file loads at run time: `from` clauses that are not type-only, and the forms without one. */
function runtimeSpecifiers(text: string): string[] {
  const specifiers: string[] = []
  for (const match of text.matchAll(IMPORT_OR_EXPORT_FROM)) if (!match[1]) specifiers.push(match[2] as string)
  for (const match of text.matchAll(LOAD_WITHOUT_FROM)) specifiers.push((match[1] ?? match[2] ?? match[3]) as string)
  return specifiers
}

test('the run-time import scan names every form that loads a module and skips type-only imports', () => {
  expect(
    runtimeSpecifiers(
      [
        "import { z } from 'zod'",
        "import type { OtelRecord } from '../reader/records.js'",
        "export { traceIdFor } from './ids.js'",
        "import 'node:fs'",
        "const os = await import('node:os')",
        "const path = require('node:path')"
      ].join('\n')
    ).sort()
  ).toEqual(['./ids.js', 'node:fs', 'node:os', 'node:path', 'zod'])
})

test('declares a contract entry in the root entry shape, with a workerd condition naming its source', () => {
  expect(manifest.exports['./catalogue']).toEqual({
    source: './src/contract/catalogue.ts',
    bun: './src/contract/catalogue.ts',
    types: './dist/contract/catalogue.d.ts',
    import: './dist/contract/catalogue.js',
    default: './dist/contract/catalogue.js'
  })
  expect(manifest.exports['./custom']).toEqual({
    source: './src/contract/custom.ts',
    bun: './src/contract/custom.ts',
    types: './dist/contract/custom.d.ts',
    import: './dist/contract/custom.js',
    default: './dist/contract/custom.js'
  })
  expect(manifest.exports['./contract']).toEqual({
    source: contractSource,
    bun: contractSource,
    workerd: contractSource,
    types: './dist/contract-entry.d.ts',
    import: './dist/contract-entry.js',
    default: './dist/contract-entry.js'
  })
})

test('the contract entry re-exports the custom, redact, schema and store contract modules and nothing else', () => {
  const text = readFileSync(new URL(`../${contractSource}`, import.meta.url), 'utf8')
  expect([...text.matchAll(IMPORT_OR_EXPORT_FROM)].map((m) => m[2])).toEqual([
    './contract/custom.js',
    './contract/redact.js',
    './contract/schema.js',
    './contract/store.js'
  ])
})

test('every name the contract entry exports is also exported by the root entry', () => {
  const names = Object.keys(contract)
  expect(names.length).toBeGreaterThan(0)
  expect(names.filter((name) => !(name in root))).toEqual([])
})

test('every name the custom-event entry exports is also exported by the root entry', () => {
  const names = Object.keys(custom)
  expect(names.length).toBeGreaterThan(0)
  expect(names.filter((name) => !(name in root))).toEqual([])
})

// The seven part entries: each is declared in the root entry's shape, names its source, and exports only names the
// root entry also exports.
const PART_ENTRIES = [
  { subpath: './ids', source: './src/contract/ids', exported: ids },
  { subpath: './writer', source: './src/writer-entry', exported: writer },
  { subpath: './reader', source: './src/reader-entry', exported: reader },
  { subpath: './narration', source: './src/narration-entry', exported: narration },
  { subpath: './hooks', source: './src/hooks-entry', exported: hooks },
  { subpath: './sender', source: './src/sender-entry', exported: sender },
  { subpath: './forge', source: './src/forge-entry', exported: forge }
]

test('declares the seven part entries in the root entry shape, each naming its source for Bun and its built files for Node', () => {
  expect(Object.keys(manifest.exports)).toEqual([
    '.',
    './contract',
    './catalogue',
    './custom',
    ...PART_ENTRIES.map((entry) => entry.subpath),
    './settings-catalogue',
    './package.json'
  ])
  for (const entry of PART_ENTRIES) {
    const built = entry.source.replace('./src/', './dist/')
    expect(manifest.exports[entry.subpath]).toEqual({
      source: `${entry.source}.ts`,
      bun: `${entry.source}.ts`,
      types: `${built}.d.ts`,
      import: `${built}.js`,
      default: `${built}.js`
    })
  }
})

for (const entry of PART_ENTRIES) {
  test(`every name the ${entry.subpath} entry exports is also exported by the root entry`, () => {
    const names = Object.keys(entry.exported)
    expect(names.length).toBeGreaterThan(0)
    expect(names.filter((name) => !(name in root))).toEqual([])
  })
}

// The runtime names the root entry exports, written out so that removing, renaming or adding one is an edit of
// this list. Outside users import these names from the published package; type-only exports have no runtime name.
const ROOT_ENTRY_NAMES = [
  'ALL_ATTRIBUTE_NAMES',
  'ALL_EVENT_NAMES',
  'ALL_SPAN_NAMES',
  'ATTRIBUTE_NAMES',
  'CLAUDE_CODE_COMMAND',
  'CLAUDE_CODE_EVENTS',
  'CODEX_COMMAND',
  'CODEX_EVENTS',
  'CODEX_HOOKS_FILE',
  'CODEX_TRUST_STEPS',
  'CODE_TOKEN_PATTERN',
  'CONFIDENCE_REASON_MAX_LENGTH',
  'CUSTOM_EVENT_MAX_FIELDS',
  'CUSTOM_EVENT_NAME_MAX_LENGTH',
  'CUSTOM_EVENT_NAME_PATTERN',
  'CUSTOM_EVENT_RESERVED_NAMESPACE',
  'CUSTOM_FIELD_MAX_WORDS',
  'CUSTOM_FIELD_NAME_MAX_LENGTH',
  'CUSTOM_FIELD_NAME_PATTERN',
  'CUSTOM_TEXT_MAX_LENGTH',
  'CUSTOM_WORD_MAX_LENGTH',
  'CUSTOM_WORD_PATTERN',
  'CustomEventDeclarationsSchema',
  'CustomEventSchema',
  'DEFAULT_KEEP_DAYS',
  'DevReviewLoopEventSchema',
  'DispatchEventSchema',
  'EARLIER_EVENT_PREFIX',
  'EARLIER_WRITER_PREFIX',
  'EMIT_USAGE',
  'EVENT_NAMES',
  'EffectEventSchema',
  'FINDING_CATEGORIES',
  'FORBIDDEN_CONTENT_ATTRIBUTES',
  'FlowSchema',
  'ForgeOpSchema',
  'ForgeWriteEventSchema',
  'GENAI_CONVENTIONS_VERSION',
  'GateEventSchema',
  'GateOutcomeSchema',
  'HOST_VALUES',
  'HandoffEventSchema',
  'HeaderMetaSchema',
  'HeaderMetaV1Schema',
  'HeaderMetaV2Schema',
  'HeaderMetaV3Schema',
  'HeaderMetaV4Schema',
  'HeaderSchema',
  'HostSchema',
  'InputVersionsSchema',
  'KNOWN_SCHEMA_VERSIONS',
  'LOG_RULING_KINDS',
  'LineageSchema',
  'LogEventSchema',
  'MAX_SEND_BACK_TESTS',
  'NARRATION_KINDS',
  'OperationEventSchema',
  'OperationResultSchema',
  'PAUSE_CAUSES',
  'ProvenanceSchema',
  'REFUSAL_REASONS',
  'REVIEW_FINDING_DESCRIPTION_MAX_LENGTH',
  'ROLE_NAME_PATTERN',
  'RoleAttemptEventSchema',
  'RoleAttemptOutcomeSchema',
  'RoleSchema',
  'SEND_BACK_CAUSES',
  'SPAN_NAMES',
  'UNRECORDABLE_FIELD_NAME',
  'UsageEventSchema',
  'WorkSchema',
  'agentSpanIdFor',
  'applyTrust',
  'checkCustomEvent',
  'checkRecordContract',
  'checkReservedNames',
  'classifyStoredLine',
  'connect',
  'convertEarlierEvents',
  'createFixtureStore',
  'createFolderSource',
  'createLineReader',
  'createLiveEarlierConverter',
  'createOrdering',
  'createOtlpSource',
  'createReader',
  'createRunIdGenerator',
  'defaultRuntimeDir',
  'describeContractFailure',
  'followPullRequest',
  'identityOf',
  'inspectCommandHook',
  'isSpanName',
  'latestOpenStart',
  'logHookHost',
  'mergeCommandHooks',
  'narrate',
  'pauseWords',
  'plainText',
  'processAndRunnerOf',
  'pushProgressWords',
  'readFields',
  'readOtlpDocument',
  'readPageFrom',
  'reasonWaitsOn',
  'recordIdentity',
  'redact',
  'refusalReasonsFor',
  'repoSegment',
  'reservedNamesOf',
  'resolveSettings',
  'sendBackAttributes',
  'sendLocalCopy',
  'spanIdFor',
  'spanName',
  'syncForge',
  'traceIdFor',
  'writeWholeSpan'
]

test('the root entry exports exactly the runtime names written in the list, and a difference names each one', () => {
  const exported = Object.keys(root).sort()
  const listed = new Set(ROOT_ENTRY_NAMES)
  const missing = ROOT_ENTRY_NAMES.filter((name) => !(name in root))
  const extra = exported.filter((name) => !listed.has(name))
  expect({ missing, extra }).toEqual({ missing: [], extra: [] })
  expect(exported).toEqual(ROOT_ENTRY_NAMES)
})

test('the contract entry loads no Node module a Worker runtime lacks: node:crypto, under nodejs_compat, is its only one', () => {
  const seen = new Set<string>()
  const external = new Set<string>()
  const pending = [new URL(`../${contractSource}`, import.meta.url)]
  while (pending.length > 0) {
    const file = pending.pop() as URL
    if (seen.has(file.href)) continue
    seen.add(file.href)
    for (const specifier of runtimeSpecifiers(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) pending.push(new URL(specifier.replace(/\.js$/, '.ts'), file))
      else external.add(specifier)
    }
  }
  expect([...external].sort()).toEqual(['node:crypto', 'zod'])
})

test('the packed package holds the built files the contract entry names', () => {
  const build = JSON.parse(readFileSync(new URL('../tsconfig.build.json', import.meta.url), 'utf8')) as {
    compilerOptions: { rootDir: string; outDir: string }
    include: string[]
  }
  expect(build.compilerOptions.rootDir).toBe('./src')
  expect(build.compilerOptions.outDir).toBe('./dist')
  expect(build.include).toEqual(['src/**/*'])
  const entry = manifest.exports['./contract'] as Record<string, string>
  const built = contractSource.replace('./src/', './dist/').replace(/\.ts$/, '')
  expect(entry.types).toBe(`${built}.d.ts`)
  expect(entry.import).toBe(`${built}.js`)
  for (const path of Object.values(entry)) expect(manifest.files).toContain(path.replace(/^\.\//, '').split('/')[0])
})

// The settings entry: the Log's catalogue, for a part that lists or reads settings. It is no part of the root entry.
test('declares the settings catalogue entry', () => {
  expect(manifest.exports['./settings-catalogue']).toEqual({
    source: './src/settings-catalogue.ts',
    bun: './src/settings-catalogue.ts',
    types: './dist/settings-catalogue.d.ts',
    import: './dist/settings-catalogue.js',
    default: './dist/settings-catalogue.js'
  })
})
