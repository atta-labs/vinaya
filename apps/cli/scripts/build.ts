#!/usr/bin/env bun
/**
 * Bundles the CLI into a single Node-executable ESM file: dist/index.js —
 * AND each `src/checks/bin/*.ts` core check into its own standalone,
 * self-contained `dist/checks/bin/*.js`.
 *
 * The second half exists because `package.json`'s `files` allowlist ships
 * only `dist`, `templates`, `README.md` — `src/` never reaches the
 * published tarball. `registry.ts`'s `CheckSpec.run` entries used to point
 * straight at `src/checks/bin/*.ts`, which worked in every local/monorepo
 * context (the source is right there) and was 100% broken in the real
 * published package (`vinaya check --all` errored "not found on PATH" for
 * all 15 registered checks — found live against `@attalabs/vinaya@0.1.1`).
 * Each check now gets the exact same bundling treatment as the main CLI
 * entrypoint, so what ships is what actually runs.
 *
 * - `--target=node`: the published artifact must run on a machine that has
 *   only Node — npx/pnpm dlx/yarn dlx are package-manager invocations, not
 *   runtime choices.
 * - Externals are DERIVED from the manifest, never hand-written: every
 *   declared dependency whose specifier is not `workspace:*` stays external
 *   (it ships as a real npm dependency); the whole `@atta/*` workspace graph
 *   is inlined. Adding a real dependency later can therefore never be
 *   silently inlined. Same external list for both builds — the checks import
 *   the process, no dependency the main entrypoint doesn't already have.
 * - Output is a single-level `dist/` for the main entrypoint —
 *   `readVersion()` in src/index.ts resolves `..` from the emitted file and
 *   must land on the package root. Check bins nest one level deeper
 *   (`dist/checks/bin/`), mirroring their source layout exactly, so
 *   `registry.ts`'s `packageRoot()`-relative resolution needs no special
 *   casing between the two.
 * - Every program-table row is a built program, the Engine runner among them:
 *   it imports Bun's SQLite and is started with `bun`, as `task run` starts it,
 *   whatever its `#!` line says.
 * - `--out <dir>` builds a CLI fixture with its own external Log SDK.
 * - `--sdk-out <dir>` builds only the Log SDK, for fixtures that pack it separately.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { PROGRAMS } from '@harness/workflow/tools/programs.js'

const pkgRoot = join(import.meta.dir, '..')
const sdkName = '@attalabs/vinaya-log-sdk'
const sdkRoot = join(pkgRoot, '..', '..', 'packages', 'log-sdk')

type PackageManifest = { files: string[]; dependencies: Record<string, string> }

function readManifest(root: string): PackageManifest {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PackageManifest
}

/** Stage the manifest and the source assets in its publish allowlist. Generated assets are built in place. */
function stagePackage(source: string, target: string, generated: string[]): void {
  mkdirSync(target, { recursive: true })
  for (const name of new Set(['package.json', 'LICENSE', 'README.md', ...readManifest(source).files])) {
    if (generated.includes(name)) continue
    cpSync(join(source, name), join(target, name), { recursive: true })
  }
}

/** Reuse installed third-party dependencies at the versions the source package resolves. */
function linkDependencies(source: string, target: string, dependencies: string[]): void {
  const requireFromSource = createRequire(join(source, 'package.json'))
  for (const name of dependencies) {
    const installed = requireFromSource.resolve
      .paths(name)
      ?.map((dir) => join(dir, name))
      .find((dir) => existsSync(join(dir, 'package.json')))
    if (!installed) throw new Error(`build: ${name} is missing from the installation for ${source}`)
    const link = join(target, 'node_modules', name)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(realpathSync(installed), link, 'dir')
  }
}

function buildPrivateSdk(target: string): void {
  stagePackage(sdkRoot, target, ['dist'])
  const tsc = createRequire(join(sdkRoot, 'package.json')).resolve('typescript/bin/tsc')
  // Compile with the release tsconfig, redirecting the output before the compiler writes anything.
  const build = Bun.spawnSync(['node', tsc, '-p', 'tsconfig.build.json', '--outDir', join(target, 'dist')], {
    cwd: sdkRoot,
    stdout: 'inherit',
    stderr: 'inherit'
  })
  if (build.exitCode !== 0) throw new Error('build: the private Log SDK build failed')
  linkDependencies(sdkRoot, target, Object.keys(readManifest(sdkRoot).dependencies))
}

const sdkOutFlag = process.argv.indexOf('--sdk-out')
if (sdkOutFlag !== -1) {
  const target = process.argv[sdkOutFlag + 1]
  if (!target) throw new Error('build: --sdk-out needs a folder')
  buildPrivateSdk(resolve(target))
  process.exit(0)
}

