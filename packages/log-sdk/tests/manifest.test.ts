import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as contract from '../src/contract-entry.js'
import * as root from '../src/index.js'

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
  expect(Object.keys(manifest.exports)).toEqual(['.', './contract', './package.json'])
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
