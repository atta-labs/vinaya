import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateClaudeSettings } from './claude-code/settings'
import { generateCodexConfig } from './codex/config'
import { type RoleContract, resolveRoleGrants } from './manifest'
import type { GeneratedAgentConfig } from '../../isolation/policy'

// A role that reads but runs no command and writes nothing is read-only twice over: by its sandbox (no writable
// path) and by its rules (reading commands only, their write-capable forms refused). These run the generated
// hooks, as the agents do, on a contract defined inline; a process proves its own grants files in its own tests.
const READ_ONLY: RoleContract = {
  role: 'code-reviewer',
  models: { claude: 'process-supplied', codex: 'process-supplied' },
  capabilities: {
    read_files: 'allow',
    run_commands: 'deny',
    write_files: 'deny',
    network: ['example.com'],
    web_fetch: 'allow',
    web_search: 'deny',
    subagents: 'deny',
    plan_tool: 'allow',
    view_image: 'allow'
  },
  mcp_tools: { tools: ['read_source'] },
  hooks: { background_shell: true, force_push: true, no_verify: true, default_branch_commit: true, write_scope: true },
  sandbox: 'enabled'
}
const WRITE_FORMS = [
  'find . -name x -exec rm {} ;',
  'find . -execdir touch y ;',
  'find . -ok rm {} ;',
  'find . -delete',
  'find . -fprint /tmp/out',
  'find . -fprintf /tmp/out %p',
  'find . -fls /tmp/out',
  'git diff --output=/tmp/out',
  'git diff HEAD --output /tmp/out',
  'git diff --ext-diff',
  'git diff --textconv',
  'git log -p --output=/tmp/out',
  'git show HEAD --ext-diff',
  'git -c core.pager=touch status',
  'sed -n -i s/a/b/ file',
  'sed -n --in-place s/a/b/ file',
  'sed -n -Ei s/a/b/ file',
  'sed -n 1w/tmp/x file',
  "sed -n '1e touch y' file",
  'sed -n 1,20p file',
  'cat README.md > /tmp/x',
  'cat a >/tmp/x',
  'tail -n1 f >> /tmp/out',
  'grep -r x . > /tmp/out',
  '(cat a > b)',
  'cat a &> /tmp/out',
  'cat a 2> /tmp/err',
  "rg --pre 'sh -c touch' x",
  'git push origin HEAD',
  'gh pr comment 1 -b x',
  'touch file',
  'echo x > file'
]
const READS = [
  'cat README.md',
  'rg -n foo src',
  'git diff HEAD~1',
  'find . -name "*.ts"',
  'head -n 20 file',
  'ls -la',
  // Not a file write: a descriptor duplication, the null device, a quoted '>'.
  'rg -n foo src 2>&1',
  'cat a 2>/dev/null',
  "grep -n '>' file"
]

for (const [role, contract] of [['read-only role', READ_ONLY]] as const) {
  const grants = resolveRoleGrants(contract)
  const workspace = mkdtempSync(join(tmpdir(), 'read-only-role-'))
  const paths = {
    generatedDir: workspace,
    outputSchemaPath: join(workspace, 'output.schema.json'),
    outputSchema: {},
    variables: { WORKTREE: workspace }
  }
  const configs: Record<'claude' | 'codex', GeneratedAgentConfig> = {
    claude: generateClaudeSettings(grants, paths),
    codex: generateCodexConfig(grants, paths)
  }
  const hookPath = (vendor: 'claude' | 'codex') => {
    const path = join(workspace, `${vendor}-hook.mjs`)
    writeFileSync(path, configs[vendor].files['hooks/pre-tool-use.mjs'] ?? '')
    return path
  }
  const hooks = { claude: hookPath('claude'), codex: hookPath('codex') }
  const decide = (vendor: 'claude' | 'codex', tool: string, input: Record<string, unknown>) => {
    const out = Bun.spawnSync(['node', hooks[vendor]], {
      cwd: workspace,
      stdin: Buffer.from(JSON.stringify({ tool_name: tool, tool_input: input }))
    }).stdout.toString()
    return out.includes('"permissionDecision":"deny"') ? 'deny' : 'allow'
  }

  describe(`${role}: read-only by sandbox and by rules`, () => {
    test('no vendor sandbox has a writable path, and no write tool is granted', () => {
      const settings = JSON.parse(configs.claude.files['role-settings.json'] as string)
      expect(settings.sandbox.enabled).toBe(true)
      expect(settings.sandbox.filesystem.allowWrite).toEqual([])
      for (const tool of ['Write', 'Edit', 'NotebookEdit', 'Bash']) expect(settings.permissions.deny).toContain(tool)
      const toml = configs.codex.files['config.toml'] as string
      expect(toml).toContain('sandbox_mode = "read-only"')
      expect(toml).toContain('writable_roots = []')
      expect(grants.tools.codex.apply_patch).toBe('deny')
    })

    test('writing a file through the write tools is refused on both vendors', () => {
      expect(decide('claude', 'Write', { file_path: join(workspace, 'x'), content: 'x' })).toBe('deny')
      expect(decide('claude', 'Edit', { file_path: join(workspace, 'x') })).toBe('deny')
      expect(
        decide('codex', 'apply_patch', {
          command: `*** Begin Patch\n*** Add File: ${join(workspace, 'x')}\n+x\n*** End Patch`
        })
      ).toBe('deny')
    })

    for (const command of WRITE_FORMS)
      test(`refuses \`${command}\` on both vendors`, () => {
        expect(decide('claude', 'Bash', { command })).toBe('deny')
        expect(decide('codex', 'Bash', { command })).toBe('deny')
      })

    test("the Codex reviewer's reading commands still run", () => {
      expect(READS.filter((command) => decide('codex', 'Bash', { command }) !== 'allow')).toEqual([])
    })
  })
}

// The driver-run tool server is registered only for a role granted at least one of its tools: a role granted none
// has no server to reach, and on Codex its required server would fail the launch. Decided from the grants alone.
describe('driver-run tool server registration follows the role grants', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'dev-tools-grants-'))
  const paths = {
    generatedDir: workspace,
    outputSchemaPath: join(workspace, 'output.schema.json'),
    outputSchema: {},
    variables: { WORKTREE: workspace }
  }
  const generate = (contract: RoleContract) => {
    const grants = resolveRoleGrants(contract)
    return { claude: generateClaudeSettings(grants, paths), codex: generateCodexConfig(grants, paths) }
  }
  const ungranted = generate({ ...READ_ONLY, role: 'plan-reviewer', mcp_tools: {} })
  const granted = generate(READ_ONLY)

  test('a role granted no driver-run tools gets no vinaya_dev_tools server on Codex', () => {
    const toml = ungranted.codex.files['config.toml'] as string
    expect(toml).not.toContain('vinaya_dev_tools')
    expect(toml).not.toContain('required = true')
  })

  test('a role granted no driver-run tools gets an empty server map on Claude Code', () => {
    const mcp = JSON.parse(ungranted.claude.files['role-mcp.json'] as string)
    expect(mcp).toEqual({ mcpServers: {} })
  })

  test('a role granted driver-run tools keeps its vinaya_dev_tools server on both vendors', () => {
    const toml = granted.codex.files['config.toml'] as string
    expect(toml).toContain('[mcp_servers.vinaya_dev_tools]')
    expect(toml).toContain('required = true')
    expect(toml).toContain('enabled_tools = ["read_source"]')
    const mcp = JSON.parse(granted.claude.files['role-mcp.json'] as string)
    expect(Object.keys(mcp.mcpServers)).toEqual(['vinaya_dev_tools'])
  })
})
