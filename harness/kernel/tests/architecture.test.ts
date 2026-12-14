import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import ts from 'typescript'
import type { PathAliasTable } from '@attalabs/test-selection'
import { readAliasTable } from '@harness/kernel/imports/alias-table.js'
import { parse } from 'yaml'
import {
  BASELINE_PATH,
  COMPARE_COMMAND,
  compareBase,
  compareWithBaseline,
  countSource,
  countTree,
  importsOfAnApp,
  importsOfAProcess,
  importsThroughForwarding,
  OWNERSHIP_MAP_PATH,
  ownershipRefusals,
  REPOSITORY_ROOT,
  readBaseline,
  readOwnershipMap,
  SOURCE_FILE,
  SPLIT_MAP_PATH,
  serializeBaseline,
  sourceFiles,
  WRITE_COMMAND,
  workingTree
} from './architecture-ratchet'

export { importsOfAnApp, importsOfAProcess, sourceFiles }

// The harness is generic machinery: it knows no process. A file under
// `harness/` that imports from `processes/`, by relative path or by the
// `@attalabs/process-` package scope, would tie the harness to one process.

const harnessRoot = join(import.meta.dir, '..')

// A module specifier inside `from '…'`, `import '…'`, `import('…')` or `require('…')`.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g

// Nor does it reach into an application: a file under `harness/` that imports
// from `apps/` would make the generic machinery depend on one product's code.
// The scan itself (`importsOfAnApp`) lives beside the ratchet's other specifier reading.

describe('harness never imports an app', () => {
  test('no file under harness/ imports from apps/', () => {
    const violations: string[] = []
    for (const file of sourceFiles(harnessRoot)) {
      if (file === import.meta.path) continue
      for (const specifier of importsOfAnApp(readFileSync(file, 'utf8'), readAliasTable(REPOSITORY_ROOT))) {
        violations.push(`${file.slice(harnessRoot.length + 1)} imports ${specifier}`)
      }
    }
    expect(violations).toEqual([])
  })

  test('the scan catches a planted offending import', () => {
    expect(importsOfAnApp("import { x } from '../../apps/cli/src/lib/thing'")).toEqual(['../../apps/cli/src/lib/thing'])
    expect(importsOfAnApp("const m = await import('../../../apps/cli/x')")).toEqual(['../../../apps/cli/x'])
    expect(importsOfAnApp("import { x } from './local'\nimport y from 'node:fs'")).toEqual([])
  })
})

describe('harness never imports a process', () => {
  test('no file under harness/ imports from processes/', () => {
    const violations: string[] = []
    for (const file of sourceFiles(harnessRoot)) {
      // This file names the forbidden specifiers as data, so it is not scanned.
      if (file === import.meta.path) continue
      for (const specifier of importsOfAProcess(readFileSync(file, 'utf8'), readAliasTable(REPOSITORY_ROOT))) {
        violations.push(`${file.slice(harnessRoot.length + 1)} imports ${specifier}`)
      }
    }
    expect(violations).toEqual([])
  })

  test('the scan catches a planted offending import', () => {
    expect(importsOfAProcess("import { x } from '../../processes/vinaya/thing'")).toEqual([
      '../../processes/vinaya/thing'
    ])
    expect(importsOfAProcess("import { x } from '@attalabs/process-vinaya'")).toEqual(['@attalabs/process-vinaya'])
    expect(importsOfAProcess("const m = await import('../processes/other')")).toEqual(['../processes/other'])
    expect(importsOfAProcess("import { x } from './local'\nimport y from 'node:fs'")).toEqual([])
  })

  test('the scan counts an aliased process import exactly as the relative one', () => {
    const aliases = readAliasTable(REPOSITORY_ROOT)
    expect(importsOfAProcess("import { x } from '@harness/workflow/checks/gate.js'", aliases)).toEqual([
      '@harness/workflow/checks/gate.js'
    ])
    expect(importsOfAProcess("const m = await import('@harness/workflow/loops/a.js')", aliases)).toEqual([
      '@harness/workflow/loops/a.js'
    ])
    expect(importsOfAProcess("import { x } from '@harness/kernel/gates/gate.js'", aliases)).toEqual([])
    expect(importsOfAnApp("import { x } from '@harness/kernel/gates/gate.js'", aliases)).toEqual([])
    // With no table an aliased specifier is just a package-shaped name, as before.
    expect(importsOfAProcess("import { x } from '@harness/workflow/checks/gate.js'")).toEqual([])
    const apps: PathAliasTable = [{ prefix: '@app/', directory: 'apps/cli/src/' }]
    expect(importsOfAnApp("import { x } from '@app/lib/thing.js'", apps)).toEqual(['@app/lib/thing.js'])
    expect(countSource("import { x } from '@harness/workflow/checks/gate.js'", [], aliases)).toBe(1)
    expect(countSource("import { x } from '../../harness/processes/vinaya-strict/checks/gate.js'", [], aliases)).toBe(1)
  })

  test('a CLI source whose process import is rewritten to the alias keeps its count; a kernel file importing it is counted', () => {
    const files = {
      'packages/typescript-config/base.json': JSON.stringify({
        compilerOptions: { paths: { '@harness/workflow/*': ['../../harness/processes/vinaya-strict/*'] } }
      }),
      'apps/cli/src/lib/relative.ts':
        "import { gate } from '../../../../harness/processes/vinaya-strict/checks/gate.js'\n",
      'apps/cli/src/lib/aliased.ts': "import { gate } from '@harness/workflow/checks/gate.js'\n",
      'harness/kernel/gates/kernel.ts': "import { gate } from '@harness/workflow/checks/gate.js'\n"
    }
    const { root } = plantedRepository(files, false)
    expect(countTree(root)).toEqual({
      'apps/cli/src/lib/relative.ts': 1,
      'apps/cli/src/lib/aliased.ts': 1,
      'harness/kernel/gates/kernel.ts': 1
    })
    // Without the table, the aliased specifiers are not counted: the reading is the table's.
    const bare = plantedRepository({ ...files, 'packages/typescript-config/base.json': '{}' }, false)
    expect(countTree(bare.root)).toEqual({ 'apps/cli/src/lib/relative.ts': 1 })
  })

  test('no file under harness/ reaches a process through a forwarding entry of the ownership map', () => {
    expect(importsThroughForwarding(REPOSITORY_ROOT)).toEqual([])
  })
})

// The harness writes no earlier-format Log event. The Log goes through the Log SDK's handle, so no source file
// imports the earlier-format sink's write functions (`log`, `logSync`, `logWithOptions`) or the Log SDK's live
// earlier-format converter. The Log server's self-test posts one fixed earlier-format line of its own and is the one
// file named here; the sink keeps its queue drain and its readers, which are not writes.

/** The earlier-format writers a source file may not reach for. */
const EARLIER_WRITER_NAMES = new Set(['log', 'logSync', 'logWithOptions', 'defaultLogSink'])
const EARLIER_CONVERTER_NAMES = new Set(['createLiveEarlierConverter', 'createLocalCopyWriter'])
/** The one source that posts an earlier-format line, to check that the Log server still accepts the format it stores. */
const EARLIER_FORMAT_SELFTEST = 'harness/processes/vinaya-strict/integration/bin/log-selftest.ts'

/** What a source text imports of the earlier-format writer or converter, by name. */
export function earlierFormatWrites(source: string): string[] {
  const found: string[] = []
  const sf = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true)
  sf.forEachChild((node) => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return
    const specifier = node.moduleSpecifier.text
    const base = specifier.replace(/\.js$/, '')
    if (base.endsWith('/convert-live')) found.push(`imports the live converter (${specifier})`)
    const bindings = node.importClause?.namedBindings
    if (bindings !== undefined && ts.isNamespaceImport(bindings) && base.endsWith('/log-sink'))
      found.push('imports the whole earlier-format sink as a namespace')
    if (bindings === undefined || !ts.isNamedImports(bindings)) return
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text
      if (base.endsWith('/log-sink') && EARLIER_WRITER_NAMES.has(imported))
        found.push(`imports the earlier-format writer's ${imported}`)
      if (EARLIER_CONVERTER_NAMES.has(imported)) found.push(`imports ${imported}`)
    }
  })
  return found
}

