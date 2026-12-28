import { existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { packageRoot } from './package-root.js'

/**
 * Shared between `scripts/bundle-brain.ts` (pack time) and `commands/brain.ts` (run time), so the two cannot
 * disagree about where the Brain lives or what the packer did to it.
 */

/** The Brain app's package name — how a checkout's Brain is found. */
export const BRAIN_PACKAGE_NAME = '@vinaya/brain'

/** The Brain app's folder, relative to the repository root. */
export const BRAIN_APP_RELPATH = 'apps/vinaya-brain'

/** The folder inside the CLI package that holds the assembled Brain deployment bundle. */
export const BRAIN_BUNDLE_DIRNAME = 'brain-standalone'

/** The Brain host, bundled for Node, inside the app's folder in the bundle; running it starts the Brain. */
export const BRAIN_ENTRY_FILENAME = 'brain-server.mjs'

/**
 * npm and bun's packer strip every folder literally named `node_modules` from a tarball, unconditionally, and the
 * shipped server then fails at its first `require('next')`. The pack step ships each one under this name, and the
 * command renames them back on first run.
 */
export const BRAIN_NODE_MODULES_PACKED_DIRNAME = '_node_modules'

const NODE_MODULES_DIRNAME = 'node_modules'

/** Folders from the bundle root down to the standalone server's own folder. */
export function brainServerSegments(): string[] {
  return BRAIN_APP_RELPATH.split('/')
}

/** The Brain app's folder inside a bundle root; its `brain-server.mjs` starts the Brain. */
export function brainServerDir(bundleRoot: string): string {
  return join(bundleRoot, ...brainServerSegments())
}

/**
 * Renames every entry named `from` under `dir` to `to`, deepest first, so a rename never moves a folder that is
 * still to be walked. Symbolic links are renamed but never followed.
 */
function renameAll(dir: string, from: string, to: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) renameAll(path, from, to)
    if (entry.name === from) renameSync(path, join(dir, to))
  }
}

/**
 * Run time: the shipped Brain inside the installed package whose module is `moduleUrl`, with its packed dependencies
 * folders already restored; null when the package carries no Brain host.
 */
export function prepareShippedBrain(moduleUrl: string): { bundleRoot: string; serverDir: string } | null {
  const bundleRoot = join(packageRoot(moduleUrl), BRAIN_BUNDLE_DIRNAME)
  const serverDir = brainServerDir(bundleRoot)
  if (!existsSync(join(serverDir, BRAIN_ENTRY_FILENAME))) return null
  repairBrainNodeModules(bundleRoot)
  return { bundleRoot, serverDir }
}

/** Pack time: hides every `node_modules` folder under the bundle from the packer. */
export function packBrainNodeModules(bundleRoot: string): void {
  renameAll(bundleRoot, NODE_MODULES_DIRNAME, BRAIN_NODE_MODULES_PACKED_DIRNAME)
}

/**
 * Run time: restores the folders the pack step renamed. It acts only while the bundle root's own `node_modules` is
 * missing and its packed copy is present, and renames the root's last, so an interrupted repair is finished by the
 * next run. Returns whether it renamed anything.
 */
export function repairBrainNodeModules(bundleRoot: string): boolean {
  const real = join(bundleRoot, NODE_MODULES_DIRNAME)
  const packed = join(bundleRoot, BRAIN_NODE_MODULES_PACKED_DIRNAME)
  if (existsSync(real) || !existsSync(packed)) return false
  for (const entry of readdirSync(bundleRoot, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      renameAll(join(bundleRoot, entry.name), BRAIN_NODE_MODULES_PACKED_DIRNAME, NODE_MODULES_DIRNAME)
    }
  }
  renameSync(packed, real)
  return true
}
