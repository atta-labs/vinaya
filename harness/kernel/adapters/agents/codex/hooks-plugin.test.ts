import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCodexHooksMarketplace } from './hooks-plugin.js'

const roots: string[] = []

function freshRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'codex-hooks-plugin-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('buildCodexHooksMarketplace', () => {
  test('writes the marketplace manifest, the plugin manifest and the hooks file byte for byte', () => {
    const root = freshRoot()
    const hooks = '{"hooks":{"PreToolUse":[]}}\n'
    buildCodexHooksMarketplace(root, hooks)

    expect(readFileSync(join(root, '.agents', 'plugins', 'marketplace.json'), 'utf8')).toBe(
      JSON.stringify(
        {
          name: 'vinaya-dispatch',
          interface: { displayName: 'Vinaya dispatch' },
          plugins: [
            {
              name: 'vinaya-documentation-gate',
              source: { source: 'local', path: './plugins/vinaya-documentation-gate' },
              policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
              category: 'Developer Tools'
            }
          ]
        },
        null,
        2
      )
    )
    const pluginDir = join(root, 'plugins', 'vinaya-documentation-gate')
    expect(readFileSync(join(pluginDir, '.codex-plugin', 'plugin.json'), 'utf8')).toBe(
      JSON.stringify(
        {
          name: 'vinaya-documentation-gate',
          version: '0.0.1',
          description: "Mechanizes this dispatch's Documentation read-gate for Codex.",
          interface: {
            displayName: 'Vinaya documentation gate',
            shortDescription: 'Documentation read-gate hooks',
            category: 'Developer Tools'
          }
        },
        null,
        2
      )
    )
    expect(readFileSync(join(pluginDir, 'hooks.json'), 'utf8')).toBe(hooks)
  })

  test('writes every file owner-only', () => {
    const root = freshRoot()
    buildCodexHooksMarketplace(root, '{}')
    const pluginDir = join(root, 'plugins', 'vinaya-documentation-gate')
    for (const file of [
      join(root, '.agents', 'plugins', 'marketplace.json'),
      join(pluginDir, '.codex-plugin', 'plugin.json'),
      join(pluginDir, 'hooks.json')
    ]) {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
  })
})