describe('the harness writes no earlier-format Log event', () => {
  test('no source of the harness or the command line calls the earlier-format writer or its live converter', () => {
    const violations: string[] = []
    for (const root of ['harness', 'apps/cli/src']) {
      for (const file of sourceFiles(join(REPOSITORY_ROOT, root))) {
        const path = relative(REPOSITORY_ROOT, file).split(sep).join('/')
        if (path === import.meta.path.slice(REPOSITORY_ROOT.length + 1) || path === EARLIER_FORMAT_SELFTEST) continue
        if (/\.test\.[tj]sx?$/.test(path) || path.split('/').includes('tests') || path.includes('/fixtures/')) continue
        for (const write of earlierFormatWrites(readFileSync(file, 'utf8'))) violations.push(`${path} ${write}`)
      }
    }
    expect(violations).toEqual([])
  })

  test('the scan names a planted writer or converter import', () => {
    expect(earlierFormatWrites("import { log } from '../log/log-sink.js'")).toEqual([
      "imports the earlier-format writer's log"
    ])
    expect(earlierFormatWrites("import { logSync as sync, currentRunId } from './log-sink'")).toEqual([
      "imports the earlier-format writer's logSync"
    ])
    expect(earlierFormatWrites("import { createLiveEarlierConverter } from '../x/convert-live.js'")).toEqual([
      'imports the live converter (../x/convert-live.js)',
      'imports createLiveEarlierConverter'
    ])
    expect(earlierFormatWrites("import { defaultLogSink } from './log-sink.js'")).toEqual([
      "imports the earlier-format writer's defaultLogSink"
    ])
    expect(earlierFormatWrites("import * as sink from './log-sink.js'")).toEqual([
      'imports the whole earlier-format sink as a namespace'
    ])
    expect(earlierFormatWrites("import { drainLogSink, outboxPathFor } from './log-sink.js'")).toEqual([])
  })
})

// The kernel's isolation folder is vendor-neutral: each vendor's sandbox and login live in that vendor's adapter, and
// the adapters import the shared isolation modules, never the other way. Three files drive the Engine generators of
// both vendors and so name the adapters by design. One test file is exempt by name: it pins both vendors' generated
// output and so imports both adapters.
const ISOLATION_FOLDER = 'harness/kernel/isolation'
const PINNED_OUTPUT_TEST = `${ISOLATION_FOLDER}/confinement-output.test.ts`
const ENGINE_DRIVING_ISOLATION_FILES = new Set([
  `${ISOLATION_FOLDER}/policy.ts`,
  `${ISOLATION_FOLDER}/probe.ts`,
  `${ISOLATION_FOLDER}/shell-eval.ts`
])

/** The specifiers of a source text that name a vendor adapter, by relative path or by the kernel alias. */
export function vendorAdapterImports(source: string): string[] {
  const offending: string[] = []
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[2] ?? ''
    if (/(^|\/)adapters\/agents\//.test(specifier)) offending.push(specifier)
  }
  return offending
}

describe('the isolation folder imports no vendor adapter outside the Engine generators', () => {
  test('only the three files that drive the Engine generators import a vendor adapter', () => {
    const violations: string[] = []
    for (const file of sourceFiles(join(REPOSITORY_ROOT, ISOLATION_FOLDER))) {
      const path = relative(REPOSITORY_ROOT, file).split(sep).join('/')
      if (ENGINE_DRIVING_ISOLATION_FILES.has(path) || path === PINNED_OUTPUT_TEST) continue
      for (const specifier of vendorAdapterImports(readFileSync(file, 'utf8'))) {
        violations.push(`${path} imports ${specifier}`)
      }
    }
    expect(violations).toEqual([])
  })

  test('the three Engine-driving files exist and still import a vendor adapter', () => {
    for (const path of ENGINE_DRIVING_ISOLATION_FILES) {
      expect(vendorAdapterImports(readFileSync(join(REPOSITORY_ROOT, path), 'utf8')).length).toBeGreaterThan(0)
    }
  })

  test('the scan catches a planted offending import, relative or aliased', () => {
    expect(vendorAdapterImports("import { x } from '../adapters/agents/claude-code/sandbox.js'")).toEqual([
      '../adapters/agents/claude-code/sandbox.js'
    ])
    expect(vendorAdapterImports("const m = await import('@harness/kernel/adapters/agents/codex/sandbox.js')")).toEqual([
      '@harness/kernel/adapters/agents/codex/sandbox.js'
    ])
    expect(vendorAdapterImports("import { x } from './confinement.js'\nimport y from 'node:fs'")).toEqual([])
  })
})

// The Log SDK is a package: the harness and the command line reach it by its name and its public entry only,
// never by a relative path into its folder and never by a deep subpath the package does not declare. The harness and
// the command line name one of the narrow entries the package manifest declares and never its root entry, which
// loads every part; the files below keep the root entry because the command-line program reads the emit argument
// helpers only the root entry exports, and the package-root test writes an import of the root entry into a probe
// file as a string. The Log server's Worker, which cannot load the root entry, may reach the package's declared
// contract entry.
const LOG_SDK_NAME = '@attalabs/vinaya-log-sdk'
const FILES_KEEPING_THE_ROOT_ENTRY = [
  'harness/processes/vinaya-strict/integration/bin/log-emit.ts',
  'apps/cli/tests/package-root.test.ts'
]
const LOG_SDK_CONTRACT_ENTRY = `${LOG_SDK_NAME}/contract`
const LOG_SDK_DECLARED_ENTRIES = Object.keys(
  (JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'packages/log-sdk/package.json'), 'utf8')) as { exports: object })
    .exports
)
  .filter((key) => key !== '.' && key !== './package.json')
  .map((key) => `${LOG_SDK_NAME}/${key.slice(2)}`)

export function logSdkImportsOffPublicEntry(
  source: string,
  allowedSubpaths: readonly string[] = [],
  refuseRootEntry = false
): string[] {
  const offending: string[] = []
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[2] ?? ''
    const relativeIntoPackage = specifier.startsWith('.') && /(^|\/)packages\/log-sdk(\/|$)/.test(specifier)
    const deepSubpath = specifier.startsWith(`${LOG_SDK_NAME}/`) && !allowedSubpaths.includes(specifier)
    const rootEntry = refuseRootEntry && specifier === LOG_SDK_NAME
    if (relativeIntoPackage || deepSubpath || rootEntry) offending.push(specifier)
  }
  return offending
}

