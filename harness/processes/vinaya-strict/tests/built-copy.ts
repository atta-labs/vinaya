/**
 * A built copy of one module, for a test of how the installed package behaves: the module is bundled for Node into
 * the `dist/` of a stand-in package, with the condition the package build uses, and the test calls it from Node.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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
    conditions: ['source']
  })
  if (!result.success) throw new Error(result.logs.map(String).join('\n'))
  return join(packageDir, 'dist', `${name}.js`)
}

/** Where `node` lives: the test runs under Bun, so `process.execPath` is not it. */
export const nodePath = (): string => execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim()
