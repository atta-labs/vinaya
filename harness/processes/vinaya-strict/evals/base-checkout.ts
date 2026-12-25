/**
 * A test's checkout of an old base commit: its dependencies, linked in place of
 * an install, which would need the network, and the configuration snapshot its
 * own generator renders.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { git } from '@harness/kernel/evals/staging'
import {
  CONFIG_GOLDEN_SNAPSHOT_REL,
  gitGeneratorContext,
  runBuiltInGenerator
} from '../tools/task-contract/generated-output'

const repositoryRoot = () => resolve(import.meta.dir, '../../../..')

/** Whether an installed entry is one of this repository's own packages. */
function isWorkspaceLink(path: string): boolean {
  if (!lstatSync(path).isSymbolicLink()) return false
  const target = realpathSync(path)
  return target.startsWith(`${realpathSync(repositoryRoot())}/`) && !target.includes('/node_modules/')
}

/**
 * A `node_modules` of links for a checkout of an old base: third-party packages
 * are this repository's installed ones, and each workspace package is the
 * checkout's own folder under the name its `package.json` gives.
 */
export function linkDependencies(checkout: string): void {
  const installed = join(repositoryRoot(), 'node_modules')
  const linked = join(checkout, 'node_modules')
  mkdirSync(linked, { recursive: true })
  for (const entry of readdirSync(installed)) {
    const names = entry.startsWith('@') ? readdirSync(join(installed, entry)).map((n) => `${entry}/${n}`) : [entry]
    for (const name of names) {
      if (isWorkspaceLink(join(installed, name))) continue
      mkdirSync(dirname(join(linked, name)), { recursive: true })
      symlinkSync(join(installed, name), join(linked, name))
    }
  }
  for (const group of ['apps', 'packages']) {
    for (const folder of readdirSync(join(checkout, group))) {
      const manifest = join(checkout, group, folder, 'package.json')
      if (!existsSync(manifest)) continue
      const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name: string }
      mkdirSync(dirname(join(linked, name)), { recursive: true })
      rmSync(join(linked, name), { force: true, recursive: true })
      symlinkSync(join(checkout, group, folder), join(linked, name))
    }
  }
}

/** The snapshot the product's generator renders over `commit` of `repository`, in a new checkout inside `work`. */
export function generatedSnapshot(repository: string, commit: string, work: string): Buffer {
  const checkout = join(work, 'generator-checkout')
  git(work, ['clone', '--quiet', '--shared', '--no-checkout', '--', repository, checkout])
  git(checkout, ['checkout', '--quiet', '--detach', commit])
  linkDependencies(checkout)
  const context = gitGeneratorContext(checkout, commit, null)
  const generated = runBuiltInGenerator('config-golden', () => null, work, undefined, context)
  if (!generated.ok) throw new Error(generated.reason)
  return generated.outputs.get(CONFIG_GOLDEN_SNAPSHOT_REL) as Buffer
}