describe('the harness and the command line import the Log SDK by name only', () => {
  test('no source or test of the harness or the command line imports the Log SDK by a relative path or a deep subpath', () => {
    const violations: string[] = []
    for (const root of ['harness', 'apps/cli']) {
      for (const file of sourceFiles(join(REPOSITORY_ROOT, root))) {
        if (file === import.meta.path) continue
        const path = relative(REPOSITORY_ROOT, file).split(sep).join('/')
        const refuseRootEntry = !FILES_KEEPING_THE_ROOT_ENTRY.includes(path)
        for (const specifier of logSdkImportsOffPublicEntry(
          readFileSync(file, 'utf8'),
          LOG_SDK_DECLARED_ENTRIES,
          refuseRootEntry
        ))
          violations.push(`${path} imports ${specifier}`)
      }
    }
    expect(violations).toEqual([])
  })

  test('the two files that keep the root entry still name it, so the list holds no stale file', () => {
    for (const path of FILES_KEEPING_THE_ROOT_ENTRY)
      expect(logSdkImportsOffPublicEntry(readFileSync(join(REPOSITORY_ROOT, path), 'utf8'), [], true)).toContain(
        LOG_SDK_NAME
      )
  })

  test('the scan names a planted root-entry import of the harness and of the command line, whatever it imports', () => {
    for (const root of ['harness', 'apps/cli']) {
      const planted = `${root}/planted.ts`
      for (const source of [
        "import { connect } from '@attalabs/vinaya-log-sdk'",
        "import type { OtelRecord } from '@attalabs/vinaya-log-sdk'",
        "export type * from '@attalabs/vinaya-log-sdk'",
        "type R = import('@attalabs/vinaya-log-sdk').OtelRecord",
        "const sdk = await import('@attalabs/vinaya-log-sdk')"
      ]) {
        const refuseRootEntry = !FILES_KEEPING_THE_ROOT_ENTRY.includes(planted)
        expect(
          logSdkImportsOffPublicEntry(source, LOG_SDK_DECLARED_ENTRIES, refuseRootEntry).map(
            (specifier) => `${planted} imports ${specifier}`
          )
        ).toEqual([`${planted} imports ${LOG_SDK_NAME}`])
      }
    }
    expect(
      logSdkImportsOffPublicEntry(
        "import { connect } from '@attalabs/vinaya-log-sdk/writer'",
        LOG_SDK_DECLARED_ENTRIES,
        true
      )
    ).toEqual([])
  })

  test('the scan names a planted relative or deep import and accepts the package name', () => {
    const declared = (source: string) => logSdkImportsOffPublicEntry(source, LOG_SDK_DECLARED_ENTRIES)
    for (const entry of LOG_SDK_DECLARED_ENTRIES) expect(declared(`import { x } from '${entry}'`)).toEqual([])
    expect(LOG_SDK_DECLARED_ENTRIES).toContain(`${LOG_SDK_NAME}/custom`)
    expect(declared("import { x } from '../../packages/log-sdk/src/contract/custom.js'")).toEqual([
      '../../packages/log-sdk/src/contract/custom.js'
    ])
    expect(declared("import { x } from '@attalabs/vinaya-log-sdk/custom/extra'")).toEqual([
      '@attalabs/vinaya-log-sdk/custom/extra'
    ])
    expect(declared("import pkg from '@attalabs/vinaya-log-sdk/package.json'")).toEqual([
      '@attalabs/vinaya-log-sdk/package.json'
    ])
    expect(logSdkImportsOffPublicEntry("import { a } from '../../../packages/log-sdk/src/index.js'")).toEqual([
      '../../../packages/log-sdk/src/index.js'
    ])
    expect(logSdkImportsOffPublicEntry("export * from '../../packages/log-sdk/src/contract/store'")).toEqual([
      '../../packages/log-sdk/src/contract/store'
    ])
    expect(
      logSdkImportsOffPublicEntry("const m = await import('@attalabs/vinaya-log-sdk/src/writer/connect.js')")
    ).toEqual(['@attalabs/vinaya-log-sdk/src/writer/connect.js'])
    expect(logSdkImportsOffPublicEntry("import { connect } from '@attalabs/vinaya-log-sdk'")).toEqual([])
    expect(logSdkImportsOffPublicEntry("import pkg from '@attalabs/vinaya-log-sdk/package.json'")).toEqual([
      '@attalabs/vinaya-log-sdk/package.json'
    ])
    expect(logSdkImportsOffPublicEntry("export * from '@attalabs/vinaya-log-sdk/contract'")).toEqual([
      '@attalabs/vinaya-log-sdk/contract'
    ])
  })
})

describe('the Log server imports the Log SDK by its name or its declared contract entry only', () => {
  test('no file of the Log server names a path inside the Log SDK or a subpath other than the contract entry', () => {
    const violations: string[] = []
    for (const file of sourceFiles(join(REPOSITORY_ROOT, 'apps/log-server'))) {
      const path = relative(REPOSITORY_ROOT, file).split(sep).join('/')
      for (const specifier of logSdkImportsOffPublicEntry(readFileSync(file, 'utf8'), [LOG_SDK_CONTRACT_ENTRY]))
        violations.push(`${path} imports ${specifier}`)
    }
    expect(violations).toEqual([])
  })

  test('the server scan refuses a planted relative path and an undeclared subpath and accepts the contract entry', () => {
    const scan = (source: string) => logSdkImportsOffPublicEntry(source, [LOG_SDK_CONTRACT_ENTRY])
    expect(scan("export * from '../../../packages/log-sdk/src/contract/store.js'")).toEqual([
      '../../../packages/log-sdk/src/contract/store.js'
    ])
    expect(scan("import { redact } from '@attalabs/vinaya-log-sdk/src/contract/redact.js'")).toEqual([
      '@attalabs/vinaya-log-sdk/src/contract/redact.js'
    ])
    expect(scan("import pkg from '@attalabs/vinaya-log-sdk/package.json'")).toEqual([
      '@attalabs/vinaya-log-sdk/package.json'
    ])
    expect(scan("import { x } from '@attalabs/vinaya-log-sdk/contract/store'")).toEqual([
      '@attalabs/vinaya-log-sdk/contract/store'
    ])
    expect(scan("export * from '@attalabs/vinaya-log-sdk/contract'")).toEqual([])
    expect(scan("import { redact } from '@attalabs/vinaya-log-sdk'")).toEqual([])
  })
})

// ── Planted repositories ────────────────────────────────────────────────────

const scratch = mkdtempSync(join(tmpdir(), 'architecture-ratchet-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
let repositories = 0

function run(root: string, args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=ratchet',
      '-c',
      'user.email=ratchet@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args
    ],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim()
}

/** Writes each file (a `null` deletes it), then commits; returns the new commit. */
function commit(root: string, files: Record<string, string | null>): string {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) rmSync(join(root, path), { force: true })
    else {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }
  }
  run(root, ['add', '-A'])
  run(root, ['commit', '-q', '--allow-empty', '-m', 'planted'])
  return run(root, ['rev-parse', 'HEAD'])
}

/** A planted repository whose base commit holds `files` and, unless told otherwise, their fresh baseline. */
function plantedRepository(files: Record<string, string>, withBaseline = true): { root: string; base: string } {
  const root = join(scratch, `repo-${++repositories}`)
  mkdirSync(root, { recursive: true })
  run(root, ['init', '-q'])
  commit(root, files)
  const base = withBaseline ? commitBaseline(root) : run(root, ['rev-parse', 'HEAD'])
  return { root, base }
}

/** Rewrites the planted repository's baseline from its tree and commits it, as the write command does. */
function commitBaseline(root: string, extra: Record<string, string | null> = {}): string {
  for (const [path, content] of Object.entries(extra)) {
    if (content === null) rmSync(join(root, path), { force: true })
    else {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }
  }
  return commit(root, { [BASELINE_PATH]: serializeBaseline(countTree(root)) })
}

/** Moves a file as `git mv` does, keeping its content, so git's rename detection pairs the two paths. */
function move(root: string, from: string, to: string, content?: string): Record<string, string | null> {
  return { [from]: null, [to]: content ?? readFileSync(join(root, from), 'utf8') }
}

// Enough unchanged lines that a small edit still reads as a rename to git.
const BODY = Array.from({ length: 40 }, (_, i) => `export const line${i} = ${i}`).join('\n')

// ── The counted ratchet ─────────────────────────────────────────────────────