/** Where the `dist/` tree is written: the package folder, or the folder `--out` names. */
const outFlag = process.argv.indexOf('--out')
const outRoot = outFlag === -1 ? pkgRoot : resolve(process.argv[outFlag + 1] ?? '')
if (outFlag !== -1 && !process.argv[outFlag + 1]) {
  console.error('build: --out needs a folder')
  process.exit(2)
}
/** `--probe <file>` adds one extra module (a test's alias probe) as a bundle entry and a root of the declaration program. */
const probeFlag = process.argv.indexOf('--probe')
const probeFile = probeFlag === -1 ? undefined : resolve(process.argv[probeFlag + 1] ?? '')
if (probeFlag !== -1 && !process.argv[probeFlag + 1]) {
  console.error('build: --probe needs a file')
  process.exit(2)
}
const external = Object.entries(readManifest(pkgRoot).dependencies)
  .filter(([, spec]) => !spec.startsWith('workspace:'))
  .map(([name]) => name)
// The Log SDK is a real package, published with the CLI at its own version: it is a dependency, never bundled.
if (!external.includes(sdkName)) {
  console.error('build: @attalabs/vinaya-log-sdk must be a declared dependency, so it stays external')
  process.exit(1)
}
if (outFlag !== -1) {
  stagePackage(pkgRoot, outRoot, ['dist', 'vinaya-strict', 'brain-standalone'])
  buildPrivateSdk(join(outRoot, 'node_modules', sdkName))
  linkDependencies(
    pkgRoot,
    outRoot,
    external.filter((name) => name !== sdkName)
  )
} else if (!existsSync(join(sdkRoot, 'dist', 'index.js'))) {
  // The default build still prepares the workspace dependency for local use and prepack.
  const sdkBuild = Bun.spawnSync(['bun', 'run', 'build'], { cwd: sdkRoot, stdout: 'inherit', stderr: 'inherit' })
  if (sdkBuild.exitCode !== 0) {
    console.error('build: the Log SDK build failed')
    process.exit(1)
  }
}

/** The bin contract every emitted entrypoint carries: a Node shebang, executable. Bun preserves the source file's own shebang, but normalize anyway so the artifact never depends on bundler behavior. */
function normalizeExecutable(outFile: string): void {
  const bundled = readFileSync(outFile, 'utf-8')
  const shebang = '#!/usr/bin/env node'
  const afterShebang = bundled.startsWith('#!') ? bundled.slice(bundled.indexOf('\n') + 1) : bundled
  // Bun's bundler writes a `// @bun` pragma line; Bun 1.4.4 reads a file carrying it without decoding UTF-8,
  // which misreads every non-ASCII character. Drop every such line.
  const body = afterShebang
    .split('\n')
    .filter((line) => !line.startsWith('// @bun'))
    .join('\n')
  writeFileSync(outFile, `${shebang}\n${body}`)
  chmodSync(outFile, 0o755)
}

/**
 * `jsonc-parser`, the settings library's parser, is a declared dependency, which would leave it external. The library
 * imports its ES module files, which Node cannot load by themselves, so they are bundled.
 */
const jsoncParserAsModules: Bun.BunPlugin = {
  name: 'jsonc-parser-as-modules',
  setup(builder) {
    const fromSettings = createRequire(join(pkgRoot, '..', '..', 'packages', 'settings', 'package.json'))
    const entry = fromSettings.resolve('jsonc-parser/lib/esm/main.js')
    builder.onResolve({ filter: /^jsonc-parser\/lib\/esm\/main\.js$/ }, () => ({ path: entry }))
  }
}

async function build(entrypoints: string[], outdir: string, naming = '[name].[ext]'): Promise<void> {
  // `naming: '[name].[ext]'` — flat by basename only. Bun's default naming
  // template includes `[dir]`, computed relative to the entrypoints' common
  // ancestor rather than each file's own directory; for a multi-entrypoint
  // build that ancestor sits ABOVE `checkBinDir`, so the default silently
  // nests output as `outdir/src/checks/bin/*.js` instead of `outdir/*.js`.
  const result = await Bun.build({
    entrypoints,
    outdir,
    target: 'node',
    format: 'esm',
    external,
    // A workspace package that also publishes on its own (`@attalabs/test-selection`)
    // exports its TypeScript source under the `source` condition and its built
    // `dist/` under `import`: the CLI inlines the source, so it never needs that
    // package built first.
    conditions: ['source'],
    plugins: [jsoncParserAsModules],
    naming
  })
  if (!result.success) {
    for (const log of result.logs) console.error(log)
    process.exit(1)
  }
}

await build([join(pkgRoot, 'src', 'index.ts')], join(outRoot, 'dist'))
normalizeExecutable(join(outRoot, 'dist', 'index.js'))

