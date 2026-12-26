import { describe, expect, test } from 'vitest'
import { normalizeTouchedPath } from '@attalabs/harness/tools/host/touched-path'
import { isProtectedAdminPath, PROTECTED_ADMIN_PATHS } from './protected-paths'
import { DOCTRINE_REPO_PATHS } from '../doctrine/doctrine-map'

describe('normalizeTouchedPath', () => {
  test.each([
    ['./.github/x', '.github/x'],
    ['/old-root/x', 'old-root/x'],
    ['foo/../.github/workflows/ci.yml', '.github/workflows/ci.yml'],
    ['../.github/x', '.github/x'],
    ['../../old-root/x', 'old-root/x'],
    ['.github\\workflows\\ci.yml', '.github/workflows/ci.yml']
  ])('%s -> %s', (input, expected) => {
    expect(normalizeTouchedPath(input)).toBe(expected)
  })
})

describe('isProtectedAdminPath', () => {
  test('lists the protected entries', () => {
    expect([...PROTECTED_ADMIN_PATHS]).toEqual([
      'vinaya.config.json',
      '.vinaya/doc-owners',
      '.github/',
      '.claude/settings.json',
      '.claude/hooks/',
      '.codex/',
      '.mcp.json',
      '.vinaya/hooks/',
      ...DOCTRINE_REPO_PATHS
    ])
  })

  test.each([
    'vinaya.config.json',
    '.vinaya/doc-owners',
    '.github/workflows/ci.yml',
    'harness/processes/vinaya-strict/doctrine/enforcement.md',
    './.github/x',
    '/harness/processes/vinaya-strict/doctrine/enforcement.md',
    'foo/../.github/x',
    '../../harness/processes/vinaya-strict/doctrine/enforcement.md'
  ])('%s is protected', (path) => {
    expect(isProtectedAdminPath(path)).toBe(true)
  })

  test.each([
    'apps/cli/src/index.ts',
    'docs/.github/x',
    'foo/harness/processes/vinaya-strict/doctrine/enforcement.md',
    'README.md'
  ])('%s is not protected', (path) => {
    expect(isProtectedAdminPath(path)).toBe(false)
  })
})

describe('the tracked hook folder', () => {
  test.each([
    '.vinaya/hooks/pre-commit',
    '.vinaya/hooks/nested/helper.sh',
    '.vinaya/hooks',
    './.vinaya/hooks/pre-push',
    '.vinaya/Hooks/pre-commit',
    '.VINAYA/hooks/new-hook',
    '.Vinaya/HOOKS',
    '.vinaya',
    '.Vinaya'
  ])('hook folder: %s is protected', (path) => {
    expect(isProtectedAdminPath(path)).toBe(true)
  })

  test.each(['.vinaya/hooks-notes.md', '.vinaya/projects.md', '.husky/pre-commit', 'apps/cli/.vinaya/hooks/x'])(
    'hook folder: %s is not protected',
    (path) => {
      expect(isProtectedAdminPath(path)).toBe(false)
    }
  )
})

describe('agent settings', () => {
  test.each([
    '.claude/settings.json',
    '.claude/hooks/guard.sh',
    '.claude/hooks/nested/guard.sh',
    '.claude/hooks',
    '.codex/config.toml',
    '.codex/hooks.json',
    '.codex',
    '.mcp.json',
    './.mcp.json',
    '.claude',
    '.MCP.json',
    '.Claude/settings.json',
    '.Codex/config.toml',
    '.claude/Hooks/guard.sh',
    '.claude/\u017fettings.json'
  ])('agent settings: %s is protected', (path) => {
    expect(isProtectedAdminPath(path)).toBe(true)
  })

  test.each([
    '.claude/settings.local.json',
    '.claude/rules/style.md',
    '.claude/skills/x/SKILL.md',
    '.claude/commands/vinaya.md',
    '.claude/agents/helper.md',
    '.claude/hooks-notes.md',
    '.codexrc',
    '.mcp.json.example',
    'apps/cli/.mcp.json'
  ])('agent settings: %s is not protected', (path) => {
    expect(isProtectedAdminPath(path)).toBe(false)
  })
})