describe('the counted ratchet', () => {
  test('every scanned file counts exactly its baseline entry', () => {
    expect(compareWithBaseline(countTree(REPOSITORY_ROOT), readBaseline(REPOSITORY_ROOT))).toEqual([])
  })

  test('every file the baseline counts has one exception row, with its reason and owner, and no row names another', () => {
    const rows = JSON.parse(readFileSync(join(import.meta.dir, 'architecture-exceptions.json'), 'utf8')) as {
      file: string
      reason: string
      owner: string
    }[]
    const baselineFiles = Object.keys(readBaseline(REPOSITORY_ROOT)).sort()
    expect(rows.map((row) => row.file).sort()).toEqual(baselineFiles)
    expect(new Set(rows.map((row) => row.file)).size).toBe(rows.length)
    expect(rows.filter((row) => row.reason.trim() === '' || row.owner.trim() === '')).toEqual([])
  })

  test('the count is the same on two runs over an unchanged tree', () => {
    expect(serializeBaseline(countTree(REPOSITORY_ROOT))).toBe(serializeBaseline(countTree(REPOSITORY_ROOT)))
  })

  test('scanned files are the ones the import checks walk', () => {
    expect(SOURCE_FILE.source).toBe('\\.(ts|tsx|js|jsx|mjs|cjs)$')
  })

  test('the committed ownership map holds no refused entry', () => {
    const read = (path: string): string | null => {
      try {
        return readFileSync(join(REPOSITORY_ROOT, path), 'utf8')
      } catch {
        return null
      }
    }
    expect(ownershipRefusals(readOwnershipMap(REPOSITORY_ROOT), read, workingTree(REPOSITORY_ROOT))).toEqual([])
  })

  test('a role token matches as a whole word, case-insensitively, optionally plural', () => {
    expect(countSource('const seat = "code-reviewer"')).toBe(1)
    expect(countSource('the developers and the reviewers')).toBe(2)
    expect(countSource('type DeveloperTurnResult = developerTurn')).toBe(2)
    expect(countSource('the code was developed')).toBe(0)
    expect(countSource('tranche-archivist, execution-planner, security-reviewer')).toBe(3)
    expect(countSource('the Principal ruled; the operator, the controller')).toBe(3)
    expect(countSource('reviewer_count, reviewer-seat, codeReviewer, reviewerss')).toBe(0)
  })

  test('process tokens match as substrings, and overlapping ones in one path count once', () => {
    expect(countSource("const launcher = '../../processes/vinaya/bin/run-engine.ts'")).toBe(1)
    expect(countSource("const launcher = '../../harness/processes/vinaya-strict/bin/run-engine.ts'")).toBe(1)
    expect(countSource("const scope = '@attalabs/process-vinaya-strict'")).toBe(1)
  })

  test('an import counts once per specifier, the names inside it included', () => {
    expect(countSource("import { x } from '../../processes/vinaya/loops/developer.ts'")).toBe(1)
    expect(countSource("import { x } from '@attalabs/harness'\nimport y from './local'")).toBe(0)
  })

  test('a role token added to a scanned file is above its baseline entry, naming the file, both counts and both commands', () => {
    const failures = compareWithBaseline({ 'apps/cli/src/lib/a.ts': 3 }, { 'apps/cli/src/lib/a.ts': 2 })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('apps/cli/src/lib/a.ts: counts 3, baseline 2')
    expect(failures[0]).toContain(WRITE_COMMAND)
    expect(failures[0]).toContain(COMPARE_COMMAND)
  })

  test('a new scanned file with a token fails with no baseline entry', () => {
    const failures = compareWithBaseline({ 'harness/core/src/new.ts': 1 }, {})
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('harness/core/src/new.ts: counts 1, baseline 0 — and has no baseline entry')
  })

  test('a lowered count fails until the baseline is lowered in the same change', () => {
    const failures = compareWithBaseline({ 'harness/kernel/gates/a.ts': 1 }, { 'harness/kernel/gates/a.ts': 4 })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('harness/kernel/gates/a.ts: counts 1, baseline 4 — below its baseline entry')
    expect(compareWithBaseline({}, { 'harness/kernel/gates/a.ts': 1 })[0]).toContain('counts 0, baseline 1')
  })

  test('only non-test source files of the scope roots, outside a process, are counted', () => {
    const { root } = plantedRepository(
      {
        'apps/cli/src/lib/a.ts': 'the developer',
        'apps/cli/src/lib/a.test.ts': 'the developer',
        'apps/cli/tests/b.ts': 'the developer',
        'harness/core/src/fixtures/c.ts': 'the developer',
        'harness/core/README.md': 'the developer',
        'harness/core/src/d.json': '{"role":"developer"}',
        'harness/processes/vinaya-strict/e.ts': 'the developer',
        'harness/kernel/tests/f.ts': 'the developer',
        'harness/kernel/gates/g.ts': 'the reviewer and the developer',
        'processes/vinaya/h.ts': 'the developer',
        'apps/log-server/src/i.ts': 'the developer'
      },
      false
    )
    expect(countTree(root)).toEqual({ 'apps/cli/src/lib/a.ts': 1, 'harness/kernel/gates/g.ts': 2 })
  })
})

// ── The base comparison ─────────────────────────────────────────────────────

describe('the base comparison', () => {
  test('a base with no baseline file passes with a notice', () => {
    const { root, base } = plantedRepository({ 'apps/cli/src/a.ts': 'the developer' }, false)
    commitBaseline(root)
    const result = compareBase(root, base)
    expect(result.failures).toEqual([])
    expect(result.notice).toContain('has no baseline')
  })

  test('an unchanged tree passes', () => {
    const { root, base } = plantedRepository({ 'apps/cli/src/a.ts': 'the developer' })
    expect(compareBase(root, base)).toMatchObject({ notice: null, failures: [], baseTotal: 1, headTotal: 1 })
  })

  test('a growth committed together with a rewritten baseline still fails', () => {
    const { root, base } = plantedRepository({ 'apps/cli/src/a.ts': 'the developer' })
    commitBaseline(root, { 'apps/cli/src/a.ts': 'the developer and the reviewer' })
    expect(compareWithBaseline(countTree(root), readBaseline(root))).toEqual([])
    const { failures } = compareBase(root, base)
    expect(failures[0]).toContain('apps/cli/src/a.ts: counts 2, base 1 — above its base entry')
    expect(failures[0]).toContain(WRITE_COMMAND)
    expect(failures[0]).toContain(COMPARE_COMMAND)
    expect(failures[1]).toContain('total: counts 2, base 1')
  })

  test('a new scanned file with a token fails against a base with no entry for it', () => {
    const { root, base } = plantedRepository({ 'apps/cli/src/a.ts': 'the developer' })
    commitBaseline(root, { 'harness/core/src/b.ts': 'the planner' })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/core/src/b.ts: counts 1, base 0 — a file with no base entry counts above zero'
    )
  })

  test('a renamed file keeps its count, and fails when its count grew', () => {
    const { root, base } = plantedRepository({ 'apps/cli/src/lib/a.ts': `// the developer\n${BODY}\n` })
    commitBaseline(root, move(root, 'apps/cli/src/lib/a.ts', 'harness/kernel/gates/a.ts'))
    expect(compareBase(root, base).failures).toEqual([])

    commitBaseline(root, { 'harness/kernel/gates/a.ts': `// the developer and the reviewer\n${BODY}\n` })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/kernel/gates/a.ts: counts 2, base 1 — above the base entry of apps/cli/src/lib/a.ts, which it was renamed from'
    )
  })

  test('a lowered count with a lowered baseline passes', () => {
    const { root, base } = plantedRepository({ 'apps/cli/src/a.ts': 'the developer and the reviewer' })
    commitBaseline(root, { 'apps/cli/src/a.ts': 'the developer' })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 2, headTotal: 1 })
  })
})