const processChecksDir = join(pkgRoot, '..', '..', 'harness', 'processes', 'vinaya-strict', 'checks')
const checkBinDir = join(processChecksDir, 'bin')
const checkEntrypoints = readdirSync(checkBinDir)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => join(checkBinDir, f))
const checkOutdir = join(outRoot, 'dist', 'checks', 'bin')
await build(checkEntrypoints, checkOutdir)
for (const f of readdirSync(checkBinDir).filter((f) => f.endsWith('.ts'))) {
  normalizeExecutable(join(checkOutdir, f.replace(/\.ts$/, '.js')))
}

// The loop's existing-work dispatch verification lives in the core package,
// whose published files carry no scripts: bundle it beside the checks so the
// readiness gate resolves it through the installed CLI, never a source path.
const verifyDispatchSource = join(processChecksDir, 'standalone', 'verify-dispatch.ts')
if (!existsSync(verifyDispatchSource)) {
  console.error(`cannot bundle the existing-work dispatch verification: ${verifyDispatchSource} is missing`)
  process.exit(1)
}
// verify-dispatch counts findings by running verify-docs and verify-coherence,
// so their built copies ship beside it.
const verifyToolSources = ['verify-docs', 'verify-coherence'].map((n) =>
  join(processChecksDir, 'standalone', `${n}.ts`)
)
await build([verifyDispatchSource, ...verifyToolSources], checkOutdir)
if (!existsSync(join(checkOutdir, 'verify-dispatch.js'))) {
  console.error('the build emitted no dist/checks/bin/verify-dispatch.js')
  process.exit(1)
}
for (const n of ['verify-dispatch', 'verify-docs', 'verify-coherence']) {
  if (!existsSync(join(checkOutdir, `${n}.js`))) {
    console.error(`the build emitted no dist/checks/bin/${n}.js`)
    process.exit(1)
  }
  normalizeExecutable(join(checkOutdir, `${n}.js`))
}

// task-run-v1 20, O5/O6 — the pre-push hook's changed-files lister and test
// selector, two more `bin` entries (`package.json`'s `vinaya-changed-files`,
// `vinaya-select-tests`) alongside the main `vinaya` entrypoint, bundled
// exactly like a check bin so an adopter's published install can
// `npx --yes -p @attalabs/vinaya@<version> <bin>` either one without going
// through the CLI's own argv router at all.
// The hook's helpers, the hook's progress helper and the driver's progress observer: the program table's entries
// built under `dist/lib`, each from its source file; a published install reaches them here.
const libPrograms = [...PROGRAMS.values()].filter((program) => program.built.startsWith('dist/lib/'))
const libBinNames = libPrograms.map((program) => program.built.slice('dist/lib/'.length))
const libOutdir = join(outRoot, 'dist', 'lib')
await build(
  libPrograms.map((program) => join(pkgRoot, '..', '..', program.source)),
  libOutdir
)
for (const f of libBinNames) normalizeExecutable(join(libOutdir, f))

// The tool bridge is a program of its own, not a CLI command: an agent's sandbox
// runs this one file (`node dist/kernel/tools/host/dev-tools-bridge.js --socket <path>`)
// to reach the driver's dev-tools host, so a published install ships it beside the CLI.
const bridgeSource = join(pkgRoot, '..', '..', 'harness', 'kernel', 'tools', 'host', 'dev-tools-bridge.ts')
const bridgeOutdir = join(outRoot, 'dist', 'kernel', 'tools', 'host')
await build([bridgeSource], bridgeOutdir)
normalizeExecutable(join(bridgeOutdir, 'dev-tools-bridge.js'))

// Every program the process's program table names that the blocks above did not already emit (the audit and the
// plumbing programs the command line no longer routes), each into its own built file, one build per program so its
// file name — the name the program checks it was started as — is its own.
const repoRoot = join(pkgRoot, '..', '..')
for (const program of PROGRAMS.values()) {
  const outFile = join(outRoot, program.built)
  if (!program.built.startsWith('dist/programs/')) continue
  await build([join(repoRoot, program.source)], dirname(outFile))
  normalizeExecutable(outFile)
}
const unbuilt = [...PROGRAMS.values()].filter((program) => !existsSync(join(outRoot, program.built)))
if (unbuilt.length > 0) {
  console.error(`the build emitted no ${unbuilt.map((program) => program.built).join(', ')}`)
  process.exit(1)
}

