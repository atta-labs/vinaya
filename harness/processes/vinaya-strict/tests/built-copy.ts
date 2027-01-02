/**
 * A built copy of one module, for a test of how the installed package behaves: the module is bundled for Node into
 * the `dist/` of a stand-in package, with the condition the package build uses, and the test calls it from Node.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

/**
 * As in the package build (`apps/cli/scripts/build.ts`): `jsonc-parser`, the settings library's parser, names a UMD
 * file as its `main`, which asks for its own parts at run time, so its ES module files are bundled instead.
 */
const jsoncParserAsModules: Bun.BunPlugin = {
  name: 'jsonc-parser-as-modules',
  setup(builder) {
    const fromSettings = createRequire(join(import.meta.dir, '../../../../packages/settings/package.json'))
    const entry = fromSettings.resolve('jsonc-parser').replace(/([\\/])umd([\\/])/, '$1esm$2')
    builder.onResolve({ filter: /^jsonc-parser$/ }, () => ({ path: entry }))
  }
}

/** Builds `entry` into `<packageDir>/dist/<name>.js` and returns that file. */
export async function buildForNode(entry: string, packageDir: string, name: string): Promise<string> {
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: '@attalabs/vinaya', type: 'module' }))
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: join(packageDir, 'dist'),
    naming: `${name}.[ext]`,
    target: 'node',
    format: 'esm',
    conditions: ['source'],
    plugins: [jsoncParserAsModules]
  })
  if (!result.success) throw new Error(result.logs.map(String).join('\n'))
  return join(packageDir, 'dist', `${name}.js`)
}

/** Where `node` lives: the test runs under Bun, so `process.execPath` is not it. */
export const nodePath = (): string => execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim()