describe('the base comparison of declared splits', () => {
  const old = 'harness/kernel/gates/whole.ts'
  const first = 'harness/kernel/gates/first.ts'
  const second = 'harness/kernel/gates/second.ts'
  const unrelated = 'harness/kernel/gates/unrelated.ts'
  const original = '// developer reviewer planner\n'
  const splitMap = (...destinations: string[]): string => JSON.stringify({ [old]: destinations })

  test('pools the counts of the remaining old file and both new destinations', () => {
    const { root, base } = plantedRepository({ [old]: original })
    commit(root, {
      [old]: '// developer\n',
      [first]: '// reviewer\n',
      [second]: '// planner\n',
      [SPLIT_MAP_PATH]: splitMap(first, second)
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 3, headTotal: 3 })

    commit(root, { [second]: '// planner operator\n' })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining(
        `split of ${old} (${old}, ${first}, ${second}): combined count 4, combined base entries 3`
      ),
      expect.stringContaining('total: counts 4, base 3')
    ])
  })

  test('an existing destination contributes its own base entry once', () => {
    const { root, base } = plantedRepository({ [old]: original, [first]: '// operator\n' })
    commit(root, {
      [old]: '// developer\n',
      [first]: '// operator reviewer\n',
      [second]: '// planner\n',
      [SPLIT_MAP_PATH]: splitMap(first, second, first)
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 4, headTotal: 4 })

    commit(root, { [first]: '// operator reviewer architect\n', [second]: '// planner\n' })
    expect(compareBase(root, base).failures[0]).toContain('combined count 5, combined base entries 4')
  })

  test('a destination paired as a rename contributes no additional base allowance', () => {
    const { root, base } = plantedRepository({ [old]: `${original}${BODY}\n`, [unrelated]: '// operator\n' })
    commit(root, {
      ...move(root, old, first, `// developer reviewer\n${BODY}\n`),
      [second]: '// planner\n',
      [SPLIT_MAP_PATH]: splitMap(first, second)
    })
    expect(run(root, ['diff', '--find-renames', '--name-status', base, 'HEAD'])).toContain(`${old}\t${first}`)
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 4, headTotal: 4 })

    commit(root, { [second]: '// planner operator\n', [unrelated]: null })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining(
        `split of ${old} (${old}, ${first}, ${second}): combined count 4, combined base entries 3`
      )
    ])
  })

  test('a rename destination is a new path even when git pairs every new path', () => {
    const { root, base } = plantedRepository({ [old]: `${original}${BODY}\n`, [first]: '// operator\n' })
    commit(root, {
      ...move(root, old, second, `// developer reviewer\n${BODY}\n`),
      [first]: '// operator planner\n',
      [SPLIT_MAP_PATH]: splitMap(first, second)
    })
    expect(run(root, ['diff', '--find-renames', '--name-status', base, 'HEAD'])).toContain(`${old}\t${second}`)
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 4, headTotal: 4 })
  })

  test('an entry carried unchanged from the base split map passes an unrelated change', () => {
    const { root, base } = plantedRepository({ [old]: original })
    const split = commitBaseline(root, {
      [old]: '// developer\n',
      [first]: '// reviewer planner\n',
      [SPLIT_MAP_PATH]: splitMap(first)
    })
    expect(compareBase(root, base).failures).toEqual([])
    commit(root, { [unrelated]: 'export {}\n' })
    expect(compareBase(root, split)).toMatchObject({ failures: [], baseTotal: 3, headTotal: 3 })
  })

  test('a carried entry is not pooled: each of its files is held to its own base entry', () => {
    const { root, base } = plantedRepository({ [old]: original })
    const split = commitBaseline(root, {
      [old]: '// developer\n',
      [first]: '// reviewer planner\n',
      [SPLIT_MAP_PATH]: splitMap(first)
    })
    expect(compareBase(root, base).failures).toEqual([])
    commit(root, { [old]: '', [first]: '// reviewer planner developer\n' })
    expect(compareBase(root, split).failures).toEqual([expect.stringContaining(`${first}: counts 3, base 2`)])
  })

  test.each([
    { change: 'edits', map: () => splitMap(first, second) },
    { change: 'adds', map: () => JSON.stringify({ [old]: [first], [unrelated]: [second] }) }
  ])('an entry the change $change with no new destination is refused', ({ map }) => {
    const { root, base } = plantedRepository({ [old]: original, [unrelated]: original })
    const split = commitBaseline(root, {
      [old]: '// developer\n',
      [first]: '// reviewer planner\n',
      [second]: 'export {}\n',
      [SPLIT_MAP_PATH]: splitMap(first)
    })
    expect(compareBase(root, base).failures).toEqual([])
    commit(root, { [SPLIT_MAP_PATH]: map() })
    expect(compareBase(root, split).failures).toEqual([
      expect.stringContaining('" — no destination was added by this change. Remove the stale entry.')
    ])
  })

  test.each([
    { pairing: 'Git', destination: first, body: BODY },
    { pairing: 'same-name fallback', destination: 'harness/kernel/isolation/whole.ts', body: 'export {}' }
  ])('refuses a $pairing rename that would share a base entry outside the split', ({ destination, body }) => {
    const { root, base } = plantedRepository({ [old]: `${original}${BODY}\n`, [unrelated]: original })
    commit(root, {
      ...move(root, old, destination, `${original}${body}\n`),
      [unrelated]: null,
      [second]: original,
      [SPLIT_MAP_PATH]: splitMap(second)
    })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining(`rename destination ${destination}. Include the rename destination in this split`)
    ])

    commit(root, { [SPLIT_MAP_PATH]: splitMap(second, destination) })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining('combined count 6, combined base entries 3')
    ])
  })

  test('an uncommitted declaration grants no split allowance', () => {
    const { root, base } = plantedRepository({ [old]: original, [SPLIT_MAP_PATH]: '{}\n' })
    commit(root, { [old]: '', [first]: original })
    writeFileSync(join(root, SPLIT_MAP_PATH), splitMap(first))
    expect(compareBase(root, base).failures).toEqual([expect.stringContaining(`${first}: counts 3, base 0`)])
  })

  test('an uncounted same-name fallback destination can coexist with a split', () => {
    const fallback = 'harness/kernel/isolation/whole.ts'
    const { root, base } = plantedRepository({ [old]: `${original}${BODY}\n` })
    commit(root, {
      [old]: null,
      [first]: original,
      [fallback]: 'export {}\n',
      [SPLIT_MAP_PATH]: splitMap(first)
    })
    expect(run(root, ['diff', '--find-renames', '--name-status', base, 'HEAD'])).toContain(`A\t${fallback}`)
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 3, headTotal: 3 })
  })

  test('only an ownership transfer needed to cover the owner count conflicts with the split', () => {
    const forwarder = 'harness/kernel/isolation/whole.ts'
    const owner = 'harness/kernel/isolation/owner.ts'
    const { root, base } = plantedRepository({ [old]: `${original}${BODY}\n`, [owner]: '// developer\n' })
    commit(root, {
      [old]: null,
      [first]: original,
      [forwarder]: "export * from './owner'\n",
      [SPLIT_MAP_PATH]: splitMap(first),
      [OWNERSHIP_MAP_PATH]: JSON.stringify({ [forwarder]: owner })
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 4, headTotal: 4 })

    commit(root, { [first]: '// developer reviewer\n', [owner]: '// developer planner\n' })
    const { failures } = compareBase(root, base)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain(`ownership-map transfer from ${forwarder} to ${owner} needs a pooled base entry`)
    expect(failures[0]).toContain('Remove the split declaration or the conflicting ownership-map entry.')
  })

  test('disjoint splits can pass when Git pairs a path in one with a destination in the other', () => {
    const { root, base } = plantedRepository({ [old]: `${original}${BODY}\n`, [unrelated]: original })
    commit(root, {
      ...move(root, old, first),
      [unrelated]: '',
      [second]: original,
      [SPLIT_MAP_PATH]: JSON.stringify({ [old]: [second], [unrelated]: [first] })
    })
    expect(run(root, ['diff', '--find-renames', '--name-status', base, 'HEAD'])).toContain(`${old}\t${first}`)
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 6, headTotal: 6 })
  })

  test.each([
    { encoding: 'literal', key: JSON.stringify(old) },
    { encoding: 'escaped', key: `"\\u0068${old.slice(1)}"` }
  ])('refuses a repeated old path with a $encoding key', ({ key }) => {
    const { root, base } = plantedRepository({ [old]: original })
    commit(root, {
      [old]: '',
      [first]: 'export {}\n',
      [second]: original,
      [SPLIT_MAP_PATH]: `{${JSON.stringify(old)}: [${JSON.stringify(first)}], ${key}: [${JSON.stringify(second)}]}`
    })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining(`for "${old}" — the old path is repeated. Combine its destinations into one entry.`)
    ])
  })

  test('refuses a symlink committed at the split map path', () => {
    const { root, base } = plantedRepository({ [old]: original, [SPLIT_MAP_PATH]: '{}\n' })
    const path = join(root, SPLIT_MAP_PATH)
    rmSync(path)
    writeFileSync(join(dirname(path), 'other.json'), splitMap(first))
    symlinkSync('other.json', path)
    commit(root, { [old]: '', [first]: original })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining(`${SPLIT_MAP_PATH} refused. Commit a regular JSON file`)
    ])
  })

  test('escapes line breaks in a refused destination path', () => {
    const { root, base } = plantedRepository({ [old]: original })
    commit(root, { [first]: original, [SPLIT_MAP_PATH]: splitMap(first, `${second}\n`) })
    const { failures } = compareBase(root, base)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain(`"${second}\\n" is outside the head scan`)
    expect(failures[0]).not.toContain('\n')
  })

  test('an unnamed file still has its own allowance even when the split leaves room', () => {
    const { root, base } = plantedRepository({ [old]: original })
    commit(root, {
      [old]: '',
      [first]: '// developer\n',
      [unrelated]: '// operator\n',
      [SPLIT_MAP_PATH]: splitMap(first)
    })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining(`${unrelated}: counts 1, base 0 — a file with no base entry counts above zero`)
    ])
  })

  test.each([
    { name: 'a malformed destination list', map: { [old]: first }, entry: old, remedy: 'use a nonempty array' },
    {
      name: 'an old path without a base entry',
      map: { [second]: [first] },
      entry: second,
      remedy: 'Use an old path with a base entry'
    },
    {
      name: 'its own old path as a destination',
      map: { [old]: [old, first] },
      entry: old,
      remedy: 'Remove it from the destinations'
    },
    {
      name: 'a shared destination',
      map: { [old]: [first], [unrelated]: [first] },
      entry: unrelated,
      remedy: `the entry for ${old}. List the path in only one split entry`
    },
    {
      name: 'a destination used as another old path',
      map: { [old]: [unrelated, first], [unrelated]: [second] },
      entry: unrelated,
      remedy: `the entry for ${old}. List the path in only one split entry`
    },
    {
      name: 'a missing destination',
      map: { [old]: [first, 'harness/kernel/gates/missing.ts'] },
      entry: old,
      remedy: 'List only scanned destination files'
    }
  ])('refuses a split with $name and gives a remedy', ({ map, entry, remedy }) => {
    const { root, base } = plantedRepository({ [old]: original, [unrelated]: original })
    commit(root, { [first]: 'export {}\n', [second]: 'export {}\n', [SPLIT_MAP_PATH]: JSON.stringify(map) })
    const { failures } = compareBase(root, base)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain(`split map entry refused for "${entry}"`)
    expect(failures[0]).toContain(remedy)
  })

  test.each([
    { side: 'old path', ownership: { [first]: unrelated } },
    { side: 'owner', ownership: { [unrelated]: first } }
  ])('refuses a split destination that is an ownership map $side', ({ ownership }) => {
    const { root, base } = plantedRepository({ [old]: original })
    commit(root, {
      [old]: '',
      [first]: Object.hasOwn(ownership, first) ? "export * from './unrelated'\n" : '// developer\n',
      [unrelated]: Object.hasOwn(ownership, first) ? '// developer\n' : "export * from './first'\n",
      [SPLIT_MAP_PATH]: splitMap(first),
      [OWNERSHIP_MAP_PATH]: JSON.stringify(ownership)
    })
    expect(compareBase(root, base).failures).toEqual([
      expect.stringContaining(`for "${old}" — ${first} is in the ownership map. Keep the path in only one map.`)
    ])
  })
})