// The two library entries a consumer imports (`@attalabs/vinaya/harness`, `@attalabs/vinaya/process`): each entry
// module bundled into its own file with the same externals as the CLI, so importing one installs and prints nothing,
// and its declarations emitted from the entry modules themselves under `dist/types`, mirroring the repository layout.
const LIBRARY_ENTRIES = [
  { name: 'harness', source: 'harness/kernel/public-api.ts' },
  { name: 'process', source: 'harness/processes/vinaya-strict/public-api.ts' }
]
for (const entry of LIBRARY_ENTRIES) {
  await build([join(repoRoot, entry.source)], join(outRoot, 'dist'), `${entry.name}.[ext]`)
}
if (probeFile) await build([probeFile], join(outRoot, 'dist', 'probe'))
const typesOutdir = join(outRoot, 'dist', 'types')
// The `@harness/*` aliases come from the shared base config, the table every folder's type check reads. Its targets are
// relative to that file (it sets no `baseUrl`), so they are made absolute here.
const baseConfigPath = join(repoRoot, 'packages', 'typescript-config', 'base.json')
const baseConfig = ts.readConfigFile(baseConfigPath, ts.sys.readFile)
if (baseConfig.error) {
  console.error(ts.formatDiagnostics([baseConfig.error], ts.createCompilerHost({})))
  process.exit(1)
}
const aliasPaths: Record<string, string[]> = {}
const baseConfigPaths = (baseConfig.config?.compilerOptions?.paths ?? {}) as Record<string, string[]>
for (const [alias, targets] of Object.entries(baseConfigPaths)) {
  if (!alias.startsWith('@harness/')) continue
  aliasPaths[alias] = targets.map((target) => resolve(dirname(baseConfigPath), target))
}
/** Rewrites each `@harness/...` specifier in an emitted declaration to the relative path of the declaration the program emitted for that module, so the published package resolves it. */
function rewriteAliasSpecifiers(declarationFile: string, text: string): string {
  return text.replace(/(['"])(@harness\/[^'"]+)\1/g, (whole, quote: string, specifier: string) => {
    for (const [alias, targets] of Object.entries(aliasPaths)) {
      const prefix = alias.slice(0, -1)
      const target = targets[0]
      if (!specifier.startsWith(prefix) || target === undefined) continue
      const sourceModule = join(target.slice(0, -1), specifier.slice(prefix.length))
      const emittedModule = join(typesOutdir, sourceModule.slice(repoRoot.length + 1))
      const relativePath = relative(dirname(declarationFile), emittedModule)
      return `${quote}${relativePath.startsWith('.') ? relativePath : `./${relativePath}`}${quote}`
    }
    return whole
  })
}
/**
 * The declaration step's paths for the Log SDK built beside a `--out` fixture: the bare package name and each entry
 * the package declares map to the declaration file its own manifest names, so an import of an entry types against
 * the installed copy and never against the workspace folder.
 */
function installedSdkPaths(): Record<string, string[]> {
  const installed = join(outRoot, 'node_modules', sdkName)
  const exportsMap = (
    JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as {
      exports: Record<string, string | { types?: string }>
    }
  ).exports
  const paths: Record<string, string[]> = {}
  for (const [subpath, target] of Object.entries(exportsMap)) {
    if (typeof target === 'string' || target.types === undefined) continue
    paths[subpath === '.' ? sdkName : `${sdkName}/${subpath.slice(2)}`] = [join(installed, target.types)]
  }
  return paths
}
const declarationProgram = ts.createProgram(
  [...LIBRARY_ENTRIES.map((entry) => join(repoRoot, entry.source)), ...(probeFile ? [probeFile] : [])],
  {
    paths: outFlag === -1 ? aliasPaths : { ...aliasPaths, ...installedSdkPaths() },
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts'],
    esModuleInterop: true,
    isolatedModules: true,
    noUncheckedIndexedAccess: true,
    skipLibCheck: true,
    types: ['node'],
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: repoRoot,
    outDir: typesOutdir
  }
)
const emitted = declarationProgram.emit(undefined, (fileName, text) => {
  mkdirSync(dirname(fileName), { recursive: true })
  writeFileSync(fileName, fileName.endsWith('.d.ts') ? rewriteAliasSpecifiers(fileName, text) : text)
})
const emitProblems = [...ts.getPreEmitDiagnostics(declarationProgram), ...emitted.diagnostics]
if (emitProblems.length > 0 || emitted.emitSkipped) {
  console.error(ts.formatDiagnostics(emitProblems, ts.createCompilerHost({})))
  process.exit(1)
}
for (const entry of LIBRARY_ENTRIES) {
  for (const file of [
    join(outRoot, 'dist', `${entry.name}.js`),
    join(typesOutdir, entry.source.replace(/\.ts$/, '.d.ts'))
  ]) {
    if (!existsSync(file)) {
      console.error(`the build emitted no ${file}`)
      process.exit(1)
    }
  }
}

console.log(
  `built dist/index.js + ${checkEntrypoints.length} check bin(s) + verify-dispatch in dist/checks/bin/ + ${libBinNames.length} lib bin(s) in dist/lib/ + ${PROGRAMS.size} program(s) + ${LIBRARY_ENTRIES.length} library entries (external: ${external.join(', ') || 'none'})`
)