// ── Relocation equivalence ──────────────────────────────────────────────────

describe('a relocated dependency is unchanged, never growth', () => {
  test('an import re-pointed from a deleted forwarding module straight to the module it forwarded keeps its count', () => {
    const owner = 'harness/processes/vinaya-strict/integration/config/compose.ts'
    const { root, base } = plantedRepository({
      [owner]: `export function loadConfig() {}\n${BODY}\n`,
      'apps/cli/src/lib/settings.ts': `export { loadConfig } from '../../../../${owner.replace(/\.ts$/, '.js')}'\n`,
      'apps/cli/src/commands/doctor.ts': `import { loadConfig } from '../lib/settings.js'\n${BODY}\n`
    })
    commitBaseline(root, {
      'apps/cli/src/lib/settings.ts': null,
      'apps/cli/src/commands/doctor.ts': `import { loadConfig } from '../../../../${owner.replace(/\.ts$/, '.js')}'\n${BODY}\n`
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [] })

    // An import of another process module is still growth.
    commitBaseline(root, {
      'harness/processes/vinaya-strict/integration/other.ts': `${BODY}\n`,
      'apps/cli/src/commands/doctor.ts': `import { loadConfig } from '../../../../${owner.replace(/\.ts$/, '.js')}'\nimport { other } from '../../../../harness/processes/vinaya-strict/integration/other.js'\n${BODY}\n`
    })
    expect(compareBase(root, base).failures[0]).toContain('apps/cli/src/commands/doctor.ts: counts 1, base 0')
  })

  test('a workspace package import re-pointed to the module the package held keeps its count, whatever its folder is named', () => {
    const { root, base } = plantedRepository({
      'packages/widgets/package.json': '{ "name": "@attalabs/widgets" }',
      'packages/widgets/src/commands.ts': `export const COMMANDS = []\n${BODY}\n`,
      'packages/widgets/src/index.ts': "export { COMMANDS } from './commands'\n",
      'apps/cli/src/lib/output.ts': `import { COMMANDS } from '@attalabs/widgets'\n${BODY}\n`
    })
    commitBaseline(root, {
      ...move(root, 'packages/widgets/src/commands.ts', 'harness/processes/vinaya-strict/integration/commands.ts'),
      'packages/widgets/package.json': null,
      'packages/widgets/src/index.ts': null,
      'apps/cli/src/lib/output.ts': `import { COMMANDS } from '../../../../harness/processes/vinaya-strict/integration/commands.js'\n${BODY}\n`
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [] })
  })

  const launcher = (path: string): string =>
    `import { resolve } from 'node:path'\nexport const launcher = (root: string) => resolve(root, '${path}')\n`

  test('the launcher path rewritten to its location under the renamed process folder keeps its count', () => {
    const { root, base } = plantedRepository({
      'apps/cli/package.json': '{}',
      'apps/cli/src/lib/task-run-engine.ts': launcher('../../processes/vinaya/bin/run-engine.ts'),
      'processes/vinaya/bin/run-engine.ts': `${BODY}\n`
    })
    commitBaseline(root, {
      ...move(root, 'processes/vinaya/bin/run-engine.ts', 'harness/processes/vinaya-strict/bin/run-engine.ts'),
      'apps/cli/src/lib/task-run-engine.ts': launcher('../../harness/processes/vinaya-strict/bin/run-engine.ts')
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })

    commitBaseline(root, {
      'harness/processes/vinaya-strict/integration/other.ts': `${BODY}\n`,
      'apps/cli/src/lib/task-run-engine.ts': `import { other } from '../../../harness/processes/vinaya-strict/integration/other.ts'\n${launcher('../../harness/processes/vinaya-strict/bin/run-engine.ts')}`
    })
    expect(compareBase(root, base).failures[0]).toContain('apps/cli/src/lib/task-run-engine.ts: counts 2, base 1')
  })

  test("a CLI caller whose driver import is rewritten to the driver's process location keeps its count", () => {
    const caller = (specifier: string): string => `import { cancelDevReviewLoop } from '${specifier}'\n${BODY}\n`
    const { root, base } = plantedRepository({
      'apps/cli/src/lib/dev-review-loop.ts': `export function cancelDevReviewLoop() {}\n${BODY}\n`,
      'apps/cli/src/lib/task-tools/cancel.ts': caller('../dev-review-loop.js')
    })
    expect(countTree(root)).toEqual({})
    commitBaseline(root, {
      ...move(
        root,
        'apps/cli/src/lib/dev-review-loop.ts',
        'harness/processes/vinaya-strict/loops/dev-review/driver.ts'
      ),
      'apps/cli/src/lib/task-tools/cancel.ts': caller(
        '../../../../../harness/processes/vinaya-strict/loops/dev-review/driver.js'
      )
    })
    expect(countTree(root)).toEqual({ 'apps/cli/src/lib/task-tools/cancel.ts': 1 })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 0, headTotal: 0 })

    commitBaseline(root, {
      'harness/processes/vinaya-strict/loops/dev-review/seats.ts': `${BODY}\n`,
      'apps/cli/src/lib/task-tools/cancel.ts': `import { seats } from '../../../../../harness/processes/vinaya-strict/loops/dev-review/seats.js'\n${caller('../../../../../harness/processes/vinaya-strict/loops/dev-review/driver.js')}`
    })
    expect(compareBase(root, base).failures[0]).toContain(
      'apps/cli/src/lib/task-tools/cancel.ts: counts 1, base 0 — above its base entry'
    )
  })

  test('a claim anchor re-pointed to its moved file keeps its count, and a new claim naming a process path is growth', () => {
    const claim = (path: string): string => `// VINAYA:CLAIM: ${path} contains:export function dispatchRole(\n`
    const { root, base } = plantedRepository({
      'apps/cli/src/lib/dispatch.ts': `export function dispatchRole() {}\n${BODY}\n`,
      'harness/core/src/commands.ts': `${claim('apps/cli/src/lib/dispatch.ts')}${BODY}\n`
    })
    expect(countTree(root)).toEqual({})
    commitBaseline(root, {
      ...move(
        root,
        'apps/cli/src/lib/dispatch.ts',
        'harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts'
      ),
      'harness/core/src/commands.ts': `${claim('harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts')}${BODY}\n`
    })
    expect(countTree(root)).toEqual({ 'harness/core/src/commands.ts': 1 })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 0, headTotal: 0 })

    commitBaseline(root, {
      'harness/processes/vinaya-strict/loops/dev-review/dispatch/seats.ts': `export function dispatchRole() {}\n${BODY}\n`,
      'harness/core/src/commands.ts': `${claim('harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts')}${claim('harness/processes/vinaya-strict/loops/dev-review/dispatch/seats.ts')}${BODY}\n`
    })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/core/src/commands.ts: counts 1, base 0 — above its base entry'
    )
  })
})

// ── Moving code is moving, never adding ─────────────────────────────────────

// Nothing in common with BODY, so git's default rename detection does not pair a file holding one with a file holding the other.
const REWRITTEN = Array.from({ length: 40 }, (_, i) => `export const moved${i} = 'moved ${i}'`).join('\n')
const PROCESS_FILE = (name: string): string => `harness/processes/vinaya-strict/tools/${name}.ts`

describe('a moved file is moving, never adding', () => {
  test('(a) a rename git does not pair keeps its base entry when it is the only deleted and added file of that name', () => {
    const { root, base } = plantedRepository({ 'apps/cli/src/lib/a.ts': `// the developer\n${BODY}\n` })
    commitBaseline(
      root,
      move(root, 'apps/cli/src/lib/a.ts', 'harness/kernel/gates/a.ts', `// the developer\n${REWRITTEN}\n`)
    )
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })

    commitBaseline(root, { 'harness/kernel/gates/a.ts': `// the developer and the reviewer\n${REWRITTEN}\n` })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/kernel/gates/a.ts: counts 2, base 1 — above the base entry of apps/cli/src/lib/a.ts, which it was renamed from'
    )
  })

  test('(a) two deleted files of one name are never paired with the file added under it', () => {
    const { root, base } = plantedRepository({
      'apps/cli/src/lib/a.ts': `// the developer\n${BODY}\n`,
      'apps/cli/src/other/a.ts': `// the developer\n${BODY}\n`
    })
    commitBaseline(root, {
      'apps/cli/src/lib/a.ts': null,
      'apps/cli/src/other/a.ts': null,
      'harness/kernel/gates/a.ts': `// the developer\n${REWRITTEN}\n`
    })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/kernel/gates/a.ts: counts 1, base 0 — a file with no base entry counts above zero'
    )
  })

  test('(b) one counted import split into several, each of a file the change moves or adds out of its target, counts once', () => {
    const importing = (...names: string[]): string =>
      `${names.map((n) => `import { ${n} } from '../../../harness/processes/vinaya-strict/tools/${n}.js'`).join('\n')}\n${BODY}\n`
    const { root, base } = plantedRepository({
      [PROCESS_FILE('m')]: `export const m = 1\nexport const n = 2\n${BODY}\n`,
      'apps/cli/src/lib/c/c.ts': importing('m')
    })
    commitBaseline(root, {
      [PROCESS_FILE('m')]: `export const m = 1\n${BODY}\n`,
      [PROCESS_FILE('n')]: 'export const n = 2\n',
      'apps/cli/src/lib/c/c.ts': importing('m', 'n')
    })
    expect(countTree(root)).toEqual({ 'apps/cli/src/lib/c/c.ts': 2 })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })

    // The same second import of a file the change did not take out of the base import's target is growth.
    const untouched = plantedRepository({
      [PROCESS_FILE('m')]: `export const m = 1\n${BODY}\n`,
      [PROCESS_FILE('n')]: 'export const n = 2\n',
      'apps/cli/src/lib/c/c.ts': importing('m')
    })
    commitBaseline(untouched.root, { 'apps/cli/src/lib/c/c.ts': importing('m', 'n') })
    expect(compareBase(untouched.root, untouched.base).failures[0]).toContain(
      'apps/cli/src/lib/c/c.ts: counts 2, base 1 — above its base entry'
    )

    // A file the change adds while the base import's target stays as it was is not taken out of that target.
    const added = plantedRepository({
      [PROCESS_FILE('m')]: `export const m = 1\n${BODY}\n`,
      'apps/cli/src/lib/c/c.ts': importing('m')
    })
    commitBaseline(added.root, {
      [PROCESS_FILE('n')]: 'export const n = 2\n',
      'apps/cli/src/lib/c/c.ts': importing('m', 'n')
    })
    expect(compareBase(added.root, added.base).failures[0]).toContain(
      'apps/cli/src/lib/c/c.ts: counts 2, base 1 — above its base entry'
    )
  })

  test('(b) a relative barrel keeps its zero count when its re-exported module moves, but no unrelated import is excused', () => {
    const caller = 'harness/core/bin/tool.ts'
    const member = 'harness/core/src/member.ts'
    const barrel = 'harness/core/src/index.ts'
    const { root, base } = plantedRepository({
      [member]: `export const x = 1\n${BODY}\n`,
      [barrel]: "export { x } from './member'\n",
      [PROCESS_FILE('unrelated')]: 'export const y = 2\n',
      [caller]: `import { x } from '../src/index'\n${BODY}\n`
    })
    const movedImport = "import { x } from '../../../harness/processes/vinaya-strict/tools/member'\n"
    commitBaseline(root, {
      ...move(root, member, PROCESS_FILE('member'), `export const x = 1\n${BODY}\n`),
      [barrel]: '',
      [caller]: `${movedImport}${BODY}\n`
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 0, headTotal: 0 })
    commitBaseline(root, {
      [caller]: `${movedImport}import { y } from '../../../harness/processes/vinaya-strict/tools/unrelated'\n${BODY}\n`
    })
    expect(compareBase(root, base).failures[0]).toContain('counts 1, base 0')
  })

  test('(b) a package barrel split across its own module and a re-exported package still counts once', () => {
    const caller = 'apps/cli/src/caller.ts'
    const coreMember = 'packages/process-fixture/src/core-member.ts'
    const forgeMember = 'packages/shared-fixture/src/forge-member.ts'
    const coreBarrel = 'packages/process-fixture/src/index.ts'
    const forgeBarrel = 'packages/shared-fixture/src/index.ts'
    const { root, base } = plantedRepository({
      'packages/process-fixture/package.json': '{"main":"./src/index.ts"}',
      'packages/shared-fixture/package.json': '{"main":"./src/index.ts"}',
      [coreMember]: `export const x = 1\n${BODY}\n`,
      [forgeMember]: `export const y = 2\n${REWRITTEN}\n`,
      [coreBarrel]: "export { x } from './core-member'\nexport { y } from '@attalabs/shared-fixture'\n",
      [forgeBarrel]: "export { y } from './forge-member'\n",
      [caller]: "import { x, y } from '@attalabs/process-fixture'\n"
    })
    commitBaseline(root, {
      ...move(root, coreMember, PROCESS_FILE('core-member')),
      ...move(root, forgeMember, PROCESS_FILE('forge-member')),
      [coreBarrel]: '',
      [forgeBarrel]: '',
      [caller]:
        "import { x } from '../../../harness/processes/vinaya-strict/tools/core-member'\nimport { y } from '../../../harness/processes/vinaya-strict/tools/forge-member'\n"
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })
  })

  test('(b) an import of a file split into two added files counts once, and a third counted import is growth', () => {
    const importing = (...names: string[]): string =>
      `${names.map((n) => `import { ${n} } from '../../../harness/processes/vinaya-strict/tools/${n}.js'`).join('\n')}\n${BODY}\n`
    const { root, base } = plantedRepository({
      [PROCESS_FILE('whole')]: `export const x = 1\nexport const y = 2\n${BODY}\n`,
      'apps/cli/src/lib/c/c.ts': importing('whole')
    })
    commitBaseline(root, {
      [PROCESS_FILE('whole')]: null,
      [PROCESS_FILE('x')]: 'export const x = 1\n',
      [PROCESS_FILE('y')]: 'export const y = 2\n',
      [PROCESS_FILE('z')]: 'export const z = 3\n',
      'apps/cli/src/lib/c/c.ts': importing('x', 'y')
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })

    commitBaseline(root, { 'apps/cli/src/lib/c/c.ts': importing('x', 'y', 'z') })
    expect(compareBase(root, base).failures[0]).toContain(
      'apps/cli/src/lib/c/c.ts: counts 2, base 1 — above its base entry'
    )
  })

  test('(c) a path string re-pointed to a file moved by an unpaired rename keeps its count, and a new one is growth', () => {
    const launcher = (path: string): string =>
      `import { resolve } from 'node:path'\nexport const launcher = (root: string) => resolve(root, '${path}')\n${BODY}\n`
    const { root, base } = plantedRepository({
      'apps/cli/src/lib/launch.ts': launcher('../../processes/vinaya/bin/run.ts'),
      'processes/vinaya/bin/run.ts': `${BODY}\n`
    })
    commitBaseline(root, {
      ...move(root, 'processes/vinaya/bin/run.ts', 'harness/processes/vinaya-strict/bin/run.ts', `${REWRITTEN}\n`),
      'apps/cli/src/lib/launch.ts': launcher('../../harness/processes/vinaya-strict/bin/run.ts')
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })

    commitBaseline(root, {
      'harness/processes/vinaya-strict/bin/other.ts': 'export const unrelated = 1\n',
      'apps/cli/src/lib/launch.ts': `${launcher('../../harness/processes/vinaya-strict/bin/run.ts')}export const other = '../../harness/processes/vinaya-strict/bin/other.ts'\n`
    })
    expect(compareBase(root, base).failures[0]).toContain('apps/cli/src/lib/launch.ts: counts 2, base 1')
  })

  test('(d) a path in a comment re-pointed to its moved file keeps its count, and a comment naming another process file is growth', () => {
    const comment = (path: string): string => `// The entry point lives in ${path}.\n${BODY}\n`
    const { root, base } = plantedRepository({
      'apps/cli/src/lib/dispatch.ts': `export function dispatchRole() {}\n${BODY}\n`,
      'harness/core/src/notes.ts': comment('apps/cli/src/lib/dispatch.ts')
    })
    expect(countTree(root)).toEqual({})
    commitBaseline(root, {
      ...move(root, 'apps/cli/src/lib/dispatch.ts', 'harness/processes/vinaya-strict/loops/dispatch.ts'),
      'harness/core/src/notes.ts': comment('harness/processes/vinaya-strict/loops/dispatch.ts')
    })
    expect(countTree(root)).toEqual({ 'harness/core/src/notes.ts': 1 })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 0, headTotal: 0 })

    commitBaseline(root, {
      'harness/processes/vinaya-strict/loops/seats.ts': `export function seats() {}\n${BODY}\n`,
      'harness/core/src/notes.ts': `${comment('harness/processes/vinaya-strict/loops/dispatch.ts')}${comment('harness/processes/vinaya-strict/loops/seats.ts')}`
    })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/core/src/notes.ts: counts 1, base 0 — above its base entry'
    )
  })

  test('(e) a file moved from a path the ratchet does not scan into one it scans brings its own count, and a unit added in the move is growth', () => {
    const script = `// runs under the developer's sandbox\n${BODY}\n`
    const { root, base } = plantedRepository({ 'apps/cli/scripts/probe.ts': script })
    expect(countTree(root)).toEqual({})
    commitBaseline(root, move(root, 'apps/cli/scripts/probe.ts', 'harness/kernel/isolation/probe.ts'))
    expect(countTree(root)).toEqual({ 'harness/kernel/isolation/probe.ts': 1 })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })

    commitBaseline(root, {
      'harness/kernel/isolation/probe.ts': `// runs under the developer's sandbox, for the reviewer\n${BODY}\n`
    })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/kernel/isolation/probe.ts: counts 2, base 1 — above the base entry of apps/cli/scripts/probe.ts, which it was renamed from'
    )
  })

  test('(e) a test-path helper moved into a scanned root brings its own count, and a new file there still fails', () => {
    const helper = `// the developer fixture\n${BODY}\n`
    const { root, base } = plantedRepository({ 'apps/cli/tests/lib/probe.ts': helper })
    commitBaseline(root, move(root, 'apps/cli/tests/lib/probe.ts', 'harness/kernel/isolation/dispatch/probe.ts'))
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 1, headTotal: 1 })

    commitBaseline(root, { 'harness/kernel/isolation/fresh.ts': `// the developer\n${BODY}\n` })
    expect(compareBase(root, base).failures[0]).toContain(
      'harness/kernel/isolation/fresh.ts: counts 1, base 0 — a file with no base entry counts above zero'
    )
  })
})

// ── Ownership transfer with a forwarding entry ──────────────────────────────

describe('an ownership transfer that keeps a forwarding entry is a relocation', () => {
  const OLD = 'harness/core/src/baseline-capture.ts'
  const OWNER = 'harness/processes/vinaya-strict/tools/baseline-capture.ts'
  const FORWARD = "export * from '../../../harness/processes/vinaya-strict/tools/baseline-capture.ts'\n"
  const CAPTURED_FROM = 'harness/processes/vinaya-strict/checks/baseline-capture.ts'
  const captured = readFileSync(join(REPOSITORY_ROOT, CAPTURED_FROM), 'utf8')

  function transferred(oldContent: string): { root: string; base: string } {
    const { root, base } = plantedRepository({ [OLD]: captured, 'harness/kernel/gates/kernel.ts': 'export {}\n' })
    commit(root, { [OLD]: oldContent, [OWNER]: captured, [OWNERSHIP_MAP_PATH]: JSON.stringify({ [OLD]: OWNER }) })
    return { root, base }
  }

  test('the capture module, counting zero today, kept as a pure re-export of its mapped process owner passes', () => {
    expect(countSource(captured)).toBe(0)
    const { root, base } = transferred(`/** Moved to its process owner. */\n${FORWARD}`)
    expect(countTree(root)).toEqual({})
    expect(compareBase(root, base)).toMatchObject({ notice: null, failures: [], headTotal: 0 })
  })

  test('the same entry with executable code added is refused', () => {
    const { root, base } = transferred(`${FORWARD}export const extra = captureBaseline\n`)
    expect(compareBase(root, base).failures[0]).toContain(
      `ownership map entry refused: ${OLD} holds code beyond forwarding statements`
    )
  })

  test('the same entry with an unrelated process import is refused', () => {
    const { root, base } = transferred(
      `${FORWARD}export { other } from '../../../harness/processes/vinaya-strict/tools/other.ts'\n`
    )
    commit(root, { 'harness/processes/vinaya-strict/tools/other.ts': 'export const other = 1\n' })
    expect(compareBase(root, base).failures[0]).toContain(`ownership map entry refused: ${OLD} forwards to`)
  })

  test('a map entry for a file that is not pure forwarding is refused', () => {
    const tree = { isFile: (path: string) => path === OWNER, isDirectory: () => false }
    expect(ownershipRefusals({ [OLD]: OWNER }, () => captured, tree)[0]).toContain(
      `${OLD} holds no forwarding statement`
    )
    expect(ownershipRefusals({ [OLD]: OWNER }, () => FORWARD, tree)).toEqual([])
  })

  test("a scanned owner inherits the old file's base entry", () => {
    const old = 'harness/core/src/seats.ts'
    const owner = 'harness/kernel/gates/seats.ts'
    const { root, base } = plantedRepository({ [old]: `// the developer and the reviewer\n${BODY}\n` })
    commitBaseline(root, {
      [old]: "export * from '../../../harness/kernel/gates/seats.ts'\n",
      [owner]: `// the developer and the reviewer\n${BODY}\n`,
      [OWNERSHIP_MAP_PATH]: JSON.stringify({ [old]: owner })
    })
    expect(compareBase(root, base)).toMatchObject({ failures: [], baseTotal: 2, headTotal: 2 })
  })

  test("the kernel's indirect-boundary check follows the entry to its process owner", () => {
    const { root } = transferred(FORWARD)
    commit(root, {
      'harness/kernel/gates/kernel.ts':
        "import { captureBaseline } from '../../../harness/core/src/baseline-capture.ts'\n"
    })
    expect(importsThroughForwarding(root)).toEqual([
      `harness/kernel/gates/kernel.ts imports ../../../harness/core/src/baseline-capture.ts, which forwards to ${OWNER}`
    ])
  })
})

// ── Continuous integration ──────────────────────────────────────────────────

describe('continuous integration runs the ratchet on every pull request', () => {
  const RATCHET_STEP = 'Test the architecture ratchet against the base'
  const workflow = parse(readFileSync(join(REPOSITORY_ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: Record<string, { if?: unknown; steps: Array<{ name?: string; if?: unknown; run?: string }> }>
  }

  test('the build job has no condition that skips it', () => {
    expect(workflow.jobs.build).toBeDefined()
    expect(workflow.jobs.build?.if).toBeUndefined()
  })

  test('the build job runs the ratchet test and the base comparison, with no condition on the step', () => {
    const step = workflow.jobs.build?.steps.find((s) => s.name === RATCHET_STEP)
    expect(step).toBeDefined()
    expect(step?.if).toBeUndefined()
    expect(step?.run).toContain('bun test tests/architecture.test.ts')
    expect(step?.run).toContain('bun harness/kernel/tests/architecture-ratchet.ts --compare-base "$BASE_SHA"')
  })
})
